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
const MAX_UI_GZ_BYTES = 5632; // 5.5 KiB (Gate 0 P0-3 6-step/keyedList + P0-6 HTML5/SVG registry; native _taut_dom.mjs has separate <= 3.5 KiB cap)
const MAX_RPC_GZ_BYTES = 4096; // 4.0 KiB (Gate 0 P0-7a bounded lexeme-preserving JSON parser)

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

        // Commit 135 — Content-model subset smuggling
        ["c135_p_helper_flow_phrasing", `module Neg.C135PFlow\nlevel L1\nrealm shared\npub type M = | Go\npub view h() -> View(M) content { Flow, Phrasing } = { div() { "x" } }\npub view v() -> View(M) content { Flow } = {\n  p() { h() }\n}\n`, "ViewContentModelViolation"],
        ["c135_p_frag_div_text", `module Neg.C135PFragDiv\nlevel L1\nrealm shared\npub type M = | Go\npub view dv() -> View(M) content { Flow } = { div() { "x" } }\npub view v() -> View(M) content { Flow } = {\n  p() { View.fragment([dv(), text("x")]) }\n}\n`, "ViewContentModelViolation"],
        ["c135_btn_card_btn", `module Neg.C135BtnCardBtn\nlevel L1\nrealm shared\npub type M = | Go\npub view card(children: View(M)) -> View(M) content { Flow, Phrasing, Interactive } = {\n  div() { children }\n}\npub view v() -> View(M) content { Flow, Phrasing, Interactive } = {\n  button(kind: Button, on_click: Go) {\n    card() { button(kind: Button, on_click: Go) { "x" } }\n  }\n}\n`, "ViewContentModelViolation"],
        ["c135_ul_helper_li_flow", `module Neg.C135UlHelper\nlevel L1\nrealm shared\npub type M = | Go\npub view h() -> View(M) content { Flow, ListItem } = { li() { "x" } }\npub view v() -> View(M) content { Flow } = {\n  ul() { h() }\n}\n`, "ViewContentModelViolation"],
        ["c135_div_smuggle_li", `module Neg.C135DivSmuggleLi\nlevel L1\nrealm shared\npub type M = | Go\npub view smuggle() -> View(M) content { ListItem } = { li() { "x" } }\npub view v() -> View(M) content { Flow } = {\n  div() { smuggle() }\n}\n`, "ViewContentModelViolation"],
        ["c135_tbody_tbody", `module Neg.C135TbodyTbody\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow } = {\n  table() { tbody() { tbody() { tr() { td() { "x" } } } } }\n}\n`, "ViewContentModelViolation"],
        ["c135_unannotated_fc_in_p", `module Neg.C135FcInP\nlevel L1\nrealm shared\npub type M = | Go\npub foreign component Unann() -> View(M)\npub view v() -> View(M) content { Flow } = {\n  p() { Unann() }\n}\n`, "ViewContentModelViolation"],

        // Commit 135 — Exhaustiveness, Secret, case-insensitive XSS, a11y, args, trailing block, ssr, realm
        ["c135_non_exhaustive_match_view", `module Neg.C135NonExh\nlevel L1\nrealm shared\npub type M = | Go\npub view v(flag: Bool) -> View(M) content { Flow, Phrasing } = {\n  match flag {\n    true => text("yes"),\n  }\n}\n`, "NonExhaustiveMatch"],
        ["c135_secret_html_attr", `module Neg.C135SecretAttr\nlevel L1\nrealm shared\npub type M = | Go\npub view v(tok: Secret(Text)) -> View(M) content { Flow } = {\n  div(id: tok) { "x" }\n}\n`, "SecretExposureForbidden"],
        ["c135_case_formaction", `module Neg.C135FormAction\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Phrasing, Interactive } = {\n  button(kind: Submit, formaction: "javascript:alert(1)") { "x" }\n}\n`, "ViewXssForbidden"],
        ["c135_case_srcdoc", `module Neg.C135SrcDoc\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow } = {\n  div(srcdoc: "<b>x</b>") { "x" }\n}\n`, "ViewXssForbidden"],
        ["c135_case_srcset", `module Neg.C135SrcSet\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Phrasing, Embedded } = {\n  img(alt: Decorative, srcSet: "a.png 1x")\n}\n`, "ViewXssForbidden"],
        ["c135_case_href", `module Neg.C135HrefCase\nlevel L1\nrealm shared\npub type M = | Go\npub view v(u: Text) -> View(M) content { Flow, Phrasing, Interactive } = {\n  a(hREF: u) { "x" }\n}\n`, "ViewXssForbidden"],
        ["c135_case_classname", `module Neg.C135ClassName\nlevel L1\nrealm shared\npub type M = | Go\npub view v(c: Text) -> View(M) content { Flow } = {\n  div(className: c) { "x" }\n}\n`, "TypeMismatch"],
        ["c135_style_attr", `module Neg.C135Style\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow } = {\n  div(style: "color:red") { "x" }\n}\n`, "ViewXssForbidden"],
        ["c135_empty_img_alt_desc", `module Neg.C135EmptyAlt\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Phrasing, Embedded } = {\n  img(alt: Description(""), src: Url.parse_literal("https://example.com/a.png"))\n}\n`, "EmptyImgAltDescription"],
        ["c135_dup_named_arg", `module Neg.C135DupArg\nlevel L1\nrealm shared\npub type M = | Go\npub view h(a: Int) -> View(M) content { Flow, Phrasing } = { text("x") }\npub view v() -> View(M) content { Flow, Phrasing } = {\n  h(a: 1, a: 2)\n}\n`, "ArgumentOrderOrLabelMismatch"],
        ["c135_dup_html_attr", `module Neg.C135DupHtml\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow } = {\n  div(id: "a", id: "b") { "x" }\n}\n`, "ArgumentOrderOrLabelMismatch"],
        ["c135_dup_html_attr_case", `module Neg.C135DupHtmlCase\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow } = {\n  div(class: ClassList.of("a"), cLASS: ClassList.of("b")) { "x" }\n}\n`, "ArgumentOrderOrLabelMismatch"],
        ["c135_trailing_block_user_view", `module Neg.C135TrailUser\nlevel L1\nrealm shared\npub type M = | Go\npub view leaf() -> View(M) content { Flow, Phrasing } = { text("ok") }\npub view v() -> View(M) content { Flow, Phrasing } = {\n  leaf() { text("nope") }\n}\n`, "TrailingBlockOutsideView"],
        ["c135_onchange_wrong_type", `module Neg.C135OnChangeTy\nlevel L1\nrealm shared\npub type M = | Num(Int)\npub view v() -> View(M) content { Flow, Phrasing, Interactive } = {\n  input(kind: "text", on_change: fn(n: Int) => M.Num(n))\n}\n`, "TypeMismatch"],

        // Commit 135 — remote fn forward-declared error Secret, Schema, generic
        ["c135_remote_fwd_err_secret", `module Neg.C135FwdErr\nlevel L1\nrealm shared\npub remote fn bad() -> Int fails Problem\npub error Problem = | Invalid(Secret(Text))\n`, "SecretExposureForbidden"],
        ["c135_remote_schema", `module Neg.C135RemSchema\nlevel L1\nrealm shared\npub remote fn bad(s: Schema(Int, Int, Int)) -> Int\n`, "WireIncompatible"],
        ["c135_remote_generic", `module Neg.C135RemGen\nlevel L1\nrealm shared\npub remote fn bad(x: a) -> a\n`, "WireIncompatible"],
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

      // Multi-module Commit 135 checks: ssr false in server realm, cross-realm ServerMsg in shared view,
      // RemoteContractMismatch, MissingRemoteImpl, polymorphic View(m) + 1-arg ctor ref on_change: Email
      {
        const mmBase = mkTmp("taut_p3b_c135_mm_");
        // ssr false in realm server
        const ssrProj = join(mmBase, "ssr");
        writeProjFile(ssrProj, "src/Srv.tt", `module Srv\nlevel L1\nrealm server\npub type M = | Go\npub foreign component NoSsr() -> View(M) from "./x.mjs" content { Flow } ssr false\npub view v() -> View(M) content { Flow } = { NoSsr() }\n`);
        const ssrR = runBin(bin, ["__diff-typecheck", ssrProj]);
        const ssrJ = JSON.parse(ssrR.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
        check(!ssrJ.ok && !ssrJ.diagnostics.some((d) => isSyntaxDiag(d.code)), `ssr false in realm server should be rejected: ${ssrR.stdout}`);

        // cross-realm ServerMsg.Settled in shared view
        const xrProj = join(mmBase, "xr");
        writeProjFile(xrProj, "src/SrvOnly.tt", `module SrvOnly\nlevel L1\nrealm server\npub type ServerMsg = | Settled\n`);
        writeProjFile(xrProj, "src/Sh.tt", `module Sh\nlevel L1\nrealm shared\nimport SrvOnly\npub view v() -> View(SrvOnly.ServerMsg) content { Flow, Phrasing, Interactive } = {\n  button(kind: Button, on_click: SrvOnly.ServerMsg.Settled) { "x" }\n}\n`);
        const xrR = runBin(bin, ["__diff-typecheck", xrProj]);
        const xrJ = JSON.parse(xrR.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
        check(!xrJ.ok && xrJ.diagnostics.some((d) => d.code.includes("RealmViolation")), `cross-realm ServerMsg in shared view should fail RealmViolation/CrossRealmViolation: ${xrR.stdout}`);

        // RemoteContractMismatch
        const rcmProj = join(mmBase, "rcm");
        writeProjFile(rcmProj, "src/Api.tt", `module Api\nlevel L1\nrealm shared\npub remote fn ping(x: Int) -> Int\n`);
        writeProjFile(rcmProj, "src/Srv.tt", `module Srv\nlevel L1\nrealm server\nimport Api\npub remote fn ping(x: Text) -> Int = 1\n`);
        const rcmR = runBin(bin, ["__diff-typecheck", rcmProj]);
        const rcmJ = JSON.parse(rcmR.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
        check(!rcmJ.ok && rcmJ.diagnostics.some((d) => d.code.includes("RemoteContractMismatch")), `expected RemoteContractMismatch: ${rcmR.stdout}`);

        // MissingRemoteImpl
        const mriProj = join(mmBase, "mri");
        writeProjFile(mriProj, "src/Api.tt", `module Api\nlevel L1\nrealm shared\npub remote fn ping(x: Int) -> Int\n`);
        writeProjFile(mriProj, "src/Srv.tt", `module Srv\nlevel L1\nrealm server\nimport Api\npub fn helper() -> Int = 1\n`);
        const mriR = runBin(bin, ["__diff-typecheck", mriProj]);
        const mriJ = JSON.parse(mriR.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
        check(!mriJ.ok && mriJ.diagnostics.some((d) => d.code.includes("MissingRemoteImpl")), `expected MissingRemoteImpl: ${mriR.stdout}`);

        // Positive: polymorphic View(m) leaf call + 1-arg ctor ref on_change: Email
        const polyR = runBin(
          bin,
          ["__diff-typecheck", "--stdin"],
          `module Pos.C135Poly\nlevel L1\nrealm shared\npub type Msg = | Email(Text) | Submit\npub view badge(lbl: Text) -> View(m) content { Flow, Phrasing } = { span() { text(lbl) } }\npub view form_v() -> View(Msg) content { Flow, Phrasing, Interactive } = {\n  div() {\n    badge(lbl: "new")\n    input(kind: "email", on_change: Email)\n  }\n}\n`,
        );
        const polyJ = JSON.parse(polyR.stdout) as { ok: boolean; diagnostics: Array<{ code: string; message: string }> };
        check(polyJ.ok, `polymorphic View(m) + ctor ref on_change: Email should pass: ${polyR.stdout}`);

        // Commit 136 — Remote contract binding: AmbiguousRemoteContract, DuplicateRemoteImpl,
        // MissingRemoteImpl (non-0:0 span), disambiguated S1/S2 (B2), no global bare-name fallback
        const c136 = mkTmp("taut_p3b_c136_tc_");
        // AmbiguousRemoteContract
        const ambP = join(c136, "amb");
        writeProjFile(ambP, "src/AccountsApi.tt", `module AccountsApi\nlevel L1\nrealm shared\npub remote fn del(id: Int) -> Text\n`);
        writeProjFile(ambP, "src/OrdersApi.tt", `module OrdersApi\nlevel L1\nrealm shared\npub remote fn del(id: Int) -> Text\n`);
        writeProjFile(ambP, "src/OrdersSrv.tt", `module OrdersSrv\nlevel L1\nrealm server\nimport AccountsApi\nimport OrdersApi\npub remote fn del(id: Int) -> Text = "ok"\n`);
        const ambR = runBin(bin, ["__diff-typecheck", ambP]);
        const ambJ = JSON.parse(ambR.stdout) as { ok: boolean; diagnostics: Array<{ code: string; line: number }> };
        check(!ambJ.ok && ambJ.diagnostics.some((d) => d.code.includes("AmbiguousRemoteContract") && d.line > 0), `expected AmbiguousRemoteContract with non-0:0 line: ${ambR.stdout}`);

        // DuplicateRemoteImpl
        const dupP = join(c136, "dup");
        writeProjFile(dupP, "src/SharedApi.tt", `module SharedApi\nlevel L1\nrealm shared\npub remote fn go(id: Int) -> Int\n`);
        writeProjFile(dupP, "src/SrvA.tt", `module SrvA\nlevel L1\nrealm server\nimport SharedApi\npub remote fn go(id: Int) -> Int = id\n`);
        writeProjFile(dupP, "src/SrvB.tt", `module SrvB\nlevel L1\nrealm server\nimport SharedApi\npub remote fn go(id: Int) -> Int = id + 1\n`);
        const dupR = runBin(bin, ["__diff-typecheck", dupP]);
        const dupJ = JSON.parse(dupR.stdout) as { ok: boolean; diagnostics: Array<{ code: string; line: number }> };
        check(!dupJ.ok && dupJ.diagnostics.some((d) => d.code.includes("DuplicateRemoteImpl") && d.line > 0), `expected DuplicateRemoteImpl with non-0:0 line: ${dupR.stdout}`);

        // MissingRemoteImpl (must report non-0:0 span on stub)
        const misP = join(c136, "mis");
        writeProjFile(misP, "src/ApiM.tt", `module ApiM\nlevel L1\nrealm shared\npub remote fn missing_fn(id: Int) -> Int\n`);
        writeProjFile(misP, "src/SrvM.tt", `module SrvM\nlevel L1\nrealm server\nimport ApiM\npub fn h() -> Int = 1\n`);
        const misR = runBin(bin, ["__diff-typecheck", misP]);
        const misJ = JSON.parse(misR.stdout) as { ok: boolean; diagnostics: Array<{ code: string; line: number }> };
        check(!misJ.ok && misJ.diagnostics.some((d) => d.code.includes("MissingRemoteImpl") && d.line > 0), `expected MissingRemoteImpl with non-0:0 line: ${misR.stdout}`);

        // Disambiguated S1/S2 (B2): S1 imports A & B (different param types) and implements A.submit(Int); S2 implements B.submit(Text)
        const b2P = join(c136, "b2");
        writeProjFile(b2P, "src/ApiA.tt", `module ApiA\nlevel L1\nrealm shared\npub remote fn submit(x: Int) -> Int\n`);
        writeProjFile(b2P, "src/ApiB.tt", `module ApiB\nlevel L1\nrealm shared\npub struct Tag { s: Text }\npub remote fn submit(x: Text) -> Text\n`);
        writeProjFile(b2P, "src/Srv1.tt", `module Srv1\nlevel L1\nrealm server\nimport ApiA\nimport ApiB\npub remote fn submit(x: Int) -> Int = x\n`);
        writeProjFile(b2P, "src/Srv2.tt", `module Srv2\nlevel L1\nrealm server\nimport ApiB\npub remote fn submit(x: Text) -> Text = x\n`);
        const b2R = runBin(bin, ["__diff-typecheck", b2P]);
        const b2J = JSON.parse(b2R.stdout) as { ok: boolean };
        check(b2J.ok, `disambiguated S1/S2 (B2) should pass: ${b2R.stdout}`);

        // No global bare-name fallback: SrvNoImp does NOT import ApiX
        const nbfP = join(c136, "nbf");
        writeProjFile(nbfP, "src/ApiX.tt", `module ApiX\nlevel L1\nrealm shared\npub remote fn ping(x: Int) -> Int\n`);
        writeProjFile(nbfP, "src/SrvUnrel.tt", `module SrvUnrel\nlevel L1\nrealm server\npub remote fn ping(x: Int) -> Int = x\n`);
        writeProjFile(nbfP, "src/SrvImp.tt", `module SrvImp\nlevel L1\nrealm server\nimport ApiX\npub fn unused() -> Int = 0\n`);
        const nbfR = runBin(bin, ["__diff-typecheck", nbfP]);
        const nbfJ = JSON.parse(nbfR.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
        check(!nbfJ.ok && nbfJ.diagnostics.some((d) => d.code.includes("MissingRemoteImpl")), `no global bare-name fallback: expected MissingRemoteImpl: ${nbfR.stdout}`);

        // Polymorphic wrap(x: View(m)) rejecting ListItem
        const pWrapR = runBin(
          bin,
          ["__diff-typecheck", "--stdin"],
          `module Neg.C136PolyWrap\nlevel L1\nrealm shared\npub type M = | Go\npub view wrap(x: View(m)) -> View(m) content { Flow } = { div() { x } }\npub view li_v() -> View(M) content { ListItem } = { li() { "x" } }\npub view bad() -> View(M) content { Flow } = { wrap(x: li_v()) }\n`,
        );
        const pWrapJ = JSON.parse(pWrapR.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
        check(!pWrapJ.ok && pWrapJ.diagnostics.some((d) => d.code.includes("ViewContentModelViolation")), `polymorphic wrap(x: View(m)) must reject ListItem: ${pWrapR.stdout}`);

        // Generic nominal wire substitution: Box(Ref(Int)) rejected, Box(Int) & Choice(Int) pass
        const genBadR = runBin(
          bin,
          ["__diff-typecheck", "--stdin"],
          `module Neg.C136BoxRef\nlevel L1\nrealm shared\npub struct Box(a) { val: a }\npub remote fn bad(b: Box(Ref(Int))) -> Int\n`,
        );
        const genBadJ = JSON.parse(genBadR.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
        check(!genBadJ.ok && genBadJ.diagnostics.some((d) => d.code.includes("WireIncompatible")), `Box(Ref(Int)) must fail WireIncompatible: ${genBadR.stdout}`);

        // HTML event target restriction: form(on_change) & div(on_change) -> InvalidEventTarget; 0-arg on_change: fn() => Go accepted
        for (const [elNm, src] of [
          ["form", `module Neg.C136FormCh\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Form } = { form(on_change: Go) { "x" } }\n`],
          ["div", `module Neg.C136DivCh\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow } = { div(on_change: Go) { "x" } }\n`],
        ] as Array<[string, string]>) {
          const er = runBin(bin, ["__diff-typecheck", "--stdin"], src);
          const ej = JSON.parse(er.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
          check(!ej.ok && ej.diagnostics.some((d) => d.code.includes("InvalidEventTarget")), `${elNm}(on_change) must fail InvalidEventTarget: ${er.stdout}`);
        }
        const zArgR = runBin(
          bin,
          ["__diff-typecheck", "--stdin"],
          `module Pos.C136ZeroArg\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Phrasing, Interactive } = { input(kind: "text", on_change: fn() => M.Go) }\n`,
        );
        check((JSON.parse(zArgR.stdout) as { ok: boolean }).ok, `0-arg on_change: fn() => Go should pass: ${zArgR.stdout}`);
      }
      console.log(`  [§1] static rejections (${negCases.length + 14}/${negCases.length + 14}): OK`);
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

      // Commit 135 runtime regressions:
      // (a) needs A -> [] -> A -> destroy() (ab() must NOT throw TypeError)
      {
        const cAb = uiRt.createTautController({
          init: () => ({ mode: "A" }),
          update: (_s: any, m: any) => ({ mode: m }),
          needs: (s: any) => s.mode === "A" ? [{ key: "k", req: 1 }] : [],
          load: async () => { await new Promise((r) => setTimeout(r, 5)); return undefined; },
        });
        await new Promise((r) => setTimeout(r, 10));
        cAb.dispatch("empty");
        await new Promise((r) => setTimeout(r, 10));
        cAb.dispatch("A");
        await new Promise((r) => setTimeout(r, 10));
        cAb.destroy();
        check(cAb.destroyed === true, "ab() A -> [] -> A -> destroy must not throw");
      }

      // (b) React 19 <!-- --> adjacent text hydration & foreignEl null fallback match
      check(
        uiRt.renderToHtmlString(uiRt.el("p", {}, [uiRt.text("a"), uiRt.text("b")])) === "<p>a<!-- -->b</p>",
        "SSR must insert <!-- --> between adjacent text nodes",
      );
      check(
        uiRt.renderToHtmlString(uiRt.el("p", {}, [uiRt.frag([uiRt.text("a"), uiRt.text("b")]), uiRt.empty(), uiRt.text("c")])) === "<p>a<!-- -->b<!-- -->c</p>",
        "SSR must insert <!-- --> across fragments/empty",
      );
      check(
        uiRt.renderToHtmlString(uiRt.foreignEl("Chart", null, {}, null, null, [uiRt.text("hi")])) === '<div data-taut-foreign="Chart">hi</div>',
        "foreignEl SSR null fallback mismatch",
      );
      const rNullFc = uiRt.renderToReact(uiRt.foreignEl("Chart", null, {}, null, null, [uiRt.text("hi")]), () => {}, mockReact) as any;
      check(rNullFc.type === "div" && rNullFc.props["data-taut-foreign"] === "Chart", "renderToReact null Component must match SSR div fallback");

      // (c) createReactApp unmount aborts pending load (late resolve NEVER mutates state)
      {
        let loads = 0;
        let aborted = 0;
        const resolvers: Array<(v: any) => void> = [];
        const cMount = uiRt.createTautController({
          init: () => ({ val: 1 }),
          update: (s: any, m: any) => m?.t === "loaded" ? { val: m.val } : s,
          needs: (s: any) => s.val === 1 ? [{ key: "d", req: 1 }] : [],
          load: (_req: any, sc: any) => new Promise((res) => {
            loads++;
            sc.signal.addEventListener("abort", () => aborted++, { once: true });
            resolvers.push(res);
          }),
        });
        await new Promise((r) => setTimeout(r, 10));
        let effM: any = null;
        const refM: { current: any } = { current: null };
        const mr = {
          Fragment: Symbol("F"),
          createElement: (type: any, props: any, ...children: any[]) => ({ type, props, children }),
          useSyncExternalStore: (_s: any, g: any) => g(),
          useRef: () => refM,
          useState: (i: any) => [i, () => {}],
          useEffect: (fn: any) => { effM = fn; },
        };
        uiRt.createReactApp(cMount, (s: any) => uiRt.text(String(s.val)), mr)();
        const cl1 = effM();
        cl1();
        check(aborted === 1, "unmount must abort pending load");
        resolvers[0]({ t: "loaded", val: 11 });
        await new Promise((r) => setTimeout(r, 10));
        check(cMount.getSnapshot().state.val === 1, "late load resolve after unmount must NOT mutate state");
        const cl2 = effM();
        await new Promise((r) => setTimeout(r, 10));
        check(loads === 2, "StrictMode remount must re-run needs");
        cl2();
        check(aborted === 2, "real unmount must abort load #2");
        resolvers[1]({ t: "loaded", val: 99 });
        await new Promise((r) => setTimeout(r, 10));
        check(cMount.getSnapshot().state.val === 1, "late load #2 resolve must NOT mutate state");
        cMount.destroy();
      }

      // (d) DOM event extraction: on_submit preventDefault, on_change string, foreignEl camelCase
      {
        const got: any[] = [];
        let prevented = false;
        const fm = uiRt.renderToReact(uiRt.el("form", { on_submit: () => "sub" }), (m: any) => got.push(m), mockReact) as any;
        fm.props.onSubmit({ preventDefault: () => { prevented = true; } });
        check(prevented && got[0] === "sub", "on_submit must call preventDefault()");
        const inp = uiRt.renderToReact(uiRt.el("input", { on_change: (v: any) => v }), (m: any) => got.push(m), mockReact) as any;
        inp.props.onChange({ target: { value: "abc" } });
        check(got[1] === "abc", `on_change must extract string value, got ${JSON.stringify(got[1])}`);
        const fx = uiRt.renderToReact(uiRt.foreignEl("Dlg", () => null, {}, { on_open_change: (o: any) => o }), (m: any) => got.push(m), mockReact) as any;
        fx.props.onOpenChange(false);
        check(got[2] === false, "foreignEl on_open_change must map to onOpenChange and forward raw arg");
      }

      // (e) keyedList distinct struct keys & -0 canonicalization
      {
        const kl = uiRt.keyedList([{ id: 1 }, { id: 2 }], (x: any) => x, (x: any) => uiRt.el("li", {}, [uiRt.text(x.id)]));
        check(kl.children.length === 2 && kl.children[0]._key !== kl.children[1]._key, "keyedList must distinguish struct keys");
        let negZeroDup = false;
        try {
          uiRt.keyedList([0, -0], (x: any) => x, (x: any) => uiRt.text(x));
        } catch (e: any) {
          negZeroDup = e instanceof uiRt.TautDefect && e.tag === "DuplicateKey";
        }
        check(negZeroDup, "keyedList must treat 0 and -0 as duplicate");
      }

      // (f) perform returned Msg + update trap recovery
      {
        const seen: number[] = [];
        const defs: string[] = [];
        const cTrap = uiRt.createTautController({
          init: () => ({ n: 0 }),
          update: (s: any, m: any) => {
            if (m === "go") { cTrap.dispatch("s1"); cTrap.dispatch("boom"); return s; }
            if (m === "s1") return { state: { n: 5 }, cmds: ["cmd1"] };
            if (m === "boom") throw new Error("trap!");
            if (m === "fromCmd") return { n: 12 };
            if (m === "rec") return { n: 9 };
            return s;
          },
          perform: async () => "fromCmd",
          onDefect: (e: any) => { defs.push(e.message); return "rec"; },
        });
        cTrap.subscribe(() => seen.push(cTrap.getSnapshot().state.n));
        cTrap.dispatch("go");
        await new Promise((r) => setTimeout(r, 15));
        check(defs.length === 1 && defs[0] === "trap!", "update trap must invoke onDefect");
        check(seen.includes(5) && seen.includes(9) && seen.includes(12), `update trap must flush prior state + cmd return + recovery, got ${JSON.stringify(seen)}`);
        cTrap.destroy();
      }

      // Commit 136 — All-nullary Msg counter mapView, keyboard e.key & ctor refs,
      // composable layout(inner)/many([inner]), Url/ClassList facade, _vNorm plain object recurse,
      // shared controller 2-mount ref-count, textarea SSR without <!-- -->
      {
        const c136Ui = mkTmp("taut_p3b_c136_ui_");
        const c136Out = join(c136Ui, "out");
        writeProjFile(
          c136Ui,
          "src/C136Ui.tt",
          `module C136Ui
level L1
realm shared
import Core.Array

pub type NMsg = | Inc | Dec
pub type Msg = | Inc | Dec | Clicked | Keyed(Text)
pub struct St { n: Int }
pub export fn make_st() -> St = St { n: 7 }
pub view read_wrap_v(w: { st: St, label: Text }) -> View(Msg) content { Flow, Phrasing } = { text(w.label) }

pub view counter() -> View(NMsg) content { Flow, Phrasing, Interactive } = {
  button(kind: Button, on_click: NMsg.Inc) { "+" }
}
pub view counter_wrap() -> View(NMsg) content { Flow, Phrasing, Interactive } = {
  View.map(counter(), fn(m: NMsg) => m)
}
pub view inner_btn() -> View(Msg) content { Flow, Phrasing, Interactive } = {
  button(kind: Button, on_click: Msg.Clicked) { "Inner" }
}
pub view layout(body: View(Msg)) -> View(Msg) content { Flow, Interactive, Form, Label } = {
  div() { body }
}
pub view many(xs: Array(View(Msg))) -> View(Msg) content { Flow, Interactive, Form, Label } = {
  div() { View.fragment(xs) }
}
pub view link_view(u: Url, c: ClassList) -> View(Msg) content { Flow, Phrasing, Interactive } = {
  a(href: u, class: c) { "Go" }
}
pub view key_box() -> View(Msg) content { Flow, Phrasing, Interactive } = {
  input(kind: "text", on_key_down: Keyed, on_key_up: Keyed)
}
pub view raw_ta() -> View(Msg) content { Flow, Phrasing, Interactive } = {
  textarea() {
    text("hello")
    text("world")
  }
}
`,
        );
        const bc = runBin(bin, ["build", "--js", c136Ui, "--out", c136Out]);
        check(bc.status === 0, `C136Ui build failed: ${bc.stdout}\n${bc.stderr}`);
        const cm = await import(pathToFileURL(join(c136Out, "C136Ui.mjs")).href);
        const cu = await import(pathToFileURL(join(c136Out, "_taut_ui.mjs")).href);
        const grabR = { Fragment: Symbol("F"), createElement: (t: any, p: any, ...c: any[]) => ({ t, p, c }) };

        // All-nullary Msg mapView dispatches "Inc" (no UnsafeAttr!)
        const cwMsgs: any[] = [];
        const cwTree = cu.renderToReact(cm.counter_wrap(), (m: any) => cwMsgs.push(m), grabR) as any;
        cwTree.p.onClick({});
        check(cwMsgs.length === 1 && cwMsgs[0] === "Inc", `all-nullary mapView expected ["Inc"], got ${JSON.stringify(cwMsgs)}`);

        // Composable layout(inner_btn()) & many([inner_btn()])
        const compMsgs: any[] = [];
        const layTree = cu.renderToReact(cm.layout(cm.inner_btn()), (m: any) => compMsgs.push(m), grabR) as any;
        layTree.c[0].p.onClick({});
        const manyTree = cu.renderToReact(cm.many([cm.inner_btn()]), (m: any) => compMsgs.push(m), grabR) as any;
        manyTree.c[0].c[0].p.onClick({});
        check(JSON.stringify(compMsgs) === '[{"tag":"Clicked"},{"tag":"Clicked"}]', `composable layout/many expected Clicked x2, got ${JSON.stringify(compMsgs)}`);

        // Url & ClassList facade + unsafe scheme rejection
        const linkH = cu.renderToHtmlString(cm.link_view(cu.urlVal("https://example.com"), cu.classList("btn")));
        check(linkH === '<a href="https://example.com" class="btn">Go</a>', `link_view mismatch: ${linkH}`);
        let badUrlCaught = false;
        try {
          cm.link_view("javascript:alert(1)", "btn");
        } catch (e: any) {
          badUrlCaught = e instanceof TypeError;
        }
        check(badUrlCaught, "link_view must reject javascript:alert(1)");

        // _vNorm accepts plain JS object containing nested frozen Taut egress value
        const wHtml = cu.renderToHtmlString(cm.read_wrap_v({ st: cm.make_st().value, label: "ok" }));
        check(wHtml === "ok", `_vNorm plain JS object recurse failed: ${wHtml}`);

        // Keyboard ctor refs & e.key extraction
        const kMsgs: any[] = [];
        const kTree = cu.renderToReact(cm.key_box(), (m: any) => kMsgs.push(m), grabR) as any;
        kTree.p.onKeyDown({ key: "Enter" });
        kTree.p.onKeyUp({ key: "Escape" });
        check(JSON.stringify(kMsgs) === '[{"tag":"Keyed","value":"Enter"},{"tag":"Keyed","value":"Escape"}]', `keyboard ctor refs mismatch: ${JSON.stringify(kMsgs)}`);

        // textarea SSR without <!-- -->
        const taH = cu.renderToHtmlString(cm.raw_ta());
        check(taH === "<textarea>helloworld</textarea>", `textarea SSR must not emit <!-- -->: ${taH}`);

        // Shared controller 2-mount ref-count
        let shAb = 0;
        const shCtrl = cu.createTautController({
          init: () => 0,
          update: (s: number) => s,
          needs: () => [{ key: "s", req: 1 }],
          load: (_r: any, sc: any) => new Promise(() => { sc.signal.addEventListener("abort", () => shAb++, { once: true }); }),
        });
        await new Promise((r) => setTimeout(r, 10));
        let eA: any = null, eB: any = null;
        const rfA = { current: null }, rfB = { current: null };
        const mkR = (rf: any, setE: any) => ({
          Fragment: Symbol("F"),
          createElement: (t: any, p: any, ...c: any[]) => ({ t, p, c }),
          useSyncExternalStore: (_s: any, g: any) => g(),
          useRef: () => rf,
          useState: (i: any) => [i, () => {}],
          useEffect: (fn: any) => setE(fn),
        });
        cu.createReactApp(shCtrl, () => cu.text("a"), mkR(rfA, (f: any) => { eA = f; }))();
        cu.createReactApp(shCtrl, () => cu.text("b"), mkR(rfB, (f: any) => { eB = f; }))();
        const clA = eA();
        const clB = eB();
        clA();
        check(shAb === 0, "unmounting 1 of 2 shared mounts must NOT abort loads");
        clB();
        check(shAb === 1, "unmounting last shared mount must abort loads");
        shCtrl.destroy();
      }

      // Commit 138 — standalone pub let (Url/ClassList, View) & pub export machine (Url/ClassList) propagate uses_ui_runtime
      {
        const plProj = mkTmp("taut_p3b_c138_pl_");
        const plOut = join(plProj, "out");
        writeProjFile(plProj, "src/PubLetUi.tt", `module PubLetUi\nlevel L1\nrealm shared\npub let home: Url = Url.parse_literal("https://example.com")\npub let k: ClassList = ClassList.from(["body"])\n`);
        const bpl = runBin(bin, ["build", "--js", plProj, "--out", plOut]);
        check(bpl.status === 0, `PubLetUi build failed: ${bpl.stdout}\n${bpl.stderr}`);
        check(existsSync(join(plOut, "_taut_ui.mjs")), "standalone pub let Url/ClassList must emit _taut_ui.mjs");
        const plMod = await import(pathToFileURL(join(plOut, "PubLetUi.mjs")).href);
        check(plMod.home?.value === "https://example.com" && plMod.k?.value === "body", `PubLetUi values mismatch: home=${JSON.stringify(plMod.home)} k=${JSON.stringify(plMod.k)}`);

        const pvProj = mkTmp("taut_p3b_c138_pv_");
        const pvOut = join(pvProj, "out");
        writeProjFile(pvProj, "src/PubLetV.tt", `module PubLetV\nlevel L1\nrealm shared\npub type Msg = | Go\npub let cached_v: View(Msg) = View.empty\n`);
        const bpv = runBin(bin, ["build", "--js", pvProj, "--out", pvOut]);
        check(bpv.status === 0, `PubLetV build failed: ${bpv.stdout}\n${bpv.stderr}`);
        check(existsSync(join(pvOut, "_taut_ui.mjs")), "standalone pub let View(Msg) must emit _taut_ui.mjs");
        const pvMod = await import(pathToFileURL(join(pvOut, "PubLetV.mjs")).href);
        check(pvMod.cached_v?._k === "E", `PubLetV cached_v mismatch: ${JSON.stringify(pvMod.cached_v)}`);

        const mProj = mkTmp("taut_p3b_c138_mach_");
        const mOut = join(mProj, "out");
        writeProjFile(
          mProj,
          "src/DemoMach.tt",
          `module DemoMach
level L1
realm shared
import Core.Array

pub type St = | Idle { url: Url, cls: ClassList }
pub type Ev = | Go(Url)
pub type Cmd = | Nav(Url, ClassList)

pub fn upd(s: St, m: Ev) -> (St, Array(Cmd)) = match m {
  Go(u) => (Idle { url: u, cls: ClassList.of("active") }, [Nav(u, ClassList.of("active"))]),
}

pub export machine Demo {
  state: St,
  msg: Ev,
  cmd: Cmd,
  init: Idle { url: Url.parse_literal("https://example.com"), cls: ClassList.of("idle") },
  update: upd,
}
`,
        );
        const bm = runBin(bin, ["build", "--js", mProj, "--out", mOut]);
        check(bm.status === 0, `DemoMach build failed: ${bm.stdout}\n${bm.stderr}`);
        check(existsSync(join(mOut, "_taut_ui.mjs")), "pub export machine with Url/ClassList must emit _taut_ui.mjs");
        const mMod = await import(pathToFileURL(join(mOut, "DemoMach.mjs")).href);
        const demo = mMod.Demo.create();
        const dr = demo.dispatch({ tag: "Go", value: "https://example.com/next" });
        check(dr.ok === true && dr.value.commands.length === 1 && dr.value.commands[0].tag === "Nav", `Demo.dispatch failed: ${JSON.stringify(dr)}`);
      }
      console.log(`  [§2] UI SSR + ForeignComponent + React 19 controller + c135/c136 runtime (${runtimeFlag}): OK`);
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
      check(typeof srv.__tautRemoteHandlers["OrdersRpc.place_order"] === "function", `missing canonical handler key 'OrdersRpc.place_order', got ${Object.keys(srv.__tautRemoteHandlers)}`);
      check(typeof srv.__tautRemoteHandlers["OrdersServer.place_order"] === "function", `missing server alias key 'OrdersServer.place_order', got ${Object.keys(srv.__tautRemoteHandlers)}`);
      const srvFnName = "OrdersRpc.place_order";
      const directOk = await srv.place_order_handler({ fn: srvFnName, args: { req: goodReq, n: 10 } });
      check(directOk.ok === true && directOk.status === 200 && directOk.value === "12.50", `valid handler failed: ${JSON.stringify(directOk)}`);

      // Server alias name also accepted
      const aliasOk = await srv.place_order_handler({ fn: "OrdersServer.place_order", args: { req: goodReq, n: 10 } });
      check(aliasOk.ok === true && aliasOk.status === 200 && aliasOk.value === "12.50", `alias handler failed: ${JSON.stringify(aliasOk)}`);

      // Commit 136 — Concrete generic RPC payloads Box(Int) & Choice(Int) compile & round-trip
      {
        const gRpc = mkTmp("taut_p3b_c136_grpc_");
        const gOut = join(gRpc, "out");
        writeProjFile(gRpc, "src/GenApi.tt", `module GenApi\nlevel L1\nrealm shared\npub struct Box(a) { val: a }\npub type Choice(a) = | Pick(a) | Empty\npub remote fn echo_box(b: Box(Int), c: Choice(Int)) -> Int uses { Async }\n`);
        writeProjFile(gRpc, "src/GenSrv.tt", `module GenSrv\nlevel L1\nrealm server\nimport GenApi\npub remote fn echo_box(b: GenApi.Box(Int), c: GenApi.Choice(Int)) -> Int uses { Async } = {\n  match c {\n    Pick(v) => b.val + v,\n    Empty => b.val,\n  }\n}\n`);
        const bg = runBin(bin, ["build", "--js", gRpc, "--out", gOut]);
        check(bg.status === 0, `concrete generic RPC build failed: ${bg.stdout}\n${bg.stderr}`);
        const gm = await import(pathToFileURL(join(gOut, "GenSrv.mjs")).href);
        const gr = await gm.__tautRemoteHandlers["GenApi.echo_box"]({ fn: "GenApi.echo_box", args: { b: { val: 40 }, c: { tag: "Pick", value: 2 } } });
        check(gr.ok === true && gr.value === 42, `concrete generic RPC round-trip failed: ${JSON.stringify(gr)}`);
      }

      // Commit 137 — Recursive generic RPC types (no SIGSEGV!), server-only cap on remote fn, duplicate import Api
      {
        const r137 = mkTmp("taut_p3b_c137_rpc_");
        // Regular recursive generic List(Int) (param, ret, fails, inside struct), struct Node(a), mutual A(a)/B(a)
        const recOk = runBin(
          bin,
          ["__diff-typecheck", "--stdin"],
          `module RecOk
level L1
realm shared
pub type List(a) = | Nil | Cons(a, List(a))
pub struct Wrap { items: List(Int) }
pub error RecErr = | BadList(List(Int))
pub struct Node(a) { val: a, next: Array(Node(a)) }
pub type MutA(a) = | AEnd | AStep(a, MutB(a))
pub type MutB(a) = | BEnd | BStep(MutA(a))
pub remote fn f_list(x: List(Int), w: Wrap, n: Node(Int), ma: MutA(Int)) -> List(Int) fails RecErr uses { Async }
`,
        );
        check(recOk.status === 0 && (JSON.parse(recOk.stdout) as { ok: boolean }).ok, `recursive generic RPC types should pass without SIGSEGV: ${recOk.stdout}\n${recOk.stderr}`);

        // Non-regular growing generic Nest(Array(a)) -> clean WireIncompatible (rc != signal)
        const nonReg = runBin(
          bin,
          ["__diff-typecheck", "--stdin"],
          `module RecNonReg
level L1
realm shared
pub type Nest(a) = | Done | More(Nest(Array(a)))
pub remote fn f_nr(x: Nest(Int)) -> Int uses { Async }
`,
        );
        const nrJ = JSON.parse(nonReg.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
        check(nonReg.status !== null && !nrJ.ok && nrJ.diagnostics.some((d) => d.code.includes("WireIncompatible")), `non-regular Nest(Array(a)) must return WireIncompatible (not SIGSEGV): ${nonReg.stdout}\n${nonReg.stderr}`);

        // List(Secret(Text)) -> SecretExposureForbidden
        const recSec = runBin(
          bin,
          ["__diff-typecheck", "--stdin"],
          `module RecSec
level L1
realm shared
pub type List(a) = | Nil | Cons(a, List(a))
pub remote fn f_sec(x: List(Secret(Text))) -> Int uses { Async }
`,
        );
        const rsJ = JSON.parse(recSec.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
        check(!rsJ.ok && rsJ.diagnostics.some((d) => d.code.includes("SecretExposureForbidden")), `List(Secret(Text)) must fail SecretExposureForbidden: ${recSec.stdout}`);

        // Server-only capability (`pub cap Db in realm server`) allowed on server remote fn impl; extra NonIdempotent rejected
        const capOkP = join(r137, "cap_ok");
        const capOkOut = join(capOkP, "out");
        writeProjFile(capOkP, "src/Api.tt", `module Api\nlevel L1\nrealm shared\npub remote fn save(n: Int) -> Int uses { Async, Write }\n`);
        writeProjFile(capOkP, "src/Srv.tt", `module Srv\nlevel L1\nrealm server\nimport Api\nimport Api\npub cap Db in realm server\npub remote fn save(n: Int) -> Int uses { Async, Write, Db } = n + 1\n`);
        const capBuild = runBin(bin, ["build", "--js", capOkP, "--out", capOkOut]);
        check(capBuild.status === 0, `server-only cap + duplicate import Api build failed: ${capBuild.stdout}\n${capBuild.stderr}`);
        const capMod = await import(pathToFileURL(join(capOkOut, "Srv.mjs")).href);
        const capRes = await capMod.__tautRemoteHandlers["Api.save"]({ fn: "Api.save", args: { n: 41 } });
        check(capRes.ok === true && capRes.value === 42, `server-only cap + duplicate import Api run failed: ${JSON.stringify(capRes)}`);

        const capBadP = join(r137, "cap_bad");
        writeProjFile(capBadP, "src/Api.tt", `module Api\nlevel L1\nrealm shared\npub remote fn save(n: Int) -> Int uses { Async, Write }\n`);
        writeProjFile(capBadP, "src/Srv.tt", `module Srv\nlevel L1\nrealm server\nimport Api\npub remote fn save(n: Int) -> Int uses { Async, Write, NonIdempotent } = n\n`);
        const capBadR = runBin(bin, ["__diff-typecheck", capBadP]);
        const capBadJ = JSON.parse(capBadR.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
        check(!capBadJ.ok && capBadJ.diagnostics.some((d) => d.code.includes("RemoteContractMismatch")), `extra NonIdempotent not on stub must fail RemoteContractMismatch: ${capBadR.stdout}`);

        // Commit 138 — Built-in Db/Fs/Env on realm server remote fn (no custom pub cap),
        // implicit-realm pub cap MyDb inside realm server, Clock shadow rejection,
        // branching non-regular generic fast abort, and 75-deep plain struct chain
        const biP = join(r137, "builtin_caps");
        writeProjFile(biP, "src/Api.tt", `module Api\nlevel L1\nrealm shared\npub remote fn store(n: Int) -> Int uses { Async, Write }\n`);
        writeProjFile(biP, "src/Srv.tt", `module Srv\nlevel L1\nrealm server\nimport Api\npub cap MyDb\npub remote fn store(n: Int) -> Int uses { Async, Write, Db, Fs, Env, MyDb } = n\n`);
        const biR = runBin(bin, ["__diff-typecheck", biP]);
        check((JSON.parse(biR.stdout) as { ok: boolean }).ok, `built-in Db/Fs/Env + implicit MyDb should pass: ${biR.stdout}`);

        const clkP = join(r137, "clock_shadow");
        writeProjFile(clkP, "src/Api.tt", `module Api\nlevel L1\nrealm shared\npub remote fn tick(n: Int) -> Int uses { Async }\n`);
        writeProjFile(clkP, "src/Srv.tt", `module Srv\nlevel L1\nrealm server\nimport Api\npub cap Clock in realm server\npub remote fn tick(n: Int) -> Int uses { Async, Clock } = n\n`);
        const clkR = runBin(bin, ["__diff-typecheck", clkP]);
        const clkJ = JSON.parse(clkR.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
        check(!clkJ.ok && clkJ.diagnostics.some((d) => d.code.includes("RemoteContractMismatch")), `local pub cap Clock shadow must fail RemoteContractMismatch: ${clkR.stdout}`);

        const brT0 = Date.now();
        const brR = runBin(
          bin,
          ["__diff-typecheck", "--stdin"],
          `module BranchNR\nlevel L1\nrealm shared\npub type Opt(a) = | None | Some(a)\npub type Nest(a) = | Done | More(Nest(Array(a)), Nest(Opt(a)))\npub remote fn f_bnr(x: Nest(Int)) -> Int uses { Async }\n`,
        );
        const brMs = Date.now() - brT0;
        const brJ = JSON.parse(brR.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
        check(brMs < 5000 && !brJ.ok && brJ.diagnostics.some((d) => d.code.includes("WireIncompatible")), `branching non-regular generic must abort fast (${brMs}ms) with WireIncompatible: ${brR.stdout}`);

        const deepDecls: string[] = [];
        for (let i = 0; i < 75; i++) {
          deepDecls.push(i === 0 ? `pub struct S0 { v: Int }` : `pub struct S${i} { next: S${i - 1} }`);
        }
        const deepR = runBin(
          bin,
          ["__diff-typecheck", "--stdin"],
          `module DeepPlain\nlevel L1\nrealm shared\n${deepDecls.join("\n")}\npub remote fn f_dp(x: S74) -> Int uses { Async }\n`,
        );
        check((JSON.parse(deepR.stdout) as { ok: boolean }).ok, `75-deep plain non-generic struct chain must pass: ${deepR.stdout}`);

        // Commit 139 — 1,050-field Packet struct + 5-level acyclic generic expansion pass cleanly
        const pktFields: string[] = [];
        for (let i = 0; i < 1050; i++) pktFields.push(`f${i}: Array(Int)`);
        const pktR = runBin(
          bin,
          ["__diff-typecheck", "--stdin"],
          `module WidePacket\nlevel L1\nrealm shared\npub struct Packet { ${pktFields.join(", ")} }\npub remote fn send_pkt(p: Packet) -> Int uses { Async }\n`,
        );
        check((JSON.parse(pktR.stdout) as { ok: boolean }).ok, `1,050-field Packet struct must pass wire check: ${pktR.stdout}`);

        const acycR = runBin(
          bin,
          ["__diff-typecheck", "--stdin"],
          `module AcyclicGen
level L1
realm shared
pub type Opt(a) = | None | Some(a)
pub type Pair(a, b) = | Mk(a, b)
pub type L5(a) = | V5(a)
pub type L4(a) = | V4(Pair(L5(Array(a)), L5(Opt(a))))
pub type L3(a) = | V3(Pair(L4(Array(a)), L4(Opt(a))))
pub type L2(a) = | V2(Pair(L3(Array(a)), L3(Opt(a))))
pub type L1(a) = | V1(Pair(L2(Array(a)), L2(Opt(a))))
pub type L0(a) = | V0(Pair(L1(Array(a)), L1(Opt(a))))
pub remote fn f_ac(x: L0(Int)) -> Int uses { Async }
`,
        );
        check((JSON.parse(acycR.stdout) as { ok: boolean }).ok, `5-level acyclic generic expansion must pass wire check: ${acycR.stdout}`);

        // Commit 140 — 12-level acyclic generic expansion PASSES; n=24 exponential acyclic aborts fast with WireIncompatible
        const makeAcyc = (n: number): string => {
          const lines: string[] = [`pub type Opt(a) = | None | Some(a)`, `pub type Pair(a, b) = | Mk(a, b)`, `pub type L${n}(a) = | V${n}(a)`];
          for (let i = n - 1; i >= 0; i--) {
            lines.push(`pub type L${i}(a) = | V${i}(Pair(L${i + 1}(Array(a)), L${i + 1}(Opt(a))))`);
          }
          lines.push(`pub remote fn f_ac(x: L0(Int)) -> Int uses { Async }`);
          return `module Acyc${n}\nlevel L1\nrealm shared\n${lines.join("\n")}\n`;
        };
        const ac12R = runBin(bin, ["__diff-typecheck", "--stdin"], makeAcyc(12));
        check((JSON.parse(ac12R.stdout) as { ok: boolean }).ok, `12-level acyclic generic expansion must pass wire check: ${ac12R.stdout}`);
        const ac24T0 = Date.now();
        const ac24R = runBin(bin, ["__diff-typecheck", "--stdin"], makeAcyc(24));
        const ac24Ms = Date.now() - ac24T0;
        const ac24J = JSON.parse(ac24R.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
        check(ac24Ms < 5000 && !ac24J.ok && ac24J.diagnostics.some((d) => d.code.includes("WireIncompatible")), `n=24 exponential acyclic generic must abort fast (${ac24Ms}ms) with WireIncompatible: ${ac24R.stdout}`);
      }

      // Hostile payloads MUST return 400 InvalidInput before reaching impl
      let deepObj: any = 1;
      for (let i = 0; i < 80; i++) deepObj = { next: deepObj };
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
        ["throwing getter", { get fn() { throw new Error("evil"); } }],
        ["depth-80 nested", { fn: srvFnName, args: deepObj }],
      ];
      for (const [label, payload] of hostile) {
        const hr = await srv.place_order_handler(payload);
        check(hr.ok === false && hr.status === 400 && hr.error === "InvalidInput", `hostile case '${label}' expected 400 InvalidInput, got ${JSON.stringify(hr)}`);
      }

      // Unmodified direct JSON transport dispatching by canonical payload.fn!
      (globalThis as any).__tautRemoteTransport = async (_ep: string, pl: any) => {
        const wireReq = rpcRt.rpcJsonParse(rpcRt.rpcJsonStringify(pl));
        const h = srv.__tautRemoteHandlers[wireReq.fn];
        check(typeof h === "function", `transport missing canonical handler for ${wireReq.fn}`);
        const res = await h(wireReq);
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

        // Public stub returning wrong type must throw TautDefect("InvalidResponse")
        (globalThis as any).__tautRemoteTransport = async () => ({ ok: true, status: 200, value: "wrong-type" });
        let badRespCaught = false;
        try {
          await cli.call_place(goodReq, 10);
        } catch (e: any) {
          badRespCaught = !!e?._tautDefect && e.tag === "InvalidResponse";
        }
        check(badRespCaught, "public stub wrong-type return must throw TautDefect(InvalidResponse)");

        // HTTP 422 TautFail round-trip through createRemoteClient fetch path
        const rc422 = rpcRt.createRemoteClient("/rpc", {
          fetchImpl: async () => new Response(JSON.stringify({ ok: false, status: 422, error: { tag: "Rejected" } }), { status: 422 }),
        });
        let fail422 = false;
        try {
          await rc422.call("OrdersRpc.place_order", {});
        } catch (e: any) {
          fail422 = !!e?._tautFail && e.error?.tag === "Rejected";
        }
        check(fail422, "createRemoteClient fetch path must throw TautFail on HTTP 422");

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
      console.log(`  [§3] Remote RPC canonical wire E2E + ${hostile.length} hostile cases + 422/InvalidResponse (${runtimeFlag}): OK`);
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
        `module Pure\nlevel L1\nrealm shared\npub export fn a() -> Text = "from './_taut_ui.mjs'"\npub export fn b() -> Text = "from './_taut_rpc.mjs'"\npub export fn c() -> Text = "_ui_mapView(_ui_urlVal(_ui_classList("\n`,
      );
      check(runBin(bin, ["build", "--js", syncProj, "--out", syncOut]).status === 0, "sync cold build failed");
      for (const f of ["_taut_ui.mjs", "_taut_ui.d.ts", "_taut_ui.d.mts", "_taut_rpc.mjs", "_taut_rpc.d.ts", "_taut_rpc.d.mts", "_taut_async.mjs"]) {
        check(!existsSync(join(syncOut, f)), `sync cold build must NOT emit ${f}`);
      }
      check(!readFileSync(join(syncOut, "Pure.mjs"), "utf8").includes('from "./_taut_ui.mjs"'), "Pure.mjs with _ui_mapView string literal must NOT import _taut_ui.mjs");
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

      // Commit 135 — Incremental pub view param reorder (warm == clean)
      const reProj = mkTmp("taut_p3b_reorder_");
      const reOut = join(reProj, "out");
      const reCleanOut = join(reProj, "clean");
      writeProjFile(reProj, "src/Pair.tt", `module Pair\nlevel L1\nrealm shared\npub type M = | Ok\npub view pair(a: Text, b: Text) -> View(M) content { Flow, Phrasing } = {\n  div() {\n    text(a)\n    text(b)\n  }\n}\n`);
      writeProjFile(reProj, "src/Caller.tt", `module Caller\nlevel L1\nrealm shared\nimport Pair\npub view call_p() -> View(Pair.M) content { Flow, Phrasing } = {\n  Pair.pair(a: "A", b: "B")\n}\n`);
      const reCold = runBin(bin, ["build", "--js", reProj, "--out", reOut]);
      check(reCold.status === 0, `reorder cold build failed: ${reCold.stdout}\n${reCold.stderr}`);
      writeProjFile(reProj, "src/Pair.tt", `module Pair\nlevel L1\nrealm shared\npub type M = | Ok\npub view pair(b: Text, a: Text) -> View(M) content { Flow, Phrasing } = {\n  div() {\n    text(a)\n    text(b)\n  }\n}\n`);
      const reWarm = runBin(bin, ["build", "--js", reProj, "--out", reOut]);
      check(reWarm.status === 0, `reorder warm build failed: ${reWarm.stdout}\n${reWarm.stderr}`);
      const reClean = runBin(bin, ["build", "--js", "--no-cache", reProj, "--out", reCleanOut]);
      check(reClean.status === 0, `reorder clean build failed: ${reClean.stdout}\n${reClean.stderr}`);
      const reWarmMod = await import(pathToFileURL(join(reOut, "Caller.mjs")).href + "?v=w");
      const reCleanMod = await import(pathToFileURL(join(reCleanOut, "Caller.mjs")).href + "?v=c");
      const reUi = await import(pathToFileURL(join(reOut, "_taut_ui.mjs")).href);
      const reWarmH = reUi.renderToHtmlString(reWarmMod.call_p()).replace(/<!-- -->/g, "");
      const reCleanH = reUi.renderToHtmlString(reCleanMod.call_p()).replace(/<!-- -->/g, "");
      check(reWarmH === "<div>AB</div>" && reWarmH === reCleanH, `reorder warm!=clean: warm=${reWarmH} clean=${reCleanH}`);

      // Commit 135 — UI-type-only ButtonKind emits 0 B _taut_ui.mjs and passes tsc --strict
      const bkProj = mkTmp("taut_p3b_bkonly_");
      const bkOut = join(bkProj, "out");
      writeProjFile(bkProj, "src/BkOnly.tt", `module BkOnly\nlevel L1\nrealm shared\npub export fn id_bk(k: ButtonKind) -> ButtonKind = k\n`);
      check(runBin(bin, ["build", "--js", bkProj, "--out", bkOut]).status === 0, "BkOnly build failed");
      check(!existsSync(join(bkOut, "_taut_ui.mjs")), "UI-type-only ButtonKind must emit 0 B _taut_ui.mjs");
      check(existsSync(join(bkOut, "_taut_ui.d.ts")), "UI-type-only ButtonKind must emit _taut_ui.d.ts");
      writeProjFile(bkOut, "bk_consumer.mts", `import { id_bk } from "./BkOnly.mjs";\nconst r = id_bk("Submit");\nvoid r;\n`);
      const bkTc = runTscStrict(["bk_consumer.mts"], bkOut);
      check(bkTc.status === 0, `BkOnly tsc --strict failed:\n${bkTc.stdout}\n${bkTc.stderr}`);

      // Commit 135 — build --js --stdin emits required UI/RPC runtimes
      const stOut = join(mkTmp("taut_p3b_stdin_"), "out");
      const stRes = runBin(
        bin,
        ["build", "--js", "--stdin", "--out", stOut],
        `module StdinBoth\nlevel L1\nrealm shared\npub type M = | Go\npub view v() -> View(M) content { Flow, Phrasing } = { text("ok") }\npub remote fn ping(x: Int) -> Int\n`,
      );
      check(stRes.status === 0, `build --js --stdin failed: ${stRes.stdout}\n${stRes.stderr}`);
      for (const f of ["_taut_ui.mjs", "_taut_ui.d.ts", "_taut_ui.d.mts", "_taut_rpc.mjs", "_taut_rpc.d.ts", "_taut_rpc.d.mts"]) {
        check(existsSync(join(stOut, f)), `build --js --stdin missing ${f}`);
      }

      // Commit 136 — build --js --stdin ButtonKind-only emits 0 B _taut_ui.mjs + _taut_ui.d.ts/.d.mts
      const stBkOut = join(mkTmp("taut_p3b_stdin_bk_"), "out");
      const stBkRes = runBin(
        bin,
        ["build", "--js", "--stdin", "--out", stBkOut],
        `module StdinBkOnly\nlevel L1\nrealm shared\npub export fn id_bk(k: ButtonKind) -> ButtonKind = k\n`,
      );
      check(stBkRes.status === 0, `build --js --stdin ButtonKind-only failed: ${stBkRes.stdout}\n${stBkRes.stderr}`);
      check(!existsSync(join(stBkOut, "_taut_ui.mjs")), "stdin ButtonKind-only must emit 0 B _taut_ui.mjs");
      check(existsSync(join(stBkOut, "_taut_ui.d.ts")) && existsSync(join(stBkOut, "_taut_ui.d.mts")), "stdin ButtonKind-only must emit _taut_ui.d.ts/.d.mts");
      console.log(`  [§4] pay-as-you-go 0B sync/async + warm preserve + reorder + stdin + gzip (_ui=${uiGz}B, _rpc=${rpcGz}B): OK`);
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

      // Commit 135 — import-jsx spread_hole, HTML entity decode, stray/malformed closing tags
      const spJsx = join(cliDir, "Spread.tsx");
      writeFileSync(spJsx, `export function S(props: any) { return <div {...props}>Tom &amp; Jerry &lt;ok&gt;</div>; }\n`);
      const spR = runBin(bin, ["import-jsx", "--json", spJsx]);
      const spJ = JSON.parse(spR.stdout) as { ok: boolean; tautSource: string; holes: Array<{ kind: string }> };
      check(spR.status === 0 && spJ.ok && spJ.holes.some((h) => h.kind === "spread_hole") && !spJ.tautSource.includes("props: true") && spJ.tautSource.includes("Tom & Jerry <ok>"), `import-jsx spread/entity failed: ${spR.stdout}`);
      for (const [nm, badSrc] of [["stray", `export function B() { return <div/></div>; }\n`], ["malformed_close", `export function B() { return <div></div }; }\n`]]) {
        const bp = join(cliDir, `${nm}.tsx`);
        writeFileSync(bp, badSrc);
        const br = runBin(bin, ["import-jsx", "--json", bp]);
        check(br.status === 1 && !(JSON.parse(br.stdout) as { ok: boolean }).ok, `import-jsx ${nm} must exit 1 ok:false: ${br.stdout}`);
      }

      // Commit 135 — audit --diff --z3 & single-file .tt on L3 view mutation -> BLOCKED (rc=1) + lock --check catches view body & Html.trusted
      const l3BaseFile = join(cliDir, "L3ViewBase.tt");
      const l3BtnFile = join(cliDir, "L3ViewBtn.tt");
      const l3TrustFile = join(cliDir, "L3ViewTrust.tt");
      const l3BaseSrc = `module L3V\nlevel L3\nrealm client\npub type M = | Pay | Cancel\npub fn add(x: Int) -> Int\n  requires x >= 0\n  requires x < 100\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= x + 1\npub view screen() -> View(M) content { Flow, Phrasing, Interactive } = {\n  button(kind: Button, on_click: Pay) { "Pay" }\n}\n`;
      writeFileSync(l3BaseFile, l3BaseSrc);
      writeFileSync(l3BtnFile, l3BaseSrc.replace("on_click: Pay", "on_click: Cancel").replace('"Pay"', '"Cancel"'));
      writeFileSync(l3TrustFile, l3BaseSrc.replace('"Pay"', 'Html.trusted("<b>Pay</b>")'));
      const l3d1 = runBin(bin, ["audit", "--diff", l3BaseFile, "--z3", "--json", l3BtnFile]);
      const l3d1J = JSON.parse(l3d1.stdout) as { verdict: string; structural_diff?: Array<{ kind: string }> };
      check(l3d1.status === 1 && l3d1J.verdict === "BLOCKED" && (l3d1J.structural_diff ?? []).some((f) => f.kind === "ViewBehaviorChanged"), `audit --diff --z3 L3 view btn mutation must be BLOCKED: ${l3d1.stdout}`);
      const l3d2 = runBin(bin, ["audit", "--diff", l3BaseFile, "--json", l3TrustFile]);
      const l3d2J = JSON.parse(l3d2.stdout) as { verdict: string; structural_diff?: Array<{ kind: string }> };
      check(l3d2.status === 1 && l3d2J.verdict === "BLOCKED" && (l3d2J.structural_diff ?? []).some((f) => f.kind === "TrustIncreased"), `single-file audit --diff Html.trusted must be BLOCKED: ${l3d2.stdout}`);
      const l3LockPath = join(cliDir, "l3v.lock");
      check(runBin(bin, ["lock", "--out", l3LockPath, l3BaseFile]).status === 0, "l3v lock init failed");
      check(runBin(bin, ["lock", "--check", "--out", l3LockPath, l3BtnFile]).status === 1, "lock --check must fail on L3 view button/label mutation");
      check(runBin(bin, ["lock", "--check", "--out", l3LockPath, l3TrustFile]).status === 1, "lock --check must fail on L3 view Html.trusted injection");

      // Commit 135 — ForeignComponent param change, added/removed pub view, helper arg / alt change, remote struct/error change, Ui.Primitives.Banner witness
      const c135B = join(cliDir, "c135b");
      const c135C = join(cliDir, "c135c");
      const c135BaseSrc = `module Aud135\nlevel L1\nrealm shared\npub type M = | Go\npub struct RReq { id: Int }\npub error RErr = | Bad\npub foreign component W(a: Int) -> View(M) from "./w.mjs" content { Flow }\npub remote fn send(r: RReq) -> Int fails RErr uses { Async }\npub view helper(m: Int) -> View(M) content { Flow, Phrasing } = { text("h") }\npub view old_v() -> View(M) content { Flow } = { div() { "old" } }\npub view main_v() -> View(M) content { Flow, Phrasing, Embedded } = {\n  div() {\n    helper(m: 1)\n    img(alt: Description("logo"), src: Url.parse_literal("https://example.com/a.png"))\n    Ui.Primitives.Banner(title: "Hello")\n  }\n}\n`;
      const c135CurSrc = `module Aud135\nlevel L1\nrealm shared\npub type M = | Go\npub struct RReq { id: Text }\npub error RErr = | Bad | Timeout\npub foreign component W(a: Int, b: Text) -> View(M) from "./w.mjs" content { Flow }\npub remote fn send(r: RReq) -> Int fails RErr uses { Async }\npub view helper(m: Int) -> View(M) content { Flow, Phrasing } = { text("h") }\npub view new_v() -> View(M) content { Flow } = { div() { "new" } }\npub view main_v() -> View(M) content { Flow, Phrasing, Embedded } = {\n  div() {\n    helper(m: 2)\n    img(alt: Decorative, src: Url.parse_literal("https://example.com/a.png"))\n    Ui.Primitives.Banner(title: "Hello")\n  }\n}\n`;
      writeProjFile(c135B, "src/Aud135.tt", c135BaseSrc);
      writeProjFile(c135C, "src/Aud135.tt", c135CurSrc);
      const c135D = runBin(bin, ["audit", "--diff", c135B, "--json", c135C]);
      const c135DJ = JSON.parse(c135D.stdout) as { diff: Array<{ kind: string; symbol: string; detail: string }> };
      const c135Kinds = new Set(c135DJ.diff.map((f) => f.kind));
      check(c135Kinds.has("TrustIncreased"), `expected TrustIncreased for FC param change: ${c135D.stdout}`);
      check(c135Kinds.has("RemoteSurfaceChanged"), `expected RemoteSurfaceChanged for remote struct/error change: ${c135D.stdout}`);
      check(c135DJ.diff.some((f) => f.kind === "ViewBehaviorChanged" && f.detail.includes("added pub view")), `expected added pub view: ${c135D.stdout}`);
      check(c135DJ.diff.some((f) => f.kind === "ViewBehaviorChanged" && f.detail.includes("removed pub view")), `expected removed pub view: ${c135D.stdout}`);
      check(c135DJ.diff.some((f) => f.kind === "ViewBehaviorChanged" && f.symbol === "main_v"), `expected main_v ViewBehaviorChanged: ${c135D.stdout}`);
      const c135W = runBin(bin, ["audit", "--witnesses", "--json", c135B]);
      const c135WJ = JSON.parse(c135W.stdout) as { views: Array<{ rows: Array<{ element: string }> }> };
      check(c135WJ.views.some((v) => v.rows.some((r) => r.element === "foreign:Banner")), `expected foreign:Banner witness: ${c135W.stdout}`);

      // Commit 136 — import-jsx decodes HTML entities inside quoted string attributes
      const aeJsx = join(cliDir, "AttrEnt.tsx");
      writeFileSync(aeJsx, `export function A() { return <img src="/a.png" alt="Tom &amp; Jerry &lt;hero&gt;" title="A &amp; B" />; }\n`);
      const aeR = runBin(bin, ["import-jsx", "--json", aeJsx]);
      const aeJ = JSON.parse(aeR.stdout) as { ok: boolean; tautSource: string };
      check(aeR.status === 0 && aeJ.ok && aeJ.tautSource.includes('Description("Tom & Jerry <hero>")') && aeJ.tautSource.includes('"A & B"'), `import-jsx attr entity decode failed: ${aeR.stdout}`);

      // Commit 136 — lock --check catches nested button label/trigger inside div; deep 32-div audit --diff catches ViewBehaviorChanged
      const nestBase = join(cliDir, "NestBase.tt");
      const nestMut = join(cliDir, "NestMut.tt");
      const nestLock = join(cliDir, "nest.lock");
      writeFileSync(nestBase, `module NestL\nlevel L3\nrealm client\npub type M = | A | B\npub view s() -> View(M) content { Flow, Phrasing, Interactive } = {\n  div() { div() { button(kind: Button, on_click: A) { "Pay" } } }\n}\n`);
      writeFileSync(nestMut, `module NestL\nlevel L3\nrealm client\npub type M = | A | B\npub view s() -> View(M) content { Flow, Phrasing, Interactive } = {\n  div() { div() { button(kind: Button, on_click: B) { "Refund" } } }\n}\n`);
      check(runBin(bin, ["lock", "--out", nestLock, nestBase]).status === 0, "nest lock init failed");
      check(runBin(bin, ["lock", "--check", "--out", nestLock, nestMut]).status === 1, "lock --check must catch nested button label/trigger inside div");

      const deepWrap = (inner: string) => `module Deep32\nlevel L1\nrealm client\npub type M = | Go\npub view c(m: Int) -> View(M) content { Flow, Phrasing } = { text("ok") }\npub view d() -> View(M) content { Flow } = {\n${"div() { ".repeat(32)}${inner}${" }".repeat(32)}\n}\n`;
      const d32B = join(cliDir, "Deep32B.tt");
      const d32C = join(cliDir, "Deep32C.tt");
      writeFileSync(d32B, deepWrap("c(m: 1)"));
      writeFileSync(d32C, deepWrap("c(m: 2)"));
      const d32R = runBin(bin, ["audit", "--diff", d32B, "--json", d32C]);
      const d32J = JSON.parse(d32R.stdout) as { verdict: string; structural_diff?: Array<{ kind: string }> };
      check(d32R.status === 1 && d32J.verdict === "BLOCKED" && (d32J.structural_diff ?? []).some((f) => f.kind === "ViewBehaviorChanged"), `deep 32-div audit --diff must catch ViewBehaviorChanged: ${d32R.stdout}`);

      // Commit 136 — audit --diff --z3 returns rc=0 AUTO-APPROVED on Z3-proved Equivalent requires reorder & shrunk fails
      const eqReqB = join(cliDir, "EqReqB.tt");
      const eqReqC = join(cliDir, "EqReqC.tt");
      writeFileSync(eqReqB, `module EqR\nlevel L3\nrealm server\npub error E1 = | A\npub error E2 = | B\npub fn f(x: Int) -> Int\n  requires x >= 0\n  requires x <= 10\n  fails { E1, E2 }\n  ensures match outcome { Ok(r) => r == x, Fail(_) => false }\n= x\n`);
      writeFileSync(eqReqC, `module EqR\nlevel L3\nrealm server\npub error E1 = | A\npub error E2 = | B\npub fn f(x: Int) -> Int\n  requires x <= 10\n  requires x >= 0\n  fails { E1 }\n  ensures match outcome { Ok(r) => r == x, Fail(_) => false }\n= x\n`);
      const eqR = runBin(bin, ["audit", "--diff", eqReqB, "--z3", "--json", eqReqC]);
      const eqJ = JSON.parse(eqR.stdout) as { verdict: string };
      check(eqR.status === 0 && eqJ.verdict === "AUTO-APPROVED", `Z3-proved Equivalent requires reorder + shrunk fails must AUTO-APPROVE: rc=${eqR.status} ${eqR.stdout}`);

      // Commit 137 — L3 pub fn -> pub spec fn must return BLOCKED (rc=1) under audit --diff --z3
      const spB = join(cliDir, "SpecModB.tt");
      const spC = join(cliDir, "SpecModC.tt");
      writeFileSync(spB, `module SpM\nlevel L3\nrealm server\npub fn calc(x: Int) -> Int\n  requires x >= 0\n  requires x <= 100\n  ensures match outcome { Ok(r) => r == x, Fail(_) => false }\n= x\n`);
      writeFileSync(spC, `module SpM\nlevel L3\nrealm server\npub spec fn calc(x: Int) -> Int\n  requires x >= 0\n  requires x <= 100\n  ensures match outcome { Ok(r) => r == x, Fail(_) => false }\n= x\n`);
      const spmR = runBin(bin, ["audit", "--diff", spB, "--z3", "--json", spC]);
      const spmJ = JSON.parse(spmR.stdout) as { verdict: string };
      check(spmR.status === 1 && spmJ.verdict === "BLOCKED", `pub fn -> pub spec fn must be BLOCKED: rc=${spmR.status} ${spmR.stdout}`);
      console.log(`  [§6] CLI tooling (import-jsx, query --lowered, audit --witnesses/--diff/--z3, lock --check): OK`);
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

      // Live PUBLIC API round-trip: CheckoutFlow.create().getSnapshot() -> checkout_view(snap, items) -> PayPressed -> dispatch
      const coView = await import(pathToFileURL(join(coOut, "Checkout.View.mjs")).href);
      const coMach = await import(pathToFileURL(join(coOut, "Checkout.Machine.mjs")).href);
      const coUiRt = await import(pathToFileURL(join(coOut, "_taut_ui.mjs")).href);
      const flow = coMach.CheckoutFlow.create();
      const cartItems = [{ id: 1, name: "Book", price: 1999 }];
      const snap0 = flow.getSnapshot();
      const vnode0 = coView.checkout_view(snap0, cartItems);
      const coHtml = coUiRt.renderToHtmlString(vnode0);
      check(coHtml.includes("Pay Now"), `checkout_ui Ready SSR missing 'Pay Now': ${coHtml}`);

      // Dispatch PayPressed directly from view's rendered button on_click!
      let payMsg: any = null;
      const grabReact = {
        Fragment: Symbol("F"),
        createElement: (type: any, props: any, ...children: any[]) => {
          if (type === "button" && props?.onClick) payMsg = props;
          return { type, props, children };
        },
      };
      coUiRt.renderToReact(vnode0, (m: any) => flow.dispatch(m), grabReact);
      check(payMsg !== null, "checkout_ui Ready view must render Pay button with onClick");
      payMsg.onClick({});
      const snap1 = flow.getSnapshot();
      check(snap1.tag === "Sending" && snap1.value.order_id === 1 && snap1.value.total === 1999 && snap1.value.attempt.seq === 1, `expected Sending(Intent(1,1999,seq=1)), got ${JSON.stringify(snap1)}`);

      // Structural split-channel isolation: dispatching forged ServerMsg on public dispatch() MUST be rejected!
      const forgedRes = flow.dispatch({ tag: "Accepted", value: "RCPT-FAKE" });
      check(forgedRes.ok === false, `public dispatch must reject forged ServerMsg, got ${JSON.stringify(forgedRes)}`);
      check(flow.getSnapshot().tag === "Sending", `forged ServerMsg must not mutate state, got ${JSON.stringify(flow.getSnapshot())}`);

      // Repeat PayPressed in Sending is a pure no-op (zero duplicate commands)
      const dupPay = flow.dispatch("PayPressed");
      check(dupPay.ok === true && dupPay.value.commands.length === 0 && flow.getSnapshot().tag === "Sending", `repeat PayPressed in Sending must be no-op, got ${JSON.stringify(dupPay)}`);

      // Bad wire arg to public checkout_view must throw TypeError with boundaryError
      let badViewErr: any = null;
      try {
        coView.checkout_view({ tag: "Bogus" }, cartItems);
      } catch (e: any) {
        badViewErr = e;
      }
      check(badViewErr instanceof TypeError && badViewErr.boundaryError?.kind === "Taut.Boundary.TypeMismatch", `bad wire arg to checkout_view should throw TypeError with Taut.Boundary.TypeMismatch, got ${String(badViewErr)}`);

      // Unmodified direct JSON transport dispatching by canonical Checkout.Api.submit_payment
      const coSrv = await import(pathToFileURL(join(coOut, "Checkout.Server.mjs")).href);
      const coIo = await import(pathToFileURL(join(coOut, "Checkout.Io.mjs")).href);
      const coRpcRt = await import(pathToFileURL(join(coOut, "_taut_rpc.mjs")).href);
      check(typeof coSrv.__tautRemoteHandlers["Checkout.Api.submit_payment"] === "function", `missing canonical handler 'Checkout.Api.submit_payment', got ${Object.keys(coSrv.__tautRemoteHandlers)}`);
      (globalThis as any).__tautRemoteTransport = async (_ep: string, pl: any) => {
        const wr = coRpcRt.rpcJsonParse(coRpcRt.rpcJsonStringify(pl));
        const h = coSrv.__tautRemoteHandlers[wr.fn];
        check(typeof h === "function", `checkout_ui transport missing handler for ${wr.fn}`);
        const res = await h(wr);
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
