/**
 * One view covering every DOM shape the compiler lowers, driven by a seeded trace of 400 messages.
 * After each message three renderings must equal the DOM an independent renderer builds from the VNode tree:
 * the `--spa --opt` app, the block-DOM of the plain build, and (every tenth step) its SSR HTML parsed by
 * Chromium and then hydrated.
 */
import { check } from "./helpers/harness.ts";
import { build, project, withPage } from "./helpers/ui_project.ts";

const SOURCE = `module App.Main
realm client

import Core.Array
import Core.Decimal
import Core.Int
import Core.Option

pub struct Row { id: Int, label: Text, active: Bool }
pub struct Key { group: Int, name: Text }
pub struct Entry { key: Key, label: Text }
pub type Mode = | Idle | Active(Text) | Alert { code: Int, urgent: Bool }
pub type Tab = | Home | Nested | List | Fragment | Detail(Int, Text) | Plain

pub struct State {
  step: Int,
  mode: Mode,
  tab: Tab,
  flag: Bool,
  locked: Bool,
  title: Text,
  query: Text,
  draft: Text,
  draft_rev: Int,
  price: Decimal53(2),
  rows: Array(Row),
  entries: Array(Entry),
  selected: Int,
}

pub type UiMsg =
  | SetStep(Int)
  | SetMode(Mode)
  | SetTab(Tab)
  | SetFlag(Bool)
  | SetLocked(Bool)
  | SetTitle(Text)
  | SetQuery(Text)
  | SetDraft(Text)
  | SetPrice(Decimal53(2))
  | SetRows(Array(Row))
  | SetEntries(Array(Entry))
  | Select(Int)
  | Submit

fn init_state() -> (State, Array(Never)) = (
  State {
    step: 0,
    mode: Mode.Idle,
    tab: Tab.Home,
    flag: true,
    locked: false,
    title: "",
    query: "",
    draft: "",
    draft_rev: 0,
    price: 0.00d,
    rows: [],
    entries: [],
    selected: 0,
  },
  [],
)

fn on_ui(s: State, msg: UiMsg) -> (State, Array(Never)) = match msg {
  UiMsg.SetStep(v) => (State { ..s, step: v }, []),
  UiMsg.SetMode(v) => (State { ..s, mode: v }, []),
  UiMsg.SetTab(v) => (State { ..s, tab: v }, []),
  UiMsg.SetFlag(v) => (State { ..s, flag: v }, []),
  UiMsg.SetLocked(v) => (State { ..s, locked: v }, []),
  UiMsg.SetTitle(v) => (State { ..s, title: v }, []),
  UiMsg.SetQuery(v) => (State { ..s, query: v }, []),
  UiMsg.SetDraft(v) => (State { ..s, draft: v, draft_rev: s.draft_rev + 1 }, []),
  UiMsg.SetPrice(v) => (State { ..s, price: v }, []),
  UiMsg.SetRows(v) => (State { ..s, rows: v }, []),
  UiMsg.SetEntries(v) => (State { ..s, entries: v }, []),
  UiMsg.Select(v) => (State { ..s, selected: v }, []),
  UiMsg.Submit => (State { ..s, step: s.step + 1 }, []),
}

fn on_server(s: State, _m: Never) -> (State, Array(Never)) = (s, [])
fn on_defect(_e: Text) -> Never = unreachable

view texts(s: State) -> View(UiMsg) content { Flow, Phrasing } = {
  p(class: "texts") {
    "</script><!-- "
    text(s.title)
    ""
    text(s.query)
    "   "
    if s.flag { text(s.title) } else { "" }
    text(Int.to_text(s.step))
    "--> A < B & \\"C\\""
  }
}

view table_view(s: State) -> View(UiMsg) content { Flow, Interactive } = {
  table(class: if s.flag { "on" } else { "off" }) {
    caption() { "Rows of " text(s.title) }
    colgroup() { col(span: 1) col(span: 2) }
    thead() { tr() { th(scope: "col") { "Label" } th(scope: "col", col_span: 2) { text(s.title) } } }
    tbody() {
      for row in s.rows key row.id {
        tr(class: if row.id == s.selected { "row sel" } else { "row" }, data_id: Int.to_text(row.id)) {
          td() { text(row.label) if row.active { strong() { " on" } } else { em() { text(row.label) } } }
          td(col_span: 2) {
            button(kind: Button, class: "pick", disabled: s.locked, on_click: UiMsg.Select(row.id)) { "Pick" }
          }
        }
      }
    }
    tfoot() { tr() { td(col_span: 3) { text(Decimal.to_text(s.price)) } } }
  }
}

view structural_keys(s: State) -> View(UiMsg) content { Flow } = {
  ol(class: "entries") {
    for e in s.entries key e.key { li(data_name: e.key.name) { text(e.label) } }
  }
}

view form_view(s: State) -> View(UiMsg) content { Flow, Form, Phrasing, Interactive, Label } = {
  form(on_submit: UiMsg.Submit) {
    fieldset(disabled: s.locked) {
      legend() { "Edit " text(s.title) }
      input(kind: "text", aria_label: "Draft", default_value: s.draft, data_reset_rev: s.draft_rev, read_only: s.locked)
      input(id: "query", kind: "text", aria_label: "Query", value: s.query, on_input: UiMsg.SetQuery)
      input(kind: "text", aria_label: "Price", input_mode: "decimal", value: Decimal.to_text(s.price))
      input(kind: "checkbox", aria_label: "Flag", checked: s.flag, on_checked_change: UiMsg.SetFlag)
      textarea(aria_label: "Model", rows: 2, value: s.query, on_input: UiMsg.SetQuery)
      textarea(aria_label: "Body", rows: 2, read_only: s.locked) { text(s.title) }
      select(aria_label: "Plan") {
        optgroup(label: "Paid <A> & Co") { option(value: "pro", selected: s.flag) { text(s.title) } }
        hr()
        option(value: "free", selected: !s.flag, disabled: s.locked) { "Free" }
      }
      progress(value: s.step, max: 1000) { text(Int.to_text(s.step)) }
      meter(value: 4, min: 0, max: 10, low: 3, high: 8, optimum: 9) { "4/10" }
      button(kind: Submit) { "Save" }
    }
  }
}

view svg_view(s: State) -> View(UiMsg) content { Flow, Phrasing, Embedded } = {
  svg(view_box: "0 0 160 100", width: 160, height: 100, class: if s.flag { "hi" } else { "lo" }) {
    title() { text(s.title) }
    g(transform: if s.flag { "translate(4,4)" } else { "translate(9,9)" }) {
      rect(x: 2, y: 4, width: 20 + s.step % 40, height: 18, fill: if s.flag { "#111" } else { "#222" })
      circle(cx: 80, cy: 40, r: 8, fill: "none", stroke: "#333", stroke_width: 2)
      path(d: if s.locked { "M4 50 L80 20" } else { "M4 20 L80 50" }, fill: "none")
      polyline(points: "10,80 50,60 90,80", fill: "none")
      text(x: 8, y: 82) { text(s.title) }
    }
  }
}

view media(s: State) -> View(UiMsg) content { Flow, Phrasing, Interactive, Embedded } = {
  div(aria_live: "polite", hidden: s.locked, style_vars: { opacity: if s.locked { "0.5" } else { "1" } }) {
    picture() {
      source(src: Url.parse_literal("https://cdn.example.com/p.webp"), kind: "image/webp")
      img(alt: Description(s.title), src: Url.parse_literal("https://cdn.example.com/p.png"), width: 64, height: 48)
    }
    img(alt: Decorative, src: Url.parse_literal("https://cdn.example.com/d.png"), width: 32, height: 32)
    dl() { dt() { "Code" br() } dd() { pre() { code() { text(s.title) } } } }
    dialog(id: "dlg", open: s.flag, closedby: "any") { text(s.title) }
    button(kind: Button, commandfor: "dlg", command: "show-modal") { "Open" }
    div(id: "pop", popover: "auto") { text(s.title) }
    button(kind: Button, popovertarget: "pop", popovertargetaction: "toggle") { "Toggle" }
    details(open: s.locked) { summary() { "More" } time(datetime: "2026-01-01") { text(s.title) } }
  }
}

view mode_view(s: State) -> View(UiMsg) content { Flow, Phrasing } = {
  match s.mode {
    Mode.Idle => { if s.flag { span() { text(s.title) } } else { em() { "quiet" } } },
    Mode.Active(tag) => { span() { "Active: " text(tag) } text(s.title) },
    Mode.Alert { code, urgent } => {
      if urgent { strong(class: if s.flag { "red" } else { "amber" }) { text(Int.to_text(code)) } } else { () }
    },
  }
}

view pair(s: State) -> View(UiMsg) content { Flow, Phrasing } = {
  span() { text(s.title) }
  text(Int.to_text(s.step))
}

view slot(s: State) -> View(UiMsg) content { Flow, Phrasing } = {
  match s.tab {
    Tab.Home => pair(s: s),
    Tab.Nested => match s.mode {
      Mode.Idle => mode_view(s: s),
      Mode.Active(tag) => if s.flag { pair(s: s) } else { text(tag) },
      Mode.Alert { code, .. } => strong() { text(Int.to_text(code)) },
    },
    Tab.List => { for row in s.rows key row.id { if row.active { mode_view(s: s) } else { em() { text(row.label) } } } },
    Tab.Fragment => { strong() { "head" } pair(s: s) mode_view(s: s) strong() { text(s.title) } },
    Tab.Detail(id, label) => { span(data_id: Int.to_text(id)) { text(label) } },
    Tab.Plain => text(s.title),
  }
}

-- Child views that get values made on the spot: the app keeps those until what they are made from changes.
pub struct Look { on: Bool, at: Int }
pub struct Bar { id: Int, name: Text, is_on: Bool }
pub struct Board { title: Text, bars: Array(Bar), mode: Mode }

fn bar_of(row: Row, at: Int) -> Bar = Bar { id: row.id, name: row.label, is_on: row.id == at }
fn board(s: State, at: Int) -> Board = Board { title: s.title, bars: Array.map(s.rows, fn(row) => bar_of(row: row, at: at)), mode: s.mode }
fn ends(title: Text, step: Int) -> (Text, Look) = (title ++ "s.step (look.at)", Look { on: step % 2 == 0, at: step })
fn note_of(one: Bar, look: Look) -> Option(Text) = if look.on { Some(one.name ++ Int.to_text(look.at)) } else { None }

view bar_view(b: Bar, note: Option(Text), on_pick: fn(Int) -> UiMsg) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  button(kind: Button, class: if b.is_on { "on" } else { "off" }, on_click: on_pick(b.id)) { text(b.name) }
  match note { Some(words) => strong() { text(words) }, None => em() { "none" } }
}

view board_view(b: Board, look: Look) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  let size = Int.to_text(Array.len(b.bars) + look.at)
  let first = match b.mode { Mode.Active(word) => word ++ size, Mode.Idle => size, Mode.Alert { code, .. } => Int.to_text(code) }
  span(title: size) { text(b.title) text(first) }
  for one in b.bars key one.id { bar_view(b: one, note: note_of(one: one, look: look), on_pick: fn(id) => UiMsg.Select(id + look.at)) }
}

view derived(s: State, suffix: Text) -> View(UiMsg) content { Flow, Interactive } = {
  let (title, look) = ends(title: s.title ++ suffix, step: s.step)
  div(title: title) {
    board_view(b: board(s: s, at: s.selected), look: look)
    board_view(b: Board { title: suffix, bars: [Bar { id: 1, name: s.query, is_on: s.flag }], mode: s.mode }, look: Look { ..look, on: s.flag })
  }
}

pub view app_view(s: State) -> View(UiMsg) content { Flow, Sectioning, Heading, Phrasing, Interactive, Form, Label, Embedded } = {
  main(class: if s.flag { "shell on" } else { "shell" }, data_step: Int.to_text(s.step)) {
    texts(s: s)
    table_view(s: s)
    structural_keys(s: s)
    form_view(s: s)
    svg_view(s: s)
    media(s: s)
  }
  slot(s: s)
  derived(s: s, suffix: if s.locked { "!" } else { "?" })
}

machine AppMachine { state: State, ui_msg: UiMsg, server_msg: Never, cmd: Never, init: init_state, on_ui: on_ui, on_server: on_server }

pub export app Demo { machine: AppMachine, view: app_view, on_defect: on_defect }
`;

interface Row { id: number; label: string; active: boolean }
interface Entry { key: { group: number; name: string }; label: string }
type Mode = { tag: "Idle" } | { tag: "Active"; value: string } | { tag: "Alert"; code: number; urgent: boolean };
type Tab = { tag: "Home" | "Nested" | "List" | "Fragment" | "Plain" } | { tag: "Detail"; values: [number, string] };

interface State {
  step: number;
  mode: Mode;
  tab: Tab;
  flag: boolean;
  locked: boolean;
  title: string;
  query: string;
  draft: string;
  draft_rev: number;
  price: string;
  rows: Row[];
  entries: Entry[];
  selected: number;
}

type Message = { tag: string; value: unknown };
type Action =
  | { via: "dispatch"; message: Message }
  | { via: "pick"; id: number }
  | { via: "type"; text: string }
  | { via: "submit" };
interface Step { action: Action; state: State }

const TEXTS = ["", " ", "plain", "<b>&amp;</b>", "</textarea><script>x</script>", "--><!--", "\u2028 café 👨‍👩‍👧", "  two  spaces\n"];

function trace(seed: number, length: number): Step[] {
  let bits = seed;
  const random = (n: number): number => {
    bits = (Math.imul(bits, 1103515245) + 12345) & 0x7fffffff;
    return (bits >>> 8) % n;
  };
  const pick = <T>(values: readonly T[]): T => values[random(values.length)];
  /** Insert, remove, replace, move, reverse, clear or batch insert. */
  const edit = <T>(values: readonly T[], make: (previous?: T) => T): T[] => {
    const next = [...values];
    const at = random(next.length + 1);
    switch (random(8)) {
      case 0: next.splice(at, 1); break;
      case 1: if (at < next.length) next[at] = make(next[at]); break;
      case 2: next.push(...next.splice(at, 1)); break;
      case 3: next.unshift(...next.splice(at, 1)); break;
      case 4: next.reverse(); break;
      case 5: if (random(4) === 0) next.length = 0; break;
      case 6: next.push(make(), make(), make()); break;
      default: next.splice(at, 0, make());
    }
    return next.slice(0, 14);
  };
  let nextId = 1;
  const row = (previous?: Row): Row => ({ id: previous?.id ?? nextId++, label: pick(TEXTS), active: random(2) === 0 });
  const entry = (previous?: Entry): Entry => ({
    key: previous?.key ?? { group: random(3), name: `n${nextId++}` },
    label: pick(TEXTS),
  });

  let state: State = {
    step: 0, mode: { tag: "Idle" }, tab: { tag: "Home" }, flag: true, locked: false, title: "", query: "",
    draft: "", draft_rev: 0, price: "0.00", rows: [], entries: [], selected: 0,
  };
  const set = (tag: string, change: Partial<State>, value: unknown = Object.values(change)[0]): Action => {
    state = { ...state, ...change };
    return { via: "dispatch", message: { tag, value } };
  };
  const act = (): Action => {
    switch (random(13)) {
      case 0: return set("SetStep", { step: random(1000) });
      case 1:
        return set("SetMode", {
          mode: pick<Mode>([{ tag: "Idle" }, { tag: "Active", value: pick(TEXTS) }, { tag: "Alert", code: random(9), urgent: random(2) === 0 }]),
        });
      case 2:
      case 3: {
        const plain = pick(["Home", "Nested", "List", "Fragment", "Plain"] as const);
        return set("SetTab", { tab: pick<Tab>([{ tag: plain }, { tag: plain }, { tag: plain }, { tag: "Detail", values: [random(9), pick(TEXTS)] }]) });
      }
      case 4: return set("SetFlag", { flag: !state.flag });
      case 5: return set("SetLocked", { locked: !state.locked });
      case 6: return set("SetTitle", { title: pick(TEXTS) });
      case 7: return set("SetDraft", { draft: pick(TEXTS), draft_rev: state.draft_rev + 1 });
      case 8: return set("SetPrice", { price: (random(100000) / 100).toFixed(2) });
      case 9: return set("SetEntries", { entries: edit(state.entries, entry) });
      case 10: {
        const target = state.rows[random(state.rows.length + 1)];
        if (!target || state.locked) return set("Select", { selected: 0 });
        state = { ...state, selected: target.id };
        return { via: "pick", id: target.id };
      }
      case 11: {
        if (state.locked) return set("SetQuery", { query: pick(TEXTS) });
        if (random(3) === 0) {
          state = { ...state, step: state.step + 1 };
          return { via: "submit" };
        }
        const text = pick(TEXTS).replaceAll("\n", "");
        state = { ...state, query: text };
        return { via: "type", text };
      }
      default: return set("SetRows", { rows: edit(state.rows, row) });
    }
  };
  return Array.from({ length }, () => ({ action: act(), state }));
}

interface Report { failures: string[]; adopted: number; kept: number; focused: number }

/** Runs in the page. */
async function replay(steps: Step[]): Promise<Report> {
  type VNode =
    | { _k: "E" }
    | { _k: "T"; value: string }
    | { _k: "F"; children: VNode[] }
    | { _k: "H"; tag: string; props: Record<string, unknown>; children: VNode[] };
  interface Block { patch(state: State): void; destroy(): void }
  interface Controller { dispatch(message: unknown): void }
  interface Plain {
    app_view(state: State): VNode;
    app_viewSsr(state: State): string;
    app_viewBlock(): Block & { create(root: Element, dispatch: () => void): void };
  }
  type Runtime = typeof import("../../std/runtime/_taut_hydrate.mjs");
  const { mountSpa }: { mountSpa(root: Element): { controller: Controller; unmount(): void } } = await import("/spa/app.mjs" as string);
  const plain: Plain = await import("/js/App.Main.mjs" as string);
  const { hydrateDirect }: Runtime = await import("/rt/_taut_hydrate.mjs" as string);

  const SVG = "http://www.w3.org/2000/svg";
  const attributeName = (name: string): string =>
    ({ html_for: "for", input_mode: "inputmode", read_only: "readonly", col_span: "colspan", view_box: "viewBox" })[name]
      ?? name.replaceAll("_", "-");

  /** The reference: creates fresh DOM from a VNode tree, sharing no code with the compiler's lowering or runtime. */
  function render(node: VNode, parent: Node, svg = false): void {
    if (node._k === "E") return;
    if (node._k === "T") return void parent.appendChild(document.createTextNode(node.value));
    if (node._k === "F") return node.children.forEach((child) => render(child, parent, svg));
    const inSvg = svg || node.tag === "svg";
    const el = inSvg ? document.createElementNS(SVG, node.tag) : document.createElement(node.tag);
    for (const [name, value] of Object.entries(node.props)) {
      if (name.startsWith("on_") || name === "data_reset_rev" || value === false || value == null) continue;
      if (name === "style_vars") {
        for (const [key, v] of Object.entries(value as Record<string, string>)) (el as HTMLElement).style.setProperty(`--${key}`, v);
      } else if (name === "defaultValue" || name === "value" && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
        (el as HTMLInputElement).value = String(value);
      } else if (name === "alt") {
        const alt = value as { tag: string; value?: string };
        el.setAttribute("alt", alt.tag === "Description" ? alt.value ?? "" : "");
      } else {
        const type = name === "kind" ? "type" : attributeName(name);
        el.setAttribute(type, value === true ? "" : name === "kind" ? String(value).toLowerCase() : String(value));
      }
    }
    node.children.forEach((child) => render(child, el, inSvg));
    parent.appendChild(el);
  }

  /** Everything a user or script can observe: structure, namespaces, attributes, live form state, joined text. */
  function describe(root: Node): string {
    let out = "";
    let text = "";
    const flush = (): void => {
      if (text) out += JSON.stringify(text) + "\n";
      text = "";
    };
    const visit = (node: Node): void => {
      if (node instanceof Text) text += node.data;
      if (!(node instanceof Element)) return;
      flush();
      const control = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement;
      const skip = new Set(control ? ["value", "checked"] : ["selected"]);
      const valueOf = (a: Attr): string => a.name === "style" ? (node as HTMLElement).style.cssText : a.value;
      const attributes = [...node.attributes].filter((a) => !skip.has(a.name)).map((a) => `${a.name}=${JSON.stringify(valueOf(a))}`).sort();
      const live = control ? ` value:${JSON.stringify(node.value)} ${node instanceof HTMLInputElement && node.checked}` : "";
      out += `<${node.namespaceURI === SVG ? "svg:" : ""}${node.localName} ${attributes.join(" ")}${live}>\n`;
      if (!(node instanceof HTMLTextAreaElement)) node.childNodes.forEach(visit);
      flush();
      out += "/\n";
    };
    root.childNodes.forEach(visit);
    flush();
    return out;
  }

  const failures: string[] = [];
  const box = (): HTMLElement => document.body.appendChild(document.createElement("div"));
  const nodes = (root: Node): number => [...root.childNodes].reduce((n, child) => n + 1 + nodes(child), 0);
  function compare(label: string, root: Node, expected: string): void {
    const actual = describe(root);
    if (actual === expected) return;
    const a = actual.split("\n"), b = expected.split("\n");
    const at = a.findIndex((line, i) => line !== b[i]);
    failures.push(`${label}: line ${at}\n  got  ${a.slice(at - 1, at + 2).join(" ")}\n  want ${b.slice(at - 1, at + 2).join(" ")}`);
  }

  const appRoot = box(), blockRoot = box(), oracle = box();
  const app = mountSpa(appRoot);
  let state = steps[0].state;
  const listeners = new Set<() => void>();
  const controller = {
    getSnapshot: () => ({ state, revision: 0 }),
    dispatch: () => {},
    subscribe: (listener: () => void) => (listeners.add(listener), () => listeners.delete(listener)),
  };
  let block: { destroy(): void } | null = null;
  let adopted = 0, kept = 0, focused = 0;
  const rowNodes = (): Map<string, Element> => new Map([...appRoot.querySelectorAll(".row")].map((el) => [el.getAttribute("data-id") ?? "", el]));

  for (const [index, step] of steps.entries()) {
    if (failures.length > 4) break;
    const before = rowNodes();
    const focus = [...before.values()][index % 5]?.querySelector("button") ?? null;
    focus?.focus();
    const wasFocused = focus !== null && document.activeElement === focus;
    switch (step.action.via) {
      case "dispatch": app.controller.dispatch(step.action.message); break;
      case "pick": before.get(String(step.action.id))?.querySelector("button")?.click(); break;
      case "submit": appRoot.querySelector("form")?.requestSubmit(); break;
      case "type": {
        const query = appRoot.querySelector<HTMLInputElement>("#query")!;
        query.value = step.action.text;
        query.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
    state = step.state;
    oracle.textContent = "";
    render(plain.app_view(state), oracle);
    const expected = describe(oracle);
    const label = `step ${index} ${JSON.stringify(step.action).slice(0, 120)}`;
    compare(`${label} app`, appRoot, expected);

    for (const [id, el] of rowNodes()) {
      const old = before.get(id);
      if (old && old !== el) failures.push(`${label}: row ${id} was rebuilt`);
      if (old) kept++;
    }
    if (wasFocused && focus.isConnected && !focus.disabled) {
      if (document.activeElement !== focus) failures.push(`${label}: focus lost`);
      focused++;
    }

    if (index % 10 === 0) {
      block?.destroy();
      if (blockRoot.childNodes.length > 0) failures.push(`${label}: destroy left ${blockRoot.innerHTML.slice(0, 200)}`);
      const parsed = new DOMParser().parseFromString(`<!doctype html><body><div>${plain.app_viewSsr(state)}</div>`, "text/html");
      blockRoot.append(...parsed.body.firstElementChild!.childNodes);
      // Until the app runs, a submit must not load the page again.
      compare(`${label} ssr`, blockRoot, expected.replace("<form >", '<form method="dialog">'));
      const first = blockRoot.firstElementChild;
      const hydrated = hydrateDirect(blockRoot, controller, plain.app_viewBlock as never, { attachStream: false });
      if (hydrated.adoptedInPlace && blockRoot.firstElementChild === first) adopted++;
      block = hydrated;
    } else {
      listeners.forEach((notify) => notify());
    }
    compare(`${label} block`, blockRoot, expected);

    const freshRoot = document.createElement("div");
    const fresh = plain.app_viewBlock();
    fresh.create(freshRoot, () => {});
    fresh.patch(state);
    if (nodes(appRoot) !== nodes(freshRoot)) failures.push(`${label}: ${nodes(appRoot)} nodes, a fresh render has ${nodes(freshRoot)}`);
  }
  app.unmount();
  if (appRoot.childNodes.length > 0) failures.push(`unmount left ${appRoot.innerHTML.slice(0, 200)}`);
  return { failures, adopted, kept, focused };
}

const dir = project({ "App/Main.tt": SOURCE });
const dirs = { "/js/": build(dir, "--js"), "/spa/": build(dir, "--spa", "--opt") };
await withPage(dirs, async (page) => {
  await page.open();
  for (const seed of [1, 2]) {
    const report = await page.run(replay, trace(seed, 200));
    check(report.failures.length === 0, `seed ${seed}:\n${report.failures.join("\n")}`);
    check(report.adopted === 20, `seed ${seed}: only ${report.adopted} of 20 server renders were adopted in place`);
    check(report.kept > 200 && report.focused > 20, `seed ${seed}: trace too weak: ${JSON.stringify(report)}`);
  }
});
