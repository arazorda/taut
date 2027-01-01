/** The form parts of `taut-ui-kit` in Chrome with real input events: select, combobox, checkboxes, drawer and modal dialog. */
import { check, mkTmp, parseBin, REPO_ROOT, run, assert, writeFiles } from "./helpers/harness.ts";
import { type Page, withPage } from "./helpers/ui_project.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const kit = join(REPO_ROOT, "packages/taut-ui-kit");
const coins = Array.from({ length: 60 }, (_, i) => `c(value: "x${i}", label: "Coin ${i}")`).join(", ");
const dir = mkTmp("taut_ui_forms_");
writeFiles(dir, {
  "taut.toml": `[package]\nname = "forms"\nversion = "0.1.0"\n\n[dependencies]\ntaut-ui-kit = { path = "${kit}", version = "0.2.0" }\n`,
  "index.html": '<!doctype html><html lang="en"><meta charset="utf-8"><title>forms</title><link rel="stylesheet" href="./ui-kit.css"><body><div id="app"></div><script type="module" src="./dist/app.mjs"></script></body></html>',
  "public/ui-kit.css": readFileSync(join(kit, "ui-kit.css"), "utf8"),
  "src/Forms/App.tt": `module Forms.App
realm client
import Core.Array
import Core.Option
import Core.Text
import UiKit.Checkbox
import UiKit.Combobox
import UiKit.Dialog
import UiKit.Drawer
import UiKit.Menu
import UiKit.Select

pub struct State {
  split: Text, currency: UiKit.Combobox.ComboState, paid: Bool, people: Array(Text), drawer: Bool,
  dialog: UiKit.Dialog.DialogState, menu: UiKit.Menu.MenuState, submits: Int, log: Text,
}
pub type Msg =
  | Split(Text) | Currency(UiKit.Combobox.ComboMsg) | Paid(Bool) | Person(Text, Bool) | Open | Close
  | Dialog(UiKit.Dialog.DialogMsg) | Submit | Save | Menu(Text) | MenuToggled | MenuPicked(Int)

fn c(value: Text, label: Text) -> UiKit.Select.Choice = UiKit.Select.Choice { value: value, label: label }
fn currencies() -> Array(UiKit.Select.Choice)
= [c(value: "eur", label: "Euro"), c(value: "usd", label: "US Dollar"), c(value: "gel", label: "Georgian Lari"), ${coins}]
fn shown(s: State) -> Array(UiKit.Select.Choice)
= UiKit.Combobox.matching(currencies(), search: UiKit.Combobox.search_text(s.currency))

fn init() -> (State, Array(Never)) = (State {
  split: "", currency: UiKit.Combobox.init(chosen: Some(c(value: "eur", label: "Euro"))), paid: false, people: ["ana"], drawer: false,
  dialog: UiKit.Dialog.initial(), menu: UiKit.Menu.init(item_count: 2), submits: 0, log: "",
}, [],)
fn on_ui(s: State, msg: Msg) -> (State, Array(Never)) = (match msg {
  Msg.Split(v) => State { ..s, split: v },
  Msg.Currency(m) => State { ..s, currency: UiKit.Combobox.transition(s.currency, choices: shown(s: s), m) },
  Msg.Paid(on) => State { ..s, paid: on },
  Msg.Person(who, on) => State { ..s, people: UiKit.Checkbox.toggle(s.people, value: who, on: on) },
  Msg.Open => State { ..s, drawer: true, log: s.log ++ "o" },
  Msg.Close => State { ..s, drawer: false, log: s.log ++ "c" },
  Msg.Save => State { ..s, drawer: false, log: s.log ++ "s" },
  Msg.Dialog(m) => State { ..s, dialog: UiKit.Dialog.transition(s.dialog, m) },
  Msg.Menu(key) => State { ..s, menu: UiKit.Menu.on_key(s.menu, key: key) },
  Msg.MenuToggled => State { ..s, menu: if UiKit.Menu.is_open(s.menu) { UiKit.Menu.close_menu(s.menu) } else { UiKit.Menu.open_menu(s.menu) } },
  Msg.MenuPicked(_) => State { ..s, menu: UiKit.Menu.close_menu(s.menu) },
  Msg.Submit => State { ..s, submits: s.submits + 1 },
}, [],)
machine Forms { state: State, ui_msg: Msg, server_msg: Never, cmd: Never, init: init, on_ui: on_ui }

view drawer_body(s: State) -> View(Msg) content { Flow, Phrasing, Interactive, Label } = {
  UiKit.Checkbox.checkbox(field_id: "inside", label_text: "Inside", checked: s.paid, disabled: false, on_toggle: fn(on) => Msg.Paid(on))
  button(kind: Button, id: "save", on_click: Msg.Save) { text("Save") }
  details(id: "more") { summary() { text("More") } }
  dialog(id: "nested") { text("nested") }
}

pub view page(s: State) -> View(Msg) content { Flow, Phrasing, Interactive, Form, Label, Heading } = {
  form(id: "form", on_submit: Msg.Submit) {
    UiKit.Select.select_field(field_id: "split", label_text: "Split", choices: [c(value: "even", label: "Evenly"), c(value: "shares", label: "By shares")],
      value: s.split, placeholder: "Pick one", error_text: if Text.is_empty(s.split) { "Required" } else { "" }, on_pick: fn(v) => Msg.Split(v),)
    UiKit.Combobox.combobox(field_id: "currency", label_text: "Currency", placeholder: "Search", empty_text: "Nothing found", state: s.currency, choices: shown(s: s), on_msg: fn(m) => Msg.Currency(m))
    UiKit.Checkbox.checkbox(field_id: "paid", label_text: "Paid", checked: s.paid, disabled: false, on_toggle: fn(on) => Msg.Paid(on))
    UiKit.Checkbox.checkbox_group(group_id: "who", legend_text: "People", choices: [c(value: "ana", label: "Ana"), c(value: "ben", label: "Ben")], picked: s.people, on_toggle: fn(who, on) => Msg.Person(who, on))
    input(id: "after", aria_label: "After")
  }
  button(kind: Button, id: "open", on_click: Msg.Open) { text("Open") }
  UiKit.Drawer.drawer(drawer_id: "panel", title_text: "Filters", close_label: "Close", side: UiKit.Drawer.Side.Right, open: s.drawer, on_close: Msg.Close, body: drawer_body(s: s))
  UiKit.Dialog.modal_shell(dialog_id: "confirm", trigger_label: "Delete", title_text: "Sure?", body_text: "Gone", close_label: "No", state: s.dialog,
    on_open_msg: Msg.Dialog(UiKit.Dialog.DialogMsg.OpenFrom("confirm-trigger")), on_close_msg: Msg.Dialog(UiKit.Dialog.DialogMsg.Dismissed),)
  UiKit.Menu.menu_view(menu_id: "menu", trigger_label: "Actions", state: s.menu, items: [UiKit.Menu.MenuItem { index: 0, label: "Edit", on_pick: Msg.MenuPicked(0) }, UiKit.Menu.MenuItem { index: 1, label: "Copy", on_pick: Msg.MenuPicked(1) }], on_toggle_msg: Msg.MenuToggled, on_keydown_msg: fn(key) => Msg.Menu(key))
  p(id: "picked") {
    text(Debug.show(s.menu.last_selected))
  }
  p(id: "state") {
    text(s.split ++ "|" ++ UiKit.Combobox.value_of(s.currency) ++ "|" ++ Debug.show(s.paid) ++ "|" ++ Text.join(s.people, ",") ++ "|" ++ Debug.show(s.submits) ++ "|" ++ s.log)
  }
}
fn on_defect(_info: Text) -> Unit = ()
pub export app Main { machine: Forms, view: page, on_defect: on_defect }
`,
});
const out = join(dir, "dist");
const built = run(parseBin(), ["build", "--spa", "--opt", "--out", out, dir]);
assert(built.status === 0, `build --spa: ${built.stdout}${built.stderr}`);

const KEYS: Record<string, number> = { ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27, Tab: 9, " ": 32 };
async function press(page: Page, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    const text = key === "Enter" ? "\r" : key === " " ? " " : "";
    await page.browser.dispatchKeyEvent({ type: text ? "keyDown" : "rawKeyDown", key, code: key === " " ? "Space" : key, windowsVirtualKeyCode: KEYS[key], text });
    await page.browser.dispatchKeyEvent({ type: "keyUp", key, code: key, windowsVirtualKeyCode: KEYS[key] });
  }
}
const centre = (page: Page, selector: string) => page.run((s) => {
  const el = document.querySelector(s)!;
  const { x, y, width, height } = el.getBoundingClientRect();
  return { x: x + width / 2, y: y + height / 2 };
}, selector);
async function click(page: Page, selector: string): Promise<void> {
  const at = { ...(await centre(page, selector)), button: "left", clickCount: 1 };
  await page.browser.dispatchMouseEvent({ type: "mousePressed", ...at });
  await page.browser.dispatchMouseEvent({ type: "mouseReleased", ...at });
}
const read = (page: Page, expression: string) => page.browser.evaluate<unknown>(`String(${expression})`);

await withPage({ "/": out }, async (page) => {
  const is = async (what: string, expression: string, want: string) => {
    for (let i = 0; i < 100 && (await read(page, expression)) !== want; i++) await new Promise((r) => setTimeout(r, 10));
    const got = await read(page, expression);
    check(got === want, `${what}: ${got} instead of ${want}`);
  };
  const state = (what: string, want: string) => is(what, `document.querySelector("#state").textContent`, want);
  const shownOptions = `[...document.querySelectorAll(".taut-combobox-option")].slice(0, 4).map((o) => o.textContent)`;
  const active = `document.getElementById(document.querySelector("#currency").getAttribute("aria-activedescendant"))?.textContent`;

  await page.open("/index.html");
  await state("start", "|eur|false|ana|0|");

  // ---- menu, keyboard ----
  await page.run(() => { document.body.style.minHeight = "3000px"; });
  const items = `document.querySelectorAll(".taut-menu-item").length`;
  const picked = `document.querySelector("#picked").textContent`;
  for (const [key, choice] of [["Enter", 1], [" ", 0]] as const) {
    const at = `${key === " " ? "Space" : key} in a menu`;
    await page.run(() => document.querySelector<HTMLElement>("#menu-trigger")!.focus());
    await press(page, key);
    await is(`${at} opens it`, items, "2");
    if (choice === 1) await press(page, "ArrowDown");
    await press(page, key);
    await is(`${at} picks the marked item`, picked, `Selected(${choice})`);
    await page.run(() => new Promise((done) => setTimeout(done, 50)));
    await is(`${at} leaves it closed`, items, "0");
    await is(`${at} does not scroll the page`, "scrollY", "0");
  }
  await page.run(() => { document.body.style.minHeight = ""; });

  // ---- select ----
  await is("a select shows its placeholder", `document.querySelector("#split").selectedOptions[0].textContent`, "Pick one");
  await is("an invalid select names its message", `(() => { const s = document.querySelector("#split"); return s.ariaInvalid + document.getElementById(s.getAttribute("aria-describedby")).textContent; })()`, "trueRequired");
  await page.run(() => { const s = document.querySelector<HTMLSelectElement>("#split")!; s.focus(); s.value = "shares"; s.dispatchEvent(new Event("change", { bubbles: true })); });
  await state("a picked option", "shares|eur|false|ana|0|");
  await is("the message goes", `document.querySelector("#split-error").textContent + document.querySelector("#split").ariaInvalid`, "false");

  // ---- combobox, keyboard ----
  await page.run(() => document.querySelector<HTMLElement>("#currency")!.focus());
  await is("closed at first", `document.querySelector("#currency").ariaExpanded + document.querySelectorAll("[role=listbox]").length`, "false0");
  await press(page, "ArrowDown");
  await is("ArrowDown opens the whole list", shownOptions, "Euro,US Dollar,Georgian Lari,Coin 0");
  await is("with the first option active", active, "Euro");
  await press(page, "ArrowUp");
  await is("ArrowUp wraps to the last option", active, "Coin 59");
  await is("which scrolls into view", `(() => { const l = document.querySelector("[role=listbox]").getBoundingClientRect(), o = [...document.querySelectorAll("[role=option]")].at(-1).getBoundingClientRect(); return o.top >= l.top && o.bottom <= l.bottom + 1; })()`, "true");
  await press(page, "Escape");
  await is("Escape closes", `document.querySelector("#currency").ariaExpanded + document.querySelector("#currency").value`, "falseEuro");
  await page.run(() => document.querySelector<HTMLInputElement>("#currency")!.select());
  await page.browser.insertText("DOLL");
  await is("typing searches", shownOptions, "US Dollar");
  await press(page, "Enter");
  await state("Enter picks and does not submit the form", "shares|usd|false|ana|0|");
  await is("and shows the label", `document.querySelector("#currency").value + document.querySelector("#currency").ariaExpanded`, "US Dollarfalse");
  await page.run(() => document.querySelector<HTMLInputElement>("#currency")!.select());
  await page.browser.insertText("zzz");
  await is("an empty result says so", `document.querySelector(".taut-combobox-empty").textContent`, "Nothing found");
  await press(page, "Enter", "ArrowDown", "ArrowUp", "Tab");
  await is("leaving brings the last choice back", `document.querySelector("#currency").value + document.querySelector("#currency").ariaExpanded`, "US Dollarfalse");
  await state("and picks nothing", "shares|usd|false|ana|0|");

  // ---- combobox, mouse and touch ----
  await click(page, "#currency");
  await is("a click opens", shownOptions, "Euro,US Dollar,Georgian Lari,Coin 0");
  await click(page, "#currency-option-gel");
  await state("a click picks", "shares|gel|false|ana|0|");
  await is("and closes", `document.querySelectorAll("[role=listbox]").length`, "0");
  await click(page, "#currency");
  await is("open again", `document.querySelectorAll("[role=listbox]").length`, "1");
  await click(page, "label[for=split]");
  await is("a press elsewhere closes the list", `document.querySelectorAll("[role=listbox]").length`, "0");
  await click(page, "#open");
  await is("drawer open", `document.querySelector("#panel").open`, "true");
  await press(page, "Escape");
  await is("drawer closed again", `document.querySelector("#panel").open`, "false");
  await state("one open, one close", "shares|gel|false|ana|0|oc");
  await page.browser.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const tap = async (selector: string) => {
    const { x, y } = await centre(page, selector);
    await page.browser.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await page.browser.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  await tap("#currency");
  await is("a tap opens", `document.querySelectorAll("[role=listbox]").length`, "1");
  await tap("#currency-option-eur");
  await state("a tap picks", "shares|eur|false|ana|0|oc");
  await page.browser.send("Emulation.setTouchEmulationEnabled", { enabled: false });

  // ---- checkboxes ----
  await click(page, "label[for=paid] span");
  await state("a click on the text checks the box", "shares|eur|true|ana|0|oc");
  await page.run(() => document.querySelector<HTMLElement>("#who-ben")!.focus());
  await press(page, " ");
  await state("Space adds to a group", "shares|eur|true|ana,ben|0|oc");
  await click(page, "#who-ana");
  await state("a click removes from it", "shares|eur|true|ben|0|oc");
  await is("the group has a name", `document.querySelector("#who").tagName + document.querySelector("#who > legend").textContent`, "FIELDSETPeople");

  // ---- drawer ----
  await click(page, "#open");
  await is("the drawer is modal", `document.querySelector("#panel").matches(":modal")`, "true");
  await is("at the right edge", `(() => { const b = document.querySelector("#panel").getBoundingClientRect(); return b.right === innerWidth && b.top === 0 && b.height === innerHeight && b.width < innerWidth; })()`, "true");
  await is("with its content", `document.querySelector("#panel #inside").checked`, "true");
  await click(page, "#save");
  await is("the state closes it", `document.querySelector("#panel").open`, "false");
  await is("and the focus goes back", `document.activeElement.id`, "open");
  await state("close is reported after a save", "shares|eur|true|ben|0|ocosc");
  await click(page, "#open");
  await is("open once more", `document.querySelector("#panel").matches(":modal")`, "true");
  const outside = { x: 5, y: 5, button: "left", clickCount: 1 };
  await page.browser.dispatchMouseEvent({ type: "mousePressed", ...outside });
  await page.browser.dispatchMouseEvent({ type: "mouseReleased", ...outside });
  await is("a press outside closes it", `document.querySelector("#panel").open`, "false");
  await is("and tells the app", `document.querySelector("#state").textContent.at(-1)`, "c");

  await click(page, "#open");
  await is("open for a dialog inside", `document.querySelector("#panel").matches(":modal")`, "true");
  await is("a dialog inside the drawer", `(() => { const d = document.querySelector("#nested"); d.showModal(); return d.matches(":modal"); })()`, "true");
  await page.run(async () => { document.querySelector<HTMLDialogElement>("#nested")!.close(); await new Promise((r) => setTimeout(r, 50)); });
  await is("closes without closing the drawer", `document.querySelector("#panel").matches(":modal")`, "true");
  await press(page, "Escape");
  await is("and Escape then closes the drawer", `document.querySelector("#panel").open`, "false");

  // ---- dialog ----
  await click(page, "#confirm-trigger");
  await is("the dialog is modal", `document.querySelector("#confirm").matches(":modal")`, "true");
  await press(page, "Escape");
  await is("Escape closes the dialog", `document.querySelector("#confirm").open + document.querySelector("#confirm-trigger").ariaExpanded`, "falsefalse");
  await click(page, "#confirm-trigger");
  await is("and it opens again", `document.querySelector("#confirm").matches(":modal")`, "true");
});
