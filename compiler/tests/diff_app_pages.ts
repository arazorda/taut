/**
 * Apps that their server renders and the browser takes over, without hand-written JS: the `fullstack`
 * template, `GetRoute.App`, `[build] main`, and the `public/` directory of a browser build.
 */
import { assert, check, ENGINE, mkTmp, parseBin, run, writeFiles } from "./helpers/harness.ts";
import { inChrome, serving } from "./helpers/app_server.ts";
import type { Page } from "./helpers/ui_project.ts";
import { existsSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const bin = parseBin();
const tautc = (...args: string[]) => {
  const r = run(bin, args);
  assert(r.status === 0, `tautc ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout;
};

const text = (page: Page, selector: string) => page.run((s) => document.querySelector(s)?.textContent ?? "", selector);
// Runs before the app, so it can keep what the server rendered.
const early = (html: string, script: string) => html.replace('<script type="module"', `<script>${script}</script>\n  <script type="module"`);

// A package's own JS: what the linker does not read, so it stays a file.
const own = `// not ASCII: é
export const same = (count, { ms } = {}, limit = \`\${1}\`) => (/^\\d+$/.test(limit) ? count : ms)
export function isLate(ms) { return ms > 1.7e12 }
`;
const ownClient = (client: string) => client
  .replace("import ShopApp.Api\n", "import Core.Time\nimport ShopApp.Api\n")
  .replace("import Std.Ui.Route\n", `import Std.Clock\nimport Std.Host.Client\nimport Std.Ui.Route\n`)
  .replace("fn perform(", `foreign npm "../runtime/own.mjs" as Own

@pure_foreign
foreign fn Own.same(
  count: ShopApp.Domain.Count,
) -> ShopApp.Domain.Count

@pure_foreign
foreign fn Own.isLate(
  ms: Int,
) -> Bool

fn checked(
  _ count: ShopApp.Domain.Count,
) -> ShopApp.Domain.Count
  uses { Host }
= {
  let ms = with_layer(Std.Host.Client.LiveClock, fn() => Core.Time.instant_to_ms(t: Std.Clock.Clock.now()))
  if Own.isLate(ms: ms) { Own.same(count: count) } else { 0 }
}

fn perform(`)
  .replace("uses { Async, Write }", "uses { Async, Host, Write }")
  .replace("save_count(count: count)", "save_count(count: checked(count))")
  .replace("title: fn(state) => ShopApp.Routes.title(state.route)),", "title: fn(state) => ShopApp.Routes.title(state.route)) |> Std.Ui.Route.with_language(language: fn(state) => if state.route == ShopApp.Routes.Route.About { \"ar\" } else { \"en-GB\" }),");

// Starts the server of the apps below.
const main = `module Note.Main
realm server
import Core.Option
import Std.HttpServer
pub export fn main() -> Outcome(Std.HttpServer.RunningServer, Text) uses { Host, Async }
= Std.HttpServer.serve_modules(base_dir: "", route_modules: ["Note.Server"], opts: Std.HttpServer.ServeOptions { ..Std.HttpServer.default_serve_options(allowed_origin: ""), static_dir: Some("web"), install_signal_handlers: true }).await
`;

// ---- An app in a module called `App`, whose files must not be taken for the entry `app.mjs` ----
{
  const dir = mkTmp("taut_app_module_");
  writeFiles(dir, {
    "taut.toml": '[package]\nname = "counter"\nversion = "0.1.0"\nedition = "2026"\n\n[build]\nmain = "Main"\n',
    "src/Main.tt": main.replaceAll("Note.", ""),
    "src/Model.tt": "module Model\nrealm shared\npub struct Start { n: Int }\n",
    "src/App.tt": `module App
realm client
import Core.Array
import Core.Int
import Model
pub struct State { n: Int }
pub type Msg = | Inc
fn init(start: Model.Start) -> (State, Array(Never)) = (State { n: start.n }, [])
fn update(s: State, _msg: Msg) -> (State, Array(Never)) = (State { n: s.n + 1 }, [])
fn server(s: State, _m: Never) -> (State, Array(Never)) = (s, [])
machine Counter { state: State, flags: Model.Start, ui_msg: Msg, server_msg: Never, cmd: Never, init: init, on_ui: update, on_server: server }
view screen(s: State) -> View(Msg) content { Flow, Phrasing, Interactive } = {
  button(kind: Button, on_click: Msg.Inc) { text(Int.to_text(s.n)) }
}
fn defect(_e: Text) -> Never = unreachable
pub export app CounterApp { machine: Counter, view: screen, on_defect: defect }
`,
    "src/Server.tt": `module Server
realm server
import Std.HttpServer
import Model
pub export fn taut_get_routes() -> Array(Std.HttpServer.GetRoute) = [Std.HttpServer.GetRoute.App { path: "/", handler: "start", app: "App.CounterApp" }]
pub export fn start(_r: Std.HttpServer.PageRequest) -> Std.HttpServer.AppPage(Model.Start) = Std.HttpServer.AppPage.Show(Model.Start { n: 41 })
`,
  });
  const out = join(dir, "client");
  tautc("build", "--spa", "--opt", "--no-sourcemap", "--out", out, dir);
  const scripts = readdirSync(out).filter((file) => file.endsWith(".mjs"));
  check(scripts.join() === "app.mjs", `an app in App.tt: ${scripts}`);
  const names = Object.keys(await import(pathToFileURL(join(out, "app.mjs")).href)).sort();
  check(names.join() === "appSpec,mountSpa", `an app in App.tt exports: ${names}`);

  tautc("build", "--js", "--no-cache", dir);
  tautc("build", "--spa", "--opt", "--no-sourcemap", "--out", join(dir, "dist/web"), dir);
  await serving(dir, async (url) => {
    await inChrome(url, async (page) => {
      await page.open("/");
      await page.until(`document.querySelector("button")?.textContent === "41" && !document.getElementById("taut-flags")`);
      await page.run(() => document.querySelector("button")!.click());
      await page.until(`document.querySelector("button").textContent === "42"`);
    });
  });

  // A secret in shared code, a script or a public file stops the build, which does not repeat it.
  const withText = (text: string) => readFileSync(join(dir, "src/App.tt"), "utf8").replace("text(Int.to_text(s.n))", `text("${text}" ++ Int.to_text(s.n))`);
  const plain = readFileSync(join(dir, "src/App.tt"), "utf8");
  writeFiles(dir, { ".env": "CRON_TOKEN='hunter2-hunter2'\nPUBLIC_TOKEN=shown-to-everyone\n" });
  for (const [files, found] of [
    [{ "src/App.tt": withText("hunter2-hunter2") }, "the value of `CRON_TOKEN`"],
    [{ "src/App.tt": withText("shown-to-everyone") }, ""],
    [{ "src/App.tt": plain, "public/notes.txt": "sk_live_0123456789abcdef" }, "'public/notes.txt' has a Stripe key"],
    [{ "public/notes.txt": "nothing" }, ""],
  ] as const) {
    writeFiles(dir, files);
    const built = run(bin, ["build", "--spa", "--opt", "--no-sourcemap", "--out", out, dir]);
    const said = `${built.stdout}${built.stderr}`;
    const isRight = found === "" ? built.status === 0 : built.status !== 0 && said.includes("SecretInBrowserFile") && said.includes(found);
    check(isRight && !/hunter2|0123456789/.test(said), `a secret for browsers, ${found || "none"}: ${said}`);
  }

  // JavaScript can start an app with a map.
  writeFiles(dir, {
    "src/Mapped.tt": `module Mapped
realm client
import Core.Array
import Core.Int
import Core.Map
pub struct Start { seen: Map.Map(Text, Int) }
pub struct State { n: Int }
pub type Msg = | Inc
fn init(start: Start) -> (State, Array(Never)) = (State { n: Map.size(start.seen) }, [])
fn update(s: State, _msg: Msg) -> (State, Array(Never)) = (State { n: s.n + 1 }, [])
fn server(s: State, _m: Never) -> (State, Array(Never)) = (s, [])
machine Counter { state: State, flags: Start, ui_msg: Msg, server_msg: Never, cmd: Never, init: init, on_ui: update, on_server: server }
view screen(s: State) -> View(Msg) content { Flow, Phrasing } = { text(Int.to_text(s.n)) }
fn defect(_e: Text) -> Never = unreachable
pub export app MapApp { machine: Counter, view: screen, on_defect: defect }
`,
  });
  tautc("build", "--js", "--no-cache", dir);
  const { MapApp } = await import(pathToFileURL(join(dir, "dist/Mapped.mjs")).href);
  const started = MapApp.createController({ seen: new Map([["a", 1], ["b", 2]]) });
  check(started.getSnapshot().n === 2, `an app that starts with a map: ${JSON.stringify(started.getSnapshot())}`);
  rmSync(join(dir, "src/Mapped.tt"));

  // A widget beside the app is a file of its own, whether or not the app starts with values.
  writeFiles(dir, {
    "src/Extra.tt": `module Extra
realm client
import Core.Array
pub struct State { n: Int }
pub type Msg = | Tap
fn init() -> (State, Array(Never)) = (State { n: 0 }, [])
fn update(s: State, _msg: Msg) -> (State, Array(Never)) = (s, [])
fn server(s: State, _m: Never) -> (State, Array(Never)) = (s, [])
machine Badge { state: State, ui_msg: Msg, server_msg: Never, cmd: Never, init: init, on_ui: update, on_server: server }
view shown(_s: State) -> View(Msg) content { Flow, Phrasing } = { span() { text("badge") } }
fn defect(_e: Text) -> Never = unreachable
pub app BadgeApp { machine: Badge, view: shown, on_defect: defect }
pub export widget ExtraBadge { tag: "extra-badge", app: BadgeApp }
`,
  });
  for (const starts of ["with", "without"]) {
    if (starts === "without") {
      writeFiles(dir, {
        "src/App.tt": readFileSync(join(dir, "src/App.tt"), "utf8").replace("init(start: Model.Start)", "init()").replace("start.n", "1").replace("flags: Model.Start, ", "").replace(/import Model\n/g, ""),
        "src/Server.tt": readFileSync(join(dir, "src/Server.tt"), "utf8").replace(/Model\.Start \{.*\}\)/, "())").replace("AppPage(Model.Start)", "AppPage(Unit)").replace(/import Model\n/g, ""),
      });
    }
    tautc("build", "--spa", "--opt", "--no-sourcemap", "--out", out, dir);
    check(existsSync(join(out, "Extra.mjs")) && readFileSync(join(out, "Extra.mjs"), "utf8").includes("extra-badge"), `a widget beside an app ${starts} start values: ${readdirSync(out)}`);
  }
}

// ---- Views marked `@lazy`: their code is a file of its own ----
{
  const dir = mkTmp("taut_lazy_views_");
  // `?save` keeps the browser from loading the other views ahead of time.
  const before = `sessionStorage.opened = Number(sessionStorage.opened ?? 0) + 1;
    if (location.search === "?save") Object.defineProperty(navigator, "connection", { value: { saveData: true } });
    globalThis.served = document.getElementById("figures");
    if (location.search === "?tap") for (const at of ["more", "more"]) document.getElementById(at).click();`;
  writeFiles(dir, {
    "taut.toml": '[package]\nname = "lazy"\nversion = "0.1.0"\n\n[build]\nmain = "Main"\n',
    "index.html": early('<!doctype html><head><title>lazy</title></head><body><main id="app"></main><script type="module" src="./dist/app.mjs"></script></body>', before),
    "src/Main.tt": main.replaceAll("Note.", ""),
    "src/Model.tt": `module Model
realm shared
import Core.Int
pub type At = | Home | Figures | Notes
pub struct Start { at: At, n: Int }
pub type Msg = | Go(At) | Inc
pub fn shown(_ n: Int) -> Text = "shown " ++ Int.to_text(n)
`,
    // Both views need it and the app does not: it has a file of its own.
    "src/Story.tt": `module Story
realm shared
pub fn story(_ n: Int) -> Text = if n > 1_000 { "${"only views tell this ".repeat(250)}" } else { "" }
`,
    "src/Figures.tt": `module Figures
realm shared
import Core.Array
import Core.Int
import Model
import Notes
import Story
let widths: Array(Int) = [3, 5, 8]
fn only_here(_ n: Int) -> Text = "only the figures need this " ++ Int.to_text(n)
@lazy
pub view figures(n: Int, title: Text) -> View(Model.Msg) content { Flow, Phrasing, Interactive } = {
  div(id: "figures") {
    strong() { text(title ++ Story.story(n)) }
    if n > 0 { i_list(n: n) }
    button(kind: Button, id: "more", on_click: Model.Msg.Inc) { text(Model.shown(n)) }
    Notes.notes(n: n)
  }
}
view i_list(n: Int) -> View(Model.Msg) content { Flow, Phrasing } = {
  for width in widths key width { span() { text(only_here(width * n)) } }
}
`,
    "src/Notes.tt": `module Notes
realm shared
import Core.Int
import Model
import Story
@lazy
pub view notes(n: Int) -> View(Model.Msg) content { Flow, Phrasing } = {
  em(id: "notes") { text("only the notes need this " ++ Model.shown(n) ++ Story.story(n)) }
}
`,
    "src/Client.tt": `module Client
realm client
import Core.Array
import Core.Int
import Figures
import Model
import Notes
pub struct State { at: Model.At, n: Int }
fn init(start: Model.Start) -> (State, Array(Never)) = (State { at: start.at, n: start.n }, [])
fn update(s: State, msg: Model.Msg) -> (State, Array(Never)) = match msg {
  Model.Msg.Go(at) => (State { ..s, at: at }, []),
  Model.Msg.Inc => (State { ..s, n: s.n + 1 }, []),
}
fn server(s: State, _m: Never) -> (State, Array(Never)) = (s, [])
machine Pages { state: State, flags: Model.Start, ui_msg: Model.Msg, server_msg: Never, cmd: Never, init: init, on_ui: update, on_server: server }
view screen(s: State) -> View(Model.Msg) content { Flow, Phrasing, Interactive } = {
  button(kind: Button, id: "home", on_click: Model.Msg.Go(Model.At.Home)) { text("home") }
  button(kind: Button, id: "go", on_click: Model.Msg.Go(Model.At.Figures)) { text("figures") }
  button(kind: Button, id: "inc", on_click: Model.Msg.Inc) { text(Int.to_text(s.n)) }
  match s.at {
    Model.At.Home => p(id: "at-home") { text(Model.shown(s.n)) },
    Model.At.Figures => Figures.figures(n: s.n, title: "Figures"),
    Model.At.Notes => Notes.notes(n: s.n),
  }
  p(id: "end") { text("end") }
}
fn defect(_e: Text) -> Never = unreachable
pub export app Main { machine: Pages, view: screen, on_defect: defect }
`,
    "src/Server.tt": `module Server
realm server
import Std.HttpServer
import Model
pub export fn taut_get_routes() -> Array(Std.HttpServer.GetRoute) = [
  Std.HttpServer.GetRoute.App { path: "/", handler: "home", app: "Client.Main" },
  Std.HttpServer.GetRoute.App { path: "/figures", handler: "figures", app: "Client.Main" },
]
pub export fn home(_r: Std.HttpServer.PageRequest) -> Std.HttpServer.AppPage(Model.Start) = Std.HttpServer.AppPage.Show(Model.Start { at: Model.At.Home, n: 1 })
pub export fn figures(_r: Std.HttpServer.PageRequest) -> Std.HttpServer.AppPage(Model.Start) = Std.HttpServer.AppPage.Show(Model.Start { at: Model.At.Figures, n: 1 })
`,
  });
  const out = join(dir, "dist/web");
  tautc("build", "--js", "--no-cache", dir);
  tautc("build", "--spa", "--opt", "--no-sourcemap", "--out", out, dir);
  const views = JSON.parse(readFileSync(join(out, "spa_manifest.json"), "utf8")).files.filter((f: { views?: string[] }) => f.views) as { path: string; views: string[] }[];
  const fileOf = (view: string) => views.find((f) => f.views.join("+") === view)!.path;
  check(views.map((f) => f.views.join("+")).sort().join() === "Figures.figures,Notes.notes,Notes.notes+Figures.figures", `a file for each lazy view and one for both: ${JSON.stringify(views)}`);
  const code = (path: string) => readFileSync(join(out, path), "utf8");
  for (const [only, view] of [["only the figures need this", "Figures.figures"], ["only the notes need this", "Notes.notes"], ["only views tell this", "Notes.notes+Figures.figures"]] as const) {
    const having = ["app.mjs", ...views.map((f) => f.path)].filter((path) => code(path).includes(only));
    check(having.join() === fileOf(view), `the code of ${view} is in ${having}`);
  }
  check(["app.mjs", ...views.map((f) => f.path)].filter((path) => code(path).includes('"shown "')).join() === "app.mjs", "what two files need is in the main one");

  const served = '<div id="figures"><strong>Figures</strong>';
  const grown = `document.getElementById("figures")?.textContent === "Figures" + [6, 10, 16].map((n) => "only the figures need this " + n).join("") + "shown 2only the notes need this shown 2"`;
  await serving(dir, async (url) => {
    const html = await (await fetch(`${url}/figures`)).text();
    check(html.includes(served) && html.includes('data-views="Figures.figures Notes.notes"'), `the page names its lazy views: ${html}`);
    for (const { path } of views) check(new RegExp(`<script type="module" src="/_taut/build/[0-9a-f]{16}/${path}"></script>[^]*/app\\.mjs`).test(html), `the page runs ${path} before the app: ${html}`);
    check(!/view-|data-views/.test(await (await fetch(`${url}/`)).text()), "a page without a lazy view names none");

    await inChrome(url, async (page) => {
      // Two taps on one button before the app runs count as one.
      await page.open("/figures?tap");
      check(await page.run<[string], boolean>((is) => (0, eval)(is), grown), `an early tap: ${await text(page, "#app")}`);
      await page.run(() => document.getElementById("more")!.click());
      check((await text(page, "#more")) === "shown 3", "a later tap counts once");

      await page.open("/figures");
      // The app runs by the time that the page is loaded.
      await page.run(() => document.getElementById("more")!.click());
      check(await page.run<[string], boolean>((is) => (0, eval)(is), grown), `a click right after the page: ${await text(page, "#app")}`);
      check(await page.run(() => (globalThis as unknown as { served: Element }).served === document.getElementById("figures")), "the browser takes over what the server rendered");

      // The rest is loaded ahead of time, so the view is there at once.
      await page.open("/");
      const loaded = (path: string) => `performance.getEntriesByType("resource").some((r) => r.name.endsWith("${path}"))`;
      for (const { path } of views) await page.until(loaded(path));
      await page.run(() => document.getElementById("inc")!.click());
      await page.until(`(document.getElementById("home").click(), document.getElementById("go").click(), ${grown})`);

      // It comes when it is asked for, with the state of that moment, and leaves without a trace.
      await page.open("/?save");
      await page.until(`!document.getElementById("taut-flags")`);
      check(!(await page.run((path) => performance.getEntriesByType("resource").some((r) => r.name.endsWith(path)), fileOf("Figures.figures"))), "nothing is loaded ahead of time to save data");
      await page.run(() => { for (const id of ["go", "inc"]) document.getElementById(id)!.click(); });
      await page.until(grown);
      check(await page.run(() => document.getElementById("figures")!.nextElementSibling?.id === "end"), "a view that came late is in its place");
      await page.run(() => document.getElementById("more")!.click());
      check((await text(page, "#more")) === "shown 3", "a view that came late is alive");
      await page.run(() => document.getElementById("home")!.click());
      check((await text(page, "#app")) === "homefigures3shown 3end", `the view is gone: ${await text(page, "#app")}`);
      await page.open("/?save");
      await page.until(`!document.getElementById("taut-flags")`);
      await page.run(() => { for (const id of ["go", "home"]) document.getElementById(id)!.click(); });
      await page.until(loaded(fileOf("Figures.figures")));
      await page.run(() => new Promise((done) => setTimeout(done, 100)));
      check((await text(page, "#app")) === "homefigures1shown 1end", `a view that is not wanted any more stays away: ${await text(page, "#app")}`);
    });
    // The file of a replaced build is gone: the page is loaded again, once.
    await inChrome(url, async (page) => {
      await page.open("/?save");
      await page.until(`!document.getElementById("taut-flags")`);
      const opened = Number(await page.run(() => sessionStorage.opened));
      for (const { path } of views) rmSync(join(out, path));
      await page.run(() => document.getElementById("go")!.click());
      await page.until(`Number(sessionStorage.opened) === ${opened + 1} && !document.getElementById("taut-flags")`);
      await page.run(() => document.getElementById("go")!.click());
      await page.run(() => new Promise((done) => setTimeout(done, 300)));
      check(Number(await page.run(() => sessionStorage.opened)) === opened + 1, "the page is not loaded again and again");
      await page.run(() => document.getElementById("home")!.click());
      check((await text(page, "#at-home")) === "shown 1", "the rest of the app goes on");
    }, /Failed to fetch dynamically imported module|404/);
  });

  // Without linking, the views are part of their modules.
  rmSync(out, { recursive: true });
  tautc("build", "--spa", "--no-opt", "--out", out, dir);
  check(!readdirSync(out).some((file) => file.startsWith("view-")), "only a linked build has files for views");
  await serving(dir, async (url) => {
    await inChrome(url, async (page) => {
      await page.open("/figures");
      // The app runs by the time that the page is loaded.
      await page.run(() => document.getElementById("more")!.click());
      check(await page.run<[string], boolean>((is) => (0, eval)(is), grown), `a click right after the page: ${await text(page, "#app")}`);
    });
  });
  // Other JS can import this app's module, so its modules stay files. The build says so, because the views then load with the app.
  const built = (...args: string[]) => run(bin, ["build", "--spa", "--out", out, ...args, dir]);
  check(!built("--opt", "--no-sourcemap").stderr.includes("note:"), "a linked build has nothing to say");
  writeFiles(dir, { "src/Client.tt": readFileSync(join(dir, "src/Client.tt"), "utf8") + "pub export fn twice(n: Int) -> Int = n * 2\n" });
  const apart = built("--opt", "--no-sourcemap");
  check(apart.status === 0 && /note: this build is not one script.*`@lazy` has no effect/.test(apart.stderr), `a build in several files: ${apart.stderr}`);
  check(!built("--no-opt").stderr.includes("note:"), "a build for development is never one script");
}

// ---- The template ----
{
  const dir = mkTmp("taut_fullstack_");
  tautc("init", dir, "--template", "fullstack", "--name", "shop-app");
  check(!readdirSync(dir).some((file) => file.endsWith("js")), `no JS in the template: ${readdirSync(dir)}`);
  tautc("check", dir);
  tautc("lock", dir);
  tautc("verify", "--ci", dir);
  const index = readFileSync(join(dir, "index.html"), "utf8");
  writeFiles(dir, { "index.html": early(index, 'globalThis.served = document.querySelector("main"); if (sessionStorage.mark) document.querySelector("h1").firstChild.data += "*"') });
  tautc("build", "--js", "--no-cache", dir);

  for (const [name, flags, files] of [["linked", ["--opt", "--no-sourcemap"], "app.mjs"], ["separate files", ["--no-opt"], ""], ["with its own script", ["--opt", "--no-sourcemap"], "app.mjs,runtime/own.mjs"]] as const) {
    const client = join(dir, "dist/client");
    if (name === "with its own script") {
      const at = join(dir, "src/ShopApp/Client.tt");
      writeFiles(dir, { "src/ShopApp/Client.tt": ownClient(readFileSync(at, "utf8")), "src/runtime/own.mjs": own });
      tautc("build", "--js", "--no-cache", dir);
    }
    tautc("build", "--spa", ...flags, "--out", client, dir);
    const scripts = (readdirSync(client, { recursive: true }) as string[]).filter((file) => file.endsWith(".mjs")).sort();
    check(files === "" ? scripts.length > 2 : scripts.join() === files, `${name}: ${scripts}`);
    // What JS callers may read of the state is not part of an app that has none.
    const copies = (file: string) => /constructor: ?\{ ?value:/.test(readFileSync(join(dir, file), "utf8"));
    check(copies("dist/ShopApp.Client.mjs") && (files === "" || !copies("dist/client/app.mjs")), `${name}: copies of the state for JS callers`);

    await serving(dir, async (url, log) => {
      const home = await fetch(url);
      const html = await home.text();
      check(home.status === 200 && html.includes("<h1>Count: 3</h1>") && html.includes("<title>Counter</title>"), `${name}: first page: ${html}`);
      check(html.includes('<script type="application/json" id="taut-flags" data-address="/">{"count":3}</script>'), `${name}: start values: ${html}`);
      const about = await (await fetch(`${url}/about`)).text();
      check(about.includes("<h1>About</h1>") && about.includes("<title>About</title>") && !about.includes("Count:"), `${name}: second page: ${about}`);
      const tags = [html, about].map((page) => /<html[^>]*>/.exec(page)![0]);
      const wanted = files === "app.mjs,runtime/own.mjs" ? ['<html lang="en-GB" dir="ltr">', '<html lang="ar" dir="rtl">'] : ['<html lang="en">', '<html lang="en">'];
      check(tags.join() === wanted.join(), `${name}: the language of the pages: ${tags}`);
      const missing = await fetch(`${url}/a/b`);
      check(missing.status === 404 && (await missing.text()).includes("<h1>Not found</h1>"), `${name}: unknown page: ${missing.status}`);
      const css = await fetch(`${url}/styles.css`);
      check(css.status === 200 && (css.headers.get("content-type") ?? "").startsWith("text/css"), `${name}: css: ${css.status}`);
      // The page names its files at an address of this build, so browsers can keep them. A build for development has no digests.
      const [, build = ""] = /<link rel="stylesheet" href="(\/_taut\/build\/[0-9a-f]{16}\/)styles\.css"/.exec(html) ?? [];
      const ahead = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((found) => found[1]);
      const lifetime = async (path: string) => {
        const answer = await fetch(url + path);
        await answer.arrayBuffer();
        return `${answer.status} ${answer.headers.get("cache-control")}`;
      };
      check((await lifetime("/styles.css")) === "200 no-cache", `${name}: the plain address: ${await lifetime("/styles.css")}`);
      if (files === "") {
        check(html.includes('src="/app.mjs"') && build + ahead === "", `${name}: plain addresses: ${html}`);
      } else {
        check(build !== "" && html.includes(`<script type="module" src="${build}app.mjs">`), `${name}: files of this build: ${html}`);
        check(ahead.join() === (files === "app.mjs" ? "" : `${build}runtime/own.mjs`), `${name}: scripts to load ahead: ${ahead}`);
        for (const path of [`${build}styles.css`, `${build}app.mjs`, ...ahead]) {
          check((await lifetime(path)) === "200 public, max-age=31536000, immutable", `${name}: ${path}: ${await lifetime(path)}`);
        }
        const older = build.replace(/[0-9a-f]{16}/, "0".repeat(16));
        check((await lifetime(`${older}styles.css`)) === "200 no-cache", `${name}: a page of an older build: ${await lifetime(`${older}styles.css`)}`);
        check((await lifetime(`${build}..%2f..%2fstart.mjs`)).startsWith("403"), `${name}: a way out of the directory`);
        for (const path of [`${build}nothing.css`, "/_taut/build/", "/_taut/build/x/styles.css"]) {
          check((await lifetime(path)).startsWith("404"), `${name}: ${path}: ${await lifetime(path)}`);
        }
        // A file that changes without a build must not be kept.
        const sheet = join(client, "styles.css");
        const before = readFileSync(sheet);
        writeFileSync(sheet, "main { color: red }");
        check((await lifetime(`${build}styles.css`)) === "200 no-cache", `${name}: a changed file: ${await lifetime(`${build}styles.css`)}`);
        writeFileSync(sheet, before);
      }
      check((await fetch(`${url}/index.html`)).status === 404, `${name}: the empty page is not served`);
      check((await fetch(url, { method: "POST" })).status === 404, `${name}: POST to a page`);
      const rpc = (args: unknown, headers: Record<string, string>) =>
        fetch(`${url}/_taut/rpc/ShopApp.Api/save_count`, { method: "POST", headers, body: JSON.stringify({ fn: "ShopApp.Api.save_count", args }) });
      const json = { "content-type": "application/json" };
      check((await rpc({ count: -1 }, json)).status === 400, `${name}: the remote function checks its input`);
      check((await rpc({ count: 1 }, { "content-type": "text/plain" })).status === 415, `${name}: a form of another site cannot call it`);
      check((await rpc({ count: 1 }, { ...json, cookie: "a=b", origin: "https://evil.test" })).status === 403, `${name}: nor can its script`);

      await inChrome(url, async (page) => {
        await page.open("/");
        const isSame = () => page.run(() => document.querySelector("main") === (globalThis as unknown as { served: Element }).served);
        const button = (label: string) => page.run((l) => [...document.querySelectorAll("button")].find((b) => b.textContent === l)?.click(), label);
        await page.until(`getComputedStyle(document.querySelector(".controls")).display === "flex"`);
        const loaded = await page.run(() => performance.getEntriesByType("resource").map((entry) => new URL(entry.name).pathname));
        const code = loaded.filter((path) => /\.(mjs|css)$/.test(path));
        check(code.every((path) => path.startsWith(build)) && new Set(code).size === code.length, `${name}: every file once: ${code}`);
        await button("+");
        check((await text(page, "h1")) === "Count: 4", `${name}: the app is live: ${await text(page, "h1")}`);
        check(await isSame(), `${name}: the served elements stay`);
        check(await page.run(() => document.getElementById("taut-flags") === null), `${name}: the start values leave the page once the app has read them`);
        await button("Save");
        await page.until(`document.querySelector("[role=status]").textContent === "saved 4"`);
        await page.run(() => document.querySelector<HTMLElement>('nav a[href="/about"]')?.click());
        check((await text(page, "h1")) === "About", `${name}: a link changes the page: ${await text(page, "h1")}`);
        check((await page.run(() => `${location.pathname} ${document.title}`)) === "/about About", `${name}: address and title`);
        check(await isSame(), `${name}: without a reload`);
        check((await page.run(() => document.documentElement.outerHTML.split(">")[0] + ">")) === wanted[1], `${name}: the language follows`);
        await page.open("/about");
        check((await text(page, "h1")) === "About" && (await isSame()), `${name}: a deep link is taken over too`);
        await page.run(() => document.querySelector<HTMLElement>('nav a[href="/"]')?.click());
        check((await text(page, "h1")) === "Count: 3", `${name}: and goes on: ${await text(page, "h1")}`);
        // The server rendered these very values, so the app does not work the text out again. With a fragment, which the
        // server does not get to see, it does.
        const heading = async (path: string) => {
          await page.open("/about");
          await page.run(() => sessionStorage.setItem("mark", "1"));
          await page.open(path);
          await page.run(() => sessionStorage.removeItem("mark"));
          return text(page, "h1");
        };
        const headings = `${await heading("/")}, ${await heading("/#x")}`;
        check(headings === (files === "" ? "Count: 3, Count: 3" : "Count: 3*, Count: 3"), `${name}: texts at the takeover: ${headings}`);
      });
      check(!log().includes("Defect"), `${name}: server log: ${log()}`);
    });
  }

  // A script of the project that imports another one cannot be joined with the app.
  writeFiles(dir, { "src/runtime/own.mjs": `import { limit } from "./limit.mjs";\n${own}export const most = limit;\n`, "src/runtime/limit.mjs": "export const limit = 9;\n" });
  const apart = run(bin, ["build", "--spa", "--opt", "--no-sourcemap", "--out", join(dir, "dist/apart"), dir]);
  check(apart.status === 0 && apart.stderr.includes("note: this build is not one script, so the app starts later: 'runtime/own.mjs' imports other scripts."), `a build in several files: ${apart.stdout}${apart.stderr}`);

  const noPort = run(process.execPath, [join(dir, "dist/start.mjs")], { env: { ...process.env, PORT: "high" } });
  check(noPort.status === 1 && noPort.stderr.includes("PORT is not a number"), `a bad PORT: ${noPort.status} ${noPort.stderr}`);
}

// ---- Start values, answers and what the user typed before the script ran ----
const shared = `module Note.Page
realm shared

import Core.Array
import Core.Int
import Core.Option

pub type Mood = | Calm | Loud(Int)
pub struct Start { text: Text, mood: Mood, tag: Option(Text), marks: Array(Int) }
pub struct State { text: Text, mood: Mood, tag: Option(Text), marks: Array(Int), edits: Int, size: Text, sent: Int }
pub type Msg = | Edit(Text) | Mark(Bool) | Size(Text) | Send

pub fn init(start: Start) -> (State, Array(Never))
= (State { text: start.text, mood: start.mood, tag: start.tag, marks: start.marks, edits: 0, size: "s", sent: 0 }, [])
pub fn on_ui(s: State, msg: Msg) -> (State, Array(Never)) = match msg {
  Msg.Edit(text) => (State { ..s, text: text, edits: s.edits + 1 }, []),
  Msg.Mark(on) => (State { ..s, mood: if on { Mood.Loud(9) } else { Mood.Calm }, edits: s.edits + 1 }, []),
  Msg.Size(size) => (State { ..s, size: size }, []),
  Msg.Send => (State { ..s, sent: s.sent + 1 }, []),
}
pub machine Notes { state: State, flags: Start, ui_msg: Msg, server_msg: Never, cmd: Never, init: init, on_ui: on_ui }

pub view page(s: State) -> View(Msg) content { Flow, Phrasing, Interactive, Form, Label } = {
  input(id: "text", aria_label: "text", value: s.text, on_input: Msg.Edit)
  input(id: "mark", aria_label: "mark", kind: "checkbox", checked: s.mood != Mood.Calm, on_checked_change: Msg.Mark)
  form(id: "form", on_submit: Msg.Send) {
    select(id: "size", aria_label: "size", on_change: Msg.Size) {
      for c in ["s", "m", "l"] key c { option(value: c, selected: c == s.size) { text(c) } }
    }
    select(id: "plain", aria_label: "plain", on_change: Msg.Size) { option(value: "x") { "x" } option(value: "y") { "y" } }
    button(id: "send", kind: Submit) { "send" }
  }
  p(id: "form-out") { text(s.size ++ "|" ++ Int.to_text(s.sent)) }
  p(id: "out") {
    text(s.text ++ "|" ++ Debug.show(s.mood) ++ "|" ++ Debug.show(s.tag) ++ "|" ++ Debug.show(s.marks) ++ "|" ++ Debug.show(s.edits))
  }
}
`;
const client = `module Note.Client
realm client
import Note.Page
fn on_defect(_info: Text) -> Unit = ()
pub export app Main { machine: Note.Page.Notes, view: Note.Page.page, on_defect: on_defect }
`;
const server = (path: string) => `module Note.Server
realm server
import Core.Array
import Core.Option
import Core.Text
import Note.Page
import Std.HttpServer

pub export fn taut_get_routes() -> Array(Std.HttpServer.GetRoute) = [
  Std.HttpServer.GetRoute.App { path: "${path}", handler: "note", app: "Note.Client.Main" },
  Std.HttpServer.GetRoute.Raw { path: "/whoami", handler: "whoami" },
  Std.HttpServer.GetRoute.Raw { path: "/language", handler: "language" },
  Std.HttpServer.GetRoute.Raw { path: "/sent", handler: "sent" },
  Std.HttpServer.GetRoute.Raw { path: "/long", handler: "long" },
]

fn named(_ fields: Array(Std.HttpServer.Field), name: Text) -> Text
= Array.fold(fields, init: "", step: fn(found, field) => if field.name == name { field.value } else { found })

pub export fn whoami(r: Std.HttpServer.PageRequest) -> Std.HttpServer.TextResponse
= Std.HttpServer.TextResponse { status: 200, headers: [], body: named(r.cookies, name: "user") }

pub export fn sent(r: Std.HttpServer.PageRequest) -> Std.HttpServer.TextResponse
= Std.HttpServer.TextResponse { status: 200, headers: [], body: named(r.headers, name: "x-note") ++ named(r.headers, name: "cookie") }

pub export fn long(_r: Std.HttpServer.PageRequest) -> Std.HttpServer.TextResponse
= Std.HttpServer.TextResponse { status: 200, headers: [Std.HttpServer.Field { name: "Content-Type", value: "text/csv; charset=utf-8" }], body: Text.repeat("Zürich,1\\n", 500) }

pub export fn language(r: Std.HttpServer.PageRequest) -> Std.HttpServer.TextResponse
= Std.HttpServer.TextResponse { status: 200, headers: [], body: Text.join(r.languages, ",") ++ " " ++ Std.HttpServer.best_language(r.languages, offered: ["en-US", "de-DE", "pt-BR", "pt", "zh-CN", "zh-TW"], default: "en-US") }

pub export fn note(r: Std.HttpServer.PageRequest) -> Std.HttpServer.AppPage(Note.Page.Start) = {
  let id = named(r.params, name: "id")
  let start = Note.Page.Start { text: "</script><b>&\\u{2028}" ++ id, mood: Note.Page.Mood.Loud(2), tag: Some("t"), marks: [1, 2] }
  if id == "old" {
    Std.HttpServer.AppPage.Redirect("/notes/n\\u{eb}w x")
  } else if id == "none" {
    Std.HttpServer.AppPage.Missing(Note.Page.Start { ..start, tag: None })
  } else {
    Std.HttpServer.AppPage.Show(start)
  }
}
`;
const notes = (extra: Record<string, string> = {}, path = "/notes/{id}") => {
  const dir = mkTmp("taut_notes_");
  writeFiles(dir, {
    "taut.toml": '[package]\nname = "note"\nversion = "0.1.0"\n\n[build]\nmain = "Note.Main"\n',
    "src/Note/Page.tt": shared, "src/Note/Client.tt": client, "src/Note/Server.tt": server(path), "src/Note/Main.tt": main,
    ...extra,
  });
  return dir;
};
{
  const typed = `const typed = document.getElementById("text"); typed.value = "typed early"; document.getElementById("mark").click(); document.getElementById("size").value = "l"; document.getElementById("send").click()`;
  const dir = notes({
    "index.html": early('<!doctype html><title>notes</title><body><main class="wide" id="app"></main><script type="module" src="./dist/app.mjs"></script></body>',
      `if (location.search) { ${typed} }`),
    "public/robots.txt": "User-agent: *\n",
    "public/img/deep/dot.png": "\x89PNG not really",
    "public/.well-known/id": "1",
  });
  const out = join(dir, "dist/web");
  tautc("build", "--js", "--no-cache", dir);
  tautc("build", "--spa", "--opt", "--no-sourcemap", "--out", out, dir);
  const manifest = JSON.parse(readFileSync(join(out, "spa_manifest.json"), "utf8")) as { files: { path: string; kind: string }[] };
  const assets = manifest.files.filter((f) => f.kind === "asset").map((f) => f.path);
  check(assets.join() === ".well-known/id,img/deep/dot.png,robots.txt", `assets: ${assets}`);
  check(readFileSync(join(out, "img/deep/dot.png"), "utf8") === "\x89PNG not really", "an asset keeps its bytes");
  check(readFileSync(join(out, "index.html"), "utf8").includes('src="/app.mjs"'), "the page finds its script from every address");

  await serving(dir, async (url) => {
    const html = await (await fetch(`${url}/notes/7`)).text();
    check(html.includes('<title>notes</title>'), `an app without a route keeps the title: ${html}`);
    check(!html.includes("</script><b>") && html.includes('\\u003c/script\\u003e'), `start values cannot end their script: ${html}`);
    const missing = await fetch(`${url}/notes/none`);
    check(missing.status === 404, `Missing: ${missing.status}`);
    const moved = await fetch(`${url}/notes/old`, { redirect: "manual" });
    check(moved.status === 303 && moved.headers.get("location") === "/notes/n%C3%ABw%20x", `Redirect: ${moved.status} ${moved.headers.get("location")}`);
    check((await (await fetch(`${url}/whoami`, { headers: { cookie: "a=1; user=ana" } })).text()) === "ana", "cookies reach a handler");
    for (const [asked, answer] of [
      ["de-AT;q=0.5, *, fr ;q=0.9", "fr,de-AT de-DE"], ["pt-PT", "pt-PT pt"], ["PT-br,en", "PT-br,en pt-BR"], ["zh-HK", "zh-HK zh-TW"], ["zh-Hans,zh", "zh-Hans,zh zh-CN"],
      ["nl,en;q=0", "nl en-US"], ["<x>,,;q=1", " en-US"],
    ]) {
      const got = await (await fetch(`${url}/language`, { headers: { "accept-language": asked } })).text();
      check(got === answer, `accept-language ${asked}: ${got}`);
    }
    check((await (await fetch(`${url}/sent`, { headers: { "X-Note": "hi", cookie: "a=1" } })).text()) === "hi", "headers reach a handler, and the cookies do not come twice");
    for (const [asked, given] of [["gzip, br", "br"], ["gzip", "gzip"], ["identity", null], ["br;q=0, *;q=0.1", "gzip"]] as const) {
      const long = await fetch(`${url}/long`, { headers: { "accept-encoding": asked } });
      const isSame = (await long.text()) === "Zürich,1\n".repeat(500);
      check(isSame && long.headers.get("content-encoding") === given && long.headers.get("vary") === "Accept-Encoding", `accept-encoding ${asked}: ${long.headers.get("content-encoding")}`);
    }
    check((await fetch(`${url}/language`, { headers: { "accept-encoding": "br" } })).headers.get("content-encoding") === null, "a short answer stays as it is");
    check((await fetch(`${url}/nowhere`)).status === 404, "an address without a route");

    await inChrome(url, async (page) => {
      await page.open("/notes/7");
      const served = `</script><b>&\u20287|Loud(2)|Some("t")|[1,2]|0`;
      check((await text(page, "#out")) === served, `start values arrive: ${await text(page, "#out")}`);
      check((await text(page, "#form-out")) === "s|0", `no choice was made: ${await text(page, "#form-out")}`);
      await page.run(() => document.querySelector<HTMLButtonElement>("#send")!.click());
      check((await text(page, "#form-out")) === "s|1", `a form is sent to the app: ${await text(page, "#form-out")}`);
      await page.open("/notes/7?typed");
      await page.until(`document.getElementById("out").textContent.startsWith("typed early|Calm|")`);
      check((await page.run(() => document.querySelector<HTMLInputElement>("#text")!.value)) === "typed early", "typed text stays");
      check((await text(page, "#form-out")) === "l|1", `a choice made early stays, and the form is sent: ${await text(page, "#form-out")}`);
      check(await page.run(() => !document.querySelector<HTMLInputElement>("#mark")!.checked), "a box ticked early is not ticked twice");
      check((await page.run(() => location.search)) === "?typed", "an early submit does not load the page again");
    });
  });

  // A page that the browser cannot start from is refused when the server starts.
  for (const [what, files, message] of [
    ["an app that does not exist", { "src/Note/Server.tt": server("/").replace("Client.Main", "Client.Other") }, "'Note.Client.Other' is not an exported app"],
    ["a wildcard inside a path", { "src/Note/Server.tt": server("/*/x") }, "Invalid Std.HttpServer.GetRoute"],
    ["no browser build", { "src/Note/Main.tt": main.replace('"web"', '"nope"') }, "needs the browser build of 'Note.Client.Main'"],
    ["no static directory", { "src/Note/Main.tt": main.replace('Some("web")', "None") }, "needs 'static_dir'"],
  ] as const) {
    writeFiles(dir, files);
    tautc("build", "--js", "--no-cache", dir);
    const r = run(process.execPath, [join(dir, "dist/start.mjs")], { timeout: 20_000 });
    check(r.status === 1 && r.stderr.includes(message), `${what} (${ENGINE}): ${r.status} ${r.stderr}`);
    writeFiles(dir, { "src/Note/Server.tt": server("/notes/{id}"), "src/Note/Main.tt": main });
  }
}

// ---- Refused builds ----
{
  const spa = (dir: string) => run(bin, ["build", "--spa", "--json", "--out", join(dir, "web"), dir]);
  const clash = JSON.parse(spa(notes({ "public/APP.mjs": "" })).stdout) as { error: string };
  check(clash.error === "SpaAssetCollision", `an asset over app.mjs: ${clash.error}`);
  const page = spa(notes({ "public/index.html": "" }));
  check(page.status === 1 && page.stdout.includes("beside 'public/'"), `index.html in public: ${page.stdout}`);
  const linked = notes({ "public/a.txt": "" });
  symlinkSync("/etc/hostname", join(linked, "public/host"));
  check((JSON.parse(spa(linked).stdout) as { error: string }).error === "SpaAssetKind", "a link out of public/");
  check(!existsSync(join(linked, "web/host")), "the link's target is not published");

  const noMain = notes({ "src/Note/Main.tt": "module Note.Main\nrealm server\npub export fn start() -> Int = 1\n" });
  const r = run(bin, ["build", "--js", "--no-cache", noMain]);
  check(r.status === 1 && r.stderr.includes("pub export fn main()"), `a main module without main: ${r.status} ${r.stderr}`);
}
