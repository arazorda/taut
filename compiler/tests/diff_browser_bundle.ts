// node|bun compiler/tests/diff_browser_bundle.ts --bin /path/to/tautc
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { createTautHttpServer } from "../../std/runtime/_taut_http_server.mjs";

const bin = resolve(process.argv[process.argv.indexOf("--bin") + 1]);
const fixture = join(import.meta.dirname, "fixtures/browser");
const tmp = mkdtempSync(join(tmpdir(), "taut-spa-"));
try {
  for (const [app, gzip, br, requests] of [
    ["counter", 3100, 2800, 4], ["http", 10400, 9400, 7],
  ] as const) {
    const dir = join(tmp, app);
    const report = JSON.parse(execFileSync(bin, ["--std-dir", resolve(import.meta.dirname, "../../std"),
      "build", "--spa", "--opt", "--no-sourcemap", "--json", "--out", dir, join(fixture, app)], {encoding: "utf8"}));
    const manifest = JSON.parse(readFileSync(join(dir, "spa_manifest.json"), "utf8"));
    assert.equal(report.compression, "gzip-9/br-11");
    const files = manifest.files.filter((f: any) => f.path.endsWith(".mjs"));
    for (const f of files) {
      const js = readFileSync(join(dir, f.path), "utf8");
      assert.doesNotMatch(js, /hydrate\(|_hE\(|_reset=|_hq[0-9]+|\._ru/);
    }
    assert.equal(files.length, report.js_requests);
    assert.ok(files.length <= requests);
    for (const [key, limit] of [["gzip_bytes", gzip], ["brotli_bytes", br]] as const) {
      const n = files.reduce((sum: number, f: any) => sum + f[key], 0);
      assert.equal(n, report["js_" + key]);
      assert.ok(n <= limit, app + " " + key + " " + n + " exceeds " + limit);
    }
    const serve = createTautHttpServer({staticDir: dir, spaFallback: "index.html"});
    const get = (enc: string, path = "/app.mjs", method = "GET", tag = "") =>
      serve(new Request("http://localhost" + path, { method, headers: {"accept-encoding": enc, "if-none-match": tag} }));
    const raw = readFileSync(join(dir, "app.mjs"));
    const tags = new Set();
    for (const [enc, coding] of [["", null], ["*", "br"], ["br;q=0.1, GZIP", "gzip"],
      ["br;q=0, *;q=1", "gzip"], ["br;q=0.3, identity;q=1", null], ["gzip,br", "br"]] as const) {
      const res = await get(enc);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-encoding"), coding);
      assert.match(res.headers.get("content-type")!, /javascript/);
      assert.equal(res.headers.get("vary"), "Accept-Encoding");
      assert.equal(res.headers.get("cache-control"), "no-cache");
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      const bytes = Buffer.from(await res.arrayBuffer());
      assert.equal(+res.headers.get("content-length")!, bytes.length);
      assert.deepEqual(coding === "br" ? brotliDecompressSync(bytes) : coding ? gunzipSync(bytes) : bytes, raw);
      const tag = res.headers.get("etag")!;
      tags.add(tag);
      const head = await get(enc, "/app.mjs", "HEAD");
      assert.equal(head.body, null);
      assert.equal(head.headers.get("content-length"), String(bytes.length));
      assert.equal((await get(enc, "/app.mjs", "GET", '"other", W/' + tag)).status, 304);
    }
    assert.equal(tags.size, 3);
    assert.equal((await get("*;q=0")).status, 406);
    assert.equal((await get("br", "/deep/link")).headers.get("content-encoding"), "br");
    assert.equal((await get("br", "/api/missing")).status, 404);
    const sidecar = join(dir, "app.mjs." + files.find((f: any) => f.path === "app.mjs").sha256 + ".br");
    unlinkSync(sidecar);
    symlinkSync(join(fixture, "counter/taut.toml"), sidecar);
    assert.equal((await get("br")).headers.get("content-encoding"), null);
    writeFileSync(join(dir, "app.mjs"), "changed");
    assert.equal(await (await get("gzip")).text(), "changed");
    console.log(app, report.js_requests, report.js_raw_bytes, report.js_gzip_bytes, report.js_brotli_bytes);
  }
} finally { rmSync(tmp, {recursive: true, force: true}); }
