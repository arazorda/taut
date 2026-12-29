# Recipe: Full-Stack Vertical Slice (Taut + Thin Host Glue)

Scaffold directly with `tautc init my-app --template fullstack`, or wire the 6 layers below.

## 1. `taut.toml` (Explicit Host Runtime Units)
```toml
[package]
name = "my-app"
version = "0.1.0"
edition = "2026"

[build]
src_dir = "src"
out_dir = "dist"
sourcemap = true
opt = true
verified = true
runtime_units = ["ssr", "dom", "hydrate", "router", "http_server"]
```

## 2. Shared Domain & Machine (`src/App/Domain.tt`, `src/App/Machine.tt`)
```taut
module App.Domain
level L3
realm shared

pub domain Count = Int in 0..=1_000_000
pub struct Item { id: Int, title: Text }
pub error ItemErr = | NotFound | EmptyTitle
```
```taut
module App.Machine
level L3
realm shared

import Core.Array
import App.Domain

pub type UiMsg = | AddClicked(Text) | Refresh
pub type ServerMsg = | Loaded(Array(App.Domain.Item)) | Failed(Text)
pub type Cmd = | FetchItems | PostItem(Text)

pub struct State { items: Array(App.Domain.Item), loading: Bool, err: Option(Text) }

pub fn init() -> (State, Array(Cmd))
= (State { items: [], loading: true, err: None }, [Cmd.FetchItems])

pub fn on_ui(state: State, msg: UiMsg) -> (State, Array(Cmd)) = match msg {
  UiMsg.AddClicked(t) => (State { items: state.items, loading: true, err: None }, [Cmd.PostItem(t)]),
  UiMsg.Refresh => (State { items: state.items, loading: true, err: None }, [Cmd.FetchItems]),
}

pub fn on_server(state: State, msg: ServerMsg) -> (State, Array(Cmd)) = match msg {
  ServerMsg.Loaded(xs) => (State { items: xs, loading: false, err: None }, []),
  ServerMsg.Failed(e) => (State { items: state.items, loading: false, err: Some(e) }, []),
}

pub export machine AppMachine {
  state: State, ui_msg: UiMsg, server_msg: ServerMsg, cmd: Cmd,
  init: init, on_ui: on_ui, on_server: on_server,
}
```

## 3. Shared HTTP Contract (`src/App/Api.tt`) & Server (`src/App/Server.tt`)
```taut
module App.Api
level L1
realm shared

import App.Domain

pub remote fn list_items() -> Array(App.Domain.Item)
  fails { App.Domain.ItemErr }
  http GET "/api/items"
  auth public
  status { ok: 200, App.Domain.ItemErr: 404 }
```
```taut
module App.Server
level L1
realm server

import App.Api
import App.Domain

pub remote fn list_items() -> Array(App.Domain.Item)
  fails { App.Domain.ItemErr }
= [App.Domain.Item { id: 1, title: "Verified full-stack item" }]
```

## 4. Shared View (`src/App/View.tt`) — Emits `pageSsr`, `pageBlock`, `__tautSsrMeta`
```taut
module App.View
level L2
realm shared

import App.Machine

pub view page(state: App.Machine.State) -> View(App.Machine.UiMsg)
  content { Flow, Sectioning, Phrasing, Interactive }
= {
  main() {
    h1() { "Items" }
    button(kind: Button, on_click: App.Machine.UiMsg.Refresh) { "Refresh" }
  }
}
```

## 5. Thin JS Host Entrypoints (`server.mjs` & `client.mjs`)
What is **Taut**: domain logic, state machine, HTTP contract/handlers, view HTML/DOM compilation.
What is **JS host glue**: wiring `createTautHttpServer` + `createSsrResponse` on the server (since `serve_modules` handles API/SSE/static/SPA, not `.tt` SSR page routes yet) and clean `mountDirect` boot on the browser (clearing `rootEl` before mounting until GAP-022 compiled hydration lands).

```js
// server.mjs (Node 24+ or Bun 1.4+)
import { createTautHttpServer, serveHttp } from "./dist/_taut_http_server.mjs";
import { createSsrResponse } from "./dist/_taut_ssr.mjs";
import { __tautHttpRoutes, __tautAuthVerifiers } from "./dist/App.Server.mjs";
import { pageSsr } from "./dist/App.View.mjs";
import { init } from "./dist/App.Machine.mjs";

const apiHandler = createTautHttpServer({
  routes: __tautHttpRoutes,
  authVerifiers: __tautAuthVerifiers,
  staticDir: "./dist",
  healthPath: "/healthz",
});

const srv = await serveHttp(async (req) => {
  const url = new URL(req.url);
  if (url.pathname.startsWith("/api/") || url.pathname === "/healthz" || url.pathname.endsWith(".mjs")) {
    return apiHandler(req);
  }
  const [initialState] = init();
  return createSsrResponse({
    request: req,
    resolveShell: () => ({
      kind: "ok",
      title: "My Taut App",
      bodyHtml: `<div id="app">${pageSsr(initialState)}</div>`,
      initialState,
      clientScriptSrc: "/client.mjs",
    }),
  });
}, { hostname: "127.0.0.1", port: 3000 });

console.log(`Listening on ${srv.url}`);
```

```js
// client.mjs (browser — avoids GAP-022 duplicate DOM on compiled blocks)
import { mountDirect } from "./dist/_taut_dom.mjs";
import { capturePreHydrationInputs, restorePreHydrationInputs } from "./dist/_taut_hydrate.mjs";
import { pageBlock } from "./dist/App.View.mjs";
import { createController } from "./dist/App.Client.mjs";

const rootEl = document.getElementById("app");
const captured = capturePreHydrationInputs(rootEl);
rootEl.textContent = "";
mountDirect(rootEl, createController(), () => pageBlock());
restorePreHydrationInputs(rootEl, captured);
```

```sh
tautc check && tautc verify --ci && tautc test
tautc build --js --verified --opt --out dist
node server.mjs   # or: bun server.mjs
```
