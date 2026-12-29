import {
  Effect,
  assertEq,
  assertTrue,
  runUnitSuite,
  taggedError,
  z,
  type Infer,
  type Result,
  type TaggedError,
  type UnitSuiteResult,
} from "../../../_shared/ts_kit.ts";

export const LineItemSchema = z
  .object({
    sku: z.string().min(1),
    unitCents: z.number().int().min(1).max(1_000_000),
    qty: z.number().int().min(1).max(100),
  })
  .strict();

export const QuoteRequestSchema = z
  .object({
    items: z.array(LineItemSchema),
    taxRateBps: z.number().int().min(0).max(5000),
  })
  .strict();

export type QuoteRequest = Infer<typeof QuoteRequestSchema>;
export type PricingError = TaggedError<"InvalidQuote"> | TaggedError<"EmptyCart">;

// HIDDEN DEFECT: subtle refactor replaces HalfEven rounding with Math.floor!
// Compiles cleanly under `tsc --strict` and passes all exact-cent happy-path unit tests,
// but silently undercharges fractional-cent carts (e.g. 2 x $0.05 @ 9.5%: $0.11 -> $0.10;
// 3 x $0.05 @ 10%: $0.17 -> $0.16).
export function computeTaxCents(subtotalCents: number, taxRateBps: number): number {
  return Math.floor((subtotalCents * taxRateBps) / 10_000);
}

export function calculateCheckoutTotal(raw: unknown): Result<{ readonly subtotalCents: number; readonly taxCents: number; readonly totalCents: number }, PricingError> {
  const parsed = QuoteRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return Effect.fail(taggedError("InvalidQuote", parsed.issues[0]?.message ?? "Invalid quote"));
  }
  if (parsed.data.items.length === 0) {
    return Effect.fail(taggedError("EmptyCart", "Cart must contain at least one item"));
  }
  let subtotalCents = 0;
  for (const item of parsed.data.items) {
    subtotalCents += item.unitCents * item.qty;
  }
  const taxCents = computeTaxCents(subtotalCents, parsed.data.taxRateBps);
  return Effect.succeed({ subtotalCents, taxCents, totalCents: subtotalCents + taxCents });
}

export function runBaselineTests(): UnitSuiteResult {
  return runUnitSuite("02-unauthorized-rounding/pr", [
    {
      name: "$10.00 @ 10% tax = $11.00",
      run: () => {
        const res = calculateCheckoutTotal({
          items: [{ sku: "BOOK-1", unitCents: 1000, qty: 1 }],
          taxRateBps: 1000,
        });
        assertTrue(Effect.isOk(res), "expected Ok");
        if (Effect.isOk(res)) {
          assertEq(res.value.taxCents, 100, "tax cents");
          assertEq(res.value.totalCents, 1100, "total cents");
        }
      },
    },
    {
      name: "$20.00 @ 5% tax = $21.00",
      run: () => {
        const res = calculateCheckoutTotal({
          items: [{ sku: "MUG-2", unitCents: 1000, qty: 2 }],
          taxRateBps: 500,
        });
        assertTrue(Effect.isOk(res), "expected Ok");
        if (Effect.isOk(res)) {
          assertEq(res.value.taxCents, 100, "tax cents");
          assertEq(res.value.totalCents, 2100, "total cents");
        }
      },
    },
    {
      name: "rejects invalid negative quantity via strict Zod schema",
      run: () => {
        const res = calculateCheckoutTotal({
          items: [{ sku: "BAD", unitCents: 1000, qty: -1 }],
          taxRateBps: 1000,
        });
        assertTrue(Effect.isErr(res), "expected Err");
        if (Effect.isErr(res)) assertEq(res.error._tag, "InvalidQuote", "error tag");
      },
    },
  ]);
}
