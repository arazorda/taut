/**
 * Gate 0 Wave B Track 3 (RFC-0001 P0-6 & §7.1) — Unified Closed Declarative HTML/SVG
 * Element & Sink Registry Differential & E2E Test Suite.
 *
 * Runs cleanly under both Bun and Node:
 *   bun run compiler/tests/diff_gate0_html_registry.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gate0_html_registry.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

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
      i++;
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

function isSyntaxDiag(code: string): boolean {
  return /^(Unexpected|Unterminated|InvalidToken|Expected|Bad|MissingToken|TrailingComma)/.test(code);
}

async function runSuite(): Promise<void> {
  const bin = parseArgs();
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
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

  try {
    // =========================================================================
    // §1 HTML5 Parser-Repair, Typo, SVG Ban, CommandTarget, & A11y Negatives
    // =========================================================================
    const negCases: Array<[string, string, string]> = [
      // HTML5 parser-repair bugs
      [
        "p0_6_table_direct_tr",
        `module Neg.TableTr
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow } = {
  table() {
    tr() { td() { "implicit tbody bug" } }
  }
}
`,
        "ViewContentModelViolation",
      ],
      [
        "p0_6_textarea_child_strong",
        `module Neg.TaStrong
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Interactive } = {
  textarea() { strong() { "invalid rcdata" } }
}
`,
        "ViewContentModelViolation",
      ],
      [
        "p0_6_textarea_child_span",
        `module Neg.TaSpan
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Interactive } = {
  textarea() { span() { "invalid rcdata" } }
}
`,
        "ViewContentModelViolation",
      ],
      [
        "p0_6_option_child_strong",
        `module Neg.OptStrong
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Interactive } = {
  select(aria_label: "Pick") {
    option(value: "a") { strong() { "invalid" } }
  }
}
`,
        "ViewContentModelViolation",
      ],
      [
        "p0_6_select_child_div",
        `module Neg.SelDiv
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Interactive } = {
  select(aria_label: "Pick") {
    div() { "nope" }
  }
}
`,
        "ViewContentModelViolation",
      ],
      [
        "p0_6_select_child_span",
        `module Neg.SelSpan
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Interactive } = {
  select(aria_label: "Pick") {
    span() { "nope" }
  }
}
`,
        "ViewContentModelViolation",
      ],
      [
        "p0_6_select_bare_text",
        `module Neg.SelText
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Interactive } = {
  select(aria_label: "Pick") { "bare text" }
}
`,
        "ViewContentModelViolation",
      ],
      [
        "p0_6_optgroup_nested",
        `module Neg.OptGroupNest
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Interactive } = {
  select(aria_label: "Pick") {
    optgroup(label: "A") {
      optgroup(label: "B") {
        option(value: "x") { "X" }
      }
    }
  }
}
`,
        "ViewContentModelViolation",
      ],
      [
        "p0_6_summary_outside_details",
        `module Neg.SummaryOut
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Interactive } = {
  div() { summary() { "orphan" } }
}
`,
        "ViewContentModelViolation",
      ],
      [
        "p0_6_legend_outside_fieldset",
        `module Neg.LegendOut
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing } = {
  div() { legend() { "orphan" } }
}
`,
        "ViewContentModelViolation",
      ],
      [
        "p0_6_picture_child_div",
        `module Neg.PictureDiv
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Embedded } = {
  picture() { div() { "bad" } }
}
`,
        "ViewContentModelViolation",
      ],

      // Typoed & unknown attributes + invalid attribute values
      [
        "p0_6_typo_clas",
        `module Neg.TypoClas
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow } = {
  div(clas: "x") { "hi" }
}
`,
        "UnknownHtmlAttribute",
      ],
      [
        "p0_6_typo_disbled",
        `module Neg.TypoDisbled
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Interactive } = {
  button(kind: Button, disbled: true) { "hi" }
}
`,
        "UnknownHtmlAttribute",
      ],
      [
        "p0_6_typo_aria_labl",
        `module Neg.TypoAria
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow } = {
  div(aria_labl: "x") { "hi" }
}
`,
        "UnknownHtmlAttribute",
      ],
      [
        "p0_6_form_action_raw_text",
        `module Neg.FormActText
level L1
realm shared
pub type M = | Go
pub view v(u: Text) -> View(M) content { Flow, Form } = {
  form(action: u) { "x" }
}
`,
        "ViewXssForbidden",
      ],
      [
        "p0_6_form_method_delete",
        `module Neg.FormMethodDel
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Form } = {
  form(method: "DELETE") { "x" }
}
`,
        "InvalidHtmlAttributeValue",
      ],
      [
        "p0_6_aria_live_invalid",
        `module Neg.AriaLiveBad
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow } = {
  div(aria_live: "loud") { "x" }
}
`,
        "InvalidHtmlAttributeValue",
      ],
      [
        "p0_6_aria_live_dynamic",
        `module Neg.AriaLiveDyn
level L1
realm shared
pub type M = | Go
pub view v(s: Text) -> View(M) content { Flow } = {
  div(aria_live: s) { "x" }
}
`,
        "TypeMismatch",
      ],
      [
        "p0_6_dialog_closedby_invalid",
        `module Neg.DialogClosedBy
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow } = {
  dialog(closedby: "always") { "x" }
}
`,
        "InvalidHtmlAttributeValue",
      ],
      [
        "p0_6_popover_invalid",
        `module Neg.PopoverBad
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow } = {
  div(popover: "invalid") { "x" }
}
`,
        "InvalidHtmlAttributeValue",
      ],
      [
        "p0_6_popovertargetaction_invalid",
        `module Neg.PopoverActBad
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Interactive } = {
  button(kind: Button, popovertargetaction: "explode") { "x" }
}
`,
        "InvalidHtmlAttributeValue",
      ],
      [
        "p0_6_commandfor_unknown_id",
        `module Neg.CmdForMissing
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Interactive } = {
  div() {
    button(kind: Button, commandfor: "nonexistent-dlg", command: "show-modal") { "Open" }
    dialog(id: "actual-dlg") { "Hi" }
  }
}
`,
        "UnknownCommandTarget",
      ],
      [
        "p0_6_command_invalid_name",
        `module Neg.CmdBadName
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Interactive } = {
  div() {
    button(kind: Button, commandfor: "dlg", command: "launch-missiles") { "Open" }
    dialog(id: "dlg") { "Hi" }
  }
}
`,
        "InvalidHtmlAttributeValue",
      ],
      [
        "p0_6_canvas_neg_width",
        `module Neg.CanvasNeg
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Embedded } = {
  canvas(width: -10, height: 100)
}
`,
        "InvalidHtmlAttributeValue",
      ],
      [
        "p0_6_style_vars_raw_string",
        `module Neg.StyleVarsStr
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow } = {
  div(style_vars: "color:red") { "x" }
}
`,
        "ViewXssForbidden",
      ],

      // Closed SVG subset bans & content model
      [
        "p0_6_svg_foreign_object",
        `module Neg.SvgForeignObj
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Embedded } = {
  svg(viewBox: "0 0 10 10") {
    foreignObject() { div() { "xss" } }
  }
}
`,
        "ViewXssForbidden",
      ],
      [
        "p0_6_svg_script",
        `module Neg.SvgScript
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Embedded } = {
  svg(viewBox: "0 0 10 10") {
    script() { "alert(1)" }
  }
}
`,
        "ViewXssForbidden",
      ],
      [
        "p0_6_svg_style",
        `module Neg.SvgStyle
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Embedded } = {
  svg(viewBox: "0 0 10 10") {
    style() { "body{}" }
  }
}
`,
        "ViewXssForbidden",
      ],
      [
        "p0_6_svg_animate",
        `module Neg.SvgAnimate
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Embedded } = {
  svg(viewBox: "0 0 10 10") {
    animate()
  }
}
`,
        "ViewXssForbidden",
      ],
      [
        "p0_6_svg_external_href",
        `module Neg.SvgHref
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Embedded } = {
  svg(viewBox: "0 0 10 10", href: Url.parse_literal("https://evil.example/a.svg"))
}
`,
        "ViewXssForbidden",
      ],
      [
        "p0_6_svg_xlink_href",
        `module Neg.SvgXlinkHref
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Embedded } = {
  svg(viewBox: "0 0 10 10") {
    path(d: "M0 0", xlink_href: "https://evil.example/a.svg")
  }
}
`,
        "ViewXssForbidden",
      ],
      [
        "p0_6_svg_html_child_div",
        `module Neg.SvgDiv
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Embedded } = {
  svg(viewBox: "0 0 10 10") {
    div() { "nope" }
  }
}
`,
        "ViewContentModelViolation",
      ],
      [
        "p0_6_html_child_svg_path",
        `module Neg.DivPath
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Embedded } = {
  div() {
    path(d: "M0 0")
  }
}
`,
        "ViewContentModelViolation",
      ],
      [
        "p0_6_svg_typo_attr",
        `module Neg.SvgTypo
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Embedded } = {
  svg(viewBox: "0 0 10 10") {
    path(d: "M0 0", clas: "x")
  }
}
`,
        "UnknownHtmlAttribute",
      ],

      // Accessible labels on form controls
      [
        "p0_6_form_unlabelled_input",
        `module Neg.FormUnlabelledInput
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Interactive, Form } = {
  form() {
    input(kind: "email")
  }
}
`,
        "MissingInputLabel",
      ],
      [
        "p0_6_form_unlabelled_textarea",
        `module Neg.FormUnlabelledTa
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Interactive, Form } = {
  form() {
    textarea() { "notes" }
  }
}
`,
        "MissingInputLabel",
      ],
      [
        "p0_6_unlabelled_select",
        `module Neg.UnlabelledSelect
level L1
realm shared
pub type M = | Go
pub view v() -> View(M) content { Flow, Phrasing, Interactive } = {
  select() {
    option(value: "a") { "A" }
  }
}
`,
        "MissingInputLabel",
      ],
    ];

    for (const [name, src, expectedSub] of negCases) {
      const r = runBin(bin, ["__diff-typecheck", "--stdin"], src);
      const j = JSON.parse(r.stdout) as { ok: boolean; diagnostics: Array<{ code: string; message: string }> };
      check(!j.ok, `neg case ${name} unexpectedly passed typecheck`);
      const codes = j.diagnostics.map((d) => d.code);
      check(!codes.some((c) => isSyntaxDiag(c)), `neg case ${name} hit syntax error: ${JSON.stringify(j.diagnostics)}`);
      check(
        codes.some((c) => c.includes(expectedSub)),
        `neg case ${name} expected '${expectedSub}', got ${JSON.stringify(j.diagnostics)}`,
      );
    }
    console.log(`  [§1] HTML5/SVG negative rejections (${negCases.length}/${negCases.length}): OK`);

    // =========================================================================
    // §2 Full Positive End-to-End Build + SSR + SVG createElementNS + Events
    // =========================================================================
    {
      const proj = mkTmp("taut_g0_html_reg_");
      const outDir = join(proj, "out");
      const src = `module RegistryShowcase
level L1
realm shared

pub type Route = | Checkout | Receipt

pub type Msg =
  | Sent
  | EmailChanged(Text)
  | Keyed(Text)
  | Focused
  | Blurred
  | DialogClosed
  | DialogCancelled
  | Toggled
  | PointerDown
  | PointerMove
  | PointerUp
  | PointerCancel

pub view full_showcase(title_txt: Text) -> View(Msg) content { Flow, Phrasing, Interactive, Form, Label, Embedded } = {
  div(id: "root", aria_live: "polite", data_test_id: "showcase") {
    table() {
      caption() { "Orders" }
      colgroup() {
        col(span: 1)
      }
      thead() {
        tr() { th(scope: "col") { "Item" } }
      }
      tbody() {
        tr() { td() { "Widget" } }
      }
      tfoot() {
        tr() { td() { "Total" } }
      }
    }

    form(action: Url.parse_literal("/checkout"), method: "POST", on_submit: Sent) {
      fieldset() {
        legend() { "Contact" }
        input(kind: "hidden", name: "csrf", value: "tok")
        label(html_for: "email-field") { "Email" }
        input(
          id: "email-field",
          kind: "email",
          on_change: EmailChanged,
          on_keydown: Keyed,
          on_keyup: Keyed,
          on_focus: Focused,
          on_blur: Blurred,
        )
        label() {
          "Notes"
          textarea() {
            text("draft")
          }
        }
        select(aria_label: "Plan") {
          optgroup(label: "Paid") {
            option(value: "pro") { "Pro" }
          }
          hr()
          option(value: "free") { "Free" }
        }
        button(kind: Submit) { "Pay" }
      }
    }

    form(action: Route.Checkout, method: "GET", on_submit: Sent) {
      button(kind: Submit) { "Route Submit" }
    }

    dialog(id: "confirm-dlg", open: true, closedby: "any", on_close: DialogClosed, on_cancel: DialogCancelled) {
      p() { "Confirm?" }
    }
    button(kind: Button, commandfor: "confirm-dlg", command: "show-modal") { "Open Confirm" }

    div(id: "help-tip", popover: "auto") { "Helpful info" }
    button(kind: Button, popovertarget: "help-tip", popovertargetaction: "toggle") { "Toggle Tip" }

    details(open: true, on_toggle: Toggled) {
      summary() { "More info" }
      p() { "Expanded body" }
    }

    canvas(
      width: 320,
      height: 180,
      on_pointer_down: PointerDown,
      on_pointer_move: PointerMove,
      on_pointer_up: PointerUp,
      on_pointer_cancel: PointerCancel,
    )

    progress(value: 50, max: 100) { "50%" }
    meter(value: 7, min: 0, max: 10, low: 3, high: 8, optimum: 9) { "7/10" }
    time(datetime: "2026-12-28") { "Dec 28" }

    picture() {
      source(src: Url.parse_literal("https://cdn.example.com/a.webp"), kind: "image/webp")
      img(alt: Description("Photo"), src: Url.parse_literal("https://cdn.example.com/a.png"), width: 400, height: 300)
    }
    video(controls: true, width: 640, height: 360) {
      source(src: Url.parse_literal("https://cdn.example.com/v.mp4"), kind: "video/mp4")
    }
    audio(controls: true) {
      source(src: Url.parse_literal("https://cdn.example.com/a.mp3"), kind: "audio/mpeg")
    }

    svg(viewBox: "0 0 100 100", width: 100, height: 100, role: "img", aria_label: "Chart") {
      title() { "Sales Chart" }
      g(transform: "translate(5,5)") {
        path(d: "M0 0 L10 10", stroke: "#000", stroke_width: 2)
        rect(x: 1, y: 2, width: 30, height: 20, fill: "#eee")
        circle(cx: 50, cy: 50, r: 10, fill: "#f00")
        line(x1: 0, y1: 0, x2: 10, y2: 10, stroke: "#333")
        polyline(points: "0,0 10,10")
        polygon(points: "0,0 10,0 5,10")
        text(x: 10, y: 20) {
          text(title_txt)
        }
      }
    }
  }
}
`;
      writeProjFile(proj, "src/RegistryShowcase.tt", src);
      const bc = runBin(bin, ["build", "--js", proj, "--out", outDir]);
      check(bc.status === 0, `RegistryShowcase build failed: ${bc.stdout}\n${bc.stderr}`);

      const mod = await import(pathToFileURL(join(outDir, "RegistryShowcase.mjs")).href);
      const ui = await import(pathToFileURL(join(outDir, "_taut_ui.mjs")).href);

      const vnode = mod.full_showcase("Revenue");
      const html = ui.renderToHtmlString(vnode) as string;

      // Verify clean HTML5 + SVG SSR output
      check(html.includes('aria-live="polite"'), `SSR missing aria-live="polite": ${html}`);
      check(html.includes('data-test-id="showcase"'), `SSR missing data-test-id: ${html}`);
      check(html.includes("<caption>Orders</caption>"), `SSR missing caption: ${html}`);
      check(html.includes("<tfoot><tr><td>Total</td></tr></tfoot>"), `SSR missing tfoot: ${html}`);
      check(html.includes('<form action="/checkout" method="POST">'), `SSR missing form action/method: ${html}`);
      check(html.includes('<label for="email-field">Email</label>'), `SSR missing label for: ${html}`);
      check(html.includes('<input id="email-field" type="email">'), `SSR missing input type="email": ${html}`);
      check(html.includes('<dialog id="confirm-dlg" open closedby="any">'), `SSR missing dialog attrs: ${html}`);
      check(html.includes('commandfor="confirm-dlg" command="show-modal"'), `SSR missing invoker command attrs: ${html}`);
      check(html.includes('popover="auto"'), `SSR missing popover: ${html}`);
      check(html.includes('popovertarget="help-tip" popovertargetaction="toggle"'), `SSR missing popovertarget: ${html}`);
      check(html.includes("<details open><summary>More info</summary>"), `SSR missing details/summary: ${html}`);
      check(html.includes('<canvas width="320" height="180"></canvas>'), `SSR missing canvas: ${html}`);
      check(html.includes('<progress value="50" max="100">50%</progress>'), `SSR missing progress: ${html}`);
      check(html.includes('<meter value="7" min="0" max="10" low="3" high="8" optimum="9">7/10</meter>'), `SSR missing meter: ${html}`);
      check(html.includes('<time datetime="2026-12-28">Dec 28</time>'), `SSR missing time: ${html}`);
      check(html.includes('<picture><source src="https://cdn.example.com/a.webp" type="image/webp"><img'), `SSR missing picture/source: ${html}`);
      check(html.includes('<svg viewBox="0 0 100 100"'), `SSR missing svg viewBox: ${html}`);
      check(html.includes('stroke-width="2"'), `SSR missing hyphenated stroke-width: ${html}`);
      check(html.includes('<text x="10" y="20">Revenue</text>'), `SSR missing svg text: ${html}`);
      check(!html.includes(' ns="'), `SSR must not emit bogus ns= HTML attribute: ${html}`);

      // Verify SVG namespace metadata for `createElementNS("http://www.w3.org/2000/svg", ...)`
      const svgTagsSeen: string[] = [];
      const htmlTagsSeen: string[] = [];
      const mockDoc = {
        createElementNS(ns: string, tag: string) {
          assert(ns === "http://www.w3.org/2000/svg", `Unexpected NS ${ns} for ${tag}`);
          svgTagsSeen.push(tag);
          return { ns, tag, children: [] as unknown[] };
        },
        createElement(tag: string) {
          htmlTagsSeen.push(tag);
          return { ns: null, tag, children: [] as unknown[] };
        },
      };
      const mountVNode = (n: any): any => {
        if (!n || typeof n !== "object" || n._k !== "H") return null;
        const el = n.ns ? mockDoc.createElementNS(n.ns, n.tag) : mockDoc.createElement(n.tag);
        for (const ch of n.children ?? []) {
          const m = mountVNode(ch);
          if (m) el.children.push(m);
        }
        return el;
      };
      mountVNode(vnode);
      for (const expectedSvg of ["svg", "title", "g", "path", "rect", "circle", "line", "polyline", "polygon", "text"]) {
        check(svgTagsSeen.includes(expectedSvg), `SVG tag <${expectedSvg}> must carry SVG namespace metadata for createElementNS`);
      }
      check(htmlTagsSeen.includes("div") && htmlTagsSeen.includes("table") && htmlTagsSeen.includes("dialog"), "HTML tags must use createElement");

      // Verify runtime event dispatch (pointer events, form payload-less on_submit, keydown/keyup)
      const dispatched: unknown[] = [];
      const grabR = { Fragment: Symbol("F"), createElement: (t: unknown, p: Record<string, unknown>, ...c: unknown[]) => ({ t, p, c }) };
      const rTree = ui.renderToReact(vnode, (m: unknown) => dispatched.push(m), grabR) as any;
      const findByTag = (node: any, tag: string): any[] => {
        if (!node || typeof node !== "object") return [];
        const out: any[] = node.t === tag ? [node] : [];
        for (const c of node.c ?? []) out.push(...findByTag(c, tag));
        return out;
      };
      const forms = findByTag(rTree, "form");
      check(forms.length === 2, `expected 2 forms, got ${forms.length}`);
      let preventCalled = false;
      forms[0].p.onSubmit({ preventDefault: () => { preventCalled = true; } });
      check(preventCalled, "form on_submit must call preventDefault()");

      const canvases = findByTag(rTree, "canvas");
      check(canvases.length === 1, `expected 1 canvas, got ${canvases.length}`);
      canvases[0].p.onPointerDown({});
      canvases[0].p.onPointerMove({});
      canvases[0].p.onPointerUp({});
      canvases[0].p.onPointerCancel({});

      const emailInputs = findByTag(rTree, "input").filter((n: any) => n.p.id === "email-field");
      check(emailInputs.length === 1, "expected email-field input");
      emailInputs[0].p.onKeydown({ key: "Enter" });
      emailInputs[0].p.onKeyup({ key: "Escape" });
      emailInputs[0].p.onFocus({});
      emailInputs[0].p.onBlur({});

      const tags = dispatched.map((m: any) => (typeof m === "string" ? m : `${m.tag}:${m.value ?? ""}`));
      check(
        JSON.stringify(tags) ===
          JSON.stringify([
            "Sent:",
            "PointerDown:",
            "PointerMove:",
            "PointerUp:",
            "PointerCancel:",
            "Keyed:Enter",
            "Keyed:Escape",
            "Focused:",
            "Blurred:",
          ]),
        `event dispatch mismatch: ${JSON.stringify(tags)}`,
      );

      // Verify `tautc audit --witnesses --json` parity
      const wRes = runBin(bin, ["audit", "--witnesses", "--json", proj]);
      check(wRes.status === 0, `audit --witnesses failed: ${wRes.stdout}\n${wRes.stderr}`);
      const wJson = JSON.parse(wRes.stdout) as {
        views: Array<{ view: string; rows: Array<{ element: string; trigger: string }> }>;
      };
      const rows = wJson.views.find((v) => v.view === "full_showcase")?.rows ?? [];
      check(rows.some((r) => r.element === "form" && r.trigger.includes("on_submit:Sent")), `witness missing form on_submit: ${JSON.stringify(rows)}`);
      check(rows.some((r) => r.element === "button" && r.trigger.includes("commandfor:")), `witness missing commandfor button: ${JSON.stringify(rows)}`);
      check(rows.some((r) => r.element === "button" && r.trigger.includes("popovertarget:")), `witness missing popovertarget button: ${JSON.stringify(rows)}`);
      check(rows.some((r) => r.element === "canvas" && r.trigger.includes("on_pointer_down:PointerDown")), `witness missing canvas pointer events: ${JSON.stringify(rows)}`);
      check(rows.some((r) => r.element === "dialog"), `witness missing dialog: ${JSON.stringify(rows)}`);
      check(rows.some((r) => r.element === "details"), `witness missing details: ${JSON.stringify(rows)}`);
      check(rows.some((r) => r.element === "summary"), `witness missing summary: ${JSON.stringify(rows)}`);
      check(rows.some((r) => r.element === "select"), `witness missing select: ${JSON.stringify(rows)}`);

      // Verify `tautc query --lowered` handles new HTML5 + SVG elements and SVG <text> vs text(...)
      const qRes = runBin(bin, ["query", "--lowered", proj]);
      check(qRes.status === 0, `query --lowered failed: ${qRes.stdout}\n${qRes.stderr}`);
      check(qRes.stdout.includes('Html.el("svg"'), `query --lowered missing svg lowering: ${qRes.stdout}`);
      check(qRes.stdout.includes('Html.el("dialog"'), `query --lowered missing dialog lowering: ${qRes.stdout}`);
      check(qRes.stdout.includes('Html.el("text", { x: 10, y: 20 }, text(title_txt))'), `query --lowered svg <text> vs text(...) mismatch: ${qRes.stdout}`);

      console.log(`  [§2] E2E build, SSR, SVG createElementNS, events, witnesses & --lowered: OK`);
    }

    console.log(`PASS diff_gate0_html_registry (${isBun ? "bun" : "node"}): ${checks} checks`);
  } finally {
    for (const d of tempDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }
}

runSuite().catch((err) => {
  console.error(err);
  process.exit(1);
});
