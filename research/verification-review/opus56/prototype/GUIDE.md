# Writing Taut with rules (prototype guide)

Write the code first. A pure function is its own definition, so never restate what it does.

- Do not write `level`, `ensures`, `@complete`, lemmas or proof functions.
- Put limits in types: `pub domain Money = Decimal53(2) in 0.00d..=100_000.00d`. Use `requires` only for a
  condition that links several inputs.
- Safety (overflow, bounds, division, preconditions, record invariants) is checked without being asked.

Then ask: what must stay true even if somebody rewrites this function? Write that, and nothing else.

```taut
rule "a payout never exceeds the request" for o: Order, amount: Money when amount > 0.00d {
  payout(order: o, amount: amount) <= amount
}

rule "the card is charged at most once" for run of Checkout { at_most 1 Cmd.Charge }
rule "a user alone can never reach Paid" for run of Checkout using ui_msg { never State.Paid }
rule "Paid is final" for run of Checkout { final State.Paid }
```

- A rule is a Bool expression over its inputs, or one of the three run forms above over a `machine`.
- A rule that repeats the function's own formula is worthless. If you cannot say it in a different way, use an example.
- Zero rules is a fine answer for simple code.

An example fixes one decision that could reasonably have gone the other way: which check wins, whether a limit
is included, how something rounds. Copy it from the requirement and name the source.

```taut
example "day 30 still counts" from "requirements, item 3" {
  is_open(day: 30)
}
example "an expired card beats a low balance" from "requirements, item 5" {
  pay(card: expired(), amount: 1.00d) fails CardExpired
}
```

Run `./check.sh`. It reports each rule as proved, tested or FAILS (with a failing case), and then lists
decisions that nothing settles. Answer each one from the requirement by adding an example, or leave it if the
requirement does not say, and mention it in your summary.
