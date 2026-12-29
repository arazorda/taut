# Workshop Target Specification Inventory

> **Private / Local Evaluation Reference (Phase 6 Decision 5)**
>
> Clean-room behavioral inventory of `Effect-TS/effect-days-2026-workshop` audited at pinned commit `cb92574cd03a7605c05388e777ee29f29ee77714`. No upstream source code is copied verbatim.

---

## Executive Summary & Exact Recount

Auditing `packages/domain/src/{Api,Polling,Participant,Facilitator,Deck,Live}.ts` and `apps/workshop/src/server/{Api,Worker,WorkshopRoom,WorkshopRoomValidation,RoomChanges,LiveUpdates,PresenterTokens}.ts` plus SQLite migrations `0001`–`0005` yields the exact counts below:

| Category | Earlier Estimate (`PHASE6_PLAN.md`) | Exact Recount at `cb92574c` | Breakdown |
|---|---:|---:|---|
| **Non-streaming `HttpApi` REST endpoints** | ~31 (facilitator 23, participant 3, results 1, deck 4) | **30** | Facilitator **22**, Participant **3**, Results **1**, Deck **4** |
| **Streaming `HttpApi` SSE endpoints** | 3 | **3** | `LiveApi`: participant (1), poll results (1), presenter (1) |
| **Total `HttpApi` endpoints (`Api.ts`)** | ~34 | **33** | 30 REST + 3 SSE |
| **Worker-level non-`HttpApi` routes (`Worker.ts`)** | — | **2** (+ SPA fallback) | `GET /api/otlp/status`, `/api/otlp/*` relay (+ static SPA fallback) |
| **`WorkshopRoom` service use cases** | ~26 | **26** | Exact method count on `WorkshopRoom` service |
| **`PresenterTokens` service use cases** | — | **4** | `create`, `list`, `revoke`, `verify` (separate service, shared SQLite DB) |

> **Recount Correction Note:** `FacilitatorApi` contains **22** endpoints (not 23), bringing the non-streaming `HttpApi` REST total to **30** (`22 + 3 + 1 + 4`), or **33** including the 3 `LiveApi` SSE endpoints (and **35** if counting the 2 Worker OTLP proxy paths).

---

## 1. HTTP Endpoints (`packages/domain/src/Api.ts` + `apps/workshop/src/server/Worker.ts`)

### Error Status Map (Domain Tagged Errors)

| Error Type | HTTP Status | Declared In |
|---|---:|---|
| `InvalidPresentation` | `400` | `Polling.ts` |
| `InvalidPoll` (reasons: `QuestionLength`, `OptionCount`, `OptionLabelLength`, `WordCloudHasOptions`, `PollOrderMismatch`, `EntryLength`, `NotWordCloud`) | `400` | `Polling.ts` |
| `InvalidJoinCode` | `400` | `Participant.ts` |
| `InvalidResponse` (reasons: `WrongResponseKind`, `UnknownOption`, `EntryLength`) | `400` | `Participant.ts` |
| `HttpApiError.Unauthorized` / `JoinCodeChanged` (mapped to `401` at HTTP boundary) | `401` | `Participant.ts` / `Api.ts` |
| `ParticipantRemoved` | `403` | `Participant.ts` |
| `PresentationNotFound` | `404` | `Polling.ts` |
| `PollNotFound` | `404` | `Polling.ts` |
| `PresenterTokenNotFound` | `404` | `Deck.ts` |
| `PollHasResponses` | `409` | `Polling.ts` |
| `PollNotActive` | `409` | `Participant.ts` |

### 1.1 `FacilitatorApi` — Prefix `/api/facilitator` (22 Endpoints)

All 22 endpoints require `FacilitatorAuthorization` middleware (Cloudflare Access JWT header `cf-access-jwt-assertion` or local stand-in header `x-stand-in-facilitator-email`, failing with `401 Unauthorized`).

| # | Name | Method | Path | Request Shape (Params / Body) | Success Response | Error Statuses |
|---:|---|---|---|---|---|---|
| 1 | `listPresentations` | `GET` | `/api/facilitator/presentations` | — | `200` `Array<Presentation>` | `401` |
| 2 | `createPresentation` | `POST` | `/api/facilitator/presentations` | Body: `{ title: string }` | `200` `Presentation` | `400` (`InvalidPresentation`), `401` |
| 3 | `renamePresentation` | `PATCH` | `/api/facilitator/presentations/:presentationId` | Path: `presentationId: PresentationId`; Body: `{ title: string }` | `200` `Presentation` | `400` (`InvalidPresentation`), `401`, `404` (`PresentationNotFound`) |
| 4 | `deletePresentation` | `DELETE` | `/api/facilitator/presentations/:presentationId` | Path: `presentationId: PresentationId` | `204` empty (`void`) | `401`, `404` (`PresentationNotFound`) |
| 5 | `getPresenter` | `GET` | `/api/facilitator/presentations/:presentationId/presenter` | Path: `presentationId: PresentationId` | `200` `PresenterSnapshot` | `401`, `404` (`PresentationNotFound`) |
| 6 | `changeJoinCode` | `PUT` | `/api/facilitator/join-code` | Body: `{ joinCode: string }` | `204` empty (`void`) | `400` (`InvalidJoinCode`), `401` |
| 7 | `addMultipleChoicePoll` | `POST` | `/api/facilitator/presentations/:presentationId/polls` | Path: `presentationId: PresentationId`; Body: `{ question: string, options: Array<string> }` | `200` `Poll` | `400` (`InvalidPoll`), `401`, `404` (`PresentationNotFound`) |
| 8 | `addWordCloudPoll` | `POST` | `/api/facilitator/presentations/:presentationId/word-cloud-polls` | Path: `presentationId: PresentationId`; Body: `{ question: string }` | `200` `Poll` | `400` (`InvalidPoll`), `401`, `404` (`PresentationNotFound`) |
| 9 | `reorderPolls` | `PUT` | `/api/facilitator/presentations/:presentationId/polls/order` | Path: `presentationId: PresentationId`; Body: `{ pollIds: Array<PollId> }` | `200` `Presentation` | `400` (`InvalidPoll`), `401`, `404` (`PresentationNotFound`) |
| 10 | `editPoll` | `PATCH` | `/api/facilitator/polls/:pollId` | Path: `pollId: PollId`; Body: `{ question: string, options: Array<string> }` | `200` `Poll` | `400` (`InvalidPoll`), `401`, `404` (`PollNotFound`), `409` (`PollHasResponses`) |
| 11 | `deletePoll` | `DELETE` | `/api/facilitator/polls/:pollId` | Path: `pollId: PollId` | `204` empty (`void`) | `401`, `404` (`PollNotFound`) |
| 12 | `activatePoll` | `POST` | `/api/facilitator/polls/:pollId/activate` | Path: `pollId: PollId` | `200` `Poll` | `401`, `404` (`PollNotFound`) |
| 13 | `closePoll` | `POST` | `/api/facilitator/polls/:pollId/close` | Path: `pollId: PollId` | `200` `Poll` | `401`, `404` (`PollNotFound`) |
| 14 | `clearResponses` | `POST` | `/api/facilitator/polls/:pollId/clear-responses` | Path: `pollId: PollId` | `200` `Poll` | `401`, `404` (`PollNotFound`) |
| 15 | `hideEntry` | `POST` | `/api/facilitator/polls/:pollId/hidden-entries` | Path: `pollId: PollId`; Body: `{ text: string }` | `200` `ResultsSnapshot` | `400` (`InvalidPoll`), `401`, `404` (`PollNotFound`) |
| 16 | `setHiddenResults` | `PUT` | `/api/facilitator/polls/:pollId/hidden-results` | Path: `pollId: PollId`; Body: `{ hiddenResults: boolean }` | `200` `Poll` | `401`, `404` (`PollNotFound`) |
| 17 | `revealResults` | `POST` | `/api/facilitator/polls/:pollId/reveal-results` | Path: `pollId: PollId` | `200` `Poll` | `401`, `404` (`PollNotFound`) |
| 18 | `listParticipants` | `GET` | `/api/facilitator/participants` | — | `200` `Array<ParticipantSummary>` | `401` |
| 19 | `removeParticipant` | `DELETE` | `/api/facilitator/participants/:participantId` | Path: `participantId: ParticipantId` | `204` empty (`void`) | `401` |
| 20 | `listPresenterTokens` | `GET` | `/api/facilitator/presenter-tokens` | — | `200` `Array<PresenterToken>` | `401` |
| 21 | `createPresenterToken` | `POST` | `/api/facilitator/presenter-tokens` | — | `200` `CreatedPresenterToken` (`{ presenterToken, secret }`) | `401` |
| 22 | `revokePresenterToken` | `POST` | `/api/facilitator/presenter-tokens/:presenterTokenId/revoke` | Path: `presenterTokenId: PresenterTokenId` | `200` `PresenterToken` | `401`, `404` (`PresenterTokenNotFound`) |

### 1.2 `ParticipantApi` — Prefix `/api/participant` (3 Endpoints)

| # | Name | Method | Path | Auth Policy | Request Shape | Success Response | Error Statuses |
|---:|---|---|---|---|---|---|---|
| 23 | `join` | `POST` | `/api/participant/join` | Public (issues signed participant cookie) | Body: `{ joinCode: string }` | `204` empty (`void`) + `Set-Cookie` | `400` (`InvalidJoinCode`) |
| 24 | `getSnapshot` | `GET` | `/api/participant/snapshot` | `ParticipantAuthorization` (signed cookie + live `joinCodeVersion` check) | — | `200` `ParticipantSnapshot` | `401` (`Unauthorized` / `JoinCodeChanged`) |
| 25 | `respond` | `PUT` | `/api/participant/polls/:pollId/response` | `ParticipantAuthorization` (signed cookie + live `joinCodeVersion` check) | Path: `pollId: PollId`; Body: `ResponseInput` (`{ optionId: PollOptionId } \| { text: string }`) | `200` `ParticipantSnapshot` | `400` (`InvalidResponse`), `401` (`Unauthorized` / `JoinCodeChanged`), `403` (`ParticipantRemoved`), `404` (`PollNotFound`), `409` (`PollNotActive`) |

### 1.3 `ResultsApi` — Prefix `/api/results` (1 Endpoint)

| # | Name | Method | Path | Auth Policy | Request Shape | Success Response | Error Statuses |
|---:|---|---|---|---|---|---|---|
| 26 | `getResults` | `GET` | `/api/results/polls/:pollId` | Public | Path: `pollId: PollId` | `200` `ResultsSnapshot` | `404` (`PollNotFound`) |

### 1.4 `DeckApi` — Prefix `/api/deck` (4 Endpoints)

All 4 endpoints require `PresenterTokenAuthorization` (`Authorization: Bearer <secret>`, SHA-256 hash lookup, non-revoked, non-expired, failing with `401 Unauthorized`) and permit cross-origin CORS (`GET`, `POST`; allowed header `authorization`; `maxAge: 600`; no cookies).

| # | Name | Method | Path | Request Shape | Success Response | Error Statuses |
|---:|---|---|---|---|---|---|
| 27 | `getJoinInfo` | `GET` | `/api/deck/join` | — | `200` `DeckJoinInfo` (`{ joinCode: string }`) | `401` |
| 28 | `listPresentations` | `GET` | `/api/deck/presentations` | — | `200` `Array<Presentation>` | `401` |
| 29 | `activatePoll` | `POST` | `/api/deck/polls/:pollId/activate` | Path: `pollId: PollId` | `200` `Poll` | `401`, `404` (`PollNotFound`) |
| 30 | `closePoll` | `POST` | `/api/deck/polls/:pollId/close` | Path: `pollId: PollId` | `200` `Poll` | `401`, `404` (`PollNotFound`) |

### 1.5 Worker-Level Non-`HttpApi` Routes (`Worker.ts`)

| Route | Method | Auth | Behavior |
|---|---|---|---|
| `/api/otlp/status` | `GET` | Public | Probes configured OTLP collector (`2s` timeout); always returns `200` `{ accepting: boolean }` with `cache-control: no-store`. |
| `/api/otlp/*` | `POST` (relay) | Public | Forwards browser OTLP telemetry batches without self-tracing (`withTracerEnabled(false)`). |
| `/*` (non-`/api/*`) | `GET` | Public | Static SPA asset serving with `single-page-application` fallback. |

---

## 2. SSE Live Streams (`LiveApi` — Prefix `/api/live`, 3 Streams)

All 3 streams use `HttpApiSchema.StreamSse` with `LIVE_KEEP_ALIVE = "25 seconds"`, `BATCH_WINDOW = 150ms`, and per-key sliding PubSub feeds (`FEED_BUFFER = 8`) managed via ref-counted `RcMap`.

| # | Name | Method & Path | Auth Policy | CORS | Error Statuses | Event Payload Envelope | Subscription Key |
|---:|---|---|---|---|---|---|---|
| 1 | `participant` | `GET /api/live/participant` | `ParticipantAuthorization` (+ live `joinCodeVersion` check) | Same-origin | `401` (`Unauthorized` / `JoinCodeChanged`) | `ParticipantLiveMessage`: `{ _tag: "ParticipantSnapshot", snapshot: ParticipantSnapshot, traceparent?: string }` | `ParticipantId` |
| 2 | `poll` | `GET /api/live/polls/:pollId` | Public | Any origin (`GET`, `maxAge: 600`) | `404` (`PollNotFound`) | `ResultsLiveMessage`: `{ _tag: "ResultsSnapshot", snapshot: ResultsSnapshot, traceparent?: string }` | `PollId` |
| 3 | `presentation` | `GET /api/live/presentations/:presentationId` | `FacilitatorAuthorization` | Same-origin | `401`, `404` (`PresentationNotFound`) | `PresenterLiveMessage`: `{ _tag: "PresenterSnapshot", snapshot: PresenterSnapshot, traceparent?: string }` | `PresentationId` |

### Live Stream Protocol & Delivery Rules (`LiveUpdates.ts` + `RoomChanges.ts`)

1. **Up-front validation before streaming:** Each endpoint reads once up front so missing polls (`404`), missing presentations (`404`), or stale join codes (`401`) return an HTTP error status rather than opening an SSE stream.
2. **Subscribe-before-initial-read (no missed changes):** Inside the stream scope, the handler acquires the ref-counted feed (`RcMap.get`), subscribes to `PubSub`, and *then* performs a fresh read prepended as the initial SSE frame. If the entity was deleted or the join code rotated between the up-front check and subscribe, the stream closes cleanly (`Stream.empty`).
3. **Transactional revision stamping & post-commit fan-out:** `RoomChanges.transaction` bumps `workshop_revision` once per write transaction, stamps affected `polls.revision`, and registers `sql.afterCommit` listeners preserving the originating request's trace span. Rolled-back transactions notify nobody.
4. **Coalesced refresh & termination triggers (`WorkshopChange`):**
   - `ActivePollChanged { polls }` -> refreshes affected poll feeds, their presentation feeds, and all subscribed participant feeds.
   - `ResponseChanged { poll, participantId }` -> refreshes that poll's results feed, its presentation feed, and only that `participantId`'s feed.
   - `PollChanged { poll, notifiesParticipants }` -> refreshes that poll's results feed, its presentation feed, and participant feeds iff `notifiesParticipants` (`poll.status === "active"` and not a hidden-results-only toggle).
   - `PollDeleted { poll, notifiesParticipants }` -> closes that poll's results stream, refreshes its presentation feed, and refreshes participants iff it was active.
   - `JoinCodeChanged` -> ends all active participant streams (forcing re-join) and refreshes presenter streams (which display the current join code).
   - `PresentationDeleted { presentationId, pollIds }` -> ends that presentation's stream and all of its polls' results streams (plus notifies participants if its poll was active).

---

## 3. `WorkshopRoom` Use Cases (Exact Count: 26) & `PresenterTokens` (4)

### 3.1 `WorkshopRoom` Service Methods (`apps/workshop/src/server/WorkshopRoom.ts`)

| # | Method | Kind | Domain Errors | Summary |
|---:|---|---|---|---|
| 1 | `listPresentations` | Read | — | Lists all presentations ordered with their polls grouped by `presentationId` and `position`. |
| 2 | `createPresentation` | Write | `InvalidPresentation` | Validates trimmed title (`1..=100`), inserts presentation with empty `polls`. |
| 3 | `renamePresentation` | Write | `InvalidPresentation`, `PresentationNotFound` | Validates trimmed title, ensures presentation exists, updates title, returns full `Presentation`. |
| 4 | `deletePresentation` | Write (tx) | `PresentationNotFound` | Deletes responses & polls for presentation, removes presentation, emits `PresentationDeleted` (+ `PollChanged` if active poll belonged to it). |
| 5 | `addMultipleChoicePoll` | Write (tx) | `InvalidPoll`, `PresentationNotFound` | Validates question & `2..=10` options (`1..=60` chars each), inserts draft `multipleChoice` poll at end position. |
| 6 | `addWordCloudPoll` | Write (tx) | `InvalidPoll`, `PresentationNotFound` | Validates question, inserts draft `wordCloud` poll with `0` options. |
| 7 | `reorderPolls` | Write (tx) | `InvalidPoll` (`PollOrderMismatch`), `PresentationNotFound` | Verifies `pollIds` is an exact duplicate-free permutation of the presentation's poll IDs; updates positions. |
| 8 | `editPoll` | Write (tx) | `InvalidPoll`, `PollHasResponses`, `PollNotFound` | Validates question/options for `poll.kind`; rejects option changes if `responseCount > 0` (`PollHasResponses`); updates question/options preserving option IDs by position; emits `PollChanged`. |
| 9 | `deletePoll` | Write (tx) | `PollNotFound` | Deletes responses, hidden entries, options, and poll; emits `PollDeleted`. |
| 10 | `activatePoll` | Write (tx) | `PollNotFound` | Idempotent if already `active`; otherwise closes any currently active poll, sets target `active`, emits `ActivePollChanged`. |
| 11 | `closePoll` | Write (tx) | `PollNotFound` | Idempotent if not `active`; otherwise sets `closed`, emits `ActivePollChanged`. |
| 12 | `clearResponses` | Write (tx) | `PollNotFound` | Deletes all responses and hidden entries for poll; emits `PollChanged`. |
| 13 | `hideEntry` | Write (tx) | `InvalidPoll` (`EntryLength`, `NotWordCloud`), `PollNotFound` | Normalises text (`trim`, collapse whitespace, lowercase, `1..=40`), requires `wordCloud`, inserts into `hidden_entries`, emits `resultsChanged`, returns updated `ResultsSnapshot`. |
| 14 | `setHiddenResults` | Write (tx) | `PollNotFound` | Sets `hidden_results = 0\|1` and resets `results_revealed = 0` (so enabling hidden results overrides `revealed` -> `hidden`); emits `resultsChanged`. |
| 15 | `revealResults` | Write (tx) | `PollNotFound` | Idempotent unless `resultsVisibility === "hidden"`; sets `results_revealed = 1` (`hidden` -> `revealed`), emits `resultsChanged`. |
| 16 | `getResults` | Read | `PollNotFound` | Reads poll, poll revision, option counts, and (for word clouds) non-hidden entry counts; conceals per-option `count` and returns `entries: []` when `hidden`. |
| 17 | `respond` | Write (tx) | `PollNotFound`, `PollNotActive`, `InvalidResponse`, `ParticipantRemoved`, `JoinCodeChanged` | Verifies join code version, checks not removed, requires `poll.status === "active"`, validates response kind/option/entry, upserts response `(poll_id, participant_id)`, emits `ResponseChanged`, returns fresh `ParticipantSnapshot`. |
| 18 | `listParticipants` | Read | — | Lists participants with `responseCount` and `lastActiveAt`. |
| 19 | `removeParticipant` | Write (tx) | — | Records `removed_participants(participant_id, now)`, deletes all their responses, emits `PollChanged` for every affected poll. |
| 20 | `getParticipantSnapshot` | Read | `JoinCodeChanged` | Verifies `joinCodeVersion`, returns `{ activePoll, response, revision }`. |
| 21 | `getParticipantSnapshots` | Read | — | Batch-reads `ParticipantSnapshot` for a set of `ParticipantId`s (used by live fan-out). |
| 22 | `getJoinCode` | Read | — | Returns current join code string. |
| 23 | `verifyJoinCode` | Read | `InvalidJoinCode` | SHA-256 hashes trimmed candidate and current code for constant-time comparison; returns current `JoinCodeVersion`. |
| 24 | `changeJoinCode` | Write (tx) | `InvalidJoinCode` | Validates new join code (`1..=64`, no whitespace), replaces code & increments `version` (signing out all participants even if code text is unchanged), emits `JoinCodeChanged`. |
| 25 | `getPresenterSnapshot` | Read | `PresentationNotFound` | Returns `{ presentationId, joinCode, activePoll, revision }` (`activePoll` is populated only if the globally active poll belongs to `presentationId`). |
| 26 | `onChange` | Subscribe | — | Registers a scoped post-commit `WorkshopChange` listener. |

### 3.2 `PresenterTokens` Service Methods (`apps/workshop/src/server/PresenterTokens.ts`)

| # | Method | Kind | Domain Errors | Summary |
|---:|---|---|---|---|
| 1 | `create` | Write | — | Generates `pt_<base64url(32 random bytes)>`, stores SHA-256 hash with `24h` lifetime, returns `{ presenterToken, secret }`. |
| 2 | `list` | Read | — | Lists all tokens ordered by `id DESC` (never returning `secret_hash`). |
| 3 | `revoke` | Write | `PresenterTokenNotFound` | Sets `revoked_at = now` if not already revoked; returns updated `PresenterToken`. |
| 4 | `verify` | Read | `AuthRejected` (`missing`, `malformed`, `unknown`, `revoked`, `expired`) | Hashes bearer secret, checks existence, `revoked_at === null`, and `now < expires_at`; returns `PresenterTokenId`. |

---

## 4. Domain Invariants, Validation Rules & State Transitions -> Taut L3 Mapping

### 4.1 Validation Constants (`Polling.ts`, `WorkshopRoomValidation.ts`)

| Constant | Value | Domain Rule |
|---|---:|---|
| `MIN_POLL_OPTIONS` | `2` | Multiple-choice polls require at least 2 options |
| `MAX_POLL_OPTIONS` | `10` | Multiple-choice polls allow at most 10 options |
| `MAX_ENTRY_LENGTH` | `40` | Normalised word-cloud entries are `1..=40` chars (trimmed, internal whitespace collapsed to single space, lowercased) |
| `MAX_TITLE_LENGTH` | `100` | Trimmed presentation titles are `1..=100` chars |
| `MAX_QUESTION_LENGTH` | `200` | Trimmed poll questions are `1..=200` chars |
| `MAX_OPTION_LABEL_LENGTH` | `60` | Trimmed option labels are `1..=60` chars |
| `MAX_JOIN_CODE_LENGTH` | `64` | Trimmed join codes are `1..=64` chars with no whitespace |
| `PRESENTER_TOKEN_LIFETIME` | `24h` | `expiresAt = createdAt + 86_400_000` |

### 4.2 Core Invariants & State Transitions (L3 Z3 Proof Mapping)

| # | Invariant / Transition Rule | Upstream Enforcement | Taut L3 Verification Status |
|---|---|---|---|
| 1 | **Nominal ID separation:** `PresentationId`, `PollId`, `PollOptionId` (`Int >= 1`, SQLite `AUTOINCREMENT`), `ParticipantId` (non-empty `Text`) cannot be confused across types. | TypeScript `Schema.brand` + SQLite `AUTOINCREMENT` | **Milestone 1 (`Workshop.Polling`) — `Proved` (L3)** (`@derive(Schema) opaque type` + invariant + nominal `.d.ts` brands) |
| 2 | **Poll structural invariant:** `response_count >= 0`; `WordCloud => option_count == 0`; `MultipleChoice => 2 <= option_count <= 10`; non-empty `question`. | Runtime `validatePoll` only | **Milestone 1 (`Workshop.Polling`) — `Proved` / `ProvedModulo` (L3)** (`struct Poll` invariants + `create_poll` / `create_poll_trimmed` / `edit_poll`) |
| 3 | **At most one active poll:** At most one poll is `Active` at any instant; activating another closes the previous active poll atomically. | SQLite partial unique index `polls_one_active` + `activatePoll` tx | **Milestone 1 (`Workshop.Polling.activate_poll`, `Workshop.Room.RoomState`, `room_activate_poll`, `room_close_active_poll`) — `Proved` (L3)** + **Milestone 2 (`Workshop.RoomStore.activate_poll_tx`, partial unique index `idx_polls_one_active`)** |
| 4 | **No editing polls with responses:** Polls with `response_count > 0` reject edits with `PollHasResponses` (note: upstream specifically blocks option changes when `responseCount > 0` while allowing question-only updates; Milestone 1 `edit_poll` & Milestone 2 `edit_poll_tx` prove/enforce the stricter full-edit guard `response_count > 0 => Fail(PollHasResponses)` and preserve `id`). | Runtime check in `WorkshopRoom.editPoll` | **Milestone 1 (`Workshop.Polling.edit_poll`) — `Proved` (L3)** + **Milestone 2 (`Workshop.RoomStore.edit_poll_tx`)** |
| 5 | **Hidden results state machine & confidentiality:** `set_hidden_results(true)` forces `Hidden` even from `Revealed`; `reveal_results` transitions `Hidden -> Revealed` (idempotent on `Shown`/`Revealed`); when `results_visibility == Hidden`, projected results NEVER expose per-option vote counts (`VoteCounts::Concealed`) or word-cloud frequencies (`WordCloudCounts::CloudConcealed`). | SQL columns `(hidden_results, results_revealed)` + conditional spread in `getResults` | **Milestone 1 (`Workshop.Polling.set_hidden_results`, `reveal_results`, `project_results`, `ResultsProjection` invariant) — `Proved` / `ProvedModulo` (`tcb:map-ops`) (L3)** + **Milestone 2 (`Workshop.RoomStore.get_poll_results`)** |
| 6 | **Active-only responses, option tallies, participant dedup & overflow-free counters:** Responses are accepted ONLY when `status == Active` (else `PollNotActive`); new responses increment `response_count` by 1 without overflow, strictly bump `revision`, tally per-option counts (`Core.Map`), and deduplicate participants (`Core.Set`). | Runtime checks in `WorkshopRoom.respond` + `RoomChanges.record` | **Milestone 1 (`Workshop.Polling.accept_response`/`tally_vote`/`tally_word`/`record_participant`, `Workshop.Room.room_accept_response`/`room_record_vote`) — `Proved` / `ProvedModulo` (`tcb:map-ops`, `tcb:set-ops`) (L3)** + **C99 (`Workshop.Tally`)** + **Milestone 2 (`Workshop.RoomStore.submit_response_tx`)** |
| 7 | **Clear responses:** Resets `response_count == 0`, preserves poll identity/status/visibility, and strictly bumps `revision` (re-enabling `edit_poll`). | `WorkshopRoom.clearResponses` tx | **Milestone 1 (`Workshop.Polling.clear_responses`) — `Proved` (L3)** |
| 8 | **Join-code rotation & participant removal:** Changing the join code strictly increments `join_code_version` and `revision`; participants with a stale version fail `JoinCodeChanged`, and removed participants fail `ParticipantRemoved`. | `JoinCodes.replace` + `checkJoinCode` + `removed_participants` table | **Milestone 1 (`Workshop.Room.authorize_participant`, `rotate_join_code`, `rotate_join_code_trimmed`, `room_accept_response`) — `Proved` / `ProvedModulo` (`tcb:text-shrink-len`) (L3)** + **Milestone 2 (`Workshop.RoomStore.rotate_join_code_tx`, `remove_participant_tx`)** |
| 9 | **Presenter tokens & facilitator JWT auth:** `pt_<base64url(32B)>` SHA-256 hash storage + constant-time verify + revoke/expiry; HS256 JWT with explicit allow-list rejecting `alg: none`, expired tokens, and audience mismatch. | `PresenterTokens` + Cloudflare Access JWT middleware | **Milestone 2 (`Workshop.Auth`, `Workshop.RoomStore` on `Std.Crypto` + `Std.Clock` + `Std.Random` + `Std.Sql`) — Verified on Bun & Node** |
| 10 | **Transactional SQLite persistence & post-commit live fan-out:** SHA-256 tamper-checked migrations, atomic commit/rollback, dropped `after_commit` on rollback, zero missed updates via `KeyedFeed.snapshot_then_changes`, clean zero-leak `Scope` disconnect teardown. | `RoomChanges` + `LiveUpdates` | **Milestone 2 (`Workshop.RoomStore` on `Std.Sql` + `Std.KeyedFeed`) — Verified on Bun (`bun:sqlite`) & Node (`node:sqlite`)** |
| 11 | **Phase 6G Native Direct Block-DOM UI (`0 B` React):** Split-channel `UiMsg`/`ServerMsg` authority, Facilitator vs Participant command isolation, mandatory `SwitchRole` resource flush, active-poll voting guard, monotonic SSE/HTTP revision guard, closed HTML5 `<dialog closedby="any">`, `aria-live="polite"`, keyed poll options, and closed SVG live vote tally bar chart. | React SPA + polling/SSE hooks | **Phase 6G (`Workshop.UiMachine` — 18/18 bare `Proved` (L3, 184 VCs), `Workshop.UiView`, `Workshop.UiApp`, `test/WorkshopE2E.test.ts` — 892/892 PASS on Bun & Node + Headless Chromium CDP, `0 B` React)** |
