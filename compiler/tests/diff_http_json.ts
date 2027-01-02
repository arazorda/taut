/** JSON between browser, server and other programs: fractions, what a refused body says, and the exported OpenAPI description. */
import { assert, check, mkTmp, parseBin, RT_DIR, run, writeFiles } from "./helpers/harness.ts";
import { inChrome, serving } from "./helpers/app_server.ts";
import { join } from "node:path";

const bin = parseBin();
const dir = mkTmp("taut_numbers_");
writeFiles(dir, {
  "taut.toml": '[package]\nname = "numbers"\nversion = "0.1.0"\n\n[build]\nmain = "App.Main"\n',
  "index.html": '<!doctype html><html lang="en"><head><title>n</title></head><body><div id="app"></div><script type="module" src="/app.mjs"></script></body></html>',
  "src/App/Api.tt": `module App.Api
realm shared

import Core.Option

pub error Bad =
  | Wrong { field: Text }

pub struct Place { lat: Float64, lon: Float64 }
pub struct Point { station: Text, at: Place, value: Float64, wind: Option(FiniteFloat), past: Array(Float64), count: Int }

pub remote fn halve(x: Float64) -> Float64 fails Bad uses { Async, Write }

pub remote fn add_point(point: Point) -> Point
  fails { Bad }
  uses { Write }
  http POST "/api/points"
  auth public
  status { ok: 200, Bad: 400 }
  idempotent true

pub remote fn add_pair(x: Float64, y: Int) -> Float64
  fails { Bad }
  uses { Write }
  http POST "/api/pairs"
  auth public
  status { ok: 200, Bad: 400 }
  idempotent true
`,
  "src/App/Machine.tt": `module App.Machine
realm shared

pub struct Start { level: Float64, past: Array(Float64) }
pub type UiMsg = | Halve
pub type ServerMsg = | Halved(Float64) | Failed(Text)
pub type Cmd = | AskHalf(Float64)
pub struct State { level: Float64, past: Array(Float64), note: Text }
pub fn init(start: Start) -> (State, Array(Cmd)) = (State { level: start.level, past: start.past, note: "" }, [])
pub fn on_ui(s: State, m: UiMsg) -> (State, Array(Cmd)) = match m { Halve => (s, [Cmd.AskHalf(s.level)]) }
pub fn on_server(s: State, m: ServerMsg) -> (State, Array(Cmd)) = match m {
  Halved(x) => (State { ..s, level: x }, []),
  Failed(why) => (State { ..s, note: why }, []),
}
pub machine Levels { state: State, flags: Start, ui_msg: UiMsg, server_msg: ServerMsg, cmd: Cmd, init: init, on_ui: on_ui, on_server: on_server }
pub view page(s: State) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  div() {
    p(id: "level") { text(Debug.show(s.level)) }
    p(id: "past") { text(Debug.show(s.past)) }
    p(id: "note") { text(s.note) }
    button(id: "halve", kind: Button, on_click: UiMsg.Halve) { "Halve" }
  }
}
`,
  "src/App/Client.tt": `module App.Client
realm client

import App.Api
import App.Machine

fn perform(cmd: App.Machine.Cmd) -> App.Machine.ServerMsg uses { Async, Write } = match cmd {
  App.Machine.Cmd.AskHalf(x) => try { App.Machine.ServerMsg.Halved(App.Api.halve(x: x).await?) } catch { App.Api.Bad.Wrong { field } => App.Machine.ServerMsg.Failed(field) },
}
fn on_defect(info: Text) -> App.Machine.ServerMsg = App.Machine.ServerMsg.Failed(info)
pub export app Site { machine: App.Machine.Levels, view: App.Machine.page, perform: perform, on_defect: on_defect }
`,
  "src/App/Server.tt": `module App.Server
realm server

import Core.Option
import App.Api
import App.Machine
import Std.HttpServer

pub remote fn halve(x: Float64) -> Float64 fails App.Api.Bad uses { Async, Write } = x * 0.5

pub remote fn add_point(point: App.Api.Point) -> App.Api.Point
  fails { App.Api.Bad }
  uses { Write }
  http POST "/api/points"
  auth public
  status { ok: 200, App.Api.Bad: 400 }
  idempotent true
= point

pub remote fn add_pair(x: Float64, y: Int) -> Float64
  fails { App.Api.Bad }
  uses { Write }
  http POST "/api/pairs"
  auth public
  status { ok: 200, App.Api.Bad: 400 }
  idempotent true
= if y == 0 { x } else { x * 2.0 }

pub export fn taut_get_routes() -> Array(Std.HttpServer.GetRoute) = [Std.HttpServer.GetRoute.App { path: "/*", handler: "site_page", app: "App.Client.Site" }]
pub export fn site_page(_request: Std.HttpServer.PageRequest) -> Std.HttpServer.AppPage(App.Machine.Start) = Std.HttpServer.AppPage.Show(App.Machine.Start { level: 0.75, past: [1.5, -2.25, 3.0] })
`,
  "src/App/Main.tt": `module App.Main
realm server

import Core.Option
import Std.HttpServer

pub export fn main() -> Outcome(Std.HttpServer.RunningServer, Text) uses { Host, Async }
= Std.HttpServer.serve_modules(base_dir: "", route_modules: ["App.Server"], opts: Std.HttpServer.ServeOptions { ..Std.HttpServer.default_serve_options(allowed_origin: ""), static_dir: Some("client"), install_signal_handlers: true }).await
`,
});
const tautc = (...args: string[]) => {
  const r = run(bin, args);
  assert(r.status === 0, `tautc ${args.join(" ")}: ${r.stdout}${r.stderr}`);
};
const point = { station: "s", at: { lat: 41.5, lon: -0.25 }, value: 1.5e-7, wind: 2.5 as unknown, past: [0.1, 2, 1e3], count: 3 };
const change = (path: string, value: unknown) => {
  const copy = structuredClone(point) as Record<string, unknown>;
  const keys = path.split(".");
  const at = keys.slice(0, -1).reduce((o, k) => o[k] as Record<string, unknown>, copy);
  if (value === undefined) delete at[keys.at(-1)!];
  else at[keys.at(-1)!] = value;
  return JSON.stringify(copy);
};

tautc("build", "--js", "--no-cache", dir);
for (const flags of [["--opt", "--no-sourcemap"], ["--no-opt"]]) {
  tautc("build", "--spa", ...flags, "--out", join(dir, "dist/client"), dir);
  await serving(dir, async (url, log) => {
    const post = async (path: string, body: string) => {
      const answer = await fetch(`${url}/api/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body });
      return { status: answer.status, body: JSON.parse(await answer.text()) };
    };
    const is = (got: unknown, want: unknown, what: string) => check(JSON.stringify(got) === JSON.stringify(want), `${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
    const refused = async (path: string, body: string, at: string[], message: string) => {
      const got = await post(path, body);
      check(got.status === 422, `${body}: status ${got.status}`);
      is([got.body.issues?.[0]?.path, got.body.issues?.[0]?.message], [at, message], body);
    };
    is(await post("points", JSON.stringify(point)), { status: 200, body: point }, "a struct with fractions");
    is(await post("points", change("wind", null)), { status: 200, body: { ...point, wind: null } }, "no wind");
    is(await post("points", change("wind", undefined)), { status: 200, body: { ...point, wind: null } }, "wind left out");
    is(await post("pairs", '{"x":0.1,"y":0}'), { status: 200, body: 0.1 }, "a fraction among several parameters");
    is(await post("pairs", '{"y":1,"x":-1.25E+2}'), { status: 200, body: -250 }, "an exponent");
    is(await post("pairs", '{"x":7,"y":0}'), { status: 200, body: 7 }, "a whole number");

    // JSON writes a large Float64 as a whole number that no Int can hold.
    for (const x of [2 ** 53, -(2 ** 55), 12345678901234567890]) is(await post("pairs", `{"x":${x},"y":0}`), { status: 200, body: x }, "a large number");
    is(await post("points", change("past", [2 ** 60])), { status: 200, body: { ...point, past: [2 ** 60] } }, "a large number in a list");
    is(await post("points", change("wind", 2 ** 60)), { status: 200, body: { ...point, wind: 2 ** 60 } }, "a large FiniteFloat");
    await refused("points", change("count", 2 ** 60), ["count"], "Expected Int");
    await refused("pairs", `{"x":1${"0".repeat(400)},"y":0}`, ["x"], "Expected Float64");

    await refused("pairs", '{"x":1e999,"y":0}', ["x"], "Expected Float64");
    await refused("pairs", '{"x":"1.5","y":0}', ["x"], "Expected Float64");
    await refused("pairs", '{"x":1.5,"y":0.5}', ["y"], "Expected Int");
    await refused("pairs", '{"x":1.5}', ["y"], "missing body field");
    await refused("pairs", '{"x":1.5,"y":0,"z":1}', ["z"], "unexpected body field");
    await refused("points", change("at.lon", "west"), ["at", "lon"], "Expected Float64");
    await refused("points", change("past.1", "x"), ["past", "1"], "Expected Float64");
    await refused("points", change("wind", "x"), ["wind"], "Expected FiniteFloat");
    await refused("points", change("count", 1.5), ["count"], "Expected Int");
    await refused("points", change("station", undefined), ["station"], "Missing required field 'station'");

    await inChrome(url, async (page) => {
      const shown = (id: string) => page.run((i) => document.getElementById(i)!.textContent, id);
      await page.open("/");
      is([await shown("level"), await shown("past")], ["0.75", "[1.5,-2.25,3]"], "start values");
      for (const half of ["0.375", "0.1875"]) {
        await page.run(() => document.getElementById("halve")!.click());
        await page.until(`document.getElementById("level").textContent === "${half}" || document.getElementById("note").textContent !== ""`);
        is([await shown("level"), await shown("note")], [half, ""], "a remote function takes and returns a fraction");
      }
    });
    check(!log().includes("Defect"), `server log: ${log()}`);
  });
}

// ---- Numbers too large for an exact integer stay Float64 between two Taut programs ----
{
  const rpc = await import(join(RT_DIR, "_taut_rpc.mjs"));
  const rt = await import(join(RT_DIR, "_taut_runtime.mjs"));
  for (const x of [1e20, -(2 ** 53), 2 ** 53 - 1, 1.7976931348623157e308, 5e-324, 0.1]) {
    const back = rt._inFloat(rpc.parseBoundedJson(rpc.rpcJsonStringify(x)), false, false);
    check(back === x, `${x} comes back as ${String(back)}`);
  }
  check(rpc.rpcJsonStringify(2n ** 64n) === "18446744073709551616", "a BigInt keeps its digits");
  for (const raw of [{}, { "taut.float": 1.5 }, [1.5]]) check(rt._inFloat(raw, false, false)._bf === true, `${JSON.stringify(raw)} is no Float64`);
}

// ---- tautc openapi describes what the server takes and sends ----
{
  const dir = mkTmp("taut_openapi_");
  writeFiles(dir, {
    "taut.toml": '[package]\nname = "va"\nversion = "2.0.0"\n',
    "src/Api.tt": `module Api
realm shared
import Core.Option
pub type Grade = | Good | Poor
pub type Sky = | Clear | Rain(Float64) | Snow { depth: Int } | Both(Int, Text)
pub error Bad =
  | Gone
  | At(Int)
  | Pair(Int, Int)
  | Why { text: Text }
pub error Plain = | Nope
pub struct Empty {}
pub domain Small = Int in 0..=9
pub remote fn look(grade: Grade, sky: Sky, both: (Int, Text), small: Small, none: Option(Grade), rec: { a: Int }, price: Decimal53(2)) -> Array(Sky)
  fails { Bad, Plain }
  uses { Write }
  http POST "/look"
  auth public
  status { ok: 200, Bad: 400, Plain: 404 }
  idempotent true
`,
    "src/Server.tt": `module Server
realm server
import Api
import Core.Option
pub remote fn look(grade: Api.Grade, sky: Api.Sky, both: (Int, Text), small: Api.Small, none: Option(Api.Grade), rec: { a: Int }, price: Decimal53(2)) -> Array(Api.Sky)
  fails { Api.Bad, Api.Plain }
  uses { Write }
  http POST "/look"
  auth public
  status { ok: 200, Api.Bad: 400, Api.Plain: 404 }
  idempotent true
= if rec.a == 1 { fail Api.Bad.Gone } else if rec.a == 2 { fail Api.Bad.At(5) } else if rec.a == 3 { fail Api.Bad.Why { text: "x" } } else if rec.a == 4 { fail Api.Plain.Nope } else if rec.a == 5 { fail Api.Bad.Pair(1, 2) } else { [sky, Api.Sky.Clear, Api.Sky.Rain(1.5), Api.Sky.Snow { depth: 2 }, Api.Sky.Both(1, "b")] }
`,
  });
  tautc("build", "--js", "--no-cache", dir);
  const exported = run(bin, ["openapi", dir]);
  check(exported.status === 0, `openapi: ${exported.stderr}`);
  type Schema = { [key: string]: any };
  const doc = JSON.parse(exported.stdout) as Schema;
  check(`${doc.info.title} ${doc.info.version} ${Object.keys(doc.paths)}` === "va 2.0.0 /look", `what is described: ${JSON.stringify(doc.info)} ${Object.keys(doc.paths)}`);
  check(Object.keys(doc.components.schemas).sort().join() === "Api.Bad,Api.Grade,Api.Plain,Api.Sky,Api.Small", `only types in use: ${Object.keys(doc.components.schemas)}`);

  const fits = (v: any, s: Schema): boolean => {
    if (s.$ref) return fits(v, doc.components.schemas[s.$ref.split("/").at(-1)]);
    if (s.anyOf) return s.anyOf.some((one: Schema) => fits(v, one));
    if (s.oneOf) return s.oneOf.filter((one: Schema) => fits(v, one)).length === 1;
    if ("const" in s) return v === s.const;
    if (s.enum && !s.enum.includes(v)) return false;
    switch (s.type) {
      case "null": return v === null;
      case "string": return typeof v === "string" && (!s.pattern || new RegExp(s.pattern).test(v));
      case "integer": return Number.isInteger(v) && v >= (s.minimum ?? v) && v <= (s.maximum ?? v);
      case "number": return typeof v === "number";
      case "array": return Array.isArray(v) && v.every((x, i) => fits(x, s.prefixItems?.[i] ?? s.items)) && v.length >= (s.prefixItems?.length ?? 0);
      case "object": return typeof v === "object" && v !== null && !Array.isArray(v) && (s.required ?? []).every((k: string) => Object.hasOwn(v, k))
        && (!s.properties || Object.keys(v).every((k) => s.properties[k] && fits(v[k], s.properties[k])));
    }
    throw new Error(`unknown schema ${JSON.stringify(s)}`);
  };
  const { look_route } = await import(join(dir, "dist/Server.mjs"));
  const operation = doc.paths["/look"].post;
  const json = (holder: Schema) => holder.content["application/json"].schema;
  const base = { grade: "Good", sky: { tag: "Rain", value: 1.5 }, both: [1, "a"], small: 3, none: "Good", rec: { a: 0 }, price: "1.50" };
  const requests: [object, number][] = [
    [{}, 200], [{ sky: { tag: "Clear" } }, 200], [{ sky: { tag: "Snow", depth: 2 } }, 200], [{ sky: { tag: "Both", values: [1, "b"] } }, 200], [{ none: null }, 200], [{ none: undefined }, 200], [{ price: "-0.05" }, 200],
    [{ sky: "Clear" }, 422], [{ sky: { tag: "Snow", value: { depth: 2 } } }, 422], [{ sky: { tag: "Both", value: [1, "b"] } }, 422], [{ grade: { tag: "Good" } }, 422], [{ grade: "Best" }, 422],
    [{ none: "None" }, 422], [{ none: { tag: "None" } }, 422], [{ none: { tag: "Some", value: "Good" } }, 422], [{ price: "1.5" }, 422], [{ price: "1.555" }, 422], [{ price: 1.5 }, 422], [{ small: 10 }, 422], [{ small: 1.5 }, 422], [{ both: [1] }, 422], [{ more: 1 }, 422],
    [{ rec: { a: 1 } }, 400], [{ rec: { a: 2 } }, 400], [{ rec: { a: 3 } }, 400], [{ rec: { a: 4 } }, 404], [{ rec: { a: 5 } }, 400],
  ];
  for (const [change, status] of requests) {
    const body = JSON.parse(JSON.stringify({ ...base, ...change }));
    const answer = await look_route.handler({ body });
    const what = JSON.stringify(change);
    check(answer.status === status, `${what}: ${JSON.stringify(answer)}`);
    check(fits(body, json(operation.requestBody)) === (status !== 422), `${what}: the description says otherwise`);
    if (status === 422) continue;
    const sent = JSON.parse(JSON.stringify(answer.ok ? answer.value : { error: answer.error }));
    check(fits(sent, json(operation.responses[status])), `${what}: ${JSON.stringify(sent)} does not fit its description`);
  }

  writeFiles(dir, { "src/Api.tt": "module Api\nrealm shared\npub fn f() -> Int = true\n" });
  const broken = run(bin, ["openapi", dir]);
  check(broken.status === 1 && broken.stdout === "" && broken.stderr.includes("[UnknownType] src/Server.tt:5:27"), `a broken project: ${broken.status} ${broken.stdout} ${broken.stderr}`);
}

// ---- An Option is null or the bare value, in every shape of type, between all clients and servers ----
{
  const dir = mkTmp("taut_null_");
  const types = `pub opaque type Name = Text
  invariant Text.utf16_len(self) > 0
pub struct Page(a) { next: Option(a), list: Array(Option(a)) }
pub struct Tree { label: Option(Text), left: Option(Tree), rest: Array(Tree) }
pub type Shape = | Dot | Box { title: Option(Text) } | One(Option(Int)) | Two(Option(Int), Text)
pub error Bad = | Why { at: Option(Int) }
pub struct All { name: Option(Name), deep: Option(Option(Int)), none: Option(Unit), page: Page(Decimal53(2)), tree: Tree, shapes: Array(Shape), pair: Option((Int, Text)), map: Core.Map.Map(Text, Option(Int)), set: Core.Set.Set(Int), unit: Unit, toString: Option(Int) }
`;
  const route = (q: string) => `pub remote fn send(all: ${q}All) -> ${q}All
  fails { ${q}Bad }
  uses { Async, Write }
  http POST "/send"
  auth public
  status { ok: 200, ${q}Bad: 400 }
  idempotent true
`;
  const route2 = (q: string) => `pub remote fn pick(id: Option(Int), shape: Option(${q}Shape)) -> Option(${q}Shape)
  fails { ${q}Bad }
  uses { Async, Write }
  http POST "/pick"
  auth public
  status { ok: 200, ${q}Bad: 400 }
  idempotent true
`;
  writeFiles(dir, {
    "src/Api.tt": `module Api\nrealm shared\nimport Core.Option\nimport Core.Map\nimport Core.Set\nimport Core.Text\n${types}${route("")}${route2("")}`,
    "src/Server.tt": `module Server\nrealm server\nimport Api\nimport Core.Option\n${route("Api.")}= all\n${route2("Api.")}= match id { None => shape, Some(at) => fail Api.Bad.Why { at: if at == 0 { None } else { Some(at) } } }\n`,
  });
  tautc("build", "--js", "--no-cache", "--out", join(dir, "dist"), dir);
  const load = (file: string) => import(join(dir, "dist", file));
  const [{ send_route, pick_route }, api, raw] = await Promise.all([load("Server.mjs"), load("Api.mjs"), load("_internal/Api.mjs")]);
  const some = (value: unknown) => ({ tag: "Some", value });
  const none = { tag: "None" };
  const tree = (label: unknown, left: unknown, rest: unknown[]) => ({ label, left, rest });
  const json = {
    name: "a", deep: some(null), none: some(null), page: { next: "1.50", list: [null, "2.00"] }, tree: tree("x", tree(null, null, []), [tree("y", null, [])]),
    shapes: ["Dot", { tag: "Box", title: null }, { tag: "Box", title: "t" }, { tag: "One", value: null }, { tag: "Two", values: [3, "x"] }].map((s) => (s === "Dot" ? { tag: "Dot" } : s)),
    pair: [1, "b"], map: [["a", null], ["b", 2]], set: [1, 5], unit: null, toString: null,
  };
  const js = {
    name: some("a"), deep: some(none), none: some(undefined), page: { next: some("1.50"), list: [none, some("2.00")] }, tree: tree(some("x"), some(tree(none, none, [])), [tree(some("y"), none, [])]),
    shapes: [{ tag: "Dot" }, { tag: "Box", title: none }, { tag: "Box", title: some("t") }, { tag: "One", value: none }, { tag: "Two", values: [some(3), "x"] }],
    pair: some([1, "b"]), map: new Map([["a", none], ["b", some(2)]]), set: new Set([1, 5]), unit: undefined, toString: none,
  };
  const same = (got: unknown, want: unknown, what: string) => check(JSON.stringify(got) === JSON.stringify(want), `${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  const reply = async (r: any, body: string) => {
    const answer = await r.handler({ body: JSON.parse(body) });
    return new Response(JSON.stringify(answer.ok ? answer.value : { error: answer.error }), { status: answer.status });
  };
  const sent: string[] = [];
  const fetch = (r: any) => async (_url: string, init: any) => {
    sent.push(init.body);
    return reply(r, init.body);
  };
  const served = await send_route.handler({ body: json });
  same(served.value ?? served, json, "the server");
  const sparse = { ...json, page: { list: [] }, tree: { rest: [] }, shapes: [{ tag: "Box" }] } as Record<string, unknown>;
  for (const key of ["name", "pair", "toString"]) delete sparse[key];
  const filled = { ...json, name: null, page: { next: null, list: [] }, tree: tree(null, null, []), shapes: [{ tag: "Box", title: null }], pair: null };
  const short = await send_route.handler({ body: sparse });
  same(short.value ?? short, filled, "fields left out");
  for (const key of ["deep", "none", "map"]) check((await send_route.handler({ body: { ...json, [key]: undefined } })).status === 422, `${key} may not be undefined`);
  for (const change of [{ name: some("a") }, { name: "" }, { deep: null }, { deep: 1 }, { shapes: [{ tag: "One" }] }, { shapes: [{ tag: "Two", values: ["x"] }] }]) {
    check((await send_route.handler({ body: { ...json, ...change } })).status === 422, `${JSON.stringify(change)} is accepted`);
  }

  const inside = await raw["_fn$Api$send$raw"]({}, served.ok && send_route.decodeBody(json).value.all, { fetch: fetch(send_route) });
  same(JSON.parse(sent.pop()!), json, "what the typed client sends");
  same(send_route.encodeResponse(inside), json, "what the typed client reads");
  const read = await api.send(js, { fetch: fetch(send_route) });
  const plain = (v: any) => ({ ...v, map: [...v.map], set: [...v.set] });
  same(plain(read), plain(js), "what the public client reads");
  same(JSON.parse(sent.pop()!), json, "what the public client sends");
  same(await api.pick(none, some({ tag: "One", value: some(2) }), { fetch: fetch(pick_route) }), some({ tag: "One", value: some(2) }), "an optional result");
  same(JSON.parse(sent.pop()!), { id: null, shape: { tag: "One", value: 2 } }, "optional parameters");
  same((await pick_route.handler({ body: {} })).value, null, "parameters left out");
  for (const [id, at] of [[0, null], [7, 7]]) same((await pick_route.handler({ body: { id } })).error.details, { at }, "an error");
  const failure = await raw["_fn$Api$pick$raw"]({}, pick_route.decodeBody({ id: 7 }).value.id, pick_route.decodeBody({}).value.shape, { fetch: fetch(pick_route) });
  check(failure.error.at._0 === 7, `the typed client reads an error: ${JSON.stringify(failure)}`);
  const refused = await api.send({ ...js, name: "a" }, { fetch: fetch(send_route) }).then(() => null, (e: any) => e.boundaryError);
  check(refused?.details?.path === ".name", `a wrong argument: ${JSON.stringify(refused)}`);
  check(sent.length === 1, "a wrong argument is not sent");

  const exported = run(bin, ["openapi", dir]);
  const all = JSON.parse(exported.stdout).components.schemas["Api.All"];
  same(all.required, ["deep", "none", "page", "tree", "shapes", "map", "set", "unit"], "what the description requires");
  const nullable = (schema: unknown) => ({ anyOf: [schema, { type: "null" }] });
  same(all.properties.map, { type: "array", items: { type: "array", prefixItems: [{ type: "string" }, nullable({ type: "integer" })] } }, "a described map");
  same(all.properties.deep, { oneOf: [{ type: "object", properties: { tag: { const: "None" } }, required: ["tag"], additionalProperties: false }, { type: "object", properties: { tag: { const: "Some" }, value: nullable({ type: "integer" }) }, required: ["tag", "value"], additionalProperties: false }] }, "a described nested option");
}
