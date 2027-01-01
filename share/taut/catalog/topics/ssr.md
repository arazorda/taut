# Streaming SSR, Client Boot & Resumability Helpers

**An `app` needs none of this:** `Std.HttpServer.GetRoute.App` renders it, and the browser build hydrates it (`tautc docs fullstack`, `tautc docs recipe.ssr`). The rest of this page is for JS hosts.

Every `pub view` compiles to Direct-Bytes HTML SSR (`<view>Ssr`), Direct Block-DOM (`<view>Block`), and region metadata (`__tautSsrMeta`).

## Compiler-Emitted View Symbols (`<Mod>.mjs` & `.d.mts`)
- `<view>Ssr(...args)` accepts public JS inputs and escapes dynamic text. A server module can export `taut_get_routes()` with `Std.HttpServer.GetRoute.Page` to render a public view. See `tautc docs recipe.ssr`.
- **`<view>Block() -> DomBlock`:** Flat monomorphic Direct Block-DOM factory (`create`/`hydrate`/`patch`/`destroy`).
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

## In-Place Client Hydration (SHIPPED)
- **Compiled-view hydration is SHIPPED:** `<view>Block` (`_dom$...`) implements `.hydrate(rootEl, dispatch, initState, ctx)` alongside `create`/`patch`/`destroy`.
- **`hydrateDirect(rootEl, controller, pageBlock)`** (`_taut_hydrate.mjs`):
  1. Adopts SSR DOM nodes in-place (`adoptedInPlace: true`), preserving exact identity across attrs/`style_vars`, `match`/`if`, keyed `for`, sub-views, SVG, and pre-hydration `<input>`/`<textarea>` edits (`capture/restorePreHydrationInputs`).
  2. Attaches delegated events immediately (even with `initialPatch: false`).
  3. On SSR mismatch, empty root, or non-hydrating custom blocks, clears `rootEl`, mounts a single copy (zero duplication), and returns `adoptedInPlace: false`.
- **Streaming holes:** `hydrateCursor`, `createMovingModelReconciler`, `applyStreamedHole` (`Std.Ui.Ssr.decide_hole_adoption`).

## Resumability (JS Runtime Helper ONLY — Compiler Emission NOT SHIPPED)
- **Compiler emission of `data-taut-region`, `moduleRef`, and lazy split chunks is NOT SHIPPED (1.0.0).**
- Manual JS runtime helpers exist in `_taut_ssr.mjs` (`wrapResumableRegion`, `emitRegionRecord`) and `_taut_hydrate.mjs` (`resumeRegions`, `readRegionRecord`) for hand-wired JS islands.
