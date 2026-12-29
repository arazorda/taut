/**
 * Regression Suite for P2 GAP-009 (`tautc verify [--ci]` on mixed L3 + L1/L0 projects + FP#7 cache)
 * and P2 GAP-006 (`print_verify_human` non-Proved reason visibility).
 *
 * Dual-runtime safe on BOTH Bun (JSC) and Node (V8), `zombieZ3=0`:
 *   bun run compiler/tests/diff_gap_009_verify_cli.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gap_009_verify_cli.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i]?.startsWith("--") && !bin) {
      bin = resolve(args[i]);
    }
  }
  if (!bin) {
    const candidate = resolve(__dirname, "../tautc");
    if (existsSync(candidate)) bin = candidate;
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (binary not found)");
  }
  return bin;
}

function runCmd(cmd: string, args: string[], cwd?: string) {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    cwd,
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    status: r.status,
    signal: r.signal,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

function countZ3Processes(): number {
  const r = spawnSync("pgrep", ["-x", "z3"], { encoding: "utf8" });
  if (r.status !== 0 || !r.stdout.trim()) return 0;
  return r.stdout.trim().split("\n").filter((l) => l.trim().length > 0).length;
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

interface VerifyFnJson {
  fnName: string;
  status: string;
  assumedDeps: string[];
  unverifiedDeps: string[];
  modularSpecGaps: string[];
  vcs: Array<{ id: string; passed: boolean; modularSpecGap?: boolean }>;
}

interface VerifyModJson {
  module: string;
  level: string;
  allProved: boolean;
  totalDurationMs: number;
  functions: VerifyFnJson[];
}

interface VerifyProjJson {
  allProved: boolean;
  z3Version: string;
  modules: VerifyModJson[];
  cache_hits?: number;
  cache_misses?: number;
}

function parseJson<T>(raw: string, label: string): T {
  try {
    return JSON.parse(raw.trim()) as T;
  } catch (e) {
    throw new Error(`Invalid JSON for ${label}: ${String(e)}\nraw=${raw.slice(0, 600)}`);
  }
}

async function main(): Promise<void> {
  const bin = parseBin();
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  const engine = isBun ? "bun" : "node";
  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  let passed = 0;
  let failed = 0;
  const check = (cond: unknown, label: string): void => {
    if (cond) {
      passed++;
    } else {
      failed++;
      console.error(`FAIL [${engine}]: ${label}`);
    }
  };

  const z3Before = countZ3Processes();

  try {
    // =========================================================================
    // §1. GAP-009: Mixed L3 + L1 + L0 project (`tautc verify --ci` human + JSON)
    // =========================================================================
    {
      const proj = mkTmp("taut_gap009_mixed_");
      writeProjFile(proj, "taut.toml", `[package]\nname = "mixed_app"\nversion = "0.1.0"\n`);
      writeProjFile(
        proj,
        "src/AppCore/Math.tt",
        `module AppCore.Math
level L3
realm shared

@complete
pub export fn safe_add(a: Int, b: Int) -> Int
  uses {}
  requires a >= 0 && a <= 1000
  requires b >= 0 && b <= 1000
  ensures outcome == Ok(a + b)
= a + b
`,
      );
      writeProjFile(
        proj,
        "src/App/Service.tt",
        `module App.Service
level L1
realm server

import AppCore.Math

pub cap DbCap in realm server {
  pub fn read_offset() -> Int
}

-- Effectful + uncontracted arithmetic at L1: MUST be skipped (not gated by Z3!)
pub fn compute_with_db(x: Int) -> Int uses { DbCap } = {
  let off = DbCap.read_offset()
  let y = AppCore.Math.safe_add(a: 10, b: 20)
  (x + off + y) / (x + 1)
}
`,
      );
      writeProjFile(
        proj,
        "src/App/Legacy.tt",
        `module App.Legacy
level L0
realm shared

-- Uncontracted division at L0: MUST be skipped (not gated by Z3!)
pub fn raw_div(a: Int, b: Int) -> Int = a / b
`,
      );

      // Human output
      const rHum = runCmd(bin, ["verify", "--ci", proj]);
      check(rHum.signal === null, "§1a verify --ci human must not crash");
      check(
        rHum.status === 0,
        `§1a mixed L3+L1+L0 verify --ci must exit 0, got ${rHum.status}:\nstdout=${rHum.stdout}\nstderr=${rHum.stderr}`,
      );
      check(
        rHum.stdout.includes("PROVED AppCore.Math (L3,"),
        `§1a human output must report PROVED AppCore.Math (L3): ${rHum.stdout}`,
      );
      check(
        rHum.stdout.includes("SKIPPED App.Service (L1, 0 ms)"),
        `§1a human output must report SKIPPED App.Service (L1, 0 ms): ${rHum.stdout}`,
      );
      check(
        rHum.stdout.includes("SKIPPED App.Legacy (L0, 0 ms)"),
        `§1a human output must report SKIPPED App.Legacy (L0, 0 ms): ${rHum.stdout}`,
      );

      // JSON output
      const rJson = runCmd(bin, ["verify", "--ci", "--json", proj]);
      check(rJson.status === 0, `§1b mixed L3+L1+L0 verify --ci --json must exit 0: ${rJson.stdout}\n${rJson.stderr}`);
      const j = parseJson<VerifyProjJson>(rJson.stdout, "§1b mixed json");
      check(j.allProved === true, `§1b allProved must be true: ${rJson.stdout}`);
      const mCore = j.modules.find((m) => m.module === "AppCore.Math");
      const mSvc = j.modules.find((m) => m.module === "App.Service");
      const mLeg = j.modules.find((m) => m.module === "App.Legacy");
      check(
        mCore !== undefined && mCore.level === "L3" && mCore.allProved && mCore.functions.length === 1 && mCore.functions[0]?.status === "Proved",
        `§1b AppCore.Math must be L3 Proved: ${JSON.stringify(mCore)}`,
      );
      check(
        mSvc !== undefined && mSvc.level === "L1" && mSvc.allProved && mSvc.functions.length === 0 && mSvc.totalDurationMs === 0,
        `§1b App.Service must be skipped L1 (allProved=true, functions=[]): ${JSON.stringify(mSvc)}`,
      );
      check(
        mLeg !== undefined && mLeg.level === "L0" && mLeg.allProved && mLeg.functions.length === 0 && mLeg.totalDurationMs === 0,
        `§1b App.Legacy must be skipped L0 (allProved=true, functions=[]): ${JSON.stringify(mLeg)}`,
      );
    }

    // =========================================================================
    // §2. GAP-009: Mixed L3 + L1 where L3 FAILS -> MUST still exit 1!
    // =========================================================================
    {
      const proj = mkTmp("taut_gap009_l3_fail_");
      writeProjFile(proj, "taut.toml", `[package]\nname = "mixed_fail"\nversion = "0.1.0"\n`);
      writeProjFile(
        proj,
        "src/Bad/Core.tt",
        `module Bad.Core
level L3
realm shared

pub fn div_zero(x: Int) -> Int = 100 / x
`,
      );
      writeProjFile(
        proj,
        "src/App/OkL1.tt",
        `module App.OkL1
level L1
realm shared

pub fn wrap(x: Int) -> Int = x + 1
`,
      );

      const rHum = runCmd(bin, ["verify", "--ci", proj]);
      check(rHum.status === 1, `§2 mixed project with failing L3 must exit 1, got ${rHum.status}`);
      check(rHum.stdout.includes("FAILED Bad.Core (L3,"), `§2 expected FAILED Bad.Core (L3): ${rHum.stdout}`);
      check(rHum.stdout.includes("SKIPPED App.OkL1 (L1, 0 ms)"), `§2 expected SKIPPED App.OkL1 (L1, 0 ms): ${rHum.stdout}`);

      const rJson = runCmd(bin, ["verify", "--ci", "--json", proj]);
      check(rJson.status === 1, `§2 JSON failing L3 must exit 1`);
      const j = parseJson<VerifyProjJson>(rJson.stdout, "§2 fail json");
      check(j.allProved === false, `§2 allProved must be false`);
      const mBad = j.modules.find((m) => m.module === "Bad.Core");
      check(mBad?.allProved === false && mBad.functions[0]?.status === "Refuted", `§2 Bad.Core must be Refuted`);
    }

    // =========================================================================
    // §3. GAP-009: Pure L0/L1 project (valid -> SKIPPED exit 0; ill-typed -> exit 1)
    // =========================================================================
    {
      const okProj = mkTmp("taut_gap009_l1_only_");
      writeProjFile(
        okProj,
        "src/Only/L1.tt",
        `module Only.L1
level L1
realm shared

pub fn f(x: Int) -> Int = 100 / x
`,
      );
      const rOk = runCmd(bin, ["verify", "--ci", okProj]);
      check(rOk.status === 0, `§3a pure L1 project verify --ci must exit 0: ${rOk.stdout}\n${rOk.stderr}`);
      check(rOk.stdout.includes("SKIPPED Only.L1 (L1, 0 ms)"), `§3a expected SKIPPED Only.L1 (L1, 0 ms): ${rOk.stdout}`);

      const badProj = mkTmp("taut_gap009_l1_badtc_");
      writeProjFile(
        badProj,
        "src/Bad/L1.tt",
        `module Bad.L1
level L1
realm shared

pub fn broken() -> Int = "not-an-int"
`,
      );
      const rBad = runCmd(bin, ["verify", "--ci", badProj]);
      check(rBad.status === 1, `§3b ill-typed L1 project must exit 1, got ${rBad.status}`);
      check(
        rBad.stderr.includes("typecheck error"),
        `§3b ill-typed L1 project must report typecheck error on stderr: stderr=${rBad.stderr}`,
      );
    }

    // =========================================================================
    // §4. GAP-009: FP#7 cache reuse on mixed L3 + L1 (zero spurious Z3 runs!)
    // =========================================================================
    {
      const proj = mkTmp("taut_gap009_fp7_");
      const cacheDir = join(proj, ".taut-cache");
      writeProjFile(
        proj,
        "src/Kern/Math.tt",
        `module Kern.Math
level L3
realm shared

@complete
pub export fn inc(x: Int) -> Int
  uses {}
  requires x >= 0 && x <= 100
  ensures outcome == Ok(x + 1)
= x + 1
`,
      );
      writeProjFile(
        proj,
        "src/Api/Wrap.tt",
        `module Api.Wrap
level L1
realm shared

import Kern.Math

pub fn do_wrap(x: Int) -> Int = {
  let y = Kern.Math.inc(x: 5)
  x / (y - 5)
}
`,
      );

      // 4a. Cold cached run
      const rCold = runCmd(bin, ["verify", "--cache-dir", cacheDir, "--json", proj]);
      check(rCold.status === 0, `§4a cold mixed verify must exit 0: ${rCold.stdout}\n${rCold.stderr}`);
      const jCold = parseJson<VerifyProjJson>(rCold.stdout, "§4a cold");
      check(
        jCold.allProved === true && jCold.cache_hits === 0 && jCold.cache_misses === 2,
        `§4a cold expected allProved=true, hits=0, misses=2: ${rCold.stdout}`,
      );

      // 4b. Warm cached run -> BOTH L3 and L1 hit cache (ZERO spurious Z3!)
      const rWarm = runCmd(bin, ["verify", "--cache-dir", cacheDir, "--json", proj]);
      check(rWarm.status === 0, `§4b warm mixed verify must exit 0: ${rWarm.stdout}\n${rWarm.stderr}`);
      const jWarm = parseJson<VerifyProjJson>(rWarm.stdout, "§4b warm");
      check(
        jWarm.allProved === true && jWarm.cache_hits === 2 && jWarm.cache_misses === 0,
        `§4b warm expected allProved=true, hits=2, misses=0: ${rWarm.stdout}`,
      );

      // 4c. Valid edit to L1 only -> L3 remains a cache hit (hits=1, misses=1, 0 Z3!)
      writeProjFile(
        proj,
        "src/Api/Wrap.tt",
        `module Api.Wrap
level L1
realm shared

import Kern.Math

pub fn do_wrap(x: Int) -> Int = {
  let y = Kern.Math.inc(x: 7)
  x / (y - 7)
}
`,
      );
      const rEditOk = runCmd(bin, ["verify", "--cache-dir", cacheDir, "--json", proj]);
      check(rEditOk.status === 0, `§4c valid L1 edit must exit 0: ${rEditOk.stdout}\n${rEditOk.stderr}`);
      const jEditOk = parseJson<VerifyProjJson>(rEditOk.stdout, "§4c edit ok");
      check(
        jEditOk.allProved === true && jEditOk.cache_hits === 1 && jEditOk.cache_misses === 1,
        `§4c valid L1 edit expected hits=1 (Kern.Math), misses=1 (Api.Wrap): ${rEditOk.stdout}`,
      );

      // 4d. Ill-typed edit to L1 only -> MUST fail typecheck even though L3 is cached!
      writeProjFile(
        proj,
        "src/Api/Wrap.tt",
        `module Api.Wrap
level L1
realm shared

import Kern.Math

pub fn do_wrap(x: Int) -> Int = "bad-type"
`,
      );
      const rEditBad = runCmd(bin, ["verify", "--cache-dir", cacheDir, proj]);
      check(rEditBad.status === 1, `§4d ill-typed L1 edit must exit 1, got ${rEditBad.status}`);
      check(
        rEditBad.stderr.includes("typecheck error"),
        `§4d ill-typed L1 edit must report typecheck error on stderr: ${rEditBad.stderr}`,
      );

      // 4e. Promoting L1 -> L3 (with failing div-by-zero) MUST invalidate skipped cache and run Z3!
      writeProjFile(
        proj,
        "src/Api/Wrap.tt",
        `module Api.Wrap
level L3
realm shared

import Kern.Math

pub fn do_wrap(x: Int) -> Int = {
  let y = Kern.Math.inc(x: 7)
  y / x
}
`,
      );
      const rPromoted = runCmd(bin, ["verify", "--cache-dir", cacheDir, "--json", proj]);
      check(rPromoted.status === 1, `§4e promoted L1->L3 with div-by-zero must fail verify: ${rPromoted.stdout}`);
      const jProm = parseJson<VerifyProjJson>(rPromoted.stdout, "§4e promoted");
      const mWrap = jProm.modules.find((m) => m.module === "Api.Wrap");
      check(
        jProm.allProved === false && mWrap?.level === "L3" && mWrap.functions[0]?.status === "Refuted",
        `§4e promoted Api.Wrap must be L3 Refuted: ${JSON.stringify(mWrap)}`,
      );
    }

    // =========================================================================
    // §5. GAP-006: `print_verify_human` explains EVERY non-Proved status!
    // =========================================================================
    {
      // 5a. Unknown with 0 failed VCs (unmodeled Text.lines builtin + effectful L3 fn)
      const unkProj = mkTmp("taut_gap006_unk_");
      writeProjFile(
        unkProj,
        "src/Gap006/Unk.tt",
        `module Gap006.Unk
level L3
realm server

import Core.Text

pub cap ClockCap in realm server {
  pub fn tick() -> Int
}

pub fn with_unmodeled_builtin(s: Text) -> Int = {
  let _ = Core.Text.lines(s)
  0
}

pub fn with_effect() -> Int uses { ClockCap } = 42
`,
      );
      const rUnk = runCmd(bin, ["verify", "--ci", unkProj]);
      check(rUnk.status === 1, `§5a Unknown L3 functions must exit 1, got ${rUnk.status}`);
      check(
        rUnk.stdout.includes("Unknown with_unmodeled_builtin"),
        `§5a missing Unknown with_unmodeled_builtin line:\n${rUnk.stdout}`,
      );
      check(rUnk.stdout.includes("Unknown with_effect"), `§5a missing Unknown with_effect line:\n${rUnk.stdout}`);
      // Every Unknown line MUST be immediately followed by an indented reason line!
      const unkLines = rUnk.stdout.split("\n");
      for (const fn of ["with_unmodeled_builtin", "with_effect"]) {
        const idx = unkLines.findIndex((l) => l.includes(`Unknown ${fn} (`));
        const nextLine = idx >= 0 ? (unkLines[idx + 1] ?? "") : "";
        check(
          idx >= 0 && nextLine.startsWith("    ") && nextLine.trim().length > 0,
          `§5a Unknown ${fn} MUST have indented explanation line, got next=${JSON.stringify(nextLine)}\nfull:\n${rUnk.stdout}`,
        );
      }

      // 5b. ProvedModulo (direct assume + transitive assumed_deps + unverified_deps via bad lemma)
      const pmProj = mkTmp("taut_gap006_pm_");
      writeProjFile(
        pmProj,
        "src/Gap006/Pm.tt",
        `module Gap006.Pm
level L3
realm shared

pub proof fn bad_lem(x: Int) -> ()
  ensures x > x + 1
= ()

pub fn leaf_assumed(x: Int) -> Int
  requires x >= 0 && x < 100
  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }
= {
  let _ = assume("tcb-demo") true
  x + 1
}

pub fn caller_assumed(x: Int) -> Int
  requires x >= 0 && x < 100
  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }
= leaf_assumed(x: x)

pub fn caller_unverified(x: Int) -> Int
  ensures outcome == Ok(x)
= {
  use_lemma(bad_lem, x: x)
  x
}
`,
      );
      const rPm = runCmd(bin, ["verify", "--ci", pmProj]);
      check(rPm.status === 1, `§5b ProvedModulo must exit 1, got ${rPm.status}`);
      check(
        rPm.stdout.includes("ProvedModulo leaf_assumed") && rPm.stdout.includes("    assumed_deps: tcb-demo"),
        `§5b leaf_assumed must print assumed_deps: tcb-demo:\n${rPm.stdout}`,
      );
      check(
        rPm.stdout.includes("ProvedModulo caller_assumed") && rPm.stdout.includes("leaf_assumed"),
        `§5b caller_assumed must print assumed_deps including leaf_assumed:\n${rPm.stdout}`,
      );
      check(
        rPm.stdout.includes("Unknown caller_unverified") && rPm.stdout.includes("    unverified_deps: bad_lem"),
        `§5b caller_unverified must print unverified_deps: bad_lem:\n${rPm.stdout}`,
      );

      // 5c. Vacuous + @complete Underdetermined
      const vuProj = mkTmp("taut_gap006_vu_");
      writeProjFile(
        vuProj,
        "src/Gap006/Vu.tt",
        `module Gap006.Vu
level L3
realm shared

pub fn vacuous_fn(x: Int) -> Int
  requires x > 10 && x < 5
  ensures outcome == Ok(x)
= x

@complete
pub fn underdet_fn(x: Int) -> Int
  requires x >= 0 && x <= 10
  ensures match outcome {
    Ok(r) => r >= x,
    Fail(_) => false,
  }
= x
`,
      );
      const rVu = runCmd(bin, ["verify", "--ci", vuProj]);
      check(rVu.status === 1, `§5c Vacuous/Underdetermined must exit 1, got ${rVu.status}`);
      check(
        rVu.stdout.includes("Vacuous vacuous_fn") && rVu.stdout.includes("    vacuity:"),
        `§5c Vacuous must print indented vacuity reason:\n${rVu.stdout}`,
      );
      check(
        rVu.stdout.includes("Underdetermined underdet_fn") && rVu.stdout.includes("    determinacy (Underdetermined):"),
        `§5c Underdetermined must print indented determinacy reason:\n${rVu.stdout}`,
      );

      // 5d. Refuted with ModularSpecGap
      const gapProj = mkTmp("taut_gap006_msgap_");
      writeProjFile(
        gapProj,
        "src/Gap006/Helper.tt",
        `module Gap006.Helper
level L3
realm shared

pub fn always_pos(x: Int) -> Int
  requires x >= 0 && x <= 10
  ensures match outcome { Ok(r) => r >= 0, Fail(_) => false }
= x + 1
`,
      );
      writeProjFile(
        gapProj,
        "src/Gap006/Caller.tt",
        `module Gap006.Caller
level L3
realm shared

import Gap006.Helper

pub fn div_by_helper(x: Int) -> Int
  requires x >= 0 && x <= 10
= 100 / Gap006.Helper.always_pos(x: x)
`,
      );
      const rGap = runCmd(bin, ["verify", "--ci", gapProj]);
      check(rGap.status === 1, `§5d ModularSpecGap Refuted must exit 1, got ${rGap.status}`);
      check(
        rGap.stdout.includes("Refuted div_by_helper") && rGap.stdout.includes("    modular_spec_gap:"),
        `§5d ModularSpecGap must print indented modular_spec_gap line:\n${rGap.stdout}`,
      );
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  const z3After = countZ3Processes();
  const zombieZ3 = Math.max(0, z3After - z3Before);
  check(zombieZ3 === 0, `zombieZ3 must be 0 (before=${z3Before}, after=${z3After})`);

  console.log(`[diff_gap_009_verify_cli] ${engine}: ${passed} passed, ${failed} failed (zombieZ3=${zombieZ3})`);
  if (failed > 0) process.exit(1);
}

main();
