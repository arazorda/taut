/** Views given to other views, `View.map` and `View.fragment`: rendered, updated in place, hydrated and removed in Chrome. */
import { check, run } from "./helpers/harness.ts";
import { build, checkCodes, project, withPage } from "./helpers/ui_project.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const ALL = "content { Flow, Heading, Sectioning, Phrasing, Interactive, Form, Label, Embedded }";
const APP = `module V.A
realm client

pub struct S { n: Int, open: Bool }
pub type Msg = | Inc | Toggle | Sub(Small)
pub type Small = | Hit(Int)

view inner(n: Int) -> View(Msg) content { Flow, Phrasing, Interactive } = {
  button(kind: Button, class: "inc", on_click: Msg.Inc) { text("n" ++ Debug.show(n)) }
}
view hits(n: Int) -> View(Small) content { Flow, Phrasing, Interactive } = {
  button(kind: Button, class: "hit", on_click: Small.Hit(n)) { text("hit" ++ Debug.show(n)) }
}
view plain(n: Int) -> View(Msg) content { Flow, Phrasing } = { span(class: "p") { text("two" ++ Debug.show(n)) } }
view only(body: View(m)) -> View(m) ${ALL} = { body }
view twice(body: View(m)) -> View(m) ${ALL} = {
  div() { body }
  div() { body }
}
view card(title: Text, body: View(m)) -> View(m) ${ALL} = {
  section() { h2() { text(title) }
    only(body: body) }
}
pub view page(s: S) -> View(Msg) ${ALL} = {
  let named = inner(n: s.n + 100)
  div(id: "call") { card(title: "call", body: inner(n: s.n)) }
  div(id: "if") { card(title: "if", body: if s.open { plain(n: s.n) } else { View.empty }) }
  div(id: "let") { named }
  div(id: "pass") { card(title: "pass", body: named) }
  div(id: "map") { View.map(hits(n: s.n), fn(v) => Msg.Sub(v)) }
  div(id: "mapped") { card(title: "mapped", body: View.map(hits(n: s.n + 50), fn(v) => Msg.Sub(v))) }
  div(id: "fragment") { View.fragment([inner(n: 7), plain(n: s.n)]) }
  div(id: "rows") { for x in [1, 2] key x { card(title: "r" ++ Debug.show(x), body: plain(n: s.n * x)) } }
  div(id: "twice") { twice(body: inner(n: s.n)) }
  div(id: "shown") { if s.open { card(title: "late", body: inner(n: s.n)) } }
  button(kind: Button, id: "toggle", on_click: Msg.Toggle) { text("toggle") }
}
fn init() -> (S, Array(Never)) = (S { n: 1, open: false }, [])
fn on_ui(s: S, m: Msg) -> (S, Array(Never)) = match m {
  Msg.Inc => (S { ..s, n: s.n + 1 }, []),
  Msg.Toggle => (S { ..s, open: !s.open }, []),
  Msg.Sub(Small.Hit(k)) => (S { ..s, n: k * 10 }, []),
}
machine M { state: S, ui_msg: Msg, server_msg: Never, cmd: Never, init: init, on_ui: on_ui }
fn on_defect(_i: Text) -> Unit = ()
pub export app Main { machine: M, view: page, on_defect: on_defect }
`;

const out = build(project({ "V/A.tt": APP }), "--js");
writeFileSync(join(out, "index.html"), `<!doctype html><html lang="en"><meta charset="utf-8"><title>slots</title><body><div id="app"></div><script type="module">
import * as app from "./_internal/V.A.mjs";
const def = app["_app$V_DA$Main"]();
let state = def.initState, block;
const root = document.querySelector("#app");
const dispatch = (m) => { state = def.onUi(state, m)[0]; block.patch(state); };
window.mount = (how) => {
  block?.destroy(); root.replaceChildren();
  state = def.initState; block = def.domView();
  if (how === "hydrate") {
    root.innerHTML = app["_ssr$app$V_DA$Main"]()().html;
    const before = [...root.querySelectorAll("*")];
    if (!block.hydrate(root, dispatch, state)) return "refused";
    block.patch(state);
    const after = [...root.querySelectorAll("*")];
    return before.length === after.length && before.every((el, i) => el === after[i]) ? "kept" : "replaced";
  }
  block.create(root, dispatch); block.patch(state);
  return "created";
};
window.unmount = () => { block.destroy(); return root.textContent; };
window.ready = true;
</script></body></html>`);

const shown = () => Object.fromEntries([...document.querySelectorAll("#app > div")].map((d) => [d.id, d.textContent]));
type Shown = Record<string, string>;
const at = (n: number, open: boolean): Shown => ({
  call: `calln${n}`, if: open ? `iftwo${n}` : "if", let: `n${n + 100}`, pass: `passn${n + 100}`, map: `hit${n}`, mapped: `mappedhit${n + 50}`,
  fragment: `n7two${n}`, rows: `r1two${n}r2two${n * 2}`, twice: `n${n}n${n}`, shown: open ? `laten${n}` : "",
});

await withPage({ "/": out }, async (page) => {
  const same = async (what: string, want: Shown) => {
    const got = await page.run(shown);
    check(JSON.stringify(got) === JSON.stringify(want), `${what}: ${JSON.stringify(got)} instead of ${JSON.stringify(want)}`);
  };
  const click = (selector: string) => page.run((s) => document.querySelector<HTMLElement>(s)!.click(), selector);
  await page.open("/index.html");
  await page.until("window.ready");
  for (const [how, result] of [["create", "created"], ["hydrate", "kept"]]) {
    const got = await page.browser.evaluate<string>(`window.mount(${JSON.stringify(how)})`);
    check(got === result, `${how}: ${got}`);
    await same(how, at(1, false));
    await page.run(() => { for (const b of document.querySelectorAll("button")) (b as HTMLElement & { seen?: boolean }).seen = true; });
    await click("#call .inc");
    await same(`${how}, a click inside a given view`, at(2, false));
    await click("#twice div:last-child .inc");
    await same(`${how}, the second copy has its own events`, at(3, false));
    check(await page.run(() => [...document.querySelectorAll("button")].every((b) => (b as HTMLElement & { seen?: boolean }).seen)), `${how}: an update keeps the elements`);
    await click("#toggle");
    await same(`${how}, a view that appears`, at(3, true));
    await click("#shown .inc");
    await same(`${how}, inside a view that appeared`, at(4, true));
    await click("#map .hit");
    await same(`${how}, View.map`, at(40, true));
    await click("#mapped .hit");
    await same(`${how}, View.map given to a view`, at(900, true));
    await click("#toggle");
    await same(`${how}, a view that goes`, at(900, false));
    check((await page.browser.evaluate<string>("window.unmount()")) === "", `${how}: destroy removes everything`);
  }
});

// Views that the page cannot follow are refused. Before, they rendered nothing.
const bad = (view: string) => checkCodes({ "V/B.tt": `module V.B
realm client
import Core.Option

pub type Msg = | Go
struct Holder { v: View(Msg) }
view one() -> View(Msg) content { Flow, Phrasing } = { span() { text("x") } }
fn pick() -> View(Msg) = one()
${view}
` }).join();
for (const [what, view] of [
  ["a function that returns a view", `pub view bad() -> View(Msg) ${ALL} = { pick() }`],
  ["a view in a struct", `pub view bad(h: Holder) -> View(Msg) ${ALL} = { h.v }`],
  ["a view in an option", `pub view bad(o: Option(View(Msg))) -> View(Msg) ${ALL} = { match o { Some(b) => b, None => View.empty } }`],
  ["a list of views", `pub view bad(o: Array(View(Msg))) -> View(Msg) ${ALL} = { View.fragment(o) }`],
  ["a function result given to a view", `view box(body: View(m)) -> View(m) ${ALL} = { body }\npub view bad() -> View(Msg) ${ALL} = { box(body: pick()) }`],
  ["a view named like an element", `view box(body: View(m)) -> View(m) ${ALL} = { body }\nview small(n: Int) -> View(Msg) ${ALL} = { text(Debug.show(n)) }\npub view bad() -> View(Msg) ${ALL} = { box(body: small(n: 1)) }`],
  ["a named function result", `pub view bad() -> View(Msg) ${ALL} = { let v = pick()\n  v }`],
]) check(bad(view) === "ViewNotVisible", `${what}: ${bad(view) || "accepted"}`);
