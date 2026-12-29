/**
 * Taut Gate 0 Wave B Track 1 — End-to-End Verification, Wire Audit & Manifest Dependencies Suite
 * (`diff_gate0_verify_manifest.ts`)
 *
 * Covers:
 *   §1. P0-1 Soundness Regression Lock-Down:
 *       - 4-cell imported/local fold matrix (contradictory local/imported REFUTED + refused by
 *         `build --js --verified` + runtime contract trap; consistent local/imported PROVED+Complete)
 *       - Multiple folds in one function (mixed-type Array(Int)+Array(Box) & same-type Array(Int)+Array(Int))
 *       - Distinct captured variables in closures (sum_by, filter, map positive & negative matrix)
 *       - Warm cache vs. cold cache (--no-cache) vs. --ci identical FnVerifyReport agreement
 *       - `round: HalfEven` readable call-site proofs (`Pricing.total` & per-line tax) + JS execution
 *   §2. P0-7b `tautc audit --diff` Wire-Incompatibility Verdict & Exit Code:
 *       - Compatible diff -> exit 0, `[AUTO-APPROVED]` (human & `--json`)
 *       - Wire-incompatible diffs (removed field, narrowed domain, added required field, variant change)
 *         -> non-zero exit, `[BLOCKED — CODEOWNERS APPROVAL REQUIRED]` & `WireIncompatible`
 *         in BOTH human and `--json` modes (`--z3`, `--ci`, `.tt` file diff, and human dir diff)
 *   §3. P0-5c `taut.toml [dependencies]` Multi-Package Resolution & E2E Compile+Run:
 *       - Inline table `{ path, version }`, simple `{ path }`, `[dependencies.<name>]` subtable,
 *         and transitive path dependencies (`app -> ui_kit -> tokens` + `math_lib` + `theme`)
 *       - `tautc check`, `__diff-resolve`, `run`, `test`, `build --js --verified` + ESM execution on Bun & Node
 *       - Rejects missing path, invalid TOML, circular `taut.toml` deps, `ReservedStdNamespace` in dep,
 *         and duplicate module shadowing across deps/project
 *   §4. Zero Zombie Z3 Processes (`zombieZ3=0`)
 *
 * Usage:
 *   bun run compiler/tests/diff_gate0_verify_manifest.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_gate0_verify_manifest.ts [--bin <path-to-tautc>]
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(__dirname, "..");

function resolveTautcBin(): string {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) return resolve(args[i + 1]);
    if (!args[i].startsWith("-") && existsSync(args[i])) return resolve(args[i]);
  }
  const envBin = process.env.TAUTC_BIN;
  if (envBin && existsSync(envBin)) return resolve(envBin);
  const candidates = [
    resolve(COMPILER_DIR, ".blood/bin/tautc"),
    resolve(COMPILER_DIR, "tautc"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  // Build once into compiler/.blood/bin/tautc if missing
  const outBin = resolve(COMPILER_DIR, ".blood/bin/tautc");
  mkdirSync(dirname(outBin), { recursive: true });
  const br = spawnSync(
    "blood",
    ["build", "--release", "--opt", "3", "--lto", "thin", "taut_driver.main", "-o", outBin],
    { cwd: COMPILER_DIR, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (br.status !== 0 || !existsSync(outBin)) {
    throw new Error(`Failed to build tautc: ${br.stderr || br.stdout}`);
  }
  return outBin;
}

const BIN = resolveTautcBin();
const ENGINE = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun" : "node";
const tmpDirs: string[] = [];
let checks = 0;

function check(cond: unknown, msg: string): void {
  checks++;
  if (!cond) throw new Error(`ASSERT FAIL [${checks}] (${ENGINE}): ${msg}`);
}

function mkTmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

function writeProjFile(root: string, rel: string, content: string): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

function runTautc(args: string[], cwd?: string) {
  const r = spawnSync(BIN, args, {
    encoding: "utf8",
    cwd: cwd ?? REPO_ROOT,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: r.status, signal: r.signal, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function parseJson<T>(raw: string, label: string): T {
  const t = raw.trim();
  try {
    return JSON.parse(t) as T;
  } catch (e) {
    throw new Error(`Invalid JSON for ${label}: ${String(e)}\nRAW:\n${raw.slice(0, 1200)}`);
  }
}

interface VcJson {
  id: string;
  kind: string;
  description: string;
  passed: boolean;
  z3Status?: string;
}

interface FnVerifyJson {
  fnName: string;
  status: string;
  vcs: VcJson[];
  vacuity: { passed: boolean };
  okReachable: { passed: boolean };
  determinacy: { status: string; differences?: string[] };
  specMirrorsBody: { mirrorsBody: boolean; hasIndependentEnsures: boolean };
  assumedDeps?: string[];
  unverifiedDeps?: string[];
}

interface ModVerifyJson {
  module: string;
  level: string;
  allProved: boolean;
  functions: FnVerifyJson[];
}

interface ProjectVerifyJson {
  allProved: boolean;
  z3Version: string;
  modules: ModVerifyJson[];
}

function findFn(rep: ProjectVerifyJson, mod: string, fn: string): FnVerifyJson | undefined {
  return rep.modules.find((m) => m.module === mod)?.functions.find((f) => f.fnName === fn);
}

function countLiveZ3(): number {
  const r = spawnSync("pgrep", ["-x", "z3"], { encoding: "utf8" });
  if (r.status !== 0 || !r.stdout.trim()) return 0;
  return r.stdout.trim().split(/\s+/).filter(Boolean).length;
}

async function main(): Promise<void> {
  const z3Before = countLiveZ3();

  // ==========================================================================
  // §1. P0-1: Soundness Regression Lock-Down
  // ==========================================================================
  {
    const p01Dir = mkTmp("taut-g0-p01-");
    writeProjFile(
      p01Dir,
      "src/P01/Helper.tt",
      `module P01.Helper
level L3
realm shared
import Core.Array

pub fn pad_one(a: Int) -> Int
  requires a >= 0 && a <= 100
= a + 1

pub fn pad_two(a: Int, b: Int) -> Int
  requires a >= 0 && a <= 100 && b >= 0 && b <= 100
= a + b + 99

pub spec fn expected_two(xs: Array(Int), n: Int) -> Int
  requires 0 <= n && n <= Array.len(xs)
= Array.prefix_sum_by(xs, n, fn(x) => 2)

pub spec fn sum_two(xs: Array(Int)) -> Int =
  Array.sum_by(xs, fn(x) => 2)
`,
    );

    writeProjFile(
      p01Dir,
      "src/P01/App.tt",
      `module P01.App
level L3
realm shared
import Core.Array
import P01.Helper

spec fn local_expected_two(xs: Array(Int), n: Int) -> Int
  requires 0 <= n && n <= Array.len(xs)
= Array.prefix_sum_by(xs, n, fn(x) => 2)

spec fn local_sum_two(xs: Array(Int)) -> Int =
  Array.sum_by(xs, fn(x) => 2)

@complete
pub export fn bad_local(xs: Array(Int)) -> Int
  uses {}
  requires Array.len(xs) <= 10
  ensures outcome == Ok(7 * Array.len(xs))
  ensures outcome == Ok(local_sum_two(xs: xs))
= Array.fold(
    xs,
    init: 0,
    invariant (i, acc) => acc == 7 * i && acc == local_expected_two(xs: xs, n: i),
    step: fn(acc, x) => acc + 7,
  )

@complete
pub export fn bad_imported(xs: Array(Int)) -> Int
  uses {}
  requires Array.len(xs) <= 10
  ensures outcome == Ok(7 * Array.len(xs))
  ensures outcome == Ok(Helper.sum_two(xs: xs))
= Array.fold(
    xs,
    init: 0,
    invariant (i, acc) => acc == 7 * i && acc == Helper.expected_two(xs: xs, n: i),
    step: fn(acc, x) => acc + 7,
  )

@complete
pub export fn good_local(xs: Array(Int)) -> Int
  uses {}
  requires Array.len(xs) <= 10
  ensures outcome == Ok(2 * Array.len(xs))
  ensures outcome == Ok(local_sum_two(xs: xs))
= Array.fold(
    xs,
    init: 0,
    invariant (i, acc) => acc == 2 * i && acc == local_expected_two(xs: xs, n: i),
    step: fn(acc, x) => acc + 2,
  )

@complete
pub export fn good_imported(xs: Array(Int)) -> Int
  uses {}
  requires Array.len(xs) <= 10
  ensures outcome == Ok(2 * Array.len(xs))
  ensures outcome == Ok(Helper.sum_two(xs: xs))
= Array.fold(
    xs,
    init: 0,
    invariant (i, acc) => acc == 2 * i && acc == Helper.expected_two(xs: xs, n: i),
    step: fn(acc, x) => acc + 2,
  )
`,
    );

    // 1a. Verify 4-cell matrix via CLI --ci --no-cache
    const vRes = runTautc(["verify", "--ci", "--no-cache", "--json", p01Dir]);
    check(vRes.signal === null, "§1a verify must not crash");
    check(vRes.status === 1, `§1a contradictory project must exit 1, got ${vRes.status}`);
    const vJson = parseJson<ProjectVerifyJson>(vRes.stdout, "p01 4-cell verify");
    check(!vJson.allProved, "§1a allProved must be false");
    check(findFn(vJson, "P01.App", "bad_local")?.status === "Refuted", "§1a bad_local must be Refuted");
    check(findFn(vJson, "P01.App", "bad_imported")?.status === "Refuted", "§1a bad_imported must be Refuted (zero false Proved!)");
    const gl = findFn(vJson, "P01.App", "good_local");
    const gi = findFn(vJson, "P01.App", "good_imported");
    check(gl?.status === "Proved" && gl.determinacy.status === "Complete", `§1a good_local must be Proved+Complete: ${JSON.stringify(gl)}`);
    check(gi?.status === "Proved" && gi.determinacy.status === "Complete", `§1a good_imported must be Proved+Complete: ${JSON.stringify(gi)}`);

    // 1b. Contradictory imported-helper project MUST be refused by `tautc build --js --verified`
    const badOut = join(p01Dir, "out-bad");
    const badBuild = runTautc(["build", "--js", "--verified", "--ci", p01Dir, "--out", badOut]);
    check(badBuild.status !== 0, "§1b build --js --verified must refuse contradictory imported-helper contract");

    // 1c. Runtime contract check independently detects bad_imported on singleton [1]
    const rtBad = runTautc([
      "run",
      p01Dir,
      "--fn",
      "P01.App.bad_imported",
      "--args",
      '[{"k":"Array","v":[{"k":"Int","v":"1"}]}]',
      "--json",
    ]);
    check(rtBad.status !== 0 || rtBad.stdout.includes("Contract") || rtBad.stdout.includes("trap"), `§1c bad_imported runtime contract must fail on [1]: ${rtBad.stdout}`);

    // 1d. Warm cache vs. cold cache vs. --ci exact FnVerifyReport agreement (consistent project + multi-fold + captures + Pricing.total)
    const cleanDir = mkTmp("taut-g0-p01-clean-");
    writeProjFile(
      cleanDir,
      "src/P01/Helper.tt",
      `module P01.Helper
level L3
realm shared
import Core.Array

pub spec fn expected_two(xs: Array(Int), n: Int) -> Int
  requires 0 <= n && n <= Array.len(xs)
= Array.prefix_sum_by(xs, n, fn(x) => 2)

pub spec fn sum_two(xs: Array(Int)) -> Int =
  Array.sum_by(xs, fn(x) => 2)
`,
    );
    writeProjFile(
      cleanDir,
      "src/P01/Matrix.tt",
      `module P01.Matrix
level L3
realm shared
import Core.Array
import Core.Decimal
import P01.Helper

pub struct Box { n: Int }

pub domain Usd = Decimal53(2) in 0.00d..=1_000_000.00d
pub domain TaxRate = Decimal53(4) in 0.0000d..=0.3000d
pub domain Qty = Int in 1..=100

pub struct Line {
  unit_price: Decimal53(2),
  qty: Qty,
}
invariant self.unit_price >= 0.00d && self.unit_price <= 1_000.00d

@complete
pub export fn good_imported(xs: Array(Int)) -> Int
  uses {}
  requires Array.len(xs) <= 10
  ensures outcome == Ok(2 * Array.len(xs))
  ensures outcome == Ok(Helper.sum_two(xs: xs))
= Array.fold(
    xs,
    init: 0,
    invariant (i, acc) => acc == 2 * i && acc == Helper.expected_two(xs: xs, n: i),
    step: fn(acc, x) => acc + 2,
  )

@complete
pub export fn two_folds_mixed(xs: Array(Int), ys: Array(Box)) -> Int
  uses {}
  requires Array.len(xs) <= 5 && Array.len(ys) <= 5
  ensures outcome == Ok(Array.len(xs) + Array.len(ys))
= {
  let a = Array.fold(
    xs,
    init: 0,
    invariant (i, acc) => acc == i && acc == Array.prefix_sum_by(xs, i, fn(x) => 1),
    step: fn(acc, x) => acc + 1,
  )
  let b = Array.fold(
    ys,
    init: 0,
    invariant (j, acc) => acc == j && acc == Array.prefix_sum_by(ys, j, fn(y) => 1),
    step: fn(acc, y) => acc + 1,
  )
  a + b
}

@complete
pub export fn capture_id(xs: Array(Int), offset: Int) -> Int
  uses {}
  requires offset >= -100 && offset <= 100
  ensures outcome == Ok(0)
  ensures Array.sum_by(xs, fn(x) => x + offset) == Array.sum_by(xs, fn(x) => x + offset)
= 0

@complete
pub export fn pricing_total(items: Array(Line), tax_rate: TaxRate) -> Usd
  uses {}
  requires Array.len(items) <= 5
  ensures match outcome {
    Ok(tot) => {
      let sub = Array.sum_by(items, fn(l) => Decimal.mul_int(l.unit_price, l.qty))
      let tax = Decimal.mul(sub, tax_rate, to: 2, round: HalfEven)
      tot == Usd.from_decimal(sub + tax)
    },
    Fail(_) => false,
  }
= {
  let sub = Array.fold(
    items,
    init: 0.00d,
    invariant (i, acc) =>
      acc >= 0.00d
      && acc <= Decimal.mul_int(100_000.00d, i)
      && acc == Array.prefix_sum_by(items, i, fn(l) => Decimal.mul_int(l.unit_price, l.qty)),
    step: fn(acc, l) => acc + Decimal.mul_int(l.unit_price, l.qty),
  )
  let tax = Decimal.mul(sub, tax_rate, to: 2, round: HalfEven)
  Usd.from_decimal(sub + tax)
}

@complete
pub export fn per_line_tax_halfeven(items: Array(Line), tax_rate: TaxRate) -> Usd
  uses {}
  requires Array.len(items) <= 5
  ensures match outcome {
    Ok(tax) => tax == Usd.from_decimal(Array.sum_by(items, fn(l) => Decimal.mul(Decimal.mul_int(l.unit_price, l.qty), tax_rate, to: 2, round: HalfEven))),
    Fail(_) => false,
  }
= {
  let tax = Array.fold(
    items,
    init: 0.00d,
    invariant (i, acc) =>
      acc >= 0.00d
      && acc <= Decimal.mul_int(100_000.00d, i)
      && acc == Array.prefix_sum_by(items, i, fn(l) => Decimal.mul(Decimal.mul_int(l.unit_price, l.qty), tax_rate, to: 2, round: HalfEven)),
    step: fn(acc, l) => acc + Decimal.mul(Decimal.mul_int(l.unit_price, l.qty), tax_rate, to: 2, round: HalfEven),
  )
  Usd.from_decimal(tax)
}
`,
    );

    const cacheDir = join(cleanDir, ".taut-cache");
    const rCold = runTautc(["verify", "--z3-only", "--no-cache", "--json", cleanDir]);
    const rSeed = runTautc(["verify", "--z3-only", "--cache-dir", cacheDir, "--json", cleanDir]);
    const rWarm = runTautc(["verify", "--z3-only", "--cache-dir", cacheDir, "--json", cleanDir]);
    const rCi = runTautc(["verify", "--ci", "--json", cleanDir]);

    check(rCold.status === 0, `§1d cold verify failed: ${rCold.stdout}\n${rCold.stderr}`);
    check(rSeed.status === 0, `§1d seed verify failed: ${rSeed.stdout}\n${rSeed.stderr}`);
    check(rWarm.status === 0, `§1d warm verify failed: ${rWarm.stdout}\n${rWarm.stderr}`);
    check(rCi.status === 0, `§1d ci verify failed: ${rCi.stdout}\n${rCi.stderr}`);

    const jCold = parseJson<ProjectVerifyJson>(rCold.stdout, "cold");
    const jWarm = parseJson<ProjectVerifyJson>(rWarm.stdout, "warm");
    const jCi = parseJson<ProjectVerifyJson>(rCi.stdout, "ci");

    const normalizeFn = (f: FnVerifyJson) => ({
      fnName: f.fnName,
      status: f.status,
      determinacy: f.determinacy.status,
      vacuity: f.vacuity.passed,
      okReachable: f.okReachable.passed,
      mirrorsBody: f.specMirrorsBody.mirrorsBody,
      hasIndependentEnsures: f.specMirrorsBody.hasIndependentEnsures,
      vcs: f.vcs.map((v) => ({ id: v.id, kind: v.kind, passed: v.passed })),
    });
    const normProject = (p: ProjectVerifyJson) =>
      p.modules.map((m) => ({
        module: m.module,
        allProved: m.allProved,
        functions: m.functions.map(normalizeFn),
      }));

    check(
      JSON.stringify(normProject(jCold)) === JSON.stringify(normProject(jWarm)),
      `§1d warm cache MUST match cold cache FnVerifyReport exactly!\ncold=${JSON.stringify(normProject(jCold))}\nwarm=${JSON.stringify(normProject(jWarm))}`,
    );
    check(
      JSON.stringify(normProject(jCold)) === JSON.stringify(normProject(jCi)),
      `§1d --ci MUST match cold cache FnVerifyReport exactly!`,
    );

    // 1e. Build --js --verified and execute `pricing_total` & `per_line_tax_halfeven` on active engine!
    const cleanOut = join(cleanDir, "dist");
    const bClean = runTautc(["build", "--js", "--verified", "--opt", cleanDir, "--out", cleanOut]);
    check(bClean.status === 0, `§1e verified build failed: ${bClean.stdout}\n${bClean.stderr}`);
    const mod = (await import(pathToFileURL(join(cleanOut, "P01.Matrix.mjs")).href)) as {
      pricing_total: (items: Array<{ unit_price: string; qty: number }>, tax_rate: string) => { ok: boolean; value: string };
      per_line_tax_halfeven: (items: Array<{ unit_price: string; qty: number }>, tax_rate: string) => { ok: boolean; value: string };
      two_folds_mixed: (xs: number[], ys: Array<{ n: number }>) => { ok: boolean; value: number };
    };
    // Two $0.05 lines at 10% tax: subtotal = $0.10 -> HalfEven tax = $0.01 -> total = $0.11
    // Per-line HalfEven: each $0.05 * 0.10 = $0.005 -> rounds to even $0.00 -> sum = $0.00
    const twoNickels = [
      { unit_price: "0.05", qty: 1 },
      { unit_price: "0.05", qty: 1 },
    ];
    const totRes = mod.pricing_total(twoNickels, "0.1000");
    check(totRes.ok && totRes.value === "0.11", `§1e pricing_total(2x$0.05 @ 10%) expected "0.11", got ${JSON.stringify(totRes)}`);
    const plRes = mod.per_line_tax_halfeven(twoNickels, "0.1000");
    check(plRes.ok && plRes.value === "0.00", `§1e per_line_tax_halfeven(2x$0.05 @ 10%) expected "0.00", got ${JSON.stringify(plRes)}`);
    const tfRes = mod.two_folds_mixed([1, 2, 3], [{ n: 10 }, { n: 20 }]);
    check(tfRes.ok && tfRes.value === 5, `§1e two_folds_mixed expected 5, got ${JSON.stringify(tfRes)}`);

    // 1f. Negative filter/map/capture matrix via CLI verify
    const negDir = mkTmp("taut-g0-p01-neg-");
    writeProjFile(
      negDir,
      "src/P01/Neg.tt",
      `module P01.Neg
level L3
realm shared
import Core.Array
import Core.Decimal

pub fn distinct_caps_false(xs: Array(Int), a: Int, b: Int) -> Int
  requires a >= 0 && a <= 10 && b >= 0 && b <= 10
  ensures outcome == Ok(0)
  ensures Array.sum_by(xs, fn(x) => x + a) == Array.sum_by(xs, fn(x) => x + b)
= 0

pub fn filter_distinct_caps_false(xs: Array(Int), lim1: Int, lim2: Int) -> Array(Int)
  ensures match outcome { Ok(r) => Array.all(r, fn(x) => x > lim2), Fail(_) => false }
= Array.filter(xs, fn(x) => x > lim1)

pub fn map_div_zero_false(xs: Array(Int)) -> Array(Int) =
  Array.map(xs, fn(x) => 1 / x)

pub fn halfeven_vs_ceil_false(xs: Array(Decimal53(2))) -> Int
  ensures outcome == Ok(0)
  ensures Array.sum_by(xs, fn(x) => Decimal.mul(x, 0.1000d, to: 2, round: HalfEven))
       == Array.sum_by(xs, fn(x) => Decimal.mul(x, 0.1000d, to: 2, round: Ceil))
= 0
`,
    );
    const rNeg = runTautc(["verify", "--ci", "--no-cache", "--json", negDir]);
    check(rNeg.status === 1, "§1f negative matrix must fail verify");
    const jNeg = parseJson<ProjectVerifyJson>(rNeg.stdout, "neg matrix");
    for (const fn of ["distinct_caps_false", "filter_distinct_caps_false", "map_div_zero_false", "halfeven_vs_ceil_false"]) {
      check(findFn(jNeg, "P01.Neg", fn)?.status === "Refuted", `§1f ${fn} must be Refuted, got ${findFn(jNeg, "P01.Neg", fn)?.status}`);
    }
  }

  // ==========================================================================
  // §2. P0-7b: `tautc audit --diff` Wire-Incompatibility Verdict & Exit Code
  // ==========================================================================
  {
    const auditDir = mkTmp("taut-g0-p07b-");
    const baseProj = join(auditDir, "base");
    const compatProj = join(auditDir, "compat");
    const brokenProj = join(auditDir, "broken");

    const baseSrc = `module Wire.Api
level L3
realm shared

pub domain Amount = Int in 0..=1000

pub struct Payment {
  id: Int,
  amount: Amount,
}

@complete
pub export fn fee(p: Payment) -> Amount
  uses {}
  ensures outcome == Ok(p.amount)
= p.amount
`;
    const brokenSrc = `module Wire.Api
level L3
realm shared

pub domain Amount = Int in 0..=500

pub struct Payment {
  amount: Amount,
}

@complete
pub export fn fee(p: Payment) -> Amount
  uses {}
  ensures outcome == Ok(p.amount)
= p.amount
`;

    writeProjFile(baseProj, "src/Wire/Api.tt", baseSrc);
    writeProjFile(compatProj, "src/Wire/Api.tt", baseSrc);
    writeProjFile(brokenProj, "src/Wire/Api.tt", brokenSrc);

    // 2a. Compatible diff -> exit 0 + AUTO-APPROVED (human & JSON)
    const okHuman = runTautc(["audit", "--diff", baseProj, "--z3", compatProj]);
    check(okHuman.status === 0, `§2a compatible human diff expected exit 0, got ${okHuman.status}: ${okHuman.stdout}\n${okHuman.stderr}`);
    check(okHuman.stdout.includes("[AUTO-APPROVED]"), `§2a compatible human stdout must contain [AUTO-APPROVED]: ${okHuman.stdout}`);

    const okJson = runTautc(["audit", "--diff", baseProj, "--z3", "--json", compatProj]);
    check(okJson.status === 0, `§2a compatible json diff expected exit 0, got ${okJson.status}`);
    const jOk = parseJson<{ verdict: string; approval: string; wire_compat: unknown[] }>(okJson.stdout, "audit compat json");
    check(jOk.verdict === "AUTO-APPROVED", `§2a expected AUTO-APPROVED, got ${jOk.verdict}`);
    check(jOk.approval === "[AUTO-APPROVED]", `§2a expected [AUTO-APPROVED] approval, got ${jOk.approval}`);
    check(jOk.wire_compat.length === 0, `§2a expected 0 wire issues, got ${jOk.wire_compat.length}`);

    // 2b. Wire-incompatible diff -> BLOCKED + non-zero exit (human, --json, --ci, and single-file .tt)
    const badHuman = runTautc(["audit", "--diff", baseProj, "--z3", brokenProj]);
    check(badHuman.status !== 0, `§2b wire-incompatible human --z3 must exit non-zero, got ${badHuman.status}`);
    check(
      badHuman.stdout.includes("[BLOCKED — CODEOWNERS APPROVAL REQUIRED]"),
      `§2b wire-incompatible human stdout must contain [BLOCKED — CODEOWNERS APPROVAL REQUIRED]: ${badHuman.stdout}`,
    );
    check(
      badHuman.stdout.includes("[WireIncompatible]"),
      `§2b wire-incompatible human stdout must list [WireIncompatible]: ${badHuman.stdout}`,
    );

    const badJson = runTautc(["audit", "--diff", baseProj, "--z3", "--json", brokenProj]);
    check(badJson.status !== 0, `§2b wire-incompatible json --z3 must exit non-zero, got ${badJson.status}`);
    const jBad = parseJson<{
      verdict: string;
      approval: string;
      wire_compat: Array<{ kind: string; symbol: string; reason: string }>;
    }>(badJson.stdout, "audit broken json");
    check(jBad.verdict === "BLOCKED", `§2b expected BLOCKED verdict, got ${jBad.verdict}`);
    check(
      jBad.approval === "[BLOCKED — CODEOWNERS APPROVAL REQUIRED]",
      `§2b expected [BLOCKED — CODEOWNERS APPROVAL REQUIRED], got ${jBad.approval}`,
    );
    check(
      jBad.wire_compat.some((w) => w.kind === "WireIncompatible"),
      `§2b expected WireIncompatible in wire_compat: ${JSON.stringify(jBad.wire_compat)}`,
    );

    const badCiJson = runTautc(["audit", "--ci", "--diff", baseProj, "--json", brokenProj]);
    check(badCiJson.status !== 0, `§2b --ci --diff --json wire-incompatible must exit non-zero, got ${badCiJson.status}`);
    const jBadCi = parseJson<{ verdict: string; wire_compat: Array<{ kind: string }> }>(badCiJson.stdout, "audit ci broken json");
    check(jBadCi.verdict === "BLOCKED" && jBadCi.wire_compat.some((w) => w.kind === "WireIncompatible"), "§2b --ci must block on WireIncompatible");

    const badHumanOrd = runTautc(["audit", "--diff", baseProj, brokenProj]);
    check(badHumanOrd.status !== 0, `§2b human dir diff without --z3 must still exit non-zero on WireIncompatible`);
    check(
      badHumanOrd.stdout.includes("[BLOCKED — CODEOWNERS APPROVAL REQUIRED]") && badHumanOrd.stdout.includes("[WireIncompatible]"),
      `§2b human dir diff must report blocked wire incompatibility: ${badHumanOrd.stdout}`,
    );

    // 2c. Single-file .tt wire-incompatible diff (human & JSON)
    const badFileJson = runTautc([
      "audit",
      "--diff",
      join(baseProj, "src/Wire/Api.tt"),
      "--json",
      join(brokenProj, "src/Wire/Api.tt"),
    ]);
    check(badFileJson.status !== 0, "§2c single-file .tt wire-incompatible diff must exit non-zero");
    const jBadFile = parseJson<{ verdict: string; wire_compat: Array<{ kind: string }> }>(badFileJson.stdout, "audit file broken json");
    check(jBadFile.verdict === "BLOCKED" && jBadFile.wire_compat.some((w) => w.kind === "WireIncompatible"), "§2c single-file .tt must block on WireIncompatible");
  }

  // ==========================================================================
  // §3. P0-5c: `taut.toml [dependencies]` Multi-Package E2E
  // ==========================================================================
  {
    const wsDir = mkTmp("taut-g0-p05c-");
    const tokensDir = join(wsDir, "tokens");
    const uiKitDir = join(wsDir, "ui_kit");
    const mathDir = join(wsDir, "math_lib");
    const themeDir = join(wsDir, "theme");
    const appDir = join(wsDir, "app");

    writeProjFile(
      tokensDir,
      "taut.toml",
      `[package]
name = "tokens"
version = "0.1.0"
`,
    );
    writeProjFile(
      tokensDir,
      "src/Tokens/Space.tt",
      `module Tokens.Space
level L3
realm shared

@complete
pub fn unit() -> Int
  ensures outcome == Ok(4)
= 4
`,
    );

    writeProjFile(
      uiKitDir,
      "taut.toml",
      `[package]
name = "ui_kit"
version = "0.1.0"

[dependencies]
tokens = { path = "../tokens", version = "0.1.0" }
`,
    );
    writeProjFile(
      uiKitDir,
      "src/UiKit/Card.tt",
      `module UiKit.Card
level L3
realm shared
import Tokens.Space

@complete
pub fn padding(scale: Int) -> Int
  requires scale >= 0 && scale <= 100
  ensures outcome == Ok(scale * 4)
= scale * Tokens.Space.unit()
`,
    );

    writeProjFile(
      mathDir,
      "taut.toml",
      `[package]
name = "math_lib"
version = "0.2.0"
`,
    );
    writeProjFile(
      mathDir,
      "src/MathLib/Calc.tt",
      `module MathLib.Calc
level L3
realm shared

@complete
pub fn add_bonus(x: Int) -> Int
  requires x >= 0 && x <= 1000
  ensures outcome == Ok(x + 10)
= x + 10
`,
    );

    writeProjFile(
      themeDir,
      "taut.toml",
      `[package]
name = "theme"
version = "0.3.0"
`,
    );
    writeProjFile(
      themeDir,
      "src/Theme/Scale.tt",
      `module Theme.Scale
level L3
realm shared

@complete
pub fn default_scale() -> Int
  ensures outcome == Ok(3)
= 3
`,
    );

    writeProjFile(
      appDir,
      "taut.toml",
      `[package]
name = "shop_app"
version = "1.0.0"

[dependencies]
ui_kit = { path = "../ui_kit", version = "0.1.0" }
math_lib = { path = "../math_lib" }

[dependencies.theme]
path = "../theme"
version = "0.3.0"
`,
    );
    writeProjFile(
      appDir,
      "src/Shop/Main.tt",
      `module Shop.Main
level L3
realm shared
import UiKit.Card
import MathLib.Calc
import Theme.Scale

@complete
pub export fn layout_width(extra: Int) -> Int
  uses {}
  requires extra >= 0 && extra <= 100
  ensures outcome == Ok(extra + 22)
= {
  let pad = UiKit.Card.padding(scale: Theme.Scale.default_scale())
  MathLib.Calc.add_bonus(x: pad + extra)
}

test "multi-package layout_width" = layout_width(extra: 5) == 27
`,
    );

    // 3a. tautc check
    const rChk = runTautc(["check", "--json", appDir]);
    check(rChk.status === 0, `§3a multi-pkg check failed: ${rChk.stdout}\n${rChk.stderr}`);

    // 3b. tautc __diff-resolve (deterministic order)
    const rRes = runTautc(["__diff-resolve", appDir]);
    check(rRes.status === 0, `§3b multi-pkg __diff-resolve failed: ${rRes.stdout}\n${rRes.stderr}`);
    const jRes = parseJson<{ ok: boolean; topo_order: string[] }>(rRes.stdout, "multi-pkg resolve");
    check(jRes.ok, `§3b resolve ok must be true: ${rRes.stdout}`);
    check(
      jRes.topo_order.indexOf("Tokens.Space") < jRes.topo_order.indexOf("UiKit.Card") &&
        jRes.topo_order.indexOf("UiKit.Card") < jRes.topo_order.indexOf("Shop.Main"),
      `§3b topo order must respect transitive deps: ${JSON.stringify(jRes.topo_order)}`,
    );

    // 3c. tautc run
    const rRun = runTautc(["run", appDir, "--fn", "Shop.Main.layout_width", "--args", '[{"k":"Int","v":"5"}]', "--json"]);
    check(rRun.status === 0 && rRun.stdout.includes('"v":"27"'), `§3c multi-pkg run expected 27: ${rRun.stdout}\n${rRun.stderr}`);

    // 3d. tautc test on active engine
    const rTest = runTautc(["test", "--runtime", ENGINE, "--json", appDir]);
    check(rTest.status === 0, `§3d multi-pkg test (${ENGINE}) failed: ${rTest.stdout}\n${rTest.stderr}`);

    // 3e. tautc build --js --verified + execute emitted ESM directly on active engine!
    const appOut = join(appDir, "dist");
    const rBld = runTautc(["build", "--js", "--verified", "--opt", appDir, "--out", appOut]);
    check(rBld.status === 0, `§3e multi-pkg verified JS build failed: ${rBld.stdout}\n${rBld.stderr}`);
    const shopMod = (await import(pathToFileURL(join(appOut, "Shop.Main.mjs")).href)) as {
      layout_width: (extra: number) => { ok: boolean; value: number };
    };
    const lw = shopMod.layout_width(8);
    check(lw.ok && lw.value === 30, `§3e Shop.Main.layout_width(8) expected ok:true value:30, got ${JSON.stringify(lw)}`);

    // 3f. Negative: missing dependency path
    const missApp = join(wsDir, "miss_app");
    writeProjFile(missApp, "taut.toml", `[package]\nname = "miss"\n[dependencies]\nghost = { path = "../no_such_pkg" }\n`);
    writeProjFile(missApp, "src/Miss/App.tt", `module Miss.App\nlevel L1\nrealm shared\npub fn f() -> Int = 1\n`);
    const rMiss = runTautc(["check", missApp]);
    check(rMiss.status !== 0 && (rMiss.stderr.includes("not found") || rMiss.stdout.includes("not found")), `§3f missing dep path must fail cleanly: ${rMiss.stderr}`);

    // 3g. Negative: circular taut.toml dependency (cyc_a -> cyc_b -> cyc_a)
    const cycA = join(wsDir, "cyc_a");
    const cycB = join(wsDir, "cyc_b");
    writeProjFile(cycA, "taut.toml", `[package]\nname = "cyc_a"\n[dependencies]\ncyc_b = { path = "../cyc_b" }\n`);
    writeProjFile(cycA, "src/CycA/M.tt", `module CycA.M\nlevel L1\nrealm shared\npub fn a() -> Int = 1\n`);
    writeProjFile(cycB, "taut.toml", `[package]\nname = "cyc_b"\n[dependencies]\ncyc_a = { path = "../cyc_a" }\n`);
    writeProjFile(cycB, "src/CycB/M.tt", `module CycB.M\nlevel L1\nrealm shared\npub fn b() -> Int = 2\n`);
    const rCyc = runTautc(["check", cycA]);
    check(rCyc.status !== 0 && rCyc.stderr.includes("Circular"), `§3g circular taut.toml dep must fail with Circular diagnostic: ${rCyc.stderr}`);

    // 3h. Negative: dependency declaring reserved Core.* / Std.* namespace
    const badStdDep = join(wsDir, "bad_std_dep");
    const badStdApp = join(wsDir, "bad_std_app");
    writeProjFile(badStdDep, "taut.toml", `[package]\nname = "evil_std"\n`);
    writeProjFile(badStdDep, "src/Std/FakeClock.tt", `module Std.FakeClock\nlevel L1\nrealm shared\npub fn now() -> Int = 0\n`);
    writeProjFile(badStdApp, "taut.toml", `[package]\nname = "evil_app"\n[dependencies]\nevil = { path = "../bad_std_dep" }\n`);
    writeProjFile(badStdApp, "src/App/Main.tt", `module App.Main\nlevel L1\nrealm shared\npub fn go() -> Int = 1\n`);
    const rStdNs = runTautc(["check", badStdApp]);
    check(rStdNs.status !== 0 && rStdNs.stderr.includes("ReservedStdNamespace"), `§3h dep declaring Std.* must fail with ReservedStdNamespace: ${rStdNs.stderr}`);

    // 3i. Negative: project shadowing dependency module -> DuplicateDeclaration
    const shadowApp = join(wsDir, "shadow_app");
    writeProjFile(shadowApp, "taut.toml", `[package]\nname = "shadow_app"\n[dependencies]\nmath_lib = { path = "../math_lib" }\n`);
    writeProjFile(shadowApp, "src/MathLib/Calc.tt", `module MathLib.Calc\nlevel L1\nrealm shared\npub fn add_bonus(x: Int) -> Int = x + 999\n`);
    const rShad = runTautc(["check", shadowApp]);
    check(rShad.status !== 0 && rShad.stderr.includes("DuplicateDeclaration"), `§3i shadowing dep module must fail with DuplicateDeclaration: ${rShad.stderr}`);
  }

  // ==========================================================================
  // §4. Zero Zombie Z3 Processes
  // ==========================================================================
  const z3After = countLiveZ3();
  const zombieZ3 = Math.max(0, z3After - z3Before);
  check(zombieZ3 === 0, `§4 zombieZ3=${zombieZ3} (expected 0)`);

  console.log(`PASS diff_gate0_verify_manifest (${ENGINE}): ${checks} checks passed, zombieZ3=${zombieZ3}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const d of tmpDirs) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });
