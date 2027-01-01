/** `taut-prom`: the exposition text for a real `Std.Metrics` snapshot, who may scrape it, and name collisions. */
import { isDeepStrictEqual } from "node:util";
import { createPromHandler, createPromRegistry, renderPrometheusText, type ScrapeAuthOptions,
  type StdMetricsSnapshot } from "../../packages/taut-prom/runtime/taut_prom.mjs";
import * as metrics from "../../std/runtime/_taut_services.mjs";
import { check } from "./helpers/harness.ts";

const same = (name: string, got: unknown, want: unknown): void =>
  check(isDeepStrictEqual(got, want), `${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);

metrics.resetSimMetrics({ maxCardinality: 2, histogramBounds: [10, 50] });
metrics.sim_metrics_counter_inc("http.requests-in", 5, [{ key: "path", value: 'a"b\\c\nd,e=f' }]);
metrics.sim_metrics_counter_inc("http.requests-in", 2, [{ key: "token", value: { _tautSecret: true, value: "hunter2" } }]);
metrics.sim_metrics_counter_inc("http.requests-in", 1, [{ key: "path", value: "/third" }]);
metrics.sim_metrics_gauge_set("2xx_active", 14.5, []);
for (const ms of [5, 10, 42, 250]) metrics.sim_metrics_histogram_observe("db_ms", ms, [{ key: "op", value: "select" }]);
const registry = createPromRegistry({
  metricsSource: () => metrics.getSimMetrics() as StdMetricsSnapshot, includeCollectorStats: false, help: { db_ms: "Query time" },
});
registry.registerPoolScraper("pg", () => ({ idle: 6, acquiresTotal: 142 }));
registry.registerCacheScraper("users", () => ({ entries: 50, hitsTotal: 900 }));

const openMetrics = String.raw`# HELP http_requests_in Counter http_requests_in
# TYPE http_requests_in counter
http_requests_in_total{path="a\"b\\c\nd,e=f"} 5
http_requests_in_total{taut_cardinality_overflow="true"} 1
http_requests_in_total{token="Secret(<redacted>)"} 2
# HELP taut_cache_hits Counter taut_cache_hits
# TYPE taut_cache_hits counter
taut_cache_hits_total{cache="users"} 900
# HELP taut_pool_acquires Counter taut_pool_acquires
# TYPE taut_pool_acquires counter
taut_pool_acquires_total{pool="pg"} 142
# HELP _2xx_active Gauge _2xx_active
# TYPE _2xx_active gauge
_2xx_active 14.5
# HELP taut_cache_entries Gauge taut_cache_entries
# TYPE taut_cache_entries gauge
taut_cache_entries{cache="users"} 50
# HELP taut_pool_idle Gauge taut_pool_idle
# TYPE taut_pool_idle gauge
taut_pool_idle{pool="pg"} 6
# HELP db_ms Query time
# TYPE db_ms histogram
db_ms_bucket{op="select",le="10"} 2
db_ms_bucket{op="select",le="50"} 3
db_ms_bucket{op="select",le="+Inf"} 4
db_ms_sum{op="select"} 307
db_ms_count{op="select"} 4
# EOF
`;
same("OpenMetrics text", registry.render({ format: "openmetrics" }), openMetrics);
same("Prometheus names counters with their suffix and has no EOF",
  renderPrometheusText({ counters: { hits: 3 } }, { format: "prometheus", includeCollectorStats: false }),
  "# HELP hits_total Counter hits_total\n# TYPE hits_total counter\nhits_total 3\n");

const token = "scrape-token";
const bearer: ScrapeAuthOptions = { bearerToken: { _tautSecret: true, value: token } };
const port: ScrapeAuthOptions = { separatePortOnly: true, scrapePort: 9464 };
const authorized = { authorization: `Bearer ${token}` };
interface Scrape { url?: string; method?: string; headers?: Record<string, string>; localPort?: number }
const scrapes: Array<[name: string, options: ScrapeAuthOptions, scrape: Scrape, status: number]> = [
  ["closed by default", {}, {}, 403],
  ["public only when asked", { allowPublicUnauthenticated: true }, {}, 200],
  ["no token", bearer, {}, 401],
  ["wrong token", bearer, { headers: { authorization: "Bearer other" } }, 401],
  ["right token", bearer, { headers: authorized }, 200],
  ["POST", bearer, { headers: authorized, method: "POST" }, 405],
  ["other path", bearer, { headers: authorized, url: "http://host/healthz" }, 404],
  ["scrape port", port, { localPort: 9464 }, 200],
  ["public port", port, { localPort: 8080 }, 403],
  ["Host header is no proof of the port", port, { url: "http://public:9464/metrics" }, 403],
];
for (const [name, options, { url = "http://host/metrics", method, headers, localPort }, status] of scrapes) {
  const response = createPromHandler(registry, options)(new Request(url, { method, headers }), { localPort });
  same(`scrape, ${name}`, response.status, status);
}
for (const [accept, type] of [
  ["application/openmetrics-text; version=1.0.0", "application/openmetrics-text; version=1.0.0; charset=utf-8"],
  ["text/plain; version=0.0.4", "text/plain; version=0.0.4; charset=utf-8"],
]) {
  const { headers } = createPromHandler(registry, bearer)(new Request("http://host/metrics", { headers: { ...authorized, accept } }));
  same(`Accept ${accept}`, [headers.get("content-type"), headers.get("cache-control")], [type, "no-store"]);
}

const dotted: StdMetricsSnapshot = { counters: [{ name: "a.b", value: 2 }, { name: "a_b", value: 5 }] };
const collisions: Array<[name: string, snapshot: StdMetricsSnapshot, onCollision?: "merge"]> = [
  ["two counters", dotted],
  ["two gauges", { gauges: { "x-y|": 3, "x_y|": 4 } }],
  ["counter and gauge, even when merging", { counters: { "a.b": 1 }, gauges: { a_b: 2 } }, "merge"],
  ["counter suffix", { counters: { req: 1 }, gauges: { req_total: 2 } }],
  ["histogram suffix", { histograms: [{ name: "lat", bounds: [10], counts: [1, 0], sum: 5, count: 1 }], gauges: { lat_sum: 9 } }],
  ["same series twice", { counters: [{ name: "c", labels: { env: "a" }, value: 1 }, { name: "c", labels: { env: "a" }, value: 2 }] }],
];
for (const [name, snapshot, onCollision] of collisions) {
  let message = "no error";
  try { renderPrometheusText(snapshot, { onCollision }); } catch (error) { message = String(error); }
  check(/Metric(Name|Series)Collision/.test(message), `collision, ${name}: ${message}`);
}
same("merged counters", renderPrometheusText(dotted, { onCollision: "merge", includeCollectorStats: false }),
  "# HELP a_b Counter a_b\n# TYPE a_b counter\na_b_total 7\n# EOF\n");
const colliding = createPromHandler(() => dotted, { allowPublicUnauthenticated: true });
same("a collision fails the scrape", colliding(new Request("http://host/metrics")).status, 500);
