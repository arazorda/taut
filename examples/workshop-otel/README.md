# Workshop OTLP Reference Integration (`examples/workshop-otel/`)

RFC-0002 Stage 2 zero-dependency reference integration showing how a Taut Workshop service wires `Std.Server`, `Std.{Log,Trace,Metrics,Sql,Durable}`, `taut-otel`, and `taut-prom` together with **0 npm dependencies** and **0 modifications to Gate 5 `examples/workshop/`**.

## Architecture

- **[`taut.toml`](taut.toml)** — Depends on `../../packages/taut-otel` and `../../packages/taut-prom` via `[dependencies]`.
- **[`src/WorkshopOtel/Policy.tt`](src/WorkshopOtel/Policy.tt)** (`level L3`, `realm server`) — Pure Z3-verified policy core proving:
  - Exact Workshop OTLP relay allowlist (`/api/otlp/status`, `/api/otlp/v1/traces`, `/api/otlp/v1/logs`) via `Otel.Policy.classify_route`
  - Public SSE poll stream privacy rule (`should_emit_sse_traceparent == false`)
  - Fail-closed Prometheus `/metrics` authorization via `TautProm.Policy.authorize_scrape`
  - Compile-time-bounded finite poll machine transition counters via `Std.Durable.record_transition`
- **[`src/WorkshopOtel/App.tt`](src/WorkshopOtel/App.tt)** (`level L1`, `realm server`) — Clean business logic (`uses { Db, Log, Metrics }` with **zero `Trace` pollution**) decorated at the composition root via:
  - `Layer.decorate(Std.Sql.SimSql, Std.Sql.TracedDb)`
  - `Layer.decorate(Std.Log.SimLog, Std.Log.FilteredLog(Std.Log.LogLevel.Info))`
  - `Std.Metrics.counter_inc_static` + `Std.Durable.record_transition`
- **[`server.mjs`](server.mjs)** — Portable Node & Bun Fetch-standard HTTP/SSE server wiring:
  - `GET /healthz` & `GET /readyz` via `Std.Server` (`createServerLifecycle` + `wrapFetch`)
  - `GET /api/poll` & `POST /api/vote` with `RemoteParentPolicy.LinkOnly` ingress tracing, graceful drain order (`in_flight` -> LIFO layer teardown finalizer span -> outermost `taut-otel` `flushAsync` **LAST**, swallowing collector outages/timeouts cleanly)
  - `GET /api/poll/stream` public any-origin SSE stream explicitly omitting `traceparent`
  - `GET /api/otlp/status` (30 s single-flight cached probe), `POST /api/otlp/v1/traces`, `POST /api/otlp/v1/logs` via hardened `otel_relay.mjs`
  - `GET /metrics` via fail-closed `taut-prom` (`BearerAuth` or `SeparatePort`, never unauthenticated on public port)

## Running & Verifying

```sh
# Format & typecheck
tautc fmt --check examples/workshop-otel
tautc check examples/workshop-otel

# Dual-engine end-to-end verification (Bun & Node)
bun run compiler/tests/diff_rfc2_workshop_otel.ts --bin /path/to/tautc
node compiler/tests/diff_rfc2_workshop_otel.ts --bin /path/to/tautc
```
