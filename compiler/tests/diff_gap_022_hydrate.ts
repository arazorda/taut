/**
 * GAP-022 Differential & Real Headless Chromium Verification Suite
 * (`compiler/tests/diff_gap_022_hydrate.ts`)
 *
 * Verifies real in-place hydration for UNWRAPPED compiler-emitted `_dom$...` (`<view>Block`)
 * views AND honest `_taut_hydrate.mjs` (`hydrateDirect`) fallback / node-identity semantics:
 *   1. Exact `spliit-taut` repro (`Probe.App`: `probe_view`) with UNWRAPPED `_dom$...` block:
 *      - `adoptedInPlace === true`
 *      - `querySelectorAll('#m').length === 1` and `querySelectorAll('#b').length === 1` (ZERO duplication!)
 *      - `querySelector('#m') === ssrMain` and `querySelector('#b') === ssrBtn` (exact DOM identity!)
 *      - Clicking `ssrBtn` dispatches `UiMsg.Inc` and updates `ssrBtn.textContent` in-place while
 *        preserving `querySelector('#b') === ssrBtn`!
 *   2. Rich view with dynamic attributes/classes/style_vars, `match` arms (with pattern bindings
 *      and arm switching), `if`/`else`, keyed `for` list (with selection, click, reorder, delete),
 *      nested sub-`view` call (multi-param), adjacent static+dynamic+empty text, SVG subtree
 *      (`namespaceURI === "http://www.w3.org/2000/svg"`), and `<input>`/`<textarea>` pre-hydration
 *      user typing preservation on the EXACT adopted SSR DOM nodes!
 *   3. `opts.initialPatch === false` — event handlers on adopted SSR elements work immediately!
 *   4. Negative tests:
 *      - Empty `rootEl` -> single copy created, `adoptedInPlace === false`
 *      - Mismatched SSR DOM (`<div id="wrong">`) -> single copy (zero duplication!), `adoptedInPlace === false`
 *      - Truncated SSR DOM (`<main id="m"><h1>Probe</h1></main>`) -> single copy, `adoptedInPlace === false`
 *      - Non-hydrating block factory (no `.hydrate`, only `.create`) -> `rootEl` cleared before
 *        `create`, single copy (zero duplication!), `adoptedInPlace === false`
 *      - Pre-adopting factory without `.hydrate` returning existing SSR nodes in `.nodes` ->
 *        `adoptedInPlace === true`, exact identity preserved, zero duplication!
 *
 * Dual-engine verified on BOTH Node and Bun + Real Headless Chromium CDP:
 *   node compiler/tests/diff_gap_022_hydrate.ts [--bin <path-to-tautc>]
 *   bun run compiler/tests/diff_gap_022_hydrate.ts [--bin <path-to-tautc>]
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CdpBrowser, startTestServer } from "./helpers/browser_cdp.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const STD_DIR = resolve(REPO_ROOT, "std");
const STD_RT_DIR = resolve(STD_DIR, "runtime");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const engine = isBun
  ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}`
  : `Node ${process.version}`;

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
  for (const cand of [
    "/tmp/tautc-gap022",
    resolve(COMPILER_DIR, "tautc"),
  ]) {
    if (existsSync(cand)) return cand;
  }
  const out = join(mkTmp("tautc_gap022_bin_"), "tautc");
  const br = spawnSync(
    "blood",
    ["build", "--release", "--opt", "3", "--lto", "thin", "-o", out, "taut_driver.main"],
    { cwd: COMPILER_DIR, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  if (br.status !== 0) {
    throw new Error(`blood build failed:\n${br.stdout}\n${br.stderr}`);
  }
  return out;
}

function resolveStdDirForCompile(): string {
  try {
    const manifest = JSON.parse(readFileSync(join(STD_DIR, "manifest.json"), "utf8")) as {
      files: Array<{ path: string; sha256: string }>;
    };
    const allMatch = manifest.files.every((entry) => {
      const p = join(STD_DIR, entry.path);
      if (!existsSync(p)) return false;
      return createHash("sha256").update(readFileSync(p)).digest("hex") === entry.sha256;
    });
    if (allMatch) return STD_DIR;
    // Pre-pin worktree fallback: build a temp std/ matching pinned manifest.json for tautc check/build
    // while the test itself serves live std/runtime/_taut_hydrate.mjs.
    const pinStd = mkTmp("taut_gap022_pin_std_");
    cpSync(join(STD_DIR, "manifest.json"), join(pinStd, "manifest.json"));
    for (const entry of manifest.files) {
      const dst = join(pinStd, entry.path);
      mkdirSync(dirname(dst), { recursive: true });
      const livePath = join(STD_DIR, entry.path);
      const liveBuf = existsSync(livePath) ? readFileSync(livePath) : null;
      if (liveBuf && createHash("sha256").update(liveBuf).digest("hex") === entry.sha256) {
        writeFileSync(dst, liveBuf);
        continue;
      }
      const blob = spawnSync("git", ["show", `HEAD:std/${entry.path}`], {
        cwd: REPO_ROOT,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (blob.status === 0 && blob.stdout && createHash("sha256").update(blob.stdout).digest("hex") === entry.sha256) {
        writeFileSync(dst, blob.stdout);
      } else if (liveBuf) {
        writeFileSync(dst, liveBuf);
      }
    }
    return pinStd;
  } catch {
    return STD_DIR;
  }
}

let COMPILE_STD_DIR = "";

function runBin(
  bin: string,
  args: string[],
  cwd?: string,
): { status: number | null; stdout: string; stderr: string } {
  if (!COMPILE_STD_DIR) COMPILE_STD_DIR = resolveStdDirForCompile();
  const fullArgs = ["--std-dir", COMPILE_STD_DIR, ...args];
  const r = spawnSync(bin, fullArgs, {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 120_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function countChromiumByPid(pid: number): number {
  if (!pid) return 0;
  const r = spawnSync("ps", ["-p", String(pid), "-o", "pid="], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim().length > 0 ? 1 : 0;
}

// =============================================================================
// 1. Exact spliit-taut Repro Module (`Probe.App`)
// =============================================================================
const PROBE_APP_TT = `module Probe.App
level L1
realm client

import Core.Int

pub struct State {
  count: Int,
}

pub type UiMsg =
  | Inc

pub type ServerMsg =
  | Noop

pub type Cmd =
  | Nothing

fn init_app() -> (State, Array(Cmd))
= (State { count: 1 }, [])

fn on_app_ui(
  state: State,
  msg: UiMsg,
) -> (State, Array(Cmd))
= match msg {
  UiMsg.Inc => (State { count: state.count + 1 }, []),
}

fn on_app_server(
  state: State,
  msg: ServerMsg,
) -> (State, Array(Cmd))
= match msg {
  ServerMsg.Noop => (state, []),
}

fn perform_cmd(
  cmd: Cmd,
) -> ServerMsg
  uses { Host, Async }
= match cmd {
  Cmd.Nothing => ServerMsg.Noop,
}

machine ProbeMach {
  state: State,
  ui_msg: UiMsg,
  server_msg: ServerMsg,
  cmd: Cmd,
  init: init_app,
  on_ui: on_app_ui,
  on_server: on_app_server,
}

pub view probe_view(
  s: State,
) -> View(UiMsg) content { Flow, Sectioning, Heading, Phrasing, Interactive, Form, Label } = {
  main(id: "m") {
    h1() {
      "Probe"
    }
    button(kind: Button, id: "b", on_click: UiMsg.Inc) {
      text(Int.to_text(s.count))
    }
  }
}

fn on_def(
  _err: Text,
) -> ServerMsg
= ServerMsg.Noop

pub export app ProbeApp {
  machine: ProbeMach,
  view: probe_view,
  perform: perform_cmd,
  on_defect: on_def,
}
`;

// =============================================================================
// 2. Rich Hydration Module (`Rich.App`): dynamic attrs, match, if, keyed list,
//    sub-view, adjacent/empty text, SVG, and pre-hydration input edits!
// =============================================================================
const RICH_APP_TT = `module Rich.App
level L1
realm client

import Core.Array
import Core.ArrayBuilder
import Core.Int

pub struct Item {
  id: Int,
  title: Text,
}

pub type Status =
  | Ready(Text)
  | Busy(Int)
  | Done

pub struct RichState {
  count: Int,
  active: Bool,
  status: Status,
  selected_id: Int,
  items: Array(Item),
  draft_name: Text,
  draft_rev: Int,
  note: Text,
  empty_note: Text,
}

pub type RichMsg =
  | Inc
  | ToggleActive
  | NextStatus
  | SelectItem(Int)
  | ReverseItems
  | DropItem(Int)
  | SetNote(Text)

pub fn init_rich() -> RichState = RichState {
  count: 10,
  active: true,
  status: Status.Ready("Alpha & <Beta>"),
  selected_id: 2,
  items: [
    Item { id: 1, title: "First" },
    Item { id: 2, title: "Second" },
    Item { id: 3, title: "Third" },
  ],
  draft_name: "ServerName",
  draft_rev: 0,
  note: "ServerNote",
  empty_note: "",
}

fn rev_items(b: ArrayBuilder(Item), xs: Array(Item), i: Int) -> () = {
  if i < 0 {
    ()
  } else {
    ArrayBuilder.push(b, xs[i])
    rev_items(b: b, xs: xs, i: i - 1)
  }
}

fn drop_items(b: ArrayBuilder(Item), xs: Array(Item), i: Int, n: Int, id: Int) -> () = {
  if i >= n {
    ()
  } else {
    let it = xs[i]
    if it.id != id { ArrayBuilder.push(b, it) } else { () }
    drop_items(b: b, xs: xs, i: i + 1, n: n, id: id)
  }
}

pub fn step_rich(s: RichState, msg: RichMsg) -> RichState = match msg {
  RichMsg.Inc => RichState { ..s, count: s.count + 1 },
  RichMsg.ToggleActive => RichState { ..s, active: !s.active },
  RichMsg.NextStatus => {
    let ns = match s.status {
      Status.Ready(_) => Status.Busy(s.count),
      Status.Busy(_) => Status.Done,
      Status.Done => Status.Ready("Back-" ++ Int.to_text(s.count)),
    }
    RichState { ..s, status: ns }
  },
  RichMsg.SelectItem(id) => RichState { ..s, selected_id: id },
  RichMsg.ReverseItems => {
    let n = Array.len(s.items)
    let next: Array(Item) = Array.build(fn(b: ArrayBuilder(Item)) => rev_items(b: b, xs: s.items, i: n - 1))
    RichState { ..s, items: next }
  },
  RichMsg.DropItem(id) => {
    let n = Array.len(s.items)
    let next: Array(Item) = Array.build(fn(b: ArrayBuilder(Item)) => drop_items(b: b, xs: s.items, i: 0, n: n, id: id))
    RichState { ..s, items: next }
  },
  RichMsg.SetNote(v) => RichState { ..s, note: v },
}

pub view badge_view(label: Text, n: Int) -> View(RichMsg) content { Flow, Phrasing, Interactive } = {
  span(id: "sub-badge", class: "badge") {
    text(label)
    ": #"
    text(Int.to_text(n))
  }
}

pub view rich_view(s: RichState) -> View(RichMsg) content { Flow, Sectioning, Heading, Phrasing, Interactive, Form, Label, Embedded } = {
  section(id: "rich-root", class: if s.active { "panel on" } else { "panel off" }, data_count: Int.to_text(s.count)) {
    h2(id: "rich-title") {
      "Count="
      text(Int.to_text(s.count))
      ""
      text(s.empty_note)
      "!"
    }
    badge_view(label: "Live", n: s.count)
    div(id: "status-box") {
      match s.status {
        Status.Ready(tag) => {
          p(id: "st-ready") { "Ready: " text(tag) }
        },
        Status.Busy(code) => {
          p(id: "st-busy") { "Busy #" text(Int.to_text(code)) }
        },
        Status.Done => {
          p(id: "st-done") { "All Done" }
        },
      }
    }
    div(id: "cond-box") {
      if s.active {
        span(id: "cond-on") { "ACTIVE" }
      } else {
        em(id: "cond-off") { "INACTIVE" }
      }
    }
    ul(id: "item-list") {
      for it in s.items key it.id {
        li(id: "row-" ++ Int.to_text(it.id), class: if it.id == s.selected_id { "item sel" } else { "item" }) {
          span(class: "row-lbl") { text(it.title) }
          button(kind: Button, class: "pick-btn", on_click: RichMsg.SelectItem(it.id)) { "Pick" }
        }
      }
    }
    div(id: "form-box") {
      label(html_for: "draft-in") { "Name" }
      input(id: "draft-in", kind: "text", default_value: s.draft_name, data_reset_rev: s.draft_rev)
      label(html_for: "note-ta") { "Note" }
      textarea(id: "note-ta", rows: 2, value: s.note, on_input: RichMsg.SetNote)
      select(id: "choice", aria_label: "Choice") {
        option(value: "a", selected: s.active) { "A" }
        option(value: "b", selected: !s.active) { "B" }
      }
    }
    svg(id: "icon-svg", view_box: "0 0 24 24", width: 24, height: 24) {
      circle(id: "icon-dot", cx: 12, cy: 12, r: if s.active { 8 } else { 4 }, fill: "#2563eb")
    }
    button(kind: Button, id: "btn-inc", on_click: RichMsg.Inc) { "Inc" }
    button(kind: Button, id: "btn-status", on_click: RichMsg.NextStatus) { "NextStatus" }
    button(kind: Button, id: "btn-toggle", on_click: RichMsg.ToggleActive) { "Toggle" }
    button(kind: Button, id: "btn-rev", on_click: RichMsg.ReverseItems) { "Reverse" }
  }
}

pub view top_if(s: RichState) -> View(RichMsg) content { Flow, Phrasing, Interactive } = {
  if s.active { button(kind: Button, id: "a", on_click: RichMsg.ToggleActive) { "active" } }
  else { button(kind: Button, id: "b", on_click: RichMsg.ToggleActive) { "inactive" } }
}

pub view top_match(s: RichState) -> View(RichMsg) content { Flow, Phrasing, Interactive } = {
  match s.status {
    Status.Ready(tag) => { span(id: "ready") { text(tag) } },
    Status.Busy(code) => { span(id: "busy") { text(Int.to_text(code)) } },
    Status.Done => { span(id: "done") { "Done" } },
  }
}

pub view top_for(s: RichState) -> View(RichMsg) content { Flow, Phrasing, Interactive } = {
  for it in s.items key it.id {
    button(kind: Button, on_click: RichMsg.SelectItem(it.id)) { text(it.title) }
  }
}

pub view top_view(s: RichState) -> View(RichMsg) content { Flow, Phrasing, Interactive } = {
  badge_view(label: "Count", n: s.count)
}

pub view top_mix(s: RichState) -> View(RichMsg) content { Flow, Phrasing, Interactive } = {
  span() { "before" }
  if s.active { span(id: "m") { "active" } } else { span(id: "o") { "inactive" } }
  span() { "after" }
}
`;

// =============================================================================
// 3. Adjacent Dynamic Text Roots Module (`Edge.App` — Astra P2-5)
// =============================================================================
const EDGE_APP_TT = `module Edge.App
level L1
realm client

pub type M = | Click

pub struct State {
  first: Text,
  second: Text,
  flag: Bool,
}

pub view split(s: State) -> View(M) content { Flow, Phrasing } = {
  div() {
    text(s.first)
    if s.flag { text("yes") } else { text(s.second) }
  }
}

pub view split_match(s: State) -> View(M) content { Flow, Phrasing } = {
  text(s.first)
  match s.flag {
    true => { text("yes") },
    false => { text(s.second) },
  }
}

pub view bare(s: State) -> View(M) content { Flow, Phrasing } = {
  text(s.first)
  text(s.second)
}

pub view choice(s: State) -> View(M) content { Flow, Phrasing } = {
  if s.flag {
    span(id: "a") { "yes" }
  } else {
    span(id: "b") { "no" }
  }
}

pub view nested(s: State) -> View(M) content { Flow, Phrasing } = {
  div() {
    bare(s: s)
    choice(s: s)
  }
}
`;

function buildTestPageHtml(): string {
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>GAP-022 In-Place Hydration Verification</title></head>
<body>
  <div id="probe-root"></div>
  <div id="rich-root-host"></div>
  <div id="neg-empty"></div>
  <div id="neg-mismatch"></div>
  <div id="neg-truncated"></div>
  <div id="neg-nohyd"></div>
  <div id="neg-preadopt"></div>
  <div id="no-init-patch"></div>
  <div id="astra-reg-host"></div>
<script type="module">
import * as ProbePub from "/proj-js/Probe.App.mjs";
import * as ProbeInt from "/proj-js/_internal/Probe.App.mjs";
import * as RichPub from "/proj-js/Rich.App.mjs";
import * as RichInt from "/proj-js/_internal/Rich.App.mjs";
import * as RichOptPub from "/proj-opt/Rich.App.mjs";
import * as RichOptInt from "/proj-opt/_internal/Rich.App.mjs";
import * as EdgePub from "/proj-js/Edge.App.mjs";
import * as EdgeInt from "/proj-js/_internal/Edge.App.mjs";
import { hydrateDirect } from "/std-rt/_taut_hydrate.mjs";

function publicRich(s) {
  return { ...s, items: s.items.map(item => ({ ...item })), status: { tag: "Ready", value: "Alpha & <Beta>" } };
}

function makeCtrl(initState, stepFn) {
  let state = initState;
  let rev = 0;
  const ls = new Set();
  return {
    getSnapshot: () => ({ state, revision: rev }),
    subscribe: (fn) => { ls.add(fn); return () => ls.delete(fn); },
    dispatch(msg) {
      state = stepFn(state, msg);
      rev++;
      for (const f of [...ls]) f();
    },
    dispatchServer() {},
    start() {}, mount() {}, unmount() {}, pause() {},
  };
}

function parseSsrInto(html, el) {
  const doc = new DOMParser().parseFromString(
    "<!doctype html><html><body><div id='h'>" + html + "</div></body></html>",
    "text/html",
  );
  const host = doc.getElementById("h");
  el.textContent = "";
  while (host && host.firstChild) el.appendChild(document.adoptNode(host.firstChild));
}

window.__runGap022 = async function () {
  const results = {};

  // =========================================================================
  // TEST 1: Exact spliit-taut repro with UNWRAPPED _dom$Probe_DApp$probe_view!
  // =========================================================================
  {
    const root = document.getElementById("probe-root");
    const initState = ProbeInt._mk$Probe_DApp$State(1);
    const ssrHtml = ProbePub.probe_viewSsr({ ...initState });
    parseSsrInto(ssrHtml, root);

    const ssrMain = root.querySelector("#m");
    const ssrH1 = root.querySelector("h1");
    const ssrBtn = root.querySelector("#b");
    const ssrBtnText = ssrBtn.firstChild;

    const ctrl = makeCtrl(initState, (s, msg) => ProbeInt._fn$Probe_DApp$on_app_ui$raw(s, msg)[0]);
    const unwrappedBlock = ProbeInt["_dom$Probe_DApp$probe_view"];
    const res = hydrateDirect(root, ctrl, unwrappedBlock, { attachStream: false });

    const mainsAfterHyd = root.querySelectorAll("#m").length;
    const btnsAfterHyd = root.querySelectorAll("#b").length;
    const sameMainHyd = root.querySelector("#m") === ssrMain;
    const sameH1Hyd = root.querySelector("h1") === ssrH1;
    const sameBtnHyd = root.querySelector("#b") === ssrBtn;
    const sameTextHyd = ssrBtn.firstChild === ssrBtnText;

    // Click the EXACT adopted SSR button!
    ssrBtn.click();
    const afterClick1Text = ssrBtn.textContent;
    const sameBtnAfterClick1 = root.querySelector("#b") === ssrBtn;
    const sameTextAfterClick1 = ssrBtn.firstChild === ssrBtnText;
    const btnsAfterClick1 = root.querySelectorAll("#b").length;

    // Second click!
    ssrBtn.click();
    const afterClick2Text = ssrBtn.textContent;
    const sameBtnAfterClick2 = root.querySelector("#b") === ssrBtn;

    res.destroy();
    results.probe = {
      ssrHtml,
      adoptedInPlace: res.adoptedInPlace,
      mainsAfterHyd,
      btnsAfterHyd,
      sameMainHyd,
      sameH1Hyd,
      sameBtnHyd,
      sameTextHyd,
      afterClick1Text,
      sameBtnAfterClick1,
      sameTextAfterClick1,
      btnsAfterClick1,
      afterClick2Text,
      sameBtnAfterClick2,
      countAfterClicks: ctrl.getSnapshot().state.count,
    };
  }

  // =========================================================================
  // TEST 2: Rich View (dynamic attrs, match, if, keyed for, sub-view, SVG,
  //         adjacent/empty text, pre-hydration <input> & <textarea> typing!)
  // =========================================================================
  {
    const root = document.getElementById("rich-root-host");
    const initState = RichInt._fn$Rich_DApp$init_rich$raw();
    const ssrHtml = RichPub.rich_viewSsr(publicRich(initState));
    parseSsrInto(ssrHtml, root);

    // Capture exact SSR DOM node references BEFORE hydration!
    const ssrSec = root.querySelector("#rich-root");
    const ssrTitle = root.querySelector("#rich-title");
    const ssrBadge = root.querySelector("#sub-badge");
    const ssrReady = root.querySelector("#st-ready");
    const ssrCondOn = root.querySelector("#cond-on");
    const ssrRow1 = root.querySelector("#row-1");
    const ssrRow2 = root.querySelector("#row-2");
    const ssrRow3 = root.querySelector("#row-3");
    const ssrDraft = root.querySelector("#draft-in");
    const ssrTa = root.querySelector("#note-ta");
    const ssrSvg = root.querySelector("#icon-svg");
    const ssrDot = root.querySelector("#icon-dot");
    const ssrBtnInc = root.querySelector("#btn-inc");

    // Simulate pre-hydration user edits on <input> and <textarea> (Opus P2-9 selection preservation)!
    ssrDraft.value = "UserTypedDraft";
    ssrTa.value = "User note!!";
    ssrTa.focus();
    ssrTa.setSelectionRange(3, 5);

    const ctrl = makeCtrl(initState, (s, msg) => RichInt._fn$Rich_DApp$step_rich$raw(s, msg));
    const res = hydrateDirect(root, ctrl, RichInt["_dom$Rich_DApp$rich_view"], { attachStream: false });

    const identityAfterHyd = {
      adoptedInPlace: res.adoptedInPlace,
      rootCount: root.querySelectorAll("#rich-root").length,
      sameSec: root.querySelector("#rich-root") === ssrSec,
      sameTitle: root.querySelector("#rich-title") === ssrTitle,
      sameBadge: root.querySelector("#sub-badge") === ssrBadge,
      sameReady: root.querySelector("#st-ready") === ssrReady,
      sameCondOn: root.querySelector("#cond-on") === ssrCondOn,
      sameRow1: root.querySelector("#row-1") === ssrRow1,
      sameRow2: root.querySelector("#row-2") === ssrRow2,
      sameRow3: root.querySelector("#row-3") === ssrRow3,
      sameDraft: root.querySelector("#draft-in") === ssrDraft,
      sameTa: root.querySelector("#note-ta") === ssrTa,
      sameSvg: root.querySelector("#icon-svg") === ssrSvg,
      sameDot: root.querySelector("#icon-dot") === ssrDot,
      svgNs: ssrSvg.namespaceURI,
      dotNs: ssrDot.namespaceURI,
      draftValuePreserved: ssrDraft.value,
      taValuePreserved: ssrTa.value,
      taSelStart: ssrTa.selectionStart,
      taSelEnd: ssrTa.selectionEnd,
      titleText: ssrTitle.textContent,
      badgeText: ssrBadge.textContent,
      readyText: ssrReady.textContent,
    };

    // 2a. Click Inc button -> updates count attr, title text, and sub-view badge in-place!
    ssrBtnInc.click();
    const afterInc = {
      countAttr: ssrSec.getAttribute("data-count"),
      titleText: ssrTitle.textContent,
      badgeText: ssrBadge.textContent,
      sameSec: root.querySelector("#rich-root") === ssrSec,
      sameBadge: root.querySelector("#sub-badge") === ssrBadge,
      draftStillPreserved: ssrDraft.value,
    };

    // 2b. Click NextStatus -> switches match arm Ready -> Busy -> Done -> Ready!
    root.querySelector("#btn-status").click();
    const statusBusyText = root.querySelector("#st-busy")?.textContent ?? null;
    const readyGone = root.querySelector("#st-ready") === null;
    root.querySelector("#btn-status").click();
    const statusDoneText = root.querySelector("#st-done")?.textContent ?? null;
    root.querySelector("#btn-status").click();
    const statusBackText = root.querySelector("#st-ready")?.textContent ?? null;

    // 2c. Click Toggle -> flips class, if/else branch, and SVG circle r!
    root.querySelector("#btn-toggle").click();
    const afterToggle = {
      secClass: ssrSec.getAttribute("class"),
      condOffText: root.querySelector("#cond-off")?.textContent ?? null,
      condOnGone: root.querySelector("#cond-on") === null,
      dotR: ssrDot.getAttribute("r"),
      sameDot: root.querySelector("#icon-dot") === ssrDot,
    };

    // 2d. Click row-1's Pick button (tests hoisted delegated events on adopted keyed rows!)
    ssrRow1.querySelector(".pick-btn").click();
    const afterPickRow1 = {
      row1Class: ssrRow1.getAttribute("class"),
      row2Class: ssrRow2.getAttribute("class"),
      sameRow1: root.querySelector("#row-1") === ssrRow1,
      sameRow2: root.querySelector("#row-2") === ssrRow2,
    };

    // 2e. Click Reverse -> reorders the EXACT adopted <li> DOM nodes [row-3, row-2, row-1]!
    root.querySelector("#btn-rev").click();
    const listIds = [...root.querySelectorAll("#item-list > li")].map((e) => e.id);
    const sameRowsAfterReverse =
      root.querySelector("#row-1") === ssrRow1 &&
      root.querySelector("#row-2") === ssrRow2 &&
      root.querySelector("#row-3") === ssrRow3;

    // 2f. Delete row 2 via controller dispatch -> leaves [row-3, row-1], exact identity!
    ctrl.dispatch(new RichInt._A$Rich_DApp$RichMsg$DropItem(2));
    const listIdsAfterDrop = [...root.querySelectorAll("#item-list > li")].map((e) => e.id);
    const sameRowsAfterDrop =
      root.querySelector("#row-1") === ssrRow1 &&
      root.querySelector("#row-3") === ssrRow3 &&
      root.querySelector("#row-2") === null;

    res.destroy();
    results.rich = {
      identityAfterHyd,
      afterInc,
      statusBusyText,
      readyGone,
      statusDoneText,
      statusBackText,
      afterToggle,
      afterPickRow1,
      listIds,
      sameRowsAfterReverse,
      listIdsAfterDrop,
      sameRowsAfterDrop,
    };
  }

  // =========================================================================
  // TEST 3: opts.initialPatch === false -> adopted button still dispatches!
  // =========================================================================
  {
    const root = document.getElementById("no-init-patch");
    const initState = RichInt._fn$Rich_DApp$init_rich$raw();
    parseSsrInto(RichPub.rich_viewSsr(publicRich(initState)), root);
    const ssrRow1 = root.querySelector("#row-1");
    const ctrl = makeCtrl(initState, (s, msg) => RichInt._fn$Rich_DApp$step_rich$raw(s, msg));
    const res = hydrateDirect(root, ctrl, RichInt["_dom$Rich_DApp$rich_view"], {
      attachStream: false,
      initialPatch: false,
    });
    // Click dynamic-payload event handler SelectItem(row.id) BEFORE any patch has run!
    ssrRow1.querySelector(".pick-btn").click();
    results.noInitialPatch = {
      adoptedInPlace: res.adoptedInPlace,
      sameRow1: root.querySelector("#row-1") === ssrRow1,
      selectedIdAfterClick: ctrl.getSnapshot().state.selected_id,
      row1Class: ssrRow1.getAttribute("class"),
    };
    res.destroy();
  }

  // =========================================================================
  // TEST 4: Negative tests (empty root, mismatched DOM, truncated DOM,
  //         non-hydrating block factory, pre-adopting factory without .hydrate)
  // =========================================================================
  {
    // 4a. Empty rootEl
    const rEmpty = document.getElementById("neg-empty");
    rEmpty.textContent = "";
    const initState = ProbeInt._mk$Probe_DApp$State(1);
    const cEmpty = makeCtrl(initState, (s, msg) => ProbeInt._fn$Probe_DApp$on_app_ui$raw(s, msg)[0]);
    const resEmpty = hydrateDirect(rEmpty, cEmpty, ProbeInt["_dom$Probe_DApp$probe_view"], { attachStream: false });
    rEmpty.querySelector("#b")?.click();
    results.negEmpty = {
      adoptedInPlace: resEmpty.adoptedInPlace,
      mains: rEmpty.querySelectorAll("#m").length,
      btns: rEmpty.querySelectorAll("#b").length,
      btnTextAfterClick: rEmpty.querySelector("#b")?.textContent,
    };
    resEmpty.destroy();

    // 4b. Mismatched SSR DOM (<div id="wrong">)
    const rMis = document.getElementById("neg-mismatch");
    rMis.innerHTML = '<div id="wrong">Old SSR</div>';
    const cMis = makeCtrl(initState, (s, msg) => ProbeInt._fn$Probe_DApp$on_app_ui$raw(s, msg)[0]);
    const resMis = hydrateDirect(rMis, cMis, ProbeInt["_dom$Probe_DApp$probe_view"], { attachStream: false });
    rMis.querySelector("#b")?.click();
    results.negMismatch = {
      adoptedInPlace: resMis.adoptedInPlace,
      wrongGone: rMis.querySelector("#wrong") === null,
      mains: rMis.querySelectorAll("#m").length,
      btns: rMis.querySelectorAll("#b").length,
      btnTextAfterClick: rMis.querySelector("#b")?.textContent,
    };
    resMis.destroy();

    // 4c. Truncated SSR DOM (<main id="m"><h1>Probe</h1></main> missing <button>)
    const rTrunc = document.getElementById("neg-truncated");
    rTrunc.innerHTML = '<main id="m"><h1>Probe</h1></main>';
    const oldMain = rTrunc.querySelector("#m");
    const cTrunc = makeCtrl(initState, (s, msg) => ProbeInt._fn$Probe_DApp$on_app_ui$raw(s, msg)[0]);
    const resTrunc = hydrateDirect(rTrunc, cTrunc, ProbeInt["_dom$Probe_DApp$probe_view"], { attachStream: false });
    rTrunc.querySelector("#b")?.click();
    results.negTruncated = {
      adoptedInPlace: resTrunc.adoptedInPlace,
      replacedOldMain: rTrunc.querySelector("#m") !== oldMain,
      mains: rTrunc.querySelectorAll("#m").length,
      btns: rTrunc.querySelectorAll("#b").length,
      btnTextAfterClick: rTrunc.querySelector("#b")?.textContent,
    };
    resTrunc.destroy();

    // 4d. Non-hydrating block factory (no .hydrate method, only .create) -> MUST NOT DUPLICATE!
    const rNoHyd = document.getElementById("neg-nohyd");
    rNoHyd.innerHTML = '<main id="m"><h1>Probe</h1><button id="b" type="button">1</button></main>';
    const ssrOldBtn = rNoHyd.querySelector("#b");
    const cNoHyd = makeCtrl({ count: 1 }, (s) => ({ count: s.count + 1 }));
    const nonHydratingFactory = () => {
      let el = null;
      let btn = null;
      return {
        create(parent, dispatch) {
          el = document.createElement("main");
          el.id = "m";
          btn = document.createElement("button");
          btn.id = "b";
          btn.type = "button";
          btn.addEventListener("click", () => dispatch({ tag: "Inc" }));
          el.appendChild(btn);
          parent.appendChild(el);
          return el;
        },
        patch(st) {
          if (btn) btn.textContent = String(st.count);
        },
        destroy() {
          el?.remove();
        },
      };
    };
    const resNoHyd = hydrateDirect(rNoHyd, cNoHyd, nonHydratingFactory, { attachStream: false });
    rNoHyd.querySelector("#b")?.click();
    results.negNoHydrate = {
      adoptedInPlace: resNoHyd.adoptedInPlace,
      mains: rNoHyd.querySelectorAll("#m").length,
      btns: rNoHyd.querySelectorAll("#b").length,
      oldBtnRemoved: !ssrOldBtn.isConnected,
      btnTextAfterClick: rNoHyd.querySelector("#b")?.textContent,
    };
    resNoHyd.destroy();

    // 4e. Pre-adopting factory without .hydrate (adopts via ctx.cursor and exposes .nodes)
    const rPre = document.getElementById("neg-preadopt");
    rPre.innerHTML = '<section id="pre-sec"><span id="pre-val">7</span></section>';
    const preSec = rPre.querySelector("#pre-sec");
    const preVal = rPre.querySelector("#pre-val");
    const cPre = makeCtrl({ n: 7 }, (s) => ({ n: s.n + 1 }));
    const preAdoptFactory = (_rootEl, _dispatch, _init, ctx) => {
      const sec = ctx.cursor.claimElement("section");
      const sp = sec.querySelector("#pre-val");
      return {
        el: sec,
        nodes: [sec],
        patch(st) {
          sp.textContent = String(st.n);
        },
      };
    };
    const resPre = hydrateDirect(rPre, cPre, preAdoptFactory, { attachStream: false });
    cPre.dispatch({});
    results.preAdopt = {
      adoptedInPlace: resPre.adoptedInPlace,
      sameSec: rPre.querySelector("#pre-sec") === preSec,
      sameVal: rPre.querySelector("#pre-val") === preVal,
      secCount: rPre.querySelectorAll("#pre-sec").length,
      valAfterDispatch: preVal.textContent,
    };
    resPre.destroy();
  }

  // =========================================================================
  // TEST 5: Astra P1-1 / P1-3 / P2-5 / P2-6 & Opus P0-1 / P2-9 Regressions!
  // =========================================================================
  {
    const host = document.getElementById("astra-reg-host");
    const initState = ProbeInt._mk$Probe_DApp$State(1);
    const probeHtml = ProbePub.probe_viewSsr({ ...initState });

    // 5a. First-class hydrateProbeApp (P1-1 / Opus P0-1)
    parseSsrInto(probeHtml, host);
    const m0 = host.querySelector("#m");
    const b0 = host.querySelector("#b");
    const hApp = ProbePub.hydrateProbeApp(host, { attachStream: false });
    b0.click();
    const afterAppClick1 = b0.textContent;
    b0.click();
    const afterAppClick2 = b0.textContent;
    const appAdopted = hApp.adoptedInPlace;
    const appSameMain = host.querySelector("#m") === m0;
    const appSameBtn = host.querySelector("#b") === b0;
    const appSnapCount = hApp.controller.getSnapshot().count;
    hApp.unmount();
    results.hydrateApp = {
      appAdopted,
      appSameMain,
      appSameBtn,
      afterAppClick1,
      afterAppClick2,
      appSnapCount,
      remainingAfterUnmount: host.children.length,
    };

    // 5b. Probe partial / duplicate / stale static text / wrong static id / failedWithoutPatch
    const probeVariants = {
      extraRoot: probeHtml + probeHtml,
      extraChild: probeHtml.replace("</main>", '<button id="b">old</button></main>'),
      staleTitle: probeHtml.replace("Probe", "Stale"),
      truncatedTitle: probeHtml.replace("Probe", ""),
      wrongId: probeHtml.replace('id="b"', 'id="old"'),
      failedWithoutPatch: "",
    };
    results.probeVariants = {};
    for (const [k, mk] of Object.entries(probeVariants)) {
      host.innerHTML = mk;
      const c = makeCtrl(initState, (s, msg) => ProbeInt._fn$Probe_DApp$on_app_ui$raw(s, msg)[0]);
      const h = hydrateDirect(host, c, ProbeInt["_dom$Probe_DApp$probe_view"], {
        attachStream: false,
        initialPatch: k !== "failedWithoutPatch",
      });
      const beforeClickHtml = host.innerHTML;
      host.querySelector("#b")?.click();
      results.probeVariants[k] = {
        adopt: h.adoptedInPlace,
        beforeClickHtml,
        afterClickHtml: host.innerHTML,
        mains: host.querySelectorAll("main").length,
        btns: host.querySelectorAll("button").length,
        h1: host.querySelector("h1")?.textContent,
        btnId: host.querySelector("button")?.id,
        btnText: host.querySelector("button")?.textContent,
      };
      h.destroy();
      results.probeVariants[k].remaining = host.children.length;
    }

    // 5c. Custom duplicating hydrate -> adoptedInPlace must be false AND no duplicate <main> left!
    host.innerHTML = probeHtml;
    const cDup = makeCtrl(initState, (s, msg) => ProbeInt._fn$Probe_DApp$on_app_ui$raw(s, msg)[0]);
    const hDup = hydrateDirect(host, cDup, () => ({
      hydrate(r) { r.insertAdjacentHTML("beforeend", probeHtml); },
    }), { attachStream: false });
    results.customDupHydrate = {
      adopt: hDup.adoptedInPlace,
      mains: host.querySelectorAll("main").length,
      html: host.innerHTML,
    };
    hDup.destroy();

    // 5d. Keyed for mismatch (lessBefore [1,2,3]->[1,3], dropAll [1,2,3]->[]), <foreignObject>,
    //     and noPatch (initialPatch: false preserving all 3 pre-boot edits + textarea selection across Inc!)
    const richInit = RichInt._fn$Rich_DApp$init_rich$raw();
    const richStep = (s, msg) => RichInt._fn$Rich_DApp$step_rich$raw(s, msg);
    const richSsr = RichPub.rich_viewSsr(publicRich(richInit));
    results.richEdge = {};
    for (const key of ["lessBefore", "dropAll", "foreignObject", "noPatch"]) {
      let clientSt = richInit;
      if (key === "lessBefore") clientSt = richStep(richInit, new RichInt._A$Rich_DApp$RichMsg$DropItem(2));
      if (key === "dropAll") clientSt = { ...richInit, items: [] };
      host.innerHTML = richSsr;
      const dIn = host.querySelector("#draft-in");
      const nTa = host.querySelector("#note-ta");
      const ch = host.querySelector("#choice");
      dIn.value = "Keep Draft";
      nTa.value = "User note";
      ch.value = "b";
      nTa.focus();
      nTa.setSelectionRange(1, 4);
      if (key === "foreignObject") {
        host.querySelector("svg").insertAdjacentHTML("beforeend", "<foreignObject><div>old</div></foreignObject>");
      }
      const c = makeCtrl(clientSt, richStep);
      const h = hydrateDirect(host, c, RichInt["_dom$Rich_DApp$rich_view"], {
        attachStream: false,
        initialPatch: key !== "noPatch",
      });
      const listNow = () => [...host.querySelectorAll("li")].map((x) => x.id);
      const formNow = () => [
        host.querySelector("#draft-in")?.value,
        host.querySelector("#note-ta")?.value,
        host.querySelector("#choice")?.value,
        host.querySelector("#note-ta")?.selectionStart,
        host.querySelector("#note-ta")?.selectionEnd,
      ];
      const initialList = listNow();
      const formBeforeInc = formNow();
      const foreignCount = host.querySelectorAll("foreignObject").length;
      host.querySelector("#btn-inc")?.click();
      const formAfterInc = formNow();
      const countAfterInc = c.getSnapshot().state.count;
      host.querySelector("#btn-rev")?.click();
      const listAfterRev = listNow();
      results.richEdge[key] = {
        adopt: h.adoptedInPlace,
        initialList,
        listAfterRev,
        foreignCount,
        formBeforeInc,
        formAfterInc,
        countAfterInc,
      };
      h.destroy();
    }

    // 5e. Adjacent dynamic text roots + choice dynamic root (Edge.App, Astra P2-5 & P1-3)
    results.adjText = [];
    for (const name of ["bare", "choice", "nested"]) {
      for (const [first, second, flag] of [["A", "B", true], ["", "B", true], ["A", "", true], ["  ", "  ", true], ["A", "B", false]]) {
        const init0 = { first, second, flag: true };
        const st0 = { first, second, flag };
        const raw = EdgePub[name + "Ssr"](init0);
        host.innerHTML = raw;
        const firstNode = host.firstChild;
        const c = makeCtrl(st0, (s) => ({ first: "C", second: "D", flag: !s.flag }));
        const h = hydrateDirect(host, c, EdgePub[name + "Block"], { attachStream: false });
        const adopted = h.adoptedInPlace;
        const identity = firstNode === host.firstChild;
        const textBefore = host.textContent;
        const htmlBefore = host.innerHTML;
        c.dispatch(0);
        const textAfter = host.textContent;
        h.destroy();
        results.adjText.push({ name, first, second, flag, adopted, identity, textBefore, htmlBefore, textAfter, remaining: host.innerHTML });
      }
    }

    results.boundaries = [];
    for (const name of ["split", "split_match"]) {
      for (const [first, second] of [["A", "B"], ["", "B"], ["A", ""]]) {
        const state = { first, second, flag: false };
        host.innerHTML = EdgePub[name + "Ssr"](state);
        const c = makeCtrl(state, s => ({ ...s, flag: !s.flag }));
        const h = hydrateDirect(host, c, EdgePub[name + "Block"], { initialPatch: false, attachStream: false });
        const before = host.textContent;
        c.dispatch(0);
        const yes = host.textContent;
        c.dispatch(0);
        const no = host.textContent;
        h.destroy();
        results.boundaries.push([name, h.adoptedInPlace, before, yes, no, first, second, host.innerHTML]);
      }
    }
    for (const [pubMod, intMod] of [[RichPub, RichInt], [RichOptPub, RichOptInt]]) {
      const state = publicRich(intMod._fn$Rich_DApp$init_rich$raw());
      state.status.value = "Alpha";
      const raw = pubMod.top_matchSsr(state);
      if (raw !== '<span id="ready">Alpha</span>') throw Error("public tagged SSR: " + raw);
      for (const stale of [false, true]) {
        host.innerHTML = raw;
        const orig = host.firstElementChild;
        if (stale) orig.className = "stale";
        const ctrl = makeCtrl(state, s => ({ ...s, status: {tag:"Busy", value:42} }));
        const h = hydrateDirect(host, ctrl, pubMod.top_matchBlock, {initialPatch:false, attachStream:false});
        if (h.adoptedInPlace === stale || (orig === host.firstElementChild) === stale ||
            host.querySelector(".stale") || host.textContent !== "Alpha") throw Error("stale attribute or public hydration");
        ctrl.dispatch(0);
        if (host.textContent !== "42") throw Error("public tagged patch");
        h.destroy();
      }
      const invalid = {...state, status: {tag:"Ready", value:22}};
      const block = pubMod.top_matchBlock();
      for (const call of [() => pubMod.top_matchSsr(invalid), () => block.patch(invalid), () => block.hydrate(host, null, invalid)]) {
        let rejected = false;
        try { call(); } catch (e) { rejected = !!e.boundaryError; }
        if (!rejected) throw Error("invalid public state accepted");
      }
    }

    // 5f. Astra Round 2 P1-3: ALL 5 dynamic-root views (top_if, top_match, top_for, top_view, top_mix)
    //     across BOTH initialPatch: true/false AND BOTH normal (dist) & --opt builds!
    results.dynamicRoots = [];
    for (const [modeName, pubMod, intMod] of [["dist", RichPub, RichInt], ["opt", RichOptPub, RichOptInt]]) {
      for (const name of ["top_if", "top_match", "top_for", "top_view", "top_mix"]) {
        for (const initialPatch of [true, false]) {
          const st0 = intMod._fn$Rich_DApp$init_rich$raw();
          const c = makeCtrl(st0, (s, msg) => intMod._fn$Rich_DApp$step_rich$raw(s, msg));
          const html = pubMod[name + "Ssr"](publicRich(st0));
          host.innerHTML = html;
          const firstEl = host.firstElementChild;
          const before = host.textContent;
          const h = hydrateDirect(host, c, intMod["_dom$Rich_DApp$" + name], {
            initialPatch,
            attachStream: false,
          });
          const adopt = h.adoptedInPlace;
          const identity = firstEl === host.firstElementChild;
          const after = host.textContent;
          const afterHtml = host.innerHTML;
          c.dispatch(intMod._V$Rich_DApp$RichMsg$Inc);
          const inc = host.textContent;
          let clicked = null;
          if (name === "top_if") {
            host.querySelector("button")?.click();
            clicked = host.textContent;
          }
          h.destroy();
          const residue = host.innerHTML;
          results.dynamicRoots.push({
            modeName,
            name,
            initialPatch,
            before,
            adopt,
            identity,
            after,
            afterHtml,
            inc,
            clicked,
            residue,
          });
        }
      }
    }

    // 5g. Extra/unowned sibling rejection on dynamic roots (top_if + extra button, top_for lessBefore/dropAll)
    {
      const st0 = RichInt._fn$Rich_DApp$init_rich$raw();
      host.innerHTML = RichPub.top_ifSsr(publicRich(st0)) + '<button id="extra" type="button">stale</button>';
      const cExtra = makeCtrl(st0, (s, msg) => RichInt._fn$Rich_DApp$step_rich$raw(s, msg));
      const hExtra = hydrateDirect(host, cExtra, RichInt["_dom$Rich_DApp$top_if"], { attachStream: false });
      results.dynRootExtra = {
        adopt: hExtra.adoptedInPlace,
        buttons: host.querySelectorAll("button").length,
        text: host.textContent,
      };
      hExtra.destroy();
      results.dynRootExtra.residue = host.innerHTML;

      host.innerHTML = RichPub.top_forSsr(publicRich(st0));
      const lessSt = RichInt._fn$Rich_DApp$step_rich$raw(st0, new RichInt._A$Rich_DApp$RichMsg$DropItem(2));
      const cLess = makeCtrl(lessSt, (s, msg) => RichInt._fn$Rich_DApp$step_rich$raw(s, msg));
      const hLess = hydrateDirect(host, cLess, RichInt["_dom$Rich_DApp$top_for"], { attachStream: false });
      results.dynRootForLess = {
        adopt: hLess.adoptedInPlace,
        buttons: host.querySelectorAll("button").length,
        text: host.textContent,
      };
      hLess.destroy();
      results.dynRootForLess.residue = host.innerHTML;
    }

    // 5h. Astra Round 2 P2-7: Direct public <view>Block() callback delivers public UiMsg ("Inc", "ToggleActive", {tag:"SelectItem",...})!
    {
      const state = { count: 1 };
      host.innerHTML = ProbePub.probe_viewSsr(state);
      const calls = [];
      const pubCtrl = {
        getSnapshot: () => ({ state, revision: 0 }),
        dispatch(m) { calls.push(m); },
        subscribe() { return () => {}; },
      };
      const hPub = hydrateDirect(host, pubCtrl, ProbePub.probe_viewBlock, { attachStream: false });
      host.querySelector("button").click();
      results.publicBlockCallback = {
        adopted: hPub.adoptedInPlace,
        calls,
        typeofMsg: typeof calls[0],
        passes: calls[0] === "Inc",
      };
      hPub.destroy();

      // Also verify payload variant + unit variant via public RichPub.top_ifBlock & RichPub.top_forBlock!
      const rSt = publicRich(RichInt._fn$Rich_DApp$init_rich$raw());
      host.innerHTML = RichPub.top_ifSsr(rSt);
      const richCalls = [];
      const rPubCtrl = {
        getSnapshot: () => ({ state: rSt, revision: 0 }),
        dispatch(m) { richCalls.push(m); },
        subscribe() { return () => {}; },
      };
      const hRichIf = hydrateDirect(host, rPubCtrl, RichPub.top_ifBlock, { attachStream: false });
      host.querySelector("button").click();
      hRichIf.destroy();

      host.innerHTML = RichPub.top_forSsr(rSt);
      const hRichFor = hydrateDirect(host, rPubCtrl, RichPub.top_forBlock, { attachStream: false });
      host.querySelector("button").click();
      hRichFor.destroy();
      results.publicRichCallbacks = { richCalls };
    }
  }

  return results;
};
</script>
</body>
</html>`;
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const root = mkTmp("taut_gap022_hydrate_");
  const projDir = join(root, "proj");
  const outJs = join(root, "dist-js");
  const outOpt = join(root, "dist-opt");

  console.log(`=== GAP-022 Real In-Place Hydration Suite (${engine}, bin=${bin}) ===`);

  mkdirSync(join(projDir, "src/Probe"), { recursive: true });
  mkdirSync(join(projDir, "src/Rich"), { recursive: true });
  mkdirSync(join(projDir, "src/Edge"), { recursive: true });
  writeFileSync(join(projDir, "taut.toml"), `[package]\nname = "gap022_hydrate"\nversion = "0.1.0"\n`, "utf8");
  writeFileSync(join(projDir, "src/Probe/App.tt"), PROBE_APP_TT, "utf8");
  writeFileSync(join(projDir, "src/Rich/App.tt"), RICH_APP_TT, "utf8");
  writeFileSync(join(projDir, "src/Edge/App.tt"), EDGE_APP_TT, "utf8");

  // 1. Compile with `tautc check` and `tautc build --js`
  const chk = runBin(bin, ["check"], projDir);
  check(chk.status === 0, `tautc check failed:\n${chk.stdout}\n${chk.stderr}`);
  const bld = runBin(bin, ["build", "--js", projDir, "--out", outJs]);
  check(bld.status === 0, `tautc build --js failed:\n${bld.stdout}\n${bld.stderr}`);
  const bldOpt = runBin(bin, ["build", "--js", "--opt", "--no-cache", projDir, "--out", outOpt]);
  check(bldOpt.status === 0, `tautc build --js --opt failed:\n${bldOpt.stdout}\n${bldOpt.stderr}`);
  if (chk.status !== 0 || bld.status !== 0 || bldOpt.status !== 0) {
    throw new Error("Compilation failed");
  }

  // 2. Verify SSR output directly on Node/Bun before launching Chromium
  const probePub = await import(`file://${join(outJs, "Probe.App.mjs")}`);
  const probeInt = await import(`file://${join(outJs, "_internal/Probe.App.mjs")}`);
  const ssrProbe = probePub.probe_viewSsr({ count: 1 });
  check(
    ssrProbe === '<main id="m"><h1>Probe</h1><button type="button" id="b">1</button></main>',
    `Unexpected Probe SSR HTML: ${ssrProbe}`,
  );
  const blockObj = probeInt._dom$Probe_DApp$probe_view();
  check(typeof blockObj.hydrate === "function", "Compiled _dom$... block MUST expose .hydrate()");
  check("nodes" in blockObj && "el" in blockObj, "Compiled _dom$... block MUST expose .el and .nodes");

  // 3. Run full Real Headless Chromium CDP test suite!
  const browser = await CdpBrowser.launch();
  const browserPid = browser.pid;
  const server = await startTestServer(
    {
      "/proj-js/": outJs,
      "/proj-opt/": outOpt,
      "/std-rt/": STD_RT_DIR,
    },
    async (req, res) => {
      if (req.url === "/gap022.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(buildTestPageHtml());
        return true;
      }
      return false;
    },
  );

  try {
    browser.clearErrors();
    await browser.navigate(`${server.url}/gap022.html`);
    const r = await browser.evaluate<any>(`(async () => {
      for (let i = 0; i < 80 && typeof window.__runGap022 !== "function"; i++) {
        await new Promise(r => setTimeout(r, 25));
      }
      return await window.__runGap022();
    })()`);

    // Assert TEST 1: exact spliit-taut repro
    check(r.probe.adoptedInPlace === true, `probe: expected adoptedInPlace=true, got ${r.probe.adoptedInPlace}`);
    check(r.probe.mainsAfterHyd === 1, `probe: expected 1 #m, got ${r.probe.mainsAfterHyd}`);
    check(r.probe.btnsAfterHyd === 1, `probe: expected 1 #b, got ${r.probe.btnsAfterHyd}`);
    check(r.probe.sameMainHyd === true, "probe: #m must be exact SSR DOM node");
    check(r.probe.sameH1Hyd === true, "probe: h1 must be exact SSR DOM node");
    check(r.probe.sameBtnHyd === true, "probe: #b must be exact SSR DOM node");
    check(r.probe.sameTextHyd === true, "probe: button text node must be adopted in-place");
    check(r.probe.afterClick1Text === "2", `probe: click 1 expected text '2', got ${JSON.stringify(r.probe.afterClick1Text)}`);
    check(r.probe.sameBtnAfterClick1 === true, "probe: #b must remain exact SSR node after click 1");
    check(r.probe.sameTextAfterClick1 === true, "probe: button text node must remain exact SSR node after click 1");
    check(r.probe.btnsAfterClick1 === 1, `probe: expected 1 #b after click 1, got ${r.probe.btnsAfterClick1}`);
    check(r.probe.afterClick2Text === "3", `probe: click 2 expected text '3', got ${JSON.stringify(r.probe.afterClick2Text)}`);
    check(r.probe.sameBtnAfterClick2 === true, "probe: #b must remain exact SSR node after click 2");
    check(r.probe.countAfterClicks === 3, `probe: expected state.count=3, got ${r.probe.countAfterClicks}`);
    console.log(`  [§1] Exact spliit-taut Probe.App repro (UNWRAPPED _dom$...): OK (adoptedInPlace=true, exact identity preserved, clicks 1->2->3)`);

    // Assert TEST 2: rich view
    const id = r.rich.identityAfterHyd;
    check(id.adoptedInPlace === true, `rich: expected adoptedInPlace=true, got ${id.adoptedInPlace}`);
    check(id.rootCount === 1, `rich: expected 1 #rich-root, got ${id.rootCount}`);
    check(id.sameSec === true, "rich: #rich-root must be exact SSR node");
    check(id.sameTitle === true, "rich: #rich-title must be exact SSR node");
    check(id.sameBadge === true, "rich: nested sub-view #sub-badge must be exact SSR node");
    check(id.sameReady === true, "rich: match arm #st-ready must be exact SSR node");
    check(id.sameCondOn === true, "rich: if branch #cond-on must be exact SSR node");
    check(id.sameRow1 && id.sameRow2 && id.sameRow3, "rich: keyed list rows 1,2,3 must be exact SSR nodes");
    check(id.sameDraft === true, "rich: #draft-in must be exact SSR node");
    check(id.sameTa === true, "rich: #note-ta must be exact SSR node");
    check(id.sameSvg && id.sameDot, "rich: SVG and circle must be exact SSR nodes");
    check(id.svgNs === "http://www.w3.org/2000/svg" && id.dotNs === "http://www.w3.org/2000/svg", `rich: bad SVG NS ${id.svgNs}/${id.dotNs}`);
    check(id.draftValuePreserved === "UserTypedDraft", `rich: pre-hydration <input> typing lost: ${id.draftValuePreserved}`);
    check(id.taValuePreserved === "User note!!", `rich: pre-hydration <textarea> typing lost: ${id.taValuePreserved}`);
    check(id.taSelStart === 3 && id.taSelEnd === 5, `rich: focused <textarea> selection [3,5] lost: [${id.taSelStart},${id.taSelEnd}]`);
    check(id.titleText === "Count=10!", `rich: title text mismatch: ${JSON.stringify(id.titleText)}`);
    check(id.badgeText === "Live: #10", `rich: sub-view badge text mismatch: ${JSON.stringify(id.badgeText)}`);
    check(id.readyText === "Ready: Alpha & <Beta>", `rich: match arm text mismatch: ${JSON.stringify(id.readyText)}`);

    check(r.rich.afterInc.countAttr === "11", `rich: data-count attr mismatch: ${r.rich.afterInc.countAttr}`);
    check(r.rich.afterInc.titleText === "Count=11!", `rich: title after inc mismatch: ${r.rich.afterInc.titleText}`);
    check(r.rich.afterInc.badgeText === "Live: #11", `rich: sub-view badge after inc mismatch: ${r.rich.afterInc.badgeText}`);
    check(r.rich.afterInc.sameSec && r.rich.afterInc.sameBadge, "rich: identity lost after Inc");
    check(r.rich.afterInc.draftStillPreserved === "UserTypedDraft", "rich: draft input wiped on unrelated patch");

    check(r.rich.statusBusyText === "Busy #11" && r.rich.readyGone === true, `rich: match Ready->Busy failed: ${r.rich.statusBusyText}`);
    check(r.rich.statusDoneText === "All Done", `rich: match Busy->Done failed: ${r.rich.statusDoneText}`);
    check(r.rich.statusBackText === "Ready: Back-11", `rich: match Done->Ready failed: ${r.rich.statusBackText}`);

    check(r.rich.afterToggle.secClass === "panel off", `rich: class toggle failed: ${r.rich.afterToggle.secClass}`);
    check(r.rich.afterToggle.condOffText === "INACTIVE" && r.rich.afterToggle.condOnGone, "rich: if/else flip failed");
    check(r.rich.afterToggle.dotR === "4" && r.rich.afterToggle.sameDot, "rich: SVG attr patch / identity failed");

    check(r.rich.afterPickRow1.row1Class === "item sel" && r.rich.afterPickRow1.row2Class === "item", `rich: keyed row click select failed: ${JSON.stringify(r.rich.afterPickRow1)}`);
    check(r.rich.afterPickRow1.sameRow1 && r.rich.afterPickRow1.sameRow2, "rich: keyed row identity lost after select");

    check(JSON.stringify(r.rich.listIds) === JSON.stringify(["row-3", "row-2", "row-1"]), `rich: keyed reverse order mismatch: ${JSON.stringify(r.rich.listIds)}`);
    check(r.rich.sameRowsAfterReverse === true, "rich: keyed reverse did not preserve adopted row identities");

    check(JSON.stringify(r.rich.listIdsAfterDrop) === JSON.stringify(["row-3", "row-1"]), `rich: keyed drop mismatch: ${JSON.stringify(r.rich.listIdsAfterDrop)}`);
    check(r.rich.sameRowsAfterDrop === true, "rich: keyed drop did not preserve surviving row identities");
    console.log(`  [§2] Rich view (attrs, match, if, keyed list, sub-view, SVG, pre-hydration inputs): OK`);

    // Assert TEST 3: initialPatch: false
    check(r.noInitialPatch.adoptedInPlace === true, "noInitialPatch: expected adoptedInPlace=true");
    check(r.noInitialPatch.sameRow1 === true, "noInitialPatch: expected exact adopted row1");
    check(r.noInitialPatch.selectedIdAfterClick === 1, `noInitialPatch: click handler did not fire, selected_id=${r.noInitialPatch.selectedIdAfterClick}`);
    check(r.noInitialPatch.row1Class === "item sel", `noInitialPatch: row1 class not updated: ${r.noInitialPatch.row1Class}`);
    console.log(`  [§3] opts.initialPatch=false immediate event handler dispatch: OK`);

    // Assert TEST 4: negative / fallback tests
    check(r.negEmpty.adoptedInPlace === false && r.negEmpty.mains === 1 && r.negEmpty.btns === 1 && r.negEmpty.btnTextAfterClick === "2", `negEmpty failed: ${JSON.stringify(r.negEmpty)}`);
    check(r.negMismatch.adoptedInPlace === false && r.negMismatch.wrongGone && r.negMismatch.mains === 1 && r.negMismatch.btns === 1 && r.negMismatch.btnTextAfterClick === "2", `negMismatch failed: ${JSON.stringify(r.negMismatch)}`);
    check(r.negTruncated.adoptedInPlace === false && r.negTruncated.replacedOldMain && r.negTruncated.mains === 1 && r.negTruncated.btns === 1 && r.negTruncated.btnTextAfterClick === "2", `negTruncated failed: ${JSON.stringify(r.negTruncated)}`);
    check(r.negNoHydrate.adoptedInPlace === false && r.negNoHydrate.mains === 1 && r.negNoHydrate.btns === 1 && r.negNoHydrate.oldBtnRemoved && r.negNoHydrate.btnTextAfterClick === "2", `negNoHydrate failed: ${JSON.stringify(r.negNoHydrate)}`);
    check(r.preAdopt.adoptedInPlace === true && r.preAdopt.sameSec && r.preAdopt.sameVal && r.preAdopt.secCount === 1 && r.preAdopt.valAfterDispatch === "8", `preAdopt failed: ${JSON.stringify(r.preAdopt)}`);
    console.log(`  [§4] Negative / fallback tests (empty, mismatch, truncated, non-hydrating, pre-adopt): OK`);

    // Assert TEST 5: Astra P1-1, P1-3, P2-5, P2-6 & Opus P0-1, P2-9 regressions
    check(
      r.hydrateApp.appAdopted === true &&
        r.hydrateApp.appSameMain === true &&
        r.hydrateApp.appSameBtn === true &&
        r.hydrateApp.afterAppClick1 === "2" &&
        r.hydrateApp.afterAppClick2 === "3" &&
        r.hydrateApp.appSnapCount === 3 &&
        r.hydrateApp.remainingAfterUnmount === 0,
      `hydrateProbeApp failed: ${JSON.stringify(r.hydrateApp)}`,
    );

    const pv = r.probeVariants;
    check(pv.extraRoot.adopt === false && pv.extraRoot.mains === 1 && pv.extraRoot.remaining === 0, `extraRoot failed: ${JSON.stringify(pv.extraRoot)}`);
    check(pv.extraChild.adopt === false && pv.extraChild.btns === 1 && pv.extraChild.btnText === "2", `extraChild failed: ${JSON.stringify(pv.extraChild)}`);
    check(pv.staleTitle.adopt === false && pv.staleTitle.h1 === "Probe", `staleTitle failed: ${JSON.stringify(pv.staleTitle)}`);
    check(pv.truncatedTitle.adopt === false && pv.truncatedTitle.h1 === "Probe", `truncatedTitle failed: ${JSON.stringify(pv.truncatedTitle)}`);
    check(pv.wrongId.adopt === false && pv.wrongId.btnId === "b", `wrongId failed: ${JSON.stringify(pv.wrongId)}`);
    check(
      pv.failedWithoutPatch.adopt === false &&
        pv.failedWithoutPatch.beforeClickHtml.includes(">1<") &&
        pv.failedWithoutPatch.btnText === "2",
      `failedWithoutPatch rendered blank or failed: ${JSON.stringify(pv.failedWithoutPatch)}`,
    );
    check(
      r.customDupHydrate.adopt === false && r.customDupHydrate.mains === 1,
      `customDupHydrate must report adopt=false and leave 1 <main> (no duplicate): ${JSON.stringify(r.customDupHydrate)}`,
    );

    const re = r.richEdge;
    check(
      re.lessBefore.adopt === false &&
        JSON.stringify(re.lessBefore.initialList) === JSON.stringify(["row-1", "row-3"]) &&
        JSON.stringify(re.lessBefore.listAfterRev) === JSON.stringify(["row-3", "row-1"]),
      `lessBefore keyed mismatch failed: ${JSON.stringify(re.lessBefore)}`,
    );
    check(
      re.dropAll.adopt === false && re.dropAll.initialList.length === 0,
      `dropAll keyed mismatch failed: ${JSON.stringify(re.dropAll)}`,
    );
    check(
      re.foreignObject.adopt === false && re.foreignObject.foreignCount === 0,
      `foreignObject SVG leftover failed: ${JSON.stringify(re.foreignObject)}`,
    );
    check(
      re.noPatch.adopt === true &&
        re.noPatch.countAfterInc === 11 &&
        JSON.stringify(re.noPatch.formBeforeInc) === JSON.stringify(["Keep Draft", "User note", "b", 1, 4]) &&
        JSON.stringify(re.noPatch.formAfterInc) === JSON.stringify(["Keep Draft", "User note", "b", 1, 4]),
      `noPatch lost pre-boot edits or selection on unrelated Inc: ${JSON.stringify(re.noPatch)}`,
    );

    for (const row of r.boundaries) {
      const [name, adopted, before, yes, no, first, second, residue] = row;
      check(adopted && before === first + second && yes === first + "yes" &&
        no === first + second && !residue, name + " split ownership " + JSON.stringify(row));
    }
    for (const a of r.adjText) {
      if (a.name === "choice") {
        if (a.flag === true) {
          check(
            a.adopted === true && a.identity === true && a.textBefore === "yes" && a.textAfter === "no" && a.remaining === "",
            `adjText choice(flag=true) failed: ${JSON.stringify(a)}`,
          );
        } else {
          check(
            a.adopted === false && a.textBefore === "no" && a.textAfter === "yes" && a.remaining === "",
            `adjText choice(flag=false) failed: ${JSON.stringify(a)}`,
          );
        }
        continue;
      }
      if (a.name === "nested" && a.flag === false) {
        check(
          a.adopted === false && a.textBefore === `${a.first}${a.second}no` && a.textAfter === "CDyes" && a.remaining === "",
          `adjText nested(flag=false) failed: ${JSON.stringify(a)}`,
        );
        continue;
      }
      check(
        a.adopted === true && a.remaining === "",
        `adjText ${a.name}(${JSON.stringify(a.first)},${JSON.stringify(a.second)},${a.flag}) failed: ${JSON.stringify(a)}`,
      );
      if (a.name === "nested" || a.first !== "") {
        check(a.identity === true, `adjText ${a.name} lost firstChild identity: ${JSON.stringify(a)}`);
      }
      const expAfter = a.name === "nested" ? "CDno" : "CD";
      check(a.textAfter === expAfter, `adjText ${a.name} post-dispatch mismatch: ${JSON.stringify(a)}`);
    }

    // Assert 5f: ALL 5 dynamic-root cases across initialPatch: true/false AND dist/opt!
    for (const row of r.dynamicRoots) {
      check(
        row.adopt === true &&
          row.identity === true &&
          row.after === row.before &&
          row.after.length > 0 &&
          row.residue === "",
        `dynamicRoot ${row.modeName}/${row.name}(initialPatch=${row.initialPatch}) failed: ${JSON.stringify(row)}`,
      );
      if (row.name === "top_if") {
        check(row.inc === "active" && row.clicked === "inactive", `top_if click/inc failed: ${JSON.stringify(row)}`);
      } else if (row.name === "top_view") {
        check(row.inc === "Count: #11", `top_view inc failed: ${JSON.stringify(row)}`);
      } else {
        check(row.inc === row.before, `dynamicRoot ${row.name} went blank/corrupt on unrelated Inc: ${JSON.stringify(row)}`);
      }
    }
    check(
      r.dynRootExtra.adopt === false && r.dynRootExtra.buttons === 1 && r.dynRootExtra.text === "active" && r.dynRootExtra.residue === "",
      `dynRootExtra must reject trailing sibling cleanly: ${JSON.stringify(r.dynRootExtra)}`,
    );
    check(
      r.dynRootForLess.adopt === false && r.dynRootForLess.buttons === 2 && r.dynRootForLess.text === "FirstThird" && r.dynRootForLess.residue === "",
      `dynRootForLess must reject truncated keyed root cleanly: ${JSON.stringify(r.dynRootForLess)}`,
    );
    check(
      r.publicBlockCallback.adopted === true &&
        r.publicBlockCallback.passes === true &&
        r.publicBlockCallback.typeofMsg === "string" &&
        r.publicBlockCallback.calls[0] === "Inc",
      `P2-7 public probe_viewBlock() must dispatch public UiMsg 'Inc': ${JSON.stringify(r.publicBlockCallback)}`,
    );
    check(
      r.publicRichCallbacks.richCalls[0]?.tag === "ToggleActive" &&
        r.publicRichCallbacks.richCalls[1]?.tag === "SelectItem" &&
        r.publicRichCallbacks.richCalls[1]?.value === 1,
      `P2-7 public Rich block callbacks must dispatch public RichMsg: ${JSON.stringify(r.publicRichCallbacks)}`,
    );
    console.log(`  [§5] Astra P1-1/P1-3/P2-5/P2-6/P2-7 & dynamic-root (dist+opt, initialPatch T/F) regressions: OK`);

    // =========================================================================
    // §6. Fullstack Template E2E in Real Headless Chrome (ordinary & --link-runtime, P1-1 + P1-2)
    // =========================================================================
    {
      const fsDir = join(root, "fsapp");
      const initR = runBin(bin, ["init", fsDir, "--name", "fsapp", "--template", "fullstack"]);
      check(initR.status === 0, `fullstack init failed:\n${initR.stdout}\n${initR.stderr}`);

      // Verify Opus P1-3 AGENTS.md fixes
      const agentsTxt = readFileSync(join(fsDir, "AGENTS.md"), "utf8");
      check(
        agentsTxt.includes("Text.utf16_len(s)") &&
          !agentsTxt.includes("Text.len(") &&
          agentsTxt.includes("Array.fold(xs, init: 0, step:") &&
          agentsTxt.includes("19 official packages + 2 tools"),
        `Generated AGENTS.md missing Opus P1-3 fixes:\n${agentsTxt}`,
      );

      const fsBld = runBin(bin, ["build", "--js", "--no-verified", fsDir, "--out", join(fsDir, "dist")]);
      check(fsBld.status === 0, `fullstack build --js failed:\n${fsBld.stdout}\n${fsBld.stderr}`);
      const fsLinked = runBin(bin, ["build", "--js", "--no-verified", "--link-runtime", fsDir, "--out", join(fsDir, "linked")]);
      check(fsLinked.status === 0, `fullstack build --js --link-runtime failed:\n${fsLinked.stdout}\n${fsLinked.stderr}`);

      // Ensure live updated `_taut_hydrate.mjs` is also used when running pre-pin
      cpSync(join(STD_RT_DIR, "_taut_hydrate.mjs"), join(fsDir, "dist/_taut_hydrate.mjs"));
      cpSync(join(STD_RT_DIR, "_taut_hydrate.d.ts"), join(fsDir, "dist/_taut_hydrate.d.ts"));
      cpSync(join(STD_RT_DIR, "_taut_hydrate.d.ts"), join(fsDir, "dist/_taut_hydrate.d.mts"));
      cpSync(join(STD_RT_DIR, "_taut_dom.d.ts"), join(fsDir, "dist/_taut_dom.d.ts"));
      cpSync(join(STD_RT_DIR, "_taut_dom.d.ts"), join(fsDir, "dist/_taut_dom.d.mts"));

      const srvMod = await import(pathToFileURL(join(fsDir, "server.mjs")).href);
      // Direct RPC probe (P1-2)
      const rpcRes = await srvMod.handleRequest(
        new Request("http://taut.test/_taut/rpc/Fsapp.Api/save_count", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ fn: "Fsapp.Api.save_count", args: { count: 5 } }),
        }),
      );
      const rpcBody = await rpcRes.json();
      check(
        rpcRes.status === 200 && rpcBody.ok === true && rpcBody.value?.count === 5 && rpcBody.value?.note === "saved",
        `fullstack direct RPC failed: status=${rpcRes.status} body=${JSON.stringify(rpcBody)}`,
      );
      const badRpcRes = await srvMod.handleRequest(
        new Request("http://taut.test/_taut/rpc/Fsapp.Api/missing", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ fn: "Fsapp.Api.missing", args: {} }),
        }),
      );
      check(badRpcRes.status === 404, `fullstack unknown RPC expected 404, got ${badRpcRes.status}`);

      // Real Headless Chrome E2E for BOTH ordinary `dist/` and `--link-runtime` `linked/`!
      for (const mode of ["dist", "linked"] as const) {
        const rpcCalls: Array<{ path: string; status: number; body: string }> = [];
        const fsSrv = await startTestServer({}, async (req, res) => {
          const url = new URL(req.url ?? "/", "http://127.0.0.1");
          if (url.pathname === "/" || req.method === "POST") {
            let bodyText = "";
            if (req.method === "POST") {
              bodyText = await new Promise<string>((ok) => {
                const chunks: Buffer[] = [];
                req.on("data", (c) => chunks.push(Buffer.from(c)));
                req.on("end", () => ok(Buffer.concat(chunks).toString("utf8")));
              });
            }
            const webReq = new Request(url.href, {
              method: req.method,
              headers: req.headers as Record<string, string>,
              body: req.method === "POST" ? bodyText : undefined,
            });
            const webRes: Response = await srvMod.handleRequest(webReq);
            let txt = await webRes.text();
            if (req.method === "POST") {
              rpcCalls.push({ path: url.pathname, status: webRes.status, body: txt });
            } else {
              txt = txt.replace(
                '<script type="module"',
                '<script>window.__ssrMain=document.querySelector("main")</script><script type="module"',
              );
            }
            res.writeHead(webRes.status, {
              "content-type": webRes.headers.get("content-type") || "text/html; charset=utf-8",
              "cache-control": "no-store",
            });
            res.end(txt);
            return true;
          }
          const rel = mode === "linked" && url.pathname.startsWith("/dist/")
            ? url.pathname.replace(/^\/dist\//, "linked/")
            : url.pathname.replace(/^\//, "");
          const filePath = join(fsDir, rel);
          if (existsSync(filePath)) {
            res.writeHead(200, {
              "content-type": filePath.endsWith(".html") ? "text/html; charset=utf-8" : "text/javascript; charset=utf-8",
              "cache-control": "no-store",
            });
            res.end(readFileSync(filePath));
            return true;
          }
          return false;
        });

        try {
          browser.clearErrors();
          await browser.navigate(`${fsSrv.url}/`);
          const fsRes = await browser.evaluate<any>(`(async () => {
            for (let i = 0; i < 80; i++) {
              const p = document.querySelector("main p");
              if (p && window.__ssrMain) break;
              await new Promise(r => setTimeout(r, 25));
            }
            await new Promise(r => setTimeout(r, 150));
            const startText = document.querySelector("main p")?.textContent;
            const btns = [...document.querySelectorAll("button")];
            const incBtn = btns.find(b => b.textContent.trim() === "+");
            const saveBtn = btns.find(b => b.textContent.trim() === "Save");
            incBtn?.click();
            await new Promise(r => setTimeout(r, 50));
            const afterIncText = document.querySelector("main p")?.textContent;
            const sameMainAfterInc = document.querySelector("main") === window.__ssrMain;
            saveBtn?.click();
            await new Promise(r => setTimeout(r, 250));
            const afterSaveText = document.querySelector("main p")?.textContent;
            const sameMainAfterSave = document.querySelector("main") === window.__ssrMain;
            return { startText, afterIncText, sameMainAfterInc, afterSaveText, sameMainAfterSave, btnCount: btns.length };
          })()`);
          check(
            fsRes.startText === "Count: 0" &&
              fsRes.afterIncText === "Count: 1" &&
              fsRes.sameMainAfterInc === true &&
              fsRes.afterSaveText === "Count: 1" &&
              fsRes.sameMainAfterSave === true &&
              fsRes.btnCount === 3,
            `fullstack Chrome E2E (${mode}) failed: ${JSON.stringify(fsRes)}`,
          );
          check(
            rpcCalls.length === 1 &&
              rpcCalls[0].path === "/_taut/rpc/Fsapp.Api/save_count" &&
              rpcCalls[0].status === 200 &&
              rpcCalls[0].body.includes('"count":1'),
            `fullstack Chrome Save RPC (${mode}) failed: ${JSON.stringify(rpcCalls)}`,
          );
          check(browser.getErrors().length === 0, `fullstack Chrome (${mode}) page errors: ${browser.getErrors().join(" | ")}`);
        } finally {
          await fsSrv.close();
        }
      }
      console.log(`  [§6] Fullstack SSR hydrate + '+' + 'Save' RPC E2E (ordinary & --link-runtime): OK`);

      // =========================================================================
      // §7. Strict TypeScript check (`tsc --noEmit --strict --module NodeNext`) (P2-7)
      // =========================================================================
      const tscCandidates = [
        resolve(REPO_ROOT, "node_modules/.bin/tsc"),
        resolve(REPO_ROOT, "phase0/0a-kernel/node_modules/.bin/tsc"),
        "/Users/givigelashvili/Library/pnpm/tsc",
      ];
      let tscBin = tscCandidates.find((c) => existsSync(c)) ?? "";
      if (!tscBin) {
        const w = spawnSync("which", ["tsc"], { encoding: "utf8" });
        if (w.status === 0) tscBin = w.stdout.trim();
      }
      check(Boolean(tscBin), "tsc binary not found for P2-7 strict check");
      if (tscBin) {
        cpSync(join(STD_RT_DIR, "_taut_hydrate.d.ts"), join(outJs, "_taut_hydrate.d.mts"));
        cpSync(join(STD_RT_DIR, "_taut_dom.d.ts"), join(outJs, "_taut_dom.d.mts"));
        const tscDir = join(root, "tsc-strict");
        mkdirSync(tscDir, { recursive: true });
        writeFileSync(
          join(tscDir, "probe_check.mts"),
          `import { probe_viewBlock, hydrateProbeApp, hydrate, type State, type UiMsg } from ${JSON.stringify(join(outJs, "Probe.App.mjs"))};
import { hydrateDirect, hydrateCursor, type HydrateControllerLike } from ${JSON.stringify(join(outJs, "_taut_hydrate.mjs"))};
declare const controller: HydrateControllerLike<State, UiMsg>;
declare const root: Element;
const block = probe_viewBlock();
hydrateDirect(root, controller, probe_viewBlock);
const adopted: boolean = block.hydrate(root, controller.dispatch, controller.getSnapshot().state, hydrateCursor(root));
const nodes: readonly Node[] = block.nodes;
const first: Node | null = block.el;
const app1 = hydrateProbeApp(root, { hydrateDirect });
const app2 = hydrate(root);
void [adopted, nodes, first, app1.adoptedInPlace, app2.controller];
`,
          "utf8",
        );
        writeFileSync(
          join(tscDir, "fs_check.mts"),
          `import { hydrateFullstackApp, mountFullstackApp, hydrate } from ${JSON.stringify(join(fsDir, "dist/Fsapp.Client.mjs"))};
import { hydrateDirect } from ${JSON.stringify(join(fsDir, "dist/_taut_hydrate.mjs"))};
declare const root: Element;
const h1 = hydrateFullstackApp(root, { hydrateDirect });
const h2 = hydrate(root);
const m = mountFullstackApp(root);
void [h1.adoptedInPlace, h2.controller, m.controller];
`,
          "utf8",
        );
        const tscR = spawnSync(
          tscBin,
          [
            "--noEmit",
            "--strict",
            "--target",
            "ES2022",
            "--module",
            "NodeNext",
            "--moduleResolution",
            "NodeNext",
            "--skipLibCheck",
            join(tscDir, "probe_check.mts"),
            join(tscDir, "fs_check.mts"),
          ],
          { encoding: "utf8" },
        );
        check(
          tscR.status === 0,
          `P2-7 strict tsc check failed:\n${tscR.stdout}\n${tscR.stderr}`,
        );
        console.log(`  [§7] Strict tsc --noEmit --strict --module NodeNext on Probe + Fullstack: OK`);
      }
    }

    // =========================================================================
    // §8. `tautc init --agents` Safety (invalid UTF-8, unbalanced/reversed/dup markers, symlinks) (P1-4)
    // =========================================================================
    {
      const agRoot = join(root, "agents_safety");
      // 8a. Invalid UTF-8 (Windows-1252 0x96 en-dash)
      const cpDir = join(agRoot, "cp1252");
      mkdirSync(cpDir, { recursive: true });
      const rawCp1252 = Buffer.from("Keep our team notes \x96 hello\n", "latin1");
      writeFileSync(join(cpDir, "AGENTS.md"), rawCp1252);
      for (let i = 0; i < 2; i++) {
        const res = runBin(bin, ["init", cpDir, "--agents"]);
        check(res.status !== 0, `init --agents cp1252 run ${i + 1} must fail closed, got status=${res.status}`);
        check(Buffer.compare(readFileSync(join(cpDir, "AGENTS.md")), rawCp1252) === 0, `init --agents cp1252 modified file on run ${i + 1}`);
      }

      // 8b. Unmatched begin, unmatched end, reversed end-before-begin, duplicate begin
      const badMarkerCases: Array<[string, string]> = [
        ["unclosed", "intro\n<!-- taut:begin -->\nKeep our team notes\n"],
        ["stray_end", "intro\n<!-- taut:end -->\nKeep our team notes\n"],
        ["reversed", "intro\n<!-- taut:end -->\nmiddle\n<!-- taut:begin -->\nKeep our team notes\n"],
        ["duplicate", "<!-- taut:begin -->\na\n<!-- taut:end -->\n<!-- taut:begin -->\nKeep our team notes\n"],
      ];
      for (const [label, body] of badMarkerCases) {
        const d = join(agRoot, label);
        mkdirSync(d, { recursive: true });
        writeFileSync(join(d, "AGENTS.md"), body, "utf8");
        for (let i = 0; i < 2; i++) {
          const res = runBin(bin, ["init", d, "--agents"]);
          check(res.status !== 0, `init --agents ${label} run ${i + 1} must fail closed, got status=${res.status}`);
          check(readFileSync(join(d, "AGENTS.md"), "utf8") === body, `init --agents ${label} modified file on run ${i + 1}`);
        }
      }

      // 8c. Symlinked AGENTS.md must NOT be replaced with a regular file!
      const symDir = join(agRoot, "sym");
      mkdirSync(symDir, { recursive: true });
      const targetFile = join(agRoot, "shared_agents.md");
      writeFileSync(targetFile, "# Shared team notes\n", "utf8");
      symlinkSync(targetFile, join(symDir, "AGENTS.md"));
      const symRes = runBin(bin, ["init", symDir, "--agents"]);
      check(symRes.status !== 0, `init --agents on symlinked AGENTS.md must refuse, got status=${symRes.status}`);
      check(lstatSync(join(symDir, "AGENTS.md")).isSymbolicLink(), "symlinked AGENTS.md was replaced by a regular file!");
      check(readFileSync(targetFile, "utf8") === "# Shared team notes\n", "symlinked AGENTS.md target was modified!");

      // 8d. Valid balanced markers update cleanly and preserve surrounding team notes idempotently
      const okDir = join(agRoot, "complete");
      mkdirSync(okDir, { recursive: true });
      writeFileSync(join(okDir, "AGENTS.md"), "intro\n<!-- taut:begin -->\nold\n<!-- taut:end -->\nKeep our team notes\n", "utf8");
      for (let i = 0; i < 2; i++) {
        const res = runBin(bin, ["init", okDir, "--agents"]);
        check(res.status === 0, `init --agents complete run ${i + 1} failed: ${res.stderr}`);
        const after = readFileSync(join(okDir, "AGENTS.md"), "utf8");
        check(
          after.includes("intro") &&
            after.includes("Keep our team notes") &&
            !after.includes("\nold\n") &&
            (after.match(/<!-- taut:begin -->/g)?.length ?? 0) === 1,
          `init --agents complete run ${i + 1} corrupted markers`,
        );
      }
      console.log(`  [§8] init --agents safety (invalid UTF-8, bad markers, symlink preservation): OK`);
    }

    check(browser.getErrors().length === 0, `Browser console/page errors: ${browser.getErrors().join(" | ")}`);
  } finally {
    await server.close();
    await browser.close();
    for (const d of temps) {
      try { rmSync(d, { recursive: true, force: true }); } catch {}
    }
  }

  check(countChromiumByPid(browserPid) === 0, `Orphan Chromium process detected (pid=${browserPid})`);

  console.log(
    `PASS: GAP-022 In-Place Hydration (${engine}) — ${passed} assertions passed, ${failed} failed`,
  );
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
