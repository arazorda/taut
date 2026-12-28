/**
 * Workshop Milestone 1 — Dual-Runtime (Bun & Node) Verified JS Facade & Hostile-JS Suite
 *
 * Exercises the compiled L3-verified facades emitted by `tautc build --js --verified --opt --sourcemap`:
 *   - `Workshop.Polling.mjs`
 *   - `Workshop.Room.mjs`
 *
 * Usage:
 *   bun run examples/workshop/test/Polling.test.ts [/tmp/ws-dist]
 *   node examples/workshop/test/Polling.test.ts [/tmp/ws-dist]
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const DIST_DIR = resolve(
  process.argv[2] ?? process.env.WORKSHOP_DIST_DIR ?? "/tmp/ws-dist",
);

if (!existsSync(resolve(DIST_DIR, "Workshop.Polling.mjs"))) {
  console.error(
    `Missing compiled facades in ${DIST_DIR}. Build first with:\n` +
      `  tautc build --js --verified --opt --sourcemap examples/workshop --out ${DIST_DIR}`,
  );
  process.exit(1);
}

const Polling = (await import(
  pathToFileURL(resolve(DIST_DIR, "Workshop.Polling.mjs")).href
)) as Record<string, (...args: unknown[]) => unknown>;

const Room = (await import(
  pathToFileURL(resolve(DIST_DIR, "Workshop.Room.mjs")).href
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

function expectFail(res: unknown, expectedKind: string, label: string): {
  kind: string;
  details?: Record<string, unknown>;
} {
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
    console.error(`FAIL: ${name}`);
    console.error(`  ${err instanceof Error ? err.message : String(err)}`);
  }
}

// =============================================================================
// 1. Artifact & Build Hygiene Checks
// =============================================================================

test("emitted artifacts include .mjs, .d.ts, .d.mts, and VLQ .mjs.map", () => {
  for (const mod of ["Workshop.Polling", "Workshop.Room"]) {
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
// 2. Nominal ID Smart Constructors
// =============================================================================

test("opaque ID constructors accept valid IDs and reject invalid inputs", () => {
  assertEq(expectOk(Polling.make_presentation_id(1), "pres id 1"), 1, "pres 1");
  assertEq(expectOk(Polling.make_presentation_id(99), "pres id 99"), 99, "pres 99");
  assertEq(expectOk(Polling.make_poll_id(42), "poll id 42"), 42, "poll 42");
  assertEq(expectOk(Polling.make_poll_option_id(7), "opt id 7"), 7, "opt 7");
  assertEq(
    expectOk(Polling.make_participant_id("part-abc"), "participant id"),
    "part-abc",
    "participant id",
  );

  expectFail(
    Polling.make_presentation_id(0),
    "Workshop.Polling.PollError.InvalidId",
    "pres id 0",
  );
  expectFail(
    Polling.make_poll_id(-5),
    "Workshop.Polling.PollError.InvalidId",
    "poll id -5",
  );
  expectFail(
    Polling.make_poll_option_id(0),
    "Workshop.Polling.PollError.InvalidId",
    "opt id 0",
  );
  expectFail(
    Polling.make_participant_id(""),
    "Workshop.Polling.PollError.InvalidId",
    "empty participant id",
  );
});

// =============================================================================
// 3. Poll Creation & Structural Invariants
// =============================================================================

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

// Note: `taut_js` egress emits deeply frozen `_Out$*` instances with a custom
// frozen prototype (defending against `Object.prototype.then` hijacking), while
// facade ingress currently enforces `Object.getPrototypeOf(raw) === Object.prototype || null`.
// `toPlain` copies own enumerable fields into plain objects for facade-to-facade round-trips.
function toPlain<T>(v: T): T {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(toPlain) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    out[k] = toPlain(val);
  }
  return out as T;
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

test("create_poll enforces question and kind/option_count invariants", () => {
  const mc = makeMcPoll(1, 4);
  assertEq(mc.status, "Draft", "mc initial status");
  assertEq(mc.response_count, 0, "mc initial response_count");
  assertEq(mc.results_visibility, "Shown", "mc initial visibility");
  assertEq(mc.option_count, 4, "mc option_count");

  const wc = makeWcPoll(2);
  assertEq(wc.kind, "WordCloud", "wc kind");
  assertEq(wc.option_count, 0, "wc option_count");

  expectFail(
    Polling.create_poll(3, 1, "MultipleChoice", "", 3),
    "Workshop.Polling.PollError.InvalidQuestion",
    "empty question",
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

// =============================================================================
// 4. Activation & Closing (At-Most-One-Active Invariant)
// =============================================================================

test("activate_poll & close_poll maintain at-most-one-active invariant", () => {
  const p1 = makeMcPoll(1, 3);
  const p2 = makeWcPoll(2);

  // Activate p1 when no poll is active
  const r1 = expectOk<{
    activated: PollObj;
    closed_previous: { tag: string; value?: PollObj };
    revision: number;
  }>(
    Polling.activate_poll(p1, { tag: "NoActivePoll" }, 0),
    "activate p1",
  );
  assertEq(r1.activated.status, "Active", "p1 active");
  assertEq(r1.closed_previous.tag, "NoPreviousPoll", "no previous");
  assertEq(r1.revision, 1, "rev 0 -> 1");

  // Idempotent re-activation of p1 keeps revision unchanged
  const p1Active = toPlain(r1.activated);
  const r1Again = expectOk<{
    activated: PollObj;
    closed_previous: { tag: string };
    revision: number;
  }>(
    Polling.activate_poll(p1Active, { tag: "ActivePoll", value: p1Active }, 1),
    "re-activate p1 idempotent",
  );
  assertEq(r1Again.activated.status, "Active", "still active");
  assertEq(r1Again.closed_previous.tag, "NoPreviousPoll", "no previous closed");
  assertEq(r1Again.revision, 1, "revision unchanged");

  // Activating p2 automatically closes p1
  const r2 = expectOk<{
    activated: PollObj;
    closed_previous: { tag: string; value?: PollObj };
    revision: number;
  }>(
    Polling.activate_poll(p2, { tag: "ActivePoll", value: p1Active }, 1),
    "activate p2 closing p1",
  );
  assertEq(r2.activated.id, 2, "p2 activated");
  assertEq(r2.activated.status, "Active", "p2 status Active");
  assertEq(r2.closed_previous.tag, "ClosedPoll", "p1 closed");
  assertEq(r2.closed_previous.value?.id, 1, "closed previous id=1");
  assertEq(r2.closed_previous.value?.status, "Closed", "closed previous status");
  assertEq(r2.revision, 2, "rev 1 -> 2");

  // Close active p2 -> Closed, rev 2 -> 3
  const c2 = expectOk<{ poll: PollObj; revision: number }>(
    Polling.close_poll(toPlain(r2.activated), 2),
    "close p2",
  );
  assertEq(c2.poll.status, "Closed", "p2 now Closed");
  assertEq(c2.revision, 3, "rev 2 -> 3");

  // Closing an already-closed or draft poll is idempotent
  const c2Again = expectOk<{ poll: PollObj; revision: number }>(
    Polling.close_poll(toPlain(c2.poll), 3),
    "close p2 idempotent",
  );
  assertEq(c2Again.poll.status, "Closed", "remains Closed");
  assertEq(c2Again.revision, 3, "rev unchanged");

  const cDraft = expectOk<{ poll: PollObj; revision: number }>(
    Polling.close_poll(p1, 3),
    "close draft poll",
  );
  assertEq(cDraft.poll.status, "Draft", "draft unchanged");
  assertEq(cDraft.revision, 3, "rev unchanged");
});

// =============================================================================
// 5. Responses, Overflow Safety, Clear Responses, & Edit Poll Lock
// =============================================================================

test("accept_response only works on Active polls, bumps count & revision, blocks edit_poll", () => {
  const draft = makeMcPoll(10, 3);

  // Draft poll cannot accept responses
  expectFail(
    Polling.accept_response(draft, "alice", 0),
    "Workshop.Polling.PollError.PollNotActive",
    "respond to Draft",
  );

  // Edit works when response_count == 0 and preserves id
  const edited = expectOk<{ poll: PollObj; revision: number }>(
    Polling.edit_poll(draft, "Updated question?", 5, 0),
    "edit draft with 0 responses",
  );
  assertEq(edited.poll.id, 10, "edit preserves id");
  assertEq(edited.poll.question, "Updated question?", "edit updates question");
  assertEq(edited.poll.option_count, 5, "edit updates option_count");
  assertEq(edited.revision, 1, "edit bumps revision");

  // Activate and accept two responses
  const act = expectOk<{ activated: PollObj; revision: number }>(
    Polling.activate_poll(toPlain(edited.poll), { tag: "NoActivePoll" }, edited.revision),
    "activate edited poll",
  );
  const resp1 = expectOk<{ poll: PollObj; revision: number }>(
    Polling.accept_response(toPlain(act.activated), "alice", act.revision),
    "accept response 1",
  );
  assertEq(resp1.poll.response_count, 1, "count 0 -> 1");
  assertEq(resp1.revision, act.revision + 1, "rev bumped");

  const resp2 = expectOk<{ poll: PollObj; revision: number }>(
    Polling.accept_response(toPlain(resp1.poll), "bob", resp1.revision),
    "accept response 2",
  );
  assertEq(resp2.poll.response_count, 2, "count 1 -> 2");
  assertEq(resp2.revision, resp1.revision + 1, "rev bumped again");

  // Poll with response_count > 0 ALWAYS fails PollHasResponses on edit_poll
  const resp2Poll = toPlain(resp2.poll);
  const err = expectFail(
    Polling.edit_poll(resp2Poll, "Cannot edit now", 4, resp2.revision),
    "Workshop.Polling.PollError.PollHasResponses",
    "edit with responses",
  );
  assertEq(err.details?.poll_id, 10, "PollHasResponses poll_id");
  assertEq(err.details?.response_count, 2, "PollHasResponses response_count");

  // Even with invalid question, response_count > 0 still fails PollHasResponses first
  expectFail(
    Polling.edit_poll(resp2Poll, "", 1, resp2.revision),
    "Workshop.Polling.PollError.PollHasResponses",
    "edit with responses precedence",
  );

  // Close poll -> Closed poll rejects responses
  const closed = expectOk<{ poll: PollObj; revision: number }>(
    Polling.close_poll(resp2Poll, resp2.revision),
    "close poll",
  );
  const closedPoll = toPlain(closed.poll);
  expectFail(
    Polling.accept_response(closedPoll, "carol", closed.revision),
    "Workshop.Polling.PollError.PollNotActive",
    "respond to Closed",
  );

  // Clear responses resets count to 0, bumps revision, and re-enables edit_poll
  const cleared = expectOk<{ poll: PollObj; revision: number }>(
    Polling.clear_responses(closedPoll, closed.revision),
    "clear responses",
  );
  assertEq(cleared.poll.response_count, 0, "cleared count == 0");
  assertEq(cleared.poll.id, 10, "cleared preserves id");
  assertEq(cleared.revision, closed.revision + 1, "clear bumps revision");

  const editedAfterClear = expectOk<{ poll: PollObj; revision: number }>(
    Polling.edit_poll(toPlain(cleared.poll), "Editable again!", 2, cleared.revision),
    "edit after clear",
  );
  assertEq(editedAfterClear.poll.option_count, 2, "option_count updated");
  assertEq(editedAfterClear.revision, cleared.revision + 1, "rev bumped");
});

test("boundary limits prevent overflow on response_count and revision", () => {
  const maxRespPoll: PollObj = {
    id: 99,
    presentation_id: 1,
    kind: "MultipleChoice",
    question: "At capacity",
    option_count: 2,
    status: "Active",
    response_count: 1_000_000,
    results_visibility: "Shown",
  };
  expectFail(
    Polling.accept_response(maxRespPoll, "alice", 10),
    "Workshop.Polling.PollError.ResponseLimitExceeded",
    "response_count at ResponseCount.max",
  );

  const activePoll: PollObj = { ...maxRespPoll, response_count: 5 };
  expectFail(
    Polling.accept_response(activePoll, "alice", 1_000_000_000),
    "Workshop.Polling.PollError.RevisionLimitExceeded",
    "revision at Revision.max",
  );
  expectFail(
    Polling.clear_responses(activePoll, 1_000_000_000),
    "Workshop.Polling.PollError.RevisionLimitExceeded",
    "clear_responses at Revision.max",
  );
});

// =============================================================================
// 6. Results Visibility & Hidden Vote Confidentiality
// =============================================================================

test("set_hidden_results / reveal_results / project_results never expose hidden vote counts", () => {
  const poll = makeMcPoll(20, 2);
  const rawCounts = [
    { option_id: 1, votes: 14 },
    { option_id: 2, votes: 29 },
  ];

  // Shown -> vote_counts Visible
  const shownProj = expectOk<{
    hidden: boolean;
    vote_counts: { tag: string; value?: Array<{ option_id: number; votes: number }> };
  }>(Polling.project_results(poll, rawCounts, 1), "project Shown");
  assertEq(shownProj.hidden, false, "shown.hidden");
  assertEq(shownProj.vote_counts.tag, "Visible", "shown visible");
  assertEq(shownProj.vote_counts.value?.length, 2, "2 option counts");

  // set_hidden_results(true) -> Hidden; project_results -> Concealed
  const hiddenUpd = expectOk<{ poll: PollObj; revision: number }>(
    Polling.set_hidden_results(poll, true, 1),
    "set hidden true",
  );
  assertEq(hiddenUpd.poll.results_visibility, "Hidden", "visibility Hidden");
  assertEq(hiddenUpd.revision, 2, "rev 1 -> 2");

  const hiddenPoll = toPlain(hiddenUpd.poll);
  const hiddenProj = expectOk<{
    hidden: boolean;
    vote_counts: { tag: string; value?: unknown };
  }>(
    Polling.project_results(hiddenPoll, rawCounts, hiddenUpd.revision),
    "project Hidden",
  );
  assertEq(hiddenProj.hidden, true, "hiddenProj.hidden == true");
  assertEq(hiddenProj.vote_counts.tag, "Concealed", "hiddenProj vote_counts Concealed");
  assertEq("value" in hiddenProj.vote_counts, false, "no leaked vote counts field");

  // reveal_results -> Revealed (bumps revision), project_results -> Visible
  const revUpd = expectOk<{ poll: PollObj; revision: number }>(
    Polling.reveal_results(hiddenPoll, hiddenUpd.revision),
    "reveal results",
  );
  assertEq(revUpd.poll.results_visibility, "Revealed", "visibility Revealed");
  assertEq(revUpd.revision, 3, "rev 2 -> 3");

  const revPoll = toPlain(revUpd.poll);
  const revProj = expectOk<{
    hidden: boolean;
    vote_counts: { tag: string; value?: Array<{ option_id: number; votes: number }> };
  }>(Polling.project_results(revPoll, rawCounts, revUpd.revision), "project Revealed");
  assertEq(revProj.hidden, false, "revealed not hidden");
  assertEq(revProj.vote_counts.tag, "Visible", "revealed Visible");

  // reveal_results on already Revealed is idempotent
  const revIdem = expectOk<{ poll: PollObj; revision: number }>(
    Polling.reveal_results(revPoll, revUpd.revision),
    "reveal idempotent",
  );
  assertEq(revIdem.poll.results_visibility, "Revealed", "stays Revealed");
  assertEq(revIdem.revision, 3, "rev unchanged");

  // Hiding overrides Revealed -> Hidden and conceals counts again!
  const reHidden = expectOk<{ poll: PollObj; revision: number }>(
    Polling.set_hidden_results(revPoll, true, revUpd.revision),
    "re-hide Revealed -> Hidden",
  );
  assertEq(reHidden.poll.results_visibility, "Hidden", "Revealed overridden to Hidden");
  assertEq(reHidden.revision, 4, "rev 3 -> 4");

  const reHiddenProj = expectOk<{ hidden: boolean; vote_counts: { tag: string } }>(
    Polling.project_results(toPlain(reHidden.poll), rawCounts, reHidden.revision),
    "project re-hidden",
  );
  assertEq(reHiddenProj.hidden, true, "re-hidden");
  assertEq(reHiddenProj.vote_counts.tag, "Concealed", "concealed again");
});

// =============================================================================
// 7. Workshop.Room Cross-Module State Machine
// =============================================================================

test("Workshop.Room verifies join code rotation, participant auth, and room-level activation", () => {
  const rot = expectOk<{
    join_code: string;
    join_code_version: number;
    revision: number;
  }>(Room.rotate_join_code("EFF2026", 1, 0), "rotate join code");
  assertEq(rot.join_code, "EFF2026", "join code updated");
  assertEq(rot.join_code_version, 2, "version 1 -> 2");
  assertEq(rot.revision, 1, "revision 0 -> 1");

  const staleSession = { id: "p-1", join_code_version: 1, removed: false };
  const validSession = { id: "p-1", join_code_version: 2, removed: false };
  const removedSession = { id: "p-2", join_code_version: 2, removed: true };

  expectFail(
    Room.authorize_participant(staleSession, rot.join_code_version),
    "Workshop.Room.RoomError.JoinCodeChanged",
    "stale join code rejected",
  );
  expectFail(
    Room.authorize_participant(removedSession, rot.join_code_version),
    "Workshop.Room.RoomError.ParticipantRemoved",
    "removed participant rejected",
  );
  assertEq(
    expectOk(Room.authorize_participant(validSession, rot.join_code_version), "valid session"),
    true,
    "valid session allowed",
  );

  // Room activation -> accept response -> close
  const poll = makeMcPoll(30, 3);
  const initialRoom = {
    active_poll: { tag: "NoActivePoll" },
    join_code_version: rot.join_code_version,
    poll_count: 1,
    revision: rot.revision,
  };
  const act = expectOk<{
    room: {
      active_poll: { tag: string; value?: PollObj };
      revision: number;
      join_code_version: number;
      poll_count: number;
    };
    activated: PollObj;
  }>(Room.room_activate_poll(initialRoom, poll), "room_activate_poll");
  assertEq(act.activated.status, "Active", "room poll active");
  assertEq(act.room.revision, 2, "room rev 1 -> 2");

  const actRoom = toPlain(act.room);
  // Wrong poll id rejected
  expectFail(
    Room.room_accept_response(actRoom, validSession, 999),
    "Workshop.Room.RoomError.WrongPollNotActive",
    "wrong poll id",
  );
  // Stale session rejected
  expectFail(
    Room.room_accept_response(actRoom, staleSession, 30),
    "Workshop.Room.RoomError.JoinCodeChanged",
    "stale session on respond",
  );
  // Removed participant rejected
  expectFail(
    Room.room_accept_response(actRoom, removedSession, 30),
    "Workshop.Room.RoomError.ParticipantRemoved",
    "removed participant on respond",
  );
  // Valid response increments active poll count and room revision
  const afterVote = expectOk<{
    active_poll: { tag: string; value?: PollObj };
    revision: number;
  }>(Room.room_accept_response(actRoom, validSession, 30), "room accept response");
  assertEq(afterVote.active_poll.value?.response_count, 1, "active poll count 1");
  assertEq(afterVote.revision, 3, "room rev 2 -> 3");

  // Close active poll -> NoActivePoll
  const afterClose = expectOk<{
    active_poll: { tag: string };
    revision: number;
  }>(Room.room_close_active_poll(toPlain(afterVote)), "room close active");
  assertEq(afterClose.active_poll.tag, "NoActivePoll", "no active poll");
  assertEq(afterClose.revision, 4, "room rev 3 -> 4");

  expectFail(
    Room.room_accept_response(toPlain(afterClose), validSession, 30),
    "Workshop.Room.RoomError.NoActivePollToRespond",
    "respond when no active poll",
  );
});

// =============================================================================
// 8. Hostile-JS Boundary Hardening Tests
// =============================================================================

test("hostile-JS: negative response_count, out-of-range domains, and struct invariant violations rejected", () => {
  const validPoll = makeMcPoll(50, 3);

  // Negative response_count
  const negRespKind = expectBoundaryFail(
    Polling.close_poll({ ...validPoll, response_count: -1 }, 0),
    "negative response_count",
  );
  assert(
    negRespKind === "Taut.Boundary.RangeError" ||
      negRespKind === "Taut.Boundary.InvariantViolation",
    `expected RangeError/InvariantViolation, got ${negRespKind}`,
  );

  // Overflowing response_count (> 1_000_000)
  expectBoundaryFail(
    Polling.close_poll({ ...validPoll, response_count: 1_000_001 }, 0),
    "response_count > max",
  );

  // Negative revision
  expectBoundaryFail(
    Polling.close_poll(validPoll, -1),
    "negative revision",
  );

  // Struct invariant bypass: MultipleChoice with option_count = 1
  expectBoundaryFail(
    Polling.close_poll({ ...validPoll, option_count: 1 }, 0),
    "MultipleChoice option_count=1 invariant violation",
  );

  // Struct invariant bypass: WordCloud with option_count = 2
  expectBoundaryFail(
    Polling.close_poll({ ...validPoll, kind: "WordCloud", option_count: 2 }, 0),
    "WordCloud option_count=2 invariant violation",
  );

  // Struct invariant bypass: empty question
  expectBoundaryFail(
    Polling.close_poll({ ...validPoll, question: "" }, 0),
    "empty question invariant violation",
  );

  // Opaque ID invariant bypass: poll id = 0
  expectBoundaryFail(
    Polling.close_poll({ ...validPoll, id: 0 }, 0),
    "PollId == 0 opaque invariant violation",
  );

  // RoomState invariant bypass: ActivePoll holding a Draft poll
  expectBoundaryFail(
    Room.room_close_active_poll({
      active_poll: { tag: "ActivePoll", value: validPoll },
      join_code_version: 1,
      poll_count: 1,
      revision: 0,
    }),
    "RoomState ActivePoll with Draft status",
  );
});

test("hostile-JS: NaN, Infinity, floats, boxed primitives, and lone UTF-16 surrogates rejected", () => {
  const validPoll = makeMcPoll(51, 3);

  for (const badNum of [NaN, Infinity, -Infinity, 1.5, -0.5, "1", null, undefined, 1n]) {
    expectBoundaryFail(
      Polling.close_poll(validPoll, badNum),
      `bad revision ${String(badNum)}`,
    );
    expectBoundaryFail(
      Polling.make_poll_id(badNum),
      `bad poll id ${String(badNum)}`,
    );
  }

  // Boxed primitives
  // eslint-disable-next-line no-new-wrappers
  expectBoundaryFail(Polling.make_poll_id(new Number(5)), "boxed Number");
  // eslint-disable-next-line no-new-wrappers
  expectBoundaryFail(Polling.make_participant_id(new String("alice")), "boxed String");

  // Lone UTF-16 surrogate
  expectBoundaryFail(
    Polling.make_participant_id("\uD800"),
    "lone UTF-16 high surrogate",
  );
});

test("hostile-JS: mutating Proxy (TOCTOU), throwing Proxy, and revoked Proxy defended", () => {
  const validPoll = makeMcPoll(52, 3);

  // Mutating TOCTOU Proxy: first read returns 0 (valid), second read returns -999 (invalid)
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
  // Single-read ingress snapshot ensures either clean snapshot (0) or clean BoundaryError, NEVER -999 leaking!
  const toctouRes = Polling.clear_responses(toctouProxy, 0) as Outcome<{ poll: PollObj }>;
  if (toctouRes.ok) {
    assertEq(toctouRes.value.poll.response_count, 0, "TOCTOU never leaked negative value");
    assert(reads <= 2, `bounded getter reads (got ${reads})`);
  } else {
    expectBoundaryFail(toctouRes, "TOCTOU Proxy rejected cleanly");
  }

  // Throwing Proxy must not crash uncaught or corrupt state — must return BoundaryError or throw controlled error
  const throwingProxy = new Proxy(
    {},
    {
      get() {
        throw new Error("hostile getter boom");
      },
    },
  );
  let throwingCaught = false;
  try {
    const r = Polling.close_poll(throwingProxy, 0);
    expectBoundaryFail(r, "throwing proxy returns BoundaryError");
    throwingCaught = true;
  } catch (e) {
    assert(
      e instanceof Error && e.message === "hostile getter boom",
      "throwing proxy surfaced cleanly",
    );
    throwingCaught = true;
  }
  assert(throwingCaught, "throwing proxy handled");

  // Revoked Proxy
  const { proxy: revokedProxy, revoke } = Proxy.revocable({ ...validPoll }, {});
  revoke();
  let revokedHandled = false;
  try {
    const r = Polling.close_poll(revokedProxy, 0);
    expectBoundaryFail(r, "revoked proxy returns BoundaryError");
    revokedHandled = true;
  } catch (e) {
    assert(e instanceof TypeError, "revoked proxy TypeError");
    revokedHandled = true;
  }
  assert(revokedHandled, "revoked proxy handled");
});

test("hostile-JS: __proto__ pollution, inherited prototype fields, sparse arrays, and preconditions", () => {
  const validPoll = makeMcPoll(53, 3);

  // Own __proto__ property (JSON.parse style) must be rejected with PrototypePollution
  const polluted = JSON.parse(
    JSON.stringify(validPoll).replace("{", '{"__proto__":{"isAdmin":true},'),
  ) as unknown;
  expectFail(
    Polling.close_poll(polluted, 0),
    "Taut.Boundary.PrototypePollution",
    "own __proto__ rejected",
  );

  // Inherited fields via prototype chain (not own properties) must be rejected
  const protoCarrier = Object.create(validPoll) as Record<string, unknown>;
  expectBoundaryFail(
    Polling.close_poll(protoCarrier, 0),
    "inherited prototype fields rejected",
  );

  // Sparse array in project_results rejected
  // eslint-disable-next-line no-sparse-arrays
  const sparse = [{ option_id: 1, votes: 2 }, , { option_id: 2, votes: 3 }];
  expectFail(
    Polling.project_results(validPoll, sparse, 0),
    "Taut.Boundary.SparseArray",
    "sparse array rejected",
  );

  // Precondition violation: passing NoActivePoll when target is already Active
  const activePoll: PollObj = { ...validPoll, status: "Active" };
  expectFail(
    Polling.activate_poll(activePoll, { tag: "NoActivePoll" }, 0),
    "Taut.Boundary.PreconditionViolation",
    "activate_poll precondition enforced at JS boundary",
  );
});

test("copy-on-egress & deep-freeze immutability on returned snapshots", () => {
  const poll = makeMcPoll(54, 2);
  const inputCounts = [
    { option_id: 1, votes: 5 },
    { option_id: 2, votes: 8 },
  ];
  const proj = expectOk<{
    vote_counts: { tag: "Visible"; value: Array<{ option_id: number; votes: number }> };
  }>(Polling.project_results(poll, inputCounts, 1), "project for immutability");

  // Mutating caller's array after call does not mutate returned snapshot
  inputCounts[0]!.votes = 99999;
  inputCounts.push({ option_id: 3, votes: 1 });
  assertEq(proj.vote_counts.value.length, 2, "returned array length unaffected");
  assertEq(proj.vote_counts.value[0]!.votes, 5, "returned element votes unaffected");
  assert(Object.isFrozen(proj), "projection is frozen");
  assert(Object.isFrozen(proj.vote_counts), "vote_counts is frozen");
  assert(Object.isFrozen(proj.vote_counts.value), "vote_counts array is frozen");
});

const runtime =
  typeof (globalThis as Record<string, unknown>).Bun !== "undefined"
    ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}`
    : `Node ${process.version}`;

console.log(
  `[${runtime}] Workshop Milestone 1 facade suite: ${passed} passed, ${failed} failed (dist: ${DIST_DIR})`,
);

if (failed > 0) {
  process.exit(1);
}
