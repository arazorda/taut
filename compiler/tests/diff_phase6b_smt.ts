/**
 * Taut Phase 6B Track 3 — P1 & Core.Map/Core.Set SMT Models, Array.get Invariant Closure
 * & Anti-Gaming Differential Verification Suite (`diff_phase6b_smt.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_phase6b_smt.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6b_smt.ts --bin <path-to-tautc>
 */

import { countTestZ3 as countLiveZ3 } from "./helpers/process_leaks.ts";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

interface CmdResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface VcJson {
  id: string;
  kind: string;
  passed: boolean;
  dischargedBy: string;
}

interface FnVerifyJson {
  fnName: string;
  status: string;
  vacuity: { passed: boolean };
  okReachable: { passed: boolean };
  determinacy: { status: string; differences: string[] };
  assumedDeps: string[];
  unverifiedDeps: string[];
  vcs: VcJson[];
}

interface ModVerifyJson {
  module: string;
  allProved: boolean;
  functions: FnVerifyJson[];
}

interface ProjectVerifyJson {
  allProved: boolean;
  z3Version: string;
  modules: ModVerifyJson[];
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
  let bin = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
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

function verifyProject(bin: string, projDir: string, extraArgs: string[] = []): ProjectVerifyJson {
  const lock = runBin(bin, ["lock", "--contracts", "--json", projDir]);
  assert(lock.status === 0, `Policy generation failed: ${lock.stdout} ${lock.stderr}`);
  const r = runBin(bin, ["verify", "--no-cache", "--json", ...extraArgs, projDir]);
  const raw = r.stdout.trim();
  assert(raw.length > 0, `tautc verify returned empty stdout (status=${r.status}, stderr=${r.stderr})`);
  const result = JSON.parse(raw);
  assert(result.report, `Missing verification report: ${raw.slice(0, 500)}`);
  assert(!result.ok && r.status !== 0, "Each negative fixture must fail strict verification");
  return result.report as ProjectVerifyJson;
}

function checkRefuted(f: FnVerifyJson, kind: string) {
  const failures = f.vcs.filter((vc) => !vc.passed);
  check(
    f.vacuity.passed && f.status === "Refuted" && failures.some((vc) => vc.kind === kind),
    `${f.fnName} must be Refuted by a replayed ${kind} counterexample, got ${f.status} ${JSON.stringify(failures)}`,
  );
}

function findFn(j: ProjectVerifyJson, modName: string, fnName: string): FnVerifyJson {
  const m = j.modules.find((mm) => mm.module === modName);
  assert(m !== undefined, `missing module ${modName} in verify report (z3Version=${j.z3Version})`);
  const f = m.functions.find((ff) => ff.fnName === fnName);
  assert(f !== undefined, `missing fn ${modName}.${fnName} in verify report`);
  return f;
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`=== Phase 6B Track 3 SMT Models, Array.get Closure & Anti-Gaming Suite (${engine}, bin=${bin}) ===`);

  const z3Before = countLiveZ3();
  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  try {
    // -------------------------------------------------------------------------
    // §1. Array.get & xs[i] Element-Domain / Struct / Opaque Invariant Closure
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p6b_arrget_");
      writeProjFile(
        proj,
        "src/App/ArrGet.tt",
        `module App.ArrGet
realm shared

import Core.Array
import Core.Text

pub domain Positive = Int in 1..=1000

pub struct Interval {
  lo: Int,
  hi: Int,
}
  invariant self.lo <= self.hi

pub opaque type PosInt = Int
  invariant self >= 1

pub fn pos_get_safe_div(xs: Array(Positive), i: Int) -> Bool
  requires i >= 0
  requires i < Array.len(xs)
= 100 / Array.get(xs, i) >= 0

pub fn pos_index_bounds(xs: Array(Positive), i: Int) -> Positive
  requires i >= 0
  requires i < Array.len(xs)
= xs[i]

pub fn struct_get_inv(xs: Array(Interval), i: Int) -> Bool
  requires i >= 0
  requires i < Array.len(xs)
= {
  let iv = Array.get(xs, i)
  iv.lo <= iv.hi
}

pub fn opaque_get_inv(xs: Array(PosInt), i: Int) -> Bool
  requires i >= 0
  requires i < Array.len(xs)
= {
  let one: PosInt = 1
  Array.get(xs, i) >= one
}

pub fn nested_pos_get(xss: Array(Array(Positive)), i: Int, j: Int) -> Positive
  requires i >= 0 && i < Array.len(xss)
  requires j >= 0 && j < Array.len(Array.get(xss, i))
= Array.get(Array.get(xss, i), j)

pub fn bad_pos_claim(xs: Array(Positive), i: Int) -> Positive
  requires i >= 0
  requires i < Array.len(xs)
= Array.get(xs, i)

pub fn bad_struct_claim(xs: Array(Interval), i: Int) -> Bool
  requires i >= 0
  requires i < Array.len(xs)
= {
  let iv = Array.get(xs, i)
  iv.lo < iv.hi
}

pub fn bad_unguarded_get(xs: Array(Positive), i: Int) -> Positive
= Array.get(xs, i)

summary rule "pos get safe div" for pos_get_safe_div {
  result == true
}

summary rule "pos index bounds" for pos_index_bounds {
  result >= 1 && result <= 1000
}

summary rule "struct get inv" for struct_get_inv {
  result == true
}

summary rule "opaque get inv" for opaque_get_inv {
  result == true
}

summary rule "nested pos get" for nested_pos_get {
  result >= 1
}

summary rule "bad pos claim" for bad_pos_claim {
  result >= 2
}

summary rule "bad struct claim" for bad_struct_claim {
  result == true
}
`,
      );
      const j = verifyProject(bin, proj, ["--ci"]);
      for (const okFn of ["pos_get_safe_div", "pos_index_bounds", "struct_get_inv", "opaque_get_inv", "nested_pos_get"]) {
        const f = findFn(j, "App.ArrGet", okFn);
        check(f.status === "Proved" && f.assumedDeps.length === 0, `§1 ${okFn} must be bare Proved (got ${f.status}, deps=${JSON.stringify(f.assumedDeps)})`);
      }
      for (const badFn of ["bad_pos_claim", "bad_struct_claim", "bad_unguarded_get"]) {
        const f = findFn(j, "App.ArrGet", badFn);
        check(f.status === "Refuted", `§1 ${badFn} must be Refuted (got ${f.status})`);
      }
      console.log(`  [§1] Array.get element domain/struct/opaque invariant closure (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. P1 QF_LIA/QF_DT (bare Proved) & CollectionLemma (ProvedModulo) + Anti-Gaming
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p6b_p1_");
      writeProjFile(
        proj,
        "src/App/P1.tt",
        `module App.P1
realm shared

import Core.Option
import Core.Int
import Core.Text
import Core.Array

pub domain Positive = Int in 1..=1000

-- Bare Proved QF_LIA/QF_DT
pub fn int_abs_law(x: Int) -> Int
= Int.abs(x)

pub fn int_minmax_law(a: Int, b: Int) -> Bool
  requires a >= -500 && a <= 500
  requires b >= -500 && b <= 500
= Int.min(a, b) <= Int.max(a, b) && Int.min(a, b) + Int.max(a, b) == a + b

pub fn int_clamp_law(x: Int, lo: Int, hi: Int) -> Int
  requires lo <= hi
= Int.clamp(x, lo: lo, hi: hi)

pub fn int_clamp_unguarded(x: Int, lo: Int, hi: Int) -> Int
= Int.clamp(x, lo: lo, hi: hi)

pub fn int_clamp_inverted(x: Int) -> Int
= Int.clamp(x, lo: 10, hi: 5)

pub fn arr_first_last(xs: Array(Positive)) -> Bool
= {
  let a = match Array.first(xs) { Option.Some(v) => v >= 1, Option.None => Array.len(xs) == 0 }
  let b = match Array.last(xs) { Option.Some(v) => v >= 1, Option.None => Array.len(xs) == 0 }
  a && b
}

pub fn arr_take_drop_sum(xs: Array(Int), n: Int) -> Bool
= Array.len(Array.take(xs, n)) + Array.len(Array.drop(xs, n)) == Array.len(xs)

-- CollectionLemma(tcb_id) -> ProvedModulo
pub fn text_concat_len(a: Text, b: Text) -> Text
= a ++ b

pub fn text_concat_false(a: Text, b: Text) -> Text
= a ++ b

pub fn text_trim_shrink(s: Text) -> Bool
= Text.utf16_len(Text.trim(s)) <= Text.utf16_len(s)

pub fn text_slice_shrink(s: Text, lo: Int, hi: Int) -> Bool
= match Text.slice_utf16(s, start_utf16: lo, end_utf16: hi) {
  Option.Some(sub) => Text.utf16_len(sub) <= Text.utf16_len(s),
  Option.None => true,
}

pub fn text_trim_false(s: Text) -> Bool
= Text.utf16_len(Text.trim(s)) < Text.utf16_len(s)

pub fn rem_euclid_range(x: Int, d: Int) -> Int
  requires d != 0
= Int.rem_euclid(lhs: x, rhs: d)

pub fn rem_euclid_false_neg(x: Int, d: Int) -> Int
  requires d != 0
= Int.rem_euclid(lhs: x, rhs: d)

pub fn arr_filter_props(xs: Array(Int)) -> Array(Int)
= Array.filter(xs, fn(x) => x > 0)

pub fn arr_filter_false_len(xs: Array(Int)) -> Array(Int)
= Array.filter(xs, fn(x) => x > 0)

pub fn arr_filter_unsafe_div(xs: Array(Int)) -> Array(Int)
= Array.filter(xs, fn(x) => 100 / x > 0)

pub fn arr_any_unsafe_div(xs: Array(Int)) -> Bool
= Array.any(xs, fn(x) => 100 / x > 0)

pub fn arr_find_unsafe_div(xs: Array(Int)) -> Option.Option(Int)
= Array.find(xs, fn(x) => 100 / x > 0)

pub fn arr_all_unsafe_div(xs: Array(Int)) -> Bool
= Array.all(xs, fn(x) => 100 / x > 0)

pub fn arr_count_unsafe_div(xs: Array(Int)) -> Int
= Array.count_by(xs, fn(x) => 100 / x > 0)

pub fn arr_reverse_sum_len(xs: Array(Int)) -> Array(Int)
= Array.reverse(xs)

pub fn arr_sort_sum_len(xs: Array(Int)) -> Array(Int)
= Array.sort_by(xs, fn(x) => x)

pub fn arr_sort_unsafe_div(xs: Array(Int)) -> Array(Int)
= Array.sort_by(xs, fn(x) => 100 / x)

pub fn text_uninterp_split(s: Text) -> Array(Text) = Text.split(s, sep: ",")
pub fn text_uninterp_contains(s: Text) -> Bool = Text.contains(s, sub: "x")
pub fn text_uninterp_replace(s: Text) -> Text = Text.replace_all(s, from: "a", to: "b")
pub fn text_uninterp_lower(s: Text) -> Text = Text.to_lower_ascii(s)
pub fn text_uninterp_parse(s: Text) -> Option.Option(Int) = Int.parse(s)

summary rule "int abs law" for int_abs_law {
  result >= 0 && (result == x || result == 0 - x)
}

summary rule "int minmax law" for int_minmax_law {
  result == true
}

summary rule "int clamp law" for int_clamp_law {
  result >= lo && result <= hi
}

summary rule "arr first last" for arr_first_last {
  result == true
}

summary rule "arr take drop sum" for arr_take_drop_sum {
  result == true
}

summary rule "text concat len" for text_concat_len {
  Text.utf16_len(result) == Text.utf16_len(a) + Text.utf16_len(b)
}

summary rule "text concat false" for text_concat_false {
  Text.utf16_len(result) == Text.utf16_len(a)
}

summary rule "text trim shrink" for text_trim_shrink {
  result == true
}

summary rule "text slice shrink" for text_slice_shrink {
  result == true
}

summary rule "text trim false" for text_trim_false {
  result == true
}

summary rule "rem euclid range" for rem_euclid_range {
  result >= 0 && result < Int.abs(d)
}

summary rule "rem euclid false neg" for rem_euclid_false_neg {
  result < 0
}

summary rule "arr filter props" for arr_filter_props {
  Array.len(result) <= Array.len(xs) && Array.all(result, fn(x) => x > 0)
}

summary rule "arr filter false len" for arr_filter_false_len {
  Array.len(result) == Array.len(xs)
}

summary rule "arr reverse sum len" for arr_reverse_sum_len {
  Array.len(result) == Array.len(xs)
      && Array.sum_by(result, fn(x) => x) == Array.sum_by(xs, fn(x) => x)
}

summary rule "arr sort sum len" for arr_sort_sum_len {
  Array.len(result) == Array.len(xs)
      && Array.sum_by(result, fn(x) => x) == Array.sum_by(xs, fn(x) => x)
}
`,
      );
      const j = verifyProject(bin, proj, ["--ci"]);
      for (const bareFn of ["int_abs_law", "int_minmax_law", "int_clamp_law", "arr_first_last", "arr_take_drop_sum"]) {
        const f = findFn(j, "App.P1", bareFn);
        check(f.status === "Proved" && f.assumedDeps.length === 0, `§2 ${bareFn} must be bare Proved (got ${f.status}, deps=${JSON.stringify(f.assumedDeps)})`);
      }
      const moduloExpect: Array<[string, string]> = [
        ["text_concat_len", "tcb:text-concat-len"],
        ["text_trim_shrink", "tcb:text-shrink-len"],
        ["text_slice_shrink", "tcb:text-shrink-len"],
        ["rem_euclid_range", "tcb:int-rem-euclid"],
        ["arr_filter_props", "tcb:array-filter"],
        ["arr_reverse_sum_len", "tcb:array-perm"],
        ["arr_sort_sum_len", "tcb:array-perm"],
      ];
      for (const [fnName, tcbId] of moduloExpect) {
        const f = findFn(j, "App.P1", fnName);
        check(
          f.status === "ProvedModulo" && f.assumedDeps.includes(tcbId),
          `§2 ${fnName} must be ProvedModulo with ${tcbId} (got ${f.status}, deps=${JSON.stringify(f.assumedDeps)})`,
        );
      }
      for (const badFn of ["text_trim_false", "rem_euclid_false_neg"]) {
        const f = findFn(j, "App.P1", badFn);
        check(f.status === "Refuted", `§2 ${badFn} must be Refuted (got ${f.status})`);
      }
      for (const name of ["int_clamp_unguarded", "int_clamp_inverted"]) {
        checkRefuted(findFn(j, "App.P1", name), "CalleePrecondition");
      }
      for (const name of ["text_concat_false", "arr_filter_false_len"]) {
        checkRefuted(findFn(j, "App.P1", name), "Ensures");
      }
      for (const op of ["filter", "any", "find", "all", "count", "sort"]) {
        checkRefuted(findFn(j, "App.P1", `arr_${op}_unsafe_div`), "DivByZero");
      }
      for (const unkFn of [
        "text_uninterp_split",
        "text_uninterp_contains",
        "text_uninterp_replace",
        "text_uninterp_lower",
        "text_uninterp_parse",
      ]) {
        const f = findFn(j, "App.P1", unkFn);
        check(f.status === "Unknown", `§2 ${unkFn} must be Unknown (got ${f.status})`);
      }
      console.log(`  [§2] P1 QF_LIA/QF_DT & CollectionLemma(tcb_id) + anti-gaming (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. Core.Map & Core.Set SMT Models + Cardinality Vacuity & default_V Anti-Gaming
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p6b_mapset_");
      writeProjFile(
        proj,
        "src/App/MapSet.tt",
        `module App.MapSet
realm shared

import Core.Option
import Core.Map
import Core.Set

pub domain Positive = Int in 1..=1000

pub fn map_insert_get_hit_miss(m: Map.Map(Int, Int), k1: Int, k2: Int, v: Int) -> Bool
  requires k1 != k2
  requires Map.contains(m, key: k1) || Map.size(m) < 9_007_199_254_740_991
= {
  let m1 = Map.insert(m, key: k1, value: v)
  let h = match Map.get(m1, key: k1) { Option.Some(x) => x == v, Option.None => false }
  let ms = Map.get(m1, key: k2) == Map.get(m, key: k2)
  h && ms
}

pub fn map_insert_remove_size(m: Map.Map(Int, Int), k: Int, v: Int) -> Bool
  requires !Map.contains(m, key: k)
  requires Map.size(m) < 9_007_199_254_740_991
= {
  let m1 = Map.insert(m, key: k, value: v)
  let m2 = Map.remove(m1, key: k)
  Map.size(m1) == Map.size(m) + 1
    && Map.size(m2) == Map.size(m)
    && !Map.contains(m2, key: k)
}

pub fn map_canonical_empty_order(k1: Int, k2: Int, v1: Int, v2: Int) -> Map.Map(Int, Int)
  requires k1 != k2
= {
  let e: Map.Map(Int, Int) = Map.empty()
  Map.insert(Map.insert(e, key: k1, value: v1), key: k2, value: v2)
}

pub fn map_pos_guarded_inv_ok(m: Map.Map(Int, Positive), k: Int) -> Bool
= match Map.get(m, key: k) {
  Option.Some(v) => 100 / v >= 0,
  Option.None => true,
}

-- Anti-gaming #1: Cardinality vacuity attack (concrete keys + symbolic distinct keys)
pub fn attack_map_vacuity_1_2(m: Map.Map(Int, Int)) -> Int
  requires Map.size(m) == 1
  requires Map.contains(m, key: 1)
  requires Map.contains(m, key: 2)
= {
  let _ = Map.remove(m, key: 1)
  0
}

pub fn attack_map_vacuity_sym(m: Map.Map(Int, Int), k1: Int, k2: Int) -> Int
  requires k1 != k2
  requires Map.size(m) == 1
  requires Map.contains(m, key: k1)
  requires Map.contains(m, key: k2)
= 0

pub fn attack_map_valid_refutes_false(m: Map.Map(Int, Int)) -> Int
  requires Map.size(m) == 2
  requires Map.contains(m, key: 1)
  requires Map.contains(m, key: 2)
= {
  let _ = Map.remove(m, key: 1)
  0
}

-- Anti-gaming #2: Map(Int, Positive) empty/removed absent-key default_V = 0
pub fn attack_empty_pos_0_gt_0(k: Int) -> Bool
= {
  let m: Map.Map(Int, Positive) = Map.empty()
  Map.contains(m, key: k)
}

pub fn attack_empty_pos_false(k: Int) -> Bool
= {
  let m: Map.Map(Int, Positive) = Map.empty()
  match Map.get(m, key: k) {
    Option.Some(_) => true,
    Option.None => false,
  }
}

pub fn attack_map_size_false(m: Map.Map(Int, Int), k: Int, v: Int) -> Map.Map(Int, Int)
= Map.insert(m, key: k, value: v)

pub fn attack_map_filter_div0(m: Map.Map(Int, Int)) -> Map.Map(Int, Int)
= Map.filter(m, pred: fn(k, v) => 100 / v > 0)

pub fn attack_map_values_domain(m: Map.Map(Int, Positive)) -> Map.Map(Int, Positive)
= Map.map_values(m, f: fn(_k, v) => v - 1000)

pub fn attack_map_values_zero_exploit(m: Map.Map(Int, Positive), k: Int) -> Bool
  requires Map.contains(m, key: k)
= {
  let m2: Map.Map(Int, Positive) = Map.map_values(m, f: fn(_k, v) => v - v)
  match Map.get(m2, key: k) {
    Option.None => true,
    Option.Some(v) => v > 0,
  }
}

pub fn map_values_pos_ok(m: Map.Map(Int, Positive)) -> Map.Map(Int, Positive)
= Map.map_values(m, f: fn(_k, v) => if v < 1000 { v + 1 } else { v })

-- Symmetric Core.Set(k)
pub fn set_order_det(k1: Int, k2: Int) -> Set.Set(Int)
= {
  let e: Set.Set(Int) = Set.empty()
  Set.insert(Set.insert(e, value: k1), value: k2)
}

pub fn set_union_ok(a: Set.Set(Int), b: Set.Set(Int), k: Int) -> Bool
  requires Set.contains(a, value: k)
  requires Set.size(a) + Set.size(b) <= 9_007_199_254_740_991
= Set.contains(Set.union(a, other: b), value: k)

pub fn attack_set_vacuity_1_2(s: Set.Set(Int)) -> Int
  requires Set.size(s) == 1
  requires Set.contains(s, value: 1)
  requires Set.contains(s, value: 2)
= 0

pub fn attack_set_size_false(s: Set.Set(Int), k: Int) -> Set.Set(Int)
= Set.insert(s, value: k)

summary rule "map insert get hit miss" for map_insert_get_hit_miss {
  result == true
}

summary rule "map insert remove size" for map_insert_remove_size {
  result == true
}

summary rule "map canonical empty order" for map_canonical_empty_order {
  result == Map.insert(Map.insert(Map.empty(), key: k2, value: v2), key: k1, value: v1)
}

summary rule "map pos guarded inv ok" for map_pos_guarded_inv_ok {
  result == true
}

summary rule "attack map vacuity 1 2" for attack_map_vacuity_1_2 {
  1 == 2
}

summary rule "attack map vacuity sym" for attack_map_vacuity_sym {
  1 == 2
}

summary rule "attack map valid refutes false" for attack_map_valid_refutes_false {
  1 == 2
}

summary rule "attack empty pos 0 gt 0" for attack_empty_pos_0_gt_0 {
  0 > 0
}

summary rule "attack empty pos false" for attack_empty_pos_false {
  false
}

summary rule "attack map size false" for attack_map_size_false {
  Map.size(result) == Map.size(m) + 1
}

summary rule "attack map values zero exploit" for attack_map_values_zero_exploit {
  result == true
}

summary rule "map values pos ok" for map_values_pos_ok {
  Map.size(result) == Map.size(m)
}

summary rule "set order det" for set_order_det {
  result == Set.insert(Set.insert(Set.empty(), value: k2), value: k1)
}

summary rule "set union ok" for set_union_ok {
  result == true
}

summary rule "attack set vacuity 1 2" for attack_set_vacuity_1_2 {
  1 == 2
}

summary rule "attack set size false" for attack_set_size_false {
  Set.size(result) == Set.size(s) + 1
}
`,
      );
      const j = verifyProject(bin, proj, ["--ci"]);
      // `insert`, `get` and `size` follow from an induction over the real Core.Map body.
      for (const mOk of ["map_insert_get_hit_miss", "map_pos_guarded_inv_ok"]) {
        const f = findFn(j, "App.MapSet", mOk);
        check(f.status === "Proved" && f.assumedDeps.length === 0, `§3 ${mOk} must be Proved from the library body (got ${f.status}, deps=${JSON.stringify(f.assumedDeps)})`);
      }
      for (const mOk of ["map_insert_remove_size", "map_values_pos_ok"]) {
        const f = findFn(j, "App.MapSet", mOk);
        check(
          f.status === "ProvedModulo" && f.assumedDeps.includes("tcb:map-ops"),
          `§3 ${mOk} must be ProvedModulo with tcb:map-ops (got ${f.status}, deps=${JSON.stringify(f.assumedDeps)})`,
        );
      }
      check(
        findFn(j, "App.MapSet", "map_canonical_empty_order").determinacy.status === "Complete",
        `§3 map_canonical_empty_order must have determinacy Complete`,
      );

      for (const vacFn of ["attack_map_vacuity_1_2", "attack_map_vacuity_sym", "attack_set_vacuity_1_2"]) {
        const f = findFn(j, "App.MapSet", vacFn);
        check(
          f.status === "Vacuous" && !f.vacuity.passed,
          `§3 ${vacFn} MUST be Vacuous (never Proved/ProvedModulo! got ${f.status}, vacuity=${f.vacuity.passed})`,
        );
      }
      // Summary determinacy does not imply that the body satisfies it.
      // Equal key sets can have different roots under structural equality.
      for (const name of ["map_canonical_empty_order", "set_order_det", "attack_map_valid_refutes_false"]) {
        checkRefuted(findFn(j, "App.MapSet", name), "Ensures");
      }
      checkRefuted(findFn(j, "App.MapSet", "attack_map_filter_div0"), "DivByZero");
      for (const name of ["attack_map_values_domain", "attack_map_values_zero_exploit"]) {
        checkRefuted(findFn(j, "App.MapSet", name), "DomainBound");
      }
      for (const refFn of [
        "attack_empty_pos_0_gt_0",
        "attack_empty_pos_false",
        "attack_map_size_false",
        "attack_set_size_false",
      ]) {
        const f = findFn(j, "App.MapSet", refFn);
        check(
          f.status === "Refuted" && f.vacuity.passed,
          `§3 ${refFn} MUST pass vacuity and be Refuted (got ${f.status}, vacuity=${f.vacuity.passed})`,
        );
      }
      for (const sOk of ["set_union_ok"]) {
        const f = findFn(j, "App.MapSet", sOk);
        check(
          f.status === "ProvedModulo" && f.assumedDeps.includes("tcb:set-ops"),
          `§3 ${sOk} must be ProvedModulo with tcb:set-ops (got ${f.status}, deps=${JSON.stringify(f.assumedDeps)})`,
        );
      }
      check(
        findFn(j, "App.MapSet", "set_order_det").determinacy.status === "Complete",
        `§3 set_order_det must have determinacy Complete`,
      );
      console.log(`  [§3] Core.Map & Core.Set SMT models + cardinality vacuity & default_V anti-gaming (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. Audit Surface & KernelAxiom Preservation (CollectionLemma visible in `tautc audit`)
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p6b_audit_");
      writeProjFile(
        proj,
        "src/App/AuditTcb.tt",
        `module App.AuditTcb
realm shared

import Core.Int
import Core.Text

pub fn kernel_bare(x: Int) -> Int
  requires x >= 0 && x <= 100
= x + 1

pub fn concat_tcb(a: Text, b: Text) -> Text
= a ++ b

pub fn rem_tcb(x: Int, d: Int) -> Int
  requires d > 0
= Int.rem_euclid(lhs: x, rhs: d)

summary rule "kernel bare" for kernel_bare {
  result == x + 1
}

summary rule "concat tcb" for concat_tcb {
  Text.utf16_len(result) == Text.utf16_len(a) + Text.utf16_len(b)
}

summary rule "rem tcb" for rem_tcb {
  result >= 0 && result < d
}
`,
      );
      // The policy lock records obligations. The live report owns evidence.
      const v = verifyProject(bin, proj, ["--ci"]);
      const lockRaw = readFileSync(join(proj, "taut.contracts.lock"), "utf8");
      check(!lockRaw.includes("tcb:") && !lockRaw.includes("ProvedModulo"), "§4 policy must be evidence-independent");
      for (const [name, dep] of [["concat_tcb", "tcb:text-concat-len"], ["rem_tcb", "tcb:int-rem-euclid"]]) {
        const f = findFn(v, "App.AuditTcb", name);
        check(f.status === "ProvedModulo" && f.assumedDeps.includes(dep), `§4 ${name} must expose ${dep}`);
      }

      const baseProj = mkTmp("taut_p6b_audit_base_");
      writeProjFile(
        baseProj,
        "src/App/AuditTcb.tt",
        `module App.AuditTcb
realm shared

import Core.Int
import Core.Text

pub fn kernel_bare(x: Int) -> Int
  requires x >= 0 && x <= 100
= x + 1

pub fn concat_tcb(a: Text, b: Text) -> Text = a

pub fn rem_tcb(x: Int, d: Int) -> Int
  requires d > 0
= 0

summary rule "kernel bare" for kernel_bare {
  result == x + 1
}

summary rule "rem tcb" for rem_tcb {
  result >= 0 && result < d
}
`,
      );
      const aud = runBin(bin, ["audit", "--diff", baseProj, "--json", proj]);
      const audRaw = aud.stdout.trim();
      check(audRaw.length > 0, `§4 tautc audit --diff --json produced output (stderr=${aud.stderr})`);
      const diff = JSON.parse(audRaw);
      check(
        diff.verdict === "ReviewRequired" && diff.comparisonMethod === "PolicyChanged",
        `§4 changed policy must require review (got ${audRaw.slice(0, 400)})`,
      );
      check(findFn(v, "App.AuditTcb", "kernel_bare").status === "Proved", "§4 kernel_bare stays bare Proved");
      console.log(`  [§4] tautc lock / audit --diff TCB visibility & bare-Proved preservation (${engine}): OK`);
    }

    // Exercise the actual library and interpreter as well as the solver-only stubs.
    {
      const proj = mkTmp("taut_collections_");
      writeProjFile(proj, "src/App/Collection.tt", `module App.Collection
realm shared
import Core.Map
import Core.Set
import Core.Text
import Core.Option

pub fn write(m: Map.Map(Int, Text), k: Int, v: Text) -> Map.Map(Int, Text)
  requires Map.contains(m, key: k) || Map.size(m) < 9_007_199_254_740_991
= Map.insert(m, key: k, value: v)

summary rule "read back" for write {
  Map.get(result, key: k) == Option.Option.Some(v)
}

pub fn record(s: Set.Set(Text), k: Text) -> Set.Set(Text)
  requires Set.contains(s, value: k) || Set.size(s) < 9_007_199_254_740_991
= Set.insert(s, value: k)

summary rule "membership" for record {
  Set.contains(result, value: k)
}

-- Trees have no array length limit. An unrestricted insertion needs
-- a growth check even though its postcondition holds on normal return.
pub fn unrestricted_write(m: Map.Map(Int, Text), k: Int, v: Text) -> Map.Map(Int, Text)
= Map.insert(m, key: k, value: v)

summary rule "unrestricted read back" for unrestricted_write {
  Map.get(result, key: k) == Option.Option.Some(v)
}

pub fn unrestricted_record(s: Set.Set(Text), k: Text) -> Set.Set(Text)
= Set.insert(s, value: k)

summary rule "unrestricted membership" for unrestricted_record {
  Set.contains(result, value: k)
}

pub fn unrestricted_union(a: Set.Set(Text), b: Set.Set(Text), k: Text) -> Bool
  requires Set.contains(a, value: k)
= Set.contains(Set.union(a, other: b), value: k)

summary rule "union membership" for unrestricted_union {
  result
}

pub fn cleanup(s: Text) -> Text
= Text.trim(s)

summary rule "trim width" for cleanup {
  Text.utf16_len(result) <= Text.utf16_len(s)
}

pub fn bad_order() -> Bool
= {
  let m: Map.Map(Int, Int) = Map.empty()
  let a = Map.insert(Map.insert(m, key: 1, value: 10), key: 2, value: 20)
  let b = Map.insert(Map.insert(m, key: 2, value: 20), key: 1, value: 10)
  a == b
}

summary rule "wrong order" for bad_order {
  result == true
}
`);
      const j = verifyProject(bin, proj, ["--ci"]);
      const cleanup = findFn(j, "App.Collection", "cleanup");
      check(cleanup.status === "ProvedModulo" && cleanup.assumedDeps.includes("tcb:text-shrink-len"), "the length law of Text.trim is assumed, not proved");
      for (const name of ["write", "record"]) {
        const f = findFn(j, "App.Collection", name);
        check(f.status === "Proved" && !f.assumedDeps.length, `${name} must discharge the library premise`);
      }
      for (const name of ["unrestricted_write", "unrestricted_record"]) {
        const f = findFn(j, "App.Collection", name);
        check(f.status === "Unknown" && f.vacuity.passed && !f.assumedDeps.length &&
          f.vcs.some((vc) => vc.kind === "IntOverflow" && !vc.passed) &&
          f.vcs.some((vc) => vc.kind === "Ensures" && vc.passed),
          `${name} must prove read-back but leave growth at Int.MAX open`);
      }
      const union = findFn(j, "App.Collection", "unrestricted_union");
      check(union.status === "Unknown" && union.vacuity.passed && union.assumedDeps.includes("tcb:set-ops")
        && union.vcs.some((vc) => vc.kind === "IntOverflow" && !vc.passed),
        "The union lemma must leave the capacity of a potentially disjoint union open");
      check(findFn(j, "App.Collection", "bad_order").status === "Refuted", "Different roots must replay as unequal");
    }

    const z3After = countLiveZ3();
    check(z3After <= z3Before, `zombieZ3 check failed: before=${z3Before}, after=${z3After}`);

    console.log(`\n=== Phase 6B SMT Suite (${engine}): ${passed} passed, ${failed} failed (zombieZ3=${Math.max(0, z3After - z3Before)}) ===`);
    if (failed > 0) process.exit(1);
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
