# `taut-ui-kit`

Form fields, overlays and widget state for Taut apps, on native browser elements (`0 B` React).

## Installation (`taut.toml`)

```toml
[dependencies]
taut-ui-kit = { path = "../packages/taut-ui-kit", version = "0.2.0" }
```

## Shared modules

- **`UiKit.Select`** — `select_field`: a labelled native `<select>` over `Array(Choice)` with a placeholder and an error text. `Choice { value, label }` is shared by the other fields.
- **`UiKit.Combobox`** — a text field that searches its choices. Keep a `ComboState` in your state and pass each `ComboMsg` to `transition`. Arrow keys, `Enter`, `Escape`, mouse and touch work, and leaving the field restores the last choice.
- **`UiKit.Checkbox`** — `checkbox`, `checkbox_group` and `toggle`, which adds or removes one value.
- **`UiKit.Drawer`** — `drawer(drawer_id:, title_text:, close_label:, side:, open:, on_close:, body:)`: a modal side panel around your own view.
- **`UiKit.Dialog`** — Pure modal statechart (`Closed | Open { trigger_id }`) and a modal `<dialog closedby="any">` view.
- **`UiKit.Popover`** — Native `anchored_popover(popover_id:, trigger_label:, content_text:)` view. The browser handles visibility, Escape, focus and expanded state.
- **`UiKit.Tabs`** — roving-index `TabState` (`invariant 0 <= active && active < count`) with wrapping `next_tab`, `prev_tab`, `select_tab`, `on_key`, and WAI-ARIA `tablist` view helper.
- **`UiKit.Menu`** — keyboard-navigable menu (`Closed | Open { highlighted }`, arrow wrap, `Escape` close, `Enter` select) + `role="menu"` view helper.
- **`UiKit.Toast`** — bounded notification queue (`1 <= max_visible <= 5`) with oldest-entry eviction + `aria_live="polite"` live-region view helper.

## Styles

The views have `taut-*` classes and no styles of their own. `ui-kit.css` has the layout that the surfaces need, in system colors. Copy it to your `public/` folder, link it from `index.html`, and style the classes as you like.

## Migrating Popover from 0.1

Remove `state` and `on_toggle_msg` from the view call, then delete the corresponding state field and toggle branch in your app. Version 0.2 removes the Popover reducer, types and projections. Browsers can combine multiple toggles into one notification, so flipping a local Boolean on every event can disagree with the visible surface. Use the native view for uncontrolled popovers.

## Verification

```sh
tautc fmt --check packages/taut-ui-kit/src/UiKit/*.tt
tautc verify --ci packages/taut-ui-kit
```
