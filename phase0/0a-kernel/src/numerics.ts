/**
 * Taut Phase 0A — Exact Numeric Runtime & Specification Arithmetic.
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §3.2 & §4.2.
 *
 * Implements:
 * - Int (checked 53-bit safe integer, truncating / and %, Euclidean div/rem, -0 -> 0)
 * - Int32 (checked 32-bit, MIN_INT32 / -1 and -MIN_INT32 trap, MIN_INT32 % -1 === 0)
 * - WrapInt32 (exact wrapping 32-bit via | 0, Math.imul, shifts & 31)
 * - BigInt (exact unbounded integer, truncating / and %, Euclidean div/rem)
 * - Decimal53(s) (s in 1..=6, exact literal & canonical wire string parsing without float64,
 *   DoS-capped before BigInt, fast number path for mul/div with exact integer quotient &
 *   remainder, BigInt fallback, rep & nominal bounds; mulInt/mul/div return raw Decimal53(s_out)
 *   per Phase 0A clarification and narrow explicitly via Domain.from_decimal)
 * - DecimalBig(s) (s >= 1, arbitrary-precision scaled decimal with explicit ingress digit cap)
 * - FiniteFloat (rejects NaN/±Infinity, canonicalizes -0.0) & engine-neutral Float64.totalCmp
 * - MathInt / MathDecimal(s) (exact BigInt-backed contract/spec arithmetic, strict scale/domain typing)
 */

import {
  DECIMAL53_MAX_SCALE,
  DECIMAL53_MAX_SIGNIFICANT_DIGITS,
  DECIMAL53_MIN_SCALE,
  DECIMAL_BIG_MAX_DIGITS,
  MAX_INT32,
  MAX_INT32_BIG,
  MAX_SAFE_INT,
  MAX_SAFE_INT_BIG,
  MIN_INT32,
  MIN_INT32_BIG,
  MIN_SAFE_INT,
  MIN_SAFE_INT_BIG,
  TautTrap,
  safePreview,
  type RoundingMode,
} from "./errors.ts";

export {
  DECIMAL53_MAX_SCALE,
  DECIMAL53_MAX_SIGNIFICANT_DIGITS,
  DECIMAL53_MIN_SCALE,
  DECIMAL_BIG_MAX_DIGITS,
  MAX_INT32,
  MAX_INT32_BIG,
  MAX_SAFE_INT,
  MAX_SAFE_INT_BIG,
  MIN_INT32,
  MIN_INT32_BIG,
  MIN_SAFE_INT,
  MIN_SAFE_INT_BIG,
  TautTrap,
  safePreview,
  type RoundingMode,
};

// Exact powers of 10 up to 10^12 (max shift for Decimal53 is 6 + 6 - 1 = 11).
const POW10_NUM: readonly number[] = [
  1,
  10,
  100,
  1_000,
  10_000,
  100_000,
  1_000_000,
  10_000_000,
  100_000_000,
  1_000_000_000,
  10_000_000_000,
  100_000_000_000,
  1_000_000_000_000,
];

const POW10_BIG: readonly bigint[] = [
  1n,
  10n,
  100n,
  1_000n,
  10_000n,
  100_000n,
  1_000_000n,
  10_000_000n,
  100_000_000n,
  1_000_000_000n,
  10_000_000_000n,
  100_000_000_000n,
  1_000_000_000_000n,
];

function pow10Big(exp: number): bigint {
  const cached = POW10_BIG[exp];
  if (cached !== undefined) return cached;
  return 10n ** BigInt(exp);
}

/** Validates rounding mode at runtime so invalid modes trap even on exact/no-rounding paths. */
export function assertRoundingMode(mode: RoundingMode): void {
  if (mode !== "HalfEven" && mode !== "Floor" && mode !== "Ceil" && mode !== "Trunc") {
    throw new TautTrap("InvalidRoundingMode", `Invalid rounding mode: ${safePreview(mode)}`);
  }
}

/** Canonicalizes -0 to +0 without altering any other number. */
export function canonicalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

/** Enforces nominal domain bounds [min, max] on a safe integer and canonicalizes -0. */
export function checkNominalBounds(
  value: number,
  min: number,
  max: number,
  label = "Domain",
): number {
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max)) {
    throw new TautTrap(
      "DomainBoundViolation",
      `${label} invalid nominal bounds: [${safePreview(min)}, ${safePreview(max)}]`,
    );
  }
  if (!Number.isSafeInteger(value) || !(value >= min && value <= max)) {
    throw new TautTrap(
      "DomainBoundViolation",
      `${label} bound violation: ${safePreview(value)} not in [${min}, ${max}]`,
    );
  }
  return value === 0 ? 0 : value;
}

/** Enforces nominal domain bounds [min, max] on a bigint (fail-closed against non-bigints/NaN). */
export function checkNominalBoundsBig(
  value: bigint,
  min: bigint,
  max: bigint,
  label = "Domain",
): bigint {
  if (typeof value !== "bigint" || typeof min !== "bigint" || typeof max !== "bigint") {
    throw new TautTrap(
      "DomainBoundViolation",
      `${label} expected bigint value/bounds, got ${safePreview(value)} in [${safePreview(min)}, ${safePreview(max)}]`,
    );
  }
  if (!(value >= min && value <= max)) {
    throw new TautTrap(
      "DomainBoundViolation",
      `${label} bound violation: ${safePreview(value)} not in [${safePreview(min)}, ${safePreview(max)}]`,
    );
  }
  return value;
}

// =============================================================================
// 1. Int (Checked 53-bit signed safe integer: [-(2^53 - 1), 2^53 - 1])
// =============================================================================

/** Checks 53-bit safe integer bounds and canonicalizes -0 to +0. */
export function checkInt53(n: number): number {
  if (typeof n !== "number" || !Number.isSafeInteger(n)) {
    throw new TautTrap("IntOverflow", `Int53 overflow: ${safePreview(n)}`);
  }
  return n === 0 ? 0 : n;
}

export function intAdd(a: number, b: number): number {
  const lhs = checkInt53(a);
  const rhs = checkInt53(b);
  return checkInt53(lhs + rhs);
}

export function intSub(a: number, b: number): number {
  const lhs = checkInt53(a);
  const rhs = checkInt53(b);
  return checkInt53(lhs - rhs);
}

export function intMul(a: number, b: number): number {
  const lhs = checkInt53(a);
  const rhs = checkInt53(b);
  return checkInt53(lhs * rhs);
}

export function intNeg(a: number): number {
  const v = checkInt53(a);
  return checkInt53(-v);
}

export function intAbs(a: number): number {
  const v = checkInt53(a);
  return v < 0 ? -v : v;
}

/** Truncating Int53 division toward zero using exact integer quotient (never float quotient). */
export function intDiv(a: number, b: number): number {
  const lhs = checkInt53(a);
  const rhs = checkInt53(b);
  if (rhs === 0) {
    throw new TautTrap("DivByZero", "Int division by zero");
  }
  const r = lhs % rhs;
  const q = (lhs - r) / rhs;
  return q === 0 ? 0 : q;
}

/** Truncating Int53 remainder (same sign as dividend), canonicalizing -0 to +0. */
export function intRem(a: number, b: number): number {
  const lhs = checkInt53(a);
  const rhs = checkInt53(b);
  if (rhs === 0) {
    throw new TautTrap("DivByZero", "Int remainder by zero");
  }
  const r = lhs % rhs;
  return r === 0 ? 0 : r;
}

/** Euclidean Int53 division: a = b * q + r with 0 <= r < |b|. */
export function intDivEuclid(a: number, b: number): number {
  const lhs = checkInt53(a);
  const rhs = checkInt53(b);
  if (rhs === 0) {
    throw new TautTrap("DivByZero", "Int Euclidean division by zero");
  }
  const r = lhs % rhs;
  let q = (lhs - r) / rhs;
  if (r < 0) {
    q = rhs > 0 ? q - 1 : q + 1;
  }
  return checkInt53(q);
}

/** Euclidean Int53 remainder: 0 <= r < |b|, canonicalizing -0 to +0. */
export function intRemEuclid(a: number, b: number): number {
  const lhs = checkInt53(a);
  const rhs = checkInt53(b);
  if (rhs === 0) {
    throw new TautTrap("DivByZero", "Int Euclidean remainder by zero");
  }
  let r = lhs % rhs;
  if (r < 0) {
    r += rhs > 0 ? rhs : -rhs;
  }
  return r === 0 ? 0 : r;
}

/** Narrow a checked Int53 value to nominal bounds [min, max]. */
export function intNarrow(n: number, min: number, max: number, label = "Int"): number {
  return checkNominalBounds(checkInt53(n), min, max, label);
}

/** Checked `Domain.from_int` narrowing helper (L0/L1 runtime trap; L2/L3 range VC). */
export function domainFromInt53(
  n: number,
  nominalMin: number,
  nominalMax: number,
  domainName = "IntDomain",
): number {
  return checkNominalBounds(checkInt53(n), nominalMin, nominalMax, domainName);
}

export const Int = {
  MIN: MIN_SAFE_INT,
  MAX: MAX_SAFE_INT,
  check: checkInt53,
  narrow: intNarrow,
  fromInt: domainFromInt53,
  add: intAdd,
  sub: intSub,
  mul: intMul,
  neg: intNeg,
  abs: intAbs,
  div: intDiv,
  rem: intRem,
  divEuclid: intDivEuclid,
  remEuclid: intRemEuclid,
} as const;

// =============================================================================
// 2. Int32 (Checked 32-bit signed integer: [-2^31, 2^31 - 1])
// =============================================================================

/** Checks 32-bit signed integer bounds and canonicalizes -0 to +0. */
export function checkInt32(n: number): number {
  if (typeof n !== "number" || !Number.isInteger(n) || !(n >= MIN_INT32 && n <= MAX_INT32)) {
    throw new TautTrap("Int32Overflow", `Int32 overflow: ${safePreview(n)}`);
  }
  return n === 0 ? 0 : n;
}

export function int32Add(a: number, b: number): number {
  return checkInt32(checkInt32(a) + checkInt32(b));
}

export function int32Sub(a: number, b: number): number {
  return checkInt32(checkInt32(a) - checkInt32(b));
}

export function int32Mul(a: number, b: number): number {
  return checkInt32(checkInt32(a) * checkInt32(b));
}

export function int32Neg(a: number): number {
  const v = checkInt32(a);
  if (v === MIN_INT32) {
    throw new TautTrap("Int32Overflow", "-Int32.MIN overflow");
  }
  return v === 0 ? 0 : -v;
}

export function int32Abs(a: number): number {
  const v = checkInt32(a);
  if (v === MIN_INT32) {
    throw new TautTrap("Int32Overflow", "abs(Int32.MIN) overflow");
  }
  return v < 0 ? -v : v;
}

/** Truncating Int32 division: MIN_INT32 / -1 traps, div-by-zero traps, -0 -> +0. */
export function int32Div(a: number, b: number): number {
  const lhs = checkInt32(a);
  const rhs = checkInt32(b);
  if (rhs === 0) {
    throw new TautTrap("DivByZero", "Int32 division by zero");
  }
  if (lhs === MIN_INT32 && rhs === -1) {
    throw new TautTrap("Int32Overflow", "Int32.MIN / -1 overflow");
  }
  const r = lhs % rhs;
  const q = (lhs - r) / rhs;
  return checkInt32(q);
}

/** Truncating Int32 remainder: MIN_INT32 % -1 === 0 (JS & WASM neutral), -0 -> +0. */
export function int32Rem(a: number, b: number): number {
  const lhs = checkInt32(a);
  const rhs = checkInt32(b);
  if (rhs === 0) {
    throw new TautTrap("DivByZero", "Int32 remainder by zero");
  }
  if (lhs === MIN_INT32 && rhs === -1) return 0;
  const r = lhs % rhs;
  return r === 0 ? 0 : r;
}

/** Euclidean Int32 division: MIN_INT32 / -1 traps, 0 <= r < |b|. */
export function int32DivEuclid(a: number, b: number): number {
  const lhs = checkInt32(a);
  const rhs = checkInt32(b);
  if (rhs === 0) {
    throw new TautTrap("DivByZero", "Int32 Euclidean division by zero");
  }
  if (lhs === MIN_INT32 && rhs === -1) {
    throw new TautTrap("Int32Overflow", "Int32.MIN divEuclid -1 overflow");
  }
  const r = lhs % rhs;
  let q = (lhs - r) / rhs;
  if (r < 0) {
    q = rhs > 0 ? q - 1 : q + 1;
  }
  return checkInt32(q);
}

/** Euclidean Int32 remainder: 0 <= r < |b|, MIN_INT32 remEuclid -1 === 0. */
export function int32RemEuclid(a: number, b: number): number {
  const lhs = checkInt32(a);
  const rhs = checkInt32(b);
  if (rhs === 0) {
    throw new TautTrap("DivByZero", "Int32 Euclidean remainder by zero");
  }
  if (lhs === MIN_INT32 && rhs === -1) return 0;
  let r = lhs % rhs;
  if (r < 0) {
    r += rhs > 0 ? rhs : -rhs;
  }
  return r === 0 ? 0 : r;
}

export const Int32 = {
  MIN: MIN_INT32,
  MAX: MAX_INT32,
  check: checkInt32,
  add: int32Add,
  sub: int32Sub,
  mul: int32Mul,
  neg: int32Neg,
  abs: int32Abs,
  div: int32Div,
  rem: int32Rem,
  divEuclid: int32DivEuclid,
  remEuclid: int32RemEuclid,
} as const;

// =============================================================================
// 3. WrapInt32 (Exact wrapping 32-bit signed integer: | 0, Math.imul, & 31)
// =============================================================================

export function wrapInt32(n: number): number {
  return n | 0;
}

export function wrapInt32Add(a: number, b: number): number {
  return ((a | 0) + (b | 0)) | 0;
}

export function wrapInt32Sub(a: number, b: number): number {
  return ((a | 0) - (b | 0)) | 0;
}

export function wrapInt32Mul(a: number, b: number): number {
  return Math.imul(a | 0, b | 0);
}

export function wrapInt32Neg(a: number): number {
  return -(a | 0) | 0;
}

export function wrapInt32Div(a: number, b: number): number {
  const lhs = a | 0;
  const rhs = b | 0;
  if (rhs === 0) {
    throw new TautTrap("DivByZero", "WrapInt32 division by zero");
  }
  if (lhs === MIN_INT32 && rhs === -1) return MIN_INT32;
  const r = lhs % rhs;
  return ((lhs - r) / rhs) | 0;
}

export function wrapInt32Rem(a: number, b: number): number {
  const lhs = a | 0;
  const rhs = b | 0;
  if (rhs === 0) {
    throw new TautTrap("DivByZero", "WrapInt32 remainder by zero");
  }
  if (lhs === MIN_INT32 && rhs === -1) return 0;
  const r = lhs % rhs;
  return r === 0 ? 0 : r;
}

export function wrapInt32BitAnd(a: number, b: number): number {
  return (a | 0) & (b | 0);
}

export function wrapInt32BitOr(a: number, b: number): number {
  return (a | 0) | (b | 0);
}

export function wrapInt32BitXor(a: number, b: number): number {
  return (a | 0) ^ (b | 0);
}

export function wrapInt32BitNot(a: number): number {
  return ~(a | 0);
}

export function wrapInt32Shl(a: number, shift: number): number {
  return (a | 0) << (shift & 31);
}

export function wrapInt32ShrArith(a: number, shift: number): number {
  return (a | 0) >> (shift & 31);
}

/** Logical right shift keeping result in signed 32-bit WrapInt32 representation. */
export function wrapInt32ShrLogic(a: number, shift: number): number {
  return ((a | 0) >>> (shift & 31)) | 0;
}

export function wrapInt32Rotl(a: number, shift: number): number {
  const v = a | 0;
  const s = shift & 31;
  return ((v << s) | (v >>> (32 - s))) | 0;
}

export function wrapInt32Rotr(a: number, shift: number): number {
  const v = a | 0;
  const s = shift & 31;
  return ((v >>> s) | (v << (32 - s))) | 0;
}

export const WrapInt32 = {
  MIN: MIN_INT32,
  MAX: MAX_INT32,
  of: wrapInt32,
  add: wrapInt32Add,
  sub: wrapInt32Sub,
  mul: wrapInt32Mul,
  neg: wrapInt32Neg,
  div: wrapInt32Div,
  rem: wrapInt32Rem,
  bitAnd: wrapInt32BitAnd,
  bitOr: wrapInt32BitOr,
  bitXor: wrapInt32BitXor,
  bitNot: wrapInt32BitNot,
  shl: wrapInt32Shl,
  shrArith: wrapInt32ShrArith,
  shrLogic: wrapInt32ShrLogic,
  rotl: wrapInt32Rotl,
  rotr: wrapInt32Rotr,
} as const;

// =============================================================================
// 4. BigInt (Unbounded exact integer, truncating / and %, Euclidean div/rem)
// =============================================================================

export function bigIntAdd(a: bigint, b: bigint): bigint {
  return a + b;
}

export function bigIntSub(a: bigint, b: bigint): bigint {
  return a - b;
}

export function bigIntMul(a: bigint, b: bigint): bigint {
  return a * b;
}

export function bigIntNeg(a: bigint): bigint {
  return -a;
}

export function bigIntAbs(a: bigint): bigint {
  return a < 0n ? -a : a;
}

export function bigIntDiv(a: bigint, b: bigint): bigint {
  if (b === 0n) {
    throw new TautTrap("DivByZero", "BigInt division by zero");
  }
  return a / b;
}

export function bigIntRem(a: bigint, b: bigint): bigint {
  if (b === 0n) {
    throw new TautTrap("DivByZero", "BigInt remainder by zero");
  }
  return a % b;
}

export function bigIntDivEuclid(a: bigint, b: bigint): bigint {
  if (b === 0n) {
    throw new TautTrap("DivByZero", "BigInt Euclidean division by zero");
  }
  let q = a / b;
  const r = a % b;
  if (r < 0n) {
    q = b > 0n ? q - 1n : q + 1n;
  }
  return q;
}

export function bigIntRemEuclid(a: bigint, b: bigint): bigint {
  if (b === 0n) {
    throw new TautTrap("DivByZero", "BigInt Euclidean remainder by zero");
  }
  let r = a % b;
  if (r < 0n) {
    r += b > 0n ? b : -b;
  }
  return r;
}

export function bigIntToInt53(a: bigint): number {
  if (typeof a !== "bigint" || !(a >= MIN_SAFE_INT_BIG && a <= MAX_SAFE_INT_BIG)) {
    throw new TautTrap("IntOverflow", `BigInt to Int53 overflow: ${safePreview(a)}`);
  }
  return Number(a);
}

export function bigIntToInt32(a: bigint): number {
  if (typeof a !== "bigint" || !(a >= MIN_INT32_BIG && a <= MAX_INT32_BIG)) {
    throw new TautTrap("Int32Overflow", `BigInt to Int32 overflow: ${safePreview(a)}`);
  }
  return Number(a);
}

export const TautBigInt = {
  add: bigIntAdd,
  sub: bigIntSub,
  mul: bigIntMul,
  neg: bigIntNeg,
  abs: bigIntAbs,
  div: bigIntDiv,
  rem: bigIntRem,
  divEuclid: bigIntDivEuclid,
  remEuclid: bigIntRemEuclid,
  toInt53: bigIntToInt53,
  toInt32: bigIntToInt32,
} as const;

// =============================================================================
// Shared Exact Rounding Engines (Safe-Integer Fast Path & BigInt Reference)
// =============================================================================

/**
 * Exact BigInt division with explicit rounding mode (num / den, den !== 0n).
 * Authoritative mathematical oracle for Decimal53 fallback, DecimalBig, and MathDecimal.
 */
export function roundBigDiv(num: bigint, den: bigint, mode: RoundingMode): bigint {
  assertRoundingMode(mode);
  if (den === 0n) {
    throw new TautTrap("DivByZero", "Decimal division by zero");
  }
  let n = num;
  let d = den;
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const q = n / d; // truncates toward zero
  const r = n % d; // same sign as n, |r| < d
  if (r === 0n) return q;

  switch (mode) {
    case "Trunc":
      return q;
    case "Floor":
      return r < 0n ? q - 1n : q;
    case "Ceil":
      return r > 0n ? q + 1n : q;
    case "HalfEven": {
      const absR = r < 0n ? -r : r;
      const other = d - absR;
      if (absR < other) return q;
      if (absR > other) return r > 0n ? q + 1n : q - 1n;
      // Exact half tie: round to even
      return q % 2n === 0n ? q : r > 0n ? q + 1n : q - 1n;
    }
    default:
      throw new TautTrap("InvalidRoundingMode", `Invalid rounding mode: ${safePreview(mode)}`);
  }
}

/**
 * Exact safe-integer division with explicit rounding mode.
 * Precondition: num and den are exact safe integers (|num|, |den| <= 2^53 - 1), den !== 0.
 *
 * Uses ONLY exact integer remainder and exact integer quotient:
 *   r = n % d, q = (n - r) / d   (NEVER float quotient n / d!)
 * and compares |r| against (d - |r|) so 2*|r| can NEVER overflow 53-bit precision.
 */
export function roundSafeIntDiv(num: number, den: number, mode: RoundingMode): number {
  assertRoundingMode(mode);
  if (den === 0) {
    throw new TautTrap("DivByZero", "Decimal division by zero");
  }
  let n = num;
  let d = den;
  if (d < 0) {
    n = -n;
    d = -d;
  }
  const r = n % d;
  const q = (n - r) / d;
  if (r === 0) return q === 0 ? 0 : q;

  switch (mode) {
    case "Trunc":
      return q === 0 ? 0 : q;
    case "Floor": {
      const res = r < 0 ? q - 1 : q;
      return res === 0 ? 0 : res;
    }
    case "Ceil": {
      const res = r > 0 ? q + 1 : q;
      return res === 0 ? 0 : res;
    }
    case "HalfEven": {
      const absR = r < 0 ? -r : r;
      const other = d - absR; // 0 < other < d <= 2^53 - 1, exact!
      if (absR < other) return q === 0 ? 0 : q;
      if (absR > other) {
        const res = r > 0 ? q + 1 : q - 1;
        return res === 0 ? 0 : res;
      }
      // Exact half tie: round to even
      const res = q % 2 === 0 ? q : r > 0 ? q + 1 : q - 1;
      return res === 0 ? 0 : res;
    }
    default:
      throw new TautTrap("InvalidRoundingMode", `Invalid rounding mode: ${safePreview(mode)}`);
  }
}

// =============================================================================
// Shared Exact Decimal Parsing & Formatting Helpers (ZERO Float64, DoS-Capped)
// =============================================================================
//
// Leading-zero policy:
// - Source literals (`parseDecimal53Literal`, `parseDecimalBigLiteral`): allow underscore
//   separators between digits and optional leading zeros (stripped before significant-digit
//   checks), require trailing `d` and explicit decimal point.
// - Canonical boundary wire strings (`parseDecimal53String`, `parseDecimalBigString`):
//   strictly canonical (no underscores, no `d`, no redundant leading zeros — integer part
//   must be `"0"` or `[1-9][0-9]*`, matching `formatDecimal53` / `formatDecimalBig`).
// - Both enforce O(1) pre-regex input-length caps and significant/total digit caps BEFORE
//   calling `BigInt()`, preventing multi-second BigInt-conversion DoS on hostile inputs.

const LITERAL_DECIMAL_RE = /^(-?)([0-9](?:_?[0-9])*)\.([0-9](?:_?[0-9])*)d$/;
const CANONICAL_WIRE_DECIMAL_RE = /^(-?)(0|[1-9][0-9]*)\.([0-9]+)$/;
const QUICK_DECIMAL_START_RE = /^-?[0-9]/;

function stripLeadingZeros(digits: string): string {
  let i = 0;
  const len = digits.length;
  while (i < len && digits.charCodeAt(i) === 48 /* '0' */) {
    i += 1;
  }
  return i === len ? "0" : digits.slice(i);
}

interface ParseDecimalOptions {
  requireSuffixD: boolean;
  minScale: number;
  maxScale: number | undefined;
  expectedScale: number | undefined;
  maxTotalDigits: number;
  maxSignificantDigits: number | undefined;
  overflowTrapKind: "DecimalOverflow" | "DecimalDigitLimitExceeded";
}

function parseDecimalToBigInt(
  raw: string,
  opts: ParseDecimalOptions,
): { coeff: bigint; scale: number } {
  if (typeof raw !== "string") {
    throw new TautTrap(
      "InvalidDecimalLiteral",
      `Decimal literal must be a string, got ${safePreview(raw)}`,
    );
  }
  if (
    typeof opts.maxTotalDigits !== "number" ||
    !Number.isSafeInteger(opts.maxTotalDigits) ||
    opts.maxTotalDigits < 1
  ) {
    throw new TautTrap(
      "InvalidDecimalLiteral",
      `Invalid maxTotalDigits cap: ${safePreview(opts.maxTotalDigits)}`,
    );
  }

  // O(1) pre-regex DoS guard: reject huge strings before running regex or BigInt().
  const maxRawLen = opts.requireSuffixD
    ? opts.maxTotalDigits * 2 + 4
    : opts.maxTotalDigits + 3;
  if (raw.length > maxRawLen) {
    if (!QUICK_DECIMAL_START_RE.test(raw.slice(0, 2))) {
      throw new TautTrap(
        "InvalidDecimalLiteral",
        `Invalid decimal syntax: ${safePreview(raw)}`,
      );
    }
    throw new TautTrap(
      opts.overflowTrapKind,
      `Decimal input length ${raw.length} exceeds limit (${maxRawLen}): ${safePreview(raw)}`,
    );
  }

  const re = opts.requireSuffixD ? LITERAL_DECIMAL_RE : CANONICAL_WIRE_DECIMAL_RE;
  const m = re.exec(raw);
  if (m === null) {
    throw new TautTrap("InvalidDecimalLiteral", `Invalid decimal syntax: ${safePreview(raw)}`);
  }
  const sign = m[1]!;
  const intDigits = opts.requireSuffixD ? m[2]!.replaceAll("_", "") : m[2]!;
  const fracDigits = opts.requireSuffixD ? m[3]!.replaceAll("_", "") : m[3]!;
  const scale = fracDigits.length;

  if (scale < opts.minScale || (opts.maxScale !== undefined && scale > opts.maxScale)) {
    throw new TautTrap(
      "InvalidDecimalScale",
      `Decimal scale ${scale} out of allowed range [${opts.minScale}, ${opts.maxScale ?? "∞"}]`,
    );
  }
  if (opts.expectedScale !== undefined && scale !== opts.expectedScale) {
    throw new TautTrap(
      "ScaleMismatch",
      `Expected decimal scale ${opts.expectedScale}, got ${scale} in ${safePreview(raw)}`,
    );
  }

  const totalDigits = intDigits.length + fracDigits.length;
  if (totalDigits > opts.maxTotalDigits) {
    throw new TautTrap(
      opts.overflowTrapKind,
      `Decimal digit count ${totalDigits} exceeds limit ${opts.maxTotalDigits}: ${safePreview(raw)}`,
    );
  }

  // Strip leading zeros and enforce significant-digit ceiling BEFORE calling BigInt().
  const sigDigits = stripLeadingZeros(intDigits + fracDigits);
  if (
    opts.maxSignificantDigits !== undefined &&
    sigDigits !== "0" &&
    sigDigits.length > opts.maxSignificantDigits
  ) {
    throw new TautTrap(
      opts.overflowTrapKind,
      `Decimal significant digit count ${sigDigits.length} exceeds limit ${opts.maxSignificantDigits}: ${safePreview(raw)}`,
    );
  }

  const magnitude = BigInt(sigDigits);
  const coeff = sign === "-" && magnitude !== 0n ? -magnitude : magnitude;
  return { coeff, scale };
}

function formatScaledBigInt(coeff: bigint, scale: number, withSuffixD: boolean): string {
  const neg = coeff < 0n;
  const absStr = (neg ? -coeff : coeff).toString();
  const padded = absStr.padStart(scale + 1, "0");
  const split = padded.length - scale;
  const intPart = padded.slice(0, split);
  const fracPart = padded.slice(split);
  return `${neg ? "-" : ""}${intPart}.${fracPart}${withSuffixD ? "d" : ""}`;
}

// =============================================================================
// 5. Decimal53(s) (s in 1..=6, scaled integer coeff in [-(2^53-1), 2^53-1])
// =============================================================================

export function assertDecimal53Scale(scale: number): void {
  if (
    typeof scale !== "number" ||
    !Number.isInteger(scale) ||
    !(scale >= DECIMAL53_MIN_SCALE && scale <= DECIMAL53_MAX_SCALE)
  ) {
    throw new TautTrap(
      "InvalidDecimalScale",
      `Decimal53 scale must be an integer in 1..=6, got ${safePreview(scale)}`,
    );
  }
}

export function checkDecimal53Coeff(coeff: number): number {
  if (typeof coeff !== "number" || !Number.isSafeInteger(coeff)) {
    throw new TautTrap("DecimalOverflow", `Decimal53 representation overflow: ${safePreview(coeff)}`);
  }
  return coeff === 0 ? 0 : coeff;
}

function finalizeDecimal53Big(
  bigCoeff: bigint,
  nominalMin: number,
  nominalMax: number,
): number {
  if (!(bigCoeff >= MIN_SAFE_INT_BIG && bigCoeff <= MAX_SAFE_INT_BIG)) {
    throw new TautTrap(
      "DecimalOverflow",
      `Decimal53 representation overflow: ${safePreview(bigCoeff)}`,
    );
  }
  const num = Number(bigCoeff);
  const canon = num === 0 ? 0 : num;
  if (
    !Number.isSafeInteger(nominalMin) ||
    !Number.isSafeInteger(nominalMax) ||
    !(canon >= nominalMin && canon <= nominalMax)
  ) {
    throw new TautTrap(
      "DomainBoundViolation",
      `Decimal53 nominal bound violation: ${canon} not in [${safePreview(nominalMin)}, ${safePreview(nominalMax)}]`,
    );
  }
  return canon;
}

function finalizeDecimal53Num(
  coeff: number,
  nominalMin: number,
  nominalMax: number,
): number {
  const canon = checkDecimal53Coeff(coeff);
  if (
    !Number.isSafeInteger(nominalMin) ||
    !Number.isSafeInteger(nominalMax) ||
    !(canon >= nominalMin && canon <= nominalMax)
  ) {
    throw new TautTrap(
      "DomainBoundViolation",
      `Decimal53 nominal bound violation: ${canon} not in [${safePreview(nominalMin)}, ${safePreview(nominalMax)}]`,
    );
  }
  return canon;
}

/**
 * Parses a Taut decimal literal (e.g. `"100_000_000_000.00d"`, `"-0.00d"`)
 * into exact `{ coeff, scale }` WITHOUT float64 intermediate parsing.
 * Strips leading zeros in source literals and rejects >16 significant digits before `BigInt()`.
 */
export function parseDecimal53Literal(
  literal: string,
  expectedScale?: number | undefined,
  nominalMin = MIN_SAFE_INT,
  nominalMax = MAX_SAFE_INT,
): { coeff: number; scale: number } {
  if (expectedScale !== undefined) {
    assertDecimal53Scale(expectedScale);
  }
  const { coeff: bigCoeff, scale } = parseDecimalToBigInt(literal, {
    requireSuffixD: true,
    minScale: DECIMAL53_MIN_SCALE,
    maxScale: DECIMAL53_MAX_SCALE,
    expectedScale,
    maxTotalDigits: 128,
    maxSignificantDigits: DECIMAL53_MAX_SIGNIFICANT_DIGITS,
    overflowTrapKind: "DecimalOverflow",
  });
  const coeff = finalizeDecimal53Big(bigCoeff, nominalMin, nominalMax);
  return { coeff, scale };
}

/**
 * Parses a canonical boundary decimal string (e.g. `"19.99"`, `"-0.00"`) at exact scale `s`
 * WITHOUT float64 intermediate parsing.
 * Strictly canonical: forbids underscores, trailing `'d'`, and redundant leading zeros (`"00.50"`, `"01.00"`).
 */
export function parseDecimal53String(
  raw: string,
  expectedScale: number,
  nominalMin = MIN_SAFE_INT,
  nominalMax = MAX_SAFE_INT,
): number {
  assertDecimal53Scale(expectedScale);
  const { coeff: bigCoeff } = parseDecimalToBigInt(raw, {
    requireSuffixD: false,
    minScale: DECIMAL53_MIN_SCALE,
    maxScale: DECIMAL53_MAX_SCALE,
    expectedScale,
    maxTotalDigits: 128,
    maxSignificantDigits: DECIMAL53_MAX_SIGNIFICANT_DIGITS,
    overflowTrapKind: "DecimalOverflow",
  });
  return finalizeDecimal53Big(bigCoeff, nominalMin, nominalMax);
}

/** Formats a Decimal53 coefficient into its canonical string representation (e.g. `"19.99"`). */
export function formatDecimal53(coeff: number, scale: number, withSuffixD = false): string {
  const c = checkDecimal53Coeff(coeff);
  assertDecimal53Scale(scale);
  return formatScaledBigInt(BigInt(c), scale, withSuffixD);
}

export function decimal53Narrow(
  coeff: number,
  nominalMin: number,
  nominalMax: number,
  label = "Decimal53",
): number {
  return checkNominalBounds(checkDecimal53Coeff(coeff), nominalMin, nominalMax, label);
}

/**
 * Checked `Domain.from_decimal` narrowing helper (SPEC §3.2 & Phase 0A clarification):
 * validates scale equality, 53-bit representation, and nominal `[min, max]` bounds.
 */
export function domainFromDecimal53(
  coeff: number,
  actualScale: number,
  domainScale: number,
  nominalMin: number,
  nominalMax: number,
  domainName = "DecimalDomain",
): number {
  assertDecimal53Scale(actualScale);
  assertDecimal53Scale(domainScale);
  if (actualScale !== domainScale) {
    throw new TautTrap(
      "ScaleMismatch",
      `${domainName}.from_decimal scale mismatch: expected ${domainScale}, got ${actualScale}`,
    );
  }
  return checkNominalBounds(checkDecimal53Coeff(coeff), nominalMin, nominalMax, domainName);
}

/** Checked Decimal53 addition at identical scale (traps ScaleMismatch / DecimalOverflow). */
export function decimal53Add(
  aCoeff: number,
  bCoeff: number,
  sA?: number | undefined,
  sB?: number | undefined,
): number {
  if (sA !== undefined || sB !== undefined) {
    if (sA === undefined || sB === undefined) {
      throw new TautTrap("ScaleMismatch", "Both scales must be provided when checking Decimal53 scales");
    }
    assertDecimal53Scale(sA);
    assertDecimal53Scale(sB);
    if (sA !== sB) {
      throw new TautTrap("ScaleMismatch", `Decimal53 add scale mismatch: ${sA} vs ${sB}`);
    }
  }
  const lhs = checkDecimal53Coeff(aCoeff);
  const rhs = checkDecimal53Coeff(bCoeff);
  return checkDecimal53Coeff(lhs + rhs);
}

/** Checked Decimal53 subtraction at identical scale (traps ScaleMismatch / DecimalOverflow). */
export function decimal53Sub(
  aCoeff: number,
  bCoeff: number,
  sA?: number | undefined,
  sB?: number | undefined,
): number {
  if (sA !== undefined || sB !== undefined) {
    if (sA === undefined || sB === undefined) {
      throw new TautTrap("ScaleMismatch", "Both scales must be provided when checking Decimal53 scales");
    }
    assertDecimal53Scale(sA);
    assertDecimal53Scale(sB);
    if (sA !== sB) {
      throw new TautTrap("ScaleMismatch", `Decimal53 sub scale mismatch: ${sA} vs ${sB}`);
    }
  }
  const lhs = checkDecimal53Coeff(aCoeff);
  const rhs = checkDecimal53Coeff(bCoeff);
  return checkDecimal53Coeff(lhs - rhs);
}

export function decimal53Neg(aCoeff: number): number {
  const v = checkDecimal53Coeff(aCoeff);
  return checkDecimal53Coeff(-v);
}

export function decimal53Abs(aCoeff: number): number {
  const v = checkDecimal53Coeff(aCoeff);
  return v < 0 ? -v : v;
}

/**
 * Exact Decimal53 multiplication by an Int53 scalar.
 * Per Phase 0A clarification, accepts base or domain operands and returns a 53-bit checked
 * raw `Decimal53(s)` coefficient by default (or narrows if explicit `nominalMin`/`nominalMax` passed).
 */
export function decimal53MulInt(
  aCoeff: number,
  n: number,
  nominalMin = MIN_SAFE_INT,
  nominalMax = MAX_SAFE_INT,
): number {
  const lhs = checkDecimal53Coeff(aCoeff);
  const scalar = checkInt53(n);
  return finalizeDecimal53Num(lhs * scalar, nominalMin, nominalMax);
}

/**
 * Exact Decimal53 multiplication: `(a at sA) * (b at sB) -> sOut` with explicit rounding mode.
 * Fast number path when `|a * b| <= 2^53 - 1` using exact integer quotient & remainder;
 * exact BigInt intermediate otherwise. Checks post-rounding 53-bit rep & optional nominal bounds.
 */
export function decimal53Mul(
  aCoeff: number,
  sA: number,
  bCoeff: number,
  sB: number,
  sOut: number,
  mode: RoundingMode,
  nominalMin = MIN_SAFE_INT,
  nominalMax = MAX_SAFE_INT,
): number {
  const lhs = checkDecimal53Coeff(aCoeff);
  const rhs = checkDecimal53Coeff(bCoeff);
  assertDecimal53Scale(sA);
  assertDecimal53Scale(sB);
  assertDecimal53Scale(sOut);
  assertRoundingMode(mode);

  const shift = sA + sB - sOut; // in [-4, 11]

  if (shift === 0) {
    return finalizeDecimal53Num(lhs * rhs, nominalMin, nominalMax);
  }

  if (shift > 0) {
    // Fast number path when |a * b| <= 2^53 - 1
    const prod = lhs * rhs;
    if (Number.isSafeInteger(prod)) {
      const den = POW10_NUM[shift]!;
      const rounded = roundSafeIntDiv(prod, den, mode);
      return finalizeDecimal53Num(rounded, nominalMin, nominalMax);
    }
    const bigRes = roundBigDiv(BigInt(lhs) * BigInt(rhs), pow10Big(shift), mode);
    return finalizeDecimal53Big(bigRes, nominalMin, nominalMax);
  }

  // shift < 0: exact upscaling by 10^(-shift) (no rounding required)
  const scaleFactor = POW10_NUM[-shift]!;
  const prod = lhs * rhs;
  if (Number.isSafeInteger(prod)) {
    const scaled = prod * scaleFactor;
    if (Number.isSafeInteger(scaled)) {
      return finalizeDecimal53Num(scaled, nominalMin, nominalMax);
    }
  }
  const bigScaled = BigInt(lhs) * BigInt(rhs) * pow10Big(-shift);
  return finalizeDecimal53Big(bigScaled, nominalMin, nominalMax);
}

/**
 * Exact Decimal53 division: `(a at sA) / (b at sB) -> sOut` with explicit rounding mode.
 * Fast number path ONLY when `|a * 10^k| <= 2^53 - 1` (or `|b * 10^(-k)| <= 2^53 - 1` for `k < 0`)
 * using exact integer quotient & remainder (NEVER float quotient!), else BigInt.
 * Checks post-rounding 53-bit rep & optional nominal bounds.
 */
export function decimal53Div(
  aCoeff: number,
  sA: number,
  bCoeff: number,
  sB: number,
  sOut: number,
  mode: RoundingMode,
  nominalMin = MIN_SAFE_INT,
  nominalMax = MAX_SAFE_INT,
): number {
  const lhs = checkDecimal53Coeff(aCoeff);
  const rhs = checkDecimal53Coeff(bCoeff);
  assertDecimal53Scale(sA);
  assertDecimal53Scale(sB);
  assertDecimal53Scale(sOut);
  assertRoundingMode(mode);

  if (rhs === 0) {
    throw new TautTrap("DivByZero", "Decimal53 division by zero");
  }

  const shift = sOut + sB - sA; // in [-4, 11]

  if (shift >= 0) {
    const factor = POW10_NUM[shift]!;
    const scaledNum = lhs * factor;
    if (Number.isSafeInteger(scaledNum)) {
      const rounded = roundSafeIntDiv(scaledNum, rhs, mode);
      return finalizeDecimal53Num(rounded, nominalMin, nominalMax);
    }
    const bigRes = roundBigDiv(BigInt(lhs) * pow10Big(shift), BigInt(rhs), mode);
    return finalizeDecimal53Big(bigRes, nominalMin, nominalMax);
  }

  // shift < 0: divide a by (b * 10^(-shift))
  const factor = POW10_NUM[-shift]!;
  const scaledDen = rhs * factor;
  if (Number.isSafeInteger(scaledDen)) {
    const rounded = roundSafeIntDiv(lhs, scaledDen, mode);
    return finalizeDecimal53Num(rounded, nominalMin, nominalMax);
  }
  const bigRes = roundBigDiv(BigInt(lhs), BigInt(rhs) * pow10Big(-shift), mode);
  return finalizeDecimal53Big(bigRes, nominalMin, nominalMax);
}

/** Rescales a Decimal53 value from `sFrom` to `sTo` with explicit rounding mode. */
export function decimal53Rescale(
  aCoeff: number,
  sFrom: number,
  sTo: number,
  mode: RoundingMode,
  nominalMin = MIN_SAFE_INT,
  nominalMax = MAX_SAFE_INT,
): number {
  const lhs = checkDecimal53Coeff(aCoeff);
  assertDecimal53Scale(sFrom);
  assertDecimal53Scale(sTo);
  assertRoundingMode(mode);
  if (sFrom === sTo) {
    return finalizeDecimal53Num(lhs, nominalMin, nominalMax);
  }
  if (sTo > sFrom) {
    const factor = POW10_NUM[sTo - sFrom]!;
    return finalizeDecimal53Num(lhs * factor, nominalMin, nominalMax);
  }
  const factor = POW10_NUM[sFrom - sTo]!;
  const rounded = roundSafeIntDiv(lhs, factor, mode);
  return finalizeDecimal53Num(rounded, nominalMin, nominalMax);
}

/** Pure BigInt reference helper for Decimal53 multiplication. */
export function decimal53MulBigRef(
  aCoeff: number,
  sA: number,
  bCoeff: number,
  sB: number,
  sOut: number,
  mode: RoundingMode,
  nominalMin = MIN_SAFE_INT,
  nominalMax = MAX_SAFE_INT,
): number {
  const lhs = checkDecimal53Coeff(aCoeff);
  const rhs = checkDecimal53Coeff(bCoeff);
  assertDecimal53Scale(sA);
  assertDecimal53Scale(sB);
  assertDecimal53Scale(sOut);
  assertRoundingMode(mode);
  const bigRes = decimalBigMul(BigInt(lhs), sA, BigInt(rhs), sB, sOut, mode);
  return finalizeDecimal53Big(bigRes, nominalMin, nominalMax);
}

/** Pure BigInt reference helper for Decimal53 division. */
export function decimal53DivBigRef(
  aCoeff: number,
  sA: number,
  bCoeff: number,
  sB: number,
  sOut: number,
  mode: RoundingMode,
  nominalMin = MIN_SAFE_INT,
  nominalMax = MAX_SAFE_INT,
): number {
  const lhs = checkDecimal53Coeff(aCoeff);
  const rhs = checkDecimal53Coeff(bCoeff);
  assertDecimal53Scale(sA);
  assertDecimal53Scale(sB);
  assertDecimal53Scale(sOut);
  assertRoundingMode(mode);
  const bigRes = decimalBigDiv(BigInt(lhs), sA, BigInt(rhs), sB, sOut, mode);
  return finalizeDecimal53Big(bigRes, nominalMin, nominalMax);
}

export const Decimal53 = {
  MIN_COEFF: MIN_SAFE_INT,
  MAX_COEFF: MAX_SAFE_INT,
  MIN_SCALE: DECIMAL53_MIN_SCALE,
  MAX_SCALE: DECIMAL53_MAX_SCALE,
  assertScale: assertDecimal53Scale,
  checkCoeff: checkDecimal53Coeff,
  narrow: decimal53Narrow,
  fromDecimal: domainFromDecimal53,
  parseLiteral: parseDecimal53Literal,
  parseString: parseDecimal53String,
  format: formatDecimal53,
  add: decimal53Add,
  sub: decimal53Sub,
  neg: decimal53Neg,
  abs: decimal53Abs,
  mulInt: decimal53MulInt,
  mul: decimal53Mul,
  div: decimal53Div,
  rescale: decimal53Rescale,
} as const;

// =============================================================================
// 6A. DecimalBig(s) (s >= 1, arbitrary-precision scaled decimal)
// =============================================================================

export function assertDecimalBigScale(scale: number): void {
  if (typeof scale !== "number" || !Number.isInteger(scale) || !(scale >= 1)) {
    throw new TautTrap(
      "InvalidDecimalScale",
      `DecimalBig scale must be an integer >= 1, got ${safePreview(scale)}`,
    );
  }
}

export function parseDecimalBigLiteral(
  literal: string,
  expectedScale?: number | undefined,
  maxDigits = DECIMAL_BIG_MAX_DIGITS,
): { coeff: bigint; scale: number } {
  if (expectedScale !== undefined) {
    assertDecimalBigScale(expectedScale);
  }
  return parseDecimalToBigInt(literal, {
    requireSuffixD: true,
    minScale: 1,
    maxScale: undefined,
    expectedScale,
    maxTotalDigits: maxDigits,
    maxSignificantDigits: undefined,
    overflowTrapKind: "DecimalDigitLimitExceeded",
  });
}

/**
 * Parses a canonical boundary DecimalBig string at exact scale `expectedScale`.
 * Strictly canonical (no underscores, no `'d'`, no redundant leading zeros) with explicit digit cap.
 */
export function parseDecimalBigString(
  raw: string,
  expectedScale: number,
  maxDigits = DECIMAL_BIG_MAX_DIGITS,
): bigint {
  assertDecimalBigScale(expectedScale);
  return parseDecimalToBigInt(raw, {
    requireSuffixD: false,
    minScale: 1,
    maxScale: undefined,
    expectedScale,
    maxTotalDigits: maxDigits,
    maxSignificantDigits: undefined,
    overflowTrapKind: "DecimalDigitLimitExceeded",
  }).coeff;
}

export function formatDecimalBig(coeff: bigint, scale: number, withSuffixD = false): string {
  if (typeof coeff !== "bigint") {
    throw new TautTrap("DecimalOverflow", `DecimalBig requires bigint coeff, got ${safePreview(coeff)}`);
  }
  assertDecimalBigScale(scale);
  return formatScaledBigInt(coeff, scale, withSuffixD);
}

export function decimalBigAdd(
  aCoeff: bigint,
  bCoeff: bigint,
  sA?: number | undefined,
  sB?: number | undefined,
): bigint {
  if (sA !== undefined || sB !== undefined) {
    if (sA === undefined || sB === undefined) {
      throw new TautTrap("ScaleMismatch", "Both scales must be provided when checking DecimalBig scales");
    }
    assertDecimalBigScale(sA);
    assertDecimalBigScale(sB);
    if (sA !== sB) {
      throw new TautTrap("ScaleMismatch", `DecimalBig add scale mismatch: ${sA} vs ${sB}`);
    }
  }
  return aCoeff + bCoeff;
}

export function decimalBigSub(
  aCoeff: bigint,
  bCoeff: bigint,
  sA?: number | undefined,
  sB?: number | undefined,
): bigint {
  if (sA !== undefined || sB !== undefined) {
    if (sA === undefined || sB === undefined) {
      throw new TautTrap("ScaleMismatch", "Both scales must be provided when checking DecimalBig scales");
    }
    assertDecimalBigScale(sA);
    assertDecimalBigScale(sB);
    if (sA !== sB) {
      throw new TautTrap("ScaleMismatch", `DecimalBig sub scale mismatch: ${sA} vs ${sB}`);
    }
  }
  return aCoeff - bCoeff;
}

export function decimalBigNeg(aCoeff: bigint): bigint {
  return -aCoeff;
}

export function decimalBigAbs(aCoeff: bigint): bigint {
  return aCoeff < 0n ? -aCoeff : aCoeff;
}

export function decimalBigMulInt(aCoeff: bigint, n: bigint): bigint {
  return aCoeff * n;
}

export function decimalBigMul(
  aCoeff: bigint,
  sA: number,
  bCoeff: bigint,
  sB: number,
  sOut: number,
  mode: RoundingMode,
): bigint {
  assertDecimalBigScale(sA);
  assertDecimalBigScale(sB);
  assertDecimalBigScale(sOut);
  assertRoundingMode(mode);
  const shift = sA + sB - sOut;
  if (shift === 0) return aCoeff * bCoeff;
  if (shift > 0) return roundBigDiv(aCoeff * bCoeff, pow10Big(shift), mode);
  return aCoeff * bCoeff * pow10Big(-shift);
}

export function decimalBigDiv(
  aCoeff: bigint,
  sA: number,
  bCoeff: bigint,
  sB: number,
  sOut: number,
  mode: RoundingMode,
): bigint {
  assertDecimalBigScale(sA);
  assertDecimalBigScale(sB);
  assertDecimalBigScale(sOut);
  assertRoundingMode(mode);
  if (bCoeff === 0n) {
    throw new TautTrap("DivByZero", "DecimalBig division by zero");
  }
  const shift = sOut + sB - sA;
  if (shift >= 0) {
    return roundBigDiv(aCoeff * pow10Big(shift), bCoeff, mode);
  }
  return roundBigDiv(aCoeff, bCoeff * pow10Big(-shift), mode);
}

export function decimalBigRescale(
  aCoeff: bigint,
  sFrom: number,
  sTo: number,
  mode: RoundingMode,
): bigint {
  assertDecimalBigScale(sFrom);
  assertDecimalBigScale(sTo);
  assertRoundingMode(mode);
  if (sFrom === sTo) return aCoeff;
  if (sTo > sFrom) return aCoeff * pow10Big(sTo - sFrom);
  return roundBigDiv(aCoeff, pow10Big(sFrom - sTo), mode);
}

export function decimalBigToDecimal53(
  aCoeff: bigint,
  scale: number,
  nominalMin = MIN_SAFE_INT,
  nominalMax = MAX_SAFE_INT,
): number {
  if (typeof aCoeff !== "bigint") {
    throw new TautTrap("DecimalOverflow", `Expected bigint coeff, got ${safePreview(aCoeff)}`);
  }
  assertDecimal53Scale(scale);
  return finalizeDecimal53Big(aCoeff, nominalMin, nominalMax);
}

export const DecimalBig = {
  MAX_DIGITS: DECIMAL_BIG_MAX_DIGITS,
  assertScale: assertDecimalBigScale,
  parseLiteral: parseDecimalBigLiteral,
  parseString: parseDecimalBigString,
  format: formatDecimalBig,
  add: decimalBigAdd,
  sub: decimalBigSub,
  neg: decimalBigNeg,
  abs: decimalBigAbs,
  mulInt: decimalBigMulInt,
  mul: decimalBigMul,
  div: decimalBigDiv,
  rescale: decimalBigRescale,
  toDecimal53: decimalBigToDecimal53,
} as const;

// =============================================================================
// 6B. FiniteFloat & Float64.totalCmp
// =============================================================================

/** Rejects NaN and ±Infinity, canonicalizes -0.0 to +0.0. */
export function finiteFloat(n: number): number {
  if (typeof n !== "number" || !Number.isFinite(n)) {
    throw new TautTrap("NonFiniteFloat", `Non-finite float value: ${safePreview(n)}`);
  }
  return n === 0 ? 0 : n;
}

export function finiteFloatAdd(a: number, b: number): number {
  return finiteFloat(finiteFloat(a) + finiteFloat(b));
}

export function finiteFloatSub(a: number, b: number): number {
  return finiteFloat(finiteFloat(a) - finiteFloat(b));
}

export function finiteFloatMul(a: number, b: number): number {
  return finiteFloat(finiteFloat(a) * finiteFloat(b));
}

export function finiteFloatDiv(a: number, b: number): number {
  const lhs = finiteFloat(a);
  const rhs = finiteFloat(b);
  if (rhs === 0) {
    throw new TautTrap("DivByZero", "FiniteFloat division by zero");
  }
  return finiteFloat(lhs / rhs);
}

export function finiteFloatNeg(a: number): number {
  return finiteFloat(-finiteFloat(a));
}

export function finiteFloatAbs(a: number): number {
  const v = finiteFloat(a);
  return v < 0 ? -v : v;
}

export function finiteFloatEq(a: number, b: number): boolean {
  return finiteFloat(a) === finiteFloat(b);
}

export function finiteFloatCmp(a: number, b: number): -1 | 0 | 1 {
  const lhs = finiteFloat(a);
  const rhs = finiteFloat(b);
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
}

/**
 * Engine-neutral total order on IEEE-754 binary64 values:
 * -Infinity < -finite < -0.0 < +0.0 < +finite < +Infinity < NaN
 *
 * Canonicalizes all NaN bit patterns (including -NaN and custom quiet NaN payloads)
 * so V8, JSC (NaN-boxed), and native/WASM agree 100%.
 */
export function float64TotalCmp(a: number, b: number): -1 | 0 | 1 {
  const aNaN = Number.isNaN(a);
  const bNaN = Number.isNaN(b);
  if (aNaN || bNaN) {
    if (aNaN && bNaN) return 0;
    return aNaN ? 1 : -1;
  }
  if (a < b) return -1;
  if (a > b) return 1;
  if (a === 0) {
    const aNeg = Object.is(a, -0);
    const bNeg = Object.is(b, -0);
    if (aNeg === bNeg) return 0;
    return aNeg ? -1 : 1;
  }
  return 0;
}

export const FiniteFloat = {
  of: finiteFloat,
  add: finiteFloatAdd,
  sub: finiteFloatSub,
  mul: finiteFloatMul,
  div: finiteFloatDiv,
  neg: finiteFloatNeg,
  abs: finiteFloatAbs,
  eq: finiteFloatEq,
  cmp: finiteFloatCmp,
} as const;

export const Float64 = {
  totalCmp: float64TotalCmp,
} as const;

// =============================================================================
// 7. MathInt & MathDecimal(s) (Exact BigInt-Backed Contract/Spec Arithmetic)
// =============================================================================

function assertMathInt(x: unknown, role: string): asserts x is MathInt {
  if (!(x instanceof MathInt)) {
    throw new TautTrap(
      "ContractTypeMismatch",
      `Expected MathInt for ${role}, got ${x instanceof MathDecimal ? `MathDecimal(${x.scale})` : safePreview(x)}`,
    );
  }
}

function assertMathDecimal(x: unknown, role: string): asserts x is MathDecimal {
  if (!(x instanceof MathDecimal)) {
    throw new TautTrap(
      "ContractTypeMismatch",
      `Expected MathDecimal for ${role}, got ${x instanceof MathInt ? "MathInt" : safePreview(x)}`,
    );
  }
}

function assertSameDomain(
  dA: string | undefined,
  dB: string | undefined,
  typeLabel: string,
): void {
  if (dA !== dB) {
    throw new TautTrap(
      "DomainMismatch",
      `${typeLabel} domain mismatch: ${dA ?? "<raw>"} vs ${dB ?? "<raw>"}`,
    );
  }
}

/**
 * Exact mathematical integer (ℤ) for contract / `--runtime-check-specs` evaluation.
 * Drops range bounds while preserving domain typing and never mixing with MathDecimal.
 */
export class MathInt {
  readonly kind = "MathInt" as const;
  readonly value: bigint;
  readonly domain: string | undefined;

  private constructor(value: bigint, domain: string | undefined) {
    this.value = value;
    this.domain = domain;
    Object.freeze(this);
  }

  static of(value: number | bigint, domain?: string | undefined): MathInt {
    if (typeof value === "bigint") {
      return new MathInt(value, domain);
    }
    if (typeof value !== "number" || !Number.isSafeInteger(value)) {
      throw new TautTrap(
        "IntOverflow",
        `MathInt.of requires exact safe integer or bigint, got ${safePreview(value)}`,
      );
    }
    return new MathInt(BigInt(value), domain);
  }

  static fromBigInt(value: bigint, domain?: string | undefined): MathInt {
    if (typeof value !== "bigint") {
      throw new TautTrap(
        "ContractTypeMismatch",
        `MathInt.fromBigInt requires bigint, got ${safePreview(value)}`,
      );
    }
    return new MathInt(value, domain);
  }

  static fromNumber(value: number, domain?: string | undefined): MathInt {
    return MathInt.of(value, domain);
  }

  /** Explicit `Domain.from_int` contract conversion. */
  static fromInt(x: MathInt, domain: string): MathInt {
    assertMathInt(x, "operand");
    return new MathInt(x.value, domain);
  }

  /** Explicit domain conversion (never implicit). */
  asDomain(domain: string | undefined): MathInt {
    return new MathInt(this.value, domain);
  }

  toRaw(): MathInt {
    return new MathInt(this.value, undefined);
  }

  static add(a: MathInt, b: MathInt): MathInt {
    assertMathInt(a, "lhs");
    assertMathInt(b, "rhs");
    assertSameDomain(a.domain, b.domain, "MathInt");
    return new MathInt(a.value + b.value, a.domain);
  }

  static sub(a: MathInt, b: MathInt): MathInt {
    assertMathInt(a, "lhs");
    assertMathInt(b, "rhs");
    assertSameDomain(a.domain, b.domain, "MathInt");
    return new MathInt(a.value - b.value, a.domain);
  }

  static mul(a: MathInt, b: MathInt): MathInt {
    assertMathInt(a, "lhs");
    assertMathInt(b, "rhs");
    assertSameDomain(a.domain, b.domain, "MathInt");
    return new MathInt(a.value * b.value, a.domain);
  }

  /** Truncating division in ℤ; still traps DivByZero (well-definedness obligation). */
  static div(a: MathInt, b: MathInt): MathInt {
    assertMathInt(a, "lhs");
    assertMathInt(b, "rhs");
    assertSameDomain(a.domain, b.domain, "MathInt");
    if (b.value === 0n) {
      throw new TautTrap("DivByZero", "MathInt division by zero");
    }
    return new MathInt(a.value / b.value, a.domain);
  }

  static rem(a: MathInt, b: MathInt): MathInt {
    assertMathInt(a, "lhs");
    assertMathInt(b, "rhs");
    assertSameDomain(a.domain, b.domain, "MathInt");
    if (b.value === 0n) {
      throw new TautTrap("DivByZero", "MathInt remainder by zero");
    }
    return new MathInt(a.value % b.value, a.domain);
  }

  static divEuclid(a: MathInt, b: MathInt): MathInt {
    assertMathInt(a, "lhs");
    assertMathInt(b, "rhs");
    assertSameDomain(a.domain, b.domain, "MathInt");
    return new MathInt(bigIntDivEuclid(a.value, b.value), a.domain);
  }

  static remEuclid(a: MathInt, b: MathInt): MathInt {
    assertMathInt(a, "lhs");
    assertMathInt(b, "rhs");
    assertSameDomain(a.domain, b.domain, "MathInt");
    return new MathInt(bigIntRemEuclid(a.value, b.value), a.domain);
  }

  static neg(a: MathInt): MathInt {
    assertMathInt(a, "operand");
    return new MathInt(-a.value, a.domain);
  }

  static abs(a: MathInt): MathInt {
    assertMathInt(a, "operand");
    return new MathInt(a.value < 0n ? -a.value : a.value, a.domain);
  }

  static eq(a: MathInt, b: MathInt): boolean {
    assertMathInt(a, "lhs");
    assertMathInt(b, "rhs");
    assertSameDomain(a.domain, b.domain, "MathInt");
    return a.value === b.value;
  }

  static cmp(a: MathInt, b: MathInt): -1 | 0 | 1 {
    assertMathInt(a, "lhs");
    assertMathInt(b, "rhs");
    assertSameDomain(a.domain, b.domain, "MathInt");
    return a.value < b.value ? -1 : a.value > b.value ? 1 : 0;
  }

  static lt(a: MathInt, b: MathInt): boolean {
    return MathInt.cmp(a, b) < 0;
  }

  static lte(a: MathInt, b: MathInt): boolean {
    return MathInt.cmp(a, b) <= 0;
  }

  static gt(a: MathInt, b: MathInt): boolean {
    return MathInt.cmp(a, b) > 0;
  }

  static gte(a: MathInt, b: MathInt): boolean {
    return MathInt.cmp(a, b) >= 0;
  }
}

/**
 * Exact fixed-scale mathematical decimal for contract / `--runtime-check-specs` evaluation.
 *
 * Domain & scale rules (SPEC §3.2 & Phase 0A clarification #8):
 * - `+`, `-`, `==`, `<`, `<=`, `>`, `>=` require identical scale AND identical domain tag.
 * - `mulInt`, `mul`, `div`, and `rescale` accept base or domain operands and ALWAYS return
 *   a raw un-domained `MathDecimal(s_out)` (`domain: undefined`) unless a caller explicitly
 *   narrows/tags via `MathDecimal.fromDecimal(...)` or `.asDomain(...)`.
 * - Never mixes with `MathInt`.
 */
export class MathDecimal {
  readonly kind = "MathDecimal" as const;
  readonly coeff: bigint;
  readonly scale: number;
  readonly domain: string | undefined;

  private constructor(coeff: bigint, scale: number, domain: string | undefined) {
    assertDecimalBigScale(scale);
    this.coeff = coeff;
    this.scale = scale;
    this.domain = domain;
    Object.freeze(this);
  }

  static of(coeff: number | bigint, scale: number, domain?: string | undefined): MathDecimal {
    assertDecimalBigScale(scale);
    if (typeof coeff === "bigint") {
      return new MathDecimal(coeff, scale, domain);
    }
    if (typeof coeff !== "number" || !Number.isSafeInteger(coeff)) {
      throw new TautTrap(
        "DecimalOverflow",
        `MathDecimal.of requires exact safe integer or bigint coeff, got ${safePreview(coeff)}`,
      );
    }
    return new MathDecimal(BigInt(coeff), scale, domain);
  }

  static parseLiteral(
    literal: string,
    expectedScale?: number | undefined,
    domain?: string | undefined,
  ): MathDecimal {
    const { coeff, scale } = parseDecimalBigLiteral(literal, expectedScale);
    return new MathDecimal(coeff, scale, domain);
  }

  static parseString(
    raw: string,
    expectedScale: number,
    domain?: string | undefined,
  ): MathDecimal {
    const coeff = parseDecimalBigString(raw, expectedScale);
    return new MathDecimal(coeff, expectedScale, domain);
  }

  /** Explicit `Domain.from_decimal` contract conversion (checks scale equality). */
  static fromDecimal(d: MathDecimal, expectedScale: number, domain: string): MathDecimal {
    assertMathDecimal(d, "operand");
    assertDecimalBigScale(expectedScale);
    if (d.scale !== expectedScale) {
      throw new TautTrap(
        "ScaleMismatch",
        `${domain}.from_decimal scale mismatch: expected ${expectedScale}, got ${d.scale}`,
      );
    }
    return new MathDecimal(d.coeff, d.scale, domain);
  }

  /** Explicit domain conversion (e.g. `InvoiceUsd.from_decimal(...)`). */
  asDomain(domain: string | undefined): MathDecimal {
    return new MathDecimal(this.coeff, this.scale, domain);
  }

  toRaw(): MathDecimal {
    return new MathDecimal(this.coeff, this.scale, undefined);
  }

  format(withSuffixD = false): string {
    return formatDecimalBig(this.coeff, this.scale, withSuffixD);
  }

  private static assertCompatible(a: MathDecimal, b: MathDecimal, op: string): void {
    assertMathDecimal(a, "lhs");
    assertMathDecimal(b, "rhs");
    if (a.scale !== b.scale) {
      throw new TautTrap(
        "ScaleMismatch",
        `MathDecimal.${op} scale mismatch: MathDecimal(${a.scale}) vs MathDecimal(${b.scale})`,
      );
    }
    assertSameDomain(a.domain, b.domain, `MathDecimal(${a.scale})`);
  }

  static add(a: MathDecimal, b: MathDecimal): MathDecimal {
    MathDecimal.assertCompatible(a, b, "add");
    return new MathDecimal(a.coeff + b.coeff, a.scale, a.domain);
  }

  static sub(a: MathDecimal, b: MathDecimal): MathDecimal {
    MathDecimal.assertCompatible(a, b, "sub");
    return new MathDecimal(a.coeff - b.coeff, a.scale, a.domain);
  }

  static neg(a: MathDecimal): MathDecimal {
    assertMathDecimal(a, "operand");
    return new MathDecimal(-a.coeff, a.scale, a.domain);
  }

  static abs(a: MathDecimal): MathDecimal {
    assertMathDecimal(a, "operand");
    return new MathDecimal(a.coeff < 0n ? -a.coeff : a.coeff, a.scale, a.domain);
  }

  /**
   * Multiplies `MathDecimal(s)` (base or domain) by `MathInt` (base or domain),
   * returning a raw un-domained `MathDecimal(s)` (narrow explicitly via `fromDecimal`).
   */
  static mulInt(a: MathDecimal, n: MathInt): MathDecimal {
    assertMathDecimal(a, "lhs");
    assertMathInt(n, "rhs");
    return new MathDecimal(a.coeff * n.value, a.scale, undefined);
  }

  /**
   * Explicit rescaled multiplication with rounding in unbounded `MathDecimal`.
   * Accepts base or domain operands and returns a raw un-domained `MathDecimal(sOut)`.
   */
  static mul(a: MathDecimal, b: MathDecimal, sOut: number, mode: RoundingMode): MathDecimal {
    assertMathDecimal(a, "lhs");
    assertMathDecimal(b, "rhs");
    assertDecimalBigScale(sOut);
    assertRoundingMode(mode);
    const coeff = decimalBigMul(a.coeff, a.scale, b.coeff, b.scale, sOut, mode);
    return new MathDecimal(coeff, sOut, undefined);
  }

  /**
   * Explicit rescaled division with rounding in unbounded `MathDecimal`; traps `DivByZero`.
   * Accepts base or domain operands and returns a raw un-domained `MathDecimal(sOut)`.
   */
  static div(a: MathDecimal, b: MathDecimal, sOut: number, mode: RoundingMode): MathDecimal {
    assertMathDecimal(a, "lhs");
    assertMathDecimal(b, "rhs");
    assertDecimalBigScale(sOut);
    assertRoundingMode(mode);
    const coeff = decimalBigDiv(a.coeff, a.scale, b.coeff, b.scale, sOut, mode);
    return new MathDecimal(coeff, sOut, undefined);
  }

  /**
   * Explicit rescaling in unbounded `MathDecimal`.
   * Accepts base or domain operands and returns a raw un-domained `MathDecimal(sOut)`.
   */
  static rescale(a: MathDecimal, sOut: number, mode: RoundingMode): MathDecimal {
    assertMathDecimal(a, "operand");
    assertDecimalBigScale(sOut);
    assertRoundingMode(mode);
    const coeff = decimalBigRescale(a.coeff, a.scale, sOut, mode);
    return new MathDecimal(coeff, sOut, undefined);
  }

  static eq(a: MathDecimal, b: MathDecimal): boolean {
    MathDecimal.assertCompatible(a, b, "eq");
    return a.coeff === b.coeff;
  }

  static cmp(a: MathDecimal, b: MathDecimal): -1 | 0 | 1 {
    MathDecimal.assertCompatible(a, b, "cmp");
    return a.coeff < b.coeff ? -1 : a.coeff > b.coeff ? 1 : 0;
  }

  static lt(a: MathDecimal, b: MathDecimal): boolean {
    return MathDecimal.cmp(a, b) < 0;
  }

  static lte(a: MathDecimal, b: MathDecimal): boolean {
    return MathDecimal.cmp(a, b) <= 0;
  }

  static gt(a: MathDecimal, b: MathDecimal): boolean {
    return MathDecimal.cmp(a, b) > 0;
  }

  static gte(a: MathDecimal, b: MathDecimal): boolean {
    return MathDecimal.cmp(a, b) >= 0;
  }
}

/** Strict logical equality for MathInt / MathDecimal values (never mixes types, scales, or domains). */
export function mathEq(a: MathInt | MathDecimal, b: MathInt | MathDecimal): boolean {
  if (a instanceof MathInt && b instanceof MathInt) {
    return MathInt.eq(a, b);
  }
  if (a instanceof MathDecimal && b instanceof MathDecimal) {
    return MathDecimal.eq(a, b);
  }
  throw new TautTrap(
    "ContractTypeMismatch",
    "Cannot compare incompatible specification numeric types",
  );
}
