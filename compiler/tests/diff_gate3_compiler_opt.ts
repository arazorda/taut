/**
 * Taut Gate 3 Track 2 — Compiled Block-DOM Optimizations & 4 Gate-2 Dogfooded Bug Fixes
 * (`diff_gate3_compiler_opt.ts`)
 *
 * Verifies on BOTH Bun (JSC) and Node (V8):
 *   1. Bug (a): Top-level `let` + `Debug.show` + temps in `view` (zero TDZ ReferenceError)
 *   2. Bug (b): Adjacent static text + dynamic `text(...)` HTML `<template>` comment separators
 *   3. Bug (c): Nested `if` inside `match` arm (and `for` row) reads live mutable cell on re-render
 *   4. Bug (d): `pub export app` with `flags` + async `perform` runs full `_ctx` via `runAsync`
 *   5. Static `(state, msg)` field read/write bitmasks & O(1) `===` cutoffs
 *   6. Compiler-hoisted O(1) Key Selectors (`patchKeyedSelect`) over 10,000 keyed rows
 *      (direct `row.id == s.selected_id`, `Option.Some(row.id) == s.sel`, and
 *       `match s.sel { Some(sid) => sid == row.id, None => false }`) with `<= 2` rows patched
 *      and `0` unaffected rows re-evaluated + exact parity vs pure VNode oracle!
 *
 * Usage:
 *   bun run compiler/tests/diff_gate3_compiler_opt.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_gate3_compiler_opt.ts [--bin <path-to-tautc>]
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
  const cached = resolve(COMPILER_DIR, ".blood/bin/tautc_g3_opt");
  if (existsSync(cached)) return cached;
  const fallback = resolve(COMPILER_DIR, "tautc");
  if (existsSync(fallback)) return fallback;
  const out = join(mkTmp("tautc_g3_opt_bin_"), "tautc");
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
// Minimal Zero-Dependency DOM Harness (faithful HTML <template> text-merging!)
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
  private _content: MiniFragment | null = null;
  [key: string]: any;

  constructor(tag: string, ns = "http://www.w3.org/1999/xhtml") {
    super(1);
    this.tagName = ns === "http://www.w3.org/1999/xhtml" ? tag.toLowerCase() : tag;
    this.namespaceURI = ns;
  }
  get attributes(): Array<{ name: string; value: string }> {
    return [...this.attrs.entries()].map(([name, value]) => ({ name, value }));
  }
  get ownerDocument(): any {
    return (globalThis as any).document ?? null;
  }
  get textContent(): string {
    return this.childNodes
      .map((c) => (c instanceof MiniText ? c.data : c instanceof MiniElement ? c.textContent : ""))
      .join("");
  }
  set textContent(v: string) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    if (v) this.appendChild(new MiniText(String(v)));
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
    const e = {
      ...ev,
      target: ev.target ?? this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur instanceof MiniElement) {
        const set = cur.listeners.get(e.type);
        if (set) for (const fn of [...set]) fn(e);
      }
      if (!e.bubbles) break;
      cur = cur.parentNode;
    }
    return !e.defaultPrevented;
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

const VOID_HTML = new Set([
  "img", "input", "br", "hr", "meta", "link", "area", "base", "col", "source", "wbr",
]);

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
      .map(([k, v]) => ` ${k}="${v}"`)
      .join("");
    if (VOID_HTML.has(node.tagName)) return `<${node.tagName}${attrStr}>`;
    return `<${node.tagName}${attrStr}>${node.childNodes.map(serializeMiniDom).join("")}</${node.tagName}>`;
  }
  return "";
}

function findById(root: MiniNode, id: string): MiniElement | null {
  if (root instanceof MiniElement && root.getAttribute("id") === id) return root;
  for (const c of root.childNodes) {
    const hit = findById(c, id);
    if (hit) return hit;
  }
  return null;
}

function findAllByTag(root: MiniNode, tag: string, out: MiniElement[] = []): MiniElement[] {
  if (root instanceof MiniElement && root.tagName === tag) out.push(root);
  for (const c of root.childNodes) findAllByTag(c, tag, out);
  return out;
}

function installMiniDomGlobals(): () => void {
  const prevDoc = (globalThis as any).document;
  (globalThis as any).document = {
    activeElement: null as any,
    createElement(tag: string) {
      return new MiniElement(tag);
    },
    createElementNS(ns: string, tag: string) {
      return new MiniElement(tag, ns);
    },
    createTextNode(s: string) {
      return new MiniText(String(s));
    },
    createComment(s: string) {
      return new MiniComment(String(s));
    },
    createDocumentFragment() {
      return new MiniFragment();
    },
  };
  return () => {
    (globalThis as any).document = prevDoc;
  };
}

/**
 * Ensures Track 1's exact `patchKeyedSelect(stateMap, prevSelKey, nextSelKey, patchRow)` contract
 * is available in `dist/_taut_dom.mjs` (pre-merge with Track 1) AND wraps exported patch functions
 * with lightweight call counters when `instrument` is true!
 */
function prepareDomRuntime(distDir: string, instrument: boolean): void {
  const domPath = join(distDir, "_taut_dom.mjs");
  let src = readFileSync(domPath, "utf8");
  if (!src.includes("patchKeyedSelect")) {
    // Patch Track 1's exact contract into the pre-merge Gate 2 `_taut_dom.mjs` copy in temp dir:
    // 1) Store `b._item = l[i]; b._idx = i;` inside `patchKeyed` on create & update.
    // 2) Export `patchKeyedSelect(m, pk, nk, u)` returning exact patched row count (0, 1, or 2).
    const origG = "g=(k,i)=>{let b=m.get(k);u?u(b,l[i],i):b?.patch?.(l[i],i);return b}";
    const nextG = "g=(k,i)=>{let b=m.get(k);if(b){b._item=l[i];b._idx=i}u?u(b,l[i],i):b?.patch?.(l[i],i);return b}";
    if (!src.includes(origG)) {
      throw new Error("Unexpected _taut_dom.mjs shape for pre-merge patchKeyedSelect shim (g)");
    }
    src = src.replace(origG, nextG);
    const origC = "b=c(l[i],i),n=N(b),b?.nodeType==11&&(b={nodes:n}),m.set(k,b)";
    const nextC = "b=c(l[i],i),n=N(b),b?.nodeType==11&&(b={nodes:n}),b&&(b._item=l[i],b._idx=i),m.set(k,b)";
    if (!src.includes(origC)) {
      throw new Error("Unexpected _taut_dom.mjs shape for pre-merge patchKeyedSelect shim (c)");
    }
    src = src.replace(origC, nextC);
    src += `\nexport const patchKeyedSelect=(m,pk,nk,u)=>{let a=pk==null?null:cK(pk),b=nk==null?null:cK(nk);if(a===b)return 0;let r=0,x=a!=null?m.get(a):null,y=b!=null?m.get(b):null;if(x){u?u(x,x._item,x._idx):x.patch?.(x._item,x._idx);r++}if(y){u?u(y,y._item,y._idx):y.patch?.(y._item,y._idx);r++}return r};\n`;
    writeFileSync(domPath, src, "utf8");
  }
  if (instrument) {
    const rawPath = join(distDir, "_taut_dom_raw.mjs");
    writeFileSync(rawPath, src, "utf8");
    const wrapper = `import * as _raw from "./_taut_dom_raw.mjs";
export const __metrics = {
  patchText: 0,
  patchClass: 0,
  patchAttr: 0,
  patchBoolAttr: 0,
  patchKeyed: 0,
  patchKeyedSelect: 0,
  patchKeyedSelectRows: 0,
  patchCond: 0,
  reset() {
    this.patchText = 0;
    this.patchClass = 0;
    this.patchAttr = 0;
    this.patchBoolAttr = 0;
    this.patchKeyed = 0;
    this.patchKeyedSelect = 0;
    this.patchKeyedSelectRows = 0;
    this.patchCond = 0;
  },
};
export const tpl = _raw.tpl;
export const elNS = _raw.elNS;
export const patchProp = _raw.patchProp;
export const patchStyleVars = _raw.patchStyleVars;
export const patchInputDraft = _raw.patchInputDraft;
export const patchInputModel = _raw.patchInputModel;
export const delegate = _raw.delegate;
export const bindGestureDrag = _raw.bindGestureDrag;
export const mountForeignElement = _raw.mountForeignElement;
export const mountForeignSurface = _raw.mountForeignSurface;
export const mountDirect = _raw.mountDirect;
export const defineWidget = _raw.defineWidget;
export const patchText = (e, v) => { __metrics.patchText++; return _raw.patchText(e, v); };
export const patchClass = (e, v) => { __metrics.patchClass++; return _raw.patchClass(e, v); };
export const patchAttr = (e, k, v) => { __metrics.patchAttr++; return _raw.patchAttr(e, k, v); };
export const patchBoolAttr = (e, k, v) => { __metrics.patchBoolAttr++; return _raw.patchBoolAttr(e, k, v); };
export const patchCond = (p, a, s, i, f) => { __metrics.patchCond++; return _raw.patchCond(p, a, s, i, f); };
export const patchKeyed = (p, a, m, l, f, c, u) => { __metrics.patchKeyed++; return _raw.patchKeyed(p, a, m, l, f, c, u); };
export const patchKeyedSelect = (m, pk, nk, u) => {
  __metrics.patchKeyedSelect++;
  const n = _raw.patchKeyedSelect(m, pk, nk, u);
  __metrics.patchKeyedSelectRows += n;
  return n;
};
`;
    writeFileSync(domPath, wrapper, "utf8");
  }
}

function buildJsProject(
  bin: string,
  files: Record<string, string>,
  instrumentDom = false,
): { dir: string; distDir: string } {
  const dir = mkTmp("taut_g3_opt_");
  const distDir = join(dir, "dist");
  writeFiles(dir, {
    "taut.toml": `[package]\nname = "g3_opt_test"\nversion = "0.1.0"\n`,
    ...files,
  });
  const bld = runBin(bin, ["build", "--js", "--out", distDir, dir]);
  if (bld.status !== 0) {
    throw new Error(`tautc build --js failed:\n${bld.stdout}\n${bld.stderr}`);
  }
  if (existsSync(join(distDir, "_taut_dom.mjs"))) {
    prepareDomRuntime(distDir, instrumentDom);
  }
  return { dir, distDir };
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const oracleMod: any = await import(
    pathToFileURL(resolve(REPO_ROOT, "compiler/tests/helpers/vnode_oracle.mjs")).href
  );
  const { renderVNodeToDom } = oracleMod;
  const restoreGlobals = installMiniDomGlobals();

  try {
    // =========================================================================
    // Suite 1, 2, 3: Regressions for Gate-2 Dogfooded Bugs (a), (b), (c)
    // =========================================================================
    {
      const { distDir } = buildJsProject(bin, {
        "src/BugRepro.tt": `module BugRepro
level L1
realm client

pub type Phase =
  | Idle
  | Active(Text)

pub struct Row {
  id: Int,
  label: Text,
  hot: Bool,
}

pub struct State {
  count: Int,
  ver: Int,
  name: Text,
  phase: Phase,
  expanded: Bool,
  rows: Array(Row),
}

pub type UiMsg =
  | Step
  | SetPhase(Text)
  | ToggleExpand
  | UpdateRow(Text)

pub fn init() -> (State, Array(Never)) = (
  State {
    count: 1,
    ver: 7,
    name: "Alice",
    phase: Phase.Active("first-val"),
    expanded: true,
    rows: [Row { id: 1, label: "row-v1", hot: true }],
  },
  [],
)

pub fn on_ui(s: State, m: UiMsg) -> (State, Array(Never)) = match m {
  Step => (State { ..s, count: s.count + 1, ver: s.ver + 1, name: "Bob" }, []),
  SetPhase(v) => (State { ..s, phase: Phase.Active(v) }, []),
  ToggleExpand => (State { ..s, expanded: !s.expanded }, []),
  UpdateRow(lbl) => (State { ..s, rows: [Row { id: 1, label: lbl, hot: true }] }, []),
}

pub fn on_def(_e: Text) -> Never = unreachable

fn fmt_int(n: Int) -> Text = Debug.show(n)

pub view bug_view(s: State) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  let shown_count = Debug.show(s.count)
  let banner = "Count#" ++ shown_count ++ " (" ++ s.name ++ ")"
  div(id: "root") {
    p(id: "bug-a") {
      text(banner)
    }
    p(id: "bug-b-mixed") {
      "Order #"
      text(shown_count)
      " (v"
      text(fmt_int(n: s.ver))
      ")"
    }
    p(id: "bug-b-dyn-dyn") {
      text(s.name)
      text(shown_count)
    }
    p(id: "bug-b-empty") {
      ""
      text(s.name)
      ""
      text(fmt_int(n: s.ver))
    }
    div(id: "bug-c-wrap") {
      match s.phase {
        Phase.Idle => p(id: "phase-idle") { "idle" },
        Phase.Active(value) => {
          div(id: "phase-active") {
            if s.expanded {
              span(id: "nested-if-text") {
                "Val="
                text(value)
                " / "
                text(banner)
              }
            } else {
              span(id: "nested-if-collapsed") { "collapsed" }
            }
          }
        },
      }
    }
    ul(id: "row-if-list") {
      for row in s.rows key row.id {
        li() {
          if row.hot {
            span(class: "hot") { text(row.label) }
          } else {
            span(class: "cold") { text(row.label) }
          }
        }
      }
    }
  }
}

pub view inline_show_view(s: State) -> View(UiMsg) content { Flow, Phrasing } = {
  let c = Debug.show(s.count)
  p(id: "inline-show") {
    "Inline: "
    text(c)
    " / "
    text(Debug.show(s.ver))
  }
}

pub machine BugMach {
  state: State,
  ui_msg: UiMsg,
  server_msg: Never,
  cmd: Never,
  init: init,
  on_ui: on_ui,
}

pub export app BugApp {
  machine: BugMach,
  view: bug_view,
  on_defect: on_def,
}
`,
      });

      const mod: any = await import(pathToFileURL(join(distDir, "BugRepro.mjs")).href);
      const rootEl = new MiniElement("div");
      const oracleEl = new MiniElement("div");
      const mounted = mod.BugApp.mount(rootEl);

      const assertOracleParity = (label: string) => {
        renderVNodeToDom(mounted.controller.render(), oracleEl, () => {});
        const got = serializeMiniDom(rootEl);
        const want = serializeMiniDom(oracleEl);
        check(got === want, `BugRepro parity (${label}):\n  got:  ${got}\n  want: ${want}`);
      };

      // Render 1 (Bug a: no TDZ, Bug b: adjacent text slots exact, Bug c: initial active)
      check(findById(rootEl, "bug-a")?.textContent === "Count#1 (Alice)", `Bug(a) initial: ${findById(rootEl, "bug-a")?.textContent}`);
      check(findById(rootEl, "bug-b-mixed")?.textContent === "Order #1 (v7)", `Bug(b) mixed initial: ${findById(rootEl, "bug-b-mixed")?.textContent}`);
      check(findById(rootEl, "bug-b-dyn-dyn")?.textContent === "Alice1", `Bug(b) dyn-dyn initial: ${findById(rootEl, "bug-b-dyn-dyn")?.textContent}`);
      check(findById(rootEl, "bug-b-empty")?.textContent === "Alice7", `Bug(b) empty initial: ${findById(rootEl, "bug-b-empty")?.textContent}`);
      check(findById(rootEl, "nested-if-text")?.textContent === "Val=first-val / Count#1 (Alice)", `Bug(c) initial: ${findById(rootEl, "nested-if-text")?.textContent}`);
      assertOracleParity("initial");

      // Render 2: Bug (c) CRITICAL — update match payload while SAME match arm & SAME nested `if` stay active!
      mounted.controller.dispatch({ tag: "SetPhase", value: "second-val" });
      check(
        findById(rootEl, "nested-if-text")?.textContent === "Val=second-val / Count#1 (Alice)",
        `Bug(c) live update inside match->if failed (stale closure!): got "${findById(rootEl, "nested-if-text")?.textContent}"`,
      );
      assertOracleParity("after SetPhase(second-val)");

      // Render 3: Update top-level `let` (Bug a) + adjacent text (Bug b) + live `let` inside match->if (Bug c)
      mounted.controller.dispatch({ tag: "Step" });
      check(findById(rootEl, "bug-a")?.textContent === "Count#2 (Bob)", `Bug(a) after Step: ${findById(rootEl, "bug-a")?.textContent}`);
      check(findById(rootEl, "bug-b-mixed")?.textContent === "Order #2 (v8)", `Bug(b) mixed after Step: ${findById(rootEl, "bug-b-mixed")?.textContent}`);
      check(findById(rootEl, "bug-b-dyn-dyn")?.textContent === "Bob2", `Bug(b) dyn-dyn after Step: ${findById(rootEl, "bug-b-dyn-dyn")?.textContent}`);
      check(findById(rootEl, "bug-b-empty")?.textContent === "Bob8", `Bug(b) empty after Step: ${findById(rootEl, "bug-b-empty")?.textContent}`);
      check(
        findById(rootEl, "nested-if-text")?.textContent === "Val=second-val / Count#2 (Bob)",
        `Bug(a+c) live top-level let inside match->if failed: got "${findById(rootEl, "nested-if-text")?.textContent}"`,
      );
      assertOracleParity("after Step");

      // Render 4: Toggle nested `if` off -> update match payload -> toggle nested `if` back on!
      mounted.controller.dispatch({ tag: "ToggleExpand" });
      check(findById(rootEl, "nested-if-collapsed")?.textContent === "collapsed", "Bug(c) collapsed");
      assertOracleParity("after collapse");
      mounted.controller.dispatch({ tag: "SetPhase", value: "third-val" });
      mounted.controller.dispatch({ tag: "ToggleExpand" });
      check(
        findById(rootEl, "nested-if-text")?.textContent === "Val=third-val / Count#2 (Bob)",
        `Bug(c) re-expanded live value: got "${findById(rootEl, "nested-if-text")?.textContent}"`,
      );
      assertOracleParity("after re-expand");

      // Render 5: Nested `if` inside keyed `for` row updates live row field!
      mounted.controller.dispatch({ tag: "UpdateRow", value: "row-v2" });
      const rowUl = findById(rootEl, "row-if-list");
      check(rowUl?.textContent === "row-v2", `Bug(c) for->if live row update: got "${rowUl?.textContent}"`);
      assertOracleParity("after UpdateRow");

      // Also verify direct Block-DOM inline `Debug.show` inside `let` AND `text(...)` (Bug a+b)!
      const intMod: any = await import(pathToFileURL(join(distDir, "_internal/BugRepro.mjs")).href);
      const ib = mod.inline_show_viewBlock();
      const iRoot = new MiniElement("div");
      ib.create(iRoot, () => {});
      const s0 = intMod._mach$BugRepro$BugMach()[0];
      ib.patch(s0);
      check(findById(iRoot, "inline-show")?.textContent === "Inline: 1 / 7", `Bug(a+b) inline Debug.show render 1: ${findById(iRoot, "inline-show")?.textContent}`);
      ib.patch({ ...s0, count: 9, ver: 12 });
      check(findById(iRoot, "inline-show")?.textContent === "Inline: 9 / 12", `Bug(a+b) inline Debug.show render 2: ${findById(iRoot, "inline-show")?.textContent}`);
      ib.destroy();

      mounted.unmount();
    }

    // =========================================================================
    // Suite 4: Bug (d) — `pub export app` with `flags` + async `perform` (`_ctx.step`)
    // =========================================================================
    {
      const { distDir } = buildJsProject(bin, {
        "src/FlagsAsyncApp.tt": `module FlagsAsyncApp
level L1
realm client

import Std.Clock

pub struct Flags {
  order_id: Int,
  prefix: Text,
}

pub struct State {
  order_id: Int,
  prefix: Text,
  status: Text,
  runs: Int,
}

pub type UiMsg =
  | Reload

pub type ServerMsg =
  | Loaded(Text)
  | Failed(Text)

pub type Cmd =
  | Fetch(Int, Text)

pub fn init(f: Flags) -> (State, Array(Cmd)) = (
  State { order_id: f.order_id, prefix: f.prefix, status: "loading", runs: 0 },
  [Cmd.Fetch(f.order_id, f.prefix)],
)

pub fn on_ui(s: State, m: UiMsg) -> (State, Array(Cmd)) = match m {
  Reload => (
    State { ..s, status: "reloading" },
    [Cmd.Fetch(s.order_id + s.runs, s.prefix)],
  ),
}

pub fn on_server(s: State, m: ServerMsg) -> (State, Array(Cmd)) = match m {
  Loaded(txt) => (State { ..s, status: txt, runs: s.runs + 1 }, []),
  Failed(err) => (State { ..s, status: "DEFECT:" ++ err }, []),
}

pub fn perform_cmd(c: Cmd) -> ServerMsg
  uses { Async }
= match c {
  Cmd.Fetch(id, pfx) => {
    let _iso = with_layer(Std.Clock.SimClock, fn() => Std.Clock.now_iso_utc())
    let fetched = Scope.step_read("fetch", fn() => id).await
    Scope.sleep(1).await
    ServerMsg.Loaded(pfx ++ "#" ++ Debug.show(fetched))
  },
}

pub fn on_def(err: Text) -> ServerMsg = ServerMsg.Failed(err)

pub view status_view(s: State) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  div(id: "async-root") {
    span(id: "async-status") { text(s.status) }
    button(kind: Button, id: "btn-reload", on_click: UiMsg.Reload) { "Reload" }
  }
}

pub machine AsyncMach {
  state: State,
  flags: Flags,
  ui_msg: UiMsg,
  server_msg: ServerMsg,
  cmd: Cmd,
  init: init,
  on_ui: on_ui,
  on_server: on_server,
}

pub export app AsyncApp {
  machine: AsyncMach,
  view: status_view,
  perform: perform_cmd,
  on_defect: on_def,
}
`,
      });

      const mod: any = await import(pathToFileURL(join(distDir, "FlagsAsyncApp.mjs")).href);
      const rootEl = new MiniElement("div");
      const mounted = mod.AsyncApp.mount(rootEl, { order_id: 42, prefix: "ORD" });
      check(
        findById(rootEl, "async-status")?.textContent === "loading",
        `Bug(d) initial loading text: ${findById(rootEl, "async-status")?.textContent}`,
      );
      await new Promise((r) => setTimeout(r, 40));
      check(
        findById(rootEl, "async-status")?.textContent === "ORD#42",
        `Bug(d) initCmd async perform with flags failed (e.g. _ctx.step defect!): got "${findById(rootEl, "async-status")?.textContent}"`,
      );
      check(mounted.controller.getSnapshot().runs === 1, "Bug(d) initCmd completed runs===1");

      // Trigger second async command via UiMsg dispatch! (all-nullary enum -> string wire tag "Reload")
      const dr = mounted.controller.dispatch("Reload");
      check(dr && dr.ok === true, `Bug(d) dispatch("Reload") accepted: ${JSON.stringify(dr)}`);
      check(
        findById(rootEl, "async-status")?.textContent === "reloading",
        `Bug(d) reloading text: ${findById(rootEl, "async-status")?.textContent}`,
      );
      await new Promise((r) => setTimeout(r, 40));
      check(
        findById(rootEl, "async-status")?.textContent === "ORD#43",
        `Bug(d) dispatched async perform failed: got "${findById(rootEl, "async-status")?.textContent}"`,
      );
      check(mounted.controller.getSnapshot().runs === 2, "Bug(d) second async cmd completed runs===2");
      mounted.unmount();

      // Also test createController(flags) directly!
      const ctrl = mod.createAsyncAppController({ order_id: 99, prefix: "CTRL" });
      ctrl.start();
      await new Promise((r) => setTimeout(r, 40));
      check(
        ctrl.getSnapshot().status === "CTRL#99",
        `Bug(d) createController(flags) async perform failed: got "${ctrl.getSnapshot().status}"`,
      );
      ctrl.destroy();
    }

    // =========================================================================
    // Suite 5: Static Field Read/Write Bitmasks & O(1) `===` Cutoffs
    // =========================================================================
    {
      const { distDir } = buildJsProject(
        bin,
        {
          "src/BitmaskCutoff.tt": `module BitmaskCutoff
level L1
realm client

pub struct Item {
  id: Int,
  name: Text,
}

pub struct State {
  counter: Int,
  title: Text,
  badge: Text,
  items: Array(Item),
}

pub type UiMsg =
  | Inc
  | SetTitle(Text)
  | AddItem(Int, Text)
  | NoOp

pub fn init() -> (State, Array(Never)) = (
  State {
    counter: 0,
    title: "Initial Title",
    badge: "v1",
    items: [
      Item { id: 1, name: "Alpha" },
      Item { id: 2, name: "Beta" },
    ],
  },
  [],
)

pub fn on_ui(s: State, m: UiMsg) -> (State, Array(Never)) = match m {
  Inc => (State { ..s, counter: s.counter + 1 }, []),
  SetTitle(t) => (State { ..s, title: t }, []),
  AddItem(id, name) => (State { ..s, items: [Item { id: id, name: name }] }, []),
  NoOp => (s, []),
}

pub fn on_def(_e: Text) -> Never = unreachable

fn fmt_cnt(n: Int) -> Text = Debug.show(n)

pub view cutoff_view(s: State) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  div(id: "cutoff-root") {
    span(id: "cnt") { text(fmt_cnt(n: s.counter)) }
    h1(id: "ttl") { text(s.title) }
    span(id: "bdg") { text(s.badge) }
    ul(id: "items") {
      for it in s.items key it.id {
        li() { text(it.name) }
      }
    }
  }
}

pub machine CutoffMach {
  state: State,
  ui_msg: UiMsg,
  server_msg: Never,
  cmd: Never,
  init: init,
  on_ui: on_ui,
}

pub export app CutoffApp {
  machine: CutoffMach,
  view: cutoff_view,
  on_defect: on_def,
}
`,
        },
        true,
      );

      const intSrc = readFileSync(join(distDir, "_internal/BitmaskCutoff.mjs"), "utf8");
      check(intSrc.includes("if(_va0===_prev)return;"), "Bitmask: O(1) === cutoff emitted");
      check(intSrc.includes("if(_dm&"), "Bitmask: per-slot dirty-mask guards emitted");
      check(intSrc.includes("_uwm:"), "Bitmask: static machine write-mask table emitted");

      const domRt: any = await import(pathToFileURL(join(distDir, "_taut_dom.mjs")).href);
      const mod: any = await import(pathToFileURL(join(distDir, "BitmaskCutoff.mjs")).href);
      const rootEl = new MiniElement("div");
      const oracleEl = new MiniElement("div");

      domRt.__metrics.reset();
      const mounted = mod.CutoffApp.mount(rootEl);
      check(domRt.__metrics.patchText === 5, `Bitmask initial render patchText count (3 top + 2 rows): got ${domRt.__metrics.patchText}`);
      check(domRt.__metrics.patchKeyed === 1, `Bitmask initial render patchKeyed === 1: got ${domRt.__metrics.patchKeyed}`);

      // 1) Mutate ONLY `counter` -> MUST patch ONLY `counter` (1 patchText, 0 patchKeyed, 0 title/badge!)
      domRt.__metrics.reset();
      mounted.controller.dispatch({ tag: "Inc" });
      check(findById(rootEl, "cnt")?.textContent === "1", "Bitmask Inc updated counter DOM");
      check(
        domRt.__metrics.patchText === 1,
        `Bitmask Inc must call patchText ONLY 1 time (skipping title & badge!), got ${domRt.__metrics.patchText}`,
      );
      check(
        domRt.__metrics.patchKeyed === 0,
        `Bitmask Inc must NOT touch items loop (patchKeyed===0), got ${domRt.__metrics.patchKeyed}`,
      );

      // 2) Mutate ONLY `title` -> MUST patch ONLY `title` (1 patchText, 0 patchKeyed!)
      domRt.__metrics.reset();
      mounted.controller.dispatch({ tag: "SetTitle", value: "Updated Title" });
      check(findById(rootEl, "ttl")?.textContent === "Updated Title", "Bitmask SetTitle updated title DOM");
      check(
        domRt.__metrics.patchText === 1,
        `Bitmask SetTitle must call patchText ONLY 1 time, got ${domRt.__metrics.patchText}`,
      );
      check(
        domRt.__metrics.patchKeyed === 0,
        `Bitmask SetTitle must NOT touch items loop, got ${domRt.__metrics.patchKeyed}`,
      );

      // 3) NoOp -> 0 DOM work
      domRt.__metrics.reset();
      mounted.controller.dispatch({ tag: "NoOp" });
      check(domRt.__metrics.patchText === 0 && domRt.__metrics.patchKeyed === 0, "Bitmask NoOp does 0 DOM work");

      // 4) Mutate ONLY `items` -> MUST patch ONLY `items` (patchKeyed===1, 1 row text, 0 top-level texts!)
      domRt.__metrics.reset();
      mounted.controller.dispatch({ tag: "AddItem", values: [3, "Gamma"] });
      check(domRt.__metrics.patchKeyed === 1, `Bitmask AddItem runs patchKeyed once: got ${domRt.__metrics.patchKeyed}`);
      check(domRt.__metrics.patchText === 1, `Bitmask AddItem only patches new row text (1), got ${domRt.__metrics.patchText}`);

      renderVNodeToDom(mounted.controller.render(), oracleEl, () => {});
      check(serializeMiniDom(rootEl) === serializeMiniDom(oracleEl), "Bitmask final DOM matches VNode oracle");

      // 5) Direct Block-DOM `patch(state)` WITHOUT `_dirtyMask` still enforces O(1) `===` cutoff + per-field `===`!
      const intMod: any = await import(pathToFileURL(join(distDir, "_internal/BitmaskCutoff.mjs")).href);
      const blk = mod.cutoff_viewBlock();
      const rawRoot = new MiniElement("div");
      blk.create(rawRoot, () => {});
      const s0 = intMod._mach$BitmaskCutoff$CutoffMach()[0];
      domRt.__metrics.reset();
      blk.patch(s0);
      check(domRt.__metrics.patchText === 5 && domRt.__metrics.patchKeyed === 1, "Direct block initial render");
      // Same state ref -> O(1) instant return!
      domRt.__metrics.reset();
      blk.patch(s0);
      check(domRt.__metrics.patchText === 0 && domRt.__metrics.patchKeyed === 0, "Direct block O(1) === instant return");
      // New state with only `counter` changed (no _wm passed -> per-field === cutoff!)
      const s1 = { ...s0, counter: 99 };
      domRt.__metrics.reset();
      blk.patch(s1);
      check(domRt.__metrics.patchText === 1 && domRt.__metrics.patchKeyed === 0, "Direct block per-field === cutoff");

      blk.destroy();
      mounted.unmount();
    }

    // =========================================================================
    // Suite 6: 10,000-Row Compiler-Hoisted O(1) Key Selectors (`patchKeyedSelect`)
    // =========================================================================
    {
      const { distDir } = buildJsProject(
        bin,
        {
          "src/KeySelector10k.tt": `module KeySelector10k
level L1
realm client

import Core.Array
import Core.Option

pub struct Row {
  id: Int,
  label: Text,
}

pub struct State {
  rows: Array(Row),
  selected_id: Int,
  opt_sel_a: Core.Option.Option(Int),
  opt_sel_b: Core.Option.Option(Int),
  theme: Text,
}

pub type UiMsg =
  | SelectDirect(Int)
  | SelectOptA(Core.Option.Option(Int))
  | SelectOptB(Core.Option.Option(Int))
  | SetTheme(Text)
  | ReplaceSmall

fn build_rows(n: Int) -> Array(Row) = Array.build(fn(b) => {
  fill_rows(b: b, i: 0, n: n)
})

fn fill_rows(b: ArrayBuilder(Row), i: Int, n: Int) -> Unit = if i < n {
  b.push(Row { id: i + 1, label: "Row #" ++ Debug.show(i + 1) })
  fill_rows(b: b, i: i + 1, n: n)
} else {
  ()
}

pub fn init() -> (State, Array(Never)) = (
  State {
    rows: build_rows(n: 10000),
    selected_id: 0,
    opt_sel_a: Core.Option.Option.None,
    opt_sel_b: Core.Option.Option.None,
    theme: "active-theme",
  },
  [],
)

pub fn on_ui(s: State, m: UiMsg) -> (State, Array(Never)) = match m {
  SelectDirect(id) => (State { ..s, selected_id: id }, []),
  SelectOptA(oid) => (State { ..s, opt_sel_a: oid }, []),
  SelectOptB(oid) => (State { ..s, opt_sel_b: oid }, []),
  SetTheme(th) => (State { ..s, theme: th }, []),
  ReplaceSmall => (
    State {
      ..s,
      rows: [
        Row { id: 1, label: "One" },
        Row { id: 2, label: "Two" },
        Row { id: 3, label: "Three" },
      ],
    },
    [],
  ),
}

pub fn on_def(_e: Text) -> Never = unreachable

-- Form 1: Direct equality row.id == s.selected_id (10,000 rows)
pub view direct_table(s: State) -> View(UiMsg) content { Flow, Phrasing } = {
  table(id: "t-direct") {
    tbody(id: "tb-direct") {
      for row in s.rows key row.id {
        tr(class: if row.id == s.selected_id { "danger" } else { "" }) {
          td() { text(row.label) }
        }
      }
    }
  }
}

-- Form 2: Option.Some(row.id) == s.opt_sel_a (10,000 rows)
pub view opt_eq_table(s: State) -> View(UiMsg) content { Flow, Phrasing } = {
  ul(id: "ul-opteq") {
    for row in s.rows key row.id {
      li(class: if Core.Option.Option.Some(row.id) == s.opt_sel_a { "selected" } else { "idle" }) {
        text(row.label)
      }
    }
  }
}

-- Form 3: match s.opt_sel_b { Some(sid) => sid == row.id, None => false } + extra dependency s.theme
pub view opt_match_table(s: State) -> View(UiMsg) content { Flow, Phrasing } = {
  ul(id: "ul-optmatch") {
    for row in s.rows key row.id {
      let is_sel = match s.opt_sel_b {
        Core.Option.Option.Some(sid) => sid == row.id,
        Core.Option.Option.None => false,
      }
      li(class: if is_sel { if s.theme == "gold-theme" { "gold-theme" } else { "active-theme" } } else { "idle" }) {
        text(row.label)
      }
    }
  }
}

pub machine TableMach {
  state: State,
  ui_msg: UiMsg,
  server_msg: Never,
  cmd: Never,
  init: init,
  on_ui: on_ui,
}

pub export app DirectTableApp {
  machine: TableMach,
  view: direct_table,
  on_defect: on_def,
}

pub export app OptEqTableApp {
  machine: TableMach,
  view: opt_eq_table,
  on_defect: on_def,
}

pub export app OptMatchTableApp {
  machine: TableMach,
  view: opt_match_table,
  on_defect: on_def,
}
`,
        },
        true,
      );

      const intSrc = readFileSync(join(distDir, "_internal/KeySelector10k.mjs"), "utf8");
      check(
        intSrc.includes("patchKeyedSelect as _dom_patchKeyedSelect"),
        "KeySelector10k imports patchKeyedSelect",
      );
      const selCalls = (intSrc.match(/_dom_patchKeyedSelect\(/g) || []).length;
      check(
        selCalls === 3,
        `KeySelector10k expected 3 hoisted _dom_patchKeyedSelect sites (direct, Some==, match), got ${selCalls}`,
      );

      const domRt: any = await import(pathToFileURL(join(distDir, "_taut_dom.mjs")).href);
      const mod: any = await import(pathToFileURL(join(distDir, "KeySelector10k.mjs")).href);

      // ---- Test Form 1: Direct `row.id == s.selected_id` on 10,000 rows ----
      {
        const rootEl = new MiniElement("div");
        domRt.__metrics.reset();
        const mounted = mod.DirectTableApp.mount(rootEl);
        const tbody = findById(rootEl, "tb-direct")!;
        const trs = findAllByTag(tbody, "tr");
        check(trs.length === 10000, `Form 1 mounted 10,000 rows: got ${trs.length}`);
        check(domRt.__metrics.patchKeyed === 1, "Form 1 initial mount ran patchKeyed once");

        // Select row 42 (0 -> 42): MUST patch exact 1 row (`<= 2`), 0 patchKeyed calls!
        domRt.__metrics.reset();
        mounted.controller.dispatch({ tag: "SelectDirect", value: 42 });
        check(domRt.__metrics.patchKeyed === 0, `Form 1 (0->42) patchKeyed===0, got ${domRt.__metrics.patchKeyed}`);
        check(domRt.__metrics.patchKeyedSelect === 1, `Form 1 (0->42) patchKeyedSelect===1, got ${domRt.__metrics.patchKeyedSelect}`);
        check(domRt.__metrics.patchKeyedSelectRows === 1, `Form 1 (0->42) patched exact 1 row, got ${domRt.__metrics.patchKeyedSelectRows}`);
        check(domRt.__metrics.patchClass === 1, `Form 1 (0->42) patchClass===1 (0 unaffected rows evaluated!), got ${domRt.__metrics.patchClass}`);
        check(trs[41].getAttribute("class") === "danger", "Form 1 row 42 has class='danger'");
        check(trs[0].getAttribute("class") === null, "Form 1 row 1 unaffected");

        // Change selection 42 -> 9999: MUST patch exact 2 rows (`<= 2`), 0 patchKeyed calls!
        domRt.__metrics.reset();
        mounted.controller.dispatch({ tag: "SelectDirect", value: 9999 });
        check(domRt.__metrics.patchKeyed === 0, `Form 1 (42->9999) patchKeyed===0, got ${domRt.__metrics.patchKeyed}`);
        check(domRt.__metrics.patchKeyedSelectRows === 2, `Form 1 (42->9999) patched exact 2 rows, got ${domRt.__metrics.patchKeyedSelectRows}`);
        check(domRt.__metrics.patchClass === 2, `Form 1 (42->9999) patchClass===2 (0 unaffected rows evaluated!), got ${domRt.__metrics.patchClass}`);
        check(trs[41].getAttribute("class") === null, "Form 1 row 42 deselected");
        check(trs[9998].getAttribute("class") === "danger", "Form 1 row 9999 selected");
        check(trs[5000].getAttribute("class") === null, "Form 1 row 5001 unaffected");

        // Replace with 3 rows and verify full VNode oracle parity + fallback to patchKeyed!
        domRt.__metrics.reset();
        mounted.controller.dispatch({ tag: "ReplaceSmall" });
        check(domRt.__metrics.patchKeyed === 1, "Form 1 ReplaceSmall falls back to patchKeyed");
        mounted.controller.dispatch({ tag: "SelectDirect", value: 2 });
        const oracleEl = new MiniElement("div");
        renderVNodeToDom(mounted.controller.render(), oracleEl, () => {});
        check(serializeMiniDom(rootEl) === serializeMiniDom(oracleEl), "Form 1 matches fresh VNode oracle");
        mounted.unmount();
      }

      // ---- Test Form 2: `Option.Some(row.id) == s.opt_sel_a` on 10,000 rows ----
      {
        const rootEl = new MiniElement("div");
        domRt.__metrics.reset();
        const mounted = mod.OptEqTableApp.mount(rootEl);
        const ul = findById(rootEl, "ul-opteq")!;
        const lis = findAllByTag(ul, "li");
        check(lis.length === 10000, `Form 2 mounted 10,000 rows: got ${lis.length}`);

        // None -> Some(500)
        domRt.__metrics.reset();
        mounted.controller.dispatch({ tag: "SelectOptA", value: { tag: "Some", value: 500 } });
        check(domRt.__metrics.patchKeyed === 0, `Form 2 (None->500) patchKeyed===0, got ${domRt.__metrics.patchKeyed}`);
        check(domRt.__metrics.patchKeyedSelectRows === 1, `Form 2 (None->500) patched 1 row, got ${domRt.__metrics.patchKeyedSelectRows}`);
        check(domRt.__metrics.patchClass === 1, `Form 2 (None->500) patchClass===1, got ${domRt.__metrics.patchClass}`);
        check(lis[499].getAttribute("class") === "selected", "Form 2 row 500 selected");

        // Some(500) -> Some(7777)
        domRt.__metrics.reset();
        mounted.controller.dispatch({ tag: "SelectOptA", value: { tag: "Some", value: 7777 } });
        check(domRt.__metrics.patchKeyed === 0, "Form 2 (500->7777) patchKeyed===0");
        check(domRt.__metrics.patchKeyedSelectRows === 2, `Form 2 (500->7777) patched 2 rows, got ${domRt.__metrics.patchKeyedSelectRows}`);
        check(domRt.__metrics.patchClass === 2, `Form 2 (500->7777) patchClass===2, got ${domRt.__metrics.patchClass}`);
        check(lis[499].getAttribute("class") === "idle", "Form 2 row 500 deselected");
        check(lis[7776].getAttribute("class") === "selected", "Form 2 row 7777 selected");

        // Some(7777) -> Some(7777) (distinct Option object with same key -> 0 rows patched!)
        domRt.__metrics.reset();
        mounted.controller.dispatch({ tag: "SelectOptA", value: { tag: "Some", value: 7777 } });
        check(domRt.__metrics.patchKeyed === 0, "Form 2 (7777->7777) patchKeyed===0");
        check(domRt.__metrics.patchKeyedSelectRows === 0, `Form 2 (7777->7777) patched 0 rows, got ${domRt.__metrics.patchKeyedSelectRows}`);
        check(domRt.__metrics.patchClass === 0, "Form 2 (7777->7777) patchClass===0");

        // Some(7777) -> None
        domRt.__metrics.reset();
        mounted.controller.dispatch({ tag: "SelectOptA", value: { tag: "None" } });
        check(domRt.__metrics.patchKeyed === 0, "Form 2 (7777->None) patchKeyed===0");
        check(domRt.__metrics.patchKeyedSelectRows === 1, `Form 2 (7777->None) patched 1 row, got ${domRt.__metrics.patchKeyedSelectRows}`);
        check(lis[7776].getAttribute("class") === "idle", "Form 2 row 7777 cleared on None");

        // Replace with 3 rows and verify VNode oracle parity
        mounted.controller.dispatch({ tag: "ReplaceSmall" });
        mounted.controller.dispatch({ tag: "SelectOptA", value: { tag: "Some", value: 3 } });
        const oracleEl = new MiniElement("div");
        renderVNodeToDom(mounted.controller.render(), oracleEl, () => {});
        check(serializeMiniDom(rootEl) === serializeMiniDom(oracleEl), "Form 2 matches fresh VNode oracle");
        mounted.unmount();
      }

      // ---- Test Form 3: `match s.opt_sel_b { Some(sid) => sid == row.id, None => false }` + extra dep `s.theme` ----
      {
        const rootEl = new MiniElement("div");
        domRt.__metrics.reset();
        const mounted = mod.OptMatchTableApp.mount(rootEl);
        const ul = findById(rootEl, "ul-optmatch")!;
        const lis = findAllByTag(ul, "li");
        check(lis.length === 10000, `Form 3 mounted 10,000 rows: got ${lis.length}`);

        // None -> Some(1234): O(1) patchKeyedSelect!
        domRt.__metrics.reset();
        mounted.controller.dispatch({ tag: "SelectOptB", value: { tag: "Some", value: 1234 } });
        check(domRt.__metrics.patchKeyed === 0, "Form 3 (None->1234) patchKeyed===0");
        check(domRt.__metrics.patchKeyedSelectRows === 1, `Form 3 (None->1234) patched 1 row, got ${domRt.__metrics.patchKeyedSelectRows}`);
        check(lis[1233].getAttribute("class") === "active-theme", "Form 3 row 1234 has active-theme");

        // Some(1234) -> Some(8888): O(1) patchKeyedSelect (exact 2 rows)!
        domRt.__metrics.reset();
        mounted.controller.dispatch({ tag: "SelectOptB", value: { tag: "Some", value: 8888 } });
        check(domRt.__metrics.patchKeyed === 0, "Form 3 (1234->8888) patchKeyed===0");
        check(domRt.__metrics.patchKeyedSelectRows === 2, `Form 3 (1234->8888) patched 2 rows, got ${domRt.__metrics.patchKeyedSelectRows}`);
        check(domRt.__metrics.patchClass === 2, `Form 3 (1234->8888) patchClass===2, got ${domRt.__metrics.patchClass}`);
        check(lis[1233].getAttribute("class") === "idle", "Form 3 row 1234 deselected");
        check(lis[8887].getAttribute("class") === "active-theme", "Form 3 row 8888 selected");

        // Mutate extra non-selector dependency `s.theme` -> MUST safely fall back to full patchKeyed!
        mounted.controller.dispatch({ tag: "ReplaceSmall" });
        mounted.controller.dispatch({ tag: "SelectOptB", value: { tag: "Some", value: 2 } });
        domRt.__metrics.reset();
        mounted.controller.dispatch({ tag: "SetTheme", value: "gold-theme" });
        check(domRt.__metrics.patchKeyed === 1, `Form 3 SetTheme falls back to patchKeyed, got ${domRt.__metrics.patchKeyed}`);
        const smallLis = findAllByTag(findById(rootEl, "ul-optmatch")!, "li");
        check(smallLis[1].getAttribute("class") === "gold-theme", `Form 3 SetTheme updated selected row class: got "${smallLis[1].getAttribute("class")}"`);
        const oracleEl = new MiniElement("div");
        renderVNodeToDom(mounted.controller.render(), oracleEl, () => {});
        check(serializeMiniDom(rootEl) === serializeMiniDom(oracleEl), "Form 3 matches fresh VNode oracle");
        mounted.unmount();
      }
    }
  } finally {
    restoreGlobals();
    for (const d of temps) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {}
    }
  }

  const zombies = countZombieZ3();
  check(zombies === 0, `zombieZ3 must be 0, got ${zombies}`);
  const rtName = typeof (globalThis as any).Bun !== "undefined" ? `Bun ${(globalThis as any).Bun.version}` : `Node ${process.version}`;
  console.log(`diff_gate3_compiler_opt (${rtName}): ${passed} passed, ${failed} failed, zombieZ3=${zombies}`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
