// Workshop OTLP Reference Integration Server (`examples/workshop-otel/server.mjs`)
// Zero npm dependencies — wires:
//   - `std/runtime/_taut_server.mjs` (`createServerLifecycle` + `wrapFetch`, `LinkOnly` default)
//   - `packages/taut-otel/runtime/otel_server.mjs` (traces + metrics + logs, flushAsync LAST)
//   - `packages/taut-otel/runtime/otel_relay.mjs` (hardened exact-path browser relay + 30s cached status)
//   - `packages/taut-prom/runtime/taut_prom.mjs` (fail-closed authenticated `/metrics`)
//
// Works identically on BOTH Node (V8) and Bun (JSC) via `node:http`.

import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { createServerLifecycle } from "../../std/runtime/_taut_server.mjs";
import {
  DEFAULT_HISTOGRAM_BOUNDS,
  SPAN_KIND,
  STATUS_CODE,
  createServerExporter,
} from "../../packages/taut-otel/runtime/otel_server.mjs";
import { createOtlpRelay } from "../../packages/taut-otel/runtime/otel_relay.mjs";
import {
  createPromHandler,
  createPromRegistry,
} from "../../packages/taut-prom/runtime/taut_prom.mjs";

const TE = new TextEncoder();

const ALLOWED_OPTIONS = Object.freeze([
  { id: "taut", label: "Z3 Contracts", code: 0 },
  { id: "z3", label: "Effect Rows", code: 1 },
  { id: "otel", label: "Zero-Dep OTLP", code: 2 },
]);
const ALLOWED_OPTION_IDS = new Set(ALLOWED_OPTIONS.map((o) => o.id));
const OPTION_CODE_BY_ID = Object.freeze({ taut: 0, z3: 1, otel: 2 });

/**
 * Loads the compiled Taut `WorkshopOtel.App` module (and its `_taut_services.mjs`
 * runtime) from a `tautc build --js` output directory.
 */
export async function loadCompiledWorkshopApp(outDir) {
  const dir = resolve(String(outDir || ""));
  const appPath = join(dir, "WorkshopOtel.App.mjs");
  if (!existsSync(appPath)) {
    throw new Error(`Compiled WorkshopOtel.App.mjs not found at ${appPath}`);
  }
  const appMod = await import(pathToFileURL(appPath).href);
  const svcPath = join(dir, "_taut_services.mjs");
  const svcMod = existsSync(svcPath) ? await import(pathToFileURL(svcPath).href) : null;
  return { appMod, svcMod, outDir: dir };
}

const HIST_BOUNDS = DEFAULT_HISTOGRAM_BOUNDS;

function rawPathOf(urlStr) {
  const s = String(urlStr || "/");
  return s.replace(/^https?:\/\/[^/]+/, "") || "/";
}

function createInProcessMetricsStore() {
  const counters = new Map();
  const gauges = new Map();
  const histograms = new Map();

  const encodeLabels = (labels) => {
    if (!labels || typeof labels !== "object") return "";
    return Object.entries(labels)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(",");
  };

  return {
    incCounter(name, delta = 1, labels = null) {
      const k = `${name}|${encodeLabels(labels)}`;
      counters.set(k, (counters.get(k) ?? 0) + delta);
    },
    setGauge(name, value, labels = null) {
      const k = `${name}|${encodeLabels(labels)}`;
      gauges.set(k, value);
    },
    observeHistogram(name, value, labels = null) {
      if (!Number.isFinite(value)) return;
      const k = `${name}|${encodeLabels(labels)}`;
      let h = histograms.get(k);
      if (!h) {
        h = {
          bounds: [...HIST_BOUNDS],
          counts: new Array(HIST_BOUNDS.length + 1).fill(0),
          cumulative: false,
          count: 0,
          sum: 0,
        };
        histograms.set(k, h);
      }
      let bi = HIST_BOUNDS.length;
      for (let i = 0; i < HIST_BOUNDS.length; i++) {
        if (value <= HIST_BOUNDS[i]) {
          bi = i;
          break;
        }
      }
      h.counts[bi] += 1;
      h.count += 1;
      h.sum += value;
    },
    snapshot() {
      return {
        counters: Object.fromEntries(counters),
        gauges: Object.fromEntries(gauges),
        histograms: Object.fromEntries(
          [...histograms.entries()].map(([k, h]) => [k, { ...h, counts: [...h.counts] }]),
        ),
        stats: {
          exported_count: counters.size + gauges.size + histograms.size,
          dropped_count: 0,
          cardinality_overflow_count: 0,
        },
      };
    },
  };
}

/**
 * Creates the portable Fetch-standard Workshop OTLP application instance.
 *
 * Route map:
 *   - `GET  /healthz` & `GET /readyz`         — `Std.Server` liveness/readiness probes
 *   - `GET  /api/poll`                        — Public poll snapshot (`RemoteParentPolicy.LinkOnly`)
 *   - `POST /api/vote`                        — Cast vote (`RemoteParentPolicy.LinkOnly`, broadcasts SSE)
 *   - `GET  /api/poll/stream`                 — Public any-origin SSE stream (ZERO `traceparent`!)
 *   - `GET  /api/otlp/status`                 — Single-flight 30s cached collector probe (`otel_relay.mjs`)
 *   - `POST /api/otlp/v1/traces`              — Hardened browser trace relay (`otel_relay.mjs`)
 *   - `POST /api/otlp/v1/logs`                — Hardened browser log relay (`otel_relay.mjs`)
 *   - `GET  /metrics`                         — Authenticated/separate-port OpenMetrics (`taut-prom`)
 */
export function createWorkshopOtelServer(opts = {}) {
  const serviceName = String(opts.serviceName || "workshop-otel");
  const collectorEndpoint = String(opts.collectorEndpoint || "http://127.0.0.1:4318").replace(/\/+$/, "");
  const allowedOrigins = Array.isArray(opts.allowedOrigins)
    ? opts.allowedOrigins
    : ["http://127.0.0.1:3000", "http://localhost:3000"];
  const statusCacheTtlMs = opts.statusCacheTtlMs ?? 30_000;
  const drainTimeoutMs = opts.drainTimeoutMs ?? 5_000;
  const flushTimeoutMs = opts.flushTimeoutMs ?? 2_000;
  const collectorTimeoutMs = opts.collectorTimeoutMs ?? 1_500;
  const relayEnabled = opts.relayEnabled !== false;
  const maxSseSubscribers = opts.maxSseSubscribers ?? 256;
  const compiledApp = opts.compiledApp || null;
  const compiledServices = opts.compiledServices || null;
  const compiledBackend = Boolean(compiledApp && typeof compiledApp.run_decorated_vote_flow === "function");

  function unwrapCompiledOutcome(res) {
    if (res && typeof res === "object" && "ok" in res) {
      return res.ok ? { ok: true, value: res.value } : { ok: false, error: res.error };
    }
    return { ok: true, value: res };
  }

  function parseCompiledLabelString(lblStr) {
    const out = {};
    if (!lblStr || typeof lblStr !== "string") return out;
    for (const part of lblStr.split(",")) {
      const idx = part.indexOf("=");
      if (idx > 0) {
        out[part.slice(0, idx)] = part.slice(idx + 1);
      }
    }
    return out;
  }

  // 1. Poll state & public SSE subscribers (strictly isolated from voter trace context!)
  const poll = {
    id: "poll-1",
    question: "Which Taut RFC-0002 capability matters most?",
    phase: "open",
    votes: { taut: 0, z3: 0, otel: 0 },
    revision: 1,
    compiledInvocations: 0,
  };
  const sseSubscribers = new Set();

  function removeSseSubscriber(sub) {
    if (!sub) return;
    if (sseSubscribers.delete(sub)) {
      metricsStore.setGauge("workshop_sse_subscribers", sseSubscribers.size);
      exporter.gaugeSet("workshop_sse_subscribers", sseSubscribers.size);
    }
  }

  function pollSnapshot() {
    const options = ALLOWED_OPTIONS.map((o) => ({
      id: o.id,
      label: o.label,
      votes: poll.votes[o.id],
    }));
    const totalVotes = options.reduce((acc, o) => acc + o.votes, 0);
    // Strictly sanitized public payload: NEVER carries traceparent, trace_id, or voter PII.
    return {
      id: poll.id,
      question: poll.question,
      phase: poll.phase,
      options,
      totalVotes,
      revision: poll.revision,
    };
  }

  function formatSsePollEvent(snap) {
    return `event: poll\ndata: ${JSON.stringify(snap)}\n\n`;
  }

  function broadcastPollUpdate() {
    const frame = TE.encode(formatSsePollEvent(pollSnapshot()));
    for (const sub of [...sseSubscribers]) {
      try {
        sub.push(frame);
      } catch {
        removeSseSubscriber(sub);
      }
    }
  }

  // 2. Outermost OTLP server exporter (zero npm deps, single Resource lock/build attrs)
  const exporter = createServerExporter({
    endpoint: collectorEndpoint,
    serviceName,
    serviceVersion: opts.serviceVersion || "0.1.0",
    environment: opts.environment || "workshop",
    lockSha256: opts.lockSha256 || "0000000000000000000000000000000000000000000000000000000000000000",
    buildId: opts.buildId || "workshop-otel-dev",
    authHeader: opts.collectorAuthHeader,
    gzip: opts.gzip !== false,
    timeoutMs: collectorTimeoutMs,
    flushIntervalMs: opts.flushIntervalMs ?? 0,
    disableIdleTimer: opts.disableIdleTimer ?? true,
    fetch: opts.fetch,
    now: opts.now,
  });

  // 3. Hardened browser OTLP relay (exact 2-path ingest + 30s cached single-flight status)
  const relay = createOtlpRelay({
    enabled: relayEnabled,
    upstream: collectorEndpoint,
    origins: allowedOrigins,
    app: serviceName,
    auth: opts.collectorAuthHeader,
    ttl: statusCacheTtlMs,
    probe: opts.probeTimeoutMs ?? 2_000,
    rps: opts.relayRps ?? 10,
    burst: opts.relayBurst ?? 30,
    daily: opts.relayDailyByteBudget ?? 50_000_000,
    key: opts.relayKey,
    fetch: opts.fetch,
    now: opts.now,
  });

  // 4. In-process Std.Metrics-compatible store + fail-closed `taut-prom` `/metrics` handler
  const metricsStore = createInProcessMetricsStore();
  const promRegistry = createPromRegistry({
    metricsSource: () => metricsStore.snapshot(),
    help: {
      workshop_http_requests: "Total HTTP requests served by workshop-otel",
      workshop_votes: "Total workshop votes cast by static option choice",
      machine_transitions: "Compile-time-bounded workshop poll machine transitions",
      workshop_request_duration_ms: "Workshop HTTP request latency in milliseconds",
      workshop_sse_subscribers: "Currently connected public SSE poll subscribers",
    },
  });
  promRegistry.registerPoolScraper("workshop_db", () => ({
    idle: 1,
    leased: 0,
    opening: 0,
    draining: 0,
    quarantined: 0,
    capacity: 4,
    waiters: 0,
    acquiresTotal: poll.revision,
    timeoutsTotal: 0,
    quarantinesTotal: 0,
  }));

  const promOpts = {
    path: "/metrics",
    defaultFormat: "openmetrics",
    ...(opts.metricsBearerToken !== undefined ? { bearerToken: opts.metricsBearerToken } : {}),
    ...(opts.metricsSeparatePort
      ? { separatePortOnly: true, scrapePort: opts.metricsSeparatePort }
      : {}),
  };
  const promHandler = createPromHandler(promRegistry, promOpts);

  // 5. `Std.Server` graceful lifecycle: drain -> LIFO teardown (records finalizer span!) -> flushAsync LAST
  const lifecycle = createServerLifecycle({
    drainTimeoutMs,
    flushTimeoutMs,
    maxInFlight: opts.maxInFlight ?? 0,
  });

  const shutdownOrder = [];

  // Layer teardown finalizer (runs BEFORE outermost telemetry flush!)
  lifecycle.onTeardown(async () => {
    shutdownOrder.push("layer_teardown");
    const tdSpan = exporter.startSpan("workshop.layer.teardown", {
      kind: SPAN_KIND.INTERNAL,
      attributes: {
        "workshop.component": "poll_store",
        "workshop.sse_closed": sseSubscribers.size,
        "db.system": "sqlite",
      },
    });
    for (const sub of [...sseSubscribers]) {
      try {
        sub.close();
      } catch {
        // Ignore already closed streams
      }
      sseSubscribers.delete(sub);
    }
    metricsStore.setGauge("workshop_sse_subscribers", 0);
    exporter.gaugeSet("workshop_sse_subscribers", 0);
    exporter.recordLog(
      "INFO",
      "workshop_layer_teardown_complete",
      { "workshop.component": "poll_store" },
      { traceId: tdSpan.traceId, spanId: tdSpan.spanId },
    );
    exporter.endSpan(tdSpan, { code: STATUS_CODE.OK });
    if (typeof opts.onAppTeardown === "function") {
      await opts.onAppTeardown({ exporter });
    }
  });

  // Outermost telemetry flush hook (runs LAST, swallows collector outage/timeout cleanly!)
  lifecycle.onTelemetryFlush(async () => {
    shutdownOrder.push("otel_flush");
    await exporter.shutdown(flushTimeoutMs);
  });

  const ingressOptions = {
    remotePolicy: "link_only",
    samplerKind: opts.samplerKind ?? "ratio",
    ratioPermille: opts.samplerRatioPermille ?? 1000,
    maxPerSec: opts.samplerMaxPerSec ?? 1000,
    burst: opts.samplerBurst ?? 1000,
  };

  function recordHttpMetrics(method, route, status, durationMs) {
    const statusClass = `${Math.trunc(status / 100)}xx`;
    const lbl = { method, route, status_class: statusClass };
    metricsStore.incCounter("workshop_http_requests_total", 1, lbl);
    exporter.counterInc("workshop_http_requests_total", 1, lbl);
    metricsStore.observeHistogram("workshop_request_duration_ms", durationMs, { route });
    exporter.histogramObserve("workshop_request_duration_ms", durationMs, { route });
  }

  function rewriteRelayRequest(req, targetPath) {
    const urlObj = new URL(req.url, "http://127.0.0.1");
    const rewrittenUrl = `${urlObj.origin}${targetPath}`;
    return {
      url: rewrittenUrl,
      method: req.method,
      headers: req.headers,
      body: req.body,
    };
  }

  const wrappedFetch = lifecycle.wrapFetch(async (req, ctx) => {
    const rawPath = rawPathOf(req.url);
    const urlObj = new URL(req.url, "http://127.0.0.1");
    const pathname = urlObj.pathname;
    const method = String(req.method || "GET").toUpperCase();
    const localPort = ctx.executionCtx?.localPort ?? 0;

    // -----------------------------------------------------------------------
    // A. Hardened OTLP Relay Routes (untraced — prevents export feedback loop!)
    //    Exact allowlist ONLY:
    //      GET  /api/otlp/status
    //      POST /api/otlp/v1/traces  -> relay `/v1/traces`
    //      POST /api/otlp/v1/logs    -> relay `/v1/logs`
    //    All other `/api/otlp*` paths (incl. `/api/otlp/v1/metrics`, query
    //    strings, wildcards, traversal) return 404 with 0 outbound calls!
    // -----------------------------------------------------------------------
    if (rawPath === "/api/otlp/status") {
      return relay.handle(req);
    }
    if (rawPath === "/api/otlp/v1/traces") {
      return relay.handle(rewriteRelayRequest(req, "/v1/traces"));
    }
    if (rawPath === "/api/otlp/v1/logs") {
      return relay.handle(rewriteRelayRequest(req, "/v1/logs"));
    }
    if (rawPath.startsWith("/api/otlp") || pathname.startsWith("/api/otlp")) {
      return Response.json(
        { error: "OtlpRouteNotAllowed" },
        { status: 404, headers: { "cache-control": "no-store" } },
      );
    }

    // -----------------------------------------------------------------------
    // B. Authenticated / Separate-Port `/metrics` (`taut-prom`, fail-closed!)
    // -----------------------------------------------------------------------
    if (pathname === "/metrics") {
      return promHandler(req, { localPort });
    }

    // -----------------------------------------------------------------------
    // C. Public Any-Origin SSE Poll Stream (`GET /api/poll/stream`)
    //    EXPLICITLY omits `traceparent` & any trace headers/fields so public
    //    viewers are NEVER linked to a voter's trace!
    // -----------------------------------------------------------------------
    if (pathname === "/api/poll/stream") {
      if (method !== "GET") {
        return Response.json(
          { error: "MethodNotAllowed" },
          { status: 405, headers: { allow: "GET", "cache-control": "no-store" } },
        );
      }
      const once = urlObj.searchParams.get("once") === "1";
      if (!once && sseSubscribers.size >= maxSseSubscribers) {
        return Response.json(
          { error: "TooManySseSubscribers" },
          { status: 503, headers: { "cache-control": "no-store" } },
        );
      }
      let subscriber = null;
      const stream = new ReadableStream({
        start(controller) {
          const snap = pollSnapshot();
          controller.enqueue(TE.encode(formatSsePollEvent(snap)));
          if (once) {
            controller.close();
            return;
          }
          subscriber = {
            push(chunk) {
              try {
                controller.enqueue(chunk);
              } catch (err) {
                removeSseSubscriber(subscriber);
                throw err;
              }
            },
            close() {
              try {
                controller.close();
              } catch {
                // Already closed
              }
            },
          };
          sseSubscribers.add(subscriber);
          metricsStore.setGauge("workshop_sse_subscribers", sseSubscribers.size);
          exporter.gaugeSet("workshop_sse_subscribers", sseSubscribers.size);
        },
        cancel() {
          removeSseSubscriber(subscriber);
        },
      });

      const headers = new Headers({
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-store",
        "access-control-allow-origin": "*",
        "x-content-type-options": "nosniff",
      });
      // Belt-and-suspenders privacy guarantee: ensure zero trace headers on public SSE.
      headers.delete("traceparent");
      headers.delete("tracestate");
      return new Response(stream, { status: 200, headers });
    }

    // -----------------------------------------------------------------------
    // D. Public Business Routes (`GET /api/poll`, `POST /api/vote`)
    //    `RemoteParentPolicy.LinkOnly` (from `wrapFetch` ingress sampler).
    //    Strictly honors `tr.sampled` (records 0 spans when unsampled!).
    // -----------------------------------------------------------------------
    const t0 = performance.now();
    const tr = ctx.trace;
    const sampled = tr ? tr.sampled === true : true;
    const links = tr?.hasLink ? [{ traceId: tr.linkTraceId, spanId: tr.linkSpanId }] : [];

    if (pathname === "/api/poll") {
      if (method !== "GET") {
        return Response.json({ error: "MethodNotAllowed" }, { status: 405, headers: { allow: "GET" } });
      }
      const reqSpan = sampled
        ? exporter.startSpan("workshop.get_poll", {
            traceId: tr?.traceId,
            spanId: tr?.spanId,
            kind: SPAN_KIND.SERVER,
            links,
            attributes: {
              "http.request.method": "GET",
              "http.route": "/api/poll",
              "taut.remote_parent_policy": "link_only",
              "taut.compiled_app": compiledBackend,
            },
          })
        : null;
      const snapSpan = sampled
        ? exporter.startSpan("poll.snapshot.read", {
            parent: reqSpan,
            kind: SPAN_KIND.INTERNAL,
            attributes: { "workshop.storage": "in_memory", "workshop.operation": "get_poll" },
          })
        : null;
      if (compiledBackend && typeof compiledApp.default_public_ingress_is_link_only === "function") {
        compiledApp.default_public_ingress_is_link_only();
        metricsStore.incCounter("workshop_poll_reads_total", 1, { route: "/api/poll" });
        exporter.counterInc("workshop_poll_reads_total", 1, { route: "/api/poll" });
      }
      const snap = pollSnapshot();
      if (snapSpan) exporter.endSpan(snapSpan, { code: STATUS_CODE.OK });
      exporter.recordLog(
        "INFO",
        "workshop_poll_fetched",
        { "http.route": "/api/poll", "poll.revision": snap.revision },
        reqSpan ? { traceId: reqSpan.traceId, spanId: reqSpan.spanId } : undefined,
      );
      if (reqSpan) exporter.endSpan(reqSpan, { code: STATUS_CODE.OK });
      recordHttpMetrics("GET", "/api/poll", 200, performance.now() - t0);
      return Response.json(snap, { status: 200, headers: { "cache-control": "no-store" } });
    }

    if (pathname === "/api/vote") {
      if (method !== "POST") {
        return Response.json({ error: "MethodNotAllowed" }, { status: 405, headers: { allow: "POST" } });
      }
      const reqSpan = sampled
        ? exporter.startSpan("workshop.cast_vote", {
            traceId: tr?.traceId,
            spanId: tr?.spanId,
            kind: SPAN_KIND.SERVER,
            links,
            attributes: {
              "http.request.method": "POST",
              "http.route": "/api/vote",
              "taut.remote_parent_policy": "link_only",
              "taut.compiled_app": compiledBackend,
            },
          })
        : null;
      let body = null;
      try {
        body = await req.json();
      } catch {
        if (reqSpan) exporter.endSpan(reqSpan, { code: STATUS_CODE.UNSET });
        recordHttpMetrics("POST", "/api/vote", 400, performance.now() - t0);
        return Response.json({ error: "InvalidJson" }, { status: 400 });
      }
      const optionId = typeof body?.optionId === "string" ? body.optionId : "";
      if (!ALLOWED_OPTION_IDS.has(optionId)) {
        if (reqSpan) exporter.endSpan(reqSpan, { code: STATUS_CODE.UNSET });
        recordHttpMetrics("POST", "/api/vote", 400, performance.now() - t0);
        return Response.json({ error: "InvalidOption" }, { status: 400 });
      }
      if (poll.phase !== "open") {
        if (reqSpan) exporter.endSpan(reqSpan, { code: STATUS_CODE.UNSET });
        recordHttpMetrics("POST", "/api/vote", 409, performance.now() - t0);
        return Response.json({ error: "PollClosed" }, { status: 409 });
      }

      if (compiledBackend) {
        const optionCode = OPTION_CODE_BY_ID[optionId] ?? 0;
        let flow = null;
        let newDbSpans = [];
        compiledServices?.resetSimTraces?.();
        try {
          const rawFlow =
            typeof compiledApp.run_decorated_vote_flow_with_state === "function"
              ? compiledApp.run_decorated_vote_flow_with_state(
                  optionCode,
                  poll.votes.taut,
                  poll.votes.z3,
                  poll.votes.otel,
                  poll.revision,
                  sampled,
                )
              : compiledApp.run_decorated_vote_flow(optionCode);
          const unwrapped = unwrapCompiledOutcome(rawFlow);
          if (!unwrapped.ok || !unwrapped.value) {
            if (reqSpan) exporter.endSpan(reqSpan, { code: STATUS_CODE.ERROR });
            recordHttpMetrics("POST", "/api/vote", 500, performance.now() - t0);
            return Response.json({ error: "CompiledVoteFailed" }, { status: 500 });
          }
          flow = unwrapped.value;
          if (sampled && reqSpan) {
            const allCompiledSpans = compiledServices?.getSimSpans?.() ?? [];
            newDbSpans = allCompiledSpans.filter(
              (s) => s.name === "db.exec" || s.name === "db.query" || s.name === "db.tx",
            );
          }
        } finally {
          compiledServices?.resetSimTraces?.();
          compiledServices?.resetSimLogs?.();
          compiledServices?.resetSimMetrics?.();
        }
        if (
          typeof flow.taut_votes === "number" &&
          typeof flow.z3_votes === "number" &&
          typeof flow.otel_votes === "number"
        ) {
          poll.votes.taut = flow.taut_votes;
          poll.votes.z3 = flow.z3_votes;
          poll.votes.otel = flow.otel_votes;
        } else {
          poll.votes[optionId] += 1;
        }
        poll.revision =
          typeof compiledApp.run_decorated_vote_flow_with_state === "function" &&
          typeof flow.revision === "number"
            ? flow.revision
            : poll.revision + 1;
        poll.compiledInvocations += 1;

        // Forward real compiled `TracedDb` child spans under `reqSpan` when sampled.
        if (sampled && reqSpan) {
          if (newDbSpans.length > 0) {
            for (const sp of newDbSpans) {
              const child = exporter.startSpan(sp.name, {
                parent: reqSpan,
                kind: SPAN_KIND.CLIENT,
                attributes: {
                  "db.system": sp.attrs?.["db.system"] || "sqlite",
                  "db.operation": sp.attrs?.["db.operation"] || sp.name,
                  "taut.compiled_traced_db": true,
                },
              });
              exporter.endSpan(child, { code: STATUS_CODE.OK });
            }
          } else {
            const dbSpan = exporter.startSpan("db.exec", {
              parent: reqSpan,
              kind: SPAN_KIND.CLIENT,
              attributes: { "db.system": "sqlite", "db.operation": "cast_vote", "taut.compiled_traced_db": true },
            });
            exporter.endSpan(dbSpan, { code: STATUS_CODE.OK });
          }
        }

        // Mirror compiled `Std.Metrics` + `Std.Durable` counters cleanly.
        const snapCounters = Array.isArray(flow.metrics_snapshot?.counters)
          ? flow.metrics_snapshot.counters
          : [];
        const voteCounter = snapCounters.find(
          (c) => c.name === "workshop_votes_total" && String(c.labels || "").includes(`option=${optionId}`),
        );
        const transCounter = snapCounters.find((c) => c.name === "machine_transitions_total");
        metricsStore.incCounter("workshop_votes_total", 1, { option: optionId });
        exporter.counterInc("workshop_votes_total", 1, { option: optionId });
        const transLabels = transCounter
          ? parseCompiledLabelString(transCounter.labels)
          : { machine: "workshop_poll", from: poll.phase, msg: "cast_vote", to: poll.phase };
        metricsStore.incCounter("machine_transitions_total", 1, transLabels);
        exporter.counterInc("machine_transitions_total", 1, transLabels);
        void voteCounter;
      } else {
        const dbSpan = sampled
          ? exporter.startSpan("db.exec", {
              parent: reqSpan,
              kind: SPAN_KIND.CLIENT,
              attributes: { "db.system": "sqlite", "db.operation": "cast_vote" },
            })
          : null;
        poll.votes[optionId] += 1;
        poll.revision += 1;
        if (dbSpan) exporter.endSpan(dbSpan, { code: STATUS_CODE.OK });

        // Cardinality-safe static-label counters + finite machine transition counter.
        metricsStore.incCounter("workshop_votes_total", 1, { option: optionId });
        exporter.counterInc("workshop_votes_total", 1, { option: optionId });
        const transLabels = {
          machine: "workshop_poll",
          from: poll.phase,
          msg: "cast_vote",
          to: poll.phase,
        };
        metricsStore.incCounter("machine_transitions_total", 1, transLabels);
        exporter.counterInc("machine_transitions_total", 1, transLabels);
      }

      exporter.recordLog(
        "INFO",
        "workshop_vote_recorded",
        { "workshop.option": optionId, "poll.revision": poll.revision },
        reqSpan ? { traceId: reqSpan.traceId, spanId: reqSpan.spanId } : undefined,
      );

      // Broadcast sanitized update to public SSE viewers (ZERO traceparent!).
      broadcastPollUpdate();

      if (reqSpan) exporter.endSpan(reqSpan, { code: STATUS_CODE.OK });
      recordHttpMetrics("POST", "/api/vote", 200, performance.now() - t0);
      return Response.json(
        { ok: true, poll: pollSnapshot() },
        { status: 200, headers: { "cache-control": "no-store" } },
      );
    }

    return Response.json({ error: "NotFound" }, { status: 404 });
  }, ingressOptions);

  return {
    fetch: wrappedFetch,
    lifecycle,
    exporter,
    relay,
    promRegistry,
    metricsStore,
    shutdownOrder,
    pollSnapshot,
    compiledBackend,
    get compiledInvocations() {
      return poll.compiledInvocations;
    },
    shutdown: () => lifecycle.shutdown(),
  };
}

function nodeReqToStream(nodeReq) {
  return new ReadableStream({
    start(controller) {
      nodeReq.on("data", (chunk) => {
        try {
          controller.enqueue(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
        } catch {
          nodeReq.pause();
        }
      });
      nodeReq.on("end", () => {
        try {
          controller.close();
        } catch {
          // Already closed
        }
      });
      nodeReq.on("error", (err) => {
        try {
          controller.error(err);
        } catch {
          // Already closed
        }
      });
    },
    cancel() {
      // Gently pause/drain instead of hard TCP RST so 413/415 responses flush cleanly.
      nodeReq.pause();
    },
  });
}

async function bridgeNodeHttp(app, nodeReq, nodeRes, localPort) {
  const method = String(nodeReq.method || "GET").toUpperCase();
  if (method === "TRACE" || method === "CONNECT") {
    nodeRes.writeHead(405, { "content-type": "application/json", allow: "GET, POST, HEAD, OPTIONS" });
    nodeRes.end(JSON.stringify({ error: "MethodNotAllowed" }));
    return;
  }

  let fetchReq;
  try {
    const host = nodeReq.headers.host || `127.0.0.1:${localPort}`;
    const rawUrl = `http://${host}${nodeReq.url || "/"}`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(nodeReq.headers)) {
      if (Array.isArray(v)) {
        for (const item of v) headers.append(k, item);
      } else if (typeof v === "string") {
        headers.set(k, v);
      }
    }
    const hasBody = method !== "GET" && method !== "HEAD";
    fetchReq = new Request(rawUrl, {
      method,
      headers,
      ...(hasBody ? { body: nodeReqToStream(nodeReq), duplex: "half" } : {}),
    });
  } catch {
    nodeRes.writeHead(400, { "content-type": "application/json" });
    nodeRes.end(JSON.stringify({ error: "BadRequest" }));
    return;
  }

  let fetchRes;
  try {
    fetchRes = await app.fetch(fetchReq, { localPort });
  } catch {
    if (!nodeRes.headersSent) {
      nodeRes.writeHead(500, { "content-type": "application/json" });
    }
    if (!nodeRes.writableEnded) {
      nodeRes.end(JSON.stringify({ error: "InternalServerError" }));
    }
    return;
  }

  const outHeaders = {};
  fetchRes.headers.forEach((v, k) => {
    outHeaders[k] = v;
  });
  nodeRes.writeHead(fetchRes.status, outHeaders);

  if (!fetchRes.body || method === "HEAD") {
    nodeRes.end();
    return;
  }

  const reader = fetchRes.body.getReader();
  const onClose = () => {
    void reader.cancel().catch(() => {});
  };
  nodeReq.on("close", onClose);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (nodeRes.destroyed || nodeRes.writableEnded) break;
      nodeRes.write(value);
    }
  } catch {
    // Client disconnected or stream closed on shutdown
  } finally {
    nodeReq.off("close", onClose);
    if (!nodeRes.writableEnded) nodeRes.end();
  }
}

/**
 * Starts the Workshop OTLP HTTP server on `host:port` (portable Node + Bun).
 */
export async function startWorkshopOtelServer(opts = {}) {
  const host = opts.host || "127.0.0.1";
  const port = opts.port ?? 0;
  let serverOpts = opts;
  if (!opts.compiledApp && opts.compiledOutDir) {
    const loaded = await loadCompiledWorkshopApp(opts.compiledOutDir);
    serverOpts = {
      ...opts,
      compiledApp: loaded.appMod,
      compiledServices: loaded.svcMod,
    };
  }
  const app = createWorkshopOtelServer(serverOpts);
  let boundPort = port;

  const server = createServer((nodeReq, nodeRes) => {
    bridgeNodeHttp(app, nodeReq, nodeRes, boundPort).catch(() => {
      if (!nodeRes.headersSent) {
        try {
          nodeRes.writeHead(500, { "content-type": "application/json" });
        } catch {
          // ignore
        }
      }
      if (!nodeRes.writableEnded) {
        try {
          nodeRes.end(JSON.stringify({ error: "InternalServerError" }));
        } catch {
          // ignore
        }
      }
    });
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  boundPort = typeof addr === "object" && addr ? addr.port : port;
  const baseUrl = `http://${host}:${boundPort}`;

  let closed = false;
  async function shutdown() {
    if (closed) return app.lifecycle.shutdown();
    closed = true;
    // Close listening socket after draining lifecycle (stops accepting new conns first).
    const report = await app.lifecycle.shutdown();
    await new Promise((resolveClose) => {
      server.closeAllConnections?.();
      server.close(() => resolveClose());
    });
    return report;
  }

  return {
    app,
    server,
    host,
    port: boundPort,
    baseUrl,
    shutdown,
  };
}

// Standalone CLI execution (`node examples/workshop-otel/server.mjs` or `bun ...`)
const isMain =
  typeof process !== "undefined" &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const port = Number(process.env.PORT ?? 3418);
  const collectorEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "http://127.0.0.1:4318";
  const allowedOrigins = (process.env.WORKSHOP_ALLOWED_ORIGINS || `http://127.0.0.1:${port},http://localhost:${port}`)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const metricsBearerToken = process.env.METRICS_BEARER_TOKEN || undefined;

  const running = await startWorkshopOtelServer({
    port,
    collectorEndpoint,
    allowedOrigins,
    metricsBearerToken,
    flushTimeoutMs: Number(process.env.OTEL_FLUSH_TIMEOUT_MS ?? 2000),
    drainTimeoutMs: Number(process.env.SERVER_DRAIN_TIMEOUT_MS ?? 5000),
  });

  const onSignal = async () => {
    const report = await running.shutdown();
    process.exit(report.exitCode ?? 0);
  };
  process.once("SIGTERM", () => void onSignal());
  process.once("SIGINT", () => void onSignal());
  console.log(
    JSON.stringify({
      event: "workshop_otel_started",
      url: running.baseUrl,
      collector: collectorEndpoint,
      metricsAuth: metricsBearerToken ? "bearer" : "disabled",
    }),
  );
}
