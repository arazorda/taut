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
pub struct State { is_open: Bool, word: Text, count: Int, rows: Int }
@derive(Schema)
struct Rate { rate: Float64 }
pub type Seen = | Seen(Bool)
pub type Msg = | Open | Typed(Text)
fn upto(n: Int, _ done: Array(Int)) -> Array(Int) requires 0 <= Array.len(done) && Array.len(done) <= n decreases n - Array.len(done) = if Array.len(done) == n { done } else { upto(n: n, Array.push(done, value: Array.len(done))) }
let words: Schema(Array(Text)) = Array.schema(Text.schema)
fn init() -> (State, Array(Never)) = (State { is_open: false, word: "first", count: 0, rows: 10 }, [])
fn update(s: State, msg: Msg) -> (State, Array(Never)) = match msg {
  Msg.Open => (State { ..s, is_open: !s.is_open }, []),
  Msg.Typed(word) => (State { ..s, word: word, count: s.count + 1 }, []),
}
fn server(s: State, m: Seen) -> (State, Array(Never)) = match m {
  Seen.Seen(is_in) => (if is_in && s.rows < 90 { State { ..s, rows: s.rows + 10 } } else { s }, []),
}
fn subs(s: State) -> Array(Std.Ui.Sub.Sub(Seen)) = if s.rows < 90 { [Std.Ui.Sub.in_view("end " ++ Int.to_text(s.rows), id: "end", msg: fn(v) => Seen.Seen(v))] } else { [] }
machine Shop { state: State, ui_msg: Msg, server_msg: Seen, cmd: Never, init: init, on_ui: update, on_server: server }
view screen(s: State) -> View(Msg) content { Flow, Phrasing, Interactive, Label } = {
  div() {
    p(id: "price") { text(TautIntl.Show.money(locale: "en-US", currency: "USD", digits: 2, minor: 123456)) }
    p(id: "words") { text(match Json.parse(words, "[\\"a\\",\\"b\\"]") { Some(xs) => Text.join(xs, "+"), None => "none" }) }
    p(id: "rate") { text(match Std.Http.decode_json(schema: Rate.schema, raw: "{\\"base\\":\\"EUR\\",\\"rate\\":0.0000001}") { Ok(r) => Float64.to_text(r.rate), Fail(_why) => "none" }) }
    p(id: "near") { text(Int.to_text(Shop.Near.twice(21))) }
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
  });
}

// A file that is not there is an error, not a page that never starts.
writeFiles(dir, { "src/Shop/Near.tt": NEAR.replace("near.mjs", "gone.mjs") });
const gone = run(bin, ["build", "--spa", "--no-cache", "--out", join(mkTmp(), "d"), dir]);
assert(gone.status !== 0 && `${gone.stdout}${gone.stderr}`.includes("MissingForeignShim"), `a missing file: ${gone.stdout}${gone.stderr}`);
console.log("ok: diff_app_helpers");
