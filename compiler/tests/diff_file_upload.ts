/**
 * Files from `input(kind: "file", on_files: ...)` through a `remote fn` to `Std.Host.ServerFile`, without
 * hand-written JS, and the calls that the server refuses.
 */
import { assert, check, mkTmp, parseBin, run, writeFiles } from "./helpers/harness.ts";
import { inChrome, serving } from "./helpers/app_server.ts";
import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const bin = parseBin();
const tautc = (...args: string[]) => {
  const r = run(bin, args);
  assert(r.status === 0, `tautc ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout;
};

const files = (saveDir: string): Record<string, string> => ({
  "taut.toml": '[package]\nname = "up"\nversion = "0.1.0"\n\n[build]\nmain = "Up.Main"\n',
  "src/Up/Api.tt": `module Up.Api
realm shared
import Core.Option
import Std.File

pub error SendError = | Refused(Text)
pub struct Receipt { title: Text, photo: Std.File.File, extra: Option(Std.File.File) }

pub remote fn send(receipt: Receipt, more: Array(Std.File.File)) -> Text
  fails SendError
  uses { Async, Write }
pub remote fn plain(title: Text) -> Text
  uses { Async, Write }
`,
  "src/Up/Page.tt": `module Up.Page
realm shared
import Core.Array
import Core.Option
import Std.File
import Up.Api

pub struct State { files: Array(Std.File.File), note: Text }
pub type Msg = | Picked(Array(Std.File.File)) | Send
pub type Reply = | Done(Text)
pub type Cmd = | Upload(Up.Api.Receipt, Array(Std.File.File))

pub fn init() -> (State, Array(Cmd)) = (State { files: [], note: "" }, [])
pub fn on_ui(s: State, msg: Msg) -> (State, Array(Cmd)) = match msg {
  Msg.Picked(files) => (State { ..s, files: files, note: "picked" }, []),
  Msg.Send => match Array.first(s.files) {
    Some(photo) => (State { ..s, note: "sending" }, [Cmd.Upload(Up.Api.Receipt { title: "trip", photo: photo, extra: if Array.len(s.files) > 1 { Some(Array.get(s.files, 1)) } else { None } }, s.files)]),
    None => (s, []),
  },
}
pub fn on_server(s: State, msg: Reply) -> (State, Array(Cmd)) = match msg {
  Reply.Done(text) => (State { ..s, note: text }, []),
}
pub machine Up { state: State, ui_msg: Msg, server_msg: Reply, cmd: Cmd, init: init, on_ui: on_ui, on_server: on_server }

test "a picked file is an ordinary value" = {
  let photo = Std.File.sample(name: "a.png", media_type: "image/png", size: 3)
  let (s, _cmds) = on_ui(s: State { files: [], note: "" }, msg: Msg.Picked([photo]))
  let (_sent, cmds) = on_ui(s: s, msg: Msg.Send)
  Assert.that(cmds == [Cmd.Upload(Up.Api.Receipt { title: "trip", photo: photo, extra: None }, [photo])], "sent")
}

pub view page(s: State) -> View(Msg) content { Flow, Phrasing, Interactive, Form, Label } = {
  label(html_for: "file") { text("Photos") }
  input(id: "file", kind: "file", accept: "image/*", multiple: true, on_files: Msg.Picked)
  for file in s.files key file.id { p(class: "file") { text(file.name ++ " " ++ file.media_type ++ " " ++ Debug.show(file.size)) } }
  button(id: "send", kind: Button, on_click: Msg.Send) { text("Send") }
  p(id: "out") { text(s.note) }
}
`,
  "src/Up/Client.tt": `module Up.Client
realm client
import Up.Api
import Up.Page
fn on_defect(info: Text) -> Up.Page.Reply = Up.Page.Reply.Done("defect " ++ info)
fn perform(cmd: Up.Page.Cmd) -> Up.Page.Reply uses { Async, Write } = match cmd {
  Up.Page.Cmd.Upload(receipt, more) => try { Up.Page.Reply.Done(Up.Api.send(receipt: receipt, more: more).await?) } catch {
    Up.Api.SendError.Refused(why) => Up.Page.Reply.Done("refused " ++ why),
  },
}
pub export app Main { machine: Up.Page.Up, view: Up.Page.page, perform: perform, on_defect: on_defect }
`,
  "src/Up/Server.tt": `module Up.Server
realm server
import Core.Array
import Core.Bytes
import Core.Option
import Std.File
import Std.Host.ServerFile
import Std.HttpServer
import Up.Api

pub remote fn plain(title: Text) -> Text uses { Async, Write } = title

fn why(e: Std.Host.ServerFile.FileError) -> Text = match e {
  Std.Host.ServerFile.FileError.Gone => "gone",
  Std.Host.ServerFile.FileError.TooLarge => "too large",
  Std.Host.ServerFile.FileError.NotSaved(reason) => reason,
}

pub remote fn send(receipt: Up.Api.Receipt, more: Array(Std.File.File)) -> Text
  fails Up.Api.SendError
  uses { Async, Write, Host }
= {
  match Std.Host.ServerFile.save(receipt.photo, path: ${JSON.stringify(saveDir + "/photo")}).await {
    Ok(_saved) => (),
    Fail(e) => fail Up.Api.SendError.Refused(why(e: e)),
  }
  let extra = match receipt.extra {
    Some(file) => match Std.Host.ServerFile.read(file, max_bytes: 100).await {
      Ok(bytes) => Core.Bytes.to_hex(b: bytes),
      Fail(e) => why(e: e),
    },
    None => "none",
  }
  receipt.title ++ "|" ++ receipt.photo.name ++ "|" ++ receipt.photo.media_type ++ "|" ++ Debug.show(receipt.photo.size) ++ "|" ++ extra ++ "|" ++ Debug.show(Array.len(more))
}

pub export fn taut_get_routes() -> Array(Std.HttpServer.GetRoute)
= [
  Std.HttpServer.GetRoute.App { path: "/", handler: "home", app: "Up.Client.Main" },
  Std.HttpServer.GetRoute.File { path: "/saved/{name}", handler: "saved" },
]
pub export fn saved(r: Std.HttpServer.PageRequest) -> Std.HttpServer.FileResponse = {
  let of = fn(fields: Array(Std.HttpServer.Field), name: Text) => Array.fold(fields, init: "", step: fn(found, field) => if field.name == name { field.value } else { found })
  let as_name = of(r.query, "as")
  let kind = of(r.query, "type")
  if as_name == "nothing" {
    Std.HttpServer.FileResponse.Missing
  } else {
    Std.HttpServer.FileResponse.Send { dir: ${JSON.stringify(saveDir)}, file: of(r.params, "name"), download: if as_name == "" { None } else { Some(as_name) }, headers: if kind == "" { [] } else { [Std.HttpServer.Field { name: "content-type", value: kind }] } }
  }
}
pub export fn home(_r: Std.HttpServer.PageRequest) -> Std.HttpServer.AppPage(Unit) = Std.HttpServer.AppPage.Show(())
`,
  "src/Up/Main.tt": `module Up.Main
realm server
import Core.Option
import Std.HttpServer
pub export fn main() -> Outcome(Std.HttpServer.RunningServer, Text) uses { Host, Async }
= Std.HttpServer.serve_modules(base_dir: "", route_modules: ["Up.Server"], opts: Std.HttpServer.ServeOptions { ..Std.HttpServer.default_serve_options(allowed_origin: ""), static_dir: Some("web"), install_signal_handlers: true, upload_limits: Std.HttpServer.MultipartLimits { max_file_bytes: 300_000, max_files: 3, max_field_bytes: 2_000 } }).await
`,
});

const dir = mkTmp("taut_upload_");
const photo = Uint8Array.from({ length: 250_000 }, (_, i) => (i * 7) ^ (i >> 8));
const name = `h\u00e9 "1".png`;
writeFiles(dir, files(dir));
writeFileSync(join(dir, name), photo);
writeFileSync(join(dir, "b.txt"), "hi!\r\n");
symlinkSync("/etc/hostname", join(dir, "link"));
tautc("test", dir);
// A folder of its own: the same suite may run on the other engine at the same time.
const temp = mkTmp("taut_upload_tmp_");

for (const link of [[], ["--link-runtime"]]) {
  tautc("build", "--js", "--no-cache", ...link, "--opt", dir);
  tautc("build", "--spa", "--opt", "--no-sourcemap", "--out", join(dir, "dist/web"), dir);
  const scripts = readdirSync(join(dir, "dist/web")).filter((file) => file.endsWith(".mjs"));
  check(scripts.join() === "app.mjs", `one browser script: ${scripts}`);

  await serving(dir, async (url, log) => {
    const home = await (await fetch(url)).text();
    await inChrome(url, async (page) => {
      await page.open("/");
      await page.pick("#file", [join(dir, name), join(dir, "b.txt")]);
      await page.until(`document.querySelectorAll(".file").length === 2`);
      const shown = await page.run(() => Array.from(document.querySelectorAll(".file"), (el) => el.textContent));
      check(shown.join() === `${name} image/png 250000,b.txt text/plain 5`, `picked: ${shown}`);
      await page.run(() => document.querySelector<HTMLElement>("#send")!.click());
      await page.until(`!/^(picked|sending)$/.test(document.querySelector("#out").textContent)`);
      const out = await page.run(() => document.querySelector("#out")!.textContent);
      check(out === `trip|${name}|image/png|250000|6869210d0a|2`, `the server reads them: ${out}`);
      check(Buffer.compare(readFileSync(join(dir, "photo")), photo) === 0, "the saved bytes are the same");
    });
    // ---- `GetRoute.File` ----
    const plain = await fetch(`${url}/saved/photo`);
    check(Buffer.compare(new Uint8Array(await plain.arrayBuffer()), photo) === 0, "the file comes back byte for byte");
    check(plain.headers.get("content-type") === "application/octet-stream" && plain.headers.get("x-content-type-options") === "nosniff", "an unknown type is not guessed");
    check((await fetch(`${url}/saved/b.txt`)).headers.get("content-type") === "text/plain; charset=utf-8", "the type follows the ending");
    const cached = await fetch(`${url}/saved/photo`, { headers: { "if-none-match": plain.headers.get("etag")! } });
    check(cached.status === 304, `a known file is not sent again: ${cached.status}`);
    const head = await fetch(`${url}/saved/photo`, { method: "HEAD" });
    check(head.status === 200 && head.headers.get("content-length") === "250000", "HEAD gives the size");
    const named = await fetch(`${url}/saved/photo?type=image/png&as=${encodeURIComponent(`h\u00e9 "1"\r\n.png`)}`);
    const disposition = named.headers.get("content-disposition");
    check(named.headers.get("content-type") === "image/png" && disposition === `attachment; filename="h_ _1___.png"; filename*=UTF-8''h%C3%A9%20%221%22%0D%0A.png`, `a download name: ${disposition}`);
    check((await fetch(`${url}/saved/photo?type=text/html`)).headers.get("content-security-policy") === "sandbox", "an uploaded page cannot run scripts");
    for (const missing of ["nope", "link", "src", "%2e", "..%2f..%2fetc%2fpasswd", "photo?as=nothing", "a%2Fb"]) {
      const answer = await fetch(`${url}/saved/${missing}`);
      check(answer.status === 404 || answer.status === 403 && missing.startsWith(".."), `no such file: ${missing} ${answer.status}`);
    }
    check(home.includes('type="file"') && home.includes('accept="image/*"'), `the input is in the page: ${home}`);

    const address = `${url}/_taut/rpc/Up.Api`;
    const one = { id: "f1", name: "a", media_type: "image/png", size: 1 };
    const call = (args: unknown, fn = "send") => JSON.stringify({ fn: `Up.Api.${fn}`, args });
    const args = { receipt: { title: "t", photo: one, extra: { tag: "None" } }, more: [] as unknown[] };
    const form = (fields: [string, string | Blob][]) => {
      const body = new FormData();
      for (const [key, value] of fields) typeof value === "string" ? body.append(key, value) : body.append(key, value, "x");
      return body;
    };
    const post = async (body: FormData | string, fn = "send", headers: Record<string, string> = {}) => {
      const r = await fetch(`${address}/${fn}`, { method: "POST", body, headers: typeof body === "string" ? { "content-type": "application/json", ...headers } : headers });
      return `${r.status} ${await r.text()}`;
    };
    const blob = (size: number) => new Blob([new Uint8Array(size)], { type: "image/gif" });
    const cases: [string, Promise<string>, RegExp][] = [
      ["what was sent counts, not what was claimed", post(form([["f1", blob(9)], ["call", call(args)]])), /^200 .*"t\|a\|image\/gif\|9\|none\|0"/],
      ["a file without contents", post(form([["call", call(args)]])), /^400 .*no contents/],
      ["a file in a JSON call", post(call(args)), /^400 .*no contents/],
      ["a file over the limit", post(form([["call", call(args)], ["f1", blob(300_001)]])), /^413 /],
      ["too many files", post(form([["call", call(args)], ...["f1", "f2", "f3", "f4"].map((id): [string, Blob] => [id, blob(1)])])), /^413 /],
      ["the same file twice", post(form([["f1", blob(1)], ["f1", blob(1)]])), /^400 /],
      ["a field that is not the call", post(form([["other", "1"]])), /^400 /],
      ["arguments that are not JSON", post(form([["call", "{"]])), /^422 /],
      ["no call at all", post(form([["f1", blob(1)]])), /^400 /],
      ["a wrong type beside a file", post(form([["f1", blob(1)], ["call", call({ ...args, more: 1 })]])), /^400 /],
      ["a script of another site", post(form([["f1", blob(1)], ["call", call(args)]]), "send", { cookie: "a=b", origin: "https://evil.test" }), /^403 /],
      ["a form for a function without files", post(form([["call", call({ title: "x" }, "plain")]]), "plain"), /^415 /],
      ["a function without files", post(call({ title: "x" }, "plain"), "plain"), /^200 /],
    ];
    for (const [what, answer, expected] of cases) check(expected.test(await answer), `${what}: ${await answer}`);
    check(!log().includes("Defect"), `server log: ${log()}`);
  }, { TMPDIR: temp });
}
check(readdirSync(temp).length === 0, `temporary files are gone: ${readdirSync(temp)}`);
check(existsSync(join(dir, "photo")), "a saved file stays");

// ---- Refused programs ----
for (const [what, file, from, to, message] of [
  ["a handler for another type", "src/Up/Page.tt", "on_files: Msg.Picked", "on_files: fn(t) => Msg.Picked(t ++ t)", "TypeMismatch"],
  ["on_files on a button", "src/Up/Page.tt", "button(id:", "button(on_files: Msg.Picked, id:", "InvalidEventTarget"],
  ["files on an http route", "src/Up/Api.tt", "  fails SendError\n  uses { Async, Write }", "  fails SendError\n  uses { Async, Write }\n  http POST \"/send\"\n  auth public", "RemoteFileForbidden"],
] as const) {
  const bad = mkTmp("taut_upload_bad_");
  const project = files(bad);
  check(project[file].includes(from), `${what}: fixture`);
  writeFiles(bad, { ...project, [file]: project[file].replace(from, to) });
  const r = run(bin, ["check", bad]);
  check(r.status !== 0 && (r.stdout + r.stderr).includes(message), `${what}: ${r.stdout}${r.stderr}`);
}
