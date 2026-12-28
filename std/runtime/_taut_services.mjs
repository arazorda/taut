// Taut Standard Library — Portable Host & Simulation Service Runtime (`_taut_services.mjs`)
// Phase 6C: Zero-dependency WebCrypto + Fetch-standard + Bun/Node/Workers-portable runtime
// backing `Std.{Clock,Random,Config,Log,Trace,Metrics,Crypto}`.
// Imported ONLY by projects using `Std.*` platform services (0 B for non-service projects).

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });
const SECRET_REDACTED = "Secret(<redacted>)";
const MAX_SAFE = 9007199254740991;
const MIN_SAFE = -9007199254740991;
const EPOCH_MS_MIN = -62167219200000;
const EPOCH_MS_MAX = 253402300799999;

// ---------------------------------------------------------------------------
// Taut ABI Helpers (`_Fail`, `Outcome`, `Bytes`, `Secret` redaction)
// ---------------------------------------------------------------------------

const CRYPTO_ERR_CODE = {
  InvalidInput: 1,
  InvalidKey: 2,
  InvalidBase64Url: 3,
  InvalidToken: 4,
  AlgorithmNotAllowed: 5,
  InvalidSignature: 6,
  TokenExpired: 7,
  TokenNotYetValid: 8,
  InvalidAudience: 9,
  InvalidIssuer: 10,
  JwksFetchFailed: 11,
  KeyNotFound: 12,
};

const EMPTY_CLAIMS = Object.freeze({
  sub: "",
  iss: "",
  aud: "",
  exp: 0,
  nbf: 0,
  iat: 0,
  jti: "",
  payload_json: "",
});

const EMPTY_BYTES = Object.freeze({ data: [] });

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input && typeof input === "object" && Array.isArray(input.data)) {
    const out = new Uint8Array(input.data.length);
    for (let i = 0; i < input.data.length; i++) {
      const v = input.data[i];
      if (!Number.isInteger(v) || v < 0 || v > 255) {
        throw new RangeError("Invalid byte value in Core.Bytes.Bytes");
      }
      out[i] = v;
    }
    return out;
  }
  if (Array.isArray(input)) {
    const out = new Uint8Array(input.length);
    for (let i = 0; i < input.length; i++) out[i] = input[i] & 0xff;
    return out;
  }
  if (typeof input === "string") return TEXT_ENCODER.encode(input);
  return null;
}

function fromUint8Array(u8) {
  const data = new Array(u8.length);
  for (let i = 0; i < u8.length; i++) data[i] = u8[i];
  return { data };
}

function unwrapSecretValue(v) {
  if (v !== null && typeof v === "object") {
    if (Object.hasOwn(v, "_secret")) return v._secret;
    if (Object.hasOwn(v, "_v")) return v._v;
    if (Object.hasOwn(v, "value") && Object.hasOwn(v, "_tautSecret")) return v.value;
  }
  return v;
}

function isSecretWrapper(v) {
  return (
    v !== null &&
    typeof v === "object" &&
    (Object.hasOwn(v, "_tautSecret") || Object.hasOwn(v, "_secret"))
  );
}

function sanitizeTextForSecrets(text, secretValues) {
  let out = String(text ?? "");
  if (secretValues && secretValues.length > 0) {
    for (const s of secretValues) {
      if (typeof s === "string" && s.length > 0 && out.includes(s)) {
        out = out.split(s).join(SECRET_REDACTED);
      }
    }
  }
  return out;
}

function getCrypto() {
  const c = globalThis.crypto;
  if (!c || typeof c.getRandomValues !== "function") {
    throw new Error("WebCrypto globalThis.crypto is unavailable in this runtime");
  }
  return c;
}

// ---------------------------------------------------------------------------
// Deterministic Seeded PRNG (`xoshiro128**` with SplitMix32 seeding)
// ---------------------------------------------------------------------------

export function createXoshiro128StarStar(seed = 0) {
  let sm = seed >>> 0;
  const splitMix32 = () => {
    sm = (sm + 0x9e3779b9) >>> 0;
    let z = sm;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  };
  let s0 = splitMix32();
  let s1 = splitMix32();
  let s2 = splitMix32();
  let s3 = splitMix32();
  if ((s0 | s1 | s2 | s3) === 0) s0 = 1;

  const rotl = (x, k) => ((x << k) | (x >>> (32 - k))) >>> 0;

  const nextU32 = () => {
    const result = Math.imul(rotl(Math.imul(s1, 5) >>> 0, 7), 9) >>> 0;
    const t = (s1 << 9) >>> 0;
    s2 = (s2 ^ s0) >>> 0;
    s3 = (s3 ^ s1) >>> 0;
    s1 = (s1 ^ s2) >>> 0;
    s0 = (s0 ^ s3) >>> 0;
    s2 = (s2 ^ t) >>> 0;
    s3 = rotl(s3, 11);
    return result;
  };

  // Warm up state
  for (let i = 0; i < 8; i++) nextU32();

  const nextBytes = (n) => {
    const out = new Uint8Array(n);
    let i = 0;
    while (i < n) {
      const w = nextU32();
      out[i++] = w & 0xff;
      if (i < n) out[i++] = (w >>> 8) & 0xff;
      if (i < n) out[i++] = (w >>> 16) & 0xff;
      if (i < n) out[i++] = (w >>> 24) & 0xff;
    }
    return out;
  };

  return { nextU32, nextBytes };
}

// Unbiased rejection sampling over inclusive [lo, hi] for any safe integer span.
function unbiasedIntRange(lo, hi, nextU32) {
  if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || lo > hi) {
    return { err_code: 2, value: 0 };
  }
  if (lo === hi) return { err_code: 0, value: lo };
  const spanBig = BigInt(hi) - BigInt(lo) + 1n;
  if (spanBig <= 0x100000000n) {
    const span = Number(spanBig);
    if (span === 0x100000000) {
      return { err_code: 0, value: lo + nextU32() };
    }
    const limit = Math.floor(0x100000000 / span) * span;
    while (true) {
      const r = nextU32();
      if (r < limit) return { err_code: 0, value: lo + (r % span) };
    }
  }
  // 53-bit / 64-bit rejection sampling for large safe integer spans
  const max64 = 1n << 64n;
  const limit64 = (max64 / spanBig) * spanBig;
  while (true) {
    const hi32 = BigInt(nextU32());
    const lo32 = BigInt(nextU32());
    const r = (hi32 << 32n) | lo32;
    if (r < limit64) {
      return { err_code: 0, value: Number(BigInt(lo) + (r % spanBig)) };
    }
  }
}

function csprngBytes(n) {
  const c = getCrypto();
  const out = new Uint8Array(n);
  // WebCrypto caps each getRandomValues call at 65,536 bytes.
  const MAX_CHUNK = 65536;
  for (let off = 0; off < n; off += MAX_CHUNK) {
    const len = Math.min(MAX_CHUNK, n - off);
    c.getRandomValues(out.subarray(off, off + len));
  }
  return out;
}

function csprngU32() {
  const buf = new Uint32Array(1);
  getCrypto().getRandomValues(buf);
  return buf[0] >>> 0;
}

// ---------------------------------------------------------------------------
// 1. Std.Clock (LiveClock & SimClock bound to virtual `S.t`)
// ---------------------------------------------------------------------------

let _simBoundCtx = null;
let _simVirtualNowMs = 0;
let _simVirtualMonoMs = 0;

export function bindSimContext(simCtx) {
  const prev = _simBoundCtx;
  _simBoundCtx = simCtx ?? null;
  return () => {
    _simBoundCtx = prev;
  };
}

export function setSimClock(epochMs, monoMs = epochMs) {
  _simVirtualNowMs = Math.max(EPOCH_MS_MIN, Math.min(EPOCH_MS_MAX, Math.trunc(epochMs)));
  _simVirtualMonoMs = Math.max(0, Math.trunc(monoMs));
}

export function advanceSimClock(deltaMs) {
  const d = Math.trunc(deltaMs);
  _simVirtualNowMs = Math.max(EPOCH_MS_MIN, Math.min(EPOCH_MS_MAX, _simVirtualNowMs + d));
  _simVirtualMonoMs = Math.max(0, _simVirtualMonoMs + Math.max(0, d));
}

export function resetSimClock(startMs = 0) {
  _simBoundCtx = null;
  setSimClock(startMs, Math.max(0, startMs));
}

export function live_clock_now() {
  return Date.now();
}

export function live_clock_monotonic() {
  const perf = globalThis.performance;
  if (perf && typeof perf.now === "function") {
    return Math.max(0, Math.trunc(perf.now()));
  }
  return Math.max(0, Date.now());
}

export function sim_clock_now() {
  if (_simBoundCtx) {
    if (_simBoundCtx.S && typeof _simBoundCtx.S.t === "number") {
      return Math.trunc(_simBoundCtx.S.t);
    }
    if (typeof _simBoundCtx.now === "number") {
      return Math.trunc(_simBoundCtx.now);
    }
  }
  return _simVirtualNowMs;
}

export function sim_clock_monotonic() {
  if (_simBoundCtx) {
    if (_simBoundCtx.S && typeof _simBoundCtx.S.t === "number") {
      return Math.max(0, Math.trunc(_simBoundCtx.S.t));
    }
    if (typeof _simBoundCtx.now === "number") {
      return Math.max(0, Math.trunc(_simBoundCtx.now));
    }
  }
  return _simVirtualMonoMs;
}

// ---------------------------------------------------------------------------
// 2. Std.Random (LiveRandom CSPRNG & SimRandom xoshiro128** + UUID v4/v7)
// ---------------------------------------------------------------------------

let _simRng = createXoshiro128StarStar(0);

export function resetSimRandom(seed = 0) {
  _simRng = createXoshiro128StarStar(seed >>> 0);
}

export function live_random_bytes_raw(n) {
  if (!Number.isSafeInteger(n) || n < 0 || n > 16777216) {
    return { err_code: 1, bytes: EMPTY_BYTES };
  }
  return { err_code: 0, bytes: fromUint8Array(csprngBytes(n)) };
}

export function live_random_int_range_raw(lo, hi) {
  return unbiasedIntRange(lo, hi, csprngU32);
}

export function sim_random_bytes_raw(n) {
  if (!Number.isSafeInteger(n) || n < 0 || n > 16777216) {
    return { err_code: 1, bytes: EMPTY_BYTES };
  }
  return { err_code: 0, bytes: fromUint8Array(_simRng.nextBytes(n)) };
}

export function sim_random_int_range_raw(lo, hi) {
  return unbiasedIntRange(lo, hi, _simRng.nextU32);
}

export function live_random_bytes(n) {
  const r = live_random_bytes_raw(n);
  if (r.err_code !== 0) throw new RangeError("InvalidLength");
  return r.bytes;
}

export function live_random_int_range(lo, hi) {
  const r = live_random_int_range_raw(lo, hi);
  if (r.err_code !== 0) throw new RangeError("InvalidRange");
  return r.value;
}

export function sim_random_bytes(n) {
  const r = sim_random_bytes_raw(n);
  if (r.err_code !== 0) throw new RangeError("InvalidLength");
  return r.bytes;
}

export function sim_random_int_range(lo, hi) {
  const r = sim_random_int_range_raw(lo, hi);
  if (r.err_code !== 0) throw new RangeError("InvalidRange");
  return r.value;
}

const HEX_TABLE = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

function formatUuidBytes(u8) {
  return (
    HEX_TABLE[u8[0]] +
    HEX_TABLE[u8[1]] +
    HEX_TABLE[u8[2]] +
    HEX_TABLE[u8[3]] +
    "-" +
    HEX_TABLE[u8[4]] +
    HEX_TABLE[u8[5]] +
    "-" +
    HEX_TABLE[u8[6]] +
    HEX_TABLE[u8[7]] +
    "-" +
    HEX_TABLE[u8[8]] +
    HEX_TABLE[u8[9]] +
    "-" +
    HEX_TABLE[u8[10]] +
    HEX_TABLE[u8[11]] +
    HEX_TABLE[u8[12]] +
    HEX_TABLE[u8[13]] +
    HEX_TABLE[u8[14]] +
    HEX_TABLE[u8[15]]
  );
}

export function format_uuid_v4_raw(rand16) {
  const src = toUint8Array(rand16);
  if (!src || src.length !== 16) return { err_code: 1, value: "" };
  const u8 = new Uint8Array(src);
  u8[6] = (u8[6] & 0x0f) | 0x40; // version 4
  u8[8] = (u8[8] & 0x3f) | 0x80; // variant 10xx (RFC 9562)
  return { err_code: 0, value: formatUuidBytes(u8) };
}

export function format_uuid_v7_raw(epochMs, rand10) {
  const src = toUint8Array(rand10);
  if (!src || src.length !== 10) return { err_code: 1, value: "" };
  if (!Number.isSafeInteger(epochMs) || epochMs < 0 || epochMs > 0xffffffffffff) {
    return { err_code: 2, value: "" };
  }
  const u8 = new Uint8Array(16);
  const ts = BigInt(epochMs);
  u8[0] = Number((ts >> 40n) & 0xffn);
  u8[1] = Number((ts >> 32n) & 0xffn);
  u8[2] = Number((ts >> 24n) & 0xffn);
  u8[3] = Number((ts >> 16n) & 0xffn);
  u8[4] = Number((ts >> 8n) & 0xffn);
  u8[5] = Number(ts & 0xffn);
  u8[6] = (src[0] & 0x0f) | 0x70; // version 7
  u8[7] = src[1];
  u8[8] = (src[2] & 0x3f) | 0x80; // variant 10xx (RFC 9562)
  for (let i = 3; i < 10; i++) u8[6 + i] = src[i];
  return { err_code: 0, value: formatUuidBytes(u8) };
}

export function format_uuid_v4(rand16) {
  const r = format_uuid_v4_raw(rand16);
  if (r.err_code !== 0) throw new RangeError("InvalidLength");
  return r.value;
}

export function format_uuid_v7(epochMs, rand10) {
  const r = format_uuid_v7_raw(epochMs, rand10);
  if (r.err_code !== 0) throw new RangeError("InvalidRange");
  return r.value;
}

// ---------------------------------------------------------------------------
// 3. Std.Config (Decode-only ConfigSchema + Full Error Accumulation + Redaction)
// ---------------------------------------------------------------------------

let _liveEnvBinding = null;
let _simConfigRecord = {};

export function setLiveEnv(envObj) {
  _liveEnvBinding = envObj ?? null;
}

export function setSimConfig(record) {
  _simConfigRecord = record && typeof record === "object" ? { ...record } : {};
}

export function live_config_snapshot() {
  const src =
    _liveEnvBinding ??
    (typeof globalThis.process !== "undefined" && globalThis.process?.env
      ? globalThis.process.env
      : {});
  const out = {};
  for (const k of Object.keys(src)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    if (src[k] !== undefined) out[k] = src[k];
  }
  return JSON.stringify(out);
}

export function sim_config_snapshot() {
  return JSON.stringify(_simConfigRecord);
}

function collectPossibleSecretStrings(rawObj) {
  const out = [];
  if (!rawObj || typeof rawObj !== "object") return out;
  const walk = (v, depth) => {
    if (depth > 8 || v === null || v === undefined) return;
    if (typeof v === "string") {
      if (v.length >= 4) out.push(v);
      return;
    }
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) walk(v[i], depth + 1);
      return;
    }
    if (typeof v === "object") {
      for (const k of Object.keys(v)) {
        const lk = k.toLowerCase();
        const val = v[k];
        if (
          typeof val === "string" &&
          val.length > 0 &&
          (lk.includes("secret") ||
            lk.includes("token") ||
            lk.includes("key") ||
            lk.includes("pass") ||
            lk.includes("auth") ||
            lk.includes("cred") ||
            lk.includes("private"))
        ) {
          out.push(val);
        } else if (val && typeof val === "object") {
          walk(val, depth + 1);
        }
      }
    }
  };
  walk(rawObj, 0);
  return out;
}

function decodeConfigCore(schema, rawJson) {
  if (
    !schema ||
    typeof schema !== "object" ||
    schema._mode !== "config_decode" ||
    typeof schema._decode !== "function"
  ) {
    return { ok: false, error: { tag: "InvalidSchema" } };
  }
  let parsed;
  try {
    parsed = typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;
  } catch {
    return { ok: false, error: { tag: "InvalidSource" } };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: { tag: "InvalidSource" } };
  }

  const secretCandidates = collectPossibleSecretStrings(parsed);
  let res;
  try {
    res = schema._decode(parsed);
  } catch {
    return {
      ok: false,
      error: {
        tag: "ValidationFailed",
        _0: [
          {
            path: "<root>",
            kind: "ConfigDecodeError",
            message: `Configuration decode failed (${SECRET_REDACTED})`,
          },
        ],
      },
    };
  }

  if (res && res.ok === true) {
    return { ok: true, value: res.value };
  }

  const rawErrors = Array.isArray(res?.errors) ? res.errors : [];
  const fieldErrors = rawErrors.map((e) => {
    const rawPath = Array.isArray(e?.path) ? e.path.join(".") : String(e?.path ?? "");
    const rawMsg = String(e?.message ?? "Invalid config field");
    const isSecretErr =
      rawPath.includes("<redacted>") ||
      rawMsg.toLowerCase().includes("secret") ||
      rawMsg.includes("<redacted>");
    let cleanMsg = sanitizeTextForSecrets(rawMsg, secretCandidates);
    if (isSecretErr) {
      cleanMsg = cleanMsg.replace(/\(<redacted>\)/g, `(${SECRET_REDACTED})`).replace(/<redacted>/g, SECRET_REDACTED).replace(/\(redacted\)/gi, `(${SECRET_REDACTED})`);
      if (!cleanMsg.includes(SECRET_REDACTED)) {
        cleanMsg = `${cleanMsg} (${SECRET_REDACTED})`;
      }
    }
    const cleanPath = sanitizeTextForSecrets(
      rawPath.replace(/<redacted>/g, SECRET_REDACTED),
      secretCandidates,
    );
    return {
      path: cleanPath,
      kind: String(e?.kind ?? "ConfigError"),
      message: cleanMsg,
    };
  });

  if (fieldErrors.length === 0) {
    fieldErrors.push({
      path: "<root>",
      kind: "ConfigError",
      message: "Invalid configuration",
    });
  }
  return { ok: false, error: { tag: "ValidationFailed", _0: fieldErrors } };
}

let _lastValidatedConfigValue = undefined;

export function config_validate_raw(schema, rawJson) {
  const r = decodeConfigCore(schema, rawJson);
  if (r.ok) {
    _lastValidatedConfigValue = r.value;
    return { err_code: 0, errors: [] };
  }
  _lastValidatedConfigValue = undefined;
  if (r.error.tag === "ValidationFailed") {
    return { err_code: 1, errors: r.error._0 };
  }
  if (r.error.tag === "InvalidSchema") {
    return { err_code: 2, errors: [] };
  }
  return { err_code: 3, errors: [] };
}

export function config_extract_ok(schema, rawJson) {
  if (_lastValidatedConfigValue !== undefined) {
    const v = _lastValidatedConfigValue;
    _lastValidatedConfigValue = undefined;
    return v;
  }
  const r = decodeConfigCore(schema, rawJson);
  if (!r.ok) throw new Error("config_extract_ok called on invalid config");
  return r.value;
}

export function decodeConfigJs(schema, rawObjOrJson) {
  return decodeConfigCore(schema, rawObjOrJson);
}

// ---------------------------------------------------------------------------
// 4. Std.Log (Structured JSON Lines & Deterministic Sim Sink)
// ---------------------------------------------------------------------------

const _simLogs = [];
let _liveLogWriter = null;

export function setLiveLogWriter(fn) {
  _liveLogWriter = typeof fn === "function" ? fn : null;
}

export function getSimLogs() {
  return _simLogs.slice();
}

export function resetSimLogs() {
  _simLogs.length = 0;
}

function normalizeLogLevel(level) {
  if (typeof level === "string") return level.toLowerCase();
  if (level && typeof level === "object" && typeof level.tag === "string") {
    return level.tag.toLowerCase();
  }
  return "info";
}

function normalizeFields(fields) {
  const out = {};
  if (!Array.isArray(fields)) return out;
  for (const f of fields) {
    if (!f || typeof f !== "object") continue;
    const k = String(f._0 ?? f.key ?? "");
    if (!k || k === "__proto__" || k === "constructor" || k === "prototype") continue;
    const rawVal = Object.hasOwn(f, "_1") ? f._1 : f.value;
    out[k] = isSecretWrapper(rawVal) ? SECRET_REDACTED : rawVal;
  }
  return out;
}

export function live_log_emit(level, message, fields) {
  try {
    const rec = {
      timestamp_ms: live_clock_now(),
      level: normalizeLogLevel(level),
      message: String(message ?? ""),
      fields: normalizeFields(fields),
    };
    const line = JSON.stringify(rec);
    if (_liveLogWriter) {
      _liveLogWriter(line, rec);
    } else if (rec.level === "error") {
      console.error(line);
    } else {
      console.log(line);
    }
  } catch {
    // Telemetry sink failure never fails business requests.
  }
}

export function sim_log_emit(level, message, fields) {
  const rec = {
    timestamp_ms: sim_clock_now(),
    level: normalizeLogLevel(level),
    message: String(message ?? ""),
    fields: normalizeFields(fields),
  };
  _simLogs.push(rec);
}

// ---------------------------------------------------------------------------
// 5. Std.Trace (Monomorphic Ops + Immutable `_ctx` Propagation + OTLP Drop-on-Full)
// ---------------------------------------------------------------------------

let _nextTracerId = 1;
const _tracers = new Map();
const _activeSpans = new Map();
let _pendingHandle = null;
const _simSpans = [];
let _simTraceRng = createXoshiro128StarStar(0);
let _traceDroppedCount = 0;
let _traceMaxBuffer = 1024;
let _traceExporter = null;

export function configureTracing({ maxBuffer = 1024, exporter = null } = {}) {
  _traceMaxBuffer = Math.max(1, Math.trunc(maxBuffer));
  _traceExporter = typeof exporter === "function" ? exporter : null;
}

export function getSimSpans() {
  return _simSpans.slice();
}

export function getTraceDropCount() {
  return _traceDroppedCount;
}

export function resetSimTraces(seed = 0) {
  _simSpans.length = 0;
  _activeSpans.clear();
  _pendingHandle = null;
  _traceDroppedCount = 0;
  _simTraceRng = createXoshiro128StarStar(seed >>> 0);
}

function randomHexBytes(n, isSim) {
  const bytes = isSim ? _simTraceRng.nextBytes(n) : csprngBytes(n);
  // W3C Trace Context forbids all-zero trace-id / span-id.
  let allZero = true;
  for (let i = 0; i < n; i++) {
    if (bytes[i] !== 0) {
      allZero = false;
      break;
    }
  }
  if (allZero) bytes[n - 1] = 1;
  let out = "";
  for (let i = 0; i < n; i++) out += HEX_TABLE[bytes[i]];
  return out;
}

export function trace_create_live_tracer() {
  const id = _nextTracerId++;
  _tracers.set(id, { isSim: false, queue: [] });
  return id;
}

export function trace_create_sim_tracer() {
  const id = _nextTracerId++;
  _tracers.set(id, { isSim: true, queue: [] });
  return id;
}

function startSpanInternal(tracerId, parentTraceId, parentSpanId, name, attrs) {
  const tracer = _tracers.get(tracerId) ?? { isSim: true, queue: [] };
  const isSim = tracer.isSim;
  const traceId = parentTraceId && parentTraceId.length === 32 ? parentTraceId : randomHexBytes(16, isSim);
  const spanId = randomHexBytes(8, isSim);
  const handle = {
    tracer_id: tracerId,
    trace_id: traceId,
    span_id: spanId,
  };
  const key = `${traceId}:${spanId}`;
  const span = {
    tracerId,
    traceId,
    spanId,
    parentSpanId: parentSpanId || null,
    name: String(name ?? ""),
    attrs: normalizeFields(attrs),
    events: [],
    startMs: isSim ? sim_clock_now() : live_clock_now(),
    endMs: null,
    status: "Open",
    closed: false,
  };
  _activeSpans.set(key, span);
  _pendingHandle = handle;
  return handle;
}

export function trace_start_root(tracer_id, name, attrs) {
  return startSpanInternal(tracer_id, "", "", name, attrs);
}

export function trace_start_child(tracer_id, parent_trace_id, parent_span_id, name, attrs) {
  return startSpanInternal(tracer_id, parent_trace_id, parent_span_id, name, attrs);
}

export function trace_take_pending_handle() {
  if (_pendingHandle === null) {
    return { tracer_id: 0, trace_id: "", span_id: "" };
  }
  const h = _pendingHandle;
  _pendingHandle = null;
  return h;
}

function finishSpan(handle, statusText) {
  if (!handle || typeof handle !== "object") return;
  const key = `${handle.trace_id}:${handle.span_id}`;
  const span = _activeSpans.get(key);
  if (!span || span.closed) return;
  span.closed = true;
  const tracer = _tracers.get(span.tracerId) ?? { isSim: true, queue: [] };
  span.endMs = tracer.isSim ? sim_clock_now() : live_clock_now();
  span.status = statusText;
  _activeSpans.delete(key);
  if (tracer.isSim) {
    _simSpans.push(span);
  } else {
    if (tracer.queue.length >= _traceMaxBuffer) {
      _traceDroppedCount++;
      return;
    }
    tracer.queue.push(span);
    if (_traceExporter) {
      try {
        const res = _traceExporter(span);
        if (res && typeof res.catch === "function") {
          res.catch(() => {
            _traceDroppedCount++;
          });
        }
      } catch {
        _traceDroppedCount++;
      }
    }
  }
}

export function trace_end_span_raw(handle, is_ok, err_msg) {
  finishSpan(handle, is_ok ? "Ok" : `Error(${String(err_msg ?? "")})`);
}

export function trace_end_span(handle, status) {
  const st =
    status && typeof status === "object"
      ? status._tag === 1 || status.tag === "Error"
        ? `Error(${String(status._0 ?? status.value ?? "")})`
        : "Ok"
      : "Ok";
  finishSpan(handle, st);
}

export function trace_end_span_if_open(handle) {
  finishSpan(handle, "Error(AbortedOrFailed)");
}

export function trace_record_event(handle, name, attrs) {
  if (!handle || typeof handle !== "object") return;
  const key = `${handle.trace_id}:${handle.span_id}`;
  const span = _activeSpans.get(key);
  if (!span || span.closed) return;
  const tracer = _tracers.get(span.tracerId) ?? { isSim: true };
  span.events.push({
    name: String(name ?? ""),
    attrs: normalizeFields(attrs),
    timestamp_ms: tracer.isSim ? sim_clock_now() : live_clock_now(),
  });
}

export function trace_format_traceparent_str(trace_id, span_id) {
  if (!trace_id || !span_id || trace_id.length !== 32 || span_id.length !== 16) {
    return "";
  }
  return `00-${trace_id}-${span_id}-01`;
}

export function trace_format_traceparent(trace_id, span_id) {
  const s = trace_format_traceparent_str(trace_id, span_id);
  return s ? { _tag: 1, _0: s } : { _tag: 0 };
}

// ---------------------------------------------------------------------------
// 6. Std.Metrics (Bounded Label Cardinality + OTLP Drop-on-Full Resilience)
// ---------------------------------------------------------------------------

function createMetricsCollector() {
  return {
    maxCardinality: 256,
    maxBufferSize: 1024,
    exporter: null,
    counters: new Map(),
    gauges: new Map(),
    histograms: new Map(),
    labelSets: new Map(), // metricName -> Set<canonicalLabelKey>
    exportQueue: [],
    exportedCount: 0,
    droppedCount: 0,
    cardinalityOverflowCount: 0,
  };
}

let _metrics = createMetricsCollector();

export function configureMetrics({ maxCardinality = 256, maxBufferSize = 1024, exporter = null } = {}) {
  _metrics.maxCardinality = Math.max(1, Math.trunc(maxCardinality));
  _metrics.maxBufferSize = Math.max(1, Math.trunc(maxBufferSize));
  _metrics.exporter = typeof exporter === "function" ? exporter : null;
}

export function resetSimMetrics(opts) {
  _metrics = createMetricsCollector();
  if (opts) configureMetrics(opts);
}

export function getSimMetrics() {
  return {
    counters: Object.fromEntries(_metrics.counters),
    gauges: Object.fromEntries(_metrics.gauges),
    histograms: Object.fromEntries(_metrics.histograms),
    queueLength: _metrics.exportQueue.length,
    stats: metrics_get_stats(),
  };
}

export function getMetricsStats() {
  return metrics_get_stats();
}

export function metrics_get_stats() {
  return {
    exported_count: _metrics.exportedCount,
    dropped_count: _metrics.droppedCount,
    cardinality_overflow_count: _metrics.cardinalityOverflowCount,
  };
}

function canonicalizeMetricLabels(metricName, labels) {
  const pairs = [];
  if (Array.isArray(labels)) {
    for (const item of labels) {
      if (!item || typeof item !== "object") continue;
      const k = String(item.key ?? item._0 ?? "");
      const rawV = Object.hasOwn(item, "value") ? item.value : item._1;
      const v = isSecretWrapper(rawV) ? SECRET_REDACTED : String(rawV ?? "");
      if (k) pairs.push([k, v]);
    }
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const rawKey = pairs.map(([k, v]) => `${k}=${v}`).join(",");

  let set = _metrics.labelSets.get(metricName);
  if (!set) {
    set = new Set();
    _metrics.labelSets.set(metricName, set);
  }
  if (!set.has(rawKey)) {
    if (set.size >= _metrics.maxCardinality) {
      _metrics.cardinalityOverflowCount++;
      return "__overflow=true";
    }
    set.add(rawKey);
  }
  return rawKey;
}

function enqueueMetricSample(sample) {
  if (_metrics.exportQueue.length >= _metrics.maxBufferSize) {
    _metrics.droppedCount++;
    return;
  }
  _metrics.exportQueue.push(sample);
}

function recordCounter(name, delta, labels, isSim) {
  try {
    const mName = String(name ?? "");
    const lKey = canonicalizeMetricLabels(mName, labels);
    const fullKey = `${mName}|${lKey}`;
    const prev = _metrics.counters.get(fullKey) ?? 0;
    const next = prev + Number(delta ?? 0);
    _metrics.counters.set(fullKey, next);
    enqueueMetricSample({
      kind: "counter",
      name: mName,
      labels: lKey,
      value: Number(delta ?? 0),
      timestamp_ms: isSim ? sim_clock_now() : live_clock_now(),
    });
  } catch {
    _metrics.droppedCount++;
  }
}

function recordGauge(name, value, labels, isSim) {
  try {
    const mName = String(name ?? "");
    const lKey = canonicalizeMetricLabels(mName, labels);
    const fullKey = `${mName}|${lKey}`;
    _metrics.gauges.set(fullKey, Number(value));
    enqueueMetricSample({
      kind: "gauge",
      name: mName,
      labels: lKey,
      value: Number(value),
      timestamp_ms: isSim ? sim_clock_now() : live_clock_now(),
    });
  } catch {
    _metrics.droppedCount++;
  }
}

function recordHistogram(name, value, labels, isSim) {
  try {
    const mName = String(name ?? "");
    const lKey = canonicalizeMetricLabels(mName, labels);
    const fullKey = `${mName}|${lKey}`;
    let bucket = _metrics.histograms.get(fullKey);
    if (!bucket) {
      bucket = { count: 0, sum: 0, min: Infinity, max: -Infinity, values: [] };
      _metrics.histograms.set(fullKey, bucket);
    }
    const v = Number(value);
    bucket.count++;
    bucket.sum += v;
    if (v < bucket.min) bucket.min = v;
    if (v > bucket.max) bucket.max = v;
    bucket.values.push(v);
    enqueueMetricSample({
      kind: "histogram",
      name: mName,
      labels: lKey,
      value: v,
      timestamp_ms: isSim ? sim_clock_now() : live_clock_now(),
    });
  } catch {
    _metrics.droppedCount++;
  }
}

function flushMetricsCollector() {
  const batch = _metrics.exportQueue.splice(0);
  if (batch.length === 0) return;
  if (!_metrics.exporter) {
    _metrics.exportedCount += batch.length;
    return;
  }
  try {
    const res = _metrics.exporter(batch);
    if (res && typeof res.then === "function") {
      res.then(
        () => {
          _metrics.exportedCount += batch.length;
        },
        () => {
          _metrics.droppedCount += batch.length;
        },
      );
    } else {
      _metrics.exportedCount += batch.length;
    }
  } catch {
    // Drop-on-exporter-failure: increment drop counter and NEVER fail business requests!
    _metrics.droppedCount += batch.length;
  }
}

export function live_metrics_counter_inc(name, delta, labels) {
  recordCounter(name, delta, labels, false);
}
export function live_metrics_gauge_set(name, value, labels) {
  recordGauge(name, value, labels, false);
}
export function live_metrics_histogram_observe(name, value, labels) {
  recordHistogram(name, value, labels, false);
}
export function live_metrics_flush() {
  flushMetricsCollector();
}

export function sim_metrics_counter_inc(name, delta, labels) {
  recordCounter(name, delta, labels, true);
}
export function sim_metrics_gauge_set(name, value, labels) {
  recordGauge(name, value, labels, true);
}
export function sim_metrics_histogram_observe(name, value, labels) {
  recordHistogram(name, value, labels, true);
}
export function sim_metrics_flush() {
  flushMetricsCollector();
}

// ---------------------------------------------------------------------------
// 7. Std.Crypto (WebCrypto SHA-256, HMAC-SHA256, Base64url, CT-Eq, JWT, JWKS)
// ---------------------------------------------------------------------------

const B64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64URL_LUT = new Int16Array(128).fill(-1);
for (let i = 0; i < B64URL_ALPHABET.length; i++) {
  B64URL_LUT[B64URL_ALPHABET.charCodeAt(i)] = i;
}

export function base64urlEncodeBytes(u8) {
  let out = "";
  const len = u8.length;
  let i = 0;
  while (i + 2 < len) {
    const n = (u8[i] << 16) | (u8[i + 1] << 8) | u8[i + 2];
    out +=
      B64URL_ALPHABET[(n >>> 18) & 63] +
      B64URL_ALPHABET[(n >>> 12) & 63] +
      B64URL_ALPHABET[(n >>> 6) & 63] +
      B64URL_ALPHABET[n & 63];
    i += 3;
  }
  const rem = len - i;
  if (rem === 1) {
    const n = u8[i];
    out += B64URL_ALPHABET[(n >>> 2) & 63] + B64URL_ALPHABET[(n << 4) & 63];
  } else if (rem === 2) {
    const n = (u8[i] << 8) | u8[i + 1];
    out +=
      B64URL_ALPHABET[(n >>> 10) & 63] +
      B64URL_ALPHABET[(n >>> 4) & 63] +
      B64URL_ALPHABET[(n << 2) & 63];
  }
  return out;
}

export function base64urlDecodeBytes(str) {
  if (typeof str !== "string") return null;
  const len = str.length;
  if (len === 0) return new Uint8Array(0);
  const mod = len & 3;
  if (mod === 1) return null; // invalid RFC 4648 §5 length
  const outLen = (len >> 2) * 3 + (mod === 2 ? 1 : mod === 3 ? 2 : 0);
  const out = new Uint8Array(outLen);
  let oi = 0;
  let i = 0;
  while (i + 3 < len) {
    const c0 = str.charCodeAt(i);
    const c1 = str.charCodeAt(i + 1);
    const c2 = str.charCodeAt(i + 2);
    const c3 = str.charCodeAt(i + 3);
    if ((c0 | c1 | c2 | c3) >= 128) return null;
    const v0 = B64URL_LUT[c0];
    const v1 = B64URL_LUT[c1];
    const v2 = B64URL_LUT[c2];
    const v3 = B64URL_LUT[c3];
    if ((v0 | v1 | v2 | v3) < 0) return null;
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[oi++] = (n >>> 16) & 0xff;
    out[oi++] = (n >>> 8) & 0xff;
    out[oi++] = n & 0xff;
    i += 4;
  }
  if (mod === 2) {
    const c0 = str.charCodeAt(i);
    const c1 = str.charCodeAt(i + 1);
    if ((c0 | c1) >= 128) return null;
    const v0 = B64URL_LUT[c0];
    const v1 = B64URL_LUT[c1];
    if ((v0 | v1) < 0 || (v1 & 0x0f) !== 0) return null; // reject non-canonical trailing bits
    out[oi++] = ((v0 << 2) | (v1 >>> 4)) & 0xff;
  } else if (mod === 3) {
    const c0 = str.charCodeAt(i);
    const c1 = str.charCodeAt(i + 1);
    const c2 = str.charCodeAt(i + 2);
    if ((c0 | c1 | c2) >= 128) return null;
    const v0 = B64URL_LUT[c0];
    const v1 = B64URL_LUT[c1];
    const v2 = B64URL_LUT[c2];
    if ((v0 | v1 | v2) < 0 || (v2 & 0x03) !== 0) return null; // reject non-canonical trailing bits
    out[oi++] = ((v0 << 2) | (v1 >>> 4)) & 0xff;
    out[oi++] = (((v1 & 0x0f) << 4) | (v2 >>> 2)) & 0xff;
  }
  return out;
}

export function crypto_base64url_encode(data) {
  const u8 = toUint8Array(data);
  if (!u8) return "";
  return base64urlEncodeBytes(u8);
}

export function crypto_base64url_decode_raw(raw) {
  const u8 = base64urlDecodeBytes(raw);
  if (!u8) return { err_code: CRYPTO_ERR_CODE.InvalidBase64Url, bytes: EMPTY_BYTES };
  return { err_code: 0, bytes: fromUint8Array(u8) };
}

export function crypto_base64url_decode(raw) {
  const u8 = base64urlDecodeBytes(raw);
  if (!u8) return null;
  return fromUint8Array(u8);
}

export function equalConstantTimeBytes(a, b) {
  const la = a.length;
  const lb = b.length;
  const maxLen = Math.max(la, lb);
  let diff = la ^ lb;
  for (let i = 0; i < maxLen; i++) {
    const ba = i < la ? a[i] : 0;
    const bb = i < lb ? b[i] : 0;
    diff |= ba ^ bb;
  }
  return diff === 0;
}

export function crypto_equal_constant_time(a, b) {
  const ua = toUint8Array(a);
  const ub = toUint8Array(b);
  if (!ua || !ub) return false;
  return equalConstantTimeBytes(ua, ub);
}

async function sha256Bytes(u8) {
  const digest = await getCrypto().subtle.digest("SHA-256", u8);
  return new Uint8Array(digest);
}

async function hmacSha256Bytes(keyU8, dataU8) {
  const subtle = getCrypto().subtle;
  const key = await subtle.importKey(
    "raw",
    keyU8,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await subtle.sign("HMAC", key, dataU8);
  return new Uint8Array(sig);
}

// Strict JSON object parser that also rejects duplicate object keys (RFC 8259 / JWT hardening).
function parseStrictJsonObject(raw) {
  if (typeof raw !== "string") return null;
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) return null;
  // Detect duplicate top-level keys (prevents `{"alg":"RS256","alg":"none"}` confusion).
  if (hasDuplicateJsonObjectKeys(raw)) return null;
  return obj;
}

function hasDuplicateJsonObjectKeys(src) {
  let i = 0;
  const n = src.length;
  const skipWs = () => {
    while (i < n && (src[i] === " " || src[i] === "\t" || src[i] === "\n" || src[i] === "\r")) i++;
  };
  const parseStr = () => {
    const start = i++;
    while (i < n) {
      const ch = src[i++];
      if (ch === "\\") {
        if (i >= n) return null;
        i++;
      } else if (ch === '"') {
        return JSON.parse(src.slice(start, i));
      }
    }
    return null;
  };
  const scanValue = () => {
    skipWs();
    if (i >= n) return false;
    const ch = src[i];
    if (ch === "{") {
      i++;
      skipWs();
      const keys = new Set();
      if (i < n && src[i] === "}") {
        i++;
        return false;
      }
      while (i < n) {
        skipWs();
        if (src[i] !== '"') return true;
        const k = parseStr();
        if (k === null || keys.has(k)) return true;
        keys.add(k);
        skipWs();
        if (src[i] !== ":") return true;
        i++;
        if (scanValue()) return true;
        skipWs();
        if (src[i] === ",") {
          i++;
          continue;
        }
        if (src[i] === "}") {
          i++;
          return false;
        }
        return true;
      }
      return true;
    }
    if (ch === "[") {
      i++;
      skipWs();
      if (i < n && src[i] === "]") {
        i++;
        return false;
      }
      while (i < n) {
        if (scanValue()) return true;
        skipWs();
        if (src[i] === ",") {
          i++;
          continue;
        }
        if (src[i] === "]") {
          i++;
          return false;
        }
        return true;
      }
      return true;
    }
    if (ch === '"') {
      return parseStr() === null;
    }
    // number / boolean / null
    while (i < n && !",}] \t\n\r".includes(src[i])) i++;
    return false;
  };
  return scanValue();
}

function extractAllowedAlgs(opts) {
  const rawList = opts?.allowed_algs ?? opts?.allowedAlgs;
  if (!Array.isArray(rawList) || rawList.length === 0) return null;
  const set = new Set();
  for (const item of rawList) {
    let name = "";
    if (typeof item === "string") {
      name = item;
    } else if (item === 0) {
      name = "HS256";
    } else if (item === 1) {
      name = "RS256";
    } else if (item && typeof item === "object") {
      if (typeof item.tag === "string") name = item.tag;
      else if (item._tag === 0) name = "HS256";
      else if (item._tag === 1) name = "RS256";
    }
    // NEVER permit "none" or any algorithm outside {"HS256", "RS256"}!
    if (name !== "HS256" && name !== "RS256") return null;
    set.add(name);
  }
  return set.size > 0 ? set : null;
}

function parseJwtParts(token) {
  if (typeof token !== "string") return { error: "InvalidToken" };
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return { error: "InvalidToken" };
  }
  const hdrBytes = base64urlDecodeBytes(parts[0]);
  const payBytes = base64urlDecodeBytes(parts[1]);
  const sigBytes = base64urlDecodeBytes(parts[2]);
  if (!hdrBytes || !payBytes || !sigBytes) {
    return { error: "InvalidBase64Url" };
  }
  let hdrStr;
  let payStr;
  try {
    hdrStr = TEXT_DECODER.decode(hdrBytes);
    payStr = TEXT_DECODER.decode(payBytes);
  } catch {
    return { error: "InvalidToken" };
  }
  const header = parseStrictJsonObject(hdrStr);
  const payload = parseStrictJsonObject(payStr);
  if (!header || !payload) {
    return { error: "InvalidToken" };
  }
  return {
    signingInput: TEXT_ENCODER.encode(`${parts[0]}.${parts[1]}`),
    header,
    payload,
    payloadJson: payStr,
    sigBytes,
  };
}

function errClaims(tag) {
  return { err_code: CRYPTO_ERR_CODE[tag] ?? CRYPTO_ERR_CODE.InvalidToken, claims: EMPTY_CLAIMS };
}

function validateJwtClaims(payload, payloadJson, opts, nowEpochMs) {
  if (!Number.isSafeInteger(nowEpochMs)) return errClaims("InvalidInput");
  const nowSec = Math.floor(nowEpochMs / 1000);
  const skew = Math.max(0, Math.trunc(Number(opts?.clock_skew_seconds ?? opts?.clockSkewSeconds ?? 0)));

  if (Object.hasOwn(payload, "exp")) {
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
      return errClaims("InvalidToken");
    }
    if (nowSec - skew >= payload.exp) {
      return errClaims("TokenExpired");
    }
  }

  if (Object.hasOwn(payload, "nbf")) {
    if (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf)) {
      return errClaims("InvalidToken");
    }
    if (nowSec + skew < payload.nbf) {
      return errClaims("TokenNotYetValid");
    }
  }

  const expectedIss = String(opts?.expected_iss ?? opts?.expectedIss ?? "");
  if (expectedIss.length > 0) {
    if (typeof payload.iss !== "string" || payload.iss !== expectedIss) {
      return errClaims("InvalidIssuer");
    }
  }

  const expectedAud = String(opts?.expected_aud ?? opts?.expectedAud ?? "");
  if (expectedAud.length > 0) {
    const aud = payload.aud;
    const audOk =
      (typeof aud === "string" && aud === expectedAud) ||
      (Array.isArray(aud) && aud.some((a) => typeof a === "string" && a === expectedAud));
    if (!audOk) {
      return errClaims("InvalidAudience");
    }
  }

  const audOut =
    typeof payload.aud === "string"
      ? payload.aud
      : Array.isArray(payload.aud)
        ? payload.aud.map(String).join(",")
        : "";

  return {
    err_code: 0,
    claims: {
      sub: typeof payload.sub === "string" ? payload.sub : "",
      iss: typeof payload.iss === "string" ? payload.iss : "",
      aud: audOut,
      exp: typeof payload.exp === "number" && Number.isFinite(payload.exp) ? Math.trunc(payload.exp) : 0,
      nbf: typeof payload.nbf === "number" && Number.isFinite(payload.nbf) ? Math.trunc(payload.nbf) : 0,
      iat: typeof payload.iat === "number" && Number.isFinite(payload.iat) ? Math.trunc(payload.iat) : 0,
      jti: typeof payload.jti === "string" ? payload.jti : "",
      payload_json: payloadJson,
    },
  };
}

async function jwtSignHs256Core(secret, payloadJson, extraHeader = null) {
  const keyU8 = toUint8Array(unwrapSecretValue(secret));
  if (!keyU8 || keyU8.length === 0) return { err_code: CRYPTO_ERR_CODE.InvalidKey, value: "" };
  if (typeof payloadJson !== "string") return { err_code: CRYPTO_ERR_CODE.InvalidInput, value: "" };
  if (!parseStrictJsonObject(payloadJson)) return { err_code: CRYPTO_ERR_CODE.InvalidInput, value: "" };
  const header = extraHeader ? { ...extraHeader, alg: "HS256", typ: "JWT" } : { alg: "HS256", typ: "JWT" };
  const h64 = base64urlEncodeBytes(TEXT_ENCODER.encode(JSON.stringify(header)));
  const p64 = base64urlEncodeBytes(TEXT_ENCODER.encode(payloadJson));
  const sig = await hmacSha256Bytes(keyU8, TEXT_ENCODER.encode(`${h64}.${p64}`));
  return { err_code: 0, value: `${h64}.${p64}.${base64urlEncodeBytes(sig)}` };
}

async function jwtVerifyHs256Core(token, secret, opts, nowEpochMs) {
  const allowed = extractAllowedAlgs(opts);
  if (!allowed || !allowed.has("HS256")) {
    return errClaims("AlgorithmNotAllowed");
  }
  const parsed = parseJwtParts(token);
  if (parsed.error) return errClaims(parsed.error);

  // NEVER trust header.alg: must strictly equal "HS256" AND be in explicit allow-list.
  const hdrAlg = parsed.header.alg;
  if (typeof hdrAlg !== "string" || hdrAlg !== "HS256" || !allowed.has(hdrAlg)) {
    return errClaims("AlgorithmNotAllowed");
  }

  const keyU8 = toUint8Array(unwrapSecretValue(secret));
  if (!keyU8 || keyU8.length === 0) return errClaims("InvalidKey");

  // Defeat RS256->HS256 confusion: reject PEM/JWK public keys passed as HS256 secrets!
  try {
    const asText = TEXT_DECODER.decode(keyU8).trim();
    if (
      asText.startsWith("-----BEGIN PUBLIC KEY-----") ||
      asText.startsWith("-----BEGIN RSA PUBLIC KEY-----") ||
      (asText.startsWith("{") && asText.includes('"kty"') && asText.includes('"RSA"'))
    ) {
      return errClaims("AlgorithmNotAllowed");
    }
  } catch {
    // Non-UTF8 binary secret key is fine for HS256.
  }

  const expectedSig = await hmacSha256Bytes(keyU8, parsed.signingInput);
  if (!equalConstantTimeBytes(expectedSig, parsed.sigBytes)) {
    return errClaims("InvalidSignature");
  }
  return validateJwtClaims(parsed.payload, parsed.payloadJson, opts, nowEpochMs);
}

async function verifyRs256WithJwkObj(parsed, jwk, opts, nowEpochMs) {
  if (!jwk || typeof jwk !== "object" || jwk.kty !== "RSA") {
    return errClaims("InvalidKey");
  }
  if (jwk.alg !== undefined && jwk.alg !== "RS256") {
    return errClaims("AlgorithmNotAllowed");
  }
  if (jwk.use !== undefined && jwk.use !== "sig") {
    return errClaims("InvalidKey");
  }
  let cryptoKey;
  try {
    const pubJwk = {
      kty: "RSA",
      n: jwk.n,
      e: jwk.e,
      alg: "RS256",
      ext: true,
    };
    cryptoKey = await getCrypto().subtle.importKey(
      "jwk",
      pubJwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
  } catch {
    return errClaims("InvalidKey");
  }
  let sigOk = false;
  try {
    sigOk = await getCrypto().subtle.verify(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      parsed.sigBytes,
      parsed.signingInput,
    );
  } catch {
    sigOk = false;
  }
  if (!sigOk) {
    return errClaims("InvalidSignature");
  }
  return validateJwtClaims(parsed.payload, parsed.payloadJson, opts, nowEpochMs);
}

async function jwtVerifyRs256JwkCore(token, publicJwkJson, opts, nowEpochMs) {
  const allowed = extractAllowedAlgs(opts);
  if (!allowed || !allowed.has("RS256")) {
    return errClaims("AlgorithmNotAllowed");
  }
  const parsed = parseJwtParts(token);
  if (parsed.error) return errClaims(parsed.error);

  // NEVER trust header.alg: must strictly equal "RS256" AND be in explicit allow-list.
  const hdrAlg = parsed.header.alg;
  if (typeof hdrAlg !== "string" || hdrAlg !== "RS256" || !allowed.has(hdrAlg)) {
    return errClaims("AlgorithmNotAllowed");
  }

  const jwk = parseStrictJsonObject(publicJwkJson);
  if (!jwk) return errClaims("InvalidKey");
  return verifyRs256WithJwkObj(parsed, jwk, opts, nowEpochMs);
}

// Cached JWKS Store (with TTL + Key Rotation Refetch)
const _jwksCache = new Map(); // url -> { keys, fetchedAtMs }
const _simJwksRegistry = new Map(); // url -> { keys: [...] }
let _jwksFetchCount = 0;

function extractUrlString(urlVal) {
  if (typeof urlVal === "string") return urlVal;
  if (urlVal && typeof urlVal === "object" && typeof urlVal.value === "string") return urlVal.value;
  return "";
}

export function setSimJwks(url, jwksObj) {
  const u = extractUrlString(url);
  _simJwksRegistry.set(u, jwksObj);
}

export function clearJwksCache() {
  _jwksCache.clear();
  _jwksFetchCount = 0;
}

export function getJwksFetchCount() {
  return _jwksFetchCount;
}

async function fetchJwks(urlStr, isSim) {
  _jwksFetchCount++;
  if (isSim) {
    const entry = _simJwksRegistry.get(urlStr);
    if (!entry || !Array.isArray(entry.keys)) return null;
    return entry.keys;
  }
  if (typeof globalThis.fetch !== "function") return null;
  try {
    const resp = await globalThis.fetch(urlStr, {
      method: "GET",
      headers: { accept: "application/json" },
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    if (!data || !Array.isArray(data.keys)) return null;
    return data.keys;
  } catch {
    return null;
  }
}

function findJwkForHeader(keys, kid) {
  if (!Array.isArray(keys)) return null;
  if (typeof kid === "string" && kid.length > 0) {
    return keys.find((k) => k && k.kty === "RSA" && k.kid === kid) ?? null;
  }
  const rsaKeys = keys.filter((k) => k && k.kty === "RSA");
  return rsaKeys.length === 1 ? rsaKeys[0] : null;
}

async function jwtVerifyJwksCore(token, jwksUrl, cacheTtlMs, opts, nowEpochMs, isSim) {
  const allowed = extractAllowedAlgs(opts);
  if (!allowed || !allowed.has("RS256")) {
    return errClaims("AlgorithmNotAllowed");
  }
  const parsed = parseJwtParts(token);
  if (parsed.error) return errClaims(parsed.error);

  const hdrAlg = parsed.header.alg;
  if (typeof hdrAlg !== "string" || hdrAlg !== "RS256" || !allowed.has(hdrAlg)) {
    return errClaims("AlgorithmNotAllowed");
  }

  const urlStr = extractUrlString(jwksUrl);
  if (!urlStr) return errClaims("JwksFetchFailed");

  const ttl = Math.max(0, Math.trunc(Number(cacheTtlMs ?? 300000)));
  const cached = _jwksCache.get(urlStr);
  let keys = null;
  let usedCache = false;
  if (cached && nowEpochMs - cached.fetchedAtMs < ttl && nowEpochMs >= cached.fetchedAtMs) {
    keys = cached.keys;
    usedCache = true;
  } else {
    keys = await fetchJwks(urlStr, isSim);
    if (!keys) return errClaims("JwksFetchFailed");
    _jwksCache.set(urlStr, { keys, fetchedAtMs: nowEpochMs });
  }

  let jwk = findJwkForHeader(keys, parsed.header.kid);
  // Automatic key rotation handling: if `kid` missed in cached JWKS, force one fresh fetch!
  if (!jwk && usedCache) {
    const freshKeys = await fetchJwks(urlStr, isSim);
    if (!freshKeys) return errClaims("JwksFetchFailed");
    _jwksCache.set(urlStr, { keys: freshKeys, fetchedAtMs: nowEpochMs });
    jwk = findJwkForHeader(freshKeys, parsed.header.kid);
  }
  if (!jwk) return errClaims("KeyNotFound");
  return verifyRs256WithJwkObj(parsed, jwk, opts, nowEpochMs);
}

// Exported FFI bindings for `Std.Crypto` (`LiveCrypto` & `SimCrypto`)
export async function live_crypto_sha256(data) {
  const u8 = toUint8Array(data) ?? new Uint8Array(0);
  return fromUint8Array(await sha256Bytes(u8));
}

export async function live_crypto_hmac_sha256(key, data) {
  const ku8 = toUint8Array(unwrapSecretValue(key)) ?? new Uint8Array(0);
  const du8 = toUint8Array(data) ?? new Uint8Array(0);
  return fromUint8Array(await hmacSha256Bytes(ku8, du8));
}

export async function live_crypto_jwt_sign_hs256_raw(secret, payload_json) {
  return jwtSignHs256Core(secret, payload_json);
}

export async function live_crypto_jwt_verify_hs256_raw(token, secret, opts, now_epoch_ms) {
  return jwtVerifyHs256Core(token, secret, opts, now_epoch_ms);
}

export async function live_crypto_jwt_verify_rs256_jwk_raw(token, public_jwk_json, opts, now_epoch_ms) {
  return jwtVerifyRs256JwkCore(token, public_jwk_json, opts, now_epoch_ms);
}

export async function live_crypto_jwt_verify_jwks_raw(token, jwks_url, cache_ttl_ms, opts, now_epoch_ms) {
  return jwtVerifyJwksCore(token, jwks_url, cache_ttl_ms, opts, now_epoch_ms, false);
}

export async function sim_crypto_sha256(data) {
  const u8 = toUint8Array(data) ?? new Uint8Array(0);
  return fromUint8Array(await sha256Bytes(u8));
}

export async function sim_crypto_hmac_sha256(key, data) {
  const ku8 = toUint8Array(unwrapSecretValue(key)) ?? new Uint8Array(0);
  const du8 = toUint8Array(data) ?? new Uint8Array(0);
  return fromUint8Array(await hmacSha256Bytes(ku8, du8));
}

export async function sim_crypto_jwt_sign_hs256_raw(secret, payload_json) {
  return jwtSignHs256Core(secret, payload_json);
}

export async function sim_crypto_jwt_verify_hs256_raw(token, secret, opts, now_epoch_ms) {
  return jwtVerifyHs256Core(token, secret, opts, now_epoch_ms);
}

export async function sim_crypto_jwt_verify_rs256_jwk_raw(token, public_jwk_json, opts, now_epoch_ms) {
  return jwtVerifyRs256JwkCore(token, public_jwk_json, opts, now_epoch_ms);
}

export async function sim_crypto_jwt_verify_jwks_raw(token, jwks_url, cache_ttl_ms, opts, now_epoch_ms) {
  return jwtVerifyJwksCore(token, jwks_url, cache_ttl_ms, opts, now_epoch_ms, true);
}

export async function signJwtHs256(secret, payload, extraHeader = null) {
  const payloadStr = typeof payload === "string" ? payload : JSON.stringify(payload);
  const r = await jwtSignHs256Core(secret, payloadStr, extraHeader);
  if (r.err_code !== 0) throw new Error(`signJwtHs256 failed (code ${r.err_code})`);
  return r.value;
}

// ---------------------------------------------------------------------------
// High-level WebCrypto Test/Host Helpers (RS256 Keygen & Signing)
// ---------------------------------------------------------------------------

export async function generateRsaKeyPair(kid = "k1") {
  const subtle = getCrypto().subtle;
  const kp = await subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const publicJwk = await subtle.exportKey("jwk", kp.publicKey);
  publicJwk.kid = kid;
  publicJwk.use = "sig";
  publicJwk.alg = "RS256";
  return {
    kid,
    privateKey: kp.privateKey,
    publicKey: kp.publicKey,
    publicJwk,
    publicJwkJson: JSON.stringify(publicJwk),
  };
}

export async function signJwtRs256(privateKey, payload, kid = undefined) {
  const header = kid ? { alg: "RS256", typ: "JWT", kid } : { alg: "RS256", typ: "JWT" };
  const payloadStr = typeof payload === "string" ? payload : JSON.stringify(payload);
  const h64 = base64urlEncodeBytes(TEXT_ENCODER.encode(JSON.stringify(header)));
  const p64 = base64urlEncodeBytes(TEXT_ENCODER.encode(payloadStr));
  const sigBuf = await getCrypto().subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    TEXT_ENCODER.encode(`${h64}.${p64}`),
  );
  return `${h64}.${p64}.${base64urlEncodeBytes(new Uint8Array(sigBuf))}`;
}

export function resetAllSimServices({ seed = 0, startMs = 0, config = {}, metrics = {} } = {}) {
  resetSimClock(startMs);
  resetSimRandom(seed);
  setSimConfig(config);
  resetSimLogs();
  resetSimTraces(seed);
  resetSimMetrics(metrics);
  clearJwksCache();
  _simJwksRegistry.clear();
}
