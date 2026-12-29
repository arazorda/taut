/**
 * Taut GAP-016 — Direct Block-DOM Codegen Regression Suite (`diff_gap_016_dom.ts`)
 *
 * Verifies real Headless Chromium E2E mount, reactive patching, arm transitions,
 * event delegation, and zero-leak teardown for ALL dynamic slots directly at the
 * root of `match` arms, `if` branches, `for` (`each`) items, fragments, and sub-`view`s:
 *
 *   1. Sub-`view` directly inside a `match` arm (including 2-level nested sub-`view`
 *      inside sub-`view`, and multi-root fragment sub-`view` with delegated events).
 *   2. 2-level and 3-level nested `match` directly inside `match` arms (both pure-static
 *      and dynamic/sub-`view` inner arms).
 *   3. `if`/`else` directly inside a nested `match` arm, containing a multi-root sub-`view`.
 *   4. Keyed `for` (`each`) directly inside a `match` arm, whose item body is itself a
 *      sub-`view` containing a top-level `match` (reordering, arm-switching, dropping,
 *      and full teardown on outer `match` switch).
 *   5. Multi-root fragment directly inside a `match` arm mixing static elements,
 *      sub-`view`, and dynamic text (verifying exact DOM source order and cleanup).
 *   6. Tested under BOTH `tautc build --js` AND `tautc build --spa --opt --no-sourcemap`!
 *
 * Dual-runtime safe on BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_gap_016_dom.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gap_016_dom.ts --bin <path-to-tautc>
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
  for (const cand of [resolve(COMPILER_DIR, "tautc"), "/tmp/tautc_gap016"]) {
    if (existsSync(cand)) return cand;
  }
  const out = join(mkTmp("tautc_gap016_bin_"), "tautc");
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

function countZombieZ3(): number {
  const r = spawnSync("ps", ["-eo", "pid,ppid,comm"], { encoding: "utf8" });
  if (r.status !== 0) return 0;
  let count = 0;
  for (const line of (r.stdout ?? "").split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    const comm = m[3].trim();
    const ppid = Number(m[2]);
    if ((comm === "z3" || comm.endsWith("/z3")) && (ppid === process.pid || ppid === 1)) count++;
  }
  return count;
}

function countChromiumByPid(pid: number): number {
  if (!pid) return 0;
  const r = spawnSync("ps", ["-p", String(pid), "-o", "pid="], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim().length > 0 ? 1 : 0;
}

const APP_SOURCE = `module Gap016App.Main
level L1
realm client

import Core.Array

pub type Tab =
  | Home
  | About
  | Nested
  | List
  | Frag
  | Detail(Int, Text)
  | TextOnly

pub type SubTab =
  | Alpha
  | Beta

pub type Leaf =
  | StaticLeaf
  | SubViewLeaf

pub type RowKind =
  | Normal
  | Highlight

pub struct Row {
  id: Int,
  label: Text,
  kind: RowKind,
}

pub struct State {
  tab: Tab,
  sub: SubTab,
  leaf: Leaf,
  flag: Bool,
  count: Int,
  title: Text,
  picked: Int,
  rows: Array(Row),
}

pub type UiMsg =
  | GoHome
  | GoAbout
  | GoNested
  | GoList
  | GoFrag
  | GoDetail(Int, Text)
  | GoTextOnly
  | SetSubAlpha
  | SetSubBeta
  | SetLeafStatic
  | SetLeafSub
  | ToggleFlag
  | Inc
  | BumpTitle
  | PickRow(Int)
  | ToggleFirstRowKind
  | ReverseRows
  | DropFirstRow

fn init_state() -> (State, Array(Never)) = (
  State {
    tab: Tab.Home,
    sub: SubTab.Alpha,
    leaf: Leaf.StaticLeaf,
    flag: true,
    count: 0,
    title: "Initial",
    picked: 0,
    rows: [
      Row { id: 1, label: "Alpha", kind: RowKind.Normal },
      Row { id: 2, label: "Beta", kind: RowKind.Highlight },
      Row { id: 3, label: "Gamma", kind: RowKind.Normal },
    ],
  },
  [],
)

fn flip_kind(k: RowKind) -> RowKind = match k {
  RowKind.Normal => RowKind.Highlight,
  RowKind.Highlight => RowKind.Normal,
}

fn on_ui(s: State, msg: UiMsg) -> (State, Array(Never)) = match msg {
  UiMsg.GoHome => (State { ..s, tab: Tab.Home }, []),
  UiMsg.GoAbout => (State { ..s, tab: Tab.About }, []),
  UiMsg.GoNested => (State { ..s, tab: Tab.Nested }, []),
  UiMsg.GoList => (State { ..s, tab: Tab.List }, []),
  UiMsg.GoFrag => (State { ..s, tab: Tab.Frag }, []),
  UiMsg.GoDetail(id, lbl) => (State { ..s, tab: Tab.Detail(id, lbl) }, []),
  UiMsg.GoTextOnly => (State { ..s, tab: Tab.TextOnly }, []),
  UiMsg.SetSubAlpha => (State { ..s, sub: SubTab.Alpha }, []),
  UiMsg.SetSubBeta => (State { ..s, sub: SubTab.Beta }, []),
  UiMsg.SetLeafStatic => (State { ..s, leaf: Leaf.StaticLeaf }, []),
  UiMsg.SetLeafSub => (State { ..s, leaf: Leaf.SubViewLeaf }, []),
  UiMsg.ToggleFlag => (State { ..s, flag: !s.flag }, []),
  UiMsg.Inc => (State { ..s, count: s.count + 1 }, []),
  UiMsg.BumpTitle => (State { ..s, title: s.title ++ "+", count: s.count + 1 }, []),
  UiMsg.PickRow(id) => (State { ..s, picked: id }, []),
  UiMsg.ToggleFirstRowKind => {
    let next_rows = Array.map(
      s.rows,
      fn(r) => if r.id == 1 {
        Row { id: r.id, label: r.label, kind: flip_kind(k: r.kind) }
      } else {
        r
      },
    )
    (State { ..s, rows: next_rows }, [])
  },
  UiMsg.ReverseRows => {
    let n = Array.len(s.rows)
    let rev = if n == 3 {
      [s.rows[2], s.rows[1], s.rows[0]]
    } else {
      s.rows
    }
    (State { ..s, rows: rev }, [])
  },
  UiMsg.DropFirstRow => {
    let kept = Array.filter(s.rows, fn(r) => r.id != 1)
    (State { ..s, rows: kept }, [])
  },
}

fn on_server(s: State, _m: Never) -> (State, Array(Never)) = (s, [])
fn on_def(_e: Text) -> Never = unreachable

machine Gap016Mach {
  state: State,
  ui_msg: UiMsg,
  server_msg: Never,
  cmd: Never,
  init: init_state,
  on_ui: on_ui,
  on_server: on_server,
}

-- 2-level nested sub-view: leaf_badge -> nested_sub_view -> home_view / 3-level match arm
view leaf_badge(n: Int) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  button(kind: Button, id: "leaf-inc", on_click: UiMsg.Inc) {
    text("LeafCount=" ++ Debug.show(n))
  }
}

view nested_sub_view(s: State) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  leaf_badge(n: s.count)
}

view home_view(s: State) -> View(UiMsg) content { Flow, Sectioning, Heading, Phrasing, Interactive } = {
  section(id: "home-sub") {
    h2(id: "home-heading") { text("Home:" ++ Debug.show(s.count)) }
    nested_sub_view(s: s)
  }
}

view about_view(title: Text, n: Int) -> View(UiMsg) content { Flow, Sectioning, Heading, Phrasing, Interactive } = {
  article(id: "about-sub") {
    h2(id: "about-title") { text("About:" ++ title ++ ":" ++ Debug.show(n)) }
    button(kind: Button, id: "about-bump", on_click: UiMsg.BumpTitle) { "Bump" }
  }
}

-- Multi-root fragment sub-view with delegated event!
view frag_sub_view(n: Int) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  span(id: "frag-a") { text("FragA=" ++ Debug.show(n)) }
  button(kind: Button, id: "frag-b", on_click: UiMsg.Inc) { "FragInc" }
}

-- Sub-view with top-level match, used directly inside a keyed for loop inside a match arm!
view row_view(r: Row) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  match r.kind {
    RowKind.Normal => {
      div(class: "row-item row-normal") {
        button(kind: Button, class: "row-btn", on_click: UiMsg.PickRow(r.id)) {
          text("N:" ++ r.label)
        }
      }
    },
    RowKind.Highlight => {
      div(class: "row-item row-hl") {
        button(kind: Button, class: "row-btn", on_click: UiMsg.PickRow(r.id)) {
          text("H:" ++ r.label)
        }
      }
    },
  }
}

view detail_view(id: Int, label: Text) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  div(id: "detail-sub") {
    span(id: "detail-info") { text("Detail#" ++ Debug.show(id) ++ ":" ++ label) }
    button(kind: Button, id: "detail-next", on_click: UiMsg.GoDetail(id + 1, label ++ "!")) { "NextDetail" }
  }
}

view app_view(s: State) -> View(UiMsg) content { Flow, Sectioning, Heading, Phrasing, Interactive } = {
  main(id: "app-shell") {
    nav(id: "nav-bar") {
      button(kind: Button, id: "go-home", on_click: UiMsg.GoHome) { "Home" }
      button(kind: Button, id: "go-about", on_click: UiMsg.GoAbout) { "About" }
      button(kind: Button, id: "go-nested", on_click: UiMsg.GoNested) { "Nested" }
      button(kind: Button, id: "go-list", on_click: UiMsg.GoList) { "List" }
      button(kind: Button, id: "go-frag", on_click: UiMsg.GoFrag) { "Frag" }
      button(kind: Button, id: "go-detail", on_click: UiMsg.GoDetail(10, "Item")) { "Detail" }
      button(kind: Button, id: "go-text", on_click: UiMsg.GoTextOnly) { "TextOnly" }
      button(kind: Button, id: "sub-alpha", on_click: UiMsg.SetSubAlpha) { "Alpha" }
      button(kind: Button, id: "sub-beta", on_click: UiMsg.SetSubBeta) { "Beta" }
      button(kind: Button, id: "leaf-static", on_click: UiMsg.SetLeafStatic) { "StaticLeaf" }
      button(kind: Button, id: "leaf-sub", on_click: UiMsg.SetLeafSub) { "SubViewLeaf" }
      button(kind: Button, id: "toggle-flag", on_click: UiMsg.ToggleFlag) { "ToggleFlag" }
      button(kind: Button, id: "toggle-row1", on_click: UiMsg.ToggleFirstRowKind) { "ToggleRow1" }
      button(kind: Button, id: "rev-rows", on_click: UiMsg.ReverseRows) { "RevRows" }
      button(kind: Button, id: "drop-row1", on_click: UiMsg.DropFirstRow) { "DropRow1" }
      span(id: "status-count") { text("C=" ++ Debug.show(s.count)) }
      span(id: "status-picked") { text("P=" ++ Debug.show(s.picked)) }
    }
    div(id: "slot-host") {
      match s.tab {
        Tab.Home => home_view(s: s),
        Tab.About => about_view(title: s.title, n: s.count),
        Tab.Nested => match s.sub {
          SubTab.Alpha => match s.leaf {
            Leaf.StaticLeaf => p(id: "leaf-static-el") { "StaticLeafBody" },
            Leaf.SubViewLeaf => nested_sub_view(s: s),
          },
          SubTab.Beta => if s.flag {
            frag_sub_view(n: s.count)
          } else {
            p(id: "beta-off-el") { "BetaOffBody" }
          },
        },
        Tab.List => {
          for r in s.rows key r.id {
            row_view(r: r)
          }
        },
        Tab.Frag => {
          h3(id: "frag-head") { "FragHead" }
          frag_sub_view(n: s.count)
          p(id: "frag-tail") { text("FragTail=" ++ Debug.show(s.count)) }
        },
        Tab.Detail(id, lbl) => detail_view(id: id, label: lbl),
        Tab.TextOnly => text("RawText=" ++ Debug.show(s.count)),
      }
    }
  }
}

-- Also verify top-level view body directly being a match (no wrapper element)!
pub view root_match_view(s: State) -> View(UiMsg) content { Flow, Sectioning, Heading, Phrasing, Interactive } = {
  match s.sub {
    SubTab.Alpha => home_view(s: s),
    SubTab.Beta => about_view(title: s.title, n: s.count),
  }
}

pub export app Gap016Demo {
  machine: Gap016Mach,
  view: app_view,
  on_defect: on_def,
}
`;

async function runBrowserScenario(
  browser: CdpBrowser,
  label: string,
  pageUrl: string,
): Promise<void> {
  browser.clearErrors();

  await browser.navigate(pageUrl);
  await browser.evaluate(`new Promise((res, rej) => {
    const start = Date.now();
    const tick = () => {
      if (document.getElementById("home-sub")) return res(true);
      if (Date.now() - start > 5000) return rej(new Error("Timed out waiting for #home-sub"));
      setTimeout(tick, 20);
    };
    tick();
  })`);

  const readState = async () =>
    browser.evaluate<any>(`(() => {
      const host = document.getElementById("slot-host");
      const hostEls = host ? [...host.children].map(e => e.id || e.className || e.tagName.toLowerCase()) : [];
      const hostNodeCount = host ? host.childNodes.length : -1;
      const hostCommentCount = host ? [...host.childNodes].filter(n => n.nodeType === 8).length : -1;
      const rows = [...document.querySelectorAll("#slot-host .row-item")].map(e => ({
        cls: e.className,
        txt: e.textContent?.trim() || "",
      }));
      return {
        statusCount: document.getElementById("status-count")?.textContent?.trim() || "",
        statusPicked: document.getElementById("status-picked")?.textContent?.trim() || "",
        homeHeading: document.getElementById("home-heading")?.textContent?.trim() || null,
        leafInc: document.getElementById("leaf-inc")?.textContent?.trim() || null,
        aboutTitle: document.getElementById("about-title")?.textContent?.trim() || null,
        leafStatic: document.getElementById("leaf-static-el")?.textContent?.trim() || null,
        betaOff: document.getElementById("beta-off-el")?.textContent?.trim() || null,
        fragA: document.getElementById("frag-a")?.textContent?.trim() || null,
        fragHead: document.getElementById("frag-head")?.textContent?.trim() || null,
        fragTail: document.getElementById("frag-tail")?.textContent?.trim() || null,
        detailInfo: document.getElementById("detail-info")?.textContent?.trim() || null,
        hostText: host ? host.textContent?.trim() || "" : "",
        hostEls,
        hostNodeCount,
        hostCommentCount,
        rows,
      };
    })()`);

  const click = async (selector: string) => {
    await browser.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error("Missing element: " + ${JSON.stringify(selector)});
      el.click();
    })()`);
  };

  // 1. Initial mount on Tab.Home (sub-view directly inside match arm, containing 2-level nested sub-view!)
  const s0 = await readState();
  check(s0.homeHeading === "Home:0" && s0.leafInc === "LeafCount=0", `[${label}] Initial Home sub-view mismatch: ${JSON.stringify(s0)}`);
  check(s0.hostEls.length === 1 && s0.hostEls[0] === "home-sub", `[${label}] Initial host elements mismatch: ${JSON.stringify(s0.hostEls)}`);
  const initialHomeNodeCount = s0.hostNodeCount;

  // Reactive update inside 2-level nested sub-view inside match arm
  await click("#leaf-inc");
  await click("#leaf-inc");
  const s1 = await readState();
  check(
    s1.statusCount === "C=2" && s1.homeHeading === "Home:2" && s1.leafInc === "LeafCount=2",
    `[${label}] Reactive update inside nested sub-view failed: ${JSON.stringify(s1)}`,
  );

  // 2. Switch to Tab.About (second sub-view arm), verify zero leaked Home DOM nodes, test reactive update
  await click("#go-about");
  const s2 = await readState();
  check(
    s2.aboutTitle === "About:Initial:2" && s2.homeHeading === null && s2.leafInc === null,
    `[${label}] Switch Home->About failed: ${JSON.stringify(s2)}`,
  );
  check(
    s2.hostEls.length === 1 && s2.hostEls[0] === "about-sub" && s2.hostNodeCount === initialHomeNodeCount,
    `[${label}] Switch Home->About leaked nodes: ${JSON.stringify(s2)} (expected nodeCount=${initialHomeNodeCount})`,
  );
  await click("#about-bump");
  const s2b = await readState();
  check(
    s2b.aboutTitle === "About:Initial+:3" && s2b.statusCount === "C=3",
    `[${label}] Reactive update in about_view failed: ${JSON.stringify(s2b)}`,
  );

  // 3. Switch back to Tab.Home, verify fresh mount & reactivity
  await click("#go-home");
  const s3 = await readState();
  check(
    s3.homeHeading === "Home:3" && s3.leafInc === "LeafCount=3" && s3.aboutTitle === null,
    `[${label}] Switch About->Home failed: ${JSON.stringify(s3)}`,
  );
  check(
    s3.hostNodeCount === initialHomeNodeCount,
    `[${label}] Switch About->Home leaked nodes: ${s3.hostNodeCount} vs ${initialHomeNodeCount}`,
  );
  await click("#leaf-inc");
  const s3b = await readState();
  check(s3b.statusCount === "C=4" && s3b.leafInc === "LeafCount=4", `[${label}] Re-mounted Home click failed: ${JSON.stringify(s3b)}`);

  // 4. Switch to Tab.Nested (3-level nested match directly inside match arm!)
  await click("#go-nested");
  const s4 = await readState();
  check(
    s4.leafStatic === "StaticLeafBody" && s4.homeHeading === null && s4.hostEls.length === 1 && s4.hostEls[0] === "leaf-static-el",
    `[${label}] 3-level nested match initial (StaticLeaf) failed: ${JSON.stringify(s4)}`,
  );

  // Inner 3rd-level switch: StaticLeaf -> SubViewLeaf (nested_sub_view inside 3rd-level match!)
  await click("#leaf-sub");
  const s5 = await readState();
  check(
    s5.leafStatic === null && s5.leafInc === "LeafCount=4" && s5.hostEls.length === 1 && s5.hostEls[0] === "leaf-inc",
    `[${label}] 3-level nested match StaticLeaf->SubViewLeaf failed: ${JSON.stringify(s5)}`,
  );
  await click("#leaf-inc");
  const s5b = await readState();
  check(s5b.statusCount === "C=5" && s5b.leafInc === "LeafCount=5", `[${label}] Click inside 3-level match sub-view failed: ${JSON.stringify(s5b)}`);

  // Inner 3rd-level switch back: SubViewLeaf -> StaticLeaf (verify zero leaked button/anchors!)
  await click("#leaf-static");
  const s6 = await readState();
  check(
    s6.leafStatic === "StaticLeafBody" && s6.leafInc === null && s6.hostEls.length === 1,
    `[${label}] 3-level nested match SubViewLeaf->StaticLeaf leaked: ${JSON.stringify(s6)}`,
  );

  // Mid 2nd-level switch: Alpha -> Beta (`if s.flag` directly inside nested match -> multi-root frag_sub_view!)
  await click("#sub-beta");
  const s7 = await readState();
  check(
    s7.leafStatic === null && s7.fragA === "FragA=5" && s7.hostEls.join(",") === "frag-a,frag-b",
    `[${label}] 2-level nested match Alpha->Beta (if + multi-root sub-view) failed: ${JSON.stringify(s7)}`,
  );
  // Delegated click on multi-root sub-view inside `if` inside nested `match`!
  await click("#frag-b");
  const s7b = await readState();
  check(s7b.statusCount === "C=6" && s7b.fragA === "FragA=6", `[${label}] Delegated click on multi-root sub-view inside if/match failed: ${JSON.stringify(s7b)}`);

  // Toggle `if` condition inside nested match: true -> false -> true
  await click("#toggle-flag");
  const s8 = await readState();
  check(
    s8.fragA === null && s8.betaOff === "BetaOffBody" && s8.hostEls.join(",") === "beta-off-el",
    `[${label}] Nested if true->false failed: ${JSON.stringify(s8)}`,
  );
  await click("#toggle-flag");
  const s8b = await readState();
  check(
    s8b.betaOff === null && s8b.fragA === "FragA=6" && s8b.hostEls.join(",") === "frag-a,frag-b",
    `[${label}] Nested if false->true failed: ${JSON.stringify(s8b)}`,
  );

  // 5. Outer switch Tab.Nested -> Tab.List (keyed `each` directly inside match arm, with sub-view+match items!)
  await click("#go-list");
  const s9 = await readState();
  check(
    s9.fragA === null &&
      s9.rows.length === 3 &&
      s9.rows[0].txt === "N:Alpha" &&
      s9.rows[1].txt === "H:Beta" &&
      s9.rows[2].txt === "N:Gamma",
    `[${label}] Keyed each directly inside match arm mount failed: ${JSON.stringify(s9)}`,
  );

  // Click a row button inside sub-view inside match inside keyed `each` inside outer `match`!
  await click("#slot-host .row-item:nth-of-type(2) .row-btn");
  const s9b = await readState();
  check(s9b.statusPicked === "P=2", `[${label}] Row click inside each/sub-view/match failed: ${JSON.stringify(s9b)}`);

  // Toggle first row's inner match arm (Normal -> Highlight) in place!
  await click("#toggle-row1");
  const s9c = await readState();
  check(
    s9c.rows.length === 3 && s9c.rows[0].txt === "H:Alpha" && s9c.rows[0].cls.includes("row-hl"),
    `[${label}] Toggle row1 inner match arm failed: ${JSON.stringify(s9c)}`,
  );

  // Reverse keyed rows (tests dynamic-root `for` row reordering with `get nodes()`!)
  await click("#rev-rows");
  const s9d = await readState();
  check(
    s9d.rows.length === 3 &&
      s9d.rows[0].txt === "N:Gamma" &&
      s9d.rows[1].txt === "H:Beta" &&
      s9d.rows[2].txt === "H:Alpha",
    `[${label}] Reordering dynamic-root keyed rows failed: ${JSON.stringify(s9d)}`,
  );

  // Drop row id=1 (now at end after reverse)
  await click("#drop-row1");
  const s9e = await readState();
  check(
    s9e.rows.length === 2 && s9e.rows[0].txt === "N:Gamma" && s9e.rows[1].txt === "H:Beta",
    `[${label}] Dropping dynamic-root keyed row failed: ${JSON.stringify(s9e)}`,
  );

  // 6. Outer switch Tab.List -> Tab.Frag (fragment mixing h3 + frag_sub_view + dynamic p)
  await click("#go-frag");
  const s10 = await readState();
  check(
    s10.rows.length === 0 &&
      s10.hostEls.join(",") === "frag-head,frag-a,frag-b,frag-tail" &&
      s10.fragHead === "FragHead" &&
      s10.fragA === "FragA=6" &&
      s10.fragTail === "FragTail=6",
    `[${label}] Fragment arm ordering/mount failed: ${JSON.stringify(s10)}`,
  );
  await click("#frag-b");
  const s10b = await readState();
  check(
    s10b.fragA === "FragA=7" && s10b.fragTail === "FragTail=7",
    `[${label}] Fragment arm reactive click failed: ${JSON.stringify(s10b)}`,
  );

  // 6b. Pattern-bound match arm passing payload directly to sub-view + in-place payload update!
  await click("#go-detail");
  const s10c = await readState();
  check(
    s10c.detailInfo === "Detail#10:Item" && s10c.hostEls.join(",") === "detail-sub",
    `[${label}] Pattern-bound sub-view arm mount failed: ${JSON.stringify(s10c)}`,
  );
  await click("#detail-next");
  const s10d = await readState();
  check(
    s10d.detailInfo === "Detail#11:Item!" && s10d.hostEls.join(",") === "detail-sub",
    `[${label}] Pattern-bound sub-view arm in-place update failed: ${JSON.stringify(s10d)}`,
  );

  // 6c. Dynamic text(...) directly at the root of a match arm!
  await click("#go-text");
  const s10e = await readState();
  check(
    s10e.detailInfo === null && s10e.hostEls.length === 0 && s10e.hostText === "RawText=7",
    `[${label}] Dynamic text arm mount failed: ${JSON.stringify(s10e)}`,
  );

  // 7. Switch back to Tab.Home and verify ZERO leaked DOM elements OR comment anchors across all transitions!
  await click("#go-home");
  const s11 = await readState();
  check(
    s11.homeHeading === "Home:7" &&
      s11.leafInc === "LeafCount=7" &&
      s11.hostEls.join(",") === "home-sub" &&
      s11.hostNodeCount === initialHomeNodeCount &&
      s11.hostCommentCount === s0.hostCommentCount,
    `[${label}] Final return to Home leaked DOM/comment nodes: ${JSON.stringify(s11)} vs initial(nodes=${initialHomeNodeCount}, comments=${s0.hostCommentCount})`,
  );

  // 8. Full unmount check: destroy app and verify #root is completely empty!
  const rootAfterDestroy = await browser.evaluate<number>(`(() => {
    window.__tautMounted.destroy ? window.__tautMounted.destroy() : window.__tautMounted.unmount();
    return document.getElementById("root").childNodes.length;
  })()`);
  check(rootAfterDestroy === 0, `[${label}] Unmount left ${rootAfterDestroy} childNodes in #root`);

  // 9. Zero console/page errors!
  check(browser.consoleErrors.length === 0, `[${label}] Browser console errors: ${browser.consoleErrors.join(" | ")}`);
  check(browser.pageErrors.length === 0, `[${label}] Browser page errors: ${browser.pageErrors.join(" | ")}`);
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const root = mkTmp("taut_gap016_e2e_");
  console.log(`=== GAP-016 Direct Block-DOM Real-Chromium Regression Suite (${engine}, bin=${bin}) ===`);

  const appDir = join(root, "gap016_app");
  writeFiles(appDir, {
    "taut.toml": `[package]\nname = "gap016_app"\nversion = "0.1.0"\n`,
    "src/Gap016App/Main.tt": APP_SOURCE,
  });

  const chk = runBin(bin, ["check"], appDir);
  check(chk.status === 0, `tautc check failed: ${chk.stdout}\n${chk.stderr}`);

  // Build A: Plain `tautc build --js`
  const jsOutDir = join(root, "dist_js");
  const bJs = runBin(bin, ["build", "--js", appDir, "--out", jsOutDir]);
  check(bJs.status === 0, `tautc build --js failed: ${bJs.stdout}\n${bJs.stderr}`);
  const intJs = readFileSync(join(jsOutDir, "_internal/Gap016App.Main.mjs"), "utf8");
  check(!intJs.includes("_hp__da"), "Plain --js must NOT emit _hp__da");
  check(!intJs.includes("= _root;"), "Plain --js must NOT bind arm parent to _root");
  check(!intJs.includes(".create(null, _d)") && !intJs.includes(".create(null,_d)"), "Plain --js must NOT call sub-view .create(null, _d)");

  // Build B: Production `tautc build --spa --opt --no-sourcemap`
  const spaOutDir = join(root, "dist_spa");
  const bSpa = runBin(bin, ["build", "--spa", "--opt", "--no-sourcemap", "--out", spaOutDir, "--json"], appDir);
  check(bSpa.status === 0, `tautc build --spa --opt failed: ${bSpa.stdout}\n${bSpa.stderr}`);

  // Host HTML pages for both builds
  const hostDir = join(root, "host");
  mkdirSync(hostDir, { recursive: true });
  writeFileSync(
    join(hostDir, "plain.html"),
    `<!doctype html><html><head><meta charset="utf-8"><title>GAP-016 Plain --js</title></head><body><div id="root"></div><div id="root2"></div>
<script type="module">
import { mountGap016Demo, root_match_viewBlock } from "/js/Gap016App.Main.mjs";
window.__tautMounted = mountGap016Demo(document.getElementById("root"));
window.__tautRootMatch = { root_match_viewBlock };
</script></body></html>`,
    "utf8",
  );
  writeFileSync(
    join(hostDir, "spa.html"),
    `<!doctype html><html><head><meta charset="utf-8"><title>GAP-016 SPA --opt</title></head><body><div id="root"></div>
<script type="module">
import { mountSpa } from "/spa/app.mjs";
window.__tautMounted = mountSpa(document.getElementById("root"));
</script></body></html>`,
    "utf8",
  );

  const srv = await startTestServer({
    "/js/": jsOutDir,
    "/spa/": spaOutDir,
    "/host/": hostDir,
  });

  const browser = await CdpBrowser.launch();
  const browserPid = browser.pid;
  try {
    await runBrowserScenario(browser, "build --js", `${srv.url}/host/plain.html`);
    // Also test a top-level view whose very root is a match calling sub-views directly in #root2!
    const rootMatchRes = await browser.evaluate<any>(`(() => {
      const r2 = document.getElementById("root2");
      const dispatched = [];
      const blk = window.__tautRootMatch.root_match_viewBlock();
      blk.create(r2, (m) => dispatched.push(m));
      const base = { tab: { _tag: 0 }, leaf: 0, flag: true, count: 5, title: "RootT", picked: 0, rows: [] };
      blk.patch({ ...base, sub: 0 });
      const h1 = r2.querySelector("#home-heading")?.textContent?.trim() || null;
      const b1 = r2.querySelector("#leaf-inc");
      b1?.click();
      blk.patch({ ...base, sub: 1, count: 6 });
      const a1 = r2.querySelector("#about-title")?.textContent?.trim() || null;
      const hAfter = r2.querySelector("#home-heading");
      blk.destroy();
      return { h1, a1, hAfterNull: hAfter === null, dispatchedLen: dispatched.length, remaining: r2.childNodes.length };
    })()`);
    check(
      rootMatchRes.h1 === "Home:5" &&
        rootMatchRes.a1 === "About:RootT:6" &&
        rootMatchRes.hAfterNull === true &&
        rootMatchRes.dispatchedLen === 1 &&
        rootMatchRes.remaining === 0,
      `Root-level match view in #root2 failed: ${JSON.stringify(rootMatchRes)}`,
    );
    check(browser.getErrors().length === 0, `Root-level match view errors: ${browser.getErrors().join(" | ")}`);
    await runBrowserScenario(browser, "build --spa --opt", `${srv.url}/host/spa.html`);
  } finally {
    await browser.close();
    await srv.close();
  }

  const orphanChromium = countChromiumByPid(browserPid);
  const zombieZ3 = countZombieZ3();
  check(orphanChromium === 0, `Orphan Chromium process detected: pid=${browserPid}`);
  check(zombieZ3 === 0, `Zombie z3 processes detected: ${zombieZ3}`);

  for (const d of temps) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {}
  }

  console.log(
    `diff_gap_016_dom (${engine}): ${passed} passed, ${failed} failed (zombieZ3=${zombieZ3}, orphanChromium=${orphanChromium})`,
  );
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
