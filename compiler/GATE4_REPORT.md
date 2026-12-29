# Taut Gate 4 (RFC-0001 Direct-Bytes HTML SSR, Two-Phase Streaming with Strict SHA-256 CSP, Direct Hydration, Conservative Region-Local Resumability & Falsification Verification) — Unified Exit-Gate Report

> **Status:** PASS (`122/122` gate steps, `449.1 s`, `zombieZ3 = 0`, `orphanChromium = 0`, Bun `1.4.5` + Node `v26.15.1`)
> **Base Commit Tested:** `b5a90ce06ef0d70fd256b03414ad54bb186ce6e5` (all 3 Gate 4 tracks `e68dc37..b5a90ce` + Gate 4 final integration, 70-file sidecar pin, `style_vars` SSR/DOM parity fix, `0 B` client-SPA SSR pruning & unified exit gate)
> **Compiler Toolchain:** Stock Blood `0.0.26 (#26b18274, store vintage #33f2e756)` (`~/.blood/bin/blood`, macOS arm64, strictly libc-only `/usr/lib/libSystem.B.dylib`)
> **Sidecar Pin (`std/manifest.json`):** `70` files (`13` `Core/*.tt`, `29` `Std/**/*.tt` incl. `Std/Ui/Ssr.tt`, `28` `runtime/*.{mjs,d.ts}` incl. `_taut_ssr.{mjs,d.ts}` & `_taut_hydrate.{mjs,d.ts}`), `manifest_sha256 = 2ed4f0f8c1853e53c663adf246bee52007ec6da76c156665bce8afcb52e1a30d`
> **Gate Command:** `bun run test:gate4` (`compiler/tests/run_gate4_gate.ts`)

---

## 1. Summary of Landed Gate 4 Scope (`e68dc37..b5a90ce` + Final Integration)

1. **Track 1 — Two-Phase Streaming SSR, Direct Hydration, Resumability Runtimes & L3 `Std.Ui.Ssr` (`e68dc37`):**
   - Shipped `std/runtime/_taut_ssr.{mjs,d.ts}` (constant-hash SHA-256 `MutationObserver` inline stream adopter `sha256-lKBGd8ER80LYa4yDVZH8dwrwd6lqAixmkSMIFEO99G0=`, two-phase `renderPageStream` with pre-flush / `isBotUserAgent` / `0 B` static `View(Never)` / 16–64 KiB backpressure / `Scope` abort cleanup / fail-closed `cacheControlHeader`), `std/runtime/_taut_hydrate.{mjs,d.ts}` (pre-hydration Draft/Model input preservation, zero-teardown direct hydration, moving-model $S_0 \to S_1$ reconciler, conservative `resumeRegions`), and L3-verified `std/Std/Ui/Ssr.tt` (`7/7` VCs proved via `verify --ci`, `diff_gate4_ssr_rt.ts`, `209/209` on Bun & Node).
2. **Track 2 — Direct-Bytes HTML SSR Compiler Backend, Region Classification & Fail-Closed `publicCacheable` (`b5a90ce`):**
   - Shipped `compiler/pkg/taut_js/src/emit_ssr.blood` (`_ssr$<mp>$<view>` / `<view>Ssr`, fast single-pass escapers `_eH`/`_eA`/`_sU`/`_sC`/`_sV`, compile-time escape elision on safe scalars/literals, HTML5 void tags, RCDATA `<textarea>`/`<option>`, closed SVG attributes, `Secret`/password non-echo defense, HTML5-safe flow-only comment markers, orthogonal `__tautSsrMeta`, and fail-closed `publicCacheable` route metadata), pay-as-you-go `_taut_ssr`/`_taut_hydrate` sidecar copying in `incremental.blood`, and `tautc query --cost --json` SSR/route reporting in `query.blood` (`diff_gate4_ssr_compiler.ts`, `67/67` on Bun & Node).
3. **Track 3 — 108-View HTML5/SVG/Form Hydration Fuzzer & Strict SSR + Resumability Benchmark (`e8a642b`):**
   - Shipped `compiler/tests/diff_gate4_hydration_fuzz.ts` (108 compiled Taut HTML5/SVG/form views verified in real Chromium CDP with pre-hydration typing preservation & post-hydration `UiMsg` transitions) and `compiler/tests/bench_gate4_ssr.ts` (Part A Direct-Bytes SSR throughput vs React-19-style VNode SSR; Part B alternating 7-load Desktop & Mobile/4G CDP resumability-vs-eager falsification benchmark).
4. **Gate 4 Final Integration (`@g4-gate`):**
   - **70-File Sidecar Pin:** Pinned all 70 sidecar artifacts (`manifest_sha256 = 2ed4f0f8c1853e53c663adf246bee52007ec6da76c156665bce8afcb52e1a30d`), updated `core_tests.blood` & `diff_phase6a_sidecar.ts` (`65 -> 70`), and verified `std/build_manifest.ts --check` (`OK` on Bun & Node) and `tautc fmt --check std/**/*.tt` (`42/42` PASS).
   - **Cross-Track `style_vars` CSS Custom Property Parity Fix (`std/runtime/_taut_dom.mjs`, `ui_runtime.blood`, `helpers/vnode_oracle.mjs`):** Running `diff_gate4_hydration_fuzz.ts --strict-gate4` surfaced 5 real cross-track mismatches (`086`, `088`, `090`, `092`, `094`) where compiled SSR (`emit_ssr.blood`) normalized Taut `style_vars` record keys (`opacity` -> `--opacity`, `card_x` -> `--card-x`) per `check_view.blood` ("record of CSS custom properties"), while `_taut_dom.mjs` `patchStyleVars` and `vnode_oracle.mjs` wrote raw keys without `--` normalization (causing CSSOM mismatch on hydration and silently dropping non-standard keys like `card_x`). Normalizing `k = /^--/.test(k) ? k : "--" + k.replace(/_/g, "-")` in `_taut_dom.mjs`, `ui_runtime.blood`, and `vnode_oracle.mjs` resolved all 5 mismatches (`108/108` views, `0` mismatches) while keeping `_taut_dom.mjs` strictly under its `4,096 B` gz9 cap (`4,068 B` CLI / `4,057 B` Bun / `4,093 B` Node).
   - **`0 B` SSR Tax on Pure Client `--spa --opt` Bundles (`spa_treeshake.blood`, `main.blood`, `driver_tests.blood`):** Added `spa_strip_ssr_exports()` to prune SSR-only `<view>Ssr` wrappers and `__tautSsrMeta` metadata from pure client `--spa --opt --no-sourcemap` facades before whole-graph internal tree-shaking, ensuring unused `_ssr$...` and `_eH`/`_eA` helpers are completely eliminated (`0 B` SSR tax across all 4 flagship SPAs; App 3 & App 4 returned byte-for-byte to their Gate 3 sizes `13,740 B` / `21,701 B`, and App 1 / App 2 remain safely under `5 KiB` / `12 KiB` caps).

---

## 2. Strict Direct-Bytes SSR Throughput & Resumability Falsification (`bench_gate4_ssr.ts --strict-gate4`)

> **Methodology:** `--strict-gate4` requires REAL compiled Direct-Bytes `<view>Ssr` from Track 2 (`ssrEmitterMode = "compiled-direct-bytes"`) and real `_taut_ssr.mjs` + `_taut_hydrate.mjs` from Track 1. No thresholds or assertions were relaxed.

### 2.1 Part A — Direct-Bytes HTML SSR Throughput vs. React-19-Style VNode SSR (`>= 3.0×` Hard Gate)

| Engine | Page Size | Taut Direct-Bytes (ms/page) | Taut (pages/sec) | React-19-Style VNode (ms/page) | React-19-Style (pages/sec) | Speedup | Gate (`>= 3.0×`) |
|---|---|---:|---:|---:|---:|---:|:---:|
| **Bun `1.4.5`** | 500 rows (`299.0 KiB` HTML) | `0.255` | `3,922.1` | `1.370` | `729.7` | **`5.37×`** | **PASS** |
| **Bun `1.4.5`** | 1,000 rows (`596.5 KiB` HTML) | `0.483` | `2,069.2` | `2.627` | `380.7` | **`5.43×`** | **PASS** |
| **Node `v26.15.1`** | 500 rows (`299.0 KiB` HTML) | `0.411` | `2,435.6` | `2.146` | `466.0` | **`5.23×`** | **PASS** |
| **Node `v26.15.1`** | 1,000 rows (`596.5 KiB` HTML) | `0.831` | `1,203.7` | `4.212` | `237.4` | **`5.07×`** | **PASS** |

### 2.2 Part B — Honest Region-Local Resumability vs. Eager Block-DOM Hydration (Real Chromium CDP, `12 × 17.43 KiB` Islands, Median of 7 Alternating Loads)

#### Desktop Loopback (`1×` CPU, `0 ms` RTT)

| Metric | Eager Block-DOM (Bun / Node) | Region-Local Resumable (Bun / Node) | Change (positive = Resumable win) |
|---|---:|---:|---:|
| **JS Downloaded at Load (KiB / chunks)** | `255.06 KiB (12)` / `255.06 KiB (12)` | **`38.18 KiB (0)`** / **`38.18 KiB (0)`** | **`+85.0%`** / **`+85.0%`** |
| **LCP (ms)** | `8.00` / `8.00` | `12.00` / `8.00` | `-50.0%` (1-frame localhost jitter) / `+0.0%` |
| **Boot / Interactive Complete (ms)** | `13.70` / `13.50` | **`8.00`** / **`7.90`** | **`+41.6%`** / **`+41.5%`** |
| **Main-Thread Boot JS Time (ms)** | `10.20` / `9.90` | **`4.20`** / **`4.20`** | **`+58.8%`** / **`+57.6%`** |
| **First-Click Interaction / INP (ms)** | `15.20` / `15.30` | `32.10` / `31.70` (`1` chunk -> `63.32 KiB`) | **`-111.2%`** / **`-107.2%`** (**disclosed trade-off**) |

#### Mobile / 4G (`4×` CPU, `12 ms` Chunk RTT)

| Metric | Eager Block-DOM (Bun / Node) | Region-Local Resumable (Bun / Node) | Change (positive = Resumable win) |
|---|---:|---:|---:|
| **JS Downloaded at Load (KiB / chunks)** | `255.06 KiB (12)` / `255.06 KiB (12)` | **`38.18 KiB (0)`** / **`38.18 KiB (0)`** | **`+85.0%`** / **`+85.0%`** |
| **LCP (ms)** | `16.00` / `16.00` | `16.00` / `16.00` | `+0.0%` / `+0.0%` |
| **Boot / Interactive Complete (ms)** | `48.10` / `49.00` | **`16.10`** / **`17.00`** | **`+66.5%`** / **`+65.3%`** |
| **Main-Thread Boot JS Time (ms)** | `40.90` / `41.10` | **`8.90`** / **`9.10`** | **`+78.2%`** / **`+77.9%`** |
| **First-Click Interaction / INP (ms)** | `14.70` / `13.80` | `31.70` / `29.70` (`1` chunk -> `63.32 KiB`) | **`-115.6%`** / **`-115.2%`** (**disclosed trade-off**) |

### 2.3 RFC-0001 §11 Gate 4 Stop/Change-Course Rule Outcome

> **Outcome:** **KEEP conservative region-local resumability.**
>
> - **Threshold Check (`>= 10%` boot/load improvement on Desktop & Mobile/4G):** **MET decisively** on BOTH profiles and BOTH runtimes (`+85.0%` boot JS payload reduction, `+41.5%–41.6%` Desktop and `+65.3%–66.5%` Mobile/4G boot-complete speedup, and `+57.6%–58.8%` Desktop / `+77.9%–78.2%` Mobile/4G main-thread boot JS reduction).
> - **Honest Disclosure of Trade-Offs:**
>   1. **First-Click Interaction Latency (`-107.2%` to `-115.6%`, `~14–15 ms` eager vs `~30–32 ms` resumable):** Because resumable regions defer downloading their `17.43 KiB` island chunk until first interaction (`0` island chunks at boot -> `1` chunk on click, `63.32 KiB` total JS after click), the very first click pays the on-demand chunk fetch + module evaluation cost (`~15–17 ms` extra). Subsequent clicks on the awakened region execute eagerly at Block-DOM speed.
>   2. **LCP Parity on Fast Localhost (`+0.0%` on Mobile/4G and Desktop Node; `8 ms -> 12 ms` 1-frame quantization on Desktop Bun):** Because SSR HTML already paints the LCP element before JS runs in both modes, resumability does not improve LCP itself; its real wins are boot completion, main-thread boot JS blocking time, and bytes downloaded at initial load.

---

## 3. Strict 108-View HTML5/SVG/Form Hydration Fuzzer (`diff_gate4_hydration_fuzz.ts --strict-gate4`)

| Engine | Checks | Views Tested | Mismatches | SSR Emitter | Hydrate Runtime | Pre-Hydration Edits | Post-Hydration Transitions | SVG `namespaceURI` | Table Checks | RCDATA `<textarea>` | Full-Doc HTTP CDP |
|---|---:|---:|---:|---|---|---:|---:|---:|---:|---:|:---:|
| **Bun `1.4.5`** | `24/24` PASS | `108/108` | **`0`** | `compiled-direct-bytes` | `taut-hydrate-runtime` | `55` | `324` | `890` | `21` | `29` | `oracleMatch=true` |
| **Node `v26.15.1`** | `24/24` PASS | `108/108` | **`0`** | `compiled-direct-bytes` | `taut-hydrate-runtime` | `55` | `324` | `890` | `21` | `29` | `oracleMatch=true` |

---

## 4. Shipped Sidecar Runtime Sizes & Flagship SPA Bundle Budgets

### 4.1 Shipped Sidecar Runtime Sizes (`std/runtime/`)

| Runtime File | Raw Size | Gzip-9 (Bun) | Gzip-9 (CLI `gzip -9`) | Budget / Notes |
|---|---:|---:|---:|---|
| `std/runtime/_taut_dom.mjs` | `7,930 B` | **`4,057 B`** (`3.96 KiB`) | **`4,068 B`** (`3.97 KiB`) | **PASS** (`<= 4,096 B` / `4.00 KiB`, `+28 B` CLI headroom; Node gz9 `4,093 B <= 4,096 B`) |
| `std/runtime/_taut_ssr.mjs` | `33,024 B` | `9,564 B` (`9.34 KiB`) | `9,536 B` (`9.31 KiB`) | Server-only streaming SSR runtime (`0 B` in client SPAs) |
| `std/runtime/_taut_hydrate.mjs` | `28,299 B` | `7,632 B` (`7.45 KiB`) | `7,630 B` (`7.45 KiB`) | Pay-as-you-go SSR hydration/resumability runtime (`0 B` in pure client SPAs) |
| `std/runtime/_taut_http.mjs` | `8,256 B` | `2,309 B` | `2,322 B` | Pay-as-you-go (`0 B` when `Std.Http` unused) |
| `std/runtime/_taut_router.mjs` | `5,862 B` | `1,496 B` | `1,513 B` | Pay-as-you-go (`0 B` when router unused) |
| `std/runtime/_taut_storage.mjs` | `9,428 B` | `2,281 B` | `2,297 B` | Pay-as-you-go (`0 B` when storage unused) |
| `std/runtime/_taut_http_server.mjs` | `51,989 B` | `12,992 B` | `12,991 B` | Server-only Fetch HTTP/SSE runtime |
| `std/runtime/_taut_sse_client.mjs` | `17,630 B` | `4,996 B` | `5,009 B` | Pay-as-you-go SSE client (`0 B` when SSE unused) |
| `std/runtime/_taut_sim_e2e.mjs` | `13,872 B` | `3,755 B` | `3,764 B` | Test/simulation harness only |

### 4.2 Flagship SPA Bundle Budgets (`diff_gate1_e2e_apps.ts`, `89/89` PASS on Bun & Node — `0 B` SSR Tax!)

| Application | Raw Size | Combined Gzip-9 (Bun) | Combined Gzip-9 (Node) | Budget Cap | Headroom (Bun / Node) | Gate |
|---|---:|---:|---:|---:|---:|:---:|
| **App 1 (`app1_two_route_spa`)** | `11,345 B` | **`5,020 B`** (`4.90 KiB`) | **`5,101 B`** (`4.98 KiB`) | `5,120 B` (`5.00 KiB`) | `+100 B` / `+19 B` | **PASS** |
| **App 2 (`app2_rest_api_spa`)** | `34,445 B` | **`12,162 B`** (`11.88 KiB`) | **`12,203 B`** (`11.92 KiB`) | `12,288 B` (`12.00 KiB`) | `+126 B` / `+85 B` | **PASS** |
| **App 3 (`app3_embedded_widget`)** | `13,740 B` | `5,518 B` (`5.39 KiB`) | `5,538 B` (`5.41 KiB`) | Measured (`0 B` vs Gate 3) | — | **PASS** |
| **App 4 (`app4_offline_editor`)** | `21,701 B` | `7,698 B` (`7.52 KiB`) | `7,736 B` (`7.55 KiB`) | Measured (`0 B` vs Gate 3) | — | **PASS** |

---

## 5. Libc-Only Release Binary Size Measurements

Measured on macOS arm64 (`blood 0.0.26 (#26b18274, store vintage #33f2e756)`, `taut_driver.main`, `--lto thin`):

| Build Flags | Binary Size | Size (MiB) | Active Cap | Headroom | `otool -L` Dynamic Link | Gate |
|---|---:|---:|---:|---:|---|:---:|
| `--release --opt 3 --lto thin` | **`11,623,169 B`** | **`11.08 MiB`** | `12.00 MiB` (`12,582,912 B`) | **`+959,743 B` (`+0.92 MiB`)** | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |
| `--release --opt z --lto thin` | **`7,147,681 B`** | **`6.82 MiB`** | `8.00 MiB` (`8,388,608 B`) | **`+1,240,927 B` (`+1.18 MiB`)** | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |
| `--release --opt s --lto thin` | **`9,757,329 B`** | **`9.31 MiB`** | Measured (`<= 12.00 MiB`) | `+2,825,583 B` under `12 MiB` | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |

---

## 6. Unified Gate 4 Exit-Gate Results (`122/122` PASS, `449.1 s`)

### 6.1 Blood Workspace, Sidecar Manifest, Runtime Cap, Release Builds & Stdlib Formatting (`11/11` PASS)

| Category | Check | Result | Time | Measured Detail |
|---|---|---:|---:|---|
| **BLOOD** | `blood check --all-errors` | PASS | `293 ms` | `ok: check` (`0` errors) |
| **BLOOD** | `blood test` | PASS | `7,655 ms` | `265/265` passed (`0` failed, `0` skipped, `0` refused) |
| **BLOOD** | `blood test --asan` | PASS | `16,646 ms` | `265/265` passed (`0` failed, `0` ASan/leak errors) |
| **BLOOD** | `blood test --ubsan` | PASS | `9,068 ms` | `265/265` passed (`0` failed, `0` UB) |
| **SIDECAR** | `bun: std/build_manifest.ts --check` | PASS | `19 ms` | `OK`, `70` files, `sha256: 2ed4f0f8...1a30d` |
| **SIDECAR** | `node: std/build_manifest.ts --check` | PASS | `161 ms` | `OK`, `70` files, `sha256: 2ed4f0f8...1a30d` |
| **BUDGET** | `_taut_dom.mjs <= 4,096 B (4.0 KiB) gz9` | PASS | `0 ms` | `raw=7,930 B`, `cliGz9=4,068 B`, `bunGz9=4,057 B` (`+28 B` headroom) |
| **RELEASE** | `--release --opt 3 --lto thin` | PASS | `1,095 ms` | `11,623,169 B` (`11.08 MiB <= 12 MiB`), libc-only |
| **RELEASE** | `--release --opt z --lto thin` | PASS | `997 ms` | `7,147,681 B` (`6.82 MiB <= 8 MiB`), libc-only |
| **RELEASE** | `--release --opt s --lto thin` | PASS | `1,014 ms` | `9,757,329 B` (`9.31 MiB`), libc-only |
| **STD-FMT** | `tautc fmt --check std/**/*.tt` | PASS | `387 ms` | `42/42` std `.tt` files formatted cleanly |

### 6.2 Gate 4 Suites (`8/8` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **GATE4** | `diff_gate4_ssr_rt.ts` | PASS (`12,506 ms`) | PASS (`12,368 ms`) | `209/209` assertions (`10 s` stalled hole shell flush, strict SHA-256 CSP `0` violations, moving-model $S_0 \to S_1$, `0` leaked scopes, `isbot`, `0 B` static, `resumeRegions`, `zombieZ3=0`, `orphanChromium=0`) × 2 |
| **GATE4** | `diff_gate4_ssr_compiler.ts` | PASS (`126 ms`) | PASS (`128 ms`) | `67/67` checks (Direct-Bytes SSR, XSS, `Secret` ban, orthogonal `__tautSsrMeta`, fail-closed `publicCacheable`, `query --cost --json`, `zombieZ3=0`) × 2 |
| **GATE4** | `diff_gate4_hydration_fuzz.ts --strict-gate4` | PASS (`1,905 ms`) | PASS (`1,942 ms`) | `24/24` checks (`108/108` compiled views, `0` mismatches, `compiled-direct-bytes`, `taut-hydrate-runtime`, `zombieZ3=0`, `orphanChromium=0`) × 2 |
| **GATE4** | `bench_gate4_ssr.ts --strict-gate4` | PASS (`5,857 ms`) | PASS (`6,745 ms`) | `106/106` checks (`5.37×`/`5.43×` Bun, `5.23×`/`5.07×` Node, KEEP resumability, `zombieZ3=0`, `orphanChromium=0`) × 2 |

### 6.3 Gate 3 Regression Suites (`8/8` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **GATE3** | `diff_gate3_dom_perf.ts` | PASS (`3,012 ms`) | PASS (`3,052 ms`) | `145/145` checks (`0` browser errors, `0` orphan Chromium) × 2 |
| **GATE3** | `diff_gate3_compiler_opt.ts` | PASS (`321 ms`) | PASS (`356 ms`) | `96/96` checks (`zombieZ3=0`) × 2 |
| **GATE3** | `diff_gate3_equiv.ts` | PASS (`2,266 ms`) | PASS (`2,351 ms`) | `34/34` checks (`1,106` DOM states, `0` mismatches, `zombieZ3=0`, `orphanChromium=0`) × 2 |
| **GATE3** | `bench_gate3_dom.ts --strict-gate3` | PASS (`16,392 ms`) | PASS (`16,441 ms`) | `50/50` checks (`1.01×` Solid / `1.04×` Vanilla Bun; `1.00×` Solid / `1.03×` Vanilla Node; `100%` 60 Hz drag; `zombieZ3=0`, `orphanChromium=0`) × 2 |

### 6.4 Gate 2, Checkout & Workshop Regression Suites (`15/15` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **GATE2** | `tautc audit --interactions/--filmstrip/--diff checkout` | PASS (`31 ms`) | — | `PayPressed`, `CheckStatus`, `Ready/Sending/Uncertain/Paid/Declined`, `[L3 Proved]` Pricing/Payment |
| **GATE2** | `diff_gate2_http_sim_rt.ts` | PASS (`1,223 ms`) | PASS (`1,302 ms`) | `112/112` checks × 2 |
| **GATE2** | `diff_gate2_http_compiler.ts` | PASS (`444 ms`) | PASS (`478 ms`) | `96/96` checks (`zombieZ3=0`) × 2 |
| **GATE2** | `diff_gate2_audit_interactions.ts` | PASS (`95 ms`) | PASS (`137 ms`) | `88/88` checks (`zombieZ3=0`) × 2 |
| **CHECKOT** | `examples/checkout/test/Checkout.test.ts` | PASS (`11,708 ms`) | PASS (`13,103 ms`) | `562/562` checks (`zombieZ3=0`, `orphanChromium=0`) × 2 |
| **WKSHP** | `examples/workshop/test/WorkshopE2E.test.ts` | PASS (`13,431 ms`) | PASS (`13,503 ms`) | `892/892` checks (`zombieZ3=0`, `orphanChromium=0`) × 2 |
| **WKSHP** | `examples/workshop/test/Polling.test.ts` | PASS (`14,479 ms`) | PASS (`14,186 ms`) | `10/10` suites × 2 |
| **WKSHP** | `examples/workshop/test/RoomStore.test.ts` | PASS (`123 ms`) | PASS (`148 ms`) | `6/6` E2E SQLite tests × 2 |

### 6.5 Gate 1 & Gate 0 Regression Suites (`22/22` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **GATE1** | `diff_gate1_dom_runtime.ts` | PASS (`2,282 ms`) | PASS (`2,335 ms`) | `107/107` checks (`0` browser errors, `0` orphan Chromium) × 2 |
| **GATE1** | `diff_gate1_std_spa.ts` | PASS (`660 ms`) | PASS (`712 ms`) | `194/194` checks × 2 |
| **GATE1** | `diff_gate1_compiler_dom.ts` | PASS (`254 ms`) | PASS (`265 ms`) | `97/97` checks × 2 |
| **GATE1** | `diff_gate1_cli_cost.ts` | PASS (`266 ms`) | PASS (`316 ms`) | `157/157` checks (`zombieZ3=0`) × 2 |
| **GATE1** | `diff_gate1_e2e_apps.ts` | PASS (`1,940 ms`) | PASS (`2,001 ms`) | `89/89` checks (App 1 `5,020`/`5,101 B`, App 2 `12,162`/`12,203 B`, `0 B` SSR tax, `zombieZ3=0`, `orphanChromium=0`) × 2 |
| **GATE0** | `diff_gate0_runtime.ts` | PASS (`2,188 ms`) | PASS (`2,235 ms`) | `148/148` checks × 2 |
| **GATE0** | `diff_gate0_std_client.ts` | PASS (`357 ms`) | PASS (`395 ms`) | `181/181` checks × 2 |
| **GATE0** | `diff_gate0_verify_manifest.ts` | PASS (`844 ms`) | PASS (`891 ms`) | `56/56` checks (`zombieZ3=0`) × 2 |
| **GATE0** | `diff_gate0_schema.ts` | PASS (`96 ms`) | PASS (`149 ms`) | `138` checks × 2 |
| **GATE0** | `diff_gate0_html_registry.ts` | PASS (`98 ms`) | PASS (`122 ms`) | `162` checks × 2 |
| **GATE0** | `diff_gate0_machine_app.ts` | PASS (`655 ms`) | PASS (`676 ms`) | `59/59` checks (`zombieZ3=0`) × 2 |

### 6.6 Phase 6B–6F / 6E-syntax Regression Suites (`22/22` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **P6B** | `diff_phase6b_p1.ts` | PASS (`5,288 ms`) | PASS (`5,229 ms`) | `2,590` assertions × 2 |
| **P6B** | `diff_phase6b_collections.ts` | PASS (`6,092 ms`) | PASS (`5,991 ms`) | `328,523` checks × 2 |
| **P6B** | `diff_phase6b_smt.ts` | PASS (`497 ms`) | PASS (`537 ms`) | `67/67` checks (`zombieZ3=0`) × 2 |
| **P6B** | `diff_phase6b_map_boundary.ts` | PASS (`1,420 ms`) | PASS (`507 ms`) | `142` checks × 2 |
| **P6B** | `diff_phase6b_map_wire.ts` | PASS (`123 ms`) | PASS (`154 ms`) | `120` checks × 2 |
| **P6B-C99** | `diff_phase6b_c99.ts` | PASS (`7,616 ms`) | PASS (`7,208 ms`) | `313` checks × 2 |
| **P6B** | `diff_phase6b_std_resolve.ts` | PASS (`1,663 ms`) | PASS (`1,513 ms`) | `69` checks (`pinned=true`) × 2 |
| **P6C** | `diff_phase6c_services.ts` | PASS (`48,962 ms`) | PASS (`48,733 ms`) | `254/254` checks × 2 |
| **P6D** | `diff_phase6d_stream.ts` | PASS (`521 ms`) | PASS (`554 ms`) | `79/79` checks × 2 |
| **P6F** | `diff_phase6f_sql.ts` | PASS (`270 ms`) | PASS (`300 ms`) | `299/299` checks × 2 |
| **P6E-SYN** | `diff_phase6e_syntax.ts` | PASS (`73 ms`) | PASS (`110 ms`) | `66` assertions × 2 |

### 6.7 Phase 6A / 6.0 & Phase 1–5B Regression Suites + Hygiene (`36/36` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **P6A** | `diff_phase6a.ts` | PASS (`251 ms`) | PASS (`300 ms`) | `86` checks × 2 |
| **P6A** | `diff_phase6a_sidecar.ts` | PASS (`315 ms`) | PASS (`620 ms`) | `531` checks (`70`-file pinned manifest incl. `Std.Ui.Ssr`, `_taut_ssr`, `_taut_hydrate`) × 2 |
| **P6A** | `diff_phase6a_caps.ts` | PASS (`481 ms`) | PASS (`609 ms`) | `101/101` checks × 2 |
| **P6A** | `diff_phase6a_rows.ts` | PASS (`394 ms`) | PASS (`422 ms`) | `100/100` checks × 2 |
| **P6A** | `diff_phase6a_fp7.ts` | PASS (`1,748 ms`) | PASS (`1,789 ms`) | `151` checks (`zombieZ3=0`) × 2 |
| **P6.0** | `diff_phase6_0.ts` | PASS (`312 ms`) | PASS (`336 ms`) | `405` checks × 2 |
| **REG (5B)** | `diff_phase5b.ts` | PASS (`19,994 ms`) | PASS (`18,491 ms`) | `701/701` checks × 2 |
| **REG (4)** | `diff_phase4.ts` | PASS (`1,504 ms`) | PASS (`1,971 ms`) | `575/575` (Bun) / `581/581` (Node), `zombieZ3=0` |
| **REG (3B)** | `diff_phase3b.ts` | PASS (`1,841 ms`) | PASS (`1,901 ms`) | `559/559` checks (`zombieZ3=0`) × 2 |
| **REG (3A)** | `diff_phase3a.ts` | PASS (`1,082 ms`) | PASS (`1,189 ms`) | `417/417` checks (`zombieZ3=0`) × 2 |
| **REG (2/3)** | `diff_verify.ts` | PASS (`7,236 ms`) | PASS (`7,399 ms`) | `87` checks (`zombieZ3=0`) × 2 |
| **REG (2)** | `diff_typecheck.ts` | PASS (`1,693 ms`) | PASS (`1,734 ms`) | `918` cases × 2 |
| **REG (2)** | `diff_l1_trust.ts` | PASS (`100 ms`) | PASS (`142 ms`) | `59` cases × 2 |
| **REG (2)** | `diff_cache.ts` | PASS (`741 ms`) | PASS (`827 ms`) | `26` tests × 2 |
| **REG (2)** | `diff_audit_cli.ts` | PASS (`178 ms`) | PASS (`222 ms`) | `15` tests × 2 |
| **REG (1/2)** | `diff_js_boundary.ts` | PASS (`671 ms`) | PASS (`761 ms`) | `20` tests × 2 |
| **REG (1)** | `diff_syntax.ts` | PASS (`569 ms`) | PASS (`614 ms`) | `126` parse + `19` lex + `72` fmt checks × 2 |
| **HYGIENE** | `zombieZ3 == 0` | PASS (`0 ms`) | — | `zombieZ3=0` |
| **HYGIENE** | `orphanChromium == 0` | PASS (`0 ms`) | — | `orphanChromium=0` |
