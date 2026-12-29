---
name: taut
description: Author, verify, test, audit, and ship Taut applications (Z3-verified L0-L3 language compiling to boundary-safe JS/ESM, SPA, C99, native, and Wasm).
---

# Taut Engineering Skill

## Cold-Start Rule (NEVER GUESS)
Before writing helper functions, adding npm dependencies, or claiming Taut lacks a feature:
1. Run `tautc docs "<task or keyword>"` (or `tautc docs -s "<query>"`) to search the offline catalog (134 intrinsics, 782 stdlib decls, 19 official packages, 2 JS tools, 25 runtime units).
2. Check your own project declarations and emitted JS symbols with `tautc query <pattern>` and `tautc query --emitted`.
3. Only an explicit `NOT SHIPPED` result (such as `host.clipboard`) means a capability is absent — and its entry links the exact `foreign npm` recipe.
4. For fast offline symbol grepping, inspect sibling indexes in this skill directory:
   - `std.sig` (916 Core/Std signatures)
   - `pkg.sig` (631 official package signatures across 19 packages)
   - `runtime.sig` (25 runtime units & host/compiler/sim exports)

## Edit / Verify / Ship Loop
```sh
tautc check                              # parse, resolve, typecheck, realm & sink checks
tautc verify --ci                        # Z3 SMT contracts + offline .tmi FP7 proof cache
tautc test                               # unit tests (add --sim --dpor --shrink for simulate)
tautc build --js --verified --opt        # emit dist/*.mjs + .d.mts + dist/_taut_artifacts.json
tautc audit --ci --diff main             # verify contracts not weakened & wire ABI intact
```

## Write | Not Table (TS / JS / React / Rust -> Taut)
| Write (Taut) | Not (TS / JS / Rust) |
|---|---|
| `Array.len(xs)` | `xs.length` / `Array.size(xs)` |
| `Array.push(xs, value: x)` | `xs.push(x)` |
| `Array.set(xs, i, value: x)` | `xs[i] = x` |
| `Array.fold(xs, init: 0, step: fn(a, x) => ...)` | `xs.reduce(...)` |
| `Array.find_index(xs, p)` / `Array.contains(xs, x)` | `xs.findIndex(p)` / `xs.includes(x)` |
| `Text.utf16_len(s)` / `Text.scalar_count(s)` | `s.length` / `Text.len(s)` |
| `a ++ b` | `a + b` (strings) |
| `f(x).await` | `await f(x)` |
| `Decimal.mul(a, b, to: 2, round: HalfEven)` | float `*` on money |
| `input(kind: "text", input_mode: "decimal", ...)` | `<input type="number">` |
| `table() { tbody() { tr() { ... } } }` | `table() { tr() { ... } }` |
| `machine` + `View(Msg)` | `useState` / `useEffect` |
| `ClassList.of("btn")` + `style_vars` | raw `style` / `innerHTML` |

## Full-Stack Map (`tautc init --template fullstack`)
- **Domain** (`L3 shared`): `domain` bounds, `opaque` types, struct `invariant`s, pure math
- **Machine** (`L3 shared`): split-channel `machine` (`ui_msg`, `server_msg`, `cmd`, `on_ui`, `on_server`)
- **Api** (`L1 shared`): `pub auth`, `pub remote fn` HTTP/SSE contracts + wire errors
- **Server** (`L1 server`): `@auth_verifier`, `remote fn` handlers (emits `__tautHttpRoutes` + `__tautAuthVerifiers`)
- **View** (`L2 shared`): `pub view` (emits `<view>Ssr`, `<view>Block`, `__tautSsrMeta`)
- **Client** (`L1 client`): `pub export app` + thin JS host (`_taut_hydrate.mjs`, `_taut_router.mjs`, `_taut_storage.mjs`)
- **Materialize host runtimes in `taut.toml`:** `[build] runtime_units = ["ssr", "hydrate", "router", "storage", "http_server"]`

## Honesty Reminders (Zero Overclaiming!)
- **Compiled-view hydration (GAP-022):** **NOT SHIPPED** — emitted `<view>Block` lacks `.hydrate()`, so calling `hydrateDirect` on an unwrapped compiled block duplicates DOM! Clear `rootEl.textContent = ""` and call `mountDirect` wrapped with `capturePreHydrationInputs`/`restorePreHydrationInputs`.
- **Compiler resumability:** **NOT SHIPPED** — `wrapResumableRegion`/`resumeRegions` are manual JS runtime helpers only (no compiler `data-taut-region` / lazy chunk emission yet).
- **`serve_modules` & SSE:** `Std.HttpServer.serve_modules` mounts HTTP/SSE + static/SPA routes only (call `<view>Ssr` from JS host glue). Compiled `Stream(r, T)` routes live in `__tautHttpRoutes` (`isStream: true`); `__tautSseRoutes` is an optional hand-written JS export.
- **Browser APIs in `.tt`:** `host.clipboard`, `host.history`, and `host.local_storage` have NO `.tt` wrappers yet — use JS host units (`_taut_router.mjs`, `_taut_storage.mjs`) or `foreign npm` (`tautc docs recipe.ffi`).

## Topic Cards (`tautc docs <topic>`)
- `tautc docs overview` — Mini-program, 5 core laws, edit/verify workflow, and key CLI commands
- `tautc docs std` — Everyday Core.* and Std.* typed signatures (one line per operation)
- `tautc docs idioms` — Write vs Not table, pipes, match, or-patterns, Array HOFs, Parse-Don't-Validate
- `tautc docs traps` — Compiler/verifier gotchas, runtime honesty notes, and explicit 1.0.0 non-shipped list
- `tautc docs verification` — Verification levels, contracts, invariants, decreases, verify --ci, mutate-spec, audit --diff
- `tautc docs ssr` — <view>Ssr, __tautSsrMeta, _taut_ssr.mjs, _taut_hydrate.mjs, moving-model holes, resumable regions
- `tautc docs browser` — Std.Ui.Router/_taut_router, Std.Ui.Form, Std.Ui.Storage/_taut_storage, OpKey, taut-local
- `tautc docs http` — pub remote fn, RFC 9110 methods, serve_modules, __tautHttpRoutes, SSE, Std.HttpClient SSRF
- `tautc docs fullstack` — Layered modules (Domain/Machine/Api/Server/View/Client), init --template fullstack, runtime_units
- `tautc docs packages` — All 19 Taut packages in 7 categories + 2 standalone JS tools (taut-devtools, taut-import-openapi)
- `tautc docs testing` — test blocks, simulate --sim --dpor --shrink, SimClock/SimRandom/SimPg, taut-prop
- `tautc docs audit` — audit --interactions/--filmstrip/--separated/--ci --diff, tautc query, MCP devtools
- `tautc docs ffi` — foreign npm/fn, capabilities, boundary schemas, host adapters, browser clipboard recipe
