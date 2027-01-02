# Recipe: Server Rendering, Cookies, Uploads and Streaming

## A server-rendered app, without JavaScript

`build --js` and `build --spa` of a project with an `app` are enough; see `tautc docs fullstack` for the commands.
The handler runs for every page request and returns the start values of the app.

```taut
module App.Server
realm server

import App.Api
import Core.Array
import Core.Option
import Std.File
import Std.Host.ServerFile
import Std.HttpServer

pub export fn taut_get_routes() -> Array(Std.HttpServer.GetRoute)
= [Std.HttpServer.GetRoute.App { path: "/*", handler: "page", app: "App.Client.Site" }]

pub export fn page(request: Std.HttpServer.PageRequest) -> Std.HttpServer.AppPage(App.Api.Start)
= match Array.find(request.cookies, fn(c) => c.name == "name") {
  Some(cookie) => Std.HttpServer.AppPage.Show(App.Api.Start { name: cookie.value }),
  None => Std.HttpServer.AppPage.Show(App.Api.Start { name: "guest" }),
}

pub remote fn send_photo(photo: Std.File.File) -> Text
  fails App.Api.PhotoError
  uses { Async, Write, Host }
= match Std.Host.ServerFile.save(photo, path: "photos/" ++ photo.id).await {
  Ok(_saved) => photo.name,
  Fail(Std.Host.ServerFile.FileError.TooLarge) => fail App.Api.PhotoError.TooLarge,
  Fail(Std.Host.ServerFile.FileError.Gone | Std.Host.ServerFile.FileError.NotSaved(_)) => fail App.Api.PhotoError.NotSaved,
}
```

- `path` may hold parameters (`/groups/{id}`, in `request.params`) or end in `/*`. The handler may be async: load data there.
- `name`, `media_type` and `size` of a file come from the browser. Do not build a path from `name`.
- A received file is deleted when the call ends, so `read` or `save` it before that.

`GetRoute.File` sends saved files back, for `img(src: "/photos/" ++ id, alt: caption)` or a download link:

```taut
pub export fn taut_get_routes() -> Array(Std.HttpServer.GetRoute)
= [Std.HttpServer.GetRoute.File { path: "/photos/{id}", handler: "photo_file" }]

pub export fn photo_file(req: Std.HttpServer.PageRequest) -> Std.HttpServer.FileResponse
= match Array.find(req.params, fn(field) => field.name == "id") {
  Some(id) => Std.HttpServer.FileResponse.Send { dir: "photos", file: id.value, download: None, headers: [Std.HttpServer.Field { name: "content-type", value: "image/png" }] },
  None => Std.HttpServer.FileResponse.Missing,
}
```
- A name that leads out of `dir` or that is not there gives 404. Without a `content-type` the ending of the name decides.
- `download: Some("Trip.png")` makes the browser save the file under that name.
- The handler may use `Host`: read the signed-in account (`recipe.auth`) and answer `Missing` for files of others.

# JS hosts: Two-Phase Streaming SSR, In-Place Hydration & Manual Resumability Helpers

Materialize the runtime units in `taut.toml`:
```toml
[build]
runtime_units = ["ssr", "dom", "hydrate"]
```

## 1. Server Streaming Shell + Deferred Hole (`server_ssr.mjs` — JS Host Glue)
Compiled Taut views (`<view>Ssr`, `__tautSsrMeta`) emit Direct-Bytes HTML strings; `_taut_ssr.mjs` orchestrates streaming, bot buffering, and CSP hashes.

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

## Public GET routes from a server module

Pass the compiled module name to `Std.HttpServer.serve_modules` in `route_modules`.
The server calls its optional `taut_get_routes()` export once at startup. Handler
and view names refer to exports in that same module. Use these routes only for
public data. They support GET and implicit HEAD, with no auth or request body.

```taut
module Pages
realm server
import Std.HttpServer

pub export fn taut_get_routes() -> Array(Std.HttpServer.GetRoute)
= [
  Std.HttpServer.GetRoute.Page { path: "/about", handler: "title", view_name: "about" },
  Std.HttpServer.GetRoute.Raw { path: "/report.csv", handler: "download" },
]

pub export fn title(req: Std.HttpServer.PageRequest) -> Text = req.path

pub view about(heading: Text) -> View(Never) content { Flow, Phrasing } = {
  p() { text(heading) }
}

pub export fn download(_req: Std.HttpServer.PageRequest) -> Std.HttpServer.TextResponse
= Std.HttpServer.TextResponse {
  status: 200,
  headers: [
    Std.HttpServer.Field { name: "Content-Type", value: "text/csv; charset=utf-8" },
    Std.HttpServer.Field { name: "Content-Disposition", value: "attachment; filename=report.csv" },
  ],
  body: "name,count\nBooks,3\n",
}
```

`PageRequest` contains the URL path, decoded path `params`, repeated `query`
fields, `cookies`, and the `languages` that the browser prefers, best first:
`Std.HttpServer.best_language(request.languages, offered: ["en-US", "de-DE"], default: "en-US")`.
`headers` holds the other headers in lower case, for example `authorization` of a
scheduled call: compare a secret with `Std.Crypto.equal_constant_time`. A page handler returns the single input for a compiled public view.
The server sends its escaped HTML fragment directly. Add a streaming document
shell or client boot code separately if needed.

Raw handlers return UTF-8 text. Use status 200–599 and an empty body for
204, 205 or 304. Header names must be unique HTTP tokens. Values allow visible
ASCII, spaces and tabs. CR/LF and transport headers such as `Content-Length`
are rejected. Validate user data for the intended format before writing it.
An invalid response produces an opaque 500. The server compresses
pages, JSON and other text with Brotli or gzip, except when `cache-control` has
`no-transform`. Existing `remote fn` clients
continue to use their typed JSON protocol.
