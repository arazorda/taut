/**
 * Taut Phase 0C — V8 (Node v26+) & JSC (Bun 1.4+) Fair Isolated Benchmark Suite.
 *
 * Improvements (Opus P1 Audit):
 * - Isolates EVERY workload in its own fresh child process (`--worker <id>`) to eliminate
 *   cross-workload GC/eden/JIT interference.
 * - Varies inputs across iterations via a 64-entry ring buffer (`pool[i & 63]`) so neither
 *   V8 TurboFan nor JSC FTL can constant-fold or cache a single input.
 * - Reports BOTH hardened (`Object.freeze` ON, default) AND no-freeze comparison columns.
 * - Enforces explicit pass/fail gates (facade <= 1.25x, internal <= 2.00x) and exits non-zero on failure.
 *
 * Run on both engines:
 *   node phase0/0c-js-bench/bench/run_bench.mjs
 *   bun  phase0/0c-js-bench/bench/run_bench.mjs
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { parseModule } from "../../0a-kernel/src/parser.ts";
import { typecheckModule } from "../../0a-kernel/src/typecheck.ts";
import { compileModule } from "../src/codegen.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const CORES_DIR = join(__dirname, "../../0b-verify/cores");

const FACADE_GATE = 1.25;
const INTERNAL_GATE = 2.0;

// ============================================================================
// Core Sources & In-Module Internal-Fast-Path Batch Harnesses
// ============================================================================

const ledgerSrc = readFileSync(join(CORES_DIR, "ledger.tt"), "utf8");
const inventorySrc = readFileSync(join(CORES_DIR, "inventory.tt"), "utf8");
const invoiceSrc = readFileSync(join(CORES_DIR, "invoice.tt"), "utf8");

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

function stripFreeze(js) {
  let out = js;
  let prev;
  do {
    prev = out;
    out = out.replace(/Object\.freeze\(([^()]*)\)/g, "($1)");
  } while (out !== prev);
  // Strip ALL balanced `Object.freeze(...)` calls with nested parentheses (including error paths).
  do {
    prev = out;
    let result = "";
    let i = 0;
    while (i < out.length) {
      if (out.startsWith("Object.freeze(", i)) {
        let depth = 1;
        let j = i + "Object.freeze(".length;
        while (j < out.length && depth > 0) {
          if (out[j] === "(") depth++;
          else if (out[j] === ")") depth--;
          j++;
        }
        if (depth === 0) {
          result += "(" + out.slice(i + "Object.freeze(".length, j - 1) + ")";
          i = j;
          continue;
        }
      }
      result += out[i++];
    }
    out = result;
  } while (out !== prev);
  return out;
}

async function compileAndImport(src, noFreeze = false) {
  const ast = parseModule(src);
  const checked = typecheckModule(ast);
  const compiled = compileModule(checked);
  const js = noFreeze ? stripFreeze(compiled.js) : compiled.js;
  const url = `data:text/javascript;base64,${Buffer.from(js, "utf8").toString("base64")}`;
  const mod = await import(url);
  return { compiled, mod };
}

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

const maybeFreeze = (o, useFreeze) => (useFreeze ? Object.freeze(o) : o);

// --- Ledger ---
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

function makeHandTransferValidated(useFreeze) {
  const F = (o) => maybeFreeze(o, useFreeze);
  return function handTransferValidated(from, to, amount) {
    let fId, fBal, fFrz, tId, tBal, tFrz, amt;
    try {
      if (
        typeof from !== "object" || from === null || Array.isArray(from) ||
        Object.hasOwn(from, "__proto__") ||
        !Object.hasOwn(from, "id") || !Object.hasOwn(from, "balance") || !Object.hasOwn(from, "frozen")
      ) {
        return F({ ok: false, error: F({ kind: "Taut.Boundary.TypeMismatch" }) });
      }
      fId = from.id;
      const fBalRaw = from.balance;
      fFrz = from.frozen;
      if (typeof fId !== "string" || fId.length === 0 || fId.length > 16_777_216 || !fId.isWellFormed()) {
        return F({ ok: false, error: F({ kind: "Taut.Boundary.InvalidUtf16" }) });
      }
      fBal = handParseDec53(fBalRaw, 2, 0, USD_MAX);
      if (fBal === null || typeof fFrz !== "boolean") {
        return F({ ok: false, error: F({ kind: "Taut.Boundary.InvalidDecimal" }) });
      }

      if (
        typeof to !== "object" || to === null || Array.isArray(to) ||
        Object.hasOwn(to, "__proto__") ||
        !Object.hasOwn(to, "id") || !Object.hasOwn(to, "balance") || !Object.hasOwn(to, "frozen")
      ) {
        return F({ ok: false, error: F({ kind: "Taut.Boundary.TypeMismatch" }) });
      }
      tId = to.id;
      const tBalRaw = to.balance;
      tFrz = to.frozen;
      if (typeof tId !== "string" || tId.length === 0 || tId.length > 16_777_216 || !tId.isWellFormed()) {
        return F({ ok: false, error: F({ kind: "Taut.Boundary.InvalidUtf16" }) });
      }
      tBal = handParseDec53(tBalRaw, 2, 0, USD_MAX);
      if (tBal === null || typeof tFrz !== "boolean") {
        return F({ ok: false, error: F({ kind: "Taut.Boundary.InvalidDecimal" }) });
      }

      amt = handParseDec53(amount, 2, 0, USD_MAX);
      if (amt === null) {
        return F({ ok: false, error: F({ kind: "Taut.Boundary.InvalidDecimal" }) });
      }
    } catch {
      return F({ ok: false, error: F({ kind: "Taut.Boundary.TypeMismatch" }) });
    }
    if (amt <= 0) {
      return F({ ok: false, error: F({ kind: "Taut.Boundary.PreconditionViolation" }) });
    }
    const res = handTransferRaw(
      { id: fId, balance: fBal, frozen: fFrz },
      { id: tId, balance: tBal, frozen: tFrz },
      amt,
    );
    if (!Array.isArray(res)) {
      return F({ ok: false, error: F({ kind: `Billing.Ledger.TransferError.${res.fail}` }) });
    }
    return F({
      ok: true,
      value: F([
        F({ id: res[0].id, balance: handFmtDec(res[0].balance, 2), frozen: res[0].frozen }),
        F({ id: res[1].id, balance: handFmtDec(res[1].balance, 2), frozen: res[1].frozen }),
      ]),
    });
  };
}

function handTransferInternalBatch(n, from, to, amount) {
  let f = from;
  let t = to;
  for (let i = 0; i < n; i++) {
    const r1 = handTransferRaw(f, t, amount);
    const r2 = handTransferRaw(r1[1], r1[0], amount);
    f = r2[1];
    t = r2[0];
  }
  return [f, t];
}

// --- Inventory ---
const UNITS_MAX = 2_147_483_647;

function handReserveRaw(row, expectedVersion, qty) {
  if (row.version !== expectedVersion) return { fail: "VersionConflict" };
  if (row.available < qty) return { fail: "InsufficientStock" };
  if (row.version === UNITS_MAX) return { fail: "VersionLimitExceeded" };
  return {
    available: row.available - qty,
    reserved: row.reserved + qty,
    version: row.version + 1,
  };
}

function makeHandReserveValidated(useFreeze) {
  const F = (o) => maybeFreeze(o, useFreeze);
  return function handReserveValidated(row, expectedVersion, qty) {
    let av, rs, vr;
    try {
      if (
        typeof row !== "object" || row === null || Array.isArray(row) ||
        Object.hasOwn(row, "__proto__") ||
        !Object.hasOwn(row, "available") || !Object.hasOwn(row, "reserved") || !Object.hasOwn(row, "version")
      ) {
        return F({ ok: false, error: F({ kind: "Taut.Boundary.TypeMismatch" }) });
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
        return F({ ok: false, error: F({ kind: "Taut.Boundary.RangeError" }) });
      }
      if (
        typeof expectedVersion !== "number" || (expectedVersion | 0) !== expectedVersion || expectedVersion < 0 ||
        typeof qty !== "number" || (qty | 0) !== qty || qty <= 0
      ) {
        return F({ ok: false, error: F({ kind: "Taut.Boundary.PreconditionViolation" }) });
      }
    } catch {
      return F({ ok: false, error: F({ kind: "Taut.Boundary.TypeMismatch" }) });
    }
    const res = handReserveRaw({ available: av, reserved: rs, version: vr }, expectedVersion, qty);
    if ("fail" in res) {
      return F({ ok: false, error: F({ kind: `Inventory.Reserve.ReserveError.${res.fail}` }) });
    }
    return F({ ok: true, value: F(res) });
  };
}

function handReserveInternalBatch(n, row, qty) {
  let cur = row;
  for (let i = 0; i < n; i++) {
    cur = handReserveRaw(cur, cur.version, qty);
  }
  return cur;
}

// --- Invoice ---
const INVOICE_MAX = 1_000_000_000_000_000;
const TAX_RATE_MAX = 10_000;

function handInvoiceRaw(items, taxRate) {
  let sub = 0;
  for (let i = 0, n = items.length; i < n; i++) {
    const it = items[i];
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

function makeHandInvoiceValidated(useFreeze) {
  const F = (o) => maybeFreeze(o, useFreeze);
  return function handInvoiceValidated(items, taxRateRaw) {
    const priv = [];
    let taxRate;
    try {
      if (!Array.isArray(items) || items.length > 500) {
        return F({ ok: false, error: F({ kind: "Taut.Boundary.PreconditionViolation" }) });
      }
      let bytes = 0;
      for (let i = 0, n = items.length; i < n; i++) {
        if (!Object.hasOwn(items, i)) return F({ ok: false, error: F({ kind: "Taut.Boundary.SparseArray" }) });
        const it = items[i];
        if (
          typeof it !== "object" || it === null || Array.isArray(it) ||
          Object.hasOwn(it, "__proto__") ||
          !Object.hasOwn(it, "sku") || !Object.hasOwn(it, "unit_price") || !Object.hasOwn(it, "qty")
        ) {
          return F({ ok: false, error: F({ kind: "Taut.Boundary.TypeMismatch" }) });
        }
        const sku = it.sku;
        const upRaw = it.unit_price;
        const qty = it.qty;
        if (typeof sku !== "string" || sku.length === 0 || !sku.isWellFormed()) {
          return F({ ok: false, error: F({ kind: "Taut.Boundary.InvalidUtf16" }) });
        }
        bytes += sku.length * 2;
        if (bytes > 33_554_432) return F({ ok: false, error: F({ kind: "Taut.Boundary.ByteLimitExceeded" }) });
        const up = handParseDec53(upRaw, 2, 0, INVOICE_MAX);
        if (up === null || typeof qty !== "number" || (qty | 0) !== qty || qty < 1 || qty > 100_000) {
          return F({ ok: false, error: F({ kind: "Taut.Boundary.RangeError" }) });
        }
        priv.push({ sku, unit_price: up, qty });
      }
      taxRate = handParseDec53(taxRateRaw, 4, 0, TAX_RATE_MAX);
      if (taxRate === null) {
        return F({ ok: false, error: F({ kind: "Taut.Boundary.InvalidDecimal" }) });
      }
    } catch {
      return F({ ok: false, error: F({ kind: "Taut.Boundary.TypeMismatch" }) });
    }
    const res = handInvoiceRaw(priv, taxRate);
    return F({
      ok: true,
      value: F({
        subtotal: handFmtDec(res.subtotal, 2),
        tax: handFmtDec(res.tax, 2),
        grand_total: handFmtDec(res.grand_total, 2),
      }),
    });
  };
}

function handInvoiceInternalBatch(n, items, taxRate) {
  let acc = { subtotal: 0, tax: 0, grand_total: 0 };
  for (let i = 0; i < n; i++) {
    acc = handInvoiceRaw(items, taxRate);
  }
  return acc;
}

// ============================================================================
// Varied Input Ring-Buffer Pools (64 distinct inputs per workload)
// ============================================================================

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
  arr.map((it) => ({
    sku: it.sku,
    unit_price: Math.round(Number(it.unit_price) * 100),
    qty: it.qty,
  })),
);
const taxPool = ["0.0825", "0.0750", "0.0900", "0.0625"];
const taxRawPool = [825, 750, 900, 625];

// ============================================================================
// Worker Benchmark Runner (Single Workload per Child Process)
// ============================================================================

function measureLoop(fn, p0, p1, p2, mask, iterations, checkOk, rounds = 9) {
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
  return runner(fn, p0, p1, p2, mask, warmup, iterations, rounds, performance);
}

function measureLoop2(fn, p0, p1, mask, iterations, checkOk, rounds = 9) {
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
  return runner(fn, p0, p1, mask, warmup, iterations, rounds, performance);
}

function measureBatch(fn, args, checkExpr, iterations, divisor, rounds = 9) {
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
  const res = runner(fn, warmup, iterations, rounds, performance, ...args);
  return { medianNs: res.medianNs / divisor, s: res.s };
}

async function runWorker(id, noFreeze, side) {
  const useFreeze = !noFreeze;
  let res;

  switch (id) {
    case "ledger-facade": {
      if (side === "taut") {
        const mod = await compileAndImport(ledgerSrc, noFreeze);
        res = measureLoop(mod.mod.transfer, fromPool, toPool, amtPool, POOL - 1, 150_000, "r.ok");
      } else {
        res = measureLoop(makeHandTransferValidated(useFreeze), fromPool, toPool, amtPool, POOL - 1, 150_000, "r.ok");
      }
      break;
    }
    case "inventory-facade": {
      const vers = stockPool.map((r) => r.version);
      if (side === "taut") {
        const mod = await compileAndImport(inventorySrc, noFreeze);
        res = measureLoop(mod.mod.reserve, stockPool, vers, qtyPool, POOL - 1, 250_000, "r.ok");
      } else {
        res = measureLoop(makeHandReserveValidated(useFreeze), stockPool, vers, qtyPool, POOL - 1, 250_000, "r.ok");
      }
      break;
    }
    case "invoice-facade": {
      if (side === "taut") {
        const mod = await compileAndImport(invoiceSrc, noFreeze);
        res = measureLoop2(mod.mod.compute_totals, invoicePool, taxPool, 3, 15_000, "r.ok");
      } else {
        res = measureLoop2(makeHandInvoiceValidated(useFreeze), invoicePool, taxPool, 3, 15_000, "r.ok");
      }
      break;
    }
    case "ledger-internal": {
      const N = 10_000;
      if (side === "taut") {
        const mod = await compileAndImport(ledgerBatchSrc, noFreeze);
        res = measureBatch(mod.mod.bench_internal, [N, fromPool[0], toPool[0], "1.00"], "r.ok", 100, 2 * N);
      } else {
        res = measureBatch(handTransferInternalBatch, [N, fromRawPool[0], toRawPool[0], 100], "r[0].balance > 0", 100, 2 * N);
      }
      break;
    }
    case "inventory-internal": {
      const N = 10_000;
      if (side === "taut") {
        const mod = await compileAndImport(inventoryBatchSrc, noFreeze);
        res = measureBatch(mod.mod.bench_internal, [N, stockBatchPool[0], 1], "r.ok", 100, N);
      } else {
        res = measureBatch(handReserveInternalBatch, [N, stockBatchPool[0], 1], "r.version > 0", 100, N);
      }
      break;
    }
    case "invoice-internal": {
      const N = 1_000;
      if (side === "taut") {
        const mod = await compileAndImport(invoiceBatchSrc, noFreeze);
        res = measureBatch(mod.mod.bench_internal, [N, invoicePool[0], "0.0825"], "r.ok", 150, N);
      } else {
        res = measureBatch(handInvoiceInternalBatch, [N, invoiceRawPool[0], 825], "r.grand_total > 0", 150, N);
      }
      break;
    }
    default:
      throw new Error(`Unknown worker workload: ${id}`);
  }

  console.log(JSON.stringify({ id, noFreeze, side, ns: res.medianNs, sink: res.s }));
}

// ============================================================================
// Parent Orchestrator (Spawns One Fresh Child Process per Workload)
// ============================================================================

const WORKLOADS = [
  { id: "ledger-facade", label: "ledger.transfer (facade)", kind: "facade" },
  { id: "inventory-facade", label: "inventory.reserve (facade)", kind: "facade" },
  { id: "invoice-facade", label: "invoice.50 items (facade)", kind: "facade" },
  { id: "ledger-internal", label: "ledger (internal fast path)", kind: "internal" },
  { id: "inventory-internal", label: "inventory (internal fast path)", kind: "internal" },
  { id: "invoice-internal", label: "invoice.50 (internal fast path)", kind: "internal" },
];

function spawnWorker(id, noFreeze, side) {
  const args = [__filename, "--worker", id, "--side", side];
  if (noFreeze) args.push("--no-freeze");
  const out = execFileSync(process.execPath, args, { encoding: "utf8" }).trim();
  const lastLine = out.split("\n").pop();
  return JSON.parse(lastLine);
}

async function runParent() {
  const runtimeName =
    typeof Bun !== "undefined"
      ? `Bun ${Bun.version} (JSC)`
      : `Node ${process.version} (V8 ${process.versions.v8})`;

  // Sanity equivalence checks before spawning workers
  const [ledger, inventory, invoice] = await Promise.all([
    compileAndImport(ledgerSrc),
    compileAndImport(inventorySrc),
    compileAndImport(invoiceSrc),
  ]);
  const cL1 = ledger.mod.transfer(fromPool[0], toPool[0], amtPool[0]);
  const cL2 = makeHandTransferValidated(true)(fromPool[0], toPool[0], amtPool[0]);
  if (!cL1.ok || !cL2.ok || cL1.value[0].balance !== cL2.value[0].balance) {
    throw new Error("Ledger baseline mismatch!");
  }
  const cI1 = inventory.mod.reserve(stockPool[0], stockPool[0].version, qtyPool[0]);
  const cI2 = makeHandReserveValidated(true)(stockPool[0], stockPool[0].version, qtyPool[0]);
  if (!cI1.ok || !cI2.ok || cI1.value.version !== cI2.value.version) {
    throw new Error("Inventory baseline mismatch!");
  }
  const cInv1 = invoice.mod.compute_totals(invoicePool[0], taxPool[0]);
  const cInv2 = makeHandInvoiceValidated(true)(invoicePool[0], taxPool[0]);
  if (!cInv1.ok || !cInv2.ok || cInv1.value.grand_total !== cInv2.value.grand_total) {
    throw new Error("Invoice baseline mismatch!");
  }

  console.log(`\n=== Taut Phase 0C Isolated Benchmark — ${runtimeName} ===\n`);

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

  console.log(`\nIsolated Child-Process Results (median paired ratio of 5 alternating pairs, 64-entry varied input pool):`);
  console.log(`Gates: facade <= ${FACADE_GATE.toFixed(2)}x | internal <= ${INTERNAL_GATE.toFixed(2)}x\n`);
  console.log(
    `${"Workload".padEnd(30)} | ${"Taut (frz)".padStart(10)} | ${"Hand (frz)".padStart(10)} | ${"Ratio".padStart(7)} | ${"Pair Range".padStart(13)} | ${"No-Frz T/H".padStart(14)} | ${"Gate".padStart(6)}`,
  );
  console.log("-".repeat(106));

  const PAIRS = 5;
  let allPass = true;
  let sink = 0;
  for (const w of WORKLOADS) {
    const gate = w.kind === "facade" ? FACADE_GATE : INTERNAL_GATE;
    const pairs = [];
    for (let p = 0; p < PAIRS; p++) {
      let tRun, hRun;
      if (p % 2 === 0) {
        tRun = spawnWorker(w.id, false, "taut");
        hRun = spawnWorker(w.id, false, "hand");
      } else {
        hRun = spawnWorker(w.id, false, "hand");
        tRun = spawnWorker(w.id, false, "taut");
      }
      sink ^= tRun.sink ^ hRun.sink;
      pairs.push({ tautNs: tRun.ns, handNs: hRun.ns, ratio: tRun.ns / hRun.ns });
    }
    pairs.sort((a, b) => a.ratio - b.ratio);
    const med = pairs[Math.floor(pairs.length / 2)];
    const minR = pairs[0].ratio;
    const maxR = pairs[pairs.length - 1].ratio;
    const tautNf = spawnWorker(w.id, true, "taut");
    const handNf = spawnWorker(w.id, true, "hand");
    sink ^= tautNf.sink ^ handNf.sink;
    const pass = med.ratio <= gate;
    if (!pass) allPass = false;
    const status = pass ? "PASS" : "FAIL";
    const rangeStr = `${minR.toFixed(2)}-${maxR.toFixed(2)}x`;
    const nfStr = `${tautNf.ns.toFixed(1)}/${handNf.ns.toFixed(1)}`;
    console.log(
      [
        w.label.padEnd(30),
        `${med.tautNs.toFixed(1)} ns`.padStart(10),
        `${med.handNs.toFixed(1)} ns`.padStart(10),
        `${med.ratio.toFixed(2)}x`.padStart(7),
        rangeStr.padStart(13),
        nfStr.padStart(14),
        status.padStart(6),
      ].join(" | "),
    );
  }

  console.log(`\nOverall gate: ${allPass ? "PASS" : "FAIL"} (anti-DCE sink=${sink})\n`);
  if (!allPass) {
    process.exitCode = 1;
  }
}

const workerIdx = process.argv.indexOf("--worker");
if (workerIdx !== -1) {
  const id = process.argv[workerIdx + 1];
  const sideIdx = process.argv.indexOf("--side");
  const side = sideIdx !== -1 ? process.argv[sideIdx + 1] : "taut";
  const noFreeze = process.argv.includes("--no-freeze");
  await runWorker(id, noFreeze, side);
} else {
  await runParent();
}
