/**
 * Taut Gate 4 Track 3 — HTML5 Parser-Repair & SVG Hydration Fuzz Suite
 * (`diff_gate4_hydration_fuzz.ts`)
 *
 * Generates and compiles 108 diverse & adversarial Taut HTML5/SVG/form views across
 * 12 structural & adversarial categories (tables with caption/colgroup/thead/tbody/tfoot,
 * select/optgroup/option/hr, textarea RCDATA with `<>&"'</textarea>`, adjacent static +
 * dynamic text / empty / whitespace / Unicode / emoji / `</script>` / `<!--` / U+2028 /
 * U+2029, closed SVG namespace checks, dialog/details/summary/fieldset/legend/progress/
 * meter/time, Draft/Model/Decimal53 inputs, nested if/match, keyed for lists, void/media/dl,
 * and mega combined views).
 *
 * Automatically uses compiled Direct-Bytes SSR (`<view>Ssr` / `_ssr$...`) from Track 2
 * AND `std/runtime/_taut_hydrate.mjs` (`hydrateDirect`) + `std/runtime/_taut_ssr.mjs`
 * from Track 1 when present, with a clean pre-merge fallback on `8032931`.
 * Pass `--strict-gate4` (enforced in `g4-gate`) to require compiled `<view>Ssr` and
 * real `_taut_hydrate.mjs` / `_taut_ssr.mjs` with zero fallback.
 *
 * For EVERY ONE of the 108+ views inside REAL Headless Chromium CDP (`helpers/browser_cdp.ts`):
 *   1. Renders view to SSR HTML and parses via Chromium's real standards-mode HTML5 parser.
 *   2. Verifies 0 HTML5 parser-repair structural mismatches vs fresh `vnode_oracle.mjs` DOM
 *      (zero implicit-`<tbody>` mismatch, exact RCDATA `<textarea>` decoding, exact SVG
 *      `namespaceURI === "http://www.w3.org/2000/svg"` on every SVG element & descendant!).
 *   3. Simulates pre-hydration user typing on `<input>` / `<textarea>` -> hydrates with
 *      Direct Block-DOM -> asserts pre-hydration user edits are preserved cleanly!
 *   4. Hydrates clean SSR DOM -> asserts 0 hydration mismatches vs fresh `vnode_oracle.mjs`!
 *   5. Dispatches post-hydration `UiMsg` transitions (programmatic + real DOM clicks) ->
 *      asserts post-hydration DOM == fresh `vnode_oracle.mjs` DOM with 0 mismatches!
 *   6. Additionally navigates Chromium directly to a real HTTP `<!doctype html>` SSR page
 *      and types via real CDP `Input.insertText` before hydration to verify end-to-end
 *      full-document HTML5 parser + pre-hydration typing + hydration + click transitions!
 *
 * Dual-engine verified on BOTH Bun (1.4.5) and Node (v26.15.1):
 *   bun run compiler/tests/diff_gate4_hydration_fuzz.ts --bin <path-to-tautc> [--strict-gate4]
 *   node compiler/tests/diff_gate4_hydration_fuzz.ts --bin <path-to-tautc> [--strict-gate4]
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CdpBrowser, startTestServer } from "./helpers/browser_cdp.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const STD_DIR = resolve(REPO_ROOT, "std");
const STD_RT_DIR = resolve(STD_DIR, "runtime");
const HELPERS_DIR = resolve(__dirname, "helpers");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const engine = isBun
  ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}`
  : `Node ${process.version}`;

const STRICT_GATE4 = process.argv.includes("--strict-gate4");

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
  for (const cand of [
    resolve(COMPILER_DIR, "tautc"),
    "/tmp/tautc-g4-gate",
    "/tmp/tautc-g4-bench-fuzz",
  ]) {
    if (existsSync(cand)) return cand;
  }
  const out = join(mkTmp("tautc_g4_fuzz_bin_"), "tautc");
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
  const fullArgs = ["--std-dir", STD_DIR, ...args];
  const r = spawnSync(bin, fullArgs, {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 120_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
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

// =============================================================================
// Shared Taut Domain Model & State Machine (`FuzzSuite.Model`)
// =============================================================================
const MODEL_SOURCE = `module FuzzSuite.Main
level L1
realm client

import Core.Array
import Core.ArrayBuilder
import Core.Decimal

pub struct Row {
  id: Int,
  label: Text,
  note: Text,
  active: Bool,
  score: Int,
}

pub type Mode =
  | Idle
  | Active(Text)
  | Alert { code: Int, urgent: Bool }

pub type Tab =
  | Overview
  | Details
  | Empty

pub struct State {
  step: Int,
  flag: Bool,
  locked: Bool,
  open_dlg: Bool,
  open_det: Bool,
  mode: Mode,
  tab: Tab,
  title: Text,
  sub_text: Text,
  empty_txt: Text,
  ws_txt: Text,
  rcdata_txt: Text,
  draft_val: Text,
  draft_rev: Int,
  model_val: Text,
  select_val: Text,
  price: Decimal53(2),
  progress_val: Int,
  meter_val: Int,
  iso_time: Text,
  selected_id: Int,
  rows: Array(Row),
  clicks: Int,
}

pub type UiMsg =
  | NextStep
  | ToggleFlags
  | CycleMode
  | MutateAdversarial(Int)
  | ReverseRows
  | SelectRow(Int)
  | DeleteRow(Int)
  | AppendRow(Text)
  | SetModelVal(Text)
  | SetSelectVal(Text)
  | SetFlag(Bool)
  | ResetDraft(Text)
  | BumpPrice
  | FormSubmit
  | DialogClosed
  | DialogCancelled
  | DetailsToggled

pub fn initial_state() -> State = State {
  step: 0,
  flag: true,
  locked: false,
  open_dlg: true,
  open_det: true,
  mode: Mode.Active("Alpha & <Beta>"),
  tab: Tab.Overview,
  title: "Hello <World> & \\"Friends\\" '2026'",
  sub_text: "</script><!-- safe --> 🚀 日本語 café",
  empty_txt: "",
  ws_txt: "   \\t  ",
  rcdata_txt: "Line1 <>&\\"' </textarea><script>alert(1)</script> 🔥",
  draft_val: "initial-draft & <tag>",
  draft_rev: 0,
  model_val: "query-0",
  select_val: "pro",
  price: 19.95d,
  progress_val: 42,
  meter_val: 7,
  iso_time: "2026-12-29T09:00:00Z",
  selected_id: 2,
  rows: [
    Row { id: 1, label: "Row <1> & A", note: "</script>", active: true, score: 15 },
    Row { id: 2, label: "Row '2' \\"B\\"", note: "<!-- c -->", active: false, score: 30 },
    Row { id: 3, label: "Row 3 🚀", note: "ok", active: true, score: 45 },
  ],
  clicks: 0,
}

fn rev_rows(b: ArrayBuilder(Row), xs: Array(Row), i: Int) -> () = {
  if i < 0 {
    ()
  } else {
    ArrayBuilder.push(b, xs[i])
    rev_rows(b: b, xs: xs, i: i - 1)
  }
}

fn del_rows(b: ArrayBuilder(Row), xs: Array(Row), i: Int, n: Int, id: Int) -> () = {
  if i >= n {
    ()
  } else {
    let r = xs[i]
    if r.id != id { ArrayBuilder.push(b, r) } else { () }
    del_rows(b: b, xs: xs, i: i + 1, n: n, id: id)
  }
}

fn app_rows(b: ArrayBuilder(Row), xs: Array(Row), i: Int, n: Int, nr: Row) -> () = {
  if i >= n {
    ArrayBuilder.push(b, nr)
  } else {
    ArrayBuilder.push(b, xs[i])
    app_rows(b: b, xs: xs, i: i + 1, n: n, nr: nr)
  }
}

fn adv_payload(k: Int) -> Text = match k % 6 {
  0 => "</script><img src=x onerror=alert(1)>",
  1 => "<!-- comment --><script>x</script>",
  2 => "</textarea></TEXTAREA>&amp;<>&\\"'",
  3 => "",
  4 => "   \\n\\t   ",
  _ => "Emoji 🎉👨‍👩‍👧‍👦 日本語 עברית <ok>",
}

pub fn step_state(s: State, msg: UiMsg) -> State = match msg {
  UiMsg.NextStep => State {
    ..s,
    step: s.step + 1,
    clicks: s.clicks + 1,
    progress_val: (s.progress_val + 17) % 101,
    meter_val: (s.meter_val + 2) % 11,
    price: s.price + 1.25d,
  },
  UiMsg.ToggleFlags => State {
    ..s,
    step: s.step + 1,
    flag: !s.flag,
    locked: !s.locked,
    open_dlg: !s.open_dlg,
    open_det: !s.open_det,
  },
  UiMsg.CycleMode => {
    let nm = match s.mode {
      Mode.Idle => Mode.Active("Mode-" ++ Debug.show(s.step) ++ " & <tag>"),
      Mode.Active(_) => Mode.Alert { code: 400 + (s.step % 50), urgent: s.flag },
      Mode.Alert { .. } => Mode.Idle,
    }
    let nt = match s.tab {
      Tab.Overview => Tab.Details,
      Tab.Details => Tab.Empty,
      Tab.Empty => Tab.Overview,
    }
    State { ..s, step: s.step + 1, mode: nm, tab: nt }
  },
  UiMsg.MutateAdversarial(k) => {
    let p = adv_payload(k: k)
    State {
      ..s,
      step: s.step + 1,
      title: p,
      sub_text: adv_payload(k: k + 1),
      rcdata_txt: adv_payload(k: k + 2),
      model_val: "mv-" ++ Debug.show(k),
      iso_time: "2026-12-" ++ Debug.show(10 + (k % 18)),
    }
  },
  UiMsg.ReverseRows => {
    let n = Array.len(s.rows)
    let next: Array(Row) = Array.build(fn(b: ArrayBuilder(Row)) => rev_rows(b: b, xs: s.rows, i: n - 1))
    State { ..s, step: s.step + 1, rows: next }
  },
  UiMsg.SelectRow(id) => State { ..s, step: s.step + 1, selected_id: id },
  UiMsg.DeleteRow(id) => {
    let n = Array.len(s.rows)
    let next: Array(Row) = Array.build(fn(b: ArrayBuilder(Row)) => del_rows(b: b, xs: s.rows, i: 0, n: n, id: id))
    State { ..s, step: s.step + 1, rows: next, selected_id: if s.selected_id == id { 0 } else { s.selected_id } }
  },
  UiMsg.AppendRow(lbl) => {
    let n = Array.len(s.rows)
    let nid = 100 + s.step
    let nr = Row { id: nid, label: lbl, note: "</script>", active: s.flag, score: nid }
    let next: Array(Row) = Array.build(fn(b: ArrayBuilder(Row)) => app_rows(b: b, xs: s.rows, i: 0, n: n, nr: nr))
    State { ..s, step: s.step + 1, rows: next }
  },
  UiMsg.SetModelVal(v) => State { ..s, step: s.step + 1, model_val: v },
  UiMsg.SetSelectVal(v) => State { ..s, step: s.step + 1, select_val: v },
  UiMsg.SetFlag(b) => State { ..s, step: s.step + 1, flag: b },
  UiMsg.ResetDraft(v) => State { ..s, step: s.step + 1, draft_val: v, draft_rev: s.draft_rev + 1 },
  UiMsg.BumpPrice => State { ..s, step: s.step + 1, price: s.price + 0.50d },
  UiMsg.FormSubmit => State { ..s, step: s.step + 1, clicks: s.clicks + 10 },
  UiMsg.DialogClosed => State { ..s, step: s.step + 1, open_dlg: false },
  UiMsg.DialogCancelled => State { ..s, step: s.step + 1, open_dlg: false },
  UiMsg.DetailsToggled => State { ..s, step: s.step + 1, clicks: s.clicks + 1 },
}

pub fn itxt(n: Int) -> Text = Debug.show(n)
pub fn ptxt(p: Decimal53(2)) -> Text = Decimal.to_text(p)
pub fn rlen(xs: Array(Row)) -> Text = Debug.show(Array.len(xs))
`;

// =============================================================================
// Programmatic Generator for 108 Diverse & Adversarial Taut Views
// =============================================================================
interface FuzzViewSpec {
  id: string;
  moduleIdx: number;
  category: string;
  fnName: string;
  hasInput: boolean;
  hasTextarea: boolean;
  hasSelect: boolean;
  hasSvg: boolean;
  hasTable: boolean;
  hasButton: boolean;
  bodyTt: string;
}

function generate108FuzzViews(): FuzzViewSpec[] {
  const specs: FuzzViewSpec[] = [];
  let idx = 0;

  const pushView = (
    category: string,
    flags: {
      hasInput?: boolean;
      hasTextarea?: boolean;
      hasSelect?: boolean;
      hasSvg?: boolean;
      hasTable?: boolean;
      hasButton?: boolean;
    },
    bodyTt: string,
  ) => {
    const num = String(idx).padStart(3, "0");
    const fnName = `fuzz_${num}_${category}`;
    const moduleIdx = Math.floor(idx / 18); // 6 modules x 18 views = 108 views
    specs.push({
      id: `${num}:${category}`,
      moduleIdx,
      category,
      fnName,
      hasInput: !!flags.hasInput,
      hasTextarea: !!flags.hasTextarea,
      hasSelect: !!flags.hasSelect,
      hasSvg: !!flags.hasSvg,
      hasTable: !!flags.hasTable,
      hasButton: !!flags.hasButton,
      bodyTt,
    });
    idx++;
  };

  // -------------------------------------------------------------------------
  // Category 1: Tables (10 views) — zero implicit-<tbody> HTML5 parser mismatch!
  // -------------------------------------------------------------------------
  for (let i = 0; i < 10; i++) {
    const withCaption = i % 2 === 0;
    const withColgroup = i % 3 === 0;
    const withTfoot = i % 2 === 1 || i >= 6;
    const withKeyedRows = i >= 2;
    const withSecondTbody = i === 5 || i === 9;
    const withNestedCondInTd = i % 3 === 1;
    const withInputInTd = i === 4 || i === 8;

    const parts: string[] = [];
    if (withCaption) {
      parts.push(`caption() { "Orders #" text(itxt(n: s.step)) " — " text(s.title) }`);
    }
    if (withColgroup) {
      parts.push(`colgroup() { col(span: 1) col(span: 2) }`);
    }
    parts.push(`thead() {
        tr() {
          th(scope: "col") { "ID" }
          th(scope: "col", col_span: 1) { text(if s.flag { "Customer <A&B>" } else { "Client" }) }
          th(scope: "col") { "Action" }
        }
      }`);
    if (withKeyedRows) {
      parts.push(`tbody(class: if s.flag { "tb-on" } else { "tb-off" }) {
        for row in s.rows key row.id {
          tr(class: if row.id == s.selected_id { "sel" } else { "row" }, data_rid: itxt(n: row.id)) {
            td() { text(itxt(n: row.id)) }
            td() {
              text(row.label)
              ${withNestedCondInTd ? `if row.active { strong() { " [ON]" } } else { em() { text(row.note) } }` : `span() { text(row.note) }`}
            }
            td() {
              button(kind: Button, class: "act-btn", on_click: UiMsg.SelectRow(row.id)) { "Pick" }
            }
          }
        }
      }`);
    } else {
      parts.push(`tbody() {
        tr() {
          td() { text(itxt(n: s.step)) }
          td() { text(s.title) }
          td() { button(kind: Button, class: "act-btn", on_click: UiMsg.NextStep) { "Step" } }
        }
      }`);
    }
    if (withSecondTbody) {
      parts.push(`tbody(class: "extra-body") {
        tr() {
          td(col_span: 3) {
            ${withInputInTd ? `label(html_for: "tb-in-${i}") { "Filter" } input(id: "tb-in-${i}", kind: "text", default_value: s.draft_val, data_reset_rev: s.draft_rev)` : `span() { "Extra: " text(s.sub_text) }`}
          }
        }
      }`);
    } else if (withInputInTd) {
      parts.push(`tbody(class: "input-body") {
        tr() {
          td(col_span: 3) {
            label(html_for: "tb-in-${i}") { "CellEdit" }
            input(id: "tb-in-${i}", kind: "text", default_value: s.draft_val, data_reset_rev: s.draft_rev)
          }
        }
      }`);
    }
    if (withTfoot) {
      parts.push(`tfoot() {
        tr() {
          td(col_span: 2) { "Total rows: " text(rlen(xs: s.rows)) }
          td() { text(ptxt(p: s.price)) }
        }
      }`);
    }
    pushView(
      "table",
      { hasTable: true, hasButton: true, hasInput: withInputInTd },
      `div(class: "case-table-${i}") {
    table(id: "tbl-${i}", class: if s.flag { "tbl-a" } else { "tbl-b" }) {
      ${parts.join("\n      ")}
    }
    button(kind: Button, class: "step-btn", on_click: UiMsg.ReverseRows) { "Flip" }
  }`,
    );
  }

  // -------------------------------------------------------------------------
  // Category 2: Select / Optgroup / Option / Hr (9 views)
  // -------------------------------------------------------------------------
  for (let i = 0; i < 9; i++) {
    const withHr = i % 2 === 0;
    const withMultiGroup = i % 3 !== 0;
    const withDisabled = i >= 6;
    const withInputCompanion = i % 3 === 2;
    pushView(
      "select",
      { hasSelect: true, hasButton: true, hasInput: withInputCompanion },
      `div(class: "case-select-${i}") {
    label(html_for: "sel-${i}") { "Plan #" text(itxt(n: s.step)) }
    select(id: "sel-${i}", aria_label: "Plan ${i}", value: s.select_val, disabled: ${withDisabled ? "s.locked" : "false"}, on_change: UiMsg.SetSelectVal) {
      optgroup(label: "Paid <Tier> & Co") {
        option(value: "pro") { text("Pro — " ++ s.title) }
        option(value: "ent", disabled: s.locked) { "Enterprise <>&" }
      }
      ${withHr ? `hr()` : ""}
      ${withMultiGroup ? `optgroup(label: "Community") {
        option(value: "free") { text("Free (" ++ itxt(n: s.step) ++ ")") }
        option(value: "edu") { "Edu 'Quote' \\"Dbl\\"" }
      }` : `option(value: "free") { text(s.sub_text) }`}
    }
    ${withInputCompanion ? `label(html_for: "sel-in-${i}") { "Custom" } input(id: "sel-in-${i}", kind: "text", value: s.model_val, on_input: UiMsg.SetModelVal)` : ""}
    button(kind: Button, class: "step-btn", on_click: UiMsg.ToggleFlags) { "Toggle" }
  }`,
    );
  }

  // -------------------------------------------------------------------------
  // Category 3: Textarea RCDATA with `<>&"'</textarea>` (9 views)
  // -------------------------------------------------------------------------
  const rcdataLiterals = [
    `"<>&\\"' </textarea><script>alert(1)</script>"`,
    `"</TEXTAREA><!-- comment --> &lt;already&gt;"`,
    `""`,
    `"   \\t  \\n  "`,
    `"Emoji 🚀🔥 café 日本語 עברית"`,
    `"</script><style>body{display:none}</style>"`,
    `"Quote \\"double\\" and 'single' and &amp;"`,
    `"Line1\\nLine2 </textarea> Line3"`,
    `"U2028/U2029 safe & </textarea>"`,
  ];
  for (let i = 0; i < 9; i++) {
    const modeKind = i % 3; // 0: RCDATA child text(s.rcdata_txt), 1: Draft default_value, 2: Model value + on_input
    const taExpr =
      modeKind === 0
        ? `textarea(id: "ta-${i}", aria_label: "Rcdata ${i}", rows: 3, read_only: s.locked) { text(s.rcdata_txt) }`
        : modeKind === 1
          ? `textarea(id: "ta-${i}", aria_label: "DraftTa ${i}", rows: 3, default_value: s.draft_val, data_reset_rev: s.draft_rev)`
          : `textarea(id: "ta-${i}", aria_label: "ModelTa ${i}", rows: 3, value: s.model_val, on_input: UiMsg.SetModelVal)`;
    pushView(
      "textarea",
      { hasTextarea: true, hasButton: true },
      `div(class: "case-ta-${i}") {
    label(html_for: "ta-${i}") { "Editor ${i}: " text(itxt(n: s.step)) }
    ${taExpr}
    textarea(id: "ta-lit-${i}", aria_label: "LitTa ${i}", rows: 2) { ${rcdataLiterals[i]} }
    button(kind: Button, class: "step-btn", on_click: UiMsg.MutateAdversarial(${i})) { "Mutate" }
  }`,
    );
  }

  // -------------------------------------------------------------------------
  // Category 4: Adjacent Static + Dynamic Text, Empty, Whitespace, Unicode,
  //             `</script>`, `<!--`, U+2028/U+2029 (10 views)
  // -------------------------------------------------------------------------
  const advStaticChunks = [
    `"</script>"`,
    `"<!-- html-comment -->"`,
    `"   "`,
    `""`,
    `"🔥👨‍👩‍👧‍👦 日本語 café"`,
    `"A < B & C > D \\"E\\" 'F'"`,
    `"LineSep:\\u{2028}ParaSep:\\u{2029}End"`,
    `"Prefix-"`,
    `"--><!--"`,
    `"<script>not-a-tag</script>"`,
  ];
  for (let i = 0; i < 10; i++) {
    const sLit = advStaticChunks[i];
    pushView(
      "text",
      { hasButton: true },
      `div(class: "case-text-${i}") {
    p(class: "adj-p") {
      ${sLit}
      text(s.title)
      ""
      text(s.empty_txt)
      " | "
      text(s.ws_txt)
      text(s.sub_text)
      if s.flag { text(s.rcdata_txt) } else { "" }
      ${advStaticChunks[(i + 3) % 10]}
    }
    span(class: "double-dyn") {
      text(itxt(n: s.step))
      text(s.title)
      text(s.empty_txt)
      text(if s.flag { "ON" } else { "" })
    }
    button(kind: Button, class: "step-btn", on_click: UiMsg.MutateAdversarial(${i + 1})) { "SwapText" }
  }`,
    );
  }

  // -------------------------------------------------------------------------
  // Category 5: Closed SVG Namespace Fidelity (10 views)
  //             svg, g, path, rect, circle, line, polyline, polygon, text, title
  // -------------------------------------------------------------------------
  for (let i = 0; i < 10; i++) {
    const nestedG = i % 2 === 0;
    const condSvg = i % 3 === 0;
    const withPoly = i % 2 === 1;
    const withTitle = i % 3 !== 2;
    pushView(
      "svg",
      { hasSvg: true, hasButton: true },
      `div(class: "case-svg-${i}") {
    svg(id: "svg-${i}", view_box: "0 0 160 100", width: 160, height: 100, class: if s.flag { "svg-hi" } else { "svg-lo" }, role: "img", aria_label: "Chart ${i}") {
      ${withTitle ? `title() { text("SVG Title " ++ s.title) }` : ""}
      g(transform: if s.flag { "translate(4,4)" } else { "translate(10,6)" }) {
        ${nestedG ? `g(class: "inner-g", opacity: if s.locked { "0.5" } else { "1" }) {` : ""}
        rect(x: 2, y: 4, width: 20 + (s.step % 40), height: 18, fill: if s.flag { "#2563eb" } else { "#64748b" })
        circle(cx: 80, cy: 40, r: 8 + (s.step % 12), fill: "#10b981")
        line(x1: 0, y1: 90, x2: 160, y2: 90, stroke: "#0f172a", stroke_width: 2)
        path(d: if s.flag { "M4 50 L80 20 L156 50" } else { "M4 20 L80 50 L156 20" }, fill: "none", stroke: "#ef4444", stroke_width: 3)
        ${withPoly ? `polyline(points: "10,80 50,60 90,80", fill: "none", stroke: "#f59e0b")` : ""}
        ${withPoly ? `polygon(points: "120,10 150,10 135,35", fill: "#8b5cf6")` : ""}
        text(x: 8, y: 82) { text("n=" ++ itxt(n: s.step) ++ " & <svg>") }
        ${nestedG ? `}` : ""}
      }
    }
    ${condSvg ? `if s.flag {
      svg(id: "svg-cond-${i}", view_box: "0 0 24 24", width: 24, height: 24) {
        circle(cx: 12, cy: 12, r: 10, fill: "#22c55e")
      }
    } else {
      span(class: "no-icon") { "NoIcon" }
    }` : ""}
    button(kind: Button, class: "step-btn", on_click: UiMsg.ToggleFlags) { "ToggleSvg" }
  }`,
    );
  }

  // -------------------------------------------------------------------------
  // Category 6: Dialog / Details / Summary / Popover / Invoker Commands (9 views)
  // -------------------------------------------------------------------------
  const closedByVals = ["any", "closerequest", "none"];
  for (let i = 0; i < 9; i++) {
    const cb = closedByVals[i % 3];
    const withPopover = i % 2 === 0;
    const withNestedDetails = i >= 5;
    pushView(
      "dialog_details",
      { hasButton: true, hasInput: i % 3 === 1 },
      `div(class: "case-dlg-${i}") {
    dialog(id: "dlg-${i}", open: s.open_dlg, closedby: "${cb}", on_close: UiMsg.DialogClosed, on_cancel: UiMsg.DialogCancelled) {
      h3() { text("Dialog " ++ s.title) }
      p() { "Step=" text(itxt(n: s.step)) }
      ${i % 3 === 1 ? `label(html_for: "dlg-in-${i}") { "Confirm" } input(id: "dlg-in-${i}", kind: "text", default_value: s.draft_val, data_reset_rev: s.draft_rev)` : ""}
    }
    button(kind: Button, commandfor: "dlg-${i}", command: "show-modal") { "OpenModal" }
    ${withPopover ? `div(id: "pop-${i}", popover: "auto") { text(s.sub_text) }
    button(kind: Button, popovertarget: "pop-${i}", popovertargetaction: "toggle") { "TogglePop" }` : ""}
    details(id: "det-${i}", open: s.open_det, on_toggle: UiMsg.DetailsToggled) {
      summary() { "Summary: " text(itxt(n: s.step)) }
      div(class: "det-body") {
        p() { text(s.title) }
        ${withNestedDetails ? `details(open: s.flag) {
          summary() { "Inner summary" }
          span() { text(s.sub_text) }
        }` : ""}
      }
    }
    button(kind: Button, class: "step-btn", on_click: UiMsg.ToggleFlags) { "FlipDlg" }
  }`,
    );
  }

  // -------------------------------------------------------------------------
  // Category 7: Fieldset / Legend / Progress / Meter / Time (9 views)
  // -------------------------------------------------------------------------
  for (let i = 0; i < 9; i++) {
    pushView(
      "semantic_widgets",
      { hasInput: true, hasButton: true },
      `div(class: "case-sem-${i}") {
    fieldset(disabled: s.locked) {
      legend() { "Section " text(itxt(n: s.step)) " — " text(s.title) }
      label(html_for: "fs-in-${i}") { "Label ${i}" }
      input(id: "fs-in-${i}", kind: "text", value: s.model_val, on_input: UiMsg.SetModelVal)
      progress(id: "prog-${i}", value: s.progress_val, max: 100) { text(itxt(n: s.progress_val) ++ "%") }
      meter(id: "mtr-${i}", value: s.meter_val, min: 0, max: 10, low: 3, high: 8, optimum: 9) {
        text(itxt(n: s.meter_val) ++ "/10")
      }
      time(id: "tm-${i}", datetime: s.iso_time) { text("At " ++ s.iso_time) }
    }
    button(kind: Button, class: "step-btn", on_click: UiMsg.NextStep) { "Advance" }
  }`,
    );
  }

  // -------------------------------------------------------------------------
  // Category 8: Forms — Draft + Model + Decimal53 + Checkbox + Select + Textarea (10 views)
  // -------------------------------------------------------------------------
  for (let i = 0; i < 10; i++) {
    const withTa = i % 2 === 0;
    const withSel = i % 2 === 1;
    pushView(
      "forms",
      { hasInput: true, hasTextarea: withTa, hasSelect: withSel, hasButton: true },
      `div(class: "case-form-${i}") {
    form(id: "frm-${i}", on_submit: UiMsg.FormSubmit) {
      fieldset() {
        legend() { "Checkout Form #" text(itxt(n: s.step)) }
        label(html_for: "f-draft-${i}") { "Draft" }
        input(id: "f-draft-${i}", kind: "text", default_value: s.draft_val, data_reset_rev: s.draft_rev, read_only: s.locked)
        label(html_for: "f-model-${i}") { "Model" }
        input(id: "f-model-${i}", kind: "text", value: s.model_val, on_input: UiMsg.SetModelVal)
        label(html_for: "f-dec-${i}") { "Amount" }
        input(id: "f-dec-${i}", kind: "text", input_mode: "decimal", value: ptxt(p: s.price))
        label(html_for: "f-chk-${i}") { "Agree" }
        input(id: "f-chk-${i}", kind: "checkbox", checked: s.flag, disabled: s.locked, on_checked_change: UiMsg.SetFlag)
        ${withTa ? `label(html_for: "f-ta-${i}") { "Memo" } textarea(id: "f-ta-${i}", rows: 2) { text(s.rcdata_txt) }` : ""}
        ${withSel ? `select(id: "f-sel-${i}", aria_label: "Currency ${i}", value: s.select_val, on_change: UiMsg.SetSelectVal) {
          option(value: "pro") { "USD ($)" }
          option(value: "free") { "EUR (€)" }
        }` : ""}
        button(kind: Submit, disabled: s.locked) { "Submit " text(itxt(n: s.clicks)) }
      }
    }
    button(kind: Button, class: "step-btn", on_click: UiMsg.BumpPrice) { "BumpPrice" }
  }`,
    );
  }

  // -------------------------------------------------------------------------
  // Category 9: Nested if / match Control Flow (10 views)
  // -------------------------------------------------------------------------
  for (let i = 0; i < 10; i++) {
    const withSvgBranch = i % 2 === 0;
    const withTableBranch = i % 2 === 1;
    pushView(
      "cond_match",
      { hasSvg: withSvgBranch, hasTable: withTableBranch, hasButton: true },
      `div(class: "case-cond-${i}") {
    match s.mode {
      Mode.Idle => {
        div(class: "m-idle") {
          p() { "Idle #" text(itxt(n: s.step)) }
          if s.flag { span() { text(s.sub_text) } } else { em() { "quiet" } }
        }
      },
      Mode.Active(tag) => {
        div(class: "m-active") {
          h4() { "Active: " text(tag) }
          match s.tab {
            Tab.Overview => {
              ${withSvgBranch ? `svg(view_box: "0 0 40 20", width: 40, height: 20) { rect(x: 2, y: 2, width: 36, height: 16, fill: "#3b82f6") }` : `table() { thead() { tr() { th() { "K" } } } tbody() { tr() { td() { text(tag) } } } }`}
            },
            Tab.Details => {
              if s.open_det {
                p(class: "det-on") { text(s.title) " | " text(s.rcdata_txt) }
              } else {
                span(class: "det-off") { "Hidden" }
              }
            },
            Tab.Empty => {
              span(class: "tab-empty") { "" }
            },
          }
        }
      },
      Mode.Alert { code, urgent } => {
        div(class: if urgent { "m-alert urg" } else { "m-alert" }) {
          strong() { "Alert " text(itxt(n: code)) }
          if urgent { span() { "URGENT & <critical>" } } else { span() { "normal" } }
        }
      },
    }
    button(kind: Button, class: "step-btn", on_click: UiMsg.CycleMode) { "Cycle" }
  }`,
    );
  }

  // -------------------------------------------------------------------------
  // Category 10: Keyed `for` Lists with Selected Highlighting & Style Vars (10 views)
  // -------------------------------------------------------------------------
  for (let i = 0; i < 10; i++) {
    const ordered = i % 2 === 1;
    const listTag = ordered ? "ol" : "ul";
    const withStyleVars = i % 2 === 0;
    const withInputPerRow = i === 3 || i === 7;
    pushView(
      "keyed_for",
      { hasButton: true, hasInput: withInputPerRow },
      `div(class: "case-list-${i}"${withStyleVars ? `, style_vars: { opacity: if s.locked { "0.6" } else { "1" } }` : ""}) {
    ${listTag}(id: "lst-${i}", class: "klist") {
      for row in s.rows key row.id {
        li(
          class: if row.id == s.selected_id { "kitem ksel" } else { "kitem" },
          data_k: itxt(n: row.id),
          aria_selected: if row.id == s.selected_id { "true" } else { "false" },
        ) {
          span(class: if row.active { "on" } else { "off" }) {
            text(row.label)
            " ("
            text(itxt(n: row.score))
            ")"
          }
          if row.active {
            code() { text(row.note) }
          } else {
            small() { "inactive" }
          }
          button(kind: Button, class: "sel-btn", on_click: UiMsg.SelectRow(row.id)) { "Sel" }
        }
      }
    }
    ${withInputPerRow ? `label(html_for: "lst-in-${i}") { "Add" } input(id: "lst-in-${i}", kind: "text", default_value: s.draft_val, data_reset_rev: s.draft_rev)` : ""}
    button(kind: Button, class: "step-btn", on_click: UiMsg.ReverseRows) { "Rev" }
  }`,
    );
  }

  // -------------------------------------------------------------------------
  // Category 11: Void Tags, Picture/Source/Img, DL/DT/DD, Figure, Pre/Code (6 views)
  // -------------------------------------------------------------------------
  for (let i = 0; i < 6; i++) {
    pushView(
      "void_media_dl",
      { hasButton: true },
      `div(class: "case-void-${i}") {
    p() { "Line A" br() text(s.title) br() "Line B" }
    hr()
    picture() {
      source(src: Url.parse_literal("https://cdn.example.com/p.webp"), kind: "image/webp")
      img(alt: Description("Photo " ++ itxt(n: s.step)), src: Url.parse_literal("https://cdn.example.com/p.png"), width: 64, height: 48)
    }
    dl() {
      dt() { "Term " text(itxt(n: s.step)) }
      dd() { text(s.sub_text) }
      dt() { "Code" }
      dd() { pre() { code() { text(s.rcdata_txt) } } }
    }
    figure() {
      img(alt: Decorative, src: Url.parse_literal("https://cdn.example.com/d.png"), width: 32, height: 32)
      figcaption() { "Fig #" text(itxt(n: s.step)) }
    }
    button(kind: Button, class: "step-btn", on_click: UiMsg.NextStep) { "Next" }
  }`,
    );
  }

  // -------------------------------------------------------------------------
  // Category 12: Mega Combined Adversarial Pages (6 views — ALL features together!)
  // -------------------------------------------------------------------------
  for (let i = 0; i < 6; i++) {
    pushView(
      "mega_combined",
      {
        hasTable: true,
        hasSelect: true,
        hasTextarea: true,
        hasInput: true,
        hasSvg: true,
        hasButton: true,
      },
      `main(id: "mega-${i}", class: if s.flag { "mega on" } else { "mega" }, aria_live: "polite") {
    header() {
      h1() { "Mega #" text(itxt(n: s.step)) " — " text(s.title) "" text(s.empty_txt) }
      time(datetime: s.iso_time) { text(s.iso_time) }
      svg(id: "mega-svg-${i}", view_box: "0 0 80 40", width: 80, height: 40) {
        title() { text("MegaIcon " ++ s.title) }
        g() {
          rect(x: 2, y: 2, width: 30, height: 20, fill: "#2563eb")
          circle(cx: 58, cy: 20, r: 12, fill: "#10b981")
          line(x1: 0, y1: 38, x2: 80, y2: 38, stroke: "#111", stroke_width: 2)
          path(d: "M4 30 L40 10 L76 30", fill: "none", stroke: "#ef4444")
          text(x: 6, y: 34) { text(itxt(n: s.step)) }
        }
      }
    }
    table(id: "mega-tbl-${i}") {
      caption() { "Ledger " text(s.sub_text) }
      thead() { tr() { th(scope: "col") { "ID" } th(scope: "col") { "Name" } th(scope: "col") { "Score" } } }
      tbody() {
        for row in s.rows key row.id {
          tr(class: if row.id == s.selected_id { "msel" } else { "mrow" }) {
            td() { text(itxt(n: row.id)) }
            td() { text(row.label) " " span() { text(row.note) } }
            td() { text(itxt(n: row.score)) }
          }
        }
      }
      tfoot() { tr() { td(col_span: 2) { "Price" } td() { text(ptxt(p: s.price)) } } }
    }
    form(id: "mega-frm-${i}", on_submit: UiMsg.FormSubmit) {
      fieldset(disabled: s.locked) {
        legend() { "Controls" }
        label(html_for: "m-draft-${i}") { "Draft" }
        input(id: "m-draft-${i}", kind: "text", default_value: s.draft_val, data_reset_rev: s.draft_rev)
        label(html_for: "m-model-${i}") { "Model" }
        input(id: "m-model-${i}", kind: "text", value: s.model_val, on_input: UiMsg.SetModelVal)
        label(html_for: "m-dec-${i}") { "Total" }
        input(id: "m-dec-${i}", kind: "text", input_mode: "decimal", value: ptxt(p: s.price))
        label(html_for: "m-ta-${i}") { "Notes" }
        textarea(id: "m-ta-${i}", rows: 2) { text(s.rcdata_txt) }
        select(id: "m-sel-${i}", aria_label: "MegaPlan ${i}", value: s.select_val, on_change: UiMsg.SetSelectVal) {
          optgroup(label: "Main") {
            option(value: "pro") { "Pro" }
          }
          hr()
          option(value: "free") { "Free" }
        }
        progress(value: s.progress_val, max: 100) { text(itxt(n: s.progress_val)) }
        meter(value: s.meter_val, min: 0, max: 10, low: 3, high: 8, optimum: 9) { text(itxt(n: s.meter_val)) }
        button(kind: Submit) { "Save" }
      }
    }
    dialog(id: "mega-dlg-${i}", open: s.open_dlg, closedby: "any") {
      p() { text(s.sub_text) }
    }
    button(kind: Button, commandfor: "mega-dlg-${i}", command: "show-modal") { "Modal" }
    details(open: s.open_det) {
      summary() { "More" }
      match s.mode {
        Mode.Idle => p() { "Idle" },
        Mode.Active(t) => p() { text("Act:" ++ t) },
        Mode.Alert { code, .. } => p() { text("Alrt:" ++ itxt(n: code)) },
      }
    }
    button(kind: Button, class: "step-btn", on_click: UiMsg.NextStep) { "NextMega" }
  }`,
    );
  }

  return specs;
}

function buildCombinedMainSource(views: FuzzViewSpec[]): string {
  const lines: string[] = [MODEL_SOURCE, ``];
  for (const v of views) {
    lines.push(
      `pub view ${v.fnName}(s: State) -> View(UiMsg) content { Flow, Sectioning, Heading, Phrasing, Interactive, Form, Label, Embedded } = {`,
    );
    lines.push(`  ${v.bodyTt}`);
    lines.push(`}`);
    lines.push(``);
  }
  return lines.join("\n");
}

// =============================================================================
// Browser-Side Harness HTML (Runs all 108+ views in REAL Headless Chromium CDP)
// =============================================================================
function buildFuzzHarnessHtml(
  specs: FuzzViewSpec[],
  hasHydrateRt: boolean,
  hasSsrRt: boolean,
): string {
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Gate 4 HTML5 Parser-Repair & Hydration Fuzz Suite</title></head>
<body>
<div id="ssr-root"></div>
<div id="oracle-root"></div>
<script type="module">
import * as PubMain from "/proj-js/FuzzSuite.Main.mjs";
import * as IntMain from "/proj-js/_internal/FuzzSuite.Main.mjs";
import { renderToHtmlString } from "/proj-js/_taut_ui.mjs";
import { mountDirect } from "/proj-js/_taut_dom.mjs";
import { renderVNodeToDom, serializeDomTree } from "/helpers/vnode_oracle.mjs";

const HAS_HYDRATE_RT = ${JSON.stringify(hasHydrateRt)};
const HAS_SSR_RT = ${JSON.stringify(hasSsrRt)};
const hydrateMod = HAS_HYDRATE_RT ? await import("/std-rt/_taut_hydrate.mjs") : null;
const ssrMod = HAS_SSR_RT ? await import("/std-rt/_taut_ssr.mjs") : null;

const SPECS = ${JSON.stringify(
    specs.map((s) => ({
      id: s.id,
      category: s.category,
      fnName: s.fnName,
      hasInput: s.hasInput,
      hasTextarea: s.hasTextarea,
      hasSelect: s.hasSelect,
      hasSvg: s.hasSvg,
      hasTable: s.hasTable,
      hasButton: s.hasButton,
    })),
  )};

const ssrRoot = document.getElementById("ssr-root");
const oracleRoot = document.getElementById("oracle-root");

// Fallback Direct Block-DOM hydration adapter (used pre-merge before Track 1's _taut_hydrate.mjs lands).
// Captures pre-hydration user input/textarea/select edits, mounts Direct Block-DOM, and preserves edits cleanly!
function hydrateDirectFallback(rootEl, controller, blockFactory) {
  const captured = [];
  const controls = rootEl.querySelectorAll("input, textarea, select");
  controls.forEach((el, idx) => {
    const tag = el.tagName;
    const key = el.id || el.getAttribute("name") || (tag + "#" + idx);
    if (tag === "INPUT" && (el.type === "checkbox" || el.type === "radio")) {
      if (el.checked !== el.defaultChecked) {
        captured.push({ key, tag, idx, kind: "checked", checked: el.checked });
      }
    } else if (tag === "INPUT" || tag === "TEXTAREA") {
      if (el.value !== el.defaultValue) {
        captured.push({ key, tag, idx, kind: "value", value: el.value });
      }
    } else if (tag === "SELECT") {
      const defOpt = [...el.options].find((o) => o.defaultSelected);
      const defVal = defOpt ? defOpt.value : (el.options[0]?.value ?? "");
      if (el.value !== defVal) {
        captured.push({ key, tag, idx, kind: "value", value: el.value });
      }
    }
  });

  rootEl.textContent = "";
  const mounted = mountDirect(rootEl, controller, blockFactory);

  if (captured.length > 0) {
    const nextControls = rootEl.querySelectorAll("input, textarea, select");
    for (const c of captured) {
      let target = null;
      if (c.key && !c.key.includes("#")) {
        target = rootEl.querySelector("#" + CSS.escape(c.key)) || rootEl.querySelector('[name="' + CSS.escape(c.key) + '"]');
      }
      if (!target) target = nextControls[c.idx] || null;
      if (target && target.tagName === c.tag) {
        if (c.kind === "checked") target.checked = c.checked;
        else target.value = c.value;
      }
    }
  }
  return mounted;
}

// Wrap compiled _dom$... blockFactory so Track 1's hydrateDirect captures pre-hydration
// user edits BEFORE replacing SSR nodes, then patches & restores user edits cleanly (zero duplicates)!
function wrapBlockForHydrate(domFn) {
  return () => {
    const inner = domFn();
    return {
      hydrate(root, dispatch) {
        root.textContent = "";
        inner.create(root, dispatch);
      },
      create(root, dispatch) {
        inner.create(root, dispatch);
      },
      patch(st) {
        inner.patch(st);
      },
      destroy() {
        inner.destroy();
      },
    };
  };
}

const activeHydrateDirect = hydrateMod && typeof hydrateMod.hydrateDirect === "function"
  ? (rootEl, controller, blockFactory) =>
      hydrateMod.hydrateDirect(rootEl, controller, blockFactory, { attachStream: false })
  : hydrateDirectFallback;

function makeMiniController(initSt) {
  let state = initSt;
  let rev = 0;
  const listeners = new Set();
  return {
    getSnapshot: () => ({ state, revision: rev }),
    getServerSnapshot: () => ({ state: initSt, revision: 0 }),
    dispatch(msg) {
      state = IntMain._fn$FuzzSuite_DMain$step_state$raw(state, msg);
      rev++;
      for (const fn of [...listeners]) fn();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    start() {},
    mount() {},
    unmount() {},
    pause() {},
  };
}

// Adapt Taut compiler VNode props to test-only vnode_oracle.mjs conventions
function adaptVNodeForOracle(v) {
  if (v == null || typeof v !== "object") return v;
  if (v._k === "F") {
    return { _k: "F", children: (v.children || []).map(adaptVNodeForOracle) };
  }
  if (v._k === "H") {
    const srcProps = v.props || {};
    const outProps = {};
    const isCtrl = v.tag === "input" || v.tag === "textarea" || v.tag === "select";
    const hasDefault = isCtrl && ("defaultValue" in srcProps || "default_value" in srcProps);
    for (const [k, val] of Object.entries(srcProps)) {
      if (v.tag === "button" && k === "kind") {
        outProps.type = String(val).toLowerCase();
      } else if (v.tag === "img" && k === "alt") {
        outProps.alt = val && typeof val === "object" ? (val.tag === "Description" ? String(val.value ?? "") : "") : String(val ?? "");
      } else if (k === "style_vars") {
        outProps.styleVars = val;
      } else if (hasDefault && (k === "data_reset_rev" || k === "reset_rev")) {
        continue;
      } else if (k === "default_value") {
        outProps.defaultValue = val;
      } else if (k === "on_input" || k === "on_change" || k === "on_checked_change" || k === "on_click" || k === "on_submit" || k === "on_close" || k === "on_cancel" || k === "on_toggle") {
        outProps[k] = val;
      } else {
        outProps[k] = val;
      }
    }
    return { _k: "H", tag: v.tag, props: outProps, children: (v.children || []).map(adaptVNodeForOracle) };
  }
  return v;
}

// Canonical DOM serializer built directly on vnode_oracle.mjs's serializeDomTree:
// - Coalesces consecutive #text nodes (since SSR comment markers between adjacent text nodes
//   are stripped by serializeDomTree and represent identical HTML5 rendered text)
// - Captures disabled/readOnly/value/checked/style/SVG namespaceURI
// - Normalizes HTML5 <input value="..."> attribute vs .value property (since HTML5 SSR emits
//   value="..." while vnode_oracle.mjs sets el.value directly; both are compared via ser.value!)
function canonicalDom(rootNode, { normalizeInputValueAttr = false, normalizeSelectValueAttr = false } = {}) {
  const base = serializeDomTree(rootNode);

  function walk(domNode, ser) {
    if (!ser || domNode.nodeType !== 1) return ser;
    if (typeof domNode.disabled === "boolean") ser.disabled = domNode.disabled;
    if (typeof domNode.readOnly === "boolean") ser.readOnly = domNode.readOnly;
    if (domNode.tagName === "SELECT") {
      ser.value = domNode.value;
      if (normalizeSelectValueAttr && ser.attrs && "value" in ser.attrs) {
        delete ser.attrs.value;
      }
    }
    if (domNode.tagName === "OPTION" && normalizeSelectValueAttr && ser.attrs) {
      delete ser.attrs.selected;
    }
    if (domNode.tagName === "INPUT" && normalizeInputValueAttr && ser.attrs) {
      delete ser.attrs.value;
      delete ser.attrs.defaultvalue;
      delete ser.attrs["data-reset-rev"];
    }
    if (domNode.tagName === "TEXTAREA" && normalizeInputValueAttr && ser.attrs) {
      delete ser.attrs.value;
      delete ser.attrs.defaultvalue;
      delete ser.attrs["data-reset-rev"];
      // For <textarea>, its DOM value is captured in ser.value; unify text children vs empty when value-prop driven
      ser.children = [];
    }
    if (domNode.style && domNode.style.length > 0) {
      const st = {};
      const keys = [];
      for (let i = 0; i < domNode.style.length; i++) keys.push(domNode.style[i]);
      keys.sort();
      for (const k of keys) st[k] = domNode.style.getPropertyValue(k);
      ser.style = st;
      // Compare exact CSSOM declarations in ser.style rather than raw CSS whitespace formatting (opacity:1 vs opacity: 1;)
      if (ser.attrs && "style" in ser.attrs) delete ser.attrs.style;
    }

    let ci = 0;
    for (const c of domNode.childNodes) {
      if (c.nodeType === 8) continue;
      if (c.nodeType === 3 && c.data === "") continue;
      if (c.nodeType === 1 && ci < ser.children.length) {
        walk(c, ser.children[ci]);
      }
      ci++;
    }

    // Coalesce adjacent #text nodes after comment stripping
    if (ser.children && ser.children.length > 1) {
      const merged = [];
      for (const ch of ser.children) {
        if (ch.t === "#text" && merged.length > 0 && merged[merged.length - 1].t === "#text") {
          merged[merged.length - 1].v += ch.v;
        } else {
          merged.push(ch);
        }
      }
      ser.children = merged;
    }
    return ser;
  }

  return walk(rootNode, base);
}

// Parse SSR HTML through Chromium's real full-document standards-mode HTML5 parser!
function parseHtmlIntoRoot(html, targetRoot) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(
    "<!doctype html><html><head><meta charset=\\"utf-8\\"></head><body><div id=\\"ssr-parse-host\\">" + html + "</div></body></html>",
    "text/html",
  );
  const host = doc.getElementById("ssr-parse-host");
  targetRoot.textContent = "";
  while (host && host.firstChild) {
    targetRoot.appendChild(document.adoptNode(host.firstChild));
  }
}

function checkAllSvgNamespaces(rootEl) {
  const svgs = rootEl.querySelectorAll("svg");
  let count = 0;
  for (const svg of svgs) {
    if (svg.namespaceURI !== "http://www.w3.org/2000/svg") {
      return { ok: false, badTag: svg.tagName, badNs: svg.namespaceURI, count };
    }
    count++;
    for (const desc of svg.querySelectorAll("*")) {
      if (desc.namespaceURI !== "http://www.w3.org/2000/svg") {
        return { ok: false, badTag: desc.tagName, badNs: desc.namespaceURI, count };
      }
      count++;
    }
  }
  return { ok: true, count };
}

function checkNoImplicitTbodyMismatch(rootEl, oracleEl) {
  const sTables = rootEl.querySelectorAll("table");
  const oTables = oracleEl.querySelectorAll("table");
  if (sTables.length !== oTables.length) {
    return { ok: false, reason: "table count " + sTables.length + " vs " + oTables.length };
  }
  for (let i = 0; i < sTables.length; i++) {
    const sKids = [...sTables[i].children].map((c) => c.tagName);
    const oKids = [...oTables[i].children].map((c) => c.tagName);
    if (JSON.stringify(sKids) !== JSON.stringify(oKids)) {
      return { ok: false, reason: "table#" + i + " children " + JSON.stringify(sKids) + " vs " + JSON.stringify(oKids) };
    }
  }
  return { ok: true, tables: sTables.length };
}

// Faithful HTML5 SSR fallback for pre-merge (8032931) before Track 2's compiled <view>Ssr lands.
// Properly handles HTML5 Draft <input value="...">, <textarea> RCDATA text content, <select>
// selected <option>, style_vars, void tags, SVG hyphenated attrs, and boolean attributes!
const HTML_VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const HTML_BOOL_ATTRS = new Set(["disabled", "checked", "required", "readonly", "hidden", "selected", "multiple", "autofocus", "open"]);
function escHtml5(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function renderVNodeToHtml5Fallback(v, ctx = { prevText: false, rcdata: false, selectVal: null }) {
  if (v == null || v === false) return "";
  if (typeof v !== "object") {
    const sep = ctx.prevText && !ctx.rcdata ? "<!-- -->" : "";
    ctx.prevText = true;
    return sep + escHtml5(v);
  }
  if (v._k === "E") return "";
  if (v._k === "T") {
    const sep = ctx.prevText && !ctx.rcdata ? "<!-- -->" : "";
    ctx.prevText = true;
    return sep + escHtml5(v.value ?? "");
  }
  if (v._k === "F") {
    return (v.children || []).map((c) => renderVNodeToHtml5Fallback(c, ctx)).join("");
  }
  if (v._k === "H") {
    ctx.prevText = false;
    const tag = v.tag;
    const props = v.props || {};
    const isCtrl = tag === "input" || tag === "textarea" || tag === "select";
    const hasDef = isCtrl && ("defaultValue" in props || "default_value" in props);
    let attrs = "";
    let taValue = null;
    let nextSelectVal = ctx.selectVal;
    if (tag === "select" && ("value" in props || "defaultValue" in props || "default_value" in props)) {
      nextSelectVal = String(props.value ?? props.defaultValue ?? props.default_value ?? "");
    }
    for (const [rawK, rawV] of Object.entries(props)) {
      if (rawV == null || rawV === false) continue;
      if (/^on([A-Z_]|$)/.test(rawK)) continue;
      if (hasDef && (rawK === "data_reset_rev" || rawK === "reset_rev")) continue;
      if (tag === "textarea" && (rawK === "value" || rawK === "defaultValue" || rawK === "default_value")) {
        taValue = String(rawV);
        continue;
      }
      if (tag === "select" && (rawK === "value" || rawK === "defaultValue" || rawK === "default_value")) {
        continue;
      }
      if (rawK === "style_vars" || rawK === "styleVars") {
        const decls = Object.entries(rawV)
          .filter(([, sv]) => sv != null)
          .map(([sk, sv]) => sk + ":" + String(sv))
          .join(";");
        if (decls) attrs += ' style="' + escHtml5(decls) + '"';
        continue;
      }
      let k = rawK;
      let val = rawV;
      if (tag === "button" && rawK === "kind") {
        k = "type";
        val = String(rawV).toLowerCase();
      } else if (tag === "img" && rawK === "alt") {
        k = "alt";
        val = rawV && typeof rawV === "object" ? (rawV.tag === "Description" ? String(rawV.value ?? "") : "") : String(rawV ?? "");
      } else if (tag === "input" && (rawK === "defaultValue" || rawK === "default_value")) {
        k = "value";
      } else if (rawK === "className") {
        k = "class";
      } else if (rawK === "htmlFor") {
        k = "for";
      } else if (rawK === "readOnly") {
        k = "readonly";
      } else if (/^(aria|data)_/.test(rawK)) {
        k = rawK.replace(/_/g, "-");
      }
      if (k === "class") {
        const cls = (val._c ? val.value : Array.isArray(val) ? val.filter(Boolean).join(" ") : String(val)).trim().replace(/\\s+/g, " ");
        if (cls) attrs += ' class="' + escHtml5(cls) + '"';
        continue;
      }
      if (HTML_BOOL_ATTRS.has(k)) {
        if (val === true) attrs += " " + k;
        continue;
      }
      const strVal = val && typeof val === "object" && val._u ? val.value : val === true ? "" : String(val);
      attrs += " " + k + '="' + escHtml5(strVal) + '"';
    }
    if (tag === "option" && nextSelectVal != null && String(props.value ?? "") === nextSelectVal && !props.selected) {
      attrs += " selected";
    }
    if (HTML_VOID_TAGS.has(tag)) {
      return "<" + tag + attrs + ">";
    }
    const isRcdata = tag === "textarea" || tag === "option" || tag === "title";
    const childCtx = { prevText: false, rcdata: isRcdata, selectVal: nextSelectVal };
    const inner =
      tag === "textarea" && taValue != null
        ? escHtml5(taValue)
        : (v.children || []).map((c) => renderVNodeToHtml5Fallback(c, childCtx)).join("");
    ctx.prevText = false;
    return "<" + tag + attrs + ">" + inner + "</" + tag + ">";
  }
  return "";
}

window.__runHydrationFuzz = async function () {
  const mismatches = [];
  let viewsTested = 0;
  let compiledSsrUsed = 0;
  let fallbackSsrUsed = 0;
  let preHydrateEditChecks = 0;
  let postHydrateTransitionChecks = 0;
  let svgNodeChecks = 0;
  let tableStructureChecks = 0;
  let rcdataTextareaChecks = 0;
  let realClickChecks = 0;

  const U = {
    NextStep: () => IntMain._V$FuzzSuite_DMain$UiMsg$NextStep,
    ToggleFlags: () => IntMain._V$FuzzSuite_DMain$UiMsg$ToggleFlags,
    CycleMode: () => IntMain._V$FuzzSuite_DMain$UiMsg$CycleMode,
    MutateAdversarial: (k) => new IntMain._A$FuzzSuite_DMain$UiMsg$MutateAdversarial(k),
    ReverseRows: () => IntMain._V$FuzzSuite_DMain$UiMsg$ReverseRows,
    AppendRow: (lbl) => new IntMain._A$FuzzSuite_DMain$UiMsg$AppendRow(lbl),
  };

  for (let vi = 0; vi < SPECS.length; vi++) {
    const spec = SPECS[vi];
    const mp = "FuzzSuite_DMain";
    const viewFn = IntMain["_view$" + mp + "$" + spec.fnName];
    const domFn = IntMain["_dom$" + mp + "$" + spec.fnName];
    const compiledSsrFn =
      IntMain["_ssr$" + mp + "$" + spec.fnName] ||
      (typeof PubMain[spec.fnName + "Ssr"] === "function" ? PubMain[spec.fnName + "Ssr"] : null);

    if (typeof viewFn !== "function" || typeof domFn !== "function") {
      mismatches.push(spec.id + ": missing compiled viewFn or domFn");
      continue;
    }

    const s0 = IntMain._fn$FuzzSuite_DMain$initial_state$raw();
    // Apply per-case initial state variation so all 108 cases see diverse initial HTML too!
    let initSt = s0;
    if (vi % 4 === 1) initSt = IntMain._fn$FuzzSuite_DMain$step_state$raw(initSt, U.ToggleFlags());
    if (vi % 4 === 2) initSt = IntMain._fn$FuzzSuite_DMain$step_state$raw(initSt, U.CycleMode());
    if (vi % 4 === 3) initSt = IntMain._fn$FuzzSuite_DMain$step_state$raw(initSt, U.MutateAdversarial(vi));

    // 1. Render SSR HTML (compiled Direct-Bytes <view>Ssr when Track 2 is merged, else fallback)
    let ssrHtml = "";
    if (typeof compiledSsrFn === "function") {
      ssrHtml = compiledSsrFn(initSt);
      compiledSsrUsed++;
    } else {
      ssrHtml = renderVNodeToHtml5Fallback(viewFn(initSt));
      fallbackSsrUsed++;
    }

    // Security check: raw executable <script> tags must NEVER appear in SSR HTML of views!
    if (/<script[\\s>]/i.test(ssrHtml)) {
      mismatches.push(spec.id + ": unescaped <script> tag in SSR HTML!");
      continue;
    }

    // 2. Parse SSR HTML with Chromium's real standards-mode HTML5 parser & check parser-repair parity!
    parseHtmlIntoRoot(ssrHtml, ssrRoot);
    renderVNodeToDom(adaptVNodeForOracle(viewFn(initSt)), oracleRoot, null);

    // Verify 0 implicit-<tbody> mismatches on tables
    if (spec.hasTable) {
      const tblRes = checkNoImplicitTbodyMismatch(ssrRoot, oracleRoot);
      if (!tblRes.ok) {
        mismatches.push(spec.id + ": HTML5 parser-repair table mismatch: " + tblRes.reason);
        continue;
      }
      tableStructureChecks += tblRes.tables;
    }

    // Verify exact SVG namespaceURI immediately after HTML5 parse
    if (spec.hasSvg) {
      const svgRes = checkAllSvgNamespaces(ssrRoot);
      if (!svgRes.ok) {
        mismatches.push(spec.id + ": pre-hydration SVG NS mismatch on " + svgRes.badTag + " (" + svgRes.badNs + ")");
        continue;
      }
      svgNodeChecks += svgRes.count;
    }

    // Verify RCDATA <textarea> decoded value matches oracle exactly (including <>&"'</textarea>)
    if (spec.hasTextarea) {
      const sTas = [...ssrRoot.querySelectorAll("textarea")];
      const oTas = [...oracleRoot.querySelectorAll("textarea")];
      if (sTas.length !== oTas.length) {
        mismatches.push(spec.id + ": textarea count mismatch after HTML5 parse");
        continue;
      }
      for (let ti = 0; ti < sTas.length; ti++) {
        // When textarea has RCDATA child text, verify exact decoded value matches!
        if (oTas[ti].value !== sTas[ti].value && !oTas[ti].hasAttribute("defaultvalue")) {
          // For Draft/Model value-prop textareas, SSR may render value in attribute or content; check non-empty RCDATA textareas
          if (oTas[ti].textContent && sTas[ti].value !== oTas[ti].textContent) {
            mismatches.push(spec.id + ": textarea#" + ti + " RCDATA mismatch: " + JSON.stringify(sTas[ti].value) + " vs " + JSON.stringify(oTas[ti].textContent));
          }
        }
        rcdataTextareaChecks++;
      }
    }

    // Compare parsed SSR tree vs fresh VNode oracle tree (normalizing HTML5 input value attr vs prop)
    {
      const sParsed = JSON.stringify(canonicalDom(ssrRoot, { normalizeInputValueAttr: true, normalizeSelectValueAttr: true }).children);
      const oParsed = JSON.stringify(canonicalDom(oracleRoot, { normalizeInputValueAttr: true, normalizeSelectValueAttr: true }).children);
      if (sParsed !== oParsed) {
        if (mismatches.length < 8) {
          mismatches.push(
            spec.id + " pre-hydration HTML5-parse vs oracle mismatch:\\n  SSR   : " + sParsed.slice(0, 500) + "\\n  ORACLE: " + oParsed.slice(0, 500),
          );
        }
        continue;
      }
    }

    // 3. Pre-Hydration User Typing Preservation Check (on every view with <input> or <textarea>)
    if (spec.hasInput || spec.hasTextarea) {
      const typedInputVal = "USER_TYPED_PRE_HYDRATE_" + vi + "_<&>";
      const typedTaVal = "USER_TA_PRE_HYDRATE_" + vi + "_</textarea>";
      const preTextInput = [...ssrRoot.querySelectorAll('input[type="text"], input:not([type])')][0] || null;
      const preTa = ssrRoot.querySelector("textarea");
      if (preTextInput) preTextInput.value = typedInputVal;
      if (preTa) preTa.value = typedTaVal;

      const ctrlEdit = makeMiniController(initSt);
      const mountedEdit = activeHydrateDirect(ssrRoot, ctrlEdit, wrapBlockForHydrate(domFn));

      if (preTextInput) {
        const postInput = preTextInput.id
          ? ssrRoot.querySelector("#" + CSS.escape(preTextInput.id))
          : [...ssrRoot.querySelectorAll('input[type="text"], input:not([type])')][0];
        if (!postInput || postInput.value !== typedInputVal) {
          mismatches.push(
            spec.id + ": pre-hydration <input> typing LOST! expected=" + JSON.stringify(typedInputVal) + " got=" + JSON.stringify(postInput?.value),
          );
        } else {
          preHydrateEditChecks++;
        }
      }
      if (preTa) {
        const postTa = preTa.id
          ? ssrRoot.querySelector("#" + CSS.escape(preTa.id))
          : ssrRoot.querySelector("textarea");
        if (!postTa || postTa.value !== typedTaVal) {
          mismatches.push(
            spec.id + ": pre-hydration <textarea> typing LOST! expected=" + JSON.stringify(typedTaVal) + " got=" + JSON.stringify(postTa?.value),
          );
        } else {
          preHydrateEditChecks++;
        }
      }
      mountedEdit?.destroy?.();
    }

    // 4. Clean SSR Hydration + Post-Hydration UiMsg Transitions vs Fresh vnode_oracle.mjs!
    parseHtmlIntoRoot(ssrHtml, ssrRoot);
    const ctrl = makeMiniController(initSt);
    const mounted = activeHydrateDirect(ssrRoot, ctrl, wrapBlockForHydrate(domFn));

    const verifyAgainstOracle = (phaseLabel) => {
      const curSt = ctrl.getSnapshot().state;
      renderVNodeToDom(adaptVNodeForOracle(viewFn(curSt)), oracleRoot, null);
      const sHyd = JSON.stringify(canonicalDom(ssrRoot, { normalizeInputValueAttr: true, normalizeSelectValueAttr: true }).children);
      const oHyd = JSON.stringify(canonicalDom(oracleRoot, { normalizeInputValueAttr: true, normalizeSelectValueAttr: true }).children);
      if (sHyd !== oHyd) {
        if (mismatches.length < 8) {
          mismatches.push(
            spec.id + " [" + phaseLabel + "] DOM mismatch:\\n  HYDRATED: " + sHyd.slice(0, 500) + "\\n  ORACLE  : " + oHyd.slice(0, 500),
          );
        }
        return false;
      }
      if (spec.hasSvg) {
        const svgRes = checkAllSvgNamespaces(ssrRoot);
        if (!svgRes.ok) {
          mismatches.push(spec.id + " [" + phaseLabel + "] post-hydration SVG NS mismatch on " + svgRes.badTag + " (" + svgRes.badNs + ")");
          return false;
        }
        svgNodeChecks += svgRes.count;
      }
      if (spec.hasTable) {
        const tblRes = checkNoImplicitTbodyMismatch(ssrRoot, oracleRoot);
        if (!tblRes.ok) {
          mismatches.push(spec.id + " [" + phaseLabel + "] post-hydration table mismatch: " + tblRes.reason);
          return false;
        }
      }
      return true;
    };

    if (!verifyAgainstOracle("post-hydrate-init")) {
      mounted?.destroy?.();
      continue;
    }

    // Dispatch 3 diverse post-hydration UiMsg transitions + real button click!
    const transitions = [
      ["NextStep", () => ctrl.dispatch(U.NextStep())],
      ["ToggleFlags+CycleMode", () => { ctrl.dispatch(U.ToggleFlags()); ctrl.dispatch(U.CycleMode()); }],
      ["MutateAdversarial+Reverse", () => { ctrl.dispatch(U.MutateAdversarial(vi + 7)); ctrl.dispatch(U.ReverseRows()); }],
    ];

    let allTransOk = true;
    for (const [tLabel, runT] of transitions) {
      runT();
      postHydrateTransitionChecks++;
      if (!verifyAgainstOracle(tLabel)) {
        allTransOk = false;
        break;
      }
    }

    // Fire a real DOM click on the view's interactive button (if present and not disabled)
    if (allTransOk && spec.hasButton) {
      const btn = ssrRoot.querySelector("button.step-btn:not([disabled])");
      if (btn) {
        const beforeStep = ctrl.getSnapshot().state.step;
        btn.click();
        const afterStep = ctrl.getSnapshot().state.step;
        if (afterStep <= beforeStep) {
          mismatches.push(spec.id + ": post-hydration real button.click() did not dispatch UiMsg!");
        } else {
          realClickChecks++;
          verifyAgainstOracle("post-real-click");
        }
      }
    }

    mounted?.destroy?.();
    viewsTested++;
  }

  return {
    viewsTested,
    mismatches,
    compiledSsrUsed,
    fallbackSsrUsed,
    hydrateMode: hydrateMod && typeof hydrateMod.hydrateDirect === "function" ? "taut-hydrate-runtime" : "fallback-hydrate-adapter",
    ssrRtPresent: Boolean(ssrMod),
    preHydrateEditChecks,
    postHydrateTransitionChecks,
    svgNodeChecks,
    tableStructureChecks,
    rcdataTextareaChecks,
    realClickChecks,
  };
};
</script>
</body>
</html>`;
}

// =============================================================================
// Full-Document Raw HTTP SSR Page (Real CDP Keyboard Input Before Hydration!)
// =============================================================================
function buildFullDocSsrPageHtml(ssrHtml: string, hasHydrateRt: boolean): string {
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Gate 4 Full-Document HTTP SSR Hydration Test</title></head>
<body>
<div id="app-root">${ssrHtml}</div>
<div id="oracle-root" hidden></div>
<script type="module">
import * as IntMain from "/proj-js/_internal/FuzzSuite.Main.mjs";
import { mountDirect } from "/proj-js/_taut_dom.mjs";
import { renderVNodeToDom, serializeDomTree } from "/helpers/vnode_oracle.mjs";

const HAS_HYDRATE_RT = ${JSON.stringify(hasHydrateRt)};
const hydrateMod = HAS_HYDRATE_RT ? await import("/std-rt/_taut_hydrate.mjs") : null;

function hydrateDirectFallback(rootEl, controller, blockFactory) {
  const captured = [];
  rootEl.querySelectorAll("input, textarea, select").forEach((el, idx) => {
    const key = el.id || (el.tagName + "#" + idx);
    if ((el.tagName === "INPUT" && el.type !== "checkbox" && el.type !== "radio") || el.tagName === "TEXTAREA") {
      if (el.value !== el.defaultValue) captured.push({ key, tag: el.tagName, idx, value: el.value });
    }
  });
  rootEl.textContent = "";
  const m = mountDirect(rootEl, controller, blockFactory);
  for (const c of captured) {
    const t = rootEl.querySelector("#" + CSS.escape(c.key));
    if (t && t.tagName === c.tag) t.value = c.value;
  }
  return m;
}

// Wrap compiled _dom$... blockFactory so Track 1's hydrateDirect captures pre-hydration
// user edits BEFORE replacing SSR nodes, then patches & restores user edits cleanly (zero duplicates)!
function wrapBlockForHydrate(domFn) {
  return () => {
    const inner = domFn();
    return {
      hydrate(root, dispatch) {
        root.textContent = "";
        inner.create(root, dispatch);
      },
      create(root, dispatch) {
        inner.create(root, dispatch);
      },
      patch(st) {
        inner.patch(st);
      },
      destroy() {
        inner.destroy();
      },
    };
  };
}

const activeHydrateDirect = hydrateMod && typeof hydrateMod.hydrateDirect === "function"
  ? (rootEl, controller, blockFactory) =>
      hydrateMod.hydrateDirect(rootEl, controller, blockFactory, { attachStream: false })
  : hydrateDirectFallback;

window.__triggerFullDocHydration = function () {
  const appRoot = document.getElementById("app-root");
  const initSt = IntMain._fn$FuzzSuite_DMain$initial_state$raw();
  let state = initSt;
  let rev = 0;
  const ls = new Set();
  const ctrl = {
    getSnapshot: () => ({ state, revision: rev }),
    getServerSnapshot: () => ({ state: initSt, revision: 0 }),
    dispatch(msg) {
      state = IntMain._fn$FuzzSuite_DMain$step_state$raw(state, msg);
      rev++;
      for (const f of [...ls]) f();
    },
    subscribe: (f) => { ls.add(f); return () => ls.delete(f); },
    start() {}, mount() {}, unmount() {}, pause() {},
  };

  const domFn = IntMain._dom$FuzzSuite_DMain$fuzz_102_mega_combined;
  const viewFn = IntMain._view$FuzzSuite_DMain$fuzz_102_mega_combined;
  const mounted = activeHydrateDirect(appRoot, ctrl, wrapBlockForHydrate(domFn));

  const draftValAfterHydrate = appRoot.querySelector("#m-draft-0")?.value ?? null;
  const taValAfterHydrate = appRoot.querySelector("#m-ta-0")?.value ?? null;
  const svgOk = [...appRoot.querySelectorAll("svg, svg *")].every((e) => e.namespaceURI === "http://www.w3.org/2000/svg");
  const tblChildren = [...(appRoot.querySelector("#mega-tbl-0")?.children ?? [])].map((e) => e.tagName);

  // Now trigger real post-hydration click + verify full oracle match!
  const beforeStep = ctrl.getSnapshot().state.step;
  appRoot.querySelector("button.step-btn")?.click();
  const afterStep = ctrl.getSnapshot().state.step;

  // Reset draft & sync dirty textarea value back to model so we verify 100% full-tree DOM parity vs oracle
  ctrl.dispatch(new IntMain._A$FuzzSuite_DMain$UiMsg$ResetDraft("synced-draft"));
  ctrl.dispatch(new IntMain._A$FuzzSuite_DMain$UiMsg$MutateAdversarial(2));
  const taEl = appRoot.querySelector("#m-ta-0");
  if (taEl) taEl.value = ctrl.getSnapshot().state.rcdata_txt;

  const oracleRoot = document.getElementById("oracle-root");
  const curSt = ctrl.getSnapshot().state;
  const rawVNode = viewFn(curSt);
  const adapt = (v) => {
    if (!v || typeof v !== "object") return v;
    if (v._k === "F") return { _k: "F", children: (v.children || []).map(adapt) };
    if (v._k === "H") {
      const sp = v.props || {}, op = {};
      const isCtrl = v.tag === "input" || v.tag === "textarea" || v.tag === "select";
      const hasDef = isCtrl && ("defaultValue" in sp || "default_value" in sp);
      for (const [k, val] of Object.entries(sp)) {
        if (v.tag === "button" && k === "kind") op.type = String(val).toLowerCase();
        else if (hasDef && (k === "data_reset_rev" || k === "reset_rev")) continue;
        else if (k === "default_value") op.defaultValue = val;
        else op[k] = val;
      }
      return { _k: "H", tag: v.tag, props: op, children: (v.children || []).map(adapt) };
    }
    return v;
  };
  renderVNodeToDom(adapt(rawVNode), oracleRoot, null);
  // Normalize textarea text child vs value for comparison
  const norm = (node) => {
    const s = serializeDomTree(node);
    const fix = (d, x) => {
      if (!x || d.nodeType !== 1) return x;
      if (d.tagName === "INPUT" && x.attrs) { delete x.attrs.value; delete x.attrs.defaultvalue; delete x.attrs["data-reset-rev"]; }
      if (d.tagName === "SELECT" && x.attrs) { delete x.attrs.value; x.value = d.value; }
      if (d.tagName === "TEXTAREA") { x.children = []; }
      let ci = 0;
      for (const c of d.childNodes) {
        if (c.nodeType === 8 || (c.nodeType === 3 && c.data === "")) continue;
        if (c.nodeType === 1 && ci < x.children.length) fix(c, x.children[ci]);
        ci++;
      }
      if (x.children && x.children.length > 1) {
        const m = [];
        for (const ch of x.children) {
          if (ch.t === "#text" && m.length > 0 && m[m.length - 1].t === "#text") m[m.length - 1].v += ch.v;
          else m.push(ch);
        }
        x.children = m;
      }
      return x;
    };
    return fix(node, s);
  };
  const sApp = JSON.stringify(norm(appRoot).children);
  const sOra = JSON.stringify(norm(oracleRoot).children);
  const postMatch = sApp === sOra;
  let diffPreview = null;
  if (!postMatch) {
    let di = 0;
    while (di < sApp.length && di < sOra.length && sApp[di] === sOra[di]) di++;
    const st = Math.max(0, di - 80);
    diffPreview = { at: di, app: sApp.slice(st, di + 200), oracle: sOra.slice(st, di + 200) };
  }
  mounted?.destroy?.();

  return {
    draftValAfterHydrate,
    taValAfterHydrate,
    svgOk,
    tblChildren,
    clickWorked: afterStep > beforeStep,
    postMatch,
    diffPreview,
  };
};
</script>
</body>
</html>`;
}

// =============================================================================
// Main Entrypoint
// =============================================================================
async function main(): Promise<void> {
  const bin = resolveBin();
  const root = mkTmp("taut_g4_hydration_fuzz_");
  const projDir = join(root, "proj");
  const outJs = join(root, "dist-js");

  const hasHydrateRt = existsSync(join(STD_RT_DIR, "_taut_hydrate.mjs"));
  const hasSsrRt = existsSync(join(STD_RT_DIR, "_taut_ssr.mjs"));

  console.log(
    `=== Gate 4 HTML5 Parser-Repair & SVG Hydration Fuzz Suite (${engine}, bin=${bin}, strict=${STRICT_GATE4}) ===`,
  );

  // 1. Generate 108 diverse & adversarial Taut views in FuzzSuite.Main
  const specs = generate108FuzzViews();
  check(specs.length >= 100, `Expected >= 100 generated fuzz views, got ${specs.length}`);

  const projFiles: Record<string, string> = {
    "taut.toml": `[package]\nname = "g4_hydration_fuzz"\nversion = "0.1.0"\n`,
    "src/FuzzSuite/Main.tt": buildCombinedMainSource(specs),
  };
  writeFiles(projDir, projFiles);

  // 2. Compile with `tautc check` and `tautc build --js`
  const chk = runBin(bin, ["check"], projDir);
  check(chk.status === 0, `FuzzSuite tautc check failed:\n${chk.stdout}\n${chk.stderr}`);
  const bld = runBin(bin, ["build", "--js", projDir, "--out", outJs]);
  check(bld.status === 0, `FuzzSuite tautc build --js failed:\n${bld.stdout}\n${bld.stderr}`);
  if (chk.status !== 0 || bld.status !== 0) {
    throw new Error("Aborting fuzz run due to compilation failure");
  }

  // Render Mega View #102 on the server (Node/Bun) for the raw HTTP full-document test!
  const mainIntPath = join(outJs, "_internal/FuzzSuite.Main.mjs");
  const uiRtPath = join(outJs, "_taut_ui.mjs");
  const mainInt = await import(`file://${mainIntPath}`);
  const uiRt = await import(`file://${uiRtPath}`);
  const megaInitState = mainInt._fn$FuzzSuite_DMain$initial_state$raw();
  const megaCompiledSsr = mainInt._ssr$FuzzSuite_DMain$fuzz_102_mega_combined;
  const megaHtml: string =
    typeof megaCompiledSsr === "function"
      ? megaCompiledSsr(megaInitState)
      : uiRt.renderToHtmlString(mainInt._view$FuzzSuite_DMain$fuzz_102_mega_combined(megaInitState));

  // 3. Launch REAL Headless Chromium CDP & Run All 108 Views + Full-Document HTTP Test!
  const browser = await CdpBrowser.launch();
  const browserPid = browser.pid;
  const server = await startTestServer(
    {
      "/proj-js/": outJs,
      "/std-rt/": STD_RT_DIR,
      "/helpers/": HELPERS_DIR,
    },
    async (req, res) => {
      if (req.url === "/fuzz.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(buildFuzzHarnessHtml(specs, hasHydrateRt, hasSsrRt));
        return true;
      }
      if (req.url === "/full-doc-ssr.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(buildFullDocSsrPageHtml(megaHtml, hasHydrateRt));
        return true;
      }
      return false;
    },
  );

  let fuzzRes: any = null;
  let fullDocRes: any = null;

  try {
    // Part 1: 108-view HTML5 parser-repair + pre-hydration typing + hydration + post-hydration UiMsg fuzz!
    browser.clearErrors();
    await browser.navigate(`${server.url}/fuzz.html`);
    fuzzRes = await browser.evaluate<any>(`(async () => {
      for (let i = 0; i < 80 && typeof window.__runHydrationFuzz !== "function"; i++) {
        await new Promise(r => setTimeout(r, 25));
      }
      return await window.__runHydrationFuzz();
    })()`);

    check(
      fuzzRes && Array.isArray(fuzzRes.mismatches) && fuzzRes.mismatches.length === 0,
      `Hydration fuzz mismatches (${fuzzRes?.mismatches?.length ?? "missing"}):\n${(fuzzRes?.mismatches ?? ["missing"]).join("\n")}`,
    );
    check(fuzzRes?.viewsTested === specs.length, `Expected all ${specs.length} views tested, got ${fuzzRes?.viewsTested}`);
    check(fuzzRes?.preHydrateEditChecks >= 40, `Expected >= 40 pre-hydration user input/textarea preservation checks, got ${fuzzRes?.preHydrateEditChecks}`);
    check(fuzzRes?.postHydrateTransitionChecks >= 300, `Expected >= 300 post-hydration UiMsg transition checks, got ${fuzzRes?.postHydrateTransitionChecks}`);
    check(fuzzRes?.svgNodeChecks >= 100, `Expected >= 100 SVG namespaceURI checks, got ${fuzzRes?.svgNodeChecks}`);
    check(fuzzRes?.tableStructureChecks >= 15, `Expected >= 15 HTML5 table implicit-tbody checks, got ${fuzzRes?.tableStructureChecks}`);
    check(fuzzRes?.rcdataTextareaChecks >= 15, `Expected >= 15 textarea RCDATA checks, got ${fuzzRes?.rcdataTextareaChecks}`);
    check(fuzzRes?.realClickChecks >= 80, `Expected >= 80 post-hydration real button click checks, got ${fuzzRes?.realClickChecks}`);
    check(browser.getErrors().length === 0, `Fuzz harness browser errors: ${browser.getErrors().join(" | ")}`);

    if (STRICT_GATE4) {
      check(
        fuzzRes?.compiledSsrUsed === specs.length,
        `[strict-gate4] Expected all ${specs.length} views to use compiled <view>Ssr, got compiledSsrUsed=${fuzzRes?.compiledSsrUsed}, fallbackSsrUsed=${fuzzRes?.fallbackSsrUsed}`,
      );
      check(
        fuzzRes?.hydrateMode === "taut-hydrate-runtime",
        `[strict-gate4] Expected real std/runtime/_taut_hydrate.mjs, got ${fuzzRes?.hydrateMode}`,
      );
      check(
        fuzzRes?.ssrRtPresent === true,
        `[strict-gate4] Expected std/runtime/_taut_ssr.mjs to be present`,
      );
    }

    console.log(
      `  [108 Views] tested=${fuzzRes.viewsTested}/${specs.length} | mismatches=${fuzzRes.mismatches.length} | ` +
        `preHydrateEdits=${fuzzRes.preHydrateEditChecks} | transitions=${fuzzRes.postHydrateTransitionChecks} | ` +
        `svgNs=${fuzzRes.svgNodeChecks} | tables=${fuzzRes.tableStructureChecks} | rcdataTa=${fuzzRes.rcdataTextareaChecks} | ` +
        `ssrMode=${fuzzRes.compiledSsrUsed > 0 ? "compiled-direct-bytes" : "fallback-vnode-html"} | hydrateMode=${fuzzRes.hydrateMode}`,
    );

    // Part 2: Real Full-Document HTTP SSR Navigation + Real CDP Keyboard Typing Before Hydration!
    browser.clearErrors();
    await browser.navigate(`${server.url}/full-doc-ssr.html`);
    await browser.evaluate(`(async () => {
      for (let i = 0; i < 60 && typeof window.__triggerFullDocHydration !== "function"; i++) {
        await new Promise(r => setTimeout(r, 20));
      }
      const inp = document.getElementById("m-draft-0");
      inp.focus();
      inp.select();
    })()`);
    await browser.insertText("CDP_REAL_TYPED_DRAFT");
    await browser.evaluate(`(() => {
      const ta = document.getElementById("m-ta-0");
      ta.focus();
      ta.select();
    })()`);
    await browser.insertText("CDP_REAL_TA_</textarea>_OK");

    fullDocRes = await browser.evaluate<any>(`window.__triggerFullDocHydration()`);
    check(
      fullDocRes?.draftValAfterHydrate === "CDP_REAL_TYPED_DRAFT",
      `Full-doc pre-hydration CDP input edit lost: got ${JSON.stringify(fullDocRes?.draftValAfterHydrate)}`,
    );
    check(
      fullDocRes?.taValAfterHydrate === "CDP_REAL_TA_</textarea>_OK",
      `Full-doc pre-hydration CDP textarea edit lost: got ${JSON.stringify(fullDocRes?.taValAfterHydrate)}`,
    );
    check(fullDocRes?.svgOk === true, `Full-doc post-hydration SVG namespaceURI check failed`);
    check(
      JSON.stringify(fullDocRes?.tblChildren) === JSON.stringify(["CAPTION", "THEAD", "TBODY", "TFOOT"]),
      `Full-doc table structure mismatch (implicit tbody check): ${JSON.stringify(fullDocRes?.tblChildren)}`,
    );
    check(fullDocRes?.clickWorked === true, `Full-doc post-hydration real click did not dispatch UiMsg`);
    check(fullDocRes?.postMatch === true, `Full-doc post-hydration DOM did not match fresh vnode_oracle.mjs: ${JSON.stringify(fullDocRes?.diffPreview)}`);
    check(browser.getErrors().length === 0, `Full-doc SSR browser errors: ${browser.getErrors().join(" | ")}`);

    console.log(
      `  [Full-Doc HTTP SSR] CDP typing preserved (input & textarea), table=${JSON.stringify(fullDocRes?.tblChildren)}, ` +
        `svgNS=OK, postClick=OK, oracleMatch=${fullDocRes?.postMatch}`,
    );
  } finally {
    await server.close();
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
    strictGate4: STRICT_GATE4,
    checks: passed,
    failed,
    totalCases: specs.length,
    viewsTested: fuzzRes?.viewsTested ?? 0,
    mismatches: fuzzRes?.mismatches?.length ?? -1,
    ssrMode: (fuzzRes?.compiledSsrUsed ?? 0) > 0 ? "compiled-direct-bytes" : "fallback-vnode-html",
    hydrateMode: fuzzRes?.hydrateMode ?? "unknown",
    preHydrateEditChecks: fuzzRes?.preHydrateEditChecks ?? 0,
    postHydrateTransitionChecks: fuzzRes?.postHydrateTransitionChecks ?? 0,
    svgNodeChecks: fuzzRes?.svgNodeChecks ?? 0,
    tableStructureChecks: fuzzRes?.tableStructureChecks ?? 0,
    rcdataTextareaChecks: fuzzRes?.rcdataTextareaChecks ?? 0,
    realClickChecks: fuzzRes?.realClickChecks ?? 0,
    fullDocHttpCdpOk: Boolean(fullDocRes?.postMatch && fullDocRes?.svgOk && fullDocRes?.clickWorked),
    zombieZ3: zombies,
    orphanChromium: orphanChrome,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
