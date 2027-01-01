---
name: taut
description: Author, verify, test, audit, and ship Taut applications (executable rules, boundary-safe JS/ESM, SPA, C99, native, and Wasm).
---

# Taut Engineering Skill

## Cold-Start Rule (NEVER GUESS)
Before writing helper functions, adding npm dependencies, or claiming Taut lacks a feature:
1. Run `tautc docs "<task or keyword>"` (or `tautc docs -s "<query>"`) to search the offline catalog (135 intrinsics, 839 stdlib decls, 19 official packages, 2 JS tools, 27 runtime units).
2. Check your own project declarations and emitted JS symbols with `tautc query <pattern>` and `tautc query --emitted`.
3. Only an explicit `NOT SHIPPED` result (such as `ssr.compiler_resumability`) means a capability is absent — and its entry links the exact `foreign npm` recipe.
4. For fast offline symbol grepping, inspect sibling indexes in this skill directory:
   - `std.sig` (974 Core/Std signatures)
   - `pkg.sig` (650 official package signatures across 19 packages)
   - `runtime.sig` (27 runtime units & host/compiler/sim exports)

## Choose evidence

Start with checked code. Use `tautc docs rules` to choose executable claims and understand which evidence each command produces.

Write a rule when it catches a plausible fault that examples miss or replaces repeated checks. Express the observation independently of the implementation. Keep tests for different behavior or execution layers. For example, check tab navigation across the wrap and exercise focus in a browser. A simple view helper needs no extra rule by default.

## Edit / Verify / Ship Loop
```sh
tautc check
tautc test
tautc verify --ci
tautc build --js --verified
```

Generate candidate policy with `tautc lock --contracts`. Review protected changes with `tautc audit --diff <trusted-base-directory>`. Rewriting the lock cannot approve the change.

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
- **Domain** (`shared`): `domain` bounds, `opaque` types, struct `invariant`s, pure math
- **Machine** (`shared`): split-channel `machine` (`ui_msg`, `server_msg`, `cmd`, `on_ui`, `on_server`)
- **Api** (`shared`): `pub auth`, `pub remote fn` HTTP/SSE contracts + wire errors
- **Server** (`server`): `@auth_verifier`, `remote fn` handlers (emits `__tautHttpRoutes` + `__tautAuthVerifiers`)
- **View** (`shared`): `pub view` (emits `<view>Ssr`, `<view>Block`, `__tautSsrMeta`)
- **Client** (`client`): `pub export app` + thin JS host (`_taut_hydrate.mjs`, `_taut_router.mjs`, `_taut_storage.mjs`)
- **Materialize host runtimes in `taut.toml`:** `[build] runtime_units = ["ssr", "hydrate", "router", "storage", "http_server"]`

## Honesty Reminders (Zero Overclaiming!)
- **Compiled-view in-place hydration:** **SHIPPED** — emitted `<view>Block` (`_dom$...`) implements `.hydrate(...)`; `hydrateDirect(rootEl, controller, pageBlock)` adopts SSR DOM nodes in-place (preserving node identity & pre-hydration input edits) with clean zero-duplication fallback on mismatch.
- **Compiler resumability:** **NOT SHIPPED** — `wrapResumableRegion`/`resumeRegions` are manual JS runtime helpers only (no compiler `data-taut-region` / lazy chunk emission yet).
- `Std.HttpServer.serve_modules` mounts HTTP/SSE, static files and public `taut_get_routes()` for SSR pages or downloads. Compiled SSE uses `__tautHttpRoutes` with `isStream: true`.
- In `realm client`, use `Std.Clipboard`, `Std.Router` and `Std.Storage` for browser access. Handle permission and storage failures.

## Topic Cards (`tautc docs <topic>`)
- `tautc docs overview` — Mini-program, 5 core laws, edit/verify workflow, and key CLI commands
- `tautc docs std` — Everyday Core.* and Std.* typed signatures (one line per operation)
- `tautc docs idioms` — Write vs Not table, pipes, match, or-patterns, Array HOFs, Parse-Don't-Validate
- `tautc docs traps` — Compiler/verifier gotchas, runtime honesty notes, and explicit 1.0.0 non-shipped list
- `tautc docs rules` — rule, summary rule, check rule, capture, finite worker profiles, fairness, audit --diff
- `tautc docs verification` — Executable rules, summaries, invariants, decreases, verify --ci, mutate-spec, audit --diff
- `tautc docs ssr` — <view>Ssr, __tautSsrMeta, _taut_ssr.mjs, _taut_hydrate.mjs, moving-model holes, resumable regions
- `tautc docs browser` — app route:, Std.Ui.Route, Std.Ui.Sub, on_files, Std.Ui.Router/_taut_router, Std.Ui.Form, Std.Ui.Storage/_taut_storage, OpKey, taut-local
- `tautc docs http` — pub remote fn, RFC 9110 methods, serve_modules, __tautHttpRoutes, SSE, Std.HttpClient SSRF
- `tautc docs fullstack` — Routed server-rendered app and its server without JS: init --template fullstack, GetRoute.App, dist/start.mjs, public/
- `tautc docs packages` — All 19 Taut packages in 7 categories + 2 standalone JS tools (taut-devtools, taut-import-openapi)
- `tautc docs testing` — test blocks, simulate --sim --dpor --shrink, SimClock/SimRandom/SimPg, taut-prop
- `tautc docs audit` — audit --interactions/--filmstrip/--diff, tautc query, MCP devtools
- `tautc docs ffi` — foreign npm/fn, capabilities, boundary schemas, host adapters, browser clipboard recipe
- `tautc docs views` — view syntax, elements and attributes, on_click/on_input/on_submit, content kinds, labels, keys
- `tautc docs errors` — Diagnostic codes and what to write instead; what Refuted, Unknown and Unchecked mean in verify
