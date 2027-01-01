/** examples/workshop-otel: the compiled app behind its HTTP server, with a real collector. */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { assert, check, mkTmp, parseBin, REPO_ROOT, run } from "./helpers/harness.ts";
import { equal } from "./helpers/equal.ts";
import { createWorkshopOtelServer, startWorkshopOtelServer } from "../../examples/workshop-otel/server.mjs";
import { createClientExporter } from "../../packages/taut-otel/runtime/otel_client.mjs";
import { parsePrometheusText, renderPrometheusText } from "../../packages/taut-prom/runtime/taut_prom.mjs";

const EXAMPLE = join(REPO_ROOT, "examples/workshop-otel");
const ORIGIN = "https://workshop.local";

interface Attribute { key: string; value: { stringValue?: string; boolValue?: boolean } }
interface SpanId { traceId: string; spanId: string }
interface Span extends SpanId { name: string; parentSpanId?: string; attributes: Attribute[]; links?: SpanId[] }
interface Payload {
  resourceSpans?: Array<{ scopeSpans: Array<{ spans: Span[] }> }>;
  resourceLogs?: Array<{ scopeLogs: Array<{ logRecords: Array<{ body: { stringValue: string } }> }> }>;
}

/** `hang` never answers. */
async function startCollector(mode: "answer" | "hang" = "answer") {
  const payloads: Payload[] = [];
  const server = createServer(async (request, response) => {
    if (mode === "hang") return;
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    if (request.method === "POST") {
      const text = request.headers["content-encoding"] === "gzip" ? gunzipSync(bytes) : bytes;
      payloads.push(JSON.parse(text.toString()));
    }
    response.end("{}");
  });
  await new Promise<void>((done) => { server.listen(0, "127.0.0.1", done); });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    payloads,
    spans: () => payloads.flatMap((payload) => payload.resourceSpans ?? []).flatMap((entry) => entry.scopeSpans).flatMap((entry) => entry.spans),
    logs: () => payloads.flatMap((payload) => payload.resourceLogs ?? []).flatMap((entry) => entry.scopeLogs)
      .flatMap((entry) => entry.logRecords).map((record) => record.body.stringValue),
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

const vote = (optionId: string, headers: Record<string, string> = {}): RequestInit =>
  ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ optionId }) });
const tally = async (response: Response) => {
  const { poll } = await response.json() as { poll: { totalVotes: number; revision: number } };
  return [poll.totalVotes, poll.revision];
};

const out = mkTmp();
const built = run(parseBin(), ["build", "--js", "--no-cache", EXAMPLE, "--out", out]);
assert(built.status === 0, `build failed: ${built.stdout}${built.stderr}`);
const compiledApp = await import(pathToFileURL(join(out, "WorkshopOtel.App.mjs")).href);
const compiledServices = await import(pathToFileURL(join(out, "_taut_services.mjs")).href);

// The compiled app: decorated layers, filtered logs and metrics.
{
  const flow = compiledApp.run_decorated_vote_flow(2);
  assert(flow.ok, `vote failed: ${JSON.stringify(flow)}`);
  const { total_votes, revision, debug_enabled, info_enabled, metrics_snapshot } = flow.value;
  equal({ total_votes, revision, debug_enabled, info_enabled }, { total_votes: 1, revision: 2, debug_enabled: false, info_enabled: true }, "vote");
  const spans: Array<{ name: string; traceId: string; spanId: string; parentSpanId: string }> = compiledServices.getSimSpans();
  const root = spans.find((span) => span.name === "workshop.http.vote");
  const children = spans.filter((span) => span.name.startsWith("db."));
  check(root && children.length >= 4 && children.every((span) => span.traceId === root.traceId && span.parentSpanId === root.spanId),
    `TracedDb spans are children of the request: ${JSON.stringify(spans)}`);
  const logs: Array<{ level: string; message: string; trace_id: string }> = compiledServices.getSimLogs();
  check(logs.every((log) => log.level !== "debug") && logs.some((log) => log.message === "workshop_vote_committed" && log.trace_id === root?.traceId),
    `FilteredLog drops debug and keeps the trace id: ${JSON.stringify(logs)}`);
  const samples = parsePrometheusText(renderPrometheusText(metrics_snapshot)).samples
    .map(({ name, labels, value }) => [name, labels.option ?? labels.msg, value]);
  for (const expected of [["workshop_votes_total", "otel", 1], ["machine_transitions_total", "cast_vote", 1]]) {
    check(samples.some((sample) => String(sample) === String(expected)), `taut-prom renders ${expected}: ${JSON.stringify(samples)}`);
  }
  const max = Number.MAX_SAFE_INTEGER;
  for (const [taut, z3, otel, rev] of [[max, 0, 0, 1], [1, max - 1, 0, 1], [1, 1, 1, max], [-1, 0, 0, 1]]) {
    const refused = compiledApp.run_decorated_vote_flow_with_state(0, taut, z3, otel, rev, false);
    equal(refused.ok || refused.error.kind, "WorkshopOtel.App.WorkshopVoteError.InvalidCount", `votes ${[taut, z3, otel]}, revision ${rev}`);
  }
  const last = compiledApp.run_decorated_vote_flow_with_state(1, max - 2, 0, 1, max - 1, false);
  equal(last.ok && [last.value.total_votes, last.value.revision], [max, max], "the last vote and revision that fit");
}

// The compiled server: spans, metrics, relay and shutdown, seen from the collector.
{
  const collector = await startCollector();
  const server = await startWorkshopOtelServer({
    collectorEndpoint: collector.url, compiledOutDir: out, allowedOrigins: [ORIGIN], metricsBearerToken: "scrape", maxSseSubscribers: 2,
  });
  const get = (path: string, init?: RequestInit) => fetch(server.baseUrl + path, init);
  const remote = { traceId: "0123456789abcdef0123456789abcdef", spanId: "fedcba9876543210" };
  const headers = { traceparent: `00-${remote.traceId}-${remote.spanId}-01`, tracestate: "vendor=1" };

  const viewer = await get("/api/poll/stream", { headers });
  const reader = viewer.body!.pipeThrough(new TextDecoderStream()).getReader();
  let events = (await reader.read()).value ?? "";
  equal(await tally(await get("/api/vote", vote("z3", headers))), [1, 2], "first vote");
  events += (await reader.read()).value;
  equal(await tally(await get("/api/vote", vote("taut"))), [2, 3], "second vote");
  check(events.match(/^event: poll$/gm)?.length === 2 && events.includes('"totalVotes":1'), `the stream shows the vote: ${events}`);
  check(!/trace|0123456789abcdef|fedcba98/i.test(events + JSON.stringify([...viewer.headers])), "public viewers never see a voter's trace");
  equal((await get("/api/poll")).status, 200, "poll");

  const second = await server.app.fetch(new Request("http://localhost/api/poll/stream"));
  equal((await server.app.fetch(new Request("http://localhost/api/poll/stream"))).status, 503, "the subscriber limit holds");
  await second.body?.cancel();
  const reopened = await server.app.fetch(new Request("http://localhost/api/poll/stream"));
  equal(reopened.status, 200, "a closed stream frees its place");
  await reopened.body?.cancel();
  await reader.cancel();

  const browser = createClientExporter({ endpoint: `${server.baseUrl}/api/otlp`, headers: { origin: ORIGIN }, document: null });
  equal(await browser.checkStatus(), { accepting: true }, "collector status");
  browser.endSpan(browser.startSpan("browser.view"));
  browser.recordLog("INFO", "browser_log");
  await browser.flush();
  const relayPost = (body: string): RequestInit => ({ method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body });
  equal((await get("/api/otlp/v1/metrics", relayPost("{}"))).status, 404, "the relay takes no metrics");
  equal((await get("/api/otlp/v1/traces?x=1", relayPost("{}"))).status, 404, "the relay takes no query");
  equal((await get("/api/otlp/v1/traces", relayPost("x".repeat(70_000)))).status, 413, "a large body gets an answer, not a reset");

  const requests = [["TRACE /api/poll HTTP/1.1\r\nHost: localhost", 405], ["GET /api/poll HTTP/1.1\r\nHost: bad host:x", 400]] as const;
  for (const [request, status] of requests) {
    const reply = await new Promise<string>((done, fail) => {
      const socket = connect(server.port, server.host, () => { socket.write(`${request}\r\nConnection: close\r\n\r\n`); });
      let text = "";
      socket.on("data", (chunk) => { text += chunk; }).on("end", () => { done(text); }).on("error", fail);
    });
    check(reply.startsWith(`HTTP/1.1 ${status}`), `${request}: ${reply.slice(0, 80)}`);
  }

  const scrape = async (authorization: string) => get("/metrics", { headers: { authorization } });
  equal((await scrape("Bearer wrong")).status, 401, "metrics need the token");
  const scraped = parsePrometheusText(await (await scrape("Bearer scrape")).text());
  const names = new Set(scraped.samples.map((sample) => sample.name));
  const expected = ["workshop_votes_total", "machine_transitions_total", "workshop_request_duration_ms_bucket", "taut_pool_capacity"];
  check(scraped.hasEof && expected.every((name) => names.has(name)), `scraped metrics: ${[...names]}`);

  const report = await server.shutdown();
  equal(typeof report === "number" ? report : report.exitCode, 0, "shutdown");
  const spans = collector.spans();
  const named = (name: string) => spans.filter((span) => span.name === name);
  const [cast] = named("workshop.cast_vote"), [poll] = named("workshop.get_poll"), [snapshot] = named("poll.snapshot.read");
  assert(cast && poll && snapshot, `missing spans: ${spans.map((span) => span.name)}`);
  equal([cast.traceId === remote.traceId, cast.parentSpanId, cast.links], [false, undefined, [remote]], "a remote parent is only linked");
  equal([snapshot.traceId, snapshot.parentSpanId], [poll.traceId, poll.spanId], "the snapshot span is a child of its request");
  check(spans.some((span) => span.parentSpanId === cast.spanId && span.attributes.some(({ key }) => key === "taut.compiled_traced_db")),
    "the compiled app's database spans reach the collector");
  equal([named("workshop.layer.teardown").length, named("browser.view").length], [1, 1], "teardown and browser spans");
  check(["browser_log", "workshop_layer_teardown_complete"].every((log) => collector.logs().includes(log)), "the flush runs after the layers stop");
  collector.close();
}

// Two servers share the compiled modules, not their state. Nothing is recorded when sampling is off.
for (const name of ["first", "second"]) {
  compiledServices.resetSimTraces();
  const app = createWorkshopOtelServer({
    compiledApp, compiledServices, samplerKind: "off", samplerBurst: 0, samplerMaxPerSec: 0, fetch: async () => new Response("{}"),
  });
  const request = (option: string) => app.fetch(new Request("https://example.org/api/vote", vote(option)));
  equal([await tally(await request("taut")), await tally(await request("z3"))], [[1, 2], [2, 3]], `${name} server`);
  equal([app.exporter.stats().queuedSpans, compiledServices.getSimSpans().length], [0, 0], `${name} server records no spans`);
  equal((await app.fetch(new Request("https://example.org/metrics"))).status, 403, "metrics are closed until configured");
  await app.shutdown();
}

// A hung collector fails no request and does not keep the process from stopping.
{
  const collector = await startCollector("hang");
  const child = spawn(process.execPath, [join(EXAMPLE, "server.mjs")], {
    env: { ...process.env, PORT: "0", OTEL_EXPORTER_OTLP_ENDPOINT: collector.url, OTEL_FLUSH_TIMEOUT_MS: "250", SERVER_DRAIN_TIMEOUT_MS: "1000" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = new Promise<number | null>((done) => { child.once("exit", done); });
  const started = await new Promise<string>((done) => { child.stdout.once("data", (line) => { done(String(line)); }); });
  const { url } = JSON.parse(started) as { url: string };
  equal([(await fetch(`${url}/api/vote`, vote("taut"))).status, (await fetch(`${url}/api/poll`)).status], [200, 200], "requests during an outage");
  child.kill("SIGTERM");
  equal(await exited, 0, "exit code after SIGTERM");
  collector.close();
}
