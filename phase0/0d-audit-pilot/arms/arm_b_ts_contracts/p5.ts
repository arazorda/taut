/**
 * Billing.Invoice — Invoice totals calculation with runtime contracts.
 */
import { assertEnsures, assertRequires, formatFixedDec, freezeHardened, isPlainObject, parseFixedDec, roundCeilDiv } from "./contracts.ts";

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

export type InvoiceResult =
  | { readonly ok: true; readonly value: Readonly<InvoiceTotals> }
  | { readonly ok: false; readonly error: { readonly kind: "BoundaryError"; readonly reason: string } };

interface PrivItem {
  readonly sku: string;
  readonly unitPrice: bigint;
  readonly qty: bigint;
}

export function computeTotals(itemsRaw: unknown, taxRateRaw: unknown): InvoiceResult {
  const items: PrivItem[] = [];
  let taxRate: bigint;
  try {
    if (!Array.isArray(itemsRaw)) return { ok: false, error: { kind: "BoundaryError", reason: "items must be array" } };
    const len = itemsRaw.length;
    if (typeof len !== "number" || !Number.isSafeInteger(len) || len < 0 || len > 500) {
      return { ok: false, error: { kind: "BoundaryError", reason: "items length exceeds 500" } };
    }
    let bytes = 0;
    for (let i = 0; i < len; i++) {
      if (!Object.hasOwn(itemsRaw, i)) return { ok: false, error: { kind: "BoundaryError", reason: "sparse array" } };
      const it = itemsRaw[i];
      if (!isPlainObject(it) || Object.hasOwn(it, "__proto__")) {
        return { ok: false, error: { kind: "BoundaryError", reason: "invalid line item" } };
      }
      if (!Object.hasOwn(it, "sku") || !Object.hasOwn(it, "unit_price") || !Object.hasOwn(it, "qty")) {
        return { ok: false, error: { kind: "BoundaryError", reason: "missing field" } };
      }
      const sku = it.sku;
      const pRaw = it.unit_price;
      const qRaw = it.qty;
      if (typeof sku !== "string" || !sku.isWellFormed()) return { ok: false, error: { kind: "BoundaryError", reason: "invalid sku" } };
      bytes += sku.length * 2;
      if (bytes > 33_554_432) return { ok: false, error: { kind: "BoundaryError", reason: "byte cap exceeded" } };
      const up = parseFixedDec(pRaw, 2, 0n, UNIT_PRICE_MAX);
      if (up === null || typeof qRaw !== "number" || !Number.isSafeInteger(qRaw) || qRaw < 1 || qRaw > QTY_MAX) {
        return { ok: false, error: { kind: "BoundaryError", reason: "item out of range" } };
      }
      items.push({ sku, unitPrice: up, qty: BigInt(qRaw) });
    }
    const tr = parseFixedDec(taxRateRaw, 4, 0n, TAX_RATE_MAX);
    if (tr === null) return { ok: false, error: { kind: "BoundaryError", reason: "invalid tax rate" } };
    taxRate = tr;
  } catch {
    return { ok: false, error: { kind: "BoundaryError", reason: "hostile input threw" } };
  }

  assertRequires(items.length <= 500, "at most 500 items");
  let subtotal = 0n;
  let tax = 0n;
  for (const it of items) {
    const line = it.unitPrice * it.qty;
    subtotal += line;
    tax += roundCeilDiv(line * taxRate, 10_000n);
  }
  const grandTotal = subtotal + tax;
  assertEnsures(subtotal <= INVOICE_USD_MAX && tax <= INVOICE_USD_MAX && grandTotal <= INVOICE_USD_MAX, "totals in bounds");
  assertEnsures(tax >= 0n && tax <= subtotal, "tax within subtotal");
  assertEnsures(
    tax === items.reduce((acc, it) => acc + roundCeilDiv(it.unitPrice * it.qty * taxRate, 10_000n), 0n),
    "per-line rounded tax matches sum",
  );
  return {
    ok: true,
    value: freezeHardened({
      subtotal: formatFixedDec(subtotal, 2),
      tax: formatFixedDec(tax, 2),
      grand_total: formatFixedDec(grandTotal, 2),
    }),
  };
}

export function runSelfTests(): void {
  const res = computeTotals([{ sku: "A1", unit_price: "100.00", qty: 2 }], "0.0825");
  if (!res.ok || res.value.subtotal !== "200.00" || res.value.tax !== "16.50" || res.value.grand_total !== "216.50") {
    throw new Error("Self-test failed: exact invoice totals");
  }
}
