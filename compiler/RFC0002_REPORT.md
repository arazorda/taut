# Taut RFC-0002 (Production-Ready Runtime, Tier-1 Stdlib, Single Runtime Linker, Hardened Telemetry, Durable Workflows & 21 Zero-Dep Tier-2 Ecosystem Packages) — Master Unified Exit-Gate Report

> **Status:** PASS (**`191/191`** master gate steps, **`924.9 s`**, **`zombieZ3 = 0`**, **`orphanChromium = 0`**, Bun `1.4.5` (JSC) + Node `v26.15.1` (V8))
> **Base Tree Tested:** `42770b89413a0e716cbb11f2394c185127c13da6` + final manifest re-pin (`std/manifest.json` / `std_sidecar.blood`) & final 2 cross-branch test alignments (`driver_tests.blood:51`, `diff_rfc2_workshop_otel.ts:613`)
> **Compiler Toolchain:** Stock Blood `0.0.26 (#26b18274, store vintage #33f2e756)` (`~/.blood/bin/blood`, macOS arm64, strictly libc-only `/usr/lib/libSystem.B.dylib`)
> **Sidecar Pin (`std/manifest.json`):** **`98` files** (`13` `Core/*.tt`, `41` `Std/**/*.tt` = `54` `.tt` files; `44` `runtime/*.{mjs,d.ts}` files), **`25` `runtime_units`**, `manifest_sha256 = 3d9c896eeccbf6522f8514e8c8ae7c5d907cef4156118e5bc81492bb6a92fbf1`
> **Master Gate Command:** `bun run compiler/tests/run_rfc2_gate.ts [--json-out <path>]`

---

## 1. Release Binary Sizes vs. `4991be6` Baseline & Blood Workspace Sanitizers

### 1.1 Strictly Libc-Only Release Builds (`taut_driver.main`, `--lto thin`, macOS arm64)

| Build Flags | RFC-0002 Size (B) | RFC-0002 (MiB) | `4991be6` Gate 5 Baseline | Delta vs. `4991be6` | Active Cap | Headroom | `otool -L` Dynamic Link | Build Time | Gate |
|---|---:|---:|---:|---:|---:|---:|---|---:|:---:|
| `--release --opt 3 --lto thin` | **`11,920,880 B`** | **`11.37 MiB`** | `11,804,929 B` (`11.26 MiB`) | `+115,951 B` (`+0.11 MiB`) | `12.00 MiB` (`12,582,912 B`) | **`+662,032 B` (`+0.63 MiB`)** | `/usr/lib/libSystem.B.dylib` (libc-only) | `1,320 ms` | **PASS** |
| `--release --opt s --lto thin` | **`10,055,024 B`** | **`9.59 MiB`** | `9,922,577 B` (`9.46 MiB`) | `+132,447 B` (`+0.13 MiB`) | Measured (`<= 12.00 MiB`) | `+2,527,888 B` (`+2.41 MiB`) | `/usr/lib/libSystem.B.dylib` (libc-only) | `1,238 ms` | **PASS** |
| `--release --opt z --lto thin` | **`7,379,680 B`** | **`7.04 MiB`** | `7,280,273 B` (`6.94 MiB`) | `+99,407 B` (`+0.10 MiB`) | `8.00 MiB` (`8,388,608 B`) | **`+1,008,928 B` (`+0.96 MiB`)** | `/usr/lib/libSystem.B.dylib` (libc-only) | `1,181 ms` | **PASS** |

> Across the entire RFC-0002 program (`4991be6..HEAD`: Stage 0 soundness/cache-size recovery, Stage 1a row exclusion / propagating caps / `Core.Bytes` / `Layer.decorate` / `taut.lock` / `--emit-sql-manifest` / `--link-runtime`, Stage 1b/2 concurrency / HTTP / Server / telemetry / traced decorators, Stage 3–5 stdlib & 21 zero-dep Tier-2 packages, plus M1 + M2 cross-model review fixes), net compiler binary growth was only **`+0.11 MiB`** at `--opt 3` and **`+0.10 MiB`** at `--opt z` with **`0 B` compiler tax** from all 21 external packages and strictly libc-only linking (`0 B` `libsqlite3` / external `.dylib`).

### 1.2 Blood Workspace Checks, Sanitizers, Formatting & Hygiene

| Category | Check | Result | Time | Measured Detail |
|---|---|---:|---:|---|
| **BLOOD** | `blood check --all-errors` | **PASS** | `211 ms` | `ok: check` (`0` errors) |
| **BLOOD** | `blood test` | **PASS** | `8,572 ms` | **`280/280`** passed (`0` failed, `0` skipped, `0` refused; up from `266/266` at `4991be6`) |
| **BLOOD** | `blood test --asan` | **PASS** | `19,311 ms` | **`280/280`** passed (`0` failed, `0` ASan/leak errors) |
| **BLOOD** | `blood test --ubsan` | **PASS** | `10,205 ms` | **`280/280`** passed (`0` failed, `0` UB) |
| **SIDECAR** | `bun: std/build_manifest.ts --check` | **PASS** | `41 ms` | `OK`, `98` files, `25` `runtime_units`, `sha256: 3d9c896e...92fbf1` |
| **SIDECAR** | `node: std/build_manifest.ts --check` | **PASS** | `186 ms` | `OK`, `98` files, `25` `runtime_units`, `sha256: 3d9c896e...92fbf1` |
| **BUDGET** | `_taut_dom.mjs <= 4,096 B (4.0 KiB) gz9` | **PASS** | `0 ms` | `raw=7,930 B`, `cliGz9=4,068 B`, `bunGz9=4,057 B` (`+28 B` headroom) |
| **FMT** | `tautc fmt --check std/**/*.tt` | **PASS** | `391 ms` | **`54/54`** `.tt` files formatted cleanly (`13` `Core` + `41` `Std`) |
| **FMT** | `tautc fmt --check packages/**/*.tt` | **PASS** | `113 ms` | **`50/50`** `.tt` files formatted cleanly across all packages |
| **FMT** | `tautc fmt --check examples/workshop-otel` | **PASS** | `5 ms` | **`2/2`** `.tt` files formatted cleanly |
| **PKG-CHK** | `tautc check` across ALL `21` `packages/*` | **PASS** | `157 ms` | **`21/21`** verified (`19` `taut.toml` checked with `0` diagnostics, `2` zero-dep JS tool pkgs, `0` `package.json`/`node_modules`) |
| **PKG-CHK** | `tautc check examples/workshop-otel` | **PASS** | `19 ms` | `0` diagnostics |
| **HYGIENE** | `zombieZ3 == 0` / `orphanChromium == 0` | **PASS** | `0 ms` | `zombieZ3=0`, `orphanChromium=0` |

---

## 2. `std/manifest.json` Pinning, Runtime Inventory & `--link-runtime` Metrics

### 2.1 Pinned Sidecar Manifest (`std/manifest.json`)

- **Total Pinned Files:** **`98`** (`13` `Core/*.tt`, `41` `Std/**/*.tt`, `44` `runtime/*.{mjs,d.ts}`) — up from `70` files (`42` `.tt`, `28` runtime) at `4991be6`.
- **Validated Runtime Units (`runtime_units`):** **`25`** (acyclic dependency graph, `format_version: 1`, zero `prod -> sim` dependency edges).
- **Pinned Digest (`PINNED_STD_SHA256`):** `3d9c896eeccbf6522f8514e8c8ae7c5d907cef4156118e5bc81492bb6a92fbf1` (verified identically on Bun `1.4.5` and Node `v26.15.1`).

### 2.2 Single Runtime Linker (`--link-runtime` → `_taut_rt.<hash12>.mjs`) Measurements (`diff_rfc2_s1a_rt_linker.ts`)

| Metric | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Notes |
|---|---:|---:|---|
| Pure L3 module runtime emitted | **`0 B`** (`0` linked, `0` sidecars) | **`0 B`** (`0` linked, `0` sidecars) | `R0-6` unused `_runtime.mjs` pruning |
| Multi-sidecar fixture (`10` sidecars → `1` `_taut_rt.0781ff9dcd07.mjs`) raw | `212,875 B` indiv vs `217,103 B` linked | `212,875 B` indiv vs `217,103 B` linked | Isolated IIFE `_u$<id>` namespaces, prod sim excluded |
| Multi-sidecar fixture gzip-9 | `55,407 B` → **`54,337 B` (`-1.9%`)** | `55,619 B` → **`54,711 B` (`-1.6%`)** | Smaller over the wire in single file |
| Cold import median (`10` sidecars vs `1` linked) | `27.0 ms` vs `27.8 ms` | `32.9 ms` → **`30.8 ms`** (`-6.4%`) | Warm `.tmi` cache: `0` misses; toggle ON/OFF clean; P0-7 string literals preserved |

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
| `_taut_http_client.mjs` | `5,111` | **`2,782`** | **`2,762`** | `Std.HttpClient` (`<= 2,800 B` cap, SSRF + DNS + streaming) |
| `_taut_outbox.mjs` | `4,271` | `1,576` | `1,559` | `Std.Outbox` transactional relay |
| `_taut_pool.mjs` | `4,509` | **`2,228`** | **`2,214`** | `Std.Pool` bounded resource pool (`<= 2,252 B` cap) |
| `_taut_server.mjs` | `5,304` | **`2,780`** | **`2,766`** | `Std.Server` lifecycle & drain (`<= 2,800 B` cap) |
| `_taut_http.mjs` | `8,256` | `2,322` | `2,309` | Client/server Fetch HTTP |
| `_taut_http_server.mjs` | `51,989` | `12,991` | `12,992` | Full-stack HTTP/SSE server adapter |
| `_taut_hydrate.mjs` | `28,299` | `7,630` | `7,632` | Direct hydration & region-local resumability |
| `_taut_router.mjs` | `5,862` | `1,513` | `1,496` | Client SPA router |
| `_taut_rpc.mjs` | `10,801` | `3,869` | `3,865` | Typed RPC wire codec |
| `_taut_runtime.mjs` | `54,572` | `10,091` | `10,112` | Core runtime + `_tautEq` (`Uint8Array`/wrapper parity) |
| `_taut_services.mjs` | `109,210` | `24,645` | `24,669` | `Std.{Log,Trace,Metrics,Clock,Random,Crypto,Config}` |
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
| 18 | `packages/taut-sql-check` | `taut.toml` | `1` (`1` L3) | `1` | PASS / `0` deps | L3 static nullability model + token-scanning SQL manifest verifier (`LEFT JOIN`/CTE/subquery) |
| 19 | `packages/taut-sql-pg` | `taut.toml` | `4` (`1` L3) | `1` | PASS / `0` deps | L3 `TautPg.Lexer` + PostgreSQL wire/Bun.SQL driver + `SimPg` + outbox DDL |
| 20 | `packages/taut-ui-kit` | `taut.toml` | `5` (`5` L3) | `0` | PASS / `0` deps | Pure `.tt` L3 `UiKit.{Dialog,Menu,Popover,Tabs,Toast}` |
| 21 | `packages/taut-ws` | `taut.toml` | `1` (`1` L3) | `1` | PASS / `0` deps | L3 `TautWs.Protocol` bounded frames/backpressure + WebSocket runtime |

### 3.2 Complete L3 Z3 Bare-`Proved` VC Breakdown (`tautc verify --ci --no-cache --json`, `0` Unproven, `0` `ProvedModulo`)

Measured live in a single unified pass (`60,982 ms`, Z3 `5.5.0`, `zombieZ3 = 0`):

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
| `std` | `std/Std/Schedule.tt` | `Std.Schedule` (`1`) | `30` | **`725`** | `0 / 0` |
| `std` | `std/Std/CircuitBreaker.tt` | `Std.CircuitBreaker` (`1`) | `12` | **`150`** | `0 / 0` |
| `std` | `std/Std/RateLimiter.tt` | `Std.RateLimiter` (`1`) | `11` | **`116`** | `0 / 0` |
| `std` | `std/Std/Outbox.tt` | `Std.Outbox` (`1`) | `12` | **`60`** | `0 / 0` |
| `std` | `std/Std/Durable.tt` | `Std.Durable` (`1`) | `28` | **`183`** | `0 / 0` |
| **RFC-0002 L3 Std Subtotal** | **5 L3 Stdlib Modules** | **`5` L3 Modules** | **`93`** | **`1,234`** | **`0 / 0`** |
| **Grand Total** | **24 L3 Targets** | **`39` L3 Modules** | **`413`** | **`4,105`** | **`0 / 0`** |

---

## 4. Full Dual-Engine Pass Matrix: ALL 28/28 `diff_rfc2_*.ts` Suites (`56/56` PASS)

Every RFC-0002 suite executed against the single `--release --opt 3 --lto thin` binary (`11.37 MiB`, libc-only) on BOTH **Bun `1.4.5` (JSC)** and **Node `v26.15.1` (V8)**:

| # | Suite (`compiler/tests/`) | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Checks (Bun / Node) |
|---:|---|---:|---:|---:|
| 1 | `diff_rfc2_ai_mcp.ts` | PASS (`42,065 ms`) | PASS (`42,154 ms`) | `131 / 131` |
| 2 | `diff_rfc2_batch_cron_intl_dts.ts` | PASS (`3,993 ms`) | PASS (`4,240 ms`) | `188 / 188` |
| 3 | `diff_rfc2_m1_compiler_fixes.ts` | PASS (`124 ms`) | PASS (`156 ms`) | `65 / 65` |
| 4 | `diff_rfc2_m1_std_lock_fixes.ts` | PASS (`131 ms`) | PASS (`170 ms`) | `69 / 69` |
| 5 | `diff_rfc2_money_regex.ts` | PASS (`18,239 ms`) | PASS (`18,159 ms`) | `1,644 / 1,644` |
| 6 | `diff_rfc2_os_cli.ts` | PASS (`1,743 ms`) | PASS (`1,768 ms`) | `221 / 221` |
| 7 | `diff_rfc2_pg_pool_outbox.ts` | PASS (`3,368 ms`) | PASS (`3,397 ms`) | `340 / 336`\* |
| 8 | `diff_rfc2_prom_errors_prop_ws.ts` | PASS (`5,943 ms`) | PASS (`6,044 ms`) | `254 / 254` |
| 9 | `diff_rfc2_resilience_l3.ts` | PASS (`6,600 ms`) | PASS (`6,492 ms`) | `1,677 / 1,677` |
| 10 | `diff_rfc2_s0_async_rt.ts` | PASS (`1,063 ms`) | PASS (`913 ms`) | `2,429 / 2,429` |
| 11 | `diff_rfc2_s0_cache_size.ts` | PASS (`1,016 ms`) | PASS (`1,111 ms`) | `1,466 / 1,466` |
| 12 | `diff_rfc2_s0_js_fixes.ts` | PASS (`177 ms`) | PASS (`251 ms`) | `72 / 72` |
| 13 | `diff_rfc2_s0_pinned_std.ts` | PASS (`292 ms`) | PASS (`396 ms`) | `80 / 80` |
| 14 | `diff_rfc2_s0_telemetry_rt.ts` | PASS (`2,357 ms`) | PASS (`2,755 ms`) | `132 / 132` |
| 15 | `diff_rfc2_s0_typecheck.ts` | PASS (`144 ms`) | PASS (`161 ms`) | `46 / 46` |
| 16 | `diff_rfc2_s1a_bytes.ts` | PASS (`226 ms`) | PASS (`273 ms`) | `225 / 225` |
| 17 | `diff_rfc2_s1a_layers_decorate.ts` | PASS (`427 ms`) | PASS (`452 ms`) | `62 / 62` |
| 18 | `diff_rfc2_s1a_lock_sqlmanifest.ts` | PASS (`3,519 ms`) | PASS (`3,682 ms`) | `78 / 78` |
| 19 | `diff_rfc2_s1a_row_excl_exit.ts` | PASS (`381 ms`) | PASS (`515 ms`) | `83 / 83` |
| 20 | `diff_rfc2_s1a_rt_linker.ts` | PASS (`821 ms`) | PASS (`887 ms`) | `56 / 56` |
| 21 | `diff_rfc2_s1b_http_server.ts` | PASS (`1,020 ms`) | PASS (`952 ms`) | `216 / 216` |
| 22 | `diff_rfc2_s1b_sync.ts` | PASS (`715 ms`) | PASS (`754 ms`) | `134 / 134` |
| 23 | `diff_rfc2_s1b_telemetry_tier1.ts` | PASS (`330 ms`) | PASS (`395 ms`) | `97 / 97` |
| 24 | `diff_rfc2_s1b_traced_decorators.ts` | PASS (`191 ms`) | PASS (`247 ms`) | `81 / 81` |
| 25 | `diff_rfc2_s4_cache.ts` | PASS (`660 ms`) | PASS (`715 ms`) | `58 / 58` |
| 26 | `diff_rfc2_s4_durable_machine.ts` | PASS (`28,301 ms`) | PASS (`25,858 ms`) | `184 / 184` |
| 27 | `diff_rfc2_taut_otel.ts` | PASS (`1,140 ms`) | PASS (`1,231 ms`) | `176 / 176` |
| 28 | `diff_rfc2_workshop_otel.ts` | PASS (`1,199 ms`) | PASS (`1,331 ms`) | `144 / 144` |
| **Total** | **`28/28` Suites (`56/56` Engine Runs)** | **28/28 PASS** | **28/28 PASS** | **`10,408` / `10,404`** |

\* `diff_rfc2_pg_pool_outbox.ts` runs 4 additional Bun-native `Bun.SQL` BIGINT OID-20 live PostgreSQL checks on Bun (`340` Bun vs `336` Node; `0` failures on both).

---

## 5. Complete Gate 5 Master Regression Matrix (Gates 0–5 + Phases 1–6F — ZERO Regressions vs. `4991be6`)

Every single Gate 5, Gate 4 (`--strict-gate4`), Gate 3 (`--strict-gate3`), Gate 2 + Checkout + Workshop, Gate 1, Gate 0, Phase 6B–6F, Phase 6A/6.0, and Phase 1–5B suite from `run_gate5_gate.ts` (`58` dual-engine suites = `116/116` engine runs + Checkout Audit Integration + `_taut_dom.mjs` gz9 cap) **PASSED 100%** on BOTH Bun `1.4.5` and Node `v26.15.1` against the single RFC-0002 `--opt 3` binary:

### 5.1 Key Preserved Gate 1–5 Performance & Size Budgets

| Benchmark / Budget | Cap / Gate | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Gate |
|---|---|---:|---:|:---:|
| Gate 1 App 1 Static 2-Route SPA (`combinedGz9`) | `<= 5,120 B` (`5.0 KiB`) | **`4,996 B`** (`11,241 B` raw) | **`5,085 B`** (`11,241 B` raw) | **PASS** |
| Gate 1 App 2 REST API SPA (`combinedGz9`) | `<= 12,288 B` (`12.0 KiB`) | **`12,237 B`** (`33,993 B` raw) | **`12,284 B`** (`33,993 B` raw) | **PASS** |
| Gate 1 App 3 Embedded Widget / App 4 Offline Editor | `0 B` React | `5,511 B` / `7,691 B` gz9 | `5,530 B` / `7,728 B` gz9 | **PASS** |
| Gate 3 Strict Real-Chromium DOM (`bench_gate3_dom.ts --strict-gate3`) | `<= 1.15×` Solid / `<= 1.50×` Vanilla | **`1.05×` Solid / `0.99×` Vanilla** | **`1.00×` Solid / `1.04×` Vanilla** | **PASS** |
| Gate 4 Strict SSR Speedup vs React-19 VNode (`bench_gate4_ssr.ts --strict-gate4`) | `>= 3.0×` | **`4.97×` (500) / `5.68×` (1,000)** | **`5.15×` (500) / `5.20×` (1,000)** | **PASS** |
| Gate 4 Hydration Fuzzer (`diff_gate4_hydration_fuzz.ts --strict-gate4`) | `0` mismatches | **`108/108` views, `0` mismatches** | **`108/108` views, `0` mismatches** | **PASS** |
| Gate 5 7-Task Mechanical Eval (`diff_gate5_eval.ts`) | `>= +25 pp`, `0` mistaken approvals | **`49/49` (`+100 pp`, `0` mistaken, `0` biz false blocks, Task 07 `Assumed` PASS)** | **`49/49` (`+100 pp`, `0` mistaken, `0` biz false blocks, Task 07 `Assumed` PASS)** | **PASS** |

### 5.2 Complete Dual-Engine Gate 0–5 & Phase 1–6F Regression Table (`117/117` Steps PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Checks (Bun / Node) |
|---|---|---:|---:|---|
| **GATE5** | `diff_gate5_wasm.ts` | PASS (`2,460 ms`) | PASS (`2,894 ms`) | `716 / 716` |
| **GATE5** | `diff_gate5_packages.ts` | PASS (`6,121 ms`) | PASS (`6,146 ms`) | `113 / 113` (`pkgVCs=314`, `zombieZ3=0`, `orphanChromium=0`) |
| **GATE5** | `diff_gate5_devtools_codegen.ts` | PASS (`16,798 ms`) | PASS (`15,891 ms`) | `79 / 79` (`zombieZ3=0`, `orphanChromium=0`) |
| **GATE5** | `diff_gate5_eval.ts` | PASS (`5,153 ms`) | PASS (`6,533 ms`) | `49 / 49` (`+100 pp`, `zombieZ3=0`) |
| **GATE4** | `diff_gate4_ssr_rt.ts` | PASS (`13,170 ms`) | PASS (`12,668 ms`) | `209 / 209` (`0` CSP, `0` leaks, `zombieZ3=0`, `orphanChromium=0`) |
| **GATE4** | `diff_gate4_ssr_compiler.ts` | PASS (`217 ms`) | PASS (`205 ms`) | `67 / 67` (`zombieZ3=0`) |
| **GATE4** | `diff_gate4_hydration_fuzz.ts --strict-gate4` | PASS (`2,043 ms`) | PASS (`2,013 ms`) | `24 / 24` (`108` views, `0` mismatches) |
| **GATE4** | `bench_gate4_ssr.ts --strict-gate4` | PASS (`6,264 ms`) | PASS (`7,285 ms`) | `106 / 106` (`4.97×/5.68×` Bun, `5.15×/5.20×` Node) |
| **GATE3** | `diff_gate3_dom_perf.ts` | PASS (`3,271 ms`) | PASS (`61,815 ms`) | `145 / 145` |
| **GATE3** | `diff_gate3_compiler_opt.ts` | PASS (`379 ms`) | PASS (`385 ms`) | `96 / 96` (`zombieZ3=0`) |
| **GATE3** | `diff_gate3_equiv.ts` | PASS (`2,631 ms`) | PASS (`2,417 ms`) | `34 / 34` (`1,106` DOM states, `0` mismatches) |
| **GATE3** | `bench_gate3_dom.ts --strict-gate3` | PASS (`16,770 ms`) | PASS (`16,953 ms`) | `50 / 50` (`1.05×/0.99×` Bun, `1.00×/1.04×` Node) |
| **GATE2** | `tautc audit --interactions/--filmstrip/--diff checkout` | PASS (`26 ms`) | — | `PayPressed`, `CheckStatus`, `[L3 Proved]` Pricing/Payment |
| **GATE2** | `diff_gate2_http_sim_rt.ts` | PASS (`1,325 ms`) | PASS (`1,402 ms`) | `112 / 112` |
| **GATE2** | `diff_gate2_http_compiler.ts` | PASS (`571 ms`) | PASS (`597 ms`) | `96 / 96` (`zombieZ3=0`) |
| **GATE2** | `diff_gate2_audit_interactions.ts` | PASS (`131 ms`) | PASS (`172 ms`) | `88 / 88` (`zombieZ3=0`) |
| **CHECKOT** | `examples/checkout/test/Checkout.test.ts` | PASS (`12,668 ms`) | PASS (`13,058 ms`) | `562 / 562` (`zombieZ3=0`, `orphanChromium=0`) |
| **WKSHP** | `examples/workshop/test/WorkshopE2E.test.ts` | PASS (`15,743 ms`) | PASS (`15,262 ms`) | `892 / 892` (`zombieZ3=0`, `orphanChromium=0`) |
| **WKSHP** | `examples/workshop/test/Polling.test.ts` | PASS (`15,333 ms`) | PASS (`15,942 ms`) | `10 / 10` |
| **WKSHP** | `examples/workshop/test/RoomStore.test.ts` | PASS (`142 ms`) | PASS (`1,343 ms`) | `6 / 6` |
| **GATE1** | `diff_gate1_dom_runtime.ts` | PASS (`2,660 ms`) | PASS (`2,435 ms`) | `107 / 107` |
| **GATE1** | `diff_gate1_std_spa.ts` | PASS (`814 ms`) | PASS (`1,738 ms`) | `194 / 194` |
| **GATE1** | `diff_gate1_compiler_dom.ts` | PASS (`333 ms`) | PASS (`406 ms`) | `97 / 97` |
| **GATE1** | `diff_gate1_cli_cost.ts` | PASS (`411 ms`) | PASS (`457 ms`) | `157 / 157` (`zombieZ3=0`) |
| **GATE1** | `diff_gate1_e2e_apps.ts` | PASS (`2,013 ms`) | PASS (`2,007 ms`) | `89 / 89` (App 1 `4,996/5,085 B`, App 2 `12,237/12,284 B`) |
| **GATE0** | `diff_gate0_runtime.ts` | PASS (`2,085 ms`) | PASS (`2,099 ms`) | `148 / 148` |
| **GATE0** | `diff_gate0_std_client.ts` | PASS (`418 ms`) | PASS (`458 ms`) | `181 / 181` |
| **GATE0** | `diff_gate0_verify_manifest.ts` | PASS (`996 ms`) | PASS (`1,058 ms`) | `56 / 56` (`zombieZ3=0`) |
| **GATE0** | `diff_gate0_schema.ts` | PASS (`117 ms`) | PASS (`182 ms`) | `138 / 138` |
| **GATE0** | `diff_gate0_html_registry.ts` | PASS (`115 ms`) | PASS (`140 ms`) | `162 / 162` |
| **GATE0** | `diff_gate0_machine_app.ts` | PASS (`731 ms`) | PASS (`842 ms`) | `59 / 59` (`zombieZ3=0`) |
| **P6B** | `diff_phase6b_p1.ts` | PASS (`7,302 ms`) | PASS (`7,065 ms`) | `2,590` assertions × 2 |
| **P6B** | `diff_phase6b_collections.ts` | PASS (`6,895 ms`) | PASS (`6,607 ms`) | `328,523 / 328,523` |
| **P6B** | `diff_phase6b_smt.ts` | PASS (`606 ms`) | PASS (`673 ms`) | `67 / 67` (`zombieZ3=0`) |
| **P6B** | `diff_phase6b_map_boundary.ts` | PASS (`1,825 ms`) | PASS (`474 ms`) | `142 / 142` |
| **P6B** | `diff_phase6b_map_wire.ts` | PASS (`154 ms`) | PASS (`189 ms`) | `120 / 120` |
| **P6B-C99** | `diff_phase6b_c99.ts` | PASS (`7,883 ms`) | PASS (`7,650 ms`) | `313 / 313` |
| **P6B** | `diff_phase6b_std_resolve.ts` | PASS (`1,736 ms`) | PASS (`1,627 ms`) | `69 / 69` (`pinned=true`) |
| **P6C** | `diff_phase6c_services.ts` | PASS (`50,572 ms`) | PASS (`51,517 ms`) | `254 / 254` |
| **P6D** | `diff_phase6d_stream.ts` | PASS (`744 ms`) | PASS (`747 ms`) | `79 / 79` |
| **P6F** | `diff_phase6f_sql.ts` | PASS (`365 ms`) | PASS (`394 ms`) | `299 / 299` |
| **P6E-SYN** | `diff_phase6e_syntax.ts` | PASS (`83 ms`) | PASS (`123 ms`) | `66 / 66` |
| **P6A** | `diff_phase6a.ts` | PASS (`278 ms`) | PASS (`321 ms`) | `86 / 86` |
| **P6A** | `diff_phase6a_sidecar.ts` | PASS (`508 ms`) | PASS (`784 ms`) | `661 / 661` (`98`-file pinned manifest) |
| **P6A** | `diff_phase6a_caps.ts` | PASS (`599 ms`) | PASS (`694 ms`) | `101 / 101` |
| **P6A** | `diff_phase6a_rows.ts` | PASS (`459 ms`) | PASS (`492 ms`) | `100 / 100` |
| **P6A** | `diff_phase6a_fp7.ts` | PASS (`1,989 ms`) | PASS (`2,060 ms`) | `151 / 151` (`zombieZ3=0`) |
| **P6.0** | `diff_phase6_0.ts` | PASS (`389 ms`) | PASS (`413 ms`) | `407 / 407` |
| **REG (5B)** | `diff_phase5b.ts` | PASS (`21,368 ms`) | PASS (`20,041 ms`) | `701 / 701` |
| **REG (3B)** | `diff_phase3b.ts` | PASS (`2,060 ms`) | PASS (`2,124 ms`) | `559 / 559` (`zombieZ3=0`) |
| **REG (3A)** | `diff_phase3a.ts` | PASS (`1,076 ms`) | PASS (`1,230 ms`) | `417 / 417` (`zombieZ3=0`) |
| **REG (2/3)** | `diff_verify.ts` | PASS (`8,233 ms`) | PASS (`8,305 ms`) | `87 / 87` (`zombieZ3=0`) |
| **REG (4)** | `diff_phase4.ts` | PASS (`1,859 ms`) | PASS (`2,343 ms`) | `575 / 581` (`zombieZ3=0`) |
| **REG (2)** | `diff_typecheck.ts` | PASS (`1,929 ms`) | PASS (`1,951 ms`) | `918 / 918` |
| **REG (2)** | `diff_l1_trust.ts` | PASS (`113 ms`) | PASS (`163 ms`) | `59 / 59` |
| **REG (2)** | `diff_cache.ts` | PASS (`861 ms`) | PASS (`967 ms`) | `26 / 26` |
| **REG (2)** | `diff_audit_cli.ts` | PASS (`258 ms`) | PASS (`313 ms`) | `15 / 15` |
| **REG (1/2)** | `diff_js_boundary.ts` | PASS (`803 ms`) | PASS (`836 ms`) | `20 / 20` |
| **REG (1)** | `diff_syntax.ts` | PASS (`604 ms`) | PASS (`696 ms`) | `126` parse + `19` lex + `72` fmt × 2 |

---

## 6. Milestone 1 & Milestone 2 Cross-Model Review Fixes Landed (Opus 5.6 High & Astra 6.3 XHigh)

### 6.1 Milestone 1 Review Fixes (`dc2c998..0673aff`)

- **Compiler Soundness (`9b689dd`):** Closed P0-7 (banning `Ref` capture inside closures across scopes), P1-7 (catchable `Json.decode_string` `_Fail`), and P0-9 (`Core.Bytes` boundary ingress normalization for `{ data }` and `Uint8Array`).
- **Stdlib, Equality & Lockfile (`dc2c998`, `ff6e5dc`, `0673aff`):** Eliminated global suppression state in `Std.Trace.without_tracing` for concurrent fiber isolation; hardened `Std.Sync`, `Std.Schedule`, `Std.Cache`/`Std.Batch` key canonicalization (`NaN`/`±Inf`/`-0`/`+0`/`null`/cross-rep `Bytes`), `_tautEq` `Bytes` equality, `taut.lock` full-directory SHA-256 hashing, and `taut_cache` R0-5 reachability invalidation.
- **Tier-2 Packages & SQL Hardening (`4b5ed3e`, `571bd69`, `9cade48`, `0673aff`):** Closed security & correctness findings across `taut-ai` / `taut-mcp` (prompt-injection permit binding & schema validation), `Std.Pool` / `Std.SqlAsync` / `taut-sql-pg` / `taut-sql-check` / `sql_manifest`, `taut-ws` / `taut-errors` / `taut-prom` / `taut-cron`, and `taut-money` / `taut-regex` / `taut-otel` / `taut-os`.

### 6.2 Milestone 2 Review Fixes (`102fadc..42770b8` + Final Integration)

- **Compiler Soundness, Codegen & Linker (`df0578a`):** Closed all 8 Astra/Opus M2 findings: parameterized layer scope escape (`P0-2`), `SqlAsync.transaction`/`read_transaction` `AsyncTx(r)` region escape (`P0-3`), fail-closed lexical `cap_host_backed`/`cap_host_free` tracking for `without { Host }` (`P0-4`), leading-import-only `--link-runtime` specifier rewriting (`P0-7`), sync `with_layer` arrow-scoped `_ctx` eliminating JS TDZ (`P1`), `Layer.decorate` `InvalidLayerDecoration` enforcement (`P1`/`P2-8`), transitive `ForeignNpm` specifier/dotted-ref `bodyHash` (`P1`), and unconditional sync-only `Scope.on_exit_cause` observers (`P1`).
- **Pool, PostgreSQL, SimPg & SQL-Check (`102fadc`):** Fixed live PG false rollback (`ROLLBACK` on client-side `tx.failed` decode error, `0` persisted rows verified on live Postgres), `Pool(a)` `ScopeEscapeForbidden`, bounded in-flight `open()` (`peak == max_size`) & bounded `destroy()` in `_taut_pool.mjs` (`2,228 B` CLI gz9), token-scanning `taut-sql-check` outer-join/subquery/CTE nullability (`PartialNullability`), `sql_manifest` `tx_*` extraction, `SimPg` concurrent conditional claim conflict `40001` rollback, Bun `wrapBunSql` BIGINT OID-20 decoding, and prompt `AbortSignal` query cancellation.
- **HttpClient, Server, Telemetry & Workshop-OTLP (`5adfcd5`):** Added `uses { Host }` on `LiveHttpClient`, split read/idempotent-write/non-idempotent-write `OutboundHttp` ops with explicit `Option(OpKey)`, distinct `attempt_timeout_ms`/`total_deadline_ms` + virtual `simClock` + streaming `get_stream` + immediate `429` + credential redaction + extended IPv4/IPv6/DNS SSRF blocking (`_taut_http_client.mjs` `2,782 B` CLI gz9); opaque `ServerHandle`/`SamplerHandle` + scope-exit hook revocation + bounded teardown + `ReadableStream` drain holding (`_taut_server.mjs` `2,780 B` CLI gz9); per-fiber `_ctx.tel` log correlation & `StaticText` keys; `examples/workshop-otel/server.mjs` sampling honesty, compiled `WorkshopOtel.App` wiring, `405`/`400` guards & `256` SSE cap.
- **L3 Z3 Proofs (`e3f8016`):** Upgraded `Std.Durable.apply_step` to `@complete` proving all envelope/`OutboxCommand` fields (`4/4` Z3 payload/trace/action/label mutants REFUTED) + self-checked `TrackedEdges` `TransitionCounterTable`; fixed `Std.Schedule` elapsed-capped `AndThen` phase-attempt tracking (`-2` sentinel budget + `@complete next_phase_attempt`).
- **MCP, OTLP Relay & ExitCause Hygiene (`a741c50`):** Sanitized MCP tool/schema exceptions & silenced JSON-RPC notifications (`HTTP 204` / `0` stdio frames); gated `otel_relay.mjs` `x-forwarded-for` behind strict `o.trustProxy === true` (`<= 1,536 B` gz9); sanitized `ExitCause` tags and recomputed `ExitCause` after finalizer defects in `_taut_{async,sim}.mjs` (`7,158 B` CLI / `7,136 B` Bun gz9 `<= 7,168 B`).
- **Gate 5 Regression Alignment (`42770b8` + Final Commit):** Restored `tautc test` `_taut_sim.mjs` resolution & `--spa --opt` `_taut_dom.mjs` sidecar loading (`diff_gate1_cli_cost.ts` `157/157`), added dead-module/sidecar pruning in `spa_treeshake.blood` restoring App 2 SPA from `31,287 B` back to `12,237 B` Bun / `12,284 B` Node (`<= 12,288 B`), aligned `@pure_foreign` in Task 07 & `Std.PubSub`/`diff_phase6d_stream.ts`, added `Scope.on_exit_cause` to `diff_phase6_0.ts`, updated `driver_tests.blood:51` for compacted `_taut_sim.mjs` export, and updated `diff_rfc2_workshop_otel.ts:613` `relayBurst: 6` for P2-5 XFF rate-limit semantics.

---

## 7. Documented Baselines & Post-RFC Follow-Ups

The following items are documented transparently as deliberate RFC-0002 baselines / post-RFC follow-ups rather than silent omissions:

1. **Symbol-Level Pruning of `_taut_services.mjs` Sim Exports (`LiveClock` / Telemetry Bundle Size):**
   - `spa_treeshake.blood` prunes dead modules and unreferenced `_taut_services.mjs` imports completely (restoring App 2 REST API SPA to `12,237 B` Bun / `12,284 B` Node `<= 12,288 B`), and `--link-runtime` excludes simulation runtime units from production bundles. Fine-grained symbol-level tree-shaking of unused `Sim*` exports *inside* `_taut_services.mjs` (`24,645 B` CLI gz9) when a browser app imports only a single live helper such as `LiveClock` is tracked as a post-RFC bundle-optimization follow-up.
2. **`taut.lock` Full-Directory Disk-Sidecar Hashing vs. Pure Typechecker `bodyHash` Specifier Hashing:**
   - `taut.lock` (`pkg_lock.blood`) hashes the full package directory (including local `runtime/*.mjs`, `.cjs`, and data files) so out-of-band edits to any local foreign sidecar fail closed with `LockfileMismatch` on `tautc check`/`build`/`verify`. Inside the pure `taut_typecheck` package (which intentionally takes no `Fs` capability), transitive layer `bodyHash` hashes resolved `ForeignNpm` module specifiers, attributes, and dotted `foreign fn` references (`df0578a`); plumbing local `.mjs` file bytes from `taut_driver` into `taut_typecheck` for `audit --diff` without `taut.lock` is tracked as a post-RFC enhancement.
3. **Optional DB Persistence Helper for `Std.Durable`:**
   - `Std.Durable` is intentionally a pure `level L3`, `realm shared` state-machine & outbox-command kernel (`28` functions, `183` bare-`Proved` Z3 VCs, `0` `ProvedModulo`, `0` `assume`, `0` runtime sidecars) designed to compose over `Std.Outbox` and `packages/taut-sql-pg` (`TautPg.Outbox`). Shipping an opt-in Tier-2 persistence wrapper package combining `Std.Durable` envelope storage with `TautPg.Outbox` transactions is tracked as a post-RFC ecosystem addition (`0 B` compiler/stdlib tax).
