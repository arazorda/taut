/**
 * RFC-0002 Stage 1b/Stage 4 — Pure L3 Verified Resilience & Scheduling Cores
 * (`Std.Schedule`, `Std.CircuitBreaker`, `Std.RateLimiter`)
 * Dual-Runtime Differential, Z3 `verify --ci`, C99 & Standalone WASM Suite
 * (`diff_rfc2_resilience_l3.ts`)
 *
 * Runs identically under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_resilience_l3.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_rfc2_resilience_l3.ts --bin <path-to-tautc>
 *
 * Covers:
 *   §1. `tautc fmt --check`, `level L3`, `realm shared`, zero `uses`/FFI, and
 *       importability from `realm client`, `realm server`, and `realm shared`.
 *   §2. `tautc verify --ci --no-cache` on all 3 modules + an L3 consumer module:
 *       100% bare Z3 `Proved` (`allProved: true`, `0` unproven, `0` `ProvedModulo`,
 *       `0` `zombieZ3`).
 *   §3. Dual-engine JS + `tautc run` interpreter differential parity:
 *       - `Std.Schedule`: Fixed, Exponential (Full/Equal/None jitter, 53-bit cap safety
 *         up to attempt=1e9), MaxAttempts, MaxElapsed, Intersect, AndThen phase shift,
 *         and `retry_decision` non-retryable short-circuit.
 *       - `Std.CircuitBreaker`: epoch-fenced `ProbeToken`, cooldown rejection & clock-skew
 *         safety, HalfOpen `max_probes` bound, `on_cancel` slot release without failure,
 *         stale-epoch delayed probe rejection, post-recovery epoch bump, 10,000-year ms.
 *       - `Std.RateLimiter`: exact scaled-tick GCRA at 300/s, 700/s, 2,000/s (defeating
 *         integer `period/rate` rounding drift), `from_interval_ms`, multi-unit `cost`,
 *         tight conditional re-admission (`t + retry_after_ms - 1` Limited, `t + retry_after_ms`
 *         Allowed), O(1) `is_evictable` (`tat <= now`), 10,000-year monotonic timestamps.
 *   §4. Native C99 (`tautc build --c` + `cc -std=c99 -O2 -Wall -Wextra` + native parity)
 *       and standalone WebAssembly 1.0 MVP (`tautc build --wasm` + `.wasm.mjs` runtime
 *       parity + `clang --target=wasm32 -c -O2 -Wall -Wextra -Werror` on `.wasm.c`).
 *   §5. Process hygiene (`zombieZ3 == 0`).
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

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const STD_DIR = resolve(REPO_ROOT, "std");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const ENGINE = isBun
  ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}`
  : `Node ${process.version}`;

let passed = 0;
let failed = 0;
const tmpDirs: string[] = [];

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
  tmpDirs.push(dir);
  return dir;
}

function writeProjFile(root: string, rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, "utf8");
}

function parseBin(): string {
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
    "/tmp/tautc-s0-rfc2",
    resolve(COMPILER_DIR, ".blood/bin/tautc"),
    resolve(COMPILER_DIR, "tautc"),
    resolve(COMPILER_DIR, "taut_driver"),
  ]) {
    if (existsSync(cand)) return cand;
  }
  throw new Error("Missing --bin <path-to-tautc> (binary not found)");
}

function runBin(bin: string, args: string[], cwd?: string) {
  const r = spawnSync(bin, args, {
    cwd: cwd ?? REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) walkFiles(abs, out);
    else if (st.isFile()) out.push(abs);
  }
  return out;
}

/**
 * Stages a temporary copy of `./std` with a regenerated `manifest.json`
 * (without touching the repo's `std/manifest.json`) so `--allow-unpinned-std
 * --std-dir <stagedStd>` exercises our 3 new `Std.*` modules directly by name.
 */
function createStagedStd(baseTmp: string): string {
  const staged = join(baseTmp, "staged_std");
  cpSync(STD_DIR, staged, { recursive: true });
  const files: Array<{ path: string; sha256: string; bytes: number }> = [];
  for (const abs of walkFiles(staged)) {
    const rel = relative(staged, abs).replaceAll("\\", "/");
    if (rel === "manifest.json" || rel === "build_manifest.ts" || rel.endsWith("/.keep") || rel === ".keep") {
      continue;
    }
    const buf = readFileSync(abs);
    files.push({
      path: rel,
      sha256: createHash("sha256").update(buf).digest("hex"),
      bytes: buf.length,
    });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const manifest = JSON.parse(readFileSync(join(staged, "manifest.json"), "utf8")) as Record<string, unknown>;
  manifest.files = files;
  writeFileSync(join(staged, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return staged;
}

/**
 * Stages a strictly pinned stdlib matching the repo's `std/manifest.json`
 * (resolving any mid-branch unpinned files from git history, with zero
 * `--allow-unpinned-std` bypasses) for `tautc verify --ci --no-cache`.
 */
function createPinnedCiStd(baseTmp: string): string {
  const pinStd = join(baseTmp, "pin_ci_std");
  mkdirSync(pinStd, { recursive: true });
  const manifestPath = join(STD_DIR, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    files: Array<{ path: string; sha256: string }>;
  };
  cpSync(manifestPath, join(pinStd, "manifest.json"));
  for (const entry of manifest.files) {
    const dst = join(pinStd, entry.path);
    mkdirSync(dirname(dst), { recursive: true });
    const livePath = join(STD_DIR, entry.path);
    const liveBuf = existsSync(livePath) ? readFileSync(livePath) : null;
    if (liveBuf && createHash("sha256").update(liveBuf).digest("hex") === entry.sha256) {
      writeFileSync(dst, liveBuf);
      continue;
    }
    const revList = spawnSync("git", ["rev-list", "-n", "30", "HEAD", "--", `std/${entry.path}`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    const commits = revList.status === 0 ? revList.stdout.trim().split(/\s+/).filter(Boolean) : [];
    let matched: Buffer | null = null;
    for (const sha of commits) {
      const blob = spawnSync("git", ["show", `${sha}:std/${entry.path}`], {
        cwd: REPO_ROOT,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (blob.status === 0 && blob.stdout && createHash("sha256").update(blob.stdout).digest("hex") === entry.sha256) {
        matched = blob.stdout;
        break;
      }
    }
    if (!matched) {
      throw new Error(`Could not resolve pinned git blob for std/${entry.path} (${entry.sha256})`);
    }
    writeFileSync(dst, matched);
  }
  return pinStd;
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

function unwrap<T>(res: { ok: boolean; value?: T; error?: unknown }, label: string): T {
  if (!res || res.ok !== true) {
    throw new Error(`${label}: expected ok=true, got ${JSON.stringify(res)}`);
  }
  return res.value as T;
}

interface VerifyJson {
  allProved: boolean;
  z3Version: string;
  totalDurationMs: number;
  zombieZ3?: number;
  modules: Array<{
    module: string;
    level: string;
    allProved: boolean;
    functions: Array<{
      fnName: string;
      status: string;
      assumedDeps?: string[];
      unverifiedDeps?: string[];
      vcs: Array<{ id: string; kind: string; passed: boolean; durationMs: number }>;
    }>;
  }>;
}

async function main(): Promise<void> {
  const bin = parseBin();
  console.log(`=== RFC-0002 Resilience L3 Cores (Schedule, CircuitBreaker, RateLimiter) Suite (${ENGINE}, bin=${bin}) ===`);

  const baseTmp = mkTmp("taut_rfc2_res_l3_");
  const stagedStd = createStagedStd(baseTmp);
  const pinCiStd = createPinnedCiStd(baseTmp);

  try {
    // -------------------------------------------------------------------------
    // §1. Formatting (`tautc fmt --check`), Purity Headers & Multi-Realm Import
    // -------------------------------------------------------------------------
    {
      const mods: Array<[string, string]> = [
        ["Std/Schedule.tt", "Std.Schedule"],
        ["Std/CircuitBreaker.tt", "Std.CircuitBreaker"],
        ["Std/RateLimiter.tt", "Std.RateLimiter"],
      ];
      for (const [rel, modName] of mods) {
        const abs = join(STD_DIR, rel);
        check(existsSync(abs), `§1 missing ${rel}`);
        const fmt = runBin(bin, ["fmt", "--check", abs]);
        check(fmt.status === 0, `§1 tautc fmt --check failed for ${rel}: ${fmt.stdout}\n${fmt.stderr}`);
        const src = readFileSync(abs, "utf8");
        check(src.includes(`module ${modName}`), `§1 ${rel} must declare module ${modName}`);
        check(src.includes("level L3"), `§1 ${rel} must declare level L3`);
        check(src.includes("realm shared"), `§1 ${rel} must declare realm shared`);
        check(!src.includes("foreign "), `§1 ${rel} must be 100% pure Taut (zero foreign fn)`);
        check(!src.includes("uses {"), `§1 ${rel} must have empty effect set (uses {})`);
      }

      // Check real `Std.*` importability in `realm client`, `realm server`, and `realm shared`
      for (const realm of ["client", "server", "shared"] as const) {
        const proj = mkTmp(`taut_res_realm_${realm}_`);
        writeProjFile(
          proj,
          "src/RealmCheck.tt",
          `module RealmCheck
level L3
realm ${realm}

import Std.Schedule
import Std.CircuitBreaker
import Std.RateLimiter

pub fn smoke() -> Int = {
  let s = Std.Schedule.fixed(delay_ms: 25)
  let d = Std.Schedule.step(s, attempt: 0, elapsed_ms: 0, jitter_permille: 500)
  let cb_cfg = Std.CircuitBreaker.config(failure_threshold: 2, cooldown_ms: 1000, max_probes: 1, success_threshold: 1)
  let cb_st = Std.CircuitBreaker.init(cfg: cb_cfg)
  let rl_cfg = Std.RateLimiter.per_second(rate_per_second: 300, burst: 10)
  let rl_st = Std.RateLimiter.init(now_ms: 0)
  let (cb_s, cb_d) = Std.CircuitBreaker.allow(cb_st, cfg: cb_cfg, now_ms: 0)
  let (rl_s, rl_d) = Std.RateLimiter.try_acquire(rl_st, cfg: rl_cfg, now_ms: 0, cost: 1)
  let _ = (cb_s, cb_d, rl_s, rl_d)
  Std.Schedule.delay_or(d, fallback_ms: -1)
}
`,
        );
        const chk = runBin(bin, ["--allow-unpinned-std", "--std-dir", stagedStd, "check", "--json", proj]);
        check(chk.status === 0, `§1 realm ${realm} import check failed: ${chk.stdout}\n${chk.stderr}`);
      }
      console.log(`  [§1] tautc fmt --check, purity headers & client/server/shared realm imports (${ENGINE}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. Z3 `tautc verify --ci --no-cache` — 100% Bare `Proved` (0 ProvedModulo)
    // -------------------------------------------------------------------------
    {
      const verifyProj = mkTmp("taut_res_verify_ci_");
      for (const m of ["Schedule", "CircuitBreaker", "RateLimiter"]) {
        const src = readFileSync(join(STD_DIR, `Std/${m}.tt`), "utf8").replace(
          `module Std.${m}`,
          `module VerifyRes.${m}`,
        );
        writeProjFile(verifyProj, `src/VerifyRes/${m}.tt`, src);
      }
      // Cross-module L3 consumer proving composition laws across all 3 modules
      writeProjFile(
        verifyProj,
        "src/VerifyRes/ConsumerLaws.tt",
        `module VerifyRes.ConsumerLaws
level L3
realm shared

import VerifyRes.Schedule
import VerifyRes.CircuitBreaker
import VerifyRes.RateLimiter

pub fn schedule_stops_at_budget(
  limit: Int,
  attempt: Int,
  elapsed_ms: Int,
  jitter_permille: Int,
) -> Bool
  requires 0 <= limit && limit <= 1000
  requires limit <= attempt && attempt <= 10000
  requires 0 <= elapsed_ms && elapsed_ms <= 1_000_000
  requires 0 <= jitter_permille && jitter_permille <= 1000
  ensures match outcome {
    Ok(ok) => ok == true,
    Fail(_) => false,
  }
= {
  let s = VerifyRes.Schedule.max_attempts(limit: limit)
  match VerifyRes.Schedule.step(s, attempt: attempt, elapsed_ms: elapsed_ms, jitter_permille: jitter_permille) {
    VerifyRes.Schedule.ScheduleDecision.Stop => true,
    VerifyRes.Schedule.ScheduleDecision.Wait(_) => false,
  }
}

pub fn schedule_elapsed_phase_monotonic(
  a1: Int,
  a2: Int,
  left_budget: Int,
) -> Bool
  requires 0 <= a1 && a1 < a2 && a2 <= 1_000_000_000
  requires -2 <= left_budget && left_budget < 0
  ensures match outcome {
    Ok(ok) => ok == true,
    Fail(_) => false,
  }
= VerifyRes.Schedule.next_phase_attempt(attempt: a1, left_budget: left_budget) < VerifyRes.Schedule.next_phase_attempt(attempt: a2, left_budget: left_budget)

pub fn schedule_state_advances_monotonically(
  elapsed_ms: Int,
  jitter_permille: Int,
) -> Bool
  requires 0 <= elapsed_ms && elapsed_ms <= 1_000_000
  requires 0 <= jitter_permille && jitter_permille <= 1000
  ensures match outcome {
    Ok(ok) => ok == true,
    Fail(_) => false,
  }
= {
  let s = VerifyRes.Schedule.and_then(
    first: VerifyRes.Schedule.max_elapsed(max_ms: 10),
    second: VerifyRes.Schedule.max_attempts(limit: 1),
  )
  let st0 = VerifyRes.Schedule.init_state(s)
  let (st1, _) = VerifyRes.Schedule.step_state(s, state: st0, elapsed_ms: elapsed_ms, jitter_permille: jitter_permille)
  let (st2, _) = VerifyRes.Schedule.step_state(s, state: st1, elapsed_ms: elapsed_ms, jitter_permille: jitter_permille)
  st0.attempt == 0 && st1.attempt == 1 && st2.attempt == 2
}

pub fn stale_epoch_cannot_mutate_open_circuit(
  opened_at_ms: Int,
  cooldown_ms: Int,
) -> Bool
  requires 0 <= opened_at_ms && opened_at_ms <= 1_000_000_000
  requires 1 <= cooldown_ms && cooldown_ms <= 1_000_000
  ensures match outcome {
    Ok(ok) => ok == true,
    Fail(_) => false,
  }
= {
  let cfg = VerifyRes.CircuitBreaker.config(
    failure_threshold: 1,
    cooldown_ms: cooldown_ms,
    max_probes: 2,
    success_threshold: 1,
  )
  let s0 = VerifyRes.CircuitBreaker.init(cfg: cfg)
  let (s1, dec1) = VerifyRes.CircuitBreaker.allow(s0, cfg: cfg, now_ms: opened_at_ms)
  match dec1 {
    VerifyRes.CircuitBreaker.AllowDecision.Reject => false,
    VerifyRes.CircuitBreaker.AllowDecision.Admit(old_tok) => {
      let s_open = VerifyRes.CircuitBreaker.on_failure(s1, cfg: cfg, token: old_tok, now_ms: opened_at_ms)
      let s_after = VerifyRes.CircuitBreaker.on_success(s_open, cfg: cfg, token: old_tok)
      s_after == s_open && VerifyRes.CircuitBreaker.is_open(s_after)
    },
  }
}

pub fn rate_limiter_300_readmits(
  now_ms: Int,
) -> Bool
  requires 0 <= now_ms && now_ms <= 1_000_000_000
  ensures match outcome {
    Ok(ok) => ok == true,
    Fail(_) => false,
  }
= {
  let cfg = VerifyRes.RateLimiter.per_second(rate_per_second: 300, burst: 1)
  let s0 = VerifyRes.RateLimiter.init(now_ms: now_ms)
  let (s1, _) = VerifyRes.RateLimiter.try_acquire(s0, cfg: cfg, now_ms: now_ms, cost: 1)
  VerifyRes.RateLimiter.readmit_after_retry(s1, cfg: cfg, now_ms: now_ms, cost: 1)
}
`,
      );

      const vr = runBin(bin, ["--std-dir", pinCiStd, "verify", "--ci", "--no-cache", "--json", verifyProj]);
      check(vr.status === 0, `§2 tautc verify --ci --no-cache failed: ${vr.stdout}\n${vr.stderr}`);
      const vj = JSON.parse(vr.stdout.trim()) as VerifyJson;
      check(vj.allProved === true, `§2 expected allProved=true, got ${vj.allProved}`);
      check(vj.z3Version.includes("Z3"), `§2 expected real Z3 version, got ${vj.z3Version}`);
      check((vj.zombieZ3 ?? 0) === 0, `§2 expected zombieZ3=0, got ${vj.zombieZ3}`);

      const counts: Record<string, { fns: number; vcs: number }> = {};
      let totalFns = 0;
      let totalVcs = 0;
      let provedModulo = 0;
      for (const m of vj.modules) {
        check(m.allProved === true, `§2 module ${m.module} must have allProved=true`);
        let mVcs = 0;
        for (const fn of m.functions) {
          totalFns++;
          mVcs += fn.vcs.length;
          totalVcs += fn.vcs.length;
          if (fn.status === "ProvedModulo") provedModulo++;
          check(
            fn.status === "Proved",
            `§2 ${m.module}.${fn.fnName} must be bare Proved (0 ProvedModulo), got ${fn.status}`,
          );
          check(
            (fn.assumedDeps ?? []).length === 0,
            `§2 ${m.module}.${fn.fnName} has assumedDeps: ${JSON.stringify(fn.assumedDeps)}`,
          );
          check(
            (fn.unverifiedDeps ?? []).length === 0,
            `§2 ${m.module}.${fn.fnName} has unverifiedDeps: ${JSON.stringify(fn.unverifiedDeps)}`,
          );
          for (const v of fn.vcs) {
            check(v.passed === true, `§2 VC failed: ${m.module}.${fn.fnName} ${v.id}`);
          }
        }
        counts[m.module] = { fns: m.functions.length, vcs: mVcs };
      }
      check(provedModulo === 0, `§2 expected 0 ProvedModulo across all modules, got ${provedModulo}`);
      console.log(
        `  [§2] Z3 verify --ci --no-cache (${vj.z3Version}, ${vj.totalDurationMs}ms): ` +
          `allProved=true, ${totalFns} fns, ${totalVcs} VCs, 0 ProvedModulo ` +
          `(${Object.entries(counts)
            .map(([k, v]) => `${k.replace("VerifyRes.", "")}=${v.fns}f/${v.vcs}vc`)
            .join(", ")})`,
      );
    }

    // -------------------------------------------------------------------------
    // §3. Dual-Engine JS Execution & `tautc run` Differential Parity
    // -------------------------------------------------------------------------
    {
      const execProj = mkTmp("taut_res_exec_");
      writeProjFile(
        execProj,
        "src/Harness.tt",
        `module Harness
level L3
realm shared

import Std.Schedule
import Std.CircuitBreaker
import Std.RateLimiter

-- ---- Schedule wrappers ----
export fn sched_fixed_step(delay_ms: Int, attempt: Int, elapsed_ms: Int, jitter: Int) -> Int
  requires 0 <= delay_ms && delay_ms <= 1_000_000_000_000
  requires 0 <= attempt && attempt <= 1_000_000_000
  requires 0 <= elapsed_ms && elapsed_ms <= 315_576_000_000_000
  requires 0 <= jitter && jitter <= 1000
= Std.Schedule.delay_or(
  Std.Schedule.step(Std.Schedule.fixed(delay_ms: delay_ms), attempt: attempt, elapsed_ms: elapsed_ms, jitter_permille: jitter),
  fallback_ms: -1,
)

export fn sched_exp_full(base_ms: Int, cap_ms: Int, attempt: Int, jitter: Int) -> Int
  requires 0 <= base_ms && base_ms <= cap_ms && cap_ms <= 1_000_000_000_000
  requires 0 <= attempt && attempt <= 1_000_000_000
  requires 0 <= jitter && jitter <= 1000
= Std.Schedule.delay_or(
  Std.Schedule.step(Std.Schedule.exponential(base_ms: base_ms, cap_ms: cap_ms), attempt: attempt, elapsed_ms: 0, jitter_permille: jitter),
  fallback_ms: -1,
)

export fn sched_exp_equal(base_ms: Int, cap_ms: Int, attempt: Int, jitter: Int) -> Int
  requires 0 <= base_ms && base_ms <= cap_ms && cap_ms <= 1_000_000_000_000
  requires 0 <= attempt && attempt <= 1_000_000_000
  requires 0 <= jitter && jitter <= 1000
= Std.Schedule.delay_or(
  Std.Schedule.step(
    Std.Schedule.exponential_with_jitter(base_ms: base_ms, cap_ms: cap_ms, jitter: Std.Schedule.JitterMode.Equal),
    attempt: attempt,
    elapsed_ms: 0,
    jitter_permille: jitter,
  ),
  fallback_ms: -1,
)

export fn sched_exp_none(base_ms: Int, cap_ms: Int, attempt: Int, jitter: Int) -> Int
  requires 0 <= base_ms && base_ms <= cap_ms && cap_ms <= 1_000_000_000_000
  requires 0 <= attempt && attempt <= 1_000_000_000
  requires 0 <= jitter && jitter <= 1000
= Std.Schedule.delay_or(
  Std.Schedule.step(
    Std.Schedule.exponential_with_jitter(base_ms: base_ms, cap_ms: cap_ms, jitter: Std.Schedule.JitterMode.None),
    attempt: attempt,
    elapsed_ms: 0,
    jitter_permille: jitter,
  ),
  fallback_ms: -1,
)

export fn sched_intersect_triple(attempt: Int, elapsed_ms: Int, jitter: Int) -> Int
  requires 0 <= attempt && attempt <= 1_000_000_000
  requires 0 <= elapsed_ms && elapsed_ms <= 315_576_000_000_000
  requires 0 <= jitter && jitter <= 1000
= {
  let s1 = Std.Schedule.intersect(
    left: Std.Schedule.exponential(base_ms: 100, cap_ms: 1000),
    right: Std.Schedule.max_attempts(limit: 4),
  )
  let s2 = Std.Schedule.intersect(left: s1, right: Std.Schedule.max_elapsed(max_ms: 5000))
  Std.Schedule.delay_or(Std.Schedule.step(s2, attempt: attempt, elapsed_ms: elapsed_ms, jitter_permille: jitter), fallback_ms: -1)
}

export fn sched_intersect_floor(attempt: Int) -> Int
  requires 0 <= attempt && attempt <= 1_000_000_000
= {
  let s = Std.Schedule.intersect(
    left: Std.Schedule.fixed(delay_ms: 300),
    right: Std.Schedule.exponential(base_ms: 100, cap_ms: 1000),
  )
  Std.Schedule.delay_or(Std.Schedule.step(s, attempt: attempt, elapsed_ms: 0, jitter_permille: 1000), fallback_ms: -1)
}

export fn sched_and_then_phases(attempt: Int, retryable: Bool) -> Int
  requires 0 <= attempt && attempt <= 1_000_000_000
= {
  let p1 = Std.Schedule.intersect(left: Std.Schedule.fixed(delay_ms: 50), right: Std.Schedule.max_attempts(limit: 2))
  let p2 = Std.Schedule.intersect(left: Std.Schedule.exponential(base_ms: 200, cap_ms: 1000), right: Std.Schedule.max_attempts(limit: 3))
  let s = Std.Schedule.and_then(first: p1, second: p2)
  Std.Schedule.delay_or(
    Std.Schedule.retry_decision(s, attempt: attempt, elapsed_ms: 0, jitter_permille: 1000, retryable: retryable),
    fallback_ms: -1,
  )
}

-- P1-9 regressions: nested AndThen & Intersect(AndThen(...), ...) never drop phases
export fn sched_intersect_and_then_p1_9(attempt: Int) -> Int
  requires 0 <= attempt && attempt <= 1_000_000_000
= {
  let a = Std.Schedule.intersect(left: Std.Schedule.fixed(delay_ms: 10), right: Std.Schedule.max_attempts(limit: 2))
  let b = Std.Schedule.intersect(left: Std.Schedule.fixed(delay_ms: 50), right: Std.Schedule.max_attempts(limit: 5))
  let s = Std.Schedule.intersect(left: Std.Schedule.and_then(first: a, second: b), right: Std.Schedule.max_attempts(limit: 4))
  Std.Schedule.delay_or(Std.Schedule.step(s, attempt: attempt, elapsed_ms: 0, jitter_permille: 1000), fallback_ms: -1)
}

export fn sched_and_then_3phase_right(attempt: Int) -> Int
  requires 0 <= attempt && attempt <= 1_000_000_000
= {
  let a = Std.Schedule.intersect(left: Std.Schedule.fixed(delay_ms: 10), right: Std.Schedule.max_attempts(limit: 2))
  let b = Std.Schedule.intersect(left: Std.Schedule.fixed(delay_ms: 20), right: Std.Schedule.max_attempts(limit: 2))
  let c = Std.Schedule.intersect(left: Std.Schedule.fixed(delay_ms: 30), right: Std.Schedule.max_attempts(limit: 2))
  let s = Std.Schedule.and_then(first: a, second: Std.Schedule.and_then(first: b, second: c))
  Std.Schedule.delay_or(Std.Schedule.step(s, attempt: attempt, elapsed_ms: 0, jitter_permille: 1000), fallback_ms: -1)
}

export fn sched_and_then_3phase_left(attempt: Int) -> Int
  requires 0 <= attempt && attempt <= 1_000_000_000
= {
  let a = Std.Schedule.intersect(left: Std.Schedule.fixed(delay_ms: 10), right: Std.Schedule.max_attempts(limit: 2))
  let b = Std.Schedule.intersect(left: Std.Schedule.fixed(delay_ms: 20), right: Std.Schedule.max_attempts(limit: 2))
  let c = Std.Schedule.intersect(left: Std.Schedule.fixed(delay_ms: 30), right: Std.Schedule.max_attempts(limit: 2))
  let s = Std.Schedule.and_then(first: Std.Schedule.and_then(first: a, second: b), second: c)
  Std.Schedule.delay_or(Std.Schedule.step(s, attempt: attempt, elapsed_ms: 0, jitter_permille: 1000), fallback_ms: -1)
}

export fn sched_intersect_two_and_thens(attempt: Int) -> Int
  requires 0 <= attempt && attempt <= 1_000_000_000
= {
  let l1 = Std.Schedule.intersect(left: Std.Schedule.fixed(delay_ms: 10), right: Std.Schedule.max_attempts(limit: 2))
  let l2 = Std.Schedule.intersect(left: Std.Schedule.fixed(delay_ms: 50), right: Std.Schedule.max_attempts(limit: 3))
  let r1 = Std.Schedule.intersect(left: Std.Schedule.fixed(delay_ms: 30), right: Std.Schedule.max_attempts(limit: 1))
  let r2 = Std.Schedule.intersect(left: Std.Schedule.fixed(delay_ms: 20), right: Std.Schedule.max_attempts(limit: 4))
  let s = Std.Schedule.intersect(
    left: Std.Schedule.and_then(first: l1, second: l2),
    right: Std.Schedule.and_then(first: r1, second: r2),
  )
  Std.Schedule.delay_or(Std.Schedule.step(s, attempt: attempt, elapsed_ms: 0, jitter_permille: 1000), fallback_ms: -1)
}

export fn sched_and_then_after_intersect(attempt: Int) -> Int
  requires 0 <= attempt && attempt <= 1_000_000_000
= {
  let a = Std.Schedule.intersect(left: Std.Schedule.fixed(delay_ms: 10), right: Std.Schedule.max_attempts(limit: 2))
  let b = Std.Schedule.intersect(left: Std.Schedule.fixed(delay_ms: 50), right: Std.Schedule.max_attempts(limit: 5))
  let capped = Std.Schedule.intersect(left: Std.Schedule.and_then(first: a, second: b), right: Std.Schedule.max_attempts(limit: 4))
  let tail = Std.Schedule.intersect(left: Std.Schedule.fixed(delay_ms: 99), right: Std.Schedule.max_attempts(limit: 2))
  let s = Std.Schedule.and_then(first: capped, second: tail)
  Std.Schedule.delay_or(Std.Schedule.step(s, attempt: attempt, elapsed_ms: 0, jitter_permille: 1000), fallback_ms: -1)
}

-- Astra P1-ScheduleElapsedPhase regressions: elapsed-capped left phase in AndThen
-- must advance right phase attempt monotonically (NEVER reset to 0 on every step!).
export fn sched_elapsed_then_attempts(attempt: Int, elapsed_ms: Int) -> Int
  requires 0 <= attempt && attempt <= 1_000_000_000
  requires 0 <= elapsed_ms && elapsed_ms <= 315_576_000_000_000
= {
  let s = Std.Schedule.and_then(
    first: Std.Schedule.max_elapsed(max_ms: 0),
    second: Std.Schedule.max_attempts(limit: 1),
  )
  Std.Schedule.delay_or(Std.Schedule.step(s, attempt: attempt, elapsed_ms: elapsed_ms, jitter_permille: 0), fallback_ms: -1)
}

export fn sched_elapsed_then_exp_attempts(attempt: Int, elapsed_ms: Int) -> Int
  requires 0 <= attempt && attempt <= 1_000_000_000
  requires 0 <= elapsed_ms && elapsed_ms <= 315_576_000_000_000
= {
  let p2 = Std.Schedule.intersect(
    left: Std.Schedule.exponential_with_jitter(base_ms: 100, cap_ms: 1000, jitter: Std.Schedule.JitterMode.None),
    right: Std.Schedule.max_attempts(limit: 3),
  )
  let s = Std.Schedule.and_then(first: Std.Schedule.max_elapsed(max_ms: 0), second: p2)
  Std.Schedule.delay_or(Std.Schedule.step(s, attempt: attempt, elapsed_ms: elapsed_ms, jitter_permille: 1000), fallback_ms: -1)
}

export fn sched_mixed_elapsed_attempts_then_attempts(attempt: Int, elapsed_ms: Int) -> Int
  requires 0 <= attempt && attempt <= 1_000_000_000
  requires 0 <= elapsed_ms && elapsed_ms <= 315_576_000_000_000
= {
  let p1 = Std.Schedule.intersect(
    left: Std.Schedule.max_attempts(limit: 5),
    right: Std.Schedule.max_elapsed(max_ms: 100),
  )
  let s = Std.Schedule.and_then(first: p1, second: Std.Schedule.max_attempts(limit: 2))
  Std.Schedule.delay_or(Std.Schedule.step(s, attempt: attempt, elapsed_ms: elapsed_ms, jitter_permille: 0), fallback_ms: -1)
}

-- Astra M3 P1-Schedule (schednest): left-associated nested AndThen after max_elapsed(0)
-- MUST preserve every finite tail (Wait, Wait, Stop) and match right-associated nesting!
export fn sched_nested_elapsed_zero_left(attempt: Int) -> Int
  requires 0 <= attempt && attempt <= 1_000_000_000
= {
  let inner = Std.Schedule.and_then(
    first: Std.Schedule.max_elapsed(max_ms: 0),
    second: Std.Schedule.max_attempts(limit: 1),
  )
  let s = Std.Schedule.and_then(first: inner, second: Std.Schedule.max_attempts(limit: 1))
  Std.Schedule.delay_or(Std.Schedule.step(s, attempt: attempt, elapsed_ms: 0, jitter_permille: 0), fallback_ms: -1)
}

export fn sched_nested_elapsed_zero_right(attempt: Int) -> Int
  requires 0 <= attempt && attempt <= 1_000_000_000
= {
  let tail = Std.Schedule.and_then(
    first: Std.Schedule.max_attempts(limit: 1),
    second: Std.Schedule.max_attempts(limit: 1),
  )
  let s = Std.Schedule.and_then(first: Std.Schedule.max_elapsed(max_ms: 0), second: tail)
  Std.Schedule.delay_or(Std.Schedule.step(s, attempt: attempt, elapsed_ms: 0, jitter_permille: 0), fallback_ms: -1)
}

-- Astra M3 P1-Schedule (schedplus + general non-uniform elapsed histories):
-- Pure L3 stateful ScheduleState / step_state tracks exact phase-relative
-- attempts when a positive-duration MaxElapsed phase waits 0, 1, 2, ... times!
export fn sched_state_elapsed_then_one(e0: Int, e1: Int, e2: Int, e3: Int, max_ms: Int) -> (Int, Int, Int, Int)
  requires 0 <= e0 && e0 <= 1_000_000
  requires 0 <= e1 && e1 <= 1_000_000
  requires 0 <= e2 && e2 <= 1_000_000
  requires 0 <= e3 && e3 <= 1_000_000
  requires 0 <= max_ms && max_ms <= 1_000_000
= {
  let s = Std.Schedule.and_then(
    first: Std.Schedule.max_elapsed(max_ms: max_ms),
    second: Std.Schedule.max_attempts(limit: 1),
  )
  let st0 = Std.Schedule.init_state(s)
  let (st1, d0) = Std.Schedule.step_state(s, state: st0, elapsed_ms: e0, jitter_permille: 0)
  let (st2, d1) = Std.Schedule.step_state(s, state: st1, elapsed_ms: e1, jitter_permille: 0)
  let (st3, d2) = Std.Schedule.step_state(s, state: st2, elapsed_ms: e2, jitter_permille: 0)
  let (_, d3) = Std.Schedule.step_state(s, state: st3, elapsed_ms: e3, jitter_permille: 0)
  (
    Std.Schedule.delay_or(d0, fallback_ms: -1),
    Std.Schedule.delay_or(d1, fallback_ms: -1),
    Std.Schedule.delay_or(d2, fallback_ms: -1),
    Std.Schedule.delay_or(d3, fallback_ms: -1),
  )
}

export fn sched_state_nested_elapsed_3phase() -> (Int, Int, Int, Int, Int, Int) = {
  let inner = Std.Schedule.and_then(
    first: Std.Schedule.max_elapsed(max_ms: 20),
    second: Std.Schedule.max_attempts(limit: 2),
  )
  let s = Std.Schedule.and_then(first: inner, second: Std.Schedule.max_attempts(limit: 1))
  let st0 = Std.Schedule.init_state(s)
  let (st1, d0) = Std.Schedule.step_state(s, state: st0, elapsed_ms: 0, jitter_permille: 0)
  let (st2, d1) = Std.Schedule.step_state(s, state: st1, elapsed_ms: 10, jitter_permille: 0)
  let (st3, d2) = Std.Schedule.step_state(s, state: st2, elapsed_ms: 20, jitter_permille: 0)
  let (st4, d3) = Std.Schedule.step_state(s, state: st3, elapsed_ms: 20, jitter_permille: 0)
  let (st5, d4) = Std.Schedule.step_state(s, state: st4, elapsed_ms: 20, jitter_permille: 0)
  let (_, d5) = Std.Schedule.step_state(s, state: st5, elapsed_ms: 20, jitter_permille: 0)
  (
    Std.Schedule.delay_or(d0, fallback_ms: -1),
    Std.Schedule.delay_or(d1, fallback_ms: -1),
    Std.Schedule.delay_or(d2, fallback_ms: -1),
    Std.Schedule.delay_or(d3, fallback_ms: -1),
    Std.Schedule.delay_or(d4, fallback_ms: -1),
    Std.Schedule.delay_or(d5, fallback_ms: -1),
  )
}

export fn sched_state_non_retryable_keeps_state() -> (Int, Int) = {
  let s = Std.Schedule.and_then(
    first: Std.Schedule.max_elapsed(max_ms: 10),
    second: Std.Schedule.max_attempts(limit: 1),
  )
  let st0 = Std.Schedule.init_state(s)
  let (st1, dec) = Std.Schedule.retry_decision_state(s, state: st0, elapsed_ms: 0, jitter_permille: 0, retryable: false)
  (st1.attempt, Std.Schedule.delay_or(dec, fallback_ms: -1))
}

-- ---- CircuitBreaker wrappers ----
-- Returns: (epoch_after, state_tag: 0=Closed/1=Open/2=HalfOpen, in_flight_or_fails, stale_rejected: Bool, cancel_released: Bool, cooldown_rem: Int)
export fn cb_lifecycle_scenario() -> (Int, Int, Int, Bool, Bool, Int) = {
  let cfg = Std.CircuitBreaker.config(failure_threshold: 2, cooldown_ms: 1000, max_probes: 2, success_threshold: 2)
  let s0 = Std.CircuitBreaker.init(cfg: cfg)
  -- 1st failure stays Closed
  let (s1, d1) = Std.CircuitBreaker.allow(s0, cfg: cfg, now_ms: 100)
  let tok0 = match d1 {
    Std.CircuitBreaker.AllowDecision.Admit(t) => t,
    Std.CircuitBreaker.AllowDecision.Reject => Std.CircuitBreaker.ProbeToken { epoch: 0 },
  }
  let s2 = Std.CircuitBreaker.on_failure(s1, cfg: cfg, token: tok0, now_ms: 100)
  -- Success resets consecutive failures to 0
  let s3 = Std.CircuitBreaker.on_success(s2, cfg: cfg, token: tok0)
  -- 2 consecutive failures trip Open at t=200 (epoch 1)
  let s4 = Std.CircuitBreaker.on_failure(s3, cfg: cfg, token: tok0, now_ms: 150)
  let s_open = Std.CircuitBreaker.on_failure(s4, cfg: cfg, token: tok0, now_ms: 200)
  -- Remaining cooldown at t=700 must be 500, and allow must Reject
  let rem_cd = Std.CircuitBreaker.remaining_cooldown_ms(s_open, cfg: cfg, now_ms: 700)
  let (s_still_open, d_rej_cd) = Std.CircuitBreaker.allow(s_open, cfg: cfg, now_ms: 1199)
  let cd_blocked = match d_rej_cd {
    Std.CircuitBreaker.AllowDecision.Reject => s_still_open == s_open,
    Std.CircuitBreaker.AllowDecision.Admit(_) => false,
  }
  -- At t=1200 cooldown elapsed -> HalfOpen epoch 2, admit probe A & probe B, 3rd rejected
  let (s_ho1, d_a) = Std.CircuitBreaker.allow(s_open, cfg: cfg, now_ms: 1200)
  let tok_a = match d_a {
    Std.CircuitBreaker.AllowDecision.Admit(t) => t,
    Std.CircuitBreaker.AllowDecision.Reject => Std.CircuitBreaker.ProbeToken { epoch: 0 },
  }
  let (s_ho2, d_b) = Std.CircuitBreaker.allow(s_ho1, cfg: cfg, now_ms: 1201)
  let tok_b = match d_b {
    Std.CircuitBreaker.AllowDecision.Admit(t) => t,
    Std.CircuitBreaker.AllowDecision.Reject => Std.CircuitBreaker.ProbeToken { epoch: 0 },
  }
  let (s_full, d_full) = Std.CircuitBreaker.allow(s_ho2, cfg: cfg, now_ms: 1202)
  let _ = s_full
  let full_blocked = match d_full {
    Std.CircuitBreaker.AllowDecision.Reject => true,
    Std.CircuitBreaker.AllowDecision.Admit(_) => false,
  }
  -- Cancel probe B: must release in-flight slot (2 -> 1) WITHOUT opening circuit!
  let s_ho_cancel = Std.CircuitBreaker.on_cancel(s_ho2, token: tok_b)
  let (s_ho_refill, d_c) = Std.CircuitBreaker.allow(s_ho_cancel, cfg: cfg, now_ms: 1203)
  let cancel_released = Std.CircuitBreaker.is_half_open(s_ho_cancel) && full_blocked && cd_blocked && match d_c {
    Std.CircuitBreaker.AllowDecision.Admit(t) => t.epoch == 2,
    Std.CircuitBreaker.AllowDecision.Reject => false,
  }
  -- Probe A fails at t=1300 -> reopens Open epoch 3
  let s_reopen = Std.CircuitBreaker.on_failure(s_ho_refill, cfg: cfg, token: tok_a, now_ms: 1300)
  -- Delayed stale probe B (epoch 2) reports success -> MUST NOT close reopened epoch 3!
  let s_stale_ok = Std.CircuitBreaker.on_success(s_reopen, cfg: cfg, token: tok_b)
  let s_stale_cancel = Std.CircuitBreaker.on_cancel(s_reopen, token: tok_b)
  let stale_rejected = s_stale_ok == s_reopen && s_stale_cancel == s_reopen && Std.CircuitBreaker.is_open(s_stale_ok)
  -- After cooldown at t=2300 -> HalfOpen epoch 4; 2 successes close to epoch 5
  let (s_ho4a, d_4a) = Std.CircuitBreaker.allow(s_reopen, cfg: cfg, now_ms: 2300)
  let tok_4a = match d_4a {
    Std.CircuitBreaker.AllowDecision.Admit(t) => t,
    Std.CircuitBreaker.AllowDecision.Reject => Std.CircuitBreaker.ProbeToken { epoch: 0 },
  }
  let (s_ho4b, d_4b) = Std.CircuitBreaker.allow(s_ho4a, cfg: cfg, now_ms: 2301)
  let tok_4b = match d_4b {
    Std.CircuitBreaker.AllowDecision.Admit(t) => t,
    Std.CircuitBreaker.AllowDecision.Reject => Std.CircuitBreaker.ProbeToken { epoch: 0 },
  }
  let s_ho4_one = Std.CircuitBreaker.on_success(s_ho4b, cfg: cfg, token: tok_4a)
  let s_closed5 = Std.CircuitBreaker.on_success(s_ho4_one, cfg: cfg, token: tok_4b)
  -- Even a stale failure from epoch 4 cannot increment failures in Closed epoch 5!
  let s_final = Std.CircuitBreaker.on_failure(s_closed5, cfg: cfg, token: tok_4a, now_ms: 2305)
  let tag = if Std.CircuitBreaker.is_closed(s_final) {
    0
  } else if Std.CircuitBreaker.is_open(s_final) {
    1
  } else {
    2
  }
  let fail_count = match s_final {
    Std.CircuitBreaker.State.Closed { consecutive_failures, .. } => consecutive_failures,
    Std.CircuitBreaker.State.Open { .. } => -1,
    Std.CircuitBreaker.State.HalfOpen { in_flight_probes, .. } => in_flight_probes,
  }
  (Std.CircuitBreaker.current_epoch(s_final), tag, fail_count, stale_rejected, cancel_released, rem_cd)
}

export fn cb_large_timestamp_cooldown() -> (Bool, Int) = {
  let cfg = Std.CircuitBreaker.config(failure_threshold: 1, cooldown_ms: 10_000, max_probes: 1, success_threshold: 1)
  let t_open = 315_575_999_990_000
  let s0 = Std.CircuitBreaker.init(cfg: cfg)
  let (s1, d1) = Std.CircuitBreaker.allow(s0, cfg: cfg, now_ms: t_open)
  let tok = match d1 {
    Std.CircuitBreaker.AllowDecision.Admit(t) => t,
    Std.CircuitBreaker.AllowDecision.Reject => Std.CircuitBreaker.ProbeToken { epoch: 0 },
  }
  let s_open = Std.CircuitBreaker.on_failure(s1, cfg: cfg, token: tok, now_ms: t_open)
  let rem = Std.CircuitBreaker.remaining_cooldown_ms(s_open, cfg: cfg, now_ms: 315_575_999_995_000)
  let (s_half, d_ok) = Std.CircuitBreaker.allow(s_open, cfg: cfg, now_ms: 315_576_000_000_000)
  let admitted = Std.CircuitBreaker.is_half_open(s_half) && match d_ok {
    Std.CircuitBreaker.AllowDecision.Admit(_) => true,
    Std.CircuitBreaker.AllowDecision.Reject => false,
  }
  (admitted, rem)
}

-- ---- RateLimiter wrappers ----
pub fn rl_init_state(now_ms: Int) -> Std.RateLimiter.State
  requires 0 <= now_ms && now_ms <= 315_576_000_000_000
= Std.RateLimiter.init(now_ms: now_ms)

export fn rl_step_per_sec(
  rate_per_second: Int,
  burst: Int,
  last_ms: Int,
  debt_ticks: Int,
  evictable_at_ms: Int,
  now_ms: Int,
  cost: Int,
) -> (Int, Int, Int, Bool, Int)
  requires 1 <= rate_per_second && rate_per_second <= 1_000_000
  requires 1 <= burst && burst <= 1_000_000
  requires 0 <= last_ms && last_ms <= 315_576_000_000_000
  requires 0 <= debt_ticks && debt_ticks <= 8_640_000_000
  requires last_ms <= evictable_at_ms && evictable_at_ms <= last_ms + 8_640_000_000
  requires last_ms <= now_ms && now_ms <= 315_576_000_000_000
  requires 1 <= cost && cost <= burst
  requires Std.RateLimiter.valid_state(
    Std.RateLimiter.State { last_ms: last_ms, debt_ticks: debt_ticks, evictable_at_ms: evictable_at_ms },
    cfg: Std.RateLimiter.per_second(rate_per_second: rate_per_second, burst: burst),
  )
= {
  let cfg = Std.RateLimiter.per_second(rate_per_second: rate_per_second, burst: burst)
  let st = Std.RateLimiter.State { last_ms: last_ms, debt_ticks: debt_ticks, evictable_at_ms: evictable_at_ms }
  let (next, dec) = Std.RateLimiter.try_acquire(st, cfg: cfg, now_ms: now_ms, cost: cost)
  match dec {
    Std.RateLimiter.LimitDecision.Allowed => (next.last_ms, next.debt_ticks, next.evictable_at_ms, true, 0),
    Std.RateLimiter.LimitDecision.Limited { retry_after_ms } => (next.last_ms, next.debt_ticks, next.evictable_at_ms, false, retry_after_ms),
  }
}

export fn rl_step_interval(
  interval_ms: Int,
  burst: Int,
  last_ms: Int,
  debt_ticks: Int,
  evictable_at_ms: Int,
  now_ms: Int,
  cost: Int,
) -> (Int, Int, Int, Bool, Int)
  requires 1 <= interval_ms && interval_ms <= 86_400_000
  requires 1 <= burst && burst <= 1_000_000
  requires burst * interval_ms <= 8_640_000_000
  requires 0 <= last_ms && last_ms <= 315_576_000_000_000
  requires 0 <= debt_ticks && debt_ticks <= 8_640_000_000
  requires last_ms <= evictable_at_ms && evictable_at_ms <= last_ms + 8_640_000_000
  requires last_ms <= now_ms && now_ms <= 315_576_000_000_000
  requires 1 <= cost && cost <= burst
  requires Std.RateLimiter.valid_state(
    Std.RateLimiter.State { last_ms: last_ms, debt_ticks: debt_ticks, evictable_at_ms: evictable_at_ms },
    cfg: Std.RateLimiter.from_interval_ms(interval_ms: interval_ms, burst: burst),
  )
= {
  let cfg = Std.RateLimiter.from_interval_ms(interval_ms: interval_ms, burst: burst)
  let st = Std.RateLimiter.State { last_ms: last_ms, debt_ticks: debt_ticks, evictable_at_ms: evictable_at_ms }
  let (next, dec) = Std.RateLimiter.try_acquire(st, cfg: cfg, now_ms: now_ms, cost: cost)
  match dec {
    Std.RateLimiter.LimitDecision.Allowed => (next.last_ms, next.debt_ticks, next.evictable_at_ms, true, 0),
    Std.RateLimiter.LimitDecision.Limited { retry_after_ms } => (next.last_ms, next.debt_ticks, next.evictable_at_ms, false, retry_after_ms),
  }
}

export fn rl_is_evictable(last_ms: Int, debt_ticks: Int, evictable_at_ms: Int, now_ms: Int) -> Bool
  requires 0 <= last_ms && last_ms <= 315_576_000_000_000
  requires 0 <= debt_ticks && debt_ticks <= 8_640_000_000
  requires last_ms <= evictable_at_ms && evictable_at_ms <= last_ms + 8_640_000_000
= Std.RateLimiter.is_evictable(
  Std.RateLimiter.State { last_ms: last_ms, debt_ticks: debt_ticks, evictable_at_ms: evictable_at_ms },
  now_ms: now_ms,
)
`,
      );

      const jsOut = join(execProj, "dist_js");
      const bld = runBin(bin, ["--allow-unpinned-std", "--std-dir", stagedStd, "build", "--js", "--no-cache", execProj, "--out", jsOut, "--json"]);
      check(bld.status === 0, `§3 build --js failed: ${bld.stdout}\n${bld.stderr}`);
      const mod = await import(pathToFileURL(join(jsOut, "Harness.mjs")).href + `?t=${Date.now()}`);

      // --- 3a. Std.Schedule tests ---
      check(unwrap(mod.sched_fixed_step(250, 0, 0, 0), "fixed0") === 250, "§3a fixed(250) attempt 0");
      check(unwrap(mod.sched_fixed_step(250, 99, 99999, 777), "fixed99") === 250, "§3a fixed(250) attempt 99");

      // Exponential backoff (unjittered via jitter=1000) + 53-bit cap safety
      const expSeq = [0, 1, 2, 3, 4, 5, 53, 1000, 1_000_000_000].map((a) =>
        unwrap(mod.sched_exp_full(100, 1000, a, 1000), `exp_${a}`),
      );
      check(
        JSON.stringify(expSeq) === JSON.stringify([100, 200, 400, 800, 1000, 1000, 1000, 1000, 1000]),
        `§3a exponential sequence mismatch: ${JSON.stringify(expSeq)}`,
      );
      check(unwrap(mod.sched_exp_full(0, 1000, 10, 1000), "exp_zero") === 0, "§3a base=0 stays 0");
      // Full jitter: [0, raw]
      check(unwrap(mod.sched_exp_full(100, 1000, 2, 0), "full_0") === 0, "§3a full jitter 0 => 0");
      check(unwrap(mod.sched_exp_full(100, 1000, 2, 500), "full_500") === 200, "§3a full jitter 500 => 200");
      check(unwrap(mod.sched_exp_full(100, 1000, 2, 1000), "full_1000") === 400, "§3a full jitter 1000 => 400");
      // Equal jitter: [raw/2, raw]
      check(unwrap(mod.sched_exp_equal(100, 1000, 2, 0), "eq_0") === 200, "§3a equal jitter 0 => 200");
      check(unwrap(mod.sched_exp_equal(100, 1000, 2, 500), "eq_500") === 300, "§3a equal jitter 500 => 300");
      check(unwrap(mod.sched_exp_equal(100, 1000, 2, 1000), "eq_1000") === 400, "§3a equal jitter 1000 => 400");
      // None jitter: ignores sample
      check(unwrap(mod.sched_exp_none(100, 1000, 2, 0), "none_0") === 400, "§3a none jitter 0 => 400");
      check(unwrap(mod.sched_exp_none(100, 1000, 2, 500), "none_500") === 400, "§3a none jitter 500 => 400");

      // Triple Intersect (Exponential ∩ MaxAttempts(4) ∩ MaxElapsed(5000))
      check(unwrap(mod.sched_intersect_triple(0, 0, 1000), "it0") === 100, "§3a intersect att=0");
      check(unwrap(mod.sched_intersect_triple(3, 4999, 1000), "it3") === 800, "§3a intersect att=3 elapsed=4999");
      check(unwrap(mod.sched_intersect_triple(4, 0, 1000), "it4") === -1, "§3a intersect stops at att=4");
      check(unwrap(mod.sched_intersect_triple(1, 5000, 1000), "it_el") === -1, "§3a intersect stops at elapsed=5000");

      // Intersect floor (Fixed(300) ∩ Exponential(100, 1000)) => max(300, exp)
      const floorSeq = [0, 1, 2, 3].map((a) => unwrap(mod.sched_intersect_floor(a), `fl_${a}`));
      check(
        JSON.stringify(floorSeq) === JSON.stringify([300, 300, 400, 800]),
        `§3a intersect floor mismatch: ${JSON.stringify(floorSeq)}`,
      );

      // AndThen phase transition + retry_decision(retryable=false)
      const phaseSeq = [0, 1, 2, 3, 4, 5].map((a) => unwrap(mod.sched_and_then_phases(a, true), `at_${a}`));
      check(
        JSON.stringify(phaseSeq) === JSON.stringify([50, 50, 200, 400, 800, -1]),
        `§3a and_then phase sequence mismatch: ${JSON.stringify(phaseSeq)}`,
      );
      check(unwrap(mod.sched_and_then_phases(0, false), "non_retryable") === -1, "§3a retryable=false always stops");

      // P1-9 regressions: intersect(and_then(a×2, b×5), max_attempts(4)) & 3-phase AndThen
      const p19IntAt = [0, 1, 2, 3, 4, 5].map((a) => unwrap(mod.sched_intersect_and_then_p1_9(a), `p19_ia_${a}`));
      check(
        JSON.stringify(p19IntAt) === JSON.stringify([10, 10, 50, 50, -1, -1]),
        `§3a P1-9 intersect(and_then(a×2,b×5), max_attempts(4)) mismatch: ${JSON.stringify(p19IntAt)}`,
      );
      const p19Right = [0, 1, 2, 3, 4, 5, 6].map((a) => unwrap(mod.sched_and_then_3phase_right(a), `p19_r_${a}`));
      check(
        JSON.stringify(p19Right) === JSON.stringify([10, 10, 20, 20, 30, 30, -1]),
        `§3a P1-9 3-phase AndThen(a, AndThen(b, c)) mismatch: ${JSON.stringify(p19Right)}`,
      );
      const p19Left = [0, 1, 2, 3, 4, 5, 6].map((a) => unwrap(mod.sched_and_then_3phase_left(a), `p19_l_${a}`));
      check(
        JSON.stringify(p19Left) === JSON.stringify([10, 10, 20, 20, 30, 30, -1]),
        `§3a P1-9 3-phase AndThen(AndThen(a, b), c) mismatch: ${JSON.stringify(p19Left)}`,
      );
      const p19TwoAt = [0, 1, 2, 3, 4, 5].map((a) => unwrap(mod.sched_intersect_two_and_thens(a), `p19_2at_${a}`));
      check(
        JSON.stringify(p19TwoAt) === JSON.stringify([30, 20, 50, 50, 50, -1]),
        `§3a P1-9 intersect(and_then, and_then) mismatch: ${JSON.stringify(p19TwoAt)}`,
      );
      const p19AfterInt = [0, 1, 2, 3, 4, 5, 6].map((a) => unwrap(mod.sched_and_then_after_intersect(a), `p19_ai_${a}`));
      check(
        JSON.stringify(p19AfterInt) === JSON.stringify([10, 10, 50, 50, 99, 99, -1]),
        `§3a P1-9 and_then(intersect(and_then, max_attempts(4)), tail) mismatch: ${JSON.stringify(p19AfterInt)}`,
      );

      // Astra P1-ScheduleElapsedPhase regressions:
      // and_then(max_elapsed(0), max_attempts(1)) MUST wait ONCE (attempt 0) and Stop at attempt >= 1 (including 1000!)
      const elAtSeq = [0, 1, 2, 10, 1000, 1_000_000_000].map((a) =>
        unwrap(mod.sched_elapsed_then_attempts(a, 0), `el_at_${a}`),
      );
      check(
        JSON.stringify(elAtSeq) === JSON.stringify([0, -1, -1, -1, -1, -1]),
        `§3a P1-ScheduleElapsedPhase and_then(max_elapsed(0), max_attempts(1)) mismatch: ${JSON.stringify(elAtSeq)}`,
      );
      const elExpSeq = [0, 1, 2, 3, 1000].map((a) =>
        unwrap(mod.sched_elapsed_then_exp_attempts(a, 0), `el_exp_${a}`),
      );
      check(
        JSON.stringify(elExpSeq) === JSON.stringify([100, 200, 400, -1, -1]),
        `§3a P1-ScheduleElapsedPhase and_then(max_elapsed(0), exp∩max_attempts(3)) mismatch: ${JSON.stringify(elExpSeq)}`,
      );
      // Mixed left phase (max_attempts(5) ∩ max_elapsed(100)) stopping early on elapsed=100 must NEVER revive at attempt=5!
      const elMixSeq = [0, 1, 2, 3, 4, 5, 6, 1000].map((a) =>
        unwrap(mod.sched_mixed_elapsed_attempts_then_attempts(a, 100), `el_mix_${a}`),
      );
      check(
        JSON.stringify(elMixSeq) === JSON.stringify([0, 0, -1, -1, -1, -1, -1, -1]),
        `§3a P1-ScheduleElapsedPhase mixed left phase revival check failed: ${JSON.stringify(elMixSeq)}`,
      );

      // Astra M3 P1-Schedule (`schednest`): left- and right-associated nested AndThen
      // after max_elapsed(0) MUST wait TWICE and stop on attempt >= 2!
      const nestLeft = [0, 1, 2, 3, 1000].map((a) =>
        unwrap(mod.sched_nested_elapsed_zero_left(a), `nest_l_${a}`),
      );
      const nestRight = [0, 1, 2, 3, 1000].map((a) =>
        unwrap(mod.sched_nested_elapsed_zero_right(a), `nest_r_${a}`),
      );
      check(
        JSON.stringify(nestLeft) === JSON.stringify([0, 0, -1, -1, -1]),
        `§3a M3 schednest left-associated mismatch: ${JSON.stringify(nestLeft)}`,
      );
      check(
        JSON.stringify(nestRight) === JSON.stringify([0, 0, -1, -1, -1]),
        `§3a M3 schednest right-associated mismatch: ${JSON.stringify(nestRight)}`,
      );

      // Astra M3 P1-Schedule (`schedplus` + non-uniform elapsed histories) via stateful `step_state`:
      // 1 wait before max_elapsed(10) expires -> [0, 0, -1, -1] (Wait, Wait, Stop, Stop)
      const stPlus1 = unwrap<number[]>(mod.sched_state_elapsed_then_one(0, 10, 20, 30, 10), "st_plus1");
      check(
        JSON.stringify(stPlus1) === JSON.stringify([0, 0, -1, -1]),
        `§3a M3 schedplus stateful (1 elapsed wait + 1 tail) mismatch: ${JSON.stringify(stPlus1)}`,
      );
      // 2 waits before max_elapsed(20) expires -> [0, 0, 0, -1]
      const stPlus2 = unwrap<number[]>(mod.sched_state_elapsed_then_one(0, 10, 20, 30, 20), "st_plus2");
      check(
        JSON.stringify(stPlus2) === JSON.stringify([0, 0, 0, -1]),
        `§3a M3 schedplus stateful (2 elapsed waits + 1 tail) mismatch: ${JSON.stringify(stPlus2)}`,
      );
      // Non-uniform histories hitting identical (attempt=2, elapsed=11):
      // Trace A (0, 9, 11, 11) -> [0, 0, 0, -1]; Trace B (0, 10, 11, 11) -> [0, 0, -1, -1]
      const stTraceA = unwrap<number[]>(mod.sched_state_elapsed_then_one(0, 9, 11, 11, 10), "st_trace_a");
      const stTraceB = unwrap<number[]>(mod.sched_state_elapsed_then_one(0, 10, 11, 11, 10), "st_trace_b");
      check(
        JSON.stringify(stTraceA) === JSON.stringify([0, 0, 0, -1]) &&
          JSON.stringify(stTraceB) === JSON.stringify([0, 0, -1, -1]),
        `§3a M3 stateful non-uniform elapsed histories mismatch: A=${JSON.stringify(stTraceA)} B=${JSON.stringify(stTraceB)}`,
      );
      // Already expired at attempt 0 (elapsed=10 >= 10) -> [0, -1, -1, -1] (never double-waits!)
      const stZeroWait = unwrap<number[]>(mod.sched_state_elapsed_then_one(10, 10, 10, 10, 10), "st_zero");
      check(
        JSON.stringify(stZeroWait) === JSON.stringify([0, -1, -1, -1]),
        `§3a M3 stateful already-expired mismatch: ${JSON.stringify(stZeroWait)}`,
      );
      // Nested 3-phase: and_then(and_then(max_elapsed(20), max_attempts(2)), max_attempts(1))
      // with elapsed=[0, 10, 20, 20, 20, 20] -> [0, 0, 0, 0, 0, -1]
      const stNest3 = unwrap<number[]>(mod.sched_state_nested_elapsed_3phase(), "st_nest3");
      check(
        JSON.stringify(stNest3) === JSON.stringify([0, 0, 0, 0, 0, -1]),
        `§3a M3 stateful nested 3-phase elapsed mismatch: ${JSON.stringify(stNest3)}`,
      );
      const stNonRetry = unwrap<number[]>(mod.sched_state_non_retryable_keeps_state(), "st_nonretry");
      check(
        JSON.stringify(stNonRetry) === JSON.stringify([0, -1]),
        `§3a M3 stateful retryable=false mismatch: ${JSON.stringify(stNonRetry)}`,
      );

      // --- 3b. Std.CircuitBreaker tests ---
      const cbRes = unwrap<[number, number, number, boolean, boolean, number]>(
        mod.cb_lifecycle_scenario(),
        "cb_lifecycle",
      );
      check(cbRes[0] === 5, `§3b expected final epoch 5, got ${cbRes[0]}`);
      check(cbRes[1] === 0, `§3b expected final state Closed(0), got ${cbRes[1]}`);
      check(cbRes[2] === 0, `§3b expected consecutive_failures=0 after stale failure, got ${cbRes[2]}`);
      check(cbRes[3] === true, "§3b stale epoch probe MUST NOT mutate reopened circuit");
      check(cbRes[4] === true, "§3b on_cancel MUST release HalfOpen probe slot without failure");
      check(cbRes[5] === 500, `§3b expected remaining_cooldown_ms=500, got ${cbRes[5]}`);

      const cbBig = unwrap<[boolean, number]>(mod.cb_large_timestamp_cooldown(), "cb_big");
      check(cbBig[0] === true && cbBig[1] === 5000, `§3b 10,000-year cooldown mismatch: ${JSON.stringify(cbBig)}`);

      // --- 3c. Std.RateLimiter exact scaled-tick GCRA tests (300/s, 700/s, 2,000/s) ---
      const runSaturation = (ratePerSec: number, burst: number, durationMs: number, startMs = 0): number => {
        let lastMs = startMs;
        let debt = 0;
        let evictAt = startMs;
        let admitted = 0;
        for (let dt = 0; dt <= durationMs; dt++) {
          const now = startMs + dt;
          while (true) {
            const r = unwrap<[number, number, number, boolean, number]>(
              mod.rl_step_per_sec(ratePerSec, burst, lastMs, debt, evictAt, now, 1),
              `sat_${ratePerSec}_${dt}`,
            );
            lastMs = r[0];
            debt = r[1];
            evictAt = r[2];
            if (r[3]) {
              admitted++;
            } else {
              // Tightness & conditional re-admission check on sampled denials
              if (dt % 250 === 0 && r[4] >= 1) {
                const retryMs = r[4];
                if (retryMs > 1) {
                  const early = unwrap<[number, number, number, boolean, number]>(
                    mod.rl_step_per_sec(ratePerSec, burst, lastMs, debt, evictAt, now + retryMs - 1, 1),
                    `early_${ratePerSec}`,
                  );
                  check(early[3] === false, `§3c ${ratePerSec}/s retry_after_ms-1 must still be Limited`);
                }
                const exact = unwrap<[number, number, number, boolean, number]>(
                  mod.rl_step_per_sec(ratePerSec, burst, lastMs, debt, evictAt, now + retryMs, 1),
                  `exact_${ratePerSec}`,
                );
                check(exact[3] === true, `§3c ${ratePerSec}/s retry at now+retry_after_ms MUST be Allowed`);
              }
              break;
            }
          }
        }
        return admitted;
      };

      // Exact 1s and 10s saturation checks (burst=10):
      // Must admit EXACTLY burst + rate * seconds (NOT 333/s, NOT 1000/s, NOT unlimited!)
      const c300_1s = runSaturation(300, 10, 1000);
      const c300_10s = runSaturation(300, 10, 10_000);
      const c700_1s = runSaturation(700, 10, 1000);
      const c700_10s = runSaturation(700, 10, 10_000);
      const c2000_1s = runSaturation(2000, 10, 1000);
      const c2000_10s = runSaturation(2000, 10, 10_000);
      const c137_1s = runSaturation(137, 5, 1000);
      const c300_big = runSaturation(300, 10, 1000, 200_000_000_000_000);

      check(c300_1s === 310, `§3c 300/s 1s (burst 10): expected exact 310, got ${c300_1s}`);
      check(c300_10s === 3010, `§3c 300/s 10s (burst 10): expected exact 3010, got ${c300_10s}`);
      check(c700_1s === 710, `§3c 700/s 1s (burst 10): expected exact 710, got ${c700_1s}`);
      check(c700_10s === 7010, `§3c 700/s 10s (burst 10): expected exact 7010, got ${c700_10s}`);
      check(c2000_1s === 2010, `§3c 2,000/s 1s (burst 10): expected exact 2010, got ${c2000_1s}`);
      check(c2000_10s === 20010, `§3c 2,000/s 10s (burst 10): expected exact 20010, got ${c2000_10s}`);
      check(c137_1s === 142, `§3c 137/s 1s (burst 5): expected exact 142, got ${c137_1s}`);
      check(c300_big === 310, `§3c 300/s at t=2e14 ms: expected exact 310, got ${c300_big}`);

      // Fixed integral interval_ms + multi-unit cost + lazy eviction check
      {
        const r1 = unwrap<[number, number, number, boolean, number]>(
          mod.rl_step_interval(250, 4, 1000, 0, 1000, 1000, 3),
          "iv_cost3",
        );
        check(r1[3] === true && r1[1] === 750 && r1[2] === 1750, `§3c interval cost=3 mismatch: ${JSON.stringify(r1)}`);
        check(unwrap(mod.rl_is_evictable(r1[0], r1[1], r1[2], 1749), "ev_false") === false, "§3c not evictable at tat-1");
        check(unwrap(mod.rl_is_evictable(r1[0], r1[1], r1[2], 1750), "ev_true") === true, "§3c evictable at exact tat");

        const r2 = unwrap<[number, number, number, boolean, number]>(
          mod.rl_step_interval(250, 4, r1[0], r1[1], r1[2], 1000, 2),
          "iv_cost2_lim",
        );
        check(r2[3] === false && r2[4] === 250, `§3c interval cost=2 denied expected retry=250, got ${JSON.stringify(r2)}`);
        const r3 = unwrap<[number, number, number, boolean, number]>(
          mod.rl_step_interval(250, 4, r2[0], r2[1], r2[2], 1000 + r2[4], 2),
          "iv_cost2_ok",
        );
        check(r3[3] === true, "§3c interval retry at now+250 MUST be Allowed");
      }

      // Differential parity vs `tautc run` reference interpreter
      {
        const runInterp = (qfn: string, args: unknown[]) => {
          const r = runBin(bin, [
            "--allow-unpinned-std",
            "--std-dir",
            stagedStd,
            "run",
            execProj,
            "--fn",
            qfn,
            "--args",
            JSON.stringify(args),
            "--json",
          ]);
          check(r.status === 0, `§3 interp ${qfn} failed: ${r.stdout}\n${r.stderr}`);
          return JSON.parse(r.stdout.trim());
        };
        const iSched = runInterp("Harness.sched_and_then_phases", [
          { k: "Int", v: 3 },
          { k: "Bool", v: true },
        ]);
        check(iSched.status === "ok" && Number(iSched.value.v) === 400, `§3 interp Schedule mismatch: ${JSON.stringify(iSched)}`);
        const iP19Int = runInterp("Harness.sched_intersect_and_then_p1_9", [{ k: "Int", v: 2 }]);
        check(iP19Int.status === "ok" && Number(iP19Int.value.v) === 50, `§3 interp P1-9 intersect(and_then) mismatch: ${JSON.stringify(iP19Int)}`);
        const iP19Mid = runInterp("Harness.sched_and_then_3phase_right", [{ k: "Int", v: 2 }]);
        check(iP19Mid.status === "ok" && Number(iP19Mid.value.v) === 20, `§3 interp P1-9 3-phase middle mismatch: ${JSON.stringify(iP19Mid)}`);
        const iP19End = runInterp("Harness.sched_and_then_3phase_right", [{ k: "Int", v: 4 }]);
        check(iP19End.status === "ok" && Number(iP19End.value.v) === 30, `§3 interp P1-9 3-phase tail mismatch: ${JSON.stringify(iP19End)}`);
        // Astra P1-ScheduleElapsedPhase interpreter parity
        for (const [att, expected] of [
          [0, 0],
          [1, -1],
          [2, -1],
          [1000, -1],
        ] as const) {
          const iEl = runInterp("Harness.sched_elapsed_then_attempts", [
            { k: "Int", v: att },
            { k: "Int", v: 0 },
          ]);
          check(
            iEl.status === "ok" && Number(iEl.value.v) === expected,
            `§3 interp P1-ScheduleElapsedPhase att=${att} expected ${expected}, got ${JSON.stringify(iEl)}`,
          );
        }
        const iMix5 = runInterp("Harness.sched_mixed_elapsed_attempts_then_attempts", [
          { k: "Int", v: 5 },
          { k: "Int", v: 100 },
        ]);
        check(
          iMix5.status === "ok" && Number(iMix5.value.v) === -1,
          `§3 interp P1-ScheduleElapsedPhase mixed left att=5 expected -1, got ${JSON.stringify(iMix5)}`,
        );
        // Astra M3 P1-Schedule (`schednest` & stateful `schedplus`) interpreter parity
        for (const [att, expected] of [
          [0, 0],
          [1, 0],
          [2, -1],
          [3, -1],
        ] as const) {
          const iNest = runInterp("Harness.sched_nested_elapsed_zero_left", [{ k: "Int", v: att }]);
          check(
            iNest.status === "ok" && Number(iNest.value.v) === expected,
            `§3 interp M3 schednest att=${att} expected ${expected}, got ${JSON.stringify(iNest)}`,
          );
        }
        const iStPlus = runInterp("Harness.sched_state_elapsed_then_one", [
          { k: "Int", v: 0 },
          { k: "Int", v: 10 },
          { k: "Int", v: 20 },
          { k: "Int", v: 30 },
          { k: "Int", v: 10 },
        ]);
        check(
          iStPlus.status === "ok" &&
            Number(iStPlus.value.v[0].v) === 0 &&
            Number(iStPlus.value.v[1].v) === 0 &&
            Number(iStPlus.value.v[2].v) === -1 &&
            Number(iStPlus.value.v[3].v) === -1,
          `§3 interp M3 stateful schedplus mismatch: ${JSON.stringify(iStPlus)}`,
        );
        const iCb = runInterp("Harness.cb_lifecycle_scenario", []);
        check(
          iCb.status === "ok" &&
            Number(iCb.value.v[0].v) === cbRes[0] &&
            Number(iCb.value.v[1].v) === cbRes[1] &&
            iCb.value.v[3].v === true &&
            iCb.value.v[4].v === true &&
            Number(iCb.value.v[5].v) === 500,
          `§3 interp CircuitBreaker mismatch: ${JSON.stringify(iCb)}`,
        );
        const iRl = runInterp("Harness.rl_step_per_sec", [
          { k: "Int", v: 300 },
          { k: "Int", v: 1 },
          { k: "Int", v: 0 },
          { k: "Int", v: 1000 },
          { k: "Int", v: 4 },
          { k: "Int", v: 0 },
          { k: "Int", v: 1 },
        ]);
        check(
          iRl.status === "ok" && iRl.value.v[3].v === false && Number(iRl.value.v[4].v) === 4,
          `§3 interp RateLimiter mismatch: ${JSON.stringify(iRl)}`,
        );
      }

      console.log(
        `  [§3] JS + interpreter differential parity (${ENGINE}): ` +
          `300/s=${c300_1s}/${c300_10s}, 700/s=${c700_1s}/${c700_10s}, 2000/s=${c2000_1s}/${c2000_10s} — OK`,
      );
    }

    // -------------------------------------------------------------------------
    // §4. C99 (`tautc build --c` + `cc -std=c99 -O2`) & Standalone WASM Parity
    // -------------------------------------------------------------------------
    {
      // 4a. Full C99 compilation of all 3 resilience modules + `cc -std=c99 -O2 -Wall -Wextra`
      //     AND native C99 execution parity for P1-ScheduleElapsedPhase!
      const cProj = mkTmp("taut_res_c99_");
      for (const m of ["Schedule", "CircuitBreaker", "RateLimiter"]) {
        const src = readFileSync(join(STD_DIR, `Std/${m}.tt`), "utf8").replace(`module Std.${m}`, `module ResC.${m}`);
        writeProjFile(cProj, `src/ResC/${m}.tt`, src);
      }
      writeProjFile(
        cProj,
        "src/ResC/Probe.tt",
        `module ResC.Probe
level L3
realm shared

import ResC.Schedule

pub export fn elapsed_then_one(attempt: Int) -> Int
  requires 0 <= attempt && attempt <= 1_000_000_000
= {
  let s = ResC.Schedule.and_then(
    first: ResC.Schedule.max_elapsed(max_ms: 0),
    second: ResC.Schedule.max_attempts(limit: 1),
  )
  ResC.Schedule.delay_or(ResC.Schedule.step(s, attempt: attempt, elapsed_ms: 0, jitter_permille: 0), fallback_ms: -1)
}

pub export fn nested_elapsed_then_two(attempt: Int) -> Int
  requires 0 <= attempt && attempt <= 1_000_000_000
= {
  let inner = ResC.Schedule.and_then(
    first: ResC.Schedule.max_elapsed(max_ms: 0),
    second: ResC.Schedule.max_attempts(limit: 1),
  )
  let s = ResC.Schedule.and_then(first: inner, second: ResC.Schedule.max_attempts(limit: 1))
  ResC.Schedule.delay_or(ResC.Schedule.step(s, attempt: attempt, elapsed_ms: 0, jitter_permille: 0), fallback_ms: -1)
}
`,
      );
      const cOut = join(cProj, "out_c");
      const cr = runBin(bin, ["--std-dir", pinCiStd, "build", "--c", cProj, "--out", cOut, "--json"]);
      check(cr.status === 0, `§4a tautc build --c failed: ${cr.stdout}\n${cr.stderr}`);
      const cMod = join(cOut, "taut_module.c");
      check(existsSync(cMod), "§4a expected taut_module.c");
      const cHdr = readFileSync(join(cOut, "taut_module.h"), "utf8");
      const cFnMatch = /int64_t\s+(taut_[A-Za-z0-9_]*elapsed__then__one)\s*\(/.exec(cHdr);
      const cNestMatch = /int64_t\s+(taut_[A-Za-z0-9_]*nested__elapsed__then__two)\s*\(/.exec(cHdr);
      check(cFnMatch !== null, `§4a expected exported C99 symbol for elapsed_then_one in taut_module.h:\n${cHdr}`);
      check(cNestMatch !== null, `§4a expected exported C99 symbol for nested_elapsed_then_two in taut_module.h:\n${cHdr}`);
      const cCaller = join(cOut, "probe_main.c");
      const cBin = join(cOut, "probe_main");
      const cSym = cFnMatch ? cFnMatch[1] : "taut_m_11_ResC_dProbe_elapsed__then__one";
      const cNestSym = cNestMatch ? cNestMatch[1] : "taut_m_11_ResC_dProbe_nested__elapsed__then__two";
      writeFileSync(
        cCaller,
        `#include <stdio.h>
#include <stdint.h>
#include "taut_module.h"
int main(void) {
  int64_t a0 = ${cSym}(0);
  int64_t a1 = ${cSym}(1);
  int64_t a2 = ${cSym}(2);
  int64_t a1000 = ${cSym}(1000);
  int64_t n0 = ${cNestSym}(0);
  int64_t n1 = ${cNestSym}(1);
  int64_t n2 = ${cNestSym}(2);
  int64_t n3 = ${cNestSym}(3);
  printf("%lld,%lld,%lld,%lld|%lld,%lld,%lld,%lld\\n",
    (long long)a0, (long long)a1, (long long)a2, (long long)a1000,
    (long long)n0, (long long)n1, (long long)n2, (long long)n3);
  return (a0 == 0 && a1 == -1 && a2 == -1 && a1000 == -1 && n0 == 0 && n1 == 0 && n2 == -1 && n3 == -1) ? 0 : 1;
}
`,
        "utf8",
      );
      const cc = spawnSync(
        "cc",
        ["-std=c99", "-O2", "-Wall", "-Wextra", "-I", cOut, cCaller, cMod, "-o", cBin],
        { encoding: "utf8" },
      );
      check(cc.status === 0, `§4a cc -std=c99 -O2 -Wall -Wextra link failed:\n${cc.stderr}`);
      if (cc.status === 0) {
        const cRun = spawnSync(cBin, [], { encoding: "utf8" });
        check(
          cRun.status === 0 && cRun.stdout.trim() === "0,-1,-1,-1|0,0,-1,-1",
          `§4a C99 native elapsed_then_one/nested_elapsed_then_two mismatch: rc=${cRun.status} out=${cRun.stdout.trim()} err=${cRun.stderr}`,
        );
      }

      // 4b. Standalone WebAssembly 1.0 MVP (`tautc build --wasm`) on pure scalar resilience math
      const wProj = mkTmp("taut_res_wasm_");
      writeProjFile(
        wProj,
        "src/ResWasm.tt",
        `module ResWasm
level L3
realm shared

import Core.Int

pub fn exp_backoff_ms(
  base_ms: Int,
  cap_ms: Int,
  attempt: Int,
) -> Int
  requires 0 <= base_ms && base_ms <= cap_ms && cap_ms <= 1_000_000_000_000
  requires 0 <= attempt && attempt <= 1_000_000_000
  ensures match outcome {
    Ok(d) => 0 <= d && d <= cap_ms,
    Fail(_) => false,
  }
= if base_ms == 0 {
  0
} else if attempt == 0 {
  base_ms
} else if attempt >= 40 {
  cap_ms
} else {
  let hi = Int.div_euclid(lhs: attempt, rhs: 8)
  let lo = attempt - hi * 8
  let mid = if hi == 0 {
    base_ms
  } else if hi == 1 {
    Int.min(cap_ms, base_ms * 256)
  } else if hi == 2 {
    if base_ms >= 15_258_789 {
      cap_ms
    } else {
      Int.min(cap_ms, base_ms * 65_536)
    }
  } else if hi == 3 {
    if base_ms >= 59_605 {
      cap_ms
    } else {
      Int.min(cap_ms, base_ms * 16_777_216)
    }
  } else {
    if base_ms >= 233 {
      cap_ms
    } else {
      Int.min(cap_ms, base_ms * 4_294_967_296)
    }
  }
  if lo == 0 {
    mid
  } else if lo == 1 {
    Int.min(cap_ms, mid * 2)
  } else if lo == 2 {
    Int.min(cap_ms, mid * 4)
  } else if lo == 3 {
    Int.min(cap_ms, mid * 8)
  } else if lo == 4 {
    Int.min(cap_ms, mid * 16)
  } else if lo == 5 {
    Int.min(cap_ms, mid * 32)
  } else if lo == 6 {
    Int.min(cap_ms, mid * 64)
  } else {
    Int.min(cap_ms, mid * 128)
  }
}

pub fn scale_permille(
  raw_delay_ms: Int,
  permille: Int,
) -> Int
  requires 0 <= raw_delay_ms && raw_delay_ms <= 1_000_000_000_000
  requires 0 <= permille && permille <= 1000
  ensures match outcome {
    Ok(d) => 0 <= d && d <= raw_delay_ms,
    Fail(_) => false,
  }
= Int.div_euclid(lhs: raw_delay_ms * permille, rhs: 1000)

pub fn ceil_div(
  num: Int,
  den: Int,
) -> Int
  requires 0 <= num && num <= 8_640_000_000
  requires 1 <= den && den <= 1_000_000
  ensures match outcome {
    Ok(q) => 0 <= q && q <= num,
    Fail(_) => false,
  }
= if num == 0 {
  0
} else {
  (num + den - 1) / den
}

pub fn cb_remaining_cooldown_ms(
  opened_at_ms: Int,
  cooldown_ms: Int,
  now_ms: Int,
) -> Int
  requires 0 <= opened_at_ms && opened_at_ms <= 315_576_000_000_000
  requires 1 <= cooldown_ms && cooldown_ms <= 315_576_000_000_000
  requires 0 <= now_ms && now_ms <= 315_576_000_000_000
  ensures match outcome {
    Ok(r) => 0 <= r && r <= cooldown_ms,
    Fail(_) => false,
  }
= if now_ms <= opened_at_ms {
  cooldown_ms
} else if now_ms - opened_at_ms >= cooldown_ms {
  0
} else {
  cooldown_ms - (now_ms - opened_at_ms)
}

pub fn next_phase_attempt(
  attempt: Int,
  left_budget: Int,
) -> Int
  requires 0 <= attempt && attempt <= 1_000_000_000
  requires -2 <= left_budget && left_budget <= 1_000_000_000
  ensures match outcome {
    Ok(next_att) => 0 <= next_att && next_att <= attempt,
    Fail(_) => false,
  }
= if left_budget >= 0 && attempt >= left_budget {
  attempt - left_budget
} else {
  attempt
}

pub fn elapsed_then_attempts_step(
  max_elapsed_ms: Int,
  elapsed_ms: Int,
  attempt: Int,
  right_limit: Int,
) -> Int
  requires 0 <= max_elapsed_ms && max_elapsed_ms <= 315_576_000_000_000
  requires 0 <= elapsed_ms && elapsed_ms <= 315_576_000_000_000
  requires 0 <= attempt && attempt <= 1_000_000_000
  requires 0 <= right_limit && right_limit <= 1_000_000_000
  ensures match outcome {
    Ok(r) => r == -1 || r == 0,
    Fail(_) => false,
  }
= if elapsed_ms < max_elapsed_ms {
  0
} else {
  let next_att = next_phase_attempt(attempt: attempt, left_budget: -2)
  if next_att >= right_limit {
    -1
  } else {
    0
  }
}
`,
      );
      const wOut = join(wProj, "out_wasm");
      const wr = runBin(bin, ["--std-dir", pinCiStd, "build", "--wasm", wProj, "--out", wOut, "--json"]);
      check(wr.status === 0, `§4b tautc build --wasm failed: ${wr.stdout}\n${wr.stderr}`);
      const wJson = JSON.parse(wr.stdout.trim()) as { ok: boolean; wasm_bytes: number; exports: string[] };
      check(wJson.ok === true && wJson.wasm_bytes > 0, `§4b unexpected wasm build output: ${wr.stdout}`);

      // Instantiate & execute `.wasm.mjs` on BOTH Bun and Node
      const wLoader = await import(pathToFileURL(join(wOut, "ResWasm.wasm.mjs")).href + `?t=${Date.now()}`);
      const wInst = await wLoader.loadWasm(readFileSync(join(wOut, "ResWasm.wasm")));
      check(wInst.exp_backoff_ms(100, 1000, 0) === 100, "§4b wasm exp_backoff_ms(100,1000,0)==100");
      check(wInst.exp_backoff_ms(100, 1000, 3) === 800, "§4b wasm exp_backoff_ms(100,1000,3)==800");
      check(wInst.exp_backoff_ms(100, 1000, 53) === 1000, "§4b wasm exp_backoff_ms(100,1000,53)==1000");
      check(wInst.scale_permille(400, 500) === 200, "§4b wasm scale_permille(400,500)==200");
      check(wInst.ceil_div(1000, 300) === 4, "§4b wasm ceil_div(1000,300)==4");
      check(wInst.ceil_div(1000, 2000) === 1, "§4b wasm ceil_div(1000,2000)==1");
      check(wInst.cb_remaining_cooldown_ms(200, 1000, 700) === 500, "§4b wasm cb_remaining_cooldown_ms==500");
      check(wInst.next_phase_attempt(0, -2) === 0, "§4b wasm next_phase_attempt(0, -2)==0");
      check(wInst.next_phase_attempt(1, -2) === 1, "§4b wasm next_phase_attempt(1, -2)==1");
      check(wInst.next_phase_attempt(1000, -2) === 1000, "§4b wasm next_phase_attempt(1000, -2)==1000");
      check(wInst.next_phase_attempt(5, 2) === 3, "§4b wasm next_phase_attempt(5, 2)==3");
      check(wInst.elapsed_then_attempts_step(0, 0, 0, 1) === 0, "§4b wasm elapsed_then_attempts att=0 => Wait(0)");
      check(wInst.elapsed_then_attempts_step(0, 0, 1, 1) === -1, "§4b wasm elapsed_then_attempts att=1 => Stop");
      check(wInst.elapsed_then_attempts_step(0, 0, 1000, 1) === -1, "§4b wasm elapsed_then_attempts att=1000 => Stop");

      // Check freestanding wasm32 C99 compiles cleanly with clang --target=wasm32
      const wasmC = join(wOut, "ResWasm.wasm.c");
      const clangW = spawnSync(
        "clang",
        ["--target=wasm32", "-c", "-O2", "-Wall", "-Wextra", "-Werror", wasmC, "-o", `${wasmC}.o`],
        { encoding: "utf8" },
      );
      check(clangW.status === 0, `§4b clang --target=wasm32 failed:\n${clangW.stderr}`);

      console.log(
        `  [§4] C99 (all 3 modules, cc -std=c99 -O2 -Wall -Wextra) & WASM (${wJson.wasm_bytes} B, clang --target=wasm32) (${ENGINE}): OK`,
      );
    }

    // -------------------------------------------------------------------------
    // §5. Process Hygiene
    // -------------------------------------------------------------------------
    {
      const z3Live = countLiveZ3();
      check(z3Live === 0, `§5 expected zombieZ3 == 0, found ${z3Live}`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`SUMMARY (${ENGINE}): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
