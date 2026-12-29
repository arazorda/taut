# Taut Overview

Taut compiles human-auditable, Z3-verified modules to boundary-safe ES Modules (`.mjs` + `.d.mts` + sourcemaps), SPAs (`--spa`), C99 (`--c`), native binaries (`--native`), and WebAssembly (`--wasm`).

## Mini-Program (`src/App/Ledger.tt`)
```taut
module App.Ledger
level L3
realm shared

pub domain Cents = Int in 0..=1_000_000_000
pub error TransferErr = | Insufficient { available: Cents, requested: Cents } | Overflow
pub struct Pair { from: Cents, to: Cents }

pub export fn transfer(from: Cents, to: Cents, amount: Cents) -> Pair
  fails TransferErr
  uses {}
  requires amount > 0
  ensures match outcome {
    Ok(p) => p.from + p.to == from + to,
    Fail(_) => true,
  }
= {
  if from < amount { fail Insufficient { available: from, requested: amount } }
  if to > Cents.max - amount { fail Overflow }
  Pair { from: from - amount, to: to + amount }
}

test "conserves total" = try {
  let p = transfer(from: 100, to: 25, amount: 40)?
  p.from == 60 && p.to == 65
} catch { Insufficient { .. } => false, Overflow => false }
```

## 5 Core Laws
1. **Exact Math:** `Int` is checked 53-bit signed; `Decimal53(s)` is exact fixed-scale (explicit `round: HalfEven`). No silent overflow or float money.
2. **Explicit Failures & Effects:** Errors live in `fails E` (`?`, `try/catch`); effects require `uses { Async, Host, Write, ... }`.
3. **Realm Isolation:** `realm shared` runs everywhere; `realm server` never bundles into `realm client` or `--spa`.
4. **Hostile-JS Boundary:** `pub export fn`, `pub view`, and `remote fn` auto-validate JS inputs (`Proxy`, `NaN`, `__proto__`, caps).
5. **Discover, Never Guess:** Run `tautc docs "<task>"` before writing helpers, adding npm deps, or claiming missing. Only `NOT SHIPPED` means absent.

## Edit / Verify Workflow
```sh
tautc init my-app --template fullstack   # core | async | ui | spa | fullstack
tautc check && tautc verify && tautc test
tautc build --js --verified --opt        # dist/*.mjs + .d.mts + _taut_artifacts.json
tautc audit --ci --diff main             # semantic + contract + wire + interaction diff
```

## Key Commands
- `tautc docs` (map) | `tautc docs "<query>"` (search std/pkgs/runtime/traps)
- `tautc query <pat>` (project decls) | `tautc add <pkg>` (vendor pkg) | `tautc doctor`
