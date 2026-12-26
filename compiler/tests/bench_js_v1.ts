/**
 * Taut Phase 1 — V8 (Node v26+) & JSC (Bun 1.4+) Fair Isolated Benchmark Suite
 * (`bench_js_v1.ts`)
 *
 * Compares native Blood `tautc build --js` emitted ESM modules against the exact
 * hand-written exact-arithmetic validated JS baselines from frozen
 * `phase0/0c-js-bench/bench/run_bench.mjs`:
 *   - All 3 flagship cores: `Billing.Ledger`, `Inventory.Reserve`, `Billing.Invoice`
 *   - Both `{facade, internal}` modes (6 workloads per engine = 12 total across Node + Bun)
 *   - One fresh isolated child process per workload (eliminating cross-workload GC/JIT noise)
 *   - 64-entry varied input ring-buffer pools (`pool[i & 63]`)
 *   - 5 interleaved alternating pairs per workload, median paired ratio
 *   - Gate: ALL 12/12 <= 2.00x (also prints `facade <= 1.25x` Phase 0C stretch note)
 *
 * Usage:
 *   node compiler/tests/bench_js_v1.ts <path-to-tautc>
 *   bun run compiler/tests/bench_js_v1.ts <path-to-tautc>
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const THIS_FILE = fileURLToPath(import.meta.url);
const THIS_DIR = dirname(THIS_FILE);
const REPO_ROOT = resolve(THIS_DIR, "../..");
const CORES_DIR = resolve(REPO_ROOT, "phase0/0b-verify/cores");

const RATIO_GATE = 2.0;
const FACADE_STRETCH = 1.25;
const PAIRS = 5;

// =============================================================================
// Core Sources & In-Module Internal-Fast-Path Batch Harnesses
// =============================================================================

const ledgerSrc = readFileSync(join(CORES_DIR, "ledger.tt"), "utf8");
const inventorySrc = readFileSync(join(CORES_DIR, "inventory.tt"), "utf8");
const invoiceSrc = readFileSync(join(CORES_DIR, "invoice.tt"), "utf8");

const ledgerBatchSrc = `${ledgerSrc}

fn bench_loop(n: Int, from: Account, to: Account, amount: Usd) -> (Account, Account)
  fails TransferError
  uses {}
  decreases n
= {
  if n == 0 {
    (from, to)
  } else {
    let (f1, t1) = transfer(from: from, to: to, amount: amount)?
    let (f2, t2) = transfer(from: t1, to: f1, amount: amount)?
    bench_loop(n: n - 1, from: t2, to: f2, amount: amount)?
  }
}

pub export fn bench_internal(n: Int, from: Account, to: Account, amount: Usd) -> (Account, Account)
  fails TransferError
  uses {}
  requires n >= 0 && amount > 0.00d
= {
  bench_loop(n: n, from: from, to: to, amount: amount)?
}
`;

const inventoryBatchSrc = `${inventorySrc}

fn bench_loop(n: Int, row: StockRow, qty: Units) -> StockRow
  fails ReserveError
  uses {}
  decreases n
= {
  if n == 0 {
    row
  } else {
    let next = reserve(row: row, expected_version: row.version, qty: qty)?
    bench_loop(n: n - 1, row: next, qty: qty)?
  }
}

pub export fn bench_internal(n: Int, row: StockRow, qty: Units) -> StockRow
  fails ReserveError
  uses {}
  requires n >= 0 && qty > 0
= {
  bench_loop(n: n, row: row, qty: qty)?
}
`;

const invoiceBatchSrc = `${invoiceSrc}

fn bench_loop(n: Int, items: Array(LineItem), tax_rate: TaxRate, acc: InvoiceTotals) -> InvoiceTotals
  uses {}
  decreases n
= {
  if n == 0 {
    acc
  } else {
    let cur = compute_totals(items: items, tax_rate: tax_rate)
    bench_loop(n: n - 1, items: items, tax_rate: tax_rate, acc: cur)
  }
}

pub export fn bench_internal(n: Int, items: Array(LineItem), tax_rate: TaxRate) -> InvoiceTotals
  uses {}
  requires n >= 0 && Array.len(items) <= 500
= {
  let init = InvoiceTotals { subtotal: 0.00d, tax: 0.00d, grand_total: 0.00d }
  bench_loop(n: n, items: items, tax_rate: tax_rate, acc: init)
}
`;

// =============================================================================
// Hand-Written Exact-Arithmetic Validated JS Baselines (from Phase 0C)
// =============================================================================

const ZERO_PAD = ["", "0", "00", "000", "0000", "00000", "000000"];

function handFmtDec(c: number, scale: number): string {
  const neg = c < 0;
  const s = "" + (neg ? -c : c);
  const len = s.length;
  if (len <= scale) return (neg ? "-0." : "0.") + ZERO_PAD[scale - len] + s;
  const split = len - scale;
  return (neg ? "-" : "") + s.slice(0, split) + "." + s.slice(split);
}

function handParseDec53(raw: unknown, scale: number, min: number, max: number): number | null {
  if (typeof raw !== "string" || raw.length > 24) return null;
  const len = raw.length;
  let i = 0;
  let neg = false;
  if (i < len && raw.charCodeAt(i) === 45) {
    neg = true;
    i++;
  }
  const intStart = i;
  let acc = 0;
  let sig = 0;
  while (i < len) {
    const c = raw.charCodeAt(i);
    if (c === 46) break;
    if (c < 48 || c > 57) return null;
    const d = c - 48;
    if (sig === 0 && d === 0) {
      if (i > intStart) return null;
    } else {
      if (i === intStart + 1 && raw.charCodeAt(intStart) === 48) return null;
      sig++;
      if (sig > 16 || (sig === 16 && (acc > 900719925474099 || (acc === 900719925474099 && d > 1)))) {
        return null;
      }
      acc = acc * 10 + d;
    }
    i++;
  }
  if (i === intStart || i >= len || raw.charCodeAt(i) !== 46) return null;
  i++;
  if (len - i !== scale) return null;
  while (i < len) {
    const c = raw.charCodeAt(i);
    if (c < 48 || c > 57) return null;
    const d = c - 48;
    if (sig > 0 || d !== 0) {
      sig++;
      if (sig > 16 || (sig === 16 && (acc > 900719925474099 || (acc === 900719925474099 && d > 1)))) {
        return null;
      }
      acc = acc * 10 + d;
    }
    i++;
  }
  const v = neg && acc !== 0 ? -acc : acc;
  if (v < min || v > max) return null;
  return v;
}

function handRoundHalfEvenDiv(n: number, d: number): number {
  const r = n % d;
  const q = (n - r) / d;
  if (r === 0) return q + 0;
  const absR = r < 0 ? -r : r;
  const other = d - absR;
  if (absR < other) return q + 0;
  if (absR > other) return (r > 0 ? q + 1 : q - 1) + 0;
  return (q % 2 === 0 ? q : r > 0 ? q + 1 : q - 1) + 0;
}

function handRoundHalfEvenBig(n: bigint, d: bigint): bigint {
  const q = n / d;
  const r = n % d;
  if (r === 0n) return q;
  const absR = r < 0n ? -r : r;
  const other = d - absR;
  if (absR < other) return q;
  if (absR > other) return r > 0n ? q + 1n : q - 1n;
  return q % 2n === 0n ? q : r > 0n ? q + 1n : q - 1n;
}

const USD_MAX = 10_000_000_000_000;
const UNITS_MAX = 2_147_483_647;
const INVOICE_MAX = 1_000_000_000_000_000;
const TAX_RATE_MAX = 10_000;

interface HandAcc { id: string; balance: number; frozen: boolean }
function handTransferRaw(from: HandAcc, to: HandAcc, amount: number): HandAcc[] | { fail: string; id?: string } {
  if (from.id === to.id) return { fail: "SameAccount" };
  if (from.frozen) return { fail: "AccountFrozen", id: from.id };
  if (to.frozen) return { fail: "AccountFrozen", id: to.id };
  if (from.balance < amount) return { fail: "InsufficientFunds" };
  if (to.balance > USD_MAX - amount) return { fail: "BalanceLimitExceeded" };
  return [
    { id: from.id, balance: from.balance - amount, frozen: from.frozen },
    { id: to.id, balance: to.balance + amount, frozen: to.frozen },
  ];
}

function handTransferValidated(from: any, to: any, amount: unknown) {
  let fId: string, fBal: number | null, fFrz: boolean, tId: string, tBal: number | null, tFrz: boolean, amt: number | null;
  try {
    if (
      typeof from !== "object" || from === null || Array.isArray(from) ||
      Object.hasOwn(from, "__proto__") ||
      !Object.hasOwn(from, "id") || !Object.hasOwn(from, "balance") || !Object.hasOwn(from, "frozen")
    ) {
      return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.TypeMismatch" }) });
    }
    fId = from.id;
    const fBalRaw = from.balance;
    fFrz = from.frozen;
    if (typeof fId !== "string" || fId.length === 0 || fId.length > 16_777_216 || !fId.isWellFormed()) {
      return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.InvalidUtf16" }) });
    }
    fBal = handParseDec53(fBalRaw, 2, 0, USD_MAX);
    if (fBal === null || typeof fFrz !== "boolean") {
      return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.InvalidDecimal" }) });
    }
    if (
      typeof to !== "object" || to === null || Array.isArray(to) ||
      Object.hasOwn(to, "__proto__") ||
      !Object.hasOwn(to, "id") || !Object.hasOwn(to, "balance") || !Object.hasOwn(to, "frozen")
    ) {
      return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.TypeMismatch" }) });
    }
    tId = to.id;
    const tBalRaw = to.balance;
    tFrz = to.frozen;
    if (typeof tId !== "string" || tId.length === 0 || tId.length > 16_777_216 || !tId.isWellFormed()) {
      return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.InvalidUtf16" }) });
    }
    tBal = handParseDec53(tBalRaw, 2, 0, USD_MAX);
    if (tBal === null || typeof tFrz !== "boolean") {
      return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.InvalidDecimal" }) });
    }
    amt = handParseDec53(amount, 2, 0, USD_MAX);
    if (amt === null) {
      return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.InvalidDecimal" }) });
    }
  } catch {
    return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.TypeMismatch" }) });
  }
  if (amt <= 0) {
    return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.PreconditionViolation" }) });
  }
  const res = handTransferRaw({ id: fId, balance: fBal, frozen: fFrz }, { id: tId, balance: tBal, frozen: tFrz }, amt);
  if (!Array.isArray(res)) {
    return Object.freeze({ ok: false, error: Object.freeze({ kind: `Billing.Ledger.TransferError.${res.fail}` }) });
  }
  return Object.freeze({
    ok: true,
    value: Object.freeze([
      Object.freeze({ id: res[0]!.id, balance: handFmtDec(res[0]!.balance, 2), frozen: res[0]!.frozen }),
      Object.freeze({ id: res[1]!.id, balance: handFmtDec(res[1]!.balance, 2), frozen: res[1]!.frozen }),
    ]),
  });
}

function handTransferInternalBatch(n: number, from: HandAcc, to: HandAcc, amount: number) {
  let f = from;
  let t = to;
  for (let i = 0; i < n; i++) {
    const r1 = handTransferRaw(f, t, amount) as HandAcc[];
    const r2 = handTransferRaw(r1[1]!, r1[0]!, amount) as HandAcc[];
    f = r2[1]!;
    t = r2[0]!;
  }
  return [f, t];
}

interface HandRow { available: number; reserved: number; version: number }
function handReserveRaw(row: HandRow, expectedVersion: number, qty: number): HandRow | { fail: string } {
  if (row.version !== expectedVersion) return { fail: "VersionConflict" };
  if (row.available < qty) return { fail: "InsufficientStock" };
  if (row.version === UNITS_MAX) return { fail: "VersionLimitExceeded" };
  return { available: row.available - qty, reserved: row.reserved + qty, version: row.version + 1 };
}

function handReserveValidated(row: any, expectedVersion: unknown, qty: unknown) {
  let av: number, rs: number, vr: number;
  try {
    if (
      typeof row !== "object" || row === null || Array.isArray(row) ||
      Object.hasOwn(row, "__proto__") ||
      !Object.hasOwn(row, "available") || !Object.hasOwn(row, "reserved") || !Object.hasOwn(row, "version")
    ) {
      return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.TypeMismatch" }) });
    }
    av = row.available;
    rs = row.reserved;
    vr = row.version;
    if (
      typeof av !== "number" || (av | 0) !== av || av < 0 ||
      typeof rs !== "number" || (rs | 0) !== rs || rs < 0 ||
      typeof vr !== "number" || (vr | 0) !== vr || vr < 0 ||
      av + rs > UNITS_MAX
    ) {
      return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.RangeError" }) });
    }
    if (
      typeof expectedVersion !== "number" || (expectedVersion | 0) !== expectedVersion || expectedVersion < 0 ||
      typeof qty !== "number" || (qty | 0) !== qty || qty <= 0
    ) {
      return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.PreconditionViolation" }) });
    }
  } catch {
    return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.TypeMismatch" }) });
  }
  const res = handReserveRaw({ available: av, reserved: rs, version: vr }, expectedVersion as number, qty as number);
  if ("fail" in res) {
    return Object.freeze({ ok: false, error: Object.freeze({ kind: `Inventory.Reserve.ReserveError.${res.fail}` }) });
  }
  return Object.freeze({ ok: true, value: Object.freeze(res) });
}

function handReserveInternalBatch(n: number, row: HandRow, qty: number) {
  let cur = row;
  for (let i = 0; i < n; i++) cur = handReserveRaw(cur, cur.version, qty) as HandRow;
  return cur;
}

interface HandLine { sku: string; unit_price: number; qty: number }
function handInvoiceRaw(items: HandLine[], taxRate: number) {
  let sub = 0;
  for (let i = 0, n = items.length; i < n; i++) {
    const it = items[i]!;
    sub += it.unit_price * it.qty;
    if (sub > INVOICE_MAX) throw new RangeError("InvoiceUsd overflow");
  }
  const prod = sub * taxRate;
  const tax =
    prod >= -9_007_199_254_740_991 && prod <= 9_007_199_254_740_991
      ? handRoundHalfEvenDiv(prod, 10_000)
      : Number(handRoundHalfEvenBig(BigInt(sub) * BigInt(taxRate), 10_000n));
  const grand = sub + tax;
  if (grand > INVOICE_MAX) throw new RangeError("InvoiceUsd overflow");
  return { subtotal: sub, tax, grand_total: grand };
}

function handInvoiceValidated(items: any, taxRateRaw: unknown) {
  const priv: HandLine[] = [];
  let taxRate: number | null;
  try {
    if (!Array.isArray(items) || items.length > 500) {
      return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.PreconditionViolation" }) });
    }
    let bytes = 0;
    for (let i = 0, n = items.length; i < n; i++) {
      if (!Object.hasOwn(items, i)) return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.SparseArray" }) });
      const it = items[i];
      if (
        typeof it !== "object" || it === null || Array.isArray(it) ||
        Object.hasOwn(it, "__proto__") ||
        !Object.hasOwn(it, "sku") || !Object.hasOwn(it, "unit_price") || !Object.hasOwn(it, "qty")
      ) {
        return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.TypeMismatch" }) });
      }
      const sku = it.sku;
      const upRaw = it.unit_price;
      const qty = it.qty;
      if (typeof sku !== "string" || sku.length === 0 || !sku.isWellFormed()) {
        return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.InvalidUtf16" }) });
      }
      bytes += sku.length * 2;
      if (bytes > 33_554_432) return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.ByteLimitExceeded" }) });
      const up = handParseDec53(upRaw, 2, 0, INVOICE_MAX);
      if (up === null || typeof qty !== "number" || (qty | 0) !== qty || qty < 1 || qty > 100_000) {
        return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.RangeError" }) });
      }
      priv.push({ sku, unit_price: up, qty });
    }
    taxRate = handParseDec53(taxRateRaw, 4, 0, TAX_RATE_MAX);
    if (taxRate === null) return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.InvalidDecimal" }) });
  } catch {
    return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.TypeMismatch" }) });
  }
  const res = handInvoiceRaw(priv, taxRate);
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      subtotal: handFmtDec(res.subtotal, 2),
      tax: handFmtDec(res.tax, 2),
      grand_total: handFmtDec(res.grand_total, 2),
    }),
  });
}

function handInvoiceInternalBatch(n: number, items: HandLine[], taxRate: number) {
  let acc = { subtotal: 0, tax: 0, grand_total: 0 };
  for (let i = 0; i < n; i++) acc = handInvoiceRaw(items, taxRate);
  return acc;
}

// =============================================================================
// Varied 64-Entry Input Ring-Buffer Pools
// =============================================================================

const POOL = 64;
const fromPool = Array.from({ length: POOL }, (_, i) => ({
  id: `acct-from-${String(i).padStart(3, "0")}`,
  balance: `${10000 + i * 17}.00`,
  frozen: false,
}));
const toPool = Array.from({ length: POOL }, (_, i) => ({
  id: `acct-to-${String(i).padStart(3, "0")}`,
  balance: `${500 + i * 11}.00`,
  frozen: false,
}));
const amtPool = Array.from({ length: POOL }, (_, i) => `${100 + i}.${String((i * 13) % 100).padStart(2, "0")}`);
const fromRawPool = fromPool.map((a) => ({ id: a.id, balance: Math.round(Number(a.balance) * 100), frozen: false }));
const toRawPool = toPool.map((a) => ({ id: a.id, balance: Math.round(Number(a.balance) * 100), frozen: false }));
const amtRawPool = amtPool.map((s) => Math.round(Number(s) * 100));

const stockPool = Array.from({ length: POOL }, (_, i) => ({
  available: 500_000 + i * 1000,
  reserved: 1000 + i * 7,
  version: 40 + i,
}));
const qtyPool = Array.from({ length: POOL }, (_, i) => (i % 10) + 1);
const stockBatchPool = Array.from({ length: POOL }, (_, i) => ({
  available: 500_000_000 + i * 100,
  reserved: i * 10,
  version: i,
}));

const invoicePool = Array.from({ length: 4 }, (_, p) =>
  Array.from({ length: 50 }, (_, i) => ({
    sku: `SKU-${String(p)}-${String(i).padStart(3, "0")}`,
    unit_price: `${10 + ((i + p * 3) % 40)}.${String((i * 17 + p) % 100).padStart(2, "0")}`,
    qty: ((i + p) % 5) + 1,
  })),
);
const invoiceRawPool = invoicePool.map((arr) =>
  arr.map((it) => ({ sku: it.sku, unit_price: Math.round(Number(it.unit_price) * 100), qty: it.qty })),
);
const taxPool = ["0.0825", "0.0750", "0.0900", "0.0625"];

// =============================================================================
// Measurement Loops (Exact Match to Phase 0C run_bench.mjs)
// =============================================================================

function measureLoop(fn: any, p0: any[], p1: any[], p2: any[], mask: number, iterations: number, checkOk: string, rounds = 9) {
  if (typeof Bun !== "undefined") Bun.gc(true);
  const warmup = Math.min(iterations, 40_000);
  const runner = new Function(
    "fn", "p0", "p1", "p2", "mask", "warmup", "iterations", "rounds", "perf",
    `
    let s = 0;
    for (let i = 0; i < warmup; i++) {
      const k = i & mask;
      const r = fn(p0[k], p1[k], p2[k]);
      s ^= (${checkOk}) ? 1 : 0;
    }
    const samples = [];
    for (let rd = 0; rd < rounds; rd++) {
      const t0 = perf.now();
      for (let i = 0; i < iterations; i++) {
        const k = i & mask;
        const r = fn(p0[k], p1[k], p2[k]);
        s ^= (${checkOk}) ? 1 : 0;
      }
      samples.push(((perf.now() - t0) * 1_000_000) / iterations);
    }
    samples.sort((a, b) => a - b);
    return { medianNs: samples[Math.floor(samples.length / 2)], s };
    `,
  );
  return runner(fn, p0, p1, p2, mask, warmup, iterations, rounds, performance) as { medianNs: number; s: number };
}

function measureLoop2(fn: any, p0: any[], p1: any[], mask: number, iterations: number, checkOk: string, rounds = 9) {
  if (typeof Bun !== "undefined") Bun.gc(true);
  const warmup = Math.min(iterations, 40_000);
  const runner = new Function(
    "fn", "p0", "p1", "mask", "warmup", "iterations", "rounds", "perf",
    `
    let s = 0;
    for (let i = 0; i < warmup; i++) {
      const k = i & mask;
      const r = fn(p0[k], p1[k]);
      s ^= (${checkOk}) ? 1 : 0;
    }
    const samples = [];
    for (let rd = 0; rd < rounds; rd++) {
      const t0 = perf.now();
      for (let i = 0; i < iterations; i++) {
        const k = i & mask;
        const r = fn(p0[k], p1[k]);
        s ^= (${checkOk}) ? 1 : 0;
      }
      samples.push(((perf.now() - t0) * 1_000_000) / iterations);
    }
    samples.sort((a, b) => a - b);
    return { medianNs: samples[Math.floor(samples.length / 2)], s };
    `,
  );
  return runner(fn, p0, p1, mask, warmup, iterations, rounds, performance) as { medianNs: number; s: number };
}

function measureBatch(fn: any, args: any[], checkExpr: string, iterations: number, divisor: number, rounds = 9) {
  if (typeof Bun !== "undefined") Bun.gc(true);
  const warmup = Math.min(iterations, 80);
  const pNames = args.map((_, i) => `a${i}`);
  const runner = new Function(
    "fn", "warmup", "iterations", "rounds", "perf", ...pNames,
    `
    let s = 0;
    for (let i = 0; i < warmup; i++) {
      const r = fn(${pNames.join(", ")});
      s ^= (${checkExpr}) ? 1 : 0;
    }
    const samples = [];
    for (let rd = 0; rd < rounds; rd++) {
      const t0 = perf.now();
      for (let i = 0; i < iterations; i++) {
        const r = fn(${pNames.join(", ")});
        s ^= (${checkExpr}) ? 1 : 0;
      }
      samples.push(((perf.now() - t0) * 1_000_000) / iterations);
    }
    samples.sort((a, b) => a - b);
    return { medianNs: samples[Math.floor(samples.length / 2)], s };
    `,
  );
  const res = runner(fn, warmup, iterations, rounds, performance, ...args) as { medianNs: number; s: number };
  return { medianNs: res.medianNs / divisor, s: res.s };
}

async function importTautMod(tautDir: string, sub: string, modName: string): Promise<Record<string, any>> {
  const full = join(tautDir, sub, `${modName}.mjs`);
  return (await import(pathToFileURL(full).href)) as Record<string, any>;
}

async function runWorker(id: string, side: string, tautDir: string): Promise<void> {
  let res: { medianNs: number; s: number };
  switch (id) {
    case "ledger-facade": {
      if (side === "taut") {
        const mod = await importTautMod(tautDir, "ledger", "Billing.Ledger");
        res = measureLoop(mod.transfer, fromPool, toPool, amtPool, POOL - 1, 150_000, "r.ok");
      } else {
        res = measureLoop(handTransferValidated, fromPool, toPool, amtPool, POOL - 1, 150_000, "r.ok");
      }
      break;
    }
    case "inventory-facade": {
      const vers = stockPool.map((r) => r.version);
      if (side === "taut") {
        const mod = await importTautMod(tautDir, "inventory", "Inventory.Reserve");
        res = measureLoop(mod.reserve, stockPool, vers, qtyPool, POOL - 1, 250_000, "r.ok");
      } else {
        res = measureLoop(handReserveValidated, stockPool, vers, qtyPool, POOL - 1, 250_000, "r.ok");
      }
      break;
    }
    case "invoice-facade": {
      if (side === "taut") {
        const mod = await importTautMod(tautDir, "invoice", "Billing.Invoice");
        res = measureLoop2(mod.compute_totals, invoicePool, taxPool, 3, 15_000, "r.ok");
      } else {
        res = measureLoop2(handInvoiceValidated, invoicePool, taxPool, 3, 15_000, "r.ok");
      }
      break;
    }
    case "ledger-internal": {
      const N = 10_000;
      if (side === "taut") {
        const mod = await importTautMod(tautDir, "ledger-batch", "Billing.Ledger");
        res = measureBatch(mod.bench_internal, [N, fromPool[0], toPool[0], "1.00"], "r.ok", 100, 2 * N);
      } else {
        res = measureBatch(handTransferInternalBatch, [N, fromRawPool[0], toRawPool[0], 100], "r[0].balance > 0", 100, 2 * N);
      }
      break;
    }
    case "inventory-internal": {
      const N = 10_000;
      if (side === "taut") {
        const mod = await importTautMod(tautDir, "inventory-batch", "Inventory.Reserve");
        res = measureBatch(mod.bench_internal, [N, stockBatchPool[0], 1], "r.ok", 100, N);
      } else {
        res = measureBatch(handReserveInternalBatch, [N, stockBatchPool[0], 1], "r.version > 0", 100, N);
      }
      break;
    }
    case "invoice-internal": {
      const N = 1_000;
      if (side === "taut") {
        const mod = await importTautMod(tautDir, "invoice-batch", "Billing.Invoice");
        res = measureBatch(mod.bench_internal, [N, invoicePool[0], "0.0825"], "r.ok", 150, N);
      } else {
        res = measureBatch(handInvoiceInternalBatch, [N, invoiceRawPool[0], 825], "r.grand_total > 0", 150, N);
      }
      break;
    }
    default:
      throw new Error(`Unknown worker workload: ${id}`);
  }
  console.log(JSON.stringify({ id, side, ns: res.medianNs, sink: res.s }));
}

function compileAllWithTautc(binPath: string, rootDir: string): void {
  const jobs: Array<[string, string]> = [
    ["ledger", ledgerSrc],
    ["inventory", inventorySrc],
    ["invoice", invoiceSrc],
    ["ledger-batch", ledgerBatchSrc],
    ["inventory-batch", inventoryBatchSrc],
    ["invoice-batch", invoiceBatchSrc],
  ];
  for (const [sub, src] of jobs) {
    const outDir = join(rootDir, sub);
    mkdirSync(outDir, { recursive: true });
    const proc = spawnSync(binPath, ["build", "--js", "--out", outDir, "--stdin"], {
      input: src,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeout: 30_000,
    });
    if (proc.signal !== null || proc.status !== 0) {
      throw new Error(`tautc build --js failed for ${sub}: ${(proc.stderr || proc.stdout).slice(0, 400)}`);
    }
  }
}

const WORKLOADS = [
  { id: "ledger-facade", label: "ledger.transfer (facade)", kind: "facade" },
  { id: "inventory-facade", label: "inventory.reserve (facade)", kind: "facade" },
  { id: "invoice-facade", label: "invoice.50 items (facade)", kind: "facade" },
  { id: "ledger-internal", label: "ledger (internal fast path)", kind: "internal" },
  { id: "inventory-internal", label: "inventory (internal fast path)", kind: "internal" },
  { id: "invoice-internal", label: "invoice.50 (internal fast path)", kind: "internal" },
] as const;

function spawnWorker(id: string, side: string, tautDir: string): { ns: number; sink: number } {
  const out = execFileSync(
    process.execPath,
    [THIS_FILE, "--worker", id, "--side", side, "--taut-dir", tautDir],
    { encoding: "utf8" },
  ).trim();
  return JSON.parse(out.split("\n").pop()!) as { ns: number; sink: number };
}

async function runParent(binPath: string): Promise<void> {
  const runtimeName =
    typeof Bun !== "undefined"
      ? `Bun ${Bun.version} (JSC)`
      : `Node ${process.version} (V8 ${process.versions.v8})`;

  const tautDir = mkdtempSync(join(tmpdir(), "taut-bench-v1-"));
  try {
    compileAllWithTautc(binPath, tautDir);

    // Sanity equivalence checks before timing (BOTH facade AND internal batch outputs!)
    const ledgerMod = await importTautMod(tautDir, "ledger", "Billing.Ledger");
    const cL1 = ledgerMod.transfer(fromPool[0], toPool[0], amtPool[0]);
    const cL2 = handTransferValidated(fromPool[0], toPool[0], amtPool[0]);
    if (!cL1.ok || !cL2.ok || cL1.value[0].balance !== (cL2 as any).value[0].balance || cL1.value[1].balance !== (cL2 as any).value[1].balance) {
      throw new Error(`Ledger facade mismatch: ${JSON.stringify({ cL1, cL2 })}`);
    }
    const ledgerBatchMod = await importTautMod(tautDir, "ledger-batch", "Billing.Ledger");
    const lb1 = ledgerBatchMod.bench_internal(10, fromPool[0], toPool[0], "1.00");
    const lb2 = handTransferInternalBatch(10, fromRawPool[0]!, toRawPool[0]!, 100);
    if (!lb1.ok || lb1.value[0].balance !== handFmtDec(lb2[0]!.balance, 2) || lb1.value[1].balance !== handFmtDec(lb2[1]!.balance, 2)) {
      throw new Error(`Ledger internal batch mismatch: ${JSON.stringify({ lb1, lb2 })}`);
    }

    const invMod = await importTautMod(tautDir, "inventory", "Inventory.Reserve");
    const cI1 = invMod.reserve(stockPool[0], stockPool[0]!.version, qtyPool[0]);
    const cI2 = handReserveValidated(stockPool[0], stockPool[0]!.version, qtyPool[0]);
    if (!cI1.ok || !cI2.ok || cI1.value.version !== (cI2 as any).value.version || cI1.value.available !== (cI2 as any).value.available) {
      throw new Error(`Inventory facade mismatch: ${JSON.stringify({ cI1, cI2 })}`);
    }
    const invBatchMod = await importTautMod(tautDir, "inventory-batch", "Inventory.Reserve");
    const ib1 = invBatchMod.bench_internal(10, stockBatchPool[0], 1);
    const ib2 = handReserveInternalBatch(10, stockBatchPool[0]!, 1);
    if (!ib1.ok || ib1.value.available !== ib2.available || ib1.value.reserved !== ib2.reserved || ib1.value.version !== ib2.version) {
      throw new Error(`Inventory internal batch mismatch: ${JSON.stringify({ ib1, ib2 })}`);
    }

    const invoiceMod = await importTautMod(tautDir, "invoice", "Billing.Invoice");
    const cInv1 = invoiceMod.compute_totals(invoicePool[0], taxPool[0]);
    const cInv2 = handInvoiceValidated(invoicePool[0], taxPool[0]);
    if (!cInv1.ok || !cInv2.ok || cInv1.value.grand_total !== (cInv2 as any).value.grand_total || cInv1.value.tax !== (cInv2 as any).value.tax) {
      throw new Error(`Invoice facade mismatch: ${JSON.stringify({ cInv1, cInv2 })}`);
    }
    const invoiceBatchMod = await importTautMod(tautDir, "invoice-batch", "Billing.Invoice");
    const ivb1 = invoiceBatchMod.bench_internal(5, invoicePool[0], "0.0825");
    const ivb2 = handInvoiceInternalBatch(5, invoiceRawPool[0]!, 825);
    if (!ivb1.ok || ivb1.value.subtotal !== handFmtDec(ivb2.subtotal, 2) || ivb1.value.tax !== handFmtDec(ivb2.tax, 2) || ivb1.value.grand_total !== handFmtDec(ivb2.grand_total, 2)) {
      throw new Error(`Invoice internal batch mismatch: ${JSON.stringify({ ivb1, ivb2 })}`);
    }

    console.log(`\n=== Taut Phase 1 Native-Blood JS Benchmark — ${runtimeName} ===\n`);
    console.log("Emitted Module Sizes:");
    for (const [sub, modName] of [
      ["ledger", "Billing.Ledger"],
      ["inventory", "Inventory.Reserve"],
      ["invoice", "Billing.Invoice"],
    ] as const) {
      const js = readFileSync(join(tautDir, sub, `${modName}.mjs`), "utf8");
      const rawBytes = Buffer.byteLength(js, "utf8");
      const gzBytes = gzipSync(js).length;
      const dtsPath = join(tautDir, sub, `${modName}.d.ts`);
      const mapPath = join(tautDir, sub, `${modName}.mjs.map`);
      const dtsBytes = Buffer.byteLength(readFileSync(dtsPath, "utf8"), "utf8");
      const mapBytes = Buffer.byteLength(readFileSync(mapPath, "utf8"), "utf8");
      console.log(
        `  ${modName.padEnd(20)} JS: ${String(rawBytes).padStart(6)} B (${String(gzBytes).padStart(5)} B gz) | .d.ts: ${String(dtsBytes).padStart(5)} B | .map: ${String(mapBytes).padStart(6)} B`,
      );
    }

    console.log(`\nIsolated Child-Process Results (${PAIRS} alternating pairs, 64-entry varied pool, gate <= ${RATIO_GATE.toFixed(2)}x):\n`);
    console.log(
      `${"Workload".padEnd(30)} | ${"Taut (frz)".padStart(10)} | ${"Hand (frz)".padStart(10)} | ${"Ratio".padStart(7)} | ${"Pair Range".padStart(13)} | ${"Gate".padStart(6)}`,
    );
    console.log("-".repeat(90));

    let allPass = true;
    let sink = 0;
    const summary: Array<{ id: string; tautNs: number; handNs: number; ratio: number; pass: boolean }> = [];

    for (const w of WORKLOADS) {
      const pairs: Array<{ tautNs: number; handNs: number; ratio: number }> = [];
      for (let p = 0; p < PAIRS; p++) {
        let tRun: { ns: number; sink: number };
        let hRun: { ns: number; sink: number };
        if (p % 2 === 0) {
          tRun = spawnWorker(w.id, "taut", tautDir);
          hRun = spawnWorker(w.id, "hand", tautDir);
        } else {
          hRun = spawnWorker(w.id, "hand", tautDir);
          tRun = spawnWorker(w.id, "taut", tautDir);
        }
        sink ^= tRun.sink ^ hRun.sink;
        pairs.push({ tautNs: tRun.ns, handNs: hRun.ns, ratio: tRun.ns / hRun.ns });
      }
      pairs.sort((a, b) => a.ratio - b.ratio);
      const med = pairs[Math.floor(pairs.length / 2)]!;
      const minR = pairs[0]!.ratio;
      const maxR = pairs[pairs.length - 1]!.ratio;
      const pass = med.ratio <= RATIO_GATE;
      if (!pass) allPass = false;
      const stretchNote = w.kind === "facade" && med.ratio <= FACADE_STRETCH ? "*" : "";
      summary.push({
        id: w.id,
        tautNs: Number(med.tautNs.toFixed(1)),
        handNs: Number(med.handNs.toFixed(1)),
        ratio: Number(med.ratio.toFixed(3)),
        pass,
      });
      console.log(
        [
          w.label.padEnd(30),
          `${med.tautNs.toFixed(1)} ns`.padStart(10),
          `${med.handNs.toFixed(1)} ns`.padStart(10),
          `${med.ratio.toFixed(2)}x${stretchNote}`.padStart(7),
          `${minR.toFixed(2)}-${maxR.toFixed(2)}x`.padStart(13),
          (pass ? "PASS" : "FAIL").padStart(6),
        ].join(" | "),
      );
    }

    console.log(`\nSink: ${sink} | Gate: ${allPass ? "PASS" : "FAIL"} (* = <= ${FACADE_STRETCH.toFixed(2)}x stretch)`);
    console.log(JSON.stringify({ runtime: runtimeName, allPass, gate: RATIO_GATE, results: summary }, null, 2));
    if (!allPass) process.exit(1);
  } finally {
    rmSync(tautDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let workerId: string | null = null;
  let side = "taut";
  let tautDir = "";
  let binPath: string | null = null;

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--worker" && i + 1 < args.length) workerId = args[++i]!;
    else if (a === "--side" && i + 1 < args.length) side = args[++i]!;
    else if (a === "--taut-dir" && i + 1 < args.length) tautDir = args[++i]!;
    else if (!binPath) binPath = a;
    else throw new Error(`Unexpected arg: ${a}`);
  }

  if (workerId !== null) {
    await runWorker(workerId, side, tautDir);
    return;
  }
  if (!binPath) {
    console.error("Usage: node compiler/tests/bench_js_v1.ts <path-to-tautc>");
    console.error("       bun run compiler/tests/bench_js_v1.ts <path-to-tautc>");
    process.exit(2);
  }
  await runParent(binPath);
}

void main();
