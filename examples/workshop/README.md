# Taut Workshop Living Integration Harness (`examples/workshop/`)

> **PRIVATE / LOCAL EVALUATION ONLY (Phase 6 Decision 5)**
>
> This directory is a clean-room Taut domain model and black-box behavioral evaluation harness inspired by the feature set of `Effect-TS/effect-days-2026-workshop` (pinned at commit `cb92574cd03a7605c05388e777ee29f29ee77714`). Because the upstream repository has **no license file**, **zero upstream source files are copied here**, and this directory MUST remain **private/local evaluation only** unless explicit upstream permission is granted.

---

## Status: Milestone 1 — Pure L3 Verified Domain Core

Milestone 1 builds and verifies the pure `level L3` polling and room state-machine core using stock `tautc` (`HEAD` `342dbcb`, Phase 6A Wave 1), with 100% Z3-discharged bare `Proved` proofs and dual-runtime (Bun + Node) hostile-JS boundary tests.

### Contents

- [`INVENTORY.md`](INVENTORY.md) — Exact, recounted specification inventory of upstream HTTP endpoints, SSE streams, `WorkshopRoom` / `PresenterTokens` use cases, SQLite constraints, and domain invariants mapped to Taut verification milestones.
- [`taut.toml`](taut.toml) — Taut package manifest (`workshop`).
- [`src/Workshop/Polling.tt`](src/Workshop/Polling.tt) — Pure `level L3`, `realm shared` polling core:
  - Nominal `opaque` IDs (`PresentationId`, `PollId`, `PollOptionId`, `ParticipantId`) with invariants.
  - Bounded `domain`s (`ResponseCount`, `Revision`, `OptionCount`).
  - Closed ADTs (`PollStatus`, `PollKind`, `ResultsVisibility`, `ActivePollSlot`, `ClosedPrevious`, `VoteCounts`) and `Poll` / `ActivateResult` / `ResultsProjection` structs with structural invariants (`response_count >= 0`, `WordCloud => option_count == 0`, `MultipleChoice => 2 <= option_count <= 10`, hidden results strictly `Concealed`).
  - 13 exported Z3-proved functions (`make_presentation_id`, `make_poll_id`, `make_poll_option_id`, `make_participant_id`, `create_poll`, `activate_poll`, `close_poll`, `edit_poll`, `set_hidden_results`, `reveal_results`, `project_results`, `accept_response`, `clear_responses`).
- [`src/Workshop/Room.tt`](src/Workshop/Room.tt) — Pure `level L3`, `realm shared` room-level state-machine core:
  - `JoinCodeVersion`, `PollCount`, `ParticipantSession`, `JoinCodeRotation`, `RoomState` (enforcing single active poll invariant), `RoomActivation`.
  - 5 exported Z3-proved functions (`authorize_participant`, `rotate_join_code`, `room_activate_poll`, `room_close_active_poll`, `room_accept_response`).
- [`test/Polling.test.ts`](test/Polling.test.ts) — Cross-runtime Bun & Node verification suite exercising compiled JS facades (`Workshop.Polling.mjs` and `Workshop.Room.mjs`), state transitions, and hostile-JS boundary attacks (negative `response_count`, struct invariant bypasses, mutating/throwing/revoked `Proxy`, `__proto__` pollution, `NaN`/`Infinity`, sparse arrays, precondition violations, and frozen egress immutability).

---

## Verification & Test Commands

Build `tautc` into `/tmp/tautc-ws` (keeps the repository clean):

```sh
(cd compiler && blood build --release --opt s --lto thin taut_driver.main -o /tmp/tautc-ws)
```

Run typecheck, formatting check, Z3 L3 CI verification, verified optimized JS build, and dual-runtime facade tests:

```sh
/tmp/tautc-ws check examples/workshop
/tmp/tautc-ws fmt --check examples/workshop/src
/tmp/tautc-ws verify --ci examples/workshop
/tmp/tautc-ws build --js --verified --opt --sourcemap examples/workshop --out /tmp/ws-dist
bun run examples/workshop/test/Polling.test.ts /tmp/ws-dist
node examples/workshop/test/Polling.test.ts /tmp/ws-dist
```

---

## Roadmap (Living Harness Milestones)

- **Milestone 1 (complete, 6A/6B):** Exact upstream inventory + pure L3 Z3-proved polling & room core + dual-runtime hostile-JS facade test suite.
- **Milestone 2 (6C + 6F):** `WorkshopRoom` 26 use cases + `PresenterTokens` on `Std.Sql` (SQLite `:memory:`) + `Std.Crypto` / `Std.Config` / `Std.Clock` / `Std.Random`.
- **Milestone 3 (6D + 6E):** `LiveUpdates` keyed feeds + DPOR concurrency verification + 30 REST + 3 SSE HTTP endpoints.
- **Milestone 4 (6G + 6H):** Facilitator / Participant / Presenter UIs + full head-to-head black-box comparison.
