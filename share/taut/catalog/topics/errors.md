# Compiler Messages

Most messages say what to write. These need more than one line.

| Code | What to do |
|---|---|
| `MissingCapability` | Add the named capability to `uses`. `tautc check --fix` does this for private functions. If the message says a callback cannot have it, call the function before, and pass the result in |
| `UnhandledFailure` | Write `f()?` and declare the error in `fails`, or handle it: `try { f()? } catch { E.A => …, E => ? }`. `E => ?` passes on the variants of `E` that are left |
| `NonExhaustiveMatch` | Add an arm for the named variant. For an error, the message names the line that raises it |
| `WildcardOnAdtForbidden` | `_` cannot stand for the variants of a closed type. Write the ones in the message: `A \| B => …`. In a `catch`, `E => ?` passes them on, and a single arm `why => f(why)` takes the whole error |
| `DomainMismatch` | A domain and its number are different types: `Qty.to_int(q)`, `Qty.from_int(n)`, `Price.to_decimal(p)`, `Price.from_decimal(d)`. `from_*` has to be proved in range |
| `MissingArgumentLabel` | Write `name: value`. Only a parameter declared as `_ name` goes without |
| `OverlappingErrorRow` | The callback raises an error that the called function also raises. Handle it in the callback, or declare it there: `body: fn() -> a fails { E, ..x }` |
| `RealmViolation` | `shared` imports only `shared`, and `client` never imports `server`. Move the code, or call a `remote fn` |
| `SecretInBrowserFile` | A file for browsers has a key, a password or the value of a secret variable from `.env`. Read it with `Std.Config` in `realm server`. Names with `PUBLIC` are not secret |
| `UnknownConstructor` | Import the module. Write variants in full: `App.Domain.Problem.Taken` |
| `ExpectedToken` | Look at the word that was found. `error`, `domain`, `opaque`, `type`, `in`, `as`, `where`, `uses`, `fails`, `requires`, `ensures`, `invariant` and `decreases` are reserved. Only a `proof fn` has `ensures`: for a function, write a `summary rule` |
| `Rule policy drift` | The public interface or a rule changed. Review the names in the message, then `tautc lock --contracts` |

## `verify`
- **`Refuted`**: the rule is false for the inputs shown. Fix the code or the rule.
- **`Unknown`**: the solver could not decide. Say more with `requires`, split the function, or use a `check rule` with fixed values (`tautc docs verification`).
- **`Unchecked`**: the function has effects, so there is no static proof. That is not a failure.
- **`Conditional proof needs f`**: the rule holds if `f` is safe, and `f` still has a check at run time, often an overflow. Bound its input with `requires` or a `domain`, or let the rule call a smaller function.
- **`StackOverflow` in `tautc test`**: over 2,000 calls inside each other. For a rule, the samples hold very large numbers. Recurse over a list, or bound the number with a `domain`.
- **Narrowing**: `from_int`, or a value given where a domain is expected, needs a proof that it fits. Test it first: `if n >= 0 && n <= 100 { Qty.from_int(n) } else { … }`.

## Catching every error at once
To pass errors on, write `E => ?` with the error type. To treat all alike, take the value: `match Outcome.attempt(fn() => f()?) { Ok(x) => …, Fail(why) => … }`. Or give the error one variant: `pub error Problem = | Refused(Reason)`.

The same text for one code: `tautc docs <Code>`.
