// taut-prom — Zero-dependency Prometheus 0.0.4 & OpenMetrics 1.0 text exposition
// runtime for `Std.Metrics` snapshots and pull-based `PoolStats` / `CacheStats`.
// Secure by default: NEVER exposes `/metrics` publicly without explicit opt-in.

export const CONTENT_TYPE_OPENMETRICS = "application/openmetrics-text; version=1.0.0; charset=utf-8";
export const CONTENT_TYPE_PROMETHEUS = "text/plain; version=0.0.4; charset=utf-8";

const SECRET_REDACTED = "Secret(<redacted>)";
const METRIC_START_RE = /^[a-zA-Z_:]/;
const LABEL_START_RE = /^[a-zA-Z_]/;

function isSecretWrapper(v) {
  return v !== null && typeof v === "object" && (Object.hasOwn(v, "_tautSecret") || Object.hasOwn(v, "_secret"));
}

function unwrapSecret(v) {
  if (v !== null && typeof v === "object") {
    if (Object.hasOwn(v, "_secret")) return String(v._secret ?? "");
    if (Object.hasOwn(v, "_tautSecret") && Object.hasOwn(v, "value")) return String(v.value ?? "");
  }
  return typeof v === "string" ? v : "";
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

/**
 * Sanitizes a raw metric name to match Prometheus/OpenMetrics `[a-zA-Z_:][a-zA-Z0-9_:]*`.
 * Optionally appends `suffix` (e.g. `"_total"` for counters) when absent.
 */
export function sanitizeMetricName(raw, suffix = "") {
  const s = String(raw ?? "").trim();
  if (!s) return suffix ? `taut_unnamed_metric${suffix}` : "taut_unnamed_metric";
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const code = s.charCodeAt(i);
    const isAlpha = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    const isDigit = code >= 48 && code <= 57;
    if (isAlpha || isDigit || ch === "_" || ch === ":") {
      out += ch;
    } else {
      out += "_";
    }
  }
  if (!METRIC_START_RE.test(out)) {
    out = "_" + out;
  }
  if (suffix && !out.endsWith(suffix)) {
    out += suffix;
  }
  return out;
}

/**
 * Sanitizes a label name to match `[a-zA-Z_][a-zA-Z0-9_]*` and avoids reserved `__*`
 * Prometheus internal label names.
 */
export function sanitizeLabelName(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "label";
  if (s === "__overflow") return "taut_cardinality_overflow";
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const code = s.charCodeAt(i);
    const isAlpha = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    const isDigit = code >= 48 && code <= 57;
    out += isAlpha || isDigit || ch === "_" ? ch : "_";
  }
  if (!LABEL_START_RE.test(out)) out = "_" + out;
  while (out.startsWith("__")) {
    out = "taut_" + out.slice(2);
  }
  return out || "label";
}

/**
 * Escapes a Prometheus / OpenMetrics label value (`\` -> `\\`, `"` -> `\"`, `\n` -> `\n`).
 * Automatically redacts Taut `Secret` wrappers and enforces `maxLen`.
 */
export function escapeLabelValue(raw, maxLen = 256) {
  const s = isSecretWrapper(raw) ? SECRET_REDACTED : String(raw ?? "");
  const capped = maxLen > 0 && s.length > maxLen ? s.slice(0, maxLen) : s;
  let out = "";
  for (let i = 0; i < capped.length; i++) {
    const ch = capped[i];
    if (ch === "\\") out += "\\\\";
    else if (ch === "\"") out += "\\\"";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "";
    else out += ch;
  }
  return out;
}

/**
 * Escapes a `# HELP` description string (`\` -> `\\`, `\n` -> `\n`).
 */
export function escapeHelpText(raw) {
  const s = String(raw ?? "");
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\") out += "\\\\";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "";
    else out += ch;
  }
  return out;
}

/**
 * Formats a numeric sample value according to Prometheus/OpenMetrics text format.
 */
export function formatPromNumber(v) {
  if (typeof v === "bigint") return v.toString();
  const n = Number(v);
  if (Number.isNaN(n)) return "NaN";
  if (n === Infinity) return "+Inf";
  if (n === -Infinity) return "-Inf";
  if (Object.is(n, -0) || n === 0) return "0";
  return String(n);
}

function decodePctPart(s) {
  if (!s.includes("%")) return s;
  return s
    .replace(/%5F/gi, "_")
    .replace(/%7C/gi, "|")
    .replace(/%3D/gi, "=")
    .replace(/%2C/gi, ",")
    .replace(/%25/g, "%");
}

/**
 * Decodes `_taut_services.mjs` canonical label keys (`k1=v1,k2=v2`) back into
 * sorted `[key, value]` pairs.
 */
export function decodeServiceLabelKey(encodedKey) {
  if (!encodedKey || typeof encodedKey !== "string") return [];
  const pairs = [];
  for (const part of encodedKey.split(",")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const k = decodePctPart(part.slice(0, eq));
    const v = decodePctPart(part.slice(eq + 1));
    if (k) pairs.push([k, v]);
  }
  return pairs;
}

function normalizeLabelPairs(labels, maxLabelLen = 128) {
  const out = [];
  if (!labels) return out;
  if (typeof labels === "string") {
    for (const [k, v] of decodeServiceLabelKey(labels)) {
      out.push([sanitizeLabelName(k), escapeLabelValue(v, maxLabelLen)]);
    }
  } else if (Array.isArray(labels)) {
    for (const item of labels) {
      if (!item) continue;
      if (Array.isArray(item) && item.length >= 2) {
        out.push([sanitizeLabelName(item[0]), escapeLabelValue(item[1], maxLabelLen)]);
      } else if (typeof item === "object" && ("key" in item || "_0" in item)) {
        const k = item.key ?? item._0;
        const v = Object.hasOwn(item, "value") ? item.value : item._1;
        out.push([sanitizeLabelName(k), escapeLabelValue(v, maxLabelLen)]);
      }
    }
  } else if (typeof labels === "object") {
    for (const [k, v] of Object.entries(labels)) {
      if (v === undefined) continue;
      out.push([sanitizeLabelName(k), escapeLabelValue(v, maxLabelLen)]);
    }
  }
  out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  // Deduplicate identical label keys (keep last deterministically).
  const dedup = [];
  for (const pair of out) {
    if (dedup.length > 0 && dedup[dedup.length - 1][0] === pair[0]) {
      dedup[dedup.length - 1] = pair;
    } else {
      dedup.push(pair);
    }
  }
  return dedup;
}

function formatLabelsBlock(pairs, extraPair = null) {
  const list = extraPair ? [...pairs.filter(([k]) => k !== extraPair[0]), extraPair] : pairs;
  if (list.length === 0) return "";
  return "{" + list.map(([k, v]) => `${k}="${v}"`).join(",") + "}";
}

function splitServiceMetricKey(fullKey) {
  const sep = fullKey.indexOf("|");
  if (sep < 0) return { name: fullKey, labels: "" };
  return { name: fullKey.slice(0, sep), labels: fullKey.slice(sep + 1) };
}

/**
 * Negotiates exposition format from an HTTP `Accept` header.
 */
export function selectExpositionFormat(acceptHeader, defaultFormat = "openmetrics") {
  const acc = String(acceptHeader ?? "").toLowerCase();
  if (acc.includes("application/openmetrics-text")) return "openmetrics";
  if (acc.includes("text/plain")) return "prometheus";
  return defaultFormat === "prometheus" ? "prometheus" : "openmetrics";
}

/**
 * Converts a pull-based `Std.Pool` stats snapshot into Prometheus/OpenMetrics series.
 */
export function collectPoolStats(poolName, stats) {
  if (!stats || typeof stats !== "object") return { counters: [], gauges: [] };
  const labels = { pool: String(poolName || "default") };
  const gauges = [];
  const counters = [];
  const pushG = (name, val) => {
    if (typeof val === "number" && Number.isFinite(val)) gauges.push({ name, labels, value: val });
  };
  const pushC = (name, val) => {
    if (typeof val === "number" && Number.isFinite(val) && val >= 0) counters.push({ name, labels, value: val });
  };
  pushG("taut_pool_idle", stats.idle);
  pushG("taut_pool_leased", stats.leased);
  pushG("taut_pool_opening", stats.opening);
  pushG("taut_pool_draining", stats.draining);
  pushG("taut_pool_quarantined", stats.quarantined);
  pushG("taut_pool_capacity", stats.capacity);
  pushG("taut_pool_waiters", stats.waiters);
  pushC("taut_pool_acquires_total", stats.acquiresTotal ?? stats.acquires_total);
  pushC("taut_pool_timeouts_total", stats.timeoutsTotal ?? stats.timeouts_total);
  pushC("taut_pool_quarantines_total", stats.quarantinesTotal ?? stats.quarantines_total);
  return { counters, gauges };
}

/**
 * Converts a pull-based `Std.Cache` stats snapshot into Prometheus/OpenMetrics series.
 */
export function collectCacheStats(cacheName, stats) {
  if (!stats || typeof stats !== "object") return { counters: [], gauges: [] };
  const labels = { cache: String(cacheName || "default") };
  const gauges = [];
  const counters = [];
  const pushG = (name, val) => {
    if (typeof val === "number" && Number.isFinite(val)) gauges.push({ name, labels, value: val });
  };
  const pushC = (name, val) => {
    if (typeof val === "number" && Number.isFinite(val) && val >= 0) counters.push({ name, labels, value: val });
  };
  pushG("taut_cache_entries", stats.entries);
  pushG("taut_cache_inflight", stats.inflight);
  pushG("taut_cache_negative_entries", stats.negativeEntries ?? stats.negative_entries);
  pushG("taut_cache_capacity", stats.capacity);
  pushC("taut_cache_hits_total", stats.hitsTotal ?? stats.hits_total ?? stats.hits);
  pushC("taut_cache_misses_total", stats.missesTotal ?? stats.misses_total ?? stats.misses);
  pushC("taut_cache_evictions_total", stats.evictionsTotal ?? stats.evictions_total ?? stats.evictions);
  pushC("taut_cache_errors_total", stats.errorsTotal ?? stats.errors_total ?? stats.errors);
  return { counters, gauges };
}

function normalizeSnapshotInputs(snapshot, opts = {}) {
  const counterFamilies = new Map();
  const gaugeFamilies = new Map();
  const histFamilies = new Map();
  const familyRegistry = new Map(); // familyName -> { kind, rawNames: Set<string> }
  const sampleOwners = new Map(); // sampleName -> { familyName, kind }
  const collisionPolicy = opts.onCollision === "merge" ? "merge" : "error";

  const registerMetricName = (kind, rawName, familyName, ownedSampleNames) => {
    const rawKey = String(rawName ?? "").trim();
    const existing = familyRegistry.get(familyName);
    if (existing) {
      if (existing.kind !== kind) {
        throw new Error(
          `MetricNameCollision: metric "${rawKey}" (${kind}) collides with existing ${existing.kind} family "${familyName}"`,
        );
      }
      if (!existing.rawNames.has(rawKey)) {
        if (collisionPolicy === "error") {
          const prevRaw = existing.rawNames.values().next().value;
          throw new Error(
            `MetricNameCollision: distinct metrics "${prevRaw}" and "${rawKey}" both normalize to "${familyName}"`,
          );
        }
        existing.rawNames.add(rawKey);
      }
    } else {
      familyRegistry.set(familyName, { kind, rawNames: new Set([rawKey]) });
    }
    for (const sName of ownedSampleNames) {
      const owner = sampleOwners.get(sName);
      if (owner && (owner.familyName !== familyName || owner.kind !== kind)) {
        throw new Error(
          `MetricNameCollision: sample name "${sName}" from ${kind} "${rawKey}" collides with ${owner.kind} family "${owner.familyName}"`,
        );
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
    const rawBounds = Array.isArray(h.bounds) || ArrayBuffer.isView(h.bounds) ? Array.from(h.bounds, Number) : [];
    const bounds = rawBounds.filter(Number.isFinite).sort((a, b) => a - b);
    const rawCounts = Array.isArray(h.counts) || ArrayBuffer.isView(h.counts) ? Array.from(h.counts, Number) : [];
    const isCumulative = Boolean(h.cumulative);
    const cumCounts = [];
    let running = 0;
    for (let i = 0; i < bounds.length; i++) {
      const c = i < rawCounts.length && Number.isFinite(rawCounts[i]) && rawCounts[i] >= 0 ? rawCounts[i] : 0;
      if (isCumulative) {
        running = Math.max(running, c);
      } else {
        running += c;
      }
      cumCounts.push(running);
    }
    const infExtra = bounds.length < rawCounts.length && Number.isFinite(rawCounts[bounds.length]) && rawCounts[bounds.length] >= 0
      ? rawCounts[bounds.length]
      : 0;
    const totalCount = Number.isFinite(h.count)
      ? Math.max(running, Number(h.count))
      : isCumulative
        ? Math.max(running, infExtra)
        : running + infExtra;
    const sum = Number.isFinite(h.sum) ? Number(h.sum) : 0;
    if (!histFamilies.has(name)) histFamilies.set(name, []);
    histFamilies.get(name).push({ labels, bounds, cumCounts, count: totalCount, sum });
  };

  if (snapshot && typeof snapshot === "object") {
    if (Array.isArray(snapshot.counters)) {
      for (const s of snapshot.counters) addCounter(s.name, s.labels, s.value);
    } else if (snapshot.counters && typeof snapshot.counters === "object") {
      for (const [k, v] of Object.entries(snapshot.counters)) {
        const { name, labels } = splitServiceMetricKey(k);
        addCounter(name, labels, v);
      }
    }

    if (Array.isArray(snapshot.gauges)) {
      for (const s of snapshot.gauges) addGauge(s.name, s.labels, s.value);
    } else if (snapshot.gauges && typeof snapshot.gauges === "object") {
      for (const [k, v] of Object.entries(snapshot.gauges)) {
        const { name, labels } = splitServiceMetricKey(k);
        addGauge(name, labels, v);
      }
    }

    if (Array.isArray(snapshot.histograms)) {
      for (const s of snapshot.histograms) addHistogram(s.name, s.labels, s);
    } else if (snapshot.histograms && typeof snapshot.histograms === "object") {
      for (const [k, v] of Object.entries(snapshot.histograms)) {
        const { name, labels } = splitServiceMetricKey(k);
        addHistogram(name, labels, v);
      }
    }

    if (opts.includeCollectorStats !== false && snapshot.stats && typeof snapshot.stats === "object") {
      const st = snapshot.stats;
      if (typeof st.exported_count === "number") addCounter("taut_metrics_exported_total", null, st.exported_count);
      if (typeof st.dropped_count === "number") addCounter("taut_metrics_dropped_total", null, st.dropped_count);
      if (typeof st.cardinality_overflow_count === "number") {
        addCounter("taut_metrics_cardinality_overflow_total", null, st.cardinality_overflow_count);
      }
    }
  }

  if (opts.pools && typeof opts.pools === "object") {
    for (const [poolName, pStats] of Object.entries(opts.pools)) {
      const col = collectPoolStats(poolName, pStats);
      for (const c of col.counters) addCounter(c.name, c.labels, c.value);
      for (const g of col.gauges) addGauge(g.name, g.labels, g.value);
    }
  }

  if (opts.caches && typeof opts.caches === "object") {
    for (const [cacheName, cStats] of Object.entries(opts.caches)) {
      const col = collectCacheStats(cacheName, cStats);
      for (const c of col.counters) addCounter(c.name, c.labels, c.value);
      for (const g of col.gauges) addGauge(g.name, g.labels, g.value);
    }
  }

  return { counterFamilies, gaugeFamilies, histFamilies };
}

/**
 * Renders valid Prometheus 0.0.4 or OpenMetrics 1.0 text exposition format from
 * a `Std.Metrics` snapshot and optional `PoolStats` / `CacheStats`.
 */
export function renderPrometheusText(snapshot, opts = {}) {
  const format = opts.format === "prometheus" ? "prometheus" : "openmetrics";
  const maxLabelLen = Math.max(1, Math.min(256, Math.trunc(opts.maxLabelLen ?? 128)));
  const helpMap = opts.help && typeof opts.help === "object" ? opts.help : {};
  const collisionPolicy = opts.onCollision === "merge" ? "merge" : "error";
  const { counterFamilies, gaugeFamilies, histFamilies } = normalizeSnapshotInputs(snapshot, {
    ...opts,
    format,
  });

  const lines = [];

  for (const familyName of [...counterFamilies.keys()].sort()) {
    const fam = counterFamilies.get(familyName);
    const help = helpMap[familyName] ?? helpMap[fam.totalName] ?? `Counter ${familyName}`;
    lines.push(`# HELP ${familyName} ${escapeHelpText(help)}`);
    lines.push(`# TYPE ${familyName} counter`);
    const bySeries = new Map();
    for (const s of fam.samples) {
      const pairs = normalizeLabelPairs(s.labels, maxLabelLen);
      const lbl = formatLabelsBlock(pairs);
      if (bySeries.has(lbl)) {
        if (collisionPolicy === "error") {
          throw new Error(`MetricSeriesCollision: duplicate counter series "${fam.totalName}${lbl}"`);
        }
        bySeries.set(lbl, bySeries.get(lbl) + s.value);
      } else {
        bySeries.set(lbl, s.value);
      }
    }
    for (const lbl of [...bySeries.keys()].sort()) {
      lines.push(`${fam.totalName}${lbl} ${formatPromNumber(bySeries.get(lbl))}`);
    }
  }

  for (const name of [...gaugeFamilies.keys()].sort()) {
    const samples = gaugeFamilies.get(name);
    const help = helpMap[name] ?? `Gauge ${name}`;
    lines.push(`# HELP ${name} ${escapeHelpText(help)}`);
    lines.push(`# TYPE ${name} gauge`);
    const bySeries = new Map();
    for (const s of samples) {
      const pairs = normalizeLabelPairs(s.labels, maxLabelLen);
      const lbl = formatLabelsBlock(pairs);
      if (bySeries.has(lbl) && collisionPolicy === "error") {
        throw new Error(`MetricSeriesCollision: duplicate gauge series "${name}${lbl}"`);
      }
      bySeries.set(lbl, s.value);
    }
    for (const lbl of [...bySeries.keys()].sort()) {
      lines.push(`${name}${lbl} ${formatPromNumber(bySeries.get(lbl))}`);
    }
  }

  for (const name of [...histFamilies.keys()].sort()) {
    const samples = histFamilies.get(name);
    const help = helpMap[name] ?? `Histogram ${name}`;
    lines.push(`# HELP ${name} ${escapeHelpText(help)}`);
    lines.push(`# TYPE ${name} histogram`);
    const bySeries = new Map();
    for (const s of samples) {
      const pairs = normalizeLabelPairs(s.labels, maxLabelLen);
      const lbl = formatLabelsBlock(pairs);
      if (bySeries.has(lbl)) {
        if (collisionPolicy === "error") {
          throw new Error(`MetricSeriesCollision: duplicate histogram series "${name}${lbl}"`);
        }
        const prev = bySeries.get(lbl);
        if (
          prev.bounds.length !== s.bounds.length ||
          prev.bounds.some((b, idx) => b !== s.bounds[idx])
        ) {
          throw new Error(`MetricSeriesCollision: incompatible histogram bounds for "${name}${lbl}"`);
        }
        prev.cumCounts = prev.cumCounts.map((c, idx) => c + s.cumCounts[idx]);
        prev.count += s.count;
        prev.sum += s.sum;
      } else {
        bySeries.set(lbl, {
          pairs,
          bounds: s.bounds,
          cumCounts: [...s.cumCounts],
          count: s.count,
          sum: s.sum,
        });
      }
    }
    for (const lbl of [...bySeries.keys()].sort()) {
      const s = bySeries.get(lbl);
      for (let i = 0; i < s.bounds.length; i++) {
        const le = formatPromNumber(s.bounds[i]);
        lines.push(`${name}_bucket${formatLabelsBlock(s.pairs, ["le", le])} ${formatPromNumber(s.cumCounts[i])}`);
      }
      lines.push(`${name}_bucket${formatLabelsBlock(s.pairs, ["le", "+Inf"])} ${formatPromNumber(s.count)}`);
      lines.push(`${name}_sum${formatLabelsBlock(s.pairs)} ${formatPromNumber(s.sum)}`);
      lines.push(`${name}_count${formatLabelsBlock(s.pairs)} ${formatPromNumber(s.count)}`);
    }
  }

  if (format === "openmetrics" && opts.includeEof !== false) {
    lines.push("# EOF");
  }
  return lines.join("\n") + "\n";
}

/**
 * Lightweight Prometheus / OpenMetrics text exposition parser for verification and tests.
 */
export function parsePrometheusText(text) {
  const families = {};
  const samples = [];
  let hasEof = false;
  const rawLines = String(text ?? "").split("\n");
  for (const raw of rawLines) {
    const line = raw.trim();
    if (!line) continue;
    if (line === "# EOF") {
      hasEof = true;
      continue;
    }
    if (line.startsWith("# HELP ")) {
      const rest = line.slice(7);
      const sp = rest.indexOf(" ");
      if (sp > 0) {
        const name = rest.slice(0, sp);
        families[name] = { ...(families[name] ?? {}), help: rest.slice(sp + 1) };
      }
      continue;
    }
    if (line.startsWith("# TYPE ")) {
      const rest = line.slice(7);
      const sp = rest.indexOf(" ");
      if (sp > 0) {
        const name = rest.slice(0, sp);
        families[name] = { ...(families[name] ?? {}), type: rest.slice(sp + 1) };
      }
      continue;
    }
    if (line.startsWith("#")) continue;

    // Parse `<metric>{k="v",...} <value>` or `<metric> <value>`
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
        if (line[idx] !== "=") break;
        idx++; // skip '='
        if (line[idx] !== "\"") break;
        idx++; // skip opening '"'
        let val = "";
        while (idx < line.length && line[idx] !== "\"") {
          if (line[idx] === "\\" && idx + 1 < line.length) {
            const nxt = line[idx + 1];
            if (nxt === "n") val += "\n";
            else if (nxt === "\"") val += "\"";
            else if (nxt === "\\") val += "\\";
            else val += nxt;
            idx += 2;
          } else {
            val += line[idx++];
          }
        }
        if (line[idx] === "\"") idx++;
        labels[key] = val;
      }
      if (line[idx] === "}") idx++;
    }
    const rest = line.slice(idx).trim().split(/\s+/);
    const rawVal = rest[0] ?? "";
    const value = rawVal === "+Inf" ? Infinity : rawVal === "-Inf" ? -Infinity : rawVal === "NaN" ? NaN : Number(rawVal);
    samples.push({ name, labels, value, rawValue: rawVal });
  }
  return { families, samples, hasEof };
}

/**
 * Secure-by-default authorization guard for `/metrics` scrape endpoints.
 * NEVER exposes metrics publicly unless `allowPublicUnauthenticated: true` is
 * explicitly passed, OR `bearerToken` / `separatePortOnly` is satisfied.
 */
export function authorizeScrapeRequest(req, opts = {}, meta = {}) {
  const path = String(opts.path || "/metrics");
  const method = String(req?.method || "GET").toUpperCase();
  let reqPath = "/";
  // SECURITY: NEVER parse port from untrusted `req.url` / `Host` header!
  // Only trust the server-supplied `meta.localPort`; fail closed when absent/invalid.
  const localPort = meta && Number.isInteger(meta.localPort) ? meta.localPort : 0;
  try {
    const u = new URL(req.url, "http://127.0.0.1");
    reqPath = u.pathname;
  } catch {
    return { allowed: false, status: 400, reason: "InvalidRequestUrl" };
  }

  if (reqPath !== path) {
    return { allowed: false, status: 404, reason: "NotFound" };
  }
  if (method !== "GET" && method !== "HEAD") {
    return { allowed: false, status: 405, reason: "MethodNotAllowed", headers: { allow: "GET, HEAD" } };
  }

  const expectedToken = opts.bearerToken !== undefined && opts.bearerToken !== null ? unwrapSecret(opts.bearerToken) : "";
  const separatePortOnly = Boolean(opts.separatePortOnly);
  const allowPublic = opts.allowPublicUnauthenticated === true;

  if (!expectedToken && !separatePortOnly && !allowPublic) {
    return {
      allowed: false,
      status: 403,
      reason: "MetricsEndpointDisabledByDefault",
    };
  }

  if (separatePortOnly) {
    const allowedPort = Number(opts.scrapePort);
    if (
      !Number.isInteger(allowedPort) ||
      allowedPort < 1 ||
      allowedPort > 65535 ||
      localPort < 1 ||
      localPort > 65535 ||
      localPort !== allowedPort
    ) {
      return { allowed: false, status: 403, reason: "WrongScrapePort" };
    }
  }

  if (expectedToken) {
    const auth = req.headers?.get?.("authorization") ?? "";
    const prefix = "Bearer ";
    if (!auth.startsWith(prefix)) {
      return {
        allowed: false,
        status: 401,
        reason: "MissingBearerToken",
        headers: { "www-authenticate": 'Bearer realm="metrics"' },
      };
    }
    const provided = auth.slice(prefix.length).trim();
    if (!timingSafeEqualStr(provided, expectedToken)) {
      return {
        allowed: false,
        status: 401,
        reason: "InvalidBearerToken",
        headers: { "www-authenticate": 'Bearer realm="metrics"' },
      };
    }
  }

  return { allowed: true, status: 200, reason: "Allowed" };
}

/**
 * Stateful pull-based Prometheus registry combining `Std.Metrics` snapshot sources
 * with pull-based `PoolStats` and `CacheStats` scrapers.
 */
export function createPromRegistry(opts = {}) {
  let metricsSource = typeof opts.metricsSource === "function" ? opts.metricsSource : null;
  const poolScrapers = new Map();
  const cacheScrapers = new Map();
  const helpMap = { ...(opts.help ?? {}) };

  return {
    setMetricsSource(fn) {
      metricsSource = typeof fn === "function" ? fn : null;
    },
    registerPoolScraper(name, fn) {
      if (typeof fn === "function") poolScrapers.set(String(name), fn);
    },
    registerCacheScraper(name, fn) {
      if (typeof fn === "function") cacheScrapers.set(String(name), fn);
    },
    setHelp(metricName, description) {
      helpMap[String(metricName)] = String(description);
    },
    render(renderOpts = {}) {
      const snap = metricsSource ? metricsSource() : {};
      const pools = {};
      for (const [k, fn] of poolScrapers) {
        try {
          pools[k] = fn();
        } catch {
          // Scraper errors never crash scrape output
        }
      }
      const caches = {};
      for (const [k, fn] of cacheScrapers) {
        try {
          caches[k] = fn();
        } catch {
          // Scraper errors never crash scrape output
        }
      }
      return renderPrometheusText(snap, {
        ...opts,
        ...renderOpts,
        pools,
        caches,
        help: { ...helpMap, ...(renderOpts.help ?? {}) },
      });
    },
  };
}

/**
 * Creates a portable Fetch `(req: Request, meta?: { localPort?: number }) => Response`
 * handler for `/metrics` with fail-closed auth/port guards and OpenMetrics content negotiation.
 */
export function createPromHandler(registryOrSnapshotFn, opts = {}) {
  const renderFn =
    registryOrSnapshotFn && typeof registryOrSnapshotFn.render === "function"
      ? (fmt) => registryOrSnapshotFn.render({ format: fmt })
      : typeof registryOrSnapshotFn === "function"
        ? (fmt) => renderPrometheusText(registryOrSnapshotFn(), { ...opts, format: fmt })
        : (fmt) => renderPrometheusText(registryOrSnapshotFn ?? {}, { ...opts, format: fmt });

  return function handleMetricsRequest(req, meta = {}) {
    const auth = authorizeScrapeRequest(req, opts, meta);
    if (!auth.allowed) {
      const headers = new Headers({
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        ...(auth.headers ?? {}),
      });
      return new Response(`${auth.reason}\n`, { status: auth.status, headers });
    }
    const fmt = selectExpositionFormat(req.headers?.get?.("accept"), opts.defaultFormat || "openmetrics");
    const contentType = fmt === "openmetrics" ? CONTENT_TYPE_OPENMETRICS : CONTENT_TYPE_PROMETHEUS;
    let body;
    try {
      body = renderFn(fmt);
    } catch (err) {
      return new Response(`${err?.message ?? "MetricsRenderError"}\n`, {
        status: 500,
        headers: new Headers({
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
        }),
      });
    }
    const headers = new Headers({
      "content-type": contentType,
      "cache-control": "no-store",
    });
    if (String(req.method || "GET").toUpperCase() === "HEAD") {
      return new Response(null, { status: 200, headers });
    }
    return new Response(body, { status: 200, headers });
  };
}
