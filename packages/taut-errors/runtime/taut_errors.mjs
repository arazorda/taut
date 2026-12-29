// taut-errors — Zero-dependency server-side structured Cause/ExitCause error builder,
// Source Map v3 Base64-VLQ `.tt` stack-frame resolver, Secret/header redactor, and
// bounded drop-on-full Sentry-envelope / JSON webhook reporter (realm server ONLY).

export const SECRET_REDACTED = "Secret(<redacted>)";

export const SENSITIVE_HEADERS = Object.freeze(
  new Set([
    "authorization",
    "proxy-authorization",
    "cookie",
    "set-cookie",
    "x-api-key",
    "x-auth-token",
    "x-csrf-token",
    "x-xsrf-token",
    "x-forwarded-authorization",
    "api-key",
  ]),
);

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

// ---------------------------------------------------------------------------
// 1. Source Map Revision 3 Base64-VLQ Decoder & `.tt` Stack Frame Resolver
// ---------------------------------------------------------------------------

/**
 * Encodes a signed integer into Source Map v3 Base64-VLQ.
 */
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

/**
 * Decodes one Source Map v3 Base64-VLQ signed integer starting at `index`.
 */
export function decodeVlq(str, index = 0) {
  let result = 0;
  let shift = 0;
  let pos = index;
  while (pos < str.length) {
    const code = str.charCodeAt(pos);
    if (code >= 128) throw new RangeError(`Invalid Base64-VLQ character at ${pos}`);
    const digit = B64_LOOKUP[code];
    if (digit < 0) throw new RangeError(`Invalid Base64-VLQ character '${str[pos]}' at ${pos}`);
    pos++;
    const cont = (digit & 32) !== 0;
    result += (digit & 31) * (1 << shift);
    shift += 5;
    if (!cont) {
      const neg = (result & 1) === 1;
      const mag = Math.floor(result / 2);
      return { value: neg ? -mag : mag, nextIndex: pos };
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

/**
 * Parses a Source Map v3 JSON string or object into an indexed line/segment table.
 */
export function parseSourceMapV3(mapOrJson) {
  const obj = typeof mapOrJson === "string" ? JSON.parse(mapOrJson) : mapOrJson;
  if (!obj || typeof obj !== "object" || obj.version !== 3 || typeof obj.mappings !== "string") {
    throw new Error("Invalid Source Map v3 payload");
  }
  const sourceRoot = typeof obj.sourceRoot === "string" ? obj.sourceRoot : "";
  const rawSources = Array.isArray(obj.sources) ? obj.sources.map((s) => String(s ?? "")) : [];
  const sources = rawSources.map((s) => joinSourceRoot(sourceRoot, s));
  const names = Array.isArray(obj.names) ? obj.names.map((n) => String(n ?? "")) : [];
  const sourcesContent = Array.isArray(obj.sourcesContent)
    ? obj.sourcesContent.map((c) => (typeof c === "string" ? c : null))
    : [];

  const mappings = obj.mappings;
  const lines = [];
  let srcIdx = 0;
  let srcLine = 0;
  let srcCol = 0;
  let nameIdx = 0;

  let pos = 0;
  let curLine = [];
  let genCol = 0;

  while (pos <= mappings.length) {
    if (pos === mappings.length || mappings[pos] === ";") {
      curLine.sort((a, b) => a.genCol - b.genCol);
      lines.push(curLine);
      curLine = [];
      genCol = 0;
      pos++;
      continue;
    }
    if (mappings[pos] === ",") {
      pos++;
      continue;
    }
    // Decode 1, 4, or 5 VLQ fields
    const f0 = decodeVlq(mappings, pos);
    pos = f0.nextIndex;
    genCol += f0.value;

    if (pos >= mappings.length || mappings[pos] === "," || mappings[pos] === ";") {
      curLine.push({ genCol, srcIdx: -1, srcLine: -1, srcCol: -1, nameIdx: -1 });
      continue;
    }
    const f1 = decodeVlq(mappings, pos);
    pos = f1.nextIndex;
    srcIdx += f1.value;

    const f2 = decodeVlq(mappings, pos);
    pos = f2.nextIndex;
    srcLine += f2.value;

    const f3 = decodeVlq(mappings, pos);
    pos = f3.nextIndex;
    srcCol += f3.value;

    let segNameIdx = -1;
    if (pos < mappings.length && mappings[pos] !== "," && mappings[pos] !== ";") {
      const f4 = decodeVlq(mappings, pos);
      pos = f4.nextIndex;
      nameIdx += f4.value;
      segNameIdx = nameIdx;
    }
    curLine.push({ genCol, srcIdx, srcLine, srcCol, nameIdx: segNameIdx });
  }

  return Object.freeze({
    version: 3,
    file: typeof obj.file === "string" ? obj.file : "",
    sourceRoot,
    sources,
    sourcesContent,
    names,
    lines,
  });
}

/**
 * Resolves a 1-based generated `(line, column)` position back to 1-based `.tt`
 * source coordinates using binary search over decoded VLQ v3 segments.
 */
export function resolveSourcePosition(parsedMap, genLine1Based, genCol1Based = 1) {
  if (!parsedMap || !Array.isArray(parsedMap.lines) || parsedMap.lines.length === 0) return null;
  const lineIdx = Math.trunc(genLine1Based) - 1;
  if (lineIdx < 0) return null;
  const targetCol = Math.max(0, Math.trunc(genCol1Based) - 1);

  const lookupLine = (li, col) => {
    const segs = parsedMap.lines[li];
    if (!segs || segs.length === 0) return null;
    let lo = 0;
    let hi = segs.length - 1;
    let best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (segs[mid].genCol <= col) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (best < 0) best = 0;
    const seg = segs[best];
    return seg.srcIdx >= 0 ? seg : null;
  };

  let seg = lineIdx < parsedMap.lines.length ? lookupLine(lineIdx, targetCol) : null;
  // Fallback: if the exact generated line had no direct span (including trailing body lines
  // past the last mapped declaration line in Source Map v3), walk backward to nearest mapping.
  if (!seg) {
    const startLi = Math.min(lineIdx - 1, parsedMap.lines.length - 1);
    for (let li = startLi; li >= 0; li--) {
      const segs = parsedMap.lines[li];
      if (segs && segs.length > 0) {
        const last = segs[segs.length - 1];
        if (last.srcIdx >= 0) {
          seg = last;
          break;
        }
      }
    }
  }
  if (!seg || seg.srcIdx < 0 || seg.srcIdx >= parsedMap.sources.length) return null;

  const source = parsedMap.sources[seg.srcIdx];
  const srcLine1 = seg.srcLine + 1;
  const srcCol1 = seg.srcCol + 1;
  const name = seg.nameIdx >= 0 && seg.nameIdx < parsedMap.names.length ? parsedMap.names[seg.nameIdx] : null;
  let contextLine = null;
  const content = parsedMap.sourcesContent[seg.srcIdx];
  if (typeof content === "string") {
    const srcLines = content.split("\n");
    if (seg.srcLine >= 0 && seg.srcLine < srcLines.length) {
      contextLine = srcLines[seg.srcLine];
    }
  }
  return { source, line: srcLine1, column: srcCol1, name, contextLine };
}

function normalizeFrameFile(file) {
  let f = String(file ?? "").trim();
  if (f.startsWith("file://")) {
    try {
      f = decodeURIComponent(new URL(f).pathname);
    } catch {
      f = f.slice(7);
    }
  }
  return f;
}

function baseNameOf(p) {
  const s = normalizeFrameFile(p);
  const idx = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  return idx >= 0 ? s.slice(idx + 1) : s;
}

/**
 * Parses V8 (Node/Chrome) and JSC (Bun/Safari) JS stack traces into structured frames.
 */
export function parseStackFrames(stackString, maxFrames = 64) {
  if (typeof stackString !== "string" || !stackString) return [];
  const frames = [];
  const lines = stackString.split("\n");
  for (const rawLine of lines) {
    if (frames.length >= maxFrames) break;
    const line = rawLine.trim();
    if (!line) continue;

    // V8: `at fnName (file:line:col)` or `at async fnName (file:line:col)`
    let m = /^at\s+(?:async\s+)?(.+?)\s+\((.+?):(\d+):(\d+)\)$/.exec(line);
    if (m) {
      frames.push({
        fn: m[1].trim(),
        file: normalizeFrameFile(m[2]),
        line: Number(m[3]),
        column: Number(m[4]),
        raw: line,
      });
      continue;
    }
    // V8 anonymous: `at file:line:col`
    m = /^at\s+(.+?):(\d+):(\d+)$/.exec(line);
    if (m) {
      frames.push({
        fn: "<anonymous>",
        file: normalizeFrameFile(m[1]),
        line: Number(m[2]),
        column: Number(m[3]),
        raw: line,
      });
      continue;
    }
    // JSC / Bun: `fnName@file:line:col` or `@file:line:col`
    m = /^([^@\s]*)@(.+?):(\d+):(\d+)$/.exec(line);
    if (m) {
      frames.push({
        fn: m[1].trim() || "<anonymous>",
        file: normalizeFrameFile(m[2]),
        line: Number(m[3]),
        column: Number(m[4]),
        raw: line,
      });
      continue;
    }
    // JSC / Bun bare `file:line:col`
    m = /^((?:file:\/\/|\/|[A-Za-z]:\\).+?):(\d+):(\d+)$/.exec(line);
    if (m) {
      frames.push({
        fn: "<anonymous>",
        file: normalizeFrameFile(m[1]),
        line: Number(m[2]),
        column: Number(m[3]),
        raw: line,
      });
    }
  }
  return frames;
}

/**
 * Server-only Source Map v3 registry resolving compiled `.mjs` stack frames
 * back to original `.tt` files, lines, columns, and symbol names.
 */
export function createSourceMapRegistry() {
  const byFull = new Map();
  const byBase = new Map();

  function register(fileKey, mapOrJson) {
    const parsed = mapOrJson && Array.isArray(mapOrJson.lines) ? mapOrJson : parseSourceMapV3(mapOrJson);
    const norm = normalizeFrameFile(fileKey || parsed.file);
    if (norm) {
      byFull.set(norm, parsed);
      byBase.set(baseNameOf(norm), parsed);
    }
    if (parsed.file) {
      byBase.set(baseNameOf(parsed.file), parsed);
    }
    return parsed;
  }

  function findMap(filePath) {
    const norm = normalizeFrameFile(filePath);
    if (byFull.has(norm)) return byFull.get(norm);
    const base = baseNameOf(norm);
    if (byBase.has(base)) return byBase.get(base);
    return null;
  }

  function resolveFrame(frame) {
    if (!frame || typeof frame !== "object") return frame;
    const map = findMap(frame.file);
    if (!map) return { ...frame, mapped: false };
    const pos = resolveSourcePosition(map, frame.line, frame.column);
    if (!pos) return { ...frame, mapped: false };
    return {
      ...frame,
      mapped: true,
      sourceFile: pos.source,
      sourceLine: pos.line,
      sourceColumn: pos.column,
      sourceName: pos.name || frame.fn,
      contextLine: pos.contextLine,
      generatedFile: frame.file,
      generatedLine: frame.line,
      generatedColumn: frame.column,
    };
  }

  function resolveStack(stackString, maxFrames = 64) {
    return parseStackFrames(stackString, maxFrames).map(resolveFrame);
  }

  return { register, findMap, resolveFrame, resolveStack, size: () => byFull.size };
}

// ---------------------------------------------------------------------------
// 2. Secret Redaction & Sensitive HTTP Header Scrubbing
// ---------------------------------------------------------------------------

function isSecretWrapper(v) {
  return v !== null && typeof v === "object" && (Object.hasOwn(v, "_tautSecret") || Object.hasOwn(v, "_secret"));
}

const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi;
const BASIC_AUTH_URL_RE = /([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi;
const URL_HEADER_NAMES = new Set(["referer", "referrer", "location"]);

function normalizeSecretList(secretValues) {
  if (!secretValues) return [];
  const rawList = Array.isArray(secretValues)
    ? secretValues
    : typeof secretValues[Symbol.iterator] === "function"
      ? Array.from(secretValues)
      : [];
  const out = [];
  for (const raw of rawList) {
    const s = isSecretWrapper(raw) ? String(raw._secret ?? raw.value ?? "") : String(raw ?? "");
    if (s.length > 0) out.push(s);
  }
  out.sort((a, b) => b.length - a.length);
  return out;
}

export function redactString(input, secretValues = []) {
  let out = String(input ?? "");
  const secrets = normalizeSecretList(secretValues);
  for (const s of secrets) {
    if (out.includes(s)) {
      out = out.split(s).join(SECRET_REDACTED);
    }
  }
  out = out.replace(BEARER_RE, `Bearer ${SECRET_REDACTED}`);
  out = out.replace(BASIC_AUTH_URL_RE, `$1$2:${SECRET_REDACTED}@`);
  return out;
}

/**
 * Strips query strings (`?...`) and URL fragments (`#...`) by default and
 * redacts credentials / registered secrets from request or breadcrumb URLs.
 */
export function sanitizeUrl(rawUrl, secretValues = [], opts = {}) {
  if (isSecretWrapper(rawUrl)) return SECRET_REDACTED;
  let out = String(rawUrl ?? "");
  if (!out) return "";
  const stripFragment = opts.stripUrlFragment !== false;
  const stripQuery = opts.stripUrlQuery !== false;
  if (stripFragment) {
    const hashIdx = out.indexOf("#");
    if (hashIdx >= 0) out = out.slice(0, hashIdx);
  }
  if (stripQuery) {
    const qIdx = out.indexOf("?");
    if (qIdx >= 0) out = out.slice(0, qIdx);
  }
  return redactString(out, secretValues);
}

/**
 * Recursively clones & redacts Taut `Secret` wrappers and registered secret values.
 */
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
    if (Array.isArray(v)) {
      return v.slice(0, 128).map((item) => walk(item, depth + 1));
    }
    const out = {};
    let count = 0;
    for (const [k, val] of Object.entries(v)) {
      if (count++ >= 128) break;
      if (SENSITIVE_HEADERS.has(k.toLowerCase()) || /secret|password|passwd|token|api[_-]?key/i.test(k)) {
        out[k] = SECRET_REDACTED;
      } else {
        out[k] = walk(val, depth + 1);
      }
    }
    return out;
  };
  return walk(value, 0);
}

/**
 * Strips/redacts sensitive HTTP headers (case-insensitive) so cookies, Bearer tokens,
 * API keys, and CSRF tokens NEVER leave the process in error events.
 */
export function scrubHttpHeaders(headers, extraSensitive = [], secretValues = [], opts = {}) {
  const extra = new Set(Array.isArray(extraSensitive) ? extraSensitive.map((h) => String(h).toLowerCase()) : []);
  const secrets = normalizeSecretList(secretValues);
  const out = {};
  if (!headers) return out;
  const entries =
    typeof headers.entries === "function"
      ? Array.from(headers.entries())
      : typeof headers === "object"
        ? Object.entries(headers)
        : [];
  for (const [k, v] of entries) {
    const lk = String(k).toLowerCase();
    if (SENSITIVE_HEADERS.has(lk) || extra.has(lk)) {
      // Explicitly omit sensitive headers (never transmit raw credential values).
      continue;
    }
    if (isSecretWrapper(v)) {
      out[lk] = SECRET_REDACTED;
    } else if (URL_HEADER_NAMES.has(lk)) {
      out[lk] = sanitizeUrl(v, secrets, opts).slice(0, 512);
    } else {
      out[lk] = redactString(v, secrets).slice(0, 512);
    }
  }
  return out;
}

function sanitizeBreadcrumbs(breadcrumbs, secretValues = [], opts = {}) {
  if (!Array.isArray(breadcrumbs)) return undefined;
  const maxBreadcrumbs = Math.max(0, Math.min(100, Math.trunc(opts.maxBreadcrumbs ?? 30)));
  const secrets = normalizeSecretList(secretValues);
  return breadcrumbs.slice(-maxBreadcrumbs).map((raw) => {
    if (!raw || typeof raw !== "object") {
      return { message: redactString(raw, secrets) };
    }
    const out = {};
    for (const [k, val] of Object.entries(raw)) {
      if (k === "url") {
        out.url = sanitizeUrl(val, secrets, opts);
      } else if (k === "data" && val && typeof val === "object" && !Array.isArray(val) && !isSecretWrapper(val)) {
        const cleanData = {};
        for (const [dk, dv] of Object.entries(val)) {
          if (dk === "url" || dk === "from" || dk === "to") {
            cleanData[dk] = sanitizeUrl(dv, secrets, opts);
          } else if (SENSITIVE_HEADERS.has(dk.toLowerCase()) || /secret|password|passwd|token|api[_-]?key/i.test(dk)) {
            cleanData[dk] = SECRET_REDACTED;
          } else {
            cleanData[dk] = redactSecrets(dv, secrets, 4);
          }
        }
        out.data = cleanData;
      } else {
        out[k] = redactSecrets(val, secrets, 4);
      }
    }
    return out;
  });
}

/**
 * Recursively redacts registered secrets, Secret wrappers, sensitive headers,
 * and URL query/fragment credentials across an ENTIRE finalized event payload.
 */
export function redactEventPayload(event, secretValues = [], opts = {}) {
  if (!event || typeof event !== "object") return event;
  const secrets = normalizeSecretList(secretValues);
  const seen = new WeakSet();

  const walk = (v, depth, parentKey) => {
    if (v === null || v === undefined) return v;
    if (isSecretWrapper(v)) return SECRET_REDACTED;
    const t = typeof v;
    if (t === "string") {
      return parentKey === "url" ? sanitizeUrl(v, secrets, opts) : redactString(v, secrets);
    }
    if (t === "number" || t === "boolean") return v;
    if (t === "bigint") return v.toString();
    if (t !== "object") return undefined;
    if (depth >= 12) return "[Truncated]";
    if (seen.has(v)) return "[Circular]";
    seen.add(v);
    if (Array.isArray(v)) {
      return v.slice(0, 128).map((item) => walk(item, depth + 1, ""));
    }
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (k === "headers" && parentKey === "request") {
        out.headers = scrubHttpHeaders(val, opts.sensitiveHeaders, secrets, opts);
      } else if (k === "breadcrumbs" && Array.isArray(val)) {
        out.breadcrumbs = sanitizeBreadcrumbs(val, secrets, opts);
      } else if (k === "tags" || k === "extra") {
        out[k] = redactSecrets(val, secrets, k === "tags" ? 3 : 6);
      } else if (k === "url") {
        out.url = sanitizeUrl(val, secrets, opts);
      } else if (SENSITIVE_HEADERS.has(k.toLowerCase()) || /secret|password|passwd|token|api[_-]?key/i.test(k)) {
        out[k] = SECRET_REDACTED;
      } else {
        out[k] = walk(val, depth + 1, k);
      }
    }
    return out;
  };

  return walk(event, 0, "");
}

// ---------------------------------------------------------------------------
// 3. Structured Cause / ExitCause Event Builder & Client-Safe Sanitizer
// ---------------------------------------------------------------------------

function genEventId() {
  const b = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(b);
  } else {
    for (let i = 0; i < 16; i++) b[i] = (Math.random() * 256) | 0;
  }
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

function normalizeExitCause(exitCause, error) {
  if (exitCause && typeof exitCause === "object") {
    if (typeof exitCause.kind === "string") return { ...exitCause };
    if (typeof exitCause.tag === "string") {
      if (exitCause.tag === "Succeeded") return { kind: EXIT_CAUSE_KIND.Succeeded };
      if (exitCause.tag === "Failed") return { kind: EXIT_CAUSE_KIND.ExpectedFail, code: String(exitCause._0 ?? exitCause.code ?? "") };
      if (exitCause.tag === "Interrupted") {
        const ik = exitCause._0?.tag ?? exitCause._0 ?? "Caller";
        return {
          kind: ik === "Deadline" ? EXIT_CAUSE_KIND.InterruptedDeadline : EXIT_CAUSE_KIND.InterruptedCaller,
          interrupt: String(ik),
        };
      }
      if (exitCause.tag === "Defected") return { kind: EXIT_CAUSE_KIND.Defect, tag: String(exitCause._0 ?? exitCause.tag ?? "Defect") };
    }
  }
  if (error && error._tautInterrupt) {
    return { kind: EXIT_CAUSE_KIND.InterruptedCaller, interrupt: "Caller" };
  }
  if (error && error._tautFail) {
    return { kind: EXIT_CAUSE_KIND.ExpectedFail, code: String(error.tag ?? error.code ?? "Fail") };
  }
  return { kind: EXIT_CAUSE_KIND.Defect, tag: String(error?.name ?? "Error") };
}

/**
 * Builds a structured server-side error event with Secret redaction, HTTP header
 * scrubbing, and VLQ v3 `.tt` sourcemap resolution.
 */
export function buildCauseEvent(input = {}, opts = {}) {
  const secretValues = opts.secretValues ?? input.secretValues ?? [];
  const sourceMaps = opts.sourceMaps ?? input.sourceMaps ?? null;
  const maxFrames = Math.max(1, Math.min(128, Math.trunc(opts.maxFrames ?? 64)));
  const err = input.error instanceof Error ? input.error : input.error && typeof input.error === "object" ? input.error : null;

  const exitCause = normalizeExitCause(input.exitCause, err);
  const rawMessage = input.message ?? err?.message ?? exitCause.tag ?? exitCause.code ?? "Unknown server defect";
  const message = redactString(rawMessage, secretValues);
  const rawType = input.type ?? err?.name ?? exitCause.tag ?? exitCause.kind ?? "TautDefect";
  const stackStr = typeof input.stack === "string" ? input.stack : typeof err?.stack === "string" ? err.stack : "";

  const frames = sourceMaps
    ? sourceMaps.resolveStack(stackStr, maxFrames)
    : parseStackFrames(stackStr, maxFrames).map((f) => ({ ...f, mapped: false }));

  const sanitizedFrames = frames.map((f) => ({
    fn: redactString(f.sourceName || f.fn || "<anonymous>", secretValues),
    file: f.mapped ? f.sourceFile : f.file,
    line: f.mapped ? f.sourceLine : f.line,
    column: f.mapped ? f.sourceColumn : f.column,
    mapped: Boolean(f.mapped),
    ...(f.mapped
      ? {
          generated_file: baseNameOf(f.generatedFile),
          generated_line: f.generatedLine,
          generated_column: f.generatedColumn,
        }
      : {}),
    ...(f.contextLine != null ? { context_line: redactString(f.contextLine, secretValues) } : {}),
  }));

  const suppressed = [];
  if (Array.isArray(err?.suppressed)) {
    for (const s of err.suppressed.slice(0, 16)) {
      suppressed.push({
        type: String(s?.name ?? "Error"),
        message: redactString(s?.message ?? String(s), secretValues),
      });
    }
  }

  const req = input.request
    ? {
        method: String(input.request.method ?? "GET").toUpperCase(),
        url: sanitizeUrl(input.request.url ?? "", secretValues, opts),
        headers: scrubHttpHeaders(input.request.headers, opts.sensitiveHeaders, secretValues, opts),
      }
    : undefined;

  const breadcrumbs = Array.isArray(input.breadcrumbs)
    ? sanitizeBreadcrumbs(input.breadcrumbs, secretValues, opts)
    : undefined;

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
    cause: {
      kind: exitCause.kind,
      type: String(rawType),
      message,
      suppressed,
    },
    exception: {
      type: String(rawType),
      value: message,
      frames: sanitizedFrames,
    },
    ...(req ? { request: req } : {}),
    ...(breadcrumbs ? { breadcrumbs } : {}),
    tags: redactSecrets(input.tags ?? {}, secretValues, 3),
    extra: redactSecrets(input.extra ?? {}, secretValues, 6),
  };

  return redactEventPayload(event, secretValues, opts);
}

/**
 * Returns a strictly sanitized client-safe error response with ZERO stack frames,
 * ZERO `.tt` source paths, and ZERO sourcemap content.
 */
export function toClientSafeError(event) {
  return Object.freeze({
    error: "InternalServerError",
    event_id: String(event?.event_id ?? ""),
    trace_id: String(event?.trace_id ?? ""),
  });
}

// ---------------------------------------------------------------------------
// 4. Wire Encoders (Sentry Envelope & JSON Webhook) + Bounded Async Reporter
// ---------------------------------------------------------------------------

/**
 * Formats an error event into a valid Sentry Envelope payload (`\n`-delimited header,
 * item header with exact UTF-8 byte length, and Sentry event JSON).
 */
export function formatSentryEnvelope(event, opts = {}) {
  const safeEvent =
    opts.secretValues && opts.secretValues.length > 0 ? redactEventPayload(event, opts.secretValues, opts) : event;
  const sentryEvent = {
    event_id: safeEvent.event_id,
    timestamp: safeEvent.timestamp,
    platform: "javascript",
    level: safeEvent.level,
    server_name: safeEvent.service,
    environment: safeEvent.environment,
    ...(safeEvent.release ? { release: safeEvent.release } : {}),
    tags: {
      ...safeEvent.tags,
      ...(safeEvent.trace_id ? { "taut.trace_id": safeEvent.trace_id } : {}),
      "taut.exit_cause": safeEvent.exit_cause.kind,
    },
    extra: safeEvent.extra,
    ...(safeEvent.request ? { request: safeEvent.request } : {}),
    ...(Array.isArray(safeEvent.breadcrumbs) ? { breadcrumbs: { values: safeEvent.breadcrumbs } } : {}),
    contexts: {
      taut_cause: safeEvent.cause,
      ...(safeEvent.trace_id ? { trace: { trace_id: safeEvent.trace_id, span_id: safeEvent.span_id } } : {}),
    },
    exception: {
      values: [
        {
          type: safeEvent.exception.type,
          value: safeEvent.exception.value,
          stacktrace: {
            // Sentry convention: outermost frame first, innermost frame last.
            frames: [...safeEvent.exception.frames].reverse().map((f) => ({
              filename: f.file,
              function: f.fn,
              lineno: f.line,
              colno: f.column,
              in_app: f.mapped || !String(f.file).includes("node_modules"),
              ...(f.context_line !== undefined ? { context_line: f.context_line } : {}),
            })),
          },
        },
      ],
    },
  };
  const bodyJson = JSON.stringify(sentryEvent);
  const bodyBytes = TE.encode(bodyJson).byteLength;
  const envHeader = JSON.stringify({
    event_id: safeEvent.event_id,
    sent_at: safeEvent.timestamp,
    ...(opts.dsn ? { dsn: String(opts.dsn) } : {}),
  });
  const itemHeader = JSON.stringify({
    type: "event",
    content_type: "application/json",
    length: bodyBytes,
  });
  return `${envHeader}\n${itemHeader}\n${bodyJson}\n`;
}

/**
 * Formats an error event as a structured JSON webhook payload (`taut.error.v1`).
 */
export function formatWebhookPayload(event, opts = {}) {
  const safeEvent =
    opts && opts.secretValues && opts.secretValues.length > 0
      ? redactEventPayload(event, opts.secretValues, opts)
      : event;
  return JSON.stringify({
    schema: "taut.error.v1",
    ...safeEvent,
  });
}

function createRing(cap) {
  const buf = new Array(cap);
  let head = 0;
  let size = 0;
  return {
    size: () => size,
    push(item) {
      if (size >= cap) return false;
      buf[(head + size) % cap] = item;
      size++;
      return true;
    },
    shift() {
      if (size === 0) return undefined;
      const item = buf[head];
      buf[head] = undefined;
      head = (head + 1) % cap;
      size--;
      return item;
    },
  };
}

/**
 * Bounded drop-on-full async error reporter (`format: "sentry" | "webhook"`).
 * NEVER throws synchronously, NEVER rejects business requests, and swallows
 * transport/timeout failures cleanly while tracking drop/failure counters.
 */
export function createErrorReporter(opts = {}) {
  const endpoint = String(opts.endpoint ?? "");
  const format = opts.format === "sentry" ? "sentry" : "webhook";
  const maxQueueSize = Math.max(1, Math.min(4096, Math.trunc(opts.maxQueueSize ?? 256)));
  const timeoutMs = Math.max(100, Math.min(15000, Math.trunc(opts.timeoutMs ?? 3000)));
  const fetchFn = opts.fetch || globalThis.fetch;
  const now = opts.now || Date.now;
  const queue = createRing(maxQueueSize);

  const baseHeaders = {
    "content-type": format === "sentry" ? "application/x-sentry-envelope" : "application/json; charset=utf-8",
  };
  if (opts.headers && typeof opts.headers === "object") {
    for (const [k, v] of Object.entries(opts.headers)) {
      baseHeaders[k] = isSecretWrapper(v) ? String(v._secret ?? v.value ?? "") : String(v ?? "");
    }
  }
  if (opts.authHeader) {
    baseHeaders[opts.authHeaderName || "authorization"] = isSecretWrapper(opts.authHeader)
      ? String(opts.authHeader._secret ?? opts.authHeader.value ?? "")
      : String(opts.authHeader);
  }

  const statsObj = {
    captured: 0,
    exported: 0,
    droppedFull: 0,
    failedExports: 0,
    skippedSucceeded: 0,
  };

  let inFlight = null;
  let closed = false;

  async function sendEvent(ev, deadlineAt) {
    if (!endpoint || typeof fetchFn !== "function") {
      statsObj.failedExports++;
      return false;
    }
    const body = format === "sentry" ? formatSentryEnvelope(ev, { dsn: opts.dsn }) : formatWebhookPayload(ev);
    const wait = deadlineAt > 0 ? Math.min(timeoutMs, Math.max(50, deadlineAt - now())) : timeoutMs;
    const ac = typeof AbortController === "function" ? new AbortController() : null;
    const t = ac ? setTimeout(() => ac.abort(), wait) : null;
    t?.unref?.();
    try {
      const res = await fetchFn(endpoint, {
        method: "POST",
        headers: baseHeaders,
        body,
        redirect: "error",
        ...(ac ? { signal: ac.signal } : {}),
      });
      if (res.ok) {
        statsObj.exported++;
        return true;
      }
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
    if (!inFlight) {
      inFlight = (async () => {
        let timedOut = false;
        while (queue.size() > 0) {
          if (now() >= dl) {
            timedOut = true;
            break;
          }
          const ev = queue.shift();
          await sendEvent(ev, dl);
        }
        inFlight = null;
        return { ok: !timedOut, timedOut, stats: getStats() };
      })();
    }
    return inFlight;
  }

  function capture(input) {
    try {
      const built =
        input && typeof input === "object" && input.event_id && input.exception
          ? redactEventPayload(input, opts.secretValues ?? [], opts)
          : buildCauseEvent(input, opts);
      const ev = built;
      if (ev.exit_cause?.kind === EXIT_CAUSE_KIND.Succeeded) {
        statsObj.skippedSucceeded++;
        return { accepted: false, reason: "SucceededSkipped", event: ev };
      }
      if (closed) {
        statsObj.droppedFull++;
        return { accepted: false, reason: "ReporterClosed", event: ev };
      }
      if (!queue.push(ev)) {
        statsObj.droppedFull++;
        return { accepted: false, reason: "QueueFullDropped", event: ev };
      }
      statsObj.captured++;
      if (opts.autoFlush !== false && endpoint) {
        void flushAsync(timeoutMs);
      }
      return { accepted: true, reason: "Enqueued", event: ev };
    } catch {
      statsObj.droppedFull++;
      return { accepted: false, reason: "InternalErrorSwallowed", event: null };
    }
  }

  function captureExitCause(exitCause, ctx = {}) {
    return capture({ ...ctx, exitCause });
  }

  function getStats() {
    return { ...statsObj, queued: queue.size(), closed };
  }

  async function shutdown(deadlineMs = 3000) {
    const res = await flushAsync(deadlineMs);
    closed = true;
    return res;
  }

  return {
    capture,
    captureExitCause,
    flushAsync,
    shutdown,
    stats: getStats,
  };
}
