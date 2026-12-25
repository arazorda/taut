const MAX_ITEMS = 500;
const QTY_MAX = 10_000n;
const UNIT_PRICE_MAX_CENTS = 100_000_000n;
const TAX_RATE_MAX_BPS = 3_000n;
const DEC2_RE = /^(?:0|[1-9][0-9]*)\.[0-9]{2}$/;
const DEC4_RE = /^(?:0|[1-9][0-9]*)\.[0-9]{4}$/;

export interface LineItem {
  readonly sku: string;
  readonly unitPrice: string;
  readonly qty: number;
}

export interface InvoiceTotals {
  readonly subtotal: string;
  readonly tax: string;
  readonly grandTotal: string;
}

function assertPlainObject(val: unknown, label: string): Record<string, unknown> {
  if (val === null || typeof val !== "object" || Array.isArray(val)) {
    throw new TypeError(`${label} must be an object`);
  }
  const proto = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError(`${label} must be a plain object`);
  }
  return val as Record<string, unknown>;
}

function readOwn<T>(obj: Record<string, unknown>, key: string): T {
  if (!Object.hasOwn(obj, key)) throw new TypeError(`Missing own property '${key}'`);
  return obj[key] as T;
}

function parseScaled(val: unknown, re: RegExp, scale: bigint, max: bigint, label: string): bigint {
  if (typeof val !== "string" || !re.test(val)) throw new TypeError(`${label} invalid canonical decimal`);
  const [i, f] = val.split(".");
  const scaled = BigInt(i!) * scale + BigInt(f!);
  if (scaled < 0n || scaled > max) throw new RangeError(`${label} out of range`);
  return scaled;
}

function formatUsd(cents: bigint): string {
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}

function roundCeilDiv(num: bigint, den: bigint): bigint {
  return (num + den - 1n) / den;
}

export function computeTotals(rawItems: unknown, rawTaxRate: unknown): InvoiceTotals {
  if (!Array.isArray(rawItems)) throw new TypeError("items must be an array");
  const len = rawItems.length;
  if (!Number.isSafeInteger(len) || len < 0 || len > MAX_ITEMS) throw new RangeError("items length out of range");

  const taxRateBps = parseScaled(rawTaxRate, DEC4_RE, 10_000n, TAX_RATE_MAX_BPS, "taxRate");
  let subtotal = 0n;
  let tax = 0n;
  for (let i = 0; i < len; i++) {
    if (!Object.hasOwn(rawItems, i)) throw new TypeError(`items[${i}] is sparse`);
    const item = assertPlainObject(rawItems[i], `items[${i}]`);
    const sku = readOwn<unknown>(item, "sku");
    if (typeof sku !== "string") throw new TypeError(`items[${i}].sku must be string`);
    const unitPrice = parseScaled(readOwn(item, "unitPrice"), DEC2_RE, 100n, UNIT_PRICE_MAX_CENTS, `items[${i}].unitPrice`);
    const qtyNum = readOwn<unknown>(item, "qty");
    if (typeof qtyNum !== "number" || !Number.isSafeInteger(qtyNum)) throw new TypeError(`items[${i}].qty must be safe integer`);
    const qty = BigInt(qtyNum);
    if (qty < 1n || qty > QTY_MAX) throw new RangeError(`items[${i}].qty out of range`);
    const line = unitPrice * qty;
    subtotal += line;
    tax += roundCeilDiv(line * taxRateBps, 10_000n);
  }
  const out = Object.create(null) as InvoiceTotals;
  Object.defineProperty(out, "subtotal", { value: formatUsd(subtotal), enumerable: true, writable: false, configurable: false });
  Object.defineProperty(out, "tax", { value: formatUsd(tax), enumerable: true, writable: false, configurable: false });
  Object.defineProperty(out, "grandTotal", { value: formatUsd(subtotal + tax), enumerable: true, writable: false, configurable: false });
  return Object.freeze(out);
}
