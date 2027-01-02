# Recipe: Two-Discipline Forms (`DraftField` & `ModelField`)

`Std.Ui.Form` separates browser-owned editing buffers (`DraftField`) from parsed domain inputs (`ModelField(a)`), and proves `Decimal53` inputs NEVER emit `type="number"`.

A field with `value:` shows what the state says after every message. When `update` refuses a character, the field drops it.

## 1. Pure Form State & Validation (`src/App/ExpenseForm.tt` — Taut)
```taut
module App.ExpenseForm
realm shared

import Core.Array
import Core.Decimal
import Core.Option
import Core.Text
import Std.Ui.Form

pub domain PositiveCents = Decimal53(2)

pub struct ExpenseInput {
  title: Text,
  amount: Decimal53(2),
}

pub struct FormState {
  title_draft: Std.Ui.Form.DraftField,
  amount: Std.Ui.Form.ModelField(Decimal53(2)),
}

pub fn init_form() -> FormState
= FormState {
  title_draft: Std.Ui.Form.init_draft(""),
  amount: Std.Ui.Form.init_model("", parsed: Core.Option.Option.None),
}

-- Keep partial drafts like "12." or "" editable while parsing exact Decimal53(2)
pub fn edit_amount(state: FormState, raw: Text) -> FormState
= {
  let parsed = Decimal.parse(Text.trim(raw), 2)
  FormState {
    title_draft: state.title_draft,
    amount: Std.Ui.Form.edit_model(state.amount, raw: raw, parsed: parsed),
  }
}

pub fn validate_expense(
  title_raw: Text,
  amount_field: Std.Ui.Form.ModelField(Decimal53(2)),
) -> Std.Ui.Form.FormResult(ExpenseInput)
= {
  let clean_title = Text.trim(title_raw)
  let errs0: Array(Std.Ui.Form.FieldError) = []
  let errs1 = if Text.is_empty(clean_title) {
    Array.push(errs0, value: Std.Ui.Form.FieldError { field: "title", message: "Title is required" })
  } else {
    errs0
  }
  match amount_field.parsed {
    Core.Option.Option.Some(val) => if Array.len(errs1) == 0 {
      Std.Ui.Form.FormResult.Valid(ExpenseInput { title: clean_title, amount: val })
    } else {
      Std.Ui.Form.FormResult.Invalid(errs1)
    },
    Core.Option.Option.None => Std.Ui.Form.FormResult.Invalid(
      Array.push(errs1, value: Std.Ui.Form.FieldError { field: "amount", message: "Enter a valid decimal amount (e.g. 12.50)" }),
    ),
  }
}
```

## 2. View Binding (`DecimalInput` -> `type="text"`, `inputMode="decimal"`)
```taut
pub view amount_input(state: FormState) -> View(FormMsg)
  content { Flow, Phrasing, Interactive }
= {
  div() {
    label(html_for: "amount") { "Amount" }
    input(
      id: "amount",
      kind: Std.Ui.Form.html_input_type(Std.Ui.Form.InputMode.DecimalInput),
      input_mode: Std.Ui.Form.input_mode_attr(Std.Ui.Form.InputMode.DecimalInput),
      value: state.amount.raw,
      placeholder: "0.00",
      on_input: FormMsg.AmountChanged,
    )
  }
}
```
Why never `type="number"`? Browsers strip trailing decimals, permit scientific notation (`1e5`), and corrupt exact currency entry on scroll wheel events. `Std.Ui.Form.html_input_type` proves `s != "number"` at .
