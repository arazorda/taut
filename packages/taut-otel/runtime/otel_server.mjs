// taut-otel/server — Server OTLP/HTTP JSON v1 exporter (traces + metrics + logs, zero deps).
export const SPAN_KIND = Object.freeze({ UNSPECIFIED: 0, INTERNAL: 1, SERVER: 2, CLIENT: 3, PRODUCER: 4, CONSUMER: 5 });
export const STATUS_CODE = Object.freeze({ UNSET: 0, OK: 1, ERROR: 2 });
export const SEVERITY = Object.freeze({ DEBUG: 5, INFO: 9, WARN: 13, ERROR: 17 });
export const AGGREGATION_TEMPORALITY = Object.freeze({ DELTA: 1, CUMULATIVE: 2 });
export const DEFAULT_HISTOGRAM_BOUNDS = Object.freeze([5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000]);

const TE = new TextEncoder(), HEX32 = /^[0-9a-f]{32}$/, HEX16 = /^[0-9a-f]{16}$/, DEC = /^\d{1,20}$/;

export function toUnixNanoString(ms, delta = 0) {
  if (typeof ms === "bigint") return ms.toString();
  if (typeof ms === "string" && DEC.test(ms)) return ms;
  const m = Number.isFinite(ms) ? ms : Date.now(), d = Number.isFinite(delta) && delta > 0 ? delta : 0;
  const mi = Math.trunc(m), di = Math.trunc(d);
  return (BigInt(mi) * 1000000n + BigInt(Math.round((m - mi) * 1e6)) + BigInt(di) * 1000000n + BigInt(Math.round((d - di) * 1e6))).toString();
}

const randHex = (n) => {
  const b = new Uint8Array(n);
  globalThis.crypto?.getRandomValues ? globalThis.crypto.getRandomValues(b) : b.forEach((_, i) => { b[i] = (Math.random() * 256) | 0; });
  if (!b.some(Boolean)) b[n - 1] = 1;
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
};

const hex = (s, r) => (typeof s === "string" && r.test(s = s.toLowerCase()) && !/^0+$/.test(s) ? s : "");
const unwrapHdr = (v) => (v && typeof v === "object" ? String(v._secret ?? v.value ?? "") : String(v ?? ""));

function anyVal(v, d = 0) {
  if (v == null || (typeof v === "object" && ("_tautSecret" in v || "_secret" in v))) return null;
  const t = typeof v;
  if (t === "string") return { stringValue: v.slice(0, 2048) };
  if (t === "boolean") return { boolValue: v };
  if (t === "bigint") return { intValue: v.toString() };
  if (t === "number") return Number.isFinite(v) ? (Number.isSafeInteger(v) ? { intValue: BigInt(v).toString() } : { doubleValue: v }) : null;
  if (Array.isArray(v) && d < 2) return { arrayValue: { values: v.slice(0, 32).map((x) => anyVal(x, d + 1)).filter(Boolean) } };
  if (t === "object") {
    if ("stringValue" in v) return anyVal(String(v.stringValue));
    if ("boolValue" in v) return { boolValue: Boolean(v.boolValue) };
    if ("intValue" in v) return { intValue: BigInt(v.intValue).toString() };
    if ("doubleValue" in v && Number.isFinite(v.doubleValue)) return { doubleValue: v.doubleValue };
  }
  return null;
}

export function encodeAttributes(inp, max = 64) {
  const out = [];
  if (!inp) return out;
  const add = (k, v) => {
    if (out.length >= max || typeof k !== "string" || !k) return;
    const av = anyVal(v);
    if (av) out.push({ key: k.slice(0, 128), value: av });
  };
  if (Array.isArray(inp)) {
    for (const x of inp) {
      if (!x || typeof x !== "object") continue;
      if (typeof x.key === "string" && "value" in x) add(x.key, x.value);
      else if (x.tag === "Str" || x.tag === "Int" || x.tag === "Float" || x.tag === "Bool") add(x._0, x.tag === "Int" ? BigInt(Math.trunc(x._1)) : x._1);
    }
  } else if (typeof inp === "object") for (const [k, v] of Object.entries(inp)) add(k, v);
  return out;
}

const labelKey = (a) => (a.length ? JSON.stringify(a.map((x) => [x.key, x.value.stringValue ?? x.value.intValue ?? x.value.doubleValue ?? x.value.boolValue]).sort((p, q) => (p[0] < q[0] ? -1 : p[0] > q[0] ? 1 : 0))) : "[]");

const retryAfter = (v, nowMs, max) => {
  if (!v) return 0;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return Math.min(max, Number(s) * 1000);
  const dt = Date.parse(s);
  return Number.isFinite(dt) ? Math.max(0, Math.min(max, dt - nowMs)) : 0;
};

async function gzipBytes(u8) {
  const cs = new CompressionStream("gzip"), w = cs.writable.getWriter();
  const wp = w.write(u8).then(() => w.close());
  const out = new Uint8Array(await new Response(cs.readable).arrayBuffer());
  await wp;
  return out;
}

const ring = (cap) => {
  const b = new Array(cap);
  let h = 0, n = 0;
  return {
    size: () => n,
    push: (x) => (n >= cap ? false : ((b[(h + n++) % cap] = x), true)),
    drain: (k) => { const m = Math.min(n, k), o = new Array(m); for (let i = 0; i < m; i++) { o[i] = b[h]; b[h] = undefined; h = (h + 1) % cap; } n -= m; return o; },
    requeue: (xs) => { let d = 0; for (let i = xs.length - 1; i >= 0; i--) { if (n >= cap) d++; else { h = (h - 1 + cap) % cap; b[h] = xs[i]; n++; } } return d; },
  };
};

export function createServerExporter(opts = {}) {
  const base = String(opts.endpoint || "http://127.0.0.1:4318").replace(/\/+$/, "");
  const urls = { spans: opts.tracesUrl || `${base}/v1/traces`, metrics: opts.metricsUrl || `${base}/v1/metrics`, logs: opts.logsUrl || `${base}/v1/logs` };
  const fetchFn = opts.fetch || globalThis.fetch;
  const now = opts.now || Date.now, mono = opts.mono || (() => globalThis.performance?.now() ?? Date.now());
  const maxBatch = Math.max(1, opts.maxBatchSize ?? 64), maxSeries = Math.max(16, opts.maxSeriesPerMetric ?? 256);
  const gzipOn = opts.gzip !== false, gzipMin = Math.max(0, opts.gzipThresholdBytes ?? 1024);
  const timeout = Math.max(250, opts.timeoutMs ?? 5000), maxRA = Math.max(1000, opts.maxRetryAfterMs ?? 60000);
  const noIdle = Boolean(opts.durableObject || opts.disableIdleTimer);
  const scope = { name: opts.scopeName || "taut-otel/server", version: opts.scopeVersion || "0.1.0" };

  const resBase = [{ key: "service.name", value: String(opts.serviceName || "taut-service") }];
  if (opts.serviceVersion) resBase.push({ key: "service.version", value: String(opts.serviceVersion) });
  if (opts.environment) resBase.push({ key: "deployment.environment", value: String(opts.environment) });
  if (opts.lockSha256) resBase.push({ key: "taut.lock_sha256", value: String(opts.lockSha256) });
  if (opts.buildId) resBase.push({ key: "taut.build_id", value: String(opts.buildId) });
  const resource = { attributes: encodeAttributes([...resBase, ...encodeAttributes(opts.resourceAttrs)]) };

  const hdrs = { "content-type": "application/json" };
  if (opts.headers) for (const [k, v] of Object.entries(opts.headers)) hdrs[k] = unwrapHdr(v);
  if (opts.authHeader) hdrs[opts.authHeaderName || "authorization"] = unwrapHdr(opts.authHeader);

  const rings = { spans: ring(Math.max(16, opts.maxQueueSize ?? 1024)), logs: ring(Math.max(16, opts.maxQueueSize ?? 1024)) };
  const startNano = toUnixNanoString(now());
  const counters = new Map(), gauges = new Map(), hists = new Map(), scrapers = [];
  const retryUntil = { spans: 0, metrics: 0, logs: 0 };
  const st = { exportedSpans: 0, exportedMetrics: 0, exportedLogs: 0, droppedSpans: 0, droppedMetrics: 0, droppedLogs: 0, cardinalityOverflow: 0, partialRejected: 0, gzippedBatches: 0, failedBatches: 0, retryAfterDelays: 0 };
  let mGen = 0, mSent = 0, inFlight = null, tm = null, closed = false;

  function series(map, name, attrs, init) {
    let m = map.get(name);
    if (!m) map.set(name, (m = new Map()));
    let k = labelKey(attrs), e = m.get(k);
    if (!e) {
      if (m.size >= maxSeries) {
        st.cardinalityOverflow++;
        attrs = [{ key: "taut.cardinality", value: { stringValue: "overflow" } }];
        k = "__overflow__"; e = m.get(k);
      }
      if (!e) m.set(k, (e = init(attrs)));
    }
    mGen++;
    return e;
  }

  function counterInc(name, delta = 1, attrs) {
    if (!name || typeof delta !== "number" || !Number.isFinite(delta) || delta < 0) return (st.droppedMetrics++, false);
    const e = series(counters, String(name), encodeAttributes(attrs, 32), (a) => ({ a, i: 0n, d: 0, f: false }));
    if (!e.f && Number.isSafeInteger(delta)) e.i += BigInt(delta);
    else { if (!e.f) { e.d = Number(e.i); e.f = true; } e.d += delta; }
    return true;
  }

  function gaugeSet(name, value, attrs) {
    if (!name || typeof value !== "number" || !Number.isFinite(value)) return (st.droppedMetrics++, false);
    const e = series(gauges, String(name), encodeAttributes(attrs, 32), (a) => ({ a, v: 0, i: false }));
    e.v = value; e.i = Number.isSafeInteger(value);
    return true;
  }

  function histogramObserve(name, value, attrs, bounds = DEFAULT_HISTOGRAM_BOUNDS) {
    if (!name || typeof value !== "number" || !Number.isFinite(value)) return (st.droppedMetrics++, false);
    const cb = Array.isArray(bounds) && bounds.length ? bounds.filter(Number.isFinite).sort((a, b) => a - b) : [...DEFAULT_HISTOGRAM_BOUNDS];
    const e = series(hists, String(name), encodeAttributes(attrs, 32), (a) => ({ a, cb, bk: new Array(cb.length + 1).fill(0n), n: 0n, s: 0, lo: value, hi: value }));
    let bi = e.cb.length;
    for (let i = 0; i < e.cb.length; i++) if (value <= e.cb[i]) { bi = i; break; }
    e.bk[bi] += 1n; e.n += 1n; e.s += value;
    if (value < e.lo) e.lo = value; if (value > e.hi) e.hi = value;
    return true;
  }

  function buildMetrics() {
    for (const fn of scrapers) try { fn({ counterInc, gaugeSet, histogramObserve }); } catch { st.droppedMetrics++; }
    const tNano = toUnixNanoString(now()), metrics = [];
    let dpCount = 0;
    for (const [name, s] of counters) {
      const dataPoints = [...s.values()].map((e) => (dpCount++, { attributes: e.a, startTimeUnixNano: startNano, timeUnixNano: tNano, ...(e.f ? { asDouble: e.d } : { asInt: e.i.toString() }) }));
      if (dataPoints.length) metrics.push({ name, sum: { dataPoints, aggregationTemporality: 2, isMonotonic: true } });
    }
    for (const [name, s] of gauges) {
      const dataPoints = [...s.values()].map((e) => (dpCount++, { attributes: e.a, timeUnixNano: tNano, ...(e.i ? { asInt: BigInt(e.v).toString() } : { asDouble: e.v }) }));
      if (dataPoints.length) metrics.push({ name, gauge: { dataPoints } });
    }
    for (const [name, s] of hists) {
      const dataPoints = [...s.values()].map((e) => (dpCount++, {
        attributes: e.a, startTimeUnixNano: startNano, timeUnixNano: tNano,
        count: e.n.toString(), sum: e.s, min: e.lo, max: e.hi,
        explicitBounds: e.cb, bucketCounts: e.bk.map((b) => b.toString()),
      }));
      if (dataPoints.length) metrics.push({ name, histogram: { dataPoints, aggregationTemporality: 2 } });
    }
    return { dpCount, payload: { resourceMetrics: [{ resource, scopeMetrics: [{ scope, metrics }] }] } };
  }

  async function post(url, obj, dl) {
    if (typeof fetchFn !== "function") return { ok: false, retry: false, ra: 0, body: null };
    const u8 = TE.encode(JSON.stringify(obj)), h = { ...hdrs };
    let body = u8;
    if (gzipOn && u8.byteLength > gzipMin && typeof globalThis.CompressionStream === "function") {
      try { body = await gzipBytes(u8); h["content-encoding"] = "gzip"; st.gzippedBatches++; } catch { body = u8; }
    }
    const wait = Math.min(timeout, dl > 0 ? Math.max(50, dl - now()) : timeout);
    const ac = typeof AbortController === "function" ? new AbortController() : null;
    let ab = false;
    const t = ac ? setTimeout(() => { ab = true; ac.abort(); }, wait) : null;
    t?.unref?.();
    try {
      const r = await fetchFn(url, { method: "POST", headers: h, body, redirect: "error", ...(ac ? { signal: ac.signal } : {}) });
      if (r.ok) return { ok: true, retry: false, ra: 0, timedOut: false, body: await r.json().catch(() => null) };
      return { ok: false, retry: r.status === 429 || r.status === 502 || r.status === 503 || r.status === 504, ra: retryAfter(r.headers?.get?.("retry-after"), now(), maxRA), timedOut: false, body: null };
    } catch { return { ok: false, retry: true, ra: 0, timedOut: ab, body: null }; }
    finally { if (t) clearTimeout(t); }
  }

  async function drainRing(k, dl, state) {
    if (now() < retryUntil[k]) return true;
    const isS = k === "spans", rg = rings[k], ek = isS ? "exportedSpans" : "exportedLogs", dk = isS ? "droppedSpans" : "droppedLogs";
    while (rg.size() > 0) {
      if (dl > 0 && now() >= dl) { state.timedOut = true; return false; }
      const batch = rg.drain(maxBatch);
      const env = isS ? { resourceSpans: [{ resource, scopeSpans: [{ scope, spans: batch }] }] } : { resourceLogs: [{ resource, scopeLogs: [{ scope, logRecords: batch }] }] };
      const r = await post(urls[k], env, dl);
      if (r.ok) {
        const rej = Math.max(0, Math.min(batch.length, Number(r.body?.partialSuccess?.[isS ? "rejectedSpans" : "rejectedLogRecords"] || 0) || 0));
        st.partialRejected += rej; st[ek] += batch.length - rej;
      } else {
        if (r.timedOut) state.timedOut = true;
        st.failedBatches++;
        if (r.ra > 0) { st.retryAfterDelays++; retryUntil[k] = now() + r.ra; }
        st[dk] += r.retry ? rg.requeue(batch) : batch.length;
        return false;
      }
    }
    return true;
  }

  async function drainMetrics(dl, state) {
    if ((mGen === mSent && !scrapers.length) || now() < retryUntil.metrics) return true;
    if (dl > 0 && now() >= dl) { state.timedOut = true; return false; }
    const { dpCount, payload } = buildMetrics();
    const snapGen = mGen;
    if (!dpCount) return (mSent = snapGen, true);
    const r = await post(urls.metrics, payload, dl);
    if (r.ok) {
      mSent = snapGen;
      const rej = Math.max(0, Math.min(dpCount, Number(r.body?.partialSuccess?.rejectedDataPoints || 0) || 0));
      st.partialRejected += rej; st.exportedMetrics += dpCount - rej;
      return true;
    }
    if (r.timedOut) state.timedOut = true;
    st.failedBatches++;
    if (r.ra > 0) { st.retryAfterDelays++; retryUntil.metrics = now() + r.ra; }
    return false;
  }

  const getStats = () => ({ ...st, queuedSpans: rings.spans.size(), queuedLogs: rings.logs.size(), hasIdleTimer: tm !== null });

  function flushAsync(deadlineMs = 3000) {
    const ms = Math.max(10, Number(deadlineMs) || 3000), dl = now() + ms;
    const run = () => {
      if (!inFlight) {
        const state = { timedOut: false };
        inFlight = (async () => {
          const sOk = await drainRing("spans", dl, state);
          const mOk = await drainMetrics(dl, state);
          const lOk = await drainRing("logs", dl, state);
          return { ok: sOk && mOk && lOk, timedOut: state.timedOut };
        })().catch(() => ({ ok: false, timedOut: false })).finally(() => { inFlight = null; });
      }
      return inFlight;
    };
    let t = null;
    const tp = new Promise((r) => { t = setTimeout(() => r({ ok: false, timedOut: true }), ms); t?.unref?.(); });
    const work = inFlight
      ? inFlight.then((r) => ((mGen !== mSent || (r.ok && (rings.spans.size() > 0 || rings.logs.size() > 0))) && now() < dl ? run() : r))
      : run();
    return Promise.race([work, tp])
      .catch(() => ({ ok: false, timedOut: false }))
      .then((res) => { if (t) clearTimeout(t); return { ...res, stats: getStats() }; });
  }

  const pushSpan = (sp) => (rings.spans.push(sp) ? true : (st.droppedSpans++, false));
  const mkStatus = (s) => ({ code: Number.isInteger(s?.code) ? s.code : 0, ...(s?.message ? { message: String(s.message).slice(0, 512) } : {}) });

  function startSpan(name, o = {}) {
    const sw = now(), sm = mono();
    return {
      traceId: hex(o.traceId || o.parent?.traceId, HEX32) || randHex(16),
      spanId: hex(o.spanId, HEX16) || randHex(8),
      parentSpanId: hex(o.parentSpanId || o.parent?.spanId, HEX16),
      name: String(name || "span").slice(0, 256), kind: Number.isInteger(o.kind) ? o.kind : 1,
      sw, sm, startTimeUnixNano: toUnixNanoString(sw), attributes: encodeAttributes(o.attributes),
      events: [], links: Array.isArray(o.links) ? o.links.slice(0, 32) : [], ended: false,
    };
  }

  function endSpan(h, status) {
    if (!h || h.ended) return false;
    h.ended = true;
    const sp = {
      traceId: h.traceId, spanId: h.spanId, name: h.name, kind: h.kind,
      startTimeUnixNano: h.startTimeUnixNano, endTimeUnixNano: toUnixNanoString(h.sw, Math.max(0, mono() - h.sm)),
      attributes: h.attributes, status: mkStatus(status),
    };
    if (h.parentSpanId) sp.parentSpanId = h.parentSpanId;
    if (h.events.length) sp.events = h.events;
    if (h.links.length) sp.links = h.links;
    return pushSpan(sp);
  }

  const intv = opts.flushIntervalMs ?? (noIdle ? 0 : 5000);
  if (!noIdle && intv > 0) { tm = setInterval(() => { if (!closed) void flushAsync(timeout); }, intv); tm?.unref?.(); }
  const waitUntilFlush = (ctx, dl = 3000) => { const p = flushAsync(dl); ctx?.waitUntil?.(p); return p; };

  return {
    startSpan, endSpan, counterInc, gaugeSet, histogramObserve, flushAsync, waitUntilFlush,
    addSpanEvent(h, name, attrs) { if (h && !h.ended && h.events.length < 64) h.events.push({ timeUnixNano: toUnixNanoString(now()), name: String(name || "event").slice(0, 128), attributes: encodeAttributes(attrs) }); },
    recordSpan(s) {
      if (!s || typeof s !== "object") return false;
      const pid = hex(s.parentSpanId, HEX16);
      return pushSpan({
        traceId: hex(s.traceId, HEX32) || randHex(16), spanId: hex(s.spanId, HEX16) || randHex(8),
        ...(pid ? { parentSpanId: pid } : {}), name: String(s.name || "span").slice(0, 256),
        kind: Number.isInteger(s.kind) ? s.kind : 1, startTimeUnixNano: toUnixNanoString(s.startTimeUnixNano ?? now()),
        endTimeUnixNano: toUnixNanoString(s.endTimeUnixNano ?? now()), attributes: encodeAttributes(s.attributes), status: mkStatus(s.status),
      });
    },
    withSpan(name, o, fn) {
      const h = startSpan(name, o);
      try {
        const r = fn(h);
        if (r && typeof r.then === "function") return r.then((v) => (endSpan(h, { code: 1 }), v), (e) => { endSpan(h, { code: 2, message: e?.message || "error" }); throw e; });
        endSpan(h, { code: 1 }); return r;
      } catch (e) { endSpan(h, { code: 2, message: e?.message || "error" }); throw e; }
    },
    registerScraper(fn) { if (typeof fn === "function") scrapers.push(fn); },
    recordLog(level, msg, attrs, ctx) {
      const lvl = String(level || "INFO").toUpperCase(), ts = toUnixNanoString(now());
      const tid = hex(ctx?.traceId, HEX32), sid = hex(ctx?.spanId, HEX16);
      const rec = {
        timeUnixNano: ts, observedTimeUnixNano: ts, severityNumber: SEVERITY[lvl] ?? 9, severityText: lvl,
        body: { stringValue: String(msg ?? "").slice(0, 2048) }, attributes: encodeAttributes(attrs),
        ...(tid ? { traceId: tid } : {}), ...(sid ? { spanId: sid } : {}),
      };
      return rings.logs.push(rec) ? true : (st.droppedLogs++, false);
    },
    flush: () => { void flushAsync(timeout); },
    createWorkersDefer: (ctx, dl = 3000) => () => waitUntilFlush(ctx, dl),
    shutdown: async (dl = 3000) => { closed = true; if (tm) { clearInterval(tm); tm = null; } return flushAsync(dl); },
    hasIdleTimer: () => tm !== null,
    stats: getStats,
  };
}
