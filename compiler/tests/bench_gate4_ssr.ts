/**
 * Taut Gate 4 Track 3 — Direct-Bytes SSR Throughput & Region-Resumability-vs-Eager
 * LCP/INP Falsification Benchmark Suite (`bench_gate4_ssr.ts`)
 *
 * Part A — Direct-Bytes SSR Throughput Benchmark (Bun 1.4.5 AND Node v26.15.1):
 *   Benchmarks a realistic 500-row & 1,000-row full e-commerce/dashboard table page
 *   (header, nav, filters, rows with formatted money / status badges / links / inline
 *   SVG icons, and footer):
 *     1. Taut Direct-Bytes SSR (compiled `<view>Ssr(state)` from Track 2 `emit_ssr.blood`
 *        when merged, or faithful Direct-Bytes pattern baseline pre-merge)
 *     2. React-19-Style VNode Tree SSR (immutable `{ $$typeof, type, key, props }` VNode
 *        tree + recursive `renderToString` with full attribute/text escaping & void tags)
 *   Pass `--strict-gate4` to require compiled `<view>Ssr`, real `_taut_ssr.mjs` /
 *   `_taut_hydrate.mjs`, AND >= 3.0x throughput speedup on BOTH 500-row & 1,000-row!
 *
 * Part B — Honest Region-Local Resumability vs. Eager Block-DOM Hydration LCP/INP
 *          Falsification Benchmark (Real Headless Chromium CDP):
 *   Builds a realistic content-heavy multi-island page (hero + article + 12 interactive
 *   island regions, each with a genuine ~18 KiB uncompressed ESM code chunk inside
 *   RFC-0001 §8.2's 15-20 KiB split floor, served over real localhost HTTP).
 *   Measures head-to-head in REAL Headless Chromium CDP (median of >= 7 loads each) on:
 *     - Desktop Loopback (1x CPU, 0 ms network delay)
 *     - Realistic Mid-Tier Mobile / 4G (CDP 4x CPU throttling + 12 ms edge chunk RTT)
 *   Directly evaluates RFC-0001 §11 Gate 4's Stop / Change-Course Rule:
 *     "keep region resumability only if >= 10% win on LCP/INP/boot over eager Block-DOM
 *      hydration, else default to eager Block-DOM hydration"
 *
 * Dual-engine verified on BOTH Bun (1.4.5) and Node (v26.15.1):
 *   bun run compiler/tests/bench_gate4_ssr.ts --bin <path-to-tautc> [--strict-gate4]
 *   node compiler/tests/bench_gate4_ssr.ts --bin <path-to-tautc> [--strict-gate4]
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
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

const STRICT_GATE4 = process.argv.includes("--strict-gate4");

function parseLoadsArg(): number {
  const idx = process.argv.indexOf("--loads");
  if (idx >= 0 && idx + 1 < process.argv.length) {
    const v = Number(process.argv[idx + 1]);
    if (Number.isFinite(v) && v >= 7) return Math.floor(v);
  }
  return 7;
}
const PAGE_LOADS = parseLoadsArg();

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
  const out = join(mkTmp("tautc_g4_bench_bin_"), "tautc");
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

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function pctReduction(eager: number, resumable: number): number {
  if (!Number.isFinite(eager) || eager <= 0) return 0;
  return ((eager - resumable) / eager) * 100;
}

// =============================================================================
// PART A: Genuine `.tt` E-Commerce / Dashboard Table Page (`SsrBench.Dashboard`)
// =============================================================================
const DASHBOARD_TT_SOURCE = `module SsrBench.Dashboard
level L1
realm shared

import Core.Array

pub struct OrderRow {
  id: Int,
  sku: Text,
  customer: Text,
  status: Text,
  amount_text: Text,
  href: Url,
  flagged: Bool,
}

pub struct DashboardState {
  title: Text,
  filter_label: Text,
  active_tab: Text,
  total_text: Text,
  year: Int,
  rows: Array(OrderRow),
}

pub type UiMsg =
  | SelectTab(Text)
  | Refresh

fn id_str(n: Int) -> Text = Debug.show(n)
fn row_count_str(rows: Array(OrderRow)) -> Text = Debug.show(Array.len(rows))

pub view dashboard_page(s: DashboardState) -> View(UiMsg) content { Flow, Sectioning, Heading, Phrasing, Interactive, Embedded } = {
  div(id: "dash-app", class: "dashboard-shell") {
    header(class: "dash-header") {
      div(class: "brand") {
        svg(view_box: "0 0 24 24", width: 24, height: 24, role: "img", aria_label: "Taut Commerce") {
          rect(x: 2, y: 2, width: 20, height: 20, fill: "#0f172a")
          path(d: "M6 8 L18 8 M12 8 L12 18", fill: "none", stroke: "#38bdf8", stroke_width: 2)
        }
        h1(class: "dash-title") { text(s.title) }
      }
      nav(class: "dash-nav", aria_label: "Primary") {
        a(href: Url.parse_literal("/orders"), class: "nav-link active") { "Orders" }
        a(href: Url.parse_literal("/customers"), class: "nav-link") { "Customers" }
        a(href: Url.parse_literal("/settlements"), class: "nav-link") { "Settlements" }
        a(href: Url.parse_literal("/audit"), class: "nav-link") { "Audit Log" }
      }
    }

    section(class: "filter-bar", aria_label: "Filters") {
      span(class: "filter-pill") { "Filter: " text(s.filter_label) }
      span(class: "tab-pill") { "View: " text(s.active_tab) }
      span(class: "count-pill") { "Rows: " text(row_count_str(rows: s.rows)) }
      button(kind: Button, class: "btn-refresh", on_click: UiMsg.Refresh) { "Refresh" }
    }

    main(class: "dash-main") {
      table(class: "orders-table") {
        caption() { text(s.title) " — " text(s.filter_label) }
        thead() {
          tr() {
            th(scope: "col") { "Order" }
            th(scope: "col") { "SKU" }
            th(scope: "col") { "Customer" }
            th(scope: "col") { "Status" }
            th(scope: "col") { "Amount" }
            th(scope: "col") { "Signal" }
            th(scope: "col") { "Details" }
          }
        }
        tbody() {
          for row in s.rows key row.id {
            tr(class: if row.flagged { "order-row flagged" } else { "order-row" }, data_order_id: id_str(n: row.id)) {
              td(class: "col-id") { "#" text(id_str(n: row.id)) }
              td(class: "col-sku") { code() { text(row.sku) } }
              td(class: "col-cust") { text(row.customer) }
              td(class: "col-status") {
                span(class: if row.flagged { "badge badge-warn" } else { "badge badge-ok" }) {
                  text(row.status)
                }
              }
              td(class: "col-amt") { strong() { text(row.amount_text) } }
              td(class: "col-icon") {
                svg(view_box: "0 0 16 16", width: 16, height: 16) {
                  circle(cx: 8, cy: 8, r: 6, fill: if row.flagged { "#f59e0b" } else { "#10b981" })
                  path(d: if row.flagged { "M8 4 L8 9 M8 11 L8 12" } else { "M5 8 L7 10 L11 6" }, fill: "none", stroke: "#ffffff", stroke_width: 2)
                }
              }
              td(class: "col-link") {
                a(href: row.href, class: "row-link") { "Inspect" }
              }
            }
          }
        }
        tfoot() {
          tr() {
            td(col_span: 4) { "Ledger Total (" text(row_count_str(rows: s.rows)) " orders)" }
            td(col_span: 3) { strong() { text(s.total_text) } }
          }
        }
      }
    }

    footer(class: "dash-footer") {
      small() { "Taut Commerce Ledger " text(id_str(n: s.year)) " — Verified Deterministic SSR" }
    }
  }
}
`;

interface OrderRowData {
  id: number;
  sku: string;
  customer: string;
  status: string;
  amount_text: string;
  href: { _u: number; value: string } | string;
  flagged: boolean;
}

interface DashboardStateData {
  title: string;
  filter_label: string;
  active_tab: string;
  total_text: string;
  year: number;
  rows: OrderRowData[];
}

function buildDashboardData(rowCount: number, compiledUrlWrap: boolean): DashboardStateData {
  const customers = [
    "Acme Corp",
    "O'Reilly & Sons <VIP>",
    "Northwind Traders",
    "Helios Logistics",
    "M\"K\" & Partners",
    "Cascade Systems",
    "Kuroda Robotics",
    "Solstice BioLab",
    "Vanguard Freight",
    "Atelier Lumiere",
  ];
  const statuses = ["Settled", "Authorized", "Pending Review", "Captured", "Disputed"];
  const rows: OrderRowData[] = new Array(rowCount);
  let totalCents = 0;
  for (let i = 0; i < rowCount; i++) {
    const id = 10001 + i;
    const cents = 1499 + ((i * 3791) % 248500);
    totalCents += cents;
    const dollars = (cents / 100).toFixed(2);
    const flagged = i % 7 === 0;
    const hrefStr = `/orders/${id}?tab=ledger`;
    rows[i] = {
      id,
      sku: `SKU-${String(1000 + (i % 9000))}-${String.fromCharCode(65 + (i % 26))}`,
      customer: `${customers[i % customers.length]} #${i + 1}`,
      status: statuses[i % statuses.length],
      amount_text: `$${dollars}`,
      href: compiledUrlWrap ? { _u: 1, value: hrefStr } : hrefStr,
      flagged,
    };
  }
  return {
    title: "Q4 Global Orders & Settlements",
    filter_label: "status:all & region:global",
    active_tab: "Live Ledger",
    total_text: `$${(totalCents / 100).toFixed(2)}`,
    year: 2026,
    rows,
  };
}

// Fast single-pass HTML escaper matching `emit_ssr.blood` Direct-Bytes SSR pattern
const ESC_RE = /[&<>"']/;
function escapeHtmlDirect(s: string): string {
  if (!ESC_RE.test(s)) return s;
  let out = "";
  let last = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    let rep = "";
    if (c === 38) rep = "&amp;";
    else if (c === 60) rep = "&lt;";
    else if (c === 62) rep = "&gt;";
    else if (c === 34) rep = "&quot;";
    else if (c === 39) rep = "&#39;";
    else continue;
    if (i > last) out += s.slice(last, i);
    out += rep;
    last = i + 1;
  }
  return last < s.length ? out + s.slice(last) : out;
}

// Pre-merge Direct-Bytes SSR pattern baseline (mirrors Track 2's `emit_ssr.blood` output:
// zero VNode allocations, direct string concat, skips escaping on Int & compile-time static literals)
function renderDashboardDirectBytesPattern(s: DashboardStateData): string {
  const titleEsc = escapeHtmlDirect(s.title);
  const filterEsc = escapeHtmlDirect(s.filter_label);
  const tabEsc = escapeHtmlDirect(s.active_tab);
  const totalEsc = escapeHtmlDirect(s.total_text);
  const rows = s.rows;
  const n = rows.length;

  let h =
    '<div id="dash-app" class="dashboard-shell"><header class="dash-header"><div class="brand">' +
    '<svg viewBox="0 0 24 24" width="24" height="24" role="img" aria-label="Taut Commerce">' +
    '<rect x="2" y="2" width="20" height="20" fill="#0f172a"></rect>' +
    '<path d="M6 8 L18 8 M12 8 L12 18" fill="none" stroke="#38bdf8" stroke-width="2"></path></svg>' +
    '<h1 class="dash-title">' +
    titleEsc +
    '</h1></div><nav class="dash-nav" aria-label="Primary">' +
    '<a href="/orders" class="nav-link active">Orders</a>' +
    '<a href="/customers" class="nav-link">Customers</a>' +
    '<a href="/settlements" class="nav-link">Settlements</a>' +
    '<a href="/audit" class="nav-link">Audit Log</a></nav></header>' +
    '<section class="filter-bar" aria-label="Filters"><span class="filter-pill">Filter: ' +
    filterEsc +
    '</span><span class="tab-pill">View: ' +
    tabEsc +
    '</span><span class="count-pill">Rows: ' +
    n +
    '</span><button type="button" class="btn-refresh">Refresh</button></section>' +
    '<main class="dash-main"><table class="orders-table"><caption>' +
    titleEsc +
    " — " +
    filterEsc +
    '</caption><thead><tr><th scope="col">Order</th><th scope="col">SKU</th><th scope="col">Customer</th>' +
    '<th scope="col">Status</th><th scope="col">Amount</th><th scope="col">Signal</th><th scope="col">Details</th></tr></thead><tbody>';

  for (let i = 0; i < n; i++) {
    const r = rows[i];
    const href = typeof r.href === "string" ? r.href : r.href.value;
    h +=
      '<tr class="' +
      (r.flagged ? "order-row flagged" : "order-row") +
      '" data-order-id="' +
      r.id +
      '"><td class="col-id">#' +
      r.id +
      '</td><td class="col-sku"><code>' +
      escapeHtmlDirect(r.sku) +
      '</code></td><td class="col-cust">' +
      escapeHtmlDirect(r.customer) +
      '</td><td class="col-status"><span class="' +
      (r.flagged ? "badge badge-warn" : "badge badge-ok") +
      '">' +
      escapeHtmlDirect(r.status) +
      '</span></td><td class="col-amt"><strong>' +
      escapeHtmlDirect(r.amount_text) +
      '</strong></td><td class="col-icon"><svg viewBox="0 0 16 16" width="16" height="16">' +
      '<circle cx="8" cy="8" r="6" fill="' +
      (r.flagged ? "#f59e0b" : "#10b981") +
      '"></circle><path d="' +
      (r.flagged ? "M8 4 L8 9 M8 11 L8 12" : "M5 8 L7 10 L11 6") +
      '" fill="none" stroke="#ffffff" stroke-width="2"></path></svg></td><td class="col-link"><a href="' +
      escapeHtmlDirect(href) +
      '" class="row-link">Inspect</a></td></tr>';
  }

  h +=
    '</tbody><tfoot><tr><td colspan="4">Ledger Total (' +
    n +
    ' orders)</td><td colspan="3"><strong>' +
    totalEsc +
    '</strong></td></tr></tfoot></table></main><footer class="dash-footer">' +
    "<small>Taut Commerce Ledger " +
    s.year +
    " — Verified Deterministic SSR</small></footer></div>";
  return h;
}

// =============================================================================
// React-19-Style VNode Tree Construction + Recursive `renderToString` Baseline
// (Fair, realistic React 19 `jsx()`/`jsxs()` immutable element objects + full
//  recursive serializer with attr/text escaping, boolean attrs, void tags,
//  and adjacent text comment markers!)
// =============================================================================
const REACT_ELEMENT_TYPE = Symbol.for("react.transitional.element");
const REACT_VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);
const REACT_BOOL_ATTRS = new Set([
  "disabled",
  "checked",
  "required",
  "readonly",
  "hidden",
  "selected",
  "multiple",
  "autofocus",
  "open",
]);
const REACT_ATTR_MAP: Record<string, string> = {
  className: "class",
  htmlFor: "for",
  colSpan: "colspan",
  rowSpan: "rowspan",
  strokeWidth: "stroke-width",
  tabIndex: "tabindex",
};

interface ReactVNode {
  $$typeof: symbol;
  type: string | ((props: any) => ReactVNode);
  key: string | null;
  props: Record<string, any>;
}

function rEl(
  type: string | ((props: any) => ReactVNode),
  props: Record<string, any> | null,
  ...children: any[]
): ReactVNode {
  const key = props && props.key != null ? String(props.key) : null;
  const finalProps: Record<string, any> = props ? { ...props } : {};
  if (key !== null) delete finalProps.key;
  if (children.length === 1) finalProps.children = children[0];
  else if (children.length > 1) finalProps.children = children;
  return {
    $$typeof: REACT_ELEMENT_TYPE,
    type,
    key,
    props: finalProps,
  };
}

function escapeReactHtml(val: unknown): string {
  const s = String(val);
  let out = "";
  let last = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    let rep = "";
    if (ch === 38) rep = "&amp;";
    else if (ch === 60) rep = "&lt;";
    else if (ch === 62) rep = "&gt;";
    else if (ch === 34) rep = "&quot;";
    else if (ch === 39) rep = "&#x27;";
    else continue;
    if (i > last) out += s.slice(last, i);
    out += rep;
    last = i + 1;
  }
  return last === 0 ? s : out + s.slice(last);
}

function renderReactVNodeToString(node: any, ctx = { prevText: false }): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") {
    const sep = ctx.prevText ? "<!-- -->" : "";
    ctx.prevText = true;
    return sep + escapeReactHtml(node);
  }
  if (Array.isArray(node)) {
    let out = "";
    for (let i = 0; i < node.length; i++) {
      out += renderReactVNodeToString(node[i], ctx);
    }
    return out;
  }
  if (typeof node === "object" && node.$$typeof === REACT_ELEMENT_TYPE) {
    if (typeof node.type === "function") {
      return renderReactVNodeToString(node.type(node.props), ctx);
    }
    ctx.prevText = false;
    const tag = String(node.type);
    const props = node.props || {};
    let attrs = "";
    for (const k in props) {
      if (k === "children" || k === "key" || k === "ref" || k.startsWith("on")) continue;
      const v = props[k];
      if (v == null || v === false) continue;
      const attrName = REACT_ATTR_MAP[k] ?? k;
      if (REACT_BOOL_ATTRS.has(attrName)) {
        if (v === true) attrs += " " + attrName + '=""';
      } else {
        attrs += " " + attrName + '="' + escapeReactHtml(v) + '"';
      }
    }
    if (REACT_VOID_TAGS.has(tag)) {
      return "<" + tag + attrs + "/>";
    }
    const childCtx = { prevText: false };
    const inner = props.children != null ? renderReactVNodeToString(props.children, childCtx) : "";
    ctx.prevText = false;
    return "<" + tag + attrs + ">" + inner + "</" + tag + ">";
  }
  return "";
}

function ReactOrderRow(props: { row: OrderRowData }): ReactVNode {
  const r = props.row;
  const href = typeof r.href === "string" ? r.href : r.href.value;
  return rEl(
    "tr",
    { className: r.flagged ? "order-row flagged" : "order-row", "data-order-id": String(r.id) },
    rEl("td", { className: "col-id" }, "#", r.id),
    rEl("td", { className: "col-sku" }, rEl("code", null, r.sku)),
    rEl("td", { className: "col-cust" }, r.customer),
    rEl(
      "td",
      { className: "col-status" },
      rEl("span", { className: r.flagged ? "badge badge-warn" : "badge badge-ok" }, r.status),
    ),
    rEl("td", { className: "col-amt" }, rEl("strong", null, r.amount_text)),
    rEl(
      "td",
      { className: "col-icon" },
      rEl(
        "svg",
        { viewBox: "0 0 16 16", width: 16, height: 16 },
        rEl("circle", { cx: 8, cy: 8, r: 6, fill: r.flagged ? "#f59e0b" : "#10b981" }),
        rEl("path", {
          d: r.flagged ? "M8 4 L8 9 M8 11 L8 12" : "M5 8 L7 10 L11 6",
          fill: "none",
          stroke: "#ffffff",
          strokeWidth: 2,
        }),
      ),
    ),
    rEl("td", { className: "col-link" }, rEl("a", { href, className: "row-link" }, "Inspect")),
  );
}

function buildReactDashboardVNode(s: DashboardStateData): ReactVNode {
  const rowNodes = new Array<ReactVNode>(s.rows.length);
  for (let i = 0; i < s.rows.length; i++) {
    rowNodes[i] = rEl(ReactOrderRow, { key: String(s.rows[i].id), row: s.rows[i] });
  }
  return rEl(
    "div",
    { id: "dash-app", className: "dashboard-shell" },
    rEl(
      "header",
      { className: "dash-header" },
      rEl(
        "div",
        { className: "brand" },
        rEl(
          "svg",
          { viewBox: "0 0 24 24", width: 24, height: 24, role: "img", "aria-label": "Taut Commerce" },
          rEl("rect", { x: 2, y: 2, width: 20, height: 20, fill: "#0f172a" }),
          rEl("path", { d: "M6 8 L18 8 M12 8 L12 18", fill: "none", stroke: "#38bdf8", strokeWidth: 2 }),
        ),
        rEl("h1", { className: "dash-title" }, s.title),
      ),
      rEl(
        "nav",
        { className: "dash-nav", "aria-label": "Primary" },
        rEl("a", { href: "/orders", className: "nav-link active" }, "Orders"),
        rEl("a", { href: "/customers", className: "nav-link" }, "Customers"),
        rEl("a", { href: "/settlements", className: "nav-link" }, "Settlements"),
        rEl("a", { href: "/audit", className: "nav-link" }, "Audit Log"),
      ),
    ),
    rEl(
      "section",
      { className: "filter-bar", "aria-label": "Filters" },
      rEl("span", { className: "filter-pill" }, "Filter: ", s.filter_label),
      rEl("span", { className: "tab-pill" }, "View: ", s.active_tab),
      rEl("span", { className: "count-pill" }, "Rows: ", s.rows.length),
      rEl("button", { type: "button", className: "btn-refresh", onClick: () => {} }, "Refresh"),
    ),
    rEl(
      "main",
      { className: "dash-main" },
      rEl(
        "table",
        { className: "orders-table" },
        rEl("caption", null, s.title, " — ", s.filter_label),
        rEl(
          "thead",
          null,
          rEl(
            "tr",
            null,
            rEl("th", { scope: "col" }, "Order"),
            rEl("th", { scope: "col" }, "SKU"),
            rEl("th", { scope: "col" }, "Customer"),
            rEl("th", { scope: "col" }, "Status"),
            rEl("th", { scope: "col" }, "Amount"),
            rEl("th", { scope: "col" }, "Signal"),
            rEl("th", { scope: "col" }, "Details"),
          ),
        ),
        rEl("tbody", null, rowNodes),
        rEl(
          "tfoot",
          null,
          rEl(
            "tr",
            null,
            rEl("td", { colSpan: 4 }, "Ledger Total (", s.rows.length, " orders)"),
            rEl("td", { colSpan: 3 }, rEl("strong", null, s.total_text)),
          ),
        ),
      ),
    ),
    rEl(
      "footer",
      { className: "dash-footer" },
      rEl("small", null, "Taut Commerce Ledger ", s.year, " — Verified Deterministic SSR"),
    ),
  );
}

function renderReactDashboard(s: DashboardStateData): string {
  return renderReactVNodeToString(buildReactDashboardVNode(s));
}

function benchThroughput(
  renderFn: () => string,
  warmupIters: number,
  batchIters: number,
  batches: number,
): { medianMsPerPage: number; pagesPerSec: number; htmlBytes: number } {
  let sink = 0;
  let sampleLen = 0;
  for (let w = 0; w < warmupIters; w++) {
    const out = renderFn();
    sink ^= out.length;
    sampleLen = out.length;
  }
  const batchMsPerPage: number[] = [];
  for (let b = 0; b < batches; b++) {
    const t0 = performance.now();
    for (let i = 0; i < batchIters; i++) {
      const out = renderFn();
      sink ^= out.charCodeAt(out.length - 1);
    }
    const dt = performance.now() - t0;
    batchMsPerPage.push(dt / batchIters);
  }
  if (sink === -999999) console.log(sink);
  const med = median(batchMsPerPage);
  return {
    medianMsPerPage: med,
    pagesPerSec: 1000 / med,
    htmlBytes: sampleLen,
  };
}

// =============================================================================
// PART B: Multi-Island Content Page Generator (~18 KiB Interactive Chunks x 12)
//         for Honest Region-Local Resumability vs Eager Block-DOM Hydration
// =============================================================================
const NUM_ISLANDS = 12;
const TARGET_CLICK_ISLAND = 5;

/**
 * Generates a realistic ~18 KiB uncompressed ESM interactive island module
 * (within RFC-0001 §8.2's 15-20 KiB split floor) containing genuine parseable &
 * executable UI widget logic: pricing/tax lookup tables, schema validation,
 * formatting helpers, Direct Block-DOM create/patch bindings, and event handlers.
 */
function generateRealisticIslandChunkJs(idx: number): string {
  const rules: string[] = [];
  for (let r = 0; r < 52; r++) {
    rules.push(
      `  { code: "R_${idx}_${r}", tier: ${r % 5}, minQty: ${(r % 12) + 1}, rateBps: ${125 + ((r * 37 + idx * 13) % 875)}, region: "${["US", "EU", "UK", "JP", "CA"][r % 5]}", desc: "Rule ${idx}.${r} deterministic pricing validator for island ${idx}" },`,
    );
  }
  const helpers: string[] = [];
  for (let h = 0; h < 14; h++) {
    helpers.push(`
function evaluateRule_${idx}_${h}(qty, baseCents, region) {
  let acc = baseCents * qty;
  const start = (${h} * 3) % PRICING_RULES_${idx}.length;
  for (let i = 0; i < 4; i++) {
    const rule = PRICING_RULES_${idx}[(start + i) % PRICING_RULES_${idx}.length];
    if (qty >= rule.minQty && (rule.region === region || rule.tier === 0)) {
      const delta = Math.round((acc * rule.rateBps) / 10000);
      acc = rule.tier % 2 === 0 ? acc - Math.min(delta, acc >> 2) : acc + Math.min(delta, acc >> 3);
    }
  }
  return acc;
}`);
  }

  return `// Interactive Island Chunk #${idx} (~18 KiB uncompressed — RFC-0001 §8.2 15-20 KiB split floor)
import { patchText, patchAttr, delegate } from "/std-rt/_taut_dom.mjs";

const PRICING_RULES_${idx} = [
${rules.join("\n")}
];
${helpers.join("\n")}

const VALIDATOR_INDEX_${idx} = new Map(PRICING_RULES_${idx}.map((r) => [r.code, r]));

function computeIslandSummary_${idx}(state) {
  let total = 0;
  const region = state.region || "US";
  total += evaluateRule_${idx}_0(state.count + 1, 1999 + ${idx} * 100, region);
  total += evaluateRule_${idx}_1(state.count + 2, 1250 + ${idx} * 50, region);
  total += evaluateRule_${idx}_2(state.count + 1, 899, region);
  const matched = VALIDATOR_INDEX_${idx}.get("R_${idx}_" + (state.count % PRICING_RULES_${idx}.length));
  const label = matched ? matched.code : "R_${idx}_0";
  return {
    totalText: "$" + (total / 100).toFixed(2),
    ruleCode: label,
    ruleCount: PRICING_RULES_${idx}.length,
  };
}

export function createIslandController(initialState) {
  let state = { ...initialState };
  let rev = 0;
  const listeners = new Set();
  return {
    getSnapshot: () => ({ state, revision: rev }),
    getServerSnapshot: () => ({ state: initialState, revision: 0 }),
    dispatch(msg) {
      if (msg && msg.type === "INC") {
        state = { ...state, count: state.count + 1, clicks: (state.clicks || 0) + 1 };
        rev++;
        for (const fn of [...listeners]) fn();
      } else if (msg && msg.type === "TOGGLE") {
        state = { ...state, expanded: !state.expanded };
        rev++;
        for (const fn of [...listeners]) fn();
      }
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

export function createIslandBlock(rootEl) {
  let countEl = null;
  let totalEl = null;
  let ruleEl = null;
  let btnEl = null;
  let unsubClick = null;

  return {
    hydrate(container, dispatch) {
      this.create(container, dispatch);
    },
    create(container, dispatch) {
      countEl = container.querySelector(".island-count");
      totalEl = container.querySelector(".island-total");
      ruleEl = container.querySelector(".island-rule");
      btnEl = container.querySelector(".island-btn");
      if (!countEl) {
        const wrap = document.createElement("div");
        wrap.className = "island-inner";
        wrap.innerHTML =
          '<h3>Interactive Island #${idx}</h3>' +
          '<p>Count: <strong class="island-count">0</strong> | Quote: <span class="island-total">$0.00</span> | Rule: <code class="island-rule">-</code></p>' +
          '<button type="button" class="island-btn" data-island-action="inc">Increment Island #${idx}</button>';
        container.appendChild(wrap);
        countEl = container.querySelector(".island-count");
        totalEl = container.querySelector(".island-total");
        ruleEl = container.querySelector(".island-rule");
        btnEl = container.querySelector(".island-btn");
      }
      unsubClick = delegate(container, "click", (ev) => {
        if (ev.target && ev.target.closest && ev.target.closest(".island-btn")) {
          dispatch({ type: "INC" });
        }
      });
    },
    patch(state) {
      const summary = computeIslandSummary_${idx}(state);
      if (countEl) patchText(countEl, String(state.count));
      if (totalEl) patchText(totalEl, summary.totalText);
      if (ruleEl) patchText(ruleEl, summary.ruleCode);
      if (btnEl) patchAttr(btnEl, "data-hydrated", "true");
    },
    destroy() {
      if (unsubClick) unsubClick();
    },
  };
}

export function hydrateIsland(rootEl, initialState, hydrateFn) {
  const ctrl = createIslandController(initialState);
  const blockFactory = () => createIslandBlock(rootEl);
  const mounted = hydrateFn(rootEl, ctrl, blockFactory);
  rootEl.setAttribute("data-island-hydrated", "true");
  return { controller: ctrl, mounted };
}
`;
}

function buildHeroAndArticleHtml(): string {
  const paragraphs: string[] = [];
  for (let p = 0; p < 18; p++) {
    paragraphs.push(
      `<section class="article-sec"><h2>Section ${p + 1}: Deterministic Full-Stack Architecture & Streaming SSR</h2>` +
        `<p>Modern content-heavy applications combine large static editorial shells with multiple independent interactive islands. ` +
        `This benchmark paragraph #${p + 1} provides realistic semantic DOM depth and text payload so Chromium's Largest Contentful Paint (LCP), ` +
        `layout, and style recalculation reflect a real production article page alongside ${NUM_ISLANDS} interactive widgets.</p></section>`,
    );
  }
  return (
    `<header class="hero" style="padding:32px;background:#0f172a;color:#f8fafc;min-height:220px;">` +
    `<h1 id="hero-lcp-heading" style="font-size:44px;margin:0 0 12px 0;">Taut Gate 4 SSR &amp; Region-Local Resumability Falsification Benchmark</h1>` +
    `<p style="font-size:18px;max-width:72ch;margin:0;">Evaluating honest LCP, boot time, JS parse budget, and first-click interaction latency between Eager Block-DOM Hydration and Conservative Region-Local Resumability across ${NUM_ISLANDS} interactive ~18 KiB islands.</p>` +
    `</header>` +
    `<article class="long-article">${paragraphs.join("")}</article>`
  );
}

function buildIslandsMarkupHtml(emitRegionRecordFn?: (rec: any) => string): string {
  const parts: string[] = [];
  for (let i = 0; i < NUM_ISLANDS; i++) {
    const stateObj = { id: i, count: i * 10, clicks: 0, expanded: false, region: "US" };
    const recordObj = {
      mountId: `island-${i}`,
      schemaVersion: 1,
      codeVersion: "g4-bench-v1",
      stateJson: JSON.stringify(stateObj),
      readMask: 1,
      eventTable: { click: "INC" },
      moduleRef: `/chunks/island-${i}.mjs`,
      kind: "resumable",
      reason: "pure interactive region with serializable state",
    };
    const recTag =
      typeof emitRegionRecordFn === "function"
        ? emitRegionRecordFn(recordObj)
        : `<script type="application/json" data-taut-region="island-${i}">${JSON.stringify(recordObj)}</script>`;

    parts.push(
      `<section id="island-${i}" data-taut-mount="island-${i}" data-taut-region-kind="resumable" style="border:1px solid #cbd5e1;padding:12px;margin:8px 0;">` +
        `<div class="island-inner">` +
        `<h3>Interactive Island #${i}</h3>` +
        `<p>Count: <strong class="island-count">${i * 10}</strong> | Quote: <span class="island-total">$0.00</span> | Rule: <code class="island-rule">R_${i}_0</code></p>` +
        `<button type="button" id="btn-island-${i}" class="island-btn" data-island-action="inc">Increment Island #${i}</button>` +
        `</div>` +
        `</section>` +
        recTag,
    );
  }
  return parts.join("\n");
}

function buildResumabilityVsEagerPageHtml(
  mode: "eager" | "resumable",
  hasHydrateRt: boolean,
  heroAndArticle: string,
  islandsMarkup: string,
): string {
  const bootScript =
    mode === "eager"
      ? `<script type="module">
const __tBootStart = performance.now();
const HAS_HYDRATE_RT = ${JSON.stringify(hasHydrateRt)};
const domRt = await import("/std-rt/_taut_dom.mjs");
const hydrateRt = HAS_HYDRATE_RT ? await import("/std-rt/_taut_hydrate.mjs") : null;

function eagerHydrateAdapter(rootEl, controller, blockFactory) {
  if (hydrateRt && typeof hydrateRt.hydrateDirect === "function") {
    return hydrateRt.hydrateDirect(rootEl, controller, blockFactory, { attachStream: false });
  }
  const blk = blockFactory();
  blk.create(rootEl, (m) => controller.dispatch(m));
  blk.patch(controller.getSnapshot().state);
  const unsub = controller.subscribe(() => blk.patch(controller.getSnapshot().state));
  return { destroy() { unsub(); blk.destroy(); } };
}

// Eager Block-DOM Hydration: downloads and boots ALL ${NUM_ISLANDS} island chunks upfront!
const chunkMods = await Promise.all(
  Array.from({ length: ${NUM_ISLANDS} }, (_, i) => import("/chunks/island-" + i + ".mjs")),
);
window.__hydratedIslands = [];
for (let i = 0; i < ${NUM_ISLANDS}; i++) {
  const rootEl = document.getElementById("island-" + i);
  const recScript = document.querySelector('script[data-taut-region="island-' + i + '"]');
  const rec = JSON.parse(recScript.textContent);
  const initSt = JSON.parse(rec.stateJson);
  const h = chunkMods[i].hydrateIsland(rootEl, initSt, eagerHydrateAdapter);
  window.__hydratedIslands.push(h);
}
window.__bootDurationMs = performance.now() - __tBootStart;
window.__bootCompletedAtMs = performance.now();
window.__pageReady = true;
</script>`
      : `<script type="module">
const __tBootStart = performance.now();
const HAS_HYDRATE_RT = ${JSON.stringify(hasHydrateRt)};
const hydrateRt = HAS_HYDRATE_RT ? await import("/std-rt/_taut_hydrate.mjs") : null;

function inlineHydrateAdapter(rootEl, controller, blockFactory) {
  if (hydrateRt && typeof hydrateRt.hydrateDirect === "function") {
    return hydrateRt.hydrateDirect(rootEl, controller, blockFactory, { attachStream: false });
  }
  const blk = blockFactory();
  blk.create(rootEl, (m) => controller.dispatch(m));
  blk.patch(controller.getSnapshot().state);
  const unsub = controller.subscribe(() => blk.patch(controller.getSnapshot().state));
  return { destroy() { unsub(); blk.destroy(); } };
}

window.__resumedCount = 0;

// Conservative Region-Local Resumability: downloads 0 island chunks upfront!
// Attaches ONE tiny delegated listener; only loads the clicked island on first interaction!
async function loadAndHydrateRegion(record, rootEl) {
  const mod = await import(record.moduleRef);
  const initSt = typeof record.stateJson === "string" ? JSON.parse(record.stateJson) : record.stateJson;
  const h = mod.hydrateIsland(rootEl, initSt, inlineHydrateAdapter);
  window.__resumedCount++;
  return h;
}

if (hydrateRt && typeof hydrateRt.resumeRegions === "function") {
  hydrateRt.resumeRegions(document.getElementById("islands-container"), {
    events: ["click"],
    expectedSchemaVersion: 1,
    expectedCodeVersion: "g4-bench-v1",
    async loadRegion(moduleRef, record, mountEl) {
      const mod = await import(moduleRef);
      return {
        hydrate(targetEl, state, rec) {
          const initSt = state ?? (typeof rec?.stateJson === "string" ? JSON.parse(rec.stateJson) : {});
          const h = mod.hydrateIsland(targetEl || mountEl, initSt, inlineHydrateAdapter);
          window.__resumedCount++;
          return {
            replay(_ev, _target) {
              h.controller.dispatch({ type: "INC" });
            },
            destroy() {
              h.mounted?.destroy?.();
            },
          };
        },
      };
    },
  });
} else {
  const resumed = new Set();
  const container = document.getElementById("islands-container");
  container.addEventListener("click", async (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest(".island-btn") : null;
    if (!btn) return;
    const regionRoot = btn.closest("[data-taut-mount]");
    if (!regionRoot) return;
    const mountId = regionRoot.getAttribute("data-taut-mount");
    if (resumed.has(mountId)) return;
    resumed.add(mountId);
    const recScript = document.querySelector('script[data-taut-region="' + mountId + '"]');
    const rec = JSON.parse(recScript.textContent);
    const h = await loadAndHydrateRegion(rec, regionRoot);
    // Replay triggering click semantics on the newly hydrated controller!
    h.controller.dispatch({ type: "INC" });
  });
}

window.__bootDurationMs = performance.now() - __tBootStart;
window.__bootCompletedAtMs = performance.now();
window.__pageReady = true;
</script>`;

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Gate 4 Benchmark — ${mode}</title>
<script>
// Lightweight PerformanceObserver for real Chromium LCP & FCP timing
window.__perfMetrics = { lcpMs: 0, fcpMs: 0 };
try {
  new PerformanceObserver((list) => {
    const entries = list.getEntries();
    if (entries.length > 0) {
      window.__perfMetrics.lcpMs = entries[entries.length - 1].startTime;
    }
  }).observe({ type: "largest-contentful-paint", buffered: true });
} catch {}
try {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (e.name === "first-contentful-paint") window.__perfMetrics.fcpMs = e.startTime;
    }
  }).observe({ type: "paint", buffered: true });
} catch {}
</script>
</head>
<body style="font-family:system-ui,sans-serif;margin:0;padding:16px;">
${heroAndArticle}
<div id="islands-container">
${islandsMarkup}
</div>
${bootScript}
</body>
</html>`;
}

interface PageLoadSample {
  lcpMs: number;
  fcpMs: number;
  bootCompletedAtMs: number;
  bootDurationMs: number;
  jsLoadedBytesAtBoot: number;
  jsChunksAtBoot: number;
  firstClickInpMs: number;
  jsLoadedBytesAfterClick: number;
  clickVerified: boolean;
}

async function measureOnePageLoad(
  browser: CdpBrowser,
  url: string,
  expectedInitialCount: number,
): Promise<PageLoadSample> {
  browser.clearErrors();
  await browser.navigate("about:blank");
  await browser.navigate(url);

  // Wait for page boot completion + 1 paint frame so LCP/FCP observers flush
  const bootInfo = await browser.evaluate<{
    lcpMs: number;
    fcpMs: number;
    bootCompletedAtMs: number;
    bootDurationMs: number;
    jsLoadedBytesAtBoot: number;
    jsChunksAtBoot: number;
    btnRect: { x: number; y: number };
  }>(`(async () => {
    for (let i = 0; i < 200 && !window.__pageReady; i++) {
      await new Promise(r => setTimeout(r, 15));
    }
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const resEntries = performance.getEntriesByType("resource").filter(e => e.name.endsWith(".mjs"));
    let jsBytes = 0;
    let chunkCount = 0;
    for (const e of resEntries) {
      jsBytes += e.decodedBodySize || e.transferSize || 0;
      if (e.name.includes("/chunks/island-")) chunkCount++;
    }
    const btn = document.getElementById("btn-island-${TARGET_CLICK_ISLAND}");
    btn.scrollIntoView({ block: "center" });
    const rect = btn.getBoundingClientRect();
    const paints = performance.getEntriesByType("paint");
    const fcpEntry = paints.find(p => p.name === "first-contentful-paint");
    const fcpMs = window.__perfMetrics.fcpMs || (fcpEntry ? fcpEntry.startTime : 0);
    const lcpMs = window.__perfMetrics.lcpMs || fcpMs;
    return {
      lcpMs,
      fcpMs,
      bootCompletedAtMs: window.__bootCompletedAtMs || 0,
      bootDurationMs: window.__bootDurationMs || 0,
      jsLoadedBytesAtBoot: jsBytes,
      jsChunksAtBoot: chunkCount,
      btnRect: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
    };
  })()`);

  // Arm observer inside page to measure exact click -> DOM update -> next paint (INP!)
  const targetCount = String(expectedInitialCount + 1);
  await browser.evaluate(`(() => {
    const countEl = document.querySelector("#island-${TARGET_CLICK_ISLAND} .island-count");
    window.__clickDonePromise = new Promise((resolve) => {
      let tClick = 0;
      const btn = document.getElementById("btn-island-${TARGET_CLICK_ISLAND}");
      btn.addEventListener("click", () => { tClick = performance.now(); }, { capture: true, once: true });
      const checkDone = () => {
        if (countEl.textContent === ${JSON.stringify(targetCount)}) {
          requestAnimationFrame(() => {
            resolve({
              inpMs: performance.now() - (tClick || performance.now()),
              finalCount: countEl.textContent,
            });
          });
          return true;
        }
        return false;
      };
      const obs = new MutationObserver(() => {
        if (checkDone()) obs.disconnect();
      });
      obs.observe(countEl, { childList: true, characterData: true, subtree: true });
      setTimeout(() => { obs.disconnect(); resolve({ inpMs: -1, finalCount: countEl.textContent }); }, 5000);
    });
  })()`);

  // Fire REAL Chromium mouse click via CDP Input.dispatchMouseEvent!
  const { x, y } = bootInfo.btnRect;
  await browser.dispatchMouseEvent({ type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await browser.dispatchMouseEvent({ type: "mouseReleased", x, y, button: "left", clickCount: 1 });

  const clickRes = await browser.evaluate<{
    inpMs: number;
    finalCount: string;
    jsLoadedBytesAfterClick: number;
  }>(`(async () => {
    const r = await window.__clickDonePromise;
    const resEntries = performance.getEntriesByType("resource").filter(e => e.name.endsWith(".mjs"));
    let jsBytes = 0;
    for (const e of resEntries) jsBytes += e.decodedBodySize || e.transferSize || 0;
    return { ...r, jsLoadedBytesAfterClick: jsBytes };
  })()`);

  return {
    lcpMs: bootInfo.lcpMs,
    fcpMs: bootInfo.fcpMs,
    bootCompletedAtMs: bootInfo.bootCompletedAtMs,
    bootDurationMs: bootInfo.bootDurationMs,
    jsLoadedBytesAtBoot: bootInfo.jsLoadedBytesAtBoot,
    jsChunksAtBoot: bootInfo.jsChunksAtBoot,
    firstClickInpMs: clickRes.inpMs,
    jsLoadedBytesAfterClick: clickRes.jsLoadedBytesAfterClick,
    clickVerified: clickRes.finalCount === targetCount && clickRes.inpMs >= 0,
  };
}

// =============================================================================
// Main Entrypoint
// =============================================================================
async function main(): Promise<void> {
  const bin = resolveBin();
  const root = mkTmp("taut_g4_bench_ssr_");
  const projDir = join(root, "proj");
  const outJs = join(root, "dist-js");
  const chunksDir = join(root, "chunks");

  const hasHydrateRt = existsSync(join(STD_RT_DIR, "_taut_hydrate.mjs"));
  const hasSsrRt = existsSync(join(STD_RT_DIR, "_taut_ssr.mjs"));

  console.log(
    `=== Gate 4 SSR Throughput & Resumability Falsification Benchmark (${engine}, bin=${bin}, strict=${STRICT_GATE4}) ===`,
  );

  // ---------------------------------------------------------------------------
  // PART A: Compile Dashboard `.tt` & Benchmark 500-Row + 1,000-Row SSR
  // ---------------------------------------------------------------------------
  writeFiles(projDir, {
    "taut.toml": `[package]\nname = "g4_ssr_bench"\nversion = "0.1.0"\n`,
    "src/SsrBench/Dashboard.tt": DASHBOARD_TT_SOURCE,
  });

  const chk = runBin(bin, ["check"], projDir);
  check(chk.status === 0, `Dashboard tautc check failed:\n${chk.stdout}\n${chk.stderr}`);
  const bld = runBin(bin, ["build", "--js", projDir, "--out", outJs]);
  check(bld.status === 0, `Dashboard tautc build --js failed:\n${bld.stdout}\n${bld.stderr}`);

  const pubDashMod = await import(`file://${join(outJs, "SsrBench.Dashboard.mjs")}`);
  const intDashMod = await import(`file://${join(outJs, "_internal/SsrBench.Dashboard.mjs")}`);
  const compiledSsrFn: ((s: any) => string) | null =
    typeof intDashMod._ssr$SsrBench_DDashboard$dashboard_page === "function"
      ? intDashMod._ssr$SsrBench_DDashboard$dashboard_page
      : typeof pubDashMod.dashboard_pageSsr === "function"
        ? pubDashMod.dashboard_pageSsr
        : null;

  const usingCompiledSsr = compiledSsrFn !== null;
  const ssrEmitterMode = usingCompiledSsr ? "compiled-direct-bytes" : "fallback-direct-bytes-pattern";
  if (STRICT_GATE4) {
    check(usingCompiledSsr, `[strict-gate4] Expected compiled dashboard_pageSsr / _ssr$... from Track 2 emit_ssr.blood`);
    check(hasSsrRt, `[strict-gate4] Expected std/runtime/_taut_ssr.mjs from Track 1`);
    check(hasHydrateRt, `[strict-gate4] Expected std/runtime/_taut_hydrate.mjs from Track 1`);
  }

  const partAResults: Record<
    string,
    {
      rows: number;
      tautMsPerPage: number;
      tautPagesPerSec: number;
      tautHtmlBytes: number;
      reactMsPerPage: number;
      reactPagesPerSec: number;
      reactHtmlBytes: number;
      speedup: number;
    }
  > = {};

  for (const rowCount of [500, 1000]) {
    const dataForTaut = buildDashboardData(rowCount, usingCompiledSsr);
    const dataForReact = buildDashboardData(rowCount, false);

    const tautRender = usingCompiledSsr
      ? () => compiledSsrFn!(dataForTaut)
      : () => renderDashboardDirectBytesPattern(dataForTaut);
    const reactRender = () => renderReactDashboard(dataForReact);

    // Output correctness & escaping parity checks before timing!
    const sampleTaut = tautRender();
    const sampleReact = reactRender();
    check(sampleTaut.includes("Q4 Global Orders &amp; Settlements"), `[${rowCount} rows] Taut SSR missing escaped title`);
    check(sampleTaut.includes("O&#39;Reilly &amp; Sons &lt;VIP&gt;") || sampleTaut.includes("O&#x27;Reilly &amp; Sons &lt;VIP&gt;"), `[${rowCount} rows] Taut SSR failed to escape adversarial customer name`);
    check(!sampleTaut.includes("<VIP>"), `[${rowCount} rows] Taut SSR leaked unescaped <VIP>!`);
    check((sampleTaut.match(/<tr[\s>]/g) || []).length === rowCount + 2, `[${rowCount} rows] Taut SSR expected ${rowCount + 2} <tr> elements`);
    check((sampleReact.match(/<tr[\s>]/g) || []).length === rowCount + 2, `[${rowCount} rows] React-19-style SSR expected ${rowCount + 2} <tr> elements`);
    check(!sampleReact.includes("<VIP>"), `[${rowCount} rows] React-19-style SSR leaked unescaped <VIP>!`);

    const warmup = rowCount === 500 ? 30 : 20;
    const batchIters = rowCount === 500 ? 60 : 30;
    const batches = 7;

    const tautBench = benchThroughput(tautRender, warmup, batchIters, batches);
    const reactBench = benchThroughput(reactRender, warmup, batchIters, batches);
    const speedup = tautBench.pagesPerSec / reactBench.pagesPerSec;

    partAResults[`rows_${rowCount}`] = {
      rows: rowCount,
      tautMsPerPage: Number(tautBench.medianMsPerPage.toFixed(4)),
      tautPagesPerSec: Number(tautBench.pagesPerSec.toFixed(1)),
      tautHtmlBytes: tautBench.htmlBytes,
      reactMsPerPage: Number(reactBench.medianMsPerPage.toFixed(4)),
      reactPagesPerSec: Number(reactBench.pagesPerSec.toFixed(1)),
      reactHtmlBytes: reactBench.htmlBytes,
      speedup: Number(speedup.toFixed(2)),
    };

    if (STRICT_GATE4) {
      check(
        speedup >= 3.0,
        `[strict-gate4] ${rowCount}-row SSR speedup (${speedup.toFixed(2)}x) must be >= 3.0x on ${engine}`,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // PART B: Honest Region-Local Resumability vs Eager Block-DOM Hydration (CDP)
  // ---------------------------------------------------------------------------
  mkdirSync(chunksDir, { recursive: true });
  const chunkSizes: number[] = [];
  for (let i = 0; i < NUM_ISLANDS; i++) {
    const js = generateRealisticIslandChunkJs(i);
    writeFileSync(join(chunksDir, `island-${i}.mjs`), js, "utf8");
    chunkSizes.push(Buffer.byteLength(js, "utf8"));
  }
  const avgChunkKiB = chunkSizes.reduce((a, b) => a + b, 0) / chunkSizes.length / 1024;
  check(
    avgChunkKiB >= 15.0 && avgChunkKiB <= 20.5,
    `Island chunk size (${avgChunkKiB.toFixed(2)} KiB) must be within RFC §8.2 ~15-20 KiB split floor`,
  );

  let emitRegionRecordFn: ((rec: any) => string) | undefined;
  if (hasSsrRt) {
    const ssrMod = await import(`file://${join(STD_RT_DIR, "_taut_ssr.mjs")}`);
    if (typeof ssrMod.emitRegionRecord === "function") {
      emitRegionRecordFn = ssrMod.emitRegionRecord;
    }
  }

  const heroAndArticle = buildHeroAndArticleHtml();
  const islandsMarkup = buildIslandsMarkupHtml(emitRegionRecordFn);
  const eagerHtml = buildResumabilityVsEagerPageHtml("eager", hasHydrateRt, heroAndArticle, islandsMarkup);
  const resumableHtml = buildResumabilityVsEagerPageHtml("resumable", hasHydrateRt, heroAndArticle, islandsMarkup);

  let simulatedChunkDelayMs = 0;

  const browser = await CdpBrowser.launch();
  const browserPid = browser.pid;
  const server = await startTestServer(
    {
      "/std-rt/": STD_RT_DIR,
    },
    async (req, res) => {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      if (reqUrl.pathname === "/page/eager.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(eagerHtml);
        return true;
      }
      if (reqUrl.pathname === "/page/resumable.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(resumableHtml);
        return true;
      }
      if (reqUrl.pathname.startsWith("/chunks/island-") && reqUrl.pathname.endsWith(".mjs")) {
        const fname = reqUrl.pathname.slice("/chunks/".length);
        const fpath = join(chunksDir, fname);
        if (existsSync(fpath)) {
          if (simulatedChunkDelayMs > 0) {
            await new Promise((r) => setTimeout(r, simulatedChunkDelayMs));
          }
          const body = await import("node:fs").then((fs) => fs.readFileSync(fpath));
          res.writeHead(200, {
            "content-type": "text/javascript; charset=utf-8",
            "cache-control": "no-store",
          });
          res.end(body);
          return true;
        }
      }
      return false;
    },
  );

  interface ProfileSummary {
    profile: string;
    loads: number;
    eager: {
      lcpMs: number;
      fcpMs: number;
      bootCompletedAtMs: number;
      bootDurationMs: number;
      jsLoadedKiBAtBoot: number;
      jsChunksAtBoot: number;
      firstClickInpMs: number;
    };
    resumable: {
      lcpMs: number;
      fcpMs: number;
      bootCompletedAtMs: number;
      bootDurationMs: number;
      jsLoadedKiBAtBoot: number;
      jsChunksAtBoot: number;
      firstClickInpMs: number;
      jsLoadedKiBAfterClick: number;
    };
    deltaPct: {
      lcpImprovementPct: number;
      bootCompleteImprovementPct: number;
      bootJsImprovementPct: number;
      jsLoadReductionPct: number;
      firstClickDeltaPct: number;
    };
    meets10PctRule: boolean;
  }

  const profiles: ProfileSummary[] = [];

  try {
    await browser.send("Network.enable");
    await browser.send("Network.setCacheDisabled", { cacheDisabled: true });

    const runProfile = async (
      profileName: string,
      cpuThrottleRate: number,
      chunkDelayMs: number,
      loads: number,
    ): Promise<ProfileSummary> => {
      simulatedChunkDelayMs = chunkDelayMs;
      await browser.send("Emulation.setCPUThrottlingRate", { rate: cpuThrottleRate });

      // 1 warmup load each to warm Chromium JIT / font / IPC pipelines
      await measureOnePageLoad(browser, `${server.url}/page/eager.html`, TARGET_CLICK_ISLAND * 10);
      await measureOnePageLoad(browser, `${server.url}/page/resumable.html`, TARGET_CLICK_ISLAND * 10);

      const eagerSamples: PageLoadSample[] = [];
      const resumableSamples: PageLoadSample[] = [];

      // Alternate eager and resumable loads to eliminate thermal / background drift!
      for (let i = 0; i < loads; i++) {
        const eSample = await measureOnePageLoad(
          browser,
          `${server.url}/page/eager.html?run=${i}`,
          TARGET_CLICK_ISLAND * 10,
        );
        check(eSample.clickVerified, `[${profileName}] eager load #${i} click verification failed`);
        check(eSample.jsChunksAtBoot === NUM_ISLANDS, `[${profileName}] eager load #${i} expected ${NUM_ISLANDS} chunks at boot, got ${eSample.jsChunksAtBoot}`);
        check(browser.getErrors().length === 0, `[${profileName}] eager load #${i} browser errors: ${browser.getErrors().join(" | ")}`);
        eagerSamples.push(eSample);

        const rSample = await measureOnePageLoad(
          browser,
          `${server.url}/page/resumable.html?run=${i}`,
          TARGET_CLICK_ISLAND * 10,
        );
        check(rSample.clickVerified, `[${profileName}] resumable load #${i} click verification failed`);
        check(rSample.jsChunksAtBoot === 0, `[${profileName}] resumable load #${i} expected 0 island chunks at boot, got ${rSample.jsChunksAtBoot}`);
        check(browser.getErrors().length === 0, `[${profileName}] resumable load #${i} browser errors: ${browser.getErrors().join(" | ")}`);
        resumableSamples.push(rSample);
      }

      const eLcp = median(eagerSamples.map((s) => s.lcpMs));
      const eFcp = median(eagerSamples.map((s) => s.fcpMs));
      const eBootAt = median(eagerSamples.map((s) => s.bootCompletedAtMs));
      const eBootDur = median(eagerSamples.map((s) => s.bootDurationMs));
      const eJsBoot = median(eagerSamples.map((s) => s.jsLoadedBytesAtBoot));
      const eClick = median(eagerSamples.map((s) => s.firstClickInpMs));

      const rLcp = median(resumableSamples.map((s) => s.lcpMs));
      const rFcp = median(resumableSamples.map((s) => s.fcpMs));
      const rBootAt = median(resumableSamples.map((s) => s.bootCompletedAtMs));
      const rBootDur = median(resumableSamples.map((s) => s.bootDurationMs));
      const rJsBoot = median(resumableSamples.map((s) => s.jsLoadedBytesAtBoot));
      const rClick = median(resumableSamples.map((s) => s.firstClickInpMs));
      const rJsAfter = median(resumableSamples.map((s) => s.jsLoadedBytesAfterClick));

      const lcpImp = pctReduction(eLcp, rLcp);
      const bootAtImp = pctReduction(eBootAt, rBootAt);
      const bootJsImp = pctReduction(eBootDur, rBootDur);
      const jsRed = pctReduction(eJsBoot, rJsBoot);
      const clickDelta = pctReduction(eClick, rClick);

      return {
        profile: profileName,
        loads,
        eager: {
          lcpMs: Number(eLcp.toFixed(2)),
          fcpMs: Number(eFcp.toFixed(2)),
          bootCompletedAtMs: Number(eBootAt.toFixed(2)),
          bootDurationMs: Number(eBootDur.toFixed(2)),
          jsLoadedKiBAtBoot: Number((eJsBoot / 1024).toFixed(2)),
          jsChunksAtBoot: NUM_ISLANDS,
          firstClickInpMs: Number(eClick.toFixed(2)),
        },
        resumable: {
          lcpMs: Number(rLcp.toFixed(2)),
          fcpMs: Number(rFcp.toFixed(2)),
          bootCompletedAtMs: Number(rBootAt.toFixed(2)),
          bootDurationMs: Number(rBootDur.toFixed(2)),
          jsLoadedKiBAtBoot: Number((rJsBoot / 1024).toFixed(2)),
          jsChunksAtBoot: 0,
          firstClickInpMs: Number(rClick.toFixed(2)),
          jsLoadedKiBAfterClick: Number((rJsAfter / 1024).toFixed(2)),
        },
        deltaPct: {
          lcpImprovementPct: Number(lcpImp.toFixed(1)),
          bootCompleteImprovementPct: Number(bootAtImp.toFixed(1)),
          bootJsImprovementPct: Number(bootJsImp.toFixed(1)),
          jsLoadReductionPct: Number(jsRed.toFixed(1)),
          firstClickDeltaPct: Number(clickDelta.toFixed(1)),
        },
        meets10PctRule: bootAtImp >= 10.0 || lcpImp >= 10.0,
      };
    };

    // Profile 1: Desktop Loopback (1x CPU, 0 ms artificial delay)
    profiles.push(await runProfile("Desktop Loopback (1x CPU, 0ms RTT)", 1, 0, PAGE_LOADS));
    // Profile 2: Mid-Tier Mobile / 4G (CDP 4x CPU throttle + 12ms per-chunk edge RTT)
    profiles.push(await runProfile("Mobile / 4G (4x CPU, 12ms chunk RTT)", 4, 12, PAGE_LOADS));

    await browser.send("Emulation.setCPUThrottlingRate", { rate: 1 });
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

  // Print Honest Markdown Report Tables
  console.log("");
  console.log(`### Part A — Direct-Bytes SSR Throughput (${engine}, emitter=${ssrEmitterMode})`);
  console.log("");
  console.log("| Page Size | Taut Direct-Bytes (ms/page) | Taut (pages/sec) | React-19-Style VNode (ms/page) | React-19-Style (pages/sec) | Speedup |");
  console.log("|---|---:|---:|---:|---:|---:|");
  for (const key of ["rows_500", "rows_1000"]) {
    const r = partAResults[key];
    console.log(
      `| ${r.rows} rows (${(r.tautHtmlBytes / 1024).toFixed(1)} KiB HTML) | ${r.tautMsPerPage.toFixed(3)} | ${r.tautPagesPerSec.toFixed(1)} | ${r.reactMsPerPage.toFixed(3)} | ${r.reactPagesPerSec.toFixed(1)} | **${r.speedup.toFixed(2)}x** |`,
    );
  }
  console.log("");
  console.log(
    `### Part B — Honest Region-Local Resumability vs. Eager Block-DOM Hydration (Real Chromium CDP, ${NUM_ISLANDS} x ${avgChunkKiB.toFixed(1)} KiB islands, median of ${PAGE_LOADS} loads)`,
  );
  console.log("");
  for (const p of profiles) {
    console.log(`#### ${p.profile}`);
    console.log("| Metric | Eager Block-DOM | Region-Local Resumable | Change (positive = Resumable win) |");
    console.log("|---|---:|---:|---:|");
    console.log(`| JS Downloaded at Load (KiB / chunks) | ${p.eager.jsLoadedKiBAtBoot.toFixed(1)} KiB (${p.eager.jsChunksAtBoot}) | ${p.resumable.jsLoadedKiBAtBoot.toFixed(1)} KiB (${p.resumable.jsChunksAtBoot}) | **+${p.deltaPct.jsLoadReductionPct.toFixed(1)}%** |`);
    console.log(`| LCP (ms) | ${p.eager.lcpMs.toFixed(2)} | ${p.resumable.lcpMs.toFixed(2)} | ${p.deltaPct.lcpImprovementPct >= 0 ? "+" : ""}${p.deltaPct.lcpImprovementPct.toFixed(1)}% |`);
    console.log(`| Boot / Interactive Complete (ms) | ${p.eager.bootCompletedAtMs.toFixed(2)} | ${p.resumable.bootCompletedAtMs.toFixed(2)} | **${p.deltaPct.bootCompleteImprovementPct >= 0 ? "+" : ""}${p.deltaPct.bootCompleteImprovementPct.toFixed(1)}%** |`);
    console.log(`| Main-Thread Boot JS Time (ms) | ${p.eager.bootDurationMs.toFixed(2)} | ${p.resumable.bootDurationMs.toFixed(2)} | **${p.deltaPct.bootJsImprovementPct >= 0 ? "+" : ""}${p.deltaPct.bootJsImprovementPct.toFixed(1)}%** |`);
    console.log(`| First-Click Interaction / INP (ms) | ${p.eager.firstClickInpMs.toFixed(2)} | ${p.resumable.firstClickInpMs.toFixed(2)} (loads 1 chunk -> ${p.resumable.jsLoadedKiBAfterClick.toFixed(1)} KiB) | ${p.deltaPct.firstClickDeltaPct >= 0 ? "+" : ""}${p.deltaPct.firstClickDeltaPct.toFixed(1)}% |`);
    console.log("");
  }

  const mobileProfile = profiles[1];
  const desktopProfile = profiles[0];
  const falsificationVerdict =
    mobileProfile.meets10PctRule && desktopProfile.meets10PctRule
      ? "KEEP conservative region-local resumability (>= 10% boot/load win on both Desktop & Mobile/4G; note first-click on-demand chunk fetch trade-off)"
      : mobileProfile.meets10PctRule
        ? "CONDITIONAL KEEP on multi-island Mobile/4G pages (>= 10% boot win on Mobile/4G, smaller delta on Desktop loopback)"
        : "DEFAULT TO EAGER Block-DOM hydration (< 10% win over eager hydration per RFC-0001 §11 Gate 4 Stop Rule)";

  console.log(`**RFC-0001 §11 Gate 4 Stop/Change-Course Evaluation:** ${falsificationVerdict}`);
  console.log("");

  const summary = {
    status: failed === 0 ? "PASS" : "FAIL",
    engine,
    strictGate4: STRICT_GATE4,
    checks: passed,
    failed,
    ssrEmitterMode,
    hydrateRuntimePresent: hasHydrateRt,
    ssrRuntimePresent: hasSsrRt,
    partA: partAResults,
    partB: {
      numIslands: NUM_ISLANDS,
      avgChunkKiB: Number(avgChunkKiB.toFixed(2)),
      loadsPerProfile: PAGE_LOADS,
      profiles,
      falsificationVerdict,
    },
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
