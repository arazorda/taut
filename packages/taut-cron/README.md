# `taut-cron`

Zero-dependency Tier-2 Taut package providing:

1. **`TautCron.Expr` (`level L3`, `realm shared`)** — Pure, Z3-verified (100% bare `Proved`) 5-field Vixie cron expression parser (`minute hour dom month dow`), matcher, and deterministic UTC `next_tick_epoch_ms` calculator supporting wildcards (`*`), single values, ranges (`a-b`), steps (`*/s`, `a-b/s`, `a/s`), comma lists, Sunday alias `7 -> 0`, leap years (Feb 29), month rollovers, and Vixie DOM/DOW OR semantics.
2. **`TautCron.Lease` (`level L3`, `realm shared`)** — Pure, Z3-verified (100% bare `Proved`) leader-lease state machine (`CronLease`, `acquire_lease`, `renew_lease`, `release_lease`, `is_lease_holder`, `try_claim_tick`) with strictly monotonic fencing tokens and at-most-once tick claiming across failover.
3. **`TautCron.Runner` (`level L1`, `realm shared`)** — Capability-scoped `LeaseStore` (`InMemoryLeaseStore`) and `Scope(r)`-bound cron node runner working identically under live runtime and deterministic `SimClock` (`--sim`), guaranteeing 2 competing replicas execute each scheduled tick at most once.
