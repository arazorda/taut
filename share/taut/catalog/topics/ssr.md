# Streaming SSR, Client Boot & Resumability Helpers

Every `pub view` compiles to Direct-Bytes HTML SSR (`<view>Ssr`), Direct Block-DOM (`<view>Block`), and region metadata (`__tautSsrMeta`).

## Compiler-Emitted View Symbols (`<Mod>.mjs` & `.d.mts`)
- **`<view>Ssr(...args) -> string`:** Direct-Bytes HTML emitter with auto-escaping (`0 B` VDOM/React). Called from JS host glue (`server.mjs`); `Std.HttpServer.serve_modules` does not mount `.tt` SSR page routes yet.
- **`<view>Block() -> DomBlock`:** Flat monomorphic Direct Block-DOM factory (`create`/`patch`/`destroy`).
- **`__tautSsrMeta`:** Frozen metadata classifying view regions (`Static | Resumable | Eager`) and read masks.

Materialize runtime units in `taut.toml`:
```toml
[build]
runtime_units = ["ssr", "hydrate", "dom"]
```

## Two-Phase Streaming SSR (`_taut_ssr.mjs` — JS Host Runtime)
- **`renderToString(viewSsr, state)`:** Synchronous HTML rendering.
- **`renderPageStream({ request, resolveShell, csp, waitForAll })`** / **`createSsrResponse(...)`**:
  1. **Shell:** `resolveShell(ctx)` runs in a cancel-safe `SsrScope`, returning `{ kind: "ok", title, bodyHtml, holes, initialState, regions, clientScriptSrc }` or `redirect`/`notFound`/`unauthorized`/`status`.
  2. **Deferred Holes:** `ctx.defer({ id, fallbackHtml, readMask, parentRev, resolve })` emits `holePlaceholder(id, fallbackHtml)` immediately, then streams `renderHoleChunk(id, html, msgPayload)` out-of-order.
  3. **Bots & CSP:** `isBotUserAgent(ua)` enables `waitForAll`. `renderObserverScriptTag()` uses constant hash `TAUT_STREAM_OBSERVER_SHA256` (`cspScriptSrcHeader()`).
- **Fail-closed caching (`Std.Ui.Ssr.derive_cache_policy` / `cacheControlHeader`):** Public ONLY when `GET && public && !Write && !NonIdempotent && !privateCap`; else `private, no-store`.

## Client Boot & Hydration Status (GAP-022 Warning!)
- **Compiled-view in-place hydration is NOT SHIPPED yet (GAP-022):** Compiler-emitted `<view>Block` factories currently implement `create`/`patch`/`destroy` with **no** `.hydrate(...)` method. Passing an unwrapped compiled block to `hydrateDirect` duplicates the SSR DOM tree and falsely reports `adoptedInPlace: true`.
- **Safe client boot over SSR HTML today:**
  1. Call `capturePreHydrationInputs(rootEl)` from `_taut_hydrate.mjs`.
  2. Clear `rootEl.textContent = ""` and mount via `mountDirect(rootEl, controller, () => pageBlock())` (`_taut_dom.mjs`).
  3. Call `restorePreHydrationInputs(rootEl, captured)` so user typing before JS boot is preserved.
- **`_taut_hydrate.mjs` JS helpers** (`hydrateDirect`, `hydrateCursor`, `createMovingModelReconciler`, `applyStreamedHole`) work today ONLY with custom hand-written blocks implementing `.hydrate(rootEl, dispatch, state, cursor)` (`Std.Ui.Ssr.decide_hole_adoption`).

## Resumability (JS Runtime Helper ONLY — Compiler Emission NOT SHIPPED)
- **Compiler emission of `data-taut-region`, `moduleRef`, and lazy split chunks is NOT SHIPPED (1.0.0).**
- Manual JS runtime helpers exist in `_taut_ssr.mjs` (`wrapResumableRegion`, `emitRegionRecord`) and `_taut_hydrate.mjs` (`resumeRegions`, `readRegionRecord`) for hand-wired JS islands.
