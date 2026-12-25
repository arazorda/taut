/**
 * Taut Phase 0C — V8 (Node v26+) & JSC (Bun 1.4+) Performance Benchmark Suite.
 *
 * Compares Taut-emitted ES Modules against hand-written exact-arithmetic validated JS
 * across all 3 verified cores (`ledger`, `inventory`, `invoice`):
 *   1. Public validated facade (`export fn`): full hostile-boundary validation, canonical
 *      decimal codec, invariants, `requires`, exact arithmetic, and copy-on-egress freeze.
 *   2. Module-internal fast path (`_fn$raw`, strictly module-private — NEVER exported!):
 *      measured via an in-module Taut tail-recursive batch loop vs hand-written internal JS.
 *
 * Run on both engines:
 *   node phase0/0c-js-bench/bench/run_bench.mjs
 *   bun  phase0/0c-js-bench/bench/run_bench.mjs
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { parseModule } from "../../0a-kernel/src/parser.ts";
import { typecheckModule } from "../../0a-kernel/src/typecheck.ts";
import { compileModule } from "../src/codegen.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CORES_DIR = join(__dirname, "../../0b-verify/cores");

// ============================================================================
// Compile & Load Taut Cores + In-Module Internal-Fast-Path Batch Harnesses
// ============================================================================

async function compileAndImport(src) {
  const ast = parseModule(src);
  const checked = typecheckModule(ast);
  const compiled = compileModule(checked);
  const url = `data:text/javascript;base64,${Buffer.from(compiled.js, "utf8").toString("base64")}`;
  const mod = await import(url);
  return { compiled, mod };
}

const ledgerSrc = readFileSync(join(CORES_DIR, "ledger.tt"), "utf8");
const inventorySrc = readFileSync(join(CORES_DIR, "inventory.tt"), "utf8");
const invoiceSrc = readFileSync(join(CORES_DIR, "invoice.tt"), "utf8");

// Pure Taut batch wrappers appended inside the same module so internal calls hit
// strictly module-private `_fn$<name>$raw` directly (zero boundary overhead, NEVER exported!).
const ledgerBatchSrc = `${ledgerSrc}

fn bench_loop(n: Int, from: Account, to: Account, amount: Usd) -> (Account, Account)
  fails TransferError
  uses {}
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

// ============================================================================
// Hand-Written Exact-Arithmetic Validated JS Baselines (Apples-to-Apples)
// ============================================================================

const ZERO_PAD = ["", "0", "00", "000", "0000", "00000", "000000"];

function handFmtDec(c, scale) {
  const neg = c < 0;
  const s = "" + (neg ? -c : c);
  const len = s.length;
  if (len <= scale) return (neg ? "-0." : "0.") + ZERO_PAD[scale - len] + s;
  const split = len - scale;
  return (neg ? "-" : "") + s.slice(0, split) + "." + s.slice(split);
}

function handParseDec53(raw, scale, min, max) {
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

function handRoundHalfEvenDiv(n, d) {
  const r = n % d;
  const q = (n - r) / d;
  if (r === 0) return q + 0;
  const absR = r < 0 ? -r : r;
  const other = d - absR;
  if (absR < other) return q + 0;
  if (absR > other) return (r > 0 ? q + 1 : q - 1) + 0;
  return (q % 2 === 0 ? q : r > 0 ? q + 1 : q - 1) + 0;
}

function handRoundHalfEvenBig(n, d) {
  const q = n / d;
  const r = n % d;
  if (r === 0n) return q;
  const absR = r < 0n ? -r : r;
  const other = d - absR;
  if (absR < other) return q;
  if (absR > other) return r > 0n ? q + 1n : q - 1n;
  return q % 2n === 0n ? q : r > 0n ? q + 1n : q - 1n;
}

// --- Hand-written Ledger ---
const USD_MAX = 10_000_000_000_000;

function handTransferRaw(from, to, amount) {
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

function handTransferValidated(from, to, amount) {
  if (
    typeof from !== "object" || from === null || Array.isArray(from) ||
    Object.hasOwn(from, "__proto__") ||
    !Object.hasOwn(from, "id") || !Object.hasOwn(from, "balance") || !Object.hasOwn(from, "frozen")
  ) {
    return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.TypeMismatch" }) });
  }
  const fId = from.id;
  const fBalRaw = from.balance;
  const fFrz = from.frozen;
  if (typeof fId !== "string" || fId.length === 0 || fId.length > 16_777_216 || !fId.isWellFormed()) {
    return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.InvalidUtf16" }) });
  }
  const fBal = handParseDec53(fBalRaw, 2, 0, USD_MAX);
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
  const tId = to.id;
  const tBalRaw = to.balance;
  const tFrz = to.frozen;
  if (typeof tId !== "string" || tId.length === 0 || tId.length > 16_777_216 || !tId.isWellFormed()) {
    return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.InvalidUtf16" }) });
  }
  const tBal = handParseDec53(tBalRaw, 2, 0, USD_MAX);
  if (tBal === null || typeof tFrz !== "boolean") {
    return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.InvalidDecimal" }) });
  }

  const amt = handParseDec53(amount, 2, 0, USD_MAX);
  if (amt === null || amt <= 0) {
    return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.PreconditionViolation" }) });
  }

  if (fId === tId) return Object.freeze({ ok: false, error: Object.freeze({ kind: "Billing.Ledger.TransferError.SameAccount" }) });
  if (fFrz) return Object.freeze({ ok: false, error: Object.freeze({ kind: "Billing.Ledger.TransferError.AccountFrozen" }) });
  if (tFrz) return Object.freeze({ ok: false, error: Object.freeze({ kind: "Billing.Ledger.TransferError.AccountFrozen" }) });
  if (fBal < amt) return Object.freeze({ ok: false, error: Object.freeze({ kind: "Billing.Ledger.TransferError.InsufficientFunds" }) });
  if (tBal > USD_MAX - amt) return Object.freeze({ ok: false, error: Object.freeze({ kind: "Billing.Ledger.TransferError.BalanceLimitExceeded" }) });

  return Object.freeze({
    ok: true,
    value: Object.freeze([
      Object.freeze({ id: fId, balance: handFmtDec(fBal - amt, 2), frozen: fFrz }),
      Object.freeze({ id: tId, balance: handFmtDec(tBal + amt, 2), frozen: tFrz }),
    ]),
  });
}

function handTransferInternalBatch(n, from, to, amount) {
  let f = from;
  let t = to;
  for (let i = 0; i < n; i++) {
    const r1 = handTransferRaw(f, t, amount);
    if (r1.fail) return r1;
    const r2 = handTransferRaw(r1[1], r1[0], amount);
    if (r2.fail) return r2;
    f = r2[1];
    t = r2[0];
  }
  return [f, t];
}

// --- Hand-written Inventory ---
const UNITS_MAX = 1_000_000_000;
const VERSION_MAX = 1_000_000_000_000;

function handReserveRaw(row, expectedVersion, qty) {
  if (row.version !== expectedVersion) return { fail: "VersionConflict" };
  if (row.available < qty) return { fail: "InsufficientStock" };
  if (row.version === VERSION_MAX) return { fail: "VersionLimitExceeded" };
  const avail = row.available - qty;
  const res = row.reserved + qty;
  const ver = row.version + 1;
  if (avail + res > UNITS_MAX) throw new Error("Invariant");
  return { available: avail, reserved: res, version: ver };
}

function handReserveValidated(row, expectedVersion, qty) {
  if (
    typeof row !== "object" || row === null || Array.isArray(row) ||
    Object.hasOwn(row, "__proto__") ||
    !Object.hasOwn(row, "available") || !Object.hasOwn(row, "reserved") || !Object.hasOwn(row, "version")
  ) {
    return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.TypeMismatch" }) });
  }
  const avail = row.available;
  const res = row.reserved;
  const ver = row.version;
  if (
    !Number.isSafeInteger(avail) || avail < 0 || avail > UNITS_MAX ||
    !Number.isSafeInteger(res) || res < 0 || res > UNITS_MAX ||
    !Number.isSafeInteger(ver) || ver < 0 || ver > VERSION_MAX ||
    avail + res > UNITS_MAX
  ) {
    return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.InvariantViolation" }) });
  }
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || expectedVersion > VERSION_MAX) {
    return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.RangeError" }) });
  }
  if (!Number.isSafeInteger(qty) || qty <= 0 || qty > UNITS_MAX) {
    return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.PreconditionViolation" }) });
  }
  if (ver !== expectedVersion) return Object.freeze({ ok: false, error: Object.freeze({ kind: "Inventory.Reserve.ReserveError.VersionConflict" }) });
  if (avail < qty) return Object.freeze({ ok: false, error: Object.freeze({ kind: "Inventory.Reserve.ReserveError.InsufficientStock" }) });
  if (ver === VERSION_MAX) return Object.freeze({ ok: false, error: Object.freeze({ kind: "Inventory.Reserve.ReserveError.VersionLimitExceeded" }) });
  return Object.freeze({
    ok: true,
    value: Object.freeze({ available: avail - qty, reserved: res + qty, version: ver + 1 }),
  });
}

function handReserveInternalBatch(n, row, qty) {
  let cur = row;
  for (let i = 0; i < n; i++) {
    cur = handReserveRaw(cur, cur.version, qty);
    if (cur.fail) return cur;
  }
  return cur;
}

// --- Hand-written Invoice ---
const UNIT_PRICE_MAX = 100_000_000;
const TAX_RATE_MAX = 3000;
const INVOICE_USD_MAX = 1_000_000_000_000_000;

function handInvoiceRaw(items, taxRate) {
  let subtotal = 0;
  for (let i = 0, len = items.length; i < len; i++) {
    const it = items[i];
    const line = it.unit_price * it.qty;
    if (line < 0 || line > INVOICE_USD_MAX) throw new Error("Bound");
    subtotal += line;
    if (subtotal > INVOICE_USD_MAX) throw new Error("Bound");
  }
  const prod = subtotal * taxRate;
  const tax =
    prod >= -9007199254740991 && prod <= 9007199254740991
      ? handRoundHalfEvenDiv(prod, 10000)
      : Number(handRoundHalfEvenBig(BigInt(subtotal) * BigInt(taxRate), 10000n));
  const grand = subtotal + tax;
  if (grand > INVOICE_USD_MAX) throw new Error("Bound");
  return { subtotal, tax, grand_total: grand };
}

function handInvoiceValidated(items, taxRateRaw) {
  if (!Array.isArray(items) || items.length > 500) {
    return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.PreconditionViolation" }) });
  }
  let bytes = 0;
  const priv = [];
  for (let i = 0, len = items.length; i < len; i++) {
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
    const priceRaw = it.unit_price;
    const qty = it.qty;
    if (typeof sku !== "string" || sku.length > 16_777_216 || !sku.isWellFormed()) {
      return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.InvalidUtf16" }) });
    }
    bytes += sku.length * 2;
    if (bytes > 33_554_432) return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.ByteLimitExceeded" }) });
    const unit_price = handParseDec53(priceRaw, 2, 0, UNIT_PRICE_MAX);
    if (unit_price === null || !Number.isSafeInteger(qty) || qty < 1 || qty > 10_000) {
      return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.RangeError" }) });
    }
    priv.push({ sku, unit_price, qty });
  }
  const taxRate = handParseDec53(taxRateRaw, 4, 0, TAX_RATE_MAX);
  if (taxRate === null) {
    return Object.freeze({ ok: false, error: Object.freeze({ kind: "Taut.Boundary.InvalidDecimal" }) });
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

function handInvoiceInternalBatch(n, items, taxRate) {
  let acc = { subtotal: 0, tax: 0, grand_total: 0 };
  for (let i = 0; i < n; i++) {
    acc = handInvoiceRaw(items, taxRate);
  }
  return acc;
}

// ============================================================================
// Benchmark Harness
// ============================================================================

let sink = 0;

function bench(name, fn, args, iterations, rounds = 7) {
  // Compile a dedicated monomorphic direct-call loop per workload (passing fn & args
  // directly rather than wrapping in a closure over `obj.mod.fn`) so V8 TurboFan /
  // JSC FTL see the true steady-state cost of calling the exported function.
  const warmupIters = Math.min(iterations, 50_000);
  const paramNames = args.map((_, i) => `a${i}`);
  const callArgs = paramNames.join(", ");
  const runner = new Function(
    "fn",
    "warmupIters",
    "iterations",
    "rounds",
    "perf",
    ...paramNames,
    `
    let s = 0;
    for (let i = 0; i < warmupIters; i++) {
      s ^= fn(${callArgs}).ok ? 1 : 0;
    }
    const samples = [];
    for (let r = 0; r < rounds; r++) {
      const t0 = perf.now();
      for (let i = 0; i < iterations; i++) {
        s ^= fn(${callArgs}).ok ? 1 : 0;
      }
      samples.push(((perf.now() - t0) * 1_000_000) / iterations);
    }
    samples.sort((a, b) => a - b);
    return { medianNs: samples[Math.floor(samples.length / 2)], s };
    `,
  );
  const { medianNs, s } = runner(fn, warmupIters, iterations, rounds, performance, ...args);
  sink ^= s;
  const opsPerSec = Math.round(1_000_000_000 / medianNs);
  return { name, medianNs, opsPerSec };
}

function benchRawBatch(name, fn, args, checkExpr, iterations, rounds = 7) {
  const warmupIters = Math.min(iterations, 100);
  const paramNames = args.map((_, i) => `a${i}`);
  const callArgs = paramNames.join(", ");
  const runner = new Function(
    "fn",
    "warmupIters",
    "iterations",
    "rounds",
    "perf",
    ...paramNames,
    `
    let s = 0;
    for (let i = 0; i < warmupIters; i++) {
      const r = fn(${callArgs});
      s ^= (${checkExpr}) ? 1 : 0;
    }
    const samples = [];
    for (let r = 0; r < rounds; r++) {
      const t0 = perf.now();
      for (let i = 0; i < iterations; i++) {
        const r = fn(${callArgs});
        s ^= (${checkExpr}) ? 1 : 0;
      }
      samples.push(((perf.now() - t0) * 1_000_000) / iterations);
    }
    samples.sort((a, b) => a - b);
    return { medianNs: samples[Math.floor(samples.length / 2)], s };
    `,
  );
  const { medianNs, s } = runner(fn, warmupIters, iterations, rounds, performance, ...args);
  sink ^= s;
  const opsPerSec = Math.round(1_000_000_000 / medianNs);
  return { name, medianNs, opsPerSec };
}

function formatRow(label, tautRes, handRes) {
  const ratio = tautRes.medianNs / handRes.medianNs;
  const pct = ((ratio - 1) * 100).toFixed(1);
  const sign = ratio >= 1 ? "+" : "";
  return [
    label.padEnd(32),
    `${tautRes.medianNs.toFixed(1)} ns`.padStart(11),
    `${handRes.medianNs.toFixed(1)} ns`.padStart(11),
    `${tautRes.opsPerSec.toLocaleString("en-US")} ops/s`.padStart(18),
    `${ratio.toFixed(2)}x (${sign}${pct}%)`.padStart(18),
  ].join(" | ");
}

async function main() {
  const runtimeName =
    typeof Bun !== "undefined"
      ? `Bun ${Bun.version} (JSC)`
      : `Node ${process.version} (V8 ${process.versions.v8})`;

  const [ledger, inventory, invoice, ledgerB, inventoryB, invoiceB] = await Promise.all([
    compileAndImport(ledgerSrc),
    compileAndImport(inventorySrc),
    compileAndImport(invoiceSrc),
    compileAndImport(ledgerBatchSrc),
    compileAndImport(inventoryBatchSrc),
    compileAndImport(invoiceBatchSrc),
  ]);

  console.log(`\n=== Taut Phase 0C Benchmark — ${runtimeName} ===\n`);

  console.log("Emitted Module Sizes (Self-Contained ESM):");
  for (const [name, obj] of [
    ["Billing.Ledger", ledger],
    ["Inventory.Reserve", inventory],
    ["Billing.Invoice", invoice],
  ]) {
    const rawBytes = Buffer.byteLength(obj.compiled.js, "utf8");
    const gzBytes = gzipSync(obj.compiled.js).length;
    const dtsBytes = Buffer.byteLength(obj.compiled.dts, "utf8");
    console.log(
      `  ${name.padEnd(20)} JS: ${String(rawBytes).padStart(6)} B (${String(gzBytes).padStart(4)} B gzip) | .d.ts: ${String(dtsBytes).padStart(5)} B`,
    );
  }

  // Test fixtures
  const fromAcc = { id: "acct-from-001", balance: "10000.00", frozen: false };
  const toAcc = { id: "acct-to-002", balance: "500.00", frozen: false };
  const fromAccRaw = { id: "acct-from-001", balance: 1_000_000, frozen: false };
  const toAccRaw = { id: "acct-to-002", balance: 50_000, frozen: false };

  const stockRow = { available: 500_000, reserved: 1000, version: 42 };
  const stockRowBatch = { available: 500_000_000, reserved: 0, version: 0 };

  const invoice50 = Array.from({ length: 50 }, (_, i) => ({
    sku: `SKU-${String(i).padStart(3, "0")}`,
    unit_price: "19.99",
    qty: (i % 5) + 1,
  }));
  const invoice50Raw = Array.from({ length: 50 }, (_, i) => ({
    sku: `SKU-${String(i).padStart(3, "0")}`,
    unit_price: 1999,
    qty: (i % 5) + 1,
  }));

  // Verify exact equivalence before timing
  const checkL1 = ledger.mod.transfer(fromAcc, toAcc, "125.50");
  const checkL2 = handTransferValidated(fromAcc, toAcc, "125.50");
  if (!checkL1.ok || !checkL2.ok || checkL1.value[0].balance !== checkL2.value[0].balance) {
    throw new Error("Ledger baseline mismatch!");
  }
  const checkI1 = inventory.mod.reserve(stockRow, 42, 5);
  const checkI2 = handReserveValidated(stockRow, 42, 5);
  if (!checkI1.ok || !checkI2.ok || checkI1.value.version !== checkI2.value.version) {
    throw new Error("Inventory baseline mismatch!");
  }
  const checkInv1 = invoice.mod.compute_totals(invoice50, "0.0825");
  const checkInv2 = handInvoiceValidated(invoice50, "0.0825");
  if (!checkInv1.ok || !checkInv2.ok || checkInv1.value.grand_total !== checkInv2.value.grand_total) {
    throw new Error("Invoice baseline mismatch!");
  }

  console.log("\nBenchmark Results (median of 7 rounds):");
  console.log(
    `${"Workload".padEnd(32)} | ${"Taut".padStart(11)} | ${"Hand-JS".padStart(11)} | ${"Taut Throughput".padStart(18)} | ${"Ratio (vs Hand)".padStart(18)}`,
  );
  console.log("-".repeat(102));

  // 1. Public Validated Facades
  const rLedPubTaut = bench("ledger.transfer (facade)", ledger.mod.transfer, [fromAcc, toAcc, "125.50"], 150_000);
  const rLedPubHand = bench("ledger.transfer (hand)", handTransferValidated, [fromAcc, toAcc, "125.50"], 150_000);
  console.log(formatRow("ledger.transfer (facade)", rLedPubTaut, rLedPubHand));

  const rInvPubTaut = bench("inventory.reserve (facade)", inventory.mod.reserve, [stockRow, 42, 5], 250_000);
  const rInvPubHand = bench("inventory.reserve (hand)", handReserveValidated, [stockRow, 42, 5], 250_000);
  console.log(formatRow("inventory.reserve (facade)", rInvPubTaut, rInvPubHand));

  const rTotPubTaut = bench("invoice.compute_totals 50 (fac)", invoice.mod.compute_totals, [invoice50, "0.0825"], 15_000);
  const rTotPubHand = bench("invoice.compute_totals 50 (hand)", handInvoiceValidated, [invoice50, "0.0825"], 15_000);
  console.log(formatRow("invoice.50 items (facade)", rTotPubTaut, rTotPubHand));

  // 2. Module-Internal Fast Path (batch of 10,000 internal ops per call so facade amortizes to ~0%)
  const N_INT = 10_000;
  const rLedIntTaut = benchRawBatch("ledger internal (2x10k)", ledgerB.mod.bench_internal, [N_INT, fromAcc, toAcc, "1.00"], "r.ok", 100);
  const rLedIntHand = benchRawBatch("ledger hand raw (2x10k)", handTransferInternalBatch, [N_INT, fromAccRaw, toAccRaw, 100], "r[0].balance > 0", 100);
  console.log(
    formatRow(
      "ledger (internal fast path)",
      { ...rLedIntTaut, medianNs: rLedIntTaut.medianNs / (2 * N_INT), opsPerSec: Math.round((rLedIntTaut.opsPerSec) * 2 * N_INT) },
      { ...rLedIntHand, medianNs: rLedIntHand.medianNs / (2 * N_INT), opsPerSec: Math.round((rLedIntHand.opsPerSec) * 2 * N_INT) },
    ),
  );

  const rInvIntTaut = benchRawBatch("inventory internal (10k)", inventoryB.mod.bench_internal, [N_INT, stockRowBatch, 1], "r.ok", 100);
  const rInvIntHand = benchRawBatch("inventory hand raw (10k)", handReserveInternalBatch, [N_INT, stockRowBatch, 1], "r.version > 0", 100);
  console.log(
    formatRow(
      "inventory (internal fast path)",
      { ...rInvIntTaut, medianNs: rInvIntTaut.medianNs / N_INT, opsPerSec: Math.round(rInvIntTaut.opsPerSec * N_INT) },
      { ...rInvIntHand, medianNs: rInvIntHand.medianNs / N_INT, opsPerSec: Math.round(rInvIntHand.opsPerSec * N_INT) },
    ),
  );

  const N_INV = 1_000;
  const rTotIntTaut = benchRawBatch("invoice 50 internal (1k)", invoiceB.mod.bench_internal, [N_INV, invoice50, "0.0825"], "r.ok", 200);
  const rTotIntHand = benchRawBatch("invoice 50 hand raw (1k)", handInvoiceInternalBatch, [N_INV, invoice50Raw, 825], "r.grand_total > 0", 200);
  console.log(
    formatRow(
      "invoice.50 (internal fast path)",
      { ...rTotIntTaut, medianNs: rTotIntTaut.medianNs / N_INV, opsPerSec: Math.round(rTotIntTaut.opsPerSec * N_INV) },
      { ...rTotIntHand, medianNs: rTotIntHand.medianNs / N_INV, opsPerSec: Math.round(rTotIntHand.opsPerSec * N_INV) },
    ),
  );

  console.log(`\n(anti-DCE sink=${sink})\n`);
}

await main();
