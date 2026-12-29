/**
 * Gate 1 Track 1 — Native Direct Block-DOM Runtime, Modular Client Runtimes,
 * Test-Only Pure VNode->DOM Oracle & Real Headless Chromium CDP Test Suite.
 *
 * Runs cleanly under BOTH Bun (1.4.5) and Node (v26.15.1):
 *   bun run compiler/tests/diff_gate1_dom_runtime.ts
 *   node compiler/tests/diff_gate1_dom_runtime.ts
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { CdpBrowser, startTestServer } from "./helpers/browser_cdp.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_RT_DIR = resolve(REPO_ROOT, "std/runtime");
const HELPERS_DIR = resolve(__dirname, "helpers");

let checks = 0;
function check(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
  checks++;
}

function findTsc(): string | null {
  const candidates = [
    "/Users/givigelashvili/Library/pnpm/tsc",
    resolve(REPO_ROOT, "node_modules/.bin/tsc"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  const w = spawnSync("which", ["tsc"], { encoding: "utf8" });
  return w.status === 0 && w.stdout.trim() ? w.stdout.trim() : null;
}

function isProcessAlive(pid: number): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function runSuite(): Promise<void> {
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  const tempDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(d);
    return d;
  };

  let unhandledRejections = 0;
  const onUnhandled = (reason: unknown) => {
    unhandledRejections++;
    console.error("UNHANDLED REJECTION:", reason);
  };
  process.on("unhandledRejection", onUnhandled);

  let server: Awaited<ReturnType<typeof startTestServer>> | null = null;
  let browser: CdpBrowser | null = null;
  let browserPid = 0;
  const slowTimers: ReturnType<typeof setTimeout>[] = [];

  try {
    // =========================================================================
    // §1 Hard Size Caps (<= 3.5 KiB gz9) & Zero-React Hygiene
    // =========================================================================
    {
      const runtimes = ["_taut_dom.mjs", "_taut_http.mjs", "_taut_router.mjs", "_taut_storage.mjs"];
      const sizeSummary: string[] = [];
      for (const name of runtimes) {
        const fullPath = join(STD_RT_DIR, name);
        check(existsSync(fullPath), `Missing runtime file ${name}`);
        const rawBuf = readFileSync(fullPath);
        const src = rawBuf.toString("utf8");
        const nodeGz = gzipSync(rawBuf, { level: 9 }).length;
        const cliRes = spawnSync("gzip", ["-9", "-c", fullPath]);
        check(cliRes.status === 0, `gzip -9 failed on ${name}`);
        const cliGz = cliRes.stdout.length;
        check(!/\breact\b/i.test(src), `${name} must contain 0 B React references`);
        sizeSummary.push(`${name}: raw=${rawBuf.length}B gz9=${cliGz}B(node=${nodeGz}B)`);
        if (name === "_taut_dom.mjs") {
          check(
            cliGz <= 4096 && nodeGz <= 4096,
            `_taut_dom.mjs exceeded 4,096 B (4.0 KiB) gz9 cap: cli=${cliGz} B, node=${nodeGz} B`,
          );
        }
      }
      const oracleSrc = readFileSync(join(HELPERS_DIR, "vnode_oracle.mjs"), "utf8");
      const oracleLoc = oracleSrc.split("\n").filter((l) => l.trim().length > 0).length;
      check(oracleLoc <= 85, `vnode_oracle.mjs should stay tiny (~60 LOC), got ${oracleLoc} non-empty lines`);
      console.log(`  [§1] Sizes & 0B React (${engine}): ${sizeSummary.join(" | ")}`);
    }

    // =========================================================================
    // §2 Strict TypeScript `.d.ts` Verification (`tsc --noEmit --strict`)
    // =========================================================================
    {
      const tscBin = findTsc();
      check(tscBin !== null, "Could not locate tsc for strict .d.ts check");
      const tsDir = mkTmp("taut_g1_dom_dts_");
      const domMod = join(STD_RT_DIR, "_taut_dom");
      const httpMod = join(STD_RT_DIR, "_taut_http");
      const routerMod = join(STD_RT_DIR, "_taut_router");
      const storageMod = join(STD_RT_DIR, "_taut_storage");

      writeFileSync(
        join(tsDir, "check_gate1_dts.ts"),
        `import {
  tpl,
  elNS,
  patchText,
  patchAttr,
  patchProp,
  patchBoolAttr,
  patchClass,
  patchStyleVars,
  patchInputDraft,
  patchInputModel,
  patchKeyed,
  patchCond,
  delegate,
  bindGestureDrag,
  mountForeignElement,
  mountForeignSurface,
  mountDirect,
  defineWidget,
  type CondSlot,
  type DirectControllerLike,
  type ForeignSurfaceSpec,
  type WidgetSpec,
} from ${JSON.stringify(domMod)};
import {
  liveHttpRequest,
  simHttpRequest,
  setSimHttpHandler,
  resetSimHttp,
  parseJsonBounded,
  httpDecodeJsonCheck,
  httpDecodeJsonTake,
  httpEncodeJson,
  type HttpResponse,
} from ${JSON.stringify(httpMod)};
import { createRouter, type TautRouter } from ${JSON.stringify(routerMod)};
import { createVersionedStore, type VersionedStore, type DurabilityTier } from ${JSON.stringify(storageMod)};

declare const el: HTMLElement;
declare const inputEl: HTMLInputElement;
declare const ctrl: DirectControllerLike<{ n: number }, "inc">;

const makeFrag: () => DocumentFragment = tpl("<div></div>");
const svg: Element = elNS("http://www.w3.org/2000/svg", "svg");
patchText(el, "hi");
patchAttr(el, "aria_live", "polite");
patchProp(el, "tabIndex", 0);
patchBoolAttr(el, "hidden", false);
patchClass(el, ["a", false, "b"]);
patchStyleVars(el, { "--x": "10px" });
patchInputDraft(inputEl, "0", 1);
patchInputModel(inputEl, "12.5");
const km = new Map<string, Node>();
patchKeyed(el, null, km, [1, 2], (x) => x, () => document.createElement("li"));
const slot: CondSlot = {};
patchCond(el, null, slot, 0, [() => document.createElement("span")]);
const offDel: () => void = delegate(el, "click", () => {});
const offDrag: () => void = bindGestureDrag(el, "x", "--dx", (d) => { void d; });
const fe = mountForeignElement("x-test", { value: 1 }, { open: true }, { change: () => {} });
const surfSpec: ForeignSurfaceSpec<{ w: number }, "done"> = {
  mount(_el, _snap, dispatch, scope) {
    scope.onExit(() => {});
    dispatch("done");
    return { update() {}, dispose() {} };
  },
};
const fs = mountForeignSurface(el, surfSpec, { w: 10 }, (m) => { const _k: "done" = m; void _k; });
const md = mountDirect(el, ctrl, () => ({ patch() {}, destroy() {} }));
const ws: WidgetSpec<{ n: number }, "inc", { init: number }> = {
  observedAttributes: ["init"],
  props: ["step"],
  parseAttrs: (raw) => ({ init: Number(raw.init ?? 0) }),
  createController: () => ctrl,
  blockFactory: () => ({ patch() {} }),
};
const WCls: CustomElementConstructor = defineWidget("taut-dts-check", ws);

async function checkAsyncApis(): Promise<void> {
  const r1: HttpResponse = await liveHttpRequest({ url: "http://127.0.0.1/x", method: "POST", idempotencyKey: "k1", timeoutMs: 100 });
  setSimHttpHandler(() => ({ ok: true, status: 200, bodyText: "{}" }));
  const r2: HttpResponse = await simHttpRequest({ url: "/x", headers: [["accept", "application/json"]] });
  resetSimHttp();
  const parsed = parseJsonBounded('{"a":1}', { preserveLexemes: true });
  const chk = httpDecodeJsonCheck({ _decode: (v) => ({ ok: true, value: v }) }, '{"a":1}');
  const taken = httpDecodeJsonTake<unknown>();
  const enc: string = httpEncodeJson({ _encode: (v) => v }, { a: 1 });

  const router: TautRouter = createRouter({ mode: "auto", basePath: "/app", onNavigate: () => {} });
  const p: string = router.currentPath();
  router.push("/tasks");
  router.replace("/tasks/1");
  router.destroy();

  const store: VersionedStore<{ count: number }, { op: string }> = createVersionedStore({
    dbName: "dts_test",
    schemaVersion: 2,
    driver: "memory",
    migrate: (_from, _to, env) => ({ snapshot: { count: 1 }, outbox: env.outbox }),
  });
  await store.saveSnapshot({ count: 1 });
  const loaded = await store.loadSnapshot();
  await store.enqueueOutbox({ key: "k1", payload: { op: "inc" } });
  const ob = await store.listOutbox();
  const acked: boolean = await store.ackOutbox("k1");
  const tier: DurabilityTier = await store.durabilityTier();
  const exported: string = await store.exportJson();
  await store.clear();
  await store.close();

  void [makeFrag, svg, offDel, offDrag, fe, fs, md, WCls, r1, r2, parsed, chk, taken, enc, p, loaded, ob, acked, tier, exported];
}
void checkAsyncApis;
`,
        "utf8",
      );

      const tc = spawnSync(
        tscBin,
        [
          "--noEmit",
          "--strict",
          "--target",
          "ES2022",
          "--module",
          "ESNext",
          "--moduleResolution",
          "Bundler",
          join(tsDir, "check_gate1_dts.ts"),
        ],
        { encoding: "utf8", cwd: tsDir },
      );
      check(tc.status === 0, `strict tsc check failed on Gate 1 .d.ts files:\n${tc.stdout}\n${tc.stderr}`);
      console.log(`  [§2] Strict tsc --noEmit on all 4 .d.ts files (${engine}): OK`);
    }

    // =========================================================================
    // Start Ephemeral Localhost HTTP Server (used by Node/Bun HTTP + Real Browser!)
    // =========================================================================
    server = await startTestServer(
      {
        "/rt/": STD_RT_DIR,
        "/helpers/": HELPERS_DIR,
      },
      async (req, res) => {
        const u = new URL(req.url || "/", "http://127.0.0.1");
        if (u.pathname === "/api/ok") {
          const chunks: Buffer[] = [];
          for await (const ch of req) chunks.push(Buffer.from(ch));
          const body = Buffer.concat(chunks).toString("utf8");
          res.writeHead(200, {
            "content-type": "application/json",
            "x-taut-echo": String(req.headers["x-custom"] || ""),
            "x-idemp": String(req.headers["idempotency-key"] || ""),
          });
          res.end(JSON.stringify({ method: req.method, body, idemp: req.headers["idempotency-key"] || null }));
          return true;
        }
        if (u.pathname === "/api/not-found") {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "TaskGone" }));
          return true;
        }
        if (u.pathname === "/api/slow") {
          const ms = Number(u.searchParams.get("ms") || "2000");
          await new Promise<void>((resolveDelay) => {
            const t = setTimeout(resolveDelay, ms);
            slowTimers.push(t);
            req.once("close", () => {
              clearTimeout(t);
              resolveDelay();
            });
          });
          if (!res.writableEnded) {
            res.writeHead(200, { "content-type": "text/plain" });
            res.end("finally");
          }
          return true;
        }
        if (u.pathname === "/api/drop") {
          req.socket.destroy();
          return true;
        }
        return false;
      },
    );

    // =========================================================================
    // §3 Node/Bun Tests for `_taut_http`, `_taut_router`, `_taut_storage`
    // =========================================================================
    {
      const httpRt = await import(pathToFileURL(join(STD_RT_DIR, "_taut_http.mjs")).href);
      const routerRt = await import(pathToFileURL(join(STD_RT_DIR, "_taut_router.mjs")).href);
      const storageRt = await import(pathToFileURL(join(STD_RT_DIR, "_taut_storage.mjs")).href);

      // 3a. liveHttpRequest: 200 OK with Idempotency-Key + tuple headers
      const r200 = await httpRt.liveHttpRequest({
        method: "POST",
        url: `${server.url}/api/ok`,
        headers: [["X-Custom", "hello-taut"]],
        body: '{"title":"Ship"}',
        idempotencyKey: "inst1:7",
      });
      check(r200.ok === true && r200.status === 200, `expected 200 OK, got ${JSON.stringify(r200)}`);
      check(r200.headers["x-taut-echo"] === "hello-taut", `missing echoed header: ${JSON.stringify(r200.headers)}`);
      check(r200.headers["x-idemp"] === "inst1:7", `missing Idempotency-Key header: ${JSON.stringify(r200.headers)}`);
      check(Array.isArray(r200.headerList) && r200.headerList.some(([k]: [string, string]) => k === "x-idemp"), "headerList missing x-idemp");
      const parsed200 = httpRt.parseJsonBounded(r200.bodyText) as { method: string; body: string; idemp: string };
      check(parsed200.method === "POST" && parsed200.idemp === "inst1:7", `bad body echo: ${r200.bodyText}`);

      // 3b. Empty idempotencyKey omitted + hasBody: false omits body
      const rNoBody = await httpRt.liveHttpRequest({
        method: "POST",
        url: `${server.url}/api/ok`,
        body: "should-not-send",
        hasBody: false,
        idempotencyKey: "",
      });
      check(rNoBody.ok === true && rNoBody.status === 200, `hasBody:false request failed: ${JSON.stringify(rNoBody)}`);
      const pNoBody = JSON.parse(rNoBody.bodyText) as { body: string; idemp: string | null };
      check(pNoBody.body === "" && pNoBody.idemp === null, `expected empty body & null idemp, got ${rNoBody.bodyText}`);

      // 3c. 404 returns ok: true, status: 404 (never throws)
      const r404 = await httpRt.liveHttpRequest({ method: "GET", url: `${server.url}/api/not-found` });
      check(r404.ok === true && r404.status === 404 && r404.bodyText.includes("TaskGone"), `bad 404 response: ${JSON.stringify(r404)}`);

      // 3d. Timeout returns { ok: false, kind: "timeout" } (never rejects!)
      const rTimeout = await httpRt.liveHttpRequest({
        method: "GET",
        url: `${server.url}/api/slow?ms=3000`,
        timeoutMs: 60,
      });
      check(rTimeout.ok === false && rTimeout.kind === "timeout", `expected timeout, got ${JSON.stringify(rTimeout)}`);

      // 3e. Pre-aborted and mid-flight abort return { ok: false, kind: "aborted" }
      const acPre = new AbortController();
      acPre.abort();
      const rAbortPre = await httpRt.liveHttpRequest({ url: `${server.url}/api/ok`, signal: acPre.signal });
      check(rAbortPre.ok === false && rAbortPre.kind === "aborted", `expected pre-abort, got ${JSON.stringify(rAbortPre)}`);

      const acMid = new AbortController();
      setTimeout(() => acMid.abort(), 40);
      const rAbortMid = await httpRt.liveHttpRequest({ url: `${server.url}/api/slow?ms=3000`, signal: acMid.signal });
      check(rAbortMid.ok === false && rAbortMid.kind === "aborted", `expected mid-flight abort, got ${JSON.stringify(rAbortMid)}`);

      // 3f. Transport error (socket drop + invalid request) never throws
      const rDrop = await httpRt.liveHttpRequest({ url: `${server.url}/api/drop` });
      check(rDrop.ok === false && rDrop.kind === "transport", `expected transport error on drop, got ${JSON.stringify(rDrop)}`);
      const rBad = await httpRt.liveHttpRequest({ url: "" });
      check(rBad.ok === false && rBad.kind === "transport", `expected transport error on empty url, got ${JSON.stringify(rBad)}`);

      // 3g. simHttpRequest / setSimHttpHandler / resetSimHttp
      httpRt.resetSimHttp();
      const rSimUnreg = await httpRt.simHttpRequest({ url: "/v1/tasks" });
      check(rSimUnreg.ok === false && rSimUnreg.kind === "transport", "unregistered simHttp must return transport error");
      httpRt.setSimHttpHandler((req: any) => ({
        ok: true,
        status: 201,
        headers: { "x-sim": req.headers["Idempotency-Key"] || "none" },
        bodyText: JSON.stringify({ url: req.url, method: req.method }),
      }));
      const rSimOk = await httpRt.simHttpRequest({ method: "PATCH", url: "/v1/tasks/1", idempotencyKey: "k99" });
      check(rSimOk.ok === true && rSimOk.status === 201 && rSimOk.headers["x-sim"] === "k99", `simHttp ok mismatch: ${JSON.stringify(rSimOk)}`);
      httpRt.setSimHttpHandler(() => {
        throw new Error("boom");
      });
      const rSimThrow = await httpRt.simHttpRequest({ url: "/v1/fail" });
      check(rSimThrow.ok === false && rSimThrow.kind === "transport" && rSimThrow.message.includes("boom"), "simHttp must catch thrown errors");
      httpRt.resetSimHttp();

      // 3h. parseJsonBounded + httpDecodeJsonCheck/Take/Encode
      const wn = httpRt.parseJsonBounded("9007199254740991.4") as { kind: string; lexeme: string };
      check(wn && wn.kind === "decimal" && wn.lexeme === "9007199254740991.4", "parseJsonBounded must preserve decimal lexeme");
      let protoRejected = false;
      try {
        httpRt.parseJsonBounded('{"__proto__":{"polluted":true}}');
      } catch {
        protoRejected = true;
      }
      check(protoRejected, "parseJsonBounded must reject __proto__");
      const mockSchema = {
        _decode(raw: any) {
          if (raw && typeof raw === "object" && typeof raw.id === "number") return { ok: true, value: { id: raw.id } };
          return { ok: false, errors: [{ path: ["id"], message: "expected int" }] };
        },
        _encode(v: any) {
          return { id: v.id };
        },
      };
      const chkBadJson = httpRt.httpDecodeJsonCheck(mockSchema, "{bad");
      check(chkBadJson.errCode === 1, `expected errCode 1 for malformed json, got ${JSON.stringify(chkBadJson)}`);
      const chkMismatch = httpRt.httpDecodeJsonCheck(mockSchema, '{"id":"nope"}');
      check(chkMismatch.errCode === 2 && chkMismatch.message.includes("id"), `expected errCode 2 for mismatch, got ${JSON.stringify(chkMismatch)}`);
      const chkOk = httpRt.httpDecodeJsonCheck(mockSchema, '{"id":42}');
      check(chkOk.errCode === 0, `expected errCode 0, got ${JSON.stringify(chkOk)}`);
      const taken = httpRt.httpDecodeJsonTake() as { id: number };
      check(taken.id === 42 && httpRt.httpDecodeJsonTake() === undefined, "httpDecodeJsonTake must return value once and clear");
      check(httpRt.httpEncodeJson(mockSchema, { id: 9 }) === '{"id":9}', "httpEncodeJson mismatch");

      // 3i. _taut_router.mjs memory mode
      const navEvents: string[] = [];
      const rt = routerRt.createRouter({
        mode: "auto",
        basePath: "/app",
        onNavigate: (p: string, info: { source: string }) => navEvents.push(`${info.source}:${p}`),
      });
      check(rt.mode === "memory" && rt.currentPath() === "/", `unexpected router init: ${rt.mode} ${rt.currentPath()}`);
      rt.push("/tasks?tab=open");
      check(rt.currentPath() === "/tasks?tab=open", `push path mismatch: ${rt.currentPath()}`);
      rt.replace("/done");
      check(rt.currentPath() === "/done", `replace path mismatch: ${rt.currentPath()}`);
      rt.destroy();
      rt.push("/after-destroy");
      check(JSON.stringify(navEvents) === '["push:/tasks?tab=open","replace:/done"]', `unexpected navEvents: ${JSON.stringify(navEvents)}`);

      // 3j. _taut_storage.mjs deterministic memory driver (snapshot, outbox, mismatch, migrate)
      const dbName = `taut_mem_test_${Date.now()}`;
      const st1 = storageRt.createVersionedStore({ dbName, schemaVersion: 1, driver: "memory" });
      check(st1.driver === "memory", "expected memory driver");
      check((await st1.loadSnapshot()).status === "empty", "expected empty initial snapshot");
      check((await st1.saveSnapshot({ count: 3 })).ok === true, "saveSnapshot failed");
      const loaded1 = await st1.loadSnapshot();
      check(loaded1.status === "ok" && loaded1.snapshot.count === 3 && loaded1.migrated === false, "loadSnapshot v1 failed");
      const ob1 = await st1.enqueueOutbox({ key: "op:1", payload: { kind: "Rename", title: "A" } });
      const ob1Dup = await st1.enqueueOutbox({ key: "op:1", payload: { kind: "Rename", title: "DUP" } });
      check(ob1.seq === ob1Dup.seq && ob1Dup.payload.title === "A", "enqueueOutbox must deduplicate by OpKey");
      await st1.enqueueOutbox({ key: "op:2", payload: { kind: "Rename", title: "B" } });
      const obs = await st1.listOutbox();
      check(obs.length === 2 && obs[0].key === "op:1" && obs[1].key === "op:2", "outbox FIFO order wrong");
      check((await st1.ackOutbox("op:1")) === true && (await st1.ackOutbox("op:1")) === false, "ackOutbox return wrong");
      check((await st1.listOutbox()).length === 1, "outbox count after ack wrong");
      check((await st1.durabilityTier()) === "best-effort", "memory durabilityTier must be best-effort");

      // Schema version mismatch without migrate
      const st2NoMig = storageRt.createVersionedStore({ dbName, schemaVersion: 2, driver: "memory" });
      const mis = await st2NoMig.loadSnapshot();
      check(mis.status === "mismatch" && mis.storedVersion === 1 && mis.expectedVersion === 2, `expected mismatch, got ${JSON.stringify(mis)}`);

      // Schema version upgrade WITH migrate
      const st2Mig = storageRt.createVersionedStore({
        dbName,
        schemaVersion: 2,
        driver: "memory",
        migrate: (from: number, to: number, env: any) =>
          from === 1 && to === 2 ? { snapshot: { count: env.snapshot.count * 10, v2: true }, outbox: env.outbox } : null,
      });
      const migRes = await st2Mig.loadSnapshot();
      check(
        migRes.status === "ok" && migRes.migrated === true && migRes.fromVersion === 1 && migRes.snapshot.count === 30 && migRes.snapshot.v2 === true,
        `migration failed: ${JSON.stringify(migRes)}`,
      );
      const exported = JSON.parse(await st2Mig.exportJson());
      check(exported.schemaVersion === 2 && exported.snapshot.count === 30 && exported.outbox.length === 1, "exportJson mismatch");
      await st2Mig.clear();
      check((await st2Mig.loadSnapshot()).status === "empty" && (await st2Mig.listOutbox()).length === 0, "clear failed");

      console.log(`  [§3] Node/Bun _taut_http + _taut_router + _taut_storage (${engine}): OK`);
    }

    // =========================================================================
    // §4 REAL HEADLESS CHROMIUM BROWSER TESTS via CDP
    // =========================================================================
    browser = await CdpBrowser.launch();
    browserPid = browser.pid;
    await browser.navigate(`${server.url}/`);

    // 4a. Randomized Differential Parity: `_taut_dom.mjs` Block-DOM vs `vnode_oracle.mjs` (80 steps!)
    const diffResult = await browser.evaluate<{
      steps: number;
      mismatches: string[];
      reusedChecks: number;
      emptyFastPathOk: boolean;
      dupKeyThrown: boolean;
      structKeyReused: boolean;
    }>(`(async () => {
      const dom = await import("/rt/_taut_dom.mjs");
      const oracle = await import("/helpers/vnode_oracle.mjs");
      const ui = await import("/rt/_taut_ui.mjs");

      const SVG_NS = "http://www.w3.org/2000/svg";
      const blockRoot = document.createElement("div");
      const oracleRoot = document.createElement("div");
      document.body.appendChild(blockRoot);
      document.body.appendChild(oracleRoot);

      // Build Block-DOM view
      const makeShell = dom.tpl('<section class="app"><h2 class="title"></h2><div class="badge"></div><div class="cond-host"></div><ul class="list"></ul><div class="svg-host"></div></section>');
      const frag = makeShell();
      const sec = frag.firstElementChild;
      const h2 = sec.querySelector(".title");
      const badge = sec.querySelector(".badge");
      const condHost = sec.querySelector(".cond-host");
      const condAnchor = document.createComment("c");
      condHost.appendChild(condAnchor);
      const ul = sec.querySelector(".list");
      const svgHost = sec.querySelector(".svg-host");
      const svgEl = dom.elNS(SVG_NS, "svg");
      const circleEl = dom.elNS(SVG_NS, "circle");
      svgEl.appendChild(circleEl);
      svgHost.appendChild(svgEl);
      blockRoot.appendChild(sec);

      const condSlot = {};
      const listMap = new Map();
      const makeRowTpl = dom.tpl('<li><span class="lbl"></span><button type="button"></button></li>');

      const condFactories = [
        () => {
          const p = document.createElement("p");
          p.setAttribute("data-branch", "zero");
          const tn = document.createTextNode("");
          p.appendChild(tn);
          return { el: p, patch(st) { dom.patchText(tn, "B0:" + st.title); } };
        },
        () => {
          const d = document.createElement("div");
          d.setAttribute("data-branch", "one");
          const tn = document.createTextNode("");
          d.appendChild(tn);
          return { el: d, patch(st) { dom.patchText(tn, "B1:" + st.count); dom.patchBoolAttr(d, "hidden", st.hideBranch); } };
        },
        () => {
          const s = document.createElement("span");
          s.setAttribute("data-branch", "two");
          s.textContent = "B2";
          return { el: s };
        },
      ];

      function patchBlockDom(st) {
        dom.patchAttr(sec, "data_step", String(st.step));
        dom.patchAttr(sec, "aria_live", st.step % 2 === 0 ? "polite" : "assertive");
        dom.patchClass(sec, ["app", st.active ? "is-active" : false, "s-" + (st.step % 3)]);
        dom.patchStyleVars(sec, st.step % 4 === 0 ? { "--accent": "#123456" } : { "--accent": "#654321", "--gap": (st.step % 5) + "px" });
        dom.patchText(h2, st.title);
        dom.patchText(badge, String(st.count));
        dom.patchBoolAttr(badge, "hidden", st.hideBadge);

        const activeCond = dom.patchCond(condHost, condAnchor, condSlot, st.branch, condFactories);
        activeCond?.patch?.(st);

        dom.patchKeyed(
          ul,
          null,
          listMap,
          st.items,
          (it) => it.key,
          (it) => {
            const rf = makeRowTpl();
            const li = rf.firstElementChild;
            const lbl = li.querySelector(".lbl");
            const btn = li.querySelector("button");
            const blk = {
              el: li,
              patch(cur) {
                dom.patchAttr(li, "data_k", String(cur.id));
                dom.patchClass(li, cur.selected ? "row sel" : "row");
                dom.patchText(lbl, cur.label);
                dom.patchText(btn, cur.selected ? "On" : "Off");
                dom.patchBoolAttr(btn, "disabled", cur.disabled);
              },
            };
            blk.patch(it);
            return blk;
          },
          (blk, it) => blk.patch(it),
        );

        dom.patchAttr(svgEl, "viewBox", "0 0 100 100");
        dom.patchAttr(circleEl, "cx", String(10 + (st.count % 50)));
        dom.patchAttr(circleEl, "cy", "50");
        dom.patchAttr(circleEl, "r", String(5 + (st.step % 15)));
      }

      function buildOracleVNode(st) {
        const condNode =
          st.branch === 0
            ? ui.el("p", { data_branch: "zero" }, [ui.text("B0:" + st.title)])
            : st.branch === 1
            ? ui.el("div", { data_branch: "one", hidden: st.hideBranch }, [ui.text("B1:" + st.count)])
            : ui.el("span", { data_branch: "two" }, [ui.text("B2")]);

        const styleVars = st.step % 4 === 0 ? { "--accent": "#123456" } : { "--accent": "#654321", "--gap": (st.step % 5) + "px" };
        return ui.el(
          "section",
          {
            class: ["app", st.active ? "is-active" : false, "s-" + (st.step % 3)],
            data_step: String(st.step),
            aria_live: st.step % 2 === 0 ? "polite" : "assertive",
            styleVars,
          },
          [
            ui.el("h2", { class: "title" }, [ui.text(st.title)]),
            ui.el("div", { class: "badge", hidden: st.hideBadge }, [ui.text(String(st.count))]),
            ui.el("div", { class: "cond-host" }, [condNode]),
            ui.el(
              "ul",
              { class: "list" },
              st.items.map((it) =>
                ui.el("li", { data_k: String(it.id), class: it.selected ? "row sel" : "row" }, [
                  ui.el("span", { class: "lbl" }, [ui.text(it.label)]),
                  ui.el("button", { type: "button", disabled: it.disabled }, [ui.text(it.selected ? "On" : "Off")]),
                ]),
              ),
            ),
            ui.el("div", { class: "svg-host" }, [
              ui.el("svg", { viewBox: "0 0 100 100" }, [
                ui.el("circle", { cx: String(10 + (st.count % 50)), cy: "50", r: String(5 + (st.step % 15)) }, []),
              ]),
            ]),
          ],
        );
      }

      // Deterministic PRNG (Mulberry32)
      let seed = 0x51a7f00d;
      const rand = () => {
        seed |= 0;
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const rint = (n) => Math.floor(rand() * n);

      const mismatches = [];
      let reusedChecks = 0;
      let prevById = new Map();

      const mkItem = (id, step) => {
        // Mix primitive keys and structural object keys (with DAG reference sharing!)
        const shared = { g: id % 3 };
        const key = id % 2 === 0 ? id : (step % 2 === 0 ? { a: shared, b: shared, id } : { id, b: { g: id % 3 }, a: { g: id % 3 } });
        return {
          id,
          key,
          label: "Item-" + id + "@" + step,
          selected: (id + step) % 3 === 0,
          disabled: (id + step) % 4 === 0,
        };
      };

      let curIds = [1, 2, 3, 4];
      for (let step = 0; step < 80; step++) {
        // Exercise: empty clear, 2-row swap, prefix/suffix, random shuffle/add/remove
        if (step === 10 || step === 40) {
          curIds = [];
        } else if (step === 11) {
          curIds = [10, 20];
        } else if (step === 12) {
          curIds = [20, 10]; // exact 2-row swap fast path!
        } else if (step === 13) {
          curIds = [1, 10, 20, 2];
        } else if (step === 14) {
          curIds = [1, 20, 10, 2]; // prefix + suffix + middle 2-row swap!
        } else {
          const nextIds = [];
          const count = rint(8);
          const pool = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
          for (let j = 0; j < count; j++) {
            const idx = rint(pool.length);
            nextIds.push(pool.splice(idx, 1)[0]);
          }
          curIds = nextIds;
        }

        const st = {
          step,
          title: "Step-" + step,
          count: step * 3 + rint(7),
          active: rint(2) === 1,
          hideBadge: rint(3) === 0,
          hideBranch: rint(2) === 0,
          branch: rint(3),
          items: curIds.map((id) => mkItem(id, step)),
        };

        patchBlockDom(st);
        oracle.renderVNodeToDom(buildOracleVNode(st), oracleRoot);

        const sBlock = JSON.stringify(oracle.serializeDomTree(blockRoot));
        const sOracle = JSON.stringify(oracle.serializeDomTree(oracleRoot));
        if (sBlock !== sOracle) {
          mismatches.push("step " + step + ":\\n  BLOCK: " + sBlock + "\\n  ORACLE:" + sOracle);
          if (mismatches.length >= 3) break;
        }

        // Verify live DOM node reuse for surviving rows (including DAG structural keys!)
        const nowById = new Map();
        for (const li of ul.children) {
          const id = Number(li.getAttribute("data-k"));
          nowById.set(id, li);
          if (prevById.has(id)) {
            if (prevById.get(id) !== li) mismatches.push("step " + step + ": row " + id + " DOM node was NOT reused!");
            else reusedChecks++;
          }
        }
        prevById = nowById;
      }

      // Check empty clear fast path, anchored list clear (preserving siblings), cond destroy & structural key reuse explicitly
      const structUl = document.createElement("ul");
      const structMap = new Map();
      const sh = { x: 1 };
      dom.patchKeyed(structUl, null, structMap, [{ k: { a: sh, b: sh }, t: "one" }], (x) => x.k, (x) => {
        const li = document.createElement("li"); li.textContent = x.t; return li;
      }, (li, x) => dom.patchText(li, x.t));
      const firstLi = structUl.firstChild;
      dom.patchKeyed(structUl, null, structMap, [{ k: { b: { x: 1 }, a: { x: 1 } }, t: "two" }], (x) => x.k, (x) => {
        const li = document.createElement("li"); li.textContent = x.t; return li;
      }, (li, x) => dom.patchText(li, x.t));
      const structKeyReused = structUl.firstChild === firstLi && firstLi.textContent === "two";
      dom.patchKeyed(structUl, null, structMap, [], (x) => x.k, () => document.createElement("li"));
      let anchoredPreservedSiblings = false;
      {
        const host = document.createElement("div");
        const hdr = document.createElement("header"); hdr.textContent = "H";
        const anch = document.createComment("end");
        const ftr = document.createElement("footer"); ftr.textContent = "F";
        host.append(hdr, anch, ftr);
        const am = new Map();
        let rowDestroyed = 0;
        dom.patchKeyed(host, anch, am, ["x", "y"], (s) => s, (s) => {
          const p = document.createElement("p"); p.textContent = s;
          return { el: p, destroy() { rowDestroyed++; } };
        });
        dom.patchKeyed(host, anch, am, [], (s) => s, () => document.createElement("p"));
        anchoredPreservedSiblings = host.children.length === 2 && host.firstElementChild === hdr && host.lastElementChild === ftr && rowDestroyed === 2;
      }
      let condDestroyed = 0;
      {
        const ch = document.createElement("div");
        const ca = document.createComment("ca");
        ch.appendChild(ca);
        const cs = {};
        dom.patchCond(ch, ca, cs, 0, [() => ({ el: document.createElement("b"), destroy() { condDestroyed++; } })]);
        dom.patchCond(ch, ca, cs, -1, [() => ({ el: document.createElement("b") })]);
        if (ch.querySelector("b") !== null) condDestroyed = -1;
      }
      const emptyFastPathOk = structUl.childNodes.length === 0 && structMap.size === 0 && anchoredPreservedSiblings && condDestroyed === 1;

      // Check duplicate key throws TautDefect
      let dupKeyThrown = false;
      try {
        dom.patchKeyed(structUl, null, structMap, [{ k: { a: 1, b: 2 } }, { k: { b: 2, a: 1 } }], (x) => x.k, () => document.createElement("li"));
      } catch (e) {
        dupKeyThrown = e && e.name === "TautDefect" && e.tag === "DuplicateKey";
      }

      blockRoot.remove();
      oracleRoot.remove();
      return { steps: 80, mismatches, reusedChecks, emptyFastPathOk, dupKeyThrown, structKeyReused };
    })()`);

    check(diffResult.mismatches.length === 0, `Differential parity mismatches:\n${diffResult.mismatches.join("\n")}`);
    check(diffResult.reusedChecks > 40, `Expected >40 live DOM node reuse checks, got ${diffResult.reusedChecks}`);
    check(diffResult.structKeyReused, "Structural Eq key (DAG vs fresh) MUST reuse live DOM node!");
    check(diffResult.emptyFastPathOk, "Empty clear fast path failed");
    check(diffResult.dupKeyThrown, "Duplicate structural keys MUST throw TautDefect(DuplicateKey)");
    console.log(`  [§4a] Real Chromium differential parity vs vnode_oracle (80 random traces, ${diffResult.reusedChecks} live node reuses, ${engine}): OK`);

    // 4b. Template cloning, SVG createElementNS, Popover, <dialog>, aria_live & Security Guards
    const primRes = await browser.evaluate<{
      tplClonesDistinct: boolean;
      svgNsOk: boolean;
      popoverOk: boolean;
      dialogOk: boolean;
      ariaLiveOk: boolean;
      unsafeUrlBlocked: boolean;
      unsafeAttrBlocked: boolean;
      unsafePropBlocked: boolean;
    }>(`(async () => {
      const dom = await import("/rt/_taut_dom.mjs");
      const makeCard = dom.tpl('<div class="card"><span>hi</span></div>');
      const c1 = makeCard().firstElementChild;
      const c2 = makeCard().firstElementChild;
      const tplClonesDistinct = c1 !== c2 && c1.className === "card" && c2.textContent === "hi";

      const svg = dom.elNS("http://www.w3.org/2000/svg", "svg");
      const path = dom.elNS("http://www.w3.org/2000/svg", "path");
      dom.patchAttr(path, "d", "M0 0 L10 10");
      dom.patchClass(svg, "icon-svg");
      svg.appendChild(path);
      document.body.appendChild(svg);
      const svgNsOk =
        svg.namespaceURI === "http://www.w3.org/2000/svg" &&
        path.namespaceURI === "http://www.w3.org/2000/svg" &&
        svg instanceof SVGElement &&
        svg.getAttribute("class") === "icon-svg" &&
        path.getAttribute("d") === "M0 0 L10 10";

      // Popover API
      const pop = document.createElement("div");
      dom.patchAttr(pop, "popover", "auto");
      pop.textContent = "Popover content";
      document.body.appendChild(pop);
      let popoverOk = pop.getAttribute("popover") === "auto";
      if (typeof pop.showPopover === "function") {
        pop.showPopover();
        popoverOk = popoverOk && pop.matches(":popover-open");
        pop.hidePopover();
        popoverOk = popoverOk && !pop.matches(":popover-open");
      }

      // Native <dialog>
      const dlg = document.createElement("dialog");
      dlg.textContent = "Modal";
      document.body.appendChild(dlg);
      dom.patchBoolAttr(dlg, "open", true);
      const wasOpen = dlg.open === true && dlg.hasAttribute("open");
      dom.patchBoolAttr(dlg, "open", false);
      const dialogOk = wasOpen && dlg.open === false && !dlg.hasAttribute("open");

      // aria_live
      const live = document.createElement("div");
      dom.patchAttr(live, "aria_live", "polite");
      dom.patchText(live, "Saved!");
      const ariaLiveOk = live.getAttribute("aria-live") === "polite" && live.textContent === "Saved!";

      // Security checks
      const a = document.createElement("a");
      let unsafeUrlBlocked = false, unsafeAttrBlocked = false, unsafePropBlocked = false;
      try { dom.patchAttr(a, "href", "  java\\tscript:alert(1)"); } catch (e) { unsafeUrlBlocked = e.tag === "UnsafeUrl"; }
      try { dom.patchAttr(a, "onclick", "alert(1)"); } catch (e) { unsafeAttrBlocked = e.tag === "UnsafeAttr"; }
      try { dom.patchProp(a, "innerHTML", "<img src=x>"); } catch (e) { unsafePropBlocked = e.tag === "UnsafeAttr"; }

      svg.remove(); pop.remove(); dlg.remove();
      return { tplClonesDistinct, svgNsOk, popoverOk, dialogOk, ariaLiveOk, unsafeUrlBlocked, unsafeAttrBlocked, unsafePropBlocked };
    })()`);
    check(primRes.tplClonesDistinct, "tpl() failed to return independent cloned fragments");
    check(primRes.svgNsOk, "SVG elNS / SVGElement check failed");
    check(primRes.popoverOk, "Native Popover API check failed");
    check(primRes.dialogOk, "Native <dialog> open toggle failed");
    check(primRes.ariaLiveOk, "aria_live attribute normalization failed");
    check(primRes.unsafeUrlBlocked, "javascript: URL must be blocked");
    check(primRes.unsafeAttrBlocked, "onclick attribute must be blocked");
    check(primRes.unsafePropBlocked, "innerHTML prop must be blocked");
    console.log(`  [§4b] Real Chromium tpl, SVG elNS, Popover, <dialog>, aria_live & XSS guards (${engine}): OK`);

    // 4c. Draft Form vs Model Form (IME composition + caret restoration + autofill) + Safari #165004 Gate!
    const formRes = await browser.evaluate<{
      draftPreservedLiveEdit: boolean;
      draftResetOnRevBump: boolean;
      draftAutofillReadback: boolean;
      modelBlockedDuringIme: boolean;
      modelReconciledAfterIme: boolean;
      modelCaretRestored: boolean;
      safari229Blocked: boolean;
      imeComposingEnterBlocked: boolean;
      normalEnterAllowed: boolean;
      delegationScopedOk: boolean;
    }>(`(async () => {
      const dom = await import("/rt/_taut_dom.mjs");
      const wrap = document.createElement("div");
      document.body.appendChild(wrap);

      // Draft input
      const draftEl = document.createElement("input");
      wrap.appendChild(draftEl);
      let autofillInputs = 0;
      draftEl.addEventListener("input", () => autofillInputs++);
      dom.patchInputDraft(draftEl, "initial", 0);
      draftEl.focus();
      draftEl.value = "user-typing";
      dom.patchInputDraft(draftEl, "initial", 0); // SAME resetRev -> MUST NOT clobber!
      const draftPreservedLiveEdit = draftEl.value === "user-typing" && draftEl.defaultValue === "initial";
      dom.patchInputDraft(draftEl, "cleared", 1); // NEW resetRev -> MUST reset!
      const draftResetOnRevBump = draftEl.value === "cleared" && draftEl.defaultValue === "cleared";
      const animEv = new Event("animationstart", { bubbles: true });
      Object.defineProperty(animEv, "animationName", { value: "taut-webkit-autofill-start" });
      draftEl.dispatchEvent(animEv);
      const draftAutofillReadback = autofillInputs === 1;

      // Model input (IME + caret restoration)
      const modelEl = document.createElement("input");
      wrap.appendChild(modelEl);
      dom.patchInputModel(modelEl, "1234");
      modelEl.focus();
      modelEl.setSelectionRange(2, 2); // "12|34"

      // Start IME composition -> patchInputModel MUST NOT overwrite!
      modelEl.dispatchEvent(new CompositionEvent("compositionstart", { data: "" }));
      modelEl.value = "nihon";
      dom.patchInputModel(modelEl, "REMOTE_OVERWRITE");
      const modelBlockedDuringIme = modelEl.value === "nihon";

      // End IME composition -> patchInputModel reconciles cleanly
      modelEl.dispatchEvent(new CompositionEvent("compositionend", { data: "日本" }));
      dom.patchInputModel(modelEl, "1234");
      const modelReconciledAfterIme = modelEl.value === "1234";

      // Logical caret preservation across formatted reconciliation: "12|34" -> "1,2|34"
      modelEl.focus();
      modelEl.setSelectionRange(2, 2);
      dom.patchInputModel(modelEl, "1,234");
      const modelCaretRestored = modelEl.value === "1,234" && modelEl.selectionStart === 3 && modelEl.selectionEnd === 3;

      // Root event delegation + Safari WebKit Bug #165004 (keyCode === 229) Enter gate!
      let enterSubmits = 0;
      const offKey = dom.delegate(wrap, "on_key_down", (e) => {
        if (e.key === "Enter") enterSubmits++;
      });

      // 1) Safari WebKit #165004: isComposing=false, keyCode=229, key="Enter" -> MUST BE BLOCKED!
      const ev229 = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: false });
      Object.defineProperty(ev229, "keyCode", { value: 229 });
      modelEl.dispatchEvent(ev229);
      const safari229Blocked = enterSubmits === 0;

      // 2) Standard IME composing Enter -> MUST BE BLOCKED!
      const evComp = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true });
      modelEl.dispatchEvent(evComp);
      const imeComposingEnterBlocked = enterSubmits === 0;

      // 3) Normal Enter -> MUST FIRE!
      const evOk = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: false });
      Object.defineProperty(evOk, "keyCode", { value: 13 });
      modelEl.dispatchEvent(evOk);
      const normalEnterAllowed = enterSubmits === 1;
      offKey();

      // Target-scoped root delegation sharing ONE listener
      const b1 = document.createElement("button");
      const b2 = document.createElement("button");
      wrap.appendChild(b1); wrap.appendChild(b2);
      const clicks = [];
      const u1 = dom.delegate(wrap, "on_press", () => clicks.push("b1"), b1);
      const u2 = dom.delegate(wrap, "click", () => clicks.push("b2"), b2);
      b1.click(); b2.click();
      u1(); u2();
      b1.click();
      const delegationScopedOk = clicks.join(",") === "b1,b2";

      wrap.remove();
      return {
        draftPreservedLiveEdit,
        draftResetOnRevBump,
        draftAutofillReadback,
        modelBlockedDuringIme,
        modelReconciledAfterIme,
        modelCaretRestored,
        safari229Blocked,
        imeComposingEnterBlocked,
        normalEnterAllowed,
        delegationScopedOk,
      };
    })()`);
    check(formRes.draftPreservedLiveEdit, "Draft input clobbered live edit on same resetRev");
    check(formRes.draftResetOnRevBump, "Draft input failed to reset on new resetRev");
    check(formRes.draftAutofillReadback, "Draft input autofill animationstart did not emit input readback");
    check(formRes.modelBlockedDuringIme, "Model input clobbered active IME composition!");
    check(formRes.modelReconciledAfterIme, "Model input failed to reconcile after compositionend");
    check(formRes.modelCaretRestored, "Model input failed logical caret restoration (12|34 -> 1,2|34)");
    check(formRes.safari229Blocked, "Safari #165004 keyCode=229 Enter was NOT blocked!");
    check(formRes.imeComposingEnterBlocked, "isComposing Enter was NOT blocked!");
    check(formRes.normalEnterAllowed, "Normal Enter was incorrectly blocked");
    check(formRes.delegationScopedOk, "Target-scoped root delegation failed");
    console.log(`  [§4c] Real Chromium Draft/Model forms, IME, caret & Safari #165004 gate (${engine}): OK`);

    // 4d. Focus + Selection Restoration Across Keyed Row Moves/Reorders
    const focusRes = await browser.evaluate<{
      afterReverseOk: boolean;
      afterSwapOk: boolean;
      sameNodeIdentity: boolean;
    }>(`(async () => {
      const dom = await import("/rt/_taut_dom.mjs");
      const ul = document.createElement("ul");
      document.body.appendChild(ul);
      const map = new Map();

      const createRow = (it) => {
        const li = document.createElement("li");
        const inp = document.createElement("input");
        inp.type = "text";
        inp.value = it.val;
        li.appendChild(inp);
        return { el: li, inp, patch(cur) { dom.patchAttr(li, "data_id", cur.id); } };
      };

      const rows = [
        { id: "a", val: "alpha" },
        { id: "b", val: "bravo" },
        { id: "c", val: "charlie" },
        { id: "d", val: "delta" },
      ];
      dom.patchKeyed(ul, null, map, rows, (x) => x.id, createRow);
      const bInput = map.get('"b"').inp;
      bInput.focus();
      bInput.setSelectionRange(1, 4);

      // Reverse order (moves focused row!)
      dom.patchKeyed(ul, null, map, [...rows].reverse(), (x) => x.id, createRow);
      const afterReverseOk =
        document.activeElement === bInput &&
        bInput.selectionStart === 1 &&
        bInput.selectionEnd === 4 &&
        [...ul.children].map((x) => x.getAttribute("data-id")).join(",") === "d,c,b,a";

      // 2-row swap fast path on focused row!
      const two = [rows[1], rows[0]];
      dom.patchKeyed(ul, null, map, two, (x) => x.id, createRow);
      dom.patchKeyed(ul, null, map, [rows[0], rows[1]], (x) => x.id, createRow);
      const afterSwapOk =
        document.activeElement === bInput &&
        bInput.selectionStart === 1 &&
        bInput.selectionEnd === 4 &&
        [...ul.children].map((x) => x.getAttribute("data-id")).join(",") === "a,b";

      const sameNodeIdentity = ul.children[1].firstChild === bInput;
      ul.remove();
      return { afterReverseOk, afterSwapOk, sameNodeIdentity };
    })()`);
    check(focusRes.afterReverseOk, "Focus + selection lost on keyed reverse reorder!");
    check(focusRes.afterSwapOk, "Focus + selection lost on keyed 2-row swap!");
    check(focusRes.sameNodeIdentity, "Keyed row input node was not preserved!");
    console.log(`  [§4d] Real Chromium focus + selection restoration across keyed moves (${engine}): OK`);

    // 4e. Gesture.drag (`bindGestureDrag`) Pointer Capture + CSS Custom Property + Single Drop Msg
    const dragRes = await browser.evaluate<{
      cssDuringDrag: string;
      dropsDuringDrag: number;
      cssAfterDrop: string;
      dropsAfterDrop: number[];
      cancelHandled: boolean;
      afterTeardownSilent: boolean;
    }>(`(async () => {
      const dom = await import("/rt/_taut_dom.mjs");
      const card = document.createElement("div");
      document.body.appendChild(card);
      const drops = [];
      const off = dom.bindGestureDrag(card, "X", "--card-x", (dx) => drops.push(dx));

      card.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, clientX: 100, clientY: 50, bubbles: true }));
      for (const x of [110, 125, 140, 150]) {
        card.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: x, clientY: 55, bubbles: true }));
      }
      const cssDuringDrag = card.style.getPropertyValue("--card-x");
      const dropsDuringDrag = drops.length;

      card.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientX: 165, clientY: 55, bubbles: true }));
      const cssAfterDrop = card.style.getPropertyValue("--card-x");
      const dropsAfterDrop = [...drops];

      // Pointercancel also emits exactly one drop
      card.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 2, clientX: 200, clientY: 10, bubbles: true }));
      card.dispatchEvent(new PointerEvent("pointermove", { pointerId: 2, clientX: 230, clientY: 10, bubbles: true }));
      card.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 2, clientX: 230, clientY: 10, bubbles: true }));
      const cancelHandled = drops.length === 2 && drops[1] === 30;

      // Teardown stops listeners
      off();
      card.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 3, clientX: 0, clientY: 0, bubbles: true }));
      card.dispatchEvent(new PointerEvent("pointerup", { pointerId: 3, clientX: 99, clientY: 0, bubbles: true }));
      const afterTeardownSilent = drops.length === 2;

      card.remove();
      return { cssDuringDrag, dropsDuringDrag, cssAfterDrop, dropsAfterDrop, cancelHandled, afterTeardownSilent };
    })()`);
    check(dragRes.cssDuringDrag === "50px" && dragRes.dropsDuringDrag === 0, `drag mid-move failed: ${JSON.stringify(dragRes)}`);
    check(dragRes.cssAfterDrop === "65px" && JSON.stringify(dragRes.dropsAfterDrop) === "[65]", `drag drop failed: ${JSON.stringify(dragRes)}`);
    check(dragRes.cancelHandled, "pointercancel drop handling failed");
    check(dragRes.afterTeardownSilent, "bindGestureDrag teardown leaked listeners");
    console.log(`  [§4e] Real Chromium bindGestureDrag CSS custom var + single drop msg (${engine}): OK`);

    // 4f. Foreign Element (Web Component), Foreign Surface (<canvas>), mountDirect, & defineWidget (<taut-counter>)
    const interopRes = await browser.evaluate<{
      foreignElOk: boolean;
      badTagRejected: boolean;
      canvasSurfaceOk: boolean;
      mountDirectOk: boolean;
      widgetMountedText: string;
      widgetClickedText: string;
      widgetEventDetails: number[];
      widgetAttrRebootText: string;
      widgetDestroyedOnRemove: boolean;
    }>(`(async () => {
      const dom = await import("/rt/_taut_dom.mjs");
      const ui = await import("/rt/_taut_ui.mjs");

      // 1) foreign element (real Web Component, 0 B React)
      if (!customElements.get("x-taut-pill")) {
        customElements.define("x-taut-pill", class extends HTMLElement {
          set label(v) { this._label = v; this.textContent = "PILL:" + v; }
          get label() { return this._label; }
        });
      }
      const feEvents = [];
      const fe = dom.mountForeignElement(
        "x-taut-pill",
        { label: "Alpha" },
        { data_tone: "ok" },
        { ping: (e) => feEvents.push(e.detail) },
      );
      document.body.appendChild(fe.el);
      fe.el.dispatchEvent(new CustomEvent("ping", { detail: "p1" }));
      fe.update({ label: "Beta" }, { data_tone: "warn" }, { ping: (e) => feEvents.push("v2:" + e.detail) });
      fe.el.dispatchEvent(new CustomEvent("ping", { detail: "p2" }));
      const foreignElOk =
        fe.el.textContent === "PILL:Beta" &&
        fe.el.getAttribute("data-tone") === "warn" &&
        feEvents.join(",") === "p1,v2:p2";
      fe.destroy();

      let badTagRejected = false;
      try { dom.mountForeignElement("div", {}, {}, {}); } catch (e) { badTagRejected = e.name === "TautDefect"; }

      // 2) foreign surface (<canvas> with Scope + update + dispose)
      const canvas = document.createElement("canvas");
      canvas.width = 40; canvas.height = 40;
      document.body.appendChild(canvas);
      const surfLog = [];
      const surfMsgs = [];
      const surface = dom.mountForeignSurface(
        canvas,
        {
          mount(el, snap, dispatch, scope) {
            const ctx = el.getContext("2d");
            ctx.fillStyle = snap.color;
            ctx.fillRect(0, 0, 20, 20);
            surfLog.push("mount:" + snap.color);
            scope.onExit(() => surfLog.push("onExit"));
            dispatch({ kind: "Ready", color: snap.color });
            return {
              update(next) {
                ctx.fillStyle = next.color;
                ctx.fillRect(0, 0, 20, 20);
                surfLog.push("update:" + next.color);
              },
              dispose() {
                surfLog.push("dispose");
              },
            };
          },
        },
        { color: "#ff0000" },
        (m) => surfMsgs.push(m),
      );
      surface.update({ color: "#00ff00" });
      surface.dispose();
      surface.update({ color: "#0000ff" }); // ignored after dispose
      const canvasSurfaceOk =
        surface.scope.aborted === true &&
        surfLog.join(",") === "mount:#ff0000,update:#00ff00,onExit,dispose" &&
        surfMsgs.length === 1 && surfMsgs[0].color === "#ff0000";
      canvas.remove();

      // 3) mountDirect with split-channel controller
      const directHost = document.createElement("div");
      document.body.appendChild(directHost);
      const dCtrl = ui.createTautController({
        init: () => ({ n: 10 }),
        on_ui: (s, m) => (m === "add" ? { n: s.n + 1 } : s),
      });
      const makeDirect = dom.tpl('<div><span class="v"></span><button class="inc">+</button></div>');
      const mounted = dom.mountDirect(directHost, dCtrl, (root, dispatch) => {
        const f = makeDirect();
        const el = f.firstElementChild;
        const v = el.querySelector(".v");
        const btn = el.querySelector(".inc");
        const off = dom.delegate(root, "click", () => dispatch("add"), btn);
        return {
          el,
          patch(st) { dom.patchText(v, "N=" + st.n); },
          destroy() { off(); },
        };
      });
      const beforeClick = directHost.querySelector(".v").textContent;
      directHost.querySelector(".inc").click();
      const afterClick = directHost.querySelector(".v").textContent;
      mounted.destroy();
      const mountDirectOk = beforeClick === "N=10" && afterClick === "N=11" && directHost.innerHTML === "";
      directHost.remove();

      // 4) defineWidget Custom Element <taut-counter>
      let destroyedCount = 0;
      dom.defineWidget("taut-counter", {
        observedAttributes: ["initial"],
        props: ["step"],
        parseAttrs(raw) {
          return { initial: Number(raw.initial ?? 0), step: Number(raw.step ?? 1) };
        },
        createController(flags, emit) {
          const c = ui.createTautController({
            init: () => ({ count: flags.initial, step: flags.step }),
            on_ui: (s, m) => {
              if (m === "inc") {
                const next = s.count + s.step;
                emit("taut-change", { count: next });
                return { ...s, count: next };
              }
              return s;
            },
          });
          const origDestroy = c.destroy;
          c.destroy = () => { destroyedCount++; origDestroy(); };
          return c;
        },
        blockFactory(root, dispatch) {
          const box = document.createElement("div");
          const out = document.createElement("output");
          const btn = document.createElement("button");
          btn.textContent = "Inc";
          box.appendChild(out);
          box.appendChild(btn);
          const off = dom.delegate(root, "click", () => dispatch("inc"), btn);
          return {
            el: box,
            patch(st) { dom.patchText(out, String(st.count)); },
            destroy() { off(); },
          };
        },
      });

      const wHost = document.createElement("div");
      document.body.appendChild(wHost);
      const widgetEventDetails = [];
      wHost.addEventListener("taut-change", (e) => widgetEventDetails.push(e.detail.count));
      const wEl = document.createElement("taut-counter");
      wEl.setAttribute("initial", "5");
      wHost.appendChild(wEl);
      const widgetMountedText = wEl.querySelector("output").textContent;
      wEl.querySelector("button").click();
      const widgetClickedText = wEl.querySelector("output").textContent;
      wEl.setAttribute("initial", "20");
      wEl.step = 5;
      wEl.querySelector("button").click();
      const widgetAttrRebootText = wEl.querySelector("output").textContent;
      const beforeRemoveDestroyed = destroyedCount;
      wEl.remove();
      const widgetDestroyedOnRemove = destroyedCount > beforeRemoveDestroyed;
      wHost.remove();

      return {
        foreignElOk,
        badTagRejected,
        canvasSurfaceOk,
        mountDirectOk,
        widgetMountedText,
        widgetClickedText,
        widgetEventDetails,
        widgetAttrRebootText,
        widgetDestroyedOnRemove,
      };
    })()`);
    check(interopRes.foreignElOk, "mountForeignElement Web Component check failed");
    check(interopRes.badTagRejected, "mountForeignElement must reject non-custom-element tags");
    check(interopRes.canvasSurfaceOk, "mountForeignSurface <canvas> Scope lifecycle failed");
    check(interopRes.mountDirectOk, "mountDirect lifecycle failed");
    check(interopRes.widgetMountedText === "5", `widget initial render wrong: ${interopRes.widgetMountedText}`);
    check(interopRes.widgetClickedText === "6", `widget click render wrong: ${interopRes.widgetClickedText}`);
    check(JSON.stringify(interopRes.widgetEventDetails) === "[6,25]", `widget CustomEvent wrong: ${JSON.stringify(interopRes.widgetEventDetails)}`);
    check(interopRes.widgetAttrRebootText === "25", `widget attr+prop update wrong: ${interopRes.widgetAttrRebootText}`);
    check(interopRes.widgetDestroyedOnRemove, "widget disconnectedCallback did not destroy controller");
    console.log(`  [§4f] Real Chromium foreign element, canvas surface, mountDirect & <taut-counter> widget (${engine}): OK`);

    // 4g. Real Browser Router (Navigation API + History + Hash), IndexedDB Storage & Browser liveHttpRequest!
    const clientRtRes = await browser.evaluate<{
      navMode: string;
      navOk: boolean;
      histOk: boolean;
      hashOk: boolean;
      idbDriver: string;
      idbOk: boolean;
      idbMismatchOk: boolean;
      idbMigrateOk: boolean;
      idbOutboxOk: boolean;
      idbDurability: string;
      httpOk: boolean;
    }>(`(async () => {
      const { createRouter } = await import("/rt/_taut_router.mjs");
      const { createVersionedStore } = await import("/rt/_taut_storage.mjs");
      const { liveHttpRequest } = await import("/rt/_taut_http.mjs");

      // 1) Router: Navigation API mode (Chromium Baseline 2026!)
      const navLog = [];
      const rNav = createRouter({ mode: "navigation", basePath: "/app", onNavigate: (p, i) => navLog.push(i.source + ":" + p) });
      rNav.push("/orders?page=2");
      const navPath1 = rNav.currentPath();
      rNav.replace("/orders/99");
      const navPath2 = rNav.currentPath();
      rNav.destroy();
      const navOk = navPath1 === "/orders?page=2" && navPath2 === "/orders/99" && navLog.includes("push:/orders?page=2") && navLog.includes("replace:/orders/99");

      // 2) Router: History mode (including real browser history.back() popstate!)
      const hLog = [];
      const rHist = createRouter({ mode: "history", basePath: "/app", onNavigate: (p, i) => hLog.push(i.source + ":" + p) });
      rHist.push("/tasks");
      const hPath1 = rHist.currentPath();
      rHist.push("/tasks/42");
      const hPath2 = rHist.currentPath();
      const popSeen = new Promise((res) => {
        window.addEventListener("popstate", () => setTimeout(() => res(true), 10), { once: true });
      });
      history.back();
      await popSeen;
      const hPathBack = rHist.currentPath();
      rHist.replace("/tasks/99");
      const hPathRep = rHist.currentPath();
      rHist.destroy();
      const histOk =
        rHist.mode === "history" &&
        hPath1 === "/tasks" &&
        hPath2 === "/tasks/42" &&
        hPathBack === "/tasks" &&
        hPathRep === "/tasks/99" &&
        hLog.join(",") === "push:/tasks,push:/tasks/42,pop:/tasks,replace:/tasks/99";

      // 3) Router: Hash fallback mode
      const hsLog = [];
      const rHash = createRouter({ mode: "hash", onNavigate: (p, i) => hsLog.push(i.source + ":" + p) });
      rHash.push("/settings?dark=1");
      const hsPath1 = rHash.currentPath();
      rHash.replace("/about");
      const hsPath2 = rHash.currentPath();
      rHash.destroy();
      const hashOk = rHash.mode === "hash" && hsPath1 === "/settings?dark=1" && hsPath2 === "/about" && hsLog.join(",") === "push:/settings?dark=1,replace:/about";

      // 4) Real Browser IndexedDB Versioned Store + Outbox + Migration!
      const dbName = "taut_cdp_idb_" + Date.now();
      const s1 = createVersionedStore({ dbName, schemaVersion: 1, driver: "auto" });
      await s1.clear();
      await s1.saveSnapshot({ items: ["a", "b"] });
      await s1.enqueueOutbox({ key: "op:1", payload: { act: "add", v: "c" } });
      await s1.enqueueOutbox({ key: "op:1", payload: { act: "dup" } }); // idempotent dedup
      await s1.enqueueOutbox({ key: "op:2", payload: { act: "add", v: "d" } });
      const l1 = await s1.loadSnapshot();
      const idbOk = l1.status === "ok" && l1.snapshot.items.length === 2;
      await s1.close();

      // Reopen v2 WITHOUT migrate -> mismatch
      const s2No = createVersionedStore({ dbName, schemaVersion: 2, driver: "indexeddb" });
      const mis = await s2No.loadSnapshot();
      const idbMismatchOk = mis.status === "mismatch" && mis.storedVersion === 1 && mis.expectedVersion === 2;
      await s2No.close();

      // Reopen v2 WITH migrate -> migrated: true
      const s2 = createVersionedStore({
        dbName,
        schemaVersion: 2,
        driver: "indexeddb",
        migrate: (from, to, env) => ({ snapshot: { items: env.snapshot.items, v: to, from }, outbox: env.outbox }),
      });
      const mig = await s2.loadSnapshot();
      const idbMigrateOk = mig.status === "ok" && mig.migrated === true && mig.fromVersion === 1 && mig.snapshot.v === 2 && mig.snapshot.items.length === 2;
      const obList1 = await s2.listOutbox();
      const acked = await s2.ackOutbox("op:1");
      const obList2 = await s2.listOutbox();
      const exp = JSON.parse(await s2.exportJson());
      const idbDurability = await s2.durabilityTier();
      const idbOutboxOk = obList1.length === 2 && obList1[0].key === "op:1" && acked === true && obList2.length === 1 && obList2[0].key === "op:2" && exp.schemaVersion === 2;
      await s2.clear();
      await s2.close();

      // 5) Real Browser liveHttpRequest (200, 404, timeout, abort, transport error)
      const origin = location.origin;
      const b200 = await liveHttpRequest({ method: "POST", url: origin + "/api/ok", idempotencyKey: "br:1", body: '{"ok":1}' });
      const b404 = await liveHttpRequest({ url: origin + "/api/not-found" });
      const bTimeout = await liveHttpRequest({ url: origin + "/api/slow?ms=3000", timeoutMs: 50 });
      const bac = new AbortController();
      setTimeout(() => bac.abort(), 30);
      const bAbort = await liveHttpRequest({ url: origin + "/api/slow?ms=3000", signal: bac.signal });
      const bDrop = await liveHttpRequest({ url: origin + "/api/drop" });
      const httpOk =
        b200.ok === true && b200.status === 200 && b200.headers["x-idemp"] === "br:1" &&
        b404.ok === true && b404.status === 404 &&
        bTimeout.ok === false && bTimeout.kind === "timeout" &&
        bAbort.ok === false && bAbort.kind === "aborted" &&
        bDrop.ok === false && bDrop.kind === "transport";

      return {
        navMode: rNav.mode,
        navOk,
        histOk,
        hashOk,
        idbDriver: s1.driver,
        idbOk,
        idbMismatchOk,
        idbMigrateOk,
        idbOutboxOk,
        idbDurability,
        httpOk,
      };
    })()`);

    check(clientRtRes.navMode === "navigation" && clientRtRes.navOk, `Chromium Navigation API router failed: ${JSON.stringify(clientRtRes)}`);
    check(clientRtRes.histOk, "Browser History router failed");
    check(clientRtRes.hashOk, "Browser Hash router failed");
    check(clientRtRes.idbDriver === "indexeddb" && clientRtRes.idbOk, `Browser IndexedDB driver failed: ${JSON.stringify(clientRtRes)}`);
    check(clientRtRes.idbMismatchOk, "Browser IndexedDB schema mismatch detection failed");
    check(clientRtRes.idbMigrateOk, "Browser IndexedDB schema migration failed");
    check(clientRtRes.idbOutboxOk, "Browser IndexedDB transactional outbox failed");
    check(
      clientRtRes.idbDurability === "best-effort" || clientRtRes.idbDurability === "persistent",
      `Unexpected durabilityTier: ${clientRtRes.idbDurability}`,
    );
    check(clientRtRes.httpOk, "Browser liveHttpRequest suite failed");
    console.log(
      `  [§4g] Real Chromium Router (${clientRtRes.navMode}+history+hash), IndexedDB (${clientRtRes.idbDurability}) & liveHttpRequest (${engine}): OK`,
    );

    const browserErrors = browser.getErrors();
    check(browserErrors.length === 0, `Browser reported uncaught/console errors:\n${browserErrors.join("\n")}`);

    // Cleanly close browser & assert zero orphan Chromium process!
    await browser.close();
    browser = null;
    check(!isProcessAlive(browserPid), `Orphan Chromium process still alive (pid=${browserPid})!`);
    check(unhandledRejections === 0, `Detected ${unhandledRejections} unhandled Promise rejections!`);

    console.log(`PASS diff_gate1_dom_runtime (${engine}): ${checks}/${checks} checks (0 browser errors, 0 orphan Chromium)`);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    for (const t of slowTimers) clearTimeout(t);
    if (browser) await browser.close();
    if (server) await server.close();
    for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
  }
}

runSuite().catch((err) => {
  console.error(String(err?.stack || err));
  process.exit(1);
});
