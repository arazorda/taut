// Native Two-Phase Moving-Model Streaming SSR Runtime (`_taut_ssr.mjs`).
// Zero third-party UI dependencies; Web-Standards Fetch / ReadableStream compatible across Node, Bun, and Edge.
import { escapeScriptJson, rpcJsonStringify, TautDefect } from "./_taut_rpc.mjs";

const SAFE_ID_RE = /^[A-Za-z0-9_.:-]+$/;
const BOT_UA_RE = /\b(googlebot|google-inspectiontool|adsbot-google|apis-google|mediapartners-google|storebot-google|bingbot|bingpreview|msnbot|twitterbot|slackbot|slack-imgproxy|facebookexternalhit|facebot|linkedinbot|whatsapp|discordbot|telegrambot|applebot|duckduckbot|baiduspider|yandexbot|sogou|exabot|ia_archiver|pinterestbot|redditbot|embedly|quora link preview|rogerbot|showyoubot|outbrain|vkshare|w3c_validator|gptbot|oai-searchbot|claudebot|perplexitybot|anthropic-ai|bytespider|petalbot|semrushbot|ahrefsbot|mj12bot|chrome-lighthouse|crawler|spider)\b/i;

const MIN_CHUNK_BYTES = 16 * 1024;
const MAX_CHUNK_BYTES = 64 * 1024;
const TE = new TextEncoder();

/** Constant SHA-256 hash-allowed bootstrap observer script (RFC-0001 §3.1 #3 & §8.2). */
export const TAUT_STREAM_OBSERVER_JS = `(()=>{if(window.__tautStream)return;let D=document,H=new Map,M=new Map,Q=[],R=0,sw=(id,h,rt)=>{let r=rt||D.body||D.documentElement,w=D.createTreeWalker(r,128),s=0,e=0,n;while(n=w.nextNode()){let v=n.nodeValue;if(v==="taut-hole:"+id)s=n;else if(s&&v==="/taut-hole:"+id){e=n;break}}if(!s||!e||s.parentNode!==e.parentNode)return!1;let p=s.parentNode;while(s.nextSibling&&s.nextSibling!==e)p.removeChild(s.nextSibling);let f;if(typeof h==="string"){let t=D.createElement("template");t.innerHTML=h;f=t.content}else if(h&&h.content)f=h.content.cloneNode(!0);else if(h)f=h.cloneNode(!0);if(f)p.insertBefore(f,e);return!0},go=id=>{let t=H.get(id),m=M.get(id);if(!t)return;if(t.getAttribute("data-taut-has-msg")==="1"&&!m)return;H.delete(id);M.delete(id);let h=t.innerHTML,p={holeId:id,readMask:m&&typeof m.readMask==="number"?m.readMask:0,parentRev:m&&typeof m.parentRev==="number"?m.parentRev:0,serverMsg:m&&"serverMsg"in m?m.serverMsg:void 0,isError:!!(m&&m.isError),html:h,adopted:!1};t.remove();if(m&&m._el)m._el.remove();if(R){R(p)}else{p.adopted=sw(id,h);Q.push(p)}},sc=el=>{if(!el||el.nodeType!==1)return;if(el.tagName==="TEMPLATE"){let id=el.getAttribute("data-taut-hole");if(id){H.set(id,el);go(id)}}else if(el.tagName==="SCRIPT"&&el.getAttribute("type")==="application/json"){let id=el.getAttribute("data-taut-msg"),tx=el.textContent;if(id&&tx&&tx.trim()){try{let d=JSON.parse(tx);if(d&&typeof d==="object"){d._el=el;M.set(id,d);go(id)}}catch{}}}},all=n=>{if(!n||n.nodeType!==1)return;sc(n);let xs=n.querySelectorAll&&n.querySelectorAll("template[data-taut-hole],script[data-taut-msg]");if(xs)for(let i=0;i<xs.length;i++)sc(xs[i])};new MutationObserver(ms=>{for(let i=0;i<ms.length;i++){let m=ms[i];if(m.type==="characterData")sc(m.target.parentNode);else{if(m.target&&m.target.tagName==="SCRIPT")sc(m.target);for(let j=0;j<m.addedNodes.length;j++)all(m.addedNodes[j])}}}).observe(D.documentElement,{childList:!0,subtree:!0,characterData:!0});D.addEventListener("DOMContentLoaded",()=>all(D.documentElement),{once:!0});all(D.documentElement);window.__tautStream={swap:sw,queue:Q,attach(fn){R=fn;while(Q.length){let x=Q.shift();fn(x)}},detach(fn){if(!fn||R===fn)R=0}}})();`;

export const TAUT_STREAM_OBSERVER_SHA256 = "sha256-lKBGd8ER80LYa4yDVZH8dwrwd6lqAixmkSMIFEO99G0=";

export function cspScriptSrcHeader(extra = "") {
  const suffix = extra && String(extra).trim() ? " " + String(extra).trim() : "";
  return `script-src '${TAUT_STREAM_OBSERVER_SHA256}'${suffix}`;
}

export const renderObserverScriptTag = () => `<script>${TAUT_STREAM_OBSERVER_JS}</script>`;

function escapeHtml(val, includeQuotes) {
  if (val == null) return "";
  const s = typeof val === "string" ? val : String(val);
  const len = s.length;
  let i = 0;
  for (; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c === 38 || c === 60 || c === 62 || (includeQuotes && (c === 34 || c === 39))) break;
  }
  if (i === len) return s;
  let out = s.slice(0, i);
  let last = i;
  for (; i < len; i++) {
    const c = s.charCodeAt(i);
    const rep =
      c === 38 ? "&amp;" :
      c === 60 ? "&lt;" :
      c === 62 ? "&gt;" :
      includeQuotes && c === 34 ? "&quot;" :
      includeQuotes && c === 39 ? "&#39;" : null;
    if (!rep) continue;
    if (last !== i) out += s.slice(last, i);
    out += rep;
    last = i + 1;
  }
  return last < len ? out + s.slice(last) : out;
}

export const escapeHtmlText = (val) => escapeHtml(val, false);
export const escapeHtmlAttr = (val) => escapeHtml(val, true);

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

export const isBotUserAgent = (ua) => typeof ua === "string" && ua.length > 0 && BOT_UA_RE.test(ua);

function assertSafeId(id, label) {
  const s = String(id ?? "");
  if (!SAFE_ID_RE.test(s)) throw new TautDefect("InvalidId", `Invalid ${label}: ${s}`);
  return s;
}

export function holePlaceholder(id, fallbackHtml = "") {
  const safeId = assertSafeId(id, "hole id");
  return `<!--taut-hole:${safeId}-->${fallbackHtml}<!--/taut-hole:${safeId}-->`;
}

function holeMsgTag(safeId, msgPayload) {
  const payload = {
    holeId: safeId,
    readMask: typeof msgPayload?.readMask === "number" ? msgPayload.readMask : 0,
    parentRev: typeof msgPayload?.parentRev === "number" ? msgPayload.parentRev : 0,
    ...(msgPayload && "serverMsg" in msgPayload ? { serverMsg: msgPayload.serverMsg } : {}),
    ...(msgPayload?.isError ? { isError: true } : {}),
  };
  return `<script type="application/json" data-taut-msg="${safeId}">${escapeScriptJson(payload)}</script>`;
}

export function renderHoleChunk(id, html, msgPayload) {
  const safeId = assertSafeId(id, "hole id");
  return `<template data-taut-hole="${safeId}" data-taut-has-msg="1">${html ?? ""}</template>${holeMsgTag(safeId, msgPayload)}`;
}

export function emitRegionRecord(rec) {
  if (!rec || typeof rec !== "object") throw new TautDefect("InvalidRegionRecord", "Expected region record object");
  const mountId = assertSafeId(rec.mountId, "mountId");
  const kind = rec.kind === "static" || rec.kind === "eager" || rec.kind === "resumable" ? rec.kind : "resumable";
  const rawState = "stateJson" in rec ? rec.stateJson : ("state" in rec ? rec.state : null);
  const payload = {
    mountId,
    schemaVersion: typeof rec.schemaVersion === "number" ? rec.schemaVersion : 1,
    codeVersion: String(rec.codeVersion ?? "1"),
    stateJson: typeof rawState === "string" ? rawState : (rpcJsonStringify(rawState) ?? "null"),
    readMask: typeof rec.readMask === "number" ? rec.readMask : 0,
    eventTable: rec.eventTable && typeof rec.eventTable === "object" ? rec.eventTable : {},
    moduleRef: rec.moduleRef == null ? null : String(rec.moduleRef),
    kind,
    reason: rec.reason == null ? "" : String(rec.reason),
  };
  return `<script type="application/json" data-taut-region="${mountId}">${escapeScriptJson(payload)}</script>`;
}

export function wrapResumableRegion(mountId, innerHtml, rec, tag = "div") {
  const safeId = assertSafeId(mountId, "mountId");
  const safeTag = /^[a-z][a-z0-9-]*$/.test(tag) ? tag : "div";
  const kind = rec?.kind === "static" || rec?.kind === "eager" ? rec.kind : "resumable";
  const body = `<${safeTag} data-taut-mount="${safeId}" data-taut-region-kind="${kind}">${innerHtml ?? ""}</${safeTag}>`;
  return kind === "static" ? body : body + emitRegionRecord({ ...rec, mountId: safeId, kind });
}

export function cacheControlHeader(policy) {
  if (
    policy?.isGet === true && policy.isPublicAuth === true &&
    !policy.hasWrite && !policy.hasNonIdemp && !policy.hasPrivateCap &&
    typeof policy.maxAgeS === "number" && policy.maxAgeS >= 0 &&
    typeof policy.swrS === "number" && policy.swrS >= 0
  ) {
    return `public, max-age=${Math.floor(policy.maxAgeS)}, stale-while-revalidate=${Math.floor(policy.swrS)}`;
  }
  return "private, no-store";
}

// =============================================================================
// Request Scope (`Scope(r)`) with LIFO `onExit` cleanup & active leak counter
// =============================================================================

let _activeScopes = 0;
export const getActiveSsrScopeCount = () => _activeScopes;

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

  const finish = () => {
    for (const t of timers) clearTimeout(t);
    timers.clear();
    while (exitStack.length > 0) {
      try { exitStack.pop()(); } catch {}
    }
    if (unbindParent) { unbindParent(); unbindParent = null; }
    if (tracked) { tracked = false; _activeScopes = Math.max(0, _activeScopes - 1); }
  };

  const abort = (reason) => {
    if (aborted) return;
    aborted = closed = true;
    const err = reason ?? new TautDefect("StreamAborted", "SSR request scope aborted");
    for (const ch of [...children]) ch.abort(err);
    children.clear();
    try { ac.abort(err); } catch {}
    for (const cb of abortCbs.splice(0)) {
      try { cb(err); } catch {}
    }
    finish();
  };

  const close = () => {
    if (closed) return;
    closed = true;
    for (const ch of [...children]) ch.close();
    children.clear();
    finish();
  };

  if (parentSignal) {
    if (parentSignal.aborted) abort(parentSignal.reason);
    else {
      const onParentAbort = () => abort(parentSignal.reason);
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
      unbindParent = () => parentSignal.removeEventListener("abort", onParentAbort);
    }
  }

  return {
    get signal() { return ac.signal; },
    get aborted() { return aborted; },
    get closed() { return closed; },
    onExit(fn) {
      if (typeof fn !== "function") return;
      if (closed || aborted) { try { fn(); } catch {} }
      else exitStack.push(fn);
    },
    onAbort(fn) {
      if (typeof fn !== "function") return;
      if (aborted) { try { fn(ac.signal.reason); } catch {} }
      else abortCbs.push(fn);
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
      if (aborted) ch.abort(ac.signal.reason);
      else if (closed) ch.close();
      else {
        children.add(ch);
        ch.onExit(() => children.delete(ch));
      }
      return ch;
    },
    abort,
    close,
  };
}

// =============================================================================
// Two-Phase Moving-Model Streaming SSR
// =============================================================================

function getUserAgent(request, explicitUa) {
  if (typeof explicitUa === "string") return explicitUa;
  const h = request?.headers;
  if (!h) return "";
  if (typeof h.get === "function") return h.get("user-agent") ?? "";
  for (const [k, v] of Object.entries(h)) {
    if (k.toLowerCase() === "user-agent") return Array.isArray(v) ? String(v[0] ?? "") : String(v ?? "");
  }
  return "";
}

function clampChunkSize(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return MIN_CHUNK_BYTES;
  return Math.floor(Math.max(MIN_CHUNK_BYTES, Math.min(MAX_CHUNK_BYTES, n)));
}

function spliceHoleInHtml(html, holeId, replacement) {
  const startMarker = `<!--taut-hole:${holeId}-->`;
  const sIdx = html.indexOf(startMarker);
  if (sIdx < 0) return html;
  const eIdx = html.indexOf(`<!--/taut-hole:${holeId}-->`, sIdx + startMarker.length);
  return eIdx < 0 ? html : html.slice(0, sIdx + startMarker.length) + replacement + html.slice(eIdx);
}

function buildShellPrefix(shell, isStatic, hasStreamedHoles) {
  const doctype = shell.doctype === false ? "" : "<!doctype html>";
  const lang = shell.lang ? ` lang="${escapeHtmlAttr(shell.lang)}"` : "";
  const titleTag = shell.title != null ? `<title>${escapeHtmlText(shell.title)}</title>` : "";
  const headHtml = shell.headHtml ?? "";
  const bodyAttrs = shell.bodyAttrs ? " " + String(shell.bodyAttrs).trim() : "";
  const bodyHtml = shell.bodyHtml ?? "";
  const head = `${doctype}<html${lang}><head><meta charset="utf-8">${titleTag}${headHtml}</head><body${bodyAttrs}>${bodyHtml}`;
  if (isStatic) return `${head}</body></html>`;

  let extras = "";
  if (Array.isArray(shell.regions)) {
    for (const reg of shell.regions) {
      if (reg && reg.kind !== "static") extras += emitRegionRecord(reg);
    }
  }
  if (shell.initialState !== undefined) {
    extras += `<script type="application/json" data-taut-state="shell">${escapeScriptJson(shell.initialState)}</script>`;
  }
  if (hasStreamedHoles || shell.includeObserver) extras += renderObserverScriptTag();

  const modAsync = hasStreamedHoles ? " async" : "";
  const scripts = [shell.clientScriptSrc, ...(Array.isArray(shell.clientModuleScripts) ? shell.clientModuleScripts : [])].filter(Boolean);
  for (const src of scripts) extras += `<script type="module"${modAsync} src="${escapeHtmlAttr(src)}"></script>`;
  return head + extras;
}

function normalizeHoleOutcome(raw, holeSpec, forceError) {
  if (typeof raw === "string") {
    return { html: raw, readMask: holeSpec.readMask ?? 0, parentRev: holeSpec.parentRev ?? 0, status: undefined, isError: forceError };
  }
  const obj = raw && typeof raw === "object" ? raw : {};
  return {
    html: typeof obj.html === "string" ? obj.html : "",
    readMask: typeof obj.readMask === "number" ? obj.readMask : (holeSpec.readMask ?? 0),
    parentRev: typeof obj.parentRev === "number" ? obj.parentRev : (holeSpec.parentRev ?? 0),
    status: typeof obj.status === "number" ? obj.status : undefined,
    isError: forceError || Boolean(obj.isError),
    ...("serverMsg" in obj ? { serverMsg: obj.serverMsg } : {}),
  };
}

function normalizeHoleError(err, holeSpec, childScope) {
  if (typeof holeSpec.onError === "function") {
    return normalizeHoleOutcome(holeSpec.onError(err, childScope), holeSpec, true);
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
    if (typeof csp === "string" && csp.trim()) headers.set("content-security-policy", csp.trim());
    else if (csp === true) {
      if (isStatic) headers.set("content-security-policy", "script-src 'none'");
      else if (hasObserver) {
        const extra = shell?.clientScriptSrc || (shell?.clientModuleScripts?.length ?? 0) > 0 ? "'self'" : "";
        headers.set("content-security-policy", cspScriptSrcHeader(extra));
      } else headers.set("content-security-policy", "script-src 'self'");
    }
  }
  return headers;
}

const DEFAULT_KIND_STATUS = { notFound: 404, unauthorized: 401, forbidden: 403, status: 200 };

export async function renderPageStream(options) {
  if (!options || typeof options.resolveShell !== "function") {
    throw new TautDefect("InvalidSsrOptions", "renderPageStream requires options.resolveShell");
  }

  const request = options.request;
  const isBot = isBotUserAgent(getUserAgent(request, options.userAgent));
  const waitForAll = options.waitForAll !== undefined ? Boolean(options.waitForAll) : isBot;
  const chunkSize = clampChunkSize(options.chunkSize);

  const scope = createSsrScope(options.signal ?? request?.signal);
  if (options.signal && request?.signal && options.signal !== request.signal) {
    if (request.signal.aborted) scope.abort(request.signal.reason);
    else {
      const onReqAbort = () => scope.abort(request.signal.reason);
      request.signal.addEventListener("abort", onReqAbort, { once: true });
      scope.onExit(() => request.signal.removeEventListener("abort", onReqAbort));
    }
  }

  const deferredHoles = [];
  const defer = (holeSpec) => {
    if (!holeSpec || typeof holeSpec !== "object") throw new TautDefect("InvalidHoleSpec", "defer() expects a DeferredHoleSpec object");
    const safeId = assertSafeId(holeSpec.id, "hole id");
    deferredHoles.push({ ...holeSpec, id: safeId });
    return holePlaceholder(safeId, holeSpec.fallbackHtml ?? "");
  };

  let shell;
  try {
    shell = await options.resolveShell({ request, signal: scope.signal, scope, isBot, waitForAll, defer });
  } catch (err) {
    scope.abort(err);
    throw err;
  }

  if (!shell || typeof shell !== "object") {
    scope.close();
    throw new TautDefect("InvalidShellResult", "resolveShell must return a shell result object");
  }

  const singleShot = (body, status, headers, isStatic, isWaitAll = waitForAll) => {
    scope.close();
    return {
      response: new Response(body, { status, headers }),
      scope, status, headers, isBot, isStatic, waitForAll: isWaitAll,
      waitUntilDone: Promise.resolve(),
    };
  };

  if (shell.kind === "redirect") {
    const headers = new Headers(shell.headers || {});
    headers.set("location", String(shell.location ?? "/"));
    if (!headers.has("cache-control")) headers.set("cache-control", "private, no-store");
    return singleShot(null, shell.status ?? 302, headers, false);
  }

  if (shell.kind in DEFAULT_KIND_STATUS) {
    const html = shell.html ?? `<!doctype html><html><head><meta charset="utf-8">${shell.title ? `<title>${escapeHtmlText(shell.title)}</title>` : ""}${shell.headHtml ?? ""}</head><body>${shell.bodyHtml ?? ""}</body></html>`;
    const headers = buildResponseHeaders(options.headers, shell, { isStatic: true, csp: options.csp, hasObserver: false });
    return singleShot(html, shell.status ?? DEFAULT_KIND_STATUS[shell.kind], headers, true);
  }

  const allHoles = [...deferredHoles];
  if (Array.isArray(shell.holes)) {
    for (const h of shell.holes) {
      const safeId = assertSafeId(h.id, "hole id");
      if (!allHoles.some((x) => x.id === safeId)) allHoles.push({ ...h, id: safeId });
    }
  }

  const isStatic = Boolean(options.isStatic ?? shell.isStatic ?? false);
  const baseStatus = shell.status ?? 200;

  if (isStatic && allHoles.length === 0) {
    const headers = buildResponseHeaders(options.headers, shell, { isStatic: true, csp: options.csp, hasObserver: false });
    return singleShot(buildShellPrefix(shell, true, false), baseStatus, headers, true);
  }

  if (waitForAll) {
    let finalBodyHtml = shell.bodyHtml ?? "";
    let finalStatus = baseStatus;
    const holeMsgTags = [];

    if (allHoles.length > 0) {
      const settled = await Promise.all(allHoles.map(async (holeSpec) => {
        const childScope = scope.child();
        try { return { holeSpec, result: normalizeHoleOutcome(await holeSpec.resolve(childScope), holeSpec, false) }; }
        catch (err) { return { holeSpec, result: normalizeHoleError(err, holeSpec, childScope) }; }
        finally { childScope.close(); }
      }));

      for (const { holeSpec, result } of settled) {
        finalBodyHtml = spliceHoleInHtml(finalBodyHtml, holeSpec.id, result.html);
        if (result.status !== undefined && finalStatus === 200) finalStatus = result.status;
        if (!isStatic && "serverMsg" in result) holeMsgTags.push(holeMsgTag(holeSpec.id, result));
      }
    }

    const finalShell = { ...shell, bodyHtml: finalBodyHtml };
    const html = isStatic
      ? buildShellPrefix(finalShell, true, false)
      : buildShellPrefix(finalShell, false, false) + holeMsgTags.join("") + "</body></html>";
    const headers = buildResponseHeaders(options.headers, shell, { isStatic, csp: options.csp, hasObserver: false });
    return singleShot(html, finalStatus, headers, isStatic, true);
  }

  const hasHoles = allHoles.length > 0;
  const headers = buildResponseHeaders(options.headers, shell, {
    isStatic: false,
    csp: options.csp,
    hasObserver: hasHoles || Boolean(shell.includeObserver),
  });

  const queue = [];
  let headOffset = 0;
  let pendingHoles = allHoles.length;
  let streamFinished = false;
  let streamAborted = false;
  let pullWaiter = null;
  let resolveDone;
  const waitUntilDone = new Promise((res) => { resolveDone = res; });

  const wakePull = () => {
    if (!pullWaiter) return;
    const wake = pullWaiter;
    pullWaiter = null;
    wake();
  };

  const enqueueText = (txt) => {
    if (!txt || streamAborted) return;
    const bytes = TE.encode(txt);
    if (bytes.byteLength > 0) queue.push(bytes);
    wakePull();
  };

  const finishIfReady = () => {
    if (!streamFinished && !streamAborted && pendingHoles === 0) {
      streamFinished = true;
      enqueueText("</body></html>");
    }
  };

  scope.onAbort(() => {
    streamAborted = true;
    queue.length = 0;
    headOffset = 0;
    wakePull();
    resolveDone();
  });

  if (!streamAborted && !scope.aborted) {
    enqueueText(buildShellPrefix(shell, false, hasHoles));
    if (!hasHoles) finishIfReady();
    else {
      for (const holeSpec of allHoles) {
        const childScope = scope.child();
        Promise.resolve()
          .then(() => holeSpec.resolve(childScope))
          .then(
            (raw) => {
              childScope.close();
              if (streamAborted || scope.aborted) return;
              const res = normalizeHoleOutcome(raw, holeSpec, false);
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
    if (head.byteLength - headOffset <= chunkSize) {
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
            try { controller.close(); } catch {}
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
          await new Promise((res) => { pullWaiter = res; });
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

  return {
    response: new Response(stream, { status: baseStatus, headers }),
    scope, status: baseStatus, headers, isBot, isStatic: false, waitForAll: false, chunkSize, waitUntilDone,
  };
}

export async function createSsrResponse(options) {
  return (await renderPageStream(options)).response;
}
