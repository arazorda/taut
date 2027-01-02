# Official Packages & JS Tools (21)

All 19 Tier-2 Taut packages have `0` npm deps and `0 B` compiler/stdlib tax. Vendor offline into `.taut/vendor/<pkg>` (updates `taut.toml`, `taut.lock`, and transitive deps like `taut-mcp` -> `taut-ai`):
```sh
tautc add <pkg> [pkg2...]     # vendor Taut package(s) or JS tools
tautc tool path <tool>        # print path to standalone JS CLI tool
```

## 1. UI, Browser & Local-First (3)
- **`taut-ui-kit`** provides a native, stateless Popover view and state machines for Dialog, Menu, Tabs and Toast. It uses `<dialog closedby="any">`, `popover` and `commandfor` with no React dependency.
- **`taut-local`** (`Local.{Outbox,Sync,Tabs}`): Offline outbox, merge/reconcile surviving ITP eviction, bfcache-safe multi-tab dedup.
- **`taut-intl`** (`TautIntl.{Show,Browser,Locale,Intl}`): `Show.money`/`day`/`month`/`time`/`percent`/`plural`, for a `view` too; `Browser.time_zone()`; locale and zone validation; `LiveIntl`, ICU-free `SimIntl`.

## 2. Data, SQL & Money (3)
- **`taut-money`** (`Money.{Allocate,Kernel,Ledger}`): Penny-conserving splits (Hamilton largest-remainder), double-entry ledger, Wasm/C99/JS kernel.
- **`taut-sql-pg`** (`TautPg.{Driver,Lexer,Outbox,Validator}`): Async Postgres `AsyncDb` (`LivePg`/`SimPg`), read-only lexer, outbox. Cast a text that holds JSON: `?::jsonb`.
- **`taut-sql-check`** (`TautSqlCheck.Model` + CLI): External SQLite DDL & query verifier (`bun:sqlite`/`node:sqlite`), `Sql.when` enumeration.

## 3. Networking, Edge & Scheduling (3)
- **`taut-ws`** (`TautWs.Protocol`): Schema-validated WebSockets (`Scope(r)` long-lived vs Durable Object hibernatable).
- **`taut-edge`** (`Edge.{Cache,Causal}`): `103 Early Hints`, `Cache-Tag`, fail-closed `Speculation-Rules`, causal read-after-write (LSN/D1/LiteFS).
- **`taut-cron`** (`TautCron.{Clause,Expr,Field,Lease,Parse,Runner}`): 5-field Vixie cron, fencing-token leases, `--sim` runner.

## 4. Observability & Error Reporting (3)
- **`taut-otel`** (`Otel.{Policy,Client,Server}`): Zero-dep OTLP/HTTP JSON v1 across `shared`/`client`/`server` realms with relay caps.
- **`taut-prom`** (`TautProm.Policy`): Prometheus 0.0.4 & OpenMetrics 1.0 exposition (`Std.Metrics`, `PoolStats`, `CacheStats`).
- **`taut-errors`** (`TautErrors.Policy`, server): `ExitCause` reporting + server-side Source Map v3 VLQ `.tt` stack resolution.

## 5. AI Agents & MCP (2)
- **`taut-ai`** (`TautAi.{Guard,Model,Permit}`): Sandboxed AI guardrails, approval/budget machines, opaque permits, `SimLanguageModel`.
- **`taut-mcp`** (`TautMcp.{Client,Protocol,Schema}`, server, needs `taut-ai`): Typed schema-validated MCP JSON-RPC 2.0 servers & clients.

## 6. CLI, OS, Parsing & Testing (5)
- **`taut-cli`** (`TautCli.{Help,Parse,Spec}`): Typed CLI flags/subcommands, deterministic `--help`, typo suggestions.
- **`taut-os`** (`TautOs.{Fs,Kv,Path,PathText,Process}`): `RootDir`-jailed FS, KV, path validation, process runner + `--sim`.
- **`taut-regex`** (`Regex.{Limits,Nfa}`): Linear-time $O(n \cdot m)$ Thompson NFA regex (zero ReDoS, JS + C99).
- **`taut-prop`** (`TautProp.Policy`): Schema-driven property testing, shrinking, Z3 witness seeding.
- **`taut-dts-gen`** (`TautDts.Abi` + CLI): Zero-`any` TypeScript `.d.ts` generator from `.tt` sources.

## 7. Standalone JS Tools (2 — `tautc tool path <name>`)
- **`taut-devtools`** (`mcp_server.mjs`, `trace_inspector.mjs`): MCP JSON-RPC 2.0 server (`taut_discover`/`taut_docs`/`taut_query`/audit) + Trace Inspector.
- **`taut-import-openapi`** (`import_openapi.mjs`, `import_graphql.mjs`): OpenAPI 3.1 & GraphQL -> `.tt` `Std.Http` clients.
