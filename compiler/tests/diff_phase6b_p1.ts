/**
 * Taut Phase 6B Track 2 — P1 Intrinsics & Multi-Backend Differential + Property Suite
 * (`diff_phase6b_p1.ts`)
 *
 * Verifies 100% parity across:
 *   1. Reference interpreter (`taut_interp` via `tautc run`)
 *   2. JavaScript ESM (`tautc build --js`) on BOTH Bun (JSC) and Node (V8)
 *   3. JavaScript ESM with `--runtime-check-specs`
 *   4. Native C99 (`tautc build --native`) compiled with:
 *      - `cc -std=c99 -Wall -Wextra -Werror -O2`
 *      - `cc -std=c99 -Wall -Wextra -Werror -O1 -g -fsanitize=address,undefined -DTAUT_RC_STATS`
 *
 * Sections:
 *   §1 Exhaustive small-domain differential suite (Text, Int, Decimal, Array, generic Ord)
 *   §2 Trap parity (Text.repeat < 0, Text.from_scalars invalid/surrogate, Int.clamp lo > hi, Int.pow neg/overflow)
 *   §3 Typechecker & Effect/Error discipline (Outcome.attempt, sync HOFs reject Async, allow sync cap + fails,
 *      explicit-unit Text rejects Text.slice/index_of/len)
 *   §4 Hostile-JS monkey-patch & prototype-pollution immunity
 *   §5 Pay-as-you-go 0 B overhead gate for pure modules
 *   §6 >= 100,000 generated property checks across JS, --runtime-check-specs, C99 -O2, C99 ASan/UBSan + interp sample
 *
 * Usage:
 *   bun run compiler/tests/diff_phase6b_p1.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6b_p1.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");

function parseArg(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  return null;
}

const BIN = parseArg("--bin") ?? process.env.TAUTC_BIN ?? "";
if (!BIN || !existsSync(BIN)) {
  console.error("Usage: diff_phase6b_p1.ts --bin <path-to-tautc>");
  process.exit(2);
}

const ENGINE = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun" : "node";
let totalChecks = 0;

function check(cond: unknown, msg: string): void {
  totalChecks++;
  if (!cond) throw new Error(`ASSERT FAIL [${totalChecks}] (${ENGINE}): ${msg}`);
}

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

function writeProjFile(root: string, rel: string, content: string): string {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
  return full;
}

function runBin(bin: string, args: string[], input?: string) {
  return spawnSync(bin, args, {
    encoding: "utf8",
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
}

function typecheckStdin(src: string): { ok: boolean; diagnostics: Array<{ code: string; message: string }> } {
  const r = runBin(BIN, ["__diff-typecheck", "--stdin"], src);
  const raw = r.stdout.trim();
  if (!raw) throw new Error(`__diff-typecheck --stdin empty stdout (exit=${r.status}): ${r.stderr}`);
  return JSON.parse(raw);
}

function parseRcStats(stderr: string): { allocs: number; frees: number; reuses: number } | null {
  const m = /TAUT_RC_STATS\s+allocs=(\d+)\s+frees=(\d+)\s+reuses=(\d+)/.exec(stderr);
  if (!m) return null;
  return { allocs: Number(m[1]), frees: Number(m[2]), reuses: Number(m[3]) };
}

function compileC99(outDir: string, name: string): { w2: string; san: string } {
  const cPath = join(outDir, "taut_module.c");
  const w2 = join(outDir, `${name}_w2`);
  const san = join(outDir, `${name}_san`);
  const rW2 = spawnSync("cc", ["-std=c99", "-Wall", "-Wextra", "-Werror", "-O2", "-o", w2, cPath], { encoding: "utf8" });
  check(rW2.status === 0, `${name}: cc -O2 failed:\n${rW2.stderr}`);
  const rSan = spawnSync(
    "cc",
    ["-std=c99", "-Wall", "-Wextra", "-Werror", "-O1", "-g", "-fsanitize=address,undefined", "-DTAUT_RC_STATS", "-o", san, cPath],
    { encoding: "utf8" },
  );
  check(rSan.status === 0, `${name}: cc ASan/UBSan failed:\n${rSan.stderr}`);
  return { w2, san };
}

function runNativeJson(exe: string, fnName: string, jsonArgs: string) {
  const r = runBin(exe, [fnName, jsonArgs]);
  let parsed: any = null;
  const trimmed = r.stdout.trim();
  if (trimmed.length > 0) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      // leave null
    }
  }
  return { status: r.status, signal: r.signal, stdout: r.stdout, stderr: r.stderr, parsed, rc: parseRcStats(r.stderr) };
}

function unwrapJs(r: any, label: string): any {
  if (r && typeof r === "object" && "ok" in r) {
    check(r.ok === true, `${label}: JS facade returned not ok: ${JSON.stringify(r)}`);
    return r.value;
  }
  return r;
}

function toTagged(v: any, structDef?: string): any {
  if (typeof v === "number") return { k: "Int", v: String(v) };
  if (typeof v === "boolean") return { k: "Bool", v };
  if (typeof v === "string") return { k: "Text", v };
  if (Array.isArray(v)) return { k: "Array", v: v.map((e) => toTagged(e, structDef)) };
  if (v && typeof v === "object") {
    return { k: "Struct", def: structDef ?? "P1.Suite.Item", v: Object.entries(v).map(([k, val]) => [k, toTagged(val)]) };
  }
  return { k: "Unit" };
}

function fromTagged(v: any): any {
  if (!v || typeof v !== "object") return v;
  switch (v.k) {
    case "Int":
      return Number(v.v);
    case "Bool":
    case "Text":
      return v.v;
    case "Unit":
      return null;
    case "Array":
    case "Tuple":
      return (v.v as any[]).map(fromTagged);
    case "Struct":
    case "Record": {
      const o: Record<string, any> = {};
      for (const [k, val] of (v.v as [string, any][])) o[k] = fromTagged(val);
      return o;
    }
    case "Variant": {
      if (v.tag === "None") return { tag: "None" };
      if (v.tag === "Some") {
        const inner = Array.isArray(v.payload) ? fromTagged(v.payload[0]) : fromTagged(v.payload);
        return { tag: "Some", value: inner };
      }
      if (v.tag === "Ok") return { tag: "Ok", value: fromTagged(v.payload) };
      if (v.tag === "Fail") return { tag: "Fail", value: fromTagged(v.payload) };
      return { tag: v.tag };
    }
    default:
      return v;
  }
}

function normVal(v: any): any {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Object.is(v, -0) ? 0 : v;
  if (typeof v === "boolean" || typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(normVal);
  if (typeof v === "object") {
    if ("k" in v && typeof v.k === "string") return normVal(fromTagged(v));
    if (typeof v._tag === "number") {
      if (v._tag === 0) return { tag: "None" };
      if (v._tag === 1) return { tag: "Some", value: normVal(v._0) };
    }
    if (v.tag === "None") return { tag: "None" };
    if (v.tag === "Some") {
      if ("value" in v) return { tag: "Some", value: normVal(v.value) };
      if (Array.isArray(v.values)) return { tag: "Some", value: normVal(v.values[0]) };
    }
    const out: Record<string, any> = {};
    for (const k of Object.keys(v).sort()) out[k] = normVal(v[k]);
    return out;
  }
  return v;
}

// ============================================================================
// Taut Program 1: Comprehensive P1 Core.* + Generic Ord Differential Module
// ============================================================================
const P1_MOD_SRC = `module P1.Suite
level L1

import Core.Text
import Core.Int
import Core.Decimal
import Core.Array

pub struct Item { key: Int, id: Int }

-- Core.Text
pub export fn t_trim(s: Text) -> Text = Text.trim(s)
pub export fn t_trim_start(s: Text) -> Text = Text.trim_start(s)
pub export fn t_trim_end(s: Text) -> Text = Text.trim_end(s)
pub export fn t_has_ws(s: Text) -> Bool = Text.has_whitespace(s)
pub export fn t_split(s: Text, sep: Text) -> Array(Text) = Text.split(s, sep)
pub export fn t_split_once(s: Text, sep: Text) -> Option((Text, Text)) = Text.split_once(s, sep)
pub export fn t_lines(s: Text) -> Array(Text) = Text.lines(s)
pub export fn t_join(xs: Array(Text), sep: Text) -> Text = Text.join(xs, sep)
pub export fn t_contains(s: Text, n: Text) -> Bool = Text.contains(s, n)
pub export fn t_starts_with(s: Text, p: Text) -> Bool = Text.starts_with(s, p)
pub export fn t_ends_with(s: Text, p: Text) -> Bool = Text.ends_with(s, p)
pub export fn t_replace_all(s: Text, a: Text, b: Text) -> Text = Text.replace_all(s, a, b)
pub export fn t_repeat(s: Text, n: Int) -> Text = Text.repeat(s, n)
pub export fn t_lower(s: Text) -> Text = Text.to_lower_ascii(s)
pub export fn t_upper(s: Text) -> Text = Text.to_upper_ascii(s)
pub export fn t_scalars(s: Text) -> Array(Int) = Text.scalars(s)
pub export fn t_from_scalars(xs: Array(Int)) -> Text = Text.from_scalars(xs)
pub export fn t_slice_u16(s: Text, st: Int, en: Int) -> Option(Text) = Text.slice_utf16(s, st, en)
pub export fn t_index_u16(s: Text, n: Text) -> Option(Int) = Text.index_of_utf16(s, n)
pub export fn t_pad_start(s: Text, target: Int, pad: Text) -> Text = Text.pad_start_scalars(s, target, pad)
pub export fn t_pipe_chain(s: Text) -> Text = s |> Text.trim |> Text.to_lower_ascii

-- Core.Int
pub export fn i_abs(x: Int) -> Int = Int.abs(x)
pub export fn i_min(a: Int, b: Int) -> Int = Int.min(a, b)
pub export fn i_max(a: Int, b: Int) -> Int = Int.max(a, b)
pub export fn i_clamp(x: Int, lo: Int, hi: Int) -> Int = Int.clamp(x, lo, hi)
pub export fn i_parse(s: Text) -> Option(Int) = Int.parse(s)
pub export fn i_to_text(x: Int) -> Text = Int.to_text(x)
pub export fn i_pow(b: Int, e: Int) -> Int = Int.pow(b, e)

-- Core.Decimal
pub export fn d_parse2(s: Text) -> Option(Text) = match Decimal.parse(s, 2) {
  None => None,
  Some(d) => Some(Decimal.to_text(d)),
}
pub export fn d_parse6(s: Text) -> Option(Text) = match Decimal.parse(s, 6) {
  None => None,
  Some(d) => Some(Decimal.to_text(d)),
}
pub export fn d_ops2(sa: Text, sb: Text) -> Array(Text) = {
  let a = match Decimal.parse(sa, 2) { Some(v) => v, None => 0.00d }
  let b = match Decimal.parse(sb, 2) { Some(v) => v, None => 0.00d }
  [
    Decimal.to_text(Decimal.abs(a)),
    Decimal.to_text(Decimal.min(a, b)),
    Decimal.to_text(Decimal.max(a, b)),
    Int.to_text(Decimal.compare(a, b)),
  ]
}

-- Core.Array
pub export fn a_filter_pos(xs: Array(Int)) -> Array(Int) = Array.filter(xs, fn(x) => x > 0)
pub export fn a_filter_map_parse(xs: Array(Text)) -> Array(Int) = Array.filter_map(xs, fn(s) => Int.parse(s))
pub export fn a_flat_map_dup(xs: Array(Int)) -> Array(Int) = Array.flat_map(xs, fn(x) => [x, x * 10])
pub export fn a_find_gt(xs: Array(Int), lim: Int) -> Option(Int) = Array.find(xs, fn(x) => x > lim)
pub export fn a_find_index_gt(xs: Array(Int), lim: Int) -> Option(Int) = Array.find_index(xs, fn(x) => x > lim)
pub export fn a_any_gt(xs: Array(Int), lim: Int) -> Bool = Array.any(xs, fn(x) => x > lim)
pub export fn a_index_of(xs: Array(Text), needle: Text) -> Option(Int) = Array.index_of(xs, needle)
pub export fn a_first(xs: Array(Int)) -> Option(Int) = Array.first(xs)
pub export fn a_last(xs: Array(Int)) -> Option(Int) = Array.last(xs)
pub export fn a_take(xs: Array(Int), n: Int) -> Array(Int) = Array.take(xs, n)
pub export fn a_drop(xs: Array(Int), n: Int) -> Array(Int) = Array.drop(xs, n)
pub export fn a_reverse(xs: Array(Text)) -> Array(Text) = xs |> Array.reverse
pub export fn a_sort_by_key(xs: Array(Item)) -> Array(Item) = Array.sort_by(xs, fn(it) => it.key)
pub export fn a_sort_text_scalar(xs: Array(Text)) -> Array(Text) = Array.sort_by(xs, fn(s) => s)
pub export fn a_zip(xs: Array(Int), ys: Array(Text)) -> Array((Int, Text)) = Array.zip(xs, ys)
pub export fn a_dedupe_mod3(xs: Array(Int)) -> Array(Int) = Array.dedupe_by(xs, fn(x) => Int.rem_euclid(lhs: x, rhs: 3))
pub export fn a_dedupe_pair(xs: Array(Int)) -> Array(Int) = Array.dedupe_by(xs, fn(x) => (Int.rem_euclid(lhs: x, rhs: 3), 1))
pub export fn a_partition_even(xs: Array(Int)) -> (Array(Int), Array(Int)) = Array.partition(xs, fn(x) => Int.rem_euclid(lhs: x, rhs: 2) == 0)
pub export fn a_group_mod3(xs: Array(Int)) -> Array((Int, Array(Int))) = Array.group_by(xs, fn(x) => Int.rem_euclid(lhs: x, rhs: 3))
pub export fn a_group_pair(xs: Array(Int)) -> Array(((Int, Int), Array(Int))) = Array.group_by(xs, fn(x) => (Int.rem_euclid(lhs: x, rhs: 3), 1))
pub export fn a_is_perm(xs: Array(Int), ys: Array(Int)) -> Bool = Array.is_permutation_of(xs, ys)
pub export fn a_slice_concat(xs: Array(Int), k: Int) -> Array(Int) = Array.concat(Array.take(xs, k), ys: Array.drop(xs, k))

-- Generic Ord scalar-order check (#120)
fn generic_lt(a: k, b: k) -> Bool where k: Ord = a < b
pub export fn gen_ord_text(a: Text, b: Text) -> Bool = generic_lt(a: a, b: b)

-- Pure tail-recursive property batch harnesses
fn b2i(b: Bool) -> Int = if b { 1 } else { 0 }

fn prop_text_one(s: Text, sep: Text, pad: Text) -> Int = {
  let tr = Text.trim(s)
  let c1 = b2i(b: Text.trim(tr) == tr)
  let c2 = b2i(b: tr == Text.trim_start(Text.trim_end(s)) && tr == Text.trim_end(Text.trim_start(s)))
  let scs = Text.scalars(s)
  let c3 = b2i(b: Text.from_scalars(scs) == s && Array.len(scs) == Text.scalar_count(s))
  let c4 = if !Text.is_empty(sep) {
    b2i(b: Text.join(Text.split(s, sep), sep) == s)
  } else {
    b2i(b: Array.len(Text.split(s, "")) == Text.scalar_count(s) && Text.join(Text.split(s, ""), "") == s)
  }
  let has_s = Text.contains(s, sep)
  let c5 = b2i(b: match Text.split_once(s, sep) {
    None => !has_s,
    Some((a, b)) => has_s && (a ++ sep ++ b) == s && (Text.is_empty(sep) || !Text.contains(a, sep)),
  })
  let c6 = b2i(b: Text.starts_with(sep ++ s, sep) && Text.ends_with(s ++ sep, sep))
  let lo = Text.to_lower_ascii(s)
  let hi = Text.to_upper_ascii(s)
  let c7 = b2i(b: Text.to_lower_ascii(lo) == lo && Text.to_upper_ascii(hi) == hi && Text.scalar_count(lo) == Text.scalar_count(s))
  let target = Text.scalar_count(s) + 3
  let padded = Text.pad_start_scalars(s, target, pad)
  let c8 = b2i(b: if Text.is_empty(pad) { padded == s } else { Text.scalar_count(padded) == target && Text.ends_with(padded, s) })
  let u16 = Text.utf16_len(s)
  let full_ok = match Text.slice_utf16(s, 0, u16) { Some(v) => v == s, None => false }
  let oob_ok = match Text.slice_utf16(s, 0, u16 + 1) { None => true, Some(_) => false }
  let c9 = b2i(b: full_ok && oob_ok)
  let c10 = b2i(b: match Text.index_of_utf16(s, sep) {
    None => !has_s,
    Some(idx) => has_s && idx >= 0 && idx <= u16,
  })
  c1 + c2 + c3 + c4 + c5 + c6 + c7 + c8 + c9 + c10
}

fn prop_text_loop(ss: Array(Text), seps: Array(Text), pads: Array(Text), i: Int, n: Int, acc: Int) -> Int =
  if i >= n { acc }
  else {
    let add = prop_text_one(s: Array.get(ss, i), sep: Array.get(seps, i), pad: Array.get(pads, i))
    prop_text_loop(ss: ss, seps: seps, pads: pads, i: i + 1, n: n, acc: acc + add)
  }

pub export fn prop_text_batch(ss: Array(Text), seps: Array(Text), pads: Array(Text)) -> Int =
  prop_text_loop(ss: ss, seps: seps, pads: pads, i: 0, n: Array.len(ss), acc: 0)

fn prop_num_one(x: Int, y: Int) -> Int = {
  let c1 = b2i(b: Int.abs(x) >= 0 && Int.abs(x) == Int.abs(-x))
  let mn = Int.min(x, y)
  let mx = Int.max(x, y)
  let c2 = b2i(b: mn <= x && mn <= y && mx >= x && mx >= y && mn <= mx)
  let cl = Int.clamp(x, mn, mx)
  let c3 = b2i(b: cl >= mn && cl <= mx && cl == x)
  let c4 = b2i(b: match Int.parse(Int.to_text(x)) { Some(v) => v == x, None => false })
  let d1 = match Decimal.parse(Int.to_text(Int.rem_euclid(lhs: x, rhs: 100000) - 50000) ++ ".25", 2) { Some(v) => v, None => 0.00d }
  let d2 = match Decimal.parse(Int.to_text(Int.rem_euclid(lhs: y, rhs: 100000) - 50000) ++ ".75", 2) { Some(v) => v, None => 0.00d }
  let drt = match Decimal.parse(Decimal.to_text(d1), 2) { Some(v) => v == d1, None => false }
  let cmp12 = Decimal.compare(d1, d2)
  let cmp21 = Decimal.compare(d2, d1)
  let c5 = b2i(b: drt && cmp12 == -cmp21 && Decimal.min(d1, d2) <= Decimal.max(d1, d2) && Decimal.abs(d1) >= 0.00d)
  c1 + c2 + c3 + c4 + c5
}

fn prop_num_loop(xs: Array(Int), ys: Array(Int), i: Int, n: Int, acc: Int) -> Int =
  if i >= n { acc }
  else {
    let add = prop_num_one(x: Array.get(xs, i), y: Array.get(ys, i))
    prop_num_loop(xs: xs, ys: ys, i: i + 1, n: n, acc: acc + add)
  }

pub export fn prop_num_batch(xs: Array(Int), ys: Array(Int)) -> Int =
  prop_num_loop(xs: xs, ys: ys, i: 0, n: Array.len(xs), acc: 0)

fn is_sorted_int(xs: Array(Int), j: Int, len: Int) -> Bool =
  if j >= len { true }
  else if Array.get(xs, j - 1) > Array.get(xs, j) { false }
  else { is_sorted_int(xs: xs, j: j + 1, len: len) }

fn prop_arr_one(xs: Array(Int)) -> Int = {
  let len = Array.len(xs)
  let c1 = b2i(b: Array.reverse(Array.reverse(xs)) == xs)
  let k = Int.div_euclid(lhs: len, rhs: 2)
  let c2 = b2i(b: Array.concat(Array.take(xs, k), ys: Array.drop(xs, k)) == xs)
  let sorted = Array.sort_by(xs, fn(v) => v)
  let c3 = b2i(b: is_sorted_int(xs: sorted, j: 1, len: len) && Array.is_permutation_of(sorted, xs))
  let (evens, odds) = Array.partition(xs, fn(v) => Int.rem_euclid(lhs: v, rhs: 2) == 0)
  let f_evens = Array.filter(xs, fn(v) => Int.rem_euclid(lhs: v, rhs: 2) == 0)
  let c4 = b2i(b: evens == f_evens && Array.len(evens) + Array.len(odds) == len)
  let fl_ok = if len == 0 {
    (match Array.first(xs) { None => true, Some(_) => false }) &&
    (match Array.last(xs) { None => true, Some(_) => false })
  } else {
    (match Array.first(xs) { Some(v) => v == Array.get(xs, 0), None => false }) &&
    (match Array.last(xs) { Some(v) => v == Array.get(xs, len - 1), None => false })
  }
  let c5 = b2i(b: fl_ok)
  let dd = Array.dedupe_by(xs, fn(v) => Int.rem_euclid(lhs: v, rhs: 5))
  let grps = Array.group_by(xs, fn(v) => Int.rem_euclid(lhs: v, rhs: 5))
  let g_sum = Array.fold(grps, init: 0, step: fn(acc, g) => acc + Array.len(g.1))
  let c6 = b2i(b: Array.len(dd) == Array.len(grps) && g_sum == len)
  let c7 = b2i(b: Array.len(Array.zip(xs, Array.reverse(xs))) == len)
  let c8 = b2i(b: Array.len(Array.flat_map(xs, fn(v) => [v, -v])) == len * 2)
  c1 + c2 + c3 + c4 + c5 + c6 + c7 + c8
}

fn prop_arr_loop(arrs: Array(Array(Int)), i: Int, n: Int, acc: Int) -> Int =
  if i >= n { acc }
  else {
    let add = prop_arr_one(xs: Array.get(arrs, i))
    prop_arr_loop(arrs: arrs, i: i + 1, n: n, acc: acc + add)
  }

pub export fn prop_arr_batch(arrs: Array(Array(Int))) -> Int =
  prop_arr_loop(arrs: arrs, i: 0, n: Array.len(arrs), acc: 0)
`;

// ============================================================================
// Taut Program 2: Outcome.attempt + Fallible/Sync-Cap Array HOFs (JS + Interp)
// ============================================================================
const OUTCOME_HOF_SRC = `module P1.Effects
level L1

import Core.Array
import Core.Int
import Core.Outcome

pub error BadVal = | Zero | Negative(Int)

pub cap Counter {
  pub fn bump(n: Int) -> Int
}

pub layer FixedCounter provides { Counter } = provide {
  Counter: {
    bump: fn(n) => n * 3,
  },
}

fn check_pos(x: Int) -> Int fails { BadVal } =
  if x == 0 { fail Zero }
  else if x < 0 { fail Negative(x) }
  else { x * 2 }

pub export fn attempt_ok(x: Int) -> Int =
  match Outcome.attempt(fn() => check_pos(x: x)) {
    Ok(v) => v,
    Fail(Zero) => -100,
    Fail(Negative(n)) => n,
  }

pub export fn filter_fallible(xs: Array(Int)) -> Array(Int) fails { BadVal } =
  Array.filter(xs, fn(x) => check_pos(x: x)? > 4)?

pub export fn try_filter_fallible(xs: Array(Int)) -> Int =
  try {
    Array.len(Array.filter(xs, fn(x) => check_pos(x: x)? > 4))
  } catch {
    Zero => -1,
    Negative(n) => n,
  }

pub export fn sort_fallible(xs: Array(Int)) -> Int =
  try {
    let s = Array.sort_by(xs, fn(x) => check_pos(x: x)?)
    Array.len(s)
  } catch {
    Zero => -1,
    Negative(n) => n,
  }

fn filter_with_sync_cap(xs: Array(Int)) -> Array(Int) uses { Counter } =
  Array.filter(xs, fn(x) => Counter.bump(n: x) > 10)

fn attempt_with_sync_cap(x: Int) -> Int uses { Counter } =
  match Outcome.attempt(fn() => check_pos(x: Counter.bump(n: x))) {
    Ok(v) => v,
    Fail(Zero) => -100,
    Fail(Negative(n)) => n,
  }

pub export fn run_filter_with_cap(xs: Array(Int)) -> Array(Int) =
  with_layer(FixedCounter, fn() => filter_with_sync_cap(xs: xs))

pub export fn run_attempt_with_cap(x: Int) -> Int =
  with_layer(FixedCounter, fn() => attempt_with_sync_cap(x: x))

pub export fn attempt_obj_ok(x: Int) -> Array(Int) =
  match Outcome.attempt(fn() => if x < 0 { fail Zero } else { [x, x + 1] }) {
    Ok(xs) => xs,
    Fail(Zero) => [],
    Fail(Negative(_)) => [],
  }
`;

// Pure module for 0 B overhead gate
const PURE_SRC = `module P1.Pure
level L1

pub export fn add(a: Int, b: Int) -> Int = a + b
`;

function makeRng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function main() {
  console.log(`[diff_phase6b_p1] Engine=${ENGINE} bin=${BIN}`);

  // =========================================================================
  // Setup projects & build JS, JS --runtime-check-specs, and C99 (O2 + ASan/UBSan)
  // =========================================================================
  const p1Dir = makeTmp("taut_p6b_p1_");
  writeProjFile(p1Dir, "taut.toml", `[package]\nname = "p1suite"\nversion = "0.1.0"\n`);
  writeProjFile(p1Dir, "src/P1/Suite.tt", P1_MOD_SRC);

  const jsOut = join(p1Dir, "out_js");
  const rJs = runBin(BIN, ["build", "--js", "--no-cache", p1Dir, "--out", jsOut, "--json"]);
  check(rJs.status === 0, `tautc build --js failed:\n${rJs.stdout}\n${rJs.stderr}`);
  const jsMeta = JSON.parse(rJs.stdout.trim());
  const jsRel: string = jsMeta.modules?.[0]?.js ?? jsMeta.modules?.[0]?.js_file ?? "P1.Suite.mjs";
  const resolveMjs = (dir: string, rel: string) => {
    for (const cand of [join(dir, rel), join(dir, "P1.Suite.mjs"), join(dir, "P1", "Suite.mjs"), join(dir, "Suite.mjs")]) {
      if (existsSync(cand)) return cand;
    }
    throw new Error(`No emitted .mjs found in ${dir} (meta=${JSON.stringify(jsMeta)})`);
  };

  const jsSpecOut = join(p1Dir, "out_js_spec");
  const rJsSpec = runBin(BIN, ["build", "--js", "--runtime-check-specs", "--no-cache", p1Dir, "--out", jsSpecOut, "--json"]);
  check(rJsSpec.status === 0, `tautc build --js --runtime-check-specs failed:\n${rJsSpec.stdout}\n${rJsSpec.stderr}`);

  const cOut = join(p1Dir, "out_c");
  const rC = runBin(BIN, ["build", "--native", "--no-cache", p1Dir, "--out", cOut, "--json"]);
  check(rC.status === 0, `tautc build --native failed:\n${rC.stdout}\n${rC.stderr}`);
  const { w2: cW2, san: cSan } = compileC99(cOut, "p1suite");

  const jsMod = await import(pathToFileURL(resolveMjs(jsOut, jsRel)).href);
  const jsSpecMod = await import(pathToFileURL(resolveMjs(jsSpecOut, jsRel)).href);

  // Helper: run a function across ALL 4 backends (interp, JS, JS --runtime-check-specs, C99 O2 + ASan/UBSan)
  function checkAll4(fnName: string, args: any[], expected: any, skipInterp = false) {
    const argsJson = JSON.stringify(args);
    const expStr = JSON.stringify(normVal(expected));

    // 1. JS normal
    const jv = normVal(unwrapJs(jsMod[fnName](...args), `JS ${fnName}`));
    check(JSON.stringify(jv) === expStr, `${fnName}(${argsJson}) JS mismatch: got ${JSON.stringify(jv)}, exp ${expStr}`);

    // 2. JS --runtime-check-specs
    const jsv = normVal(unwrapJs(jsSpecMod[fnName](...args), `JS-specs ${fnName}`));
    check(JSON.stringify(jsv) === expStr, `${fnName}(${argsJson}) JS-specs mismatch: got ${JSON.stringify(jsv)}, exp ${expStr}`);

    // 3. C99 -O2
    const cw = runNativeJson(cW2, `P1.Suite.${fnName}`, argsJson);
    check(cw.status === 0, `${fnName}(${argsJson}) C99-O2 failed: ${cw.stderr}`);
    const cwv = normVal(unwrapJs(cw.parsed, `C99-O2 ${fnName}`));
    check(JSON.stringify(cwv) === expStr, `${fnName}(${argsJson}) C99-O2 mismatch: got ${JSON.stringify(cwv)}, exp ${expStr}`);

    // 4. C99 ASan + UBSan + RC leak check
    const cs = runNativeJson(cSan, `P1.Suite.${fnName}`, argsJson);
    check(cs.status === 0 && cs.signal === null, `${fnName}(${argsJson}) C99-ASan/UBSan failed: ${cs.stderr}`);
    const csv = normVal(unwrapJs(cs.parsed, `C99-ASan ${fnName}`));
    check(JSON.stringify(csv) === expStr, `${fnName}(${argsJson}) C99-ASan mismatch: got ${JSON.stringify(csv)}, exp ${expStr}`);
    if (cs.rc) {
      check(cs.rc.allocs === cs.rc.frees, `${fnName}(${argsJson}) C99 RC leak: allocs=${cs.rc.allocs} frees=${cs.rc.frees}`);
    }

    // 5. Reference interpreter (`tautc run`)
    if (!skipInterp) {
      const taggedArgs = JSON.stringify(args.map((a) => toTagged(a)));
      const ir = runBin(BIN, ["run", p1Dir, "--fn", `P1.Suite.${fnName}`, "--args", taggedArgs, "--json"]);
      check(ir.status === 0, `${fnName}(${argsJson}) interp failed: ${ir.stdout}\n${ir.stderr}`);
      const ij = JSON.parse(ir.stdout.trim());
      check(ij.status === "ok", `${fnName}(${argsJson}) interp not ok: ${ir.stdout}`);
      const iv = normVal(ij.value);
      check(JSON.stringify(iv) === expStr, `${fnName}(${argsJson}) interp mismatch: got ${JSON.stringify(iv)}, exp ${expStr}`);
    }
  }

  // =========================================================================
  // §1 Exhaustive Small-Domain Edge Cases Across ALL 4 Backends
  // =========================================================================
  const ALL_ECMA_WS = [
    "\t", "\n", "\v", "\f", "\r", " ",
    "\u00A0", "\u1680",
    "\u2000", "\u2001", "\u2002", "\u2003", "\u2004", "\u2005", "\u2006", "\u2007", "\u2008", "\u2009", "\u200A",
    "\u2028", "\u2029", "\u202F", "\u205F", "\u3000", "\uFEFF",
  ];
  const allWsPrefix = ALL_ECMA_WS.join("");
  checkAll4("t_trim", [""], "");
  checkAll4("t_trim", [allWsPrefix], "");
  checkAll4("t_trim", [`${allWsPrefix}a😀b${allWsPrefix}`], "a😀b");
  checkAll4("t_trim_start", [`\u00A0\uFEFF\u3000hi `], "hi ");
  checkAll4("t_trim_end", [` hi\u2028\u2029\uFEFF`], " hi");
  checkAll4("t_has_ws", [""], false);
  checkAll4("t_has_ws", ["abc😀"], false);
  for (const ws of ALL_ECMA_WS) {
    checkAll4("t_has_ws", [`x${ws}y`], true, true);
    checkAll4("t_trim", [`${ws}k${ws}`], "k", true);
  }
  // U+180E is NOT ECMAScript WhiteSpace!
  checkAll4("t_has_ws", ["\u180E"], false);
  checkAll4("t_trim", ["\u180Ehi\u180E"], "\u180Ehi\u180E");

  // split / split_once / lines / join / contains / starts_with / ends_with / replace_all / repeat / case / scalars
  checkAll4("t_split", ["", ","], [""]);
  checkAll4("t_split", ["", ""], []);
  checkAll4("t_split", ["a😀b", ""], ["a", "😀", "b"]);
  checkAll4("t_split", ["a,,b,", ","], ["a", "", "b", ""]);
  checkAll4("t_split_once", ["a:b:c", ":"], { tag: "Some", value: ["a", "b:c"] });
  checkAll4("t_split_once", ["abc", ":"], { tag: "None" });
  checkAll4("t_split_once", ["a😀b", ""], { tag: "Some", value: ["", "a😀b"] });
  checkAll4("t_lines", [""], []);
  checkAll4("t_lines", ["\n"], [""]);
  checkAll4("t_lines", ["\r\n"], [""]);
  checkAll4("t_lines", ["a\r\nb\nc\r\n"], ["a", "b", "c"]);
  checkAll4("t_lines", ["a\n\nb"], ["a", "", "b"]);
  checkAll4("t_lines", ["a\rb"], ["a\rb"]);
  checkAll4("t_join", [[], ","], "");
  checkAll4("t_join", [["a", "😀", "b"], "🔥"], "a🔥😀🔥b");
  checkAll4("t_contains", ["a😀b", "😀"], true);
  checkAll4("t_contains", ["a😀b", ""], true);
  checkAll4("t_contains", ["a😀b", "z"], false);
  checkAll4("t_starts_with", ["😀abc", "😀"], true);
  checkAll4("t_ends_with", ["abc😀", "😀"], true);
  checkAll4("t_replace_all", ["a+b+c", "+", "$&$$$1"], "a$&$$$1b$&$$$1c");
  checkAll4("t_replace_all", ["aaa", "aa", "X"], "Xa");
  checkAll4("t_replace_all", ["a😀b", "", "-"], "-a-😀-b-");
  checkAll4("t_repeat", ["😀", 0], "");
  checkAll4("t_repeat", ["😀", 3], "😀😀😀");
  checkAll4("t_lower", ["AbC-123-Café-Σ-😀"], "abc-123-café-Σ-😀");
  checkAll4("t_upper", ["AbC-123-Café-σ-😀"], "ABC-123-CAFé-σ-😀");
  checkAll4("t_scalars", ["aé😀"], [97, 233, 128512]);
  checkAll4("t_from_scalars", [[97, 233, 128512]], "aé😀");
  checkAll4("t_from_scalars", [[]], "");
  checkAll4("t_slice_u16", ["a😀b", 0, 1], { tag: "Some", value: "a" });
  checkAll4("t_slice_u16", ["a😀b", 1, 3], { tag: "Some", value: "😀" });
  checkAll4("t_slice_u16", ["a😀b", 3, 4], { tag: "Some", value: "b" });
  checkAll4("t_slice_u16", ["a😀b", 0, 2], { tag: "None" });
  checkAll4("t_slice_u16", ["a😀b", 2, 4], { tag: "None" });
  checkAll4("t_slice_u16", ["a😀b", -1, 1], { tag: "None" });
  checkAll4("t_slice_u16", ["a😀b", 3, 2], { tag: "None" });
  checkAll4("t_slice_u16", ["a😀b", 0, 5], { tag: "None" });
  checkAll4("t_index_u16", ["a😀b", "b"], { tag: "Some", value: 3 });
  checkAll4("t_index_u16", ["a😀b", "😀"], { tag: "Some", value: 1 });
  checkAll4("t_index_u16", ["a😀b", "z"], { tag: "None" });
  checkAll4("t_pad_start", ["😀", 4, "🔥💧"], "🔥💧🔥😀");
  checkAll4("t_pad_start", ["abcd", 2, "0"], "abcd");
  checkAll4("t_pad_start", ["a", 4, ""], "a");
  checkAll4("t_pipe_chain", ["  \u3000HeLLo\uFEFF "], "hello");

  // Core.Int edge cases
  const I53_MAX = 9007199254740991;
  const I53_MIN = -9007199254740991;
  checkAll4("i_abs", [0], 0);
  checkAll4("i_abs", [-42], 42);
  checkAll4("i_abs", [I53_MIN], I53_MAX);
  checkAll4("i_abs", [I53_MAX], I53_MAX);
  checkAll4("i_min", [I53_MIN, I53_MAX], I53_MIN);
  checkAll4("i_max", [I53_MIN, I53_MAX], I53_MAX);
  checkAll4("i_clamp", [-10, 0, 5], 0);
  checkAll4("i_clamp", [3, 0, 5], 3);
  checkAll4("i_clamp", [99, 0, 5], 5);
  checkAll4("i_parse", ["0"], { tag: "Some", value: 0 });
  checkAll4("i_parse", ["-0"], { tag: "Some", value: 0 });
  checkAll4("i_parse", ["9007199254740991"], { tag: "Some", value: I53_MAX });
  checkAll4("i_parse", ["-9007199254740991"], { tag: "Some", value: I53_MIN });
  checkAll4("i_parse", ["9007199254740992"], { tag: "None" });
  checkAll4("i_parse", ["-9007199254740992"], { tag: "None" });
  checkAll4("i_parse", ["+1"], { tag: "None" });
  checkAll4("i_parse", [" 1"], { tag: "None" });
  checkAll4("i_parse", ["1 "], { tag: "None" });
  checkAll4("i_parse", [""], { tag: "None" });
  checkAll4("i_parse", ["-"], { tag: "None" });
  checkAll4("i_parse", ["12a"], { tag: "None" });
  checkAll4("i_to_text", [0], "0");
  checkAll4("i_to_text", [I53_MIN], "-9007199254740991");
  checkAll4("i_to_text", [I53_MAX], "9007199254740991");
  checkAll4("i_pow", [0, 0], 1);
  checkAll4("i_pow", [2, 52], 4503599627370496);
  checkAll4("i_pow", [-2, 51], -2251799813685248);
  checkAll4("i_pow", [1, I53_MAX], 1);
  checkAll4("i_pow", [-1, I53_MAX], -1);
  checkAll4("i_pow", [-1, I53_MAX - 1], 1);

  // Core.Decimal edge cases
  checkAll4("d_parse2", ["0"], { tag: "Some", value: "0.00" });
  checkAll4("d_parse2", ["-0.00"], { tag: "Some", value: "0.00" });
  checkAll4("d_parse2", ["12.3"], { tag: "Some", value: "12.30" });
  checkAll4("d_parse2", ["-99.05"], { tag: "Some", value: "-99.05" });
  checkAll4("d_parse2", ["1.234"], { tag: "None" });
  checkAll4("d_parse2", [".5"], { tag: "None" });
  checkAll4("d_parse2", ["1."], { tag: "None" });
  checkAll4("d_parse2", ["+1.00"], { tag: "None" });
  checkAll4("d_parse2", [" 1.00"], { tag: "None" });
  checkAll4("d_parse2", ["90071992547410.00"], { tag: "None" });
  checkAll4("d_parse6", ["0.000001"], { tag: "Some", value: "0.000001" });
  checkAll4("d_ops2", ["-12.50", "3.25"], ["12.50", "-12.50", "3.25", "-1"]);
  checkAll4("d_ops2", ["3.25", "3.25"], ["3.25", "3.25", "3.25", "0"]);
  checkAll4("d_ops2", ["7.00", "3.25"], ["7.00", "3.25", "7.00", "1"]);

  // Core.Array edge cases + stability + scalar sort
  checkAll4("a_filter_pos", [[-2, 0, 3, -1, 5]], [3, 5]);
  checkAll4("a_filter_map_parse", [["10", "nope", "-5", " 3", "0"]], [10, -5, 0]);
  checkAll4("a_flat_map_dup", [[1, 2, 3]], [1, 10, 2, 20, 3, 30]);
  checkAll4("a_find_gt", [[1, 4, 2, 9], 3], { tag: "Some", value: 4 });
  checkAll4("a_find_gt", [[1, 2], 5], { tag: "None" });
  checkAll4("a_find_index_gt", [[1, 4, 2, 9], 3], { tag: "Some", value: 1 });
  checkAll4("a_find_index_gt", [[1, 2], 5], { tag: "None" });
  checkAll4("a_any_gt", [[1, 4, 2], 3], true);
  checkAll4("a_any_gt", [[], 0], false);
  checkAll4("a_index_of", [["a", "😀", "b"], "😀"], { tag: "Some", value: 1 });
  checkAll4("a_index_of", [["a", "b"], "z"], { tag: "None" });
  checkAll4("a_first", [[]], { tag: "None" });
  checkAll4("a_first", [[7, 8, 9]], { tag: "Some", value: 7 });
  checkAll4("a_last", [[]], { tag: "None" });
  checkAll4("a_last", [[7, 8, 9]], { tag: "Some", value: 9 });
  checkAll4("a_take", [[1, 2, 3], -2], []);
  checkAll4("a_take", [[1, 2, 3], 2], [1, 2]);
  checkAll4("a_take", [[1, 2, 3], 9], [1, 2, 3]);
  checkAll4("a_drop", [[1, 2, 3], -2], [1, 2, 3]);
  checkAll4("a_drop", [[1, 2, 3], 2], [3]);
  checkAll4("a_drop", [[1, 2, 3], 9], []);
  checkAll4("a_reverse", [["a", "😀", "c"]], ["c", "😀", "a"]);
  checkAll4(
    "a_sort_by_key",
    [[{ key: 2, id: 1 }, { key: 1, id: 2 }, { key: 2, id: 3 }, { key: 1, id: 4 }, { key: 2, id: 5 }]],
    [{ key: 1, id: 2 }, { key: 1, id: 4 }, { key: 2, id: 1 }, { key: 2, id: 3 }, { key: 2, id: 5 }],
  );
  checkAll4("a_sort_text_scalar", [["😀", "\uE000", "a"]], ["a", "\uE000", "😀"]);
  checkAll4("gen_ord_text", ["\uE000", "😀"], true);
  checkAll4("gen_ord_text", ["😀", "\uE000"], false);
  checkAll4("a_zip", [[1, 2, 3], ["x", "y"]], [[1, "x"], [2, "y"]]);
  checkAll4("a_dedupe_mod3", [[4, 1, 7, 2, 5, 3, 6]], [4, 2, 3]);
  checkAll4("a_partition_even", [[1, 2, 3, 4, 5]], [[2, 4], [1, 3, 5]]);
  checkAll4("a_group_mod3", [[4, 2, 7, 3, 5, 1]], [[1, [4, 7, 1]], [2, [2, 5]], [0, [3]]]);
  checkAll4("a_is_perm", [[1, 1, 2], [1, 2, 1]], true);
  checkAll4("a_is_perm", [[1, 1, 2], [1, 2, 2]], false);
  checkAll4("a_slice_concat", [[10, 20, 30, 40], 2], [10, 20, 30, 40]);

  console.log(`  [§1] Exhaustive small-domain 4-backend parity (${totalChecks} checks): OK`);

  // =========================================================================
  // §2 Trap Parity Across ALL 4 Backends
  // =========================================================================
  function checkAllTrap(fnName: string, args: any[]) {
    const argsJson = JSON.stringify(args);
    let jsTrapped = false;
    try {
      const r = jsMod[fnName](...args);
      if (r && typeof r === "object" && r.ok === false) jsTrapped = true;
    } catch {
      jsTrapped = true;
    }
    check(jsTrapped, `${fnName}(${argsJson}) must trap in JS`);
    let jsSpecTrapped = false;
    try {
      const r = jsSpecMod[fnName](...args);
      if (r && typeof r === "object" && r.ok === false) jsSpecTrapped = true;
    } catch {
      jsSpecTrapped = true;
    }
    check(jsSpecTrapped, `${fnName}(${argsJson}) must trap in JS-specs`);
    const cw = runNativeJson(cW2, `P1.Suite.${fnName}`, argsJson);
    check(cw.status !== 0, `${fnName}(${argsJson}) must trap in C99-O2`);
    const cs = runNativeJson(cSan, `P1.Suite.${fnName}`, argsJson);
    check(cs.status !== 0, `${fnName}(${argsJson}) must trap in C99-ASan`);
    const taggedArgs = JSON.stringify(args.map((a) => toTagged(a)));
    const ir = runBin(BIN, ["run", p1Dir, "--fn", `P1.Suite.${fnName}`, "--args", taggedArgs, "--json"]);
    check(ir.status !== 0 || JSON.parse(ir.stdout.trim()).status !== "ok", `${fnName}(${argsJson}) must trap in interp`);
  }

  checkAllTrap("t_repeat", ["ab", -1]);
  checkAllTrap("t_from_scalars", [[-1]]);
  checkAllTrap("t_from_scalars", [[0xD800]]);
  checkAllTrap("t_from_scalars", [[0xDFFF]]);
  checkAllTrap("t_from_scalars", [[0x110000]]);
  checkAllTrap("i_clamp", [5, 10, 2]);
  checkAllTrap("i_pow", [2, -1]);
  checkAllTrap("i_pow", [2, 53]);
  // Regression (#136.3): Text.pad_start_scalars 64 MiB UTF-8 byte cap across all 4 backends + interp
  checkAllTrap("t_pad_start", ["a", 70000000, "x"]);
  checkAllTrap("t_pad_start", ["a", 20000000, "😀"]);
  console.log(`  [§2] Trap parity across all 4 backends (${totalChecks} checks): OK`);

  // =========================================================================
  // §3 Outcome.attempt, Sync HOF Effect/Error Discipline & Explicit-Unit Rejections
  // =========================================================================
  {
    const effDir = makeTmp("taut_p6b_eff_");
    writeProjFile(effDir, "taut.toml", `[package]\nname = "p1eff"\nversion = "0.1.0"\n`);
    writeProjFile(effDir, "src/P1/Effects.tt", OUTCOME_HOF_SRC);

    const effJsOut = join(effDir, "out_js");
    const rEff = runBin(BIN, ["build", "--js", "--no-cache", effDir, "--out", effJsOut, "--json"]);
    check(rEff.status === 0, `Outcome/Effects JS build failed:\n${rEff.stdout}\n${rEff.stderr}`);
    const effMeta = JSON.parse(rEff.stdout.trim());
    const effRel: string = effMeta.modules?.[0]?.js ?? effMeta.modules?.[0]?.js_file ?? "P1.Effects.mjs";
    const effPath = [join(effJsOut, effRel), join(effJsOut, "P1.Effects.mjs"), join(effJsOut, "P1", "Effects.mjs"), join(effJsOut, "Effects.mjs")].find((p) => existsSync(p));
    check(Boolean(effPath), `Effects .mjs not found: ${JSON.stringify(effMeta)}`);
    const effMod = await import(pathToFileURL(effPath!).href);

    for (const [fnName, args, expected] of [
      ["attempt_ok", [5], 10],
      ["attempt_ok", [0], -100],
      ["attempt_ok", [-7], -7],
      ["try_filter_fallible", [[1, 3, 5]], 2],
      ["try_filter_fallible", [[3, 0, 5]], -1],
      ["try_filter_fallible", [[3, -9, 5]], -9],
      ["sort_fallible", [[3, 1, 2]], 3],
      ["sort_fallible", [[3, 0, 2]], -1],
      ["run_filter_with_cap", [[1, 4, 2, 5]], [4, 5]],
      ["run_attempt_with_cap", [4], 24],
      ["run_attempt_with_cap", [0], -100],
    ] as Array<[string, any[], any]>) {
      const jv = normVal(unwrapJs(effMod[fnName](...args), `Effects.${fnName}`));
      check(JSON.stringify(jv) === JSON.stringify(expected), `Effects.${fnName} JS got ${JSON.stringify(jv)} exp ${JSON.stringify(expected)}`);
      const taggedArgs = JSON.stringify(args.map((a) => toTagged(a)));
      const ir = runBin(BIN, ["run", effDir, "--fn", `P1.Effects.${fnName}`, "--args", taggedArgs, "--json"]);
      check(ir.status === 0, `Effects.${fnName} interp failed: ${ir.stdout}\n${ir.stderr}`);
      const ij = JSON.parse(ir.stdout.trim());
      check(ij.status === "ok" && JSON.stringify(normVal(ij.value)) === JSON.stringify(expected), `Effects.${fnName} interp mismatch: ${ir.stdout}`);
    }

    // 1. Ambiguous Text.slice / Text.index_of / Text.len MUST remain rejected!
    for (const badText of [
      `module T.Bad1\nlevel L1\nimport Core.Text\npub fn f(s: Text) -> Text = Text.slice(s, 0, 1)\n`,
      `module T.Bad2\nlevel L1\nimport Core.Text\npub fn f(s: Text) -> Option(Int) = Text.index_of(s, "a")\n`,
      `module T.Bad3\nlevel L1\nimport Core.Text\npub fn f(s: Text) -> Int = Text.len(s)\n`,
    ]) {
      const tj = typecheckStdin(badText);
      check(!tj.ok && tj.diagnostics.some((d) => d.code === "UnknownField"), `Ambiguous Text op must fail UnknownField: ${JSON.stringify(tj)}`);
    }

    // 2. Sync Array HOFs MUST reject Async callbacks!
    const badAsyncHof = typecheckStdin(`module T.BadAsync
level L1
import Core.Array
pub cap Net { fn fetch(x: Int) -> Int uses { Async } }
pub fn f(xs: Array(Int)) -> Array(Int) uses { Net, Async } =
  Array.filter(xs, fn(x) => Net.fetch(x: x).await > 0)
`);
    check(!badAsyncHof.ok, `Sync Array.filter with Async callback must fail typecheck`);

    // 3. Outcome.attempt MUST reject multi-error callbacks!
    const badMultiErr = typecheckStdin(`module T.BadMulti
level L1
import Core.Outcome
pub error E1 = | A
pub error E2 = | B
fn boom(x: Int) -> Int fails { E1, E2 } = if x == 0 { fail A } else { fail B }
pub fn f(x: Int) -> Outcome(Int, E1) = Outcome.attempt(fn() => boom(x: x))
`);
    check(!badMultiErr.ok, `Outcome.attempt with multiple error types must fail typecheck`);

    // 4. Outcome.attempt MUST reject Async callbacks!
    const badAsyncAttempt = typecheckStdin(`module T.BadAttemptAsync
level L1
import Core.Outcome
pub error E1 = | A
pub cap Net { fn fetch(x: Int) -> Int uses { Async } fails { E1 } }
pub fn f(x: Int) -> Outcome(Int, E1) uses { Net, Async } =
  Outcome.attempt(fn() => Net.fetch(x: x).await)
`);
    check(!badAsyncAttempt.ok, `Outcome.attempt with Async callback must fail typecheck`);

    const effRawMod = await import(pathToFileURL(join(effJsOut, "_internal", "P1.Effects.mjs")).href);
    // Regression (#136.2): Object.prototype._fail = true must NOT hijack Outcome.attempt returning objects/arrays
    try {
      (Object.prototype as any)._fail = true;
      const ao = effRawMod._fn$P1_DEffects$attempt_obj_ok$raw(7);
      check(Array.isArray(ao) && ao.length === 2 && ao[0] === 7 && ao[1] === 8, `Outcome.attempt polluted by Object.prototype._fail: ${JSON.stringify(ao)}`);
    } finally {
      delete (Object.prototype as any)._fail;
    }

    console.log(`  [§3] Outcome.attempt, sync HOF effects/errors & explicit-unit rejections (${totalChecks} checks): OK`);
  }

  // =========================================================================
  // §4 Hostile-JS Monkey-Patch & Prototype-Pollution Immunity
  // =========================================================================
  {
    const rawMod = await import(pathToFileURL(join(jsOut, "_internal", "P1.Suite.mjs")).href);
    const saved = {
      strSlice: String.prototype.slice,
      strIndexOf: String.prototype.indexOf,
      strStartsWith: String.prototype.startsWith,
      strEndsWith: String.prototype.endsWith,
      strCharCodeAt: String.prototype.charCodeAt,
      strCodePointAt: String.prototype.codePointAt,
      strFromCodePoint: String.fromCodePoint,
      arrPush: Array.prototype.push,
      arrSlice: Array.prototype.slice,
      arrJoin: Array.prototype.join,
      arrIsArray: Array.isArray,
      objKeys: Object.keys,
      objHasOwn: Object.hasOwn,
      numToStr: Number.prototype.toString,
      numIsSafe: Number.isSafeInteger,
      mathFloor: Math.floor,
    };
    try {
      const poison = () => { throw new Error("MONKEY_PATCHED"); };
      (String.prototype as any).slice = poison;
      (String.prototype as any).indexOf = poison;
      (String.prototype as any).startsWith = poison;
      (String.prototype as any).endsWith = poison;
      (String.prototype as any).charCodeAt = poison;
      (String.prototype as any).codePointAt = poison;
      (String as any).fromCodePoint = poison;
      (Array.prototype as any).push = poison;
      (Array.prototype as any).slice = poison;
      (Array.prototype as any).join = poison;
      (Array as any).isArray = poison;
      (Object as any).keys = poison;
      (Object as any).hasOwn = poison;
      (Number.prototype as any).toString = poison;
      (Number as any).isSafeInteger = poison;
      (Math as any).floor = poison;

      check(rawMod._fn$P1_DSuite$t_trim$raw("\uFEFF  hi😀 \u3000") === "hi😀", "monkey-patch t_trim");
      check(rawMod._fn$P1_DSuite$t_replace_all$raw("a+b", "+", "-") === "a-b", "monkey-patch t_replace_all");
      check(rawMod._fn$P1_DSuite$t_repeat$raw("ab", 3) === "ababab", "monkey-patch t_repeat");
      check(rawMod._fn$P1_DSuite$t_lower$raw("AbC") === "abc", "monkey-patch t_lower");
      check(rawMod._fn$P1_DSuite$t_from_scalars$raw([97, 128512]) === "a😀", "monkey-patch t_from_scalars");
      check(rawMod._fn$P1_DSuite$t_starts_with$raw("abc", "ab") === true, "monkey-patch t_starts_with");
      check(rawMod._fn$P1_DSuite$t_ends_with$raw("abc", "bc") === true, "monkey-patch t_ends_with");
      check(rawMod._fn$P1_DSuite$t_contains$raw("abc", "b") === true, "monkey-patch t_contains");
      check(rawMod._fn$P1_DSuite$i_to_text$raw(-42) === "-42", "monkey-patch i_to_text");
      check(rawMod._fn$P1_DSuite$i_parse$raw("12345")._0 === 12345, "monkey-patch i_parse");
      check(rawMod._fn$P1_DSuite$t_slice_u16$raw("a😀b", 1, 3)._0 === "😀", "monkey-patch t_slice_u16");
      const sorted = rawMod._fn$P1_DSuite$a_sort_text_scalar$raw(["😀", "\uE000", "a"]);
      check(sorted[0] === "a" && sorted[1] === "\uE000" && sorted[2] === "😀", "monkey-patch a_sort_text_scalar");
      const filt = rawMod._fn$P1_DSuite$a_filter_pos$raw([-1, 2, -3, 4]);
      check(filt.length === 2 && filt[0] === 2 && filt[1] === 4, "monkey-patch a_filter_pos");
    } finally {
      String.prototype.slice = saved.strSlice;
      String.prototype.indexOf = saved.strIndexOf;
      String.prototype.startsWith = saved.strStartsWith;
      String.prototype.endsWith = saved.strEndsWith;
      String.prototype.charCodeAt = saved.strCharCodeAt;
      String.prototype.codePointAt = saved.strCodePointAt;
      String.fromCodePoint = saved.strFromCodePoint;
      Array.prototype.push = saved.arrPush;
      Array.prototype.slice = saved.arrSlice;
      Array.prototype.join = saved.arrJoin;
      Array.isArray = saved.arrIsArray;
      Object.keys = saved.objKeys;
      Object.hasOwn = saved.objHasOwn;
      Number.prototype.toString = saved.numToStr;
      Number.isSafeInteger = saved.numIsSafe;
      Math.floor = saved.mathFloor;
    }

    // Regression (#136.1): post-load Object.freeze monkey-patch BEFORE first lazy _p1_none() call
    {
      const freshMod = await import(`${pathToFileURL(join(jsOut, "_internal", "P1.Suite.mjs")).href}?fresh_freeze=1`);
      const origFreeze = Object.freeze;
      try {
        (Object as any).freeze = () => { throw new Error("FREEZE_POISONED"); };
        const noneRes = freshMod._fn$P1_DSuite$i_parse$raw("not_an_int");
        check(noneRes._tag === 0, `post-load Object.freeze poison broke _p1_none(): ${JSON.stringify(noneRes)}`);
      } finally {
        Object.freeze = origFreeze;
      }
    }

    // Regression (#136.2): Object.prototype._fail = true must NOT hijack P1 Array HOFs returning objects/arrays/Options
    {
      try {
        (Object.prototype as any)._fail = true;
        const fm = rawMod._fn$P1_DSuite$a_filter_map_parse$raw(["1", "nope", "3"]);
        check(Array.isArray(fm) && fm.length === 2 && fm[0] === 1 && fm[1] === 3, `filter_map polluted by _fail: ${JSON.stringify(fm)}`);
        const flm = rawMod._fn$P1_DSuite$a_flat_map_dup$raw([1, 2]);
        check(Array.isArray(flm) && flm.length === 4 && flm[0] === 1 && flm[3] === 20, `flat_map polluted by _fail: ${JSON.stringify(flm)}`);
        const dd = rawMod._fn$P1_DSuite$a_dedupe_pair$raw([4, 1, 2]);
        check(Array.isArray(dd) && dd.length === 2 && dd[0] === 4 && dd[1] === 2, `dedupe_by polluted by _fail: ${JSON.stringify(dd)}`);
        const gb = rawMod._fn$P1_DSuite$a_group_pair$raw([4, 2, 7]);
        check(Array.isArray(gb) && gb.length === 2 && gb[0][0][0] === 1 && gb[0][1].length === 2, `group_by polluted by _fail: ${JSON.stringify(gb)}`);
        const sb = rawMod._fn$P1_DSuite$a_sort_text_scalar$raw(["😀", "\uE000", "a"]);
        check(Array.isArray(sb) && sb[0] === "a" && sb[1] === "\uE000" && sb[2] === "😀", `sort_by polluted by _fail: ${JSON.stringify(sb)}`);
      } finally {
        delete (Object.prototype as any)._fail;
      }
    }
    console.log(`  [§4] Hostile-JS monkey-patch & prototype-pollution immunity (${totalChecks} checks): OK`);
  }

  // =========================================================================
  // §5 Pay-as-you-go 0 B Overhead Gate for Pure Modules
  // =========================================================================
  {
    const pureDir = makeTmp("taut_p6b_pure_");
    writeProjFile(pureDir, "taut.toml", `[package]\nname = "p1pure"\nversion = "0.1.0"\n`);
    writeProjFile(pureDir, "src/P1/Pure.tt", PURE_SRC);
    const pureOut = join(pureDir, "out_js");
    const rP = runBin(BIN, ["build", "--js", "--no-cache", pureDir, "--out", pureOut, "--json"]);
    check(rP.status === 0, `Pure build failed: ${rP.stderr}`);
    const pureMeta = JSON.parse(rP.stdout.trim());
    const pureRel: string = pureMeta.modules?.[0]?.js ?? pureMeta.modules?.[0]?.js_file ?? "P1.Pure.mjs";
    const purePath = [join(pureOut, pureRel), join(pureOut, "P1.Pure.mjs"), join(pureOut, "P1", "Pure.mjs"), join(pureOut, "Pure.mjs")].find((p) => existsSync(p));
    check(Boolean(purePath), `Pure .mjs not found: ${JSON.stringify(pureMeta)}`);
    const emitted = readFileSync(purePath!, "utf8");
    check(!emitted.includes("_p1_"), `Pure module must have 0 B P1 helper overhead, found _p1_ in:\n${emitted}`);
    console.log(`  [§5] Pay-as-you-go 0 B overhead gate (${totalChecks} checks): OK`);
  }

  // =========================================================================
  // §6 >= 100,000 Generated Property Checks Across ALL 4 Backends!
  // =========================================================================
  {
    const rng = makeRng(0x6B002026);
    const alphabet = [
      "a", "B", "z", "0", " ", "\t", "\n", "\r", "\u00A0", "\u3000", "\uFEFF", "\u180E",
      "é", "\uE000", "😀", "🔥", "-", ".", "+", ",",
    ];
    const randStr = (maxLen: number) => {
      const n = Math.floor(rng() * (maxLen + 1));
      let s = "";
      for (let i = 0; i < n; i++) s += alphabet[Math.floor(rng() * alphabet.length)];
      return s;
    };

    // 1,500 text tuples x 10 properties = 15,000 per backend x 4 backends = 60,000 checks
    const N_TEXT = 1500;
    const ss: string[] = [];
    const seps: string[] = [];
    const pads: string[] = [];
    for (let i = 0; i < N_TEXT; i++) {
      ss.push(randStr(10));
      seps.push(randStr(3));
      pads.push(randStr(3));
    }

    // 2,000 int/dec pairs x 5 properties = 10,000 per backend x 4 backends = 40,000 checks
    const N_NUM = 2000;
    const xs: number[] = [];
    const ys: number[] = [];
    const boundaryInts = [0, 1, -1, 42, -42, 9007199254740991, -9007199254740991, 9007199254740990, -9007199254740990];
    for (let i = 0; i < N_NUM; i++) {
      xs.push(i < boundaryInts.length ? boundaryInts[i] : Math.floor((rng() - 0.5) * 2000000));
      ys.push(i < boundaryInts.length ? boundaryInts[(i + 3) % boundaryInts.length] : Math.floor((rng() - 0.5) * 2000000));
    }

    // 1,000 arrays x 8 properties = 8,000 per backend x 4 backends = 32,000 checks
    const N_ARR = 1000;
    const arrs: number[][] = [];
    for (let i = 0; i < N_ARR; i++) {
      const len = Math.floor(rng() * 14);
      const a: number[] = [];
      for (let j = 0; j < len; j++) a.push(Math.floor((rng() - 0.5) * 30));
      arrs.push(a);
    }

    const expTextOk = N_TEXT * 10;
    const expNumOk = N_NUM * 5;
    const expArrOk = N_ARR * 8;

    checkAll4("prop_text_batch", [ss, seps, pads], expTextOk, true);
    checkAll4("prop_num_batch", [xs, ys], expNumOk, true);
    checkAll4("prop_arr_batch", [arrs], expArrOk, true);

    // Deterministic cross-check batch directly on taut_interp as well!
    const interpTextOk = 50 * 10;
    const interpNumOk = 60 * 5;
    const interpArrOk = 40 * 8;
    checkAll4("prop_text_batch", [ss.slice(0, 50), seps.slice(0, 50), pads.slice(0, 50)], interpTextOk, false);
    checkAll4("prop_num_batch", [xs.slice(0, 60), ys.slice(0, 60)], interpNumOk, false);
    checkAll4("prop_arr_batch", [arrs.slice(0, 40)], interpArrOk, false);

    const totalPropChecks = (expTextOk + expNumOk + expArrOk) * 4 + (interpTextOk + interpNumOk + interpArrOk) * 5;
    check(totalPropChecks >= 100_000, `Expected >= 100,000 generated property checks, ran ${totalPropChecks}`);
    console.log(`  [§6] Generated property checks across 4 backends + interp: ${totalPropChecks.toLocaleString()} checks OK!`);
  }

  console.log(`[diff_phase6b_p1] ALL PASSED on ${ENGINE} (assertions=${totalChecks})`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => {
    for (const d of tempDirs) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });
