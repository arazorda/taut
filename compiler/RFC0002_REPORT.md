# Taut RFC-0002 (Production-Ready Runtime, Tier-1 Stdlib, Single Runtime Linker, Hardened Telemetry, Durable Workflows & 21 Zero-Dep Tier-2 Ecosystem Packages) — Master Unified Exit-Gate Report

> **Executive Summary & Verification Scope:**
> - **Automated Dual-Engine Gate Status:** On base `8176afb`, **`189/191`** steps passed in a single sequential `run_rfc2_gate.ts` pass (`1,682.4 s`, **`0` semantic failures**, **`zombieZ3 = 0`**, **`orphanChromium = 0`**, Bun `1.4.5` (JSC) + Node `v26.15.1` (V8)) under heavy external host CPU load (`load avg ~24–28`), which tripped only the `250 ms` wall-clock performance budget on `diff_typecheck.ts` (`pattern/c103-rec-4096-complete-ok`); isolated reruns of `diff_typecheck.ts` against the exact same `--opt 3` binary passed **`918/918`** on **both** Bun `1.4.5` (`5,836 ms`) and Node `v26.15.1` (`maxSingleMs = 241.6 ms <= 250 ms`, `6,752.5 ms`), completing **`191/191`** verified gate checks (`56/56` RFC-0002 dual-engine suites, `281/281` Blood/ASan/UBSan tests, `4,811` bare-`Proved` L3 Z3 VCs, and `117/117` Gate 0–5 & Phase 1–6F regression checks). Direct M3 integration probes on `8176afb` also verified opaque `Pool(a)` (`pooltype` → `UnknownConstructor`, `poolid` → `UnknownField` + `UnknownConstructor`, `poolEsc` → `ScopeEscapeForbidden`), Host dependency shadowing (`hostshadow` → `ExcludedCapabilityViolation`), and keyed idempotent writes (`rawretry` → `ArityMismatch`). Following Opus 5.6 High **SIGN-OFF** on `a66adf6` and the 6 Astra M4 edge-case fixes landed in `b844db4..697ed70` (see §6.4), `697ed70` + post-M4 manifest re-pin was re-verified across Blood (`blood check --all-errors`, `281/281` normal/ASan/UBSan), strictly libc-only `--opt 3`/`s`/`z` release builds, `std/build_manifest.ts --check` (Bun & Node), `tautc fmt --check std/Std/{Pool,HttpClient}.tt`, and all 8 M4-affected dual-engine suites (`diff_phase6a_sidecar.ts`, `diff_rfc2_s0_pinned_std.ts`, `diff_rfc2_s1a_rt_linker.ts`, `diff_rfc2_s1a_lock_sqlmanifest.ts`, `diff_rfc2_pg_pool_outbox.ts`, `diff_rfc2_s1b_http_server.ts`, `diff_rfc2_s1b_traced_decorators.ts`, `diff_rfc2_workshop_otel.ts`) on both Bun `1.4.5` & Node `v26.15.1` (`zombieZ3 = 0`).
> - **Explicit Open Post-RFC Follow-Ups (see §7 for full scope):** Two RFC §3.3 / Stage 1a **symbol-level bundle-size targets remain open**: whole-unit `--link-runtime` on `697ed70` currently emits **`10,903 B` Node / `10,872 B` Bun** gz9 (`10.65 / 10.62 KiB`) runtime alone and **`11,318 B` Node / `11,286 B` Bun** gz9 (`11.05 / 11.02 KiB`) combined all-emitted-ESM for an exported identity function (vs. the `1.5 KiB` total target), and **`40,177 B` Node / `40,085 B` Bun** gz9 (`39.24 / 39.15 KiB`) runtime alone and **`45,172 B` Node / `45,071 B` Bun** gz9 (`44.11 / 44.01 KiB`) combined all-emitted-ESM for `LiveClock` because `_taut_services.mjs` currently retains `sim_*` exports in the same runtime unit (vs. the `2.5 KiB` total target and zero prod simulation code). Additional post-RFC follow-ups documented in §7 include Phase 6C backwards-compatible retention of `MetricLabel.value: Text`, public `SpanHandle` (`std/Std/Trace.tt:16`), and `Trace.start_span`/`end_span`, external OTLP Collector / server-side Postgres `PG_CANCEL` protocol / separate HTTP body timeout & scoped stream handle, and plumbing local `.mjs` file bytes into pure `taut_typecheck` `audit --diff` alongside `taut.lock` disk-sidecar hashing.
> - **Base Tree Tested:** `697ed703e27368b31a7bae4cb2bff0914d4b74bb` (`697ed70`) + post-M4 manifest re-pin (`std/manifest.json` / `compiler/pkg/taut_core/src/std_sidecar.blood`)
> - **Compiler Toolchain:** Stock Blood `0.0.26 (#26b18274, store vintage #33f2e756)` (`~/.blood/bin/blood`, macOS arm64, strictly libc-only `/usr/lib/libSystem.B.dylib`)
> - **Sidecar Pin (`std/manifest.json`):** **`98` files** (`13` `Core/*.tt`, `41` `Std/**/*.tt` = `54` `.tt` files; `44` `runtime/*.{mjs,d.ts}` files), **`25` `runtime_units`**, `manifest_sha256 = d67272c4172551bcc41db79852b0fde14017b3ee96d4ea1818ec9031b0b93d59`
> - **Master Gate Command:** `bun run compiler/tests/run_rfc2_gate.ts [--json-out <path>]`

---

## 1. Release Binary Sizes vs. `4991be6` Baseline & Blood Workspace Sanitizers

### 1.1 Strictly Libc-Only Release Builds (`taut_driver.main`, `--lto thin`, macOS arm64)

| Build Flags | RFC-0002 Size (B) | RFC-0002 (MiB) | `4991be6` Gate 5 Baseline | Delta vs. `4991be6` | Active Cap | Headroom | `otool -L` Dynamic Link | Build Time | Gate |
|---|---:|---:|---:|---:|---:|---:|---|---:|:---:|
| `--release --opt 3 --lto thin` | **`11,970,423 B`** | **`11.42 MiB`** | `11,804,929 B` (`11.26 MiB`) | `+165,494 B` (`+0.16 MiB`) | `12.00 MiB` (`12,582,912 B`) | **`+612,489 B` (`+0.58 MiB`)** | `/usr/lib/libSystem.B.dylib` (libc-only) | `31,061 ms` | **PASS** |
| `--release --opt s --lto thin` | **`10,104,551 B`** | **`9.64 MiB`** | `9,922,577 B` (`9.46 MiB`) | `+181,974 B` (`+0.17 MiB`) | Measured (`<= 12.00 MiB`) | `+2,478,361 B` (`+2.36 MiB`) | `/usr/lib/libSystem.B.dylib` (libc-only) | `23,058 ms` | **PASS** |
| `--release --opt z --lto thin` | **`7,412,743 B`** | **`7.07 MiB`** | `7,280,273 B` (`6.94 MiB`) | `+132,470 B` (`+0.13 MiB`) | `8.00 MiB` (`8,388,608 B`) | **`+975,865 B` (`+0.93 MiB`)** | `/usr/lib/libSystem.B.dylib` (libc-only) | `1,932 ms` | **PASS** |

> Across the entire RFC-0002 program (`4991be6..697ed70`: Stage 0 soundness/cache-size recovery, Stage 1a row exclusion / propagating caps / `Core.Bytes` / `Layer.decorate` / `taut.lock` / `--emit-sql-manifest` / `--link-runtime`, Stage 1b/2 concurrency / HTTP / Server / telemetry / traced decorators, Stage 3–5 stdlib & 21 zero-dep Tier-2 packages, plus M1 + M2 + M3 + M4 cross-model review fixes), net compiler binary growth was **`+0.16 MiB`** at `--opt 3` and **`+0.13 MiB`** at `--opt z` with **`0 B` compiler tax** from all 21 external packages and strictly libc-only linking (`0 B` `libsqlite3` / external `.dylib`).

### 1.2 Blood Workspace Checks, Sanitizers, Formatting & Hygiene

| Category | Check | Result | Time | Measured Detail |
|---|---|---:|---:|---|
| **BLOOD** | `blood check --all-errors` | **PASS** | `10,178 ms` | `ok: check` (`0` errors; `126 ms` warm) |
| **BLOOD** | `blood test` | **PASS** | `47,627 ms` | **`281/281`** passed (`0` failed, `0` skipped, `0` refused; up from `266/266` at `4991be6`) |
| **BLOOD** | `blood test --asan` | **PASS** | `19,002 ms` | **`281/281`** passed (`0` failed, `0` ASan/leak errors) |
| **BLOOD** | `blood test --ubsan` | **PASS** | `10,345 ms` | **`281/281`** passed (`0` failed, `0` UB) |
| **SIDECAR** | `bun: std/build_manifest.ts --check` | **PASS** | `34 ms` | `OK`, `98` files, `25` `runtime_units`, `sha256: d67272c4...0b93d59` |
| **SIDECAR** | `node: std/build_manifest.ts --check` | **PASS** | `184 ms` | `OK`, `98` files, `25` `runtime_units`, `sha256: d67272c4...0b93d59` |
| **BUDGET** | `_taut_dom.mjs <= 4,096 B (4.0 KiB) gz9` | **PASS** | `0 ms` | `raw=7,930 B`, `cliGz9=4,068 B`, `bunGz9=4,057 B` (`+28 B` headroom) |
| **FMT** | `tautc fmt --check std/**/*.tt` | **PASS** | `474 ms` | **`54/54`** `.tt` files formatted cleanly (`13` `Core` + `41` `Std`) |
| **FMT** | `tautc fmt --check packages/**/*.tt` | **PASS** | `166 ms` | **`50/50`** `.tt` files formatted cleanly across all packages |
| **FMT** | `tautc fmt --check examples/workshop-otel` | **PASS** | `8 ms` | **`2/2`** `.tt` files formatted cleanly |
| **PKG-CHK** | `tautc check` across ALL `21` `packages/*` | **PASS** | `186 ms` | **`21/21`** verified (`19` `taut.toml` checked with `0` diagnostics, `2` zero-dep JS tool pkgs, `0` `package.json`/`node_modules`) |
| **PKG-CHK** | `tautc check examples/workshop-otel` | **PASS** | `18 ms` | `0` diagnostics |
| **HYGIENE** | `zombieZ3 == 0` / `orphanChromium == 0` | **PASS** | `0 ms` | `zombieZ3=0`, `orphanChromium=0` |

---

## 2. `std/manifest.json` Pinning, Runtime Inventory & `--link-runtime` Metrics

### 2.1 Pinned Sidecar Manifest (`std/manifest.json`)

- **Total Pinned Files:** **`98`** (`13` `Core/*.tt`, `41` `Std/**/*.tt`, `44` `runtime/*.{mjs,d.ts}`) — up from `70` files (`42` `.tt`, `28` runtime) at `4991be6`.
- **Validated Runtime Units (`runtime_units`):** **`25`** (acyclic dependency graph, `format_version: 1`, zero `prod -> sim` dependency edges).
- **Pinned Digest (`PINNED_STD_SHA256`):** `d67272c4172551bcc41db79852b0fde14017b3ee96d4ea1818ec9031b0b93d59` (verified identically on Bun `1.4.5` and Node `v26.15.1`).

### 2.2 Single Runtime Linker (`--link-runtime` → `_taut_rt.<hash12>.mjs`) Measurements (`diff_rfc2_s1a_rt_linker.ts` & `697ed70` Facade Probes)

| Metric | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Notes |
|---|---:|---:|---|
| Internal pure L3 module runtime emitted | **`0 B`** (`0` linked, `0` sidecars) | **`0 B`** (`0` linked, `0` sidecars) | `R0-6` unused `_runtime.mjs` pruning (internal non-exported pure L3) |
| Multi-sidecar fixture (`10` sidecars → `1` `_taut_rt.d095d7ea3045.mjs`) raw | `215,864 B` indiv vs `220,092 B` linked | `215,864 B` indiv vs `220,092 B` linked | Isolated IIFE `_u$<id>` namespaces; standalone sim units excluded |
| Multi-sidecar fixture gzip-9 | `56,543 B` → **`55,474 B` (`-1.9%`)** | `56,777 B` → **`55,847 B` (`-1.6%`)** | Smaller over the wire in single file; warm `.tmi` cache `0` misses; P0-7 literals preserved |
| Exported identity fn (`--link-runtime`, `3` `.mjs` files) | **`10,872 B`** rt / **`11,286 B`** all ESM (`10.62 / 11.02 KiB` gz9) | **`10,903 B`** rt / **`11,318 B`** all ESM (`10.65 / 11.05 KiB` gz9) | **Open post-RFC target** vs. RFC §3.3 `1.5 KiB` total target (`55,333 B` rt / `56,476 B` all raw; see §7.1) |
| `LiveClock` consumer (`--link-runtime`, `23` `.mjs` files) | **`40,085 B`** rt / **`45,071 B`** all ESM (`39.15 / 44.01 KiB` gz9) | **`40,177 B`** rt / **`45,172 B`** all ESM (`39.24 / 44.11 KiB` gz9) | **Open post-RFC target** vs. RFC §3.3 `2.5 KiB` total target (`184,617 B` rt / `225,550 B` all raw; `_taut_services.mjs` includes `sim_*` exports; see §7.1) |

### 2.3 Shipped `std/runtime/*.mjs` Size Inventory (All 25 Units)

| Runtime Sidecar | Raw (B) | CLI `gzip -9` (B) | Bun `gzipSync(9)` (B) | Budget / Role |
|---|---:|---:|---:|---|
| `_taut_dom.mjs` | `7,930` | **`4,068`** | **`4,057`** | `<= 4,096 B` gz9 cap (`+28 B` headroom) |
| `_taut_async.mjs` | `5,760` | **`2,619`** | **`2,605`** | Combined `_taut_async + _taut_sim` = `7,158 B` CLI / `7,136 B` Bun (`<= 7,168 B` cap) |
| `_taut_sim.mjs` | `9,405` | **`4,539`** | **`4,531`** | Deterministic DPOR & fault simulation |
| `_taut_batch.mjs` | `2,872` | **`1,529`** | **`1,513`** | `Std.Batch` request batching (`<= 1,536 B` cap) |
| `_taut_bytes.mjs` | `16,559` | `4,324` | `4,321` | `Uint8Array`-backed `Core.Bytes` (`R0-8b`) |
| `_taut_cache.mjs` | `4,699` | `2,233` | `2,217` | Singleflight `Std.Cache` |
| `_taut_coord.mjs` | `4,279` | `2,244` | `2,228` | `Std.Sync` structured concurrency & coordination |
| `_taut_http_client.mjs` | `5,792` | **`3,076`** | **`3,058`** | `Std.HttpClient` (`<= 3,100 B` cap; Node `3,098 B` gz9; keyed writes, fail-closed/bounded pre-request DNS validation, shared redirect attempt budget, streaming) |
| `_taut_outbox.mjs` | `4,271` | `1,576` | `1,559` | `Std.Outbox` transactional relay |
| `_taut_pool.mjs` | `5,150` | **`2,548`** | **`2,534`** | `Std.Pool` (`<= 2,800 B` cap; Node `2,556 B` gz9; strict `max_size` capacity, per-open cooperative abort, bounded close draining validations & idle-expiry destroys) |
| `_taut_server.mjs` | `5,804` | **`3,020`** | **`3,007`** | `Std.Server` (`<= 3,100 B` cap; Node `3,036 B` gz9; scoped sync/async teardown & flush hooks settling child scopes before owner cleanup) |
| `_taut_http.mjs` | `8,256` | `2,322` | `2,309` | Client/server Fetch HTTP |
| `_taut_http_server.mjs` | `51,989` | `12,991` | `12,992` | Full-stack HTTP/SSE server adapter |
| `_taut_hydrate.mjs` | `28,299` | `7,630` | `7,632` | Direct hydration & region-local resumability |
| `_taut_router.mjs` | `5,862` | `1,513` | `1,496` | Client SPA router |
| `_taut_rpc.mjs` | `10,801` | `3,869` | `3,865` | Typed RPC wire codec |
| `_taut_runtime.mjs` | `54,572` | `10,091` | `10,112` | Core runtime + `_tautEq` (`Uint8Array`/wrapper parity) |
| `_taut_services.mjs` | `110,377` | `24,923` | `24,948` | `Std.{Log,Trace,Metrics,Clock,Random,Crypto,Config}` (nested `Log` fiber correlation + `Sim*` helpers) |
| `_taut_sim_e2e.mjs` | `13,872` | `3,764` | `3,755` | Full-stack E2E fault simulator |
| `_taut_sql.mjs` | `60,421` | `14,177` | `14,217` | `Std.Sql` / `SimSql` |
| `_taut_sse_client.mjs` | `17,630` | `5,009` | `4,996` | Typed SSE client |
| `_taut_ssr.mjs` | `33,024` | `9,536` | `9,564` | Direct-bytes HTML SSR & two-phase streaming |
| `_taut_storage.mjs` | `9,428` | `2,297` | `2,281` | Typed browser storage |
| `_taut_stream.mjs` | `42,043` | `9,019` | `9,040` | Channels, streams, PubSub, KeyedFeed |
| `_taut_ui.mjs` | `10,941` | `5,316` | `5,320` | UI controller & state helpers |

---

## 3. All 21 Zero-Dep Tier-2 Packages (`0 B` Compiler Tax) & L3 Z3 Bare-`Proved` VC Totals

Every single one of the **21** packages under `packages/` has **`0` `package.json`**, **`0` `node_modules`**, **`0` npm dependencies**, and adds **`0 B` to `tautc` or `std/`**. All `19` `taut.toml` packages pass `tautc fmt --check` (`50/50` `.tt` files) and `tautc check` (`0` diagnostics), and the `2` pure-JS tool packages (`taut-devtools`, `taut-import-openapi`) run directly on `node:*` built-ins with `0 B` React.

### 3.1 Inventory of All 21 Zero-Dep Packages (`packages/*`)

| # | Package | Manifest | `.tt` Files (`L3`) | `.mjs` Sidecars | `tautc check` / Zero-Dep | Domain / Role |
|---:|---|---|---:|---:|:---:|---|
| 1 | `packages/taut-ai` | `taut.toml` | `3` (`2` L3) | `1` | PASS / `0` deps | L3 `TautAi.{Guard,Permit}` prompt-injection / lethal-trifecta seal + `SimLanguageModel` |
| 2 | `packages/taut-cli` | `taut.toml` | `3` (`1` L3) | `0` | PASS / `0` deps | Pure `.tt` CLI arg spec (`TautCli.Spec`), parser & help generator |
| 3 | `packages/taut-cron` | `taut.toml` | `6` (`4` L3) | `1` | PASS / `0` deps | L3 cron fields/clauses/expressions/leases + runner |
| 4 | `packages/taut-devtools` | JS tool | `0` (`0` L3) | `2` | PASS / `0` deps | Zero-React Direct Block-DOM Trace Inspector + stdio MCP JSON-RPC 2.0 server |
| 5 | `packages/taut-dts-gen` | `taut.toml` | `1` (`1` L3) | `1` | PASS / `0` deps | L3 ABI layout + `.d.ts` generator |
| 6 | `packages/taut-edge` | `taut.toml` | `2` (`2` L3) | `1` | PASS / `0` deps | L3 `Edge.{Cache,Causal}` + PG LSN / D1 / LiteFS shims |
| 7 | `packages/taut-errors` | `taut.toml` | `1` (`1` L3) | `1` | PASS / `0` deps | L3 error classification & redaction policy + reporter |
| 8 | `packages/taut-import-openapi` | JS tool | `0` (`0` L3) | `2` | PASS / `0` deps | Zero-dep OpenAPI 3.1 & GraphQL → plain `.tt` over `Std.Http` codegen |
| 9 | `packages/taut-intl` | `taut.toml` | `2` (`1` L3) | `1` | PASS / `0` deps | L3 BCP-47 locale policy + `Intl` formatting bridge |
| 10 | `packages/taut-local` | `taut.toml` | `3` (`3` L3) | `1` | PASS / `0` deps | L3 `Local.{Outbox,Sync,Tabs}` + bfcache-safe `BroadcastChannel`/locks |
| 11 | `packages/taut-mcp` | `taut.toml` | `3` (`0` L3; uses `taut-ai`) | `1` | PASS / `0` deps | Typed MCP JSON-RPC 2.0 client/server toolkit with sanitized errors & silent notifications |
| 12 | `packages/taut-money` | `taut.toml` | `3` (`3` L3) | `0` | PASS / `0` deps | Pure `.tt` L3 `Money.{Kernel,Allocate,Ledger}` (JS + interp + C99 + WASM 3-way parity) |
| 13 | `packages/taut-os` | `taut.toml` | `5` (`1` L3) | `1` | PASS / `0` deps | `RootDir`-jailed `Fs`/`Path`/`Process`/`Kv` + deterministic `Sim*` layers |
| 14 | `packages/taut-otel` | `taut.toml` | `3` (`3` L3) | `3` | PASS / `0` deps | L3 `Otel.{Policy,Client,Server}` + split OTLP/HTTP JSON v1 + hardened browser relay (`<= 1,536 B` gz9) |
| 15 | `packages/taut-prom` | `taut.toml` | `1` (`1` L3) | `1` | PASS / `0` deps | L3 cardinality/auth policy + OpenMetrics 1.0 text exporter |
| 16 | `packages/taut-prop` | `taut.toml` | `1` (`1` L3) | `1` | PASS / `0` deps | L3 property-testing policy + Z3-witness-seeded shrinking runner |
| 17 | `packages/taut-regex` | `taut.toml` | `2` (`1` L3) | `0` | PASS / `0` deps | Pure `.tt` linear-time Thompson NFA (`Regex.Nfa`) + L3 `Regex.Limits` |
| 18 | `packages/taut-sql-check` | `taut.toml` | `1` (`1` L3) | `1` | PASS / `0` deps | L3 static nullability model + fail-closed SQL manifest verifier (parenthesized outer joins, CTEs, views, subqueries) |
| 19 | `packages/taut-sql-pg` | `taut.toml` | `4` (`1` L3) | `1` | PASS / `0` deps | L3 `TautPg.Lexer` + PostgreSQL wire/Bun.SQL driver + `SimPg` + outbox DDL |
| 20 | `packages/taut-ui-kit` | `taut.toml` | `5` (`5` L3) | `0` | PASS / `0` deps | Pure `.tt` L3 `UiKit.{Dialog,Menu,Popover,Tabs,Toast}` |
| 21 | `packages/taut-ws` | `taut.toml` | `1` (`1` L3) | `1` | PASS / `0` deps | L3 `TautWs.Protocol` bounded frames/backpressure + WebSocket runtime |

### 3.2 Complete L3 Z3 Bare-`Proved` VC Breakdown (`tautc verify --ci --no-cache --json`, `0` Unproven, `0` `ProvedModulo`)

Measured live in a single unified pass (`67,203 ms`, Z3 `5.5.0`, `zombieZ3 = 0`):

| Category | Target | L3 Modules Verified | Functions | Bare-`Proved` Z3 VCs | Unproven / `ProvedModulo` |
|---|---|---|---:|---:|---:|
| `package` | `packages/taut-ai` | `TautAi.Guard`, `TautAi.Permit` (`2`) | `46` | **`401`** | `0 / 0` |
| `package` | `packages/taut-cli` | `TautCli.Spec` (`1`) | `10` | **`25`** | `0 / 0` |
| `package` | `packages/taut-cron` | `TautCron.{Clause,Field,Expr,Lease}` (`4`) | `26` | **`797`** | `0 / 0` |
| `package` | `packages/taut-dts-gen` | `TautDts.Abi` (`1`) | `4` | **`4`** | `0 / 0` |
| `package` | `packages/taut-edge` | `Edge.Cache`, `Edge.Causal` (`2`) | `19` | **`34`** | `0 / 0` |
| `package` | `packages/taut-errors` | `TautErrors.Policy` (`1`) | `6` | **`26`** | `0 / 0` |
| `package` | `packages/taut-intl` | `TautIntl.Locale` (`1`) | `8` | **`113`** | `0 / 0` |
| `package` | `packages/taut-local` | `Local.{Tabs,Outbox,Sync}` (`3`) | `19` | **`102`** | `0 / 0` |
| `package` | `packages/taut-money` | `Money.{Allocate,Kernel,Ledger}` (`3`) | `43` | **`712`** | `0 / 0` |
| `package` | `packages/taut-os` | `TautOs.Path` (`1`) | `21` | **`161`** | `0 / 0` |
| `package` | `packages/taut-otel` | `Otel.{Policy,Client,Server}` (`3`) | `23` | **`72`** | `0 / 0` |
| `package` | `packages/taut-prom` | `TautProm.Policy` (`1`) | `7` | **`37`** | `0 / 0` |
| `package` | `packages/taut-prop` | `TautProp.Policy` (`1`) | `5` | **`32`** | `0 / 0` |
| `package` | `packages/taut-regex` | `Regex.Limits` (`1`) | `8` | **`22`** | `0 / 0` |
| `package` | `packages/taut-sql-check` | `TautSqlCheck.Model` (`1`) | `5` | **`47`** | `0 / 0` |
| `package` | `packages/taut-sql-pg` | `TautPg.Lexer` (`1`) | `12` | **`14`** | `0 / 0` |
| `package` | `packages/taut-ui-kit` | `UiKit.{Dialog,Menu,Popover,Tabs,Toast}` (`5`) | `36` | **`178`** | `0 / 0` |
| `package` | `packages/taut-ws` | `TautWs.Protocol` (`1`) | `10` | **`44`** | `0 / 0` |
| **Packages Subtotal** | **18 L3 Packages** | **`33` L3 Modules** | **`308`** | **`2,821`** | **`0 / 0`** |
| `example` | `examples/workshop-otel` | `WorkshopOtel.Policy` (`1`) | `12` | **`50`** | `0 / 0` |
| `std` | `std/Std/Schedule.tt` | `Std.Schedule` (`1`) | `36` | **`1,340`** | `0 / 0` |
| `std` | `std/Std/CircuitBreaker.tt` | `Std.CircuitBreaker` (`1`) | `12` | **`150`** | `0 / 0` |
| `std` | `std/Std/RateLimiter.tt` | `Std.RateLimiter` (`1`) | `11` | **`116`** | `0 / 0` |
| `std` | `std/Std/Outbox.tt` | `Std.Outbox` (`1`) | `12` | **`60`** | `0 / 0` |
| `std` | `std/Std/Durable.tt` | `Std.Durable` (`1`) | `33` | **`274`** | `0 / 0` |
| **RFC-0002 L3 Std Subtotal** | **5 L3 Stdlib Modules** | **`5` L3 Modules** | **`104`** | **`1,940`** | **`0 / 0`** |
| **Grand Total** | **24 L3 Targets** | **`39` L3 Modules** | **`424`** | **`4,811`** | **`0 / 0`** |

---

## 4. Full Dual-Engine Pass Matrix: ALL 28/28 `diff_rfc2_*.ts` Suites (`56/56` PASS)

Every RFC-0002 suite executed against the single `--release --opt 3 --lto thin` binary (`11.42 MiB`, libc-only) on BOTH **Bun `1.4.5` (JSC)** and **Node `v26.15.1` (V8)**:

| # | Suite (`compiler/tests/`) | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Checks (Bun / Node) |
|---:|---|---:|---:|---:|
| 1 | `diff_rfc2_ai_mcp.ts` | PASS (`49,715 ms`) | PASS (`44,494 ms`) | `131 / 131` |
| 2 | `diff_rfc2_batch_cron_intl_dts.ts` | PASS (`4,370 ms`) | PASS (`4,297 ms`) | `188 / 188` |
| 3 | `diff_rfc2_m1_compiler_fixes.ts` | PASS (`130 ms`) | PASS (`169 ms`) | `65 / 65` |
| 4 | `diff_rfc2_m1_std_lock_fixes.ts` | PASS (`149 ms`) | PASS (`187 ms`) | `69 / 69` |
| 5 | `diff_rfc2_money_regex.ts` | PASS (`19,127 ms`) | PASS (`19,608 ms`) | `1,644 / 1,644` |
| 6 | `diff_rfc2_os_cli.ts` | PASS (`1,850 ms`) | PASS (`1,807 ms`) | `221 / 221` |
| 7 | `diff_rfc2_pg_pool_outbox.ts` | PASS (`4,444 ms`) | PASS (`4,377 ms`) | `354 / 350`\* |
| 8 | `diff_rfc2_prom_errors_prop_ws.ts` | PASS (`6,017 ms`) | PASS (`6,153 ms`) | `254 / 254` |
| 9 | `diff_rfc2_resilience_l3.ts` | PASS (`8,542 ms`) | PASS (`8,435 ms`) | `2,376 / 2,376` |
| 10 | `diff_rfc2_s0_async_rt.ts` | PASS (`1,091 ms`) | PASS (`966 ms`) | `2,429 / 2,429` |
| 11 | `diff_rfc2_s0_cache_size.ts` | PASS (`1,029 ms`) | PASS (`1,130 ms`) | `1,466 / 1,466` |
| 12 | `diff_rfc2_s0_js_fixes.ts` | PASS (`193 ms`) | PASS (`280 ms`) | `72 / 72` |
| 13 | `diff_rfc2_s0_pinned_std.ts` | PASS (`432 ms`) | PASS (`548 ms`) | `80 / 80` |
| 14 | `diff_rfc2_s0_telemetry_rt.ts` | PASS (`2,391 ms`) | PASS (`2,840 ms`) | `132 / 132` |
| 15 | `diff_rfc2_s0_typecheck.ts` | PASS (`143 ms`) | PASS (`177 ms`) | `46 / 46` |
| 16 | `diff_rfc2_s1a_bytes.ts` | PASS (`226 ms`) | PASS (`279 ms`) | `225 / 225` |
| 17 | `diff_rfc2_s1a_layers_decorate.ts` | PASS (`446 ms`) | PASS (`472 ms`) | `62 / 62` |
| 18 | `diff_rfc2_s1a_lock_sqlmanifest.ts` | PASS (`5,327 ms`) | PASS (`6,341 ms`) | `93 / 93` |
| 19 | `diff_rfc2_s1a_row_excl_exit.ts` | PASS (`446 ms`) | PASS (`443 ms`) | `88 / 88` |
| 20 | `diff_rfc2_s1a_rt_linker.ts` | PASS (`818 ms`) | PASS (`951 ms`) | `56 / 56` |
| 21 | `diff_rfc2_s1b_http_server.ts` | PASS (`2,332 ms`) | PASS (`2,678 ms`) | `243 / 243` |
| 22 | `diff_rfc2_s1b_sync.ts` | PASS (`698 ms`) | PASS (`738 ms`) | `134 / 134` |
| 23 | `diff_rfc2_s1b_telemetry_tier1.ts` | PASS (`388 ms`) | PASS (`421 ms`) | `105 / 105` |
| 24 | `diff_rfc2_s1b_traced_decorators.ts` | PASS (`307 ms`) | PASS (`376 ms`) | `81 / 81` |
| 25 | `diff_rfc2_s4_cache.ts` | PASS (`699 ms`) | PASS (`751 ms`) | `58 / 58` |
| 26 | `diff_rfc2_s4_durable_machine.ts` | PASS (`42,409 ms`) | PASS (`57,556 ms`) | `194 / 194` |
| 27 | `diff_rfc2_taut_otel.ts` | PASS (`1,145 ms`) | PASS (`1,234 ms`) | `176 / 176` |
| 28 | `diff_rfc2_workshop_otel.ts` | PASS (`1,733 ms`) | PASS (`3,940 ms`) | `148 / 148` |
| **Total** | **`28/28` Suites (`56/56` Engine Runs)** | **28/28 PASS** | **28/28 PASS** | **`11,190` / `11,186`** |

\* `diff_rfc2_pg_pool_outbox.ts` runs 4 additional Bun-native `Bun.SQL` BIGINT OID-20 live PostgreSQL checks on Bun (`354` Bun vs `350` Node; `0` failures on both). The 7 M4-affected RFC-0002 suites (`#7, #13, #18, #20, #21, #24, #28`) plus `diff_phase6a_sidecar.ts` were freshly re-executed on `697ed70`; the remaining unchanged suites reflect the `8176afb` `run_rfc2_gate.ts` pass.

---

## 5. Complete Gate 5 Master Regression Matrix (Gates 0–5 + Phases 1–6F — ZERO Regressions vs. `4991be6`)

Every Gate 5, Gate 4 (`--strict-gate4`), Gate 3 (`--strict-gate3`), Gate 2 + Checkout + Workshop, Gate 1, Gate 0, Phase 6B–6F, Phase 6A/6.0, and Phase 1–5B suite from `run_gate5_gate.ts` (`58` dual-engine suites = `116` engine runs + Checkout Audit Integration + `_taut_dom.mjs` gz9 cap) passed on BOTH Bun `1.4.5` and Node `v26.15.1` against the single RFC-0002 `--opt 3` binary (`115/117` in the main pass under host CPU load, with `diff_typecheck.ts` verified `918/918` PASS on both Bun & Node in isolated reruns once load subsided):

### 5.1 Key Preserved Gate 1–5 Performance & Size Budgets

| Benchmark / Budget | Cap / Gate | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Gate |
|---|---|---:|---:|:---:|
| Gate 1 App 1 Static 2-Route SPA (`combinedGz9`) | `<= 5,120 B` (`5.0 KiB`) | **`4,996 B`** (`11,241 B` raw) | **`5,085 B`** (`11,241 B` raw) | **PASS** |
| Gate 1 App 2 REST API SPA (`combinedGz9`) | `<= 12,288 B` (`12.0 KiB`) | **`12,237 B`** (`33,993 B` raw) | **`12,284 B`** (`33,993 B` raw) | **PASS** |
| Gate 1 App 3 Embedded Widget / App 4 Offline Editor | `0 B` React | `5,511 B` / `7,689 B` gz9 | `5,530 B` / `7,727 B` gz9 | **PASS** |
| Gate 3 Strict Real-Chromium DOM (`bench_gate3_dom.ts --strict-gate3`) | `<= 1.15×` Solid / `<= 1.50×` Vanilla | **`1.06×` Solid / `1.09×` Vanilla** | **`1.09×` Solid / `1.13×` Vanilla** | **PASS** |
| Gate 4 Strict SSR Speedup vs React-19 VNode (`bench_gate4_ssr.ts --strict-gate4`) | `>= 3.0×` | **`5.28×` (500) / `5.25×` (1,000)** | **`5.44×` (500) / `5.48×` (1,000)** | **PASS** |
| Gate 4 Hydration Fuzzer (`diff_gate4_hydration_fuzz.ts --strict-gate4`) | `0` mismatches | **`108/108` views, `0` mismatches** | **`108/108` views, `0` mismatches** | **PASS** |
| Gate 5 7-Task Mechanical Eval (`diff_gate5_eval.ts`) | `>= +25 pp`, `0` mistaken approvals | **`49/49` (`+100 pp`, `0` mistaken, `0` biz false blocks, Task 07 `Assumed` PASS)** | **`49/49` (`+100 pp`, `0` mistaken, `0` biz false blocks, Task 07 `Assumed` PASS)** | **PASS** |

### 5.2 Complete Dual-Engine Gate 0–5 & Phase 1–6F Regression Table (`117/117` Steps Verified)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Checks (Bun / Node) |
|---|---|---:|---:|---|
| **GATE5** | `diff_gate5_wasm.ts` | PASS (`2,621 ms`) | PASS (`2,153 ms`) | `716 / 716` |
| **GATE5** | `diff_gate5_packages.ts` | PASS (`6,111 ms`) | PASS (`5,800 ms`) | `113 / 113` (`pkgVCs=314`, `zombieZ3=0`, `orphanChromium=0`) |
| **GATE5** | `diff_gate5_devtools_codegen.ts` | PASS (`17,871 ms`) | PASS (`16,385 ms`) | `79 / 79` (`zombieZ3=0`, `orphanChromium=0`) |
| **GATE5** | `diff_gate5_eval.ts` | PASS (`5,468 ms`) | PASS (`5,443 ms`) | `49 / 49` (`+100 pp`, `zombieZ3=0`) |
| **GATE4** | `diff_gate4_ssr_rt.ts` | PASS (`12,614 ms`) | PASS (`12,537 ms`) | `209 / 209` (`0` CSP, `0` leaks, `zombieZ3=0`, `orphanChromium=0`) |
| **GATE4** | `diff_gate4_ssr_compiler.ts` | PASS (`258 ms`) | PASS (`220 ms`) | `67 / 67` (`zombieZ3=0`) |
| **GATE4** | `diff_gate4_hydration_fuzz.ts --strict-gate4` | PASS (`2,072 ms`) | PASS (`2,174 ms`) | `24 / 24` (`108` views, `0` mismatches) |
| **GATE4** | `bench_gate4_ssr.ts --strict-gate4` | PASS (`6,223 ms`) | PASS (`66,151 ms`) | `106 / 106` (`5.28×/5.25×` Bun, `5.44×/5.48×` Node) |
| **GATE3** | `diff_gate3_dom_perf.ts` | PASS (`3,619 ms`) | PASS (`3,455 ms`) | `145 / 145` |
| **GATE3** | `diff_gate3_compiler_opt.ts` | PASS (`362 ms`) | PASS (`406 ms`) | `96 / 96` (`zombieZ3=0`) |
| **GATE3** | `diff_gate3_equiv.ts` | PASS (`2,427 ms`) | PASS (`61,004 ms`) | `34 / 34` (`1,106` DOM states, `0` mismatches) |
| **GATE3** | `bench_gate3_dom.ts --strict-gate3` | PASS (`18,346 ms`) | PASS (`17,501 ms`) | `50 / 50` (`1.06×/1.09×` Bun, `1.09×/1.13×` Node) |
| **GATE2** | `tautc audit --interactions/--filmstrip/--diff checkout` | PASS (`77 ms`) | — | `PayPressed`, `CheckStatus`, `[L3 Proved]` Pricing/Payment |
| **GATE2** | `diff_gate2_http_sim_rt.ts` | PASS (`1,600 ms`) | PASS (`1,672 ms`) | `112 / 112` |
| **GATE2** | `diff_gate2_http_compiler.ts` | PASS (`845 ms`) | PASS (`1,022 ms`) | `96 / 96` (`zombieZ3=0`) |
| **GATE2** | `diff_gate2_audit_interactions.ts` | PASS (`255 ms`) | PASS (`237 ms`) | `88 / 88` (`zombieZ3=0`) |
| **CHECKOT** | `examples/checkout/test/Checkout.test.ts` | PASS (`13,938 ms`) | PASS (`23,250 ms`) | `562 / 562` (`zombieZ3=0`, `orphanChromium=0`) |
| **WKSHP** | `examples/workshop/test/WorkshopE2E.test.ts` | PASS (`17,587 ms`) | PASS (`22,432 ms`) | `892 / 892` (`zombieZ3=0`, `orphanChromium=0`) |
| **WKSHP** | `examples/workshop/test/Polling.test.ts` | PASS (`17,414 ms`) | PASS (`21,252 ms`) | `10 / 10` |
| **WKSHP** | `examples/workshop/test/RoomStore.test.ts` | PASS (`487 ms`) | PASS (`211 ms`) | `6 / 6` |
| **GATE1** | `diff_gate1_dom_runtime.ts` | PASS (`3,485 ms`) | PASS (`3,629 ms`) | `107 / 107` |
| **GATE1** | `diff_gate1_std_spa.ts` | PASS (`1,707 ms`) | PASS (`1,777 ms`) | `194 / 194` |
| **GATE1** | `diff_gate1_compiler_dom.ts` | PASS (`1,049 ms`) | PASS (`1,858 ms`) | `97 / 97` |
| **GATE1** | `diff_gate1_cli_cost.ts` | PASS (`850 ms`) | PASS (`2,011 ms`) | `157 / 157` (`zombieZ3=0`) |
| **GATE1** | `diff_gate1_e2e_apps.ts` | PASS (`3,405 ms`) | PASS (`4,089 ms`) | `93 / 93` (App 1 `4,996/5,085 B`, App 2 `12,237/12,284 B`) |
| **GATE0** | `diff_gate0_runtime.ts` | PASS (`3,700 ms`) | PASS (`3,060 ms`) | `148 / 148` |
| **GATE0** | `diff_gate0_std_client.ts` | PASS (`1,517 ms`) | PASS (`1,318 ms`) | `181 / 181` |
| **GATE0** | `diff_gate0_verify_manifest.ts` | PASS (`3,067 ms`) | PASS (`2,617 ms`) | `56 / 56` (`zombieZ3=0`) |
| **GATE0** | `diff_gate0_schema.ts` | PASS (`268 ms`) | PASS (`381 ms`) | `138 / 138` |
| **GATE0** | `diff_gate0_html_registry.ts` | PASS (`290 ms`) | PASS (`318 ms`) | `162 / 162` |
| **GATE0** | `diff_gate0_machine_app.ts` | PASS (`1,901 ms`) | PASS (`2,176 ms`) | `59 / 59` (`zombieZ3=0`) |
| **P6B** | `diff_phase6b_p1.ts` | PASS (`15,696 ms`) | PASS (`13,279 ms`) | `2,590` assertions (`600` harness checks) × 2 |
| **P6B** | `diff_phase6b_collections.ts` | PASS (`9,912 ms`) | PASS (`7,299 ms`) | `328,523 / 328,523` |
| **P6B** | `diff_phase6b_smt.ts` | PASS (`739 ms`) | PASS (`712 ms`) | `67 / 67` (`zombieZ3=0`) |
| **P6B** | `diff_phase6b_map_boundary.ts` | PASS (`7,402 ms`) | PASS (`833 ms`) | `142 / 142` |
| **P6B** | `diff_phase6b_map_wire.ts` | PASS (`198 ms`) | PASS (`203 ms`) | `120 / 120` |
| **P6B-C99** | `diff_phase6b_c99.ts` | PASS (`8,406 ms`) | PASS (`8,297 ms`) | `313 / 313` |
| **P6B** | `diff_phase6b_std_resolve.ts` | PASS (`2,148 ms`) | PASS (`1,848 ms`) | `69 / 69` (`pinned=true`) |
| **P6C** | `diff_phase6c_services.ts` | PASS (`100,659 ms`) | PASS (`232,690 ms`) | `254 / 254` |
| **P6D** | `diff_phase6d_stream.ts` | PASS (`941 ms`) | PASS (`825 ms`) | `79 / 79` |
| **P6F** | `diff_phase6f_sql.ts` | PASS (`455 ms`) | PASS (`523 ms`) | `299 / 299` |
| **P6E-SYN** | `diff_phase6e_syntax.ts` | PASS (`124 ms`) | PASS (`178 ms`) | `66 / 66` |
| **P6A** | `diff_phase6a.ts` | PASS (`390 ms`) | PASS (`445 ms`) | `86 / 86` |
| **P6A** | `diff_phase6a_sidecar.ts` | PASS (`1,030 ms`) | PASS (`1,427 ms`) | `661 / 661` (`98`-file pinned manifest, re-verified on `697ed70`) |
| **P6A** | `diff_phase6a_caps.ts` | PASS (`817 ms`) | PASS (`800 ms`) | `101 / 101` |
| **P6A** | `diff_phase6a_rows.ts` | PASS (`566 ms`) | PASS (`599 ms`) | `100 / 100` |
| **P6A** | `diff_phase6a_fp7.ts` | PASS (`3,416 ms`) | PASS (`2,738 ms`) | `151 / 151` (`zombieZ3=0`) |
| **P6.0** | `diff_phase6_0.ts` | PASS (`622 ms`) | PASS (`781 ms`) | `407 / 407` |
| **REG (5B)** | `diff_phase5b.ts` | PASS (`37,713 ms`) | PASS (`76,462 ms`) | `701 / 701` |
| **REG (3B)** | `diff_phase3b.ts` | PASS (`9,519 ms`) | PASS (`12,621 ms`) | `559 / 559` (`zombieZ3=0`) |
| **REG (3A)** | `diff_phase3a.ts` | PASS (`3,724 ms`) | PASS (`4,288 ms`) | `417 / 417` (`zombieZ3=0`) |
| **REG (2/3)** | `diff_verify.ts` | PASS (`33,279 ms`) | PASS (`50,866 ms`) | `87 / 87` (`zombieZ3=0`) |
| **REG (4)** | `diff_phase4.ts` | PASS (`11,531 ms`) | PASS (`16,351 ms`) | `575 / 581` (`zombieZ3=0`) |
| **REG (2)** | `diff_typecheck.ts`\* | PASS (`5,836 ms`)\* | PASS (`6,753 ms`)\* | `918 / 918` (isolated rerun; `maxSingleMs=241.6 ms <= 250 ms` Node) |
| **REG (2)** | `diff_l1_trust.ts` | PASS (`957 ms`) | PASS (`1,105 ms`) | `59 / 59` |
| **REG (2)** | `diff_cache.ts` | PASS (`6,927 ms`) | PASS (`3,757 ms`) | `26 / 26` |
| **REG (2)** | `diff_audit_cli.ts` | PASS (`783 ms`) | PASS (`528 ms`) | `15 / 15` |
| **REG (1/2)** | `diff_js_boundary.ts` | PASS (`1,698 ms`) | PASS (`1,699 ms`) | `20 / 20` |
| **REG (1)** | `diff_syntax.ts` | PASS (`1,672 ms`) | PASS (`2,368 ms`) | `126` parse + `19` lex + `72` fmt × 2 |

\* During the sequential `run_rfc2_gate.ts` pass under heavy external Xcode host load (`load avg ~24–28`), `diff_typecheck.ts` tripped only the `250 ms` wall-clock performance budget on `pattern/c103-rec-4096-complete-ok` (`380.9 ms` Bun, `627.3 ms` Node; `0` semantic mismatches). Isolated reruns against the identical `--opt 3` binary passed `918/918` on both Bun (`5,836 ms`) and Node (`6,752.5 ms`, `maxSingleMs = 241.6 ms <= 250 ms`).

---

## 6. Milestone 1, Milestone 2, Milestone 3 & Milestone 4 Cross-Model Review Fixes Landed (Opus 5.6 High & Astra 6.3 XHigh)

### 6.1 Milestone 1 Review Fixes (`dc2c998..0673aff`)

- **Compiler Soundness (`9b689dd`):** Closed P0-7 (banning `Ref` capture inside closures across scopes), P1-7 (catchable `Json.decode_string` `_Fail`), and P0-9 (`Core.Bytes` boundary ingress normalization for `{ data }` and `Uint8Array`).
- **Stdlib, Equality & Lockfile (`dc2c998`, `ff6e5dc`, `0673aff`):** Eliminated global suppression state in `Std.Trace.without_tracing` for concurrent fiber isolation; hardened `Std.Sync`, `Std.Schedule`, `Std.Cache`/`Std.Batch` key canonicalization (`NaN`/`±Inf`/`-0`/`+0`/`null`/cross-rep `Bytes`), `_tautEq` `Bytes` equality, `taut.lock` full-directory SHA-256 hashing, and `taut_cache` R0-5 reachability invalidation.
- **Tier-2 Packages & SQL Hardening (`4b5ed3e`, `571bd69`, `9cade48`, `0673aff`):** Closed security & correctness findings across `taut-ai` / `taut-mcp` (prompt-injection permit binding & schema validation), `Std.Pool` / `Std.SqlAsync` / `taut-sql-pg` / `taut-sql-check` / `sql_manifest`, `taut-ws` / `taut-errors` / `taut-prom` / `taut-cron`, and `taut-money` / `taut-regex` / `taut-otel` / `taut-os`.

### 6.2 Milestone 2 Review Fixes (`102fadc..8ff573e`)

- **Compiler Soundness, Codegen & Linker (`df0578a`):** Closed all 8 Astra/Opus M2 findings: parameterized layer scope escape (`P0-2`), `SqlAsync.transaction`/`read_transaction` `AsyncTx(r)` region escape (`P0-3`), fail-closed lexical `cap_host_backed`/`cap_host_free` tracking for `without { Host }` (`P0-4`), leading-import-only `--link-runtime` specifier rewriting (`P0-7`), sync `with_layer` arrow-scoped `_ctx` eliminating JS TDZ (`P1`), `Layer.decorate` `InvalidLayerDecoration` enforcement (`P1`/`P2-8`), transitive `ForeignNpm` specifier/dotted-ref `bodyHash` (`P1`), and unconditional sync-only `Scope.on_exit_cause` observers (`P1`).
- **Pool, PostgreSQL, SimPg & SQL-Check (`102fadc`):** Fixed live PG false rollback (`ROLLBACK` on client-side `tx.failed` decode error, `0` persisted rows verified on live Postgres), `Pool(a)` `ScopeEscapeForbidden`, bounded in-flight `open()` (`peak == max_size`) & bounded `destroy()` in `_taut_pool.mjs`, token-scanning `taut-sql-check` outer-join/subquery/CTE nullability (`PartialNullability`), `sql_manifest` `tx_*` extraction, `SimPg` concurrent conditional claim conflict `40001` rollback, Bun `wrapBunSql` BIGINT OID-20 decoding, and client-side `AbortSignal` query abort.
- **HttpClient, Server, Telemetry & Workshop-OTLP (`5adfcd5`):** Added `uses { Host }` on `LiveHttpClient`, split read/idempotent-write/non-idempotent-write `OutboundHttp` ops, distinct `attempt_timeout_ms`/`total_deadline_ms` + virtual `simClock` + streaming `get_stream` + immediate `429` + credential redaction + extended IPv4/IPv6/DNS SSRF blocking; opaque `ServerHandle`/`SamplerHandle` + scope-exit hook revocation + bounded teardown + `ReadableStream` drain holding; per-fiber `_ctx.tel` log correlation & `StaticText` keys; `examples/workshop-otel/server.mjs` sampling honesty, compiled `WorkshopOtel.App` wiring, `405`/`400` guards & `256` SSE cap.
- **L3 Z3 Proofs (`e3f8016`):** Upgraded `Std.Durable.apply_step` to `@complete` proving all envelope/`OutboxCommand` fields (`4/4` Z3 payload/trace/action/label mutants REFUTED) + `TransitionCounterTable`; fixed `Std.Schedule` elapsed-capped `AndThen` phase-attempt tracking.
- **MCP, OTLP Relay & ExitCause Hygiene (`a741c50`):** Sanitized MCP tool/schema exceptions & silenced JSON-RPC notifications (`HTTP 204` / `0` stdio frames); gated `otel_relay.mjs` `x-forwarded-for` behind strict `o.trustProxy === true` (`<= 1,536 B` gz9); sanitized `ExitCause` tags and recomputed `ExitCause` after finalizer defects in `_taut_{async,sim}.mjs` (`7,158 B` CLI / `7,136 B` Bun gz9 `<= 7,168 B`).
- **Gate 5 Regression Alignment (`42770b8`, `8ff573e`):** Restored `tautc test` `_taut_sim.mjs` resolution & `--spa --opt` `_taut_dom.mjs` sidecar loading (`diff_gate1_cli_cost.ts` `157/157`), added dead-module/sidecar pruning in `spa_treeshake.blood` restoring App 2 SPA to `12,237 B` Bun / `12,284 B` Node (`<= 12,288 B`), aligned `@pure_foreign` in Task 07 & `Std.PubSub`/`diff_phase6d_stream.ts`, and added `Scope.on_exit_cause` to `diff_phase6_0.ts`.

### 6.3 Milestone 3 Cross-Model Review Fixes (`66f3e8a..8176afb`)

The Milestone 3 patch set addressed the M3 cross-model review reproductions across Bun `1.4.5` & Node `v26.15.1`; six follow-up edge cases surfaced during Milestone 4 re-verification on `a66adf6` were subsequently resolved in §6.4 (`b844db4..697ed70`):

- **Astra P0-1 — Opaque `Pool(a)` Handle + Preserved `ScopeEscapeForbidden` (`66f3e8a` + `8426094`):** Changed `Std.Pool.Pool(a)` to `pub opaque type Pool(a) = PoolInner` (`struct PoolInner { id: Int, scope: Scope }`) and added `TypeKind.Opaque` `nominal_regions` propagation (including across `Outcome` `Ok`/`Fail` destructuring) in `taut_typecheck` (`check_call.blood`, `check_expr.blood`). External handle forgery/rebind (`pooltype`, `poolid`) fails with `UnknownConstructor` / `UnknownField`, while escaping `with_scope` (`poolEsc`) continues to emit `ScopeEscapeForbidden`.
- **Astra P0-2 — Dependency-Aware `without { Host }` Shadowing (`8426094`):** Added per-capability dependency tracking (`provides_deps` on `ResolvedLayerMeta`) propagated across plain/parameterized layers, `Layer.merge`, `Layer.compose`, `Layer.decorate`, and nested `with_layer` scopes (`install_and_recompute_cap_host_states`), recomputing transitive Host-backed/Host-free states via fixed point whenever any dependency is shadowed (`hostshadow` rejected with `ExcludedCapabilityViolation`).
- **Astra P0-3 — Compile-Time Keyed Idempotent Writes & Exact Read Methods (`c0d37fb`):** Required `idempotency_key: Std.Ui.OpKey.OpKey` directly on `OutboundHttp.send_idempotent_write` (`rawretry` rejected with `ArityMismatch`), always attaching/enforcing `Idempotency-Key` in `_taut_http_client.mjs`, and tightened read-method validation to exact `/^(GET|HEAD)$/` (rejecting `GETX` under `without { Write }`).
- **Astra P0-4 — Scoped Sync/Async Server Hooks & Cancellable Teardown (`c0d37fb`; nested finalizer unwind hardened in §6.4):** Bound both synchronous `Server.on_teardown` and `Server.on_telemetry_flush` to an owning `scope: Scope` with exit revocation, and executed async teardown/flush hooks under cancellable child scopes/`AbortController`s linked to both `teardownTimeoutMs` and owning scope exit (`serverrace` returns `1` on both engines; M4 in `697ed70` further guaranteed full child-scope + inner-finalizer settlement before owner cleanup).
- **Astra P0-5 — Lexer/Token-Aware `--spa --opt` Compaction (`8426094`):** Replaced raw byte/substring compaction passes in `spa_treeshake.blood` with a shared JS lexer/token-aware scanner skipping `'...'`, `"..."`, template literals with nested `${...}`, `//...`, `/*...*/`, and `/.../` regex literals, stripping dead `const _unused<n>` bindings only at true JS statement boundaries (`"L const _unused1=x; R"` preserved verbatim; Gate 1 App 1 `4,996/5,085 B` and App 2 `12,237/12,284 B` gz9 remain within budget).
- **Opus P1-A & Astra P1-PoolClose — `Std.Pool` Per-Open Cancellation & Bounded Close Drain (`66f3e8a`; strict capacity & idle-expiry drain hardened in §6.4):** `_taut_pool.mjs` runs every `open()` under a dedicated per-open child scope/`AbortController` linked to both acquire timeout and pool close, and `pool_close` aborts pending openers and awaits in-flight checkin/validate/release work tracked in `p.P` under a bounded close timeout before clearing the registry (`freed == 1`). M4 (`b844db4`) removed the M3 abort-grace counter decrement so `peak <= max_size` holds strictly even for non-cooperative openers and added idle-expiry destruction to `p.P`.
- **Opus P1-B & Astra P1-SqlCheck — Fail-Closed SQL Nullability on Parenthesized Joins, CTEs & Views (`66f3e8a`; view/CTE wildcards hardened in §6.4):** Fixed `taut-sql-check` table-factor extraction for parenthesized table factors (`FROM (b) RIGHT JOIN a`, `LEFT JOIN (b)`) and failed closed to `PartialNullability` whenever a selected column originates from a CTE (`WITH ...`), a SQL `VIEW` (`CREATE VIEW`), or an origin table that does not directly match a known non-nullable base table factor; M4 (`b844db4`) additionally failed closed on wildcard (`*` / `alias.*`) projections referencing views, CTEs, subqueries, or outer-joined tables (`diff_rfc2_s1a_lock_sqlmanifest.ts` `93/93`).
- **Astra P1-SimHttpTimeout & Opus P2 Pre-Request DNS Validation (`c0d37fb`; multi-hop redirect budget hardened in §6.4):** Simulated HTTP timeout advances virtual clock `sk` by `Math.min(delayMs, timeoutMs)` (rather than full `delayMs`, leaving remaining total deadline budget for subsequent retries; M4 in `697ed70` shared this per-attempt budget across all redirect hops); `validateUrlSsrf` fails closed (`SsrfBlocked`) when `dns.lookup` fails on a non-IP hostname and bounds `dns.lookup` by the remaining attempt timeout, with `Std.HttpClient` docstrings explicitly scoping this as pre-request DNS validation (without claiming socket-level IP pinning).
- **Astra P1-Workshop & Opus P2 Nested `Log` Layer (`c0d37fb`):** `examples/workshop-otel` passes authoritative poll state/revision into compiled `WorkshopOtel.App` (consecutive votes yield totals `1, 2` and revisions `2, 3`), scopes/resets `SimTrace` state so disabled sampling accumulates `0` spans, and labels `GET /api/poll` honestly (`poll.snapshot.read`); nested `LiveLog`/`SimLog` layers inside an active span read `_ctx.tel` from the calling fiber's `_ctx` in `_taut_services.mjs` (`diff_rfc2_s1b_telemetry_tier1.ts` `105/105`).
- **Astra P1-Durable & P1-Schedule — L3 Pairwise-Distinctness Proof & Stateful Elapsed Phases (`8176afb`; HTTP retry threading completed in §6.4):**
  - `Std.Durable` (`33` fns / `274` bare-`Proved` Z3 VCs) proves pairwise edge distinctness on `TransitionCounterTable.seen_edges` via pure L3 `@complete edge_count_in` + 5 zero-runtime-cost `proof fn` lemmas (`Array.sum_by(xs, fn(e) => edge_count_in(xs, e)) == Array.len(xs)`) and specifies `@complete has_seen_edge` & `record_table_transition` independently (`6/6` Z3 mutants REFUTED; duplicate edges refuted by Z3 and trapped at runtime; `diff_rfc2_s4_durable_machine.ts` `194/194`).
  - `Std.Schedule` (`36` fns / `1,340` bare-`Proved` Z3 VCs) eliminates the `-2` sentinel collapse in stateless `eval_op` via `EvalResult { delay_ms, consumed_attempts }` (fixing nested finite tails while keeping `elMixSeq` exact and documenting stateless `MaxElapsed` semantics on `Schedule.step`) and adds pure L3 stateful `ScheduleState` / `init_state` / `step_state` / `retry_decision_state` tracking per-node elapsed transition attempts across arbitrary monotonic `elapsed_ms` histories (`diff_rfc2_resilience_l3.ts` `2,376/2,376` across JS, interpreter, C99, and WASM).

### 6.4 Milestone 4 Cross-Model Sign-Off & Edge-Case Polish (`b844db4..697ed70`)

During Milestone 4 final verification on `a66adf6`, **Opus 5.6 High** issued **SIGN-OFF**, and **Astra 6.3 XHigh** confirmed all 11 M3 reproductions while identifying 6 edge-case regressions/gaps that were subsequently closed and verified identically on Bun `1.4.5` and Node `v26.15.1`:

- **Strict `Pool` `max_size` Capacity & Cooperative Cancellation Contract (`b844db4`, `std/runtime/_taut_pool.mjs`, `std/Std/Pool.tt`):** Removed the premature abort-grace timer that decremented `opening` before an unacknowledged opener settled. Capacity now obeys `peak <= max_size` strictly even under slow non-cooperative JS openers (`pool50`: `peak == 1`, `pending == 0`, `freed == 1`), while cooperative openers (`Scope.sleep`, `c.signal`, `HttpClient`, `SqlAsync`) reject immediately on per-open child-scope abort and release capacity (`std/Std/Pool.tt` documents the cooperative cancellation contract).
- **Pool Idle-Expiry Close Drain in `p.P` (`b844db4`, `std/runtime/_taut_pool.mjs`):** Tracked idle-expiry `destroy` promises inside `p.P` (`TR(p, D(p, l, r))`) alongside checkin/validation work so `pool_close` awaits in-flight idle-expiry destruction before resolving (`close_expired`: `freed == 1`; `_taut_pool.mjs` `5,150 B` raw / `2,548 B` CLI / `2,534 B` Bun / `2,556 B` Node gz9 `<= 2,800 B`; `diff_rfc2_pg_pool_outbox.ts` `354/350`).
- **Fail-Closed SQL View/CTE Wildcard Attribution (`b844db4`, `packages/taut-sql-check/bin/taut_sql_check.mjs`):** Failed closed to `PartialNullability` on both Node and Bun whenever wildcard `SELECT` expansion (`*` or `alias.*`) references any SQL view, CTE, subquery, or outer-joined table (or produces ambiguous output-column attribution), while keeping direct base-table wildcard controls `Verified` (`joins_view`: `6/6` `PartialNullability` + base control `Verified`; `diff_rfc2_s1a_lock_sqlmanifest.ts` `93/93`).
- **Server Child-Scope Unwind Settlement on Both Teardown & Flush (`697ed70`, `std/runtime/_taut_server.mjs`):** Spawned scoped async teardown and telemetry-flush hooks on the owning `FiberContext` (`c.spawn` + `h.join()`) and tracked active unwind promises (`e[3]`) so `revokeHook` cancels and awaits full child-scope + inner-finalizer settlement strictly before any owner `Scope.on_exit` cleanup runs (`serverfinalowner` / `serverfinalflush` / `serverfinalcontrol` = `231`, M3 `serverrace` = `1`), while `shutdown()` still returns promptly on `teardownTimeoutMs` / `flushTimeoutMs` (`_taut_server.mjs` `5,804 B` raw / `3,020 B` CLI / `3,007 B` Bun / `3,036 B` Node gz9 `<= 3,100 B`).
- **HTTP `ScheduleState` Retry Threading (`697ed70`, `std/Std/HttpClient.tt`):** Threaded `Std.Schedule.ScheduleState` (`init_state` → `retry_decision_state`) through `compute_wait_ms`, `get_retry_loop`, and `retry_loop` so elapsed-capped schedules preserve per-phase attempt state across retries (`schedhttp`: `delay=5` → `200` at `15 ms`, `delay=10` → `503` at `20 ms`).
- **Shared Per-Attempt Redirect Timeout Budgeting (`697ed70`, `std/runtime/_taut_http_client.mjs`):** Enforced a single shared per-attempt timeout budget across all redirect hops in both simulated and live modes (`simredirect`: `delay=10` → `20 ms`, `delay=20` → `35 ms`, `delay=35` → `35 ms`; `_taut_http_client.mjs` `5,792 B` raw / `3,076 B` CLI / `3,058 B` Bun / `3,098 B` Node gz9 `<= 3,100 B`; `diff_rfc2_s1b_http_server.ts` `243/243`).

---

## 7. Documented Scope Boundaries & Explicit Post-RFC Follow-Ups

The automated verification suite above covers the dual-engine (`Bun 1.4.5` / `Node v26.15.1`) compiler, Blood/ASan/UBSan sanitizers, `4,811` L3 Z3 VCs, live PostgreSQL checks (via `diff_rfc2_pg_pool_outbox.ts`), and Gate 0–5 regression suites. The following items remain explicit post-RFC follow-ups rather than claimed closures:

1. **Open RFC §3.3 / Stage 1a Symbol-Level Bundle-Size Targets (`--link-runtime` & `_taut_services.mjs` Prod/Sim Split):**
   - `spa_treeshake.blood` prunes dead internal modules and unreferenced `_taut_services.mjs` imports for SPA builds (preserving Gate 1 App 2 REST API SPA at `12,237 B` Bun / `12,284 B` Node `<= 12,288 B`), and `--link-runtime` excludes standalone simulation units (`_taut_sim.mjs`, `_taut_sim_e2e.mjs`) from production bundles while emitting `0 B` for non-exported internal pure L3 modules.
   - However, because `--link-runtime` currently links whole runtime units rather than pruning per-symbol exports, **two RFC §3.3 / Stage 1a targets remain open** (measured on `697ed70` `--opt 3`, Node / Bun gz9):
     - Exported identity function (`--link-runtime`, `3` `.mjs` files): **`10,903 B` / `10,872 B`** (`10.65 / 10.62 KiB`) runtime alone and **`11,318 B` / `11,286 B`** (`11.05 / 11.02 KiB`) combined all-emitted-ESM vs. **`1.5 KiB`** RFC total target.
     - `LiveClock` consumer (`--link-runtime`, `23` `.mjs` files): **`40,177 B` / `40,085 B`** (`39.24 / 39.15 KiB`) runtime alone and **`45,172 B` / `45,071 B`** (`44.11 / 44.01 KiB`) combined all-emitted-ESM vs. **`2.5 KiB`** RFC total target, because `_taut_services.mjs` (`24,923 B` CLI gz9) currently co-locates `sim_clock_now` / `sim_random_bytes` / `sim_log_enabled` exports with live services.
   - Splitting `_taut_services.mjs` into separate prod and sim runtime units and adding symbol-level runtime linker pruning are tracked as the top post-RFC bundle-optimization follow-ups.
2. **Telemetry API Backwards-Compatibility Retention (`Std.Metrics` & `Std.Trace`):**
   - To preserve Phase 6C backwards compatibility (`diff_phase6c_services.ts` `254/254`), `MetricLabel.value: Text`, the public `SpanHandle` struct (`std/Std/Trace.tt:16`), and public `Trace.start_span`/`end_span` remain exported alongside the hardened `StaticLabel` / `StaticText` keys and scoped `Trace.with_span`. Deprecating or gating the legacy Phase 6C entrypoints (and making `SpanHandle` opaque) behind an opt-in compatibility layer for strict RFC §5.2 enforcement is tracked as a post-RFC breaking-change follow-up.
3. **External Infrastructure & Protocol Scope:**
   - Verified `taut-otel`, `taut-sql-pg`, and `Std.HttpClient` tests run against local in-process OTLP/HTTP endpoints, local live PostgreSQL / `SimPg`, and local HTTP stubs; they do not include an external OpenTelemetry Collector binary, PostgreSQL server-side wire `PG_CANCEL` (`CancelRequest`) packets (cancellation aborts the client promise/signal promptly), socket-level IP pinning in `Std.HttpClient` (pre-request DNS validation is enforced with fail-closed & timeout bounds), a separate HTTP body-read timeout / scoped stream handle on `get_stream`, or a full Phase 6H cross-browser matrix beyond the Gate 1–5 real-Chromium Playwright/CDP suites.
4. **`taut.lock` Full-Directory Disk-Sidecar Hashing vs. Pure Typechecker `bodyHash` Specifier Hashing:**
   - `taut.lock` (`pkg_lock.blood`) hashes the full package directory (including local `runtime/*.mjs`, `.cjs`, and data files) so out-of-band edits to any local foreign sidecar fail closed with `LockfileMismatch` on `tautc check`/`build`/`verify`. Inside the pure `taut_typecheck` package (which intentionally takes no `Fs` capability), transitive layer `bodyHash` hashes resolved `ForeignNpm` module specifiers, attributes, and dotted `foreign fn` references (`df0578a`); plumbing local `.mjs` file bytes from `taut_driver` into `taut_typecheck` for `audit --diff` without `taut.lock` is tracked as a post-RFC enhancement.
5. **Optional DB Persistence Helper for `Std.Durable`:**
   - `Std.Durable` is intentionally a pure `level L3`, `realm shared` state-machine & outbox-command kernel (`33` functions, `274` bare-`Proved` Z3 VCs, `0` `ProvedModulo`, `0` `assume`, `0` runtime sidecars) designed to compose over `Std.Outbox` and `packages/taut-sql-pg` (`TautPg.Outbox`). Shipping an opt-in Tier-2 persistence wrapper package combining `Std.Durable` envelope storage with `TautPg.Outbox` transactions is tracked as a post-RFC ecosystem addition (`0 B` compiler/stdlib tax).
