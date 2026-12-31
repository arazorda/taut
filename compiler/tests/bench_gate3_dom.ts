/**
 * Taut Gate 3 Track 3 — Real-Chromium `js-framework-benchmark` + 60 Hz Drag Benchmark Suite
 * (`bench_gate3_dom.ts`)
 *
 * Head-to-head benchmark inside REAL Headless Chromium CDP (`helpers/browser_cdp.ts`)
 * measuring full interaction cost (JS execution + DOM patch + forced Chromium Blink
 * style/layout flush via `getBoundingClientRect()`, plus `Performance.getMetrics`
 * `JSHeapUsedSize` in MB and 60 Hz `requestAnimationFrame` drag frame budgets) comparing:
 *   1. Compiled Taut Direct Block-DOM (genuine `.tt` app compiled via `tautc build --spa --opt`)
 *   2. Solid-Style Fine-Grained Signals baseline (`createSignal` + `createEffect` + `createSelector` + keyed `<template>`)
 *   3. Hand-Written Vanilla DOM baseline (`<template>` + direct slots + `Map<id, RowEntry>`)
 *
 * Workloads (warmup + median of 31 measured runs in strict mode, 9 locally; every workload published honestly):
 *   1. `create_1000`         — Create 1,000 rows
 *   2. `replace_1000`        — Replace 1,000 rows
 *   3. `partial_update_10th` — Update every 10th row in 1,000 rows
 *   4. `select_10000`        — Select row in 10,000 stable keyed rows (+ row-patch count probe!)
 *   5. `swap_rows_1000`      — Swap row 1 and row 998 in 1,000 rows
 *   6. `remove_row_1000`     — Remove 1 row in 1,000 rows
 *   7. `append_1000`         — Append 1,000 rows to 1,000 rows
 *   8. `clear_1000`          — Clear 1,000 rows
 *   9. `drag_60hz_frames`    — 60 Hz `Gesture.drag` over 120 pointermove frames (asserts >= 99% <= 16.7 ms)
 *
 * CLI flags:
 *   --bin <path-to-tautc>   Path to compiled `tautc` binary
 *   --strict-gate3          Enforce hard RFC-0001 Gate 3 performance thresholds:
 *                             - select_10000 patches <= 2 rows without re-evaluating unaffected rows
 *                             - geometric-mean aggregate <= 1.15x Solid-style AND <= 1.50x Vanilla DOM
 *                             - drag_60hz_frames >= 99% frames <= 16.7 ms
 *   --runs <N>              Measured runs per workload (default: 31 strict, 9 otherwise, minimum: 7)
 *
 * Dual-engine verified on BOTH Bun (1.4.5) and Node (v26.15.1):
 *   bun run compiler/tests/bench_gate3_dom.ts --bin <path-to-tautc> [--strict-gate3]
 *   node compiler/tests/bench_gate3_dom.ts --bin <path-to-tautc> [--strict-gate3]
 */

import { countTestZ3 as countZombieZ3 } from "./helpers/process_leaks.ts";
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
import { gzipSync } from "node:zlib";
import { CdpBrowser, startTestServer } from "./helpers/browser_cdp.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const STD_RT_DIR = resolve(REPO_ROOT, "std/runtime");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const engine = isBun ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}` : `Node ${process.version}`;

const STRICT_GATE3 = process.argv.includes("--strict-gate3");

function parseRunsArg(): number {
  const idx = process.argv.indexOf("--runs");
  if (idx >= 0 && idx + 1 < process.argv.length) {
    const v = Number(process.argv[idx + 1]);
    if (Number.isFinite(v) && v >= 7) return Math.floor(v);
  }
  // Fix the sample count before observing any timings. A few slow
  // frames can move the nine-run median across the 1.15 release limit.
  return STRICT_GATE3 ? 31 : 9;
}

const MEASURED_RUNS = parseRunsArg();
const WARMUP_RUNS = 2;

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
  const out = join(mkTmp("tautc_g3_bench_bin_"), "tautc");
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

function countChromiumByPid(pid: number): number {
  if (!pid) return 0;
  const r = spawnSync("ps", ["-p", String(pid), "-o", "pid="], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim().length > 0 ? 1 : 0;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function percentile(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}

function geomean(ratios: number[]): number {
  const valid = ratios.filter((r) => Number.isFinite(r) && r > 0);
  if (valid.length === 0) return NaN;
  const sumLog = valid.reduce((acc, r) => acc + Math.log(r), 0);
  return Math.exp(sumLog / valid.length);
}

// =============================================================================
// Genuine `.tt` Benchmark Application (`BenchSuite.TableApp`)
// Compiled via `tautc build --spa --opt --no-sourcemap`!
// =============================================================================
const TAUT_BENCH_SOURCE = `module BenchSuite.TableApp
realm client

import Core.Array
import Core.ArrayBuilder
import Std.Ui.Gesture

pub struct Row {
  id: Int,
  label: Text,
}

pub struct State {
  rows: Array(Row),
  selected_id: Int,
  next_id: Int,
  seed: Int,
  drag_x: Int,
}

pub type UiMsg =
  | Create(Int)
  | Append(Int)
  | UpdateEvery10th
  | Select(Int)
  | SwapRows
  | Remove(Int)
  | Clear
  | DropCard(Int)

fn init_state() -> (State, Array(Never)) = (
  State {
    rows: [],
    selected_id: 0,
    next_id: 1,
    seed: 1234567,
    drag_x: 0,
  },
  [],
)

fn adj_word(i: Int) -> Text = match i {
  0 => "pretty",
  1 => "large",
  2 => "big",
  3 => "small",
  4 => "tall",
  5 => "short",
  6 => "long",
  7 => "handsome",
  8 => "plain",
  9 => "quaint",
  10 => "clean",
  11 => "elegant",
  12 => "easy",
  13 => "angry",
  14 => "crazy",
  _ => "helpful",
}

fn color_word(i: Int) -> Text = match i {
  0 => "red",
  1 => "yellow",
  2 => "blue",
  3 => "green",
  4 => "pink",
  5 => "brown",
  6 => "purple",
  7 => "white",
  8 => "black",
  _ => "orange",
}

fn noun_word(i: Int) -> Text = match i {
  0 => "table",
  1 => "chair",
  2 => "house",
  3 => "bbq",
  4 => "desk",
  5 => "car",
  6 => "pony",
  7 => "cookie",
  8 => "sandwich",
  9 => "burger",
  10 => "pizza",
  11 => "mouse",
  _ => "keyboard",
}

fn next_lcg(seed: Int) -> Int = (seed * 1664525 + 1013904223) % 2147483647

fn build_rows_loop(b: ArrayBuilder(Row), i: Int, count: Int, next_id: Int, seed: Int) -> Int = {
  if i >= count {
    seed
  } else {
    let s1 = next_lcg(seed: seed)
    let s2 = next_lcg(seed: s1)
    let s3 = next_lcg(seed: s2)
    let lbl = adj_word(i: s1 % 16) ++ " " ++ color_word(i: s2 % 10) ++ " " ++ noun_word(i: s3 % 13)
    ArrayBuilder.push(b, Row { id: next_id + i, label: lbl })
    build_rows_loop(b: b, i: i + 1, count: count, next_id: next_id, seed: s3)
  }
}

fn copy_existing_loop(b: ArrayBuilder(Row), rows: Array(Row), i: Int, n: Int) -> () = {
  if i >= n {
    ()
  } else {
    ArrayBuilder.push(b, rows[i])
    copy_existing_loop(b: b, rows: rows, i: i + 1, n: n)
  }
}

fn update_10th_loop(b: ArrayBuilder(Row), rows: Array(Row), i: Int, n: Int) -> () = {
  if i >= n {
    ()
  } else {
    let r = rows[i]
    if (i % 10) == 0 {
      ArrayBuilder.push(b, Row { id: r.id, label: r.label ++ " !!!" })
    } else {
      ArrayBuilder.push(b, r)
    }
    update_10th_loop(b: b, rows: rows, i: i + 1, n: n)
  }
}

fn swap_1_998_loop(b: ArrayBuilder(Row), rows: Array(Row), i: Int, n: Int) -> () = {
  if i >= n {
    ()
  } else {
    let r = if i == 1 { rows[998] } else if i == 998 { rows[1] } else { rows[i] }
    ArrayBuilder.push(b, r)
    swap_1_998_loop(b: b, rows: rows, i: i + 1, n: n)
  }
}

fn remove_id_loop(b: ArrayBuilder(Row), rows: Array(Row), i: Int, n: Int, target: Int) -> () = {
  if i >= n {
    ()
  } else {
    let r = rows[i]
    if r.id != target {
      ArrayBuilder.push(b, r)
    } else {
      ()
    }
    remove_id_loop(b: b, rows: rows, i: i + 1, n: n, target: target)
  }
}

fn on_ui(s: State, msg: UiMsg) -> (State, Array(Never)) = match msg {
  UiMsg.Create(count) => {
    let next_seed = next_lcg(seed: s.seed + count)
    let rows: Array(Row) = Array.build(fn(b: ArrayBuilder(Row)) => {
      let _ = build_rows_loop(b: b, i: 0, count: count, next_id: s.next_id, seed: s.seed)
      ()
    })
    (State { ..s, rows: rows, selected_id: 0, next_id: s.next_id + count, seed: next_seed }, [])
  },
  UiMsg.Append(count) => {
    let n = Array.len(s.rows)
    let next_seed = next_lcg(seed: s.seed + count)
    let rows: Array(Row) = Array.build(fn(b: ArrayBuilder(Row)) => {
      copy_existing_loop(b: b, rows: s.rows, i: 0, n: n)
      let _ = build_rows_loop(b: b, i: 0, count: count, next_id: s.next_id, seed: s.seed)
      ()
    })
    (State { ..s, rows: rows, next_id: s.next_id + count, seed: next_seed }, [])
  },
  UiMsg.UpdateEvery10th => {
    let n = Array.len(s.rows)
    let rows: Array(Row) = Array.build(fn(b: ArrayBuilder(Row)) => {
      update_10th_loop(b: b, rows: s.rows, i: 0, n: n)
    })
    (State { ..s, rows: rows }, [])
  },
  UiMsg.Select(id) => (
    State { ..s, selected_id: id },
    [],
  ),
  UiMsg.SwapRows => {
    let n = Array.len(s.rows)
    if n > 998 {
      let rows: Array(Row) = Array.build(fn(b: ArrayBuilder(Row)) => {
        swap_1_998_loop(b: b, rows: s.rows, i: 0, n: n)
      })
      (State { ..s, rows: rows }, [])
    } else {
      (s, [])
    }
  },
  UiMsg.Remove(id) => {
    let n = Array.len(s.rows)
    let rows: Array(Row) = Array.build(fn(b: ArrayBuilder(Row)) => {
      remove_id_loop(b: b, rows: s.rows, i: 0, n: n, target: id)
    })
    (State { ..s, rows: rows, selected_id: if s.selected_id == id { 0 } else { s.selected_id } }, [])
  },
  UiMsg.Clear => (
    State { ..s, rows: [], selected_id: 0 },
    [],
  ),
  UiMsg.DropCard(dx) => (
    State { ..s, drag_x: Std.Ui.Gesture.clamp_drag_offset(s.drag_x + dx, min_px: -500, max_px: 500) },
    [],
  ),
}

fn on_server(s: State, _m: Never) -> (State, Array(Never)) = (s, [])
fn on_def(_e: Text) -> Never = unreachable
fn int_str(n: Int) -> Text = Debug.show(n)

pub view table_view(s: State) -> View(UiMsg) content { Flow, Sectioning, Heading, Phrasing, Interactive } = {
  div(id: "main", class: "container") {
    div(class: "jumbotron") {
      button(kind: Button, id: "run", on_click: UiMsg.Create(1000)) { "Create 1,000 rows" }
      button(kind: Button, id: "runlots", on_click: UiMsg.Create(10000)) { "Create 10,000 rows" }
      button(kind: Button, id: "add", on_click: UiMsg.Append(1000)) { "Append 1,000 rows" }
      button(kind: Button, id: "update", on_click: UiMsg.UpdateEvery10th) { "Update every 10th row" }
      button(kind: Button, id: "clear", on_click: UiMsg.Clear) { "Clear" }
      button(kind: Button, id: "swaprows", on_click: UiMsg.SwapRows) { "Swap Rows" }
    }
    div(id: "drag-stage") {
      div(id: "drag-card", class: "drag-card") {
        span(id: "drag-readout") { text(int_str(n: s.drag_x)) }
      }
    }
    table(class: "table table-hover table-striped test-data") {
      tbody(id: "tbody") {
        for row in s.rows key row.id {
          tr(class: if row.id == s.selected_id { "danger" } else { "" }) {
            td(class: "col-md-1") { text(int_str(n: row.id)) }
            td(class: "col-md-4") {
              a(on_click: UiMsg.Select(row.id)) { text(row.label) }
            }
            td(class: "col-md-1") {
              a(on_click: UiMsg.Remove(row.id)) {
                span(class: "glyphicon glyphicon-remove", aria_hidden: "true") {}
              }
            }
            td(class: "col-md-6") {}
          }
        }
      }
    }
  }
}

pub machine TableMach {
  state: State,
  ui_msg: UiMsg,
  server_msg: Never,
  cmd: Never,
  init: init_state,
  on_ui: on_ui,
  on_server: on_server,
}

pub export app TableApp {
  machine: TableMach,
  view: table_view,
  on_defect: on_def,
}
`;

// Shared CSS so Chromium computes real layout geometry (table + drag card) identically across all 3 pages!
const SHARED_CSS = `
  body { font-family: system-ui, sans-serif; margin: 0; padding: 12px; }
  .table { width: 100%; border-collapse: collapse; }
  .table td { padding: 4px 8px; border-bottom: 1px solid #e5e7eb; }
  .table tr.danger { background-color: #fee2e2; font-weight: 600; }
  #drag-stage { position: relative; height: 48px; margin: 8px 0; }
  .drag-card { width: 140px; height: 36px; background: #2563eb; color: #fff; transform: translateX(var(--drag-x, 0px)); }
`;

// Shared browser benchmark driver script injected into all 3 implementation pages!
const SHARED_BENCH_DRIVER_JS = `
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

function measureSyncLayout(fn, tbody) {
  const t0 = performance.now();
  fn();
  // Force full Blink style recalc + layout flush!
  void tbody.getBoundingClientRect();
  return performance.now() - t0;
}

window.__benchDriver = {
  async verifyCorrectness() {
    const api = window.__impl;
    const tbody = document.getElementById("tbody");

    api.clear();
    api.create(1000);
    const c1 = tbody.children.length;
    const r0Id = tbody.children[0]?.children[0]?.textContent;
    const r0Lbl = tbody.children[0]?.children[1]?.textContent;
    const r999Id = tbody.children[999]?.children[0]?.textContent;

    api.update10th();
    const r0AfterUpd = tbody.children[0]?.children[1]?.textContent;
    const r1AfterUpd = tbody.children[1]?.children[1]?.textContent;

    const beforeSwap1 = tbody.children[1]?.children[0]?.textContent;
    const beforeSwap998 = tbody.children[998]?.children[0]?.textContent;
    api.swapRows();
    const afterSwap1 = tbody.children[1]?.children[0]?.textContent;
    const afterSwap998 = tbody.children[998]?.children[0]?.textContent;

    const targetSelectId = Number(tbody.children[10]?.children[0]?.textContent);
    api.selectByRowIndex(10);
    const dangerCount1 = tbody.querySelectorAll("tr.danger").length;
    const selMatch = tbody.children[10]?.classList.contains("danger") === true;

    api.removeByRowIndex(5);
    const afterRemoveLen = tbody.children.length;

    api.append(1000);
    const afterAppendLen = tbody.children.length;

    api.clear();
    const afterClearLen = tbody.children.length;

    return {
      ok:
        c1 === 1000 &&
        r0AfterUpd === r0Lbl + " !!!" &&
        !r1AfterUpd.endsWith(" !!!") &&
        afterSwap1 === beforeSwap998 &&
        afterSwap998 === beforeSwap1 &&
        dangerCount1 === 1 &&
        selMatch &&
        afterRemoveLen === 999 &&
        afterAppendLen === 1999 &&
        afterClearLen === 0,
      sample: { c1, r0Id, r0Lbl, r999Id, targetSelectId, afterRemoveLen, afterAppendLen, afterClearLen },
    };
  },

  async runWorkload(name, warmup, runs) {
    const api = window.__impl;
    const tbody = document.getElementById("tbody");
    const samples = [];

    if (name === "create_1000") {
      for (let i = 0; i < warmup + runs; i++) {
        api.clear();
        await nextFrame();
        const ms = measureSyncLayout(() => api.create(1000), tbody);
        if (i >= warmup) samples.push(ms);
        await nextFrame();
      }
      api.clear();
      return samples;
    }

    if (name === "replace_1000") {
      api.clear();
      api.create(1000);
      await nextFrame();
      for (let i = 0; i < warmup + runs; i++) {
        const ms = measureSyncLayout(() => api.create(1000), tbody);
        if (i >= warmup) samples.push(ms);
        await nextFrame();
      }
      api.clear();
      return samples;
    }

    if (name === "partial_update_10th") {
      api.clear();
      api.create(1000);
      await nextFrame();
      for (let i = 0; i < warmup + runs; i++) {
        const ms = measureSyncLayout(() => api.update10th(), tbody);
        if (i >= warmup) samples.push(ms);
        await nextFrame();
      }
      api.clear();
      return samples;
    }

    if (name === "select_10000") {
      api.clear();
      api.create(10000);
      await nextFrame();
      // Prime initial selection so every measured step performs BOTH deselect + select!
      api.selectByRowIndex(2500);
      void tbody.getBoundingClientRect();
      await nextFrame();
      for (let i = 0; i < warmup + runs; i++) {
        const idx = i % 2 === 0 ? 7500 : 2500;
        const ms = measureSyncLayout(() => api.selectByRowIndex(idx), tbody);
        if (i >= warmup) samples.push(ms);
        await nextFrame();
      }
      api.clear();
      return samples;
    }

    if (name === "swap_rows_1000") {
      api.clear();
      api.create(1000);
      await nextFrame();
      for (let i = 0; i < warmup + runs; i++) {
        const ms = measureSyncLayout(() => api.swapRows(), tbody);
        if (i >= warmup) samples.push(ms);
        await nextFrame();
      }
      api.clear();
      return samples;
    }

    if (name === "remove_row_1000") {
      for (let i = 0; i < warmup + runs; i++) {
        api.clear();
        api.create(1000);
        await nextFrame();
        const ms = measureSyncLayout(() => api.removeByRowIndex(500), tbody);
        if (i >= warmup) samples.push(ms);
        await nextFrame();
      }
      api.clear();
      return samples;
    }

    if (name === "append_1000") {
      for (let i = 0; i < warmup + runs; i++) {
        api.clear();
        api.create(1000);
        await nextFrame();
        const ms = measureSyncLayout(() => api.append(1000), tbody);
        if (i >= warmup) samples.push(ms);
        await nextFrame();
      }
      api.clear();
      return samples;
    }

    if (name === "clear_1000") {
      for (let i = 0; i < warmup + runs; i++) {
        api.clear();
        api.create(1000);
        await nextFrame();
        const ms = measureSyncLayout(() => api.clear(), tbody);
        if (i >= warmup) samples.push(ms);
        await nextFrame();
      }
      return samples;
    }

    throw new Error("Unknown workload: " + name);
  },

  async runDrag60Hz(frameCount = 120) {
    const card = document.getElementById("drag-card");
    const readout = document.getElementById("drag-readout");
    const frameDurations = [];

    card.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, clientX: 100, clientY: 20, bubbles: true }));
    await nextFrame();

    let lastVar = "";
    for (let f = 1; f <= frameCount; f++) {
      await nextFrame();
      const t0 = performance.now();
      card.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 100 + f * 2, clientY: 20, bubbles: true }));
      lastVar = card.style.getPropertyValue("--drag-x");
      void card.getBoundingClientRect();
      const dt = performance.now() - t0;
      frameDurations.push(dt);
    }

    card.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientX: 100 + frameCount * 2, clientY: 20, bubbles: true }));
    await nextFrame();
    const finalReadout = readout ? readout.textContent : "";

    return {
      frameCount,
      frameDurations,
      lastVar,
      finalReadout,
    };
  },

  // Dedicated un-timed instrumentation probe for select_10000:
  // Spies on every DOM property/attribute read or write touching any <tr> or text node inside #tbody
  // during a single Select(rowB) transition over 10,000 live rows!
  async probeSelect10000Patches() {
    const api = window.__impl;
    const tbody = document.getElementById("tbody");
    api.clear();
    api.create(10000);
    await nextFrame();
    api.selectByRowIndex(1000);
    await nextFrame();

    const touchedRows = new Set();
    const mutatedRows = new Set();
    const findTr = (node) => {
      let cur = node;
      while (cur && cur !== tbody) {
        if (cur.tagName === "TR" && cur.parentNode === tbody) return cur;
        cur = cur.parentNode;
      }
      return null;
    };

    const origGetAttr = Element.prototype.getAttribute;
    const origSetAttr = Element.prototype.setAttribute;
    const origRemAttr = Element.prototype.removeAttribute;
    const clsDesc = Object.getOwnPropertyDescriptor(Element.prototype, "className");
    const clistDesc = Object.getOwnPropertyDescriptor(Element.prototype, "classList");
    const dataDesc = Object.getOwnPropertyDescriptor(CharacterData.prototype, "data");

    Element.prototype.getAttribute = function (name) {
      const tr = findTr(this);
      if (tr) touchedRows.add(tr);
      return origGetAttr.call(this, name);
    };
    Element.prototype.setAttribute = function (name, val) {
      const tr = findTr(this);
      if (tr) { touchedRows.add(tr); mutatedRows.add(tr); }
      return origSetAttr.call(this, name, val);
    };
    Element.prototype.removeAttribute = function (name) {
      const tr = findTr(this);
      if (tr) { touchedRows.add(tr); mutatedRows.add(tr); }
      return origRemAttr.call(this, name);
    };
    if (clsDesc && clsDesc.set) {
      Object.defineProperty(Element.prototype, "className", {
        configurable: true,
        get: clsDesc.get,
        set(v) {
          const tr = findTr(this);
          if (tr) { touchedRows.add(tr); mutatedRows.add(tr); }
          return clsDesc.set.call(this, v);
        },
      });
    }
    if (clistDesc && clistDesc.get) {
      Object.defineProperty(Element.prototype, "classList", {
        configurable: true,
        get() {
          const tr = findTr(this);
          if (tr) touchedRows.add(tr);
          return clistDesc.get.call(this);
        },
      });
    }
    if (dataDesc && dataDesc.get && dataDesc.set) {
      Object.defineProperty(CharacterData.prototype, "data", {
        configurable: true,
        get() {
          const tr = findTr(this);
          if (tr) touchedRows.add(tr);
          return dataDesc.get.call(this);
        },
        set(v) {
          const tr = findTr(this);
          if (tr) { touchedRows.add(tr); mutatedRows.add(tr); }
          return dataDesc.set.call(this, v);
        },
      });
    }

    try {
      api.selectByRowIndex(8000);
    } finally {
      Element.prototype.getAttribute = origGetAttr;
      Element.prototype.setAttribute = origSetAttr;
      Element.prototype.removeAttribute = origRemAttr;
      if (clsDesc) Object.defineProperty(Element.prototype, "className", clsDesc);
      if (clistDesc) Object.defineProperty(Element.prototype, "classList", clistDesc);
      if (dataDesc) Object.defineProperty(CharacterData.prototype, "data", dataDesc);
    }

    const oldHasDanger = tbody.children[1000]?.classList.contains("danger") ?? false;
    const newHasDanger = tbody.children[8000]?.classList.contains("danger") ?? false;
    api.clear();
    return {
      rowsEvaluated: touchedRows.size,
      domAttrWrites: mutatedRows.size,
      selectionCorrect: !oldHasDanger && newHasDanger,
    };
  },
};
`;

// =============================================================================
// Page 1: Compiled Taut Direct Block-DOM (`tautc build --spa --opt`)
// =============================================================================
function buildTautPageHtml(): string {
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Bench — Taut Block-DOM</title><style>${SHARED_CSS}</style></head>
<body>
<div id="root"></div>
<script type="module">
import { mountSpa } from "/taut-dist/app.mjs";
import { bindGestureDrag } from "/rt/_taut_dom.mjs";

const rootEl = document.getElementById("root");
const mounted = mountSpa(rootEl);
const ctrl = mounted.controller;

// Bind Gesture.drag to #drag-card using compiled _taut_dom.mjs bindGestureDrag
const dragCard = document.getElementById("drag-card");
// Extract compiled UiMsg constructors/tokens from the rendered buttons/actions so we dispatch via real DOM clicks!
const btnRun = document.getElementById("run");
const btnRunLots = document.getElementById("runlots");
const btnAdd = document.getElementById("add");
const btnUpdate = document.getElementById("update");
const btnClear = document.getElementById("clear");
const btnSwap = document.getElementById("swaprows");

// Import DropCard constructor cleanly for pointerup drop message
const modInt = await import("/taut-dist/_internal/BenchSuite.TableApp.mjs");
const DropCtor = Object.entries(modInt).find(([k]) => k.endsWith("$DropCard"))?.[1];

bindGestureDrag(dragCard, "x", "--drag-x", (dx) => {
  if (typeof DropCtor === "function") ctrl.dispatch(new DropCtor(dx));
  else ctrl.dispatch({ tag: "DropCard", value: dx });
});

window.__impl = {
  create(n) {
    if (n === 1000) btnRun.click();
    else if (n === 10000) btnRunLots.click();
    else throw new Error("Unsupported create count: " + n);
  },
  append(n) {
    if (n === 1000) btnAdd.click();
    else throw new Error("Unsupported append count: " + n);
  },
  update10th() {
    btnUpdate.click();
  },
  selectByRowIndex(idx) {
    const tr = document.getElementById("tbody").children[idx];
    tr.children[1].firstChild.click();
  },
  swapRows() {
    btnSwap.click();
  },
  removeByRowIndex(idx) {
    const tr = document.getElementById("tbody").children[idx];
    tr.children[2].firstChild.click();
  },
  clear() {
    btnClear.click();
  },
};
</script>
<script type="module">${SHARED_BENCH_DRIVER_JS}</script>
</body>
</html>`;
}

// =============================================================================
// Page 2: Hand-Written Vanilla DOM Baseline (<template> + direct slots + Map)
// =============================================================================
function buildVanillaPageHtml(): string {
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Bench — Vanilla DOM</title><style>${SHARED_CSS}</style></head>
<body>
<div id="root">
  <div id="main" class="container">
    <div class="jumbotron">
      <button type="button" id="run">Create 1,000 rows</button>
      <button type="button" id="runlots">Create 10,000 rows</button>
      <button type="button" id="add">Append 1,000 rows</button>
      <button type="button" id="update">Update every 10th row</button>
      <button type="button" id="clear">Clear</button>
      <button type="button" id="swaprows">Swap Rows</button>
    </div>
    <div id="drag-stage">
      <div id="drag-card" class="drag-card"><span id="drag-readout">0</span></div>
    </div>
    <table class="table table-hover table-striped test-data">
      <tbody id="tbody"></tbody>
    </table>
  </div>
</div>
<script type="module">
const ADJ = ["pretty","large","big","small","tall","short","long","handsome","plain","quaint","clean","elegant","easy","angry","crazy","helpful"];
const COL = ["red","yellow","blue","green","pink","brown","purple","white","black","orange"];
const NOUN = ["table","chair","house","bbq","desk","car","pony","cookie","sandwich","burger","pizza","mouse","keyboard"];

let seed = 1234567;
let nextId = 1;
let rows = [];
let selectedId = 0;
let dragX = 0;
const rowMap = new Map();

const nextLcg = (s) => (s * 1664525 + 1013904223) % 2147483647;
function buildData(count) {
  let s = seed;
  seed = nextLcg(seed + count);
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    const s1 = nextLcg(s), s2 = nextLcg(s1), s3 = nextLcg(s2);
    s = s3;
    out[i] = { id: nextId++, label: ADJ[s1 % 16] + " " + COL[s2 % 10] + " " + NOUN[s3 % 13] };
  }
  return out;
}

const rowTpl = document.createElement("template");
rowTpl.innerHTML = '<tr><td class="col-md-1"> </td><td class="col-md-4"><a> </a></td><td class="col-md-1"><a><span class="glyphicon glyphicon-remove" aria-hidden="true"></span></a></td><td class="col-md-6"></td></tr>';

const tbody = document.getElementById("tbody");

function createRowEntry(row) {
  const tr = rowTpl.content.cloneNode(true).firstChild;
  const td1 = tr.firstChild;
  const td2 = td1.nextSibling;
  const td3 = td2.nextSibling;
  const idNode = td1.firstChild;
  const aSel = td2.firstChild;
  const lblNode = aSel.firstChild;
  const aRem = td3.firstChild;
  idNode.data = String(row.id);
  lblNode.data = row.label;
  tr.__id = row.id;
  aSel.__act = 1;
  aRem.__act = 2;
  return { tr, idNode, lblNode, row };
}

function clearRows() {
  tbody.textContent = "";
  rowMap.clear();
  rows = [];
  selectedId = 0;
}

function createRows(count) {
  clearRows();
  const data = buildData(count);
  const frag = document.createDocumentFragment();
  for (let i = 0; i < data.length; i++) {
    const entry = createRowEntry(data[i]);
    rowMap.set(data[i].id, entry);
    frag.appendChild(entry.tr);
  }
  tbody.appendChild(frag);
  rows = data;
}

function appendRows(count) {
  const data = buildData(count);
  const frag = document.createDocumentFragment();
  for (let i = 0; i < data.length; i++) {
    const entry = createRowEntry(data[i]);
    rowMap.set(data[i].id, entry);
    frag.appendChild(entry.tr);
    rows.push(data[i]);
  }
  tbody.appendChild(frag);
}

function updateEvery10th() {
  for (let i = 0; i < rows.length; i += 10) {
    const r = rows[i];
    r.label += " !!!";
    const entry = rowMap.get(r.id);
    if (entry) entry.lblNode.data = r.label;
  }
}

function selectRow(id) {
  if (selectedId === id) return;
  if (selectedId) {
    const prev = rowMap.get(selectedId);
    if (prev) prev.tr.removeAttribute("class");
  }
  selectedId = id;
  if (id) {
    const next = rowMap.get(id);
    if (next) next.tr.setAttribute("class", "danger");
  }
}

function swapRows() {
  if (rows.length <= 998) return;
  const a = rows[1], b = rows[998];
  rows[1] = b;
  rows[998] = a;
  const ea = rowMap.get(a.id);
  const eb = rowMap.get(b.id);
  const afterA = ea.tr.nextSibling;
  const afterB = eb.tr.nextSibling;
  tbody.insertBefore(eb.tr, afterA);
  tbody.insertBefore(ea.tr, afterB);
}

function removeRow(id) {
  const entry = rowMap.get(id);
  if (!entry) return;
  entry.tr.remove();
  rowMap.delete(id);
  const idx = rows.findIndex((r) => r.id === id);
  if (idx >= 0) rows.splice(idx, 1);
  if (selectedId === id) selectedId = 0;
}

tbody.addEventListener("click", (e) => {
  let el = e.target;
  while (el && el !== tbody) {
    if (el.__act === 1) {
      let tr = el.parentNode.parentNode;
      selectRow(tr.__id);
      return;
    }
    if (el.__act === 2) {
      let tr = el.parentNode.parentNode;
      removeRow(tr.__id);
      return;
    }
    el = el.parentNode;
  }
});

// Drag handler matching bindGestureDrag semantics
const dragCard = document.getElementById("drag-card");
const dragReadout = document.getElementById("drag-readout");
let pId = null, startX = 0, lastDx = 0;
dragCard.addEventListener("pointerdown", (e) => { pId = e.pointerId; startX = e.clientX; lastDx = 0; });
dragCard.addEventListener("pointermove", (e) => {
  if (e.pointerId !== pId) return;
  lastDx = (e.clientX - startX) | 0;
  dragCard.style.setProperty("--drag-x", lastDx + "px");
});
dragCard.addEventListener("pointerup", (e) => {
  if (e.pointerId !== pId) return;
  pId = null;
  dragX = Math.max(-500, Math.min(500, dragX + lastDx));
  dragReadout.textContent = String(dragX);
});

window.__impl = {
  create: createRows,
  append: appendRows,
  update10th: updateEvery10th,
  selectByRowIndex(idx) {
    tbody.children[idx].children[1].firstChild.click();
  },
  swapRows,
  removeByRowIndex(idx) {
    tbody.children[idx].children[2].firstChild.click();
  },
  clear: clearRows,
};
</script>
<script type="module">${SHARED_BENCH_DRIVER_JS}</script>
</body>
</html>`;
}

// =============================================================================
// Page 3: Solid-Style Fine-Grained Signals Baseline
//         (`createSignal` + `createEffect` + `createSelector` + keyed `<template>`)
// =============================================================================
function buildSolidStylePageHtml(): string {
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Bench — Solid-Style Fine-Grained Signals</title><style>${SHARED_CSS}</style></head>
<body>
<div id="root">
  <div id="main" class="container">
    <div class="jumbotron">
      <button type="button" id="run">Create 1,000 rows</button>
      <button type="button" id="runlots">Create 10,000 rows</button>
      <button type="button" id="add">Append 1,000 rows</button>
      <button type="button" id="update">Update every 10th row</button>
      <button type="button" id="clear">Clear</button>
      <button type="button" id="swaprows">Swap Rows</button>
    </div>
    <div id="drag-stage">
      <div id="drag-card" class="drag-card"><span id="drag-readout">0</span></div>
    </div>
    <table class="table table-hover table-striped test-data">
      <tbody id="tbody"></tbody>
    </table>
  </div>
</div>
<script type="module">
// Clean, idiomatic Solid-style fine-grained reactive core:
// createSignal, createRoot, createEffect, createSelector (O(1) selection map), keyed reconcile
let currentObserver = null;
let currentOwner = null;

function createRoot(fn) {
  const disposers = [];
  const prev = currentOwner;
  currentOwner = disposers;
  let result;
  try {
    result = fn(() => {
      for (let i = 0; i < disposers.length; i++) disposers[i]();
      disposers.length = 0;
    });
  } finally {
    currentOwner = prev;
  }
  return result;
}

function createSignal(initial) {
  let value = initial;
  const subs = new Set();
  const read = () => {
    if (currentObserver) {
      subs.add(currentObserver);
      currentObserver.deps.push(subs);
    }
    return value;
  };
  const write = (next) => {
    const v = typeof next === "function" ? next(value) : next;
    if (Object.is(v, value)) return v;
    value = v;
    if (subs.size > 0) {
      const list = [...subs];
      for (let i = 0; i < list.length; i++) list[i].run();
    }
    return v;
  };
  return [read, write];
}

function createEffect(fn) {
  const comp = {
    deps: [],
    cleanups: [],
    disposed: false,
    run() {
      if (comp.disposed) return;
      for (let i = 0; i < comp.deps.length; i++) comp.deps[i].delete(comp);
      comp.deps.length = 0;
      for (let i = 0; i < comp.cleanups.length; i++) comp.cleanups[i]();
      comp.cleanups.length = 0;
      const prev = currentObserver;
      currentObserver = comp;
      try {
        fn();
      } finally {
        currentObserver = prev;
      }
    },
  };
  if (currentOwner) {
    currentOwner.push(() => {
      comp.disposed = true;
      for (let i = 0; i < comp.deps.length; i++) comp.deps[i].delete(comp);
      comp.deps.length = 0;
      for (let i = 0; i < comp.cleanups.length; i++) comp.cleanups[i]();
      comp.cleanups.length = 0;
    });
  }
  comp.run();
}

// Solid's O(1) createSelector(source): only re-runs effects subscribed to oldKey & newKey!
function createSelector(source) {
  const subs = new Map();
  let currentVal = undefined;
  createEffect(() => {
    const nextVal = source();
    const prevVal = currentVal;
    currentVal = nextVal;
    if (prevVal !== undefined) {
      const oldSet = subs.get(prevVal);
      if (oldSet) {
        for (const comp of [...oldSet]) comp.run();
      }
    }
    if (nextVal !== undefined) {
      const newSet = subs.get(nextVal);
      if (newSet) {
        for (const comp of [...newSet]) comp.run();
      }
    }
  });
  return function isSelected(key) {
    if (currentObserver) {
      let set = subs.get(key);
      if (!set) { set = new Set(); subs.set(key, set); }
      const obs = currentObserver;
      set.add(obs);
      obs.cleanups.push(() => {
        set.delete(obs);
        if (set.size === 0) subs.delete(key);
      });
    }
    return currentVal === key;
  };
}

const ADJ = ["pretty","large","big","small","tall","short","long","handsome","plain","quaint","clean","elegant","easy","angry","crazy","helpful"];
const COL = ["red","yellow","blue","green","pink","brown","purple","white","black","orange"];
const NOUN = ["table","chair","house","bbq","desk","car","pony","cookie","sandwich","burger","pizza","mouse","keyboard"];

let seed = 1234567;
let nextId = 1;
const nextLcg = (s) => (s * 1664525 + 1013904223) % 2147483647;
function buildData(count) {
  let s = seed;
  seed = nextLcg(seed + count);
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    const s1 = nextLcg(s), s2 = nextLcg(s1), s3 = nextLcg(s2);
    s = s3;
    const [label, setLabel] = createSignal(ADJ[s1 % 16] + " " + COL[s2 % 10] + " " + NOUN[s3 % 13]);
    out[i] = { id: nextId++, label, setLabel };
  }
  return out;
}

const rowTpl = document.createElement("template");
rowTpl.innerHTML = '<tr><td class="col-md-1"> </td><td class="col-md-4"><a> </a></td><td class="col-md-1"><a><span class="glyphicon glyphicon-remove" aria-hidden="true"></span></a></td><td class="col-md-6"></td></tr>';

const tbody = document.getElementById("tbody");
const dragReadout = document.getElementById("drag-readout");
const dragCard = document.getElementById("drag-card");

const [data, setData] = createSignal([]);
const [selected, setSelected] = createSignal(0);
const [dragX, setDragX] = createSignal(0);
const isSelected = createSelector(selected);

createEffect(() => {
  dragReadout.textContent = String(dragX());
});

// Solid-style keyed array reconciler with per-row reactive scope + createSelector binding
let prevItems = [];
let prevNodes = [];
let prevDisposers = [];

function createRowNode(item) {
  let tr, dispose;
  createRoot((d) => {
    dispose = d;
    tr = rowTpl.content.cloneNode(true).firstChild;
    const td1 = tr.firstChild;
    const td2 = td1.nextSibling;
    const td3 = td2.nextSibling;
    td1.firstChild.data = String(item.id);
    const aSel = td2.firstChild;
    const lblNode = aSel.firstChild;
    const aRem = td3.firstChild;
    tr.__id = item.id;
    aSel.__act = 1;
    aRem.__act = 2;

    createEffect(() => {
      lblNode.data = item.label();
    });
    createEffect(() => {
      if (isSelected(item.id)) tr.setAttribute("class", "danger");
      else tr.removeAttribute("class");
    });
  });
  return { tr, dispose };
}

createEffect(() => {
  const nextItems = data();
  const nextLen = nextItems.length;
  const prevLen = prevItems.length;

  if (nextLen === 0) {
    for (let i = 0; i < prevDisposers.length; i++) prevDisposers[i]();
    tbody.textContent = "";
    prevItems = [];
    prevNodes = [];
    prevDisposers = [];
    return;
  }

  if (prevLen === 0) {
    const frag = document.createDocumentFragment();
    const nodes = new Array(nextLen);
    const disps = new Array(nextLen);
    for (let i = 0; i < nextLen; i++) {
      const r = createRowNode(nextItems[i]);
      nodes[i] = r.tr;
      disps[i] = r.dispose;
      frag.appendChild(r.tr);
    }
    tbody.appendChild(frag);
    prevItems = nextItems;
    prevNodes = nodes;
    prevDisposers = disps;
    return;
  }

  // Prefix / suffix trim + 2-row swap fast path + Map keyed reconciliation (Solid reconcileArrays style)
  let start = 0;
  let prevEnd = prevLen - 1;
  let nextEnd = nextLen - 1;

  while (start <= prevEnd && start <= nextEnd && prevItems[start] === nextItems[start]) start++;
  while (prevEnd >= start && nextEnd >= start && prevItems[prevEnd] === nextItems[nextEnd]) {
    prevEnd--;
    nextEnd--;
  }

  // Pure append fast path
  if (start > prevEnd) {
    const ref = nextEnd + 1 < nextLen ? prevNodes[prevEnd + 1] : null;
    const frag = document.createDocumentFragment();
    const nodes = new Array(nextLen);
    const disps = new Array(nextLen);
    for (let i = 0; i < start; i++) { nodes[i] = prevNodes[i]; disps[i] = prevDisposers[i]; }
    for (let i = start; i <= nextEnd; i++) {
      const r = createRowNode(nextItems[i]);
      nodes[i] = r.tr;
      disps[i] = r.dispose;
      frag.appendChild(r.tr);
    }
    for (let i = nextEnd + 1, j = prevEnd + 1; i < nextLen; i++, j++) { nodes[i] = prevNodes[j]; disps[i] = prevDisposers[j]; }
    tbody.insertBefore(frag, ref);
    prevItems = nextItems;
    prevNodes = nodes;
    prevDisposers = disps;
    return;
  }

  // Pure remove fast path
  if (start > nextEnd) {
    for (let i = start; i <= prevEnd; i++) {
      prevDisposers[i]();
      prevNodes[i].remove();
    }
    const nodes = new Array(nextLen);
    const disps = new Array(nextLen);
    for (let i = 0; i < start; i++) { nodes[i] = prevNodes[i]; disps[i] = prevDisposers[i]; }
    for (let i = nextEnd + 1, j = prevEnd + 1; i < nextLen; i++, j++) { nodes[i] = prevNodes[j]; disps[i] = prevDisposers[j]; }
    prevItems = nextItems;
    prevNodes = nodes;
    prevDisposers = disps;
    return;
  }

  // Swap / general keyed diff
  const nodes = new Array(nextLen);
  const disps = new Array(nextLen);
  for (let i = 0; i < start; i++) { nodes[i] = prevNodes[i]; disps[i] = prevDisposers[i]; }
  for (let i = nextEnd + 1, j = prevEnd + 1; i < nextLen; i++, j++) { nodes[i] = prevNodes[j]; disps[i] = prevDisposers[j]; }

  if (prevEnd > start && nextEnd === prevEnd && prevItems[start] === nextItems[nextEnd] && prevItems[prevEnd] === nextItems[start]) {
    // Exact 2-element swap at ends of dirty window (covers swap_rows_1000: row 1 <-> row 998!)
    let innerSame = true;
    for (let i = start + 1; i < prevEnd; i++) {
      if (prevItems[i] !== nextItems[i]) { innerSame = false; break; }
    }
    if (innerSame) {
      for (let i = start + 1; i < prevEnd; i++) { nodes[i] = prevNodes[i]; disps[i] = prevDisposers[i]; }
      nodes[start] = prevNodes[prevEnd];
      disps[start] = prevDisposers[prevEnd];
      nodes[nextEnd] = prevNodes[start];
      disps[nextEnd] = prevDisposers[start];
      const afterStart = prevNodes[start].nextSibling;
      const afterEnd = prevNodes[prevEnd].nextSibling;
      tbody.insertBefore(prevNodes[prevEnd], afterStart);
      tbody.insertBefore(prevNodes[start], afterEnd);
      prevItems = nextItems;
      prevNodes = nodes;
      prevDisposers = disps;
      return;
    }
  }

  const oldMap = new Map();
  for (let i = start; i <= prevEnd; i++) oldMap.set(prevItems[i], i);
  const used = new Uint8Array(prevEnd - start + 1);
  let ref = nextEnd + 1 < nextLen ? nodes[nextEnd + 1] : null;
  for (let i = nextEnd; i >= start; i--) {
    const it = nextItems[i];
    const oldIdx = oldMap.get(it);
    if (oldIdx !== undefined) {
      used[oldIdx - start] = 1;
      nodes[i] = prevNodes[oldIdx];
      disps[i] = prevDisposers[oldIdx];
      if (nodes[i].nextSibling !== ref) tbody.insertBefore(nodes[i], ref);
    } else {
      const r = createRowNode(it);
      nodes[i] = r.tr;
      disps[i] = r.dispose;
      tbody.insertBefore(r.tr, ref);
    }
    ref = nodes[i];
  }
  for (let i = start; i <= prevEnd; i++) {
    if (!used[i - start]) {
      prevDisposers[i]();
      prevNodes[i].remove();
    }
  }
  prevItems = nextItems;
  prevNodes = nodes;
  prevDisposers = disps;
});

tbody.addEventListener("click", (e) => {
  let el = e.target;
  while (el && el !== tbody) {
    if (el.__act === 1) {
      setSelected(el.parentNode.parentNode.__id);
      return;
    }
    if (el.__act === 2) {
      const id = el.parentNode.parentNode.__id;
      setData((d) => {
        const idx = d.findIndex((r) => r.id === id);
        if (idx < 0) return d;
        const copy = d.slice();
        copy.splice(idx, 1);
        return copy;
      });
      if (selected() === id) setSelected(0);
      return;
    }
    el = el.parentNode;
  }
});

// Drag handler matching bindGestureDrag semantics
let pId = null, startX = 0, lastDx = 0;
dragCard.addEventListener("pointerdown", (e) => { pId = e.pointerId; startX = e.clientX; lastDx = 0; });
dragCard.addEventListener("pointermove", (e) => {
  if (e.pointerId !== pId) return;
  lastDx = (e.clientX - startX) | 0;
  dragCard.style.setProperty("--drag-x", lastDx + "px");
});
dragCard.addEventListener("pointerup", (e) => {
  if (e.pointerId !== pId) return;
  pId = null;
  setDragX((x) => Math.max(-500, Math.min(500, x + lastDx)));
});

window.__impl = {
  create(count) {
    setSelected(0);
    setData(buildData(count));
  },
  append(count) {
    setData((d) => d.concat(buildData(count)));
  },
  update10th() {
    const d = data();
    for (let i = 0; i < d.length; i += 10) {
      d[i].setLabel((l) => l + " !!!");
    }
  },
  selectByRowIndex(idx) {
    tbody.children[idx].children[1].firstChild.click();
  },
  swapRows() {
    setData((d) => {
      if (d.length <= 998) return d;
      const copy = d.slice();
      const tmp = copy[1];
      copy[1] = copy[998];
      copy[998] = tmp;
      return copy;
    });
  },
  removeByRowIndex(idx) {
    tbody.children[idx].children[2].firstChild.click();
  },
  clear() {
    setSelected(0);
    setData([]);
  },
};
</script>
<script type="module">${SHARED_BENCH_DRIVER_JS}</script>
</body>
</html>`;
}

type ImplKey = "taut" | "solid" | "vanilla";

const TABLE_WORKLOADS = [
  "create_1000",
  "replace_1000",
  "partial_update_10th",
  "select_10000",
  "swap_rows_1000",
  "remove_row_1000",
  "append_1000",
  "clear_1000",
] as const;

type TableWorkload = (typeof TABLE_WORKLOADS)[number];

async function getHeapUsedMb(browser: CdpBrowser): Promise<number> {
  try {
    await browser.send("HeapProfiler.collectGarbage");
  } catch {}
  const res = await browser.send<{ metrics: Array<{ name: string; value: number }> }>("Performance.getMetrics");
  const entry = (res.metrics || []).find((m) => m.name === "JSHeapUsedSize");
  return entry ? entry.value / (1024 * 1024) : 0;
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const root = mkTmp("taut_g3_bench_");
  console.log(
    `=== Gate 3 Real-Chromium js-framework-benchmark + 60 Hz Drag Suite (${engine}, runs=${MEASURED_RUNS}, strict=${STRICT_GATE3}, bin=${bin}) ===`,
  );

  // 1. Compile genuine `.tt` benchmark app via `tautc build --spa --opt --no-sourcemap`
  const appDir = join(root, "bench_app");
  const distDir = join(appDir, "dist");
  writeFiles(appDir, {
    "taut.toml": `[package]\nname = "bench_table_app"\nversion = "0.1.0"\n`,
    "src/BenchSuite/TableApp.tt": TAUT_BENCH_SOURCE,
  });

  const chk = runBin(bin, ["check"], appDir);
  check(chk.status === 0, `Bench Taut app check failed:\n${chk.stdout}\n${chk.stderr}`);
  const bld = runBin(bin, ["build", "--spa", "--opt", "--no-sourcemap", "--out", distDir, "--json"], appDir);
  check(bld.status === 0, `Bench Taut app build --spa --opt failed:\n${bld.stdout}\n${bld.stderr}`);

  // Verify 0 B React & measure compiled SPA size
  let tautRawBytes = 0;
  let tautGz9Bytes = 0;
  const chunks: Buffer[] = [];
  for (const mjs of walkMjsFiles(distDir)) {
    const buf = readFileSync(mjs);
    const txt = buf.toString("utf8");
    check(!/from\s+["']react["']/.test(txt) && !txt.includes("renderToReact"), `Bench dist ${mjs} must contain 0 B React`);
    tautRawBytes += buf.byteLength;
    chunks.push(buf);
  }
  tautGz9Bytes = chunks.length > 0 ? gzipSync(Buffer.concat(chunks), { level: 9 }).byteLength : 0;
  console.log(`  Compiled Taut Bench App: raw=${tautRawBytes} B, combinedGz9=${tautGz9Bytes} B (0 B React)`);

  // 2. Launch Real Headless Chromium CDP & Run All 9 Workloads Across All 3 Implementations
  const browser = await CdpBrowser.launch();
  const browserPid = browser.pid;
  await browser.send("Performance.enable");
  try {
    await browser.send("HeapProfiler.enable");
  } catch {}

  const server = await startTestServer(
    {
      "/taut-dist/": distDir,
      "/rt/": STD_RT_DIR,
    },
    async (req, res) => {
      if (req.url === "/bench/taut.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(buildTautPageHtml());
        return true;
      }
      if (req.url === "/bench/solid.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(buildSolidStylePageHtml());
        return true;
      }
      if (req.url === "/bench/vanilla.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(buildVanillaPageHtml());
        return true;
      }
      return false;
    },
  );

  const results: Record<ImplKey, Record<TableWorkload, number[]>> = {
    taut: {} as Record<TableWorkload, number[]>,
    solid: {} as Record<TableWorkload, number[]>,
    vanilla: {} as Record<TableWorkload, number[]>,
  };
  const dragResults: Record<
    ImplKey,
    {
      medianMs: number;
      p95Ms: number;
      p99Ms: number;
      maxMs: number;
      under16_7: number;
      total: number;
      pctUnder16_7: number;
      lastVar: string;
      finalReadout: string;
    }
  > = {} as any;
  const heapMb: Record<ImplKey, { idle: number; peak10k: number; afterClear: number }> = {} as any;
  let select10kProbe: { rowsEvaluated: number; domAttrWrites: number; selectionCorrect: boolean } = {
    rowsEvaluated: -1,
    domAttrWrites: -1,
    selectionCorrect: false,
  };

  try {
    const impls: ImplKey[] = ["taut", "solid", "vanilla"];

    for (const impl of impls) {
      browser.clearErrors();
      await browser.navigate(`${server.url}/bench/${impl}.html`);
      const initErr = await browser.evaluate<string | null>(`(async () => {
        for (let i = 0; i < 60 && (!window.__impl || !window.__benchDriver); i++) {
          await new Promise(r => setTimeout(r, 20));
        }
        if (!window.__impl || !window.__benchDriver) {
          return "missing impl=" + Boolean(window.__impl) + " driver=" + Boolean(window.__benchDriver);
        }
        return null;
      })()`);
      if (initErr) {
        throw new Error(`[${impl}] Bench page failed to initialize (${initErr}). Browser errors: ${browser.getErrors().join(" | ")}`);
      }

      // Correctness check before timing
      const corr = await browser.evaluate<{ ok: boolean; sample: unknown }>(`window.__benchDriver.verifyCorrectness()`);
      check(corr.ok === true, `[${impl}] DOM correctness check failed: ${JSON.stringify(corr)}`);

      const idleHeap = await getHeapUsedMb(browser);

      // Run all 8 table workloads
      for (const wl of TABLE_WORKLOADS) {
        const samples = await browser.evaluate<number[]>(
          `window.__benchDriver.runWorkload(${JSON.stringify(wl)}, ${WARMUP_RUNS}, ${MEASURED_RUNS})`,
        );
        check(
          Array.isArray(samples) && samples.length === MEASURED_RUNS,
          `[${impl}] ${wl} expected ${MEASURED_RUNS} samples, got ${samples?.length}`,
        );
        results[impl][wl] = samples;
      }

      // Measure 10,000-row live heap footprint via CDP Performance.getMetrics JSHeapUsedSize
      await browser.evaluate(`(async () => {
        window.__impl.clear();
        window.__impl.create(10000);
        await new Promise(r => requestAnimationFrame(r));
      })()`);
      const peak10kHeap = await getHeapUsedMb(browser);

      await browser.evaluate(`(async () => {
        window.__impl.clear();
        await new Promise(r => requestAnimationFrame(r));
      })()`);
      const afterClearHeap = await getHeapUsedMb(browser);
      heapMb[impl] = {
        idle: Number(idleHeap.toFixed(2)),
        peak10k: Number(peak10kHeap.toFixed(2)),
        afterClear: Number(afterClearHeap.toFixed(2)),
      };

      // Run Workload 9: 60 Hz Gesture.drag over 120 pointermove events
      const dragRaw = await browser.evaluate<{
        frameCount: number;
        frameDurations: number[];
        lastVar: string;
        finalReadout: string;
      }>(`window.__benchDriver.runDrag60Hz(120)`);
      const under = dragRaw.frameDurations.filter((d) => d <= 16.7).length;
      const pct = (under / dragRaw.frameDurations.length) * 100;
      dragResults[impl] = {
        medianMs: Number(median(dragRaw.frameDurations).toFixed(3)),
        p95Ms: Number(percentile(dragRaw.frameDurations, 95).toFixed(3)),
        p99Ms: Number(percentile(dragRaw.frameDurations, 99).toFixed(3)),
        maxMs: Number(Math.max(...dragRaw.frameDurations).toFixed(3)),
        under16_7: under,
        total: dragRaw.frameDurations.length,
        pctUnder16_7: Number(pct.toFixed(2)),
        lastVar: dragRaw.lastVar,
        finalReadout: dragRaw.finalReadout,
      };
      check(
        dragRaw.lastVar === "240px" && dragRaw.finalReadout === "240",
        `[${impl}] drag_60hz_frames state mismatch: lastVar=${dragRaw.lastVar} finalReadout=${dragRaw.finalReadout}`,
      );

      check(browser.getErrors().length === 0, `[${impl}] browser errors: ${browser.getErrors().join(" | ")}`);
    }

    // Dedicated separate pass: instrument Taut `select_10000` row-patch count (0 overhead during timed runs!)
    browser.clearErrors();
    await browser.navigate(`${server.url}/bench/taut.html`);
    await browser.evaluate(`(async () => {
      for (let i = 0; i < 60 && (!window.__impl || !window.__benchDriver); i++) {
        await new Promise(r => setTimeout(r, 20));
      }
    })()`);
    select10kProbe = await browser.evaluate<{
      rowsEvaluated: number;
      domAttrWrites: number;
      selectionCorrect: boolean;
    }>(`window.__benchDriver.probeSelect10000Patches()`);
    check(select10kProbe.selectionCorrect === true, `Taut select_10000 probe selection check failed`);
    check(browser.getErrors().length === 0, `[taut-probe] browser errors: ${browser.getErrors().join(" | ")}`);
  } finally {
    await server.close();
    await browser.close();
    for (const d of temps) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {}
    }
  }

  // ===========================================================================
  // Compute Medians, Honest Ratios, Geometric Means & Format Markdown Table
  // ===========================================================================
  const workloadSummaries: Record<
    string,
    {
      tautMs: number;
      solidMs: number;
      vanillaMs: number;
      vsSolid: number;
      vsVanilla: number;
    }
  > = {};
  const ratiosVsSolid: number[] = [];
  const ratiosVsVanilla: number[] = [];

  for (const wl of TABLE_WORKLOADS) {
    const tMs = median(results.taut[wl]);
    const sMs = median(results.solid[wl]);
    const vMs = median(results.vanilla[wl]);
    const rSolid = sMs > 0 ? tMs / sMs : NaN;
    const rVanilla = vMs > 0 ? tMs / vMs : NaN;
    ratiosVsSolid.push(rSolid);
    ratiosVsVanilla.push(rVanilla);
    workloadSummaries[wl] = {
      tautMs: Number(tMs.toFixed(3)),
      solidMs: Number(sMs.toFixed(3)),
      vanillaMs: Number(vMs.toFixed(3)),
      vsSolid: Number(rSolid.toFixed(2)),
      vsVanilla: Number(rVanilla.toFixed(2)),
    };
  }

  const gmSolid = Number(geomean(ratiosVsSolid).toFixed(2));
  const gmVanilla = Number(geomean(ratiosVsVanilla).toFixed(2));

  // Always enforce 60 Hz drag frame budget (>= 99% <= 16.7 ms) on Taut!
  check(
    dragResults.taut.pctUnder16_7 >= 99.0,
    `drag_60hz_frames failed >= 99% <= 16.7 ms budget: ${dragResults.taut.pctUnder16_7}% (${dragResults.taut.under16_7}/${dragResults.taut.total}, max=${dragResults.taut.maxMs} ms)`,
  );

  // Under `--strict-gate3` (enabled in g3-gate once Tracks 1 & 2 merge!), assert hard RFC-0001 Gate 3 caps!
  if (STRICT_GATE3) {
    check(
      select10kProbe.rowsEvaluated <= 2,
      `[strict-gate3] select_10000 must patch <= 2 rows without re-evaluating unaffected rows, got rowsEvaluated=${select10kProbe.rowsEvaluated}`,
    );
    check(
      gmSolid <= 1.15,
      `[strict-gate3] geometric-mean ratio vs Solid-style (${gmSolid}x) exceeded <= 1.15x cap`,
    );
    check(
      gmVanilla <= 1.50,
      `[strict-gate3] geometric-mean ratio vs Vanilla DOM (${gmVanilla}x) exceeded <= 1.50x cap`,
    );
  }

  const zombies = countZombieZ3();
  const orphanChrome = countChromiumByPid(browserPid);
  check(zombies === 0, `Expected 0 zombie Z3 processes, found ${zombies}`);
  check(orphanChrome === 0, `Expected 0 orphan Chromium processes, found ${orphanChrome}`);

  // Print Markdown Benchmark Table
  console.log("");
  console.log(`### Gate 3 Real-Chromium Benchmark Table (${engine}, median of ${MEASURED_RUNS} runs)`);
  console.log("");
  console.log("| Workload | Taut (ms) | Solid-Style (ms) | Vanilla DOM (ms) | Taut / Solid | Taut / Vanilla |");
  console.log("|---|---:|---:|---:|---:|---:|");
  for (const wl of TABLE_WORKLOADS) {
    const w = workloadSummaries[wl];
    console.log(
      `| \`${wl}\` | ${w.tautMs.toFixed(2)} | ${w.solidMs.toFixed(2)} | ${w.vanillaMs.toFixed(2)} | ${w.vsSolid.toFixed(2)}x | ${w.vsVanilla.toFixed(2)}x |`,
    );
  }
  console.log(
    `| **Geometric Mean (8 table ops)** | — | — | — | **${gmSolid.toFixed(2)}x** | **${gmVanilla.toFixed(2)}x** |`,
  );
  console.log(
    `| \`drag_60hz_frames\` (120 frames, median / p99) | ${dragResults.taut.medianMs.toFixed(2)} / ${dragResults.taut.p99Ms.toFixed(2)} (${dragResults.taut.pctUnder16_7}% <=16.7ms) | ${dragResults.solid.medianMs.toFixed(2)} / ${dragResults.solid.p99Ms.toFixed(2)} | ${dragResults.vanilla.medianMs.toFixed(2)} / ${dragResults.vanilla.p99Ms.toFixed(2)} | — | — |`,
  );
  console.log("");
  console.log(
    `- \`select_10000\` Taut instrumentation: \`rowsEvaluated=${select10kProbe.rowsEvaluated}\`, \`domAttrWrites=${select10kProbe.domAttrWrites}\` (Gate 3 target: \`<= 2\`)`,
  );
  console.log(
    `- CDP \`JSHeapUsedSize\` (MB) — Taut: idle=${heapMb.taut.idle} / 10k=${heapMb.taut.peak10k} / clear=${heapMb.taut.afterClear} | ` +
      `Solid: idle=${heapMb.solid.idle} / 10k=${heapMb.solid.peak10k} / clear=${heapMb.solid.afterClear} | ` +
      `Vanilla: idle=${heapMb.vanilla.idle} / 10k=${heapMb.vanilla.peak10k} / clear=${heapMb.vanilla.afterClear}`,
  );
  console.log("");

  const summary = {
    status: failed === 0 ? "PASS" : "FAIL",
    engine,
    strictGate3: STRICT_GATE3,
    runs: MEASURED_RUNS,
    checks: passed,
    failed,
    tautBundle: { rawBytes: tautRawBytes, combinedGz9Bytes: tautGz9Bytes, reactBytes: 0 },
    workloads: workloadSummaries,
    geomean: { vsSolid: gmSolid, vsVanilla: gmVanilla },
    select10000: select10kProbe,
    drag60hz: dragResults,
    heapMb,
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
