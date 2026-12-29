// Taut Standard Library — Fetch-Standard HTTP/SSE Server Runtime (`_taut_http_server.mjs`)
// SPEC v3.4 §C.4 & RFC-0001 §8.3:
// - Portable Web Fetch `(req: Request) => Promise<Response>` handler (Cloudflare Workers /
//   Durable Objects / Bun / Node) + portable `serveHttp(handler, { port, hostname })`.
// - RFC 9110 route dispatch: static + `{param}`, 404, 405+Allow, 413 (streaming chunk cap),
//   415, 422 (structured Schema.DecodeError), HEAD, OPTIONS, opaque 500 with traceId.
// - Lexeme-preserving bounded JSON body parsing via `_taut_rpc.mjs` `parseBoundedJson`.
// - Strict fail-closed CSRF protection on cookie-authenticated unsafe methods.
// - Pre-header-validated SSE streaming (`taut_meta`, `id`/`data`, `: keep-alive`,
//   `taut_error`, `taut_defect`, `X-Taut-Stream-Instance`, `Scope` abort cleanup).
// - Zero-buffering streaming multipart parser (`parseMultipartStream`).

import {
  TautDefect,
  TautFail,
  parseBoundedJson,
  rpcJsonStringify,
} from "./_taut_rpc.mjs";

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const DEFAULT_MAX_BODY_BYTES = 1048576; // 1 MiB
const DEFAULT_KEEP_ALIVE_MS = 25000;
const TE = new TextEncoder();
const TD = new TextDecoder("utf-8", { fatal: false });
const TD_FATAL = new TextDecoder("utf-8", { fatal: true });
const _RAW_REQ_TARGET = new WeakMap();
const _UNMATCHED_404_RESPONSES = new WeakSet();

function genUuid() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const b = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(b);
  } else {
    for (let i = 0; i < 16; i++) b[i] = (Math.random() * 256) | 0;
  }
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function jsonResponse(status, body, extraHeaders = null, headOnly = false) {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
  });
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (v != null) headers.set(k, String(v));
    }
  }
  if (status === 204 || headOnly) {
    return new Response(null, { status, headers });
  }
  const serialized = rpcJsonStringify(body);
  return new Response(serialized === undefined ? "null" : serialized, { status, headers });
}

function canonicalOrigin(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if (u.origin === "null") return null;
    return u.origin;
  } catch {
    return null;
  }
}

function normalizeAllowedOrigins(allowedOrigin) {
  const out = new Set();
  if (typeof allowedOrigin === "string") {
    const c = canonicalOrigin(allowedOrigin);
    if (c) out.add(c);
  } else if (Array.isArray(allowedOrigin)) {
    for (const item of allowedOrigin) {
      const c = canonicalOrigin(item);
      if (c) out.add(c);
    }
  }
  return out;
}

/**
 * Strict fail-closed CSRF check (SPEC v3.4 §C.4):
 * On cookie-authenticated unsafe methods (POST/PUT/PATCH/DELETE), rejects with
 * `{ ok: false, reason }` whenever:
 *   (a) Origin does not match canonical allowedOrigin,
 *   (b) Origin is "null" (sandboxed iframe / data: redirect), OR
 *   (c) Origin is absent AND Sec-Fetch-Site is not "same-origin".
 */
export function checkCsrf(req, { allowedOrigin, cookieAuth } = {}) {
  const method = String(req.method || "GET").toUpperCase();
  if (!UNSAFE_METHODS.has(method)) {
    return { ok: true, reason: "SafeMethod" };
  }
  const hasCookie = Boolean(req.headers.get("cookie")?.trim());
  const enforce = cookieAuth === true || (cookieAuth !== false && hasCookie);
  if (!enforce) {
    return { ok: true, reason: "NotCookieAuth" };
  }
  const allowed = normalizeAllowedOrigins(allowedOrigin);
  if (allowed.size === 0) {
    return { ok: false, reason: "NoAllowedOriginConfigured" };
  }
  const originHeader = req.headers.get("origin");
  if (originHeader !== null) {
    const trimmed = originHeader.trim();
    if (!trimmed || trimmed.toLowerCase() === "null") {
      return { ok: false, reason: "OriginNull" };
    }
    const canon = canonicalOrigin(trimmed);
    if (!canon || !allowed.has(canon)) {
      return { ok: false, reason: "OriginMismatch" };
    }
    return { ok: true, reason: "OriginMatched" };
  }
  const secFetchSite = req.headers.get("sec-fetch-site");
  if (secFetchSite && secFetchSite.trim().toLowerCase() === "same-origin") {
    return { ok: true, reason: "SecFetchSameOrigin" };
  }
  return { ok: false, reason: "MissingOrigin" };
}

/**
 * Lightweight Request/Stream `Scope` supporting `onAbort` (abort-only) and
 * `onExit` (unconditional) LIFO finalizers wired directly to `req.signal`.
 */
export function createRequestScope(parentSignal = null) {
  const ac = new AbortController();
  const finalizers = [];
  let closed = false;
  let aborted = false;
  let abortReason = null;

  const onParentAbort = () => {
    abort(parentSignal?.reason ?? new Error("RequestAborted"));
  };

  function abort(reason) {
    if (aborted) return;
    aborted = true;
    abortReason = reason ?? new Error("ScopeAborted");
    if (!ac.signal.aborted) {
      ac.abort(abortReason);
    }
  }

  async function close(isAbort = aborted) {
    if (closed) return;
    closed = true;
    if (isAbort && !aborted) {
      abort(new Error("ScopeClosedAbort"));
    }
    if (parentSignal && typeof parentSignal.removeEventListener === "function") {
      try {
        parentSignal.removeEventListener("abort", onParentAbort);
      } catch {
        // ignore
      }
    }
    while (finalizers.length > 0) {
      const entry = finalizers.pop();
      if (!isAbort && !entry.onOk) continue;
      try {
        await entry.fn(abortReason);
      } catch {
        // continue running remaining LIFO finalizers
      }
    }
  }

  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else if (typeof parentSignal.addEventListener === "function") {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  return {
    get signal() {
      return ac.signal;
    },
    get aborted() {
      return aborted || ac.signal.aborted;
    },
    get closed() {
      return closed;
    },
    onAbort(fn) {
      if (typeof fn !== "function") return;
      if (closed) {
        if (aborted) {
          try {
            fn(abortReason);
          } catch {}
        }
        return;
      }
      finalizers.push({ fn, onOk: false });
    },
    onExit(fn) {
      if (typeof fn !== "function") return;
      if (closed) {
        try {
          fn(abortReason);
        } catch {}
        return;
      }
      finalizers.push({ fn, onOk: true });
    },
    abort,
    close,
  };
}

function splitPath(pathname) {
  let p = pathname || "/";
  if (!p.startsWith("/")) p = "/" + p;
  if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
  if (p === "/") return [];
  return p.slice(1).split("/");
}

function compileRoute(route) {
  const method = String(route.method || "GET").toUpperCase();
  const path = String(route.path || "/");
  const rawSegs = splitPath(path);
  const segs = [];
  const seenParams = new Set();
  let staticWeight = 0;

  for (let i = 0; i < rawSegs.length; i++) {
    const seg = rawSegs[i];
    if (seg.startsWith("{") && seg.endsWith("}") && seg.length > 2) {
      const name = seg.slice(1, -1);
      if (seenParams.has(name)) {
        throw new Error(`DuplicatePathParam: {${name}} in route ${path}`);
      }
      seenParams.add(name);
      segs.push({ dynamic: true, name });
    } else {
      staticWeight += 1 << Math.min(28, 28 - i);
      segs.push({ dynamic: false, value: seg });
    }
  }

  return {
    route,
    method,
    path,
    segs,
    staticWeight,
  };
}

/**
 * Matches a pathname against compiled routes, returning matching routes
 * ordered by static specificity and extracted `{param}` map.
 */
export function matchRoute(compiledRoutes, pathname) {
  const segs = splitPath(pathname);
  const matches = [];

  for (const cr of compiledRoutes) {
    if (cr.segs.length !== segs.length) continue;
    const params = {};
    let ok = true;
    let invalidEncoding = false;
    for (let i = 0; i < cr.segs.length; i++) {
      const pattern = cr.segs[i];
      const actual = segs[i];
      if (pattern.dynamic) {
        try {
          params[pattern.name] = decodeURIComponent(actual);
        } catch {
          invalidEncoding = true;
          break;
        }
      } else if (pattern.value !== actual) {
        ok = false;
        break;
      }
    }
    if (invalidEncoding) {
      return { matches: [], invalidEncoding: true };
    }
    if (ok) {
      matches.push({ compiled: cr, params });
    }
  }

  matches.sort((a, b) => b.compiled.staticWeight - a.compiled.staticWeight);
  return { matches, invalidEncoding: false };
}

/**
 * Enforces a strict streaming byte cap BEFORE buffering the full request body.
 * Returns `{ ok: true, bytes: Uint8Array }` or `{ ok: false, status: 413 }`.
 */
export async function readBoundedBody(req, maxBytes = DEFAULT_MAX_BODY_BYTES) {
  const clHeader = req.headers.get("content-length");
  if (clHeader !== null && clHeader.trim() !== "") {
    const cl = Number(clHeader);
    if (Number.isFinite(cl) && cl > maxBytes) {
      try {
        await req.body?.cancel?.("PayloadTooLarge");
      } catch {
        // ignore cancel error
      }
      return { ok: false, status: 413, bytes: null };
    }
  }

  if (!req.body) {
    return { ok: true, status: 200, bytes: new Uint8Array(0) };
  }

  const reader = req.body.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel("PayloadTooLarge");
        } catch {
          // ignore
        }
        return { ok: false, status: 413, bytes: null };
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }

  if (chunks.length === 0) {
    return { ok: true, status: 200, bytes: new Uint8Array(0) };
  }
  if (chunks.length === 1) {
    return { ok: true, status: 200, bytes: chunks[0] };
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return { ok: true, status: 200, bytes: out };
}

function normalizeDecodeIssues(res, fallbackMessage = "Validation failed") {
  const raw = Array.isArray(res?.errors)
    ? res.errors
    : Array.isArray(res?.issues)
    ? res.issues
    : [];
  if (raw.length > 0) {
    return raw.map((item) => ({
      path: Array.isArray(item?.path)
        ? item.path.map(String)
        : typeof item?.path === "string" && item.path.length > 0
        ? item.path.split(".")
        : [],
      kind: String(item?.kind || item?.code || "DecodeError"),
      message: String(item?.message || fallbackMessage),
    }));
  }
  return [
    {
      path: [],
      kind: String(res?.kind || res?.code || "DecodeError"),
      message: String(res?.message || fallbackMessage),
    },
  ];
}

function runDecoder(decoder, raw) {
  if (!decoder) return { ok: true, value: raw };
  try {
    let res;
    if (typeof decoder === "function") {
      res = decoder(raw);
    } else if (typeof decoder === "object" && typeof decoder._decode === "function") {
      res = decoder._decode(raw);
    } else {
      return { ok: true, value: raw };
    }
    if (res && typeof res === "object" && "ok" in res) {
      if (res.ok === true) return { ok: true, value: res.value };
      return { ok: false, issues: normalizeDecodeIssues(res) };
    }
    return { ok: true, value: res };
  } catch (err) {
    if (err && (err._tautDefect || err._tautFail)) {
      return {
        ok: false,
        issues: [
          {
            path: [],
            kind: String(err.tag || "DecodeError"),
            message: String(err.message || "Decode error"),
          },
        ],
      };
    }
    return {
      ok: false,
      issues: [
        {
          path: [],
          kind: "DecodeError",
          message: String(err?.message || "Decode error"),
        },
      ],
    };
  }
}

function runEncoder(encoder, value) {
  if (!encoder) return value;
  if (typeof encoder === "function") return encoder(value);
  if (typeof encoder === "object" && typeof encoder._encode === "function") {
    return encoder._encode(value);
  }
  return value;
}

function pushErrorStatusCandidates(qualified, types, bare, s) {
  if (typeof s !== "string" || !s) return;
  const lastDot = s.lastIndexOf(".");
  if (lastDot >= 0) {
    qualified.push(s);
    const shortVar = s.slice(lastDot + 1);
    const prefix = s.slice(0, lastDot);
    const prevDot = prefix.lastIndexOf(".");
    const errType = prevDot >= 0 ? prefix.slice(prevDot + 1) : prefix;
    if (errType && shortVar) qualified.push(`${errType}.${shortVar}`);
    if (prefix) types.push(prefix);
    if (errType) types.push(errType);
    if (shortVar) bare.push(shortVar);
  } else {
    bare.push(s);
  }
}

function resolveErrorStatus(route, errValue, fallbackStatus = 400) {
  const statusMap = route.status || route.statusMap || {};
  const qualified = [];
  const types = [];
  const bare = [];
  const add = (v) => pushErrorStatusCandidates(qualified, types, bare, v);
  if (typeof errValue === "string") {
    add(errValue);
  } else if (errValue && typeof errValue === "object") {
    add(errValue.kind);
    add(errValue._kind);
    add(errValue.tag);
    add(errValue._tag);
    add(errValue.message);
    add(errValue.error);
    add(errValue.name);
  }
  for (const list of [qualified, types, bare]) {
    for (const key of list) {
      if (Object.prototype.hasOwnProperty.call(statusMap, key)) {
        const code = Number(statusMap[key]);
        if (Number.isInteger(code) && code >= 400 && code <= 599) return code;
      }
    }
  }
  return fallbackStatus;
}

function formatAuthFailure(route, rawErr) {
  const fallbackErr = rawErr ?? "Unauthorized";
  if (typeof route._encodeCompilerError === "function" && fallbackErr && typeof fallbackErr === "object") {
    const enc = route._encodeCompilerError(fallbackErr);
    const errPayload = enc && typeof enc === "object" && Object.prototype.hasOwnProperty.call(enc, "error")
      ? enc.error
      : enc;
    const st = resolveErrorStatus(route, errPayload, resolveErrorStatus(route, fallbackErr, 401));
    return { status: st, error: errPayload };
  }
  const encErr = runEncoder(route.encodeError, fallbackErr);
  const st = resolveErrorStatus(route, encErr, resolveErrorStatus(route, fallbackErr, 401));
  return { status: st, error: encErr };
}

function parseMediaType(contentTypeHeader) {
  if (!contentTypeHeader) return "";
  return contentTypeHeader.split(";")[0].trim().toLowerCase();
}

function isJsonMediaType(mt) {
  return mt === "application/json" || (mt.startsWith("application/") && mt.endsWith("+json"));
}

function parseQueryObject(url) {
  const out = {};
  url.searchParams.forEach((v, k) => {
    if (k === "__proto__" || k === "constructor" || k === "prototype") return;
    if (Object.prototype.hasOwnProperty.call(out, k)) {
      if (Array.isArray(out[k])) out[k].push(v);
      else out[k] = [out[k], v];
    } else {
      out[k] = v;
    }
  });
  return out;
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    if (!k || k === "__proto__" || k === "constructor" || k === "prototype") continue;
    out[k] = part.slice(idx + 1).trim();
  }
  return out;
}

function formatSseData(eventName, dataStr, idStr) {
  let out = "";
  if (eventName) out += `event: ${eventName}\n`;
  if (idStr != null && String(idStr) !== "") out += `id: ${String(idStr)}\n`;
  const lines = String(dataStr).split(/\r\n|\n|\r/);
  for (const line of lines) {
    out += `data: ${line}\n`;
  }
  out += "\n";
  return out;
}

/**
 * Creates a Fetch `Response` for an SSE stream (SPEC v3.4 §C.4):
 * - Immediately emits `event: taut_meta\ndata: {"instanceId":"<uuid>"}\n\n`
 *   and sets `X-Taut-Stream-Instance`.
 * - Items emit `id: <seq>\ndata: <json>\n\n` + periodic `: keep-alive\n\n`.
 * - Mid-stream declared errors emit `event: taut_error\ndata: <json>\n\n` and close.
 * - Mid-stream defects emit `event: taut_defect\ndata: {"traceId":"..."}\n\n` and close.
 * - Abort (`scope.signal` / stream cancel) closes `scope` immediately.
 */
export function createSseResponse(source, {
  scope,
  instanceId = null,
  keepAliveMs = DEFAULT_KEEP_ALIVE_MS,
  encodeEvent = null,
  encodeError = null,
  onDefect = null,
  req = null,
  route = null,
  extraHeaders = null,
} = {}) {
  const streamScope = scope || createRequestScope(req?.signal ?? null);
  const instId = instanceId || source?.instanceId || genUuid();

  const headers = new Headers({
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    "connection": "keep-alive",
    "x-taut-stream-instance": instId,
  });
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (v != null) headers.set(k, String(v));
    }
  }

  let closed = false;
  let seq = 0;
  let keepAliveTimer = null;
  let activeIterator = null;
  let streamController = null;

  function clearKeepAlive() {
    if (keepAliveTimer !== null) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
  }

  function enqueueText(text) {
    if (closed || !streamController) return false;
    try {
      streamController.enqueue(TE.encode(text));
      return true;
    } catch {
      return false;
    }
  }

  async function finishStream(isAbort) {
    if (closed) return;
    closed = true;
    clearKeepAlive();
    const it = activeIterator;
    activeIterator = null;
    if (it && typeof it.return === "function") {
      try {
        await it.return();
      } catch {
        // ignore iterator cleanup errors
      }
    }
    try {
      streamController?.close();
    } catch {
      // already closed or errored
    }
    await streamScope.close(Boolean(isAbort));
  }

  function emitDeclaredError(errPayload) {
    if (closed) return;
    const encoded = runEncoder(encodeError, errPayload);
    const json = rpcJsonStringify(encoded) ?? "null";
    enqueueText(formatSseData("taut_error", json, null));
    void finishStream(false);
  }

  function emitDefect(err) {
    if (closed) return;
    const traceId = genUuid();
    try {
      onDefect?.({ traceId, error: err, req, route });
    } catch {
      // never throw from defect hook
    }
    enqueueText(formatSseData("taut_defect", JSON.stringify({ traceId }), null));
    void finishStream(true);
  }

  function emitItem(item, explicitId = null, explicitEvent = null) {
    if (closed) return;
    if (item && item._tautFail) {
      emitDeclaredError(item.error ?? item.message);
      return;
    }
    let payload = item;
    let idVal = explicitId;
    let evName = explicitEvent;
    if (
      item &&
      typeof item === "object" &&
      !Array.isArray(item) &&
      Object.prototype.hasOwnProperty.call(item, "data") &&
      (Object.prototype.hasOwnProperty.call(item, "id") ||
        Object.prototype.hasOwnProperty.call(item, "event"))
    ) {
      payload = item.data;
      if (idVal == null && item.id != null) idVal = item.id;
      if (evName == null && item.event != null) evName = item.event;
    }
    seq += 1;
    const finalId = idVal != null ? String(idVal) : String(seq);
    const encoded = runEncoder(encodeEvent, payload);
    const json = rpcJsonStringify(encoded) ?? "null";
    enqueueText(formatSseData(evName || null, json, finalId));
  }

  const body = new ReadableStream({
    start(controller) {
      streamController = controller;

      // Immediately emit taut_meta frame on stream start.
      enqueueText(formatSseData("taut_meta", JSON.stringify({ instanceId: instId }), null));

      if (Number.isFinite(keepAliveMs) && keepAliveMs > 0) {
        keepAliveTimer = setInterval(() => {
          if (closed || streamScope.aborted) {
            clearKeepAlive();
            return;
          }
          enqueueText(": keep-alive\n\n");
        }, keepAliveMs);
        // Do not keep Node event loop alive if everything else exits cleanly
        if (typeof keepAliveTimer === "object" && typeof keepAliveTimer.unref === "function") {
          keepAliveTimer.unref();
        }
      }

      const onAbort = () => {
        void finishStream(true);
      };
      if (streamScope.signal.aborted) {
        onAbort();
        return;
      }
      streamScope.signal.addEventListener("abort", onAbort, { once: true });

      const emitter = {
        instanceId: instId,
        scope: streamScope,
        signal: streamScope.signal,
        send(data, id = null, event = null) {
          emitItem(data, id, event);
        },
        error(err) {
          emitDeclaredError(err);
        },
        defect(err) {
          emitDefect(err);
        },
        close() {
          void finishStream(false);
        },
      };

      const startPump = async () => {
        try {
          if (source && typeof source[Symbol.asyncIterator] === "function") {
            activeIterator = source[Symbol.asyncIterator]();
            while (!closed && !streamScope.aborted) {
              const step = await activeIterator.next();
              if (closed || streamScope.aborted) break;
              if (step.done) break;
              emitItem(step.value);
            }
            await finishStream(streamScope.aborted);
          } else if (typeof source === "function") {
            const ret = await source(emitter);
            if (typeof ret === "function") {
              streamScope.onExit(ret);
            }
          } else if (source && typeof source.start === "function") {
            const ret = await source.start(emitter);
            if (typeof ret === "function") {
              streamScope.onExit(ret);
            }
          } else if (source && typeof source.subscribe === "function") {
            const ret = await source.subscribe(emitter);
            if (typeof ret === "function") {
              streamScope.onExit(ret);
            }
          } else {
            await finishStream(false);
          }
        } catch (err) {
          if (closed || streamScope.aborted) {
            await finishStream(true);
            return;
          }
          if (err && err._tautFail) {
            emitDeclaredError(err.error ?? err.message);
          } else {
            emitDefect(err);
          }
        }
      };

      void startPump();
    },
    cancel() {
      streamScope.abort(new Error("StreamCancelled"));
      return finishStream(true);
    },
  });

  return new Response(body, { status: 200, headers });
}

// ---------------------------------------------------------------------------
// Streaming Multipart Parser (zero whole-file RAM buffering)
// ---------------------------------------------------------------------------

function extractBoundary(contentType) {
  if (!contentType) return null;
  const m = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

function concatBytes(a, b) {
  if (!a || a.byteLength === 0) return b;
  if (!b || b.byteLength === 0) return a;
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

function indexOfBytes(haystack, needle, from = 0) {
  const nLen = needle.byteLength;
  const limit = haystack.byteLength - nLen;
  if (nLen === 0) return from;
  if (limit < from) return -1;
  const first = needle[0];
  for (let i = from; i <= limit; i++) {
    if (haystack[i] !== first) continue;
    let match = true;
    for (let j = 1; j < nLen; j++) {
      if (haystack[i + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) return i;
  }
  return -1;
}

function parsePartHeaders(headerBlock) {
  const headers = {};
  const lines = headerBlock.split("\r\n");
  for (const line of lines) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim().toLowerCase();
    if (!k || k === "__proto__" || k === "constructor" || k === "prototype") continue;
    headers[k] = line.slice(idx + 1).trim();
  }
  const cd = headers["content-disposition"] || "";
  const nameMatch = /\bname=(?:"([^"]*)"|([^;\s]+))/i.exec(cd);
  const fileMatch = /\bfilename=(?:"([^"]*)"|([^;\s]+))/i.exec(cd);
  const name = nameMatch ? (nameMatch[1] ?? nameMatch[2] ?? "") : "";
  const filename = fileMatch ? (fileMatch[1] ?? fileMatch[2] ?? null) : null;
  const contentType = headers["content-type"] || "text/plain";
  return {
    name,
    filename,
    isFile: filename !== null,
    contentType,
    headers,
  };
}

/**
 * Streams multipart/form-data parts directly from `req.body` `ReadableStream`
 * without buffering whole files in RAM.
 *
 * Each yielded part provides:
 *   `{ name, filename, isFile, contentType, headers, stream, bytes(), text() }`
 */
export async function* parseMultipartStream(req, {
  maxFileBytes = 10 * 1024 * 1024,
  maxFiles = 16,
  maxFields = 256,
  maxFieldBytes = 256 * 1024,
  maxHeaderBytes = 16 * 1024,
} = {}) {
  const ct = req?.headers?.get?.("content-type") || "";
  if (!parseMediaType(ct).startsWith("multipart/form-data")) {
    throw new TautDefect("UnsupportedMediaType", "Expected multipart/form-data");
  }
  const boundary = extractBoundary(ct);
  if (!boundary) {
    throw new TautDefect("InvalidMultipart", "Missing multipart boundary");
  }
  if (!req.body) {
    return;
  }

  const dashBoundary = TE.encode(`--${boundary}`);
  const crlfBoundary = TE.encode(`\r\n--${boundary}`);
  const headerDelim = TE.encode("\r\n\r\n");
  const keepTail = crlfBoundary.byteLength + 4;

  const reader = req.body.getReader();
  let buf = new Uint8Array(0);
  let eof = false;
  let fileCount = 0;
  let fieldCount = 0;

  async function fillMore() {
    if (eof) return false;
    const { value, done } = await reader.read();
    if (done) {
      eof = true;
      return false;
    }
    if (value && value.byteLength > 0) {
      buf = concatBytes(buf, value);
    }
    return true;
  }

  async function ensureBytes(minLen) {
    while (buf.byteLength < minLen && !eof) {
      await fillMore();
    }
    return buf.byteLength >= minLen;
  }

  try {
    // 1. Find initial `--boundary`
    let startIdx = -1;
    while (true) {
      startIdx = indexOfBytes(buf, dashBoundary, 0);
      if (startIdx >= 0) break;
      if (buf.byteLength > maxHeaderBytes + dashBoundary.byteLength) {
        buf = buf.subarray(buf.byteLength - dashBoundary.byteLength);
      }
      if (!(await fillMore())) {
        throw new TautDefect("InvalidMultipart", "Missing initial multipart boundary");
      }
    }
    buf = buf.subarray(startIdx + dashBoundary.byteLength);

    // 2. Iterate parts
    while (true) {
      if (!(await ensureBytes(2))) {
        throw new TautDefect("InvalidMultipart", "Truncated multipart boundary");
      }
      // Closing `--`
      if (buf[0] === 45 && buf[1] === 45) {
        return;
      }
      if (buf[0] === 13 && buf[1] === 10) {
        buf = buf.subarray(2);
      } else {
        throw new TautDefect("InvalidMultipart", "Expected CRLF after multipart boundary");
      }

      // Read part headers until `\r\n\r\n`
      let hdrEnd = -1;
      while (true) {
        hdrEnd = indexOfBytes(buf, headerDelim, 0);
        if (hdrEnd >= 0) break;
        if (buf.byteLength > maxHeaderBytes) {
          throw new TautDefect("PayloadTooLarge", "Multipart part headers exceed maxHeaderBytes");
        }
        if (!(await fillMore())) {
          throw new TautDefect("InvalidMultipart", "Unterminated multipart headers");
        }
      }
      const headerStr = TD.decode(buf.subarray(0, hdrEnd));
      buf = buf.subarray(hdrEnd + 4);
      const meta = parsePartHeaders(headerStr);

      if (meta.isFile) {
        fileCount += 1;
        if (fileCount > maxFiles) {
          throw new TautDefect("TooManyFiles", `Multipart file count exceeded maxFiles (${maxFiles})`);
        }
      } else {
        fieldCount += 1;
        if (fieldCount > maxFields) {
          throw new TautDefect("PayloadTooLarge", `Multipart field count exceeded maxFields (${maxFields})`);
        }
      }

      const partLimit = meta.isFile ? maxFileBytes : maxFieldBytes;
      let partBytesRead = 0;
      let partDone = false;

      async function nextPartChunk() {
        if (partDone) return null;
        while (true) {
          const bIdx = indexOfBytes(buf, crlfBoundary, 0);
          if (bIdx >= 0) {
            const piece = bIdx > 0 ? buf.slice(0, bIdx) : null;
            // Advance past `\r\n--boundary`, leaving `--` or `\r\n` at buf[0..2]
            buf = buf.subarray(bIdx + crlfBoundary.byteLength);
            partDone = true;
            if (piece) {
              partBytesRead += piece.byteLength;
              if (partBytesRead > partLimit) {
                throw new TautDefect("PayloadTooLarge", `Multipart part '${meta.name}' exceeded byte limit (${partLimit})`);
              }
              return piece;
            }
            return null;
          }

          if (buf.byteLength > keepTail) {
            const safeLen = buf.byteLength - keepTail;
            const piece = buf.slice(0, safeLen);
            buf = buf.subarray(safeLen);
            partBytesRead += piece.byteLength;
            if (partBytesRead > partLimit) {
              throw new TautDefect("PayloadTooLarge", `Multipart part '${meta.name}' exceeded byte limit (${partLimit})`);
            }
            return piece;
          }

          if (!(await fillMore())) {
            throw new TautDefect("InvalidMultipart", "Unexpected EOF inside multipart body");
          }
        }
      }

      const stream = new ReadableStream({
        async pull(controller) {
          try {
            const chunk = await nextPartChunk();
            if (chunk === null) {
              controller.close();
            } else {
              controller.enqueue(chunk);
            }
          } catch (err) {
            controller.error(err);
          }
        },
      });

      let consumed = false;
      const part = {
        ...meta,
        stream,
        async bytes() {
          consumed = true;
          const r = stream.getReader();
          const chunks = [];
          let len = 0;
          try {
            while (true) {
              const { value, done } = await r.read();
              if (done) break;
              if (value && value.byteLength > 0) {
                chunks.push(value);
                len += value.byteLength;
              }
            }
          } finally {
            r.releaseLock();
          }
          const out = new Uint8Array(len);
          let off = 0;
          for (const c of chunks) {
            out.set(c, off);
            off += c.byteLength;
          }
          return out;
        },
        async text() {
          const b = await part.bytes();
          return TD_FATAL.decode(b);
        },
      };

      yield part;

      // If caller did not finish reading `part.stream`, drain remaining bytes before next part
      if (!partDone) {
        if (!consumed && !stream.locked) {
          const r = stream.getReader();
          try {
            while (true) {
              const { done } = await r.read();
              if (done) break;
            }
          } finally {
            r.releaseLock();
          }
        } else {
          while (!partDone) {
            await nextPartChunk();
          }
        }
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

// ---------------------------------------------------------------------------
// Fetch-Standard HTTP Handler Factory
// ---------------------------------------------------------------------------

/**
 * Creates a Fetch-standard `(req: Request) => Promise<Response>` handler
 * implementing SPEC v3.4 §C.4 and RFC-0001 §8.3.
 */
export function createHttpHandler({
  routes = [],
  authVerifiers = {},
  allowedOrigin = null,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  keepAliveMs = DEFAULT_KEEP_ALIVE_MS,
  onDefect = null,
} = {}) {
  const compiled = routes.map(compileRoute);

  // SPEC §C.2: fail closed at setup if any route references a non-public auth policy without a verifier.
  for (const cr of compiled) {
    const policy = cr.route.auth ?? cr.route.authPolicy ?? "public";
    if (policy && policy !== "public") {
      if (!authVerifiers || typeof authVerifiers[policy] !== "function") {
        throw new Error(`MissingAuthVerifier: route ${cr.method} ${cr.path} requires auth verifier '${policy}'`);
      }
    }
  }

  return async function tautHttpHandler(req) {
    const traceId = genUuid();
    let activeRoute = null;

    try {
      const method = String(req.method || "GET").toUpperCase();
      let url;
      try {
        url = new URL(req.url, "http://localhost");
      } catch {
        return jsonResponse(400, { error: "BadRequest", message: "Invalid URL" });
      }

      const { matches, invalidEncoding } = matchRoute(compiled, url.pathname);
      if (invalidEncoding) {
        return jsonResponse(400, { error: "BadRequest", message: "Malformed percent-encoding in path" });
      }
      if (matches.length === 0) {
        const res404 = jsonResponse(404, { error: "NotFound", message: "Not Found" });
        _UNMATCHED_404_RESPONSES.add(res404);
        return res404;
      }

      // Compute allowed methods across routes matching this path
      const allowedSet = new Set();
      for (const m of matches) {
        allowedSet.add(m.compiled.method);
        if (m.compiled.method === "GET") allowedSet.add("HEAD");
      }
      allowedSet.add("OPTIONS");
      const allowHeader = Array.from(allowedSet).sort().join(", ");

      if (method === "OPTIONS") {
        const hdrs = { allow: allowHeader };
        const origin = req.headers.get("origin");
        if (origin && normalizeAllowedOrigins(allowedOrigin).has(canonicalOrigin(origin) || "")) {
          hdrs["vary"] = "Origin";
        }
        return new Response(null, { status: 204, headers: hdrs });
      }

      let matched = matches.find((m) => m.compiled.method === method);
      let isImplicitHead = false;
      if (!matched && method === "HEAD") {
        matched = matches.find((m) => m.compiled.method === "GET" && !(m.compiled.route.sse || m.compiled.route.isStream));
        if (matched) isImplicitHead = true;
      }

      if (!matched) {
        return jsonResponse(
          405,
          { error: "MethodNotAllowed", message: `Method ${method} Not Allowed` },
          { allow: allowHeader },
        );
      }

      const route = matched.compiled.route;
      activeRoute = route;
      const isSse = Boolean(route.sse || route.isStream);
      const policy = route.auth ?? route.authPolicy ?? "public";
      const scope = createRequestScope(req.signal ?? null);

      try {
        // 1. Strict Fail-Closed CSRF on cookie-authenticated unsafe methods
        const csrf = checkCsrf(req, {
          allowedOrigin,
          cookieAuth: route.cookieAuth,
        });
        if (!csrf.ok) {
          await scope.close(true);
          return jsonResponse(403, {
            error: "Forbidden",
            code: "CsrfRejected",
            reason: csrf.reason,
          });
        }

        // 2. Auth verifier (executes BEFORE committing SSE 200 headers!)
        let principal = null;
        if (policy && policy !== "public") {
          const verifier = authVerifiers[policy];
          let authRes;
          try {
            authRes = await verifier(req, scope);
          } catch (err) {
            if (err && (err._tautFail || err._fail)) {
              const af = formatAuthFailure(route, err.error ?? "Unauthorized");
              await scope.close(true);
              return jsonResponse(af.status, { error: af.error }, null, isImplicitHead);
            }
            throw err;
          }
          if (authRes && (authRes._tautFail || authRes._fail)) {
            const af = formatAuthFailure(route, authRes.error ?? "Unauthorized");
            await scope.close(true);
            return jsonResponse(af.status, { error: af.error }, null, isImplicitHead);
          }
          if (authRes === null || authRes === undefined || authRes === false) {
            const af = formatAuthFailure(route, "Unauthorized");
            await scope.close(true);
            return jsonResponse(af.status, { error: af.error }, null, isImplicitHead);
          }
          if (typeof authRes === "object" && "ok" in authRes) {
            if (authRes.ok !== true) {
              const af = formatAuthFailure(route, authRes.error ?? "Unauthorized");
              await scope.close(true);
              return jsonResponse(af.status, { error: af.error }, null, isImplicitHead);
            }
            principal = "principal" in authRes ? authRes.principal : authRes.value;
          } else {
            principal = authRes;
          }
        }

        // 3. Validate path & query parameters (executes BEFORE committing SSE 200 headers!)
        let params = matched.params;
        if (route.decodeParams) {
          const decP = runDecoder(route.decodeParams, params);
          if (!decP.ok) {
            await scope.close(true);
            return jsonResponse(422, {
              error: "DecodeError",
              issues: decP.issues,
              errors: decP.issues,
            });
          }
          params = decP.value;
        }

        let query = parseQueryObject(url);
        if (route.decodeQuery) {
          const decQ = runDecoder(route.decodeQuery, query);
          if (!decQ.ok) {
            await scope.close(true);
            return jsonResponse(422, {
              error: "DecodeError",
              issues: decQ.issues,
              errors: decQ.issues,
            });
          }
          query = decQ.value;
        }

        // 4. Content-Type (415), streaming bounded body (413), and bounded JSON + schema decode (422)
        let body = undefined;
        const bodyDecoder = route.decodeBody || route.bodySchema || null;
        const routeMaxBody = route.maxBodyBytes ?? maxBodyBytes;
        const canHaveBody = method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";

        if (canHaveBody) {
          const ctHeader = req.headers.get("content-type") || "";
          const mediaType = parseMediaType(ctHeader);
          const isMultipart = mediaType === "multipart/form-data";

          if (route.allowMultipart && isMultipart) {
            // Streaming multipart: handler consumes `parseMultipartStream(req, ...)` directly
            body = undefined;
          } else {
            const hasContentLength = Number(req.headers.get("content-length") || "0") > 0;
            const hasTransferEncoding = Boolean(req.headers.get("transfer-encoding"));
            const expectsBody = Boolean(bodyDecoder) || hasContentLength || hasTransferEncoding || (ctHeader !== "");

            if (expectsBody) {
              const allowedCts = Array.isArray(route.contentTypes) ? route.contentTypes.map((c) => c.toLowerCase()) : null;
              const ctOk = allowedCts
                ? allowedCts.includes(mediaType)
                : isJsonMediaType(mediaType);

              if (!ctOk) {
                await scope.close(true);
                return jsonResponse(415, {
                  error: "UnsupportedMediaType",
                  message: mediaType
                    ? `Unsupported Content-Type '${mediaType}'`
                    : "Missing Content-Type header",
                });
              }

              const readRes = await readBoundedBody(req, routeMaxBody);
              if (!readRes.ok) {
                await scope.close(true);
                return jsonResponse(413, {
                  error: "PayloadTooLarge",
                  message: `Request body exceeds limit of ${routeMaxBody} bytes`,
                });
              }

              if (readRes.bytes.byteLength === 0) {
                if (bodyDecoder) {
                  await scope.close(true);
                  const issues = [{ path: [], kind: "EmptyBody", message: "Request body is required" }];
                  return jsonResponse(422, { error: "DecodeError", issues, errors: issues });
                }
                body = undefined;
              } else if (isJsonMediaType(mediaType)) {
                let parsed;
                try {
                  parsed = parseBoundedJson(readRes.bytes, { maxBytes: routeMaxBody });
                } catch (err) {
                  await scope.close(true);
                  if (err && err.tag === "PayloadTooLarge") {
                    return jsonResponse(413, {
                      error: "PayloadTooLarge",
                      message: err.message,
                    });
                  }
                  const issues = [
                    {
                      path: [],
                      kind: String(err?.tag || "InvalidJson"),
                      message: String(err?.message || "Invalid JSON body"),
                    },
                  ];
                  return jsonResponse(422, { error: "DecodeError", issues, errors: issues });
                }

                if (bodyDecoder) {
                  const decB = runDecoder(bodyDecoder, parsed);
                  if (!decB.ok) {
                    await scope.close(true);
                    return jsonResponse(422, {
                      error: "DecodeError",
                      issues: decB.issues,
                      errors: decB.issues,
                    });
                  }
                  body = decB.value;
                } else {
                  body = parsed;
                }
              } else {
                body = readRes.bytes;
              }
            }
          }
        }

        // 5. Execute route handler (for SSE, initial lookup/validation runs BEFORE 200 headers!)
        const ctx = {
          req,
          url,
          params,
          query,
          body,
          principal,
          signal: scope.signal,
          scope,
          headers: req.headers,
          cookies: parseCookies(req.headers.get("cookie") || ""),
          traceId,
        };

        let result;
        try {
          result = await route.handler(ctx);
        } catch (err) {
          if (err && err._tautFail) {
            const errPayload = err.error ?? err.message;
            const st = resolveErrorStatus(route, errPayload, 400);
            const encErr = runEncoder(route.encodeError, errPayload);
            await scope.close(true);
            return jsonResponse(st, { error: encErr }, null, isImplicitHead);
          }
          throw err;
        }

        if (result instanceof Response) {
          if (!isSse) await scope.close(false);
          if (isImplicitHead) {
            return new Response(null, { status: result.status, headers: result.headers });
          }
          return result;
        }

        if (result && result._tautFail) {
          const errPayload = result.error ?? result.message;
          const st = resolveErrorStatus(route, errPayload, 400);
          const encErr = runEncoder(route.encodeError, errPayload);
          await scope.close(true);
          return jsonResponse(st, { error: encErr }, null, isImplicitHead);
        }

        if (
          result &&
          typeof result === "object" &&
          result.ok === false &&
          Object.prototype.hasOwnProperty.call(result, "error")
        ) {
          const st = result.status ?? resolveErrorStatus(route, result.error, 400);
          const encErr = runEncoder(route.encodeError, result.error);
          await scope.close(true);
          return jsonResponse(st, { error: encErr }, null, isImplicitHead);
        }

        if (isSse) {
          // Scope ownership transfers to the SSE ReadableStream lifecycle!
          return createSseResponse(result, {
            scope,
            instanceId: result?.instanceId ?? null,
            keepAliveMs: route.keepAliveMs ?? keepAliveMs,
            encodeEvent: route.encodeEvent ?? null,
            encodeError: route.encodeError ?? null,
            onDefect,
            req,
            route,
          });
        }

        await scope.close(false);

        const okStatus = Number((route.status || route.statusMap || {}).ok ?? 200);
        if (okStatus === 204) {
          return new Response(null, { status: 204 });
        }
        const encoded = runEncoder(route.encodeResponse, result);
        return jsonResponse(okStatus, encoded, null, isImplicitHead);
      } catch (err) {
        await scope.close(true);
        throw err;
      }
    } catch (err) {
      // Opaque 500 with traceId — NEVER leak stack traces or internal details!
      try {
        onDefect?.({ traceId, error: err, req, route: activeRoute });
      } catch {
        // ignore defect callback error
      }
      return jsonResponse(
        500,
        { error: "InternalError", traceId },
        { "x-taut-trace-id": traceId },
      );
    }
  };
}

// ---------------------------------------------------------------------------
// Portable `serveHttp` (Bun `Bun.serve` + Node `node:http` Fetch Adapter)
// ---------------------------------------------------------------------------

/**
 * Starts a portable HTTP/SSE server for any Web Fetch `(req: Request) => Promise<Response>`
 * handler on Bun (`Bun.serve`) or Node (`node:http`).
 * On Cloudflare Workers / Durable Objects, invoke `handler(req)` directly.
 */
export async function serveHttp(handler, {
  port = 0,
  hostname = "127.0.0.1",
  signal = null,
  preferNodeHttp = false,
} = {}) {
  if (typeof handler !== "function") {
    throw new TypeError("serveHttp expects a Fetch handler function");
  }

  // Bun native path (skipped when `preferNodeHttp` is requested to preserve raw
  // unnormalized request targets for static path-traversal containment)
  if (!preferNodeHttp && typeof globalThis.Bun?.serve === "function") {
    const server = globalThis.Bun.serve({
      port,
      hostname,
      idleTimeout: 0,
      fetch: handler,
    });
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      server.stop(true);
    };
    if (signal) {
      if (signal.aborted) {
        await close();
      } else {
        signal.addEventListener("abort", () => {
          void close();
        }, { once: true });
      }
    }
    return {
      port: server.port,
      hostname: server.hostname || hostname,
      url: `http://${hostname}:${server.port}`,
      close,
    };
  }

  // Node `node:http` Fetch adapter (dynamically imported so Cloudflare Workers never loads `node:http`)
  const httpMod = await import("node:http");
  const server = httpMod.createServer((nodeReq, nodeRes) => {
    void (async () => {
      const ac = new AbortController();
      const triggerAbort = () => {
        if (!ac.signal.aborted) ac.abort(new Error("ClientDisconnected"));
      };
      nodeReq.on("aborted", triggerAbort);
      nodeRes.on("close", () => {
        if (!nodeRes.writableEnded) triggerAbort();
      });

      const method = (nodeReq.method || "GET").toUpperCase();
      const headers = new Headers();
      for (const [k, v] of Object.entries(nodeReq.headers)) {
        if (v === undefined) continue;
        if (Array.isArray(v)) {
          for (const item of v) headers.append(k, item);
        } else {
          headers.set(k, v);
        }
      }

      const addr = server.address();
      const boundPort = addr && typeof addr === "object" ? addr.port : port;
      const hostHeader = nodeReq.headers.host || `${hostname}:${boundPort}`;
      const fullUrl = `http://${hostHeader}${nodeReq.url || "/"}`;

      const hasBody = method !== "GET" && method !== "HEAD";
      let reqBody = undefined;
      if (hasBody) {
        reqBody = new ReadableStream({
          start(controller) {
            let ended = false;
            nodeReq.on("data", (chunk) => {
              if (ended) return;
              controller.enqueue(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
            });
            nodeReq.on("end", () => {
              if (ended) return;
              ended = true;
              try {
                controller.close();
              } catch {}
            });
            nodeReq.on("error", (err) => {
              if (ended) return;
              ended = true;
              try {
                controller.error(err);
              } catch {}
            });
            nodeReq.on("aborted", () => {
              if (ended) return;
              ended = true;
              try {
                controller.error(new Error("RequestAborted"));
              } catch {}
            });
          },
          cancel() {
            nodeReq.resume();
          },
        });
      }

      const init = {
        method,
        headers,
        signal: ac.signal,
      };
      if (reqBody !== undefined) {
        init.body = reqBody;
        init.duplex = "half";
      }

      let webRes;
      try {
        const webReq = new Request(fullUrl, init);
        if (typeof nodeReq.url === "string") {
          _RAW_REQ_TARGET.set(webReq, nodeReq.url);
        }
        webRes = await handler(webReq);
      } catch {
        if (!nodeRes.headersSent) {
          const tid = genUuid();
          nodeRes.writeHead(500, {
            "content-type": "application/json; charset=utf-8",
            "x-taut-trace-id": tid,
          });
          nodeRes.end(JSON.stringify({ error: "InternalError", traceId: tid }));
        } else {
          nodeRes.end();
        }
        return;
      }

      if (nodeRes.destroyed) {
        try {
          await webRes.body?.cancel?.("ClientDisconnected");
        } catch {}
        return;
      }

      // Copy response headers preserving multi-value Set-Cookie
      const setCookies = typeof webRes.headers.getSetCookie === "function"
        ? webRes.headers.getSetCookie()
        : [];
      webRes.headers.forEach((v, k) => {
        if (k.toLowerCase() === "set-cookie") return;
        nodeRes.setHeader(k, v);
      });
      if (setCookies.length > 0) {
        nodeRes.setHeader("set-cookie", setCookies);
      }
      nodeRes.statusCode = webRes.status;

      const isEventStream = (webRes.headers.get("content-type") || "").toLowerCase().includes("text/event-stream");
      if (isEventStream && typeof nodeRes.flushHeaders === "function") {
        nodeRes.flushHeaders();
      }

      if (!webRes.body || method === "HEAD" || webRes.status === 204) {
        nodeRes.end();
        return;
      }

      const reader = webRes.body.getReader();
      const onCloseCancel = () => {
        if (!nodeRes.writableEnded) {
          void reader.cancel("ClientDisconnected").catch(() => {});
        }
      };
      nodeRes.on("close", onCloseCancel);

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (nodeRes.destroyed || nodeRes.writableEnded) {
            await reader.cancel("ClientDisconnected").catch(() => {});
            break;
          }
          if (value && value.byteLength > 0) {
            const ok = nodeRes.write(value);
            if (!ok) {
              await new Promise((resolve) => {
                const onDrain = () => {
                  nodeRes.off("close", onDrain);
                  resolve();
                };
                nodeRes.once("drain", onDrain);
                nodeRes.once("close", onDrain);
              });
            }
          }
        }
      } catch {
        // stream aborted or closed
      } finally {
        nodeRes.off("close", onCloseCancel);
        try {
          reader.releaseLock();
        } catch {}
        if (!nodeRes.writableEnded) {
          nodeRes.end();
        }
      }
    })();
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, hostname, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = addr && typeof addr === "object" ? addr.port : port;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    await new Promise((resolve) => {
      server.close(() => resolve());
    });
  };

  if (signal) {
    if (signal.aborted) {
      await close();
    } else {
      signal.addEventListener("abort", () => {
        void close();
      }, { once: true });
    }
  }

  return {
    port: actualPort,
    hostname,
    url: `http://${hostname}:${actualPort}`,
    close,
  };
}

// ---------------------------------------------------------------------------
// Pure-`.tt` Full-Stack Server Entrypoint (`createTautHttpServer` / `serveModules`)
// Zero top-level `node:*` imports (Cloudflare Workers compatible).
// ---------------------------------------------------------------------------

const STATIC_MIME_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
});

function mimeTypeForPath(filePath) {
  const dot = filePath.lastIndexOf(".");
  if (dot < 0) return "application/octet-stream";
  const ext = filePath.slice(dot).toLowerCase();
  return STATIC_MIME_TYPES[ext] || "application/octet-stream";
}

function unwrapTautOption(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "object") {
    if (v._tag === 0 || v.tag === "None") return null;
    if (v._tag === 1 || v.tag === "Some") return v._0 ?? null;
  }
  return v;
}

function unwrapSecretText(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") {
    if (Object.hasOwn(v, "_secret")) return String(v._secret ?? "");
    if (Object.hasOwn(v, "_v")) return String(v._v ?? "");
    if (Object.hasOwn(v, "_tautSecret") && Object.hasOwn(v, "value")) return String(v.value ?? "");
  }
  return typeof v === "string" ? v : "";
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ab = TE.encode(a);
  const bb = TE.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (i < ab.length ? ab[i] : 0) ^ (i < bb.length ? bb[i] : 0);
  }
  return diff === 0;
}

function hasRawPathTraversal(rawTarget) {
  if (typeof rawTarget !== "string" || !rawTarget) return false;
  const qIdx = rawTarget.indexOf("?");
  let pathPart = qIdx >= 0 ? rawTarget.slice(0, qIdx) : rawTarget;
  const hIdx = pathPart.indexOf("#");
  if (hIdx >= 0) pathPart = pathPart.slice(0, hIdx);
  // Strip origin if `req.url` is an absolute URL
  const schemeIdx = pathPart.indexOf("://");
  if (schemeIdx >= 0) {
    const slashIdx = pathPart.indexOf("/", schemeIdx + 3);
    pathPart = slashIdx >= 0 ? pathPart.slice(slashIdx) : "/";
  }
  const low = pathPart.toLowerCase();
  if (
    pathPart.includes("\0") ||
    pathPart.includes("\\") ||
    low.includes("%00") ||
    low.includes("%5c") ||
    low.includes("%2e%2e") ||
    low.includes(".%2e") ||
    low.includes("%2e.") ||
    /(?:^|\/)\.\.(?:\/|$)/.test(pathPart)
  ) {
    return true;
  }
  try {
    const decoded = decodeURIComponent(pathPart);
    if (
      decoded.includes("\0") ||
      decoded.includes("\\") ||
      /(?:^|\/)\.\.(?:\/|$)/.test(decoded)
    ) {
      return true;
    }
  } catch {
    return true;
  }
  return false;
}

let _cachedAsyncMod = undefined;
async function loadOptionalAsyncMod() {
  if (_cachedAsyncMod !== undefined) return _cachedAsyncMod;
  try {
    _cachedAsyncMod = await import("./_taut_async.mjs");
  } catch {
    _cachedAsyncMod = null;
  }
  return _cachedAsyncMod;
}

let _cachedServicesMod = undefined;
async function loadOptionalServicesMod() {
  if (_cachedServicesMod !== undefined) return _cachedServicesMod;
  try {
    _cachedServicesMod = await import("./_taut_services.mjs");
  } catch {
    _cachedServicesMod = null;
  }
  return _cachedServicesMod;
}

function sanitizePromName(raw, suffix = "") {
  const s = String(raw ?? "").trim();
  if (!s) return suffix ? `taut_unnamed${suffix}` : "taut_unnamed";
  let out = s.replace(/[^a-zA-Z0-9_:]/g, "_");
  if (!/^[a-zA-Z_:]/.test(out)) out = "_" + out;
  if (suffix && !out.endsWith(suffix)) out += suffix;
  return out;
}

function sanitizePromLabelKey(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "label";
  if (s === "__overflow") return "taut_cardinality_overflow";
  let out = s.replace(/[^a-zA-Z0-9_]/g, "_");
  if (!/^[a-zA-Z_]/.test(out)) out = "_" + out;
  while (out.startsWith("__")) out = "taut_" + out.slice(2);
  return out || "label";
}

function escapePromLabelVal(raw) {
  return String(raw ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, "\\\"")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "");
}

function decodeMetricsLabelStr(encoded) {
  if (!encoded || typeof encoded !== "string") return [];
  const pairs = [];
  for (const part of encoded.split(",")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const unesc = (x) =>
      x
        .replace(/%5F/gi, "_")
        .replace(/%7C/gi, "|")
        .replace(/%3D/gi, "=")
        .replace(/%2C/gi, ",")
        .replace(/%25/g, "%");
    pairs.push([sanitizePromLabelKey(unesc(part.slice(0, eq))), escapePromLabelVal(unesc(part.slice(eq + 1)))]);
  }
  return pairs;
}

function formatPromLabels(pairs, extra = null) {
  const list = extra ? [...pairs.filter(([k]) => k !== extra[0]), extra] : pairs;
  if (list.length === 0) return "";
  return "{" + list.map(([k, v]) => `${k}="${v}"`).join(",") + "}";
}

function formatPromNum(v) {
  const n = Number(v);
  if (Number.isNaN(n)) return "NaN";
  if (n === Infinity) return "+Inf";
  if (n === -Infinity) return "-Inf";
  if (Object.is(n, -0) || n === 0) return "0";
  return String(n);
}

function renderOpenMetricsSnapshot(snap, format = "openmetrics") {
  const isOm = format !== "prometheus";
  const lines = [];
  const emittedTypes = new Set();

  const counters = Array.isArray(snap?.counters) ? snap.counters : [];
  for (const c of counters) {
    const base = sanitizePromName(c.name);
    const series = isOm && !base.endsWith("_total") ? `${base}_total` : base;
    const typeKey = isOm ? base.replace(/_total$/, "") : series;
    if (!emittedTypes.has(`c:${typeKey}`)) {
      emittedTypes.add(`c:${typeKey}`);
      lines.push(`# TYPE ${typeKey} counter`);
    }
    const lbls = formatPromLabels(decodeMetricsLabelStr(c.labels));
    lines.push(`${series}${lbls} ${formatPromNum(c.value)}`);
  }

  const gauges = Array.isArray(snap?.gauges) ? snap.gauges : [];
  for (const g of gauges) {
    const name = sanitizePromName(g.name);
    if (!emittedTypes.has(`g:${name}`)) {
      emittedTypes.add(`g:${name}`);
      lines.push(`# TYPE ${name} gauge`);
    }
    const lbls = formatPromLabels(decodeMetricsLabelStr(g.labels));
    lines.push(`${name}${lbls} ${formatPromNum(g.value)}`);
  }

  const histograms = Array.isArray(snap?.histograms) ? snap.histograms : [];
  for (const h of histograms) {
    const name = sanitizePromName(h.name);
    if (!emittedTypes.has(`h:${name}`)) {
      emittedTypes.add(`h:${name}`);
      lines.push(`# TYPE ${name} histogram`);
    }
    const basePairs = decodeMetricsLabelStr(h.labels);
    const bounds = Array.isArray(h.bounds) ? h.bounds : [];
    const counts = Array.isArray(h.counts) ? h.counts : [];
    let running = 0;
    for (let i = 0; i < bounds.length; i++) {
      const cnt = Number(counts[i] ?? 0);
      const val = h.cumulative ? cnt : (running += cnt);
      lines.push(`${name}_bucket${formatPromLabels(basePairs, ["le", formatPromNum(bounds[i])])} ${formatPromNum(val)}`);
    }
    const totalCount = Number(h.count ?? (h.cumulative ? (counts[counts.length - 1] ?? 0) : running));
    lines.push(`${name}_bucket${formatPromLabels(basePairs, ["le", "+Inf"])} ${formatPromNum(totalCount)}`);
    lines.push(`${name}_sum${formatPromLabels(basePairs)} ${formatPromNum(h.sum ?? 0)}`);
    lines.push(`${name}_count${formatPromLabels(basePairs)} ${formatPromNum(totalCount)}`);
  }

  const st = snap?.stats ?? { exported_count: 0, dropped_count: 0, cardinality_overflow_count: 0 };
  lines.push("# TYPE taut_metrics_exported counter");
  lines.push(`taut_metrics_exported_total ${formatPromNum(st.exported_count ?? 0)}`);
  lines.push("# TYPE taut_metrics_dropped counter");
  lines.push(`taut_metrics_dropped_total ${formatPromNum(st.dropped_count ?? 0)}`);
  lines.push("# TYPE taut_metrics_cardinality_overflow counter");
  lines.push(`taut_metrics_cardinality_overflow_total ${formatPromNum(st.cardinality_overflow_count ?? 0)}`);

  if (isOm) lines.push("# EOF");
  return lines.join("\n") + "\n";
}

function isCompilerRouteDescriptor(route) {
  return (
    route !== null &&
    typeof route === "object" &&
    typeof route.bodyMode === "string" &&
    typeof route.okStatus === "number" &&
    typeof route.handler === "function"
  );
}

function adaptCompilerRouteDescriptor(route, keepAliveMs) {
  const needsBody = route.bodyMode !== "none";
  const compilerEncodeError = typeof route.encodeError === "function" ? route.encodeError : null;
  const encodeErrorPayload = compilerEncodeError
    ? (err) => {
        const enc = compilerEncodeError(err);
        return enc && typeof enc === "object" && Object.prototype.hasOwnProperty.call(enc, "error")
          ? enc.error
          : enc;
      }
    : null;
  const adapted = {
    method: route.method,
    path: route.path,
    auth: route.auth ?? undefined,
    authPolicy: route.authPolicy ?? "public",
    cookieAuth: route.cookieAuth,
    idempotent: route.idempotent,
    statusMap: { ok: route.okStatus, ...(route.statusMap || {}) },
    sse: Boolean(route.isStream || route.sse),
    isStream: Boolean(route.isStream || route.sse),
    maxBodyBytes: route.maxBodyBytes,
    keepAliveMs: route.keepAliveMs ?? keepAliveMs,
    encodeError: encodeErrorPayload,
    _encodeCompilerError: compilerEncodeError,
    // Keep body parsing enabled for routes expecting JSON payloads without
    // double-running `route.decodeBody` (which `route.handler` executes).
    decodeBody: needsBody ? (raw) => ({ ok: true, value: raw }) : undefined,
    async handler(ctx) {
      const asyncMod = await loadOptionalAsyncMod();
      const invoke = (fiberCtx) =>
        route.handler({
          params: ctx.params,
          query: ctx.query,
          body: ctx.body,
          principal: ctx.principal,
          ctx: fiberCtx,
          scope: ctx.scope,
          signal: ctx.signal,
        });
      const res =
        asyncMod && typeof asyncMod.runAsync === "function"
          ? await asyncMod.runAsync(invoke, { signal: ctx.signal })
          : await invoke(null);

      if (res instanceof Response) return res;
      if (res && typeof res === "object" && "ok" in res) {
        if (res.ok === false) {
          const st = Number(res.status ?? 400);
          const isDecodeErr =
            res.isDecodeError === true ||
            (st === 422 &&
              res.isDecodeError !== false &&
              res.error !== null &&
              typeof res.error === "object" &&
              res.error.kind === "DecodeError");
          if (isDecodeErr) {
            const errObj = res.error ?? { kind: "DecodeError", message: "Validation failed", path: [] };
            const issues = Array.isArray(errObj) ? errObj : [errObj];
            return jsonResponse(422, { error: "DecodeError", issues, errors: issues });
          }
          return jsonResponse(st, { error: res.error });
        }
        if (res.isStream) {
          return createSseResponse(res.stream, {
            scope: ctx.scope,
            keepAliveMs: route.keepAliveMs ?? keepAliveMs,
            encodeEvent: res.encodeEvent ?? route.encodeResponse ?? null,
            encodeError: encodeErrorPayload,
            req: ctx.req,
            route,
          });
        }
        const okSt = Number(res.status ?? route.okStatus ?? 200);
        if (okSt === 204) return new Response(null, { status: 204 });
        return jsonResponse(okSt, res.value);
      }
      return res;
    },
  };
  return adapted;
}

function wrapCompilerAuthVerifier(fn) {
  if (typeof fn !== "function") return fn;
  // Already wrapped Fetch verifier (2 params `(req, scope)` or marked)
  if (fn._tautFetchVerifier) return fn;
  const isAsync = fn.constructor && fn.constructor.name === "AsyncFunction";
  const wrapped = async (req, scope) => {
    const authHdr = req.headers.get("authorization") || "";
    let token = "";
    if (/^bearer\s+/i.test(authHdr)) {
      token = authHdr.replace(/^bearer\s+/i, "").trim();
    } else if (authHdr) {
      token = authHdr.trim();
    }
    if (isAsync) {
      const asyncMod = await loadOptionalAsyncMod();
      if (asyncMod && typeof asyncMod.runAsync === "function") {
        return await asyncMod.runAsync((fiberCtx) => fn(fiberCtx, token), { signal: scope?.signal });
      }
      return await fn(null, token);
    }
    return fn(token);
  };
  wrapped._tautFetchVerifier = true;
  return wrapped;
}

// Explicit preferences override '*'. Identity is acceptable by default, but
// without an explicit q value it is the fallback after supported encodings.
function staticEncodings(header) {
  const weights = new Map();
  for (const item of (header || "").toLowerCase().split(",")) {
    const [name, ...params] = item.trim().split(/\s*;\s*/);
    const q = params.length === 1 && /^q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.exec(params[0]);
    weights.set(name, !params.length ? 1 : q ? Number(q[1]) : 0);
  }
  const weight = name => weights.get(name) ?? (name === "identity"
    ? weights.get("*") === 0 ? 0 : 0.0001
    : weights.get("*") ?? 0);
  return ["br", "gzip", "identity"].filter(k => weight(k) > 0).sort((a, b) => weight(b) - weight(a));
}

/**
 * Creates a full-stack Taut Fetch HTTP/SSE handler mounting compiled
 * `__tautHttpRoutes` / `__tautSseRoutes` alongside path-contained static file
 * serving, SPA fallback, `/healthz`, fail-closed bearer-authenticated `/metrics`,
 * in-flight tracking for graceful drain, and optional non-blocking OTLP flush.
 */
export function createTautHttpServer({
  routes = [],
  authVerifiers = {},
  allowedOrigin = null,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  keepAliveMs = DEFAULT_KEEP_ALIVE_MS,
  onDefect = null,
  staticDir = null,
  baseDir = null,
  spaFallback = null,
  healthPath = "/healthz",
  metricsPath = null,
  metricsBearerToken = null,
  otlpEndpoint = null,
  otlpServiceName = null,
  gracefulShutdownMs = 5000,
} = {}) {
  const adaptedRoutes = routes.map((r) =>
    isCompilerRouteDescriptor(r) ? adaptCompilerRouteDescriptor(r, keepAliveMs) : r,
  );
  const apiHandler = createHttpHandler({
    routes: adaptedRoutes,
    authVerifiers,
    allowedOrigin,
    maxBodyBytes,
    keepAliveMs,
    onDefect,
  });

  const normHealthPath = typeof healthPath === "string" && healthPath.trim() ? healthPath.trim() : null;
  const normMetricsPath = typeof metricsPath === "string" && metricsPath.trim() ? metricsPath.trim() : null;
  const expectedMetricsToken = unwrapSecretText(metricsBearerToken).trim();
  const normStaticDir = typeof staticDir === "string" && staticDir.trim() ? staticDir.trim() : null;
  const normSpaFallback = typeof spaFallback === "string" && spaFallback.trim() ? spaFallback.trim() : null;
  const normOtlpEndpoint = typeof otlpEndpoint === "string" && otlpEndpoint.trim() ? otlpEndpoint.trim() : null;
  const normOtlpService =
    typeof otlpServiceName === "string" && otlpServiceName.trim() ? otlpServiceName.trim() : "taut-server";

  let staticRootPromise = null;
  let fsModsPromise = null;

  function loadFsMods() {
    if (!fsModsPromise) {
      fsModsPromise = Promise.all([import("node:fs/promises"), import("node:path")]).then(
        ([fsMod, pathMod]) => ({ fs: fsMod, path: pathMod }),
      );
    }
    return fsModsPromise;
  }

  function resolveStaticRoot() {
    if (!normStaticDir) return Promise.resolve(null);
    if (!staticRootPromise) {
      staticRootPromise = loadFsMods().then(async ({ fs, path }) => {
        const target = baseDir && !path.isAbsolute(normStaticDir)
          ? path.resolve(baseDir, normStaticDir)
          : path.resolve(normStaticDir);
        return await fs.realpath(target);
      });
    }
    return staticRootPromise;
  }

  // Bounded cache for validators. Atomic replacement changes the inode.
  const staticHashes = new Map();
  async function staticDigest(file, st) {
    const key = [st.dev, st.ino, st.ctimeMs, st.mtimeMs, st.size, file].join("/");
    if (!staticHashes.has(key)) {
      const { createHash } = await import("node:crypto");
      const { createReadStream } = await import("node:fs");
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(file)) hash.update(chunk);
      if (staticHashes.size >= 512) staticHashes.delete(staticHashes.keys().next().value);
      staticHashes.set(key, hash.digest("hex"));
    }
    return staticHashes.get(key);
  }

  async function tryServeContainedFile(staticRoot, relPath, req) {
    const { fs, path } = await loadFsMods();
    const cleaned = String(relPath || "").replace(/^\/+/, "");
    const cand = path.resolve(staticRoot, cleaned || "index.html");
    if (cand !== staticRoot && !cand.startsWith(staticRoot + path.sep)) {
      return { status: "forbidden" };
    }
    let realPath;
    try {
      realPath = await fs.realpath(cand);
    } catch {
      return { status: "not_found" };
    }
    if (realPath !== staticRoot && !realPath.startsWith(staticRoot + path.sep)) {
      return { status: "forbidden" };
    }
    let st;
    try {
      st = await fs.stat(realPath);
    } catch {
      return { status: "not_found" };
    }
    if (st.isDirectory()) {
      const idxPath = path.join(realPath, "index.html");
      let realIdx;
      try {
        realIdx = await fs.realpath(idxPath);
      } catch {
        return { status: "not_found" };
      }
      if (realIdx !== staticRoot && !realIdx.startsWith(staticRoot + path.sep)) {
        return { status: "forbidden" };
      }
      try {
        st = await fs.stat(realIdx);
      } catch {
        return { status: "not_found" };
      }
      if (!st.isFile()) return { status: "not_found" };
      realPath = realIdx;
    } else if (!st.isFile()) {
      return { status: "not_found" };
    }
    // Ignore Range and return the entire negotiated representation. Sidecars
    // are keyed by the exact source, so old builds can never shadow new bytes.
    const digest = await staticDigest(realPath, st);
    let encoding, etag;
    const type = mimeTypeForPath(realPath);
    for (const name of staticEncodings(req.headers.get("accept-encoding"))) {
      if (name === "identity") {
        encoding = name;
        etag = digest;
        break;
      }
      if (!/\.(?:m?js|html|css)$/i.test(realPath)) continue;
      const variant = realPath + "." + digest + (name === "br" ? ".br" : ".gz");
      try {
        const vs = await fs.lstat(variant);
        if (!vs.isFile() || vs.size >= st.size || await fs.realpath(variant) !== variant) continue;
        etag = await staticDigest(variant, vs);
        realPath = variant;
        st = vs;
        encoding = name;
        break;
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
    }
    const headers = new Headers({
      "content-type": type,
      "x-content-type-options": "nosniff",
      "vary": "Accept-Encoding",
      "cache-control": "no-cache",
    });
    if (!encoding) return { status: "ok", response: new Response(null, { status: 406, headers }) };
    if (encoding !== "identity") headers.set("content-encoding", encoding);
    headers.set("content-length", String(st.size));
    const tag = '"' + encoding + '-' + etag + '"';
    headers.set("etag", tag);
    const fresh = req.headers.get("if-none-match")?.split(",").some(s =>
      s.trim() === "*" || s.trim().replace(/^W\//, "") === tag);
    return {
      status: "ok",
      response: new Response(fresh || req.method === "HEAD" ? null : await fs.readFile(realPath),
        { status: fresh ? 304 : 200, headers }),
    };
  }

  let draining = false;
  let inFlight = 0;
  const drainWaiters = [];

  function notifyDrained() {
    if (inFlight === 0) {
      while (drainWaiters.length > 0) {
        drainWaiters.pop()();
      }
    }
  }

  async function tautServerFetch(req) {
    const method = String(req.method || "GET").toUpperCase();
    const rawTarget = _RAW_REQ_TARGET.get(req) ?? req.url;

    let url;
    try {
      url = new URL(req.url, "http://localhost");
    } catch {
      return jsonResponse(400, { error: "BadRequest", message: "Invalid URL" });
    }

    // 1. Health endpoint (works even while draining, reporting 503 when draining)
    if (normHealthPath && url.pathname === normHealthPath && (method === "GET" || method === "HEAD")) {
      if (draining) {
        return jsonResponse(503, { ok: false, status: "draining" }, { "cache-control": "no-store" }, method === "HEAD");
      }
      return jsonResponse(200, { ok: true }, { "cache-control": "no-store" }, method === "HEAD");
    }

    // 2. Fail-closed bearer-authenticated OpenMetrics/Prometheus `/metrics` endpoint
    if (normMetricsPath && url.pathname === normMetricsPath && (method === "GET" || method === "HEAD")) {
      if (!expectedMetricsToken) {
        return jsonResponse(
          401,
          { error: "Unauthorized", message: "Metrics endpoint requires a configured bearer token" },
          { "www-authenticate": "Bearer", "cache-control": "no-store" },
          method === "HEAD",
        );
      }
      const authHdr = req.headers.get("authorization") || "";
      const match = /^Bearer\s+(.+)$/i.exec(authHdr.trim());
      const provided = match ? match[1].trim() : "";
      if (!provided || !timingSafeEqualStr(provided, expectedMetricsToken)) {
        return jsonResponse(
          401,
          { error: "Unauthorized", message: "Invalid or missing bearer token" },
          { "www-authenticate": "Bearer", "cache-control": "no-store" },
          method === "HEAD",
        );
      }
      let snap = null;
      const services = await loadOptionalServicesMod();
      if (services && typeof services.live_metrics_get_stats === "function" && typeof services.metrics_take_last_snapshot === "function") {
        const st = services.live_metrics_get_stats();
        snap = services.metrics_take_last_snapshot(st);
      }
      const accept = String(req.headers.get("accept") || "").toLowerCase();
      const format = accept.includes("text/plain") && !accept.includes("application/openmetrics-text")
        ? "prometheus"
        : "openmetrics";
      const bodyText = renderOpenMetricsSnapshot(snap, format);
      const ct = format === "prometheus"
        ? "text/plain; version=0.0.4; charset=utf-8"
        : "application/openmetrics-text; version=1.0.0; charset=utf-8";
      return new Response(method === "HEAD" ? null : bodyText, {
        status: 200,
        headers: {
          "content-type": ct,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    }

    if (draining) {
      return jsonResponse(503, { error: "ServiceUnavailable", message: "Server is shutting down" });
    }

    // Reject path traversal sequences early before static or SPA fallback
    if (hasRawPathTraversal(rawTarget) || hasRawPathTraversal(req.url)) {
      return jsonResponse(403, { error: "Forbidden", message: "Path traversal blocked" });
    }

    inFlight += 1;
    try {
      // 3. Try mounted API/SSE routes first (only fall back to static/SPA when NO route matched!)
      const apiRes = await apiHandler(req);
      if (!_UNMATCHED_404_RESPONSES.has(apiRes) || !normStaticDir || (method !== "GET" && method !== "HEAD")) {
        return apiRes;
      }

      // 4. Path-contained static file serving
      let staticRoot;
      try {
        staticRoot = await resolveStaticRoot();
      } catch {
        return apiRes;
      }
      if (!staticRoot) return apiRes;

      let decodedPathname;
      try {
        decodedPathname = decodeURIComponent(url.pathname);
      } catch {
        return jsonResponse(400, { error: "BadRequest", message: "Malformed percent-encoding" });
      }
      if (decodedPathname.includes("\0") || decodedPathname.includes("\\")) {
        return jsonResponse(403, { error: "Forbidden", message: "Path traversal blocked" });
      }
      const segs = decodedPathname.split("/");
      for (const seg of segs) {
        if (seg === "..") {
          return jsonResponse(403, { error: "Forbidden", message: "Path traversal blocked" });
        }
      }

      const fileRes = await tryServeContainedFile(staticRoot, decodedPathname, req);
      if (fileRes.status === "ok") return fileRes.response;
      if (fileRes.status === "forbidden") {
        return jsonResponse(403, { error: "Forbidden", message: "Path traversal blocked" });
      }

      // 5. Optional SPA fallback for non-`/api/` GET/HEAD requests
      const isApiPath = url.pathname === "/api" || url.pathname.startsWith("/api/");
      if (normSpaFallback && !isApiPath) {
        const fbRes = await tryServeContainedFile(staticRoot, normSpaFallback, req);
        if (fbRes.status === "ok") return fbRes.response;
        if (fbRes.status === "forbidden") {
          return jsonResponse(403, { error: "Forbidden", message: "Path traversal blocked" });
        }
      }

      return apiRes;
    } finally {
      inFlight = Math.max(0, inFlight - 1);
      notifyDrained();
    }
  }

  tautServerFetch.drain = async (timeoutMs = gracefulShutdownMs) => {
    draining = true;
    if (inFlight > 0) {
      const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 0;
      await new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          if (timer) clearTimeout(timer);
          resolve();
        };
        drainWaiters.push(finish);
        let timer = null;
        if (limit > 0) {
          timer = setTimeout(finish, limit);
          if (typeof timer === "object" && typeof timer.unref === "function") timer.unref();
        } else {
          finish();
        }
      });
    }
  };

  tautServerFetch.flushOtlp = async (timeoutMs = 2000) => {
    const budget = Math.min(Math.max(100, Number(timeoutMs) || 2000), 5000);
    try {
      const services = await loadOptionalServicesMod();
      if (services && typeof services.flushTelemetryAsync === "function") {
        await services.flushTelemetryAsync(budget);
      }
    } catch {
      // swallow telemetry flush errors on shutdown
    }
    if (!normOtlpEndpoint || typeof globalThis.fetch !== "function") return;
    const base = normOtlpEndpoint.replace(/\/+$/, "");
    const targetUrl = base.endsWith("/v1/logs") || base.endsWith("/v1/traces") ? base : `${base}/v1/logs`;
    const nowNs = (BigInt(Date.now()) * 1000000n).toString();
    const payload = {
      resourceLogs: [
        {
          resource: {
            attributes: [{ key: "service.name", value: { stringValue: normOtlpService } }],
          },
          scopeLogs: [
            {
              scope: { name: "taut.http_server", version: "1.0.0" },
              logRecords: [
                {
                  timeUnixNano: nowNs,
                  severityNumber: 9,
                  severityText: "INFO",
                  body: { stringValue: "taut_http_server_shutdown_flush" },
                },
              ],
            },
          ],
        },
      ],
    };
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), budget);
    if (typeof t === "object" && typeof t.unref === "function") t.unref();
    try {
      await globalThis.fetch(targetUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: ac.signal,
      });
    } catch {
      // Non-blocking best-effort flush: swallow network/timeout errors
    } finally {
      clearTimeout(t);
    }
  };

  return tautServerFetch;
}

// Keep the public GET extension separate from generated JSON RPC contracts.
// Header checks run before Headers normalizes whitespace or joins duplicates.
function textResponse(value) {
  const { status, headers, body } = value;
  if (!Number.isInteger(status) || status < 200 || status > 599 ||
      !Array.isArray(headers) || typeof body !== "string") {
    throw new Error("Invalid TextResponse");
  }
  const out = new Headers();
  for (const { name, value } of headers) {
    if (typeof name !== "string" || !name || /[^!#$%&'*+.^_`|~0-9A-Za-z-]/.test(name) ||
        typeof value !== "string" || /[^\t\x20-\x7e]/.test(value) ||
        /^(connection|content-length|keep-alive|proxy-connection|te|trailer|transfer-encoding|upgrade)$/i.test(name) ||
        out.has(name)) throw new Error("Invalid TextResponse header");
    out.set(name, value);
  }
  const empty = status === 204 || status === 205 || status === 304;
  if (empty && body !== "") throw new Error("Unexpected response body");
  return new Response(empty ? null : body, { status, headers: out });
}

function getRouteFromModule(mod, spec) {
  const { path, handler, tag, view_name } = spec;
  if (typeof path !== "string" || !path.startsWith("/") || /[?#\\\s]/.test(path) ||
      !["Page", "Raw"].includes(tag) || typeof handler !== "string" ||
      !Object.hasOwn(mod, handler) || typeof mod[handler] !== "function" ||
      handler.startsWith("_") || handler === "taut_get_routes") {
    throw new Error("Invalid Std.HttpServer.GetRoute");
  }
  const run = mod[handler];
  let render;
  if (tag === "Page") {
    const views = mod.__tautSsrMeta?.views;
    if (typeof view_name !== "string" || !views || !Object.hasOwn(views, view_name) ||
        !Object.hasOwn(mod, views[view_name].ssrFn) ||
        typeof (render = mod[views[view_name].ssrFn]) !== "function") {
      throw new Error("Missing SSR view for " + path);
    }
  }
  const field = ([name, value]) => ({ name, value });
  return {
    method: "GET", path,
    async handler({ url, params }) {
      const result = await run({
        path: url.pathname,
        params: Object.entries(params).map(field),
        query: Array.from(url.searchParams, field),
      });
      if (result?.ok !== true) throw new Error("GET handler failed");
      if (!render) return textResponse(result.value);
      return new Response(render(result.value), {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  };
}

/**
 * Dynamically imports compiled Taut route modules relative to `baseDir` (with
 * strict `realpath` path containment), mounts `__tautHttpRoutes`, optional
 * `__tautSseRoutes`, and `__tautAuthVerifiers` onto `createTautHttpServer`,
 * and starts listening on Bun (`Bun.serve`) or Node (`node:http`).
 */
export async function serveModules(baseDir, routeModules = [], opts = {}) {
  if (typeof baseDir !== "string" || !baseDir.trim()) {
    throw new Error("serveModules requires a non-empty base_dir");
  }
  const [fsMod, pathMod, urlMod] = await Promise.all([
    import("node:fs/promises"),
    import("node:path"),
    import("node:url"),
  ]);

  const baseReal = await fsMod.realpath(pathMod.resolve(baseDir));
  const collectedRoutes = [];
  const publicGets = [];
  const collectedVerifiers = {};

  for (const rawSpec of Array.isArray(routeModules) ? routeModules : []) {
    const spec = typeof rawSpec === "string" ? rawSpec.trim() : "";
    if (!spec || spec.includes("\0")) {
      throw new Error(`Invalid route module specifier: '${String(rawSpec)}'`);
    }
    let cand = pathMod.resolve(baseReal, spec);
    if (cand !== baseReal && !cand.startsWith(baseReal + pathMod.sep)) {
      throw new Error(`Route module '${spec}' escapes base_dir`);
    }
    let realMod;
    try {
      realMod = await fsMod.realpath(cand);
    } catch {
      if (!spec.endsWith(".mjs") && !spec.endsWith(".js")) {
        const alt = pathMod.resolve(baseReal, `${spec}.mjs`);
        if (alt !== baseReal && !alt.startsWith(baseReal + pathMod.sep)) {
          throw new Error(`Route module '${spec}' escapes base_dir`);
        }
        realMod = await fsMod.realpath(alt);
      } else {
        throw new Error(`Route module not found: '${spec}'`);
      }
    }
    if (realMod !== baseReal && !realMod.startsWith(baseReal + pathMod.sep)) {
      throw new Error(`Route module '${spec}' resolves outside base_dir`);
    }

    const mod = await import(urlMod.pathToFileURL(realMod).href);
    if (Object.hasOwn(mod, "taut_get_routes")) {
      const routes = await mod.taut_get_routes();
      if (routes?.ok !== true || !Array.isArray(routes.value)) {
        throw new Error("Expected taut_get_routes() to return Array(Std.HttpServer.GetRoute)");
      }
      for (const route of routes.value) publicGets.push(getRouteFromModule(mod, route));
    }
    if (Array.isArray(mod.__tautHttpRoutes)) {
      for (const r of mod.__tautHttpRoutes) collectedRoutes.push(r);
    }
    if (Array.isArray(mod.__tautSseRoutes)) {
      for (const r of mod.__tautSseRoutes) {
        collectedRoutes.push({ ...r, sse: true, isStream: true });
      }
    }
    if (mod.__tautAuthVerifiers && typeof mod.__tautAuthVerifiers === "object") {
      for (const [k, fn] of Object.entries(mod.__tautAuthVerifiers)) {
        if (typeof fn === "function") {
          collectedVerifiers[k] = wrapCompilerAuthVerifier(fn);
        }
      }
    }
  }

  // A public GET must never shadow an existing authenticated route.
  for (const route of publicGets) {
    const { segs } = compileRoute(route);
    for (const existing of collectedRoutes) {
      const other = compileRoute(existing);
      if (other.method === "GET" && segs.length === other.segs.length &&
          segs.every((seg, i) => seg.dynamic || other.segs[i].dynamic || seg.value === other.segs[i].value)) {
        throw new Error("Overlapping GET routes: " + route.path + " and " + other.path);
      }
    }
    collectedRoutes.push(route);
  }

  const hostname = opts.hostname ?? "127.0.0.1";
  const port = Number(opts.port ?? 0);
  const allowedOrigin = opts.allowed_origin ?? opts.allowedOrigin ?? null;
  const maxBodyBytes = Number(opts.max_body_bytes ?? opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
  const keepAliveMs = Number(opts.keep_alive_ms ?? opts.keepAliveMs ?? DEFAULT_KEEP_ALIVE_MS);
  const staticDir = unwrapTautOption(opts.static_dir ?? opts.staticDir);
  const spaFallback = unwrapTautOption(opts.spa_fallback ?? opts.spaFallback);
  const healthPath = unwrapTautOption(opts.health_path ?? opts.healthPath);
  const metricsPath = unwrapTautOption(opts.metrics_path ?? opts.metricsPath);
  const metricsBearerToken = unwrapTautOption(opts.metrics_bearer_token ?? opts.metricsBearerToken);
  const otlpEndpoint = unwrapTautOption(opts.otlp_endpoint ?? opts.otlpEndpoint);
  const otlpServiceName = unwrapTautOption(opts.otlp_service_name ?? opts.otlpServiceName);
  const gracefulShutdownMs = Number(opts.graceful_shutdown_ms ?? opts.gracefulShutdownMs ?? 5000);
  const installSignals = Boolean(opts.install_signal_handlers ?? opts.installSignalHandlers ?? false);

  const handler = createTautHttpServer({
    routes: collectedRoutes,
    authVerifiers: collectedVerifiers,
    allowedOrigin,
    maxBodyBytes,
    keepAliveMs,
    staticDir,
    baseDir: baseReal,
    spaFallback,
    healthPath,
    metricsPath,
    metricsBearerToken,
    otlpEndpoint,
    otlpServiceName,
    gracefulShutdownMs,
  });

  const running = await serveHttp(handler, {
    port,
    hostname,
    preferNodeHttp: Boolean(staticDir),
  });
  let closed = false;
  let uninstallSignals = null;

  const close = async () => {
    if (closed) return;
    closed = true;
    if (uninstallSignals) {
      uninstallSignals();
      uninstallSignals = null;
    }
    try {
      await handler.drain(gracefulShutdownMs);
    } catch {
      // ignore drain error
    }
    try {
      await running.close();
    } finally {
      await handler.flushOtlp(Math.min(gracefulShutdownMs || 2000, 3000));
    }
  };

  if (installSignals && typeof globalThis.process?.on === "function") {
    const onSig = () => {
      void close();
    };
    globalThis.process.on("SIGINT", onSig);
    globalThis.process.on("SIGTERM", onSig);
    uninstallSignals = () => {
      globalThis.process.off?.("SIGINT", onSig);
      globalThis.process.off?.("SIGTERM", onSig);
    };
  }

  return {
    port: running.port,
    hostname: running.hostname,
    url: running.url,
    close,
  };
}

let _nextRunningServerId = 1;
const _runningServers = new Map();

/**
 * Pure-`.tt` FFI entrypoint backing `Std.HttpServer.serve_modules`.
 */
export async function serve_modules_raw(baseDir, routeModules, opts) {
  try {
    const srv = await serveModules(baseDir, routeModules, opts || {});
    const id = _nextRunningServerId++;
    _runningServers.set(id, srv);
    return {
      ok: true,
      handle_id: id,
      port: srv.port,
      url: srv.url,
      err_msg: "",
    };
  } catch (err) {
    return {
      ok: false,
      handle_id: 0,
      port: 0,
      url: "",
      err_msg: String(err?.message ?? err ?? "serve_modules failed"),
    };
  }
}

/**
 * Pure-`.tt` FFI entrypoint backing `Std.HttpServer.close` / `close_server`.
 */
export async function close_running_server_raw(handleId) {
  const srv = _runningServers.get(handleId);
  if (!srv) return;
  _runningServers.delete(handleId);
  await srv.close();
}
