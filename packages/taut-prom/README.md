# `taut-prom`

Zero-dependency Tier-2 optional ecosystem package rendering valid **Prometheus 0.0.4** and **OpenMetrics 1.0** text exposition from `Std.Metrics` snapshots and pull-based `PoolStats` / `CacheStats` scrapers (`0` npm dependencies, `0 B` added to `tautc` or `std/`).

## Installation (`taut.toml`)

```toml
[dependencies]
taut-prom = { path = "../packages/taut-prom", version = "0.1.0" }
```

## Taut Modules (`level L3`, 100% Z3 `Proved`)

- **`TautProm.Policy`** (`realm shared`) — Fail-closed `/metrics` scrape authorization (disabled by default; requires bearer auth, dedicated internal scrape port, or explicit `PublicOptIn`), exposition format negotiation, upper-inclusive histogram bucket selection, cumulative bucket monotonicity, and `PoolMetricsSnapshot` / `CacheMetricsSnapshot` bounds.

## Zero-Dependency Runtime (`runtime/taut_prom.mjs`)

- Consumes `Std.Metrics` snapshots (`getLiveMetrics()` / `getSimMetrics()`), structured series, and pull-based `PoolStats` / `CacheStats` scrapers.
- Escapes label values (`\`, `"`, `\n`), redacts `Secret` wrappers, sanitizes metric/label names, appends `_total` for counters, computes cumulative upper-inclusive `_bucket{le="..."}` + `_bucket{le="+Inf"}` + `_sum` + `_count`, and terminates OpenMetrics 1.0 with `# EOF`.
- **Secure by default:** `createPromHandler` fails closed (`403`) unless the operator configures `bearerToken` (constant-time check), `separatePortOnly` + `scrapePort`, or explicit `allowPublicUnauthenticated: true`.
