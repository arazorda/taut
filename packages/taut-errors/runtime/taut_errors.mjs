// taut-errors — Server-side structured Cause/ExitCause error builder, Source Map v3 VLQ
// `.tt` stack-frame resolver, Secret/header redactor, and bounded drop-on-full reporter.

export const SECRET_REDACTED = "Secret(<redacted>)";

export const SENSITIVE_HEADERS = Object.freeze(new Set([
  "authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key",
  "x-auth-token", "x-csrf-token", "x-xsrf-token", "x-forwarded-authorization", "api-key",
]));

export const EXIT_CAUSE_KIND = Object.freeze({
  Succeeded: "Succeeded",
  ExpectedFail: "ExpectedFail",
  InterruptedCaller: "InterruptedCaller",
  InterruptedDeadline: "InterruptedDeadline",
  Defect: "Defect",
});

const TE = new TextEncoder();
const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < B64_CHARS.length; i++) B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;

const SENSITIVE_KEY_RE = /secret|password|passwd|token|api[_-]?key/i;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi;
const BASIC_AUTH_URL_RE = /([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi;
const URL_HEADER_NAMES = new Set(["referer", "referrer", "location"]);

// ---------------------------------------------------------------------------
// 1. Source Map v3 Base64-VLQ Codec & `.tt` Stack Frame Resolver
// ---------------------------------------------------------------------------

export function encodeVlq(value) {
  let vlq = value < 0 ? ((-Math.trunc(value)) << 1) | 1 : Math.trunc(value) << 1;
  let out = "";
  do {
    let digit = vlq & 31;
    vlq >>>= 5;
    if (vlq > 0) digit |= 32;
    out += B64_CHARS[digit];
  } while (vlq > 0);
  return out;
}

export function decodeVlq(str, index = 0) {
  let result = 0, shift = 0, pos = index;
  while (pos < str.length) {
    const code = str.charCodeAt(pos);
    const digit = code < 128 ? B64_LOOKUP[code] : -1;
    if (digit < 0) throw new RangeError(`Invalid Base64-VLQ character '${str[pos]}' at ${pos}`);
    pos++;
    result += (digit & 31) * (1 << shift);
    shift += 5;
    if ((digit & 32) === 0) {
      const mag = Math.floor(result / 2);
      return { value: (result & 1) === 1 ? -mag : mag, nextIndex: pos };
    }
    if (shift > 30) throw new RangeError("VLQ value overflow");
  }
  throw new RangeError("Unexpected end of VLQ input");
}

function joinSourceRoot(root, src) {
  if (!root) return src;
  if (!src) return root;
  if (src.startsWith("/") || /^[a-z]+:\/\//i.test(src)) return src;
  return root.endsWith("/") ? root + src : `${root}/${src}`;
}

export function parseSourceMapV3(mapOrJson) {
  const obj = typeof mapOrJson === "string" ? JSON.parse(mapOrJson) : mapOrJson;
  if (!obj || typeof obj !== "object" || obj.version !== 3 || typeof obj.mappings !== "string") {
    throw new Error("Invalid Source Map v3 payload");
  }
  const sourceRoot = typeof obj.sourceRoot === "string" ? obj.sourceRoot : "";
  const sources = (Array.isArray(obj.sources) ? obj.sources : []).map((s) => joinSourceRoot(sourceRoot, String(s ?? "")));
  const names = (Array.isArray(obj.names) ? obj.names : []).map((n) => String(n ?? ""));
  const sourcesContent = (Array.isArray(obj.sourcesContent) ? obj.sourcesContent : []).map((c) => (typeof c === "string" ? c : null));

  const { mappings } = obj;
  const lines = [];
  let srcIdx = 0, srcLine = 0, srcCol = 0, nameIdx = 0, pos = 0, genCol = 0;
  let curLine = [];

  while (pos <= mappings.length) {
    if (pos === mappings.length || mappings[pos] === ";") {
      curLine.sort((a, b) => a.genCol - b.genCol);
      lines.push(curLine);
      curLine = [];
      genCol = 0;
      pos++;
      continue;
    }
    if (mappings[pos] === ",") { pos++; continue; }

    const read = () => { const r = decodeVlq(mappings, pos); pos = r.nextIndex; return r.value; };
    genCol += read();
    if (pos >= mappings.length || mappings[pos] === "," || mappings[pos] === ";") {
      curLine.push({ genCol, srcIdx: -1, srcLine: -1, srcCol: -1, nameIdx: -1 });
      continue;
    }
    srcIdx += read();
    srcLine += read();
    srcCol += read();
    let segNameIdx = -1;
    if (pos < mappings.length && mappings[pos] !== "," && mappings[pos] !== ";") {
      nameIdx += read();
      segNameIdx = nameIdx;
    }
    curLine.push({ genCol, srcIdx, srcLine, srcCol, nameIdx: segNameIdx });
  }

  return Object.freeze({ version: 3, file: typeof obj.file === "string" ? obj.file : "", sourceRoot, sources, sourcesContent, names, lines });
}

export function resolveSourcePosition(parsedMap, genLine1Based, genCol1Based = 1) {
  if (!parsedMap?.lines?.length) return null;
  const lineIdx = Math.trunc(genLine1Based) - 1;
  if (lineIdx < 0) return null;
  const targetCol = Math.max(0, Math.trunc(genCol1Based) - 1);

  let seg = null;
  if (lineIdx < parsedMap.lines.length) {
    const segs = parsedMap.lines[lineIdx];
    if (segs?.length) {
      let lo = 0, hi = segs.length - 1, best = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (segs[mid].genCol <= targetCol) { best = mid; lo = mid + 1; }
        else hi = mid - 1;
      }
      if (segs[best].srcIdx >= 0) seg = segs[best];
    }
  }
  if (!seg) {
    for (let li = Math.min(lineIdx - 1, parsedMap.lines.length - 1); li >= 0; li--) {
      const segs = parsedMap.lines[li];
      const last = segs?.[segs.length - 1];
      if (last && last.srcIdx >= 0) { seg = last; break; }
    }
  }
  if (!seg || seg.srcIdx < 0 || seg.srcIdx >= parsedMap.sources.length) return null;

  const content = parsedMap.sourcesContent[seg.srcIdx];
  const srcLines = typeof content === "string" ? content.split("\n") : null;
  return {
    source: parsedMap.sources[seg.srcIdx],
    line: seg.srcLine + 1,
    column: seg.srcCol + 1,
    name: seg.nameIdx >= 0 && seg.nameIdx < parsedMap.names.length ? parsedMap.names[seg.nameIdx] : null,
    contextLine: srcLines && seg.srcLine >= 0 && seg.srcLine < srcLines.length ? srcLines[seg.srcLine] : null,
  };
}

function normalizeFrameFile(file) {
  let f = String(file ?? "").trim();
  if (f.startsWith("file://")) {
    try { f = decodeURIComponent(new URL(f).pathname); } catch { f = f.slice(7); }
  }
  return f;
}

function baseNameOf(p) {
  const s = normalizeFrameFile(p);
  const idx = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  return idx >= 0 ? s.slice(idx + 1) : s;
}

const STACK_PATTERNS = [
  [/^at\s+(?:async\s+)?(.+?)\s+\((.+?):(\d+):(\d+)\)$/, (m) => [m[1].trim(), m[2], m[3], m[4]]],
  [/^at\s+(.+?):(\d+):(\d+)$/, (m) => ["<anonymous>", m[1], m[2], m[3]]],
  [/^([^@\s]*)@(.+?):(\d+):(\d+)$/, (m) => [m[1].trim() || "<anonymous>", m[2], m[3], m[4]]],
  [/^((?:file:\/\/|\/|[A-Za-z]:\\).+?):(\d+):(\d+)$/, (m) => ["<anonymous>", m[1], m[2], m[3]]],
];

export function parseStackFrames(stackString, maxFrames = 64) {
  if (typeof stackString !== "string" || !stackString) return [];
  const frames = [];
  for (const rawLine of stackString.split("\n")) {
    if (frames.length >= maxFrames) break;
    const line = rawLine.trim();
    if (!line) continue;
    for (const [re, extract] of STACK_PATTERNS) {
      const m = re.exec(line);
      if (m) {
        const [fn, file, ln, col] = extract(m);
        frames.push({ fn, file: normalizeFrameFile(file), line: Number(ln), column: Number(col), raw: line });
        break;
      }
    }
  }
  return frames;
}

export function createSourceMapRegistry() {
  const byFull = new Map();
  const byBase = new Map();

  function register(fileKey, mapOrJson) {
    const parsed = Array.isArray(mapOrJson?.lines) ? mapOrJson : parseSourceMapV3(mapOrJson);
    const norm = normalizeFrameFile(fileKey || parsed.file);
    if (norm) { byFull.set(norm, parsed); byBase.set(baseNameOf(norm), parsed); }
    if (parsed.file) byBase.set(baseNameOf(parsed.file), parsed);
    return parsed;
  }

  const findMap = (filePath) => {
    const norm = normalizeFrameFile(filePath);
    return byFull.get(norm) ?? byBase.get(baseNameOf(norm)) ?? null;
  };

  function resolveFrame(frame) {
    if (!frame || typeof frame !== "object") return frame;
    const pos = resolveSourcePosition(findMap(frame.file), frame.line, frame.column);
    if (!pos) return { ...frame, mapped: false };
    return {
      ...frame, mapped: true,
      sourceFile: pos.source, sourceLine: pos.line, sourceColumn: pos.column,
      sourceName: pos.name || frame.fn, contextLine: pos.contextLine,
      generatedFile: frame.file, generatedLine: frame.line, generatedColumn: frame.column,
    };
  }

  return {
    register, findMap, resolveFrame,
    resolveStack: (stackString, maxFrames = 64) => parseStackFrames(stackString, maxFrames).map(resolveFrame),
    size: () => byFull.size,
  };
}

// ---------------------------------------------------------------------------
// 2. Secret Redaction & Sensitive HTTP Header Scrubbing
// ---------------------------------------------------------------------------

const isSecretWrapper = (v) => v !== null && typeof v === "object" && (Object.hasOwn(v, "_tautSecret") || Object.hasOwn(v, "_secret"));
const unwrapSecret = (v) => (isSecretWrapper(v) ? String(v._secret ?? v.value ?? "") : String(v ?? ""));
const isSensitiveKey = (k) => SENSITIVE_HEADERS.has(k.toLowerCase()) || SENSITIVE_KEY_RE.test(k);

function normalizeSecretList(secretValues) {
  if (!secretValues) return [];
  const rawList = Array.isArray(secretValues) ? secretValues : typeof secretValues[Symbol.iterator] === "function" ? Array.from(secretValues) : [];
  return rawList.map(unwrapSecret).filter(Boolean).sort((a, b) => b.length - a.length);
}

export function redactString(input, secretValues = []) {
  let out = String(input ?? "");
  for (const s of normalizeSecretList(secretValues)) {
    if (out.includes(s)) out = out.split(s).join(SECRET_REDACTED);
  }
  return out.replace(BEARER_RE, `Bearer ${SECRET_REDACTED}`).replace(BASIC_AUTH_URL_RE, `$1$2:${SECRET_REDACTED}@`);
}

export function sanitizeUrl(rawUrl, secretValues = [], opts = {}) {
  if (isSecretWrapper(rawUrl)) return SECRET_REDACTED;
  let out = String(rawUrl ?? "");
  if (!out) return "";
  if (opts.stripUrlFragment !== false) { const i = out.indexOf("#"); if (i >= 0) out = out.slice(0, i); }
  if (opts.stripUrlQuery !== false) { const i = out.indexOf("?"); if (i >= 0) out = out.slice(0, i); }
  return redactString(out, secretValues);
}

export function redactSecrets(value, secretValues = [], maxDepth = 8) {
  const seen = new WeakSet();
  const secrets = normalizeSecretList(secretValues);
  const walk = (v, depth) => {
    if (v === null || v === undefined) return v;
    if (isSecretWrapper(v)) return SECRET_REDACTED;
    const t = typeof v;
    if (t === "string") return redactString(v, secrets);
    if (t === "number" || t === "boolean") return v;
    if (t === "bigint") return v.toString();
    if (t !== "object") return undefined;
    if (depth >= maxDepth) return "[Truncated]";
    if (seen.has(v)) return "[Circular]";
    seen.add(v);
    if (Array.isArray(v)) return v.slice(0, 128).map((item) => walk(item, depth + 1));
    const out = {};
    let count = 0;
    for (const [k, val] of Object.entries(v)) {
      if (count++ >= 128) break;
      out[k] = isSensitiveKey(k) ? SECRET_REDACTED : walk(val, depth + 1);
    }
    return out;
  };
  return walk(value, 0);
}

export function scrubHttpHeaders(headers, extraSensitive = [], secretValues = [], opts = {}) {
  const extra = new Set(Array.isArray(extraSensitive) ? extraSensitive.map((h) => String(h).toLowerCase()) : []);
  const secrets = normalizeSecretList(secretValues);
  const out = {};
  if (!headers) return out;
  const entries = typeof headers.entries === "function" ? Array.from(headers.entries()) : typeof headers === "object" ? Object.entries(headers) : [];
  for (const [k, v] of entries) {
    const lk = String(k).toLowerCase();
    if (SENSITIVE_HEADERS.has(lk) || extra.has(lk)) continue;
    out[lk] = isSecretWrapper(v) ? SECRET_REDACTED
      : URL_HEADER_NAMES.has(lk) ? sanitizeUrl(v, secrets, opts).slice(0, 512)
      : redactString(v, secrets).slice(0, 512);
  }
  return out;
}

function sanitizeBreadcrumbs(breadcrumbs, secretValues = [], opts = {}) {
  if (!Array.isArray(breadcrumbs)) return undefined;
  const maxBreadcrumbs = Math.max(0, Math.min(100, Math.trunc(opts.maxBreadcrumbs ?? 30)));
  const secrets = normalizeSecretList(secretValues);
  return breadcrumbs.slice(-maxBreadcrumbs).map((raw) => {
    if (!raw || typeof raw !== "object") return { message: redactString(raw, secrets) };
    const out = {};
    for (const [k, val] of Object.entries(raw)) {
      if (k === "url") out.url = sanitizeUrl(val, secrets, opts);
      else if (k === "data" && val && typeof val === "object" && !Array.isArray(val) && !isSecretWrapper(val)) {
        const cleanData = {};
        for (const [dk, dv] of Object.entries(val)) {
          cleanData[dk] = (dk === "url" || dk === "from" || dk === "to") ? sanitizeUrl(dv, secrets, opts)
            : isSensitiveKey(dk) ? SECRET_REDACTED
            : redactSecrets(dv, secrets, 4);
        }
        out.data = cleanData;
      } else out[k] = redactSecrets(val, secrets, 4);
    }
    return out;
  });
}

export function redactEventPayload(event, secretValues = [], opts = {}) {
  if (!event || typeof event !== "object") return event;
  const secrets = normalizeSecretList(secretValues);
  const seen = new WeakSet();
  const walk = (v, depth, parentKey) => {
    if (v === null || v === undefined) return v;
    if (isSecretWrapper(v)) return SECRET_REDACTED;
    const t = typeof v;
    if (t === "string") return parentKey === "url" ? sanitizeUrl(v, secrets, opts) : redactString(v, secrets);
    if (t === "number" || t === "boolean") return v;
    if (t === "bigint") return v.toString();
    if (t !== "object") return undefined;
    if (depth >= 12) return "[Truncated]";
    if (seen.has(v)) return "[Circular]";
    seen.add(v);
    if (Array.isArray(v)) return v.slice(0, 128).map((item) => walk(item, depth + 1, ""));
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (k === "headers" && parentKey === "request") out.headers = scrubHttpHeaders(val, opts.sensitiveHeaders, secrets, opts);
      else if (k === "breadcrumbs" && Array.isArray(val)) out.breadcrumbs = sanitizeBreadcrumbs(val, secrets, opts);
      else if (k === "tags" || k === "extra") out[k] = redactSecrets(val, secrets, k === "tags" ? 3 : 6);
      else if (k === "url") out.url = sanitizeUrl(val, secrets, opts);
      else if (isSensitiveKey(k)) out[k] = SECRET_REDACTED;
      else out[k] = walk(val, depth + 1, k);
    }
    return out;
  };
  return walk(event, 0, "");
}

// ---------------------------------------------------------------------------
// 3. Structured Cause / ExitCause Event Builder & Wire Encoders
// ---------------------------------------------------------------------------

function genEventId() {
  const b = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") globalThis.crypto.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = (Math.random() * 256) | 0;
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

function normalizeExitCause(exitCause, error) {
  if (exitCause && typeof exitCause === "object") {
    if (typeof exitCause.kind === "string") return { ...exitCause };
    if (exitCause.tag === "Succeeded") return { kind: EXIT_CAUSE_KIND.Succeeded };
    if (exitCause.tag === "Failed") return { kind: EXIT_CAUSE_KIND.ExpectedFail, code: String(exitCause._0 ?? exitCause.code ?? "") };
    if (exitCause.tag === "Interrupted") {
      const ik = String(exitCause._0?.tag ?? exitCause._0 ?? "Caller");
      return { kind: ik === "Deadline" ? EXIT_CAUSE_KIND.InterruptedDeadline : EXIT_CAUSE_KIND.InterruptedCaller, interrupt: ik };
    }
    if (exitCause.tag === "Defected") return { kind: EXIT_CAUSE_KIND.Defect, tag: String(exitCause._0 ?? exitCause.tag ?? "Defect") };
  }
  if (error?._tautInterrupt) return { kind: EXIT_CAUSE_KIND.InterruptedCaller, interrupt: "Caller" };
  if (error?._tautFail) return { kind: EXIT_CAUSE_KIND.ExpectedFail, code: String(error.tag ?? error.code ?? "Fail") };
  return { kind: EXIT_CAUSE_KIND.Defect, tag: String(error?.name ?? "Error") };
}

export function buildCauseEvent(input = {}, opts = {}) {
  const secretValues = opts.secretValues ?? input.secretValues ?? [];
  const sourceMaps = opts.sourceMaps ?? input.sourceMaps ?? null;
  const maxFrames = Math.max(1, Math.min(128, Math.trunc(opts.maxFrames ?? 64)));
  const err = input.error instanceof Error || (input.error && typeof input.error === "object") ? input.error : null;

  const exitCause = normalizeExitCause(input.exitCause, err);
  const message = redactString(input.message ?? err?.message ?? exitCause.tag ?? exitCause.code ?? "Unknown server defect", secretValues);
  const rawType = String(input.type ?? err?.name ?? exitCause.tag ?? exitCause.kind ?? "TautDefect");
  const stackStr = typeof input.stack === "string" ? input.stack : typeof err?.stack === "string" ? err.stack : "";
  const frames = (sourceMaps ? sourceMaps.resolveStack(stackStr, maxFrames) : parseStackFrames(stackStr, maxFrames).map((f) => ({ ...f, mapped: false })))
    .map((f) => ({
      fn: redactString(f.sourceName || f.fn || "<anonymous>", secretValues),
      file: f.mapped ? f.sourceFile : f.file,
      line: f.mapped ? f.sourceLine : f.line,
      column: f.mapped ? f.sourceColumn : f.column,
      mapped: Boolean(f.mapped),
      ...(f.mapped ? { generated_file: baseNameOf(f.generatedFile), generated_line: f.generatedLine, generated_column: f.generatedColumn } : {}),
      ...(f.contextLine != null ? { context_line: redactString(f.contextLine, secretValues) } : {}),
    }));

  const suppressed = Array.isArray(err?.suppressed)
    ? err.suppressed.slice(0, 16).map((s) => ({ type: String(s?.name ?? "Error"), message: redactString(s?.message ?? String(s), secretValues) }))
    : [];

  const event = {
    event_id: input.eventId || genEventId(),
    timestamp: new Date(typeof opts.now === "function" ? opts.now() : Date.now()).toISOString(),
    level: input.level || (exitCause.kind === EXIT_CAUSE_KIND.ExpectedFail ? "warning" : "error"),
    service: String(opts.serviceName ?? input.serviceName ?? "taut-service"),
    environment: String(opts.environment ?? input.environment ?? "production"),
    release: String(opts.release ?? input.release ?? ""),
    trace_id: String(input.traceId ?? ""),
    span_id: String(input.spanId ?? ""),
    exit_cause: exitCause,
    cause: { kind: exitCause.kind, type: rawType, message, suppressed },
    exception: { type: rawType, value: message, frames },
    ...(input.request ? {
      request: {
        method: String(input.request.method ?? "GET").toUpperCase(),
        url: sanitizeUrl(input.request.url ?? "", secretValues, opts),
        headers: scrubHttpHeaders(input.request.headers, opts.sensitiveHeaders, secretValues, opts),
      },
    } : {}),
    ...(Array.isArray(input.breadcrumbs) ? { breadcrumbs: sanitizeBreadcrumbs(input.breadcrumbs, secretValues, opts) } : {}),
    tags: redactSecrets(input.tags ?? {}, secretValues, 3),
    extra: redactSecrets(input.extra ?? {}, secretValues, 6),
  };
  return redactEventPayload(event, secretValues, opts);
}

export const toClientSafeError = (event) => Object.freeze({
  error: "InternalServerError",
  event_id: String(event?.event_id ?? ""),
  trace_id: String(event?.trace_id ?? ""),
});

export function formatSentryEnvelope(event, opts = {}) {
  const safe = opts.secretValues?.length ? redactEventPayload(event, opts.secretValues, opts) : event;
  const bodyJson = JSON.stringify({
    event_id: safe.event_id,
    timestamp: safe.timestamp,
    platform: "javascript",
    level: safe.level,
    server_name: safe.service,
    environment: safe.environment,
    ...(safe.release ? { release: safe.release } : {}),
    tags: { ...safe.tags, ...(safe.trace_id ? { "taut.trace_id": safe.trace_id } : {}), "taut.exit_cause": safe.exit_cause.kind },
    extra: safe.extra,
    ...(safe.request ? { request: safe.request } : {}),
    ...(Array.isArray(safe.breadcrumbs) ? { breadcrumbs: { values: safe.breadcrumbs } } : {}),
    contexts: { taut_cause: safe.cause, ...(safe.trace_id ? { trace: { trace_id: safe.trace_id, span_id: safe.span_id } } : {}) },
    exception: {
      values: [{
        type: safe.exception.type,
        value: safe.exception.value,
        stacktrace: {
          frames: [...safe.exception.frames].reverse().map((f) => ({
            filename: f.file, function: f.fn, lineno: f.line, colno: f.column,
            in_app: f.mapped || !String(f.file).includes("node_modules"),
            ...(f.context_line !== undefined ? { context_line: f.context_line } : {}),
          })),
        },
      }],
    },
  });
  const envHeader = JSON.stringify({ event_id: safe.event_id, sent_at: safe.timestamp, ...(opts.dsn ? { dsn: String(opts.dsn) } : {}) });
  const itemHeader = JSON.stringify({ type: "event", content_type: "application/json", length: TE.encode(bodyJson).byteLength });
  return `${envHeader}\n${itemHeader}\n${bodyJson}\n`;
}

export function formatWebhookPayload(event, opts = {}) {
  const safe = opts?.secretValues?.length ? redactEventPayload(event, opts.secretValues, opts) : event;
  return JSON.stringify({ schema: "taut.error.v1", ...safe });
}

export function createErrorReporter(opts = {}) {
  const endpoint = String(opts.endpoint ?? "");
  const format = opts.format === "sentry" ? "sentry" : "webhook";
  const maxQueueSize = Math.max(1, Math.min(4096, Math.trunc(opts.maxQueueSize ?? 256)));
  const timeoutMs = Math.max(100, Math.min(15000, Math.trunc(opts.timeoutMs ?? 3000)));
  const fetchFn = opts.fetch || globalThis.fetch;
  const now = opts.now || Date.now;

  const buf = new Array(maxQueueSize);
  let head = 0, qSize = 0, inFlight = null, closed = false;
  const statsObj = { captured: 0, exported: 0, droppedFull: 0, failedExports: 0, skippedSucceeded: 0 };

  const baseHeaders = { "content-type": format === "sentry" ? "application/x-sentry-envelope" : "application/json; charset=utf-8" };
  if (opts.headers && typeof opts.headers === "object") {
    for (const [k, v] of Object.entries(opts.headers)) baseHeaders[k] = unwrapSecret(v);
  }
  if (opts.authHeader) baseHeaders[opts.authHeaderName || "authorization"] = unwrapSecret(opts.authHeader);

  const getStats = () => ({ ...statsObj, queued: qSize, closed });

  async function sendEvent(ev, deadlineAt) {
    if (!endpoint || typeof fetchFn !== "function") { statsObj.failedExports++; return false; }
    const body = format === "sentry" ? formatSentryEnvelope(ev, { dsn: opts.dsn }) : formatWebhookPayload(ev);
    const wait = deadlineAt > 0 ? Math.min(timeoutMs, Math.max(50, deadlineAt - now())) : timeoutMs;
    const ac = typeof AbortController === "function" ? new AbortController() : null;
    const t = ac ? setTimeout(() => ac.abort(), wait) : null;
    t?.unref?.();
    try {
      const res = await fetchFn(endpoint, { method: "POST", headers: baseHeaders, body, redirect: "error", ...(ac ? { signal: ac.signal } : {}) });
      if (res.ok) { statsObj.exported++; return true; }
      statsObj.failedExports++;
      return false;
    } catch {
      statsObj.failedExports++;
      return false;
    } finally {
      if (t) clearTimeout(t);
    }
  }

  function flushAsync(deadlineMs = 3000) {
    const dl = now() + Math.max(20, Math.trunc(deadlineMs));
    return (inFlight ??= (async () => {
      let timedOut = false;
      while (qSize > 0) {
        if (now() >= dl) { timedOut = true; break; }
        const ev = buf[head];
        buf[head] = undefined;
        head = (head + 1) % maxQueueSize;
        qSize--;
        await sendEvent(ev, dl);
      }
      inFlight = null;
      return { ok: !timedOut, timedOut, stats: getStats() };
    })());
  }

  function capture(input) {
    try {
      const ev = input && typeof input === "object" && input.event_id && input.exception
        ? redactEventPayload(input, opts.secretValues ?? [], opts)
        : buildCauseEvent(input, opts);
      if (ev.exit_cause?.kind === EXIT_CAUSE_KIND.Succeeded) { statsObj.skippedSucceeded++; return { accepted: false, reason: "SucceededSkipped", event: ev }; }
      if (closed) { statsObj.droppedFull++; return { accepted: false, reason: "ReporterClosed", event: ev }; }
      if (qSize >= maxQueueSize) { statsObj.droppedFull++; return { accepted: false, reason: "QueueFullDropped", event: ev }; }
      buf[(head + qSize++) % maxQueueSize] = ev;
      statsObj.captured++;
      if (opts.autoFlush !== false && endpoint) void flushAsync(timeoutMs);
      return { accepted: true, reason: "Enqueued", event: ev };
    } catch {
      statsObj.droppedFull++;
      return { accepted: false, reason: "InternalErrorSwallowed", event: null };
    }
  }

  return {
    capture,
    captureExitCause: (exitCause, ctx = {}) => capture({ ...ctx, exitCause }),
    flushAsync,
    async shutdown(deadlineMs = 3000) { const res = await flushAsync(deadlineMs); closed = true; return res; },
    stats: getStats,
  };
}
