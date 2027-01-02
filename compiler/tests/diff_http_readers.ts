// Exercise both sides of the generated HTTP boundary on Node and Bun.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const bin = resolve(process.argv[process.argv.indexOf("--bin") + 1]);
const tmp = mkdtempSync(join(tmpdir(), "taut-readers-"));
try {
  execFileSync(bin, [
    "--std-dir",
    resolve(import.meta.dirname, "../../std"),
    "build",
    "--js",
    "--no-cache",
    "--opt",
    "--out",
    tmp,
    join(import.meta.dirname, "fixtures/browser/readers"),
  ]);
  const load = (file: string) => import(pathToFileURL(join(tmp, file)).href);
  const api = await load("Api.mjs");
  const raw = await load("_internal/Api.mjs");
  const { _Fail } = await load("_runtime.mjs");
  const js = readFileSync(join(tmp, "_internal/Api.mjs"), "utf8");
  // Two functions answer with the same types, which are read by one set of readers.
  for (const helper of ["_httpRead", "_httpErrors", "_in$Api$httpstub$object(", "_in$Api$httpstub$cap("]) {
    assert.equal(js.split("function " + helper).length, 2, helper);
  }
  assert.equal(js.split("function _in$Api$httpstub$S$").length, 3);
  const person = { id: 1, name: "Zoë" };
  const valid = { people: [person], note: "yes" as unknown, count: 5, ratio: 1.25 };
  const text = JSON.stringify(valid);
  const shown = JSON.stringify({ ...valid, note: { tag: "Some", value: "yes" } });
  const fetch =
    (value: unknown, status = 200) =>
    async () => ({
      ok: status === 200,
      status,
      json: async () => value,
    });
  const internal = (fetch: Function) => raw._fn$Api$fetch_info$raw({}, { fetch });
  const wire =
    (body: string | Uint8Array, status = 200) =>
    () =>
      new Response(typeof body === "string" ? body : Uint8Array.from(body), { status });
  const defect =
    (tag = "InvalidResponse") =>
    (e: any) =>
      !!e._tautDefect && e.tag === tag;

  for (const fn of [api.fetch_info, api.fetch_more]) {
    const value = await fn({ fetch: wire(text) });
    assert.equal(JSON.stringify(value), shown);
    assert.ok(Object.isFrozen(value) && Object.isFrozen(value.people[0]));
    const max = await fn({ fetch: wire(text.replace('"count":5', '"count":9007199254740991')) });
    assert.equal(max.count, Number.MAX_SAFE_INTEGER);
    for (const n of [
      "9007199254740991.4",
      "-9007199254740991.4",
      "9007199254740992",
      "1.0",
      "1e0",
      "1e-999",
      "01",
    ]) {
      await assert.rejects(fn({ fetch: wire(text.replace('"count":5', '"count":' + n)) }), defect());
    }
  }
  for (const body of [
    "",
    text + "!",
    text.slice(0, -1),
    text.replace('"id":1', '"id":0'),
    text.replace("Zoë", "\\ud800"),
    text.replace("1.25", "1e999"),
    new Uint8Array([255]),
    '{"extra":' + "[".repeat(32) + "0" + "]".repeat(32) + "," + text.slice(1),
    '{"count":2,' + text.slice(1),
    '{"__proto__":{},' + text.slice(1),
  ]) {
    await assert.rejects(internal(wire(body)), defect());
  }
  const split = new TextEncoder().encode(text);
  const chunks = new ReadableStream({
    start(c) {
      for (const byte of split) c.enqueue(Uint8Array.of(byte));
      c.close();
    },
  });
  assert.equal(JSON.stringify(await api.fetch_info({ fetch: () => new Response(chunks) })), shown);
  assert.equal(chunks.locked, false);
  let cancelled = false;
  const block = new Uint8Array(1024 * 1024).fill(32);
  const oversized = new ReadableStream({
    pull(c) {
      c.enqueue(block);
    },
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(
    internal(() => new Response(oversized)),
    defect(),
  );
  assert.ok(cancelled && !oversized.locked);

  // Each person costs three nodes even if all the entries alias one object.
  await assert.rejects(internal(fetch({ ...valid, people: Array(84000).fill(person) })), defect());
  const negative = new Proxy([], {
    get(a, k) {
      return k === "length" ? -1 : Reflect.get(a, k);
    },
  });
  for (const people of [negative, Array(1), Array(1000001), [Object.create(person)]]) {
    await assert.rejects(internal(fetch({ ...valid, people })), defect());
  }
  let reads = 0;
  const result = await internal(
    fetch({
      ...valid,
      get note() {
        reads++;
        return "yes";
      },
    }),
  );
  assert.equal(reads, 1);
  assert.equal(result.count, 5);
  assert.notEqual(result.people[0], person);
  for (const kind of ["Api.Problem.Offline", "Problem.Offline", "Offline"]) {
    const failure = await internal(fetch({ error: { kind } }, 503));
    assert.ok(failure instanceof _Fail);
    assert.equal(failure.error, raw._EV$Api$Problem$Offline);
  }
  for (const kind of ["roblem.Offline", "Off", "Other.Problem.Offline", "line"]) {
    await assert.rejects(internal(fetch({ error: { kind } }, 503)), defect("RemoteError"));
  }
  const bad = { kind: "Problem.Bad", details: [1] };
  const failure = await internal(fetch({ error: bad }, 400));
  assert.equal(failure.error._0, 1);
  await assert.rejects(internal(fetch({ ...bad, details: Array(1) }, 400)), defect());
  await assert.rejects(
    internal(wire('{"error":{"kind":"Bad","details":[9007199254740991.4]}}', 400)),
    defect(),
  );
  await assert.rejects(internal(wire("not JSON", 500)), defect("RemoteError"));
  await assert.rejects(api.fetch_info({ fetch: wire(JSON.stringify({ error: bad }), 400) }), (e: any) => {
    assert.equal(e.status, 400);
    assert.deepEqual(e.error, bad);
    return true;
  });

  assert.equal(api.read_instant("1970-01-01T00:00:00Z").value, 0);
  assert.equal(api.read_instant("1969-12-31T23:59:59.999Z").value, -1);
  assert.equal(api.read_instant("0000-01-01T00:00:00.000Z").value, -62167219200000);
  assert.equal(api.read_instant("9999-12-31T23:59:59.999Z").value, 253402300799999);
  for (const suffix of ["t00:00:00Z", "T00:00:00z", "T00:00:00.00Z", "T00:00:00.12xZ", "T00:00:00+00:00"]) {
    assert.equal(api.read_instant("2024-02-29" + suffix).error.kind, "Core.Time.TimeParseError.InvalidFormat");
  }
  for (const stamp of ["2023-02-29T00:00:00Z", "2024-01-01T24:00:00Z", "2024-01-01T00:00:60Z"]) {
    assert.equal(api.read_instant(stamp).error.kind, "Core.Time.TimeParseError.OutOfRange");
  }
  for (const bad of [
    "",
    " 2020-02-29",
    "2000-01-01Z",
    "2021-04-31",
    "2023-2-01",
    "2024/02/29",
    "2020-12-31\n",
    "0000-00-01",
    "２０２０-01-01",
    "-001-01-01",
    "1970-01-01T00:00:00.000Z",
  ]) {
    assert.equal(api.read_date(bad).ok, false, bad);
  }
  for (const year of [0, 1, 4, 100, 400, 1600, 1900, 1970, 2000, 2024, 2100, 9999]) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [0, 31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    for (let m = 1; m <= 12; m++)
      for (let d = 0; d <= 32; d++) {
        const s =
          String(year).padStart(4, "0") + "-" + String(m).padStart(2, "0") + "-" + String(d).padStart(2, "0");
        const r = api.read_date(s);
        assert.equal(r.ok, d > 0 && d <= days[m], s);
        if (r.ok) assert.equal(r.value, year * 10000 + m * 100 + d, s);
      }
  }

  // Every wrapped value counts twice towards the limit of 250,000, as the option and as its content.
  mkdirSync(join(tmp, "options/src"), { recursive: true });
  writeFileSync(join(tmp, "options/taut.toml"), '[package]\nname = "options"\nversion = "0.1.0"\nedition = "2026"\n');
  writeFileSync(join(tmp, "options/src/Opts.tt"), `module Opts
realm shared
import Core.Array
import Core.Option
pub remote fn items() -> Array(Option(Unit))
  uses { Async }
  http GET "/api/items"
  auth public
  status { ok: 200 }
`);
  const std = resolve(import.meta.dirname, "../../std");
  execFileSync(bin, ["--std-dir", std, "build", "--js", "--no-cache", "--out", join(tmp, "options/dist"), join(tmp, "options")]);
  const { _fn$Opts$items$raw: items } = await load("options/dist/_internal/Opts.mjs");
  const answer = (n: number) => items({}, { fetch: async () => ({ ok: true, status: 200, json: async () => Array(n).fill({ tag: "Some", value: null }) }) });
  assert.equal((await answer(124999)).length, 124999);
  await assert.rejects(answer(125000), defect());
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
