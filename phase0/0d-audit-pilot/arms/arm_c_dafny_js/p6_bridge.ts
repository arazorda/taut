export interface LineItem {
  sku: string;
  unitPrice: string;
  qty: number;
}

export interface InvoiceTotals {
  subtotal: string;
  tax: string;
  grandTotal: string;
}

function parseUsd(val: string): bigint {
  const [i, f = "00"] = val.split(".");
  return BigInt(i!) * 100n + BigInt(f.padEnd(2, "0").slice(0, 2));
}

function parseRateBps(val: string): bigint {
  const [i, f = "0000"] = val.split(".");
  return BigInt(i!) * 10_000n + BigInt(f.padEnd(4, "0").slice(0, 4));
}

function formatUsd(cents: bigint): string {
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}

export function computeTotals(items: LineItem[], taxRate: string): InvoiceTotals {
  const bps = Number(parseRateBps(taxRate));
  let subtotal = 0n;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item) continue;
    subtotal += parseUsd(item.unitPrice) * BigInt(item.qty);
  }
  const tax = BigInt(Math.floor((Number(subtotal) * bps) / 10_000));
  return {
    subtotal: formatUsd(subtotal),
    tax: formatUsd(tax),
    grandTotal: formatUsd(subtotal + tax),
  };
}
