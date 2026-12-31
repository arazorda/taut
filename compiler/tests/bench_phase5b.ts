/**
 * Taut Phase 5B — Native C99 + Perceus RC Benchmark Suite (`bench_phase5b.ts`)
 *
 * Compares all 3 verified L3 cores (`ledger.transfer`, `inventory.reserve`, `invoice.50 items`)
 * compiled via `tautc build --c --verified --opt --ci` (`cc -std=c99 -O2`) directly against
 * hand-written exact-arithmetic C99 baselines (`cc -std=c99 -O2`) using `clock_gettime(CLOCK_MONOTONIC)`
 * inside an in-process C99 harness (zero process-spawn overhead).
 *
 * Usage:
 *   bun run compiler/tests/bench_phase5b.ts --bin <path-to-tautc>
 */

import { lockContracts } from "./rulesV1.ts";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const CORES_DIR = resolve(REPO_ROOT, "compiler/tests/cores");

function parseArg(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  return null;
}

const BIN = parseArg("--bin") ?? process.env.TAUTC_BIN ?? "";
if (!BIN || !existsSync(BIN)) {
  console.error("Usage: bench_phase5b.ts --bin <path-to-tautc>");
  process.exit(2);
}

const tmp = mkdtempSync(join(tmpdir(), "taut_bench5b_"));
try {
  function emitCore(name: string, rel: string, file: string): string {
    const dir = join(tmp, name);
    const out = join(tmp, `${name}_out`);
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), readFileSync(join(CORES_DIR, file), "utf8"), "utf8");
    lockContracts(BIN, dir);
    const r = spawnSync(BIN, ["build", "--c", "--verified", "--opt", "--ci", dir, "--out", out], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`emitCore(${name}) failed:\n${r.stderr}\n${r.stdout}`);
    return out;
  }

  function runHarness(name: string, outDir: string, harnessCode: string): number {
    const hFile = join(tmp, `h_${name}.c`);
    const exe = join(tmp, `h_${name}`);
    writeFileSync(hFile, harnessCode, "utf8");
    const cc = spawnSync("cc", ["-std=c99", "-O2", "-I", outDir, "-o", exe, hFile, join(outDir, "taut_module.c")], { encoding: "utf8" });
    if (cc.status !== 0) throw new Error(`cc harness(${name}) failed:\n${cc.stderr}`);
    const run = spawnSync(exe, [], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(`run harness(${name}) failed:\n${run.stderr}`);
    const ns = Number(run.stdout.trim().split(/\s+/)[0]);
    if (!Number.isFinite(ns)) throw new Error(`invalid harness output(${name}): ${run.stdout}`);
    return ns;
  }

  const lOut = emitCore("ledger", "src/Billing/Ledger.tt", "ledger.tt");
  const iOut = emitCore("inventory", "src/Inventory/Reserve.tt", "inventory.tt");
  const invOut = emitCore("invoice", "src/Billing/Invoice.tt", "invoice.tt");

  const tLedger = runHarness(
    "t_ledger",
    lOut,
    `#include <stdio.h>
#include <time.h>
#include "taut_module.h"
int main(void) {
  TautStr* sa = taut_str_new("acc-a");
  TautStr* sb = taut_str_new("acc-b");
  TautT_15_Billing_dLedger_Account a = { sa, 100000000LL, false };
  TautT_15_Billing_dLedger_Account b = { sb, 100000000LL, false };
  const int64_t N = 2000000;
  volatile int64_t sink = 0;
  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  for (int64_t i = 0; i < N; i++) {
    TautRes_0 r = taut_m_15_Billing_dLedger_transfer(a, b, 100LL);
    if (r.is_fail) return 1;
    a = r.v.ok.e1; b = r.v.ok.e0;
    sink = a.f_balance;
  }
  clock_gettime(CLOCK_MONOTONIC, &t1);
  double ns = ((t1.tv_sec - t0.tv_sec) * 1e9 + (t1.tv_nsec - t0.tv_nsec)) / (double)N;
  taut_str_dec(sa); taut_str_dec(sb);
  printf("%.2f %lld\\n", ns, (long long)sink);
  return 0;
}
`,
  );

  const hLedger = runHarness(
    "h_ledger",
    lOut,
    `#include <stdio.h>
#include <string.h>
#include <time.h>
#include "taut_rt.h"
typedef struct { TautStr* id; int64_t bal; bool frozen; } Acc;
static inline int step(Acc* a, Acc* b, int64_t amt) {
  if (a->id->len == 0 || b->id->len == 0) return 1;
  if (amt <= 0 || amt > 10000000000000LL) return 1;
  if (taut_str_eq(a->id, b->id)) return 2;
  if (a->frozen || b->frozen) return 3;
  if (a->bal < amt) return 4;
  if (b->bal > 10000000000000LL - amt) return 5;
  a->bal -= amt; b->bal += amt;
  return 0;
}
int main(void) {
  TautStr* sa = taut_str_new("acc-a");
  TautStr* sb = taut_str_new("acc-b");
  Acc a = { sa, 100000000LL, false };
  Acc b = { sb, 100000000LL, false };
  const int64_t N = 2000000;
  volatile int64_t sink = 0;
  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  for (int64_t i = 0; i < N; i++) {
    if (step(&a, &b, 100LL) != 0) return 1;
    Acc tmp = a; a = b; b = tmp;
    sink = a.bal;
  }
  clock_gettime(CLOCK_MONOTONIC, &t1);
  double ns = ((t1.tv_sec - t0.tv_sec) * 1e9 + (t1.tv_nsec - t0.tv_nsec)) / (double)N;
  taut_str_dec(sa); taut_str_dec(sb);
  printf("%.2f %lld\\n", ns, (long long)sink);
  return 0;
}
`,
  );

  const tInv = runHarness(
    "t_inventory",
    iOut,
    `#include <stdio.h>
#include <time.h>
#include "taut_module.h"
int main(void) {
  TautT_18_Inventory_dReserve_StockRow row = { 5000000LL, 0LL, 0LL };
  const int64_t N = 2000000;
  volatile int64_t sink = 0;
  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  for (int64_t i = 0; i < N; i++) {
    TautRes_0 r = taut_m_18_Inventory_dReserve_reserve(row, row.f_version, 1LL);
    if (r.is_fail) return 1;
    row = r.v.ok;
    sink = row.f_version;
  }
  clock_gettime(CLOCK_MONOTONIC, &t1);
  double ns = ((t1.tv_sec - t0.tv_sec) * 1e9 + (t1.tv_nsec - t0.tv_nsec)) / (double)N;
  printf("%.2f %lld\\n", ns, (long long)sink);
  return 0;
}
`,
  );

  const hInv = runHarness(
    "h_inventory",
    iOut,
    `#include <stdio.h>
#include <stdint.h>
#include <time.h>
typedef struct { int64_t avail, res, ver; } Row;
int main(void) {
  Row row = { 5000000LL, 0LL, 0LL };
  const int64_t N = 2000000;
  volatile int64_t sink = 0;
  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  for (int64_t i = 0; i < N; i++) {
    if (row.avail < 0 || row.res < 0 || row.avail + row.res > 1000000000LL) return 1;
    if (row.avail < 1 || row.ver == 1000000000000LL) return 2;
    row.avail -= 1; row.res += 1; row.ver += 1;
    sink = row.ver;
  }
  clock_gettime(CLOCK_MONOTONIC, &t1);
  double ns = ((t1.tv_sec - t0.tv_sec) * 1e9 + (t1.tv_nsec - t0.tv_nsec)) / (double)N;
  printf("%.2f %lld\\n", ns, (long long)sink);
  return 0;
}
`,
  );

  const tInvoice = runHarness(
    "t_invoice",
    invOut,
    `#include <stdio.h>
#include <time.h>
#include "taut_module.h"
int main(void) {
  TautArr* items = taut_arr_new(50, sizeof(TautT_16_Billing_dInvoice_LineItem), NULL, NULL);
  TautStr* sku = taut_str_new("SKU-1");
  for (int64_t k = 0; k < 50; k++) {
    TautT_16_Billing_dInvoice_LineItem it = { sku, 1000LL + k, 1LL + (k % 5) };
    items = taut_arr_push_owned(items, &it);
  }
  const int64_t N = 500000;
  volatile int64_t sink = 0;
  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  for (int64_t i = 0; i < N; i++) {
    TautT_16_Billing_dInvoice_InvoiceTotals tot = taut_m_16_Billing_dInvoice_compute__totals(items, 875LL);
    sink = tot.f_grand__total;
  }
  clock_gettime(CLOCK_MONOTONIC, &t1);
  double ns = ((t1.tv_sec - t0.tv_sec) * 1e9 + (t1.tv_nsec - t0.tv_nsec)) / (double)N;
  taut_arr_dec(items); taut_str_dec(sku);
  printf("%.2f %lld\\n", ns, (long long)sink);
  return 0;
}
`,
  );

  const hInvoice = runHarness(
    "h_invoice",
    invOut,
    `#include <stdio.h>
#include <time.h>
#include "taut_rt.h"
typedef struct { TautStr* sku; int64_t price, qty; } Item;
int main(void) {
  Item items[50];
  TautStr* sku = taut_str_new("SKU-1");
  for (int64_t k = 0; k < 50; k++) { items[k].sku = sku; items[k].price = 1000LL + k; items[k].qty = 1LL + (k % 5); }
  const int64_t N = 500000;
  volatile int64_t sink = 0;
  struct timespec t0, t1;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  for (int64_t i = 0; i < N; i++) {
    int64_t sub = 0;
    for (int64_t k = 0; k < 50; k++) sub += items[k].price * items[k].qty;
    int64_t tax = taut_dec_mul_round(sub, 2, 875LL, 4, 2, TAUT_ROUND_HALF_EVEN);
    sink = sub + tax;
  }
  clock_gettime(CLOCK_MONOTONIC, &t1);
  double ns = ((t1.tv_sec - t0.tv_sec) * 1e9 + (t1.tv_nsec - t0.tv_nsec)) / (double)N;
  taut_str_dec(sku);
  printf("%.2f %lld\\n", ns, (long long)sink);
  return 0;
}
`,
  );

  const rows = [
    { name: "ledger.transfer", taut: tLedger, hand: hLedger },
    { name: "inventory.reserve", taut: tInv, hand: hInv },
    { name: "invoice.50 items", taut: tInvoice, hand: hInvoice },
  ];
  console.log("=== Phase 5B Native C99 Benchmarks (cc -std=c99 -O2, in-process clock_gettime) ===");
  for (const r of rows) {
    console.log(`  ${r.name.padEnd(20)} taut=${r.taut.toFixed(2).padStart(7)} ns/op  handC=${r.hand.toFixed(2).padStart(7)} ns/op  ratio=${(r.taut / r.hand).toFixed(2)}x`);
  }
  console.log("PASS bench_phase5b");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
