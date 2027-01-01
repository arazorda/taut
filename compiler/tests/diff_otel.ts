/** taut-otel: OTLP wire format, delivery and retries of both exporters, limits of the browser relay, bundle sizes. */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { check, REPO_ROOT, run } from "./helpers/harness.ts";
import { equal } from "./helpers/equal.ts";
import {
  chunkKeepalivePayload, createClientExporter, encodeTracePayload, MAX_KEEPALIVE_BYTES, toUnixNanoString as clientNanos,
} from "../../packages/taut-otel/runtime/otel_client.mjs";
import { createOtlpRelay, type OtlpRelayOptions } from "../../packages/taut-otel/runtime/otel_relay.mjs";
import { createServerExporter, toUnixNanoString as serverNanos } from "../../packages/taut-otel/runtime/otel_server.mjs";

interface Post { path: string; headers: Headers; text: string; keepalive: boolean }

/** A collector behind `fetch`. `reply` may delay or refuse a request; `posts` holds what was accepted. */
function collector(reply: (path: string) => Response | undefined | Promise<Response | undefined> = () => undefined) {
  const posts: Post[] = [];
  const fetch = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(url, init);
    const path = new URL(request.url).pathname;
    const bytes = Buffer.from(await request.arrayBuffer());
    const refused = await reply(path);
    if (refused) return refused;
    const text = (request.headers.get("content-encoding") === "gzip" ? gunzipSync(bytes) : bytes).toString();
    posts.push({ path, headers: request.headers, text, keepalive: init?.keepalive === true });
    return Response.json({});
  };
  return { posts, fetch, paths: () => posts.map((post) => post.path) };
}

const bodies = (posts: Post[], path: string) => posts.filter((post) => post.path === path).map((post) => JSON.parse(post.text));

// Bundle budgets, minified and gzipped.
for (const [file, budget] of [["otel_client.mjs", 3584], ["otel_server.mjs", 6144], ["otel_relay.mjs", 1536]] as const) {
  const source = join(REPO_ROOT, "packages/taut-otel/runtime", file);
  const minified = run("bun", ["build", "--minify", "--target", "browser", source]).stdout;
  const bytes = gzipSync(minified, { level: 9 }).length;
  check(minified && bytes <= budget, `${file}: ${bytes} gzipped bytes exceeds ${budget}`);
}

// Nanoseconds need more than 53 bits.
for (const nanos of [serverNanos, clientNanos]) {
  equal([nanos(1_735_465_030_123, 0.789), nanos(1_735_465_030_123, 0.000001)], ["1735465030123789000", "1735465030123000001"], "nanoseconds");
}

// Server exporter: the three signals on the wire.
{
  const { posts, fetch } = collector();
  let wall = 1_735_465_030_123.5, mono = 1000.25;
  const exporter = createServerExporter({
    endpoint: "http://collector", serviceName: "api", lockSha256: "lock", buildId: "b42", authHeader: { _secret: "Bearer s3cret" },
    flushIntervalMs: 0, gzip: false, now: () => wall, mono: () => mono, fetch,
  });
  const root = exporter.startSpan("http.request", {
    kind: 2,
    attributes: [
      { tag: "Str", _0: "method", _1: "POST" }, { tag: "Int", _0: "status", _1: 201 }, { tag: "Float", _0: "total", _1: 42.5 },
      { tag: "Bool", _0: "vip", _1: true }, { key: "token", value: { _tautSecret: true, value: "hidden" } },
    ],
  });
  exporter.addSpanEvent(root, "query", { table: "orders" });
  wall -= 5000; // The clock is set back while the span is open.
  mono += 12.75;
  exporter.endSpan(root, { code: 1 });
  const failure = await exporter.withSpan("db", { parent: root, kind: 3 }, async () => { throw new Error("down"); }).catch((e: Error) => e.message);
  equal(failure, "down", "withSpan passes the error on");

  exporter.counterInc("orders", 3, { ok: true });
  exporter.counterInc("orders", 2, { ok: true });
  exporter.counterInc("orders", -1, { ok: true });
  exporter.counterInc("labels", 1, { a: "1,b=2" });
  exporter.counterInc("labels", 1, { a: "1", b: "2" });
  for (const depth of [19, NaN]) exporter.gaugeSet("depth", depth);
  for (const ms of [10, 10.5, 100, 250, Infinity, NaN]) exporter.histogramObserve("ms", ms, {}, [10, 50, 100]);
  exporter.registerScraper(({ gaugeSet }) => { gaugeSet("idle", 4); });
  exporter.recordLog("WARN", "slow", { attempt: 2 }, root);
  await exporter.flushAsync();

  const text = (key: string, stringValue: string) => ({ key, value: { stringValue } });
  const resource = { attributes: [text("service.name", "api"), text("taut.lock_sha256", "lock"), text("taut.build_id", "b42")] };
  const scope = { name: "taut-otel/server", version: "0.1.0" };
  const start = "1735465030123500000", later = "1735465025123500000";
  const [traces] = bodies(posts, "/v1/traces");
  const spans = traces.resourceSpans[0].scopeSpans[0].spans as Array<{ traceId: string; spanId: string }>;
  check(spans.every((span) => /^[0-9a-f]{32}$/.test(span.traceId) && /^[0-9a-f]{16}$/.test(span.spanId)), "span ids are lowercase hex");
  equal(traces, {
    resourceSpans: [{
      resource,
      scopeSpans: [{
        scope,
        spans: [
          {
            traceId: root.traceId, spanId: root.spanId, name: "http.request", kind: 2,
            startTimeUnixNano: start, endTimeUnixNano: "1735465030136250000",
            attributes: [
              text("method", "POST"), { key: "status", value: { intValue: "201" } }, { key: "total", value: { doubleValue: 42.5 } },
              { key: "vip", value: { boolValue: true } },
            ],
            status: { code: 1 },
            events: [{ timeUnixNano: start, name: "query", attributes: [text("table", "orders")] }],
          },
          {
            traceId: root.traceId, spanId: spans[1]?.spanId, parentSpanId: root.spanId, name: "db", kind: 3,
            startTimeUnixNano: later, endTimeUnixNano: later, attributes: [], status: { code: 2, message: "down" },
          },
        ],
      }],
    }],
  }, "trace payload");
  const counted = { startTimeUnixNano: start, timeUnixNano: later };
  const sum = (name: string, points: Array<[asInt: string, attributes: unknown[]]>) => ({
    name,
    sum: { dataPoints: points.map(([asInt, attributes]) => ({ attributes, ...counted, asInt })), aggregationTemporality: 2, isMonotonic: true },
  });
  equal(bodies(posts, "/v1/metrics"), [{
    resourceMetrics: [{
      resource,
      scopeMetrics: [{
        scope,
        metrics: [
          sum("orders", [["5", [{ key: "ok", value: { boolValue: true } }]]]),
          sum("labels", [["1", [text("a", "1,b=2")]], ["1", [text("a", "1"), text("b", "2")]]]),
          { name: "depth", gauge: { dataPoints: [{ attributes: [], timeUnixNano: later, asInt: "19" }] } },
          { name: "idle", gauge: { dataPoints: [{ attributes: [], timeUnixNano: later, asInt: "4" }] } },
          {
            name: "ms",
            histogram: {
              dataPoints: [{
                attributes: [], ...counted, count: "4", sum: 370.5, min: 10, max: 250, explicitBounds: [10, 50, 100],
                bucketCounts: ["1", "1", "1", "1"],
              }],
              aggregationTemporality: 2,
            },
          },
        ],
      }],
    }],
  }], "metric payload");
  equal(bodies(posts, "/v1/logs"), [{
    resourceLogs: [{
      resource,
      scopeLogs: [{
        scope,
        logRecords: [{
          timeUnixNano: later, observedTimeUnixNano: later, severityNumber: 13, severityText: "WARN", body: { stringValue: "slow" },
          attributes: [{ key: "attempt", value: { intValue: "2" } }], traceId: root.traceId, spanId: root.spanId,
        }],
      }],
    }],
  }], "log payload");
  check(posts.every((post) => post.headers.get("authorization") === "Bearer s3cret"), "the auth header is unwrapped");
}

// Server exporter: delivery.
const exporterFor = (fetch: ReturnType<typeof collector>["fetch"], now?: () => number) =>
  createServerExporter({ endpoint: "http://collector", flushIntervalMs: 0, fetch, now });
{
  const { posts, fetch } = collector();
  const exporter = exporterFor(fetch);
  for (const size of [2000, 10]) {
    exporter.recordSpan({ name: "x".repeat(200), attributes: { payload: "x".repeat(size) } });
    await exporter.flushAsync();
  }
  equal(posts.map((post) => post.headers.get("content-encoding")), ["gzip", null], "only a batch over 1 KiB is compressed");
}
{
  let hits = 0;
  const exporter = exporterFor(collector(() => (hits++, Response.json({ partialSuccess: { rejectedSpans: "1" } }))).fetch);
  for (const name of ["a", "b", "c"]) exporter.recordSpan({ name });
  await exporter.flushAsync();
  await exporter.flushAsync();
  const { exportedSpans, partialRejected } = exporter.stats();
  equal({ hits, exportedSpans, partialRejected }, { hits: 1, exportedSpans: 2, partialRejected: 1 }, "a partial success is not sent again");
}
{
  let hits = 0, now = 10_000;
  const reply = () => (++hits === 1 ? new Response("{}", { status: 429, headers: { "retry-after": "2" } }) : undefined);
  const exporter = exporterFor(collector(reply).fetch, () => now);
  exporter.recordSpan({ name: "retry" });
  const seen: Array<[hits: number, queued: number]> = [];
  for (const wait of [0, 1999, 2]) {
    now += wait;
    await exporter.flushAsync();
    seen.push([hits, exporter.stats().queuedSpans]);
  }
  equal(seen, [[1, 1], [1, 1], [2, 0]], "Retry-After holds the queue back");
}
for (const last of ["flushAsync", "shutdown"] as const) {
  const arrived = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const { posts, fetch } = collector(async () => { arrived.resolve(); await release.promise; return undefined; });
  const exporter = exporterFor(fetch);
  exporter.counterInc("m", 1);
  const first = exporter.flushAsync();
  await arrived.promise;
  exporter.counterInc("m", 1);
  const second = exporter[last]();
  release.resolve();
  await Promise.all([first, second]);
  await exporter.flushAsync();
  const sent = bodies(posts, "/v1/metrics").map((body) => body.resourceMetrics[0].scopeMetrics[0].metrics[0].sum.dataPoints[0].asInt);
  equal(sent, ["1", "2"], `${last} sends a metric recorded during a flush, once`);
}
{
  const { paths, fetch } = collector((path) => (path === "/v1/traces" ? new Response("{}", { status: 503 }) : undefined));
  const exporter = exporterFor(fetch);
  exporter.recordSpan({ name: "s" });
  exporter.counterInc("c");
  exporter.recordLog("INFO", "l");
  const { ok, stats } = await exporter.flushAsync();
  equal([ok, stats.queuedSpans, paths()], [false, 1, ["/v1/metrics", "/v1/logs"]], "failing traces do not block metrics or logs");
}
{
  const exporter = exporterFor(collector(() => new Promise((done) => { setTimeout(done, 200); })).fetch);
  exporter.recordSpan({ name: "hang" });
  const { ok, timedOut } = await exporter.shutdown(60);
  equal([ok, timedOut], [false, true], "shutdown gives up on a hung collector");
}
{
  const timers = [{ flushIntervalMs: 60_000 }, { flushIntervalMs: 5000, durableObject: true }].map((options) => {
    const exporter = createServerExporter(options);
    const before = exporter.hasIdleTimer();
    void exporter.shutdown();
    return [before, exporter.hasIdleTimer()];
  });
  equal(timers, [[true, false], [false, false]], "idle timers stop at shutdown and never start in a Durable Object");
  const { paths, fetch } = collector();
  const exporter = exporterFor(fetch);
  exporter.recordSpan({ name: "worker" });
  const waiting: Array<Promise<unknown>> = [];
  void exporter.createWorkersDefer({ waitUntil: (work) => { waiting.push(work); } })();
  await Promise.all(waiting);
  equal([waiting.length, paths()], [1, ["/v1/traces"]], "Workers keep the request alive until the flush is done");
}

// Client exporter.
{
  const { posts, fetch } = collector();
  const page = new EventTarget();
  const listeners: string[] = [];
  let visibilityState: DocumentVisibilityState = "visible";
  const client = createClientExporter({
    endpoint: "http://collector", serviceName: "web", fetch,
    resourceAttrs: { "taut.lock_sha256": "leak", op_key: "leak", region: "eu" },
    document: {
      get visibilityState() { return visibilityState; },
      addEventListener: (type: string, fn: EventListenerOrEventListenerObject) => { listeners.push(type); page.addEventListener(type, fn); },
      removeEventListener: (type: string, fn: EventListenerOrEventListenerObject) => { page.removeEventListener(type, fn); },
    },
  });
  equal(listeners, ["visibilitychange"], "unload listeners would disable the back/forward cache");
  const leaks = { "taut.op_key": "leak", install_id: "leak", secret: { _secret: "leak" }, button: "pay" };
  client.endSpan(client.startSpan("click", { attributes: leaks }));
  client.recordLog("INFO", "clicked", leaks);
  await client.flush();
  equal(posts.map(({ path, keepalive }) => [path, keepalive]), [["/v1/traces", false], ["/v1/logs", false]], "foreground flush");
  check(posts.every(({ text }) => !text.includes("leak") && /"region".*"button"/.test(text)), "the browser never sends identifiers or secrets");

  posts.length = 0;
  for (let i = 0; i < 40; i++) client.recordSpan({ name: `s${i}`, attributes: { text: "🚀".repeat(550) } });
  visibilityState = "hidden";
  page.dispatchEvent(new Event("visibilitychange"));
  for (let i = 0; i < 100 && client.stats().exportedSpans < 41; i++) await new Promise((done) => setTimeout(done, 5));
  const sizes = posts.map((post) => Buffer.byteLength(post.text));
  const sent = bodies(posts, "/v1/traces").flatMap((body) => body.resourceSpans[0].scopeSpans[0].spans);
  check(sent.length === 40 && posts.every((post) => post.keepalive) && Math.max(...sizes) <= MAX_KEEPALIVE_BYTES,
    `a hidden page sends every span in keepalive requests of at most 48 KiB: ${sent.length} spans, ${sizes}`);
  const { chunks, dropped } = chunkKeepalivePayload([{ name: "ok" }, { name: "x".repeat(60_000) }], (spans) => encodeTracePayload(spans));
  equal([chunks.length, dropped], [1, 1], "a span over the keepalive limit is dropped alone");

  client.dispose();
  client.recordSpan({ name: "late" });
  page.dispatchEvent(new Event("visibilitychange"));
  equal(client.stats().queuedSpans, 1, "a disposed exporter stops listening");
}

// Browser relay.
const ORIGIN = "https://app.example";
const emptyLogs = JSON.stringify({ resourceLogs: [] });
const browserPost = (path: string, body: BodyInit = emptyLogs, headers: Record<string, string> = {}) =>
  new Request(ORIGIN + path, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", ...headers }, body });
/** `trustProxy` is missing from the published options type. */
type RelayOptions = OtlpRelayOptions & { trustProxy?: boolean | string };
const relayTo = (fetch: OtlpRelayOptions["fetch"], options: RelayOptions = {}) =>
  createOtlpRelay({ enabled: true, upstream: "http://collector", origins: [ORIGIN], fetch, ...options });
{
  const { posts, fetch } = collector();
  equal((await relayTo(fetch, { enabled: undefined }).handle(browserPost("/v1/logs"))).status, 404, "the relay is off by default");
  const relay = relayTo(fetch, { burst: 100 });
  const { origin: _, ...anonymous } = Object.fromEntries(browserPost("/v1/logs").headers);
  const refused: Array<[status: number, request: Request]> = [
    [404, browserPost("/v1/metrics")],
    [404, browserPost("/v1/../admin")],
    [404, browserPost("/v1/%2e%2e/admin")],
    [404, browserPost("/v1/traces?debug=1")],
    [404, browserPost("/v1/traces/extra")],
    [405, new Request(ORIGIN + "/v1/traces")],
    [405, browserPost("/api/otlp/status")],
    [403, new Request(ORIGIN + "/v1/logs", { method: "POST", headers: anonymous, body: emptyLogs })],
    [403, browserPost("/v1/logs", emptyLogs, { origin: "https://evil.example" })],
    [415, browserPost("/v1/logs", gzipSync(emptyLogs), { "content-encoding": "gzip" })],
    [415, browserPost("/v1/logs", emptyLogs, { "content-type": "text/plain" })],
    [413, browserPost("/v1/logs", "x".repeat(65_537))],
    [400, browserPost("/v1/logs", "{bad")],
  ];
  for (const [status, request] of refused) equal((await relay.handle(request)).status, status, `${request.method} ${request.url}`);
  equal(posts.length, 0, "a refused request never reaches the collector");
}
{
  const { posts, fetch } = collector();
  const relay = relayTo(fetch, { app: "billing", auth: { _secret: "Bearer server" } });
  const attribute = (key: string) => ({ key, value: { stringValue: "v" } });
  const attributes = ["taut.lock_sha256", "op_key", "install_id", ...Array.from({ length: 70 }, (_, i) => `a${i}`)].map(attribute);
  const ids = { traceId: "0123456789abcdef0123456789abcdef", spanId: "0123456789abcdef" };
  const resource = { attributes: [{ key: "service.name", value: { stringValue: "spoofed" } }] };
  const headers = { cookie: "session=1", authorization: "Bearer browser", "x-forwarded-for": "10.0.0.1" };
  const timing = { name: "n", kind: 3, startTimeUnixNano: "1", endTimeUnixNano: "2" };
  const spans = Array.from({ length: 80 }, (_, i) => ({ ...ids, ...timing, evil: 1, ...(i ? {} : { attributes }) }));
  const logRecords = [{ ...ids, timeUnixNano: "1", severityNumber: 13, body: { stringValue: "hello" }, evil: 1, attributes }];
  const responses = [
    await relay.handle(browserPost("/v1/traces", JSON.stringify({ resourceSpans: [{ resource, scopeSpans: [{ spans }] }] }), headers)),
    await relay.handle(browserPost("/v1/logs", JSON.stringify({ resourceLogs: [{ resource, scopeLogs: [{ logRecords }] }] }), headers)),
  ];
  equal(responses.map((response) => response.status), [202, 202], "valid batches");
  equal(posts.map((post) => ["cookie", "authorization", "x-forwarded-for"].map((name) => post.headers.get(name))),
    [[null, "Bearer server", null], [null, "Bearer server", null]], "browser credentials are replaced");
  const kept = { attributes: attributes.slice(3, 67), ...ids };
  const trusted = {
    attributes: [
      { key: "service.name", value: { stringValue: "billing-browser" } },
      { key: "taut.telemetry.source", value: { stringValue: "browser_untrusted" } },
    ],
  };
  const relayed = Array.from({ length: 64 }, (_, i) => ({ ...kept, ...timing, status: { code: 0 }, ...(i ? { attributes: [] } : {}) }));
  equal(bodies(posts, "/v1/traces"), [{ resourceSpans: [{ resource: trusted, scopeSpans: [{ spans: relayed }] }] }],
    "spans are re-encoded, capped at 64 with 64 attributes, and marked as untrusted");
  equal(bodies(posts, "/v1/logs"), [{
    resourceLogs: [{
      resource: trusted,
      scopeLogs: [{ logRecords: [{ ...kept, timeUnixNano: "1", severityNumber: 13, body: { stringValue: "hello" } }] }],
    }],
  }], "logs are re-encoded");
}

// Relay quotas. Every client sends the same body.
const accepted = async () => Response.json({});
interface QuotaCase { name: string; options: RelayOptions; clients: Array<{ forwarded?: string; socket?: string }>; statuses: number[] }
const quotas: QuotaCase[] = [
  { name: "forwarded addresses are not trusted", options: {}, clients: [{ forwarded: "1.1.1.1" }, { forwarded: "2.2.2.2" }], statuses: [202, 429] },
  {
    name: "trustProxy must be exactly true", options: { trustProxy: "true" },
    clients: [{ forwarded: "1.1.1.1" }, { forwarded: "2.2.2.2" }], statuses: [202, 429],
  },
  {
    name: "a trusted proxy separates clients", options: { trustProxy: true },
    clients: [{ forwarded: "1.1.1.1" }, { forwarded: "1.1.1.1" }, { forwarded: "2.2.2.2" }], statuses: [202, 429, 202],
  },
  {
    name: "sockets separate clients", options: {},
    clients: [{ socket: "10.0.0.1", forwarded: "1.1.1.1" }, { socket: "10.0.0.1", forwarded: "2.2.2.2" }, { socket: "10.0.0.2" }],
    statuses: [202, 429, 202],
  },
];
for (const { name, options, clients, statuses } of quotas) {
  const relay = relayTo(accepted, { burst: 1, rps: 1e-4, ...options });
  const seen: number[] = [];
  for (const { forwarded, socket } of clients) {
    const request = browserPost("/v1/logs", emptyLogs, forwarded ? { "x-forwarded-for": forwarded } : {});
    if (socket) Object.defineProperty(request, "socket", { value: { remoteAddress: socket } });
    seen.push((await relay.handle(request)).status);
  }
  equal(seen, statuses, name);
}
{
  let now = 1_700_000_000_000;
  const send = async (relay: ReturnType<typeof relayTo>, headers = {}) => (await relay.handle(browserPost("/v1/logs", emptyLogs, headers))).status;
  const limited = relayTo(accepted, { burst: 2, rps: 1, now: () => now });
  const burst = [await send(limited), await send(limited), await send(limited)];
  now += 1000;
  equal([...burst, await send(limited), await send(limited)], [202, 202, 429, 202, 429], "the token bucket refills at rps");

  const daily = relayTo(accepted, { daily: emptyLogs.length, now: () => now });
  equal((await Promise.all([send(daily), send(daily)])).sort(), [202, 429], "simultaneous requests share the daily byte budget");
  now += 86_400_000;
  equal(await send(daily), 202, "the byte budget starts again the next day");

  const many = relayTo(accepted, { burst: 1, rps: 1e-4, key: (request) => request.headers.get("x-key") ?? "" });
  for (const key of ["oldest", "victim", ...Array.from({ length: 4095 }, (_, i) => `k${i}`)]) await send(many, { "x-key": key });
  equal([await send(many, { "x-key": "victim" }), await send(many, { "x-key": "oldest" })], [429, 202], "a full bucket table evicts only the oldest");
}
{
  let probes = 0, now = 0;
  const relay = relayTo(async () => (probes++, new Response(null, { status: now ? 503 : 200 })), { now: () => now });
  const status = async () => {
    const response = await relay.handle(new Request(ORIGIN + "/api/otlp/status"));
    return `${response.headers.get("cache-control")} ${await response.text()}`;
  };
  equal(new Set(await Promise.all(Array.from({ length: 100 }, status))), new Set(['no-store {"accepting":true}']), "status");
  now = 29_999;
  equal([await status(), probes], ['no-store {"accepting":true}', 1], "one probe serves every client for 30 s");
  now = 30_000;
  equal([await status(), probes], ['no-store {"accepting":false}', 2], "a failed probe is reported");
}

// Failures that need a real connection: a redirect, a leaking error page and a hung probe.
{
  const server = createServer((request, response) => {
    if (request.method === "HEAD") return;
    if (request.url === "/v1/logs") response.writeHead(302, { location: "/v1/elsewhere" }).end();
    else response.writeHead(request.url === "/v1/traces" ? 500 : 200).end("http://10.9.8.7:4318/internal");
  });
  await new Promise<void>((done) => { server.listen(0, "127.0.0.1", done); });
  const upstream = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const relay = relayTo(undefined, { upstream, probe: 50 });
  const redirected = await relay.handle(browserPost("/v1/logs"));
  equal([redirected.status, await redirected.text()], [502, "{}"], "a collector redirect is not followed");
  const failed = await relay.handle(browserPost("/v1/traces", JSON.stringify({ resourceSpans: [] })));
  equal([failed.status, await failed.text()], [502, "{}"], "a collector error is not shown to the browser");
  equal(await (await relay.handle(new Request(ORIGIN + "/api/otlp/status"))).json(), { accepting: false }, "a hung probe times out");
  server.closeAllConnections();
  server.close();
}
