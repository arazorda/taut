/**
 * Taut Phase 1 — Differential Numerics, Text & Hash Harness (`taut_base` vs Frozen Phase 0A Oracle).
 *
 * Usage:
 *   bun run compiler/tests/diff_numerics.ts <path-to-tautc> [--strict-err] [--batch-size N]
 *   bun run compiler/tests/diff_numerics.ts --self-check
 *
 * Spawns `<path-to-tautc> __diff-numerics`, writes deterministic NDJSON requests to stdin
 * (one JSON object per line), reads NDJSON responses from stdout (strict 1:1 line order),
 * and compares every result against the frozen Phase 0A reference implementation:
 *   - `phase0/0a-kernel/src/numerics.ts`
 *   - `phase0/0a-kernel/src/primitives.ts`
 *   - Node/Bun `crypto.createHash("sha256")`
 *
 * ============================================================================
 * NDJSON Protocol Specification (`tautc __diff-numerics`)
 * ============================================================================
 * Each request is a single UTF-8 JSON line; each response is a single UTF-8 JSON line.
 * On errors, emit `{"ok":false,"err":"<TrapKind>"}` matching the Phase 0A trap kind names:
 *   `IntOverflow`, `Int32Overflow`, `DivByZero`, `DecimalOverflow`,
 *   `InvalidDecimalLiteral`, `InvalidDecimalScale`, `ScaleMismatch`, `InvalidRoundingMode`.
 *
 * 1. `int53` (operands `a`, `b` are base-10 integer strings to avoid JSON float rounding):
 *    req: `{"op":"int53","fn":"add|sub|mul|div|rem|div_euclid|rem_euclid","a":"...","b":"..."}`
 *    res: `{"ok":true,"val":"..."}` | `{"ok":false,"err":"..."}`
 *
 * 2. `int32` (`a`, `b` are JSON integers in signed 32-bit range; `neg` sends `b: 0` and ignores `b`):
 *    req: `{"op":"int32","fn":"add|sub|mul|div|rem|neg","a":0,"b":0}`
 *    res: `{"ok":true,"val":0}` | `{"ok":false,"err":"..."}`
 *
 * 3. `wrap32` (`a`, `b` are JSON integers interpreted modulo 2^32 as signed 32-bit; shifts mask `& 31`;
 *             `shr` = arithmetic right shift `>>`, `ushr` = logical right shift `>>>` cast back to signed `| 0`):
 *    req: `{"op":"wrap32","fn":"add|sub|mul|shl|shr|ushr|and|or|xor","a":0,"b":0}`
 *    res: `{"ok":true,"val":0}` | `{"ok":false,"err":"..."}`
 *
 * 4. `dec53_parse` (strict canonical boundary wire string at exact `scale` in 1..=6):
 *    req: `{"op":"dec53_parse","s":"...","scale":2}`
 *    res: `{"ok":true,"coeff":"...","fmt":"..."}` | `{"ok":false,"err":"..."}`
 *
 * 5. `dec53_mul` (`a`, `b` are base-10 integer *coefficient* strings at scales `sa`, `sb` -> `to`):
 *    req: `{"op":"dec53_mul","a":"...","sa":2,"b":"...","sb":4,"to":2,"round":"HalfEven|Floor|Ceil|Trunc"}`
 *    res: `{"ok":true,"val":"..."}` | `{"ok":false,"err":"..."}`
 *
 * 6. `dec53_div` (`a`, `b` are base-10 integer *coefficient* strings at scales `sa`, `sb` -> `to`):
 *    req: `{"op":"dec53_div","a":"...","sa":2,"b":"...","sb":2,"to":2,"round":"HalfEven|Floor|Ceil|Trunc"}`
 *    res: `{"ok":true,"val":"..."}` | `{"ok":false,"err":"..."}`
 *
 * 7. `text` (`a`, `b` are valid Unicode scalar sequences, zero lone surrogates):
 *    req: `{"op":"text","a":"...","b":"..."}`
 *    res: `{"utf16":0,"utf8":0,"scalars":0,"cmp_scalar":-1|0|1,"cmp_utf16":-1|0|1}`
 *    (lengths `utf16`, `utf8`, `scalars` are measured on `a`; comparisons compare `a` vs `b`.)
 *
 * 8. `sha256` (UTF-8 encoding of `s`; lowercase 64-char hex digest):
 *    req: `{"op":"sha256","s":"..."}`
 *    res: `{"hex":"..."}`
 * ============================================================================
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  MAX_INT32,
  MAX_SAFE_INT,
  MIN_INT32,
  MIN_SAFE_INT,
  TautTrap,
  decimal53Div,
  decimal53Mul,
  formatDecimal53,
  int32Add,
  int32Div,
  int32Mul,
  int32Neg,
  int32Rem,
  int32Sub,
  intAdd,
  intDiv,
  intDivEuclid,
  intMul,
  intRem,
  intRemEuclid,
  intSub,
  parseDecimal53String,
  type RoundingMode,
  wrapInt32Add,
  wrapInt32BitAnd,
  wrapInt32BitOr,
  wrapInt32BitXor,
  wrapInt32Mul,
  wrapInt32Shl,
  wrapInt32ShrArith,
  wrapInt32ShrLogic,
  wrapInt32Sub,
} from "../../phase0/0a-kernel/src/numerics.ts";
import {
  textCompareScalar,
  textCompareUtf16,
  textScalarCount,
  textUtf16Len,
  textUtf8ByteLen,
} from "../../phase0/0a-kernel/src/primitives.ts";

// =============================================================================
// Types
// =============================================================================

type Int53Fn = "add" | "sub" | "mul" | "div" | "rem" | "div_euclid" | "rem_euclid";
type Int32Fn = "add" | "sub" | "mul" | "div" | "rem" | "neg";
type Wrap32Fn = "add" | "sub" | "mul" | "shl" | "shr" | "ushr" | "and" | "or" | "xor";

type DiffReq =
  | { op: "int53"; fn: Int53Fn; a: string; b: string }
  | { op: "int32"; fn: Int32Fn; a: number; b: number }
  | { op: "wrap32"; fn: Wrap32Fn; a: number; b: number }
  | { op: "dec53_parse"; s: string; scale: number }
  | { op: "dec53_mul"; a: string; sa: number; b: string; sb: number; to: number; round: RoundingMode }
  | { op: "dec53_div"; a: string; sa: number; b: string; sb: number; to: number; round: RoundingMode }
  | { op: "text"; a: string; b: string }
  | { op: "sha256"; s: string };

type DiffRes = Record<string, unknown>;

interface TestCase {
  req: DiffReq;
  expected: DiffRes;
  tag: string;
}

const ROUND_MODES: readonly RoundingMode[] = ["HalfEven", "Floor", "Ceil", "Trunc"];
const INT53_FNS: readonly Int53Fn[] = ["add", "sub", "mul", "div", "rem", "div_euclid", "rem_euclid"];
const INT32_FNS: readonly Int32Fn[] = ["add", "sub", "mul", "div", "rem", "neg"];
const WRAP32_FNS: readonly Wrap32Fn[] = ["add", "sub", "mul", "shl", "shr", "ushr", "and", "or", "xor"];

// =============================================================================
// Deterministic PRNG (Mulberry32)
// =============================================================================

class Rng {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0;
  }
  nextU32(): number {
    let t = (this.state = (this.state + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  }
  int(min: number, max: number): number {
    const span = max - min + 1;
    const x = this.nextU32() * 0x100000 + (this.nextU32() & 0xfffff);
    return min + (x % span);
  }
  pick<T>(arr: readonly T[]): T {
    return arr[this.nextU32() % arr.length]!;
  }
  bool(): boolean {
    return (this.nextU32() & 1) === 1;
  }
}

// =============================================================================
// Frozen Phase 0A Oracle Evaluator
// =============================================================================

function trapKind(err: unknown): string {
  if (err instanceof TautTrap) return err.kind;
  return err instanceof Error ? err.message : String(err);
}

function canonIntStr(n: number): string {
  return n === 0 ? "0" : String(n);
}

function parseInt53Arg(s: string): number {
  const n = Number(s);
  if (!Number.isSafeInteger(n)) {
    throw new TautTrap("IntOverflow", `Operand outside Int53 range: ${s}`);
  }
  return n === 0 ? 0 : n;
}

function evalOracle(req: DiffReq): DiffRes {
  try {
    switch (req.op) {
      case "int53": {
        const a = parseInt53Arg(req.a);
        const b = parseInt53Arg(req.b);
        let r: number;
        switch (req.fn) {
          case "add":
            r = intAdd(a, b);
            break;
          case "sub":
            r = intSub(a, b);
            break;
          case "mul":
            r = intMul(a, b);
            break;
          case "div":
            r = intDiv(a, b);
            break;
          case "rem":
            r = intRem(a, b);
            break;
          case "div_euclid":
            r = intDivEuclid(a, b);
            break;
          case "rem_euclid":
            r = intRemEuclid(a, b);
            break;
        }
        return { ok: true, val: canonIntStr(r) };
      }
      case "int32": {
        let r: number;
        switch (req.fn) {
          case "add":
            r = int32Add(req.a, req.b);
            break;
          case "sub":
            r = int32Sub(req.a, req.b);
            break;
          case "mul":
            r = int32Mul(req.a, req.b);
            break;
          case "div":
            r = int32Div(req.a, req.b);
            break;
          case "rem":
            r = int32Rem(req.a, req.b);
            break;
          case "neg":
            r = int32Neg(req.a);
            break;
        }
        return { ok: true, val: r === 0 ? 0 : r };
      }
      case "wrap32": {
        let r: number;
        switch (req.fn) {
          case "add":
            r = wrapInt32Add(req.a, req.b);
            break;
          case "sub":
            r = wrapInt32Sub(req.a, req.b);
            break;
          case "mul":
            r = wrapInt32Mul(req.a, req.b);
            break;
          case "shl":
            r = wrapInt32Shl(req.a, req.b);
            break;
          case "shr":
            r = wrapInt32ShrArith(req.a, req.b);
            break;
          case "ushr":
            r = wrapInt32ShrLogic(req.a, req.b);
            break;
          case "and":
            r = wrapInt32BitAnd(req.a, req.b);
            break;
          case "or":
            r = wrapInt32BitOr(req.a, req.b);
            break;
          case "xor":
            r = wrapInt32BitXor(req.a, req.b);
            break;
        }
        return { ok: true, val: r === 0 ? 0 : r };
      }
      case "dec53_parse": {
        const coeff = parseDecimal53String(req.s, req.scale);
        const fmt = formatDecimal53(coeff, req.scale, false);
        return { ok: true, coeff: canonIntStr(coeff), fmt };
      }
      case "dec53_mul": {
        const a = parseInt53Arg(req.a);
        const b = parseInt53Arg(req.b);
        const r = decimal53Mul(a, req.sa, b, req.sb, req.to, req.round);
        return { ok: true, val: canonIntStr(r) };
      }
      case "dec53_div": {
        const a = parseInt53Arg(req.a);
        const b = parseInt53Arg(req.b);
        const r = decimal53Div(a, req.sa, b, req.sb, req.to, req.round);
        return { ok: true, val: canonIntStr(r) };
      }
      case "text": {
        return {
          utf16: textUtf16Len(req.a),
          utf8: textUtf8ByteLen(req.a),
          scalars: textScalarCount(req.a),
          cmp_scalar: textCompareScalar(req.a, req.b),
          cmp_utf16: textCompareUtf16(req.a, req.b),
        };
      }
      case "sha256": {
        return { hex: createHash("sha256").update(req.s, "utf8").digest("hex") };
      }
    }
  } catch (err) {
    return { ok: false, err: trapKind(err) };
  }
}

// =============================================================================
// Case Generator (~5,000 deterministic edge + pseudo-random cases)
// =============================================================================

function generateCases(): TestCase[] {
  const rng = new Rng(0x7a07_0041);
  const cases: TestCase[] = [];
  const push = (req: DiffReq, tag: string) => {
    cases.push({ req, expected: evalOracle(req), tag });
  };

  // --- 1. Int53 (edge matrix + random) ---
  const int53Edges = [
    0,
    1,
    -1,
    2,
    -2,
    3,
    -3,
    7,
    -7,
    10,
    -10,
    MAX_INT32,
    MIN_INT32,
    MAX_SAFE_INT,
    MIN_SAFE_INT,
    MAX_SAFE_INT - 1,
    MIN_SAFE_INT + 1,
    Math.floor(MAX_SAFE_INT / 2),
    Math.ceil(MIN_SAFE_INT / 2),
    94_906_265, // sqrt(2^53 - 1) floor
    94_906_266, // sqrt(2^53 - 1) ceil
    -94_906_265,
    -94_906_266,
    1_000_000_000_000,
    -1_000_000_000_000,
  ];
  for (const a of [0, 1, -1, 7, -7, MAX_SAFE_INT, MIN_SAFE_INT, MAX_SAFE_INT - 1, MIN_SAFE_INT + 1, 94_906_265, 94_906_266]) {
    for (const b of [0, 1, -1, 2, -2, 3, -3, MAX_SAFE_INT, MIN_SAFE_INT, 94_906_266]) {
      for (const fn of INT53_FNS) {
        push({ op: "int53", fn, a: String(a), b: String(b) }, "int53-edge");
      }
    }
  }
  for (let i = 0; i < 650; i++) {
    const fn = rng.pick(INT53_FNS);
    const a = rng.bool() ? rng.pick(int53Edges) : rng.int(-1_000_000_000_000, 1_000_000_000_000);
    const b = rng.bool() ? rng.pick(int53Edges) : rng.int(-1_000_000_000_000, 1_000_000_000_000);
    push({ op: "int53", fn, a: String(a), b: String(b) }, "int53-rand");
  }

  // --- 2. Int32 (edge matrix incl. MIN_INT32 / -1, MIN_INT32 % -1, -MIN_INT32 + random) ---
  const int32Edges = [0, 1, -1, 2, -2, 7, -7, 46340, 46341, -46340, -46341, MAX_INT32, MIN_INT32, MAX_INT32 - 1, MIN_INT32 + 1];
  for (const a of [0, 1, -1, 7, -7, MAX_INT32, MIN_INT32, 46340, 46341]) {
    for (const b of [0, 1, -1, 2, -2, 3, -3, MAX_INT32, MIN_INT32, 46341]) {
      for (const fn of ["add", "sub", "mul", "div", "rem"] as const) {
        push({ op: "int32", fn, a, b }, "int32-edge");
      }
    }
    push({ op: "int32", fn: "neg", a, b: 0 }, "int32-neg-edge");
  }
  for (let i = 0; i < 300; i++) {
    const fn = rng.pick(INT32_FNS);
    const a = rng.bool() ? rng.pick(int32Edges) : rng.int(MIN_INT32, MAX_INT32);
    const b = fn === "neg" ? 0 : rng.bool() ? rng.pick(int32Edges) : rng.int(MIN_INT32, MAX_INT32);
    push({ op: "int32", fn, a, b }, "int32-rand");
  }

  // --- 3. WrapInt32 (edge matrix incl. shift masking & 31, logical vs arithmetic right shift) ---
  const wrapEdges = [0, 1, -1, 2, -2, 31, 32, 33, -1, -31, -32, MAX_INT32, MIN_INT32, 0x55555555, -0x55555555, 0x7fff0001, -0x7fff0001];
  for (const a of [0, 1, -1, MAX_INT32, MIN_INT32, 0x12345678, -0x12345678]) {
    for (const b of [0, 1, -1, 31, 32, 33, -1, MAX_INT32, MIN_INT32]) {
      for (const fn of WRAP32_FNS) {
        push({ op: "wrap32", fn, a, b }, "wrap32-edge");
      }
    }
  }
  for (let i = 0; i < 300; i++) {
    const fn = rng.pick(WRAP32_FNS);
    const a = rng.bool() ? rng.pick(wrapEdges) : rng.int(MIN_INT32, MAX_INT32);
    const b = rng.bool() ? rng.pick(wrapEdges) : rng.int(MIN_INT32, MAX_INT32);
    push({ op: "wrap32", fn, a, b }, "wrap32-rand");
  }

  // --- 4. Decimal53 strict canonical wire string parsing ---
  const parseCases: Array<[string, number]> = [
    ["0.0", 1],
    ["-0.0", 1],
    ["0.00", 2],
    ["-0.00", 2],
    ["0.000000", 6],
    ["-0.000000", 6],
    ["19.99", 2],
    ["-19.99", 2],
    ["100000000000.00", 2],
    ["90071992547409.91", 2],
    ["-90071992547409.91", 2],
    ["90071992547409.92", 2], // overflow by 1 cent
    ["-90071992547409.92", 2],
    ["900719925474099.1", 1],
    ["900719925474099.2", 1],
    ["9007199254.740991", 6],
    ["-9007199254.740991", 6],
    ["9007199254.740992", 6],
    ["0.000001", 6],
    ["-0.000001", 6],
    ["1.2345", 4],
    // Non-canonical / invalid wire strings (all MUST reject)
    ["00.50", 2],
    ["01.00", 2],
    ["-00.50", 2],
    ["-01.00", 2],
    ["+1.00", 2],
    ["1.00d", 2],
    ["1_000.00", 2],
    ["1e2", 2],
    ["1.0e2", 2],
    [" 1.00", 2],
    ["1.00 ", 2],
    ["1.", 2],
    [".50", 2],
    ["1", 2],
    ["", 2],
    ["-", 2],
    ["-.00", 2],
    ["1.0", 2], // scale mismatch
    ["1.000", 2], // scale mismatch
    ["1.00", 0], // invalid scale
    ["1.0000000", 7], // invalid scale
    ["1.00", 7],
    ["1.00", -1],
    ["9999999999999999.00", 2], // >16 sig digits
    ["1" + "0".repeat(199) + ".00", 2], // DoS cap
    ["a".repeat(200), 2], // non-numeric long string
    ["0." + "0".repeat(130), 2],
    ["12.3a", 2],
    ["--1.00", 2],
    ["1.2.3", 2],
  ];
  for (const [s, scale] of parseCases) {
    push({ op: "dec53_parse", s, scale }, "dec53-parse-edge");
  }
  for (let i = 0; i < 150; i++) {
    const scale = rng.int(1, 6);
    const neg = rng.bool();
    const maxMag = MAX_SAFE_INT;
    const mag = rng.int(0, Math.min(maxMag, 10 ** rng.int(1, 15)));
    const coeff = neg && mag !== 0 ? -mag : mag;
    const s = formatDecimal53(coeff, scale, false);
    push({ op: "dec53_parse", s, scale }, "dec53-parse-rand");
  }

  // --- 5. Decimal53 multiplication (exact half-ties, all 4 modes, BigInt fallback, overflow) ---
  const mulEdges: Array<[string, number, string, number, number]> = [
    // Exact half-even ties positive & negative (even and odd quotients)
    ["1", 2, "5", 1, 2], // 0.01 * 0.5 = 0.005 -> tie to 0 (even)
    ["3", 2, "5", 1, 2], // 0.03 * 0.5 = 0.015 -> tie to 2 (even)
    ["-1", 2, "5", 1, 2], // -0.005 -> tie to 0 (even)
    ["-3", 2, "5", 1, 2], // -0.015 -> tie to -2 (even)
    ["2", 2, "5", 1, 2], // 0.010 exact
    ["-2", 2, "5", 1, 2], // -0.010 exact
    ["25", 2, "5", 2, 2], // 0.25 * 0.05 = 0.0125 -> 1.25c
    ["15", 2, "10", 2, 2], // 0.15 * 0.10 = 0.0150 -> tie to 2
    ["-15", 2, "10", 2, 2], // -0.0150 -> tie to -2
    ["25", 2, "10", 2, 2], // 0.0250 -> tie to 2
    ["-25", 2, "10", 2, 2], // -0.0250 -> tie to -2
    // BigInt fallback (product exceeds 2^53 - 1, post-rounding fits in Int53)
    ["99999997", 2, "9999", 4, 2],
    ["9007199254740991", 2, "5000", 4, 2], // exact half of MAX_SAFE_INT!
    ["-9007199254740991", 2, "5000", 4, 2],
    ["9007199254740991", 6, "500000", 6, 6],
    ["400000000000001", 2, "125000", 6, 2],
    ["-400000000000001", 2, "125000", 6, 2],
    ["9007199254740991", 2, "10001", 4, 2], // overflow post-rounding
    ["9007199254740991", 1, "2", 1, 2], // upscale shift < 0
    ["9007199254740991", 1, "20", 1, 2], // upscale overflow
    ["0", 6, "9007199254740991", 6, 1],
    ["-1", 6, "1", 6, 2], // tiny negative rounding
    ["1", 6, "1", 6, 2], // tiny positive rounding
    ["499999", 6, "1", 2, 2], // just below half
    ["500000", 6, "1", 2, 2], // exact half
    ["500001", 6, "1", 2, 2], // just above half
    ["-499999", 6, "1", 2, 2],
    ["-500000", 6, "1", 2, 2],
    ["-500001", 6, "1", 2, 2],
    // Scale errors
    ["1", 0, "1", 2, 2],
    ["1", 2, "1", 7, 2],
    ["1", 2, "1", 2, 0],
    ["1", 2, "1", 2, 7],
  ];
  for (const [a, sa, b, sb, to] of mulEdges) {
    for (const round of ROUND_MODES) {
      push({ op: "dec53_mul", a, sa, b, sb, to, round }, "dec53-mul-edge");
    }
  }
  for (let i = 0; i < 650; i++) {
    const sa = rng.int(1, 6);
    const sb = rng.int(1, 6);
    const to = rng.int(1, 6);
    const round = rng.pick(ROUND_MODES);
    const large = rng.bool();
    const a = large
      ? (rng.bool() ? -1 : 1) * rng.int(1_000_000_000, MAX_SAFE_INT)
      : rng.int(-1_000_000, 1_000_000);
    const b = large
      ? (rng.bool() ? -1 : 1) * rng.int(1, 100_000_000)
      : rng.int(-1_000_000, 1_000_000);
    push({ op: "dec53_mul", a: String(a), sa, b: String(b), sb, to, round }, "dec53-mul-rand");
  }

  // --- 6. Decimal53 division (incl. Astra's 4_000_000_000_000.01 / 0.05 case!) ---
  const divEdges: Array<[string, number, string, number, number]> = [
    // Astra's famous BigInt-fallback scaling case: 4_000_000_000_000.01 / 0.05 at scale 2
    ["400000000000001", 2, "5", 2, 2],
    ["-400000000000001", 2, "5", 2, 2],
    ["400000000000001", 2, "-5", 2, 2],
    ["-400000000000001", 2, "-5", 2, 2],
    // Exact half ties (pos/neg numerator & denominator, even/odd quotient)
    ["1", 2, "2", 2, 2], // 0.5 -> 0 (even)
    ["3", 2, "2", 2, 2], // 1.5 -> 2 (even)
    ["-1", 2, "2", 2, 2],
    ["-3", 2, "2", 2, 2],
    ["1", 2, "-2", 2, 2],
    ["3", 2, "-2", 2, 2],
    ["-1", 2, "-2", 2, 2],
    ["-3", 2, "-2", 2, 2],
    ["1", 2, "200", 2, 2], // 0.005 -> tie
    ["3", 2, "200", 2, 2], // 0.015 -> tie
    ["-1", 2, "200", 2, 2],
    ["-3", 2, "200", 2, 2],
    // Large numerator with negative shift & positive shift
    ["9007199254740991", 2, "2", 2, 2],
    ["-9007199254740991", 2, "2", 2, 2],
    ["9007199254740991", 6, "3", 1, 6],
    ["9007199254740991", 1, "1000000", 6, 1],
    ["9007199254740991", 1, "100000", 6, 6], // shift = 11!
    ["1", 1, "9007199254740991", 6, 6],
    ["9007199254740991", 2, "1", 6, 2], // overflow
    ["1", 2, "0", 2, 2], // div by zero
    ["0", 2, "0", 2, 2], // div by zero
    ["0", 2, "-1", 2, 2], // -0 -> +0
    // Scale errors
    ["1", 0, "1", 2, 2],
    ["1", 2, "1", 7, 2],
    ["1", 2, "1", 2, 0],
    ["1", 2, "1", 2, 7],
  ];
  for (const [a, sa, b, sb, to] of divEdges) {
    for (const round of ROUND_MODES) {
      push({ op: "dec53_div", a, sa, b, sb, to, round }, "dec53-div-edge");
    }
  }
  for (let i = 0; i < 650; i++) {
    const sa = rng.int(1, 6);
    const sb = rng.int(1, 6);
    const to = rng.int(1, 6);
    const round = rng.pick(ROUND_MODES);
    const large = rng.bool();
    const a = large
      ? (rng.bool() ? -1 : 1) * rng.int(1_000_000_000, MAX_SAFE_INT)
      : rng.int(-1_000_000, 1_000_000);
    const bRaw = rng.int(-1_000_000, 1_000_000);
    const b = i % 50 === 0 ? 0 : bRaw === 0 ? 1 : bRaw;
    push({ op: "dec53_div", a: String(a), sa, b: String(b), sb, to, round }, "dec53-div-rand");
  }

  // --- 7. Text (UTF-8 / UTF-16 / scalars, canonical scalar vs UTF-16 ordering flip!) ---
  const textSamples = [
    "",
    "a",
    "abc",
    "hello, world!",
    "\u007f", // max 1-byte UTF-8
    "\u0080", // min 2-byte UTF-8
    "\u07ff", // max 2-byte UTF-8
    "\u0800", // min 3-byte UTF-8
    "é", // U+00E9 precomposed (1 scalar, 2 UTF-8, 1 UTF-16)
    "e\u0301", // decomposed (2 scalars, 3 UTF-8, 2 UTF-16) — NO normalization!
    "€", // 3-byte UTF-8
    "中", // CJK 3-byte UTF-8
    "\uD7FF", // max below surrogates
    "\uE000", // PUA (0xE000 > 0xD800 in UTF-16, but U+E000 < U+10000 in scalar order!)
    "\uFFFD",
    "\uFFFF", // max BMP
    "\u{10000}", // min supplementary (UTF-16: D800 DC00 -> flips vs U+E000!)
    "\u{1F600}", // grinning face emoji (4 UTF-8, 2 UTF-16, 1 scalar)
    "\u{1F1FA}\u{1F1F8}", // flag emoji
    "a\u{1F600}é中\uE000\u{10000}",
    "\u{10FFFF}", // max Unicode scalar
    "👨\u200D👩\u200D👧\u200D👦", // family ZWJ sequence
    "prefix\uE000tail",
    "prefix\u{10000}tail",
  ];
  for (const a of textSamples) {
    for (const b of ["", "a", "\uE000", "\u{10000}", "\u{1F600}", "\uFFFF", "\u{10FFFF}", "e\u0301", "é", a]) {
      push({ op: "text", a, b }, "text-edge");
    }
  }
  const textAlphabet = ["a", "z", "é", "\u0301", "中", "\uD7FF", "\uE000", "\uFFFF", "\u{10000}", "\u{1F600}", "\u{10FFFF}"];
  for (let i = 0; i < 150; i++) {
    const mk = () => {
      const len = rng.int(0, 12);
      let out = "";
      for (let k = 0; k < len; k++) out += rng.pick(textAlphabet);
      return out;
    };
    push({ op: "text", a: mk(), b: mk() }, "text-rand");
  }

  // --- 8. SHA-256 (NIST vectors + block-boundary lengths + UTF-8) ---
  const shaInputs = [
    "",
    "abc",
    "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", // NIST 448-bit
    "abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu", // NIST 896-bit
    "a".repeat(55), // exact single-block padding edge
    "a".repeat(56), // rolls into 2nd block
    "a".repeat(63),
    "a".repeat(64), // exact block size
    "a".repeat(65),
    "a".repeat(119),
    "a".repeat(120),
    "a".repeat(128),
    "a".repeat(1000),
    "hello\nworld",
    "é€\u{1F600}\uE000\u{10000}\u{10FFFF}",
    "Taut Phase 1 taut_base SHA-256 parity check",
  ];
  for (const s of shaInputs) {
    push({ op: "sha256", s }, "sha256-edge");
  }
  for (let i = 0; i < 40; i++) {
    const len = rng.int(0, 200);
    let s = "";
    for (let k = 0; k < len; k++) s += rng.pick(textAlphabet);
    push({ op: "sha256", s }, "sha256-rand");
  }

  return cases;
}

// =============================================================================
// Comparator & Runner
// =============================================================================

function compareResult(
  req: DiffReq,
  expected: DiffRes,
  actual: DiffRes,
  strictErr: boolean,
): string | null {
  if (req.op === "text") {
    for (const k of ["utf16", "utf8", "scalars", "cmp_scalar", "cmp_utf16"] as const) {
      if (actual[k] !== expected[k]) {
        return `field ${k}: expected ${JSON.stringify(expected[k])}, got ${JSON.stringify(actual[k])}`;
      }
    }
    return null;
  }
  if (req.op === "sha256") {
    if (actual.hex !== expected.hex) {
      return `hex: expected ${JSON.stringify(expected.hex)}, got ${JSON.stringify(actual.hex)}`;
    }
    return null;
  }
  if (actual.ok !== expected.ok) {
    return `ok: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
  }
  if (expected.ok === false) {
    if (typeof actual.err !== "string" || actual.err.length === 0) {
      return `missing non-empty err string: got ${JSON.stringify(actual)}`;
    }
    if (strictErr && actual.err !== expected.err) {
      return `err kind: expected ${JSON.stringify(expected.err)}, got ${JSON.stringify(actual.err)}`;
    }
    return null;
  }
  if (req.op === "dec53_parse") {
    if (actual.coeff !== expected.coeff || actual.fmt !== expected.fmt) {
      return `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
    }
    return null;
  }
  if (actual.val !== expected.val) {
    return `val: expected ${JSON.stringify(expected.val)}, got ${JSON.stringify(actual.val)}`;
  }
  return null;
}

function main(): void {
  const args = process.argv.slice(2);
  let selfCheck = false;
  let strictErr = false;
  let batchSize = 1000;
  let binPath: string | null = null;

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--self-check") selfCheck = true;
    else if (a === "--strict-err") strictErr = true;
    else if (a === "--batch-size") {
      batchSize = Number(args[++i]);
      if (!Number.isInteger(batchSize) || batchSize < 1) {
        throw new Error(`Invalid --batch-size: ${args[i]}`);
      }
    } else if (!binPath) {
      binPath = a;
    } else {
      throw new Error(`Unexpected argument: ${a}`);
    }
  }

  const cases = generateCases();
  const byOp = new Map<string, number>();
  for (const c of cases) byOp.set(c.req.op, (byOp.get(c.req.op) ?? 0) + 1);

  if (selfCheck) {
    // Sanity-check critical edge invariants directly against the oracle.
    const astra = cases.find(
      (c) => c.req.op === "dec53_div" && c.req.a === "400000000000001" && c.req.b === "5" && c.req.round === "HalfEven",
    );
    const flip = cases.find((c) => c.req.op === "text" && c.req.a === "\u{10000}" && c.req.b === "\uE000");
    const minDiv = cases.find((c) => c.req.op === "int32" && c.req.fn === "div" && c.req.a === MIN_INT32 && c.req.b === -1);
    const minRem = cases.find((c) => c.req.op === "int32" && c.req.fn === "rem" && c.req.a === MIN_INT32 && c.req.b === -1);
    const nistAbc = cases.find((c) => c.req.op === "sha256" && c.req.s === "abc");
    if (!astra || astra.expected.ok !== true) throw new Error("Missing Astra 4e12.01/0.05 case");
    if (!flip || flip.expected.cmp_scalar !== 1 || flip.expected.cmp_utf16 !== -1) {
      throw new Error(`Scalar/UTF-16 flip check failed: ${JSON.stringify(flip)}`);
    }
    if (!minDiv || minDiv.expected.ok !== false || minDiv.expected.err !== "Int32Overflow") {
      throw new Error(`INT32_MIN / -1 check failed: ${JSON.stringify(minDiv)}`);
    }
    if (!minRem || minRem.expected.ok !== true || minRem.expected.val !== 0) {
      throw new Error(`INT32_MIN % -1 check failed: ${JSON.stringify(minRem)}`);
    }
    if (
      !nistAbc ||
      nistAbc.expected.hex !== "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    ) {
      throw new Error(`NIST SHA-256('abc') check failed: ${JSON.stringify(nistAbc)}`);
    }
    // Verify JSON round-trip of every request & expected response
    let mismatches = 0;
    for (const c of cases) {
      const rtReq = JSON.parse(JSON.stringify(c.req)) as DiffReq;
      const rtRes = evalOracle(rtReq);
      const err = compareResult(rtReq, c.expected, rtRes, true);
      if (err) {
        console.error(`SELF-CHECK MISMATCH [${c.tag}] ${JSON.stringify(c.req)}: ${err}`);
        mismatches++;
      }
    }
    if (mismatches > 0) process.exit(1);
    console.log(
      JSON.stringify(
        { status: "SELF_CHECK_OK", totalCases: cases.length, byOp: Object.fromEntries(byOp) },
        null,
        2,
      ),
    );
    return;
  }

  if (!binPath) {
    console.error("Usage: bun run compiler/tests/diff_numerics.ts <path-to-tautc> [--strict-err] [--batch-size N]");
    console.error("       bun run compiler/tests/diff_numerics.ts --self-check");
    process.exit(2);
  }

  let mismatches = 0;
  const maxShow = 25;
  const started = performance.now();

  for (let offset = 0; offset < cases.length; offset += batchSize) {
    const slice = cases.slice(offset, offset + batchSize);
    const input = `${slice.map((c) => JSON.stringify(c.req)).join("\n")}\n`;
    const res = spawnSync(binPath, ["__diff-numerics"], {
      input,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (res.error) {
      console.error(`Failed to spawn ${binPath}: ${res.error.message}`);
      process.exit(1);
    }
    if (res.status !== 0) {
      console.error(`tautc exited with status ${res.status} (batch offset ${offset}):\n${res.stderr}`);
      process.exit(1);
    }
    const lines = res.stdout.trimEnd().split("\n").filter((l) => l.length > 0);
    if (lines.length !== slice.length) {
      console.error(`Line count mismatch at batch offset ${offset}: sent ${slice.length}, got ${lines.length}`);
      process.exit(1);
    }
    for (let i = 0; i < slice.length; i++) {
      const tc = slice[i]!;
      let actual: DiffRes;
      try {
        actual = JSON.parse(lines[i]!) as DiffRes;
      } catch (e) {
        if (mismatches < maxShow) {
          console.error(`INVALID JSON [${tc.tag}] #${offset + i}: ${lines[i]} (${String(e)})`);
        }
        mismatches++;
        continue;
      }
      const err = compareResult(tc.req, tc.expected, actual, strictErr);
      if (err !== null) {
        if (mismatches < maxShow) {
          console.error(`MISMATCH [${tc.tag}] #${offset + i} ${JSON.stringify(tc.req)} -> ${err}`);
        }
        mismatches++;
      }
    }
  }

  const elapsedMs = performance.now() - started;
  if (mismatches > 0) {
    console.error(`FAIL: ${mismatches}/${cases.length} mismatches (${elapsedMs.toFixed(1)} ms)`);
    process.exit(1);
  }
  console.log(
    JSON.stringify(
      {
        status: "PASS",
        totalCases: cases.length,
        byOp: Object.fromEntries(byOp),
        strictErr,
        elapsedMs: Number(elapsedMs.toFixed(1)),
      },
      null,
      2,
    ),
  );
}

main();
