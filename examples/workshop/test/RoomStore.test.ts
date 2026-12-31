/**
 * Workshop Milestone 2 — Dual-Runtime (Bun `bun:sqlite` & Node `node:sqlite`)
 * End-to-End SQLite Persistence, Auth & Live Feed Suite
 *
 * Exercises compiled `Workshop.RoomStore.mjs` and `Workshop.Auth.mjs` built directly
 * against the pinned `std/` sidecar (`Std.Sql`, `Std.Crypto`, `Std.Clock`,
 * `Std.Random`, `Std.KeyedFeed`, `Std.Stream`, `Std.Channel`):
 *   1. SHA-256 migrations (apply, idempotency, tamper refusal) & CRUD
 *   2. Active poll transitions (at-most-one-active) & atomic transaction rollback
 *   3. `after_commit` + `Std.KeyedFeed` + `Feed.snapshot_then_changes` fan-out & zero-leak `Scope` exit
 *   4. Presenter-token create/list/constant-time verify/revoke/expiry + Facilitator HS256 JWT valid/expired/`alg:none`/bad-aud
 *   5. Deterministic `Sim*` reproducibility & Live WebCrypto parity
 *
 * Usage:
 *   bun run examples/workshop/test/RoomStore.test.ts [--bin /tmp/tautc-workshop] [distDir]
 *   node examples/workshop/test/RoomStore.test.ts [--bin /tmp/tautc-workshop] [distDir]
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORKSHOP_DIR = resolve(__dirname, "..");
const REPO_ROOT = resolve(WORKSHOP_DIR, "../..");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const ENGINE = isBun ? "Bun (bun:sqlite)" : "Node (node:sqlite)";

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
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

const { bin: TAUTC_BIN, distDir: ARG_DIST_DIR } = parseArgs();
const tempDirs: string[] = [];
function mkTmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

let DIST_DIR = ARG_DIST_DIR;
if (!DIST_DIR || !existsSync(resolve(DIST_DIR, "Workshop.RoomStore.mjs"))) {
  if (!TAUTC_BIN || !existsSync(TAUTC_BIN)) {
    console.error(
      `Missing compiled Workshop.RoomStore.mjs and tautc binary. Pass --bin <path-to-tautc> or a prebuilt distDir.`,
    );
    process.exit(1);
  }
  DIST_DIR = mkTmp("ws_m2_dist_");
  const built = runCmd(
    TAUTC_BIN,
    ["build", "--js", "--opt", "--sourcemap", "--no-cache", WORKSHOP_DIR, "--out", DIST_DIR],
    REPO_ROOT,
  );
  if (built.status !== 0) {
    console.error(`Failed to build Workshop Milestone 2:\n${built.stdout}\n${built.stderr}`);
    process.exit(1);
  }
}

const RoomStore = (await import(
  pathToFileURL(resolve(DIST_DIR, "Workshop.RoomStore.mjs")).href
)) as Record<string, (...args: unknown[]) => unknown>;

const Auth = (await import(
  pathToFileURL(resolve(DIST_DIR, "Workshop.Auth.mjs")).href
)) as Record<string, (...args: unknown[]) => unknown>;

const Services = (await import(
  pathToFileURL(resolve(DIST_DIR, "_taut_services.mjs")).href
)) as {
  resetAllSimServices: (opts?: { seed?: number; startMs?: number }) => void;
  advanceSimClock: (deltaMs: number) => void;
};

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

function utf8BytesObj(s: string): { data: number[] } {
  return { data: Array.from(new TextEncoder().encode(s)) };
}

function b64urlJson(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed++;
  } catch (err) {
    failed++;
    console.error(`FAIL [${ENGINE}]: ${name}`);
    console.error(`  ${err instanceof Error ? err.message : String(err)}`);
  }
}

// =============================================================================
// 1. Auto-Emitted Pinned Sidecar Runtime Check
// =============================================================================

await test("sidecar runtimes (_taut_sql, _taut_services, _taut_stream, _taut_async) auto-emitted from pinned std/", () => {
  for (const rt of ["_taut_sql.mjs", "_taut_services.mjs", "_taut_stream.mjs", "_taut_async.mjs"]) {
    assert(existsSync(resolve(DIST_DIR, rt)), `missing auto-emitted ${rt}`);
  }
});

// =============================================================================
// 2. SQLite Migrations (SHA-256 + Tamper Refusal) & Full Workshop CRUD
// =============================================================================

await test("An ignored insert returns a typed failure instead of indexing an empty RETURNING result", async () => {
  const file = join(mkTmp("ws_empty_returning_"), "workshop.sqlite");
  expectOk(RoomStore.api_init_db(file), "initialize file database");
  const db = isBun
    ? new (await import("bun:sqlite")).Database(file)
    : new (await import("node:sqlite")).DatabaseSync(file);
  try {
    db.exec("CREATE TRIGGER skip_insert BEFORE INSERT ON presentations BEGIN SELECT RAISE(IGNORE); END;");
  } finally {
    db.close();
  }
  const result = RoomStore.api_create_room(file, "New room") as Outcome<unknown>;
  assert(!result.ok, "The insert unexpectedly returned a presentation");
  assertEq(result.error.kind, "Workshop.RoomStore.StoreError.SqlFailure", "ignored insert");
  assertEq(result.error.details?.[0], "Expected exactly one RETURNING row", "cardinality diagnostic");
});

await test("SQLite :memory: migrations, tamper refusal, presentation/poll CRUD, edit lock, hidden results, join-code rotation & participant removal", () => {
  const s = expectOk<{
    presentation_count: number;
    renamed_title: string;
    poll_count: number;
    edit_before_ok: boolean;
    edit_after_blocked: boolean;
    hidden_leaked_count: number;
    revealed_count_rows: number;
    stale_join_blocked: boolean;
    removed_participant_blocked: boolean;
    tamper_detected: boolean;
  }>(RoomStore.scenario_migrations_and_crud(), "scenario_migrations_and_crud");

  assertEq(s.tamper_detected, true, "SHA-256 migration tamper detected");
  assertEq(s.presentation_count, 2, "2 presentations created");
  assertEq(s.renamed_title, "Verified Taut Workshop", "presentation renamed");
  assertEq(s.poll_count, 1, "1 poll persisted");
  assertEq(s.edit_before_ok, true, "poll editable before responses");
  assertEq(s.edit_after_blocked, true, "poll with responses blocked with PollHasResponses");
  assertEq(s.hidden_leaked_count, 0, "hidden results expose 0 vote-count rows");
  assertEq(s.revealed_count_rows, 2, "revealed results expose 2 option tally rows");
  assertEq(s.stale_join_blocked, true, "stale join_code_version rejected");
  assertEq(s.removed_participant_blocked, true, "removed participant rejected");
});

// =============================================================================
// 3. Active Poll Switch (At-Most-One-Active) & Atomic Transaction Rollback
// =============================================================================

await test("SQLite active poll switch closes previous poll & failed transaction rolls back writes and drops after_commit", () => {
  const s = expectOk<{
    poll1_status_after_switch: string;
    poll2_status_after_switch: string;
    revision_after_switch: number;
    revision_after_rollback: number;
    rolled_back_poll_exists: boolean;
    committed_events_count: number;
    rolled_back_events_count: number;
  }>(RoomStore.scenario_active_poll_and_rollback(), "scenario_active_poll_and_rollback");

  assertEq(s.poll1_status_after_switch, "Closed", "poll 1 atomically closed when poll 2 activated");
  assertEq(s.poll2_status_after_switch, "Active", "poll 2 active");
  assertEq(s.committed_events_count, 2, "2 committed ActivePollChanged after_commit events");
  assertEq(s.revision_after_rollback, s.revision_after_switch, "rolled-back tx did NOT bump revision");
  assertEq(s.rolled_back_poll_exists, false, "rolled-back INSERT vanished cleanly");
  assertEq(s.rolled_back_events_count, 0, "rolled-back after_commit callback was dropped");
});

// =============================================================================
// 4. Live Room Feed (`Std.KeyedFeed` + `snapshot_then_changes` + `after_commit`)
// =============================================================================

await test("Std.KeyedFeed + snapshot_then_changes fans out committed after_commit updates and tears down cleanly on Scope exit", async () => {
  const s = expectOk<{
    snapshot_feed_events: string[];
    sub1_events: string[];
    sub2_events: string[];
    starts_while_shared: number;
    stops_while_shared: number;
    stops_after_scope_exit: number;
    active_keys_after_exit: number;
    outbox_after_rollback: number;
  }>(await RoomStore.scenario_live_feed_after_commit(), "scenario_live_feed_after_commit");

  // Subscribe-before-load captured ActivePollChanged published during snapshot load window!
  assertEq(
    JSON.stringify(s.snapshot_feed_events),
    JSON.stringify([
      "Snapshot:WORKSHOP",
      "Change:ActivePollChanged",
      "Change:ResponseChanged",
    ]),
    "snapshot_then_changes ordered events without losing in-window updates",
  );

  // Shared multi-subscriber fan-out + rollback suppression
  assertEq(s.starts_while_shared, 1, "single shared producer started (0 -> 1 -> 2)");
  assertEq(s.stops_while_shared, 0, "producer stayed alive while shared");
  assertEq(s.outbox_after_rollback, 0, "rolled-back tx emitted 0 live events");
  assertEq(
    JSON.stringify(s.sub1_events),
    JSON.stringify(["Change:ResponseChanged", "Change:JoinCodeChanged"]),
    "subscriber 1 received all committed updates",
  );
  assertEq(
    JSON.stringify(s.sub2_events),
    JSON.stringify(["Change:ResponseChanged", "Change:JoinCodeChanged"]),
    "subscriber 2 received all committed updates",
  );

  // Zero-leak teardown on Scope exit (1 -> 0)
  assertEq(s.stops_after_scope_exit, 1, "producer stopped deterministically on Scope exit");
  assertEq(s.active_keys_after_exit, 0, "0 active feed keys remaining (zero leaks)");
});

// =============================================================================
// 5. Presenter Tokens (SHA-256 + Constant-Time + Revoke/Expire) & Facilitator JWT
// =============================================================================

await test("Presenter tokens create/verify/revoke/expire in SQLite & HS256 JWT valid/expired/alg:none/bad-aud checks", async () => {
  const nowSec = 1_750_000_000;
  Services.resetAllSimServices({ seed: 2026, startMs: nowSec * 1000 });

  const jwtSecret = utf8BytesObj("workshop-facilitator-hs256-super-secret-key!");
  const validPayload = JSON.stringify({
    sub: "facilitator@taut.dev",
    iss: "https://workshop.taut.dev",
    aud: "workshop-facilitator",
    iat: nowSec - 10,
    nbf: nowSec - 10,
    exp: nowSec + 3600,
  });
  const expiredPayload = JSON.stringify({
    sub: "facilitator@taut.dev",
    iss: "https://workshop.taut.dev",
    aud: "workshop-facilitator",
    iat: nowSec - 7200,
    exp: nowSec - 60,
  });
  // Forged alg:none token MUST be rejected by explicit [HS256] allow-list!
  const forgedAlgNone = `${b64urlJson({ alg: "none", typ: "JWT" })}.${b64urlJson({
    sub: "attacker@evil.test",
    iss: "https://workshop.taut.dev",
    aud: "workshop-facilitator",
    exp: nowSec + 3600,
  })}.`;

  const s = expectOk<{
    created_token_id: number;
    token_list_count: number;
    verified_valid_id: number;
    wrong_secret_rejected: boolean;
    revoked_rejected: boolean;
    expired_rejected: boolean;
    jwt_valid_sub: string;
    jwt_expired_rejected: boolean;
    jwt_alg_none_rejected: boolean;
    jwt_bad_aud_rejected: boolean;
  }>(
    await RoomStore.scenario_presenter_tokens_and_jwt(
      jwtSecret,
      validPayload,
      expiredPayload,
      forgedAlgNone,
    ),
    "scenario_presenter_tokens_and_jwt",
  );

  assert(s.created_token_id >= 1, "presenter token created");
  assertEq(s.token_list_count, 2, "2 presenter tokens listed");
  assertEq(s.verified_valid_id, s.created_token_id, "valid presenter token verified");
  assertEq(s.wrong_secret_rejected, true, "wrong presenter secret rejected");
  assertEq(s.revoked_rejected, true, "revoked presenter token rejected");
  assertEq(s.expired_rejected, true, "expired presenter token rejected");
  assertEq(s.jwt_valid_sub, "facilitator@taut.dev", "valid HS256 JWT sub extracted");
  assertEq(s.jwt_expired_rejected, true, "expired HS256 JWT rejected");
  assertEq(s.jwt_alg_none_rejected, true, "forged alg:none JWT rejected");
  assertEq(s.jwt_bad_aud_rejected, true, "wrong-audience JWT rejected");
});

// =============================================================================
// 6. Workshop.Auth Determinism (`Sim*`) & Live WebCrypto Parity (`Live*`)
// =============================================================================

await test("Workshop.Auth Sim* determinism & Live* WebCrypto CSPRNG + SHA-256 constant-time parity", async () => {
  Services.resetAllSimServices({ seed: 4242, startMs: 1_750_000_000_000 });
  const tokA = expectOk<{ secret: string; secret_hash: string; created_at: number; expires_at: number }>(
    await Auth.sim_issue_presenter_token(),
    "sim_issue A",
  );
  const pidA = expectOk<string>(Auth.sim_generate_participant_id(), "sim_uuid7 A");

  Services.resetAllSimServices({ seed: 4242, startMs: 1_750_000_000_000 });
  const tokB = expectOk<{ secret: string; secret_hash: string; created_at: number; expires_at: number }>(
    await Auth.sim_issue_presenter_token(),
    "sim_issue B",
  );
  const pidB = expectOk<string>(Auth.sim_generate_participant_id(), "sim_uuid7 B");

  assertEq(tokA.secret, tokB.secret, "identical seed yields identical presenter secret");
  assertEq(tokA.secret_hash, tokB.secret_hash, "identical seed yields identical SHA-256 hash");
  assertEq(tokA.expires_at - tokA.created_at, 86_400_000, "24h presenter token TTL");
  assert(tokA.secret.startsWith("pt_"), "pt_ prefix on presenter secret");
  assertEq(pidA, pidB, "identical seed yields identical UUID v7");
  assert(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(pidA),
    `valid RFC 9562 UUID v7: ${pidA}`,
  );

  // Time-ordered UUID v7 advances monotonically with SimClock
  Services.advanceSimClock(2000);
  const pidLater = expectOk<string>(Auth.sim_generate_participant_id(), "sim_uuid7 later");
  assert(pidA < pidLater, `UUID v7 monotonically ordered: ${pidA} < ${pidLater}`);

  // Live WebCrypto CSPRNG + SHA-256 + constant-time comparison
  const [liveSecret, liveGood, liveBad] = expectOk<[string, boolean, boolean]>(
    await Auth.live_issue_and_verify_presenter_token(),
    "live_issue_and_verify_presenter_token",
  );
  assert(liveSecret.startsWith("pt_") && liveSecret.length === 46, `live pt_ token format (${liveSecret.length})`);
  assertEq(liveGood, true, "live WebCrypto constant-time verify matches own secret");
  assertEq(liveBad, false, "live WebCrypto constant-time verify rejects different secret");
});

// Cleanup temporary build directories
for (const d of tempDirs) {
  try {
    rmSync(d, { recursive: true, force: true });
  } catch {
    // best-effort cleanup
  }
}

console.log(`Workshop Milestone 2 (${ENGINE}): ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
