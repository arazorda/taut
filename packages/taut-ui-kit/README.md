# `taut-ui-kit`

Optional ecosystem package providing **2026 Baseline overlays** and **pure widget statecharts** for Taut native UI applications (`0 B` React, `0 B` added to `tautc` or `std/`).

## Installation (`taut.toml`)

```toml
[dependencies]
taut-ui-kit = { path = "../packages/taut-ui-kit", version = "0.2.0" }
```

## Shared modules

- **`UiKit.Dialog`** — Pure modal statechart (`Closed | Open { trigger_id }`) + Baseline `<dialog closedby="any">` view helper using native Invoker Commands (`commandfor` / `command`).
- **`UiKit.Popover`** — Native `anchored_popover(popover_id:, trigger_label:, content_text:)` view. The browser handles visibility, Escape, focus and expanded state.
- **`UiKit.Tabs`** — roving-index `TabState` (`invariant 0 <= active && active < count`) with wrapping `next_tab`, `prev_tab`, `select_tab`, `on_key`, and WAI-ARIA `tablist` view helper.
- **`UiKit.Menu`** — keyboard-navigable menu (`Closed | Open { highlighted }`, arrow wrap, `Escape` close, `Enter` select) + `role="menu"` view helper.
- **`UiKit.Toast`** — bounded notification queue (`1 <= max_visible <= 5`) with oldest-entry eviction + `aria_live="polite"` live-region view helper.

## Migrating Popover from 0.1

Remove `state` and `on_toggle_msg` from the view call, then delete the corresponding state field and toggle branch in your app. Version 0.2 removes the Popover reducer, types and projections. Browsers can combine multiple toggles into one notification, so flipping a local Boolean on every event can disagree with the visible surface. Use the native view for uncontrolled popovers.

## Verification

```sh
tautc fmt --check packages/taut-ui-kit/src/UiKit/*.tt
tautc verify --ci packages/taut-ui-kit
```
