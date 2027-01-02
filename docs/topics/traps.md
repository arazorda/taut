# Common Traps & NOT SHIPPED (1.0.0)

## Compiler & Syntax Traps
1. **No dot-methods on values:** Use `Array.len(xs)`, `Text.trim(s)`, `Core.Map.get(m, key: k)` — never `xs.len()` or `s.trim()`.
2. **Text concat is `++`, not `+`:** `+` is numeric only.
3. **Postfix `.await`:** Write `fetch_user(id: 1).await`, never `await fetch_user(...)`.
4. **Required argument labels:**
   - `Array.push(xs, value: x)`, `Array.set(xs, i, value: x)`, `Array.slice(xs, start: s, end: e)`
   - `Array.fold(xs, init: acc, step: fn(a, x) => ...)`
   - `Decimal.mul(a, b, to: 2, round: HalfEven)`, `Decimal.div(a, divisor: b, to: 2, round: HalfEven)`
5. **HTML5 content-model in `view`:**
   - `<table>` forbids direct `<tr>` — wrap in `tbody() { tr() { ... } }`.
   - `<button>`/`<a>` forbid nested interactive children; `<img>` requires `alt: ImgAlt.Description(...)` or `ImgAlt.Decorative`.
   - Raw `style`, `innerHTML`, `<script>`, `<iframe>` are banned — use `ClassList.of(...)` & `style_vars`. `style_vars: { width: w }` sets the variable `--width`: use it in a class, `w-[var(--width)]`.
   - For `Decimal53` inputs use `kind: "text"`, `input_mode: "decimal"` (`Std.Ui.Form.InputMode.DecimalInput`) — never `type="number"`.
6. **`Secret(a)` is non-loggable:** Never pass `Secret` to `Debug.show` or logs; unwrap only via `Secret.expose(s)`.
7. **Verifier traps:** Recursive proofs need `decreases`; 53-bit overflow traps (add `requires`/`domain`); `Array.fold` needs `invariant`.
8. **One name, one thing:** a local variable or parameter cannot have the name of a top-level function of the module. Call the function `read_head` when the value is `head`.
9. **No `return`:** the last expression is the result. Use `if … else` or `match` for an early one.

## Runtime Honesty Notes (Zero Overclaiming!)
- **Compiled-view in-place hydration is SHIPPED:** Emitted `<view>Block` (`_dom$...`) factories implement `.hydrate(...)` alongside `create/patch/destroy`. `hydrateDirect(rootEl, controller, pageBlock)` adopts SSR DOM nodes in-place (`adoptedInPlace: true`, preserving node identity & pre-hydration `<input>`/`<textarea>` edits) and cleanly clears + mounts a single fresh copy (`adoptedInPlace: false`, zero duplication) on SSR mismatch, empty root, or non-hydrating custom blocks.
- **`__tautHttpRoutes` (`isStream: true`) vs `__tautSseRoutes`:** `tautc` emits `__tautHttpRoutes` (with `isStream: true` for `Stream(r, T)` `remote fn`s) and `__tautAuthVerifiers`. It does **not** emit `__tautSseRoutes` (that is an optional hand-written JS host-module export accepted by `serveModules`).
- Public GET handlers in `taut_get_routes()` run without authentication. Keep protected endpoints on authenticated routes.
- **Browser storage durability:** IndexedDB is never unconditionally durable (Safari 7-day ITP). Model `Std.Ui.Storage.DurabilityTier`.

## NOT SHIPPED (1.0.0)
- **`ssr.compiler_resumability`:** Compiler emission of `data-taut-region` / `moduleRef` / lazy split chunks is **NOT SHIPPED** (`wrapResumableRegion`/`resumeRegions` are manual JS runtime helpers only).
