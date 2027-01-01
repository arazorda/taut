// Host and simulation services behind `Std.{Clock,Random,Config,Log,Trace,Metrics,Crypto}`: plain WebCrypto and
// Fetch, so the same file runs in browsers, Workers, Bun and Node.

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });
const SECRET_REDACTED = "Secret(<redacted>)";
const EPOCH_MS_MIN = -62167219200000;
const EPOCH_MS_MAX = 253402300799999;

// ---------------------------------------------------------------------------
// Bytes and secrets
// ---------------------------------------------------------------------------

const EMPTY_BYTES = Object.freeze({ data: [] });

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (typeof input === "string") return TEXT_ENCODER.encode(input);
  const data = Array.isArray(input) ? input : input?.data;
  if (!Array.isArray(data)) return null;
  // Uint8Array would wrap 256 to 0 and silently sign or hash other bytes than the caller passed.
  for (const byte of data) {
    if (!Number.isInteger(byte) || byte < 0 || byte > 255) throw new RangeError("Invalid byte value in Core.Bytes.Bytes");
  }
  return new Uint8Array(data);
}

function fromUint8Array(u8) {
  // A plain loop: Array.from walks a typed array about 30 times slower.
  const data = new Array(u8.length);
  for (let i = 0; i < u8.length; i++) data[i] = u8[i];
  return { data };
}

// Taut code cannot log a `Secret(a)`; this covers JS hosts, which wrap secrets in an object.
function isSecretWrapper(v) {
  return v !== null && typeof v === "object" && (Object.hasOwn(v, "_tautSecret") || Object.hasOwn(v, "_secret"));
}

const HEX_TABLE = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

function toHex(u8) {
  let out = "";
  for (let i = 0; i < u8.length; i++) out += HEX_TABLE[u8[i]];
  return out;
}

// ---------------------------------------------------------------------------
// Random sources
// ---------------------------------------------------------------------------

// `xoshiro128**` seeded through SplitMix32.
function createXoshiro128StarStar(seed) {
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
  for (let i = 0; i < 8; i++) nextU32();

  const nextBytes = (n) => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i += 4) {
      const word = nextU32();
      for (let j = i; j < n && j < i + 4; j++) out[j] = word >>> ((j - i) * 8);
    }
    return out;
  };

  return { nextU32, nextBytes };
}

const csprng = {
  nextU32: () => crypto.getRandomValues(new Uint32Array(1))[0],
  nextBytes(n) {
    const out = new Uint8Array(n);
    // WebCrypto fills at most 65,536 bytes per call.
    for (let off = 0; off < n; off += 65536) crypto.getRandomValues(out.subarray(off, off + 65536));
    return out;
  },
};

// Rejection sampling over the inclusive range, so every value is equally likely.
function randomIntRange(rng, lo, hi) {
  if (lo > hi) return { err_code: 2, value: 0 };
  if (lo === hi) return { err_code: 0, value: lo };
  const span = hi - lo + 1;
  if (span <= 0x100000000) {
    const limit = Math.floor(0x100000000 / span) * span;
    let r = rng.nextU32();
    while (r >= limit) r = rng.nextU32();
    return { err_code: 0, value: lo + (r % span) };
  }
  const bigSpan = BigInt(hi) - BigInt(lo) + 1n;
  const limit = ((1n << 64n) / bigSpan) * bigSpan;
  const draw = () => (BigInt(rng.nextU32()) << 32n) | BigInt(rng.nextU32());
  let r = draw();
  while (r >= limit) r = draw();
  return { err_code: 0, value: Number(BigInt(lo) + (r % bigSpan)) };
}

function randomBytes(rng, n) {
  if (n < 0 || n > 16777216) return { err_code: 1, bytes: EMPTY_BYTES };
  return { err_code: 0, bytes: fromUint8Array(rng.nextBytes(n)) };
}

// ---------------------------------------------------------------------------
// Per-schedule simulation environment
// ---------------------------------------------------------------------------

export const DEFAULT_HISTOGRAM_BOUNDS = Object.freeze([
  0, 5, 10, 25, 50, 75, 100, 250, 500, 750, 1000, 2500, 5000, 7500, 10000,
]);

const LOG_LEVEL_RANK = { debug: 10, info: 20, warn: 30, error: 40, off: 100 };

function normalizeLogLevel(level) {
  const name = String(level).toLowerCase();
  return Object.hasOwn(LOG_LEVEL_RANK, name) ? name : "info";
}

const SIM_ENV_TAG = Symbol.for("taut.simEnv");

function isSimEnv(x) {
  return x !== null && typeof x === "object" && x[SIM_ENV_TAG] === true;
}

const clampEpochMs = (ms) => Math.max(EPOCH_MS_MIN, Math.min(EPOCH_MS_MAX, Math.trunc(ms)));

export function createSimEnv({ seed = 0, startMs = 0, config = {}, metrics = {}, logMinLevel = "debug" } = {}) {
  const nowMs = clampEpochMs(startMs);
  return {
    [SIM_ENV_TAG]: true,
    clock: { nowMs, monoMs: Math.max(0, nowMs) },
    rng: createXoshiro128StarStar(seed),
    config: { ...config },
    logMinLevel: normalizeLogLevel(logMinLevel),
    logs: [],
    spans: [],
    spanRng: createXoshiro128StarStar(seed),
    metrics: createMetricsCollector({ ...metrics, isSim: true }),
    jwksRegistry: new Map(),
    jwksCache: new Map(),
    jwksFetchCount: 0,
  };
}

const _defaultSimEnv = createSimEnv();
let _simBoundCtx = null;

function resolveSimEnv(ctxOrEnv) {
  if (isSimEnv(ctxOrEnv)) return ctxOrEnv;
  if (isSimEnv(ctxOrEnv?.sim)) return ctxOrEnv.sim;
  return isSimEnv(_simBoundCtx?.sim) ? _simBoundCtx.sim : _defaultSimEnv;
}

export function attachSimEnv(ctx, optsOrEnv) {
  return (ctx.sim = isSimEnv(optsOrEnv) ? optsOrEnv : createSimEnv(optsOrEnv));
}

export function getSimEnv(ctxOrEnv) {
  return resolveSimEnv(ctxOrEnv);
}

/** Makes `simCtx` the source of simulated services; the returned function restores the previous one. */
export function bindSimContext(simCtx) {
  const prev = _simBoundCtx;
  _simBoundCtx = simCtx ?? null;
  return () => {
    _simBoundCtx = prev;
  };
}

/** Restarts the simulated services; without `ctxOrEnv` also unbinds the context and drops ambient log and span state. */
export function resetAllSimServices(opts, ctxOrEnv) {
  if (!ctxOrEnv) {
    _simBoundCtx = null;
    resetAmbientLogState();
    resetAmbientTraceState();
  }
  const env = resolveSimEnv(ctxOrEnv);
  env.metrics.pipe.closed = true;
  Object.assign(env, createSimEnv(opts));
}

// ---------------------------------------------------------------------------
// Std.Clock
// ---------------------------------------------------------------------------

export function setSimClock(epochMs, monoMs = epochMs, ctxOrEnv) {
  resolveSimEnv(ctxOrEnv).clock = { nowMs: clampEpochMs(epochMs), monoMs: Math.max(0, Math.trunc(monoMs)) };
}

export function advanceSimClock(deltaMs, ctxOrEnv) {
  const { nowMs, monoMs } = resolveSimEnv(ctxOrEnv).clock;
  setSimClock(nowMs + deltaMs, monoMs + Math.max(0, deltaMs), ctxOrEnv);
}

export function live_clock_now() {
  return Date.now();
}

export function live_clock_monotonic() {
  return Math.trunc(performance.now());
}

// Under the deterministic simulation harness the scheduler owns time (`ctx.S.t`); elsewhere the environment's manual clock does.
function schedulerTimeMs(ctxOrEnv) {
  const timeOf = (ctx) => (typeof ctx?.S?.t === "number" ? ctx.S.t : typeof ctx?.now === "number" ? ctx.now : undefined);
  const isEnv = isSimEnv(ctxOrEnv);
  const own = isEnv ? undefined : timeOf(ctxOrEnv);
  const boundApplies = !isEnv || ctxOrEnv === (_simBoundCtx?.sim ?? _defaultSimEnv);
  const t = own ?? (boundApplies ? timeOf(_simBoundCtx) : undefined);
  return t === undefined ? null : Math.trunc(t);
}

export function sim_clock_now(ctx) {
  return schedulerTimeMs(ctx) ?? resolveSimEnv(ctx).clock.nowMs;
}

export function sim_clock_monotonic(ctx) {
  return Math.max(0, schedulerTimeMs(ctx) ?? resolveSimEnv(ctx).clock.monoMs);
}

// ---------------------------------------------------------------------------
// Std.Random
// ---------------------------------------------------------------------------

export function resetSimRandom(seed = 0, ctxOrEnv) {
  resolveSimEnv(ctxOrEnv).rng = createXoshiro128StarStar(seed);
}

export function live_random_bytes_raw(n) {
  return randomBytes(csprng, n);
}

export function live_random_int_range_raw(lo, hi) {
  return randomIntRange(csprng, lo, hi);
}

export function sim_random_bytes_raw(n, ctx) {
  return randomBytes(resolveSimEnv(ctx).rng, n);
}

export function sim_random_int_range_raw(lo, hi, ctx) {
  return randomIntRange(resolveSimEnv(ctx).rng, lo, hi);
}

const formatUuid = (hex) =>
  `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;

// RFC 9562: the version nibble opens byte 6 and the `10` variant bits open byte 8.
export function format_uuid_v4_raw(rand16) {
  const u8 = new Uint8Array(toUint8Array(rand16));
  if (u8.length !== 16) return { err_code: 1, value: "" };
  u8[6] = (u8[6] & 0x0f) | 0x40;
  u8[8] = (u8[8] & 0x3f) | 0x80;
  return { err_code: 0, value: formatUuid(toHex(u8)) };
}

export function format_uuid_v7_raw(epochMs, rand10) {
  const u8 = new Uint8Array(toUint8Array(rand10));
  if (u8.length !== 10) return { err_code: 1, value: "" };
  if (epochMs < 0 || epochMs > 0xffffffffffff) return { err_code: 2, value: "" };
  u8[0] = (u8[0] & 0x0f) | 0x70;
  u8[2] = (u8[2] & 0x3f) | 0x80;
  return { err_code: 0, value: formatUuid(epochMs.toString(16).padStart(12, "0") + toHex(u8)) };
}

// ---------------------------------------------------------------------------
// Std.Config
// ---------------------------------------------------------------------------

let _liveEnvBinding = null;

/** Replaces `process.env` as the live config source (Cloudflare Workers pass their `env` binding). */
export function setLiveEnv(envObj) {
  _liveEnvBinding = envObj ?? null;
}

export function setSimConfig(record, ctxOrEnv) {
  resolveSimEnv(ctxOrEnv).config = { ...record };
}

export function live_config_snapshot() {
  return JSON.stringify(_liveEnvBinding ?? globalThis.process?.env ?? globalThis.Bun?.env ?? {});
}

export function sim_config_snapshot(ctx) {
  return JSON.stringify(resolveSimEnv(ctx).config);
}

function toUpperSnakeCase(fieldName) {
  return fieldName
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toUpperCase();
}

// A compiled `ConfigSchema` exposes only its decoder, so field names, scalar kinds and optionality are found by
// decoding probe values and reading the errors.
const _configFieldsCache = new WeakMap();

function configFields(schema) {
  if (!_configFieldsCache.has(schema)) _configFieldsCache.set(schema, inspectConfigSchema(schema));
  return _configFieldsCache.get(schema);
}

const errorsOf = (schema, value) => schema._decode(value).errors ?? [];

/** The declared fields of a struct schema, or null for any other schema (enum, map, scalar). */
function inspectConfigSchema(schema) {
  const names = new Set();
  const recorder = new Proxy(
    {},
    {
      getOwnPropertyDescriptor(_target, prop) {
        if (typeof prop === "string" && !["__proto__", "constructor", "prototype"].includes(prop)) names.add(prop);
        return undefined;
      },
    },
  );
  schema._decode(recorder);
  if (names.size === 0) {
    const isEmptyStruct = errorsOf(schema, { __taut_probe_unknown__: "x" }).some((e) => e.kind === "Taut.Boundary.UnknownField");
    return isEmptyStruct ? [] : null;
  }
  // An enum schema reads `tag` too; only it complains about the tag's value.
  const isEnum = names.size === 1 && names.has("tag") && errorsOf(schema, { tag: "__taut_probe_bad_tag__" })
    .some((e) => e.message.includes("Unknown variant") || e.message.includes("Expected Option tag"));
  return isEnum ? null : Array.from(names, (name) => inspectConfigField(schema, name));
}

function inspectConfigField(schema, name) {
  const probe = (value) => errorsOf(schema, { [name]: value })
    .filter((e) => !(e.kind === "Taut.Boundary.MissingField" && e.path.length === 1 && e.path[0] !== name));
  // A value of the right type may still break a range or an invariant.
  const typeOk = (errs) => errs.every(({ kind }) => kind === "Taut.Boundary.RangeError" || kind === "Taut.Boundary.InvariantViolation");
  const redacts = (errs) => errs.some((e) => e.path.includes("<redacted>") || e.message.includes("(redacted)"));

  const onNull = probe(null);
  const onInt = probe(0);
  const onBool = probe(true);

  let scalar = "text";
  if (typeOk(onInt)) scalar = typeOk(probe(0.5)) ? "float" : "int";
  else if (typeOk(onBool)) scalar = "bool";

  // What a missing key decodes as: `null`, or `{ tag: "None" }` when the inner type can itself be null.
  let absent;
  if (typeOk(onNull)) {
    if (!onBool.some((e) => e.message === "Expected null for Unit")) absent = null;
  } else if (
    typeOk(probe({ tag: "None" })) &&
    probe({ tag: "None", __taut_probe_extra__: "x" }).length > 0 &&
    probe({ tag: "__taut_probe_bad_tag__" }).length > 0 &&
    probe({ tag: "Some" }).some((e) => e.kind === "Taut.Boundary.MissingField")
  ) {
    absent = { tag: "None" };
  }

  return { name, envName: toUpperSnakeCase(name), scalar, absent, isSecret: [onNull, onInt, onBool].some(redacts) };
}

const ENV_INT_RE = /^(?:0|-?[1-9][0-9]*)$/;
const ENV_FLOAT_RE = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;

// Environment variables are always text. A value that does not parse stays text, so the decoder reports it.
function coerceEnvValue(raw, scalar) {
  if (typeof raw !== "string") return raw;
  if (scalar === "bool") return raw === "true" ? true : raw === "false" ? false : raw;
  if (scalar === "text" || !(scalar === "int" ? ENV_INT_RE : ENV_FLOAT_RE).test(raw)) return raw;
  const n = Number(raw);
  return scalar === "float" && !Number.isFinite(n) ? raw : n || 0; // `|| 0` turns -0 into 0
}

const SECRET_NAME_RE = /secret|token|key|pass|auth|cred|private/i;

// Input strings that may be secrets, so a decode message quoting the input cannot leak them.
function collectSecretStrings(value, out) {
  for (const [key, v] of Object.entries(value)) {
    if (typeof v === "string") {
      if (Array.isArray(value) ? v.length >= 4 : v !== "" && SECRET_NAME_RE.test(key)) out.push(v);
    } else if (v !== null && typeof v === "object") {
      collectSecretStrings(v, out);
    }
  }
  return out;
}

function describeConfigErrors(errors, input, secrets) {
  collectSecretStrings(input, secrets);
  const redact = (text) => secrets.reduce((out, s) => out.replaceAll(s, SECRET_REDACTED), text);
  return errors.map((e) => {
    const path = e.path.join(".");
    let message = redact(e.message).replace("(redacted)", `(${SECRET_REDACTED})`);
    const namesSecret = path.includes("<redacted>") || /secret/i.test(e.message);
    if (namesSecret && !message.includes(SECRET_REDACTED)) message += ` (${SECRET_REDACTED})`;
    return { path: redact(path.replaceAll("<redacted>", SECRET_REDACTED)), kind: e.kind, message };
  });
}

function decodeConfig(schema, rawJson, envMode) {
  let source;
  try {
    source = JSON.parse(rawJson);
  } catch {
    return { err_code: 3, errors: [] };
  }
  if (source === null || typeof source !== "object" || Array.isArray(source)) return { err_code: 3, errors: [] };

  const fields = configFields(schema);
  const secrets = [];
  // Env input keeps only declared fields: the process environment is full of unrelated variables. JSON input keeps
  // unknown keys, so the decoder rejects them.
  const entries = envMode && fields ? [] : Object.entries(source);
  for (const { name, envName, scalar, absent, isSecret } of fields ?? []) {
    const key = [name, ...(envMode ? [envName] : [])].find((k) => Object.hasOwn(source, k));
    if (key === undefined) {
      if (absent !== undefined) entries.push([name, absent]);
      continue;
    }
    if (isSecret && typeof source[key] === "string" && source[key] !== "") secrets.push(source[key]);
    if (envMode) entries.push([name, coerceEnvValue(source[key], scalar)]);
  }
  const input = Object.fromEntries(entries);
  const res = schema._decode(input);
  return res.ok
    ? { err_code: 0, errors: [], value: res.value }
    : { err_code: 1, errors: describeConfigErrors(res.errors, input, secrets) };
}

// Taut cannot return `a` next to an error list, so `Std.Config` validates first and then takes the decoded value.
let _validatedConfig;

export function config_validate_raw(schema, rawJson, envMode) {
  const { err_code, errors, value } = decodeConfig(schema, rawJson, envMode);
  _validatedConfig = value;
  return { err_code, errors };
}

export function config_extract_ok() {
  const value = _validatedConfig;
  _validatedConfig = undefined;
  return value;
}

// ---------------------------------------------------------------------------
// Telemetry delivery
// ---------------------------------------------------------------------------

/**
 * Delivers items from `take()` to a host sink, one export in flight at a time. A failing or slow sink only moves the
 * `dropped` counter: telemetry never fails the code that emitted it.
 *
 * A sink is a function, an `{ export }` object, or an OTLP exporter driven through `recordOtlp(sink, item)`.
 */
function createPipe({ sink, exporter, flush_async }, take, otlpMethod, recordOtlp) {
  const target = sink ?? exporter;
  const has = (name) => typeof target?.[name] === "function";
  let send = null;
  if (typeof target === "function") send = target;
  else if (otlpMethod && has(otlpMethod)) {
    send = (item) => {
      if (recordOtlp(target, item) === false) throw new Error("telemetry sink is full");
    };
  } else if (has("export")) send = (item) => target.export(item);

  const flushMethod = ["flush_async", "flushAsync"].find(has);
  return {
    take,
    send,
    flushHook: flush_async ?? (flushMethod ? (deadlineMs) => target[flushMethod](deadlineMs) : null),
    exported: 0,
    dropped: 0,
    inFlight: null,
    closed: false, // replaced by a new configuration: deliver nothing more
  };
}

function createQueuePipe({ maxBuffer = 1024, ...sinks }, otlpMethod, recordOtlp) {
  const queue = [];
  const pipe = createPipe(sinks, () => queue.shift(), otlpMethod, recordOtlp);
  return Object.assign(pipe, { queue, maxBuffer: Math.max(1, Math.trunc(maxBuffer)) });
}

/** Delivers until nothing is waiting, or returns the promise of the first asynchronous export. */
function deliver(pipe) {
  let item;
  while (!pipe.closed && (item = pipe.take())) {
    const count = Array.isArray(item) ? item.length : 1;
    try {
      const sent = pipe.send?.(item);
      if (typeof sent?.then === "function") {
        return Promise.resolve(sent).then(
          () => void (pipe.exported += count),
          () => void (pipe.dropped += count),
        );
      }
      pipe.exported += count;
    } catch {
      pipe.dropped += count;
    }
  }
  return null;
}

function pump(pipe) {
  if (pipe.inFlight) return;
  let sending = deliver(pipe);
  if (!sending) return;
  pipe.inFlight = (async () => {
    while (sending) {
      await sending;
      sending = deliver(pipe);
    }
    pipe.inFlight = null;
  })();
}

function enqueue(pipe, item) {
  if (pipe.queue.length >= pipe.maxBuffer) {
    pipe.dropped++;
    return;
  }
  pipe.queue.push(item);
  if (pipe.send) pump(pipe);
}

/** Pumps the pipe, runs the sink's own flush and waits for both; resolves to whether the deadline passed first. */
async function flushPipe(pipe, deadlineMs) {
  pump(pipe);
  const runHook = async () => {
    try {
      await pipe.flushHook?.(deadlineMs);
    } catch {
      pipe.dropped++;
    }
  };
  const done = Promise.all([pipe.inFlight, runHook()]).then(() => false);
  if (!(deadlineMs >= 0 && deadlineMs < Infinity)) return done;
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(resolve, deadlineMs, true);
  });
  const timedOut = await Promise.race([done, deadline]);
  clearTimeout(timer);
  return timedOut;
}

async function flushQueuePipe(pipe, deadlineMs) {
  const timedOut = await flushPipe(pipe, deadlineMs);
  return { ok: !timedOut, timedOut, exported_count: pipe.exported, dropped_count: pipe.dropped };
}

const queuePipeStats = (pipe) => ({
  exported_count: pipe.exported,
  dropped_count: pipe.dropped,
  buffered_count: pipe.queue.length,
  in_flight: pipe.inFlight !== null,
});

/** Waits for everything already recorded to reach the live log, span and metric sinks. */
export async function flushTelemetryAsync(deadlineMs) {
  const [trace, metrics, logs] = await Promise.all([
    live_trace_flush_async(deadlineMs),
    flushMetrics(_liveMetrics, deadlineMs),
    flushLogsAsync(deadlineMs),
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
// Per-fiber telemetry context: `ctx.tel` = `{ span, suppressed, fields }`, immutable
// ---------------------------------------------------------------------------

const MAX_LOG_FIELD_DEPTH = 16;
const MAX_FIELDS = 64;
const MAX_TEXT_LEN = 2048;

const TEL_AWARE = Symbol.for("taut.telAware");
let _providerTel = null;

const telOf = (ctx) => ctx?.tel ?? _providerTel;

const extendTel = (ctx, patch) => Object.freeze({ ...ctx?.tel, ...patch });

// `Services.live_log_emit` receives no context. Log operations are synchronous, so the wrapper can publish the
// caller's `tel` for exactly as long as the provider runs.
function wrapLogProvider(log) {
  const wrapped = { [TEL_AWARE]: true };
  for (const [name, operation] of Object.entries(log)) {
    wrapped[name] = (ctx, ...args) => {
      const prev = _providerTel;
      _providerTel = ctx?.tel ?? null;
      try {
        return operation.call(log, ctx, ...args);
      } finally {
        _providerTel = prev;
      }
    };
  }
  return Object.freeze(wrapped);
}

function wrapLogCaps(caps) {
  const next = { ...caps };
  for (const [name, cap] of Object.entries(next)) {
    if (name.endsWith(".Log.Log") && typeof cap?.info === "function" && !cap[TEL_AWARE]) next[name] = wrapLogProvider(cap);
  }
  return Object.freeze(next);
}

function attachTelToScope(scope, patch) {
  scope.tel = extendTel(scope, patch);
  scope.caps = wrapLogCaps(scope.caps);
  const { withCaps } = scope;
  if (withCaps[TEL_AWARE]) return;
  // Log layers installed later inside this scope must see the span too.
  scope.withCaps = Object.assign(
    function (caps) {
      return withCaps.call(this, wrapLogCaps(caps));
    },
    { [TEL_AWARE]: true },
  );
}

export function trace_bind_scope_span(scope, { trace_id, span_id }) {
  const span = isTraceId(trace_id) && isSpanId(span_id) ? Object.freeze({ trace_id, span_id, trace_flags: 1 }) : null;
  attachTelToScope(scope, { span, suppressed: false });
}

export function trace_bind_scope_suppressed(scope) {
  attachTelToScope(scope, { span: null, suppressed: true });
}

export function isTracingSuppressed(ctx) {
  return telOf(ctx)?.suppressed === true;
}

const withTel = (ctx, patch) => Object.freeze({ ...ctx, tel: extendTel(ctx, patch) });

export function withTelFields(ctx, fields, fn) {
  const parent = ctx?.tel?.fields ?? null;
  const depth = (parent?.depth ?? 0) + 1;
  return fn(withTel(ctx, { fields: depth > MAX_LOG_FIELD_DEPTH ? parent : Object.freeze({ fields, parent, depth }) }));
}

export function withSuppressedTracing(ctx, fn) {
  return fn(withTel(ctx, { span: null, suppressed: true }));
}

export function createTelSpanContext(ctx, spanCtx) {
  return withTel(ctx, { span: spanCtx ? Object.freeze({ ...spanCtx }) : null });
}

// ---------------------------------------------------------------------------
// Std.Log
// ---------------------------------------------------------------------------

const SENSITIVE_HEADER_KEYS = new Set(["authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key"]);

const createLogPipe = (opts) => createQueuePipe(opts, "recordLog", (otlp, rec) =>
  otlp.recordLog(rec.level, rec.message, rec.fields, rec.trace_id ? { traceId: rec.trace_id, spanId: rec.span_id } : undefined));

let _logWriter = null;
let _liveLogMinLevel = "debug";
let _logPipe = createLogPipe({});

/** Replaces the live log sink; `minLevel` and `writer` keep their value when omitted. */
export function configureLogging({ minLevel = _liveLogMinLevel, writer = _logWriter, ...pipeOpts } = {}) {
  _liveLogMinLevel = normalizeLogLevel(minLevel);
  _logWriter = writer;
  _logPipe.closed = true;
  _logPipe = createLogPipe(pipeOpts);
}

export function resetLiveLogging(opts) {
  configureLogging({ minLevel: "debug", writer: null, ...opts });
  resetAmbientLogState();
}

export function setLiveLogLevel(level) {
  _liveLogMinLevel = normalizeLogLevel(level);
}

export function getLogStats() {
  return queuePipeStats(_logPipe);
}

export function flushLogsAsync(deadlineMs) {
  return flushQueuePipe(_logPipe, deadlineMs);
}

// `Log.with_fields` frames whose provider call is running, innermost first: each decorator pushes its frame and then
// calls the provider it wraps.
let _activeLogFrames = [];
let _stagedLogFrame = null;
let _nextLogFrameId = 1;

function resetAmbientLogState() {
  _stagedLogFrame = null;
  _activeLogFrames = [];
}

export function log_stage_frame(fields) {
  return (_stagedLogFrame = { id: _nextLogFrameId++, fields });
}

export function log_take_staged_frame() {
  const frame = _stagedLogFrame;
  _stagedLogFrame = null;
  return frame;
}

/** Returns the new depth as the token for `log_pop_active_frame`, or 0 when the frame was too deep to add. */
export function log_push_active_frame(frame) {
  if (_activeLogFrames.length >= MAX_LOG_FIELD_DEPTH) return 0;
  return _activeLogFrames.push(frame);
}

export function log_pop_active_frame(token) {
  if (token > 0 && _activeLogFrames.length >= token) _activeLogFrames.length = token - 1;
}

// A defect inside a provider skips the pop, so scope exit removes what is left of the frame.
export function log_cleanup_frame(frame) {
  _activeLogFrames = _activeLogFrames.filter((active) => active !== frame);
}

const NOMINAL_TAG_RE = /^[A-Za-z0-9_.:-]{1,96}/;

// Keeps the leading identifier only: an error message may carry a payload or a secret after the tag.
function nominalTag(raw, fallback) {
  return NOMINAL_TAG_RE.exec(String(raw ?? "").trim())?.[0] ?? fallback;
}

export function log_eval_fields_thunk(thunk) {
  try {
    return thunk();
  } catch (err) {
    return [{ _tag: 0, tag: "Str", _0: "taut.log.thunk_defect", _1: nominalTag(err?.tag || err?.kind || err?.name, "Defect") }];
  }
}

export function getSimLogs(ctxOrEnv) {
  return resolveSimEnv(ctxOrEnv).logs.slice();
}

export function resetSimLogs(ctxOrEnv) {
  resolveSimEnv(ctxOrEnv).logs.length = 0;
  if (!ctxOrEnv) resetAmbientLogState();
}

const isLogLevelEnabled = (level, minLevel) => LOG_LEVEL_RANK[level] >= LOG_LEVEL_RANK[minLevel];

export function live_log_enabled(level) {
  return isLogLevelEnabled(level, _liveLogMinLevel);
}

export function sim_log_enabled(level, ctx) {
  return isLogLevelEnabled(level, resolveSimEnv(ctx).logMinLevel);
}

// Later fields win. A field is a Taut `LogField` / `TraceAttr` (`_0`, `_1`) or a JS host's `{ key, value }`.
function applyFields(out, fields, scrubHeaders) {
  let count = Object.keys(out).length;
  for (const f of fields) {
    const key = f._0 ?? f.key;
    if (!key || key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (!Object.hasOwn(out, key)) {
      if (count >= MAX_FIELDS) continue;
      count++;
    }
    const value = Object.hasOwn(f, "_1") ? f._1 : f.value;
    const hidden = isSecretWrapper(value) || (scrubHeaders && SENSITIVE_HEADER_KEYS.has(key.toLowerCase()));
    out[key] = hidden ? SECRET_REDACTED : typeof value === "string" ? value.slice(0, MAX_TEXT_LEN) : value;
  }
  return out;
}

function buildLogRecord(timestamp_ms, level, message, callFields = [], ctx) {
  const tel = telOf(ctx);
  const frames = [callFields, ..._activeLogFrames.map((frame) => frame.fields)];
  for (let node = tel?.fields; node; node = node.parent) frames.push(node.fields);
  const fields = frames.reduceRight((out, frame) => applyFields(out, frame, true), {});
  const rec = { timestamp_ms, level, message: message.slice(0, MAX_TEXT_LEN), fields };
  if (tel?.span) {
    // Written last, so user fields cannot spoof the correlation ids.
    const { trace_id, span_id } = tel.span;
    Object.assign(fields, { trace_id, span_id });
    Object.assign(rec, { trace_id, span_id });
  }
  return rec;
}

export function live_log_emit(level, message, fields, ctx) {
  if (!live_log_enabled(level)) return;
  const pipe = _logPipe;
  try {
    const rec = buildLogRecord(live_clock_now(), level, message, fields, ctx);
    if (pipe.send) enqueue(pipe, rec);
    if (_logWriter) _logWriter(JSON.stringify(rec), rec);
    else if (!pipe.send) console[level === "error" ? "error" : "log"](JSON.stringify(rec));
  } catch {
    pipe.dropped++;
  }
}

export function sim_log_emit(level, message, fields, ctx) {
  if (sim_log_enabled(level, ctx)) {
    resolveSimEnv(ctx).logs.push(buildLogRecord(sim_clock_now(ctx), level, message, fields, ctx));
  }
}

// ---------------------------------------------------------------------------
// Std.Trace
// ---------------------------------------------------------------------------

const MAX_SPAN_EVENTS = 64;
const MAX_SPAN_LINKS = 32;
const SPAN_KIND_NAMES = ["Unspecified", "Internal", "Server", "Client", "Producer", "Consumer"];
const OTLP_UNSET = 0;
const OTLP_OK = 1;
const OTLP_ERROR = 2;
const NO_SPAN = Object.freeze({ tracer_id: 0, trace_id: "", span_id: "" });

// W3C Trace Context: lowercase hex, never all zero.
const isTraceId = (id) => /^(?!0{32})[0-9a-f]{32}$/.test(id);
const isSpanId = (id) => /^(?!0{16})[0-9a-f]{16}$/.test(id);
const TRACEPARENT_RE = /^00-(?!0{32})([0-9a-f]{32})-(?!0{16})([0-9a-f]{16})-([0-9a-f]{2})$/;

export function trace_parse_traceparent_ctx(raw) {
  const m = TRACEPARENT_RE.exec(raw);
  return m
    ? { valid: true, trace_id: m[1], span_id: m[2], trace_flags: parseInt(m[3], 16) }
    : { valid: false, trace_id: "", span_id: "", trace_flags: 0 };
}

export function trace_format_traceparent_with_flags(trace_id, span_id, trace_flags) {
  return isTraceId(trace_id) && isSpanId(span_id) ? `00-${trace_id}-${span_id}-${HEX_TABLE[trace_flags & 0xff]}` : "";
}

export function trace_format_traceparent_str(trace_id, span_id) {
  return trace_format_traceparent_with_flags(trace_id, span_id, 1);
}

const createTracePipe = (opts) => createQueuePipe(opts, "recordSpan", (otlp, span) => otlp.recordSpan({
  traceId: span.traceId,
  spanId: span.spanId,
  parentSpanId: span.parentSpanId ?? "",
  name: span.name,
  kind: span.kind,
  ...spanTimesToUnixNanoStrings(span),
  attributes: span.attrs,
  events: span.events,
  links: span.links,
  status: span.otlpStatus,
}));

let _tracePipe = createTracePipe({});

/** Replaces the live span sink; spans waiting in the old one are discarded. */
export function configureTracing(opts = {}) {
  _tracePipe.closed = true;
  _tracePipe = createTracePipe(opts);
}

export const resetLiveTracing = configureTracing;

export function live_trace_flush() {
  pump(_tracePipe);
}

export function live_trace_flush_async(deadlineMs) {
  return flushQueuePipe(_tracePipe, deadlineMs);
}

export function getTraceStats() {
  return queuePipeStats(_tracePipe);
}

export function getSimSpans(ctxOrEnv) {
  return resolveSimEnv(ctxOrEnv).spans.slice();
}

export function resetSimTraces(seed = 0, ctxOrEnv) {
  const env = resolveSimEnv(ctxOrEnv);
  env.spans.length = 0;
  env.spanRng = createXoshiro128StarStar(seed);
  if (!ctxOrEnv) resetAmbientTraceState();
}

/** Exact nanoseconds for OTLP: epoch milliseconds times 1e6 do not fit a double. */
export function spanTimesToUnixNanoStrings({ startMs, durationMs }) {
  const startNs = BigInt(startMs) * 1_000_000n;
  return {
    startTimeUnixNano: String(startNs),
    endTimeUnixNano: String(startNs + BigInt(Math.round(durationMs * 1_000_000))),
  };
}

// `Std.Trace` hands these values from one foreign call to the next, always within one synchronous step.
let _stagedSpanOpts = null; // { kind, links, token }, consumed by the next started span
let _stagedParent = null; // { trace_id, span_id, token }; the innermost active span wins
let _stagedExitCause = null; // consumed by the next ended span
let _stagedGuardId = 0;
let _nextToken = 1;
const _spanGuards = new Map(); // guard id -> { handle, kind }, until the span closes
const _openSpans = new Map(); // "traceId:spanId" -> span, for `Trace.set_attr`

function resetAmbientTraceState() {
  _stagedSpanOpts = null;
  _stagedParent = null;
  _stagedExitCause = null;
  _stagedGuardId = 0;
  _spanGuards.clear();
  _openSpans.clear();
}

export function trace_push_span_opts(kind, links) {
  const valid = links
    .map((link) => ({ traceId: link.trace_id.toLowerCase(), spanId: link.span_id.toLowerCase() }))
    .filter((link) => isTraceId(link.traceId) && isSpanId(link.spanId));
  _stagedSpanOpts = { kind, links: valid.slice(0, MAX_SPAN_LINKS), token: _nextToken++ };
  return _stagedSpanOpts.token;
}

export function trace_pop_span_opts(token) {
  if (_stagedSpanOpts?.token === token) _stagedSpanOpts = null;
}

export function trace_push_parent_hint(trace_id, span_id) {
  if (_stagedParent) return 0;
  _stagedParent = { trace_id, span_id, token: _nextToken++ };
  return _stagedParent.token;
}

export function trace_pop_parent_hint(token) {
  if (_stagedParent?.token === token) _stagedParent = null;
}

export function trace_stage_exit_cause(_guard, kind, outcomeCode, detail) {
  _stagedExitCause = { kind, outcomeCode, detail: nominalTag(detail, "Error") };
}

export function trace_clear_staged_exit_cause() {
  _stagedExitCause = null;
}

export function trace_begin_active_span_opts(handle, kind) {
  _stagedGuardId = _nextToken++;
  _spanGuards.set(_stagedGuardId, { handle, kind });
  return _stagedGuardId;
}

export function trace_take_active_guard() {
  const id = _stagedGuardId;
  _stagedGuardId = 0;
  return id;
}

export function trace_guard_handle(guard) {
  return _spanGuards.get(guard)?.handle ?? NO_SPAN;
}

export function trace_guard_kind(guard) {
  return _spanGuards.get(guard)?.kind ?? 1;
}

/** True once per guard, so a span closes exactly once. */
export function trace_claim_guard_close(guard) {
  return _spanGuards.delete(guard);
}

// The active span lives on `ctx.tel`, so there is nothing to pop; `Std.Trace` still calls this.
export function trace_pop_active_span_ctx(_guard) {}

export function trace_set_active_attr(trace_id, span_id, attr) {
  const span = _openSpans.get(`${trace_id}:${span_id}`);
  if (span) applyFields(span.attrs, [attr], false);
}

// A tracer lives in its layer instance, not in a global table, so it is collected with the layer.
export function trace_create_live_tracer_state() {
  return { id: _nextToken++, simEnv: null, open: new Map() };
}

export function trace_create_sim_tracer_state(ctx) {
  return { id: _nextToken++, simEnv: resolveSimEnv(ctx), open: new Map() };
}

function randomHexId(rng, size) {
  const bytes = rng.nextBytes(size);
  if (bytes.every((b) => b === 0)) bytes[size - 1] = 1;
  return toHex(bytes);
}

export function trace_start_span_owned(tracer, name, attrs, ctx) {
  const { kind, links } = _stagedSpanOpts ?? { kind: 1, links: [] };
  const parent = _stagedParent ?? ctx?.tel?.span;
  _stagedSpanOpts = null;
  _stagedParent = null;
  if (isTracingSuppressed(ctx)) return NO_SPAN;

  const rng = tracer.simEnv?.spanRng ?? csprng;
  const traceId = isTraceId(parent?.trace_id) ? parent.trace_id : randomHexId(rng, 16);
  const spanId = randomHexId(rng, 8);
  const span = {
    tracerId: tracer.id,
    traceId,
    spanId,
    parentSpanId: isSpanId(parent?.span_id) ? parent.span_id : null,
    name: name.slice(0, 256),
    kind,
    kindName: SPAN_KIND_NAMES[kind],
    links,
    attrs: applyFields({}, attrs, false),
    events: [],
    startMs: tracer.simEnv ? sim_clock_now(tracer.simEnv) : live_clock_now(),
    endMs: null,
    durationMs: null,
    status: "Open",
    otlpStatus: { code: OTLP_UNSET },
    outcome: "open",
    closed: false,
  };
  const key = `${traceId}:${spanId}`;
  tracer.open.set(key, { span, startMonoMs: performance.now() });
  _openSpans.set(key, span);
  return { tracer_id: tracer.id, trace_id: traceId, span_id: spanId };
}

// Live spans measure with the monotonic clock: a wall clock step must not make a duration negative.
function elapsedMs(tracer, { span, startMonoMs }) {
  return Math.max(0, tracer.simEnv ? sim_clock_now(tracer.simEnv) - span.startMs : performance.now() - startMonoMs);
}

/** The open span for `handle`, or undefined when it is closed or belongs to another tracer. */
function findOpenSpan(tracer, handle) {
  const entry = tracer.open.get(`${handle.trace_id}:${handle.span_id}`);
  return entry?.span.tracerId === handle.tracer_id ? entry : undefined;
}

// Sets the outcome, the OTLP status and the `taut.*` attributes; returns the readable status text.
function applySpanOutcome(span, is_ok, err_msg, cause) {
  if (cause ? cause.outcomeCode === 0 : is_ok) {
    span.outcome = "succeeded";
    span.otlpStatus = { code: OTLP_OK };
    return "Ok";
  }
  if (!cause) {
    span.outcome = "failed";
    span.otlpStatus = { code: OTLP_ERROR, message: nominalTag(err_msg, "Error") };
    return `Error(${err_msg})`;
  }
  const { outcomeCode, detail, kind } = cause;
  span.outcome = ["succeeded", "failed", "interrupted", "interrupted", "defect"][outcomeCode];
  span.attrs["taut.outcome"] = span.outcome;
  switch (outcomeCode) {
    case 1: {
      // A typed failure is a normal result: it is an OTLP error only for a client call or an HTTP 5xx response.
      span.attrs["taut.error_variant"] = detail;
      const httpStatus = Number(span.attrs["http.response.status_code"] ?? span.attrs["http.status_code"] ?? 0);
      const isError = kind === 3 || (kind === 2 && httpStatus >= 500);
      span.otlpStatus = isError ? { code: OTLP_ERROR, message: detail } : { code: OTLP_UNSET };
      return `Error(${detail})`;
    }
    case 2:
      span.attrs["taut.interrupt_reason"] = "caller";
      return "Interrupted(Caller)";
    case 3:
      span.attrs["taut.interrupt_reason"] = "deadline";
      return "Interrupted(Deadline)";
    default:
      span.attrs["taut.defect_tag"] = detail;
      span.otlpStatus = { code: OTLP_ERROR, message: detail };
      return `Error(Defected:${detail})`;
  }
}

export function trace_end_span_owned(tracer, handle, is_ok, err_msg) {
  const cause = _stagedExitCause;
  _stagedExitCause = null;
  const entry = findOpenSpan(tracer, handle);
  if (!entry) return;
  const { span } = entry;
  const key = `${span.traceId}:${span.spanId}`;
  tracer.open.delete(key);
  _openSpans.delete(key);
  span.status = applySpanOutcome(span, is_ok, err_msg, cause);
  span.durationMs = elapsedMs(tracer, entry);
  span.endMs = span.startMs + span.durationMs;
  span.closed = true;
  if (tracer.simEnv) tracer.simEnv.spans.push(span);
  else enqueue(_tracePipe, span);
}

export function trace_record_event_owned(tracer, handle, name, attrs) {
  const entry = findOpenSpan(tracer, handle);
  if (!entry || entry.span.events.length >= MAX_SPAN_EVENTS) return;
  entry.span.events.push({
    name: name.slice(0, 128),
    attrs: applyFields({}, attrs, false),
    timestamp_ms: entry.span.startMs + elapsedMs(tracer, entry),
  });
}

// Numeric tracer ids: the live tracer API before tracers became layer state. Only tests still call it.
const _numericTracerSpans = new Map();
let _pendingNumericHandle = NO_SPAN;
const numericTracer = (id) => ({ id, simEnv: null, open: _numericTracerSpans });

export function trace_create_live_tracer() {
  return _nextToken++;
}

export function trace_start_root(tracer_id, name, attrs) {
  return (_pendingNumericHandle = trace_start_span_owned(numericTracer(tracer_id), name, attrs));
}

export function trace_end_span_raw(handle, is_ok, err_msg) {
  trace_end_span_owned(numericTracer(handle.tracer_id), handle, is_ok, err_msg);
}

export function trace_take_pending_handle() {
  const handle = _pendingNumericHandle;
  _pendingNumericHandle = NO_SPAN;
  return handle;
}

export function trace_format_traceparent(trace_id, span_id) {
  const s = trace_format_traceparent_str(trace_id, span_id);
  return s ? { _tag: 1, _0: s } : { _tag: 0 };
}

// ---------------------------------------------------------------------------
// Std.Metrics
// ---------------------------------------------------------------------------

const MAX_DYNAMIC_LABEL_LEN = 128;

function isAscendingFinite(bounds) {
  return bounds.length > 0 && bounds.every((b, i) => Number.isFinite(b) && (i === 0 || b > bounds[i - 1]));
}

/**
 * Aggregates series by `name|labels`. A simulated collector also queues every sample, so a test can see each one;
 * a live collector exports the current aggregates.
 */
function createMetricsCollector({
  maxCardinality = 256,
  maxBufferSize = 1024,
  histogramBounds = DEFAULT_HISTOGRAM_BOUNDS,
  isSim = false,
  ...sinks
}) {
  const col = {
    isSim,
    maxCardinality: Math.max(1, Math.trunc(maxCardinality)),
    maxBufferSize: Math.max(1, Math.trunc(maxBufferSize)),
    histogramBounds: isAscendingFinite(histogramBounds) ? Object.freeze([...histogramBounds]) : DEFAULT_HISTOGRAM_BOUNDS,
    counters: new Map(),
    gauges: new Map(),
    histograms: new Map(),
    labelSets: new Map(), // metric name -> Set of label keys
    simSamples: [],
    hasNewData: false,
    flushRequested: false,
    overflowCount: 0,
  };
  // One batch per flush request: a flush during an export asks for one more batch after it.
  col.pipe = createPipe(sinks, () => {
    if (!col.flushRequested) return null;
    col.flushRequested = false;
    const batch = takeMetricsBatch(col);
    return batch.length > 0 ? batch : null;
  });
  return col;
}

let _liveMetrics = createMetricsCollector({});
let _lastStatsCollector = null;

export function resetSimMetrics(opts, ctxOrEnv) {
  const env = resolveSimEnv(ctxOrEnv);
  env.metrics.pipe.closed = true;
  env.metrics = createMetricsCollector({ ...opts, isSim: true });
  _lastStatsCollector = null;
}

/** Replaces the live collector and its exporter; recorded series are discarded. */
export function resetLiveMetrics(opts) {
  _liveMetrics.pipe.closed = true;
  _liveMetrics = createMetricsCollector({ ...opts });
  _lastStatsCollector = null;
}

// Escaping keeps the joined key unambiguous for any label text, and `__overflow` free for the overflow series.
const LABEL_ESCAPES = { "%": "%25", ",": "%2C", "=": "%3D", "|": "%7C" };
const escapeLabel = (s) => s.replace(/[%,=|]/g, (ch) => LABEL_ESCAPES[ch]);
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function metricLabelKey(col, metricName, labels) {
  const key = labels
    .filter((label) => label.key)
    .map(({ key, value }) => [key, isSecretWrapper(value) ? SECRET_REDACTED : String(value)])
    .sort((a, b) => compare(a[0], b[0]) || compare(a[1], b[1]))
    .map(([k, v]) => `${k === "__overflow" ? "%5F_overflow" : escapeLabel(k)}=${escapeLabel(v)}`)
    .join(",");
  let known = col.labelSets.get(metricName);
  if (!known) col.labelSets.set(metricName, (known = new Set()));
  if (!known.has(key)) {
    if (known.size >= col.maxCardinality) {
      col.overflowCount++;
      return "__overflow=true";
    }
    known.add(key);
  }
  return key;
}

function observe(col, seriesKey, value) {
  let h = col.histograms.get(seriesKey);
  if (!h) {
    const bounds = col.histogramBounds;
    h = { count: 0, sum: 0, min: Infinity, max: -Infinity, bounds, counts: new Uint32Array(bounds.length + 1) };
    col.histograms.set(seriesKey, h);
  }
  h.count++;
  h.sum += value;
  if (value < h.min) h.min = value;
  if (value > h.max) h.max = value;
  let bucket = 0;
  while (bucket < h.bounds.length && value > h.bounds[bucket]) bucket++;
  h.counts[bucket]++;
}

function recordMetric(col, kind, name, value, labels = [], ctx) {
  // One NaN or infinity would poison the aggregate for good.
  if (!Number.isFinite(value)) {
    col.pipe.dropped++;
    return;
  }
  const labelKey = metricLabelKey(col, name, labels);
  const seriesKey = `${name}|${labelKey}`;
  if (kind === "counter") col.counters.set(seriesKey, (col.counters.get(seriesKey) ?? 0) + value);
  else if (kind === "gauge") col.gauges.set(seriesKey, value);
  else observe(col, seriesKey, value);

  if (!col.isSim) col.hasNewData = true;
  else if (col.simSamples.length >= col.maxBufferSize) col.pipe.dropped++;
  else col.simSamples.push({ kind, name, labels: labelKey, value, timestamp_ms: sim_clock_now(ctx) });
}

const seriesList = (series, describe) => Array.from(series, ([seriesKey, value]) => {
  const sep = seriesKey.indexOf("|");
  return { name: seriesKey.slice(0, sep), labels: seriesKey.slice(sep + 1), ...describe(value) };
});

function takeMetricsBatch(col) {
  if (col.isSim) return col.simSamples.splice(0);
  if (!col.hasNewData) return [];
  col.hasNewData = false;
  const timestamp_ms = live_clock_now();
  return [
    ...seriesList(col.counters, (value) => ({ kind: "counter", value, timestamp_ms })),
    ...seriesList(col.gauges, (value) => ({ kind: "gauge", value, timestamp_ms })),
    ...seriesList(col.histograms, (h) => ({ kind: "histogram", ...h, counts: h.counts.slice(), timestamp_ms })),
  ];
}

const metricsStats = (col) => ({
  exported_count: col.pipe.exported,
  dropped_count: col.pipe.dropped,
  cardinality_overflow_count: col.overflowCount,
});

const metricsByKey = (col) => ({
  counters: Object.fromEntries(col.counters),
  gauges: Object.fromEntries(col.gauges),
  histograms: Object.fromEntries(col.histograms),
  queueLength: col.simSamples.length,
  stats: metricsStats(col),
});

export function getSimMetrics(ctxOrEnv) {
  return metricsByKey(resolveSimEnv(ctxOrEnv).metrics);
}

export function getLiveMetrics() {
  return metricsByKey(_liveMetrics);
}

export function metrics_make_dynamic_label(key, value) {
  return { key, value: isSecretWrapper(value) ? SECRET_REDACTED : value.slice(0, MAX_DYNAMIC_LABEL_LEN) };
}

/** `Std.Metrics.snapshot` asks its provider for stats first; a provider that is not one of ours has no series here. */
export function metrics_take_last_snapshot(providerStats) {
  const col = _lastStatsCollector;
  _lastStatsCollector = null;
  if (!col) return { counters: [], gauges: [], histograms: [], stats: providerStats };
  return {
    counters: seriesList(col.counters, (value) => ({ value })),
    gauges: seriesList(col.gauges, (value) => ({ value })),
    histograms: seriesList(col.histograms, (h) => {
      let running = 0;
      const counts = Array.from(h.counts, (n) => (running += n));
      return { bounds: [...h.bounds], counts, cumulative: true, count: h.count, sum: h.sum, min: h.min, max: h.max };
    }),
    stats: metricsStats(col),
  };
}

function takeStats(col) {
  _lastStatsCollector = col;
  return metricsStats(col);
}

function requestMetricsFlush(col) {
  col.flushRequested = true;
  pump(col.pipe);
}

async function flushMetrics(col, deadlineMs) {
  col.flushRequested = true;
  const timedOut = await flushPipe(col.pipe, deadlineMs);
  return { ok: !timedOut, timedOut, stats: metricsStats(col) };
}

export function live_metrics_get_stats() {
  return takeStats(_liveMetrics);
}
export function live_metrics_counter_inc(name, delta, labels) {
  recordMetric(_liveMetrics, "counter", name, delta, labels);
}
export function live_metrics_gauge_set(name, value, labels) {
  recordMetric(_liveMetrics, "gauge", name, value, labels);
}
export function live_metrics_histogram_observe(name, value, labels) {
  recordMetric(_liveMetrics, "histogram", name, value, labels);
}
export function live_metrics_flush() {
  requestMetricsFlush(_liveMetrics);
}

export function sim_metrics_get_stats(ctx) {
  return takeStats(resolveSimEnv(ctx).metrics);
}
export function sim_metrics_counter_inc(name, delta, labels, ctx) {
  recordMetric(resolveSimEnv(ctx).metrics, "counter", name, delta, labels, ctx);
}
export function sim_metrics_gauge_set(name, value, labels, ctx) {
  recordMetric(resolveSimEnv(ctx).metrics, "gauge", name, value, labels, ctx);
}
export function sim_metrics_histogram_observe(name, value, labels, ctx) {
  recordMetric(resolveSimEnv(ctx).metrics, "histogram", name, value, labels, ctx);
}
export function sim_metrics_flush(ctx) {
  requestMetricsFlush(resolveSimEnv(ctx).metrics);
}

// ---------------------------------------------------------------------------
// Std.Crypto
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

const EMPTY_CLAIMS = Object.freeze({ sub: "", iss: "", aud: "", exp: 0, nbf: 0, iat: 0, jti: "", payload_json: "" });
const RS256 = Object.freeze({ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" });

const B64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64URL_LUT = new Int16Array(128).fill(-1);
for (let i = 0; i < B64URL_ALPHABET.length; i++) B64URL_LUT[B64URL_ALPHABET.charCodeAt(i)] = i;

function base64urlEncodeBytes(u8) {
  const char = (n, shift) => B64URL_ALPHABET[(n >>> shift) & 63];
  let out = "";
  let i = 0;
  for (; i + 2 < u8.length; i += 3) {
    const n = (u8[i] << 16) | (u8[i + 1] << 8) | u8[i + 2];
    out += char(n, 18) + char(n, 12) + char(n, 6) + char(n, 0);
  }
  if (i < u8.length) {
    const n = (u8[i] << 16) | ((u8[i + 1] ?? 0) << 8);
    out += char(n, 18) + char(n, 12) + (i + 1 < u8.length ? char(n, 6) : "");
  }
  return out;
}

/** Strict RFC 4648 §5 without padding: null for any other character, length or non-canonical trailing bits. */
function base64urlDecodeBytes(str) {
  const rest = str.length & 3;
  if (rest === 1) return null;
  const out = new Uint8Array((str.length * 3) >> 2);
  const value = (index) => {
    const code = str.charCodeAt(index);
    return code < 128 ? B64URL_LUT[code] : -1;
  };
  let written = 0;
  let i = 0;
  for (; i + 3 < str.length; i += 4) {
    const n = (value(i) << 18) | (value(i + 1) << 12) | (value(i + 2) << 6) | value(i + 3);
    if (n < 0) return null;
    out[written++] = n >>> 16;
    out[written++] = n >>> 8;
    out[written++] = n;
  }
  if (rest > 0) {
    const n = (value(i) << 18) | (value(i + 1) << 12) | (rest === 3 ? value(i + 2) << 6 : 0);
    if (n < 0 || (n & (rest === 3 ? 0xff : 0xffff)) !== 0) return null;
    out[written++] = n >>> 16;
    if (rest === 3) out[written] = n >>> 8;
  }
  return out;
}

export function crypto_base64url_encode(data) {
  return base64urlEncodeBytes(toUint8Array(data));
}

export function crypto_base64url_decode_raw(raw) {
  const u8 = base64urlDecodeBytes(raw);
  return u8 ? { err_code: 0, bytes: fromUint8Array(u8) } : { err_code: CRYPTO_ERR_CODE.InvalidBase64Url, bytes: EMPTY_BYTES };
}

function equalConstantTimeBytes(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

export function crypto_equal_constant_time(a, b) {
  return equalConstantTimeBytes(toUint8Array(a), toUint8Array(b));
}

async function hmacSha256Bytes(keyU8, dataU8) {
  const key = await crypto.subtle.importKey("raw", keyU8, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, dataU8));
}

/** Parses JSON text that must be an object without repeated keys; null otherwise. */
function parseStrictJsonObject(raw) {
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  return obj === null || typeof obj !== "object" || Array.isArray(obj) || hasDuplicateKeys(raw) ? null : obj;
}

// JSON.parse keeps the last of two equal keys. Another reader of `{"alg":"RS256","alg":"none"}` may keep the first.
// `json` has already been parsed, so the scan only needs to find strings that are followed by a colon.
function hasDuplicateKeys(json) {
  const openObjects = [];
  for (let i = 0; i < json.length; i++) {
    if (json[i] === "{") openObjects.push(new Set());
    else if (json[i] === "}") openObjects.pop();
    if (json[i] !== '"') continue;
    const start = i++;
    while (json[i] !== '"') i += json[i] === "\\" ? 2 : 1;
    let next = i + 1;
    while (" \t\n\r".includes(json[next])) next++;
    if (json[next] !== ":") continue;
    const key = JSON.parse(json.slice(start, i + 1));
    const keys = openObjects.at(-1);
    if (keys.has(key)) return true;
    keys.add(key);
  }
  return false;
}

function parseJwtParts(token) {
  const parts = token.split(".");
  if (parts.length !== 3 || parts.includes("")) return { error: "InvalidToken" };
  const [headerBytes, payloadBytes, sigBytes] = parts.map(base64urlDecodeBytes);
  if (!headerBytes || !payloadBytes || !sigBytes) return { error: "InvalidBase64Url" };
  let payloadJson;
  let header;
  try {
    header = parseStrictJsonObject(TEXT_DECODER.decode(headerBytes));
    payloadJson = TEXT_DECODER.decode(payloadBytes);
  } catch {
    return { error: "InvalidToken" };
  }
  const payload = parseStrictJsonObject(payloadJson);
  if (!header || !payload) return { error: "InvalidToken" };
  return { signingInput: TEXT_ENCODER.encode(`${parts[0]}.${parts[1]}`), header, payload, payloadJson, sigBytes };
}

// An attacker writes the header, so its `alg` never selects the algorithm: it must equal the one this entry point
// verifies, and the caller's allow-list must contain that one too.
function parseJwtFor(alg, token, opts) {
  if (!opts.allowed_algs.includes(alg)) return { error: "AlgorithmNotAllowed" };
  const parsed = parseJwtParts(token);
  return parsed.error || parsed.header.alg === alg ? parsed : { error: "AlgorithmNotAllowed" };
}

function errClaims(tag) {
  return { err_code: CRYPTO_ERR_CODE[tag], claims: EMPTY_CLAIMS };
}

function validateJwtClaims({ payload, payloadJson }, opts, nowEpochMs) {
  // With NaN every comparison below is false, and an expired token would pass.
  if (!Number.isSafeInteger(nowEpochMs)) return errClaims("InvalidInput");
  const nowSec = Math.floor(nowEpochMs / 1000);
  const skew = Math.max(0, opts.clock_skew_seconds);

  if (Object.hasOwn(payload, "exp")) {
    if (!Number.isFinite(payload.exp)) return errClaims("InvalidToken");
    if (nowSec - skew >= payload.exp) return errClaims("TokenExpired");
  }
  if (Object.hasOwn(payload, "nbf")) {
    if (!Number.isFinite(payload.nbf)) return errClaims("InvalidToken");
    if (nowSec + skew < payload.nbf) return errClaims("TokenNotYetValid");
  }
  if (opts.expected_iss !== "" && payload.iss !== opts.expected_iss) return errClaims("InvalidIssuer");
  const audience = [payload.aud ?? []].flat();
  if (opts.expected_aud !== "" && !audience.includes(opts.expected_aud)) return errClaims("InvalidAudience");

  const text = (v) => (typeof v === "string" ? v : "");
  const int = (v) => (Number.isFinite(v) ? Math.trunc(v) : 0);
  return {
    err_code: 0,
    claims: {
      sub: text(payload.sub),
      iss: text(payload.iss),
      aud: Array.isArray(payload.aud) ? payload.aud.map(String).join(",") : text(payload.aud),
      exp: int(payload.exp),
      nbf: int(payload.nbf),
      iat: int(payload.iat),
      jti: text(payload.jti),
      payload_json: payloadJson,
    },
  };
}

async function signHs256(secret, payloadJson, extraHeader) {
  const key = toUint8Array(secret);
  if (!key?.length) return { err_code: CRYPTO_ERR_CODE.InvalidKey, value: "" };
  if (!parseStrictJsonObject(payloadJson)) return { err_code: CRYPTO_ERR_CODE.InvalidInput, value: "" };
  const signingInput = jwtSigningInput({ ...extraHeader, alg: "HS256", typ: "JWT" }, payloadJson);
  const sig = await hmacSha256Bytes(key, TEXT_ENCODER.encode(signingInput));
  return { err_code: 0, value: `${signingInput}.${base64urlEncodeBytes(sig)}` };
}

const jwtSigningInput = (header, payloadJson) =>
  [JSON.stringify(header), payloadJson].map((part) => base64urlEncodeBytes(TEXT_ENCODER.encode(part))).join(".");

// An RSA public key is not a secret. Accepting one as the HMAC key would let anyone forge an HS256 token.
function isPublicKeyText(keyU8) {
  const text = new TextDecoder().decode(keyU8).trim();
  return /^-----BEGIN (?:RSA )?PUBLIC KEY-----/.test(text) || (text.startsWith("{") && text.includes('"kty"') && text.includes('"RSA"'));
}

async function verifyWithJwk(parsed, jwk, opts, nowEpochMs) {
  if (jwk?.kty !== "RSA") return errClaims("InvalidKey");
  if (jwk.alg !== undefined && jwk.alg !== "RS256") return errClaims("AlgorithmNotAllowed");
  if (jwk.use !== undefined && jwk.use !== "sig") return errClaims("InvalidKey");
  let key;
  try {
    const publicJwk = { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true };
    key = await crypto.subtle.importKey("jwk", publicJwk, RS256, false, ["verify"]);
  } catch {
    return errClaims("InvalidKey");
  }
  const signed = await crypto.subtle.verify(RS256.name, key, parsed.sigBytes, parsed.signingInput);
  return signed ? validateJwtClaims(parsed, opts, nowEpochMs) : errClaims("InvalidSignature");
}

// ---- JWKS: cached per URL, refetched once when the token names a key the cache does not have ----

const _liveJwksCache = new Map(); // url -> { keys, fetchedAtMs }

export function setSimJwks(url, jwksObj, ctxOrEnv) {
  resolveSimEnv(ctxOrEnv).jwksRegistry.set(url, jwksObj);
}

export function clearJwksCache(ctxOrEnv) {
  const env = resolveSimEnv(ctxOrEnv);
  env.jwksCache.clear();
  env.jwksFetchCount = 0;
  if (!ctxOrEnv) _liveJwksCache.clear();
}

export function getJwksFetchCount(ctxOrEnv) {
  return resolveSimEnv(ctxOrEnv).jwksFetchCount;
}

async function fetchLiveJwks(url) {
  try {
    const resp = await fetch(url, { headers: { accept: "application/json" } });
    return resp.ok ? await resp.json() : null;
  } catch {
    return null; // reported as JwksFetchFailed
  }
}

async function fetchSimJwks(env, url) {
  env.jwksFetchCount++;
  return env.jwksRegistry.get(url);
}

function findJwk(keys, kid) {
  const rsaKeys = keys.filter((k) => k?.kty === "RSA");
  if (typeof kid === "string" && kid !== "") return rsaKeys.find((k) => k.kid === kid);
  return rsaKeys.length === 1 ? rsaKeys[0] : undefined;
}

async function verifyJwks(source, token, url, cacheTtlMs, opts, nowEpochMs) {
  const parsed = parseJwtFor("RS256", token, opts);
  if (parsed.error) return errClaims(parsed.error);

  const urlText = typeof url === "string" ? url : url.value;
  const refetch = async () => {
    const jwks = await source.fetch(urlText);
    if (!Array.isArray(jwks?.keys)) return null;
    source.cache.set(urlText, { keys: jwks.keys, fetchedAtMs: nowEpochMs });
    return jwks.keys;
  };
  const cached = source.cache.get(urlText);
  const ageMs = cached ? nowEpochMs - cached.fetchedAtMs : -1;
  const isFresh = ageMs >= 0 && ageMs < cacheTtlMs;

  let keys = isFresh ? cached.keys : await refetch();
  if (isFresh && !findJwk(keys, parsed.header.kid)) keys = await refetch();
  if (!keys) return errClaims("JwksFetchFailed");
  const jwk = findJwk(keys, parsed.header.kid);
  return jwk ? verifyWithJwk(parsed, jwk, opts, nowEpochMs) : errClaims("KeyNotFound");
}

export async function live_crypto_sha256(data) {
  return fromUint8Array(new Uint8Array(await crypto.subtle.digest("SHA-256", toUint8Array(data))));
}

export async function live_crypto_hmac_sha256(key, data) {
  return fromUint8Array(await hmacSha256Bytes(toUint8Array(key), toUint8Array(data)));
}

export async function live_crypto_jwt_sign_hs256_raw(secret, payload_json) {
  return signHs256(secret, payload_json);
}

export async function live_crypto_jwt_verify_hs256_raw(token, secret, opts, now_epoch_ms) {
  const parsed = parseJwtFor("HS256", token, opts);
  if (parsed.error) return errClaims(parsed.error);
  const key = toUint8Array(secret);
  if (!key?.length) return errClaims("InvalidKey");
  if (isPublicKeyText(key)) return errClaims("AlgorithmNotAllowed");
  const expected = await hmacSha256Bytes(key, parsed.signingInput);
  if (!equalConstantTimeBytes(expected, parsed.sigBytes)) return errClaims("InvalidSignature");
  return validateJwtClaims(parsed, opts, now_epoch_ms);
}

export async function live_crypto_jwt_verify_rs256_jwk_raw(token, public_jwk_json, opts, now_epoch_ms) {
  const parsed = parseJwtFor("RS256", token, opts);
  if (parsed.error) return errClaims(parsed.error);
  return verifyWithJwk(parsed, parseStrictJsonObject(public_jwk_json), opts, now_epoch_ms);
}

export function live_crypto_jwt_verify_jwks_raw(token, jwks_url, cache_ttl_ms, opts, now_epoch_ms) {
  const source = { cache: _liveJwksCache, fetch: fetchLiveJwks };
  return verifyJwks(source, token, jwks_url, cache_ttl_ms, opts, now_epoch_ms);
}

// Only the JWKS source differs in simulation: hashing, signing and verifying are pure.
export const sim_crypto_sha256 = live_crypto_sha256;
export const sim_crypto_hmac_sha256 = live_crypto_hmac_sha256;
export const sim_crypto_jwt_sign_hs256_raw = live_crypto_jwt_sign_hs256_raw;
export const sim_crypto_jwt_verify_hs256_raw = live_crypto_jwt_verify_hs256_raw;
export const sim_crypto_jwt_verify_rs256_jwk_raw = live_crypto_jwt_verify_rs256_jwk_raw;

export function sim_crypto_jwt_verify_jwks_raw(token, jwks_url, cache_ttl_ms, opts, now_epoch_ms) {
  const env = resolveSimEnv();
  const source = { cache: env.jwksCache, fetch: (url) => fetchSimJwks(env, url) };
  return verifyJwks(source, token, jwks_url, cache_ttl_ms, opts, now_epoch_ms);
}

// ---- Token helpers for JS hosts and tests ----

const jsonText = (payload) => (typeof payload === "string" ? payload : JSON.stringify(payload));

export async function signJwtHs256(secret, payload, extraHeader) {
  const r = await signHs256(secret, jsonText(payload), extraHeader);
  if (r.err_code !== 0) throw new Error(`signJwtHs256 failed (code ${r.err_code})`);
  return r.value;
}

export async function generateRsaKeyPair(kid = "k1") {
  const params = { ...RS256, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) };
  const { privateKey, publicKey } = await crypto.subtle.generateKey(params, true, ["sign", "verify"]);
  const publicJwk = { ...(await crypto.subtle.exportKey("jwk", publicKey)), kid, use: "sig", alg: "RS256" };
  return { kid, privateKey, publicKey, publicJwk, publicJwkJson: JSON.stringify(publicJwk) };
}

export async function signJwtRs256(privateKey, payload, kid) {
  const signingInput = jwtSigningInput({ alg: "RS256", typ: "JWT", kid }, jsonText(payload));
  const sig = await crypto.subtle.sign(RS256.name, privateKey, TEXT_ENCODER.encode(signingInput));
  return `${signingInput}.${base64urlEncodeBytes(new Uint8Array(sig))}`;
}
