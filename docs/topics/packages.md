# Official Packages & JS Tools (21)

All 19 Tier-2 Taut packages have `0` npm deps and `0 B` compiler/stdlib tax. Vendor offline into `.taut/vendor/<pkg>` (updates `taut.toml`, `taut.lock`, and transitive deps like `taut-mcp` -> `taut-ai`):
```sh
tautc add <pkg> [pkg2...]     # vendor Taut package(s) or JS tools
tautc tool path <tool>        # print path to standalone JS CLI tool
```

## 1. UI, Browser & Local-First (3)
- **`taut-ui-kit`** (`UiKit.{Dialog,Menu,Popover,Tabs,Toast}`, L3): 2026 Baseline `<dialog closedby="any">`, `popover`, `commandfor`, Z3-proved widget statecharts (`0 B` React).
- **`taut-local`** (`Local.{Outbox,Sync,Tabs}`, L3): Offline outbox, merge/reconcile surviving ITP eviction, bfcache-safe multi-tab dedup.
- **`taut-intl`** (`TautIntl.{Locale,Intl}`, L3/L1): BCP-47/IANA/ISO-4217 validation, `LiveIntl`, deterministic ICU-free `SimIntl`.

## 2. Data, SQL & Money (3)
- **`taut-money`** (`Money.{Allocate,Kernel,Ledger}`, L3): Penny-conserving splits (Hamilton largest-remainder), double-entry ledger, Wasm/C99/JS kernel.
- **`taut-sql-pg`** (`TautPg.{Driver,Lexer,Outbox,Validator}`, L3/L1): Async Postgres `AsyncDb` (`LivePg`/`SimPg`), read-only lexer, outbox.
- **`taut-sql-check`** (`TautSqlCheck.Model` + CLI): External SQLite DDL & query verifier (`bun:sqlite`/`node:sqlite`), `Sql.when` enumeration.

## 3. Networking, Edge & Scheduling (3)
- **`taut-ws`** (`TautWs.Protocol`, L3): Schema-validated WebSockets (`Scope(r)` long-lived vs Durable Object hibernatable).
- **`taut-edge`** (`Edge.{Cache,Causal}`, L3): `103 Early Hints`, `Cache-Tag`, fail-closed `Speculation-Rules`, causal read-after-write (LSN/D1/LiteFS).
- **`taut-cron`** (`TautCron.{Clause,Expr,Field,Lease,Parse,Runner}`, L3/L1): 5-field Vixie cron, fencing-token leases, `--sim` runner.

## 4. Observability & Error Reporting (3)
- **`taut-otel`** (`Otel.{Policy,Client,Server}`, L3): Zero-dep OTLP/HTTP JSON v1 across `shared`/`client`/`server` realms with relay caps.
- **`taut-prom`** (`TautProm.Policy`, L3): Prometheus 0.0.4 & OpenMetrics 1.0 exposition (`Std.Metrics`, `PoolStats`, `CacheStats`).
- **`taut-errors`** (`TautErrors.Policy`, L3 server): `ExitCause` reporting + server-side Source Map v3 VLQ `.tt` stack resolution.

## 5. AI Agents & MCP (2)
- **`taut-ai`** (`TautAi.{Guard,Model,Permit}`, L3/L1): Sandboxed AI guardrails, Z3-proved approval/budget machines, opaque permits, `SimLanguageModel`.
- **`taut-mcp`** (`TautMcp.{Client,Protocol,Schema}`, L1 server, needs `taut-ai`): Typed schema-validated MCP JSON-RPC 2.0 servers & clients.

## 6. CLI, OS, Parsing & Testing (5)
- **`taut-cli`** (`TautCli.{Help,Parse,Spec}`): Typed CLI flags/subcommands, deterministic `--help`, typo suggestions.
- **`taut-os`** (`TautOs.{Fs,Kv,Path,PathText,Process}`, L3/L1): `RootDir`-jailed FS, KV, path validation, process runner + `--sim`.
- **`taut-regex`** (`Regex.{Limits,Nfa}`): Linear-time $O(n \cdot m)$ Thompson NFA regex (zero ReDoS, JS + C99).
- **`taut-prop`** (`TautProp.Policy`, L3): Schema-driven property testing, shrinking, Z3 witness seeding.
- **`taut-dts-gen`** (`TautDts.Abi` + CLI): Zero-`any` TypeScript `.d.ts` generator from `.tt` sources.

## 7. Standalone JS Tools (2 — `tautc tool path <name>`)
- **`taut-devtools`** (`mcp_server.mjs`, `trace_inspector.mjs`): MCP JSON-RPC 2.0 server (`taut_discover`/`taut_docs`/`taut_query`/audit) + Trace Inspector.
- **`taut-import-openapi`** (`import_openapi.mjs`, `import_graphql.mjs`): OpenAPI 3.1 & GraphQL -> `.tt` `Std.Http` clients.
