// Compiled .tt entry points on both engines, plus real browser storage/history.
// The clipboard double avoids reading or replacing a developer's clipboard.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { CdpBrowser, startTestServer } from "./helpers/browser_cdp.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const bin = resolve(process.argv.includes("--bin") ? process.argv[process.argv.indexOf("--bin") + 1] : process.env.TAUTC_BIN ?? "compiler/taut_driver");
const tmp = mkdtempSync(join(tmpdir(), "taut-platform-"));

function build(args: string[], input?: string) {
  return spawnSync(bin, ["--std-dir", join(root, "std"), ...args], { encoding: "utf8", input });
}

async function server(dir: string) {
  const pages = await import(pathToFileURL(join(dir, "Pages.mjs")).href);
  const started = await pages.start(dir);
  assert.equal(started.value.ok, true, JSON.stringify(started));
  const srv = started.value.value;
  try {
    const url = srv.url + "/export.csv";
    const r = await fetch(url);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "text/csv; charset=utf-8");
    assert.equal(r.headers.get("content-disposition"), "attachment; filename=report.csv");
    assert.equal(await r.text(), "a,b\n1,2\n");
    assert.equal((await fetch(srv.url + "/empty")).status, 204);
    assert.equal((await fetch(srv.url + "/empty?body=illegal")).status, 500);
    const head = await fetch(url, { method: "HEAD" });
    assert.equal(await head.text(), "");
    assert.equal(head.headers.get("content-type"), "text/csv; charset=utf-8");
    for (const query of ["X=abc%0D%0AX-Evil%3Ayes", "X%0A=foo", "bad%20name=x", "Content-Length=0",
                         "Content-Type=text/plain", "Transfer-Encoding=chunked", "Connection=close"]) {
      const bad = await fetch(url + "?" + query);
      assert.equal(bad.status, 500, query);
      assert.equal(bad.headers.get("x-evil"), null);
      assert.equal((await bad.json()).error, "InternalError");
    }
    const page = await fetch(srv.url + "/hello/%3Ci%3E%26");
    assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
    assert.match(await page.text(), /^<p>&lt;i&gt;&amp;(<!---->)?<\/p>$/);
    assert.equal((await fetch(url, { method: "POST" })).status, 405);
  } finally {
    assert.equal((await pages.stop({ ...srv })).ok, true);
  }

  const rt = await import(pathToFileURL(join(root, "std/runtime/_taut_http_server.mjs")).href);
  for (const [name, route] of Object.entries({
    missing: { tag: "Raw", path: "/bad", handler: "toString" },
    invalid: { tag: "Page", path: "/bad", handler: "state", view_name: "missing" },
    duplicate: { tag: "Raw", path: "/hello/{other}", handler: "state" },
  })) {
    writeFileSync(join(dir, name + ".mjs"), "export function state() {}\n" +
      "export function taut_get_routes() {return {ok:true,value:[" + JSON.stringify(route) + "]}}");
    await assert.rejects(() => rt.serveModules(dir, ["Pages", name]), /Invalid .*GetRoute|Missing SSR|Overlapping GET/);
  }
}

async function client(dir: string) {
  const http = await startTestServer({ "/dist/": dir });
  try {
    const chrome = await CdpBrowser.launch();
    try {
      await chrome.navigate(http.url + "/");
      const result = await chrome.evaluate(`(async () => {
        const m = await import("/dist/Host.mjs");
        function unwrap(r) {
          if (!r.ok || !r.value.ok) throw Error(JSON.stringify(r));
          return r.value.value;
        }
        let clip = "";
        Object.defineProperty(navigator, "clipboard", { configurable:true, value:{
          writeText: async s => { clip = s }, readText: async () => clip,
        }});
        unwrap(await m.copy("α"));
        const pasted = unwrap(await m.paste());
        navigator.clipboard.readText = async () => { throw Error("denied") };
        const denied = (await m.paste()).value.ok;
        const invalid = ["//bad.test", "/\\\\bad.test", "javascript:alert(1)", "https://bad.test/"]
          .map(s => m.push(s).value.ok);
        unwrap(m.push("/a?q=1#x"));
        const path = unwrap(m.current());
        unwrap(m.replace("/b"));
        async function traverse(fn) {
          const popped = new Promise(resolve => addEventListener("popstate", resolve, {once:true}));
          unwrap(fn());
          await popped;
          return unwrap(m.current());
        }
        const back = await traverse(m.back), forward = await traverse(m.forward);
        unwrap(m.save(""));
        const local = unwrap(m.load());
        unwrap(m.remove());
        const missing = unwrap(m.load());
        unwrap(await m.store("α"));
        const db = unwrap(await m.read_db());
        unwrap(await m.delete_db());
        const deleted = unwrap(await m.read_db());
        Object.defineProperty(window, "localStorage", {get(){throw Error("denied")}});
        Object.defineProperty(window, "indexedDB", {value:undefined});
        return { pasted, denied, invalid, path, back, forward, local, missing, db, deleted,
          failed: [m.save("x").value.ok, m.load().value.ok, (await m.store("x")).value.ok,
                   (await m.read_db()).value.ok] };
      })()`);
      assert.deepEqual(result, {
        pasted: "α", denied: false, invalid: [false, false, false, false], path: "/a?q=1#x", back: "/", forward: "/b",
        local: "", missing: "absent", db: "α",
        deleted: "absent", failed: [false, false, false, false],
      });
    } finally { await chrome.close(); }
  } finally { await http.close(); }
}

async function spa() {
  const dir = join(tmp, "spa");
  const r = build(["build", "--spa", "--opt", "--no-cache", "--no-sourcemap", "--out", dir,
    join(root, "compiler/tests/fixtures/browser/hosts")]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const manifest = JSON.parse(readFileSync(join(dir, "spa_manifest.json"), "utf8"));
  assert.deepEqual(manifest.files.filter((f: any) => f.path.endsWith(".mjs")).map((f: any) => f.path), ["app.mjs"]);
  const http = await startTestServer({ "/": dir }, (req, res) => {
    if (req.url !== "/") return false;
    res.writeHead(200, { "content-type": "text/html", "content-security-policy": "default-src 'none'; script-src 'self'" });
    res.end('<div id="app"></div><script type="module" src="/app.mjs"></script>');
    return true;
  });
  try {
    const chrome = await CdpBrowser.launch();
    try {
      await chrome.navigate(http.url + "/");
      const result = await chrome.evaluate(`(async () => {
        localStorage.setItem("x","hello");
        Object.defineProperty(navigator, "clipboard", {value:{readText: async () => "world"}});
        const button = document.querySelector("button");
        button.click();
        for (let i=0; i<100 && button.textContent==="Load"; i++) await new Promise(r=>setTimeout(r,20));
        return button.textContent;
      })()`);
      assert.equal(result, "/hellononeworld");
    } finally { await chrome.close(); }
  } finally { await http.close(); }
}

function checkRecipe() {
  const recipe = readFileSync(join(root, "docs/recipes/ssr.md"), "utf8");
  const src = recipe.split("## Public GET routes")[1].split("```taut\n")[1].split("```")[0];
  const project = join(tmp, "recipe");
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "taut.toml"), '[package]\nname = "recipe"\nversion = "0.1.0"\n');
  writeFileSync(join(project, "src/Pages.tt"), src);
  const r = build(["build", "--js", "--opt", "--out", join(project, "dist"), project]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
}

async function main() {
  try {
    for (const mod of ["Std.Clipboard", "Std.Router", "Std.Storage"]) {
      const wrong = build(["check", "--stdin", "--json"], "module Bad\nlevel L1\nrealm server\nimport " + mod + "\n");
      assert.equal(wrong.status, 1, mod + wrong.stdout);
      assert.match(wrong.stdout, /Realm/);
    }
    checkRecipe();
    const project = join(root, "compiler/tests/fixtures/hosts");
    for (const linked of [false, true]) {
      const dir = join(tmp, linked ? "linked" : "dist");
      const r = build(["build", "--js", "--no-cache", "--opt",
        ...(linked ? ["--link-runtime"] : []), "--out", dir, project]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      await server(dir);
      await client(dir);
    }
    await spa();
    console.log("PASS platform hosts and GET routes");
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
