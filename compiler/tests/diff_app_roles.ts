/**
 * The `route:`, `needs:`/`load:` and `subscriptions:` roles of an app, in Chromium: as one linked
 * `--spa --opt` file, as a plain `--spa` build and through `mount` of the module itself.
 */
import { check } from "./helpers/harness.ts";
import { build, checkCodes, type Page, project, withPage } from "./helpers/ui_project.ts";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const routes = `module Shop.Routes
realm shared

import Core.Array
import Core.Int
import Core.Option
import Core.Text
import Std.Ui.Route
import Std.Ui.Router

pub type Route =
  | Home
  | Item(Int)
  | Search(Text)
  | Missing

fn query_of(_ url: Std.Ui.Router.UrlPath) -> Text
= if Array.len(url.query) > 0 { Array.get(url.query, 0).1 } else { "" }

pub fn parse(_ url: Std.Ui.Router.UrlPath) -> Option(Route)
= {
  let parts = Text.split(url.path, "/")
  let head = Array.get(parts, Int.min(1, Array.len(parts) - 1))
  if url.path == "/" {
    Some(Route.Home)
  } else if head == "items" && Array.len(parts) == 3 {
    match Int.parse(Array.get(parts, 2)) {
      Some(id) => Some(Route.Item(id)),
      None => Some(Route.Missing),
    }
  } else if url.path == "/search" {
    Some(Route.Search(query_of(url)))
  } else if head == "files" {
    None
  } else {
    Some(Route.Missing)
  }
}

pub fn print(_ route: Route) -> Std.Ui.Router.UrlPath = match route {
  Route.Home => Std.Ui.Router.simple_url("/"),
  Route.Item(id) => Std.Ui.Router.simple_url("/items/" ++ Int.to_text(id)),
  Route.Search(q) => Std.Ui.Router.url_path("/search", query: [("q", q)], hash: ""),
  Route.Missing => Std.Ui.Router.simple_url("/missing"),
}

pub fn link(_ route: Route) -> Url = Std.Ui.Route.href(print(route))
`;

const machine = `module Shop.Mach
realm shared

import Core.Int
import Shop.Routes

pub struct State { route: Shop.Routes.Route, item: Text, ticks: Int, ticking: Bool, online: Bool, wide: Bool, keys: Text, palette: Int, note: Text }

pub type UiMsg =
  | Go(Shop.Routes.Route)
  | ToggleClock

pub type ServerMsg =
  | Loaded(Int, Text)
  | Tick(Int)
  | Online(Bool)
  | Wide(Bool)
  | Key(Text)
  | Palette
  | Noted(Text)
  | Failed(Text)

pub type Cmd = | Ping(Int)

pub fn init() -> (State, Array(Cmd))
= (State { route: Shop.Routes.Route.Home, item: "", ticks: 0, ticking: false, online: false, wide: false, keys: "", palette: 0, note: "" }, [])

pub fn on_ui(s: State, m: UiMsg) -> (State, Array(Cmd)) = match m {
  UiMsg.Go(route) => (State { ..s, route: route, item: "" }, if route == Shop.Routes.Route.Item(4) { [Cmd.Ping(4)] } else { [] }),
  UiMsg.ToggleClock => (State { ..s, ticking: !s.ticking }, []),
}

pub fn on_server(s: State, m: ServerMsg) -> (State, Array(Cmd)) = match m {
  ServerMsg.Loaded(id, name) => (State { ..s, item: Int.to_text(id) ++ "=" ++ name }, []),
  ServerMsg.Tick(_) => (State { ..s, ticks: s.ticks + 1 }, []),
  ServerMsg.Online(v) => (State { ..s, online: v }, []),
  ServerMsg.Wide(v) => (State { ..s, wide: v }, []),
  ServerMsg.Key(k) => (State { ..s, keys: s.keys ++ k }, []),
  ServerMsg.Palette => (State { ..s, palette: s.palette + 1 }, []),
  ServerMsg.Noted(t) => (State { ..s, note: t }, []),
  ServerMsg.Failed(t) => (State { ..s, item: "defect " ++ t }, []),
}

pub machine Shop {
  state: State,
  ui_msg: UiMsg,
  server_msg: ServerMsg,
  cmd: Cmd,
  init: init,
  on_ui: on_ui,
  on_server: on_server,
}

pub view page(s: State) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  div() {
    a(id: "home", href: Shop.Routes.link(Shop.Routes.Route.Home)) { "Home" }
    a(id: "one", href: Shop.Routes.link(Shop.Routes.Route.Item(1))) { "One" }
    a(id: "two", href: Shop.Routes.link(Shop.Routes.Route.Item(2))) { "Two" }
    a(id: "four", href: Shop.Routes.link(Shop.Routes.Route.Item(4))) { "Four" }
    a(id: "five", href: Shop.Routes.link(Shop.Routes.Route.Item(5))) { "Five" }
    a(id: "search", href: Shop.Routes.link(Shop.Routes.Route.Search("a b&c"))) { "Search" }
    a(id: "file", href: Url.parse_literal("/files/report.txt")) { "File" }
    button(id: "go", kind: Button, on_click: UiMsg.Go(Shop.Routes.Route.Item(3))) { "Three" }
    button(id: "clock", kind: Button, on_click: UiMsg.ToggleClock) { "Clock" }
    p(id: "route") {
      match s.route {
        Shop.Routes.Route.Home => { "home" },
        Shop.Routes.Route.Item(id) => { text("item " ++ Int.to_text(id)) },
        Shop.Routes.Route.Search(q) => { text("search " ++ q) },
        Shop.Routes.Route.Missing => { "missing" },
      }
    }
    p(id: "item") { text(s.item) }
    p(id: "ticks") { text(Int.to_text(s.ticks)) }
    p(id: "flags") { text(Debug.show(s.online) ++ " " ++ Debug.show(s.wide)) }
    p(id: "keys") { text(s.keys) }
    p(id: "palette") { text(Int.to_text(s.palette)) }
    p(id: "note") { text(s.note) }
    div(class: "tall") { "" }
  }
}
`;

const app = `module Shop.App
realm client

import Core.Array
import Core.Int
import Core.Option
import Shop.Mach
import Shop.Routes
import Std.Ui.Route
import Std.Ui.Router
import Std.Ui.Sub

pub fn needs(s: Shop.Mach.State) -> Array(Int) = match s.route {
  Shop.Routes.Route.Item(id) => if id == 4 { [] } else { [id] },
  Shop.Routes.Route.Home | Shop.Routes.Route.Search(_) | Shop.Routes.Route.Missing => [],
}

LOAD

pub fn subs(s: Shop.Mach.State) -> Array(Std.Ui.Sub.Sub(Shop.Mach.ServerMsg))
= {
  let always = [
    Std.Ui.Sub.online("online", msg: fn(v) => Shop.Mach.ServerMsg.Online(v)),
    Std.Ui.Sub.media("wide", query: "(min-width: 1px)", msg: fn(v) => Shop.Mach.ServerMsg.Wide(v)),
    Std.Ui.Sub.key_down("keys", msg: fn(k) => Shop.Mach.ServerMsg.Key(k.key)),
    Std.Ui.Sub.shortcut("palette", combo: "ctrl+k", msg: Shop.Mach.ServerMsg.Palette),
    Std.Ui.Sub.storage("note", name: "note", msg: fn(t) => Shop.Mach.ServerMsg.Noted(t)),
  ]
  if s.ticking { Array.push(always, value: Std.Ui.Sub.every("clock", ms: 5, msg: fn(t) => Shop.Mach.ServerMsg.Tick(t))) } else { always }
}

pub fn title(s: Shop.Mach.State) -> Text = match s.route {
  Shop.Routes.Route.Home => "Shop",
  Shop.Routes.Route.Item(id) => "Item " ++ Int.to_text(id),
  Shop.Routes.Route.Search(_) => "Search",
  Shop.Routes.Route.Missing => "Not found",
}

-- Divides by zero if id is broken.
fn unless(broken: Int, id: Int) -> Int = if id == broken { 1 / (id - broken) } else { id }

pub fn perform(c: Shop.Mach.Cmd) -> Shop.Mach.ServerMsg = match c { Ping(n) => Shop.Mach.ServerMsg.Loaded(unless(broken: 4, id: n), "ping") }

pub fn on_defect(_info: Text, cmd: Option(Shop.Mach.Cmd), need: Option(Int)) -> Shop.Mach.ServerMsg = match (cmd, need) {
  (Some(Ping(n)), None) => Shop.Mach.ServerMsg.Failed("ping " ++ Int.to_text(n)),
  (None, Some(id)) => Shop.Mach.ServerMsg.Failed("load " ++ Int.to_text(id)),
  (None, None) => Shop.Mach.ServerMsg.Failed("unknown"),
  (Some(Ping(_n)), Some(_id)) => Shop.Mach.ServerMsg.Failed("both"),
}

pub export app Main {
  machine: Shop.Mach.Shop,
  view: Shop.Mach.page,
  perform: perform,
  needs: needs,
  load: load,
  subscriptions: subs,
  route: Std.Ui.Route.app_route(
    codec: Std.Ui.Router.RouteCodec { parse: fn(u) => Shop.Routes.parse(u), print: fn(r: Shop.Routes.Route) => Shop.Routes.print(r) },
    current: fn(s: Shop.Mach.State) => s.route,
    go: fn(r) => Shop.Mach.UiMsg.Go(r),
    title: title,
  ),
  on_defect: on_defect,
}
`;
const withLoad = (load: string) => app.replace("LOAD", load);

const asyncLoad = withLoad(`pub fn load(id: Int) -> Shop.Mach.ServerMsg uses { Async } = {
  Scope.sleep(if id == 1 { 60 } else { 5 }).await
  Shop.Mach.ServerMsg.Loaded(unless(broken: 5, id: id), "ware")
}`);
const syncLoad = withLoad(`pub fn load(id: Int) -> Shop.Mach.ServerMsg = Shop.Mach.ServerMsg.Loaded(unless(broken: 5, id: id), "ware")`);

const shell = (body: string) => `<!doctype html><html><head><title>x</title><style>.tall{height:4000px}</style></head><body><div id="app"></div>${body}</body></html>`;

async function exercise(page: Page, name: string): Promise<void> {
  const text = (id: string) => page.run((i) => document.getElementById(i)?.textContent ?? "", id);
  const click = (id: string) => page.run((i) => document.getElementById(i)?.click(), id);
  const at = () => page.run(() => `${location.pathname}${location.search}${location.hash} ${document.title} ${history.length}`);
  const expect = async (what: string, want: string, got: Promise<string>) => {
    const is = await got;
    check(is === want, `${name}: ${what}: expected ${want}, got ${is}`);
  };

  // A deep link renders its page at once and loads its data.
  await page.open("/items/2?x=1#top");
  await expect("deep link", "item 2", text("route"));
  await page.until(`document.getElementById("item").textContent === "2=ware"`);
  await page.until(`document.getElementById("flags").textContent === "true true"`);
  await expect("deep link title", "Item 2", page.run(() => document.title));
  await expect("deep link address", "/items/2", page.run(() => location.pathname + location.search + location.hash));

  await page.open("/");
  const entries = Number((await at()).split(" ").pop());
  await page.run(() => { (globalThis as unknown as { alive: number }).alive = 1; scrollTo(0, 500); });
  await click("one");
  await expect("link", `/items/1 Item 1 ${entries + 1}`, at());
  await expect("link page", "item 1", text("route"));
  await expect("link scrolls up", "0", page.run(() => String(scrollY)));
  // The slow answer for item 1 must not show on item 2.
  await click("two");
  await page.until(`document.getElementById("item").textContent === "2=ware"`);
  await new Promise((done) => setTimeout(done, 90));
  await expect("late answer", "2=ware", text("item"));
  await click("search");
  await expect("query", `/search?q=a%20b%26c Search ${entries + 3}`, at());
  await expect("query page", "search a b&c", text("route"));
  // `on_defect` learns which command or which `load` failed.
  await click("four");
  await page.until(`document.getElementById("item").textContent === "defect ping 4"`);
  await click("five");
  await page.until(`document.getElementById("item").textContent === "defect load 5"`);
  await page.run(() => history.go(-2));
  await page.until(`location.pathname === "/search"`);
  await click("go");
  await expect("message navigation", `/items/3 Item 3 ${entries + 4}`, at());
  await page.run(() => history.back());
  await page.until(`location.pathname === "/search" && document.getElementById("route").textContent === "search a b&c"`);
  await expect("back keeps the entries", `/search?q=a%20b%26c Search ${entries + 4}`, at());
  await page.run(() => history.go(-3));
  await page.until(`document.getElementById("route").textContent === "home"`);
  await expect("same document", "1", page.run(() => String((globalThis as unknown as { alive?: number }).alive)));

  // Keys, shortcuts and the clock.
  await page.browser.dispatchKeyEvent({ type: "keyDown", key: "x", code: "KeyX", text: "x" });
  await page.browser.dispatchKeyEvent({ type: "keyUp", key: "x", code: "KeyX" });
  await page.browser.dispatchKeyEvent({ type: "keyDown", key: "k", code: "KeyK", modifiers: 2, windowsVirtualKeyCode: 75 });
  await page.browser.dispatchKeyEvent({ type: "keyUp", key: "k", code: "KeyK", modifiers: 2 });
  await expect("keys", "xk", text("keys"));
  await expect("shortcut", "1", text("palette"));
  await click("clock");
  await page.until(`Number(document.getElementById("ticks").textContent) > 2`);
  await click("clock");
  const ticks = await text("ticks");
  await new Promise((done) => setTimeout(done, 40));
  await expect("stopped clock", ticks, text("ticks"));
  await page.run(async () => {
    const frame = document.body.appendChild(document.createElement("iframe"));
    frame.contentWindow!.localStorage.setItem("note", "from a tab");
  });
  await page.until(`document.getElementById("note").textContent === "from a tab"`);
  await page.run(() => localStorage.clear());

  await page.open("/nowhere");
  await expect("unknown page", "missing", text("route"));
  await expect("canonical address", "/missing Not found", at().then((v) => v.replace(/ \d+$/, "")));
  // An address that `parse` refuses belongs to the server.
  await page.open("/");
  await click("file");
  await page.until(`document.body.textContent === "a file"`);
}

const sources = (main: string) => ({ "Shop/Routes.tt": routes, "Shop/Mach.tt": machine, "Shop/App.tt": main });
const linked = build(project(sources(asyncLoad)), "--spa", "--opt", "--no-sourcemap");
const plain = build(project(sources(asyncLoad)), "--spa");
const sync = build(project(sources(syncLoad)), "--spa", "--opt", "--no-sourcemap");
const modules = build(project(sources(asyncLoad)), "--js");

check(readdirSync(linked).filter((f) => f.endsWith(".mjs")).join() === "app.mjs", `one linked file: ${readdirSync(linked)}`);
check(existsSync(join(modules, "_taut_app.mjs")), "the js build ships the app runtime");

for (const [name, dir, entry] of [
  ["linked", linked, `<script type="module" src="/dist/app.mjs"></script>`],
  ["plain", plain, `<script type="module" src="/dist/app.mjs"></script>`],
  ["sync", sync, `<script type="module" src="/dist/app.mjs"></script>`],
  ["modules", modules, `<script type="module">import { Main } from "/dist/Shop.App.mjs"; globalThis.m = Main.mount(document.getElementById("app"));</script>`],
] as const) {
  await withPage({ "/dist/": dir }, (page) => exercise(page, name), (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path.startsWith("/dist/") || path === "/favicon.ico") return false;
    res.writeHead(200, { "content-type": path.startsWith("/files/") ? "text/plain" : "text/html" });
    res.end(path.startsWith("/files/") ? "a file" : shell(entry));
    return true;
  });
}

// `unmount` stops every role.
await withPage({ "/dist/": modules }, async (page) => {
  await page.open("/");
  const after = await page.run(async () => {
    const { Main } = await import("/dist/Shop.App.mjs" as string);
    const root = document.body.appendChild(document.createElement("div"));
    const mounted = Main.mount(root);
    mounted.controller.dispatch({ tag: "ToggleClock" });
    await new Promise((done) => setTimeout(done, 30));
    const ran = mounted.controller.getSnapshot().ticks > 0;
    mounted.unmount();
    const before = mounted.controller.getSnapshot().ticks;
    await new Promise((done) => setTimeout(done, 30));
    return { ran, stopped: mounted.controller.getSnapshot().ticks === before, title: document.title };
  });
  check(after.ran && after.stopped && after.title === "Shop", `unmount: ${JSON.stringify(after)}`);
});

// An app without roles carries nothing of them.
const bare = syncLoad.replace(", need: Option(Int)", "").replace("(cmd, need)", "(cmd, no_need())").replace("pub fn on_defect", "fn no_need() -> Option(Int) = None\n\npub fn on_defect").replace(/\n  needs: needs,\n  load: load,\n  subscriptions: subs,\n  route: [\s\S]*?\n  \),\n/, "\n");
const bareOut = build(project(sources(bare)), "--spa", "--opt", "--no-sourcemap");
check(!/popstate|keydown|attach/.test(readFileSync(join(bareOut, "app.mjs"), "utf8")), "roles cost nothing when unused");

// What the checker refuses.
const codes = (from: string, to: string) => checkCodes(sources(syncLoad.replace(from, to)));
check(checkCodes(sources(syncLoad)).length === 0, `a valid app: ${checkCodes(sources(syncLoad))}`);
check(codes("  load: load,\n", "").length > 0, "needs without load");
check(codes("Shop.Mach.UiMsg.Go(r)", `Shop.Mach.ServerMsg.Failed("")`).includes("InvalidAppDecl"), "a route that sends a server message");
check(codes("Array(Std.Ui.Sub.Sub(Shop.Mach.ServerMsg))", "Array(Std.Ui.Sub.Sub(Int))").length > 0, "a source of another message type");
