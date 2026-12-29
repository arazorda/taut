/**
 * Taut Gate 4 Track 2 — Direct-Bytes HTML SSR Compiler Backend (`emit_ssr.blood`),
 * Orthogonal Region Resumability Classification (`__tautSsrMeta`),
 * Fail-Closed Public Caching Metadata (`publicCacheable`),
 * & `tautc query --cost [--json]` Differential Verification Suite
 * (`diff_gate4_ssr_compiler.ts`)
 *
 * Dual-runtime safe on BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_gate4_ssr_compiler.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_gate4_ssr_compiler.ts [--bin <path-to-tautc>]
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
  const cached = resolve(COMPILER_DIR, ".blood/bin/tautc_g4_ssr");
  if (existsSync(cached)) return cached;
  const fallback = resolve(COMPILER_DIR, "tautc");
  if (existsSync(fallback)) return fallback;
  const out = join(mkTmp("tautc_g4_ssr_bin_"), "tautc");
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

function buildJsProject(
  bin: string,
  files: Record<string, string>,
): { dir: string; outDir: string } {
  const dir = mkTmp("taut_g4_ssr_");
  const outDir = join(dir, "dist");
  writeFiles(dir, {
    "taut.toml": `[package]\nname = "g4_ssr_test"\nversion = "0.1.0"\n`,
    ...files,
  });
  const r = runBin(bin, ["build", "--js", "--no-verified", "--no-cache", "--out", outDir, dir]);
  if (r.status !== 0) {
    throw new Error(`tautc build --js failed:\nSTDOUT:\n${r.stdout}\nSTDERR:\n${r.stderr}`);
  }
  return { dir, outDir };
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
// Independent Pure VNode -> HTML Reference Oracle (for Direct-Bytes SSR parity)
// =============================================================================
const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);
const BOOL_ATTRS = new Set([
  "disabled", "checked", "required", "readonly", "hidden", "selected",
  "multiple", "autofocus", "open", "novalidate", "controls", "autoplay",
  "loop", "muted", "playsinline", "inert", "reversed", "draggable", "spellcheck",
]);

function escHtml(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!),
  );
}

function checkUrl(v: unknown): string {
  const u = typeof v === "object" && v !== null && "_u" in v ? String((v as any).value) : String(v ?? "");
  if (/^(javascript|vbscript):|^data:(?!image\/(png|jpe?g|gif|webp);base64,)/i.test(u.replace(/[\0-\x20\x7f]+/g, ""))) {
    throw Object.assign(new Error("UnsafeUrl"), { name: "TautDefect", tag: "UnsafeUrl" });
  }
  return u;
}

function renderVNodeOracleHtml(v: any): string {
  if (v == null || v === false) return "";
  if (typeof v !== "object") return escHtml(v);
  if (v._k === "E") return "";
  if (v._k === "T") return escHtml(v.value ?? "");
  if (v._k === "F") return (v.children || []).map((c: any) => renderVNodeOracleHtml(c)).join("");
  if (v._k === "X") {
    const ch = (v.children || []).map((c: any) => renderVNodeOracleHtml(c)).join("");
    return `<div data-taut-foreign="${escHtml(v.name)}">${ch}</div>`;
  }
  if (v._k === "H") {
    const tag = String(v.tag);
    const props = v.props || {};
    const isInput = tag === "input";
    const isTextarea = tag === "textarea";
    const isSelect = tag === "select";
    const hasDef = "defaultValue" in props || "default_value" in props;
    const isPwd = isInput && props.type === "password";
    let attrs = "";
    let taBody: string | null = null;
    for (const [rk, rawVal] of Object.entries(props)) {
      if (rawVal == null || rawVal === false) continue;
      if (/^on([A-Z_]|$)/.test(rk)) continue;
      if (hasDef && (isInput || isTextarea || isSelect) && (rk === "data_reset_rev" || rk === "reset_rev")) continue;
      if (isTextarea && (rk === "value" || rk === "defaultValue" || rk === "default_value")) {
        taBody = escHtml(rawVal);
        continue;
      }
      if (isSelect && (rk === "value" || rk === "defaultValue" || rk === "default_value")) continue;
      if (isInput && (rk === "value" || rk === "defaultValue" || rk === "default_value")) {
        if (isPwd) continue;
        attrs += ` value="${escHtml(rawVal)}"`;
        continue;
      }
      if (isInput && (rk === "defaultChecked" || rk === "default_checked")) {
        if (rawVal) attrs += " checked";
        continue;
      }
      if (rk === "style_vars") {
        const parts: string[] = [];
        for (const [sk, sv] of Object.entries(rawVal as Record<string, unknown>)) {
          if (sv == null) continue;
          let p = "";
          if (/^--[a-zA-Z0-9_-]+$/.test(sk)) p = sk;
          else if (/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(sk)) p = "--" + sk.replace(/_/g, "-");
          else continue;
          const s = String(sv);
          if (/[;{}\r\n]|expression\s*\(|javascript:/i.test(s)) continue;
          parts.push(`${p}:${escHtml(s)}`);
        }
        if (parts.length > 0) attrs += ` style="${parts.join(";")}"`;
        continue;
      }
      if (rk === "class" || rk === "className") {
        const s = (typeof rawVal === "object" && "_c" in (rawVal as any) ? String((rawVal as any).value) : String(rawVal))
          .trim()
          .replace(/\s+/g, " ");
        if (s) attrs += ` class="${escHtml(s)}"`;
        continue;
      }
      if (tag === "button" && rk === "kind") {
        attrs += ` type="${String(rawVal).toLowerCase()}"`;
        continue;
      }
      if (tag === "img" && rk === "alt") {
        const altS = (rawVal as any)?.tag === "Description" ? String((rawVal as any).value) : "";
        attrs += ` alt="${escHtml(altS)}"`;
        continue;
      }
      const n = /^(aria|data)_/.test(rk) ? rk.replace(/_/g, "-") : rk === "htmlFor" ? "for" : rk === "viewbox" ? "viewBox" : rk;
      if ((n === "popover" || n === "hidden") && typeof rawVal === "string") {
        attrs += rawVal === "" ? ` ${n}` : ` ${n}="${escHtml(rawVal)}"`;
        continue;
      }
      if (BOOL_ATTRS.has(n)) {
        if (rawVal === true) attrs += ` ${n}`;
        continue;
      }
      if (n === "href" || n === "src" || n === "action" || n === "poster" || n === "cite") {
        attrs += ` ${n}="${escHtml(checkUrl(rawVal))}"`;
        continue;
      }
      attrs += ` ${n}="${escHtml(rawVal)}"`;
    }
    if (VOID_TAGS.has(tag)) return `<${tag}${attrs}>`;
    const body = (taBody ?? "") + (v.children || []).map((c: any) => renderVNodeOracleHtml(c)).join("");
    return `<${tag}${attrs}>${body}</${tag}>`;
  }
  return "";
}

function stripComments(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, "");
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const isBun = typeof (globalThis as any).Bun !== "undefined";
  const runtimeTag = isBun ? `Bun ${(globalThis as any).Bun.version}` : `Node ${process.version}`;
  console.log(`[diff_gate4_ssr_compiler] running on ${runtimeTag} with ${bin}`);

  try {
    // =========================================================================
    // §1. Zero-byte SSR overhead on non-view modules & escape-elision check
    // =========================================================================
    {
      const { outDir } = buildJsProject(bin, {
        "src/PureLib.tt": `module PureLib
level L1

pub fn double(n: Int) -> Int = n * 2
`,
        "src/StaticHero.tt": `module StaticHero
level L1
realm client

import Core.Int

pub view hero_view(n: Int, ok: Bool) -> View(Never) content { Flow, Sectioning, Heading, Phrasing, Interactive, Embedded } = {
  section(class: ClassList.of("hero  featured"), data_version: 2, hidden: ok) {
    h1() { "Taut Direct-Bytes SSR" }
    p() { text(Int.to_text(n)) }
    hr()
    a(href: Url.parse_literal("https://taut.dev/docs")) { "Read Docs" }
    img(src: Url.parse_literal("/logo.png"), alt: Decorative, width: 32, height: 32)
  }
}
`,
      });

      const pureInt = readFileSync(join(outDir, "_internal/PureLib.mjs"), "utf8");
      const purePub = readFileSync(join(outDir, "PureLib.mjs"), "utf8");
      check(!pureInt.includes("_ssr$") && !pureInt.includes("function _eH") && !pureInt.includes("function _eA"), "Non-view module must have 0 B SSR helpers");
      check(!purePub.includes("__tautSsrMeta"), "Non-view/non-route module must have 0 B __tautSsrMeta");

      const heroInt = readFileSync(join(outDir, "_internal/StaticHero.mjs"), "utf8");
      const heroPub = readFileSync(join(outDir, "StaticHero.mjs"), "utf8");
      check(!heroInt.includes("function _eH") && !heroInt.includes("function _eA") && !heroInt.includes("function _sU") && !heroInt.includes("function _sC"), "Static literals + Int/Bool view must skip all runtime escapers");
      check(!heroInt.includes("</hr>") && !heroInt.includes("</img>"), "Void tags must never emit closing tags");

      const heroMod = await import(pathToFileURL(join(outDir, "StaticHero.mjs")).href);
      const ssrHtml: string = heroMod.hero_viewSsr(42, true);
      const oracleHtml: string = renderVNodeOracleHtml(heroMod.hero_view(42, true));
      check(ssrHtml === oracleHtml, `StaticHero SSR vs VNode oracle mismatch:\n  SSR:    ${ssrHtml}\n  Oracle: ${oracleHtml}`);
      check(ssrHtml.includes('<section class="hero featured" data-version="2" hidden>'), `Normalized ClassList & Int attr missing: ${ssrHtml}`);
      check(ssrHtml.includes("<hr>") && !ssrHtml.includes("</hr>"), `Void <hr> mismatch: ${ssrHtml}`);
      check(ssrHtml.includes('<img src="/logo.png" alt="" width="32" height="32">'), `Void <img> mismatch: ${ssrHtml}`);

      // Verify View(Never) metadata: static + eventReachable=false + zeroJsEligible=true
      const meta = heroMod.__tautSsrMeta?.views?.hero_view;
      check(
        meta &&
          meta.regionKind === "static" &&
          meta.eventReachable === false &&
          meta.updateReachable === false &&
          meta.zeroJsEligible === true &&
          meta.ssrFn === "hero_viewSsr",
        `StaticHero __tautSsrMeta mismatch: ${JSON.stringify(meta)}`,
      );
      check(heroPub.includes("export function hero_viewSsr("), "Public hero_viewSsr export missing");
    }

    // =========================================================================
    // §2. Full Direct-Bytes SSR Parity vs Pure VNode Oracle:
    //     XSS, RCDATA, void tags, closed SVG, style_vars, aria_live,
    //     commandfor/command, popover*, boolean attrs, Draft/Decimal53/password,
    //     if/match, keyed for loops inside <tbody> & <select>, nested views!
    // =========================================================================
    {
      const { outDir } = buildJsProject(bin, {
        "src/Badge.tt": `module Badge
level L1
realm client

pub view status_badge(label: Text, urgent: Bool) -> View(Never) content { Flow, Phrasing } = {
  span(class: if urgent { "badge urgent" } else { "badge" }, aria_live: "polite") {
    text(label)
  }
}
`,
        "src/FullSsr.tt": `module FullSsr
level L1
realm client

import Core.Int
import Core.Decimal
import Badge

pub domain Usd = Decimal53(2) in 0.00d..=100000.00d

pub type Mode =
  | Editing(Text)
  | Preview

pub fn mk_editing(d: Text) -> Mode = Mode.Editing(d)
pub fn mk_preview() -> Mode = Mode.Preview

pub struct Row {
  id: Int,
  title: Text,
  qty: Int,
  selected: Bool,
}

pub struct State {
  heading: Text,
  subtitle: Text,
  link_href: Text,
  note: Text,
  price: Usd,
  secret_pw: Text,
  locked: Bool,
  open_dlg: Bool,
  accent: Text,
  mode: Mode,
  rows: Array(Row),
  choice: Text,
}

pub type UiMsg =
  | Save
  | SetNote(Text)
  | SetPrice(Text)
  | Pick(Int)

pub view full_page(s: State) -> View(UiMsg) content { Flow, Sectioning, Heading, Phrasing, Interactive, Form, Label, Embedded } = {
  main(
    id: "page-root",
    class: "container",
    style_vars: { card_x: s.accent, gap: "8px" },
    aria_live: "polite",
  ) {
    header() {
      h1(title: s.heading) {
        "Title: "
        text(s.heading)
      }
      Badge.status_badge(label: s.subtitle, urgent: s.locked)
      br()
      a(href: Url.parse(s.link_href)) { "External Link" }
    }

    form(action: Url.parse_literal("/submit"), method: "POST", on_submit: UiMsg.Save) {
      label(html_for: "price-in") { "Price" }
      input(
        id: "price-in",
        default_value: Decimal.to_text(s.price),
        data_reset_rev: 1,
        required: true,
        readonly: s.locked,
        on_input: UiMsg.SetPrice,
      )
      label(html_for: "pw-in") { "Password" }
      input(
        id: "pw-in",
        kind: "password",
        default_value: s.secret_pw,
        autocomplete: "current-password",
      )
      label(html_for: "note-in") { "Note" }
      textarea(id: "note-in", value: s.note, disabled: s.locked, on_input: UiMsg.SetNote)
      select(aria_label: "Choice", multiple: false, disabled: s.locked) {
        for r in s.rows key r.id {
          option(value: Int.to_text(r.id), selected: r.selected) {
            text(r.title)
          }
        }
      }
      button(kind: Submit, disabled: s.locked) { "Submit" }
      button(kind: Button, command_for: "info-dlg", command: "show-modal", popover_target: "tip-pop", popover_target_action: "toggle", on_click: UiMsg.Save) {
        "Open Dialog"
      }
    }

    dialog(id: "info-dlg", open: s.open_dlg, closed_by: "any") {
      p() { "Modal body" }
    }
    div(id: "tip-pop", popover: "auto", hidden: s.locked) {
      "Popover hint"
    }

    section(id: "cond-sec") {
      if s.locked {
        p(class: "warn") { "Locked" }
      } else {
        p(class: "ok") { "Editable" }
      }
      match s.mode {
        Editing(draft) => span(class: "draft") { text(draft) },
        Preview => span(class: "preview") { "Preview Mode" },
      }
    }

    table(id: "items-tbl") {
      colgroup() {
        col(span: 1)
        col(span: 2)
      }
      thead() {
        tr() {
          th() { "ID" }
          th() { "Item" }
          th() { "Qty" }
        }
      }
      tbody() {
        for r in s.rows key r.id {
          tr(data_row_id: Int.to_text(r.id)) {
            td() { text(Int.to_text(r.id)) }
            td() { text(r.title) }
            td() { text(Int.to_text(r.qty)) }
          }
        }
      }
    }

    svg(view_box: "0 0 100 40", width: 100, height: 40) {
      title() { "Chart" }
      g(fill: "none") {
        rect(x: 2, y: 2, width: 96, height: 36, stroke_width: 2)
        circle(cx: 20, cy: 20, r: 8)
        line(x1: 0, y1: 0, x2: 100, y2: 40, stroke_width: 1)
        polyline(points: "0,0 50,20 100,0")
        polygon(points: "10,10 20,30 30,10")
        path(d: "M0 0 L10 10", stroke_width: 3)
        text(x: 10, y: 25) { text(s.subtitle) }
      }
    }
  }
}
`,
      });

      const fullMod = await import(pathToFileURL(join(outDir, "FullSsr.mjs")).href);
      const fullInt = await import(pathToFileURL(join(outDir, "_internal/FullSsr.mjs")).href);

      // 2a. Normal & XSS adversarial payloads
      const xssState = {
        heading: `<script>alert("xss")</script> & 'quotes'`,
        subtitle: `<b>bold & "quoted"</b>`,
        link_href: `https://example.com/?a=1&b="2"`,
        note: `Line 1\n</textarea><script>pwn()</script>`,
        price: 1999, // Decimal53(2) = 19.99
        secret_pw: `SUPER_SECRET_PASSWORD_999`,
        locked: false,
        open_dlg: true,
        accent: `14px`,
        mode: fullInt.mk_editing(`<em>draft & <tag></em>`),
        rows: [
          { id: 1, title: `Alpha & <Beta>`, qty: 3, selected: true },
          { id: 2, title: `</option><img src=x onerror=alert(1)>`, qty: 7, selected: false },
        ],
        choice: "1",
      };

      const ssrHtml: string = fullMod.full_pageSsr(xssState);
      const vnode = fullInt._view$FullSsr$full_page(xssState);
      const oracleHtml: string = renderVNodeOracleHtml(vnode);

      // Strip lightweight comment hydration markers for DOM-structure string parity check
      // (Note: Decimal53 auto-adds type="text" inputmode="decimal" in SSR/Block-DOM, which VNode lacks;
      // normalize that single intentional attribute addition when comparing against VNode oracle!)
      const normSsr = stripComments(ssrHtml).replace(' type="text" inputmode="decimal"', "");
      check(normSsr === oracleHtml, `FullSsr parity mismatch:\n  SSR:    ${normSsr}\n  Oracle: ${oracleHtml}`);

      // Explicit XSS neutralization assertions
      check(!ssrHtml.includes("<script>"), "XSS <script> must be escaped in SSR HTML");
      check(ssrHtml.includes("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &#39;quotes&#39;"), "Dynamic text XSS escaping mismatch");
      check(ssrHtml.includes('title="&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &#39;quotes&#39;"'), "Dynamic attr XSS escaping mismatch");
      check(!ssrHtml.includes("</textarea><script>"), "RCDATA </textarea> breakout must be escaped");
      check(ssrHtml.includes("<textarea id=\"note-in\">Line 1\n&lt;/textarea&gt;&lt;script&gt;pwn()&lt;/script&gt;</textarea>"), "RCDATA textarea body escaping mismatch");
      check(!ssrHtml.includes("</option><img"), "RCDATA </option> breakout must be escaped");

      // Decimal53 auto type="text" inputmode="decimal" & password never echoed & data_reset_rev omitted
      check(ssrHtml.includes('<input type="text" inputmode="decimal" id="price-in" value="19.99" required>'), `Decimal53 Draft input mismatch in: ${ssrHtml}`);
      check(!ssrHtml.includes("data-reset-rev") && !ssrHtml.includes("data_reset_rev"), "Draft reset_rev must not leak into SSR HTML");
      check(!ssrHtml.includes("SUPER_SECRET_PASSWORD_999"), "Password / Secret value MUST NEVER be echoed into SSR HTML!");
      check(ssrHtml.includes('<input id="pw-in" type="password" autocomplete="current-password">'), "Password input must omit value attribute");

      // Void tags, SVG canonical attrs, style_vars, aria_live, commandfor/command, popover*, closedby
      check(!ssrHtml.includes("</input>") && !ssrHtml.includes("</br>") && !ssrHtml.includes("</col>"), "Void tags must never emit closing tags");
      check(ssrHtml.includes('style="--card-x:14px;--gap:8px"'), `style_vars mismatch: ${ssrHtml}`);
      check(ssrHtml.includes('aria-live="polite"'), "aria-live attr missing");
      check(ssrHtml.includes('commandfor="info-dlg" command="show-modal"'), "commandfor/command attrs missing");
      check(ssrHtml.includes('popovertarget="tip-pop" popovertargetaction="toggle"'), "popovertarget attrs missing");
      check(ssrHtml.includes('<dialog id="info-dlg" open closedby="any">'), "dialog open/closedby attrs missing");
      check(ssrHtml.includes('<div id="tip-pop" popover="auto">'), "popover=\"auto\" attr missing");
      check(ssrHtml.includes('<svg viewBox="0 0 100 40" width="100" height="40">'), "SVG viewBox mismatch");
      check(ssrHtml.includes('stroke-width="2"') && ssrHtml.includes('stroke-width="3"'), "SVG stroke-width mismatch");

      // Hydration marker hygiene: allowed between adjacent text in <h1> and at cond in <section>,
      // FORBIDDEN inside <textarea>, <option>, <select>, <table>/<tbody>, <svg>!
      check(ssrHtml.includes("Title: <!---->&lt;script&gt;"), "Adjacent text nodes in flow/heading container should emit <!---->");
      const taChunk = ssrHtml.slice(ssrHtml.indexOf("<textarea"), ssrHtml.indexOf("</textarea>") + 11);
      check(!taChunk.includes("<!--"), `Comments FORBIDDEN inside <textarea>: ${taChunk}`);
      const selChunk = ssrHtml.slice(ssrHtml.indexOf("<select"), ssrHtml.indexOf("</select>") + 9);
      check(!selChunk.includes("<!--"), `Comments FORBIDDEN inside <select>/<option>: ${selChunk}`);
      const tblChunk = ssrHtml.slice(ssrHtml.indexOf("<table"), ssrHtml.indexOf("</table>") + 8);
      check(!tblChunk.includes("<!--"), `Comments FORBIDDEN inside <table>/<tbody>: ${tblChunk}`);
      const svgChunk = ssrHtml.slice(ssrHtml.indexOf("<svg"), ssrHtml.indexOf("</svg>") + 6);
      check(!svgChunk.includes("<!--"), `Comments FORBIDDEN inside <svg>: ${svgChunk}`);

      // Hostile CSS injection in style_vars is stripped fail-closed!
      const cssInjectState = { ...xssState, accent: `10px; background: url(javascript:alert(1))` };
      const cssHtml: string = fullMod.full_pageSsr(cssInjectState);
      check(!cssHtml.includes("background:") && cssHtml.includes('style="--gap:8px"'), `Hostile CSS injection in style_vars must be rejected: ${cssHtml}`);

      // Hostile javascript: URL in dynamic href MUST trap UnsafeUrl!
      let jsUrlTrapped = false;
      try {
        fullMod.full_pageSsr({ ...xssState, link_href: "javascript:alert(1)" });
      } catch (e: any) {
        jsUrlTrapped = e?.tag === "UnsafeUrl" || String(e?.message).includes("UnsafeUrl");
      }
      check(jsUrlTrapped, "Dynamic javascript: URL in SSR must trap UnsafeUrl");

      // Second branch state (locked=true, Preview mode)
      const lockedState = { ...xssState, locked: true, open_dlg: false, mode: fullInt.mk_preview() };
      const ssrLocked = fullMod.full_pageSsr(lockedState);
      const oracleLocked = renderVNodeOracleHtml(fullInt._view$FullSsr$full_page(lockedState));
      check(
        stripComments(ssrLocked).replace(' type="text" inputmode="decimal"', "") === oracleLocked,
        `Locked/Preview branch parity mismatch:\n  SSR:    ${stripComments(ssrLocked)}\n  Oracle: ${oracleLocked}`,
      );
      check(ssrLocked.includes(" readonly") && ssrLocked.includes(" disabled") && ssrLocked.includes(" hidden"), "Boolean attrs missing when locked=true");
      check(!ssrLocked.includes('<dialog id="info-dlg" open'), "open boolean attr must be omitted when open_dlg=false");
    }

    // =========================================================================
    // §3. Orthogonal Region Classification (`static` / `resumable` / `eager`),
    //     Fail-Closed `publicCacheable`, & `tautc query --cost --json`!
    // =========================================================================
    {
      const { dir, outDir } = buildJsProject(bin, {
        "src/RegionsApp.tt": `module RegionsApp
level L1
realm client

import Core.Int

pub struct State {
  count: Int,
  label: Text,
  unused_flag: Bool,
}

pub type UiMsg =
  | Inc
  | Stroke(Int)
  | PickColor(Text)

pub foreign element "color-picker" as ColorPicker {
  attr value: Text,
  event "change": Text,
}

pub foreign surface PaintCanvas {
  snapshot: Int,
  msg: UiMsg,
}

pub fn init() -> (State, Array(Never)) = (State { count: 0, label: "hi", unused_flag: false }, [])

pub fn on_ui(s: State, m: UiMsg) -> (State, Array(Never)) = match m {
  Inc => (State { ..s, count: s.count + 1 }, []),
  Stroke(n) => (State { ..s, count: s.count + n }, []),
  PickColor(c) => (State { ..s, label: c }, []),
}

pub view static_banner() -> View(Never) content { Flow, Sectioning, Heading, Phrasing } = {
  header() {
    h1() { "Zero-JS Static Shell" }
  }
}

pub view interactive_counter(s: State) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  div() {
    span() { text(Int.to_text(s.count)) }
    button(kind: Button, on_click: UiMsg.Inc) { "+1" }
  }
}

pub view canvas_island(s: State) -> View(UiMsg) content { Flow, Embedded } = {
  div() {
    PaintCanvas(snapshot: s.count, width: 300, height: 150)
  }
}

pub view transitive_canvas_parent(s: State) -> View(UiMsg) content { Flow, Sectioning, Embedded } = {
  section() {
    canvas_island(s: s)
  }
}

pub view picker_island(s: State) -> View(UiMsg) content { Flow } = {
  div() {
    ColorPicker(value: s.label, on_change: UiMsg.PickColor)
  }
}

pub type ServerMsg = | Failed(Text)

pub fn on_server(s: State, m: ServerMsg) -> (State, Array(Never)) = match m {
  Failed(_) => (s, []),
}

pub fn on_def(e: Text) -> ServerMsg = ServerMsg.Failed(e)

pub machine CounterMach {
  state: State,
  ui_msg: UiMsg,
  server_msg: ServerMsg,
  cmd: Never,
  init: init,
  on_ui: on_ui,
  on_server: on_server,
}

pub export app CounterApp {
  machine: CounterMach,
  view: interactive_counter,
  on_defect: on_def,
}
`,
        "src/AuthPolicy.tt": `module AuthPolicy
level L1
realm shared

pub error AuthErr = | Unauthorized
pub struct Customer { id: Text }
pub auth CustomerAuth -> Customer fails AuthErr
`,
        "src/Routes.tt": `module Routes
level L1
realm server

import AuthPolicy

pub cap PublicRead {}
pub cap OrdersDb {}

pub remote fn get_catalog() -> Int
  uses { Async, PublicRead }
  http GET "/api/catalog"
  auth public
= 10

pub remote fn get_pure_public() -> Int
  uses {}
  http GET "/api/pure"
  auth public
= 11

pub remote fn post_catalog() -> Int
  uses { Async, PublicRead }
  http POST "/api/catalog"
  auth public
= 20

pub remote fn get_account(c: AuthPolicy.Customer) -> Int
  fails { AuthPolicy.AuthErr }
  uses { Async, PublicRead }
  http GET "/api/account"
  auth AuthPolicy.CustomerAuth
  status { AuthPolicy.AuthErr: 401 }
= 30

pub remote fn post_mutating() -> Int
  uses { Async, Write }
  http POST "/api/mutate"
  auth public
= 40

pub remote fn get_db_private() -> Int
  uses { Async, OrdersDb }
  http GET "/api/orders"
  auth public
= 50
`,
      });

      const regMod = await import(pathToFileURL(join(outDir, "RegionsApp.mjs")).href);
      const rm = regMod.__tautSsrMeta;
      check(rm && rm.module === "RegionsApp", `RegionsApp __tautSsrMeta missing: ${JSON.stringify(rm)}`);

      // Static View(Never)
      check(
        rm.views.static_banner.regionKind === "static" &&
          rm.views.static_banner.eventReachable === false &&
          rm.views.static_banner.updateReachable === false &&
          rm.views.static_banner.zeroJsEligible === true,
        `static_banner meta mismatch: ${JSON.stringify(rm.views.static_banner)}`,
      );

      // Resumable pure interactive View(UiMsg) + observedFields
      check(
        rm.views.interactive_counter.regionKind === "resumable" &&
          rm.views.interactive_counter.eventReachable === true &&
          rm.views.interactive_counter.updateReachable === true &&
          rm.views.interactive_counter.zeroJsEligible === false &&
          rm.views.interactive_counter.serializableState === true &&
          rm.views.interactive_counter.observedFields.includes("count") &&
          !rm.views.interactive_counter.observedFields.includes("unused_flag"),
        `interactive_counter meta mismatch: ${JSON.stringify(rm.views.interactive_counter)}`,
      );

      // Eager foreign surface
      check(
        rm.views.canvas_island.regionKind === "eager" &&
          rm.views.canvas_island.reason === "eager: retains foreign surface PaintCanvas",
        `canvas_island meta mismatch: ${JSON.stringify(rm.views.canvas_island)}`,
      );

      // Transitive eager foreign surface through nested local view call
      check(
        rm.views.transitive_canvas_parent.regionKind === "eager" &&
          rm.views.transitive_canvas_parent.reason === "eager: retains foreign surface PaintCanvas",
        `transitive_canvas_parent meta mismatch: ${JSON.stringify(rm.views.transitive_canvas_parent)}`,
      );

      // Eager foreign element
      check(
        rm.views.picker_island.regionKind === "eager" &&
          rm.views.picker_island.reason === "eager: retains foreign element ColorPicker",
        `picker_island meta mismatch: ${JSON.stringify(rm.views.picker_island)}`,
      );

      // App metadata
      check(
        rm.apps.CounterApp &&
          rm.apps.CounterApp.regionKind === "resumable" &&
          rm.apps.CounterApp.eventReachable === true &&
          rm.apps.CounterApp.updateReachable === true &&
          rm.apps.CounterApp.view === "interactive_counter",
        `CounterApp meta mismatch: ${JSON.stringify(rm.apps.CounterApp)}`,
      );

      // Fail-closed publicCacheable routes in __tautSsrMeta
      const routesMod = await import(pathToFileURL(join(outDir, "Routes.mjs")).href);
      const rmeta = routesMod.__tautSsrMeta?.routes;
      check(rmeta?.get_catalog?.publicCacheable === true, `GET + auth public + {Async, PublicRead} must be publicCacheable=true: ${JSON.stringify(rmeta?.get_catalog)}`);
      check(rmeta?.get_pure_public?.publicCacheable === true, `GET + auth public + {} must be publicCacheable=true: ${JSON.stringify(rmeta?.get_pure_public)}`);
      check(rmeta?.post_catalog?.publicCacheable === false, `POST must be publicCacheable=false: ${JSON.stringify(rmeta?.post_catalog)}`);
      check(rmeta?.get_account?.publicCacheable === false, `auth Customer must be publicCacheable=false: ${JSON.stringify(rmeta?.get_account)}`);
      check(rmeta?.post_mutating?.publicCacheable === false, `POST + uses {Write} must be publicCacheable=false: ${JSON.stringify(rmeta?.post_mutating)}`);
      check(rmeta?.get_db_private?.publicCacheable === false, `uses {OrdersDb} must be publicCacheable=false: ${JSON.stringify(rmeta?.get_db_private)}`);

      // `tautc query RegionsApp --cost --json` & human table
      const qRegRes = runBin(bin, ["query", "RegionsApp", "--cost", "--json", dir]);
      check(qRegRes.status === 0, `query RegionsApp --cost --json failed: ${qRegRes.stderr}\n${qRegRes.stdout}`);
      const qReg = JSON.parse(qRegRes.stdout.trim());
      const regByView = new Map<string, any>(qReg.regions.map((r: any) => [r.view, r]));
      check(
        regByView.get("static_banner")?.regionKind === "static" &&
          regByView.get("static_banner")?.eventReachable === false &&
          regByView.get("static_banner")?.zeroJsEligible === true,
        `cost --json static_banner mismatch: ${JSON.stringify(regByView.get("static_banner"))}`,
      );
      check(
        regByView.get("interactive_counter")?.regionKind === "resumable" &&
          regByView.get("interactive_counter")?.classification === "direct-dom" &&
          regByView.get("interactive_counter")?.eventReachable === true,
        `cost --json interactive_counter mismatch: ${JSON.stringify(regByView.get("interactive_counter"))}`,
      );
      check(
        regByView.get("canvas_island")?.regionKind === "eager" &&
          regByView.get("canvas_island")?.ssrReason === "eager: retains foreign surface PaintCanvas",
        `cost --json canvas_island mismatch: ${JSON.stringify(regByView.get("canvas_island"))}`,
      );
      check(
        regByView.get("picker_island")?.regionKind === "eager" &&
          regByView.get("picker_island")?.ssrReason === "eager: retains foreign element ColorPicker",
        `cost --json picker_island mismatch: ${JSON.stringify(regByView.get("picker_island"))}`,
      );

      // `tautc query Routes --cost --json` + human table
      const qRoutesRes = runBin(bin, ["query", "Routes", "--cost", "--json", dir]);
      check(qRoutesRes.status === 0, `query Routes --cost --json failed: ${qRoutesRes.stderr}\n${qRoutesRes.stdout}`);
      const qRoutes = JSON.parse(qRoutesRes.stdout.trim());
      const rtByFn = new Map<string, any>((qRoutes.routes || []).map((r: any) => [r.fn, r]));
      check(rtByFn.get("get_catalog")?.publicCacheable === true, `cost --json get_catalog mismatch: ${JSON.stringify(rtByFn.get("get_catalog"))}`);
      check(rtByFn.get("get_pure_public")?.publicCacheable === true, `cost --json get_pure_public mismatch: ${JSON.stringify(rtByFn.get("get_pure_public"))}`);
      check(rtByFn.get("post_catalog")?.publicCacheable === false, `cost --json post_catalog mismatch: ${JSON.stringify(rtByFn.get("post_catalog"))}`);
      check(rtByFn.get("get_account")?.publicCacheable === false, `cost --json get_account mismatch: ${JSON.stringify(rtByFn.get("get_account"))}`);
      check(rtByFn.get("post_mutating")?.publicCacheable === false, `cost --json post_mutating mismatch: ${JSON.stringify(rtByFn.get("post_mutating"))}`);
      check(rtByFn.get("get_db_private")?.publicCacheable === false, `cost --json get_db_private mismatch: ${JSON.stringify(rtByFn.get("get_db_private"))}`);

      const qRoutesHuman = runBin(bin, ["query", "Routes", "--cost", dir]);
      check(
        qRoutesHuman.status === 0 &&
          qRoutesHuman.stdout.includes("HTTP Routes") &&
          qRoutesHuman.stdout.includes("PublicCache") &&
          qRoutesHuman.stdout.includes("Routes.get_catalog"),
        `human --cost routes table missing:\n${qRoutesHuman.stdout}`,
      );
    }

    // =========================================================================
    // §4. Zero zombie Z3 processes
    // =========================================================================
    const zombies = countZombieZ3();
    check(zombies === 0, `expected zombieZ3=0, found ${zombies}`);
  } finally {
    for (const d of temps) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }

  console.log(`[diff_gate4_ssr_compiler] ${passed} passed, ${failed} failed (zombieZ3=${countZombieZ3()})`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
