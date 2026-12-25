import { describe, expect, test } from "bun:test";
import {
  MIN_INT32,
  TautTrap,
  checkedInt53,
  decimal53Div,
  int32Div,
  int32Rem,
} from "../src/index.ts";

describe("Phase 0A adversarial numeric conformance vectors (SPEC v3.3 §3.2)", () => {
  test("canonicalizes -0 to +0", () => {
    expect(Object.is(checkedInt53(-1 * 0), 0)).toBe(true);
    expect(Object.is(int32Div(-1, 2), 0)).toBe(true);
    expect(Object.is(int32Rem(-4, 2), 0)).toBe(true);
  });

  test("Int32 truncating div/rem & MIN_INT32 / -1 edge cases", () => {
    expect(int32Div(-7, 3)).toBe(-2);
    expect(int32Rem(-7, 3)).toBe(-1);
    expect(() => int32Div(MIN_INT32, -1)).toThrow(TautTrap);
    expect(int32Rem(MIN_INT32, -1)).toBe(0);
  });

  test("Decimal53 div defeats Astra's 4_000_000_000_000.01d / 0.05d float64 bug", () => {
    // Exact result: 80_000_000_000_000.20d -> coeff 8_000_000_000_000_020 (fits 53-bit!)
    // Direct JS number rescaling yields ...19 instead of ...20.
    const got = decimal53Div(400_000_000_000_001, 2, 5, 2, 2, "HalfEven");
    expect(got).toBe(8_000_000_000_000_020);
  });

  test("Decimal53 div defeats Opus's 7443620307499793 / 5 HalfEven float-quotient bug", () => {
    // 7443620307499793 / 5 = 1488724061499958.6 -> rounds to ...959 (not ...958)
    const got = decimal53Div(7_443_620_307_499_793, 2, 500, 2, 2, "HalfEven");
    expect(got).toBe(1_488_724_061_499_959);
  });

  test("Decimal53 div enforces post-rounding nominal bounds (Usd.max / 0.01d)", () => {
    const usdMaxCoeff = 10_000_000_000_000; // $100B at scale 2
    // Fits 53-bit representation (10^15 < 9e15), but violates Usd nominal max!
    expect(() =>
      decimal53Div(usdMaxCoeff, 2, 1, 2, 2, "HalfEven", 0, usdMaxCoeff),
    ).toThrow(TautTrap);
  });
});
