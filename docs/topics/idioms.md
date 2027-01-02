# Taut Idioms (TS / JS / React / Rust -> Taut)

## Write | Not Table

| Write (Taut) | Not (TS / JS / Rust) |
|---|---|
| `Array.len(xs)` | `xs.length` / `Array.size(xs)` |
| `Array.push(xs, value: x)` | `xs.push(x)` (mutating) |
| `Array.set(xs, i, value: x)` | `xs[i] = x` |
| `Array.fold(xs, init: 0, step: fn(a, x) => a + x)` | `xs.reduce((a, x) => a + x, 0)` |
| `Array.contains(xs, x)` / `Array.find_index(xs, p)` | `xs.includes(x)` / `xs.findIndex(p)` |
| `Text.utf16_len(s)` / `Text.scalar_count(s)` | `s.length` / `Text.len(s)` |
| `a ++ b` | `a + b` (strings) or `` `${a}${b}` `` |
| `match v { A \| B => ..., C(x) => ... }` | `switch (v.tag)` / `if (typeof x === ...)` |
| `try { f()? } catch { E => ... }` | `try/catch` untyped exceptions |
| `f(x).await` (postfix) | `await f(x)` (prefix) |
| `pub domain Cents = Int in 0..=1_000_000` | runtime `if (n < 0) throw` everywhere |
| `machine` + `View(Msg)` | `useState` / `useEffect` / `useRef` |
| `Decimal.mul(a, b, to: 2, round: HalfEven)` | `a * b` with IEEE-754 floats |
| `ClassList.of("btn primary")` | `style={{ ... }}` / raw CSS strings |

## Pipes (`|>`) & Pure Array Pipelines
Chain pure array transforms left-to-right (certified fusion in `--opt` eliminates intermediate arrays for `map |> count_by`, `map |> all`, `map |> fold`):
```taut
let active_ids = users
  |> Array.filter(fn(u) => u.active)
  |> Array.sort_by(fn(u) => u.id)
  |> Array.map(fn(u) => u.id)
```

`Array.push(acc, ..)` and `{ ..acc, xs: Array.push(acc.xs, ..) }` do not copy the list in a fold or self tail call, unless another function pushes or the step keeps `acc`. Else:
```taut
fn positive(_ ns: Array(Int)) -> Array(Int) = Array.build(fn(out) => {
  for n in ns { if n > 0 { ArrayBuilder.push(out, n) } else { () } }
})
```

## Exhaustive `match` & Or-Patterns
`match` is exhaustive at compile time; or-patterns share one branch while keeping per-alternative Z3 verification conditions:
```taut
pub fn is_retryable(_ err: FetchErr) -> Bool = match err {
  FetchErr.TimedOut | FetchErr.RateLimited => true,
  FetchErr.Unauthorized | FetchErr.NotFound => false,
}
```

## Parse, Don't Validate (`domain` + `opaque` + `Schema`)
Encode invariants once in types so every API boundary, form, and proof shares one rule:
```taut
pub domain Quantity = Int in 1..=10_000

@derive(Schema)
pub opaque type Email = Text

pub fn parse_email(_ raw: Text) -> Email
  fails InvalidEmail
= {
  let clean = Text.trim(raw)
  if !Text.contains(clean, "@") { fail InvalidEmail }
  Email(clean)
}
```
Outside the declaring module, no caller can forge `Email` without `parse_email`. Structs can also carry cross-field invariants:
```taut
pub struct Range { lo: Int, hi: Int }
  invariant self.lo <= self.hi
```

## Explicit Labels & Commutative Ops
- Leading `_` parameter is positional (`_ xs: Array(a)`); all other params require `label: value` at call sites (`transfer(from: a, to: b, amount: c)`).
- Only `@commutative` functions omit labels on symmetric operands.
- Record field updates construct a new immutable struct (`State { count: s.count + 1, name: s.name }`).
