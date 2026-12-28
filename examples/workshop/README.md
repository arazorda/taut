# Taut Workshop Living Integration Harness (`examples/workshop/`)

> **PRIVATE / LOCAL EVALUATION ONLY (Phase 6 Decision 5)**
>
> This directory is a clean-room Taut domain model and black-box behavioral evaluation harness inspired by the feature set of `Effect-TS/effect-days-2026-workshop` (pinned at commit `cb92574cd03a7605c05388e777ee29f29ee77714`). Because the upstream repository has **no license file**, **zero upstream source files are copied here**, and this directory MUST remain **private/local evaluation only** unless explicit upstream permission is granted.

---

## Status: Milestone 1 + Milestone 2 Complete (Phase 6B / 6C / 6D / 6F)

Both Milestone 1 (pure `level L3` domain + `<Type>.schema` wire codecs + native C99 ASan/UBSan tally module) and Milestone 2 (real SQLite `:memory:` persistence, presenter tokens & HS256 JWT auth, and `after_commit` live keyed feed) build directly against the pinned `std/` sidecar (`HEAD` `bc6a1ab+`) with **zero local `src/Std/` copies** and **zero `--allow-unpinned-std` flags**.

### Measured Verification & Dual-Runtime Summary

| Check | Result | Measured Counts |
|---|---|---|
| `tautc fmt --check examples/workshop` | PASS | All 6 `.tt` files (`src/Workshop/*.tt` + `c99/src/Workshop/Tally.tt`) |
| `tautc check examples/workshop` & `examples/workshop/c99` | PASS | 0 diagnostics, pinned `std/` sidecar resolution |
| `tautc verify --ci` — `Workshop.Polling` (`L3`) | PASS (100%) | **24 functions, 360 Z3 VCs** (`17` bare `Proved`, `7` `ProvedModulo` with `CollectionLemma`: `tcb:map-ops`, `tcb:set-ops`, `tcb:text-shrink-len`; **0 `Unknown`, 0 `Underdetermined`, 0 `Refuted`, 0 `Vacuous`**) |
| `tautc verify --ci` — `Workshop.Room` (`L3`) | PASS (100%) | **9 functions, 236 Z3 VCs** (`6` bare `Proved`, `3` `ProvedModulo` with `CollectionLemma`; **0 `Unknown`, 0 `Underdetermined`, 0 `Refuted`, 0 `Vacuous`**) |
| Native C99 `Workshop.Tally` (`build --c` + `build --native`) | PASS | `cc -std=c99 -O2 -Wall -Wextra -Werror` & `-fsanitize=address,undefined -DTAUT_RC_STATS` — **0 leaks (`allocs == frees`), 0 UB** |
| `examples/workshop/test/Polling.test.ts` | PASS (Bun & Node) | **10/10 passed** on Bun (JSC) and **10/10 passed** on Node (V8) |
| `examples/workshop/test/RoomStore.test.ts` | PASS (Bun & Node) | **6/6 passed** on Bun (`bun:sqlite`) and **6/6 passed** on Node (`node:sqlite`) |

### Contents

- [`INVENTORY.md`](INVENTORY.md) — Exact recounted specification inventory of upstream HTTP endpoints, SSE streams, `WorkshopRoom` / `PresenterTokens` use cases, SQLite constraints, and domain invariants mapped to Taut verification milestones.
- [`taut.toml`](taut.toml) — Main Taut package manifest (`workshop`).
- **Milestone 1 — Pure Domain Core, Wire Codecs & C99 Tally:**
  - [`src/Workshop/Polling.tt`](src/Workshop/Polling.tt) — Pure `level L3`, `realm shared` polling core using pinned `Core.Text` (`trim`, `is_empty`, `utf16_len`), `Core.Option`, `Core.Map` (`Map(PollOptionId, Int)`, `Map(Text, Int)`), `Core.Set` (`Set(ParticipantId)`), `@derive(Schema)` opaques (`PresentationId`, `PollId`, `PollOptionId`, `ParticipantId`), closed ADTs (`PollStatus`, `PollKind`, `ResultsVisibility`, `ActivePollSlot`, `ClosedPrevious`, `VoteCounts`, `WordCloudCounts`), and `ResultsProjection` confidentiality invariants (24 L3 functions, 360 Z3 VCs).
  - [`src/Workshop/Room.tt`](src/Workshop/Room.tt) — Pure `level L3`, `realm shared` room state machine & `RoomRoster` aggregate enforcing single active poll, join-code rotation (`rotate_join_code`, `rotate_join_code_trimmed`), participant authorization, deduplicated participant tracking (`Core.Set`), and option tallies (`Core.Map`) (9 L3 functions, 236 Z3 VCs).
  - [`src/Workshop/Wire.tt`](src/Workshop/Wire.tt) — `level L1`, `realm shared` `<Type>.schema` wire codecs (`PollOption.schema`, `ParticipantSession.schema`, `JoinCodeRotation.schema`, `PollWireDto.schema`, `ResultsWireDto.schema`, `RoomRosterWireDto.schema`, `Core.Map.Map.schema`, `Core.Set.Set.schema`), `Json.decode_string` round-trips, plus full `Core.Text` (`trim`, `has_whitespace`, `to_lower_ascii`, `is_empty`, `split`) join-code validation & word-cloud/vote aggregation helpers.
  - [`c99/taut.toml`](c99/taut.toml) & [`c99/src/Workshop/Tally.tt`](c99/src/Workshop/Tally.tt) — Standalone C99-clean pure Workshop tally, word-cloud normalization, join-code validation, and participant deduplication module (`Core.Text`, `Core.Int`, `Core.Option`, `Core.Map`, `Core.Set`, without `match`-invariants or `Schema`).
  - [`test/Polling.test.ts`](test/Polling.test.ts) — Dual-runtime Bun & Node test suite covering compiled JS facades, `<Type>.schema` round-trips (including `__proto__`/`constructor`/`toString` Map/Set keys), hostile-JS boundary attacks (`Proxy` TOCTOU/throwing/revoked, `Map`/`Set`/opaque/struct invariants, `__proto__` pollution, preconditions), L3 `tautc verify --ci` gate, and native C99 `-O2` + ASan/UBSan execution.
- **Milestone 2 — SQLite Persistence, Auth & Live Feed:**
  - [`src/Workshop/Auth.tt`](src/Workshop/Auth.tt) — `level L1`, `realm server` authentication core using pinned `Std.Crypto` (`sha256`, `base64url_encode`/`decode`, `equal_constant_time`, HS256 JWT sign & verify with explicit `[JwtAlg.HS256]` allow-list), `Std.Clock`, and `Std.Random` (`pt_<base64url(32B)>` secrets and RFC 9562 UUID v7 IDs), with both deterministic `Sim*` and production `Live*` WebCrypto entrypoints.
  - [`src/Workshop/RoomStore.tt`](src/Workshop/RoomStore.tt) — `level L1`, `realm server` real SQLite `:memory:` store on pinned `Std.Sql` (`MemoryDb`, SHA-256 tamper-checked `Sql.migrate`, mode-safe `Sql.read`/`Sql.write`/`Sql.all`/`Sql.one`/`Sql.maybe_one`/`Sql.execute`/`Sql.all_writing`, `Sql.transaction` + `Sql.after_commit`) integrated with `Std.KeyedFeed` + `KeyedFeed.snapshot_then_changes` for committed live room fan-out and zero-leak `Scope` teardown.
  - [`test/RoomStore.test.ts`](test/RoomStore.test.ts) — Dual-runtime Bun (`bun:sqlite`) & Node (`node:sqlite`) end-to-end test suite covering SHA-256 migrations & tamper refusal, CRUD, edit lock (`PollHasResponses`), hidden results confidentiality, active poll switches, atomic transaction rollback (both SQL writes and dropped `after_commit`), `KeyedFeed.snapshot_then_changes` + shared multi-subscriber `after_commit` fan-out & zero-leak `Scope` exit, presenter-token create/verify/revoke/expiry, HS256 JWT valid/expired/`alg:none`/wrong-audience rejection, and `Sim*` determinism + `Live*` WebCrypto parity.

### Honest Engineering Notes (Surfaced to Compiler Team)

Two `taut_js` `<Type>.schema` wire-vs-internal representation gaps were discovered by this harness and tracked upstream (not worked around by weakening specs):
1. Structs carrying `match self.<adt_field>` invariants (`Poll`, `ResultsProjection`, `RoomState`) decode ADT fields into wire tags inside `_scDec` before invoking `_checkStruct` (which currently expects internal enum ints / ADT instances). `Workshop.Wire` exposes schema-clean Wire DTOs (`PollWireDto`, `ResultsWireDto`, `RoomRosterWireDto`) exercising every opaque, ADT, `Map`, and `Set` wire codec while `Workshop.Polling` / `Workshop.Room` retain their full L3 `match`-invariants on JS facades and Z3 proofs.
2. `Std.Sql` row structs with `Core.Option.Option(T)` fields currently return wire `{ tag: "None" } / { tag: "Some", value }` from `_scDec` rather than internal `Core.Option` ADT instances; `RoomStore.tt` projects SQLite's nullable `revoked_at INTEGER` column via `COALESCE(revoked_at, 0) AS revoked_at` until `taut_js` aligns `Option` decoding for SQL rows.

---

## Verification & Test Commands

Build `tautc` into `/tmp/tautc-workshop` (keeps the repository clean):

```sh
(cd compiler && ~/.blood/toolchains/v0.0.25/blood build --release --opt s --lto thin taut_driver.main -o /tmp/tautc-workshop)
```

Run formatting check, typecheck, L3 verification, and both dual-runtime test suites on Bun and Node:

```sh
/tmp/tautc-workshop fmt --check examples/workshop
/tmp/tautc-workshop check examples/workshop
/tmp/tautc-workshop check examples/workshop/c99
/tmp/tautc-workshop verify --ci --json examples/workshop
bun run examples/workshop/test/Polling.test.ts --bin /tmp/tautc-workshop
node examples/workshop/test/Polling.test.ts --bin /tmp/tautc-workshop
bun run examples/workshop/test/RoomStore.test.ts --bin /tmp/tautc-workshop
node examples/workshop/test/RoomStore.test.ts --bin /tmp/tautc-workshop
```

---

## Roadmap (Living Harness Milestones)

- **Milestone 1 (complete, 6A/6B + 6B-c99):** Pure L3 Z3-proved polling & room core (`Core.Text`, `Core.Option`, `Core.Map`, `Core.Set`, `@derive(Schema)`), `<Type>.schema` wire codecs, C99-clean `Workshop.Tally` with ASan/UBSan zero-leak checks, and dual-runtime hostile-JS test suite.
- **Milestone 2 (complete, 6C + 6D + 6F):** Real SQLite `:memory:` persistence (`Workshop.RoomStore` on `Std.Sql`), SHA-256 migrations, atomic rollback & `after_commit` live room fan-out (`Std.KeyedFeed` + `snapshot_then_changes`), presenter-token SHA-256/constant-time auth & HS256 JWT verification (`Workshop.Auth` on `Std.Crypto`/`Std.Clock`/`Std.Random`), verified on both Bun (`bun:sqlite`) and Node (`node:sqlite`).
- **Milestone 3 (6E):** Full 30 REST + 3 SSE HTTP endpoints over `Std.Http` + DPOR concurrency verification across all live feed races.
- **Milestone 4 (6G + 6H):** Facilitator / Participant / Presenter UIs + full head-to-head black-box comparison.
