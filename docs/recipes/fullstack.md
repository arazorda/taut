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
import Core.Option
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
  uses { Async }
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
  uses { Async }
  http GET "/api/items"
  auth public
  status { ok: 200, App.Domain.ItemErr: 404 }
= [App.Domain.Item { id: 1, title: "Verified full-stack item" }]
```

## 4. Shared View (`src/App/View.tt`) & Client App (`src/App/Client.tt`)
`App.View` emits `page`, `pageSsr`, `pageBlock`, and `__tautSsrMeta`. `App.Client` wires the machine, view, and remote API into a compiled zero-React app entrypoint (`hydrateFullstackApp`, `mountFullstackApp`, `createFullstackAppController`).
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
```taut
module App.Client
level L1
realm client

import App.Domain
import App.Machine
import App.Api
import App.View

fn perform_cmd(cmd: App.Machine.Cmd) -> App.Machine.ServerMsg
  uses { Async }
= match cmd {
  App.Machine.Cmd.FetchItems => try {
    let xs = App.Api.list_items().await?
    App.Machine.ServerMsg.Loaded(xs)
  } catch {
    App.Domain.ItemErr.NotFound => App.Machine.ServerMsg.Failed("not found"),
    App.Domain.ItemErr.EmptyTitle => App.Machine.ServerMsg.Failed("empty title"),
  },
  App.Machine.Cmd.PostItem(_title) => App.Machine.ServerMsg.Failed("read-only demo"),
}

fn on_defect(info: Text) -> App.Machine.ServerMsg
= App.Machine.ServerMsg.Failed(info)

pub export app FullstackApp {
  machine: App.Machine.AppMachine,
  view: App.View.page,
  perform: perform_cmd,
  on_defect: on_defect,
}
```

## 5. Thin JS Host Entrypoints (`server.mjs` & `dist/client.mjs`)
What is **Taut**: domain logic, state machine, HTTP contract/handlers, view HTML/DOM compilation, and client app wiring.
What is **JS host glue**: wiring `createTautHttpServer` + `createSsrResponse` on the server (since `serve_modules` handles API/SSE/static/SPA, not `.tt` SSR page routes yet) and mounting the compiled `App.Client` app in the browser from `dist/client.mjs` (served alongside the compiled `.mjs` artifacts under `staticDir: "./dist"`).

```js
// server.mjs (Node 24+ or Bun 1.4+)
import { createTautHttpServer, serveHttp } from "./dist/_taut_http_server.mjs";
import { createSsrResponse } from "./dist/_taut_ssr.mjs";
import { __tautHttpRoutes } from "./dist/App.Server.mjs";
import { pageSsr } from "./dist/App.View.mjs";
import { createAppMachine } from "./dist/App.Machine.mjs";

const apiHandler = createTautHttpServer({
  routes: __tautHttpRoutes,
  staticDir: "./dist",
  healthPath: "/healthz",
});

const port = Number(process.env.PORT ?? 3000);
const srv = await serveHttp(async (req) => {
  const url = new URL(req.url);
  if (url.pathname.startsWith("/api/") || url.pathname === "/healthz" || url.pathname.endsWith(".mjs")) {
    return apiHandler(req);
  }
  const initialState = createAppMachine().getSnapshot();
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
}, { hostname: "127.0.0.1", port });

console.log(`Listening on ${srv.url}`);
```

```js
// dist/client.mjs (browser — in-place SSR hydration with clean client-mount fallback)
import { hydrateDirect } from "./_taut_hydrate.mjs";
import { hydrateFullstackApp, mountFullstackApp } from "./App.Client.mjs";

export function bootClient(rootEl = typeof document !== "undefined" ? document.getElementById("app") : null) {
  if (!rootEl) return null;
  if (rootEl.childNodes.length > 0) {
    return hydrateFullstackApp(rootEl, { hydrateDirect });
  }
  return mountFullstackApp(rootEl);
}

if (typeof document !== "undefined") {
  bootClient();
}
```

```sh
tautc check && tautc verify --ci && tautc test
tautc build --js --verified --opt --out dist
node server.mjs   # or: bun server.mjs
```
