/**
 * Apps that their server renders and the browser takes over, without hand-written JS: the `fullstack`
 * template, `GetRoute.App`, `[build] main`, and the `public/` directory of a browser build.
 */
import { assert, check, ENGINE, mkTmp, parseBin, run, writeFiles } from "./helpers/harness.ts";
import { inChrome, serving } from "./helpers/app_server.ts";
import type { Page } from "./helpers/ui_project.ts";
import { existsSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";

const bin = parseBin();
const tautc = (...args: string[]) => {
  const r = run(bin, args);
  assert(r.status === 0, `tautc ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout;
};

const text = (page: Page, selector: string) => page.run((s) => document.querySelector(s)?.textContent ?? "", selector);
// Runs before the app, so it can keep what the server rendered.
const early = (html: string, script: string) => html.replace('<script type="module"', `<script>${script}</script>\n  <script type="module"`);

// ---- The template ----
{
  const dir = mkTmp("taut_fullstack_");
  tautc("init", dir, "--template", "fullstack", "--name", "shop-app");
  check(!readdirSync(dir).some((file) => file.endsWith("js")), `no JS in the template: ${readdirSync(dir)}`);
  tautc("check", dir);
  tautc("lock", dir);
  tautc("verify", "--ci", dir);
  const index = readFileSync(join(dir, "index.html"), "utf8");
  writeFiles(dir, { "index.html": early(index, 'globalThis.served = document.querySelector("main")') });
  tautc("build", "--js", "--no-cache", dir);

  for (const [name, flags] of [["linked", ["--opt", "--no-sourcemap"]], ["separate files", ["--no-opt"]]] as const) {
    const client = join(dir, "dist/client");
    tautc("build", "--spa", ...flags, "--out", client, dir);
    const scripts = readdirSync(client).filter((file) => file.endsWith(".mjs"));
    check((scripts.join() === "app.mjs") === (name === "linked"), `${name}: ${scripts}`);

    await serving(dir, async (url, log) => {
      const home = await fetch(url);
      const html = await home.text();
      check(home.status === 200 && html.includes("<h1>Count: 3</h1>") && html.includes("<title>Counter</title>"), `${name}: first page: ${html}`);
      check(html.includes('<script type="application/json" id="taut-flags">{"count":3}</script>'), `${name}: start values: ${html}`);
      const about = await (await fetch(`${url}/about`)).text();
      check(about.includes("<h1>About</h1>") && about.includes("<title>About</title>") && !about.includes("Count:"), `${name}: second page: ${about}`);
      const missing = await fetch(`${url}/a/b`);
      check(missing.status === 404 && (await missing.text()).includes("<h1>Not found</h1>"), `${name}: unknown page: ${missing.status}`);
      const css = await fetch(`${url}/styles.css`);
      check(css.status === 200 && (css.headers.get("content-type") ?? "").startsWith("text/css"), `${name}: css: ${css.status}`);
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
        await page.open("/about");
        check((await text(page, "h1")) === "About" && (await isSame()), `${name}: a deep link is taken over too`);
        await page.run(() => document.querySelector<HTMLElement>('nav a[href="/"]')?.click());
        check((await text(page, "h1")) === "Count: 3", `${name}: and goes on: ${await text(page, "h1")}`);
      });
      check(!log().includes("Defect"), `${name}: server log: ${log()}`);
    });
  }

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
import Note.Page
import Std.HttpServer

pub export fn taut_get_routes() -> Array(Std.HttpServer.GetRoute) = [
  Std.HttpServer.GetRoute.App { path: "${path}", handler: "note", app: "Note.Client.Main" },
  Std.HttpServer.GetRoute.Raw { path: "/whoami", handler: "whoami" },
]

fn named(_ fields: Array(Std.HttpServer.Field), name: Text) -> Text
= Array.fold(fields, init: "", step: fn(found, field) => if field.name == name { field.value } else { found })

pub export fn whoami(r: Std.HttpServer.PageRequest) -> Std.HttpServer.TextResponse
= Std.HttpServer.TextResponse { status: 200, headers: [], body: named(r.cookies, name: "user") }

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
const main = `module Note.Main
realm server
import Core.Option
import Std.HttpServer
pub export fn main() -> Outcome(Std.HttpServer.RunningServer, Text) uses { Host, Async }
= Std.HttpServer.serve_modules(base_dir: "", route_modules: ["Note.Server"], opts: Std.HttpServer.ServeOptions { ..Std.HttpServer.default_serve_options(allowed_origin: ""), static_dir: Some("web"), install_signal_handlers: true }).await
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
  const typed = `const typed = document.getElementById("text"); typed.value = "typed early"; document.getElementById("mark").checked = false; document.getElementById("size").value = "l"; document.getElementById("send").click()`;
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
      check((await text(page, "#form-out")) === "l|0", `a choice made early stays: ${await text(page, "#form-out")}`);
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
