# `taut-local`

Optional ecosystem package for **offline-first sync, multi-tab leader deduplication, and honest browser durability** (`0 B` added to `tautc` or `std/`).

## Installation (`taut.toml`)

```toml
[dependencies]
taut-local = { path = "../packages/taut-local", version = "0.1.0" }
```

## Modules (All `level L3`, `realm shared`)

- **`Local.Outbox`** — Z3-proved transactional outbox state machine with monotonic `ack_seq` watermark, bounded retry/backoff (`max_retries <= 10`), and conflict/eviction classification (`Applied | Conflict | Evicted`).
- **`Local.Sync`** — Pure merge/reconcile transitions surviving multi-tab lock loss and Safari 7-day ITP storage eviction (never claiming unconditional browser durability).
- **`Local.Tabs`** + **`runtime/local_sync.mjs`** — `BroadcastChannel` + `navigator.locks` leader-dedup statechart and browser adapter that **releases Web Locks cleanly on `pagehide`** (preserving bfcache) and degrades gracefully under multi-tab contention or missing `navigator.locks`.

## Verification

```sh
tautc fmt --check packages/taut-local
tautc verify --ci packages/taut-local
```
