import { describe, expect, test } from "bun:test";
import {
  DECIMAL_BIG_MAX_DIGITS,
  Decimal53,
  DecimalBig,
  FiniteFloat,
  Float64,
  Int,
  Int32,
  MAX_INT32,
  MAX_SAFE_INT,
  MAX_SAFE_INT_BIG,
  MIN_INT32,
  MIN_SAFE_INT,
  MIN_SAFE_INT_BIG,
  MathDecimal,
  MathInt,
  TautBigInt,
  TautTrap,
  WrapInt32,
  bigIntDiv,
  bigIntDivEuclid,
  bigIntRem,
  bigIntRemEuclid,
  bigIntToInt32,
  bigIntToInt53,
  checkInt32,
  checkInt53,
  checkNominalBounds,
  checkNominalBoundsBig,
  decimal53Add,
  decimal53Div,
  decimal53Mul,
  decimal53MulInt,
  decimal53Rescale,
  decimal53Sub,
  decimalBigDiv,
  decimalBigMul,
  domainFromDecimal53,
  domainFromInt53,
  finiteFloat,
  finiteFloatAdd,
  finiteFloatDiv,
  finiteFloatMul,
  float64TotalCmp,
  formatDecimal53,
  formatDecimalBig,
  int32Abs,
  int32Add,
  int32Div,
  int32DivEuclid,
  int32Mul,
  int32Neg,
  int32Rem,
  int32RemEuclid,
  int32Sub,
  intAdd,
  intDiv,
  intDivEuclid,
  intMul,
  intNeg,
  intRem,
  intRemEuclid,
  intSub,
  mathEq,
  parseDecimal53Literal,
  parseDecimal53String,
  parseDecimalBigLiteral,
  parseDecimalBigString,
  roundBigDiv,
  roundSafeIntDiv,
  wrapInt32Add,
  wrapInt32BitAnd,
  wrapInt32BitNot,
  wrapInt32BitOr,
  wrapInt32BitXor,
  wrapInt32Div,
  wrapInt32Mul,
  wrapInt32Neg,
  wrapInt32Rem,
  wrapInt32Rotl,
  wrapInt32Rotr,
  wrapInt32Shl,
  wrapInt32ShrArith,
  wrapInt32ShrLogic,
  wrapInt32Sub,
  type RoundingMode,
} from "../src/numerics.ts";
import {
  ARRAY_MAX_LEN,
  ArrayBuilder,
  TautArray,
  Text,
  arrayBuild,
  arrayConcat,
  arrayCopyDense,
  arrayFold,
  arrayGet,
  arrayLen,
  arrayMap,
  arrayPush,
  arraySet,
  arraySlice,
  assertDenseArray,
  checkArrayConcatLength,
  checkArrayPushLength,
  textAssertWellFormed,
  textCompareScalar,
  textCompareUtf16,
  textConcat,
  textEq,
  textIsEmpty,
  textScalarCount,
  textUtf16Len,
  textUtf8ByteLen,
} from "../src/primitives.ts";
import {
  TautTrap as IndexTautTrap,
  checkedInt32,
  checkedInt53,
  decimal53Div as indexDecimal53Div,
} from "../src/index.ts";

function expectTrap(fn: () => unknown, expectedKind: string): TautTrap {
  let caught: unknown = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(TautTrap);
  const trap = caught as TautTrap;
  expect(trap.kind).toBe(expectedKind);
  return trap;
}

/**
 * Completely independent exact rational rounding oracle for differential testing.
 * Uses sign-separated unsigned floor division + explicit `2n * rem` vs `den` comparison
 * (shares ZERO code with `roundBigDiv`, `roundSafeIntDiv`, or `DecimalBig`).
 */
function independentRoundRational(num: bigint, den: bigint, mode: RoundingMode): bigint {
  if (den === 0n) throw new Error("DivByZero");
  const neg = (num < 0n) !== (den < 0n);
  const absN = num < 0n ? -num : num;
  const absD = den < 0n ? -den : den;
  const absQ = absN / absD;
  const absR = absN - absQ * absD;
  if (absR === 0n) return neg ? -absQ : absQ;

  switch (mode) {
    case "Trunc":
      return neg ? -absQ : absQ;
    case "Floor":
      return neg ? -(absQ + 1n) : absQ;
    case "Ceil":
      return neg ? -absQ : absQ + 1n;
    case "HalfEven": {
      const twiceR = absR * 2n;
      let roundedAbs: bigint;
      if (twiceR < absD) {
        roundedAbs = absQ;
      } else if (twiceR > absD) {
        roundedAbs = absQ + 1n;
      } else {
        roundedAbs = (absQ & 1n) === 0n ? absQ : absQ + 1n;
      }
      return neg ? -roundedAbs : roundedAbs;
    }
  }
}

function independentDecimal53Mul(
  a: number,
  sA: number,
  b: number,
  sB: number,
  sOut: number,
  mode: RoundingMode,
  nominalMin = MIN_SAFE_INT,
  nominalMax = MAX_SAFE_INT,
): { value?: number; errKind?: string } {
  const shift = sA + sB - sOut;
  let bigRes: bigint;
  if (shift === 0) {
    bigRes = BigInt(a) * BigInt(b);
  } else if (shift > 0) {
    bigRes = independentRoundRational(BigInt(a) * BigInt(b), 10n ** BigInt(shift), mode);
  } else {
    bigRes = BigInt(a) * BigInt(b) * 10n ** BigInt(-shift);
  }
  if (bigRes < MIN_SAFE_INT_BIG || bigRes > MAX_SAFE_INT_BIG) {
    return { errKind: "DecimalOverflow" };
  }
  const n = Number(bigRes);
  const canon = n === 0 ? 0 : n;
  if (canon < nominalMin || canon > nominalMax) {
    return { errKind: "DomainBoundViolation" };
  }
  return { value: canon };
}

function independentDecimal53Div(
  a: number,
  sA: number,
  b: number,
  sB: number,
  sOut: number,
  mode: RoundingMode,
  nominalMin = MIN_SAFE_INT,
  nominalMax = MAX_SAFE_INT,
): { value?: number; errKind?: string } {
  if (b === 0) return { errKind: "DivByZero" };
  const shift = sOut + sB - sA;
  const bigRes =
    shift >= 0
      ? independentRoundRational(BigInt(a) * 10n ** BigInt(shift), BigInt(b), mode)
      : independentRoundRational(BigInt(a), BigInt(b) * 10n ** BigInt(-shift), mode);
  if (bigRes < MIN_SAFE_INT_BIG || bigRes > MAX_SAFE_INT_BIG) {
    return { errKind: "DecimalOverflow" };
  }
  const n = Number(bigRes);
  const canon = n === 0 ? 0 : n;
  if (canon < nominalMin || canon > nominalMax) {
    return { errKind: "DomainBoundViolation" };
  }
  return { value: canon };
}

// =============================================================================
// 0. Canonical Entrypoint Identity (`index.ts` -> `errors.ts` / `numerics.ts`)
// =============================================================================

describe("Canonical entrypoint re-exports (no duplicate weaker implementations)", () => {
  test("index.ts re-exports identical TautTrap class and canonical functions", () => {
    expect(IndexTautTrap).toBe(TautTrap);
    expect(checkedInt53).toBe(checkInt53);
    expect(checkedInt32).toBe(checkInt32);
    expect(indexDecimal53Div).toBe(decimal53Div);
  });
});

// =============================================================================
// 1. Int (Checked 53-bit safe integer)
// =============================================================================

describe("Int (checked 53-bit safe integer, SPEC §3.2)", () => {
  test("boundary arithmetic & overflow traps", () => {
    expect(intAdd(MAX_SAFE_INT - 1, 1)).toBe(MAX_SAFE_INT);
    expect(intSub(MIN_SAFE_INT + 1, 1)).toBe(MIN_SAFE_INT);
    expect(intNeg(MIN_SAFE_INT)).toBe(MAX_SAFE_INT);
    expect(intNeg(MAX_SAFE_INT)).toBe(MIN_SAFE_INT);
    expect(intDiv(MIN_SAFE_INT, -1)).toBe(MAX_SAFE_INT);
    expect(intMul(67_108_864, 134_217_727)).toBe(9_007_199_187_632_128); // 2^26 * (2^27 - 1)

    expectTrap(() => intAdd(MAX_SAFE_INT, 1), "IntOverflow");
    expectTrap(() => intSub(MIN_SAFE_INT, 1), "IntOverflow");
    expectTrap(() => intMul(67_108_864, 134_217_728), "IntOverflow"); // 2^26 * 2^27 = 2^53
    expectTrap(() => intMul(MAX_SAFE_INT, 2), "IntOverflow");
    expectTrap(() => checkInt53(Number.NaN), "IntOverflow");
    expectTrap(() => checkInt53(Number.POSITIVE_INFINITY), "IntOverflow");
    expectTrap(() => checkInt53(1.5), "IntOverflow");
    expectTrap(() => checkInt53(MAX_SAFE_INT + 1), "IntOverflow");
  });

  test("-0 canonicalization across all Int operations", () => {
    expect(Object.is(checkInt53(-0), 0)).toBe(true);
    expect(Object.is(intAdd(-0, -0), 0)).toBe(true);
    expect(Object.is(intSub(0, 0), 0)).toBe(true);
    expect(Object.is(intNeg(0), 0)).toBe(true);
    expect(Object.is(intMul(-5, 0), 0)).toBe(true);
    expect(Object.is(intMul(0, -5), 0)).toBe(true);
    expect(Object.is(intDiv(-1, 2), 0)).toBe(true);
    expect(Object.is(intDiv(1, -2), 0)).toBe(true);
    expect(Object.is(intRem(-4, 2), 0)).toBe(true);
    expect(Object.is(intRem(-4, -2), 0)).toBe(true);
    expect(Object.is(intDivEuclid(0, -3), 0)).toBe(true);
    expect(Object.is(intRemEuclid(-6, 3), 0)).toBe(true);
  });

  test("truncating division & remainder + Euclidean division & remainder", () => {
    expect(intDiv(7, 3)).toBe(2);
    expect(intRem(7, 3)).toBe(1);
    expect(intDiv(-7, 3)).toBe(-2);
    expect(intRem(-7, 3)).toBe(-1);
    expect(intDiv(7, -3)).toBe(-2);
    expect(intRem(7, -3)).toBe(1);
    expect(intDiv(-7, -3)).toBe(2);
    expect(intRem(-7, -3)).toBe(-1);

    expect(intDiv(MAX_SAFE_INT, 2)).toBe(4_503_599_627_370_495);
    expect(intRem(MAX_SAFE_INT, 2)).toBe(1);
    expect(intDiv(MIN_SAFE_INT, 2)).toBe(-4_503_599_627_370_495);
    expect(intRem(MIN_SAFE_INT, 2)).toBe(-1);
    expect(intDiv(MAX_SAFE_INT, 3)).toBe(3_002_399_751_580_330);
    expect(intRem(MAX_SAFE_INT, 3)).toBe(1);

    const pairs: readonly [number, number, number, number][] = [
      [7, 3, 2, 1],
      [-7, 3, -3, 2],
      [7, -3, -2, 1],
      [-7, -3, 3, 2],
      [-6, 3, -2, 0],
      [-6, -3, 2, 0],
      [MAX_SAFE_INT, 3, 3_002_399_751_580_330, 1],
      [MIN_SAFE_INT, 3, -3_002_399_751_580_331, 2],
      [MIN_SAFE_INT, -3, 3_002_399_751_580_331, 2],
    ];
    for (const [a, b, expQ, expR] of pairs) {
      const q = intDivEuclid(a, b);
      const r = intRemEuclid(a, b);
      expect(q).toBe(expQ);
      expect(r).toBe(expR);
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThan(Math.abs(b));
      expect(BigInt(b) * BigInt(q) + BigInt(r)).toBe(BigInt(a));
    }

    expectTrap(() => intDiv(1, 0), "DivByZero");
    expectTrap(() => intRem(1, 0), "DivByZero");
    expectTrap(() => intDivEuclid(1, 0), "DivByZero");
    expectTrap(() => intRemEuclid(1, 0), "DivByZero");
  });

  test("domain narrowing via domainFromInt53 and fail-closed nominal bounds", () => {
    expect(domainFromInt53(0, 0, 1_000_000_000, "Units")).toBe(0);
    expect(Object.is(domainFromInt53(-0, 0, 10, "Units"), 0)).toBe(true);
    expect(domainFromInt53(1_000_000_000, 0, 1_000_000_000, "Units")).toBe(1_000_000_000);
    expectTrap(() => domainFromInt53(-1, 0, 1_000_000_000, "Units"), "DomainBoundViolation");
    expectTrap(
      () => domainFromInt53(1_000_000_001, 0, 1_000_000_000, "Units"),
      "DomainBoundViolation",
    );
    expect(Int.fromInt(42, 0, 100, "Qty")).toBe(42);

    // Fail-closed: NaN / non-safe-int / non-bigint must NEVER silently pass bounds checks
    expectTrap(() => checkNominalBounds(Number.NaN, 0, 100, "NaNVal"), "DomainBoundViolation");
    expectTrap(() => checkNominalBounds(5, Number.NaN, 100, "NaNMin"), "DomainBoundViolation");
    expectTrap(() => checkNominalBounds(5, 0, Number.NaN, "NaNMax"), "DomainBoundViolation");
    expectTrap(
      () => checkNominalBoundsBig(Number.NaN as unknown as bigint, 0n, 10n),
      "DomainBoundViolation",
    );
    expectTrap(
      () => checkNominalBoundsBig(5n, Number.NaN as unknown as bigint, 10n),
      "DomainBoundViolation",
    );
    expectTrap(
      () => checkNominalBoundsBig(5n, 0n, "10" as unknown as bigint),
      "DomainBoundViolation",
    );
    expect(checkNominalBoundsBig(5n, 0n, 10n)).toBe(5n);
    expectTrap(() => checkNominalBoundsBig(11n, 0n, 10n), "DomainBoundViolation");
    expectTrap(
      () => decimal53Div(100, 2, 100, 2, 2, "HalfEven", Number.NaN, 1000),
      "DomainBoundViolation",
    );
    expectTrap(
      () => decimal53Div(100, 2, 100, 2, 2, "HalfEven", 0, Number.NaN),
      "DomainBoundViolation",
    );
  });
});

// =============================================================================
// 2. Int32 (Checked 32-bit signed integer)
// =============================================================================

describe("Int32 (checked 32-bit signed integer, SPEC §3.2)", () => {
  test("boundary arithmetic, MIN_INT32 traps, and MIN_INT32 % -1 === 0", () => {
    expect(int32Add(MAX_INT32 - 1, 1)).toBe(MAX_INT32);
    expect(int32Sub(MIN_INT32 + 1, 1)).toBe(MIN_INT32);
    expect(int32Mul(46_340, 46_340)).toBe(2_147_395_600);
    expect(int32Neg(MAX_INT32)).toBe(-MAX_INT32);
    expect(int32Abs(-MAX_INT32)).toBe(MAX_INT32);

    expectTrap(() => int32Add(MAX_INT32, 1), "Int32Overflow");
    expectTrap(() => int32Sub(MIN_INT32, 1), "Int32Overflow");
    expectTrap(() => int32Mul(46_341, 46_341), "Int32Overflow");
    expectTrap(() => int32Mul(MIN_INT32, MIN_INT32), "Int32Overflow");
    expectTrap(() => int32Neg(MIN_INT32), "Int32Overflow");
    expectTrap(() => int32Abs(MIN_INT32), "Int32Overflow");
    expectTrap(() => int32Div(MIN_INT32, -1), "Int32Overflow");
    expectTrap(() => int32DivEuclid(MIN_INT32, -1), "Int32Overflow");
    expectTrap(() => checkInt32(MAX_INT32 + 1), "Int32Overflow");
    expectTrap(() => checkInt32(MIN_INT32 - 1), "Int32Overflow");

    expect(Object.is(int32Rem(MIN_INT32, -1), 0)).toBe(true);
    expect(Object.is(int32RemEuclid(MIN_INT32, -1), 0)).toBe(true);
    expect(int32Div(MIN_INT32, 1)).toBe(MIN_INT32);
    expect(int32Div(MIN_INT32, 2)).toBe(-1_073_741_824);

    expect(int32DivEuclid(-1, MIN_INT32)).toBe(1);
    expect(int32RemEuclid(-1, MIN_INT32)).toBe(MAX_INT32);
    expect(int32DivEuclid(-7, 3)).toBe(-3);
    expect(int32RemEuclid(-7, 3)).toBe(2);

    expect(Object.is(int32Div(-1, 2), 0)).toBe(true);
    expect(Object.is(int32Rem(-4, 2), 0)).toBe(true);
    expect(Object.is(int32Mul(-1, 0), 0)).toBe(true);
    expect(Object.is(int32Neg(0), 0)).toBe(true);

    expectTrap(() => int32Div(5, 0), "DivByZero");
    expectTrap(() => int32Rem(5, 0), "DivByZero");
    expectTrap(() => Int32.divEuclid(5, 0), "DivByZero");
    expectTrap(() => Int32.remEuclid(5, 0), "DivByZero");
  });
});

// =============================================================================
// 3. WrapInt32 (Exact wrapping 32-bit)
// =============================================================================

describe("WrapInt32 (exact wrapping 32-bit, SPEC §3.2)", () => {
  test("wrapping arithmetic, Math.imul, bitwise & masked shifts (& 31)", () => {
    expect(wrapInt32Add(MAX_INT32, 1)).toBe(MIN_INT32);
    expect(wrapInt32Sub(MIN_INT32, 1)).toBe(MAX_INT32);
    expect(wrapInt32Neg(MIN_INT32)).toBe(MIN_INT32);
    expect(Object.is(wrapInt32Neg(0), 0)).toBe(true);

    expect(wrapInt32Mul(0x1_0000, 0x1_0000)).toBe(0);
    expect(wrapInt32Mul(MAX_INT32, MAX_INT32)).toBe(1);
    expect(wrapInt32Mul(MIN_INT32, -1)).toBe(MIN_INT32);
    expect(Object.is(wrapInt32Mul(-1, 0), 0)).toBe(true);

    expect(wrapInt32Div(MIN_INT32, -1)).toBe(MIN_INT32);
    expect(Object.is(wrapInt32Rem(MIN_INT32, -1), 0)).toBe(true);
    expectTrap(() => wrapInt32Div(1, 0), "DivByZero");
    expectTrap(() => wrapInt32Rem(1, 0), "DivByZero");

    expect(wrapInt32Shl(1, 31)).toBe(MIN_INT32);
    expect(wrapInt32Shl(1, 32)).toBe(1);
    expect(wrapInt32Shl(1, 33)).toBe(2);
    expect(wrapInt32ShrArith(MIN_INT32, 31)).toBe(-1);
    expect(wrapInt32ShrArith(8, 33)).toBe(4);
    expect(wrapInt32ShrLogic(MIN_INT32, 31)).toBe(1);
    expect(wrapInt32ShrLogic(-1, 1)).toBe(MAX_INT32);
    expect(wrapInt32ShrLogic(-1, 0)).toBe(-1);

    expect(wrapInt32BitAnd(0x0f0f0f0f, 0x00ff00ff)).toBe(0x000f000f);
    expect(wrapInt32BitOr(0x0f00, 0x00f0)).toBe(0x0ff0);
    expect(wrapInt32BitXor(0x5555, 0xffff)).toBe(0xaaaa);
    expect(wrapInt32BitNot(0)).toBe(-1);
    expect(wrapInt32Rotl(MIN_INT32, 1)).toBe(1);
    expect(wrapInt32Rotr(1, 1)).toBe(MIN_INT32);
    expect(WrapInt32.of(MAX_SAFE_INT)).toBe(-1);
  });
});

// =============================================================================
// 4. BigInt (Unbounded exact integer)
// =============================================================================

describe("BigInt (unbounded exact integer, SPEC §3.2)", () => {
  test("exact truncating & Euclidean div/rem, huge arithmetic, narrowing traps", () => {
    const huge = 10n ** 50n;
    expect(TautBigInt.add(huge, 7n)).toBe(10n ** 50n + 7n);
    expect(bigIntDiv(-7n, 3n)).toBe(-2n);
    expect(bigIntRem(-7n, 3n)).toBe(-1n);
    expect(bigIntDiv(7n, -3n)).toBe(-2n);
    expect(bigIntRem(7n, -3n)).toBe(1n);
    expect(bigIntDiv(-7n, -3n)).toBe(2n);
    expect(bigIntRem(-7n, -3n)).toBe(-1n);

    expect(bigIntDivEuclid(-7n, 3n)).toBe(-3n);
    expect(bigIntRemEuclid(-7n, 3n)).toBe(2n);
    expect(bigIntDivEuclid(-7n, -3n)).toBe(3n);
    expect(bigIntRemEuclid(-7n, -3n)).toBe(2n);

    expectTrap(() => bigIntDiv(1n, 0n), "DivByZero");
    expectTrap(() => bigIntRem(1n, 0n), "DivByZero");
    expectTrap(() => bigIntDivEuclid(1n, 0n), "DivByZero");
    expectTrap(() => bigIntRemEuclid(1n, 0n), "DivByZero");

    expect(bigIntToInt53(BigInt(MAX_SAFE_INT))).toBe(MAX_SAFE_INT);
    expectTrap(() => bigIntToInt53(BigInt(MAX_SAFE_INT) + 1n), "IntOverflow");
    expect(bigIntToInt32(BigInt(MIN_INT32))).toBe(MIN_INT32);
    expectTrap(() => bigIntToInt32(BigInt(MIN_INT32) - 1n), "Int32Overflow");
  });
});

// =============================================================================
// 5. Decimal53(s) (s in 1..=6)
// =============================================================================

describe("Decimal53(s) (SPEC §3.2)", () => {
  test("exact literal & canonical wire string parsing without float64 precision loss", () => {
    expect(parseDecimal53Literal("100_000_000_000.00d")).toEqual({
      coeff: 10_000_000_000_000,
      scale: 2,
    });
    expect(parseDecimal53Literal("90_071_992_547_409.91d", 2)).toEqual({
      coeff: MAX_SAFE_INT,
      scale: 2,
    });
    expect(parseDecimal53Literal("-90_071_992_547_409.91d", 2)).toEqual({
      coeff: MIN_SAFE_INT,
      scale: 2,
    });
    expect(parseDecimal53Literal("0.000_001d", 6)).toEqual({ coeff: 1, scale: 6 });
    // Source literals strip bounded leading zeros cleanly
    expect(parseDecimal53Literal("000012.34d", 2)).toEqual({ coeff: 1234, scale: 2 });

    const negZero = parseDecimal53Literal("-0.00d", 2);
    expect(Object.is(negZero.coeff, 0)).toBe(true);

    // Overflow above 2^53 - 1 traps DecimalOverflow (and >16 sig digits traps BEFORE BigInt)
    expectTrap(() => parseDecimal53Literal("90_071_992_547_409.92d", 2), "DecimalOverflow");
    expectTrap(() => parseDecimal53Literal("-90_071_992_547_409.92d", 2), "DecimalOverflow");
    expectTrap(() => parseDecimal53Literal("100_000_000_000_000.00d", 2), "DecimalOverflow"); // 17 sig digits

    // Scale validation & syntax rejections
    expectTrap(() => parseDecimal53Literal("0.0000001d"), "InvalidDecimalScale");
    expectTrap(() => parseDecimal53Literal("1.00d", 4), "ScaleMismatch");
    expectTrap(() => parseDecimal53Literal("1.00"), "InvalidDecimalLiteral");
    expectTrap(() => parseDecimal53Literal("100d"), "InvalidDecimalLiteral");
    expectTrap(() => parseDecimal53Literal(".50d"), "InvalidDecimalLiteral");
    expectTrap(() => parseDecimal53Literal("1.d"), "InvalidDecimalLiteral");
    expectTrap(() => parseDecimal53Literal("1__0.00d"), "InvalidDecimalLiteral");
    expectTrap(() => parseDecimal53Literal("_1.00d"), "InvalidDecimalLiteral");
    expectTrap(() => parseDecimal53Literal("1_.00d"), "InvalidDecimalLiteral");
    expectTrap(() => parseDecimal53Literal("1._00d"), "InvalidDecimalLiteral");
    expectTrap(() => parseDecimal53Literal("1.00_d"), "InvalidDecimalLiteral");
    expectTrap(() => parseDecimal53Literal("+1.00d"), "InvalidDecimalLiteral");
    expectTrap(() => parseDecimal53Literal("1e2d"), "InvalidDecimalLiteral");

    // Canonical wire string parsing (no d suffix, no underscores, NO redundant leading zeros)
    expect(parseDecimal53String("19.99", 2)).toBe(1999);
    expect(parseDecimal53String("0.50", 2)).toBe(50);
    expect(Object.is(parseDecimal53String("-0.00", 2), 0)).toBe(true);
    expect(parseDecimal53String("90071992547409.91", 2)).toBe(MAX_SAFE_INT);
    expectTrap(() => parseDecimal53String("00.50", 2), "InvalidDecimalLiteral");
    expectTrap(() => parseDecimal53String("01.00", 2), "InvalidDecimalLiteral");
    expectTrap(() => parseDecimal53String("-01.00", 2), "InvalidDecimalLiteral");
    expectTrap(() => parseDecimal53String("19.99d", 2), "InvalidDecimalLiteral");
    expectTrap(() => parseDecimal53String("1_000.00", 2), "InvalidDecimalLiteral");
    expectTrap(() => parseDecimal53String("19.9", 2), "ScaleMismatch");
  });

  test("DoS protection on multi-megabyte decimal strings & truncated error messages", () => {
    const hugeValidLooking = `1${"0".repeat(16_000_000)}.00d`;
    const hugeZeroPadded = `${"0".repeat(16_000_000)}1.00d`;
    const hugeGarbage = "x".repeat(16_000_000);

    const start = performance.now();
    const trap1 = expectTrap(() => parseDecimal53Literal(hugeValidLooking, 2), "DecimalOverflow");
    const trap2 = expectTrap(() => parseDecimal53Literal(hugeZeroPadded, 2), "DecimalOverflow");
    const trap3 = expectTrap(() => parseDecimal53Literal(hugeGarbage, 2), "InvalidDecimalLiteral");
    const trap4 = expectTrap(
      () => parseDecimalBigLiteral(hugeValidLooking, 2),
      "DecimalDigitLimitExceeded",
    );
    const trap5 = expectTrap(
      () => parseDecimalBigString(`1${"0".repeat(DECIMAL_BIG_MAX_DIGITS)}.00`, 2),
      "DecimalDigitLimitExceeded",
    );
    const elapsedMs = performance.now() - start;

    // Must complete in milliseconds (never seconds of BigInt conversion!)
    expect(elapsedMs).toBeLessThan(200);
    // Error messages must be truncated (never echoing 16MB back!)
    for (const trap of [trap1, trap2, trap3, trap4, trap5]) {
      expect(trap.message.length).toBeLessThan(256);
    }
  });

  test("canonical formatting & round-tripping", () => {
    expect(formatDecimal53(0, 2)).toBe("0.00");
    expect(formatDecimal53(-0, 2)).toBe("0.00");
    expect(formatDecimal53(5, 2)).toBe("0.05");
    expect(formatDecimal53(-5, 2)).toBe("-0.05");
    expect(formatDecimal53(1999, 2)).toBe("19.99");
    expect(formatDecimal53(1999, 2, true)).toBe("19.99d");
    expect(formatDecimal53(1, 6)).toBe("0.000001");
    expect(formatDecimal53(-1, 6)).toBe("-0.000001");
    expect(formatDecimal53(MAX_SAFE_INT, 2)).toBe("90071992547409.91");
    expect(formatDecimal53(MIN_SAFE_INT, 2)).toBe("-90071992547409.91");

    for (const scale of [1, 2, 3, 4, 5, 6]) {
      for (const coeff of [0, 1, -1, 123456, -123456, MAX_SAFE_INT, MIN_SAFE_INT]) {
        const lit = formatDecimal53(coeff, scale, true);
        const wire = formatDecimal53(coeff, scale, false);
        expect(parseDecimal53Literal(lit, scale)).toEqual({ coeff, scale });
        expect(parseDecimal53String(wire, scale)).toBe(coeff);
      }
    }
  });

  test("checked +, -, mulInt, rescale, domain narrowing & invalid rounding mode trap", () => {
    expect(decimal53Add(100, 250, 2, 2)).toBe(350);
    expect(decimal53Sub(100, 250, 2, 2)).toBe(-150);
    expect(Object.is(decimal53Sub(100, 100, 2, 2), 0)).toBe(true);
    expectTrap(() => decimal53Add(100, 250, 2, 4), "ScaleMismatch");
    expectTrap(() => decimal53Sub(100, 250, 2, 4), "ScaleMismatch");
    expectTrap(() => decimal53Add(MAX_SAFE_INT, 1, 2, 2), "DecimalOverflow");

    expect(decimal53MulInt(1999, 3)).toBe(5997);
    expect(Object.is(decimal53MulInt(-1999, 0), 0)).toBe(true);
    expectTrap(() => decimal53MulInt(MAX_SAFE_INT, 2), "DecimalOverflow");

    expect(decimal53Rescale(1999, 2, 4, "HalfEven")).toBe(199_900);
    expect(decimal53Rescale(125, 2, 1, "HalfEven")).toBe(12);
    expect(decimal53Rescale(135, 2, 1, "HalfEven")).toBe(14);

    // Invalid rounding modes trap even when remainder === 0 or no rounding occurs
    const badMode = "BogusMode" as unknown as RoundingMode;
    expectTrap(() => roundSafeIntDiv(4, 2, badMode), "InvalidRoundingMode");
    expectTrap(() => roundSafeIntDiv(5, 2, badMode), "InvalidRoundingMode");
    expectTrap(() => roundBigDiv(4n, 2n, badMode), "InvalidRoundingMode");
    expectTrap(() => roundBigDiv(5n, 2n, badMode), "InvalidRoundingMode");
    expectTrap(() => decimal53Mul(100, 2, 100, 2, 4, badMode), "InvalidRoundingMode");
    expectTrap(() => decimal53Div(100, 2, 100, 2, 2, badMode), "InvalidRoundingMode");
    expectTrap(() => decimal53Rescale(100, 2, 2, badMode), "InvalidRoundingMode");

    const usdMax = 10_000_000_000_000;
    expect(domainFromDecimal53(usdMax, 2, 2, 0, usdMax, "Usd")).toBe(usdMax);
    expectTrap(() => domainFromDecimal53(usdMax + 1, 2, 2, 0, usdMax, "Usd"), "DomainBoundViolation");
    expectTrap(() => domainFromDecimal53(100, 4, 2, 0, usdMax, "Usd"), "ScaleMismatch");
    expect(Decimal53.fromDecimal(100, 2, 2, 0, usdMax, "Usd")).toBe(100);
  });

  test("all 4 rounding modes on positive/negative ties & non-ties vs independent oracle", () => {
    const cases: readonly [number, number, Record<RoundingMode, number>][] = [
      [1, 2, { HalfEven: 0, Floor: 0, Ceil: 1, Trunc: 0 }],
      [3, 2, { HalfEven: 2, Floor: 1, Ceil: 2, Trunc: 1 }],
      [5, 2, { HalfEven: 2, Floor: 2, Ceil: 3, Trunc: 2 }],
      [7, 2, { HalfEven: 4, Floor: 3, Ceil: 4, Trunc: 3 }],
      [-1, 2, { HalfEven: 0, Floor: -1, Ceil: 0, Trunc: 0 }],
      [-3, 2, { HalfEven: -2, Floor: -2, Ceil: -1, Trunc: -1 }],
      [-5, 2, { HalfEven: -2, Floor: -3, Ceil: -2, Trunc: -2 }],
      [-7, 2, { HalfEven: -4, Floor: -4, Ceil: -3, Trunc: -3 }],
      [1, -2, { HalfEven: 0, Floor: -1, Ceil: 0, Trunc: 0 }],
      [-3, -2, { HalfEven: 2, Floor: 1, Ceil: 2, Trunc: 1 }],
      [2, 3, { HalfEven: 1, Floor: 0, Ceil: 1, Trunc: 0 }],
      [-2, 3, { HalfEven: -1, Floor: -1, Ceil: 0, Trunc: 0 }],
      [1, 3, { HalfEven: 0, Floor: 0, Ceil: 1, Trunc: 0 }],
      [-1, 3, { HalfEven: 0, Floor: -1, Ceil: 0, Trunc: 0 }],
    ];
    for (const [num, den, expected] of cases) {
      for (const mode of ["HalfEven", "Floor", "Ceil", "Trunc"] as const) {
        const fast = roundSafeIntDiv(num, den, mode);
        const big = Number(roundBigDiv(BigInt(num), BigInt(den), mode));
        const ind = Number(independentRoundRational(BigInt(num), BigInt(den), mode));
        expect(fast).toBe(expected[mode]);
        expect(big).toBe(expected[mode]);
        expect(ind).toBe(expected[mode]);
        if (expected[mode] === 0) {
          expect(Object.is(fast, 0)).toBe(true);
        }
      }
    }
  });

  test("adversarial float64 bugs, fast-path exact integer quotient, huge divisors, invoice.tt fallback, & nominal bounds", () => {
    // 1. Astra's bug (BigInt path): 4_000_000_000_000.01d / 0.05d -> 8_000_000_000_000_020
    expect(decimal53Div(400_000_000_000_001, 2, 5, 2, 2, "HalfEven")).toBe(8_000_000_000_000_020);

    // 2. Opus's bug on BigInt path: 7443620307499793 / 5 = 1488724061499958.6 -> ...959
    expect(decimal53Div(7_443_620_307_499_793, 2, 500, 2, 2, "HalfEven")).toBe(1_488_724_061_499_959);

    // 3. Opus's bug DIRECTLY ON THE FAST NUMBER PATH (shift = sOut + sB - sA = 2 + 2 - 4 = 0):
    expect(decimal53Div(7_443_620_307_499_793, 4, 5, 2, 2, "HalfEven")).toBe(1_488_724_061_499_959);
    expect(decimal53Div(-7_443_620_307_499_793, 4, 5, 2, 2, "HalfEven")).toBe(
      -1_488_724_061_499_959,
    );

    // 4. Huge divisors near 2^53 - 1 where naive `2 * |r|` overflows 53-bit:
    // d = 2^53 - 1 (odd): (2^52 - 1)/d < 0.5 -> 0; 2^52/d > 0.5 (2*|r| = 2^53 overflows!) -> 1
    expect(decimal53Div(4_503_599_627_370_495, 4, MAX_SAFE_INT, 2, 2, "HalfEven")).toBe(0);
    expect(decimal53Div(4_503_599_627_370_496, 4, MAX_SAFE_INT, 2, 2, "HalfEven")).toBe(1);
    // d = 2^53 - 2 (even): (2^52 - 1)/d == 0.5 exactly -> HalfEven ties to 0;
    // 2^52/d > 0.5 (2*|r| = 2^53 > 2^53 - 1!) -> rounds to 1
    expect(decimal53Div(4_503_599_627_370_495, 4, MAX_SAFE_INT - 1, 2, 2, "HalfEven")).toBe(0);
    expect(decimal53Div(4_503_599_627_370_496, 4, MAX_SAFE_INT - 1, 2, 2, "HalfEven")).toBe(1);
    // d = 6_004_799_503_160_660 (even): n = 9_007_199_254_740_990 = 1.5 * d -> q = 1,
    // r = 3_002_399_751_580_330 (exact half-tie) -> HalfEven ties away from odd 1 to even 2
    expect(decimal53Div(9_007_199_254_740_990, 4, 6_004_799_503_160_660, 2, 2, "HalfEven")).toBe(2);

    // 5. invoice.tt BigInt fallback: subtotal = 5e14 ($5T), tax_rate = 0.3000 (3000) -> 1.5e18 > 2^53 - 1
    expect(decimal53Mul(500_000_000_000_000, 2, 3000, 4, 2, "HalfEven")).toBe(150_000_000_000_000);

    // 6. Post-rounding rep & nominal bound violations
    const usdMax = 10_000_000_000_000;
    expectTrap(
      () => decimal53Div(usdMax, 2, 1, 2, 2, "HalfEven", 0, usdMax),
      "DomainBoundViolation",
    );
    expectTrap(
      () => decimal53Mul(999_960, 4, 100, 2, 2, "HalfEven", 0, 9999),
      "DomainBoundViolation",
    );
    expectTrap(() => decimal53Div(MAX_SAFE_INT, 2, 1, 2, 2, "HalfEven"), "DecimalOverflow");
    expectTrap(() => decimal53Div(100, 2, 0, 2, 2, "HalfEven"), "DivByZero");
  });

  test("differential fuzzing: 50,000 random Decimal53 mul & div cases (incl. nominal bounds) vs independent oracle", () => {
    let state = 0x9e37_79b9_7f4a_7c15n;
    const MASK64 = 0xffff_ffff_ffff_ffffn;
    function nextU64(): bigint {
      state = (state + 0x9e37_79b9_7f4a_7c15n) & MASK64;
      let z = state;
      z = ((z ^ (z >> 30n)) * 0xbf58_476d_1ce4_e5b9n) & MASK64;
      z = ((z ^ (z >> 27n)) * 0x94d0_49bb_1331_11ebn) & MASK64;
      return z ^ (z >> 31n);
    }
    function nextIntRange(maxExclusive: number): number {
      return Number(nextU64() % BigInt(maxExclusive));
    }
    function nextSignedCoeff(bucket: number): number {
      const sign = (nextU64() & 1n) === 0n ? 1 : -1;
      switch (bucket) {
        case 0:
          return sign * nextIntRange(1001);
        case 1:
          return sign * nextIntRange(94_906_266);
        case 2:
          return sign * Number((nextU64() % 9_007_199_254_740_991n) + 1n);
        default: {
          const base = (nextU64() & 1n) === 0n ? MAX_SAFE_INT : 4_503_599_627_370_496;
          return sign * (base - nextIntRange(10_000));
        }
      }
    }
    function nextNominalBounds(i: number): [number, number] {
      if ((i & 3) !== 0) return [MIN_SAFE_INT, MAX_SAFE_INT];
      const a = nextSignedCoeff(i & 3);
      const b = nextSignedCoeff((i >> 2) & 3);
      return a <= b ? [a, b] : [b, a];
    }

    const modes: readonly RoundingMode[] = ["HalfEven", "Floor", "Ceil", "Trunc"];
    let fastMulCount = 0;
    let bigMulCount = 0;
    let fastDivCount = 0;
    let bigDivCount = 0;
    let nominalViolations = 0;

    // 25,000 mul cases against independent oracle
    for (let i = 0; i < 25_000; i++) {
      const a = nextSignedCoeff(i & 3);
      const b = nextSignedCoeff((i >> 2) & 3);
      const sA = nextIntRange(6) + 1;
      const sB = nextIntRange(6) + 1;
      const sOut = nextIntRange(6) + 1;
      const mode = modes[nextIntRange(4)]!;
      const [nomMin, nomMax] = nextNominalBounds(i);

      if (Number.isSafeInteger(a * b)) fastMulCount++;
      else bigMulCount++;

      let gotVal: number | undefined;
      let gotErr: string | undefined;
      try {
        gotVal = decimal53Mul(a, sA, b, sB, sOut, mode, nomMin, nomMax);
      } catch (e) {
        gotErr = e instanceof TautTrap ? e.kind : String(e);
      }

      const ref = independentDecimal53Mul(a, sA, b, sB, sOut, mode, nomMin, nomMax);
      if (ref.errKind === "DomainBoundViolation") nominalViolations++;

      if (gotErr !== ref.errKind || !Object.is(gotVal, ref.value)) {
        throw new Error(
          `Decimal53.mul mismatch at #${i}: a=${a} sA=${sA} b=${b} sB=${sB} sOut=${sOut} mode=${mode} ` +
            `bounds=[${nomMin},${nomMax}] got=${gotVal}/${gotErr} ref=${ref.value}/${ref.errKind}`,
        );
      }
    }

    // 25,000 div cases against independent oracle
    for (let i = 0; i < 25_000; i++) {
      const a = nextSignedCoeff(i & 3);
      let b = nextSignedCoeff((i >> 2) & 3);
      if (b === 0) b = 1;
      const sA = nextIntRange(6) + 1;
      const sB = nextIntRange(6) + 1;
      const sOut = nextIntRange(6) + 1;
      const mode = modes[nextIntRange(4)]!;
      const [nomMin, nomMax] = nextNominalBounds(i);

      const shift = sOut + sB - sA;
      if (shift >= 0) {
        if (Number.isSafeInteger(a * 10 ** shift)) fastDivCount++;
        else bigDivCount++;
      } else {
        if (Number.isSafeInteger(b * 10 ** -shift)) fastDivCount++;
        else bigDivCount++;
      }

      let gotVal: number | undefined;
      let gotErr: string | undefined;
      try {
        gotVal = decimal53Div(a, sA, b, sB, sOut, mode, nomMin, nomMax);
      } catch (e) {
        gotErr = e instanceof TautTrap ? e.kind : String(e);
      }

      const ref = independentDecimal53Div(a, sA, b, sB, sOut, mode, nomMin, nomMax);
      if (ref.errKind === "DomainBoundViolation") nominalViolations++;

      if (gotErr !== ref.errKind || !Object.is(gotVal, ref.value)) {
        throw new Error(
          `Decimal53.div mismatch at #${i}: a=${a} sA=${sA} b=${b} sB=${sB} sOut=${sOut} mode=${mode} ` +
            `bounds=[${nomMin},${nomMax}] got=${gotVal}/${gotErr} ref=${ref.value}/${ref.errKind}`,
        );
      }
    }

    expect(fastMulCount).toBeGreaterThan(5_000);
    expect(bigMulCount).toBeGreaterThan(5_000);
    expect(fastDivCount).toBeGreaterThan(5_000);
    expect(bigDivCount).toBeGreaterThan(5_000);
    expect(nominalViolations).toBeGreaterThan(1_000);
  });
});

// =============================================================================
// 6. DecimalBig(s) & FiniteFloat & Float64.totalCmp
// =============================================================================

describe("DecimalBig(s), FiniteFloat, & Float64.totalCmp (SPEC §3.2)", () => {
  test("DecimalBig arbitrary precision, canonical wire strings, & high scale (18 decimals)", () => {
    const eth = parseDecimalBigLiteral("1_234_567_890_123_456_789.000_000_000_000_000_001d", 18);
    expect(eth.scale).toBe(18);
    expect(eth.coeff).toBe(1_234_567_890_123_456_789_000_000_000_000_000_001n);
    expect(formatDecimalBig(eth.coeff, 18)).toBe("1234567890123456789.000000000000000001");
    expect(parseDecimalBigString("1234567890123456789.000000000000000001", 18)).toBe(eth.coeff);
    expectTrap(() => parseDecimalBigString("00.50", 2), "InvalidDecimalLiteral");

    const prod = decimalBigMul(eth.coeff, 18, 250n, 2, 18, "HalfEven");
    expect(formatDecimalBig(prod, 18)).toBe("3086419725308641972.500000000000000002");

    const quot = decimalBigDiv(10n ** 40n, 2, 3n, 2, 6, "HalfEven");
    expect(quot).toBe((10n ** 40n * 10n ** 6n) / 3n);

    expectTrap(() => decimalBigDiv(1n, 2, 0n, 2, 2, "HalfEven"), "DivByZero");
    expectTrap(() => DecimalBig.add(1n, 2n, 2, 4), "ScaleMismatch");
    expectTrap(() => DecimalBig.toDecimal53(BigInt(MAX_SAFE_INT) + 1n, 2), "DecimalOverflow");
    expect(DecimalBig.toDecimal53(1999n, 2, 0, 10_000)).toBe(1999);
  });

  test("FiniteFloat rejects NaN/±Infinity and canonicalizes -0.0", () => {
    expect(Object.is(finiteFloat(-0.0), 0)).toBe(true);
    expect(Object.is(finiteFloatAdd(-0.0, -0.0), 0)).toBe(true);
    expect(Object.is(finiteFloatMul(-1.5, 0.0), 0)).toBe(true);
    expect(FiniteFloat.eq(-0.0, 0.0)).toBe(true);
    expect(FiniteFloat.cmp(-1.5, 2.5)).toBe(-1);

    expectTrap(() => finiteFloat(Number.NaN), "NonFiniteFloat");
    expectTrap(() => finiteFloat(Number.POSITIVE_INFINITY), "NonFiniteFloat");
    expectTrap(() => finiteFloat(Number.NEGATIVE_INFINITY), "NonFiniteFloat");
    expectTrap(() => finiteFloatMul(1e308, 10), "NonFiniteFloat");
    expectTrap(() => finiteFloatDiv(1, 0), "DivByZero");
    expectTrap(() => finiteFloatDiv(0, 0), "DivByZero");
  });

  test("Float64.totalCmp establishes engine-neutral total order including -0.0 < +0.0 and canonical NaN", () => {
    const ordered = [
      Number.NEGATIVE_INFINITY,
      -1e308,
      -1.0,
      -Number.MIN_VALUE,
      -0.0,
      0.0,
      Number.MIN_VALUE,
      1.0,
      1e308,
      Number.POSITIVE_INFINITY,
      Number.NaN,
    ];
    for (let i = 0; i < ordered.length; i++) {
      expect(float64TotalCmp(ordered[i]!, ordered[i]!)).toBe(0);
      for (let j = i + 1; j < ordered.length; j++) {
        expect(float64TotalCmp(ordered[i]!, ordered[j]!)).toBe(-1);
        expect(Float64.totalCmp(ordered[j]!, ordered[i]!)).toBe(1);
      }
    }

    const buf = new ArrayBuffer(8);
    const view = new DataView(buf);
    view.setBigUint64(0, 0xfff8_0000_0000_0000n, true);
    const negQuietNaN = view.getFloat64(0, true);
    const negNaN = -Number.NaN;

    expect(float64TotalCmp(negNaN, Number.NaN)).toBe(0);
    expect(float64TotalCmp(negQuietNaN, Number.NaN)).toBe(0);
    expect(float64TotalCmp(negNaN, negQuietNaN)).toBe(0);
    expect(float64TotalCmp(negNaN, Number.NEGATIVE_INFINITY)).toBe(1);
    expect(float64TotalCmp(negQuietNaN, Number.NEGATIVE_INFINITY)).toBe(1);
    expect(float64TotalCmp(negQuietNaN, Number.POSITIVE_INFINITY)).toBe(1);
    expect(float64TotalCmp(Number.NEGATIVE_INFINITY, negQuietNaN)).toBe(-1);
  });
});

// =============================================================================
// 7. MathInt & MathDecimal(s) (Specification Arithmetic) & Safe Symbol Traps
// =============================================================================

describe("MathInt & MathDecimal(s) + Safe Diagnostics (SPEC §3.2 & §4.2)", () => {
  test("unbounded exact BigInt evaluation beyond 53-bit safe integers", () => {
    const a = MathInt.of(MAX_SAFE_INT);
    const b = MathInt.of(2);
    expect(MathInt.add(a, b).value).toBe(9_007_199_254_740_993n);
    expect(MathInt.mul(a, a).value).toBe(81_129_638_414_606_663_681_390_495_662_081n);

    expect(MathInt.div(MathInt.of(-7), MathInt.of(3)).value).toBe(-2n);
    expect(MathInt.divEuclid(MathInt.of(-7), MathInt.of(3)).value).toBe(-3n);
    expect(MathInt.remEuclid(MathInt.of(-7), MathInt.of(3)).value).toBe(2n);
    expectTrap(() => MathInt.div(a, MathInt.of(0)), "DivByZero");

    // Fail-closed MathInt.fromBigInt rejects non-bigints
    expectTrap(() => MathInt.fromBigInt(1.5 as unknown as bigint), "ContractTypeMismatch");
    expectTrap(() => MathInt.fromBigInt(Number.NaN as unknown as bigint), "ContractTypeMismatch");
  });

  test("strict type, scale, and domain separation + raw return from mulInt/mul/div/rescale", () => {
    const mInt = MathInt.of(100);
    const rawDec2 = MathDecimal.of(100, 2);
    const rawDec4 = MathDecimal.of(10000, 4);
    const usd = MathDecimal.parseLiteral("10.00d", 2, "Usd");
    const eur = MathDecimal.parseLiteral("10.00d", 2, "Eur");

    expectTrap(() => mathEq(mInt, rawDec2), "ContractTypeMismatch");
    expectTrap(() => MathInt.add(mInt, rawDec2 as unknown as MathInt), "ContractTypeMismatch");
    expectTrap(() => MathDecimal.add(rawDec2, mInt as unknown as MathDecimal), "ContractTypeMismatch");

    expectTrap(() => MathDecimal.add(rawDec2, rawDec4), "ScaleMismatch");
    expectTrap(() => MathDecimal.eq(rawDec2, rawDec4), "ScaleMismatch");
    expectTrap(() => mathEq(rawDec2, rawDec4), "ScaleMismatch");

    expectTrap(() => MathDecimal.add(usd, eur), "DomainMismatch");
    expectTrap(() => MathDecimal.eq(usd, eur), "DomainMismatch");
    expectTrap(() => MathDecimal.add(usd, rawDec2), "DomainMismatch");
    expectTrap(() => mathEq(usd, rawDec2), "DomainMismatch");

    // Per #8: mulInt, mul, div, rescale ALWAYS return raw un-domained MathDecimal
    expect(MathDecimal.mulInt(usd, MathInt.of(3, "Qty")).domain).toBeUndefined();
    expect(MathDecimal.mul(usd, rawDec4, 2, "HalfEven").domain).toBeUndefined();
    expect(MathDecimal.div(usd, rawDec2, 2, "HalfEven").domain).toBeUndefined();
    expect(MathDecimal.rescale(usd, 4, "HalfEven").domain).toBeUndefined();

    // Explicit narrowing via fromDecimal / asDomain works (and checks scale)
    expect(MathDecimal.fromDecimal(rawDec2, 2, "Usd").domain).toBe("Usd");
    expectTrap(() => MathDecimal.fromDecimal(rawDec4, 2, "Usd"), "ScaleMismatch");
    expect(MathDecimal.eq(usd.toRaw(), MathDecimal.of(1000, 2))).toBe(true);
    expect(MathDecimal.eq(rawDec2.asDomain("Usd"), MathDecimal.of(100, 2, "Usd"))).toBe(true);
  });

  test("invoice.tt exact contract evaluation in MathDecimal", () => {
    const unitPrice = MathDecimal.parseLiteral("1_000_000.00d", 2, "UnitPrice");
    const qty = MathInt.of(10_000, "Qty");
    const lineTotal = MathDecimal.fromDecimal(MathDecimal.mulInt(unitPrice, qty), 2, "InvoiceUsd");
    expect(lineTotal.format()).toBe("10000000000.00");

    const subtotal = MathDecimal.fromDecimal(
      MathDecimal.mulInt(lineTotal, MathInt.of(500)),
      2,
      "InvoiceUsd",
    );
    expect(subtotal.format()).toBe("5000000000000.00");

    const taxRate = MathDecimal.parseLiteral("0.3000d", 4, "TaxRate");
    const tax = MathDecimal.fromDecimal(
      MathDecimal.mul(subtotal, taxRate, 2, "HalfEven"),
      2,
      "InvoiceUsd",
    );
    expect(tax.format()).toBe("1500000000000.00");

    const grandTotal = MathDecimal.add(subtotal, tax);
    expect(grandTotal.format()).toBe("6500000000000.00");
    expect(MathDecimal.gte(tax, MathDecimal.parseLiteral("0.00d", 2, "InvoiceUsd"))).toBe(true);
    expect(MathDecimal.lte(tax, subtotal)).toBe(true);
  });

  test("Symbol() and hostile objects throw TautTrap, never raw TypeError", () => {
    const sym = Symbol("hostile");
    const badObj = {
      [Symbol.toPrimitive]() {
        throw new Error("should never be invoked");
      },
    };
    expectTrap(() => checkInt53(sym as unknown as number), "IntOverflow");
    expectTrap(() => checkInt53(badObj as unknown as number), "IntOverflow");
    expectTrap(() => checkInt32(sym as unknown as number), "Int32Overflow");
    expectTrap(() => finiteFloat(sym as unknown as number), "NonFiniteFloat");
    expectTrap(() => parseDecimal53Literal(sym as unknown as string), "InvalidDecimalLiteral");
    expectTrap(() => textAssertWellFormed(sym), "InvalidText");
    expectTrap(() => assertDenseArray(sym), "InvalidArray");
    expectTrap(() => assertDenseArray(badObj), "InvalidArray");
  });
});

// =============================================================================
// 8. Text & Array Primitives (SPEC §3.3)
// =============================================================================

describe("Text primitives (SPEC §3.3)", () => {
  test("assertWellFormed enforces typeof === 'string', rejects lone surrogates, and validates maxCodeUnits", () => {
    expect(textAssertWellFormed("")).toBe("");
    expect(textAssertWellFormed("hello")).toBe("hello");
    expect(textAssertWellFormed("\u{1F600}\u{10FFFF}")).toBe("\u{1F600}\u{10FFFF}");

    expectTrap(() => textAssertWellFormed(null), "InvalidText");
    expectTrap(() => textAssertWellFormed(undefined), "InvalidText");
    expectTrap(() => textAssertWellFormed(123), "InvalidText");
    expectTrap(() => textAssertWellFormed(new String("abc")), "InvalidText");
    expectTrap(
      () => textAssertWellFormed({ isWellFormed: () => true, length: 3 }),
      "InvalidText",
    );

    expectTrap(() => textAssertWellFormed("\uD800"), "InvalidText");
    expectTrap(() => textAssertWellFormed("\uDBFF"), "InvalidText");
    expectTrap(() => textAssertWellFormed("\uDC00"), "InvalidText");
    expectTrap(() => textAssertWellFormed("\uDFFF"), "InvalidText");
    expectTrap(() => textAssertWellFormed("a\uD800b"), "InvalidText");
    expectTrap(() => textAssertWellFormed("a\uDC00b"), "InvalidText");
    expectTrap(() => textAssertWellFormed("\uDC00\uD800"), "InvalidText");

    // O(1) pre-scan maxCodeUnits cap — fail-closed on NaN / negative / non-integer!
    expectTrap(() => textAssertWellFormed("abcdef", 5), "TextMaxLenExceeded");
    expect(textAssertWellFormed("abcde", 5)).toBe("abcde");
    expectTrap(() => textAssertWellFormed("abc", Number.NaN), "InvalidText");
    expectTrap(() => textAssertWellFormed("abc", -1), "InvalidText");
    expectTrap(() => textAssertWellFormed("abc", 2.5), "InvalidText");
    expectTrap(() => textAssertWellFormed("abc", Number.POSITIVE_INFINITY), "InvalidText");
  });

  test("isEmpty, utf16Len, utf8ByteLen (vs TextEncoder), scalarCount, and zero normalization", () => {
    const encoder = new TextEncoder();
    const samples: readonly [string, number, number][] = [
      ["", 0, 0],
      ["\u0000\u007F", 2, 2],
      ["\u0080\u07FF", 2, 2],
      ["\u0800\uD7FF\uE000\uFFFF", 4, 4],
      ["\u{10000}\u{1F600}\u{10FFFF}", 6, 3],
      ["e\u0301", 2, 2],
      ["\u00e9", 1, 1],
    ];

    for (const [s, expUtf16, expScalars] of samples) {
      expect(textIsEmpty(s)).toBe(s.length === 0);
      expect(textUtf16Len(s)).toBe(expUtf16);
      expect(textScalarCount(s)).toBe(expScalars);
      expect(textUtf8ByteLen(s)).toBe(encoder.encode(s).byteLength);
    }

    expect(textEq("e\u0301", "\u00e9")).toBe(false);
    expect(textConcat("a", "\u{1F600}")).toBe("a\u{1F600}");

    expectTrap(() => textUtf8ByteLen("x\uD800"), "InvalidText");
    expectTrap(() => textScalarCount("\uDC00x"), "InvalidText");
  });

  test("compareScalar exact Unicode code-point order defeats '\\u{10000}' < '\\uE000'", () => {
    expect(textCompareUtf16("\u{10000}", "\uE000")).toBe(-1);
    expect(textCompareUtf16("\uE000", "\u{10000}")).toBe(1);

    expect(textCompareScalar("\u{10000}", "\uE000")).toBe(1);
    expect(textCompareScalar("\uE000", "\u{10000}")).toBe(-1);
    expect(textCompareScalar("\u{10000}", "\uFFFF")).toBe(1);
    expect(textCompareScalar("prefix\u{10000}", "prefix\uE000")).toBe(1);

    const ascending = [
      "",
      "\u0000",
      "A",
      "a",
      "\u007F",
      "\u0080",
      "\uD7FF",
      "\uE000",
      "\uFFFF",
      "\u{10000}",
      "\u{1F600}",
      "\u{10FFFF}",
    ];
    for (let i = 0; i < ascending.length; i++) {
      expect(textCompareScalar(ascending[i]!, ascending[i]!)).toBe(0);
      for (let j = i + 1; j < ascending.length; j++) {
        expect(textCompareScalar(ascending[i]!, ascending[j]!)).toBe(-1);
        expect(Text.compareScalar(ascending[j]!, ascending[i]!)).toBe(1);
      }
    }

    expect(textCompareScalar("abc", "abcd")).toBe(-1);
    expect(textCompareScalar("abcd", "abc")).toBe(1);
    expectTrap(() => textCompareScalar("\uD800", "a"), "InvalidText");
    expectTrap(() => textCompareUtf16("a", "\uDC00"), "InvalidText");
  });
});

describe("Array primitives (SPEC §3.3)", () => {
  test("ARRAY_MAX_LEN = 2^32 - 1 push & concat boundary enforcement", () => {
    expect(ARRAY_MAX_LEN).toBe(4_294_967_295);

    expect(checkArrayPushLength(0)).toBe(1);
    expect(checkArrayPushLength(ARRAY_MAX_LEN - 1)).toBe(ARRAY_MAX_LEN);
    expectTrap(() => checkArrayPushLength(ARRAY_MAX_LEN), "ArrayMaxLenExceeded");

    expect(checkArrayConcatLength(ARRAY_MAX_LEN, 0)).toBe(ARRAY_MAX_LEN);
    expect(checkArrayConcatLength(0, ARRAY_MAX_LEN)).toBe(ARRAY_MAX_LEN);
    expect(checkArrayConcatLength(2_147_483_648, 2_147_483_647)).toBe(ARRAY_MAX_LEN);
    expectTrap(() => checkArrayConcatLength(ARRAY_MAX_LEN, 1), "ArrayMaxLenExceeded");
    expectTrap(() => checkArrayConcatLength(1, ARRAY_MAX_LEN), "ArrayMaxLenExceeded");
    expectTrap(() => checkArrayConcatLength(2_147_483_648, 2_147_483_648), "ArrayMaxLenExceeded");
    expectTrap(() => checkArrayConcatLength(ARRAY_MAX_LEN, ARRAY_MAX_LEN), "ArrayMaxLenExceeded");

    const maxLenArr: number[] = [];
    maxLenArr.length = ARRAY_MAX_LEN;
    expectTrap(() => arrayPush(maxLenArr, 1), "ArrayMaxLenExceeded");
    expectTrap(() => arrayConcat(maxLenArr, [1]), "ArrayMaxLenExceeded");
    expectTrap(() => arrayConcat([1], maxLenArr), "ArrayMaxLenExceeded");

    const halfA: number[] = [];
    halfA.length = 2_147_483_648;
    const halfB: number[] = [];
    halfB.length = 2_147_483_648;
    expectTrap(() => arrayConcat(halfA, halfB), "ArrayMaxLenExceeded");

    expectTrap(() => arrayConcat(maxLenArr, []), "SparseArray");
  });

  test("dense-array checks reject sparse arrays & non-arrays while accepting explicit undefined", () => {
    expect(assertDenseArray([1, 2, 3])).toEqual([1, 2, 3]);
    expect(assertDenseArray([undefined, null, 0])).toEqual([undefined, null, 0]);
    expect(arrayCopyDense([undefined])).toEqual([undefined]);

    expectTrap(() => assertDenseArray(new Array(3)), "SparseArray");
    // eslint-disable-next-line no-sparse-arrays
    expectTrap(() => assertDenseArray([1, , 3]), "SparseArray");
    const deleted = [1, 2, 3];
    delete deleted[1];
    expectTrap(() => assertDenseArray(deleted), "SparseArray");
    expectTrap(() => arrayPush(deleted, 4), "SparseArray");
    expectTrap(() => arrayConcat([1], deleted), "SparseArray");
    expectTrap(() => arrayGet(deleted, 1), "SparseArray");

    expectTrap(() => assertDenseArray({ 0: "a", length: 1 }), "InvalidArray");
    expectTrap(() => assertDenseArray(null), "InvalidArray");
    expectTrap(() => assertDenseArray("abc"), "InvalidArray");
    expectTrap(() => assertDenseArray(new Uint8Array(2)), "InvalidArray");
  });

  test("immutable operations, bounds checks, true #items ArrayBuilder encapsulation & sync-only arrayBuild", () => {
    const orig = [10, 20, 30];
    const pushed = arrayPush(orig, 40);
    expect(orig).toEqual([10, 20, 30]);
    expect(pushed).toEqual([10, 20, 30, 40]);

    const cat = arrayConcat([1, 2], [3, 4]);
    expect(cat).toEqual([1, 2, 3, 4]);

    expect(arrayLen(cat)).toBe(4);
    expect(arrayGet(cat, 2)).toBe(3);
    expectTrap(() => arrayGet(cat, -1), "IndexOutOfBounds");
    expectTrap(() => arrayGet(cat, 4), "IndexOutOfBounds");
    expectTrap(() => arrayGet(cat, 1.5), "IndexOutOfBounds");

    const updated = arraySet(orig, 1, 99);
    expect(orig).toEqual([10, 20, 30]);
    expect(updated).toEqual([10, 99, 30]);

    expect(arraySlice(cat, 1, 3)).toEqual([2, 3]);
    expectTrap(() => arraySlice(cat, 3, 2), "IndexOutOfBounds");
    expectTrap(() => arraySlice(cat, 0, 5), "IndexOutOfBounds");

    expect(arrayFold(cat, 0, (acc, x) => acc + x)).toBe(10);
    expect(arrayMap(cat, (x, i) => x * 10 + i)).toEqual([10, 21, 32, 43]);

    // True JS `#items` encapsulation: `(escaped as any).items` does not exist and builder detaches on finish
    let escaped: ArrayBuilder<number> | undefined;
    const built = arrayBuild<number>((b) => {
      escaped = b;
      b.push(1);
      b.push(2);
      expect(b.len).toBe(2);
    });
    expect(built).toEqual([1, 2]);
    expect((escaped as unknown as Record<string, unknown>)["items"]).toBeUndefined();
    expectTrap(() => escaped!.len, "BuilderFinished");
    expectTrap(() => escaped!.push(3), "BuilderFinished");
    expectTrap(() => escaped!.finish(), "BuilderFinished");

    // Seals on throw
    let escapedOnThrow: ArrayBuilder<number> | undefined;
    expect(() =>
      TautArray.build<number>((b) => {
        escapedOnThrow = b;
        b.push(1);
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expectTrap(() => escapedOnThrow!.push(2), "BuilderFinished");

    // Rejects async / thenable callbacks and seals builder immediately
    let escapedAsync: ArrayBuilder<number> | undefined;
    expectTrap(
      () =>
        arrayBuild<number>(((b: ArrayBuilder<number>) => {
          escapedAsync = b;
          b.push(1);
          return Promise.resolve();
        }) as unknown as (b: ArrayBuilder<number>) => void),
      "AsyncArrayBuildForbidden",
    );
    expectTrap(() => escapedAsync!.push(2), "BuilderFinished");

    expectTrap(
      () =>
        arrayBuild<number>(((b: ArrayBuilder<number>) => {
          b.push(1);
          return { then() {} };
        }) as unknown as (b: ArrayBuilder<number>) => void),
      "AsyncArrayBuildForbidden",
    );
  });

  test("single-read .length caching & hostile Proxy .length validation across all TautArray ops", () => {
    function makeCountingProxy(arr: number[]): { proxy: number[]; getReads: () => number } {
      let reads = 0;
      const proxy = new Proxy(arr, {
        get(target, prop, receiver) {
          if (prop === "length") reads++;
          return Reflect.get(target, prop, receiver);
        },
      });
      return { proxy, getReads: () => reads };
    }

    const pPush = makeCountingProxy([1, 2, 3]);
    expect(arrayPush(pPush.proxy, 4)).toEqual([1, 2, 3, 4]);
    expect(pPush.getReads()).toBe(1);

    const pSet = makeCountingProxy([1, 2, 3]);
    expect(arraySet(pSet.proxy, 1, 9)).toEqual([1, 9, 3]);
    expect(pSet.getReads()).toBe(1);

    const pCatA = makeCountingProxy([1, 2]);
    const pCatB = makeCountingProxy([3, 4]);
    expect(arrayConcat(pCatA.proxy, pCatB.proxy)).toEqual([1, 2, 3, 4]);
    expect(pCatA.getReads()).toBe(1);
    expect(pCatB.getReads()).toBe(1);

    const pSlice = makeCountingProxy([10, 20, 30, 40]);
    expect(arraySlice(pSlice.proxy, 1, 3)).toEqual([20, 30]);
    expect(pSlice.getReads()).toBe(1);

    const pFold = makeCountingProxy([1, 2, 3, 4]);
    expect(arrayFold(pFold.proxy, 0, (acc, x) => acc + x)).toBe(10);
    expect(pFold.getReads()).toBe(1);

    const pMap = makeCountingProxy([1, 2, 3, 4]);
    expect(arrayMap(pMap.proxy, (x) => x * 2)).toEqual([2, 4, 6, 8]);
    expect(pMap.getReads()).toBe(1);

    // Hostile Proxies returning bogus `.length` values MUST trap in every TautArray op
    const bogusLengths: readonly [unknown, string][] = [
      [Number.NaN, "InvalidArray"],
      [-1, "InvalidArray"],
      [1.5, "InvalidArray"],
      ["3", "InvalidArray"],
      [Number.POSITIVE_INFINITY, "InvalidArray"],
      [Symbol("len"), "InvalidArray"],
      [ARRAY_MAX_LEN + 1, "ArrayMaxLenExceeded"],
    ];

    for (const [badLen, expectedKind] of bogusLengths) {
      const hostile = new Proxy([10, 20, 30], {
        get(target, prop, receiver) {
          if (prop === "length") return badLen;
          return Reflect.get(target, prop, receiver);
        },
      });
      expectTrap(() => arrayLen(hostile), expectedKind);
      expectTrap(() => arrayGet(hostile, 0), expectedKind);
      expectTrap(() => arraySet(hostile, 0, 99), expectedKind);
      expectTrap(() => arrayPush(hostile, 40), expectedKind);
      expectTrap(() => arrayConcat(hostile, [1]), expectedKind);
      expectTrap(() => arrayConcat([1], hostile), expectedKind);
      expectTrap(() => arraySlice(hostile, 0, 1), expectedKind);
      expectTrap(() => arrayFold(hostile, 0, (acc, x) => acc + x), expectedKind);
      expectTrap(() => arrayMap(hostile, (x) => x), expectedKind);
      expectTrap(() => assertDenseArray(hostile), expectedKind);
      expectTrap(() => arrayCopyDense(hostile), expectedKind);
    }
  });
});
