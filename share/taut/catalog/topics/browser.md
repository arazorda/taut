# Browser Routing, Forms, Storage & Sync

## An `app`'s browser parts, without JavaScript (`tautc docs recipe.router`)
- **`route: Std.Ui.Route.app_route(codec:, current:, go:, title:)`:** links, back button, address bar and title. For several languages, pipe it into `Std.Ui.Route.with_language(language: fn(state) => "pt-BR")`, which keeps the document's `lang` and `dir`. `Std.Ui.Route.href(url)` makes the `href`; `parse_url`, `print_url`, `encode`, `decode`.
- **`subscriptions: fn(State) -> Array(Std.Ui.Sub.Sub(m))`:** `every`, `visible`, `in_view(id:)`, `online`, `media`, `key_down`, `shortcut("save", combo: "mod+s", msg: ...)`, `storage`, `server_events`, `history`. A source runs while its key is listed.
- **Files:** `input(kind: "file", on_files: Msg.Picked)` gives `Array(Std.File.File)`. Pass the files to a `remote fn` (`tautc docs recipe.ssr`).
- **Elements:** `dialog(modal_open: state.open, on_close: ...)` opens a modal dialog. On an element with `on_keydown`, `data_prevent_keys: "ArrowDown Enter"` stops what the browser does with those keys (the space bar is `Space`). `autofocus: true` also focuses a field that appears later; `data_select_on_focus: "true"` marks its text. `aria_activedescendant` also scrolls to the option.
- **Styles:** files in `public/` are copied to the SPA build; link them from `index.html`.

## Routing: `Std.Ui.Router` (Taut) + `_taut_router.mjs` (JS Host)
- **Effects:** in `realm client`, `Std.Router.current_path`, `origin`, `push`, `replace`, `back` and `forward`.
- **Pure Taut (`Std.Ui.Router`):** `UrlPath { path, query, hash }`, `url_path`, `simple_url`, `RouteCodec(r) { parse, print }`, `NavState(r) { displayed, requested, gen }` (`initial`, `request_nav`, `settle_nav`, `cancel_nav`, `is_unsettled`, `displayed_route`).
  Z3 proves superseded replies (`reply_gen != state.gen`) NEVER overwrite `displayed`, and every terminal reply (`Succeeded|Denied|Missing|Failed|TimedOut`) clears `requested`.
- **JS Host (`_taut_router.mjs`):** `createRouter({ mode: "auto"|"navigation"|"history"|"hash", basePath, onNavigate })` — Baseline 2026 Navigation API with History/Hash/Memory fallback (`currentPath`, `push`, `replace`, `destroy`).

## Forms: Two-Discipline `Std.Ui.Form`
1. **Draft (`DraftField`):** Browser owns IME/caret/autofill; `init_draft(s)` (`reset_rev == 0`), `reset(f, next_initial: s)` strictly bumps `reset_rev`. Returns `FormResult(a) = Valid(a) | Invalid(Array(FieldError))`.
2. **Model (`ModelField(a)`):** Keeps `raw: Text` separate from `parsed: Option(a)` + `dirty: Bool` (`init_model`, `edit_model`, `commit_model`, `has_parsed`, `is_dirty`) so partial drafts (`"-"`, `"1."`) stay valid.
3. **Decimal Inputs:** `InputMode.DecimalInput` -> `html_input_type` = `"text"` (NEVER `"number"`), `input_mode_attr` = `"decimal"`.

## Storage & Idempotency: `Std.Ui.Storage` + `Std.Ui.OpKey` + `_taut_storage.mjs`
- **`Std.Ui.OpKey`:** `OpKey { install_id, seq }` (`initial`, `next`, `same_attempt`, `seq_of`) — monotonic operation keys for idempotent retries & outbox acks.
- **`Std.Ui.Storage`:** Explicit `DurabilityTier = BestEffort | Persistent | Evicted` (honest about Safari 7-day ITP eviction), `VersionedEnvelope(a)` + `migrate_check`, and `LocalState(a, op)` outbox (`initial_state`, `enqueue`, `ack`, `ack_through`, `mark_durability`, `update_snapshot`, `outbox_len`).
- **JS Host (`_taut_storage.mjs`):** `createVersionedStore({ dbName, schemaVersion, migrate, driver: "auto"|"indexeddb"|"memory" })` -> `loadSnapshot`, `saveSnapshot`, `enqueueOutbox`, `listOutbox`, `ackOutbox`, `durabilityTier`, `exportJson`, `clear`, `close`.

`Std.Storage.local_get/set/remove` use localStorage. Async `indexed_get/set/remove` use a separate IndexedDB database named `taut:text:<db>`. Missing keys return `Ok(None)`. Denied access or quota errors return `Fail`.

## Offline Sync, Multi-Tab, Overlays & Clipboard
- `tautc add taut-local`: `Local.Outbox`, `Local.Sync`, `Local.Tabs` (bfcache-safe `navigator.locks` dedup releasing on `pagehide`).
- `tautc add taut-ui-kit`: `Dialog`, `Drawer`, `Select`, `Combobox`, `Checkbox`, `Popover`, `Tabs`, `Menu`, `Toast` and `ui-kit.css` (`0 B` React).
- `Std.Clipboard.read_text` and `write_text` require a secure context and may need user activation. Handle `Fail` for denied access.
