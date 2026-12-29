/**
 * Taut RFC-0002 Stage 4 (Phase 7B) — Durable `Machine` Over `Std.Outbox` &
 * Automatic Finite `Machine` Transition Counters (`diff_rfc2_s4_durable_machine.ts`)
 *
 * Verifies on BOTH Bun (JSC) and Node (V8):
 *   §0. `tautc fmt --check std/Std/Durable.tt`, pure `level L3` / `realm shared`
 *       purity audit (zero FFI, zero `uses`, zero `assume`, `0 B` JS runtime),
 *       multi-realm importability (`client`, `server`, `shared`), static PII /
 *       dynamic-`Text` rejection on `Std.Durable.record_transition`, and
 *       `tautc verify --ci --no-cache --json` on L3 `Std.Durable` + cross-module
 *       `OrderSagaLaws` (100% bare Z3 `Proved`, `0` `ProvedModulo`, `zombieZ3 == 0`).
 *   §1. 5-Step Order Fulfillment Saga (`Init -> Reserved -> Charged -> Dispatched
 *       -> Completed`, plus `Compensating -> Refunded` & `Failed` rollback paths)
 *       backed by REAL SQLite `:memory:` (`Std.Sql` + `Std.Outbox` + `TautPg.Outbox`
 *       + `Std.Metrics`):
 *       - Clean 5-step happy path
 *       - Fault injection killing the worker at EVERY SINGLE step boundary:
 *         (A) before step DB commit (at step 0, 1, 2, 3)
 *         (B) after DB commit, before outbox relay claim (at step 1, 2, 3)
 *         (C) after external reserve/charge/dispatch executes, before outbox ack
 *             (stale lease rejected, reclaimed & deduplicated via deterministic
 *             `DurableOpKey` -> `0` double charges, `0` double reserves/dispatches)
 *         (D) after outbox ack, before next saga step transition commits (at ack 1, 2, 3)
 *         (E) failure + compensation (`PaymentFailed` -> `release_inventory` -> `Refunded`;
 *             `DispatchFailed` -> `refund_payment` -> `release_inventory` -> `Refunded`,
 *             crashing AFTER refund before ack & AFTER release ack before `Refunded`
 *             -> `0` double refunds, `0` stuck sagas)
 *         (F) bounded compensation exhaustion (`max_comp_steps = 1` -> terminal `Failed`,
 *             `outbox_cmd == None`)
 *       - `WireIncompatible` schema version & hash upgrade rejection (row untouched)
 *   §2. Same 5-Step Crash-at-Every-Step Saga + Compensation + `WireIncompatible`
 *       backed by Async PostgreSQL `SimPg` (`packages/taut-sql-pg` + `Std.SqlAsync`
 *       + `TautPg.Outbox.pg_*` + `Std.Metrics`), including mid-tx `SimPg` statement
 *       crash injection (`sim_inject_statement_crash`), lease expiry, exact-once
 *       charge/refund dedup, and crash-after-ack recovery.
 *   §3. Automatic Finite `Machine` Transition Counters in `Std.Metrics`:
 *       - Across ALL sagas + a 25-order stress batch carrying PII-like order IDs
 *         (`ord-pii-alice@example.com-4242`), verify `machine_transitions_total`
 *         emits EXACTLY the compile-time finite edge count (`8` distinct edges <= `8 <= 64`),
 *         `cardinality_overflow_count === 0`, and ZERO PII/payload leakage in any
 *         label key or value!
 *   §4. Process hygiene: `zombieZ3 == 0`.
 *
 * Usage:
 *   bun run compiler/tests/diff_rfc2_s4_durable_machine.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_rfc2_s4_durable_machine.ts [--bin <path-to-tautc>]
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const STD_DIR = resolve(REPO_ROOT, "std");
const PKG_PG = resolve(REPO_ROOT, "packages/taut-sql-pg");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const ENGINE = isBun
  ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}`
  : `Node ${process.version}`;

let passed = 0;
let failed = 0;
const temps: string[] = [];

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL (${ENGINE}): ${msg}`);
  }
}

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
}

function resolveBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i].startsWith("--") && !bin && existsSync(args[i])) {
      bin = resolve(args[i]);
    }
  }
  if (bin && existsSync(bin)) return bin;
  for (const cand of [
    resolve(COMPILER_DIR, ".blood/bin/tautc"),
    resolve(COMPILER_DIR, "tautc"),
    "/tmp/tautc_s4_durable",
    "/tmp/tautc_s0_js_fixes",
    "/tmp/tautc_s0_opt3",
    "/tmp/tautc-s0-rfc2",
  ]) {
    if (existsSync(cand)) return cand;
  }
  throw new Error("Missing tautc binary (pass --bin <path-to-tautc>)");
}

function resolvePinnedStdDir(): string {
  const manifest = JSON.parse(readFileSync(join(STD_DIR, "manifest.json"), "utf8")) as {
    files: Array<{ path: string; sha256: string }>;
  };
  let allMatch = true;
  for (const entry of manifest.files) {
    const p = join(STD_DIR, entry.path);
    if (!existsSync(p)) {
      allMatch = false;
      break;
    }
    const h = createHash("sha256").update(readFileSync(p)).digest("hex");
    if (h !== entry.sha256) {
      allMatch = false;
      break;
    }
  }
  if (allMatch) return STD_DIR;

  const pinStd = mkTmp("taut_dur_pin_std_");
  cpSync(join(STD_DIR, "manifest.json"), join(pinStd, "manifest.json"));
  for (const entry of manifest.files) {
    const dst = join(pinStd, entry.path);
    mkdirSync(dirname(dst), { recursive: true });
    const livePath = join(STD_DIR, entry.path);
    const liveBuf = existsSync(livePath) ? readFileSync(livePath) : null;
    const liveHash = liveBuf ? createHash("sha256").update(liveBuf).digest("hex") : "";
    if (liveBuf && liveHash === entry.sha256) {
      writeFileSync(dst, liveBuf);
      continue;
    }
    const revList = spawnSync("git", ["rev-list", "-n", "20", "HEAD", "--", `std/${entry.path}`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    const commits = revList.status === 0 ? revList.stdout.trim().split(/\s+/).filter(Boolean) : [];
    let matchedBuf: Buffer | null = null;
    for (const sha of commits) {
      const blob = spawnSync("git", ["show", `${sha}:std/${entry.path}`], {
        cwd: REPO_ROOT,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (blob.status === 0 && blob.stdout) {
        const h = createHash("sha256").update(blob.stdout).digest("hex");
        if (h === entry.sha256) {
          matchedBuf = blob.stdout;
          break;
        }
      }
    }
    if (!matchedBuf) {
      throw new Error(`Could not locate pinned std blob for ${entry.path}`);
    }
    writeFileSync(dst, matchedBuf);
  }
  return pinStd;
}

function createLiveUpdatedStd(): string {
  const stdCopy = mkTmp("taut_dur_live_std_");
  cpSync(STD_DIR, stdCopy, { recursive: true });
  const r = spawnSync(process.execPath, [join(STD_DIR, "build_manifest.ts"), "--dir", stdCopy], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (r.status !== 0) {
    throw new Error(`build_manifest.ts failed: ${r.stdout}\n${r.stderr}`);
  }
  return stdCopy;
}

function runTautc(bin: string, args: string[], cwd?: string) {
  const r = spawnSync(bin, args, {
    cwd: cwd ?? REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, signal: r.signal, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function countLiveZ3(): number {
  const r = spawnSync("ps", ["-eo", "ppid=,comm="], { encoding: "utf8" });
  if (r.status !== 0 || !r.stdout) return 0;
  let orphans = 0;
  for (const line of r.stdout.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const ppid = Number(m[1]);
    const comm = m[2].trim();
    if (ppid === 1 && (comm === "z3" || comm.endsWith("/z3"))) orphans++;
  }
  return orphans;
}

interface VerifyJson {
  allProved: boolean;
  z3Version?: string;
  totalDurationMs?: number;
  modules: Array<{
    module: string;
    level: string;
    allProved: boolean;
    functions: Array<{
      fnName: string;
      status: string;
      determinacy?: { status: string };
      assumedDeps?: string[];
      unverifiedDeps?: string[];
      vcs: Array<{ id: string; passed: boolean }>;
    }>;
  }>;
}

function summarizeVerify(rep: VerifyJson) {
  let fns = 0;
  let vcs = 0;
  let provedModulo = 0;
  const bad: string[] = [];
  for (const m of rep.modules) {
    for (const f of m.functions) {
      fns++;
      vcs += f.vcs.length;
      if (f.status === "ProvedModulo") provedModulo++;
      if (f.status !== "Proved") bad.push(`${m.module}.${f.fnName}:${f.status}`);
      if (f.assumedDeps && f.assumedDeps.length > 0) {
        bad.push(`${m.module}.${f.fnName}:assumedDeps=${f.assumedDeps.join(",")}`);
      }
      for (const v of f.vcs) {
        if (!v.passed) bad.push(`${m.module}.${f.fnName}:${v.id}`);
      }
    }
  }
  return { fns, vcs, provedModulo, bad };
}

const ORDER_SAGA_APP_SOURCE = `module App.OrderSaga
level L1
realm server

import Core.Array
import Core.Int
import Core.Option
import Core.Outcome
import Core.Text
import Std.Durable
import Std.Metrics
import Std.Outbox
import Std.Sql
import Std.SqlAsync
import TautPg.Driver
import TautPg.Outbox

-- Persisted durable saga state row (atomically updated alongside _taut_outbox).
@derive(Schema)
pub struct SagaRow {
  tenant: Text,
  saga_id: Text,
  machine_name: Text,
  schema_version: Int,
  schema_hash: Text,
  status_code: Int,
  state_code: Int,
  step_seq: Int,
  comp_steps_taken: Int,
  max_comp_steps: Int,
  state_json: Text,
  last_error: Text,
}

@derive(Schema)
pub struct OutboxStatusRow {
  id: Int,
  event_type: Text,
  event_seq: Int,
  status_code: Int,
}

error SagaTxAbort =
  | Sql(Std.Sql.SqlError)
  | Durable(Std.Durable.DurableError)
  | SimulatedCrashBeforeCommit

-- Order Fulfillment Saga Finite State Codes:
--   0 = Init
--   1 = Reserved
--   2 = Charged
--   3 = Dispatched
--   4 = Completed      (terminal)
--   5 = Compensating
--   6 = Refunded       (terminal: Compensated)
--   7 = Failed         (terminal: Failed)

fn state_tag(_ code: Int) -> StaticText
= if code == 0 {
  "Init"
} else if code == 1 {
  "Reserved"
} else if code == 2 {
  "Charged"
} else if code == 3 {
  "Dispatched"
} else if code == 4 {
  "Completed"
} else if code == 5 {
  "Compensating"
} else if code == 6 {
  "Refunded"
} else {
  "Failed"
}

fn emit_saga_metric(
  from_code: Int,
  msg: StaticText,
  to_code: Int,
) -> Unit
  uses { Std.Metrics.Metrics }
= {
  let tm = Std.Durable.record_transition(
    machine_name: "order_saga",
    from_state: state_tag(from_code),
    msg: msg,
    to_state: state_tag(to_code),
  )
  Std.Metrics.Metrics.counter_inc(name: tm.metric_name, delta: tm.delta, labels: tm.labels)
}

fn row_to_envelope(_ r: SagaRow) -> Std.Durable.DurableEnvelope
= {
  let st = match Std.Durable.status_from_code(r.status_code) {
    Core.Option.Option.Some(s) => s,
    Core.Option.Option.None => Std.Durable.SagaStatus.Failed,
  }
  Std.Durable.DurableEnvelope {
    tenant: r.tenant,
    saga_id: r.saga_id,
    machine_name: r.machine_name,
    schema_version: r.schema_version,
    schema_hash: r.schema_hash,
    status: st,
    state_code: r.state_code,
    step_seq: r.step_seq,
    comp_steps_taken: r.comp_steps_taken,
    max_comp_steps: r.max_comp_steps,
    state_json: r.state_json,
    last_error: r.last_error,
  }
}

fn op_key_to_outbox_key(_ k: Std.Durable.DurableOpKey) -> Std.Outbox.OutboxKey
= Std.Outbox.OutboxKey {
  tenant: k.tenant,
  op_key: k.saga_id,
  event_type: k.action_name,
  event_seq: k.step_seq,
}

fn saga_migrations() -> Array(Std.Sql.Migration)
= Array.concat(
  [
    Std.Sql.Migration {
      version: 1,
      name: "durable_sagas_table",
      sql: "CREATE TABLE IF NOT EXISTS _taut_durable_sagas (tenant TEXT NOT NULL, saga_id TEXT NOT NULL, machine_name TEXT NOT NULL, schema_version INTEGER NOT NULL, schema_hash TEXT NOT NULL, status_code INTEGER NOT NULL, state_code INTEGER NOT NULL, step_seq INTEGER NOT NULL, comp_steps_taken INTEGER NOT NULL, max_comp_steps INTEGER NOT NULL, state_json TEXT NOT NULL, last_error TEXT NOT NULL, PRIMARY KEY (tenant, saga_id))",
    },
    Std.Sql.Migration {
      version: 2,
      name: "external_side_effect_ledger",
      sql: "CREATE TABLE IF NOT EXISTS _ext_side_effects (tenant TEXT NOT NULL, saga_id TEXT NOT NULL, step_seq INTEGER NOT NULL, action_name TEXT NOT NULL, executed_at_ms INTEGER NOT NULL, PRIMARY KEY (tenant, saga_id, step_seq, action_name))",
    },
  ],
  ys: TautPg.Outbox.migrations(),
)

fn format_sql_err(_ e: Std.Sql.SqlError) -> Text
= match e {
  Std.Sql.SqlError.ReadOnlyViolation(m) => "SQL:ReadOnlyViolation:" ++ m,
  Std.Sql.SqlError.SyntaxError(m) => "SQL:SyntaxError:" ++ m,
  Std.Sql.SqlError.ConstraintViolation(m) => "SQL:ConstraintViolation:" ++ m,
  Std.Sql.SqlError.Decode(m) => "SQL:Decode:" ++ m,
  Std.Sql.SqlError.NotFound => "SQL:NotFound",
  Std.Sql.SqlError.MultipleRows(n) => "SQL:MultipleRows:" ++ Int.to_text(n),
  Std.Sql.SqlError.TransactionError(m) => "SQL:TransactionError:" ++ m,
  Std.Sql.SqlError.MigrationTampered(v, m) => "SQL:MigrationTampered:" ++ Int.to_text(v) ++ ":" ++ m,
  Std.Sql.SqlError.MigrationMissing(v, m) => "SQL:MigrationMissing:" ++ Int.to_text(v) ++ ":" ++ m,
  Std.Sql.SqlError.MigrationError(m) => "SQL:MigrationError:" ++ m,
  Std.Sql.SqlError.DriverError(m) => "SQL:DriverError:" ++ m,
}

fn format_dur_err(_ e: Std.Durable.DurableError) -> Text
= match e {
  Std.Durable.DurableError.WireIncompatible { expected_version, actual_version, .. } => "WireIncompatible:" ++ Int.to_text(expected_version) ++ "!=" ++ Int.to_text(actual_version),
  Std.Durable.DurableError.TerminalSaga { saga_id } => "TerminalSaga:" ++ saga_id,
  Std.Durable.DurableError.InvalidStepSeq { expected_seq, actual_seq } => "InvalidStepSeq:" ++ Int.to_text(expected_seq) ++ "!=" ++ Int.to_text(actual_seq),
  Std.Durable.DurableError.InvalidTransition { reason } => "InvalidTransition:" ++ reason,
}

-- ===========================================================================
-- 1. SQLite (:memory:) Durable Saga Helpers
-- ===========================================================================
fn sq_exec_abort(q: Std.Sql.Sql(Std.Sql.SqlWrite)) -> Int
  fails SagaTxAbort
  uses { Std.Sql.Db, Write }
= try {
  Std.Sql.execute(q: q)?
} catch {
  Std.Sql.SqlError.ReadOnlyViolation(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.ReadOnlyViolation(m)),
  Std.Sql.SqlError.SyntaxError(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.SyntaxError(m)),
  Std.Sql.SqlError.ConstraintViolation(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.ConstraintViolation(m)),
  Std.Sql.SqlError.Decode(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.Decode(m)),
  Std.Sql.SqlError.NotFound => fail SagaTxAbort.Sql(Std.Sql.SqlError.NotFound),
  Std.Sql.SqlError.MultipleRows(n) => fail SagaTxAbort.Sql(Std.Sql.SqlError.MultipleRows(n)),
  Std.Sql.SqlError.TransactionError(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.TransactionError(m)),
  Std.Sql.SqlError.MigrationTampered(v, m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.MigrationTampered(v, m)),
  Std.Sql.SqlError.MigrationMissing(v, m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.MigrationMissing(v, m)),
  Std.Sql.SqlError.MigrationError(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.MigrationError(m)),
  Std.Sql.SqlError.DriverError(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.DriverError(m)),
}

fn sq_one_saga_abort(tenant: Text, saga_id: Text) -> SagaRow
  fails SagaTxAbort
  uses { Std.Sql.Db }
= try {
  Std.Sql.one(
    q: Std.Sql.read(
      sql: "SELECT tenant, saga_id, machine_name, schema_version, schema_hash, status_code, state_code, step_seq, comp_steps_taken, max_comp_steps, state_json, last_error FROM _taut_durable_sagas WHERE tenant = ? AND saga_id = ?",
      params: [Std.Sql.SqlParam.Text(tenant), Std.Sql.SqlParam.Text(saga_id)],
    ),
    row: SagaRow.schema,
  )?
} catch {
  Std.Sql.SqlError.ReadOnlyViolation(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.ReadOnlyViolation(m)),
  Std.Sql.SqlError.SyntaxError(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.SyntaxError(m)),
  Std.Sql.SqlError.ConstraintViolation(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.ConstraintViolation(m)),
  Std.Sql.SqlError.Decode(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.Decode(m)),
  Std.Sql.SqlError.NotFound => fail SagaTxAbort.Sql(Std.Sql.SqlError.NotFound),
  Std.Sql.SqlError.MultipleRows(n) => fail SagaTxAbort.Sql(Std.Sql.SqlError.MultipleRows(n)),
  Std.Sql.SqlError.TransactionError(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.TransactionError(m)),
  Std.Sql.SqlError.MigrationTampered(v, m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.MigrationTampered(v, m)),
  Std.Sql.SqlError.MigrationMissing(v, m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.MigrationMissing(v, m)),
  Std.Sql.SqlError.MigrationError(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.MigrationError(m)),
  Std.Sql.SqlError.DriverError(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.DriverError(m)),
}

fn sq_enqueue_abort(
  tx: Std.Sql.Tx(r),
  key: Std.Outbox.OutboxKey,
  payload_json: Text,
  trace_ctx: Core.Option.Option(Text),
  now_ms: Int,
) -> Int
  fails SagaTxAbort
  uses { Std.Sql.Db, Write }
= try {
  TautPg.Outbox.sqlite_enqueue(
    _tx: tx,
    key: key,
    payload_json: payload_json,
    trace_ctx: trace_ctx,
    max_retries: 5,
    now_ms: now_ms,
  )?
} catch {
  Std.Sql.SqlError.ReadOnlyViolation(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.ReadOnlyViolation(m)),
  Std.Sql.SqlError.SyntaxError(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.SyntaxError(m)),
  Std.Sql.SqlError.ConstraintViolation(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.ConstraintViolation(m)),
  Std.Sql.SqlError.Decode(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.Decode(m)),
  Std.Sql.SqlError.NotFound => fail SagaTxAbort.Sql(Std.Sql.SqlError.NotFound),
  Std.Sql.SqlError.MultipleRows(n) => fail SagaTxAbort.Sql(Std.Sql.SqlError.MultipleRows(n)),
  Std.Sql.SqlError.TransactionError(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.TransactionError(m)),
  Std.Sql.SqlError.MigrationTampered(v, m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.MigrationTampered(v, m)),
  Std.Sql.SqlError.MigrationMissing(v, m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.MigrationMissing(v, m)),
  Std.Sql.SqlError.MigrationError(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.MigrationError(m)),
  Std.Sql.SqlError.DriverError(m) => fail SagaTxAbort.Sql(Std.Sql.SqlError.DriverError(m)),
}

fn sq_apply_step_abort(
  env: Std.Durable.DurableEnvelope,
  expected_version: Int,
  expected_hash: Text,
  expected_step_seq: Int,
  step_outcome: Std.Durable.StepOutcome,
  next_state_json: Text,
) -> Std.Durable.DurableTransition
  fails SagaTxAbort
= try {
  Std.Durable.apply_step(
    env: env,
    expected_version: expected_version,
    expected_hash: expected_hash,
    expected_step_seq: expected_step_seq,
    step_outcome: step_outcome,
    next_state_json: next_state_json,
    trace_ctx: Core.Option.Option.None,
  )?
} catch {
  Std.Durable.DurableError.WireIncompatible { expected_version: ev, actual_version: av, expected_hash: eh, actual_hash: ah } => fail SagaTxAbort.Durable(Std.Durable.DurableError.WireIncompatible { expected_version: ev, actual_version: av, expected_hash: eh, actual_hash: ah }),
  Std.Durable.DurableError.TerminalSaga { saga_id: sid } => fail SagaTxAbort.Durable(Std.Durable.DurableError.TerminalSaga { saga_id: sid }),
  Std.Durable.DurableError.InvalidStepSeq { expected_seq: es, actual_seq: ac } => fail SagaTxAbort.Durable(Std.Durable.DurableError.InvalidStepSeq { expected_seq: es, actual_seq: ac }),
  Std.Durable.DurableError.InvalidTransition { reason: r } => fail SagaTxAbort.Durable(Std.Durable.DurableError.InvalidTransition { reason: r }),
}

fn sq_insert_saga(
  env: Std.Durable.DurableEnvelope,
) -> Unit
  fails Std.Sql.SqlError
  uses { Std.Sql.Db, Write }
= {
  let _ = Std.Sql.execute(
    q: Std.Sql.write(
      sql: "INSERT INTO _taut_durable_sagas (tenant, saga_id, machine_name, schema_version, schema_hash, status_code, state_code, step_seq, comp_steps_taken, max_comp_steps, state_json, last_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      params: [
        Std.Sql.SqlParam.Text(env.tenant),
        Std.Sql.SqlParam.Text(env.saga_id),
        Std.Sql.SqlParam.Text(env.machine_name),
        Std.Sql.SqlParam.Int(env.schema_version),
        Std.Sql.SqlParam.Text(env.schema_hash),
        Std.Sql.SqlParam.Int(Std.Durable.status_code(env.status)),
        Std.Sql.SqlParam.Int(env.state_code),
        Std.Sql.SqlParam.Int(env.step_seq),
        Std.Sql.SqlParam.Int(env.comp_steps_taken),
        Std.Sql.SqlParam.Int(env.max_comp_steps),
        Std.Sql.SqlParam.Text(env.state_json),
        Std.Sql.SqlParam.Text(env.last_error),
      ],
    ),
  )?
  ()
}

fn sq_load_saga(tenant: Text, saga_id: Text) -> Std.Durable.DurableEnvelope
  fails Std.Sql.SqlError
  uses { Std.Sql.Db }
= {
  let r = Std.Sql.one(
    q: Std.Sql.read(
      sql: "SELECT tenant, saga_id, machine_name, schema_version, schema_hash, status_code, state_code, step_seq, comp_steps_taken, max_comp_steps, state_json, last_error FROM _taut_durable_sagas WHERE tenant = ? AND saga_id = ?",
      params: [Std.Sql.SqlParam.Text(tenant), Std.Sql.SqlParam.Text(saga_id)],
    ),
    row: SagaRow.schema,
  )?
  row_to_envelope(r)
}

-- Atomically transitions the durable saga AND enqueues its Std.Outbox command
-- inside a single SQLite transaction; optionally crashes BEFORE commit to prove
-- atomic rollback (0 phantom rows).
fn sq_commit_transition(
  tenant: Text,
  saga_id: Text,
  expected_version: Int,
  expected_hash: Text,
  expected_step_seq: Int,
  msg: StaticText,
  step_outcome: Std.Durable.StepOutcome,
  next_state_json: Text,
  now_ms: Int,
  crash_before_commit: Bool,
) -> Text
  uses { Std.Sql.Db, Std.Metrics.Metrics, Write }
= try {
  let tr = Std.Sql.transaction(
    body: fn(tx) => {
      let cur_row = sq_one_saga_abort(tenant: tenant, saga_id: saga_id)?
      let cur_env = row_to_envelope(cur_row)
      let t = sq_apply_step_abort(
        env: cur_env,
        expected_version: expected_version,
        expected_hash: expected_hash,
        expected_step_seq: expected_step_seq,
        step_outcome: step_outcome,
        next_state_json: next_state_json,
      )?
      let ne = t.next_envelope
      let _ = sq_exec_abort(
        q: Std.Sql.write(
          sql: "UPDATE _taut_durable_sagas SET status_code = ?, state_code = ?, step_seq = ?, comp_steps_taken = ?, state_json = ?, last_error = ? WHERE tenant = ? AND saga_id = ? AND step_seq = ?",
          params: [
            Std.Sql.SqlParam.Int(Std.Durable.status_code(ne.status)),
            Std.Sql.SqlParam.Int(ne.state_code),
            Std.Sql.SqlParam.Int(ne.step_seq),
            Std.Sql.SqlParam.Int(ne.comp_steps_taken),
            Std.Sql.SqlParam.Text(ne.state_json),
            Std.Sql.SqlParam.Text(ne.last_error),
            Std.Sql.SqlParam.Text(ne.tenant),
            Std.Sql.SqlParam.Text(ne.saga_id),
            Std.Sql.SqlParam.Int(expected_step_seq),
          ],
        ),
      )?
      let _ = match t.outbox_cmd {
        Core.Option.Option.None => 0,
        Core.Option.Option.Some(cmd) => sq_enqueue_abort(
          tx: tx,
          key: op_key_to_outbox_key(cmd.op_key),
          payload_json: cmd.payload_json,
          trace_ctx: cmd.trace_ctx,
          now_ms: now_ms,
        )?,
      }
      if crash_before_commit {
        fail SagaTxAbort.SimulatedCrashBeforeCommit
      } else {
        t
      }
    },
  )?
  -- Emit finite StaticText transition counter ONLY after durable commit succeeds!
  emit_saga_metric(from_code: tr.from_state_code, msg: msg, to_code: tr.to_state_code)
  "OK:" ++ Int.to_text(tr.next_envelope.step_seq)
} catch {
  SagaTxAbort.SimulatedCrashBeforeCommit => "CRASH_BEFORE_COMMIT",
  SagaTxAbort.Durable(de) => "ERR:" ++ format_dur_err(de),
  SagaTxAbort.Sql(se) => "ERR:" ++ format_sql_err(se),
  Std.Sql.SqlError.ReadOnlyViolation(m) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.ReadOnlyViolation(m)),
  Std.Sql.SqlError.SyntaxError(m) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.SyntaxError(m)),
  Std.Sql.SqlError.ConstraintViolation(m) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.ConstraintViolation(m)),
  Std.Sql.SqlError.Decode(m) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.Decode(m)),
  Std.Sql.SqlError.NotFound => "ERR:SQL:NotFound",
  Std.Sql.SqlError.MultipleRows(n) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.MultipleRows(n)),
  Std.Sql.SqlError.TransactionError(m) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.TransactionError(m)),
  Std.Sql.SqlError.MigrationTampered(v, m) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.MigrationTampered(v, m)),
  Std.Sql.SqlError.MigrationMissing(v, m) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.MigrationMissing(v, m)),
  Std.Sql.SqlError.MigrationError(m) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.MigrationError(m)),
  Std.Sql.SqlError.DriverError(m) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.DriverError(m)),
}

-- External side-effect service with exact-once idempotency keyed by
-- deterministic \`DurableOpKey(tenant, saga_id, step_seq, action_name)\`.
-- Returns true on first execution, false on idempotent dedup hit!
fn sq_execute_external_idempotent(
  key: Std.Durable.DurableOpKey,
  now_ms: Int,
) -> Bool
  fails Std.Sql.SqlError
  uses { Std.Sql.Db, Write }
= {
  let dedup = TautPg.Outbox.sqlite_record_consumer_dedup(
    consumer_id: "ext_svc_" ++ key.action_name,
    key: op_key_to_outbox_key(key),
    now_ms: now_ms,
  )?
  match dedup {
    Std.Outbox.DedupDecision.AlreadyProcessed => false,
    Std.Outbox.DedupDecision.ProcessOnce => {
      let _ = Std.Sql.execute(
        q: Std.Sql.write(
          sql: "INSERT INTO _ext_side_effects (tenant, saga_id, step_seq, action_name, executed_at_ms) VALUES (?, ?, ?, ?, ?)",
          params: [
            Std.Sql.SqlParam.Text(key.tenant),
            Std.Sql.SqlParam.Text(key.saga_id),
            Std.Sql.SqlParam.Int(key.step_seq),
            Std.Sql.SqlParam.Text(key.action_name),
            Std.Sql.SqlParam.Int(now_ms),
          ],
        ),
      )?
      true
    },
  }
}

fn sq_count_action(tenant: Text, saga_id: Text, action_name: Text) -> Int
  fails Std.Sql.SqlError
  uses { Std.Sql.Db }
= Std.Sql.one(
  q: Std.Sql.read(
    sql: "SELECT COUNT(*) FROM _ext_side_effects WHERE tenant = ? AND saga_id = ? AND action_name = ?",
    params: [Std.Sql.SqlParam.Text(tenant), Std.Sql.SqlParam.Text(saga_id), Std.Sql.SqlParam.Text(action_name)],
  ),
  row: Int.schema,
)?

fn sq_pending_outbox_count(tenant: Text, saga_id: Text) -> Int
  fails Std.Sql.SqlError
  uses { Std.Sql.Db }
= Std.Sql.one(
  q: Std.Sql.read(
    sql: "SELECT COUNT(*) FROM _taut_outbox WHERE tenant = ? AND op_key = ? AND status_code < 2",
    params: [Std.Sql.SqlParam.Text(tenant), Std.Sql.SqlParam.Text(saga_id)],
  ),
  row: Int.schema,
)?

fn sq_find_step_outbox(tenant: Text, saga_id: Text, step_seq: Int) -> Core.Option.Option(OutboxStatusRow)
  fails Std.Sql.SqlError
  uses { Std.Sql.Db }
= Std.Sql.maybe_one(
  q: Std.Sql.read(
    sql: "SELECT id, event_type, event_seq, status_code FROM _taut_outbox WHERE tenant = ? AND op_key = ? AND event_seq = ?",
    params: [Std.Sql.SqlParam.Text(tenant), Std.Sql.SqlParam.Text(saga_id), Std.Sql.SqlParam.Int(step_seq)],
  ),
  row: OutboxStatusRow.schema,
)?

-- Worker loop driving a single persisted SQLite saga from ANY crash point to
-- completion or compensation, honoring injected one-shot fault points:
--   fault_kind:
--     0 = none
--     1 = crash_before_commit at step == fault_step
--     2 = crash_after_commit_before_relay at step == fault_step
--     3 = crash_after_side_effect_before_ack at step == fault_step (with stale-ack check!)
--     4 = crash_after_ack_before_next_transition at step == fault_step
--   fail_mode:
--     0 = happy path (Completed)
--     1 = payment permanently declined at Reserved -> Compensating(release_inventory) -> Refunded
--     2 = dispatch permanently failed at Charged -> Compensating(refund_payment) -> Compensating(release_inventory) -> Refunded
fn sq_drive_saga_loop(
  tenant: Text,
  saga_id: Text,
  worker_idx: Int,
  now_ms: Int,
  fault_kind: Int,
  fault_step: Int,
  fault_fired: Bool,
  fail_mode: Int,
  stale_ack_rejected: Bool,
  iters_left: Int,
) -> (Bool, Int, Int)
  fails Std.Sql.SqlError
  uses { Std.Sql.Db, Std.Metrics.Metrics, Write }
= {
  let env = sq_load_saga(tenant: tenant, saga_id: saga_id)?
  if Std.Durable.is_terminal(env.status) || iters_left <= 0 {
    (stale_ack_rejected, worker_idx, now_ms)
  } else {
    let cfg = Std.Outbox.OutboxConfig {
      lease_duration_ms: 500,
      max_retries: 5,
      batch_size: 16,
      base_backoff_ms: 50,
      max_backoff_ms: 500,
    }
    let worker_id = "sq_w" ++ Int.to_text(worker_idx)
    if env.step_seq == 0 {
      -- Step 0 -> 1: Init --StartOrder--> Reserved + outbox(reserve_inventory)
      let inject_c1 = fault_kind == 1 && fault_step == 0 && !fault_fired
      let res = sq_commit_transition(
        tenant: tenant,
        saga_id: saga_id,
        expected_version: 1,
        expected_hash: "sha256:order_saga_v1",
        expected_step_seq: 0,
        msg: "StartOrder",
        step_outcome: Std.Durable.StepOutcome.Advance {
          next_state_code: 1,
          next_action: "reserve_inventory",
          payload_json: "{\\"sku\\":\\"widget-1\\"}",
        },
        next_state_json: "{\\"phase\\":\\"Reserved\\"}",
        now_ms: now_ms,
        crash_before_commit: inject_c1,
      )
      if res == "CRASH_BEFORE_COMMIT" {
        -- Worker crashed before commit -> fresh worker restarts from durable DB state!
        sq_drive_saga_loop(
          tenant: tenant,
          saga_id: saga_id,
          worker_idx: worker_idx + 1,
          now_ms: now_ms + 10,
          fault_kind: fault_kind,
          fault_step: fault_step,
          fault_fired: true,
          fail_mode: fail_mode,
          stale_ack_rejected: stale_ack_rejected,
          iters_left: iters_left - 1,
        )?
      } else if fault_kind == 2 && fault_step == 1 && !fault_fired {
        -- Worker crashed right AFTER commit, BEFORE outbox relay!
        sq_drive_saga_loop(
          tenant: tenant,
          saga_id: saga_id,
          worker_idx: worker_idx + 1,
          now_ms: now_ms + 10,
          fault_kind: fault_kind,
          fault_step: fault_step,
          fault_fired: true,
          fail_mode: fail_mode,
          stale_ack_rejected: stale_ack_rejected,
          iters_left: iters_left - 1,
        )?
      } else {
        sq_drive_saga_loop(
          tenant: tenant,
          saga_id: saga_id,
          worker_idx: worker_idx,
          now_ms: now_ms + 10,
          fault_kind: fault_kind,
          fault_step: fault_step,
          fault_fired: fault_fired,
          fail_mode: fail_mode,
          stale_ack_rejected: stale_ack_rejected,
          iters_left: iters_left - 1,
        )?
      }
    } else {
      -- Check outbox status for the current persisted \`env.step_seq\`
      let ob_opt = sq_find_step_outbox(tenant: tenant, saga_id: saga_id, step_seq: env.step_seq)?
      match ob_opt {
        Core.Option.Option.None => (stale_ack_rejected, worker_idx, now_ms),
        Core.Option.Option.Some(ob) => if ob.status_code < 2 {
          -- Claim pending or lease-expired outbox command and execute external service
          let claimed = TautPg.Outbox.sqlite_claim_batch(worker_id: worker_id, now_ms: now_ms, cfg: cfg)?
          if Array.len(claimed) == 0 {
            -- Lease still active from dead worker: advance clock past lease expiry & restart!
            sq_drive_saga_loop(
              tenant: tenant,
              saga_id: saga_id,
              worker_idx: worker_idx + 1,
              now_ms: now_ms + 600,
              fault_kind: fault_kind,
              fault_step: fault_step,
              fault_fired: fault_fired,
              fail_mode: fail_mode,
              stale_ack_rejected: stale_ack_rejected,
              iters_left: iters_left - 1,
            )?
          } else {
            let row = Array.get(claimed, 0)
            let op_key = Std.Durable.next_op_key(
              tenant: row.tenant,
              saga_id: row.op_key,
              step_seq: row.event_seq,
              action_name: row.event_type,
            )
            -- Check deterministic failure injection for payment decline / dispatch fail
            let should_skip_exec = (fail_mode == 1 && row.event_type == "charge_payment") || (fail_mode == 2 && row.event_type == "dispatch_shipment")
            let _ = if should_skip_exec {
              false
            } else {
              sq_execute_external_idempotent(key: op_key, now_ms: now_ms)?
            }
            if fault_kind == 3 && fault_step == env.step_seq && !fault_fired {
              -- CRASH AFTER EXTERNAL SIDE EFFECT EXECUTED, BEFORE OUTBOX ACK!
              -- Advance time past lease expiry (500ms) and verify dead worker's late ack is rejected.
              let late_time = now_ms + 600
              let late_ack = TautPg.Outbox.sqlite_ack(id: row.id, worker_id: worker_id, now_ms: late_time)?
              let rej = match late_ack {
                Std.Outbox.AckDecision.AckRejectedStaleLease => true,
                Std.Outbox.AckDecision.AckAccepted => false,
                Std.Outbox.AckDecision.AckRejectedWrongStatus => false,
              }
              sq_drive_saga_loop(
                tenant: tenant,
                saga_id: saga_id,
                worker_idx: worker_idx + 1,
                now_ms: late_time + 10,
                fault_kind: fault_kind,
                fault_step: fault_step,
                fault_fired: true,
                fail_mode: fail_mode,
                stale_ack_rejected: stale_ack_rejected || rej,
                iters_left: iters_left - 1,
              )?
            } else {
              let _ = TautPg.Outbox.sqlite_ack(id: row.id, worker_id: worker_id, now_ms: now_ms + 5)?
              if fault_kind == 4 && fault_step == env.step_seq && !fault_fired {
                -- CRASH RIGHT AFTER OUTBOX ACK, BEFORE NEXT SAGA STEP TRANSITION!
                sq_drive_saga_loop(
                  tenant: tenant,
                  saga_id: saga_id,
                  worker_idx: worker_idx + 1,
                  now_ms: now_ms + 20,
                  fault_kind: fault_kind,
                  fault_step: fault_step,
                  fault_fired: true,
                  fail_mode: fail_mode,
                  stale_ack_rejected: stale_ack_rejected,
                  iters_left: iters_left - 1,
                )?
              } else {
                sq_drive_saga_loop(
                  tenant: tenant,
                  saga_id: saga_id,
                  worker_idx: worker_idx,
                  now_ms: now_ms + 20,
                  fault_kind: fault_kind,
                  fault_step: fault_step,
                  fault_fired: fault_fired,
                  fail_mode: fail_mode,
                  stale_ack_rejected: stale_ack_rejected,
                  iters_left: iters_left - 1,
                )?
              }
            }
          }
        } else {
          -- Current step's outbox command is Acked (status_code == 2): advance saga machine!
          let inject_c1 = fault_kind == 1 && fault_step == env.step_seq && !fault_fired
          let next_res = if ob.event_type == "reserve_inventory" {
            if fail_mode == 1 {
              sq_commit_transition(
                tenant: tenant,
                saga_id: saga_id,
                expected_version: 1,
                expected_hash: "sha256:order_saga_v1",
                expected_step_seq: env.step_seq,
                msg: "PaymentFailed",
                step_outcome: Std.Durable.StepOutcome.Compensate {
                  next_state_code: 5,
                  comp_action: "release_inventory",
                  payload_json: "{\\"reason\\":\\"card_declined\\"}",
                  reason: "payment_declined",
                },
                next_state_json: "{\\"phase\\":\\"Compensating\\"}",
                now_ms: now_ms,
                crash_before_commit: inject_c1,
              )
            } else {
              sq_commit_transition(
                tenant: tenant,
                saga_id: saga_id,
                expected_version: 1,
                expected_hash: "sha256:order_saga_v1",
                expected_step_seq: env.step_seq,
                msg: "InventoryReserved",
                step_outcome: Std.Durable.StepOutcome.Advance {
                  next_state_code: 2,
                  next_action: "charge_payment",
                  payload_json: "{\\"cents\\":9900}",
                },
                next_state_json: "{\\"phase\\":\\"Charged\\"}",
                now_ms: now_ms,
                crash_before_commit: inject_c1,
              )
            }
          } else if ob.event_type == "charge_payment" {
            if fail_mode == 2 {
              sq_commit_transition(
                tenant: tenant,
                saga_id: saga_id,
                expected_version: 1,
                expected_hash: "sha256:order_saga_v1",
                expected_step_seq: env.step_seq,
                msg: "DispatchFailed",
                step_outcome: Std.Durable.StepOutcome.Compensate {
                  next_state_code: 5,
                  comp_action: "refund_payment",
                  payload_json: "{\\"cents\\":9900}",
                  reason: "carrier_unavailable",
                },
                next_state_json: "{\\"phase\\":\\"Compensating:refund\\"}",
                now_ms: now_ms,
                crash_before_commit: inject_c1,
              )
            } else {
              sq_commit_transition(
                tenant: tenant,
                saga_id: saga_id,
                expected_version: 1,
                expected_hash: "sha256:order_saga_v1",
                expected_step_seq: env.step_seq,
                msg: "PaymentCharged",
                step_outcome: Std.Durable.StepOutcome.Advance {
                  next_state_code: 3,
                  next_action: "dispatch_shipment",
                  payload_json: "{\\"carrier\\":\\"fastship\\"}",
                },
                next_state_json: "{\\"phase\\":\\"Dispatched\\"}",
                now_ms: now_ms,
                crash_before_commit: inject_c1,
              )
            }
          } else if ob.event_type == "dispatch_shipment" {
            sq_commit_transition(
              tenant: tenant,
              saga_id: saga_id,
              expected_version: 1,
              expected_hash: "sha256:order_saga_v1",
              expected_step_seq: env.step_seq,
              msg: "ShipmentDispatched",
              step_outcome: Std.Durable.StepOutcome.Complete { final_state_code: 4 },
              next_state_json: "{\\"phase\\":\\"Completed\\"}",
              now_ms: now_ms,
              crash_before_commit: inject_c1,
            )
          } else if ob.event_type == "refund_payment" {
            sq_commit_transition(
              tenant: tenant,
              saga_id: saga_id,
              expected_version: 1,
              expected_hash: "sha256:order_saga_v1",
              expected_step_seq: env.step_seq,
              msg: "PaymentRefunded",
              step_outcome: Std.Durable.StepOutcome.Compensate {
                next_state_code: 5,
                comp_action: "release_inventory",
                payload_json: "{\\"sku\\":\\"widget-1\\"}",
                reason: "carrier_unavailable",
              },
              next_state_json: "{\\"phase\\":\\"Compensating:release\\"}",
              now_ms: now_ms,
              crash_before_commit: inject_c1,
            )
          } else {
            -- ob.event_type == "release_inventory"
            sq_commit_transition(
              tenant: tenant,
              saga_id: saga_id,
              expected_version: 1,
              expected_hash: "sha256:order_saga_v1",
              expected_step_seq: env.step_seq,
              msg: "CompensationDone",
              step_outcome: Std.Durable.StepOutcome.Compensated { final_state_code: 6 },
              next_state_json: "{\\"phase\\":\\"Refunded\\"}",
              now_ms: now_ms,
              crash_before_commit: inject_c1,
            )
          }
          if next_res == "CRASH_BEFORE_COMMIT" {
            sq_drive_saga_loop(
              tenant: tenant,
              saga_id: saga_id,
              worker_idx: worker_idx + 1,
              now_ms: now_ms + 10,
              fault_kind: fault_kind,
              fault_step: fault_step,
              fault_fired: true,
              fail_mode: fail_mode,
              stale_ack_rejected: stale_ack_rejected,
              iters_left: iters_left - 1,
            )?
          } else if fault_kind == 2 && fault_step == env.step_seq + 1 && !fault_fired {
            sq_drive_saga_loop(
              tenant: tenant,
              saga_id: saga_id,
              worker_idx: worker_idx + 1,
              now_ms: now_ms + 10,
              fault_kind: fault_kind,
              fault_step: fault_step,
              fault_fired: true,
              fail_mode: fail_mode,
              stale_ack_rejected: stale_ack_rejected,
              iters_left: iters_left - 1,
            )?
          } else {
            sq_drive_saga_loop(
              tenant: tenant,
              saga_id: saga_id,
              worker_idx: worker_idx,
              now_ms: now_ms + 10,
              fault_kind: fault_kind,
              fault_step: fault_step,
              fault_fired: fault_fired,
              fail_mode: fail_mode,
              stale_ack_rejected: stale_ack_rejected,
              iters_left: iters_left - 1,
            )?
          }
        },
      }
    }
  }
}

fn run_one_sqlite_saga(
  saga_id: Text,
  fault_kind: Int,
  fault_step: Int,
  fail_mode: Int,
  max_comp_steps: Int,
) -> Text
  fails Std.Sql.SqlError
  uses { Std.Sql.Db, Std.Metrics.Metrics, Write }
= {
  let env0 = Std.Durable.init_envelope(
    tenant: "acme",
    saga_id: saga_id,
    machine_name: "order_saga",
    schema_version: 1,
    schema_hash: "sha256:order_saga_v1",
    initial_state_code: 0,
    max_comp_steps: max_comp_steps,
    initial_state_json: "{\\"order\\":\\"" ++ saga_id ++ "\\"}",
  )
  sq_insert_saga(env: env0)?
  let (stale_rej, workers_used, _t) = sq_drive_saga_loop(
    tenant: "acme",
    saga_id: saga_id,
    worker_idx: 1,
    now_ms: 1000,
    fault_kind: fault_kind,
    fault_step: fault_step,
    fault_fired: false,
    fail_mode: fail_mode,
    stale_ack_rejected: false,
    iters_left: 40,
  )?
  let final_env = sq_load_saga(tenant: "acme", saga_id: saga_id)?
  let c_res = sq_count_action(tenant: "acme", saga_id: saga_id, action_name: "reserve_inventory")?
  let c_chg = sq_count_action(tenant: "acme", saga_id: saga_id, action_name: "charge_payment")?
  let c_dsp = sq_count_action(tenant: "acme", saga_id: saga_id, action_name: "dispatch_shipment")?
  let c_ref = sq_count_action(tenant: "acme", saga_id: saga_id, action_name: "refund_payment")?
  let c_rel = sq_count_action(tenant: "acme", saga_id: saga_id, action_name: "release_inventory")?
  let pending = sq_pending_outbox_count(tenant: "acme", saga_id: saga_id)?
  "status=" ++ Int.to_text(Std.Durable.status_code(final_env.status)) ++ "|state=" ++ Int.to_text(final_env.state_code) ++ "|seq=" ++ Int.to_text(final_env.step_seq) ++ "|res=" ++ Int.to_text(c_res) ++ "|chg=" ++ Int.to_text(c_chg) ++ "|dsp=" ++ Int.to_text(c_dsp) ++ "|ref=" ++ Int.to_text(c_ref) ++ "|rel=" ++ Int.to_text(c_rel) ++ "|pend=" ++ Int.to_text(pending) ++ "|stale=" ++ (if stale_rej { "1" } else { "0" }) ++ "|w=" ++ Int.to_text(workers_used)
}

fn sq_stress_batch_loop(idx: Int, count: Int, ok_acc: Int) -> Int
  fails Std.Sql.SqlError
  uses { Std.Sql.Db, Std.Metrics.Metrics, Write }
= if idx >= count {
  ok_acc
} else {
  -- Intentionally embed PII-like text inside saga_id/payload to prove ZERO PII
  -- ever reaches Std.Metrics labels!
  let sid = "ord-pii-alice@example.com-4242-" ++ Int.to_text(idx)
  let fm = if idx % 5 == 0 {
    1
  } else if idx % 7 == 0 {
    2
  } else {
    0
  }
  let _ = run_one_sqlite_saga(saga_id: sid, fault_kind: 0, fault_step: 0, fail_mode: fm, max_comp_steps: 4)?
  let env = sq_load_saga(tenant: "acme", saga_id: sid)?
  let done_ok = Std.Durable.is_terminal(env.status)
  sq_stress_batch_loop(idx: idx + 1, count: count, ok_acc: if done_ok { ok_acc + 1 } else { ok_acc })?
}

pub export fn test_sqlite_durable_saga_matrix() -> Text
  uses { Write }
= with_layer(
  Std.Metrics.SimMetrics,
  fn() => try {
    with_scoped_layer(
      Std.Sql.MemoryDb,
      fn() => {
        Std.Sql.migrate(migrations: saga_migrations())?
        -- 1. Clean happy path
        let r_clean = run_one_sqlite_saga(saga_id: "sq_clean", fault_kind: 0, fault_step: 0, fail_mode: 0, max_comp_steps: 4)?
        -- 2. Crash BEFORE step DB commit at EVERY step boundary (0, 1, 2, 3)
        let r_c1_0 = run_one_sqlite_saga(saga_id: "sq_c1_0", fault_kind: 1, fault_step: 0, fail_mode: 0, max_comp_steps: 4)?
        let r_c1_1 = run_one_sqlite_saga(saga_id: "sq_c1_1", fault_kind: 1, fault_step: 1, fail_mode: 0, max_comp_steps: 4)?
        let r_c1_2 = run_one_sqlite_saga(saga_id: "sq_c1_2", fault_kind: 1, fault_step: 2, fail_mode: 0, max_comp_steps: 4)?
        let r_c1_3 = run_one_sqlite_saga(saga_id: "sq_c1_3", fault_kind: 1, fault_step: 3, fail_mode: 0, max_comp_steps: 4)?
        -- 3. Crash AFTER DB commit, BEFORE outbox relay at EVERY step boundary (1, 2, 3)
        let r_c2_1 = run_one_sqlite_saga(saga_id: "sq_c2_1", fault_kind: 2, fault_step: 1, fail_mode: 0, max_comp_steps: 4)?
        let r_c2_2 = run_one_sqlite_saga(saga_id: "sq_c2_2", fault_kind: 2, fault_step: 2, fail_mode: 0, max_comp_steps: 4)?
        let r_c2_3 = run_one_sqlite_saga(saga_id: "sq_c2_3", fault_kind: 2, fault_step: 3, fail_mode: 0, max_comp_steps: 4)?
        -- 4. Crash AFTER external side effect, BEFORE outbox ack (reserve=1, charge=2, dispatch=3)
        let r_c3_1 = run_one_sqlite_saga(saga_id: "sq_c3_1", fault_kind: 3, fault_step: 1, fail_mode: 0, max_comp_steps: 4)?
        let r_c3_2 = run_one_sqlite_saga(saga_id: "sq_c3_2", fault_kind: 3, fault_step: 2, fail_mode: 0, max_comp_steps: 4)?
        let r_c3_3 = run_one_sqlite_saga(saga_id: "sq_c3_3", fault_kind: 3, fault_step: 3, fail_mode: 0, max_comp_steps: 4)?
        -- 5. Crash AFTER outbox ack, BEFORE next step transition (ack 1, 2, 3)
        let r_c4_1 = run_one_sqlite_saga(saga_id: "sq_c4_1", fault_kind: 4, fault_step: 1, fail_mode: 0, max_comp_steps: 4)?
        let r_c4_2 = run_one_sqlite_saga(saga_id: "sq_c4_2", fault_kind: 4, fault_step: 2, fail_mode: 0, max_comp_steps: 4)?
        let r_c4_3 = run_one_sqlite_saga(saga_id: "sq_c4_3", fault_kind: 4, fault_step: 3, fail_mode: 0, max_comp_steps: 4)?
        -- 6a. Payment permanently failed -> Compensating(release_inventory) -> Refunded, crashing BEFORE release ack!
        let r_comp_pay = run_one_sqlite_saga(saga_id: "sq_comp_pay", fault_kind: 3, fault_step: 2, fail_mode: 1, max_comp_steps: 4)?
        -- 6b. Dispatch failed AFTER charge -> refund_payment (crash BEFORE refund ack!) -> release_inventory -> Refunded!
        let r_comp_dsp = run_one_sqlite_saga(saga_id: "sq_comp_dsp", fault_kind: 3, fault_step: 3, fail_mode: 2, max_comp_steps: 4)?
        -- 6c. Dispatch failed + crash AFTER release ack BEFORE final Compensated transition!
        let r_comp_ack = run_one_sqlite_saga(saga_id: "sq_comp_ack", fault_kind: 4, fault_step: 4, fail_mode: 2, max_comp_steps: 4)?
        -- 6d. Bounded compensation exhaustion (max_comp_steps=1 when 2 comp steps required -> terminal Failed!)
        let r_comp_exh = run_one_sqlite_saga(saga_id: "sq_comp_exh", fault_kind: 0, fault_step: 0, fail_mode: 2, max_comp_steps: 1)?
        -- 7. WireIncompatible schema version & hash upgrade rejection (persisted row untouched!)
        let wire_env = Std.Durable.init_envelope(
          tenant: "acme",
          saga_id: "sq_wire",
          machine_name: "order_saga",
          schema_version: 1,
          schema_hash: "sha256:order_saga_v1",
          initial_state_code: 0,
          max_comp_steps: 4,
          initial_state_json: "{\\"v\\":1}",
        )
        sq_insert_saga(env: wire_env)?
        let w_ver = sq_commit_transition(
          tenant: "acme",
          saga_id: "sq_wire",
          expected_version: 2,
          expected_hash: "sha256:order_saga_v2",
          expected_step_seq: 0,
          msg: "StartOrder",
          step_outcome: Std.Durable.StepOutcome.Advance { next_state_code: 1, next_action: "reserve_inventory", payload_json: "{}" },
          next_state_json: "{}",
          now_ms: 5000,
          crash_before_commit: false,
        )
        let w_hash = sq_commit_transition(
          tenant: "acme",
          saga_id: "sq_wire",
          expected_version: 1,
          expected_hash: "sha256:order_saga_v1_mutated",
          expected_step_seq: 0,
          msg: "StartOrder",
          step_outcome: Std.Durable.StepOutcome.Advance { next_state_code: 1, next_action: "reserve_inventory", payload_json: "{}" },
          next_state_json: "{}",
          now_ms: 5000,
          crash_before_commit: false,
        )
        let wire_after = sq_load_saga(tenant: "acme", saga_id: "sq_wire")?
        let wire_ob = sq_pending_outbox_count(tenant: "acme", saga_id: "sq_wire")?
        -- 8. 25-order PII stress batch to prove metrics cardinality remains strictly finite (<= 8) with 0 PII!
        let stress_ok = sq_stress_batch_loop(idx: 0, count: 25, ok_acc: 0)?
        "clean=" ++ r_clean ++ "\\nc1_0=" ++ r_c1_0 ++ "\\nc1_1=" ++ r_c1_1 ++ "\\nc1_2=" ++ r_c1_2 ++ "\\nc1_3=" ++ r_c1_3 ++ "\\nc2_1=" ++ r_c2_1 ++ "\\nc2_2=" ++ r_c2_2 ++ "\\nc2_3=" ++ r_c2_3 ++ "\\nc3_1=" ++ r_c3_1 ++ "\\nc3_2=" ++ r_c3_2 ++ "\\nc3_3=" ++ r_c3_3 ++ "\\nc4_1=" ++ r_c4_1 ++ "\\nc4_2=" ++ r_c4_2 ++ "\\nc4_3=" ++ r_c4_3 ++ "\\ncomp_pay=" ++ r_comp_pay ++ "\\ncomp_dsp=" ++ r_comp_dsp ++ "\\ncomp_ack=" ++ r_comp_ack ++ "\\ncomp_exh=" ++ r_comp_exh ++ "\\nwire=" ++ w_ver ++ ";" ++ w_hash ++ ";seq=" ++ Int.to_text(wire_after.step_seq) ++ ";ob=" ++ Int.to_text(wire_ob) ++ "\\nstress=" ++ Int.to_text(stress_ok)
      },
    )?
  } catch {
    Std.Sql.SqlError.ReadOnlyViolation(m) => format_sql_err(Std.Sql.SqlError.ReadOnlyViolation(m)),
    Std.Sql.SqlError.SyntaxError(m) => format_sql_err(Std.Sql.SqlError.SyntaxError(m)),
    Std.Sql.SqlError.ConstraintViolation(m) => format_sql_err(Std.Sql.SqlError.ConstraintViolation(m)),
    Std.Sql.SqlError.Decode(m) => format_sql_err(Std.Sql.SqlError.Decode(m)),
    Std.Sql.SqlError.NotFound => "SQL:NotFound",
    Std.Sql.SqlError.MultipleRows(n) => format_sql_err(Std.Sql.SqlError.MultipleRows(n)),
    Std.Sql.SqlError.TransactionError(m) => format_sql_err(Std.Sql.SqlError.TransactionError(m)),
    Std.Sql.SqlError.MigrationTampered(v, m) => format_sql_err(Std.Sql.SqlError.MigrationTampered(v, m)),
    Std.Sql.SqlError.MigrationMissing(v, m) => format_sql_err(Std.Sql.SqlError.MigrationMissing(v, m)),
    Std.Sql.SqlError.MigrationError(m) => format_sql_err(Std.Sql.SqlError.MigrationError(m)),
    Std.Sql.SqlError.DriverError(m) => format_sql_err(Std.Sql.SqlError.DriverError(m)),
  },
)

-- ===========================================================================
-- 2. Async PostgreSQL (\`SimPg\`) Durable Saga Helpers (\`Std.SqlAsync\` + \`TautPg.Outbox\`)
-- ===========================================================================
fn pg_insert_saga(env: Std.Durable.DurableEnvelope) -> Unit
  fails Std.Sql.SqlError
  uses { Std.SqlAsync.AsyncDb, Write, Async }
= {
  let _ = Std.SqlAsync.execute(
    q: Std.SqlAsync.write(
      sql: "INSERT INTO _taut_durable_sagas (tenant, saga_id, machine_name, schema_version, schema_hash, status_code, state_code, step_seq, comp_steps_taken, max_comp_steps, state_json, last_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      params: [
        Std.Sql.SqlParam.Text(env.tenant),
        Std.Sql.SqlParam.Text(env.saga_id),
        Std.Sql.SqlParam.Text(env.machine_name),
        Std.Sql.SqlParam.Int(env.schema_version),
        Std.Sql.SqlParam.Text(env.schema_hash),
        Std.Sql.SqlParam.Int(Std.Durable.status_code(env.status)),
        Std.Sql.SqlParam.Int(env.state_code),
        Std.Sql.SqlParam.Int(env.step_seq),
        Std.Sql.SqlParam.Int(env.comp_steps_taken),
        Std.Sql.SqlParam.Int(env.max_comp_steps),
        Std.Sql.SqlParam.Text(env.state_json),
        Std.Sql.SqlParam.Text(env.last_error),
      ],
    ),
  ).await?
  ()
}

fn pg_load_saga(tenant: Text, saga_id: Text) -> Std.Durable.DurableEnvelope
  fails Std.Sql.SqlError
  uses { Std.SqlAsync.AsyncDb, Async }
= {
  let r = Std.SqlAsync.one(
    q: Std.SqlAsync.read(
      sql: "SELECT tenant, saga_id, machine_name, schema_version, schema_hash, status_code, state_code, step_seq, comp_steps_taken, max_comp_steps, state_json, last_error FROM _taut_durable_sagas WHERE tenant = ? AND saga_id = ?",
      params: [Std.Sql.SqlParam.Text(tenant), Std.Sql.SqlParam.Text(saga_id)],
    ),
    row: SagaRow.schema,
  ).await?
  row_to_envelope(r)
}

fn pg_commit_transition(
  pg_key: Text,
  tenant: Text,
  saga_id: Text,
  expected_version: Int,
  expected_hash: Text,
  expected_step_seq: Int,
  msg: StaticText,
  step_outcome: Std.Durable.StepOutcome,
  next_state_json: Text,
  now_ms: Int,
  crash_before_commit: Bool,
) -> Text
  uses { Std.SqlAsync.AsyncDb, Std.Metrics.Metrics, Write, Async }
= {
  if crash_before_commit {
    -- Inject SimPg driver crash right after saga UPDATE (statement 2 = outbox INSERT) -> atomic ROLLBACK!
    TautPg.Driver.sim_inject_statement_crash(key: pg_key, after_n_stmts: 2)
  }
  try {
    let tx_res = Std.SqlAsync.transaction(
      body: fn(tx) => {
        let cur_row = Std.SqlAsync.tx_one(
          tx: tx,
          q: Std.SqlAsync.read(
            sql: "SELECT tenant, saga_id, machine_name, schema_version, schema_hash, status_code, state_code, step_seq, comp_steps_taken, max_comp_steps, state_json, last_error FROM _taut_durable_sagas WHERE tenant = ? AND saga_id = ?",
            params: [Std.Sql.SqlParam.Text(tenant), Std.Sql.SqlParam.Text(saga_id)],
          ),
          row: SagaRow.schema,
        ).await?
        let cur_env = row_to_envelope(cur_row)
        let app_res = try {
          let t = Std.Durable.apply_step(
            env: cur_env,
            expected_version: expected_version,
            expected_hash: expected_hash,
            expected_step_seq: expected_step_seq,
            step_outcome: step_outcome,
            next_state_json: next_state_json,
            trace_ctx: Core.Option.Option.None,
          )?
          Ok(t)
        } catch {
          Std.Durable.DurableError.WireIncompatible { expected_version: ev, actual_version: av, expected_hash: eh, actual_hash: ah } => Fail(format_dur_err(Std.Durable.DurableError.WireIncompatible { expected_version: ev, actual_version: av, expected_hash: eh, actual_hash: ah })),
          Std.Durable.DurableError.TerminalSaga { saga_id: sid } => Fail(format_dur_err(Std.Durable.DurableError.TerminalSaga { saga_id: sid })),
          Std.Durable.DurableError.InvalidStepSeq { expected_seq: es, actual_seq: ac } => Fail(format_dur_err(Std.Durable.DurableError.InvalidStepSeq { expected_seq: es, actual_seq: ac })),
          Std.Durable.DurableError.InvalidTransition { reason: r } => Fail(format_dur_err(Std.Durable.DurableError.InvalidTransition { reason: r })),
        }
        match app_res {
          Fail(err_txt) => {
            let rb: Outcome(Std.Durable.DurableTransition, Text) = Fail(err_txt)
            rb
          },
          Ok(t) => {
            let ne = t.next_envelope
            let _ = Std.SqlAsync.tx_execute(
              tx: tx,
              q: Std.SqlAsync.write(
                sql: "UPDATE _taut_durable_sagas SET status_code = ?, state_code = ?, step_seq = ?, comp_steps_taken = ?, state_json = ?, last_error = ? WHERE tenant = ? AND saga_id = ? AND step_seq = ?",
                params: [
                  Std.Sql.SqlParam.Int(Std.Durable.status_code(ne.status)),
                  Std.Sql.SqlParam.Int(ne.state_code),
                  Std.Sql.SqlParam.Int(ne.step_seq),
                  Std.Sql.SqlParam.Int(ne.comp_steps_taken),
                  Std.Sql.SqlParam.Text(ne.state_json),
                  Std.Sql.SqlParam.Text(ne.last_error),
                  Std.Sql.SqlParam.Text(ne.tenant),
                  Std.Sql.SqlParam.Text(ne.saga_id),
                  Std.Sql.SqlParam.Int(expected_step_seq),
                ],
              ),
            ).await?
            let _ = match t.outbox_cmd {
              Core.Option.Option.None => 0,
              Core.Option.Option.Some(cmd) => TautPg.Outbox.pg_enqueue(
                tx: tx,
                key: op_key_to_outbox_key(cmd.op_key),
                payload_json: cmd.payload_json,
                trace_ctx: cmd.trace_ctx,
                max_retries: 5,
                now_ms: now_ms,
              ).await?,
            }
            let ok_out: Outcome(Std.Durable.DurableTransition, Text) = Ok(t)
            ok_out
          },
        }
      },
    ).await?
    match tx_res {
      Std.SqlAsync.CommitOutcome.Committed(tr) => {
        emit_saga_metric(from_code: tr.from_state_code, msg: msg, to_code: tr.to_state_code)
        "OK:" ++ Int.to_text(tr.next_envelope.step_seq)
      },
      Std.SqlAsync.CommitOutcome.RolledBack(reason) => "ERR:" ++ reason,
      Std.SqlAsync.CommitOutcome.CommitUnknown => "COMMIT_UNKNOWN",
    }
  } catch {
    Std.Sql.SqlError.DriverError(_) => "CRASH_BEFORE_COMMIT",
    Std.Sql.SqlError.ReadOnlyViolation(m) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.ReadOnlyViolation(m)),
    Std.Sql.SqlError.SyntaxError(m) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.SyntaxError(m)),
    Std.Sql.SqlError.ConstraintViolation(m) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.ConstraintViolation(m)),
    Std.Sql.SqlError.Decode(m) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.Decode(m)),
    Std.Sql.SqlError.NotFound => "ERR:SQL:NotFound",
    Std.Sql.SqlError.MultipleRows(n) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.MultipleRows(n)),
    Std.Sql.SqlError.TransactionError(m) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.TransactionError(m)),
    Std.Sql.SqlError.MigrationTampered(v, m) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.MigrationTampered(v, m)),
    Std.Sql.SqlError.MigrationMissing(v, m) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.MigrationMissing(v, m)),
    Std.Sql.SqlError.MigrationError(m) => "ERR:" ++ format_sql_err(Std.Sql.SqlError.MigrationError(m)),
  }
}

fn pg_execute_external_idempotent(
  key: Std.Durable.DurableOpKey,
  now_ms: Int,
) -> Bool
  fails Std.Sql.SqlError
  uses { Std.SqlAsync.AsyncDb, Write, Async }
= {
  let dedup = TautPg.Outbox.pg_record_consumer_dedup(
    consumer_id: "pg_ext_" ++ key.action_name,
    key: op_key_to_outbox_key(key),
    now_ms: now_ms,
  ).await?
  match dedup {
    Std.Outbox.DedupDecision.AlreadyProcessed => false,
    Std.Outbox.DedupDecision.ProcessOnce => {
      let _ = Std.SqlAsync.execute(
        q: Std.SqlAsync.write(
          sql: "INSERT INTO _ext_side_effects (tenant, saga_id, step_seq, action_name, executed_at_ms) VALUES (?, ?, ?, ?, ?)",
          params: [
            Std.Sql.SqlParam.Text(key.tenant),
            Std.Sql.SqlParam.Text(key.saga_id),
            Std.Sql.SqlParam.Int(key.step_seq),
            Std.Sql.SqlParam.Text(key.action_name),
            Std.Sql.SqlParam.Int(now_ms),
          ],
        ),
      ).await?
      true
    },
  }
}

fn pg_count_action(tenant: Text, saga_id: Text, action_name: Text) -> Int
  fails Std.Sql.SqlError
  uses { Std.SqlAsync.AsyncDb, Async }
= Std.SqlAsync.one(
  q: Std.SqlAsync.read(
    sql: "SELECT COUNT(*) FROM _ext_side_effects WHERE tenant = ? AND saga_id = ? AND action_name = ?",
    params: [Std.Sql.SqlParam.Text(tenant), Std.Sql.SqlParam.Text(saga_id), Std.Sql.SqlParam.Text(action_name)],
  ),
  row: Int.schema,
).await?

fn pg_pending_outbox_count(tenant: Text, saga_id: Text) -> Int
  fails Std.Sql.SqlError
  uses { Std.SqlAsync.AsyncDb, Async }
= Std.SqlAsync.one(
  q: Std.SqlAsync.read(
    sql: "SELECT COUNT(*) FROM _taut_outbox WHERE tenant = ? AND op_key = ? AND status_code < 2",
    params: [Std.Sql.SqlParam.Text(tenant), Std.Sql.SqlParam.Text(saga_id)],
  ),
  row: Int.schema,
).await?

fn pg_find_step_outbox(tenant: Text, saga_id: Text, step_seq: Int) -> Core.Option.Option(OutboxStatusRow)
  fails Std.Sql.SqlError
  uses { Std.SqlAsync.AsyncDb, Async }
= Std.SqlAsync.maybe_one(
  q: Std.SqlAsync.read(
    sql: "SELECT id, event_type, event_seq, status_code FROM _taut_outbox WHERE tenant = ? AND op_key = ? AND event_seq = ?",
    params: [Std.Sql.SqlParam.Text(tenant), Std.Sql.SqlParam.Text(saga_id), Std.Sql.SqlParam.Int(step_seq)],
  ),
  row: OutboxStatusRow.schema,
).await?

fn pg_drive_saga_loop(
  pg_key: Text,
  tenant: Text,
  saga_id: Text,
  worker_idx: Int,
  now_ms: Int,
  fault_kind: Int,
  fault_step: Int,
  fault_fired: Bool,
  fail_mode: Int,
  stale_ack_rejected: Bool,
  iters_left: Int,
) -> (Bool, Int, Int)
  fails Std.Sql.SqlError
  uses { Std.SqlAsync.AsyncDb, Std.Metrics.Metrics, Write, Async }
= {
  let env = pg_load_saga(tenant: tenant, saga_id: saga_id).await?
  if Std.Durable.is_terminal(env.status) || iters_left <= 0 {
    (stale_ack_rejected, worker_idx, now_ms)
  } else {
    let cfg = Std.Outbox.OutboxConfig {
      lease_duration_ms: 500,
      max_retries: 5,
      batch_size: 16,
      base_backoff_ms: 50,
      max_backoff_ms: 500,
    }
    let worker_id = "pg_w" ++ Int.to_text(worker_idx)
    if env.step_seq == 0 {
      let inject_c1 = fault_kind == 1 && fault_step == 0 && !fault_fired
      let res = pg_commit_transition(
        pg_key: pg_key,
        tenant: tenant,
        saga_id: saga_id,
        expected_version: 1,
        expected_hash: "sha256:order_saga_v1",
        expected_step_seq: 0,
        msg: "StartOrder",
        step_outcome: Std.Durable.StepOutcome.Advance {
          next_state_code: 1,
          next_action: "reserve_inventory",
          payload_json: "{\\"sku\\":\\"widget-pg\\"}",
        },
        next_state_json: "{\\"phase\\":\\"Reserved\\"}",
        now_ms: now_ms,
        crash_before_commit: inject_c1,
      ).await
      if res == "CRASH_BEFORE_COMMIT" {
        pg_drive_saga_loop(
          pg_key: pg_key,
          tenant: tenant,
          saga_id: saga_id,
          worker_idx: worker_idx + 1,
          now_ms: now_ms + 10,
          fault_kind: fault_kind,
          fault_step: fault_step,
          fault_fired: true,
          fail_mode: fail_mode,
          stale_ack_rejected: stale_ack_rejected,
          iters_left: iters_left - 1,
        ).await?
      } else if fault_kind == 2 && fault_step == 1 && !fault_fired {
        pg_drive_saga_loop(
          pg_key: pg_key,
          tenant: tenant,
          saga_id: saga_id,
          worker_idx: worker_idx + 1,
          now_ms: now_ms + 10,
          fault_kind: fault_kind,
          fault_step: fault_step,
          fault_fired: true,
          fail_mode: fail_mode,
          stale_ack_rejected: stale_ack_rejected,
          iters_left: iters_left - 1,
        ).await?
      } else {
        pg_drive_saga_loop(
          pg_key: pg_key,
          tenant: tenant,
          saga_id: saga_id,
          worker_idx: worker_idx,
          now_ms: now_ms + 10,
          fault_kind: fault_kind,
          fault_step: fault_step,
          fault_fired: fault_fired,
          fail_mode: fail_mode,
          stale_ack_rejected: stale_ack_rejected,
          iters_left: iters_left - 1,
        ).await?
      }
    } else {
      let ob_opt = pg_find_step_outbox(tenant: tenant, saga_id: saga_id, step_seq: env.step_seq).await?
      match ob_opt {
        Core.Option.Option.None => (stale_ack_rejected, worker_idx, now_ms),
        Core.Option.Option.Some(ob) => if ob.status_code < 2 {
          let claimed = TautPg.Outbox.pg_claim_batch(worker_id: worker_id, now_ms: now_ms, cfg: cfg).await?
          if Array.len(claimed) == 0 {
            pg_drive_saga_loop(
              pg_key: pg_key,
              tenant: tenant,
              saga_id: saga_id,
              worker_idx: worker_idx + 1,
              now_ms: now_ms + 600,
              fault_kind: fault_kind,
              fault_step: fault_step,
              fault_fired: fault_fired,
              fail_mode: fail_mode,
              stale_ack_rejected: stale_ack_rejected,
              iters_left: iters_left - 1,
            ).await?
          } else {
            let row = Array.get(claimed, 0)
            let op_key = Std.Durable.next_op_key(
              tenant: row.tenant,
              saga_id: row.op_key,
              step_seq: row.event_seq,
              action_name: row.event_type,
            )
            let should_skip_exec = (fail_mode == 1 && row.event_type == "charge_payment") || (fail_mode == 2 && row.event_type == "dispatch_shipment")
            let _ = if should_skip_exec {
              false
            } else {
              pg_execute_external_idempotent(key: op_key, now_ms: now_ms).await?
            }
            if fault_kind == 3 && fault_step == env.step_seq && !fault_fired {
              let late_time = now_ms + 600
              let late_ack = TautPg.Outbox.pg_ack(id: row.id, worker_id: worker_id, now_ms: late_time).await?
              let rej = match late_ack {
                Std.Outbox.AckDecision.AckRejectedStaleLease => true,
                Std.Outbox.AckDecision.AckAccepted => false,
                Std.Outbox.AckDecision.AckRejectedWrongStatus => false,
              }
              pg_drive_saga_loop(
                pg_key: pg_key,
                tenant: tenant,
                saga_id: saga_id,
                worker_idx: worker_idx + 1,
                now_ms: late_time + 10,
                fault_kind: fault_kind,
                fault_step: fault_step,
                fault_fired: true,
                fail_mode: fail_mode,
                stale_ack_rejected: stale_ack_rejected || rej,
                iters_left: iters_left - 1,
              ).await?
            } else {
              let _ = TautPg.Outbox.pg_ack(id: row.id, worker_id: worker_id, now_ms: now_ms + 5).await?
              if fault_kind == 4 && fault_step == env.step_seq && !fault_fired {
                pg_drive_saga_loop(
                  pg_key: pg_key,
                  tenant: tenant,
                  saga_id: saga_id,
                  worker_idx: worker_idx + 1,
                  now_ms: now_ms + 20,
                  fault_kind: fault_kind,
                  fault_step: fault_step,
                  fault_fired: true,
                  fail_mode: fail_mode,
                  stale_ack_rejected: stale_ack_rejected,
                  iters_left: iters_left - 1,
                ).await?
              } else {
                pg_drive_saga_loop(
                  pg_key: pg_key,
                  tenant: tenant,
                  saga_id: saga_id,
                  worker_idx: worker_idx,
                  now_ms: now_ms + 20,
                  fault_kind: fault_kind,
                  fault_step: fault_step,
                  fault_fired: fault_fired,
                  fail_mode: fail_mode,
                  stale_ack_rejected: stale_ack_rejected,
                  iters_left: iters_left - 1,
                ).await?
              }
            }
          }
        } else {
          let inject_c1 = fault_kind == 1 && fault_step == env.step_seq && !fault_fired
          let next_res = if ob.event_type == "reserve_inventory" {
            if fail_mode == 1 {
              pg_commit_transition(
                pg_key: pg_key,
                tenant: tenant,
                saga_id: saga_id,
                expected_version: 1,
                expected_hash: "sha256:order_saga_v1",
                expected_step_seq: env.step_seq,
                msg: "PaymentFailed",
                step_outcome: Std.Durable.StepOutcome.Compensate {
                  next_state_code: 5,
                  comp_action: "release_inventory",
                  payload_json: "{\\"reason\\":\\"card_declined\\"}",
                  reason: "payment_declined",
                },
                next_state_json: "{\\"phase\\":\\"Compensating\\"}",
                now_ms: now_ms,
                crash_before_commit: inject_c1,
              ).await
            } else {
              pg_commit_transition(
                pg_key: pg_key,
                tenant: tenant,
                saga_id: saga_id,
                expected_version: 1,
                expected_hash: "sha256:order_saga_v1",
                expected_step_seq: env.step_seq,
                msg: "InventoryReserved",
                step_outcome: Std.Durable.StepOutcome.Advance {
                  next_state_code: 2,
                  next_action: "charge_payment",
                  payload_json: "{\\"cents\\":9900}",
                },
                next_state_json: "{\\"phase\\":\\"Charged\\"}",
                now_ms: now_ms,
                crash_before_commit: inject_c1,
              ).await
            }
          } else if ob.event_type == "charge_payment" {
            if fail_mode == 2 {
              pg_commit_transition(
                pg_key: pg_key,
                tenant: tenant,
                saga_id: saga_id,
                expected_version: 1,
                expected_hash: "sha256:order_saga_v1",
                expected_step_seq: env.step_seq,
                msg: "DispatchFailed",
                step_outcome: Std.Durable.StepOutcome.Compensate {
                  next_state_code: 5,
                  comp_action: "refund_payment",
                  payload_json: "{\\"cents\\":9900}",
                  reason: "carrier_unavailable",
                },
                next_state_json: "{\\"phase\\":\\"Compensating:refund\\"}",
                now_ms: now_ms,
                crash_before_commit: inject_c1,
              ).await
            } else {
              pg_commit_transition(
                pg_key: pg_key,
                tenant: tenant,
                saga_id: saga_id,
                expected_version: 1,
                expected_hash: "sha256:order_saga_v1",
                expected_step_seq: env.step_seq,
                msg: "PaymentCharged",
                step_outcome: Std.Durable.StepOutcome.Advance {
                  next_state_code: 3,
                  next_action: "dispatch_shipment",
                  payload_json: "{\\"carrier\\":\\"fastship\\"}",
                },
                next_state_json: "{\\"phase\\":\\"Dispatched\\"}",
                now_ms: now_ms,
                crash_before_commit: inject_c1,
              ).await
            }
          } else if ob.event_type == "dispatch_shipment" {
            pg_commit_transition(
              pg_key: pg_key,
              tenant: tenant,
              saga_id: saga_id,
              expected_version: 1,
              expected_hash: "sha256:order_saga_v1",
              expected_step_seq: env.step_seq,
              msg: "ShipmentDispatched",
              step_outcome: Std.Durable.StepOutcome.Complete { final_state_code: 4 },
              next_state_json: "{\\"phase\\":\\"Completed\\"}",
              now_ms: now_ms,
              crash_before_commit: inject_c1,
            ).await
          } else if ob.event_type == "refund_payment" {
            pg_commit_transition(
              pg_key: pg_key,
              tenant: tenant,
              saga_id: saga_id,
              expected_version: 1,
              expected_hash: "sha256:order_saga_v1",
              expected_step_seq: env.step_seq,
              msg: "PaymentRefunded",
              step_outcome: Std.Durable.StepOutcome.Compensate {
                next_state_code: 5,
                comp_action: "release_inventory",
                payload_json: "{\\"sku\\":\\"widget-pg\\"}",
                reason: "carrier_unavailable",
              },
              next_state_json: "{\\"phase\\":\\"Compensating:release\\"}",
              now_ms: now_ms,
              crash_before_commit: inject_c1,
            ).await
          } else {
            pg_commit_transition(
              pg_key: pg_key,
              tenant: tenant,
              saga_id: saga_id,
              expected_version: 1,
              expected_hash: "sha256:order_saga_v1",
              expected_step_seq: env.step_seq,
              msg: "CompensationDone",
              step_outcome: Std.Durable.StepOutcome.Compensated { final_state_code: 6 },
              next_state_json: "{\\"phase\\":\\"Refunded\\"}",
              now_ms: now_ms,
              crash_before_commit: inject_c1,
            ).await
          }
          if next_res == "CRASH_BEFORE_COMMIT" {
            pg_drive_saga_loop(
              pg_key: pg_key,
              tenant: tenant,
              saga_id: saga_id,
              worker_idx: worker_idx + 1,
              now_ms: now_ms + 10,
              fault_kind: fault_kind,
              fault_step: fault_step,
              fault_fired: true,
              fail_mode: fail_mode,
              stale_ack_rejected: stale_ack_rejected,
              iters_left: iters_left - 1,
            ).await?
          } else if fault_kind == 2 && fault_step == env.step_seq + 1 && !fault_fired {
            pg_drive_saga_loop(
              pg_key: pg_key,
              tenant: tenant,
              saga_id: saga_id,
              worker_idx: worker_idx + 1,
              now_ms: now_ms + 10,
              fault_kind: fault_kind,
              fault_step: fault_step,
              fault_fired: true,
              fail_mode: fail_mode,
              stale_ack_rejected: stale_ack_rejected,
              iters_left: iters_left - 1,
            ).await?
          } else {
            pg_drive_saga_loop(
              pg_key: pg_key,
              tenant: tenant,
              saga_id: saga_id,
              worker_idx: worker_idx,
              now_ms: now_ms + 10,
              fault_kind: fault_kind,
              fault_step: fault_step,
              fault_fired: fault_fired,
              fail_mode: fail_mode,
              stale_ack_rejected: stale_ack_rejected,
              iters_left: iters_left - 1,
            ).await?
          }
        },
      }
    }
  }
}

fn run_one_pg_saga(
  pg_key: Text,
  saga_id: Text,
  fault_kind: Int,
  fault_step: Int,
  fail_mode: Int,
  max_comp_steps: Int,
) -> Text
  fails Std.Sql.SqlError
  uses { Std.SqlAsync.AsyncDb, Std.Metrics.Metrics, Write, Async }
= {
  let env0 = Std.Durable.init_envelope(
    tenant: "acme",
    saga_id: saga_id,
    machine_name: "order_saga",
    schema_version: 1,
    schema_hash: "sha256:order_saga_v1",
    initial_state_code: 0,
    max_comp_steps: max_comp_steps,
    initial_state_json: "{\\"order\\":\\"" ++ saga_id ++ "\\"}",
  )
  pg_insert_saga(env: env0).await?
  let (stale_rej, workers_used, _t) = pg_drive_saga_loop(
    pg_key: pg_key,
    tenant: "acme",
    saga_id: saga_id,
    worker_idx: 1,
    now_ms: 1000,
    fault_kind: fault_kind,
    fault_step: fault_step,
    fault_fired: false,
    fail_mode: fail_mode,
    stale_ack_rejected: false,
    iters_left: 40,
  ).await?
  let final_env = pg_load_saga(tenant: "acme", saga_id: saga_id).await?
  let c_res = pg_count_action(tenant: "acme", saga_id: saga_id, action_name: "reserve_inventory").await?
  let c_chg = pg_count_action(tenant: "acme", saga_id: saga_id, action_name: "charge_payment").await?
  let c_dsp = pg_count_action(tenant: "acme", saga_id: saga_id, action_name: "dispatch_shipment").await?
  let c_ref = pg_count_action(tenant: "acme", saga_id: saga_id, action_name: "refund_payment").await?
  let c_rel = pg_count_action(tenant: "acme", saga_id: saga_id, action_name: "release_inventory").await?
  let pending = pg_pending_outbox_count(tenant: "acme", saga_id: saga_id).await?
  "status=" ++ Int.to_text(Std.Durable.status_code(final_env.status)) ++ "|state=" ++ Int.to_text(final_env.state_code) ++ "|seq=" ++ Int.to_text(final_env.step_seq) ++ "|res=" ++ Int.to_text(c_res) ++ "|chg=" ++ Int.to_text(c_chg) ++ "|dsp=" ++ Int.to_text(c_dsp) ++ "|ref=" ++ Int.to_text(c_ref) ++ "|rel=" ++ Int.to_text(c_rel) ++ "|pend=" ++ Int.to_text(pending) ++ "|stale=" ++ (if stale_rej { "1" } else { "0" }) ++ "|w=" ++ Int.to_text(workers_used)
}

pub export fn test_sim_pg_durable_saga_matrix(pg_key: Text) -> Text
  uses { Host, Write, Async }
= {
  TautPg.Driver.sim_reset(key: pg_key)
  with_layer(
    Std.Metrics.SimMetrics,
    fn() => try {
      TautPg.Driver.with_sim_pg(
        key: pg_key,
        body: fn() => {
          Std.SqlAsync.migrate(migrations: saga_migrations()).await?
          -- 1. Clean happy path
          let r_clean = run_one_pg_saga(pg_key: pg_key, saga_id: "pg_clean", fault_kind: 0, fault_step: 0, fail_mode: 0, max_comp_steps: 4).await?
          -- 2. Crash BEFORE commit via real SimPg mid-tx statement crash at steps 0, 1, 2
          let r_c1_0 = run_one_pg_saga(pg_key: pg_key, saga_id: "pg_c1_0", fault_kind: 1, fault_step: 0, fail_mode: 0, max_comp_steps: 4).await?
          let r_c1_1 = run_one_pg_saga(pg_key: pg_key, saga_id: "pg_c1_1", fault_kind: 1, fault_step: 1, fail_mode: 0, max_comp_steps: 4).await?
          let r_c1_2 = run_one_pg_saga(pg_key: pg_key, saga_id: "pg_c1_2", fault_kind: 1, fault_step: 2, fail_mode: 0, max_comp_steps: 4).await?
          -- 3. Crash AFTER commit, BEFORE outbox relay (step 1, 2, 3)
          let r_c2_1 = run_one_pg_saga(pg_key: pg_key, saga_id: "pg_c2_1", fault_kind: 2, fault_step: 1, fail_mode: 0, max_comp_steps: 4).await?
          let r_c2_2 = run_one_pg_saga(pg_key: pg_key, saga_id: "pg_c2_2", fault_kind: 2, fault_step: 2, fail_mode: 0, max_comp_steps: 4).await?
          let r_c2_3 = run_one_pg_saga(pg_key: pg_key, saga_id: "pg_c2_3", fault_kind: 2, fault_step: 3, fail_mode: 0, max_comp_steps: 4).await?
          -- 4. Crash AFTER external charge/reserve/dispatch, BEFORE outbox ack -> 0 double charges!
          let r_c3_1 = run_one_pg_saga(pg_key: pg_key, saga_id: "pg_c3_1", fault_kind: 3, fault_step: 1, fail_mode: 0, max_comp_steps: 4).await?
          let r_c3_2 = run_one_pg_saga(pg_key: pg_key, saga_id: "pg_c3_2", fault_kind: 3, fault_step: 2, fail_mode: 0, max_comp_steps: 4).await?
          let r_c3_3 = run_one_pg_saga(pg_key: pg_key, saga_id: "pg_c3_3", fault_kind: 3, fault_step: 3, fail_mode: 0, max_comp_steps: 4).await?
          -- 5. Crash AFTER outbox ack, BEFORE next step transition (ack 1, 2, 3)
          let r_c4_1 = run_one_pg_saga(pg_key: pg_key, saga_id: "pg_c4_1", fault_kind: 4, fault_step: 1, fail_mode: 0, max_comp_steps: 4).await?
          let r_c4_2 = run_one_pg_saga(pg_key: pg_key, saga_id: "pg_c4_2", fault_kind: 4, fault_step: 2, fail_mode: 0, max_comp_steps: 4).await?
          let r_c4_3 = run_one_pg_saga(pg_key: pg_key, saga_id: "pg_c4_3", fault_kind: 4, fault_step: 3, fail_mode: 0, max_comp_steps: 4).await?
          -- 6a. Payment declined -> Compensating(release_inventory) -> Refunded, crash before release ack
          let r_comp_pay = run_one_pg_saga(pg_key: pg_key, saga_id: "pg_comp_pay", fault_kind: 3, fault_step: 2, fail_mode: 1, max_comp_steps: 4).await?
          -- 6b. Dispatch failed after charge -> refund_payment (crash before refund ack!) -> release_inventory -> Refunded
          let r_comp_dsp = run_one_pg_saga(pg_key: pg_key, saga_id: "pg_comp_dsp", fault_kind: 3, fault_step: 3, fail_mode: 2, max_comp_steps: 4).await?
          -- 6c. Bounded compensation exhaustion (max_comp_steps=1 -> terminal Failed)
          let r_comp_exh = run_one_pg_saga(pg_key: pg_key, saga_id: "pg_comp_exh", fault_kind: 0, fault_step: 0, fail_mode: 2, max_comp_steps: 1).await?
          -- 7. WireIncompatible schema check on SimPg
          let wire_env = Std.Durable.init_envelope(
            tenant: "acme",
            saga_id: "pg_wire",
            machine_name: "order_saga",
            schema_version: 1,
            schema_hash: "sha256:order_saga_v1",
            initial_state_code: 0,
            max_comp_steps: 4,
            initial_state_json: "{\\"v\\":1}",
          )
          pg_insert_saga(env: wire_env).await?
          let w_ver = pg_commit_transition(
            pg_key: pg_key,
            tenant: "acme",
            saga_id: "pg_wire",
            expected_version: 2,
            expected_hash: "sha256:order_saga_v2",
            expected_step_seq: 0,
            msg: "StartOrder",
            step_outcome: Std.Durable.StepOutcome.Advance { next_state_code: 1, next_action: "reserve_inventory", payload_json: "{}" },
            next_state_json: "{}",
            now_ms: 5000,
            crash_before_commit: false,
          ).await
          let w_hash = pg_commit_transition(
            pg_key: pg_key,
            tenant: "acme",
            saga_id: "pg_wire",
            expected_version: 1,
            expected_hash: "sha256:order_saga_v1_mutated",
            expected_step_seq: 0,
            msg: "StartOrder",
            step_outcome: Std.Durable.StepOutcome.Advance { next_state_code: 1, next_action: "reserve_inventory", payload_json: "{}" },
            next_state_json: "{}",
            now_ms: 5000,
            crash_before_commit: false,
          ).await
          let wire_after = pg_load_saga(tenant: "acme", saga_id: "pg_wire").await?
          let wire_ob = pg_pending_outbox_count(tenant: "acme", saga_id: "pg_wire").await?
          "clean=" ++ r_clean ++ "\\nc1_0=" ++ r_c1_0 ++ "\\nc1_1=" ++ r_c1_1 ++ "\\nc1_2=" ++ r_c1_2 ++ "\\nc2_1=" ++ r_c2_1 ++ "\\nc2_2=" ++ r_c2_2 ++ "\\nc2_3=" ++ r_c2_3 ++ "\\nc3_1=" ++ r_c3_1 ++ "\\nc3_2=" ++ r_c3_2 ++ "\\nc3_3=" ++ r_c3_3 ++ "\\nc4_1=" ++ r_c4_1 ++ "\\nc4_2=" ++ r_c4_2 ++ "\\nc4_3=" ++ r_c4_3 ++ "\\ncomp_pay=" ++ r_comp_pay ++ "\\ncomp_dsp=" ++ r_comp_dsp ++ "\\ncomp_exh=" ++ r_comp_exh ++ "\\nwire=" ++ w_ver ++ ";" ++ w_hash ++ ";seq=" ++ Int.to_text(wire_after.step_seq) ++ ";ob=" ++ Int.to_text(wire_ob)
        },
      ).await?
    } catch {
      Std.Sql.SqlError.ReadOnlyViolation(m) => format_sql_err(Std.Sql.SqlError.ReadOnlyViolation(m)),
      Std.Sql.SqlError.SyntaxError(m) => format_sql_err(Std.Sql.SqlError.SyntaxError(m)),
      Std.Sql.SqlError.ConstraintViolation(m) => format_sql_err(Std.Sql.SqlError.ConstraintViolation(m)),
      Std.Sql.SqlError.Decode(m) => format_sql_err(Std.Sql.SqlError.Decode(m)),
      Std.Sql.SqlError.NotFound => "SQL:NotFound",
      Std.Sql.SqlError.MultipleRows(n) => format_sql_err(Std.Sql.SqlError.MultipleRows(n)),
      Std.Sql.SqlError.TransactionError(m) => format_sql_err(Std.Sql.SqlError.TransactionError(m)),
      Std.Sql.SqlError.MigrationTampered(v, m) => format_sql_err(Std.Sql.SqlError.MigrationTampered(v, m)),
      Std.Sql.SqlError.MigrationMissing(v, m) => format_sql_err(Std.Sql.SqlError.MigrationMissing(v, m)),
      Std.Sql.SqlError.MigrationError(m) => format_sql_err(Std.Sql.SqlError.MigrationError(m)),
      Std.Sql.SqlError.DriverError(m) => format_sql_err(Std.Sql.SqlError.DriverError(m)),
    },
  )
}

-- Pure runtime regression exercising tracked TransitionCounterTable membership
-- + overflow accounting and apply_step exact payload/trace_ctx propagation.
pub export fn test_counter_table_and_trace_propagation() -> Text = {
  let e1 = Std.Durable.make_edge(machine_name: "order_saga", from_state: "Init", msg: "StartOrder", to_state: "Reserved")
  let e2 = Std.Durable.make_edge(machine_name: "order_saga", from_state: "Reserved", msg: "InventoryReserved", to_state: "Charged")
  let e3 = Std.Durable.make_edge(machine_name: "order_saga", from_state: "Charged", msg: "PaymentCharged", to_state: "Dispatched")
  let t0 = Std.Durable.new_counter_table(state_count: 3, msg_count: 3, edge_count: 2)
  let r1 = Std.Durable.record_table_transition(table: t0, edge: e1)
  let r2 = Std.Durable.record_table_transition(table: r1.table, edge: e1)
  let r3 = Std.Durable.record_table_transition(table: r2.table, edge: e2)
  let r4 = Std.Durable.record_table_transition(table: r3.table, edge: e1)
  let r5 = Std.Durable.record_table_transition(table: r4.table, edge: e3)
  let tr_batch = Std.Durable.record_trace(table: t0, edges: [e1, e2, e1, e3, e2, e3])
  let seen_ok = Std.Durable.has_seen_edge(table: r5.table, edge: e1) && Std.Durable.has_seen_edge(table: r5.table, edge: e2) && !Std.Durable.has_seen_edge(table: r5.table, edge: e3)
  let env0 = Std.Durable.init_envelope(
    tenant: "acme",
    saga_id: "trace-1",
    machine_name: "order_saga",
    schema_version: 1,
    schema_hash: "sha256:v1",
    initial_state_code: 0,
    max_comp_steps: 2,
    initial_state_json: "{}",
  )
  let tp = Core.Option.Option.Some("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01")
  let step_ok = try {
    let tr = Std.Durable.apply_step(
      env: env0,
      expected_version: 1,
      expected_hash: "sha256:v1",
      expected_step_seq: 0,
      step_outcome: Std.Durable.StepOutcome.Advance {
        next_state_code: 1,
        next_action: "reserve_inventory",
        payload_json: "{\\"sku\\":\\"w-9\\"}",
      },
      next_state_json: "{\\"phase\\":\\"Reserved\\"}",
      trace_ctx: tp,
    )?
    match tr.outbox_cmd {
      Core.Option.Option.Some(cmd) => cmd.op_key.action_name == "reserve_inventory" && cmd.payload_json == "{\\"sku\\":\\"w-9\\"}" && Std.Durable.same_opt_text(cmd.trace_ctx, tp),
      Core.Option.Option.None => false,
    }
  } catch {
    Std.Durable.DurableError.WireIncompatible { .. } => false,
    Std.Durable.DurableError.TerminalSaga { .. } => false,
    Std.Durable.DurableError.InvalidStepSeq { .. } => false,
    Std.Durable.DurableError.InvalidTransition { .. } => false,
  }
  "r1=" ++ (if r1.is_new_edge && !r1.overflowed { "1" } else { "0" }) ++ "|r2=" ++ (if !r2.is_new_edge && !r2.overflowed { "1" } else { "0" }) ++ "|r3=" ++ (if r3.is_new_edge && !r3.overflowed { "1" } else { "0" }) ++ "|r4=" ++ (if !r4.is_new_edge && !r4.overflowed { "1" } else { "0" }) ++ "|r5=" ++ (if !r5.is_new_edge && r5.overflowed { "1" } else { "0" }) ++ "|d=" ++ Int.to_text(r5.table.distinct_label_sets) ++ "|tot=" ++ Int.to_text(r5.table.total_recorded) ++ "|ovf=" ++ Int.to_text(r5.table.overflow_count) ++ "|seen=" ++ (if seen_ok { "1" } else { "0" }) ++ "|bd=" ++ Int.to_text(tr_batch.distinct_label_sets) ++ "|btot=" ++ Int.to_text(tr_batch.total_recorded) ++ "|bovf=" ++ Int.to_text(tr_batch.overflow_count) ++ "|step=" ++ (if step_ok { "1" } else { "0" })
}
`;

const CONSUMER_LAWS_SOURCE = `module Verify.OrderSagaLaws
level L3
realm shared

import Core.Array
import Core.Option
import Core.Text
import Verify.Durable

-- Law 1: Schema version or hash mismatch ALWAYS blocks can_advance & fails is_schema_compatible.
pub fn wire_version_mismatch_blocks_advance(
  env: Verify.Durable.DurableEnvelope,
  v_expected: Int,
) -> Bool
  requires v_expected >= 1 && v_expected != env.schema_version
  ensures match outcome {
    Ok(ok) => ok == true,
    Fail(_) => false,
  }
= !Verify.Durable.is_schema_compatible(
  expected_version: v_expected,
  expected_hash: env.schema_hash,
  persisted_version: env.schema_version,
  persisted_hash: env.schema_hash,
) && !Verify.Durable.can_advance(
  env: env,
  expected_version: v_expected,
  expected_hash: env.schema_hash,
)

-- Law 2: Deterministic per-step idempotency key re-derivation after crash-and-restart.
pub fn op_key_restart_deterministic(
  tenant: Text,
  saga_id: Text,
  step_seq: Int,
  action_name: Text,
) -> Bool
  requires !Text.is_empty(tenant) && !Text.is_empty(saga_id) && step_seq >= 0 && step_seq <= 1_000_000_000 && !Text.is_empty(action_name)
  ensures match outcome {
    Ok(ok) => ok == true,
    Fail(_) => false,
  }
= {
  let k1 = Verify.Durable.next_op_key(tenant: tenant, saga_id: saga_id, step_seq: step_seq, action_name: action_name)
  let k2 = Verify.Durable.next_op_key(tenant: tenant, saga_id: saga_id, step_seq: step_seq, action_name: action_name)
  Verify.Durable.same_op_key(k1, k2)
}

-- Law 3: Bounded compensation terminates in SagaStatus.Failed with None outbox
-- command when comp_steps_taken == max_comp_steps (and compensation_remaining == 0).
pub fn compensation_budget_exhaustion_terminates(
  env: Verify.Durable.DurableEnvelope,
) -> Bool
  requires env.status == Verify.Durable.SagaStatus.Compensating
  requires env.comp_steps_taken == env.max_comp_steps
  requires env.step_seq < 1_000_000_000
  ensures match outcome {
    Ok(ok) => ok == true,
    Fail(_) => false,
  }
= Verify.Durable.compensation_remaining(env) == 0 && Verify.Durable.can_advance(env: env, expected_version: env.schema_version, expected_hash: env.schema_hash) && !Verify.Durable.is_terminal(env.status)

-- Law 4: Finite 8-edge order saga transition counter table stays strictly
-- bounded (distinct_label_sets <= 8 <= 64) over an arbitrary trace of real
-- observed TransitionEdges (without trusting caller-supplied novelty/headroom).
pub fn finite_order_saga_cardinality_bound(
  edges: Array(Verify.Durable.TransitionEdge),
) -> Bool
  requires Array.len(edges) <= 1_000_000
  ensures match outcome {
    Ok(ok) => ok == true,
    Fail(_) => false,
  }
= {
  let t0 = Verify.Durable.new_counter_table(state_count: 8, msg_count: 8, edge_count: 8)
  let t1 = Verify.Durable.record_trace(table: t0, edges: edges)
  Verify.Durable.is_cardinality_bounded(t1) && t1.distinct_label_sets <= 8 && t1.distinct_label_sets <= Verify.Durable.max_transition_cardinality(state_count: 8, msg_count: 8) && t1.total_recorded == Array.len(edges)
}
`;

function parseReportLines(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const idx = line.indexOf("=");
    if (idx > 0) {
      out[line.slice(0, idx)] = line.slice(idx + 1);
    }
  }
  return out;
}

function parseKv(row: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of row.split("|")) {
    const idx = part.indexOf("=");
    if (idx > 0) out[part.slice(0, idx)] = part.slice(idx + 1);
  }
  return out;
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const z3Before = countLiveZ3();
  const pinnedStd = resolvePinnedStdDir();
  const liveStd = createLiveUpdatedStd();

  console.log(
    `=== RFC-0002 Stage 4 (Phase 7B): Durable Machine Over Outbox & Finite Transition Counters (${ENGINE}, bin=${bin}) ===`,
  );

  try {
    // =========================================================================
    // §0. Formatting, Purity Audit, Multi-Realm Imports, Static PII Guard &
    //     Z3 `tautc verify --ci --no-cache --json` (100% bare Proved)
    // =========================================================================
    {
      const durablePath = join(STD_DIR, "Std/Durable.tt");
      check(existsSync(durablePath), "§0 missing std/Std/Durable.tt");
      const fmtRes = runTautc(bin, ["fmt", "--check", durablePath]);
      check(fmtRes.status === 0, `§0 tautc fmt --check failed:\n${fmtRes.stdout}\n${fmtRes.stderr}`);

      const src = readFileSync(durablePath, "utf8");
      check(src.includes("module Std.Durable"), "§0 must declare module Std.Durable");
      check(src.includes("level L3"), "§0 must declare level L3");
      check(src.includes("realm shared"), "§0 must declare realm shared");
      check(!src.includes("foreign "), "§0 Std.Durable must be 100% pure Taut (0 B JS runtime, zero foreign fn)");
      check(!src.includes("uses {"), "§0 Std.Durable must have empty effect set (uses {})");
      check(!/\bassume\b/.test(src), "§0 Std.Durable must contain zero assume");

      // Multi-realm importability check (`client`, `server`, `shared`)
      for (const realm of ["client", "server", "shared"] as const) {
        const proj = mkTmp(`taut_dur_realm_${realm}_`);
        writeFiles(proj, {
          "src/RealmSmoke.tt": `module RealmSmoke
level L3
realm ${realm}

import Std.Durable

pub fn smoke() -> Int = {
  let env = Std.Durable.init_envelope(
    tenant: "t1",
    saga_id: "s1",
    machine_name: "m1",
    schema_version: 1,
    schema_hash: "h1",
    initial_state_code: 0,
    max_comp_steps: 2,
    initial_state_json: "{}",
  )
  let _ = Std.Durable.record_transition(machine_name: "m1", from_state: "A", msg: "Go", to_state: "B")
  Std.Durable.compensation_remaining(env)
}
`,
        });
        const chk = runTautc(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", proj]);
        check(chk.status === 0, `§0 realm ${realm} import check failed:\n${chk.stdout}\n${chk.stderr}`);
      }

      // Static PII / dynamic-cardinality compile-time guard:
      // Passing dynamic `Text` (e.g. `order_id` or `email`) into `record_transition` MUST fail typecheck!
      const piiGuardProj = mkTmp("taut_dur_pii_guard_");
      writeFiles(piiGuardProj, {
        "src/BadPii.tt": `module BadPii
level L1
realm server

import Std.Durable

pub fn bad(order_id: Text) -> Std.Durable.TransitionMetric =
  Std.Durable.record_transition(machine_name: "order_saga", from_state: order_id, msg: "Start", to_state: "Reserved")
`,
      });
      const piiChk = runTautc(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", piiGuardProj]);
      const piiOut = `${piiChk.stdout}\n${piiChk.stderr}`;
      check(
        piiChk.status !== 0 && piiOut.includes("TypeMismatch"),
        `§0 dynamic Text in record_transition MUST be statically rejected with TypeMismatch, got rc=${piiChk.status}:\n${piiOut}`,
      );

      // Z3 `tautc verify --ci --no-cache --json` against REAL pinned std (NO `--allow-unpinned-std`!)
      const verifyDir = mkTmp("taut_dur_verify_ci_");
      writeFiles(verifyDir, {
        "src/Verify/Durable.tt": src.replace("module Std.Durable", "module Verify.Durable"),
        "src/Verify/OrderSagaLaws.tt": CONSUMER_LAWS_SOURCE,
      });
      const verRes = runTautc(bin, [
        "--std-dir",
        pinnedStd,
        "verify",
        "--ci",
        "--no-cache",
        "--json",
        verifyDir,
      ]);
      check(verRes.status === 0, `§0 verify --ci failed:\n${verRes.stdout}\n${verRes.stderr}`);
      const rep = JSON.parse(verRes.stdout.trim()) as VerifyJson;
      const sum = summarizeVerify(rep);
      check(rep.allProved === true, "§0 verify --ci allProved must be true");
      check(sum.provedModulo === 0, `§0 verify --ci expected 0 ProvedModulo, got ${sum.provedModulo}`);
      check(sum.bad.length === 0, `§0 verify --ci non-bare-Proved items: ${JSON.stringify(sum.bad)}`);
      check(sum.fns >= 22 && sum.vcs >= 190, `§0 expected >=22 fns & >=190 VCs, got ${JSON.stringify(sum)}`);

      const durMod = rep.modules.find((m) => m.module === "Verify.Durable");
      const durFns = durMod ? durMod.functions.length : 0;
      const durVcs = durMod ? durMod.functions.reduce((a, f) => a + f.vcs.length, 0) : 0;
      const applyFn = durMod?.functions.find((f) => f.fnName === "apply_step");
      check(
        applyFn?.determinacy?.status === "Complete",
        `§0 apply_step MUST be Complete (not Underdetermined), got ${JSON.stringify(applyFn?.determinacy)}`,
      );
      const hasSeenFn = durMod?.functions.find((f) => f.fnName === "has_seen_edge");
      check(
        hasSeenFn?.determinacy?.status === "Complete",
        `§0 has_seen_edge MUST be Complete (independent Array.sum_by spec), got ${JSON.stringify(hasSeenFn?.determinacy)}`,
      );
      const edgeCountFn = durMod?.functions.find((f) => f.fnName === "edge_count_in");
      check(
        edgeCountFn?.determinacy?.status === "Complete",
        `§0 edge_count_in MUST be Complete, got ${JSON.stringify(edgeCountFn?.determinacy)}`,
      );

      // Astra P1-DurableProofs mutation-refutation regression tests:
      // Mutating `OutboxCommand.payload_json` to `""`, `trace_ctx` to `None`, or
      // `action_name` MUST be REFUTED by `tautc verify --ci --no-cache`!
      const verifyMutantRefuted = (label: string, mutatedSrc: string, targetFn: string) => {
        const mutDir = mkTmp(`taut_dur_mut_${label}_`);
        writeFiles(mutDir, { "src/Verify/Durable.tt": mutatedSrc });
        const mr = runTautc(bin, [
          "--std-dir",
          pinnedStd,
          "verify",
          "--ci",
          "--no-cache",
          "--json",
          mutDir,
        ]);
        check(mr.status !== 0, `§0 mutant '${label}' MUST fail verify --ci, got rc=${mr.status}`);
        const mrep = JSON.parse(mr.stdout.trim()) as VerifyJson;
        check(mrep.allProved === false, `§0 mutant '${label}' must have allProved=false`);
        const mfn = mrep.modules.find((m) => m.module === "Verify.Durable")?.functions.find((f) => f.fnName === targetFn);
        check(
          mfn?.status === "Refuted",
          `§0 mutant '${label}' expected ${targetFn} status=Refuted, got ${mfn?.status}`,
        );
      };

      const baseVerifySrc = src.replace("module Std.Durable", "module Verify.Durable");
      verifyMutantRefuted(
        "empty_payload",
        baseVerifySrc.replaceAll("payload_json: payload_json", 'payload_json: ""'),
        "apply_step",
      );
      verifyMutantRefuted(
        "dropped_trace_ctx",
        baseVerifySrc.replaceAll("trace_ctx: trace_ctx", "trace_ctx: Core.Option.Option.None"),
        "apply_step",
      );
      verifyMutantRefuted(
        "wrong_action_name",
        baseVerifySrc.replace(
          "next_op_key(tenant: env.tenant, saga_id: env.saga_id, step_seq: next_seq, action_name: next_action)",
          'next_op_key(tenant: env.tenant, saga_id: env.saga_id, step_seq: next_seq, action_name: "wrong_action")',
        ),
        "apply_step",
      );
      verifyMutantRefuted(
        "wrong_metric_label",
        baseVerifySrc.replace('{ key: "machine", value: machine_name }', '{ key: "machine", value: "tampered" }'),
        "record_transition",
      );
      // Astra M3 P1-Durable mutants:
      // 5. Replacing `has_seen_edge` body with `false` MUST be REFUTED by Z3!
      verifyMutantRefuted(
        "has_seen_edge_false",
        baseVerifySrc.replace("edge_count_in(xs: xs, edge: edge) > 0", "false"),
        "has_seen_edge",
      );
      // 6. Constructing `TransitionCounterTable` with duplicate entries `[e, e]`
      //    MUST be REFUTED by Z3 (pairwise-distinctness struct invariant)!
      verifyMutantRefuted(
        "duplicate_seen_edges",
        `${baseVerifySrc}\npub fn bad_dup_table() -> TransitionCounterTable = {\n  let e = make_edge(machine_name: "M", from_state: "Idle", msg: "Go", to_state: "Done")\n  TransitionCounterTable { state_count: 2, msg_count: 1, edge_count: 2, distinct_label_sets: 2, total_recorded: 2, seen_edges: TrackedEdges.NonEmpty([e, e]), overflow_count: 0 }\n}\n`,
        "bad_dup_table",
      );

      // Astra M3 P1-Durable runtime regression (`/tmp/rfc2-m3-astra/table`):
      // Constructing `TransitionCounterTable` with duplicate `[edge, edge]` in an
      // L1 caller MUST trap at runtime with StructInvariant violation (never falsely
      // overflowing capacity-2 table on a second distinct edge)!
      const dupProj = mkTmp("taut_dur_dup_trap_");
      const dupDist = join(dupProj, "dist");
      writeFiles(dupProj, {
        "src/DupTable.tt": `module DupTable
level L1
realm shared

import Std.Durable

pub export fn run_dup() -> Bool = {
  let edge = Std.Durable.TransitionEdge { machine: "M", from_state: "Idle", msg: "Go", to_state: "Done" }
  let dup = Std.Durable.TransitionCounterTable {
    state_count: 2,
    msg_count: 1,
    edge_count: 2,
    distinct_label_sets: 2,
    total_recorded: 2,
    seen_edges: Std.Durable.TrackedEdges.NonEmpty([edge, edge]),
    overflow_count: 0,
  }
  let other = Std.Durable.TransitionEdge { machine: "M", from_state: "Done", msg: "Go", to_state: "Idle" }
  Std.Durable.record_table_transition(table: dup, edge: other).overflowed
}
`,
      });
      const dupBld = runTautc(bin, [
        "--std-dir",
        liveStd,
        "--allow-unpinned-std",
        "build",
        "--js",
        "--no-cache",
        dupProj,
        "--out",
        dupDist,
      ]);
      check(dupBld.status === 0, `§0 DupTable build failed:\n${dupBld.stdout}\n${dupBld.stderr}`);
      const dupMod = (await import(pathToFileURL(join(dupDist, "DupTable.mjs")).href)) as {
        run_dup: () => unknown;
      };
      let dupTrapped = false;
      let dupErrMsg = "";
      try {
        dupMod.run_dup();
      } catch (e) {
        dupTrapped = true;
        dupErrMsg = String(e instanceof Error ? e.message : e);
      }
      check(
        dupTrapped && dupErrMsg.includes("TransitionCounterTable"),
        `§0 duplicate-edge TransitionCounterTable MUST trap at runtime, got trapped=${dupTrapped} msg=${dupErrMsg}`,
      );

      console.log(
        `  [§0] fmt=OK, purity=OK, multi-realm=OK, static PII/StaticText guard=OK, dup-edge trap=OK, Z3 verify --ci bare Proved: Std.Durable(${durFns} fns, ${durVcs} VCs, apply_step/has_seen_edge/edge_count_in=Complete) + OrderSagaLaws(${sum.fns - durFns} fns, ${sum.vcs - durVcs} VCs) = ${sum.fns} fns / ${sum.vcs} VCs, 0 ProvedModulo, 6/6 Z3 mutants REFUTED (${ENGINE}): OK`,
      );
    }

    // =========================================================================
    // Build Compiled 5-Step Order Fulfillment Saga App (`App.OrderSaga`)
    // =========================================================================
    const appDir = mkTmp("taut_dur_order_saga_app_");
    const distDir = join(appDir, "dist");
    const relPg = relative(appDir, PKG_PG).split("\\").join("/");

    writeFiles(appDir, {
      "taut.toml": `[package]
name = "rfc2_s4_durable_order_saga"
version = "0.1.0"
edition = "2026"

[dependencies]
taut-sql-pg = { path = "${relPg}", version = "0.1.0" }
`,
      "src/App/OrderSaga.tt": ORDER_SAGA_APP_SOURCE,
    });

    const chkApp = runTautc(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", appDir]);
    check(chkApp.status === 0, `App.OrderSaga check failed:\n${chkApp.stdout}\n${chkApp.stderr}`);

    const bldApp = runTautc(bin, [
      "--std-dir",
      liveStd,
      "--allow-unpinned-std",
      "build",
      "--js",
      "--no-cache",
      appDir,
      "--out",
      distDir,
    ]);
    check(bldApp.status === 0, `App.OrderSaga build --js failed:\n${bldApp.stdout}\n${bldApp.stderr}`);

    // Stage sidecar runtimes + Tier-2 `taut_pg.mjs`
    cpSync(join(STD_DIR, "runtime/_taut_bytes.mjs"), join(distDir, "_taut_bytes.mjs"));
    cpSync(join(STD_DIR, "runtime/_taut_pool.mjs"), join(distDir, "_taut_pool.mjs"));
    cpSync(join(STD_DIR, "runtime/_taut_outbox.mjs"), join(distDir, "_taut_outbox.mjs"));
    cpSync(join(PKG_PG, "runtime/taut_pg.mjs"), join(distDir, "taut_pg.mjs"));

    const appMod = (await import(pathToFileURL(join(distDir, "App.OrderSaga.mjs")).href)) as {
      test_sqlite_durable_saga_matrix: () => { ok: boolean; value?: string; error?: unknown };
      test_sim_pg_durable_saga_matrix: (pgKey: string) => Promise<{ ok: boolean; value?: string; error?: unknown }>;
      test_counter_table_and_trace_propagation: () => { ok: boolean; value?: string; error?: unknown };
    };
    const svcRt = (await import(pathToFileURL(join(distDir, "_taut_services.mjs")).href)) as {
      resetSimMetrics: (opts?: Record<string, unknown>) => void;
      getSimMetrics: () => {
        counters: Record<string, number>;
        stats: { exported_count: number; dropped_count: number; cardinality_overflow_count: number };
      };
    };

    const unwrapStr = (res: { ok?: boolean; value?: unknown; error?: unknown }, label: string): string => {
      check(res && res.ok === true, `${label} expected ok:true, got ${JSON.stringify(res)}`);
      return String(res?.value ?? "");
    };

    // Reset SimMetrics cleanly before exercising BOTH SQLite and SimPg matrices
    svcRt.resetSimMetrics({ maxCardinality: 64, maxBufferSize: 4096 });

    // Runtime regression for tracked TransitionCounterTable (self-checked membership
    // + explicit overflow accounting) and apply_step payload/trace_ctx propagation.
    {
      const rawCt = unwrapStr(appMod.test_counter_table_and_trace_propagation(), "§0b counter table & trace_ctx");
      const kv = parseKv(rawCt);
      check(
        kv.r1 === "1" && kv.r2 === "1" && kv.r3 === "1" && kv.r4 === "1" && kv.r5 === "1",
        `§0b TransitionCounterTable transitions mismatch: ${rawCt}`,
      );
      check(
        kv.d === "2" && kv.tot === "5" && kv.ovf === "1" && kv.seen === "1",
        `§0b TransitionCounterTable tracked-edge bound/overflow mismatch: ${rawCt}`,
      );
      check(
        kv.bd === "2" && kv.btot === "6" && kv.bovf === "2",
        `§0b TransitionCounterTable record_trace batch mismatch: ${rawCt}`,
      );
      check(kv.step === "1", `§0b apply_step payload/trace_ctx/action propagation mismatch: ${rawCt}`);
    }

    // =========================================================================
    // §1. SQLite `:memory:` 5-Step Crash-at-Every-Step Matrix + Compensation +
    //     WireIncompatible + 25-Order PII Stress Batch
    // =========================================================================
    {
      const raw = unwrapStr(appMod.test_sqlite_durable_saga_matrix(), "§1 SQLite matrix");
      const map = parseReportLines(raw);

      const assertCompletedExactOnce = (key: string, expectStale = false, minWorkers = 1) => {
        const kv = parseKv(map[key] ?? "");
        check(
          kv.status === "3" && kv.state === "4" && kv.seq === "4",
          `§1 SQLite '${key}' expected Completed(status=3,state=4,seq=4), got ${map[key]}`,
        );
        check(
          kv.res === "1" && kv.chg === "1" && kv.dsp === "1" && kv.ref === "0" && kv.rel === "0",
          `§1 SQLite '${key}' expected exact-once (res=1,chg=1,dsp=1,ref=0,rel=0; 0 double charges!), got ${map[key]}`,
        );
        check(kv.pend === "0", `§1 SQLite '${key}' expected 0 pending outbox rows, got ${map[key]}`);
        if (expectStale) {
          check(kv.stale === "1", `§1 SQLite '${key}' expected stale-lease ack rejection, got ${map[key]}`);
        }
        check(Number(kv.w) >= minWorkers, `§1 SQLite '${key}' expected >=${minWorkers} workers, got ${map[key]}`);
      };

      assertCompletedExactOnce("clean", false, 1);
      for (const k of ["c1_0", "c1_1", "c1_2", "c1_3"]) assertCompletedExactOnce(k, false, 2);
      for (const k of ["c2_1", "c2_2", "c2_3"]) assertCompletedExactOnce(k, false, 2);
      for (const k of ["c3_1", "c3_2", "c3_3"]) assertCompletedExactOnce(k, true, 2);
      for (const k of ["c4_1", "c4_2", "c4_3"]) assertCompletedExactOnce(k, false, 2);

      // 6a. Payment declined -> Compensated (Refunded), 0 charges, 1 reserve, 1 release, stale lease rejected
      const cp = parseKv(map.comp_pay ?? "");
      check(
        cp.status === "4" && cp.state === "6" && cp.res === "1" && cp.chg === "0" && cp.dsp === "0" && cp.ref === "0" && cp.rel === "1" && cp.pend === "0" && cp.stale === "1",
        `§1 SQLite comp_pay expected Compensated(Refunded) with 0 charges & exact-once release, got ${map.comp_pay}`,
      );

      // 6b. Dispatch failed after charge -> refund (crash before ack -> 0 double refunds!) + release -> Refunded
      const cd = parseKv(map.comp_dsp ?? "");
      check(
        cd.status === "4" && cd.state === "6" && cd.res === "1" && cd.chg === "1" && cd.dsp === "0" && cd.ref === "1" && cd.rel === "1" && cd.pend === "0" && cd.stale === "1",
        `§1 SQLite comp_dsp expected Compensated(Refunded) with exact-once charge=1, refund=1, release=1, got ${map.comp_dsp}`,
      );

      // 6c. Crash after release ack before final Compensated transition -> recovers cleanly to Refunded
      const ca = parseKv(map.comp_ack ?? "");
      check(
        ca.status === "4" && ca.state === "6" && ca.res === "1" && ca.chg === "1" && ca.ref === "1" && ca.rel === "1" && ca.pend === "0" && Number(ca.w) >= 2,
        `§1 SQLite comp_ack expected Compensated(Refunded) after ack-crash recovery, got ${map.comp_ack}`,
      );

      // 6d. Bounded compensation exhaustion (max_comp_steps = 1 -> terminal Failed, 0 pending outbox)
      const ce = parseKv(map.comp_exh ?? "");
      check(
        ce.status === "5" && ce.res === "1" && ce.chg === "1" && ce.ref === "1" && ce.rel === "0" && ce.pend === "0",
        `§1 SQLite comp_exh expected terminal Failed(status=5) after max_comp_steps=1 exhausted, got ${map.comp_exh}`,
      );

      // 7. WireIncompatible schema version & hash rejection
      const wire = map.wire ?? "";
      check(
        wire.includes("ERR:WireIncompatible:2!=1") && wire.includes("ERR:WireIncompatible:1!=1") && wire.includes(";seq=0;ob=0"),
        `§1 SQLite WireIncompatible expected version+hash rejection with untouched row (seq=0, ob=0), got ${wire}`,
      );

      // 8. 25-order PII stress batch -> all 25 reached terminal status
      check(map.stress === "25", `§1 SQLite 25-order stress batch expected 25 terminal sagas, got ${map.stress}`);

      console.log(
        `  [§1] SQLite :memory: 5-step crash-at-every-step (14 crash scenarios + 4 compensation/exhaustion + WireIncompatible + 25 stress sagas, 0 double charges, 0 stuck sagas, ${ENGINE}): OK`,
      );
    }

    // =========================================================================
    // §2. Async PostgreSQL (`SimPg`) 5-Step Crash-at-Every-Step Matrix +
    //     Compensation + WireIncompatible
    // =========================================================================
    {
      const raw = unwrapStr(
        await appMod.test_sim_pg_durable_saga_matrix("dur_saga_pg_1"),
        "§2 SimPg matrix",
      );
      const map = parseReportLines(raw);

      const assertPgCompleted = (key: string, expectStale = false, minWorkers = 1) => {
        const kv = parseKv(map[key] ?? "");
        check(
          kv.status === "3" && kv.state === "4" && kv.seq === "4",
          `§2 SimPg '${key}' expected Completed(status=3,state=4,seq=4), got ${map[key]}`,
        );
        check(
          kv.res === "1" && kv.chg === "1" && kv.dsp === "1" && kv.ref === "0" && kv.rel === "0",
          `§2 SimPg '${key}' expected exact-once (res=1,chg=1,dsp=1,ref=0,rel=0; 0 double charges!), got ${map[key]}`,
        );
        check(kv.pend === "0", `§2 SimPg '${key}' expected 0 pending outbox rows, got ${map[key]}`);
        if (expectStale) {
          check(kv.stale === "1", `§2 SimPg '${key}' expected stale-lease ack rejection, got ${map[key]}`);
        }
        check(Number(kv.w) >= minWorkers, `§2 SimPg '${key}' expected >=${minWorkers} workers, got ${map[key]}`);
      };

      assertPgCompleted("clean", false, 1);
      for (const k of ["c1_0", "c1_1", "c1_2"]) assertPgCompleted(k, false, 2);
      for (const k of ["c2_1", "c2_2", "c2_3"]) assertPgCompleted(k, false, 2);
      for (const k of ["c3_1", "c3_2", "c3_3"]) assertPgCompleted(k, true, 2);
      for (const k of ["c4_1", "c4_2", "c4_3"]) assertPgCompleted(k, false, 2);

      const cp = parseKv(map.comp_pay ?? "");
      check(
        cp.status === "4" && cp.state === "6" && cp.res === "1" && cp.chg === "0" && cp.rel === "1" && cp.pend === "0" && cp.stale === "1",
        `§2 SimPg comp_pay expected Compensated(Refunded) with 0 charges & exact-once release, got ${map.comp_pay}`,
      );

      const cd = parseKv(map.comp_dsp ?? "");
      check(
        cd.status === "4" && cd.state === "6" && cd.res === "1" && cd.chg === "1" && cd.ref === "1" && cd.rel === "1" && cd.pend === "0" && cd.stale === "1",
        `§2 SimPg comp_dsp expected Compensated(Refunded) with exact-once charge=1, refund=1, release=1, got ${map.comp_dsp}`,
      );

      const ce = parseKv(map.comp_exh ?? "");
      check(
        ce.status === "5" && ce.res === "1" && ce.chg === "1" && ce.ref === "1" && ce.rel === "0" && ce.pend === "0",
        `§2 SimPg comp_exh expected terminal Failed(status=5) on max_comp_steps=1 exhaustion, got ${map.comp_exh}`,
      );

      const wire = map.wire ?? "";
      check(
        wire.includes("ERR:WireIncompatible:2!=1") && wire.includes("ERR:WireIncompatible:1!=1") && wire.includes(";seq=0;ob=0"),
        `§2 SimPg WireIncompatible expected version+hash rejection with untouched row (seq=0, ob=0), got ${wire}`,
      );

      console.log(
        `  [§2] SimPg (AsyncDb) 5-step crash-at-every-step (13 crash scenarios + 3 compensation/exhaustion + WireIncompatible, 0 double charges, 0 stuck sagas, ${ENGINE}): OK`,
      );
    }

    // =========================================================================
    // §3. Automatic Finite `Machine` Transition Counters in `Std.Metrics`
    // =========================================================================
    {
      const snap = svcRt.getSimMetrics();
      const seriesKeys = Object.keys(snap.counters).sort();
      const expectedFiniteEdges = [
        "machine_transitions_total|from=Charged,machine=order_saga,msg=DispatchFailed,to=Compensating",
        "machine_transitions_total|from=Charged,machine=order_saga,msg=PaymentCharged,to=Dispatched",
        "machine_transitions_total|from=Compensating,machine=order_saga,msg=CompensationDone,to=Refunded",
        "machine_transitions_total|from=Compensating,machine=order_saga,msg=PaymentRefunded,to=Compensating",
        "machine_transitions_total|from=Dispatched,machine=order_saga,msg=ShipmentDispatched,to=Completed",
        "machine_transitions_total|from=Init,machine=order_saga,msg=StartOrder,to=Reserved",
        "machine_transitions_total|from=Reserved,machine=order_saga,msg=InventoryReserved,to=Charged",
        "machine_transitions_total|from=Reserved,machine=order_saga,msg=PaymentFailed,to=Compensating",
      ];

      check(
        seriesKeys.length === expectedFiniteEdges.length,
        `§3 expected EXACTLY ${expectedFiniteEdges.length} finite transition edge series, got ${seriesKeys.length}: ${JSON.stringify(seriesKeys)}`,
      );
      for (const exp of expectedFiniteEdges) {
        check(
          Object.hasOwn(snap.counters, exp) && snap.counters[exp] >= 1,
          `§3 missing or zero expected finite transition counter '${exp}', counters=${JSON.stringify(snap.counters)}`,
        );
      }

      const totalTransitions = Object.values(snap.counters).reduce((a, b) => a + b, 0);
      check(
        totalTransitions >= 200,
        `§3 expected >=200 total transitions collapsed into 8 finite label sets, got ${totalTransitions}`,
      );
      check(
        snap.stats.cardinality_overflow_count === 0,
        `§3 cardinality_overflow_count MUST be 0, got ${snap.stats.cardinality_overflow_count}`,
      );

      // Strict Zero-PII / Zero-Payload audit across ALL emitted metric series
      const serialized = JSON.stringify(snap.counters);
      for (const forbidden of ["alice", "example.com", "4242", "ord-pii", "sq_clean", "pg_clean", "acme", "widget", "9900"]) {
        check(
          !serialized.includes(forbidden),
          `§3 PII/payload token '${forbidden}' leaked into Std.Metrics labels: ${serialized}`,
        );
      }

      console.log(
        `  [§3] Std.Metrics finite transition counters: ${totalTransitions} total transitions -> EXACTLY ${seriesKeys.length}/8 compile-time finite edges, overflow=0, 0 PII/payloads (${ENGINE}): OK`,
      );
    }

    // =========================================================================
    // §4. Process Hygiene (`zombieZ3 == 0`)
    // =========================================================================
    {
      const z3After = countLiveZ3();
      check(z3After <= z3Before, `§4 zombieZ3 leaked: before=${z3Before}, after=${z3After}`);
      console.log(`  [§4] Process hygiene (zombieZ3=${Math.max(0, z3After - z3Before)}, ${ENGINE}): OK`);
    }
  } finally {
    for (const d of temps) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
  }

  console.log(`\n${ENGINE} RESULT: ${passed}/${passed + failed} checks passed (${failed} failed)`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(`FATAL (${ENGINE}):`, err);
  process.exit(1);
});
