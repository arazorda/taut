/**
 * Workshop Milestone 1 — Dual-Runtime (Bun & Node) Verified JS Facade,
 * `<Type>.schema` Wire Codec, Hostile-JS, L3 `verify --ci`, & Native C99 ASan/UBSan Suite
 *
 * Usage:
 *   bun run examples/workshop/test/Polling.test.ts [--bin /tmp/tautc-workshop] [distDir]
 *   node examples/workshop/test/Polling.test.ts [--bin /tmp/tautc-workshop] [distDir]
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORKSHOP_DIR = resolve(__dirname, "..");
const C99_DIR = resolve(WORKSHOP_DIR, "c99");
const REPO_ROOT = resolve(WORKSHOP_DIR, "../..");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const ENGINE = isBun ? "Bun" : "Node";

function parseArgs(): { bin: string; distDir: string } {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  let distDir = process.env.WORKSHOP_DIST_DIR ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i].startsWith("--") && !distDir) {
      distDir = resolve(args[i]);
    }
  }
  if (!bin) {
    for (const candidate of [
      "/tmp/tautc-workshop",
      resolve(REPO_ROOT, "compiler/tautc"),
      resolve(REPO_ROOT, "compiler/taut_driver"),
    ]) {
      if (existsSync(candidate)) {
        bin = candidate;
        break;
      }
    }
  }
  return { bin, distDir };
}

function runCmd(cmd: string, args: string[], cwd?: string) {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    cwd,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: r.status,
    signal: r.signal,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

const { bin: TAUTC_BIN, distDir: ARG_DIST_DIR } = parseArgs();
const tempDirs: string[] = [];
function mkTmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

let DIST_DIR = ARG_DIST_DIR;
if (!DIST_DIR || !existsSync(resolve(DIST_DIR, "Workshop.Polling.mjs"))) {
  if (!TAUTC_BIN || !existsSync(TAUTC_BIN)) {
    console.error(
      `Missing compiled facades and tautc binary. Pass --bin <path-to-tautc> or a prebuilt distDir.`,
    );
    process.exit(1);
  }
  DIST_DIR = mkTmp("ws_m1_dist_");
  const built = runCmd(
    TAUTC_BIN,
    ["build", "--js", "--opt", "--sourcemap", "--no-cache", WORKSHOP_DIR, "--out", DIST_DIR],
    REPO_ROOT,
  );
  if (built.status !== 0) {
    console.error(`Failed to build Workshop facades:\n${built.stdout}\n${built.stderr}`);
    process.exit(1);
  }
}

const Polling = (await import(
  pathToFileURL(resolve(DIST_DIR, "Workshop.Polling.mjs")).href
)) as Record<string, (...args: unknown[]) => unknown>;

const Room = (await import(
  pathToFileURL(resolve(DIST_DIR, "Workshop.Room.mjs")).href
)) as Record<string, (...args: unknown[]) => unknown>;

const Wire = (await import(
  pathToFileURL(resolve(DIST_DIR, "Workshop.Wire.mjs")).href
)) as Record<string, (...args: unknown[]) => unknown>;

type Outcome<T = unknown, E = { kind: string; details?: Record<string, unknown> }> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

let passed = 0;
let failed = 0;

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(msg);
  }
}

function assertEq<T>(actual: T, expected: T, label: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(
      `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

function expectOk<T>(res: unknown, label: string): T {
  const out = res as Outcome<T>;
  assert(
    out && typeof out === "object" && out.ok === true,
    `${label}: expected Ok, got ${JSON.stringify(out)}`,
  );
  return out.value;
}

function expectFail(
  res: unknown,
  expectedKind: string,
  label: string,
): { kind: string; details?: Record<string, unknown> } {
  const out = res as Outcome;
  assert(
    out && typeof out === "object" && out.ok === false,
    `${label}: expected Fail(${expectedKind}), got ${JSON.stringify(out)}`,
  );
  assertEq(out.error.kind, expectedKind, `${label}.error.kind`);
  return out.error;
}

function expectBoundaryFail(res: unknown, label: string): string {
  const out = res as Outcome;
  assert(
    out && typeof out === "object" && out.ok === false,
    `${label}: expected BoundaryError, got ${JSON.stringify(out)}`,
  );
  assert(
    typeof out.error?.kind === "string" &&
      out.error.kind.startsWith("Taut.Boundary."),
    `${label}: expected Taut.Boundary.* error, got ${JSON.stringify(out.error)}`,
  );
  return out.error.kind;
}

function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
  } catch (err) {
    failed++;
    console.error(`FAIL [${ENGINE}]: ${name}`);
    console.error(`  ${err instanceof Error ? err.message : String(err)}`);
  }
}

function toPlain<T>(v: T): T {
  if (v === null || typeof v !== "object") return v;
  if (v instanceof Map) {
    const m = new Map();
    for (const [k, val] of v.entries()) m.set(toPlain(k), toPlain(val));
    return m as unknown as T;
  }
  if (v instanceof Set) {
    const s = new Set();
    for (const val of v.values()) s.add(toPlain(val));
    return s as unknown as T;
  }
  if (Array.isArray(v)) return v.map(toPlain) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    out[k] = toPlain(val);
  }
  return out as T;
}

interface PollObj {
  readonly id: number;
  readonly presentation_id: number;
  readonly kind: "MultipleChoice" | "WordCloud";
  readonly question: string;
  readonly option_count: number;
  readonly status: "Draft" | "Active" | "Closed";
  readonly response_count: number;
  readonly results_visibility: "Shown" | "Hidden" | "Revealed";
}

function makeMcPoll(id = 1, optionCount = 3): PollObj {
  return toPlain(
    expectOk<PollObj>(
      Polling.create_poll(id, 1, "MultipleChoice", "Favorite runtime?", optionCount),
      `create MC poll ${id}`,
    ),
  );
}

function makeWcPoll(id = 2): PollObj {
  return toPlain(
    expectOk<PollObj>(
      Polling.create_poll(id, 1, "WordCloud", "Describe Taut in one word", 0),
      `create WC poll ${id}`,
    ),
  );
}

// =============================================================================
// 1. Artifact & Build Hygiene Checks
// =============================================================================

test("emitted artifacts include .mjs, .d.ts, .d.mts, and VLQ .mjs.map with zero 'any'", () => {
  for (const mod of ["Workshop.Polling", "Workshop.Room", "Workshop.Wire"]) {
    assert(existsSync(resolve(DIST_DIR, `${mod}.mjs`)), `${mod}.mjs exists`);
    assert(existsSync(resolve(DIST_DIR, `${mod}.d.ts`)), `${mod}.d.ts exists`);
    assert(existsSync(resolve(DIST_DIR, `${mod}.d.mts`)), `${mod}.d.mts exists`);
    assert(existsSync(resolve(DIST_DIR, `${mod}.mjs.map`)), `${mod}.mjs.map exists`);
    const dts = readFileSync(resolve(DIST_DIR, `${mod}.d.ts`), "utf8");
    assert(!dts.includes(": any"), `${mod}.d.ts has zero 'any'`);
    const map = JSON.parse(
      readFileSync(resolve(DIST_DIR, `${mod}.mjs.map`), "utf8"),
    ) as { version: number; mappings: string };
    assertEq(map.version, 3, `${mod}.mjs.map version`);
    assert(map.mappings.length > 0, `${mod}.mjs.map non-empty mappings`);
  }
});

// =============================================================================
// 2. Nominal ID Smart Constructors & Core.Option Helpers
// =============================================================================

test("opaque ID constructors & Core.Option helpers accept valid inputs and reject invalid", () => {
  assertEq(expectOk(Polling.make_presentation_id(1), "pres id 1"), 1, "pres 1");
  assertEq(expectOk(Polling.make_poll_id(42), "poll id 42"), 42, "poll 42");
  assertEq(expectOk(Polling.make_poll_option_id(7), "opt id 7"), 7, "opt 7");
  assertEq(
    expectOk(Polling.make_participant_id("part-abc"), "participant id"),
    "part-abc",
    "participant id",
  );

  expectFail(Polling.make_presentation_id(0), "Workshop.Polling.PollError.InvalidId", "pres 0");
  expectFail(Polling.make_poll_id(-5), "Workshop.Polling.PollError.InvalidId", "poll -5");
  expectFail(Polling.make_poll_option_id(0), "Workshop.Polling.PollError.InvalidId", "opt 0");
  expectFail(Polling.make_participant_id(""), "Workshop.Polling.PollError.InvalidId", "empty participant");

  const noneOpt = expectOk<{ tag: string }>(
    Polling.active_poll_id({ tag: "NoActivePoll" }),
    "active_poll_id none",
  );
  assertEq(noneOpt.tag, "None", "NoActivePoll -> Option.None");

  const p1 = makeMcPoll(11, 2);
  const someOpt = expectOk<{ tag: string; value?: number }>(
    Polling.active_poll_id({ tag: "ActivePoll", value: p1 }),
    "active_poll_id some",
  );
  assertEq(someOpt.tag, "Some", "ActivePoll -> Option.Some");
  assertEq(someOpt.value, 11, "ActivePoll -> Some(11)");
});

// =============================================================================
// 3. Poll Creation (with Core.Text.trim), Activation, Closing & Edit Lock
// =============================================================================

test("create_poll & create_poll_trimmed enforce question and kind/option_count invariants", () => {
  const mc = makeMcPoll(1, 4);
  assertEq(mc.status, "Draft", "mc initial status");
  assertEq(mc.response_count, 0, "mc initial response_count");
  assertEq(mc.results_visibility, "Shown", "mc initial visibility");

  const trimmed = expectOk<PollObj>(
    Polling.create_poll_trimmed(2, 1, "MultipleChoice", "   Favorite engine?  \n", 2),
    "create_poll_trimmed",
  );
  assertEq(trimmed.question, "Favorite engine?", "question trimmed");

  expectFail(
    Polling.create_poll_trimmed(3, 1, "MultipleChoice", "   \t\n  ", 2),
    "Workshop.Polling.PollError.InvalidQuestion",
    "whitespace-only trimmed question",
  );
  expectFail(
    Polling.create_poll(4, 1, "MultipleChoice", "Too few?", 1),
    "Workshop.Polling.PollError.InvalidOptionCount",
    "mc option_count=1",
  );
  expectFail(
    Polling.create_poll(5, 1, "WordCloud", "Bad WC?", 2),
    "Workshop.Polling.PollError.WordCloudHasOptions",
    "wc option_count=2",
  );
});

test("activate_poll, close_poll, edit_poll, accept_response, clear_responses preserve all L3 invariants", () => {
  const p1 = makeMcPoll(1, 3);
  const p2 = makeWcPoll(2);

  // Activate p1 from NoActivePoll
  const r1 = expectOk<{ activated: PollObj; closed_previous: { tag: string }; revision: number }>(
    Polling.activate_poll(p1, { tag: "NoActivePoll" }, 0),
    "activate p1",
  );
  assertEq(r1.activated.status, "Active", "p1 active");
  assertEq(r1.closed_previous.tag, "NoPreviousPoll", "no previous");
  assertEq(r1.revision, 1, "rev 0 -> 1");

  // Activating p2 closes p1 atomically
  const p1Active = toPlain(r1.activated);
  const r2 = expectOk<{
    activated: PollObj;
    closed_previous: { tag: string; value?: PollObj };
    revision: number;
  }>(
    Polling.activate_poll(p2, { tag: "ActivePoll", value: p1Active }, 1),
    "activate p2 closing p1",
  );
  assertEq(r2.activated.id, 2, "p2 active");
  assertEq(r2.closed_previous.tag, "ClosedPoll", "p1 closed");
  assertEq(r2.closed_previous.value?.status, "Closed", "closed previous status");
  assertEq(r2.revision, 2, "rev 1 -> 2");

  // Accept response -> blocks edit_poll -> clear_responses -> re-enables edit_poll
  const resp1 = expectOk<{ poll: PollObj; revision: number }>(
    Polling.accept_response(toPlain(r2.activated), "alice", r2.revision),
    "accept response",
  );
  assertEq(resp1.poll.response_count, 1, "response_count 1");
  assertEq(resp1.revision, 3, "rev 2 -> 3");

  expectFail(
    Polling.edit_poll(toPlain(resp1.poll), "New question", 0, resp1.revision),
    "Workshop.Polling.PollError.PollHasResponses",
    "poll with responses cannot be edited",
  );

  const cleared = expectOk<{ poll: PollObj; revision: number }>(
    Polling.clear_responses(toPlain(resp1.poll), resp1.revision),
    "clear responses",
  );
  assertEq(cleared.poll.response_count, 0, "cleared count 0");
  const edited = expectOk<{ poll: PollObj; revision: number }>(
    Polling.edit_poll(toPlain(cleared.poll), "Updated cloud prompt", 0, cleared.revision),
    "edit after clear",
  );
  assertEq(edited.poll.question, "Updated cloud prompt", "edited question");
  assertEq(edited.revision, cleared.revision + 1, "rev bumped");

  const closed = expectOk<{ poll: PollObj; revision: number }>(
    Polling.close_poll(toPlain(edited.poll), edited.revision),
    "close poll",
  );
  assertEq(closed.poll.status, "Closed", "poll closed");
  expectFail(
    Polling.accept_response(toPlain(closed.poll), "bob", closed.revision),
    "Workshop.Polling.PollError.PollNotActive",
    "closed poll rejects response",
  );
});

// =============================================================================
// 4. Phase 6B Core.Map, Core.Set & Core.Text Tallies, Deduplication & Hidden Projection
// =============================================================================

test("Core.Map option tallies, word-cloud frequencies, Core.Set dedup & hidden results confidentiality", () => {
  let tallies = new Map<number, number>();
  tallies = expectOk<Map<number, number>>(Polling.tally_vote(tallies, 1), "tally opt 1 #1");
  tallies = expectOk<Map<number, number>>(Polling.tally_vote(tallies, 2), "tally opt 2 #1");
  tallies = expectOk<Map<number, number>>(Polling.tally_vote(tallies, 1), "tally opt 1 #2");
  assert(tallies instanceof Map, "tally_vote returns JS Map");
  assertEq(tallies.get(1), 2, "opt 1 votes == 2");
  assertEq(tallies.get(2), 1, "opt 2 votes == 1");
  assertEq(expectOk(Polling.lookup_option_votes(tallies, 1), "lookup opt 1"), 2, "lookup 1");
  assertEq(expectOk(Polling.lookup_option_votes(tallies, 99), "lookup missing"), 0, "lookup 99");

  let cloud = new Map<string, number>();
  cloud = expectOk<Map<string, number>>(Polling.tally_word(cloud, "  fast  "), "tally fast #1");
  cloud = expectOk<Map<string, number>>(Polling.tally_word(cloud, "fast"), "tally fast #2");
  cloud = expectOk<Map<string, number>>(Polling.tally_word(cloud, "safe"), "tally safe");
  assertEq(cloud.get("fast"), 2, "cloud fast == 2");
  assertEq(cloud.get("safe"), 1, "cloud safe == 1");
  expectFail(Polling.tally_word(cloud, "   "), "Workshop.Polling.PollError.InvalidTerm", "empty term");

  let seen = new Set<string>();
  seen = expectOk<Set<string>>(Polling.record_participant(seen, "alice"), "record alice");
  seen = expectOk<Set<string>>(Polling.record_participant(seen, "bob"), "record bob");
  seen = expectOk<Set<string>>(Polling.record_participant(seen, "alice"), "dedup alice");
  assert(seen instanceof Set, "record_participant returns JS Set");
  assertEq(seen.size, 2, "unique participant count == 2");
  assertEq(expectOk(Polling.has_participated(seen, "alice"), "has alice"), true, "has alice");
  assertEq(expectOk(Polling.has_participated(seen, "zoe"), "has zoe"), false, "has zoe");

  // Hidden results projection MUST conceal BOTH option tallies AND word cloud frequencies!
  const poll = makeMcPoll(20, 2);
  const shownProj = expectOk<{
    hidden: boolean;
    vote_counts: { tag: string; value?: Map<number, number> };
    word_cloud: { tag: string; value?: Map<string, number> };
    participants: Set<string>;
  }>(Polling.project_results(poll, tallies, cloud, seen, 1), "project Shown");
  assertEq(shownProj.hidden, false, "shown not hidden");
  assertEq(shownProj.vote_counts.tag, "Visible", "shown vote_counts Visible");
  assertEq(shownProj.vote_counts.value?.get(1), 2, "visible opt 1 == 2");
  assertEq(shownProj.word_cloud.tag, "CloudVisible", "shown word_cloud CloudVisible");
  assertEq(shownProj.participants.size, 2, "participants set size 2");

  const hiddenUpd = expectOk<{ poll: PollObj; revision: number }>(
    Polling.set_hidden_results(poll, true, 1),
    "hide results",
  );
  const hiddenProj = expectOk<{
    hidden: boolean;
    vote_counts: { tag: string; value?: unknown };
    word_cloud: { tag: string; value?: unknown };
  }>(
    Polling.project_results(toPlain(hiddenUpd.poll), tallies, cloud, seen, hiddenUpd.revision),
    "project Hidden",
  );
  assertEq(hiddenProj.hidden, true, "hidden == true");
  assertEq(hiddenProj.vote_counts.tag, "Concealed", "vote_counts Concealed");
  assertEq("value" in hiddenProj.vote_counts, false, "no leaked vote_counts");
  assertEq(hiddenProj.word_cloud.tag, "CloudConcealed", "word_cloud CloudConcealed");
  assertEq("value" in hiddenProj.word_cloud, false, "no leaked word_cloud");

  // Reveal restores visibility
  const revUpd = expectOk<{ poll: PollObj; revision: number }>(
    Polling.reveal_results(toPlain(hiddenUpd.poll), hiddenUpd.revision),
    "reveal results",
  );
  const revProj = expectOk<{ hidden: boolean; vote_counts: { tag: string } }>(
    Polling.project_results(toPlain(revUpd.poll), tallies, cloud, seen, revUpd.revision),
    "project Revealed",
  );
  assertEq(revProj.hidden, false, "revealed not hidden");
  assertEq(revProj.vote_counts.tag, "Visible", "revealed Visible");
});

test("Workshop.Room roster, trimmed join-code rotation & Workshop.Wire Core.Text aggregation", () => {
  const rot = expectOk<{ join_code: string; join_code_version: number; revision: number }>(
    Room.rotate_join_code_trimmed("  EFF2026  ", 1, 0),
    "rotate_join_code_trimmed",
  );
  assertEq(rot.join_code, "EFF2026", "join code trimmed");
  assertEq(rot.join_code_version, 2, "join_code_version 2");
  assertEq(rot.revision, 1, "revision 1");

  const poll = makeMcPoll(30, 3);
  const act = expectOk<{
    room: {
      active_poll: { tag: string; value?: PollObj };
      join_code_version: number;
      poll_count: number;
      revision: number;
    };
  }>(
    Room.room_activate_poll(
      { active_poll: { tag: "NoActivePoll" }, join_code_version: 2, poll_count: 1, revision: 1 },
      poll,
    ),
    "room_activate_poll",
  );

  const roster0 = {
    room: toPlain(act.room),
    participants: new Set<string>(),
    option_tallies: new Map<number, number>(),
    word_frequencies: new Map<string, number>(),
  };
  const session = { id: "alice", join_code_version: 2, removed: false };
  const roster1 = expectOk<{
    room: { revision: number; active_poll: { tag: string; value?: PollObj } };
    participants: Set<string>;
    option_tallies: Map<number, number>;
  }>(Room.room_record_vote(roster0, session, 30, 1), "room_record_vote");
  assertEq(roster1.room.revision, 3, "revision bumped 2 -> 3");
  assertEq(roster1.participants.has("alice"), true, "alice recorded");
  assertEq(roster1.option_tallies.get(1), 1, "option 1 tally == 1");
  assertEq(expectOk(Room.room_participant_count(toPlain(roster1)), "participant count"), 1, "count == 1");

  // Workshop.Wire Core.Text helpers (`trim`, `has_whitespace`, `to_lower_ascii`, `is_empty`, `split`)
  assertEq(expectOk(Wire.validate_join_code("  TAUT26  "), "valid join code"), "TAUT26", "valid join code");
  expectFail(
    Wire.validate_join_code("HAS SPACE"),
    "Workshop.Wire.WireValidationError.InvalidJoinCode",
    "join code with whitespace rejected",
  );
  assertEq(
    expectOk(Wire.normalize_word_cloud_entry("  Zero   Leaks  "), "normalize word cloud"),
    "zero leaks",
    "normalized word cloud entry",
  );

  const cloudAgg = expectOk<Map<string, number>>(
    Wire.aggregate_word_cloud(
      ["  Fast  ", "SAFE", "fast", "  spam  ", "Fast", "   "],
      new Set(["spam"]),
    ),
    "aggregate_word_cloud",
  );
  assertEq(cloudAgg.get("fast"), 3, "fast == 3");
  assertEq(cloudAgg.get("safe"), 1, "safe == 1");
  assertEq(cloudAgg.has("spam"), false, "hidden term skipped");

  const [optTallies, uniquePids] = expectOk<[Map<number, number>, Set<string>]>(
    Wire.tally_unique_votes([
      [1, "alice"],
      [2, "bob"],
      [1, "alice"], // duplicate participant ignored
      [1, "carol"],
    ]),
    "tally_unique_votes",
  );
  assertEq(optTallies.get(1), 2, "unique votes for opt 1 == 2");
  assertEq(optTallies.get(2), 1, "unique votes for opt 2 == 1");
  assertEq(uniquePids.size, 3, "3 unique participants");
});

// =============================================================================
// 5. `<Type>.schema` Wire Codec Round-Trips & Negative Checks
// =============================================================================

test("<Type>.schema wire codecs round-trip DTOs, ADTs, @derive(Schema) opaques, Maps & Sets", () => {
  const pollSc = expectOk<{
    _decode: (v: unknown) => { ok: boolean; value?: unknown; errors?: Array<{ kind: string }> };
    _encode: (v: unknown) => unknown;
  }>(Wire.get_poll_wire_schema(), "get_poll_wire_schema");

  const projSc = expectOk<{
    _decode: (v: unknown) => { ok: boolean; value?: unknown; errors?: Array<{ kind: string }> };
    _encode: (v: unknown) => unknown;
  }>(Wire.get_results_wire_schema(), "get_results_wire_schema");

  const rosterSc = expectOk<{
    _decode: (v: unknown) => { ok: boolean; value?: unknown; errors?: Array<{ kind: string }> };
    _encode: (v: unknown) => unknown;
  }>(Wire.get_room_roster_wire_schema(), "get_room_roster_wire_schema");

  const optSc = expectOk<{
    _decode: (v: unknown) => { ok: boolean; value?: unknown; errors?: Array<{ kind: string }> };
    _encode: (v: unknown) => unknown;
  }>(Wire.get_poll_option_schema(), "get_poll_option_schema");

  const sessionSc = expectOk<{
    _decode: (v: unknown) => { ok: boolean; value?: unknown; errors?: Array<{ kind: string }> };
    _encode: (v: unknown) => unknown;
  }>(Wire.get_participant_session_schema(), "get_participant_session_schema");

  const tallySc = expectOk<{
    _decode: (v: unknown) => { ok: boolean; value?: unknown; errors?: Array<{ kind: string }> };
    _encode: (v: unknown) => unknown;
  }>(Wire.get_option_tally_schema(), "get_option_tally_schema");

  // PollOption & ParticipantSession direct domain struct schemas
  const optDec = optSc._decode({ id: 3, label: "Bun" });
  assert(optDec.ok, "PollOption.schema._decode ok");
  assertEq(JSON.stringify(optSc._encode(optDec.value)), JSON.stringify({ id: 3, label: "Bun" }), "PollOption round-trip");
  assert(!optSc._decode({ id: 3, label: "" }).ok, "PollOption empty label rejected");

  const sessDec = sessionSc._decode({ id: "alice", join_code_version: 2, removed: false });
  assert(sessDec.ok, "ParticipantSession.schema._decode ok");
  assert(!sessionSc._decode({ id: "", join_code_version: 2, removed: false }).ok, "ParticipantSession empty ParticipantId rejected");

  const pollWire = {
    id: 7,
    presentation_id: 2,
    kind: "MultipleChoice",
    question: "Best verifier?",
    option_count: 3,
    status: "Active",
    response_count: 4,
    results_visibility: "Shown",
  };
  const decPoll = pollSc._decode(pollWire);
  assert(decPoll.ok, `PollWireDto.schema._decode failed: ${JSON.stringify(decPoll)}`);
  assertEq(JSON.stringify(pollSc._encode(decPoll.value)), JSON.stringify(pollWire), "PollWireDto.schema round-trip");

  // Json.decode_string inside Taut for PollWireDto
  const decodedPoll = expectOk<PollObj>(
    Wire.decode_poll_wire_json(JSON.stringify(pollWire)),
    "decode_poll_wire_json",
  );
  assertEq(decodedPoll.id, 7, "decoded poll id");
  assertEq(decodedPoll.question, "Best verifier?", "decoded poll question");

  // ResultsWireDto with Map(PollOptionId, Int), Map(Text, Int) including __proto__/constructor, Set(ParticipantId)
  const projWire = {
    poll_id: 7,
    status: "Active",
    kind: "WordCloud",
    hidden: false,
    vote_counts: { tag: "Visible", value: [[2, 5], [1, 9]] },
    word_cloud: { tag: "CloudVisible", value: [["toString", 1], ["__proto__", 2], ["alpha", 4]] },
    participants: ["zoe", "__proto__", "alice"],
    total_responses: 14,
    revision: 8,
  };
  const decProj = projSc._decode(projWire);
  assert(decProj.ok, `ResultsWireDto.schema._decode failed: ${JSON.stringify(decProj)}`);
  const encProj = projSc._encode(decProj.value) as {
    vote_counts: { tag: string; value: unknown };
    word_cloud: { tag: string; value: unknown };
    participants: string[];
  };
  // Canonical sorted order on wire
  assertEq(JSON.stringify(encProj.vote_counts.value), JSON.stringify([[1, 9], [2, 5]]), "canonical sorted option tallies");
  assertEq(
    JSON.stringify(encProj.word_cloud.value),
    JSON.stringify([["__proto__", 2], ["alpha", 4], ["toString", 1]]),
    "canonical sorted word cloud including __proto__",
  );
  assertEq(
    JSON.stringify(encProj.participants),
    JSON.stringify(["__proto__", "alice", "zoe"]),
    "canonical sorted participants set",
  );
  assertEq(({} as Record<string, unknown>).polluted, undefined, "zero prototype pollution");

  // End-to-end Json.decode_string for ResultsWireDto & RoomRosterWireDto
  const jsonProj = expectOk<{
    vote_counts: { tag: string; value?: Map<number, number> };
    word_cloud: { tag: string; value?: Map<string, number> };
    participants: Set<string>;
  }>(Wire.decode_results_wire_json(JSON.stringify(projWire)), "decode_results_wire_json");
  assert(jsonProj.vote_counts.value instanceof Map, "JSON decoded vote_counts is Map");
  assertEq(jsonProj.vote_counts.value.get(1), 9, "JSON decoded opt 1 == 9");
  assertEq(jsonProj.word_cloud.value?.get("__proto__"), 2, "JSON decoded __proto__ key preserved");
  assert(jsonProj.participants.has("__proto__"), "JSON decoded Set has __proto__");

  const rosterWire = {
    join_code_version: 2,
    poll_count: 1,
    revision: 5,
    participants: ["bob", "alice"],
    option_tallies: [[2, 1], [1, 3]],
    word_frequencies: [["taut", 4]],
  };
  assert(rosterSc._decode(rosterWire).ok, "RoomRosterWireDto.schema._decode ok");
  const jsonRoster = expectOk<{
    participants: Set<string>;
    option_tallies: Map<number, number>;
  }>(Wire.decode_room_roster_wire_json(JSON.stringify(rosterWire)), "decode_room_roster_wire_json");
  assertEq(jsonRoster.participants.size, 2, "roster participants size");
  assertEq(jsonRoster.option_tallies.get(1), 3, "roster opt 1 == 3");

  // Negative schema rejections
  const badEmptyQ = pollSc._decode({ ...pollWire, question: "" });
  assert(!badEmptyQ.ok, "empty question MUST fail PollWireDto struct invariant");

  const badOpaque = pollSc._decode({ ...pollWire, id: 0 });
  assert(!badOpaque.ok, "PollId == 0 MUST fail opaque invariant");

  const badDupKey = tallySc._decode([[1, 2], [1, 3]]);
  assert(!badDupKey.ok, "duplicate Map key MUST fail schema decode");
});

// =============================================================================
// 6. Hostile-JS Boundary Hardening (Proxy, Map, Set, Invariants, __proto__)
// =============================================================================

test("hostile-JS: domain/struct/opaque invariants, NaN, Proxy TOCTOU, __proto__, and Map/Set attacks", () => {
  const validPoll = makeMcPoll(50, 3);

  // Domain & struct invariant bypass attempts
  expectBoundaryFail(Polling.close_poll({ ...validPoll, response_count: -1 }, 0), "neg response_count");
  expectBoundaryFail(Polling.close_poll({ ...validPoll, response_count: 1_000_001 }, 0), "overflow response_count");
  expectBoundaryFail(Polling.close_poll(validPoll, -1), "neg revision");
  expectBoundaryFail(Polling.close_poll({ ...validPoll, option_count: 1 }, 0), "MC option_count=1");
  expectBoundaryFail(Polling.close_poll({ ...validPoll, kind: "WordCloud", option_count: 2 }, 0), "WC option_count=2");
  expectBoundaryFail(Polling.close_poll({ ...validPoll, question: "" }, 0), "empty question");
  expectBoundaryFail(Polling.close_poll({ ...validPoll, id: 0 }, 0), "opaque PollId=0");
  expectBoundaryFail(
    Room.room_close_active_poll({
      active_poll: { tag: "ActivePoll", value: validPoll },
      join_code_version: 1,
      poll_count: 1,
      revision: 0,
    }),
    "RoomState ActivePoll with Draft status",
  );

  // NaN / Infinity / floats / boxed / lone surrogate
  for (const badNum of [NaN, Infinity, -Infinity, 1.5, "1", null, undefined, 1n]) {
    expectBoundaryFail(Polling.make_poll_id(badNum), `bad poll_id ${String(badNum)}`);
  }
  // eslint-disable-next-line no-new-wrappers
  expectBoundaryFail(Polling.make_poll_id(new Number(5)), "boxed Number");
  // eslint-disable-next-line no-new-wrappers
  expectBoundaryFail(Polling.make_participant_id(new String("alice")), "boxed String");
  expectBoundaryFail(Polling.make_participant_id("\uD800"), "lone UTF-16 surrogate");

  // Hostile Map & Set attacks
  expectBoundaryFail(Polling.lookup_option_votes({ 1: 5 }, 1), "plain object passed as Core.Map");
  expectBoundaryFail(Polling.lookup_option_votes(new Map([[0, 5]]), 1), "Map with invalid opaque PollOptionId=0");
  expectBoundaryFail(Polling.has_participated(["alice"], "alice"), "Array passed as Core.Set");
  expectBoundaryFail(Polling.has_participated(new Set([""]), "alice"), "Set with empty ParticipantId");

  // Mutating Proxy TOCTOU
  let reads = 0;
  const toctouProxy = new Proxy(
    { ...validPoll },
    {
      get(target, prop, receiver) {
        if (prop === "response_count") {
          reads++;
          return reads === 1 ? 0 : -999;
        }
        return Reflect.get(target, prop, receiver);
      },
    },
  );
  const toctouRes = Polling.clear_responses(toctouProxy, 0) as Outcome<{ poll: PollObj }>;
  if (toctouRes.ok) {
    assertEq(toctouRes.value.poll.response_count, 0, "TOCTOU never leaked -999");
    assert(reads <= 2, `bounded getter reads (got ${reads})`);
  } else {
    expectBoundaryFail(toctouRes, "TOCTOU Proxy rejected");
  }

  // Throwing & revoked Proxy
  const throwingProxy = new Proxy({}, { get() { throw new Error("boom"); } });
  let threw = false;
  try {
    const r = Polling.close_poll(throwingProxy, 0);
    expectBoundaryFail(r, "throwing proxy BoundaryError");
    threw = true;
  } catch (e) {
    assert(e instanceof Error && e.message === "boom", "throwing proxy surfaced");
    threw = true;
  }
  assert(threw, "throwing proxy handled");

  const { proxy: revokedProxy, revoke } = Proxy.revocable({ ...validPoll }, {});
  revoke();
  let revokedHandled = false;
  try {
    const r = Polling.close_poll(revokedProxy, 0);
    expectBoundaryFail(r, "revoked proxy BoundaryError");
    revokedHandled = true;
  } catch (e) {
    assert(e instanceof TypeError, "revoked proxy TypeError");
    revokedHandled = true;
  }
  assert(revokedHandled, "revoked proxy handled");

  // Own __proto__ pollution & inherited prototype fields & precondition violation
  const polluted = JSON.parse(
    JSON.stringify(validPoll).replace("{", '{"__proto__":{"isAdmin":true},'),
  ) as unknown;
  expectFail(Polling.close_poll(polluted, 0), "Taut.Boundary.PrototypePollution", "own __proto__ rejected");
  expectBoundaryFail(Polling.close_poll(Object.create(validPoll), 0), "inherited fields rejected");
  expectFail(
    Polling.activate_poll({ ...validPoll, status: "Active" }, { tag: "NoActivePoll" }, 0),
    "Taut.Boundary.PreconditionViolation",
    "activate_poll precondition enforced",
  );
});

// =============================================================================
// 7. L3 Z3 Verification Gate (`tautc verify --ci`)
// =============================================================================

test("L3 verification gate: Workshop.Polling & Workshop.Room achieve 100% Proved/ProvedModulo (0 Unknown/Underdetermined/Refuted/Vacuous)", () => {
  assert(TAUTC_BIN && existsSync(TAUTC_BIN), "tautc binary required for L3 verify --ci check");
  const ver = runCmd(TAUTC_BIN, ["verify", "--ci", "--json", WORKSHOP_DIR], REPO_ROOT);
  const raw = ver.stdout.trim();
  assert(raw.length > 0, `tautc verify returned empty stdout (stderr=${ver.stderr})`);
  const report = JSON.parse(raw) as {
    modules: Array<{
      module: string;
      level: string;
      functions: Array<{
        fnName: string;
        status: string;
        vacuity: { passed: boolean };
        okReachable: { passed: boolean };
        determinacy: { status: string };
        assumedDeps: string[];
        unverifiedDeps: string[];
      }>;
    }>;
  };

  for (const modName of ["Workshop.Polling", "Workshop.Room"]) {
    const mod = report.modules.find((m) => m.module === modName);
    assert(mod !== undefined, `missing ${modName} in verify report`);
    assertEq(mod.level, "L3", `${modName} level`);
    assert(mod.functions.length > 0, `${modName} has verified functions`);

    let provedCount = 0;
    let moduloCount = 0;
    for (const f of mod.functions) {
      assert(
        f.status === "Proved" || f.status === "ProvedModulo",
        `${modName}.${f.fnName} expected Proved|ProvedModulo, got ${f.status}`,
      );
      assert(f.vacuity.passed, `${modName}.${f.fnName} vacuity failed`);
      assert(f.okReachable.passed, `${modName}.${f.fnName} okReachable failed`);
      assert(
        f.determinacy.status !== "Underdetermined",
        `${modName}.${f.fnName} determinacy Underdetermined`,
      );
      assertEq(f.unverifiedDeps.length, 0, `${modName}.${f.fnName} unverifiedDeps empty`);
      if (f.status === "Proved") {
        provedCount++;
      } else {
        moduloCount++;
        assert(f.assumedDeps.length > 0, `${modName}.${f.fnName} ProvedModulo must declare CollectionLemma deps`);
        for (const dep of f.assumedDeps) {
          assert(
            dep.startsWith("tcb:"),
            `${modName}.${f.fnName} unexpected assumption ${dep}`,
          );
        }
      }
    }
    assert(provedCount > 0 && moduloCount > 0, `${modName} should exercise both bare Proved (${provedCount}) and CollectionLemma ProvedModulo (${moduloCount})`);
  }
});

// =============================================================================
// 8. Native C99 Build + ASan/UBSan Zero-Leak Execution (`examples/workshop/c99`)
// =============================================================================

test("native C99 Workshop.Tally compiles with -Wall -Wextra -Werror and runs under ASan/UBSan with 0 leaks / 0 UB", () => {
  assert(TAUTC_BIN && existsSync(TAUTC_BIN), "tautc binary required for C99 check");
  const cLibOut = mkTmp("ws_c99_lib_");
  const cNatOut = mkTmp("ws_c99_nat_");

  // 1. `tautc build --c` library build
  const bc = runCmd(TAUTC_BIN, ["build", "--c", "--no-cache", C99_DIR, "--out", cLibOut], REPO_ROOT);
  assert(bc.status === 0, `tautc build --c failed:\n${bc.stdout}\n${bc.stderr}`);
  const ccObj = runCmd("cc", [
    "-std=c99", "-O2", "-Wall", "-Wextra", "-Werror", "-c",
    "-o", join(cLibOut, "taut_module.o"),
    join(cLibOut, "taut_module.c"),
  ]);
  assert(ccObj.status === 0, `cc -O2 -c failed:\n${ccObj.stderr}`);

  // 2. `tautc build --native` executable with BOTH -O2 and ASan/UBSan + TAUT_RC_STATS
  const bn = runCmd(TAUTC_BIN, ["build", "--native", "--no-cache", C99_DIR, "--out", cNatOut], REPO_ROOT);
  assert(bn.status === 0, `tautc build --native failed:\n${bn.stdout}\n${bn.stderr}`);
  const cSrc = join(cNatOut, "taut_module.c");
  const binO2 = join(cNatOut, "tally_o2");
  const binSan = join(cNatOut, "tally_san");

  const ccO2 = runCmd("cc", ["-std=c99", "-O2", "-Wall", "-Wextra", "-Werror", "-o", binO2, cSrc]);
  assert(ccO2.status === 0, `cc -O2 failed:\n${ccO2.stderr}`);
  const ccSan = runCmd("cc", [
    "-std=c99", "-O1", "-g", "-Wall", "-Wextra", "-Werror",
    "-fsanitize=address,undefined", "-DTAUT_RC_STATS",
    "-o", binSan, cSrc,
  ]);
  assert(ccSan.status === 0, `cc ASan/UBSan failed:\n${ccSan.stderr}`);

  const runCase = (fnName: string, argsJson: string, checkFn: (val: unknown) => void) => {
    for (const [label, exe] of [["O2", binO2], ["ASan/UBSan", binSan]] as const) {
      const r = runCmd(exe, [fnName, argsJson]);
      assert(r.status === 0 && r.signal === null, `${label} ${fnName} failed (status=${r.status}, sig=${r.signal}): ${r.stderr}`);
      const parsed = JSON.parse(r.stdout.trim()) as { ok: boolean; value: unknown };
      assert(parsed.ok === true, `${label} ${fnName} not ok: ${r.stdout}`);
      checkFn(parsed.value);
      if (label === "ASan/UBSan") {
        const m = /TAUT_RC_STATS\s+allocs=(\d+)\s+frees=(\d+)\s+reuses=(\d+)/.exec(r.stderr);
        assert(m !== null, `missing TAUT_RC_STATS on ${fnName}: ${r.stderr}`);
        assertEq(Number(m[1]), Number(m[2]), `${fnName} Perceus RC zero-leak (allocs == frees)`);
      }
    }
  };

  runCase("Workshop.Tally.validate_join_code", '["  EFF2026  "]', (v) => {
    assertEq(JSON.stringify(v), JSON.stringify({ tag: "Some", values: ["EFF2026"] }), "c99 valid join code");
  });
  runCase("Workshop.Tally.validate_join_code", '["BAD CODE"]', (v) => {
    assertEq(JSON.stringify(v), JSON.stringify({ tag: "None" }), "c99 invalid join code");
  });
  runCase("Workshop.Tally.normalize_word", '["  Fast   and   SAFE  "]', (v) => {
    assertEq(JSON.stringify(v), JSON.stringify({ tag: "Some", values: ["fast and safe"] }), "c99 normalize_word");
  });
  runCase(
    "Workshop.Tally.summarize_votes",
    '[[1, 2, 1, 1, 3], ["alice", "bob", "alice", "carol", "dave"]]',
    (v) => {
      const s = v as { unique_participants: number; distinct_options: number; accepted_votes: number; max_option_votes: number };
      assertEq(s.unique_participants, 4, "c99 unique_participants");
      assertEq(s.distinct_options, 3, "c99 distinct_options");
      assertEq(s.accepted_votes, 4, "c99 accepted_votes");
      assertEq(s.max_option_votes, 2, "c99 max_option_votes");
    },
  );
  runCase(
    "Workshop.Tally.lookup_option_count",
    '[[1, 2, 1, 1], ["alice", "bob", "alice", "carol"], 1]',
    (v) => assertEq(v, 2, "c99 lookup_option_count(1) == 2"),
  );
  runCase(
    "Workshop.Tally.summarize_word_cloud",
    '[["  Fast  ", "SAFE", "fast", "  spam ", "Fast"], ["SPAM"]]',
    (v) => {
      const s = v as { distinct_terms: number; total_accepted: number; max_frequency: number };
      assertEq(s.distinct_terms, 2, "c99 distinct_terms");
      assertEq(s.total_accepted, 4, "c99 total_accepted");
      assertEq(s.max_frequency, 3, "c99 max_frequency");
    },
  );
  runCase(
    "Workshop.Tally.lookup_word_frequency",
    '[["  Fast  ", "SAFE", "fast", "  spam ", "Fast"], ["SPAM"], "FAST"]',
    (v) => assertEq(v, 3, "c99 lookup_word_frequency(FAST) == 3"),
  );
});

// Cleanup temporary build directories
for (const d of tempDirs) {
  try {
    rmSync(d, { recursive: true, force: true });
  } catch {
    // best-effort cleanup
  }
}

console.log(`Workshop Milestone 1 (${ENGINE}): ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
