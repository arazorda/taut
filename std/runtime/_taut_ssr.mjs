// Taut Native Two-Phase Moving-Model Streaming SSR Runtime (`_taut_ssr.mjs`).
// Zero third-party UI framework dependencies; Web-Standards Fetch / ReadableStream compatible across Node, Bun, and Edge hosts.
import { escapeScriptJson, rpcJsonStringify, TautDefect } from "./_taut_rpc.mjs";

const HOLE_ID_RE = /^[A-Za-z0-9_.:-]+$/;
const REGION_ID_RE = /^[A-Za-z0-9_.:-]+$/;
const BOT_UA_RE = /\b(googlebot|google-inspectiontool|adsbot-google|apis-google|mediapartners-google|storebot-google|bingbot|bingpreview|msnbot|twitterbot|slackbot|slack-imgproxy|facebookexternalhit|facebot|linkedinbot|whatsapp|discordbot|telegrambot|applebot|duckduckbot|baiduspider|yandexbot|sogou|exabot|ia_archiver|pinterestbot|redditbot|embedly|quora link preview|rogerbot|showyoubot|outbrain|vkshare|w3c_validator|gptbot|oai-searchbot|claudebot|perplexitybot|anthropic-ai|bytespider|petalbot|semrushbot|ahrefsbot|mj12bot|chrome-lighthouse|crawler|spider)\b/i;

const MIN_CHUNK_BYTES = 16 * 1024;
const MAX_CHUNK_BYTES = 64 * 1024;
const DEFAULT_CHUNK_BYTES = 16 * 1024;
const TE = new TextEncoder();

/**
 * Constant SHA-256 hash-allowed bootstrap observer script (RFC-0001 §3.1 #3 & §8.2).
 * Watches inert `<template data-taut-hole>` and `<script type="application/json" data-taut-msg>`
 * arrivals via MutationObserver — ZERO executable inline `<script>` tags inside streamed holes,
 * ZERO per-request CSP nonces, 100% CDN shell-cacheable.
 */
export const TAUT_STREAM_OBSERVER_JS = `(()=>{if(window.__tautStream)return;let D=document,H=new Map,M=new Map,Q=[],R=0,sw=(id,h,rt)=>{let r=rt||D.body||D.documentElement,w=D.createTreeWalker(r,128),s=0,e=0,n;while(n=w.nextNode()){let v=n.nodeValue;if(v==="taut-hole:"+id)s=n;else if(s&&v==="/taut-hole:"+id){e=n;break}}if(!s||!e||s.parentNode!==e.parentNode)return!1;let p=s.parentNode;while(s.nextSibling&&s.nextSibling!==e)p.removeChild(s.nextSibling);let f;if(typeof h==="string"){let t=D.createElement("template");t.innerHTML=h;f=t.content}else if(h&&h.content)f=h.content.cloneNode(!0);else if(h)f=h.cloneNode(!0);if(f)p.insertBefore(f,e);return!0},go=id=>{let t=H.get(id),m=M.get(id);if(!t)return;if(t.getAttribute("data-taut-has-msg")==="1"&&!m)return;H.delete(id);M.delete(id);let h=t.innerHTML,p={holeId:id,readMask:m&&typeof m.readMask==="number"?m.readMask:0,parentRev:m&&typeof m.parentRev==="number"?m.parentRev:0,serverMsg:m&&"serverMsg"in m?m.serverMsg:void 0,isError:!!(m&&m.isError),html:h,adopted:!1};t.remove();if(m&&m._el)m._el.remove();if(R){R(p)}else{p.adopted=sw(id,h);Q.push(p)}},sc=el=>{if(!el||el.nodeType!==1)return;if(el.tagName==="TEMPLATE"){let id=el.getAttribute("data-taut-hole");if(id){H.set(id,el);go(id)}}else if(el.tagName==="SCRIPT"&&el.getAttribute("type")==="application/json"){let id=el.getAttribute("data-taut-msg"),tx=el.textContent;if(id&&tx&&tx.trim()){try{let d=JSON.parse(tx);if(d&&typeof d==="object"){d._el=el;M.set(id,d);go(id)}}catch{}}}},all=n=>{if(!n||n.nodeType!==1)return;sc(n);let xs=n.querySelectorAll&&n.querySelectorAll("template[data-taut-hole],script[data-taut-msg]");if(xs)for(let i=0;i<xs.length;i++)sc(xs[i])};new MutationObserver(ms=>{for(let i=0;i<ms.length;i++){let m=ms[i];if(m.type==="characterData")sc(m.target.parentNode);else{if(m.target&&m.target.tagName==="SCRIPT")sc(m.target);for(let j=0;j<m.addedNodes.length;j++)all(m.addedNodes[j])}}}).observe(D.documentElement,{childList:!0,subtree:!0,characterData:!0});D.addEventListener("DOMContentLoaded",()=>all(D.documentElement),{once:!0});all(D.documentElement);window.__tautStream={swap:sw,queue:Q,attach(fn){R=fn;while(Q.length){let x=Q.shift();fn(x)}},detach(fn){if(!fn||R===fn)R=0}}})();`;

export const TAUT_STREAM_OBSERVER_SHA256 = "sha256-lKBGd8ER80LYa4yDVZH8dwrwd6lqAixmkSMIFEO99G0=";

export function cspScriptSrcHeader(extra = "") {
  const suffix = extra && String(extra).trim() ? " " + String(extra).trim() : "";
  return `script-src '${TAUT_STREAM_OBSERVER_SHA256}'${suffix}`;
}

export function renderObserverScriptTag() {
  return `<script>${TAUT_STREAM_OBSERVER_JS}</script>`;
}

/**
 * Ultra-fast single-pass HTML text escaper (`&`, `<`, `>`).
 * Returns the input unchanged with zero allocations when no escapable char is present.
 */
export function escapeHtmlText(val) {
  if (val == null) return "";
  const s = typeof val === "string" ? val : String(val);
  let i = 0;
  const len = s.length;
  for (; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c === 38 || c === 60 || c === 62) break;
  }
  if (i === len) return s;
  let out = s.slice(0, i);
  let last = i;
  for (; i < len; i++) {
    const c = s.charCodeAt(i);
    let rep;
    if (c === 38) rep = "&amp;";
    else if (c === 60) rep = "&lt;";
    else if (c === 62) rep = "&gt;";
    else continue;
    if (last !== i) out += s.slice(last, i);
    out += rep;
    last = i + 1;
  }
  return last < len ? out + s.slice(last) : out;
}

/**
 * Ultra-fast single-pass HTML attribute escaper (`&`, `<`, `>`, `"`, `'`).
 * Returns the input unchanged with zero allocations when no escapable char is present.
 */
export function escapeHtmlAttr(val) {
  if (val == null) return "";
  const s = typeof val === "string" ? val : String(val);
  let i = 0;
  const len = s.length;
  for (; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c === 38 || c === 60 || c === 62 || c === 34 || c === 39) break;
  }
  if (i === len) return s;
  let out = s.slice(0, i);
  let last = i;
  for (; i < len; i++) {
    const c = s.charCodeAt(i);
    let rep;
    if (c === 38) rep = "&amp;";
    else if (c === 60) rep = "&lt;";
    else if (c === 62) rep = "&gt;";
    else if (c === 34) rep = "&quot;";
    else if (c === 39) rep = "&#39;";
    else continue;
    if (last !== i) out += s.slice(last, i);
    out += rep;
    last = i + 1;
  }
  return last < len ? out + s.slice(last) : out;
}

/**
 * Direct-Bytes SSR helper: accepts a compiled Direct-Bytes SSR emitter function `(state) => string`,
 * a string, an array of chunks, or `{ html: string }`.
 */
export function renderToString(input, state) {
  if (input == null || input === false) return "";
  if (typeof input === "function") return renderToString(input(state), undefined);
  if (typeof input === "string") return input;
  if (Array.isArray(input)) {
    let out = "";
    for (let i = 0; i < input.length; i++) out += renderToString(input[i], state);
    return out;
  }
  if (typeof input === "object" && typeof input.html === "string") return input.html;
  return escapeHtmlText(input);
}

/**
 * Detects search & social crawlers (`Googlebot`, `Bingbot`, `Twitterbot`, `Slackbot`,
 * `facebookexternalhit`, etc.) so SSR automatically switches to `waitForAll` mode.
 */
export function isBotUserAgent(ua) {
  if (typeof ua !== "string" || !ua) return false;
  return BOT_UA_RE.test(ua);
}

function assertSafeId(id, re, label) {
  const s = String(id ?? "");
  if (!re.test(s)) throw new TautDefect("InvalidId", `Invalid ${label}: ${s}`);
  return s;
}

/**
 * Emits verified flow-container placeholder comment markers for a deferred streaming hole.
 */
export function holePlaceholder(id, fallbackHtml = "") {
  const safeId = assertSafeId(id, HOLE_ID_RE, "hole id");
  return `<!--taut-hole:${safeId}-->${fallbackHtml}<!--/taut-hole:${safeId}-->`;
}

/**
 * Emits an inert streamed hole fragment (`<template>` + `<script type="application/json">`).
 * Contains ZERO executable inline `<script>` tags and escapes JSON via `_taut_rpc.mjs`'s
 * single-pass `escapeScriptJson`.
 */
export function renderHoleChunk(id, html, msgPayload) {
  const safeId = assertSafeId(id, HOLE_ID_RE, "hole id");
  const payload = {
    holeId: safeId,
    readMask: typeof msgPayload?.readMask === "number" ? msgPayload.readMask : 0,
    parentRev: typeof msgPayload?.parentRev === "number" ? msgPayload.parentRev : 0,
    ...(msgPayload && "serverMsg" in msgPayload ? { serverMsg: msgPayload.serverMsg } : {}),
    ...(msgPayload?.isError ? { isError: true } : {}),
  };
  return (
    `<template data-taut-hole="${safeId}" data-taut-has-msg="1">${html ?? ""}</template>` +
    `<script type="application/json" data-taut-msg="${safeId}">${escapeScriptJson(payload)}</script>`
  );
}

/**
 * Emits a boundary-relative region resume record right alongside a resumable boundary
 * (NEVER a Qwik tail-of-stream VMap).
 */
export function emitRegionRecord(rec) {
  if (!rec || typeof rec !== "object") throw new TautDefect("InvalidRegionRecord", "Expected region record object");
  const mountId = assertSafeId(rec.mountId, REGION_ID_RE, "mountId");
  const kind = rec.kind === "static" || rec.kind === "eager" || rec.kind === "resumable" ? rec.kind : "resumable";
  const rawState = "stateJson" in rec ? rec.stateJson : ("state" in rec ? rec.state : null);
  const stateJson = typeof rawState === "string" ? rawState : (rpcJsonStringify(rawState) ?? "null");
  const payload = {
    mountId,
    schemaVersion: typeof rec.schemaVersion === "number" ? rec.schemaVersion : 1,
    codeVersion: String(rec.codeVersion ?? "1"),
    stateJson,
    readMask: typeof rec.readMask === "number" ? rec.readMask : 0,
    eventTable: rec.eventTable && typeof rec.eventTable === "object" ? rec.eventTable : {},
    moduleRef: rec.moduleRef == null ? null : String(rec.moduleRef),
    kind,
    reason: rec.reason == null ? "" : String(rec.reason),
  };
  return `<script type="application/json" data-taut-region="${mountId}">${escapeScriptJson(payload)}</script>`;
}

/**
 * Wraps a resumable/static/eager region element and flushes its boundary-relative resume record
 * immediately adjacent to it (omitting the record when `kind === "static"` for 0 B client JS).
 */
export function wrapResumableRegion(mountId, innerHtml, rec, tag = "div") {
  const safeId = assertSafeId(mountId, REGION_ID_RE, "mountId");
  const safeTag = /^[a-z][a-z0-9-]*$/.test(tag) ? tag : "div";
  const kind = rec?.kind === "static" || rec?.kind === "eager" ? rec.kind : "resumable";
  const open = `<${safeTag} data-taut-mount="${safeId}" data-taut-region-kind="${kind}">`;
  const close = `</${safeTag}>`;
  if (kind === "static") return open + (innerHtml ?? "") + close;
  return open + (innerHtml ?? "") + close + emitRegionRecord({ ...rec, mountId: safeId, kind });
}

/**
 * Fail-closed Cache-Control header derivation matching `Std.Ui.Ssr.derive_cache_policy`.
 */
export function cacheControlHeader(policy) {
  if (
    policy &&
    policy.isGet === true &&
    policy.isPublicAuth === true &&
    !policy.hasWrite &&
    !policy.hasNonIdemp &&
    !policy.hasPrivateCap &&
    typeof policy.maxAgeS === "number" &&
    policy.maxAgeS >= 0 &&
    typeof policy.swrS === "number" &&
    policy.swrS >= 0
  ) {
    return `public, max-age=${Math.floor(policy.maxAgeS)}, stale-while-revalidate=${Math.floor(policy.swrS)}`;
  }
  return "private, no-store";
}

// =============================================================================
// Request Scope (`Scope(r)`) with LIFO `onExit` cleanup & active leak counter
// =============================================================================

let _activeScopes = 0;

export function getActiveSsrScopeCount() {
  return _activeScopes;
}

export function createSsrScope(parentSignal) {
  const ac = new AbortController();
  const exitStack = [];
  const abortCbs = [];
  const children = new Set();
  const timers = new Set();
  let closed = false;
  let aborted = false;
  let tracked = true;
  let unbindParent = null;

  _activeScopes++;

  const runExitStack = () => {
    for (const t of timers) clearTimeout(t);
    timers.clear();
    while (exitStack.length > 0) {
      const fn = exitStack.pop();
      try {
        fn();
      } catch {
        // LIFO cleanup continues even if a single finalizer throws.
      }
    }
  };

  const releaseTracking = () => {
    if (unbindParent) {
      unbindParent();
      unbindParent = null;
    }
    if (tracked) {
      tracked = false;
      _activeScopes = Math.max(0, _activeScopes - 1);
    }
  };

  const abort = (reason) => {
    if (aborted) return;
    aborted = true;
    closed = true;
    const err = reason ?? new TautDefect("StreamAborted", "SSR request scope aborted");
    for (const child of [...children]) child.abort(err);
    children.clear();
    try {
      ac.abort(err);
    } catch {}
    for (const cb of abortCbs.splice(0)) {
      try {
        cb(err);
      } catch {}
    }
    runExitStack();
    releaseTracking();
  };

  const close = () => {
    if (closed) return;
    closed = true;
    for (const child of [...children]) child.close();
    children.clear();
    runExitStack();
    releaseTracking();
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      abort(parentSignal.reason);
    } else {
      const onParentAbort = () => abort(parentSignal.reason);
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
      unbindParent = () => parentSignal.removeEventListener("abort", onParentAbort);
    }
  }

  const scope = {
    get signal() {
      return ac.signal;
    },
    get aborted() {
      return aborted;
    },
    get closed() {
      return closed;
    },
    onExit(fn) {
      if (typeof fn !== "function") return;
      if (closed || aborted) {
        try {
          fn();
        } catch {}
        return;
      }
      exitStack.push(fn);
    },
    onAbort(fn) {
      if (typeof fn !== "function") return;
      if (aborted) {
        try {
          fn(ac.signal.reason);
        } catch {}
        return;
      }
      abortCbs.push(fn);
    },
    sleep(ms) {
      if (aborted || closed) {
        return Promise.reject(ac.signal.reason ?? new TautDefect("StreamAborted", "SSR scope aborted"));
      }
      return new Promise((resolve, reject) => {
        let done = false;
        const onStop = (r) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          timers.delete(timer);
          reject(r ?? new TautDefect("StreamAborted", "SSR scope aborted"));
        };
        const timer = setTimeout(() => {
          if (done) return;
          done = true;
          timers.delete(timer);
          const idx = abortCbs.indexOf(onStop);
          if (idx >= 0) abortCbs.splice(idx, 1);
          if (aborted || closed) reject(ac.signal.reason ?? new TautDefect("StreamAborted", "SSR scope aborted"));
          else resolve();
        }, ms > 0 ? ms : 0);
        timers.add(timer);
        abortCbs.push(onStop);
      });
    },
    child() {
      const ch = createSsrScope(ac.signal);
      if (aborted) {
        ch.abort(ac.signal.reason);
      } else if (closed) {
        ch.close();
      } else {
        children.add(ch);
        ch.onExit(() => children.delete(ch));
      }
      return ch;
    },
    abort,
    close,
  };

  return scope;
}

// =============================================================================
// Internal helpers for header reading, HTML splicing & chunked pull streaming
// =============================================================================

function getUserAgent(request, explicitUa) {
  if (typeof explicitUa === "string") return explicitUa;
  if (!request || !request.headers) return "";
  if (typeof request.headers.get === "function") return request.headers.get("user-agent") ?? "";
  for (const [k, v] of Object.entries(request.headers)) {
    if (k.toLowerCase() === "user-agent") return Array.isArray(v) ? String(v[0] ?? "") : String(v ?? "");
  }
  return "";
}

function clampChunkSize(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return DEFAULT_CHUNK_BYTES;
  if (n < MIN_CHUNK_BYTES) return MIN_CHUNK_BYTES;
  if (n > MAX_CHUNK_BYTES) return MAX_CHUNK_BYTES;
  return Math.floor(n);
}

function spliceHoleInHtml(html, holeId, replacement) {
  const startMarker = `<!--taut-hole:${holeId}-->`;
  const endMarker = `<!--/taut-hole:${holeId}-->`;
  const sIdx = html.indexOf(startMarker);
  if (sIdx < 0) return html;
  const eIdx = html.indexOf(endMarker, sIdx + startMarker.length);
  if (eIdx < 0) return html;
  return html.slice(0, sIdx + startMarker.length) + replacement + html.slice(eIdx);
}

function buildShellPrefix(shell, isStatic, hasStreamedHoles) {
  const doctype = shell.doctype === false ? "" : "<!doctype html>";
  const lang = shell.lang ? ` lang="${escapeHtmlAttr(shell.lang)}"` : "";
  const titleTag = shell.title != null ? `<title>${escapeHtmlText(shell.title)}</title>` : "";
  const headHtml = shell.headHtml ?? "";
  const bodyAttrs = shell.bodyAttrs ? " " + String(shell.bodyAttrs).trim() : "";
  const bodyHtml = shell.bodyHtml ?? "";

  if (isStatic) {
    // RFC-0001 §3.1 #5 & Gate 4: static View(Never) emits literally 0 B client JS!
    return `${doctype}<html${lang}><head><meta charset="utf-8">${titleTag}${headHtml}</head><body${bodyAttrs}>${bodyHtml}</body></html>`;
  }

  let regionsHtml = "";
  if (Array.isArray(shell.regions)) {
    for (let i = 0; i < shell.regions.length; i++) {
      const reg = shell.regions[i];
      if (reg && reg.kind !== "static") regionsHtml += emitRegionRecord(reg);
    }
  }

  let initialStateTag = "";
  if (shell.initialState !== undefined) {
    initialStateTag = `<script type="application/json" data-taut-state="shell">${escapeScriptJson(shell.initialState)}</script>`;
  }

  const observerTag = hasStreamedHoles || shell.includeObserver ? renderObserverScriptTag() : "";

  let clientScripts = "";
  const modAsync = hasStreamedHoles ? " async" : "";
  if (shell.clientScriptSrc) {
    clientScripts += `<script type="module"${modAsync} src="${escapeHtmlAttr(shell.clientScriptSrc)}"></script>`;
  }
  if (Array.isArray(shell.clientModuleScripts)) {
    for (let i = 0; i < shell.clientModuleScripts.length; i++) {
      clientScripts += `<script type="module"${modAsync} src="${escapeHtmlAttr(shell.clientModuleScripts[i])}"></script>`;
    }
  }

  return `${doctype}<html${lang}><head><meta charset="utf-8">${titleTag}${headHtml}</head><body${bodyAttrs}>${bodyHtml}${regionsHtml}${initialStateTag}${observerTag}${clientScripts}`;
}

function normalizeHoleResult(raw, holeSpec) {
  if (typeof raw === "string") {
    return {
      html: raw,
      readMask: holeSpec.readMask ?? 0,
      parentRev: holeSpec.parentRev ?? 0,
      status: undefined,
      isError: false,
    };
  }
  const obj = raw && typeof raw === "object" ? raw : {};
  const out = {
    html: typeof obj.html === "string" ? obj.html : "",
    readMask: typeof obj.readMask === "number" ? obj.readMask : (holeSpec.readMask ?? 0),
    parentRev: typeof obj.parentRev === "number" ? obj.parentRev : (holeSpec.parentRev ?? 0),
    status: typeof obj.status === "number" ? obj.status : undefined,
    isError: Boolean(obj.isError),
  };
  if ("serverMsg" in obj) out.serverMsg = obj.serverMsg;
  return out;
}

function normalizeHoleError(err, holeSpec, childScope) {
  if (typeof holeSpec.onError === "function") {
    const raw = holeSpec.onError(err, childScope);
    if (typeof raw === "string") {
      return {
        html: raw,
        readMask: holeSpec.readMask ?? 0,
        parentRev: holeSpec.parentRev ?? 0,
        isError: true,
      };
    }
    const obj = raw && typeof raw === "object" ? raw : {};
    const out = {
      html: typeof obj.html === "string" ? obj.html : "",
      readMask: typeof obj.readMask === "number" ? obj.readMask : (holeSpec.readMask ?? 0),
      parentRev: typeof obj.parentRev === "number" ? obj.parentRev : (holeSpec.parentRev ?? 0),
      status: typeof obj.status === "number" ? obj.status : undefined,
      isError: true,
    };
    if ("serverMsg" in obj) out.serverMsg = obj.serverMsg;
    return out;
  }
  return {
    html: `<div data-taut-hole-error="${escapeHtmlAttr(holeSpec.id)}">Error loading section</div>`,
    readMask: holeSpec.readMask ?? 0,
    parentRev: holeSpec.parentRev ?? 0,
    isError: true,
  };
}

function buildResponseHeaders(baseHeaders, shell, { isStatic, csp, hasObserver }) {
  const headers = new Headers(baseHeaders || {});
  if (!headers.has("content-type")) headers.set("content-type", "text/html; charset=utf-8");
  if (!headers.has("x-content-type-options")) headers.set("x-content-type-options", "nosniff");
  if (!headers.has("cache-control")) headers.set("cache-control", cacheControlHeader(shell?.cachePolicy));
  if (shell?.headers) {
    const entries = shell.headers instanceof Headers ? shell.headers.entries() : Object.entries(shell.headers);
    for (const [k, v] of entries) headers.set(k, v);
  }
  if (!headers.has("content-security-policy")) {
    if (typeof csp === "string" && csp.trim()) {
      headers.set("content-security-policy", csp.trim());
    } else if (csp === true) {
      if (isStatic) {
        headers.set("content-security-policy", "script-src 'none'");
      } else if (hasObserver) {
        const extra = shell?.clientScriptSrc || (shell?.clientModuleScripts?.length ?? 0) > 0 ? "'self'" : "";
        headers.set("content-security-policy", cspScriptSrcHeader(extra));
      } else {
        headers.set("content-security-policy", "script-src 'self'");
      }
    }
  }
  return headers;
}

/**
 * Two-Phase Moving-Model Streaming SSR (RFC-0001 §8.2 & Gate 4).
 *
 * Phase 1 (Pre-flush): runs `resolveShell` completely before HTTP status/headers flush
 * (resolving auth, 404, 302/303 redirects, and `<head>`/OpenGraph).
 * Phase 2 (Post-flush): streams deferred holes as inert `<template>` + `<script type="application/json">`
 * with bounded 16–64 KiB pull-driven backpressure and `Scope(r)` cancellation on disconnect.
 * Automatically switches to `waitForAll` mode for crawlers detected by `isBotUserAgent`.
 */
export async function renderPageStream(options) {
  if (!options || typeof options.resolveShell !== "function") {
    throw new TautDefect("InvalidSsrOptions", "renderPageStream requires options.resolveShell");
  }

  const request = options.request;
  const ua = getUserAgent(request, options.userAgent);
  const isBot = isBotUserAgent(ua);
  const waitForAll = options.waitForAll !== undefined ? Boolean(options.waitForAll) : isBot;
  const chunkSize = clampChunkSize(options.chunkSize);

  // Link request Scope to both `options.signal` and `request?.signal`
  const reqSignal = options.signal ?? request?.signal;
  const scope = createSsrScope(reqSignal);
  let unbindSecondSignal = null;
  if (options.signal && request?.signal && options.signal !== request.signal) {
    if (request.signal.aborted) {
      scope.abort(request.signal.reason);
    } else {
      const onReqAbort = () => scope.abort(request.signal.reason);
      request.signal.addEventListener("abort", onReqAbort, { once: true });
      unbindSecondSignal = () => request.signal.removeEventListener("abort", onReqAbort);
      scope.onExit(unbindSecondSignal);
    }
  }

  const deferredHoles = [];
  const defer = (holeSpec) => {
    if (!holeSpec || typeof holeSpec !== "object") {
      throw new TautDefect("InvalidHoleSpec", "defer() expects a DeferredHoleSpec object");
    }
    const safeId = assertSafeId(holeSpec.id, HOLE_ID_RE, "hole id");
    deferredHoles.push({ ...holeSpec, id: safeId });
    return holePlaceholder(safeId, holeSpec.fallbackHtml ?? "");
  };

  let shell;
  try {
    shell = await options.resolveShell({
      request,
      signal: scope.signal,
      scope,
      isBot,
      waitForAll,
      defer,
    });
  } catch (err) {
    scope.abort(err);
    throw err;
  }

  if (!shell || typeof shell !== "object") {
    scope.close();
    throw new TautDefect("InvalidShellResult", "resolveShell must return a shell result object");
  }

  // Phase 1 early-exit responses: Redirect, 404, 401, 403, custom non-200 status BEFORE flushing 200!
  if (shell.kind === "redirect") {
    const status = shell.status ?? 302;
    const headers = new Headers(shell.headers || {});
    headers.set("location", String(shell.location ?? "/"));
    if (!headers.has("cache-control")) headers.set("cache-control", "private, no-store");
    scope.close();
    const response = new Response(null, { status, headers });
    return { response, scope, status, headers, isBot, isStatic: false, waitForAll, waitUntilDone: Promise.resolve() };
  }

  if (shell.kind === "notFound" || shell.kind === "unauthorized" || shell.kind === "forbidden" || shell.kind === "status") {
    const defaultStatus =
      shell.kind === "notFound" ? 404 :
      shell.kind === "unauthorized" ? 401 :
      shell.kind === "forbidden" ? 403 : 200;
    const status = shell.status ?? defaultStatus;
    const html = shell.html ?? (
      `<!doctype html><html><head><meta charset="utf-8">${shell.title ? `<title>${escapeHtmlText(shell.title)}</title>` : ""}${shell.headHtml ?? ""}</head><body>${shell.bodyHtml ?? ""}</body></html>`
    );
    const headers = buildResponseHeaders(options.headers, shell, { isStatic: true, csp: options.csp, hasObserver: false });
    scope.close();
    const response = new Response(html, { status, headers });
    return { response, scope, status, headers, isBot, isStatic: true, waitForAll, waitUntilDone: Promise.resolve() };
  }

  // Merge explicitly provided `shell.holes` with `ctx.defer(...)` registrations
  const allHoles = [...deferredHoles];
  if (Array.isArray(shell.holes)) {
    for (let i = 0; i < shell.holes.length; i++) {
      const h = shell.holes[i];
      const safeId = assertSafeId(h.id, HOLE_ID_RE, "hole id");
      if (!allHoles.some((x) => x.id === safeId)) allHoles.push({ ...h, id: safeId });
    }
  }

  const isStatic = Boolean(options.isStatic ?? shell.isStatic ?? false);
  const baseStatus = shell.status ?? 200;

  // Static `View(Never)` page: literally 0 B client JS, single-shot response!
  if (isStatic && allHoles.length === 0) {
    const html = buildShellPrefix(shell, true, false);
    const headers = buildResponseHeaders(options.headers, shell, { isStatic: true, csp: options.csp, hasObserver: false });
    scope.close();
    const response = new Response(html, { status: baseStatus, headers });
    return { response, scope, status: baseStatus, headers, isBot, isStatic: true, waitForAll, waitUntilDone: Promise.resolve() };
  }

  // `waitForAll` mode (crawlers / bots / explicit option): await all holes, splice in-place, exact final status!
  if (waitForAll) {
    let finalBodyHtml = shell.bodyHtml ?? "";
    let finalStatus = baseStatus;
    const holeMsgTags = [];

    if (allHoles.length > 0) {
      const settled = await Promise.all(
        allHoles.map(async (holeSpec) => {
          const childScope = scope.child();
          try {
            const raw = await holeSpec.resolve(childScope);
            return { holeSpec, result: normalizeHoleResult(raw, holeSpec) };
          } catch (err) {
            return { holeSpec, result: normalizeHoleError(err, holeSpec, childScope) };
          } finally {
            childScope.close();
          }
        }),
      );

      for (const { holeSpec, result } of settled) {
        finalBodyHtml = spliceHoleInHtml(finalBodyHtml, holeSpec.id, result.html);
        if (result.status !== undefined && finalStatus === 200) {
          finalStatus = result.status;
        }
        if (!isStatic && "serverMsg" in result) {
          holeMsgTags.push(
            `<script type="application/json" data-taut-msg="${holeSpec.id}">${escapeScriptJson({
              holeId: holeSpec.id,
              readMask: result.readMask,
              parentRev: result.parentRev,
              serverMsg: result.serverMsg,
              ...(result.isError ? { isError: true } : {}),
            })}</script>`,
          );
        }
      }
    }

    const finalShell = { ...shell, bodyHtml: finalBodyHtml };
    const html = isStatic
      ? buildShellPrefix(finalShell, true, false)
      : buildShellPrefix(finalShell, false, false) + holeMsgTags.join("") + "</body></html>";

    const headers = buildResponseHeaders(options.headers, shell, {
      isStatic,
      csp: options.csp,
      hasObserver: false,
    });
    scope.close();
    const response = new Response(html, { status: finalStatus, headers });
    return { response, scope, status: finalStatus, headers, isBot, isStatic, waitForAll: true, waitUntilDone: Promise.resolve() };
  }

  // Streaming mode (interactive browsers): flush shell immediately, stream holes OOO with 16–64 KiB pull backpressure!
  const hasHoles = allHoles.length > 0;
  const shellPrefix = buildShellPrefix(shell, false, hasHoles);
  const headers = buildResponseHeaders(options.headers, shell, {
    isStatic: false,
    csp: options.csp,
    hasObserver: hasHoles || Boolean(shell.includeObserver),
  });

  // Bounded pull-driven queue of UTF-8 byte chunks
  const queue = [];
  let headOffset = 0;
  let pendingHoles = allHoles.length;
  let streamFinished = false;
  let streamAborted = false;
  let pullWaiter = null;
  let resolveDone;
  const waitUntilDone = new Promise((res) => {
    resolveDone = res;
  });

  const enqueueText = (txt) => {
    if (!txt || streamAborted) return;
    const bytes = TE.encode(txt);
    if (bytes.byteLength > 0) queue.push(bytes);
    if (pullWaiter) {
      const wake = pullWaiter;
      pullWaiter = null;
      wake();
    }
  };

  const finishIfReady = () => {
    if (streamFinished || streamAborted) return;
    if (pendingHoles === 0) {
      streamFinished = true;
      enqueueText("</body></html>");
    }
  };

  // Abort stream cleanly if request signal fires (HTTP/2 RST_STREAM / client disconnect)
  scope.onAbort(() => {
    streamAborted = true;
    queue.length = 0;
    headOffset = 0;
    if (pullWaiter) {
      const wake = pullWaiter;
      pullWaiter = null;
      wake();
    }
    resolveDone();
  });

  // Enqueue shell immediately so first pull flushes shell right away (even while a hole stalls 10s!)
  if (!streamAborted && !scope.aborted) {
    enqueueText(shellPrefix);
    if (!hasHoles) {
      finishIfReady();
    } else {
      // Launch each deferred hole under its own child Scope(r) linked to the request Scope
      for (let i = 0; i < allHoles.length; i++) {
        const holeSpec = allHoles[i];
        const childScope = scope.child();
        Promise.resolve()
          .then(() => holeSpec.resolve(childScope))
          .then(
            (raw) => {
              childScope.close();
              if (streamAborted || scope.aborted) return;
              const res = normalizeHoleResult(raw, holeSpec);
              enqueueText(renderHoleChunk(holeSpec.id, res.html, res));
            },
            (err) => {
              childScope.close();
              if (streamAborted || scope.aborted) return;
              const res = normalizeHoleError(err, holeSpec, childScope);
              enqueueText(renderHoleChunk(holeSpec.id, res.html, res));
            },
          )
          .finally(() => {
            pendingHoles = Math.max(0, pendingHoles - 1);
            finishIfReady();
          });
      }
    }
  }

  const drainNextSlice = () => {
    if (queue.length === 0) return null;
    const head = queue[0];
    const remaining = head.byteLength - headOffset;
    if (remaining <= chunkSize) {
      queue.shift();
      const slice = headOffset === 0 ? head : head.subarray(headOffset);
      headOffset = 0;
      return slice;
    }
    const slice = head.subarray(headOffset, headOffset + chunkSize);
    headOffset += chunkSize;
    return slice;
  };

  const stream = new ReadableStream(
    {
      async pull(controller) {
        for (;;) {
          if (streamAborted || scope.aborted) {
            scope.close();
            try {
              controller.close();
            } catch {}
            resolveDone();
            return;
          }
          const slice = drainNextSlice();
          if (slice) {
            controller.enqueue(slice);
            if (streamFinished && queue.length === 0) {
              scope.close();
              controller.close();
              resolveDone();
            }
            return;
          }
          if (streamFinished) {
            scope.close();
            controller.close();
            resolveDone();
            return;
          }
          // Wait for the next deferred hole or abort signal (zero busy polling!)
          await new Promise((res) => {
            pullWaiter = res;
          });
        }
      },
      cancel(reason) {
        streamAborted = true;
        queue.length = 0;
        headOffset = 0;
        scope.abort(reason ?? new TautDefect("StreamCancelled", "Client disconnected from SSR stream"));
        resolveDone();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: chunkSize }),
  );

  const response = new Response(stream, { status: baseStatus, headers });
  return {
    response,
    scope,
    status: baseStatus,
    headers,
    isBot,
    isStatic: false,
    waitForAll: false,
    chunkSize,
    waitUntilDone,
  };
}

/**
 * Convenience wrapper returning a Web-standard `Response` from `renderPageStream`.
 */
export async function createSsrResponse(options) {
  const { response } = await renderPageStream(options);
  return response;
}
