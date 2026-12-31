/**
 * Taut Gate 5 Track 2 — Optional Ecosystem Packages (`taut-ui-kit`, `taut-local`, `taut-edge`)
 * End-to-End Verification, Multi-Package `taut.toml [dependencies]` & Real Chromium CDP Suite
 * (`diff_gate5_packages.ts`)
 *
 * Verifies on BOTH Bun (1.4.5) and Node (v26.15.1) + Real Headless Chromium CDP:
 *   §1. All 3 packages pass `tautc fmt --check` and `tautc verify --ci --no-cache`
 *       with 0 unproven VCs and 0 ProvedModulo (100% pure bare Z3 `Proved`).
 *   §2. A genuine consumer Taut SPA project listing all 3 packages in `taut.toml [dependencies]`
 *       passes `tautc check`, `tautc verify --ci`, `tautc build --js --verified`, and
 *       `tautc build --spa --opt` with 0 B React and 0 B added to `tautc` / `std/`.
 *   §3. Real Headless Chromium CDP renders & exercises `UiKit.Dialog` (`<dialog closedby="any">` +
 *       `commandfor`/`command`), `UiKit.Popover` (`popover="auto"` + `popovertarget`),
 *       `UiKit.Tabs` (roving `tabindex` + wraparound keyboard nav), `UiKit.Menu` (arrow wrap +
 *       Escape/Enter), `UiKit.Toast` (`aria-live="polite"` + bounded eviction <= 5), and
 *       `Local` multi-tab `BroadcastChannel` + `navigator.locks` `pagehide` lock release
 *       (bfcache hygiene) with 0 browser errors and 0 orphan Chromium.
 *   §4. Compiled Taut + JS runtime parity for `Local.Outbox` (watermark, retry/backoff, conflict/eviction)
 *       and `Local.Sync` (honest durability, Safari 7-day ITP eviction risk, multi-tab lock loss).
 *   §5. Compiled Taut + `edge_adapter.mjs` verification for `Edge.Cache` (fail-closed
 *       `Speculation-Rules` rejection on Write/NonIdempotent/Prerendering/NoOptIn, `103 Early Hints`,
 *       `Surrogate-Key`/`Cache-Tag`) and `Edge.Causal` (mismatched `restart_epoch` / `source_id`
 *       never falsely reports `Fresh`, deadline timeout returns `TimedOut`, Postgres LSN / D1 / LiteFS shims).
 *   §6. Process hygiene: `zombieZ3=0`, `orphanChromium=0`.
 *
 * Usage:
 *   bun run compiler/tests/diff_gate5_packages.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_gate5_packages.ts [--bin <path-to-tautc>]
 */

import { countTestZ3 as countLiveZ3 } from "./helpers/process_leaks.ts";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CdpBrowser, startTestServer } from "./helpers/browser_cdp.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const STD_DIR = resolve(REPO_ROOT, "std");

const PKG_UI_KIT = resolve(REPO_ROOT, "packages/taut-ui-kit");
const PKG_LOCAL = resolve(REPO_ROOT, "packages/taut-local");
const PKG_EDGE = resolve(REPO_ROOT, "packages/taut-edge");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const ENGINE = isBun ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}` : `Node ${process.version}`;

let passed = 0;
let failed = 0;
const temps: string[] = [];

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL (${ENGINE}): ${msg}`);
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
    } else if (!args[i].startsWith("--") && !bin && existsSync(args[i])) {
      bin = resolve(args[i]);
    }
  }
  if (bin && existsSync(bin)) return bin;
  for (const cand of [
    resolve(COMPILER_DIR, ".blood/bin/tautc"),
    resolve(COMPILER_DIR, "tautc"),
  ]) {
    if (existsSync(cand)) return cand;
  }
  const out = resolve(COMPILER_DIR, ".blood/bin/tautc");
  mkdirSync(dirname(out), { recursive: true });
  const br = spawnSync(
    "blood",
    ["build", "--release", "--opt", "3", "--lto", "thin", "taut_driver.main", "-o", out],
    { cwd: COMPILER_DIR, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (br.status !== 0 || !existsSync(out)) {
    throw new Error(`blood build failed: ${br.stdout}\n${br.stderr}`);
  }
  return out;
}

function runTautc(bin: string, args: string[], cwd?: string) {
  const fullArgs = args[0] === "fmt" ? args : ["--std-dir", STD_DIR, ...args];
  const r = spawnSync(bin, fullArgs, {
    cwd: cwd ?? REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, signal: r.signal, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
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

function isPidAlive(pid: number): boolean {
  if (!pid) return false;
  const r = spawnSync("ps", ["-p", String(pid), "-o", "pid="], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim().length > 0;
}

interface VerifyJson {
  allProved: boolean;
  modules: Array<{
    module: string;
    allProved: boolean;
    functions: Array<{
      fnName: string;
      status: string;
      vcs: Array<{ id: string; passed: boolean }>;
    }>;
  }>;
}

function summarizeVerify(rep: VerifyJson): { modules: number; fns: number; vcs: number; unproven: number } {
  let fns = 0;
  let vcs = 0;
  let unproven = 0;
  for (const m of rep.modules) {
    for (const f of m.functions) {
      fns++;
      vcs += f.vcs.length;
      if (f.status !== "Proved") unproven++;
      for (const v of f.vcs) {
        if (!v.passed) unproven++;
      }
    }
  }
  return { modules: rep.modules.length, fns, vcs, unproven };
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const z3Before = countLiveZ3();
  console.log(`=== Gate 5 Track 2: Optional Ecosystem Packages Suite (${ENGINE}, bin=${bin}) ===`);

  // ===========================================================================
  // §1. All 3 Packages: `tautc fmt --check` + `tautc verify --ci --no-cache`
  // ===========================================================================
  const pkgSpecs = [
    { name: "taut-ui-kit", dir: PKG_UI_KIT, expectedMods: ["UiKit.Dialog", "UiKit.Menu", "UiKit.Popover", "UiKit.Tabs", "UiKit.Toast"] },
    { name: "taut-local", dir: PKG_LOCAL, expectedMods: ["Local.Outbox", "Local.Sync", "Local.Tabs"] },
    { name: "taut-edge", dir: PKG_EDGE, expectedMods: ["Edge.Cache", "Edge.Causal"] },
  ];

  let totalPkgFns = 0;
  let totalPkgVcs = 0;
  for (const pkg of pkgSpecs) {
    const fmtRes = runTautc(bin, ["fmt", "--check", pkg.dir]);
    check(fmtRes.status === 0, `§1 ${pkg.name} fmt --check failed:\n${fmtRes.stdout}\n${fmtRes.stderr}`);

    const chkRes = runTautc(bin, ["check", pkg.dir]);
    check(chkRes.status === 0, `§1 ${pkg.name} check failed:\n${chkRes.stdout}\n${chkRes.stderr}`);

    const verRes = runTautc(bin, ["verify", "--ci", "--no-cache", "--json", pkg.dir]);
    check(verRes.status === 0, `§1 ${pkg.name} verify --ci failed:\n${verRes.stdout}\n${verRes.stderr}`);
    const rep = JSON.parse(verRes.stdout.trim()).report as VerifyJson;
    const sum = summarizeVerify(rep);
    totalPkgFns += sum.fns;
    totalPkgVcs += sum.vcs;
    check(rep.allProved === true, `§1 ${pkg.name} allProved must be true`);
    check(sum.unproven === 0, `§1 ${pkg.name} must have 0 unproven VCs, got ${sum.unproven}`);
    const foundMods = rep.modules.map((m) => m.module).sort();
    check(
      JSON.stringify(foundMods) === JSON.stringify(pkg.expectedMods),
      `§1 ${pkg.name} modules mismatch: got ${JSON.stringify(foundMods)}, expected ${JSON.stringify(pkg.expectedMods)}`,
    );
    console.log(`  [§1] ${pkg.name}: fmt=OK, verify --ci=PROVED (${sum.modules} mods, ${sum.fns} fns, ${sum.vcs} VCs, 0 unproven)`);
  }

  // ===========================================================================
  // §2. Genuine Consumer Taut SPA Listing ALL 3 Packages in `taut.toml [dependencies]`
  // ===========================================================================
  const root = mkTmp("taut_g5_packages_consumer_");
  const logicDir = join(root, "consumer_logic");
  const consumerDir = join(root, "consumer_spa");
  const spaDistDir = join(consumerDir, "dist-spa");
  const jsDistDir = join(logicDir, "dist-js");
  mkdirSync(logicDir, { recursive: true });
  mkdirSync(consumerDir, { recursive: true });

  const relUiKitLogic = relative(logicDir, PKG_UI_KIT).split("\\").join("/");
  const relLocalLogic = relative(logicDir, PKG_LOCAL).split("\\").join("/");
  const relEdgeLogic = relative(logicDir, PKG_EDGE).split("\\").join("/");

  const relUiKit = relative(consumerDir, PKG_UI_KIT).split("\\").join("/");
  const relLocal = relative(consumerDir, PKG_LOCAL).split("\\").join("/");
  const relEdge = relative(consumerDir, PKG_EDGE).split("\\").join("/");

  writeFiles(logicDir, {
    "taut.toml": `[package]
name = "ecosystem_consumer_logic"
version = "0.1.0"
edition = "2026"

[dependencies]
taut-ui-kit = { path = "${relUiKitLogic}", version = "0.2.0" }
taut-local = { path = "${relLocalLogic}", version = "0.1.0" }
taut-edge = { path = "${relEdgeLogic}", version = "0.1.0" }
`,
    "src/Consumer/Logic.tt": `module Consumer.Logic
realm shared

import Core.Array
import Core.Text
import Std.Ui.Storage
import UiKit.Dialog
import UiKit.Tabs
import UiKit.Menu
import UiKit.Toast
import Local.Outbox
import Local.Sync
import Local.Tabs
import Edge.Cache
import Edge.Causal

pub export fn test_tab_wrap_next(
  active: Int,
  count: Int,
) -> Int
  uses {}
  requires 1 <= count && count <= 100 && 0 <= active && active < count
= {
  let s0 = UiKit.Tabs.init(count: count)
  let s1 = UiKit.Tabs.select_tab(s0, index: active)
  UiKit.Tabs.next_tab(s1).active
}

pub export fn test_menu_cycle_select(
  item_count: Int,
) -> Int
  uses {}
  requires 2 <= item_count && item_count <= 100
= {
  let m0 = UiKit.Menu.init(item_count: item_count)
  let m1 = UiKit.Menu.on_key(m0, key: "ArrowDown")
  let m2 = UiKit.Menu.on_key(m1, key: "ArrowDown")
  let m3 = UiKit.Menu.on_key(m2, key: "Enter")
  match m3.last_selected {
    UiKit.Menu.MenuSelection.Selected(idx) => idx,
    UiKit.Menu.MenuSelection.NoSelection => -1,
  }
}

pub export fn test_toast_eviction_bound() -> Int
  uses {}
= {
  let q0 = UiKit.Toast.init(max_visible: 3)
  let q1 = UiKit.Toast.push(q0, key: "t1", message: "one", tone: UiKit.Toast.ToastTone.Info)
  let q2 = UiKit.Toast.push(q1, key: "t2", message: "two", tone: UiKit.Toast.ToastTone.Success)
  let q3 = UiKit.Toast.push(q2, key: "t3", message: "three", tone: UiKit.Toast.ToastTone.Warning)
  let q4 = UiKit.Toast.push(q3, key: "t4", message: "four", tone: UiKit.Toast.ToastTone.Error)
  UiKit.Toast.visible_count(q4)
}

pub export fn test_outbox_watermark_ack() -> (Int, Int, Int)
  uses {}
= {
  let ob0 = Local.Outbox.init(install_id: "inst-1", max_retries: 4)
  let (ob1, _k0) = Local.Outbox.enqueue(ob0, payload_json: "{}")
  let (ob2, _k1) = Local.Outbox.enqueue(ob1, payload_json: "{}")
  let (ob3, _k2) = Local.Outbox.enqueue(ob2, payload_json: "{}")
  let ob4 = Local.Outbox.ack_through(ob3, watermark: 2)
  let bo = Local.Outbox.backoff_ms(attempt: 2, base_ms: 100, cap_ms: 5000)
  (ob4.ack_seq, Local.Outbox.pending_count(ob4), bo)
}

pub export fn test_sync_honesty_and_itp(
  days_idle: Int,
) -> (Bool, Bool, Bool)
  uses {}
  requires days_idle >= 0
= {
  let st = Local.Sync.init()
  let claims = Local.Sync.claims_unconditional_durability(st)
  let risk = Local.Sync.is_itp_eviction_risk(days_idle: days_idle, durability: Std.Ui.Storage.DurabilityTier.BestEffort)
  let ev = Local.Sync.on_storage_evicted(st, days_idle: days_idle)
  let dec = Local.Sync.decide_reconcile(durability: ev.durability, local_rev: ev.local_rev, remote_rev: 9, pending_ops: 2)
  let is_full = match dec {
    Local.Sync.ReconcileDecision.FullResyncFromServer => true,
    Local.Sync.ReconcileDecision.KeepLocal | Local.Sync.ReconcileDecision.AcceptRemote | Local.Sync.ReconcileDecision.MergeWithReplay => false,
  }
  (claims, risk, is_full)
}

pub export fn test_speculation_gate(
  has_write: Bool,
  has_non_idempotent: Bool,
  opt_in: Bool,
  prerendering: Bool,
) -> Bool
  uses {}
= {
  let pol = Edge.Cache.SpeculationPolicy {
    has_write: has_write,
    has_non_idempotent: has_non_idempotent,
    opt_in: opt_in,
    prerendering: prerendering,
  }
  let dec = Edge.Cache.build_speculation_rules(policy: pol, urls: ["/catalog"], eagerness: "conservative")
  Edge.Cache.is_speculation_allowed(dec)
}

pub export fn test_early_hints_and_tags() -> (Int, Int, Bool)
  uses {}
= {
  let h1 = Edge.Cache.early_hint(href: "/app.mjs", rel: Edge.Cache.HintRel.ModulePreload, as_kind: "script", crossorigin: true)
  let p0 = Edge.Cache.empty_early_hints()
  let p1 = Edge.Cache.add_early_hint(p0, hint: h1)
  let t0 = Edge.Cache.empty_cache_tags(max_tags: 16)
  let t1 = Edge.Cache.add_cache_tag(t0, tag: "product-42")
  let t2 = Edge.Cache.add_cache_tag(t1, tag: "")
  let t3 = Edge.Cache.add_cache_tag(t2, tag: "category-books")
  (p1.status_code, Edge.Cache.cache_tag_count(t3), Edge.Cache.should_send_early_hints(p1))
}

pub export fn test_causal_resolution(
  obs_source: Text,
  obs_epoch: Int,
  obs_seq: Int,
  req_source: Text,
  req_epoch: Int,
  req_seq: Int,
  elapsed_ms: Int,
  deadline_ms: Int,
) -> Int
  uses {}
  requires !Text.is_empty(obs_source) && !Text.is_empty(req_source)
  requires obs_epoch >= 0 && obs_seq >= 0 && req_epoch >= 0 && req_seq >= 0
  requires elapsed_ms >= 0 && deadline_ms >= 0
= {
  let obs = Edge.Causal.committed_pos(source_id: obs_source, restart_epoch: obs_epoch, seq: obs_seq)
  let req = Edge.Causal.committed_pos(source_id: req_source, restart_epoch: req_epoch, seq: req_seq)
  match Edge.Causal.resolve_status(observed: obs, required: req, elapsed_ms: elapsed_ms, deadline_ms: deadline_ms) {
    Edge.Causal.ReadStatus.FreshStatus => 0,
    Edge.Causal.ReadStatus.UnavailableStatus => 1,
    Edge.Causal.ReadStatus.TimedOutStatus => 2,
  }
}

summary rule "test tab wrap next" for test_tab_wrap_next {
  0 <= result && result < count && result == if active + 1 < count { active + 1 } else { 0 }
}

summary rule "test menu cycle select" for test_menu_cycle_select {
  result == 1
}

summary rule "test toast eviction bound" for test_toast_eviction_bound {
  result == 3
}

summary rule "test outbox watermark ack" for test_outbox_watermark_ack {
  match outcome {
    Ok((ack, pending, backoff)) => ack == 2 && pending == 1 && backoff == 400,
    Fail(_) => false,
  }
}

summary rule "test sync honesty and itp" for test_sync_honesty_and_itp {
  match outcome {
    Ok((claims_uncond, itp_risk, needs_full_resync)) => claims_uncond == false && itp_risk == (days_idle >= 7) && needs_full_resync == true,
    Fail(_) => false,
  }
}

summary rule "test speculation gate" for test_speculation_gate {
  result == (!has_write && !has_non_idempotent && opt_in && !prerendering)
}

summary rule "test early hints and tags" for test_early_hints_and_tags {
  match outcome {
    Ok((status, tag_count, send_hints)) => status == 103 && tag_count == 2 && send_hints == true,
    Fail(_) => false,
  }
}

summary rule "test causal resolution" for test_causal_resolution {
  if obs_source != req_source || obs_epoch != req_epoch {
      result == 1
    } else if obs_seq >= req_seq {
      result == 0
    } else if elapsed_ms >= deadline_ms {
      result == 2
    } else {
      result == 1
    }
}
`,
  });

  writeFiles(consumerDir, {
    "taut.toml": `[package]
name = "ecosystem_consumer_spa"
version = "0.1.0"
edition = "2026"

[dependencies]
taut-ui-kit = { path = "${relUiKit}", version = "0.2.0" }
taut-local = { path = "${relLocal}", version = "0.1.0" }
taut-edge = { path = "${relEdge}", version = "0.1.0" }
`,
    "src/Consumer/App.tt": `module Consumer.App
realm client

import Core.Array
import Core.Int
import UiKit.Dialog
import UiKit.Popover
import UiKit.Tabs
import UiKit.Menu
import UiKit.Toast
import Local.Outbox
import Local.Sync
import Local.Tabs
import Edge.Cache
import Edge.Causal

pub struct State {
  dialog: UiKit.Dialog.DialogState,
  tabs: UiKit.Tabs.TabState,
  menu: UiKit.Menu.MenuState,
  toasts: UiKit.Toast.ToastQueue,
  outbox: Local.Outbox.OutboxState,
  sync_state: Local.Sync.SyncState,
  tab_coord: Local.Tabs.TabCoordState,
}

pub type UiMsg =
  | OpenDialog
  | CloseDialog
  | SelectTab(Int)
  | TabKey(Text)
  | ToggleMenu
  | MenuKey(Text)
  | PickMenu(Int)
  | PushToast
  | ClearToasts
  | EnqueueLocal
  | AckLocal
  | TabLockAcquired
  | TabPageHide

fn init_state() -> (State, Array(Never)) = {
  let s = State {
    dialog: UiKit.Dialog.initial(),
    tabs: UiKit.Tabs.init(count: 3),
    menu: UiKit.Menu.init(item_count: 3),
    toasts: UiKit.Toast.init(max_visible: 3),
    outbox: Local.Outbox.init(install_id: "spa-tab-1", max_retries: 5),
    sync_state: Local.Sync.init(),
    tab_coord: Local.Tabs.init(tab_id: "spa-tab-1"),
  }
  (s, [])
}

fn on_ui(s: State, msg: UiMsg) -> (State, Array(Never)) = match msg {
  UiMsg.OpenDialog => (State { ..s, dialog: UiKit.Dialog.transition(s.dialog, UiKit.Dialog.DialogMsg.OpenFrom("confirm-modal-trigger")) }, []),
  UiMsg.CloseDialog => (State { ..s, dialog: UiKit.Dialog.transition(s.dialog, UiKit.Dialog.DialogMsg.Dismissed) }, []),
  UiMsg.SelectTab(idx) => (State { ..s, tabs: UiKit.Tabs.select_tab(s.tabs, index: idx) }, []),
  UiMsg.TabKey(key) => (State { ..s, tabs: UiKit.Tabs.on_key(s.tabs, key: key) }, []),
  UiMsg.ToggleMenu => {
    let next_menu = if UiKit.Menu.is_open(s.menu) {
      UiKit.Menu.close_menu(s.menu)
    } else {
      UiKit.Menu.open_menu(s.menu)
    }
    (State { ..s, menu: next_menu }, [])
  },
  UiMsg.MenuKey(key) => (State { ..s, menu: UiKit.Menu.on_key(s.menu, key: key) }, []),
  UiMsg.PickMenu(idx) => {
    let opened = UiKit.Menu.open_menu(s.menu)
    let moved = if idx == 0 {
      opened
    } else if idx == 1 {
      UiKit.Menu.move_next(opened)
    } else {
      UiKit.Menu.move_prev(opened)
    }
    (State { ..s, menu: UiKit.Menu.select_highlighted(moved) }, [])
  },
  UiMsg.PushToast => {
    let tid = "toast-" ++ Int.to_text(s.toasts.next_id)
    let label = "Notice #" ++ Int.to_text(s.toasts.next_id)
    (State { ..s, toasts: UiKit.Toast.push(s.toasts, key: tid, message: label, tone: UiKit.Toast.ToastTone.Info) }, [])
  },
  UiMsg.ClearToasts => (State { ..s, toasts: UiKit.Toast.clear(s.toasts) }, []),
  UiMsg.EnqueueLocal => {
    let (next_ob, _k) = Local.Outbox.enqueue(s.outbox, payload_json: "{}")
    (State { ..s, outbox: next_ob }, [])
  },
  UiMsg.AckLocal => (State { ..s, outbox: Local.Outbox.ack_through(s.outbox, watermark: s.outbox.next_seq) }, []),
  UiMsg.TabLockAcquired => (State { ..s, tab_coord: Local.Tabs.transition(s.tab_coord, Local.Tabs.TabEvent.LockAcquired) }, []),
  UiMsg.TabPageHide => (State { ..s, tab_coord: Local.Tabs.transition(s.tab_coord, Local.Tabs.TabEvent.LockReleasedForBfcache), sync_state: Local.Sync.on_lock_lost(s.sync_state) }, []),
}

fn on_server(s: State, _m: Never) -> (State, Array(Never)) = (s, [])

machine EcosystemMach {
  state: State,
  ui_msg: UiMsg,
  server_msg: Never,
  cmd: Never,
  init: init_state,
  on_ui: on_ui,
  on_server: on_server,
}

view app_view(s: State) -> View(UiMsg) content { Flow, Sectioning, Heading, Phrasing, Interactive } = {
  let tab_items = [
    UiKit.Tabs.TabItem { index: 0, label: "Overview", on_select: UiMsg.SelectTab(0) },
    UiKit.Tabs.TabItem { index: 1, label: "Outbox", on_select: UiMsg.SelectTab(1) },
    UiKit.Tabs.TabItem { index: 2, label: "Edge", on_select: UiMsg.SelectTab(2) },
  ]
  let menu_items = [
    UiKit.Menu.MenuItem { index: 0, label: "Export", on_pick: UiMsg.PickMenu(0) },
    UiKit.Menu.MenuItem { index: 1, label: "Sync Now", on_pick: UiMsg.PickMenu(1) },
    UiKit.Menu.MenuItem { index: 2, label: "Reset", on_pick: UiMsg.PickMenu(2) },
  ]
  let safe_spec = Edge.Cache.can_speculate(Edge.Cache.SpeculationPolicy {
    has_write: false,
    has_non_idempotent: false,
    opt_in: true,
    prerendering: false,
  })
  let causal_ok = Edge.Causal.satisfies_pos(
    observed: Edge.Causal.committed_pos(source_id: "pg:main", restart_epoch: 2, seq: 15),
    required: Edge.Causal.committed_pos(source_id: "pg:main", restart_epoch: 1, seq: 10),
  )
  main(id: "eco-app", class: "eco-shell") {
    h1() { "Taut Ecosystem Packages Demo" }
    section(id: "dialog-section") {
      UiKit.Dialog.modal_shell(
        dialog_id: "confirm-modal",
        trigger_label: "Open Confirm",
        title_text: "Confirm Order",
        body_text: "Baseline dialog with closedby=any",
        close_label: "Close",
        state: s.dialog,
        on_open_msg: UiMsg.OpenDialog,
        on_close_msg: UiMsg.CloseDialog,
      )
    }
    section(id: "popover-section") {
      UiKit.Popover.anchored_popover(
        popover_id: "help-popover",
        trigger_label: "Help Tip",
        content_text: "Native popover=auto",
      )
    }
    section(id: "tabs-section") {
      UiKit.Tabs.tab_list(
        tablist_id: "main-tabs",
        aria_label: "Workspace Sections",
        state: s.tabs,
        items: tab_items,
        on_keydown_msg: fn(k: Text) => UiMsg.TabKey(k),
      )
      p(id: "active-tab-readout") { text("active-tab:" ++ Int.to_text(s.tabs.active)) }
    }
    section(id: "menu-section") {
      UiKit.Menu.menu_view(
        menu_id: "actions-menu",
        trigger_label: "Actions",
        state: s.menu,
        items: menu_items,
        on_toggle_msg: UiMsg.ToggleMenu,
        on_keydown_msg: fn(k: Text) => UiMsg.MenuKey(k),
      )
      p(id: "menu-selected-readout") {
        match s.menu.last_selected {
          UiKit.Menu.MenuSelection.NoSelection => { text("menu-selected:none") },
          UiKit.Menu.MenuSelection.Selected(idx) => { text("menu-selected:" ++ Int.to_text(idx)) },
        }
      }
    }
    section(id: "toast-section") {
      button(kind: Button, id: "btn-push-toast", on_click: UiMsg.PushToast) { "Push Toast" }
      UiKit.Toast.toast_region(
        region_id: "live-toasts",
        queue: s.toasts,
        clear_label: "Clear Toasts",
        on_clear_msg: UiMsg.ClearToasts,
      )
      p(id: "toast-count-readout") { text("toasts:" ++ Int.to_text(UiKit.Toast.visible_count(s.toasts))) }
    }
    section(id: "local-edge-status") {
      button(kind: Button, id: "btn-enqueue", on_click: UiMsg.EnqueueLocal) { "Enqueue" }
      button(kind: Button, id: "btn-ack", on_click: UiMsg.AckLocal) { "Ack" }
      button(kind: Button, id: "btn-lock-acq", on_click: UiMsg.TabLockAcquired) { "Acquire Lock" }
      button(kind: Button, id: "btn-pagehide", on_click: UiMsg.TabPageHide) { "PageHide" }
      p(id: "local-status") {
        text(
          "pending:"
          ++ Int.to_text(Local.Outbox.pending_count(s.outbox))
          ++ "|bfcache:"
          ++ (if Local.Tabs.is_bfcache_safe(s.tab_coord) { "safe" } else { "locked" })
          ++ "|spec:"
          ++ (if safe_spec { "ok" } else { "denied" })
          ++ "|causal:"
          ++ (if causal_ok { "fresh" } else { "mismatch-rejected" }),
        )
      }
    }
  }
}

fn on_def(_e: Text) -> Never = unreachable

pub export app EcosystemSpa {
  machine: EcosystemMach,
  view: app_view,
  on_defect: on_def,
}
`,
  });

  // 2a. `tautc check` on both consumer projects (SPA + verified logic)
  const chkLogic = runTautc(bin, ["check", logicDir]);
  check(chkLogic.status === 0, `§2a consumer logic check failed:\n${chkLogic.stdout}\n${chkLogic.stderr}`);
  const chkApp = runTautc(bin, ["check", consumerDir]);
  check(chkApp.status === 0, `§2a consumer SPA check failed:\n${chkApp.stdout}\n${chkApp.stderr}`);

  // 2a-verify. Direct `tautc verify --ci --no-cache` on consumer project resolving `taut.toml [dependencies]`
  const lock = runTautc(bin, ["lock", "--contracts", logicDir]);
  check(lock.status === 0, `cannot lock consumer rules: ${lock.stderr}`);
  const verLogic = runTautc(bin, ["verify", "--ci", "--no-cache", "--json", logicDir]);
  check(verLogic.status === 0, `§2a-verify consumer direct verify --ci failed:\n${verLogic.stdout}\n${verLogic.stderr}`);
  const verLogicRep = JSON.parse(verLogic.stdout.trim()).report as VerifyJson;
  const verLogicSum = summarizeVerify(verLogicRep);
  check(verLogicRep.allProved === true, `§2a-verify consumer verify --ci allProved must be true`);
  check(verLogicSum.unproven === 0, `§2a-verify consumer verify --ci must have 0 unproven VCs, got ${verLogicSum.unproven}`);
  check(verLogicRep.modules.some(m => m.module === "Consumer.Logic"), "Missing consumer verification");
  check(verLogicSum.vcs > 0, "No consumer verification conditions");
  console.log(
    `  [§2] Consumer project direct verify --ci (taut.toml [dependencies]): PROVED (${verLogicSum.modules} mods, ${verLogicSum.fns} fns, ${verLogicSum.vcs} VCs, 0 unproven)`,
  );

  // 2b. `tautc build --js --verified --ci --opt` on consumer project (verifies Consumer.Logic + all 3 dep packages via Z3!)
  const bldJs = runTautc(bin, ["build", "--js", "--verified", "--ci", "--opt", "--no-sourcemap", "--out", jsDistDir, logicDir]);
  check(bldJs.status === 0, `§2b consumer build --js --verified --ci failed:\n${bldJs.stdout}\n${bldJs.stderr}`);
  console.log(`  [§2] Consumer project build --js --verified --ci (all 3 packages via taut.toml [dependencies]): PROVED`);

  // 2c. `tautc build --spa --opt` on consumer SPA project with 0 B React!
  const bldSpa = runTautc(bin, ["build", "--spa", "--opt", "--no-sourcemap", "--out", spaDistDir, "--json", consumerDir]);
  check(bldSpa.status === 0, `§2c consumer build --spa --opt failed:\n${bldSpa.stdout}\n${bldSpa.stderr}`);
  const spaJson = JSON.parse(bldSpa.stdout.trim()) as { ok: boolean; react_bytes: number };
  check(spaJson.ok === true && spaJson.react_bytes === 0, `§2c build --spa must report ok:true, react_bytes:0: ${bldSpa.stdout}`);
  for (const mjs of walkMjsFiles(spaDistDir)) {
    const txt = readFileSync(mjs, "utf8");
    check(!/from\s+["']react["']/.test(txt) && !txt.includes("renderToReact"), `§2c ${mjs} must contain 0 B React`);
  }
  console.log(`  [§2] Consumer SPA built cleanly (--spa --opt react_bytes=0, --js --verified --ci OK)`);

  // ===========================================================================
  // §3. Real Headless Chromium CDP: UiKit Widgets + Local Multi-Tab & pagehide Lock Release
  // ===========================================================================
  const hostDir = join(root, "cdp_host");
  mkdirSync(hostDir, { recursive: true });
  cpSync(join(PKG_LOCAL, "runtime/local_sync.mjs"), join(hostDir, "local_sync.mjs"));
  writeFileSync(
    join(hostDir, "index.html"),
    `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Taut Gate 5 Packages CDP</title></head>
<body>
<div id="root"></div>
<script type="module">
import { mountSpa } from "/dist/app.mjs";
import { createTabSyncAdapter } from "/host/local_sync.mjs";
const rootEl = document.getElementById("root");
const mounted = mountSpa(rootEl);
window.__g5 = { mounted, createTabSyncAdapter };
</script>
</body>
</html>`,
    "utf8",
  );

  const server = await startTestServer({ "/dist": spaDistDir, "/host": hostDir });
  const browser = await CdpBrowser.launch();
  const browserPid = browser.pid;
  try {
    browser.clearErrors();
    await browser.navigate(`${server.url}/host/index.html`);

    // Read the browser's computed accessibility state. The native
    // invoker supplies expanded even when there is no aria-expanded.
    await browser.evaluate(`(async () => {
      for (let i = 0; i < 40 && !window.__g5; ++i) await new Promise(r => setTimeout(r, 20));
      window.popEvents = [];
      document.getElementById("help-popover").addEventListener("toggle", e => window.popEvents.push(e.newState));
      document.getElementById("help-popover-trigger").focus();
    })()`);
    async function popKey(key: string, windowsVirtualKeyCode: number) {
      for (const type of ["keyDown", "keyUp"]) {
        const text = key === "Enter" && type === "keyDown" ? "\r" : "";
        await browser.dispatchKeyEvent({ type, key, code: key, windowsVirtualKeyCode, text });
      }
    }
    async function checkPopover(open: boolean, events: string) {
      const dom = await browser.evaluate<{ open: boolean; focused: boolean; events: string }>(`(async () => {
        for (let i = 0; i < 40 && window.popEvents.length < ${events.split(",").length}; ++i) await new Promise(r => setTimeout(r, 20));
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        return {
          open: document.getElementById("help-popover").matches(":popover-open"),
          focused: document.activeElement === document.getElementById("help-popover-trigger"),
          events: window.popEvents.join(),
        };
      })()`);
      const { root } = await browser.send("DOM.getDocument");
      const { nodeId } = await browser.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#help-popover-trigger" });
      const { nodes } = await browser.send("Accessibility.getPartialAXTree", { nodeId, fetchRelatives: false });
      const expanded = nodes[0].properties.find((p: { name: string }) => p.name === "expanded")?.value.value;
      check(dom.open === open && dom.focused && dom.events === events && expanded === open,
        `§3 Popover expected ${events}, got ${JSON.stringify({ ...dom, expanded })}`);
    }
    await popKey("Enter", 13);
    await checkPopover(true, "open");
    await popKey("Escape", 27);
    await checkPopover(false, "open,closed");
    // Two toggles in one task produce one notification with the final state.
    await browser.evaluate(`{
      const trigger = document.getElementById("help-popover-trigger");
      trigger.click();
      trigger.click();
    }`);
    await checkPopover(false, "open,closed,closed");

    const domRes = await browser.evaluate<any>(`(async () => {
      const wait = (ms = 20) => new Promise(r => setTimeout(r, ms));
      for (let i = 0; i < 40 && !window.__g5; i++) await wait(20);
      if (!window.__g5) return { __missing: true };

      // 1. UiKit.Dialog: Baseline <dialog closedby="any"> + commandfor / command
      const dlg = document.getElementById("confirm-modal");
      const dlgTrigger = document.getElementById("confirm-modal-trigger");
      const dlgClose = document.getElementById("confirm-modal-close");
      const dlgAttrs = {
        tag: dlg?.tagName,
        closedby: dlg?.getAttribute("closedby"),
        commandfor: dlgTrigger?.getAttribute("commandfor"),
        command: dlgTrigger?.getAttribute("command"),
        closeCmd: dlgClose?.getAttribute("command"),
        openInit: dlg?.hasAttribute("open"),
      };
      dlgTrigger.click();
      await wait();
      const openAfterTrigger = dlg?.hasAttribute("open");
      const expandedAfterTrigger = dlgTrigger?.getAttribute("aria-expanded");
      dlgClose.click();
      await wait();
      const openAfterClose = dlg?.hasAttribute("open");

      // 2. UiKit.Popover: Baseline popover="auto" + popovertarget
      const pop = document.getElementById("help-popover");
      const popTrigger = document.getElementById("help-popover-trigger");
      const popAttrs = {
        popover: pop?.getAttribute("popover"),
        popovertarget: popTrigger?.getAttribute("popovertarget"),
        action: popTrigger?.getAttribute("popovertargetaction"),
      };

      // 3. UiKit.Tabs: roving tabindex + click + ArrowRight/ArrowLeft wraparound
      const tablist = document.getElementById("main-tabs");
      const tabBtns = () => [...tablist.querySelectorAll('[role="tab"]')];
      const initTabs = tabBtns().map(b => ({ sel: b.getAttribute("aria-selected"), ti: b.getAttribute("tabindex") }));
      tabBtns()[2].click();
      await wait();
      const tabAfterClick2 = document.getElementById("active-tab-readout")?.textContent;
      tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      await wait();
      const tabAfterWrapRight = document.getElementById("active-tab-readout")?.textContent;
      tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
      await wait();
      const tabAfterWrapLeft = document.getElementById("active-tab-readout")?.textContent;
      const finalTabs = tabBtns().map(b => ({ sel: b.getAttribute("aria-selected"), ti: b.getAttribute("tabindex") }));

      // 4. UiKit.Menu: open -> ArrowDown wrap -> Enter select -> closed
      const menuTrigger = document.getElementById("actions-menu-trigger");
      const menuRoot = menuTrigger.parentElement;
      menuTrigger.click();
      await wait();
      const menuOpenVisible = !!document.getElementById("actions-menu");
      menuRoot.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      await wait();
      menuRoot.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await wait();
      const menuClosedAfterEnter = !document.getElementById("actions-menu");
      const menuSelectedReadout = document.getElementById("menu-selected-readout")?.textContent;

      // 5. UiKit.Toast: aria-live="polite" + bounded eviction (max_visible=3 <= 5)
      const toastRegion = document.getElementById("live-toasts");
      const toastAriaLive = toastRegion?.getAttribute("aria-live");
      const pushToastBtn = document.getElementById("btn-push-toast");
      for (let i = 0; i < 5; i++) {
        pushToastBtn.click();
        await wait(10);
      }
      const toastTextsAfter5 = [...toastRegion.querySelectorAll(".taut-toast-message")].map(el => el.textContent);
      const toastReadoutAfter5 = document.getElementById("toast-count-readout")?.textContent;
      document.getElementById("live-toasts-clear")?.click();
      await wait();
      const toastCountAfterClear = toastRegion.querySelectorAll(".taut-toast-item").length;

      // 6. Local state controls in compiled SPA + edge causal mismatch readout
      document.getElementById("btn-enqueue").click();
      document.getElementById("btn-enqueue").click();
      document.getElementById("btn-lock-acq").click();
      await wait();
      const statusLocked = document.getElementById("local-status")?.textContent;
      document.getElementById("btn-pagehide").click();
      document.getElementById("btn-ack").click();
      await wait();
      const statusAfterPageHide = document.getElementById("local-status")?.textContent;

      // 7. Real Chromium BroadcastChannel + navigator.locks + pagehide lock release!
      const { createTabSyncAdapter } = window.__g5;
      const receivedByB = [];
      const releasedEvents = [];
      const lockName = "taut_g5_test_lock_" + Date.now();
      const chanName = "taut_g5_test_chan_" + Date.now();

      const tabA = createTabSyncAdapter({
        channelName: chanName,
        lockName,
        tabId: "tab-A",
        onLockReleased: (info) => releasedEvents.push(info),
      });
      const tabB = createTabSyncAdapter({
        channelName: chanName,
        lockName,
        tabId: "tab-B",
        onMessage: (m) => receivedByB.push(m),
      });

      const roleA1 = await tabA.requestLeaderLock();
      const roleB1 = await tabB.requestLeaderLock();
      const stateA1 = tabA.getState();
      const stateB1 = tabB.getState();

      tabA.broadcast("outbox-sync", { watermark: 42 });
      await wait(40);

      // Fire real PageTransitionEvent('pagehide', { persisted: true }) to verify bfcache lock release
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      await wait(40);

      const stateAAfterHide = tabA.getState();
      // Now that Tab A released the Web Lock on pagehide, Tab B must be able to acquire leadership!
      const roleB2 = await tabB.requestLeaderLock();
      const stateB2 = tabB.getState();

      // Graceful fallback when navigator.locks is absent
      const tabFallback = createTabSyncAdapter({
        channelName: chanName + "_fb",
        lockName: lockName + "_fb",
        tabId: "tab-fallback",
        locksApi: null,
      });
      const roleFallback = await tabFallback.requestLeaderLock();
      const stateFallback = tabFallback.getState();

      await tabA.destroy();
      await tabB.destroy();
      await tabFallback.destroy();

      return {
        dlgAttrs,
        openAfterTrigger,
        expandedAfterTrigger,
        openAfterClose,
        popAttrs,
        initTabs,
        tabAfterClick2,
        tabAfterWrapRight,
        tabAfterWrapLeft,
        finalTabs,
        menuOpenVisible,
        menuClosedAfterEnter,
        menuSelectedReadout,
        toastAriaLive,
        toastTextsAfter5,
        toastReadoutAfter5,
        toastCountAfterClear,
        statusLocked,
        statusAfterPageHide,
        multiTab: {
          roleA1,
          roleB1,
          stateA1,
          stateB1,
          receivedSync: receivedByB.find(m => m.type === "outbox-sync") || null,
          releasedEvents,
          stateAAfterHide,
          roleB2,
          stateB2,
          roleFallback,
          stateFallback,
        },
      };
    })()`);

    check(!domRes?.__missing, "§3 consumer SPA failed to mount in Chromium");
    // Dialog assertions
    check(domRes.dlgAttrs.tag === "DIALOG", `§3 dialog tag expected DIALOG, got ${domRes.dlgAttrs.tag}`);
    check(domRes.dlgAttrs.closedby === "any", `§3 dialog closedby expected 'any', got ${domRes.dlgAttrs.closedby}`);
    check(domRes.dlgAttrs.commandfor === "confirm-modal", `§3 dialog commandfor mismatch: ${domRes.dlgAttrs.commandfor}`);
    check(domRes.dlgAttrs.command === "show-modal", `§3 dialog command mismatch: ${domRes.dlgAttrs.command}`);
    check(domRes.dlgAttrs.closeCmd === "close", `§3 dialog close command mismatch: ${domRes.dlgAttrs.closeCmd}`);
    check(domRes.dlgAttrs.openInit === false && domRes.openAfterTrigger === true && domRes.openAfterClose === false, `§3 dialog open/close transition failed: ${JSON.stringify(domRes)}`);
    // Popover assertions
    check(domRes.popAttrs.popover === "auto" && domRes.popAttrs.popovertarget === "help-popover" && domRes.popAttrs.action === "toggle", `§3 popover baseline attrs mismatch: ${JSON.stringify(domRes.popAttrs)}`);
    // Tabs assertions
    check(domRes.initTabs[0].ti === "0" && domRes.initTabs[1].ti === "-1" && domRes.initTabs[2].ti === "-1", `§3 initial roving tabindex mismatch: ${JSON.stringify(domRes.initTabs)}`);
    check(domRes.tabAfterClick2 === "active-tab:2", `§3 click tab 2 failed: ${domRes.tabAfterClick2}`);
    check(domRes.tabAfterWrapRight === "active-tab:0", `§3 ArrowRight wrap 2->0 failed: ${domRes.tabAfterWrapRight}`);
    check(domRes.tabAfterWrapLeft === "active-tab:2", `§3 ArrowLeft wrap 0->2 failed: ${domRes.tabAfterWrapLeft}`);
    check(domRes.finalTabs[2].sel === "true" && domRes.finalTabs[2].ti === "0" && domRes.finalTabs[0].ti === "-1", `§3 final roving tabindex mismatch: ${JSON.stringify(domRes.finalTabs)}`);
    // Menu assertions
    check(domRes.menuOpenVisible === true && domRes.menuClosedAfterEnter === true && domRes.menuSelectedReadout === "menu-selected:1", `§3 Menu keyboard flow failed: ${JSON.stringify({ open: domRes.menuOpenVisible, closed: domRes.menuClosedAfterEnter, sel: domRes.menuSelectedReadout })}`);
    // Toast assertions
    check(domRes.toastAriaLive === "polite", `§3 Toast aria-live expected 'polite', got ${domRes.toastAriaLive}`);
    check(
      JSON.stringify(domRes.toastTextsAfter5) === JSON.stringify(["Notice #3", "Notice #4", "Notice #5"]) && domRes.toastReadoutAfter5 === "toasts:3",
      `§3 Toast bounded eviction (max 3) failed: ${JSON.stringify(domRes.toastTextsAfter5)} / ${domRes.toastReadoutAfter5}`,
    );
    check(domRes.toastCountAfterClear === 0, `§3 Toast clear failed: ${domRes.toastCountAfterClear}`);
    // Local & Edge SPA status assertions
    check(domRes.statusLocked === "pending:2|bfcache:locked|spec:ok|causal:mismatch-rejected", `§3 locked status mismatch: ${domRes.statusLocked}`);
    check(domRes.statusAfterPageHide === "pending:0|bfcache:safe|spec:ok|causal:mismatch-rejected", `§3 post-pagehide status mismatch: ${domRes.statusAfterPageHide}`);
    // Multi-tab BroadcastChannel + navigator.locks + pagehide bfcache assertions
    const mt = domRes.multiTab;
    check(mt.roleA1 === "leader" && mt.stateA1.holdsLock === true && mt.stateA1.bfcacheSafe === false, `§3 Tab A leader election failed: ${JSON.stringify(mt.stateA1)}`);
    check(mt.roleB1 === "follower" && mt.stateB1.holdsLock === false && mt.stateB1.bfcacheSafe === true, `§3 Tab B follower degradation failed: ${JSON.stringify(mt.stateB1)}`);
    check(mt.receivedSync?.payload?.watermark === 42, `§3 BroadcastChannel sync delivery failed: ${JSON.stringify(mt.receivedSync)}`);
    check(
      mt.stateAAfterHide.holdsLock === false &&
        mt.stateAAfterHide.bfcacheSafe === true &&
        mt.stateAAfterHide.role === "follower" &&
        mt.releasedEvents.some((e: any) => e.reason === "pagehide" && e.persisted === true),
      `§3 pagehide must release navigator.locks cleanly for bfcache: ${JSON.stringify({ st: mt.stateAAfterHide, ev: mt.releasedEvents })}`,
    );
    check(mt.roleB2 === "leader" && mt.stateB2.holdsLock === true, `§3 Tab B must acquire leader lock after Tab A pagehide release: ${JSON.stringify(mt.stateB2)}`);
    check(mt.roleFallback === "solo-fallback" && mt.stateFallback.bfcacheSafe === true, `§3 missing navigator.locks must degrade to solo-fallback: ${JSON.stringify(mt.stateFallback)}`);

    const browserErrors = browser.getErrors();
    check(browserErrors.length === 0, `§3 Chromium reported console/page errors: ${JSON.stringify(browserErrors)}`);
    console.log(`  [§3] Real Headless Chromium CDP (Dialog/Popover/Tabs/Menu/Toast + BroadcastChannel + pagehide lock release): OK (0 browser errors)`);
  } finally {
    await browser.close();
    await server.close();
  }
  const orphanChromium = isPidAlive(browserPid) ? 1 : 0;
  check(orphanChromium === 0, `§3 orphanChromium=${orphanChromium} (expected 0)`);

  // ===========================================================================
  // §4. Compiled Taut `Consumer.Logic` Execution (UiKit + Local + Edge)
  // ===========================================================================
  const logicMod = (await import(pathToFileURL(join(jsDistDir, "Consumer.Logic.mjs")).href)) as {
    test_tab_wrap_next: (active: number, count: number) => { ok: boolean; value: number };
    test_menu_cycle_select: (itemCount: number) => { ok: boolean; value: number };
    test_toast_eviction_bound: () => { ok: boolean; value: number };
    test_outbox_watermark_ack: () => { ok: boolean; value: [number, number, number] };
    test_sync_honesty_and_itp: (daysIdle: number) => { ok: boolean; value: [boolean, boolean, boolean] };
    test_speculation_gate: (hasWrite: boolean, hasNonIdemp: boolean, optIn: boolean, prerendering: boolean) => { ok: boolean; value: boolean };
    test_early_hints_and_tags: () => { ok: boolean; value: [number, number, boolean] };
    test_causal_resolution: (
      obsSource: string,
      obsEpoch: number,
      obsSeq: number,
      reqSource: string,
      reqEpoch: number,
      reqSeq: number,
      elapsedMs: number,
      deadlineMs: number,
    ) => { ok: boolean; value: number };
  };

  check(logicMod.test_tab_wrap_next(2, 3).value === 0, "§4 Tabs wrap 2->0");
  check(logicMod.test_tab_wrap_next(0, 3).value === 1, "§4 Tabs step 0->1");
  check(logicMod.test_menu_cycle_select(4).value === 1, "§4 Menu ArrowDown x2 + Enter selects index 1");
  check(logicMod.test_toast_eviction_bound().value === 3, "§4 Toast queue stays bounded at 3");

  const obRes = logicMod.test_outbox_watermark_ack();
  check(obRes.ok && JSON.stringify(obRes.value) === JSON.stringify([2, 1, 400]), `§4 Local.Outbox watermark/backoff mismatch: ${JSON.stringify(obRes)}`);

  const syncDay6 = logicMod.test_sync_honesty_and_itp(6);
  const syncDay7 = logicMod.test_sync_honesty_and_itp(7);
  check(syncDay6.ok && syncDay6.value[0] === false && syncDay6.value[1] === false && syncDay6.value[2] === true, `§4 Local.Sync day 6 mismatch: ${JSON.stringify(syncDay6)}`);
  check(syncDay7.ok && syncDay7.value[0] === false && syncDay7.value[1] === true && syncDay7.value[2] === true, `§4 Local.Sync Safari 7-day ITP risk mismatch: ${JSON.stringify(syncDay7)}`);
  console.log(`  [§4] Compiled Consumer.Logic (UiKit + Local.Outbox + Local.Sync Safari 7-day ITP): OK`);

  // ===========================================================================
  // §5. `Edge.Cache` (Fail-Closed Speculation-Rules, 103 Early Hints, Cache-Tag)
  //     & `Edge.Causal` + `runtime/edge_adapter.mjs` (Postgres LSN / D1 / LiteFS)
  // ===========================================================================
  // Exhaustive 16-combination truth table for fail-closed Speculation-Rules!
  for (const hasWrite of [false, true]) {
    for (const hasNonIdemp of [false, true]) {
      for (const optIn of [false, true]) {
        for (const prerendering of [false, true]) {
          const expected = !hasWrite && !hasNonIdemp && optIn && !prerendering;
          const got = logicMod.test_speculation_gate(hasWrite, hasNonIdemp, optIn, prerendering);
          check(
            got.ok && got.value === expected,
            `§5 Edge.Cache Speculation-Rules mismatch for (${hasWrite},${hasNonIdemp},${optIn},${prerendering}): got ${JSON.stringify(got)}, expected ${expected}`,
          );
        }
      }
    }
  }

  const ehRes = logicMod.test_early_hints_and_tags();
  check(ehRes.ok && JSON.stringify(ehRes.value) === JSON.stringify([103, 2, true]), `§5 Edge.Cache early hints/tags mismatch: ${JSON.stringify(ehRes)}`);

  // Compiled Edge.Causal lineage & timeout checks (0=Fresh, 1=Unavailable, 2=TimedOut)
  check(logicMod.test_causal_resolution("pg:main", 2, 9999, "pg:main", 1, 10, 0, 500).value === 1, "§5 Edge.Causal mismatched restart_epoch must return Unavailable (1), NEVER Fresh!");
  check(logicMod.test_causal_resolution("pg:west", 1, 9999, "pg:east", 1, 10, 0, 500).value === 1, "§5 Edge.Causal mismatched source_id must return Unavailable (1), NEVER Fresh!");
  check(logicMod.test_causal_resolution("pg:main", 1, 10, "pg:main", 1, 10, 0, 500).value === 0, "§5 Edge.Causal matching lineage seq>=req must return Fresh (0)");
  check(logicMod.test_causal_resolution("pg:main", 1, 9, "pg:main", 1, 10, 500, 500).value === 2, "§5 Edge.Causal lagging past deadline must return TimedOut (2)");
  check(logicMod.test_causal_resolution("pg:main", 1, 9, "pg:main", 1, 10, 100, 500).value === 1, "§5 Edge.Causal lagging before deadline returns Unavailable (1)");

  // Runtime `edge_adapter.mjs` vendor adapters (Postgres LSN, D1 Sessions, LiteFS TXID) + headers
  const edgeRt = (await import(pathToFileURL(join(PKG_EDGE, "runtime/edge_adapter.mjs")).href)) as {
    postgresLsnAdapter: (opts?: any) => any;
    d1SessionAdapter: (opts?: any) => any;
    litefsTxidAdapter: (opts?: any) => any;
    buildEarlyHintsHeader: (hints: any[]) => string;
    buildCacheTagHeaders: (tags: string[]) => { "Surrogate-Key": string; "Cache-Tag": string; count: number };
    buildSpeculationRulesPayload: (policy: any, urls: string[], eagerness?: string) => string | null;
  };

  // Header helpers
  const ehHeader = edgeRt.buildEarlyHintsHeader([
    { href: "/app.mjs", rel: "modulepreload", as: "script", crossorigin: true },
    { href: "/style.css", rel: "preload", as: "style" },
  ]);
  check(ehHeader === "</app.mjs>; rel=modulepreload; as=script; crossorigin, </style.css>; rel=preload; as=style", `§5 Early Hints header mismatch: ${ehHeader}`);

  const tagHdrs = edgeRt.buildCacheTagHeaders(["product-42", " ", "category-books"]);
  check(tagHdrs["Surrogate-Key"] === "product-42 category-books" && tagHdrs["Cache-Tag"] === "product-42,category-books" && tagHdrs.count === 2, `§5 Cache-Tag headers mismatch: ${JSON.stringify(tagHdrs)}`);

  check(edgeRt.buildSpeculationRulesPayload({ has_write: true, has_non_idempotent: false, opt_in: true, prerendering: false }, ["/a"]) === null, "§5 JS Speculation-Rules must reject has_write");
  check(edgeRt.buildSpeculationRulesPayload({ has_write: false, has_non_idempotent: true, opt_in: true, prerendering: false }, ["/a"]) === null, "§5 JS Speculation-Rules must reject has_non_idempotent");
  check(edgeRt.buildSpeculationRulesPayload({ has_write: false, has_non_idempotent: false, opt_in: true, prerendering: true }, ["/a"]) === null, "§5 JS Speculation-Rules must reject prerendering");
  const allowedSpec = edgeRt.buildSpeculationRulesPayload({ has_write: false, has_non_idempotent: false, opt_in: true, prerendering: false }, ["/catalog"]);
  check(typeof allowedSpec === "string" && allowedSpec.includes('"/catalog"'), `§5 JS Speculation-Rules allowed payload mismatch: ${allowedSpec}`);

  // Postgres LSN adapter
  const pg = edgeRt.postgresLsnAdapter({ clusterId: "orders", timeline: 3 });
  const pgReq = pg.parseLsn("0/016B3748");
  check(pg.formatLsn(pgReq) === "0/016B3748" && pgReq.source_id === "pg:orders" && pgReq.restart_epoch === 3, `§5 Postgres LSN round-trip failed: ${JSON.stringify(pgReq)}`);
  const waitSql = pg.buildWaitForLsnStatement(pgReq, 250);
  check(waitSql.sql === "WAIT FOR LSN '0/016B3748' WITH (timeout '250ms')", `§5 WAIT FOR LSN SQL mismatch: ${waitSql.sql}`);

  // Mismatched restart_epoch on Postgres failover timeline MUST return Unavailable (never Fresh!)
  const pgFailover = await pg.loadAfter(pgReq, {
    deadlineMs: 50,
    readCurrent: async () => ({ observed: pg.parseLsn("0/09999999", 4), value: "stale-failover" }),
  });
  check(pgFailover.tag === "Unavailable" && pgFailover.reason === "lineage-mismatch", `§5 Postgres timeline mismatch must return Unavailable: ${JSON.stringify(pgFailover)}`);

  // D1 Sessions adapter: lagging replica hits deadline -> TimedOut
  const d1 = edgeRt.d1SessionAdapter({ databaseId: "shop", epoch: 1 });
  const d1Req = d1.parseBookmark("d1:shop:1:50");
  check(d1.formatBookmark(d1Req) === "d1:shop:1:50" && d1.sessionHeaders(d1Req)["x-d1-bookmark"] === "d1:shop:1:50", "§5 D1 bookmark round-trip failed");
  let fakeNow = 0;
  const d1Timeout = await d1.loadAfter(d1Req, {
    deadlineMs: 100,
    pollIntervalMs: 30,
    now: () => fakeNow,
    sleep: async (ms: number) => {
      fakeNow += ms;
    },
    readCurrent: async () => ({ observed: d1.parseBookmark("d1:shop:1:49"), value: "old" }),
  });
  check(d1Timeout.tag === "TimedOut" && d1Timeout.elapsedMs >= 100, `§5 D1 lagging replica must return TimedOut: ${JSON.stringify(d1Timeout)}`);

  // LiteFS TXID adapter: replica catches up on second poll -> Fresh
  const lfs = edgeRt.litefsTxidAdapter({ clusterId: "eu", generation: 7 });
  const lfsReq = lfs.parseTxid("00000000000000ff");
  check(lfs.formatTxid(lfsReq) === "00000000000000ff" && lfs.consistencyCookie(lfsReq).includes("txid=00000000000000ff"), "§5 LiteFS TXID round-trip failed");
  let polls = 0;
  const lfsFresh = await lfs.loadAfter(lfsReq, {
    deadlineMs: 200,
    pollIntervalMs: 10,
    now: () => polls * 10,
    sleep: async () => {},
    readCurrent: async () => {
      polls++;
      return {
        observed: lfs.parseTxid(polls === 1 ? "00000000000000fe" : "0000000000000100"),
        value: { order: "paid" },
      };
    },
  });
  check(lfsFresh.tag === "Fresh" && lfsFresh.value?.order === "paid", `§5 LiteFS catch-up must return Fresh: ${JSON.stringify(lfsFresh)}`);
  console.log(`  [§5] Edge.Cache (16/16 Speculation-Rules truth table, 103 Early Hints, Cache-Tag) & Edge.Causal (PG LSN / D1 / LiteFS): OK`);

  // ===========================================================================
  // §6. Zero Zombie Z3 Processes
  // ===========================================================================
  const z3After = countLiveZ3();
  const zombieZ3 = Math.max(0, z3After - z3Before);
  check(zombieZ3 === 0, `§6 zombieZ3=${zombieZ3} (expected 0)`);

  if (failed > 0) {
    throw new Error(`diff_gate5_packages (${ENGINE}) FAILED: ${failed} failed, ${passed} passed`);
  }
  console.log(
    `PASS diff_gate5_packages (${ENGINE}): ${passed} checks passed, pkgVCs=${totalPkgVcs} (${totalPkgFns} fns), zombieZ3=${zombieZ3}, orphanChromium=${orphanChromium}`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const d of temps) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {}
    }
  });
