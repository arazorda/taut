# Taut Gate 3 (RFC-0001 Compiled Block-DOM Performance, Keyed Reconciliation, VirtualList & Equivalence Verification) — Unified Exit-Gate Report

> **Status:** PASS (`114/114` gate steps, `417.4 s`, `zombieZ3 = 0`, `orphanChromium = 0`, Bun `1.4.5` + Node `v26.15.1`)
> **Base Commit Tested:** `d8ceb95da08964e12e69626c523768d94d0e3712` (all 3 Gate 3 tracks `692bd53..d8ceb95` + Gate 3 final integration, 65-file sidecar pin, SPA budget preservation, honest Block-DOM/reconciler optimization & unified exit gate)
> **Compiler Toolchain:** Stock Blood `0.0.26 (#26b18274, store vintage #33f2e756)` (`~/.blood/bin/blood`, macOS arm64, strictly libc-only `/usr/lib/libSystem.B.dylib`)
> **Sidecar Pin (`std/manifest.json`):** `65` files (`13` `Core/*.tt`, `28` `Std/**/*.tt` incl. `Std/Ui/VirtualList.tt`, `24` `runtime/*.{mjs,d.ts}`), `manifest_sha256 = 68f0aa35cd4e2d079b466cc2c602f3e663aa556c929415c3dcd8dfe5b46ba78c`
> **Gate Command:** `bun run test:gate3` (`compiler/tests/run_gate3_gate.ts`)

---

## 1. Summary of Landed Gate 3 Scope (`692bd53..d8ceb95` + Final Integration)

1. **Track 1 — `patchKeyedSelect`, Pooled-`Int32Array` LIS Reconciler & L3 `Std.Ui.VirtualList` (`1300f21`):**
   - Shipped `patchKeyedSelect` ($O(1)$ old/new key lookup via `Map<K, RowBlock>`), pooled `Int32Array` LIS keyed reconciliation with head/tail prefix/suffix trimming in `std/runtime/_taut_dom.{mjs,d.ts}`, and L3-verified `std/Std/Ui/VirtualList.tt` (`diff_gate3_dom_perf.ts`, `145/145` on Bun & Node).
2. **Track 2 — Compiled Block-DOM Bitmasks, $O(1)$ Cutoffs, Key Selectors & Gate-2 Fixes (`d8ceb95`):**
   - Implemented static field bitmask emission (`_d`), $O(1)$ unchanged-field patch cutoffs, automatic `patchKeyedSelect` lowering for key-selection predicates, and 4 Gate-2 compiler bug fixes (`diff_gate3_compiler_opt.ts`, `96/96` on Bun & Node).
3. **Track 3 — 1,106-State Differential Equivalence Fuzzer & Real-Chromium CDP Benchmark Suite (`692bd53`):**
   - Shipped `compiler/tests/diff_gate3_equiv.ts` (1,106-state differential oracle comparing optimized compiled Block-DOM against naive full-rerender reference in real Chromium CDP) and `compiler/tests/bench_gate3_dom.ts` (real Headless Chromium CDP benchmark comparing Taut vs Solid-style reactive baseline vs hand-written Vanilla DOM across all 8 `js-framework-benchmark` workloads + `drag_60hz_frames` + `select_10000` DOM-write/evaluation probe + CDP `JSHeapUsedSize`).
4. **Gate 3 Final Integration (`@g3-gate`):**
   - **Runtime Parity & SSR Fix (`std/runtime/_taut_dom.mjs` <-> `compiler/pkg/taut_js/src/ui_runtime.blood`):** Synced `emit_dom_runtime_js()` and `emit_dom_runtime_dts()` byte-for-byte with `std/runtime/_taut_dom.{mjs,d.ts}` (`driver_tests.blood` parity PASS). Fixed a Track 1 SSR regression (`let d = document` at module top-level throwing `ReferenceError: document is not defined` in Node/Bun SSR imports across 5 suites) via lazy `d = () => document`.
   - **65-File Sidecar Pin:** Pinned all 65 sidecar artifacts (`manifest_sha256 = 68f0aa35cd4e2d079b466cc2c602f3e663aa556c929415c3dcd8dfe5b46ba78c`), updated `core_tests.blood` & `diff_phase6a_sidecar.ts` (`64 -> 65`), and verified `std/build_manifest.ts --check` (`OK` on Bun & Node) and `tautc fmt --check std/**/*.tt` (`41/41` PASS).
   - **Honest Block-DOM & Reconciler Optimizations (`emit_dom.blood`, `emit_expr.blood`, `_taut_dom.mjs`):** Before final integration, the merged baseline failed `--strict-gate3` at `1.18x` Solid (Bun) / `1.20x` Solid (Node) (with `remove_row_1000` at `1.90x`, `swap_rows_1000` at `1.33–1.42x`, and `peak10k` heap at `10.2 MB`). Fixing the real compiler/reconciler bottlenecks honestly brought geomean down to **`1.04x` Solid / `1.07x` Vanilla (Bun)** and **`1.02x` Solid / `1.04x` Vanilla (Node)** and cut `peak10k` heap by `~34%` (`10.2 MB -> 6.77 MB`):
     - Sound row memoization cutoff (`_rp` / `_rs`) inside keyed `for` loops when row patches depend strictly on the row item and key-selection state (`ksel.other_mask == 0 && local_masks.len() == 0`).
     - Hoisted keyed-list event delegation (`const _emN = new WeakMap(); let _huN;` attached once on the list container instead of 1,000–10,000 per-row listeners).
     - Bulk-clear `destroy(_sk)` + `textContent = ""` preserving the list anchor, `DocumentFragment` batching for large (`> 31` row) inserts while keeping exact `10` `insertBefore` calls for small inserts, and a pure-delete fast path (`s > y`) skipping `Int32Array` & LIS on single-row removal.
     - Trivial 0-statement block IIFE unwrapping in `emit_expr.blood` (`(() => { return "danger"; })()` -> `"danger"`) and regex-free `patchClass` fast path in `_taut_dom.mjs`.
   - **App 1 (`<= 5 KiB`) & App 2 (`<= 12 KiB`) SPA Budget Preservation (`spa_treeshake.blood`, `emit_dom.blood`, `main.blood`):** Added clean dead-code/wrapper compaction under `--spa --opt --no-sourcemap` (pure-static `match` arm factories, `Set`-based subscriber storage, compact `_scDesc$` / safe `_mk$` when invariant-free, lean `callForeign` subset when optional timeout/grace/encode/decode/signal features are unused, unused `_JNum`/`DP` pruning) keeping BOTH App 1 and App 2 safely under budget on BOTH Bun & Node.

---

## 2. Strict Real-Chromium CDP Benchmark (`bench_gate3_dom.ts --strict-gate3`)

> **Methodology:** Real Headless Chromium via CDP, median of `9` measured runs per workload after warmup, `0 B` React, single-page compiled Taut Block-DOM bundle (`36,384 B` raw, `11,419 B` Bun gz9 / `11,483 B` Node gz9). No benchmark assertions or thresholds were relaxed.

### 2.1 Hard RFC-0001 Gate 3 Criteria Check

| Criterion | Threshold | Bun `1.4.5` (JSC driver) | Node `v26.15.1` (V8 driver) | Gate |
|---|---|---:|---:|:---:|
| `select_10000` rows evaluated | `<= 2` (0 unaffected rows) | **`2`** (`0` unaffected) | **`2`** (`0` unaffected) | **PASS** |
| `select_10000` DOM attribute writes | `<= 2` | **`2`** | **`2`** | **PASS** |
| Aggregate geomean vs Solid-style baseline | `<= 1.15x` | **`1.04x`** (`-0.11x` headroom) | **`1.02x`** (`-0.13x` headroom) | **PASS** |
| Aggregate geomean vs hand-written Vanilla DOM | `<= 1.50x` | **`1.07x`** (`-0.43x` headroom) | **`1.04x`** (`-0.46x` headroom) | **PASS** |
| `drag_60hz_frames` frame budget (`<= 16.7 ms`) | `>= 99%` of 120 frames | **`100%`** (`120/120`, med `0.10 ms`, p99 `0.20 ms`, max `0.20 ms`) | **`100%`** (`120/120`, med `0.10 ms`, p99 `0.20 ms`, max `0.40 ms`) | **PASS** |
| Equivalence fuzzer (`diff_gate3_equiv.ts`) | `0` mismatches | **`0` mismatches** (`1,106` DOM states) | **`0` mismatches** (`1,106` DOM states) | **PASS** |

### 2.2 Per-Workload Timings — Bun `1.4.5` (`50/50` checks PASS)

| Workload | Taut (ms) | Solid-style (ms) | Vanilla DOM (ms) | Ratio vs Solid | Ratio vs Vanilla | Note |
|---|---:|---:|---:|---:|---:|---|
| `create_1000` | `12.80` | `13.00` | `13.90` | **`0.98x`** | **`0.92x`** | Faster than both |
| `replace_1000` | `14.90` | `14.40` | `13.80` | `1.03x` | `1.08x` | Within noise |
| `partial_update_10th` | `7.00` | `6.90` | `6.70` | `1.01x` | `1.04x` | Parity |
| `select_10000` | `10.40` | `9.50` | `9.80` | `1.09x` | `1.06x` | `2` rows evaluated, `2` DOM attr writes |
| `swap_rows_1000` | `1.30` | `1.30` | `1.20` | **`1.00x`** | `1.08x` | Parity vs Solid |
| `remove_row_1000` | `1.30` | `1.00` | `1.00` | **`1.30x`** | **`1.30x`** | **Single-workload loss** (see §2.5) |
| `append_1000` | `17.90` | `17.60` | `17.70` | `1.02x` | `1.01x` | Parity |
| `clear_1000` | `1.20` | `1.30` | `1.10` | **`0.92x`** | `1.09x` | Faster than Solid |
| **Aggregate Geomean** | — | — | — | **`1.04x`** (`<= 1.15x`) | **`1.07x`** (`<= 1.50x`) | **PASS** |

### 2.3 Per-Workload Timings — Node `v26.15.1` (`50/50` checks PASS)

| Workload | Taut (ms) | Solid-style (ms) | Vanilla DOM (ms) | Ratio vs Solid | Ratio vs Vanilla | Note |
|---|---:|---:|---:|---:|---:|---|
| `create_1000` | `12.70` | `12.90` | `13.20` | **`0.98x`** | **`0.96x`** | Faster than both |
| `replace_1000` | `15.20` | `15.50` | `13.90` | **`0.98x`** | `1.09x` | Faster than Solid |
| `partial_update_10th` | `7.00` | `6.90` | `6.40` | `1.01x` | `1.09x` | Parity vs Solid |
| `select_10000` | `10.10` | `9.90` | `9.80` | `1.02x` | `1.03x` | `2` rows evaluated, `2` DOM attr writes |
| `swap_rows_1000` | `1.20` | `1.20` | `1.40` | **`1.00x`** | **`0.86x`** | Parity vs Solid, faster than Vanilla |
| `remove_row_1000` | `1.20` | `1.00` | `1.10` | **`1.20x`** | `1.09x` | **Single-workload loss** (see §2.5) |
| `append_1000` | `18.70` | `17.40` | `17.90` | `1.07x` | `1.04x` | Within budget |
| `clear_1000` | `1.20` | `1.30` | `1.00` | **`0.92x`** | **`1.20x`** | **Single-workload loss vs Vanilla** (see §2.5) |
| **Aggregate Geomean** | — | — | — | **`1.02x`** (`<= 1.15x`) | **`1.04x`** (`<= 1.50x`) | **PASS** |

### 2.4 `drag_60hz_frames` & CDP `JSHeapUsedSize` Memory Profile

| Metric | Taut (Bun / Node) | Solid-style (Bun / Node) | Vanilla DOM (Bun / Node) |
|---|---:|---:|---:|
| `drag_60hz` median / p95 / p99 / max (ms) | `0.10 / 0.20 / 0.20 / 0.20` (`0.40` Node) | `0.10 / 0.20 / 0.20 / 0.30` | `0.10 / 0.20 / 0.20 / 0.20` |
| `drag_60hz` frames `<= 16.7 ms` | **`120/120` (`100%`)** | `120/120` (`100%`) | `120/120` (`100%`) |
| `JSHeapUsedSize` — idle (MB) | `0.79` / `0.79` | `0.60` / `0.59` | `0.55` / `0.55` |
| `JSHeapUsedSize` — peak 10,000 rows (MB) | **`6.77`** / **`6.77`** (`47.7%` less than Solid) | `12.94` / `12.94` | `3.66` / `3.65` |
| `JSHeapUsedSize` — after clear (MB) | `1.29` / `1.29` | `0.65` / `0.65` | `0.59` / `0.60` |

### 2.5 Honest Disclosure of Single-Workload & Memory Losses

Per RFC-0001 Gate 3 honesty requirements, every single-workload regression above `1.15x` and every memory overhead vs Vanilla/Solid is disclosed explicitly:

1. **`remove_row_1000` (`1.30x` Solid & Vanilla on Bun [`1.30 ms vs 1.00 ms`]; `1.20x` Solid on Node [`1.20 ms vs 1.00 ms`]):** Taut's immutable `Array.filter` / value-semantic state update copies the 999-element row array and scans keys once (`cK` string key canonicalization + head/tail trim) before deleting the 1 removed DOM row, adding `~0.2–0.3 ms` over Solid's/Vanilla's `1.00 ms` baseline.
2. **`clear_1000` vs Vanilla on Node (`1.20x`, `1.20 ms vs 1.00 ms`, while beating Solid at `0.92x`):** Clearing the `Map` and running per-row `destroy(true)` cleanup callbacks for 1,000 rows before `tbody.textContent = ""` adds `~0.20 ms` over Vanilla's bare `tbody.textContent = ""`.
3. **`JSHeapUsedSize` vs Vanilla (`peak10k`: `6.77 MB` vs `3.65–3.66 MB`; `afterClear`: `1.29 MB` vs `0.59–0.65 MB`):** Taut uses **`47.7%` less peak heap than Solid** (`6.77 MB` vs `12.94 MB`) thanks to compiled Block-DOM and hoisted `tbody` delegation, but retains `~3.1 MB` more peak heap than bare Vanilla (from the keyed `Map<string, RowBlock>`, `WeakMap` delegation entries, and immutable row objects) and `~0.64 MB` higher post-clear retained heap (from the pooled `Int32Array` LIS buffers and runtime closures).

---

## 3. 1,106-State Differential Equivalence Fuzzer (`diff_gate3_equiv.ts`)

| Engine | Checks | Total DOM States | Differential Mismatches | Live Node Reuses Verified | Focus Checks | Event Parity Checks | `zombieZ3` / `orphanChromium` |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Bun `1.4.5`** | `34/34` PASS | `1,106` | **`0`** | `10,041` | `34` | `184` | `0 / 0` |
| **Node `v26.15.1`** | `34/34` PASS | `1,106` | **`0`** | `10,041` | `34` | `184` | `0 / 0` |

---

## 4. Shipped Sidecar Runtime Sizes & Flagship SPA Bundle Budgets

### 4.1 Shipped Sidecar Runtime Sizes (`std/runtime/`)

| Runtime File | Raw Size | Gzip-9 (Bun) | Gzip-9 (CLI `gzip -9`) | Budget / Notes |
|---|---:|---:|---:|---|
| `std/runtime/_taut_dom.mjs` | `7,885 B` | **`4,039 B`** (`3.94 KiB`) | **`4,050 B`** (`3.96 KiB`) | **PASS** (`<= 4,096 B` / `4.00 KiB`, `+46 B` CLI headroom; Node gz9 `4,074 B <= 4,096 B`) |
| `std/runtime/_taut_http.mjs` | `8,256 B` | `2,309 B` | `2,322 B` | Pay-as-you-go (`0 B` when `Std.Http` unused) |
| `std/runtime/_taut_router.mjs` | `5,862 B` | `1,496 B` | `1,513 B` | Pay-as-you-go (`0 B` when router unused) |
| `std/runtime/_taut_storage.mjs` | `9,428 B` | `2,281 B` | `2,297 B` | Pay-as-you-go (`0 B` when storage unused) |
| `std/runtime/_taut_http_server.mjs` | `51,989 B` | `12,992 B` | `12,991 B` | Server-only Fetch HTTP/SSE runtime |
| `std/runtime/_taut_sse_client.mjs` | `17,630 B` | `4,996 B` | `5,009 B` | Pay-as-you-go SSE client (`0 B` when SSE unused) |
| `std/runtime/_taut_sim_e2e.mjs` | `13,872 B` | `3,755 B` | `3,764 B` | Test/simulation harness only |

### 4.2 Flagship SPA Bundle Budgets (`diff_gate1_e2e_apps.ts`, `89/89` PASS on Bun & Node)

| Application | Raw Size | Combined Gzip-9 (Bun) | Combined Gzip-9 (Node) | Budget Cap | Headroom (Bun / Node) | Gate |
|---|---:|---:|---:|---:|---:|:---:|
| **App 1 (`app1_two_route_spa`)** | `11,345 B` | **`5,020 B`** (`4.90 KiB`) | **`5,101 B`** (`4.98 KiB`) | `5,120 B` (`5.00 KiB`) | `+100 B` / `+19 B` | **PASS** |
| **App 2 (`app2_rest_api_spa`)** | `34,445 B` | **`12,162 B`** (`11.88 KiB`) | **`12,203 B`** (`11.92 KiB`) | `12,288 B` (`12.00 KiB`) | `+126 B` / `+85 B` | **PASS** |
| **App 3 (`app3_embedded_widget`)** | `13,740 B` | `5,518 B` (`5.39 KiB`) | `5,538 B` (`5.41 KiB`) | Measured | — | **PASS** |
| **App 4 (`app4_offline_editor`)** | `21,701 B` | `7,698 B` (`7.52 KiB`) | `7,736 B` (`7.55 KiB`) | Measured | — | **PASS** |

---

## 5. Libc-Only Release Binary Size Measurements

Measured on macOS arm64 (`blood 0.0.26 (#26b18274, store vintage #33f2e756)`, `taut_driver.main`, `--lto thin`):

| Build Flags | Binary Size | Size (MiB) | Active Cap | Headroom | `otool -L` Dynamic Link | Gate |
|---|---:|---:|---:|---:|---|:---:|
| `--release --opt 3 --lto thin` | **`11,490,977 B`** | **`10.96 MiB`** | `12.00 MiB` (`12,582,912 B`) | **`+1,091,935 B` (`+1.04 MiB`)** | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |
| `--release --opt z --lto thin` | **`7,081,425 B`** | **`6.75 MiB`** | `8.00 MiB` (`8,388,608 B`) | **`+1,307,183 B` (`+1.25 MiB`)** | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |
| `--release --opt s --lto thin` | **`9,641,665 B`** | **`9.20 MiB`** | Measured (`<= 12.00 MiB`) | `+2,941,247 B` under `12 MiB` | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |

---

## 6. Unified Gate 3 Exit-Gate Results (`114/114` PASS, `417.4 s`)

### 6.1 Blood Workspace, Sidecar Manifest, Runtime Cap, Release Builds & Stdlib Formatting (`11/11` PASS)

| Category | Check | Result | Time | Measured Detail |
|---|---|---:|---:|---|
| **BLOOD** | `blood check --all-errors` | PASS | `72 ms` | `ok: check` (`0` errors) |
| **BLOOD** | `blood test` | PASS | `11,281 ms` | `264/264` passed (`0` failed, `0` skipped, `0` refused) |
| **BLOOD** | `blood test --asan` | PASS | `15,992 ms` | `264/264` passed (`0` failed, `0` ASan/leak errors) |
| **BLOOD** | `blood test --ubsan` | PASS | `9,652 ms` | `264/264` passed (`0` failed, `0` UB) |
| **SIDECAR** | `bun: std/build_manifest.ts --check` | PASS | `18 ms` | `OK`, `65` files, `sha256: 68f0aa35...ba78c` |
| **SIDECAR** | `node: std/build_manifest.ts --check` | PASS | `59 ms` | `OK`, `65` files, `sha256: 68f0aa35...ba78c` |
| **BUDGET** | `_taut_dom.mjs <= 4,096 B (4.0 KiB) gz9` | PASS | `0 ms` | `raw=7,885 B`, `cliGz9=4,050 B`, `bunGz9=4,039 B` (`+46 B` headroom) |
| **RELEASE** | `--release --opt 3 --lto thin` | PASS | `986 ms` | `11,490,977 B` (`10.96 MiB <= 12 MiB`), libc-only |
| **RELEASE** | `--release --opt z --lto thin` | PASS | `3,732 ms` | `7,081,425 B` (`6.75 MiB <= 8 MiB`), libc-only |
| **RELEASE** | `--release --opt s --lto thin` | PASS | `6,569 ms` | `9,641,665 B` (`9.20 MiB`), libc-only |
| **STD-FMT** | `tautc fmt --check std/**/*.tt` | PASS | `389 ms` | `41/41` std `.tt` files formatted cleanly |

### 6.2 Gate 3 Suites (`8/8` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **GATE3** | `diff_gate3_dom_perf.ts` | PASS (`3,057 ms`) | PASS (`3,062 ms`) | `145/145` checks (`patchKeyedSelect`, LIS reconciler, `VirtualList`, `0` browser errors, `0` orphan Chromium) × 2 |
| **GATE3** | `diff_gate3_compiler_opt.ts` | PASS (`320 ms`) | PASS (`361 ms`) | `96/96` checks (bitmasks, $O(1)$ cutoffs, key selectors, Gate-2 bug fixes, `zombieZ3=0`) × 2 |
| **GATE3** | `diff_gate3_equiv.ts` | PASS (`2,299 ms`) | PASS (`2,361 ms`) | `34/34` checks (`1,106` DOM states, `0` mismatches, `zombieZ3=0`, `orphanChromium=0`) × 2 |
| **GATE3** | `bench_gate3_dom.ts --strict-gate3` | PASS (`16,448 ms`) | PASS (`16,519 ms`) | `50/50` checks (`1.04x`/`1.07x` Bun, `1.02x`/`1.04x` Node, `zombieZ3=0`, `orphanChromium=0`) × 2 |

### 6.3 Gate 2, Checkout & Workshop Suites (`15/15` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **GATE2** | `tautc audit --interactions/--filmstrip/--diff checkout` | PASS (`19 ms`) | — | `PayPressed`, `CheckStatus`, `Ready/Sending/Uncertain/Paid/Declined`, `[L3 Proved]` Pricing/Payment |
| **GATE2** | `diff_gate2_http_sim_rt.ts` | PASS (`1,232 ms`) | PASS (`1,321 ms`) | `112/112` checks × 2 |
| **GATE2** | `diff_gate2_http_compiler.ts` | PASS (`450 ms`) | PASS (`479 ms`) | `96/96` checks (`zombieZ3=0`) × 2 |
| **GATE2** | `diff_gate2_audit_interactions.ts` | PASS (`104 ms`) | PASS (`152 ms`) | `88/88` checks (`zombieZ3=0`) × 2 |
| **CHECKOT** | `examples/checkout/test/Checkout.test.ts` | PASS (`12,008 ms`) | PASS (`11,923 ms`) | `562/562` checks (`zombieZ3=0`, `orphanChromium=0`) × 2 |
| **WKSHP** | `examples/workshop/test/WorkshopE2E.test.ts` | PASS (`13,563 ms`) | PASS (`13,626 ms`) | `892/892` checks (`zombieZ3=0`, `orphanChromium=0`) × 2 |
| **WKSHP** | `examples/workshop/test/Polling.test.ts` | PASS (`14,427 ms`) | PASS (`14,232 ms`) | `10/10` suites × 2 |
| **WKSHP** | `examples/workshop/test/RoomStore.test.ts` | PASS (`125 ms`) | PASS (`150 ms`) | `6/6` E2E SQLite tests × 2 |

### 6.4 Gate 1 & Gate 0 Regression Suites (`22/22` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **GATE1** | `diff_gate1_dom_runtime.ts` | PASS (`2,278 ms`) | PASS (`2,349 ms`) | `107/107` checks (`0` browser errors, `0` orphan Chromium) × 2 |
| **GATE1** | `diff_gate1_std_spa.ts` | PASS (`667 ms`) | PASS (`715 ms`) | `194/194` checks × 2 |
| **GATE1** | `diff_gate1_compiler_dom.ts` | PASS (`252 ms`) | PASS (`261 ms`) | `97/97` checks × 2 |
| **GATE1** | `diff_gate1_cli_cost.ts` | PASS (`264 ms`) | PASS (`317 ms`) | `157/157` checks (`zombieZ3=0`) × 2 |
| **GATE1** | `diff_gate1_e2e_apps.ts` | PASS (`1,932 ms`) | PASS (`1,989 ms`) | `89/89` checks (App 1 `5,020`/`5,101 B`, App 2 `12,162`/`12,203 B`, `zombieZ3=0`, `orphanChromium=0`) × 2 |
| **GATE0** | `diff_gate0_runtime.ts` | PASS (`2,153 ms`) | PASS (`2,218 ms`) | `148/148` checks × 2 |
| **GATE0** | `diff_gate0_std_client.ts` | PASS (`357 ms`) | PASS (`391 ms`) | `181/181` checks × 2 |
| **GATE0** | `diff_gate0_verify_manifest.ts` | PASS (`840 ms`) | PASS (`888 ms`) | `56/56` checks (`zombieZ3=0`) × 2 |
| **GATE0** | `diff_gate0_schema.ts` | PASS (`97 ms`) | PASS (`148 ms`) | `138` checks × 2 |
| **GATE0** | `diff_gate0_html_registry.ts` | PASS (`96 ms`) | PASS (`123 ms`) | `162` checks × 2 |
| **GATE0** | `diff_gate0_machine_app.ts` | PASS (`648 ms`) | PASS (`683 ms`) | `59/59` checks (`zombieZ3=0`) × 2 |

### 6.5 Phase 6B–6F / 6E-syntax Regression Suites (`22/22` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **P6B** | `diff_phase6b_p1.ts` | PASS (`5,287 ms`) | PASS (`5,198 ms`) | `2,590` assertions × 2 |
| **P6B** | `diff_phase6b_collections.ts` | PASS (`6,071 ms`) | PASS (`5,976 ms`) | `328,523` checks × 2 |
| **P6B** | `diff_phase6b_smt.ts` | PASS (`495 ms`) | PASS (`537 ms`) | `67/67` checks (`zombieZ3=0`) × 2 |
| **P6B** | `diff_phase6b_map_boundary.ts` | PASS (`1,275 ms`) | PASS (`497 ms`) | `142` checks × 2 |
| **P6B** | `diff_phase6b_map_wire.ts` | PASS (`120 ms`) | PASS (`151 ms`) | `120` checks × 2 |
| **P6B-C99** | `diff_phase6b_c99.ts` | PASS (`7,614 ms`) | PASS (`7,136 ms`) | `313` checks × 2 |
| **P6B** | `diff_phase6b_std_resolve.ts` | PASS (`1,564 ms`) | PASS (`1,490 ms`) | `69` checks (`pinned=true`) × 2 |
| **P6C** | `diff_phase6c_services.ts` | PASS (`48,442 ms`) | PASS (`49,027 ms`) | `254/254` checks × 2 |
| **P6D** | `diff_phase6d_stream.ts` | PASS (`518 ms`) | PASS (`550 ms`) | `79/79` checks × 2 |
| **P6F** | `diff_phase6f_sql.ts` | PASS (`266 ms`) | PASS (`288 ms`) | `299/299` checks × 2 |
| **P6E-SYN** | `diff_phase6e_syntax.ts` | PASS (`73 ms`) | PASS (`109 ms`) | `66` assertions × 2 |

### 6.6 Phase 6A / 6.0 & Phase 1–5B Regression Suites + Hygiene (`36/36` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **P6A** | `diff_phase6a.ts` | PASS (`232 ms`) | PASS (`259 ms`) | `86` checks × 2 |
| **P6A** | `diff_phase6a_sidecar.ts` | PASS (`305 ms`) | PASS (`601 ms`) | `506` checks (`65`-file pinned manifest incl. `Std.Ui.VirtualList`) × 2 |
| **P6A** | `diff_phase6a_caps.ts` | PASS (`467 ms`) | PASS (`545 ms`) | `101/101` checks × 2 |
| **P6A** | `diff_phase6a_rows.ts` | PASS (`383 ms`) | PASS (`409 ms`) | `100/100` checks × 2 |
| **P6A** | `diff_phase6a_fp7.ts` | PASS (`1,747 ms`) | PASS (`1,794 ms`) | `151` checks (`zombieZ3=0`) × 2 |
| **P6.0** | `diff_phase6_0.ts` | PASS (`306 ms`) | PASS (`329 ms`) | `405` checks × 2 |
| **REG (5B)** | `diff_phase5b.ts` | PASS (`20,033 ms`) | PASS (`18,588 ms`) | `701/701` checks × 2 |
| **REG (4)** | `diff_phase4.ts` | PASS (`1,484 ms`) | PASS (`1,936 ms`) | `575/575` (Bun) / `581/581` (Node), `zombieZ3=0` |
| **REG (3B)** | `diff_phase3b.ts` | PASS (`1,823 ms`) | PASS (`1,858 ms`) | `559/559` checks (`zombieZ3=0`) × 2 |
| **REG (3A)** | `diff_phase3a.ts` | PASS (`1,050 ms`) | PASS (`1,195 ms`) | `417/417` checks (`zombieZ3=0`) × 2 |
| **REG (2/3)** | `diff_verify.ts` | PASS (`7,162 ms`) | PASS (`7,278 ms`) | `87` checks (`zombieZ3=0`) × 2 |
| **REG (2)** | `diff_typecheck.ts` | PASS (`1,698 ms`) | PASS (`1,785 ms`) | `918` cases × 2 |
| **REG (2)** | `diff_l1_trust.ts` | PASS (`120 ms`) | PASS (`143 ms`) | `59` cases × 2 |
| **REG (2)** | `diff_cache.ts` | PASS (`710 ms`) | PASS (`812 ms`) | `26` tests × 2 |
| **REG (2)** | `diff_audit_cli.ts` | PASS (`170 ms`) | PASS (`216 ms`) | `15` tests × 2 |
| **REG (1/2)** | `diff_js_boundary.ts` | PASS (`659 ms`) | PASS (`717 ms`) | `20` tests × 2 |
| **REG (1)** | `diff_syntax.ts` | PASS (`559 ms`) | PASS (`608 ms`) | `126` parse + `19` lex + `72` fmt checks × 2 |
| **HYGIENE** | `zombieZ3 == 0` | PASS (`0 ms`) | — | `zombieZ3=0` |
| **HYGIENE** | `orphanChromium == 0` | PASS (`0 ms`) | — | `orphanChromium=0` |
