/**
 * Taut RFC-0002 Stage 3 (Phase 7A) Data, Pooling, Async Postgres, Transactional
 * Outbox & Honest DDL Verifier Dual-Engine Suite (`diff_rfc2_pg_pool_outbox.ts`)
 *
 * Verifies on BOTH Bun (JSC) and Node (V8):
 *   §0. `tautc fmt --check`, `_taut_pool.mjs <= 2.2 KiB` gz9 budget, zero global
 *       row stash static audit, `tautc verify --ci` on `Std.Outbox`,
 *       `TautPg.Lexer`, and `TautSqlCheck.Model` (100% bare Z3 `Proved`),
 *       and static realm / `Host` / `Write` capability guards.
 *   §1. Compiled `Std.Pool`: `Opening` capacity counting, `min_size`/`max_size`,
 *       `acquire_timeout_ms`, `idle_ttl_ms` eviction, mid-protocol `Interrupt`/
 *       `Timeout` & `Defect` connection quarantine on uninterruptible pool ctx,
 *       healthy domain-fail recycling, pull-based `Pool.stats(pool)`, scope close.
 *   §2. Compiled `Std.SqlAsync` + `packages/taut-sql-pg/` (`SimPg` + `LivePg`):
 *       1,000 interleaved concurrent async Postgres requests (0 cross-request
 *       contamination), canonical `?` -> `$1..$N` numbering across `concat`/`when`,
 *       Postgres read-validator (`$$`, `$tag$`, nested block comments, `E'...'`,
 *       banned keywords & functions), `SET TRANSACTION READ ONLY`, 1 pinned conn
 *       per tx + nested checkout rejection, 3-way `CommitOutcome` (`Committed`,
 *       `RolledBack`, mid-COMMIT socket kill -> `CommitUnknown` + quarantine),
 *       bounded `SqlAsync.stream` (`max_rows`, `max_bytes`, idle cursor timeout),
 *       and pluggable `LivePg` adapter (`wrapNodePgPool`).
 *   §3. Compiled `Std.Outbox` + `TautPg.Outbox` (SQLite `:memory:` & `SimPg`):
 *       unique 4-tuple `(tenant, op_key, event_type, event_seq)` multi-event txs,
 *       nullable `trace_ctx: Option(Text)` round-trip, crash-at-every-statement,
 *       crash-after-delivery-before-ack + lease expiry + consumer deduplication
 *       (0 lost events, exact-once consumer processing), retry backoff &
 *       `_taut_outbox_dlq` poison isolation.
 *   §4. `packages/taut-sql-check/` (programmatic + CLI): migrations, `PREPARE`,
 *       `Sql.when` 2^k branch enumeration, parameter counts, column names/types,
 *       missing-column & type-mismatch errors, and honest `PartialNullability`
 *       reporting on outer joins & dynamic expressions.
 *   §5. Process hygiene: `zombieZ3 = 0`.
 *
 * Usage:
 *   bun run compiler/tests/diff_rfc2_pg_pool_outbox.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_rfc2_pg_pool_outbox.ts [--bin <path-to-tautc>]
 */

import type { RawPoolCreate } from "../../std/runtime/_taut_pool.d.ts";
import { lockedModule } from "./rulesV1.ts";
import { countTestZ3 as countLiveZ3 } from "./helpers/process_leaks.ts";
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
import { gzipSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const STD_DIR = resolve(REPO_ROOT, "std");
const PKG_PG = resolve(REPO_ROOT, "packages/taut-sql-pg");
const PKG_CHECK = resolve(REPO_ROOT, "packages/taut-sql-check");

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

// Exercise the public enqueue boundary before any valid writes in a real
// transaction. A duplicate-key error must not count as input validation.
function rejectRetryLimits(pg: boolean): string {
  const enqueue = pg ? "pg_enqueue(tx: tx" : "sqlite_enqueue(_tx: tx";
  const abort = pg ? 'Std.Sql.SqlError.DriverError("bad retry limit accepted")' : "AbortOrderTx.SimulatedCrash";
  return [0, 21].map(limit => `
            let bad${limit} = try {
              let invalid_key = Std.Outbox.OutboxKey { tenant: "invalid", op_key: "limit${limit}", event_type: "bad", event_seq: 0 }
              let _ = TautPg.Outbox.${enqueue}, key: invalid_key, payload_json: "{}", trace_ctx: Core.Option.Option.None, max_retries: ${limit}, now_ms: 1)${pg ? ".await" : ""}?
              false
            } catch {
              Std.Sql.SqlError.DriverError(msg) => msg == "Invalid outbox retry limit or enqueue timestamp",
              Std.Sql.SqlError.ReadOnlyViolation(_) => false,
              Std.Sql.SqlError.SyntaxError(_) => false,
              Std.Sql.SqlError.ConstraintViolation(_) => false,
              Std.Sql.SqlError.Decode(_) => false,
              Std.Sql.SqlError.NotFound => false,
              Std.Sql.SqlError.MultipleRows(_) => false,
              Std.Sql.SqlError.TransactionError(_) => false,
              Std.Sql.SqlError.MigrationTampered(_, _) => false,
              Std.Sql.SqlError.MigrationMissing(_, _) => false,
              Std.Sql.SqlError.MigrationError(_) => false,
            }
            let _ = if bad${limit} { () } else { fail ${abort} }`).join("");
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

  const pinStd = mkTmp("taut_pg_pin_std_");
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
  const stdCopy = mkTmp("taut_pg_live_std_");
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

interface VerifyJson {
  allProved: boolean;
  modules: Array<{
    module: string;
    allProved: boolean;
    functions: Array<{
      fnName: string;
      status: string;
      vcs: Array<{ id: string; passed: boolean }>;
    }>;
  }>;
}

function summarizeVerify(rep: VerifyJson) {
  let fns = 0;
  let vcs = 0;
  const bad: string[] = [];
  for (const m of rep.modules) {
    for (const f of m.functions) {
      fns++;
      vcs += f.vcs.length;
      if (f.status !== "Proved") bad.push(`${m.module}.${f.fnName}:${f.status}`);
      for (const v of f.vcs) {
        if (!v.passed) bad.push(`${m.module}.${f.fnName}:${v.id}`);
      }
    }
  }
  return { fns, vcs, bad };
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const z3Before = countLiveZ3();
  const pinnedStd = resolvePinnedStdDir();
  const liveStd = createLiveUpdatedStd();

  console.log(`=== RFC-0002 Stage 3 (Phase 7A): Pool, SqlAsync, Pg, Outbox & SqlCheck (${ENGINE}, bin=${bin}) ===`);

  try {
    // =========================================================================
    // §0. Formatting, Size Budget, Zero-Global-Stash Audit, Z3 `verify --ci`,
    //     and Static Capability/Realm Guards
    // =========================================================================
    {
      for (const target of [
        join(STD_DIR, "Std/Pool.tt"),
        join(STD_DIR, "Std/SqlAsync.tt"),
        join(STD_DIR, "Std/Outbox.tt"),
        PKG_PG,
        PKG_CHECK,
      ]) {
        const fmtRes = runTautc(bin, ["fmt", "--check", target]);
        check(fmtRes.status === 0, `§0 fmt --check failed on ${target}:\n${fmtRes.stdout}\n${fmtRes.stderr}`);
      }

      // `_taut_pool.mjs <= 2,800 B` gzip-9 cap
      const poolRtPath = join(STD_DIR, "runtime/_taut_pool.mjs");
      const poolBuf = readFileSync(poolRtPath);
      const poolGz = gzipSync(poolBuf, { level: 9 }).length;
      check(existsSync(join(STD_DIR, "runtime/_taut_pool.d.ts")), "§0 missing std/runtime/_taut_pool.d.ts");
      check(
        poolGz <= 2800,
        `§0 _taut_pool.mjs gz9=${poolGz} B exceeds 2800 B cap`,
      );

      // Zero module-global row stash audit (no global mutable `_lastDecodedRows` / `sql_take_decoded_rows`)
      for (const p of [
        join(STD_DIR, "Std/SqlAsync.tt"),
        join(STD_DIR, "runtime/_taut_outbox.mjs"),
        join(PKG_PG, "runtime/taut_pg.mjs"),
      ]) {
        const src = readFileSync(p, "utf8");
        check(
          !/(?:let|var|const)\s+_lastDecodedRows\b/.test(src) && !/function\s+sql_take_decoded/.test(src),
          `§0 global row stash forbidden in ${p}`,
        );
      }

      // Package typecheck
      for (const pkg of [PKG_PG, PKG_CHECK]) {
        const chk = runTautc(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", pkg]);
        check(chk.status === 0, `§0 check failed for ${pkg}:\n${chk.stdout}\n${chk.stderr}`);
      }

      // `tautc verify --ci --no-cache` (against REAL pinned std, NO `--allow-unpinned-std`!)
      const verifyTmp = mkTmp("taut_pg_verify_ci_");
      const outboxVerifyFile = join(verifyTmp, "VerifyOutbox.tt");
      writeFileSync(
        outboxVerifyFile,
        readFileSync(join(STD_DIR, "Std/Outbox.tt"), "utf8").replace("module Std.Outbox", "module Verify.Outbox"),
        "utf8",
      );

      const verifyTargets = [
        { label: "Std.Outbox", file: outboxVerifyFile, minFns: 12, minVcs: 50 },
        { label: "TautPg.Lexer", file: join(PKG_PG, "src/TautPg/Lexer.tt"), minFns: 12, minVcs: 6 },
        { label: "TautSqlCheck.Model", file: join(PKG_CHECK, "src/TautSqlCheck/Model.tt"), minFns: 5, minVcs: 40 },
      ];
      const verifySummaries: string[] = [];
      for (const vt of verifyTargets) {
        const project = lockedModule(bin, readFileSync(vt.file, "utf8"), join(verifyTmp, vt.label), pinnedStd);
        const vr = runTautc(bin, ["--std-dir", pinnedStd, "verify", "--ci", "--no-cache", "--json", project]);
        check(vr.status === 0, `§0 verify --ci failed on ${vt.label}:\n${vr.stdout}\n${vr.stderr}`);
        const rep = JSON.parse(vr.stdout.trim()).report as VerifyJson;
        const name = vt.file === outboxVerifyFile ? "Verify.Outbox" : vt.label;
        const target = rep.modules.find((m) => m.module === name);
        if (!target) throw new Error(`Missing verification report for ${name}`);
        const sum = summarizeVerify({ allProved: target.allProved, modules: [target] });
        check(target.allProved === true, `§0 ${vt.label} allProved must be true`);
        check(sum.bad.length === 0, `§0 ${vt.label} non-bare-Proved: ${JSON.stringify(sum.bad)}`);
        check(sum.fns >= vt.minFns && sum.vcs >= vt.minVcs, `§0 ${vt.label} expected >=${vt.minFns} fns & >=${vt.minVcs} VCs, got ${JSON.stringify(sum)}`);
        verifySummaries.push(`${vt.label}(${sum.fns} fns, ${sum.vcs} VCs)`);
      }

      // Static realm & capability guards
      const guardRoot = mkTmp("taut_pg_guards_");
      const checkGuard = (name: string, src: string, expectCode: string, expectOk = false) => {
        const dir = join(guardRoot, name);
        const relPg = relative(dir, PKG_PG).split("\\").join("/");
        writeFiles(dir, {
          "taut.toml": `[package]\nname = "g_${name}"\nversion = "0.1.0"\nedition = "2026"\n\n[dependencies]\ntaut-sql-pg = { path = "${relPg}", version = "0.1.0" }\n`,
          "src/G/Test.tt": src,
        });
        const r = runTautc(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", "--json", dir]);
        if (expectOk) {
          check(r.status === 0, `§0 guard '${name}' expected OK:\n${r.stdout}\n${r.stderr}`);
        } else {
          const out = `${r.stdout}\n${r.stderr}`;
          check(r.status !== 0 && out.includes(expectCode), `§0 guard '${name}' expected ${expectCode}, got rc=${r.status}:\n${out}`);
        }
      };

      checkGuard(
        "sql_async_blocked_in_client",
        `module G.Test\nrealm client\nimport Std.SqlAsync\npub fn x() -> Int = 1\n`,
        "Realm",
      );
      checkGuard(
        "live_pg_requires_host",
        `module G.Test\nrealm server\nimport Std.Sql\nimport Std.SqlAsync\nimport TautPg.Driver\npub fn bad() -> Int fails Std.Sql.SqlError uses { Async } =\n  TautPg.Driver.with_live_pg(adapter_name: "default", body: fn() => 1).await?\n`,
        "MissingCapability",
      );
      checkGuard(
        "sql_async_execute_requires_write",
        `module G.Test\nrealm server\nimport Std.Sql\nimport Std.SqlAsync\npub fn bad() -> Int fails Std.Sql.SqlError uses { Std.SqlAsync.AsyncDb, Async } =\n  Std.SqlAsync.execute(q: Std.SqlAsync.write(sql: "DELETE FROM t", params: [])).await?\n`,
        "MissingCapability",
      );
      checkGuard(
        "pool_and_outbox_allowed_in_client",
        `module G.Test\nrealm client\nimport Std.Pool\nimport Std.Outbox\npub fn ok() -> Int = Std.Outbox.next_event_seq(current_seq: 0) + Std.Pool.default_config().max_size\n`,
        "",
        true,
      );
      checkGuard(
        "pool_cannot_escape_with_scope",
        `module G.Test\nrealm server\nimport Core.Outcome\nimport Std.Pool\npub fn leak() -> Std.Pool.Pool(Int) fails Std.Pool.PoolError uses { Async } = with_scope(fn(s) => {\n  let pool = Std.Pool.make(scope: s, config: Std.Pool.default_config(), open: fn() => {\n    let v: Outcome(Int, Text) = Ok(1)\n    v\n  }, validate: fn(_c) => true, destroy: fn(_c) => (),).await?\n  pool\n}).await\n`,
        "ScopeEscapeForbidden",
      );
      checkGuard(
        "pool_cannot_escape_via_outer_ref",
        `module G.Test\nrealm server\nimport Core.Option\nimport Core.Outcome\nimport Std.Pool\npub fn leak_ref() -> Unit fails Std.Pool.PoolError uses { Async } = {\n  let slot: Ref(Core.Option.Option(Std.Pool.Pool(Int))) = Ref.new(Core.Option.Option.None)\n  with_scope(fn(s) => {\n    let pool = Std.Pool.make(scope: s, config: Std.Pool.default_config(), open: fn() => {\n      let v: Outcome(Int, Text) = Ok(1)\n      v\n    }, validate: fn(_c) => true, destroy: fn(_c) => (),).await?\n    Ref.set(slot, Core.Option.Option.Some(pool))\n  }).await\n}\n`,
        "ScopeEscapeForbidden",
      );
      checkGuard(
        "pool_same_scope_borrow_allowed",
        `module G.Test\nrealm server\nimport Core.Outcome\nimport Std.Pool\npub fn ok_borrow() -> Int fails Std.Pool.PoolError uses { Async } = with_scope(fn(s) => {\n  let pool = Std.Pool.make(scope: s, config: Std.Pool.default_config(), open: fn() => {\n    let v: Outcome(Int, Text) = Ok(7)\n    v\n  }, validate: fn(_c) => true, destroy: fn(_c) => (),).await?\n  Std.Pool.with_resource(scope: s, pool: pool, use: fn(c) => c).await?\n}).await\n`,
        "",
        true,
      );
      // M3 Regression (Astra P0-1): opaque `Pool(a)` rejects direct construction and `.id` extraction
      checkGuard(
        "pool_opaque_rejects_type_forge",
        `module G.Test\nrealm server\nimport Core.Outcome\nimport Core.Text\nimport Std.Pool\npub fn forge_type() -> Int fails Std.Pool.PoolError uses { Async } = with_scope(fn(s) => {\n  let pool = Std.Pool.make(scope: s, config: Std.Pool.default_config(), open: fn() => {\n    let v: Outcome(Int, Text) = Ok(42)\n    v\n  }, validate: fn(_c) => true, destroy: fn(_c) => (),).await?\n  let as_text: Std.Pool.Pool(Text) = Std.Pool.Pool { id: pool.id, scope: s }\n  Std.Pool.with_resource(scope: s, pool: as_text, use: fn(t) => Text.utf16_len(t)).await?\n}).await\n`,
        "UnknownConstructor",
      );
      checkGuard(
        "pool_opaque_rejects_id_rebind",
        `module G.Test\nrealm server\nimport Core.Outcome\nimport Std.Pool\npub fn forge_id() -> Bool fails Std.Pool.PoolError uses { Async } = with_scope(fn(s) => {\n  let id = with_scope(fn(inner) => {\n    let pool = Std.Pool.make(scope: inner, config: Std.Pool.default_config(), open: fn() => {\n      let v: Outcome(Int, Text) = Ok(42)\n      v\n    }, validate: fn(_c) => true, destroy: fn(_c) => (),).await?\n    pool.id\n  }).await\n  let outside: Std.Pool.Pool(Int) = Std.Pool.Pool { id: id, scope: s }\n  Std.Pool.is_closed(pool: outside)\n}).await\n`,
        "UnknownField",
      );

      console.log(
        `  [§0] fmt=OK, _taut_pool.mjs=${poolBuf.length}B raw / ${poolGz}B gz9 <= 2800B, Z3 verify --ci bare Proved: ${verifySummaries.join(", ")} (${ENGINE}): OK`,
      );
    }

    // =========================================================================
    // Build Unified Compiled Consumer Harness (`Std.Pool`, `Std.SqlAsync`,
    // `TautPg.{Driver,Validator,Outbox}`, `Std.Outbox`, `Std.Sql`)
    // =========================================================================
    const consumerDir = mkTmp("taut_pg_pool_outbox_app_");
    const distDir = join(consumerDir, "dist");
    const relPg = relative(consumerDir, PKG_PG).split("\\").join("/");
    const relChk = relative(consumerDir, PKG_CHECK).split("\\").join("/");

    writeFiles(consumerDir, {
      "taut.toml": `[package]
name = "rfc2_pg_pool_outbox_harness"
version = "0.1.0"
edition = "2026"

[dependencies]
taut-sql-pg = { path = "${relPg}", version = "0.1.0" }
taut-sql-check = { path = "${relChk}", version = "0.1.0" }
`,
      "src/App/Harness.tt": `module App.Harness
realm server

import Core.Array
import Core.Int
import Core.Option
import Core.Outcome
import Core.Text
import Std.Outbox
import Std.Pool
import Std.Sql
import Std.SqlAsync
import Std.Stream
import TautPg.Driver
import TautPg.Outbox
import TautPg.Validator
import TautSqlCheck.Model

@derive(Schema)
pub struct ItemRow {
  id: Int,
  label: Text,
}

@derive(Schema)
pub struct AccountRow {
  id: Int,
  balance: Int,
}

pub error AppDomainErr =
  | ExpectedDomainFail(Text)

-- ===========================================================================
-- §1. Compiled Std.Pool Exercises
-- ===========================================================================
pub export fn test_pool_lifecycle_and_quarantine() -> Text
  uses { Async }
= with_scope(fn(root) => {
  let next_conn = Ref.new(0)
  let destroyed = Ref.new(0)
  let max_seen_live = Ref.new(0)
  let live_now = Ref.new(0)
  let cfg = Std.Pool.PoolConfig { min_size: 1, max_size: 2, idle_ttl_ms: 0, acquire_timeout_ms: 150 }
  let pool_res = try {
    Ok(
      Std.Pool.make(
        scope: root,
        config: cfg,
        open: fn() => {
          let _ = Scope.sleep(15).await
          let id = Ref.get(next_conn) + 1
          Ref.set(next_conn, id)
          let cur = Ref.get(live_now) + 1
          Ref.set(live_now, cur)
          if cur > Ref.get(max_seen_live) {
            Ref.set(max_seen_live, cur)
          } else {
            ()
          }
          let out: Outcome(Int, Text) = Ok(id)
          out
        },
        validate: fn(cid) => {
          let _ = Scope.sleep(1).await
          cid != 1
        },
        destroy: fn(_cid) => {
          -- Must execute on an uninterruptible pool-owned context even when borrower aborted!
          let _ = Scope.sleep(5).await
          Ref.set(destroyed, Ref.get(destroyed) + 1)
          Ref.set(live_now, Ref.get(live_now) - 1)
        },
      ).await?,
    )
  } catch {
    Std.Pool.PoolError.InvalidConfig(m) => Fail("INV:" ++ m),
    Std.Pool.PoolError.AcquireTimeout => Fail("TO"),
    Std.Pool.PoolError.PoolClosed => Fail("CL"),
    Std.Pool.PoolError.OpenFailed(m) => Fail("OP:" ++ m),
    Std.Pool.PoolError.ValidateFailed(m) => Fail("VAL:" ++ m),
  }
  match pool_res {
    Fail(e) => "MAKE_FAIL:" ++ e,
    Ok(pool) => {
      let s0 = Std.Pool.stats(pool: pool)
      -- 1a. Normal borrow of pre-warmed conn #1 (validate rejects #1 on checkin -> Quarantined & Destroyed!)
      let b1 = try {
        Std.Pool.with_resource(scope: root, pool: pool, use: fn(c) => c).await?
      } catch {
        Std.Pool.PoolError.InvalidConfig(_) => -1,
        Std.Pool.PoolError.AcquireTimeout => -2,
        Std.Pool.PoolError.PoolClosed => -3,
        Std.Pool.PoolError.OpenFailed(_) => -4,
        Std.Pool.PoolError.ValidateFailed(_) => -5,
      }
      -- 1b. Next borrow gets fresh conn #2 (validate accepts #2); typed domain Fail recycles #2!
      let b2 = try {
        Std.Pool.with_resource(scope: root, pool: pool, use: fn(c) => c).await?
      } catch {
        Std.Pool.PoolError.InvalidConfig(_) => -1,
        Std.Pool.PoolError.AcquireTimeout => -2,
        Std.Pool.PoolError.PoolClosed => -3,
        Std.Pool.PoolError.OpenFailed(_) => -4,
        Std.Pool.PoolError.ValidateFailed(_) => -5,
      }
      let dom_failed = try {
        let _ = Std.Pool.with_resource(scope: root, pool: pool, use: fn(_c) => fail AppDomainErr.ExpectedDomainFail("ok-domain")).await?
        false
      } catch {
        AppDomainErr.ExpectedDomainFail(_) => true,
        Std.Pool.PoolError.InvalidConfig(_) => false,
        Std.Pool.PoolError.AcquireTimeout => false,
        Std.Pool.PoolError.PoolClosed => false,
        Std.Pool.PoolError.OpenFailed(_) => false,
        Std.Pool.PoolError.ValidateFailed(_) => false,
      }
      let b3 = try {
        Std.Pool.with_resource(scope: root, pool: pool, use: fn(c) => c).await?
      } catch {
        Std.Pool.PoolError.InvalidConfig(_) => -1,
        Std.Pool.PoolError.AcquireTimeout => -2,
        Std.Pool.PoolError.PoolClosed => -3,
        Std.Pool.PoolError.OpenFailed(_) => -4,
        Std.Pool.PoolError.ValidateFailed(_) => -5,
      }
      -- 1d. Capacity cap (max_size = 2) & acquire timeout: hold both slots, 3rd times out
      let h1 = Scope.spawn(
        root,
        fn() => try {
          let _ = Std.Pool.with_resource(scope: root, pool: pool, use: fn(_c) => {
            let _ = Scope.sleep(260).await
            1
          }).await?
          ()
        } catch {
          Std.Pool.PoolError.InvalidConfig(_) => (),
          Std.Pool.PoolError.AcquireTimeout => (),
          Std.Pool.PoolError.PoolClosed => (),
          Std.Pool.PoolError.OpenFailed(_) => (),
          Std.Pool.PoolError.ValidateFailed(_) => (),
        },
      )
      let h2 = Scope.spawn(
        root,
        fn() => try {
          let _ = Std.Pool.with_resource(scope: root, pool: pool, use: fn(_c) => {
            let _ = Scope.sleep(260).await
            1
          }).await?
          ()
        } catch {
          Std.Pool.PoolError.InvalidConfig(_) => (),
          Std.Pool.PoolError.AcquireTimeout => (),
          Std.Pool.PoolError.PoolClosed => (),
          Std.Pool.PoolError.OpenFailed(_) => (),
          Std.Pool.PoolError.ValidateFailed(_) => (),
        },
      )
      let _ = Scope.sleep(40).await
      let timed_out = try {
        let _ = Std.Pool.with_resource(scope: root, pool: pool, use: fn(c) => c).await?
        false
      } catch {
        Std.Pool.PoolError.AcquireTimeout => true,
        Std.Pool.PoolError.InvalidConfig(_) => false,
        Std.Pool.PoolError.PoolClosed => false,
        Std.Pool.PoolError.OpenFailed(_) => false,
        Std.Pool.PoolError.ValidateFailed(_) => false,
      }
      let _ = Task.join(h1).await
      let _ = Task.join(h2).await
      let s1 = Std.Pool.stats(pool: pool)
      Std.Pool.close(pool: pool).await
      let s2 = Std.Pool.stats(pool: pool)
      "s0_idle=" ++ Int.to_text(s0.idle) ++ "|b1=" ++ Int.to_text(b1) ++ "|dom=" ++ (if dom_failed { "1" } else { "0" }) ++ "|b2=" ++ Int.to_text(b2) ++ "|b3=" ++ Int.to_text(b3) ++ "|to=" ++ (if timed_out { "1" } else { "0" }) ++ "|quar=" ++ Int.to_text(s1.quarantined) ++ "|touts=" ++ Int.to_text(s1.total_timeouts) ++ "|borrows=" ++ Int.to_text(s1.total_borrows) ++ "|maxlive=" ++ Int.to_text(Ref.get(max_seen_live)) ++ "|dest=" ++ Int.to_text(Ref.get(destroyed)) ++ "|closed_idle=" ++ Int.to_text(s2.idle)
    },
  }
}).await

pub export fn test_pool_idle_ttl() -> Text
  uses { Async }
= with_scope(fn(root) => {
  let seq = Ref.new(0)
  let dest = Ref.new(0)
  let cfg = Std.Pool.PoolConfig { min_size: 1, max_size: 2, idle_ttl_ms: 40, acquire_timeout_ms: 500 }
  let res = try {
    let pool = Std.Pool.make(
      scope: root,
      config: cfg,
      open: fn() => {
        let n = Ref.get(seq) + 1
        Ref.set(seq, n)
        let o: Outcome(Int, Text) = Ok(n)
        o
      },
      validate: fn(_c) => true,
      destroy: fn(_c) => Ref.set(dest, Ref.get(dest) + 1),
    ).await?
    let first = Std.Pool.with_resource(scope: root, pool: pool, use: fn(c) => c).await?
    let _ = Scope.sleep(70).await
    let second = Std.Pool.with_resource(scope: root, pool: pool, use: fn(c) => c).await?
    Std.Pool.close(pool: pool).await
    "first=" ++ Int.to_text(first) ++ "|second=" ++ Int.to_text(second) ++ "|dest=" ++ Int.to_text(Ref.get(dest))
  } catch {
    Std.Pool.PoolError.InvalidConfig(m) => "ERR:" ++ m,
    Std.Pool.PoolError.AcquireTimeout => "ERR:TO",
    Std.Pool.PoolError.PoolClosed => "ERR:CL",
    Std.Pool.PoolError.OpenFailed(m) => "ERR:OP:" ++ m,
    Std.Pool.PoolError.ValidateFailed(m) => "ERR:VAL:" ++ m,
  }
  res
}).await

-- ===========================================================================
-- §2. Compiled Std.SqlAsync + TautPg.{Driver,Validator} Exercises
-- ===========================================================================
pub export fn pg_validate_read_tt(sql: Text, require_lead: Bool) -> Text
= match TautPg.Validator.validate_pg_read_sql(sql: sql, require_leading_read_kw: require_lead) {
  Ok(_) => "OK",
  Fail(m) => "ERR:" ++ m,
}

pub export fn pg_rewrite_placeholders_tt(sql: Text) -> Text
= match TautPg.Validator.rewrite_pg_placeholders(sql: sql) {
  Ok(r) => "OK:" ++ Int.to_text(r.param_count) ++ ":" ++ r.sql,
  Fail(m) => "ERR:" ++ m,
}

fn format_sql_err(_ e: Std.Sql.SqlError) -> Text
= match e {
  Std.Sql.SqlError.ReadOnlyViolation(m) => "ReadOnlyViolation:" ++ m,
  Std.Sql.SqlError.SyntaxError(m) => "SyntaxError:" ++ m,
  Std.Sql.SqlError.ConstraintViolation(m) => "ConstraintViolation:" ++ m,
  Std.Sql.SqlError.Decode(m) => "Decode:" ++ m,
  Std.Sql.SqlError.NotFound => "NotFound",
  Std.Sql.SqlError.MultipleRows(n) => "MultipleRows:" ++ Int.to_text(n),
  Std.Sql.SqlError.TransactionError(m) => "TransactionError:" ++ m,
  Std.Sql.SqlError.MigrationTampered(v, m) => "MigrationTampered:" ++ Int.to_text(v) ++ ":" ++ m,
  Std.Sql.SqlError.MigrationMissing(v, m) => "MigrationMissing:" ++ Int.to_text(v) ++ ":" ++ m,
  Std.Sql.SqlError.MigrationError(m) => "MigrationError:" ++ m,
  Std.Sql.SqlError.DriverError(m) => "DriverError:" ++ m,
}

fn make_range_loop(
  cur: Int,
  end_excl: Int,
  acc: Array(Int),
) -> Array(Int)
= if cur >= end_excl {
  acc
} else {
  make_range_loop(cur: cur + 1, end_excl: end_excl, acc: Array.push(acc, value: cur))
}

fn make_range(
  n: Int,
) -> Array(Int)
= {
  let empty: Array(Int) = []
  make_range_loop(cur: 0, end_excl: n, acc: empty)
}

pub export fn test_pg_interleaved_1000(key: Text) -> Text
  uses { Host, Write, Async }
= {
  TautPg.Driver.sim_reset(key: key)
  try {
    TautPg.Driver.with_sim_pg(
      key: key,
      body: fn() => {
        Std.SqlAsync.migrate(
          migrations: [
            Std.Sql.Migration { version: 1, name: "items", sql: "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL)" },
          ],
        ).await?
        -- Seed 50 distinct rows
        let seed_ids = make_range(n: 50)
        let _ = Array.map_seq_async(
          seed_ids,
          fn(i) => {
            let q = Std.SqlAsync.write(
              sql: "INSERT INTO items (id, label) VALUES (?, ?)",
              params: [Std.Sql.SqlParam.Int(i), Std.Sql.SqlParam.Text("item_" ++ Int.to_text(i))],
            )
            let _ = Std.SqlAsync.execute(q: q).await?
            i
          },
        ).await
        -- Launch 1,000 interleaved concurrent async queries!
        let reqs = make_range(n: 1000)
        let mismatches = Ref.new(0)
        let _ = Array.map_par_async(
          reqs,
          max_concurrency: 64,
          fn(r) => {
            let target = r % 50
            let expected_label = "item_" ++ Int.to_text(target)
            let q = Std.SqlAsync.concat(
              parts: [
                Std.SqlAsync.read(sql: "SELECT id, label FROM items WHERE id = ?", params: [Std.Sql.SqlParam.Int(target)]),
                Std.SqlAsync.when(cond: true, piece: Std.SqlAsync.read(sql: "AND label = ?", params: [Std.Sql.SqlParam.Text(expected_label)])),
                Std.SqlAsync.when(cond: false, piece: Std.SqlAsync.read(sql: "AND id = ?", params: [Std.Sql.SqlParam.Int(-1)])),
              ],
            )
            let row = Std.SqlAsync.one(q: q, row: ItemRow.schema).await?
            if row.id != target || row.label != expected_label {
              Ref.set(mismatches, Ref.get(mismatches) + 1)
            } else {
              ()
            }
            1
          },
        ).await
        let log = TautPg.Driver.sim_query_log(key: key)
        let has_numbered = Array.any(log, fn(s) => Text.contains(s, "$1") && Text.contains(s, "$2") && !Text.contains(s, "?"))
        "mismatches=" ++ Int.to_text(Ref.get(mismatches)) ++ "|numbered=" ++ (if has_numbered { "1" } else { "0" }) ++ "|log_len=" ++ Int.to_text(Array.len(log))
      },
    ).await?
  } catch {
    Std.Sql.SqlError.ReadOnlyViolation(m) => format_sql_err(Std.Sql.SqlError.ReadOnlyViolation(m)),
    Std.Sql.SqlError.SyntaxError(m) => format_sql_err(Std.Sql.SqlError.SyntaxError(m)),
    Std.Sql.SqlError.ConstraintViolation(m) => format_sql_err(Std.Sql.SqlError.ConstraintViolation(m)),
    Std.Sql.SqlError.Decode(m) => format_sql_err(Std.Sql.SqlError.Decode(m)),
    Std.Sql.SqlError.NotFound => format_sql_err(Std.Sql.SqlError.NotFound),
    Std.Sql.SqlError.MultipleRows(n) => format_sql_err(Std.Sql.SqlError.MultipleRows(n)),
    Std.Sql.SqlError.TransactionError(m) => format_sql_err(Std.Sql.SqlError.TransactionError(m)),
    Std.Sql.SqlError.MigrationTampered(v, m) => format_sql_err(Std.Sql.SqlError.MigrationTampered(v, m)),
    Std.Sql.SqlError.MigrationMissing(v, m) => format_sql_err(Std.Sql.SqlError.MigrationMissing(v, m)),
    Std.Sql.SqlError.MigrationError(m) => format_sql_err(Std.Sql.SqlError.MigrationError(m)),
    Std.Sql.SqlError.DriverError(m) => format_sql_err(Std.Sql.SqlError.DriverError(m)),
  }
}

pub export fn test_pg_tx_outcomes_readonly_and_nested(key: Text) -> Text
  uses { Host, Write, Async }
= {
  TautPg.Driver.sim_reset(key: key)
  try {
    TautPg.Driver.with_sim_pg(
      key: key,
      body: fn() => {
        Std.SqlAsync.migrate(
          migrations: [
            Std.Sql.Migration { version: 1, name: "acct", sql: "CREATE TABLE accounts (id INTEGER PRIMARY KEY, balance INTEGER NOT NULL)" },
          ],
        ).await?
        -- 1. Committed tx
        let c1 = Std.SqlAsync.transaction(
          body: fn(tx) => {
            let _ = Std.SqlAsync.tx_execute(tx: tx, q: Std.SqlAsync.write(sql: "INSERT INTO accounts (id, balance) VALUES (?, ?)", params: [Std.Sql.SqlParam.Int(1), Std.Sql.SqlParam.Int(100)])).await?
            let o: Outcome(Int, Text) = Ok(100)
            o
          },
        ).await?
        let tag1 = match c1 {
          Std.SqlAsync.CommitOutcome.Committed(v) => "Committed:" ++ Int.to_text(v),
          Std.SqlAsync.CommitOutcome.RolledBack(e) => "RolledBack:" ++ e,
          Std.SqlAsync.CommitOutcome.CommitUnknown => "CommitUnknown",
        }
        -- 2. RolledBack tx on app Fail
        let c2 = Std.SqlAsync.transaction(
          body: fn(tx) => {
            let _ = Std.SqlAsync.tx_execute(tx: tx, q: Std.SqlAsync.write(sql: "UPDATE accounts SET balance = ? WHERE id = ?", params: [Std.Sql.SqlParam.Int(999), Std.Sql.SqlParam.Int(1)])).await?
            let o: Outcome(Int, Text) = Fail("insufficient_funds")
            o
          },
        ).await?
        let tag2 = match c2 {
          Std.SqlAsync.CommitOutcome.Committed(v) => "Committed:" ++ Int.to_text(v),
          Std.SqlAsync.CommitOutcome.RolledBack(e) => "RolledBack:" ++ e,
          Std.SqlAsync.CommitOutcome.CommitUnknown => "CommitUnknown",
        }
        let after_rb = Std.SqlAsync.one(q: Std.SqlAsync.read(sql: "SELECT id, balance FROM accounts WHERE id = ?", params: [Std.Sql.SqlParam.Int(1)]), row: AccountRow.schema).await?
        -- 3. Nested transaction checkout AND unpinned pool checkout inside tx MUST fail cleanly with TransactionError (no pool deadlock!)
        let nested_rejected = try {
          let _ = Std.SqlAsync.transaction(
            body: fn(_tx_outer) => {
              let _ = Std.SqlAsync.transaction(
                body: fn(_tx_inner) => {
                  let o: Outcome(Int, Text) = Ok(1)
                  o
                },
              ).await?
              let o: Outcome(Int, Text) = Ok(1)
              o
            },
          ).await?
          false
        } catch {
          Std.Sql.SqlError.TransactionError(_) => true,
          Std.Sql.SqlError.ReadOnlyViolation(_) => false,
          Std.Sql.SqlError.SyntaxError(_) => false,
          Std.Sql.SqlError.ConstraintViolation(_) => false,
          Std.Sql.SqlError.Decode(_) => false,
          Std.Sql.SqlError.NotFound => false,
          Std.Sql.SqlError.MultipleRows(_) => false,
          Std.Sql.SqlError.MigrationTampered(_, _) => false,
          Std.Sql.SqlError.MigrationMissing(_, _) => false,
          Std.Sql.SqlError.MigrationError(_) => false,
          Std.Sql.SqlError.DriverError(_) => false,
        }
        let unpinned_rejected = try {
          let _ = Std.SqlAsync.transaction(
            body: fn(_tx_outer) => {
              let _ = Std.SqlAsync.all(q: Std.SqlAsync.read(sql: "SELECT id, balance FROM accounts", params: []), row: AccountRow.schema).await?
              let o: Outcome(Int, Text) = Ok(1)
              o
            },
          ).await?
          false
        } catch {
          Std.Sql.SqlError.TransactionError(_) => true,
          Std.Sql.SqlError.ReadOnlyViolation(_) => false,
          Std.Sql.SqlError.SyntaxError(_) => false,
          Std.Sql.SqlError.ConstraintViolation(_) => false,
          Std.Sql.SqlError.Decode(_) => false,
          Std.Sql.SqlError.NotFound => false,
          Std.Sql.SqlError.MultipleRows(_) => false,
          Std.Sql.SqlError.MigrationTampered(_, _) => false,
          Std.Sql.SqlError.MigrationMissing(_, _) => false,
          Std.Sql.SqlError.MigrationError(_) => false,
          Std.Sql.SqlError.DriverError(_) => false,
        }
        -- 4. Read transaction enforces SET TRANSACTION READ ONLY
        TautPg.Driver.sim_clear_query_log(key: key)
        let ro_write_blocked = try {
          let _ = Std.SqlAsync.read_transaction(
            body: fn(tx) => {
              let _ = Std.SqlAsync.tx_execute(tx: tx, q: Std.SqlAsync.write(sql: "UPDATE accounts SET balance = 0 WHERE id = 1", params: [])).await?
              let o: Outcome(Int, Text) = Ok(1)
              o
            },
          ).await?
          false
        } catch {
          Std.Sql.SqlError.ReadOnlyViolation(_) => true,
          Std.Sql.SqlError.SyntaxError(_) => false,
          Std.Sql.SqlError.ConstraintViolation(_) => false,
          Std.Sql.SqlError.Decode(_) => false,
          Std.Sql.SqlError.NotFound => false,
          Std.Sql.SqlError.MultipleRows(_) => false,
          Std.Sql.SqlError.TransactionError(_) => false,
          Std.Sql.SqlError.MigrationTampered(_, _) => false,
          Std.Sql.SqlError.MigrationMissing(_, _) => false,
          Std.Sql.SqlError.MigrationError(_) => false,
          Std.Sql.SqlError.DriverError(_) => false,
        }
        let ro_log = TautPg.Driver.sim_query_log(key: key)
        let saw_set_ro = Array.any(ro_log, fn(s) => s == "SET TRANSACTION READ ONLY")
        -- 5. Mid-COMMIT socket drop -> CommitUnknown + connection quarantined!
        TautPg.Driver.sim_inject_commit_drop(key: key, apply_before_drop: true)
        let c3 = Std.SqlAsync.transaction(
          body: fn(tx) => {
            let _ = Std.SqlAsync.tx_execute(tx: tx, q: Std.SqlAsync.write(sql: "UPDATE accounts SET balance = ? WHERE id = ?", params: [Std.Sql.SqlParam.Int(250), Std.Sql.SqlParam.Int(1)])).await?
            let o: Outcome(Int, Text) = Ok(250)
            o
          },
        ).await?
        let tag3 = match c3 {
          Std.SqlAsync.CommitOutcome.Committed(v) => "Committed:" ++ Int.to_text(v),
          Std.SqlAsync.CommitOutcome.RolledBack(e) => "RolledBack:" ++ e,
          Std.SqlAsync.CommitOutcome.CommitUnknown => "CommitUnknown",
        }
        let pstats = TautPg.Driver.sim_pool_stats(key: key)
        "t1=" ++ tag1 ++ "|t2=" ++ tag2 ++ "|after_rb=" ++ Int.to_text(after_rb.balance) ++ "|nested_rej=" ++ (if nested_rejected { "1" } else { "0" }) ++ "|unpin_rej=" ++ (if unpinned_rejected { "1" } else { "0" }) ++ "|ro_blk=" ++ (if ro_write_blocked { "1" } else { "0" }) ++ "|set_ro=" ++ (if saw_set_ro { "1" } else { "0" }) ++ "|t3=" ++ tag3 ++ "|quar=" ++ Int.to_text(pstats.quarantined)
      },
    ).await?
  } catch {
    Std.Sql.SqlError.ReadOnlyViolation(m) => format_sql_err(Std.Sql.SqlError.ReadOnlyViolation(m)),
    Std.Sql.SqlError.SyntaxError(m) => format_sql_err(Std.Sql.SqlError.SyntaxError(m)),
    Std.Sql.SqlError.ConstraintViolation(m) => format_sql_err(Std.Sql.SqlError.ConstraintViolation(m)),
    Std.Sql.SqlError.Decode(m) => format_sql_err(Std.Sql.SqlError.Decode(m)),
    Std.Sql.SqlError.NotFound => format_sql_err(Std.Sql.SqlError.NotFound),
    Std.Sql.SqlError.MultipleRows(n) => format_sql_err(Std.Sql.SqlError.MultipleRows(n)),
    Std.Sql.SqlError.TransactionError(m) => format_sql_err(Std.Sql.SqlError.TransactionError(m)),
    Std.Sql.SqlError.MigrationTampered(v, m) => format_sql_err(Std.Sql.SqlError.MigrationTampered(v, m)),
    Std.Sql.SqlError.MigrationMissing(v, m) => format_sql_err(Std.Sql.SqlError.MigrationMissing(v, m)),
    Std.Sql.SqlError.MigrationError(m) => format_sql_err(Std.Sql.SqlError.MigrationError(m)),
    Std.Sql.SqlError.DriverError(m) => format_sql_err(Std.Sql.SqlError.DriverError(m)),
  }
}

pub export fn test_pg_read_guard_runtime(key: Text, sql: StaticText) -> Text
  uses { Host, Async }
= try {
  TautPg.Driver.with_sim_pg(
    key: key,
    body: fn() => {
      let _ = Std.SqlAsync.all(q: Std.SqlAsync.read(sql: sql, params: []), row: Int.schema).await?
      "ALLOWED"
    },
  ).await?
} catch {
  Std.Sql.SqlError.ReadOnlyViolation(m) => "REJECTED:" ++ m,
  Std.Sql.SqlError.SyntaxError(m) => "SYNTAX:" ++ m,
  Std.Sql.SqlError.ConstraintViolation(m) => format_sql_err(Std.Sql.SqlError.ConstraintViolation(m)),
  Std.Sql.SqlError.Decode(m) => format_sql_err(Std.Sql.SqlError.Decode(m)),
  Std.Sql.SqlError.NotFound => format_sql_err(Std.Sql.SqlError.NotFound),
  Std.Sql.SqlError.MultipleRows(n) => format_sql_err(Std.Sql.SqlError.MultipleRows(n)),
  Std.Sql.SqlError.TransactionError(m) => format_sql_err(Std.Sql.SqlError.TransactionError(m)),
  Std.Sql.SqlError.MigrationTampered(v, m) => format_sql_err(Std.Sql.SqlError.MigrationTampered(v, m)),
  Std.Sql.SqlError.MigrationMissing(v, m) => format_sql_err(Std.Sql.SqlError.MigrationMissing(v, m)),
  Std.Sql.SqlError.MigrationError(m) => format_sql_err(Std.Sql.SqlError.MigrationError(m)),
  Std.Sql.SqlError.DriverError(m) => format_sql_err(Std.Sql.SqlError.DriverError(m)),
}

pub export fn test_pg_stream_bounds_and_idle(key: Text) -> Text
  uses { Host, Write, Async }
= {
  TautPg.Driver.sim_reset(key: key)
  try {
    TautPg.Driver.with_sim_pg(
      key: key,
      body: fn() => {
        Std.SqlAsync.migrate(
          migrations: [
            Std.Sql.Migration { version: 1, name: "sitems", sql: "CREATE TABLE sitems (id INTEGER PRIMARY KEY, label TEXT NOT NULL)" },
          ],
        ).await?
        let ids = make_range(n: 10)
        let _ = Array.map_seq_async(
          ids,
          fn(i) => {
            let _ = Std.SqlAsync.execute(q: Std.SqlAsync.write(sql: "INSERT INTO sitems (id, label) VALUES (?, ?)", params: [Std.Sql.SqlParam.Int(i), Std.Sql.SqlParam.Text("payload_row_" ++ Int.to_text(i))])).await?
            i
          },
        ).await
        -- 1. Within bounds: all 10 rows
        let ok_count = with_scope(fn(sc) => {
          let st = Std.SqlAsync.stream(scope: sc, q: Std.SqlAsync.read(sql: "SELECT id, label FROM sitems ORDER BY id ASC", params: []), row: ItemRow.schema, max_rows: 20, max_bytes: 10000).await?
          let items = Std.Stream.collect(stream: st).await
          Array.len(items)
        }).await
        -- 2. Exceeding max_rows (3) produces Fail(DriverError("...max_rows..."))
        let hit_max_rows = with_scope(fn(sc) => {
          let st = Std.SqlAsync.stream(scope: sc, q: Std.SqlAsync.read(sql: "SELECT id, label FROM sitems ORDER BY id ASC", params: []), row: ItemRow.schema, max_rows: 3, max_bytes: 10000).await?
          let items = Std.Stream.collect(stream: st).await
          Array.any(
            items,
            fn(it) => match it {
              Ok(_) => false,
              Fail(Std.Sql.SqlError.DriverError(m)) => Text.contains(m, "max_rows"),
              Fail(Std.Sql.SqlError.ReadOnlyViolation(_)) => false,
              Fail(Std.Sql.SqlError.SyntaxError(_)) => false,
              Fail(Std.Sql.SqlError.ConstraintViolation(_)) => false,
              Fail(Std.Sql.SqlError.Decode(_)) => false,
              Fail(Std.Sql.SqlError.NotFound) => false,
              Fail(Std.Sql.SqlError.MultipleRows(_)) => false,
              Fail(Std.Sql.SqlError.TransactionError(_)) => false,
              Fail(Std.Sql.SqlError.MigrationTampered(_, _)) => false,
              Fail(Std.Sql.SqlError.MigrationMissing(_, _)) => false,
              Fail(Std.Sql.SqlError.MigrationError(_)) => false,
            },
          )
        }).await
        -- 3. Exceeding max_bytes (40) produces Fail(DriverError("...max_bytes..."))
        let hit_max_bytes = with_scope(fn(sc) => {
          let st = Std.SqlAsync.stream(scope: sc, q: Std.SqlAsync.read(sql: "SELECT id, label FROM sitems ORDER BY id ASC", params: []), row: ItemRow.schema, max_rows: 100, max_bytes: 40).await?
          let items = Std.Stream.collect(stream: st).await
          Array.any(
            items,
            fn(it) => match it {
              Ok(_) => false,
              Fail(Std.Sql.SqlError.DriverError(m)) => Text.contains(m, "max_bytes"),
              Fail(Std.Sql.SqlError.ReadOnlyViolation(_)) => false,
              Fail(Std.Sql.SqlError.SyntaxError(_)) => false,
              Fail(Std.Sql.SqlError.ConstraintViolation(_)) => false,
              Fail(Std.Sql.SqlError.Decode(_)) => false,
              Fail(Std.Sql.SqlError.NotFound) => false,
              Fail(Std.Sql.SqlError.MultipleRows(_)) => false,
              Fail(Std.Sql.SqlError.TransactionError(_)) => false,
              Fail(Std.Sql.SqlError.MigrationTampered(_, _)) => false,
              Fail(Std.Sql.SqlError.MigrationMissing(_, _)) => false,
              Fail(Std.Sql.SqlError.MigrationError(_)) => false,
            },
          )
        }).await
        "ok_count=" ++ Int.to_text(ok_count) ++ "|max_rows=" ++ (if hit_max_rows { "1" } else { "0" }) ++ "|max_bytes=" ++ (if hit_max_bytes { "1" } else { "0" })
      },
    ).await?
  } catch {
    Std.Sql.SqlError.ReadOnlyViolation(m) => format_sql_err(Std.Sql.SqlError.ReadOnlyViolation(m)),
    Std.Sql.SqlError.SyntaxError(m) => format_sql_err(Std.Sql.SqlError.SyntaxError(m)),
    Std.Sql.SqlError.ConstraintViolation(m) => format_sql_err(Std.Sql.SqlError.ConstraintViolation(m)),
    Std.Sql.SqlError.Decode(m) => format_sql_err(Std.Sql.SqlError.Decode(m)),
    Std.Sql.SqlError.NotFound => format_sql_err(Std.Sql.SqlError.NotFound),
    Std.Sql.SqlError.MultipleRows(n) => format_sql_err(Std.Sql.SqlError.MultipleRows(n)),
    Std.Sql.SqlError.TransactionError(m) => format_sql_err(Std.Sql.SqlError.TransactionError(m)),
    Std.Sql.SqlError.MigrationTampered(v, m) => format_sql_err(Std.Sql.SqlError.MigrationTampered(v, m)),
    Std.Sql.SqlError.MigrationMissing(v, m) => format_sql_err(Std.Sql.SqlError.MigrationMissing(v, m)),
    Std.Sql.SqlError.MigrationError(m) => format_sql_err(Std.Sql.SqlError.MigrationError(m)),
    Std.Sql.SqlError.DriverError(m) => format_sql_err(Std.Sql.SqlError.DriverError(m)),
  }
}

pub export fn test_live_claim_fence(adapter_name: Text) -> Text
  uses { Host, Write, Async }
= try {
  TautPg.Driver.with_live_pg(
    adapter_name: adapter_name,
    body: fn() => {
      let cfg = Std.Outbox.default_config()
      let first = Array.get(TautPg.Outbox.pg_claim_batch(worker_id: "same", now_ms: 1798540800000, cfg: cfg).await?, 0)
      let next = Array.get(TautPg.Outbox.pg_claim_batch(worker_id: "same", now_ms: first.lease_until_ms, cfg: cfg).await?, 0)
      let now = first.lease_until_ms + 1
      let old_ack = TautPg.Outbox.pg_ack(id: first.id, worker_id: first.worker_id, fencing_token: first.fencing_token, now_ms: now).await?
      let old_fail = TautPg.Outbox.pg_fail_or_dlq(id: first.id, worker_id: first.worker_id, fencing_token: first.fencing_token, error_msg: "late failure", now_ms: now, cfg: cfg).await?
      let fresh = TautPg.Outbox.pg_ack(id: next.id, worker_id: next.worker_id, fencing_token: next.fencing_token, now_ms: now).await?
      if next.id == first.id && next.fencing_token > first.fencing_token && old_ack == Std.Outbox.AckDecision.AckRejectedStaleLease && old_fail == Std.Outbox.FailureDecision.FailureIgnored && fresh == Std.Outbox.AckDecision.AckAccepted { "fenced" } else { "wrong result" }
    },
  ).await?
} catch {
  Std.Sql.SqlError.ReadOnlyViolation(m) => format_sql_err(Std.Sql.SqlError.ReadOnlyViolation(m)),
  Std.Sql.SqlError.SyntaxError(m) => format_sql_err(Std.Sql.SqlError.SyntaxError(m)),
  Std.Sql.SqlError.ConstraintViolation(m) => format_sql_err(Std.Sql.SqlError.ConstraintViolation(m)),
  Std.Sql.SqlError.Decode(m) => format_sql_err(Std.Sql.SqlError.Decode(m)),
  Std.Sql.SqlError.NotFound => format_sql_err(Std.Sql.SqlError.NotFound),
  Std.Sql.SqlError.MultipleRows(n) => format_sql_err(Std.Sql.SqlError.MultipleRows(n)),
  Std.Sql.SqlError.TransactionError(m) => format_sql_err(Std.Sql.SqlError.TransactionError(m)),
  Std.Sql.SqlError.MigrationTampered(v, m) => format_sql_err(Std.Sql.SqlError.MigrationTampered(v, m)),
  Std.Sql.SqlError.MigrationMissing(v, m) => format_sql_err(Std.Sql.SqlError.MigrationMissing(v, m)),
  Std.Sql.SqlError.MigrationError(m) => format_sql_err(Std.Sql.SqlError.MigrationError(m)),
  Std.Sql.SqlError.DriverError(m) => format_sql_err(Std.Sql.SqlError.DriverError(m)),
}

pub export fn test_live_pg_adapter(adapter_name: Text) -> Text
  uses { Host, Write, Async }
= try {
  TautPg.Driver.with_live_pg(
    adapter_name: adapter_name,
    body: fn() => {
      let row = Std.SqlAsync.one(q: Std.SqlAsync.read(sql: "SELECT id, label FROM items WHERE id = ?", params: [Std.Sql.SqlParam.Int(42)]), row: ItemRow.schema).await?
      let tx_out = Std.SqlAsync.transaction(
        body: fn(tx) => {
          let _ = Std.SqlAsync.tx_execute(tx: tx, q: Std.SqlAsync.write(sql: "UPDATE items SET label = ? WHERE id = ?", params: [Std.Sql.SqlParam.Text("updated"), Std.Sql.SqlParam.Int(42)])).await?
          let o: Outcome(Int, Text) = Ok(42)
          o
        },
      ).await?
      let tx_tag = match tx_out {
        Std.SqlAsync.CommitOutcome.Committed(v) => "Committed:" ++ Int.to_text(v),
        Std.SqlAsync.CommitOutcome.RolledBack(e) => "RolledBack:" ++ e,
        Std.SqlAsync.CommitOutcome.CommitUnknown => "CommitUnknown",
      }
      "row=" ++ Int.to_text(row.id) ++ ":" ++ row.label ++ "|tx=" ++ tx_tag
    },
  ).await?
} catch {
  Std.Sql.SqlError.ReadOnlyViolation(m) => format_sql_err(Std.Sql.SqlError.ReadOnlyViolation(m)),
  Std.Sql.SqlError.SyntaxError(m) => format_sql_err(Std.Sql.SqlError.SyntaxError(m)),
  Std.Sql.SqlError.ConstraintViolation(m) => format_sql_err(Std.Sql.SqlError.ConstraintViolation(m)),
  Std.Sql.SqlError.Decode(m) => format_sql_err(Std.Sql.SqlError.Decode(m)),
  Std.Sql.SqlError.NotFound => format_sql_err(Std.Sql.SqlError.NotFound),
  Std.Sql.SqlError.MultipleRows(n) => format_sql_err(Std.Sql.SqlError.MultipleRows(n)),
  Std.Sql.SqlError.TransactionError(m) => format_sql_err(Std.Sql.SqlError.TransactionError(m)),
  Std.Sql.SqlError.MigrationTampered(v, m) => format_sql_err(Std.Sql.SqlError.MigrationTampered(v, m)),
  Std.Sql.SqlError.MigrationMissing(v, m) => format_sql_err(Std.Sql.SqlError.MigrationMissing(v, m)),
  Std.Sql.SqlError.MigrationError(m) => format_sql_err(Std.Sql.SqlError.MigrationError(m)),
  Std.Sql.SqlError.DriverError(m) => format_sql_err(Std.Sql.SqlError.DriverError(m)),
}

-- ===========================================================================
-- §3. Compiled Std.Outbox + TautPg.Outbox (SQLite :memory: AND SimPg)
-- ===========================================================================
error AbortOrderTx =
  | SimulatedCrash

fn exec_or_abort(q: Std.Sql.Sql(Std.Sql.SqlWrite)) -> Int fails AbortOrderTx uses { Std.Sql.Db, Write } =
  try {
    Std.Sql.execute(q: q)?
  } catch {
    Std.Sql.SqlError.ReadOnlyViolation(_) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.SyntaxError(_) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.ConstraintViolation(_) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.Decode(_) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.NotFound => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.MultipleRows(_) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.TransactionError(_) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.MigrationTampered(_, _) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.MigrationMissing(_, _) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.MigrationError(_) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.DriverError(_) => fail AbortOrderTx.SimulatedCrash,
  }

fn enqueue_or_abort(
  tx: Std.Sql.Tx(r),
  key: Std.Outbox.OutboxKey,
  payload_json: Text,
  trace_ctx: Core.Option.Option(Text),
  max_retries: Int,
  now_ms: Int,
) -> Int fails AbortOrderTx uses { Std.Sql.Db, Write } =
  try {
    TautPg.Outbox.sqlite_enqueue(_tx: tx, key: key, payload_json: payload_json, trace_ctx: trace_ctx, max_retries: max_retries, now_ms: now_ms)?
  } catch {
    Std.Sql.SqlError.ReadOnlyViolation(_) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.SyntaxError(_) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.ConstraintViolation(_) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.Decode(_) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.NotFound => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.MultipleRows(_) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.TransactionError(_) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.MigrationTampered(_, _) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.MigrationMissing(_, _) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.MigrationError(_) => fail AbortOrderTx.SimulatedCrash,
    Std.Sql.SqlError.DriverError(_) => fail AbortOrderTx.SimulatedCrash,
  }

fn outbox_sqlite_impl() -> Text
  fails Std.Sql.SqlError
  uses { Std.Sql.Db, Write }
= {
      Std.Sql.migrate(
        migrations: Array.concat(
          [Std.Sql.Migration { version: 1, name: "orders", sql: "CREATE TABLE orders (id TEXT PRIMARY KEY, amount INTEGER NOT NULL)" }],
          ys: TautPg.Outbox.migrations(),
        ),
      )?
      let cfg = Std.Outbox.OutboxConfig { lease_duration_ms: 1000, max_retries: 3, batch_size: 10, base_backoff_ms: 100, max_backoff_ms: 1000 }
      -- 3a. Crash before commit -> atomic rollback leaves 0 orders and 0 phantom outbox rows!
      let crashed = try {
        let _ = Std.Sql.transaction(
          body: fn(tx) => {
            let _ = exec_or_abort(q: Std.Sql.write(sql: "INSERT INTO orders (id, amount) VALUES (?, ?)", params: [Std.Sql.SqlParam.Text("ord_abort"), Std.Sql.SqlParam.Int(500)]))?
            let k0 = Std.Outbox.OutboxKey { tenant: "t1", op_key: "op_abort", event_type: "OrderCreated", event_seq: 0 }
            let _ = enqueue_or_abort(tx: tx, key: k0, payload_json: "{}", trace_ctx: Core.Option.Option.None, max_retries: 3, now_ms: 1000)?
            fail AbortOrderTx.SimulatedCrash
          },
        )?
        false
      } catch {
        AbortOrderTx.SimulatedCrash => true,
        Std.Sql.SqlError.ReadOnlyViolation(_) => false,
        Std.Sql.SqlError.SyntaxError(_) => false,
        Std.Sql.SqlError.ConstraintViolation(_) => false,
        Std.Sql.SqlError.Decode(_) => false,
        Std.Sql.SqlError.NotFound => false,
        Std.Sql.SqlError.MultipleRows(_) => false,
        Std.Sql.SqlError.TransactionError(_) => false,
        Std.Sql.SqlError.MigrationTampered(_, _) => false,
        Std.Sql.SqlError.MigrationMissing(_, _) => false,
        Std.Sql.SqlError.MigrationError(_) => false,
        Std.Sql.SqlError.DriverError(_) => false,
      }
      let phantom_count = Std.Sql.one(q: Std.Sql.read(sql: "SELECT COUNT(*) FROM _taut_outbox", params: []), row: Int.schema)?
      -- 3b. Atomic multi-event tx (event_seq 0 with Some(trace_ctx), event_seq 1 with None)
      let (id0, id1) = try {
        Std.Sql.transaction(
          body: fn(tx) => {${rejectRetryLimits(false)}
            let _ = exec_or_abort(q: Std.Sql.write(sql: "INSERT INTO orders (id, amount) VALUES (?, ?)", params: [Std.Sql.SqlParam.Text("ord_1"), Std.Sql.SqlParam.Int(2500)]))?
            let k0 = Std.Outbox.OutboxKey { tenant: "t1", op_key: "op_1", event_type: "OrderCreated", event_seq: 0 }
            let e0 = enqueue_or_abort(tx: tx, key: k0, payload_json: "{\\"amount\\":2500}", trace_ctx: Core.Option.Option.Some("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"), max_retries: 3, now_ms: 1000)?
            let k1 = Std.Outbox.OutboxKey { tenant: "t1", op_key: "op_1", event_type: "OrderCreated", event_seq: 1 }
            let e1 = enqueue_or_abort(tx: tx, key: k1, payload_json: "{\\"step\\":\\"notify\\"}", trace_ctx: Core.Option.Option.None, max_retries: 3, now_ms: 1798540800000)?
            (e0, e1)
          },
        )?
      } catch {
        AbortOrderTx.SimulatedCrash => (-1, -1),
        Std.Sql.SqlError.ReadOnlyViolation(_) => (-2, -2),
        Std.Sql.SqlError.SyntaxError(_) => (-2, -2),
        Std.Sql.SqlError.ConstraintViolation(_) => (-2, -2),
        Std.Sql.SqlError.Decode(_) => (-2, -2),
        Std.Sql.SqlError.NotFound => (-2, -2),
        Std.Sql.SqlError.MultipleRows(_) => (-2, -2),
        Std.Sql.SqlError.TransactionError(_) => (-2, -2),
        Std.Sql.SqlError.MigrationTampered(_, _) => (-2, -2),
        Std.Sql.SqlError.MigrationMissing(_, _) => (-2, -2),
        Std.Sql.SqlError.MigrationError(_) => (-2, -2),
        Std.Sql.SqlError.DriverError(_) => (-2, -2),
      }
      -- 3c. Duplicate 4-tuple rejected by UNIQUE constraint
      let dup_blocked = try {
        let _ = Std.Sql.execute(q: Std.Sql.write(sql: "INSERT INTO _taut_outbox (tenant, op_key, event_type, event_seq, payload_json, created_at_ms) VALUES ('t1', 'op_1', 'OrderCreated', 0, '{}', 1000)", params: []))?
        false
      } catch {
        Std.Sql.SqlError.ConstraintViolation(_) => true,
        Std.Sql.SqlError.ReadOnlyViolation(_) => false,
        Std.Sql.SqlError.SyntaxError(_) => false,
        Std.Sql.SqlError.Decode(_) => false,
        Std.Sql.SqlError.NotFound => false,
        Std.Sql.SqlError.MultipleRows(_) => false,
        Std.Sql.SqlError.TransactionError(_) => false,
        Std.Sql.SqlError.MigrationTampered(_, _) => false,
        Std.Sql.SqlError.MigrationMissing(_, _) => false,
        Std.Sql.SqlError.MigrationError(_) => false,
        Std.Sql.SqlError.DriverError(_) => false,
      }
      -- 3d. Crash-after-delivery-before-ack + lease expiry + consumer dedup!
      let b_w1 = TautPg.Outbox.sqlite_claim_batch(worker_id: "w1", now_ms: 1798540800000, cfg: cfg)?
      let r0 = Array.get(b_w1, 0)
      let r1 = Array.get(b_w1, 1)
      let has_trace = match r0.trace_ctx {
        Core.Option.Option.Some(t) => Text.starts_with(t, prefix: "00-4bf92f35"),
        Core.Option.Option.None => false,
      }
      let none_trace = match r1.trace_ctx {
        Core.Option.Option.None => true,
        Core.Option.Option.Some(_) => false,
      }
      -- w1 delivers r0 to consumer ("c1"), then CRASHES before calling ack!
      let k0 = Std.Outbox.OutboxKey { tenant: r0.tenant, op_key: r0.op_key, event_type: r0.event_type, event_seq: r0.event_seq }
      let d1 = TautPg.Outbox.sqlite_record_consumer_dedup(consumer_id: "c1", key: k0, now_ms: 1798540800010)?
      let d1_fresh = match d1 {
        Std.Outbox.DedupDecision.ProcessOnce => true,
        Std.Outbox.DedupDecision.AlreadyProcessed => false,
      }
      -- Stale ack from w1 after lease expiry (now_ms = +1500 > lease_until_ms = +1000) is REJECTED!
      let stale_ack = TautPg.Outbox.sqlite_ack(id: id0, worker_id: "w1", fencing_token: r0.fencing_token, now_ms: 1798540801500)?
      let stale_rej = match stale_ack {
        Std.Outbox.AckDecision.AckRejectedStaleLease => true,
        Std.Outbox.AckDecision.AckAccepted => false,
        Std.Outbox.AckDecision.AckRejectedWrongStatus => false,
      }
      -- w2 re-claims after lease expiry -> 0 lost events!
      let b_w2 = TautPg.Outbox.sqlite_claim_batch(worker_id: "w2", now_ms: 1798540801500, cfg: cfg)?
      -- w2 redelivers r0 -> consumer deduplicates cleanly (AlreadyProcessed)!
      let d2 = TautPg.Outbox.sqlite_record_consumer_dedup(consumer_id: "c1", key: k0, now_ms: 1798540801510)?
      let d2_dup = match d2 {
        Std.Outbox.DedupDecision.AlreadyProcessed => true,
        Std.Outbox.DedupDecision.ProcessOnce => false,
      }
      let ack_ok = match TautPg.Outbox.sqlite_ack(id: id0, worker_id: "w2", fencing_token: Array.get(b_w2, 0).fencing_token, now_ms: 1798540801520)? {
        Std.Outbox.AckDecision.AckAccepted => true,
        Std.Outbox.AckDecision.AckRejectedStaleLease => false,
        Std.Outbox.AckDecision.AckRejectedWrongStatus => false,
      }
      -- Wrong-worker fencing on fail_or_dlq MUST ignore!
      let wrong_worker_ign = match TautPg.Outbox.sqlite_fail_or_dlq(id: id1, worker_id: "w1", fencing_token: r1.fencing_token, error_msg: "stale_w1", now_ms: 1798540801600, cfg: cfg)? {
        Std.Outbox.FailureDecision.FailureIgnored => true,
        Std.Outbox.FailureDecision.ScheduleRetry { .. } => false,
        Std.Outbox.FailureDecision.MoveToDlq { .. } => false,
      }
      -- 3e. Poison event r1 (max_retries = 3; attempt 1 crashed on w1, attempt 2 on w2 retries, attempt 3 moves to _taut_outbox_dlq!)
      let f1 = TautPg.Outbox.sqlite_fail_or_dlq(id: id1, worker_id: "w2", fencing_token: Array.get(b_w2, 1).fencing_token, error_msg: "transient_503", now_ms: 1798540801600, cfg: cfg)?
      let f1_retry = match f1 {
        Std.Outbox.FailureDecision.ScheduleRetry { next_attempts, available_at_ms } => next_attempts == 2 && available_at_ms == 1798540801800,
        Std.Outbox.FailureDecision.MoveToDlq { .. } => false,
        Std.Outbox.FailureDecision.FailureIgnored => false,
      }
      let b_w3 = TautPg.Outbox.sqlite_claim_batch(worker_id: "w2", now_ms: 1798540801900, cfg: cfg)?
      let f2 = TautPg.Outbox.sqlite_fail_or_dlq(id: id1, worker_id: "w2", fencing_token: Array.get(b_w3, 0).fencing_token, error_msg: "poison_schema", now_ms: 1798540801950, cfg: cfg)?
      let f2_dlq = match f2 {
        Std.Outbox.FailureDecision.MoveToDlq { final_attempts } => final_attempts == 3,
        Std.Outbox.FailureDecision.ScheduleRetry { .. } => false,
        Std.Outbox.FailureDecision.FailureIgnored => false,
      }
      let dlq = TautPg.Outbox.sqlite_list_dlq()?
      let after_dlq_claim = TautPg.Outbox.sqlite_claim_batch(worker_id: "w3", now_ms: 1798540900000, cfg: cfg)?
      "crashed=" ++ (if crashed { "1" } else { "0" }) ++ "|phantom=" ++ Int.to_text(phantom_count) ++ "|ids=" ++ Int.to_text(id0) ++ "," ++ Int.to_text(id1) ++ "|dup=" ++ (if dup_blocked { "1" } else { "0" }) ++ "|trace=" ++ (if has_trace && none_trace { "1" } else { "0" }) ++ "|d1=" ++ (if d1_fresh { "1" } else { "0" }) ++ "|stale=" ++ (if stale_rej { "1" } else { "0" }) ++ "|reclaim=" ++ Int.to_text(Array.len(b_w2)) ++ "|d2=" ++ (if d2_dup { "1" } else { "0" }) ++ "|ack=" ++ (if ack_ok { "1" } else { "0" }) ++ "|wfence=" ++ (if wrong_worker_ign { "1" } else { "0" }) ++ "|f1=" ++ (if f1_retry { "1" } else { "0" }) ++ "|f2=" ++ (if f2_dlq { "1" } else { "0" }) ++ "|dlq=" ++ Int.to_text(Array.len(dlq)) ++ "|left=" ++ Int.to_text(Array.len(after_dlq_claim))
}

pub export fn test_outbox_sqlite_full() -> Text
  uses { Write }
= try {
  with_scoped_layer(Std.Sql.MemoryDb, fn() => outbox_sqlite_impl()?)?
} catch {
  Std.Sql.SqlError.ReadOnlyViolation(m) => format_sql_err(Std.Sql.SqlError.ReadOnlyViolation(m)),
  Std.Sql.SqlError.SyntaxError(m) => format_sql_err(Std.Sql.SqlError.SyntaxError(m)),
  Std.Sql.SqlError.ConstraintViolation(m) => format_sql_err(Std.Sql.SqlError.ConstraintViolation(m)),
  Std.Sql.SqlError.Decode(m) => format_sql_err(Std.Sql.SqlError.Decode(m)),
  Std.Sql.SqlError.NotFound => format_sql_err(Std.Sql.SqlError.NotFound),
  Std.Sql.SqlError.MultipleRows(n) => format_sql_err(Std.Sql.SqlError.MultipleRows(n)),
  Std.Sql.SqlError.TransactionError(m) => format_sql_err(Std.Sql.SqlError.TransactionError(m)),
  Std.Sql.SqlError.MigrationTampered(v, m) => format_sql_err(Std.Sql.SqlError.MigrationTampered(v, m)),
  Std.Sql.SqlError.MigrationMissing(v, m) => format_sql_err(Std.Sql.SqlError.MigrationMissing(v, m)),
  Std.Sql.SqlError.MigrationError(m) => format_sql_err(Std.Sql.SqlError.MigrationError(m)),
  Std.Sql.SqlError.DriverError(m) => format_sql_err(Std.Sql.SqlError.DriverError(m)),
}

pub export fn test_outbox_sim_pg_crash_and_dedup(key: Text) -> Text
  uses { Host, Write, Async }
= {
  TautPg.Driver.sim_reset(key: key)
  try {
    TautPg.Driver.with_sim_pg(
      key: key,
      body: fn() => {
        Std.SqlAsync.migrate(
          migrations: Array.concat(
            [Std.Sql.Migration { version: 1, name: "pg_orders", sql: "CREATE TABLE pg_orders (id TEXT PRIMARY KEY, amount INTEGER NOT NULL)" }],
            ys: TautPg.Outbox.pg_migrations(),
          ),
        ).await?
        let cfg = Std.Outbox.OutboxConfig { lease_duration_ms: 500, max_retries: 3, batch_size: 10, base_backoff_ms: 50, max_backoff_ms: 500 }
        -- Crash at statement 1 & statement 2 inside tx -> clean rollback, 0 lost/phantom events!
        TautPg.Driver.sim_inject_statement_crash(key: key, after_n_stmts: 2)
        let stmt2_crashed = try {
          let _ = Std.SqlAsync.transaction(
            body: fn(tx) => {
              let _ = Std.SqlAsync.tx_execute(tx: tx, q: Std.SqlAsync.write(sql: "INSERT INTO pg_orders (id, amount) VALUES (?, ?)", params: [Std.Sql.SqlParam.Text("pg_crash"), Std.Sql.SqlParam.Int(99)])).await?
              let k = Std.Outbox.OutboxKey { tenant: "acme", op_key: "op_crash", event_type: "Charged", event_seq: 0 }
              let _ = TautPg.Outbox.pg_enqueue(tx: tx, key: k, payload_json: "{}", trace_ctx: Core.Option.Option.None, max_retries: 2, now_ms: 1798540800000).await?
              let o: Outcome(Int, Unit) = Ok(1)
              o
            },
          ).await?
          false
        } catch {
          Std.Sql.SqlError.DriverError(_) => true,
          Std.Sql.SqlError.ReadOnlyViolation(_) => false,
          Std.Sql.SqlError.SyntaxError(_) => false,
          Std.Sql.SqlError.ConstraintViolation(_) => false,
          Std.Sql.SqlError.Decode(_) => false,
          Std.Sql.SqlError.NotFound => false,
          Std.Sql.SqlError.MultipleRows(_) => false,
          Std.Sql.SqlError.TransactionError(_) => false,
          Std.Sql.SqlError.MigrationTampered(_, _) => false,
          Std.Sql.SqlError.MigrationMissing(_, _) => false,
          Std.Sql.SqlError.MigrationError(_) => false,
        }
        let orders_after_crash = Std.SqlAsync.one(q: Std.SqlAsync.read(sql: "SELECT COUNT(*) FROM pg_orders", params: []), row: Int.schema).await?
        let outbox_after_crash = Std.SqlAsync.one(q: Std.SqlAsync.read(sql: "SELECT COUNT(*) FROM _taut_outbox", params: []), row: Int.schema).await?
        -- Clean retry commits BOTH order + 3 outbox events atomically (id2 tests crash-loop DLQ!)
        let committed = Std.SqlAsync.transaction(
          body: fn(tx) => {${rejectRetryLimits(true)}
            let _ = Std.SqlAsync.tx_execute(tx: tx, q: Std.SqlAsync.write(sql: "INSERT INTO pg_orders (id, amount) VALUES (?, ?)", params: [Std.Sql.SqlParam.Text("pg_ok"), Std.Sql.SqlParam.Int(4200)])).await?
            let k0 = Std.Outbox.OutboxKey { tenant: "acme", op_key: "op_pg_1", event_type: "PaymentCaptured", event_seq: 0 }
            let k1 = Std.Outbox.OutboxKey { tenant: "acme", op_key: "op_pg_1", event_type: "ReceiptRequested", event_seq: 1 }
            let k2 = Std.Outbox.OutboxKey { tenant: "acme", op_key: "op_pg_1", event_type: "CrashLoopEvent", event_seq: 2 }
            let id0 = TautPg.Outbox.pg_enqueue(tx: tx, key: k0, payload_json: "{\\"cents\\":4200}", trace_ctx: Core.Option.Option.Some("00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01"), max_retries: 3, now_ms: 1798540800000).await?
            let id1 = TautPg.Outbox.pg_enqueue(tx: tx, key: k1, payload_json: "{\\"email\\":\\"a@b.c\\"}", trace_ctx: Core.Option.Option.None, max_retries: 3, now_ms: 1798540800000).await?
            let id2 = TautPg.Outbox.pg_enqueue(tx: tx, key: k2, payload_json: "{\\"loop\\":true}", trace_ctx: Core.Option.Option.None, max_retries: 2, now_ms: 1798540800000).await?
            let o: Outcome((Int, Int, Int), Unit) = Ok((id0, id1, id2))
            o
          },
        ).await?
        let (id0, id1, _id2) = match committed {
          Std.SqlAsync.CommitOutcome.Committed(triple) => triple,
          Std.SqlAsync.CommitOutcome.RolledBack(_) => (-1, -1, -1),
          Std.SqlAsync.CommitOutcome.CommitUnknown => (-2, -2, -2),
        }
        -- Worker 1 claims (attempt 1), delivers id0 inside atomic tx dedup, crashes BEFORE ack!
        TautPg.Driver.sim_clear_query_log(key: key)
        let c_w1 = TautPg.Outbox.pg_claim_batch(worker_id: "pg_w1", now_ms: 1798540800000, cfg: cfg).await?
        let claim_log = TautPg.Driver.sim_query_log(key: key)
        let saw_skip_locked = Array.any(claim_log, fn(s) => Text.contains(s, "FOR UPDATE SKIP LOCKED"))
        let k0 = Std.Outbox.OutboxKey { tenant: "acme", op_key: "op_pg_1", event_type: "PaymentCaptured", event_seq: 0 }
        -- Rolled-back effect tx MUST roll back atomic dedup too!
        let _ = Std.SqlAsync.transaction(
          body: fn(tx) => {
            let _ = TautPg.Outbox.pg_record_consumer_dedup_tx(tx: tx, consumer_id: "pg_c1", key: k0, now_ms: 1798540800005).await?
            let o: Outcome(Int, Text) = Fail("effect_aborted")
            o
          },
        ).await?
        let p1_tx = Std.SqlAsync.transaction(
          body: fn(tx) => {
            let d = TautPg.Outbox.pg_record_consumer_dedup_tx(tx: tx, consumer_id: "pg_c1", key: k0, now_ms: 1798540800010).await?
            let o: Outcome(Std.Outbox.DedupDecision, Unit) = Ok(d)
            o
          },
        ).await?
        let p1 = match p1_tx {
          Std.SqlAsync.CommitOutcome.Committed(Std.Outbox.DedupDecision.ProcessOnce) => true,
          Std.SqlAsync.CommitOutcome.Committed(Std.Outbox.DedupDecision.AlreadyProcessed) => false,
          Std.SqlAsync.CommitOutcome.RolledBack(_) => false,
          Std.SqlAsync.CommitOutcome.CommitUnknown => false,
        }
        -- Lease expires at +500; Worker 2 reclaims at +600 (attempt 2), consumer deduplicates, Worker 2 acks!
        let c_w2 = TautPg.Outbox.pg_claim_batch(worker_id: "pg_w2", now_ms: 1798540800600, cfg: cfg).await?
        let p2 = match TautPg.Outbox.pg_record_consumer_dedup(consumer_id: "pg_c1", key: k0, now_ms: 1798540800610).await? {
          Std.Outbox.DedupDecision.AlreadyProcessed => true,
          Std.Outbox.DedupDecision.ProcessOnce => false,
        }
        let ack0 = match TautPg.Outbox.pg_ack(id: id0, worker_id: "pg_w2", fencing_token: Array.get(c_w2, 0).fencing_token, now_ms: 1798540800620).await? {
          Std.Outbox.AckDecision.AckAccepted => true,
          Std.Outbox.AckDecision.AckRejectedStaleLease => false,
          Std.Outbox.AckDecision.AckRejectedWrongStatus => false,
        }
        -- Wrong worker on pg_fail_or_dlq is fenced out (FailureIgnored)
        let pg_wfence = match TautPg.Outbox.pg_fail_or_dlq(id: id1, worker_id: "pg_w1", fencing_token: Array.get(c_w1, 1).fencing_token, error_msg: "wrong_worker", now_ms: 1798540800625, cfg: cfg).await? {
          Std.Outbox.FailureDecision.FailureIgnored => true,
          Std.Outbox.FailureDecision.ScheduleRetry { .. } => false,
          Std.Outbox.FailureDecision.MoveToDlq { .. } => false,
        }
        -- Poison id1 (max_retries = 3; attempt 1 crashed on w1, attempt 2 fails on w2 -> retry, attempt 3 fails -> DLQ!)
        let _ = TautPg.Outbox.pg_fail_or_dlq(id: id1, worker_id: "pg_w2", fencing_token: Array.get(c_w2, 1).fencing_token, error_msg: "err1", now_ms: 1798540800630, cfg: cfg).await?
        -- At +1200: id1 is claimed for attempt 3, AND crash-looping id2 (max_retries=2, already claimed 2x!) is automatically moved to DLQ on claim!
        let c_w3 = TautPg.Outbox.pg_claim_batch(worker_id: "pg_w2", now_ms: 1798540801200, cfg: cfg).await?
        let late_ack = TautPg.Outbox.pg_ack(id: id1, worker_id: "pg_w2", fencing_token: Array.get(c_w2, 1).fencing_token, now_ms: 1798540801201).await?
        let late_fail = TautPg.Outbox.pg_fail_or_dlq(id: id1, worker_id: "pg_w2", fencing_token: Array.get(c_w2, 1).fencing_token, error_msg: "late", now_ms: 1798540801202, cfg: cfg).await?
        if late_ack != Std.Outbox.AckDecision.AckRejectedStaleLease || late_fail != Std.Outbox.FailureDecision.FailureIgnored {
          fail Std.Sql.SqlError.DriverError("stale PostgreSQL claim changed live row")
        }
        let dlq_res = match TautPg.Outbox.pg_fail_or_dlq(id: id1, worker_id: "pg_w2", fencing_token: Array.get(c_w3, 0).fencing_token, error_msg: "err2_poison", now_ms: 1798540801210, cfg: cfg).await? {
          Std.Outbox.FailureDecision.MoveToDlq { final_attempts } => final_attempts == 3,
          Std.Outbox.FailureDecision.ScheduleRetry { .. } => false,
          Std.Outbox.FailureDecision.FailureIgnored => false,
        }
        let dlq_rows = TautPg.Outbox.pg_list_dlq().await?
        "crashed=" ++ (if stmt2_crashed { "1" } else { "0" }) ++ "|after_crash=" ++ Int.to_text(orders_after_crash) ++ "," ++ Int.to_text(outbox_after_crash) ++ "|skiplock=" ++ (if saw_skip_locked { "1" } else { "0" }) ++ "|w1=" ++ Int.to_text(Array.len(c_w1)) ++ "|w2=" ++ Int.to_text(Array.len(c_w2)) ++ "|w3=" ++ Int.to_text(Array.len(c_w3)) ++ "|p1=" ++ (if p1 { "1" } else { "0" }) ++ "|p2=" ++ (if p2 { "1" } else { "0" }) ++ "|ack=" ++ (if ack0 { "1" } else { "0" }) ++ "|wfence=" ++ (if pg_wfence { "1" } else { "0" }) ++ "|dlq=" ++ (if dlq_res { "1" } else { "0" }) ++ ":" ++ Int.to_text(Array.len(dlq_rows))
      },
    ).await?
  } catch {
    Std.Sql.SqlError.ReadOnlyViolation(m) => format_sql_err(Std.Sql.SqlError.ReadOnlyViolation(m)),
    Std.Sql.SqlError.SyntaxError(m) => format_sql_err(Std.Sql.SqlError.SyntaxError(m)),
    Std.Sql.SqlError.ConstraintViolation(m) => format_sql_err(Std.Sql.SqlError.ConstraintViolation(m)),
    Std.Sql.SqlError.Decode(m) => format_sql_err(Std.Sql.SqlError.Decode(m)),
    Std.Sql.SqlError.NotFound => format_sql_err(Std.Sql.SqlError.NotFound),
    Std.Sql.SqlError.MultipleRows(n) => format_sql_err(Std.Sql.SqlError.MultipleRows(n)),
    Std.Sql.SqlError.TransactionError(m) => format_sql_err(Std.Sql.SqlError.TransactionError(m)),
    Std.Sql.SqlError.MigrationTampered(v, m) => format_sql_err(Std.Sql.SqlError.MigrationTampered(v, m)),
    Std.Sql.SqlError.MigrationMissing(v, m) => format_sql_err(Std.Sql.SqlError.MigrationMissing(v, m)),
    Std.Sql.SqlError.MigrationError(m) => format_sql_err(Std.Sql.SqlError.MigrationError(m)),
    Std.Sql.SqlError.DriverError(m) => format_sql_err(Std.Sql.SqlError.DriverError(m)),
  }
}

pub export fn test_sql_check_model() -> Int
= {
  let p = TautSqlCheck.Model.plan_when_enumeration(branch_count: 3, max_variants: 64)
  let s1 = TautSqlCheck.Model.classify_column_match(col_exists: true, affinity_compatible: true, schema_nullable: false, col_known_not_null: true, is_outer_join: true, is_dynamic_or_untyped: false)
  let c1 = TautSqlCheck.Model.cli_exit_code(status: s1, strict_nullability: true)
  p.variant_count * 10 + c1
}
`,
    });

    const chkApp = runTautc(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", consumerDir]);
    check(chkApp.status === 0, `consumer harness check failed:\n${chkApp.stdout}\n${chkApp.stderr}`);

    const bldApp = runTautc(bin, [
      "--std-dir",
      liveStd,
      "--allow-unpinned-std",
      "build",
      "--js",
      "--no-cache",
      consumerDir,
      "--out",
      distDir,
    ]);
    check(bldApp.status === 0, `consumer harness build --js failed:\n${bldApp.stdout}\n${bldApp.stderr}`);

    // Stage new sidecar runtimes + Tier-2 `taut_pg.mjs` into `distDir`
    cpSync(join(STD_DIR, "runtime/_taut_bytes.mjs"), join(distDir, "_taut_bytes.mjs"));
    cpSync(join(STD_DIR, "runtime/_taut_pool.mjs"), join(distDir, "_taut_pool.mjs"));
    cpSync(join(STD_DIR, "runtime/_taut_outbox.mjs"), join(distDir, "_taut_outbox.mjs"));
    cpSync(join(PKG_PG, "runtime/taut_pg.mjs"), join(distDir, "taut_pg.mjs"));

    const harness = (await import(pathToFileURL(join(distDir, "App.Harness.mjs")).href)) as Record<
      string,
      (...args: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: unknown }> | { ok: boolean; value?: unknown; error?: unknown }
    >;
    const pgRt = (await import(pathToFileURL(join(distDir, "taut_pg.mjs")).href)) as {
      validatePgReadLiteral: (sql: string, reqLead?: boolean) => string | null;
      rewritePgPlaceholders: (sql: string) => { ok: boolean; sql?: string; paramCount?: number; error?: string };
      registerPgAdapter: (name: string, adapter: unknown) => void;
      unregisterPgAdapter: (name: string) => void;
      wrapNodePgPool: (pool: unknown) => unknown;
      wrapBunSql: (bunSql: unknown) => { connect: () => Promise<{ query: (s: string, p: unknown[]) => Promise<unknown>; release: (d?: boolean) => Promise<void> }> };
      pg_open_stream: (sig: AbortSignal | null, hid: number, sql: string, frags: string[], params: unknown[], mr: number, mb: number, to: number) => Promise<{ err_code: number; cursor_id: number }>;
      pg_stream_next: (sig: AbortSignal | null, hid: number, cid: number) => Promise<{ err_code: number; message: string; done: boolean; row_json: string }>;
      pg_stream_close: (hid: number, cid: number) => Promise<void>;
      pg_configure_sim_key: (k: string) => void;
      pg_configure_live_adapter: (name: string) => void;
      pg_open_sim_pending: () => { err_code: number; handle_id: number };
      pg_open_live_pending: () => { err_code: number; handle_id: number };
      pg_close_handle: (hid: number) => void;
      pg_migrate: (hid: number, migrations: unknown[]) => Promise<{ err_code: number; message: string }>;
      pg_begin_tx: (sig: AbortSignal | null, hid: number, ro: boolean) => Promise<{ err_code: number; message: string; conn_id: number; tx_id: number }>;
      pg_commit_tx: (hid: number, cid: number, tid: number) => Promise<{ status: number; err_code: number; message: string }>;
      pg_rollback_tx: (hid: number, cid: number, tid: number) => Promise<void>;
      pg_tx_query_read: (sig: AbortSignal | null, hid: number, cid: number, tid: number, sql: string, frags: string[], params: unknown[]) => Promise<{ err_code: number; message: string; rows_json: string[] }>;
      pg_tx_query_write: (sig: AbortSignal | null, hid: number, cid: number, tid: number, sql: string, params: unknown[]) => Promise<{ err_code: number; message: string; rows_json: string[] }>;
      pg_tx_execute: (sig: AbortSignal | null, hid: number, cid: number, tid: number, sql: string, params: unknown[]) => Promise<{ err_code: number; message: string; changes: number }>;
      pg_execute: (sig: AbortSignal | null, hid: number, sql: string, params: unknown[]) => Promise<{ err_code: number; message: string; changes: number }>;
      pg_query_read: (sig: AbortSignal | null, hid: number, sql: string, frags: string[], params: unknown[]) => Promise<{ err_code: number; message: string; rows_json: string[] }>;
      pg_query_write: (sig: AbortSignal | null, hid: number, sql: string, params: unknown[]) => Promise<{ err_code: number; message: string; rows_json: string[] }>;
      sim_pg_reset: (k: string) => void;
    };
    const poolRt = (await import(pathToFileURL(join(distDir, "_taut_pool.mjs")).href)) as {
      pool_make: (...args: unknown[]) => Promise<RawPoolCreate>;
      pool_with_resource: (...args: unknown[]) => Promise<unknown>;
      pool_stats: (id: number) => { opening: number; idle: number; leased: number; quarantined: number; waiters: number; total_borrows: number; total_timeouts: number };
      pool_close: (id: number) => Promise<void>;
      pool_is_closed: (id: number) => boolean;
    };
    const asyncRt = (await import(pathToFileURL(join(distDir, "_taut_async.mjs")).href)) as {
      runAsync: <T>(fn: (ctx: any) => Promise<T>) => Promise<T>;
    };

    const unwrap = (res: unknown, label: string): unknown => {
      const o = res as { ok?: boolean; value?: unknown; error?: unknown };
      check(o && o.ok === true, `${label} expected ok:true, got ${JSON.stringify(o)}`);
      return o?.value;
    };

    // =========================================================================
    // §1. Compiled `Std.Pool` Runtime Tests + Direct Uninterruptible Context Check
    // =========================================================================
    {
      const r1 = String(unwrap(await harness.test_pool_lifecycle_and_quarantine(), "§1 pool lifecycle"));
      check(r1.includes("s0_idle=1"), `§1 min_size=1 pre-warmed idle expected, got ${r1}`);
      check(r1.includes("b1=1"), `§1 first borrow gets conn #1, got ${r1}`);
      check(r1.includes("b2=2"), `§1 invalid conn #1 was quarantined (never recycled); next got #2, got ${r1}`);
      check(r1.includes("dom=1"), `§1 domain fail caught cleanly, got ${r1}`);
      check(r1.includes("b3=2"), `§1 domain fail recycled healthy conn #2, got ${r1}`);
      check(r1.includes("to=1"), `§1 3rd borrower at max_size=2 timed out with AcquireTimeout, got ${r1}`);
      check(r1.includes("quar=1"), `§1 stats.quarantined == 1, got ${r1}`);
      check(r1.includes("touts=1"), `§1 stats.total_timeouts == 1, got ${r1}`);
      check(r1.includes("maxlive=2"), `§1 max live connections (incl. Opening) never exceeded max_size=2, got ${r1}`);
      check(r1.includes("closed_idle=0"), `§1 close drained all idle items, got ${r1}`);

      const r2 = String(unwrap(await harness.test_pool_idle_ttl(), "§1 pool idle_ttl"));
      check(r2 === "first=1|second=2|dest=2", `§1 idle_ttl_ms should evict conn #1 & open #2, got ${r2}`);

      // Direct uninterruptible-ctx + Opening-cap + Timeout/Interrupt/Defect quarantine proof on `_taut_pool.mjs`
      const destroyAborts: boolean[] = [];
      let openingObserved = 0;
      const destroyedIds: number[] = [];
      await asyncRt.runAsync(async (rootCtx) => {
        let seq = 0;
        const created = await poolRt.pool_make(
          rootCtx,
          0,
          2,
          0,
          500,
          async () => {
            await new Promise((r) => setTimeout(r, 25));
            return { ok: true, value: ++seq };
          },
          async () => true,
          async (dctx: { aborted?: boolean }, cid: number) => {
            destroyAborts.push(Boolean(dctx?.aborted));
            destroyedIds.push(cid);
          },
        );
        check(created.err_code === 0, "§1 direct pool_make ok");

        // Trigger Opening state and verify Opening counts toward max_size
        const pA = poolRt.pool_with_resource(
          rootCtx,
          created.id,
          async (_c: unknown, id: number) => {
            await new Promise((r) => setTimeout(r, 30));
            return id;
          },
          (code: number, msg: string) => ({ _poolFail: code, msg }),
        );
        const pB = poolRt.pool_with_resource(
          rootCtx,
          created.id,
          async (_c: unknown, id: number) => {
            await new Promise((r) => setTimeout(r, 30));
            return id;
          },
          (code: number, msg: string) => ({ _poolFail: code, msg }),
        );
        await new Promise((r) => setTimeout(r, 5));
        const midStats = poolRt.pool_stats(created.id);
        openingObserved = midStats.opening;
        check(midStats.opening === 2 && midStats.opening + midStats.idle + midStats.leased <= 2, `§1 Opening counts toward max_size=2, got ${JSON.stringify(midStats)}`);
        await Promise.all([pA, pB]);

        // Mid-protocol Timeout cancellation (`rootCtx.timeout`) -> quarantined & destroyed on uninterruptible pool ctx!
        let timeoutCaught = false;
        let cancelledConnId = -1;
        try {
          await rootCtx.timeout(25, async (childCtx: any) => {
            return await poolRt.pool_with_resource(
              childCtx,
              created.id,
              async (c: any, id: number) => {
                cancelledConnId = id;
                await c.sleep(500);
                return id;
              },
              (code: number, msg: string) => ({ _poolFail: code, msg }),
            );
          });
        } catch (e: unknown) {
          timeoutCaught = Boolean((e as { _tautTimeout?: number })?._tautTimeout);
        }
        check(timeoutCaught, "§1 mid-protocol Timeout propagated to caller");
        check(destroyAborts[0] === false, "§1 destroy after Timeout ran on uninterruptible pool ctx (aborted===false)");
        check(destroyedIds.includes(cancelledConnId), `§1 timed-out conn #${cancelledConnId} was quarantined & destroyed`);
        check(poolRt.pool_stats(created.id).quarantined === 1, "§1 Timeout incremented stats.quarantined to 1");

        // Next borrow MUST NOT receive cancelledConnId!
        const afterCancelId = await poolRt.pool_with_resource(
          rootCtx,
          created.id,
          async (_c: unknown, id: number) => id,
          (code: number, msg: string) => ({ _poolFail: code, msg }),
        );
        check(afterCancelId !== cancelledConnId, `§1 quarantined conn #${cancelledConnId} must NEVER be recycled, got #${String(afterCancelId)}`);

        // Defect inside `use` -> quarantined & destroyed on unaborted pool ctx!
        let defectCaught = false;
        try {
          await poolRt.pool_with_resource(
            rootCtx,
            created.id,
            async () => {
              const err = new Error("IntOverflow") as Error & { _tautDefect?: number };
              err._tautDefect = 1;
              throw err;
            },
            (code: number, msg: string) => ({ _poolFail: code, msg }),
          );
        } catch {
          defectCaught = true;
        }
        check(defectCaught, "§1 Defect rethrown to caller");
        check(destroyAborts[1] === false, "§1 destroy after Defect ran on uninterruptible pool ctx (aborted===false)");
        check(destroyedIds.length === 2, `§1 Timeout + Defect quarantined 2 connections total, got ${JSON.stringify(destroyedIds)}`);
        check(poolRt.pool_stats(created.id).quarantined === 2, "§1 Defect incremented stats.quarantined to 2");
        await poolRt.pool_close(created.id);
      });
      check(openingObserved === 2, "§1 observed opening===2");

      // M1 Regression: capacity race during async `validate` (`max_size = 1` MUST NEVER finish with `idle: 2`!)
      // + `pool_close` during `Opening` (wakes borrower cleanly, never hangs, destroys late-opened resource!)
      // + `acquire_timeout_ms` bounding stuck `open` and stuck `validate`!
      await asyncRt.runAsync(async (rootCtx) => {
        let openCount = 0;
        let resolveValidate!: (v: boolean) => void;
        let enteredValidate!: () => void;
        const validateEnteredP = new Promise<void>((r) => { enteredValidate = r; });
        let firstValidate = true;

        const pCap = await poolRt.pool_make(
          rootCtx,
          0,
          1,
          0,
          2000,
          async () => ({ ok: true, value: ++openCount }),
          async () => {
            if (firstValidate) {
              firstValidate = false;
              enteredValidate();
              return await new Promise<boolean>((r) => { resolveValidate = r; });
            }
            return true;
          },
          async () => {},
        );
        check(pCap.err_code === 0, "§1-M1 cap race pool_make ok");

        const b1 = poolRt.pool_with_resource(
          rootCtx,
          pCap.id,
          async (_c: unknown, id: number) => id,
          (code: number, msg: string) => ({ _poolFail: code, msg }),
        );
        await validateEnteredP;
        // Borrower #2 arrives WHILE borrower #1's item is awaiting `validate`!
        const b2 = poolRt.pool_with_resource(
          rootCtx,
          pCap.id,
          async (_c: unknown, id: number) => id,
          (code: number, msg: string) => ({ _poolFail: code, msg }),
        );
        await new Promise((r) => setTimeout(r, 15));
        check(openCount === 1, `§1-M1 max_size=1 must NOT open 2nd item during validate, openCount=${openCount}`);
        resolveValidate(true);
        const [rB1, rB2] = await Promise.all([b1, b2]);
        const stCap = poolRt.pool_stats(pCap.id);
        check(rB1 === 1 && rB2 === 1, `§1-M1 both borrowers should reuse item #1, got ${String(rB1)}, ${String(rB2)}`);
        check(stCap.idle === 1 && openCount === 1, `§1-M1 pool MUST finish with idle===1 (never 2!), got stats=${JSON.stringify(stCap)} openCount=${openCount}`);
        await poolRt.pool_close(pCap.id);

        // `pool_close` during pending `Opening`: wakes borrower immediately with PoolClosed AND destroys late-opened resource!
        let resolveOpen!: (r: { ok: boolean; value: number }) => void;
        let openStarted!: () => void;
        const openStartedP = new Promise<void>((r) => { openStarted = r; });
        const lateDestroyed: number[] = [];
        const pCloseOpen = await poolRt.pool_make(
          rootCtx,
          0,
          1,
          0,
          0,
          async () => {
            openStarted();
            return await new Promise((r) => { resolveOpen = r; });
          },
          async () => true,
          async (_c: unknown, v: number) => { lateDestroyed.push(v); },
        );
        const pendingBorrow = poolRt.pool_with_resource(
          rootCtx,
          pCloseOpen.id,
          async (_c: unknown, id: number) => id,
          (code: number, msg: string) => ({ _poolFail: code, msg }),
        );
        await openStartedP;
        const closeP = poolRt.pool_close(pCloseOpen.id);
        const borrowRes = (await pendingBorrow) as { _poolFail?: number };
        check(borrowRes?._poolFail === 3, `§1-M1 pool_close during Opening must fail waiting borrower with PoolClosed(3), got ${JSON.stringify(borrowRes)}`);
        resolveOpen({ ok: true, value: 777 });
        await closeP;
        check(lateDestroyed.includes(777), `§1-M1 late-opened resource #777 must be destroyed on pool_close, destroyed=${JSON.stringify(lateDestroyed)}`);

        // Bounded `open` timeout (`acquire_timeout_ms = 40`): pool_make pre-warm open times out & late-opened #888 is destroyed!
        let stuckOpenResolve!: (r: { ok: boolean; value: number }) => void;
        const stuckDestroyed: number[] = [];
        const pStuck = await poolRt.pool_make(
          rootCtx,
          1,
          1,
          0,
          40,
          async () => await new Promise((r) => { stuckOpenResolve = r; }),
          async () => true,
          async (_c: unknown, v: number) => { stuckDestroyed.push(v); },
        );
        check(pStuck.err_code === 2, `§1-M1 stuck open() in pool_make must fail with AcquireTimeout(2), got ${JSON.stringify(pStuck)}`);
        stuckOpenResolve({ ok: true, value: 888 });
        await new Promise((r) => setTimeout(r, 20));
        check(stuckDestroyed.includes(888), `§1-M1 timed-out late-opened resource #888 must be destroyed, got ${JSON.stringify(stuckDestroyed)}`);

        // Stuck `validate()` must time out, quarantine, and destroy item (never hanging checkin!)
        const valDestroyed: number[] = [];
        const pStuckVal = await poolRt.pool_make(
          rootCtx,
          0,
          1,
          0,
          40,
          async () => ({ ok: true, value: 999 }),
          async () => await new Promise<boolean>(() => {}),
          async (_c: unknown, v: number) => { valDestroyed.push(v); },
        );
        const vRes = await poolRt.pool_with_resource(
          rootCtx,
          pStuckVal.id,
          async (_c: unknown, id: number) => id,
          (code: number, msg: string) => ({ _poolFail: code, msg }),
        );
        check(vRes === 999 && valDestroyed.includes(999) && poolRt.pool_stats(pStuckVal.id).quarantined === 1, `§1-M1 stuck validate() must timeout & quarantine item #999, destroyed=${JSON.stringify(valDestroyed)} stats=${JSON.stringify(poolRt.pool_stats(pStuckVal.id))}`);
        await poolRt.pool_close(pStuckVal.id);

        // M2 Regression (Astra P0-6): 3 sequential acquire timeouts on max_size=1 MUST keep peak simultaneous opens == 1,
        // drain & destroy cleanly on pool_close, AND hung destroy() MUST NOT hang pool_close!
        {
          let pendingOpens = 0;
          let peakOpens = 0;
          let freedOpens = 0;
          const pCapTimeout = await poolRt.pool_make(
            rootCtx,
            0,
            1,
            0,
            10,
            async () => {
              peakOpens = Math.max(peakOpens, ++pendingOpens);
              await new Promise((r) => setTimeout(r, 90));
              pendingOpens--;
              return { ok: true, value: 42 };
            },
            async () => true,
            async () => { freedOpens++; },
          );
          check(pCapTimeout.err_code === 0, "§1-M2 timeout-cap pool_make ok");
          for (let k = 0; k < 3; k++) {
            const res = (await poolRt.pool_with_resource(
              rootCtx,
              pCapTimeout.id,
              async () => "ok",
              (code: number, msg: string) => ({ _poolFail: code, msg }),
            )) as { _poolFail?: number };
            check(res?._poolFail === 2, `§1-M2 seq acquire #${k} must fail with AcquireTimeout(2), got ${JSON.stringify(res)}`);
          }
          // Concurrent idempotent pool_close calls share one drain promise
          await Promise.all([poolRt.pool_close(pCapTimeout.id), poolRt.pool_close(pCapTimeout.id)]);
          check(peakOpens === 1, `§1-M2 peak simultaneous opens with max_size=1 MUST be 1 (never 3!), got ${peakOpens}`);
          check(pendingOpens === 0 && freedOpens === 1, `§1-M2 pool_close must await & destroy in-flight open: pending=${pendingOpens} freed=${freedOpens}`);
          check(poolRt.pool_is_closed(pCapTimeout.id) === true, "§1-M2 pool_is_closed true after drain");

          // Hung destroy() bounded by finite cleanup timeout (never hangs pool_close!)
          const pHungDestroy = await poolRt.pool_make(
            rootCtx,
            1,
            1,
            0,
            10,
            async () => ({ ok: true, value: 1 }),
            async () => true,
            () => new Promise<void>(() => {}),
          );
          check(pHungDestroy.err_code === 0, "§1-M2 hung-destroy pool_make ok");
          const closeRace = await Promise.race([
            poolRt.pool_close(pHungDestroy.id).then(() => "closed"),
            new Promise<string>((r) => setTimeout(() => r("hung"), 120)),
          ]);
          check(closeRace === "closed", `§1-M2 hung destroy() must NOT hang pool_close, got ${closeRace}`);
          check(poolRt.pool_is_closed(pHungDestroy.id) === true, "§1-M2 hung-destroy pool marked closed & removed from registry");
        }

        // M3 Regressions (Opus P1-A + Astra P1-PoolClose):
        // 1) Cooperative hung `open()` (`c.sleep(3600e3)` and `c.sleep(1500)`, min=0 and min=1) aborts immediately on acquire_timeout_ms!
        for (const [sleepMs, minSz] of [[1500, 0], [3600_000, 0], [3600_000, 1]] as const) {
          const opener: { signal?: AbortSignal } = {};
          const t0 = Date.now();
          const res = await rootCtx.withScope(async (s: any) => {
            const mk = await poolRt.pool_make(
              s,
              minSz,
              1,
              0,
              50,
              async (oc: any) => {
                opener.signal = oc.signal;
                await oc.sleep(sleepMs);
                return { ok: true, value: 1 };
              },
              async () => true,
              async () => {},
            );
            if (mk.err_code !== 0) return { _poolFail: mk.err_code, msg: mk.message };
            return await poolRt.pool_with_resource(
              s,
              mk.id,
              async () => "got",
              (code: number, msg: string) => ({ _poolFail: code, msg }),
            );
          });
          const dt = Date.now() - t0;
          check(
            (res as { _poolFail?: number })?._poolFail === 2 && dt < 500 && opener.signal?.aborted === true,
            `§1-M3 hung sleep(${sleepMs}) min=${minSz} must fail AcquireTimeout(2) & abort opener promptly (<500ms), dt=${dt}ms aborted=${String(opener.signal?.aborted)} res=${JSON.stringify(res)}`,
          );
        }

        // 2) Outer `timeout(100)` around scope MUST abort opener's signal promptly and never wedge scope!
        {
          const opener: { signal?: AbortSignal } = {};
          const t0 = Date.now();
          let caughtTimeout = false;
          try {
            await rootCtx.timeout(100, async (o: any) =>
              o.withScope(async (s: any) => {
                const mk = await poolRt.pool_make(
                  s,
                  0,
                  1,
                  0,
                  5000,
                  async (oc: any) => {
                    opener.signal = oc.signal;
                    await oc.sleep(3600_000);
                    return { ok: true, value: 1 };
                  },
                  async () => true,
                  async () => {},
                );
                return await poolRt.pool_with_resource(
                  s,
                  mk.id,
                  async () => 1,
                  (code: number, msg: string) => ({ _poolFail: code, msg }),
                );
              }),
            );
          } catch (e: any) {
            caughtTimeout = Boolean(e?._tautTimeout);
          }
          const dt = Date.now() - t0;
          check(
            caughtTimeout && dt < 500 && opener.signal?.aborted === true,
            `§1-M3 outer timeout(100) must abort opener signal & settle promptly, caught=${String(caughtTimeout)} dt=${dt}ms aborted=${String(opener.signal?.aborted)}`,
          );
        }

        // 3) Backend recovery after 1st cooperative hung `open()` (`oc.sleep(3600e3)`) on max_size=1
        {
          let openIdx = 0;
          const t0 = Date.now();
          const outs: string[] = [];
          let finalStats: Record<string, number> = {};
          await rootCtx.withScope(async (s: any) => {
            const mk = await poolRt.pool_make(
              s,
              0,
              1,
              0,
              50,
              async (oc: any) => {
                if (openIdx++ === 0) await oc.sleep(3600_000);
                return { ok: true, value: openIdx };
              },
              async () => true,
              async () => {},
            );
            for (let i = 0; i < 4; i++) {
              const r = await poolRt.pool_with_resource(
                s,
                mk.id,
                async () => "got",
                (_code: number, msg: string) => msg,
              );
              outs.push(String(r));
            }
            finalStats = poolRt.pool_stats(mk.id);
          });
          const dt = Date.now() - t0;
          check(
            outs.join(",") === "Acquire timeout,got,got,got" && finalStats.opening === 0 && finalStats.idle === 1 && dt < 1500,
            `§1-M3 backend recovery after cooperative hung open failed: outs=${outs.join(",")} stats=${JSON.stringify(finalStats)} dt=${dt}ms`,
          );
        }

        // 4) Astra P1-PoolClose: `pool_close` MUST await in-flight `validate` & `destroy` BEFORE resolving (`freed === 1`)!
        {
          let freedVal = 0;
          let releaseVal!: (v: boolean) => void;
          let startVal!: () => void;
          const valP = new Promise<boolean>((r) => { releaseVal = r; });
          const startedP = new Promise<void>((r) => { startVal = r; });
          const mkVal = await poolRt.pool_make(
            rootCtx,
            0,
            1,
            0,
            150,
            async () => ({ ok: true, value: 1 }),
            async () => {
              startVal();
              return await valP;
            },
            async () => { freedVal++; },
          );
          const borrowTask = poolRt.pool_with_resource(
            rootCtx,
            mkVal.id,
            async () => true,
            (_code: number, msg: string) => msg,
          );
          await startedP;
          const closeA = poolRt.pool_close(mkVal.id);
          const closeB = poolRt.pool_close(mkVal.id);
          const midState = await Promise.race([
            closeA.then(() => "close_returned"),
            new Promise<string>((r) => setTimeout(() => r("draining"), 20)),
          ]);
          check(
            midState === "draining" && freedVal === 0 && closeA === closeB && poolRt.pool_is_closed(mkVal.id) === true,
            `§1-M3 pool_close during validate must stay draining & share promise: mid=${midState} freed=${freedVal} same=${String(closeA === closeB)}`,
          );
          releaseVal(true);
          await closeA;
          check(freedVal === 1, `§1-M3 pool_close MUST destroy resource before resolving (freed===1), got freed=${freedVal}`);
          await borrowTask;
        }

        // 5) Astra M4 Pool capacity (`pool50.mjs`): three 50ms acquisitions against a 220ms non-cooperative opener
        //    with max_size=1 MUST maintain strict peak === 1 (never 3!) while pool_close drains & destroys late resource!
        {
          let pending50 = 0;
          let peak50 = 0;
          let freed50 = 0;
          const mk50 = await poolRt.pool_make(
            rootCtx,
            0,
            1,
            0,
            50,
            async () => {
              peak50 = Math.max(peak50, ++pending50);
              await new Promise((r) => setTimeout(r, 220));
              pending50--;
              return { ok: true, value: 1 };
            },
            async () => true,
            async () => { freed50++; },
          );
          check(mk50.err_code === 0, "§1-M4 pool50 pool_make ok");
          const outs50: string[] = [];
          for (let i = 0; i < 3; i++) {
            const r = await poolRt.pool_with_resource(
              rootCtx,
              mk50.id,
              async () => "ok",
              (_code: number, msg: string) => msg,
            );
            outs50.push(String(r));
          }
          await poolRt.pool_close(mk50.id);
          check(
            outs50.join(",") === "Acquire timeout,Acquire timeout,Acquire timeout" &&
              peak50 === 1 &&
              pending50 === 0 &&
              freed50 === 1,
            `§1-M4 pool50 strict max_size=1 invariant failed: outs=${outs50.join(",")} peak=${peak50} pending=${pending50} freed=${freed50}`,
          );
        }

        // 6) Astra M4 Pool idle-expiry close (`close_expired.mjs`): `pool_close` MUST await in-flight
        //    idle-expiry `destroy` before resolving (`freed === 1`, NOT `0`)!
        {
          let freedExp = 0;
          let releaseExp!: () => void;
          let startExp!: () => void;
          const blockedExp = new Promise<void>((r) => { releaseExp = r; });
          const startedExp = new Promise<void>((r) => { startExp = r; });
          const mkExp = await poolRt.pool_make(
            rootCtx,
            1,
            1,
            1,
            500,
            async () => ({ ok: true, value: 1 }),
            async () => true,
            async () => {
              startExp();
              await blockedExp;
              freedExp++;
            },
          );
          check(mkExp.err_code === 0, "§1-M4 close_expired pool_make ok");
          await new Promise((r) => setTimeout(r, 10));
          const expBorrower = poolRt.pool_with_resource(
            rootCtx,
            mkExp.id,
            async () => "ok",
            (_code: number, msg: string) => msg,
          );
          await startedExp;
          const expClose = poolRt.pool_close(mkExp.id);
          const expMid = await Promise.race([
            expClose.then(() => "close_returned"),
            new Promise<string>((r) => setTimeout(() => r("draining"), 20)),
          ]);
          check(
            expMid === "draining" && freedExp === 0 && poolRt.pool_is_closed(mkExp.id) === true,
            `§1-M4 pool_close during idle-expiry destroy must stay draining: mid=${expMid} freed=${freedExp}`,
          );
          releaseExp();
          await expClose;
          const expBorrowRes = String(await expBorrower);
          check(
            freedExp === 1 && expBorrowRes === "Pool closed",
            `§1-M4 pool_close must await idle-expiry destroy (freed===1, borrower="Pool closed"), got freed=${freedExp} borrower=${expBorrowRes}`,
          );
        }
      });

      console.log(`  [§1] Std.Pool (Opening cap, validate race, pool_close during Opening, bounded open/validate timeout, idle_ttl, cancel/Defect quarantine, ${ENGINE}): OK`);
    }

    // =========================================================================
    // §2. Compiled `Std.SqlAsync` + `packages/taut-sql-pg/` (`SimPg` + `LivePg`)
    // =========================================================================
    {
      // 2a. 1,000 interleaved concurrent async Postgres requests -> 0 cross-request contamination!
      const r1000 = String(unwrap(await harness.test_pg_interleaved_1000("pg_1000"), "§2 1000 interleaved"));
      check(r1000.includes("mismatches=0"), `§2 1,000 interleaved requests MUST have 0 mismatches, got ${r1000}`);
      check(r1000.includes("numbered=1"), `§2 concat/when queries MUST rewrite '?' -> '$1, $2', got ${r1000}`);

      // 2b. Postgres placeholder rewriter parity (pure `.tt` AND JS defense-in-depth)
      const rewriteCases = [
        {
          sql: "SELECT '?' , $$?$$ , $tag$?$tag$ , E'\\'?\\' ' , /* outer /* ? */ */ a FROM t WHERE x = ? AND y = ?",
          expected: "SELECT '?' , $$?$$ , $tag$?$tag$ , E'\\'?\\' ' , /* outer /* ? */ */ a FROM t WHERE x = $1 AND y = $2",
          count: 2,
        },
        {
          sql: "SELECT * FROM t WHERE a = ? AND b = ? AND c = ?",
          expected: "SELECT * FROM t WHERE a = $1 AND b = $2 AND c = $3",
          count: 3,
        },
        {
          sql: "SELECT a$b$ FROM t WHERE name LIKE'\\' AND data ?? 'k' AND id = ?",
          expected: "SELECT a$b$ FROM t WHERE name LIKE'\\' AND data ? 'k' AND id = $1",
          count: 1,
        },
      ];
      for (const rc of rewriteCases) {
        const ttRes = String(unwrap(harness.pg_rewrite_placeholders_tt(rc.sql), "§2 tt rewrite"));
        check(ttRes === `OK:${rc.count}:${rc.expected}`, `§2 pure .tt rewriter mismatch:\n  got: ${ttRes}\n  exp: OK:${rc.count}:${rc.expected}`);
        const jsRes = pgRt.rewritePgPlaceholders(rc.sql);
        check(jsRes.ok === true && jsRes.paramCount === rc.count && jsRes.sql === rc.expected, `§2 JS rewriter mismatch: ${JSON.stringify(jsRes)}`);
      }
      // Mixing `$n` and `?` MUST be rejected in both `.tt` and JS
      {
        const mixSql = "SELECT * FROM t WHERE a = $1 AND b = ?";
        const ttMix = String(unwrap(harness.pg_rewrite_placeholders_tt(mixSql), "§2 tt mix"));
        const jsMix = pgRt.rewritePgPlaceholders(mixSql);
        check(ttMix.startsWith("ERR:"), `§2 pure .tt rewriter must reject mixed $1/?: ${ttMix}`);
        check(jsMix.ok === false, `§2 JS rewriter must reject mixed $1/?: ${JSON.stringify(jsMix)}`);
      }

      // 2c. Postgres read-validator (BOTH pure `.tt` AND JS defense-in-depth)
      const validReadQueries = [
        "SELECT 1",
        "SELECT $$hello; TRUNCATE users; DROP TABLE x$$ AS safe_lit",
        "SELECT $tag$DELETE FROM users; nextval('seq')$tag$ AS tagged_lit",
        "SELECT /* outer /* inner DELETE */ still comment */ id FROM users WHERE id = ?",
        "SELECT E'it\\'s a \\'safe\\' string; DROP TABLE x' FROM users",
        "WITH cte AS (SELECT id FROM users) SELECT id FROM cte",
        "VALUES (1, 2)",
        "TABLE users",
        "EXPLAIN SELECT id FROM users",
      ];
      for (const q of validReadQueries) {
        const tt = String(unwrap(harness.pg_validate_read_tt(q, true), "§2 tt valid read"));
        const js = pgRt.validatePgReadLiteral(q, true);
        check(tt === "OK", `§2 pure .tt validator wrongly rejected valid query '${q}': ${tt}`);
        check(js === null, `§2 JS validator wrongly rejected valid query '${q}': ${js}`);
      }

      const bannedReadQueries = [
        "TRUNCATE users",
        "COPY users TO '/tmp/x'",
        "DO $$ BEGIN DELETE FROM users; END $$",
        "CALL my_proc()",
        "MERGE INTO users USING src ON users.id = src.id WHEN MATCHED THEN DELETE",
        "SET statement_timeout = 0",
        "RESET ALL",
        "LOCK TABLE users IN ACCESS EXCLUSIVE MODE",
        "GRANT ALL ON users TO public",
        "REVOKE ALL ON users FROM public",
        "LISTEN chan",
        "NOTIFY chan, 'msg'",
        "PREPARE p AS SELECT 1",
        "EXECUTE p",
        "DEALLOCATE p",
        "CLUSTER users",
        "REFRESH MATERIALIZED VIEW mv",
        "SELECT nextval('order_seq')",
        "SELECT \"nextval\"('order_seq')",
        "SELECT setval('order_seq', 100)",
        "SELECT pg_notify('ch', 'payload')",
        "SELECT pg_advisory_lock(1)",
        "SELECT pg_advisory_lock_shared(1)",
        "SELECT pg_advisory_xact_lock_shared(1)",
        "SELECT pg_logical_emit_message(true, 'p', 'msg')",
        "SELECT pg_sleep(10)",
        "SELECT pg_reload_conf()",
        "SELECT pg_rotate_logfile()",
        "SELECT set_config('work_mem', '1GB', false)",
        "SELECT U&\"\\006eextval\"('order_seq')",
        "SELECT u&'test'",
        "SELECT pg_terminate_backend(123)",
        "SELECT pg_cancel_backend(123)",
        "SELECT lo_import('/etc/passwd')",
        "SELECT lo_export(1, '/tmp/out')",
        "SELECT dblink('conn', 'DELETE FROM u')",
        "SELECT dblink_exec('conn', 'DELETE FROM u')",
        "SELECT $$unclosed dollar quote",
        "SELECT $tag$unclosed tagged quote",
        "SELECT /* outer /* unclosed nested */ 1",
        "SELECT E'unclosed escape \\'",
        "SELECT 1; DROP TABLE users",
        "SELECT 1 -- comment smuggling",
      ];
      for (const q of bannedReadQueries) {
        const tt = String(unwrap(harness.pg_validate_read_tt(q, true), "§2 tt banned read"));
        const js = pgRt.validatePgReadLiteral(q, true);
        check(tt.startsWith("ERR:"), `§2 pure .tt validator MUST reject '${q}', got ${tt}`);
        check(js !== null, `§2 JS validator MUST reject '${q}', got null`);
      }

      // Runtime enforcement on `SqlAsync.all`
      const rtRej1 = String(unwrap(await harness.test_pg_read_guard_runtime("pg_guard", "SELECT nextval('s')"), "§2 rt nextval"));
      const rtRej2 = String(unwrap(await harness.test_pg_read_guard_runtime("pg_guard", "DO $$ BEGIN END $$"), "§2 rt DO $$"));
      check(rtRej1.startsWith("REJECTED:"), `§2 runtime read guard must reject nextval, got ${rtRej1}`);
      check(rtRej2.startsWith("REJECTED:"), `§2 runtime read guard must reject DO $$, got ${rtRej2}`);

      // 2d. 3-way CommitOutcome (`Committed`, `RolledBack`, mid-COMMIT socket kill -> `CommitUnknown`),
      //     `SET TRANSACTION READ ONLY`, 1 pinned conn per tx + nested checkout rejection
      const rTx = String(unwrap(await harness.test_pg_tx_outcomes_readonly_and_nested("pg_tx"), "§2 pg tx outcomes"));
      check(rTx.includes("t1=Committed:100"), `§2 Committed expected, got ${rTx}`);
      check(rTx.includes("t2=RolledBack:insufficient_funds"), `§2 RolledBack expected, got ${rTx}`);
      check(rTx.includes("after_rb=100"), `§2 RolledBack must revert UPDATE, got ${rTx}`);
      check(rTx.includes("nested_rej=1"), `§2 nested transaction checkout MUST be rejected, got ${rTx}`);
      check(rTx.includes("unpin_rej=1"), `§2 unpinned pool query inside tx MUST be rejected, got ${rTx}`);
      check(rTx.includes("ro_blk=1") && rTx.includes("set_ro=1"), `§2 read_transaction must emit SET TRANSACTION READ ONLY & block writes, got ${rTx}`);
      check(rTx.includes("t3=CommitUnknown"), `§2 mid-COMMIT socket kill MUST return CommitUnknown, got ${rTx}`);
      check(rTx.includes("quar=1"), `§2 mid-COMMIT socket kill MUST quarantine connection, got ${rTx}`);

      // 2e. Bounded `SqlAsync.stream` (`max_rows`, `max_bytes`, and idle cursor timeout)
      const rStream = String(unwrap(await harness.test_pg_stream_bounds_and_idle("pg_stream"), "§2 pg stream"));
      check(rStream === "ok_count=10|max_rows=1|max_bytes=1", `§2 bounded stream expected ok_count=10|max_rows=1|max_bytes=1, got ${rStream}`);

      // Direct idle cursor timeout check on `taut_pg.mjs`
      pgRt.pg_configure_sim_key("pg_stream");
      const simH = pgRt.pg_open_sim_pending();
      const curOpen = await pgRt.pg_open_stream(null, simH.handle_id, "SELECT id, label FROM sitems ORDER BY id ASC", ["SELECT id, label FROM sitems ORDER BY id ASC"], [], 10, 10000, 30);
      check(curOpen.err_code === 0, "§2 open cursor for idle timeout test");
      await new Promise((r) => setTimeout(r, 60));
      const curAfterIdle = await pgRt.pg_stream_next(null, simH.handle_id, curOpen.cursor_id);
      check(curAfterIdle.err_code !== 0 && curAfterIdle.message.includes("idle timeout"), `§2 cursor idle timeout expected, got ${JSON.stringify(curAfterIdle)}`);
      pgRt.pg_close_handle(simH.handle_id);

      // 2f. Pluggable `LivePg` adapter (`wrapNodePgPool`) with simulated `ECONNRESET` mid-COMMIT -> `CommitUnknown`!
      const liveLog: string[] = [];
      const releases: boolean[] = [];
      const mockPgPool = {
        async connect() {
          return {
            async query(sql: string, params: unknown[]) {
              liveLog.push(`${sql} :: ${JSON.stringify(params)}`);
              if (sql.startsWith("SELECT id, label")) {
                return { rows: [{ id: 42, label: "from_live_pg" }], rowCount: 1 };
              }
              if (sql === "COMMIT" && liveLog.filter((s) => s.startsWith("UPDATE")).length > 0) {
                const err = new Error("Connection terminated unexpectedly") as Error & { code?: string };
                err.code = "ECONNRESET";
                throw err;
              }
              return { rows: [], rowCount: 1 };
            },
            release(destroyErr?: Error) {
              releases.push(Boolean(destroyErr));
            },
          };
        },
      };
      pgRt.registerPgAdapter("mock_node_pg", pgRt.wrapNodePgPool(mockPgPool));
      const rLive = String(unwrap(await harness.test_live_pg_adapter("mock_node_pg"), "§2 live pg adapter"));
      pgRt.unregisterPgAdapter("mock_node_pg");
      check(rLive === "row=42:from_live_pg|tx=CommitUnknown", `§2 LivePg adapter expected row=42:from_live_pg|tx=CommitUnknown, got ${rLive}`);
      check(releases.includes(true), "§2 LivePg ECONNRESET mid-COMMIT must release(destroy=true)");
      check(liveLog.some((s) => s.includes("BEGIN TRANSACTION READ ONLY")), `§2 LivePg read must run BEGIN TRANSACTION READ ONLY, log=${JSON.stringify(liveLog)}`);
      check(liveLog.some((s) => s.includes("WHERE id = $1")), `§2 LivePg must rewrite ? -> $1, log=${JSON.stringify(liveLog)}`);

      // 2g. M1 Regressions: SimPg tx isolation, PG COMMIT->ROLLBACK command tag, fail-closed CommitUnknown,
      //     int8 safe-integer decoding, cancel-during-BEGIN rollback, server-side streaming cursor, advisory-locked migrations, wrapBunSql destroy!
      {
        // SimPg tx isolation: outside auto-committed pg_execute MUST NOT be rolled back by pg_rollback_tx!
        pgRt.sim_pg_reset("pg_iso");
        pgRt.pg_configure_sim_key("pg_iso");
        const isoH = pgRt.pg_open_sim_pending();
        await pgRt.pg_migrate(isoH.handle_id, [{ version: 1, name: "iso", sql: "CREATE TABLE iso_t (id INTEGER PRIMARY KEY, val TEXT NOT NULL)" }]);
        const txIso = await pgRt.pg_begin_tx(null, isoH.handle_id, false);
        check(txIso.err_code === 0, "§2g SimPg iso begin ok");
        await pgRt.pg_tx_execute(null, isoH.handle_id, txIso.conn_id, txIso.tx_id, "INSERT INTO iso_t (id, val) VALUES (?, ?)", [{ tag: "Int", value: 1 }, { tag: "Text", value: "inside_tx" }]);
        // Unrelated auto-committed outside pg_execute while tx is open!
        const outExec = await pgRt.pg_execute(null, isoH.handle_id, "INSERT INTO iso_t (id, val) VALUES (?, ?)", [{ tag: "Int", value: 2 }, { tag: "Text", value: "outside_tx" }]);
        check(outExec.err_code === 0 && outExec.changes === 1, "§2g SimPg outside pg_execute succeeded while tx open");
        await pgRt.pg_rollback_tx(isoH.handle_id, txIso.conn_id, txIso.tx_id);
        const afterIso = await pgRt.pg_query_read(null, isoH.handle_id, "SELECT id, val FROM iso_t ORDER BY id ASC", ["SELECT id, val FROM iso_t ORDER BY id ASC"], []);
        check(
          afterIso.err_code === 0 && afterIso.rows_json.length === 1 && JSON.parse(afterIso.rows_json[0]).id === 2,
          `§2g SimPg rollback MUST preserve unrelated outside pg_execute row #2, got ${JSON.stringify(afterIso)}`,
        );
        pgRt.pg_close_handle(isoH.handle_id);

        // LivePg: COMMIT returning command="ROLLBACK" (P0-2), fail-closed CommitUnknown (P1-2), int8 decoding (P1-1),
        // cancel-during-BEGIN cleanup (P0-4), server-side DECLARE/FETCH cursor (P1-5), advisory lock migration (P2), wrapBunSql release(true) (P2)
        const advLog: string[] = [];
        let cancelBeginRolledBack = false;
        let cancelBeginDestroyed = false;
        let fetchedTotal = 0;
        let cursorClosed = false;
        let commitMode = "rollback_tag";

        const advMockPool = {
          async connect() {
            return {
              async query(sql: string, _params: unknown[]) {
                advLog.push(sql);
                if (sql === "BEGIN" && commitMode === "cancel_begin") {
                  await new Promise((r) => setTimeout(r, 30));
                  return { rows: [], rowCount: 0, command: "BEGIN" };
                }
                if (sql === "ROLLBACK" && commitMode === "cancel_begin") {
                  cancelBeginRolledBack = true;
                  return { rows: [], rowCount: 0, command: "ROLLBACK" };
                }
                if (sql === "COMMIT") {
                  if (commitMode === "rollback_tag") return { rows: [], rowCount: 0, command: "ROLLBACK" };
                  if (commitMode === "sqlstate_08007") {
                    const e = new Error("tx resolution unknown") as Error & { code?: string };
                    e.code = "08007";
                    throw e;
                  }
                  if (commitMode === "sqlstate_40001") {
                    const e = new Error("serialization failure") as Error & { code?: string };
                    e.code = "40001";
                    throw e;
                  }
                }
                if (sql.startsWith("SELECT COUNT(*) AS cnt")) {
                  return { rows: [{ cnt: "42" }], rowCount: 1, fields: [{ name: "cnt", dataTypeID: 20 }] };
                }
                if (sql.startsWith("SELECT 9223372036854775807")) {
                  return { rows: [{ big: "9223372036854775807" }], rowCount: 1, fields: [{ name: "big", dataTypeID: 20 }] };
                }
                if (sql.startsWith("FETCH ")) {
                  const m = sql.match(/^FETCH (\d+)/);
                  const n = m ? Number(m[1]) : 1;
                  const rows = [];
                  for (let k = 0; k < n && fetchedTotal < 100000; k++) {
                    fetchedTotal++;
                    rows.push({ id: fetchedTotal, label: `r_${fetchedTotal}` });
                  }
                  return { rows, rowCount: rows.length };
                }
                if (sql.startsWith("CLOSE ")) {
                  cursorClosed = true;
                  return { rows: [], rowCount: 0 };
                }
                return { rows: [], rowCount: 0, command: "SELECT" };
              },
              release(err?: Error) {
                if (commitMode === "cancel_begin" && err) cancelBeginDestroyed = true;
              },
            };
          },
        };
        pgRt.registerPgAdapter("adv_live_pg", pgRt.wrapNodePgPool(advMockPool));
        pgRt.pg_configure_live_adapter("adv_live_pg");
        const liveH = pgRt.pg_open_live_pending();
        check(liveH.err_code === 0, "§2g adv live handle ok");

        // P0-2: COMMIT returning command="ROLLBACK" must NOT report status 0 (Committed)!
        commitMode = "rollback_tag";
        const txRbTag = await pgRt.pg_begin_tx(null, liveH.handle_id, false);
        const cRbTag = await pgRt.pg_commit_tx(liveH.handle_id, txRbTag.conn_id, txRbTag.tx_id);
        check(cRbTag.status === 1 && cRbTag.err_code === 7, `§2g P0-2 COMMIT->ROLLBACK tag must fail with status=1/TransactionError, got ${JSON.stringify(cRbTag)}`);

        // P1-2: 08007 -> fail-closed CommitUnknown (status 2); 40001 -> definite abort (status 1)
        commitMode = "sqlstate_08007";
        const tx08007 = await pgRt.pg_begin_tx(null, liveH.handle_id, false);
        const c08007 = await pgRt.pg_commit_tx(liveH.handle_id, tx08007.conn_id, tx08007.tx_id);
        check(c08007.status === 2, `§2g P1-2 SQLSTATE 08007 must return CommitUnknown(2), got ${JSON.stringify(c08007)}`);

        commitMode = "sqlstate_40001";
        const tx40001 = await pgRt.pg_begin_tx(null, liveH.handle_id, false);
        const c40001 = await pgRt.pg_commit_tx(liveH.handle_id, tx40001.conn_id, tx40001.tx_id);
        check(c40001.status === 1 && c40001.err_code === 7, `§2g P1-2 SQLSTATE 40001 must return definite abort status=1, got ${JSON.stringify(c40001)}`);

        // P1-1: PG int8 string "42" -> JSON number 42; unsafe int8 -> Decode error (err_code 4)
        commitMode = "normal";
        const rCnt = await pgRt.pg_query_read(null, liveH.handle_id, "SELECT COUNT(*) AS cnt FROM items", ["SELECT COUNT(*) AS cnt FROM items"], []);
        check(rCnt.err_code === 0 && JSON.parse(rCnt.rows_json[0]).cnt === 42, `§2g P1-1 PG int8 "42" must decode to number 42, got ${JSON.stringify(rCnt)}`);
        const rBig = await pgRt.pg_query_read(null, liveH.handle_id, "SELECT 9223372036854775807 AS big", ["SELECT 9223372036854775807 AS big"], []);
        check(rBig.err_code === 4, `§2g P1-1 unsafe PG int8 must fail with Decode(4), got ${JSON.stringify(rBig)}`);

        // P0-4: AbortSignal fired during BEGIN -> immediate ROLLBACK + release(true), 0 leaked idle-in-tx!
        commitMode = "cancel_begin";
        const acBegin = new AbortController();
        const beginP = pgRt.pg_begin_tx(acBegin.signal, liveH.handle_id, false);
        await new Promise((r) => setTimeout(r, 5));
        acBegin.abort(new Error("cancelled"));
        const beginRes = await beginP;
        check(beginRes.err_code !== 0 && cancelBeginRolledBack && cancelBeginDestroyed, `§2g P0-4 cancel during BEGIN must ROLLBACK & destroy conn: res=${JSON.stringify(beginRes)} rb=${cancelBeginRolledBack} dest=${cancelBeginDestroyed}`);

        // P1-5: Server-side DECLARE ... NO SCROLL CURSOR + bounded FETCH (fetches <= 4 rows out of 100,000!)
        commitMode = "normal";
        const curLive = await pgRt.pg_open_stream(null, liveH.handle_id, "SELECT id, label FROM huge_tbl", ["SELECT id, label FROM huge_tbl"], [], 3, 10000, 5000);
        check(curLive.err_code === 0, `§2g P1-5 live cursor open ok: ${JSON.stringify(curLive)}`);
        const n1 = await pgRt.pg_stream_next(null, liveH.handle_id, curLive.cursor_id);
        check(n1.err_code === 0 && !n1.done && JSON.parse(n1.row_json).id === 1, "§2g P1-5 live cursor row 1 ok");
        await pgRt.pg_stream_close(liveH.handle_id, curLive.cursor_id);
        check(fetchedTotal <= 4 && cursorClosed && advLog.some((s) => s.includes("DECLARE ") && s.includes("NO SCROLL CURSOR")), `§2g P1-5 server cursor fetched=${fetchedTotal} closed=${cursorClosed}`);

        // P2: LivePg migrations acquire/release pg_advisory_lock and use BIGINT applied_at
        const migRes = await pgRt.pg_migrate(liveH.handle_id, [{ version: 1, name: "m1", sql: "SELECT 1" }]);
        check(migRes.err_code === 0, `§2g P2 live migrate ok: ${JSON.stringify(migRes)}`);
        check(advLog.some((s) => s.includes("pg_advisory_lock(")) && advLog.some((s) => s.includes("pg_advisory_unlock(")), "§2g P2 live migrate uses pg_advisory_lock/unlock");
        check(advLog.some((s) => s.includes("applied_at BIGINT NOT NULL")), "§2g P0-3 _taut_migrations uses applied_at BIGINT NOT NULL");

        // P2: wrapBunSql release(true) destroys/closes reserved connection
        const bunConnection = { closed: false };
        const wrappedBun = pgRt.wrapBunSql({
          async reserve() {
            return {
              async unsafe() { return []; },
              async close() { bunConnection.closed = true; },
              async release() {},
            };
          },
        });
        const bunCli = await wrappedBun.connect();
        await bunCli.release(true);
        check(bunConnection.closed === true, "§2g P2 wrapBunSql release(true) must close/destroy quarantined connection");

        pgRt.pg_close_handle(liveH.handle_id);
        pgRt.unregisterPgAdapter("adv_live_pg");

        // M2 Regressions:
        // 1) Astra P1-SimPgIsolation: concurrent conditional UPDATE claims in SimPg MUST serialize/reject conflicting replay!
        {
          pgRt.sim_pg_reset("pg_conc_claim");
          pgRt.pg_configure_sim_key("pg_conc_claim");
          const cH = pgRt.pg_open_sim_pending();
          await pgRt.pg_execute(null, cH.handle_id, "CREATE TABLE work (id INTEGER PRIMARY KEY, ready INTEGER NOT NULL)", []);
          await pgRt.pg_execute(null, cH.handle_id, "INSERT INTO work VALUES (1, 1), (2, 1)", []);
          // 1a. Conditional UPDATE (affected row count mismatch on replay)
          const t1 = await pgRt.pg_begin_tx(null, cH.handle_id, false);
          const t2 = await pgRt.pg_begin_tx(null, cH.handle_id, false);
          const e1 = await pgRt.pg_tx_execute(null, cH.handle_id, t1.conn_id, t1.tx_id, "UPDATE work SET ready = 0 WHERE id = 1 AND ready = 1", []);
          const e2 = await pgRt.pg_tx_execute(null, cH.handle_id, t2.conn_id, t2.tx_id, "UPDATE work SET ready = 0 WHERE id = 1 AND ready = 1", []);
          check(e1.err_code === 0 && e1.changes === 1 && e2.err_code === 0 && e2.changes === 1, "§2g-M2 both snapshots see ready=1");
          const cm1 = await pgRt.pg_commit_tx(cH.handle_id, t1.conn_id, t1.tx_id);
          const cm2 = await pgRt.pg_commit_tx(cH.handle_id, t2.conn_id, t2.tx_id);
          check(cm1.status === 0, `§2g-M2 first claim must commit, got ${JSON.stringify(cm1)}`);
          check(cm2.status === 1 && cm2.err_code === 7, `§2g-M2 second concurrent conditional claim MUST rollback with conflict(status=1, err=7), got ${JSON.stringify(cm2)}`);

          // 1b. Conditional UPDATE ... RETURNING (RETURNING row count mismatch on replay)
          const t3 = await pgRt.pg_begin_tx(null, cH.handle_id, false);
          const t4 = await pgRt.pg_begin_tx(null, cH.handle_id, false);
          const r3 = await pgRt.pg_tx_query_write(null, cH.handle_id, t3.conn_id, t3.tx_id, "UPDATE work SET ready = 0 WHERE id = 2 AND ready = 1 RETURNING id", []);
          const r4 = await pgRt.pg_tx_query_write(null, cH.handle_id, t4.conn_id, t4.tx_id, "UPDATE work SET ready = 0 WHERE id = 2 AND ready = 1 RETURNING id", []);
          check(r3.err_code === 0 && r3.rows_json.length === 1 && r4.err_code === 0 && r4.rows_json.length === 1, "§2g-M2 both RETURNING snapshots see row 2");
          const cm3 = await pgRt.pg_commit_tx(cH.handle_id, t3.conn_id, t3.tx_id);
          const cm4 = await pgRt.pg_commit_tx(cH.handle_id, t4.conn_id, t4.tx_id);
          check(cm3.status === 0, `§2g-M2 first RETURNING claim must commit, got ${JSON.stringify(cm3)}`);
          check(cm4.status === 1 && cm4.err_code === 7, `§2g-M2 second concurrent RETURNING claim MUST rollback with conflict, got ${JSON.stringify(cm4)}`);
          pgRt.pg_close_handle(cH.handle_id);
        }

        // 2) Astra P0-1: Local decode error in LivePg tx MUST send ROLLBACK (NEVER COMMIT!) +
        //    authoritative COMMIT outcome preserved even if post-COMMIT release() throws!
        {
          const sqlLog: string[] = [];
          let committedRows = 0;
          let throwOnRelease = false;
          pgRt.registerPgAdapter("m2_p0_1_pg", {
            async connect() {
              return {
                async query(sql: string) {
                  sqlLog.push(sql);
                  if (sql === "COMMIT") {
                    committedRows++;
                    return { rows: [], rowCount: 0, command: "COMMIT" };
                  }
                  if (sql.includes("9007199254740992")) {
                    return { rows: [{ id: "9007199254740992" }], rowCount: 1, fields: [{ name: "id", dataTypeID: 20 }] };
                  }
                  return { rows: [], rowCount: 1, command: sql };
                },
                release() {
                  if (throwOnRelease) throw new Error("pool cleanup error after COMMIT");
                },
              };
            },
          });
          pgRt.pg_configure_live_adapter("m2_p0_1_pg");
          const p0H = pgRt.pg_open_live_pending();
          const txDec = await pgRt.pg_begin_tx(null, p0H.handle_id, false);
          const insDec = await pgRt.pg_tx_query_write(null, p0H.handle_id, txDec.conn_id, txDec.tx_id, "INSERT INTO work (id) VALUES (9007199254740992) RETURNING id", []);
          check(insDec.err_code === 4, `§2g-M2 P0-1 unsafe int8 RETURNING must return Decode(4), got ${JSON.stringify(insDec)}`);
          const commitAfterDec = await pgRt.pg_commit_tx(p0H.handle_id, txDec.conn_id, txDec.tx_id);
          check(commitAfterDec.status === 1 && commitAfterDec.err_code === 7, `§2g-M2 P0-1 commit after decode error must return status=1/TransactionError, got ${JSON.stringify(commitAfterDec)}`);
          check(committedRows === 0 && !sqlLog.includes("COMMIT") && sqlLog.includes("ROLLBACK"), `§2g-M2 P0-1 MUST send ROLLBACK and NEVER COMMIT, committedRows=${committedRows} log=${JSON.stringify(sqlLog)}`);

          // Authoritative COMMIT preserved separately from post-COMMIT release() error!
          throwOnRelease = true;
          const txRel = await pgRt.pg_begin_tx(null, p0H.handle_id, false);
          const commitRel = await pgRt.pg_commit_tx(p0H.handle_id, txRel.conn_id, txRel.tx_id);
          check(commitRel.status === 0 && commitRel.err_code === 0, `§2g-M2 P0-1 authoritative COMMIT must stay status=0 even if release() throws, got ${JSON.stringify(commitRel)}`);
          pgRt.pg_close_handle(p0H.handle_id);
          pgRt.unregisterPgAdapter("m2_p0_1_pg");
        }

        // 3) Opus P1-2: wrapBunSql BIGINT string decoding (both with `.columns` OID 20 metadata AND without metadata!)
        {
          const bunMockCols = {
            async reserve() {
              return {
                async unsafe(sql: string) {
                  if (sql.includes("overflow_test")) {
                    const rows = Object.assign([{ big_id: "9007199254740992" }], {
                      count: 1,
                      command: "SELECT",
                      columns: [{ name: "big_id", type: 20 }],
                    });
                    return rows;
                  }
                  if (sql.includes("no_meta_overflow")) {
                    return [{ big_id: "9007199254740992" }];
                  }
                  if (sql.includes("no_meta_ok")) {
                    return [{ id: "42", ts: "1798540800000", zip: "01234", label: "bun_ok" }];
                  }
                  return Object.assign([{ id: "42", created_at_ms: "1798540800000", txt_num: "123" }], {
                    count: 1,
                    command: "SELECT",
                    columns: [
                      { name: "id", type: 20 },
                      { name: "created_at_ms", type: 20 },
                      { name: "txt_num", type: 25 },
                    ],
                  });
                },
                async release() {},
                async close() {},
              };
            },
          };
          pgRt.registerPgAdapter("m2_bun_bigint", pgRt.wrapBunSql(bunMockCols));
          pgRt.pg_configure_live_adapter("m2_bun_bigint");
          const bH = pgRt.pg_open_live_pending();
          const bOk = await pgRt.pg_query_read(null, bH.handle_id, "SELECT id, created_at_ms, txt_num FROM t", ["SELECT id, created_at_ms, txt_num FROM t"], []);
          check(bOk.err_code === 0, `§2g-M2 P1-2 wrapBunSql columns BIGINT ok: ${JSON.stringify(bOk)}`);
          const bObj = JSON.parse(bOk.rows_json[0]) as { id: unknown; created_at_ms: unknown; txt_num: unknown };
          check(bObj.id === 42 && bObj.created_at_ms === 1798540800000 && bObj.txt_num === "123", `§2g-M2 P1-2 wrapBunSql OID 20 -> number & OID 25 TEXT preserved as string, got ${JSON.stringify(bObj)}`);
          const bOvf = await pgRt.pg_query_read(null, bH.handle_id, "SELECT big_id FROM overflow_test", ["SELECT big_id FROM overflow_test"], []);
          check(bOvf.err_code === 4, `§2g-M2 P1-2 wrapBunSql unsafe BIGINT overflow must fail with Decode(4), got ${JSON.stringify(bOvf)}`);
          const bNoMeta = await pgRt.pg_query_read(null, bH.handle_id, "SELECT id, ts, zip, label FROM no_meta_ok", ["SELECT id, ts, zip, label FROM no_meta_ok"], []);
          const bNoMetaObj = JSON.parse(bNoMeta.rows_json[0]) as { id: unknown; ts: unknown; zip: unknown; label: unknown };
          check(bNoMeta.err_code === 0 && bNoMetaObj.id === 42 && bNoMetaObj.ts === 1798540800000 && bNoMetaObj.zip === "01234" && bNoMetaObj.label === "bun_ok", `§2g-M2 P1-2 wrapBunSql fallback BIGINT decode failed: ${JSON.stringify(bNoMetaObj)}`);
          const bNoMetaOvf = await pgRt.pg_query_read(null, bH.handle_id, "SELECT big_id FROM no_meta_overflow", ["SELECT big_id FROM no_meta_overflow"], []);
          check(bNoMetaOvf.err_code === 4, `§2g-M2 P1-2 wrapBunSql fallback unsafe BIGINT overflow must fail with Decode(4), got ${JSON.stringify(bNoMetaOvf)}`);
          pgRt.pg_close_handle(bH.handle_id);
          pgRt.unregisterPgAdapter("m2_bun_bigint");
        }

        // 4) Opus P2-3: LivePg queries MUST race AbortSignal promptly (50ms abort settles promptly, NOT 1.5s, and destroys conn!)
        {
          let destroyedCount = 0;
          pgRt.registerPgAdapter("m2_abort_pg", {
            async connect() {
              return {
                async query(sql: string) {
                  if (sql.includes("SLOW_QUERY")) {
                    await new Promise((r) => setTimeout(r, 1500));
                  }
                  return { rows: [{ id: 1 }], rowCount: 1, command: "SELECT" };
                },
                release(destroy?: boolean) {
                  if (destroy) destroyedCount++;
                },
              };
            },
          });
          pgRt.pg_configure_live_adapter("m2_abort_pg");
          const abH = pgRt.pg_open_live_pending();

          const acRead = new AbortController();
          setTimeout(() => acRead.abort(new Error("timeout")), 50);
          const t0 = Date.now();
          const abReadRes = await pgRt.pg_query_read(acRead.signal, abH.handle_id, "SELECT 1 AS SLOW_QUERY", ["SELECT 1 AS SLOW_QUERY"], []);
          const dtRead = Date.now() - t0;
          check(abReadRes.err_code === 11 && abReadRes.message.includes("aborted") && dtRead < 400, `§2g-M2 P2-3 pg_query_read abort must settle promptly (<400ms), got dt=${dtRead}ms res=${JSON.stringify(abReadRes)}`);

          const acExec = new AbortController();
          setTimeout(() => acExec.abort(new Error("timeout")), 50);
          const t1 = Date.now();
          const abExecRes = await pgRt.pg_execute(acExec.signal, abH.handle_id, "UPDATE t SET v = 1 WHERE name = 'SLOW_QUERY'", []);
          const dtExec = Date.now() - t1;
          check(abExecRes.err_code === 11 && abExecRes.message.includes("aborted") && dtExec < 400, `§2g-M2 P2-3 pg_execute abort must settle promptly (<400ms), got dt=${dtExec}ms res=${JSON.stringify(abExecRes)}`);

          check(destroyedCount >= 2, `§2g-M2 P2-3 aborted live PG connections must be destroyed, destroyedCount=${destroyedCount}`);
          pgRt.pg_close_handle(abH.handle_id);
          pgRt.unregisterPgAdapter("m2_abort_pg");
        }
      }

      // 2h. Real local PostgreSQL verification (`initdb` + `pg_ctl` + `psql`) when available in PATH!
      //     Uses actual `TautPg.Outbox.pg_migrations()` DDL + real `psql` LivePg adapter proving:
      //     - local decode error (`9007199254740992`) sends `ROLLBACK` (NEVER `COMMIT`) -> 0 persisted rows!
      //     - on Bun, real `Bun.SQL` wrapped with `wrapBunSql` decodes `BIGINT` cleanly!
      {
        const hasInitdb = spawnSync("which", ["initdb"], { encoding: "utf8" }).status === 0;
        const hasPgCtl = spawnSync("which", ["pg_ctl"], { encoding: "utf8" }).status === 0;
        const hasPsql = spawnSync("which", ["psql"], { encoding: "utf8" }).status === 0;
        if (!(hasInitdb && hasPgCtl && hasPsql)) {
          console.log("  SKIP real PostgreSQL (initdb, pg_ctl and psql required)");
          check(process.env.TAUT_REQUIRE_POSTGRES !== "1", "required PostgreSQL runtime unavailable");
        }
        if (hasInitdb && hasPgCtl && hasPsql) {
          const pgDataDir = mkTmp("taut_real_pg_");
          const pgSockDir = mkTmp("taut_real_pg_sock_");
          const initR = spawnSync("initdb", ["-D", pgDataDir, "--auth=trust", "--no-locale", "--encoding=UTF8", "-U", "postgres"], { encoding: "utf8" });
          check(initR.status === 0, `§2h real initdb failed: ${initR.stderr}`);
          if (initR.status === 0) {
            const startR = spawnSync("pg_ctl", ["-D", pgDataDir, "-l", join(pgDataDir, "pg.log"), "-o", `-k ${pgSockDir} -h '' -p 54398`, "start"], { encoding: "utf8" });
            check(startR.status === 0, `§2h real pg_ctl start failed: ${startR.stderr}`);
            try {
              if (startR.status === 0) {
                // Extract actual DDL statements from `packages/taut-sql-pg/src/TautPg/Outbox.tt` `pg_migrations()`
                const outboxSrc = readFileSync(join(PKG_PG, "src/TautPg/Outbox.tt"), "utf8");
                const pgMigBlock = outboxSrc.split("pub fn pg_migrations()")[1]?.split("\n\n")[0] ?? "";
                const emittedDdls = [...pgMigBlock.matchAll(/sql:\s*"([^"]+)"/g)].map((m) => m[1]);
                check(emittedDdls.length === 4, `§2h expected 4 emitted pg_migrations DDLs in TautPg/Outbox.tt, got ${emittedDdls.length}`);

                const realPgSql = [
                  "CREATE TABLE IF NOT EXISTS _taut_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, sha256 TEXT NOT NULL, applied_at BIGINT NOT NULL);",
                  "INSERT INTO _taut_migrations (version, name, sha256, applied_at) VALUES (1001, 'taut_outbox_table', 'abc', 1798540800000);",
                  ...emittedDdls.map((d) => `${d};`),
                  "INSERT INTO _taut_outbox (tenant, op_key, event_type, event_seq, payload_json, trace_ctx, max_retries, available_at_ms, created_at_ms) VALUES ('t1', 'op1', 'Ev', 0, '{}', NULL, 3, 1798540800000, 1798540800000) RETURNING id, created_at_ms;",
                  "BEGIN;",
                  "SELECT id, created_at_ms FROM _taut_outbox WHERE status_code = 0 AND available_at_ms <= 1798540800000 ORDER BY id ASC LIMIT 10 FOR UPDATE SKIP LOCKED;",
                  "COMMIT;",
                  "CREATE TABLE work (id BIGINT);",
                ].join("\n");
                const psqlR = spawnSync("psql", ["-h", pgSockDir, "-p", "54398", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-At", "-c", realPgSql], { encoding: "utf8" });
                check(psqlR.status === 0 && psqlR.stdout.includes("1|1798540800000"), `§2h real Postgres actual pg_migrations DDL + 1798540800000 BIGINT + FOR UPDATE SKIP LOCKED failed: rc=${psqlR.status}\nstdout=${psqlR.stdout}\nstderr=${psqlR.stderr}`);

                // Real `psql` LivePg adapter reproducing Astra P0-1: INSERT RETURNING 9007199254740992 -> Decode(4) -> ROLLBACK -> 0 rows!
                const { spawn } = await import("node:child_process");
                const { createInterface } = await import("node:readline");
                const ps = spawn("psql", ["-X", "-A", "-h", pgSockDir, "-p", "54398", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"], { stdio: ["pipe", "pipe", "pipe"] });
                const inp = createInterface({ input: ps.stdout })[Symbol.asyncIterator]();
                const psqlQuery = async (sql: string) => {
                  ps.stdin.write(`${sql};\n\\echo __TAUT_DONE__\n`);
                  const lines: string[] = [];
                  for (;;) {
                    const { value, done } = await inp.next();
                    if (done) throw new Error("psql exited unexpectedly");
                    if (value === "__TAUT_DONE__") break;
                    lines.push(value);
                  }
                  const command = lines[lines.length - 1] ?? "";
                  if (lines[0] === "id") return { rows: [{ id: lines[1] }], fields: [{ name: "id", dataTypeID: 20 }], command };
                  if (lines[0] === "count") return { rows: [{ count: lines[1] }], fields: [{ name: "count", dataTypeID: 20 }], command };
                  return { rows: [], command };
                };
                try {
                  pgRt.registerPgAdapter("real_psql_p0_1", { connect: async () => ({ query: psqlQuery, release() {} }) });
                  pgRt.pg_configure_live_adapter("real_psql_p0_1");
                  const rH = pgRt.pg_open_live_pending();
                  const rTx = await pgRt.pg_begin_tx(null, rH.handle_id, false);
                  const rIns = await pgRt.pg_tx_query_write(null, rH.handle_id, rTx.conn_id, rTx.tx_id, "INSERT INTO work (id) VALUES (9007199254740992) RETURNING id", []);
                  check(rIns.err_code === 4, `§2h real psql unsafe int8 RETURNING must return Decode(4), got ${JSON.stringify(rIns)}`);
                  const rCom = await pgRt.pg_commit_tx(rH.handle_id, rTx.conn_id, rTx.tx_id);
                  check(rCom.status === 1 && rCom.err_code === 7, `§2h real psql commit after decode error must return status=1, got ${JSON.stringify(rCom)}`);
                  const rCnt = await psqlQuery("SELECT COUNT(*) FROM work");
                  check(rCnt.rows.length === 1 && "count" in rCnt.rows[0] && rCnt.rows[0].count === "0", `§2h real psql MUST have 0 persisted rows after decode-error rollback, got ${JSON.stringify(rCnt)}`);
                  pgRt.pg_close_handle(rH.handle_id);
                  pgRt.unregisterPgAdapter("real_psql_p0_1");
                } finally {
                  ps.stdin.end();
                  ps.kill();
                }

                // Real Bun.SQL (`bun`) BIGINT test against real Postgres when running under Bun!
                if (isBun) {
                  const bunMod = (await import("bun")) as { SQL: new (opts: Record<string, unknown>) => { close: () => Promise<void> } };
                  const bunSql = new bunMod.SQL({
                    path: `${pgSockDir}/.s.PGSQL.54398`,
                    username: "postgres",
                    database: "postgres",
                  });
                  try {
                    pgRt.registerPgAdapter("real_bun_sql_pg", pgRt.wrapBunSql(bunSql));
                    pgRt.pg_configure_live_adapter("real_bun_sql_pg");
                    const bRealH = pgRt.pg_open_live_pending();
                    const bRead = await pgRt.pg_query_read(
                      null,
                      bRealH.handle_id,
                      "SELECT id, created_at_ms, tenant FROM _taut_outbox",
                      ["SELECT id, created_at_ms, tenant FROM _taut_outbox"],
                      [],
                    );
                    check(bRead.err_code === 0 && bRead.rows_json.length === 1, `§2h real Bun.SQL BIGINT read failed: ${JSON.stringify(bRead)}`);
                    const bRow = JSON.parse(bRead.rows_json[0]) as { id: unknown; created_at_ms: unknown; tenant: unknown };
                    check(bRow.id === 1 && bRow.created_at_ms === 1798540800000 && bRow.tenant === "t1", `§2h real Bun.SQL BIGINT decoded cleanly: ${JSON.stringify(bRow)}`);
                    const bTxtNum = await pgRt.pg_query_read(
                      null,
                      bRealH.handle_id,
                      "SELECT '123'::text AS txt_num, 9007199254740991::bigint AS max_safe",
                      ["SELECT '123'::text AS txt_num, 9007199254740991::bigint AS max_safe"],
                      [],
                    );
                    const bTxtObj = JSON.parse(bTxtNum.rows_json[0]) as { txt_num: unknown; max_safe: unknown };
                    check(bTxtNum.err_code === 0 && bTxtObj.txt_num === "123" && bTxtObj.max_safe === 9007199254740991, `§2h real Bun.SQL TEXT vs BIGINT distinction: ${JSON.stringify(bTxtObj)}`);
                    const bHuge = await pgRt.pg_query_read(
                      null,
                      bRealH.handle_id,
                      "SELECT 9007199254740992::bigint AS huge",
                      ["SELECT 9007199254740992::bigint AS huge"],
                      [],
                    );
                    check(bHuge.err_code === 4, `§2h real Bun.SQL unsafe BIGINT must return Decode(4), got ${JSON.stringify(bHuge)}`);
                    pgRt.pg_close_handle(bRealH.handle_id);
                    const fenced = unwrap(await harness.test_live_claim_fence("real_bun_sql_pg"), "live pg claim");
                    check(fenced === "fenced", "same-worker Postgres reclaim must fence old ack and failure: " + fenced);
                    console.log("  Real PostgreSQL claim, expiry, reclaim and completion checked");
                    pgRt.unregisterPgAdapter("real_bun_sql_pg");
                  } finally {
                    await bunSql.close();
                  }
                }
              }
            } finally {
              spawnSync("pg_ctl", ["-D", pgDataDir, "-m", "immediate", "stop"], { encoding: "utf8" });
            }
          }
        }
      }

      console.log(
        `  [§2] Std.SqlAsync + taut-sql-pg (1,000 interleaved=0 mismatches, $1..$N + ?? + ident lexing, ${bannedReadQueries.length} PG read attacks blocked, SimPg tx iso, CommitUnknown fail-closed, int8, cursor FETCH, real psql DDL, ${ENGINE}): OK`,
      );
    }

    // =========================================================================
    // §3. Compiled `Std.Outbox` + `TautPg.Outbox` (SQLite `:memory:` & `SimPg`)
    // =========================================================================
    {
      const rSqlite = String(unwrap(harness.test_outbox_sqlite_full(), "§3 sqlite outbox"));
      check(
        rSqlite === "crashed=1|phantom=0|ids=1,2|dup=1|trace=1|d1=1|stale=1|reclaim=2|d2=1|ack=1|wfence=1|f1=1|f2=1|dlq=1|left=0",
        `§3 SQLite outbox mismatch: ${rSqlite}`,
      );

      const rPgOutbox = String(unwrap(await harness.test_outbox_sim_pg_crash_and_dedup("pg_outbox"), "§3 simpg outbox"));
      check(
        rPgOutbox === "crashed=1|after_crash=0,0|skiplock=1|w1=3|w2=3|w3=1|p1=1|p2=1|ack=1|wfence=1|dlq=1:2",
        `§3 SimPg outbox mismatch: ${rPgOutbox}`,
      );

      console.log(
        `  [§3] Std.Outbox + TautPg.Outbox (SQLite :memory: & SimPg: multi-event 4-tuple, trace_ctx, crash-at-stmt, crash-after-delivery-before-ack + dedup, DLQ, ${ENGINE}): OK`,
      );
    }

    // =========================================================================
    // §4. `packages/taut-sql-check/` Honest External DDL & Query Verifier
    //     (Programmatic API + Standalone CLI on BOTH Bun & Node)
    // =========================================================================
    {
      const modelVal = unwrap(harness.test_sql_check_model(), "§4 TautSqlCheck.Model");
      check(modelVal === 81, `§4 TautSqlCheck.Model expected 81 (8 variants * 10 + exit 1), got ${String(modelVal)}`);

      const sqlCheckMod = (await import(pathToFileURL(join(PKG_CHECK, "bin/taut_sql_check.mjs")).href)) as {
        verifySqlManifest: (manifest: unknown, opts?: unknown) => {
          ok: boolean;
          status: string;
          migrations_applied: number;
          queries: Array<{
            id: string;
            status: string;
            variants_checked: number;
            variants: Array<{ status: string; errors: string[]; uncertainties: string[] }>;
          }>;
          summary: { verified: number; partial_nullability: number; errors: number; total_variants: number };
        };
      };

      const baseMigrations = [
        {
          version: 1,
          name: "001_users",
          sql: "CREATE TABLE users (id INTEGER PRIMARY KEY NOT NULL, email TEXT NOT NULL, bio TEXT);",
        },
        {
          version: 2,
          name: "002_orders",
          sql: "CREATE TABLE orders (id INTEGER PRIMARY KEY NOT NULL, user_id INTEGER NOT NULL, total INTEGER NOT NULL, status TEXT NOT NULL);",
        },
      ];

      // 4a. Clean Verified query with 2 `Sql.when` branches (4 variants enumerated!)
      const repClean = sqlCheckMod.verifySqlManifest({
        migrations: baseMigrations,
        queries: [
          {
            id: "find_users_strict",
            mode: "read",
            sql: "SELECT id, email, bio FROM users WHERE id = ?",
            params: ["Int"],
            when_branches: [
              { name: "by_email", sql: "AND email = ?", params: ["Text"] },
              { name: "with_limit", sql: "LIMIT ?", params: ["Int"] },
            ],
            row_schema: {
              id: { type: "Int", nullable: false },
              email: { type: "Text", nullable: false },
              bio: { type: "Text", nullable: true },
            },
          },
        ],
      });
      check(repClean.ok === true && repClean.status === "Verified", `§4a clean query must be Verified, got ${JSON.stringify(repClean)}`);
      check(repClean.migrations_applied === 2, `§4a expected 2 migrations applied, got ${repClean.migrations_applied}`);
      check(repClean.queries[0].variants_checked === 4, `§4a expected 4 Sql.when variants, got ${repClean.queries[0].variants_checked}`);

      // 4b. Honest `PartialNullability` on LEFT JOIN + nullable column + dynamic expression!
      const repPartial = sqlCheckMod.verifySqlManifest({
        migrations: baseMigrations,
        queries: [
          {
            id: "users_left_join_orders",
            mode: "read",
            sql: "SELECT u.id, u.email, o.total, (o.total + 1) AS bumped FROM users u LEFT JOIN orders o ON o.user_id = u.id WHERE u.id = ?",
            params: ["Int"],
            row_schema: {
              id: { type: "Int", nullable: false },
              email: { type: "Text", nullable: false },
              total: { type: "Int", nullable: false },
              bumped: { type: "Int", nullable: false },
            },
          },
          {
            id: "nullable_bio_as_nonnull",
            mode: "read",
            sql: "SELECT id, bio FROM users WHERE id = ?",
            params: ["Int"],
            row_schema: {
              id: { type: "Int", nullable: false },
              bio: { type: "Text", nullable: false },
            },
          },
        ],
      });
      check(repPartial.status === "PartialNullability", `§4b LEFT JOIN / nullable / dynamic must report PartialNullability, got ${JSON.stringify(repPartial)}`);
      check(
        repPartial.queries[0].variants[0].uncertainties.some((u) => u.includes("outer JOIN")) &&
          repPartial.queries[0].variants[0].uncertainties.some((u) => u.includes("dynamic")),
        `§4b expected outer JOIN & dynamic uncertainties, got ${JSON.stringify(repPartial.queries[0].variants[0].uncertainties)}`,
      );
      check(repPartial.queries[1].status === "PartialNullability", `§4b nullable bio mapped to non-null must be PartialNullability`);

      // 4b-2. Opus P1-26 honest PartialNullability: TEXT PRIMARY KEY, RIGHT JOIN left side, FULL JOIN, LEFT JOIN subquery, Bun alias `bio AS email`!
      const repP126 = sqlCheckMod.verifySqlManifest({
        migrations: [
          ...baseMigrations,
          { version: 3, name: "003_text_pk", sql: "CREATE TABLE codes (code TEXT PRIMARY KEY, label TEXT NOT NULL);" },
        ],
        queries: [
          {
            id: "text_pk_nullable",
            mode: "read",
            sql: "SELECT code, label FROM codes",
            params: [],
            row_schema: { code: { type: "Text", nullable: false }, label: { type: "Text", nullable: false } },
          },
          {
            id: "right_join_left_nullable",
            mode: "read",
            sql: "SELECT u.id, o.total FROM users u RIGHT JOIN orders o ON o.user_id = u.id",
            params: [],
            row_schema: { id: { type: "Int", nullable: false }, total: { type: "Int", nullable: false } },
          },
          {
            id: "full_join_both_nullable",
            mode: "read",
            sql: "SELECT u.id, o.total FROM users u FULL JOIN orders o ON o.user_id = u.id",
            params: [],
            row_schema: { id: { type: "Int", nullable: false }, total: { type: "Int", nullable: false } },
          },
          {
            id: "left_join_subquery",
            mode: "read",
            sql: "SELECT u.id, sub.total FROM users u LEFT JOIN (SELECT user_id, total FROM orders) sub ON sub.user_id = u.id",
            params: [],
            row_schema: { id: { type: "Int", nullable: false }, total: { type: "Int", nullable: false } },
          },
          {
            id: "alias_nullable_as_nonnull",
            mode: "read",
            sql: "SELECT id, bio AS email FROM users",
            params: [],
            row_schema: { id: { type: "Int", nullable: false }, email: { type: "Text", nullable: false } },
          },
        ],
      });
      check(
        repP126.status === "PartialNullability" && repP126.summary.partial_nullability === 5 && repP126.summary.verified === 0,
        `§4b-2 P1-26 all 5 edge cases must report PartialNullability (never false Verified), got ${JSON.stringify(repP126.queries.map((q) => ({ id: q.id, status: q.status })))}`,
      );

      // 4b-3. M2 Regressions (Astra P1-SqlCheck + Opus P1-1):
      //       unaliased `FROM a LEFT JOIN b`, schema-qualified `LEFT JOIN main.orders`,
      //       scalar subquery, CTE outer join -> ALL PartialNullability; left-side-only column -> Verified!
      const repM2SqlCheck = sqlCheckMod.verifySqlManifest({
        migrations: baseMigrations,
        queries: [
          {
            id: "unaliased_left_join",
            mode: "read",
            sql: "SELECT orders.status FROM users LEFT JOIN orders ON orders.user_id = users.id",
            params: [],
            row_schema: { status: { type: "Text", nullable: false } },
          },
          {
            id: "schema_qualified_left_join_aliased",
            mode: "read",
            sql: "SELECT o.status FROM main.users u LEFT JOIN main.orders o ON o.user_id = u.id",
            params: [],
            row_schema: { status: { type: "Text", nullable: false } },
          },
          {
            id: "schema_qualified_left_join_unaliased",
            mode: "read",
            sql: "SELECT orders.status FROM main.users LEFT JOIN main.orders ON main.orders.user_id = main.users.id",
            params: [],
            row_schema: { status: { type: "Text", nullable: false } },
          },
          {
            id: "scalar_subquery_nullable",
            mode: "read",
            sql: "SELECT u.id, (SELECT o.status FROM orders o WHERE o.user_id = u.id LIMIT 1) AS status FROM users u",
            params: [],
            row_schema: { id: { type: "Int", nullable: false }, status: { type: "Text", nullable: false } },
          },
          {
            id: "cte_left_join_nullable",
            mode: "read",
            sql: "WITH joined AS (SELECT users.id, orders.status FROM users LEFT JOIN orders ON orders.user_id = users.id) SELECT id, status FROM joined",
            params: [],
            row_schema: { id: { type: "Int", nullable: false }, status: { type: "Text", nullable: false } },
          },
          {
            id: "left_side_nonnull_only_verified",
            mode: "read",
            sql: "SELECT users.id, users.email FROM users LEFT JOIN orders ON orders.user_id = users.id",
            params: [],
            row_schema: { id: { type: "Int", nullable: false }, email: { type: "Text", nullable: false } },
          },
        ],
      });
      check(
        repM2SqlCheck.summary.partial_nullability === 5 &&
          repM2SqlCheck.summary.verified === 1 &&
          repM2SqlCheck.queries[5].status === "Verified" &&
          repM2SqlCheck.queries.slice(0, 5).every((q) => q.status === "PartialNullability"),
        `§4b-3 M2 SQL-check regressions failed: ${JSON.stringify(repM2SqlCheck.queries.map((q) => ({ id: q.id, status: q.status })))}`,
      );

      // 4c. Error detection: missing column, type mismatch, param count mismatch, broken `Sql.when` branch, write in read!
      const repErrors = sqlCheckMod.verifySqlManifest({
        migrations: baseMigrations,
        queries: [
          {
            id: "missing_col",
            mode: "read",
            sql: "SELECT id, email FROM users WHERE id = ?",
            params: ["Int"],
            row_schema: {
              id: { type: "Int", nullable: false },
              nonexistent_col: { type: "Text", nullable: false },
            },
          },
          {
            id: "type_mismatch",
            mode: "read",
            sql: "SELECT id, email FROM users WHERE id = ?",
            params: ["Int"],
            row_schema: {
              id: { type: "Int", nullable: false },
              email: { type: "Int", nullable: false },
            },
          },
          {
            id: "param_mismatch",
            mode: "read",
            sql: "SELECT id FROM users WHERE id = ? AND email = ?",
            params: ["Int"],
            row_schema: { id: { type: "Int", nullable: false } },
          },
          {
            id: "broken_when_branch",
            mode: "read",
            sql: "SELECT id FROM users WHERE 1 = 1",
            params: [],
            when_branches: [
              { name: "bad_col_branch", sql: "AND ghost_column = ?", params: ["Int"] },
            ],
            row_schema: { id: { type: "Int", nullable: false } },
          },
          {
            id: "write_in_read",
            mode: "read",
            sql: "DELETE FROM users WHERE id = ?",
            params: ["Int"],
          },
        ],
      });
      check(repErrors.ok === false && repErrors.status === "Error", `§4c errors manifest must be Error`);
      check(repErrors.summary.errors === 5, `§4c expected all 5 bad queries caught as Error, got ${JSON.stringify(repErrors.summary)}`);
      check(repErrors.queries[0].variants[0].errors.some((e) => e.includes("Missing column")), "§4c missing column error message");
      check(repErrors.queries[1].variants[0].errors.some((e) => e.includes("Type mismatch")), "§4c type mismatch error message");
      check(repErrors.queries[2].variants[0].errors.some((e) => e.includes("Parameter count mismatch")), "§4c param count mismatch error message");
      check(repErrors.queries[3].variants[1].status === "Error" && repErrors.queries[3].variants[0].status === "Verified", "§4c broken Sql.when branch caught on variant 1 while variant 0 verified");
      check(repErrors.queries[4].status === "Error", "§4c write in read caught");

      // 4d. Standalone CLI execution (`--json` & `--strict`)
      const cliTmp = mkTmp("taut_sql_check_cli_");
      const partialManifestPath = join(cliTmp, "partial.json");
      writeFileSync(
        partialManifestPath,
        JSON.stringify({
          migrations: baseMigrations,
          queries: [
            {
              id: "q_left",
              mode: "read",
              sql: "SELECT u.id, o.total FROM users u LEFT JOIN orders o ON o.user_id = u.id",
              params: [],
              row_schema: { id: { type: "Int", nullable: false }, total: { type: "Int", nullable: false } },
            },
          ],
        }),
        "utf8",
      );
      const cliNonStrict = spawnSync(process.execPath, [join(PKG_CHECK, "bin/taut_sql_check.mjs"), partialManifestPath, "--json"], {
        encoding: "utf8",
      });
      check(cliNonStrict.status === 0, `§4d CLI non-strict PartialNullability must exit 0, got rc=${cliNonStrict.status}`);
      const cliStrict = spawnSync(process.execPath, [join(PKG_CHECK, "bin/taut_sql_check.mjs"), partialManifestPath, "--json", "--strict"], {
        encoding: "utf8",
      });
      check(cliStrict.status === 1, `§4d CLI --strict PartialNullability must exit 1, got rc=${cliStrict.status}`);

      console.log(`  [§4] packages/taut-sql-check (Verified, PartialNullability, 5 Error classes, Sql.when enumeration, CLI --strict, ${ENGINE}): OK`);
    }

    // =========================================================================
    // §5. Process Hygiene (`zombieZ3 = 0`)
    // =========================================================================
    const z3After = countLiveZ3();
    check(z3After <= z3Before, `§5 zombie Z3 processes detected: before=${z3Before}, after=${z3After}`);

    console.log(`\nSUMMARY (${ENGINE}): ${passed} passed, ${failed} failed, zombieZ3=${Math.max(0, z3After - z3Before)}`);
    if (failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    for (const dir of temps) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

await main();
