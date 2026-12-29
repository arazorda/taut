# `taut-edge`

Optional ecosystem package for **edge caching headers** and **causal read-after-write vendor adapters** (`0 B` added to `tautc` or `std/`).

## Installation (`taut.toml`)

```toml
[dependencies]
taut-edge = { path = "../packages/taut-edge", version = "0.1.0" }
```

## Modules (All `level L3`, `realm shared`)

- **`Edge.Cache`** — Z3-proved `103 Early Hints` Link header builder, `Surrogate-Key` / `Cache-Tag` builder, and **strictly fail-closed `Speculation-Rules` policy builder** (RFC-0001 §5.2 #5: emits speculation rules ONLY when `!has_write && !has_non_idempotent && opt_in && !prerendering`).
- **`Edge.Causal`** + **`runtime/edge_adapter.mjs`** — Abstract `CommittedPos { source_id: Text, restart_epoch: Int, seq: Int }` and `ReadOutcome(a) = | Fresh(a) | Unavailable | TimedOut` (Z3-proved never to compare raw sequence tokens across mismatched `(source_id, restart_epoch)`), with Postgres LSN, Cloudflare D1 Sessions, and LiteFS TXID vendor adapter shims in `runtime/edge_adapter.mjs`.

## Verification

```sh
tautc fmt --check packages/taut-edge
tautc verify --ci packages/taut-edge
```
