/**
 * Taut Phase 6A Wave 1 — Per-Module FP#7 Proof Cache (`TMI_VERSION = 6`) Suite (`diff_phase6a_fp7.ts`)
 *
 * Cross-runtime safe on BOTH Bun (JSC) and Node (V8).
 *
 * Tests:
 *   1. 12-module L3 DAG: cold verify (0 hits, 12 misses) -> warm verify (12 hits, 0 misses)
 *      with bit-for-bit identical normalized `ProjectVerifyReport` JSON (every module, function,
 *      evidence status, vacuity, okReachable, determinacy, specMirrorsBody, assumedDeps, and VC).
 *   2. Body-only edit of 1 mid module (`M05`) AND 1 leaf module (`M01`) WITHOUT changing public
 *      contracts -> ONLY that 1 module is re-proved (`cache_hits === 11`, `cache_misses === 1`),
 *      matching clean cold verification bit-for-bit.
 *   3. Public `ensures` edit, `spec fn` body edit (including adversarial caller breakage without
 *      editing caller!), `struct invariant` edit (breaking caller without editing caller!), and
 *      `opaque invariant` edit -> ONLY that module + its transitive downstream dependents are
 *      re-proved while all unrelated modules stay cache hits!
 *   4. `Proved -> ProvedModulo` upstream degradation invalidates downstream dependents in the same
 *      run; warm cache hit on `ProvedModulo` preserves exact `status: "ProvedModulo"`, `assumedDeps`,
 *      `allProved: false`, and non-zero exit (NEVER laundering `ProvedModulo` to `Proved`!).
 *   5. `tautc verify --ci` ALWAYS bypasses local FP#7 cache (`cache_hits === 0`, `cache_misses === 12`)
 *      and discharges zero VCs via octagon.
 *   6. `std_sha256` namespace partitioning (`<cacheDir>/fp7/<std_sha256>/`): switching `--std-sha256`
 *      isolates cache namespaces without cross-poisoning.
 *   7. Corrupt / bit-flipped FP#7 `.tmi` recovers cleanly (11 hits, 1 miss) and `zombieZ3 === 0`.
 *
 * Usage:
 *   bun run compiler/tests/diff_phase6a_fp7.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6a_fp7.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");

interface CmdResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  wallMs: number;
}

interface VcJson {
  id: string;
  kind: string;
  passed: boolean;
  dischargedBy: string;
  durationMs: number;
  modularSpecGap?: boolean;
}

interface FnVerifyJson {
  fnName: string;
  status: string;
  vacuity: { passed: boolean };
  okReachable: { passed: boolean };
  determinacy: { status: string; differences: string[] };
  specMirrorsBody: { mirrorsBody: boolean; hasIndependentEnsures: boolean };
  assumedDeps: string[];
  unverifiedDeps: string[];
  modularSpecGaps: string[];
  vcs: VcJson[];
}

interface ModVerifyJson {
  module: string;
  level: string;
  allProved: boolean;
  z3Version: string;
  totalDurationMs: number;
  functions: FnVerifyJson[];
}

interface ProjectVerifyJson {
  allProved: boolean;
  z3Version: string;
  totalDurationMs: number;
  modules: ModVerifyJson[];
  cache_hits?: number;
  cache_misses?: number;
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function parseBinArg(argv: string[]): string {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--bin" && i + 1 < argv.length) return resolve(argv[i + 1]!);
    if (a.startsWith("--bin=")) return resolve(a.slice(6));
    if (!a.startsWith("-")) return resolve(a);
  }
  const c1 = resolve(REPO_ROOT, "compiler/target/release/tautc");
  if (existsSync(c1)) return c1;
  throw new Error("Missing --bin <path-to-tautc>");
}

function runBin(binPath: string, args: string[]): CmdResult {
  const t0 = performance.now();
  const r = spawnSync(binPath, args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 30_000,
  });
  const wallMs = performance.now() - t0;
  if (r.error) throw r.error;
  return {
    status: r.status,
    signal: r.signal,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    wallMs,
  };
}

function parseJson<T>(res: CmdResult, label: string): T {
  const txt = res.stdout.trim();
  assert(txt.length > 0, `${label}: empty stdout (status=${res.status}, stderr=${res.stderr.slice(0, 400)})`);
  try {
    return JSON.parse(txt) as T;
  } catch (e) {
    throw new Error(`${label}: invalid JSON (${String(e)}): ${txt.slice(0, 400)}`);
  }
}

function writeProj(root: string, files: Record<string, string>): string {
  mkdirSync(root, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  return root;
}

function normalizeVerifyReport(rep: ProjectVerifyJson): unknown {
  return {
    allProved: rep.allProved,
    z3Version: rep.z3Version,
    modules: rep.modules.map((m) => ({
      module: m.module,
      level: m.level,
      allProved: m.allProved,
      z3Version: m.z3Version,
      functions: m.functions.map((f) => ({
        fnName: f.fnName,
        status: f.status,
        vacuity: f.vacuity,
        okReachable: f.okReachable,
        determinacy: f.determinacy,
        specMirrorsBody: f.specMirrorsBody,
        assumedDeps: f.assumedDeps,
        unverifiedDeps: f.unverifiedDeps,
        modularSpecGaps: f.modularSpecGaps,
        vcs: f.vcs.map((v) => ({
          id: v.id,
          kind: v.kind,
          passed: v.passed,
          dischargedBy: v.dischargedBy,
          modularSpecGap: v.modularSpecGap ?? false,
        })),
      })),
    })),
  };
}

function assertReportBitIdentical(actual: ProjectVerifyJson, expected: ProjectVerifyJson, label: string): void {
  const a = JSON.stringify(normalizeVerifyReport(actual));
  const b = JSON.stringify(normalizeVerifyReport(expected));
  if (a !== b) {
    throw new Error(`${label}: report mismatch!\nACTUAL:   ${a.slice(0, 1200)}\nEXPECTED: ${b.slice(0, 1200)}`);
  }
}

function findFn(rep: ProjectVerifyJson, modName: string, fnName: string): FnVerifyJson | undefined {
  const m = rep.modules.find((x) => x.module === modName);
  return m?.functions.find((f) => f.fnName === fnName);
}

function countZombieZ3(): number {
  const r = spawnSync("ps", ["-eo", "pid,ppid,comm"], { encoding: "utf8" });
  if (r.status !== 0 || !r.stdout.trim()) return 0;
  const children = new Map<number, number[]>();
  const commByPid = new Map<number, string>();
  for (const line of r.stdout.trim().split("\n").slice(1)) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const comm = m[3]!.trim();
    commByPid.set(pid, comm);
    const list = children.get(ppid);
    if (list) list.push(pid);
    else children.set(ppid, [pid]);
  }
  let count = 0;
  const stack = [...(children.get(process.pid) ?? [])];
  const seen = new Set<number>();
  while (stack.length > 0) {
    const pid = stack.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const comm = commByPid.get(pid) ?? "";
    const base = comm.split("/").pop() ?? comm;
    if (base === "z3") count++;
    const kids = children.get(pid);
    if (kids) stack.push(...kids);
  }
  return count;
}

// =============================================================================
// 12-Module L3 DAG Fixture
// =============================================================================
// Branch A (6 modules): M01 -> M02, M03 -> M05 -> M08 -> M11
// Branch B (3 modules): M04 (struct inv + spec fn) -> M07 -> M10
// Branch C (3 modules): M06 (opaque inv) -> M09 -> M12
//
// This cleanly exercises:
//   - Leaf body edit (M01) -> 11 hits, 1 miss
//   - Mid body edit (M05) -> 11 hits, 1 miss
//   - M04 ensures / spec fn / struct invariant / Proved->ProvedModulo -> 9 hits, 3 misses (M04, M07, M10)
//   - M06 opaque invariant -> 9 hits, 3 misses (M06, M09, M12)

interface TwelveModOpts {
  m01BodyExpr?: string;
  m05BodyExpr?: string;
  m04SpecDelta?: number;
  m04StructMin?: number;
  m04EnsWeak?: boolean;
  m04Assume?: boolean;
  m06OpaqueMin?: number;
}

function makeTwelveModuleProject(opts: TwelveModOpts = {}): Record<string, string> {
  const m01Body = opts.m01BodyExpr ?? "x + 1";
  const m05Body = opts.m05BodyExpr ?? "M02.step(x: x) + M03.step(x: x)";
  const m04SpecDelta = opts.m04SpecDelta ?? 2;
  const m04StructMin = opts.m04StructMin ?? 0;
  const m04EnsClause = opts.m04EnsWeak
    ? "ensures match outcome { Ok(r) => r >= x, Fail(_) => false }"
    : "ensures match outcome { Ok(r) => r == bonus(x: x), Fail(_) => false }";
  const m04Body = opts.m04Assume
    ? `{\n  let _ = assume("tcb-m04") true\n  x + ${m04SpecDelta}\n}`
    : `x + ${m04SpecDelta}`;
  const m06OpaqueMin = opts.m06OpaqueMin ?? 0;

  return {
    "src/P/M01.tt": `module P.M01
level L3
realm shared

pub fn base(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }
= ${m01Body}
`,
    "src/P/M02.tt": `module P.M02
level L3
realm shared
import P.M01

pub fn step(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == x + 2, Fail(_) => false }
= M01.base(x: x) + 1
`,
    "src/P/M03.tt": `module P.M03
level L3
realm shared
import P.M01

pub fn step(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == x + 3, Fail(_) => false }
= M01.base(x: x) + 2
`,
    "src/P/M04.tt": `module P.M04
level L3
realm shared

pub struct Boxed {
  v: Int,
} invariant self.v >= ${m04StructMin}

pub spec fn bonus(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= x + ${m04SpecDelta}

pub fn calc(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ${m04EnsClause}
= ${m04Body}
`,
    "src/P/M05.tt": `module P.M05
level L3
realm shared
import P.M02
import P.M03

pub fn combine(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == (x + 2) + (x + 3), Fail(_) => false }
= ${m05Body}
`,
    "src/P/M06.tt": `module P.M06
level L3
realm shared

pub opaque type Token = Int invariant self >= ${m06OpaqueMin}

pub fn make_tok(x: Int) -> Token
  requires x >= ${m06OpaqueMin}
  requires x < 100
  ensures match outcome { Ok(_) => true, Fail(_) => false }
= x

pub fn read_tok(t: Token) -> Int
  ensures match outcome { Ok(r) => r >= ${m06OpaqueMin}, Fail(_) => false }
= t
`,
    "src/P/M07.tt": `module P.M07
level L3
realm shared
import P.M04

pub fn use_calc(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == x + 2, Fail(_) => false }
= M04.calc(x: x)

pub fn make_box(x: Int) -> M04.Boxed
  requires x >= 1
  requires x < 100
  ensures match outcome { Ok(b) => b.v == x, Fail(_) => false }
= M04.Boxed { v: x }
`,
    "src/P/M08.tt": `module P.M08
level L3
realm shared
import P.M05

pub fn shift(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == 2 * x + 6, Fail(_) => false }
= M05.combine(x: x) + 1
`,
    "src/P/M09.tt": `module P.M09
level L3
realm shared
import P.M06

pub fn use_tok(x: Int) -> Int
  requires x >= 5
  requires x < 100
  ensures match outcome { Ok(r) => r >= 0, Fail(_) => false }
= M06.read_tok(t: M06.make_tok(x: x))
`,
    "src/P/M10.tt": `module P.M10
level L3
realm shared
import P.M07

pub fn top_b(x: Int) -> Int
  requires x >= 1
  requires x < 100
  ensures match outcome { Ok(r) => r == x + 3, Fail(_) => false }
= M07.use_calc(x: x) + 1
`,
    "src/P/M11.tt": `module P.M11
level L3
realm shared
import P.M08

pub fn top_a(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == 2 * x + 7, Fail(_) => false }
= M08.shift(x: x) + 1
`,
    "src/P/M12.tt": `module P.M12
level L3
realm shared
import P.M09

pub fn top_c(x: Int) -> Int
  requires x >= 5
  requires x < 100
  ensures match outcome { Ok(r) => r >= 0, Fail(_) => false }
= M09.use_tok(x: x)
`,
  };
}

function main(): void {
  const binPath = parseBinArg(process.argv.slice(2));
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun" : "node";
  const work = mkdtempSync(join(tmpdir(), "taut-p6a-fp7-"));
  let checks = 0;
  const check = (cond: unknown, msg: string): void => {
    assert(cond, msg);
    checks++;
  };

  try {
    // -------------------------------------------------------------------------
    // 1. 12-module L3 project: Cold (12 misses) -> Warm (12 hits, bit-identical JSON)
    // -------------------------------------------------------------------------
    const proj = writeProj(join(work, "proj12"), makeTwelveModuleProject());
    const cacheDir = join(work, "cache12");

    const rCold = runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", proj]);
    check(rCold.status === 0, `1/cold exit=${rCold.status}: ${rCold.stdout}\n${rCold.stderr}`);
    const jCold = parseJson<ProjectVerifyJson>(rCold, "1/cold");
    check(jCold.allProved === true, "1/cold allProved");
    check(jCold.modules.length === 12, `1/cold expected 12 modules, got ${jCold.modules.length}`);
    check(jCold.cache_hits === 0 && jCold.cache_misses === 12, `1/cold expected 0/12, got ${jCold.cache_hits}/${jCold.cache_misses}`);

    const rWarm = runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", proj]);
    check(rWarm.status === 0, `1/warm exit=${rWarm.status}: ${rWarm.stdout}\n${rWarm.stderr}`);
    const jWarm = parseJson<ProjectVerifyJson>(rWarm, "1/warm");
    check(jWarm.allProved === true, "1/warm allProved");
    check(jWarm.cache_hits === 12 && jWarm.cache_misses === 0, `1/warm expected 12/0, got ${jWarm.cache_hits}/${jWarm.cache_misses}`);
    assertReportBitIdentical(jWarm, jCold, "1/warm vs cold");
    // Confirm non-stubbed VCs & determinacy survived warm hit!
    const m05WarmFn = findFn(jWarm, "P.M05", "combine")!;
    check(m05WarmFn.vcs.length > 0, `1/warm M05.combine must preserve real VCs (not stubbed 0 VCs)`);
    check(m05WarmFn.determinacy.status === "Complete", `1/warm M05.combine must preserve Complete determinacy`);

    // -------------------------------------------------------------------------
    // 2. Body-only edit of 1 mid module (M05) and 1 leaf module (M01) -> 11 hits, 1 miss!
    // -------------------------------------------------------------------------
    writeProj(proj, makeTwelveModuleProject({ m05BodyExpr: "(M02.step(x: x) + M03.step(x: x)) + 0" }));
    const rMidEdit = runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", proj]);
    check(rMidEdit.status === 0, `2a/mid-body exit=${rMidEdit.status}: ${rMidEdit.stdout}`);
    const jMidEdit = parseJson<ProjectVerifyJson>(rMidEdit, "2a/mid-body");
    check(jMidEdit.allProved === true, "2a/mid-body allProved");
    check(
      jMidEdit.cache_hits === 11 && jMidEdit.cache_misses === 1,
      `2a/mid-body expected 11 hits / 1 miss, got ${jMidEdit.cache_hits}/${jMidEdit.cache_misses}`,
    );
    // Compare against fresh --no-cache verification of same files
    const jMidClean = parseJson<ProjectVerifyJson>(
      runBin(binPath, ["verify", "--no-cache", "--json", proj]),
      "2a/mid-clean",
    );
    assertReportBitIdentical(jMidEdit, jMidClean, "2a/mid-body vs clean");

    // Leaf module M01 body-only edit (keeping M05 at its updated body)
    writeProj(
      proj,
      makeTwelveModuleProject({
        m01BodyExpr: "(x + 1) + 0",
        m05BodyExpr: "(M02.step(x: x) + M03.step(x: x)) + 0",
      }),
    );
    const rLeafEdit = runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", proj]);
    check(rLeafEdit.status === 0, `2b/leaf-body exit=${rLeafEdit.status}: ${rLeafEdit.stdout}`);
    const jLeafEdit = parseJson<ProjectVerifyJson>(rLeafEdit, "2b/leaf-body");
    check(
      jLeafEdit.allProved && jLeafEdit.cache_hits === 11 && jLeafEdit.cache_misses === 1,
      `2b/leaf-body expected 11 hits / 1 miss, got ${jLeafEdit.cache_hits}/${jLeafEdit.cache_misses}`,
    );

    // Restore baseline & warm up
    writeProj(proj, makeTwelveModuleProject());
    const rReset = runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", proj]);
    check(rReset.status === 0, "2c/reset failed");

    // -------------------------------------------------------------------------
    // 3a. Edit public `ensures` in M04 -> ONLY M04, M07, M10 re-proved (9 hits, 3 misses)
    // -------------------------------------------------------------------------
    writeProj(proj, makeTwelveModuleProject({ m04EnsWeak: true }));
    const rEns = runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", proj]);
    const jEns = parseJson<ProjectVerifyJson>(rEns, "3a/ensures");
    check(
      jEns.cache_hits === 9 && jEns.cache_misses === 3,
      `3a/ensures expected 9 hits / 3 misses (M04, M07, M10), got ${jEns.cache_hits}/${jEns.cache_misses}`,
    );

    // Restore baseline & warm up
    writeProj(proj, makeTwelveModuleProject());
    check(runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", proj]).status === 0, "3a/restore");
    const jWarmAgain = parseJson<ProjectVerifyJson>(
      runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", proj]),
      "3a/warm-again",
    );
    check(jWarmAgain.cache_hits === 12 && jWarmAgain.cache_misses === 0, "3a/restore warm 12/0");

    // -------------------------------------------------------------------------
    // 3b. Edit `spec fn` body in M04 (breaking M07 WITHOUT touching M07!) -> 9 hits, 3 misses, M07 Refuted!
    // -------------------------------------------------------------------------
    writeProj(proj, makeTwelveModuleProject({ m04SpecDelta: 3 }));
    const rSpec = runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", proj]);
    check(rSpec.status !== 0, "3b/spec-fn edit breaking M07 must exit non-zero");
    const jSpec = parseJson<ProjectVerifyJson>(rSpec, "3b/spec-fn");
    check(
      !jSpec.allProved && jSpec.cache_hits === 9 && jSpec.cache_misses === 3,
      `3b/spec-fn expected 9 hits / 3 misses, got ${jSpec.cache_hits}/${jSpec.cache_misses}`,
    );
    check(
      findFn(jSpec, "P.M04", "calc")?.status === "Proved",
      `3b/spec-fn M04.calc should stay Proved, got ${findFn(jSpec, "P.M04", "calc")?.status}`,
    );
    check(
      findFn(jSpec, "P.M07", "use_calc")?.status === "Refuted",
      `3b/spec-fn M07.use_calc must be invalidated & Refuted, got ${findFn(jSpec, "P.M07", "use_calc")?.status}`,
    );

    // Restore baseline & warm up
    writeProj(proj, makeTwelveModuleProject());
    check(runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", proj]).status === 0, "3b/restore");

    // -------------------------------------------------------------------------
    // 3c. Edit `struct invariant` in M04 (tightening self.v >= 10, breaking M07 WITHOUT touching M07!)
    // -------------------------------------------------------------------------
    writeProj(proj, makeTwelveModuleProject({ m04StructMin: 10 }));
    const rInv = runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", proj]);
    check(rInv.status !== 0, "3c/struct-inv tightening breaking M07 must exit non-zero");
    const jInv = parseJson<ProjectVerifyJson>(rInv, "3c/struct-inv");
    check(
      !jInv.allProved && jInv.cache_hits === 9 && jInv.cache_misses === 3,
      `3c/struct-inv expected 9 hits / 3 misses, got ${jInv.cache_hits}/${jInv.cache_misses}`,
    );
    check(
      findFn(jInv, "P.M07", "make_box")?.status === "Refuted",
      `3c/struct-inv M07.make_box must be invalidated & Refuted, got ${findFn(jInv, "P.M07", "make_box")?.status}`,
    );

    // Restore baseline & warm up
    writeProj(proj, makeTwelveModuleProject());
    check(runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", proj]).status === 0, "3c/restore");

    // -------------------------------------------------------------------------
    // 3d. Edit `opaque` invariant in M06 -> ONLY M06, M09, M12 re-proved (9 hits, 3 misses)
    // -------------------------------------------------------------------------
    writeProj(proj, makeTwelveModuleProject({ m06OpaqueMin: 2 }));
    const rOpq = runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", proj]);
    check(rOpq.status === 0, `3d/opaque-inv exit=${rOpq.status}: ${rOpq.stdout}`);
    const jOpq = parseJson<ProjectVerifyJson>(rOpq, "3d/opaque-inv");
    check(
      jOpq.allProved && jOpq.cache_hits === 9 && jOpq.cache_misses === 3,
      `3d/opaque-inv expected 9 hits / 3 misses (M06, M09, M12), got ${jOpq.cache_hits}/${jOpq.cache_misses}`,
    );

    // Restore baseline & warm up
    writeProj(proj, makeTwelveModuleProject());
    check(runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", proj]).status === 0, "3d/restore");

    // -------------------------------------------------------------------------
    // 4. Proved -> ProvedModulo upstream degradation + warm hit preservation (NEVER laundered!)
    // -------------------------------------------------------------------------
    writeProj(proj, makeTwelveModuleProject({ m04Assume: true }));
    const rMod1 = runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", proj]);
    check(rMod1.status !== 0, "4a/proved-modulo cold transition must exit non-zero");
    const jMod1 = parseJson<ProjectVerifyJson>(rMod1, "4a/proved-modulo-1");
    check(!jMod1.allProved, "4a/allProved must be false");
    check(
      jMod1.cache_hits === 9 && jMod1.cache_misses === 3,
      `4a/proved-modulo expected 9 hits / 3 misses (M04->M07->M10), got ${jMod1.cache_hits}/${jMod1.cache_misses}`,
    );
    check(findFn(jMod1, "P.M04", "calc")?.status === "ProvedModulo", "4a M04.calc must be ProvedModulo");
    check(findFn(jMod1, "P.M07", "use_calc")?.status === "ProvedModulo", "4a M07.use_calc must be ProvedModulo");
    check(findFn(jMod1, "P.M10", "top_b")?.status === "ProvedModulo", "4a M10.top_b must be ProvedModulo");

    // Second run: warm hit MUST preserve ProvedModulo identically (NEVER launder to Proved!)
    const rMod2 = runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", proj]);
    check(rMod2.status !== 0, "4b/proved-modulo warm hit must STILL exit non-zero");
    const jMod2 = parseJson<ProjectVerifyJson>(rMod2, "4b/proved-modulo-warm");
    check(!jMod2.allProved, "4b/warm allProved must STILL be false");
    check(
      jMod2.cache_hits === 12 && jMod2.cache_misses === 0,
      `4b/proved-modulo warm expected 12 hits / 0 misses, got ${jMod2.cache_hits}/${jMod2.cache_misses}`,
    );
    assertReportBitIdentical(jMod2, jMod1, "4b/proved-modulo warm vs cold");
    check(findFn(jMod2, "P.M04", "calc")?.status === "ProvedModulo", "4b M04.calc must remain ProvedModulo");
    check(findFn(jMod2, "P.M07", "use_calc")?.status === "ProvedModulo", "4b M07.use_calc must remain ProvedModulo");
    check(
      (findFn(jMod2, "P.M07", "use_calc")?.assumedDeps.length ?? 0) > 0,
      "4b M07.use_calc must preserve assumedDeps across warm hit",
    );

    // Restore clean baseline & warm up
    writeProj(proj, makeTwelveModuleProject());
    check(runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", proj]).status === 0, "4c/restore");

    // -------------------------------------------------------------------------
    // 5. `--ci` ALWAYS bypasses local FP#7 cache (0 hits, 12 misses, 0 octagon)
    // -------------------------------------------------------------------------
    const rCi = runBin(binPath, ["verify", "--ci", "--cache-dir", cacheDir, "--json", proj]);
    check(rCi.status === 0, `5/ci exit=${rCi.status}: ${rCi.stdout}`);
    const jCi = parseJson<ProjectVerifyJson>(rCi, "5/ci");
    check(
      jCi.allProved && jCi.cache_hits === 0 && jCi.cache_misses === 12,
      `5/ci expected 0 hits / 12 misses, got ${jCi.cache_hits}/${jCi.cache_misses}`,
    );
    for (const m of jCi.modules) {
      for (const f of m.functions) {
        for (const vc of f.vcs) {
          check(vc.dischargedBy !== "octagon", `5/ci VC ${m.module}.${f.fnName}.${vc.id} must not use octagon`);
        }
      }
    }

    // -------------------------------------------------------------------------
    // 6. `std_sha256` namespace partitioning (`<cacheDir>/fp7/<std_sha256>/`)
    // -------------------------------------------------------------------------
    const stdA = "a".repeat(64);
    const stdB = "b".repeat(64);
    const stdCache = join(work, "cache_std");

    const jStdA1 = parseJson<ProjectVerifyJson>(
      runBin(binPath, ["verify", "--cache-dir", stdCache, "--std-sha256", stdA, "--json", proj]),
      "6/stdA-cold",
    );
    check(jStdA1.allProved && jStdA1.cache_hits === 0 && jStdA1.cache_misses === 12, "6/stdA cold 0/12");
    check(existsSync(join(stdCache, "fp7", stdA)), "6/stdA partition dir must exist");

    const jStdA2 = parseJson<ProjectVerifyJson>(
      runBin(binPath, ["verify", "--cache-dir", stdCache, "--std-sha256", stdA, "--json", proj]),
      "6/stdA-warm",
    );
    check(jStdA2.allProved && jStdA2.cache_hits === 12 && jStdA2.cache_misses === 0, "6/stdA warm 12/0");

    // Different std_sha256 on SAME cacheDir MUST miss cleanly & create isolated namespace
    const jStdB1 = parseJson<ProjectVerifyJson>(
      runBin(binPath, ["verify", "--cache-dir", stdCache, "--std-sha256", stdB, "--json", proj]),
      "6/stdB-cold",
    );
    check(jStdB1.allProved && jStdB1.cache_hits === 0 && jStdB1.cache_misses === 12, "6/stdB cold 0/12");
    check(existsSync(join(stdCache, "fp7", stdB)), "6/stdB partition dir must exist");

    // Switching back to stdA STILL hits 12/0!
    const jStdA3 = parseJson<ProjectVerifyJson>(
      runBin(binPath, ["verify", "--cache-dir", stdCache, "--std-sha256", stdA, "--json", proj]),
      "6/stdA-still-warm",
    );
    check(jStdA3.allProved && jStdA3.cache_hits === 12 && jStdA3.cache_misses === 0, "6/stdA still warm 12/0");

    // -------------------------------------------------------------------------
    // 7. Corrupt `.tmi` recovery inside FP#7 partition -> 11 hits, 1 miss, zero crash!
    // -------------------------------------------------------------------------
    const partDir = join(stdCache, "fp7", stdA);
    const tmis = readdirSync(partDir).filter((f) => f.endsWith(".tmi")).sort();
    check(tmis.length === 12, `7/corrupt expected 12 .tmi files in ${partDir}, got ${tmis.length}`);
    const victim = join(partDir, tmis[0]!);
    const vBuf = Buffer.from(readFileSync(victim));
    vBuf[vBuf.length - 1] = vBuf[vBuf.length - 1]! ^ 0xff;
    writeFileSync(victim, vBuf);

    const jRec = parseJson<ProjectVerifyJson>(
      runBin(binPath, ["verify", "--cache-dir", stdCache, "--std-sha256", stdA, "--json", proj]),
      "7/corrupt-recover",
    );
    check(
      jRec.allProved && jRec.cache_hits === 11 && jRec.cache_misses === 1,
      `7/corrupt expected clean recovery 11 hits / 1 miss, got ${jRec.cache_hits}/${jRec.cache_misses}`,
    );

    // 8. Adversarial soundness regressions (warm verify MUST ALWAYS match cold --ci!):
    //    8a. Cross-module contracted `pub fn` with weak `ensures r >= x`: caller claiming `r == x + 10`
    //        MUST be Refuted on cold, warm, AND `--ci` (modular summary, NEVER peeking into body!).
    //        Meanwhile a caller relying ONLY on `r >= x` stays Proved and warm-hits across body edit `x + 10 -> x + 5`!
    {
      const advA = writeProj(join(work, "adv_weak_contract"), {
        "src/Adv/A.tt": `module Adv.A
level L3
realm shared
pub fn f(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r >= x, Fail(_) => false }
= x + 10
`,
        "src/Adv/B.tt": `module Adv.B
level L3
realm shared
import Adv.A
pub fn g_strong_claim(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == x + 10, Fail(_) => false }
= A.f(x: x)
pub fn g_modular(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r >= x, Fail(_) => false }
= A.f(x: x)
`,
      });
      const advCache = join(work, "adv_weak_cache");
      const rColdW = runBin(binPath, ["verify", "--cache-dir", advCache, "--json", advA]);
      const jColdW = parseJson<ProjectVerifyJson>(rColdW, "8a/cold");
      check(rColdW.status !== 0 && !jColdW.allProved, "8a/cold weak callee cannot prove r == x + 10");
      check(findFn(jColdW, "Adv.B", "g_strong_claim")?.status === "Refuted", "8a/cold g_strong_claim must be Refuted");
      check(findFn(jColdW, "Adv.B", "g_modular")?.status === "Proved", "8a/cold g_modular must be Proved");

      // Now test sound modular caller alone: cold -> edit body x+10 -> x+5 -> warm hits B (1 hit, 1 miss) and matches --ci!
      const advMod = writeProj(join(work, "adv_mod_ok"), {
        "src/Adv/A.tt": `module Adv.A
level L3
realm shared
pub fn f(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r >= x, Fail(_) => false }
= x + 10
`,
        "src/Adv/B.tt": `module Adv.B
level L3
realm shared
import Adv.A
pub fn g_modular(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r >= x, Fail(_) => false }
= A.f(x: x)
`,
      });
      const modCache = join(work, "adv_mod_cache");
      const m1 = parseJson<ProjectVerifyJson>(runBin(binPath, ["verify", "--cache-dir", modCache, "--json", advMod]), "8a/mod-cold");
      check(m1.allProved && m1.cache_hits === 0 && m1.cache_misses === 2, "8a/mod cold 0/2");
      writeProj(advMod, {
        "src/Adv/A.tt": `module Adv.A
level L3
realm shared
pub fn f(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r >= x, Fail(_) => false }
= x + 5
`,
      });
      const m2 = parseJson<ProjectVerifyJson>(runBin(binPath, ["verify", "--cache-dir", modCache, "--json", advMod]), "8a/mod-warm");
      const mCi = parseJson<ProjectVerifyJson>(runBin(binPath, ["verify", "--ci", "--cache-dir", modCache, "--json", advMod]), "8a/mod-ci");
      check(m2.allProved && m2.cache_hits === 1 && m2.cache_misses === 1, `8a/mod expected 1 hit / 1 miss, got ${m2.cache_hits}/${m2.cache_misses}`);
      check(mCi.allProved === m2.allProved, "8a/mod warm must match --ci");
    }

    //    8b. Private helper transitively called by `pub spec fn` OR uncontracted `pub fn`:
    //        editing private helper body MUST invalidate downstream caller so warm == --ci (`Refuted`)!
    {
      const advPriv = writeProj(join(work, "adv_priv_spec"), {
        "src/Priv/A.tt": `module Priv.A
level L3
realm shared
fn priv_inner(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= x + 2
fn priv_bonus(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= priv_inner(x: x)
pub spec fn bonus(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= priv_bonus(x: x)
pub fn pub_step(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= priv_inner(x: x)
`,
        "src/Priv/B.tt": `module Priv.B
level L3
realm shared
import Priv.A
pub fn check_bonus(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == A.bonus(x: x), Fail(_) => false }
= x + 2
pub fn check_step(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == x + 2, Fail(_) => false }
= A.pub_step(x: x)
`,
      });
      const privCache = join(work, "adv_priv_cache");
      const p1 = parseJson<ProjectVerifyJson>(runBin(binPath, ["verify", "--cache-dir", privCache, "--json", advPriv]), "8b/cold");
      check(p1.allProved && p1.cache_hits === 0 && p1.cache_misses === 2, "8b/cold must prove 0/2");
      // Edit `priv_inner` body `x + 2 -> x + 5` (2 hops behind `pub spec fn bonus` & 1 hop behind uncontracted `pub_step`)!
      writeProj(advPriv, {
        "src/Priv/A.tt": `module Priv.A
level L3
realm shared
fn priv_inner(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= x + 5
fn priv_bonus(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= priv_inner(x: x)
pub spec fn bonus(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= priv_bonus(x: x)
pub fn pub_step(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= priv_inner(x: x)
`,
      });
      const rP2 = runBin(binPath, ["verify", "--cache-dir", privCache, "--json", advPriv]);
      const jP2 = parseJson<ProjectVerifyJson>(rP2, "8b/warm-after-priv-edit");
      const rPCi = runBin(binPath, ["verify", "--ci", "--cache-dir", privCache, "--json", advPriv]);
      const jPCi = parseJson<ProjectVerifyJson>(rPCi, "8b/ci-after-priv-edit");
      check(rP2.status !== 0 && !jP2.allProved, `8b/warm must NOT stale-hit after transitive private helper edit: ${rP2.stdout}`);
      check(jP2.cache_hits === 0 && jP2.cache_misses === 2, `8b/warm expected 0 hits / 2 misses, got ${jP2.cache_hits}/${jP2.cache_misses}`);
      check(findFn(jP2, "Priv.B", "check_bonus")?.status === "Refuted", "8b/warm check_bonus must be Refuted");
      check(findFn(jP2, "Priv.B", "check_step")?.status === "Refuted", "8b/warm check_step must be Refuted");
      check(rPCi.status !== 0 && !jPCi.allProved, "8b/ci must also be Refuted");
    }

    // -------------------------------------------------------------------------
    // 9. C1 regression: 80-term deep contract/body edit (`K=1 -> K=2`) MUST NOT
    //    produce a stale `Proved` cache hit (no depth-64 hash truncation!).
    // -------------------------------------------------------------------------
    {
      const deepZeros = " + 0".repeat(78);
      const makeDeepD = (k: number): string => `module Deep.D
level L3
realm shared
pub fn d(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == x + ${k}${deepZeros}, Fail(_) => false }
= x + ${k}${deepZeros}
`;
      const deepE = `module Deep.E
level L3
realm shared
import Deep.D
pub fn e(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }
= D.d(x: x)
`;
      const deepProj = writeProj(join(work, "c1_deep80"), {
        "src/Deep/D.tt": makeDeepD(1),
        "src/Deep/E.tt": deepE,
      });
      const deepCache = join(work, "c1_deep80_cache");

      const rD1 = runBin(binPath, ["verify", "--cache-dir", deepCache, "--json", deepProj]);
      check(rD1.status === 0, `9/c1 cold K=1 must succeed: ${rD1.stdout}\n${rD1.stderr}`);
      const jD1 = parseJson<ProjectVerifyJson>(rD1, "9/c1-cold");
      check(jD1.allProved && jD1.cache_hits === 0 && jD1.cache_misses === 2, `9/c1 cold expected 0/2`);
      check(findFn(jD1, "Deep.D", "d")?.status === "Proved", "9/c1 cold D.d Proved");
      check(findFn(jD1, "Deep.E", "e")?.status === "Proved", "9/c1 cold E.e Proved");

      // Edit K=1 -> K=2 in BOTH D.d's contract and body (E untouched!)
      writeProj(deepProj, { "src/Deep/D.tt": makeDeepD(2) });
      const rD2 = runBin(binPath, ["verify", "--cache-dir", deepCache, "--json", deepProj]);
      check(rD2.status === 1, `9/c1 warm K=2 MUST exit 1 (Refuted), got ${rD2.status}: ${rD2.stdout}`);
      const jD2 = parseJson<ProjectVerifyJson>(rD2, "9/c1-warm-k2");
      check(!jD2.allProved, "9/c1 warm K=2 allProved must be false");
      check(jD2.cache_hits === 0 && jD2.cache_misses === 2, `9/c1 warm K=2 expected 0/2, got ${jD2.cache_hits}/${jD2.cache_misses}`);
      check(findFn(jD2, "Deep.D", "d")?.status === "Proved", "9/c1 warm K=2 D.d Proved");
      check(findFn(jD2, "Deep.E", "e")?.status === "Refuted", `9/c1 warm K=2 E.e MUST be Refuted (not stale Proved!), got ${findFn(jD2, "Deep.E", "e")?.status}`);

      const rDCi = runBin(binPath, ["verify", "--ci", "--cache-dir", deepCache, "--json", deepProj]);
      const jDCi = parseJson<ProjectVerifyJson>(rDCi, "9/c1-ci-k2");
      check(rDCi.status === 1 && findFn(jDCi, "Deep.E", "e")?.status === "Refuted", "9/c1 --ci E.e Refuted");
    }

    // -------------------------------------------------------------------------
    // 10. H1 regression: `Z <- A (assume "tcb-x") <- B (new)` warm verify MUST
    //     report `B.g` as `ProvedModulo` with `tcb-x` on the VERY FIRST warm run!
    // -------------------------------------------------------------------------
    {
      const makeZ = (body: string): string => `module H1.Z
level L3
realm shared
pub fn z(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }
= ${body}
`;
      const modA = `module H1.A
level L3
realm shared
import H1.Z
pub fn f(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }
= {
  let _ = assume("tcb-x") true
  Z.z(x: x)
}
`;
      const modB = `module H1.B
level L3
realm shared
import H1.A
pub fn g(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }
= A.f(x: x)
`;
      const h1Proj = writeProj(join(work, "h1_launder"), {
        "src/H1/Z.tt": makeZ("x + 1"),
        "src/H1/A.tt": modA,
      });
      const h1Cache = join(work, "h1_launder_cache");

      // Cold run: caches Z (Proved) and A (ProvedModulo, assumedDeps=["tcb-x"])
      const rH1Cold = runBin(binPath, ["verify", "--cache-dir", h1Cache, "--json", h1Proj]);
      check(rH1Cold.status !== 0, "10/h1 cold Z+A must exit non-zero due to A's assume");
      const jH1Cold = parseJson<ProjectVerifyJson>(rH1Cold, "10/h1-cold");
      check(findFn(jH1Cold, "H1.A", "f")?.status === "ProvedModulo", "10/h1 cold A.f ProvedModulo");
      check(findFn(jH1Cold, "H1.A", "f")?.assumedDeps.includes("tcb-x"), "10/h1 cold A.f has tcb-x");

      // Warm edit: edit ONLY Z's body + add NEW uncached module B importing A!
      writeProj(h1Proj, {
        "src/H1/Z.tt": makeZ("(x + 1) + 0"),
        "src/H1/B.tt": modB,
      });
      const rH1Warm1 = runBin(binPath, ["verify", "--cache-dir", h1Cache, "--json", h1Proj]);
      check(rH1Warm1.status !== 0, "10/h1 warm1 must exit non-zero");
      const jH1Warm1 = parseJson<ProjectVerifyJson>(rH1Warm1, "10/h1-warm1");
      const bg1 = findFn(jH1Warm1, "H1.B", "g");
      check(!jH1Warm1.allProved, "10/h1 warm1 allProved must be false");
      check(
        bg1?.status === "ProvedModulo",
        `10/h1 warm1 B.g MUST be ProvedModulo on VERY FIRST warm run (not laundered Proved!), got ${JSON.stringify(bg1)}`,
      );
      check(
        bg1?.assumedDeps.includes("tcb-x"),
        `10/h1 warm1 B.g MUST carry tcb-x in assumedDeps, got ${JSON.stringify(bg1?.assumedDeps)}`,
      );
      check(
        jH1Warm1.cache_hits === 1 && jH1Warm1.cache_misses === 2,
        `10/h1 warm1 expected 1 hit (A) / 2 misses (Z, B), got ${jH1Warm1.cache_hits}/${jH1Warm1.cache_misses}`,
      );

      // Second warm run hits all 3 and stays bit-identical!
      const rH1Warm2 = runBin(binPath, ["verify", "--cache-dir", h1Cache, "--json", h1Proj]);
      const jH1Warm2 = parseJson<ProjectVerifyJson>(rH1Warm2, "10/h1-warm2");
      check(rH1Warm2.status !== 0 && jH1Warm2.cache_hits === 3 && jH1Warm2.cache_misses === 0, "10/h1 warm2 3/0");
      assertReportBitIdentical(jH1Warm2, jH1Warm1, "10/h1 warm2 vs warm1");

      const rH1Ci = runBin(binPath, ["verify", "--ci", "--cache-dir", h1Cache, "--json", h1Proj]);
      const jH1Ci = parseJson<ProjectVerifyJson>(rH1Ci, "10/h1-ci");
      check(findFn(jH1Ci, "H1.B", "g")?.status === "ProvedModulo" && findFn(jH1Ci, "H1.B", "g")?.assumedDeps.includes("tcb-x"), "10/h1 --ci parity");
    }

    // -------------------------------------------------------------------------
    // 11. H2 regression: warm incremental JS build invalidates downstream when
    //     a `pub cap` op's `uses` changes OR a `pub layer` becomes scoped!
    // -------------------------------------------------------------------------
    {
      const makeCapMod = (opUses: string, layerHdr: string): string => `module H2.CapMod
level L1
realm server

pub cap T in realm server

pub cap C in realm server {
  pub fn d() -> Int${opUses}
}

${layerHdr} provides { C } = provide {
  C: {
    d: fn() => 42,
  },
}
`;
      const useMod = `module H2.UseMod
level L1
realm server
import H2.CapMod

pub fn call_d() -> Int uses { CapMod.C } = CapMod.C.d()

pub export fn run_it() -> Int = with_layer(CapMod.L, fn() => call_d())
`;
      const h2Proj = writeProj(join(work, "h2_cap_layer"), {
        "src/H2/CapMod.tt": makeCapMod("", "pub layer L"),
        "src/H2/UseMod.tt": useMod,
      });
      const h2Out = join(work, "h2_out");
      const h2Cache = join(work, "h2_cache");

      const bCold = runBin(binPath, ["build", "--js", "--cache-dir", h2Cache, "--out", h2Out, h2Proj]);
      check(bCold.status === 0, `11/h2 cold build failed: ${bCold.stdout}\n${bCold.stderr}`);

      // Edit 1: add `uses { T }` to `C.d` without editing UseMod -> warm build MUST fail (re-check UseMod)!
      writeProj(h2Proj, {
        "src/H2/CapMod.tt": makeCapMod(" uses { T }", "pub layer L"),
      });
      const bCapEdit = runBin(binPath, ["build", "--js", "--cache-dir", h2Cache, "--out", h2Out, h2Proj]);
      check(
        bCapEdit.status !== 0,
        `11/h2 warm build after Cap op uses edit MUST invalidate UseMod and fail, got rc=0: ${bCapEdit.stdout}`,
      );

      // Restore valid baseline and warm cache
      writeProj(h2Proj, {
        "src/H2/CapMod.tt": makeCapMod("", "pub layer L"),
      });
      const bRestore = runBin(binPath, ["build", "--js", "--cache-dir", h2Cache, "--out", h2Out, h2Proj]);
      check(bRestore.status === 0, `11/h2 restore build failed: ${bRestore.stdout}\n${bRestore.stderr}`);

      // Edit 2: make `pub layer L` scoped `(scope: Scope(r))` without editing UseMod -> warm build MUST fail!
      writeProj(h2Proj, {
        "src/H2/CapMod.tt": makeCapMod("", "pub layer L(scope: Scope(r))"),
      });
      const bLayerEdit = runBin(binPath, ["build", "--js", "--cache-dir", h2Cache, "--out", h2Out, h2Proj]);
      check(
        bLayerEdit.status !== 0,
        `11/h2 warm build after Layer scoped-ness edit MUST invalidate UseMod and fail, got rc=0: ${bLayerEdit.stdout}`,
      );
    }

    // -------------------------------------------------------------------------
    // 12. M1 regression: `tautc lock --allow-unpinned-std` MUST be rejected
    //     with `StdlibIntegrityError` (exit 1), matching `tautc audit` and `--ci`!
    // -------------------------------------------------------------------------
    {
      const rLock = runBin(binPath, ["lock", "--allow-unpinned-std", "--json", proj]);
      const lockAll = `${rLock.stdout}\n${rLock.stderr}`;
      check(
        rLock.status === 1 && lockAll.includes("StdlibIntegrityError"),
        `12/m1 tautc lock --allow-unpinned-std must fail with StdlibIntegrityError (rc=1), got rc=${rLock.status}: ${lockAll}`,
      );
    }

    const zombies = countZombieZ3();
    check(zombies === 0, `Detected ${zombies} lingering zombie z3 process(es)`);

    console.log(
      JSON.stringify(
        {
          status: "PASS",
          runtime: engine,
          checks,
          coldMs: Math.round(rCold.wallMs),
          warmMs: Math.round(rWarm.wallMs),
          midBodyEditMs: Math.round(rMidEdit.wallMs),
          zombieZ3: zombies,
        },
        null,
        2,
      ),
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main();
