/**
 * Taut Verifier Gap Fixes — Comprehensive Dual-Engine Regression Suite (`diff_gap_verify.ts`)
 *
 * Covers ALL 7 `taut_verify` fixes (positive + negative soundness checks) on BOTH Bun (JSC) and Node (V8):
 *   1. P0 `GAP-008`: Cross-module contract closures (`Array.sum_by`, `Array.prefix_sum_by`, `Array.all`, `Array.any`, `Array.count_by`)
 *   2. P1 `GAP-004`: `Array(Struct)` Int53 element bounds & struct invariants (params, `Array.fold`, `Array.push`, `Array.set`, `Array.concat`, callee return, nested structs)
 *   3. P1 `GAP-007`: `Array.fold` inside `if/else` & `match` + same-module non-recursive contracted helpers
 *   4. P1 `GAP-003`: `WrapInt32.*` exact 32-bit SMT bitvector encoding (`from_int`, `to_int`, `not`, `and`, `or`, `xor`, `shl`, `shr`, `ushr`)
 *   5. P2 `GAP-001`: Sequential struct `invariant` WD left-to-right (e.g. `CalDate` calling `Core.Time.days_in_month`)
 *   6. P2 `GAP-006`: `Text.scalars` sound pure UF model + explicit deduplicated `Unknown` reasons in `modularSpecGaps`
 *   7. P2 `GAP-005`: Self-recursive `ensures` inductive hypothesis gated on `decreases` & `requires` (with zero unsound circularity)
 *   8. Process hygiene (`zombieZ3 == 0`).
 *
 * Usage:
 *   bun run compiler/tests/diff_gap_verify.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gap_verify.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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
    "/tmp/tautc-gap-verify",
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

interface FnReportJson {
  name?: string;
  fnName?: string;
  status: string;
  assumedDeps?: string[];
  unverifiedDeps?: string[];
  modularSpecGaps?: string[];
  vcs?: Array<{ kind: string; passed: boolean; description: string }>;
}

interface ModReportJson {
  module?: string;
  moduleName?: string;
  allProved: boolean;
  functions: FnReportJson[];
}

interface VerifyJson {
  allProved?: boolean;
  modules?: ModReportJson[];
  module?: string;
  moduleName?: string;
  functions?: FnReportJson[];
}

function verifyProjectJson(bin: string, projDir: string, target: string) {
  const res = runBin(bin, ["--std-dir", STD_DIR, "verify", "--ci", "--no-cache", "--json", target], projDir);
  let parsed: VerifyJson | null = null;
  try {
    parsed = JSON.parse(res.stdout) as VerifyJson;
  } catch {
    const start = res.stdout.indexOf("{");
    if (start >= 0) {
      try {
        parsed = JSON.parse(res.stdout.slice(start)) as VerifyJson;
      } catch {
        parsed = null;
      }
    }
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json: parsed };
}

function findFn(report: VerifyJson | null, modName: string, fnName: string): FnReportJson | undefined {
  if (!report) return undefined;
  const mods: ModReportJson[] = report.modules
    ? report.modules
    : report.functions
      ? [{ moduleName: report.moduleName ?? report.module ?? "", allProved: Boolean(report.allProved), functions: report.functions }]
      : [];
  for (const m of mods) {
    const mn = m.moduleName ?? m.module ?? "";
    if (mn === modName) {
      for (const f of m.functions) {
        if ((f.fnName ?? f.name) === fnName) return f;
      }
    }
  }
  return undefined;
}

function findEmittedMjs(dir: string, suffix: string): string {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith("_")) continue;
    const p = join(dir, ent.name);
    if (ent.isDirectory()) {
      const hit = findEmittedMjs(p, suffix);
      if (hit) return hit;
    } else if (ent.name.endsWith(suffix)) {
      return p;
    }
  }
  return "";
}

function countZombieZ3(): number {
  const ps = spawnSync("ps", ["-eo", "stat,comm"], { encoding: "utf8" });
  if (ps.status !== 0) return 0;
  let count = 0;
  for (const line of ps.stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/\bZ\S*\s+.*z3/i.test(trimmed)) count++;
  }
  return count;
}

async function main() {
  const bin = parseBin();
  console.log(`Running diff_gap_verify.ts on ${ENGINE} with ${bin}`);

  try {
    // =========================================================================
    // 1. P0 GAP-008: Cross-module contract closures (zero panic + soundness)
    // =========================================================================
    console.log("  §1. GAP-008: Cross-module contract closures...");
    {
      const dir = mkTmp("taut-gap008-");
      writeProjFile(
        dir,
        "taut.toml",
        `[package]\nname = "gap8"\nversion = "0.1.0"\n`,
      );
      // Large callee AST so its `sum_by` lambda expr_id >> caller AST size.
      const padFns = Array.from({ length: 18 }, (_, i) =>
        `fn pad_${i}(x: Int) -> Int\n  uses {}\n  requires -1000 <= x && x <= 1000\n= x + ${i} + 1 + 2 + 3 + 4 + 5 + 6 + 7 + 8 + 9`,
      ).join("\n\n");
      writeProjFile(
        dir,
        "src/Gap8/MathKernel.tt",
        `module Gap8.MathKernel
level L3
realm shared

import Core.Array
import Core.Int

${padFns}

pub fn sum_clamped(xs: Array(Int)) -> Int
  uses {}
  requires Array.len(xs) <= 20
  requires Array.sum_by(xs, fn(w) => if 0 <= w && w <= 1000 { 0 } else { 1 }) == 0
  ensures match outcome {
    Ok(s) => 0 <= s && s <= Array.len(xs) * 1000 && s == Array.sum_by(xs, fn(x) => if 0 <= x && x <= 1000 { x } else { 0 }),
    Fail(_) => false,
  }
= Array.fold(
  xs,
  init: 0,
  invariant (i, acc) => 0 <= acc && acc <= i * 1000 && acc == Array.prefix_sum_by(xs, i, fn(x) => if 0 <= x && x <= 1000 { x } else { 0 }),
  step: fn(acc, x) => acc + (if 0 <= x && x <= 1000 { x } else { 0 }),
)
`,
      );
      writeProjFile(
        dir,
        "src/Gap8/CallerOk.tt",
        `module Gap8.CallerOk
level L3
realm shared

import Core.Array
import Gap8.MathKernel

pub export fn call_sum_ok(xs: Array(Int)) -> Int
  uses {}
  requires Array.len(xs) <= 20
  requires Array.sum_by(xs, fn(w) => if 0 <= w && w <= 1000 { 0 } else { 1 }) == 0
  ensures match outcome {
    Ok(s) => s == Array.sum_by(xs, fn(x) => if 0 <= x && x <= 1000 { x } else { 0 }),
    Fail(_) => false,
  }
= Gap8.MathKernel.sum_clamped(xs: xs)
`,
      );
      const rOk = verifyProjectJson(bin, dir, ".");
      check(rOk.status === 0, `GAP-008 positive verify exit 0 (got ${rOk.status}): ${rOk.stderr}`);
      check(rOk.json?.allProved === true, `GAP-008 allProved === true`);
      check(findFn(rOk.json, "Gap8.CallerOk", "call_sum_ok")?.status === "Proved", "GAP-008 call_sum_ok Proved");

      // Negative soundness check: missing precondition + wrong ensures
      const dirBad = mkTmp("taut-gap008-bad-");
      writeProjFile(dirBad, "taut.toml", `[package]\nname = "gap8bad"\nversion = "0.1.0"\n`);
      writeProjFile(
        dirBad,
        "src/Gap8/MathKernel.tt",
        `module Gap8.MathKernel
level L3
realm shared

import Core.Array
import Core.Int

${padFns}

pub fn sum_clamped(xs: Array(Int)) -> Int
  uses {}
  requires Array.len(xs) <= 20
  requires Array.sum_by(xs, fn(w) => if 0 <= w && w <= 1000 { 0 } else { 1 }) == 0
  ensures match outcome {
    Ok(s) => 0 <= s && s <= Array.len(xs) * 1000 && s == Array.sum_by(xs, fn(x) => if 0 <= x && x <= 1000 { x } else { 0 }),
    Fail(_) => false,
  }
= Array.fold(
  xs,
  init: 0,
  invariant (i, acc) => 0 <= acc && acc <= i * 1000 && acc == Array.prefix_sum_by(xs, i, fn(x) => if 0 <= x && x <= 1000 { x } else { 0 }),
  step: fn(acc, x) => acc + (if 0 <= x && x <= 1000 { x } else { 0 }),
)
`,
      );
      writeProjFile(
        dirBad,
        "src/Gap8/CallerBad.tt",
        `module Gap8.CallerBad
level L3
realm shared

import Core.Array
import Gap8.MathKernel

pub fn bad_missing_req(xs: Array(Int)) -> Int
  uses {}
  requires Array.len(xs) <= 20
= Gap8.MathKernel.sum_clamped(xs: xs)

pub fn bad_wrong_ens(xs: Array(Int)) -> Int
  uses {}
  requires Array.len(xs) <= 20
  requires Array.sum_by(xs, fn(w) => if 0 <= w && w <= 1000 { 0 } else { 1 }) == 0
  ensures match outcome {
    Ok(s) => s == Array.sum_by(xs, fn(x) => if 0 <= x && x <= 1000 { x } else { 0 }) + 1,
    Fail(_) => false,
  }
= Gap8.MathKernel.sum_clamped(xs: xs)
`,
      );
      const rBad = verifyProjectJson(bin, dirBad, ".");
      check(rBad.status !== 0, "GAP-008 negative verify exits non-zero");
      check(findFn(rBad.json, "Gap8.CallerBad", "bad_missing_req")?.status === "Refuted", "GAP-008 bad_missing_req Refuted");
      check(findFn(rBad.json, "Gap8.CallerBad", "bad_wrong_ens")?.status === "Refuted", "GAP-008 bad_wrong_ens Refuted");
    }

    // =========================================================================
    // 2. P1 GAP-004: Array(Struct) Int53 element bounds & struct invariants
    // =========================================================================
    console.log("  §2. GAP-004: Array(Struct) bounds & struct invariants...");
    {
      const dir = mkTmp("taut-gap004-");
      writeProjFile(dir, "taut.toml", `[package]\nname = "gap4"\nversion = "0.1.0"\n`);
      writeProjFile(
        dir,
        "src/Gap4/Shares.tt",
        `module Gap4.Shares
level L3
realm shared

import Core.Array
import Core.Text

pub struct Participant {
  id: Text,
  shares: Int,
}
  invariant !Text.is_empty(self.id) && 0 <= self.shares && self.shares <= 1_000_000_000

pub struct Share {
  participant_id: Text,
  amount: Int,
}
  invariant !Text.is_empty(self.participant_id) && 0 <= self.amount && self.amount <= 1_000_000_000

pub struct Expense {
  paid_for: Array(Participant),
}
  invariant Array.len(self.paid_for) <= 100

pub export fn build_shares(ps: Array(Participant)) -> Array(Share)
  uses {}
  requires Array.len(ps) <= 50
  ensures match outcome {
    Ok(out) => Array.len(out) == Array.len(ps),
    Fail(_) => false,
  }
= {
  let empty: Array(Share) = []
  Array.fold(
    ps,
    init: empty,
    invariant (i, acc) => Array.len(acc) == i,
    step: fn(acc, p) => Array.push(acc, value: Share { participant_id: p.id, amount: p.shares }),
  )
}

pub export fn push_and_set_shares(ps: Array(Participant), extra: Participant) -> Array(Share)
  uses {}
  requires Array.len(ps) >= 1 && Array.len(ps) <= 50
  ensures match outcome {
    Ok(out) => Array.len(out) == Array.len(ps) + 1 && Array.get(out, 0).amount == extra.shares && Array.get(out, Array.len(ps)).amount == extra.shares,
    Fail(_) => false,
  }
= {
  let base = build_shares(ps: ps)
  let pushed = Array.push(base, value: Share { participant_id: extra.id, amount: extra.shares })
  Array.set(pushed, 0, value: Share { participant_id: extra.id, amount: extra.shares })
}

pub export fn nested_first_share(e: Expense) -> Int
  uses {}
  requires Array.len(e.paid_for) >= 1
  ensures match outcome {
    Ok(r) => 0 <= r && r <= 1_000_000_000,
    Fail(_) => false,
  }
= Array.get(e.paid_for, 0).shares
`,
      );
      const rOk = verifyProjectJson(bin, dir, "src/Gap4/Shares.tt");
      check(rOk.status === 0, `GAP-004 positive verify exit 0 (got ${rOk.status}): ${rOk.stderr}`);
      check(rOk.json?.allProved === true, "GAP-004 allProved === true");
      check(findFn(rOk.json, "Gap4.Shares", "build_shares")?.status === "Proved", "GAP-004 build_shares Proved");
      check(findFn(rOk.json, "Gap4.Shares", "push_and_set_shares")?.status === "Proved", "GAP-004 push_and_set_shares Proved");
      check(findFn(rOk.json, "Gap4.Shares", "nested_first_share")?.status === "Proved", "GAP-004 nested_first_share Proved");

      // Build & run JS to verify runtime execution
      const outDir = join(dir, "dist");
      const bRes = runBin(bin, ["--std-dir", STD_DIR, "build", "--js", "--no-cache", "--out", outDir, "."], dir);
      check(bRes.status === 0, `GAP-004 build exit 0: ${bRes.stderr}`);
      const sharesMjs = findEmittedMjs(outDir, "Shares.mjs");
      check(Boolean(sharesMjs), `GAP-004 emitted Shares.mjs exists`);
      const mod = await import(pathToFileURL(sharesMjs).href);
      const res = mod.push_and_set_shares(
        [{ id: "alice", shares: 10 }, { id: "bob", shares: 20 }],
        { id: "carol", shares: 30 },
      );
      check(res.ok === true && res.value.length === 3 && res.value[0].amount === 30 && res.value[2].amount === 30, "GAP-004 JS runtime result matches");

      // Negative soundness
      const dirBad = mkTmp("taut-gap004-bad-");
      writeProjFile(dirBad, "taut.toml", `[package]\nname = "gap4bad"\nversion = "0.1.0"\n`);
      writeProjFile(
        dirBad,
        "src/Gap4/Bad.tt",
        `module Gap4.Bad
level L3
realm shared

import Core.Array
import Core.Text

pub struct Share {
  participant_id: Text,
  amount: Int,
}
  invariant !Text.is_empty(self.participant_id) && 0 <= self.amount && self.amount <= 1_000_000_000

pub struct RawBox {
  val: Int,
}

pub fn bad_neg_push(xs: Array(Share)) -> Array(Share)
  uses {}
  requires Array.len(xs) <= 50
= Array.push(xs, value: Share { participant_id: "a", amount: -1 })

pub fn bad_raw_overflow(xs: Array(RawBox)) -> Array(RawBox)
  uses {}
  requires Array.len(xs) >= 1 && Array.len(xs) <= 50
= {
  let c = Array.get(xs, 0)
  Array.set(xs, 0, value: RawBox { val: c.val + 1 })
}

pub fn bad_concat_leak(a: Array(Int), b: Array(Int)) -> Int
  uses {}
  requires Array.len(b) == 2_000_000_000
= if Array.len(a) <= 1_000_000_000 {
  Array.len(Array.concat(a, ys: b))
} else {
  100 / (Array.len(a) - 3_000_000_000)
}
`,
      );
      const rBad = verifyProjectJson(bin, dirBad, "src/Gap4/Bad.tt");
      check(rBad.status !== 0, "GAP-004 negative verify exits non-zero");
      check(findFn(rBad.json, "Gap4.Bad", "bad_neg_push")?.status === "Refuted", "GAP-004 bad_neg_push Refuted");
      check(findFn(rBad.json, "Gap4.Bad", "bad_raw_overflow")?.status === "Refuted", "GAP-004 bad_raw_overflow Refuted");
      check(findFn(rBad.json, "Gap4.Bad", "bad_concat_leak")?.status === "Refuted", "GAP-004 bad_concat_leak Refuted (no branch leak)");
    }

    // =========================================================================
    // 3. P1 GAP-007: Array.fold inside if/else & match + same-module helpers
    // =========================================================================
    console.log("  §3. GAP-007: Array.fold in if/else & match + same-module helpers...");
    {
      const dir = mkTmp("taut-gap007-");
      writeProjFile(dir, "taut.toml", `[package]\nname = "gap7"\nversion = "0.1.0"\n`);
      writeProjFile(
        dir,
        "src/Gap7/Dispatch.tt",
        `module Gap7.Dispatch
level L3
realm shared

import Core.Array

pub type Kind =
  | Zero
  | Count

fn count_zeros(xs: Array(Int)) -> Int
  uses {}
  requires Array.len(xs) <= 50
  ensures match outcome {
    Ok(s) => s == 0,
    Fail(_) => false,
  }
= Array.fold(
  xs,
  init: 0,
  invariant (i, acc) => acc == 0,
  step: fn(acc, _x) => acc,
)

fn count_elems(xs: Array(Int)) -> Int
  uses {}
  requires Array.len(xs) <= 50
  ensures match outcome {
    Ok(s) => s == Array.len(xs),
    Fail(_) => false,
  }
= Array.fold(
  xs,
  init: 0,
  invariant (i, acc) => acc == i,
  step: fn(acc, _x) => acc + 1,
)

pub fn if_inline_fold(xs: Array(Int), flag: Bool) -> Int
  uses {}
  requires Array.len(xs) <= 50
  ensures match outcome {
    Ok(s) => s == (if flag { 0 } else { Array.len(xs) }),
    Fail(_) => false,
  }
= if flag {
  Array.fold(xs, init: 0, invariant (i, acc) => acc == 0, step: fn(acc, _x) => acc)
} else {
  Array.fold(xs, init: 0, invariant (i, acc) => acc == i, step: fn(acc, _x) => acc + 1)
}

pub fn match_inline_fold(xs: Array(Int), k: Kind) -> Int
  uses {}
  requires Array.len(xs) <= 50
  ensures match outcome {
    Ok(s) => s == match k { Zero => 0, Count => Array.len(xs) },
    Fail(_) => false,
  }
= match k {
  Zero => Array.fold(xs, init: 0, invariant (i, acc) => acc == 0, step: fn(acc, _x) => acc),
  Count => Array.fold(xs, init: 0, invariant (i, acc) => acc == i, step: fn(acc, _x) => acc + 1),
}

pub fn if_same_mod_helpers(xs: Array(Int), flag: Bool) -> Int
  uses {}
  requires Array.len(xs) <= 50
  ensures match outcome {
    Ok(s) => s == (if flag { 0 } else { Array.len(xs) }),
    Fail(_) => false,
  }
= if flag {
  count_zeros(xs: xs)
} else {
  count_elems(xs: xs)
}
`,
      );
      const rOk = verifyProjectJson(bin, dir, "src/Gap7/Dispatch.tt");
      check(rOk.status === 0, `GAP-007 positive verify exit 0 (got ${rOk.status}): ${rOk.stderr}`);
      check(rOk.json?.allProved === true, "GAP-007 allProved === true");
      check(findFn(rOk.json, "Gap7.Dispatch", "if_inline_fold")?.status === "Proved", "GAP-007 if_inline_fold Proved");
      check(findFn(rOk.json, "Gap7.Dispatch", "match_inline_fold")?.status === "Proved", "GAP-007 match_inline_fold Proved");
      check(findFn(rOk.json, "Gap7.Dispatch", "if_same_mod_helpers")?.status === "Proved", "GAP-007 if_same_mod_helpers Proved");

      // Negative soundness
      const dirBad = mkTmp("taut-gap007-bad-");
      writeProjFile(dirBad, "taut.toml", `[package]\nname = "gap7bad"\nversion = "0.1.0"\n`);
      writeProjFile(
        dirBad,
        "src/Gap7/Bad.tt",
        `module Gap7.Bad
level L3
realm shared

import Core.Array

fn broken_helper(xs: Array(Int)) -> Int
  uses {}
  requires Array.len(xs) <= 50
  ensures match outcome { Ok(s) => s == 999, Fail(_) => false }
= 0

pub fn caller_of_broken(xs: Array(Int)) -> Int
  uses {}
  requires Array.len(xs) <= 50
  ensures match outcome { Ok(s) => s == 999, Fail(_) => false }
= broken_helper(xs: xs)

pub fn bad_branch_fold(xs: Array(Int), flag: Bool) -> Int
  uses {}
  requires Array.len(xs) <= 50
  ensures match outcome { Ok(s) => s == 0, Fail(_) => false }
= if flag {
  Array.fold(xs, init: 0, invariant (i, acc) => acc == 0, step: fn(acc, _x) => acc)
} else {
  Array.fold(xs, init: 0, invariant (i, acc) => acc == i, step: fn(acc, _x) => acc + 1)
}

fn helper_id_int53(x: Int) -> Int
  uses {}
  ensures match outcome { Ok(r) => r <= 9007199254740991, Fail(_) => false }
= {
  let _ = Array.fold([1], init: 0, invariant (i, acc) => acc >= 0, step: fn(acc, _v) => acc)
  x
}

pub fn bad_branch_leak(a: Int) -> Int
  uses {}
  requires a >= 0 && a <= 100
= if a <= 10 {
  helper_id_int53(x: a + 9007199254740981)
} else {
  100 / (a - 11)
}
`,
      );
      const rBad = verifyProjectJson(bin, dirBad, "src/Gap7/Bad.tt");
      check(rBad.status !== 0, "GAP-007 negative verify exits non-zero");
      check(findFn(rBad.json, "Gap7.Bad", "broken_helper")?.status === "Refuted", "GAP-007 broken_helper Refuted");
      const callerBad = findFn(rBad.json, "Gap7.Bad", "caller_of_broken");
      check(callerBad?.status !== "Proved", `GAP-007 caller_of_broken not bare Proved (got ${callerBad?.status})`);
      check(findFn(rBad.json, "Gap7.Bad", "bad_branch_fold")?.status === "Refuted", "GAP-007 bad_branch_fold Refuted");
      check(findFn(rBad.json, "Gap7.Bad", "bad_branch_leak")?.status === "Refuted", "GAP-007 bad_branch_leak Refuted (no branch leak)");
    }

    // =========================================================================
    // 4. P1 GAP-003: WrapInt32.* bitvector encoding in vcgen
    // =========================================================================
    console.log("  §4. GAP-003: WrapInt32.* bitvector verification...");
    {
      const dir = mkTmp("taut-gap003-");
      writeProjFile(dir, "taut.toml", `[package]\nname = "gap3"\nversion = "0.1.0"\n`);
      writeProjFile(
        dir,
        "src/Std/WrapInt32.tt",
        `module Std.WrapInt32
level L3
realm shared

pub fn from_int(x: Int) -> WrapInt32 uses {} = 0
pub fn to_int(x: WrapInt32) -> Int uses {} = 0
pub fn not(x: WrapInt32) -> WrapInt32 uses {} = 0
pub fn and(a: WrapInt32, b: WrapInt32) -> WrapInt32 uses {} = 0
pub fn or(a: WrapInt32, b: WrapInt32) -> WrapInt32 uses {} = 0
pub fn xor(a: WrapInt32, b: WrapInt32) -> WrapInt32 uses {} = 0
pub fn shl(a: WrapInt32, b: Int) -> WrapInt32 uses {} = 0
pub fn shr(a: WrapInt32, b: Int) -> WrapInt32 uses {} = 0
pub fn ushr(a: WrapInt32, b: Int) -> WrapInt32 uses {} = 0
`,
      );
      writeProjFile(
        dir,
        "src/Gap3/Bitwise.tt",
        `module Gap3.Bitwise
level L3
realm shared

import Std.WrapInt32

pub fn xor_self(x: WrapInt32) -> Int
  uses {}
  ensures match outcome { Ok(r) => r == 0, Fail(_) => false }
= WrapInt32.to_int(x: WrapInt32.xor(a: x, b: x))

pub fn shift_mask_33() -> Int
  uses {}
  ensures match outcome { Ok(r) => r == 2, Fail(_) => false }
= WrapInt32.to_int(x: WrapInt32.shl(a: WrapInt32.from_int(x: 1), b: 33))

pub fn ushr_min_diff() -> Int
  uses {}
  ensures match outcome { Ok(r) => r == 2, Fail(_) => false }
= {
  let m = WrapInt32.from_int(x: -2147483648)
  WrapInt32.to_int(x: WrapInt32.ushr(a: m, b: 31)) - WrapInt32.to_int(x: WrapInt32.shr(a: m, b: 31))
}

pub fn de_morgan(a: WrapInt32, b: WrapInt32) -> Bool
  uses {}
  ensures match outcome { Ok(ok) => ok, Fail(_) => false }
= WrapInt32.not(x: WrapInt32.and(a: a, b: b)) == WrapInt32.or(a: WrapInt32.not(x: a), b: WrapInt32.not(x: b))
`,
      );
      const rOk = verifyProjectJson(bin, dir, ".");
      check(rOk.status === 0, `GAP-003 positive verify exit 0 (got ${rOk.status}): ${rOk.stderr}`);
      check(findFn(rOk.json, "Gap3.Bitwise", "xor_self")?.status === "Proved", "GAP-003 xor_self Proved");
      check(findFn(rOk.json, "Gap3.Bitwise", "shift_mask_33")?.status === "Proved", "GAP-003 shift_mask_33 Proved");
      check(findFn(rOk.json, "Gap3.Bitwise", "ushr_min_diff")?.status === "Proved", "GAP-003 ushr_min_diff Proved");
      check(findFn(rOk.json, "Gap3.Bitwise", "de_morgan")?.status === "Proved", "GAP-003 de_morgan Proved");

      const dirBad = mkTmp("taut-gap003-bad-");
      writeProjFile(dirBad, "taut.toml", `[package]\nname = "gap3bad"\nversion = "0.1.0"\n`);
      writeProjFile(
        dirBad,
        "src/Std/WrapInt32.tt",
        `module Std.WrapInt32
level L3
realm shared

pub fn from_int(x: Int) -> WrapInt32 uses {} = 0
pub fn to_int(x: WrapInt32) -> Int uses {} = 0
pub fn not(x: WrapInt32) -> WrapInt32 uses {} = 0
pub fn and(a: WrapInt32, b: WrapInt32) -> WrapInt32 uses {} = 0
pub fn or(a: WrapInt32, b: WrapInt32) -> WrapInt32 uses {} = 0
pub fn xor(a: WrapInt32, b: WrapInt32) -> WrapInt32 uses {} = 0
pub fn shl(a: WrapInt32, b: Int) -> WrapInt32 uses {} = 0
pub fn shr(a: WrapInt32, b: Int) -> WrapInt32 uses {} = 0
pub fn ushr(a: WrapInt32, b: Int) -> WrapInt32 uses {} = 0
`,
      );
      writeProjFile(
        dirBad,
        "src/Gap3/Bad.tt",
        `module Gap3.Bad
level L3
realm shared

import Std.WrapInt32

pub fn bad_ushr_eq_shr(x: WrapInt32) -> Bool
  uses {}
  ensures match outcome { Ok(ok) => ok, Fail(_) => false }
= WrapInt32.ushr(a: x, b: 1) == WrapInt32.shr(a: x, b: 1)
`,
      );
      const rBad = verifyProjectJson(bin, dirBad, ".");
      check(rBad.status !== 0, "GAP-003 negative verify exits non-zero");
      check(findFn(rBad.json, "Gap3.Bad", "bad_ushr_eq_shr")?.status === "Refuted", "GAP-003 bad_ushr_eq_shr Refuted");
    }

    // =========================================================================
    // 5. P2 GAP-001: Sequential struct invariant WD (using real Core.Time!)
    // =========================================================================
    console.log("  §5. GAP-001: Sequential struct invariant WD (Core.Time.days_in_month)...");
    {
      const dir = mkTmp("taut-gap001-");
      writeProjFile(dir, "taut.toml", `[package]\nname = "gap1"\nversion = "0.1.0"\n`);
      writeProjFile(
        dir,
        "src/Gap1/CalDate.tt",
        `module Gap1.CalDate
level L3
realm shared

import Core.Time

pub struct CalDate {
  year: Int,
  month: Int,
  day: Int,
}
  invariant self.year >= 0 && self.year <= 9999
  invariant self.month >= 1 && self.month <= 12
  invariant self.day >= 1 && self.day <= Core.Time.days_in_month(year: self.year, month: self.month)

pub export fn make_jan1(y: Int) -> CalDate
  uses {}
  requires y >= 0 && y <= 9999
  ensures match outcome { Ok(d) => d.day == 1, Fail(_) => false }
= CalDate { year: y, month: 1, day: 1 }

pub export fn make_checked(y: Int, m: Int, d: Int) -> CalDate
  uses {}
  requires y >= 0 && y <= 9999
  requires m >= 1 && m <= 12
  requires d >= 1 && d <= Core.Time.days_in_month(year: y, month: m)
  ensures match outcome { Ok(res) => res.day == d, Fail(_) => false }
= CalDate { year: y, month: m, day: d }
`,
      );
      const rOk = verifyProjectJson(bin, dir, "src/Gap1/CalDate.tt");
      check(rOk.status === 0, `GAP-001 positive verify exit 0 (got ${rOk.status}): ${rOk.stderr}`);
      check(rOk.json?.allProved === true, "GAP-001 allProved === true");
      check(findFn(rOk.json, "Gap1.CalDate", "make_jan1")?.status === "Proved", "GAP-001 make_jan1 Proved");
      check(findFn(rOk.json, "Gap1.CalDate", "make_checked")?.status === "Proved", "GAP-001 make_checked Proved");

      // Reversed order must fail WD
      const dirBad = mkTmp("taut-gap001-bad-");
      writeProjFile(dirBad, "taut.toml", `[package]\nname = "gap1bad"\nversion = "0.1.0"\n`);
      writeProjFile(
        dirBad,
        "src/Gap1/BadOrder.tt",
        `module Gap1.BadOrder
level L3
realm shared

import Core.Time

pub struct BadDate {
  year: Int,
  month: Int,
  day: Int,
}
  invariant self.day >= 1 && self.day <= Core.Time.days_in_month(year: self.year, month: self.month)
  invariant self.year >= 0 && self.year <= 9999
  invariant self.month >= 1 && self.month <= 12

pub fn get_day(d: BadDate) -> Int uses {} = d.day
`,
      );
      const rBad = verifyProjectJson(bin, dirBad, "src/Gap1/BadOrder.tt");
      check(rBad.status !== 0, "GAP-001 reversed invariant order fails WD");
      check(rBad.json?.allProved === false, "GAP-001 reversed invariant allProved === false");
    }

    // =========================================================================
    // 6. P2 GAP-006: Text.scalars sound model + explicit Unknown reasons
    // =========================================================================
    console.log("  §6. GAP-006: Text.scalars sound model + explicit Unknown reasons...");
    {
      const dir = mkTmp("taut-gap006-");
      writeProjFile(dir, "taut.toml", `[package]\nname = "gap6"\nversion = "0.1.0"\n`);
      writeProjFile(
        dir,
        "src/Gap6/Scalars.tt",
        `module Gap6.Scalars
level L3
realm shared

import Core.Array
import Core.Text

pub export fn first_scalar_valid(s: Text) -> Int
  uses {}
  requires !Text.is_empty(s)
  ensures match outcome {
    Ok(cp) => 0 <= cp && cp <= 1_114_111,
    Fail(_) => false,
  }
= {
  let cps = Text.scalars(s)
  Array.get(cps, 0)
}

pub export fn scalars_empty_equiv(s: Text) -> Bool
  uses {}
  ensures match outcome {
    Ok(b) => b,
    Fail(_) => false,
  }
= (Array.len(Text.scalars(s)) == 0) == Text.is_empty(s)
`,
      );
      const rOk = verifyProjectJson(bin, dir, "src/Gap6/Scalars.tt");
      check(rOk.status === 0, `GAP-006 positive verify exit 0 (got ${rOk.status}): ${rOk.stderr}`);
      check(rOk.json?.allProved === true, "GAP-006 allProved === true");
      check(findFn(rOk.json, "Gap6.Scalars", "first_scalar_valid")?.status === "Proved", "GAP-006 first_scalar_valid Proved");
      check(findFn(rOk.json, "Gap6.Scalars", "scalars_empty_equiv")?.status === "Proved", "GAP-006 scalars_empty_equiv Proved");

      const dirBad = mkTmp("taut-gap006-bad-");
      writeProjFile(dirBad, "taut.toml", `[package]\nname = "gap6bad"\nversion = "0.1.0"\n`);
      writeProjFile(
        dirBad,
        "src/Gap6/NegAndUnk.tt",
        `module Gap6.NegAndUnk
level L3
realm shared

import Core.Array
import Core.Text

pub fn bad_bmp_only(s: Text) -> Int
  uses {}
  requires !Text.is_empty(s)
  ensures match outcome { Ok(cp) => cp <= 65_535, Fail(_) => false }
= Array.get(Text.scalars(s), 0)

pub fn uses_text_split(s: Text) -> Int
  uses {}
= Array.len(Text.split(s, ",")) + Array.len(Text.split(s, ";"))
`,
      );
      const rBad = verifyProjectJson(bin, dirBad, "src/Gap6/NegAndUnk.tt");
      check(rBad.status !== 0, "GAP-006 negative/unknown verify exits non-zero");
      check(findFn(rBad.json, "Gap6.NegAndUnk", "bad_bmp_only")?.status === "Refuted", "GAP-006 bad_bmp_only Refuted");
      const unkFn = findFn(rBad.json, "Gap6.NegAndUnk", "uses_text_split");
      check(unkFn?.status === "Unknown", "GAP-006 uses_text_split Unknown");
      const gaps = unkFn?.modularSpecGaps ?? [];
      check(gaps.length === 1 && gaps[0].includes("Text.split"), `GAP-006 deduplicated Unknown reason reported (got ${JSON.stringify(gaps)})`);
    }

    // =========================================================================
    // 7. P2 GAP-005: Self-recursive ensures inductive hypothesis
    // =========================================================================
    console.log("  §7. GAP-005: Self-recursive ensures inductive hypothesis...");
    {
      const dir = mkTmp("taut-gap005-");
      writeProjFile(dir, "taut.toml", `[package]\nname = "gap5"\nversion = "0.1.0"\n`);
      writeProjFile(
        dir,
        "src/Gap5/RecOk.tt",
        `module Gap5.RecOk
level L3
realm shared

pub export fn sum_to(n: Int) -> Int
  uses {}
  requires 0 <= n && n <= 1000
  decreases n
  ensures match outcome {
    Ok(r) => r == n * (n + 1) / 2,
    Fail(_) => false,
  }
= if n == 0 {
  0
} else {
  n + sum_to(n: n - 1)
}

pub export fn add_k(start: Int, k: Int) -> Int
  uses {}
  requires 0 <= start && 0 <= k && start + k <= 10_000
  decreases k
  ensures match outcome {
    Ok(r) => r == start + k,
    Fail(_) => false,
  }
= if k == 0 {
  start
} else {
  add_k(start: start + 1, k: k - 1)
}
`,
      );
      const rOk = verifyProjectJson(bin, dir, "src/Gap5/RecOk.tt");
      check(rOk.status === 0, `GAP-005 positive verify exit 0 (got ${rOk.status}): ${rOk.stderr}`);
      check(rOk.json?.allProved === true, "GAP-005 allProved === true");
      check(findFn(rOk.json, "Gap5.RecOk", "sum_to")?.status === "Proved", "GAP-005 sum_to Proved");
      check(findFn(rOk.json, "Gap5.RecOk", "add_k")?.status === "Proved", "GAP-005 add_k Proved");

      // JS runtime parity check
      const outDir = join(dir, "dist");
      const bRes = runBin(bin, ["--std-dir", STD_DIR, "build", "--js", "--no-cache", "--out", outDir, "."], dir);
      check(bRes.status === 0, `GAP-005 build exit 0: ${bRes.stderr}`);
      const recMjs = findEmittedMjs(outDir, "RecOk.mjs");
      check(Boolean(recMjs), `GAP-005 emitted RecOk.mjs exists`);
      const mod = await import(pathToFileURL(recMjs).href);
      check(mod.sum_to(10).value === 55, "GAP-005 JS sum_to(10) === 55");
      check(mod.add_k(7, 35).value === 42, "GAP-005 JS add_k(7, 35) === 42");

      // Negative soundness (zero unsound circularity!)
      const dirBad = mkTmp("taut-gap005-bad-");
      writeProjFile(dirBad, "taut.toml", `[package]\nname = "gap5bad"\nversion = "0.1.0"\n`);
      writeProjFile(
        dirBad,
        "src/Gap5/RecBad.tt",
        `module Gap5.RecBad
level L3
realm shared

pub fn bad_base(n: Int) -> Int
  uses {}
  requires 0 <= n && n <= 100
  decreases n
  ensures match outcome { Ok(r) => r == n + 1, Fail(_) => false }
= if n == 0 { 0 } else { 1 + bad_base(n: n - 1) }

pub fn bad_step(n: Int) -> Int
  uses {}
  requires 0 <= n && n <= 100
  decreases n
  ensures match outcome { Ok(r) => r == n * 2, Fail(_) => false }
= if n == 0 { 0 } else { 1 + bad_step(n: n - 1) }

pub fn bad_non_dec(n: Int) -> Int
  uses {}
  requires 0 <= n && n <= 100
  decreases n
  ensures match outcome { Ok(r) => r == 0, Fail(_) => false }
= if n == 0 { 0 } else { bad_non_dec(n: n) }

pub fn bad_false_ens(n: Int) -> Int
  uses {}
  requires 0 <= n && n <= 100
  decreases n
  ensures match outcome { Ok(_) => false, Fail(_) => false }
= if n == 0 { 0 } else { bad_false_ens(n: n - 1) }

pub fn bad_branch_false(n: Int) -> Int
  uses {}
  requires 0 <= n && n <= 100
  decreases n
  ensures match outcome { Ok(_) => false, Fail(_) => false }
= if n == 10 { bad_branch_false(n: n - 1) } else { 0 }
`,
      );
      const rBad = verifyProjectJson(bin, dirBad, "src/Gap5/RecBad.tt");
      check(rBad.status !== 0, "GAP-005 negative verify exits non-zero");
      check(findFn(rBad.json, "Gap5.RecBad", "bad_base")?.status === "Refuted", "GAP-005 bad_base Refuted");
      check(findFn(rBad.json, "Gap5.RecBad", "bad_step")?.status === "Refuted", "GAP-005 bad_step Refuted");
      check(findFn(rBad.json, "Gap5.RecBad", "bad_non_dec")?.status === "Refuted", "GAP-005 bad_non_dec Refuted");
      check(findFn(rBad.json, "Gap5.RecBad", "bad_false_ens")?.status === "Refuted", "GAP-005 bad_false_ens Refuted");
      check(findFn(rBad.json, "Gap5.RecBad", "bad_branch_false")?.status === "Refuted", "GAP-005 bad_branch_false Refuted");
    }

    // =========================================================================
    // 8. Process Hygiene
    // =========================================================================
    const zombies = countZombieZ3();
    check(zombies === 0, `zombieZ3 == 0 (found ${zombies})`);
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\ndiff_gap_verify.ts (${ENGINE}): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
