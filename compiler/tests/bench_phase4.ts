/**
 * Taut Phase 4 — Proof-Guided Optimization & Loop Fusion Benchmark Suite
 * (`bench_phase4.ts`)
 *
 * Compares 3 modes against the exact Phase 0C hand-written exact-arithmetic
 * validated JS baselines on BOTH V8 (Node) and JSC (Bun):
 *   1. `default`      — `tautc build --js` (unoptimized baseline)
 *   2. `verified-opt` — `tautc build --js --verified --opt` (bare-`Proved` check erasure
 *                       + `_d53MulHalfEven` + facade fast paths + TCO + struct fast path)
 *   3. `hand`         — frozen Phase 0C hand-written exact-arithmetic validated JS baseline
 *
 * Plus Pure `Array` Pipeline Fusion Benchmarks (1,000-element arrays):
 *   - `fusion-map-fold`  (`xs |> Array.map(...) |> Array.fold(init: ..., step: ...)`)
 *   - `fusion-map-count` (`xs |> Array.map(...) |> Array.count_by(...)`)
 *   comparing `default` (unfused) vs `--opt` (fused) vs hand-written `for` loop!
 *
 * Usage:
 *   node compiler/tests/bench_phase4.ts --bin <path-to-tautc>
 *   bun run compiler/tests/bench_phase4.ts --bin <path-to-tautc>
 *   TAUTC_BIN=<path> bun run compiler/tests/bench_phase4.ts [--runtime bun|node]
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const THIS_FILE = fileURLToPath(import.meta.url);
const THIS_DIR = dirname(THIS_FILE);
const REPO_ROOT = resolve(THIS_DIR, "../..");
const CORES_DIR = resolve(REPO_ROOT, "phase0/0b-verify/cores");

const RATIO_GATE = 2.0;
const STRETCH_TARGET = 1.5;
const FUSION_GATE = 0.85;
const PAIRS = 5;

// =============================================================================
// Core Sources & Internal Batch / Fusion Workloads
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

// Uses currently supported Core.Array builtins (`map`, `count_by`, `all`) on `ItemBox`
// so `--opt` certifies fusion cleanly (`/* taut-fused */` markers = 2) and benchmarks
// the internal pipeline loop directly (unmasked by 22 us of 1,000-object facade ingress).
const fusionBenchSrc = `module FusionBench
level L1
realm shared

import Core.Array

pub domain SmallInt = Int in 0..=10_000

pub struct ItemBox {
  v: SmallInt,
}

pub export fn map_count_1k(xs: Array(ItemBox)) -> Int =
  xs |> Array.map(fn(b) => b.v) |> Array.count_by(fn(y) => y > 500)

pub export fn map_all_1k(xs: Array(ItemBox)) -> Bool =
  xs |> Array.map(fn(b) => b.v) |> Array.all(fn(y) => y >= 0)
`;

// =============================================================================
// Hand-Written Exact-Arithmetic Validated JS Baselines (Phase 0C)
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

function handMapCount1k(xs: Array<{ v: number }>): number {
  let c = 0;
  for (let i = 0, n = xs.length; i < n; i++) {
    if (xs[i]!.v > 500) c++;
  }
  return c;
}

function handMapAll1k(xs: Array<{ v: number }>): boolean {
  for (let i = 0, n = xs.length; i < n; i++) {
    if (!(xs[i]!.v >= 0)) return false;
  }
  return true;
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

const fusionPool = Array.from({ length: 4 }, (_, p) =>
  Array.from({ length: 1000 }, (_, i) => (i * 13 + p * 97) % 1001),
);
const fusionBoxPool = fusionPool.map((arr) => arr.map((v) => ({ v })));

// =============================================================================
// Isolated Measurement Loops
// =============================================================================

function measureLoop(fn: any, p0: any[], p1: any[], p2: any[], mask: number, iterations: number, checkOk: string, rounds = 9) {
  if (typeof (globalThis as any).Bun !== "undefined") (globalThis as any).Bun.gc(true);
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
  if (typeof (globalThis as any).Bun !== "undefined") (globalThis as any).Bun.gc(true);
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

function measureLoop1(fn: any, p0: any[], mask: number, iterations: number, checkExpr: string, rounds = 9) {
  if (typeof (globalThis as any).Bun !== "undefined") (globalThis as any).Bun.gc(true);
  const warmup = Math.min(iterations, 5_000);
  const runner = new Function(
    "fn", "p0", "mask", "warmup", "iterations", "rounds", "perf",
    `
    let s = 0;
    for (let i = 0; i < warmup; i++) {
      const r = fn(p0[i & mask]);
      s ^= (${checkExpr}) ? 1 : 0;
    }
    const samples = [];
    for (let rd = 0; rd < rounds; rd++) {
      const t0 = perf.now();
      for (let i = 0; i < iterations; i++) {
        const r = fn(p0[i & mask]);
        s ^= (${checkExpr}) ? 1 : 0;
      }
      samples.push(((perf.now() - t0) * 1_000_000) / iterations);
    }
    samples.sort((a, b) => a - b);
    return { medianNs: samples[Math.floor(samples.length / 2)], s };
    `,
  );
  return runner(fn, p0, mask, warmup, iterations, rounds, performance) as { medianNs: number; s: number };
}

function measureBatch(fn: any, args: any[], checkExpr: string, iterations: number, divisor: number, rounds = 9) {
  if (typeof (globalThis as any).Bun !== "undefined") (globalThis as any).Bun.gc(true);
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

async function importMod(rootDir: string, mode: string, sub: string, modName: string): Promise<Record<string, any>> {
  const full = join(rootDir, mode, sub, `${modName}.mjs`);
  return (await import(pathToFileURL(full).href)) as Record<string, any>;
}

async function runWorker(id: string, mode: string, workDir: string): Promise<void> {
  let res: { medianNs: number; s: number };
  switch (id) {
    case "ledger-facade": {
      if (mode === "hand") {
        res = measureLoop(handTransferValidated, fromPool, toPool, amtPool, POOL - 1, 150_000, "r.ok");
      } else {
        const mod = await importMod(workDir, mode, "ledger", "Billing.Ledger");
        res = measureLoop(mod.transfer, fromPool, toPool, amtPool, POOL - 1, 150_000, "r.ok");
      }
      break;
    }
    case "inventory-facade": {
      const vers = stockPool.map((r) => r.version);
      if (mode === "hand") {
        res = measureLoop(handReserveValidated, stockPool, vers, qtyPool, POOL - 1, 250_000, "r.ok");
      } else {
        const mod = await importMod(workDir, mode, "inventory", "Inventory.Reserve");
        res = measureLoop(mod.reserve, stockPool, vers, qtyPool, POOL - 1, 250_000, "r.ok");
      }
      break;
    }
    case "invoice-facade": {
      if (mode === "hand") {
        res = measureLoop2(handInvoiceValidated, invoicePool, taxPool, 3, 15_000, "r.ok");
      } else {
        const mod = await importMod(workDir, mode, "invoice", "Billing.Invoice");
        res = measureLoop2(mod.compute_totals, invoicePool, taxPool, 3, 15_000, "r.ok");
      }
      break;
    }
    case "ledger-internal": {
      const N = 10_000;
      if (mode === "hand") {
        res = measureBatch(handTransferInternalBatch, [N, fromRawPool[0], toRawPool[0], 100], "r[0].balance > 0", 100, 2 * N);
      } else {
        const mod = await importMod(workDir, mode, "ledger", "_internal/Billing.Ledger");
        const rawFn = mod._fn$Billing_DLedger$transfer$raw;
        const mkAcc = mod._S$Billing_DLedger$Account;
        const f0 = new mkAcc(fromRawPool[0]!.id, fromRawPool[0]!.balance, false);
        const t0 = new mkAcc(toRawPool[0]!.id, toRawPool[0]!.balance, false);
        const batch = (n: number, f: any, t: any, amt: number) => {
          let cf = f;
          let ct = t;
          for (let i = 0; i < n; i++) {
            const r1 = rawFn(cf, ct, amt);
            const r2 = rawFn(r1[1], r1[0], amt);
            cf = r2[1];
            ct = r2[0];
          }
          return [cf, ct];
        };
        res = measureBatch(batch, [N, f0, t0, 100], "r[0].balance > 0", 100, 2 * N);
      }
      break;
    }
    case "inventory-internal": {
      const N = 10_000;
      if (mode === "hand") {
        res = measureBatch(handReserveInternalBatch, [N, stockBatchPool[0], 1], "r.version > 0", 100, N);
      } else {
        const mod = await importMod(workDir, mode, "inventory", "_internal/Inventory.Reserve");
        const rawFn = mod._fn$Inventory_DReserve$reserve$raw;
        const mkRow = mod._S$Inventory_DReserve$StockRow;
        const r0 = new mkRow(stockBatchPool[0]!.available, stockBatchPool[0]!.reserved, stockBatchPool[0]!.version);
        const batch = (n: number, row: any, qty: number) => {
          let cur = row;
          for (let i = 0; i < n; i++) {
            cur = rawFn(cur, cur.version, qty);
          }
          return cur;
        };
        res = measureBatch(batch, [N, r0, 1], "r.version > 0", 100, N);
      }
      break;
    }
    case "invoice-internal": {
      const N = 1_000;
      if (mode === "hand") {
        res = measureBatch(handInvoiceInternalBatch, [N, invoiceRawPool[0], 825], "r.grand_total > 0", 150, N);
      } else {
        const mod = await importMod(workDir, mode, "invoice", "_internal/Billing.Invoice");
        const rawFn = mod._fn$Billing_DInvoice$compute_totals$raw;
        const mkItem = mod._S$Billing_DInvoice$LineItem;
        const items0 = invoiceRawPool[0]!.map((it) => new mkItem(it.sku, it.unit_price, it.qty));
        const batch = (n: number, items: any[], tr: number) => {
          let acc: any = null;
          for (let i = 0; i < n; i++) {
            acc = rawFn(items, tr);
          }
          return acc;
        };
        res = measureBatch(batch, [N, items0, 825], "r.grand_total > 0", 150, N);
      }
      break;
    }
    case "fusion-map-count": {
      if (mode === "hand") {
        res = measureLoop1(handMapCount1k, fusionBoxPool, 3, 25_000, "r >= 0");
      } else {
        const mod = await importMod(workDir, mode, "fusion", "_internal/FusionBench");
        const mkBox = mod._S$FusionBench$ItemBox;
        const pool = fusionPool.map((arr) => arr.map((v) => new mkBox(v)));
        res = measureLoop1(mod._fn$FusionBench$map_count_1k$raw, pool, 3, 25_000, "r >= 0");
      }
      break;
    }
    case "fusion-map-all": {
      if (mode === "hand") {
        res = measureLoop1(handMapAll1k, fusionBoxPool, 3, 25_000, "r === true");
      } else {
        const mod = await importMod(workDir, mode, "fusion", "_internal/FusionBench");
        const mkBox = mod._S$FusionBench$ItemBox;
        const pool = fusionPool.map((arr) => arr.map((v) => new mkBox(v)));
        res = measureLoop1(mod._fn$FusionBench$map_all_1k$raw, pool, 3, 25_000, "r === true");
      }
      break;
    }
    default:
      throw new Error(`Unknown worker workload: ${id}`);
  }
  console.log(JSON.stringify({ id, mode, ns: res.medianNs, sink: res.s }));
}

function compileMode(binPath: string, rootDir: string, mode: string, extraFlags: string[], jobs: Array<[string, string]>): void {
  for (const [sub, src] of jobs) {
    const outDir = join(rootDir, mode, sub);
    mkdirSync(outDir, { recursive: true });
    const proc = spawnSync(binPath, ["build", "--js", ...extraFlags, "--out", outDir, "--stdin"], {
      input: src,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeout: 60_000,
    });
    if (proc.signal !== null || proc.status !== 0) {
      throw new Error(`tautc build --js (${mode}) failed for ${sub}: ${(proc.stderr || proc.stdout).slice(0, 500)}`);
    }
  }
}

function countZombieZ3(): number {
  const r = spawnSync("ps", ["-eo", "pid,ppid,comm"], { encoding: "utf8" });
  if (r.status !== 0) return 0;
  let count = 0;
  for (const line of (r.stdout ?? "").split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    if (m[3]!.trim() === "z3" && Number(m[2]) === process.pid) count++;
  }
  return count;
}

function spawnWorker(id: string, mode: string, workDir: string): { ns: number; sink: number } {
  const out = execFileSync(
    process.execPath,
    [THIS_FILE, "--worker", id, "--mode", mode, "--work-dir", workDir],
    { encoding: "utf8" },
  ).trim();
  return JSON.parse(out.split("\n").pop()!) as { ns: number; sink: number };
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

const CORE_WORKLOADS = [
  { id: "ledger-facade", label: "ledger.transfer (facade)" },
  { id: "inventory-facade", label: "inventory.reserve (facade)" },
  { id: "invoice-facade", label: "invoice.50 items (facade)" },
  { id: "ledger-internal", label: "ledger (internal fast path)" },
  { id: "inventory-internal", label: "inventory (internal fast path)" },
  { id: "invoice-internal", label: "invoice.50 (internal fast path)" },
] as const;

const FUSION_WORKLOADS = [
  { id: "fusion-map-count", label: "map |> count_by (1k internal)" },
  { id: "fusion-map-all", label: "map |> all (1k internal)" },
] as const;

async function runParent(binPath: string): Promise<void> {
  const isBun = typeof (globalThis as any).Bun !== "undefined";
  const runtimeName = isBun
    ? `Bun ${(globalThis as any).Bun.version} (JSC)`
    : `Node ${process.version} (V8 ${process.versions.v8})`;

  const workDir = mkdtempSync(join(tmpdir(), "taut-bench-p4-"));
  try {
    const coreJobs: Array<[string, string]> = [
      ["ledger", ledgerSrc],
      ["inventory", inventorySrc],
      ["invoice", invoiceSrc],
    ];
    compileMode(binPath, workDir, "default", [], coreJobs);
    compileMode(binPath, workDir, "vopt", ["--verified", "--opt"], coreJobs);
    compileMode(binPath, workDir, "default", [], [["fusion", fusionBenchSrc]]);
    compileMode(binPath, workDir, "opt", ["--opt"], [["fusion", fusionBenchSrc]]);

    // Correctness sanity check before timing
    for (const mode of ["default", "vopt"] as const) {
      const lm = await importMod(workDir, mode, "ledger", "Billing.Ledger");
      const l1 = lm.transfer(fromPool[0], toPool[0], amtPool[0]);
      const l2 = handTransferValidated(fromPool[0], toPool[0], amtPool[0]);
      if (!l1.ok || !l2.ok || l1.value[0].balance !== (l2 as any).value[0].balance) {
        throw new Error(`Ledger sanity mismatch (${mode})`);
      }
      const im = await importMod(workDir, mode, "inventory", "Inventory.Reserve");
      const i1 = im.reserve(stockPool[0], stockPool[0]!.version, qtyPool[0]);
      const i2 = handReserveValidated(stockPool[0], stockPool[0]!.version, qtyPool[0]);
      if (!i1.ok || !i2.ok || i1.value.version !== (i2 as any).value.version) {
        throw new Error(`Inventory sanity mismatch (${mode})`);
      }
      const ivm = await importMod(workDir, mode, "invoice", "Billing.Invoice");
      const iv1 = ivm.compute_totals(invoicePool[0], taxPool[0]);
      const iv2 = handInvoiceValidated(invoicePool[0], taxPool[0]);
      if (!iv1.ok || !iv2.ok || iv1.value.grand_total !== (iv2 as any).value.grand_total) {
        throw new Error(`Invoice sanity mismatch (${mode})`);
      }
    }
    const fmDef = await importMod(workDir, "default", "fusion", "_internal/FusionBench");
    const fmOpt = await importMod(workDir, "opt", "fusion", "_internal/FusionBench");
    const defBoxes = fusionPool[0]!.map((v) => new fmDef._S$FusionBench$ItemBox(v));
    const optBoxes = fusionPool[0]!.map((v) => new fmOpt._S$FusionBench$ItemBox(v));
    const refCnt = handMapCount1k(fusionBoxPool[0]!);
    const refAll = handMapAll1k(fusionBoxPool[0]!);
    const dc = fmDef._fn$FusionBench$map_count_1k$raw(defBoxes);
    const oc = fmOpt._fn$FusionBench$map_count_1k$raw(optBoxes);
    const da = fmDef._fn$FusionBench$map_all_1k$raw(defBoxes);
    const oa = fmOpt._fn$FusionBench$map_all_1k$raw(optBoxes);
    if (dc !== refCnt || oc !== refCnt) {
      throw new Error(`fusion map_count_1k mismatch: def=${dc} opt=${oc} ref=${refCnt}`);
    }
    if (da !== refAll || oa !== refAll) {
      throw new Error(`fusion map_all_1k mismatch: def=${da} opt=${oa} ref=${refAll}`);
    }

    const fusionOptInternal = readFileSync(join(workDir, "opt/fusion/_internal/FusionBench.mjs"), "utf8");
    const fusionMarkerCount = (fusionOptInternal.match(/\/\* taut-fused \*\//g) ?? []).length;

    console.log(`\n=== Taut Phase 4 Benchmark Suite — ${runtimeName} ===\n`);
    console.log(`Core Workloads (${PAIRS} alternating triples, 64-entry varied pool, gate <= ${RATIO_GATE.toFixed(2)}x, stretch <= ${STRETCH_TARGET.toFixed(2)}x):\n`);
    console.log(
      `${"Workload".padEnd(30)} | ${"Default".padStart(9)} | ${"Ver+Opt".padStart(9)} | ${"Hand".padStart(9)} | ${"Speedup".padStart(7)} | ${"Opt/H".padStart(7)} | ${"Gate".padStart(6)}`,
    );
    console.log("-".repeat(95));

    let allPass = true;
    let maxOptRatio = 0;
    let sink = 0;
    const coreSummary: Array<Record<string, unknown>> = [];

    for (const w of CORE_WORKLOADS) {
      const defSamples: number[] = [];
      const optSamples: number[] = [];
      const handSamples: number[] = [];
      for (let p = 0; p < PAIRS; p++) {
        const order = p % 3 === 0
          ? ["default", "vopt", "hand"]
          : p % 3 === 1
            ? ["vopt", "hand", "default"]
            : ["hand", "default", "vopt"];
        for (const m of order) {
          const r = spawnWorker(w.id, m, workDir);
          sink ^= r.sink;
          if (m === "default") defSamples.push(r.ns);
          else if (m === "vopt") optSamples.push(r.ns);
          else handSamples.push(r.ns);
        }
      }
      const defNs = median(defSamples);
      const optNs = median(optSamples);
      const handNs = median(handSamples);
      const speedup = defNs / optNs;
      const optRatio = optNs / handNs;
      if (optRatio > maxOptRatio) maxOptRatio = optRatio;
      const pass = optRatio <= RATIO_GATE;
      if (!pass) allPass = false;
      const stretchMark = optRatio <= STRETCH_TARGET ? "*" : "";
      coreSummary.push({
        id: w.id,
        defaultNs: Number(defNs.toFixed(1)),
        verifiedOptNs: Number(optNs.toFixed(1)),
        handNs: Number(handNs.toFixed(1)),
        speedup: Number(speedup.toFixed(3)),
        optOverHand: Number(optRatio.toFixed(3)),
        pass,
      });
      console.log(
        [
          w.label.padEnd(30),
          `${defNs.toFixed(1)} ns`.padStart(9),
          `${optNs.toFixed(1)} ns`.padStart(9),
          `${handNs.toFixed(1)} ns`.padStart(9),
          `${speedup.toFixed(2)}x`.padStart(7),
          `${optRatio.toFixed(2)}x${stretchMark}`.padStart(7),
          (pass ? "PASS" : "FAIL").padStart(6),
        ].join(" | "),
      );
    }

    console.log(`\nPure Array Pipeline Fusion (${PAIRS} alternating triples, 1,000 elements, /* taut-fused */ markers=${fusionMarkerCount}, gate Opt/Def < ${FUSION_GATE.toFixed(2)}x):\n`);
    console.log(
      `${"Pipeline".padEnd(30)} | ${"Unfused".padStart(10)} | ${"Fused --opt".padStart(11)} | ${"Hand loop".padStart(10)} | ${"Opt/Def".padStart(7)} | ${"Opt/H".padStart(7)} | ${"Gate".padStart(6)}`,
    );
    console.log("-".repeat(98));

    const fusionSummary: Array<Record<string, unknown>> = [];
    for (const w of FUSION_WORKLOADS) {
      const defSamples: number[] = [];
      const optSamples: number[] = [];
      const handSamples: number[] = [];
      for (let p = 0; p < PAIRS; p++) {
        const order = p % 3 === 0
          ? ["default", "opt", "hand"]
          : p % 3 === 1
            ? ["opt", "hand", "default"]
            : ["hand", "default", "opt"];
        for (const m of order) {
          const r = spawnWorker(w.id, m, workDir);
          sink ^= r.sink;
          if (m === "default") defSamples.push(r.ns);
          else if (m === "opt") optSamples.push(r.ns);
          else handSamples.push(r.ns);
        }
      }
      const defNs = median(defSamples);
      const optNs = median(optSamples);
      const handNs = median(handSamples);
      const optOverDef = optNs / defNs;
      const optOverHand = optNs / handNs;
      const pass = optOverDef < FUSION_GATE;
      if (!pass) allPass = false;
      fusionSummary.push({
        id: w.id,
        unfusedNs: Number(defNs.toFixed(1)),
        fusedOptNs: Number(optNs.toFixed(1)),
        handNs: Number(handNs.toFixed(1)),
        optOverDef: Number(optOverDef.toFixed(3)),
        optOverHand: Number(optOverHand.toFixed(3)),
        pass,
      });
      console.log(
        [
          w.label.padEnd(30),
          `${defNs.toFixed(1)} ns`.padStart(10),
          `${optNs.toFixed(1)} ns`.padStart(11),
          `${handNs.toFixed(1)} ns`.padStart(10),
          `${optOverDef.toFixed(2)}x`.padStart(7),
          `${optOverHand.toFixed(2)}x`.padStart(7),
          (pass ? "PASS" : "FAIL").padStart(6),
        ].join(" | "),
      );
    }

    const z3Left = countZombieZ3();
    if (z3Left !== 0) allPass = false;
    console.log(
      `\nPeak Opt/Hand: ${maxOptRatio.toFixed(2)}x (stretch <= ${STRETCH_TARGET.toFixed(2)}x: ${maxOptRatio <= STRETCH_TARGET ? "YES" : "NO"}) | Sink: ${sink} | zombieZ3: ${z3Left} | Gate: ${allPass ? "PASS" : "FAIL"}`,
    );
    console.log(
      JSON.stringify(
        {
          runtime: runtimeName,
          allPass,
          ratioGate: RATIO_GATE,
          stretchTarget: STRETCH_TARGET,
          fusionGate: FUSION_GATE,
          maxOptOverHand: Number(maxOptRatio.toFixed(3)),
          fusionMarkerCount,
          core: coreSummary,
          fusion: fusionSummary,
        },
        null,
        2,
      ),
    );
    if (!allPass) process.exit(1);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let workerId: string | null = null;
  let mode = "default";
  let workDir = "";
  let binPath: string | null = process.env.TAUTC_BIN ?? null;

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--worker" && i + 1 < args.length) workerId = args[++i]!;
    else if (a === "--mode" && i + 1 < args.length) mode = args[++i]!;
    else if (a === "--work-dir" && i + 1 < args.length) workDir = args[++i]!;
    else if (a === "--bin" && i + 1 < args.length) binPath = resolve(args[++i]!);
    else if (a === "--runtime" && i + 1 < args.length) {
      i++; // accepted for runner compatibility
    } else if (!a.startsWith("-") && !binPath) binPath = resolve(a);
    else throw new Error(`Unexpected arg: ${a}`);
  }

  if (workerId !== null) {
    await runWorker(workerId, mode, workDir);
    return;
  }
  if (!binPath || !existsSync(binPath)) {
    const candidate = resolve(THIS_DIR, "../tautc");
    if (existsSync(candidate)) binPath = candidate;
  }
  if (!binPath || !existsSync(binPath)) {
    console.error("Usage: node compiler/tests/bench_phase4.ts --bin <path-to-tautc>");
    console.error("       bun run compiler/tests/bench_phase4.ts --bin <path-to-tautc>");
    process.exit(2);
  }
  await runParent(binPath);
}

void main();
