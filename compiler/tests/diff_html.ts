import { check, parseBin, run, runCases } from "./helpers/harness.ts";
import { build, load, project, type Diagnostic } from "./helpers/ui_project.ts";

const bin = parseBin();

// Every rejected element, attribute and value is one module of one project.
const svg = (body: string, attrs = ""): string => `svg(viewBox: "0 0 10 10"${attrs}) { ${body} }`;
const select = (body: string): string => `select(aria_label: "Pick") { ${body} }`;

const rejected: Record<string, readonly string[]> = {
  // The HTML parser would move or drop these nodes, so hydration would meet another tree.
  ViewContentModelViolation: [
    'table() { tr() { td() { "x" } } }',
    'textarea() { strong() { "x" } }',
    select('option(value: "a") { strong() { "x" } }'),
    select('div() { "x" }'),
    select('"x"'),
    select('optgroup(label: "A") { optgroup(label: "B") { option(value: "x") { "X" } } }'),
    'div() { summary() { "x" } }',
    'div() { legend() { "x" } }',
    'picture() { div() { "x" } }',
    svg('div() { "x" }'),
    'div() { path(d: "M0 0") }',
  ],
  UnknownHtmlAttribute: [
    'div(clas: "x") { "x" }',
    'div(aria_labl: "x") { "x" }',
    svg('path(d: "M0 0", clas: "x")'),
  ],
  InvalidHtmlAttributeValue: [
    'form(method: "DELETE") { "x" }',
    'div(aria_live: "loud") { "x" }',
    'dialog(closedby: "always") { "x" }',
    'div(popover: "invalid") { "x" }',
    'button(kind: Button, popovertargetaction: "explode") { "x" }',
    'div() { button(kind: Button, commandfor: "d", command: "launch") { "x" } dialog(id: "d") { "x" } }',
    "canvas(width: -10, height: 100)",
  ],
  TypeMismatch: ['div(aria_live: t) { "x" }'],
  UnknownCommandTarget: ['div() { button(kind: Button, commandfor: "gone", command: "show-modal") { "x" } dialog(id: "d") { "x" } }'],
  ViewXssForbidden: [
    'form(action: t) { "x" }',
    'div(style_vars: "color:red") { "x" }',
    svg('foreignObject() { div() { "x" } }'),
    svg('script() { "x" }'),
    svg('style() { "x" }'),
    svg("animate()"),
    svg('title() { "x" }', ', href: Url.parse_literal("https://evil.example/a.svg")'),
    svg('path(d: "M0 0", xlink_href: "https://evil.example/a.svg")'),
  ],
  MissingInputLabel: [
    'form() { input(kind: "email") }',
    'form() { textarea() { "x" } }',
    'select() { option(value: "a") { "A" } }',
  ],
};

const views = Object.entries(rejected).flatMap(([code, bodies]) => bodies.map((body) => ({ id: body, code, body })));
const report: { diagnostics: (Diagnostic & { file: string })[] } = JSON.parse(run(bin, ["check", "--json", project(
  Object.fromEntries(views.map(({ body }, i) => [`Bad${i}.tt`, `module Bad${i}
realm shared
pub type M = | Go
pub view v(t: Text) -> View(M) content { Flow, Phrasing, Interactive, Form, Embedded } = {
  ${body}
}
`])),
)]).stdout);
await runCases(views.map((v, i) => ({ ...v, file: `src/Bad${i}.tt` })), ({ code, file }) => {
  const codes = report.diagnostics.filter((d) => d.file === file).map((d) => d.code);
  if (codes.join() !== code) throw new Error(`expected ${code}, got ${codes.join() || "no diagnostics"}`);
});

// One page with every kind of element, compared with HTML written by hand.
const source = `module Page
realm client

import Core.Decimal
import Core.Int

pub domain Usd = Decimal53(2) in 0.00d..=100000.00d

pub type Mode =
  | Editing(Text)
  | Preview

pub struct Row {
  id: Int,
  title: Text,
  picked: Bool,
}

pub struct State {
  hostile: Text,
  link: Text,
  accent: Text,
  price: Usd,
  locked: Bool,
  mode: Mode,
  rows: Array(Row),
}

pub type Msg = | Save | Edit(Text) | Closed

pub view badge(label: Text) -> View(Never) content { Flow, Phrasing } = {
  strong() { text(label) }
}

pub view page(s: State) -> View(Msg) content { Flow, Sectioning, Heading, Phrasing, Interactive, Form, Label, Embedded } = {
  main(id: "page", class: "  a   b ", style_vars: { card_x: s.accent, gap: "8px" }, aria_live: "polite", data_row_id: 7, hidden: s.locked) {
    h1(title: s.hostile) { "Title: " text(s.hostile) }
    badge(label: s.hostile)
    p() { "a" br() "b" }
    hr()
    a(href: Url.parse(s.link)) { "Link" }
    img(src: Url.parse_literal("/logo.png"), alt: Decorative, width: 32, height: 32)
    picture() {
      source(src: Url.parse_literal("https://cdn.example.com/a.webp"), kind: "image/webp")
      img(alt: Description("A \\"cat\\""), src: Url.parse_literal("https://cdn.example.com/a.png"))
    }
    form(action: Url.parse_literal("/submit"), method: "POST", on_submit: Save) {
      fieldset() {
        legend() { "Order" }
        label(html_for: "note") { "Note" }
        textarea(id: "note", value: s.hostile, disabled: s.locked, on_input: Edit)
        label(html_for: "price") { "Price" }
        input(id: "price", default_value: Decimal.to_text(s.price), data_reset_rev: 1, readonly: s.locked, on_input: Edit)
        label(html_for: "secret") { "Password" }
        input(id: "secret", kind: "password", default_value: s.hostile, required: true)
        select(aria_label: "Choice") {
          optgroup(label: "All") {
            for r in s.rows key r.id {
              option(value: Int.to_text(r.id), selected: r.picked) { text(r.title) }
            }
          }
          hr()
          option(value: "x") { "None" }
        }
        button(kind: Submit, disabled: s.locked) { "Send" }
      }
    }
    dialog(id: "info", open: !s.locked, closed_by: "any", on_close: Closed) {
      p() { "Body" }
    }
    button(kind: Button, command_for: "info", command: "show-modal") { "Open" }
    button(kind: Button, popover_target: "tip", popover_target_action: "toggle") { "Hint" }
    div(id: "tip", popover: "auto") { "Tip" }
    details(open: true) {
      summary() { "More" }
      progress(value: 5, max: 10) { "50%" }
      meter(value: 7, min: 0, max: 10, low: 3, high: 8, optimum: 9) { "7" }
      time(datetime: "2026-12-28") { "Dec 28" }
    }
    if s.locked {
      p() { "Locked" }
    } else {
      p() { "Unlocked" }
    }
    match s.mode {
      Editing(draft) => em() { text(draft) },
      Preview => span() { "Preview" },
    }
    table() {
      caption() { "Rows" }
      colgroup() { col(span: 2) }
      thead() { tr() { th(scope: "col", col_span: 2) { "Id" } } }
      tbody() {
        for r in s.rows key r.id {
          tr() {
            td() { text(Int.to_text(r.id)) }
            td() { text(r.title) }
          }
        }
      }
      tfoot() { tr() { td() { "End" } } }
    }
    svg(view_box: "0 0 100 40", width: 100, height: 40, role: "img", aria_label: "Chart") {
      title() { "Chart" }
      g(fill: "none") {
        rect(x: 2, y: 2, width: 96, height: 36, stroke_width: 2)
        circle(cx: 20, cy: 20, r: 8)
        line(x1: 0, y1: 0, x2: 100, y2: 40)
        polyline(points: "0,0 50,20 100,0")
        polygon(points: "10,10 20,30 30,10")
        path(d: "M0 0 L10 10")
        text(x: 10, y: 25) { text(s.hostile) }
      }
    }
  }
}
`;

interface PageState {
  hostile: string;
  link: string;
  accent: string;
  price: string;
  locked: boolean;
  mode: { tag: "Editing"; value: string } | { tag: "Preview" };
  rows: { id: number; title: string; picked: boolean }[];
}

const pageDir = project({ "Page.tt": source });
const { pageSsr } = await load<{ pageSsr(state: PageState): string }>(build(pageDir, "--js"), "Page.mjs");
const state: PageState = {
  hostile: `</textarea></title><script>x</script> & "q" 'a'`,
  link: 'https://e.com/?a=1&b="2"',
  accent: "14px",
  price: "19.99",
  locked: false,
  mode: { tag: "Editing", value: "<i>" },
  rows: [{ id: 1, title: "A & <B>", picked: false }, { id: 2, title: "</option>", picked: true }],
};

/** `<!---->` separates adjacent text and marks a dynamic region, but never inside a textarea, select, table or svg. */
const expected = (locked: boolean): string => {
  const hostile = "&lt;/textarea&gt;&lt;/title&gt;&lt;script&gt;x&lt;/script&gt; &amp; &quot;q&quot; &#39;a&#39;";
  const when = (attr: string): string => locked ? ` ${attr}` : "";
  return [
    `<main id="page" class="a b" style="--card-x:14px;--gap:8px" aria-live="polite" data-row-id="7"${when("hidden")}>`,
    `<h1 title="${hostile}">Title: <!---->${hostile}</h1>`,
    `<strong>${hostile}</strong>`,
    "<p>a<br>b</p><hr>",
    '<a href="https://e.com/?a=1&amp;b=&quot;2&quot;">Link</a>',
    '<img src="/logo.png" alt="" width="32" height="32">',
    '<picture><source src="https://cdn.example.com/a.webp" type="image/webp">',
    '<img alt="A &quot;cat&quot;" src="https://cdn.example.com/a.png"></picture>',
    '<form action="/submit" method="POST"><fieldset><legend>Order</legend>',
    `<label for="note">Note</label><textarea id="note"${when("disabled")}>${hostile}</textarea>`,
    `<label for="price">Price</label><input type="text" inputmode="decimal" id="price" value="19.99"${when("readonly")}>`,
    '<label for="secret">Password</label><input id="secret" type="password" required>',
    '<select aria-label="Choice"><optgroup label="All"><option value="1">A &amp; &lt;B&gt;</option>',
    '<option value="2" selected>&lt;/option&gt;</option></optgroup><hr><option value="x">None</option></select>',
    `<button type="submit"${when("disabled")}>Send</button></fieldset></form>`,
    `<dialog id="info"${locked ? "" : " open"} closedby="any"><p>Body</p></dialog>`,
    '<button type="button" commandfor="info" command="show-modal">Open</button>',
    '<button type="button" popovertarget="tip" popovertargetaction="toggle">Hint</button>',
    '<div id="tip" popover="auto">Tip</div>',
    '<details open><summary>More</summary><progress value="5" max="10">50%</progress>',
    '<meter value="7" min="0" max="10" low="3" high="8" optimum="9">7</meter><time datetime="2026-12-28">Dec 28</time></details>',
    `<p>${locked ? "Locked" : "Unlocked"}</p><!---->`,
    `${locked ? "<span>Preview</span>" : "<em>&lt;i&gt;</em>"}<!---->`,
    '<table><caption>Rows</caption><colgroup><col span="2"></colgroup><thead><tr><th scope="col" colspan="2">Id</th></tr></thead>',
    "<tbody><tr><td>1</td><td>A &amp; &lt;B&gt;</td></tr><tr><td>2</td><td>&lt;/option&gt;</td></tr></tbody>",
    "<tfoot><tr><td>End</td></tr></tfoot></table>",
    '<svg viewBox="0 0 100 40" width="100" height="40" role="img" aria-label="Chart"><title>Chart</title><g fill="none">',
    '<rect x="2" y="2" width="96" height="36" stroke-width="2"></rect><circle cx="20" cy="20" r="8"></circle>',
    '<line x1="0" y1="0" x2="100" y2="40"></line><polyline points="0,0 50,20 100,0"></polyline>',
    '<polygon points="10,10 20,30 30,10"></polygon><path d="M0 0 L10 10"></path>',
    `<text x="10" y="25">${hostile}</text></g></svg></main>`,
  ].join("");
};

function sameHtml(actual: string, wanted: string): void {
  let at = 0;
  while (at < wanted.length && actual[at] === wanted[at]) at++;
  if (actual !== wanted) throw new Error(`differs at ${at}: ${actual.slice(at - 40, at + 80)}\n  expected ${wanted.slice(at - 40, at + 80)}`);
}

await runCases([
  { id: "server HTML", state, html: expected(false) },
  { id: "server HTML of the other branches", state: { ...state, locked: true, mode: { tag: "Preview" as const } }, html: expected(true) },
  {
    id: "a style value may not start a declaration",
    state: { ...state, accent: "1px; background: url(//evil)" },
    html: expected(false).replace("--card-x:14px;", ""),
  },
], (c) => sameHtml(pageSsr(c.state), c.html));

let trap: unknown;
try {
  pageSsr({ ...state, link: "java\nscript:alert(1)" });
} catch (e) {
  trap = e;
}
check(trap instanceof Error && "tag" in trap && trap.tag === "UnsafeUrl", `a script URL must trap, got ${String(trap)}`);

// Reviewers see controls that act without a message.
const audit: { views: { view: string; rows: { element: string; trigger: string }[] }[] } =
  JSON.parse(run(bin, ["audit", "--witnesses", "--json", pageDir]).stdout);
const triggers = audit.views.find((v) => v.view === "page")?.rows.map((r) => `${r.element} ${r.trigger}`).join("\n") ?? "";
for (const wanted of [/^form .*on_submit:Save/m, /^button .*commandfor:/m, /^button .*popovertarget:/m]) {
  check(wanted.test(triggers), `audit --witnesses misses ${wanted}:\n${triggers}`);
}

// What the build and `query --cost` say about each region and route decides hydration and caching.
const regionDir = project({
  "Regions.tt": `module Regions
realm client

import Core.Int

pub struct State { count: Int, label: Text, unused: Bool }
pub type UiMsg = | Inc | Stroke(Int) | Pick(Text)
pub type ServerMsg = | Failed(Text)

pub foreign element "color-picker" as ColorPicker {
  attr value: Text,
  event "change": Text,
}

pub foreign surface Canvas {
  snapshot: Int,
  msg: UiMsg,
}

pub fn init() -> (State, Array(Never)) = (State { count: 0, label: "hi", unused: false }, [])
pub fn on_ui(s: State, m: UiMsg) -> (State, Array(Never)) = (s, [])
pub fn on_server(s: State, m: ServerMsg) -> (State, Array(Never)) = (s, [])
pub fn on_defect(e: Text) -> ServerMsg = Failed(e)

pub view banner() -> View(Never) content { Flow, Heading } = {
  h1() { "Static" }
}

pub view counter(s: State) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  button(kind: Button, on_click: UiMsg.Inc) { text(Int.to_text(s.count)) }
}

pub view drawing(s: State) -> View(UiMsg) content { Flow, Embedded } = {
  div() { Canvas(snapshot: s.count, width: 300, height: 150) }
}

pub view page_with_drawing(s: State) -> View(UiMsg) content { Flow, Sectioning, Embedded } = {
  section() { drawing(s: s) }
}

pub view picker(s: State) -> View(UiMsg) content { Flow } = {
  div() { ColorPicker(value: s.label, on_change: UiMsg.Pick) }
}

pub machine CounterMachine {
  state: State,
  ui_msg: UiMsg,
  server_msg: ServerMsg,
  cmd: Never,
  init: init,
  on_ui: on_ui,
  on_server: on_server,
}

pub export app CounterApp {
  machine: CounterMachine,
  view: counter,
  on_defect: on_defect,
}
`,
  "Auth.tt": `module Auth
realm shared

pub error AuthErr = | Unauthorized
pub struct Customer { id: Text }
pub auth CustomerAuth -> Customer fails AuthErr
`,
  "Routes.tt": `module Routes
realm server

import Auth

pub cap PublicRead {}
pub cap OrdersDb {}

pub remote fn catalog() -> Int uses { Async, PublicRead } http GET "/api/catalog" auth public = 1
pub remote fn pure() -> Int uses {} http GET "/api/pure" auth public = 2
pub remote fn post() -> Int uses { Async, PublicRead } http POST "/api/catalog" auth public = 3
pub remote fn write() -> Int uses { Async, Write } http POST "/api/write" auth public = 4
pub remote fn orders() -> Int uses { Async, OrdersDb } http GET "/api/orders" auth public = 5
pub remote fn account(c: Auth.Customer) -> Int
  fails { Auth.AuthErr }
  uses { Async, PublicRead }
  http GET "/api/account"
  auth Auth.CustomerAuth
  status { Auth.AuthErr: 401 }
= 6
`,
});

interface Region { regionKind: "static" | "resumable" | "eager"; eventReachable: boolean; zeroJsEligible: boolean }
interface BuiltRegion extends Region { reason: string; observedFields: string[] }
interface QueriedRegion extends Region { view: string; ssrReason: string }
interface RegionMeta { views: Record<string, BuiltRegion>; apps: Record<string, { regionKind: string; view: string }> }
interface RouteMeta { routes: Record<string, { publicCacheable: boolean }> }

const regionOut = build(regionDir, "--js");
const { __tautSsrMeta: regions } = await load<{ __tautSsrMeta: RegionMeta }>(regionOut, "Regions.mjs");
const { __tautSsrMeta: routes } = await load<{ __tautSsrMeta: RouteMeta }>(regionOut, "Routes.mjs");
const cost = <T>(module: string): T => JSON.parse(run(bin, ["query", module, "--cost", "--json", regionDir]).stdout);
const queriedRegions = cost<{ regions: QueriedRegion[] }>("Regions").regions;
const queriedRoutes = cost<{ routes: { fn: string; publicCacheable: boolean }[] }>("Routes").routes;

const surface = "eager: retains foreign surface Canvas";
await runCases([
  { id: "banner", kind: "static", events: false },
  { id: "counter", kind: "resumable", events: true },
  { id: "drawing", kind: "eager", events: true, reason: surface },
  { id: "picker", kind: "eager", events: true, reason: "eager: retains foreign element ColorPicker" },
], (c) => {
  const built = regions.views[c.id];
  const queried = queriedRegions.find((r) => r.view === c.id);
  for (const [r, reason] of [[built, built?.reason], [queried, queried?.ssrReason]] as const) {
    const ok = r?.regionKind === c.kind && r.eventReachable === c.events && r.zeroJsEligible === !c.events;
    if (!ok || (c.reason && reason !== c.reason)) throw new Error(JSON.stringify(r));
  }
});
check(regions.views.page_with_drawing?.reason === surface, "a view is eager when a view inside it is");
check(regions.views.counter?.observedFields.join() === "count", "a region observes the fields it reads");
check(regions.apps.CounterApp?.view === "counter" && regions.apps.CounterApp.regionKind === "resumable", "an app has the region kind of its view");

await runCases([
  { id: "catalog", cacheable: true },
  { id: "pure", cacheable: true },
  { id: "post", cacheable: false },
  { id: "write", cacheable: false },
  { id: "orders", cacheable: false },
  { id: "account", cacheable: false },
], (c) => {
  const queried = queriedRoutes.find((r) => r.fn === c.id)?.publicCacheable;
  if (routes.routes[c.id]?.publicCacheable !== c.cacheable || queried !== c.cacheable) throw new Error(`expected cacheable ${c.cacheable}, query says ${queried}`);
});
