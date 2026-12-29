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
   - Raw `style`, `innerHTML`, `<script>`, `<iframe>` are banned — use `ClassList.of(...)` & `style_vars`.
   - For `Decimal53` inputs use `kind: "text"`, `input_mode: "decimal"` (`Std.Ui.Form.InputMode.DecimalInput`) — never `type="number"`.
6. **`Secret(a)` is non-loggable:** Never pass `Secret` to `Debug.show` or logs; unwrap only via `Secret.expose(s)`.
7. **L3 Verifier traps:** Recursive fns need `decreases`; 53-bit overflow traps (add `requires`/`domain`); `Array.fold` needs `invariant`.

## Runtime Honesty Notes (Zero Overclaiming!)
- **Compiled-view hydration is BROKEN (GAP-022):** Compiled `<view>Block` factories emit `create/patch/destroy` with NO `.hydrate(...)` method. Calling `hydrateDirect` on an unwrapped compiled block duplicates the SSR DOM tree and falsely reports `adoptedInPlace: true`. Until GAP-022 lands: capture inputs (`capturePreHydrationInputs`), clear `rootEl.textContent = ""`, mount cleanly (`mountDirect`), and restore inputs (`restorePreHydrationInputs`).
- **`__tautHttpRoutes` (`isStream: true`) vs `__tautSseRoutes`:** `tautc` emits `__tautHttpRoutes` (with `isStream: true` for `Stream(r, T)` `remote fn`s) and `__tautAuthVerifiers`. It does **not** emit `__tautSseRoutes` (that is an optional hand-written JS host-module export accepted by `serveModules`).
- **`Std.HttpServer.serve_modules`:** Mounts HTTP/SSE routes + static files + SPA fallback, NOT `.tt` SSR page routes yet (`<view>Ssr` is invoked from JS host glue).
- **Browser storage durability:** IndexedDB is never unconditionally durable (Safari 7-day ITP). Model `Std.Ui.Storage.DurabilityTier`.

## NOT SHIPPED (1.0.0)
- **`ssr.compiled_hydration` (GAP-022):** Compiled-view in-place DOM hydration is **NOT SHIPPED** yet; clear root & mount cleanly on client boot.
- **`ssr.compiler_resumability`:** Compiler emission of `data-taut-region` / `moduleRef` / lazy split chunks is **NOT SHIPPED** (`wrapResumableRegion`/`resumeRegions` are manual JS runtime helpers only).
- **`host.clipboard`:** **NOT SHIPPED (1.0.0)** — wrap `navigator.clipboard` via `foreign npm` (`recipes/ffi.md`).
- **`host.history` & `host.local_storage` (`.tt` wrappers):** **NOT SHIPPED** in `.tt` — wire JS host units `_taut_router.mjs` / `_taut_storage.mjs` or `foreign npm`.
