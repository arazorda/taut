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
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
<script type="module">
import * as ProbePub from "/proj-js/Probe.App.mjs";
import * as ProbeInt from "/proj-js/_internal/Probe.App.mjs";
import * as RichPub from "/proj-js/Rich.App.mjs";
import * as RichInt from "/proj-js/_internal/Rich.App.mjs";
import { hydrateDirect } from "/std-rt/_taut_hydrate.mjs";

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
    const ssrHtml = ProbePub.probe_viewSsr(initState);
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
    const ssrHtml = RichPub.rich_viewSsr(initState);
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

    // Simulate pre-hydration user edits on <input> and <textarea>!
    ssrDraft.focus();
    ssrDraft.value = "UserTypedDraft";
    ssrDraft.setSelectionRange(4, 9);
    ssrTa.value = "UserTypedTextarea";

    const ctrl = makeCtrl(initState, (s, msg) => RichInt._fn$Rich_DApp$step_rich$raw(s, msg));
    const res = hydrateDirect(root, ctrl, RichPub.rich_viewBlock, { attachStream: false });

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
    parseSsrInto(RichPub.rich_viewSsr(initState), root);
    const ssrRow1 = root.querySelector("#row-1");
    const ctrl = makeCtrl(initState, (s, msg) => RichInt._fn$Rich_DApp$step_rich$raw(s, msg));
    const res = hydrateDirect(root, ctrl, RichPub.rich_viewBlock, {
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

  console.log(`=== GAP-022 Real In-Place Hydration Suite (${engine}, bin=${bin}) ===`);

  mkdirSync(join(projDir, "src/Probe"), { recursive: true });
  mkdirSync(join(projDir, "src/Rich"), { recursive: true });
  writeFileSync(join(projDir, "taut.toml"), `[package]\nname = "gap022_hydrate"\nversion = "0.1.0"\n`, "utf8");
  writeFileSync(join(projDir, "src/Probe/App.tt"), PROBE_APP_TT, "utf8");
  writeFileSync(join(projDir, "src/Rich/App.tt"), RICH_APP_TT, "utf8");

  // 1. Compile with `tautc check` and `tautc build --js`
  const chk = runBin(bin, ["check"], projDir);
  check(chk.status === 0, `tautc check failed:\n${chk.stdout}\n${chk.stderr}`);
  const bld = runBin(bin, ["build", "--js", projDir, "--out", outJs]);
  check(bld.status === 0, `tautc build --js failed:\n${bld.stdout}\n${bld.stderr}`);
  if (chk.status !== 0 || bld.status !== 0) {
    throw new Error("Compilation failed");
  }

  // 2. Verify SSR output directly on Node/Bun before launching Chromium
  const probePub = await import(`file://${join(outJs, "Probe.App.mjs")}`);
  const probeInt = await import(`file://${join(outJs, "_internal/Probe.App.mjs")}`);
  const ssrProbe = probePub.probe_viewSsr(probeInt._mk$Probe_DApp$State(1));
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
    check(id.taValuePreserved === "UserTypedTextarea", `rich: pre-hydration <textarea> typing lost: ${id.taValuePreserved}`);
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
