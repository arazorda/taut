# Recipe: Typed Routing & Generation-Safe Navigation

Materialize `router` in `taut.toml`:
```toml
[build]
runtime_units = ["router"]
```

## 1. Pure L3 Route ADT & Held Navigation (`src/App/Routes.tt` — Taut)
`Std.Ui.Router` proves via Z3 that superseded async route-data replies (`reply_gen != state.gen`) NEVER overwrite the currently displayed screen.

```taut
module App.Routes
level L3
realm shared

import Core.Array
import Core.Option
import Core.Text
import Std.Ui.Router

pub type Route =
  | Home
  | Group(Text)
  | NotFound

pub fn parse_route(_ url: Std.Ui.Router.UrlPath) -> Core.Option.Option(Route)
= if url.path == "/" || Text.is_empty(url.path) {
  Core.Option.Option.Some(Route.Home)
} else if Text.starts_with(url.path, "/groups/") {
  let parts = Text.split(url.path, "/")
  if Array.len(parts) == 3 && !Text.is_empty(Array.get(parts, 2)) {
    Core.Option.Option.Some(Route.Group(Array.get(parts, 2)))
  } else {
    Core.Option.Option.Some(Route.NotFound)
  }
} else {
  Core.Option.Option.Some(Route.NotFound)
}

pub fn print_route(_ route: Route) -> Std.Ui.Router.UrlPath
= match route {
  Route.Home => Std.Ui.Router.simple_url("/"),
  Route.Group(slug) => Std.Ui.Router.simple_url("/groups/" ++ slug),
  Route.NotFound => Std.Ui.Router.simple_url("/404"),
}

pub fn start_nav(
  nav: Std.Ui.Router.NavState(Route),
  target: Route,
) -> Std.Ui.Router.NavState(Route)
  requires nav.gen < 9_007_199_254_740_991
= Std.Ui.Router.request_nav(nav, target: target)

pub fn finish_nav(
  nav: Std.Ui.Router.NavState(Route),
  gen: Int,
  route: Route,
) -> Std.Ui.Router.NavState(Route)
= Std.Ui.Router.settle_nav(nav, gen: gen, outcome_reply: Std.Ui.Router.NavOutcome.Succeeded(route))
```

## 2. Browser Navigation API Host Glue (`router_host.mjs` — JS Host Glue)
```js
import { createRouter } from "./dist/_taut_router.mjs";
import { parse_route } from "./dist/App.Routes.mjs";

export function attachRouter(dispatch) {
  const router = createRouter({
    mode: "auto", // Baseline 2026 Navigation API -> History -> Hash -> Memory
    basePath: "",
    onNavigate(path, info) {
      const parsed = parse_route({ path, query: [], hash: "" });
      if (parsed.tag === "Some") {
        dispatch({ tag: "NavigateTo", _0: parsed._0, _1: info.source });
      }
    },
  });

  // Dispatch initial deep link on load
  const initial = parse_route({ path: router.currentPath(), query: [], hash: "" });
  if (initial.tag === "Some") {
    dispatch({ tag: "NavigateTo", _0: initial._0, _1: "initial" });
  }

  return router; // router.push("/groups/trip"), router.replace(...), router.destroy()
}
```
