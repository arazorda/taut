# Taut Gate 2 (RFC-0001 Full-Stack HTTP/SSE, Unified Audit/Filmstrip, Recoverable Checkout & Native Workshop UI) — Unified Exit-Gate Report

> **Status:** PASS (`106/106` gate steps, `376.8 s`, `zombieZ3 = 0`, `orphanChromium = 0`, Bun `1.4.5` + Node `v26.15.1`)
> **Base Commit Tested:** `083da8978a2eb9a29e334e23b27cda819f70a9ef` (all 4 Gate 2 tracks `7e89e3d..083da89` + Gate 2 final integration, 64-file sidecar pin, binary-size hygiene & unified exit gate)
> **Compiler Toolchain:** Stock Blood `0.0.26 (#26b18274, store vintage #33f2e756)` (`~/.blood/bin/blood`, macOS arm64, strictly libc-only `/usr/lib/libSystem.B.dylib`)
> **Sidecar Pin (`std/manifest.json`):** `64` files (`13` `Core/*.tt`, `27` `Std/**/*.tt`, `24` `runtime/*.{mjs,d.ts}`), `manifest_sha256 = 753c24c4299e905f523fd9166914468850a53f6858fe2e776cb484c93e3aff8c`
> **Gate Command:** `bun run test:gate2` (`compiler/tests/run_gate2_gate.ts`)

---

## 1. Summary of Landed Gate 2 Scope (`7e89e3d..083da89` + Final Integration)

1. **Track 1 — Fetch-Standard HTTP/SSE Server, SSE Client & Interrupted-Execution Simulation Harness (`7e89e3d`):**
   - Shipped `std/runtime/_taut_http_server.{mjs,d.ts}`, `std/runtime/_taut_sse_client.{mjs,d.ts}`, `std/runtime/_taut_sim_e2e.{mjs,d.ts}`, `std/Std/HttpServer.tt`, and `std/Std/Ui/Sim.tt` (L3 shared).
   - Verified Fetch-standard server & `serveHttp` on both Bun (`Bun.serve`) and Node (`node:http`), strict fail-closed CSRF (`Origin` / `Sec-Fetch-Site`), streaming multipart uploads, real localhost SSE with `taut_meta` / `X-Taut-Stream-Instance` / `Last-Event-ID` / epoch-retired abort cleanup, and delta-debugging interrupted-execution & deploy-skew simulation (`diff_gate2_http_sim_rt.ts`, `112/112` on Bun & Node).
2. **Track 2 — Phase 6E Full Compiler Support: `auth Policy`, `remote fn` HTTP/SSE Typecheck, OpenAPI 3.1, Lockfile/Audit Diff, Fetch/SSE Codegen & C99 Refusal (`ccfd094`):**
   - Implemented full `auth Policy` & `remote fn` HTTP/Auth/Status/Idempotent/SSE typechecking, OpenAPI 3.1 emission in `tautc spec --json`, lockfile & `tautc audit --diff` blocking on `RemoteSurfaceChanged` / `AuthVerifierChanged` / `TrustIncreased`, emitted `__tautHttpRoutes` / `__tautAuthVerifiers` / typed Fetch & SSE client stubs (`taut_js/src/emit_http.blood`), and named C99 `UnsupportedTargetFeature` refusals (`diff_gate2_http_compiler.ts`, `96/96` on Bun & Node).
3. **Track 3 — Unified Interaction Table, Separated Audit Diff & Inhabitation Filmstrips (`0e9904c`):**
   - Shipped `tautc audit --interactions [--json]`, `tautc audit --diff --separated [--z3] [--json]`, and `tautc audit --filmstrip` / `--diff --filmstrip` (`taut_audit/src/{interaction,separated_diff,witness}.blood`) with reusable Block-DOM `state_fields`, `write_mask`, and `read_mask` metadata (`diff_gate2_audit_interactions.ts`, `88/88` on Bun & Node).
4. **Track 4 — Real Recoverable Full-Stack Checkout (`examples/checkout/`) & Phase 6G Native Workshop UI (`examples/workshop/`, `0 B` React) (`083da89`):**
   - Full-stack recoverable Checkout with L3 Z3-proved `Decimal53(2)` `HalfEven` pricing & split-channel `Payment` machine, opaque `AuthorizedOrder` permit, durable SQLite `UNIQUE(order_id, order_version)` two-tab-safe `reserve_or_resume`, real Chromium CDP timeout->reload->reconcile flow, and `0` double charges across all 5 fault & deploy-skew scenarios (`examples/checkout/test/Checkout.test.ts`, `562/562` on Bun & Node).
   - Native Direct Block-DOM Workshop UI (`0 B` React) with live SSE tally updates, `<dialog>`, SVG tally chart, and SQLite backend (`examples/workshop/test/WorkshopE2E.test.ts`, `892/892` on Bun & Node; `Polling.test.ts`, `10/10`; `RoomStore.test.ts`, `6/6`).
5. **Gate 2 Final Integration (`@g2-gate`):**
   - **64-File Sidecar Pin (`std/manifest.json` + `PINNED_STD_SHA256`):** Pinned all 64 sidecar artifacts (`13` `Core/*.tt` + `27` `Std/**/*.tt` + `24` `runtime/*.{mjs,d.ts}`), updated `core_tests.blood` and `diff_phase6a_sidecar.ts` (`56 -> 64`), and verified `std/build_manifest.ts --check` (`OK`) on both Bun & Node plus `tautc fmt --check` on all `40/40` `std/**/*.tt` files.
   - **Track 1 <-> Track 2 SSE Client Seam:** Exposed `readonly url: string` (`get url() { return url; }`) on `SseSubscription` in `std/runtime/_taut_sse_client.{mjs,d.ts}` and verified `diff_gate2_http_compiler.ts` against the real pinned sidecar `_taut_sse_client.mjs` with zero DNS hang.
   - **Track 3 <-> Track 4 Checkout Audit Integration (`taut_audit/src/interaction.blood`):** Normalized qualified ADT state guards (`Checkout.Payment.State.Ready(_)` -> `Ready`) in `ix_branch_variant_name`, traced single-hop wrapper machine handlers (`Checkout.App.on_app_ui -> Checkout.Payment.on_ui [L3 Proved]`) and nested `perform_cmd` `match` arms (`Cmd.Submit` / `Cmd.LookUp`), and verified `tautc audit --interactions`, `--filmstrip`, and `--diff --separated --filmstrip` end-to-end on `examples/checkout/`.
   - **Binary-Size Hygiene (`--opt 3`: `11.59 MiB` -> `10.86 MiB`, `-759.5 KB`!):** Replaced `1,423` interpolated `Bytes.push_str("...${...}...")` calls across `taut_js/src/{emit_http,emit_dom,dts,emit_machine,schema_codec,facade,emit_expr}.blood` with `@inline(never)` zero-temp-allocation direct-append helpers (`jw`..`jw5`, `jwu`, `jwi`), cutting `--opt 3` below Gate 1 (`10.86 MiB` vs Gate 1 `10.90 MiB`, leaving **`+1.14 MiB` headroom** below `12.00 MiB` for Gates 3 & 4) and `--opt z` to **`6.69 MiB`** (**`+1.31 MiB` headroom** below `8.00 MiB`) without removing any functionality or assertions.

---

## 2. Shipped Sidecar Runtime Sizes (`std/runtime/`)

| Runtime File | Raw Size | Gzip-9 Size (Bun) | Budget / Notes |
|---|---:|---:|---|
| `std/runtime/_taut_dom.mjs` | `6,973 B` | **`3,504 B`** (`3.42 KiB`) | **PASS** (`<= 3,584 B` / `3.50 KiB`, `+80 B` headroom) |
| `std/runtime/_taut_http.mjs` | `8,256 B` | `2,309 B` (`2.25 KiB`) | Pay-as-you-go (`0 B` when `Std.Http` unused) |
| `std/runtime/_taut_router.mjs` | `5,862 B` | `1,496 B` (`1.46 KiB`) | Pay-as-you-go (`0 B` when router unused) |
| `std/runtime/_taut_storage.mjs` | `9,428 B` | `2,281 B` (`2.23 KiB`) | Pay-as-you-go (`0 B` when storage unused) |
| `std/runtime/_taut_http_server.mjs` | `51,989 B` | `12,992 B` (`12.69 KiB`) | Server-only Fetch HTTP/SSE runtime |
| `std/runtime/_taut_sse_client.mjs` | `17,630 B` | `4,996 B` (`4.88 KiB`) | Pay-as-you-go SSE client (`0 B` when SSE unused) |
| `std/runtime/_taut_sim_e2e.mjs` | `13,872 B` | `3,755 B` (`3.67 KiB`) | Test/simulation harness only |

---

## 3. Libc-Only Release Binary Size Measurements

Measured on macOS arm64 (`blood 0.0.26 (#26b18274, store vintage #33f2e756)`, `taut_driver.main`, `--lto thin`):

| Build Flags | Pre-Hygiene Size | Final Binary Size | Size (MiB) | Active Cap | Headroom | `otool -L` Dynamic Link | Gate |
|---|---:|---:|---:|---:|---:|---|:---:|
| `--release --opt 3 --lto thin` | `12,151,370 B` (`11.59 MiB`) | **`11,391,841 B`** | **`10.86 MiB`** | `12.00 MiB` (`12,582,912 B`) | **`+1,191,071 B` (`+1.14 MiB`)** | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |
| `--release --opt z --lto thin` | `7,213,914 B` (`6.88 MiB`) | **`7,015,217 B`** | **`6.69 MiB`** | `8.00 MiB` (`8,388,608 B`) | **`+1,373,391 B` (`+1.31 MiB`)** | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |
| `--release --opt s --lto thin` | `10,054,394 B` (`9.59 MiB`) | **`9,559,057 B`** | **`9.12 MiB`** | Measured (`<= 12.00 MiB`) | `+3,023,855 B` under `12 MiB` | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |

> **Honest Size Accounting:** Landing all 4 Gate 2 tracks (+9,322 lines across `taut_audit`, `taut_js`, `taut_typecheck`, `taut_verify`, `taut_driver`, `taut_cache`, `taut_c`) initially raised `--opt 3` from Gate 1's `10.90 MiB` (`11,424,545 B`) to `11.59 MiB` (`12,151,370 B`). Profiling with `blood build --symbols` pinpointed inline expansion of interpolated `Bytes.push_str("...${...}...")` calls in `taut_js` (`emit_expr_js_inner` 218 KB, `emit_builtin_call` 132 KB, `emit_call_js` 118 KB, `emit_http_route_descriptor` 86 KB, `emit_http_client_stub` 58 KB). Converting `1,423` such sites to `@inline(never)` direct-append helpers (`jw`..`jw5`, `jwu`, `jwi`) eliminated both temporary heap allocations and `-759.5 KB` of `--opt 3` code bloat, finishing at **`10.86 MiB`** (`-32.7 KB` smaller than Gate 1!).

---

## 4. Unified Gate 2 Exit-Gate Results (`106/106` PASS, `376.8 s`)

### 4.1 Blood Workspace, Sidecar Manifest, Runtime Cap, Release Builds, Stdlib Formatting & Checkout Audit (`12/12` PASS)

| Category | Check | Result | Time | Measured Detail |
|---|---|---:|---:|---|
| **BLOOD** | `blood check --all-errors` | PASS | `82 ms` | `ok: check` (`0` errors) |
| **BLOOD** | `blood test` | PASS | `11,335 ms` | `263/263` passed (`0` failed, `0` skipped, `0` refused) |
| **BLOOD** | `blood test --asan` | PASS | `15,954 ms` | `263/263` passed (`0` failed, `0` ASan/leak errors) |
| **BLOOD** | `blood test --ubsan` | PASS | `9,688 ms` | `263/263` passed (`0` failed, `0` UB) |
| **SIDECAR** | `bun: std/build_manifest.ts --check` | PASS | `16 ms` | `OK`, `64` files, `sha256: 753c24c4...3aff8c` |
| **SIDECAR** | `node: std/build_manifest.ts --check` | PASS | `56 ms` | `OK`, `64` files, `sha256: 753c24c4...3aff8c` |
| **BUDGET** | `_taut_dom.mjs <= 3,584 B (3.5 KiB) gz9` | PASS | `0 ms` | `raw=6,973 B`, `gz9=3,504 B` (`+80 B` headroom) |
| **RELEASE** | `--release --opt 3 --lto thin` | PASS | `910 ms` | `11,391,841 B` (`10.86 MiB <= 12 MiB`), libc-only |
| **RELEASE** | `--release --opt z --lto thin` | PASS | `3,114 ms` | `7,015,217 B` (`6.69 MiB <= 8 MiB`), libc-only |
| **RELEASE** | `--release --opt s --lto thin` | PASS | `6,572 ms` | `9,559,057 B` (`9.12 MiB`), libc-only |
| **STD-FMT** | `tautc fmt --check std/**/*.tt` | PASS | `389 ms` | `40/40` std `.tt` files formatted cleanly |
| **GATE2** | `tautc audit --interactions/--filmstrip/--diff checkout` | PASS | `16 ms` | `PayPressed`, `CheckStatus`, `Ready/Sending/Uncertain/Paid/Declined`, `[L3 Proved]` Pricing/Payment |

### 4.2 Gate 2, Checkout & Workshop Suites (`14/14` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **GATE2** | `diff_gate2_http_sim_rt.ts` | PASS (`1,218 ms`) | PASS (`1,322 ms`) | `112/112` checks (HTTP/CSRF/multipart/SSE + 50-trace interrupted sim) × 2 |
| **GATE2** | `diff_gate2_http_compiler.ts` | PASS (`470 ms`) | PASS (`514 ms`) | `96/96` checks (auth Policy, remote fn HTTP/SSE, OpenAPI 3.1, diff, C99 refusal, `zombieZ3=0`) × 2 |
| **GATE2** | `diff_gate2_audit_interactions.ts` | PASS (`100 ms`) | PASS (`146 ms`) | `88/88` checks (Unified Interaction Table, Separated Diff, Filmstrips, `zombieZ3=0`) × 2 |
| **CHECKOT** | `examples/checkout/test/Checkout.test.ts` | PASS (`12,366 ms`) | PASS (`12,016 ms`) | `562/562` checks (real Chromium CDP + SQLite + 5 fault/skew scenarios, `0` double charges, `zombieZ3=0`, `orphanChromium=0`) × 2 |
| **WKSHP** | `examples/workshop/test/WorkshopE2E.test.ts` | PASS (`13,715 ms`) | PASS (`13,727 ms`) | `892/892` checks (real Chromium CDP + live SSE + SQLite, `0 B` React, `zombieZ3=0`, `orphanChromium=0`) × 2 |
| **WKSHP** | `examples/workshop/test/Polling.test.ts` | PASS (`14,561 ms`) | PASS (`14,356 ms`) | `10/10` suites (L3 verify, JS facade, hostile-JS, native C99 ASan/UBSan) × 2 |
| **WKSHP** | `examples/workshop/test/RoomStore.test.ts` | PASS (`130 ms`) | PASS (`155 ms`) | `6/6` E2E SQLite tests × 2 |

### 4.3 Gate 1 & Gate 0 Regression Suites (`22/22` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **GATE1** | `diff_gate1_dom_runtime.ts` | PASS (`2,301 ms`) | PASS (`2,344 ms`) | `107/107` checks (real Chromium CDP, `0` browser errors, `0` orphan Chromium) × 2 |
| **GATE1** | `diff_gate1_std_spa.ts` | PASS (`677 ms`) | PASS (`722 ms`) | `194/194` checks × 2 |
| **GATE1** | `diff_gate1_compiler_dom.ts` | PASS (`256 ms`) | PASS (`272 ms`) | `97/97` checks × 2 |
| **GATE1** | `diff_gate1_cli_cost.ts` | PASS (`276 ms`) | PASS (`327 ms`) | `157/157` checks (`zombieZ3=0`) × 2 |
| **GATE1** | `diff_gate1_e2e_apps.ts` | PASS (`1,941 ms`) | PASS (`2,001 ms`) | `89/89` checks (4 flagship Chromium apps + budgets, `zombieZ3=0`, `orphanChromium=0`) × 2 |
| **GATE0** | `diff_gate0_runtime.ts` | PASS (`2,192 ms`) | PASS (`2,234 ms`) | `148/148` checks × 2 |
| **GATE0** | `diff_gate0_std_client.ts` | PASS (`365 ms`) | PASS (`405 ms`) | `181/181` checks × 2 |
| **GATE0** | `diff_gate0_verify_manifest.ts` | PASS (`858 ms`) | PASS (`915 ms`) | `56/56` checks (`zombieZ3=0`) × 2 |
| **GATE0** | `diff_gate0_schema.ts` | PASS (`98 ms`) | PASS (`152 ms`) | `138` checks × 2 |
| **GATE0** | `diff_gate0_html_registry.ts` | PASS (`100 ms`) | PASS (`126 ms`) | `162` checks × 2 |
| **GATE0** | `diff_gate0_machine_app.ts` | PASS (`666 ms`) | PASS (`698 ms`) | `59/59` checks (`zombieZ3=0`) × 2 |

### 4.4 Phase 6B–6F / 6E-syntax Regression Suites (`22/22` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **P6B** | `diff_phase6b_p1.ts` | PASS (`5,429 ms`) | PASS (`5,359 ms`) | `2,590` assertions × 2 |
| **P6B** | `diff_phase6b_collections.ts` | PASS (`6,177 ms`) | PASS (`6,091 ms`) | `328,523` checks × 2 |
| **P6B** | `diff_phase6b_smt.ts` | PASS (`511 ms`) | PASS (`549 ms`) | `67/67` checks (`zombieZ3=0`) × 2 |
| **P6B** | `diff_phase6b_map_boundary.ts` | PASS (`1,119 ms`) | PASS (`513 ms`) | `142` checks × 2 |
| **P6B** | `diff_phase6b_map_wire.ts` | PASS (`131 ms`) | PASS (`163 ms`) | `120` checks × 2 |
| **P6B-C99** | `diff_phase6b_c99.ts` | PASS (`8,269 ms`) | PASS (`7,298 ms`) | `313` checks × 2 |
| **P6B** | `diff_phase6b_std_resolve.ts` | PASS (`1,578 ms`) | PASS (`1,502 ms`) | `69` checks (`pinned=true`) × 2 |
| **P6C** | `diff_phase6c_services.ts` | PASS (`49,084 ms`) | PASS (`48,943 ms`) | `254/254` checks × 2 |
| **P6D** | `diff_phase6d_stream.ts` | PASS (`525 ms`) | PASS (`558 ms`) | `79/79` checks × 2 |
| **P6F** | `diff_phase6f_sql.ts` | PASS (`267 ms`) | PASS (`296 ms`) | `299/299` checks × 2 |
| **P6E-SYN** | `diff_phase6e_syntax.ts` | PASS (`74 ms`) | PASS (`110 ms`) | `66` assertions × 2 |

### 4.5 Phase 6A / 6.0 & Phase 1–5B Regression Suites + Hygiene (`36/36` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **P6A** | `diff_phase6a.ts` | PASS (`233 ms`) | PASS (`261 ms`) | `86` checks × 2 |
| **P6A** | `diff_phase6a_sidecar.ts` | PASS (`313 ms`) | PASS (`614 ms`) | `501` checks (`64`-file pinned manifest) × 2 |
| **P6A** | `diff_phase6a_caps.ts` | PASS (`471 ms`) | PASS (`554 ms`) | `101/101` checks × 2 |
| **P6A** | `diff_phase6a_rows.ts` | PASS (`387 ms`) | PASS (`413 ms`) | `100/100` checks × 2 |
| **P6A** | `diff_phase6a_fp7.ts` | PASS (`1,761 ms`) | PASS (`1,813 ms`) | `151` checks (`zombieZ3=0`) × 2 |
| **P6.0** | `diff_phase6_0.ts` | PASS (`309 ms`) | PASS (`333 ms`) | `405` checks × 2 |
| **REG (5B)** | `diff_phase5b.ts` | PASS (`21,174 ms`) | PASS (`18,620 ms`) | `701/701` checks × 2 |
| **REG (4)** | `diff_phase4.ts` | PASS (`1,489 ms`) | PASS (`1,942 ms`) | `575/575` (Bun) / `581/581` (Node), `zombieZ3=0` |
| **REG (3B)** | `diff_phase3b.ts` | PASS (`1,838 ms`) | PASS (`1,884 ms`) | `559/559` checks (`zombieZ3=0`) × 2 |
| **REG (3A)** | `diff_phase3a.ts` | PASS (`1,040 ms`) | PASS (`1,173 ms`) | `417/417` checks (`zombieZ3=0`) × 2 |
| **REG (2/3)** | `diff_verify.ts` | PASS (`7,214 ms`) | PASS (`7,296 ms`) | `87` checks (`zombieZ3=0`) × 2 |
| **REG (2)** | `diff_typecheck.ts` | PASS (`1,693 ms`) | PASS (`1,729 ms`) | `918` cases × 2 |
| **REG (2)** | `diff_l1_trust.ts` | PASS (`100 ms`) | PASS (`142 ms`) | `59` cases × 2 |
| **REG (2)** | `diff_cache.ts` | PASS (`711 ms`) | PASS (`805 ms`) | `26` tests × 2 |
| **REG (2)** | `diff_audit_cli.ts` | PASS (`172 ms`) | PASS (`240 ms`) | `15` tests × 2 |
| **REG (1/2)** | `diff_js_boundary.ts` | PASS (`673 ms`) | PASS (`713 ms`) | `20` tests × 2 |
| **REG (1)** | `diff_syntax.ts` | PASS (`562 ms`) | PASS (`603 ms`) | `126` parse + `19` lex + `72` fmt checks × 2 |
| **HYGIENE** | `zombieZ3 == 0` | PASS (`0 ms`) | — | `zombieZ3=0` |
| **HYGIENE** | `orphanChromium == 0` | PASS (`0 ms`) | — | `orphanChromium=0` |
