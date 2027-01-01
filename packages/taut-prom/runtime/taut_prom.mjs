// taut-prom — Zero-dependency Prometheus 0.0.4 & OpenMetrics 1.0 text exposition
// runtime for `Std.Metrics` snapshots and pull-based `PoolStats` / `CacheStats`.

export const CONTENT_TYPE_OPENMETRICS = "application/openmetrics-text; version=1.0.0; charset=utf-8";
export const CONTENT_TYPE_PROMETHEUS = "text/plain; version=0.0.4; charset=utf-8";

const SECRET_REDACTED = "Secret(<redacted>)";

const isSecretWrapper = (v) => v !== null && typeof v === "object" && (Object.hasOwn(v, "_tautSecret") || Object.hasOwn(v, "_secret"));

function unwrapSecret(v) {
  if (v !== null && typeof v === "object") {
    if (Object.hasOwn(v, "_secret")) return String(v._secret ?? "");
    if (Object.hasOwn(v, "_tautSecret") && Object.hasOwn(v, "value")) return String(v.value ?? "");
  }
  return typeof v === "string" ? v : "";
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (i < a.length ? a.charCodeAt(i) : 0) ^ (i < b.length ? b.charCodeAt(i) : 0);
  }
  return diff === 0;
}

export function sanitizeMetricName(raw, suffix = "") {
  const s = String(raw ?? "").trim();
  if (!s) return suffix ? `taut_unnamed_metric${suffix}` : "taut_unnamed_metric";
  let out = s.replace(/[^a-zA-Z0-9_:]/g, "_");
  if (!/^[a-zA-Z_:]/.test(out)) out = "_" + out;
  return suffix && !out.endsWith(suffix) ? out + suffix : out;
}

export function sanitizeLabelName(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "label";
  if (s === "__overflow") return "taut_cardinality_overflow";
  let out = s.replace(/[^a-zA-Z0-9_]/g, "_");
  if (!/^[a-zA-Z_]/.test(out)) out = "_" + out;
  while (out.startsWith("__")) out = "taut_" + out.slice(2);
  return out || "label";
}

export function escapeLabelValue(raw, maxLen = 256) {
  const s = isSecretWrapper(raw) ? SECRET_REDACTED : String(raw ?? "");
  const capped = maxLen > 0 && s.length > maxLen ? s.slice(0, maxLen) : s;
  return capped.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "");
}

export const escapeHelpText = (raw) =>
  String(raw ?? "").replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\r/g, "");

export function formatPromNumber(v) {
  if (typeof v === "bigint") return v.toString();
  const n = Number(v);
  if (Number.isNaN(n)) return "NaN";
  if (n === Infinity) return "+Inf";
  if (n === -Infinity) return "-Inf";
  return n === 0 ? "0" : String(n);
}

const decodePctPart = (s) =>
  s.includes("%") ? s.replace(/%5F/gi, "_").replace(/%7C/gi, "|").replace(/%3D/gi, "=").replace(/%2C/gi, ",").replace(/%25/g, "%") : s;

export function decodeServiceLabelKey(encodedKey) {
  if (!encodedKey || typeof encodedKey !== "string") return [];
  const pairs = [];
  for (const part of encodedKey.split(",")) {
    const eq = part.indexOf("=");
    if (eq > 0) pairs.push([decodePctPart(part.slice(0, eq)), decodePctPart(part.slice(eq + 1))]);
  }
  return pairs;
}

function normalizeLabelPairs(labels, maxLabelLen = 128) {
  const out = [];
  if (typeof labels === "string") {
    for (const [k, v] of decodeServiceLabelKey(labels)) out.push([sanitizeLabelName(k), escapeLabelValue(v, maxLabelLen)]);
  } else if (Array.isArray(labels)) {
    for (const item of labels) {
      if (Array.isArray(item) && item.length >= 2) out.push([sanitizeLabelName(item[0]), escapeLabelValue(item[1], maxLabelLen)]);
      else if (item && typeof item === "object" && ("key" in item || "_0" in item)) {
        out.push([sanitizeLabelName(item.key ?? item._0), escapeLabelValue(Object.hasOwn(item, "value") ? item.value : item._1, maxLabelLen)]);
      }
    }
  } else if (labels && typeof labels === "object") {
    for (const [k, v] of Object.entries(labels)) if (v !== undefined) out.push([sanitizeLabelName(k), escapeLabelValue(v, maxLabelLen)]);
  }
  out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const dedup = [];
  for (const pair of out) {
    if (dedup.length > 0 && dedup[dedup.length - 1][0] === pair[0]) dedup[dedup.length - 1] = pair;
    else dedup.push(pair);
  }
  return dedup;
}

function formatLabelsBlock(pairs, extraPair = null) {
  const list = extraPair ? [...pairs.filter(([k]) => k !== extraPair[0]), extraPair] : pairs;
  return list.length === 0 ? "" : `{${list.map(([k, v]) => `${k}="${v}"`).join(",")}}`;
}

const splitServiceMetricKey = (fullKey) => {
  const sep = fullKey.indexOf("|");
  return sep < 0 ? { name: fullKey, labels: "" } : { name: fullKey.slice(0, sep), labels: fullKey.slice(sep + 1) };
};

export function selectExpositionFormat(acceptHeader, defaultFormat = "openmetrics") {
  const acc = String(acceptHeader ?? "").toLowerCase();
  if (acc.includes("application/openmetrics-text")) return "openmetrics";
  if (acc.includes("text/plain")) return "prometheus";
  return defaultFormat === "prometheus" ? "prometheus" : "openmetrics";
}

function collectStatSeries(labelKey, labelVal, stats, gaugeFields, counterFields) {
  if (!stats || typeof stats !== "object") return { counters: [], gauges: [] };
  const labels = { [labelKey]: String(labelVal || "default") };
  const pick = (keys) => { for (const k of keys) if (stats[k] !== undefined) return stats[k]; };
  const gauges = [];
  const counters = [];
  for (const [name, ...keys] of gaugeFields) {
    const val = pick(keys);
    if (typeof val === "number" && Number.isFinite(val)) gauges.push({ name, labels, value: val });
  }
  for (const [name, ...keys] of counterFields) {
    const val = pick(keys);
    if (typeof val === "number" && Number.isFinite(val) && val >= 0) counters.push({ name, labels, value: val });
  }
  return { counters, gauges };
}

export const collectPoolStats = (poolName, stats) => collectStatSeries(
  "pool", poolName, stats,
  [["taut_pool_idle", "idle"], ["taut_pool_leased", "leased"], ["taut_pool_opening", "opening"], ["taut_pool_draining", "draining"], ["taut_pool_quarantined", "quarantined"], ["taut_pool_capacity", "capacity"], ["taut_pool_waiters", "waiters"]],
  [["taut_pool_acquires_total", "acquiresTotal", "acquires_total"], ["taut_pool_timeouts_total", "timeoutsTotal", "timeouts_total"], ["taut_pool_quarantines_total", "quarantinesTotal", "quarantines_total"]],
);

export const collectCacheStats = (cacheName, stats) => collectStatSeries(
  "cache", cacheName, stats,
  [["taut_cache_entries", "entries"], ["taut_cache_inflight", "inflight"], ["taut_cache_negative_entries", "negativeEntries", "negative_entries"], ["taut_cache_capacity", "capacity"]],
  [["taut_cache_hits_total", "hitsTotal", "hits_total", "hits"], ["taut_cache_misses_total", "missesTotal", "misses_total", "misses"], ["taut_cache_evictions_total", "evictionsTotal", "evictions_total", "evictions"], ["taut_cache_errors_total", "errorsTotal", "errors_total", "errors"]],
);

function normalizeSnapshotInputs(snapshot, opts = {}) {
  const counterFamilies = new Map();
  const gaugeFamilies = new Map();
  const histFamilies = new Map();
  const familyRegistry = new Map();
  const sampleOwners = new Map();
  const collisionPolicy = opts.onCollision === "merge" ? "merge" : "error";

  const registerMetricName = (kind, rawName, familyName, ownedSampleNames) => {
    const rawKey = String(rawName ?? "").trim();
    const existing = familyRegistry.get(familyName);
    if (existing) {
      if (existing.kind !== kind) throw new Error(`MetricNameCollision: metric "${rawKey}" (${kind}) collides with existing ${existing.kind} family "${familyName}"`);
      if (!existing.rawNames.has(rawKey)) {
        if (collisionPolicy === "error") throw new Error(`MetricNameCollision: distinct metrics "${existing.rawNames.values().next().value}" and "${rawKey}" both normalize to "${familyName}"`);
        existing.rawNames.add(rawKey);
      }
    } else familyRegistry.set(familyName, { kind, rawNames: new Set([rawKey]) });

    for (const sName of ownedSampleNames) {
      const owner = sampleOwners.get(sName);
      if (owner && (owner.familyName !== familyName || owner.kind !== kind)) {
        throw new Error(`MetricNameCollision: sample name "${sName}" from ${kind} "${rawKey}" collides with ${owner.kind} family "${owner.familyName}"`);
      }
      sampleOwners.set(sName, { familyName, kind });
    }
  };

  const addCounter = (rawName, labels, value) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return;
    const baseName = sanitizeMetricName(rawName);
    const totalName = baseName.endsWith("_total") ? baseName : `${baseName}_total`;
    const familyName = opts.format === "openmetrics" ? totalName.slice(0, -6) : totalName;
    registerMetricName("counter", rawName, familyName, [familyName, totalName]);
    if (!counterFamilies.has(familyName)) counterFamilies.set(familyName, { totalName, samples: [] });
    counterFamilies.get(familyName).samples.push({ labels, value: n });
  };

  const addGauge = (rawName, labels, value) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return;
    const name = sanitizeMetricName(rawName);
    registerMetricName("gauge", rawName, name, [name]);
    if (!gaugeFamilies.has(name)) gaugeFamilies.set(name, []);
    gaugeFamilies.get(name).push({ labels, value: n });
  };

  const addHistogram = (rawName, labels, h) => {
    if (!h || typeof h !== "object") return;
    const name = sanitizeMetricName(rawName);
    registerMetricName("histogram", rawName, name, [name, `${name}_bucket`, `${name}_sum`, `${name}_count`]);
    const bounds = (Array.isArray(h.bounds) || ArrayBuffer.isView(h.bounds) ? Array.from(h.bounds, Number) : []).filter(Number.isFinite).sort((a, b) => a - b);
    const rawCounts = Array.isArray(h.counts) || ArrayBuffer.isView(h.counts) ? Array.from(h.counts, Number) : [];
    const isCum = Boolean(h.cumulative);
    const cumCounts = [];
    let running = 0;
    for (let i = 0; i < bounds.length; i++) {
      const c = i < rawCounts.length && Number.isFinite(rawCounts[i]) && rawCounts[i] >= 0 ? rawCounts[i] : 0;
      running = isCum ? Math.max(running, c) : running + c;
      cumCounts.push(running);
    }
    const infExtra = bounds.length < rawCounts.length && Number.isFinite(rawCounts[bounds.length]) && rawCounts[bounds.length] >= 0 ? rawCounts[bounds.length] : 0;
    const count = Number.isFinite(h.count) ? Math.max(running, Number(h.count)) : isCum ? Math.max(running, infExtra) : running + infExtra;
    if (!histFamilies.has(name)) histFamilies.set(name, []);
    histFamilies.get(name).push({ labels, bounds, cumCounts, count, sum: Number.isFinite(h.sum) ? Number(h.sum) : 0 });
  };

  const ingest = (src, fn) => {
    if (Array.isArray(src)) for (const s of src) fn(s.name, s.labels, s.value ?? s);
    else if (src && typeof src === "object") {
      for (const [k, v] of Object.entries(src)) {
        const { name, labels } = splitServiceMetricKey(k);
        fn(name, labels, v);
      }
    }
  };

  if (snapshot && typeof snapshot === "object") {
    ingest(snapshot.counters, addCounter);
    ingest(snapshot.gauges, addGauge);
    ingest(snapshot.histograms, addHistogram);
    if (opts.includeCollectorStats !== false && snapshot.stats && typeof snapshot.stats === "object") {
      for (const [mName, field] of [
        ["taut_metrics_exported_total", "exported_count"],
        ["taut_metrics_dropped_total", "dropped_count"],
        ["taut_metrics_cardinality_overflow_total", "cardinality_overflow_count"],
      ]) {
        if (typeof snapshot.stats[field] === "number") addCounter(mName, null, snapshot.stats[field]);
      }
    }
  }

  for (const [src, collector] of [[opts.pools, collectPoolStats], [opts.caches, collectCacheStats]]) {
    if (!src || typeof src !== "object") continue;
    for (const [name, stats] of Object.entries(src)) {
      const col = collector(name, stats);
      for (const c of col.counters) addCounter(c.name, c.labels, c.value);
      for (const g of col.gauges) addGauge(g.name, g.labels, g.value);
    }
  }
  return { counterFamilies, gaugeFamilies, histFamilies };
}

export function renderPrometheusText(snapshot, opts = {}) {
  const format = opts.format === "prometheus" ? "prometheus" : "openmetrics";
  const maxLabelLen = Math.max(1, Math.min(256, Math.trunc(opts.maxLabelLen ?? 128)));
  const helpMap = opts.help && typeof opts.help === "object" ? opts.help : {};
  const collisionPolicy = opts.onCollision === "merge" ? "merge" : "error";
  const { counterFamilies, gaugeFamilies, histFamilies } = normalizeSnapshotInputs(snapshot, { ...opts, format });
  const lines = [];

  for (const familyName of [...counterFamilies.keys()].sort()) {
    const fam = counterFamilies.get(familyName);
    lines.push(`# HELP ${familyName} ${escapeHelpText(helpMap[familyName] ?? helpMap[fam.totalName] ?? `Counter ${familyName}`)}`, `# TYPE ${familyName} counter`);
    const bySeries = new Map();
    for (const s of fam.samples) {
      const lbl = formatLabelsBlock(normalizeLabelPairs(s.labels, maxLabelLen));
      if (bySeries.has(lbl)) {
        if (collisionPolicy === "error") throw new Error(`MetricSeriesCollision: duplicate counter series "${fam.totalName}${lbl}"`);
        bySeries.set(lbl, bySeries.get(lbl) + s.value);
      } else bySeries.set(lbl, s.value);
    }
    for (const lbl of [...bySeries.keys()].sort()) lines.push(`${fam.totalName}${lbl} ${formatPromNumber(bySeries.get(lbl))}`);
  }

  for (const name of [...gaugeFamilies.keys()].sort()) {
    lines.push(`# HELP ${name} ${escapeHelpText(helpMap[name] ?? `Gauge ${name}`)}`, `# TYPE ${name} gauge`);
    const bySeries = new Map();
    for (const s of gaugeFamilies.get(name)) {
      const lbl = formatLabelsBlock(normalizeLabelPairs(s.labels, maxLabelLen));
      if (bySeries.has(lbl) && collisionPolicy === "error") throw new Error(`MetricSeriesCollision: duplicate gauge series "${name}${lbl}"`);
      bySeries.set(lbl, s.value);
    }
    for (const lbl of [...bySeries.keys()].sort()) lines.push(`${name}${lbl} ${formatPromNumber(bySeries.get(lbl))}`);
  }

  for (const name of [...histFamilies.keys()].sort()) {
    lines.push(`# HELP ${name} ${escapeHelpText(helpMap[name] ?? `Histogram ${name}`)}`, `# TYPE ${name} histogram`);
    const bySeries = new Map();
    for (const s of histFamilies.get(name)) {
      const pairs = normalizeLabelPairs(s.labels, maxLabelLen);
      const lbl = formatLabelsBlock(pairs);
      if (bySeries.has(lbl)) {
        if (collisionPolicy === "error") throw new Error(`MetricSeriesCollision: duplicate histogram series "${name}${lbl}"`);
        const prev = bySeries.get(lbl);
        if (prev.bounds.length !== s.bounds.length || prev.bounds.some((b, idx) => b !== s.bounds[idx])) {
          throw new Error(`MetricSeriesCollision: incompatible histogram bounds for "${name}${lbl}"`);
        }
        prev.cumCounts = prev.cumCounts.map((c, idx) => c + s.cumCounts[idx]);
        prev.count += s.count;
        prev.sum += s.sum;
      } else bySeries.set(lbl, { pairs, bounds: s.bounds, cumCounts: [...s.cumCounts], count: s.count, sum: s.sum });
    }
    for (const lbl of [...bySeries.keys()].sort()) {
      const s = bySeries.get(lbl);
      for (let i = 0; i < s.bounds.length; i++) {
        lines.push(`${name}_bucket${formatLabelsBlock(s.pairs, ["le", formatPromNumber(s.bounds[i])])} ${formatPromNumber(s.cumCounts[i])}`);
      }
      lines.push(
        `${name}_bucket${formatLabelsBlock(s.pairs, ["le", "+Inf"])} ${formatPromNumber(s.count)}`,
        `${name}_sum${formatLabelsBlock(s.pairs)} ${formatPromNumber(s.sum)}`,
        `${name}_count${formatLabelsBlock(s.pairs)} ${formatPromNumber(s.count)}`,
      );
    }
  }

  if (format === "openmetrics" && opts.includeEof !== false) lines.push("# EOF");
  return lines.join("\n") + "\n";
}

export function parsePrometheusText(text) {
  const families = {};
  const samples = [];
  let hasEof = false;
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (line === "# EOF") { hasEof = true; continue; }
    if (line.startsWith("# HELP ") || line.startsWith("# TYPE ")) {
      const field = line[2] === "H" ? "help" : "type";
      const rest = line.slice(7);
      const sp = rest.indexOf(" ");
      if (sp > 0) families[rest.slice(0, sp)] = { ...(families[rest.slice(0, sp)] ?? {}), [field]: rest.slice(sp + 1) };
      continue;
    }
    if (line.startsWith("#")) continue;

    let idx = 0;
    while (idx < line.length && line[idx] !== "{" && line[idx] !== " " && line[idx] !== "\t") idx++;
    const name = line.slice(0, idx);
    const labels = {};
    if (line[idx] === "{") {
      idx++;
      while (idx < line.length && line[idx] !== "}") {
        while (idx < line.length && (line[idx] === "," || line[idx] === " ")) idx++;
        if (line[idx] === "}") break;
        const kStart = idx;
        while (idx < line.length && line[idx] !== "=" && line[idx] !== "}") idx++;
        const key = line.slice(kStart, idx).trim();
        if (line[idx++] !== "=" || line[idx++] !== '"') break;
        let val = "";
        while (idx < line.length && line[idx] !== '"') {
          if (line[idx] === "\\" && idx + 1 < line.length) {
            const nxt = line[++idx];
            val += nxt === "n" ? "\n" : nxt;
          } else val += line[idx];
          idx++;
        }
        if (line[idx] === '"') idx++;
        labels[key] = val;
      }
      if (line[idx] === "}") idx++;
    }
    const rawVal = line.slice(idx).trim().split(/\s+/)[0] ?? "";
    const value = rawVal === "+Inf" ? Infinity : rawVal === "-Inf" ? -Infinity : rawVal === "NaN" ? NaN : Number(rawVal);
    samples.push({ name, labels, value, rawValue: rawVal });
  }
  return { families, samples, hasEof };
}

export function authorizeScrapeRequest(req, opts = {}, meta = {}) {
  const path = String(opts.path || "/metrics");
  const method = String(req?.method || "GET").toUpperCase();
  const localPort = meta && Number.isInteger(meta.localPort) ? meta.localPort : 0;
  let reqPath;
  try { reqPath = new URL(req.url, "http://127.0.0.1").pathname; }
  catch { return { allowed: false, status: 400, reason: "InvalidRequestUrl" }; }

  if (reqPath !== path) return { allowed: false, status: 404, reason: "NotFound" };
  if (method !== "GET" && method !== "HEAD") return { allowed: false, status: 405, reason: "MethodNotAllowed", headers: { allow: "GET, HEAD" } };

  const expectedToken = opts.bearerToken != null ? unwrapSecret(opts.bearerToken) : "";
  const separatePortOnly = Boolean(opts.separatePortOnly);
  if (!expectedToken && !separatePortOnly && opts.allowPublicUnauthenticated !== true) {
    return { allowed: false, status: 403, reason: "MetricsEndpointDisabledByDefault" };
  }
  if (separatePortOnly) {
    const allowedPort = Number(opts.scrapePort);
    if (!Number.isInteger(allowedPort) || allowedPort < 1 || allowedPort > 65535 || localPort < 1 || localPort > 65535 || localPort !== allowedPort) {
      return { allowed: false, status: 403, reason: "WrongScrapePort" };
    }
  }
  if (expectedToken) {
    const auth = req.headers?.get?.("authorization") ?? "";
    if (!auth.startsWith("Bearer ")) {
      return { allowed: false, status: 401, reason: "MissingBearerToken", headers: { "www-authenticate": 'Bearer realm="metrics"' } };
    }
    if (!timingSafeEqualStr(auth.slice(7).trim(), expectedToken)) {
      return { allowed: false, status: 401, reason: "InvalidBearerToken", headers: { "www-authenticate": 'Bearer realm="metrics"' } };
    }
  }
  return { allowed: true, status: 200, reason: "Allowed" };
}

export function createPromRegistry(opts = {}) {
  let metricsSource = typeof opts.metricsSource === "function" ? opts.metricsSource : null;
  const poolScrapers = new Map();
  const cacheScrapers = new Map();
  const helpMap = { ...(opts.help ?? {}) };

  const collectMap = (map) => {
    const out = {};
    for (const [k, fn] of map) { try { out[k] = fn(); } catch {} }
    return out;
  };

  return {
    setMetricsSource: (fn) => { metricsSource = typeof fn === "function" ? fn : null; },
    registerPoolScraper: (name, fn) => { if (typeof fn === "function") poolScrapers.set(String(name), fn); },
    registerCacheScraper: (name, fn) => { if (typeof fn === "function") cacheScrapers.set(String(name), fn); },
    setHelp: (metricName, description) => { helpMap[String(metricName)] = String(description); },
    render: (renderOpts = {}) => renderPrometheusText(metricsSource ? metricsSource() : {}, {
      ...opts, ...renderOpts,
      pools: collectMap(poolScrapers),
      caches: collectMap(cacheScrapers),
      help: { ...helpMap, ...(renderOpts.help ?? {}) },
    }),
  };
}

export function createPromHandler(registryOrSnapshotFn, opts = {}) {
  const renderFn = typeof registryOrSnapshotFn?.render === "function"
    ? (fmt) => registryOrSnapshotFn.render({ format: fmt })
    : typeof registryOrSnapshotFn === "function"
    ? (fmt) => renderPrometheusText(registryOrSnapshotFn(), { ...opts, format: fmt })
    : (fmt) => renderPrometheusText(registryOrSnapshotFn ?? {}, { ...opts, format: fmt });

  return function handleMetricsRequest(req, meta = {}) {
    const auth = authorizeScrapeRequest(req, opts, meta);
    if (!auth.allowed) {
      return new Response(`${auth.reason}\n`, {
        status: auth.status,
        headers: new Headers({ "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...(auth.headers ?? {}) }),
      });
    }
    const fmt = selectExpositionFormat(req.headers?.get?.("accept"), opts.defaultFormat || "openmetrics");
    let body;
    try { body = renderFn(fmt); }
    catch (err) {
      return new Response(`${err?.message ?? "MetricsRenderError"}\n`, {
        status: 500,
        headers: new Headers({ "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }),
      });
    }
    const headers = new Headers({
      "content-type": fmt === "openmetrics" ? CONTENT_TYPE_OPENMETRICS : CONTENT_TYPE_PROMETHEUS,
      "cache-control": "no-store",
    });
    return new Response(String(req.method || "GET").toUpperCase() === "HEAD" ? null : body, { status: 200, headers });
  };
}
