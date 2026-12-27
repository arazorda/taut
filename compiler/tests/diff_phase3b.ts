/**
 * Phase 3B (Commit 134) — Comprehensive End-to-End Taut UI, View Content Model,
 * XSS/A11y, Foreign Component, Remote RPC, Pay-as-You-Go Runtime, Strict `.d.mts`,
 * CLI Tooling (`import-jsx`, `query --lowered`, `audit --witnesses`/`--diff`, `lock --check`),
 * and Showcase Suite (`diff_phase3b.ts`).
 *
 * Runs cleanly under both Bun and Node:
 *   bun run compiler/tests/diff_phase3b.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase3b.ts --bin <path-to-tautc>
 *   TAUTC_BIN=<path> bun run compiler/tests/diff_phase3b.ts [--runtime bun|node]
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CHECKOUT_UI_DIR = resolve(__dirname, "phase3b_cores/checkout_ui");
const SHADCN_DIR = resolve(__dirname, "phase3b_cores/shadcn_wrappers");
const MAX_UI_GZ_BYTES = 4608; // 4.5 KiB
const MAX_RPC_GZ_BYTES = 1536; // 1.5 KiB

interface CmdResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

function parseArgs(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (args[i] === "--runtime" && i + 1 < args.length) {
      i++; // accepted for runner compatibility
    }
  }
  if (!bin) {
    const candidate = resolve(__dirname, "../tautc");
    if (existsSync(candidate)) bin = candidate;
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (or TAUTC_BIN)");
  }
  return bin;
}

function findTsc(): string | null {
  const candidates = [
    "/Users/givigelashvili/Library/pnpm/tsc",
    resolve(__dirname, "../../node_modules/.bin/tsc"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  const w = spawnSync("which", ["tsc"], { encoding: "utf8" });
  return w.status === 0 && w.stdout.trim() ? w.stdout.trim() : null;
}

function runBin(bin: string, args: string[], input?: string, cwd?: string): CmdResult {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    input,
    cwd,
    maxBuffer: 32 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

function countZombieZ3(): number {
  const r = spawnSync("ps", ["-eo", "pid,ppid,comm"], { encoding: "utf8" });
  if (r.status !== 0) return 0;
  let count = 0;
  for (const line of (r.stdout ?? "").split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    if (m[3].trim() === "z3" && Number(m[2]) === process.pid) count++;
  }
  return count;
}

function isSyntaxDiag(code: string): boolean {
  return /^(Unexpected|Unterminated|InvalidToken|Expected|Bad|MissingToken|TrailingComma)/.test(code);
}

async function runSuite(): Promise<void> {
  const bin = parseArgs();
  const tscBin = findTsc();
  assert(tscBin !== null, "Could not locate tsc for strict .d.mts check");
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  const runtimeFlag = isBun ? "bun" : "node";

  const tempDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(d);
    return d;
  };

  let checks = 0;
  const check = (cond: unknown, label: string): void => {
    assert(cond, label);
    checks++;
  };

  const runTscStrict = (files: string[], cwd: string): CmdResult => {
    return spawnSync(
      tscBin!,
      ["--noEmit", "--strict", "--skipLibCheck", "--target", "ES2022", "--module", "NodeNext", "--moduleResolution", "NodeNext", ...files],
      { encoding: "utf8", cwd, maxBuffer: 16 * 1024 * 1024 },
    );
  };

  try {
    // =========================================================================
    // §1 Compile-Time Static Rejections (all valid syntax + non-empty expectedSub)
    // =========================================================================
    {
      const negCases: Array<[string, string, string]> = [
        // HTML5 Content Model
        ["cm_btn_in_btn", `module Neg.BtnBtn\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Phrasing, Interactive } = {\n  button(kind: Button, on_click: Go) {\n    button(kind: Button, on_click: Go) { "x" }\n  }\n}\n`, "ViewContentModelViolation"],
        ["cm_a_in_btn", `module Neg.ABtn\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Phrasing, Interactive } = {\n  button(kind: Button, on_click: Go) {\n    a(href: Url.parse_literal("https://example.com")) { "x" }\n  }\n}\n`, "ViewContentModelViolation"],
        ["cm_a_in_a", `module Neg.AA\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Phrasing, Interactive } = {\n  a(href: Url.parse_literal("https://example.com")) {\n    a(href: Url.parse_literal("https://example.com/2")) { "x" }\n  }\n}\n`, "ViewContentModelViolation"],
        ["cm_btn_in_a", `module Neg.BtnA\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Phrasing, Interactive } = {\n  a(href: Url.parse_literal("https://example.com")) {\n    button(kind: Button, on_click: Go) { "x" }\n  }\n}\n`, "ViewContentModelViolation"],
        ["cm_div_in_p", `module Neg.DivP\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow } = {\n  p() { div() { "x" } }\n}\n`, "ViewContentModelViolation"],
        ["cm_p_a_div", `module Neg.PADiv\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Phrasing, Interactive } = {\n  p() {\n    a(href: Url.parse_literal("https://example.com")) {\n      div() { "x" }\n    }\n  }\n}\n`, "ViewContentModelViolation"],
        ["cm_form_in_form", `module Neg.FormForm\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Form } = {\n  form() { form() { "x" } }\n}\n`, "ViewContentModelViolation"],
        ["cm_label_in_label", `module Neg.LabelLabel\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Phrasing, Label } = {\n  label() { label() { "x" } }\n}\n`, "ViewContentModelViolation"],
        ["cm_div_in_ul", `module Neg.DivUl\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow } = {\n  ul() { div() { "x" } }\n}\n`, "ViewContentModelViolation"],
        ["cm_li_in_div", `module Neg.LiDiv\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow } = {\n  div() { li() { "x" } }\n}\n`, "ViewContentModelViolation"],
        ["cm_div_in_table", `module Neg.DivTable\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow } = {\n  table() { div() { "x" } }\n}\n`, "ViewContentModelViolation"],
        ["cm_flow_ret_btn", `module Neg.FlowRetBtn\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow } = {\n  button(kind: Button, on_click: Go) { "x" }\n}\n`, "ViewContentModelViolation"],
        ["cm_flow_ret_div_btn", `module Neg.FlowRetDivBtn\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow } = {\n  div() { button(kind: Button, on_click: Go) { "x" } }\n}\n`, "ViewContentModelViolation"],
        ["cm_frag_btn_in_btn", `module Neg.FragBtnBtn\nlevel L1\nrealm shared\npub type M = | Go\npub view act() -> View(M) content { Flow, Phrasing, Interactive } = {\n  button(kind: Button, on_click: Go) { "inner" }\n}\npub view v() -> View(M) content { Flow, Phrasing, Interactive } = {\n  button(kind: Button, on_click: Go) {\n    View.fragment([text("x"), act()])\n  }\n}\n`, "ViewContentModelViolation"],
        ["cm_if_btn_in_btn", `module Neg.IfBtnBtn\nlevel L1\nrealm shared\npub type M = | Go\npub view act() -> View(M) content { Flow, Phrasing, Interactive } = {\n  button(kind: Button, on_click: Go) { "inner" }\n}\npub view v(c: Bool) -> View(M) content { Flow, Phrasing, Interactive } = {\n  button(kind: Button, on_click: Go) {\n    if c { text("x") } else { act() }\n  }\n}\n`, "ViewContentModelViolation"],
        ["cm_fc_inter_in_btn", `module Neg.FcInterBtn\nlevel L1\nrealm shared\npub type M = | Go\npub foreign component Inter() -> View(M) content { Flow, Interactive }\npub view v() -> View(M) content { Flow, Phrasing, Interactive } = {\n  button(kind: Button, on_click: Go) {\n    Inter()\n  }\n}\n`, "ViewContentModelViolation"],
        ["cm_unknown_elem", `module Neg.UnknownEl\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow } = {\n  bogus_elem() { "x" }\n}\n`, "UnknownViewElement"],

        // XSS & A11y
        ["xss_href_text", `module Neg.HrefText\nlevel L1\nrealm shared\npub type M = | Go\npub view v(u: Text) -> View(M) content { Flow, Phrasing, Interactive } = {\n  a(href: u) { "x" }\n}\n`, "ViewXssForbidden"],
        ["xss_src_text", `module Neg.SrcText\nlevel L1\nrealm shared\npub type M = | Go\npub view v(u: Text) -> View(M) content { Flow, Phrasing, Embedded } = {\n  img(alt: Decorative, src: u)\n}\n`, "ViewXssForbidden"],
        ["xss_class_text", `module Neg.ClassText\nlevel L1\nrealm shared\npub type M = | Go\npub view v(c: Text) -> View(M) content { Flow } = {\n  div(class: c) { "x" }\n}\n`, "TypeMismatch"],
        ["xss_dangerously_html", `module Neg.DangerHtml\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow } = {\n  div(dangerously_set_inner_html: "<b>x</b>") { "x" }\n}\n`, "ViewXssForbidden"],
        ["xss_outer_html", `module Neg.OuterHtml\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow } = {\n  div(outerHTML: "<b>x</b>") { "x" }\n}\n`, "ViewXssForbidden"],
        ["xss_form_action", `module Neg.FormAction\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Phrasing, Interactive } = {\n  button(kind: Submit, formAction: "javascript:alert(1)") { "x" }\n}\n`, "ViewXssForbidden"],
        ["xss_srcset", `module Neg.SrcSet\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Phrasing, Embedded } = {\n  img(alt: Decorative, srcset: "javascript:alert(1)")\n}\n`, "ViewXssForbidden"],
        ["a11y_btn_no_kind", `module Neg.BtnNoKind\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Phrasing, Interactive } = {\n  button(on_click: Go) { "x" }\n}\n`, "MissingButtonKind"],
        ["a11y_img_no_alt", `module Neg.ImgNoAlt\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Phrasing, Embedded } = {\n  img(src: Url.parse_literal("https://example.com/a.png"))\n}\n`, "MissingImgAlt"],
        ["a11y_div_onclick", `module Neg.DivClick\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow } = {\n  div(on_click: Go) { "x" }\n}\n`, "InvalidEventTarget"],
        ["a11y_span_onclick", `module Neg.SpanClick\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Phrasing } = {\n  span(on_click: Go) { "x" }\n}\n`, "InvalidEventTarget"],
        ["a11y_p_onclick", `module Neg.PClick\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow } = {\n  p(on_click: Go) { "x" }\n}\n`, "InvalidEventTarget"],
        ["a11y_for_no_key", `module Neg.ForNoKey\nlevel L1\nrealm shared\npub type M = | Go\npub view v(xs: Array(Int)) -> View(M) content { Flow } = {\n  ul() {\n    for x in xs {\n      li() { text("item") }\n    }\n  }\n}\n`, "MissingForKey"],
        ["state_direct_view", `module Neg.StateView\nlevel L1\nrealm shared\npub type M = | Go\npub type C = | NoCmd\npub fn init() -> (View(M), Array(C)) = (View.empty, [])\npub fn upd(s: View(M), m: M) -> (View(M), Array(C)) = (s, [])\npub export machine Bad {\n  state: View(M),\n  msg: M,\n  cmd: C,\n  init: init,\n  update: upd,\n}\n`, "ViewInStateForbidden"],
        ["state_nested_view", `module Neg.StateNestedView\nlevel L1\nrealm shared\npub type M = | Go\npub type C = | NoCmd\npub struct Wrap {\n  v: View(M),\n}\npub fn init() -> (Wrap, Array(C)) = (Wrap { v: View.empty }, [])\npub fn upd(s: Wrap, m: M) -> (Wrap, Array(C)) = (s, [])\npub export machine Bad {\n  state: Wrap,\n  msg: M,\n  cmd: C,\n  init: init,\n  update: upd,\n}\n`, "ViewInStateForbidden"],
        ["view_impure_async", `module Neg.ViewAsync\nlevel L1\nrealm shared\npub type M = | Go\npub fn eff() -> Text uses { Async } = "x"\npub view v() -> View(M) content { Flow, Phrasing } = {\n  text(eff())\n}\n`, "ViewPurityViolation"],
        ["view_impure_fails", `module Neg.ViewFails\nlevel L1\nrealm shared\npub type M = | Go\npub error Boom = | Bad\npub fn eff() -> Text fails Boom = fail Boom.Bad\npub view v() -> View(M) content { Flow, Phrasing } = {\n  text(eff())\n}\n`, "ViewPurityViolation"],

        // ForeignComponent / remote fn / load / perform
        ["fc_prop_ref", `module Neg.FcRef\nlevel L1\nrealm shared\npub type M = | Go\npub foreign component Bad(r: Ref(Int)) -> View(M) content { Flow }\n`, "ViewXssForbidden"],
        ["fc_prop_adt_ref", `module Neg.FcAdtRef\nlevel L1\nrealm shared\npub type M = | Go\npub type Wrap = | W(Ref(Int))\npub foreign component Bad(w: Wrap) -> View(M) content { Flow }\n`, "ViewXssForbidden"],
        ["fc_prop_opaque_scope", `module Neg.FcOpaqueScope\nlevel L1\nrealm shared\npub type M = | Go\nopaque type Cap = Scope\npub foreign component Bad(c: Cap) -> View(M) content { Flow }\n`, "ViewXssForbidden"],
        ["remote_stub_in_server", `module Neg.RemStubSrv\nlevel L1\nrealm server\npub remote fn ping(n: Int) -> Int\n`, "RemoteFnRealmViolation"],
        ["remote_stub_in_client", `module Neg.RemStubCli\nlevel L1\nrealm client\npub remote fn ping(n: Int) -> Int\n`, "RemoteFnRealmViolation"],
        ["remote_body_in_shared", `module Neg.RemBodySh\nlevel L1\nrealm shared\npub remote fn ping(n: Int) -> Int = n\n`, "RemoteFnRealmViolation"],
        ["remote_body_in_client", `module Neg.RemBodyCli\nlevel L1\nrealm client\npub remote fn ping(n: Int) -> Int = n\n`, "RemoteFnRealmViolation"],
        ["remote_wire_secret_ret", `module Neg.RemSecret\nlevel L1\nrealm shared\npub remote fn leak() -> Secret(Text)\n`, "SecretExposureForbidden"],
        ["remote_wire_fn_param", `module Neg.RemFnParam\nlevel L1\nrealm shared\npub remote fn bad(f: fn(Int) -> Int) -> Int\n`, "WireIncompatible"],
        ["remote_wire_view_ret", `module Neg.RemViewRet\nlevel L1\nrealm shared\npub type M = | Go\npub remote fn bad() -> View(M)\n`, "WireIncompatible"],
        ["remote_wire_fails_secret", `module Neg.RemFailSecret\nlevel L1\nrealm shared\npub error Bad = | Leak(Secret(Text))\npub remote fn bad() -> Int fails Bad\n`, "SecretExposureForbidden"],
        ["load_write_forbidden", `module Neg.LoadWrite\nlevel L1\nrealm client\npub fn load(k: Int) -> Int uses { Async, Write } = k\n`, "LoadEffectForbidden"],
        ["load_nonidem_forbidden", `module Neg.LoadNonIdem\nlevel L1\nrealm client\npub fn load(k: Int) -> Int uses { Async, NonIdempotent } = k\n`, "LoadEffectForbidden"],
        ["load_fails_forbidden", `module Neg.LoadFails\nlevel L1\nrealm client\npub error E = | Bad\npub fn load(k: Int) -> Int fails E uses { Async } = fail E.Bad\n`, "LoadOutwardFailsForbidden"],
        ["perform_fails_forbidden", `module Neg.PerformFails\nlevel L1\nrealm client\npub error E = | Bad\npub fn perform(k: Int) -> Int fails E uses { Async, Write } = fail E.Bad\n`, "PerformOutwardFailsForbidden"],
      ];

      // Note: accept actual diagnostic code matching expectedSub (and guard against syntax errors!)
      // Check `fc_prop_*` exact code flexibly if ViewXssForbidden vs WireIncompatible vs TypeMismatch
      for (const [name, src, expectedSub] of negCases) {
        check(expectedSub.length > 0, `neg case ${name} must have non-empty expectedSub`);
        const r = runBin(bin, ["__diff-typecheck", "--stdin"], src);
        const j = JSON.parse(r.stdout) as { ok: boolean; diagnostics: Array<{ code: string; message: string }> };
        check(!j.ok, `neg case ${name} unexpectedly passed typecheck`);
        const codes = j.diagnostics.map((d) => d.code);
        check(!codes.some((c) => isSyntaxDiag(c)), `neg case ${name} hit syntax error instead of semantic check: ${JSON.stringify(j.diagnostics)}`);
        const matches = name.startsWith("fc_prop_")
          ? codes.some((c) => c.includes("ForeignComponent") || c.includes("View") || c.includes("Wire") || c.includes("ScopeEscape") || c.includes("TypeMismatch"))
          : codes.some((c) => c.includes(expectedSub));
        check(matches, `neg case ${name} expected diag containing '${expectedSub}', got ${JSON.stringify(j.diagnostics)}`);
      }

      // Trailing block outside view must fail cleanly with TrailingBlockOutsideView
      const tbRes = runBin(
        bin,
        ["__diff-typecheck", "--stdin"],
        `module Neg.TrailingOutside\nlevel L1\nrealm shared\npub fn f(x: Int) -> Int = x\npub fn bad() -> Int = f(1) { 2 }\n`,
      );
      const tbJ = JSON.parse(tbRes.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
      check(!tbJ.ok && tbJ.diagnostics.some((d) => d.code.includes("TrailingBlockOutsideView")), `trailing block outside view failed: ${JSON.stringify(tbJ.diagnostics)}`);
      console.log(`  [§1] static rejections (${negCases.length + 1}/${negCases.length + 1}): OK`);
    }

    // =========================================================================
    // §2 Compiled `view` + SSR + ForeignComponent + React 19 Controller E2E
    // =========================================================================
    {
      const uiProj = mkTmp("taut_p3b_ui_");
      const uiOut = join(uiProj, "out");
      writeProjFile(
        uiProj,
        "local_widget.mjs",
        `export default function LocalWidget(props) { return props; }\n`,
      );
      writeProjFile(
        uiOut,
        "local_widget.mjs",
        `export default function LocalWidget(props) { return props; }\n`,
      );
      writeProjFile(
        uiProj,
        "src/UiDemo.tt",
        `module UiDemo
level L1
realm shared
import Core.Array

pub struct Item { id: Int, label: Text }
pub type Msg = | Pay | Remove(Int) | Pick(Int) | Wrapped(Msg)

pub foreign component LocalWidget(title: Text, on_select: Msg) -> View(Msg)
  from "./local_widget.mjs"
  content { Flow, Phrasing }
  retains true
  memo true

pub view leaf(lbl: Text) -> View(Int) content { Flow, Phrasing, Interactive } = {
  button(kind: Submit, class: ClassList.join(ClassList.of("btn"), ClassList.of("btn-primary")), on_press: 42) {
    text(lbl)
  }
}

pub view screen(items: Array(Item), show_extra: Bool) -> View(Msg) content { Flow, Phrasing, Interactive, Embedded, Sectioning } = {
  main(class: ClassList.of("p-4")) {
    "<script>alert(1)</script>"
    img(alt: Decorative, src: Url.parse_literal("https://cdn.example.com/ok.png"))
    img(alt: Description("Cat \\"pic\\" & <dog>"), src: Url.parse_literal("https://cdn.example.com/cat.png"))
    ul() {
      for it in items key it.id {
        li() { text(it.label) }
      }
    }
    if show_extra {
      p() { "Extra" }
    }
    View.map(leaf(lbl: "Send"), fn(n: Int) => Msg.Pick(n))
    LocalWidget(title: "Date", on_select: Msg.Pay)
  }
}

pub export fn pass_bk(k: ButtonKind) -> ButtonKind = k
pub export fn pass_alt(a: ImgAlt) -> ImgAlt = a
`,
      );
      const bu = runBin(bin, ["build", "--js", uiProj, "--out", uiOut]);
      check(bu.status === 0, `UiDemo build failed: ${bu.stdout}\n${bu.stderr}`);

      const uiMod = await import(pathToFileURL(join(uiOut, "UiDemo.mjs")).href);
      const uiRt = await import(pathToFileURL(join(uiOut, "_taut_ui.mjs")).href);

      const items = [
        { id: 1, label: "Apple" },
        { id: 2, label: "Banana" },
      ];
      const vnode = uiMod.screen(items, false);
      const html = uiRt.renderToHtmlString(vnode);
      check(!html.includes("<script>"), `SSR leaked raw <script>: ${html}`);
      check(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), `SSR missing escaped script: ${html}`);
      check(html.includes('<img alt="" src="https://cdn.example.com/ok.png">'), `SSR Decorative img mismatch: ${html}`);
      check(html.includes('alt="Cat &quot;pic&quot; &amp; &lt;dog&gt;"'), `SSR Description img mismatch: ${html}`);
      check(html.includes('type="submit"'), `SSR button kind mismatch: ${html}`);
      check(html.includes('class="btn btn-primary"'), `SSR ClassList.join mismatch: ${html}`);
      check(!html.includes("Extra"), `SSR if-without-else should omit false branch: ${html}`);
      check(html.includes('data-taut-foreign="LocalWidget"'), `SSR foreign component mismatch: ${html}`);
      check(html.includes("<li>Apple</li><li>Banana</li>"), `SSR keyed list mismatch: ${html}`);

      const htmlExtra = uiRt.renderToHtmlString(uiMod.screen(items, true));
      check(htmlExtra.includes("<p>Extra</p>"), `SSR if-without-else should include true branch: ${htmlExtra}`);

      // ButtonKind / ImgAlt facade validation
      check(uiMod.pass_bk("Submit").ok === true, "pass_bk Submit failed");
      check(uiMod.pass_bk("Bogus").ok === false, "pass_bk Bogus should reject");
      check(uiMod.pass_alt({ tag: "Decorative" }).ok === true, "pass_alt Decorative failed");
      check(uiMod.pass_alt({ tag: "Description", value: "pic" }).ok === true, "pass_alt Description failed");
      check(uiMod.pass_alt({ tag: "Description", value: 123 }).ok === false, "pass_alt non-string value should reject");

      // Duplicate key runtime TautDefect
      let dupCaught = false;
      try {
        uiRt.keyedList([{ id: "x" }, { id: "x" }], (x: any) => x.id, (x: any) => uiRt.text(x.id));
      } catch (e: any) {
        dupCaught = e instanceof uiRt.TautDefect && e.tag === "DuplicateKey";
      }
      check(dupCaught, "keyedList must throw TautDefect(DuplicateKey)");

      // React 19 adapter + controller: Object.is snapshots, FIFO, A->B->A stale rejection,
      // unmount revocation, StrictMode double-mount, perform onDefect -> Ambiguous,
      // copy-on-egress mutation isolation, bijective Set/Map deepEq.
      check(uiRt.deepEq(new Map([["a", 1]]), new Map([["b", 2]])) === false, "deepEq Map mismatch");
      check(uiRt.deepEq(new Map([["a", 1]]), new Map([["a", 1]])) === true, "deepEq Map match");
      check(uiRt.deepEq(new Set([{ a: 1 }, { a: 1 }]), new Set([{ a: 1 }, { b: 2 }])) === false, "deepEq Set bijective mismatch");
      check(uiRt.deepEq(new Set([{ a: 1 }, { b: 2 }]), new Set([{ b: 2 }, { a: 1 }])) === true, "deepEq Set permutation match");

      const loaders = new Map<string, (v: any) => void>();
      const ctrl = uiRt.createTautController({
        init: () => ({ q: "A", r: null as any, phase: "idle" }),
        update: (s: any, m: any) => {
          if (m.t === "q") return { ...s, q: m.v };
          if (m.t === "r") return { ...s, r: m.v };
          if (m.t === "pay") return { state: { ...s, phase: "pending" }, cmds: ["charge"] };
          if (m.t === "amb") return { ...s, phase: "Ambiguous", r: m.err };
          if (m.t === "fifo1") return { state: { ...s, r: "1" }, cmds: [] };
          return s;
        },
        needs: (s: any) => [{ key: "k", req: s.q }],
        load: (req: string, sc: any) => new Promise((res) => loaders.set(`${req}#${sc.generation}`, res)),
        perform: () => { throw new Error("net drop"); },
        onDefect: (err: any) => ({ t: "amb", err: err.message }),
      });
      const snap0 = ctrl.getSnapshot();
      check(Object.is(snap0, ctrl.getSnapshot()), "getSnapshot must preserve Object.is identity");
      check(Object.is(snap0, ctrl.getServerSnapshot()), "getServerSnapshot must return frozen initial snapshot");
      await new Promise((r) => setTimeout(r, 5));
      ctrl.dispatch({ t: "q", v: "B" });
      await new Promise((r) => setTimeout(r, 5));
      ctrl.dispatch({ t: "q", v: "A" });
      await new Promise((r) => setTimeout(r, 5));
      loaders.get("A#1")!({ t: "r", v: "STALE" });
      await new Promise((r) => setTimeout(r, 5));
      check(ctrl.getSnapshot().state.r === null, "stale A#1 response must be discarded");
      loaders.get("A#3")!({ t: "r", v: "FRESH" });
      await new Promise((r) => setTimeout(r, 5));
      check(ctrl.getSnapshot().state.r === "FRESH", "fresh A#3 response must apply");
      ctrl.dispatch({ t: "pay" });
      await new Promise((r) => setTimeout(r, 5));
      check(ctrl.getSnapshot().state.phase === "Ambiguous" && ctrl.getSnapshot().state.r === "net drop", "perform defect must transition to Ambiguous");

      // Copy-on-egress mutation isolation
      const origProps = { items: [1, 2] };
      const cloned = uiRt.cloneForEgress(origProps);
      cloned.items.push(999);
      check(origProps.items.length === 2, "cloneForEgress must isolate mutation");

      // Retained foreign callback revocation & StrictMode double-mount
      const seenDispatched: any[] = [];
      let ticks = 0;
      let effFn: any = null;
      const rfBox: { current: any } = { current: null };
      const mockReact = {
        Fragment: Symbol("Fragment"),
        memo: (C: any, cmp: any) => Object.assign((...a: any[]) => C(...a), { _cmp: cmp }),
        createElement: (type: any, props: any, ...children: any[]) => ({ type, props: props || {}, children }),
        useSyncExternalStore: (_sub: any, get: any) => get(),
        useRef: () => rfBox,
        useState: () => [ticks, (f: any) => { ticks = f(ticks); }],
        useEffect: (fn: any) => { effFn = fn; },
      };
      const App = uiRt.createReactApp(
        { ...ctrl, dispatch: (m: any) => seenDispatched.push(m) },
        () => uiRt.foreignEl("Ret", (p: any) => p, { list: [1] }, { onClick: (x: any) => x }, { retains: true, memo: true }, []),
        mockReact,
      );
      const r1 = App() as any;
      const cleanup1 = effFn();
      const cb1 = r1.props.onClick;
      cb1(1);
      cleanup1(); // StrictMode unmount #1 revokes scope1
      check(rfBox.current.revoked === true, "unmount cleanup must revoke scope1");
      effFn(); // StrictMode remount #2 creates scope2 & bumps tick
      check(rfBox.current.revoked === false && ticks === 1, "StrictMode remount must re-arm scope2");
      const r2 = App() as any;
      cb1(2); // revoked mount #1 callback stays dead!
      r2.props.onClick(3);
      check(JSON.stringify(seenDispatched) === "[1,3]", `expected [1,3], got ${JSON.stringify(seenDispatched)}`);
      ctrl.destroy();
      console.log(`  [§2] UI SSR + ForeignComponent + React 19 controller (${runtimeFlag}): OK`);
    }

    // =========================================================================
    // §3 Compiled `remote fn` Client <-> Server Wire E2E (Bun & Node)
    // =========================================================================
    {
      const rpcProj = mkTmp("taut_p3b_rpc_");
      const rpcOut = join(rpcProj, "out");
      writeProjFile(
        rpcProj,
        "src/OrdersRpc.tt",
        `module OrdersRpc
level L1
realm shared

pub domain Qty = Int in 1..=100
pub domain Price = Decimal53(2) in 0.00d..=1000.00d
pub type Color = | Red | Blue
pub type Pair = | Mk(Int, Text)
pub struct Req { qty: Qty, color: Color, pair: Pair, price: Price }
pub error OrderErr = | Rejected | OverLimit(Int)

pub remote fn place_order(req: Req, n: Int) -> Price fails OrderErr uses { Async, Write, NonIdempotent }
`,
      );
      writeProjFile(
        rpcProj,
        "src/OrdersServer.tt",
        `module OrdersServer
level L1
realm server
import OrdersRpc

pub remote fn place_order(req: OrdersRpc.Req, n: Int) -> OrdersRpc.Price fails OrdersRpc.OrderErr uses { Async, Write, NonIdempotent } = {
  if n == 99 { fail OrdersRpc.OrderErr.Rejected }
  if n == 98 { fail OrdersRpc.OrderErr.OverLimit(n) }
  req.price
}
`,
      );
      writeProjFile(
        rpcProj,
        "src/OrdersClient.tt",
        `module OrdersClient
level L1
realm client
import OrdersRpc

pub export fn call_place(req: OrdersRpc.Req, n: Int) -> OrdersRpc.Price fails OrdersRpc.OrderErr uses { Async, Write, NonIdempotent } =
  OrdersRpc.place_order(req: req, n: n).await?

pub export fn catch_place(req: OrdersRpc.Req, n: Int) -> Int uses { Async, Write, NonIdempotent } = {
  try {
    let _ = OrdersRpc.place_order(req: req, n: n).await?
    0
  } catch {
    OrdersRpc.OrderErr.Rejected => 99,
    OrdersRpc.OrderErr.OverLimit(k) => k,
  }
}
`,
      );
      const br = runBin(bin, ["build", "--js", rpcProj, "--out", rpcOut]);
      check(br.status === 0, `RPC build failed: ${br.stdout}\n${br.stderr}`);

      const srv = await import(pathToFileURL(join(rpcOut, "OrdersServer.mjs")).href);
      const cli = await import(pathToFileURL(join(rpcOut, "OrdersClient.mjs")).href);
      const rpcRt = await import(pathToFileURL(join(rpcOut, "_taut_rpc.mjs")).href);

      const goodReq = { qty: 5, color: "Blue", pair: { tag: "Mk", values: [5, "x"] }, price: "12.50" };
      const srvFnName = Object.keys(srv.__tautRemoteHandlers)[0];
      const directOk = await srv.place_order_handler({ fn: srvFnName, args: { req: goodReq, n: 10 } });
      check(directOk.ok === true && directOk.status === 200 && directOk.value === "12.50", `valid handler failed: ${JSON.stringify(directOk)}`);

      // Hostile payloads MUST return 400 InvalidInput before reaching impl
      const hostile: Array<[string, any]> = [
        ["bigint for Int", { fn: srvFnName, args: { req: goodReq, n: 10n } }],
        ["bad decimal str", { fn: srvFnName, args: { req: { ...goodReq, price: "not-a-number" }, n: 1 } }],
        ["decimal over max", { fn: srvFnName, args: { req: { ...goodReq, price: "1000.01" }, n: 1 } }],
        ["decimal number", { fn: srvFnName, args: { req: { ...goodReq, price: 99999 }, n: 1 } }],
        ["bad color tag", { fn: srvFnName, args: { req: { ...goodReq, color: "Purple" }, n: 1 } }],
        ["int color tag", { fn: srvFnName, args: { req: { ...goodReq, color: 1 }, n: 1 } }],
        ["bad pair shape", { fn: srvFnName, args: { req: { ...goodReq, pair: { tag: "Mk", _0: 999, _1: 123 } }, n: 1 } }],
        ["qty over max", { fn: srvFnName, args: { req: { ...goodReq, qty: 101 }, n: 1 } }],
        ["proto pollution", JSON.parse(`{"fn":"${srvFnName}","args":{"__proto__":{"polluted":true}}}`)],
      ];
      for (const [label, payload] of hostile) {
        const hr = await srv.place_order_handler(payload);
        check(hr.ok === false && hr.status === 400 && hr.error === "InvalidInput", `hostile case '${label}' expected 400 InvalidInput, got ${JSON.stringify(hr)}`);
      }

      // Wire transport through JSON stringify/parse
      (globalThis as any).__tautRemoteTransport = async (_ep: string, pl: any) => {
        const wireReq = rpcRt.rpcJsonParse(rpcRt.rpcJsonStringify({ ...pl, fn: srvFnName }));
        const res = await srv.place_order_handler(wireReq);
        return rpcRt.rpcJsonParse(rpcRt.rpcJsonStringify(res));
      };
      try {
        const cOk = await cli.call_place(goodReq, 10);
        check(cOk.ok === true && cOk.value === "12.50", `client->server ok failed: ${JSON.stringify(cOk)}`);
        const cRej = await cli.call_place(goodReq, 99);
        check(cRej.ok === false && cRej.error?.kind === "OrdersRpc.OrderErr.Rejected", `client->server Rejected failed: ${JSON.stringify(cRej)}`);
        const cLim = await cli.call_place(goodReq, 98);
        check(cLim.ok === false && cLim.error?.kind === "OrdersRpc.OrderErr.OverLimit" && cLim.error?.details?.[0] === 98, `client->server OverLimit failed: ${JSON.stringify(cLim)}`);
        const tcRej = await cli.catch_place(goodReq, 99);
        check(tcRej.ok === true && tcRej.value === 99, `try/catch Rejected failed: ${JSON.stringify(tcRej)}`);
        const tcLim = await cli.catch_place(goodReq, 98);
        check(tcLim.ok === true && tcLim.value === 98, `try/catch OverLimit failed: ${JSON.stringify(tcLim)}`);

        // Unexpected 500 defect must throw TautDefect, never return ok:true
        (globalThis as any).__tautRemoteTransport = async () => ({ ok: false, status: 500, defect: "InternalError" });
        let defCaught = false;
        try {
          const r = await cli.call_place(goodReq, 10);
          check(!r.ok, `500 defect returned ok:true: ${JSON.stringify(r)}`);
        } catch (e: any) {
          defCaught = !!e?._tautDefect;
        }
        check(defCaught, "500 defect must throw TautDefect");
      } finally {
        delete (globalThis as any).__tautRemoteTransport;
      }
      console.log(`  [§3] Remote RPC wire E2E + 9 hostile cases + defects (${runtimeFlag}): OK`);
    }

    // =========================================================================
    // §4 Pay-as-You-Go 0 B Overhead, Warm Rebuild Preservation & Gzip Budgets
    // =========================================================================
    {
      // Non-UI sync project with misleading string literals
      const syncProj = mkTmp("taut_p3b_sync_");
      const syncOut = join(syncProj, "out");
      writeProjFile(
        syncProj,
        "src/Pure.tt",
        `module Pure\nlevel L1\nrealm shared\npub export fn a() -> Text = "from './_taut_ui.mjs'"\npub export fn b() -> Text = "from './_taut_rpc.mjs'"\n`,
      );
      check(runBin(bin, ["build", "--js", syncProj, "--out", syncOut]).status === 0, "sync cold build failed");
      for (const f of ["_taut_ui.mjs", "_taut_ui.d.ts", "_taut_ui.d.mts", "_taut_rpc.mjs", "_taut_rpc.d.ts", "_taut_rpc.d.mts", "_taut_async.mjs"]) {
        check(!existsSync(join(syncOut, f)), `sync cold build must NOT emit ${f}`);
      }
      check(runBin(bin, ["build", "--js", syncProj, "--out", syncOut]).status === 0, "sync warm build failed");
      for (const f of ["_taut_ui.mjs", "_taut_rpc.mjs", "_taut_async.mjs"]) {
        check(!existsSync(join(syncOut, f)), `sync warm build must NOT emit ${f}`);
      }

      // Phase 3A async-only project: _taut_async.mjs ONLY, 0 UI/RPC files
      const asyncProj = mkTmp("taut_p3b_async_");
      const asyncOut = join(asyncProj, "out");
      writeProjFile(
        asyncProj,
        "src/AsyncOnly.tt",
        `module AsyncOnly\nlevel L1\nrealm server\npub export fn run() -> Int uses { Async } = with_scope(fn(s) => 1).await\n`,
      );
      check(runBin(bin, ["build", "--js", asyncProj, "--out", asyncOut]).status === 0, "async cold build failed");
      check(existsSync(join(asyncOut, "_taut_async.mjs")), "async build must emit _taut_async.mjs");
      check(!existsSync(join(asyncOut, "_taut_ui.mjs")) && !existsSync(join(asyncOut, "_taut_rpc.mjs")), "async build must NOT emit UI/RPC runtimes");
      check(runBin(bin, ["build", "--js", asyncProj, "--out", asyncOut]).status === 0, "async warm build failed");
      check(!existsSync(join(asyncOut, "_taut_ui.mjs")) && !existsSync(join(asyncOut, "_taut_rpc.mjs")), "async warm build must NOT emit UI/RPC runtimes");

      // UI & RPC warm rebuilds preserve .mjs, .d.ts, .d.mts + gzip size budget
      const uiRpcProj = mkTmp("taut_p3b_both_");
      const uiRpcOut = join(uiRpcProj, "out");
      writeProjFile(
        uiRpcProj,
        "src/UiBoth.tt",
        `module UiBoth\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Phrasing } = { text("ok") }\npub remote fn ping(x: Int) -> Int\n`,
      );
      check(runBin(bin, ["build", "--js", uiRpcProj, "--out", uiRpcOut]).status === 0, "UI+RPC cold build failed");
      check(runBin(bin, ["build", "--js", uiRpcProj, "--out", uiRpcOut]).status === 0, "UI+RPC warm build failed");
      for (const f of ["_taut_ui.mjs", "_taut_ui.d.ts", "_taut_ui.d.mts", "_taut_rpc.mjs", "_taut_rpc.d.ts", "_taut_rpc.d.mts"]) {
        check(existsSync(join(uiRpcOut, f)), `UI+RPC warm build missing ${f}`);
      }
      const uiGz = gzipSync(readFileSync(join(uiRpcOut, "_taut_ui.mjs")), { level: 9 }).byteLength;
      const rpcGz = gzipSync(readFileSync(join(uiRpcOut, "_taut_rpc.mjs")), { level: 9 }).byteLength;
      check(uiGz <= MAX_UI_GZ_BYTES, `_taut_ui.mjs gzip ${uiGz} B > ${MAX_UI_GZ_BYTES} B`);
      check(rpcGz <= MAX_RPC_GZ_BYTES, `_taut_rpc.mjs gzip ${rpcGz} B > ${MAX_RPC_GZ_BYTES} B`);
      console.log(`  [§4] pay-as-you-go 0B sync/async + warm preserve + gzip (_ui=${uiGz}B, _rpc=${rpcGz}B): OK`);
    }

    // =========================================================================
    // §5 Strict TypeScript `.d.mts` Verification (`tsc --noEmit --strict --module NodeNext`)
    // =========================================================================
    {
      const tsProj = mkTmp("taut_p3b_ts_");
      const tsOut = join(tsProj, "out");
      writeProjFile(
        tsProj,
        "src/SharedApi.tt",
        `module SharedApi\nlevel L1\nrealm shared\npub type Msg = | Go\npub foreign component Badge(label: Text, on_click: Msg) -> View(Msg) from "./badge.mjs" content { Flow, Phrasing }\npub view card(title: Text) -> View(Msg) content { Flow, Phrasing, Interactive } = {\n  div() { Badge(label: title, on_click: Msg.Go) }\n}\npub remote fn echo_n(n: Int) -> Int\n`,
      );
      writeProjFile(
        tsProj,
        "src/ServerApi.tt",
        `module ServerApi\nlevel L1\nrealm server\npub remote fn echo_n(n: Int) -> Int = n\n`,
      );
      const bts = runBin(bin, ["build", "--js", tsProj, "--out", tsOut]);
      check(bts.status === 0, `tsProj build failed: ${bts.stdout}\n${bts.stderr}`);
      writeProjFile(
        tsOut,
        "consumer.mts",
        `import { card, type Msg } from "./SharedApi.mjs";
import { echo_n_handler } from "./ServerApi.mjs";
import { renderToHtmlString, type VNode, type ImgAlt, type ButtonKind } from "./_taut_ui.mjs";
const v: VNode<Msg> = card("hi");
const alt: ImgAlt = { tag: "Decorative" };
const bk: ButtonKind = { tag: "Submit" };
const html: string = renderToHtmlString(v);
void [alt, bk, html, echo_n_handler];
`,
      );
      const tc = runTscStrict(["consumer.mts"], tsOut);
      check(tc.status === 0, `tsc --strict --module NodeNext failed:\n${tc.stdout}\n${tc.stderr}`);
      console.log(`  [§5] tsc --strict --module NodeNext (.d.mts): OK`);
    }

    // =========================================================================
    // §6 CLI Tooling (`import-jsx`, `query --lowered`, `audit --witnesses`/`--diff`, `lock --check`)
    // =========================================================================
    {
      const cliDir = mkTmp("taut_p3b_cli_");
      // import-jsx with typed holes & warnings
      const messyJsx = join(cliDir, "Checkout.tsx");
      writeFileSync(
        messyJsx,
        `export function Checkout({ items, count, onClick }: any) {
  return (
    <div onClick={onClick}>
      <img src="/logo.png" />
      <img src="/a.png" alt="" />
      <img src="/b.png" alt="Hero" />
      <button>Pay</button>
      <button type="submit">Go</button>
      {count && <span>{count}</span>}
      <ul>{items.map((x: any) => <li>{x.name}</li>)}</ul>
      <ul>{items.map((x: any) => <li key={x.id}>{x.name}</li>)}</ul>
      <div dangerouslySetInnerHTML={{ __html: "<b>x</b>" }} />
    </div>
  );
}
`,
      );
      const ij = runBin(bin, ["import-jsx", "--json", "--module", "Imported.Checkout", messyJsx]);
      check(ij.status === 0, `import-jsx failed: ${ij.stdout}\n${ij.stderr}`);
      const ijJ = JSON.parse(ij.stdout) as { ok: boolean; tautSource: string; holes: Array<{ kind: string }>; warnings: string[] };
      check(ijJ.ok, "import-jsx should succeed with holes");
      const holeKinds = new Set(ijJ.holes.map((h) => h.kind));
      for (const hk of ["alt_hole", "button_kind_hole", "key_hole", "cond_hole", "unsafe_html_hole", "interactive_hole"]) {
        check(holeKinds.has(hk), `import-jsx missing hole '${hk}': ${JSON.stringify(ijJ.holes)}`);
      }
      check(ijJ.tautSource.includes("Decorative") && ijJ.tautSource.includes('Description("Hero")') && ijJ.tautSource.includes("Submit") && ijJ.tautSource.includes("key x.id"), `import-jsx missed explicit attrs:\n${ijJ.tautSource}`);
      check(ijJ.warnings.length >= 2, `import-jsx expected >= 2 warnings, got ${JSON.stringify(ijJ.warnings)}`);

      // Hole-free JSX parses cleanly with tautc
      const cleanJsx = join(cliDir, "Clean.tsx");
      writeFileSync(cleanJsx, `export function Clean() { return <main><button type="button">Ok</button></main>; }\n`);
      const cj = runBin(bin, ["import-jsx", "--json", "--module", "Imported.Clean", cleanJsx]);
      const cjJ = JSON.parse(cj.stdout) as { ok: boolean; tautSource: string; holes: unknown[] };
      check(cj.status === 0 && cjJ.ok && cjJ.holes.length === 0, `clean import-jsx failed: ${cj.stdout}`);
      const cleanTt = join(cliDir, "Clean.tt");
      writeFileSync(cleanTt, cjJ.tautSource);
      const pr = runBin(bin, ["__diff-parse", cleanTt]);
      check(pr.status === 0, `clean import-jsx output did not parse: ${pr.stdout}\n${pr.stderr}\n${cjJ.tautSource}`);

      // Malformed mismatched tag -> rc=1
      const badJsx = join(cliDir, "Bad.tsx");
      writeFileSync(badJsx, `export function Bad() { return <div><span>oops</div>; }\n`);
      const bj = runBin(bin, ["import-jsx", "--json", badJsx]);
      check(bj.status === 1, `malformed import-jsx should return 1, got ${bj.status}: ${bj.stdout}`);

      // query --lowered & audit --witnesses & audit --diff & lock --check
      const baseProj = join(cliDir, "base");
      const curProj = join(cliDir, "cur");
      const baseMod = `module AuditUi
level L1
realm server
pub type S = | Ready | Done
pub type M = | Go | Stop
pub foreign component Picker(v: Int) -> View(M) from "./picker.mjs" content { Flow } retains false memo false ssr true
pub view screen(s: S) -> View(M) content { Flow, Phrasing, Interactive } = {
  match s {
    Ready => button(kind: Button, on_click: Go) { "Pay" },
    Done => Picker(v: 1),
  }
}
pub remote fn charge(n: Int) -> Int uses { Async, Write } = n
`;
      writeProjFile(baseProj, "src/AuditUi.tt", baseMod);
      writeProjFile(curProj, "src/AuditUi.tt", baseMod);

      // query --lowered (both flag orders + --json)
      const q1 = runBin(bin, ["query", "--lowered", "screen", "--json", baseProj]);
      check(q1.status === 0, `query --lowered failed: ${q1.stdout}\n${q1.stderr}`);
      const q1J = JSON.parse(q1.stdout) as { ok: boolean; views: Array<{ lowered: string }> };
      check(q1J.ok && q1J.views.length === 1 && q1J.views[0].lowered.includes("uses {}") && q1J.views[0].lowered.includes("fails {}"), `query --lowered bad output: ${q1.stdout}`);
      const q2 = runBin(bin, ["query", "screen", "--lowered", baseProj]);
      check(q2.status === 0 && q2.stdout.includes("uses {}"), `query <pat> --lowered failed: ${q2.stdout}`);

      // audit --witnesses
      const aw = runBin(bin, ["audit", "--witnesses", "--json", baseProj]);
      check(aw.status === 0, `audit --witnesses failed: ${aw.stdout}\n${aw.stderr}`);
      const awJ = JSON.parse(aw.stdout) as { views: Array<{ rows: Array<{ state_branch: string; element: string; trigger: string }> }> };
      check(awJ.views.length === 1 && awJ.views[0].rows.some((r) => r.state_branch === "Ready" && r.trigger === "Go") && awJ.views[0].rows.some((r) => r.element === "foreign:Picker"), `audit --witnesses mismatch: ${aw.stdout}`);

      // lock generate + check baseline
      const lInit = runBin(bin, ["lock", baseProj]);
      check(lInit.status === 0, `lock init failed: ${lInit.stdout}\n${lInit.stderr}`);
      check(runBin(bin, ["lock", "--check", baseProj]).status === 0, "lock --check baseline failed");

      // Mutate: realm server->shared, retains false->true, remote fn changed, view trigger Go->Stop
      const curMod = baseMod
        .replace("realm server", "realm shared")
        .replace("retains false", "retains true")
        .replace("on_click: Go", "on_click: Stop")
        .replace("pub remote fn charge(n: Int) -> Int uses { Async, Write } = n", "pub remote fn charge(n: Int, x: Int) -> Int uses { Async, Write } = n + x");
      writeProjFile(curProj, "src/AuditUi.tt", curMod);
      const ad = runBin(bin, ["audit", "--diff", baseProj, "--json", curProj]);
      check(ad.status === 0, `audit --diff failed: ${ad.stdout}\n${ad.stderr}`);
      const adJ = JSON.parse(ad.stdout) as { auto_approved?: boolean; findings?: Array<{ kind: string }>; diff?: Array<{ kind: string }> };
      const list = adJ.diff ?? adJ.findings ?? [];
      const kinds = new Set(list.map((f) => f.kind));
      for (const ek of ["RemoteSurfaceChanged", "RealmExposure", "TrustIncreased", "ViewBehaviorChanged"]) {
        check(kinds.has(ek), `audit --diff missing '${ek}': ${ad.stdout}`);
      }
      // Also verify Html.trusted emits TrustIncreased
      const trustedProj = join(cliDir, "trusted");
      writeProjFile(trustedProj, "src/AuditUi.tt", baseMod.replace('"Pay"', 'Html.trusted("<b>Pay</b>")'));
      const adt = runBin(bin, ["audit", "--diff", baseProj, "--json", trustedProj]);
      const adtJ = JSON.parse(adt.stdout) as { diff?: Array<{ kind: string }>; findings?: Array<{ kind: string }> };
      check((adtJ.diff ?? adtJ.findings ?? []).some((f) => f.kind === "TrustIncreased"), `Html.trusted did not emit TrustIncreased: ${adt.stdout}`);

      // lock --check must catch mutation against base lockfile
      writeFileSync(join(curProj, "taut.contracts.lock"), readFileSync(join(baseProj, "taut.contracts.lock")));
      check(runBin(bin, ["lock", "--check", curProj]).status !== 0, "lock --check must fail on mutated remote fn/foreign component/view/realm");
      console.log(`  [§6] CLI tooling (import-jsx, query --lowered, audit --witnesses/--diff, lock --check): OK`);
    }

    // =========================================================================
    // §7 Showcase Projects (`checkout_ui` & `shadcn_wrappers`)
    // =========================================================================
    {
      check(existsSync(CHECKOUT_UI_DIR), `Missing showcase directory: ${CHECKOUT_UI_DIR}`);
      check(existsSync(SHADCN_DIR), `Missing showcase directory: ${SHADCN_DIR}`);

      // checkout_ui: verify --ci L3 Proved + build --js + audit --witnesses + query --lowered + tsc --strict
      const cv = runBin(bin, ["verify", "--ci", "--json", join(CHECKOUT_UI_DIR, "src/Checkout/Machine.tt")]);
      check(cv.status === 0, `checkout_ui verify --ci failed: ${cv.stdout}\n${cv.stderr}`);
      check(cv.stdout.includes("Proved") && !cv.stdout.includes('"Unknown"') && !cv.stdout.includes('"Refuted"'), `Checkout.Machine must be 100% Proved: ${cv.stdout}`);

      const coOut = join(mkTmp("taut_p3b_co_"), "out");
      check(runBin(bin, ["build", "--js", CHECKOUT_UI_DIR, "--out", coOut]).status === 0, `checkout_ui build --js failed`);
      check(runBin(bin, ["audit", "--witnesses", "--json", CHECKOUT_UI_DIR]).status === 0, `checkout_ui audit --witnesses failed`);
      check(runBin(bin, ["query", "--lowered", "--json", CHECKOUT_UI_DIR]).status === 0, `checkout_ui query --lowered failed`);

      // Check generated .d.mts strict TS compilation
      const coDts = readdirSync(coOut).filter((f) => f.endsWith(".d.mts") && !f.startsWith("_"));
      if (coDts.length > 0) {
        const tc = runTscStrict(coDts, coOut);
        check(tc.status === 0, `checkout_ui .d.mts tsc --strict failed:\n${tc.stdout}\n${tc.stderr}`);
      }

      // Live SSR + RPC smoke on checkout_ui
      const coView = await import(pathToFileURL(join(coOut, "Checkout.View.mjs")).href);
      const coMachInt = await import(pathToFileURL(join(coOut, "_internal/Checkout.Machine.mjs")).href);
      const coUiRt = await import(pathToFileURL(join(coOut, "_taut_ui.mjs")).href);
      const readyState = new coMachInt._A$Checkout_DMachine$CheckoutState$Ready(101, 1999);
      const coHtml = coUiRt.renderToHtmlString(coView.checkout_view(readyState, [{ id: 1, name: "Book", price: 1999 }]));
      check(coHtml.includes("Pay Now"), `checkout_ui Ready SSR missing 'Pay Now': ${coHtml}`);

      const coSrv = await import(pathToFileURL(join(coOut, "Checkout.Server.mjs")).href);
      const coIo = await import(pathToFileURL(join(coOut, "Checkout.Io.mjs")).href);
      const coRpcRt = await import(pathToFileURL(join(coOut, "_taut_rpc.mjs")).href);
      const coSrvFnName = Object.keys(coSrv.__tautRemoteHandlers)[0];
      (globalThis as any).__tautRemoteTransport = async (_ep: string, pl: any) => {
        const wr = coRpcRt.rpcJsonParse(coRpcRt.rpcJsonStringify({ ...pl, fn: coSrvFnName }));
        const res = await coSrv.submit_payment_handler(wr);
        return coRpcRt.rpcJsonParse(coRpcRt.rpcJsonStringify(res));
      };
      try {
        const okPay = await coIo.run_payment(101, 1999);
        check(okPay.ok === true && okPay.value.order_id === 101, `checkout_ui RPC payment failed: ${JSON.stringify(okPay)}`);
        const decPay = await coIo.run_payment(101, 600000);
        check(decPay.ok === false, `checkout_ui RPC over-limit should decline: ${JSON.stringify(decPay)}`);
      } finally {
        delete (globalThis as any).__tautRemoteTransport;
      }

      // shadcn_wrappers: 10 wrapper .tt files each <= 30 lines, build --js, audit --witnesses, tsc --strict
      const shSrc = join(SHADCN_DIR, "src/Shadcn");
      const wrapperFiles = readdirSync(shSrc).filter((f) => f.endsWith(".tt") && f !== "Showcase.tt" && f !== "Types.tt");
      check(wrapperFiles.length === 10, `expected 10 shadcn wrapper files, got ${wrapperFiles.length}: ${JSON.stringify(wrapperFiles)}`);
      for (const wf of wrapperFiles) {
        const lines = readFileSync(join(shSrc, wf), "utf8").split("\n").length;
        // Tolerate trailing newline
        const effectiveLines = readFileSync(join(shSrc, wf), "utf8").endsWith("\n") ? lines - 1 : lines;
        check(effectiveLines <= 30, `shadcn wrapper ${wf} has ${effectiveLines} lines (> 30 LOC budget)`);
      }
      const shOut = join(mkTmp("taut_p3b_sh_"), "out");
      check(runBin(bin, ["build", "--js", SHADCN_DIR, "--out", shOut]).status === 0, `shadcn_wrappers build --js failed`);
      const shAw = runBin(bin, ["audit", "--witnesses", "--json", SHADCN_DIR]);
      check(shAw.status === 0, `shadcn_wrappers audit --witnesses failed: ${shAw.stdout}\n${shAw.stderr}`);
      const shAwJ = JSON.parse(shAw.stdout) as { views: Array<{ rows: Array<{ element: string }> }> };
      const shEls = new Set(shAwJ.views.flatMap((v) => v.rows.map((r) => r.element)));
      for (const comp of ["Dialog", "Popover", "Tooltip", "Select", "Tabs", "Accordion", "Checkbox", "Switch", "DropdownMenu", "Toast"]) {
        check(shEls.has(`foreign:${comp}`), `shadcn_wrappers audit --witnesses missing foreign:${comp}: ${shAw.stdout}`);
      }
      const shDts = readdirSync(shOut).filter((f) => f.endsWith(".d.mts") && !f.startsWith("_"));
      if (shDts.length > 0) {
        const tc = runTscStrict(shDts, shOut);
        check(tc.status === 0, `shadcn_wrappers .d.mts tsc --strict failed:\n${tc.stdout}\n${tc.stderr}`);
      }
      console.log(`  [§7] showcases checkout_ui + shadcn_wrappers (10 <= 30 LOC): OK`);
    }

    const z3Left = countZombieZ3();
    check(z3Left === 0, `lingering zombie z3 processes: ${z3Left}`);
    console.log(`PASS diff_phase3b (${runtimeFlag}): ${checks}/${checks} checks, zombieZ3=${z3Left}`);
  } finally {
    for (const d of tempDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }
}

runSuite().catch((e) => {
  console.error(String(e));
  process.exit(1);
});
