# Taut Overview

Taut compiles human-auditable, Z3-verified modules to boundary-safe ES Modules (`.mjs` + `.d.mts` + sourcemaps), SPAs (`--spa`), C99 (`--c`), native binaries (`--native`), and WebAssembly (`--wasm`).

## Default project (`src/App/Search.tt`)

```taut
module App.Search
realm shared

pub export fn midpoint(lo: Int, hi: Int) -> Int
  requires 0 <= lo && lo <= hi
= lo + (hi - lo) / 2

summary rule "midpoint rounds down even near Int.max" for midpoint {
  result == (lo + hi) / 2
}
```

The contract evaluates the sum in exact arithmetic. The implementation avoids overflowing a program `Int` even when both endpoints are near its upper limit.

## 5 Core Laws
1. **Exact Math:** `Int` is checked 53-bit signed; `Decimal53(s)` is exact fixed-scale (explicit `round: HalfEven`). No silent overflow or float money.
2. **Explicit Failures & Effects:** Errors live in `fails E` (`?`, `try/catch`); effects require `uses { Async, Host, Write, ... }`.
3. **Realm Isolation:** `realm shared` runs everywhere; `realm server` never bundles into `realm client` or `--spa`.
4. **Hostile-JS Boundary:** `pub export fn`, `pub view`, and `remote fn` auto-validate JS inputs (`Proxy`, `NaN`, `__proto__`, caps).
5. **Discover, Never Guess:** Run `tautc docs "<task>"` before writing helpers, adding npm deps, or claiming missing. Only `NOT SHIPPED` means absent.

## Edit / Verify Workflow
```sh
tautc init my-app
cd my-app
tautc check
tautc test
tautc lock                              # Review the candidate policy
tautc verify --ci
tautc build --js --verified
```

Use `tautc docs rules` for examples. Use `--template core` for a ledger. Other templates include `async`, `ui`, `spa` and `fullstack`.

## Key Commands
- `tautc docs` (map) | `tautc docs "<query>"` (search std/pkgs/runtime/traps)
- `tautc query <pat>` (project decls) | `tautc add <pkg>` (vendor pkg) | `tautc doctor`
