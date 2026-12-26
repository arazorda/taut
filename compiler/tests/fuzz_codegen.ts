/**
 * Taut Phase 1 — 3-Way Differential Generated-Program Fuzzer (`fuzz_codegen.ts`)
 *
 * Cross-runtime safe on BOTH Bun 1.4.5 (JSC) and Node v26.15.1 (V8).
 *
 * Generates N deterministic randomized well-typed Taut programs (domains,
 * decimals, folds, `fail`/`?`/`try`/`catch`, closures, tail calls, generics,
 * structs, record updates, patterns, and contracts) and compares ALL 3 engines:
 *   1. Frozen Phase 0A Reference Interpreter (`interpreter.ts`)
 *   2. Native Blood `taut_interp` (`tautc __diff-eval`)
 *   3. Native Blood `taut_js` emitted ESM (`tautc build --js --runtime-check-specs`)
 *
 * Exits 0 ONLY when discrepancies === 0 across every generated program.
 *
 * Usage:
 *   bun run compiler/tests/fuzz_codegen.ts <path-to-tautc> [--seed N] [--programs N]
 *   node compiler/tests/fuzz_codegen.ts <path-to-tautc> [--seed N] [--programs N]
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TautTrap } from "../../phase0/0a-kernel/src/errors.ts";
import {
  type TautValue,
  runModuleFn,
  vBigInt,
  vBool,
  vDecimal53,
  vDomain,
  vInt,
  vInt32,
  vText,
  vWrapInt32,
} from "../../phase0/0a-kernel/src/interpreter.ts";
import { formatDecimal53 } from "../../phase0/0a-kernel/src/numerics.ts";
import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";
import { typecheckModule } from "../../phase0/0a-kernel/src/typecheck.ts";

// =============================================================================
// Deterministic PRNG (xorshift32)
// =============================================================================

function makeRng(seed0: number) {
  let s = ((seed0 * 2654435761) >>> 0) || 1;
  const next = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(next() * arr.length)]!;
  const bool = (p = 0.5) => next() < p;
  return { next, int, pick, bool };
}

type Rng = ReturnType<typeof makeRng>;

// =============================================================================
// Tagged Codec
// =============================================================================

type TaggedVal =
  | { k: "Int"; v: string }
  | { k: "Int32"; v: string }
  | { k: "WrapInt32"; v: number }
  | { k: "BigInt"; v: string }
  | { k: "Decimal53"; c: string; s: number }
  | { k: "DecimalBig"; c: string; s: number }
  | { k: "Bool"; v: boolean }
  | { k: "Text"; v: string }
  | { k: "Unit" }
  | { k: "Domain"; def: string; inner: TaggedVal }
  | { k: "Struct"; def: string; v: [string, TaggedVal][] }
  | { k: "Tuple"; v: TaggedVal[] }
  | { k: "Array"; v: TaggedVal[] }
  | { k: "Variant"; owner: string; tag: string; payload: null | TaggedVal | TaggedVal[] };

type EvalRes =
  | { status: "ok"; value: TaggedVal }
  | { status: "fail"; error: TaggedVal }
  | { status: "trap"; kind: string; message?: string };

function oracleToTagged(v: TautValue): TaggedVal {
  switch (v.kind) {
    case "Int": return { k: "Int", v: String(v.value) };
    case "Int32": return { k: "Int32", v: String(v.value) };
    case "WrapInt32": return { k: "WrapInt32", v: v.value | 0 };
    case "BigInt": return { k: "BigInt", v: v.value.toString() };
    case "Decimal53": return { k: "Decimal53", c: String(v.coeff), s: v.scale };
    case "DecimalBig": return { k: "DecimalBig", c: v.coeff.toString(), s: v.scale };
    case "Bool": return { k: "Bool", v: v.value };
    case "Text": return { k: "Text", v: v.value };
    case "Unit": return { k: "Unit" };
    case "Domain":
      return {
        k: "Domain",
        def: `${v.moduleName}.${v.name}`,
        inner: v.inner.kind === "Decimal53"
          ? { k: "Decimal53", c: String(v.inner.coeff), s: v.inner.scale }
          : { k: v.inner.kind as "Int", v: String((v.inner as any).value) },
      };
    case "Tuple": return { k: "Tuple", v: v.elements.map(oracleToTagged) };
    case "Array": return { k: "Array", v: v.elements.map(oracleToTagged) };
    case "Struct":
      return {
        k: "Struct",
        def: `${v.moduleName}.${v.name}`,
        v: [...v.fields.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, fv]) => [k, oracleToTagged(fv)]),
      };
    case "Variant":
      if (v.payload.kind === "Nullary") return { k: "Variant", owner: `${v.ownerModule}.${v.ownerName}`, tag: v.variant, payload: null };
      if (v.payload.kind === "Tuple") {
        return {
          k: "Variant",
          owner: `${v.ownerModule}.${v.ownerName}`,
          tag: v.variant,
          payload: v.payload.args.length === 1 ? oracleToTagged(v.payload.args[0]!) : v.payload.args.map(oracleToTagged),
        };
      }
      return {
        k: "Variant",
        owner: `${v.ownerModule}.${v.ownerName}`,
        tag: v.variant,
        payload: { k: "Struct", def: "", v: [...v.payload.fields.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, fv]) => [k, oracleToTagged(fv)]) },
      };
    default:
      throw new Error(`Unsupported oracle value: ${v.kind}`);
  }
}

function toJsFacadeArg(v: TautValue): unknown {
  switch (v.kind) {
    case "Int":
    case "Int32":
    case "WrapInt32":
    case "BigInt":
    case "Bool":
    case "Text":
      return v.value;
    case "Decimal53": return formatDecimal53(v.coeff, v.scale);
    case "DecimalBig": return fmtDecBigStr(v.coeff, v.scale);
    case "Domain":
      return v.inner.kind === "Decimal53" ? formatDecimal53(v.inner.coeff, v.inner.scale) : v.inner.value;
    default:
      return undefined;
  }
}

function fmtDecBigStr(c: bigint, s: number): string {
  const neg = c < 0n;
  const abs = neg ? -c : c;
  if (s === 0) return `${neg ? "-" : ""}${abs.toString()}`;
  const digits = abs.toString().padStart(s + 1, "0");
  return `${neg ? "-" : ""}${digits.slice(0, -s)}.${digits.slice(-s)}`;
}

function compareJsValue(actual: unknown, expected: TaggedVal): string | null {
  switch (expected.k) {
    case "Domain": return compareJsValue(actual, expected.inner);
    case "Int":
    case "Int32":
    case "WrapInt32": {
      const n = Number(expected.v);
      if (typeof actual !== "number" || actual !== n) return `expected ${expected.k} ${n}, got ${typeof actual} ${String(actual)}`;
      if (n === 0 && !Object.is(actual, 0)) return `expected +0, got -0`;
      return null;
    }
    case "BigInt":
      return typeof actual === "bigint" && actual === BigInt(expected.v) ? null : `expected ${expected.v}n, got ${String(actual)}`;
    case "Decimal53": {
      const s = formatDecimal53(Number(expected.c), expected.s);
      return actual === s ? null : `expected Decimal53 "${s}", got ${JSON.stringify(actual)}`;
    }
    case "DecimalBig": {
      const s = fmtDecBigStr(BigInt(expected.c), expected.s);
      return actual === s ? null : `expected DecimalBig "${s}", got ${JSON.stringify(actual)}`;
    }
    case "Bool":
      return actual === expected.v ? null : `expected ${expected.v}, got ${String(actual)}`;
    case "Text":
      return actual === expected.v ? null : `expected ${JSON.stringify(expected.v)}, got ${JSON.stringify(actual)}`;
    case "Unit":
      return actual === undefined ? null : `expected undefined, got ${String(actual)}`;
    case "Tuple":
    case "Array":
      if (!Array.isArray(actual) || actual.length !== expected.v.length) return `array len mismatch`;
      for (let i = 0; i < expected.v.length; i++) {
        const e = compareJsValue(actual[i], expected.v[i]!);
        if (e) return `[${i}]: ${e}`;
      }
      return null;
    default:
      return null;
  }
}

function compareEvalRes(a: EvalRes, b: EvalRes): string | null {
  if (a.status !== b.status) return `status ${a.status} vs ${b.status}`;
  if (a.status === "ok" && b.status === "ok") {
    return JSON.stringify(a.value) === JSON.stringify(b.value) ? null : `${JSON.stringify(a.value)} vs ${JSON.stringify(b.value)}`;
  }
  if (a.status === "fail" && b.status === "fail") {
    return JSON.stringify(a.error) === JSON.stringify(b.error) ? null : `${JSON.stringify(a.error)} vs ${JSON.stringify(b.error)}`;
  }
  if (a.status === "trap" && b.status === "trap") {
    return a.kind === b.kind ? null : `trap ${a.kind} vs ${b.kind}`;
  }
  return null;
}

// =============================================================================
// Program Generator (10 Diverse Syntactic/Semantic Families)
// =============================================================================

interface GenProg {
  family: string;
  modName: string;
  src: string;
  args: TautValue[];
}

function genProgram(idx: number, rng: Rng): GenProg {
  const modName = `Fuzz.P${idx}`;
  const hdr = `module ${modName}\nlevel L3\nrealm shared\nimport Core.Array\nimport Core.Decimal\n\n`;
  const fam = idx % 50;

  switch (fam) {
    case 0: {
      // Int arithmetic + sibling block scoping + if/else (no illegal shadowing!)
      const a = rng.int(-50, 50);
      const b = rng.int(-20, 20);
      const c = rng.int(1, 7);
      const op1 = rng.pick(["+", "-", "*"]);
      const op2 = rng.pick(["+", "-", "*"]);
      const src = `${hdr}pub export fn main(x: Int, y: Int) -> Int uses {} = {
  let t1 = (x ${op1} y)
  let t2 = if t1 > 0 { t1 ${op2} ${c} } else { 0 - t1 }
  let z = { let t3 = t2 + 1
    t3 }
  z ${op1} y
}
`;
      return { family: "arith-block-if", modName, src, args: [vInt(a), vInt(b)] };
    }
    case 1: {
      // Domain narrowing (valid & out-of-bounds!)
      const max = rng.int(20, 100);
      const n = rng.int(0, max + 15);
      const src = `${hdr}pub domain D = Int in 0..=${max}
pub export fn main(n: Int) -> D uses {} = {
  let a = D.from_int(n % ${Math.max(1, Math.floor(max / 2))})
  D.from_int(a + ${rng.int(1, max)})
}
`;
      return { family: "domain-narrow", modName, src, args: [vInt(n)] };
    }
    case 2: {
      // Decimal53 mul/div/add with HalfEven/Floor/Ceil/Trunc
      const mode = rng.pick(["HalfEven", "Floor", "Ceil", "Trunc"]);
      const op = rng.pick(["mul", "div"]);
      const a = rng.int(-5000, 5000);
      const b = rng.int(1, 500);
      const s2 = rng.pick([2, 3]);
      const call = op === "mul"
        ? `Decimal.mul(a, b, to: 2, round: ${mode})`
        : `Decimal.div(a, divisor: b, to: 2, round: ${mode})`;
      const src = `${hdr}pub export fn main(a: Decimal53(2), b: Decimal53(${s2})) -> Decimal53(2) uses {} = {
  let r = ${call}
  Decimal.mul_int(r, ${rng.int(-3, 3)})
}
`;
      return { family: `dec-${op}-${mode}`, modName, src, args: [vDecimal53(a, 2), vDecimal53(b, s2)] };
    }
    case 3: {
      // Array.fold (expr & stmt position) over Int / Int32 / WrapInt32
      const ty = rng.pick(["Int", "Int32", "WrapInt32"] as const);
      const k = ty === "Int" ? rng.int(-10, 10) : rng.int(1, 1_000_000_000);
      const exprPos = rng.bool();
      const body = exprPos
        ? `10 + Array.fold([x, 1, 2], init: 0, step: fn(acc, el) => acc + el)`
        : `let acc = Array.fold([x, 1, 2], init: ${rng.int(0, 5)}, step: fn(a, el) => a + el)\n  acc`;
      const src = ty === "Int"
        ? `${hdr}pub export fn main(x: Int) -> Int uses {} = {\n  ${body}\n}\n`
        : `${hdr}pub export fn main(x: ${ty}) -> ${ty} uses {} = {\n  let z: ${ty} = 0\n  let r = Array.fold([x, x], init: z, step: fn(a, el) => a + ${k})\n  r\n}\n`;
      const arg = ty === "Int" ? vInt(rng.int(-100, 100)) : ty === "Int32" ? vInt32(rng.int(0, 100)) : vWrapInt32(rng.int(0, 2_000_000_000));
      return { family: `fold-${ty}`, modName, src, args: [arg] };
    }
    case 4: {
      // fail / ? / try / catch with short-circuit && / || and CBV order
      const n = rng.int(-5, 5);
      const shape = rng.int(0, 2);
      const expr = shape === 0
        ? `if n < 0 && chk(n: n)? > 0 { 1 } else { 2 }`
        : shape === 1
          ? `let x = match n { 0 => 0, k => chk(n: k)?, }\n  x + 1`
          : `try { let y = chk(n: n)?\n  y * 2 } catch { Bad => 99, }`;
      const src = `${hdr}pub error E =
  | Bad
fn chk(n: Int) -> Int fails E = {
  if n < 0 { fail Bad }
  n
}
pub export fn main(n: Int) -> Int fails E uses {} = {
  ${expr}
}
`;
      return { family: "errors-try-q", modName, src, args: [vInt(n)] };
    }
    case 5: {
      // Tail recursion with closure capture (direct & tuple) — L1 (Phase 2 requires `decreases` on L2/L3)
      const n = rng.int(0, 12);
      const inTuple = rng.bool();
      const l1hdr = hdr.replace("level L3", "level L1");
      const src = inTuple
        ? `${l1hdr}fn go(n: Int, p: (Int, fn(Int) -> Int)) -> Int = {
  if n == 0 { let (_, f) = p
    f(0) } else { go(n: n - 1, p: (0, fn(y: Int) => y + n)) }
}
pub export fn main(n: Int) -> Int uses {} = { go(n: n, p: (0, fn(z: Int) => z)) }
`
        : `${l1hdr}fn go(n: Int, k: fn(Int) -> Int) -> Int = {
  if n == 0 { k(0) } else { go(n: n - 1, k: fn(y: Int) => y + n) }
}
pub export fn main(n: Int) -> Int uses {} = { go(n: n, k: fn(z: Int) => z) }
`;
      return { family: "tco-capture", modName, src, args: [vInt(n)] };
    }
    case 6: {
      // Struct + invariant + spread update
      const lo = rng.int(0, 10);
      const hi = rng.int(0, 10);
      const src = `${hdr}pub struct Pair { lo: Int, hi: Int }
  invariant self.lo <= self.hi
pub export fn main(a: Int, b: Int) -> Int uses {} = {
  let p = Pair { lo: a, hi: b }
  let q = Pair { ..p, hi: b + 1 }
  q.lo * 10 + q.hi
}
`;
      return { family: "struct-inv-spread", modName, src, args: [vInt(lo), vInt(hi)] };
    }
    case 7: {
      // Record-variant construction out of order + or-pattern + rest
      const x = rng.int(1, 50);
      const y = rng.int(1, 50);
      const src = `${hdr}pub type Item =
  | Box { w: Int, h: Int }
  | Dot { r: Int }
  | Empty
pub export fn main(x: Int, y: Int) -> Int uses {} = {
  let it = if x % 2 == 0 { Box { h: y, w: x } } else { Dot { r: x } }
  match it {
    Box { w: v, .. } | Dot { r: v } => v * 3,
    Empty => 0,
  }
}
`;
      return { family: "adt-order-or-rest", modName, src, args: [vInt(x), vInt(y)] };
    }
    case 8: {
      // BigInt literals & pattern match + WrapInt32 wrapping
      const useBig = rng.bool();
      if (useBig) {
        const vals = [0n, 5n, 9007199254740993n, -9007199254740993n];
        const v = rng.pick(vals);
        const src = `${hdr}pub type Tok = | Num(BigInt) | Nil
pub export fn main(n: BigInt) -> Int uses {} = {
  let t = Num(n + 0)
  match t {
    Num(9007199254740993) => 1,
    Num(5) => 2,
    Num(_) | Nil => 0,
  }
}
`;
        return { family: "bigint-pat", modName, src, args: [vBigInt(v)] };
      }
      const v = rng.int(0, 2_147_483_647);
      const src = `${hdr}pub export fn main(x: WrapInt32) -> WrapInt32 uses {} = {
  let y = 1 + x
  y + x
}
`;
      return { family: "wrap32-arith", modName, src, args: [vWrapInt32(v)] };
    }
    case 9: {
      // Generic helper + contract requires / ensures
      const n = rng.int(-2, 10);
      const src = `${hdr}fn id(x: a) -> a = { x }
pub export fn main(n: Int) -> Int
  uses {}
  requires n >= 0
  ensures match outcome { Ok(r) => r >= 0, Fail(_) => false }
= {
  id(x: n) + ${rng.int(0, 5)}
}
`;
      return { family: "generic-contract", modName, src, args: [vInt(n)] };
    }
    case 10: {
      // `for` loop executing body with fail / ? propagation
      const n = rng.int(-3, 5);
      const src = `${hdr}pub error E =
  | Bad
fn chk(k: Int) -> Int fails E = {
  if k < 0 { fail Bad }
  k
}
pub export fn main(n: Int) -> Int fails E uses {} = {
  for i in [1, n] {
    let _ = chk(k: i)?
  }
  n + 10
}
`;
      return { family: "for-loop-try", modName, src, args: [vInt(n)] };
    }
    case 11: {
      // Contract calling helper function with computed arg
      const n = rng.int(-3, 5);
      const src = `${hdr}fn dbl(k: Int) -> Int = { k + k }
pub export fn main(n: Int) -> Int
  uses {}
  requires dbl(k: n + 1) > 0
= {
  n * 3
}
`;
      return { family: "contract-helper-call", modName, src, args: [vInt(n)] };
    }
    case 12: {
      // Nested domain types (containers, destructuring, wildcard, empty-init fold, recursive ADT)
      const n = rng.int(10, 80);
      const shape = rng.int(0, 6);
      const src = shape === 0
        ? `${hdr}pub domain Qty = Int in 0..=100\npub export fn main(n: Int) -> Array(Qty) uses {} = {\n  let a = Qty.from_int(n)\n  [a, a + a]\n}\n`
        : shape === 1
          ? `${hdr}pub domain Qty = Int in 0..=100\npub export fn main(n: Int) -> (Qty, Int) uses {} = {\n  let a = Qty.from_int(n)\n  (a + a, 1)\n}\n`
          : shape === 2
            ? `${hdr}pub domain Qty = Int in 0..=100\npub type Opt(a) = | Some(a) | None\npub export fn main(n: Int) -> Opt(Qty) uses {} = {\n  let a = Qty.from_int(n)\n  Some(a + a)\n}\n`
            : shape === 3
              ? `${hdr}pub domain Qty = Int in 0..=100\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  let (x, y): (Qty, Int) = (a + a, 1)\n  y\n}\n`
              : shape === 4
                ? `${hdr}pub domain Qty = Int in 0..=100\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  let _: Array(Qty) = [a + a]\n  1\n}\n`
                : shape === 5
                  ? `${hdr}pub domain Qty = Int in 0..=100\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  let i: Array(Qty) = []\n  let r = Array.fold([1, 2], init: i, step: fn(acc, x) => [a + a])\n  Array.len(r)\n}\n`
                  : `${hdr}pub domain Qty = Int in 0..=100\npub type QL = | Nil | Cons(Qty, QL)\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  let l: QL = Cons(a, Cons(a + a, Nil))\n  match l { Nil => 0, Cons(x, r) => 1, }\n}\n`;
      return { family: "nested-domain", modName, src, args: [vInt(n)] };
    }
    case 13: {
      // Nested `?` inside match / tuple / short-circuit `&&`
      const n = rng.int(-2, 3);
      const shape = rng.int(0, 2);
      const expr = shape === 0
        ? `(1 / (n + 1), match n { 0 => 1, k => chk(n: k)?, })`
        : shape === 1
          ? `(1 / (n + 1), (chk(n: n)?, 1))`
          : `if n > 0 && (chk(n: n)?, 1) == (1, 1) { 10 } else { 20 }`;
      const retTy = shape === 0 ? "(Int, Int)" : shape === 1 ? "(Int, (Int, Int))" : "Int";
      const src = `${hdr}pub error E =\n  | Bad\nfn chk(n: Int) -> Int fails E = {\n  if n < 0 { fail Bad }\n  n\n}\npub export fn main(n: Int) -> ${retTy} fails E uses {} = {\n  ${expr}\n}\n`;
      return { family: "nested-q-order", modName, src, args: [vInt(n)] };
    }
    case 14: {
      // Domain-arg calls / struct spreads on RHS of `&&` / `||` (Opus N1 + Neon P0-A)
      const n = rng.pick([10, 40, 60]);
      const guard = rng.pick([60, 40, 0]);
      const op = rng.pick(["&&", "||"]);
      const cond = op === "&&" ? `n != ${guard}` : `n == ${guard}`;
      const shape = rng.int(0, 2);
      const body = shape === 0
        ? `  let a = Qty.from_int(5)\n  ${cond} && two(q: a, k: 10 / (n - ${guard})) != 0`
        : shape === 1
          ? `  let a = Qty.from_int(5)\n  let s = S { q: a, k: 1 }\n  ${cond} ${op} (S { ..s, k: 10 / (n - ${guard}) }).k != 0`
          : `  let a = Qty.from_int(n)\n  ${cond} ${op} two(q: a + a, k: 1) > 0`;
      const fixedBody = shape === 0 ? body.replace("&& two(", `${op} two(`) : body;
      const src = `${hdr}pub domain Qty = Int in 0..=100\npub struct S { q: Qty, k: Int }\nfn two(q: Qty, k: Int) -> Int = { k }\npub export fn main(n: Int) -> Bool uses {} = {\n${fixedBody}\n}\n`;
      return { family: "sc-rhs-domain-call", modName, src, args: [vInt(n)] };
    }
    case 15: {
      // Trapping left sibling in binary op with domain-arg call on RHS (Opus M4)
      const n = rng.int(10, 80);
      const divZero = rng.bool(0.6);
      const lhs = divZero ? `1 / (n - n)` : `n + 1`;
      const op = rng.pick(["+", "-", "*"]);
      const src = `${hdr}pub domain Qty = Int in 0..=100\nfn two(q: Qty, k: Int) -> Int = { k }\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  (${lhs}) ${op} two(q: a + a, k: 1)\n}\n`;
      return { family: "bin-left-trap", modName, src, args: [vInt(n)] };
    }
    case 16: {
      // Tuples and domain calls inside `Array.map` / `Array.all` (Opus N2)
      const n = rng.int(10, 80);
      const k = rng.int(1, 5);
      const shape = rng.int(0, 2);
      const src = shape === 0
        ? `${hdr}pub domain Qty = Int in 0..=100\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  Array.len(Array.map([(a, ${k})], fn(x) => x.1))\n}\n`
        : shape === 1
          ? `${hdr}pub domain Qty = Int in 0..=100\npub export fn main(n: Int) -> Bool uses {} = {\n  let a = Qty.from_int(n)\n  Array.all([(a, ${k}), (a, ${k})], fn(x) => x.1 == ${k})\n}\n`
          : `${hdr}pub domain Qty = Int in 0..=100\nfn idq(q: Qty) -> Int = { if q > Qty.from_int(0) { 1 } else { 0 } }\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  Array.fold(Array.map([a, a], fn(x) => idq(q: x)), init: 0, step: fn(acc, y) => acc + y)\n}\n`;
      return { family: "hof-nested-tuple-call", modName, src, args: [vInt(n)] };
    }
    case 17: {
      // Unannotated out-of-range `D~` tuples & folds (Opus N4 / M3 / M5)
      const n = rng.int(10, 80);
      const shape = rng.int(0, 2);
      const src = shape === 0
        ? `${hdr}pub domain Qty = Int in 0..=100\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  let t = (a + a, ${n % 7})\n  t.1\n}\n`
        : shape === 1
          ? `${hdr}pub domain Qty = Int in 0..=100\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  let r = Array.fold([1, 2], init: a + a, step: fn(acc, x) => a)\n  1\n}\n`
          : `${hdr}pub domain Qty = Int in 0..=100\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  let t: (Qty, Int) = (a + a, 1)\n  t.1\n}\n`;
      return { family: "unann-out-of-range-tuple", modName, src, args: [vInt(n)] };
    }
    case 18: {
      // Non-regular recursive `Nest(Qty)` (Opus N3)
      const n = rng.int(10, 80);
      const asRet = rng.bool(0.5);
      const src = asRet
        ? `${hdr}pub domain Qty = Int in 0..=100\npub type Nest(a) = | NN | NC(a, Nest((a, a)))\npub export fn main(n: Int) -> Nest(Qty) uses {} = {\n  let a = Qty.from_int(n)\n  NC(a, NC((a, a + a), NN))\n}\n`
        : `${hdr}pub domain Qty = Int in 0..=100\npub type Nest(a) = | NN | NC(a, Nest((a, a)))\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  let l: Nest(Qty) = NC(a, NC((a, a + a), NN))\n  match l { NN => 0, NC(x, r) => 1, }\n}\n`;
      return { family: "nonreg-nest-adt", modName, src, args: [vInt(n)] };
    }
    case 19: {
      // Expected type through `if` / `match` / `try` + `?` (Opus B1)
      const n = rng.pick([10, 60]);
      const shape = rng.int(0, 2);
      const body = shape === 0
        ? `let t: (Qty, Int) = try { (a + a, chk(n: n)?) } catch { Bad => (a, 7), }\n  t.1`
        : shape === 1
          ? `let t: (Qty, Int) = if n > 20 { (a + a, 1 / (n - n)) } else { (a, 2) }\n  t.1`
          : `let r: Array((Qty, Int)) = Array.map([1, 0], fn(x) => (a + a, 1 / x))\n  Array.len(r)`;
      const src = `${hdr}pub domain Qty = Int in 0..=100\npub error E = | Bad\nfn chk(n: Int) -> Int fails E = { if n == 60 { fail Bad }\n  n }\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  ${body}\n}\n`;
      return { family: "exp-ty-if-match-try", modName, src, args: [vInt(n)] };
    }
    case 20: {
      // Mutual / via-generic non-regular ADTs & structs (Opus B2 + Neon R5)
      const n = rng.pick([10, 60]);
      const shape = rng.int(0, 1);
      const src = shape === 0
        ? `${hdr}pub domain Qty = Int in 0..=100\npub type Mb(a) = | J(a) | O\npub struct SN(a) { v: a, r: Mb(SN(Array(a))) }\npub export fn main(n: Int) -> SN(Qty) uses {} = {\n  let a = Qty.from_int(n)\n  SN { v: a, r: J(SN { v: [a], r: O }) }\n}\n`
        : `${hdr}pub domain Qty = Int in 0..=100\npub type Aa(a) = | A0 | A1(a, Bb((a, Int)))\npub type Bb(b) = | B0 | B1(b, Aa(Array(b)))\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  let x: Aa(Qty) = A1(a, B1((a, 500), A0))\n  match x { A0 => 0, A1(v, r) => 1, }\n}\n`;
      return { family: "mutual-via-gen-nonreg", modName, src, args: [vInt(n)] };
    }
    case 21: {
      // Annotated fold accumulators & wildcard `fn(_, x)` fold (Opus B3 + Neon R6 + Opus R5)
      const n = rng.pick([10, 60]);
      const shape = rng.int(0, 2);
      const src = shape === 0
        ? `${hdr}pub domain Qty = Int in 0..=100\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  let r: (Qty, Int) = Array.fold([1], init: (a, 0), step: fn(acc: (Qty, Int), x: Int) => (a + a, 1 / (n - n)))\n  r.1\n}\n`
        : shape === 1
          ? `${hdr}pub domain Qty = Int in 0..=100\npub export fn main(n: Int) -> Bool uses {} = {\n  let a = Qty.from_int(n)\n  Array.fold([1], init: a, step: fn(_, x) => a + a) > Qty.max\n}\n`
          : `${hdr}pub domain Qty = Int in 0..=100\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  let r = Array.fold([1, 2], init: 0, step: fn(acc: Int, x: Int) => acc + x)\n  r\n}\n`;
      return { family: "ann-fold-acc", modName, src, args: [vInt(n)] };
    }
    case 22: {
      // Tail-call argument narrowing order (Opus B4) — L1 (Phase 2 requires `decreases` on L2/L3)
      const n = rng.pick([10, 60]);
      const l1hdr = hdr.replace("level L3", "level L1");
      const src = `${l1hdr}pub domain Qty = Int in 0..=100\npub error E = | Bad\nfn chk(n: Int) -> Int fails E = { if n == 60 { fail Bad }\n  n }\nfn go(q: Qty, k: Int, n: Int) -> Int fails E = { if k == 0 { 1 } else { go(q: q + q, k: k - 1, n: chk(n: n)?)? } }\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  try { go(q: a, k: 3, n: n)? } catch { Bad => 7, }\n}\n`;
      return { family: "tail-call-arg-order", modName, src, args: [vInt(n)] };
    }
    case 23: {
      // Mixed `D`/`D~` in generics, spreads, `?`, record/struct params, and contract spreads (Opus B5 + R1-R4)
      const n = rng.pick([10, 60]);
      const shape = rng.int(0, 5);
      const src = shape === 0
        ? `${hdr}pub domain Qty = Int in 0..=100\npub struct Bx(a) { v: a }\npub export fn main(n: Int) -> Bool uses {} = {\n  let a = Qty.from_int(n)\n  let b = Bx { v: a }\n  let b2 = Bx { ..b, v: a + a }\n  b2.v > Qty.max\n}\n`
        : shape === 1
          ? `${hdr}pub domain Qty = Int in 0..=100\npub struct P2(a) { x: a, y: a }\npub export fn main(n: Int) -> Bool uses {} = {\n  let a = Qty.from_int(n)\n  (P2 { x: a + a, y: a }).x > Qty.max\n}\n`
          : shape === 2
            ? `${hdr}pub domain Qty = Int in 0..=100\npub struct Bx(a) { v: a }\nfn pr(x: Bx(t), y: t) -> Int = { 1 }\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  pr(x: Bx { v: a }, y: a + a)\n}\n`
            : shape === 3
              ? `${hdr}pub domain Qty = Int in 0..=100\nfn pr(x: { v: t }, y: t) -> Int = { 1 }\npub export fn main(n: Int) -> Int uses {} = {\n  let a = Qty.from_int(n)\n  pr(x: { v: a }, y: a + a)\n}\n`
              : shape === 4
                ? `${hdr}pub domain Qty = Int in 0..=100\npub export fn main(n: Int) -> Int\n  requires ({ ..{ q: Qty.from_int(1) }, q: Qty.from_int(2) }).q >= 0\n  uses {} = { n }\n`
                : `${hdr}pub domain Qty = Int in 0..=100\npub error E = | Bad\nfn chk(n: Int) -> Int fails E = { if n == 99 { fail Bad }\n  n }\npub export fn main(n: Int) -> Bool uses {} = {\n  let a = Qty.from_int(n)\n  let r = { q: a, z: 1 }\n  try { let s = { ..r, q: a + a, z: chk(n: 1)? }\n    s.q > Qty.max } catch { Bad => false, }\n}\n`;
      return { family: "mixed-d-generics-spreads", modName, src, args: [vInt(n)] };
    }
    case 24: {
      // Top-level `let` constants (`Int`, `Decimal53`, domain, fn-alias) used in BOTH `requires` and body (Opus C68 B8)
      const n = rng.int(1, 20);
      const shape = rng.int(0, 3);
      let src: string;
      if (shape === 0) {
        const k = rng.int(1, 10);
        src = `${hdr}let k: Int = ${k}\npub export fn main(n: Int) -> Int\n  requires k > 0 && k < n + 10\n  uses {} = { if k == ${k} { n + k } else { 0 } }\n`;
      } else if (shape === 1) {
        const c = rng.int(100, 350);
        const s = `${Math.floor(c / 100)}.${String(c % 100).padStart(2, "0")}d`;
        const c2 = c * 2;
        const s2 = `${Math.floor(c2 / 100)}.${String(c2 % 100).padStart(2, "0")}d`;
        src = `${hdr}let k: Decimal53(2) = ${s}\npub export fn main(n: Int) -> Int\n  requires k + k > 1.00d\n  uses {} = { if k == ${s} && k + k == ${s2} { n + 1 } else { 0 } }\n`;
      } else if (shape === 2) {
        const j = rng.int(0, 4);
        const k = rng.int(j + 1, 8);
        src = `${hdr}pub domain Q = Int in 0..=10\nlet k: Q = Q.from_int(${k})\nlet j: Q = Q.from_int(${j})\npub export fn main(n: Int) -> Int\n  requires k > j\n  uses {} = { let z: Q = k + j\n  n }\n`;
      } else {
        const d = rng.int(1, 5);
        src = `${hdr}fn inc(x: Int) -> Int = { x + ${d} }\nlet f: fn(Int) -> Int = inc\npub export fn main(n: Int) -> Int\n  requires f(n) > 0\n  uses {} = { f(n) + 1 }\n`;
      }
      return { family: "top-level-let-in-contract", modName, src, args: [vInt(n)] };
    }
    case 25: {
      // Compound-field generic constructors in both field orders (Opus C71 B15)
      const n = rng.pick([3, 6]);
      const shape = rng.int(0, 3);
      const src = shape === 0
        ? `${hdr}pub domain Q = Int in 0..=10\npub struct P2(a) { x: a, y: a }\npub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  let s = P2 { x: (q + q, 1), y: (q, 1) }\n  s.y.1\n}\n`
        : shape === 1
          ? `${hdr}pub domain Q = Int in 0..=10\npub struct P2(a) { x: a, y: a }\npub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  let s = P2 { y: (q, 1), x: (q + q, 1) }\n  s.y.1\n}\n`
          : shape === 2
            ? `${hdr}pub domain Q = Int in 0..=10\npub type Pair(a) = | Mk(a, a)\npub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  let m = Mk([q + q], [q])\n  match m { Mk(xs, ys) => Array.len(xs) + Array.len(ys), }\n}\n`
            : `${hdr}pub domain Q = Int in 0..=10\npub struct Rk(a) { x: a, y: a }\npub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  let r = Rk { x: { v: q + q }, y: { v: q } }\n  if r.x.v > Q.max { 1 } else { 0 }\n}\n`;
      return { family: "compound-gen-ctor-b15", modName, src, args: [vInt(n)] };
    }
    case 26: {
      // Function-field generic struct & spread literals (Opus C71 B16 valid forms)
      const n = rng.pick([3, 6]);
      const shape = rng.int(0, 2);
      const src = shape === 0
        ? `${hdr}pub domain Q = Int in 0..=10\npub struct W(a) { v: a, f: fn(Int) -> a }\npub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  let s = W { v: q, f: fn(k: Int) => q }\n  let s2 = W { ..s, f: fn(k: Int) => q }\n  if s2.v > Q.max { 99 } else { 1 }\n}\n`
        : shape === 1
          ? `${hdr}pub domain Q = Int in 0..=10\npub struct W(a) { f: fn(Int) -> a, v: a }\npub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  let s = W { f: fn(k: Int) => q, v: q }\n  let g = s.f\n  if g(1) > Q.max { 99 } else { 1 }\n}\n`
          : `${hdr}pub domain Q = Int in 0..=10\npub struct W(a) { v: a, f: fn(Int) -> a }\npub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  let s: W(Q) = W { v: q, f: fn(k: Int) => q + q }\n  let g = s.f\n  if g(1) > Q.max { 99 } else { 1 }\n}\n`;
      return { family: "fn-field-gen-struct-spread", modName, src, args: [vInt(n)] };
    }
    case 27: {
      // Nested generic opaques (Opus C71 B17)
      const n = rng.pick([4, 6]);
      const shape = rng.int(0, 2);
      const src = shape === 0
        ? `${hdr}pub opaque type B(a) = a\nfn mk(x: a) -> B(a) = { x }\nfn un(b: B(a)) -> a = { b }\npub export fn main(n: Int) -> Int uses {} = {\n  if un(b: mk(x: mk(x: n))) == mk(x: n) { 1 } else { 0 }\n}\n`
        : shape === 1
          ? `${hdr}pub opaque type Pos = Int\n  invariant self > 3\npub opaque type B(a) = a\nfn mk(x: a) -> B(a) = { x }\nfn un(b: B(a)) -> a = { b }\npub export fn main(n: Int) -> Int uses {} = {\n  let p: Pos = n\n  let v = un(b: mk(x: p))\n  if v == p { 1 } else { 0 }\n}\n`
          : `${hdr}pub opaque type B(a) = a\nfn mk(x: a) -> B(a) = { x }\nfn un(b: B(a)) -> a = { b }\npub export fn main(n: Int) -> Int uses {} = {\n  if un(b: mk(x: mk(x: mk(x: n)))) == mk(x: mk(x: n)) { 1 } else { 0 }\n}\n`;
      return { family: "nested-gen-opaque-b17", modName, src, args: [vInt(n)] };
    }
    case 28: {
      // Bare, parenthesised pipe targets & `(fn)(arg)` calls hiding `a` in a closure or phantom Array(a) (Opus C72 B18)
      const n = rng.pick([2, 4, 6]);
      const shape = rng.int(0, 7);
      const b18h = `${hdr}pub domain Q = Int in 0..=10\npub opaque type Pos = Int\n  invariant self > 3\nfn hold(x: a) -> fn(Int) -> a = fn(k: Int) => x\nfn em(x: a) -> Array(a) = []\n`;
      const src = shape === 0
        ? `${b18h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  let h: fn(Int) -> Q = (q + q) |> hold\n  if h(1) > Q.max { 99 } else { 1 }\n}\n`
        : shape === 1
          ? `${b18h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  let h: fn(Int) -> Q = ((hold))(q + q)\n  if h(1) > Q.max { 99 } else { 1 }\n}\n`
          : shape === 2
            ? `${b18h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  let h: fn(Int) -> Q = (hold)(q + q)\n  if h(1) > Q.max { 99 } else { 1 }\n}\n`
            : shape === 3
              ? `${b18h}pub export fn main(n: Int) -> Int uses {} = {\n  let h: fn(Int) -> Pos = (0 - n) |> hold\n  let i: Int = h(1)\n  i\n}\n`
              : shape === 4
                ? `${b18h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  let xs: Array(Q) = (q + q) |> em\n  Array.len(xs)\n}\n`
                : shape === 5
                  ? `${b18h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  let h: fn(Int) -> Q = (q + q) |> hold()\n  if h(1) > Q.max { 99 } else { 1 }\n}\n`
                  : shape === 6
                    ? `${b18h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  let h: fn(Int) -> Q = if n > 0 { (q + q) |> hold } else { hold(x: q) }\n  if h(1) > Q.max { 99 } else { 1 }\n}\n`
                    : `${b18h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  let h: fn(Int) -> Q = { let a = q + q\n    a |> hold }\n  if h(1) > Q.max { 99 } else { 1 }\n}\n`;
      return { family: "bare-paren-pipe-closure-phantom-b18", modName, src, args: [vInt(n)] };
    }
    case 29: {
      // Pipe `TryProp` chains (`|> f?`, `|> f()?`, `|> f(k: ...)?`) & implicit non-`?` fallible calls in `try` (Opus C73 B19 / Astra C73 #1 / Neon C74-1)
      const n = rng.pick([0, 3, 7]);
      const shape = rng.int(0, 7);
      const b19h = `${hdr}pub error E = | Bad\nfn f(x: Int) -> Int fails E = { if x == 3 { fail Bad } else { x + 2 } }\nfn f2(x: Int, k: Int) -> Int fails E = { if x == 3 { fail Bad } else { x + k } }\n`;
      const src = shape === 0
        ? `${b19h}pub export fn main(n: Int) -> Int uses {} = {\n  try { let j = n |> f?\n    j + 1 } catch { Bad => 42 }\n}\n`
        : shape === 1
          ? `${b19h}pub export fn main(n: Int) -> Int uses {} = {\n  try { n |> f()? } catch { Bad => 42 }\n}\n`
          : shape === 2
            ? `${b19h}pub export fn main(n: Int) -> Int uses {} = {\n  try { n |> f2(k: 3)? } catch { Bad => 42 }\n}\n`
            : shape === 3
              ? `${b19h}pub export fn main(n: Int) -> Int uses {} = {\n  try { (n |> f?) + 1 } catch { Bad => 42 }\n}\n`
              : shape === 4
                ? `${b19h}fn run(n: Int) -> Int fails E = { n |> f? }\npub export fn main(n: Int) -> Int uses {} = {\n  try { run(n: n) } catch { Bad => 42 }\n}\n`
                : shape === 5
                  ? `${b19h}pub export fn main(n: Int) -> Int uses {} = {\n  try { let j = n |> f2(k: 2)?\n    j + 10 } catch { Bad => 42 }\n}\n`
                  : shape === 6
                    ? `${b19h}pub export fn main(n: Int) -> Int uses {} = {\n  try { let _ = f(x: n)\n    7 } catch { Bad => 42 }\n}\n`
                    : `${b19h}pub export fn main(n: Int) -> (Int, Int) uses {} = {\n  try { (f(x: n), 1) } catch { Bad => (42, 0) }\n}\n`;
      return { family: "pipe-try-prop-b19", modName, src, args: [vInt(n)] };
    }
    case 30: {
      // Generic structs/ctors with unannotated function fields (Opus C74 B20a)
      const n = rng.pick([2, 5, 9]);
      const shape = rng.int(0, 2);
      const src = shape === 0
        ? `${hdr}pub struct F(a, b) { f: fn(a) -> b }\npub export fn main(n: Int) -> Int uses {} = {\n  let s = F { f: fn(z: Int) => z + 1 }\n  let g = s.f\n  g(n)\n}\n`
        : shape === 1
          ? `${hdr}pub type W(a, b) = | Mk(fn(a) -> b, a)\npub export fn main(n: Int) -> Int uses {} = {\n  let w = Mk(fn(z: Int) => z + 2, n)\n  match w { Mk(f, x) => f(x), }\n}\n`
          : `${hdr}pub struct PairF(a, b) { enc: fn(a) -> b, dec: fn(b) -> a }\npub export fn main(n: Int) -> Int uses {} = {\n  let p = PairF { enc: fn(z: Int) => z + 1, dec: fn(z: Int) => z - 1 }\n  let e = p.enc\n  let d = p.dec\n  d(e(n))\n}\n`;
      return { family: "gen-fn-field-unann-b20a", modName, src, args: [vInt(n)] };
    }
    case 31: {
      // Bare `|> Q.from_int` / `|> Usd.from_decimal` domain pipes incl. `requires` (Opus C74 B20b)
      const n = rng.pick([2, 5, 15]);
      const shape = rng.int(0, 3);
      const src = shape === 0
        ? `${hdr}pub domain Q = Int in 0..=10\npub export fn main(n: Int) -> Q uses {} = n |> Q.from_int\n`
        : shape === 1
          ? `${hdr}pub domain Usd = Decimal53(2) in 0.00d..=100.00d\npub export fn main(n: Int) -> Usd uses {} = {\n  let a = Decimal.mul_int(1.00d, n)\n  a |> Decimal.mul(2.50d, to: 2, round: HalfEven) |> Usd.from_decimal\n}\n`
          : shape === 2
            ? `${hdr}pub domain Q = Int in 0..=10\npub export fn main(n: Int) -> Int\n  requires (n |> Q.from_int) >= Q.min\n  uses {} = n\n`
            : `${hdr}pub domain Q = Int in 0..=10\npub export fn main(n: Int) -> Int uses {} = {\n  let q = n |> Q.from_int\n  if q > Q.max { 99 } else { 1 }\n}\n`;
      return { family: "bare-pipe-domain-from-b20b", modName, src, args: [vInt(n)] };
    }
    case 32: {
      // Piped lambdas into generic functions with opaque `Pos` returns (Opus C75 B21a + Astra #1 + Neon C78-2)
      const n = rng.pick([3, 5, 6]);
      const shape = rng.int(0, 6);
      const b21h = `${hdr}pub domain D = Int in 1..=10\npub opaque type Pos = Int\n  invariant self > 3\nfn wr(f: fn(Int) -> a) -> fn(Int) -> a = f\nfn wr2(f: fn(Int) -> a, k: Int) -> fn(Int) -> a = f\npub struct W(a) { f: fn(Int) -> a }\nfn wrmk(f: fn(Int) -> a) -> W(a) = W { f: f }\nfn wrarr(f: fn(Int) -> a) -> Array(fn(Int) -> a) = [f]\nfn chkd(g: fn(Int) -> D) -> Int\n  requires g(1) > 0\n  uses {} = 5\nfn chkp(g: fn(Int) -> Pos) -> Int\n  requires g(1) == g(1)\n  uses {} = 5\n`;
      const src = shape === 0
        ? `${b21h}pub export fn main(n: Int) -> Int uses {} = {\n  let g: fn(Int) -> Pos = (fn(z: Int) => n) |> wr\n  let i: Int = g(1)\n  i\n}\n`
        : shape === 1
          ? `${b21h}pub export fn main(n: Int) -> Int uses {} = {\n  let g: fn(Int) -> Pos = (fn(z: Int) => n) |> wr2(k: 1)\n  let i: Int = g(1)\n  i\n}\n`
          : shape === 2
            ? `${b21h}pub export fn main(n: Int) -> Int uses {} = {\n  let w: W(Pos) = (fn(z: Int) => n) |> wrmk\n  let g = w.f\n  let i: Int = g(1)\n  i\n}\n`
            : shape === 3
              ? `${b21h}pub export fn main(n: Int) -> Int uses {} = {\n  let xs: Array(fn(Int) -> Pos) = (fn(z: Int) => n) |> wrarr\n  let g = Array.get(xs, 0)\n  let i: Int = g(1)\n  i\n}\n`
              : shape === 4
                ? `${b21h}fn mk(n: Int) -> fn(Int) -> Pos = (fn(z: Int) => n) |> wr\npub export fn main(n: Int) -> Int uses {} = {\n  let g = mk(n: n)\n  let i: Int = g(1)\n  i\n}\n`
                : shape === 5
                  ? (rng.bool()
                    ? `${b21h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let g: fn(Int) -> D = (fn(z: Int) => q + q) |> wr\n  Array.len(Array.map([n], g))\n}\n`
                    : `${b21h}pub export fn main(n: Int) -> Int uses {} = {\n  let g: fn(Int) -> Pos = (fn(z: Int) => n) |> wr\n  Array.len([n] |> Array.map(g))\n}\n`)
                  : (rng.bool()
                    ? `${b21h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let g: fn(Int) -> D = (fn(z: Int) => q + q) |> wr\n  chkd(g: g)\n}\n`
                    : `${b21h}pub export fn main(n: Int) -> Int uses {} = {\n  let g: fn(Int) -> Pos = (fn(z: Int) => n) |> wr\n  chkp(g: g)\n}\n`);
      return { family: "pipe-lambda-opaque-ret-b21a", modName, src, args: [vInt(n)] };
    }
    case 33: {
      // Negative `BigInt`, `DecimalBig`, and `Int32` literals in `let`, `match`, return, domain/opaque + `Int32` min (Opus C76 B22b / #999)
      const n = rng.pick([0, 1]);
      const shape = rng.int(0, 5);
      const src = shape === 0
        ? `${hdr}pub export fn main(n: Int) -> Int uses {} = {\n  let i: BigInt = -5\n  match i { -5 => 1, _ => 2, }\n}\n`
        : shape === 1
          ? `${hdr}pub export fn main(n: Int) -> BigInt uses {} = -5\n`
          : shape === 2
            ? `${hdr}pub domain B = BigInt in -100..=100\npub opaque type OB = B\npub export fn main(n: Int) -> B uses {} = {\n  let v: OB = -7\n  let b: B = v\n  b\n}\n`
            : shape === 3
              ? `${hdr}pub export fn main(n: Int) -> DecimalBig(2) uses {} = -5.00d\n`
              : shape === 4
                ? `${hdr}pub export fn main(n: Int) -> Int32 uses {} = -2147483648\n`
                : `${hdr}pub domain J = Int32 in -2147483648..=10\npub export fn main(n: Int) -> Int uses {} = {\n  let j1 = -2147483648 |> J.from_int\n  let j2 = J.from_int(-5)\n  let z: J = 0\n  if j1 < 0 && j2 < z { 1 } else { 2 }\n}\n`;
      return { family: "neg-bigint-decbig-b22b", modName, src, args: [vInt(n)] };
    }
    case 34: {
      // Two-field generic structs / ADT ctors with mixed `D` and `D~` sharing a type param incl. OOB `q + q` traps (Opus C76 B22a / #1000)
      const n = rng.pick([3, 6]);
      const shape = rng.int(0, 5);
      const b22h = `${hdr}pub domain Q = Int in 0..=10\npub struct P(a) { v: a, u: a }\npub type PR(a) = | MkR { v: a, u: a }\npub type PT(a) = | MkT(a, a)\n`;
      const src = shape === 0
        ? `${b22h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  let p = P { v: q, u: q + 1 }\n  if p.u > Q.max { 99 } else { 1 }\n}\n`
        : shape === 1
          ? `${b22h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  let p = P { v: q + 1, u: q }\n  if p.v > Q.max { 99 } else { 1 }\n}\n`
          : shape === 2
            ? `${b22h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  Array.len([P { v: q + q, u: q + q }, P { v: q, u: q + q }])\n}\n`
            : shape === 3
              ? `${b22h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  Array.len([MkR { v: q + q, u: q + q }, MkR { v: q, u: q + q }])\n}\n`
              : shape === 4
                ? `${b22h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  Array.len([MkT(q + q, q + q), MkT(q, q + q)])\n}\n`
                : `${b22h}pub struct C(a, b) { first: a, pair: (a, b) }\npub export fn main(n: Int) -> Int uses {} = {\n  let q = Q.from_int(n)\n  Array.len([C { first: q + q, pair: (q + q, "a") }, C { first: q, pair: (q + q, "b") }])\n}\n`;
      return { family: "mixed-dom-generic-ctor-b22a", modName, src, args: [vInt(n)] };
    }
    case 35: {
      // Generic calls with compound tuple/array/record/if/block/match/try/ctor/struct args (Opus C77 B23a + C78 B24a/B24b)
      const n = rng.pick([3, 6]);
      const shape = rng.int(0, 9);
      const b23h = `${hdr}pub domain D = Int in 0..=10\npub opaque type B = Int\n  invariant self >= 0\npub opaque type Op(a) = (a, Int)\npub type A(a) = | AT(a)\npub type AM = | AR { v: (D, Int) }\npub struct RC { v: (D, Int) }\nfn hd(p: (a, Int)) -> (a, Int) = p\nfn hd2(p: (a, Int), k: Int) -> (a, Int) = p\nfn pick(x: Array(a), y: Array(a)) -> Array(a) = x\nfn id(v: a) -> a = v\n`;
      const src = shape === 0
        ? `${b23h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let v: Op(D) = hd(p: (q + q, 1))\n  let t: (D, Int) = v\n  t.1\n}\n`
        : shape === 1
          ? `${b23h}pub export fn main(n: Int) -> Int uses {} = {\n  let v: (D, Int) = hd2(p: (12, 1), k: 1 / (n - n))\n  v.1\n}\n`
          : shape === 2
            ? `${b23h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let v: Array(D) = pick(x: [q], y: [11])\n  Array.len(v)\n}\n`
            : shape === 3
              ? `${b23h}pub export fn main(n: Int) -> Int uses {} = {\n  let b: B = 1\n  let y: (D, B, Int) = id(v: (11, b, 1 / (n - n)))\n  y.2\n}\n`
              : shape === 4
                ? `${b23h}pub export fn main(n: Int) -> Int uses {} = {\n  let y: { a: D, b: Int } = id(v: { a: 11, b: 1 / (n - n) })\n  y.b\n}\n`
                : shape === 5
                  ? `${b23h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let z: A((D, Int)) = AT((q + q, 1 / (n - n)))\n  1\n}\n`
                  : shape === 6
                    ? `${b23h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let z = AR { v: (q + q, 1 / (n - n)) }\n  1\n}\n`
                    : shape === 7
                      ? `${b23h}pub export fn main(n: Int) -> Int uses {} = {\n  let y: (D, Int) = id(v: if n > 0 { (11, 1 / (n - n)) } else { (1, 1) })\n  y.1\n}\n`
                      : shape === 8
                        ? `${b23h}pub export fn main(n: Int) -> Int uses {} = {\n  let y: (D, Int) = id(v: { let k = n - n\n    match n { 3 => (11, 1 / k), _ => (1, 1), } })\n  y.1\n}\n`
                        : `${b23h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let y = RC { v: (q + q, 1 / (n - n)) }\n  1\n}\n`;
      return { family: "gen-compound-b23a", modName, src, args: [vInt(n)] };
    }
    case 36: {
      // Negative `Int32` & `WrapInt32` literals in `==`/`!=`/`<`/`+`, wrapping `-w` at MIN, and `requires` (Opus C77 B23b/B23c)
      const n = rng.pick([0, 7]);
      const shape = rng.int(0, 3);
      const src = shape === 0
        ? `${hdr}pub export fn main(n: Int) -> Int uses {} = {\n  let i: Int32 = -5\n  let j: Int32 = 7\n  if i == -5 && j != -5 && -5 < j && j + -5 == 2 { 1 } else { 2 }\n}\n`
        : shape === 1
          ? `${hdr}pub export fn main(n: Int) -> Int uses {} = {\n  let w: WrapInt32 = -2147483648\n  let v = -w\n  if v == w { 1 } else { 2 }\n}\n`
          : shape === 2
            ? `${hdr}fn chk(i: WrapInt32) -> Int\n  requires i > -2147483648\n  uses {} = 1\npub export fn main(n: Int) -> Int uses {} = {\n  let w: WrapInt32 = 0\n  chk(i: w)\n}\n`
            : `${hdr}pub domain J = Int32 in -100..=100\npub export fn main(n: Int) -> Int uses {} = {\n  let a = { 5 } |> J.from_int\n  let b = (if n == 0 { 5 } else { -5 }) |> J.from_int\n  let c = match n { 0 => 5, _ => -5, } |> J.from_int\n  if a == 5 && b == (if n == 0 { 5 } else { -5 }) && c == (if n == 0 { 5 } else { -5 }) { 1 } else { 2 }\n}\n`;
      return { family: "neg-i32-wrap32-b23bc", modName, src, args: [vInt(n)] };
    }
    case 37: {
      // Annotated (`-> D` / `-> B`) & contextual (`: Array(D)` / `: Array(Int32)`) `Array.map` / `try_map` lambdas (Opus C79 B25a/B25c)
      const n = rng.pick([3, 6]);
      const shape = rng.int(0, 5);
      const b25h = `${hdr}pub domain D = Int in 1..=10\npub opaque type B = Int\n  invariant self > 0\npub error E = | Bad\n`;
      const src = shape === 0
        ? `${b25h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  Array.len(Array.map([n], fn(i: Int) -> D => q + q))\n}\n`
        : shape === 1
          ? `${b25h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  Array.len([n] |> Array.map(fn(i: Int) -> D => q + q))\n}\n`
          : shape === 2
            ? `${b25h}pub export fn main(n: Int) -> Int uses {} = Array.len(Array.map([n], fn(i: Int) -> B => 0 - i))\n`
            : shape === 3
              ? `${b25h}pub export fn main(n: Int) -> Int uses {} = {\n  let y: Array(B) = Array.map([n], fn(i: Int) -> B => i)\n  Array.len(y)\n}\n`
              : shape === 4
                ? `${b25h}pub export fn main(n: Int) -> Int uses {} = {\n  let y: Array(D) = [n] |> Array.map(fn(i) => 5)\n  Array.len(y)\n}\n`
                : `${b25h}pub export fn main(n: Int) -> Int uses {} = {\n  let y: Array(Int32) = Array.map([n], fn(i) => 5)\n  Array.len(y)\n}\n`;
      return { family: "map-ann-ctx-b25ac", modName, src, args: [vInt(n)] };
    }
    case 38: {
      // Unannotated `if` & `match` branch joins mixing `D`/`D~` with literals (Opus C79 B25d)
      const n = rng.pick([0, 6]);
      const shape = rng.int(0, 3);
      const b25dh = `${hdr}pub domain D = Int in 1..=10\n`;
      const src = shape === 0
        ? `${b25dh}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(if n > 0 { n } else { 3 })\n  let a = if n > 0 { q } else { 5 }\n  if a == 5 { 1 } else { 2 }\n}\n`
        : shape === 1
          ? `${b25dh}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(if n > 0 { n } else { 3 })\n  let b = if n > 0 { (q, 1) } else { (5, 1) }\n  b.1\n}\n`
          : shape === 2
            ? `${b25dh}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(if n > 0 { n } else { 3 })\n  let c = if n > 0 { [q] } else { [5] }\n  Array.len(c)\n}\n`
            : `${b25dh}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(if n > 0 { n } else { 3 })\n  let a = match n { 6 => q, _ => 5, }\n  let b = match n { 6 => (q, 1), _ => (5, 1), }\n  let c = match n { 6 => [q], _ => [5], }\n  if a == 5 { b.1 } else { Array.len(c) }\n}\n`;
      return { family: "if-match-dom-lit-join-b25d", modName, src, args: [vInt(n)] };
    }
    case 39: {
      // Structs nested inside containers & struct spreads passed to generic calls (Opus C79 B25b + Astra C79 B1)
      const n = rng.pick([3, 6]);
      const shape = rng.int(0, 4);
      const b25bh = `${hdr}pub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub struct S { v: (D, Int), w: Int }\nfn id(v: a) -> a = v\n`;
      const src = shape === 0
        ? `${b25bh}pub export fn main(n: Int) -> Int uses {} = {\n  let y: (RC, Int) = id(v: (RC { v: (11, 1 / (n - n)) }, 1))\n  y.1\n}\n`
        : shape === 1
          ? `${b25bh}pub export fn main(n: Int) -> Int uses {} = {\n  let y: Array(RC) = id(v: [RC { v: (11, 1 / (n - n)) }])\n  Array.len(y)\n}\n`
          : shape === 2
            ? `${b25bh}pub export fn main(n: Int) -> Int uses {} = {\n  let y: { a: RC } = id(v: { a: RC { v: (11, 1 / (n - n)) } })\n  1\n}\n`
            : shape === 3
              ? `${b25bh}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let b = S { v: (q, 1), w: 1 }\n  let z: S = id(v: S { ..b, v: (11, 1) })\n  z.w\n}\n`
              : `${b25bh}pub export fn main(n: Int) -> Int uses {} = {\n  let z: S = id(v: S { v: (11, 1), w: 1 / (n - n) })\n  z.w\n}\n`;
      return { family: "nested-struct-spread-b25b-b1", modName, src, args: [vInt(n)] };
    }
    case 40: {
      // `Array.fold` inside later `if`/`match` branches & array elements (Opus C80 R1/S1)
      const n = rng.pick([4, 6]);
      const shape = rng.int(0, 3);
      const r1h = `${hdr}pub domain D = Int in 0..=10\n`;
      const src = shape === 0
        ? `${r1h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let y = if n > 9 { q } else { Array.fold([n], init: q, step: fn(acc, i) => acc + acc) }\n  if y > D.max { 99 } else { 1 }\n}\n`
        : shape === 1
          ? `${r1h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let y = match n { 9 => q, _ => Array.fold([n], init: q, step: fn(acc, i) => acc + acc), }\n  if y > D.max { 99 } else { 1 }\n}\n`
          : shape === 2
            ? `${r1h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let y = if n > 9 { q } else { let k = n\n    Array.fold([k], init: q, step: fn(acc, i) => acc + acc) }\n  if y > D.max { 99 } else { 1 }\n}\n`
            : `${r1h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let y = Array.get([q, Array.fold([n], init: q, step: fn(acc, i) => acc + acc)], 1)\n  if y > D.max { 99 } else { 1 }\n}\n`;
      return { family: "fold-branch-arr-r1s1", modName, src, args: [vInt(n)] };
    }
    case 41: {
      // Record spreads inside generic calls (S2) & nested `if`/`match` domain/opaque joins (R2/S3)
      const n = rng.pick([3, 6]);
      const shape = rng.int(0, 3);
      const s2h = `${hdr}pub domain D = Int in 0..=10\npub opaque type B = Int\n  invariant self > 0\nfn id(v: a) -> a = v\n`;
      const src = shape === 0
        ? `${s2h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let x = id(v: { ..r, a: q + q })\n  if x.a > D.max { 99 } else { 1 }\n}\n`
        : shape === 1
          ? `${s2h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let x = id(v: { ..r, a: 5 })\n  if x.a > D.max { 99 } else { x.b }\n}\n`
          : shape === 2
            ? `${s2h}pub export fn main(n: Int) -> Int uses {} = {\n  let bb: B = 1\n  let y = if n > 9 { bb } else { if n > 0 { bb } else { bb } }\n  let z: B = y\n  1\n}\n`
            : `${s2h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let y = match n { 9 => q, _ => if n > 5 { q } else { 5 }, }\n  if y == 5 { 1 } else { 2 }\n}\n`;
      return { family: "rec-spread-join-s2-r2s3", modName, src, args: [vInt(n)] };
    }
    case 42: {
      // Generic HOF `um1` inside branches/generic args (R3/C80-6) & contextual `Array.map` inside `id` (C80-8)
      const n = rng.pick([3, 6]);
      const shape = rng.int(0, 4);
      const r3h = `${hdr}pub domain D = Int in 0..=10\npub opaque type B = Int\n  invariant self > 0\nfn id(v: a) -> a = v\nfn um1(x: a, g: fn(a) -> b) -> b = g(x)\n`;
      const src = shape === 0
        ? `${r3h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let y = if n > 9 { q } else { um1(x: n, g: fn(i) => q) }\n  if y > D.max { 99 } else { 1 }\n}\n`
        : shape === 1
          ? `${r3h}pub export fn main(n: Int) -> Int uses {} = {\n  let z: D = id(v: um1(x: n, g: fn(i) => D.from_int(i)))\n  if z > D.max { 99 } else { 1 }\n}\n`
          : shape === 2
            ? `${r3h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let z: D = id(v: um1(x: n, g: fn(i) => q + q))\n  if z > D.max { 99 } else { 1 }\n}\n`
            : shape === 3
              ? `${r3h}pub export fn main(n: Int) -> Int uses {} = {\n  let xs: Array(D) = id(v: Array.map([n], fn(i) => 11))\n  Array.len(xs)\n}\n`
              : `${r3h}pub export fn main(n: Int) -> Int uses {} = {\n  let xs: Array(D) = id(v: [n] |> Array.map(fn(i) => 11))\n  let yb: Array(B) = Array.map([n], fn(i) => 1)\n  Array.len(xs) + Array.len(yb)\n}\n`;
      return { family: "um1-map-ctx-r3-c806-c808", modName, src, args: [vInt(n)] };
    }
    case 43: {
      // `Array.build` with `Int` & `D` builders (direct/piped pushes, readback — Opus C81 T1; helper `pu` covered 2-way in Section BN because Phase 0A rejects helper calls taking `ArrayBuilder`).
      const n = rng.pick([3, 6]);
      const shape = rng.int(0, 3);
      const t1h = `${hdr}pub domain D = Int in 0..=10\n`;
      const src = shape === 0
        ? `${t1h}pub export fn main(n: Int) -> Int uses {} = {\n  let xs = Array.build(fn(b) => { ArrayBuilder.push(b, n)\n    ArrayBuilder.push(b, n + 1) })\n  Array.get(xs, 1)\n}\n`
        : shape === 1
          ? `${t1h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let xs: Array(D) = Array.build(fn(b) => { ArrayBuilder.push(b, q)\n    ArrayBuilder.push(b, q) })\n  Array.len(xs)\n}\n`
          : shape === 2
            ? `${t1h}pub export fn main(n: Int) -> Int uses {} = {\n  let xs = Array.build(fn(b) => { ArrayBuilder.push(b, n)\n    ArrayBuilder.push(b, n * 2) })\n  Array.get(xs, 0) + Array.get(xs, 1)\n}\n`
            : `${t1h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let xs = Array.build(fn(b) => { ArrayBuilder.push(b, q)\n    ArrayBuilder.push(b, q + q) })\n  Array.len(xs)\n}\n`;
      return { family: "builder-t1", modName, src, args: [vInt(n)] };
    }
    case 44: {
      // Record spreads nested inside containers, blocks, `WR`, `Box`, and `if`/`match` branches (Opus C81 T2/T3/T6)
      const n = rng.pick([3, 6]);
      const shape = rng.int(0, 5);
      const t2h = `${hdr}pub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub struct Box(a) { val: a }\npub type Wrap(a) = | W(a)\npub type WrapR(a) = | WR { f: a }\nfn id(v: a) -> a = v\n`;
      const src = shape === 0
        ? `${t2h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let x = id(v: WR { f: { ..r, a: q + q } })\n  1\n}\n`
        : shape === 1
          ? `${t2h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let r = { a: (q, 0), b: 1 }\n  let x = id(v: { ..r, a: (q + q, 1) })\n  if x.a.0 > D.max { 99 } else { 1 }\n}\n`
          : shape === 2
            ? `${t2h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let x = id(v: Box { val: { ..r, a: q + q } })\n  if x.val.a > D.max { 99 } else { 1 }\n}\n`
            : shape === 3
              ? `${t2h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let x = id(v: if n > 0 { { ..r, a: q + q } } else { r })\n  if x.a > D.max { 99 } else { 1 }\n}\n`
              : shape === 4
                ? `${t2h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let x = id(v: W(RC { v: (q + q, 1 / (n - n)) }))\n  1\n}\n`
                : `${t2h}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let x: WrapR(RC) = id(v: WR { f: RC { v: (q + q, 1 / (n - n)) } })\n  1\n}\n`;
      return { family: "spread-nested-branches-t2t3t6", modName, src, args: [vInt(n)] };
    }
    case 45: {
      // Family 46: random context × narrowing/trap shape (SSOT `expr_hint_only` + C82-3/5/6)
      const n = rng.pick([3, 6]);
      const ctxKind = rng.int(0, 10);
      const shapeKind = rng.int(0, 5);
      const h45 = `${hdr}pub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub struct Box(a) { val: a }\npub type Wrap(a) = | W(a)\npub type WrapR(a) = | WR { f: a }\npub error Boom = | Boom\nfn id(v: a) -> a = v\nfn sink(v: a) -> Int = 1\nfn may(n: Int) -> Int fails Boom = if n < 0 { fail Boom } else { n }\n`;
      const shapeExpr = shapeKind === 0
        ? `RC { v: (q + q, 1 / (n - n)) }`
        : shapeKind === 1
          ? `{ ..r, a: q + q }`
          : shapeKind === 2
            ? `Box { val: RC { v: (q + q, 1 / (n - n)) } }`
            : shapeKind === 3
              ? `W(RC { v: (q + q, 1 / (n - n)) })`
              : shapeKind === 4
                ? `WR { f: RC { v: (q + q, 1 / (n - n)) } }`
                : `WrapR.WR { f: RC { v: (q + q, 1 / (n - n)) } }`;
      const body = ctxKind === 0
        ? `let _x = ${shapeExpr}\n  1`
        : ctxKind === 1
          ? `let _x = (${shapeExpr}, 1)\n  1`
          : ctxKind === 2
            ? `let _x = [${shapeExpr}]\n  1`
            : ctxKind === 3
              ? `let _x = { p: ${shapeExpr} }\n  1`
              : ctxKind === 4
                ? `let _x = if n > 0 { ${shapeExpr} } else { ${shapeExpr} }\n  1`
                : ctxKind === 5
                  ? `let _x = match n { 6 => ${shapeExpr}, _ => ${shapeExpr}, }\n  1`
                  : ctxKind === 6
                    ? `let _x = try { let _ = may(n: n)?\n    ${shapeExpr} } catch { Boom => ${shapeExpr}, }\n  1`
                    : ctxKind === 7
                      ? `let _x = id(v: ${shapeExpr})\n  1`
                      : ctxKind === 8
                        ? `sink(v: ${shapeExpr})`
                        : ctxKind === 9
                          ? `let _x = ${shapeExpr} |> id()\n  1`
                          : `let _z: D = Array.get([q + q, q / (q - q)], 0)\n  1`;
      return { family: "ssot-ctx-shape-c82", modName, src: `${h45}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  ${body}\n}\n`, args: [vInt(n)] };
    }
    case 46: {
      // Family 47: shared bare/qualified ADT & Error ctors + error-union catch + piped builtins (C82-2/7/10/11/13)
      const n = rng.pick([-5, 5, 6]);
      const variant = rng.int(0, 4);
      const h46 = `${hdr}import Core.Text\nimport Core.Int\npub domain D = Int in 0..=10\npub type A = | Mk(Int) | Z\npub type B = | Mk(Int) | Z\npub error E = | Bad(Int)\npub error F = | Bad(Int)\nfn boom(n: Int) -> Int fails { E, F } = if n > 0 { fail F.Bad(n) } else { fail E.Bad(n) }\n`;
      const src = variant === 0
        ? `${h46}pub export fn main(n: Int) -> Int uses {} = {\n  let z = B.Mk(n)\n  match z { Mk(x) => x, Z => 0, }\n}\n`
        : variant === 1
          ? `${h46}pub export fn main(n: Int) -> Int uses {} = {\n  let z: A = Z\n  match z { Z => 11, Mk(x) => x, }\n}\n`
          : variant === 2
            ? `${h46}pub export fn main(n: Int) -> Int uses {} = try { boom(n: n)? } catch { E.Bad(x) => 100 + x, F.Bad(x) => 200 + x, }\n`
            : variant === 3
              ? `${h46}pub export fn main(n: Int) -> Int uses {} = {\n  let s = Array.len([1, 2, 3] |> Array.slice(start: 0, end: 2))\n  let t = "hello" |> Text.utf8_byte_len()\n  s + t + ([n, 2] |> Array.get(0))\n}\n`
              : `${h46}pub export fn main(n: Int) -> Int uses {} = (n |> Int.div_euclid(rhs: 2)) + (n |> Int.rem_euclid(rhs: 3))\n`;
      return { family: "shared-ctor-err-union-piped-c82", modName, src, args: [vInt(n)] };
    }
    case 47: {
      // Family 48: annotated let/return, Array.{map,fold,slice}, ArrayBuilder.push, and depth-2 SSOT nesting (Opus V2–V5, Astra C83-4..C83-8)
      const n = rng.pick([3, 6]);
      const k = rng.int(0, 8);
      const h47 = `${hdr}pub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub struct Box(a) { val: a }\npub type WrapR(a) = | WR { f: a }\nfn id(v: a) -> a = v\nfn ret_rec(n: Int) -> { p: (D, Int) } = {\n  let q = D.from_int(n)\n  { p: (q + q, 1 / (n - n)) }\n}\n`;
      const body = k === 0
        ? `let _x: Array((D, Int)) = [(q + q, 1 / (n - n))]\n  1`
        : k === 1
          ? `let _r = ret_rec(n: n)\n  1`
          : k === 2
            ? `let _x: (D, Int) = Array.fold([1], init: (q + q, 1 / (n - n)), step: fn(acc, x) => acc)\n  1`
            : k === 3
              ? `let _x: Array(RC) = Array.slice([RC { v: (q + q, 1 / (n - n)) }], start: 0, end: 1)\n  1`
              : k === 4
                ? `let _xs: Array(D) = Array.build(fn(b) => { b |> ArrayBuilder.push(q + q)\n    let _ = 1 / (n - n)\n    () })\n  1`
                : k === 5
                  ? `let _z: D = id(v: if n > 0 { Array.get([q + q, q], 1) } else { q })\n  7`
                  : k === 6
                    ? `let _z: Array({ x: D }) = id(v: Array.map([n], fn(i) => Array.get([{ ..rx, x: q + q }, rx], 1)))\n  7`
                    : k === 7
                      ? `let _x = (WrapR.WR { f: { ..r, a: q + q } }, 1)\n  99`
                      : `let _z = [RC { v: (q, n) }, RC { v: (q + q, 1 / (n - n)) }]\n  1`;
      return { family: "ssot-depth2-builtins-c84", modName, src: `${h47}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let rx = { x: q }\n  ${body}\n}\n`, args: [vInt(n)] };
    }
    case 48: {
      // Family 49: contract & invariant `Array.contains` (literals, arithmetic, tuples, domains, piped/paren, opaque OB)
      const n = rng.pick([2, 5, 6]);
      const k = rng.int(0, 7);
      const h48 = `${hdr}pub domain D = Int in 0..=10\npub opaque type Ev = Int\n  invariant Array.contains([2, 4, 6], self)\npub opaque type NoZ = Array(Int)\n  invariant !Array.contains(self, 0)\npub opaque type OB = Bool\nfn mk_ev(x: Int) -> Ev = x\nfn mk_noz(xs: Array(Int)) -> NoZ = xs\n`;
      const src = k === 0
        ? `${h48}pub export fn main(n: Int) -> Int uses {} = {\n  let _e = mk_ev(x: n)\n  n\n}\n`
        : k === 1
          ? `${h48}pub export fn main(n: Int) -> Int uses {} = {\n  let _z = mk_noz(xs: if n == 5 { [0] } else { [1, n] })\n  n\n}\n`
          : k === 2
            ? `${h48}fn chk(n: Int) -> Int\n  requires Array.contains([1, 2, 6], n)\n  = n\npub export fn main(n: Int) -> Int uses {} = chk(n: n)\n`
            : k === 3
              ? `${h48}fn chk(xs: Array(Int), n: Int) -> Int\n  requires Array.contains(xs, n * 2)\n  = n\npub export fn main(n: Int) -> Int uses {} = chk(xs: [4, 12], n: n)\n`
              : k === 4
                ? `${h48}fn chk(n: Int) -> Int\n  requires ([(2, 1), (6, 1)] |> Array.contains((n, 1)))\n  = n\npub export fn main(n: Int) -> Int uses {} = chk(n: n)\n`
                : k === 5
                  ? `${h48}fn chk(n: Int) -> Int\n  requires { let f: fn(Array(Int), Int) -> Bool = Array.contains\n    f([2, 6], n) }\n  = n\npub export fn main(n: Int) -> Int uses {} = chk(n: n)\n`
                  : k === 6
                    ? `${h48}fn chk(n: Int) -> Int\n  requires { let b: OB = true\n    Array.contains([true], b) }\n  = n\npub export fn main(n: Int) -> Int uses {} = chk(n: n)\n`
                    : `${h48}fn chk(n: Int) -> Int\n  requires { let b: OB = true\n    (Array.contains)([b], true) }\n  = n\npub export fn main(n: Int) -> Int uses {} = chk(n: n)\n`;
      return { family: "contract-contains-c90", modName, src, args: [vInt(n)] };
    }
    default: {
      // Family 50: parenthesized `(Array.{contains,push,set,concat})` with `?`/`fail`, domain `q`/`q+q` + second trap, body-mode opaqueArray `Array.contains`, and generic wrappers with `?`/`1/0`/`b.push`
      const n = rng.pick([3, 6]);
      const k = rng.int(0, 17);
      const h49 = `${hdr}pub domain D = Int in 0..=10\npub opaque type Pos = Int\n  invariant self > 0\npub error E = | Boom\nfn mk_p(x: Int) -> Pos = x\nfn id(v: a) -> a = v\nfn first(a: x, b: Int) -> x = a\nfn div_first(v: a, n: Int) -> a = { let _ = 1 / n\n  v }\nfn wrap_rec(x: a) -> { v: a } = { v: x }\nfn has_p(ps: Array(Pos), x: Int) -> Bool = Array.contains(ps, x)\nfn may(x: Int) -> Int fails { E } = { if x == 6 { fail E.Boom } else { x } }\n`;
      const body = k === 0
        ? `try { if (Array.contains)([n], if may(x: n)? == 5 { p } else { n }) { 1 } else { 0 } } catch { Boom => 9, }`
        : k === 1
          ? `if (Array.contains)([{ x: n, y: q }], if n == 6 { { x: n, y: q + q } } else { { x: p, y: q } }) { 1 } else { 0 }`
          : k === 2
            ? `Array.len((Array.push)([q], q + q))`
            : k === 3
              ? `Array.len((Array.push)([q + q], q))`
              : k === 4
                ? `Array.len((Array.set)([q], 0, q + q))`
                : k === 5
                  ? `Array.len((Array.set)([q + q], 0, q))`
                  : k === 6
                    ? `Array.len((Array.concat)([q + q], [q]))`
                    : k === 7
                      ? `try { if (Array.contains)([1], { let _ = may(x: n)?\n    p }) { 1 } else { 7 } } catch { Boom => 8, }`
                      : k === 8
                        ? `if has_p(ps: [1, 3, 6], x: n) { 1 } else { 0 }`
                        : k === 9
                          ? `if has_p(ps: [1, 3, 6], x: 0 - n) { 1 } else { 0 }`
                          : k === 10
                            ? `try { Array.len((Array.push)([(q, 1)], (q + q, may(x: n)?))) } catch { Boom => 9, }`
                            : k === 11
                              ? `Array.len((Array.set)([(q, 1)], 0, (q + q, 1 / (n - n))))`
                              : k === 12
                                ? `Array.len((Array.concat)([(q, 1)], [(q + q, 1 / (n - n))]))`
                                : k === 13
                                  ? `let a = (Array.push)([1], p)\n  if div_first(v: a, n: 0) == [1] { 1 } else { 2 }`
                                  : k === 14
                                    ? `let a = (Array.push)([1], p)\n  try { if first(a: a, b: may(x: n)?) == [1] { 1 } else { 2 } } catch { Boom => 77, }`
                                    : k === 15
                                      ? `let xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {\n    let a = id(v: (Array.push)([1], { b.push(n)\n      p }))\n    let _ = a == [1, n]\n    ()\n  })\n  Array.len(xs)`
                                      : k === 16
                                        ? `try { if Array.contains([1], first(a: p, b: may(x: n)?)) { 1 } else { 2 } } catch { Boom => 77, }`
                                        : `try { if Array.contains([{ v: 1 }], wrap_rec(x: first(a: p, b: may(x: n)?))) { 1 } else { 2 } } catch { Boom => 77, }`;
      return { family: "paren-array-ops-c91", modName, src: `${h49}pub export fn main(n: Int) -> Int uses {} = {\n  let q = D.from_int(n)\n  let p = mk_p(x: n)\n  ${body}\n}\n`, args: [vInt(n)] };
    }
  }
}

// =============================================================================
// Runner
// =============================================================================

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let binPath: string | null = null;
  let seed0 = 42;
  let totalPrograms = 500;
  let noSpecs = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--seed" && i + 1 < args.length) seed0 = Number.parseInt(args[++i]!, 10);
    else if (a === "--programs" && i + 1 < args.length) totalPrograms = Number.parseInt(args[++i]!, 10);
    else if (a === "--no-specs") noSpecs = true;
    else if (!binPath) binPath = a;
    else throw new Error(`Unexpected arg: ${a}`);
  }
  if (!binPath) {
    console.error("Usage: bun run compiler/tests/fuzz_codegen.ts <path-to-tautc> [--seed N] [--programs N] [--no-specs]");
    console.error("       node compiler/tests/fuzz_codegen.ts <path-to-tautc> [--seed N] [--programs N] [--no-specs]");
    process.exit(2);
  }

  const rng = makeRng(seed0);
  const workDir = mkdtempSync(join(tmpdir(), "taut-fuzz-cg-"));
  const started = performance.now();
  let tested = 0;
  let oracleSkipped = 0;
  let discrepancies = 0;
  const familyCounts: Record<string, number> = {};
  const failures: string[] = [];

  try {
    for (let i = 0; i < totalPrograms; i++) {
      const prog = genProgram(i, rng);

      // Skip `pub export fn` contract-testing programs under `--no-specs` because the public JS facade
      // still enforces `requires` at the untrusted boundary even without `--runtime-check-specs`.
      if (noSpecs && /\b(requires|ensures)\b/.test(prog.src)) {
        continue;
      }

      // 1. Frozen Phase 0A Oracle
      let checked;
      try {
        checked = typecheckModule(parseModule(prog.src));
      } catch (err) {
        oracleSkipped++;
        if (failures.length < 15) {
          failures.push(`ORACLE REJECT [${i}:${prog.family}]: ${err instanceof Error ? err.message : String(err)}\n${prog.src}`);
        }
        continue;
      }
      let oracle: EvalRes;
      try {
        const out = runModuleFn(checked, "main", prog.args, { checkContracts: !noSpecs });
        oracle = out.ok
          ? { status: "ok", value: oracleToTagged(out.value) }
          : { status: "fail", error: oracleToTagged(out.error) };
      } catch (err) {
        if (err instanceof TautTrap) oracle = { status: "trap", kind: err.kind, message: err.message };
        else throw err;
      }
      tested++;
      familyCounts[prog.family] = (familyCounts[prog.family] ?? 0) + 1;

      // 2. Native Blood `taut_interp`
      const argsJson = JSON.stringify(prog.args.map(oracleToTagged));
      const evFlags = ["__diff-eval", "--stdin", "--fn", `${prog.modName}.main`, "--args", argsJson];
      if (noSpecs) evFlags.push("--no-contracts");
      const evProc = spawnSync(
        binPath,
        evFlags,
        { input: prog.src, encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 10_000 },
      );
      if (evProc.signal !== null || evProc.status !== 0) {
        discrepancies++;
        if (failures.length < 15) {
          failures.push(`INTERP CRASH [${i}:${prog.family}]: ${(evProc.stderr || evProc.stdout).slice(0, 200)}`);
        }
        continue;
      }
      const nativeEval = JSON.parse(evProc.stdout.trim()) as EvalRes;
      const evalDiff = compareEvalRes(oracle, nativeEval);
      if (evalDiff !== null) {
        discrepancies++;
        if (failures.length < 15) {
          failures.push(`INTERP DIFF [${i}:${prog.family}]: ${evalDiff}\n${prog.src}`);
        }
        continue;
      }

      // 3. Native Blood `taut_js` (`--runtime-check-specs` unless `--no-specs`)
      const outDir = join(workDir, `p${i}`);
      mkdirSync(outDir, { recursive: true });
      const jsFlags = noSpecs
        ? ["build", "--js", "--stdin", "--out", outDir]
        : ["build", "--js", "--runtime-check-specs", "--stdin", "--out", outDir];
      const jsProc = spawnSync(
        binPath,
        jsFlags,
        { input: prog.src, encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 10_000 },
      );
      if (jsProc.signal !== null || jsProc.status !== 0) {
        discrepancies++;
        if (failures.length < 15) {
          failures.push(`JS BUILD FAIL [${i}:${prog.family}]: ${(jsProc.stderr || jsProc.stdout).slice(0, 200)}`);
        }
        continue;
      }
      try {
        const mod = (await import(`${pathToFileURL(join(outDir, `${prog.modName}.mjs`)).href}`)) as {
          main: (...xs: unknown[]) => any;
        };
        const res = mod.main(...prog.args.map(toJsFacadeArg));
        if (typeof res === "object" && res !== null && "ok" in res) {
          if (res.ok) {
            if (oracle.status !== "ok") {
              discrepancies++;
              if (failures.length < 15) failures.push(`JS OK vs oracle ${oracle.status} [${i}:${prog.family}]\n${prog.src}`);
            } else {
              const e = compareJsValue(res.value, oracle.value);
              if (e) {
                discrepancies++;
                if (failures.length < 15) failures.push(`JS VAL DIFF [${i}:${prog.family}]: ${e}\n${prog.src}`);
              }
            }
          } else {
            const k = res.error?.kind ?? "";
            if (oracle.status === "ok") {
              discrepancies++;
              if (failures.length < 15) failures.push(`JS ERR ${k} vs oracle ok [${i}:${prog.family}]\n${prog.src}`);
            } else if (oracle.status === "trap") {
              if (k !== oracle.kind && k !== `Taut.Boundary.${oracle.kind}`) {
                discrepancies++;
                if (failures.length < 15) failures.push(`JS TRAP ${k} vs oracle ${oracle.kind} [${i}:${prog.family}]\n${prog.src}`);
              }
            } else if (oracle.error.k === "Variant") {
              const qual = `${oracle.error.owner}.${oracle.error.tag}`;
              if (k !== qual && k !== oracle.error.tag) {
                discrepancies++;
                if (failures.length < 15) failures.push(`JS FAIL ${k} vs oracle ${qual} [${i}:${prog.family}]\n${prog.src}`);
              }
            }
          }
        }
      } catch (err) {
        const e = err as { kind?: string; name?: string; message?: string };
        const kind = e.kind ?? e.name ?? "Unknown";
        if (oracle.status !== "trap" || (kind !== oracle.kind && kind !== `Taut.Boundary.${oracle.kind}`)) {
          discrepancies++;
          if (failures.length < 15) {
            failures.push(`JS THREW ${kind} (${e.message}) vs oracle ${JSON.stringify(oracle)} [${i}:${prog.family}]\n${prog.src}`);
          }
        }
      }
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  const elapsedMs = performance.now() - started;
  const ok = discrepancies === 0 && oracleSkipped === 0 && (noSpecs ? tested > 0 : tested === totalPrograms);
  console.log(
    JSON.stringify(
      {
        status: ok ? "PASS" : "FAIL",
        runtime: typeof Bun !== "undefined" ? `bun-${Bun.version}` : `node-${process.version}`,
        specs: !noSpecs,
        seed: seed0,
        requested: totalPrograms,
        tested,
        oracleSkipped,
        discrepancies,
        families: familyCounts,
        elapsedMs: Number(elapsedMs.toFixed(1)),
      },
      null,
      2,
    ),
  );
  if (!ok) {
    console.error(failures.join("\n---\n"));
    process.exit(1);
  }
}

void main();
