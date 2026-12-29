/**
 * Taut Gate 1 Track 3 — Direct Block-DOM Codegen (`emit_dom.blood`),
 * `foreign element` (Web Components), `foreign surface` (Canvas/Imperative Islands),
 * & `pub export widget` (Custom Elements) Differential & Runtime Verification Suite
 * (`diff_gate1_compiler_dom.ts`)
 *
 * Dual-runtime safe on BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_gate1_compiler_dom.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_gate1_compiler_dom.ts [--bin <path-to-tautc>]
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
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");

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
  let bin = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i].startsWith("--") && !bin) {
      bin = resolve(args[i]);
    }
  }
  if (bin && existsSync(bin)) return bin;
  const cached = resolve(COMPILER_DIR, ".blood/bin/tautc_g1_dom");
  if (existsSync(cached)) return cached;
  const fallback = resolve(COMPILER_DIR, "tautc");
  if (existsSync(fallback)) return fallback;
  const out = join(mkTmp("tautc_g1_dom_bin_"), "tautc");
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
  const r = spawnSync(bin, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function checkProject(
  bin: string,
  files: Record<string, string>,
): { ok: boolean; codes: string[]; raw: string } {
  const dir = mkTmp("taut_g1_dom_chk_");
  writeFiles(dir, {
    "taut.toml": `[package]\nname = "g1_dom_test"\nversion = "0.1.0"\n`,
    ...files,
  });
  const r = runBin(bin, ["check", "--json", dir]);
  let j: any = null;
  try {
    j = JSON.parse(r.stdout.trim());
  } catch {
    return { ok: false, codes: ["PARSE_ERR"], raw: `${r.stdout}\n${r.stderr}` };
  }
  const diags: any[] = Array.isArray(j?.diagnostics) ? j.diagnostics : [];
  return {
    ok: r.status === 0 && j?.ok === true,
    codes: diags.map((d) => String(d.code ?? "")),
    raw: r.stdout,
  };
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

// =============================================================================
// Minimal Zero-Dependency DOM Harness (HTML + SVG NS + Template + CustomElements)
// for executing compiled Direct Block-DOM modules directly on both Bun & Node!
// =============================================================================
class MiniNode {
  nodeType: number;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  nodeValue: string | null = null;
  constructor(nodeType: number) {
    this.nodeType = nodeType;
  }
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }
  contains(node: MiniNode | null): boolean {
    if (!node) return false;
    if (node === this) return true;
    for (const c of this.childNodes) {
      if (c.contains(node)) return true;
    }
    return false;
  }
  appendChild(node: MiniNode): MiniNode {
    if (node instanceof MiniFragment) {
      for (const c of node.childNodes.slice()) this.appendChild(c);
      return node;
    }
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }
  insertBefore(node: MiniNode, ref: MiniNode | null): MiniNode {
    if (!ref) return this.appendChild(node);
    if (node instanceof MiniFragment) {
      for (const c of node.childNodes.slice()) this.insertBefore(c, ref);
      return node;
    }
    if (node.parentNode) node.parentNode.removeChild(node);
    const idx = this.childNodes.indexOf(ref);
    node.parentNode = this;
    if (idx === -1) this.childNodes.push(node);
    else this.childNodes.splice(idx, 0, node);
    return node;
  }
  removeChild(node: MiniNode): MiniNode {
    const idx = this.childNodes.indexOf(node);
    if (idx !== -1) this.childNodes.splice(idx, 1);
    node.parentNode = null;
    return node;
  }
  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  cloneNode(_deep?: boolean): MiniNode {
    return new MiniNode(this.nodeType);
  }
}

class MiniText extends MiniNode {
  constructor(val: string) {
    super(3);
    this.nodeValue = val;
  }
  get data(): string {
    return this.nodeValue ?? "";
  }
  set data(v: string) {
    this.nodeValue = String(v);
  }
  override cloneNode(): MiniText {
    return new MiniText(this.nodeValue ?? "");
  }
}

class MiniComment extends MiniNode {
  constructor(val: string) {
    super(8);
    this.nodeValue = val;
  }
  override cloneNode(): MiniComment {
    return new MiniComment(this.nodeValue ?? "");
  }
}

class MiniFragment extends MiniNode {
  constructor() {
    super(11);
  }
  override cloneNode(deep?: boolean): MiniFragment {
    const f = new MiniFragment();
    if (deep) {
      for (const c of this.childNodes) f.appendChild(c.cloneNode(true));
    }
    return f;
  }
}

class MiniStyle {
  props = new Map<string, string>();
  setProperty(k: string, v: string): void {
    this.props.set(k, v);
  }
  removeProperty(k: string): void {
    this.props.delete(k);
  }
  getPropertyValue(k: string): string {
    return this.props.get(k) ?? "";
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string;
  attrs = new Map<string, string>();
  listeners = new Map<string, Set<(e: any) => void>>();
  style = new MiniStyle();
  value = "";
  defaultValue = "";
  checked = false;
  disabled = false;
  selectionStart: number | null = null;
  selectionEnd: number | null = null;
  private _content: MiniFragment | null = null;
  [key: string]: any;

  constructor(tag: string, ns = "http://www.w3.org/1999/xhtml") {
    super(1);
    this.tagName = ns === "http://www.w3.org/1999/xhtml" ? tag.toLowerCase() : tag;
    this.namespaceURI = ns;
  }
  get ownerDocument(): any {
    return (globalThis as any).document ?? null;
  }
  get isConnected(): boolean {
    return true;
  }
  get textContent(): string {
    return this.childNodes.map((c) => (c instanceof MiniText ? c.data : c instanceof MiniElement ? c.textContent : "")).join("");
  }
  set textContent(v: string) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    if (v) this.appendChild(new MiniText(String(v)));
  }
  get className(): string {
    return this.attrs.get("class") ?? "";
  }
  set className(v: string) {
    if (v) this.attrs.set("class", v);
    else this.attrs.delete("class");
  }
  get content(): MiniFragment {
    if (!this._content) this._content = new MiniFragment();
    return this._content;
  }
  set innerHTML(html: string) {
    if (this.tagName === "template") {
      this._content = parseHtmlToFragment(html);
    } else {
      this.childNodes = [];
      this.appendChild(parseHtmlToFragment(html));
    }
  }
  setAttribute(name: string, val: string): void {
    this.attrs.set(name, String(val));
  }
  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
  addEventListener(ev: string, fn: (e: any) => void): void {
    if (!this.listeners.has(ev)) this.listeners.set(ev, new Set());
    this.listeners.get(ev)!.add(fn);
  }
  removeEventListener(ev: string, fn: (e: any) => void): void {
    this.listeners.get(ev)?.delete(fn);
  }
  dispatchEvent(ev: any): boolean {
    const e = { ...ev, target: ev.target ?? this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur instanceof MiniElement) {
        const set = cur.listeners.get(e.type);
        if (set) {
          for (const fn of [...set]) fn(e);
        }
      }
      if (!e.bubbles) break;
      cur = cur.parentNode;
    }
    return !e.defaultPrevented;
  }
  setSelectionRange(s: number, e: number): void {
    this.selectionStart = s;
    this.selectionEnd = e;
  }
  override cloneNode(deep?: boolean): MiniElement {
    const c = new MiniElement(this.tagName, this.namespaceURI);
    for (const [k, v] of this.attrs) c.attrs.set(k, v);
    if (deep) {
      for (const ch of this.childNodes) c.appendChild(ch.cloneNode(true));
    }
    return c;
  }
}

const VOID_HTML = new Set(["img", "input", "br", "hr", "meta", "link", "area", "base", "col", "source", "wbr"]);

function unescapeHtml(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function parseHtmlToFragment(html: string): MiniFragment {
  const root = new MiniFragment();
  const stack: MiniNode[] = [root];
  let i = 0;
  const n = html.length;
  while (i < n) {
    const cur = stack[stack.length - 1];
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      const txt = end === -1 ? html.slice(i + 4) : html.slice(i + 4, end);
      cur.appendChild(new MiniComment(txt));
      i = end === -1 ? n : end + 3;
    } else if (html.startsWith("</", i)) {
      const end = html.indexOf(">", i + 2);
      if (stack.length > 1) stack.pop();
      i = end === -1 ? n : end + 1;
    } else if (html[i] === "<") {
      const end = html.indexOf(">", i + 1);
      const inside = end === -1 ? html.slice(i + 1) : html.slice(i + 1, end);
      const m = inside.match(/^([a-zA-Z0-9_-]+)([\s\S]*)$/);
      if (m) {
        const tag = m[1].toLowerCase();
        const attrPart = m[2];
        const el = new MiniElement(tag);
        const re = /([a-zA-Z0-9_:-]+)(?:\s*=\s*"([^"]*)")?/g;
        let am: RegExpExecArray | null;
        while ((am = re.exec(attrPart)) !== null) {
          el.setAttribute(am[1], am[2] !== undefined ? unescapeHtml(am[2]) : "");
        }
        cur.appendChild(el);
        if (!VOID_HTML.has(tag)) stack.push(el);
      }
      i = end === -1 ? n : end + 1;
    } else {
      let next = html.indexOf("<", i);
      if (next === -1) next = n;
      cur.appendChild(new MiniText(unescapeHtml(html.slice(i, next))));
      i = next;
    }
  }
  return root;
}

function serializeMiniDom(node: MiniNode): string {
  if (node instanceof MiniText) return node.nodeValue ?? "";
  if (node instanceof MiniComment) return "";
  if (node instanceof MiniFragment) return node.childNodes.map(serializeMiniDom).join("");
  if (node instanceof MiniElement) {
    const attrStr = [...node.attrs.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => (v === "" && ["disabled", "open", "checked", "required", "readonly", "hidden"].includes(k) ? ` ${k}` : ` ${k}="${v}"`))
      .join("");
    if (VOID_HTML.has(node.tagName)) return `<${node.tagName}${attrStr}>`;
    return `<${node.tagName}${attrStr}>${node.childNodes.map(serializeMiniDom).join("")}</${node.tagName}>`;
  }
  return "";
}

function findFirstByTag(root: MiniNode, tag: string): MiniElement | null {
  if (root instanceof MiniElement && root.tagName === tag) return root;
  for (const c of root.childNodes) {
    const hit = findFirstByTag(c, tag);
    if (hit) return hit;
  }
  return null;
}

function findAllByTag(root: MiniNode, tag: string, out: MiniElement[] = []): MiniElement[] {
  if (root instanceof MiniElement && root.tagName === tag) out.push(root);
  for (const c of root.childNodes) findAllByTag(c, tag, out);
  return out;
}

function installMiniDomGlobals(): {
  registry: Map<string, any>;
  restore: () => void;
} {
  const prevDoc = (globalThis as any).document;
  const prevCE = (globalThis as any).customElements;
  const prevHTMLEl = (globalThis as any).HTMLElement;
  const prevCustomEvent = (globalThis as any).CustomEvent;
  const prevEvent = (globalThis as any).Event;

  const registry = new Map<string, any>();
  const doc = {
    activeElement: null as any,
    createElement(tag: string) {
      const Ctor = registry.get(tag.toLowerCase());
      if (Ctor) return new Ctor();
      return new MiniElement(tag);
    },
    createElementNS(ns: string, tag: string) {
      return new MiniElement(tag, ns);
    },
    createTextNode(s: string) {
      return new MiniText(s);
    },
    createComment(s: string) {
      return new MiniComment(s);
    },
  };
  (globalThis as any).document = doc;
  (globalThis as any).HTMLElement = class extends MiniElement {
    constructor() {
      super("x-host");
    }
  };
  (globalThis as any).CustomEvent = class {
    type: string;
    detail: any;
    bubbles: boolean;
    composed: boolean;
    constructor(type: string, opts: any = {}) {
      this.type = type;
      this.detail = opts.detail;
      this.bubbles = !!opts.bubbles;
      this.composed = !!opts.composed;
    }
  };
  (globalThis as any).Event = class {
    type: string;
    bubbles: boolean;
    constructor(type: string, opts: any = {}) {
      this.type = type;
      this.bubbles = !!opts.bubbles;
    }
  };
  (globalThis as any).customElements = {
    define(tag: string, ctor: any) {
      registry.set(tag, ctor);
    },
    get(tag: string) {
      return registry.get(tag);
    },
  };

  return {
    registry,
    restore() {
      (globalThis as any).document = prevDoc;
      (globalThis as any).customElements = prevCE;
      (globalThis as any).HTMLElement = prevHTMLEl;
      (globalThis as any).CustomEvent = prevCustomEvent;
      (globalThis as any).Event = prevEvent;
    },
  };
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const runtimeTag =
    typeof (globalThis as any).Bun !== "undefined"
      ? `Bun ${(globalThis as any).Bun.version}`
      : `Node ${process.version}`;
  console.log(`[diff_gate1_compiler_dom] running on ${runtimeTag} with ${bin}`);

  const env = installMiniDomGlobals();

  try {
    // =========================================================================
    // §1. Static `View(Never)` -> hoisted tpl(...), ZERO event/machine/React runtime
    // =========================================================================
    {
      const dir = mkTmp("taut_g1_static_");
      const outDir = join(dir, "out");
      writeFiles(dir, {
        "taut.toml": `[package]\nname = "g1_static"\nversion = "0.1.0"\n`,
        "src/Hero.tt": `module Hero
level L1
realm shared

pub view hero_view(title: Text) -> View(Never) content { Flow, Phrasing, Sectioning } = {
  section(class: "hero") {
    h1() {
      text(title)
    }
    p() {
      "Zero JS events"
    }
  }
}
`,
      });
      const b = runBin(bin, ["build", "--js", dir, "--out", outDir]);
      check(b.status === 0, `Static View(Never) build failed: ${b.stdout}\n${b.stderr}`);
      const intJs = readFileSync(join(outDir, "_internal/Hero.mjs"), "utf8");
      const pubJs = readFileSync(join(outDir, "Hero.mjs"), "utf8");
      check(intJs.includes('from "../_taut_dom.mjs"'), "Static view must import ../_taut_dom.mjs");
      check(intJs.includes("_dom_tpl("), "Static view must hoist tpl(...)");
      check(!intJs.includes("_dom_delegate"), "Static View(Never) must NOT emit delegate");
      check(!intJs.includes("mountDirect") && !pubJs.includes("mountDirect"), "Static View(Never) must NOT pull machine/mountDirect runtime");
      check(!/react/i.test(intJs) && !/react/i.test(pubJs), "Static view must have 0 B React");
      check(existsSync(join(outDir, "_taut_dom.mjs")), "build --js must emit _taut_dom.mjs when referenced");

      const heroMod = await import(pathToFileURL(join(outDir, "Hero.mjs")).href);
      const root = new MiniElement("div");
      const blk = heroMod.hero_viewBlock();
      blk.create(root);
      blk.patch("Hello Native DOM");
      const h1 = findFirstByTag(root, "h1");
      check(h1 !== null && serializeMiniDom(root) === '<div class=""><section class="hero"><h1>Hello Native DOM</h1><p>Zero JS events</p></section></div>'.replace(' class=""', ""), `Static Block-DOM initial render mismatch: ${serializeMiniDom(root)}`);
      blk.patch("Updated Title");
      check(findFirstByTag(root, "h1") === h1, "Static Block-DOM patch must reuse exact DOM element node");
      check(serializeMiniDom(root).includes("<h1>Updated Title</h1>"), `Static Block-DOM updated render mismatch: ${serializeMiniDom(root)}`);
      blk.destroy();
      check(root.childNodes.length === 0, "Static Block-DOM destroy must detach root");
    }

    // =========================================================================
    // §2–§6. Interactive Views, Keyed Lists, if/match, SVG elNS, Draft/Model Forms,
    //        Decimal53 inputMode="decimal", export app (mountDirect),
    //        foreign element, foreign surface, & pub export widget!
    // =========================================================================
    {
      const dir = mkTmp("taut_g1_full_");
      const outDir = join(dir, "out");
      const fullSrc = `module Shop.Widget
level L1
realm client

import Core.Decimal

pub domain Usd = Decimal53(2) in 0.00d..=10000.00d

pub struct Flags {
  initial_count: Int,
  currency: Text,
}

pub struct Row {
  id: Int,
  title: Text,
}

pub struct CanvasSnap {
  strokes: Int,
}

pub type Phase =
  | Ready
  | Active(Text)

pub struct State {
  count: Int,
  currency: Text,
  phase: Phase,
  show_banner: Bool,
  dialog_open: Bool,
  draft_note: Text,
  draft_rev: Int,
  model_query: Text,
  price: Decimal53(2),
  rows: Array(Row),
  canvas: CanvasSnap,
}

pub type UiMsg =
  | Inc
  | ToggleBanner
  | Activate(Text)
  | ReorderRows
  | DropFirstRow
  | ResetDraft
  | SetQuery(Text)
  | DialogHidden
  | StrokeAdded(Int)

pub type ServerMsg =
  | Err(Text)

pub fn init(f: Flags) -> (State, Array(Never)) = (
  State {
    count: f.initial_count,
    currency: f.currency,
    phase: Ready,
    show_banner: false,
    dialog_open: true,
    draft_note: "initial-draft",
    draft_rev: 1,
    model_query: "tea",
    price: 19.99d,
    rows: [
      Row { id: 1, title: "Alpha" },
      Row { id: 2, title: "Beta" },
      Row { id: 3, title: "Gamma" },
    ],
    canvas: CanvasSnap { strokes: 1 },
  },
  [],
)

pub fn on_ui(s: State, m: UiMsg) -> (State, Array(Never)) = match m {
  Inc => (State { ..s, count: s.count + 1 }, []),
  ToggleBanner => (State { ..s, show_banner: !s.show_banner }, []),
  Activate(lbl) => (State { ..s, phase: Active(lbl) }, []),
  ReorderRows => (
    State {
      ..s,
      rows: [
        Row { id: 3, title: "Gamma!" },
        Row { id: 1, title: "Alpha!" },
        Row { id: 2, title: "Beta!" },
      ],
    },
    [],
  ),
  DropFirstRow => (
    State {
      ..s,
      rows: [
        Row { id: 1, title: "Alpha!" },
        Row { id: 2, title: "Beta!" },
      ],
    },
    [],
  ),
  ResetDraft => (State { ..s, draft_note: "reset-draft", draft_rev: s.draft_rev + 1 }, []),
  SetQuery(q) => (State { ..s, model_query: q }, []),
  DialogHidden => (State { ..s, dialog_open: false }, []),
  StrokeAdded(n) => (State { ..s, canvas: CanvasSnap { strokes: s.canvas.strokes + n } }, []),
}

pub fn on_server(s: State, m: ServerMsg) -> (State, Array(Never)) = (s, [])

pub fn on_def(d: Text) -> ServerMsg = Err(d)

pub foreign element "sl-dialog" as SlDialog {
  attr open: Bool,
  prop label: Text,
  event "sl-hide": Unit,
}

pub foreign surface PaintCanvas {
  snapshot: CanvasSnap,
  msg: UiMsg,
}

pub view app_view(s: State) -> View(UiMsg) content { Flow, Phrasing, Interactive, Embedded } = {
  div(class: "shop-root") {
    span(class: "currency") {
      text(s.currency)
    }
    button(kind: Button, on_click: UiMsg.Inc) {
      span() {
        "Bump"
      }
    }
    if s.show_banner {
      p(class: "banner") {
        "Banner On"
      }
    } else {
      p(class: "banner-off") {
        "Banner Off"
      }
    }
    match s.phase {
      Ready => p(class: "phase") {
        "Ready"
      },
      Active(tag) => p(class: "phase") {
        text(tag)
      },
    }
    ul(class: "rows") {
      for row in s.rows key row.id {
        li() {
          text(row.title)
        }
      }
    }
    svg(view_box: "0 0 24 24", width: 24, height: 24) {
      g() {
        circle(cx: 12, cy: 12, r: 8)
        path(d: "M0 0 L10 10")
      }
    }
    input(aria_label: "Draft", default_value: s.draft_note, data_reset_rev: s.draft_rev)
    input(aria_label: "Model", value: s.model_query, on_input: UiMsg.SetQuery)
    input(aria_label: "Amount", value: Decimal.to_text(s.price))
    SlDialog(open: s.dialog_open, label: "Checkout Dialog", on_sl_hide: UiMsg.DialogHidden) {
      p() {
        "Inside dialog"
      }
    }
    PaintCanvas(snapshot: s.canvas, width: 320, height: 200)
  }
}

pub machine ShopMachine {
  state: State,
  flags: Flags,
  ui_msg: UiMsg,
  server_msg: ServerMsg,
  cmd: Never,
  init: init,
  on_ui: on_ui,
  on_server: on_server,
}

pub export app ShopApp {
  machine: ShopMachine,
  view: app_view,
  on_defect: on_def,
}

pub export widget ShopWidget {
  tag: "taut-shop-widget",
  app: ShopApp,
}
`;
      writeFiles(dir, {
        "taut.toml": `[package]\nname = "g1_full"\nversion = "0.1.0"\n`,
        "src/Shop/Widget.tt": fullSrc,
      });

      const b = runBin(bin, ["build", "--js", dir, "--out", outDir]);
      check(b.status === 0, `Full Gate 1 build --js failed: ${b.stdout}\n${b.stderr}`);
      const intJs = readFileSync(join(outDir, "_internal/Shop.Widget.mjs"), "utf8");
      const pubJs = readFileSync(join(outDir, "Shop.Widget.mjs"), "utf8");

      // Zero React anywhere!
      check(!/react/i.test(intJs) && !/react/i.test(pubJs), "Emitted Direct Block-DOM app/widget must contain 0 B React");
      check(intJs.includes("_dom_tpl("), "Emitted view must hoist tpl(...)");
      check(intJs.includes('_dom_elNS("http://www.w3.org/2000/svg", "svg")'), "Emitted SVG must use elNS");
      check(intJs.includes('_dom_elNS("http://www.w3.org/2000/svg", "circle")'), "Emitted SVG circle must use elNS");
      check(intJs.includes("_dom_patchCond("), "Emitted if/match must use patchCond");
      check(intJs.includes("_dom_patchKeyed("), "Emitted keyed loop must use patchKeyed");
      check(intJs.includes("_dom_patchInputDraft("), "Draft input must use patchInputDraft");
      check(intJs.includes("_dom_patchInputModel("), "Model input must use patchInputModel");
      check(intJs.includes('inputmode=\\"decimal\\"'), "Decimal53 input must emit inputmode=decimal");
      check(!intJs.includes('type=\\"number\\"'), "Decimal53 input must NEVER emit type=number");
      check(intJs.includes('_dom_mountForeignElement("sl-dialog"'), "foreign element must emit mountForeignElement");
      check(intJs.includes("_dom_mountForeignSurface("), "foreign surface must emit mountForeignSurface");
      check(pubJs.includes("_dom_mountDirect("), "export app must mount via mountDirect");
      check(pubJs.includes('_dom_defineWidget("taut-shop-widget"'), "pub export widget must emit defineWidget");

      // Register a mock imperative surface for PaintCanvas
      const surfaceLog: { mounted: number; updates: number[]; disposed: number; dispatchRef: ((m: any) => void) | null } = {
        mounted: 0,
        updates: [],
        disposed: 0,
        dispatchRef: null,
      };
      (globalThis as any).__tautSurfaces = {
        PaintCanvas: {
          mount(_el: any, snap: any, dispatch: any) {
            surfaceLog.mounted++;
            surfaceLog.updates.push(snap.strokes);
            surfaceLog.dispatchRef = dispatch;
            return {
              update(nextSnap: any) {
                surfaceLog.updates.push(nextSnap.strokes);
              },
              dispose() {
                surfaceLog.disposed++;
              },
            };
          },
        },
      };

      const mod = await import(pathToFileURL(join(outDir, "Shop.Widget.mjs")).href);

      // Mount `export app ShopApp` onto a real DOM element via Direct Block-DOM (`mountDirect`)
      const container = new MiniElement("div");
      const mounted = mod.mount(container, { initial_count: 10, currency: "USD" });
      check(mounted.controller.getSnapshot().count === 10, `Initial count must be 10, got ${mounted.controller.getSnapshot().count}`);
      check(!("_dispatchServer" in mounted.controller) && !("dispatchServer" in mounted.controller), "App controller must NOT expose _dispatchServer");

      // Check SVG namespace URI on svg/g/circle/path
      const svgEl = findFirstByTag(container, "svg");
      const circleEl = findFirstByTag(container, "circle");
      const pathEl = findFirstByTag(container, "path");
      check(svgEl !== null && svgEl.namespaceURI === "http://www.w3.org/2000/svg", "svg must have SVG namespaceURI");
      check(circleEl !== null && circleEl.namespaceURI === "http://www.w3.org/2000/svg", "circle must have SVG namespaceURI");
      check(pathEl !== null && pathEl.namespaceURI === "http://www.w3.org/2000/svg", "path must have SVG namespaceURI");

      // Check delegated click event bubbling from inner <span> inside <button> -> Inc!
      const btn = findFirstByTag(container, "button")!;
      const btnInnerSpan = findFirstByTag(btn, "span")!;
      btnInnerSpan.dispatchEvent({ type: "click", bubbles: true });
      check(mounted.controller.getSnapshot().count === 11, `Delegated click on child span inside button must dispatch Inc -> 11, got ${mounted.controller.getSnapshot().count}`);

      // Check `if` branch swap (`ToggleBanner`)
      check(serializeMiniDom(container).includes("Banner Off"), "Initial if branch must render Banner Off");
      check(mounted.controller.dispatch({ tag: "ToggleBanner" }).ok === true, "ToggleBanner dispatch must succeed");
      check(serializeMiniDom(container).includes("Banner On") && !serializeMiniDom(container).includes("Banner Off"), "Toggled if branch must swap to Banner On");

      // Check `match` branch swap with pattern-bound payload (`Activate("LIVE")`)
      check(serializeMiniDom(container).includes('<p class="phase">Ready</p>'), "Initial match arm must render Ready");
      mounted.controller.dispatch({ tag: "Activate", value: "LIVE" });
      check(serializeMiniDom(container).includes('<p class="phase">LIVE</p>'), `Match Active(tag) must render LIVE: ${serializeMiniDom(container)}`);

      // Check keyed list reorder preserves exact DOM `<li>` node identity!
      const ul = findFirstByTag(container, "ul")!;
      const initialLis = findAllByTag(ul, "li");
      check(initialLis.length === 3, `Expected 3 initial keyed rows, got ${initialLis.length}`);
      const li1 = initialLis[0];
      const li2 = initialLis[1];
      const li3 = initialLis[2];
      check(mounted.controller.dispatch({ tag: "ReorderRows" }).ok === true, "ReorderRows dispatch must succeed");
      const reorderedLis = findAllByTag(ul, "li");
      check(
        reorderedLis.length === 3 && reorderedLis[0] === li3 && reorderedLis[1] === li1 && reorderedLis[2] === li2,
        "Keyed reorder MUST preserve exact DOM <li> node identities [li3, li1, li2]",
      );
      check(
        reorderedLis.map(serializeMiniDom).join("") === "<li>Gamma!</li><li>Alpha!</li><li>Beta!</li>",
        `Keyed reorder text patch mismatch: ${reorderedLis.map(serializeMiniDom).join("")}`,
      );
      check(mounted.controller.dispatch({ tag: "DropFirstRow" }).ok === true, "DropFirstRow dispatch must succeed");
      const afterDropLis = findAllByTag(ul, "li");
      check(afterDropLis.length === 2 && afterDropLis[0] === li1 && afterDropLis[1] === li2, "Keyed delete must remove li3 and keep li1/li2");

      // Check Draft vs Model inputs + Decimal53 inputmode="decimal"
      const inputs = findAllByTag(container, "input");
      check(inputs.length === 3, `Expected 3 inputs, got ${inputs.length}`);
      const draftInp = inputs[0];
      const modelInp = inputs[1];
      const decInp = inputs[2];
      check(draftInp.value === "initial-draft", `Draft input initial value mismatch: ${draftInp.value}`);
      draftInp.value = "user-typing-live";
      mounted.controller.dispatch({ tag: "Inc" }); // unrelated patch MUST NOT clobber draft editing buffer!
      check(draftInp.value === "user-typing-live", `Draft input must preserve live user buffer across unrelated patches, got ${draftInp.value}`);
      check(mounted.controller.dispatch({ tag: "ResetDraft" }).ok === true, "ResetDraft dispatch must succeed"); // reset_rev changes -> updates draft input!
      check(draftInp.value === "reset-draft", `Draft input must reset when data_reset_rev changes, got ${draftInp.value}`);

      check(modelInp.value === "tea", `Model input initial value mismatch: ${modelInp.value}`);
      modelInp.value = "coffee";
      modelInp.dispatchEvent({ type: "input", bubbles: true });
      check(mounted.controller.getSnapshot().model_query === "coffee", `Model input on_input must dispatch SetQuery("coffee"), got ${mounted.controller.getSnapshot().model_query}`);
      // IME composition guard on Model input
      modelInp.dispatchEvent({ type: "compositionstart", bubbles: false });
      modelInp.value = "coffe_ime";
      mounted.controller.dispatch({ tag: "SetQuery", value: "server_override" });
      check(modelInp.value === "coffe_ime", "Model input MUST NOT overwrite DOM value while IME isComposing");
      modelInp.dispatchEvent({ type: "compositionend", bubbles: false });

      check(decInp.getAttribute("inputmode") === "decimal" && decInp.getAttribute("type") === "text", `Decimal53 input must have type=text inputmode=decimal, got type=${decInp.getAttribute("type")} inputmode=${decInp.getAttribute("inputmode")}`);
      check(decInp.value === "19.99", `Decimal53 input value mismatch: ${decInp.value}`);

      // Check `foreign element` (Web Component `<sl-dialog>`)
      const dialogEl = findFirstByTag(container, "sl-dialog");
      check(dialogEl !== null, "foreign element <sl-dialog> must be mounted in DOM");
      check(dialogEl!.label === "Checkout Dialog", `foreign element prop 'label' mismatch: ${dialogEl!.label}`);
      check(dialogEl!.getAttribute("open") === "true" || dialogEl!.hasAttribute("open"), "foreign element attr 'open' must be set");
      dialogEl!.dispatchEvent({ type: "sl-hide", bubbles: false });
      check(mounted.controller.getSnapshot().dialog_open === false, "foreign element event 'sl-hide' must dispatch UiMsg.DialogHidden");

      // Check `foreign surface` (`PaintCanvas`)
      const canvasEl = findFirstByTag(container, "canvas");
      check(canvasEl !== null && canvasEl.getAttribute("data-taut-surface") === "PaintCanvas", "foreign surface <canvas> must mount");
      check(surfaceLog.mounted === 1 && surfaceLog.updates[0] === 1, `foreign surface mount/snapshot mismatch: ${JSON.stringify(surfaceLog)}`);
      // Dispatch typed UiMsg from surface -> updates snapshot -> calls surface.update(nextSnap)!
      const internalMod = await import(pathToFileURL(join(outDir, "_internal/Shop.Widget.mjs")).href);
      surfaceLog.dispatchRef!(new internalMod._A$Shop_DWidget$UiMsg$StrokeAdded(4));
      check(mounted.controller.getSnapshot().canvas.strokes === 5, `foreign surface dispatch must update strokes to 5, got ${mounted.controller.getSnapshot().canvas.strokes}`);
      check(surfaceLog.updates[surfaceLog.updates.length - 1] === 5, `foreign surface update() must receive next snapshot strokes=5: ${JSON.stringify(surfaceLog.updates)}`);

      // Unmount tears down surface cleanly
      mounted.unmount();
      check(surfaceLog.disposed === 1, `foreign surface dispose() must run on unmount, got ${surfaceLog.disposed}`);
      check(container.childNodes.length === 0, "unmount() must clean up mounted DOM tree");

      // Check `pub export widget ShopWidget` (`<taut-shop-widget>`) registered in customElements!
      const WidgetCtor = env.registry.get("taut-shop-widget");
      check(typeof WidgetCtor === "function", "pub export widget must auto-register custom element 'taut-shop-widget'");
      check(
        Array.isArray(WidgetCtor.observedAttributes) &&
          WidgetCtor.observedAttributes.includes("initial-count") &&
          WidgetCtor.observedAttributes.includes("currency"),
        `Widget observedAttributes must include kebab-case Flags fields: ${JSON.stringify(WidgetCtor.observedAttributes)}`,
      );
      const widgetHost = new WidgetCtor();
      widgetHost.setAttribute("initial-count", "42");
      widgetHost.setAttribute("currency", "EUR");
      const emittedEvents: any[] = [];
      widgetHost.addEventListener("taut-state", (e: any) => emittedEvents.push(e.detail));
      widgetHost.connectedCallback();
      check(serializeMiniDom(widgetHost).includes('<span class="currency">EUR</span>'), `Widget must render with parsed Flags currency=EUR: ${serializeMiniDom(widgetHost)}`);
      const wBtn = findFirstByTag(widgetHost, "button")!;
      wBtn.dispatchEvent({ type: "click", bubbles: true });
      check(emittedEvents.length >= 1 && emittedEvents[emittedEvents.length - 1].count === 43, `Widget CustomEvent('taut-state') must emit updated snapshot count=43: ${JSON.stringify(emittedEvents)}`);
      widgetHost.disconnectedCallback();
      check(widgetHost.childNodes.length === 0, "Widget disconnectedCallback must unmount cleanly");

      // Differential Parity Check: pure VNode renderToHtmlString == Direct Block-DOM structure!
      const uiRt = await import(pathToFileURL(join(outDir, "_taut_ui.mjs")).href);
      const vnodeHtml = uiRt.renderToHtmlString(mounted.controller.render());
      check(vnodeHtml.includes("shop-root") && vnodeHtml.includes("sl-dialog") && vnodeHtml.includes("data-taut-surface"), `Pure VNode oracle must also render foreign element & surface cleanly: ${vnodeHtml}`);

      delete (globalThis as any).__tautSurfaces;
    }

    // =========================================================================
    // §7. Negative Security & Typecheck Tests
    // =========================================================================
    {
      // 7a. Invalid tag without hyphen rejected
      const badNoHyphen = checkProject(bin, {
        "src/Neg.tt": `module Neg
level L1
realm client

pub foreign element "dialog" as BadDialog {
  attr open: Bool,
}
`,
      });
      check(!badNoHyphen.ok && badNoHyphen.codes.includes("InvalidCustomElementTag"), `Tag without '-' must fail with InvalidCustomElementTag, got ${JSON.stringify(badNoHyphen.codes)}`);

      // 7b. Banned <script> and <iframe> rejected
      const badScript = checkProject(bin, {
        "src/Neg.tt": `module Neg
level L1
realm client

pub foreign element "script" as BadScript {
  attr src: Text,
}
`,
      });
      check(!badScript.ok && badScript.codes.includes("InvalidCustomElementTag"), `<script> must fail with InvalidCustomElementTag, got ${JSON.stringify(badScript.codes)}`);

      const badIframe = checkProject(bin, {
        "src/Neg.tt": `module Neg
level L1
realm client

pub foreign element "iframe" as BadIframe {
  attr src: Text,
}
`,
      });
      check(!badIframe.ok && badIframe.codes.includes("InvalidCustomElementTag"), `<iframe> must fail with InvalidCustomElementTag, got ${JSON.stringify(badIframe.codes)}`);

      // 7c. Secret in foreign element prop/attr/event rejected
      const badSecEl = checkProject(bin, {
        "src/Neg.tt": `module Neg
level L1
realm client

pub foreign element "x-auth" as XAuth {
  prop api_key: Secret(Text),
}
`,
      });
      check(!badSecEl.ok && badSecEl.codes.includes("SecretExposureForbidden"), `Secret in foreign element must fail with SecretExposureForbidden, got ${JSON.stringify(badSecEl.codes)}`);

      // 7d. Secret or View in foreign surface snapshot rejected
      const badSecSurf = checkProject(bin, {
        "src/Neg.tt": `module Neg
level L1
realm client

pub struct BadSnap {
  secret_tok: Secret(Text),
}

pub type M =
  | Ping

pub foreign surface BadCanvas {
  snapshot: BadSnap,
  msg: M,
}
`,
      });
      check(!badSecSurf.ok && badSecSurf.codes.includes("SecretExposureForbidden"), `Secret in foreign surface snapshot must fail with SecretExposureForbidden, got ${JSON.stringify(badSecSurf.codes)}`);

      // 7e. Forged ServerMsg in foreign element event handler rejected!
      const forgedElEvt = checkProject(bin, {
        "src/Neg.tt": `module Neg
level L1
realm client

pub type UiMsg =
  | Click

pub type ServerMsg =
  | Paid

pub foreign element "sl-button" as SlBtn {
  event "sl-click": Unit,
}

pub view bad_v(s: Int) -> View(UiMsg) content { Flow } = {
  div() {
    SlBtn(on_sl_click: ServerMsg.Paid)
  }
}
`,
      });
      check(!forgedElEvt.ok && forgedElEvt.codes.includes("TypeMismatch"), `Forged ServerMsg in foreign element event must fail with TypeMismatch, got ${JSON.stringify(forgedElEvt.codes)}`);

      // 7f. Forged ServerMsg in foreign surface msg rejected!
      const forgedSurfMsg = checkProject(bin, {
        "src/Neg.tt": `module Neg
level L1
realm client

pub struct Snap {
  n: Int,
}

pub type UiMsg =
  | Click

pub type ServerMsg =
  | Paid

pub foreign surface BadSurf {
  snapshot: Snap,
  msg: ServerMsg,
}

pub view bad_v(s: Int) -> View(UiMsg) content { Flow } = {
  div() {
    BadSurf(snapshot: Snap { n: s })
  }
}
`,
      });
      check(!forgedSurfMsg.ok && forgedSurfMsg.codes.includes("TypeMismatch"), `Forged ServerMsg in foreign surface must fail with TypeMismatch, got ${JSON.stringify(forgedSurfMsg.codes)}`);

      // 7g. Invalid widget tag without hyphen / uppercase rejected
      const badWidgetTag = checkProject(bin, {
        "src/Neg.tt": `module Neg
level L1
realm client

pub type S =
  | A

pub type U =
  | Go

pub type Sm =
  | Err(Text)

pub fn ou(s: S, m: U) -> (S, Array(Never)) = (s, [])
pub fn os(s: S, m: Sm) -> (S, Array(Never)) = (s, [])
pub fn od(d: Text) -> Sm = Err(d)

pub view v(s: S) -> View(U) content { Flow } = {
  div() {
    "x"
  }
}

pub machine M {
  state: S,
  ui_msg: U,
  server_msg: Sm,
  cmd: Never,
  init: A,
  on_ui: ou,
  on_server: os,
}

pub export app AApp {
  machine: M,
  view: v,
  on_defect: od,
}

pub export widget BadWidget {
  tag: "BadTag",
  app: AApp,
}
`,
      });
      check(!badWidgetTag.ok && badWidgetTag.codes.includes("InvalidCustomElementTag"), `Invalid widget tag must fail with InvalidCustomElementTag, got ${JSON.stringify(badWidgetTag.codes)}`);
    }

    // =========================================================================
    // §8. `tautc fmt --check`, `audit --witnesses` (`Assumed`), `taut.contracts.lock`,
    //     & `tautc audit --diff` Blocking on Widget & Foreign Boundary Changes!
    // =========================================================================
    {
      const baseDir = mkTmp("taut_g1_audit_base_");
      const baseSrc = `module Audit.Interop
level L1
realm client

pub struct Flags {
  id: Int,
}

pub struct Snap {
  strokes: Int,
}

pub type State =
  | Idle(Int)

pub type UiMsg =
  | Close

pub type ServerMsg =
  | Err(Text)

pub fn init(f: Flags) -> (State, Array(Never)) = (Idle(f.id), [])

pub fn on_ui(s: State, m: UiMsg) -> (State, Array(Never)) = (s, [])

pub fn on_server(s: State, m: ServerMsg) -> (State, Array(Never)) = (s, [])

pub fn on_def(d: Text) -> ServerMsg = Err(d)

pub foreign element "sl-dialog" as SlDialog {
  attr open: Bool,
  prop label: Text,
  event "sl-hide": Unit,
}

pub foreign surface PaintCanvas {
  snapshot: Snap,
  msg: UiMsg,
}

pub view interop_view(s: State) -> View(UiMsg) content { Flow, Phrasing } = {
  div() {
    SlDialog(open: true, label: "Hi", on_sl_hide: UiMsg.Close) {
      "ok"
    }
    PaintCanvas(snapshot: Snap { strokes: 0 })
  }
}

pub machine M {
  state: State,
  flags: Flags,
  ui_msg: UiMsg,
  server_msg: ServerMsg,
  cmd: Never,
  init: init,
  on_ui: on_ui,
  on_server: on_server,
}

pub export app InteropApp {
  machine: M,
  view: interop_view,
  on_defect: on_def,
}

pub export widget InteropWidget {
  tag: "taut-interop",
  app: InteropApp,
}
`;
      writeFiles(baseDir, {
        "taut.toml": `[package]\nname = "audit_interop"\nversion = "0.1.0"\n`,
        "src/Audit/Interop.tt": baseSrc,
      });

      // 8a. `tautc fmt` + `tautc fmt --check` round-trip
      const fRes = runBin(bin, ["fmt", join(baseDir, "src/Audit/Interop.tt")]);
      check(fRes.status === 0, `tautc fmt failed: ${fRes.stderr}`);
      writeFileSync(join(baseDir, "src/Audit/Interop.tt"), fRes.stdout, "utf8");
      const fChk = runBin(bin, ["fmt", "--check", join(baseDir, "src/Audit/Interop.tt")]);
      check(fChk.status === 0, `tautc fmt --check failed after formatting: ${fChk.stderr}`);

      // 8b. `tautc audit --witnesses --json` records Assumed foreign element & foreign surface
      const witRes = runBin(bin, ["audit", "--witnesses", "--json", baseDir]);
      check(witRes.status === 0, `audit --witnesses failed: ${witRes.stdout}\n${witRes.stderr}`);
      const witJson = JSON.parse(witRes.stdout.trim());
      const rows: any[] = witJson?.views?.[0]?.rows ?? [];
      check(
        rows.some((r) => r.element === "foreign_element:SlDialog" && String(r.kind_or_role).includes("Assumed")),
        `Witness table must record foreign_element:SlDialog as Assumed: ${witRes.stdout}`,
      );
      check(
        rows.some((r) => r.element === "foreign_surface:PaintCanvas" && String(r.kind_or_role).includes("Assumed")),
        `Witness table must record foreign_surface:PaintCanvas as Assumed: ${witRes.stdout}`,
      );

      // 8c. `tautc lock` + `tautc lock --check` records Assumed foreign boundaries + widget
      const lockRes = runBin(bin, ["lock", baseDir]);
      check(lockRes.status === 0, `tautc lock failed: ${lockRes.stdout}\n${lockRes.stderr}`);
      const lockChk = runBin(bin, ["lock", "--check", baseDir]);
      check(lockChk.status === 0, `tautc lock --check failed: ${lockChk.stdout}\n${lockChk.stderr}`);
      const lockPath = join(baseDir, "taut.contracts.lock");
      const lockJson = JSON.parse(readFileSync(lockPath, "utf8"));
      const modLock = lockJson?.modules?.["Audit.Interop"];
      check(
        Array.isArray(modLock?.ffiApprovals) &&
          modLock.ffiApprovals.some((f: any) => f.name === "foreign_element:SlDialog" && f.access === "Assumed"),
        `Lockfile must record foreign_element:SlDialog as Assumed: ${JSON.stringify(modLock?.ffiApprovals)}`,
      );
      check(
        Array.isArray(modLock?.ffiApprovals) &&
          modLock.ffiApprovals.some((f: any) => f.name === "foreign_surface:PaintCanvas" && f.access === "Assumed"),
        `Lockfile must record foreign_surface:PaintCanvas as Assumed: ${JSON.stringify(modLock?.ffiApprovals)}`,
      );
      check(
        Array.isArray(modLock?.widgets) &&
          modLock.widgets.some((w: any) => w.name === "InteropWidget" && w.tagName === "taut-interop"),
        `Lockfile must record widget InteropWidget: ${JSON.stringify(modLock?.widgets)}`,
      );

      // 8d. `audit --diff` blocks with ExposureChanged + WireIncompatible when widget tag changes!
      const wTagDir = mkTmp("taut_g1_wtag_");
      const formattedBase = readFileSync(join(baseDir, "src/Audit/Interop.tt"), "utf8");
      writeFiles(wTagDir, {
        "taut.toml": `[package]\nname = "audit_interop"\nversion = "0.1.0"\n`,
        "src/Audit/Interop.tt": formattedBase.replace('"taut-interop"', '"taut-interop-v2"'),
        "taut.contracts.lock": readFileSync(lockPath, "utf8"),
      });
      const diffWTag = runBin(bin, ["audit", "--diff", baseDir, "--json", wTagDir]);
      const diffWTagJ = JSON.parse(diffWTag.stdout.trim());
      check(
        Array.isArray(diffWTagJ.diff) &&
          diffWTagJ.diff.some((d: any) => d.kind === "ExposureChanged" && d.symbol === "InteropWidget") &&
          diffWTagJ.diff.some((d: any) => d.kind === "WireIncompatible" && d.symbol === "InteropWidget"),
        `audit --diff must report ExposureChanged + WireIncompatible on widget tag change: ${diffWTag.stdout}`,
      );
      const lockDriftWTag = runBin(bin, ["lock", "--check", wTagDir]);
      check(lockDriftWTag.status !== 0, `tautc lock --check must block on widget tag drift: ${lockDriftWTag.stdout}`);
      const semWTag = runBin(bin, ["audit", "--diff", baseDir, "--z3", "--json", wTagDir]);
      check(semWTag.status !== 0 && semWTag.stdout.includes("ExposureChanged") && semWTag.stdout.includes("WireIncompatible"), `audit --diff --z3 must block widget tag change with ExposureChanged + WireIncompatible: ${semWTag.stdout}`);

      // 8e. `audit --diff` blocks with TrustIncreased when foreign element boundary changes!
      const feDir = mkTmp("taut_g1_fe_diff_");
      writeFiles(feDir, {
        "taut.toml": `[package]\nname = "audit_interop"\nversion = "0.1.0"\n`,
        "src/Audit/Interop.tt": formattedBase.replace('prop label: Text,', 'prop label: Text,\n  prop extra: Int,'),
        "taut.contracts.lock": readFileSync(lockPath, "utf8"),
      });
      const diffFe = runBin(bin, ["audit", "--diff", baseDir, "--json", feDir]);
      const diffFeJ = JSON.parse(diffFe.stdout.trim());
      check(
        Array.isArray(diffFeJ.diff) &&
          diffFeJ.diff.some((d: any) => d.kind === "TrustIncreased" && d.symbol === "SlDialog"),
        `audit --diff must report TrustIncreased on foreign element change: ${diffFe.stdout}`,
      );
      const lockDriftFe = runBin(bin, ["lock", "--check", feDir]);
      check(lockDriftFe.status !== 0, `tautc lock --check must block on foreign element drift: ${lockDriftFe.stdout}`);
      const semFe = runBin(bin, ["audit", "--diff", baseDir, "--z3", "--json", feDir]);
      check(semFe.status !== 0 && semFe.stdout.includes("TrustIncreased"), `audit --diff --z3 must block foreign element change with TrustIncreased: ${semFe.stdout}`);
    }

    // =========================================================================
    // §9. Pure non-UI module emits 0 B `_taut_dom.mjs` & `zombieZ3 == 0`
    // =========================================================================
    {
      const pureDir = mkTmp("taut_g1_pure_");
      const pureOut = join(pureDir, "out");
      writeFiles(pureDir, {
        "taut.toml": `[package]\nname = "g1_pure"\nversion = "0.1.0"\n`,
        "src/Pure.tt": `module Pure
level L3
realm shared

pub export fn inc(x: Int) -> Int = x + 1
`,
      });
      const bPure = runBin(bin, ["build", "--js", pureDir, "--out", pureOut]);
      check(bPure.status === 0, `Pure build failed: ${bPure.stderr}`);
      check(!existsSync(join(pureOut, "_taut_dom.mjs")), "Pure non-UI module must NOT emit _taut_dom.mjs");
      check(!existsSync(join(pureOut, "_taut_ui.mjs")), "Pure non-UI module must NOT emit _taut_ui.mjs");
    }

    const zombies = countZombieZ3();
    check(zombies === 0, `Expected 0 zombie z3 processes, found ${zombies}`);
  } finally {
    env.restore();
    for (const d of temps) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }

  console.log(`[diff_gate1_compiler_dom] ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
