/**
 * A browser app that uses the JavaScript file of a package (`foreign npm "../x.mjs"`): the file is part of the build, with
 * what it imports, and only when the app uses it. `autofocus` and `data_select_on_focus` on fields that appear later.
 * `Std.Ui.Sub.in_view` for a list that loads more at its end.
 */
import { assert, check, mkTmp, parseBin, run, TESTS_DIR, writeFiles } from "./helpers/harness.ts";
import { build, withPage } from "./helpers/ui_project.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const bin = parseBin();
const APP = `module Shop.App
realm client
import Core.Array
import Core.Int
import Core.Option
import Core.Text
import Shop.Near
import Std.Ui.Sub
import TautIntl.Show
import Std.Http
import Core.Float64
pub struct State { is_open: Bool, word: Text, count: Int, rows: Int, digits: Text, nick: Text }
@derive(Schema)
struct Rate { rate: Float64 }
pub type Seen = | Seen(Bool)
pub type Msg = | Open | Typed(Text) | Dialled(Text) | Named(Text)
fn upto(n: Int, _ done: Array(Int)) -> Array(Int) requires 0 <= Array.len(done) && Array.len(done) <= n decreases n - Array.len(done) = if Array.len(done) == n { done } else { upto(n: n, Array.push(done, value: Array.len(done))) }
let words: Schema(Array(Text)) = Array.schema(Text.schema)
fn init() -> (State, Array(Never)) = (State { is_open: false, word: "first", count: 0, rows: 10, digits: "12", nick: "B" }, [])
fn update(s: State, msg: Msg) -> (State, Array(Never)) = match msg {
  Msg.Open => (State { ..s, is_open: !s.is_open }, []),
  Msg.Typed(word) => (State { ..s, word: word, count: s.count + 1 }, []),
  Msg.Dialled(word) => (State { ..s, digits: Text.from_scalars(Array.filter(Text.scalars(word), fn(c) => c >= 48 && c <= 57)), count: s.count + 1 }, []),
  Msg.Named(word) => (State { ..s, nick: word, count: s.count + 1 }, []),
}
fn server(s: State, m: Seen) -> (State, Array(Never)) = match m {
  Seen.Seen(is_in) => (if is_in && s.rows < 90 { State { ..s, rows: s.rows + 10 } } else { s }, []),
}
fn subs(s: State) -> Array(Std.Ui.Sub.Sub(Seen)) = if s.rows < 90 { [Std.Ui.Sub.in_view("end " ++ Int.to_text(s.rows), id: "end", msg: fn(v) => Seen.Seen(v))] } else { [] }
machine Shop { state: State, ui_msg: Msg, server_msg: Seen, cmd: Never, init: init, on_ui: update, on_server: server }
-- Patched only when an argument changes.
view badge(name: Text, n: Int) -> View(Msg) content { Flow } = { p(class: "badge") { text(name ++ Int.to_text(n)) } }
-- A field puts back what the state says after every message, also inside a component that gets the same arguments.
view digits_field(name: Text, value: Text) -> View(Msg) content { Flow, Interactive, Label } = {
  div() {
    label(html_for: name) { text(name) }
    input(id: name, kind: "text", value: value, on_input: Msg.Dialled)
  }
}
-- Without an element around both, every such component listens on the same parent.
view free_field(name: Text, value: Text) -> View(Msg) content { Flow, Phrasing, Interactive, Label } = {
  label(html_for: name) { text(name) }
  input(id: name, kind: "text", value: value, on_input: Msg.Named)
}
view screen(s: State) -> View(Msg) content { Flow, Phrasing, Interactive, Label } = {
  div() {
    p(id: "price") { text(TautIntl.Show.money(locale: "en-US", currency: "USD", digits: 2, minor: 123456)) }
    p(id: "words") { text(match Json.parse(words, "[\\"a\\",\\"b\\"]") { Some(xs) => Text.join(xs, "+"), None => "none" }) }
    p(id: "rate") { text(match Std.Http.decode_json(schema: Rate.schema, raw: "{\\"base\\":\\"EUR\\",\\"rate\\":0.0000001}") { Ok(r) => Float64.to_text(r.rate), Fail(_why) => "none" }) }
    p(id: "near") { text(Int.to_text(Shop.Near.twice(21))) }
    badge(name: "typed ", n: s.count)
    badge(name: "word ", n: Text.utf16_len(s.word))
    digits_field(name: "digits", value: s.digits)
    section() {
      free_field(name: "fixed", value: "A")
      free_field(name: "nick", value: s.nick)
    }
    button(kind: Button, id: "open", on_click: Msg.Open) { text("Open") }
    if s.is_open {
      label(html_for: "word") { text("Word") }
      input(id: "word", kind: "text", value: s.word, autofocus: true, data_select_on_focus: "true", on_input: Msg.Typed)
      label(html_for: "other") { text("Other") }
      input(id: "other", kind: "text", default_value: "", autofocus: s.word == "other")
    }
    for n in upto(n: s.rows, []) key n { p(class: "row") { text(Int.to_text(n)) } }
    p(id: "end") { text("end") }
  }
}
fn defect(_e: Text) -> Seen = Seen.Seen(false)
pub export app ShopApp { machine: Shop, view: screen, on_defect: defect, subscriptions: subs }
`;
const NEAR = `module Shop.Near
realm shared
foreign npm "../near.mjs" as Near
@pure_foreign
foreign fn Near.twice(n: Int) -> Int access read idempotent true
pub fn twice(_ n: Int) -> Int = Near.twice(n: n)
`;
// Nothing in the browser uses this one.
const SERVER = NEAR.replace("Shop.Near", "Shop.Far").replace("shared", "server").replaceAll("Near", "Far").replace("near.mjs", "far.mjs");
const dir = mkTmp("taut_app_helpers_");
writeFiles(dir, {
  "taut.toml": `[package]\nname = "shop"\nversion = "0.1.0"\n[dependencies]\ntaut-intl = { path = "${join(TESTS_DIR, "../../packages/taut-intl")}", version = "0.1.0" }\n`,
  "src/Shop/App.tt": APP,
  "src/Shop/Near.tt": NEAR,
  "src/Shop/Far.tt": SERVER,
  "runtime/near.mjs": 'import { two } from "./two.mjs";\n// Twice.\nexport function twice(n) {\n  return two * n;\n}\n',
  "runtime/two.mjs": "export const two = 2;\n",
  "runtime/far.mjs": 'import "node:fs";\nexport const twice = (n) => n;\n',
});

for (const flags of [["--opt", "--no-sourcemap"], ["--no-opt"]]) {
  const out = build(dir, "--spa", ...flags);
  for (const name of ["taut_intl.mjs", "near.mjs", "two.mjs"]) check(existsSync(join(out, name)), `${flags}: ${name} is part of the build`);
  check(!existsSync(join(out, "far.mjs")), `${flags}: the file of a server module stays out`);
  const files = (JSON.parse(readFileSync(join(out, "spa_manifest.json"), "utf8")) as { files: { path: string }[] }).files.map((f) => f.path);
  check(files.includes("near.mjs"), `${flags}: the manifest names it: ${files}`);
  await withPage({ "/": out }, async (page) => {
    // A page in the background gets no focus events.
    await page.browser.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await page.open("/index.html");
    await page.until(`document.querySelector("#price")?.textContent === "$1,234.56"`);
    check((await page.run(() => document.querySelector("#words")?.textContent)) === "a+b", `${flags}: a module-level let made of schemas`);
    check((await page.run(() => document.querySelector("#rate")?.textContent)) === "0.0000001", `${flags}: an answer with a field that the type does not name`);
    check((await page.run(() => document.querySelector("#near")?.textContent)) === "42", `${flags}: a helper that imports another`);
    const rows = () => page.run(() => document.querySelectorAll(".row").length);
    await page.run(() => new Promise((done) => setTimeout(done, 200)));
    const filled = await rows();
    check(filled > 10 && filled < 90, `${flags}: the list fills the window and stops: ${filled}`);
    for (let n = filled; n < 90; n += 10) {
      await page.run(() => scrollTo(0, document.body.scrollHeight));
      await page.until(`document.querySelectorAll(".row").length > ${n}`);
    }
    check((await rows()) === 90, `${flags}: scrolling loads the rest`);
    await page.run(() => scrollTo(0, 0));
    for (let i = 0; i < 2; i++) {
      await page.run(() => document.querySelector<HTMLElement>("#open")!.click());
      await page.until(`document.activeElement?.id === "word"`);
      await page.until(`document.activeElement.selectionStart === 0 && document.activeElement.selectionEnd === 5`);
      await page.run(() => document.querySelector<HTMLElement>("#open")!.click());
      await page.until(`document.querySelector("#word") === null`);
    }
    await page.run(() => document.querySelector<HTMLElement>("#open")!.click());
    await page.until(`document.activeElement?.id === "word"`);
    await page.run(() => {
      const field = document.querySelector<HTMLInputElement>("#word")!;
      field.value = "other";
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.until(`document.activeElement?.id === "other"`);
    const dial = (value: string) => page.run((to) => {
      const field = document.querySelector<HTMLInputElement>("#digits")!;
      field.value = to;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);
    const badges = () => page.run(() => Array.from(document.querySelectorAll(".badge"), (el) => el.textContent).join());
    check((await badges()) === "typed 1,word 5", `${flags}: every component shows its arguments: ${await badges()}`);
    // What somebody else writes into an unchanged component stays, because it is not patched.
    await page.run(() => { document.querySelectorAll(".badge")[1]!.firstChild!.nodeValue = "untouched"; });
    for (const [typed, shown] of [["12a", "12"], ["12b", "12"], ["123", "123"], ["x", ""]]) {
      await dial(typed!);
      await page.until(`document.querySelector("#digits").value === ${JSON.stringify(shown)}`);
    }
    check((await badges()) === "typed 5,untouched", `${flags}: only a component with new arguments is patched: ${await badges()}`);
    const nick = await page.run(() => {
      const field = document.querySelector<HTMLInputElement>("#nick")!;
      const shown = [];
      for (const typed of ["Be", "Bee"]) {
        field.value = typed;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        shown.push(field.value);
      }
      return shown.join();
    });
    check(nick === "Be,Bee", `${flags}: the field of one component does not touch that of another: ${nick}`);
  });
}

// A file that is not there is an error, not a page that never starts.
writeFiles(dir, { "src/Shop/Near.tt": NEAR.replace("near.mjs", "gone.mjs") });
const gone = run(bin, ["build", "--spa", "--no-cache", "--out", join(mkTmp(), "d"), dir]);
assert(gone.status !== 0 && `${gone.stdout}${gone.stderr}`.includes("MissingForeignShim"), `a missing file: ${gone.stdout}${gone.stderr}`);
console.log("ok: diff_app_helpers");

// ---- The day in the zone of this computer, which needs no formatter, is the day that the formatter gives ----
const days = `
import { day_in_zone } from ${JSON.stringify(join(TESTS_DIR, "../../packages/taut-intl/runtime/taut_intl.mjs"))};
const zone = process.env.TZ, wrong = [];
const format = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: zone });
// A step that is no whole number of hours, from 1901 to 2100.
for (let at = Date.UTC(1901, 1, 1); at < Date.UTC(2100, 0, 1); at += 313_370_123) {
  const part = Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, value]));
  if (day_in_zone(zone, at) !== part.year + "-" + part.month + "-" + part.day) wrong.push(at);
}
if (day_in_zone(zone, NaN) + day_in_zone(zone, 9e15) !== "") wrong.push("no moment");
console.log(wrong.length, wrong.slice(0, 3).join());
`;
writeFiles(dir, { "days.mjs": days });
// Zones that change the clock at midnight, by half an hour, or that once left out a day.
for (const zone of ["UTC", "America/Sao_Paulo", "Asia/Beirut", "Australia/Lord_Howe", "Pacific/Apia", "Asia/Tbilisi"]) {
  const found = run(process.execPath, [join(dir, "days.mjs")], { env: { ...process.env, TZ: zone } });
  check(found.stdout.trim() === "0", `the day in ${zone}: ${found.stdout} ${found.stderr}`);
}
