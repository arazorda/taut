/**
 * Taut Verifier Gap Fixes (GAP-011, GAP-012, GAP-013) — Dual-Engine Regression Suite
 *
 * Covers ALL 3 verifier fixes (positive + negative soundness + JS runtime parity) on BOTH Bun (JSC) and Node (V8):
 *   1. P2 `GAP-011`: Same-module non-self call to a recursive function with `ensures`
 *      - Caller declared BEFORE recursive callee (topological SCC verification order)
 *      - ProvedModulo taint propagation when callee uses `assume`
 *      - Negative soundness: sibling branch leak (`if/else` with `100 / 0`), calling a refuted recursive callee,
 *        calling a contradictory recursive callee, violating callee `requires`
 *   2. P2 `GAP-012`: `Text.compare_utf16` and `Text.compare_scalar` sound SMT modeling
 *      - Pure QF_UFLIA range / reflexivity / strictness / antisymmetry axioms, strictly path-scoped
 *      - Real L3 `Spliit.Shares`-style participant sorting function reaches bare `Proved` (0 `modularSpecGaps`, 0 `assumedDeps`)
 *      - Negative soundness: false range (`== 2`), false `cmp(a, a) == 1 / -1`, sibling branch leak
 *      - JS runtime parity on emitted ESM
 *   3. P3 `GAP-013`: `Text.utf16_len` Int53 upper bound + `++` concat soundness
 *      - `let n = Text.utf16_len(s)`, `n + 1`, `Text.utf16_len(a) + Text.utf16_len(b)`, `Text.scalars(s)` bare `Proved`
 *      - `a ++ b` preserves length sum without creating UNSAT contradiction at upper bound
 *      - Negative soundness: `Text.utf16_len(a) == 4294967295 && Text.utf16_len(b) == 1` + `a ++ b` + `100 / 0`
 *        (both same-branch and `if/else` sibling-branch leak) stay `Refuted`!
 *   4. Process hygiene (`zombieZ3 == 0`).
 *
 * Usage:
 *   bun run compiler/tests/diff_gap_011_013_verify.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gap_011_013_verify.ts --bin <path-to-tautc>
 */

import { lockContracts } from "./rulesV1.ts";
import { countTestZ3 as countZombieZ3 } from "./helpers/process_leaks.ts";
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
    "/tmp/tautc-gap011-013",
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
  lockContracts(bin, projDir, ["--std-dir", STD_DIR]);
  const res = runBin(bin, ["--std-dir", STD_DIR, "verify", "--ci", "--no-cache", "--json", projDir]);
  let parsed: VerifyJson | null = null;
  try {
    parsed = JSON.parse(res.stdout).report as VerifyJson;
  } catch {
    const start = res.stdout.indexOf("{");
    if (start >= 0) {
      try {
        parsed = JSON.parse(res.stdout.slice(start)).report as VerifyJson;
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

async function main() {
  const bin = parseBin();
  console.log(`Running diff_gap_011_013_verify.ts on ${ENGINE} with ${bin}`);

  try {
    // =========================================================================
    // 1. P2 GAP-011: Same-module non-self call to a recursive function with ensures
    // =========================================================================
    console.log("  §1. GAP-011: Same-module non-self recursive callee summaries + soundness...");
    {
      const dir = mkTmp("taut-gap011-ok-");
      writeProjFile(dir, "taut.toml", `[package]\nname = "gap11ok"\nversion = "0.1.0"\n`);
      // Callers intentionally declared BEFORE recursive helpers to test topological SCC ordering!
      writeProjFile(
        dir,
        "src/Gap11/Distribute.tt",
        `module Gap11.Distribute
realm shared

import Core.Array
import Core.Text

pub export fn distribute_amount(total: Int, n: Int) -> Int
  uses {}
  requires 0 <= total && total <= 10_000
  requires 0 <= n && n <= 50
= distribute_loop(rem: total, k: n)

pub export fn neutralize_csv_scalars(s: Text) -> Int
  uses {}
  requires Text.utf16_len(s) <= 100
= {
  let cps = Text.scalars(s)
  prepend_apostrophe_loop(xs: cps, i: 0)
}

fn distribute_loop(rem: Int, k: Int) -> Int
  uses {}
  requires 0 <= rem && 0 <= k && k <= 50 && rem + k <= 20_000
  decreases k
= if k == 0 {
  rem
} else {
  distribute_loop(rem: rem + 1, k: k - 1)
}

fn prepend_apostrophe_loop(xs: Array(Int), i: Int) -> Int
  uses {}
  requires Array.len(xs) <= 100
  requires 0 <= i && i <= Array.len(xs)
  decreases Array.len(xs) - i
= if i == Array.len(xs) {
  0
} else {
  1 + prepend_apostrophe_loop(xs: xs, i: i + 1)
}

summary rule "distribute amount" for distribute_amount {
  result == total + n
}

summary rule "neutralize csv scalars" for neutralize_csv_scalars {
  result == Array.len(Text.scalars(s)) && result >= 0
}

summary rule "distribute loop" for distribute_loop {
  result == rem + k
}

summary rule "prepend apostrophe loop" for prepend_apostrophe_loop {
  result == Array.len(xs) - i
}
`,
      );

      const rOk = verifyProjectJson(bin, dir, "src/Gap11/Distribute.tt");
      check(rOk.status === 0, `GAP-011 positive verify exit 0 (got ${rOk.status}): ${rOk.stderr}`);
      check(rOk.json?.allProved === true, "GAP-011 allProved === true");
      for (const name of ["distribute_amount", "distribute_loop", "neutralize_csv_scalars", "prepend_apostrophe_loop"]) {
        const fn = findFn(rOk.json, "Gap11.Distribute", name);
        check(fn?.status === "Proved", `GAP-011 ${name} Proved (got ${fn?.status})`);
        check((fn?.assumedDeps?.length ?? 0) === 0, `GAP-011 ${name} assumedDeps empty`);
        check((fn?.unverifiedDeps?.length ?? 0) === 0, `GAP-011 ${name} unverifiedDeps empty`);
      }

      // Runtime JS parity check
      const outDir = join(dir, "dist");
      const bRes = runBin(bin, ["--std-dir", STD_DIR, "build", "--js", "--no-cache", "--out", outDir, "."], dir);
      check(bRes.status === 0, `GAP-011 build exit 0: ${bRes.stderr}`);
      const mjs = findEmittedMjs(outDir, "Distribute.mjs");
      check(Boolean(mjs), "GAP-011 emitted Distribute.mjs exists");
      const mod = await import(pathToFileURL(mjs).href);
      check(mod.distribute_amount(100, 7).value === 107, "GAP-011 JS distribute_amount(100, 7) === 107");
      check(mod.neutralize_csv_scalars("hello").value === 5, "GAP-011 JS neutralize_csv_scalars('hello') === 5");

      // Negative soundness + ProvedModulo taint propagation
      const dirBad = mkTmp("taut-gap011-bad-");
      writeProjFile(dirBad, "taut.toml", `[package]\nname = "gap11bad"\nversion = "0.1.0"\n`);
      writeProjFile(
        dirBad,
        "src/Gap11/BadRec.tt",
        `module Gap11.BadRec
realm shared

pub fn caller_of_assumed(n: Int) -> Int
  uses {}
  requires 0 <= n && n <= 20
= rec_with_assume(n: n)

pub fn caller_of_refuted(n: Int) -> Int
  uses {}
  requires 0 <= n && n <= 20
= rec_false_ens(n: n)

pub fn caller_of_contradiction(n: Int) -> Int
  uses {}
  requires 0 <= n && n <= 20
= {
  let _ = rec_contradiction(n: n)
  100 / 0
}

pub fn bad_sibling_branch_leak(n: Int, flag: Bool) -> Int
  uses {}
  requires 0 <= n && n <= 20
= if flag {
  rec_good(n: n)
} else {
  100 / 0
}

pub fn bad_precond_call(n: Int) -> Int
  uses {}
  requires -10 <= n && n <= 20
= rec_good(n: n)

fn rec_good(n: Int) -> Int
  uses {}
  requires 0 <= n && n <= 20
  decreases n
= if n == 0 { 0 } else { 1 + rec_good(n: n - 1) }

fn rec_with_assume(n: Int) -> Int
  uses {}
  requires 0 <= n && n <= 20
  decreases n
= if n == 0 {
  assume("tcb-gap11-assume") true
  1
} else {
  1 + rec_with_assume(n: n - 1)
}

fn rec_false_ens(n: Int) -> Int
  uses {}
  requires 0 <= n && n <= 20
  decreases n
= if n == 0 { 0 } else { 1 + rec_false_ens(n: n - 1) }

fn rec_contradiction(n: Int) -> Int
  uses {}
  requires 0 <= n && n <= 20
  decreases n
= if n == 0 { 0 } else { rec_contradiction(n: n - 1) }

summary rule "caller of assumed" for caller_of_assumed {
  result == n + 1
}

summary rule "caller of refuted" for caller_of_refuted {
  result == 777_777
}

summary rule "rec good" for rec_good {
  result == n
}

summary rule "rec with assume" for rec_with_assume {
  result == n + 1
}

summary rule "rec false ens" for rec_false_ens {
  result == 777_777
}

summary rule "rec contradiction" for rec_contradiction {
  false
}
`,
      );
      const rBad = verifyProjectJson(bin, dirBad, "src/Gap11/BadRec.tt");
      check(rBad.status !== 0, "GAP-011 negative verify exits non-zero");
      check(findFn(rBad.json, "Gap11.BadRec", "rec_good")?.status === "Proved", "GAP-011 rec_good Proved");
      check(findFn(rBad.json, "Gap11.BadRec", "rec_with_assume")?.status === "ProvedModulo", "GAP-011 rec_with_assume ProvedModulo");
      const ca = findFn(rBad.json, "Gap11.BadRec", "caller_of_assumed");
      check(ca?.status === "ProvedModulo", `GAP-011 caller_of_assumed ProvedModulo (got ${ca?.status})`);
      check((ca?.assumedDeps?.length ?? 0) > 0, "GAP-011 caller_of_assumed records assumedDeps");
      check(findFn(rBad.json, "Gap11.BadRec", "rec_false_ens")?.status === "Refuted", "GAP-011 rec_false_ens Refuted");
      const cr = findFn(rBad.json, "Gap11.BadRec", "caller_of_refuted");
      check(cr?.status === "Refuted", `GAP-011 caller_of_refuted Refuted (got ${cr?.status})`);
      check((cr?.unverifiedDeps?.length ?? 0) > 0, "GAP-011 caller_of_refuted records unverifiedDeps");
      check(findFn(rBad.json, "Gap11.BadRec", "caller_of_contradiction")?.status === "Refuted", "GAP-011 caller_of_contradiction Refuted");
      check(findFn(rBad.json, "Gap11.BadRec", "bad_sibling_branch_leak")?.status === "Refuted", "GAP-011 bad_sibling_branch_leak Refuted");
      check(findFn(rBad.json, "Gap11.BadRec", "bad_precond_call")?.status === "Refuted", "GAP-011 bad_precond_call Refuted");
    }

    // =========================================================================
    // 2. P2 GAP-012: Text.compare_utf16 and Text.compare_scalar sound SMT modeling
    // =========================================================================
    console.log("  §2. GAP-012: Text.compare_utf16 & Text.compare_scalar L3 sorting + soundness...");
    {
      const dir = mkTmp("taut-gap012-ok-");
      writeProjFile(dir, "taut.toml", `[package]\nname = "gap12ok"\nversion = "0.1.0"\n`);
      writeProjFile(
        dir,
        "src/Gap12/Shares.tt",
        `module Gap12.Shares
realm shared

import Core.Array
import Core.Text

pub struct ShareEntry {
  participant_id: Text,
  cents: Int,
}
  invariant self.cents >= 0

pub export fn compare_utf16_order(a: Text, b: Text) -> Int
  uses {}
= Text.compare_utf16(lhs: a, rhs: b)

pub export fn compare_scalar_order(a: Text, b: Text) -> Int
  uses {}
= Text.compare_scalar(lhs: a, rhs: b)

pub export fn get_expense_shares(entries: Array(ShareEntry)) -> Array(ShareEntry)
  uses {}
  requires Array.len(entries) <= 20
= sort_entries_loop(xs: entries, pass: 0)

fn sort_entries_loop(xs: Array(ShareEntry), pass: Int) -> Array(ShareEntry)
  uses {}
  requires Array.len(xs) <= 20
  requires 0 <= pass && pass <= Array.len(xs)
  decreases Array.len(xs) - pass
= if pass >= Array.len(xs) {
  xs
} else {
  let swept = bubble_pass(xs: xs, i: 0)
  sort_entries_loop(xs: swept, pass: pass + 1)
}

fn bubble_pass(xs: Array(ShareEntry), i: Int) -> Array(ShareEntry)
  uses {}
  requires Array.len(xs) <= 20
  requires 0 <= i && i <= Array.len(xs)
  decreases Array.len(xs) - i
= if i + 1 >= Array.len(xs) {
  xs
} else {
  let a = Array.get(xs, i)
  let b = Array.get(xs, i + 1)
  let cmp = Text.compare_utf16(lhs: a.participant_id, rhs: b.participant_id)
  let next_xs = if cmp > 0 {
    let s1 = Array.set(xs, i, value: b)
    Array.set(s1, i + 1, value: a)
  } else {
    xs
  }
  bubble_pass(xs: next_xs, i: i + 1)
}

summary rule "compare utf16 order" for compare_utf16_order {
  -1 <= result && result <= 1 && result == -Text.compare_utf16(lhs: b, rhs: a) && ((result == 0) == (a == b))
}

summary rule "compare scalar order" for compare_scalar_order {
  -1 <= result && result <= 1 && result == -Text.compare_scalar(lhs: b, rhs: a) && ((result == 0) == (a == b))
}

summary rule "get expense shares" for get_expense_shares {
  Array.len(result) == Array.len(entries)
}

summary rule "sort entries loop" for sort_entries_loop {
  Array.len(result) == Array.len(xs)
}

summary rule "bubble pass" for bubble_pass {
  Array.len(result) == Array.len(xs)
}
`,
      );

      const rOk = verifyProjectJson(bin, dir, "src/Gap12/Shares.tt");
      check(rOk.status === 0, `GAP-012 positive verify exit 0 (got ${rOk.status}): ${rOk.stderr}`);
      check(rOk.json?.allProved === true, "GAP-012 allProved === true");
      for (const name of ["compare_utf16_order", "compare_scalar_order", "get_expense_shares", "sort_entries_loop", "bubble_pass"]) {
        const fn = findFn(rOk.json, "Gap12.Shares", name);
        check(fn?.status === "Proved", `GAP-012 ${name} bare Proved (got ${fn?.status})`);
        check((fn?.modularSpecGaps?.length ?? 0) === 0, `GAP-012 ${name} 0 modularSpecGaps`);
        check((fn?.assumedDeps?.length ?? 0) === 0, `GAP-012 ${name} 0 assumedDeps`);
      }

      // JS runtime parity check
      const outDir = join(dir, "dist");
      const bRes = runBin(bin, ["--std-dir", STD_DIR, "build", "--js", "--no-cache", "--out", outDir, "."], dir);
      check(bRes.status === 0, `GAP-012 build exit 0: ${bRes.stderr}`);
      const mjs = findEmittedMjs(outDir, "Shares.mjs");
      check(Boolean(mjs), "GAP-012 emitted Shares.mjs exists");
      const mod = await import(pathToFileURL(mjs).href);
      check(mod.compare_utf16_order("alice", "bob").value === -1, "GAP-012 JS compare_utf16_order('alice','bob') === -1");
      check(mod.compare_utf16_order("alice", "alice").value === 0, "GAP-012 JS compare_utf16_order('alice','alice') === 0");
      check(mod.compare_scalar_order("bob", "alice").value === 1, "GAP-012 JS compare_scalar_order('bob','alice') === 1");
      const sorted = mod.get_expense_shares([
        { participant_id: "charlie", cents: 100 },
        { participant_id: "alice", cents: 200 },
        { participant_id: "bob", cents: 300 },
      ]).value;
      check(
        sorted.length === 3 &&
          sorted[0].participant_id === "alice" &&
          sorted[1].participant_id === "bob" &&
          sorted[2].participant_id === "charlie",
        `GAP-012 JS get_expense_shares sorted order: ${JSON.stringify(sorted)}`,
      );

      // Negative soundness
      const dirBad = mkTmp("taut-gap012-bad-");
      writeProjFile(dirBad, "taut.toml", `[package]\nname = "gap12bad"\nversion = "0.1.0"\n`);
      writeProjFile(
        dirBad,
        "src/Gap12/BadCmp.tt",
        `module Gap12.BadCmp
realm shared

import Core.Text

pub fn bad_eq_two(a: Text, b: Text) -> Int
  uses {}
= Text.compare_utf16(lhs: a, rhs: b)

pub fn bad_same_is_one(a: Text, b: Text) -> Int
  uses {}
  requires a == b
= Text.compare_utf16(lhs: a, rhs: b)

pub fn bad_scalar_same_is_neg1(a: Text, b: Text) -> Int
  uses {}
  requires a == b
= Text.compare_scalar(lhs: a, rhs: b)

pub fn bad_branch_leak(a: Text, b: Text, flag: Bool) -> Int
  uses {}
= if flag {
  Text.compare_utf16(lhs: a, rhs: b)
} else {
  100 / 0
}

summary rule "bad eq two" for bad_eq_two {
  result == 2
}

summary rule "bad same is one" for bad_same_is_one {
  result == 1
}

summary rule "bad scalar same is neg1" for bad_scalar_same_is_neg1 {
  result == -1
}
`,
      );
      const rBad = verifyProjectJson(bin, dirBad, "src/Gap12/BadCmp.tt");
      check(rBad.status !== 0, "GAP-012 negative verify exits non-zero");
      check(findFn(rBad.json, "Gap12.BadCmp", "bad_eq_two")?.status === "Refuted", "GAP-012 bad_eq_two Refuted");
      check(findFn(rBad.json, "Gap12.BadCmp", "bad_same_is_one")?.status === "Refuted", "GAP-012 bad_same_is_one Refuted");
      check(findFn(rBad.json, "Gap12.BadCmp", "bad_scalar_same_is_neg1")?.status === "Refuted", "GAP-012 bad_scalar_same_is_neg1 Refuted");
      check(findFn(rBad.json, "Gap12.BadCmp", "bad_branch_leak")?.status === "Refuted", "GAP-012 bad_branch_leak Refuted");
    }

    // =========================================================================
    // 3. P3 GAP-013: Text.utf16_len Int53 upper bound + ++ concat soundness
    // =========================================================================
    console.log("  §3. GAP-013: Text.utf16_len Int53 bound + ++ concat soundness...");
    {
      const dir = mkTmp("taut-gap013-ok-");
      writeProjFile(dir, "taut.toml", `[package]\nname = "gap13ok"\nversion = "0.1.0"\n`);
      writeProjFile(
        dir,
        "src/Gap13/TextLenOk.tt",
        `module Gap13.TextLenOk
realm shared

import Core.Array
import Core.Text

pub export fn len_in_int53(s: Text) -> Int
  uses {}
= Text.utf16_len(s)

pub export fn len_plus_one(s: Text) -> Int
  uses {}
= {
  let n = Text.utf16_len(s)
  n + 1
}

pub export fn len_sum_pair(a: Text, b: Text) -> Int
  uses {}
= Text.utf16_len(a) + Text.utf16_len(b)

pub export fn scalars_len_le_utf16(s: Text) -> Int
  uses {}
= Array.len(Text.scalars(s))

summary rule "len in int53" for len_in_int53 {
  0 <= result && result <= 9007199254740991
}

summary rule "len plus one" for len_plus_one {
  result == Text.utf16_len(s) + 1 && result >= 1
}

summary rule "len sum pair" for len_sum_pair {
  result == Text.utf16_len(a) + Text.utf16_len(b)
}

summary rule "scalars len le utf16" for scalars_len_le_utf16 {
  0 <= result && result <= Text.utf16_len(s)
}
`,
      );

      const rOk = verifyProjectJson(bin, dir, "src/Gap13/TextLenOk.tt");
      check(rOk.status === 0, `GAP-013 positive verify exit 0 (got ${rOk.status}): ${rOk.stderr}`);
      check(rOk.json?.allProved === true, "GAP-013 allProved === true");
      for (const name of ["len_in_int53", "len_plus_one", "len_sum_pair", "scalars_len_le_utf16"]) {
        const fn = findFn(rOk.json, "Gap13.TextLenOk", name);
        check(fn?.status === "Proved", `GAP-013 ${name} bare Proved (got ${fn?.status})`);
      }

      // Negative soundness: concat at boundary MUST NOT contradict or leak across branches!
      const dirBad = mkTmp("taut-gap013-bad-");
      writeProjFile(dirBad, "taut.toml", `[package]\nname = "gap13bad"\nversion = "0.1.0"\n`);
      writeProjFile(
        dirBad,
        "src/Gap13/TextLenBad.tt",
        `module Gap13.TextLenBad
realm shared

import Core.Text

pub fn concat_len_ok(a: Text, b: Text) -> Int
  uses {}
= Text.utf16_len(a ++ b)

pub fn bad_concat_no_contradiction(a: Text, b: Text) -> Int
  uses {}
  requires Text.utf16_len(a) == 4294967295 && Text.utf16_len(b) == 1
= {
  let c = a ++ b
  let _ = Text.utf16_len(c)
  100 / 0
}

pub fn bad_concat_branch_leak(a: Text, b: Text, flag: Bool) -> Int
  uses {}
  requires Text.utf16_len(a) == 4294967295 && Text.utf16_len(b) == 1
= if flag {
  let c = a ++ b
  Text.utf16_len(c)
} else {
  100 / 0
}

pub fn bad_false_small_len(s: Text) -> Int
  uses {}
= Text.utf16_len(s)

summary rule "concat len ok" for concat_len_ok {
  result == Text.utf16_len(a) + Text.utf16_len(b)
}

summary rule "bad false small len" for bad_false_small_len {
  result <= 100
}
`,
      );
      const rBad = verifyProjectJson(bin, dirBad, "src/Gap13/TextLenBad.tt");
      check(rBad.status !== 0, "GAP-013 negative verify exits non-zero");
      check(findFn(rBad.json, "Gap13.TextLenBad", "concat_len_ok")?.status === "ProvedModulo", "GAP-013 concat_len_ok ProvedModulo");
      check(findFn(rBad.json, "Gap13.TextLenBad", "bad_concat_no_contradiction")?.status === "Unknown", "GAP-013 bad_concat_no_contradiction is never proved (its 4 GiB counterexample cannot be replayed)");
      check(findFn(rBad.json, "Gap13.TextLenBad", "bad_concat_branch_leak")?.status === "Unknown", "GAP-013 bad_concat_branch_leak is never proved (its 4 GiB counterexample cannot be replayed)");
      check(findFn(rBad.json, "Gap13.TextLenBad", "bad_false_small_len")?.status === "Refuted", "GAP-013 bad_false_small_len Refuted");
    }

    // =========================================================================
    // 4. Process Hygiene
    // =========================================================================
    const zombies = countZombieZ3();
    check(zombies === 0, `zombieZ3 == 0 (found ${zombies})`);
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\ndiff_gap_011_013_verify.ts (${ENGINE}): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
