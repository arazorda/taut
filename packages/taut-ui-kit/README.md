# `taut-ui-kit`

Optional ecosystem package providing **2026 Baseline overlays** and **pure L3 Z3-proved widget statecharts** for Taut native UI applications (`0 B` React, `0 B` added to `tautc` or `std/`).

## Installation (`taut.toml`)

```toml
[dependencies]
taut-ui-kit = { path = "../packages/taut-ui-kit", version = "0.1.0" }
```

## Modules (All `level L3`, `realm shared`)

- **`UiKit.Dialog`** — Pure modal statechart (`Closed | Open { trigger_id }`) + Baseline `<dialog closedby="any">` view helper using native Invoker Commands (`commandfor` / `command`).
- **`UiKit.Popover`** — Pure anchored popover state (`Hidden | Shown { anchor_id, placement }`) + Baseline `popover="auto"` / `popovertarget` view helper.
- **`UiKit.Tabs`** — Z3-proved roving-index `TabState` (`invariant 0 <= active && active < count`) with `@complete` wrapping `next_tab`, `prev_tab`, `select_tab`, `on_key`, and WAI-ARIA `tablist` view helper.
- **`UiKit.Menu`** — Z3-proved keyboard-navigable menu (`Closed | Open { highlighted }`, arrow wrap, `Escape` close, `Enter` select) + `role="menu"` view helper.
- **`UiKit.Toast`** — Z3-proved bounded notification queue (`1 <= max_visible <= 5`) with oldest-entry eviction + `aria_live="polite"` live-region view helper.

## Verification

```sh
tautc fmt --check packages/taut-ui-kit/src/UiKit/*.tt
tautc verify --ci packages/taut-ui-kit
```
