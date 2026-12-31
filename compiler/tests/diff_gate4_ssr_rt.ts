/**
 * Gate 4 Track 1 — Two-Phase Moving-Model Streaming SSR (`_taut_ssr.mjs`),
 * Direct Block-DOM Hydration & Region-Local Resumability (`_taut_hydrate.mjs`),
 * & Pure L3 `Std.Ui.Ssr` Verification Suite.
 *
 * Runs identically under BOTH Bun (1.4.5) and Node (v26.15.1) + Real Headless Chromium CDP:
 *   bun run compiler/tests/diff_gate4_ssr_rt.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_gate4_ssr_rt.ts [--bin <path-to-tautc>]
 */

import { lockContracts } from "./rulesV1.ts";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CdpBrowser, startTestServer } from "./helpers/browser_cdp.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");
const STD_RT_DIR = resolve(STD_DIR, "runtime");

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

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    }
  }
  if (!bin) {
    for (const candidate of [
      "/tmp/tautc-g4-ssr-rt",
      "/tmp/tautc-g3-gate-ver",
      "/tmp/tautc-g3-ver",
      resolve(__dirname, "../tautc"),
      resolve(__dirname, "../taut_driver"),
    ]) {
      if (existsSync(candidate)) {
        bin = candidate;
        break;
      }
    }
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (tautc binary not found)");
  }
  return bin;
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

/**
 * Builds a hash-pinned baseline stdlib matching the binary's `PINNED_STD_SHA256`
 * for `tautc verify --ci` (which forbids `--allow-unpinned-std`).
 */
function createPinnedCiStd(baseTmp: string): string {
  const pinStd = join(baseTmp, "pin_ci_std");
  mkdirSync(pinStd, { recursive: true });
  const manifestPath = join(STD_DIR, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    files: Array<{ path: string; sha256: string }>;
  };
  cpSync(manifestPath, join(pinStd, "manifest.json"));
  for (const entry of manifest.files) {
    const dst = join(pinStd, entry.path);
    mkdirSync(dirname(dst), { recursive: true });
    const livePath = join(STD_DIR, entry.path);
    const liveBuf = existsSync(livePath) ? readFileSync(livePath) : null;
    const liveHash = liveBuf ? createHash("sha256").update(liveBuf).digest("hex") : "";
    if (liveBuf && liveHash === entry.sha256) {
      writeFileSync(dst, liveBuf);
      continue;
    }
    const revList = spawnSync("git", ["rev-list", "-n", "20", "HEAD", "--", `std/${entry.path}`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    const commits = revList.status === 0 ? revList.stdout.trim().split(/\s+/).filter(Boolean) : [];
    let matchedBuf: Buffer | null = null;
    for (const sha of commits) {
      const blob = spawnSync("git", ["show", `${sha}:std/${entry.path}`], {
        cwd: REPO_ROOT,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (blob.status === 0 && blob.stdout) {
        const h = createHash("sha256").update(blob.stdout).digest("hex");
        if (h === entry.sha256) {
          matchedBuf = blob.stdout;
          break;
        }
      }
    }
    if (!matchedBuf) {
      throw new Error(`Unable to locate pinned baseline blob for std/${entry.path} (sha256=${entry.sha256})`);
    }
    writeFileSync(dst, matchedBuf);
  }
  return pinStd;
}

/**
 * Pipes a Web-standard Fetch `Response` into a Node `ServerResponse` chunk-by-chunk,
 * forwarding client socket close -> `AbortController.abort()` (HTTP/2 RST_STREAM / disconnect).
 */
async function pipeFetchResponseToNode(
  fetchRes: Response,
  nodeReq: IncomingMessage,
  nodeRes: ServerResponse,
  abortCtrl: AbortController,
): Promise<void> {
  const headersObj: Record<string, string> = {};
  fetchRes.headers.forEach((v, k) => {
    headersObj[k] = v;
  });
  nodeRes.writeHead(fetchRes.status, headersObj);
  nodeRes.flushHeaders?.();

  if (!fetchRes.body) {
    nodeRes.end();
    return;
  }

  const reader = fetchRes.body.getReader();
  const onClose = () => {
    if (!nodeRes.writableEnded) {
      abortCtrl.abort(new Error("Client disconnected"));
      reader.cancel("Client disconnected").catch(() => {});
    }
  };
  nodeReq.on("close", onClose);
  nodeRes.on("close", onClose);

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0 && !nodeRes.destroyed) {
        await new Promise<void>((res) => {
          const ok = nodeRes.write(Buffer.from(value));
          if (ok) res();
          else nodeRes.once("drain", () => res());
        });
      }
    }
    if (!nodeRes.writableEnded && !nodeRes.destroyed) nodeRes.end();
  } catch {
    if (!nodeRes.destroyed) nodeRes.destroy();
  } finally {
    nodeReq.off("close", onClose);
    nodeRes.off("close", onClose);
    reader.releaseLock();
  }
}

async function runSuite(): Promise<void> {
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  const bin = parseBin();
  console.log(`=== Gate 4 Track 1: Streaming SSR, Direct Hydration, Resumability & Std.Ui.Ssr (${engine}, bin=${bin}) ===`);

  const ssrMod = await import(pathToFileURL(join(STD_RT_DIR, "_taut_ssr.mjs")).href);
  const hydrateMod = await import(pathToFileURL(join(STD_RT_DIR, "_taut_hydrate.mjs")).href);
  const uiMod = await import(pathToFileURL(join(STD_RT_DIR, "_taut_ui.mjs")).href);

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

  try {
    // =========================================================================
    // §1. Zero-React Hygiene & Strict TypeScript `.d.ts` Check (`tsc --noEmit --strict`)
    // =========================================================================
    {
      const ssrSrc = readFileSync(join(STD_RT_DIR, "_taut_ssr.mjs"), "utf8");
      const hydSrc = readFileSync(join(STD_RT_DIR, "_taut_hydrate.mjs"), "utf8");
      check(!/\breact\b/i.test(ssrSrc), "_taut_ssr.mjs must have 0 B React references");
      check(!/\breact\b/i.test(hydSrc), "_taut_hydrate.mjs must have 0 B React references");

      const tscBin = findTsc();
      check(tscBin !== null, "Could not locate tsc for strict .d.ts check");
      const tsDir = mkTmp("taut_g4_dts_");
      const ssrImport = join(STD_RT_DIR, "_taut_ssr");
      const hydImport = join(STD_RT_DIR, "_taut_hydrate");
      writeFileSync(
        join(tsDir, "check_gate4_dts.ts"),
        `import {
  TAUT_STREAM_OBSERVER_JS,
  TAUT_STREAM_OBSERVER_SHA256,
  cspScriptSrcHeader,
  renderObserverScriptTag,
  escapeHtmlText,
  escapeHtmlAttr,
  renderToString,
  isBotUserAgent,
  holePlaceholder,
  renderHoleChunk,
  emitRegionRecord,
  wrapResumableRegion,
  cacheControlHeader,
  createSsrScope,
  getActiveSsrScopeCount,
  renderPageStream,
  createSsrResponse,
  type SsrRegionRecord,
  type RenderPageStreamOptions,
} from ${JSON.stringify(ssrImport)};
import {
  capturePreHydrationInputs,
  restorePreHydrationInputs,
  hydrateCursor,
  swapHoleHtml,
  createMovingModelReconciler,
  applyStreamedHole,
  hydrateDirect,
  readRegionRecord,
  resumeRegions,
  type HydrateControllerLike,
  type StreamedHolePayload,
} from ${JSON.stringify(hydImport)};

const obsJs: string = TAUT_STREAM_OBSERVER_JS;
const obsHash: string = TAUT_STREAM_OBSERVER_SHA256;
const csp: string = cspScriptSrcHeader("'self'");
const tag: string = renderObserverScriptTag();
const t: string = escapeHtmlText("<a>");
const a: string = escapeHtmlAttr('"x"');
const s: string = renderToString((st: { n: number }) => String(st.n), { n: 1 });
const bot: boolean = isBotUserAgent("Googlebot/2.1");
const ph: string = holePlaceholder("h1", "<span>loading</span>");
const hc: string = renderHoleChunk("h1", "<p>ok</p>", { readMask: 1, parentRev: 0, serverMsg: { tag: "Ok" } });
const rec: SsrRegionRecord = {
  mountId: "cart",
  schemaVersion: 1,
  codeVersion: "v1",
  stateJson: '{"n":0}',
  readMask: 1,
  eventTable: { click: "Add" },
  moduleRef: "/cart.mjs",
  kind: "resumable",
  reason: "pure View(UiMsg)",
};
const rr: string = emitRegionRecord(rec);
const wr: string = wrapResumableRegion("cart", "<button>+</button>", rec);
const cc: string = cacheControlHeader({ isGet: true, isPublicAuth: true, maxAgeS: 60, swrS: 120 });
const sc = createSsrScope();
const active: number = getActiveSsrScopeCount();
sc.close();

const opts: RenderPageStreamOptions = {
  csp: true,
  chunkSize: 16384,
  resolveShell: async (ctx) => ({
    kind: "ok",
    bodyHtml: ctx.defer({
      id: "h1",
      fallbackHtml: "loading",
      resolve: async () => ({ html: "<p>done</p>", serverMsg: { tag: "Done" } }),
    }),
  }),
};
const _p1: Promise<Response> = createSsrResponse(opts);
const _p2 = renderPageStream(opts);

declare const rootEl: Element;
declare const ctrl: HydrateControllerLike<{ n: number }, { tag: "Inc" }, { tag: "Loaded" }>;
const cap = capturePreHydrationInputs(rootEl);
const rest = restorePreHydrationInputs(rootEl, cap);
const cur = hydrateCursor(rootEl);
const sw: boolean = swapHoleHtml(rootEl, "h1", "<p>ok</p>");
const recMgr = createMovingModelReconciler(rootEl, ctrl);
const payload: StreamedHolePayload<{ tag: "Loaded" }> = {
  holeId: "h1",
  readMask: 1,
  parentRev: 0,
  serverMsg: { tag: "Loaded" },
  html: "<p>ok</p>",
};
const appRes = applyStreamedHole(recMgr, payload);
const hyd = hydrateDirect(rootEl, ctrl, (r, d, st) => ({
  hydrate(el) { void [el, r, d, st]; },
  patch(next) { void next.n; },
}));
const parsedRec = readRegionRecord<{ n: number }>(document, "cart");
const resumer = resumeRegions(document, {
  loadRegion: async () => ({ resume: () => ({ destroy() {} }) }),
  expectedSchemaVersion: 1,
  expectedCodeVersion: "v1",
});
void [obsJs, obsHash, csp, tag, t, a, s, bot, ph, hc, rr, wr, cc, active, _p1, _p2, rest, cur, sw, appRes, hyd, parsedRec, resumer];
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
          join(tsDir, "check_gate4_dts.ts"),
        ],
        { encoding: "utf8", cwd: tsDir },
      );
      check(tc.status === 0, `strict tsc --noEmit failed on _taut_ssr.d.ts / _taut_hydrate.d.ts:\n${tc.stdout}\n${tc.stderr}`);
      console.log(`  [§1] Zero-React hygiene & strict tsc --noEmit on _taut_ssr.d.ts + _taut_hydrate.d.ts (${engine}): OK`);
    }

    // =========================================================================
    // §2. Pure L3 `Std.Ui.Ssr` — `tautc fmt --check`, Z3 `verify --ci`, & Runtime
    // =========================================================================
    {
      const ssrTtFile = join(STD_DIR, "Std/Ui/Ssr.tt");
      check(existsSync(ssrTtFile), "Missing std/Std/Ui/Ssr.tt");

      // 2a. `tautc fmt --check`
      const fmtRes = spawnSync(bin, ["fmt", "--check", ssrTtFile], { encoding: "utf8" });
      check(fmtRes.status === 0, `tautc fmt --check failed on Std/Ui/Ssr.tt:\n${fmtRes.stdout}\n${fmtRes.stderr}`);

      // 2b. `tautc verify --ci --json`
      const baseTmp = mkTmp("taut_g4_ssr_tt_");
      const pinCiStd = createPinnedCiStd(baseTmp);
      const vProj = join(baseTmp, "verify_proj");
      mkdirSync(join(vProj, "src/VerifyUi"), { recursive: true });
      const ssrTtSrc = readFileSync(ssrTtFile, "utf8").replace("module Std.Ui.Ssr", "module VerifyUi.Ssr");
      writeFileSync(join(vProj, "src/VerifyUi/Ssr.tt"), ssrTtSrc, "utf8");

      lockContracts(bin, vProj, ["--std-dir", pinCiStd]);
      const verRes = spawnSync(bin, ["--std-dir", pinCiStd, "verify", "--ci", "--json", vProj], {
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
      });
      check(verRes.status === 0, `tautc verify --ci failed on Std/Ui/Ssr.tt:\n${verRes.stdout}\n${verRes.stderr}`);
      const verJson = JSON.parse(verRes.stdout.trim()).report as {
        allProved: boolean;
        z3Version: string;
        zombieZ3?: number;
        modules: Array<{
          module: string;
          allProved: boolean;
          functions: Array<{
            fnName: string;
            status: string;
            determinacy?: { status: string };
            vcs: Array<{ id: string; passed: boolean }>;
          }>;
        }>;
      };
      check(verJson.allProved === true, "Std.Ui.Ssr verify --ci must have allProved=true");
      check(verJson.z3Version.includes("Z3"), `Expected real Z3, got ${verJson.z3Version}`);
      check((verJson.zombieZ3 ?? 0) === 0, `Expected zombieZ3=0, got ${verJson.zombieZ3}`);

      const fnNames: string[] = [];
      let totalVcs = 0;
      for (const m of verJson.modules) {
        check(m.allProved === true, `Module ${m.module} must be allProved=true`);
        for (const fn of m.functions) {
          fnNames.push(fn.fnName);
          check(fn.status === "Proved", `${fn.fnName} must be Proved, got ${fn.status}`);
          check(["Complete", "Unchecked"].includes(fn.determinacy?.status ?? ""), `${fn.fnName}'s claim must determine its result, got ${fn.determinacy?.status}`);
          totalVcs += fn.vcs.length;
          check(fn.vcs.every((v) => v.passed), `${fn.fnName} has failed VCs`);
        }
      }
      check(fnNames.includes("decide_hole_adoption"), "Std.Ui.Ssr must prove decide_hole_adoption");
      check(fnNames.includes("derive_cache_policy"), "Std.Ui.Ssr must prove derive_cache_policy");

      // 2c. Build JS and verify runtime behavior across exhaustive inputs
      const buildOut = join(baseTmp, "out_js");
      const buildRes = spawnSync(bin, ["--std-dir", pinCiStd, "build", "--js", "--out", buildOut, vProj], {
        encoding: "utf8",
      });
      check(buildRes.status === 0, `tautc build failed on Std/Ui/Ssr.tt:\n${buildRes.stdout}\n${buildRes.stderr}`);
      const compiledPath = join(buildOut, "_internal", "VerifyUi.Ssr.mjs");
      check(existsSync(compiledPath), `Compiled Ssr.mjs not found at ${compiledPath}`);
      const ssrL3 = await import(pathToFileURL(compiledPath).href);

      // Moving-model adoption law checks
      const dAdopt0 = ssrL3.decide_hole_adoption(0, 3, 0, 0);
      const dAdopt1 = ssrL3.decide_hole_adoption(5, 0, 2, 2);
      const dMovedRev = ssrL3.decide_hole_adoption(0, 3, 1, 0);
      const dMovedMask = ssrL3.decide_hole_adoption(2, 3, 0, 0);
      check(ssrL3.should_adopt_html(dAdopt0) === true, `Expected AdoptHtml when unmoved, got ${JSON.stringify(dAdopt0)}`);
      check(ssrL3.should_adopt_html(dAdopt1) === true, `Expected AdoptHtml when hole_read_mask==0 & same rev, got ${JSON.stringify(dAdopt1)}`);
      check(ssrL3.should_adopt_html(dMovedRev) === false, `Expected PatchFromModel when rev advanced, got ${JSON.stringify(dMovedRev)}`);
      check(ssrL3.should_adopt_html(dMovedMask) === false, `Expected PatchFromModel when moved_mask>0 & hole_read_mask>0, got ${JSON.stringify(dMovedMask)}`);

      // Exhaustive 16-combination region classification check
      for (let bits = 0; bits < 16; bits++) {
        const ev = Boolean(bits & 1);
        const upd = Boolean(bits & 2);
        const ser = Boolean(bits & 4);
        const fgn = Boolean(bits & 8);
        const kind = ssrL3.classify_region(ev, upd, ser, fgn);
        check(
          ssrL3.is_zero_js_region(kind) === (!ev && !upd),
          `classify_region zero-JS law failed for bits=${bits}`,
        );
      }

      // Exhaustive 32-combination fail-closed cache policy check
      for (let bits = 0; bits < 32; bits++) {
        const isGet = Boolean(bits & 1);
        const isPub = Boolean(bits & 2);
        const hasWrite = Boolean(bits & 4);
        const hasNonIdemp = Boolean(bits & 8);
        const hasPrivCap = Boolean(bits & 16);
        const pol = ssrL3.derive_cache_policy(isGet, isPub, hasWrite, hasNonIdemp, hasPrivCap, 60, 300);
        const expectedPublic = isGet && isPub && !hasWrite && !hasNonIdemp && !hasPrivCap;
        check(
          ssrL3.is_public_cache(pol) === expectedPublic,
          `derive_cache_policy fail-closed violation for bits=${bits}: got ${JSON.stringify(pol)}`,
        );
      }

      console.log(
        `  [§2] Std.Ui.Ssr (${engine}): fmt OK | Z3 verify --ci ${fnNames.length}/${fnNames.length} Proved (${totalVcs} VCs, zombieZ3=0) | exhaustive runtime OK`,
      );
    }

    // =========================================================================
    // §3. Escaping, Constant SHA-256 CSP Hash, Inert Hole Chunks & Region Records
    // =========================================================================
    {
      // Fast-path + XSS HTML escaping
      check(ssrMod.escapeHtmlText("plain text 123") === "plain text 123", "escapeHtmlText clean fast-path failed");
      check(
        ssrMod.escapeHtmlText(`<script>alert("x")</script> & <b>`) === `&lt;script&gt;alert("x")&lt;/script&gt; &amp; &lt;b&gt;`,
        "escapeHtmlText escaping mismatch",
      );
      check(ssrMod.escapeHtmlAttr("safe-attr_1") === "safe-attr_1", "escapeHtmlAttr clean fast-path failed");
      check(
        ssrMod.escapeHtmlAttr(`" onclick='alert(1)' & <x>`) === `&quot; onclick=&#39;alert(1)&#39; &amp; &lt;x&gt;`,
        "escapeHtmlAttr escaping mismatch",
      );
      check(ssrMod.renderToString((s: { x: number }) => `<p>${s.x}</p>`, { x: 42 }) === "<p>42</p>", "renderToString fn failed");

      // Exact SHA-256 CSP hash verification (both node:crypto AND Web Crypto SubtleCrypto)
      const nodeHash =
        "sha256-" + createHash("sha256").update(ssrMod.TAUT_STREAM_OBSERVER_JS, "utf8").digest("base64");
      check(
        ssrMod.TAUT_STREAM_OBSERVER_SHA256 === nodeHash,
        `TAUT_STREAM_OBSERVER_SHA256 mismatch: exported=${ssrMod.TAUT_STREAM_OBSERVER_SHA256}, computed=${nodeHash}`,
      );
      const subtleBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ssrMod.TAUT_STREAM_OBSERVER_JS));
      const subtleHash = "sha256-" + Buffer.from(subtleBuf).toString("base64");
      check(ssrMod.TAUT_STREAM_OBSERVER_SHA256 === subtleHash, "SubtleCrypto SHA-256 mismatch");
      check(!ssrMod.TAUT_STREAM_OBSERVER_JS.includes("</script>"), "Observer script must never contain </script>");
      check(!/\beval\s*\(|new\s+Function\b/.test(ssrMod.TAUT_STREAM_OBSERVER_JS), "Observer script must be CSP-safe (no eval/Function)");

      // Inert hole chunk with hostile </script> + <!-- + U+2028/U+2029 JSON payload
      const holeChunk = ssrMod.renderHoleChunk("h-xss", `<p>Safe</p>`, {
        readMask: 4,
        parentRev: 0,
        serverMsg: { text: `</script><script>alert(1)</script><!--\u2028\u2029` },
      });
      check(holeChunk.includes(`<template data-taut-hole="h-xss"`), "Missing <template data-taut-hole>");
      check(holeChunk.includes(`<script type="application/json" data-taut-msg="h-xss">`), "Missing inert JSON script");
      // Verify zero executable <script> tags (only application/json!)
      const scriptTags = [...holeChunk.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);
      check(
        scriptTags.length === 1 && scriptTags[0].includes(`type="application/json"`),
        `Hole chunk must have ZERO executable <script> tags, found: ${JSON.stringify(scriptTags)}`,
      );
      check(!holeChunk.includes("</script><script>"), "Unescaped </script> leaked into hole chunk!");
      check(!holeChunk.includes("\u2028") && !holeChunk.includes("\u2029"), "Unescaped U+2028/U+2029 in hole chunk!");

      // Boundary-relative region record
      const regionTag = ssrMod.emitRegionRecord({
        mountId: "cart-1",
        schemaVersion: 2,
        codeVersion: "2026.04",
        stateJson: { count: 3, note: "</script>" },
        readMask: 5,
        eventTable: { click: "Increment" },
        moduleRef: "/islands/cart.mjs",
        kind: "resumable",
        reason: "pure View(UiMsg)",
      });
      check(regionTag.startsWith(`<script type="application/json" data-taut-region="cart-1">`), "Region tag prefix mismatch");
      check(!regionTag.includes("</script><"), "Region record leaked unescaped </script>");
      const regJsonMatch = regionTag.match(/^<script[^>]*>(.*)<\/script>$/);
      check(regJsonMatch !== null, "Region tag parse match failed");
      const parsedReg = JSON.parse(regJsonMatch[1]);
      check(parsedReg.mountId === "cart-1" && parsedReg.schemaVersion === 2 && parsedReg.codeVersion === "2026.04", "Region record metadata mismatch");
      check(parsedReg.kind === "resumable" && parsedReg.readMask === 5 && parsedReg.moduleRef === "/islands/cart.mjs", "Region record fields mismatch");
      check(JSON.parse(parsedReg.stateJson).count === 3, "Region record stateJson mismatch");

      // Fail-closed Cache-Control header
      check(ssrMod.cacheControlHeader(null) === "private, no-store", "Null policy must be private");
      check(
        ssrMod.cacheControlHeader({ isGet: true, isPublicAuth: false, maxAgeS: 60, swrS: 120 }) === "private, no-store",
        "Authenticated route must be private",
      );
      check(
        ssrMod.cacheControlHeader({ isGet: true, isPublicAuth: true, hasWrite: true, maxAgeS: 60, swrS: 120 }) === "private, no-store",
        "Write route must be private",
      );
      check(
        ssrMod.cacheControlHeader({ isGet: true, isPublicAuth: true, maxAgeS: 60, swrS: 120 }) === "public, max-age=60, stale-while-revalidate=120",
        "Public read-only GET route must allow public caching",
      );

      console.log(`  [§3] HTML escapers, constant SHA-256 (${ssrMod.TAUT_STREAM_OBSERVER_SHA256}), inert holes & region records (${engine}): OK`);
    }

    // =========================================================================
    // §4. Two-Phase Streaming SSR Server Semantics (Pre-Flush, isBot, 0 B Static, Backpressure, Scope Cancel)
    // =========================================================================
    {
      // 4a. Pre-flush 302/303 redirect, 404, 401 BEFORE flushing 200
      const redirRes = await ssrMod.createSsrResponse({
        resolveShell: async () => ({ kind: "redirect", status: 303, location: "/login?next=%2Fcheckout" }),
      });
      check(redirRes.status === 303 && redirRes.headers.get("location") === "/login?next=%2Fcheckout", "303 redirect failed");
      check((await redirRes.text()) === "", "Redirect must have empty body");

      const notFoundRes = await ssrMod.createSsrResponse({
        resolveShell: async () => ({ kind: "notFound", title: "Missing", bodyHtml: "<h1>404 Not Found</h1>" }),
      });
      check(notFoundRes.status === 404, `Expected 404, got ${notFoundRes.status}`);
      check((await notFoundRes.text()).includes("<h1>404 Not Found</h1>"), "404 body mismatch");

      const unauthRes = await ssrMod.createSsrResponse({
        resolveShell: async () => ({ kind: "unauthorized", bodyHtml: "<p>Auth required</p>" }),
      });
      check(unauthRes.status === 401, `Expected 401, got ${unauthRes.status}`);

      // 4b. Static `View(Never)` page ships literally 0 B client JS!
      const staticStream = await ssrMod.renderPageStream({
        isStatic: true,
        csp: true,
        resolveShell: async () => ({
          kind: "ok",
          title: "Static Docs",
          headHtml: `<meta property="og:title" content="Static Docs">`,
          bodyHtml: `<main><h1>Zero JS Page</h1><p>Pure HTML</p></main>`,
          clientScriptSrc: "/should-not-emit.mjs",
          cachePolicy: { isGet: true, isPublicAuth: true, maxAgeS: 300, swrS: 600 },
        }),
      });
      const staticHtml = await staticStream.response.text();
      check(staticStream.isStatic === true && staticStream.status === 200, "Static stream flags mismatch");
      check(!/<script\b/i.test(staticHtml), `Static View(Never) page MUST emit 0 B client JS (0 <script> tags), got:\n${staticHtml}`);
      check(staticStream.headers.get("content-security-policy") === "script-src 'none'", "Static CSP should be script-src 'none'");
      check(staticHtml.includes(`<meta property="og:title" content="Static Docs">`), "Pre-flush OpenGraph meta missing");

      // 4c. `isBotUserAgent` detection & automatic `waitForAll` mode with exact final status code
      for (const botUa of [
        "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
        "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
        "Twitterbot/1.0",
        "Slackbot-LinkExpanding 1.0",
        "facebookexternalhit/1.1",
      ]) {
        check(ssrMod.isBotUserAgent(botUa) === true, `Expected bot UA true for: ${botUa}`);
      }
      for (const humanUa of [
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 HeadlessChrome/131.0.0.0 Safari/537.36",
        "",
        null,
        undefined,
      ]) {
        check(ssrMod.isBotUserAgent(humanUa) === false, `Expected bot UA false for: ${String(humanUa)}`);
      }

      const botResult = await ssrMod.renderPageStream({
        userAgent: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
        resolveShell: async (ctx: any) => {
          check(ctx.isBot === true && ctx.waitForAll === true, "Crawler context must enable waitForAll");
          const hole = ctx.defer({
            id: "product",
            fallbackHtml: "<span>Loading...</span>",
            resolve: async (sc: any) => {
              await sc.sleep(25);
              return { html: `<article id="prod">Widget $19.99</article>`, status: 200 };
            },
          });
          return { kind: "ok", title: "Product", bodyHtml: `<main>${hole}</main>` };
        },
      });
      const botHtml = await botResult.response.text();
      check(botResult.status === 200 && botResult.waitForAll === true, "Bot response status/waitForAll mismatch");
      check(botHtml.includes(`<article id="prod">Widget $19.99</article>`), "Bot HTML must splice resolved hole directly");
      check(!botHtml.includes(`<template data-taut-hole`), "Bot waitForAll HTML must not leave un-spliced <template> chunks");
      check(!botHtml.includes("<span>Loading...</span>"), "Bot HTML must replace fallback");

      // Bot 404 status propagated from hole in waitForAll mode
      const bot404 = await ssrMod.renderPageStream({
        userAgent: "Twitterbot/1.0",
        resolveShell: async (ctx: any) => ({
          kind: "ok",
          bodyHtml: ctx.defer({
            id: "missing-item",
            fallbackHtml: "...",
            resolve: async () => ({ html: "<p>Item deleted</p>", status: 404 }),
          }),
        }),
      });
      check(bot404.status === 404 && bot404.response.status === 404, `Bot waitForAll must return exact 404, got ${bot404.status}`);
      await bot404.response.text();

      // 4d. Bounded 16–64 KiB pull-driven backpressure
      const bigBody = "A".repeat(130_000);
      const bpRes = await ssrMod.renderPageStream({
        chunkSize: 16 * 1024,
        resolveShell: async () => ({ kind: "ok", bodyHtml: `<pre>${bigBody}</pre>` }),
      });
      check(bpRes.chunkSize === 16 * 1024, `Expected 16 KiB chunkSize, got ${bpRes.chunkSize}`);
      const bpReader = bpRes.response.body!.getReader();
      let bpChunks = 0;
      let bpMaxChunk = 0;
      let bpTotalBytes = 0;
      for (;;) {
        const { value, done } = await bpReader.read();
        if (done) break;
        bpChunks++;
        bpMaxChunk = Math.max(bpMaxChunk, value.byteLength);
        bpTotalBytes += value.byteLength;
      }
      check(bpChunks >= 8, `Expected >= 8 bounded chunks for >130 KiB body, got ${bpChunks}`);
      check(bpMaxChunk <= 16 * 1024, `Backpressure chunk exceeded 16 KiB cap: ${bpMaxChunk}`);
      check(bpTotalBytes > 130_000, `Total streamed bytes too small: ${bpTotalBytes}`);

      // Verify clamping to [16 KiB, 64 KiB]
      const clampLow = await ssrMod.renderPageStream({ chunkSize: 100, resolveShell: async () => ({ kind: "ok", bodyHtml: "hi" }) });
      const clampHigh = await ssrMod.renderPageStream({ chunkSize: 1_000_000, resolveShell: async () => ({ kind: "ok", bodyHtml: "hi" }) });
      check(clampLow.chunkSize === 16 * 1024 && clampHigh.chunkSize === 64 * 1024, "chunkSize clamp to [16 KiB, 64 KiB] failed");
      await clampLow.response.text();
      await clampHigh.response.text();

      // 4e. Aborted stream cancels Scope(r), runs LIFO onExit immediately, and leaves activeScopes === 0!
      {
        const abortCtrl = new AbortController();
        const lifoOrder: string[] = [];
        let holeAborted = false;
        let holeStarted = false;

        const abortStream = await ssrMod.renderPageStream({
          signal: abortCtrl.signal,
          resolveShell: async (ctx: any) => {
            ctx.scope.onExit(() => lifoOrder.push("req-first"));
            ctx.scope.onExit(() => lifoOrder.push("req-second"));
            return {
              kind: "ok",
              bodyHtml: ctx.defer({
                id: "stalled-abort-hole",
                fallbackHtml: "<p>Pending...</p>",
                resolve: async (holeScope: any) => {
                  holeStarted = true;
                  holeScope.onExit(() => lifoOrder.push("hole-a"));
                  holeScope.onExit(() => lifoOrder.push("hole-b"));
                  holeScope.onAbort(() => {
                    holeAborted = true;
                  });
                  await holeScope.sleep(10_000);
                  return { html: "<p>Should never finish</p>" };
                },
              }),
            };
          },
        });

        const reader = abortStream.response.body!.getReader();
        const t0 = performance.now();
        const firstChunk = await reader.read();
        const shellMs = performance.now() - t0;
        check(!firstChunk.done && new TextDecoder().decode(firstChunk.value).includes("Pending..."), "Shell did not flush immediately");
        check(shellMs < 150, `Shell flush took ${shellMs.toFixed(1)} ms (must be < 150 ms)`);
        check(ssrMod.getActiveSsrScopeCount() >= 2, `Expected active request + hole scopes >= 2, got ${ssrMod.getActiveSsrScopeCount()}`);

        // Simulate HTTP/2 RST_STREAM / client abort immediately!
        const tAbort = performance.now();
        abortCtrl.abort(new Error("RST_STREAM"));
        await reader.cancel("RST_STREAM");
        await abortStream.waitUntilDone;
        const abortMs = performance.now() - tAbort;

        check(Boolean(holeStarted), "Deferred hole should have started");
        check(Boolean(holeAborted), "Deferred hole Scope must abort on stream disconnect");
        check(abortMs < 200, `Abort cleanup stalled (${abortMs.toFixed(1)} ms) — leaked timer?`);
        check(
          lifoOrder.join(",") === "hole-b,hole-a,req-second,req-first",
          `LIFO onExit cleanup order mismatch: ${JSON.stringify(lifoOrder)}`,
        );
        check(
          ssrMod.getActiveSsrScopeCount() === 0,
          `Scope leak detected after abort: activeScopes=${ssrMod.getActiveSsrScopeCount()}`,
        );
      }

      // 4f. Moving-model unit check (controller._dispatchServer + movedMask & readMask)
      {
        const serverMsgs: unknown[] = [];
        let rev = 0;
        let state = { count: 0, feed: "loading" };
        const fakeCtrl = {
          getSnapshot: () => ({ state, revision: rev }),
          subscribe: () => () => {},
          dispatch(msg: { tag: string }) {
            if (msg.tag === "Inc") {
              state = { ...state, count: state.count + 1 };
              rev++;
            }
          },
          _dispatchServer(msg: { tag: string; feed: string }) {
            serverMsgs.push(msg);
            state = { ...state, feed: msg.feed };
            rev++;
          },
        };
        const rec = hydrateMod.createMovingModelReconciler(null, fakeCtrl, {
          getWriteMask: (msg: { tag: string }) => (msg.tag === "Inc" ? 0b01 : 0),
        });
        // Client moves state BEFORE hole lands (S_0 -> S_1)
        rec.dispatchUi({ tag: "Inc" });
        check(rec.movedMask === 0b01 && rec.rev === 1, `Expected movedMask=1, rev=1; got ${rec.movedMask}, ${rec.rev}`);
        const res = hydrateMod.applyStreamedHole(rec, {
          holeId: "h1",
          readMask: 0b01,
          parentRev: 0,
          serverMsg: { tag: "FeedReady", feed: "fresh-feed" },
          html: "<span>STALE S0</span>",
        });
        check(res.decision === "PatchFromModel" && res.adoptedHtml === false && res.discardedStaleHtml === true, "Must discard stale S_0 HTML");
        check(res.deliveredServerMsg === true && serverMsgs.length === 1, "Must ALWAYS deliver serverMsg to _dispatchServer");
        check(state.count === 1 && state.feed === "fresh-feed", "State must keep client count=1 + server feed=fresh-feed");
      }

      check(ssrMod.getActiveSsrScopeCount() === 0, `Active scopes leaked in §4: ${ssrMod.getActiveSsrScopeCount()}`);
      console.log(`  [§4] Two-phase SSR (pre-flush, isBot, 0 B static, 16-64 KiB backpressure, Scope cancel, moving-model) (${engine}): OK`);
    }

    // =========================================================================
    // §5. Real Headless Chromium CDP End-to-End Tests
    // =========================================================================
    const islandRequests: string[] = [];
    const clientTmp = mkTmp("taut_g4_client_");

    // Client module for 10s moving-model streaming test
    writeFileSync(
      join(clientTmp, "stream_moving_app.mjs"),
      `import { createTautController } from "/std/runtime/_taut_ui.mjs";
import { hydrateDirect } from "/std/runtime/_taut_hydrate.mjs";

const root = document.getElementById("app");
const ctrl = createTautController({
  init: () => ({ count: 0, slowNote: "waiting", fastNote: "waiting", serverMsgs: [] }),
  on_ui: (s, msg) => {
    if (msg.tag === "Inc") return { ...s, count: s.count + 1 };
    return s;
  },
  on_server: (s, msg) => {
    const serverMsgs = [...s.serverMsgs, msg];
    if (msg.tag === "FastLoaded") return { ...s, fastNote: msg.note, serverMsgs };
    if (msg.tag === "SlowLoaded") return { ...s, slowNote: msg.note, serverMsgs };
    return { ...s, serverMsgs };
  },
});

const app = hydrateDirect(
  root,
  ctrl,
  (rootEl, dispatch) => {
    const btn = rootEl.querySelector("#inc-btn");
    const countSpan = rootEl.querySelector("#live-count");
    const slowSummary = rootEl.querySelector("#slow-summary");
    const fastSummary = rootEl.querySelector("#fast-summary");
    const onClick = () => dispatch({ tag: "Inc" });
    return {
      hydrate() {
        btn.addEventListener("click", onClick);
      },
      patch(state) {
        countSpan.textContent = "Clicks: " + state.count;
        slowSummary.textContent = "Model(count=" + state.count + ", slow=" + state.slowNote + ")";
        fastSummary.textContent = "Fast(" + state.fastNote + ")";
      },
      destroy() {
        btn.removeEventListener("click", onClick);
      },
    };
  },
  {
    getWriteMask: (msg) => (msg.tag === "Inc" ? 1 : 0),
  },
);

window.__tautTestApp = { ctrl, app };
`,
      "utf8",
    );

    // Client module for unmoved AdoptHtml streaming test
    writeFileSync(
      join(clientTmp, "stream_adopt_app.mjs"),
      `import { createTautController } from "/std/runtime/_taut_ui.mjs";
import { hydrateDirect } from "/std/runtime/_taut_hydrate.mjs";

const root = document.getElementById("app");
const ctrl = createTautController({
  init: () => ({ status: "loading", items: [] }),
  on_ui: (s) => s,
  on_server: (s, msg) => (msg.tag === "ItemsReady" ? { status: "ready", items: msg.items } : s),
});

const app = hydrateDirect(root, ctrl, (rootEl) => {
  const statusEl = rootEl.querySelector("#status-line");
  return {
    hydrate() {},
    patch(state) {
      statusEl.textContent = state.status + ":" + state.items.length;
    },
  };
});

window.__tautAdoptApp = { ctrl, app };
`,
      "utf8",
    );

    // Client module for pre-hydration input preservation test
    writeFileSync(
      join(clientTmp, "pre_hydrate_app.mjs"),
      `import { createTautController } from "/std/runtime/_taut_ui.mjs";
import { hydrateDirect } from "/std/runtime/_taut_hydrate.mjs";

window.__runPreHydrateTest = () => {
  const root = document.getElementById("form-root");
  const nameBefore = document.getElementById("name-input");
  const bioBefore = document.getElementById("bio-area");
  const agreeBefore = document.getElementById("agree-box");
  const planBefore = document.getElementById("plan-select");
  const saveBefore = document.getElementById("save-btn");

  const ctrl = createTautController({
    init: () => ({ name: "ServerInit", bio: "ServerBio", agree: false, plan: "free", savedCount: 0 }),
    on_ui: (s, msg) => (msg.tag === "Save" ? { ...s, savedCount: s.savedCount + 1 } : s),
    on_server: (s) => s,
  });

  let preEditsCaptured = [];
  const app = hydrateDirect(
    root,
    ctrl,
    (rootEl, dispatch) => {
      const nameEl = rootEl.querySelector("#name-input");
      const bioEl = rootEl.querySelector("#bio-area");
      const agreeEl = rootEl.querySelector("#agree-box");
      const planEl = rootEl.querySelector("#plan-select");
      const saveBtn = rootEl.querySelector("#save-btn");
      const savedOut = rootEl.querySelector("#saved-out");
      const onClick = () => dispatch({ tag: "Save" });
      return {
        hydrate() {
          saveBtn.addEventListener("click", onClick);
        },
        patch(st) {
          // Deliberately try to write server S_0 defaults on initial patch:
          // hydrateDirect MUST preserve pre-hydration user typing over initial S_0!
          if (st.savedCount === 0) {
            nameEl.value = st.name;
            bioEl.value = st.bio;
            agreeEl.checked = st.agree;
            planEl.value = st.plan;
          }
          savedOut.textContent = "saved:" + st.savedCount;
        },
        destroy() {
          saveBtn.removeEventListener("click", onClick);
        },
      };
    },
    {
      onPreHydrationInput(restored) {
        preEditsCaptured = restored.map((r) => ({ key: r.key, value: r.value, checked: r.checked }));
      },
    },
  );

  saveBefore.click();

  return {
    adoptedInPlace: app.adoptedInPlace,
    sameNameNode: nameBefore === document.getElementById("name-input"),
    sameBioNode: bioBefore === document.getElementById("bio-area"),
    sameAgreeNode: agreeBefore === document.getElementById("agree-box"),
    samePlanNode: planBefore === document.getElementById("plan-select"),
    nameVal: document.getElementById("name-input").value,
    bioVal: document.getElementById("bio-area").value,
    agreeChecked: document.getElementById("agree-box").checked,
    planVal: document.getElementById("plan-select").value,
    savedText: document.getElementById("saved-out").textContent,
    preEditsCount: preEditsCaptured.length,
    activeId: document.activeElement ? document.activeElement.id : "",
  };
};
`,
      "utf8",
    );

    // Resumable island modules
    writeFileSync(
      join(clientTmp, "island_cart.mjs"),
      `export function resume(mountEl, state) {
  let items = state.items;
  const btn = mountEl.querySelector("#cart-add");
  const out = mountEl.querySelector("#cart-count");
  const onClick = () => {
    items += 1;
    out.textContent = String(items);
  };
  btn.addEventListener("click", onClick);
  return {
    destroy() {
      btn.removeEventListener("click", onClick);
    },
  };
}
`,
      "utf8",
    );
    writeFileSync(
      join(clientTmp, "island_like.mjs"),
      `export function resume(mountEl, state) {
  let likes = state.likes;
  const btn = mountEl.querySelector("#like-btn");
  const out = mountEl.querySelector("#like-count");
  const onClick = () => {
    likes += 1;
    out.textContent = String(likes);
  };
  btn.addEventListener("click", onClick);
  return {
    destroy() {
      btn.removeEventListener("click", onClick);
    },
  };
}
`,
      "utf8",
    );
    writeFileSync(
      join(clientTmp, "resume_boot.mjs"),
      `import { resumeRegions } from "/std/runtime/_taut_hydrate.mjs";

const loadCalls = [];
const resumer = resumeRegions(document, {
  expectedSchemaVersion: 1,
  expectedCodeVersion: "v1",
  loadRegion: async (moduleRef, record) => {
    loadCalls.push({ mountId: record.mountId, moduleRef });
    return await import(moduleRef);
  },
});

window.__tautResumeTest = { resumer, loadCalls };
`,
      "utf8",
    );

    // CSP violation tracker external module (allowed via `'self'`, zero inline script!)
    writeFileSync(
      join(clientTmp, "csp_watch.mjs"),
      `window.__cspViolations = [];
document.addEventListener("securitypolicyviolation", (e) => {
  window.__cspViolations.push({
    violatedDirective: e.violatedDirective,
    blockedURI: e.blockedURI,
    sample: e.sample,
  });
});
`,
      "utf8",
    );

    server = await startTestServer(
      {
        "/std/runtime/": STD_RT_DIR,
        "/client/": clientTmp,
      },
      async (req, res) => {
        const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
        const pathname = reqUrl.pathname;

        if (pathname.startsWith("/islands/")) {
          islandRequests.push(pathname);
          const file = pathname === "/islands/cart.mjs" ? "island_cart.mjs" : pathname === "/islands/like.mjs" ? "island_like.mjs" : "";
          if (file) {
            res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
            res.end(readFileSync(join(clientTmp, file)));
            return true;
          }
        }

        if (pathname === "/page/static") {
          const ac = new AbortController();
          const fetchRes = await ssrMod.createSsrResponse({
            signal: ac.signal,
            isStatic: true,
            csp: true,
            resolveShell: async () => ({
              kind: "ok",
              title: "Static Page",
              bodyHtml: `<main id="static-main"><h1>Static View(Never)</h1></main>`,
            }),
          });
          await pipeFetchResponseToNode(fetchRes, req, res, ac);
          return true;
        }

        if (pathname === "/page/stream-10s") {
          const ac = new AbortController();
          const fetchRes = await ssrMod.createSsrResponse({
            signal: ac.signal,
            csp: true,
            resolveShell: async (ctx: any) => {
              const fastPh = ctx.defer({
                id: "fast-hole",
                fallbackHtml: `<span id="fast-slot">Fast loading...</span>`,
                readMask: 2,
                parentRev: 0,
                resolve: async (sc: any) => {
                  await sc.sleep(60);
                  return {
                    html: `<span id="fast-slot">Fast ready!</span>`,
                    serverMsg: { tag: "FastLoaded", note: "fast-ok" },
                  };
                },
              });
              const slowPh = ctx.defer({
                id: "slow-10s-hole",
                fallbackHtml: `<span id="slow-slot">Slow 10s loading...</span>`,
                readMask: 1,
                parentRev: 0,
                resolve: async (sc: any) => {
                  // Explicit RFC Gate 4 10-second stalled hole!
                  await sc.sleep(10_000);
                  return {
                    html: `<span id="slow-slot">Clicks: 0 (STALE S0)</span>`,
                    serverMsg: { tag: "SlowLoaded", note: "arrived-at-10s" },
                  };
                },
              });
              return {
                kind: "ok",
                title: "10s Moving-Model Stream",
                clientModuleScripts: ["/client/csp_watch.mjs", "/client/stream_moving_app.mjs"],
                bodyHtml: `<div id="app"><h1 id="shell-title">Shell Ready</h1><button id="inc-btn" type="button">Increment</button><div id="live-count">Clicks: 0</div><div id="slow-summary">Model(count=0, slow=waiting)</div><div id="fast-summary">Fast(waiting)</div><div id="fast-box">${fastPh}</div><div id="slow-box">${slowPh}</div></div>`,
              };
            },
          });
          await pipeFetchResponseToNode(fetchRes, req, res, ac);
          return true;
        }

        if (pathname === "/page/stream-adopt") {
          const ac = new AbortController();
          const fetchRes = await ssrMod.createSsrResponse({
            signal: ac.signal,
            csp: true,
            resolveShell: async (ctx: any) => {
              const hole = ctx.defer({
                id: "items-hole",
                fallbackHtml: `<p id="items-content">Loading items...</p>`,
                readMask: 1,
                parentRev: 0,
                resolve: async (sc: any) => {
                  await sc.sleep(80);
                  return {
                    html: `<p id="items-content">Adopted 3 SSR items</p>`,
                    serverMsg: { tag: "ItemsReady", items: ["a", "b", "c"] },
                  };
                },
              });
              return {
                kind: "ok",
                title: "AdoptHtml Stream",
                clientModuleScripts: ["/client/csp_watch.mjs", "/client/stream_adopt_app.mjs"],
                bodyHtml: `<div id="app"><div id="status-line">loading:0</div><section id="items-wrap">${hole}</section></div>`,
              };
            },
          });
          await pipeFetchResponseToNode(fetchRes, req, res, ac);
          return true;
        }

        if (pathname === "/page/stream-error") {
          const ac = new AbortController();
          const fetchRes = await ssrMod.createSsrResponse({
            signal: ac.signal,
            csp: true,
            resolveShell: async (ctx: any) => {
              const hole = ctx.defer({
                id: "err-hole",
                fallbackHtml: `<span id="err-slot">Loading risky section...</span>`,
                resolve: async (sc: any) => {
                  await sc.sleep(40);
                  throw new Error("Upstream 503");
                },
                onError: (err: unknown) => ({
                  html: `<div id="err-slot" class="err-box">Recovered: ${ssrMod.escapeHtmlText((err as Error).message)}</div>`,
                  serverMsg: { tag: "HoleFailed", message: (err as Error).message },
                }),
              });
              return {
                kind: "ok",
                title: "Error Boundary Stream",
                clientModuleScripts: ["/client/csp_watch.mjs"],
                bodyHtml: `<main id="err-main">${hole}</main>`,
              };
            },
          });
          await pipeFetchResponseToNode(fetchRes, req, res, ac);
          return true;
        }

        if (pathname === "/page/pre-hydrate") {
          res.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "content-security-policy": "script-src 'self'",
          });
          res.end(
            `<!doctype html><html><head><meta charset="utf-8"><title>Pre-Hydration</title></head><body>` +
              `<div id="form-root">` +
              `<input id="name-input" type="text" value="ServerInit">` +
              `<textarea id="bio-area">ServerBio</textarea>` +
              `<input id="agree-box" type="checkbox">` +
              `<select id="plan-select"><option value="free" selected>Free</option><option value="pro">Pro</option></select>` +
              `<button id="save-btn" type="button">Save</button>` +
              `<span id="saved-out">saved:0</span>` +
              `</div>` +
              `<script type="module" src="/client/csp_watch.mjs"></script>` +
              `<script type="module" src="/client/pre_hydrate_app.mjs"></script>` +
              `</body></html>`,
          );
          return true;
        }

        if (pathname === "/page/resumable") {
          const staticRegion = ssrMod.wrapResumableRegion(
            "region-static",
            `<button id="static-btn" type="button">Static Only</button>`,
            { kind: "static", reason: "View(Never)" },
          );
          const cartRegion = ssrMod.wrapResumableRegion(
            "region-cart",
            `<button id="cart-add" type="button">Add Cart</button><span id="cart-count">3</span>`,
            {
              schemaVersion: 1,
              codeVersion: "v1",
              stateJson: { items: 3 },
              readMask: 1,
              eventTable: { click: "AddCart" },
              moduleRef: "/islands/cart.mjs",
              kind: "resumable",
              reason: "pure View(UiMsg)",
            },
          );
          const likeRegion = ssrMod.wrapResumableRegion(
            "region-like",
            `<button id="like-btn" type="button">Like</button><span id="like-count">10</span>`,
            {
              schemaVersion: 1,
              codeVersion: "v1",
              stateJson: { likes: 10 },
              readMask: 2,
              eventTable: { click: "Like" },
              moduleRef: "/islands/like.mjs",
              kind: "resumable",
              reason: "pure View(UiMsg)",
            },
          );
          const badVerRegion = ssrMod.wrapResumableRegion(
            "region-skew",
            `<button id="skew-btn" type="button">Skew</button>`,
            {
              schemaVersion: 99,
              codeVersion: "v99",
              stateJson: { x: 1 },
              readMask: 4,
              eventTable: { click: "Go" },
              moduleRef: "/islands/like.mjs",
              kind: "resumable",
              reason: "skew test",
            },
          );
          res.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "content-security-policy": "script-src 'self'",
          });
          res.end(
            `<!doctype html><html><head><meta charset="utf-8"><title>Resumable Regions</title></head><body>` +
              staticRegion +
              cartRegion +
              likeRegion +
              badVerRegion +
              `<script type="module" src="/client/csp_watch.mjs"></script>` +
              `<script type="module" src="/client/resume_boot.mjs"></script>` +
              `</body></html>`,
          );
          return true;
        }

        return false;
      },
    );

    browser = await CdpBrowser.launch();
    browserPid = browser.pid;

    // 5a. Static `View(Never)` page in Chromium: 0 B JS & 0 errors
    {
      browser.clearErrors();
      const resp = await fetch(`${server.url}/page/static`);
      const body = await resp.text();
      check(!/<script\b/i.test(body), "HTTP /page/static must have 0 <script> tags");
      check(resp.headers.get("content-security-policy") === "script-src 'none'", "HTTP /page/static CSP mismatch");
      await browser.navigate(`${server.url}/page/static`);
      const h1 = await browser.evaluate<string>(`document.querySelector("#static-main h1").textContent`);
      const scriptCount = await browser.evaluate<number>(`document.querySelectorAll("script").length`);
      check(h1 === "Static View(Never)", `Static page h1 mismatch: ${h1}`);
      check(scriptCount === 0, `Static page must have 0 scripts in DOM, got ${scriptCount}`);
      check(browser.getErrors().length === 0, `Static page errors: ${browser.getErrors().join("; ")}`);
      console.log(`  [§5a] Real Chromium Static View(Never) (0 B JS, script-src 'none') (${engine}): OK`);
    }

    // 5b. Unmoved AdoptHtml Streaming SSR under strict CSP SHA-256 hash
    {
      browser.clearErrors();
      await browser.navigate(`${server.url}/page/stream-adopt`);
      const adoptRes = await browser.evaluate<{
        itemsText: string;
        statusText: string;
        cspViolations: unknown[];
        decision: string;
        adoptedHtml: boolean;
        deliveredServerMsg: boolean;
        templatesLeft: number;
      }>(`(async () => {
        for (let i = 0; i < 60; i++) {
          const log = window.__tautAdoptApp?.app?.reconciler?.holeLog || [];
          if (log.length >= 1) break;
          await new Promise(r => setTimeout(r, 25));
        }
        const entry = window.__tautAdoptApp.app.reconciler.holeLog[0];
        return {
          itemsText: document.getElementById("items-content")?.textContent || "",
          statusText: document.getElementById("status-line")?.textContent || "",
          cspViolations: window.__cspViolations || [],
          decision: entry?.decision || "",
          adoptedHtml: !!entry?.adoptedHtml,
          deliveredServerMsg: !!entry?.deliveredServerMsg,
          templatesLeft: document.querySelectorAll("template[data-taut-hole]").length,
        };
      })()`);
      check(adoptRes.itemsText === "Adopted 3 SSR items", `Expected adopted HTML, got: ${adoptRes.itemsText}`);
      check(adoptRes.statusText === "ready:3", `Expected serverMsg delivered to controller, got: ${adoptRes.statusText}`);
      check(adoptRes.decision === "AdoptHtml" && adoptRes.adoptedHtml && adoptRes.deliveredServerMsg, `AdoptHtml decision mismatch: ${JSON.stringify(adoptRes)}`);
      check(adoptRes.templatesLeft === 0, "Processed <template> tags must be cleaned up");
      check(adoptRes.cspViolations.length === 0, `CSP violations on AdoptHtml stream: ${JSON.stringify(adoptRes.cspViolations)}`);
      check(browser.getErrors().length === 0, `Browser errors on AdoptHtml stream: ${browser.getErrors().join("; ")}`);
      console.log(`  [§5b] Real Chromium Strict-CSP AdoptHtml Streaming (${engine}): OK (0 CSP violations)`);
    }

    // 5c. Streaming Error Boundary (`onError`) under strict CSP SHA-256 hash
    {
      browser.clearErrors();
      await browser.navigate(`${server.url}/page/stream-error`);
      const errRes = await browser.evaluate<{ text: string; cspViolations: unknown[] }>(`(async () => {
        for (let i = 0; i < 40; i++) {
          const t = document.getElementById("err-slot")?.textContent || "";
          if (t.includes("Recovered:")) break;
          await new Promise(r => setTimeout(r, 25));
        }
        return {
          text: document.getElementById("err-slot")?.textContent || "",
          cspViolations: window.__cspViolations || [],
        };
      })()`);
      check(errRes.text === "Recovered: Upstream 503", `Error boundary text mismatch: ${errRes.text}`);
      check(errRes.cspViolations.length === 0, `CSP violations on error boundary: ${JSON.stringify(errRes.cspViolations)}`);
      check(browser.getErrors().length === 0, `Browser errors on error boundary: ${browser.getErrors().join("; ")}`);
      console.log(`  [§5c] Real Chromium Streaming Error Boundary (${engine}): OK (0 CSP violations)`);
    }

    // 5d. Pre-Hydration User Input Preservation + Zero-Teardown DOM Identity
    {
      browser.clearErrors();
      await browser.navigate(`${server.url}/page/pre-hydrate`);
      // Wait for module to load
      await browser.evaluate(`(async () => {
        for (let i = 0; i < 40 && typeof window.__runPreHydrateTest !== "function"; i++) {
          await new Promise(r => setTimeout(r, 20));
        }
      })()`);
      // Simulate real pre-hydration user typing BEFORE hydrateDirect runs!
      await browser.evaluate(`(() => {
        const name = document.getElementById("name-input");
        name.focus();
        name.value = "User Typed Before JS";
        name.setSelectionRange(4, 9);
        document.getElementById("bio-area").value = "Edited Bio Pre-Hydrate";
        document.getElementById("agree-box").checked = true;
        document.getElementById("plan-select").value = "pro";
      })()`);
      const phRes = await browser.evaluate<any>(`window.__runPreHydrateTest()`);
      check(phRes.adoptedInPlace === true, "hydrateDirect must adopt SSR DOM in place");
      check(
        phRes.sameNameNode && phRes.sameBioNode && phRes.sameAgreeNode && phRes.samePlanNode,
        `hydrateDirect broke DOM node identity: ${JSON.stringify(phRes)}`,
      );
      check(phRes.nameVal === "User Typed Before JS", `Pre-hydration <input> value wiped: ${phRes.nameVal}`);
      check(phRes.bioVal === "Edited Bio Pre-Hydrate", `Pre-hydration <textarea> value wiped: ${phRes.bioVal}`);
      check(phRes.agreeChecked === true, "Pre-hydration checkbox wiped");
      check(phRes.planVal === "pro", `Pre-hydration <select> wiped: ${phRes.planVal}`);
      check(phRes.savedText === "saved:1", `Post-hydration click listener failed: ${phRes.savedText}`);
      check(phRes.preEditsCount === 4, `Expected 4 captured pre-hydration edits, got ${phRes.preEditsCount}`);
      check(phRes.activeId === "name-input", `Focus lost during hydration: active=${phRes.activeId}`);
      check(browser.getErrors().length === 0, `Pre-hydration browser errors: ${browser.getErrors().join("; ")}`);
      console.log(`  [§5d] Real Chromium Pre-Hydration Input Preservation & Zero-Teardown Identity (${engine}): OK`);
    }

    // 5e. Conservative Region-Local Resumability (0 modules at boot -> wake ONLY clicked island + replay click!)
    {
      browser.clearErrors();
      islandRequests.length = 0;
      await browser.navigate(`${server.url}/page/resumable`);
      await browser.evaluate(`(async () => {
        for (let i = 0; i < 40 && !window.__tautResumeTest; i++) {
          await new Promise(r => setTimeout(r, 20));
        }
      })()`);

      // At boot: 0 island modules loaded!
      const bootState = await browser.evaluate<{ loaded: string[]; calls: number }>(`({
        loaded: [...window.__tautResumeTest.resumer.getLoadedRegions()],
        calls: window.__tautResumeTest.loadCalls.length,
      })`);
      check(bootState.loaded.length === 0 && bootState.calls === 0, `Expected 0 islands loaded at boot: ${JSON.stringify(bootState)}`);
      check(islandRequests.length === 0, `Expected 0 island HTTP fetches at boot, got: ${JSON.stringify(islandRequests)}`);

      // Clicking static region loads 0 modules
      await browser.evaluate(`document.getElementById("static-btn").click()`);
      await new Promise((r) => setTimeout(r, 40));
      check(islandRequests.length === 0, "Clicking static region must load 0 island modules");

      // Clicking inside region-cart wakes ONLY region-cart AND replays the click (3 -> 4)!
      const afterFirstClick = await browser.evaluate<{
        cartText: string;
        likeText: string;
        loaded: string[];
        calls: number;
      }>(`(async () => {
        document.getElementById("cart-add").click();
        for (let i = 0; i < 50; i++) {
          if (document.getElementById("cart-count").textContent === "4") break;
          await new Promise(r => setTimeout(r, 20));
        }
        return {
          cartText: document.getElementById("cart-count").textContent,
          likeText: document.getElementById("like-count").textContent,
          loaded: [...window.__tautResumeTest.resumer.getLoadedRegions()],
          calls: window.__tautResumeTest.loadCalls.length,
        };
      })()`);
      check(afterFirstClick.cartText === "4", `Triggering click was not replayed (expected 4): ${afterFirstClick.cartText}`);
      check(afterFirstClick.likeText === "10", "Unclicked region-like must remain untouched");
      check(
        afterFirstClick.loaded.length === 1 && afterFirstClick.loaded[0] === "region-cart",
        `Expected ONLY region-cart loaded, got: ${JSON.stringify(afterFirstClick.loaded)}`,
      );
      check(
        Number(islandRequests.length) === 1 && islandRequests[0] === "/islands/cart.mjs",
        `Expected ONLY /islands/cart.mjs fetched over HTTP, got: ${JSON.stringify(islandRequests)}`,
      );

      // Second click on already-resumed cart increments 4 -> 5 without reloading module
      const afterSecondClick = await browser.evaluate<{ cartText: string; calls: number }>(`(() => {
        document.getElementById("cart-add").click();
        return {
          cartText: document.getElementById("cart-count").textContent,
          calls: window.__tautResumeTest.loadCalls.length,
        };
      })()`);
      check(afterSecondClick.cartText === "5" && afterSecondClick.calls === 1, `Second click mismatch: ${JSON.stringify(afterSecondClick)}`);

      // Schema/code version mismatch guard rejects deploy-skew region cleanly
      const skewErr = await browser.evaluate<string>(`(async () => {
        try {
          await window.__tautResumeTest.resumer.resume("region-skew");
          return "NO_ERROR";
        } catch (e) {
          return String(e.tag || e.message || e);
        }
      })()`);
      check(skewErr === "RegionSchemaVersionMismatch", `Expected RegionSchemaVersionMismatch, got ${skewErr}`);
      check(browser.getErrors().length === 0, `Resumability browser errors: ${browser.getErrors().join("; ")}`);
      console.log(`  [§5e] Real Chromium Conservative Region-Local Resumability (0 at boot -> wake 1 + replay) (${engine}): OK`);
    }

    // 5f. EXPLICIT RFC GATE 4 10-SECOND STALLED HOLE + IMMEDIATE SHELL FLUSH (< 150 ms)
    //     + MOVING-MODEL SAFETY (S_0 -> S_1 BEFORE HOLE LANDS) + STRICT CSP SHA-256!
    {
      browser.clearErrors();

      // First verify raw HTTP shell flush latency is < 150 ms while the hole stalls 10 s!
      const httpAbort = new AbortController();
      const tFetch0 = performance.now();
      const streamResp = await fetch(`${server.url}/page/stream-10s`, { signal: httpAbort.signal });
      const cspHeader = streamResp.headers.get("content-security-policy") || "";
      check(
        cspHeader.includes(`'${ssrMod.TAUT_STREAM_OBSERVER_SHA256}'`) && !cspHeader.includes("unsafe-inline"),
        `Strict CSP header mismatch: ${cspHeader}`,
      );
      const streamReader = streamResp.body!.getReader();
      const firstRead = await streamReader.read();
      const httpShellMs = performance.now() - tFetch0;
      const firstHtml = new TextDecoder().decode(firstRead.value);
      check(firstHtml.includes("Shell Ready") && firstHtml.includes("Slow 10s loading..."), "HTTP shell did not contain expected markers");
      check(httpShellMs < 150, `HTTP shell flush took ${httpShellMs.toFixed(1)} ms (must be < 150 ms while 10s hole stalls)`);
      // Abort this probe request immediately and verify server scope cleans up!
      httpAbort.abort();
      await streamReader.cancel("probe done").catch(() => {});

      // Now navigate REAL Headless Chromium to `/page/stream-10s` WITHOUT waiting for `Page.loadEventFired`
      // (because `Page.loadEventFired` waits for the 10-second stream to finish — we want to interact at ~200 ms!).
      const tNav0 = performance.now();
      const loadDonePromise = browser.waitForEvent("Page.loadEventFired", 16_000);
      await browser.send("Page.navigate", { url: `${server.url}/page/stream-10s` });

      // Wait for shell + hydration module to boot IMMEDIATELY (while 10s hole is still stalling!)
      let shellVisibleMs = 0;
      for (let i = 0; i < 100; i++) {
        const ready = await browser.evaluate<boolean>(
          `Boolean(document.getElementById("shell-title") && window.__tautTestApp && window.__tautTestApp.app)`,
        ).catch(() => false);
        if (ready) {
          shellVisibleMs = performance.now() - tNav0;
          break;
        }
        await new Promise((r) => setTimeout(r, 15));
      }
      check(shellVisibleMs > 0 && shellVisibleMs < 1500, `Shell did not become interactive promptly in Chromium: ${shellVisibleMs.toFixed(1)} ms`);

      // Click `#inc-btn` TWICE while `slow-10s-hole` is still stalled for ~9.7 more seconds! (S_0 -> S_1 -> S_2)
      const preLand = await browser.evaluate<{
        liveCount: string;
        slowSlot: string;
        movedMask: number;
        rev: number;
      }>(`(() => {
        document.getElementById("inc-btn").click();
        document.getElementById("inc-btn").click();
        return {
          liveCount: document.getElementById("live-count").textContent,
          slowSlot: document.getElementById("slow-slot")?.textContent || "",
          movedMask: window.__tautTestApp.app.reconciler.movedMask,
          rev: window.__tautTestApp.app.reconciler.rev,
        };
      })()`);
      check(preLand.liveCount === "Clicks: 2", `Expected Clicks: 2 before slow hole lands, got: ${preLand.liveCount}`);
      check(preLand.slowSlot === "Slow 10s loading...", `Slow hole should still show fallback at ~${shellVisibleMs.toFixed(0)}ms: ${preLand.slowSlot}`);
      check((preLand.movedMask & 1) === 1 && preLand.rev >= 2, `Expected movedMask bit 0 set & rev>=2: ${JSON.stringify(preLand)}`);

      // Now wait for the real 10-second stalled hole to land and stream to finish!
      await loadDonePromise;
      const totalStreamMs = performance.now() - tNav0;
      check(totalStreamMs >= 9_500, `Expected real ~10 s stall for slow-10s-hole, finished too early at ${totalStreamMs.toFixed(0)} ms`);

      const postLand = await browser.evaluate<{
        liveCount: string;
        slowSummary: string;
        fastSummary: string;
        slowSlot: string;
        cspViolations: unknown[];
        slowEntry: any;
        serverMsgCount: number;
      }>(`(async () => {
        for (let i = 0; i < 40; i++) {
          const log = window.__tautTestApp.app.reconciler.holeLog;
          if (log.some(e => e.holeId === "slow-10s-hole")) break;
          await new Promise(r => setTimeout(r, 25));
        }
        const log = window.__tautTestApp.app.reconciler.holeLog;
        const slowEntry = log.find(e => e.holeId === "slow-10s-hole");
        return {
          liveCount: document.getElementById("live-count").textContent,
          slowSummary: document.getElementById("slow-summary").textContent,
          fastSummary: document.getElementById("fast-summary").textContent,
          slowSlot: document.getElementById("slow-slot")?.textContent || "",
          cspViolations: window.__cspViolations || [],
          slowEntry,
          serverMsgCount: window.__tautTestApp.ctrl.getSnapshot().state.serverMsgs.length,
        };
      })()`);

      check(postLand.slowEntry != null, "slow-10s-hole must be recorded in reconciler.holeLog");
      check(
        postLand.slowEntry.decision === "PatchFromModel" &&
          postLand.slowEntry.adoptedHtml === false &&
          postLand.slowEntry.discardedStaleHtml === true &&
          postLand.slowEntry.deliveredServerMsg === true,
        `Moving-model decision violated on 10s hole: ${JSON.stringify(postLand.slowEntry)}`,
      );
      check(!postLand.slowSlot.includes("STALE S0"), `STALE S_0 HTML leaked into DOM! slowSlot=${postLand.slowSlot}`);
      check(postLand.liveCount === "Clicks: 2", `Client clicks reverted! liveCount=${postLand.liveCount}`);
      check(
        postLand.slowSummary === "Model(count=2, slow=arrived-at-10s)",
        `Expected merged S_1+serverMsg state, got: ${postLand.slowSummary}`,
      );
      check(postLand.fastSummary === "Fast(fast-ok)", `Fast hole serverMsg missing: ${postLand.fastSummary}`);
      check(postLand.serverMsgCount === 2, `Expected both serverMsgs delivered, got ${postLand.serverMsgCount}`);
      check(postLand.cspViolations.length === 0, `Strict CSP violations on 10s stream: ${JSON.stringify(postLand.cspViolations)}`);
      check(browser.getErrors().length === 0, `Browser errors on 10s stream: ${browser.getErrors().join("; ")}`);

      console.log(
        `  [§5f] Real Chromium 10s Stalled Hole + Moving-Model (S_0->S_1) + Strict CSP (${engine}): OK (httpShell=${httpShellMs.toFixed(1)}ms, interactive=${shellVisibleMs.toFixed(0)}ms, 10sLand=${totalStreamMs.toFixed(0)}ms, 0 CSP violations)`,
      );
    }
  } finally {
    if (browser) {
      await browser.close();
      browser = null;
    }
    if (server) {
      await server.close();
      server = null;
    }
    process.off("unhandledRejection", onUnhandled);
    for (const d of tempDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  // Wait briefly for any server close callbacks to finish unwinding scopes
  await new Promise((r) => setTimeout(r, 50));

  check(unhandledRejections === 0, `Unhandled promise rejections: ${unhandledRejections}`);
  check(browserPid === 0 || !isProcessAlive(browserPid), `Orphan Chromium process still alive (pid=${browserPid})`);
  check(
    ssrMod.getActiveSsrScopeCount() === 0,
    `Leaked SSR scopes at exit: activeScopes=${ssrMod.getActiveSsrScopeCount()}`,
  );

  console.log(
    `PASS: Gate 4 Track 1 (${engine}) — ${checks} assertions passed (0 CSP violations, 0 leaked scopes, 0 orphan Chromium, zombieZ3=0)`,
  );
}

runSuite().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
