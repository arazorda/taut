/** Std.Log, Std.Trace and Std.Metrics: compiled layers and decorators, and the live pipelines behind them. */
import { check } from "./helpers/harness.ts";
import { equal } from "./helpers/equal.ts";
import { build, load, project, refuses } from "./helpers/project.ts";
import { createServerExporter } from "../../packages/taut-otel/runtime/otel_server.mjs";
import { renderPrometheusText } from "../../packages/taut-prom/runtime/taut_prom.mjs";
import { runSimulation } from "../../std/runtime/_taut_sim.mjs";

interface Span {
  name: string; traceId: string; spanId: string; parentSpanId: string | null; kindName: string; outcome: string; status: string;
  otlpStatus: { code: number }; attrs: Record<string, unknown>; links: Array<{ traceId: string; spanId: string }>;
  startMs: number; endMs: number; events: Array<{ timestamp_ms: number }>;
}
interface LogRecord { level: string; message: string; fields: Record<string, unknown>; trace_id?: string; span_id?: string }

const out = build(project([`module App.Telemetry
realm server

import Core.Array
import Core.Option
import Core.Time
import Std.Clock
import Std.Host.Server
import Std.Http
import Std.HttpClient
import Std.Log
import Std.Metrics
import Std.Sql
import Std.Trace

pub error Refused =
  | Invalid(Secret(Text))

fn active() -> Text uses { Std.Trace.Trace } = match Std.Trace.current_context() {
  None => "none",
  Some(c) => c.trace_id,
}

-- Every record carries the trace that was active in Taut when it was written.
fn say(message: StaticText) -> Unit uses { Std.Log.Log, Std.Trace.Trace } =
  Std.Log.Log.info(message: message, fields: [Std.Log.field_static(key: "active", value: active())])

fn overlapping() -> Unit uses { Std.Log.Log, Std.Trace.Trace, Async } = {
  say(message: "before")
  let a = with_scope(fn(s) => {
    let a = Scope.spawn(s, fn() => Std.Trace.with_span(name: "a", attrs: [], body: fn() =>
      Std.Log.with_field(key: "fiber", value: "a", body: fn() => {
        Scope.sleep(10).await
        say(message: "a")
      }).await).await)
    let quiet = Scope.spawn(s, fn() => Std.Trace.without_tracing(body: fn() => {
      Scope.sleep(15).await
      Std.Trace.with_span(name: "hidden", attrs: [], body: fn() => say(message: "quiet"))
    }).await)
    let r = Std.Trace.with_span(name: "b", attrs: [], body: fn() =>
      Std.Log.with_field(key: "fiber", value: "b", body: fn() => {
        let child = Scope.spawn(s, fn() => {
          Scope.sleep(8).await
          say(message: "b spawned")
        })
        Scope.sleep(5).await
        Std.Trace.with_span(name: "b child", attrs: [], body: fn() => say(message: "b child"))
        Scope.sleep(20).await
        say(message: "b resumed")
        Task.join(child).await
      }).await).await
    Task.join(quiet).await
    Task.join(a).await
  }).await
  say(message: "after")
}

pub export fn sim_overlapping() -> Unit uses { Async } =
  with_layer(Std.Trace.SimTrace, fn() => with_layer(Std.Log.SimLog, fn() => overlapping().await))

pub export fn live_overlapping() -> Unit uses { Async, Host } =
  with_layer(Std.Host.Server.LiveTrace, fn() => with_layer(Std.Host.Server.LiveLog, fn() => overlapping().await))

pub export fn log_layer_inside_span() -> Unit uses { Async } =
  with_layer(Std.Trace.SimTrace, fn() => Std.Trace.with_span(name: "outer", attrs: [], body: fn() =>
    with_layer(Std.Log.SimLog, fn() => {
      Scope.sleep(1).await
      say(message: "inner")
    }).await).await)

pub export fn fields() -> Unit = with_layer(Std.Log.SimLog, fn() => {
  Std.Log.with_fields(
    fields: [Std.Log.field_static(key: "env", value: "prod"), Std.Log.field_static(key: "authorization", value: "Bearer CANARY")],
    body: fn() => Std.Log.with_field(key: "env", value: "canary", body: fn() =>
      Std.Log.Log.info(message: "nested", fields: [Std.Log.field_static_int(key: "attempt", value: 2)])),
  )
  let _ = try {
    Std.Log.with_field(key: "leaked", value: "fail", body: fn() => fail Refused.Invalid(Secret.wrap("x")))
  } catch {
    Refused.Invalid(_) => (),
  }
  Std.Log.Log.info(message: "after a failure", fields: [])
})

pub export fn fields_then_trap(zero: Int) -> Int =
  with_layer(Std.Log.SimLog, fn() => Std.Log.with_field(key: "leaked", value: "trap", body: fn() => 10 / zero))

fn every_level(zero: Int) -> Array(Bool) uses { Std.Log.Log } = {
  Std.Log.Log.info(message: "info", fields: [])
  Std.Log.Log.err(message: "err", fields: [])
  Std.Log.Log.emit(level: Std.Log.LogLevel.Info, message: "emit info", fields: [])
  Std.Log.Log.emit(level: Std.Log.LogLevel.Warn, message: "emit warn", fields: [])
  Std.Log.debug_with(message: "lazy debug", fields_thunk: fn() => [Std.Log.field_static_int(key: "q", value: 100 / zero)])
  Std.Log.warn_with(message: "lazy warn", fields_thunk: fn() => [Std.Log.field_static_int(key: "q", value: 42)])
  [Std.Log.enabled(level: Std.Log.LogLevel.Info), Std.Log.enabled(level: Std.Log.LogLevel.Warn)]
}

pub export fn levels(zero: Int) -> Array(Bool) = with_layer(Std.Log.SimLog, fn() => every_level(zero: zero))

pub export fn filtered_levels(zero: Int) -> Array(Bool) =
  with_layer(Layer.decorate(Std.Log.SimLog, Std.Log.FilteredLog(Std.Log.LogLevel.Warn)), fn() => every_level(zero: zero))

pub export fn linked() -> Text = with_layer(Std.Trace.SimTrace, fn() => {
  let published = Std.Trace.with_span_opts(
    name: "publish", kind: Std.Trace.SpanKind.Producer, links: [], attrs: [],
    body: fn() => Std.Trace.current_context(),
  )
  Std.Trace.with_span_opts(
    name: "consume", kind: Std.Trace.SpanKind.Consumer, links: match published {
      None => [],
      Some(c) => [Std.Trace.span_link_from_context(ctx: c)],
    }, attrs: [],
    body: fn() => match Std.Trace.current_context() {
      None => "none",
      Some(c) => Std.Trace.format_traceparent(ctx: c),
    },
  )
})

pub export fn traceparent_roundtrips(raw: Text) -> Bool = match Std.Trace.parse_traceparent(raw: raw) {
  None => false,
  Some(c) => Std.Trace.format_traceparent(ctx: c) == raw,
}

fn kind_named(kind: Text) -> Std.Trace.SpanKind =
  if kind == "Client" { Std.Trace.SpanKind.Client } else if kind == "Server" { Std.Trace.SpanKind.Server } else { Std.Trace.SpanKind.Internal }

pub export fn failed(kind: Text, status: Int) -> Unit = with_layer(Std.Trace.SimTrace, fn() => try {
  Std.Trace.with_span_opts(name: "op", kind: kind_named(kind: kind), links: [], attrs: [], body: fn() => {
    Std.Trace.set_attr(attr: Std.Trace.attr_static_int(key: "http.response.status_code", value: status))
    fail Refused.Invalid(Secret.wrap("CANARY"))
  })?
} catch {
  Refused.Invalid(_) => (),
})

pub export fn trapped(zero: Int) -> Int =
  with_layer(Std.Trace.SimTrace, fn() => Std.Trace.with_span(name: "op", attrs: [], body: fn() => 10 / zero))

fn slow() -> Int uses { Std.Trace.Trace, Async } = Std.Trace.with_span(name: "op", attrs: [], body: fn() => {
  Scope.sleep(500).await
  1
}).await

pub export fn timed_out() -> Int uses { Async } =
  with_layer(Std.Trace.SimTrace, fn() => Scope.timeout(5, fn() => slow().await).await)

pub export fn abortable() -> Int uses { Async } = with_layer(Std.Trace.SimTrace, fn() => slow().await)

-- A user's own tracer. It reports what it receives through the log.
layer LoggingTrace provides { Std.Trace.Trace } uses { Std.Log.Log } = provide {
  Std.Trace.Trace: {
    start_span: fn(name: StaticText, attrs: Array(Std.Trace.TraceAttr)) => {
      Std.Log.Log.info(message: name, fields: [])
      Std.Trace.SpanHandle { tracer_id: 1, trace_id: "11111111111111111111111111111111", span_id: "2222222222222222" }
    },
    end_span: fn(handle: Std.Trace.SpanHandle, status: Std.Trace.SpanStatus) => match status {
      Std.Trace.SpanStatus.Ok => Std.Log.Log.info(message: "ok", fields: []),
      Std.Trace.SpanStatus.Error(_) => Std.Log.Log.info(message: "error", fields: []),
    },
    record_event: fn(handle: Std.Trace.SpanHandle, name: StaticText, attrs: Array(Std.Trace.TraceAttr)) => (),
    current_traceparent: fn() => Std.Trace.Traceparent.NoTraceparent,
  },
}

pub export fn custom_tracer() -> Unit uses { Async } =
  with_layer(Std.Log.SimLog, fn() => with_layer(LoggingTrace, fn() => {
    Std.Trace.with_span(name: "outer", attrs: [], body: fn() => {
      Scope.sleep(1).await
      Std.Trace.with_span(name: "inner", attrs: [], body: fn() => ())
    }).await
    let _ = try {
      Std.Trace.with_span(name: "failing", attrs: [], body: fn() => fail Refused.Invalid(Secret.wrap("x")))?
    } catch {
      Refused.Invalid(_) => (),
    }
  }).await)

fn measure() -> Std.Metrics.MetricsSnapshot uses { Std.Metrics.Metrics } = {
  Std.Metrics.counter_inc_static(name: "hits_total", delta: 3, labels: [Std.Metrics.static_label(key: "method", value: "GET")])
  Std.Metrics.gauge_set_static(name: "depth", value: 14.0, labels: [])
  Std.Metrics.histogram_observe_static(name: "ms", value: 4.0, labels: [])
  Std.Metrics.histogram_observe_static(name: "ms", value: 42.0, labels: [])
  Std.Metrics.snapshot()
}

pub export fn sim_metrics() -> Std.Metrics.MetricsSnapshot = with_layer(Std.Metrics.SimMetrics, fn() => measure())

pub export fn live_metrics() -> Std.Metrics.MetricsSnapshot uses { Host } = with_layer(Std.Host.Server.LiveMetrics, fn() => measure())

pub export fn count_user(id: Text) -> Std.Metrics.MetricStats = with_layer(Std.Metrics.SimMetrics, fn() => {
  Std.Metrics.Metrics.counter_inc(name: "users", delta: 1, labels: [Std.Metrics.dynamic_label(key: "id", value: id)])
  Std.Metrics.Metrics.flush()
  Std.Metrics.stats()
})

-- The same work with and without telemetry must give the same answer.
fn work() -> Int uses { Std.Clock.Clock, Std.Log.Log, Std.Trace.Trace, Std.Metrics.Metrics, Async } =
  Std.Trace.with_span(name: "work", attrs: [], body: fn() => {
    say(message: "start")
    Scope.sleep(10).await
    let _ = measure()
    Core.Time.instant_to_ms(t: Std.Clock.Clock.now())
  }).await

pub export fn observed(traced: Bool) -> Int uses { Async } =
  with_layer(Std.Clock.SimClock, fn() => with_layer(Std.Log.SimLog, fn() => with_layer(Std.Trace.SimTrace, fn() =>
    with_layer(Std.Metrics.SimMetrics, fn() => if traced {
      work().await
    } else {
      Std.Trace.without_tracing(body: fn() => work().await).await
    }))))

pub struct Item {
  id: Int,
  sku: Text,
}

pub error Rejected =
  | Duplicate

fn insert(id: Int, sku: Text) -> Int fails Rejected uses { Std.Sql.Db, Write } = try {
  Std.Sql.execute(q: Std.Sql.write(
    sql: "INSERT INTO items (id, sku) VALUES (?, ?)", params: [Std.Sql.SqlParam.Int(id), Std.Sql.SqlParam.Text(sku)],
  ))?
} catch {
  Std.Sql.SqlError.ConstraintViolation(_) => fail Rejected.Duplicate,
  Std.Sql.SqlError.ReadOnlyViolation(_) | Std.Sql.SqlError.SyntaxError(_) | Std.Sql.SqlError.Decode(_) | Std.Sql.SqlError.NotFound
  | Std.Sql.SqlError.MultipleRows(_) | Std.Sql.SqlError.TransactionError(_) | Std.Sql.SqlError.MigrationTampered(_, _)
  | Std.Sql.SqlError.MigrationMissing(_, _) | Std.Sql.SqlError.MigrationError(_) | Std.Sql.SqlError.DriverError(_) => 0,
}

fn queries(sku: Text) -> Int fails { Std.Sql.SqlError, Rejected } uses { Std.Sql.Db, Std.Log.Log, Write } = {
  Std.Sql.migrate(migrations: [
    Std.Sql.Migration { version: 1, name: "items", sql: "CREATE TABLE items (id INTEGER PRIMARY KEY, sku TEXT UNIQUE)" },
  ])?
  let by_id = Std.Sql.read(sql: "SELECT id, sku FROM items WHERE id = ?", params: [Std.Sql.SqlParam.Int(1)])
  let _ = Std.Sql.transaction(body: fn(tx) => {
    Std.Sql.after_commit(tx: tx, f: fn() => Std.Log.Log.info(message: "committed", fields: []))
    insert(id: 1, sku: sku)?
  })?
  let _ = Std.Sql.all(q: by_id, row: Item.schema)?
  let _ = Std.Sql.maybe_one(q: by_id, row: Item.schema)?
  let _ = Std.Sql.one(q: by_id, row: Item.schema)?
  insert(id: 2, sku: sku)?
}

pub export fn traced_sql(sku: Text) -> Int fails { Std.Sql.SqlError, Rejected } uses { Write } =
  with_layer(Std.Log.SimLog, fn() => with_layer(Std.Trace.SimTrace, fn() =>
    Std.Trace.with_span(name: "request", attrs: [], body: fn() =>
      with_scoped_layer(Layer.decorate(Std.Sql.MemoryDb, Std.Sql.TracedDb), fn() => queries(sku: sku)?)?)?))

pub export fn traced_http(url: Text) -> Unit uses { Async } = with_layer(Std.Trace.SimTrace, fn() =>
  Std.Trace.with_span(name: "request", attrs: [], body: fn() =>
    with_layer(Layer.decorate(Std.Http.SimHttp, Std.Http.TracedHttp), fn() => {
      let _ = Std.Http.request_raw(
        method: Std.Http.HttpMethod.Get, url: url, headers: [("Authorization", "Bearer CANARY")], body: None, idempotency_key: None, timeout_ms: 1000,
      ).await
    }).await).await)

fn without_propagation(config: Std.HttpClient.ClientConfig) -> Std.HttpClient.ClientConfig = Std.HttpClient.ClientConfig {
  attempt_timeout_ms: config.attempt_timeout_ms,
  total_deadline_ms: config.total_deadline_ms,
  max_response_bytes: config.max_response_bytes,
  allow_private_ips: config.allow_private_ips,
  allowed_hosts: config.allowed_hosts,
  max_redirects: config.max_redirects,
  trace_propagation: Std.HttpClient.TracePropagation.Disabled,
}

pub export fn traced_client(url: Text, policy: Text, opt_out: Bool) -> Unit uses { Async, Write, NonIdempotent } =
  with_layer(Std.Trace.SimTrace, fn() => Std.Trace.with_span(name: "request", attrs: [], body: fn() => {
    let propagation = if policy == "same origin" {
      Std.HttpClient.TracePropagation.SameOrigin("https://api.example")
    } else {
      Std.HttpClient.TracePropagation.Allowlist(["https://partner.example"])
    }
    with_layer(Layer.decorate(Std.HttpClient.SimHttpClient, Std.HttpClient.TracedHttpClient(propagation)), fn() => {
      let _ = Std.HttpClient.request(req: Std.HttpClient.ClientRequest {
        method: Std.HttpClient.HttpMethod.Post,
        url: url,
        headers: [("Authorization", "Bearer CANARY")],
        body: None,
        traceparent: None,
        idempotency_key: None,
        config: if opt_out { without_propagation(config: Std.HttpClient.default_config()) } else { Std.HttpClient.default_config() },
      }).await
    }).await
  }).await)
`]));
const app = await load(out, "App.Telemetry.mjs");
const internal = await load(out, "_internal/App.Telemetry.mjs");
/** The compiled function behind an export. A host calls it with a context that can be cancelled or simulated. */
const raw = (name: string, context: unknown, ...args: unknown[]) => internal[`_fn$App_DTelemetry$${name}$raw`](context, ...args);
const { runAsync } = await load(out, "_taut_async.mjs");
const services = await load(out, "_taut_services.mjs");
const http = await load(out, "_taut_http.mjs");
const httpClient = await load(out, "_taut_http_client.mjs");

/** Runs one scenario on fresh simulated services and returns what they recorded. */
async function record(scenario: () => unknown, options: { logMinLevel?: string } = {}) {
  services.resetAllSimServices({ seed: 1, logMinLevel: "debug", ...options });
  let result: unknown;
  try {
    result = await scenario();
  } catch (error) {
    result = { ok: false, error };
  }
  const spans: Span[] = services.getSimSpans(), logs: LogRecord[] = services.getSimLogs();
  return { result: result as { ok: boolean; value?: unknown; error?: { kind: string } }, spans, logs };
}
const messages = (logs: LogRecord[]) => logs.map((log) => log.message);
const NO_CANARY = /^(?!.*CANARY)/s;

// Trace context follows fibers, layers and suppression, both simulated and live through the OTLP exporter.
{
  interface Seen { message: string; traceId?: string; fields: Record<string, unknown> }
  type Node = Pick<Span, "name" | "traceId" | "spanId"> & { parentSpanId?: string | null };
  const verify = (name: string, spans: Node[], logs: Seen[]) => {
    const parents = spans.map((span) => `${span.name} < ${spans.find((parent) => parent.spanId === span.parentSpanId)?.name}`);
    equal(parents.sort(), ["a < undefined", "b < undefined", "b child < b"], `${name} spans`);
    const lines = logs.map(({ message, traceId, fields }) => {
      const span = spans.find((candidate) => candidate.traceId === traceId && !candidate.parentSpanId)?.name;
      return `${message}: span ${span}, fiber ${fields.fiber}, ${fields.active === (traceId ?? "none") ? "same" : "other"} trace`;
    });
    equal(lines.sort(), [
      "a: span a, fiber a, same trace",
      "after: span undefined, fiber undefined, same trace",
      "b child: span b, fiber b, same trace",
      "b resumed: span b, fiber b, same trace",
      "b spawned: span b, fiber b, same trace",
      "before: span undefined, fiber undefined, same trace",
      "quiet: span undefined, fiber undefined, same trace",
    ], `${name} logs carry the trace and the fields of their own fiber`);
  };
  const { spans, logs } = await record(app.sim_overlapping);
  verify("simulated", spans, logs.map(({ message, trace_id, fields }) => ({ message, traceId: trace_id, fields })));

  interface Attribute { key: string; value: { stringValue: string } }
  interface Payload {
    resourceSpans?: Array<{ scopeSpans: Array<{ spans: Node[] }> }>;
    resourceLogs?: Array<{ scopeLogs: Array<{ logRecords: Array<{ body: { stringValue: string }; traceId?: string; attributes: Attribute[] }> }> }>;
  }
  const payloads: Payload[] = [];
  const sink = createServerExporter({
    flushIntervalMs: 0, gzip: false,
    fetch: async (_url, init) => { payloads.push(await new Response(init?.body).json() as Payload); return Response.json({}); },
  });
  services.resetLiveTracing({ sink });
  services.resetLiveLogging({ minLevel: "debug", sink });
  await app.live_overlapping();
  equal((await services.flushTelemetryAsync(2000)).ok, true, "live flush");
  verify("live", payloads.flatMap((payload) => payload.resourceSpans ?? []).flatMap((entry) => entry.scopeSpans[0].spans),
    payloads.flatMap((payload) => payload.resourceLogs ?? []).flatMap((entry) => entry.scopeLogs[0].logRecords).map((entry) => ({
      message: entry.body.stringValue, traceId: entry.traceId,
      fields: Object.fromEntries(entry.attributes.map(({ key, value }) => [key, value.stringValue])),
    })));
  services.resetLiveTracing();
  services.resetLiveLogging();

  const inner = await record(app.log_layer_inside_span);
  equal([inner.logs[0].trace_id, inner.logs[0].fields.active], [inner.spans[0].traceId, inner.spans[0].traceId],
    "a log layer installed inside a span sees the span");
  const custom = await record(app.custom_tracer);
  equal([messages(custom.logs), custom.spans], [["outer", "inner", "ok", "ok", "failing", "error"], []],
    "a custom tracer gets every span once, and the simulated one gets none");
}

// Log fields and levels.
{
  const { logs } = await record(app.fields);
  equal(logs.map((log) => log.fields), [{ env: "canary", authorization: "Secret(<redacted>)", attempt: 2 }, {}],
    "inner fields win, credentials are hidden and a failure drops its fields");
  await record(() => app.fields_then_trap(0));
  app.fields();
  equal(services.getSimLogs()[1].fields, {}, "a trap drops its fields");

  const plain = ["info", "err", "emit info", "emit warn"], warnings = ["err", "emit warn", "lazy warn"];
  const cases = [
    { name: "levels", logMinLevel: "debug", expected: [...plain, "lazy debug", "lazy warn"], enabled: [true, true] },
    { name: "levels", logMinLevel: "warn", expected: warnings, enabled: [false, true] },
    { name: "filtered_levels", logMinLevel: "debug", expected: warnings, enabled: [false, true] },
  ] as const;
  for (const { name, logMinLevel, expected, enabled } of cases) {
    const { result, logs } = await record(() => app[name](0), { logMinLevel });
    equal([messages(logs), result.value], [expected, enabled], `${name} at ${logMinLevel}`);
    equal(logs.at(-1)?.fields, { q: 42 }, "a lazy field is computed when its level is on");
    // The debug field divides by zero. It must not run below its level, nor stop the program at it.
    const trapped = logs.some((log) => "taut.log.thunk_defect" in log.fields);
    equal(trapped, logMinLevel === "debug" && name === "levels", "a trap in a lazy field is recorded");
  }
}

// Spans: links, W3C headers and outcomes.
{
  const { result, spans: [publish, consume] } = await record(app.linked);
  equal([publish.kindName, consume.kindName, consume.links.map(({ traceId, spanId }) => ({ traceId, spanId }))],
    ["Producer", "Consumer", [{ traceId: publish.traceId, spanId: publish.spanId }]], "a consumer links to its producer");
  equal(result.value, `00-${consume.traceId}-${consume.spanId}-01`, "traceparent");
  const trace = "4bf92f3577b34da6a3ce929d0e0e4736", span = "00f067aa0ba902b7";
  const headers = [
    `00-${trace}-${span}-01`, "", `00-${"0".repeat(32)}-${span}-01`, `00-${trace}-${"0".repeat(16)}-01`, `ff-${trace}-${span}-01`,
    `00-${trace.toUpperCase()}-${span}-01`, `00-${"g".repeat(32)}-${span}-01`, `00-${trace}-1234-01`,
  ];
  equal(headers.filter((header) => app.traceparent_roundtrips(header).value), [headers[0]], "only valid traceparent headers are read");

  const cancelled = () => {
    const caller = new AbortController();
    setTimeout(() => { caller.abort(); }, 5);
    return runAsync((context: unknown) => raw("abortable", context), { signal: caller.signal });
  };
  const outcomes: Array<[name: string, scenario: () => unknown, otlp: number, outcome: string, attribute?: [string, unknown]]> = [
    ["failed client call", () => app.failed("Client", 400), 2, "failed", ["taut.error_variant", "App.Telemetry.Refused.Invalid"]],
    ["refused request", () => app.failed("Server", 400), 0, "failed", ["http.response.status_code", 400]],
    ["server error", () => app.failed("Server", 503), 2, "failed", ["http.response.status_code", 503]],
    ["internal failure", () => app.failed("Internal", 503), 0, "failed"],
    ["trap", () => app.trapped(0), 2, "defect", ["taut.defect_tag", "DivByZero"]],
    ["timeout", app.timed_out, 0, "interrupted", ["taut.interrupt_reason", "deadline"]],
    ["cancellation", cancelled, 0, "interrupted", ["taut.interrupt_reason", "caller"]],
  ];
  for (const [name, scenario, otlp, outcome, [key, value] = ["taut.outcome", outcome]] of outcomes) {
    const { spans } = await record(scenario);
    equal(spans.map((span) => [span.otlpStatus.code, span.outcome, span.attrs[key]]), [[otlp, outcome, value]], name);
    check(NO_CANARY.test(JSON.stringify(spans)), `${name} never records the error's payload`);
  }
}

// Std.Sql, Std.Http and Std.HttpClient decorators.
{
  const { result, spans, logs } = await record(() => app.traced_sql("CANARY"));
  equal(result.error?.kind, "App.Telemetry.Rejected.Duplicate", "a constraint failure reaches the caller as its own error");
  const request = spans.at(-1);
  equal(spans.map((span) => [span.name, span.attrs["db.operation"], span.kindName, span.status, span.parentSpanId === request?.spanId]), [
    ["db.exec", "migrate", "Client", "Ok", true],
    ["db.tx", "tx.begin", "Client", "Ok", true],
    ["db.exec", "exec", "Client", "Ok", true],
    ["db.tx", "tx.commit", "Client", "Ok", true],
    ["db.query", "all", "Client", "Ok", true],
    ["db.query", "maybe_one", "Client", "Ok", true],
    ["db.query", "one", "Client", "Ok", true],
    ["db.exec", "exec", "Client", "Error(Std.Sql.SqlError.ConstraintViolation)", true],
    ["request", undefined, "Internal", "Error(App.Telemetry.Rejected.Duplicate)", false],
  ], "database spans");
  equal(logs.map((log) => [log.message, log.trace_id]), [["committed", request?.traceId]], "a commit hook runs in the trace of the request");
  check(!/CANARY|SELECT|INSERT|CREATE/.test(JSON.stringify(spans)), "no SQL text or parameter reaches a span");

  type Reply = { ok: true; status: number; headers: Record<string, string>; bodyText: string } | { ok: false; kind: string; message: string };
  const answered = (status: number): Reply => ({ ok: true, status, headers: {}, bodyText: "CANARY" });
  const replies: Array<[Reply, error?: string]> = [
    [answered(200)], [answered(404), "ClientError"], [answered(503), "ServerError"], [{ ok: false, kind: "timeout", message: "CANARY" }, "Timeout"],
  ];
  for (const [reply, error] of replies) {
    http.setSimHttpHandler(async () => reply);
    const { spans: [call, request] } = await record(() => app.traced_http("https://user:CANARY@api.example/v1/items?key=CANARY#CANARY"));
    equal([call.name, call.kindName, call.otlpStatus.code, call.parentSpanId === request.spanId],
      ["http.client", "Client", error ? 2 : 1, true], "HTTP span");
    equal(call.attrs, {
      "http.request.method": "GET", "url.path": "/v1/items",
      ...(reply.ok && { "http.response.status_code": reply.status }),
      ...(error && { "taut.outcome": "failed", "taut.error_variant": `Std.Http.HttpSpanError.${error}` }),
    }, `HTTP span for ${error ?? "a success"}, without credentials, query or body`);
    check(NO_CANARY.test(JSON.stringify(call)), `no secret in the HTTP span for ${error ?? "a success"}`);
  }
  http.resetSimHttp();

  const calls: Array<[url: string, policy: string, optOut: boolean, propagated: boolean]> = [
    ["https://api.example/v1", "same origin", false, true],
    ["https://api.example/v1", "same origin", true, false],
    ["https://api.example.evil/v1", "same origin", false, false],
    ["https://partner.example/v1", "allowlist", false, true],
    ["https://api.example/v1", "allowlist", false, false],
  ];
  for (const [url, policy, optOut, propagated] of calls) {
    let header: string | undefined;
    httpClient.setSimClientHandler(async (request: { headers: Record<string, string> }) => {
      header = request.headers.traceparent;
      return { ok: true, status: 200, headers: [["content-type", "text/plain"]], body: new TextEncoder().encode("ok") };
    });
    const { spans: [call] } = await record(() => app.traced_client(url, policy, optOut));
    equal(header, propagated ? `00-${call.traceId}-${call.spanId}-01` : undefined, `traceparent for ${url}, ${policy}${optOut ? ", opted out" : ""}`);
  }
  const { spans: [blocked] } = await record(() => app.traced_client("http://169.254.169.254/latest", "same origin", false));
  equal(blocked.attrs["taut.error_variant"], "Std.HttpClient.ClientSpanError.SsrfBlocked", "a blocked address");
  httpClient.resetSimClient();
}

// Metrics.
{
  const buckets = [0, 5, 10, 25, 50, 75, 100, 250, 500, 750, 1000, 2500, 5000, 7500, 10000, "+Inf"];
  const samples = [
    `hits_total{method="GET"} 3`, "depth 14",
    ...buckets.map((bound) => `ms_bucket{le="${bound}"} ${bound === 0 ? 0 : typeof bound === "number" && bound < 42 ? 1 : 2}`),
    "ms_sum 46", "ms_count 2", "# EOF",
  ];
  services.resetSimMetrics();
  services.resetLiveMetrics();
  for (const name of ["sim_metrics", "live_metrics"] as const) {
    const text = renderPrometheusText(app[name]().value, { format: "openmetrics" });
    equal(text.trim().split("\n").filter((line) => line === "# EOF" || !/^#|^taut_metrics/.test(line)), samples, `${name} in OpenMetrics`);
  }

  services.resetLiveMetrics({ maxCardinality: 64 });
  for (const value of [10, 10.5, NaN, Infinity, -Infinity]) {
    services.live_metrics_histogram_observe("ms", value, []);
    services.live_metrics_gauge_set("depth", value, []);
  }
  for (const delta of [5, NaN, Infinity]) services.live_metrics_counter_inc("hits", delta, []);
  // Each label set is its own series, even when a value looks like the separator or the overflow marker.
  const labels: Array<Array<{ key: string; value: string }>> = [
    [{ key: "a", value: "1,b=2" }], [{ key: "a", value: "1" }, { key: "b", value: "2" }], [{ key: "a=1", value: "2" }],
    [{ key: "a", value: "1=2" }], [{ key: "a", value: "1%2Cb%3D2" }], [{ key: "__overflow", value: "true" }],
  ];
  labels.forEach((set, i) => services.live_metrics_counter_inc("labelled", i + 1, set));
  const { counters, gauges, histograms } = services.getLiveMetrics();
  equal([histograms["ms|"].count, histograms["ms|"].sum, gauges["depth|"], counters["hits|"]], [2, 20.5, 10.5, 5], "NaN and infinities are ignored");
  equal([...histograms["ms|"].counts].slice(0, 5), [0, 0, 1, 1, 0], "a bucket includes its upper bound");
  delete counters["hits|"];
  equal(Object.values(counters), [1, 2, 3, 4, 5, 6], "label sets never collide");
  equal(counters["labelled|__overflow=true"], undefined, "a user label is not the overflow series");

  services.resetSimMetrics({ maxCardinality: 3, maxBufferSize: 32 });
  for (const id of ["x".repeat(200), ..."abcdefg"]) app.count_user(id);
  const capped = services.getSimMetrics();
  equal([capped.counters, capped.stats.cardinality_overflow_count],
    [{ [`users|id=${"x".repeat(128)}`]: 1, "users|id=a": 1, "users|id=b": 1, "users|__overflow=true": 5 }, 5], "series and label values are capped");

  services.resetSimMetrics({ maxBufferSize: 5 });
  for (let i = 0; i < 10; i++) services.sim_metrics_counter_inc("hits", 1, []);
  equal([services.getSimMetrics().queueLength, services.sim_metrics_get_stats().dropped_count], [5, 5], "a full queue drops new samples");
  services.resetSimMetrics({ exporter: () => { throw new Error("collector down"); } });
  equal(app.count_user("a").value.dropped_count, 1, "a throwing exporter loses the sample, not the caller");
}

// Export pipelines.
{
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  type Exporter = ((batch: unknown) => unknown) | { export: (batch: unknown) => unknown; flush_async: (deadlineMs: number) => Promise<void> };
  interface Pipeline { reset(exporter: Exporter): void; add(): void; flush(): void; stats(): { exported_count: number; dropped_count: number } }
  const tracer = services.trace_create_live_tracer_state();
  const span = () => services.trace_end_span_owned(tracer, services.trace_start_span_owned(tracer, "op", []), true, "");
  const pipelines: Record<string, Pipeline> = {
    "live trace": {
      reset: (exporter) => services.resetLiveTracing({ maxBuffer: 8, exporter }), add: span,
      flush: services.live_trace_flush, stats: services.getTraceStats,
    },
    "live metrics": {
      reset: (exporter) => services.resetLiveMetrics({ exporter }), add: () => services.live_metrics_counter_inc("hits", 1, []),
      flush: services.live_metrics_flush, stats: services.live_metrics_get_stats,
    },
    "simulated metrics": {
      reset: (exporter) => services.resetSimMetrics({ exporter }), add: () => services.sim_metrics_counter_inc("hits", 1, []),
      flush: services.sim_metrics_flush, stats: services.sim_metrics_get_stats,
    },
  };
  for (const [name, { reset, add, flush, stats }] of Object.entries(pipelines)) {
    const pending: Array<PromiseWithResolvers<void>> = [];
    const exporter = () => {
      const call = Promise.withResolvers<void>();
      pending.push(call);
      return call.promise;
    };
    reset(exporter);
    for (let i = 0; i < 9; i++) {
      add();
      flush();
    }
    let exports = 0;
    for (let call = pending.shift(); call; call = pending.shift()) {
      equal(pending.length, 0, `${name}: one export at a time`);
      exports++;
      call.resolve();
      await tick();
    }
    check(exports > 1 && stats().dropped_count === 0, `${name}: what arrived during an export is exported next (${exports} exports)`);
    for (const settle of ["resolve", "reject"] as const) {
      reset(exporter);
      add();
      flush();
      const stale = pending.shift();
      reset(() => {});
      stale?.[settle](undefined);
      await tick();
      equal([stats().exported_count, stats().dropped_count], [0, 0], `${name}: an export from before a reset is not counted after it (${settle})`);
    }
  }

  const held = Promise.withResolvers<void>();
  services.resetLiveTracing({ maxBuffer: 8, exporter: () => held.promise });
  for (let i = 0; i < 12; i++) span();
  equal(services.getTraceStats(), { exported_count: 0, dropped_count: 3, buffered_count: 8, in_flight: true },
    "a slow trace exporter drops new spans");
  equal((await services.live_trace_flush_async(10)).timedOut, true, "a flush stops waiting at its deadline");
  held.resolve();
  let exported = 0;
  services.resetLiveTracing({ maxBuffer: 8, exporter: () => { exported++; } });
  for (let i = 0; i < 5000; i++) span();
  equal([exported, services.getTraceStats().dropped_count], [5000, 0], "a fast exporter gets every span");

  const batches: unknown[] = [], deadlines: number[] = [];
  const exporter = { export: async (batch: unknown) => { batches.push(batch); }, flush_async: async (ms: number) => { deadlines.push(ms); } };
  services.resetLiveTracing({ exporter });
  services.resetLiveMetrics({ exporter });
  span();
  services.live_metrics_counter_inc("hits", 1, []);
  const { ok } = await services.flushTelemetryAsync(2500);
  equal([ok, batches.length, deadlines], [true, 2, [2500, 2500]], "exporters are flushed with the deadline");
  services.resetLiveMetrics();

  services.resetLiveLogging({ maxBuffer: 4, exporter: () => new Promise(() => {}) });
  for (let i = 0; i < 8; i++) services.live_log_emit("info", "hello", []);
  equal(services.getLogStats().dropped_count, 3, "a slow log exporter drops new records");
  services.resetLiveLogging();

  // A tracer may only touch its own spans, and durations ignore the wall clock.
  const spans: Array<Span & { durationMs: number }> = [];
  services.resetLiveTracing({ exporter: (span: Span & { durationMs: number }) => { spans.push(span); } });
  const wall = Date.now, monotonic = performance.now;
  let now = 1_710_000_000_000, elapsed = 100.125;
  Date.now = () => now;
  performance.now = () => elapsed;
  const other = services.trace_create_live_tracer_state();
  const handle = services.trace_start_span_owned(tracer, "op", []);
  services.trace_record_event_owned(other, handle, "forged", []);
  services.trace_end_span_owned(other, handle, true, "");
  services.trace_end_span_owned(other, { ...handle, tracer_id: other.id }, true, "");
  now -= 60_000;
  elapsed += 0.125;
  services.trace_record_event_owned(tracer, handle, "row", []);
  elapsed += 0.25;
  services.trace_end_span_owned(tracer, handle, true, "");
  Date.now = wall;
  performance.now = monotonic;
  equal(spans.map((span) => [span.startMs, span.durationMs, span.events.map((event) => event.timestamp_ms)]),
    [[1_710_000_000_000, 0.375, [1_710_000_000_000.125]]], "span times use the monotonic clock, and another tracer cannot change a span");
  services.resetLiveTracing();
}

// Every simulated schedule starts with empty services, and telemetry never changes an answer.
{
  interface Fiber { step(operation: { op: string; kind: "write"; key: string }, run: () => void): Promise<void> }
  interface Schedule extends Fiber { spawn(body: (fiber: Fiber) => Promise<void>): { join(): Promise<void> } }
  services.resetAllSimServices();
  const seen: unknown[] = [];
  const simulated = await runSimulation(async (context: Schedule) => {
    services.attachSimEnv(context, { seed: 42 });
    const unbind = services.bindSimContext(context);
    const answers = new Map<boolean, unknown>();
    const fibers = [true, false].map((traced) => context.spawn(async (fiber) => {
      await fiber.step({ op: "write", kind: "write", key: "shared" }, () => {});
      answers.set(traced, await raw("observed", fiber, traced));
    }));
    for (const fiber of fibers) await fiber.join();
    seen.push([answers.get(true), answers.get(false), services.getSimSpans(context).length, services.getSimLogs(context).length]);
    unbind();
    return true;
  }, { seed: 7, maxSchedules: 4, dpor: true });
  check(simulated.ok && seen.length > 1, `several schedules ran: ${seen.length}`);
  equal([...new Set(seen.map((schedule) => JSON.stringify(schedule)))], ["[10,10,1,2]"], "schedules");
  equal(services.getSimSpans(), [], "a schedule records nothing outside itself");
}

refuses(`realm server
import Std.Clock
import Std.Host.Server
import Std.Http
import Std.HttpClient
import Std.Log
import Std.Metrics
import Std.Sql
import Std.Trace
pub error Bad =
  | Nope`, [
  ["TypeMismatch", "pub fn f(k: Text) -> Std.Log.LogField = Std.Log.field_static(key: k, value: \"v\")"],
  ["TypeMismatch", "pub fn f(k: Text) -> Std.Log.LogField = Std.Log.LogField.Str(k, \"v\")"],
  ["TypeMismatch", "pub fn f(k: Text) -> Unit uses { Std.Log.Log } = Std.Log.with_field(key: k, value: \"v\", body: fn() => ())"],
  ["TypeMismatch", "pub fn f(k: Text) -> Std.Trace.TraceAttr = Std.Trace.attr_static(key: k, value: \"v\")"],
  ["TypeMismatch", "pub fn f(k: Text) -> Std.Trace.TraceAttr = Std.Trace.TraceAttr.Str(k, \"v\")"],
  ["TypeMismatch", "pub fn f(k: Text) -> Std.Metrics.MetricLabel = Std.Metrics.dynamic_label(key: k, value: \"v\")"],
  ["TypeMismatch", "pub fn f(k: Text) -> Std.Metrics.MetricLabel = Std.Metrics.MetricLabel { key: k, value: \"v\" }"],
  ["TypeMismatch", "pub fn f(id: Text) -> Std.Metrics.StaticLabel = Std.Metrics.static_label(key: \"id\", value: id)"],
  ["TypeMismatch", "pub fn f(id: Text) -> Std.Metrics.StaticLabel = Std.Metrics.StaticLabel { key: \"id\", value: id }"],
  ["TypeMismatch", "pub fn f(t: Secret(Text)) -> Std.Log.LogField = Std.Log.LogField.Str(\"t\", t)"],
  ["TypeMismatch", "pub fn f(t: Secret(Text)) -> Std.Trace.TraceAttr = Std.Trace.TraceAttr.Str(\"t\", t)"],
  ["TypeMismatch", "pub fn f(t: Secret(Text)) -> Std.Metrics.MetricLabel = Std.Metrics.dynamic_label(key: \"t\", value: t)"],
  ["MissingCapability", `pub fn f() -> Unit uses { Std.Log.Log, Std.Clock.Clock } = Std.Log.debug_with(message: "m", fields_thunk: fn() => {
  let _ = Std.Clock.Clock.now()
  []
})`],
  ["InvalidFailError", `pub fn f() -> Unit fails Bad uses { Std.Log.Log } = Std.Log.debug_with(message: "m", fields_thunk: fn() => fail Bad.Nope)`],
  ["UnhandledEffect", "pub fn f() -> Unit = with_layer(Std.Host.Server.LiveTrace, fn() => ())"],
  ["MissingCapability", `pub fn f() -> Unit fails Std.Sql.SqlError =
  with_scoped_layer(Layer.decorate(Std.Sql.MemoryDb, Std.Sql.TracedDb), fn() => ())?`],
  ["MissingCapability", "pub fn f() -> Unit = with_layer(Layer.decorate(Std.Http.SimHttp, Std.Http.TracedHttp), fn() => ())"],
  ["MissingCapability", `pub fn f() -> Unit =
  with_layer(Layer.decorate(Std.HttpClient.SimHttpClient, Std.HttpClient.TracedHttpClient(Std.HttpClient.TracePropagation.Disabled)), fn() => ())`],
]);
