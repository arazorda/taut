# Recipe: Two-Phase Streaming SSR, In-Place Hydration & Manual Resumability Helpers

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

## 2. In-Place Client Hydration over SSR HTML (`client_boot.mjs` — JS Host Glue)
Compiled `<view>Block` (`_dom$...`) factories implement `.hydrate(...)` alongside `create`/`patch`/`destroy`. `hydrateDirect` adopts the SSR DOM nodes in-place (`adoptedInPlace: true`, preserving exact DOM node identity and pre-hydration `<input>`/`<textarea>` typing), and cleanly clears + mounts a single fresh copy (`adoptedInPlace: false`, zero duplication) on SSR mismatch or empty root:

```js
import { hydrateDirect } from "./dist/_taut_hydrate.mjs";
import { pageBlock } from "./dist/App.View.mjs";

export function bootCompiledView(rootEl, controller) {
  // Adopts SSR DOM nodes in-place (preserving identity & pre-hydration input edits),
  // with clean single-copy fallback if SSR markup is absent or mismatched.
  const hydrated = hydrateDirect(rootEl, controller, pageBlock);
  // hydrated.adoptedInPlace === true when SSR markup matched in-place
  return hydrated;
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
