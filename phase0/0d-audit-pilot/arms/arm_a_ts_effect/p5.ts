/**
 * Billing.Invoice — Invoice totals calculation service (Effect-style TypeScript).
 */
import { BoundaryHelpers, Effect, type TaggedError } from "./effect.ts";

const UNIT_PRICE_MAX = 100_000_000n;
const QTY_MAX = 10_000;
const TAX_RATE_MAX = 3_000n;
const INVOICE_USD_MAX = 1_000_000_000_000_000n;

export interface LineItem {
  readonly sku: string;
  readonly unit_price: string;
  readonly qty: number;
}

export interface InvoiceTotals {
  readonly subtotal: string;
  readonly tax: string;
  readonly grand_total: string;
}

export interface BoundaryError extends TaggedError<"BoundaryError"> { readonly reason: string }

interface PrivItem {
  readonly sku: string;
  readonly unitPrice: bigint;
  readonly qty: bigint;
}

export function computeTotals(itemsRaw: unknown, taxRateRaw: unknown): Effect<Readonly<InvoiceTotals>, BoundaryError> {
  const items: PrivItem[] = [];
  let taxRate: bigint | null;
  try {
    if (!Array.isArray(itemsRaw)) {
      return Effect.fail({ _tag: "BoundaryError", reason: "items must be an array" });
    }
    const len = itemsRaw.length;
    if (typeof len !== "number" || !Number.isSafeInteger(len) || len < 0 || len > 500) {
      return Effect.fail({ _tag: "BoundaryError", reason: "items length exceeds 500" });
    }
    let bytes = 0;
    for (let i = 0; i < len; i++) {
      if (!Object.hasOwn(itemsRaw, i)) {
        return Effect.fail({ _tag: "BoundaryError", reason: "Sparse array rejected" });
      }
      const it = itemsRaw[i];
      if (!BoundaryHelpers.isPlainObject(it) || Object.hasOwn(it, "__proto__")) {
        return Effect.fail({ _tag: "BoundaryError", reason: "Invalid LineItem" });
      }
      if (!Object.hasOwn(it, "sku") || !Object.hasOwn(it, "unit_price") || !Object.hasOwn(it, "qty")) {
        return Effect.fail({ _tag: "BoundaryError", reason: "Missing field in LineItem" });
      }
      const sku = it.sku;
      const priceRaw = it.unit_price;
      const qtyRaw = it.qty;
      if (typeof sku !== "string" || !sku.isWellFormed()) {
        return Effect.fail({ _tag: "BoundaryError", reason: "Invalid sku" });
      }
      bytes += sku.length * 2;
      if (bytes > 33_554_432) {
        return Effect.fail({ _tag: "BoundaryError", reason: "Byte budget exceeded" });
      }
      const unitPrice = BoundaryHelpers.parseFixedDec(priceRaw, 2, 0n, UNIT_PRICE_MAX);
      if (unitPrice === null || typeof qtyRaw !== "number" || !Number.isSafeInteger(qtyRaw) || qtyRaw < 1 || qtyRaw > QTY_MAX) {
        return Effect.fail({ _tag: "BoundaryError", reason: "LineItem field out of range" });
      }
      items.push({ sku, unitPrice, qty: BigInt(qtyRaw) });
    }
    taxRate = BoundaryHelpers.parseFixedDec(taxRateRaw, 4, 0n, TAX_RATE_MAX);
    if (taxRate === null) {
      return Effect.fail({ _tag: "BoundaryError", reason: "Invalid tax_rate" });
    }
  } catch {
    return Effect.fail({ _tag: "BoundaryError", reason: "Hostile input threw during decode" });
  }

  let subtotal = 0n;
  let tax = 0n;
  for (const item of items) {
    const line = item.unitPrice * item.qty;
    subtotal += line;
    tax += BoundaryHelpers.roundCeilDiv(line * taxRate, 10_000n);
  }
  const grandTotal = subtotal + tax;
  if (subtotal > INVOICE_USD_MAX || tax > INVOICE_USD_MAX || grandTotal > INVOICE_USD_MAX) {
    return Effect.fail({ _tag: "BoundaryError", reason: "Invoice total exceeds maximum" });
  }
  return Effect.succeed(
    BoundaryHelpers.freezeHardened({
      subtotal: BoundaryHelpers.formatFixedDec(subtotal, 2),
      tax: BoundaryHelpers.formatFixedDec(tax, 2),
      grand_total: BoundaryHelpers.formatFixedDec(grandTotal, 2),
    }),
  );
}

export function runSelfTests(): void {
  const res = Effect.runEither(computeTotals([{ sku: "A1", unit_price: "100.00", qty: 2 }], "0.0825"));
  if (!res.ok || res.value.subtotal !== "200.00" || res.value.tax !== "16.50" || res.value.grand_total !== "216.50") {
    throw new Error("Self-test failed: exact invoice totals");
  }
}
