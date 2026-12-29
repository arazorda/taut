# `taut-sql-pg` — Async PostgreSQL Driver & Transactional Outbox Helpers

Zero-dependency (`0` npm deps) Tier-2 package implementing `Std.SqlAsync.AsyncDb`
for PostgreSQL, plus transactional Outbox helpers over both `Std.Sql` (SQLite)
and `Std.SqlAsync` (PostgreSQL).

## Modules
- **`TautPg.Lexer`** (`level L3`, `realm shared`, 100% bare Z3 `Proved`) — Postgres keyword/function denylists, dollar-quote tag character classes, and read-statement lead validation.
- **`TautPg.Validator`** (`level L1`, `realm shared`) — Pure `.tt` Postgres read-only SQL lexer (`$$...$$`, `$tag$...$tag$`, nested `/* /* */ */`, `E'...'`) and canonical `?` -> `$1, $2, ...` placeholder rewriter.
- **`TautPg.Driver`** (`level L1`, `realm server`) — `LivePg` (`uses { Host }`, pluggable `pg` / `bun:sql` adapter) and deterministic in-process `SimPg` (`uses {}`) with pool lifecycle quarantine, `SET TRANSACTION READ ONLY`, pinned-connection transactions, 3-way `CommitOutcome` (`Committed | RolledBack | CommitUnknown`), and bounded `SqlAsync.stream`.
- **`TautPg.Outbox`** (`level L1`, `realm server`) — Transactional Outbox helpers over SQLite (`Std.Sql`) and PostgreSQL (`Std.SqlAsync`) backed by Z3-proved `Std.Outbox`.
