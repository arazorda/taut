/**
 * Taut Phase 6B Track 3 — P1 & Core.Map/Core.Set SMT Models, Array.get Invariant Closure
 * & Anti-Gaming Differential Verification Suite (`diff_phase6b_smt.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_phase6b_smt.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6b_smt.ts --bin <path-to-tautc>
 */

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
  level: string;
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

function countLiveZ3(): number {
  const r = spawnSync("ps", ["-eo", "comm="], { encoding: "utf8" });
  if (r.status !== 0) return 0;
  let count = 0;
  for (const line of (r.stdout ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    const base = trimmed.includes("/") ? trimmed.slice(trimmed.lastIndexOf("/") + 1) : trimmed;
    if (base === "z3") count++;
  }
  return count;
}

function verifyProject(bin: string, projDir: string, extraArgs: string[] = []): ProjectVerifyJson {
  const r = runBin(bin, ["verify", "--no-cache", "--json", ...extraArgs, projDir]);
  const raw = r.stdout.trim();
  assert(raw.length > 0, `tautc verify returned empty stdout (status=${r.status}, stderr=${r.stderr})`);
  return JSON.parse(raw) as ProjectVerifyJson;
}

function findFn(j: ProjectVerifyJson, modName: string, fnName: string): FnVerifyJson {
  const m = j.modules.find((mm) => mm.module === modName);
  assert(m !== undefined, `missing module ${modName} in verify report (z3Version=${j.z3Version})`);
  const f = m.functions.find((ff) => ff.fnName === fnName);
  assert(f !== undefined, `missing fn ${modName}.${fnName} in verify report`);
  return f;
}

const STD_OPT = `module Std.Opt
level L3
realm shared
pub type Option(a) = | None | Some(a)
`;

const STD_INT = `module Std.Int
level L3
realm shared
pub fn abs(_ x: Int) -> Int = if x >= 0 { x } else { 0 - x }
@commutative
pub fn min(_ a: Int, _ b: Int) -> Int = if a <= b { a } else { b }
@commutative
pub fn max(_ a: Int, _ b: Int) -> Int = if a >= b { a } else { b }
pub fn clamp(_ x: Int, lo: Int, hi: Int) -> Int = if x < lo { lo } else if x > hi { hi } else { x }
pub fn rem_euclid(_ a: Int, rhs: Int) -> Int = 0
`;

const STD_TEXT = `module Std.Text
level L3
realm shared
import Std.Opt
pub fn utf16_len(_ s: Text) -> Int = 0
pub fn is_empty(_ s: Text) -> Bool = false
pub fn trim(_ s: Text) -> Text = s
pub fn trim_start(_ s: Text) -> Text = s
pub fn trim_end(_ s: Text) -> Text = s
pub fn slice_utf16(_ s: Text, start_utf16: Int, end_utf16: Int) -> Opt.Option(Text) = Opt.Option.None
pub fn split(_ s: Text, sep: Text) -> Array(Text) = [s]
pub fn contains(_ s: Text, sub: Text) -> Bool = false
pub fn replace_all(_ s: Text, from: Text, to: Text) -> Text = s
pub fn to_lower_ascii(_ s: Text) -> Text = s
pub fn parse(_ s: Text) -> Opt.Option(Int) = Opt.Option.None
`;

const STD_ARR = `module Std.Array
level L3
realm shared
import Std.Opt
pub fn len(_ xs: Array(a)) -> Int = 0
pub fn get(_ xs: Array(a), _ index: Int) -> a = xs[index]
pub fn all(_ xs: Array(a), _ p: fn(a) -> Bool) -> Bool = true
pub fn count_by(_ xs: Array(a), _ p: fn(a) -> Bool) -> Int = 0
pub fn sum_by(_ xs: Array(a), _ f: fn(a) -> Int) -> Int = 0
pub fn first(_ xs: Array(a)) -> Opt.Option(a) = Opt.Option.None
pub fn last(_ xs: Array(a)) -> Opt.Option(a) = Opt.Option.None
pub fn take(_ xs: Array(a), _ n: Int) -> Array(a) = xs
pub fn drop(_ xs: Array(a), _ n: Int) -> Array(a) = xs
pub fn filter(_ xs: Array(a), _ p: fn(a) -> Bool) -> Array(a) = xs
pub fn any(_ xs: Array(a), _ p: fn(a) -> Bool) -> Bool = false
pub fn find(_ xs: Array(a), _ p: fn(a) -> Bool) -> Opt.Option(a) = Opt.Option.None
pub fn reverse(_ xs: Array(a)) -> Array(a) = xs
pub fn sort_by(_ xs: Array(a), _ f: fn(a) -> Int) -> Array(a) = xs
`;

const STD_MAP = `module Std.Map
level L3
realm shared
import Std.Opt
pub type Map(k, v) = | Empty | Entry(k, v)
pub fn empty() -> Map(k, v) = Empty
pub fn singleton(_ key: k, _ value: v) -> Map(k, v) = Entry(key, value)
pub fn size(_ m: Map(k, v)) -> Int = 0
pub fn is_empty(_ m: Map(k, v)) -> Bool = true
pub fn contains(_ m: Map(k, v), _ key: k) -> Bool = false
pub fn get(_ m: Map(k, v), _ key: k) -> Opt.Option(v) = Opt.Option.None
pub fn insert(_ m: Map(k, v), _ key: k, _ value: v) -> Map(k, v) = m
pub fn remove(_ m: Map(k, v), _ key: k) -> Map(k, v) = m
pub fn filter(_ m: Map(k, v), _ p: fn(k, v) -> Bool) -> Map(k, v) = m
pub fn map_values(_ m: Map(k, v), _ f: fn(v) -> w) -> Map(k, w) = Empty
`;

const STD_SET = `module Std.Set
level L3
realm shared
pub type Set(k) = | SEmpty | SEntry(k)
pub fn empty() -> Set(k) = SEmpty
pub fn singleton(_ key: k) -> Set(k) = SEntry(key)
pub fn size(_ s: Set(k)) -> Int = 0
pub fn is_empty(_ s: Set(k)) -> Bool = true
pub fn contains(_ s: Set(k), _ key: k) -> Bool = false
pub fn insert(_ s: Set(k), _ key: k) -> Set(k) = s
pub fn remove(_ s: Set(k), _ key: k) -> Set(k) = s
@commutative
pub fn union(_ a: Set(k), _ b: Set(k)) -> Set(k) = a
@commutative
pub fn intersection(_ a: Set(k), _ b: Set(k)) -> Set(k) = a
pub fn difference(_ a: Set(k), b: Set(k)) -> Set(k) = a
`;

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
level L3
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
  ensures match outcome { Ok(r) => r == true, Fail(_) => false }
= 100 / Array.get(xs, i) >= 0

pub fn pos_index_bounds(xs: Array(Positive), i: Int) -> Positive
  requires i >= 0
  requires i < Array.len(xs)
  ensures match outcome { Ok(r) => r >= 1 && r <= 1000, Fail(_) => false }
= xs[i]

pub fn struct_get_inv(xs: Array(Interval), i: Int) -> Bool
  requires i >= 0
  requires i < Array.len(xs)
  ensures match outcome { Ok(r) => r == true, Fail(_) => false }
= {
  let iv = Array.get(xs, i)
  iv.lo <= iv.hi
}

pub fn opaque_get_inv(xs: Array(PosInt), i: Int) -> Bool
  requires i >= 0
  requires i < Array.len(xs)
  ensures match outcome { Ok(r) => r == true, Fail(_) => false }
= {
  let one: PosInt = 1
  Array.get(xs, i) >= one
}

pub fn nested_pos_get(xss: Array(Array(Positive)), i: Int, j: Int) -> Positive
  requires i >= 0 && i < Array.len(xss)
  requires j >= 0 && j < Array.len(Array.get(xss, i))
  ensures match outcome { Ok(r) => r >= 1, Fail(_) => false }
= Array.get(Array.get(xss, i), j)

pub fn bad_pos_claim(xs: Array(Positive), i: Int) -> Positive
  requires i >= 0
  requires i < Array.len(xs)
  ensures match outcome { Ok(r) => r >= 2, Fail(_) => false }
= Array.get(xs, i)

pub fn bad_struct_claim(xs: Array(Interval), i: Int) -> Bool
  requires i >= 0
  requires i < Array.len(xs)
  ensures match outcome { Ok(r) => r == true, Fail(_) => false }
= {
  let iv = Array.get(xs, i)
  iv.lo < iv.hi
}

pub fn bad_unguarded_get(xs: Array(Positive), i: Int) -> Positive
= Array.get(xs, i)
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
      writeProjFile(proj, "src/Std/Opt.tt", STD_OPT);
      writeProjFile(proj, "src/Std/Int.tt", STD_INT);
      writeProjFile(proj, "src/Std/Text.tt", STD_TEXT);
      writeProjFile(proj, "src/Std/Array.tt", STD_ARR);
      writeProjFile(
        proj,
        "src/App/P1.tt",
        `module App.P1
level L3
realm shared

import Std.Opt
import Std.Int
import Std.Text
import Std.Array

pub domain Positive = Int in 1..=1000

-- Bare Proved QF_LIA/QF_DT
pub fn int_abs_law(x: Int) -> Int
  ensures match outcome { Ok(r) => r >= 0 && (r == x || r == 0 - x), Fail(_) => false }
= Int.abs(x)

pub fn int_minmax_law(a: Int, b: Int) -> Bool
  requires a >= -500 && a <= 500
  requires b >= -500 && b <= 500
  ensures match outcome { Ok(r) => r == true, Fail(_) => false }
= Int.min(a, b) <= Int.max(a, b) && Int.min(a, b) + Int.max(a, b) == a + b

pub fn int_clamp_law(x: Int, lo: Int, hi: Int) -> Int
  requires lo <= hi
  ensures match outcome { Ok(r) => r >= lo && r <= hi, Fail(_) => false }
= Int.clamp(x, lo: lo, hi: hi)

pub fn int_clamp_unguarded(x: Int, lo: Int, hi: Int) -> Int
= Int.clamp(x, lo: lo, hi: hi)

pub fn int_clamp_inverted(x: Int) -> Int
= Int.clamp(x, lo: 10, hi: 5)

pub fn arr_first_last(xs: Array(Positive)) -> Bool
  ensures match outcome { Ok(r) => r == true, Fail(_) => false }
= {
  let a = match Array.first(xs) { Opt.Option.Some(v) => v >= 1, Opt.Option.None => Array.len(xs) == 0 }
  let b = match Array.last(xs) { Opt.Option.Some(v) => v >= 1, Opt.Option.None => Array.len(xs) == 0 }
  a && b
}

pub fn arr_take_drop_sum(xs: Array(Int), n: Int) -> Bool
  ensures match outcome { Ok(r) => r == true, Fail(_) => false }
= Array.len(Array.take(xs, n)) + Array.len(Array.drop(xs, n)) == Array.len(xs)

-- CollectionLemma(tcb_id) -> ProvedModulo
pub fn text_concat_len(a: Text, b: Text) -> Text
  ensures match outcome {
    Ok(out) => Text.utf16_len(out) == Text.utf16_len(a) + Text.utf16_len(b),
    Fail(_) => false,
  }
= a ++ b

pub fn text_concat_false(a: Text, b: Text) -> Text
  ensures match outcome {
    Ok(out) => Text.utf16_len(out) == Text.utf16_len(a),
    Fail(_) => false,
  }
= a ++ b

pub fn text_trim_shrink(s: Text) -> Bool
  ensures match outcome { Ok(r) => r == true, Fail(_) => false }
= Text.utf16_len(Text.trim(s)) <= Text.utf16_len(s)

pub fn text_slice_shrink(s: Text, lo: Int, hi: Int) -> Bool
  ensures match outcome { Ok(r) => r == true, Fail(_) => false }
= match Text.slice_utf16(s, start_utf16: lo, end_utf16: hi) {
  Opt.Option.Some(sub) => Text.utf16_len(sub) <= Text.utf16_len(s),
  Opt.Option.None => true,
}

pub fn text_trim_false(s: Text) -> Bool
  ensures match outcome { Ok(r) => r == true, Fail(_) => false }
= Text.utf16_len(Text.trim(s)) < Text.utf16_len(s)

pub fn rem_euclid_range(x: Int, d: Int) -> Int
  requires d != 0
  ensures match outcome { Ok(r) => r >= 0 && r < Int.abs(d), Fail(_) => false }
= Int.rem_euclid(x, rhs: d)

pub fn rem_euclid_false_neg(x: Int, d: Int) -> Int
  requires d != 0
  ensures match outcome { Ok(r) => r < 0, Fail(_) => false }
= Int.rem_euclid(x, rhs: d)

pub fn arr_filter_props(xs: Array(Int)) -> Array(Int)
  ensures match outcome {
    Ok(out) => Array.len(out) <= Array.len(xs) && Array.all(out, fn(x) => x > 0),
    Fail(_) => false,
  }
= Array.filter(xs, fn(x) => x > 0)

pub fn arr_filter_false_len(xs: Array(Int)) -> Array(Int)
  ensures match outcome { Ok(out) => Array.len(out) == Array.len(xs), Fail(_) => false }
= Array.filter(xs, fn(x) => x > 0)

pub fn arr_filter_unsafe_div(xs: Array(Int)) -> Array(Int)
= Array.filter(xs, fn(x) => 100 / x > 0)

pub fn arr_any_unsafe_div(xs: Array(Int)) -> Bool
= Array.any(xs, fn(x) => 100 / x > 0)

pub fn arr_find_unsafe_div(xs: Array(Int)) -> Opt.Option(Int)
= Array.find(xs, fn(x) => 100 / x > 0)

pub fn arr_all_unsafe_div(xs: Array(Int)) -> Bool
= Array.all(xs, fn(x) => 100 / x > 0)

pub fn arr_count_unsafe_div(xs: Array(Int)) -> Int
= Array.count_by(xs, fn(x) => 100 / x > 0)

pub fn arr_reverse_sum_len(xs: Array(Int)) -> Array(Int)
  ensures match outcome {
    Ok(out) => Array.len(out) == Array.len(xs)
      && Array.sum_by(out, fn(x) => x) == Array.sum_by(xs, fn(x) => x),
    Fail(_) => false,
  }
= Array.reverse(xs)

pub fn arr_sort_sum_len(xs: Array(Int)) -> Array(Int)
  ensures match outcome {
    Ok(out) => Array.len(out) == Array.len(xs)
      && Array.sum_by(out, fn(x) => x) == Array.sum_by(xs, fn(x) => x),
    Fail(_) => false,
  }
= Array.sort_by(xs, fn(x) => x)

pub fn arr_sort_unsafe_div(xs: Array(Int)) -> Array(Int)
= Array.sort_by(xs, fn(x) => 100 / x)

pub fn text_uninterp_split(s: Text) -> Array(Text) = Text.split(s, sep: ",")
pub fn text_uninterp_contains(s: Text) -> Bool = Text.contains(s, sub: "x")
pub fn text_uninterp_replace(s: Text) -> Text = Text.replace_all(s, from: "a", to: "b")
pub fn text_uninterp_lower(s: Text) -> Text = Text.to_lower_ascii(s)
pub fn text_uninterp_parse(s: Text) -> Opt.Option(Int) = Text.parse(s)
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
      for (const badFn of [
        "int_clamp_unguarded",
        "int_clamp_inverted",
        "text_concat_false",
        "text_trim_false",
        "rem_euclid_false_neg",
        "arr_filter_false_len",
        "arr_filter_unsafe_div",
        "arr_any_unsafe_div",
        "arr_find_unsafe_div",
        "arr_all_unsafe_div",
        "arr_count_unsafe_div",
        "arr_sort_unsafe_div",
      ]) {
        const f = findFn(j, "App.P1", badFn);
        check(f.status === "Refuted", `§2 ${badFn} must be Refuted (got ${f.status})`);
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
      writeProjFile(proj, "src/Std/Opt.tt", STD_OPT);
      writeProjFile(proj, "src/Std/Map.tt", STD_MAP);
      writeProjFile(proj, "src/Std/Set.tt", STD_SET);
      writeProjFile(
        proj,
        "src/App/MapSet.tt",
        `module App.MapSet
level L3
realm shared

import Std.Opt
import Std.Map
import Std.Set

pub domain Positive = Int in 1..=1000

pub fn map_insert_get_hit_miss(m: Map.Map(Int, Int), k1: Int, k2: Int, v: Int) -> Bool
  requires k1 != k2
  ensures match outcome { Ok(r) => r == true, Fail(_) => false }
= {
  let m1 = Map.insert(m, k1, v)
  let h = match Map.get(m1, k1) { Opt.Option.Some(x) => x == v, Opt.Option.None => false }
  let ms = Map.get(m1, k2) == Map.get(m, k2)
  h && ms
}

pub fn map_insert_remove_size(m: Map.Map(Int, Int), k: Int, v: Int) -> Bool
  requires !Map.contains(m, k)
  ensures match outcome { Ok(r) => r == true, Fail(_) => false }
= {
  let m1 = Map.insert(m, k, v)
  let m2 = Map.remove(m1, k)
  Map.size(m1) == Map.size(m) + 1
    && Map.size(m2) == Map.size(m)
    && !Map.contains(m2, k)
}

@complete
pub fn map_canonical_empty_order(k1: Int, k2: Int, v1: Int, v2: Int) -> Map.Map(Int, Int)
  requires k1 != k2
  ensures match outcome {
    Ok(r) => r == Map.insert(Map.insert(Map.empty(), k2, v2), k1, v1),
    Fail(_) => false,
  }
= {
  let e: Map.Map(Int, Int) = Map.empty()
  Map.insert(Map.insert(e, k1, v1), k2, v2)
}

pub fn map_pos_guarded_inv_ok(m: Map.Map(Int, Positive), k: Int) -> Bool
  ensures match outcome { Ok(r) => r == true, Fail(_) => false }
= match Map.get(m, k) {
  Opt.Option.Some(v) => 100 / v >= 0,
  Opt.Option.None => true,
}

-- Anti-gaming #1: Cardinality vacuity attack (concrete keys + symbolic distinct keys)
pub fn attack_map_vacuity_1_2(m: Map.Map(Int, Int)) -> Int
  requires Map.size(m) == 1
  requires Map.contains(m, 1)
  requires Map.contains(m, 2)
  ensures match outcome { Ok(_) => 1 == 2, Fail(_) => false }
= {
  let _ = Map.remove(m, 1)
  0
}

pub fn attack_map_vacuity_sym(m: Map.Map(Int, Int), k1: Int, k2: Int) -> Int
  requires k1 != k2
  requires Map.size(m) == 1
  requires Map.contains(m, k1)
  requires Map.contains(m, k2)
  ensures match outcome { Ok(_) => 1 == 2, Fail(_) => false }
= 0

pub fn attack_map_valid_refutes_false(m: Map.Map(Int, Int)) -> Int
  requires Map.size(m) == 2
  requires Map.contains(m, 1)
  requires Map.contains(m, 2)
  ensures match outcome { Ok(_) => 1 == 2, Fail(_) => false }
= {
  let _ = Map.remove(m, 1)
  0
}

-- Anti-gaming #2: Map(Int, Positive) empty/removed absent-key default_V = 0
pub fn attack_empty_pos_0_gt_0(k: Int) -> Bool
  ensures match outcome { Ok(_) => 0 > 0, Fail(_) => false }
= {
  let m: Map.Map(Int, Positive) = Map.empty()
  Map.contains(m, k)
}

pub fn attack_empty_pos_false(k: Int) -> Bool
  ensures match outcome { Ok(_) => false, Fail(_) => false }
= {
  let m: Map.Map(Int, Positive) = Map.empty()
  match Map.get(m, k) {
    Opt.Option.Some(_) => true,
    Opt.Option.None => false,
  }
}

pub fn attack_map_size_false(m: Map.Map(Int, Int), k: Int, v: Int) -> Map.Map(Int, Int)
  ensures match outcome { Ok(out) => Map.size(out) == Map.size(m) + 1, Fail(_) => false }
= Map.insert(m, k, v)

pub fn attack_map_filter_div0(m: Map.Map(Int, Int)) -> Map.Map(Int, Int)
= Map.filter(m, fn(k, v) => 100 / v > 0)

pub fn attack_map_values_domain(m: Map.Map(Int, Positive)) -> Map.Map(Int, Positive)
= Map.map_values(m, fn(v) => v - 1000)

pub fn attack_map_values_zero_exploit(m: Map.Map(Int, Positive), k: Int) -> Bool
  requires Map.contains(m, k)
  ensures match outcome { Ok(r) => r == true, Fail(_) => false }
= {
  let m2: Map.Map(Int, Positive) = Map.map_values(m, fn(v) => v - v)
  match Map.get(m2, k) {
    Opt.Option.None => true,
    Opt.Option.Some(v) => v > 0,
  }
}

pub fn map_values_pos_ok(m: Map.Map(Int, Positive)) -> Map.Map(Int, Positive)
  ensures match outcome { Ok(out) => Map.size(out) == Map.size(m), Fail(_) => false }
= Map.map_values(m, fn(v) => if v < 1000 { v + 1 } else { v })

-- Symmetric Core.Set(k)
@complete
pub fn set_order_det(k1: Int, k2: Int) -> Set.Set(Int)
  ensures match outcome {
    Ok(r) => r == Set.insert(Set.insert(Set.empty(), k2), k1),
    Fail(_) => false,
  }
= {
  let e: Set.Set(Int) = Set.empty()
  Set.insert(Set.insert(e, k1), k2)
}

pub fn set_union_ok(a: Set.Set(Int), b: Set.Set(Int), k: Int) -> Bool
  requires Set.contains(a, k)
  ensures match outcome { Ok(r) => r == true, Fail(_) => false }
= Set.contains(Set.union(a, b), k)

pub fn attack_set_vacuity_1_2(s: Set.Set(Int)) -> Int
  requires Set.size(s) == 1
  requires Set.contains(s, 1)
  requires Set.contains(s, 2)
  ensures match outcome { Ok(_) => 1 == 2, Fail(_) => false }
= 0

pub fn attack_set_size_false(s: Set.Set(Int), k: Int) -> Set.Set(Int)
  ensures match outcome { Ok(out) => Set.size(out) == Set.size(s) + 1, Fail(_) => false }
= Set.insert(s, k)
`,
      );
      const j = verifyProject(bin, proj, ["--ci"]);
      for (const mOk of ["map_insert_get_hit_miss", "map_insert_remove_size", "map_canonical_empty_order", "map_pos_guarded_inv_ok", "map_values_pos_ok"]) {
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
      for (const refFn of [
        "attack_map_valid_refutes_false",
        "attack_empty_pos_0_gt_0",
        "attack_empty_pos_false",
        "attack_map_size_false",
        "attack_map_filter_div0",
        "attack_map_values_domain",
        "attack_map_values_zero_exploit",
        "attack_set_size_false",
      ]) {
        const f = findFn(j, "App.MapSet", refFn);
        check(
          f.status === "Refuted" && f.vacuity.passed,
          `§3 ${refFn} MUST pass vacuity and be Refuted (got ${f.status}, vacuity=${f.vacuity.passed})`,
        );
      }
      for (const sOk of ["set_order_det", "set_union_ok"]) {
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
level L3
realm shared

import Core.Int
import Core.Text

pub fn kernel_bare(x: Int) -> Int
  requires x >= 0 && x <= 100
  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }
= x + 1

pub fn concat_tcb(a: Text, b: Text) -> Text
  ensures match outcome {
    Ok(out) => Text.utf16_len(out) == Text.utf16_len(a) + Text.utf16_len(b),
    Fail(_) => false,
  }
= a ++ b

pub fn rem_tcb(x: Int, d: Int) -> Int
  requires d > 0
  ensures match outcome { Ok(r) => r >= 0 && r < d, Fail(_) => false }
= Int.rem_euclid(lhs: x, rhs: d)
`,
      );
      const lockPath = join(proj, "taut.contracts.lock");
      const lck = runBin(bin, ["lock", "--out", lockPath, "--json", proj]);
      check(lck.status === 0 && existsSync(lockPath), `§4 tautc lock produced lockfile (status=${lck.status}, stderr=${lck.stderr})`);
      const lockRaw = existsSync(lockPath) ? readFileSync(lockPath, "utf8") : "";
      check(lockRaw.includes("tcb:text-concat-len"), `§4 lockfile must surface tcb:text-concat-len`);
      check(lockRaw.includes("tcb:int-rem-euclid"), `§4 lockfile must surface tcb:int-rem-euclid`);
      check(lockRaw.includes("ProvedModulo"), `§4 lockfile must report ProvedModulo for CollectionLemma fns`);

      // Also verify `tautc audit --diff <base> --z3 --json <head>` blocks adding a CollectionLemma TCB dep!
      const baseProj = mkTmp("taut_p6b_audit_base_");
      writeProjFile(
        baseProj,
        "src/App/AuditTcb.tt",
        `module App.AuditTcb
level L3
realm shared

import Core.Int
import Core.Text

pub fn kernel_bare(x: Int) -> Int
  requires x >= 0 && x <= 100
  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }
= x + 1

pub fn concat_tcb(a: Text, b: Text) -> Text = a

pub fn rem_tcb(x: Int, d: Int) -> Int
  requires d > 0
  ensures match outcome { Ok(r) => r >= 0 && r < d, Fail(_) => false }
= 0
`,
      );
      const aud = runBin(bin, ["audit", "--diff", baseProj, "--z3", "--json", proj]);
      const audRaw = aud.stdout.trim();
      check(audRaw.length > 0, `§4 tautc audit --diff --z3 --json produced output (stderr=${aud.stderr})`);
      check(
        audRaw.includes("TrustIncreased") || audRaw.includes("EvidenceDowngraded") || audRaw.includes("BLOCKED"),
        `§4 tautc audit --diff --z3 must block bare-Proved -> ProvedModulo transition (got ${audRaw.slice(0, 400)})`,
      );

      const v = verifyProject(bin, proj, ["--ci"]);
      check(findFn(v, "App.AuditTcb", "kernel_bare").status === "Proved", `§4 kernel_bare stays bare Proved`);
      check(findFn(v, "App.AuditTcb", "concat_tcb").status === "ProvedModulo", `§4 concat_tcb is ProvedModulo`);
      check(findFn(v, "App.AuditTcb", "rem_tcb").status === "ProvedModulo", `§4 rem_tcb is ProvedModulo`);
      console.log(`  [§4] tautc lock / audit --diff TCB visibility & bare-Proved preservation (${engine}): OK`);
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
