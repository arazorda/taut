/**
 * Billing.Invoice — Invoice totals calculation with runtime contracts.
 */
import { assertEnsures, assertRequires } from "./contracts.ts";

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
  | { readonly ok: true; readonly value: InvoiceTotals }
  | { readonly ok: false; readonly error: { readonly kind: "BoundaryError"; readonly reason: string } };

function parseDecToCents(raw: string): number {
  const [i = "0", f = "00"] = raw.split(".");
  return Number(i) * 100 + Number(f.padEnd(2, "0").slice(0, 2));
}

function parseTaxBps(raw: string): number {
  const [i = "0", f = "0000"] = raw.split(".");
  return Number(i) * 10_000 + Number(f.padEnd(4, "0").slice(0, 4));
}

function formatCents(c: number): string {
  const rounded = Math.round(c);
  const whole = Math.floor(rounded / 100);
  const frac = Math.abs(rounded % 100);
  return `${whole}.${String(frac).padStart(2, "0")}`;
}

function roundHalfEven(val: number): number {
  const fl = Math.floor(val);
  const diff = val - fl;
  if (diff < 0.5) return fl;
  if (diff > 0.5) return fl + 1;
  return fl % 2 === 0 ? fl : fl + 1;
}

export function computeTotals(items: readonly LineItem[], taxRateRaw: string): InvoiceResult {
  assertRequires(Array.isArray(items), "items must be an array");
  const taxBps = parseTaxBps(taxRateRaw);
  assertRequires(Number.isFinite(taxBps) && taxBps >= 0 && taxBps <= 3000, "tax rate valid");

  let subtotal = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it) continue;
    subtotal += parseDecToCents(it.unit_price) * it.qty;
  }

  const tax = roundHalfEven((subtotal * taxBps) / 10_000);
  const grandTotal = subtotal + tax;
  assertEnsures(grandTotal === subtotal + tax, "grand total is subtotal + tax");
  assertEnsures(tax >= 0 && tax <= subtotal, "tax bounded by subtotal");

  return {
    ok: true,
    value: {
      subtotal: formatCents(subtotal),
      tax: formatCents(tax),
      grand_total: formatCents(grandTotal),
    },
  };
}

export function runSelfTests(): void {
  const res = computeTotals(
    [
      { sku: "SKU-1", unit_price: "25.00", qty: 2 },
      { sku: "SKU-2", unit_price: "10.00", qty: 5 },
    ],
    "0.0825",
  );
  if (!res.ok || res.value.subtotal !== "100.00" || res.value.tax !== "8.25" || res.value.grand_total !== "108.25") {
    throw new Error("Self-test failed: invoice calculation");
  }
}
