# Recipe: Two-Phase Streaming SSR, Safe Client Boot & Manual Resumability Helpers

Materialize the runtime units in `taut.toml`:
```toml
[build]
runtime_units = ["ssr", "dom", "hydrate"]
```

## 1. Server Streaming Shell + Deferred Hole (`server_ssr.mjs` — JS Host Glue)
Compiled Taut views (`<view>Ssr`, `__tautSsrMeta`) emit Direct-Bytes HTML strings; `_taut_ssr.mjs` orchestrates streaming, bot buffering, and CSP hashes. (`Std.HttpServer.serve_modules` mounts HTTP/SSE + static/SPA routes only — call `<view>Ssr` from JS host glue.)

```js
import { createSsrResponse } from "./dist/_taut_ssr.mjs";
import { shellSsr, feedSsr } from "./dist/App.View.mjs";

export async function handlePage(req, loadFeed) {
  return createSsrResponse({
    request: req,
    csp: true, // includes TAUT_STREAM_OBSERVER_SHA256 hash automatically
    resolveShell(ctx) {
      const feedHole = ctx.defer({
        id: "feed",
        fallbackHtml: `<p aria-busy="true">Loading feed...</p>`,
        readMask: 0b0010,
        parentRev: 0,
        async resolve(scope) {
          const items = await loadFeed(scope.signal);
          return {
            html: feedSsr(items),
            serverMsg: { tag: "FeedLoaded", _0: items },
            readMask: 0b0010,
            parentRev: 0,
          };
        },
        onError: () => ({ html: `<p>Could not load feed.</p>`, isError: true }),
      });

      return {
        kind: "ok",
        title: "Streaming Taut SSR",
        bodyHtml: `<div id="app">${shellSsr({ count: 0 })}${feedHole}</div>`,
        clientScriptSrc: "/client_boot.mjs",
        cachePolicy: {
          isGet: true,
          isPublicAuth: true,
          maxAgeS: 60,
          swrS: 300,
        },
      };
    },
  });
}
```

## 2. Safe Client Boot over SSR HTML (`client_boot.mjs` — JS Host Glue)
**Important (GAP-022):** Compiled `<view>Block` factories currently implement `create`/`patch`/`destroy` with NO `.hydrate(...)` method. Do **not** pass an unwrapped compiled `<view>Block` directly to `hydrateDirect` (that duplicates the SSR DOM tree!). Instead, capture pre-hydration input edits, clear `rootEl`, mount cleanly with `mountDirect`, and restore inputs:

```js
import { mountDirect } from "./dist/_taut_dom.mjs";
import {
  capturePreHydrationInputs,
  restorePreHydrationInputs,
} from "./dist/_taut_hydrate.mjs";
import { pageBlock } from "./dist/App.View.mjs";

export function bootCompiledView(rootEl, controller) {
  // 1. Preserve any typing/edits made before JS finished loading
  const captured = capturePreHydrationInputs(rootEl);

  // 2. Replace SSR markup cleanly (avoids GAP-022 duplicate DOM)
  rootEl.textContent = "";
  const mounted = mountDirect(rootEl, controller, () => pageBlock());

  // 3. Restore pre-hydration input values and focus
  const restored = restorePreHydrationInputs(rootEl, captured);
  for (const edit of restored) {
    controller.dispatch({ tag: "SyncInput", _0: edit.key, _1: edit.value });
  }
  return mounted;
}
```

## 3. Manual Resumability Helpers (Runtime-Only JS — Compiler Emission NOT SHIPPED)
`tautc` does **not** emit `data-taut-region`, `moduleRef`, or lazy split chunks yet. If you hand-author JS islands, you can wire `wrapResumableRegion` (`_taut_ssr.mjs`) and `resumeRegions` (`_taut_hydrate.mjs`) manually:

```js
// Server (manual JS island wrapper):
import { wrapResumableRegion } from "./dist/_taut_ssr.mjs";
const islandHtml = wrapResumableRegion("counter-island", shellSsr({ count: 0 }), {
  kind: "resumable",
  schemaVersion: 1,
  codeVersion: "1.0.0",
  state: { count: 0 },
  moduleRef: "/counter_island.mjs",
});

// Client (manual JS island loader):
import { resumeRegions } from "./dist/_taut_hydrate.mjs";
resumeRegions(document, {
  expectedSchemaVersion: 1,
  expectedCodeVersion: "1.0.0",
  loadRegion: (moduleRef) => import(moduleRef),
});
```
