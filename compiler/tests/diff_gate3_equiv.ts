/**
 * Taut Gate 3 Track 3 — Exhaustive Differential Renderer Equivalence Fuzzer
 * (`diff_gate3_equiv.ts`)
 *
 * Compiles rich Taut UI apps with BOTH:
 *   - `tautc build --spa --opt` (production Compiled Direct Block-DOM + `_taut_dom.mjs`, 0 B React)
 *   - `tautc build --js`        (compiled pure VNode `view(state)` oracle)
 *
 * Executes deterministic seeded 250+ step randomized action traces (>= 1,100 DOM states total!)
 * inside REAL Headless Chromium CDP (`compiler/tests/helpers/browser_cdp.ts`), asserting
 * ZERO mismatches at EVERY single step between:
 *   1. Fresh pure VNode -> DOM oracle evaluation (`helpers/vnode_oracle.mjs` rendering compiled `view(state)` from scratch)
 *   2. Incrementally patched Compiled Direct Block-DOM (`_taut_dom.mjs` + `emit_dom.blood`)
 *   3. Canonical serialized DOM tree (tag names, SVG namespace URIs, attributes, CSS style vars,
 *      text content, checked/disabled/readOnly/value properties), active focus element identity
 *      & caret preservation across keyed moves, live DOM node reuse for surviving keys, and
 *      identical split-channel `UiMsg` values dispatched by real DOM events!
 *
 * Dual-engine verified on BOTH Bun (1.4.5) and Node (v26.15.1):
 *   bun run compiler/tests/diff_gate3_equiv.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gate3_equiv.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
const HELPERS_DIR = resolve(__dirname, "helpers");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const engine = isBun ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}` : `Node ${process.version}`;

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
    "/tmp/tautc-g2-gate-ver",
  ]) {
    if (existsSync(cand)) return cand;
  }
  const out = join(mkTmp("tautc_g3_equiv_bin_"), "tautc");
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
// App A: Rich Full-Feature Taut UI App (nested match/if, keyed ops, selected_id,
//        Draft+Model inputs, Decimal53 input, SVG elNS, bool/class/style_vars,
//        split-channel UiMsg vs ServerMsg)
// =============================================================================
const APP_A_SOURCE = `module EquivSuite.Main
level L1
realm client

import Core.Array
import Core.ArrayBuilder
import Core.Decimal

pub struct Row {
  id: Int,
  label: Text,
  pinned: Bool,
  score: Int,
}

pub type Mode =
  | Idle
  | Active(Text)
  | Alert { code: Int, urgent: Bool }

pub type SubTab =
  | List
  | Stats
  | Empty

pub struct State {
  step: Int,
  mode: Mode,
  show_details: Bool,
  sub_tab: SubTab,
  rows: Array(Row),
  selected_id: Int,
  next_id: Int,
  draft_note: Text,
  draft_rev: Int,
  model_query: Text,
  flag: Bool,
  locked: Bool,
  details_open: Bool,
  accent: Bool,
  price: Decimal53(2),
  last_key: Text,
  submits: Int,
}

pub type UiMsg =
  | InsertAt(Int, Text)
  | DeleteById(Int)
  | SwapIdx(Int, Int)
  | ReverseRows
  | ShuffleRows(Int)
  | ClearRows
  | AppendBatch(Int)
  | UpdateRow(Int, Text)
  | SelectRow(Int)
  | SetModeIdle
  | SetModeActive(Text)
  | SetModeAlert(Int, Bool)
  | ToggleDetails
  | SetSubTab(SubTab)
  | ResetDraft(Text)
  | SetQuery(Text)
  | SetFlag(Bool)
  | ToggleLocked
  | ToggleDetailsOpen
  | ToggleAccent
  | BumpPrice
  | KeyPressed(Text)
  | FormSubmitted

pub type ServerMsg =
  | ServerAck(Int)

fn init_state() -> (State, Array(Never)) = (
  State {
    step: 0,
    mode: Mode.Active("Live"),
    show_details: true,
    sub_tab: SubTab.List,
    rows: [
      Row { id: 1, label: "Alpha", pinned: false, score: 10 },
      Row { id: 2, label: "Beta", pinned: true, score: 20 },
      Row { id: 3, label: "Gamma", pinned: false, score: 30 },
      Row { id: 4, label: "Delta", pinned: false, score: 40 },
    ],
    selected_id: 2,
    next_id: 5,
    draft_note: "draft-0",
    draft_rev: 0,
    model_query: "q0",
    flag: true,
    locked: false,
    details_open: true,
    accent: false,
    price: 12.50d,
    last_key: "none",
    submits: 0,
  },
  [],
)

fn copy_insert_loop(b: ArrayBuilder(Row), rows: Array(Row), i: Int, n: Int, at: Int, item: Row) -> () = {
  if i == at {
    ArrayBuilder.push(b, item)
  } else {
    ()
  }
  if i >= n {
    ()
  } else {
    ArrayBuilder.push(b, rows[i])
    copy_insert_loop(b: b, rows: rows, i: i + 1, n: n, at: at, item: item)
  }
}

fn insert_row(rows: Array(Row), pos: Int, item: Row) -> Array(Row) = {
  let n = Array.len(rows)
  let clamped = if pos < 0 { 0 } else if pos > n { n } else { pos }
  Array.build(fn(b: ArrayBuilder(Row)) => {
    copy_insert_loop(b: b, rows: rows, i: 0, n: n, at: clamped, item: item)
  })
}

fn filter_out_id_loop(b: ArrayBuilder(Row), rows: Array(Row), i: Int, n: Int, target: Int) -> () = {
  if i >= n {
    ()
  } else {
    let r = rows[i]
    if r.id != target {
      ArrayBuilder.push(b, r)
    } else {
      ()
    }
    filter_out_id_loop(b: b, rows: rows, i: i + 1, n: n, target: target)
  }
}

fn delete_row(rows: Array(Row), target: Int) -> Array(Row) = {
  let n = Array.len(rows)
  Array.build(fn(b: ArrayBuilder(Row)) => {
    filter_out_id_loop(b: b, rows: rows, i: 0, n: n, target: target)
  })
}

fn swap_loop(b: ArrayBuilder(Row), rows: Array(Row), i: Int, n: Int, a: Int, c: Int) -> () = {
  if i >= n {
    ()
  } else {
    let pick = if i == a { rows[c] } else if i == c { rows[a] } else { rows[i] }
    ArrayBuilder.push(b, pick)
    swap_loop(b: b, rows: rows, i: i + 1, n: n, a: a, c: c)
  }
}

fn swap_rows(rows: Array(Row), a: Int, c: Int) -> Array(Row) = {
  let n = Array.len(rows)
  if n < 2 || a < 0 || c < 0 || a >= n || c >= n || a == c {
    rows
  } else {
    Array.build(fn(b: ArrayBuilder(Row)) => {
      swap_loop(b: b, rows: rows, i: 0, n: n, a: a, c: c)
    })
  }
}

fn reverse_loop(b: ArrayBuilder(Row), rows: Array(Row), i: Int) -> () = {
  if i < 0 {
    ()
  } else {
    ArrayBuilder.push(b, rows[i])
    reverse_loop(b: b, rows: rows, i: i - 1)
  }
}

fn reverse_rows(rows: Array(Row)) -> Array(Row) = {
  let n = Array.len(rows)
  Array.build(fn(b: ArrayBuilder(Row)) => {
    reverse_loop(b: b, rows: rows, i: n - 1)
  })
}

-- Deterministic stride-permutation shuffle (guaranteed bijection when stride is coprime or fallback rotate)
fn gcd_pos(a: Int, b: Int) -> Int = if b == 0 { a } else { gcd_pos(a: b, b: a % b) }

fn pick_coprime_stride(n: Int, cand: Int) -> Int = {
  if n <= 2 {
    1
  } else {
    let s = (cand % (n - 1)) + 1
    if gcd_pos(a: n, b: s) == 1 {
      s
    } else {
      pick_coprime_stride(n: n, cand: cand + 1)
    }
  }
}

fn shuffle_loop(b: ArrayBuilder(Row), rows: Array(Row), i: Int, n: Int, stride: Int, offset: Int) -> () = {
  if i >= n {
    ()
  } else {
    let src = (offset + i * stride) % n
    ArrayBuilder.push(b, rows[src])
    shuffle_loop(b: b, rows: rows, i: i + 1, n: n, stride: stride, offset: offset)
  }
}

fn shuffle_rows(rows: Array(Row), seed: Int) -> Array(Row) = {
  let n = Array.len(rows)
  if n <= 1 {
    rows
  } else {
    let pos_seed = if seed < 0 { 0 - seed } else { seed }
    let stride = pick_coprime_stride(n: n, cand: pos_seed + 1)
    let offset = pos_seed % n
    Array.build(fn(b: ArrayBuilder(Row)) => {
      shuffle_loop(b: b, rows: rows, i: 0, n: n, stride: stride, offset: offset)
    })
  }
}

fn append_batch_loop(b: ArrayBuilder(Row), rows: Array(Row), i: Int, n: Int, k: Int, count: Int, next_id: Int) -> () = {
  if i < n {
    ArrayBuilder.push(b, rows[i])
    append_batch_loop(b: b, rows: rows, i: i + 1, n: n, k: k, count: count, next_id: next_id)
  } else if k < count {
    let id = next_id + k
    ArrayBuilder.push(b, Row { id: id, label: "App-" ++ Debug.show(id), pinned: (id % 3) == 0, score: id * 5 })
    append_batch_loop(b: b, rows: rows, i: i, n: n, k: k + 1, count: count, next_id: next_id)
  } else {
    ()
  }
}

fn append_batch(rows: Array(Row), count: Int, next_id: Int) -> Array(Row) = {
  let n = Array.len(rows)
  Array.build(fn(b: ArrayBuilder(Row)) => {
    append_batch_loop(b: b, rows: rows, i: 0, n: n, k: 0, count: count, next_id: next_id)
  })
}

fn update_row_loop(b: ArrayBuilder(Row), rows: Array(Row), i: Int, n: Int, target: Int, suffix: Text) -> () = {
  if i >= n {
    ()
  } else {
    let r = rows[i]
    if r.id == target {
      ArrayBuilder.push(b, Row { id: r.id, label: suffix, pinned: !r.pinned, score: r.score + 7 })
    } else {
      ArrayBuilder.push(b, r)
    }
    update_row_loop(b: b, rows: rows, i: i + 1, n: n, target: target, suffix: suffix)
  }
}

fn update_row(rows: Array(Row), target: Int, suffix: Text) -> Array(Row) = {
  let n = Array.len(rows)
  Array.build(fn(b: ArrayBuilder(Row)) => {
    update_row_loop(b: b, rows: rows, i: 0, n: n, target: target, suffix: suffix)
  })
}

fn on_ui(s: State, msg: UiMsg) -> (State, Array(Never)) = match msg {
  UiMsg.InsertAt(pos, lbl) => {
    let item = Row { id: s.next_id, label: lbl, pinned: (s.next_id % 2) == 0, score: s.next_id * 3 }
    (State { ..s, step: s.step + 1, rows: insert_row(rows: s.rows, pos: pos, item: item), next_id: s.next_id + 1 }, [])
  },
  UiMsg.DeleteById(id) => (
    State {
      ..s,
      step: s.step + 1,
      rows: delete_row(rows: s.rows, target: id),
      selected_id: if s.selected_id == id { 0 } else { s.selected_id },
    },
    [],
  ),
  UiMsg.SwapIdx(a, c) => (
    State { ..s, step: s.step + 1, rows: swap_rows(rows: s.rows, a: a, c: c) },
    [],
  ),
  UiMsg.ReverseRows => (
    State { ..s, step: s.step + 1, rows: reverse_rows(rows: s.rows) },
    [],
  ),
  UiMsg.ShuffleRows(seed) => (
    State { ..s, step: s.step + 1, rows: shuffle_rows(rows: s.rows, seed: seed) },
    [],
  ),
  UiMsg.ClearRows => (
    State { ..s, step: s.step + 1, rows: [], selected_id: 0 },
    [],
  ),
  UiMsg.AppendBatch(cnt) => (
    State {
      ..s,
      step: s.step + 1,
      rows: append_batch(rows: s.rows, count: cnt, next_id: s.next_id),
      next_id: s.next_id + cnt,
    },
    [],
  ),
  UiMsg.UpdateRow(id, lbl) => (
    State { ..s, step: s.step + 1, rows: update_row(rows: s.rows, target: id, suffix: lbl) },
    [],
  ),
  UiMsg.SelectRow(id) => (
    State { ..s, step: s.step + 1, selected_id: id },
    [],
  ),
  UiMsg.SetModeIdle => (
    State { ..s, step: s.step + 1, mode: Mode.Idle },
    [],
  ),
  UiMsg.SetModeActive(tag) => (
    State { ..s, step: s.step + 1, mode: Mode.Active(tag) },
    [],
  ),
  UiMsg.SetModeAlert(code, urgent) => (
    State { ..s, step: s.step + 1, mode: Mode.Alert { code: code, urgent: urgent } },
    [],
  ),
  UiMsg.ToggleDetails => (
    State { ..s, step: s.step + 1, show_details: !s.show_details },
    [],
  ),
  UiMsg.SetSubTab(t) => (
    State { ..s, step: s.step + 1, sub_tab: t },
    [],
  ),
  UiMsg.ResetDraft(txt) => (
    State { ..s, step: s.step + 1, draft_note: txt, draft_rev: s.draft_rev + 1 },
    [],
  ),
  UiMsg.SetQuery(q) => (
    State { ..s, step: s.step + 1, model_query: q },
    [],
  ),
  UiMsg.SetFlag(v) => (
    State { ..s, step: s.step + 1, flag: v },
    [],
  ),
  UiMsg.ToggleLocked => (
    State { ..s, step: s.step + 1, locked: !s.locked },
    [],
  ),
  UiMsg.ToggleDetailsOpen => (
    State { ..s, step: s.step + 1, details_open: !s.details_open },
    [],
  ),
  UiMsg.ToggleAccent => (
    State { ..s, step: s.step + 1, accent: !s.accent },
    [],
  ),
  UiMsg.BumpPrice => (
    State { ..s, step: s.step + 1, price: s.price + 0.25d },
    [],
  ),
  UiMsg.KeyPressed(k) => (
    State { ..s, step: s.step + 1, last_key: k },
    [],
  ),
  UiMsg.FormSubmitted => (
    State { ..s, step: s.step + 1, submits: s.submits + 1 },
    [],
  ),
}

fn on_server(s: State, msg: ServerMsg) -> (State, Array(Never)) = match msg {
  ServerMsg.ServerAck(n) => (State { ..s, step: s.step + n }, []),
}

fn on_def(_e: Text) -> ServerMsg = ServerMsg.ServerAck(0)

fn int_txt(n: Int) -> Text = Debug.show(n)
fn step_txt(n: Int) -> Text = "Step " ++ Debug.show(n)
fn len_txt(rows: Array(Row)) -> Text = Debug.show(Array.len(rows))
fn tab_list_txt(rows: Array(Row)) -> Text = "Tab:List:" ++ Debug.show(Array.len(rows))
fn tab_stats_txt(sel: Int) -> Text = "Tab:Stats:" ++ Debug.show(sel)
fn alert_txt(code: Int) -> Text = "Alert #" ++ Debug.show(code)
fn row_lbl_txt(row: Row) -> Text = row.label ++ " [" ++ Debug.show(row.score) ++ "]"
fn sel_btn_txt(id: Int) -> Text = "Sel#" ++ Debug.show(id)
fn svg_n_txt(rows: Array(Row)) -> Text = "n=" ++ Debug.show(Array.len(rows))
fn svg_rect_w(step: Int) -> Int = 20 + (step % 60)
fn svg_circle_cx(step: Int) -> Int = 20 + (step % 80)
fn svg_circle_r(rows: Array(Row)) -> Int = 6 + (Array.len(rows) % 10)
fn price_txt(p: Decimal53(2)) -> Text = Decimal.to_text(p)

pub view app_view(s: State) -> View(UiMsg) content { Flow, Sectioning, Heading, Phrasing, Interactive, Form, Label, Embedded } = {
  main(
    id: "equiv-main",
    class: if s.accent { "shell accent-on" } else { "shell" },
    style_vars: {
      opacity: if s.locked { "0.7" } else { "1" },
      color: if s.accent { "rgb(10, 20, 30)" } else { "rgb(40, 50, 60)" },
    },
  ) {
    header(class: "hdr") {
      h1(id: "step-title") { text(step_txt(n: s.step)) }
      span(id: "row-count", data_count: len_txt(rows: s.rows), hidden: s.locked) {
        text(len_txt(rows: s.rows))
      }
      span(id: "selected-readout") { text(int_txt(n: s.selected_id)) }
      span(id: "last-key") { text(s.last_key) }
      span(id: "submit-count") { text(int_txt(n: s.submits)) }
      button(kind: Button, id: "btn-accent", disabled: s.locked, on_click: UiMsg.ToggleAccent) {
        "Accent"
      }
      button(kind: Button, id: "btn-reverse", on_click: UiMsg.ReverseRows) {
        "Reverse"
      }
    }

    -- Nested match + if + nested match
    section(id: "mode-panel") {
      match s.mode {
        Mode.Idle => {
          p(class: "mode-idle") { "System Idle" }
        },
        Mode.Active(tag) => {
          div(class: "mode-active") {
            p(class: "mode-tag") { text("Active: " ++ tag) }
            if s.show_details {
              div(class: "details-box") {
                match s.sub_tab {
                  SubTab.List => {
                    span(class: "tab-ind") { text(tab_list_txt(rows: s.rows)) }
                  },
                  SubTab.Stats => {
                    span(class: "tab-ind") { text(tab_stats_txt(sel: s.selected_id)) }
                  },
                  SubTab.Empty => {
                    span(class: "tab-ind") { "Tab:Empty" }
                  },
                }
              }
            } else {
              span(class: "details-hidden") { "Collapsed" }
            }
          }
        },
        Mode.Alert { code, urgent } => {
          div(class: if urgent { "mode-alert urgent" } else { "mode-alert" }) {
            p(class: "alert-code") { text(alert_txt(code: code)) }
            if urgent {
              strong(class: "urgent-badge") { "URGENT" }
            } else {
              span(class: "normal-badge") { "Normal" }
            }
          }
        },
      }
    }

    -- Keyed list with selected_id highlighting, pinned class, focusable row button & delete button
    section(id: "list-panel") {
      ul(id: "keyed-list") {
        for row in s.rows key row.id {
          li(
            class: if row.id == s.selected_id { "row selected" } else { "row" },
            data_row_id: int_txt(n: row.id),
            aria_selected: if row.id == s.selected_id { "true" } else { "false" },
          ) {
            span(class: if row.pinned { "lbl pinned" } else { "lbl" }) {
              text(row_lbl_txt(row: row))
            }
            button(
              kind: Button,
              class: "btn-sel",
              data_sel_id: int_txt(n: row.id),
              on_click: UiMsg.SelectRow(row.id),
            ) {
              text(sel_btn_txt(id: row.id))
            }
            button(
              kind: Button,
              class: "btn-del",
              disabled: s.locked,
              on_click: UiMsg.DeleteById(row.id),
            ) {
              "X"
            }
          }
        }
      }
    }

    -- Draft + Model + Decimal53 + Checkbox + Keydown + Form Submit
    section(id: "form-panel") {
      form(id: "equiv-form", on_submit: UiMsg.FormSubmitted) {
        label(html_for: "draft-input") { "Draft" }
        input(
          id: "draft-input",
          kind: "text",
          default_value: s.draft_note,
          data_reset_rev: s.draft_rev,
          read_only: s.locked,
        )
        label(html_for: "model-input") { "Model" }
        input(
          id: "model-input",
          kind: "text",
          value: s.model_query,
          on_input: UiMsg.SetQuery,
          on_key_down: UiMsg.KeyPressed,
        )
        label(html_for: "price-input") { "Price" }
        input(
          id: "price-input",
          kind: "text",
          input_mode: "decimal",
          value: price_txt(p: s.price),
        )
        label(html_for: "flag-check") { "Flag" }
        input(
          id: "flag-check",
          kind: "checkbox",
          checked: s.flag,
          disabled: s.locked,
          on_checked_change: UiMsg.SetFlag,
        )
        button(kind: Submit, id: "btn-submit", disabled: s.locked) { "Submit" }
      }
      details(id: "equiv-details", open: s.details_open) {
        summary() { "More info" }
        p() { text("Query=" ++ s.model_query) }
      }
    }

    -- SVG elNS subtree with dynamic attributes + text
    section(id: "svg-panel") {
      svg(
        id: "equiv-svg",
        view_box: "0 0 120 80",
        width: 120,
        height: 80,
        class: if s.accent { "svg-hi" } else { "svg-lo" },
      ) {
        g(class: "chart-layer") {
          rect(x: 4, y: 8, width: svg_rect_w(step: s.step), height: 18, fill: if s.accent { "#2563eb" } else { "#64748b" })
          circle(cx: svg_circle_cx(step: s.step), cy: 52, r: svg_circle_r(rows: s.rows), fill: "#10b981")
          line(x1: 0, y1: 75, x2: 120, y2: 75, stroke: "#0f172a", stroke_width: 2)
          path(d: if s.flag { "M4 40 L60 20 L116 40" } else { "M4 20 L60 40 L116 20" }, fill: "none", stroke: "#ef4444")
          text(x: 8, y: 70) { text(svg_n_txt(rows: s.rows)) }
        }
      }
    }
  }
}

pub machine EquivMach {
  state: State,
  ui_msg: UiMsg,
  server_msg: ServerMsg,
  cmd: Never,
  init: init_state,
  on_ui: on_ui,
  on_server: on_server,
}

pub export app EquivApp {
  machine: EquivMach,
  view: app_view,
  on_defect: on_def,
}
`;

// =============================================================================
// App B: Composite Structural Keys & Nested Keyed Loops Stress App
//        Exercises Eq-consistent structural keys (RowKey { group, seq, tag })
//        across insert, delete, swap, reverse, shuffle, clear, append!
// =============================================================================
const APP_B_SOURCE = `module EquivSuite.StructKeys
level L1
realm client

import Core.Array
import Core.ArrayBuilder

pub struct RowKey {
  group: Int,
  seq: Int,
  tag: Text,
}

pub struct Entry {
  key: RowKey,
  label: Text,
  active: Bool,
}

pub struct State {
  step: Int,
  entries: Array(Entry),
  selected_seq: Int,
  next_seq: Int,
}

pub type UiMsg =
  | InsertEntry(Int, Int, Text)
  | DeleteSeq(Int)
  | SwapEntries(Int, Int)
  | ReverseEntries
  | ShuffleEntries(Int)
  | ClearEntries
  | AppendEntries(Int)
  | SelectSeq(Int)
  | MutateSeq(Int, Text)

fn init_state() -> (State, Array(Never)) = (
  State {
    step: 0,
    entries: [
      Entry { key: RowKey { group: 1, seq: 1, tag: "a" }, label: "S1", active: true },
      Entry { key: RowKey { group: 2, seq: 2, tag: "b" }, label: "S2", active: false },
      Entry { key: RowKey { group: 1, seq: 3, tag: "c" }, label: "S3", active: true },
    ],
    selected_seq: 1,
    next_seq: 4,
  },
  [],
)

fn ins_loop(b: ArrayBuilder(Entry), xs: Array(Entry), i: Int, n: Int, at: Int, e: Entry) -> () = {
  if i == at { ArrayBuilder.push(b, e) } else { () }
  if i >= n {
    ()
  } else {
    ArrayBuilder.push(b, xs[i])
    ins_loop(b: b, xs: xs, i: i + 1, n: n, at: at, e: e)
  }
}

fn del_loop(b: ArrayBuilder(Entry), xs: Array(Entry), i: Int, n: Int, seq: Int) -> () = {
  if i >= n {
    ()
  } else {
    let e = xs[i]
    if e.key.seq != seq { ArrayBuilder.push(b, e) } else { () }
    del_loop(b: b, xs: xs, i: i + 1, n: n, seq: seq)
  }
}

fn swp_loop(b: ArrayBuilder(Entry), xs: Array(Entry), i: Int, n: Int, a: Int, c: Int) -> () = {
  if i >= n {
    ()
  } else {
    let e = if i == a { xs[c] } else if i == c { xs[a] } else { xs[i] }
    ArrayBuilder.push(b, e)
    swp_loop(b: b, xs: xs, i: i + 1, n: n, a: a, c: c)
  }
}

fn rev_loop(b: ArrayBuilder(Entry), xs: Array(Entry), i: Int) -> () = {
  if i < 0 {
    ()
  } else {
    ArrayBuilder.push(b, xs[i])
    rev_loop(b: b, xs: xs, i: i - 1)
  }
}

fn gcd2(a: Int, b: Int) -> Int = if b == 0 { a } else { gcd2(a: b, b: a % b) }

fn stride2(n: Int, cand: Int) -> Int = {
  if n <= 2 {
    1
  } else {
    let s = (cand % (n - 1)) + 1
    if gcd2(a: n, b: s) == 1 { s } else { stride2(n: n, cand: cand + 1) }
  }
}

fn shuf_loop(b: ArrayBuilder(Entry), xs: Array(Entry), i: Int, n: Int, st: Int, off: Int) -> () = {
  if i >= n {
    ()
  } else {
    ArrayBuilder.push(b, xs[(off + i * st) % n])
    shuf_loop(b: b, xs: xs, i: i + 1, n: n, st: st, off: off)
  }
}

fn app_loop(b: ArrayBuilder(Entry), xs: Array(Entry), i: Int, n: Int, k: Int, cnt: Int, next_seq: Int) -> () = {
  if i < n {
    ArrayBuilder.push(b, xs[i])
    app_loop(b: b, xs: xs, i: i + 1, n: n, k: k, cnt: cnt, next_seq: next_seq)
  } else if k < cnt {
    let sq = next_seq + k
    let grp = (sq % 3) + 1
    -- Construct a brand-new structurally-equal RowKey record every time!
    ArrayBuilder.push(
      b,
      Entry {
        key: RowKey { group: grp, seq: sq, tag: "g" ++ Debug.show(grp) },
        label: "A" ++ Debug.show(sq),
        active: (sq % 2) == 0,
      },
    )
    app_loop(b: b, xs: xs, i: i, n: n, k: k + 1, cnt: cnt, next_seq: next_seq)
  } else {
    ()
  }
}

fn mut_loop(b: ArrayBuilder(Entry), xs: Array(Entry), i: Int, n: Int, seq: Int, lbl: Text) -> () = {
  if i >= n {
    ()
  } else {
    let e = xs[i]
    if e.key.seq == seq {
      -- Fresh RowKey allocation with identical fields to test structural Eq key reuse!
      ArrayBuilder.push(
        b,
        Entry {
          key: RowKey { group: e.key.group, seq: e.key.seq, tag: e.key.tag },
          label: lbl,
          active: !e.active,
        },
      )
    } else {
      ArrayBuilder.push(b, e)
    }
    mut_loop(b: b, xs: xs, i: i + 1, n: n, seq: seq, lbl: lbl)
  }
}

fn on_ui(s: State, msg: UiMsg) -> (State, Array(Never)) = match msg {
  UiMsg.InsertEntry(pos, grp, lbl) => {
    let n = Array.len(s.entries)
    let at = if pos < 0 { 0 } else if pos > n { n } else { pos }
    let e = Entry {
      key: RowKey { group: grp, seq: s.next_seq, tag: "g" ++ Debug.show(grp) },
      label: lbl,
      active: (s.next_seq % 2) == 1,
    }
    let next: Array(Entry) = Array.build(fn(b: ArrayBuilder(Entry)) => ins_loop(b: b, xs: s.entries, i: 0, n: n, at: at, e: e))
    (State { ..s, step: s.step + 1, entries: next, next_seq: s.next_seq + 1 }, [])
  },
  UiMsg.DeleteSeq(seq) => {
    let n = Array.len(s.entries)
    let next: Array(Entry) = Array.build(fn(b: ArrayBuilder(Entry)) => del_loop(b: b, xs: s.entries, i: 0, n: n, seq: seq))
    (State { ..s, step: s.step + 1, entries: next, selected_seq: if s.selected_seq == seq { 0 } else { s.selected_seq } }, [])
  },
  UiMsg.SwapEntries(a, c) => {
    let n = Array.len(s.entries)
    let next: Array(Entry) = if n < 2 || a < 0 || c < 0 || a >= n || c >= n || a == c {
      s.entries
    } else {
      Array.build(fn(b: ArrayBuilder(Entry)) => swp_loop(b: b, xs: s.entries, i: 0, n: n, a: a, c: c))
    }
    (State { ..s, step: s.step + 1, entries: next }, [])
  },
  UiMsg.ReverseEntries => {
    let n = Array.len(s.entries)
    let next: Array(Entry) = Array.build(fn(b: ArrayBuilder(Entry)) => rev_loop(b: b, xs: s.entries, i: n - 1))
    (State { ..s, step: s.step + 1, entries: next }, [])
  },
  UiMsg.ShuffleEntries(seed) => {
    let n = Array.len(s.entries)
    let next: Array(Entry) = if n <= 1 {
      s.entries
    } else {
      let ps = if seed < 0 { 0 - seed } else { seed }
      let st = stride2(n: n, cand: ps + 1)
      let off = ps % n
      Array.build(fn(b: ArrayBuilder(Entry)) => shuf_loop(b: b, xs: s.entries, i: 0, n: n, st: st, off: off))
    }
    (State { ..s, step: s.step + 1, entries: next }, [])
  },
  UiMsg.ClearEntries => (State { ..s, step: s.step + 1, entries: [], selected_seq: 0 }, []),
  UiMsg.AppendEntries(cnt) => {
    let n = Array.len(s.entries)
    let next: Array(Entry) = Array.build(fn(b: ArrayBuilder(Entry)) => app_loop(b: b, xs: s.entries, i: 0, n: n, k: 0, cnt: cnt, next_seq: s.next_seq))
    (State { ..s, step: s.step + 1, entries: next, next_seq: s.next_seq + cnt }, [])
  },
  UiMsg.SelectSeq(seq) => (State { ..s, step: s.step + 1, selected_seq: seq }, []),
  UiMsg.MutateSeq(seq, lbl) => {
    let n = Array.len(s.entries)
    let next: Array(Entry) = Array.build(fn(b: ArrayBuilder(Entry)) => mut_loop(b: b, xs: s.entries, i: 0, n: n, seq: seq, lbl: lbl))
    (State { ..s, step: s.step + 1, entries: next }, [])
  },
}

fn on_server(s: State, _m: Never) -> (State, Array(Never)) = (s, [])
fn on_def(_e: Text) -> Never = unreachable

fn s_step_txt(n: Int) -> Text = "S:" ++ Debug.show(n)
fn s_int_txt(n: Int) -> Text = Debug.show(n)
fn s_btn_txt(n: Int) -> Text = "#" ++ Debug.show(n)

pub view struct_view(s: State) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  div(id: "struct-root") {
    span(id: "struct-step") { text(s_step_txt(n: s.step)) }
    ul(id: "struct-list") {
      for item in s.entries key item.key {
        li(
          class: if item.key.seq == s.selected_seq { "sk-row sk-sel" } else { "sk-row" },
          data_seq: s_int_txt(n: item.key.seq),
          data_group: s_int_txt(n: item.key.group),
        ) {
          span(class: if item.active { "on" } else { "off" }) {
            text(item.label ++ ":" ++ item.key.tag)
          }
          button(kind: Button, class: "sk-btn", on_click: UiMsg.SelectSeq(item.key.seq)) {
            text(s_btn_txt(n: item.key.seq))
          }
        }
      }
    }
  }
}

pub machine StructMach {
  state: State,
  ui_msg: UiMsg,
  server_msg: Never,
  cmd: Never,
  init: init_state,
  on_ui: on_ui,
  on_server: on_server,
}

pub export app StructApp {
  machine: StructMach,
  view: struct_view,
  on_defect: on_def,
}
`;

// Browser-side HTML harness for App A (executes 3 seeded traces x 280 steps = 840 states!)
function buildAppAHarnessHtml(): string {
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Gate 3 Diff Equiv — App A</title></head>
<body>
<div id="block-root"></div>
<div id="oracle-root"></div>
<script type="module">
import { mountSpa } from "/appA-spa/app.mjs";
import * as PublicA from "/appA-js/EquivSuite.Main.mjs";
import * as InternalA from "/appA-js/_internal/EquivSuite.Main.mjs";
import { renderVNodeToDom, serializeDomTree } from "/helpers/vnode_oracle.mjs";

const blockRoot = document.getElementById("block-root");
const oracleRoot = document.getElementById("oracle-root");
const internalViewFn = InternalA._view$EquivSuite_DMain$app_view;
const publicViewFn = PublicA.app_view;
const domViewFn = InternalA._dom$EquivSuite_DMain$app_view;
const domRt = await import("/appA-spa/_taut_dom.mjs");

// Adapt compiler VNode conventions (button kind -> type, style_vars -> styleVars,
// Draft input data_reset_rev internal-only, and event payload extractors) before
// feeding to the frozen test-only pure VNode->DOM oracle (helpers/vnode_oracle.mjs).
function adaptVNodeForOracle(v) {
  if (v == null || typeof v !== "object") return v;
  if (v._k === "F") {
    return { _k: "F", children: (v.children || []).map(adaptVNodeForOracle) };
  }
  if (v._k === "H") {
    const srcProps = v.props || {};
    const outProps = {};
    const isInput = v.tag === "input" || v.tag === "textarea" || v.tag === "select";
    const hasDefaultVal = isInput && ("defaultValue" in srcProps || "default_value" in srcProps);
    for (const [k, val] of Object.entries(srcProps)) {
      if (v.tag === "button" && k === "kind") {
        outProps.type = String(val).toLowerCase();
      } else if (k === "style_vars") {
        outProps.styleVars = val;
      } else if (hasDefaultVal && (k === "data_reset_rev" || k === "reset_rev")) {
        // Consumed by Draft input revision tracking, not emitted as DOM attribute
        continue;
      } else if (k === "on_input" && typeof val === "function") {
        outProps[k] = (e) => val(e?.target?.value ?? "");
      } else if (k === "on_checked_change" && typeof val === "function") {
        outProps.on_change = (e) => val(!!e?.target?.checked);
      } else if (k === "on_key_down" && typeof val === "function") {
        outProps[k] = (e) => val(e?.key ?? "");
      } else if (k === "on_submit") {
        outProps[k] = (e) => {
          e?.preventDefault?.();
          return typeof val === "function" ? val() : val;
        };
      } else {
        outProps[k] = val;
      }
    }
    return { _k: "H", tag: v.tag, props: outProps, children: (v.children || []).map(adaptVNodeForOracle) };
  }
  return v;
}

// Extended canonical DOM serializer building on vnode_oracle.mjs's serializeDomTree:
// also checks disabled/readOnly properties and sorted inline style property values.
function canonicalDom(node) {
  const base = serializeDomTree(node);
  function enrich(domNode, ser) {
    if (!ser || domNode.nodeType !== 1) return ser;
    if (typeof domNode.disabled === "boolean") ser.disabled = domNode.disabled;
    if (typeof domNode.readOnly === "boolean") ser.readOnly = domNode.readOnly;
    if (domNode.style && domNode.style.length > 0) {
      const st = {};
      const keys = [];
      for (let i = 0; i < domNode.style.length; i++) keys.push(domNode.style[i]);
      keys.sort();
      for (const k of keys) st[k] = domNode.style.getPropertyValue(k);
      ser.style = st;
    }
    let ci = 0;
    for (const c of domNode.childNodes) {
      if (c.nodeType === 8) continue;
      if (c.nodeType === 3 && c.data === "") continue;
      if (c.nodeType === 1 && ci < ser.children.length) {
        enrich(c, ser.children[ci]);
      }
      ci++;
    }
    return ser;
  }
  return enrich(node, base);
}

function makePrng(seedInit) {
  let s = seedInit | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalizeMsg(m) {
  if (m == null || typeof m !== "object") return m;
  const out = { _ctor: m.constructor?.name ?? null };
  for (const k of Object.keys(m).sort()) out[k] = normalizeMsg(m[k]);
  return out;
}

window.__runAppAFuzz = async function (seeds, stepsPerSeed) {
  const mismatches = [];
  let totalSteps = 0;
  let totalLiveNodeReuses = 0;
  let focusPreservedChecks = 0;
  let eventParityChecks = 0;
  let svgNsChecks = 0;
  let draftPreservedOk = false;
  let draftResetOk = false;
  let modelCaretOk = false;
  let modelImeOk = false;
  let splitChannelOk = false;
  let dupKeyTrapOk = false;

  const UInternal = {
    InsertAt: (p, l) => new InternalA._A$EquivSuite_DMain$UiMsg$InsertAt(p, l),
    DeleteById: (id) => new InternalA._A$EquivSuite_DMain$UiMsg$DeleteById(id),
    SwapIdx: (a, c) => new InternalA._A$EquivSuite_DMain$UiMsg$SwapIdx(a, c),
    ReverseRows: () => InternalA._V$EquivSuite_DMain$UiMsg$ReverseRows,
    ShuffleRows: (sd) => new InternalA._A$EquivSuite_DMain$UiMsg$ShuffleRows(sd),
    ClearRows: () => InternalA._V$EquivSuite_DMain$UiMsg$ClearRows,
    AppendBatch: (n) => new InternalA._A$EquivSuite_DMain$UiMsg$AppendBatch(n),
    UpdateRow: (id, l) => new InternalA._A$EquivSuite_DMain$UiMsg$UpdateRow(id, l),
    SelectRow: (id) => new InternalA._A$EquivSuite_DMain$UiMsg$SelectRow(id),
    SetModeIdle: () => InternalA._V$EquivSuite_DMain$UiMsg$SetModeIdle,
    SetModeActive: (t) => new InternalA._A$EquivSuite_DMain$UiMsg$SetModeActive(t),
    SetModeAlert: (c, u) => new InternalA._A$EquivSuite_DMain$UiMsg$SetModeAlert(c, u),
    ToggleDetails: () => InternalA._V$EquivSuite_DMain$UiMsg$ToggleDetails,
    SetSubTab: (t) => new InternalA._A$EquivSuite_DMain$UiMsg$SetSubTab(t),
    ResetDraft: (t) => new InternalA._A$EquivSuite_DMain$UiMsg$ResetDraft(t),
    SetQuery: (q) => new InternalA._A$EquivSuite_DMain$UiMsg$SetQuery(q),
    SetFlag: (v) => new InternalA._A$EquivSuite_DMain$UiMsg$SetFlag(v),
    ToggleLocked: () => InternalA._V$EquivSuite_DMain$UiMsg$ToggleLocked,
    ToggleDetailsOpen: () => InternalA._V$EquivSuite_DMain$UiMsg$ToggleDetailsOpen,
    ToggleAccent: () => InternalA._V$EquivSuite_DMain$UiMsg$ToggleAccent,
    BumpPrice: () => InternalA._V$EquivSuite_DMain$UiMsg$BumpPrice,
    KeyPressed: (k) => new InternalA._A$EquivSuite_DMain$UiMsg$KeyPressed(k),
    FormSubmitted: () => InternalA._V$EquivSuite_DMain$UiMsg$FormSubmitted,
  };
  const SubTabsInternal = [0, 1, 2];
  const UPublic = {
    InsertAt: (p, l) => ({ tag: "InsertAt", values: [p, l] }),
    DeleteById: (id) => ({ tag: "DeleteById", value: id }),
    SwapIdx: (a, c) => ({ tag: "SwapIdx", values: [a, c] }),
    ReverseRows: () => ({ tag: "ReverseRows" }),
    ShuffleRows: (sd) => ({ tag: "ShuffleRows", value: sd }),
    ClearRows: () => ({ tag: "ClearRows" }),
    AppendBatch: (n) => ({ tag: "AppendBatch", value: n }),
    UpdateRow: (id, l) => ({ tag: "UpdateRow", values: [id, l] }),
    SelectRow: (id) => ({ tag: "SelectRow", value: id }),
    SetModeIdle: () => ({ tag: "SetModeIdle" }),
    SetModeActive: (t) => ({ tag: "SetModeActive", value: t }),
    SetModeAlert: (c, u) => ({ tag: "SetModeAlert", values: [c, u] }),
    ToggleDetails: () => ({ tag: "ToggleDetails" }),
    SetSubTab: (t) => ({ tag: "SetSubTab", value: t }),
    ResetDraft: (t) => ({ tag: "ResetDraft", value: t }),
    SetQuery: (q) => ({ tag: "SetQuery", value: q }),
    SetFlag: (v) => ({ tag: "SetFlag", value: v }),
    ToggleLocked: () => ({ tag: "ToggleLocked" }),
    ToggleDetailsOpen: () => ({ tag: "ToggleDetailsOpen" }),
    ToggleAccent: () => ({ tag: "ToggleAccent" }),
    BumpPrice: () => ({ tag: "BumpPrice" }),
    KeyPressed: (k) => ({ tag: "KeyPressed", value: k }),
    FormSubmitted: () => ({ tag: "FormSubmitted" }),
  };
  const SubTabsPublic = [{ tag: "List" }, { tag: "Stats" }, { tag: "Empty" }];

  // Check duplicate key defect directly on compiled _taut_dom.mjs
  {
    const ulTmp = document.createElement("ul");
    const mTmp = new Map();
    try {
      domRt.patchKeyed(
        ulTmp,
        null,
        mTmp,
        [{ k: { a: 1, b: 2 } }, { k: { b: 2, a: 1 } }],
        (x) => x.k,
        () => document.createElement("li"),
      );
    } catch (e) {
      dupKeyTrapOk = e && e.name === "TautDefect" && e.tag === "DuplicateKey";
    }
  }

  for (let si = 0; si < seeds.length; si++) {
    const seed = seeds[si];
    const rand = makePrng(seed);
    const rint = (n) => Math.floor(rand() * n);

    blockRoot.textContent = "";
    oracleRoot.textContent = "";
    const mounted = mountSpa(blockRoot);
    const ctrl = mounted.controller;
    const isDirect = typeof ctrl.getState === "function";
    const U = isDirect ? UInternal : UPublic;
    const SubTabs = isDirect ? SubTabsInternal : SubTabsPublic;
    const getSt = () => (isDirect ? ctrl.getState() : ctrl.getSnapshot());
    const evalOracleVNode = (st) => (isDirect ? internalViewFn(st) : publicViewFn(st));

    if (si === 0) {
      splitChannelOk =
        typeof ctrl.dispatch === "function" &&
        !("dispatchServer" in ctrl) &&
        !("_dispatchServer" in ctrl) &&
        !("settle" in ctrl);
    }

    let prevRowMap = new Map();
    const snapshotRowMap = () => {
      const m = new Map();
      for (const li of blockRoot.querySelectorAll("#keyed-list > li")) {
        m.set(li.getAttribute("data-row-id"), li);
      }
      return m;
    };

    const verifyStep = (label) => {
      totalSteps++;
      const st = getSt();
      renderVNodeToDom(adaptVNodeForOracle(evalOracleVNode(st)), oracleRoot, null);

      const sBlock = JSON.stringify(canonicalDom(blockRoot).children);
      const sOracle = JSON.stringify(canonicalDom(oracleRoot).children);
      if (sBlock !== sOracle) {
        if (mismatches.length < 5) {
          mismatches.push(label + " DOM mismatch:\\n  BLOCK : " + sBlock.slice(0, 600) + "\\n  ORACLE: " + sOracle.slice(0, 600));
        }
        return false;
      }

      // Check SVG namespace URI on every SVG descendant
      const svgEl = blockRoot.querySelector("#equiv-svg");
      if (
        !svgEl ||
        svgEl.namespaceURI !== "http://www.w3.org/2000/svg" ||
        [...svgEl.querySelectorAll("*")].some((el) => el.namespaceURI !== "http://www.w3.org/2000/svg")
      ) {
        if (mismatches.length < 5) mismatches.push(label + " SVG namespace mismatch");
        return false;
      }
      svgNsChecks++;

      // Check live DOM <li> node reuse for surviving keys
      const curRowMap = snapshotRowMap();
      for (const [id, li] of curRowMap) {
        if (prevRowMap.has(id)) {
          if (prevRowMap.get(id) !== li) {
            if (mismatches.length < 5) mismatches.push(label + " row " + id + " DOM node was NOT reused!");
            return false;
          }
          totalLiveNodeReuses++;
        }
      }
      prevRowMap = curRowMap;
      return true;
    };

    // Initial render verification
    verifyStep("seed=" + seed + " init");

    // On first seed, verify Draft input live buffer + reset, Model input caret + IME
    if (si === 0) {
      const draftEl = blockRoot.querySelector("#draft-input");
      draftEl.value = "unsaved-user-typing";
      ctrl.dispatch(U.ToggleAccent());
      draftPreservedOk = draftEl.value === "unsaved-user-typing";
      ctrl.dispatch(U.ResetDraft("draft-after-reset"));
      draftResetOk = draftEl.value === "draft-after-reset";
      verifyStep("seed=" + seed + " after-draft-reset");

      // Model input caret preservation while focused + IME composition guard
      const modelEl = blockRoot.querySelector("#model-input");
      modelEl.focus();
      modelEl.value = "hello-world";
      modelEl.setSelectionRange(5, 5);
      ctrl.dispatch(U.SetQuery("hello-world"));
      const caretSame = document.activeElement === modelEl && modelEl.selectionStart === 5 && modelEl.selectionEnd === 5;
      ctrl.dispatch(U.SetQuery("hello-world!"));
      const caretAfterPatch = document.activeElement === modelEl && modelEl.selectionStart === 5;
      modelCaretOk = caretSame && caretAfterPatch;

      modelEl.dispatchEvent(new Event("compositionstart", { bubbles: false }));
      modelEl.value = "nihongo_ime";
      ctrl.dispatch(U.SetQuery("override_blocked"));
      modelImeOk = modelEl.value === "nihongo_ime";
      modelEl.dispatchEvent(new Event("compositionend", { bubbles: false }));
      ctrl.dispatch(U.SetQuery("post-ime"));
      verifyStep("seed=" + seed + " after-model-ime");
    }

    for (let step = 0; step < stepsPerSeed; step++) {
      const st = getSt();
      const nRows = st.rows.length;

      // Every 15 steps when >= 3 rows exist, focus a row button and verify activeElement identity survives keyed moves!
      let trackedFocusEl = null;
      let trackedFocusId = null;
      const op = rint(21);

      if (step % 5 === 0 && nRows >= 3 && (op === 2 || op === 3 || op === 4 || op === 7 || op === 8)) {
        const pickIdx = rint(nRows);
        const pickId = String(st.rows[pickIdx].id);
        const btn = blockRoot.querySelector('button.btn-sel[data-sel-id="' + pickId + '"]');
        if (btn) {
          btn.focus();
          if (document.activeElement === btn) {
            trackedFocusEl = btn;
            trackedFocusId = pickId;
          }
        }
      }

      let msg;
      switch (op) {
        case 0: // Insert at head, middle, or tail
          msg = U.InsertAt(nRows === 0 ? 0 : rint(nRows + 1), "Ins-" + step);
          break;
        case 1: // Delete existing row
          msg = nRows > 0 ? U.DeleteById(st.rows[rint(nRows)].id) : U.InsertAt(0, "Refill-" + step);
          break;
        case 2: // Swap two indices (adjacent or far)
          if (nRows >= 2) {
            const a = rint(nRows);
            let b = rint(nRows);
            if (b === a) b = (a + 1) % nRows;
            msg = U.SwapIdx(a, b);
          } else {
            msg = U.AppendBatch(3);
          }
          break;
        case 3: // Reverse
          msg = U.ReverseRows();
          break;
        case 4: // Shuffle
          msg = U.ShuffleRows(step * 17 + seed);
          break;
        case 5: // Clear (keep frequency modest so list stays rich)
          msg = rint(3) === 0 ? U.ClearRows() : U.AppendBatch(2);
          break;
        case 6: // Append batch (cap max rows ~24 to keep 840-step fuzz fast)
          msg = nRows < 18 ? U.AppendBatch(1 + rint(4)) : U.DeleteById(st.rows[0].id);
          break;
        case 7: // Update row label/pinned/score
          msg = nRows > 0 ? U.UpdateRow(st.rows[rint(nRows)].id, "Upd-" + step) : U.AppendBatch(2);
          break;
        case 8: // Select row (or clear selection 0)
          msg = nRows > 0 && rint(5) > 0 ? U.SelectRow(st.rows[rint(nRows)].id) : U.SelectRow(0);
          break;
        case 9:
          msg = U.SetModeIdle();
          break;
        case 10:
          msg = U.SetModeActive("Tag-" + (step % 7));
          break;
        case 11:
          msg = U.SetModeAlert(400 + (step % 20), rint(2) === 1);
          break;
        case 12:
          msg = U.ToggleDetails();
          break;
        case 13:
          msg = U.SetSubTab(SubTabs[rint(3)]);
          break;
        case 14:
          msg = U.ResetDraft("draft-" + step);
          break;
        case 15:
          msg = U.SetQuery("q-" + step);
          break;
        case 16:
          msg = U.SetFlag(rint(2) === 1);
          break;
        case 17:
          msg = U.ToggleLocked();
          break;
        case 18:
          msg = U.ToggleDetailsOpen();
          break;
        case 19:
          msg = U.ToggleAccent();
          break;
        default:
          msg = U.BumpPrice();
          break;
      }

      ctrl.dispatch(msg);
      if (!verifyStep("seed=" + seed + " step=" + step + " op=" + op)) break;

      // Verify focus preservation across keyed move/patch!
      if (trackedFocusEl && trackedFocusId) {
        const stillInList = getSt().rows.some((r) => String(r.id) === trackedFocusId);
        if (stillInList) {
          if (document.activeElement !== trackedFocusEl) {
            if (mismatches.length < 5) {
              mismatches.push("seed=" + seed + " step=" + step + ": activeElement lost on keyed move for row " + trackedFocusId);
            }
            break;
          }
          focusPreservedChecks++;
        }
      }

      // Every 25 steps, fire real DOM events on BOTH Block-DOM and VNode-Oracle DOM and verify identical dispatched UiMsg!
      if (step % 25 === 0) {
        const curSt = getSt();
        // Convert public snapshot -> internal state when running through facade so both domBlk and internalViewFn use identical state!
        const intSt = isDirect
          ? curSt
          : {
              ...curSt,
              mode:
                curSt.mode.tag === "Idle"
                  ? InternalA._V$EquivSuite_DMain$Mode$Idle
                  : curSt.mode.tag === "Active"
                    ? new InternalA._A$EquivSuite_DMain$Mode$Active(curSt.mode.value)
                    : new InternalA._A$EquivSuite_DMain$Mode$Alert(curSt.mode.code, curSt.mode.urgent),
              sub_tab:
                curSt.sub_tab.tag === "List"
                  ? 0
                  : curSt.sub_tab.tag === "Stats"
                    ? 1
                    : 2,
              price: Math.round(Number(curSt.price) * 100),
            };
        const oracleMsgs = [];
        const probeRoot = document.createElement("div");
        const blockProbeMsgs = [];
        const domBlk = domViewFn();
        domBlk.create(probeRoot, (m) => blockProbeMsgs.push(normalizeMsg(m)));
        domBlk.patch(intSt);
        renderVNodeToDom(adaptVNodeForOracle(internalViewFn(intSt)), oracleRoot, (m) => oracleMsgs.push(normalizeMsg(m)));

        // 1. Click reverse button
        probeRoot.querySelector("#btn-reverse")?.click();
        oracleRoot.querySelector("#btn-reverse")?.click();

        // 2. Click first row select button if rows exist
        if (curSt.rows.length > 0) {
          probeRoot.querySelector("button.btn-sel")?.click();
          oracleRoot.querySelector("button.btn-sel")?.click();
        }

        // 3. Fire input + keydown on #model-input
        const bm = probeRoot.querySelector("#model-input");
        const om = oracleRoot.querySelector("#model-input");
        if (bm && om) {
          bm.value = "ev-" + step;
          om.value = "ev-" + step;
          bm.dispatchEvent(new Event("input", { bubbles: true }));
          om.dispatchEvent(new Event("input", { bubbles: true }));
          bm.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
          om.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        }

        // 4. Fire submit on #equiv-form
        probeRoot.querySelector("#equiv-form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        oracleRoot.querySelector("#equiv-form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

        domBlk.destroy();
        if (JSON.stringify(blockProbeMsgs) !== JSON.stringify(oracleMsgs) || blockProbeMsgs.length < 3) {
          if (mismatches.length < 5) {
            mismatches.push(
              "seed=" + seed + " step=" + step + " UiMsg dispatch mismatch:\\n  BLOCK : " +
                JSON.stringify(blockProbeMsgs) + "\\n  ORACLE: " + JSON.stringify(oracleMsgs),
            );
          }
          break;
        }
        eventParityChecks += blockProbeMsgs.length;
      }
    }

    mounted.unmount();
  }

  return {
    totalSteps,
    mismatches,
    totalLiveNodeReuses,
    focusPreservedChecks,
    eventParityChecks,
    svgNsChecks,
    draftPreservedOk,
    draftResetOk,
    modelCaretOk,
    modelImeOk,
    splitChannelOk,
    dupKeyTrapOk,
  };
};
</script>
</body>
</html>`;
}

// Browser-side HTML harness for App B (260-step composite structural key trace)
function buildAppBHarnessHtml(): string {
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Gate 3 Diff Equiv — App B (Structural Keys)</title></head>
<body>
<div id="block-root"></div>
<div id="oracle-root"></div>
<script type="module">
import { mountSpa } from "/appB-spa/app.mjs";
import * as PublicB from "/appB-js/EquivSuite.StructKeys.mjs";
import * as InternalB from "/appB-js/_internal/EquivSuite.StructKeys.mjs";
import { renderVNodeToDom, serializeDomTree } from "/helpers/vnode_oracle.mjs";

const blockRoot = document.getElementById("block-root");
const oracleRoot = document.getElementById("oracle-root");
const internalViewB = InternalB._view$EquivSuite_DStructKeys$struct_view;
const publicViewB = PublicB.struct_view;
const domViewB = InternalB._dom$EquivSuite_DStructKeys$struct_view;

function adaptVNode(v) {
  if (v == null || typeof v !== "object") return v;
  if (v._k === "F") return { _k: "F", children: (v.children || []).map(adaptVNode) };
  if (v._k === "H") {
    const out = {};
    for (const [k, val] of Object.entries(v.props || {})) {
      if (v.tag === "button" && k === "kind") out.type = String(val).toLowerCase();
      else out[k] = val;
    }
    return { _k: "H", tag: v.tag, props: out, children: (v.children || []).map(adaptVNode) };
  }
  return v;
}

function makePrng(seedInit) {
  let s = seedInit | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

window.__runAppBFuzz = async function (seed, steps) {
  const rand = makePrng(seed);
  const rint = (n) => Math.floor(rand() * n);
  const mismatches = [];
  let totalSteps = 0;
  let liveReuses = 0;
  let eventChecks = 0;

  const UInt = {
    InsertEntry: (p, g, l) => new InternalB._A$EquivSuite_DStructKeys$UiMsg$InsertEntry(p, g, l),
    DeleteSeq: (sq) => new InternalB._A$EquivSuite_DStructKeys$UiMsg$DeleteSeq(sq),
    SwapEntries: (a, c) => new InternalB._A$EquivSuite_DStructKeys$UiMsg$SwapEntries(a, c),
    ReverseEntries: () => InternalB._V$EquivSuite_DStructKeys$UiMsg$ReverseEntries,
    ShuffleEntries: (sd) => new InternalB._A$EquivSuite_DStructKeys$UiMsg$ShuffleEntries(sd),
    ClearEntries: () => InternalB._V$EquivSuite_DStructKeys$UiMsg$ClearEntries,
    AppendEntries: (n) => new InternalB._A$EquivSuite_DStructKeys$UiMsg$AppendEntries(n),
    SelectSeq: (sq) => new InternalB._A$EquivSuite_DStructKeys$UiMsg$SelectSeq(sq),
    MutateSeq: (sq, l) => new InternalB._A$EquivSuite_DStructKeys$UiMsg$MutateSeq(sq, l),
  };
  const UPub = {
    InsertEntry: (p, g, l) => ({ tag: "InsertEntry", values: [p, g, l] }),
    DeleteSeq: (sq) => ({ tag: "DeleteSeq", value: sq }),
    SwapEntries: (a, c) => ({ tag: "SwapEntries", values: [a, c] }),
    ReverseEntries: () => ({ tag: "ReverseEntries" }),
    ShuffleEntries: (sd) => ({ tag: "ShuffleEntries", value: sd }),
    ClearEntries: () => ({ tag: "ClearEntries" }),
    AppendEntries: (n) => ({ tag: "AppendEntries", value: n }),
    SelectSeq: (sq) => ({ tag: "SelectSeq", value: sq }),
    MutateSeq: (sq, l) => ({ tag: "MutateSeq", values: [sq, l] }),
  };

  const mounted = mountSpa(blockRoot);
  const ctrl = mounted.controller;
  const isDirect = typeof ctrl.getState === "function";
  const U = isDirect ? UInt : UPub;
  const getSt = () => (isDirect ? ctrl.getState() : ctrl.getSnapshot());
  const evalVNode = (st) => (isDirect ? internalViewB(st) : publicViewB(st));
  let prevMap = new Map();

  const verify = (lbl) => {
    totalSteps++;
    const st = getSt();
    renderVNodeToDom(adaptVNode(evalVNode(st)), oracleRoot, null);
    const sb = JSON.stringify(serializeDomTree(blockRoot).children);
    const so = JSON.stringify(serializeDomTree(oracleRoot).children);
    if (sb !== so) {
      if (mismatches.length < 5) mismatches.push(lbl + " mismatch:\\n  B: " + sb.slice(0, 500) + "\\n  O: " + so.slice(0, 500));
      return false;
    }
    const nextMap = new Map();
    for (const li of blockRoot.querySelectorAll("#struct-list > li")) {
      const k = li.getAttribute("data-seq");
      nextMap.set(k, li);
      if (prevMap.has(k)) {
        if (prevMap.get(k) !== li) {
          if (mismatches.length < 5) mismatches.push(lbl + " structural key seq=" + k + " was NOT reused!");
          return false;
        }
        liveReuses++;
      }
    }
    prevMap = nextMap;
    return true;
  };

  verify("init");
  for (let step = 0; step < steps; step++) {
    const st = getSt();
    const n = st.entries.length;
    const op = rint(9);
    let msg;
    switch (op) {
      case 0:
        msg = U.InsertEntry(n === 0 ? 0 : rint(n + 1), 1 + rint(4), "I" + step);
        break;
      case 1:
        msg = n > 0 ? U.DeleteSeq(st.entries[rint(n)].key.seq) : U.AppendEntries(3);
        break;
      case 2:
        if (n >= 2) {
          const a = rint(n);
          const b = (a + 1 + rint(n - 1)) % n;
          msg = U.SwapEntries(a, b);
        } else {
          msg = U.AppendEntries(3);
        }
        break;
      case 3:
        msg = U.ReverseEntries();
        break;
      case 4:
        msg = U.ShuffleEntries(step * 31 + seed);
        break;
      case 5:
        msg = rint(3) === 0 ? U.ClearEntries() : U.AppendEntries(2);
        break;
      case 6:
        msg = n < 16 ? U.AppendEntries(1 + rint(4)) : U.DeleteSeq(st.entries[0].key.seq);
        break;
      case 7:
        msg = n > 0 ? U.SelectSeq(st.entries[rint(n)].key.seq) : U.SelectSeq(0);
        break;
      default:
        // Mutates label/active while allocating a brand-new RowKey struct with identical fields
        msg = n > 0 ? U.MutateSeq(st.entries[rint(n)].key.seq, "M" + step) : U.AppendEntries(2);
        break;
    }
    ctrl.dispatch(msg);
    if (!verify("step=" + step + " op=" + op)) break;

    if (step % 40 === 0 && getSt().entries.length > 0) {
      const curSt = getSt();
      const bMsgs = [];
      const oMsgs = [];
      const pr = document.createElement("div");
      const blk = domViewB();
      blk.create(pr, (m) => bMsgs.push(JSON.stringify(m)));
      blk.patch(curSt);
      renderVNodeToDom(adaptVNode(internalViewB(curSt)), oracleRoot, (m) => oMsgs.push(JSON.stringify(m)));
      pr.querySelector("button.sk-btn")?.click();
      oracleRoot.querySelector("button.sk-btn")?.click();
      blk.destroy();
      if (JSON.stringify(bMsgs) !== JSON.stringify(oMsgs) || bMsgs.length !== 1) {
        if (mismatches.length < 5) mismatches.push("AppB step=" + step + " event mismatch: " + JSON.stringify(bMsgs) + " vs " + JSON.stringify(oMsgs));
        break;
      }
      eventChecks++;
    }
  }

  mounted.unmount();
  return { totalSteps, mismatches, liveReuses, eventChecks };
};
</script>
</body>
</html>`;
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const root = mkTmp("taut_g3_equiv_");
  console.log(`=== Gate 3 Differential Renderer Equivalence Fuzzer (${engine}, bin=${bin}) ===`);

  // 1. Compile App A (both --spa --opt and --js for VNode oracle)
  const appADir = join(root, "appA");
  const appASpa = join(appADir, "dist-spa");
  const appAJs = join(appADir, "dist-js");
  writeFiles(appADir, {
    "taut.toml": `[package]\nname = "equiv_main"\nversion = "0.1.0"\n`,
    "src/EquivSuite/Main.tt": APP_A_SOURCE,
  });

  const chkA = runBin(bin, ["check"], appADir);
  check(chkA.status === 0, `App A check failed:\n${chkA.stdout}\n${chkA.stderr}`);
  const bldASpa = runBin(bin, ["build", "--spa", "--opt", "--no-sourcemap", "--out", appASpa, "--json"], appADir);
  check(bldASpa.status === 0, `App A build --spa --opt failed:\n${bldASpa.stdout}\n${bldASpa.stderr}`);
  const bldAJs = runBin(bin, ["build", "--js", appADir, "--out", appAJs]);
  check(bldAJs.status === 0, `App A build --js failed:\n${bldAJs.stdout}\n${bldAJs.stderr}`);

  // Verify 0 B React in App A SPA output
  for (const mjs of walkMjsFiles(appASpa)) {
    const txt = readFileSync(mjs, "utf8");
    check(!/from\s+["']react["']/.test(txt) && !txt.includes("renderToReact"), `App A ${mjs} must contain 0 B React`);
  }

  // 2. Compile App B (structural keys, both --spa --opt and --js)
  const appBDir = join(root, "appB");
  const appBSpa = join(appBDir, "dist-spa");
  const appBJs = join(appBDir, "dist-js");
  writeFiles(appBDir, {
    "taut.toml": `[package]\nname = "equiv_struct_keys"\nversion = "0.1.0"\n`,
    "src/EquivSuite/StructKeys.tt": APP_B_SOURCE,
  });

  const chkB = runBin(bin, ["check"], appBDir);
  check(chkB.status === 0, `App B check failed:\n${chkB.stdout}\n${chkB.stderr}`);
  const bldBSpa = runBin(bin, ["build", "--spa", "--opt", "--no-sourcemap", "--out", appBSpa, "--json"], appBDir);
  check(bldBSpa.status === 0, `App B build --spa --opt failed:\n${bldBSpa.stdout}\n${bldBSpa.stderr}`);
  const bldBJs = runBin(bin, ["build", "--js", appBDir, "--out", appBJs]);
  check(bldBJs.status === 0, `App B build --js failed:\n${bldBJs.stdout}\n${bldBJs.stderr}`);

  // 3. Compile-time split-channel negative check: view MUST NOT emit ServerMsg!
  {
    const negDir = join(root, "neg_split");
    writeFiles(negDir, {
      "taut.toml": `[package]\nname = "neg_split"\nversion = "0.1.0"\n`,
      "src/Neg/Split.tt": `module Neg.Split
level L1
realm client

pub type UiMsg = | Click
pub type ServerMsg = | Ack

pub view bad(s: Int) -> View(UiMsg) content { Flow, Interactive } = {
  div() {
    button(kind: Button, on_click: ServerMsg.Ack) { "Forge" }
  }
}
`,
    });
    const negChk = runBin(bin, ["check", "--json", negDir]);
    check(negChk.status !== 0 && negChk.stdout.includes("TypeMismatch"), `Split-channel forged ServerMsg in view must fail check: ${negChk.stdout}`);
  }

  // 4. Launch Real Headless Chromium CDP & Run >= 1,100-Step Differential Equivalence Traces!
  const browser = await CdpBrowser.launch();
  const browserPid = browser.pid;
  const server = await startTestServer(
    {
      "/appA-spa/": appASpa,
      "/appA-js/": appAJs,
      "/appB-spa/": appBSpa,
      "/appB-js/": appBJs,
      "/helpers/": HELPERS_DIR,
    },
    async (req, res) => {
      if (req.url === "/appA.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(buildAppAHarnessHtml());
        return true;
      }
      if (req.url === "/appB.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(buildAppBHarnessHtml());
        return true;
      }
      return false;
    },
  );

  let appARes: any = null;
  let appBRes: any = null;

  try {
    // Run App A: 3 deterministic seeds x 280 steps = 840+ DOM states
    browser.clearErrors();
    await browser.navigate(`${server.url}/appA.html`);
    appARes = await browser.evaluate<any>(`(async () => {
      for (let i = 0; i < 60 && typeof window.__runAppAFuzz !== "function"; i++) {
        await new Promise(r => setTimeout(r, 20));
      }
      return await window.__runAppAFuzz([0x13579bdf, 0x2468ace0, 0x51a7f00d], 280);
    })()`);

    check(appARes && appARes.mismatches.length === 0, `App A differential mismatches:\n${(appARes?.mismatches ?? ["missing"]).join("\n")}`);
    check(appARes.totalSteps >= 840, `App A expected >= 840 DOM states verified, got ${appARes.totalSteps}`);
    check(appARes.totalLiveNodeReuses >= 2000, `App A expected >= 2000 live DOM node reuses, got ${appARes.totalLiveNodeReuses}`);
    check(appARes.focusPreservedChecks >= 10, `App A expected >= 10 active focus preservation checks across keyed moves, got ${appARes.focusPreservedChecks}`);
    check(appARes.eventParityChecks >= 100, `App A expected >= 100 real DOM event UiMsg parity checks, got ${appARes.eventParityChecks}`);
    check(appARes.svgNsChecks === appARes.totalSteps, `App A SVG namespace URI checks (${appARes.svgNsChecks}) must match totalSteps (${appARes.totalSteps})`);
    check(appARes.draftPreservedOk === true, "App A Draft input must preserve live user buffer across unrelated patches");
    check(appARes.draftResetOk === true, "App A Draft input must reset when draft_rev increments");
    check(appARes.modelCaretOk === true, "App A Model input must preserve active focus & caret across patches");
    check(appARes.modelImeOk === true, "App A Model input must NOT clobber DOM value during IME composition");
    check(appARes.splitChannelOk === true, "App A split-channel controller must expose dispatch(UiMsg) only (no dispatchServer)");
    check(appARes.dupKeyTrapOk === true, "App A duplicate structural keys must throw TautDefect(DuplicateKey)");
    check(browser.getErrors().length === 0, `App A browser errors: ${browser.getErrors().join(" | ")}`);
    console.log(
      `  [App A] ${appARes.totalSteps} DOM states verified | ${appARes.mismatches.length} mismatches | ${appARes.totalLiveNodeReuses} live node reuses | ` +
        `${appARes.focusPreservedChecks} keyed-move focus checks | ${appARes.eventParityChecks} UiMsg event checks (${engine})`,
    );

    // Run App B: 260-step composite structural key trace
    browser.clearErrors();
    await browser.navigate(`${server.url}/appB.html`);
    appBRes = await browser.evaluate<any>(`(async () => {
      for (let i = 0; i < 60 && typeof window.__runAppBFuzz !== "function"; i++) {
        await new Promise(r => setTimeout(r, 20));
      }
      return await window.__runAppBFuzz(0xdeadbeef, 260);
    })()`);

    check(appBRes && appBRes.mismatches.length === 0, `App B structural-key mismatches:\n${(appBRes?.mismatches ?? ["missing"]).join("\n")}`);
    check(appBRes.totalSteps >= 260, `App B expected >= 260 DOM states verified, got ${appBRes.totalSteps}`);
    check(appBRes.liveReuses >= 800, `App B expected >= 800 structural-key live node reuses, got ${appBRes.liveReuses}`);
    check(appBRes.eventChecks >= 5, `App B expected >= 5 structural-key event parity checks, got ${appBRes.eventChecks}`);
    check(browser.getErrors().length === 0, `App B browser errors: ${browser.getErrors().join(" | ")}`);
    console.log(
      `  [App B] ${appBRes.totalSteps} structural-key DOM states verified | ${appBRes.mismatches.length} mismatches | ${appBRes.liveReuses} live node reuses (${engine})`,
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

  const totalDomStates = (appARes?.totalSteps ?? 0) + (appBRes?.totalSteps ?? 0);
  check(totalDomStates >= 1000, `Total verified DOM states must be >= 1,000, got ${totalDomStates}`);

  const zombies = countZombieZ3();
  const orphanChrome = countChromiumByPid(browserPid);
  check(zombies === 0, `Expected 0 zombie Z3 processes, found ${zombies}`);
  check(orphanChrome === 0, `Expected 0 orphan Chromium processes, found ${orphanChrome}`);

  const summary = {
    status: failed === 0 ? "PASS" : "FAIL",
    engine,
    checks: passed,
    failed,
    totalDomStates,
    mismatches: (appARes?.mismatches?.length ?? 0) + (appBRes?.mismatches?.length ?? 0),
    liveNodeReuses: (appARes?.totalLiveNodeReuses ?? 0) + (appBRes?.liveReuses ?? 0),
    focusPreservedChecks: appARes?.focusPreservedChecks ?? 0,
    eventParityChecks: (appARes?.eventParityChecks ?? 0) + (appBRes?.eventChecks ?? 0),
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
