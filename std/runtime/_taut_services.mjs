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
// Bounded O(1) Ring Buffer & Per-Schedule Simulation Environment (`SimEnv`)
// ---------------------------------------------------------------------------

class BoundedRing {
  constructor(capacity) {
    this.cap = Math.max(1, Math.trunc(capacity));
    this.buf = new Array(this.cap);
    this.head = 0;
    this.tail = 0;
    this.size = 0;
  }
  push(item) {
    if (this.size >= this.cap) return false;
    this.buf[this.tail] = item;
    this.tail = (this.tail + 1) % this.cap;
    this.size++;
    return true;
  }
  shift() {
    if (this.size === 0) return undefined;
    const item = this.buf[this.head];
    this.buf[this.head] = undefined;
    this.head = (this.head + 1) % this.cap;
    this.size--;
    return item;
  }
  clear() {
    this.buf.fill(undefined);
    this.head = 0;
    this.tail = 0;
    this.size = 0;
  }
}

export const DEFAULT_HISTOGRAM_BOUNDS = Object.freeze([
  0, 5, 10, 25, 50, 75, 100, 250, 500, 750, 1000, 2500, 5000, 7500, 10000,
]);

function normalizeHistogramBounds(bounds) {
  if (!Array.isArray(bounds) || bounds.length === 0) return DEFAULT_HISTOGRAM_BOUNDS;
  const out = [];
  for (let i = 0; i < bounds.length; i++) {
    const b = Number(bounds[i]);
    if (!Number.isFinite(b)) return DEFAULT_HISTOGRAM_BOUNDS;
    if (i > 0 && b <= out[i - 1]) return DEFAULT_HISTOGRAM_BOUNDS;
    out.push(b);
  }
  return Object.freeze(out);
}

const LOG_LEVEL_RANK = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  off: 100,
};

function normalizeLogLevel(level) {
  if (typeof level === "string") {
    const l = level.toLowerCase();
    return Object.hasOwn(LOG_LEVEL_RANK, l) ? l : "info";
  }
  if (level && typeof level === "object" && typeof level.tag === "string") {
    const l = level.tag.toLowerCase();
    return Object.hasOwn(LOG_LEVEL_RANK, l) ? l : "info";
  }
  if (level && typeof level === "object" && typeof level._tag === "number") {
    const names = ["debug", "info", "warn", "error"];
    return names[level._tag] ?? "info";
  }
  return "info";
}

function isLogLevelEnabled(level, minLevel) {
  const r = LOG_LEVEL_RANK[normalizeLogLevel(level)] ?? 20;
  const minR = LOG_LEVEL_RANK[normalizeLogLevel(minLevel)] ?? 10;
  return r >= minR;
}

function extractExporterFns(exporter, flush_async) {
  const exportFn =
    typeof exporter === "function"
      ? exporter
      : exporter && typeof exporter.export === "function"
        ? (item) => exporter.export(item)
        : null;
  const flushAsyncHook =
    typeof flush_async === "function"
      ? flush_async
      : exporter && typeof exporter.flush_async === "function"
        ? (deadlineMs) => exporter.flush_async(deadlineMs)
        : null;
  return { exportFn, flushAsyncHook };
}

function awaitWithDeadline(promise, deadlineMs) {
  if (!promise || typeof promise.then !== "function") {
    return Promise.resolve({ timedOut: false });
  }
  const hasDeadline = typeof deadlineMs === "number" && Number.isFinite(deadlineMs) && deadlineMs >= 0;
  if (!hasDeadline) {
    return promise.then(
      () => ({ timedOut: false }),
      () => ({ timedOut: false }),
    );
  }
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({ timedOut: true });
      }
    }, Math.trunc(deadlineMs));
    promise.then(
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ timedOut: false });
        }
      },
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ timedOut: false });
        }
      },
    );
  });
}

function createMetricsCollector({
  maxCardinality = 256,
  maxBufferSize = 1024,
  exporter = null,
  flush_async = null,
  histogramBounds = DEFAULT_HISTOGRAM_BOUNDS,
  isSim = false,
} = {}) {
  const { exportFn, flushAsyncHook } = extractExporterFns(exporter, flush_async);
  return {
    isSim,
    maxCardinality: Math.max(1, Math.trunc(maxCardinality)),
    maxBufferSize: Math.max(1, Math.trunc(maxBufferSize)),
    histogramBounds: normalizeHistogramBounds(histogramBounds),
    exporter: exportFn,
    flushAsyncHook,
    counters: new Map(),
    gauges: new Map(),
    histograms: new Map(),
    labelSets: new Map(), // metricName -> Set<canonicalLabelKey>
    exportQueue: [], // bounded sim sample queue (6C compatibility)
    dirtySeriesCount: 0, // live mode direct-aggregation dirty counter
    exportedCount: 0,
    droppedCount: 0,
    cardinalityOverflowCount: 0,
    inFlight: false,
    inFlightPromise: null,
    pendingFlush: false,
    closed: false,
  };
}

const SIM_ENV_TAG = Symbol.for("taut.simEnv");

function isSimEnv(x) {
  return x !== null && typeof x === "object" && x[SIM_ENV_TAG] === true;
}

export function createSimEnv({
  seed = 0,
  startMs = 0,
  config = {},
  metrics = {},
  logMinLevel = "debug",
} = {}) {
  const clamped = Math.max(EPOCH_MS_MIN, Math.min(EPOCH_MS_MAX, Math.trunc(startMs)));
  const env = {
    [SIM_ENV_TAG]: true,
    clock: {
      nowMs: clamped,
      monoMs: Math.max(0, clamped),
    },
    rng: createXoshiro128StarStar(seed >>> 0),
    config: config && typeof config === "object" ? { ...config } : {},
    logMinLevel: normalizeLogLevel(logMinLevel),
    logs: [],
    trace: {
      spans: [],
      activeSpans: new Map(),
      pendingHandle: null,
      rng: createXoshiro128StarStar(seed >>> 0),
      droppedCount: 0,
    },
    metrics: createMetricsCollector({ ...metrics, isSim: true }),
    jwksRegistry: new Map(),
    jwksCache: new Map(),
    jwksFetchCount: 0,
  };
  return env;
}

let _defaultSimEnv = createSimEnv();
let _simBoundCtx = null;

function resolveSimEnv(ctxOrEnv) {
  if (isSimEnv(ctxOrEnv)) return ctxOrEnv;
  if (ctxOrEnv && typeof ctxOrEnv === "object" && isSimEnv(ctxOrEnv.sim)) {
    return ctxOrEnv.sim;
  }
  if (_simBoundCtx && typeof _simBoundCtx === "object" && isSimEnv(_simBoundCtx.sim)) {
    return _simBoundCtx.sim;
  }
  return _defaultSimEnv;
}

export function attachSimEnv(ctx, optsOrEnv) {
  const env = isSimEnv(optsOrEnv) ? optsOrEnv : createSimEnv(optsOrEnv);
  if (ctx && typeof ctx === "object") {
    ctx.sim = env;
  }
  return env;
}

export function getSimEnv(ctxOrEnv) {
  return resolveSimEnv(ctxOrEnv);
}

export function withSimEnv(envOrOpts, fn) {
  const env = isSimEnv(envOrOpts) ? envOrOpts : createSimEnv(envOrOpts);
  const prev = _simBoundCtx;
  _simBoundCtx = { sim: env };
  let isAsync = false;
  try {
    const res = fn(env);
    if (res && typeof res.then === "function") {
      isAsync = true;
      return res.finally(() => {
        _simBoundCtx = prev;
      });
    }
    return res;
  } finally {
    if (!isAsync) _simBoundCtx = prev;
  }
}

// ---------------------------------------------------------------------------
// 1. Std.Clock (LiveClock & SimClock bound to virtual `S.t`)
// ---------------------------------------------------------------------------

export function bindSimContext(simCtx) {
  const prev = _simBoundCtx;
  _simBoundCtx = simCtx ?? null;
  return () => {
    _simBoundCtx = prev;
  };
}

export function setSimClock(epochMs, monoMs = epochMs, ctxOrEnv) {
  const env = resolveSimEnv(ctxOrEnv);
  env.clock.nowMs = Math.max(EPOCH_MS_MIN, Math.min(EPOCH_MS_MAX, Math.trunc(epochMs)));
  env.clock.monoMs = Math.max(0, Math.trunc(monoMs));
}

export function advanceSimClock(deltaMs, ctxOrEnv) {
  const env = resolveSimEnv(ctxOrEnv);
  const d = Math.trunc(deltaMs);
  env.clock.nowMs = Math.max(EPOCH_MS_MIN, Math.min(EPOCH_MS_MAX, env.clock.nowMs + d));
  env.clock.monoMs = Math.max(0, env.clock.monoMs + Math.max(0, d));
}

export function resetSimClock(startMs = 0, ctxOrEnv) {
  if (!ctxOrEnv) _simBoundCtx = null;
  setSimClock(startMs, Math.max(0, startMs), ctxOrEnv);
}

export function live_clock_now() {
  return Date.now();
}

function liveMonoNowFractional() {
  const perf = globalThis.performance;
  if (perf && typeof perf.now === "function") {
    return perf.now();
  }
  return Date.now();
}

export function live_clock_monotonic() {
  return Math.max(0, Math.trunc(liveMonoNowFractional()));
}

function readBoundVirtualTime(ctxOrEnv) {
  if (ctxOrEnv && typeof ctxOrEnv === "object" && !isSimEnv(ctxOrEnv)) {
    if (ctxOrEnv.S && typeof ctxOrEnv.S.t === "number") return Math.trunc(ctxOrEnv.S.t);
    if (typeof ctxOrEnv.now === "number") return Math.trunc(ctxOrEnv.now);
  }
  if (_simBoundCtx && typeof _simBoundCtx === "object") {
    const matchesEnv =
      !isSimEnv(ctxOrEnv) ||
      _simBoundCtx.sim === ctxOrEnv ||
      (_simBoundCtx.sim === undefined && ctxOrEnv === _defaultSimEnv);
    if (matchesEnv) {
      if (_simBoundCtx.S && typeof _simBoundCtx.S.t === "number") {
        return Math.trunc(_simBoundCtx.S.t);
      }
      if (typeof _simBoundCtx.now === "number") {
        return Math.trunc(_simBoundCtx.now);
      }
    }
  }
  return null;
}

export function sim_clock_now(ctx) {
  const vt = readBoundVirtualTime(ctx);
  if (vt !== null) return vt;
  return resolveSimEnv(ctx).clock.nowMs;
}

export function sim_clock_monotonic(ctx) {
  const vt = readBoundVirtualTime(ctx);
  if (vt !== null) return Math.max(0, vt);
  return resolveSimEnv(ctx).clock.monoMs;
}

// ---------------------------------------------------------------------------
// 2. Std.Random (LiveRandom CSPRNG & SimRandom xoshiro128** + UUID v4/v7)
// ---------------------------------------------------------------------------

export function resetSimRandom(seed = 0, ctxOrEnv) {
  resolveSimEnv(ctxOrEnv).rng = createXoshiro128StarStar(seed >>> 0);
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

export function sim_random_bytes_raw(n, ctx) {
  if (!Number.isSafeInteger(n) || n < 0 || n > 16777216) {
    return { err_code: 1, bytes: EMPTY_BYTES };
  }
  return { err_code: 0, bytes: fromUint8Array(resolveSimEnv(ctx).rng.nextBytes(n)) };
}

export function sim_random_int_range_raw(lo, hi, ctx) {
  return unbiasedIntRange(lo, hi, resolveSimEnv(ctx).rng.nextU32);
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

export function sim_random_bytes(n, ctx) {
  const r = sim_random_bytes_raw(n, ctx);
  if (r.err_code !== 0) throw new RangeError("InvalidLength");
  return r.bytes;
}

export function sim_random_int_range(lo, hi, ctx) {
  const r = sim_random_int_range_raw(lo, hi, ctx);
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
let _lastEnvSnapshot = null;
const _configSchemaMetaCache = new WeakMap();

export function setLiveEnv(envObj) {
  _liveEnvBinding = envObj ?? null;
}

export function setSimConfig(record, ctxOrEnv) {
  resolveSimEnv(ctxOrEnv).config = record && typeof record === "object" ? { ...record } : {};
}

export function live_config_snapshot() {
  const src =
    _liveEnvBinding ??
    (typeof globalThis.process !== "undefined" && globalThis.process?.env
      ? globalThis.process.env
      : typeof globalThis.Bun !== "undefined" && globalThis.Bun?.env
        ? globalThis.Bun.env
        : {});
  const out = {};
  for (const k of Object.keys(src)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    if (src[k] !== undefined) out[k] = src[k];
  }
  const snap = JSON.stringify(out);
  _lastEnvSnapshot = snap;
  return snap;
}

export function sim_config_snapshot(ctx) {
  const snap = JSON.stringify(resolveSimEnv(ctx).config);
  _lastEnvSnapshot = snap;
  return snap;
}

function toUpperSnakeCase(fieldName) {
  return String(fieldName)
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toUpperCase();
}

function setOwnField(obj, key, val) {
  if (key === "__proto__" || key === "constructor" || key === "prototype") {
    Object.defineProperty(obj, key, {
      value: val,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    obj[key] = val;
  }
}

function hasOnlyTypeAcceptableErrors(pr) {
  if (pr.ok) return true;
  if (pr.kinds.length === 0) return false;
  for (let i = 0; i < pr.kinds.length; i++) {
    const k = pr.kinds[i];
    if (k !== "Taut.Boundary.RangeError" && k !== "Taut.Boundary.InvariantViolation") {
      return false;
    }
  }
  return true;
}

function probeConfigField(schema, fnm, totalFields, testVal) {
  const obj = {};
  setOwnField(obj, fnm, testVal);
  let res;
  try {
    res = schema._decode(obj);
  } catch {
    return { ok: false, kinds: ["Taut.Boundary.TypeMismatch"], messages: [], paths: [] };
  }
  if (res && res.ok === true) {
    return { ok: true, kinds: [], messages: [], paths: [] };
  }
  const errs = Array.isArray(res?.errors) ? res.errors : [];
  let missingOtherRemaining = totalFields - 1;
  const ownErrs = [];
  for (let i = 0; i < errs.length; i++) {
    const e = errs[i];
    const p = Array.isArray(e?.path) ? e.path : [];
    if (
      missingOtherRemaining > 0 &&
      e?.kind === "Taut.Boundary.MissingField" &&
      p.length === 1 &&
      p[0] !== fnm
    ) {
      missingOtherRemaining--;
      continue;
    }
    ownErrs.push(e);
  }
  return {
    ok: ownErrs.length === 0,
    kinds: ownErrs.map((e) => String(e?.kind ?? "")),
    messages: ownErrs.map((e) => String(e?.message ?? "")),
    paths: ownErrs.map((e) => (Array.isArray(e?.path) ? e.path.join(".") : String(e?.path ?? ""))),
  };
}

function inspectConfigSchema(schema) {
  const cached = _configSchemaMetaCache.get(schema);
  if (cached !== undefined) return cached;

  const probedFields = [];
  const seenProbed = new Set();
  const probeProxy = new Proxy(
    {},
    {
      getOwnPropertyDescriptor(_target, prop) {
        if (
          typeof prop === "string" &&
          prop !== "__proto__" &&
          prop !== "constructor" &&
          prop !== "prototype"
        ) {
          if (!seenProbed.has(prop)) {
            seenProbed.add(prop);
            probedFields.push(prop);
          }
        }
        return undefined;
      },
      ownKeys() {
        return [];
      },
    },
  );

  let emptyRes;
  try {
    emptyRes = schema._decode(probeProxy);
  } catch {
    const meta = { isStruct: false, fields: [] };
    _configSchemaMetaCache.set(schema, meta);
    return meta;
  }

  if (probedFields.length === 0) {
    let isEmptyStruct = false;
    if (emptyRes && emptyRes.ok === true) {
      try {
        const extraRes = schema._decode({ __taut_probe_unknown__: "x" });
        isEmptyStruct =
          !extraRes?.ok &&
          Array.isArray(extraRes?.errors) &&
          extraRes.errors.some((e) => e?.kind === "Taut.Boundary.UnknownField");
      } catch {
        isEmptyStruct = false;
      }
    }
    const meta = { isStruct: isEmptyStruct, fields: [] };
    _configSchemaMetaCache.set(schema, meta);
    return meta;
  }

  if (probedFields.length === 1 && probedFields[0] === "tag") {
    try {
      const adtRes = schema._decode({ tag: "__taut_probe_bad_tag__" });
      if (
        !adtRes?.ok &&
        Array.isArray(adtRes?.errors) &&
        adtRes.errors.some((e) => {
          const m = String(e?.message ?? "");
          return m.includes("Unknown variant") || m.includes("Expected Option tag");
        })
      ) {
        const meta = { isStruct: false, fields: [] };
        _configSchemaMetaCache.set(schema, meta);
        return meta;
      }
    } catch {
      // Fall through as struct
    }
  }

  const totalFields = probedFields.length;
  const hasRedacted = (pr) =>
    pr.paths.some((p) => p.includes("<redacted>")) ||
    pr.messages.some((m) => m.includes("<redacted>") || m.includes("(redacted)"));

  const fields = [];
  for (let i = 0; i < totalFields; i++) {
    const fnm = probedFields[i];
    const pNull = probeConfigField(schema, fnm, totalFields, null);
    const pInt = probeConfigField(schema, fnm, totalFields, 0);
    const pBool = probeConfigField(schema, fnm, totalFields, true);
    const isSecret = hasRedacted(pInt) || hasRedacted(pBool) || hasRedacted(pNull);

    const acceptsInt = hasOnlyTypeAcceptableErrors(pInt);
    let coerceKind = "none";
    if (acceptsInt) {
      const pFloat = probeConfigField(schema, fnm, totalFields, 0.5);
      coerceKind = hasOnlyTypeAcceptableErrors(pFloat) ? "float" : "int";
    } else if (hasOnlyTypeAcceptableErrors(pBool)) {
      coerceKind = "bool";
    }

    let optionalKind = "none";
    if (hasOnlyTypeAcceptableErrors(pNull)) {
      const isUnit = pBool.messages.some((m) => m === "Expected null for Unit");
      if (!isUnit) {
        optionalKind = "null";
      }
    } else {
      const pTaggedNone = probeConfigField(schema, fnm, totalFields, { tag: "None" });
      if (hasOnlyTypeAcceptableErrors(pTaggedNone)) {
        const pTaggedExtra = probeConfigField(schema, fnm, totalFields, {
          tag: "None",
          __taut_probe_extra__: "x",
        });
        const pTaggedBad = probeConfigField(schema, fnm, totalFields, {
          tag: "__taut_probe_bad_tag__",
        });
        const pTaggedSome = probeConfigField(schema, fnm, totalFields, { tag: "Some" });
        if (
          !pTaggedExtra.ok &&
          !pTaggedBad.ok &&
          pTaggedSome.kinds.includes("Taut.Boundary.MissingField")
        ) {
          optionalKind = "tagged";
        }
      }
    }

    fields.push(
      Object.freeze({
        name: fnm,
        envName: toUpperSnakeCase(fnm),
        optionalKind,
        coerceKind,
        isSecret,
      }),
    );
  }

  const meta = Object.freeze({ isStruct: true, fields: Object.freeze(fields) });
  _configSchemaMetaCache.set(schema, meta);
  return meta;
}

const ENV_INT_RE = /^(?:0|-?[1-9][0-9]*)$/;
const ENV_FLOAT_RE = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;

function coerceEnvValue(raw, coerceKind) {
  if (typeof raw !== "string") return raw;
  if (coerceKind === "int") {
    if (!ENV_INT_RE.test(raw)) return raw;
    if (raw.length > 17) return Number(raw);
    const bv = BigInt(raw);
    if (bv < BigInt(MIN_SAFE) || bv > BigInt(MAX_SAFE)) {
      return Number(raw);
    }
    const n = Number(bv);
    return n === 0 ? 0 : n;
  }
  if (coerceKind === "bool") {
    if (raw === "true") return true;
    if (raw === "false") return false;
    return raw;
  }
  if (coerceKind === "float") {
    if (!ENV_FLOAT_RE.test(raw)) return raw;
    const n = Number(raw);
    if (!Number.isFinite(n)) return raw;
    return n === 0 ? 0 : n;
  }
  return raw;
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

function decodeConfigCore(schema, rawJson, opts) {
  const envMode =
    opts && typeof opts === "object" && typeof opts.env === "boolean"
      ? opts.env
      : typeof rawJson === "string" && _lastEnvSnapshot !== null && rawJson === _lastEnvSnapshot;
  _lastEnvSnapshot = null;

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

  let inputForDecode = parsed;
  const extraSecrets = [];
  const meta = inspectConfigSchema(schema);
  if (meta && meta.isStruct) {
    if (envMode) {
      const normalized = {};
      for (let i = 0; i < meta.fields.length; i++) {
        const f = meta.fields[i];
        let found = false;
        let rawVal;
        if (Object.hasOwn(parsed, f.name) && parsed[f.name] !== undefined) {
          found = true;
          rawVal = parsed[f.name];
        } else if (
          f.envName !== f.name &&
          Object.hasOwn(parsed, f.envName) &&
          parsed[f.envName] !== undefined
        ) {
          found = true;
          rawVal = parsed[f.envName];
        }
        if (found) {
          if (f.isSecret && typeof rawVal === "string" && rawVal.length > 0) {
            extraSecrets.push(rawVal);
          }
          setOwnField(normalized, f.name, coerceEnvValue(rawVal, f.coerceKind));
        } else if (f.optionalKind === "null") {
          setOwnField(normalized, f.name, null);
        } else if (f.optionalKind === "tagged") {
          setOwnField(normalized, f.name, { tag: "None" });
        }
      }
      inputForDecode = normalized;
    } else {
      let needsOptionalFill = false;
      for (let i = 0; i < meta.fields.length; i++) {
        const f = meta.fields[i];
        if (f.isSecret && Object.hasOwn(parsed, f.name) && typeof parsed[f.name] === "string" && parsed[f.name].length > 0) {
          extraSecrets.push(parsed[f.name]);
        }
        if (
          f.optionalKind !== "none" &&
          (!Object.hasOwn(parsed, f.name) || parsed[f.name] === undefined)
        ) {
          needsOptionalFill = true;
        }
      }
      if (needsOptionalFill) {
        const filled = {};
        const ownKeys = Object.keys(parsed);
        for (let i = 0; i < ownKeys.length; i++) {
          const k = ownKeys[i];
          if (parsed[k] !== undefined) {
            setOwnField(filled, k, parsed[k]);
          }
        }
        for (let i = 0; i < meta.fields.length; i++) {
          const f = meta.fields[i];
          if (!Object.hasOwn(filled, f.name)) {
            if (f.optionalKind === "null") {
              setOwnField(filled, f.name, null);
            } else if (f.optionalKind === "tagged") {
              setOwnField(filled, f.name, { tag: "None" });
            }
          }
        }
        inputForDecode = filled;
      }
    }
  }

  const secretCandidates = extraSecrets.concat(collectPossibleSecretStrings(inputForDecode));
  let res;
  try {
    res = schema._decode(inputForDecode);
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
let _hasValidatedConfigValue = false;

export function config_validate_raw(schema, rawJson) {
  const r = decodeConfigCore(schema, rawJson);
  if (r.ok) {
    _lastValidatedConfigValue = r.value;
    _hasValidatedConfigValue = true;
    return { err_code: 0, errors: [] };
  }
  _lastValidatedConfigValue = undefined;
  _hasValidatedConfigValue = false;
  if (r.error.tag === "ValidationFailed") {
    return { err_code: 1, errors: r.error._0 };
  }
  if (r.error.tag === "InvalidSchema") {
    return { err_code: 2, errors: [] };
  }
  return { err_code: 3, errors: [] };
}

export function config_extract_ok(schema, rawJson) {
  if (_hasValidatedConfigValue) {
    const v = _lastValidatedConfigValue;
    _lastValidatedConfigValue = undefined;
    _hasValidatedConfigValue = false;
    return v;
  }
  const r = decodeConfigCore(schema, rawJson);
  if (!r.ok) throw new Error("config_extract_ok called on invalid config");
  return r.value;
}

export function decodeConfigJs(schema, rawObjOrJson, opts) {
  return decodeConfigCore(schema, rawObjOrJson, opts);
}

// ---------------------------------------------------------------------------
// 4. Std.Log (Structured JSON Lines, Linked Frames, Trace Correlation, Pluggable Sink)
// ---------------------------------------------------------------------------

const MAX_LOG_FIELD_DEPTH = 16;
const MAX_LOG_FIELDS_PER_REC = 64;
const MAX_LOG_STR_LEN = 2048;
const MAX_SPAN_ATTRS = 64;
const MAX_SPAN_EVENTS = 64;
const MAX_SPAN_LINKS = 32;
const MAX_DYNAMIC_LABEL_LEN = 128;

const SENSITIVE_HEADER_KEYS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
]);

function truncateStr(s, maxLen) {
  const str = String(s ?? "");
  return str.length > maxLen ? str.slice(0, maxLen) : str;
}

function sanitizeNominalTag(raw, fallback = "Error") {
  if (isSecretWrapper(raw)) return SECRET_REDACTED;
  let s = String(raw ?? "").trim();
  if (!s) return fallback;
  // Strip any parenthesized payload or whitespace/newlines so secrets/PII can never leak.
  const paren = s.indexOf("(");
  if (paren >= 0) s = s.slice(0, paren);
  let out = "";
  for (let i = 0; i < s.length && out.length < 96; i++) {
    const ch = s[i];
    const code = s.charCodeAt(i);
    if (
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      ch === "_" ||
      ch === "-" ||
      ch === "." ||
      ch === ":"
    ) {
      out += ch;
    } else {
      break;
    }
  }
  return out || fallback;
}

// Immutable `_ctx.tel` helpers (RFC-0002 §5.1 — single `_ctx.tel` slot `{ span, fields, suppressed }`)
function cloneCtxWithTel(ctx, patch) {
  const baseTel = ctx && typeof ctx === "object" && ctx.tel && typeof ctx.tel === "object" ? ctx.tel : {};
  const nextTel = Object.freeze({ ...baseTel, ...patch });
  if (ctx && typeof ctx === "object") {
    if (typeof ctx.withCaps === "function" && Object.getPrototypeOf(ctx) !== Object.prototype) {
      const next = Object.assign(Object.create(Object.getPrototypeOf(ctx)), ctx, { tel: nextTel });
      return next;
    }
    return Object.freeze({ ...ctx, tel: nextTel });
  }
  return Object.freeze({ tel: nextTel });
}

export function withTelFields(ctx, fields, fn) {
  const prevNode = ctx?.tel?.fields ?? null;
  const prevDepth = prevNode && typeof prevNode.depth === "number" ? prevNode.depth : 0;
  const node =
    prevDepth < MAX_LOG_FIELD_DEPTH
      ? Object.freeze({ fields: Array.isArray(fields) ? fields : [], parent: prevNode, depth: prevDepth + 1 })
      : prevNode;
  const nextCtx = cloneCtxWithTel(ctx, { fields: node });
  let isAsync = false;
  try {
    const res = fn(nextCtx);
    if (res && typeof res.then === "function") {
      isAsync = true;
      return res;
    }
    return res;
  } finally {
    void isAsync;
  }
}

export function withSuppressedTracing(ctx, fn) {
  const nextCtx = cloneCtxWithTel(ctx, { suppressed: true });
  return fn(nextCtx);
}

const TAUT_TEL_LOG_RAW = Symbol.for("taut.telLogRaw");
const TAUT_TEL_WITH_CAPS = Symbol.for("taut.telWithCaps");
let _currentSyncLogTel = null;

function wrapLogCapForTel(logCap) {
  if (!logCap || typeof logCap !== "object") return logCap;
  if (logCap[TAUT_TEL_LOG_RAW]) return logCap;
  const raw = logCap;
  const callWithTel = (method, cc, args) => {
    const prev = _currentSyncLogTel;
    _currentSyncLogTel = cc && typeof cc === "object" && cc.tel ? cc.tel : null;
    try {
      return raw[method](cc, ...args);
    } finally {
      _currentSyncLogTel = prev;
    }
  };
  return Object.freeze({
    [TAUT_TEL_LOG_RAW]: raw,
    debug: (cc, message, fields) => callWithTel("debug", cc, [message, fields]),
    info: (cc, message, fields) => callWithTel("info", cc, [message, fields]),
    warn: (cc, message, fields) => callWithTel("warn", cc, [message, fields]),
    err: (cc, message, fields) => callWithTel("err", cc, [message, fields]),
    emit: (cc, level, message, fields) => callWithTel("emit", cc, [level, message, fields]),
    enabled: (cc, level) => raw.enabled(cc, level),
  });
}

function wrapLogCapsObj(caps) {
  if (!caps || typeof caps !== "object") return caps;
  let nextCaps = null;
  for (const k of Object.keys(caps)) {
    if (
      k.endsWith(".Log.Log") &&
      caps[k] &&
      typeof caps[k].info === "function" &&
      !caps[k][TAUT_TEL_LOG_RAW]
    ) {
      if (!nextCaps) nextCaps = { ...caps };
      nextCaps[k] = wrapLogCapForTel(caps[k]);
    }
  }
  return nextCaps ?? caps;
}

function wrapWithCapsForTel(baseWithCaps) {
  const wrapped = function withCapsTelWrapped(v) {
    const wv = wrapLogCapsObj(v);
    const res = baseWithCaps.call(this, wv);
    if (res && typeof res === "object" && Object.isExtensible(res) && res.caps && typeof res.caps === "object") {
      const wc = wrapLogCapsObj(res.caps);
      if (wc !== res.caps) res.caps = Object.freeze(wc);
    }
    return res;
  };
  wrapped[TAUT_TEL_WITH_CAPS] = baseWithCaps;
  return wrapped;
}

function plainWithCapsForTel(v) {
  const wv = wrapLogCapsObj(v);
  return Object.freeze({
    ...this,
    caps: Object.freeze({ ...(this && typeof this === "object" ? this.caps : undefined), ...wv }),
  });
}
plainWithCapsForTel[TAUT_TEL_WITH_CAPS] = plainWithCapsForTel;

function attachTelToScope(scope, telPatch) {
  if (!scope || typeof scope !== "object") return;
  const baseTel = scope.tel && typeof scope.tel === "object" ? scope.tel : {};
  const nextTel = Object.freeze({ ...baseTel, ...telPatch });
  if (Object.isExtensible(scope)) {
    scope.tel = nextTel;
    const caps = scope.caps;
    if (caps && typeof caps === "object") {
      const nextCaps = wrapLogCapsObj(caps);
      if (nextCaps !== caps) {
        scope.caps = Object.freeze(nextCaps);
      }
    }
    if (typeof scope.withCaps === "function") {
      if (!scope.withCaps[TAUT_TEL_WITH_CAPS]) {
        scope.withCaps = wrapWithCapsForTel(scope.withCaps);
      }
    } else {
      scope.withCaps = plainWithCapsForTel;
    }
  }
}

export function trace_bind_scope_span(scope, handle) {
  const spanObj =
    handle &&
    isValidLowerHexNonZero(handle.trace_id, 32) &&
    isValidLowerHexNonZero(handle.span_id, 16)
      ? Object.freeze({
          trace_id: handle.trace_id,
          span_id: handle.span_id,
          trace_flags: 1,
        })
      : null;
  attachTelToScope(scope, { span: spanObj, suppressed: false });
}

export function trace_bind_scope_suppressed(scope) {
  attachTelToScope(scope, { span: null, suppressed: true });
}

export function isTracingSuppressed(ctx) {
  const tel = ctx && typeof ctx === "object" && ctx.tel ? ctx.tel : _currentSyncLogTel;
  return Boolean(tel && tel.suppressed === true);
}

export function createTelSpanContext(ctx, spanCtx) {
  return cloneCtxWithTel(ctx, { span: spanCtx ? Object.freeze({ ...spanCtx }) : null });
}

function createLiveLogPipeline({ maxBuffer = 1024, sink = null, exporter = null, flush_async = null } = {}) {
  const target = sink ?? exporter;
  let exportFn = null;
  let flushAsyncHook = typeof flush_async === "function" ? flush_async : null;
  if (typeof target === "function") {
    exportFn = target;
  } else if (target && typeof target === "object") {
    if (typeof target.recordLog === "function") {
      exportFn = (rec) => {
        const ok = target.recordLog(
          rec.level,
          rec.message,
          rec.fields,
          rec.trace_id || rec.span_id ? { traceId: rec.trace_id, spanId: rec.span_id } : undefined,
        );
        if (ok === false) throw new Error("LogSinkFull");
      };
    } else if (typeof target.export === "function") {
      exportFn = (rec) => target.export(rec);
    }
    if (!flushAsyncHook) {
      if (typeof target.flush_async === "function") {
        flushAsyncHook = (dl) => target.flush_async(dl);
      } else if (typeof target.flushAsync === "function") {
        flushAsyncHook = (dl) => target.flushAsync(dl);
      }
    }
  }
  return {
    ring: new BoundedRing(maxBuffer),
    maxBuffer: Math.max(1, Math.trunc(maxBuffer)),
    exporter: exportFn,
    flushAsyncHook,
    exportedCount: 0,
    droppedCount: 0,
    inFlight: false,
    inFlightPromise: null,
    closed: false,
  };
}

let _liveLogWriter = null;
let _liveLogMinLevel = "debug";
let _liveLogPipeline = createLiveLogPipeline();

// O(1) linked log context frames for Taut `Log.with_fields` (zero ancestor array copy, bounded depth 16)
let _nextLogFrameId = 1;
let _stagedLogFrame = null;
let _activeLogFrameHead = null;
let _nextLogFrameToken = 1;

export function log_stage_frame(fields) {
  const frame = { id: _nextLogFrameId++, fields: Array.isArray(fields) ? fields : [] };
  _stagedLogFrame = frame;
  return frame;
}

export function log_take_staged_frame() {
  const f = _stagedLogFrame;
  _stagedLogFrame = null;
  return f ?? { id: 0, fields: [] };
}

export function log_push_active_frame(frame) {
  const prevDepth = _activeLogFrameHead ? _activeLogFrameHead.depth : 0;
  if (prevDepth >= MAX_LOG_FIELD_DEPTH) return 0;
  const token = _nextLogFrameToken++;
  _activeLogFrameHead = {
    frame,
    prev: _activeLogFrameHead,
    depth: prevDepth + 1,
    token,
  };
  return token;
}

export function log_pop_active_frame(token) {
  if (token <= 0 || !_activeLogFrameHead) return;
  if (_activeLogFrameHead.token === token) {
    _activeLogFrameHead = _activeLogFrameHead.prev;
    return;
  }
  // Defensive unlink if an inner frame failed abnormally
  let cur = _activeLogFrameHead;
  while (cur && cur.prev) {
    if (cur.prev.token === token) {
      cur.prev = cur.prev.prev;
      return;
    }
    cur = cur.prev;
  }
}

export function log_cleanup_frame(frame) {
  if (!frame || !_activeLogFrameHead) return;
  while (_activeLogFrameHead && _activeLogFrameHead.frame === frame) {
    _activeLogFrameHead = _activeLogFrameHead.prev;
  }
  let cur = _activeLogFrameHead;
  while (cur && cur.prev) {
    if (cur.prev.frame === frame) {
      cur.prev = cur.prev.prev;
    } else {
      cur = cur.prev;
    }
  }
}

export function log_eval_fields_thunk(thunk) {
  try {
    const res = typeof thunk === "function" ? thunk() : [];
    return Array.isArray(res) ? res : [];
  } catch (err) {
    const tag = sanitizeNominalTag(err?.tag || err?.kind || err?.name || "Defect", "Defect");
    return [{ _tag: 0, tag: "Str", _0: "taut.log.thunk_defect", _1: tag }];
  }
}

function pumpLiveLogPipeline(pipe) {
  if (pipe.closed || pipe.inFlight || !pipe.exporter) return pipe.inFlightPromise;
  while (!pipe.closed && pipe.ring.size > 0) {
    const rec = pipe.ring.shift();
    let res;
    try {
      res = pipe.exporter(rec);
    } catch {
      if (!pipe.closed) pipe.droppedCount++;
      continue;
    }
    if (res && typeof res.then === "function") {
      pipe.inFlight = true;
      const loopPromise = (async () => {
        let curPromise = res;
        while (true) {
          try {
            await curPromise;
            if (!pipe.closed) pipe.exportedCount++;
          } catch {
            if (!pipe.closed) pipe.droppedCount++;
          }
          if (pipe.closed || pipe.ring.size === 0) break;
          let nextRes = null;
          let gotAsync = false;
          while (!pipe.closed && pipe.ring.size > 0) {
            const nextRec = pipe.ring.shift();
            try {
              nextRes = pipe.exporter(nextRec);
            } catch {
              if (!pipe.closed) pipe.droppedCount++;
              continue;
            }
            if (nextRes && typeof nextRes.then === "function") {
              gotAsync = true;
              break;
            } else {
              if (!pipe.closed) pipe.exportedCount++;
            }
          }
          if (!gotAsync) break;
          curPromise = nextRes;
        }
        pipe.inFlight = false;
        pipe.inFlightPromise = null;
      })();
      pipe.inFlightPromise = loopPromise;
      return loopPromise;
    } else {
      if (!pipe.closed) pipe.exportedCount++;
    }
  }
  return null;
}

export function configureLogging({ minLevel, maxBuffer = 1024, sink = null, exporter = null, writer = undefined, flush_async = null } = {}) {
  if (minLevel !== undefined) _liveLogMinLevel = normalizeLogLevel(minLevel);
  if (writer !== undefined) _liveLogWriter = typeof writer === "function" ? writer : null;
  _liveLogPipeline.closed = true;
  _liveLogPipeline.ring.clear();
  _liveLogPipeline = createLiveLogPipeline({ maxBuffer, sink, exporter, flush_async });
}

export function setLiveLogSink(sink, opts = {}) {
  configureLogging({ ...opts, sink });
}

export function resetLiveLogging(opts = {}) {
  _liveLogWriter = null;
  _liveLogMinLevel = normalizeLogLevel(opts.minLevel ?? "debug");
  _liveLogPipeline.closed = true;
  _liveLogPipeline.ring.clear();
  _liveLogPipeline = createLiveLogPipeline(opts);
  _stagedLogFrame = null;
  _activeLogFrameHead = null;
}

export function getLogStats() {
  const pipe = _liveLogPipeline;
  return {
    exported_count: pipe.exportedCount,
    dropped_count: pipe.droppedCount,
    buffered_count: pipe.ring.size,
    in_flight: pipe.inFlight,
  };
}

export function live_log_flush() {
  const pipe = _liveLogPipeline;
  if (pipe.closed) return;
  if (!pipe.exporter) {
    const n = pipe.ring.size;
    pipe.ring.clear();
    pipe.exportedCount += n;
    return;
  }
  pumpLiveLogPipeline(pipe);
}

export async function live_log_flush_async(deadlineMs) {
  const pipe = _liveLogPipeline;
  if (pipe.closed) {
    return { ok: true, timedOut: false, exported_count: 0, dropped_count: 0 };
  }
  if (!pipe.exporter) {
    const n = pipe.ring.size;
    pipe.ring.clear();
    pipe.exportedCount += n;
  } else {
    pumpLiveLogPipeline(pipe);
  }
  const tasks = [];
  if (pipe.inFlightPromise) tasks.push(pipe.inFlightPromise);
  if (pipe.flushAsyncHook) {
    try {
      const hr = pipe.flushAsyncHook(deadlineMs);
      if (hr && typeof hr.then === "function") {
        tasks.push(
          hr.catch(() => {
            if (!pipe.closed) pipe.droppedCount++;
          }),
        );
      }
    } catch {
      if (!pipe.closed) pipe.droppedCount++;
    }
  }
  const combined = tasks.length > 0 ? Promise.all(tasks) : null;
  const { timedOut } = await awaitWithDeadline(combined, deadlineMs);
  return {
    ok: !timedOut,
    timedOut,
    exported_count: pipe.exportedCount,
    dropped_count: pipe.droppedCount,
  };
}

export function flushLogsAsync(deadlineMs) {
  return live_log_flush_async(deadlineMs);
}

export function setLiveLogWriter(fn) {
  _liveLogWriter = typeof fn === "function" ? fn : null;
}

export function setLiveLogLevel(level) {
  _liveLogMinLevel = normalizeLogLevel(level);
}

export function setSimLogLevel(level, ctxOrEnv) {
  resolveSimEnv(ctxOrEnv).logMinLevel = normalizeLogLevel(level);
}

export function getSimLogs(ctxOrEnv) {
  return resolveSimEnv(ctxOrEnv).logs.slice();
}

export function resetSimLogs(ctxOrEnv) {
  resolveSimEnv(ctxOrEnv).logs.length = 0;
  if (!ctxOrEnv) {
    _stagedLogFrame = null;
    _activeLogFrameHead = null;
  }
}

export function live_log_enabled(level) {
  return isLogLevelEnabled(level, _liveLogMinLevel);
}

export function sim_log_enabled(level, ctx) {
  return isLogLevelEnabled(level, resolveSimEnv(ctx).logMinLevel);
}

function applyFieldsInto(out, fields, countRef, maxFields, maxStrLen, scrubHeaders) {
  if (!Array.isArray(fields)) return;
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (!f || typeof f !== "object") continue;
    const k = String(f._0 ?? f.key ?? "");
    if (!k || k === "__proto__" || k === "constructor" || k === "prototype") continue;
    const exists = Object.hasOwn(out, k);
    if (!exists && countRef.n >= maxFields) continue;
    const rawVal = Object.hasOwn(f, "_1") ? f._1 : f.value;
    let val;
    if (isSecretWrapper(rawVal) || (scrubHeaders && SENSITIVE_HEADER_KEYS.has(k.toLowerCase()))) {
      val = SECRET_REDACTED;
    } else if (typeof rawVal === "string") {
      val = truncateStr(rawVal, maxStrLen);
    } else {
      val = rawVal;
    }
    if (!exists) countRef.n++;
    out[k] = val;
  }
}

function normalizeFields(fields, maxFields = MAX_SPAN_ATTRS, maxStrLen = MAX_LOG_STR_LEN, scrubHeaders = false) {
  const out = {};
  const countRef = { n: 0 };
  applyFieldsInto(out, fields, countRef, maxFields, maxStrLen, scrubHeaders);
  return out;
}

function collectMergedLogFields(callFields, ctx, activeSpanCtx) {
  const out = {};
  const countRef = { n: 0 };

  // 1. `_ctx.tel.fields` linked chain (outermost -> innermost, bounded depth 16)
  const telFrames = [];
  const telObj = ctx && typeof ctx === "object" && ctx.tel ? ctx.tel : _currentSyncLogTel;
  let curTel = telObj ? telObj.fields : null;
  while (curTel && telFrames.length < MAX_LOG_FIELD_DEPTH) {
    if (Array.isArray(curTel.fields)) telFrames.push(curTel.fields);
    curTel = curTel.parent ?? null;
  }
  for (let i = telFrames.length - 1; i >= 0; i--) {
    applyFieldsInto(out, telFrames[i], countRef, MAX_LOG_FIELDS_PER_REC, MAX_LOG_STR_LEN, true);
  }

  // 2. Active `WithFieldsLog` linked chain (head is outermost, tail is innermost)
  //    Inner `WithFieldsLog` pushed first, then delegated to outer `WithFieldsLog` which pushed on top.
  let curActive = _activeLogFrameHead;
  let steps = 0;
  while (curActive && steps < MAX_LOG_FIELD_DEPTH) {
    if (curActive.frame && Array.isArray(curActive.frame.fields)) {
      applyFieldsInto(out, curActive.frame.fields, countRef, MAX_LOG_FIELDS_PER_REC, MAX_LOG_STR_LEN, true);
    }
    curActive = curActive.prev;
    steps++;
  }

  // 3. Explicit call-site fields win over ambient context frames
  applyFieldsInto(out, callFields, countRef, MAX_LOG_FIELDS_PER_REC, MAX_LOG_STR_LEN, true);

  // 4. Reserved `trace_id` / `span_id` correlation keys cannot be spoofed by user fields
  if (activeSpanCtx) {
    out.trace_id = activeSpanCtx.trace_id;
    out.span_id = activeSpanCtx.span_id;
  }
  return out;
}

function resolveActiveSpanForLog(ctx, _simEnv) {
  const tel = ctx && typeof ctx === "object" && ctx.tel ? ctx.tel : _currentSyncLogTel;
  if (!tel || tel.suppressed === true) return null;
  const telSpan = tel.span;
  if (
    telSpan &&
    isValidLowerHexNonZero(telSpan.trace_id, 32) &&
    isValidLowerHexNonZero(telSpan.span_id, 16)
  ) {
    return {
      trace_id: telSpan.trace_id,
      span_id: telSpan.span_id,
      trace_flags: typeof telSpan.trace_flags === "number" ? telSpan.trace_flags : 1,
    };
  }
  return null;
}

export function live_log_emit(level, message, fields, ctx) {
  try {
    const normLevel = normalizeLogLevel(level);
    if (!isLogLevelEnabled(normLevel, _liveLogMinLevel)) return;
    const activeSpan = resolveActiveSpanForLog(ctx, null);
    const mergedFields = collectMergedLogFields(fields, ctx, activeSpan);
    const rec = {
      timestamp_ms: live_clock_now(),
      level: normLevel,
      message: truncateStr(message, MAX_LOG_STR_LEN),
      fields: mergedFields,
    };
    if (activeSpan) {
      rec.trace_id = activeSpan.trace_id;
      rec.span_id = activeSpan.span_id;
    }
    const pipe = _liveLogPipeline;
    if (pipe.exporter && !pipe.closed) {
      if (!pipe.ring.push(rec)) {
        pipe.droppedCount++;
      } else {
        pumpLiveLogPipeline(pipe);
      }
      if (_liveLogWriter) {
        _liveLogWriter(JSON.stringify(rec), rec);
      }
      return;
    }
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

export function sim_log_emit(level, message, fields, ctx) {
  const env = resolveSimEnv(ctx);
  const normLevel = normalizeLogLevel(level);
  if (!isLogLevelEnabled(normLevel, env.logMinLevel)) return;
  const activeSpan = resolveActiveSpanForLog(ctx, env);
  const mergedFields = collectMergedLogFields(fields, ctx, activeSpan);
  const rec = {
    timestamp_ms: sim_clock_now(ctx),
    level: normLevel,
    message: truncateStr(message, MAX_LOG_STR_LEN),
    fields: mergedFields,
  };
  if (activeSpan) {
    rec.trace_id = activeSpan.trace_id;
    rec.span_id = activeSpan.span_id;
  }
  env.logs.push(rec);
}

// ---------------------------------------------------------------------------
// 5. Std.Trace (Owner-Authenticated Tracers, Draining Ring Buffer, 4-Way Outcomes, Sinks)
// ---------------------------------------------------------------------------

const SPAN_KIND_NAMES = Object.freeze([
  "Unspecified",
  "Internal",
  "Server",
  "Client",
  "Producer",
  "Consumer",
]);

function normalizeSpanKind(kind) {
  if (typeof kind === "number" && Number.isInteger(kind) && kind >= 1 && kind <= 5) return kind;
  if (typeof kind === "string") {
    const idx = SPAN_KIND_NAMES.findIndex((n) => n.toLowerCase() === kind.toLowerCase());
    if (idx >= 1) return idx;
  }
  return 1; // Internal
}

function normalizeSpanLinks(links) {
  const out = [];
  if (!Array.isArray(links)) return out;
  for (let i = 0; i < links.length && out.length < MAX_SPAN_LINKS; i++) {
    const item = links[i];
    if (!item || typeof item !== "object") continue;
    const tid = String(item.trace_id ?? item.traceId ?? "").toLowerCase();
    const sid = String(item.span_id ?? item.spanId ?? "").toLowerCase();
    if (isValidLowerHexNonZero(tid, 32) && isValidLowerHexNonZero(sid, 16)) {
      out.push({ traceId: tid, spanId: sid });
    }
  }
  return out;
}

function convertSpanForOtelSink(span) {
  const times = spanTimesToUnixNanoStrings(span);
  return {
    traceId: span.traceId,
    spanId: span.spanId,
    parentSpanId: span.parentSpanId || "",
    name: span.name,
    kind: span.kind ?? 1,
    startTimeUnixNano: times.startTimeUnixNano,
    endTimeUnixNano: times.endTimeUnixNano,
    attributes: span.attrs,
    events: span.events,
    links: span.links ?? [],
    status: span.otlpStatus ?? { code: span.status === "Ok" ? 1 : 2 },
  };
}

function extractTraceSinkFns(sink, exporter, flush_async) {
  const target = sink ?? exporter;
  let exportFn = null;
  let flushAsyncHook = typeof flush_async === "function" ? flush_async : null;
  if (typeof target === "function") {
    exportFn = target;
  } else if (target && typeof target === "object") {
    if (typeof target.recordSpan === "function") {
      exportFn = (span) => {
        const ok = target.recordSpan(convertSpanForOtelSink(span));
        if (ok === false) throw new Error("SpanSinkFull");
      };
    } else if (typeof target.export === "function") {
      exportFn = (span) => target.export(span);
    }
    if (!flushAsyncHook) {
      if (typeof target.flush_async === "function") {
        flushAsyncHook = (dl) => target.flush_async(dl);
      } else if (typeof target.flushAsync === "function") {
        flushAsyncHook = (dl) => target.flushAsync(dl);
      }
    }
  }
  return { exportFn, flushAsyncHook };
}

function createLiveTracePipeline({ maxBuffer = 1024, sink = null, exporter = null, flush_async = null } = {}) {
  const { exportFn, flushAsyncHook } = extractTraceSinkFns(sink, exporter, flush_async);
  return {
    ring: new BoundedRing(maxBuffer),
    maxBuffer: Math.max(1, Math.trunc(maxBuffer)),
    exporter: exportFn,
    flushAsyncHook,
    exportedCount: 0,
    droppedCount: 0,
    inFlight: false,
    inFlightPromise: null,
    closed: false,
  };
}

let _nextTracerId = 1;
let _liveTracePipeline = createLiveTracePipeline();
const _legacyLiveActiveSpans = new Map();
let _legacyLivePendingHandle = null;

// Active open spans index (traceId:spanId -> span; deleted immediately on close, zero leaks)
const _openSpansByKey = new Map();

// Synchronous active-span guard table (entries deleted immediately on span close; size == open depth)
let _nextSpanGuardId = 1;
const _activeSpanGuards = new Map();
let _stagedSpanGuardId = 0;

// Staged span opts (`kind`, `links`) consumed synchronously in `trace_start_span_owned`
let _activeSpanOpts = null;
let _nextSpanOptsToken = 1;

// Staged 4-way ExitCause info consumed synchronously in `trace_end_span_owned`
let _stagedExitCause = null;

// Synchronous parent-hint slot (innermost ActiveSpanTrace wins; consumed synchronously in startSpan)
let _activeParentHint = null;
let _nextParentHintToken = 1;

function isValidLowerHexNonZero(str, expectedLen) {
  if (typeof str !== "string" || str.length !== expectedLen) return false;
  let allZero = true;
  for (let i = 0; i < expectedLen; i++) {
    const c = str.charCodeAt(i);
    const isDigit = c >= 0x30 && c <= 0x39;
    const isLowerHex = c >= 0x61 && c <= 0x66;
    if (!isDigit && !isLowerHex) return false;
    if (c !== 0x30) allZero = false;
  }
  return !allZero;
}

function isValidLowerHex(str, expectedLen) {
  if (typeof str !== "string" || str.length !== expectedLen) return false;
  for (let i = 0; i < expectedLen; i++) {
    const c = str.charCodeAt(i);
    const isDigit = c >= 0x30 && c <= 0x39;
    const isLowerHex = c >= 0x61 && c <= 0x66;
    if (!isDigit && !isLowerHex) return false;
  }
  return true;
}

// Hardened fixed-ASCII W3C traceparent parser (zero regex; v00 == 55 chars, lowercase hex, non-zero IDs)
export function trace_parse_traceparent_ctx(raw) {
  if (typeof raw !== "string" || raw.length !== 55) {
    return { valid: false, trace_id: "", span_id: "", trace_flags: 0 };
  }
  if (raw.charCodeAt(0) !== 0x30 || raw.charCodeAt(1) !== 0x30) {
    return { valid: false, trace_id: "", span_id: "", trace_flags: 0 };
  }
  if (raw.charCodeAt(2) !== 0x2d || raw.charCodeAt(35) !== 0x2d || raw.charCodeAt(52) !== 0x2d) {
    return { valid: false, trace_id: "", span_id: "", trace_flags: 0 };
  }
  const traceId = raw.slice(3, 35);
  const spanId = raw.slice(36, 52);
  const flagsHex = raw.slice(53, 55);
  if (!isValidLowerHexNonZero(traceId, 32) || !isValidLowerHexNonZero(spanId, 16) || !isValidLowerHex(flagsHex, 2)) {
    return { valid: false, trace_id: "", span_id: "", trace_flags: 0 };
  }
  const flags = parseInt(flagsHex, 16);
  return { valid: true, trace_id: traceId, span_id: spanId, trace_flags: flags };
}

export function trace_format_traceparent_with_flags(trace_id, span_id, trace_flags) {
  if (!isValidLowerHexNonZero(trace_id, 32) || !isValidLowerHexNonZero(span_id, 16)) {
    return "";
  }
  const f = Number.isInteger(trace_flags) ? trace_flags & 0xff : 1;
  return `00-${trace_id}-${span_id}-${HEX_TABLE[f]}`;
}

export function trace_push_span_opts(kind, links) {
  const token = _nextSpanOptsToken++;
  _activeSpanOpts = {
    kind: normalizeSpanKind(kind),
    links: normalizeSpanLinks(links),
    token,
  };
  return token;
}

export function trace_pop_span_opts(token) {
  if (token > 0 && _activeSpanOpts !== null && _activeSpanOpts.token === token) {
    _activeSpanOpts = null;
  }
}

export function trace_stage_exit_cause(guard, kind, outcome_code, detail_tag) {
  _stagedExitCause = {
    guard,
    kind: normalizeSpanKind(kind),
    outcomeCode: Number.isInteger(outcome_code) ? outcome_code : 0,
    detailTag: sanitizeNominalTag(detail_tag, "Error"),
  };
}

export function trace_clear_staged_exit_cause() {
  _stagedExitCause = null;
}

export function trace_set_active_attr(trace_id, span_id, attr) {
  if (!isValidLowerHexNonZero(trace_id, 32) || !isValidLowerHexNonZero(span_id, 16)) return;
  const span = _openSpansByKey.get(`${trace_id}:${span_id}`);
  if (!span || span.closed) return;
  const countRef = { n: Object.keys(span.attrs).length };
  applyFieldsInto(span.attrs, [attr], countRef, MAX_SPAN_ATTRS, MAX_LOG_STR_LEN, false);
}

function pumpLiveTracePipeline(pipe) {
  if (pipe.closed || pipe.inFlight || !pipe.exporter) return pipe.inFlightPromise;

  // Synchronous fast path drains immediately without allocating Promises.
  while (!pipe.closed && pipe.ring.size > 0) {
    const span = pipe.ring.shift();
    let res;
    try {
      res = pipe.exporter(span);
    } catch {
      if (!pipe.closed) pipe.droppedCount++;
      continue;
    }
    if (res && typeof res.then === "function") {
      pipe.inFlight = true;
      const loopPromise = (async () => {
        let curPromise = res;
        while (true) {
          try {
            await curPromise;
            if (!pipe.closed) pipe.exportedCount++;
          } catch {
            if (!pipe.closed) pipe.droppedCount++;
          }
          if (pipe.closed || pipe.ring.size === 0) break;
          let nextRes = null;
          let gotAsync = false;
          while (!pipe.closed && pipe.ring.size > 0) {
            const nextSpan = pipe.ring.shift();
            try {
              nextRes = pipe.exporter(nextSpan);
            } catch {
              if (!pipe.closed) pipe.droppedCount++;
              continue;
            }
            if (nextRes && typeof nextRes.then === "function") {
              gotAsync = true;
              break;
            } else {
              if (!pipe.closed) pipe.exportedCount++;
            }
          }
          if (!gotAsync) break;
          curPromise = nextRes;
        }
        pipe.inFlight = false;
        pipe.inFlightPromise = null;
      })();
      pipe.inFlightPromise = loopPromise;
      return loopPromise;
    } else {
      if (!pipe.closed) pipe.exportedCount++;
    }
  }
  return null;
}

function enqueueLiveSpan(span) {
  const pipe = _liveTracePipeline;
  if (!pipe.ring.push(span)) {
    pipe.droppedCount++;
    return;
  }
  pumpLiveTracePipeline(pipe);
}

export function configureTracing({ maxBuffer = 1024, sink = null, exporter = null, flush_async = null } = {}) {
  _liveTracePipeline.closed = true;
  _liveTracePipeline.ring.clear();
  _liveTracePipeline = createLiveTracePipeline({ maxBuffer, sink, exporter, flush_async });
}

export function setLiveSpanSink(sink, opts = {}) {
  configureTracing({ ...opts, sink });
}

export function resetLiveTracing(opts) {
  _legacyLiveActiveSpans.clear();
  _legacyLivePendingHandle = null;
  _openSpansByKey.clear();
  _currentSyncLogTel = null;
  _activeSpanOpts = null;
  _stagedExitCause = null;
  configureTracing(opts);
}

export function live_trace_flush() {
  const pipe = _liveTracePipeline;
  if (pipe.closed) return;
  if (!pipe.exporter) {
    const n = pipe.ring.size;
    pipe.ring.clear();
    pipe.exportedCount += n;
    return;
  }
  pumpLiveTracePipeline(pipe);
}

export async function live_trace_flush_async(deadlineMs) {
  const pipe = _liveTracePipeline;
  if (pipe.closed) {
    return { ok: true, timedOut: false, exported_count: 0, dropped_count: 0 };
  }
  if (!pipe.exporter) {
    const n = pipe.ring.size;
    pipe.ring.clear();
    pipe.exportedCount += n;
  } else {
    pumpLiveTracePipeline(pipe);
  }
  const tasks = [];
  if (pipe.inFlightPromise) tasks.push(pipe.inFlightPromise);
  if (pipe.flushAsyncHook) {
    try {
      const hr = pipe.flushAsyncHook(deadlineMs);
      if (hr && typeof hr.then === "function") {
        tasks.push(
          hr.catch(() => {
            if (!pipe.closed) pipe.droppedCount++;
          }),
        );
      }
    } catch {
      if (!pipe.closed) pipe.droppedCount++;
    }
  }
  const combined = tasks.length > 0 ? Promise.all(tasks) : null;
  const { timedOut } = await awaitWithDeadline(combined, deadlineMs);
  return {
    ok: !timedOut,
    timedOut,
    exported_count: pipe.exportedCount,
    dropped_count: pipe.droppedCount,
  };
}

export function flushTraceAsync(deadlineMs) {
  return live_trace_flush_async(deadlineMs);
}

export function getTraceStats() {
  const pipe = _liveTracePipeline;
  return {
    exported_count: pipe.exportedCount,
    dropped_count: pipe.droppedCount,
    buffered_count: pipe.ring.size,
    in_flight: pipe.inFlight,
  };
}

export function getSimSpans(ctxOrEnv) {
  return resolveSimEnv(ctxOrEnv).trace.spans.slice();
}

export function getTraceDropCount(ctxOrEnv) {
  return _liveTracePipeline.droppedCount + resolveSimEnv(ctxOrEnv).trace.droppedCount;
}

export function resetSimTraces(seed = 0, ctxOrEnv) {
  const env = resolveSimEnv(ctxOrEnv);
  env.trace.spans.length = 0;
  env.trace.activeSpans.clear();
  env.trace.pendingHandle = null;
  env.trace.droppedCount = 0;
  env.trace.rng = createXoshiro128StarStar(seed >>> 0);
  if (!ctxOrEnv) {
    _liveTracePipeline.droppedCount = 0;
    _legacyLiveActiveSpans.clear();
    _legacyLivePendingHandle = null;
    _openSpansByKey.clear();
    _activeSpanGuards.clear();
    _stagedSpanGuardId = 0;
    _activeParentHint = null;
    _currentSyncLogTel = null;
    _activeSpanOpts = null;
    _stagedExitCause = null;
  }
}

export function spanTimesToUnixNanoStrings(span) {
  if (!span || typeof span.startMs !== "number") {
    return { startTimeUnixNano: "0", endTimeUnixNano: "0" };
  }
  const startNs = BigInt(Math.trunc(span.startMs)) * 1_000_000n;
  const durMs =
    typeof span.durationMs === "number" && Number.isFinite(span.durationMs)
      ? Math.max(0, span.durationMs)
      : typeof span.endMs === "number" && Number.isFinite(span.endMs)
        ? Math.max(0, span.endMs - span.startMs)
        : 0;
  const endNs = startNs + BigInt(Math.round(durMs * 1_000_000));
  return {
    startTimeUnixNano: startNs.toString(),
    endTimeUnixNano: endNs.toString(),
  };
}

function randomHexBytes(n, isSim, simEnv) {
  const bytes = isSim ? simEnv.trace.rng.nextBytes(n) : csprngBytes(n);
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

// GC-reclaimable tracer state held directly in `LiveTrace` / `SimTrace` layer instances
// (eliminates unbounded global `_tracers` Map leak!).
export function trace_create_live_tracer_state() {
  const id = (_nextTracerId++) * 2 - 1; // odd = live
  return { id, isSim: false, simEnv: null, activeSpans: new Map() };
}

export function trace_create_sim_tracer_state(ctx) {
  const id = (_nextTracerId++) * 2; // even = sim
  return { id, isSim: true, simEnv: resolveSimEnv(ctx), activeSpans: new Map() };
}

// Backward-compatible numeric tracer IDs (still zero `_tracers` Map!).
export function trace_create_live_tracer() {
  return (_nextTracerId++) * 2 - 1; // odd = live
}

export function trace_create_sim_tracer() {
  return (_nextTracerId++) * 2; // even = sim
}

function createSpanObject(tracerId, isSim, simEnv, parentTraceId, parentSpanId, name, attrs, kind = 1, links = []) {
  const validParentTrace = isValidLowerHexNonZero(parentTraceId, 32) ? parentTraceId : "";
  const validParentSpan = isValidLowerHexNonZero(parentSpanId, 16) ? parentSpanId : "";
  const traceId = validParentTrace || randomHexBytes(16, isSim, simEnv);
  const spanId = randomHexBytes(8, isSim, simEnv);
  const normKind = normalizeSpanKind(kind);
  const handle = {
    tracer_id: tracerId,
    trace_id: traceId,
    span_id: spanId,
  };
  const span = {
    tracerId,
    traceId,
    spanId,
    parentSpanId: validParentSpan || null,
    name: truncateStr(name, 256),
    kind: normKind,
    kindName: SPAN_KIND_NAMES[normKind],
    links: normalizeSpanLinks(links),
    attrs: normalizeFields(attrs, MAX_SPAN_ATTRS, MAX_LOG_STR_LEN, false),
    events: [],
    startMs: isSim ? sim_clock_now(simEnv) : live_clock_now(),
    endMs: null,
    durationMs: null,
    status: "Open",
    otlpStatus: { code: 0 },
    outcome: "open",
    closed: false,
  };
  if (!isSim) {
    // Anchor fractional monotonic clock non-enumerably so JSON.stringify stays clean.
    Object.defineProperty(span, "_startMonoMs", {
      value: liveMonoNowFractional(),
      enumerable: false,
      writable: false,
    });
  }
  return { handle, span, key: `${traceId}:${spanId}` };
}

function applySpanOutcome(span, is_ok, err_msg, stagedCause) {
  if (stagedCause) {
    const kind = stagedCause.kind || span.kind || 1;
    const code = stagedCause.outcomeCode;
    const detail = stagedCause.detailTag;
    if (code === 0) {
      span.outcome = "succeeded";
      span.otlpStatus = { code: 1 };
      return "Ok";
    }
    if (code === 1) {
      // Failed(variant_tag):
      // - Client (3) -> Error + taut.error_variant
      // - Server (2) -> Error ONLY when HTTP status >= 500 else Unset
      // - Internal (1) / Producer (4) / Consumer (5) -> Unset + taut.error_variant
      // Keep sim status string starting with "Error(" for Phase 6C compatibility!
      span.outcome = "failed";
      span.attrs["taut.outcome"] = "failed";
      span.attrs["taut.error_variant"] = detail;
      const httpStatus = Number(span.attrs["http.response.status_code"] ?? span.attrs["http.status_code"] ?? 0);
      if (kind === 3 || (kind === 2 && Number.isFinite(httpStatus) && httpStatus >= 500)) {
        span.otlpStatus = { code: 2, message: detail };
      } else {
        span.otlpStatus = { code: 0 };
      }
      return `Error(${detail})`;
    }
    if (code === 2) {
      span.outcome = "interrupted";
      span.attrs["taut.outcome"] = "interrupted";
      span.attrs["taut.interrupt_reason"] = "caller";
      span.otlpStatus = { code: 0 };
      return "Interrupted(Caller)";
    }
    if (code === 3) {
      span.outcome = "interrupted";
      span.attrs["taut.outcome"] = "interrupted";
      span.attrs["taut.interrupt_reason"] = "deadline";
      span.otlpStatus = { code: 0 };
      return "Interrupted(Deadline)";
    }
    // code === 4: Defected(tag)
    span.outcome = "defect";
    span.attrs["taut.outcome"] = "defect";
    span.attrs["taut.defect_tag"] = detail;
    span.otlpStatus = { code: 2, message: detail };
    return `Error(Defected:${detail})`;
  }
  if (is_ok) {
    span.outcome = "succeeded";
    span.otlpStatus = { code: 1 };
    return "Ok";
  }
  const cleanMsg = sanitizeNominalTag(err_msg, "Error");
  span.outcome = "failed";
  span.otlpStatus = { code: 2, message: cleanMsg };
  return `Error(${String(err_msg ?? "")})`;
}

function finalizeSpanRecord(span, isSim, simEnv, statusText) {
  span.closed = true;
  if (isSim) {
    const endMs = Math.max(span.startMs, sim_clock_now(simEnv));
    span.endMs = endMs;
    span.durationMs = endMs - span.startMs;
  } else {
    const startMono = typeof span._startMonoMs === "number" ? span._startMonoMs : liveMonoNowFractional();
    const deltaMs = Math.max(0, liveMonoNowFractional() - startMono);
    span.durationMs = deltaMs;
    span.endMs = span.startMs + deltaMs;
  }
  span.status = statusText;
  if (isSim) {
    simEnv.trace.spans.push(span);
  } else {
    enqueueLiveSpan(span);
  }
}

export function trace_start_span_owned(tracer, name, attrs, ctx) {
  if (isTracingSuppressed(ctx)) {
    _activeSpanOpts = null;
    _activeParentHint = null;
    return { tracer_id: 0, trace_id: "", span_id: "" };
  }
  const isOwnedObj = tracer && typeof tracer === "object" && tracer.activeSpans instanceof Map;
  const isSim = isOwnedObj ? !!tracer.isSim : true;
  const simEnv = isSim ? (tracer?.simEnv ?? resolveSimEnv(ctx)) : null;
  const tracerId = isOwnedObj ? tracer.id : 0;
  let parentTraceId = "";
  let parentSpanId = "";
  if (_activeParentHint !== null) {
    parentTraceId = _activeParentHint.traceId;
    parentSpanId = _activeParentHint.spanId;
    _activeParentHint = null;
  } else if (ctx && typeof ctx === "object" && ctx.tel && ctx.tel.span) {
    parentTraceId = ctx.tel.span.trace_id ?? "";
    parentSpanId = ctx.tel.span.span_id ?? "";
  }
  let kind = 1;
  let links = [];
  if (_activeSpanOpts !== null) {
    kind = _activeSpanOpts.kind;
    links = _activeSpanOpts.links;
    _activeSpanOpts = null;
  }
  const { handle, span, key } = createSpanObject(
    tracerId,
    isSim,
    simEnv,
    parentTraceId,
    parentSpanId,
    name,
    attrs,
    kind,
    links,
  );
  if (isOwnedObj) {
    tracer.activeSpans.set(key, span);
  } else {
    resolveSimEnv(ctx).trace.activeSpans.set(key, span);
  }
  _openSpansByKey.set(key, span);
  return handle;
}

export function trace_end_span_owned(tracer, handle, is_ok, err_msg) {
  const staged = _stagedExitCause;
  _stagedExitCause = null;
  if (!tracer || typeof tracer !== "object" || !(tracer.activeSpans instanceof Map)) return;
  if (!handle || typeof handle !== "object") return;
  if (handle.tracer_id === 0 && !handle.trace_id && !handle.span_id) return;
  // Strict owner authentication: wrong tracer owner cannot close another tracer's span.
  if (handle.tracer_id !== tracer.id) return;
  const key = `${handle.trace_id}:${handle.span_id}`;
  const span = tracer.activeSpans.get(key);
  if (!span || span.closed || span.tracerId !== tracer.id) return;
  tracer.activeSpans.delete(key);
  _openSpansByKey.delete(key);
  const statusText = applySpanOutcome(span, is_ok, err_msg, staged);
  finalizeSpanRecord(span, !!tracer.isSim, tracer.simEnv ?? resolveSimEnv(), statusText);
}

export function trace_record_event_owned(tracer, handle, name, attrs) {
  if (!tracer || typeof tracer !== "object" || !(tracer.activeSpans instanceof Map)) return;
  if (!handle || typeof handle !== "object") return;
  if (handle.tracer_id !== tracer.id) return;
  const key = `${handle.trace_id}:${handle.span_id}`;
  const span = tracer.activeSpans.get(key);
  if (!span || span.closed || span.tracerId !== tracer.id) return;
  if (span.events.length >= MAX_SPAN_EVENTS) return;
  const ts = tracer.isSim
    ? sim_clock_now(tracer.simEnv ?? resolveSimEnv())
    : span.startMs +
      Math.max(
        0,
        liveMonoNowFractional() -
          (typeof span._startMonoMs === "number" ? span._startMonoMs : liveMonoNowFractional()),
      );
  span.events.push({
    name: truncateStr(name, 128),
    attrs: normalizeFields(attrs, MAX_SPAN_ATTRS, MAX_LOG_STR_LEN, false),
    timestamp_ms: ts,
  });
}

// ActiveSpanTrace guard & parent-hint helpers (zero leaks: deleted on span close)
export function trace_begin_active_span_opts(handle, kind) {
  const id = _nextSpanGuardId++;
  const normKind = normalizeSpanKind(kind);
  _activeSpanGuards.set(id, { handle, kind: normKind });
  _stagedSpanGuardId = id;
  return id;
}

export function trace_begin_active_span(handle) {
  return trace_begin_active_span_opts(handle, 1);
}

export function trace_take_active_guard() {
  const id = _stagedSpanGuardId;
  _stagedSpanGuardId = 0;
  return id;
}

export function trace_guard_handle(guard) {
  const entry = _activeSpanGuards.get(guard);
  return entry ? entry.handle : { tracer_id: 0, trace_id: "", span_id: "" };
}

export function trace_guard_kind(guard) {
  const entry = _activeSpanGuards.get(guard);
  return entry ? entry.kind : 1;
}

export function trace_pop_active_span_ctx(_guard) {
  // Active span correlation is strictly bound per-fiber on `_ctx.tel.span` (no global stack).
}

export function trace_claim_guard_close(guard) {
  if (!_activeSpanGuards.has(guard)) return false;
  _activeSpanGuards.delete(guard);
  return true;
}

export function trace_push_parent_hint(trace_id, span_id) {
  if (_activeParentHint !== null) return 0;
  const token = _nextParentHintToken++;
  _activeParentHint = {
    traceId: String(trace_id ?? ""),
    spanId: String(span_id ?? ""),
    token,
  };
  return token;
}

export function trace_pop_parent_hint(token) {
  if (token > 0 && _activeParentHint !== null && _activeParentHint.token === token) {
    _activeParentHint = null;
  }
}

// Legacy numeric-ID trace functions (owner-authenticated, zero `_tracers` Map)
function isLegacySimTracerId(tracerId) {
  return !Number.isSafeInteger(tracerId) || tracerId <= 0 || (tracerId & 1) === 0;
}

function startSpanLegacy(tracerId, parentTraceId, parentSpanId, name, attrs, ctx) {
  const isSim = isLegacySimTracerId(tracerId);
  const simEnv = isSim ? resolveSimEnv(ctx) : null;
  const { handle, span, key } = createSpanObject(
    tracerId,
    isSim,
    simEnv,
    parentTraceId,
    parentSpanId,
    name,
    attrs,
  );
  if (isSim) {
    simEnv.trace.activeSpans.set(key, span);
    simEnv.trace.pendingHandle = handle;
  } else {
    _legacyLiveActiveSpans.set(key, span);
    _legacyLivePendingHandle = handle;
  }
  return handle;
}

export function trace_start_root(tracer_id, name, attrs, ctx) {
  return startSpanLegacy(tracer_id, "", "", name, attrs, ctx);
}

export function trace_start_child(tracer_id, parent_trace_id, parent_span_id, name, attrs, ctx) {
  return startSpanLegacy(tracer_id, parent_trace_id, parent_span_id, name, attrs, ctx);
}

export function trace_take_pending_handle(ctx) {
  const env = resolveSimEnv(ctx);
  if (env.trace.pendingHandle !== null) {
    const h = env.trace.pendingHandle;
    env.trace.pendingHandle = null;
    return h;
  }
  if (_legacyLivePendingHandle !== null) {
    const h = _legacyLivePendingHandle;
    _legacyLivePendingHandle = null;
    return h;
  }
  return { tracer_id: 0, trace_id: "", span_id: "" };
}

function finishSpanLegacy(handle, statusText, ctx) {
  if (!handle || typeof handle !== "object") return;
  const isSim = isLegacySimTracerId(handle.tracer_id);
  const simEnv = isSim ? resolveSimEnv(ctx) : null;
  const table = isSim ? simEnv.trace.activeSpans : _legacyLiveActiveSpans;
  const key = `${handle.trace_id}:${handle.span_id}`;
  const span = table.get(key);
  // Owner authentication: handle.tracer_id MUST match span.tracerId!
  if (!span || span.closed || span.tracerId !== handle.tracer_id) return;
  table.delete(key);
  finalizeSpanRecord(span, isSim, simEnv, statusText);
}

export function trace_end_span_raw(handle, is_ok, err_msg, ctx) {
  finishSpanLegacy(handle, is_ok ? "Ok" : `Error(${String(err_msg ?? "")})`, ctx);
}

export function trace_end_span(handle, status, ctx) {
  const st =
    status && typeof status === "object"
      ? status._tag === 1 || status.tag === "Error"
        ? `Error(${String(status._0 ?? status.value ?? "")})`
        : "Ok"
      : "Ok";
  finishSpanLegacy(handle, st, ctx);
}

export function trace_end_span_if_open(handle, ctx) {
  finishSpanLegacy(handle, "Error(AbortedOrFailed)", ctx);
}

export function trace_record_event(handle, name, attrs, ctx) {
  if (!handle || typeof handle !== "object") return;
  const isSim = isLegacySimTracerId(handle.tracer_id);
  const simEnv = isSim ? resolveSimEnv(ctx) : null;
  const table = isSim ? simEnv.trace.activeSpans : _legacyLiveActiveSpans;
  const key = `${handle.trace_id}:${handle.span_id}`;
  const span = table.get(key);
  if (!span || span.closed || span.tracerId !== handle.tracer_id) return;
  const ts = isSim
    ? sim_clock_now(simEnv)
    : span.startMs +
      Math.max(
        0,
        liveMonoNowFractional() -
          (typeof span._startMonoMs === "number" ? span._startMonoMs : liveMonoNowFractional()),
      );
  span.events.push({
    name: String(name ?? ""),
    attrs: normalizeFields(attrs),
    timestamp_ms: ts,
  });
}

export function trace_format_traceparent_str(trace_id, span_id) {
  if (!isValidLowerHexNonZero(trace_id, 32) || !isValidLowerHexNonZero(span_id, 16)) {
    return "";
  }
  return `00-${trace_id}-${span_id}-01`;
}

export function trace_format_traceparent(trace_id, span_id) {
  const s = trace_format_traceparent_str(trace_id, span_id);
  return s ? { _tag: 1, _0: s } : { _tag: 0 };
}

// ---------------------------------------------------------------------------
// 6. Std.Metrics (Explicit Buckets, Direct Live Aggregation, Escaped Labels, Single-Flight Flush)
// ---------------------------------------------------------------------------

let _liveMetrics = createMetricsCollector({ isSim: false });
let _lastStatsCollector = null;

function applyMetricsConfig(col, { maxCardinality, maxBufferSize, exporter, flush_async, histogramBounds } = {}) {
  if (maxCardinality !== undefined) col.maxCardinality = Math.max(1, Math.trunc(maxCardinality));
  if (maxBufferSize !== undefined) col.maxBufferSize = Math.max(1, Math.trunc(maxBufferSize));
  if (histogramBounds !== undefined) col.histogramBounds = normalizeHistogramBounds(histogramBounds);
  if (exporter !== undefined || flush_async !== undefined) {
    const { exportFn, flushAsyncHook } = extractExporterFns(exporter, flush_async);
    if (exporter !== undefined) col.exporter = exportFn;
    if (flush_async !== undefined || exporter !== undefined) col.flushAsyncHook = flushAsyncHook;
  }
}

export function configureMetrics(opts = {}, ctxOrEnv) {
  applyMetricsConfig(resolveSimEnv(ctxOrEnv).metrics, opts);
  if (!ctxOrEnv) {
    applyMetricsConfig(_liveMetrics, opts);
  }
}

export function configureLiveMetrics(opts = {}) {
  applyMetricsConfig(_liveMetrics, opts);
}

export function resetSimMetrics(opts, ctxOrEnv) {
  const env = resolveSimEnv(ctxOrEnv);
  if (env.metrics) env.metrics.closed = true;
  env.metrics = createMetricsCollector({ ...(opts ?? {}), isSim: true });
  _lastStatsCollector = null;
}

export function resetLiveMetrics(opts) {
  _liveMetrics.closed = true;
  _liveMetrics = createMetricsCollector({ ...(opts ?? {}), isSim: false });
  _lastStatsCollector = null;
}

function statsForCollector(col) {
  return {
    exported_count: col.exportedCount,
    dropped_count: col.droppedCount,
    cardinality_overflow_count: col.cardinalityOverflowCount,
  };
}

function snapshotForCollector(col) {
  return {
    counters: Object.fromEntries(col.counters),
    gauges: Object.fromEntries(col.gauges),
    histograms: Object.fromEntries(col.histograms),
    queueLength: col.exportQueue.length,
    stats: statsForCollector(col),
  };
}

function structuredSnapshotForCollector(col) {
  const counters = [];
  for (const [fullKey, value] of col.counters) {
    const sep = fullKey.indexOf("|");
    counters.push({
      name: sep >= 0 ? fullKey.slice(0, sep) : fullKey,
      labels: sep >= 0 ? fullKey.slice(sep + 1) : "",
      value: Number(value),
    });
  }
  const gauges = [];
  for (const [fullKey, value] of col.gauges) {
    const sep = fullKey.indexOf("|");
    gauges.push({
      name: sep >= 0 ? fullKey.slice(0, sep) : fullKey,
      labels: sep >= 0 ? fullKey.slice(sep + 1) : "",
      value: Number(value),
    });
  }
  const histograms = [];
  for (const [fullKey, b] of col.histograms) {
    const sep = fullKey.indexOf("|");
    const bounds = Array.from(b.bounds, Number);
    const cumCounts = new Array(b.counts.length);
    let running = 0;
    for (let i = 0; i < b.counts.length; i++) {
      running += b.counts[i];
      cumCounts[i] = running;
    }
    histograms.push({
      name: sep >= 0 ? fullKey.slice(0, sep) : fullKey,
      labels: sep >= 0 ? fullKey.slice(sep + 1) : "",
      bounds,
      counts: cumCounts,
      cumulative: true,
      count: b.count,
      sum: b.sum,
      min: Number.isFinite(b.min) ? b.min : 0,
      max: Number.isFinite(b.max) ? b.max : 0,
    });
  }
  return {
    counters,
    gauges,
    histograms,
    stats: statsForCollector(col),
  };
}

export function getSimMetrics(ctxOrEnv) {
  return snapshotForCollector(resolveSimEnv(ctxOrEnv).metrics);
}

export function getLiveMetrics() {
  return snapshotForCollector(_liveMetrics);
}

export function getSimMetricsSnapshot(ctxOrEnv) {
  return structuredSnapshotForCollector(resolveSimEnv(ctxOrEnv).metrics);
}

export function getLiveMetricsSnapshot() {
  return structuredSnapshotForCollector(_liveMetrics);
}

export function metrics_make_dynamic_label(key, value) {
  const k = String(key ?? "");
  const v = isSecretWrapper(value) ? SECRET_REDACTED : truncateStr(value, MAX_DYNAMIC_LABEL_LEN);
  return { key: k, value: v };
}

export function metrics_take_last_snapshot(fallback_stats) {
  const col = _lastStatsCollector;
  _lastStatsCollector = null;
  if (!col) {
    return {
      counters: [],
      gauges: [],
      histograms: [],
      stats: fallback_stats ?? { exported_count: 0, dropped_count: 0, cardinality_overflow_count: 0 },
    };
  }
  return structuredSnapshotForCollector(col);
}

export function getMetricsStats(ctxOrEnv) {
  return statsForCollector(resolveSimEnv(ctxOrEnv).metrics);
}

export function metrics_get_stats(ctxOrEnv) {
  return statsForCollector(resolveSimEnv(ctxOrEnv).metrics);
}

export function sim_metrics_get_stats(ctx) {
  const col = resolveSimEnv(ctx).metrics;
  _lastStatsCollector = col;
  return statsForCollector(col);
}

export function live_metrics_get_stats() {
  _lastStatsCollector = _liveMetrics;
  return statsForCollector(_liveMetrics);
}

// Injective label escaping: prevents `,`/`=`/`|`/`%` delimiter collisions while
// keeping clean ASCII labels readable and preserving `|__overflow=true` sentinel.
function escapeLabelPart(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "%") out += "%25";
    else if (ch === ",") out += "%2C";
    else if (ch === "=") out += "%3D";
    else if (ch === "|") out += "%7C";
    else out += ch;
  }
  return out;
}

function escapeLabelKey(k) {
  // Prevent user-supplied key `__overflow` from colliding with synthetic `__overflow=true`.
  if (k === "__overflow") return "%5F_overflow";
  return escapeLabelPart(k);
}

function canonicalizeMetricLabels(col, metricName, labels) {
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
  const rawKey = pairs.map(([k, v]) => `${escapeLabelKey(k)}=${escapeLabelPart(v)}`).join(",");

  let set = col.labelSets.get(metricName);
  if (!set) {
    set = new Set();
    col.labelSets.set(metricName, set);
  }
  if (!set.has(rawKey)) {
    if (set.size >= col.maxCardinality) {
      col.cardinalityOverflowCount++;
      return "__overflow=true";
    }
    set.add(rawKey);
  }
  return rawKey;
}

function enqueueSimMetricSample(col, sample) {
  if (col.exportQueue.length >= col.maxBufferSize) {
    col.droppedCount++;
    return;
  }
  col.exportQueue.push(sample);
}

function recordCounter(col, name, delta, labels, ctx) {
  try {
    const d = Number(delta ?? 0);
    if (!Number.isFinite(d)) {
      col.droppedCount++;
      return;
    }
    const mName = String(name ?? "");
    const lKey = canonicalizeMetricLabels(col, mName, labels);
    const fullKey = `${mName}|${lKey}`;
    const prev = col.counters.get(fullKey) ?? 0;
    col.counters.set(fullKey, prev + d);
    if (col.isSim) {
      enqueueSimMetricSample(col, {
        kind: "counter",
        name: mName,
        labels: lKey,
        value: d,
        timestamp_ms: sim_clock_now(ctx),
      });
    } else {
      col.dirtySeriesCount++;
    }
  } catch {
    col.droppedCount++;
  }
}

function recordGauge(col, name, value, labels, ctx) {
  try {
    const v = Number(value);
    if (!Number.isFinite(v)) {
      col.droppedCount++;
      return;
    }
    const mName = String(name ?? "");
    const lKey = canonicalizeMetricLabels(col, mName, labels);
    const fullKey = `${mName}|${lKey}`;
    col.gauges.set(fullKey, v);
    if (col.isSim) {
      enqueueSimMetricSample(col, {
        kind: "gauge",
        name: mName,
        labels: lKey,
        value: v,
        timestamp_ms: sim_clock_now(ctx),
      });
    } else {
      col.dirtySeriesCount++;
    }
  } catch {
    col.droppedCount++;
  }
}

function recordHistogram(col, name, value, labels, ctx) {
  try {
    const v = Number(value);
    // Reject NaN and ±Infinity BEFORE mutating count/sum/min/max or allocating a bucket.
    if (!Number.isFinite(v)) {
      col.droppedCount++;
      return;
    }
    const mName = String(name ?? "");
    const lKey = canonicalizeMetricLabels(col, mName, labels);
    const fullKey = `${mName}|${lKey}`;
    let bucket = col.histograms.get(fullKey);
    if (!bucket) {
      const bounds = col.histogramBounds;
      bucket = {
        count: 0,
        sum: 0,
        min: Infinity,
        max: -Infinity,
        bounds,
        counts: new Uint32Array(bounds.length + 1),
      };
      col.histograms.set(fullKey, bucket);
    }
    bucket.count++;
    bucket.sum += v;
    if (v < bucket.min) bucket.min = v;
    if (v > bucket.max) bucket.max = v;
    const bounds = bucket.bounds;
    let bi = bounds.length;
    for (let i = 0; i < bounds.length; i++) {
      if (v <= bounds[i]) {
        bi = i;
        break;
      }
    }
    bucket.counts[bi] = (bucket.counts[bi] + 1) >>> 0;
    if (col.isSim) {
      enqueueSimMetricSample(col, {
        kind: "histogram",
        name: mName,
        labels: lKey,
        value: v,
        timestamp_ms: sim_clock_now(ctx),
      });
    } else {
      col.dirtySeriesCount++;
    }
  } catch {
    col.droppedCount++;
  }
}

function takeMetricsFlushBatch(col) {
  if (col.isSim) {
    return col.exportQueue.splice(0);
  }
  if (col.dirtySeriesCount === 0) return [];
  col.dirtySeriesCount = 0;
  const nowMs = live_clock_now();
  const batch = [];
  for (const [fullKey, value] of col.counters) {
    const sep = fullKey.indexOf("|");
    batch.push({
      kind: "counter",
      name: sep >= 0 ? fullKey.slice(0, sep) : fullKey,
      labels: sep >= 0 ? fullKey.slice(sep + 1) : "",
      value,
      timestamp_ms: nowMs,
    });
  }
  for (const [fullKey, value] of col.gauges) {
    const sep = fullKey.indexOf("|");
    batch.push({
      kind: "gauge",
      name: sep >= 0 ? fullKey.slice(0, sep) : fullKey,
      labels: sep >= 0 ? fullKey.slice(sep + 1) : "",
      value,
      timestamp_ms: nowMs,
    });
  }
  for (const [fullKey, b] of col.histograms) {
    const sep = fullKey.indexOf("|");
    batch.push({
      kind: "histogram",
      name: sep >= 0 ? fullKey.slice(0, sep) : fullKey,
      labels: sep >= 0 ? fullKey.slice(sep + 1) : "",
      count: b.count,
      sum: b.sum,
      min: b.min,
      max: b.max,
      bounds: b.bounds,
      counts: new Uint32Array(b.counts),
      timestamp_ms: nowMs,
    });
  }
  return batch;
}

function flushMetricsCollector(col) {
  if (col.closed) return null;
  // Single-flight guard: repeated flush() while pending never spawns concurrent Promises!
  if (col.inFlight) {
    col.pendingFlush = true;
    return col.inFlightPromise;
  }
  const batch = takeMetricsFlushBatch(col);
  if (batch.length === 0) return null;
  if (!col.exporter) {
    col.exportedCount += batch.length;
    return null;
  }
  let res;
  try {
    res = col.exporter(batch);
  } catch {
    // Drop-on-exporter-failure: increment drop counter and NEVER fail business requests!
    col.droppedCount += batch.length;
    return null;
  }
  if (res && typeof res.then === "function") {
    col.inFlight = true;
    const loopPromise = (async () => {
      let curRes = res;
      let curLen = batch.length;
      while (true) {
        try {
          await curRes;
          if (!col.closed) col.exportedCount += curLen;
        } catch {
          if (!col.closed) col.droppedCount += curLen;
        }
        if (col.closed || !col.pendingFlush) break;
        col.pendingFlush = false;
        const nextBatch = takeMetricsFlushBatch(col);
        if (nextBatch.length === 0) break;
        if (!col.exporter) {
          if (!col.closed) col.exportedCount += nextBatch.length;
          break;
        }
        let nextRes;
        try {
          nextRes = col.exporter(nextBatch);
        } catch {
          if (!col.closed) col.droppedCount += nextBatch.length;
          continue;
        }
        if (nextRes && typeof nextRes.then === "function") {
          curRes = nextRes;
          curLen = nextBatch.length;
        } else {
          if (!col.closed) col.exportedCount += nextBatch.length;
          if (!col.pendingFlush) break;
        }
      }
      col.inFlight = false;
      col.inFlightPromise = null;
    })();
    col.inFlightPromise = loopPromise;
    return loopPromise;
  } else {
    col.exportedCount += batch.length;
    return null;
  }
}

async function flushMetricsCollectorAsync(col, deadlineMs) {
  if (col.closed) {
    return { ok: true, timedOut: false, stats: statsForCollector(col) };
  }
  const p = flushMetricsCollector(col);
  const tasks = [];
  if (p) tasks.push(p);
  if (col.flushAsyncHook) {
    try {
      const hr = col.flushAsyncHook(deadlineMs);
      if (hr && typeof hr.then === "function") {
        tasks.push(
          hr.catch(() => {
            if (!col.closed) col.droppedCount++;
          }),
        );
      }
    } catch {
      if (!col.closed) col.droppedCount++;
    }
  }
  const combined = tasks.length > 0 ? Promise.all(tasks) : null;
  const { timedOut } = await awaitWithDeadline(combined, deadlineMs);
  return {
    ok: !timedOut,
    timedOut,
    stats: statsForCollector(col),
  };
}

export function live_metrics_counter_inc(name, delta, labels) {
  recordCounter(_liveMetrics, name, delta, labels, null);
}
export function live_metrics_gauge_set(name, value, labels) {
  recordGauge(_liveMetrics, name, value, labels, null);
}
export function live_metrics_histogram_observe(name, value, labels) {
  recordHistogram(_liveMetrics, name, value, labels, null);
}
export function live_metrics_flush() {
  flushMetricsCollector(_liveMetrics);
}
export function live_metrics_flush_async(deadlineMs) {
  return flushMetricsCollectorAsync(_liveMetrics, deadlineMs);
}

export function sim_metrics_counter_inc(name, delta, labels, ctx) {
  recordCounter(resolveSimEnv(ctx).metrics, name, delta, labels, ctx);
}
export function sim_metrics_gauge_set(name, value, labels, ctx) {
  recordGauge(resolveSimEnv(ctx).metrics, name, value, labels, ctx);
}
export function sim_metrics_histogram_observe(name, value, labels, ctx) {
  recordHistogram(resolveSimEnv(ctx).metrics, name, value, labels, ctx);
}
export function sim_metrics_flush(ctx) {
  flushMetricsCollector(resolveSimEnv(ctx).metrics);
}
export function sim_metrics_flush_async(deadlineMs, ctx) {
  return flushMetricsCollectorAsync(resolveSimEnv(ctx).metrics, deadlineMs);
}

export function flushMetricsAsync(deadlineMs, ctxOrEnv) {
  if (ctxOrEnv !== undefined) {
    return flushMetricsCollectorAsync(resolveSimEnv(ctxOrEnv).metrics, deadlineMs);
  }
  return flushMetricsCollectorAsync(_liveMetrics, deadlineMs);
}

export async function flushTelemetryAsync(deadlineMs) {
  const [trace, metrics, logs] = await Promise.all([
    live_trace_flush_async(deadlineMs),
    live_metrics_flush_async(deadlineMs),
    live_log_flush_async(deadlineMs),
  ]);
  return {
    ok: trace.ok && metrics.ok && logs.ok,
    timedOut: trace.timedOut || metrics.timedOut || logs.timedOut,
    trace,
    metrics,
    logs,
  };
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

// Cached JWKS Store (with TTL + Key Rotation Refetch; isolated per SimEnv in sim mode)
const _liveJwksCache = new Map(); // url -> { keys, fetchedAtMs }
let _liveJwksFetchCount = 0;

function extractUrlString(urlVal) {
  if (typeof urlVal === "string") return urlVal;
  if (urlVal && typeof urlVal === "object" && typeof urlVal.value === "string") return urlVal.value;
  return "";
}

export function setSimJwks(url, jwksObj, ctxOrEnv) {
  const u = extractUrlString(url);
  resolveSimEnv(ctxOrEnv).jwksRegistry.set(u, jwksObj);
}

export function clearJwksCache(ctxOrEnv) {
  const env = resolveSimEnv(ctxOrEnv);
  env.jwksCache.clear();
  env.jwksFetchCount = 0;
  if (!ctxOrEnv) {
    _liveJwksCache.clear();
    _liveJwksFetchCount = 0;
  }
}

export function getJwksFetchCount(ctxOrEnv) {
  return resolveSimEnv(ctxOrEnv).jwksFetchCount + (ctxOrEnv ? 0 : _liveJwksFetchCount);
}

async function fetchJwks(urlStr, isSim, simEnv) {
  if (isSim) {
    simEnv.jwksFetchCount++;
    const entry = simEnv.jwksRegistry.get(urlStr);
    if (!entry || !Array.isArray(entry.keys)) return null;
    return entry.keys;
  }
  _liveJwksFetchCount++;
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

async function jwtVerifyJwksCore(token, jwksUrl, cacheTtlMs, opts, nowEpochMs, isSim, ctx) {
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

  const simEnv = isSim ? resolveSimEnv(ctx) : null;
  const cache = isSim ? simEnv.jwksCache : _liveJwksCache;
  const ttl = Math.max(0, Math.trunc(Number(cacheTtlMs ?? 300000)));
  const cached = cache.get(urlStr);
  let keys = null;
  let usedCache = false;
  if (cached && nowEpochMs - cached.fetchedAtMs < ttl && nowEpochMs >= cached.fetchedAtMs) {
    keys = cached.keys;
    usedCache = true;
  } else {
    keys = await fetchJwks(urlStr, isSim, simEnv);
    if (!keys) return errClaims("JwksFetchFailed");
    cache.set(urlStr, { keys, fetchedAtMs: nowEpochMs });
  }

  let jwk = findJwkForHeader(keys, parsed.header.kid);
  // Automatic key rotation handling: if `kid` missed in cached JWKS, force one fresh fetch!
  if (!jwk && usedCache) {
    const freshKeys = await fetchJwks(urlStr, isSim, simEnv);
    if (!freshKeys) return errClaims("JwksFetchFailed");
    cache.set(urlStr, { keys: freshKeys, fetchedAtMs: nowEpochMs });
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

export function resetAllSimServices(
  { seed = 0, startMs = 0, config = {}, metrics = {}, logMinLevel = "debug" } = {},
  ctxOrEnv,
) {
  resetSimClock(startMs, ctxOrEnv);
  resetSimRandom(seed, ctxOrEnv);
  setSimConfig(config, ctxOrEnv);
  setSimLogLevel(logMinLevel, ctxOrEnv);
  resetSimLogs(ctxOrEnv);
  resetSimTraces(seed, ctxOrEnv);
  resetSimMetrics(metrics, ctxOrEnv);
  clearJwksCache(ctxOrEnv);
  resolveSimEnv(ctxOrEnv).jwksRegistry.clear();
}
