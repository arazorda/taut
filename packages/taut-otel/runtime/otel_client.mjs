// taut-otel/client — Browser OTLP/HTTP JSON v1 traces + logs exporter (zero deps).
export const SPAN_KIND = Object.freeze({ UNSPECIFIED: 0, INTERNAL: 1, SERVER: 2, CLIENT: 3, PRODUCER: 4, CONSUMER: 5 });
export const STATUS_CODE = Object.freeze({ UNSET: 0, OK: 1, ERROR: 2 });
export const SEVERITY = Object.freeze({ DEBUG: 5, INFO: 9, WARN: 13, ERROR: 17 });
export const MAX_KEEPALIVE_BYTES = 49152;

const TE = new TextEncoder(), DEC = /^\d{1,20}$/, BAN = /^taut\.|op_key|install_id/;
const S = (v, n = 2048, d = "") => (v == null ? d : String(v).slice(0, n));

export function toUnixNanoString(ms, delta = 0) {
  if (typeof ms == "bigint") return ms.toString();
  if (typeof ms == "string" && DEC.test(ms)) return ms;
  const m = Number.isFinite(ms) ? ms : Date.now(), d = Number.isFinite(delta) && delta > 0 ? delta : 0;
  const mi = Math.trunc(m), di = Math.trunc(d);
  return (BigInt(mi) * 1000000n + BigInt(Math.round((m - mi) * 1e6)) + BigInt(di) * 1000000n + BigInt(Math.round((d - di) * 1e6))).toString();
}

const hex = (s, n) => (typeof s == "string" && s.length == n && !/[^0-9a-f]|^0+$/.test(s = s.toLowerCase()) ? s : "");
const randHex = (n) => {
  const b = crypto.getRandomValues(new Uint8Array(n));
  if (!b.some(Boolean)) b[n - 1] = 1;
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
};

function anyVal(v, d = 0) {
  if (v == null || (typeof v == "object" && ("_tautSecret" in v || "_secret" in v))) return 0;
  const t = typeof v;
  if (t == "string") return { stringValue: v.slice(0, 2048) };
  if (t == "boolean") return { boolValue: v };
  if (t == "bigint") return { intValue: v.toString() };
  if (t == "number") return Number.isFinite(v) ? (Number.isSafeInteger(v) ? { intValue: BigInt(v).toString() } : { doubleValue: v }) : 0;
  if (Array.isArray(v) && d < 2) return { arrayValue: { values: v.slice(0, 32).map((x) => anyVal(x, d + 1)).filter(Boolean) } };
  if (t == "object") {
    if ("stringValue" in v) return anyVal(String(v.stringValue));
    if ("boolValue" in v) return { boolValue: !!v.boolValue };
    if ("intValue" in v) return { intValue: BigInt(v.intValue).toString() };
    if ("doubleValue" in v && Number.isFinite(v.doubleValue)) return { doubleValue: v.doubleValue };
  }
  return 0;
}

export function encodeClientAttributes(inp, max = 64) {
  const out = [];
  const add = (k, v) => { if (out.length < max && typeof k == "string" && k && !BAN.test(k)) { const av = anyVal(v); if (av) out.push({ key: k.slice(0, 128), value: av }); } };
  if (Array.isArray(inp)) for (const x of inp) { if (x?.key && "value" in x) add(x.key, x.value); else if (/^(Str|Int|Float|Bool)$/.test(x?.tag)) add(x._0, x.tag == "Int" ? BigInt(Math.trunc(x._1)) : x._1); }
  else if (inp && typeof inp == "object") for (const [k, v] of Object.entries(inp)) add(k, v);
  return out;
}

const wrapEnv = (isS, items, r, scope) => {
  const R = isS ? "Spans" : "Logs", K = isS ? "spans" : "logRecords";
  return { ["resource" + R]: [{ resource: { attributes: encodeClientAttributes(r) }, ["scope" + R]: [{ scope, [K]: items }] }] };
};
const DEF_SCOPE = { name: "taut-otel/client", version: "0.1.0" };
export const encodeTracePayload = (spans, r = [], s = DEF_SCOPE) => wrapEnv(true, spans, r, s);
export const encodeLogPayload = (logs, r = [], s = DEF_SCOPE) => wrapEnv(false, logs, r, s);

export function chunkKeepalivePayload(items, wrap, max = MAX_KEEPALIVE_BYTES) {
  const cap = Math.max(1024, Math.min(MAX_KEEPALIVE_BYTES, max | 0)), chunks = [];
  let dropped = 0, cur = [], curJ = "";
  for (const it of items) {
    const cand = [...cur, it], json = JSON.stringify(wrap(cand));
    if (TE.encode(json).byteLength <= cap) { cur = cand; curJ = json; continue; }
    if (cur.length) { chunks.push(curJ); cur = []; curJ = ""; }
    const one = JSON.stringify(wrap([it]));
    if (TE.encode(one).byteLength <= cap) { cur = [it]; curJ = one; } else dropped++;
  }
  if (cur.length) chunks.push(curJ);
  return { chunks, dropped };
}

const ring = (cap) => {
  const b = new Array(cap); let h = 0, n = 0;
  return {
    size: () => n, push: (x) => (n < cap ? ((b[(h + n++) % cap] = x), true) : false),
    drain: (k) => { const m = Math.min(n, k), o = []; for (let i = 0; i < m; i++) { o.push(b[h]); b[h] = undefined; h = (h + 1) % cap; } n -= m; return o; },
    requeue: (xs) => { let d = 0; for (let i = xs.length - 1; i >= 0; i--) n >= cap ? d++ : ((h = (h - 1 + cap) % cap), (b[h] = xs[i]), n++); return d; },
  };
};

export function createClientExporter(o = {}) {
  const base = S(o.endpoint).replace(/\/+$/, ""), scope = { name: o.scopeName || "taut-otel/client", version: o.scopeVersion || "0.1.0" };
  const urls = { s: o.tracesUrl || `${base}/v1/traces`, l: o.logsUrl || `${base}/v1/logs` };
  const fx = o.fetch || fetch, doc = "document" in o ? o.document : globalThis.document ?? null;
  const now = o.now || Date.now, mono = o.mono || (() => performance.now());
  const keepMax = Math.max(1024, Math.min(MAX_KEEPALIVE_BYTES, o.maxKeepaliveBytes ?? MAX_KEEPALIVE_BYTES));
  const res = encodeClientAttributes([{ key: "service.name", value: o.serviceName || "taut-web" }, ...(o.serviceVersion ? [{ key: "service.version", value: o.serviceVersion }] : []), ...encodeClientAttributes(o.resourceAttrs)]);
  const qCap = Math.max(16, o.maxQueueSize ?? 512), rings = { s: ring(qCap), l: ring(qCap) }, retryUntil = { s: 0, l: 0 };
  const st = { exportedSpans: 0, exportedLogs: 0, droppedSpans: 0, droppedLogs: 0, partialRejected: 0, keepaliveChunks: 0, failedBatches: 0, retryAfterDelays: 0 };
  let inFlight = 0, disposed = false;

  const parseRA = (v) => {
    if (!v) return 0;
    const s = v.trim(), maxRA = o.maxRetryAfterMs ?? 6e4;
    return /^\d+$/.test(s) ? Math.min(maxRA, +s * 1e3) : Math.max(0, Math.min(maxRA, (Date.parse(s) || 0) - now()));
  };

  async function post(url, body, ka) {
    try {
      const r = await fx(url, { method: "POST", headers: { ...o.headers, "content-type": "application/json" }, body, ...(ka ? { keepalive: true } : { signal: AbortSignal.timeout(o.timeoutMs ?? 5e3) }) });
      if (r.ok) return { ok: true, body: await r.json().catch(() => 0) };
      return { ok: false, retry: [429, 502, 503, 504].includes(r.status), ra: parseRA(r.headers?.get?.("retry-after")) };
    } catch { return { ok: false, retry: !ka, ra: 0 }; }
  }

  async function drain(k, ka) {
    const isS = k == "s", rg = rings[k], ek = isS ? "exportedSpans" : "exportedLogs", dk = isS ? "droppedSpans" : "droppedLogs";
    const wrap = (xs) => wrapEnv(isS, xs, res, scope);
    if (!ka && now() < retryUntil[k]) return;
    while (rg.size()) {
      const batch = rg.drain(Math.min(64, o.maxBatchSize ?? 64));
      if (ka) {
        const { chunks, dropped } = chunkKeepalivePayload(batch, wrap, keepMax);
        st[dk] += dropped; let ok = true;
        for (const c of chunks) { st.keepaliveChunks++; if (!(await post(urls[k], c, true)).ok) { st.failedBatches++; ok = false; } }
        if (ok) st[ek] += batch.length - dropped;
        continue;
      }
      const r = await post(urls[k], JSON.stringify(wrap(batch)), false);
      if (r.ok) {
        const rej = Math.max(0, Math.min(batch.length, +r.body?.partialSuccess?.[isS ? "rejectedSpans" : "rejectedLogRecords"] || 0));
        st.partialRejected += rej; st[ek] += batch.length - rej;
      } else {
        st.failedBatches++;
        if (r.ra > 0) { st.retryAfterDelays++; retryUntil[k] = now() + r.ra; }
        st[dk] += r.retry ? rg.requeue(batch) : batch.length;
        break;
      }
    }
  }

  const flush = (f) => {
    const ka = !!f?.keepalive;
    if (inFlight && !ka) return inFlight;
    const p = (async () => { await drain("s", ka); await drain("l", ka); })().finally(() => { if (inFlight === p) inFlight = 0; });
    if (!ka) inFlight = p;
    return p;
  };

  const pushS = (s) => {
    const pid = hex(s.parentSpanId, 16), sm = S(s.status?.message, 512);
    return rings.s.push({
      traceId: hex(s.traceId, 32) || randHex(16), spanId: hex(s.spanId, 16) || randHex(8), ...(pid && { parentSpanId: pid }),
      name: S(s.name, 256, "span"), kind: Number.isInteger(s.kind) ? s.kind : 1,
      startTimeUnixNano: toUnixNanoString(s.startTimeUnixNano ?? now()), endTimeUnixNano: toUnixNanoString(s.endTimeUnixNano ?? now()),
      attributes: encodeClientAttributes(s.attributes), status: { code: Number.isInteger(s.status?.code) ? s.status.code : 0, ...(sm && { message: sm }) },
      ...(s.events?.length && { events: s.events }), ...(s.links?.length && { links: s.links }),
    }) ? true : (st.droppedSpans++, false);
  };

  const startSpan = (name, a = {}) => {
    const sw = now(), sm = mono();
    return {
      traceId: hex(a.traceId || a.parent?.traceId, 32) || randHex(16), spanId: hex(a.spanId, 16) || randHex(8),
      parentSpanId: hex(a.parentSpanId || a.parent?.spanId, 16), name: S(name, 256, "span"),
      kind: Number.isInteger(a.kind) ? a.kind : 1, sw, sm, startTimeUnixNano: toUnixNanoString(sw),
      attributes: encodeClientAttributes(a.attributes), events: [], links: Array.isArray(a.links) ? a.links.slice(0, 16) : [], ended: false,
    };
  };

  const endSpan = (h, status) => (!h || h.ended ? false : ((h.ended = true), pushS({ ...h, endTimeUnixNano: toUnixNanoString(h.sw, Math.max(0, mono() - h.sm)), status })));

  const onVis = () => { if (!disposed && doc?.visibilityState == "hidden") void flush({ keepalive: true }); };
  doc?.addEventListener?.("visibilitychange", onVis);
  let tm = o.flushIntervalMs > 0 ? setInterval(() => { if (!disposed) void flush(); }, o.flushIntervalMs) : 0;
  tm?.unref?.();

  return {
    startSpan, endSpan, flush,
    recordSpan: (s) => (s && typeof s == "object" ? pushS(s) : false),
    addSpanEvent(h, n, a) { if (h && !h.ended && h.events.length < 32) h.events.push({ timeUnixNano: toUnixNanoString(now()), name: S(n, 128, "event"), attributes: encodeClientAttributes(a) }); },
    withSpan(name, a, fn) {
      const h = startSpan(name, a);
      try {
        const r = fn(h);
        if (r?.then) return r.then((v) => (endSpan(h, { code: 1 }), v), (e) => { endSpan(h, { code: 2, message: e?.message || "error" }); throw e; });
        endSpan(h, { code: 1 }); return r;
      } catch (e) { endSpan(h, { code: 2, message: e?.message || "error" }); throw e; }
    },
    recordLog(level, msg, attrs, ctx) {
      const lvl = S(level, 16, "INFO").toUpperCase(), ts = toUnixNanoString(now());
      const tid = hex(ctx?.traceId, 32), sid = hex(ctx?.spanId, 16);
      return rings.l.push({
        timeUnixNano: ts, observedTimeUnixNano: ts, severityNumber: SEVERITY[lvl] ?? 9, severityText: lvl,
        body: { stringValue: S(msg) }, attributes: encodeClientAttributes(attrs), ...(tid && { traceId: tid }), ...(sid && { spanId: sid }),
      }) ? true : (st.droppedLogs++, false);
    },
    async checkStatus() {
      try { const r = await fx(o.statusUrl || (base ? `${base}/status` : "/api/otlp/status"), { method: "GET", cache: "no-store" }); return { accepting: !!(r.ok && (await r.json())?.accepting === true) }; }
      catch { return { accepting: false }; }
    },
    stats: () => ({ ...st, queuedSpans: rings.s.size(), queuedLogs: rings.l.size() }),
    dispose() { disposed = true; if (tm) { clearInterval(tm); tm = 0; } doc?.removeEventListener?.("visibilitychange", onVis); },
  };
}
