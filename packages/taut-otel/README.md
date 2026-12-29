# `taut-otel`

Tier-2 optional ecosystem package delivering **zero-dependency OTLP/HTTP JSON v1** telemetry split cleanly across three realm-isolated entrypoints (`0` `@opentelemetry/*` npm dependencies, `0 B` added to `tautc` or `std/`).

## Installation (`taut.toml`)

```toml
[dependencies]
taut-otel = { path = "../packages/taut-otel", version = "0.1.0" }
```

## Taut Modules (All `level L3`, 100% Z3 `Proved`)

- **`Otel.Policy`** (`realm shared`) — Relay exact 2-path allowlist (`POST /v1/traces`, `POST /v1/logs`, `GET /api/otlp/status`), fail-closed `64 KiB` body / `content-encoding` / Origin / daily-budget gating, `<= 64` item & attribute caps, `<= 48 KiB` keepalive chunk rule, `> 1 KiB` gzip rule, single-flight status cache policy, non-replaying `partialSuccess` accounting, and client attribute guard.
- **`Otel.Client`** (`realm client`) — Browser-realm traces + logs policy (no browser metrics, no `beforeunload`, no `CompressionStream` inside `pagehide`, no `taut.lock_sha256` / `op_key`). Statically blocked from `realm server`.
- **`Otel.Server`** (`realm server`) — Server-realm traces + metrics + logs lifecycle policy (single server Resource `taut.lock_sha256` / `taut.build_id`, Node/Bun `.unref()` timer, Cloudflare Workers `ctx.waitUntil`, zero idle timers in Durable Objects, defect-swallowing `flushAsync(deadlineMs)`, disabled-by-default relay). Statically blocked from `realm client`.

## Split Zero-Dependency ESM Runtimes & Gzip-9 Budgets

| Entrypoint | Scope | Gzip-9 Budget |
|---|---|---:|
| `runtime/otel_client.mjs` | Browser traces + logs, foreground `fetch` + `visibilitychange` hidden chunked `keepalive` (`<= 48 KiB` UTF-8) | `<= 3,584 B` (3.5 KiB) |
| `runtime/otel_server.mjs` | Server traces + explicit-bucket histograms/counters/gauges + logs, draining ring buffers, single-flight batching, `Retry-After`, `partialSuccess`, optional `CompressionStream("gzip")` (`> 1 KiB`), Workers `ctx.waitUntil`, Node/Bun `.unref()` timer, DO no-idle-timer, defect-swallowing `flushAsync(deadlineMs)` | `<= 6,144 B` (6.0 KiB) |
| `runtime/otel_relay.mjs` | Hardened server-only browser relay (disabled by default): exact 2-path allowlist (`POST /v1/traces`, `POST /v1/logs`), `redirect: "error"`, `64 KiB` streaming body cap, `content-encoding` refused, decode & re-encode (`<= 64` items/attrs, server-side `service.name = "<app>-browser"` & `taut.telemetry.source = "browser_untrusted"`), strips `Cookie`/`Authorization`/`X-Forwarded-*`, injects server `Secret` header, never reflects collector errors/URLs, Origin check, per-client token bucket + daily byte budget, single-flight cached `GET /api/otlp/status` (`~30 s` TTL, `2 s` timeout, `Cache-Control: no-store`) | `<= 1,536 B` (1.5 KiB) |

## Verification

```sh
tautc fmt --check packages/taut-otel
tautc verify --ci --no-cache packages/taut-otel
bun run compiler/tests/diff_rfc2_taut_otel.ts --bin /path/to/tautc
node compiler/tests/diff_rfc2_taut_otel.ts --bin /path/to/tautc
```
