/**
 * RFC-0002 Stage 1b — `Std.Sync` Structured Concurrency & Coordination Suite
 * (`Deferred`, `Semaphore`/`Mutex`, `Latch`, `race`/`race_first_ok`,
 *  `Supervisor`/`FiberMap` & `_taut_coord.mjs` runtime)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_s1b_sync.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_rfc2_s1b_sync.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");

interface CmdResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

let passed = 0;
let failed = 0;

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    }
  }
  if (!bin) {
    for (const cand of [
      resolve(__dirname, "../tautc"),
      resolve(__dirname, "../taut_driver"),
      "/tmp/tautc-s1b",
      "/tmp/tautc-s0-rfc2",
    ]) {
      if (existsSync(cand)) {
        bin = cand;
        break;
      }
    }
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (binary not found)");
  }
  return bin;
}

function runBin(bin: string, args: string[], cwd?: string): CmdResult {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    cwd,
    maxBuffer: 32 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

function collectStdFiles(root: string, dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "manifest.json" || name === "build_manifest.ts" || name === ".keep") continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) collectStdFiles(root, p, out);
    else if (st.isFile()) out.push(relative(root, p).replace(/\\/g, "/"));
  }
}

/**
 * Stages a temporary sidecar copy containing all live `std/` files (including
 * `Std/Sync.tt`, `runtime/_taut_coord.mjs`, `runtime/_taut_coord.d.ts`) with a
 * freshly hashed temporary `manifest.json` so we test real `import Std.Sync`
 * with `--allow-unpinned-std` without modifying `std/manifest.json`.
 */
function createStage1bStdSidecar(baseTmp: string): string {
  const stdCopy = join(baseTmp, "std_s1b");
  cpSync(STD_DIR, stdCopy, { recursive: true });
  const rels: string[] = [];
  collectStdFiles(stdCopy, stdCopy, rels);
  rels.sort();
  const manifest = {
    format_version: 1,
    taut_spec_version: "3.4",
    files: rels.map((rel) => {
      const buf = readFileSync(join(stdCopy, rel));
      return {
        path: rel,
        sha256: createHash("sha256").update(buf).digest("hex"),
        bytes: buf.length,
      };
    }),
  };
  writeFileSync(join(stdCopy, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return stdCopy;
}

function errKind(res: any): string {
  return String(res?.error?.kind ?? res?.error?.message ?? res?.failure ?? "");
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`=== RFC-0002 Stage 1b Std.Sync Suite (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  const baseTmp = mkTmp("taut_s1b_sync_");
  const stdDir = createStage1bStdSidecar(baseTmp);

  try {
    // -------------------------------------------------------------------------
    // §0. Format, Gzip-9 Budget, Queue Hygiene, 0 B Unused & Realm Shared
    // -------------------------------------------------------------------------
    {
      const syncTt = join(STD_DIR, "Std/Sync.tt");
      const coordMjs = join(STD_DIR, "runtime/_taut_coord.mjs");
      const coordDts = join(STD_DIR, "runtime/_taut_coord.d.ts");

      check(existsSync(syncTt), "§0 missing std/Std/Sync.tt");
      check(existsSync(coordMjs), "§0 missing std/runtime/_taut_coord.mjs");
      check(existsSync(coordDts), "§0 missing std/runtime/_taut_coord.d.ts");

      const fmt = runBin(bin, ["fmt", "--check", syncTt]);
      check(fmt.status === 0, `§0 tautc fmt --check failed on std/Std/Sync.tt: ${fmt.stdout}\n${fmt.stderr}`);

      const coordBytes = readFileSync(coordMjs);
      const coordGz9 = gzipSync(coordBytes, { level: 9 }).length;
      check(
        coordGz9 <= 2253,
        `§0 _taut_coord.mjs gzip-9 ${coordGz9} B exceeds 2,253 B (2.2 KiB) budget (raw=${coordBytes.length} B)`,
      );

      const coordSrc = coordBytes.toString("utf8");
      check(!/\.shift\s*\(/.test(coordSrc), "§0 _taut_coord.mjs must have ZERO Array.shift() calls (O(1) queue)");

      const syncSrc = readFileSync(syncTt, "utf8");
      check(syncSrc.includes("module Std.Sync"), "§0 Std/Sync.tt must declare module Std.Sync");
      check(syncSrc.includes("level L1"), "§0 Std/Sync.tt must declare level L1");
      check(syncSrc.includes("realm shared"), "§0 Std/Sync.tt must declare realm shared");

      // Pure module imports 0 B of `_taut_coord.mjs`
      const pureProj = mkTmp("taut_s1b_pure_");
      const pureOut = join(pureProj, "out");
      writeProjFile(
        pureProj,
        "src/App/Pure.tt",
        `module App.Pure
level L3
realm shared
pub export fn inc(x: Int) -> Int
  requires x >= -1000 && x <= 1000
= x + 1
`,
      );
      const bp = runBin(bin, ["--std-dir", stdDir, "--allow-unpinned-std", "build", "--js", "--no-cache", pureProj, "--out", pureOut]);
      check(bp.status === 0, `§0 pure build failed: ${bp.stderr}`);
      const pureJs = readFileSync(join(pureOut, "_internal/App.Pure.mjs"), "utf8");
      check(!pureJs.includes("_taut_coord.mjs"), "§0 pure project must NOT import _taut_coord.mjs (0 B unused)");
      check(!existsSync(join(pureOut, "_taut_coord.mjs")), "§0 pure project must NOT emit _taut_coord.mjs");

      // Client-realm compatibility (`realm shared` usable in `realm client`)
      const clientProj = mkTmp("taut_s1b_client_");
      writeProjFile(
        clientProj,
        "src/App/ClientUse.tt",
        `module App.ClientUse
level L1
realm client
import Std.Sync
pub fn ping() -> Int uses { Async } = {
  with_scope(fn(s) => {
    let d: Std.Sync.Deferred(Int) = Std.Sync.deferred_make(scope: s)
    let _ = Std.Sync.deferred_succeed(d: d, val: 1).await
    Std.Sync.deferred_await(d: d).await
  }).await
}
`,
      );
      const cChk = runBin(bin, ["--std-dir", stdDir, "--allow-unpinned-std", "check", "--json", clientProj]);
      check(cChk.status === 0, `§0 realm client must be allowed to import Std.Sync: ${cChk.stdout}`);

      console.log(`  [§0] Format, gzip-9 (${coordGz9} B <= 2,253 B, raw=${coordBytes.length} B), 0 shift(), 0 B unused, realm shared (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §1. Compile-Time Region Safety (ScopeEscapeForbidden) & Non-Wire Checks
    // -------------------------------------------------------------------------
    {
      const runNeg = (name: string, src: string, expectedCodes: string[]): void => {
        const negProj = mkTmp(`taut_s1b_neg_${name}_`);
        writeProjFile(negProj, "src/App/Neg.tt", src);
        const r = runBin(bin, ["--std-dir", stdDir, "--allow-unpinned-std", "check", "--json", negProj]);
        check(r.status !== 0, `§1 negative '${name}' must fail tautc check`);
        let codes: string[] = [];
        try {
          const parsed = JSON.parse(r.stdout.trim()) as { diagnostics?: Array<{ code: string }> };
          codes = (parsed.diagnostics ?? []).map((d) => d.code);
        } catch {
          codes = [];
        }
        check(
          expectedCodes.some((c) => codes.includes(c)),
          `§1 negative '${name}' expected one of [${expectedCodes.join(", ")}], got [${codes.join(", ")}]\n${r.stdout}`,
        );
      };

      runNeg(
        "deferred_escape",
        `module App.Neg
level L1
realm server
import Std.Sync
pub fn leak() -> Std.Sync.Deferred(Int) uses { Async } = {
  with_scope(fn(s) => Std.Sync.deferred_make(scope: s)).await
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      runNeg(
        "semaphore_escape",
        `module App.Neg
level L1
realm server
import Std.Sync
pub fn leak() -> Std.Sync.Semaphore fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => Std.Sync.semaphore_make(scope: s, permits: 2)?).await?
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      runNeg(
        "mutex_escape",
        `module App.Neg
level L1
realm server
import Std.Sync
pub fn leak() -> Std.Sync.Mutex uses { Async } = {
  with_scope(fn(s) => Std.Sync.mutex_make(scope: s)).await
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      runNeg(
        "latch_escape",
        `module App.Neg
level L1
realm server
import Std.Sync
pub fn leak() -> Std.Sync.Latch uses { Async } = {
  with_scope(fn(s) => Std.Sync.latch_make(scope: s, open: false)).await
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      runNeg(
        "supervisor_escape",
        `module App.Neg
level L1
realm server
import Std.Sync
pub fn leak() -> Std.Sync.Supervisor uses { Async } = {
  with_scope(fn(s) => Std.Sync.supervisor_make(scope: s)).await
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      runNeg(
        "fibermap_escape",
        `module App.Neg
level L1
realm server
import Std.Sync
pub fn leak() -> Std.Sync.FiberMap(Text) uses { Async } = {
  with_scope(fn(s) => Std.Sync.fibermap_make(scope: s)).await
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      console.log(`  [§1] Compile-time region safety (all 6 handle types blocked from escaping Scope, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // Build Full Integrated Sync Harness (`App.SyncHarness`)
    // -------------------------------------------------------------------------
    const proj = mkTmp("taut_s1b_full_");
    const outDir = join(proj, "out");

    writeProjFile(
      proj,
      "src/App/SyncHarness.tt",
      `module App.SyncHarness
level L1
realm server

import Core.Array
import Core.Option
import Std.Sync

pub error AppErr =
  | Boom
  | AbortInner

-- =========================================================================
-- §2. Deferred: multi-waiter, first-writer-wins, Outcome rendezvous, abort
-- =========================================================================
pub export fn def_multi_waiter_and_fww() -> (Bool, Bool, Bool, Bool, Array(Int)) uses { Async } = {
  with_scope(fn(s) => {
    let d: Std.Sync.Deferred(Int) = Std.Sync.deferred_make(scope: s)
    let done_before = Std.Sync.deferred_is_done(d: d)
    let t1 = Scope.spawn(s, fn() => Std.Sync.deferred_await(d: d).await)
    let t2 = Scope.spawn(s, fn() => Std.Sync.deferred_await(d: d).await)
    let t3 = Scope.spawn(s, fn() => Std.Sync.deferred_await(d: d).await)
    let t4 = Scope.spawn(s, fn() => Std.Sync.deferred_await(d: d).await)
    Scope.sleep(5).await
    let w1 = Std.Sync.deferred_succeed(d: d, val: 42).await
    let w2 = Std.Sync.deferred_succeed(d: d, val: 99).await
    let done_after = Std.Sync.deferred_is_done(d: d)
    let v1 = Task.join(t1).await
    let v2 = Task.join(t2).await
    let v3 = Task.join(t3).await
    let v4 = Task.join(t4).await
    let v5 = Std.Sync.deferred_await(d: d).await
    (done_before, done_after, w1, w2, [v1, v2, v3, v4, v5])
  }).await
}

pub export fn def_outcome_rendezvous() -> (Int, Text) uses { Async } = {
  with_scope(fn(s) => {
    let d_ok: Std.Sync.Deferred(Outcome(Int, Text)) = Std.Sync.deferred_make(scope: s)
    let d_err: Std.Sync.Deferred(Outcome(Int, Text)) = Std.Sync.deferred_make(scope: s)
    let _ = Std.Sync.deferred_succeed(d: d_ok, val: Ok(77)).await
    let _ = Std.Sync.deferred_succeed(d: d_err, val: Fail("remote_down")).await
    let a = match Std.Sync.deferred_await(d: d_ok).await {
      Ok(v) => v,
      Fail(_) => -1,
    }
    let b = match Std.Sync.deferred_await(d: d_err).await {
      Ok(_) => "",
      Fail(m) => m,
    }
    (a, b)
  }).await
}

pub export fn def_scope_abort_wakes_waiter() -> Bool uses { Async } = {
  with_scope(fn(outer) => {
    let waiter_started = Ref.new(false)
    let holder = Scope.spawn(outer, fn() => {
      Scope.timeout(10, fn() => {
        with_scope(fn(inner) => {
          let d: Std.Sync.Deferred(Int) = Std.Sync.deferred_make(scope: inner)
          let _t = Scope.spawn(inner, fn() => {
            Ref.set(waiter_started, true)
            let _ = Std.Sync.deferred_await(d: d).await
            ()
          })
          Scope.sleep(500).await
          ()
        }).await
      }).await
    })
    -- holder times out at 10ms, aborting inner scope & waking waiter with Interrupt
    let _ = Task.join(holder).await
    Ref.get(waiter_started)
  }).await
}

-- DPOR race test: two writers race on deferred_succeed -> assertion assumes
-- writer 1 ALWAYS wins, so DPOR MUST discover the schedule where writer 2 wins!
pub export fn sim_def_fww_race_bug() -> Bool uses { Async } = {
  with_scope(fn(s) => {
    let d: Std.Sync.Deferred(Int) = Std.Sync.deferred_make(scope: s)
    let w1 = Scope.spawn(s, fn() => Std.Sync.deferred_succeed(d: d, val: 1).await)
    let w2 = Scope.spawn(s, fn() => Std.Sync.deferred_succeed(d: d, val: 2).await)
    let _ = Task.join(w1).await
    let _ = Task.join(w2).await
    Std.Sync.deferred_await(d: d).await == 1
  }).await
}

-- Safe DPOR invariant: exactly ONE of two racing writers returns true, and
-- deferred_await observes that exact winner's value on EVERY schedule!
pub export fn sim_def_fww_invariant() -> Bool uses { Async } = {
  with_scope(fn(s) => {
    let d: Std.Sync.Deferred(Int) = Std.Sync.deferred_make(scope: s)
    let w1 = Scope.spawn(s, fn() => Std.Sync.deferred_succeed(d: d, val: 1).await)
    let w2 = Scope.spawn(s, fn() => Std.Sync.deferred_succeed(d: d, val: 2).await)
    let r1 = Task.join(w1).await
    let r2 = Task.join(w2).await
    let v = Std.Sync.deferred_await(d: d).await
    (r1 && !r2 && v == 1) || (!r1 && r2 && v == 2)
  }).await
}

-- =========================================================================
-- §3. Semaphore & Mutex: validation, FIFO fairness, 0 leaks, AB-BA DPOR
-- =========================================================================
pub export fn sem_bad_make(p: Int) -> Int fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let sem = Std.Sync.semaphore_make(scope: s, permits: p)?
    Std.Sync.semaphore_max_permits(sem: sem)
  }).await
}

pub export fn sem_bad_count(max_p: Int, req: Int) -> Int fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let sem = Std.Sync.semaphore_make(scope: s, permits: max_p)?
    Std.Sync.semaphore_with_permits(sem: sem, count: req, body: fn() => 1).await?
  }).await
}

pub export fn sem_try_bad_count(max_p: Int, req: Int) -> Int fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let sem = Std.Sync.semaphore_make(scope: s, permits: max_p)?
    match Std.Sync.semaphore_try_with_permits(sem: sem, count: req, body: fn() => 1).await? {
      Core.Option.Option.Some(v) => v,
      Core.Option.Option.None => 0,
    }
  }).await
}

pub export fn sem_fail_body_releases_permits() -> (Int, Int) fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let sem = Std.Sync.semaphore_make(scope: s, permits: 3)?
    let caught = Ref.new(0)
    try {
      let _ = Std.Sync.semaphore_with_permits_try(
        sem: sem,
        count: 3,
        body: fn() => fail AppErr.Boom,
      ).await?
      ()
    } catch {
      AppErr.Boom => Ref.set(caught, 1),
      AppErr.AbortInner => (),
      Std.Sync.SyncError.InvalidPermits => (),
      Std.Sync.SyncError.ExceedsMaxPermits => (),
      Std.Sync.SyncError.Closed => (),
      Std.Sync.SyncError.EmptyTasks => (),
      Std.Sync.SyncError.AllFailed => (),
      Std.Sync.SyncError.CrashLoop => (),
      Std.Sync.SyncError.InvalidConfig => (),
    }
    (Ref.get(caught), Std.Sync.semaphore_available(sem: sem))
  }).await
}

-- P0-6 regression: semaphore_try_with_permits / semaphore_try_with_permits_try /
-- mutex_try_with_lock / mutex_try_with_lock_try MUST propagate typed failures
-- instead of discarding them as Option.None, AND release all permits!
pub export fn p0_6_sem_try_propagates_sync_fail() -> (Int, Int) fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let sem = Std.Sync.semaphore_make(scope: s, permits: 3)?
    let caught = Ref.new(0)
    try {
      let opt = Std.Sync.semaphore_try_with_permits(
        sem: sem,
        count: 2,
        body: fn() => fail Std.Sync.SyncError.Closed,
      ).await?
      match opt {
        Core.Option.Option.Some(_) => Ref.set(caught, -1),
        Core.Option.Option.None => Ref.set(caught, -2),
      }
    } catch {
      Std.Sync.SyncError.Closed => Ref.set(caught, 1),
      Std.Sync.SyncError.InvalidPermits => (),
      Std.Sync.SyncError.ExceedsMaxPermits => (),
      Std.Sync.SyncError.EmptyTasks => (),
      Std.Sync.SyncError.AllFailed => (),
      Std.Sync.SyncError.CrashLoop => (),
      Std.Sync.SyncError.InvalidConfig => (),
    }
    (Ref.get(caught), Std.Sync.semaphore_available(sem: sem))
  }).await
}

pub export fn p0_6_sem_try_propagates_user_fail() -> (Int, Int) fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let sem = Std.Sync.semaphore_make(scope: s, permits: 3)?
    let caught = Ref.new(0)
    try {
      let opt = Std.Sync.semaphore_try_with_permits_try(
        sem: sem,
        count: 3,
        body: fn() => {
          Scope.sleep(1).await
          fail AppErr.Boom
        },
      ).await?
      match opt {
        Core.Option.Option.Some(_) => Ref.set(caught, -1),
        Core.Option.Option.None => Ref.set(caught, -2),
      }
    } catch {
      AppErr.Boom => Ref.set(caught, 1),
      AppErr.AbortInner => (),
      Std.Sync.SyncError.InvalidPermits => (),
      Std.Sync.SyncError.ExceedsMaxPermits => (),
      Std.Sync.SyncError.Closed => (),
      Std.Sync.SyncError.EmptyTasks => (),
      Std.Sync.SyncError.AllFailed => (),
      Std.Sync.SyncError.CrashLoop => (),
      Std.Sync.SyncError.InvalidConfig => (),
    }
    (Ref.get(caught), Std.Sync.semaphore_available(sem: sem))
  }).await
}

pub export fn p0_6_mutex_try_propagates_fails() -> (Int, Int, Int) uses { Async } = {
  with_scope(fn(s) => {
    let m = Std.Sync.mutex_make(scope: s)
    let c1 = Ref.new(0)
    let c2 = Ref.new(0)
    try {
      let opt = Std.Sync.mutex_try_with_lock(
        mutex: m,
        body: fn() => fail Std.Sync.SyncError.Closed,
      ).await?
      match opt {
        Core.Option.Option.Some(_) => Ref.set(c1, -1),
        Core.Option.Option.None => Ref.set(c1, -2),
      }
    } catch {
      Std.Sync.SyncError.Closed => Ref.set(c1, 1),
      Std.Sync.SyncError.InvalidPermits => (),
      Std.Sync.SyncError.ExceedsMaxPermits => (),
      Std.Sync.SyncError.EmptyTasks => (),
      Std.Sync.SyncError.AllFailed => (),
      Std.Sync.SyncError.CrashLoop => (),
      Std.Sync.SyncError.InvalidConfig => (),
    }
    try {
      let opt = Std.Sync.mutex_try_with_lock_try(
        mutex: m,
        body: fn() => fail AppErr.AbortInner,
      ).await?
      match opt {
        Core.Option.Option.Some(_) => Ref.set(c2, -1),
        Core.Option.Option.None => Ref.set(c2, -2),
      }
    } catch {
      AppErr.AbortInner => Ref.set(c2, 1),
      AppErr.Boom => (),
      Std.Sync.SyncError.InvalidPermits => (),
      Std.Sync.SyncError.ExceedsMaxPermits => (),
      Std.Sync.SyncError.Closed => (),
      Std.Sync.SyncError.EmptyTasks => (),
      Std.Sync.SyncError.AllFailed => (),
      Std.Sync.SyncError.CrashLoop => (),
      Std.Sync.SyncError.InvalidConfig => (),
    }
    (Ref.get(c1), Ref.get(c2), Std.Sync.semaphore_available(sem: m.sem))
  }).await
}

pub export fn sem_fifo_fairness_and_try() -> (Array(Int), Bool, Int) fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let sem = Std.Sync.semaphore_make(scope: s, permits: 4)?
    let order: Ref(Array(Int)) = Ref.new([])
    let try_barged = Ref.new(false)
    let hold_ready = Std.Sync.latch_make(scope: s, open: false)
    let release_hold = Std.Sync.latch_make(scope: s, open: false)

    -- Holder takes 2 of 4 permits (avail = 2)
    let holder = Scope.spawn(s, fn() => {
      Std.Sync.semaphore_with_permits(
        sem: sem,
        count: 2,
        body: fn() => {
          Std.Sync.latch_open(l: hold_ready).await
          Std.Sync.latch_await(l: release_hold).await
          ()
        },
      ).await?
    })

    Std.Sync.latch_await(l: hold_ready).await

    -- Waiter 1 needs 3 permits -> blocks at head of FIFO queue (avail = 2)
    let w1 = Scope.spawn(s, fn() => {
      Std.Sync.semaphore_with_permits(
        sem: sem,
        count: 3,
        body: fn() => {
          Ref.set(order, Array.push(Ref.get(order), value: 1))
          Scope.sleep(5).await
          ()
        },
      ).await?
    })
    Scope.sleep(5).await

    -- Waiter 2 needs 2 permits -> MUST queue behind Waiter 1 (strict FIFO, no barging!)
    let w2 = Scope.spawn(s, fn() => {
      Std.Sync.semaphore_with_permits(
        sem: sem,
        count: 2,
        body: fn() => {
          Ref.set(order, Array.push(Ref.get(order), value: 2))
          ()
        },
      ).await?
    })
    Scope.sleep(5).await

    -- try_with_permits(1) MUST return None while waiters are queued (no barging!)
    match Std.Sync.semaphore_try_with_permits(sem: sem, count: 1, body: fn() => 1).await? {
      Core.Option.Option.Some(_) => Ref.set(try_barged, true),
      Core.Option.Option.None => Ref.set(try_barged, false),
    }

    -- Release holder -> avail becomes 4 -> w1 runs FIRST, then w2 runs SECOND
    Std.Sync.latch_open(l: release_hold).await
    let _ = Task.join(holder).await
    let _ = Task.join(w1).await
    let _ = Task.join(w2).await
    (Ref.get(order), Ref.get(try_barged), Std.Sync.semaphore_available(sem: sem))
  }).await
}

pub export fn sem_cancel_head_unblocks_next() -> (Bool, Int) fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let sem = Std.Sync.semaphore_make(scope: s, permits: 4)?
    let hold_ready = Std.Sync.latch_make(scope: s, open: false)
    let release_hold = Std.Sync.latch_make(scope: s, open: false)
    let w2_ran = Ref.new(false)

    -- Holder takes 2 permits (avail = 2)
    let holder = Scope.spawn(s, fn() => {
      Std.Sync.semaphore_with_permits(
        sem: sem,
        count: 2,
        body: fn() => {
          Std.Sync.latch_open(l: hold_ready).await
          Std.Sync.latch_await(l: release_hold).await
          ()
        },
      ).await?
    })
    Std.Sync.latch_await(l: hold_ready).await

    -- Head waiter needs 3 permits, times out at 15ms (leaving avail = 2!)
    let w1 = Scope.spawn(s, fn() => {
      let _ = Std.Sync.race(
        scope: s,
        left: fn() => {
          let _ = Std.Sync.semaphore_with_permits(sem: sem, count: 3, body: fn() => 1).await?
          1
        },
        right: fn() => {
          Scope.sleep(15).await
          0
        },
      ).await?
      ()
    })
    Scope.sleep(5).await

    -- Second waiter needs 2 permits -> blocked behind w1, MUST wake immediately when w1 cancels!
    let w2 = Scope.spawn(s, fn() => {
      Std.Sync.semaphore_with_permits(
        sem: sem,
        count: 2,
        body: fn() => {
          Ref.set(w2_ran, true)
          ()
        },
      ).await?
    })

    let _ = Task.join(w1).await
    let _ = Task.join(w2).await
    Std.Sync.latch_open(l: release_hold).await
    let _ = Task.join(holder).await
    (Ref.get(w2_ran), Std.Sync.semaphore_available(sem: sem))
  }).await
}

pub export fn sem_cancel_at_await_zero_leaks() -> (Int, Int) fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let sem = Std.Sync.semaphore_make(scope: s, permits: 2)?
    let entered = Ref.new(0)
    -- Cancel while inside body at Scope.sleep (using race to interrupt deterministically)
    let _ = Std.Sync.race(
      scope: s,
      left: fn() => {
        let _ = Std.Sync.semaphore_with_permits(
          sem: sem,
          count: 2,
          body: fn() => {
            Ref.set(entered, Ref.get(entered) + 1)
            Scope.sleep(500).await
            1
          },
        ).await?
        1
      },
      right: fn() => {
        Scope.sleep(10).await
        0
      },
    ).await?
    -- Both permits MUST be back immediately!
    let av1 = Std.Sync.semaphore_available(sem: sem)
    -- Re-acquire all 2 permits to double-confirm 0 leaked permits!
    let got = Std.Sync.semaphore_with_permits(sem: sem, count: 2, body: fn() => 42).await?
    (av1 + got, Std.Sync.semaphore_available(sem: sem))
  }).await
}

fn mutex_cs_worker(
  m: Std.Sync.Mutex,
  in_cs: Ref(Int),
  violation: Ref(Bool),
) -> Unit
  fails Std.Sync.SyncError
  uses { Async }
= Std.Sync.mutex_with_lock(
  mutex: m,
  body: fn() => {
    let cur = Ref.get(in_cs) + 1
    Ref.set(in_cs, cur)
    if cur > 1 {
      Ref.set(violation, true)
    } else {
      ()
    }
    Scope.step_write("cs:work", fn() => ()).await
    Ref.set(in_cs, Ref.get(in_cs) - 1)
    ()
  },
).await?

pub export fn sim_mutex_mutual_exclusion() -> Bool fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let m = Std.Sync.mutex_make(scope: s)
    let in_cs = Ref.new(0)
    let violation = Ref.new(false)
    let f1 = Scope.spawn(s, fn() => mutex_cs_worker(m: m, in_cs: in_cs, violation: violation).await?)
    let f2 = Scope.spawn(s, fn() => mutex_cs_worker(m: m, in_cs: in_cs, violation: violation).await?)
    let f3 = Scope.spawn(s, fn() => mutex_cs_worker(m: m, in_cs: in_cs, violation: violation).await?)
    let _ = Task.join(f1).await
    let _ = Task.join(f2).await
    let _ = Task.join(f3).await
    !Ref.get(violation) && Ref.get(in_cs) == 0 && Std.Sync.semaphore_available(sem: m.sem) == 1
  }).await
}

-- AB-BA Semaphore Deadlock: Fiber 1 acquires A then B; Fiber 2 acquires B then A!
-- --sim --dpor MUST discover & shrink this Deadlock deterministically!
pub export fn sim_abba_deadlock_bug() -> Bool fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let sem_a = Std.Sync.semaphore_make(scope: s, permits: 1)?
    let sem_b = Std.Sync.semaphore_make(scope: s, permits: 1)?

    let f1 = Scope.spawn(s, fn() => {
      Std.Sync.semaphore_with_permits(
        sem: sem_a,
        count: 1,
        body: fn() => Std.Sync.semaphore_with_permits(sem: sem_b, count: 1, body: fn() => 1).await?,
      ).await?
    })

    let f2 = Scope.spawn(s, fn() => {
      Std.Sync.semaphore_with_permits(
        sem: sem_b,
        count: 1,
        body: fn() => Std.Sync.semaphore_with_permits(sem: sem_a, count: 1, body: fn() => 2).await?,
      ).await?
    })

    let r1 = Task.join(f1).await
    let r2 = Task.join(f2).await
    r1 + r2 == 3
  }).await
}

-- Fixed canonical lock order (A then B in both fibers): 0 deadlocks across ALL DPOR schedules!
pub export fn sim_abba_deadlock_fixed() -> Bool fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let sem_a = Std.Sync.semaphore_make(scope: s, permits: 1)?
    let sem_b = Std.Sync.semaphore_make(scope: s, permits: 1)?

    let f1 = Scope.spawn(s, fn() => {
      Std.Sync.semaphore_with_permits(
        sem: sem_a,
        count: 1,
        body: fn() => Std.Sync.semaphore_with_permits(sem: sem_b, count: 1, body: fn() => 1).await?,
      ).await?
    })

    let f2 = Scope.spawn(s, fn() => {
      Std.Sync.semaphore_with_permits(
        sem: sem_a,
        count: 1,
        body: fn() => Std.Sync.semaphore_with_permits(sem: sem_b, count: 1, body: fn() => 2).await?,
      ).await?
    })

    let r1 = Task.join(f1).await
    let r2 = Task.join(f2).await
    r1 + r2 == 3 && Std.Sync.semaphore_available(sem: sem_a) == 1 && Std.Sync.semaphore_available(sem: sem_b) == 1
  }).await
}

-- =========================================================================
-- §4. Latch: open/close/reusable/multi-waiter
-- =========================================================================
pub export fn latch_reusable_gate() -> (Bool, Bool, Bool, Int) uses { Async } = {
  with_scope(fn(s) => {
    let l_init_open = Std.Sync.latch_make(scope: s, open: true)
    let o0 = Std.Sync.latch_is_open(l: l_init_open)
    Std.Sync.latch_await(l: l_init_open).await

    let l = Std.Sync.latch_make(scope: s, open: false)
    let o1 = Std.Sync.latch_is_open(l: l)
    let woke = Ref.new(0)
    let w1 = Scope.spawn(s, fn() => {
      Std.Sync.latch_await(l: l).await
      Ref.set(woke, Ref.get(woke) + 1)
    })
    let w2 = Scope.spawn(s, fn() => {
      Std.Sync.latch_await(l: l).await
      Ref.set(woke, Ref.get(woke) + 1)
    })
    Scope.sleep(5).await
    Std.Sync.latch_open(l: l).await
    let o2 = Std.Sync.latch_is_open(l: l)
    let _ = Task.join(w1).await
    let _ = Task.join(w2).await

    -- Re-close and re-open (reusable gate!)
    Std.Sync.latch_close(l: l).await
    let w3 = Scope.spawn(s, fn() => {
      Std.Sync.latch_await(l: l).await
      Ref.set(woke, Ref.get(woke) + 1)
    })
    Scope.sleep(5).await
    Std.Sync.latch_open(l: l).await
    let _ = Task.join(w3).await
    (o0, o1, o2, Ref.get(woke))
  }).await
}

-- =========================================================================
-- §5. race & race_first_ok: losing fiber finalizers finish BEFORE return!
-- =========================================================================
pub export fn race_awaits_loser_lifo_finalizers() -> (Int, Bool, Array(Int)) uses { Async } = {
  with_scope(fn(s) => {
    let loser_done = Ref.new(false)
    let lifo: Ref(Array(Int)) = Ref.new([])
    let r = Std.Sync.race(
      scope: s,
      left: fn() => {
        Scope.sleep(5).await
        101
      },
      right: fn() => {
        with_scope(fn(rs) => {
          Scope.on_exit(rs, fn() => {
            Ref.set(lifo, Array.push(Ref.get(lifo), value: 1))
            Ref.set(loser_done, true)
          })
          Scope.on_exit(rs, fn() => {
            Scope.sleep(10).await
            Ref.set(lifo, Array.push(Ref.get(lifo), value: 2))
          })
          Scope.sleep(500).await
          202
        }).await
      },
    ).await
    -- IMMEDIATELY after race returns, loser's async LIFO finalizers MUST ALREADY BE DONE!
    let done_immediately = Ref.get(loser_done)
    let order_immediately = Ref.get(lifo)
    let val = match r {
      Std.Sync.RaceResult.Left(v) => v,
      Std.Sync.RaceResult.Right(v) => v,
    }
    (val, done_immediately, order_immediately)
  }).await
}

-- P0-6 regression: race MUST propagate typed failures from either left or right
-- instead of returning Right(undefined), while still awaiting loser finalizers!
pub export fn p0_6_race_propagates_left_fail() -> (Int, Bool) uses { Async } = {
  with_scope(fn(s) => {
    let loser_cleaned = Ref.new(false)
    let caught = Ref.new(0)
    try {
      let _r = Std.Sync.race(
        scope: s,
        left: fn() => {
          Scope.sleep(5).await
          fail AppErr.Boom
        },
        right: fn() => {
          with_scope(fn(rs) => {
            Scope.on_exit(rs, fn() => {
              Scope.sleep(8).await
              Ref.set(loser_cleaned, true)
            })
            Scope.sleep(500).await
            999
          }).await
        },
      ).await?
      Ref.set(caught, -1)
    } catch {
      AppErr.Boom => Ref.set(caught, 1),
      AppErr.AbortInner => Ref.set(caught, -2),
    }
    (Ref.get(caught), Ref.get(loser_cleaned))
  }).await
}

pub export fn p0_6_race_propagates_right_fail() -> (Int, Bool) uses { Async } = {
  with_scope(fn(s) => {
    let loser_cleaned = Ref.new(false)
    let caught = Ref.new(0)
    try {
      let _r = Std.Sync.race(
        scope: s,
        left: fn() => {
          with_scope(fn(ls) => {
            Scope.on_exit(ls, fn() => {
              Scope.sleep(8).await
              Ref.set(loser_cleaned, true)
            })
            Scope.sleep(500).await
            111
          }).await
        },
        right: fn() => {
          Scope.sleep(5).await
          fail AppErr.AbortInner
        },
      ).await?
      Ref.set(caught, -1)
    } catch {
      AppErr.AbortInner => Ref.set(caught, 1),
      AppErr.Boom => Ref.set(caught, -2),
    }
    (Ref.get(caught), Ref.get(loser_cleaned))
  }).await
}

pub export fn sim_race_loser_finalizer_invariant() -> Bool uses { Async } = {
  with_scope(fn(s) => {
    let left_fin = Ref.new(false)
    let right_fin = Ref.new(false)
    let r = Std.Sync.race(
      scope: s,
      left: fn() => {
        with_scope(fn(ls) => {
          Scope.on_exit(ls, fn() => {
            Scope.step_write("fin:left", fn() => Ref.set(left_fin, true)).await
          })
          Scope.step_write("race:step", fn() => ()).await
          1
        }).await
      },
      right: fn() => {
        with_scope(fn(rs) => {
          Scope.on_exit(rs, fn() => {
            Scope.step_write("fin:right", fn() => Ref.set(right_fin, true)).await
          })
          Scope.step_write("race:step", fn() => ()).await
          2
        }).await
      },
    ).await
    match r {
      Std.Sync.RaceResult.Left(_) => Ref.get(left_fin) && Ref.get(right_fin),
      Std.Sync.RaceResult.Right(_) => Ref.get(left_fin) && Ref.get(right_fin),
    }
  }).await
}

pub export fn race_first_ok_awaits_losers() -> (Int, Bool, Bool) fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let slow1_fin = Ref.new(false)
    let slow2_fin = Ref.new(false)
    let winner = Std.Sync.race_first_ok(
      scope: s,
      tasks: [
        fn() => {
          Scope.sleep(2).await
          Fail("fast_err")
        },
        fn() => {
          with_scope(fn(ls) => {
            Scope.on_exit(ls, fn() => {
              Scope.sleep(8).await
              Ref.set(slow1_fin, true)
            })
            Scope.sleep(500).await
            Ok(111)
          }).await
        },
        fn() => {
          Scope.sleep(6).await
          Ok(777)
        },
        fn() => {
          with_scope(fn(ls) => {
            Scope.on_exit(ls, fn() => {
              Scope.sleep(8).await
              Ref.set(slow2_fin, true)
            })
            Scope.sleep(500).await
            Ok(222)
          }).await
        },
      ],
    ).await?
    (winner, Ref.get(slow1_fin), Ref.get(slow2_fin))
  }).await
}

pub export fn race_first_ok_empty() -> Int fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let empty: Array(fn() -> Outcome(Int, Text) uses { Async }) = []
    Std.Sync.race_first_ok(scope: s, tasks: empty).await?
  }).await
}

pub export fn race_first_ok_all_failed() -> Int fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    Std.Sync.race_first_ok(
      scope: s,
      tasks: [
        fn() => {
          Scope.sleep(1).await
          Fail("e1")
        },
        fn() => {
          Scope.sleep(2).await
          Fail("e2")
        },
      ],
    ).await?
  }).await
}

-- =========================================================================
-- §6. Supervisor: recovery, backoff, crash-loop tripwire, rolling window
-- =========================================================================
pub export fn sup_invalid_config() -> Unit fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let sup = Std.Sync.supervisor_make(scope: s)
    Std.Sync.supervise_restart(
      sup: sup,
      policy: Std.Sync.RestartPolicy { max_restarts: -1, window_ms: 1000, base_delay_ms: 10, max_delay_ms: 50 },
      body: fn(_att) => Ok(()),
    ).await?
  }).await
}

pub export fn sup_recovers_with_finalizers() -> (Int, Int, Int, Int, Int) fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let sup = Std.Sync.supervisor_make(scope: s)
    let attempts = Ref.new(0)
    let cleanups = Ref.new(0)
    Std.Sync.supervise_restart(
      sup: sup,
      policy: Std.Sync.RestartPolicy { max_restarts: 3, window_ms: 5000, base_delay_ms: 5, max_delay_ms: 20 },
      body: fn(att) => {
        with_scope(fn(as_sc) => {
          Scope.on_exit(as_sc, fn() => Ref.set(cleanups, Ref.get(cleanups) + 1))
          Ref.set(attempts, att)
          if att < 3 {
            Fail("transient")
          } else {
            Ok(())
          }
        }).await
      },
    ).await?
    let st = Std.Sync.supervisor_stats(sup: sup)
    (Ref.get(attempts), Ref.get(cleanups), st.active_fibers, st.total_restarts, st.tripped_count)
  }).await
}

pub export fn sup_crash_loop_tripwire() -> (Bool, Int, Int, Int, Int) uses { Async } = {
  with_scope(fn(s) => {
    let sup = Std.Sync.supervisor_make(scope: s)
    let attempts = Ref.new(0)
    let tripped = Ref.new(false)
    try {
      Std.Sync.supervise_restart(
        sup: sup,
        policy: Std.Sync.RestartPolicy { max_restarts: 3, window_ms: 5000, base_delay_ms: 5, max_delay_ms: 20 },
        body: fn(att) => {
          Ref.set(attempts, att)
          Fail("always_crash")
        },
      ).await?
    } catch {
      Std.Sync.SyncError.CrashLoop => Ref.set(tripped, true),
      Std.Sync.SyncError.InvalidPermits => (),
      Std.Sync.SyncError.ExceedsMaxPermits => (),
      Std.Sync.SyncError.Closed => (),
      Std.Sync.SyncError.EmptyTasks => (),
      Std.Sync.SyncError.AllFailed => (),
      Std.Sync.SyncError.InvalidConfig => (),
    }
    let st = Std.Sync.supervisor_stats(sup: sup)
    (Ref.get(tripped), Ref.get(attempts), st.active_fibers, st.total_restarts, st.tripped_count)
  }).await
}

-- Virtual-clock rolling-window eviction test (runs in 0ms under --sim!):
-- Each attempt runs for 60ms before failing (window_ms = 50ms, max_restarts = 1),
-- so old crashes expire out of the rolling window and it succeeds on attempt 4!
pub export fn sim_sup_rolling_window_eviction() -> Bool fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let sup = Std.Sync.supervisor_make(scope: s)
    Std.Sync.supervise_restart(
      sup: sup,
      policy: Std.Sync.RestartPolicy { max_restarts: 1, window_ms: 50, base_delay_ms: 10, max_delay_ms: 40 },
      body: fn(att) => {
        Scope.sleep(60).await
        if att < 4 {
          Fail("spaced_crash")
        } else {
          Ok(())
        }
      },
    ).await?
    let st = Std.Sync.supervisor_stats(sup: sup)
    st.total_restarts == 3 && st.tripped_count == 0 && st.active_fibers == 0
  }).await
}

-- =========================================================================
-- §7. FiberMap: latest-wins cancellation, key isolation, churn 0 leaks
-- =========================================================================
pub export fn fm_latest_wins_strict_ordering() -> (Array(Int), Bool, Int) fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let fm: Std.Sync.FiberMap(StaticText) = Std.Sync.fibermap_make(scope: s)
    let events: Ref(Array(Int)) = Ref.new([])
    let k1_started = Std.Sync.latch_make(scope: s, open: false)
    let k2_done = Ref.new(false)

    -- Start independent key "k2" (must NOT be disrupted by "k1" replacements!)
    Std.Sync.fibermap_run_latest(
      fm: fm,
      key: "k2",
      body: fn() => {
        Scope.sleep(25).await
        Ref.set(k2_done, true)
      },
    ).await?

    -- Start key "k1" run #1 with async Scope.on_exit
    Std.Sync.fibermap_run_latest(
      fm: fm,
      key: "k1",
      body: fn() => {
        with_scope(fn(fs) => {
          Scope.on_exit(fs, fn() => {
            Scope.sleep(10).await
            Ref.set(events, Array.push(Ref.get(events), value: 12))
          })
          Ref.set(events, Array.push(Ref.get(events), value: 11))
          Std.Sync.latch_open(l: k1_started).await
          Scope.sleep(500).await
          Ref.set(events, Array.push(Ref.get(events), value: 19))
        }).await
      },
    ).await?

    Std.Sync.latch_await(l: k1_started).await

    -- Replace key "k1" with run #2 -> MUST cancel & finish run #1's on_exit (12)
    -- STRICTLY BEFORE run #2 starts (21)!
    Std.Sync.fibermap_run_latest(
      fm: fm,
      key: "k1",
      body: fn() => {
        Ref.set(events, Array.push(Ref.get(events), value: 21))
        Scope.sleep(5).await
        Ref.set(events, Array.push(Ref.get(events), value: 22))
      },
    ).await?

    Std.Sync.fibermap_await_all(fm: fm).await
    (Ref.get(events), Ref.get(k2_done), Std.Sync.fibermap_size(fm: fm))
  }).await
}

pub export fn fm_cancel_and_unknown_key() -> (Bool, Bool, Bool, Int) fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let fm: Std.Sync.FiberMap(StaticText) = Std.Sync.fibermap_make(scope: s)
    let started = Std.Sync.latch_make(scope: s, open: false)
    let cleaned = Ref.new(false)
    Std.Sync.fibermap_run_latest(
      fm: fm,
      key: "job",
      body: fn() => {
        with_scope(fn(fs) => {
          Scope.on_exit(fs, fn() => Ref.set(cleaned, true))
          Std.Sync.latch_open(l: started).await
          Scope.sleep(500).await
        }).await
      },
    ).await?
    Std.Sync.latch_await(l: started).await
    let c1 = Std.Sync.fibermap_cancel(fm: fm, key: "job").await
    let c2 = Std.Sync.fibermap_cancel(fm: fm, key: "missing").await
    (c1, c2, Ref.get(cleaned), Std.Sync.fibermap_size(fm: fm))
  }).await
}

fn fm_churn_rec(
  fm: Std.Sync.FiberMap(Int),
  rem: Int,
  cleaned: Ref(Int),
) -> Unit
  fails Std.Sync.SyncError
  uses { Async }
= if rem <= 0 {
  ()
} else {
  Std.Sync.fibermap_run_latest(
    fm: fm,
    key: rem % 4,
    body: fn() => {
      with_scope(fn(fs) => {
        Scope.on_exit(fs, fn() => Ref.set(cleaned, Ref.get(cleaned) + 1))
        Scope.sleep(50).await
      }).await
    },
  ).await?
  fm_churn_rec(fm: fm, rem: rem - 1, cleaned: cleaned).await?
}

pub export fn fm_churn_zero_leaks(n: Int) -> (Int, Int) fails Std.Sync.SyncError uses { Async } = {
  let cleaned = Ref.new(0)
  let sz = with_scope(fn(s) => {
    let fm: Std.Sync.FiberMap(Int) = Std.Sync.fibermap_make(scope: s)
    fm_churn_rec(fm: fm, rem: n, cleaned: cleaned).await?
    let _ = Std.Sync.fibermap_cancel(fm: fm, key: 0).await
    let _ = Std.Sync.fibermap_cancel(fm: fm, key: 1).await
    let _ = Std.Sync.fibermap_cancel(fm: fm, key: 2).await
    let _ = Std.Sync.fibermap_cancel(fm: fm, key: 3).await
    Std.Sync.fibermap_size(fm: fm)
  }).await
  (Ref.get(cleaned), sz)
}

-- DPOR test: concurrent 3-way fibermap_run_latest on the SAME key NEVER has
-- two concurrent active bodies for that key!
fn fm_overlap_job(
  active: Ref(Int),
  overlap: Ref(Bool),
) -> Unit
  uses { Async }
= with_scope(fn(fs) => {
  let cur = Ref.get(active) + 1
  Ref.set(active, cur)
  if cur > 1 {
    Ref.set(overlap, true)
  } else {
    ()
  }
  Scope.on_exit(fs, fn() => Ref.set(active, Ref.get(active) - 1))
  Scope.step_write("fm:job", fn() => ()).await
  ()
}).await

pub export fn sim_fm_concurrent_latest_no_overlap() -> Bool fails Std.Sync.SyncError uses { Async } = {
  with_scope(fn(s) => {
    let fm: Std.Sync.FiberMap(StaticText) = Std.Sync.fibermap_make(scope: s)
    let active = Ref.new(0)
    let overlap = Ref.new(false)
    let c1 = Scope.spawn(s, fn() => Std.Sync.fibermap_run_latest(fm: fm, key: "same", body: fn() => fm_overlap_job(active: active, overlap: overlap).await).await?)
    let c2 = Scope.spawn(s, fn() => Std.Sync.fibermap_run_latest(fm: fm, key: "same", body: fn() => fm_overlap_job(active: active, overlap: overlap).await).await?)
    let c3 = Scope.spawn(s, fn() => Std.Sync.fibermap_run_latest(fm: fm, key: "same", body: fn() => fm_overlap_job(active: active, overlap: overlap).await).await?)
    let _ = Task.join(c1).await
    let _ = Task.join(c2).await
    let _ = Task.join(c3).await
    Std.Sync.fibermap_await_all(fm: fm).await
    !Ref.get(overlap) && Ref.get(active) == 0 && Std.Sync.fibermap_size(fm: fm) == 0
  }).await
}
`,
    );

    const chk = runBin(bin, ["--std-dir", stdDir, "--allow-unpinned-std", "check", "--json", proj]);
    check(chk.status === 0, `full sync harness check failed:\n${chk.stdout}\n${chk.stderr}`);
    assert(chk.status === 0, "Cannot continue without passing tautc check");

    const bld = runBin(bin, ["--std-dir", stdDir, "--allow-unpinned-std", "build", "--js", "--no-cache", proj, "--out", outDir]);
    check(bld.status === 0, `full sync harness build failed:\n${bld.stdout}\n${bld.stderr}`);
    assert(bld.status === 0, "Cannot continue without passing tautc build");

    cpSync(join(STD_DIR, "runtime/_taut_coord.mjs"), join(outDir, "_taut_coord.mjs"));

    const mod = await import(pathToFileURL(join(outDir, "App.SyncHarness.mjs")).href);
    const internalMod = await import(pathToFileURL(join(outDir, "_internal/App.SyncHarness.mjs")).href);
    const coordRt = await import(pathToFileURL(join(outDir, "_taut_coord.mjs")).href);
    const asyncRt = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_async.mjs")).href);
    const simRt = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_sim.mjs")).href);

    // -------------------------------------------------------------------------
    // §2. Deferred
    // -------------------------------------------------------------------------
    {
      const r = await mod.def_multi_waiter_and_fww();
      check(
        r.ok &&
          r.value[0] === false &&
          r.value[1] === true &&
          r.value[2] === true &&
          r.value[3] === false &&
          JSON.stringify(r.value[4]) === "[42,42,42,42,42]",
        `§2 def_multi_waiter_and_fww mismatch: ${JSON.stringify(r)}`,
      );

      const oc = await mod.def_outcome_rendezvous();
      check(
        oc.ok && oc.value[0] === 77 && oc.value[1] === "remote_down",
        `§2 def_outcome_rendezvous mismatch: ${JSON.stringify(oc)}`,
      );

      // Scope-abort wakes waiter with Interrupt (timeout propagates from holder)
      let abortedWoke = false;
      try {
        const ab = await mod.def_scope_abort_wakes_waiter();
        abortedWoke = !ab.ok;
      } catch (e: any) {
        abortedWoke = Boolean(e?._tautTimeout || e?._tautInterrupt);
      }
      check(abortedWoke, "§2 def_scope_abort_wakes_waiter must abort inner scope & wake waiter cleanly");

      // Direct scope-abort Deferred wakeup check (outer fiber awaits inner-scope Deferred)
      let directInt = false;
      await asyncRt.runAsync(async (root: any) => {
        let defId = 0;
        const innerStarted = coordRt.h_mk(root, "l", 0)[0];
        const innerTask = root.spawn(async (fc: any) => {
          defId = coordRt.h_mk(fc, "d", 0)[0];
          coordRt.g_set(innerStarted, true, undefined, false);
          await fc.sleep(500);
        });
        await coordRt.g_wait(root.signal, innerStarted);
        const waitP = coordRt.g_wait(root.signal, defId);
        innerTask.cancel();
        try {
          await waitP;
        } catch (e: any) {
          directInt = Boolean(e?._tautInterrupt);
        }
        await innerTask.join().catch(() => {});
      });
      check(directInt, "§2 closing owning Scope(r) must wake external Deferred waiter with TautInterruptError");

      // DPOR discovers first-writer-wins race
      const defRaceBug = await simRt.runSimulation(
        (ctx: unknown) => internalMod._fn$App_DSyncHarness$sim_def_fww_race_bug$raw(ctx),
        { seed: 1, maxSchedules: 32, dpor: true, shrink: true },
      );
      check(
        defRaceBug.ok === false && defRaceBug.schedulesExplored >= 2,
        `§2 DPOR must discover Deferred FWW race: ${JSON.stringify(defRaceBug)}`,
      );

      const defInv = await simRt.runSimulation(
        (ctx: unknown) => internalMod._fn$App_DSyncHarness$sim_def_fww_invariant$raw(ctx),
        { seed: 1, maxSchedules: 32, dpor: true, shrink: true },
      );
      check(
        defInv.ok === true && defInv.schedulesExplored >= 2,
        `§2 Deferred FWW invariant must pass all DPOR schedules: ${JSON.stringify(defInv)}`,
      );

      console.log(`  [§2] Deferred (multi-waiter, FWW, Outcome, scope-abort wakeup, DPOR, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. Semaphore & Mutex (Validation, FIFO, Cancel 0-Leaks, AB-BA DPOR!)
    // -------------------------------------------------------------------------
    {
      for (const bad of [0, -1, -10]) {
        const r = await mod.sem_bad_make(bad);
        check(!r.ok && errKind(r).includes("InvalidPermits"), `§3 sem_bad_make(${bad}) must fail InvalidPermits: ${JSON.stringify(r)}`);
      }
      const badC0 = await mod.sem_bad_count(3, 0);
      check(!badC0.ok && errKind(badC0).includes("InvalidPermits"), `§3 count=0 must fail InvalidPermits: ${JSON.stringify(badC0)}`);

      const badOver = await mod.sem_bad_count(3, 4);
      check(!badOver.ok && errKind(badOver).includes("ExceedsMaxPermits"), `§3 count>max must fail ExceedsMaxPermits immediately: ${JSON.stringify(badOver)}`);

      const badTryOver = await mod.sem_try_bad_count(3, 5);
      check(!badTryOver.ok && errKind(badTryOver).includes("ExceedsMaxPermits"), `§3 try count>max must fail ExceedsMaxPermits: ${JSON.stringify(badTryOver)}`);

      const failRel = await mod.sem_fail_body_releases_permits();
      check(
        failRel.ok && failRel.value[0] === 1 && failRel.value[1] === 3,
        `§3 failing body must release all permits: ${JSON.stringify(failRel)}`,
      );

      // P0-6 regression assertions: try_with_permits / try_with_lock propagate typed failures
      const p06SemSync = await mod.p0_6_sem_try_propagates_sync_fail();
      check(
        p06SemSync.ok && p06SemSync.value[0] === 1 && p06SemSync.value[1] === 3,
        `§3 P0-6 semaphore_try_with_permits must propagate SyncError (not Option.None) & release permits: ${JSON.stringify(p06SemSync)}`,
      );

      const p06SemUser = await mod.p0_6_sem_try_propagates_user_fail();
      check(
        p06SemUser.ok && p06SemUser.value[0] === 1 && p06SemUser.value[1] === 3,
        `§3 P0-6 semaphore_try_with_permits_try must propagate user error (not Option.None) & release permits: ${JSON.stringify(p06SemUser)}`,
      );

      const p06Mutex = await mod.p0_6_mutex_try_propagates_fails();
      check(
        p06Mutex.ok && p06Mutex.value[0] === 1 && p06Mutex.value[1] === 1 && p06Mutex.value[2] === 1,
        `§3 P0-6 mutex_try_with_lock(_try) must propagate typed failures & release lock: ${JSON.stringify(p06Mutex)}`,
      );

      const fifo = await mod.sem_fifo_fairness_and_try();
      check(
        fifo.ok &&
          JSON.stringify(fifo.value[0]) === "[1,2]" &&
          fifo.value[1] === false &&
          fifo.value[2] === 4,
        `§3 FIFO fairness + non-barging try mismatch: ${JSON.stringify(fifo)}`,
      );

      const cancelHead = await mod.sem_cancel_head_unblocks_next();
      check(
        cancelHead.ok && cancelHead.value[0] === true && cancelHead.value[1] === 4,
        `§3 cancelling head waiter must unblock next waiter with 0 permit leaks: ${JSON.stringify(cancelHead)}`,
      );

      const cancelAwait = await mod.sem_cancel_at_await_zero_leaks();
      check(
        cancelAwait.ok && cancelAwait.value[0] === 44 && cancelAwait.value[1] === 2,
        `§3 cancel at await must leak 0 permits: ${JSON.stringify(cancelAwait)}`,
      );

      // Adversarial cancel-at-every-await-point test on BOTH live FiberContext & SimFiberContext!
      for (const mode of ["live", "sim"] as const) {
        const runMode = async (fn: (ctx: any) => Promise<void>) => {
          if (mode === "live") {
            await asyncRt.runAsync(fn);
          } else {
            const sr = await simRt.runSimulation(async (ctx: any) => {
              await fn(ctx);
              return true;
            }, { seed: 9, maxSchedules: 8, dpor: false });
            check(sr.ok === true, `§3 cancel-at-every-await (${mode}) sim failed: ${JSON.stringify(sr)}`);
          }
        };

        await runMode(async (root: any) => {
          const [semId] = coordRt.h_mk(root, "s", 2);
          // 1. Pre-aborted scope before acquire
          await root.withScope(async (sc: any) => {
            (sc.scope.abort ?? sc.scope.ab).call(sc.scope);
            let threw = false;
            try {
              await coordRt.sem_run(sc, semId, 1, false, () => 1);
            } catch {
              threw = true;
            }
            check(threw && coordRt.h_get(semId, "s") === 2, `§3 (${mode}) pre-abort leaked permits`);
          });
          // 2. Cancel while queued waiting for permits
          const hold = root.spawn((fc: any) =>
            coordRt.sem_run(fc, semId, 2, false, async (u: any) => {
              await u.sleep(50);
            }),
          );
          await root.sleep(5);
          const waiter = root.spawn((fc: any) =>
            coordRt.sem_run(fc, semId, 1, false, async () => 1),
          );
          await root.sleep(5);
          waiter.cancel();
          await waiter.join().catch(() => {});
          hold.cancel();
          await hold.join().catch(() => {});
          check(coordRt.h_get(semId, "s") === 2, `§3 (${mode}) queued cancel leaked permits: avail=${coordRt.h_get(semId, "s")}`);

          // 3. Cancel right inside body across 20 rapid iterations
          for (let k = 0; k < 20; k++) {
            const t = root.spawn((fc: any) =>
              coordRt.sem_run(fc, semId, 2, false, async (u: any) => {
                await u.sleep(100);
                return 1;
              }),
            );
            await root.sleep(1);
            t.cancel();
            await t.join().catch(() => {});
            check(coordRt.h_get(semId, "s") === 2, `§3 (${mode}) iter=${k} body-cancel leaked permits`);
          }

          // 4. Exact same-tick handoff + abort race (cancel waiter on same tick permit releases!)
          for (let k = 0; k < 10; k++) {
            const [gateId] = coordRt.h_mk(root, "l", 0);
            const hTask = root.spawn((fc: any) =>
              coordRt.sem_run(fc, semId, 2, false, async (u: any) => {
                await coordRt.g_wait(u.signal, gateId);
                return 1;
              }),
            );
            await root.sleep(1);
            const wTask = root.spawn((fc: any) =>
              coordRt.sem_run(fc, semId, 2, false, async (u: any) => {
                await u.sleep(50);
                return 2;
              }),
            );
            await root.sleep(1);
            // Release holder AND cancel waiter on the exact same turn!
            coordRt.g_set(gateId, true, undefined, false);
            wTask.cancel();
            await Promise.allSettled([hTask.join(), wTask.join()]);
            check(coordRt.h_get(semId, "s") === 2, `§3 (${mode}) iter=${k} same-tick handoff-abort leaked permits`);
          }
        });
      }

      // Mutex mutual exclusion under DPOR
      const mutexDpor = await simRt.runSimulation(
        (ctx: unknown) => internalMod._fn$App_DSyncHarness$sim_mutex_mutual_exclusion$raw(ctx),
        { seed: 7, maxSchedules: 32, dpor: true, shrink: true },
      );
      check(
        mutexDpor.ok === true && mutexDpor.schedulesExplored >= 2,
        `§3 Mutex mutual exclusion must pass all DPOR schedules: ${JSON.stringify(mutexDpor)}`,
      );

      // Strict ZERO-LEAK check after all §2 + §3 live & non-deadlock sim tests
      const preDeadlockStats = coordRt.getCoordRuntimeStats();
      check(
        preDeadlockStats.handles === 0 &&
          preDeadlockStats.waiters === 0 &&
          preDeadlockStats.listeners === 0 &&
          preDeadlockStats.fibers === 0,
        `§3 ZERO-LEAK invariant violated before intentional deadlock test: ${JSON.stringify(preDeadlockStats)}`,
      );

      // AB-BA Semaphore Deadlock MUST be caught & shrunk by `--sim --dpor`!
      const abbaBug = await simRt.runSimulation(
        (ctx: unknown) => internalMod._fn$App_DSyncHarness$sim_abba_deadlock_bug$raw(ctx),
        { seed: 42, maxSchedules: 32, dpor: true, shrink: true },
      );
      check(
        abbaBug.ok === false && String(abbaBug.failure).includes("Deadlock"),
        `§3 AB-BA semaphore deadlock MUST be caught by --sim --dpor: ${JSON.stringify(abbaBug)}`,
      );
      check(
        Array.isArray(abbaBug.trace) &&
          abbaBug.trace.length > 0 &&
          abbaBug.shrunkSwitches <= abbaBug.originalSwitches,
        `§3 AB-BA deadlock must produce shrunk trace: ${JSON.stringify(abbaBug)}`,
      );

      // Canonical lock order MUST pass ALL DPOR schedules with 0 deadlocks!
      const abbaFixed = await simRt.runSimulation(
        (ctx: unknown) => internalMod._fn$App_DSyncHarness$sim_abba_deadlock_fixed$raw(ctx),
        { seed: 42, maxSchedules: 32, dpor: true, shrink: true },
      );
      check(
        abbaFixed.ok === true && abbaFixed.schedulesExplored >= 2,
        `§3 canonical-order semaphores must pass all DPOR schedules: ${JSON.stringify(abbaFixed)}`,
      );

      const postAbbaStats = coordRt.getCoordRuntimeStats();

      console.log(
        `  [§3] Semaphore & Mutex (validation, FIFO, cancel-at-every-await 0 leaks, AB-BA Deadlock caught in ${abbaBug.schedulesExplored} scheds & shrunk ${abbaBug.originalSwitches}->${abbaBug.shrunkSwitches} switches, ${engine}): OK`,
      );
    }

    const baselineStats = coordRt.getCoordRuntimeStats();

    // -------------------------------------------------------------------------
    // §4. Latch
    // -------------------------------------------------------------------------
    {
      const lg = await mod.latch_reusable_gate();
      check(
        lg.ok && lg.value[0] === true && lg.value[1] === false && lg.value[2] === true && lg.value[3] === 3,
        `§4 latch_reusable_gate mismatch: ${JSON.stringify(lg)}`,
      );

      // Scope-abort wakes Latch waiter with Interrupt
      let latchInt = false;
      await asyncRt.runAsync(async (root: any) => {
        let latchId = 0;
        const ready = coordRt.h_mk(root, "l", 0)[0];
        const owner = root.spawn(async (fc: any) => {
          latchId = coordRt.h_mk(fc, "l", 0)[0];
          coordRt.g_set(ready, true, undefined, false);
          await fc.sleep(500);
        });
        await coordRt.g_wait(root.signal, ready);
        const wp = coordRt.g_wait(root.signal, latchId);
        owner.cancel();
        try {
          await wp;
        } catch (e: any) {
          latchInt = Boolean(e?._tautInterrupt);
        }
        await owner.join().catch(() => {});
      });
      check(latchInt, "§4 Latch waiter must wake with TautInterruptError on owning scope abort");

      console.log(`  [§4] Latch (initial open/closed, multi-waiter, reusable open/close, scope-abort wakeup, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §5. race & race_first_ok
    // -------------------------------------------------------------------------
    {
      const r2 = await mod.race_awaits_loser_lifo_finalizers();
      check(
        r2.ok &&
          r2.value[0] === 101 &&
          r2.value[1] === true &&
          JSON.stringify(r2.value[2]) === "[2,1]",
        `§5 race must await loser's LIFO on_exit finalizers BEFORE returning: ${JSON.stringify(r2)}`,
      );

      const simRace = await simRt.runSimulation(
        (ctx: unknown) => internalMod._fn$App_DSyncHarness$sim_race_loser_finalizer_invariant$raw(ctx),
        { seed: 3, maxSchedules: 32, dpor: true, shrink: true },
      );
      check(
        simRace.ok === true && simRace.schedulesExplored >= 2,
        `§5 race loser-finalizer invariant must pass ALL DPOR schedules: ${JSON.stringify(simRace)}`,
      );

      const rfok = await mod.race_first_ok_awaits_losers();
      check(
        rfok.ok && rfok.value[0] === 777 && rfok.value[1] === true && rfok.value[2] === true,
        `§5 race_first_ok must return first Ok and await ALL losers' finalizers BEFORE returning: ${JSON.stringify(rfok)}`,
      );

      const rfEmpty = await mod.race_first_ok_empty();
      check(!rfEmpty.ok && errKind(rfEmpty).includes("EmptyTasks"), `§5 empty tasks must fail EmptyTasks: ${JSON.stringify(rfEmpty)}`);

      const rfAllFail = await mod.race_first_ok_all_failed();
      check(!rfAllFail.ok && errKind(rfAllFail).includes("AllFailed"), `§5 all-failed tasks must fail AllFailed: ${JSON.stringify(rfAllFail)}`);

      // P0-6 regression assertions: race propagates typed failures from left & right while awaiting loser finalizers
      const p06RaceL = await mod.p0_6_race_propagates_left_fail();
      check(
        p06RaceL.ok && p06RaceL.value[0] === 1 && p06RaceL.value[1] === true,
        `§5 P0-6 race must propagate left typed failure (not Right(undefined)) & await loser finalizer: ${JSON.stringify(p06RaceL)}`,
      );

      const p06RaceR = await mod.p0_6_race_propagates_right_fail();
      check(
        p06RaceR.ok && p06RaceR.value[0] === 1 && p06RaceR.value[1] === true,
        `§5 P0-6 race must propagate right typed failure (not Right(undefined)) & await loser finalizer: ${JSON.stringify(p06RaceR)}`,
      );

      console.log(`  [§5] race & race_first_ok (loser LIFO finalizers finished BEFORE return, live + DPOR, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §6. Supervisor (Recovery, Backoff, Crash-Loop Tripwire, Rolling Window)
    // -------------------------------------------------------------------------
    {
      const badCfg = await mod.sup_invalid_config();
      check(!badCfg.ok && errKind(badCfg).includes("InvalidConfig"), `§6 invalid config must fail InvalidConfig: ${JSON.stringify(badCfg)}`);

      const rec = await mod.sup_recovers_with_finalizers();
      check(
        rec.ok &&
          rec.value[0] === 3 &&
          rec.value[1] === 3 &&
          rec.value[2] === 0 &&
          rec.value[3] === 2 &&
          rec.value[4] === 0,
        `§6 sup_recovers_with_finalizers mismatch: ${JSON.stringify(rec)}`,
      );

      const trip = await mod.sup_crash_loop_tripwire();
      check(
        trip.ok &&
          trip.value[0] === true &&
          trip.value[1] === 4 &&
          trip.value[2] === 0 &&
          trip.value[3] === 3 &&
          trip.value[4] === 1,
        `§6 sup_crash_loop_tripwire mismatch: ${JSON.stringify(trip)}`,
      );

      // Deterministic virtual-clock rolling-window eviction (0 ms wall clock!)
      const simWin = await simRt.runSimulation(
        (ctx: unknown) => internalMod._fn$App_DSyncHarness$sim_sup_rolling_window_eviction$raw(ctx),
        { seed: 5, maxSchedules: 8, dpor: false },
      );
      check(
        simWin.ok === true,
        `§6 virtual-clock rolling-window eviction failed: ${JSON.stringify(simWin)}`,
      );

      console.log(`  [§6] Supervisor (recovery, per-attempt finalizers, crash-loop tripwire, virtual-clock window, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §7. FiberMap (Latest-Wins Ordering, Key Isolation, Churn & DPOR, 0 Leaks)
    // -------------------------------------------------------------------------
    {
      const fmOrd = await mod.fm_latest_wins_strict_ordering();
      check(
        fmOrd.ok &&
          JSON.stringify(fmOrd.value[0]) === "[11,12,21,22]" &&
          fmOrd.value[1] === true &&
          fmOrd.value[2] === 0,
        `§7 FiberMap latest-wins must finish prev on_exit (12) strictly BEFORE next start (21): ${JSON.stringify(fmOrd)}`,
      );

      const fmCan = await mod.fm_cancel_and_unknown_key();
      check(
        fmCan.ok &&
          fmCan.value[0] === true &&
          fmCan.value[1] === false &&
          fmCan.value[2] === true &&
          fmCan.value[3] === 0,
        `§7 fibermap_cancel mismatch: ${JSON.stringify(fmCan)}`,
      );

      const fmChurn = await mod.fm_churn_zero_leaks(200);
      check(
        fmChurn.ok && fmChurn.value[0] === 200 && fmChurn.value[1] === 0,
        `§7 FiberMap 200-cycle churn mismatch (expected 200 cleanups, 0 active): ${JSON.stringify(fmChurn)}`,
      );

      const simFm = await simRt.runSimulation(
        (ctx: unknown) => internalMod._fn$App_DSyncHarness$sim_fm_concurrent_latest_no_overlap$raw(ctx),
        { seed: 11, maxSchedules: 32, dpor: true, shrink: true },
      );
      check(
        simFm.ok === true && simFm.schedulesExplored >= 2,
        `§7 FiberMap concurrent latest-wins DPOR invariant failed: ${JSON.stringify(simFm)}`,
      );

      // Strict ZERO-LEAK check across §4 + §5 + §6 + §7 (0 delta beyond abandoned deadlock sim)!
      const stats = coordRt.getCoordRuntimeStats();
      check(
        stats.handles === baselineStats.handles &&
          stats.waiters === baselineStats.waiters &&
          stats.listeners === baselineStats.listeners &&
          stats.fibers === 0,
        `§7 ZERO-LEAK invariant violated: got ${JSON.stringify(stats)}, baseline=${JSON.stringify(baselineStats)}`,
      );

      console.log(`  [§7] FiberMap (latest-wins finalizer order, key isolation, 200-cycle churn, DPOR, 0 leaks, ${engine}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\nSummary (${engine}): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
