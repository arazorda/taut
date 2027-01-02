# `taut-sql-pg` — Async PostgreSQL Driver & Transactional Outbox Helpers

Zero-dependency (`0` npm deps) Tier-2 package implementing `Std.SqlAsync.AsyncDb`
for PostgreSQL, plus transactional Outbox helpers over both `Std.Sql` (SQLite)
and `Std.SqlAsync` (PostgreSQL).

## Modules
- **`TautPg.Lexer`** (`realm shared`) — Postgres keyword/function denylists, dollar-quote tag character classes, and read-statement lead validation.
- **`TautPg.Validator`** (`realm shared`) — Pure `.tt` Postgres read-only SQL lexer (`$$...$$`, `$tag$...$tag$`, nested `/* /* */ */`, `E'...'`) and canonical `?` -> `$1, $2, ...` placeholder rewriter.
- **`TautPg.Driver`** (`realm server`) — `LivePg` (`uses { Host }`, pluggable `pg` / `bun:sql` adapter) and deterministic in-process `SimPg` (`uses {}`) with pool lifecycle quarantine, `SET TRANSACTION READ ONLY`, pinned-connection transactions, 3-way `CommitOutcome` (`Committed | RolledBack | CommitUnknown`), and bounded `SqlAsync.stream`. A single read waits for `BEGIN TRANSACTION READ ONLY` and then sends the query and `COMMIT` together, so it waits for the database twice (Bun, and `pg` 8.23 or newer on Node).
- **`TautPg.Outbox`** (`realm server`) — Transactional Outbox helpers over SQLite (`Std.Sql`) and PostgreSQL (`Std.SqlAsync`) backed by `Std.Outbox`.

## Upgrading outbox workers

Drain old workers and apply migration 1004 before deploying the new workers. It adds a `fencing_token` column to both databases. Old workers can still update rows without checking the token, so mixed deployments are unsafe. Review existing rows with `max_retries` outside 1 through 20. New enqueues reject those limits.

Keep the token from the row returned by `sqlite_claim_batch` or `pg_claim_batch`. Pass that same value as `fencing_token` to the corresponding `ack` or `fail_or_dlq` function. Every reclaim advances the token, even for the same worker ID. Never read a replacement token to complete older work. Consumers still need an idempotency key because a worker can finish an external delivery and crash before acknowledging it.

## Delivery verification

[The run rules](src/TautPg/Delivery.tt) use the real claim, acknowledgement and failure decisions. [The profile](taut.toml) explores one row, two workers, one lease expiry, one transient failure, and delayed success or failure from an expired claim. It checks settlement by the current claim and eventual delivery under weak fairness for claiming and acknowledging. A second profile covers permanent failure. Either worker may claim each attempt. One of the first two leases can expire, and the final worker reports failure. The row must reach the dead-letter queue on claim three. Both profiles assume atomic database updates and advance the clock directly to the next retry time.

[The integration tests](../../compiler/tests/diff_rfc2_pg_pool_outbox.ts) exercise SQLite, SimPg and a temporary PostgreSQL server. Set `TAUT_REQUIRE_POSTGRES=1` to fail the suite if the live server is unavailable. [The decoder tests](../../compiler/tests/rules/boundaries.ts) check integer boundaries on Node and Bun.
