import { assert, check, runCases } from "./helpers/harness.ts";
import { withPage } from "./helpers/ui_project.ts";
import {
  cacheControlHeader,
  createSsrResponse,
  emitRegionRecord,
  getActiveSsrScopeCount,
  isBotUserAgent,
  renderHoleChunk,
  renderPageStream,
  TAUT_STREAM_OBSERVER_JS,
  TAUT_STREAM_OBSERVER_SHA256,
  wrapResumableRegion,
  type RenderPageStreamOptions,
  type SsrRegionRecord,
  type SsrShellResult,
} from "../../std/runtime/_taut_ssr.mjs";
import type { RegionResumerHandle, ResumedRegionHandle } from "../../std/runtime/_taut_hydrate.mjs";
import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";

type Hydrate = typeof import("../../std/runtime/_taut_hydrate.mjs");
type Ui = typeof import("../../std/runtime/_taut_ui.mjs");

// Inline data must not end its script element, and the only allowed script is the hashed observer.
const hostile = "</script><script>alert(1)</script><!--\u2028\u2029";
const observerHash = `sha256-${createHash("sha256").update(TAUT_STREAM_OBSERVER_JS).digest("base64")}`;
check(TAUT_STREAM_OBSERVER_SHA256 === observerHash, "the published hash matches the observer script");

await runCases([
  { id: "hole message", html: renderHoleChunk("h", "<p>x</p>", { serverMsg: { text: hostile } }) },
  { id: "region record", html: emitRegionRecord({ mountId: "r", stateJson: { text: hostile } }) },
], ({ html }) => {
  const scripts = html.match(/<\/?script\b[^>]*>/gi) ?? [];
  assert(scripts.length === 2 && scripts[0]!.includes('type="application/json"'), `unexpected script tags: ${scripts.join()}`);
  assert(!/<!--|[\u2028\u2029]/.test(html), "a comment or line separator is not escaped");
});

const publicGet = { isGet: true, isPublicAuth: true, maxAgeS: 60, swrS: 120 };
await runCases([
  { id: "public GET", policy: publicGet, header: "public, max-age=60, stale-while-revalidate=120" },
  { id: "no policy", policy: null, header: "private, no-store" },
  { id: "not GET", policy: { ...publicGet, isGet: false }, header: "private, no-store" },
  { id: "with sign-in", policy: { ...publicGet, isPublicAuth: false }, header: "private, no-store" },
  { id: "with writes", policy: { ...publicGet, hasWrite: true }, header: "private, no-store" },
  { id: "not idempotent", policy: { ...publicGet, hasNonIdemp: true }, header: "private, no-store" },
  { id: "with a private capability", policy: { ...publicGet, hasPrivateCap: true }, header: "private, no-store" },
], (c) => assert(cacheControlHeader(c.policy) === c.header, `got ${cacheControlHeader(c.policy)}`));

// The status is decided before the first byte.
const shell = (result: SsrShellResult): RenderPageStreamOptions => ({ csp: true, resolveShell: () => result });
await runCases<{ id: string; result: SsrShellResult; status: number; body: string }>([
  { id: "redirect", result: { kind: "redirect", status: 303, location: "/login" }, status: 303, body: "" },
  { id: "not found", result: { kind: "notFound", bodyHtml: "<h1>Gone</h1>" }, status: 404, body: "<h1>Gone</h1>" },
  { id: "unauthorized", result: { kind: "unauthorized", bodyHtml: "<p>No</p>" }, status: 401, body: "<p>No</p>" },
], async (c) => {
  const response = await createSsrResponse(shell(c.result));
  const body = await response.text();
  assert(response.status === c.status && (c.body ? body.includes(c.body) : body === ""), `got ${response.status}: ${body}`);
  assert(response.headers.get("location") === (c.result.kind === "redirect" ? c.result.location : null), "wrong location");
});

{
  const page = await createSsrResponse({ ...shell({ kind: "ok", bodyHtml: "<h1>Docs</h1>", clientScriptSrc: "/client.mjs" }), isStatic: true });
  check(!/<script\b/i.test(await page.text()), "a static page has no script");
  check(page.headers.get("content-security-policy") === "script-src 'none'", "a static page allows no script");
}

// A crawler gets the finished page and its real status.
const googlebot = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
check(isBotUserAgent(googlebot) && isBotUserAgent("Slackbot-LinkExpanding 1.0"), "crawlers are recognised");
check(!isBotUserAgent("Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/131.0.0.0 Safari/537.36") && !isBotUserAgent(null), "browsers are no crawlers");
{
  const page = await createSsrResponse({
    userAgent: googlebot,
    resolveShell: (ctx) => ({
      kind: "ok",
      bodyHtml: ctx.defer({
        id: "item",
        fallbackHtml: "<i>Loading</i>",
        resolve: async (scope) => {
          await scope.sleep(5);
          return { html: "<p>Deleted</p>", status: 404 };
        },
      }),
    }),
  });
  const body = await page.text();
  check(page.status === 404 && body.includes("<p>Deleted</p>") && !/Loading|<template/.test(body), `crawler page ${page.status}: ${body}`);
}

await runCases([
  { id: "small chunks", chunkSize: 100, limit: 16 * 1024 },
  { id: "large chunks", chunkSize: 1_000_000, limit: 64 * 1024 },
], async ({ chunkSize, limit }) => {
  const { response } = await renderPageStream({ chunkSize, resolveShell: () => ({ kind: "ok", bodyHtml: "A".repeat(200_000) }) });
  const sizes: number[] = [];
  for await (const chunk of response.body!) sizes.push(chunk.byteLength);
  assert(Math.max(...sizes) === limit, `the largest chunk has ${Math.max(...sizes)} bytes, not ${limit}`);
});

{
  const client = new AbortController();
  const order: string[] = [];
  const stream = await renderPageStream({
    signal: client.signal,
    resolveShell: (ctx) => {
      ctx.scope.onExit(() => order.push("page 1"));
      ctx.scope.onExit(() => order.push("page 2"));
      return {
        kind: "ok",
        bodyHtml: ctx.defer({
          id: "slow",
          fallbackHtml: "<p>Pending</p>",
          resolve: async (scope) => {
            scope.onExit(() => order.push("hole 1"));
            scope.onExit(() => order.push("hole 2"));
            await scope.sleep(60_000);
            return "<p>Never</p>";
          },
        }),
      };
    },
  });
  const reader = stream.response.body!.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  check(first.includes("Pending"), "the shell arrives while a hole is still pending");
  client.abort();
  await reader.cancel();
  await stream.waitUntilDone;
  check(order.join() === "hole 2,hole 1,page 2,page 1", `a disconnect cleans up inner scopes first: ${order.join()}`);
  check(getActiveSsrScopeCount() === 0, "a disconnect leaves no open scope");
}

// Chromium, under the policy that the server sends.
type StreamState = { count: number; notes: string[] };
type StreamMsg = { tag: "Inc" };
type StreamNote = { tag: "Note"; text: string };
type ProbeWindow = Window & { violations?: string[]; regions?: RegionResumerHandle };

async function streamClient(): Promise<void> {
  const ui: Ui = await import("/rt/_taut_ui.mjs" as string);
  const { hydrateDirect }: Hydrate = await import("/rt/_taut_hydrate.mjs" as string);
  const controller = ui.createTautController<StreamState, StreamMsg, never, never, StreamNote>({
    init: () => ({ count: 0, notes: [] }),
    on_ui: (s) => ({ ...s, count: s.count + 1 }),
    on_server: (s, m) => ({ ...s, notes: [...s.notes, m.text] }),
  });
  const spa = hydrateDirect<StreamState, StreamMsg, StreamNote>(document.querySelector("#root")!, controller, (root, dispatch) => ({
    hydrate: () => root.querySelector("button")!.addEventListener("click", () => dispatch({ tag: "Inc" })),
    patch: (s: StreamState) => { root.querySelector("output")!.textContent = `${s.count} ${s.notes.join()}`; },
  }), { getWriteMask: () => 1 });
  Object.assign(window, { spa });
}

async function regionClient(): Promise<void> {
  const { resumeRegions }: Hydrate = await import("/rt/_taut_hydrate.mjs" as string);
  const regions = resumeRegions(document, {
    expectedSchemaVersion: 1,
    expectedCodeVersion: "v1",
    loadRegion: (moduleRef) => import(moduleRef!),
  });
  Object.assign(window, { regions });
}

function resume(mount: Element, state: { n: number }): ResumedRegionHandle {
  let { n } = state;
  mount.querySelector("button")!.addEventListener("click", () => { mount.querySelector("output")!.textContent = String(++n); });
  return {};
}

const region = (mountId: string, record: Partial<SsrRegionRecord>): string => wrapResumableRegion(
  mountId,
  '<button type="button">Add</button><output>3</output>',
  { mountId, schemaVersion: 1, codeVersion: "v1", stateJson: { n: 3 }, moduleRef: `/region/${mountId}.mjs`, kind: "resumable", ...record },
);

const still = Promise.withResolvers<void>();
const moved = Promise.withResolvers<void>();
const pages: Record<string, RenderPageStreamOptions> = {
  "/stream": {
    csp: true,
    resolveShell: (ctx) => {
      const hole = (id: string, ready: Promise<void>): string => ctx.defer({
        id,
        fallbackHtml: `<p id="${id}">Loading</p>`,
        readMask: 1,
        parentRev: 0,
        resolve: async () => {
          await ready;
          return { html: `<p id="${id}">From server</p>`, serverMsg: { tag: "Note", text: id } };
        },
      });
      return {
        kind: "ok",
        clientModuleScripts: ["/stream.mjs"],
        bodyHtml: `<div id="root"><button type="button">+</button><output>0 </output>${hole("still", still.promise)}${hole("moved", moved.promise)}</div>`,
      };
    },
  },
  "/error": {
    csp: true,
    resolveShell: (ctx) => ({
      kind: "ok",
      bodyHtml: ctx.defer({
        id: "failing",
        fallbackHtml: "<p>Loading</p>",
        resolve: () => Promise.reject(new Error("Upstream 503")),
        onError: (e) => `<p>Recovered: ${e instanceof Error ? e.message : ""}</p>`,
      }),
    }),
  },
  "/regions": {
    csp: true,
    resolveShell: () => ({
      kind: "ok",
      clientModuleScripts: ["/regions.mjs"],
      bodyHtml: region("static", { kind: "static" }) + region("cart", {}) + region("like", {}) + region("skew", { schemaVersion: 99 }),
    }),
  },
};
const modules: Record<string, string> = {
  "/stream.mjs": `(${streamClient})();`,
  "/regions.mjs": `(${regionClient})();`,
};
const fetched: string[] = [];

async function serve(path: string, res: ServerResponse): Promise<boolean> {
  const script = modules[path] ?? (path.startsWith("/region/") ? `export ${resume}` : undefined);
  if (path.startsWith("/region/")) fetched.push(path);
  if (script) {
    res.writeHead(200, { "content-type": "text/javascript" }).end(script);
    return true;
  }
  const page = pages[path];
  if (!page) return false;
  const response = await createSsrResponse(page);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  for await (const chunk of response.body!) res.write(chunk);
  res.end();
  return true;
}

await withPage({}, async (page) => {
  await page.browser.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `window.violations = []; addEventListener("securitypolicyviolation", (e) => violations.push(e.violatedDirective + " " + e.blockedURI));`,
  });
  const noViolations = async (id: string): Promise<void> => {
    const violations = await page.run(() => (window as ProbeWindow).violations ?? []);
    check(violations.length === 0, `${id} violates its content security policy: ${violations.join()}`);
  };

  // The load event waits for both holes, so the page is used before it fires.
  const finished = page.browser.waitForEvent("Page.loadEventFired", 15_000);
  await page.browser.send("Page.navigate", { url: `${page.server.url}/stream` });
  await page.until("window.spa");
  const read = (): Promise<{ output: string; still: string; moved: string }> => page.run(() => {
    const text = (selector: string): string => document.querySelector(selector)?.textContent ?? "";
    return { output: text("output"), still: text("#still"), moved: text("#moved") };
  });
  still.resolve();
  await page.until("spa.reconciler.holeLog.length === 1");
  const adopted = await read();
  check(adopted.still === "From server" && adopted.output === "0 still", `an unmoved page takes the streamed HTML: ${JSON.stringify(adopted)}`);
  await page.run(() => document.querySelector("button")!.click());
  moved.resolve();
  await finished;
  await page.until("spa.reconciler.holeLog.length === 2");
  const patched = await read();
  check(patched.moved !== "From server", "HTML rendered for an older state must not appear");
  check(patched.output === "1 still,moved", `the click and both server messages survive: ${patched.output}`);
  await noViolations("a streamed page");

  await page.open("/error");
  const recovered = await page.run(() => document.querySelector("p")?.textContent);
  check(recovered === "Recovered: Upstream 503", `a failed hole shows its error HTML, got ${recovered}`);
  await noViolations("a failed hole");

  await page.open("/regions");
  await page.until("window.regions");
  const click = (id: string): Promise<void> => page.run((mount) => {
    document.querySelector<HTMLButtonElement>(`[data-taut-mount="${mount}"] button`)!.click();
  }, id);
  const count = (id: string): string => `document.querySelector('[data-taut-mount="${id}"] output').textContent`;
  await click("static");
  await click("cart");
  await page.until(`${count("cart")} === "4"`);
  check(fetched.join() === "/region/cart.mjs", `only the clicked region is loaded, got ${fetched.join()}`);
  await click("cart");
  check(await page.browser.evaluate(count("cart")) === "5" && fetched.length === 1, "a resumed region handles its own events");
  const skew = await page.run(async () => {
    try {
      await (window as ProbeWindow).regions!.resume("skew");
      return "resumed";
    } catch (e) {
      return e instanceof Error && "tag" in e ? String(e.tag) : String(e);
    }
  });
  check(skew === "RegionSchemaVersionMismatch", `a region of another version must not start, got ${skew}`);
  await noViolations("a page with regions");
}, async (req, res) => serve(req.url ?? "/", res));

check(getActiveSsrScopeCount() === 0, "finished pages leave no open scope");
