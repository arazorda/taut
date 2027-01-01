# Recipe: Routes, Links and the Back Button

An `app` with a `route:` role needs no JavaScript for navigation. Its state holds the route.

## 1. Routes (`realm shared`)
```taut
module App.Routes
realm shared

import Core.Array
import Core.Option
import Core.Text
import Std.Ui.Router

pub type Route =
  | Home
  | Group(Text)
  | Missing(Text)

pub fn parse(
  url: Std.Ui.Router.UrlPath,
) -> Option(Route)
= {
  let parts = Text.split(url.path, "/")
  if url.path == "/" {
    Some(Route.Home)
  } else if Array.len(parts) == 3 && Text.starts_with(url.path, "/groups/") {
    Some(Route.Group(Array.get(parts, 2)))
  } else {
    Some(Route.Missing(url.path))
  }
}

pub fn print(
  route: Route,
) -> Std.Ui.Router.UrlPath
= match route {
  Route.Home => Std.Ui.Router.simple_url("/"),
  Route.Group(slug) => Std.Ui.Router.simple_url("/groups/" ++ slug),
  Route.Missing(path) => Std.Ui.Router.simple_url(path),
}
```
`parse` gets decoded text and `print` returns decoded text; `query` is an array of `(name, value)`. When `parse` returns `None`, the browser loads that address from the server.

## 2. The app (`realm client`)
```taut
module App.Client
realm client

import App.Routes
import Core.Option
import Std.Ui.Route
import Std.Ui.Router
import Std.Ui.Sub

pub struct State { route: App.Routes.Route, search: Bool }
pub type Msg = | Go(App.Routes.Route) | Search

fn init() -> (State, Array(Never)) = (State { route: App.Routes.Route.Home, search: false }, [])
fn on_ui(s: State, msg: Msg) -> (State, Array(Never)) = match msg {
  Msg.Go(route) => (State { ..s, route: route }, []),
  Msg.Search => (State { ..s, search: !s.search }, []),
}
machine Site { state: State, ui_msg: Msg, server_msg: Msg, cmd: Never, init: init, on_ui: on_ui, on_server: on_ui }

view page(s: State) -> View(Msg) content { Flow, Heading, Phrasing, Interactive } = {
  a(href: Std.Ui.Route.href(App.Routes.print(route: App.Routes.Route.Group("trip")))) { "Trip" }
  match s.route {
    App.Routes.Route.Home => { h1() { "Home" } },
    App.Routes.Route.Group(slug) => { h1() { text(slug) } },
    App.Routes.Route.Missing(_) => { h1() { "Not found" } },
  }
}

fn title(s: State) -> Text = match s.route {
  App.Routes.Route.Group(slug) => slug,
  App.Routes.Route.Home => "Groups",
  App.Routes.Route.Missing(_) => "Not found",
}
fn subs(_s: State) -> Array(Std.Ui.Sub.Sub(Msg)) = [Std.Ui.Sub.shortcut("search", combo: "mod+k", msg: Msg.Search)]
fn on_defect(_info: Text) -> Msg = Msg.Go(App.Routes.Route.Home)

pub export app Main {
  machine: Site,
  view: page,
  subscriptions: subs,
  on_defect: on_defect,
  route: Std.Ui.Route.app_route(
    codec: Std.Ui.Router.RouteCodec {
      parse: fn(url) => App.Routes.parse(url: url),
      print: fn(route: App.Routes.Route) => App.Routes.print(route: route),
    },
    current: fn(s: State) => s.route,
    go: fn(route) => Msg.Go(route),
    title: title,
  ),
}
```
- A plain `a(href: ...)` to the same site sends `go` instead of loading a page. Clicks with a modifier key, `target` and `download` stay with the browser.
- When `current(state)` changes, the address bar, the document title and the scroll position follow. Back and forward send `go`.
- To load data first, keep the shown route and the next one with `Std.Ui.Router.NavState`: `settle_nav` ignores replies that a newer navigation replaced. `current` returns the route that the state is going to.

Hosts without an `app`: `createRouter` from `_taut_router.mjs` (`runtime_units = ["router"]`) with `onNavigate`, `push`, `replace` and `destroy`.
