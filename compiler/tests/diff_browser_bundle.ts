// node|bun compiler/tests/diff_browser_bundle.ts --bin /path/to/tautc
import { CdpBrowser, startTestServer } from "./helpers/browser_cdp.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { createTautHttpServer } from "../../std/runtime/_taut_http_server.mjs";

const bin = resolve(process.argv[process.argv.indexOf("--bin") + 1]);
const fixture = join(import.meta.dirname, "fixtures/browser");
const tmp = mkdtempSync(join(tmpdir(), "taut-spa-"));
try {
  for (const [app, gzip, br, requests] of [
    ["counter", 1930, 1750, 1],
    ["http", 5400, 4920, 1],
    ["readers", 6750, 6100, 1],
  ] as const) {
    const dir = join(tmp, app);
    const report = JSON.parse(
      execFileSync(
        bin,
        [
          "--std-dir",
          resolve(import.meta.dirname, "../../std"),
          "build",
          "--spa",
          "--opt",
          "--no-sourcemap",
          "--json",
          "--out",
          dir,
          join(fixture, app),
        ],
        { encoding: "utf8" },
      ),
    );
    const manifest = JSON.parse(readFileSync(join(dir, "spa_manifest.json"), "utf8"));
    assert.equal(report.compression, "gzip-9/br-11");
    const files = manifest.files.filter((f: any) => f.path.endsWith(".mjs"));
    for (const f of files) {
      const js = readFileSync(join(dir, f.path), "utf8");
      assert.doesNotMatch(js, /hydrate\(|_hE\(|_reset=|_hq[0-9]+|\._ru/);
    }
    assert.equal(files.length, report.js_requests);
    assert.ok(files.length <= requests);
    for (const [key, limit] of [
      ["gzip_bytes", gzip],
      ["brotli_bytes", br],
    ] as const) {
      const n = files.reduce((sum: number, f: any) => sum + f[key], 0);
      assert.equal(n, report["js_" + key]);
      assert.ok(n <= limit, app + " " + key + " " + n + " exceeds " + limit);
    }
    assert.equal(files.length, 1);
    assert.deepEqual(Object.keys(await import(join(dir, "app.mjs"))).sort(), ["appSpec", "mountSpa"]);
    const server = await startTestServer({ "/dist/": dir }, async (req, res) => {
      if (req.url !== "/") return false;
      res.writeHead(200, {
        "content-type": "text/html",
        "content-security-policy": "default-src 'none'; script-src 'self'",
      });
      res.end('<div id="a"></div><div id="b"></div><script type="module" src="/dist/app.mjs"></script>');
      return true;
    });
    const browser = await CdpBrowser.launch();
    try {
      await browser.navigate(server.url + "/");
      const state = await browser.evaluate<any>(`(async()=>{
        const {mountSpa,appSpec}=await import("/dist/app.mjs");
        const a=document.getElementById("a"),b=document.getElementById("b");
        const x=mountSpa(a),y=appSpec.mount(b);
        let calls=0;
        const off=x.controller.subscribe(()=>calls++);
        const urls=[];
        globalThis.__tautHttpFetch=async url=>{
          urls.push(url);
          return new Response('{"name":"ok","count":3,"note":{"tag":"None"},"ratio":1.25,"people":[{"id":1,"name":"ok"}]}');
        };
        a.querySelector("button").click();
        for(let i=0;i<100&&!calls;i++)await new Promise(r=>setTimeout(r,10));
        const st=x.controller.getState();
        if("first" in st && (st.first!==7 || st.last!==1 || st.third!==3 ||
            urls.join(",")!=="/api/info,/api/more"))throw Error("incorrect update or request order");
        const first=[a.textContent,b.textContent,calls];
        off();
        const old=a.querySelector("button");
        x.unmount();
        old.click();
        const z=mountSpa(a);
        const second=[a.textContent,b.textContent,calls];
        if(b.textContent==="Load"){
          let resolve,signal;
          globalThis.__tautHttpFetch=(_,init)=>new Promise(r=>{resolve=r;signal=init.signal});
          b.querySelector("button").click();
          for(let i=0;i<100&&!resolve;i++)await new Promise(r=>setTimeout(r,10));
          if(!signal || signal.aborted)throw Error("missing live request signal");
          y.unmount();
          if(!signal.aborted)throw Error("unmount did not abort request");
          resolve(new Response('{"name":"late","count":2}'));
          await new Promise(r=>setTimeout(r,10));
          if(y.controller.getState().label!=="Load")throw Error("late reply delivered");
        }else{
          y.controller.getState().n=Number.MAX_SAFE_INTEGER;
          let trap;
          try{y.controller.dispatch(0)}catch(e){trap=e}
          if(trap?.name!=="TautTrap")throw Error("missing overflow trap");
          y.unmount();
        }
        z.unmount();
        return [first,second,a.childElementCount,b.childElementCount];
      })()`);
      const start = app === "counter" ? "0" : "Load";
      assert.deepEqual(state, [
        [app === "http" ? "ok3" : app === "readers" ? "6" : "1", start, 1],
        [start, start, 1],
        0,
        0,
      ]);
    } finally {
      await browser.close();
      await server.close();
    }
    const serve = createTautHttpServer({ routes: [], staticDir: dir, spaFallback: "index.html" });
    const get = (enc: string, path = "/app.mjs", method = "GET", tag = "") =>
      serve(
        new Request("http://localhost" + path, {
          method,
          headers: { "accept-encoding": enc, "if-none-match": tag },
        }),
      );
    const raw = readFileSync(join(dir, "app.mjs"));
    const tags = new Set();
    for (const [enc, coding] of [
      ["", null],
      ["*", "br"],
      ["br;q=0.1, GZIP", "gzip"],
      ["br;q=0, *;q=1", "gzip"],
      ["br;q=0.3, identity;q=1", null],
      ["gzip,br", "br"],
    ] as const) {
      const res = await get(enc);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-encoding"), coding);
      assert.match(res.headers.get("content-type")!, /javascript/);
      assert.equal(res.headers.get("vary"), "Accept-Encoding");
      assert.equal(res.headers.get("cache-control"), "no-cache");
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      const bytes = Buffer.from(await res.arrayBuffer());
      assert.equal(+res.headers.get("content-length")!, bytes.length);
      assert.deepEqual(
        coding === "br" ? brotliDecompressSync(bytes) : coding ? gunzipSync(bytes) : bytes,
        raw,
      );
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

  // A retained public view can still hydrate. App.mjs and the generated
  // app.mjs must not overwrite each other on a case-insensitive volume.
  const exposed = join(tmp, "exposed");
  cpSync(join(fixture, "counter"), exposed, { recursive: true });
  const file = join(exposed, "src/App.tt");
  writeFileSync(file, readFileSync(file, "utf8").replace("view screen(", "pub view screen("));
  const out = join(tmp, "public");
  execFileSync(bin, [
    "--std-dir",
    resolve(import.meta.dirname, "../../std"),
    "build",
    "--spa",
    "--opt",
    "--no-sourcemap",
    "--out",
    out,
    exposed,
  ]);
  const entry = await import(join(out, "app.mjs"));
  const api = await import(join(out, "App.mjs"));
  assert.equal(typeof entry.mountSpa, "function");
  assert.equal(entry.appSpec, api.CounterApp);
  assert.equal(typeof api.screenBlock({ n: 1 }).hydrate, "function");

  // Exporting another function retains the app facade even when the root
  // view is private. Its hydrate entry must adopt and update the same node.
  writeFileSync(file, readFileSync(join(fixture, "counter/src/App.tt"), "utf8") +
    "\npub export fn double(n: Int) -> Int = n + n\n");
  const retained = join(tmp, "retained");
  execFileSync(bin, ["--std-dir", resolve(import.meta.dirname, "../../std"), "build",
    "--spa", "--opt", "--no-sourcemap", "--out", retained, exposed]);
  const server = await startTestServer({ "/dist/": retained }, async (req, res) => {
    if (req.url !== "/") return false;
    res.writeHead(200, { "content-type": "text/html" });
    res.end('<main><button type="button">0</button></main>');
    return true;
  });
  const browser = await CdpBrowser.launch();
  try {
    await browser.navigate(server.url + "/");
    const result = await browser.evaluate(`(async()=>{
      const {appSpec}=await import("/dist/app.mjs");
      const root=document.querySelector("main"),button=root.firstChild;
      const handle=appSpec.hydrate(root,{initialPatch:false});
      button.click();
      const ok=handle.adoptedInPlace && root.firstChild===button && button.textContent==="1";
      handle.unmount();
      return ok && !root.firstChild;
    })()`);
    assert.equal(result, true);
  } finally {
    await browser.close();
    await server.close();
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
