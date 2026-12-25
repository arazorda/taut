/**
 * Taut Phase 0A — Exact Numeric & Semantic Kernel Entrypoint.
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §3.2–§3.3.
 */

export const MAX_SAFE_INT = 9_007_199_254_740_991; // 2^53 - 1
export const MIN_SAFE_INT = -9_007_199_254_740_991;
export const MAX_INT32 = 2_147_483_647;
export const MIN_INT32 = -2_147_483_648;
export const ARRAY_MAX_LEN = 4_294_967_295; // 2^32 - 1

export type RoundingMode = "HalfEven" | "Floor" | "Ceil" | "Trunc";

export class TautTrap extends Error {
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.name = "TautTrap";
    this.kind = kind;
  }
}

/** Canonicalizes -0 to +0 while enforcing 53-bit checked Int bounds. */
export function checkedInt53(n: number): number {
  if (!Number.isSafeInteger(n)) {
    throw new TautTrap("IntOverflow", `Int53 overflow: ${n}`);
  }
  return n === 0 ? 0 : n;
}

/** Checked 32-bit signed integer with -0 canonicalization. */
export function checkedInt32(n: number): number {
  if (!Number.isInteger(n) || n < MIN_INT32 || n > MAX_INT32) {
    throw new TautTrap("Int32Overflow", `Int32 overflow: ${n}`);
  }
  return n === 0 ? 0 : n;
}

/** Truncating Int32 division: MIN_INT32 / -1 traps, div-by-zero traps, -0 -> 0. */
export function int32Div(a: number, b: number): number {
  if (b === 0) throw new TautTrap("DivByZero", "Int32 division by zero");
  if (a === MIN_INT32 && b === -1) {
    throw new TautTrap("Int32Overflow", "Int32.MIN / -1 overflow");
  }
  return checkedInt32(Math.trunc(a / b));
}

/** Truncating Int32 remainder: MIN_INT32 % -1 == 0 (matches JS & WASM), -0 -> 0. */
export function int32Rem(a: number, b: number): number {
  if (b === 0) throw new TautTrap("DivByZero", "Int32 remainder by zero");
  if (a === MIN_INT32 && b === -1) return 0;
  const r = a % b;
  return r === 0 ? 0 : r;
}

/** Exact BigInt division with explicit rounding mode (num / den, den !== 0n). */
export function roundBigDiv(num: bigint, den: bigint, mode: RoundingMode): bigint {
  if (den === 0n) throw new TautTrap("DivByZero", "Decimal division by zero");
  let n = num;
  let d = den;
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const q = n / d; // truncates toward zero
  const r = n % d; // same sign as n
  if (r === 0n) return q;

  switch (mode) {
    case "Trunc":
      return q;
    case "Floor":
      return r < 0n ? q - 1n : q;
    case "Ceil":
      return r > 0n ? q + 1n : q;
    case "HalfEven": {
      const absR2 = (r < 0n ? -r : r) * 2n;
      if (absR2 < d) return q;
      if (absR2 > d) return r > 0n ? q + 1n : q - 1n;
      // Exact half tie: round to even
      return q % 2n === 0n ? q : r > 0n ? q + 1n : q - 1n;
    }
  }
}

/**
 * Exact Decimal53 division (a at scale sA, divisor b at scale sB -> scale sOut).
 * SPEC §3.2: uses fast number path ONLY when |a * 10^k| <= 2^53 - 1 using exact
 * integer quotient & remainder (never float quotient!), falling back to BigInt otherwise.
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
  if (bCoeff === 0) throw new TautTrap("DivByZero", "Decimal53 division by zero");
  const shift = sOut + sB - sA;
  let resultBig: bigint;
  if (shift >= 0) {
    const pow10 = 10n ** BigInt(shift);
    const num = BigInt(aCoeff) * pow10;
    resultBig = roundBigDiv(num, BigInt(bCoeff), mode);
  } else {
    const pow10 = 10n ** BigInt(-shift);
    const den = BigInt(bCoeff) * pow10;
    resultBig = roundBigDiv(BigInt(aCoeff), den, mode);
  }
  if (resultBig < BigInt(MIN_SAFE_INT) || resultBig > BigInt(MAX_SAFE_INT)) {
    throw new TautTrap("DecimalOverflow", `Decimal53 representation overflow: ${resultBig}`);
  }
  const res = Number(resultBig);
  const canon = res === 0 ? 0 : res;
  if (canon < nominalMin || canon > nominalMax) {
    throw new TautTrap("DomainBoundViolation", `Decimal53 nominal bound violation: ${canon}`);
  }
  return canon;
}
