# Views: Elements, Attributes, Events

A `view` is a pure function from state to HTML. Elements are functions: `tag(attributes) { children }`. Every tag and attribute is checked.
```taut
module App.Sign
realm shared

import Core.Array
import Core.Option

pub type Msg = | NameTyped(Text) | Agreed(Bool) | Picked(Text) | Send | Remove(Int)
pub struct Person { id: Int, name: Text }
pub struct State { name: Text, agreed: Bool, people: Array(Person), problem: Option(Text) }

view person_row(person: Person) -> View(Msg) content { ListItem, Interactive } = {
  li() {
    text(person.name)
    button(kind: Button, on_click: Msg.Remove(person.id)) { "Remove" }
  }
}

pub view page(state: State) -> View(Msg) content { Flow, Phrasing, Sectioning, Heading, Interactive, Form, Label } = {
  main(class: "page") {
    h1() { "People" }
    form(on_submit: Msg.Send) {
      label(html_for: "name") { "Name" }
      input(id: "name", kind: "text", autocomplete: "name", value: state.name, on_input: Msg.NameTyped)
      label() {
        "I agree"
        input(kind: "checkbox", checked: state.agreed, on_checked_change: Msg.Agreed)
      }
      select(aria_label: "Team", on_change: Msg.Picked) { option(value: "a") { "A" } }
      button(kind: Submit, disabled: state.name == "") { "Add" }
    }
    match state.problem { Some(why) => { p(role: "alert") { text(why) } }, None => {} }
    if Array.len(state.people) == 0 { p() { "Nobody yet." } } else {
      ul() { for person in state.people key person.id { person_row(person: person) } }
    }
  }
}
```

## Rules
- Literal text stands alone: `"Add"`. A value needs `text(value)`.
- `for … key` needs a key that is unique in the list.
- `if` and `match` give elements. `{}` gives nothing.
- `content { … }` lists what the view can contain: `Flow, Phrasing, Interactive, Form, Label, ListItem, Heading, Sectioning, Embedded, TableRow, TableCell, TableSection`. An error names a missing one.
- Every `input`, `select` and `textarea` needs a label: `label(html_for: "id")`, a `label` around it, or `aria_label`.
- No `script`, `style`, inline `style:` or raw HTML. Classes come from a stylesheet.

## Names that differ from HTML
`input(kind: "text")` is `type`, `label(html_for: …)` is `for`, `button(kind: Button | Submit | Reset)` is required. Use `_` for `-`: `aria_label`, `aria_live`, `data_id`. `a(href: …)` and `img(src: …)` take a `Url`: `Url.parse("/x")` for a literal, `Std.Ui.Route.href(address)` for an address of the app.

## SVG
SVG elements work the same way, with `_` for `-` and in `viewBox`. The view needs `Phrasing` and `Embedded` in its `content`:
```taut
svg(view_box: "0 0 100 40", role: "img", aria_label: "Sales") {
  polyline(points: "0,40 50,10 100,20", fill: "none", stroke: "currentColor", stroke_width: "2")
  text(x: 50, y: 38, text_anchor: "middle") { "May" }
}
```
In SVG, `text(x: …)` is the element and `text(value)` still shows a value. Build `points` from whole numbers with `Text.join`.

## Events
| Attribute | Message | On |
|---|---|---|
| `on_click` | `Msg` | `button`, `a`, `summary` |
| `on_submit` | `Msg` | `form`. The page does not reload |
| `on_input`, `on_change` | `fn(Text) -> Msg`, such as `Msg.NameTyped` | `input`, `textarea`, `select` |
| `on_checked_change` | `fn(Bool) -> Msg` | `input` |
| `on_files` | files | `input(kind: "file")` |
| `on_key_down`, `on_key_up` | `fn(Text) -> Msg` with the key | any |
| `on_focus`, `on_blur`, `on_toggle` | `Msg` | any |
| `on_close`, `on_cancel` | `Msg` | `dialog` |
| `on_pointer_down`, `_move`, `_up`, `_cancel` | pointer | any |

Forms: `tautc docs recipe.forms`. Links and routes: `tautc docs recipe.router`.
