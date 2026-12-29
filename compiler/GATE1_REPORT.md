# Taut Gate 1 (RFC-0001 Minimal Native Direct Block-DOM + Client SPA) — Unified Exit-Gate Report

> **Status:** PASS (`93/93` gate steps, `356.1 s`, `zombieZ3 = 0`, `orphanChromium = 0`, Bun `1.4.5` + Node `v26.15.1`)
> **Base Commit Tested:** `a59e9751fe3ab0df207d3993a0d8ebdb62b3e0d6` (all 4 Gate 1 tracks `5b8f1ee..a59e975` + Gate 1 integration, sidecar pin, 4 flagship real-browser apps & unified exit gate)
> **Compiler Toolchain:** Stock Blood `0.0.26 (#26b18274, store vintage #33f2e756)` (`~/.blood/bin/blood`, macOS arm64, strictly libc-only `/usr/lib/libSystem.B.dylib`)
> **Sidecar Pin (`std/manifest.json`):** `56` files (`13` `Core/*.tt`, `25` `Std/**/*.tt`, `18` `runtime/*.{mjs,d.ts}`), `manifest_sha256 = 1a3820c836f3c4fbda6d483f37b2a69dd589ab764b4ebdd18e3c3f40cfcc28ed`
> **Gate Command:** `bun run test:gate1` (`compiler/tests/run_gate1_gate.ts`)

---

## 1. Summary of Landed Gate 1 Scope (`5b8f1ee..a59e975` + Final Integration)

1. **Track 1 — Minimal Native Direct Block-DOM Runtime (`_taut_dom.mjs`) & Real-Browser Harness (`5b8f1ee`):**
   - Implemented zero-React Direct Block-DOM runtime `std/runtime/_taut_dom.mjs` (`6,973 B` raw, **`3,504 B` gz9 `<= 3,584 B`** / `3.50 KiB` cap, `+80 B` headroom) + `_taut_dom.d.ts`: `<template>` cloning, text/attr/class/style/SVG patching, Draft vs. Model input discipline (IME composition guard, autofill detection, caret restoration, `reset_rev` reset), `Eq`-consistent keyed list reconciliation preserving DOM node identity & focus/selection, conditional slot patching, root event delegation, `Gesture.drag` pointer-capture CSS variable binding, `foreign element` (Web Components), `foreign surface` (Canvas/imperative islands), and `defineWidget` Custom Elements.
   - Real headless Chromium CDP test harness (`compiler/tests/helpers/browser_cdp.ts`) + `diff_gate1_dom_runtime.ts` (`107/107` checks on Bun & Node, `0` browser errors, `0` orphan Chromium).
2. **Track 2 — Gate 1 Client SPA Standard Library & Runtimes (`4a4f96a`):**
   - Added exhaustive client HTTP (`Std.Http`, `Std.Host.ClientHttp.LiveHttp` / `SimHttp`, `std/runtime/_taut_http.mjs`), History/Hash routing (`Std.Ui.Router`, `std/runtime/_taut_router.mjs`), Draft & Model forms (`Std.Ui.Form`), gestures (`Std.Ui.Gesture`), canvas/surface (`Std.Ui.Surface`), and versioned IndexedDB/outbox storage (`Std.Ui.Storage`, `std/runtime/_taut_storage.mjs`).
   - Verified with `diff_gate1_std_spa.ts` (`194/194` checks on Bun & Node).
3. **Track 3 — Compiler Direct Block-DOM Codegen & `foreign element` / `foreign surface` / `pub export widget` (`99b7d64`):**
   - Compiled `view` declarations directly to hoisted `<template>` clones + `firstChild`/`nextSibling` direct slots (`compiler/pkg/taut_js/src/emit_dom.blood`), `pub export widget` Custom Element registration (`defineWidget`), `foreign element` & `foreign surface` syntax/typecheck/codegen, and `diff_gate1_compiler_dom.ts` (`97/97` checks on Bun & Node).
4. **Track 4 — `tautc init --template spa`, `tautc build --spa`, and `tautc query --cost` (`a59e975`):**
   - Added client-only SPA project scaffolding (`--template spa`), static-host-ready SPA bundle emission (`dist/index.html`, `dist/app.mjs`, `dist/spa_manifest.json`, `0 B` React, realm-server isolation), and exact per-module/per-runtime byte attribution (`tautc query <Target> --cost --json`), verified with `diff_gate1_cli_cost.ts` (`157/157` checks on Bun & Node).
5. **Gate 1 Final Integration (`@g1-gate`):**
   - Fixed Track 1 <-> Track 3 seams (`_domCtrl.getSnapshot` returning `{ state: _state }`, single `create()` in `mountDirect`/`defineWidget`, `patchCond` `.b` destroy cleanup, block-level view parameter cells preventing stale closures on re-render, private `machine` emission in `emit_module.blood`, skipping `patchAttr` for Draft `data_reset_rev`).
   - Synced `taut_js/src/ui_runtime.blood` (`emit_dom_runtime_js` / `emit_dom_runtime_dts`) byte-for-byte with `std/runtime/_taut_dom.{mjs,d.ts}` (verified by `driver_tests.blood` parity tests).
   - Wired strict pay-as-you-go runtime copying (`_taut_dom.mjs`, `_taut_http.mjs` -> transitive `_taut_rpc.mjs`, `_taut_router.mjs`, `_taut_storage.mjs`, `0 B` when unreferenced) across `taut_cache/incremental.blood`, `taut_driver/{main,test_cli}.blood`, and `taut_audit/query.blood`.
   - Added closed-world `--spa --opt --no-sourcemap` whole-graph ESM tree-shaking, direct Block-DOM entry mounting, per-module schema descriptor deduplication, and in-order call IIFE elimination (`spa_treeshake.blood`, `emit_expr.blood`, `emit_dom.blood`, `emit_machine.blood`, `main.blood`) with **zero external npm bundlers** and **zero weakened boundary/wire security guards**.
   - Pinned the 56-file verified sidecar manifest (`std/manifest.json` + `PINNED_STD_SHA256`), built & verified all 4 RFC-0001 flagship apps in real Headless Chromium (`diff_gate1_e2e_apps.ts`), and wired `bun run test:gate1`.

---

## 2. Gate 1 Runtime & Flagship 4-App Real-Browser Gzip-9 Budgets (`0 B` React)

### 2.1 Shipped Gate 1 Runtimes (`std/runtime/`)

| Runtime File | Raw Size | Gzip-9 Size (Bun) | Budget / Notes |
|---|---:|---:|---|
| `std/runtime/_taut_dom.mjs` | `6,973 B` | **`3,504 B`** (`3.42 KiB`) | **PASS** (`<= 3,584 B` / `3.50 KiB`, `+80 B` headroom) |
| `std/runtime/_taut_http.mjs` | `8,256 B` | `2,309 B` (`2.25 KiB`) | Pay-as-you-go (`0 B` when `Std.Http` unused) |
| `std/runtime/_taut_router.mjs` | `5,862 B` | `1,496 B` (`1.46 KiB`) | Pay-as-you-go (`0 B` when router unused) |
| `std/runtime/_taut_storage.mjs` | `9,428 B` | `2,281 B` (`2.23 KiB`) | Pay-as-you-go (`0 B` when storage unused) |

### 2.2 All 4 RFC-0001 §6.1 / §11 Gate 1 Flagship Client Apps (`tautc build --spa --opt --no-sourcemap`, Real Chromium CDP)

| Flagship App | Raw JS | Sum-of-Files gz9 (Bun / Node) | Combined gz9 (Bun / Node) | RFC-0001 Budget | React / Unused Runtimes | Gate |
|---|---:|---:|---:|---|---|:---:|
| **App 1: Static 2-Route SPA** (`Machine` + `View` + `app` + `Std.Ui.Router` History/Hash + keyed `<li>` identity) | `10,795 B` | `5,191 B` / `5,255 B` | **`4,557 B`** (`4.45 KiB`) / **`4,625 B`** (`4.52 KiB`) | **`<= 5,120 B`** (`5.00 KiB`) | `0 B` React, `0 B` RPC, `0 B` async, `0 B` HTTP, `0 B` SSR, `0 B` SQL | **PASS** |
| **App 2: REST API SPA** (`cmd` + `perform` + `Std.Http` + `LiveHttp` + `<Type>.schema` + Draft/Model `Form` + optimistic `Pending` `OpKey`/`Idempotency-Key` + `Resource` + account-switch `flush_on_principal_change`) | `35,711 B` | `15,086 B` / `15,162 B` | **`12,141 B`** (`11.86 KiB`) / **`12,178 B`** (`11.89 KiB`) | **`<= 12,288 B`** (`12.00 KiB`) | `0 B` React, `0 B` SQL, `0 B` SSR | **PASS** |
| **App 3: Embedded `<taut-rating>` Widget** (`pub export widget` Custom Element in plain host HTML, attribute parsing, `CustomEvent("taut-state")`, `attributeChangedCallback` reboot, `disconnectedCallback` cleanup) | `13,314 B` | `6,014 B` / `6,048 B` | **`5,352 B`** (`5.23 KiB`) / **`5,371 B`** (`5.25 KiB`) | Measured (`0 B` React, full JS-FFI attribute/event boundary) | `0 B` React, `0 B` HTTP/RPC/async/SQL | **PASS** |
| **App 4: Offline Document Editor** (`Std.Ui.Storage` + `_taut_storage.mjs` IndexedDB snapshot + transactional `OpKey` outbox across real Chromium `Page.reload` + `Gesture.drag` + `foreign surface` `<canvas>` + hybrid JS-FFI) | `21,311 B` | `8,595 B` / `8,657 B` | **`7,509 B`** (`7.33 KiB`) / **`7,561 B`** (`7.38 KiB`) | Measured (`0 B` React, real IndexedDB reload recovery) | `0 B` React, `0 B` HTTP/RPC/async/SQL | **PASS** |

- All 4 flagship apps also pass `tautc query <App> --cost --json` (`ok: true`, `react_bytes: 0`, accurate reached modules, runtime attribution, and region classification).

---

## 3. Libc-Only Release Binary Size Measurements

Measured on macOS arm64 (`blood 0.0.26 (#26b18274, store vintage #33f2e756)`, `taut_driver.main`, `--lto thin`):

| Build Flags | Binary Size | Size (MiB) | Active Cap | Headroom | `otool -L` Dynamic Link | Gate |
|---|---:|---:|---:|---:|---|:---:|
| `--release --opt 3 --lto thin` | `11,424,545 B` | `10.90 MiB` | `12.00 MiB` (`12,582,912 B`) | `+1,158,367 B` (`1.10 MiB`) | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |
| `--release --opt z --lto thin` | `6,866,177 B` | `6.55 MiB` | `8.00 MiB` (`8,388,608 B`) | `+1,522,431 B` (`1.45 MiB`) | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |
| `--release --opt s --lto thin` | `9,476,177 B` | `9.04 MiB` | Measured (`<= 12.00 MiB`) | `+3,106,735 B` under `12 MiB` | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |

> **Honest Size Accounting:** Relative to Gate 0 (`--opt 3`: `10.14 MiB`, `--opt z`: `6.11 MiB`, `--opt s`: `8.41 MiB`), landing all 4 Gate 1 tracks (Direct Block-DOM codegen `emit_dom.blood`, `foreign element`/`foreign surface`/`widget` parsing & typechecking, `tautc query --cost`, `--template spa`, `--spa --opt` whole-graph tree-shaker `spa_treeshake.blood`, and synced `_taut_dom.mjs` embedded fallback) added `+0.76 MiB` at `--opt 3` (`10.90 MiB <= 12.00 MiB`), `+0.44 MiB` at `--opt z` (`6.55 MiB <= 8.00 MiB`), and `+0.63 MiB` at `--opt s` (`9.04 MiB`). Every binary links strictly against `/usr/lib/libSystem.B.dylib`.

---

## 4. Unified Gate 1 Exit-Gate Results (`93/93` PASS, `356.1 s`)

### 4.1 Blood Workspace, Sidecar Manifest, Runtime Cap, Release Builds & Stdlib Formatting (`11/11` PASS)

| Category | Check | Result | Time | Measured Detail |
|---|---|---:|---:|---|
| **BLOOD** | `blood check --all-errors` | PASS | `925 ms` | `ok: check` (`0` errors) |
| **BLOOD** | `blood test` | PASS | `24,242 ms` | `259/259` passed (`0` failed, `0` skipped, `0` refused) |
| **BLOOD** | `blood test --asan` | PASS | `32,110 ms` | `259/259` passed (`0` failed, `0` leaks / ASan errors) |
| **BLOOD** | `blood test --ubsan` | PASS | `15,564 ms` | `259/259` passed (`0` failed, `0` UB) |
| **SIDECAR** | `bun: std/build_manifest.ts --check` | PASS | `30 ms` | `OK`, `56` files, `sha256: 1a3820c8...cc28ed` |
| **SIDECAR** | `node: std/build_manifest.ts --check` | PASS | `75 ms` | `OK`, `56` files, `sha256: 1a3820c8...cc28ed` |
| **BUDGET** | `_taut_dom.mjs <= 3,584 B (3.5 KiB) gz9` | PASS | `0 ms` | `raw=6,973 B`, `gz9=3,504 B` (`+80 B` headroom) |
| **RELEASE** | `--release --opt 3 --lto thin` | PASS | `1,339 ms` | `11,424,545 B` (`10.90 MiB <= 12 MiB`), libc-only |
| **RELEASE** | `--release --opt z --lto thin` | PASS | `10,004 ms` | `6,866,177 B` (`6.55 MiB <= 8 MiB`), libc-only |
| **RELEASE** | `--release --opt s --lto thin` | PASS | `12,703 ms` | `9,476,177 B` (`9.04 MiB`), libc-only |
| **STD-FMT** | `tautc fmt --check std/**/*.tt` | PASS | `400 ms` | `38/38` std `.tt` files formatted cleanly |

### 4.2 Gate 1 Suites (`10/10` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **GATE1** | `diff_gate1_dom_runtime.ts` | PASS (`2,658 ms`) | PASS (`2,393 ms`) | `107/107` checks (real Chromium CDP, `0` browser errors, `0` orphan Chromium) × 2 |
| **GATE1** | `diff_gate1_std_spa.ts` | PASS (`794 ms`) | PASS (`782 ms`) | `194/194` checks (Http, Router, Form, Gesture, Surface, Storage) × 2 |
| **GATE1** | `diff_gate1_compiler_dom.ts` | PASS (`307 ms`) | PASS (`340 ms`) | `97/97` checks (Direct Block-DOM codegen, Draft/Model, widget, foreign el/surface) × 2 |
| **GATE1** | `diff_gate1_cli_cost.ts` | PASS (`337 ms`) | PASS (`408 ms`) | `157/157` checks (`init --template spa`, `build --spa`, `query --cost`, `zombieZ3=0`) × 2 |
| **GATE1** | `diff_gate1_e2e_apps.ts` | PASS (`1,968 ms`) | PASS (`1,996 ms`) | `89/89` checks (ALL 4 flagship apps in real Chromium CDP + budgets + `--cost`, `zombieZ3=0`, `orphanChromium=0`) × 2 |

### 4.3 Gate 0 Suites & Workshop Milestone 2 (`14/14` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **GATE0** | `diff_gate0_runtime.ts` | PASS (`2,069 ms`) | PASS (`2,147 ms`) | `148/148` checks × 2 |
| **GATE0** | `diff_gate0_std_client.ts` | PASS (`410 ms`) | PASS (`443 ms`) | `181/181` checks × 2 |
| **GATE0** | `diff_gate0_verify_manifest.ts` | PASS (`1,003 ms`) | PASS (`1,030 ms`) | `56/56` checks (`zombieZ3=0`) × 2 |
| **GATE0** | `diff_gate0_schema.ts` | PASS (`113 ms`) | PASS (`170 ms`) | `138` checks × 2 |
| **GATE0** | `diff_gate0_html_registry.ts` | PASS (`118 ms`) | PASS (`147 ms`) | `162` checks × 2 |
| **GATE0** | `diff_gate0_machine_app.ts` | PASS (`737 ms`) | PASS (`775 ms`) | `59/59` checks (`zombieZ3=0`) × 2 |
| **WKSHP** | `examples/workshop/test/RoomStore.test.ts` | PASS (`116 ms`) | PASS (`142 ms`) | `6/6` E2E SQLite tests × 2 |

### 4.4 Phase 6B–6F / 6E-syntax Regression Suites (`22/22` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **P6B** | `diff_phase6b_p1.ts` | PASS (`6,271 ms`) | PASS (`6,203 ms`) | `2,590` assertions × 2 |
| **P6B** | `diff_phase6b_collections.ts` | PASS (`6,467 ms`) | PASS (`6,319 ms`) | `328,523` checks × 2 |
| **P6B** | `diff_phase6b_smt.ts` | PASS (`565 ms`) | PASS (`597 ms`) | `67/67` checks (`zombieZ3=0`) × 2 |
| **P6B** | `diff_phase6b_map_boundary.ts` | PASS (`3,573 ms`) | PASS (`469 ms`) | `142` checks × 2 |
| **P6B** | `diff_phase6b_map_wire.ts` | PASS (`136 ms`) | PASS (`164 ms`) | `120` checks × 2 |
| **P6B-C99** | `diff_phase6b_c99.ts` | PASS (`7,578 ms`) | PASS (`7,244 ms`) | `313` checks × 2 |
| **P6B** | `diff_phase6b_std_resolve.ts` | PASS (`1,733 ms`) | PASS (`1,580 ms`) | `69` checks (`pinned=true`) × 2 |
| **P6C** | `diff_phase6c_services.ts` | PASS (`52,059 ms`) | PASS (`51,127 ms`) | `254/254` checks × 2 |
| **P6D** | `diff_phase6d_stream.ts` | PASS (`529 ms`) | PASS (`539 ms`) | `79/79` checks × 2 |
| **P6F** | `diff_phase6f_sql.ts` | PASS (`290 ms`) | PASS (`315 ms`) | `299/299` checks × 2 |
| **P6E-SYN** | `diff_phase6e_syntax.ts` | PASS (`86 ms`) | PASS (`127 ms`) | `66` assertions × 2 |

### 4.5 Phase 6A / 6.0 & Phase 1–5B Regression Suites + Hygiene (`36/36` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **P6A** | `diff_phase6a.ts` | PASS (`257 ms`) | PASS (`315 ms`) | `86` checks × 2 |
| **P6A** | `diff_phase6a_sidecar.ts` | PASS (`345 ms`) | PASS (`647 ms`) | `461` checks (`56`-file pinned manifest) × 2 |
| **P6A** | `diff_phase6a_caps.ts` | PASS (`520 ms`) | PASS (`596 ms`) | `101/101` checks × 2 |
| **P6A** | `diff_phase6a_rows.ts` | PASS (`436 ms`) | PASS (`468 ms`) | `100/100` checks × 2 |
| **P6A** | `diff_phase6a_fp7.ts` | PASS (`1,916 ms`) | PASS (`1,984 ms`) | `151` checks (`zombieZ3=0`) × 2 |
| **P6.0** | `diff_phase6_0.ts` | PASS (`339 ms`) | PASS (`358 ms`) | `405` checks × 2 |
| **REG (5B)** | `diff_phase5b.ts` | PASS (`21,013 ms`) | PASS (`18,888 ms`) | `701/701` checks × 2 |
| **REG (4)** | `diff_phase4.ts` | PASS (`1,558 ms`) | PASS (`2,104 ms`) | `575/575` (Bun) / `581/581` (Node), `zombieZ3=0` |
| **REG (3B)** | `diff_phase3b.ts` | PASS (`1,982 ms`) | PASS (`2,001 ms`) | `559/559` checks (`zombieZ3=0`) × 2 |
| **REG (3A)** | `diff_phase3a.ts` | PASS (`1,077 ms`) | PASS (`1,259 ms`) | `417/417` checks (`zombieZ3=0`) × 2 |
| **REG (2/3)** | `diff_verify.ts` | PASS (`7,913 ms`) | PASS (`8,245 ms`) | `87` checks (`zombieZ3=0`) × 2 |
| **REG (2)** | `diff_typecheck.ts` | PASS (`1,836 ms`) | PASS (`1,912 ms`) | `918` cases × 2 |
| **REG (2)** | `diff_l1_trust.ts` | PASS (`117 ms`) | PASS (`157 ms`) | `59` cases × 2 |
| **REG (2)** | `diff_cache.ts` | PASS (`777 ms`) | PASS (`852 ms`) | `26` tests × 2 |
| **REG (2)** | `diff_audit_cli.ts` | PASS (`181 ms`) | PASS (`229 ms`) | `15` tests × 2 |
| **REG (1/2)** | `diff_js_boundary.ts` | PASS (`706 ms`) | PASS (`794 ms`) | `20` tests × 2 |
| **REG (1)** | `diff_syntax.ts` | PASS (`619 ms`) | PASS (`729 ms`) | `126` parse + `19` lex + `72` fmt checks × 2 |
| **HYGIENE** | `zombieZ3 == 0` | PASS (`0 ms`) | — | `zombieZ3=0` |
| **HYGIENE** | `orphanChromium == 0` | PASS (`0 ms`) | — | `orphanChromium=0` |
