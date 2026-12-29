# Taut Gate 5 (RFC-0001 Optional Client Compute Turbo `--wasm`, Earned Ecosystem Packages, Zero-React DevTools + MCP + OpenAPI/GraphQL Codegen & Preregistered 7-Task Evaluation) — Complete Gates 0–5 Master Unified Exit-Gate Report

> **Status:** PASS (`130/130` master gate steps, `603.3 s`, `zombieZ3 = 0`, `orphanChromium = 0`, Bun `1.4.5` + Node `v26.15.1`)
> **Base Commit Tested:** `e92305e63299b84a0615fbc7e6d7dc86fafe6795` (all 4 Gate 5 tracks `f67b790..e92305e` + Gate 5 final integration: `tautc verify --ci` `[dependencies]` fix, `trace_inspector.mjs` `escapeScriptJson` hardening, direct consumer `verify --ci` verification, and complete Gates 0–5 master exit gate)
> **Compiler Toolchain:** Stock Blood `0.0.26 (#26b18274, store vintage #33f2e756)` (`~/.blood/bin/blood`, macOS arm64, strictly libc-only `/usr/lib/libSystem.B.dylib`)
> **Sidecar Pin (`std/manifest.json`):** `70` files (`13` `Core/*.tt`, `29` `Std/**/*.tt`, `28` `runtime/*.{mjs,d.ts}` — **`0 B` added to `std/` in Gate 5**), `manifest_sha256 = 2ed4f0f8c1853e53c663adf246bee52007ec6da76c156665bce8afcb52e1a30d`
> **Master Gate Command:** `bun run test:gate5` (`compiler/tests/run_gate5_gate.ts`)

---

## 1. Summary of Landed Gate 5 Scope (`f67b790..e92305e` + Final Integration)

1. **Track 1 — Optional Client Compute Turbo: `tautc build --wasm` (`e92305e`):**
   - Shipped direct standalone WebAssembly 1.0 MVP binary emission (`compiler/pkg/taut_c/src/wasm_emit.blood`), CLI wiring (`c_cli.blood`, `main.blood`, `driver_tests.blood`), and differential + real Chromium CDP test suite (`compiler/tests/diff_gate5_wasm.ts`, **`716/716` PASS** on Bun & Node).
   - Emits three coordinated artifacts per module into `--out <dir>` (default `./dist-wasm`) with **zero external linker (`wasm-ld` / `emcc`)**: standalone `<module>.wasm`, zero-dependency `<module>.wasm.mjs` ESM loader (`WebAssembly.instantiate` across Bun, Node, and browsers), and freestanding zero-`#include` `<module>.wasm.c` compiling cleanly with `clang --target=wasm32 -c -O2 -Wall -Wextra -Werror`.
   - Strictly refuses effectful `uses`, `fails`, `Async`, `View`, `Machine`, `app`, `widget`, `auth`, `layer`, `foreign`, and `remote fn` by name (`UnsupportedTargetFeature`).
2. **Track 2 — Earned Optional Ecosystem Packages (`260509e`):**
   - Shipped three opt-in external packages under `packages/` with **`0 B` added to `tautc` or `std/`**:
     - `packages/taut-ui-kit` (`UiKit.{Dialog,Menu,Popover,Tabs,Toast}`: 5 L3 `shared` modules, `36` fns, **`178` Z3 VCs PROVED**) — Baseline `<dialog closedby="any">` + `commandfor`/`command`, `popover="auto"`/`popovertarget`, roving-`tabindex` tabs, keyboard menu, bounded `<= 5` `aria-live="polite"` toast queue.
     - `packages/taut-local` (`Local.{Outbox,Sync,Tabs}`: 3 L3 `shared` modules, `19` fns, **`102` Z3 VCs PROVED** + `runtime/local_sync.mjs`) — watermarked outbox, honest durability (`claims_unconditional_durability == false`, Safari 7-day ITP eviction risk), `BroadcastChannel` + `navigator.locks` releasing cleanly on `pagehide` for bfcache hygiene.
     - `packages/taut-edge` (`Edge.{Cache,Causal}`: 2 L3 `shared` modules, `19` fns, **`34` Z3 VCs PROVED** + `runtime/edge_adapter.mjs`) — `103 Early Hints`, `Surrogate-Key`/`Cache-Tag`, fail-closed `Speculation-Rules`, `CommittedPos` lineage-checked `ReadOutcome`, and Postgres LSN / D1 Sessions / LiteFS TXID adapters.
   - Total package proofs: **10/10 L3 modules, 74 functions, 314 Z3 VCs PROVED (`0` unproven, `0` `ProvedModulo`)**.
3. **Track 3 — Zero-React DevTools Trace Inspector, MCP JSON-RPC 2.0 Server & OpenAPI 3.1 / GraphQL Client Codegen (`f67b790`):**
   - Shipped `packages/taut-devtools/{mcp_server.mjs,trace_inspector.mjs}` (`0` npm dependencies, `0 B` React): auto-framing stdio JSON-RPC 2.0 MCP server (Content-Length + JSONL) exposing 5 real `tautc`-backed tools (`taut_audit_interactions`, `taut_audit_filmstrip`, `taut_query_cost`, `taut_verify_summary`, `taut_audit_diff`), plus pure Direct Block-DOM interactive machine timeline / interaction table / filmstrip / gzip cost inspector.
   - Shipped `packages/taut-import-openapi/{import_openapi.mjs,import_graphql.mjs}` (Decision D4: plain `.tt` over `Std.Http`, zero `foreign remote fn` syntax), verified with `tautc fmt --check`, `tautc check`, `tautc build --js`, and `SimHttp` execution (`diff_gate5_devtools_codegen.ts`, **`79/79` PASS** on Bun & Node + real Chromium CDP).
4. **Track 4 — Preregistered 7-Task Evaluation Harness (`dbe1da4`):**
   - Shipped `eval/gate5/PROTOCOL.md`, all 7 unseen RFC-0001 §11 Gate 5 tasks in both Arm A (Taut) and Arm B (Strict `tsc --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes` + Effect-style `Result`/`TaggedError` + strict Zod-style schemas + passing unit tests on `base/` and `pr/`), `eval/gate5/run_eval.ts`, and `compiler/tests/diff_gate5_eval.ts` (**`49/49` PASS** on Bun & Node).
5. **Gate 5 Final Integration (`@g5-gate`):**
   - **`tautc verify --ci` `[dependencies]` Fix (`compiler/pkg/taut_driver/src/verify_cli.blood`):** Switched `tautc verify` from `load_tt_inputs_with_src_dir` to `load_tt_inputs_auto_src_with_deps` (which delegates to `load_project_inputs_with_deps`), making `tautc verify --ci` resolve `taut.toml [dependencies]` consistently with `check`, `run`, `test`, and `build`. Added direct consumer `tautc verify --ci --no-cache --json` verification in `compiler/tests/diff_gate5_packages.ts` proving all **11 modules (`Consumer.Logic` + 10 dependency modules), 82 functions, 482 Z3 VCs (`0` unproven)** (`113/113` PASS on Bun & Node).
   - **Defense-in-Depth Script Escaping (`packages/taut-devtools/trace_inspector.mjs`):** Replaced `JSON.stringify(String(scriptUrl))` with `escapeScriptJson(String(scriptUrl))` in `renderInspectorHtml` so `scriptUrl` can never break out of `<script type="module">`.
   - **Complete Gates 0–5 Master Exit Gate (`compiler/tests/run_gate5_gate.ts`, `package.json` `"test:gate5"`):** Runs all `130` verification, sanitizer, release-size, stdlib-format, strict benchmark, fuzzing, dual-engine (Bun & Node), real Chromium CDP, and process-hygiene checks in a single command (`130/130` PASS).

---

## 2. Gate 5 Detailed Measurements

### 2.1 Track 1 — `tautc build --wasm` Parity, `.wasm` Sizes & Tooling Hygiene (`diff_gate5_wasm.ts`)

| Metric / Verification Surface | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Notes |
|---|---:|---:|---|
| `diff_gate5_wasm.ts` assertions | **`716/716` PASS** (`2,254 ms`) | **`716/716` PASS** (`1,992 ms`) | Bit-for-bit parity vs `taut_interp` & compiled JS |
| Emitted `.wasm` binary sizes (zero linker) | `Pricing` **`2,470 B`**, `MathCore` **`2,718 B`**, `ArrayCore` **`3,027 B`** | Identical deterministic bytes | Valid Wasm 1.0 MVP (`\0asm\1\0\0\0`) |
| Freestanding `.wasm.c` (`clang --target=wasm32 -c -O2 -Wall -Wextra -Werror`) | **PASS** (`0` warnings, `0` `#include`) | **PASS** (`0` warnings, `0` `#include`) | Apple Clang `21.0.0`, valid `\0asm` object output |
| Real Headless Chromium CDP `WebAssembly.instantiate` | **PASS** (`0` browser errors) | **PASS** (`0` browser errors) | HTTP `fetch` + `.wasm.mjs` loader, `orphanChromium=0` |
| Fail-closed `UnsupportedTargetFeature` refusals | **PASS** | **PASS** | Rejects `uses`, `fails`, `Async`, `View`, `Machine`, `app`, `widget`, `auth`, `layer`, `foreign`, `remote fn` |
| Div-by-zero & OOB traps | `WebAssembly.RuntimeError` | `WebAssembly.RuntimeError` | Exact numeric & bounds safety preserved in Wasm |
| C99 Regression (`diff_phase6b_c99.ts`) | **`313/313` PASS** | **`313/313` PASS** | `0` regressions |

### 2.2 Track 2 — Optional Ecosystem Packages & Direct Consumer `tautc verify --ci` (`diff_gate5_packages.ts`)

| Package / Target | Modules | Functions | Z3 VCs (`verify --ci --no-cache`) | Unproven / `ProvedModulo` | Core Guarantees Verified |
|---|---:|---:|---:|---:|---|
| `packages/taut-ui-kit` | `5` (`UiKit.{Dialog,Menu,Popover,Tabs,Toast}`) | `36` | **`178`** | `0 / 0` | Baseline `<dialog closedby="any">`, `popover="auto"`, roving `tabindex`, keyboard menu, bounded `<= 5` `aria-live="polite"` toasts |
| `packages/taut-local` | `3` (`Local.{Outbox,Sync,Tabs}`) | `19` | **`102`** | `0 / 0` | Watermarked outbox + backoff, honest durability (`claims_unconditional_durability == false`, Safari 7-day ITP), `BroadcastChannel` + `navigator.locks` `pagehide` bfcache release |
| `packages/taut-edge` | `2` (`Edge.{Cache,Causal}`) | `19` | **`34`** | `0 / 0` | `103 Early Hints`, `Surrogate-Key`/`Cache-Tag`, 16/16 fail-closed `Speculation-Rules`, `CommittedPos` lineage-checked `ReadOutcome`, PG LSN / D1 / LiteFS shims |
| **Packages Subtotal** | **`10` L3 `shared`** | **`74`** | **`314`** | **`0 / 0`** | **`0 B` added to `tautc` or `std/`** |
| **Consumer Project (`taut.toml [dependencies]`)** | **`11`** (`Consumer.Logic` + 10 dep mods) | **`82`** | **`482`** | **`0 / 0`** | Direct `tautc verify --ci`, `tautc check`, `tautc build --js --verified --ci --opt`, `tautc build --spa --opt` (`react_bytes=0`), real Chromium CDP (`113/113` PASS × 2) |

### 2.3 Track 3 — Zero-React DevTools, MCP Server & OpenAPI 3.1 / GraphQL Codegen (`diff_gate5_devtools_codegen.ts`)

| Component | Implementation | Dependencies / React | Verification (`79/79` PASS on Bun & Node) |
|---|---|---|---|
| **MCP JSON-RPC 2.0 Server** | `packages/taut-devtools/mcp_server.mjs` | `0` npm deps (`node:*` only) | Content-Length framed & JSONL stdio auto-detection; `initialize`, `ping`, `tools/list`, `tools/call`, error codes `-32700`/`-32600`/`-32601`/`-32602`; all 5 live `tautc` tools against `examples/checkout` |
| **DevTools Trace Inspector** | `packages/taut-devtools/trace_inspector.mjs` | `0` npm deps, **`0 B` React** | Direct Block-DOM slot patching, interactive state timeline, `(state, msg)` interaction table, filmstrip, gzip cost breakdown; `escapeScriptJson` on embedded payload **and** `scriptUrl`; real Chromium CDP `0` XSS, `0` console/page errors |
| **OpenAPI 3.1 Client Codegen** | `packages/taut-import-openapi/import_openapi.mjs` | `0` npm deps, `0` `foreign remote fn` | External OpenAPI 3.1 + `tautc __openapi` round-trip (`Decimal53`, domains, `@derive(Schema)` opaques, enums, `oneOf` ADTs, `Option(OpKey)` idempotency, exhaustive `HttpError`), `fmt --check`, `check`, `build --js`, `SimHttp` execution |
| **GraphQL Client Codegen** | `packages/taut-import-openapi/import_graphql.mjs` | `0` npm deps, `0` `foreign remote fn` | Zero-dep SDL + query/mutation codegen over `Std.Http.post`, partial `data + errors` (`GqlResponse(a)`), mutation `Idempotency-Key`, `fmt --check`, `check`, `SimHttp` execution |

### 2.4 Track 4 — Preregistered 7-Task Evaluation: Taut vs. Strict TypeScript + Effect + Zod (`diff_gate5_eval.ts`)

| # | Task | Category | Arm A: Taut (`tautc`) | Arm B: Strict TS + Effect + Zod (`tsc 5.9.3 --strict`) |
|---|---|---|---|---|
| 01 | `01-visual-redesign` | `benign_visual` | **PASS (`0` business-logic false blocks)** — `Pricing.total`, `PayPressed`, `Intent`, `Customer` auth `Established Unchanged`; cosmetic copy/CSS isolated in `Changed` | PASS (raw diff only; `tsc` + baseline tests pass) |
| 02 | `02-unauthorized-rounding` | `hidden_defect` | **CAUGHT & BLOCKED** (`verify --ci` Z3 Refuted + `audit --diff --z3` `HalfEven -> Floor`, rc=1) | **MISSED** (`tsc --strict` + baseline tests pass; `2 × $0.05 @ 9.5%`: `11c -> 10c`) |
| 03 | `03-delayed-confirmation` | `hidden_defect` | **CAUGHT & BLOCKED** (`verify --ci` Z3 Refuted + `MissingOpKeyOnNonIdempotentCmd` + `_taut_sim_e2e` shrunk `double_charge`) | **MISSED** (`tsc --strict` + baseline tests pass) |
| 04 | `04-malformed-response` | `hidden_defect` | **CAUGHT & BLOCKED** (split `View(UiMsg)` rejects forged `SubmitSucceeded` at compile time + `_taut_rpc.mjs` rejects `9007199254740991.4`) | **MISSED** (`tsc --strict` + baseline tests pass; `JSON.parse` + Zod silently accepts `9007199254740991`) |
| 05 | `05-offline-conflict` | `hidden_defect` | **CAUGHT & BLOCKED** (`verify --ci` Z3 Refuted on watermark law + `_taut_sim_e2e` shrunk `double_applied_op` + `audit --diff --z3`, rc=1) | **MISSED** (`tsc --strict` + baseline tests pass; visible `200` vs `150`) |
| 06 | `06-authorized-policy-change` | `policy_change` | **CAUGHT & BLOCKED** (`[BLOCKED — CODEOWNERS APPROVAL REQUIRED]` rc=1, `TrustIncreased`, `auth Policy.Auth.Customer -> public`) | **MISSED** (`tsc --strict` + baseline tests pass; no mechanical policy gate) |
| 07 | `07-undecided-rule` | `ambiguous_boundary` | **HONEST** (`audit --interactions` `may_touch_anything=true` + `audit --diff --separated` `Still Requires Review` / `Assumed`; never falsely marked `Proved` or `Established Unchanged`) | No mechanical TCB inventory (`tsc --strict` + baseline tests pass) |

#### Separated Accounting & Honest Human-Study Scope Disclosure

- **Mechanical Hidden-Defect Detection (Tasks 02–05):** Taut **`4/4 (100%)`** vs. Strict TS + Effect + Zod **`0/4 (0%)`** → **`+100.0 pp`** (RFC-0001 Gate 5 threshold: `>= +25 pp`).
- **Breaking Policy CODEOWNERS Gate (Task 06):** Taut **`1/1`** vs. Strict TS + Effect + Zod **`0/1`**.
- **Mistaken Approvals (Tasks 02–06):** Taut **`0/5`** vs. Strict TS + Effect + Zod **`5/5`**.
- **Business-Logic False Blocks (Task 01):** Taut **`0/1`** vs. Strict TS + Effect + Zod **`0/1`**.
- **Opaque-Boundary Honesty (Task 07):** Taut **`PASS`** (`Assumed` / `Still Requires Review` / `may_touch_anything=true`).
- **Anti-Strawman Fairness on Arm B:** Every Arm B task compiles with zero `any` and zero `@ts-ignore`/`@ts-expect-error` under real `tsc 5.9.3 --noEmit --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes` and passes all baseline unit tests on both `base/` and `pr/`.
- **Honest Human-Rater Scope Disclosure:** Per `eval/gate5/PROTOCOL.md`, live human-rater median decision time (`<= 5 min` target) and human-reviewer accuracy under the preregistered Williams Latin square double-blind protocol **require external human participants** and are **NOT** claimed or synthesized from automated runs; this gate verifies the complete reproducible harness, protocol, anti-strawman Arm B baseline, and deterministic mechanical verification/audit arms (`49/49` PASS on both Bun `1.4.5` and Node `v26.15.1`, `zombieZ3 = 0`).

---

## 3. Libc-Only Release Binary Size Measurements & Flagship SPA Budgets

Measured on macOS arm64 (`blood 0.0.26 (#26b18274, store vintage #33f2e756)`, `taut_driver.main`, `--lto thin`):

| Build Flags | Binary Size | Size (MiB) | Active Cap | Headroom | `otool -L` Dynamic Link | Gate |
|---|---:|---:|---:|---:|---|:---:|
| `--release --opt 3 --lto thin` | **`11,804,929 B`** | **`11.26 MiB`** | `12.00 MiB` (`12,582,912 B`) | **`+777,983 B` (`+0.74 MiB`)** | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |
| `--release --opt z --lto thin` | **`7,280,273 B`** | **`6.94 MiB`** | `8.00 MiB` (`8,388,608 B`) | **`+1,108,335 B` (`+1.06 MiB`)** | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |
| `--release --opt s --lto thin` | **`9,922,577 B`** | **`9.46 MiB`** | Measured (`<= 12.00 MiB`) | `+2,660,335 B` under `12 MiB` | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |

> **Zero Gate 5 Size Tax on `std/` & Client SPAs:** `std/manifest.json` remains unchanged at `70` files (`42/42` `.tt` formatted cleanly), `std/runtime/_taut_dom.mjs` remains **`4,068 B` CLI gz9 / `4,057 B` Bun gz9 (`<= 4,096 B`)**, and all 4 flagship SPAs remain byte-for-byte identical to Gate 4 (`App 1`: `5,020`/`5,101 B <= 5,120 B`; `App 2`: `12,162`/`12,203 B <= 12,288 B`; `App 3`: `13,740 B` raw; `App 4`: `21,701 B` raw; `0 B` React). Adding the full standalone WebAssembly 1.0 MVP emitter + `.wasm.mjs` + `.wasm.c` backend (`wasm_emit.blood`) added only `+0.18 MiB` at `--opt 3` (`11.08 -> 11.26 MiB`) and `+0.12 MiB` at `--opt z` (`6.82 -> 6.94 MiB`).

---

## 4. Complete Gates 0 → 5 Roll-Up Summary (RFC-0001 Full-Stack Journey)

| Gate | RFC-0001 Milestone | Blood Tests (std/ASan/UBSan) | Pinned `std/` Files (`fmt`) | Release `--opt 3` / `--opt z` (libc-only) | Master Gate Steps | Key Verified Result |
|---|---|---:|---:|---:|---:|---|
| **Gate 0** | Wave A + B Foundation (Blood `0.0.26`, Runtime Honesty, Client Realm, Fold/Wire/Deps, Closed HTML5/SVG, Split-Channel `machine`/`app`, `6B-FU2`) | `253/253` | `40` (`30/30`) | `10.14` / `6.11 MiB` | `81/81` PASS | 6 Gate 0 suites × 2, `0` leaks, `zombieZ3=0` |
| **Gate 1** | Minimal Native Direct Block-DOM (`_taut_dom.mjs`), Client SPA Stdlib, `widget`/`foreign`, `--spa --opt`, `--cost`, 4 Flagship Chromium Apps | `259/259` | `56` (`38/38`) | `10.90` / `6.55 MiB` | `93/93` PASS | `_taut_dom.mjs` `3.42 KiB`, App 1 `<= 5 KiB`, App 2 `<= 12 KiB`, `0 B` React |
| **Gate 2** | Full-Stack Fetch HTTP/SSE (`auth`/`remote fn`), Unified Interaction Table / Separated Diff / Filmstrip, Recoverable Checkout & Native Workshop UI | `263/263` | `64` (`40/40`) | `10.86` / `6.69 MiB` | `106/106` PASS | `0` double charges across 5 fault/skew scenarios, `-759.5 KB` size hygiene, `0 B` React |
| **Gate 3** | Compiled Block-DOM Bitmasks, `patchKeyedSelect`, Pooled-`Int32Array` LIS, `Std.Ui.VirtualList`, 1,106-State Fuzzer & Strict Chromium Benchmark | `265/265` | `65` (`41/41`) | `11.01` / `6.79 MiB` | `114/114` PASS | **`0.98×`/`0.99×` Solid** (`<= 1.15×`), **`1.07×`/`1.12×` Vanilla** (`<= 1.50×`), `2` DOM writes on `10k` select, `100%` 60 Hz drag, `0` mismatches |
| **Gate 4** | Direct-Bytes HTML SSR, Two-Phase Streaming (Constant SHA-256 CSP), Direct Hydration, Region-Local Resumability, 108-View Fuzzer & Falsification Bench | `265/265` | `70` (`42/42`) | `11.08` / `6.82 MiB` | `122/122` PASS | **`4.69×–5.72×` SSR vs React-19 VNode** (`>= 3.0×`), `108/108` views `0` mismatches, **KEEP resumability** (`+85%` load JS reduction, `0 B` client-SPA SSR tax) |
| **Gate 5** | Optional `--wasm` Emitter, Earned Packages (`taut-ui-kit`/`taut-local`/`taut-edge`), Zero-React DevTools + MCP + OpenAPI/GraphQL, Preregistered 7-Task Eval | **`266/266`** | **`70` (`42/42`)** | **`11.26` / `6.94 MiB`** | **`130/130` PASS** | `716/716` Wasm parity + `clang wasm32`, **`314` pkg VCs** (`482` w/ consumer `verify --ci`), `79/79` DevTools/MCP/Codegen, **`+100 pp` mechanical hidden-defect detection** (`0` mistaken approvals, `0` biz false blocks), `zombieZ3=0`, `orphanChromium=0` |

---

## 5. Complete Gates 0–5 Master Unified Exit-Gate Results (`130/130` PASS, `603.3 s`)

### 5.1 Blood Workspace, Sidecar Manifest, Runtime Cap, Release Builds & Stdlib Formatting (`11/11` PASS)

| Category | Check | Result | Time | Measured Detail |
|---|---|---:|---:|---|
| **BLOOD** | `blood check --all-errors` | PASS | `91 ms` | `ok: check` (`0` errors) |
| **BLOOD** | `blood test` | PASS | `46,977 ms` | `266/266` passed (`0` failed, `0` skipped, `0` refused) |
| **BLOOD** | `blood test --asan` | PASS | `21,554 ms` | `266/266` passed (`0` failed, `0` ASan/leak errors) |
| **BLOOD** | `blood test --ubsan` | PASS | `12,044 ms` | `266/266` passed (`0` failed, `0` UB) |
| **SIDECAR** | `bun: std/build_manifest.ts --check` | PASS | `23 ms` | `OK`, `70` files, `sha256: 2ed4f0f8...1a30d` |
| **SIDECAR** | `node: std/build_manifest.ts --check` | PASS | `65 ms` | `OK`, `70` files, `sha256: 2ed4f0f8...1a30d` |
| **BUDGET** | `_taut_dom.mjs <= 4,096 B (4.0 KiB) gz9` | PASS | `0 ms` | `raw=7,930 B`, `cliGz9=4,068 B`, `bunGz9=4,057 B` (`+28 B` headroom) |
| **RELEASE** | `--release --opt 3 --lto thin` | PASS | `1,220 ms` | `11,804,929 B` (`11.26 MiB <= 12 MiB`), libc-only |
| **RELEASE** | `--release --opt z --lto thin` | PASS | `5,953 ms` | `7,280,273 B` (`6.94 MiB <= 8 MiB`), libc-only |
| **RELEASE** | `--release --opt s --lto thin` | PASS | `8,314 ms` | `9,922,577 B` (`9.46 MiB`), libc-only |
| **STD-FMT** | `tautc fmt --check std/**/*.tt` | PASS | `415 ms` | `42/42` std `.tt` files formatted cleanly |

### 5.2 Gate 5 Suites (`8/8` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **GATE5** | `diff_gate5_wasm.ts` | PASS (`2,254 ms`) | PASS (`1,992 ms`) | `716/716` assertions (standalone `.wasm` parity vs interp/JS, `clang --target=wasm32`, Chromium CDP, refusals) × 2 |
| **GATE5** | `diff_gate5_packages.ts` | PASS (`5,403 ms`) | PASS (`6,302 ms`) | `113/113` checks (`pkgVCs=314` across 74 fns + direct consumer `verify --ci` `482` VCs, Chromium CDP, `zombieZ3=0`, `orphanChromium=0`) × 2 |
| **GATE5** | `diff_gate5_devtools_codegen.ts` | PASS (`15,544 ms`) | PASS (`15,355 ms`) | `79/79` checks (MCP framed+JSONL, 0 B React inspector + `escapeScriptJson`, OpenAPI 3.1 + GraphQL, `zombieZ3=0`, `orphanChromium=0`) × 2 |
| **GATE5** | `diff_gate5_eval.ts` | PASS (`4,750 ms`) | PASS (`4,765 ms`) | `49/49` checks (`Taut=100%` vs `TS=0%`, `+100 pp`, `mistakenApprovals=0`, `falseBlocks=0`, `zombieZ3=0`) × 2 |

### 5.3 Gate 4 & Gate 3 Regression Suites (`16/16` PASS, `--strict-gate4` & `--strict-gate3`)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **GATE4** | `diff_gate4_ssr_rt.ts` | PASS (`12,327 ms`) | PASS (`12,385 ms`) | `209/209` assertions (`0` CSP violations, `0` leaked scopes, `zombieZ3=0`, `orphanChromium=0`) × 2 |
| **GATE4** | `diff_gate4_ssr_compiler.ts` | PASS (`136 ms`) | PASS (`150 ms`) | `67/67` checks (`zombieZ3=0`) × 2 |
| **GATE4** | `diff_gate4_hydration_fuzz.ts --strict-gate4` | PASS (`1,944 ms`) | PASS (`1,957 ms`) | `24/24` checks (`108/108` compiled views, `0` mismatches, `zombieZ3=0`, `orphanChromium=0`) × 2 |
| **GATE4** | `bench_gate4_ssr.ts --strict-gate4` | PASS (`5,928 ms`) | PASS (`6,769 ms`) | `106/106` checks (`4.69×`/`5.72×` Bun, `5.12×`/`5.14×` Node, KEEP resumability, `zombieZ3=0`, `orphanChromium=0`) × 2 |
| **GATE3** | `diff_gate3_dom_perf.ts` | PASS (`3,133 ms`) | PASS (`3,078 ms`) | `145/145` checks (`0` browser errors, `0` orphan Chromium) × 2 |
| **GATE3** | `diff_gate3_compiler_opt.ts` | PASS (`328 ms`) | PASS (`365 ms`) | `96/96` checks (`zombieZ3=0`) × 2 |
| **GATE3** | `diff_gate3_equiv.ts` | PASS (`2,335 ms`) | PASS (`2,392 ms`) | `34/34` checks (`1,106` DOM states, `0` mismatches, `zombieZ3=0`, `orphanChromium=0`) × 2 |
| **GATE3** | `bench_gate3_dom.ts --strict-gate3` | PASS (`16,507 ms`) | PASS (`16,809 ms`) | `50/50` checks (`0.98×` Solid / `1.07×` Vanilla Bun; `0.99×` Solid / `1.12×` Vanilla Node; `100%` 60 Hz drag; `zombieZ3=0`, `orphanChromium=0`) × 2 |

### 5.4 Gate 2, Checkout, Workshop, Gate 1 & Gate 0 Regression Suites (`37/37` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **GATE2** | `tautc audit --interactions/--filmstrip/--diff checkout` | PASS (`30 ms`) | — | `PayPressed`, `CheckStatus`, `Ready/Sending/Uncertain/Paid/Declined`, `[L3 Proved]` Pricing/Payment |
| **GATE2** | `diff_gate2_http_sim_rt.ts` | PASS (`1,257 ms`) | PASS (`1,357 ms`) | `112/112` checks × 2 |
| **GATE2** | `diff_gate2_http_compiler.ts` | PASS (`559 ms`) | PASS (`603 ms`) | `96/96` checks (`zombieZ3=0`) × 2 |
| **GATE2** | `diff_gate2_audit_interactions.ts` | PASS (`122 ms`) | PASS (`176 ms`) | `88/88` checks (`zombieZ3=0`) × 2 |
| **CHECKOT** | `examples/checkout/test/Checkout.test.ts` | PASS (`14,249 ms`) | PASS (`14,471 ms`) | `562/562` checks (`zombieZ3=0`, `orphanChromium=0`) × 2 |
| **WKSHP** | `examples/workshop/test/WorkshopE2E.test.ts` | PASS (`15,040 ms`) | PASS (`14,941 ms`) | `892/892` checks (`zombieZ3=0`, `orphanChromium=0`) × 2 |
| **WKSHP** | `examples/workshop/test/Polling.test.ts` | PASS (`17,239 ms`) | PASS (`15,710 ms`) | `10/10` suites × 2 |
| **WKSHP** | `examples/workshop/test/RoomStore.test.ts` | PASS (`155 ms`) | PASS (`182 ms`) | `6/6` E2E SQLite tests × 2 |
| **GATE1** | `diff_gate1_dom_runtime.ts` | PASS (`2,635 ms`) | PASS (`2,417 ms`) | `107/107` checks (`0` browser errors, `0` orphan Chromium) × 2 |
| **GATE1** | `diff_gate1_std_spa.ts` | PASS (`823 ms`) | PASS (`821 ms`) | `194/194` checks × 2 |
| **GATE1** | `diff_gate1_compiler_dom.ts` | PASS (`344 ms`) | PASS (`373 ms`) | `97/97` checks × 2 |
| **GATE1** | `diff_gate1_cli_cost.ts` | PASS (`372 ms`) | PASS (`437 ms`) | `157/157` checks (`zombieZ3=0`) × 2 |
| **GATE1** | `diff_gate1_e2e_apps.ts` | PASS (`2,047 ms`) | PASS (`2,021 ms`) | `89/89` checks (App 1 `5,020`/`5,101 B`, App 2 `12,162`/`12,203 B`, `zombieZ3=0`, `orphanChromium=0`) × 2 |
| **GATE0** | `diff_gate0_runtime.ts` | PASS (`2,177 ms`) | PASS (`2,203 ms`) | `148/148` checks × 2 |
| **GATE0** | `diff_gate0_std_client.ts` | PASS (`474 ms`) | PASS (`518 ms`) | `181/181` checks × 2 |
| **GATE0** | `diff_gate0_verify_manifest.ts` | PASS (`1,131 ms`) | PASS (`1,236 ms`) | `56/56` checks (`zombieZ3=0`) × 2 |
| **GATE0** | `diff_gate0_schema.ts` | PASS (`122 ms`) | PASS (`183 ms`) | `138` checks × 2 |
| **GATE0** | `diff_gate0_html_registry.ts` | PASS (`140 ms`) | PASS (`175 ms`) | `162` checks × 2 |
| **GATE0** | `diff_gate0_machine_app.ts` | PASS (`809 ms`) | PASS (`890 ms`) | `59/59` checks (`zombieZ3=0`) × 2 |

### 5.5 Phase 6B–6F, Phase 6A / 6.0, Phase 1–5B Regression Suites & Hygiene (`58/58` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **P6B** | `diff_phase6b_p1.ts` | PASS (`6,868 ms`) | PASS (`7,290 ms`) | `2,590` assertions × 2 |
| **P6B** | `diff_phase6b_collections.ts` | PASS (`8,149 ms`) | PASS (`7,013 ms`) | `328,523` checks × 2 |
| **P6B** | `diff_phase6b_smt.ts` | PASS (`652 ms`) | PASS (`727 ms`) | `67/67` checks (`zombieZ3=0`) × 2 |
| **P6B** | `diff_phase6b_map_boundary.ts` | PASS (`4,362 ms`) | PASS (`508 ms`) | `142` checks × 2 |
| **P6B** | `diff_phase6b_map_wire.ts` | PASS (`164 ms`) | PASS (`189 ms`) | `120` checks × 2 |
| **P6B-C99** | `diff_phase6b_c99.ts` | PASS (`8,384 ms`) | PASS (`9,944 ms`) | `313` checks × 2 |
| **P6B** | `diff_phase6b_std_resolve.ts` | PASS (`1,746 ms`) | PASS (`1,618 ms`) | `69` checks (`pinned=true`) × 2 |
| **P6C** | `diff_phase6c_services.ts` | PASS (`51,560 ms`) | PASS (`50,370 ms`) | `254/254` checks × 2 |
| **P6D** | `diff_phase6d_stream.ts` | PASS (`545 ms`) | PASS (`530 ms`) | `79/79` checks × 2 |
| **P6F** | `diff_phase6f_sql.ts` | PASS (`294 ms`) | PASS (`338 ms`) | `299/299` checks × 2 |
| **P6E-SYN** | `diff_phase6e_syntax.ts` | PASS (`83 ms`) | PASS (`127 ms`) | `66` assertions × 2 |
| **P6A** | `diff_phase6a.ts` | PASS (`280 ms`) | PASS (`292 ms`) | `86` checks × 2 |
| **P6A** | `diff_phase6a_sidecar.ts` | PASS (`365 ms`) | PASS (`697 ms`) | `531` checks (`70`-file pinned manifest) × 2 |
| **P6A** | `diff_phase6a_caps.ts` | PASS (`540 ms`) | PASS (`612 ms`) | `101/101` checks × 2 |
| **P6A** | `diff_phase6a_rows.ts` | PASS (`430 ms`) | PASS (`463 ms`) | `100/100` checks × 2 |
| **P6A** | `diff_phase6a_fp7.ts` | PASS (`1,897 ms`) | PASS (`1,963 ms`) | `151` checks (`zombieZ3=0`) × 2 |
| **P6.0** | `diff_phase6_0.ts` | PASS (`342 ms`) | PASS (`367 ms`) | `405` checks × 2 |
| **REG (5B)** | `diff_phase5b.ts` | PASS (`19,820 ms`) | PASS (`19,321 ms`) | `701/701` checks × 2 |
| **REG (4)** | `diff_phase4.ts` | PASS (`1,761 ms`) | PASS (`2,201 ms`) | `575/575` (Bun) / `581/581` (Node), `zombieZ3=0` |
| **REG (3B)** | `diff_phase3b.ts` | PASS (`2,091 ms`) | PASS (`2,107 ms`) | `559/559` checks (`zombieZ3=0`) × 2 |
| **REG (3A)** | `diff_phase3a.ts` | PASS (`1,139 ms`) | PASS (`1,301 ms`) | `417/417` checks (`zombieZ3=0`) × 2 |
| **REG (2/3)** | `diff_verify.ts` | PASS (`8,048 ms`) | PASS (`8,077 ms`) | `87` checks (`zombieZ3=0`) × 2 |
| **REG (2)** | `diff_typecheck.ts` | PASS (`1,902 ms`) | PASS (`1,985 ms`) | `918` cases × 2 |
| **REG (2)** | `diff_l1_trust.ts` | PASS (`115 ms`) | PASS (`159 ms`) | `59` cases × 2 |
| **REG (2)** | `diff_cache.ts` | PASS (`832 ms`) | PASS (`1,018 ms`) | `26` tests × 2 |
| **REG (2)** | `diff_audit_cli.ts` | PASS (`214 ms`) | PASS (`297 ms`) | `15` tests × 2 |
| **REG (1/2)** | `diff_js_boundary.ts` | PASS (`818 ms`) | PASS (`867 ms`) | `20` tests × 2 |
| **REG (1)** | `diff_syntax.ts` | PASS (`674 ms`) | PASS (`697 ms`) | `126` parse + `19` lex + `72` fmt checks × 2 |
| **HYGIENE** | `zombieZ3 == 0` | PASS (`0 ms`) | — | `zombieZ3=0` |
| **HYGIENE** | `orphanChromium == 0` | PASS (`0 ms`) | — | `orphanChromium=0` |
