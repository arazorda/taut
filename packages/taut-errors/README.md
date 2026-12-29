# `taut-errors`

Zero-dependency, strictly **`realm server`** Tier-2 optional ecosystem package for structured `Cause` / `ExitCause` defect reporting with **server-side Source Map v3 Base64-VLQ `.tt` stack resolution** (`0` npm dependencies, `0 B` added to `tautc` or `std/`).

## Installation (`taut.toml`)

```toml
[dependencies]
taut-errors = { path = "../packages/taut-errors", version = "0.1.0" }
```

## Taut Modules (`level L3`, `realm server`, 100% Z3 `Proved`)

- **`TautErrors.Policy`** (`realm server`) — Statically blocked from `realm client` so sourcemaps and server defect metadata never leak to browsers. Proves `ExitCauseKind` reporting dispositions, bounded drop-on-full queue discipline, sensitive HTTP header detection, VLQ zig-zag sign decoding, and that reporter failures never fail business requests.

## Zero-Dependency Runtime (`runtime/taut_errors.mjs`)

- **VLQ v3 Sourcemap Decoder:** Zero-dep Base64-VLQ decoder + binary-search `SourceMapRegistry` mapping V8 (Node) and JSC (Bun) JS stack frames back to `.tt` files, line/column numbers, symbol names, and server-side context lines.
- **Secret & Header Redaction:** Automatically redacts Taut `Secret` wrappers, registered secret values, Bearer/Basic URL credentials, and strips `Authorization`, `Cookie`, `Set-Cookie`, `X-API-Key`, and CSRF headers.
- **Bounded Async Reporter:** Drop-on-full O(1) ring buffer supporting both **Sentry Envelope** (`application/x-sentry-envelope`) and structured JSON webhooks (`taut.error.v1`), with single-flight `flushAsync(deadlineMs)` swallowing transport/timeout failures cleanly.
