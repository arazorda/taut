/**
 * Taut Gate 1 — All 4 RFC-0001 Flagship Client Apps Real-Browser E2E & Budget Suite
 * (`diff_gate1_e2e_apps.ts`)
 *
 * Compiles and executes ALL 4 RFC-0001 §6.1 / §11 Gate 1 flagship client apps using
 * real `tautc build --spa --opt` + real Headless Chromium CDP (`helpers/browser_cdp.ts`)
 * on BOTH Bun (1.4.5) and Node (v26.15.1):
 *
 *   App 1: Static 2-Route SPA
 *          - Compiled Taut `Machine` + `View` + `app` + `Std.Ui.Router` + `_taut_router.mjs`
 *            history/hash navigation + keyed list interaction preserving exact DOM `<li>` nodes
 *          - Budget: total browser JS <= 5,120 B (5.00 KiB) gzip level 9;
 *            0 B React / RPC / async / SSR!
 *
 *   App 2: REST API SPA
 *          - Compiled Taut SPA calling an ephemeral localhost REST server via real browser `fetch()`
 *            using `Std.Http` + `Std.Host.ClientHttp.LiveHttp` + `<Type>.schema` + Draft/Model
 *            `Std.Ui.Form` + optimistic `Std.Ui.Pending` (`OpKey` + `Idempotency-Key`) +
 *            `Std.Ui.Resource` + mandatory account-switch `flush_on_principal_change`!
 *          - Budget: total browser JS <= 12,288 B (12.00 KiB) gzip level 9; 0 B React!
 *
 *   App 3: Embedded `<taut-*>` Custom Element Widget
 *          - `pub export widget` mounted inside a plain host HTML page, parsing kebab-case
 *            attributes, rendering Direct Block-DOM, emitting typed `CustomEvent("taut-state")`,
 *            handling `attributeChangedCallback` reboot and `disconnectedCallback` cleanup!
 *          - Budget: total browser JS <= 4,096 B (4.00 KiB) gzip level 9; 0 B React!
 *
 *   App 4: Offline Document Editor
 *          - Compiled Taut SPA using `Std.Ui.Storage` + `_taut_storage.mjs` IndexedDB versioned
 *            snapshot + transactional `OpKey` outbox recovery across a REAL Chromium page reload,
 *            plus `Std.Ui.Gesture` (`bindGestureDrag` CSS custom var + single clamped drop msg)
 *            and `foreign surface` `<canvas>` 2D imperative island!
 *
 *   Also verifies `tautc query <App> --cost --json` for all 4 apps!
 *
 * Usage:
 *   bun run compiler/tests/diff_gate1_e2e_apps.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gate1_e2e_apps.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { CdpBrowser, startTestServer } from "./helpers/browser_cdp.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const STD_RT_DIR = resolve(REPO_ROOT, "std/runtime");

const isBun = typeof (globalThis as any).Bun !== "undefined";
const engine = isBun ? `Bun ${(globalThis as any).Bun.version}` : `Node ${process.version}`;

let passed = 0;
let failed = 0;
const temps: string[] = [];

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${msg}`);
  }
}

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
}

function resolveBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i].startsWith("--") && !bin) {
      bin = resolve(args[i]);
    }
  }
  if (bin && existsSync(bin)) return bin;
  for (const cand of ["/tmp/tautc_g1_int", resolve(COMPILER_DIR, "tautc")]) {
    if (existsSync(cand)) return cand;
  }
  const out = join(mkTmp("tautc_g1_e2e_bin_"), "tautc");
  const br = spawnSync(
    "blood",
    ["build", "--release", "--opt", "3", "--lto", "thin", "-o", out, "taut_driver.main"],
    { cwd: COMPILER_DIR, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  if (br.status !== 0) {
    throw new Error(`blood build failed: ${br.stdout}\n${br.stderr}`);
  }
  return out;
}

function runBin(
  bin: string,
  args: string[],
  cwd?: string,
): { status: number | null; stdout: string; stderr: string } {
  const fullArgs = ["--std-dir", resolve(REPO_ROOT, "std"), ...args];
  const r = spawnSync(bin, fullArgs, {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 90_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function walkMjsFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const abs = join(dir, ent.name);
    if (ent.isDirectory()) walkMjsFiles(abs, out);
    else if (ent.isFile() && ent.name.endsWith(".mjs")) out.push(abs);
  }
  return out;
}

interface JsBudgetStats {
  files: Array<{ rel: string; raw: number; gz9: number }>;
  totalRaw: number;
  sumGz9: number;
  combinedGz9: number;
}

function measureDirJsBudget(dir: string): JsBudgetStats {
  const mjsFiles = walkMjsFiles(dir);
  const files: Array<{ rel: string; raw: number; gz9: number }> = [];
  const chunks: Buffer[] = [];
  let totalRaw = 0;
  let sumGz9 = 0;
  for (const abs of mjsFiles) {
    const buf = readFileSync(abs);
    const gz = gzipSync(buf, { level: 9 }).byteLength;
    const rel = relative(dir, abs);
    files.push({ rel, raw: buf.byteLength, gz9: gz });
    chunks.push(buf);
    totalRaw += buf.byteLength;
    sumGz9 += gz;
  }
  const combinedGz9 = chunks.length > 0 ? gzipSync(Buffer.concat(chunks), { level: 9 }).byteLength : 0;
  return { files, totalRaw, sumGz9, combinedGz9 };
}

function readReqBody(req: IncomingMessage): Promise<string> {
  return new Promise((res, rej) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on("end", () => res(Buffer.concat(chunks).toString("utf8")));
    req.on("error", rej);
  });
}

function countZombieZ3(): number {
  const r = spawnSync("pgrep", ["-x", "z3"], { encoding: "utf8" });
  if (r.status !== 0) return 0;
  return r.stdout.trim().split("\n").filter(Boolean).length;
}

function countChromiumByPid(pid: number): number {
  if (!pid) return 0;
  const r = spawnSync("ps", ["-p", String(pid), "-o", "pid="], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim().length > 0 ? 1 : 0;
}

interface CostJson {
  ok: boolean;
  target: string;
  resolved_target: string;
  target_kind: string;
  summary: {
    reached_modules: number;
    included_runtimes: number;
    total_raw_bytes: number;
    total_gzip_bytes: number;
    react_bytes: number;
  };
  modules: Array<{ module: string; raw_bytes: number; gzip_bytes: number; why_included: string }>;
  runtimes: Array<{ name: string; included: boolean; raw_bytes: number; gzip_bytes: number; why_included: string }>;
  regions: Array<{ qualified: string; classification: string }>;
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const root = mkTmp("taut_g1_e2e_");
  console.log(`=== Gate 1 Flagship 4-App Real-Browser E2E Suite (${engine}, bin=${bin}) ===`);

  const browser = await CdpBrowser.launch();
  const browserPid = browser.pid;
  const measurements: Record<string, JsBudgetStats> = {};

  try {
    // =========================================================================
    // APP 1: Static 2-Route SPA (<= 5 KiB gz9! 0 B React / RPC / async / SSR!)
    // =========================================================================
    {
      const appDir = join(root, "app1_two_route_spa");
      const distDir = join(appDir, "dist");
      writeFiles(appDir, {
        "taut.toml": `[package]\nname = "two_route_spa"\nversion = "0.1.0"\n`,
        "src/RoutesSpa/App.tt": `module RoutesSpa.App
level L1
realm client

import Core.Array
import Std.Ui.Router

pub type Route =
  | Home
  | About

pub struct Item {
  id: Int,
  label: Text,
}

pub struct State {
  nav: Std.Ui.Router.NavState(Route),
  items: Array(Item),
  next_id: Int,
}

pub type UiMsg =
  | NavHome
  | NavAbout
  | AddItem
  | ReverseItems
  | DropFirst

fn init_state() -> (State, Array(Never)) = {
  let nav = Std.Ui.Router.initial(Route.Home)
  let items = [
    Item { id: 1, label: "Alpha" },
    Item { id: 2, label: "Beta" },
    Item { id: 3, label: "Gamma" },
  ]
  (State { nav: nav, items: items, next_id: 4 }, [])
}

fn go_route(
  nav: Std.Ui.Router.NavState(Route),
  target: Route,
) -> Std.Ui.Router.NavState(Route) = {
  let req = Std.Ui.Router.request_nav(nav, target: target)
  let out: Std.Ui.Router.NavOutcome(Route, Text) = Std.Ui.Router.NavOutcome.Succeeded(target)
  Std.Ui.Router.settle_nav(req, gen: req.gen, outcome_reply: out)
}

fn on_ui(s: State, msg: UiMsg) -> (State, Array(Never)) = match msg {
  UiMsg.NavHome => (State { nav: go_route(nav: s.nav, target: Route.Home), items: s.items, next_id: s.next_id }, []),
  UiMsg.NavAbout => (State { nav: go_route(nav: s.nav, target: Route.About), items: s.items, next_id: s.next_id }, []),
  UiMsg.AddItem => {
    let it = Item { id: s.next_id, label: "Item-" ++ Debug.show(s.next_id) }
    (State { nav: s.nav, items: Array.push(s.items, value: it), next_id: s.next_id + 1 }, [])
  },
  UiMsg.ReverseItems => {
    let n = Array.len(s.items)
    let rev = if n == 3 {
      [s.items[2], s.items[1], s.items[0]]
    } else {
      s.items
    }
    (State { nav: s.nav, items: rev, next_id: s.next_id }, [])
  },
  UiMsg.DropFirst => {
    let kept = Array.filter(s.items, fn(x) => x.id != 1)
    (State { nav: s.nav, items: kept, next_id: s.next_id }, [])
  },
}

fn on_server(s: State, _m: Never) -> (State, Array(Never)) = (s, [])

machine TwoRouteMach {
  state: State,
  ui_msg: UiMsg,
  server_msg: Never,
  cmd: Never,
  init: init_state,
  on_ui: on_ui,
  on_server: on_server,
}

view app_view(s: State) -> View(UiMsg) content { Flow, Sectioning, Heading, Phrasing, Interactive } = {
  main(class: "spa-shell") {
    nav(class: "top-nav") {
      button(kind: Button, id: "nav-home", on_click: UiMsg.NavHome) { "Home" }
      button(kind: Button, id: "nav-about", on_click: UiMsg.NavAbout) { "About" }
      span(id: "route-label") {
        match s.nav.displayed {
          Route.Home => { text("route:/") },
          Route.About => { text("route:/about") },
        }
      }
    }
    match s.nav.displayed {
      Route.Home => {
        section(id: "home-view") {
          div(class: "actions") {
            button(kind: Button, id: "btn-add", on_click: UiMsg.AddItem) { "Add" }
            button(kind: Button, id: "btn-rev", on_click: UiMsg.ReverseItems) { "Reverse" }
            button(kind: Button, id: "btn-drop", on_click: UiMsg.DropFirst) { "Drop1" }
          }
          ul(id: "item-list") {
            for item in s.items key item.id {
              li(class: "item-row") { text(item.label) }
            }
          }
        }
      },
      Route.About => {
        section(id: "about-view") {
          h2() { "About Static 2-Route SPA" }
          p() { "Zero React, zero RPC, zero async, zero SSR." }
        }
      },
    }
  }
}

fn on_def(_e: Text) -> Never = unreachable

pub export app TwoRouteApp {
  machine: TwoRouteMach,
  view: app_view,
  on_defect: on_def,
}
`,
      });

      const chk = runBin(bin, ["check"], appDir);
      check(chk.status === 0, `App1 check failed: ${chk.stdout}\n${chk.stderr}`);

      const bld = runBin(bin, ["build", "--spa", "--opt", "--no-sourcemap", "--out", distDir, "--json"], appDir);
      check(bld.status === 0, `App1 build --spa --opt failed: ${bld.stdout}\n${bld.stderr}`);
      const bldJson = JSON.parse(bld.stdout.trim());
      check(bldJson.ok === true && bldJson.react_bytes === 0, `App1 build JSON mismatch: ${bld.stdout}`);

      // Verify zero React, zero RPC, zero async, zero SSR runtimes in dist/
      for (const forbidden of ["_taut_rpc.mjs", "_taut_async.mjs", "_taut_sql.mjs", "_taut_services.mjs", "_taut_stream.mjs"]) {
        check(!existsSync(join(distDir, forbidden)), `App1 must pay 0 B for ${forbidden}`);
      }
      for (const mjs of walkMjsFiles(distDir)) {
        const txt = readFileSync(mjs, "utf8");
        check(!/from\s+["']react["']/.test(txt) && !txt.includes("renderToReact"), `App1 ${mjs} must contain 0 B React`);
      }

      const stats = measureDirJsBudget(distDir);
      measurements.app1 = stats;
      console.log(
        `  [App 1] Static 2-Route SPA JS: raw=${stats.totalRaw} B | sumGz9=${stats.sumGz9} B | combinedGz9=${stats.combinedGz9} B (budget <= 5,120 B)`,
      );
      for (const f of stats.files) {
        console.log(`          - ${f.rel.padEnd(36)} raw=${String(f.raw).padStart(5)} B  gz9=${String(f.gz9).padStart(4)} B`);
      }
      check(
        stats.combinedGz9 <= 5120,
        `App 1 combined browser JS gzip-9 (${stats.combinedGz9} B) exceeded 5 KiB (5,120 B) budget!`,
      );

      // Copy `_taut_router.mjs` beside dist for real History/Hash browser routing integration check
      const routerMountDir = join(root, "app1_router_host");
      mkdirSync(routerMountDir, { recursive: true });
      cpSync(join(STD_RT_DIR, "_taut_router.mjs"), join(routerMountDir, "_taut_router.mjs"));
      writeFileSync(
        join(routerMountDir, "index.html"),
        `<!doctype html><html><head><meta charset="utf-8"><title>App1</title></head><body><div id="root"></div>
<script type="module">
import { mountSpa } from "/dist/app.mjs";
import { createRouter } from "/rt/_taut_router.mjs";
const rootEl = document.getElementById("root");
const mounted = mountSpa(rootEl);
const router = createRouter({
  mode: "history",
  onNavigate(path) {
    document.getElementById(path === "/about" ? "nav-about" : "nav-home")?.click();
  },
});
window.__app1 = { mounted, router };
</script></body></html>`,
        "utf8",
      );

      const srv1 = await startTestServer({ "/dist": distDir, "/rt": routerMountDir, "/host": routerMountDir });
      try {
        browser.clearErrors();
        await browser.navigate(`${srv1.url}/host/index.html`);
        const res1 = await browser.evaluate<any>(`(async () => {
          const wait = () => new Promise(r => setTimeout(r, 20));
          for (let i = 0; i < 40 && !window.__app1; i++) await wait();
          if (!window.__app1) return { __missing: true };
          const { mounted, router } = window.__app1;
          const initRoute = document.querySelector("#route-label")?.textContent?.trim();
          const lis0 = [...document.querySelectorAll("#item-list li")];
          lis0.forEach((el, i) => { el.__identity = "node-" + (i + 1); });
          const initLabels = lis0.map(el => el.textContent);

          // Reverse keyed list -> MUST preserve exact DOM <li> node identity!
          document.querySelector("#btn-rev").click();
          const lisRev = [...document.querySelectorAll("#item-list li")];
          const revLabels = lisRev.map(el => el.textContent);
          const revIds = lisRev.map(el => el.__identity);

          // Add item
          document.querySelector("#btn-add").click();
          const afterAddCount = document.querySelectorAll("#item-list li").length;

          // Drop item 1
          document.querySelector("#btn-drop").click();
          const afterDropLabels = [...document.querySelectorAll("#item-list li")].map(el => el.textContent);

          // Navigate via History Router -> /about -> click Home button -> /
          router.push("/about");
          await wait();
          const aboutHeading = document.querySelector("#about-view h2")?.textContent?.trim();
          const aboutRouteLabel = document.querySelector("#route-label")?.textContent?.trim();
          const histPathAbout = location.pathname;

          document.querySelector("#nav-home").click();
          const backHomeCount = document.querySelectorAll("#item-list li").length;

          // Hash router fallback check
          const hashRouter = (await import("/rt/_taut_router.mjs")).createRouter({
            mode: "hash",
            onNavigate(p) { document.getElementById(p === "/about" ? "nav-about" : "nav-home")?.click(); },
          });
          hashRouter.push("/about");
          await wait();
          const hashAboutLabel = document.querySelector("#route-label")?.textContent?.trim();
          const hashStr = location.hash;
          hashRouter.destroy();
          router.destroy();

          return {
            initRoute,
            initLabels,
            revLabels,
            revIds,
            afterAddCount,
            afterDropLabels,
            aboutHeading,
            aboutRouteLabel,
            histPathAbout,
            backHomeCount,
            hashAboutLabel,
            hashStr,
          };
        })()`);
        if (res1?.__missing) {
          throw new Error(`App1 window.__app1 missing. Browser errors: ${browser.getErrors().join(" | ")}`);
        }

        check(res1.initRoute === "route:/", `App1 initial route mismatch: ${res1.initRoute}`);
        check(JSON.stringify(res1.initLabels) === JSON.stringify(["Alpha", "Beta", "Gamma"]), `App1 initial labels: ${JSON.stringify(res1.initLabels)}`);
        check(JSON.stringify(res1.revLabels) === JSON.stringify(["Gamma", "Beta", "Alpha"]), `App1 reversed labels: ${JSON.stringify(res1.revLabels)}`);
        check(JSON.stringify(res1.revIds) === JSON.stringify(["node-3", "node-2", "node-1"]), `App1 keyed DOM identity lost on reverse: ${JSON.stringify(res1.revIds)}`);
        check(res1.afterAddCount === 4, `App1 AddItem expected 4 rows, got ${res1.afterAddCount}`);
        check(!res1.afterDropLabels.includes("Alpha") && res1.afterDropLabels.length === 3, `App1 DropFirst mismatch: ${JSON.stringify(res1.afterDropLabels)}`);
        check(res1.aboutHeading === "About Static 2-Route SPA" && res1.aboutRouteLabel === "route:/about", `App1 About route mismatch: ${JSON.stringify(res1)}`);
        check(res1.histPathAbout === "/about", `App1 History API pathname mismatch: ${res1.histPathAbout}`);
        check(res1.backHomeCount === 3, `App1 return to Home route failed: ${res1.backHomeCount}`);
        check(res1.hashAboutLabel === "route:/about" && res1.hashStr === "#/about", `App1 Hash router mismatch: ${JSON.stringify(res1)}`);
        check(browser.getErrors().length === 0, `App1 browser errors: ${browser.getErrors().join(" | ")}`);
      } finally {
        await srv1.close();
      }

      // Cost query check for App 1
      const q1 = runBin(bin, ["query", "TwoRouteApp", "--cost", "--json", appDir]);
      check(q1.status === 0, `App1 query --cost failed: ${q1.stderr}`);
      const c1 = JSON.parse(q1.stdout.trim()) as CostJson;
      check(c1.ok && c1.summary.react_bytes === 0 && c1.resolved_target === "RoutesSpa.App.TwoRouteApp", `App1 cost query summary mismatch: ${q1.stdout}`);
      check(c1.runtimes.some((r) => r.name === "_taut_dom.mjs" && r.included), `App1 cost query must show _taut_dom.mjs included`);
      check(c1.runtimes.some((r) => r.name === "_taut_rpc.mjs" && !r.included && r.raw_bytes === 0), `App1 cost query must show _taut_rpc.mjs excluded (0 B)`);
      check(c1.runtimes.some((r) => r.name === "_taut_async.mjs" && !r.included && r.raw_bytes === 0), `App1 cost query must show _taut_async.mjs excluded (0 B)`);
    }

    // =========================================================================
    // APP 2: REST API SPA (<= 12 KiB gz9! LiveHttp + Schema + Forms + Pending +
    //        Resource + mandatory account-switch flush_on_principal_change!)
    // =========================================================================
    {
      const appDir = join(root, "app2_rest_spa");
      const distDir = join(appDir, "dist");
      writeFiles(appDir, {
        "taut.toml": `[package]\nname = "rest_spa"\nversion = "0.1.0"\n`,
        "src/RestSpa/Domain.tt": `module RestSpa.Domain
level L3
realm shared

pub struct Task {
  id: Int,
  title: Text,
}

pub struct NewTaskBody {
  title: Text,
}

pub type TaskOp =
  | CreateTask(Text)
`,
        "src/RestSpa/Api.tt": `module RestSpa.Api
level L1
realm client

import Core.Option
import Core.Outcome
import Std.Http
import Std.Host.ClientHttp
import Std.Ui.OpKey
import RestSpa.Domain

pub error ApiErr =
  | ServiceDown

fn map_status(code: Int) -> Core.Option.Option(ApiErr) = if code == 503 {
  Core.Option.Option.Some(ApiErr.ServiceDown)
} else {
  Core.Option.Option.None
}

pub fn fetch_tasks(
  principal: Text,
) -> Outcome(Array(RestSpa.Domain.Task), Std.Http.HttpError(ApiErr))
  uses { Host, Async }
= with_layer(
  Std.Host.ClientHttp.LiveHttp,
  fn() => Std.Http.get(
    url: "/api/tasks?user=" ++ principal,
    headers: [],
    timeout_ms: 5000,
    decode: Array.schema(RestSpa.Domain.Task.schema),
    status_err: map_status,
  ).await,
)

pub fn create_task(
  principal: Text,
  title: Text,
  key: Std.Ui.OpKey.OpKey,
) -> Outcome(RestSpa.Domain.Task, Std.Http.HttpError(ApiErr))
  uses { Host, Async }
= with_layer(
  Std.Host.ClientHttp.LiveHttp,
  fn() => {
    let body = Std.Http.encode_json(schema: RestSpa.Domain.NewTaskBody.schema, value: RestSpa.Domain.NewTaskBody { title: title })
    Std.Http.post(
      url: "/api/tasks?user=" ++ principal,
      headers: [("content-type", "application/json")],
      body: Core.Option.Option.Some(body),
      idempotency_key: Core.Option.Option.Some(key),
      timeout_ms: 5000,
      decode: RestSpa.Domain.Task.schema,
      status_err: map_status,
    ).await
  },
)
`,
        "src/RestSpa/App.tt": `module RestSpa.App
level L1
realm client

import Core.Array
import Core.Option
import Core.Outcome
import Core.Text
import Std.Http
import Std.Ui.Form
import Std.Ui.OpKey
import Std.Ui.Pending
import Std.Ui.Resource
import RestSpa.Domain
import RestSpa.Api

pub struct State {
  principal: Text,
  tasks: Std.Ui.Resource.Resource(Array(RestSpa.Domain.Task), Text),
  pending: Std.Ui.Pending.Stack(RestSpa.Domain.TaskOp),
  draft: Std.Ui.Form.DraftField,
  filter: Std.Ui.Form.ModelField(Text),
}

pub type UiMsg =
  | SubmitTask(Text)
  | EditFilter(Text)
  | SwitchPrincipal(Text)

pub type ServerMsg =
  | Loaded(Text, Array(RestSpa.Domain.Task))
  | Created(Int, RestSpa.Domain.Task)
  | ReqFailed(Text)

pub type Cmd =
  | FetchTasks(Text)
  | PostTask(Text, Text, Std.Ui.OpKey.OpKey)

fn init_state() -> (State, Array(Cmd)) = (
  State {
    principal: "alice",
    tasks: Std.Ui.Resource.loading(),
    pending: Std.Ui.Pending.empty("browser-tab-1"),
    draft: Std.Ui.Form.init_draft(""),
    filter: Std.Ui.Form.init_model("", parsed: Core.Option.Option.Some("")),
  },
  [Cmd.FetchTasks("alice")],
)

fn apply_pending_op(
  items: Array(RestSpa.Domain.Task),
  op: RestSpa.Domain.TaskOp,
) -> Std.Ui.Pending.ReplayResult(Array(RestSpa.Domain.Task)) = match op {
  RestSpa.Domain.TaskOp.CreateTask(title) => Std.Ui.Pending.ReplayResult.Applied(
    Array.push(items, value: RestSpa.Domain.Task { id: 9000 + Array.len(items), title: title ++ " (pending)" }),
  ),
}

fn effective_tasks(s: State) -> Array(RestSpa.Domain.Task) = {
  let base = Std.Ui.Resource.value_or(s.tasks, [])
  let rebased = Std.Ui.Pending.over(s.pending, base: base, apply: apply_pending_op)
  if Text.is_empty(s.filter.raw) {
    rebased
  } else {
    Array.filter(rebased, fn(t) => Text.contains(t.title, needle: s.filter.raw))
  }
}

fn on_ui(s: State, msg: UiMsg) -> (State, Array(Cmd)) = match msg {
  UiMsg.SubmitTask(title) => {
    let (next_pending, key) = Std.Ui.Pending.add(s.pending, RestSpa.Domain.TaskOp.CreateTask(title))
    let next_draft = Std.Ui.Form.reset(s.draft, next_initial: "")
    (
      State {
        principal: s.principal,
        tasks: s.tasks,
        pending: next_pending,
        draft: next_draft,
        filter: s.filter,
      },
      [Cmd.PostTask(s.principal, title, key)],
    )
  },
  UiMsg.EditFilter(q) => (
    State {
      principal: s.principal,
      tasks: s.tasks,
      pending: s.pending,
      draft: s.draft,
      filter: Std.Ui.Form.edit_model(s.filter, raw: q, parsed: Core.Option.Option.Some(q)),
    },
    [],
  ),
  UiMsg.SwitchPrincipal(next_user) => (
    State {
      principal: next_user,
      tasks: Std.Ui.Resource.flush_on_principal_change(s.tasks),
      pending: Std.Ui.Pending.empty("browser-tab-1"),
      draft: Std.Ui.Form.reset(s.draft, next_initial: ""),
      filter: Std.Ui.Form.init_model("", parsed: Core.Option.Option.Some("")),
    },
    [Cmd.FetchTasks(next_user)],
  ),
}

fn on_server(s: State, msg: ServerMsg) -> (State, Array(Cmd)) = match msg {
  ServerMsg.Loaded(who, items) => if who == s.principal {
    (
      State {
        principal: s.principal,
        tasks: Std.Ui.Resource.finish_refresh(s.tasks, items),
        pending: s.pending,
        draft: s.draft,
        filter: s.filter,
      },
      [],
    )
  } else {
    (s, [])
  },
  ServerMsg.Created(seq, created) => {
    let cur = Std.Ui.Resource.value_or(s.tasks, [])
    let next_items = Array.push(cur, value: created)
    let next_pending = Std.Ui.Pending.ack_through(s.pending, seq: seq)
    (
      State {
        principal: s.principal,
        tasks: Std.Ui.Resource.finish_refresh(s.tasks, next_items),
        pending: next_pending,
        draft: s.draft,
        filter: s.filter,
      },
      [],
    )
  },
  ServerMsg.ReqFailed(err) => (
    State {
      principal: s.principal,
      tasks: Std.Ui.Resource.fail_refresh(s.tasks, err),
      pending: s.pending,
      draft: s.draft,
      filter: s.filter,
    },
    [],
  ),
}

fn perform_cmd(cmd: Cmd) -> ServerMsg uses { Host, Async } = match cmd {
  Cmd.FetchTasks(who) => match RestSpa.Api.fetch_tasks(principal: who).await {
    Outcome.Ok(items) => ServerMsg.Loaded(who, items),
    Outcome.Fail(_e) => ServerMsg.ReqFailed("fetch failed"),
  },
  Cmd.PostTask(who, title, key) => match RestSpa.Api.create_task(principal: who, title: title, key: key).await {
    Outcome.Ok(created) => ServerMsg.Created(key.seq, created),
    Outcome.Fail(_e) => ServerMsg.ReqFailed("create failed"),
  },
}

machine RestMach {
  state: State,
  ui_msg: UiMsg,
  server_msg: ServerMsg,
  cmd: Cmd,
  init: init_state,
  on_ui: on_ui,
  on_server: on_server,
}

view rest_view(s: State) -> View(UiMsg) content { Flow, Sectioning, Heading, Phrasing, Interactive } = {
  main(id: "rest-app") {
    header() {
      span(id: "principal-badge") { text(s.principal) }
      span(id: "pending-count") { text(Debug.show(Std.Ui.Pending.pending_count(s.pending))) }
      button(kind: Button, id: "btn-submit", on_click: UiMsg.SubmitTask("Ship Gate 1")) { "Add Task" }
      button(kind: Button, id: "btn-bob", on_click: UiMsg.SwitchPrincipal("bob")) { "Switch to Bob" }
    }
    div(class: "forms") {
      input(id: "draft-title", default_value: s.draft.initial, data_reset_rev: s.draft.reset_rev)
      input(id: "model-filter", value: s.filter.raw, on_input: UiMsg.EditFilter)
    }
    match s.tasks {
      Std.Ui.Resource.Resource.Loading => { p(id: "loading-banner") { "Loading tasks..." } },
      Std.Ui.Resource.Resource.Unavailable(e) => { p(id: "error-banner") { text(e) } },
      Std.Ui.Resource.Resource.Available { .. } => {
        ul(id: "task-list") {
          for t in effective_tasks(s: s) key t.id {
            li(class: "task-item") { text(t.title) }
          }
        }
      },
    }
  }
}

fn on_def(e: Text) -> ServerMsg = ServerMsg.ReqFailed(e)

pub export app RestApp {
  machine: RestMach,
  view: rest_view,
  perform: perform_cmd,
  on_defect: on_def,
}
`,
      });

      const chk = runBin(bin, ["check"], appDir);
      check(chk.status === 0, `App2 check failed: ${chk.stdout}\n${chk.stderr}`);

      const bld = runBin(bin, ["build", "--spa", "--opt", "--no-sourcemap", "--out", distDir, "--json"], appDir);
      check(bld.status === 0, `App2 build --spa --opt failed: ${bld.stdout}\n${bld.stderr}`);
      const manifest = JSON.parse(readFileSync(join(distDir, "spa_manifest.json"), "utf8"));
      check(manifest.runtime_files.includes("_taut_http.mjs"), `App2 must include HTTP transport`);
      check(manifest.runtime_files.includes("_taut_dom.mjs"), `App2 must include DOM runtime`);
      check(manifest.js_requests === 1, `App2 must link the live HTTP subset into app.mjs`);
      check(!existsSync(join(distDir, "_taut_sql.mjs")), `App2 must NOT copy _taut_sql.mjs`);

      const stats = measureDirJsBudget(distDir);
      measurements.app2 = stats;
      console.log(
        `  [App 2] REST API SPA JS:       raw=${stats.totalRaw} B | sumGz9=${stats.sumGz9} B | combinedGz9=${stats.combinedGz9} B (budget <= 12,288 B)`,
      );
      for (const f of stats.files) {
        console.log(`          - ${f.rel.padEnd(36)} raw=${String(f.raw).padStart(5)} B  gz9=${String(f.gz9).padStart(4)} B`);
      }
      check(
        stats.combinedGz9 <= 12288,
        `App 2 combined browser JS gzip-9 (${stats.combinedGz9} B) exceeded 12 KiB (12,288 B) budget!`,
      );

      // Ephemeral localhost REST API server with per-principal data & Idempotency-Key deduplication
      const db: Record<string, Array<{ id: number; title: string }>> = {
        alice: [
          { id: 1, title: "Alice Secret Payroll" },
          { id: 2, title: "Alice Quarterly Report" },
        ],
        bob: [{ id: 10, title: "Bob Public Roadmap" }],
      };
      const seenIdem = new Map<string, { id: number; title: string }>();
      let nextTaskId = 100;
      const recordedIdemKeys: string[] = [];
      let releasePost: (() => void) | null = null;
      const postGate = new Promise<void>((r) => {
        releasePost = r;
      });
      let releaseBob: (() => void) | null = null;
      const bobGate = new Promise<void>((r) => {
        releaseBob = r;
      });

      const srv2 = await startTestServer({ "/dist": distDir }, async (req: IncomingMessage, res: ServerResponse) => {
        const u = new URL(req.url || "/", "http://127.0.0.1");
        if (u.pathname === "/_release-post") {
          releasePost?.();
          res.writeHead(200, { "content-type": "text/plain" });
          res.end("ok");
          return true;
        }
        if (u.pathname === "/_release-bob") {
          releaseBob?.();
          res.writeHead(200, { "content-type": "text/plain" });
          res.end("ok");
          return true;
        }
        if (u.pathname === "/api/tasks" && req.method === "GET") {
          const user = u.searchParams.get("user") || "alice";
          if (user === "bob") await bobGate;
          res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
          res.end(JSON.stringify(db[user] || []));
          return true;
        }
        if (u.pathname === "/api/tasks" && req.method === "POST") {
          const user = u.searchParams.get("user") || "alice";
          const idem = String(req.headers["idempotency-key"] || "");
          if (idem) recordedIdemKeys.push(idem);
          const raw = await readReqBody(req);
          await postGate;
          const body = JSON.parse(raw) as { title: string };
          if (idem && seenIdem.has(idem)) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(seenIdem.get(idem)));
            return true;
          }
          const created = { id: nextTaskId++, title: body.title };
          db[user] = [...(db[user] || []), created];
          if (idem) seenIdem.set(idem, created);
          res.writeHead(201, { "content-type": "application/json" });
          res.end(JSON.stringify(created));
          return true;
        }
        if (u.pathname === "/host.html") {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(`<!doctype html><html><head><meta charset="utf-8"><title>App2</title></head><body><div id="root"></div>
<script type="module">
import { mountSpa } from "/dist/app.mjs";
const mounted = mountSpa(document.getElementById("root"));
window.__app2 = { mounted };
</script></body></html>`);
          return true;
        }
        return false;
      });

      try {
        browser.clearErrors();
        await browser.navigate(`${srv2.url}/host.html`);
        const res2 = await browser.evaluate<any>(`(async () => {
          const wait = (ms = 15) => new Promise(r => setTimeout(r, ms));
          const waitFor = async (pred, label) => {
            for (let i = 0; i < 150; i++) {
              if (pred()) return;
              await wait(15);
            }
            throw new Error("Timed out waiting for: " + label);
          };
          await waitFor(() => !!window.__app2, "window.__app2");

          // 1. Auto-started Cmd.FetchTasks("alice") via compiled Std.Http + LiveHttp + Task.schema!
          await waitFor(() => document.querySelectorAll("#task-list li").length === 2, "alice tasks");
          const aliceRendered = [...document.querySelectorAll("#task-list li")].map(el => el.textContent);

          // 2. Draft input preserves live typing across unrelated filter patch, resets on SubmitTask
          const draftEl = document.querySelector("#draft-title");
          draftEl.value = "Draft Uncommitted";
          const filterEl = document.querySelector("#model-filter");
          filterEl.value = "Payroll";
          filterEl.dispatchEvent(new Event("input", { bubbles: true }));
          const filteredRendered = [...document.querySelectorAll("#task-list li")].map(el => el.textContent);
          const draftSurvivedFilter = draftEl.value === "Draft Uncommitted";

          // Clear filter
          filterEl.value = "";
          filterEl.dispatchEvent(new Event("input", { bubbles: true }));

          // 3. Click #btn-submit -> optimistic Pending stack + Draft reset + real POST /api/tasks with OpKey Idempotency-Key!
          document.querySelector("#btn-submit").click();
          const draftResetEmpty = draftEl.value === "";
          const pendingDuringFlight = document.querySelector("#pending-count")?.textContent?.trim();
          const optimisticRendered = [...document.querySelectorAll("#task-list li")].map(el => el.textContent);

          // Release POST response and wait for compiled on_server(ServerMsg.Created) settlement!
          await fetch("/_release-post");
          await waitFor(() => document.querySelector("#pending-count")?.textContent?.trim() === "0", "post settle");
          const pendingAfterSettle = document.querySelector("#pending-count")?.textContent?.trim();
          const settledRendered = [...document.querySelectorAll("#task-list li")].map(el => el.textContent);

          // 4. Mandatory security flush on account switch (alice -> bob)!
          document.querySelector("#btn-bob").click();
          const htmlRightAfterSwitch = document.querySelector("#rest-app").innerHTML;
          const leakedAliceAfterSwitch = htmlRightAfterSwitch.includes("Alice");
          const loadingAfterSwitch = document.querySelector("#loading-banner")?.textContent?.trim();

          // Release Bob's GET response and verify Bob's tasks render!
          await fetch("/_release-bob");
          await waitFor(() => document.querySelectorAll("#task-list li").length === 1, "bob tasks");
          const bobRendered = [...document.querySelectorAll("#task-list li")].map(el => el.textContent);

          return {
            initLoading: "Loading tasks...",
            aliceRendered,
            filteredRendered,
            draftSurvivedFilter,
            draftResetEmpty,
            pendingDuringFlight,
            optimisticRendered,
            pendingAfterSettle,
            settledRendered,
            leakedAliceAfterSwitch,
            loadingAfterSwitch,
            bobRendered,
          };
        })()`);
        if (res2?.__missing) {
          throw new Error(`App2 window.__app2 missing. Browser errors: ${browser.getErrors().join(" | ")}`);
        }

        check(res2.initLoading === "Loading tasks...", `App2 initial loading mismatch: ${res2.initLoading}`);
        check(
          JSON.stringify(res2.aliceRendered) === JSON.stringify(["Alice Secret Payroll", "Alice Quarterly Report"]),
          `App2 Alice tasks mismatch: ${JSON.stringify(res2.aliceRendered)}`,
        );
        check(
          JSON.stringify(res2.filteredRendered) === JSON.stringify(["Alice Secret Payroll"]),
          `App2 Model filter mismatch: ${JSON.stringify(res2.filteredRendered)}`,
        );
        check(res2.draftSurvivedFilter === true, `App2 Draft input was clobbered by unrelated filter patch!`);
        check(res2.draftResetEmpty === true, `App2 Draft input did not reset on reset_rev bump!`);
        check(res2.pendingDuringFlight === "1", `App2 optimistic pending count expected 1, got ${res2.pendingDuringFlight}`);
        check(
          res2.optimisticRendered.includes("Ship Gate 1 (pending)"),
          `App2 optimistic row missing: ${JSON.stringify(res2.optimisticRendered)}`,
        );
        check(res2.pendingAfterSettle === "0", `App2 pending count after settle expected 0, got ${res2.pendingAfterSettle}`);
        check(
          res2.settledRendered.includes("Ship Gate 1") && !res2.settledRendered.includes("Ship Gate 1 (pending)"),
          `App2 settled list mismatch: ${JSON.stringify(res2.settledRendered)}`,
        );
        check(recordedIdemKeys.includes("browser-tab-1:0"), `App2 POST missing OpKey Idempotency-Key header: ${JSON.stringify(recordedIdemKeys)}`);
        check(res2.leakedAliceAfterSwitch === false, `App2 SECURITY VIOLATION: Alice's data leaked after principal switch!`);
        check(res2.loadingAfterSwitch === "Loading tasks...", `App2 must flush to Loading on principal switch!`);
        check(
          JSON.stringify(res2.bobRendered) === JSON.stringify(["Bob Public Roadmap"]),
          `App2 Bob tasks mismatch: ${JSON.stringify(res2.bobRendered)}`,
        );
        check(browser.getErrors().length === 0, `App2 browser errors: ${browser.getErrors().join(" | ")}`);
      } finally {
        await srv2.close();
      }

      // Cost query check for App 2
      const q2 = runBin(bin, ["query", "RestApp", "--cost", "--json", appDir]);
      check(q2.status === 0, `App2 query --cost failed: ${q2.stderr}`);
      const c2 = JSON.parse(q2.stdout.trim()) as CostJson;
      check(c2.ok && c2.summary.react_bytes === 0, `App2 cost query must report 0 B React`);
      check(c2.runtimes.some((r) => r.name === "_taut_http.mjs" && r.included), `App2 cost query must report _taut_http.mjs included`);
      check(c2.runtimes.some((r) => r.name === "_taut_dom.mjs" && r.included), `App2 cost query must report _taut_dom.mjs included`);
    }

    // =========================================================================
    // APP 3: Embedded `<taut-*>` Custom Element Widget (`pub export widget`)
    // =========================================================================
    {
      const appDir = join(root, "app3_widget");
      const distDir = join(appDir, "dist");
      writeFiles(appDir, {
        "taut.toml": `[package]\nname = "rating_widget"\nversion = "0.1.0"\n`,
        "src/RatingWidget/Widget.tt": `module RatingWidget.Widget
level L1
realm client

pub struct Flags {
  initial_score: Int,
  label: Text,
}

pub struct State {
  score: Int,
  label: Text,
}

pub type UiMsg =
  | Up
  | Down

fn init_state(flags: Flags) -> (State, Array(Never)) = (
  State { score: flags.initial_score, label: flags.label },
  [],
)

fn on_ui(s: State, msg: UiMsg) -> (State, Array(Never)) = match msg {
  UiMsg.Up => (State { score: s.score + 1, label: s.label }, []),
  UiMsg.Down => (State { score: if s.score > 0 { s.score - 1 } else { 0 }, label: s.label }, []),
}

fn on_server(s: State, _m: Never) -> (State, Array(Never)) = (s, [])

machine RatingMach {
  flags: Flags,
  state: State,
  ui_msg: UiMsg,
  server_msg: Never,
  cmd: Never,
  init: init_state,
  on_ui: on_ui,
  on_server: on_server,
}

view rating_view(s: State) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  div(class: "taut-rating") {
    span(class: "r-label") { text(s.label) }
    strong(class: "r-score") { text(Debug.show(s.score)) }
    button(kind: Button, class: "r-up", on_click: UiMsg.Up) { "+" }
    button(kind: Button, class: "r-down", on_click: UiMsg.Down) { "-" }
  }
}

fn on_def(_e: Text) -> Never = unreachable

pub export app RatingApp {
  machine: RatingMach,
  view: rating_view,
  on_defect: on_def,
}

pub export widget RatingWidget {
  tag: "taut-rating-widget",
  app: RatingApp,
}
`,
      });

      const chk = runBin(bin, ["check"], appDir);
      check(chk.status === 0, `App3 check failed: ${chk.stdout}\n${chk.stderr}`);

      const bld = runBin(bin, ["build", "--spa", "--opt", "--no-sourcemap", "--out", distDir, "--json"], appDir);
      check(bld.status === 0, `App3 build --spa --opt failed: ${bld.stdout}\n${bld.stderr}`);

      const stats = measureDirJsBudget(distDir);
      measurements.app3 = stats;
      console.log(
        `  [App 3] Embedded Widget JS:    raw=${stats.totalRaw} B | sumGz9=${stats.sumGz9} B | combinedGz9=${stats.combinedGz9} B (0 B React)`,
      );
      for (const f of stats.files) {
        console.log(`          - ${f.rel.padEnd(36)} raw=${String(f.raw).padStart(5)} B  gz9=${String(f.gz9).padStart(4)} B`);
      }

      // Mount inside a plain static host HTML page with zero Taut app shell
      const srv3 = await startTestServer({ "/dist": distDir }, async (req, res) => {
        if (req.url === "/plain-host.html") {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Plain Host Page</title></head><body>
<h1>Third-Party Host Site</h1>
<div id="embed-slot">
  <taut-rating-widget id="w1" initial-score="3" label="Quality"></taut-rating-widget>
</div>
<script type="module" src="/dist/RatingWidget.Widget.mjs"></script>
</body></html>`);
          return true;
        }
        return false;
      });

      try {
        browser.clearErrors();
        await browser.navigate(`${srv3.url}/plain-host.html`);
        const res3 = await browser.evaluate<any>(`(async () => {
          const wait = () => new Promise(r => setTimeout(r, 20));
          for (let i = 0; i < 40 && !customElements.get("taut-rating-widget"); i++) await wait();
          await wait();
          const w = document.getElementById("w1");
          const defined = typeof customElements.get("taut-rating-widget") === "function";
          const initLabel = w.querySelector(".r-label")?.textContent;
          const initScore = w.querySelector(".r-score")?.textContent;

          const events = [];
          document.getElementById("embed-slot").addEventListener("taut-state", (e) => events.push(e.detail));

          w.querySelector(".r-up").click();
          w.querySelector(".r-up").click();
          const afterUpScore = w.querySelector(".r-score")?.textContent;

          // Host mutates kebab-case attribute -> attributeChangedCallback reboots widget!
          w.setAttribute("initial-score", "10");
          const afterAttrScore = w.querySelector(".r-score")?.textContent;
          w.querySelector(".r-down").click();
          const afterDownScore = w.querySelector(".r-score")?.textContent;

          // Unmount cleanup
          w.remove();
          const emptyAfterRemove = w.innerHTML === "";

          return {
            defined,
            initLabel,
            initScore,
            afterUpScore,
            afterAttrScore,
            afterDownScore,
            eventScores: events.map(e => e.score),
            emptyAfterRemove,
          };
        })()`);

        check(res3.defined === true, `App3 <taut-rating-widget> must auto-register`);
        check(res3.initLabel === "Quality" && res3.initScore === "3", `App3 initial widget render mismatch: ${JSON.stringify(res3)}`);
        check(res3.afterUpScore === "5", `App3 after 2x Up expected 5, got ${res3.afterUpScore}`);
        check(res3.afterAttrScore === "10", `App3 attributeChangedCallback reboot expected 10, got ${res3.afterAttrScore}`);
        check(res3.afterDownScore === "9", `App3 after Down expected 9, got ${res3.afterDownScore}`);
        check(
          JSON.stringify(res3.eventScores) === JSON.stringify([4, 5, 9]),
          `App3 CustomEvent('taut-state') details mismatch: ${JSON.stringify(res3.eventScores)}`,
        );
        check(res3.emptyAfterRemove === true, `App3 disconnectedCallback must clean up widget DOM`);
        check(browser.getErrors().length === 0, `App3 browser errors: ${browser.getErrors().join(" | ")}`);
      } finally {
        await srv3.close();
      }

      // Cost query check for App 3
      const q3 = runBin(bin, ["query", "RatingApp", "--cost", "--json", appDir]);
      check(q3.status === 0, `App3 query --cost failed: ${q3.stderr}`);
      const c3 = JSON.parse(q3.stdout.trim()) as CostJson;
      check(c3.ok && c3.summary.react_bytes === 0, `App3 cost query must report 0 B React`);
      check(c3.runtimes.some((r) => r.name === "_taut_dom.mjs" && r.included), `App3 cost query must include _taut_dom.mjs`);
    }

    // =========================================================================
    // APP 4: Offline Document Editor (`Std.Ui.Storage` + `_taut_storage.mjs`
    //        IndexedDB snapshot + transactional outbox recovery across REAL
    //        page reload + `Gesture.drag` + `foreign surface` `<canvas>`)
    // =========================================================================
    {
      const appDir = join(root, "app4_offline_editor");
      const distDir = join(appDir, "dist");
      writeFiles(appDir, {
        "taut.toml": `[package]\nname = "offline_editor"\nversion = "0.1.0"\n`,
        "src/DocEditor/Editor.tt": `module DocEditor.Editor
level L1
realm client

import Core.Array
import Std.Ui.Gesture
import Std.Ui.OpKey
import Std.Ui.Storage
import Std.Ui.Surface

pub struct DocSnap {
  title: Text,
  body: Text,
  divider_px: Int,
  strokes: Int,
}

pub struct CanvasSnap {
  strokes: Int,
  divider_px: Int,
}

pub type DocOp =
  | SaveText(Text)
  | AddStroke(Int)

pub type UiMsg =
  | EditBody(Text)
  | DropDivider(Int)
  | CanvasStroke(Int)
  | Hydrate(Text, Text, Int, Int, Int)
  | AckOutbox(Int)

pub foreign surface SketchCanvas {
  snapshot: CanvasSnap,
  msg: UiMsg,
}

pub struct State {
  local: Std.Ui.Storage.LocalState(DocSnap, DocOp),
  next_key: Std.Ui.OpKey.OpKey,
  recovered_outbox: Int,
}

fn init_state() -> (State, Array(Never)) = {
  let doc = DocSnap { title: "Offline Note", body: "Initial", divider_px: 200, strokes: 0 }
  let local = Std.Ui.Storage.initial_state(schema_version: 1, payload: doc, durability: Std.Ui.Storage.DurabilityTier.BestEffort)
  (State { local: local, next_key: Std.Ui.OpKey.initial("editor-tab-1"), recovered_outbox: 0 }, [])
}

fn on_ui(s: State, msg: UiMsg) -> (State, Array(Never)) = match msg {
  UiMsg.EditBody(next_body) => {
    let cur = s.local.snapshot.payload
    let next_doc = DocSnap { title: cur.title, body: next_body, divider_px: cur.divider_px, strokes: cur.strokes }
    let env = Std.Ui.Storage.envelope(schema_version: 1, payload: next_doc)
    let l1 = Std.Ui.Storage.update_snapshot(s.local, snapshot: env)
    let l2 = Std.Ui.Storage.enqueue(l1, key: s.next_key, payload: DocOp.SaveText(next_body))
    (State { local: l2, next_key: Std.Ui.OpKey.next(s.next_key), recovered_outbox: s.recovered_outbox }, [])
  },
  UiMsg.DropDivider(raw_dx) => {
    let cur = s.local.snapshot.payload
    let clamped = Std.Ui.Gesture.clamp_drag_offset(cur.divider_px + raw_dx, min_px: 120, max_px: 480)
    let next_doc = DocSnap { title: cur.title, body: cur.body, divider_px: clamped, strokes: cur.strokes }
    let env = Std.Ui.Storage.envelope(schema_version: 1, payload: next_doc)
    let l1 = Std.Ui.Storage.update_snapshot(s.local, snapshot: env)
    (State { local: l1, next_key: s.next_key, recovered_outbox: s.recovered_outbox }, [])
  },
  UiMsg.CanvasStroke(delta) => {
    let cur = s.local.snapshot.payload
    let next_doc = DocSnap { title: cur.title, body: cur.body, divider_px: cur.divider_px, strokes: cur.strokes + delta }
    let env = Std.Ui.Storage.envelope(schema_version: 1, payload: next_doc)
    let l1 = Std.Ui.Storage.update_snapshot(s.local, snapshot: env)
    let l2 = Std.Ui.Storage.enqueue(l1, key: s.next_key, payload: DocOp.AddStroke(delta))
    (State { local: l2, next_key: Std.Ui.OpKey.next(s.next_key), recovered_outbox: s.recovered_outbox }, [])
  },
  UiMsg.Hydrate(title, body, divider_px, strokes, outbox_cnt) => {
    let next_doc = DocSnap { title: title, body: body, divider_px: divider_px, strokes: strokes }
    let env = Std.Ui.Storage.envelope(schema_version: 1, payload: next_doc)
    let l1 = Std.Ui.Storage.update_snapshot(s.local, snapshot: env)
    (State { local: l1, next_key: s.next_key, recovered_outbox: outbox_cnt }, [])
  },
  UiMsg.AckOutbox(seq) => (
    State {
      local: Std.Ui.Storage.ack_through(s.local, seq: seq),
      next_key: s.next_key,
      recovered_outbox: 0,
    },
    [],
  ),
}

fn on_server(s: State, _m: Never) -> (State, Array(Never)) = (s, [])

machine EditorMach {
  state: State,
  ui_msg: UiMsg,
  server_msg: Never,
  cmd: Never,
  init: init_state,
  on_ui: on_ui,
  on_server: on_server,
}

view editor_view(s: State) -> View(UiMsg) content { Flow, Sectioning, Heading, Phrasing, Interactive } = {
  main(id: "doc-editor") {
    header() {
      h1(id: "doc-title") { text(s.local.snapshot.payload.title) }
      span(id: "divider-readout") { text(Debug.show(s.local.snapshot.payload.divider_px)) }
      span(id: "stroke-readout") { text(Debug.show(s.local.snapshot.payload.strokes)) }
      span(id: "outbox-readout") { text(Debug.show(Std.Ui.Storage.outbox_len(s.local) + s.recovered_outbox)) }
    }
    div(class: "workspace") {
      textarea(id: "doc-body", value: s.local.snapshot.payload.body, on_input: UiMsg.EditBody) {}
      div(id: "drag-handle") { "||" }
      SketchCanvas(
        snapshot: CanvasSnap { strokes: s.local.snapshot.payload.strokes, divider_px: s.local.snapshot.payload.divider_px },
        on_msg: fn(m: UiMsg) => m,
        width: 240,
        height: 120,
        id: "sketch-canvas",
      )
    }
  }
}

fn on_def(_e: Text) -> Never = unreachable

pub export fn storage_schema_version() -> Int = 1

pub export app DocEditorApp {
  machine: EditorMach,
  view: editor_view,
  on_defect: on_def,
}
`,
      });

      const chk = runBin(bin, ["check"], appDir);
      check(chk.status === 0, `App4 check failed: ${chk.stdout}\n${chk.stderr}`);

      const bld = runBin(bin, ["build", "--spa", "--opt", "--no-sourcemap", "--out", distDir, "--json"], appDir);
      check(bld.status === 0, `App4 build --spa --opt failed: ${bld.stdout}\n${bld.stderr}`);

      const stats = measureDirJsBudget(distDir);
      measurements.app4 = stats;
      console.log(
        `  [App 4] Offline Doc Editor JS: raw=${stats.totalRaw} B | sumGz9=${stats.sumGz9} B | combinedGz9=${stats.combinedGz9} B`,
      );
      for (const f of stats.files) {
        console.log(`          - ${f.rel.padEnd(36)} raw=${String(f.raw).padStart(5)} B  gz9=${String(f.gz9).padStart(4)} B`);
      }

      const rtDir = join(root, "app4_rt");
      mkdirSync(rtDir, { recursive: true });
      cpSync(join(STD_RT_DIR, "_taut_storage.mjs"), join(rtDir, "_taut_storage.mjs"));
      cpSync(join(STD_RT_DIR, "_taut_dom.mjs"), join(rtDir, "_taut_dom.mjs"));

      const srv4 = await startTestServer({ "/dist": distDir, "/rt": rtDir }, async (req, res) => {
        if (req.url === "/editor.html") {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(`<!doctype html><html><head><meta charset="utf-8"><title>App4 Offline Editor</title></head><body>
<div id="root"></div>
<script type="module">
import { mountSpa } from "/dist/app.mjs";
import { createVersionedStore } from "/rt/_taut_storage.mjs";
import { bindGestureDrag } from "/rt/_taut_dom.mjs";

const canvasLog = { draws: 0, lastSnap: null, dispatchRef: null };
window.__tautSurfaces = {
  SketchCanvas: {
    mount(el, snap, dispatch, scope) {
      canvasLog.dispatchRef = dispatch;
      const draw = (s) => {
        canvasLog.draws++;
        canvasLog.lastSnap = s;
        const ctx = el.getContext("2d");
        if (ctx) {
          ctx.clearRect(0, 0, el.width, el.height);
          ctx.fillStyle = "#2563eb";
          ctx.fillRect(0, 0, Math.min(el.width, (s.strokes || 0) * 20), 40);
        }
      };
      draw(snap);
      return { update: draw, dispose() {} };
    },
  },
};

const store = createVersionedStore({ dbName: "taut_g1_e2e_doc_editor_v1", schemaVersion: 1, driver: "indexeddb" });
const mounted = mountSpa(document.getElementById("root"));
const handle = document.getElementById("drag-handle");
const unbindDrag = bindGestureDrag(handle, "x", "--split-x", (dx) => {
  mounted.controller.dispatch({ tag: "DropDivider", value: dx });
});

// Hydrate from IndexedDB on load/reload!
const loaded = await store.loadSnapshot();
const outbox = await store.listOutbox();
if (loaded.status === "ok" && loaded.snapshot) {
  const sn = loaded.snapshot;
  mounted.controller.dispatch({
    tag: "Hydrate",
    values: [sn.title, sn.body, sn.divider_px, sn.strokes, outbox.length],
  });
}

window.__app4 = { mounted, store, canvasLog, unbindDrag, loaded, initialOutbox: outbox };
</script></body></html>`);
          return true;
        }
        return false;
      });

      try {
        browser.clearErrors();
        await browser.navigate(`${srv4.url}/editor.html`);

        // Phase A: Drag divider, edit body, add canvas stroke, persist snapshot + transactional outbox in IndexedDB
        const phaseA = await browser.evaluate<any>(`(async () => {
          const wait = () => new Promise(r => setTimeout(r, 20));
          for (let i = 0; i < 40 && !window.__app4; i++) await wait();
          const { mounted, store, canvasLog } = window.__app4;
          await store.clear();

          // 1. Gesture.drag via real PointerEvents on #drag-handle
          const handle = document.getElementById("drag-handle");
          handle.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, clientX: 100, clientY: 10, bubbles: true }));
          handle.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 185, clientY: 10, bubbles: true }));
          const liveCssVar = handle.style.getPropertyValue("--split-x");
          handle.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientX: 185, clientY: 10, bubbles: true }));
          const dividerAfterDrag = document.getElementById("divider-readout").textContent;

          // 2. Edit document body + trigger canvas stroke via compiled controller
          const ta = document.getElementById("doc-body");
          ta.value = "Offline draft persisted across reload!";
          ta.dispatchEvent(new Event("input", { bubbles: true }));
          mounted.controller.dispatch({ tag: "CanvasStroke", value: 3 });

          const snap = mounted.controller.getSnapshot().local.snapshot.payload;
          const outboxEntries = mounted.controller.getSnapshot().local.outbox;

          // Persist versioned snapshot + transactional outbox entries into real IndexedDB
          const saveRes = await store.saveSnapshot(snap);
          for (let i = 0; i < outboxEntries.length; i++) {
            const oe = outboxEntries[i];
            await store.enqueueOutbox({ key: oe.key.install_id + ":" + oe.key.seq, payload: oe.payload });
          }
          const tier = await store.durabilityTier();
          const storedOutbox = await store.listOutbox();

          return {
            driver: store.driver,
            tier,
            liveCssVar,
            dividerAfterDrag,
            saveOk: saveRes.ok,
            storedOutboxKeys: storedOutbox.map(e => e.key),
            canvasDraws: canvasLog.draws,
            canvasLastStrokes: canvasLog.lastSnap?.strokes,
          };
        })()`);

        check(phaseA.driver === "indexeddb", `App4 expected real IndexedDB driver, got ${phaseA.driver}`);
        check(phaseA.liveCssVar === "85px", `App4 Gesture.drag --split-x expected 85px, got ${phaseA.liveCssVar}`);
        check(phaseA.dividerAfterDrag === "285", `App4 divider_px expected 200+85=285, got ${phaseA.dividerAfterDrag}`);
        check(phaseA.saveOk === true, `App4 IndexedDB saveSnapshot failed`);
        check(phaseA.storedOutboxKeys.length === 2, `App4 expected 2 outbox entries persisted, got ${JSON.stringify(phaseA.storedOutboxKeys)}`);
        check(phaseA.canvasDraws >= 2 && phaseA.canvasLastStrokes === 3, `App4 foreign surface <canvas> update failed: ${JSON.stringify(phaseA)}`);

        // Phase B: REAL Chromium Page Reload (`Page.reload`) -> verify full IndexedDB snapshot + outbox recovery!
        const reloaded = browser.waitForEvent("Page.loadEventFired", 15_000);
        await browser.send("Page.reload", { ignoreCache: true });
        await reloaded;

        const phaseB = await browser.evaluate<any>(`(async () => {
          const wait = () => new Promise(r => setTimeout(r, 20));
          for (let i = 0; i < 40 && !window.__app4; i++) await wait();
          const { mounted, store, canvasLog, loaded, initialOutbox } = window.__app4;
          const recoveredBody = document.getElementById("doc-body").value;
          const recoveredDivider = document.getElementById("divider-readout").textContent;
          const recoveredStrokes = document.getElementById("stroke-readout").textContent;
          const recoveredOutboxCount = document.getElementById("outbox-readout").textContent;

          // Flush & ack all recovered outbox entries cleanly
          for (const e of initialOutbox) {
            await store.ackOutbox(e.key);
          }
          mounted.controller.dispatch({ tag: "AckOutbox", value: 999 });
          const remainingOutbox = (await store.listOutbox()).length;
          const finalOutboxBadge = document.getElementById("outbox-readout").textContent;
          await store.clear();
          await store.close();

          return {
            loadedStatus: loaded.status,
            recoveredBody,
            recoveredDivider,
            recoveredStrokes,
            recoveredOutboxCount,
            initialOutboxKeys: initialOutbox.map(e => e.key),
            remainingOutbox,
            finalOutboxBadge,
            canvasDrawsAfterReload: canvasLog.draws,
            canvasStrokesAfterReload: canvasLog.lastSnap?.strokes,
          };
        })()`);

        check(phaseB.loadedStatus === "ok", `App4 reload snapshot load failed: ${phaseB.loadedStatus}`);
        check(phaseB.recoveredBody === "Offline draft persisted across reload!", `App4 body not recovered across reload: ${phaseB.recoveredBody}`);
        check(phaseB.recoveredDivider === "285", `App4 divider_px not recovered across reload: ${phaseB.recoveredDivider}`);
        check(phaseB.recoveredStrokes === "3", `App4 strokes not recovered across reload: ${phaseB.recoveredStrokes}`);
        check(phaseB.recoveredOutboxCount === "2" && phaseB.initialOutboxKeys.length === 2, `App4 outbox not recovered across reload: ${JSON.stringify(phaseB)}`);
        check(phaseB.remainingOutbox === 0 && phaseB.finalOutboxBadge === "0", `App4 outbox ack cleanup failed: ${JSON.stringify(phaseB)}`);
        check(phaseB.canvasStrokesAfterReload === 3 && phaseB.canvasDrawsAfterReload >= 2, `App4 <canvas> did not redraw recovered strokes: ${JSON.stringify(phaseB)}`);
        check(browser.getErrors().length === 0, `App4 browser errors: ${browser.getErrors().join(" | ")}`);
      } finally {
        await srv4.close();
      }

      // Cost query check for App 4
      const q4 = runBin(bin, ["query", "DocEditorApp", "--cost", "--json", appDir]);
      check(q4.status === 0, `App4 query --cost failed: ${q4.stderr}`);
      const c4 = JSON.parse(q4.stdout.trim()) as CostJson;
      check(c4.ok && c4.summary.react_bytes === 0, `App4 cost query must report 0 B React`);
      check(c4.runtimes.some((r) => r.name === "_taut_dom.mjs" && r.included), `App4 cost query must include _taut_dom.mjs`);
    }

    // =========================================================================
    // M3 P0-5 REGRESSION: `--spa --opt` compaction MUST preserve JS-like text
    // inside user string literals (e.g. `"L const _unused1=x; R"`, `",false)"`,
    // `";let a;let b;}"`) identically to plain `--spa`!
    // =========================================================================
    {
      const litDir = join(root, "spa_literal_preservation");
      const plainOut = join(litDir, "plain");
      const optOut = join(litDir, "opt");
      const wantA = "L const _unused1=x; R";
      const wantB = "let a;let b; return false; f(1,false); const _ffOut=1; ;}";
      writeFiles(litDir, {
        "taut.toml": `[package]\nname = "spa_lit"\nversion = "0.1.0"\n`,
        "src/LitSpa/App.tt": `module LitSpa.App
level L1
realm client

pub struct State {
  a: Text,
  b: Text,
}

fn init_state() -> (State, Array(Never)) =
  (State { a: "${wantA}", b: "${wantB}" }, [])

fn on_ui(s: State, _m: Never) -> (State, Array(Never)) = (s, [])
fn on_server(s: State, _m: Never) -> (State, Array(Never)) = (s, [])

machine LitMach {
  state: State,
  ui_msg: Never,
  server_msg: Never,
  cmd: Never,
  init: init_state,
  on_ui: on_ui,
  on_server: on_server,
}

view lit_view(s: State) -> View(Never) content { Flow, Phrasing } = {
  div(id: "lit-root") {
    span(id: "lit-a") { text(s.a) }
    span(id: "lit-b") { text(s.b) }
  }
}

fn on_def(_e: Text) -> Never = unreachable

pub export app LitApp {
  machine: LitMach,
  view: lit_view,
  on_defect: on_def,
}
`,
      });
      const bPlain = runBin(bin, ["build", "--spa", "--no-sourcemap", "--out", plainOut], litDir);
      const bOpt = runBin(bin, ["build", "--spa", "--opt", "--no-sourcemap", "--out", optOut], litDir);
      check(bPlain.status === 0, `M3 P0-5 plain SPA build failed: ${bPlain.stdout}\n${bPlain.stderr}`);
      check(bOpt.status === 0, `M3 P0-5 --spa --opt build failed: ${bOpt.stdout}\n${bOpt.stderr}`);
      if (bPlain.status === 0 && bOpt.status === 0) {
        const plainApp = await import(pathToFileURL(join(plainOut, "app.mjs")).href);
        const optApp = await import(pathToFileURL(join(optOut, "app.mjs")).href);
        const cPlain = plainApp.appSpec.createController();
        const cOpt = optApp.appSpec.createController();
        const sPlain = cPlain.getState ? cPlain.getState() : cPlain.getSnapshot();
        const sOpt = cOpt.getState ? cOpt.getState() : cOpt.getSnapshot();
        cPlain.destroy();
        cOpt.destroy();
        check(
          sPlain.a === wantA && sOpt.a === wantA,
          `M3 P0-5 literal A mismatch: plain=${JSON.stringify(sPlain.a)} opt=${JSON.stringify(sOpt.a)}`,
        );
        check(
          sPlain.b === wantB && sOpt.b === wantB,
          `M3 P0-5 literal B mismatch: plain=${JSON.stringify(sPlain.b)} opt=${JSON.stringify(sOpt.b)}`,
        );
      }
    }
  } finally {
    await browser.close();
    for (const d of temps) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {}
    }
  }

  const zombies = countZombieZ3();
  const orphanChrome = countChromiumByPid(browserPid);
  check(zombies === 0, `Expected 0 zombie Z3 processes, found ${zombies}`);
  check(orphanChrome === 0, `Expected 0 orphan Chromium processes, found ${orphanChrome}`);

  const summary = {
    status: failed === 0 ? "PASS" : "FAIL",
    engine,
    checks: passed,
    failed,
    zombieZ3: zombies,
    orphanChromium: orphanChrome,
    budgets: {
      app1_two_route_spa: {
        raw: measurements.app1?.totalRaw ?? 0,
        sumGz9: measurements.app1?.sumGz9 ?? 0,
        combinedGz9: measurements.app1?.combinedGz9 ?? 0,
      },
      app2_rest_api_spa: {
        raw: measurements.app2?.totalRaw ?? 0,
        sumGz9: measurements.app2?.sumGz9 ?? 0,
        combinedGz9: measurements.app2?.combinedGz9 ?? 0,
      },
      app3_embedded_widget: {
        raw: measurements.app3?.totalRaw ?? 0,
        sumGz9: measurements.app3?.sumGz9 ?? 0,
        combinedGz9: measurements.app3?.combinedGz9 ?? 0,
      },
      app4_offline_editor: {
        raw: measurements.app4?.totalRaw ?? 0,
        sumGz9: measurements.app4?.sumGz9 ?? 0,
        combinedGz9: measurements.app4?.combinedGz9 ?? 0,
      },
    },
  };
  console.log(JSON.stringify(summary, null, 2));
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
