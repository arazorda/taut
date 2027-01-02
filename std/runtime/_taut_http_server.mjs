// Fetch-standard HTTP and SSE server behind `Std.HttpServer` (SPEC v3.4 §C.4, RFC-0001 §8.3). Handlers are
// `(req: Request) => Promise<Response>`, so they also run on Workers: `node:*` is imported only when it is used.

import { TautDefect, escapeScriptText, parseBoundedJson, rpcJsonStringify } from "./_taut_rpc.mjs";

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const DEFAULT_MAX_BODY_BYTES = 1048576;
const DEFAULT_KEEP_ALIVE_MS = 25000;
const TEXT_ENCODER = new TextEncoder();

// Units that a compiled program contains only when it needs them.
let _asyncUnit;
let _servicesUnit;
const loadAsyncUnit = () => (_asyncUnit ??= import("./_taut_async.mjs").catch(() => null));
const loadServicesUnit = () => (_servicesUnit ??= import("./_taut_services.mjs").catch(() => null));

function jsonResponse(status, body, headers) {
  return new Response(rpcJsonStringify(body) ?? "null", {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

const withoutBody = (response) => new Response(null, response);

/** Thrown by a request step to answer with an error response. */
class HttpReject extends Error {
  constructor(status, body) {
    super(`HTTP ${status}`);
    this.response = jsonResponse(status, body);
  }
}

const decodeReject = (issues) => new HttpReject(422, { error: "DecodeError", issues, errors: issues });

// ---------------------------------------------------------------------------
// CSRF
// ---------------------------------------------------------------------------

/** The origin as the browser writes it. The names of this machine count as one host: a server prints one and people open another. */
function canonicalOrigin(raw) {
  try {
    const url = new URL(raw.trim());
    if (url.hostname === "127.0.0.1" || url.hostname === "[::1]") url.hostname = "localhost";
    return url.origin === "null" ? null : url.origin;
  } catch {
    return null;
  }
}

/**
 * Fails closed for cookie-authenticated unsafe methods: `Origin` must equal an allowed origin, and without `Origin`
 * the browser must have said `Sec-Fetch-Site: same-origin`.
 */
export function checkCsrf(req, { allowedOrigin, cookieAuth } = {}) {
  if (!UNSAFE_METHODS.has(req.method.toUpperCase())) return { ok: true, reason: "SafeMethod" };
  if (!(cookieAuth ?? Boolean(req.headers.get("cookie")))) return { ok: true, reason: "NotCookieAuth" };
  const allowed = [allowedOrigin ?? []].flat().map(canonicalOrigin).filter(Boolean);
  if (allowed.length === 0) return { ok: false, reason: "NoAllowedOriginConfigured" };

  const origin = req.headers.get("origin");
  if (origin === null) {
    const isSameOrigin = req.headers.get("sec-fetch-site")?.toLowerCase() === "same-origin";
    return isSameOrigin ? { ok: true, reason: "SecFetchSameOrigin" } : { ok: false, reason: "MissingOrigin" };
  }
  // Sandboxed frames and `data:` redirects send "null".
  if (origin === "" || origin.toLowerCase() === "null") return { ok: false, reason: "OriginNull" };
  return allowed.includes(canonicalOrigin(origin)) ? { ok: true, reason: "OriginMatched" } : { ok: false, reason: "OriginMismatch" };
}

// ---------------------------------------------------------------------------
// Request scope
// ---------------------------------------------------------------------------

/** Runs finalizers in reverse order when the request ends: `onExit` always, `onAbort` only after an abort. */
function createRequestScope(parentSignal) {
  const aborter = new AbortController();
  const { signal } = aborter;
  const finalizers = [];
  let closed = false;

  const abort = (reason = new Error("ScopeAborted")) => aborter.abort(reason);
  const onParentAbort = () => abort(parentSignal.reason);
  // A failing finalizer must not keep the others from running.
  const run = async (fn) => {
    try {
      await fn(signal.reason ?? null);
    } catch {}
  };
  const register = (fn, always) => {
    if (!closed) finalizers.push({ fn, always });
    else if (always || signal.aborted) void run(fn);
  };

  if (parentSignal?.aborted) onParentAbort();
  else parentSignal?.addEventListener("abort", onParentAbort, { once: true });

  return {
    signal,
    get aborted() {
      return signal.aborted;
    },
    get closed() {
      return closed;
    },
    onAbort: (fn) => register(fn, false),
    onExit: (fn) => register(fn, true),
    abort,
    async close(isAbort = signal.aborted) {
      if (closed) return;
      closed = true;
      if (isAbort) abort(new Error("ScopeClosedAbort"));
      parentSignal?.removeEventListener("abort", onParentAbort);
      for (const { fn, always } of finalizers.reverse()) if (always || isAbort) await run(fn);
    },
  };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

function splitPath(path) {
  const inner = path.replace(/^\/|\/$/g, "");
  return inner === "" ? [] : inner.split("/");
}

// A last segment `*` stands for any number of segments.
const isRest = (segs) => segs.at(-1)?.text === "*";

function parseRoutePath(path) {
  const names = new Set();
  return splitPath(path).map((text) => {
    if (!/^\{.+\}$/.test(text)) return { dynamic: false, text };
    const name = text.slice(1, -1);
    if (names.has(name)) throw new Error(`DuplicatePathParam: {${name}} in route ${path}`);
    names.add(name);
    return { dynamic: true, name };
  });
}

// A codec is a function, or a schema with `_decode` / `_encode`.
const codecFn = (codec, method) => (typeof codec === "function" ? codec : codec?.[method]?.bind(codec));
const identity = (value) => value;

// An element of `__tautHttpRoutes`: its handler decodes the input and encodes the result itself.
const isCompiledRoute = (route) => typeof route?.bodyMode === "string" && typeof route.okStatus === "number";

/** Turns a compiled or hand-written route descriptor into the one shape the dispatcher works with. */
function prepareRoute(route, defaults) {
  const isCompiled = isCompiledRoute(route);
  const statusMap = route.status ?? route.statusMap ?? {};
  const segs = parseRoutePath(route.path);
  const decodeBody = isCompiled ? undefined : codecFn(route.decodeBody ?? route.bodySchema, "_decode");
  return {
    source: route,
    method: route.method.toUpperCase(),
    path: route.path,
    segs,
    // Of two routes matching a path, the one with static segments further left is more specific.
    specificity: segs.map((seg) => (seg.dynamic ? "0" : "1")).join(""),
    policy: route.auth ?? route.authPolicy ?? "public",
    cookieAuth: route.cookieAuth,
    statusMap,
    okStatus: Number(statusMap.ok ?? 200),
    isSse: Boolean(route.sse || route.isStream),
    keepAliveMs: route.keepAliveMs ?? defaults.keepAliveMs,
    maxBodyBytes: route.maxBodyBytes ?? defaults.maxBodyBytes,
    allowMultipart: route.allowMultipart,
    contentTypes: route.contentTypes?.map((type) => type.toLowerCase()),
    needsBody: isCompiled ? route.bodyMode !== "none" : Boolean(decodeBody),
    decodeParams: isCompiled ? undefined : codecFn(route.decodeParams, "_decode"),
    decodeQuery: isCompiled ? undefined : codecFn(route.decodeQuery, "_decode"),
    decodeBody,
    encodeResponse: codecFn(route.encodeResponse, "_encode") ?? identity,
    encodeError: isCompiled ? (err) => route.encodeError(err).error : (codecFn(route.encodeError, "_encode") ?? identity),
    respond: isCompiled ? respondCompiled : respondWithHandler,
  };
}

// ---------------------------------------------------------------------------
// Request decoding
// ---------------------------------------------------------------------------

function decodeInput(decoder, raw) {
  if (!decoder) return raw;
  let result;
  try {
    result = decoder(raw);
  } catch (err) {
    throw decodeReject([thrownIssue(err, "DecodeError", "Decode error")]);
  }
  if (result === null || typeof result !== "object" || !("ok" in result)) return result;
  if (result.ok === true) return result.value;
  const reported = result.errors ?? result.issues ?? [];
  throw decodeReject((reported.length > 0 ? reported : [result]).map(({ path, kind, code, message }) => ({
    path: Array.isArray(path) ? path.map(String) : path ? path.split(".") : [],
    kind: kind || code || "DecodeError",
    message: message || "Validation failed",
  })));
}

const thrownIssue = (err, kind, message) => ({ path: [], kind: String(err?.tag || kind), message: String(err?.message || message) });

function decodePathParams(segs, actual) {
  try {
    return Object.fromEntries(segs.flatMap((seg, i) => (seg.dynamic ? [[seg.name, decodeURIComponent(actual[i])]] : [])));
  } catch {
    throw new HttpReject(400, { error: "BadRequest", message: "Malformed percent-encoding in path" });
  }
}

function parseQuery(searchParams) {
  const out = {};
  for (const [key, value] of searchParams) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    if (!Object.hasOwn(out, key)) out[key] = value;
    else if (Array.isArray(out[key])) out[key].push(value);
    else out[key] = [out[key], value];
  }
  return out;
}

/** Reads `name<separator>value` lines, as in cookies and part headers. */
function parsePairs(lines, separator, normalizeName = identity) {
  const pairs = lines.map((line) => {
    const at = line.indexOf(separator);
    return [normalizeName(line.slice(0, Math.max(0, at)).trim()), line.slice(at + 1).trim()];
  });
  return Object.fromEntries(pairs.filter(([name]) => name && !FORBIDDEN_KEYS.has(name)));
}

const mediaTypeOf = (contentType) => contentType.split(";")[0].trim().toLowerCase();

/** Concatenates a stream, or cancels it and returns null as soon as it exceeds `maxBytes`. */
async function readAll(stream, maxBytes = Infinity) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > maxBytes) return null;
    chunks.push(chunk);
  }
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function readRequestBody(req, route) {
  if (!UNSAFE_METHODS.has(route.method)) return undefined;
  const contentType = req.headers.get("content-type") ?? "";
  const mediaType = mediaTypeOf(contentType);
  if (route.allowMultipart && mediaType === "multipart/form-data") return undefined; // the handler streams it
  const contentLength = Number(req.headers.get("content-length"));
  if (!route.needsBody && !contentType && !(contentLength > 0) && !req.headers.has("transfer-encoding")) return undefined;

  const isJson = /^application\/(?:json|.*\+json)$/.test(mediaType);
  if (!(route.contentTypes?.includes(mediaType) ?? isJson)) {
    const message = mediaType ? `Unsupported Content-Type '${mediaType}'` : "Missing Content-Type header";
    throw new HttpReject(415, { error: "UnsupportedMediaType", message });
  }

  const { maxBodyBytes } = route;
  const isTooLarge = contentLength > maxBodyBytes;
  if (isTooLarge) await req.body?.cancel();
  const bytes = isTooLarge ? null : await readAll(req.body ?? [], maxBodyBytes);
  if (!bytes) {
    throw new HttpReject(413, { error: "PayloadTooLarge", message: `Request body exceeds limit of ${maxBodyBytes} bytes` });
  }
  if (bytes.byteLength === 0) {
    if (route.needsBody) throw decodeReject([{ path: [], kind: "EmptyBody", message: "Request body is required" }]);
    return undefined;
  }
  if (!isJson) return bytes;
  let json;
  try {
    json = parseBoundedJson(bytes, { maxBytes: maxBodyBytes });
  } catch (err) {
    throw decodeReject([thrownIssue(err, "InvalidJson", "Invalid JSON body")]);
  }
  return decodeInput(route.decodeBody, json);
}

// ---------------------------------------------------------------------------
// Declared failures
// ---------------------------------------------------------------------------

// The status declared for an error such as `Api.AuthError.Expired`: the variant wins over its type, and both win over
// the bare variant name, which another error type may share.
function declaredStatus(statusMap, err) {
  const fields = ["kind", "_kind", "tag", "_tag", "message", "error", "name"];
  const names = (typeof err === "string" ? [err] : fields.map((field) => err?.[field])).filter((n) => typeof n === "string");
  const dotted = names.filter((name) => name.includes(".")).map((name) => name.split("."));
  const join = (parts, from, to) => parts.slice(from, to).join(".");
  const candidates = [
    ...dotted.flatMap((parts) => [join(parts, 0), join(parts, -2)]),
    ...dotted.flatMap((parts) => [join(parts, 0, -1), join(parts, -2, -1)]),
    ...names.map((name) => join(name.split("."), -1)),
  ];
  const key = candidates.find((name) => Object.hasOwn(statusMap, name) && statusMap[name] >= 400 && statusMap[name] <= 599);
  return statusMap[key];
}

function declaredFailure(route, err, fallbackStatus) {
  const error = route.encodeError(err);
  return new HttpReject(declaredStatus(route.statusMap, err) ?? declaredStatus(route.statusMap, error) ?? fallbackStatus, { error });
}

async function authenticate(route, verify, req, scope) {
  if (route.policy === "public") return null;
  let verdict;
  try {
    verdict = await verify(req, scope);
  } catch (err) {
    if (!err?._tautFail && !err?._fail) throw err;
    verdict = err;
  }
  const isResult = typeof verdict === "object" && verdict !== null && "ok" in verdict;
  const isRejected = (verdict ?? false) === false || verdict._tautFail || verdict._fail || (isResult && verdict.ok !== true);
  if (isRejected) {
    throw declaredFailure(route, verdict?.error ?? "Unauthorized", 401);
  }
  if (!isResult) return verdict;
  return "principal" in verdict ? verdict.principal : verdict.value;
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

async function respondWithHandler(route, ctx, onDefect) {
  let result;
  try {
    result = await route.source.handler(ctx);
  } catch (err) {
    if (!err?._tautFail) throw err;
    result = err;
  }
  if (result instanceof Response) return result;
  if (result?._tautFail) throw declaredFailure(route, result.error ?? result.message, 400);
  if (result?.ok === false && Object.hasOwn(result, "error")) {
    if (result.status) throw new HttpReject(result.status, { error: route.encodeError(result.error) });
    throw declaredFailure(route, result.error, 400);
  }
  if (route.isSse) {
    const { encodeEvent, encodeError } = route.source;
    return createSseResponse(result, { ...ctx, keepAliveMs: route.keepAliveMs, encodeEvent, encodeError, onDefect, route: route.source });
  }
  if (route.okStatus === 204) return new Response(null, { status: 204 });
  return jsonResponse(route.okStatus, route.encodeResponse(result));
}

async function respondCompiled(route, ctx, onDefect) {
  const unit = await loadAsyncUnit();
  const invoke = (fiber) => route.source.handler({ ...ctx, ctx: fiber });
  const result = unit ? await unit.runAsync(invoke, { signal: ctx.signal }) : await invoke(null);
  if (result.isDecodeError) throw decodeReject([result.error]);
  if (!result.ok) return jsonResponse(result.status, { error: result.error });
  if (result.isStream) {
    const { encodeEvent, stream } = result;
    const { encodeError, keepAliveMs } = route;
    return createSseResponse(stream, { ...ctx, keepAliveMs, encodeEvent, encodeError, onDefect, route: route.source });
  }
  if (result.status === 204) return new Response(null, { status: 204 });
  return jsonResponse(result.status, result.value);
}

/** Like `createHttpHandler`, but resolves to null when no route has the request's path. */
function createDispatcher({
  routes = [],
  authVerifiers = {},
  allowedOrigin,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  keepAliveMs = DEFAULT_KEEP_ALIVE_MS,
  onDefect,
}) {
  const prepared = routes.map((route) => prepareRoute(route, { maxBodyBytes, keepAliveMs }))
    .sort((a, b) => b.specificity.localeCompare(a.specificity));
  for (const { policy, method, path } of prepared) {
    if (policy !== "public" && typeof authVerifiers?.[policy] !== "function") {
      throw new Error(`MissingAuthVerifier: route ${method} ${path} requires auth verifier '${policy}'`);
    }
  }

  const isSecure = [allowedOrigin ?? []].flat().some((origin) => canonicalOrigin(origin)?.startsWith("https:"));

  async function respond(route, req, url, scope, traceId, cookies) {
    const csrf = checkCsrf(req, { allowedOrigin, cookieAuth: route.cookieAuth });
    if (!csrf.ok) throw new HttpReject(403, { error: "Forbidden", code: "CsrfRejected", reason: csrf.reason });
    const principal = await authenticate(route, authVerifiers[route.policy], req, scope);
    const params = decodeInput(route.decodeParams, decodePathParams(route.segs, splitPath(url.pathname)));
    const query = decodeInput(route.decodeQuery, parseQuery(url.searchParams));
    const body = await readRequestBody(req, route);
    const { signal } = scope;
    return route.respond(route, { req, url, params, query, body, principal, signal, scope, headers: req.headers, cookies, traceId }, onDefect);
  }

  return async function dispatch(req) {
    const url = URL.parse(req.url, "http://localhost");
    if (!url) return jsonResponse(400, { error: "BadRequest", message: "Invalid URL" });
    const segs = splitPath(url.pathname);
    const matches = prepared.filter((route) => {
      const wanted = isRest(route.segs) ? route.segs.slice(0, -1) : route.segs;
      return (wanted === route.segs ? segs.length === wanted.length : segs.length >= wanted.length) &&
        wanted.every((seg, i) => seg.dynamic || seg.text === segs[i]);
    });
    if (matches.length === 0) return null;

    const method = req.method.toUpperCase();
    const allowed = new Set(matches.flatMap((route) => (route.method === "GET" ? ["GET", "HEAD"] : route.method)));
    const allow = [...allowed.add("OPTIONS")].sort().join(", ");
    if (method === "OPTIONS") return new Response(null, { status: 204, headers: { allow } });
    const route = matches.find((r) => r.method === method) ??
      (method === "HEAD" ? matches.find((r) => r.method === "GET" && !r.isSse) : undefined);
    if (!route) return jsonResponse(405, { error: "MethodNotAllowed", message: `Method ${method} Not Allowed` }, { allow });

    const traceId = crypto.randomUUID();
    const scope = createRequestScope(req.signal);
    const cookies = parsePairs((req.headers.get("cookie") ?? "").split(";"), "=");
    const request = { cookies, isSecure, session: undefined, setCookie: undefined, isPersonal: false, isAnswered: false };
    let response;
    try {
      response = withSession(await inRequest(request, () => respond(route, req, url, scope, traceId, cookies)), request);
      // An event stream closes the scope itself when it ends.
      if (!route.isSse || !isEventStream(response)) await scope.close(false);
    } catch (err) {
      await scope.close(true);
      if (err instanceof HttpReject) {
        response = withSession(err.response, request);
      } else {
        reportDefect(onDefect, { traceId, error: err, req, route: route.source });
        response = jsonResponse(500, { error: "InternalError", traceId }, { "x-taut-trace-id": traceId });
      }
    }
    return method === "HEAD" ? withoutBody(response) : response;
  };
}

// `_taut_auth.mjs` creates this store when the program uses `Std.Host.Session`.
const inRequest = (request, answer) => (globalThis.__tautRequests ? globalThis.__tautRequests.run(request, answer) : answer());

/** Puts the session cookie that the request has started or cleared on its answer, and keeps personal answers out of caches. */
function withSession(response, request) {
  request.isAnswered = true;
  const mustNotCache = request.setCookie || (request.isPersonal && !response.headers.has("cache-control"));
  if (!mustNotCache) return response;
  const out = new Response(response.body, response);
  if (request.setCookie) out.headers.append("set-cookie", request.setCookie);
  out.headers.set("cache-control", "no-store");
  return out;
}

const isEventStream = (response) => response.headers.get("content-type")?.startsWith("text/event-stream");

// The client sees only the trace id. A failing hook must not replace that answer.
function reportDefect(onDefect, event) {
  try {
    onDefect?.(event);
  } catch {}
}

/** Creates a `(req: Request) => Promise<Response>` handler for the given routes. */
export function createHttpHandler(options = {}) {
  const dispatch = createDispatcher(options);
  return async (req) => (await dispatch(req)) ?? notFound();
}

const notFound = () => jsonResponse(404, { error: "NotFound", message: "Not Found" });
const pathTraversalBlocked = () => jsonResponse(403, { error: "Forbidden", message: "Path traversal blocked" });

// ---------------------------------------------------------------------------
// Server-sent events
// ---------------------------------------------------------------------------

function sseFrame({ event, id, data }) {
  const lines = String(data).split(/\r\n|\n|\r/).map((line) => `data: ${line}\n`);
  return `${event ? `event: ${event}\n` : ""}${id == null || id === "" ? "" : `id: ${id}\n`}${lines.join("")}\n`;
}

/**
 * Streams `source` as server-sent events (SPEC v3.4 §C.4): first `taut_meta` with the instance id, then one event per
 * item with a sequence id, and `taut_error` or `taut_defect` before an abnormal end. Closes `scope` when it ends.
 */
export function createSseResponse(source, {
  scope,
  instanceId,
  keepAliveMs = DEFAULT_KEEP_ALIVE_MS,
  encodeEvent,
  encodeError,
  onDefect,
  req = null,
  route = null,
  extraHeaders,
} = {}) {
  const streamScope = scope ?? createRequestScope(req?.signal);
  const streamId = instanceId ?? source?.instanceId ?? crypto.randomUUID();
  const encodeItem = codecFn(encodeEvent, "_encode") ?? identity;
  const encodeFailure = codecFn(encodeError, "_encode") ?? identity;
  // An element of a compiled stream is always the payload, even when it is a struct with `id` and `data` fields.
  const allowsEnvelope = !isCompiledRoute(route);
  let controller;
  let keepAlive;
  let iterator;
  let closed = false;
  let seq = 0;

  const write = (text) => {
    if (!closed) controller.enqueue(TEXT_ENCODER.encode(text));
  };
  const writeJson = (event, value, id) => write(sseFrame({ event, id, data: rpcJsonStringify(value) ?? "null" }));

  async function finish(isAbort) {
    if (closed) return;
    closed = true;
    clearInterval(keepAlive);
    try {
      await iterator?.return?.();
    } catch {} // the stream is over, so nobody can be told about a failing cleanup
    try {
      controller.close();
    } catch {} // the client cancelled the stream
    await streamScope.close(isAbort);
  }

  const emitter = {
    instanceId: streamId,
    scope: streamScope,
    signal: streamScope.signal,
    send(item, id, event) {
      if (closed) return;
      if (item?._tautFail) return emitter.error(item.error ?? item.message);
      const isEnvelope = allowsEnvelope && item !== null && typeof item === "object" && !Array.isArray(item) &&
        Object.hasOwn(item, "data") && (Object.hasOwn(item, "id") || Object.hasOwn(item, "event"));
      const envelope = isEnvelope ? item : { data: item };
      seq += 1;
      writeJson(event ?? envelope.event, encodeItem(envelope.data), id ?? envelope.id ?? seq);
    },
    error(err) {
      if (closed) return;
      writeJson("taut_error", encodeFailure(err));
      void finish(false);
    },
    defect(err) {
      if (closed) return;
      const traceId = crypto.randomUUID();
      reportDefect(onDefect, { traceId, error: err, req, route });
      writeJson("taut_defect", { traceId });
      void finish(true);
    },
    close() {
      void finish(false);
    },
  };

  async function run() {
    const start = typeof source === "function" ? source : (source?.start ?? source?.subscribe)?.bind(source);
    if (source?.[Symbol.asyncIterator]) {
      iterator = source[Symbol.asyncIterator]();
      for (let step = await iterator.next(); !closed && !step.done; step = await iterator.next()) emitter.send(step.value);
      await finish(false);
    } else if (start) {
      const cleanup = await start(emitter);
      if (typeof cleanup === "function") streamScope.onExit(cleanup);
    } else {
      await finish(false);
    }
  }

  const body = new ReadableStream({
    start(streamController) {
      controller = streamController;
      writeJson("taut_meta", { instanceId: streamId });
      if (streamScope.aborted) return void finish(true);
      streamScope.signal.addEventListener("abort", () => void finish(true), { once: true });
      if (keepAliveMs > 0 && Number.isFinite(keepAliveMs)) {
        keepAlive = setInterval(write, keepAliveMs, ": keep-alive\n\n");
        keepAlive.unref?.();
      }
      run().catch((err) => (err?._tautFail ? emitter.error(err.error ?? err.message) : emitter.defect(err)));
    },
    cancel() {
      streamScope.abort(new Error("StreamCancelled"));
      return finish(true);
    },
  });
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-taut-stream-instance": streamId,
      ...extraHeaders,
    },
  });
}

// ---------------------------------------------------------------------------
// Multipart
// ---------------------------------------------------------------------------

function concatBytes(a, b) {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

function indexOfBytes(haystack, needle) {
  for (let i = haystack.indexOf(needle[0]); i >= 0 && i + needle.length <= haystack.length; i = haystack.indexOf(needle[0], i + 1)) {
    let matched = 1;
    while (matched < needle.length && haystack[i + matched] === needle[matched]) matched++;
    if (matched === needle.length) return i;
  }
  return -1;
}

function headerParam(header, name) {
  const match = new RegExp(`(?:^|[;\\s])${name}=(?:"([^"]*)"|([^;\\s]+))`, "i").exec(header);
  return match ? (match[1] ?? match[2]) : null;
}

/** Yields the parts of a `multipart/form-data` body as streams, without buffering a whole file. */
export async function* parseMultipartStream(req, {
  maxFileBytes = 10 * 1024 * 1024,
  maxFiles = 16,
  maxFields = 256,
  maxFieldBytes = 256 * 1024,
  maxHeaderBytes = 16 * 1024,
} = {}) {
  const contentType = req.headers.get("content-type") ?? "";
  if (mediaTypeOf(contentType) !== "multipart/form-data") throw new TautDefect("UnsupportedMediaType", "Expected multipart/form-data");
  const boundary = headerParam(contentType, "boundary");
  if (!boundary) throw new TautDefect("InvalidMultipart", "Missing multipart boundary");
  if (!req.body) return;

  const delimiter = TEXT_ENCODER.encode(`\r\n--${boundary}`);
  const headerEnd = TEXT_ENCODER.encode("\r\n\r\n");
  const reader = req.body.getReader();
  // The first boundary has no line break before it; adding one makes it look like the others.
  let buf = TEXT_ENCODER.encode("\r\n");
  let files = 0;
  let fields = 0;

  const fill = async (eofMessage) => {
    const { value, done } = await reader.read();
    if (done) throw new TautDefect("InvalidMultipart", eofMessage);
    buf = concatBytes(buf, value);
  };
  const take = (size) => {
    const taken = buf.slice(0, size);
    buf = buf.subarray(size);
    return taken;
  };

  try {
    let start = indexOfBytes(buf, delimiter);
    while (start < 0) {
      buf = buf.subarray(Math.max(0, buf.byteLength - delimiter.byteLength));
      await fill("Missing initial multipart boundary");
      start = indexOfBytes(buf, delimiter);
    }
    take(start + delimiter.byteLength);

    for (;;) {
      while (buf.byteLength < 2) await fill("Truncated multipart boundary");
      const lineEnd = String.fromCharCode(...take(2));
      if (lineEnd === "--") return;
      if (lineEnd !== "\r\n") throw new TautDefect("InvalidMultipart", "Expected CRLF after multipart boundary");

      let headerSize = indexOfBytes(buf, headerEnd);
      while (headerSize < 0) {
        if (buf.byteLength > maxHeaderBytes) throw new TautDefect("PayloadTooLarge", "Multipart part headers exceed maxHeaderBytes");
        await fill("Unterminated multipart headers");
        headerSize = indexOfBytes(buf, headerEnd);
      }
      const headerLines = new TextDecoder().decode(take(headerSize + headerEnd.byteLength)).split("\r\n");
      const headers = parsePairs(headerLines, ":", (name) => name.toLowerCase());
      const disposition = headers["content-disposition"] ?? "";
      const name = headerParam(disposition, "name") ?? "";
      const filename = headerParam(disposition, "filename");
      const isFile = filename !== null;
      if (isFile && ++files > maxFiles) throw new TautDefect("TooManyFiles", `Multipart file count exceeded maxFiles (${maxFiles})`);
      if (!isFile && ++fields > maxFields) {
        throw new TautDefect("PayloadTooLarge", `Multipart field count exceeded maxFields (${maxFields})`);
      }

      const maxPartBytes = isFile ? maxFileBytes : maxFieldBytes;
      let partBytes = 0;
      let isPartDone = false;
      /** The next bytes of this part, or null at its end. */
      const nextChunk = async () => {
        while (!isPartDone) {
          const end = indexOfBytes(buf, delimiter);
          // Without a delimiter in sight, the last bytes may be the beginning of one.
          const size = end >= 0 ? end : Math.max(0, buf.byteLength - delimiter.byteLength);
          partBytes += size;
          if (partBytes > maxPartBytes) {
            throw new TautDefect("PayloadTooLarge", `Multipart part '${name}' exceeded byte limit (${maxPartBytes})`);
          }
          const chunk = take(size);
          if (end >= 0) {
            isPartDone = true;
            take(delimiter.byteLength);
          }
          if (size > 0) return chunk;
          if (end < 0) await fill("Unexpected EOF inside multipart body");
        }
        return null;
      };
      const stream = new ReadableStream({
        async pull(controller) {
          const chunk = await nextChunk();
          if (chunk) controller.enqueue(chunk);
          else controller.close();
        },
      }, { highWaterMark: 0 }); // reads nothing ahead, so the rest of an abandoned part can be skipped below
      const bytes = () => readAll(stream);
      const text = async () => new TextDecoder("utf-8", { fatal: true }).decode(await bytes());
      yield { name, filename, isFile, contentType: headers["content-type"] ?? "text/plain", headers, stream, bytes, text };
      while (await nextChunk()) {} // skip what the caller did not read
    }
  } finally {
    await reader.cancel().catch(() => {}); // a broken connection is already reported by `fill`
    reader.releaseLock();
  }
}

// ---------------------------------------------------------------------------
// Files sent with a `remote fn` call (`Std.File`)
// ---------------------------------------------------------------------------

// Id of each received file to its temporary path. Global, since a linked program can contain this module twice.
const receivedFiles = () => (globalThis.__tautReceivedFiles ??= new Map());

const FILE_KEYS = "id,media_type,name,size";
const isFileValue = (value) => Object.keys(value).sort().join() === FILE_KEYS;

/** Replaces each `Std.File.File` in `value` by what the server received under its id. A file without contents is refused. */
function withReceivedFiles(value, received) {
  if (Array.isArray(value)) return value.map((item) => withReceivedFiles(item, received));
  if (value === null || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
  if (isFileValue(value)) {
    const file = received.get(value.id);
    if (!file) throw new HttpReject(400, { error: "BadRequest", message: "A file of the call has no contents" });
    return { ...file, name: value.name };
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withReceivedFiles(item, received)]));
}

const MULTIPART_STATUS = { PayloadTooLarge: 413, TooManyFiles: 413, UnsupportedMediaType: 415, InvalidMultipart: 400 };

/** Reads the multipart form of a call: the field `call` with its JSON, and each file under its id. */
async function receiveCall(req, limits, scope) {
  const { fs, path } = await loadFs();
  const { tmpdir } = await import("node:os");
  const dir = await fs.mkdtemp(path.join(tmpdir(), "taut-files-"));
  const received = new Map();
  scope.onExit(async () => {
    for (const { id } of received.values()) receivedFiles().delete(id);
    await fs.rm(dir, { recursive: true, force: true });
  });
  let call;
  try {
    for await (const part of parseMultipartStream(req, limits)) {
      if (!part.isFile) {
        if (part.name !== "call" || call !== undefined) throw new TautDefect("InvalidMultipart", "Unexpected field");
        call = parseBoundedJson(await part.bytes(), { maxBytes: limits.maxFieldBytes });
        continue;
      }
      if (received.has(part.name)) throw new TautDefect("InvalidMultipart", "Duplicate file");
      const id = crypto.randomUUID();
      const file = path.join(dir, id);
      const out = await fs.open(file, "wx", 0o600);
      let size = 0;
      try {
        for await (const chunk of part.stream) {
          await out.writeFile(chunk);
          size += chunk.byteLength;
        }
      } finally {
        await out.close();
      }
      receivedFiles().set(id, { file, size });
      received.set(part.name, { id, media_type: part.contentType, size });
    }
  } catch (err) {
    const status = MULTIPART_STATUS[err?.tag];
    if (status) throw new HttpReject(status, { error: err.tag, message: err.message });
    if (err?._tautDefect) throw decodeReject([thrownIssue(err, "InvalidJson", "Invalid JSON body")]);
    throw err;
  }
  return withReceivedFiles(call, received);
}

const EMPTY_FILE = { bytes: new Uint8Array(0), message: "" };

export async function file_read_raw(id, maxBytes) {
  const found = receivedFiles().get(id);
  if (!found) return { ...EMPTY_FILE, err_code: 1 };
  if (found.size > maxBytes) return { ...EMPTY_FILE, err_code: 2 };
  const { fs } = await loadFs();
  return { err_code: 0, bytes: new Uint8Array(await fs.readFile(found.file)), message: "" };
}

export async function file_save_raw(id, path) {
  const found = receivedFiles().get(id);
  if (!found) return { ...EMPTY_FILE, err_code: 1 };
  const { fs } = await loadFs();
  try {
    await fs.copyFile(found.file, path);
    return { ...EMPTY_FILE, err_code: 0 };
  } catch (err) {
    return { ...EMPTY_FILE, err_code: 3, message: String(err?.code ?? err) };
  }
}

// ---------------------------------------------------------------------------
// Listening: `Bun.serve` or `node:http`
// ---------------------------------------------------------------------------

// The request target as received. `Request` resolves `..` segments before a handler could reject them.
const _rawTargets = new WeakMap();

function listenBun(handler, port, hostname) {
  const server = Bun.serve({ port, hostname, idleTimeout: 0, fetch: handler });
  return { port: server.port, stop: async () => server.stop(true) };
}

async function listenNode(handler, port, hostname) {
  const { createServer } = await import("node:http");
  const server = createServer((nodeReq, nodeRes) => {
    answerNodeRequest(handler, nodeReq, nodeRes).catch(() => {
      if (nodeRes.headersSent) return nodeRes.destroy(); // the client must not take a cut-off body for a complete one
      const traceId = crypto.randomUUID();
      nodeRes.writeHead(500, { "content-type": "application/json; charset=utf-8", "x-taut-trace-id": traceId });
      nodeRes.end(JSON.stringify({ error: "InternalError", traceId }));
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject).listen(port, hostname, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const stop = () => new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
  return { port: server.address().port, stop };
}

/** Reads the socket only on demand: a body that nobody reads is neither buffered nor waited for. */
function nodeRequestBody(nodeReq) {
  let controller = null;
  const settle = (end) => {
    const open = controller;
    controller = null;
    if (open) end(open);
  };
  const onData = (chunk) => {
    controller?.enqueue(chunk);
    if (controller) nodeReq.pause();
  };
  return new ReadableStream({
    start(streamController) {
      controller = streamController;
      nodeReq.on("end", () => settle((open) => open.close()));
      nodeReq.on("close", () => settle((open) => open.error(new Error("RequestAborted"))));
    },
    pull() {
      if (nodeReq.listenerCount("data") === 0) nodeReq.on("data", onData);
      nodeReq.resume();
    },
    cancel() {
      controller = null;
      nodeReq.resume(); // discards the rest, so that the client gets to read the response
    },
  }, { highWaterMark: 0 });
}

async function answerNodeRequest(handler, nodeReq, nodeRes) {
  const aborter = new AbortController();
  nodeRes.on("close", () => {
    if (!nodeRes.writableEnded) aborter.abort(new Error("ClientDisconnected"));
  });
  const { method, url } = nodeReq;
  const host = nodeReq.headers.host || `localhost:${nodeReq.socket.localPort}`;
  const headers = new Headers();
  for (const [name, value] of Object.entries(nodeReq.headers)) for (const item of [value].flat()) headers.append(name, item);
  const hasBody = method !== "GET" && method !== "HEAD";
  const body = hasBody ? { body: nodeRequestBody(nodeReq), duplex: "half" } : {};
  const req = new Request(`http://${host}${url}`, { method, headers, signal: aborter.signal, ...body });
  _rawTargets.set(req, url);

  const response = await handler(req);
  if (nodeRes.destroyed) return response.body?.cancel();
  nodeRes.statusCode = response.status;
  nodeRes.setHeaders(response.headers);
  if (isEventStream(response)) nodeRes.flushHeaders();
  if (response.body && method !== "HEAD") await pipeToNode(response.body, nodeRes);
  nodeRes.end();
}

async function pipeToNode(body, nodeRes) {
  const reader = body.getReader();
  let wake = () => {};
  nodeRes.on("drain", () => wake());
  nodeRes.on("close", () => {
    wake();
    reader.cancel("ClientDisconnected").catch(() => {}); // nobody is left to hear about it
  });
  for (;;) {
    const { value, done } = await reader.read();
    if (done || nodeRes.destroyed) return;
    if (!nodeRes.write(value)) await new Promise((resolve) => (wake = resolve));
  }
}

// Shorter answers fit into one packet either way.
const WORTH_COMPRESSING = 1024;
// A body of this size is sent in parts, so that it does not have to be in memory as a whole.
const PARTS_FROM = 1 << 20;

/** What `reader` has without waiting, and whether that is everything. */
async function readAtHand(reader) {
  const chunks = [];
  let size = 0;
  let next;
  while (size < PARTS_FROM) {
    next = reader.read();
    const got = await Promise.race([next, new Promise((resolve) => setImmediate(resolve))]);
    if (!got) break;
    if (got.done) return { chunks, size, isAll: true };
    next = undefined;
    chunks.push(typeof got.value === "string" ? Buffer.from(got.value) : got.value);
    size += chunks.at(-1).length;
  }
  return { chunks, size, next, isAll: false };
}

/** Compresses a body that is still being made. Every chunk leaves as soon as it is there. */
function compressParts(coder, reader, { chunks, next }) {
  const parts = async () => {
    if (chunks.length) return { value: chunks.shift() };
    const got = next ?? reader.read();
    next = undefined;
    return got;
  };
  return new ReadableStream({
    start(out) {
      coder.on("data", (bytes) => out.enqueue(new Uint8Array(bytes)));
      coder.on("error", (error) => out.error(error));
    },
    async pull(out) {
      try {
        let got;
        do got = await parts(); while (!got.done && !got.value.length);
        if (got.done) {
          await new Promise((resolve) => coder.on("end", resolve).end());
          out.close();
        } else {
          await new Promise((resolve) => { coder.write(got.value); coder.flush(resolve); });
        }
      } catch (error) {
        coder.destroy();
        throw error;
      }
    },
    cancel(reason) {
      coder.destroy();
      return reader.cancel(reason);
    },
  });
}

/** Compresses pages, JSON and other text. Files have their own encodings and an event stream has to arrive at once. */
async function compressed(zlib, req, response) {
  const type = response.headers.get("content-type") ?? "";
  const isText = /^(text\/(?!event-stream)|application\/(json|javascript|xml)\b|[^;]*\+(json|xml)\b)/i.test(type);
  const isDone = ["content-encoding", "content-range", "etag"].some((name) => response.headers.has(name));
  if (!isText || isDone || !response.body || /\bno-transform\b/i.test(response.headers.get("cache-control") ?? "")) return response;
  const { status, statusText } = response;
  const headers = new Headers(response.headers);
  headers.append("vary", "Accept-Encoding");
  const wanted = wantedEncodings(req.headers.get("accept-encoding"));
  const [encoding] = wanted;
  if (!encoding || encoding === "identity") return new Response(response.body, { status, statusText, headers });
  const reader = response.body.getReader();
  const found = await readAtHand(reader);
  if (found.isAll && found.size < WORTH_COMPRESSING && wanted.includes("identity")) {
    return new Response(Buffer.concat(found.chunks), { status, statusText, headers });
  }
  headers.delete("content-length");
  headers.set("content-encoding", encoding);
  const { BROTLI_PARAM_QUALITY, BROTLI_PARAM_SIZE_HINT } = zlib.constants;
  const params = { [BROTLI_PARAM_QUALITY]: 4 };
  if (!found.isAll) {
    const coder = encoding === "br" ? zlib.createBrotliCompress({ params }) : zlib.createGzip();
    return new Response(compressParts(coder, reader, found), { status, statusText, headers });
  }
  const plain = Buffer.concat(found.chunks);
  const body = await new Promise((resolve, reject) => {
    const done = (error, bytes) => (error ? reject(error) : resolve(bytes));
    if (encoding === "br") zlib.brotliCompress(plain, { params: { ...params, [BROTLI_PARAM_SIZE_HINT]: plain.length } }, done);
    else zlib.gzip(plain, done);
  });
  return new Response(body, { status, statusText, headers });
}

/** Serves a Fetch handler on Bun or Node. On Workers, call the handler directly: they compress by themselves. */
export async function serveHttp(handler, { port = 0, hostname = "127.0.0.1", signal, preferNodeHttp = false } = {}) {
  const listen = globalThis.Bun && !preferNodeHttp ? listenBun : listenNode;
  const zlib = await import("node:zlib");
  const server = await listen(async (req) => compressed(zlib, req, await handler(req)), port, hostname);
  let stopping;
  const close = () => (stopping ??= server.stop());
  if (signal?.aborted) await close();
  else signal?.addEventListener("abort", close, { once: true });
  return { port: server.port, hostname, url: `http://${hostname}:${server.port}`, close };
}

// ---------------------------------------------------------------------------
// Metrics endpoint
// ---------------------------------------------------------------------------

function timingSafeEqual(a, b) {
  const [left, right] = [TEXT_ENCODER.encode(a), TEXT_ENCODER.encode(b)];
  let diff = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i++) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

const promName = (raw) => raw.replace(/[^a-zA-Z0-9_:]/g, "_").replace(/^(?![a-zA-Z_:])/, "_");
const promNumber = (n) => (n === Infinity ? "+Inf" : n === -Infinity ? "-Inf" : String(n));

function promLabelKey(raw) {
  if (raw === "__overflow") return "taut_cardinality_overflow";
  // A leading `__` is reserved for Prometheus itself.
  return raw.replace(/[^a-zA-Z0-9_]/g, "_").replace(/^(?![a-zA-Z_])/, "_").replace(/^(?:__)+/, "taut_");
}

/** Renders the `key=value,…` label text of a series, plus the bucket label `le`. */
function promLabels(encoded, le) {
  const pairs = encoded.split(",").filter(Boolean).map((pair) => {
    const [key, value] = pair.split("=").map(decodeURIComponent);
    return [promLabelKey(key), value.replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\n").replace(/\r/g, "")];
  });
  const all = le === undefined ? pairs : [...pairs.filter(([key]) => key !== "le"), ["le", promNumber(le)]];
  return all.length === 0 ? "" : `{${all.map(([key, value]) => `${key}="${value}"`).join(",")}}`;
}

/** OpenMetrics 1.0 text, or the older Prometheus format, of a `metrics_take_last_snapshot` result. */
function renderMetrics({ counters, gauges, histograms, stats }, isOpenMetrics) {
  const lines = [];
  const declared = new Set();
  const declare = (name, type) => {
    const line = `# TYPE ${name} ${type}`;
    if (!declared.has(line)) lines.push(line);
    declared.add(line);
  };
  for (const { name, labels, value } of counters) {
    const base = promName(name);
    const series = isOpenMetrics && !base.endsWith("_total") ? `${base}_total` : base;
    declare(isOpenMetrics ? base.replace(/_total$/, "") : series, "counter");
    lines.push(`${series}${promLabels(labels)} ${promNumber(value)}`);
  }
  for (const { name, labels, value } of gauges) {
    declare(promName(name), "gauge");
    lines.push(`${promName(name)}${promLabels(labels)} ${promNumber(value)}`);
  }
  for (const { name: rawName, labels, bounds, counts, count, sum } of histograms) {
    const name = promName(rawName);
    declare(name, "histogram");
    bounds.forEach((le, i) => lines.push(`${name}_bucket${promLabels(labels, le)} ${counts[i]}`));
    lines.push(`${name}_bucket${promLabels(labels, Infinity)} ${count}`);
    lines.push(`${name}_sum${promLabels(labels)} ${promNumber(sum)}`, `${name}_count${promLabels(labels)} ${count}`);
  }
  for (const name of ["exported", "dropped", "cardinality_overflow"]) {
    declare(`taut_metrics_${name}`, "counter");
    lines.push(`taut_metrics_${name}_total ${stats[`${name}_count`]}`);
  }
  if (isOpenMetrics) lines.push("# EOF");
  return `${lines.join("\n")}\n`;
}

const NO_METRICS = {
  counters: [],
  gauges: [],
  histograms: [],
  stats: { exported_count: 0, dropped_count: 0, cardinality_overflow_count: 0 },
};

async function answerMetrics(req, expectedToken) {
  const provided = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";
  if (!expectedToken || !timingSafeEqual(provided, expectedToken)) {
    const message = expectedToken ? "Invalid or missing bearer token" : "Metrics endpoint requires a configured bearer token";
    return jsonResponse(401, { error: "Unauthorized", message }, { "www-authenticate": "Bearer", "cache-control": "no-store" });
  }
  const services = await loadServicesUnit();
  const snapshot = services ? services.metrics_take_last_snapshot(services.live_metrics_get_stats()) : NO_METRICS;
  const accept = (req.headers.get("accept") ?? "").toLowerCase();
  const isOpenMetrics = !accept.includes("text/plain") || accept.includes("application/openmetrics-text");
  return new Response(renderMetrics(snapshot, isOpenMetrics), {
    headers: {
      "content-type": isOpenMetrics
        ? "application/openmetrics-text; version=1.0.0; charset=utf-8"
        : "text/plain; version=0.0.4; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

// ---------------------------------------------------------------------------
// Static files
// ---------------------------------------------------------------------------

const MIME_TYPES = new Map(Object.entries({
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  js: "application/javascript; charset=utf-8",
  mjs: "application/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  ico: "image/x-icon",
  wasm: "application/wasm",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  woff2: "font/woff2",
  txt: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  xml: "application/xml",
  pdf: "application/pdf",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  mp4: "video/mp4",
  webm: "video/webm",
  webmanifest: "application/manifest+json",
}));

function hasPathTraversal(target) {
  const path = target.replace(/[?#].*$/s, "").replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "");
  if (/%(?:00|5c)|%2e%2e|%2e\.|\.%2e/i.test(path)) return true;
  try {
    return /[\0\\]|(?:^|\/)\.\.(?:\/|$)/.test(decodeURIComponent(path));
  } catch {
    return true;
  }
}

async function loadFs() {
  const [fs, path] = await Promise.all([import("node:fs/promises"), import("node:path")]);
  return { fs, path };
}

class PathEscape extends Error {}

/** The real path of `target` inside `root`, or null when it does not exist. Throws for a path or symlink leading out. */
async function realpathInside({ fs, path }, root, target) {
  const assertInside = (file) => {
    if (file !== root && !file.startsWith(root + path.sep)) throw new PathEscape(`'${target}' escapes base_dir`);
  };
  const file = path.resolve(root, target);
  assertInside(file);
  const real = await fs.realpath(file).catch(() => null);
  if (real) assertInside(real);
  return real;
}

// Explicit preferences override '*'. Identity is acceptable by default, but
// without an explicit q value it is the fallback after supported encodings.
function wantedEncodings(header) {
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

// The files of a browser build, at an address that changes with them. Modules name each other by relative paths, so one
// address in the page is enough for all of them.
const BUILD_PATH = "/_taut/build/";

/** Returns a function that reads the manifest of the browser build in `dir`, or gives null without one. */
function buildReader(dir) {
  let seen;
  let build = null;
  return async () => {
    const { fs, path } = await loadFs();
    const at = (name) => path.join(dir, name);
    const stat = await fs.stat(at("spa_manifest.json")).catch(() => null);
    const key = stat && [stat.dev, stat.ino, stat.ctimeMs, stat.mtimeMs, stat.size].join("/");
    if (key === seen) return build;
    build = null;
    if (stat) {
      try {
        const text = await fs.readFile(at("spa_manifest.json"), "utf8");
        const made = JSON.parse(text).files.filter((file) => file.sha256);
        const files = new Map(made.map((file) => [file.path, file.sha256]));
        // The views marked `@lazy`, each with the files that have its code.
        const views = new Map();
        for (const file of made) for (const view of file.views ?? []) views.set(view, [...(views.get(view) ?? []), file.path]);
        const { createHash } = await import("node:crypto");
        build = { files, views, prefix: `${BUILD_PATH}${createHash("sha256").update(text).digest("hex").slice(0, 16)}/`, modules: new Map() };
      } catch {
        // Not the manifest of a browser build. Its files keep their plain addresses.
      }
    }
    seen = key;
    return build;
  };
}

const RIGHT_TO_LEFT = /^(ar|arc|ckb|dv|fa|he|ps|sd|ug|ur|yi)\b/i;

/** The `<html>` tag for a page in `language`, with the other attributes that it has. */
const inLanguage = (attributes, language) =>
  `<html lang="${language.replace(/[^a-z0-9-]/gi, "")}" dir="${RIGHT_TO_LEFT.test(language) ? "rtl" : "ltr"}"` +
  attributes.replace(/\s(?:lang|dir)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+)/gi, "") + ">";

/** The modules that `entry` loads, in the order in which it finds them, without itself. */
async function modulesOf(dir, build, entry) {
  if (!build.modules.has(entry)) {
    const { fs, path } = await loadFs();
    const found = new Set([entry]);
    for (const name of found) {
      const code = await fs.readFile(path.join(dir, name), "utf8").catch(() => "");
      for (const [, target] of code.matchAll(/\b(?:from|import)\s*"(\.{1,2}\/[^"\s]+\.m?js)"/g)) {
        const next = path.posix.join(path.posix.dirname(name), target);
        if (build.files.has(next)) found.add(next);
      }
    }
    found.delete(entry);
    build.modules.set(entry, [...found]);
  }
  return build.modules.get(entry);
}

/**
 * Adds the code of the views in `names` to `head`, the start of a page up to the tag that the app is rendered into.
 * It runs before the app, which then starts without a wait.
 */
async function withViewScripts(head, names, dir, build) {
  const files = [...new Set(Array.from(names, (name) => build?.views.get(name) ?? []).flat())];
  if (!files.length) return head;
  const needed = new Set((await Promise.all(files.map((file) => modulesOf(dir, build, file)))).flat());
  const links = Array.from(needed, (file) => preloadLink(build, file)).filter((link) => !head.includes(link));
  const scripts = files.map((file) => `<script type="module" src="${build.prefix}${file}"></script>\n`);
  const code = [...links, ...scripts].join("");
  const places = [head.search(/<script\b[^>]*\stype="module"/i), head.search(/<\/head>/i), head.lastIndexOf("<")];
  const at = places.find((place) => place >= 0);
  return head.slice(0, at) + code + head.slice(at);
}

const preloadLink = (build, name) => `<link rel="modulepreload" href="${build.prefix}${name}">\n`;

/** Puts the address of the build into the `<script>` and `<link>` tags of a page, and names the modules that follow. */
async function withBuildPaths(html, dir, build) {
  if (!build) return html;
  const entries = [];
  const out = html.replace(/(<(script|link)\b[^>]*\s(?:src|href)=")\/([^"?#]+\.(?:m?js|css))(?=")/gi, (whole, tag, kind, name) => {
    if (!build.files.has(name)) return whole;
    if (kind.toLowerCase() === "script" && /\stype="module"/i.test(tag)) entries.push(name);
    return tag + build.prefix + name;
  });
  const later = new Set();
  for (const entry of entries) for (const name of await modulesOf(dir, build, entry)) later.add(name);
  const links = Array.from(later, (name) => preloadLink(build, name)).join("");
  return out.replace(/<\/head>/i, (end) => links + end);
}

/**
 * Returns `(target, req, own, pinned) => Response | null`; null means that `target` is not a file under `dir`.
 * `own` has the headers of a `GetRoute.File`, which sends exactly the named file. A file whose digest is `pinned` is at an
 * address of its own, so browsers may keep it.
 */
function createStaticFiles(dir) {
  let root;
  // Bounded cache for validators. Atomic replacement changes the inode.
  const digests = new Map();
  async function digestOf(file, stat) {
    const key = [stat.dev, stat.ino, stat.ctimeMs, stat.mtimeMs, stat.size, file].join("/");
    if (!digests.has(key)) {
      const [{ createHash }, { createReadStream }] = await Promise.all([import("node:crypto"), import("node:fs")]);
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(file)) hash.update(chunk);
      if (digests.size >= 512) digests.delete(digests.keys().next().value);
      digests.set(key, hash.digest("hex"));
    }
    return digests.get(key);
  }

  /** The best acceptable representation, or null when the client accepts none. */
  async function negotiate(fs, source, req) {
    // Sidecars are keyed by the exact source, so old builds can never shadow new bytes.
    const digest = await digestOf(source.file, source.stat);
    for (const encoding of wantedEncodings(req.headers.get("accept-encoding"))) {
      if (encoding === "identity") return { ...source, encoding, digest };
      if (!/\.(?:m?js|html|css)$/i.test(source.file)) continue;
      const file = `${source.file}.${digest}.${encoding === "br" ? "br" : "gz"}`;
      try {
        const stat = await fs.lstat(file);
        if (!stat.isFile() || stat.size >= source.stat.size || await fs.realpath(file) !== file) continue;
        return { file, stat, encoding, digest: await digestOf(file, stat) };
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
    }
    return null;
  }

  return async function serveFile(target, req, own = null, pinned = null) {
    const mods = await loadFs();
    const { fs, path } = mods;
    root ??= await fs.realpath(dir).catch(() => null);
    if (!root) return null;
    const statOf = (found) => found && fs.stat(found).catch(() => null);
    let file = await realpathInside(mods, root, `./${target}`);
    let stat = await statOf(file);
    if (!own && stat?.isDirectory()) {
      file = await realpathInside(mods, root, path.join(file, "index.html"));
      stat = await statOf(file);
    }
    if (!stat?.isFile()) return null;

    // Ignore Range and return the entire negotiated representation.
    const chosen = own ? { file, stat, encoding: "identity", digest: await digestOf(file, stat) } : await negotiate(fs, { file, stat }, req);
    const headers = new Headers({
      "content-type": MIME_TYPES.get(path.extname(file).slice(1).toLowerCase()) ?? "application/octet-stream",
      "x-content-type-options": "nosniff",
      vary: "Accept-Encoding",
      "cache-control": "no-cache",
    });
    own?.forEach((value, name) => headers.set(name, value));
    if (pinned && await digestOf(file, stat) === pinned) headers.set("cache-control", "public, max-age=31536000, immutable");
    // Somebody may have uploaded this file. Its scripts must not run as part of the site.
    if (own && /^(?:text\/html|[^;]*xml)/i.test(headers.get("content-type")) && !own.has("content-security-policy")) {
      headers.set("content-security-policy", "sandbox");
    }
    if (!chosen) return new Response(null, { status: 406, headers });
    if (chosen.encoding !== "identity") headers.set("content-encoding", chosen.encoding);
    headers.set("content-length", String(chosen.stat.size));
    const tag = `"${chosen.encoding}-${chosen.digest}"`;
    headers.set("etag", tag);
    const known = req.headers.get("if-none-match")?.split(",").map((item) => item.trim().replace(/^W\//, "")) ?? [];
    if (known.includes("*") || known.includes(tag)) return new Response(null, { status: 304, headers });
    return new Response(req.method === "HEAD" ? null : await fs.readFile(chosen.file), { headers });
  };
}

// ---------------------------------------------------------------------------
// Full-stack server: routes, static files, health, metrics and graceful shutdown
// ---------------------------------------------------------------------------

function secretText(secret) {
  const text = typeof secret === "string" ? secret : (secret?._secret ?? secret?._v ?? secret?.value);
  return typeof text === "string" ? text.trim() : "";
}

/** Creates a Fetch handler with `drain` and `flushOtlp` for shutdown. An empty path or directory turns a feature off. */
export function createTautHttpServer({
  staticDir,
  baseDir,
  spaFallback,
  healthPath = "/healthz",
  metricsPath,
  metricsBearerToken,
  otlpEndpoint,
  otlpServiceName,
  gracefulShutdownMs = 5000,
  ...dispatcherOptions
} = {}) {
  const isCatchAll = (route) => route.path.endsWith("/*");
  const routes = Object.groupBy(dispatcherOptions.routes ?? [], (route) => (isCatchAll(route) ? "catchAll" : "exact"));
  const dispatch = createDispatcher({ ...dispatcherOptions, routes: routes.exact ?? [] });
  const dispatchCatchAll = createDispatcher({ ...dispatcherOptions, routes: routes.catchAll ?? [] });
  const metricsToken = secretText(metricsBearerToken);
  const dir = staticDir?.trim();
  const fallbackFile = spaFallback?.trim();
  let serveFile;
  let readBuild;
  const openStaticFiles = async () => {
    const { path } = await loadFs();
    const root = path.resolve(baseDir ?? "", dir);
    readBuild = buildReader(root);
    return createStaticFiles(root);
  };

  /** A page of an older build gets the files of today, which its browser asks for again next time. */
  async function buildFile(serve, pathname, req) {
    const [, version, name] = /^([0-9a-f]{16}\/)(.+)$/.exec(pathname.slice(BUILD_PATH.length)) ?? [];
    if (!name) return null;
    const build = await readBuild();
    return serve(name, req, null, build?.prefix === BUILD_PATH + version ? build.files.get(name) : null);
  }

  const inFlight = new Set();
  let isDraining = false;

  async function answer(req, url) {
    const routed = await dispatch(req);
    if (routed) return routed;
    if (req.method !== "GET" && req.method !== "HEAD") return notFound();
    const serve = dir ? await (serveFile ??= openStaticFiles()) : async () => null;
    if (dir && url.pathname.startsWith(BUILD_PATH)) return (await buildFile(serve, decodeURIComponent(url.pathname), req)) ?? notFound();
    // A page of an app stands in for the empty `index.html` that it is rendered into.
    const isPage = routes.catchAll && /(?:^|\/)(?:index\.html)?$/.test(url.pathname);
    const file = isPage ? null : await serve(decodeURIComponent(url.pathname), req);
    if (file) return file;
    const page = await dispatchCatchAll(req);
    if (page) return page;
    const isApiPath = url.pathname === "/api" || url.pathname.startsWith("/api/");
    return (fallbackFile && !isApiPath ? await serve(fallbackFile, req) : null) ?? notFound();
  }

  async function tautServerFetch(req) {
    const url = URL.parse(req.url, "http://localhost");
    if (!url) return jsonResponse(400, { error: "BadRequest", message: "Invalid URL" });
    const isHead = req.method === "HEAD";
    if (isHead || req.method === "GET") {
      let response = null;
      if (url.pathname === healthPath?.trim()) {
        const [status, body] = isDraining ? [503, { ok: false, status: "draining" }] : [200, { ok: true }];
        response = jsonResponse(status, body, { "cache-control": "no-store" });
      } else if (url.pathname === metricsPath?.trim()) {
        response = await answerMetrics(req, metricsToken);
      }
      if (response) return isHead ? withoutBody(response) : response;
    }
    if (isDraining) return jsonResponse(503, { error: "ServiceUnavailable", message: "Server is shutting down" });
    if (hasPathTraversal(_rawTargets.get(req) ?? "") || hasPathTraversal(req.url)) return pathTraversalBlocked();

    const answering = answer(req, url);
    inFlight.add(answering);
    try {
      return await answering;
    } catch (err) {
      if (err instanceof PathEscape) return pathTraversalBlocked();
      throw err;
    } finally {
      inFlight.delete(answering);
    }
  }

  /** Refuses new requests and waits for the running ones, at most `timeoutMs`. */
  tautServerFetch.drain = async (timeoutMs = gracefulShutdownMs) => {
    isDraining = true;
    let timer;
    const timeout = new Promise((resolve) => (timer = setTimeout(resolve, timeoutMs)));
    await Promise.race([Promise.allSettled(inFlight), timeout]);
    clearTimeout(timer);
  };

  /** Flushes telemetry and tells the OTLP collector about the shutdown. A dead collector must not block the exit. */
  tautServerFetch.flushOtlp = async (timeoutMs = 2000) => {
    const budget = Math.min(Math.max(100, timeoutMs), 5000);
    const services = await loadServicesUnit();
    await services?.flushTelemetryAsync(budget);
    const endpoint = otlpEndpoint?.trim().replace(/\/+$/, "");
    if (!endpoint) return;
    const logRecords = [{
      timeUnixNano: `${BigInt(Date.now()) * 1000000n}`,
      severityNumber: 9,
      severityText: "INFO",
      body: { stringValue: "taut_http_server_shutdown_flush" },
    }];
    const serviceName = { key: "service.name", value: { stringValue: otlpServiceName?.trim() || "taut-server" } };
    const scopeLogs = [{ scope: { name: "taut.http_server", version: "1.0.0" }, logRecords }];
    await fetch(/\/v1\/(?:logs|traces)$/.test(endpoint) ? endpoint : `${endpoint}/v1/logs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resourceLogs: [{ resource: { attributes: [serviceName] }, scopeLogs }] }),
      signal: AbortSignal.timeout(budget),
    }).catch(() => {});
  };

  return tautServerFetch;
}

// ---------------------------------------------------------------------------
// `Std.HttpServer.serve_modules`
// ---------------------------------------------------------------------------

// Keep the public GET extension separate from generated JSON RPC contracts.
// Header checks run before Headers normalizes whitespace or joins duplicates.
function responseHeaders(headers, type) {
  const out = new Headers();
  for (const { name, value } of headers) {
    if (!name || /[^!#$%&'*+.^_`|~0-9A-Za-z-]/.test(name) || /[^\t\x20-\x7e]/.test(value) ||
        /^(connection|content-length|keep-alive|proxy-connection|te|trailer|transfer-encoding|upgrade)$/i.test(name) ||
        out.has(name)) throw new Error(`Invalid ${type} header`);
    out.set(name, value);
  }
  return out;
}

function textResponse({ status, headers, body }) {
  if (!Number.isInteger(status) || status < 200 || status > 599) throw new Error("Invalid TextResponse");
  const out = responseHeaders(headers, "TextResponse");
  const isBodyless = status === 204 || status === 205 || status === 304;
  if (isBodyless && body !== "") throw new Error("Unexpected response body");
  return new Response(isBodyless ? null : body, { status, headers: out });
}

/** Sends the file that the handler of a `GetRoute.File` names. Returns null when it is not a file in `dir`. */
async function fileResponse(folders, answer, req) {
  if (answer.tag === "Missing") return null;
  if (answer.tag !== "Send") throw new Error("The handler of a GetRoute.File returns Std.HttpServer.FileResponse");
  const headers = responseHeaders(answer.headers, "FileResponse");
  const name = plainOption(answer.download);
  if (name !== null) {
    const encoded = encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
    headers.set("content-disposition", `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\%]/gu, "_")}"; filename*=UTF-8''${encoded}`);
  }
  if (folders.size >= 64) folders.clear(); // `dir` may depend on the request
  if (!folders.has(answer.dir)) folders.set(answer.dir, createStaticFiles(answer.dir));
  try {
    return await folders.get(answer.dir)(answer.file, req, headers);
  } catch (err) {
    if (err instanceof PathEscape) return null;
    throw err;
  }
}

const publicFields = (entries) => Array.from(entries, ([name, value]) => ({ name, value }));

/** The tags of an `Accept-Language` header, the most wanted first. */
const wantedLanguages = (header) =>
  (header ?? "").slice(0, 1000).split(",").map((item) => {
    const [tag, ...rest] = item.split(";").map((part) => part.trim());
    const weight = rest.find((part) => part.startsWith("q="));
    return { tag, weight: weight ? Number(weight.slice(2)) : 1 };
  })
    .filter(({ tag, weight }) => weight > 0 && /^[a-z]{1,8}(-[a-z0-9]{1,8})*$/i.test(tag))
    .sort((a, b) => b.weight - a.weight)
    .map(({ tag }) => tag);

const pageRequest = ({ url, params, cookies, req }) => ({
  path: url.pathname,
  params: publicFields(Object.entries(params)),
  query: publicFields(url.searchParams),
  cookies: publicFields(Object.entries(cookies)),
  languages: wantedLanguages(req.headers.get("accept-language")),
  headers: publicFields(req.headers).filter(({ name }) => name !== "cookie"),
});

/** Start values have to survive JSON, because the browser starts the app again from them. */
const assertJson = (value, path) => {
  const isPlain = value === null || ["string", "boolean"].includes(typeof value) || Number.isFinite(value);
  const isTree = typeof value === "object" && !(value instanceof Map || value instanceof Set || ArrayBuffer.isView(value));
  if (!isPlain && !isTree) throw new Error(`The start value '${path}' of an app page does not fit in JSON`);
  if (!isPlain) for (const [key, item] of Object.entries(value)) assertJson(item, `${path}.${key}`);
};

const escapeHtml = (text) => text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

/** What `render` returns, and the names of the views marked `@lazy` in it. */
function withLazyViews(render) {
  const views = (globalThis._tautLazyViews = new Set());
  try {
    return [render(), views];
  } finally {
    globalThis._tautLazyViews = undefined;
  }
}

/**
 * Keeps what the visitor taps before the app runs. `_tautTaps`, which the app calls once it has taken over the page, gives it
 * these taps. What the browser does by itself is left out: it follows a link and ticks a box without the app, and sends a form
 * that has an address. An impatient visitor taps twice, so each element gets one tap.
 */
const KEEP_TAPS = `<script>(() => {
  const taps = new Map(), own = "a[href],area[href],label,summary,select,textarea,input:not([type=button],[type=submit]),[popovertarget],[commandfor]";
  const keep = (tap) => {
    const on = tap.target.closest(own + ",button,input,[role]") ?? tap.target;
    const sends = on.form && on.type === "submit" && on.form.getAttribute("method") !== "dialog";
    if (on.closest("#app") && !on.matches(own) && !sends && !taps.has(on)) taps.set(on, [tap.target, new MouseEvent("click", tap)]);
  };
  addEventListener("click", keep, true);
  globalThis._tautTaps = () => {
    removeEventListener("click", keep, true);
    for (const [at, tap] of taps.values()) if (at.isConnected) at.dispatchEvent(tap);
    taps.clear();
  };
})()</script>
`;

const escapeAttribute = (text) => escapeHtml(text).replaceAll('"', "&quot;");

/** Renders `<Module>.<App>` into the `index.html` of its browser build, which adopts the page and starts from `flags`. */
async function appGetRoute(mods, root, staticDir, mod, { path, handler, app }) {
  const run = Object.hasOwn(mod, handler) ? mod[handler] : undefined;
  const dot = app.lastIndexOf(".");
  const isPath = path.startsWith("/") && !/[?#\\\s]/.test(path) && !path.slice(0, -1).includes("*");
  if (!isPath || typeof run !== "function" || handler.startsWith("_") || handler === "taut_get_routes" || dot < 1) {
    throw new Error("Invalid Std.HttpServer.GetRoute");
  }
  const appModule = await importRouteModule(mods, root, app.slice(0, dot));
  const render = appModule[`render${app.slice(dot + 1)}`];
  if (!Object.hasOwn(appModule, `render${app.slice(dot + 1)}`)) throw new Error(`'${app}' is not an exported app with a view`);
  if (!staticDir) throw new Error(`GetRoute.App needs 'static_dir': the directory of the browser build of '${app}'`);
  const buildDir = mods.path.resolve(root, staticDir);
  const shellFile = mods.path.join(buildDir, "index.html");
  const readBuild = buildReader(buildDir);
  const readShell = async () => {
    const text = await mods.fs.readFile(shellFile, "utf8").catch(() => {
      throw new Error(`GetRoute.App needs the browser build of '${app}', but there is no '${shellFile}'`);
    });
    const html = await withBuildPaths(text, buildDir, await readBuild());
    const at = /(<([a-z]+)\b[^>]*\sid="app"[^>]*>)\s*(<\/\2>)/i.exec(html);
    if (!at) throw new Error(`'${shellFile}' has no empty element with id="app"`);
    const before = html.slice(0, at.index) + KEEP_TAPS + at[1];
    return { before, after: at[3], rest: html.slice(at.index + at[0].length) };
  };
  await readShell();
  return {
    method: "GET",
    path,
    async handler(request) {
      const result = await run(pageRequest(request));
      if (result?.ok !== true) throw new Error("GET handler failed");
      const { tag, value } = result.value;
      if (tag === "Redirect") return new Response(null, { status: 303, headers: { location: value.replace(/[^\x21-\x7e]/gu, encodeURIComponent) } });
      if (tag !== "Show" && tag !== "Missing") throw new Error("An app page handler returns Std.HttpServer.AppPage");
      if (value !== undefined) assertJson(value, "flags");
      const address = request.url.pathname + request.url.search;
      const [{ html, title, language }, views] = withLazyViews(() => render(value, address));
      const { before, after, rest } = await readShell();
      let head = title === null ? before : before.replace(/<title>[^<]*<\/title>/i, () => `<title>${escapeHtml(title)}</title>`);
      if (language) head = head.replace(/<html\b([^>]*)>/i, (_tag, rest) => inLanguage(rest, language));
      if (views.size) head = await withViewScripts(head, views, buildDir, await readBuild());
      const flags = value === undefined ? "" : escapeScriptText(JSON.stringify(value));
      const names = views.size ? ` data-views="${escapeAttribute([...views].join(" "))}"` : "";
      const script = (flags || names) &&
        `\n<script type="application/json" id="taut-flags" data-address="${escapeAttribute(address)}"${names}>${flags || "null"}</script>`;
      return new Response(head + html + after + script + rest, {
        status: tag === "Show" ? 200 : 404,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      });
    },
  };
}

/** Serves the `remote fn`s of a module at the address that their generated clients call. */
function remoteRoutes(handlers, uploadLimits) {
  const limits = serverOptions(uploadLimits ?? {});
  return Object.entries(handlers ?? {}).map(([name, call]) => ({
    method: "POST",
    path: "/_taut/rpc/" + name.replace(/\.(?=[^.]*$)/, "/"),
    decodeBody: (json) => json,
    allowMultipart: call.acceptsFiles,
    async handler({ req, body, signal, scope }) {
      const sent = !call.acceptsFiles ? body : body === undefined ? await receiveCall(req, limits, scope) : withReceivedFiles(body, new Map());
      const unit = await loadAsyncUnit();
      const result = await (unit ? unit.runAsync((ctx) => call(sent, { signal, ctx }), { signal }) : call(sent, { signal }));
      if (result.cause) throw result.cause; // logged as a defect, and the client learns only its trace id
      return jsonResponse(result.status ?? 200, result);
    },
  }));
}

function publicGetRoute(mod, { path, handler, tag, view_name }) {
  const ownFunction = (name) => (Object.hasOwn(mod, name) && typeof mod[name] === "function" ? mod[name] : undefined);
  const run = ownFunction(handler);
  if (!path.startsWith("/") || /[?#\\\s*]/.test(path) || !["File", "Page", "Raw"].includes(tag) ||
      !run || handler.startsWith("_") || handler === "taut_get_routes") {
    throw new Error("Invalid Std.HttpServer.GetRoute");
  }
  const views = mod.__tautSsrMeta?.views ?? {};
  const render = tag === "Page" && Object.hasOwn(views, view_name) ? ownFunction(views[view_name].ssrFn) : undefined;
  if (tag === "Page" && !render) throw new Error("Missing SSR view for " + path);
  const folders = new Map();
  return {
    method: "GET",
    path,
    async handler(request) {
      const result = await run(pageRequest(request));
      if (result?.ok !== true) throw new Error("GET handler failed");
      if (tag === "File") return (await fileResponse(folders, result.value, request.req)) ?? notFound();
      if (!render) return textResponse(result.value);
      return new Response(render(result.value), { headers: { "content-type": "text/html; charset=utf-8" } });
    },
  };
}

// A public GET must never shadow an existing authenticated route.
function assertNoOverlap(publicRoute, routes) {
  const segs = parseRoutePath(publicRoute.path);
  for (const { method, path } of routes) {
    const others = parseRoutePath(path);
    if (method === "GET" && segs.length === others.length && isRest(segs) === isRest(others) &&
        segs.every((seg, i) => seg.dynamic || others[i].dynamic || seg.text === others[i].text)) {
      throw new Error("Overlapping GET routes: " + publicRoute.path + " and " + path);
    }
  }
}

/** Adapts a compiled `@auth_verifier(...)` function, which takes the bearer token as text. */
function requestVerifier(verify) {
  const isAsync = verify.constructor.name === "AsyncFunction";
  return async (req, scope) => {
    const token = (req.headers.get("authorization") ?? "").replace(/^bearer\s+/i, "");
    if (!isAsync) return verify(token);
    const unit = await loadAsyncUnit();
    return unit ? unit.runAsync((fiber) => verify(fiber, token), { signal: scope.signal }) : verify(null, token);
  };
}

async function importRouteModule(mods, root, spec) {
  if (!spec) throw new Error(`Invalid route module specifier: '${spec}'`);
  const hasExtension = /\.m?js$/.test(spec);
  const file = (await realpathInside(mods, root, spec)) ?? (hasExtension ? null : await realpathInside(mods, root, `${spec}.mjs`));
  if (!file) throw new Error(`Route module not found: '${spec}'`);
  const { pathToFileURL } = await import("node:url");
  return import(pathToFileURL(file).href);
}

/** The value of a Taut `Option`, or null for `None`. Other values stay as they are. */
const plainOption = (value) =>
  value?.tag === "None" || value?._tag === 0 ? null : value?.tag === "Some" || value?._tag === 1 ? ("value" in value ? value.value : value._0) : value;

// `Std.HttpServer.ServeOptions` has snake_case fields and Taut options; JS hosts pass camelCase and plain values.
function serverOptions(opts) {
  return Object.fromEntries(Object.entries(opts).map(([name, value]) => [
    name.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()),
    plainOption(value),
  ]));
}

/**
 * Serves compiled route modules from `baseDir`, by default the directory of this file: their `__tautHttpRoutes`, `remote fn`s,
 * `taut_get_routes()` and `__tautAuthVerifiers`, and `__tautSseRoutes` of hand-written modules. `close` drains, stops listening and flushes telemetry.
 */
export async function serveModules(baseDir, routeModules = [], opts = {}) {
  const mods = await loadFs();
  const root = await mods.fs.realpath(baseDir || import.meta.dirname);
  const { port, hostname, installSignalHandlers, gracefulShutdownMs = 5000, ...rest } = serverOptions(opts);
  const routes = [];
  const publicRoutes = [];
  const authVerifiers = {};
  for (const spec of routeModules) {
    const mod = await importRouteModule(mods, root, spec.trim());
    if (Object.hasOwn(mod, "taut_get_routes")) {
      const declared = await mod.taut_get_routes();
      if (declared?.ok !== true) throw new Error("Expected taut_get_routes() to return Array(Std.HttpServer.GetRoute)");
      for (const route of declared.value) {
        publicRoutes.push(route.tag === "App" ? await appGetRoute(mods, root, rest.staticDir?.trim(), mod, route) : publicGetRoute(mod, route));
      }
    }
    routes.push(...remoteRoutes(mod.__tautRemoteHandlers, rest.uploadLimits), ...(mod.__tautHttpRoutes ?? []), ...(mod.__tautSseRoutes ?? []).map((route) => ({ ...route, isStream: true })));
    for (const [name, verify] of Object.entries(mod.__tautAuthVerifiers ?? {})) authVerifiers[name] = requestVerifier(verify);
  }
  for (const route of publicRoutes) {
    assertNoOverlap(route, routes);
    routes.push(route);
  }

  const onDefect = ({ traceId, error }) => console.error(`Defect ${traceId}:`, error);
  const options = { healthPath: null, onDefect, ...rest, gracefulShutdownMs, baseDir: root, routes, authVerifiers };
  const handler = createTautHttpServer(options);
  // `Bun.serve` hides the raw request target, which the path traversal check of static files needs.
  const server = await serveHttp(handler, { port, hostname, preferNodeHttp: Boolean(options.staticDir) });

  const shutDown = async () => {
    process.off("SIGINT", close).off("SIGTERM", close);
    await handler.drain();
    await server.close();
    await handler.flushOtlp(Math.min(gracefulShutdownMs || 2000, 3000));
  };
  let closing;
  const close = () => (closing ??= shutDown());
  if (installSignalHandlers) process.on("SIGINT", close).on("SIGTERM", close);
  return { ...server, close };
}

let _nextServerId = 1;
const _runningServers = new Map();

export async function serve_modules_raw(baseDir, routeModules, opts) {
  try {
    const server = await serveModules(baseDir, routeModules, opts);
    const handle_id = _nextServerId++;
    _runningServers.set(handle_id, server);
    return { ok: true, handle_id, port: server.port, url: server.url, err_msg: "" };
  } catch (err) {
    return { ok: false, handle_id: 0, port: 0, url: "", err_msg: String(err?.message ?? err) };
  }
}

export async function close_running_server_raw(handleId) {
  const server = _runningServers.get(handleId);
  _runningServers.delete(handleId);
  await server?.close();
}
