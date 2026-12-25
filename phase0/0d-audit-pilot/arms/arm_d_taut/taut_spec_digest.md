# Taut v3.3 Concise Reviewer & Repair Reference Card (~2k tokens)

## 1. Module Header & Realms
```taut
module Billing.Ledger
level L3          -- L0..L3 (L3 requires Z3 proof + full-outcome determinacy for @complete)
realm shared      -- shared | client | server (client cannot import server)
import Core.Array
import Core.Decimal
import Core.Text
```

## 2. Exact Numeric & Nominal Types
- `Int`: checked 53-bit signed safe integer (`[-2^53+1, 2^53-1]`). Overflow traps.
- `Int32`: checked 32-bit signed integer. `WrapInt32`: wrapping 32-bit two's-complement (`QF_BV(32)`).
- `Decimal53(s)` (`s in 1..=6`): exact base-10 scaled integer in `53`-bit range (`0.00d` has `s = 2`). **NO implicit float coercion.**
- `Decimal.mul_int(d, n)`: exact scaled product at `d`'s scale.
- `Decimal.mul(a, b, to: s, round: Mode)` / `Decimal.div(a, divisor: b, to: s, round: Mode)`:
  - Rounding modes: `HalfEven` (banker's rounding), `HalfUp`, `Ceil`, `Floor`, `TowardZero`.
- `domain Name = Base in min..=max invariant expr`: nominal bounded subtype with `Name.min`, `Name.max`, `Name.from_int(x)`, `Name.from_decimal(d)`.
- `opaque type Name = Base invariant expr`: nominal encapsulated type (e.g. `AccountId = Text invariant !Text.is_empty(self)`).
- `struct Name { field: Type, ... } invariant expr`: immutable record struct with spread update `Name { ..old, field: new_val }`.
- `error Name = | Variant | Variant { field: Type }`: nominal error sum type.

## 3. Functions, Contracts, & Outcomes
```taut
@complete
pub export fn f(x: T, y: U) -> R
  fails    MyError              -- omitted if infallible (fails = {})
  uses     {}                   -- effect/capability set
  requires expr                 -- caller precondition (evaluated in MathInt / MathDecimal)
  ensures  outcome == ...       -- postcondition over Outcome(R, MyError) = Ok(r) | Fail(e)
= body
```
- **Determinacy (`@complete`)**: Z3 proves for every valid input there is at most one `outcome` satisfying `ensures` (prevents missing frame conditions or ambiguous error payloads).
- **Contract Arithmetic**: `requires`, `ensures`, and `invariant` evaluate in **unbounded `MathInt` / `MathDecimal`**; executable bodies check 53/32-bit overflow and nominal bounds.
- **Arrays & Fold Invariants**:
  - `Array.len(xs)`, `Array.get(xs, i)`, `Array.push(xs, value: v)`, `Array.sum_by(xs, fn(x) => expr)`, `Array.prefix_sum_by(xs, i, fn(x) => expr)`.
  - `Array.fold(xs, init: e0, invariant (i, acc) => P, step: fn(acc, elem) => e)` — Z3 verifies base case `P(0, e0)`, inductive step `P(i, acc) => P(i+1, step(acc, xs[i]))`, and exposes `P(len(xs), result)`.

## 4. JS/TS Boundary Guarantees (Generated Automatically for `pub export fn`)
Every `pub export fn` ships a generated ESM facade and `.d.ts`:
- Branded decimal strings (`Decimal53(2)` rejects raw JS `number` with `BoundaryError(InvalidType)`).
- Single-read snapshotting of own enumerable properties (`Object.hasOwn`); inherited prototype props and `Proxy` getter double-reads are defeated.
- `__proto__` and `constructor` fields defined safely with `Object.defineProperty`; `then: undefined` on frozen egress prototypes (never thenable).
- Dense array validation, `NaN`/non-integer/changing `.length` rejection, max array length & 250k-node / 32 MiB ingress caps.
- Deeply frozen egress objects & arrays (`Object.freeze`).

## 5. What Z3 Proves vs. What Reviewers MUST Audit
| Z3 5.5.0 + Typechecker + Phase 0C Prove | Human / LLM Reviewer MUST Still Audit |
|---|---|
| Body satisfies `ensures` for ALL valid inputs | `ensures` accurately matches the written **requirements** |
| Zero overflow, div-by-zero, bounds, or invariant bugs | Validation & **error precedence** order against requirements |
| Exact `Decimal53` rounding matches `ensures` | **Rounding mode** & numeric formula selection |
| Spread/frame updates match `ensures` | **Aggregate vs. per-item** calculation semantics |
| Determinacy (`@complete`) & vacuity | Unstated domain rules & external business policies |
| Hostile JS/TS boundary invariants on `export fn` | Whether `pub export` exposes the intended API surface & realm |
