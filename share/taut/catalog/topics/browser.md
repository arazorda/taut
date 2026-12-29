# Browser Routing, Forms, Storage & Sync

Taut splits pure Z3-proved state (`Std.Ui.*` / `taut-local`, `realm shared`) from JS host units (`_taut_router.mjs`, `_taut_storage.mjs`). Browser `history`/`location`, `localStorage`, and `clipboard` have **no `.tt` wrappers yet** (`NOT SHIPPED` in `.tt` — wire JS host units or `foreign npm`). Materialize via `[build] runtime_units = ["router", "storage"]`.

## Routing: `Std.Ui.Router` (Taut) + `_taut_router.mjs` (JS Host)
- **Pure Taut (`Std.Ui.Router`, L3):** `UrlPath { path, query, hash }`, `url_path`, `simple_url`, `RouteCodec(r) { parse, print }`, `NavState(r) { displayed, requested, gen }` (`initial`, `request_nav`, `settle_nav`, `cancel_nav`, `is_unsettled`, `displayed_route`).
  Z3 proves superseded replies (`reply_gen != state.gen`) NEVER overwrite `displayed`, and every terminal reply (`Succeeded|Denied|Missing|Failed|TimedOut`) clears `requested`.
- **JS Host (`_taut_router.mjs`):** `createRouter({ mode: "auto"|"navigation"|"history"|"hash", basePath, onNavigate })` — Baseline 2026 Navigation API with History/Hash/Memory fallback (`currentPath`, `push`, `replace`, `destroy`). No `.tt` `window.history` wrapper yet.

## Forms: Two-Discipline `Std.Ui.Form` (L3)
1. **Draft (`DraftField`):** Browser owns IME/caret/autofill; `init_draft(s)` (`reset_rev == 0`), `reset(f, next_initial: s)` strictly bumps `reset_rev`. Returns `FormResult(a) = Valid(a) | Invalid(Array(FieldError))`.
2. **Model (`ModelField(a)`):** Keeps `raw: Text` separate from `parsed: Option(a)` + `dirty: Bool` (`init_model`, `edit_model`, `commit_model`, `has_parsed`, `is_dirty`) so partial drafts (`"-"`, `"1."`) stay valid.
3. **Decimal Inputs:** `InputMode.DecimalInput` -> `html_input_type` = `"text"` (NEVER `"number"`), `input_mode_attr` = `"decimal"`.

## Storage & Idempotency: `Std.Ui.Storage` + `Std.Ui.OpKey` + `_taut_storage.mjs`
- **`Std.Ui.OpKey` (L3):** `OpKey { install_id, seq }` (`initial`, `next`, `same_attempt`, `seq_of`) — monotonic operation keys for idempotent retries & outbox acks.
- **`Std.Ui.Storage` (L3):** Explicit `DurabilityTier = BestEffort | Persistent | Evicted` (honest about Safari 7-day ITP eviction), `VersionedEnvelope(a)` + `migrate_check`, and `LocalState(a, op)` outbox (`initial_state`, `enqueue`, `ack`, `ack_through`, `mark_durability`, `update_snapshot`, `outbox_len`).
- **JS Host (`_taut_storage.mjs`):** `createVersionedStore({ dbName, schemaVersion, migrate, driver: "auto"|"indexeddb"|"memory" })` -> `loadSnapshot`, `saveSnapshot`, `enqueueOutbox`, `listOutbox`, `ackOutbox`, `durabilityTier`, `exportJson`, `clear`, `close`. No `.tt` `localStorage` wrapper yet.

## Offline Sync, Multi-Tab, Overlays & Clipboard
- `tautc add taut-local`: `Local.Outbox`, `Local.Sync`, `Local.Tabs` (bfcache-safe `navigator.locks` dedup releasing on `pagehide`).
- `tautc add taut-ui-kit`: 2026 Baseline `<dialog closedby="any">`, `popover`, `commandfor`, `Tabs`, `Menu`, `Toast` (`0 B` React).
- **Clipboard:** `NOT SHIPPED (1.0.0)` — see `tautc docs ffi` / `recipes/ffi.md`.
