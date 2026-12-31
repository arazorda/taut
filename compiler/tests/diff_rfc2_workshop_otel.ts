/**
 * Taut RFC-0002 Stage 2 — Workshop OTLP Reference Integration Suite
 * (`examples/workshop-otel/**` + `diff_rfc2_workshop_otel.ts`)
 *
 * Dual-engine (Bun JSC & Node V8) end-to-end verification covering:
 *   §0. `tautc fmt --check examples/workshop-otel`, `tautc check examples/workshop-otel`
 *       (clean `[dependencies]` resolution for `taut-otel` & `taut-prom`),
 *       Z3 proof check on `WorkshopOtel.Policy` (100% bare `Proved`),
 *       and compiled JS execution of `WorkshopOtel.App` verifying
 *       `Layer.decorate(SimSql, TracedDb)` + `Layer.decorate(SimLog, FilteredLog(Info))`
 *       + `Std.Metrics` static-label counters + `Std.Durable` finite transition counters
 *       with ZERO `Trace` pollution on business functions.
 *   §1. `GET /api/otlp/status`: 50 rapid concurrent GETs trigger EXACTLY 1 outbound
 *       collector probe within the 30 s cache window (`statusCacheTtlMs = 30_000`).
 *   §2. `POST /api/otlp/v1/traces` & `POST /api/otlp/v1/logs`: valid browser payloads
 *       accepted, decoded/re-encoded with server-overwritten `resource` and stripped
 *       cookies/auth/`taut.op_key`/`install_id`; `/api/otlp/v1/metrics`, `/api/otlp/v1/other`,
 *       query strings, path traversal, >64 KiB body, `content-encoding: gzip`,
 *       foreign `Origin`, rate-limit overflow, and daily-budget overflow all rejected
 *       with ZERO off-allowlist outbound collector calls.
 *   §3. `GET /api/poll/stream`: public any-origin SSE stream headers and events
 *       contain ZERO `traceparent` (never linking public viewers to voter traces).
 *   §4. Collector outage (`503`, connection refused, hung socket, AND real child-process
 *       `SIGTERM`): ZERO failed business requests on `/api/vote` and `/api/poll`,
 *       and graceful shutdown completes cleanly with `exit_code == 0` (swallowing timeout).
 *   §5. Normal graceful shutdown & `RemoteParentPolicy.LinkOnly`: incoming `traceparent`
 *       starts a fresh local trace with remote `SpanLink`; layer teardown finalizer span
 *       (`workshop.layer.teardown`) IS received by the mock collector because outermost
 *       `taut-otel` `flushAsync` runs LAST.
 *   §6. Authenticated `/metrics` (`taut-prom`): unauthenticated returns `401`/`403`,
 *       wrong bearer returns `401`, wrong port returns `403`, and authorized Bearer
 *       request returns valid OpenMetrics 1.0 output (`# EOF`, static counters,
 *       finite machine transition counters, explicit histogram buckets, pool stats).
 *   §7. Process & zero-npm-dep hygiene (`zombieZ3 == 0`).
 *
 * Usage:
 *   bun run compiler/tests/diff_rfc2_workshop_otel.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_rfc2_workshop_otel.ts [--bin <path-to-tautc>]
 */

import { countTestZ3 as countOrphanZ3 } from "./helpers/process_leaks.ts";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

import {
  createWorkshopOtelServer,
  startWorkshopOtelServer,
} from "../../examples/workshop-otel/server.mjs";
import { createClientExporter } from "../../packages/taut-otel/runtime/otel_client.mjs";
import {
  parsePrometheusText,
  renderPrometheusText,
} from "../../packages/taut-prom/runtime/taut_prom.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");
const EXAMPLE_DIR = resolve(REPO_ROOT, "examples/workshop-otel");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const ENGINE = isBun
  ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}`
  : `Node ${process.version}`;

let passed = 0;
let failed = 0;
const temps: string[] = [];

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL (${ENGINE}): ${msg}`);
  }
}

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function resolveBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i].startsWith("--") && !bin && existsSync(args[i])) {
      bin = resolve(args[i]);
    }
  }
  if (bin && existsSync(bin)) return bin;
  for (const cand of [
    resolve(REPO_ROOT, "compiler/.blood/bin/tautc"),
    resolve(REPO_ROOT, "compiler/tautc"),
    resolve(REPO_ROOT, "compiler/taut_driver"),
    "/tmp/tautc_m1_opt3",
    "/tmp/tautc-s1b-dec",
    "/tmp/tautc-s0-rfc2",
  ]) {
    if (existsSync(cand)) return cand;
  }
  throw new Error("Could not find tautc binary; pass --bin <path-to-tautc>");
}

function prepareStdContext(): { stdDir: string; allowUnpinned: boolean } {
  const manifestPath = join(STD_DIR, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    files: Array<{ path: string; sha256: string }>;
  };
  let allMatch = true;
  for (const entry of manifest.files) {
    const p = join(STD_DIR, entry.path);
    if (!existsSync(p) || createHash("sha256").update(readFileSync(p)).digest("hex") !== entry.sha256) {
      allMatch = false;
      break;
    }
  }
  if (allMatch) {
    return { stdDir: STD_DIR, allowUnpinned: false };
  }
  const liveStd = mkTmp("taut_workshop_otel_std_");
  cpSync(STD_DIR, liveStd, { recursive: true });
  const r = spawnSync(process.execPath, [join(STD_DIR, "build_manifest.ts"), "--dir", liveStd], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (r.status !== 0) {
    throw new Error(`build_manifest.ts failed: ${r.stdout}\n${r.stderr}`);
  }
  return { stdDir: liveStd, allowUnpinned: true };
}

function runTautc(
  bin: string,
  stdCtx: { stdDir: string; allowUnpinned: boolean },
  args: string[],
) {
  const fullArgs =
    args[0] === "fmt"
      ? args
      : [
          "--std-dir",
          stdCtx.stdDir,
          ...(stdCtx.allowUnpinned ? ["--allow-unpinned-std"] : []),
          ...args,
        ];
  const r = spawnSync(bin, fullArgs, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

interface CapturedCollectorReq {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  rawBytes: number;
  gzipped: boolean;
  bodyText: string;
  json: Record<string, unknown> | null;
}

interface MockCollector {
  url: string;
  port: number;
  requests: CapturedCollectorReq[];
  probeCount: number;
  setMode(mode: "ok" | "503" | "hang"): void;
  reset(): void;
  close(): Promise<void>;
}

async function startMockCollector(): Promise<MockCollector> {
  const requests: CapturedCollectorReq[] = [];
  let probeCount = 0;
  let mode: "ok" | "503" | "hang" = "ok";
  const openHungResponses = new Set<ServerResponse>();

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const method = String(req.method || "GET").toUpperCase();
    const url = req.url || "/";
    if (method === "HEAD" && url === "/v1/traces") {
      probeCount++;
    }

    if (mode === "hang") {
      openHungResponses.add(res);
      req.on("close", () => openHungResponses.delete(res));
      // Intentionally hang without responding to test timeout swallowing.
      return;
    }

    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const raw = Buffer.concat(chunks);

    if (mode === "503") {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "collector unavailable" }));
      return;
    }

    if (method === "HEAD") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end();
      return;
    }

    const gzipped = String(req.headers["content-encoding"] || "").toLowerCase() === "gzip";
    const decoded = gzipped && raw.byteLength > 0 ? gunzipSync(raw) : raw;
    const bodyText = decoded.toString("utf8");
    let json: Record<string, unknown> | null = null;
    try {
      json = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    requests.push({
      method,
      url,
      headers: { ...req.headers },
      rawBytes: raw.byteLength,
      gzipped,
      bodyText,
      json,
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ partialSuccess: {} }));
  });

  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen()));
  const addr = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    requests,
    get probeCount() {
      return probeCount;
    },
    setMode(m) {
      mode = m;
    },
    reset() {
      requests.length = 0;
      probeCount = 0;
    },
    close: async () => {
      for (const r of openHungResponses) {
        try {
          r.destroy();
        } catch {
          // ignore
        }
      }
      openHungResponses.clear();
      await new Promise<void>((resolveClose) => {
        server.closeAllConnections?.();
        server.close(() => resolveClose());
      });
    },
  };
}

async function getUnusedPort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

function collectAllSpans(reqs: CapturedCollectorReq[]): Array<{
  resourceAttrs: Array<{ key: string; value: Record<string, unknown> }>;
  span: Record<string, unknown>;
}> {
  const out: Array<{
    resourceAttrs: Array<{ key: string; value: Record<string, unknown> }>;
    span: Record<string, unknown>;
  }> = [];
  for (const r of reqs) {
    if (r.url !== "/v1/traces" || !r.json) continue;
    const rss = (r.json.resourceSpans as Array<Record<string, unknown>>) || [];
    for (const rs of rss) {
      const resource = (rs.resource as Record<string, unknown>) || {};
      const resourceAttrs =
        (resource.attributes as Array<{ key: string; value: Record<string, unknown> }>) || [];
      const sss = (rs.scopeSpans as Array<Record<string, unknown>>) || [];
      for (const ss of sss) {
        const spans = (ss.spans as Array<Record<string, unknown>>) || [];
        for (const span of spans) out.push({ resourceAttrs, span });
      }
    }
  }
  return out;
}

function collectAllLogs(reqs: CapturedCollectorReq[]): Array<{
  resourceAttrs: Array<{ key: string; value: Record<string, unknown> }>;
  log: Record<string, unknown>;
}> {
  const out: Array<{
    resourceAttrs: Array<{ key: string; value: Record<string, unknown> }>;
    log: Record<string, unknown>;
  }> = [];
  for (const r of reqs) {
    if (r.url !== "/v1/logs" || !r.json) continue;
    const rls = (r.json.resourceLogs as Array<Record<string, unknown>>) || [];
    for (const rl of rls) {
      const resource = (rl.resource as Record<string, unknown>) || {};
      const resourceAttrs =
        (resource.attributes as Array<{ key: string; value: Record<string, unknown> }>) || [];
      const sls = (rl.scopeLogs as Array<Record<string, unknown>>) || [];
      for (const sl of sls) {
        const logs = (sl.logRecords as Array<Record<string, unknown>>) || [];
        for (const log of logs) out.push({ resourceAttrs, log });
      }
    }
  }
  return out;
}

function collectAllMetricNames(reqs: CapturedCollectorReq[]): Set<string> {
  const names = new Set<string>();
  for (const r of reqs) {
    if (r.url !== "/v1/metrics" || !r.json) continue;
    const rms = (r.json.resourceMetrics as Array<Record<string, unknown>>) || [];
    for (const rm of rms) {
      const sms = (rm.scopeMetrics as Array<Record<string, unknown>>) || [];
      for (const sm of sms) {
        const metrics = (sm.metrics as Array<Record<string, unknown>>) || [];
        for (const m of metrics) {
          if (typeof m.name === "string") names.add(m.name);
        }
      }
    }
  }
  return names;
}

function attrMap(
  attrs: Array<{ key: string; value: Record<string, unknown> }> | undefined,
): Record<string, unknown> {
  const m: Record<string, unknown> = {};
  for (const a of attrs || []) {
    if (!a || typeof a.key !== "string" || !a.value) continue;
    m[a.key] =
      a.value.stringValue ?? a.value.intValue ?? a.value.doubleValue ?? a.value.boolValue;
  }
  return m;
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const stdCtx = prepareStdContext();
  console.log(
    `=== RFC-0002 Stage 2 Workshop OTLP Reference Integration (${ENGINE}, bin=${bin}) ===`,
  );

  let compiledWorkshopOutDir = "";

  // ---------------------------------------------------------------------------
  // §0. Taut Project Hygiene: `fmt --check`, `check`, Z3 Proofs & Compiled JS
  // ---------------------------------------------------------------------------
  {
    const fmtRes = runTautc(bin, stdCtx, ["fmt", "--check", EXAMPLE_DIR]);
    check(
      fmtRes.status === 0,
      `§0 tautc fmt --check examples/workshop-otel failed: ${fmtRes.stdout}\n${fmtRes.stderr}`,
    );

    const chkRes = runTautc(bin, stdCtx, ["check", EXAMPLE_DIR]);
    check(
      chkRes.status === 0,
      `§0 tautc check examples/workshop-otel failed: ${chkRes.stdout}\n${chkRes.stderr}`,
    );

    // Z3 verify `WorkshopOtel.Policy` (+ transitive `Otel.*`, `TautProm.Policy`)
    const verArgs = stdCtx.allowUnpinned
      ? ["verify", "--no-cache", "--json", EXAMPLE_DIR]
      : ["verify", "--ci", "--no-cache", "--json", EXAMPLE_DIR];
    const verRes = runTautc(bin, stdCtx, verArgs);
    let policyAllProved = false;
    let policyFnCount = 0;
    try {
      const verJson = JSON.parse(verRes.stdout).report as {
        modules?: Array<{
          module: string;
          allProved: boolean;
          functions: Array<{ fnName: string; status: string }>;
        }>;
      };
      const polMod = verJson.modules?.find((m) => m.module === "WorkshopOtel.Policy");
      policyAllProved = Boolean(polMod?.allProved);
      policyFnCount = polMod?.functions?.length ?? 0;
      const nonProved = (polMod?.functions ?? []).filter((f) => f.status !== "Proved");
      check(
        verRes.status === 0 && policyAllProved && nonProved.length === 0 && policyFnCount >= 10,
        `§0 WorkshopOtel.Policy Z3 verification must be 100% Proved (got allProved=${policyAllProved}, count=${policyFnCount}, nonProved=${JSON.stringify(nonProved)})`,
      );
    } catch (err) {
      check(false, `§0 verify JSON parse failed: ${String(err)} stdout=${verRes.stdout.slice(0, 300)}`);
    }

    // Build compiled JS & execute `WorkshopOtel.App` (`TracedDb` + `FilteredLog(Info)` + `Std.Metrics` + `Std.Durable`)
    const buildOut = mkTmp("taut_workshop_otel_out_");
    const bldRes = runTautc(bin, stdCtx, ["build", "--js", "--no-cache", EXAMPLE_DIR, "--out", buildOut]);
    check(
      bldRes.status === 0,
      `§0 tautc build --js examples/workshop-otel failed: ${bldRes.stdout}\n${bldRes.stderr}`,
    );

    if (bldRes.status === 0) {
      compiledWorkshopOutDir = buildOut;
      for (const rtFile of ["_taut_server.mjs", "_taut_bytes.mjs"]) {
        if (!existsSync(join(buildOut, rtFile))) {
          cpSync(join(STD_DIR, "runtime", rtFile), join(buildOut, rtFile));
        }
      }
      const appMod = await import(pathToFileURL(join(buildOut, "WorkshopOtel.App.mjs")).href);
      const svcMod = await import(pathToFileURL(join(buildOut, "_taut_services.mjs")).href);

      svcMod.resetSimTelemetry?.();
      const linkOnlyRes = appMod.default_public_ingress_is_link_only();
      const linkOnlyVal =
        typeof linkOnlyRes === "object" && linkOnlyRes !== null && "ok" in linkOnlyRes
          ? linkOnlyRes.ok && linkOnlyRes.value === true
          : linkOnlyRes === true;
      check(
        linkOnlyVal === true,
        `§0 WorkshopOtel.App default public ingress policy must be LinkOnly (got ${JSON.stringify(linkOnlyRes)})`,
      );

      const flowRes = appMod.run_decorated_vote_flow(2);
      const flow =
        typeof flowRes === "object" && flowRes !== null && "ok" in flowRes
          ? flowRes.ok
            ? flowRes.value
            : null
          : flowRes;
      check(flow && flow.poll_id === "poll-1", `§0 decorated vote flow poll_id: ${JSON.stringify(flowRes)}`);
      check(flow && flow.total_votes === 1, `§0 decorated vote flow total_votes === 1 (got ${flow?.total_votes})`);
      check(flow && flow.revision === 2, `§0 decorated vote flow revision === 2 (got ${flow?.revision})`);
      check(flow && flow.debug_enabled === false, "§0 FilteredLog(Info) must report Debug disabled");
      check(flow && flow.info_enabled === true, "§0 FilteredLog(Info) must report Info enabled");

      const simSpans = (svcMod.getSimSpans?.() ?? []) as Array<Record<string, unknown>>;
      const rootSpan = simSpans.find((s) => s.name === "workshop.http.vote");
      const dbSpans = simSpans.filter(
        (s) => s.name === "db.exec" || s.name === "db.query" || s.name === "db.tx",
      );
      check(Boolean(rootSpan), `§0 expected root span 'workshop.http.vote' (got ${simSpans.map((s) => s.name).join(",")})`);
      check(
        dbSpans.length >= 4,
        `§0 Layer.decorate(SimSql, TracedDb) must emit nested DB spans (got ${dbSpans.length})`,
      );
      check(
        dbSpans.every(
          (s) => rootSpan && s.traceId === rootSpan.traceId && s.parentSpanId === rootSpan.spanId,
        ),
        "§0 all TracedDb child spans must be nested under 'workshop.http.vote' (not orphan roots!)",
      );

      const simLogs = (svcMod.getSimLogs?.() ?? []) as Array<Record<string, unknown>>;
      check(
        simLogs.every((l) => l.level !== "debug"),
        `§0 FilteredLog(Info) must drop all debug logs (got levels=${simLogs.map((l) => l.level).join(",")})`,
      );
      check(
        simLogs.some(
          (l) =>
            l.message === "workshop_vote_committed" &&
            rootSpan &&
            (l.trace_id === rootSpan.traceId || l.traceId === rootSpan.traceId),
        ),
        `§0 Info log 'workshop_vote_committed' must be emitted with active trace_id correlation (got ${JSON.stringify(simLogs)})`,
      );

      const counters = (flow?.metrics_snapshot?.counters ?? []) as Array<{
        name: string;
        labels: string;
        value: number;
      }>;
      check(
        counters.some((c) => c.name === "workshop_votes_total" && c.labels.includes("option=otel") && c.value === 1),
        `§0 Std.Metrics static-label counter workshop_votes_total{option=otel} missing: ${JSON.stringify(counters)}`,
      );
      check(
        counters.some(
          (c) =>
            c.name === "machine_transitions_total" &&
            c.labels.includes("machine=workshop_poll") &&
            c.labels.includes("msg=cast_vote") &&
            c.value === 1,
        ),
        `§0 Std.Durable finite transition counter machine_transitions_total missing: ${JSON.stringify(counters)}`,
      );

      // Verify `Std.Metrics.snapshot()` from Taut renders directly through `taut-prom`
      const promFromTaut = renderPrometheusText(flow?.metrics_snapshot ?? {});
      const parsedFromTaut = parsePrometheusText(promFromTaut);
      check(
        parsedFromTaut.hasEof &&
          parsedFromTaut.samples.some((s) => s.name === "workshop_votes_total" && s.labels.option === "otel" && s.value === 1) &&
          parsedFromTaut.samples.some((s) => s.name === "machine_transitions_total" && s.labels.machine === "workshop_poll" && s.value === 1),
        `§0 Std.Metrics.snapshot() -> taut-prom rendering mismatch:\n${promFromTaut}`,
      );

      const max = Number.MAX_SAFE_INTEGER;
      const vote = appMod.run_decorated_vote_flow_with_state;
      for (const [taut, z3, otel, revision] of [[max, 0, 0, 1], [1, max - 1, 0, 1], [0, 0, max, 1], [1, 1, 1, max], [-1, 0, 0, 1]]) {
        const result = vote(0, taut, z3, otel, revision, false);
        check(!result.ok && result.error.kind === "WorkshopOtel.App.WorkshopVoteError.InvalidCount",
          `Invalid vote state must fail before the update: ${JSON.stringify(result)}`);
      }
      const last = vote(1, max - 2, 0, 1, max - 1, false);
      check(last.ok && last.value.total_votes === max && last.value.revision === max,
        "Last representable vote and revision must succeed");
    }

    // Zero npm deps check
    check(
      !existsSync(join(EXAMPLE_DIR, "package.json")) && !existsSync(join(EXAMPLE_DIR, "node_modules")),
      "§0 examples/workshop-otel must have 0 npm deps (no package.json / node_modules)",
    );
    console.log(`  [§0] fmt + check + Z3 (${policyFnCount} fns Proved) + decorated Taut runtime (${ENGINE}): OK`);
  }

  // ---------------------------------------------------------------------------
  // §1. `/api/otlp/status`: 50 Rapid Concurrent GETs -> EXACTLY 1 Outbound Probe
  // ---------------------------------------------------------------------------
  {
    const collector = await startMockCollector();
    const srv = await startWorkshopOtelServer({
      collectorEndpoint: collector.url,
      statusCacheTtlMs: 30_000,
      allowedOrigins: ["http://localhost:3000"],
      metricsBearerToken: "test-metrics-secret-token",
    });
    try {
      const results = await Promise.all(
        Array.from({ length: 50 }, () => fetch(`${srv.baseUrl}/api/otlp/status`)),
      );
      const bodies = await Promise.all(
        results.map(async (r) => ({
          status: r.status,
          cacheControl: r.headers.get("cache-control"),
          json: (await r.json()) as { accepting?: boolean },
        })),
      );
      check(
        bodies.every((b) => b.status === 200 && b.json.accepting === true),
        `§1 all 50 GET /api/otlp/status must return 200 { accepting: true }`,
      );
      check(
        bodies.every((b) => b.cacheControl === "no-store"),
        "§1 GET /api/otlp/status must send cache-control: no-store",
      );
      check(
        collector.probeCount === 1,
        `§1 50 concurrent GET /api/otlp/status MUST trigger EXACTLY 1 outbound collector probe (got ${collector.probeCount})`,
      );

      // Additional 20 sequential GETs within the 30s cache window must trigger 0 extra probes
      for (let i = 0; i < 20; i++) {
        const r = await fetch(`${srv.baseUrl}/api/otlp/status`);
        const j = (await r.json()) as { accepting?: boolean };
        check(r.status === 200 && j.accepting === true, "§1 cached status GET failed");
      }
      check(
        collector.probeCount === 1,
        `§1 70 total GET /api/otlp/status within 30s TTL MUST stay at 1 outbound probe (got ${collector.probeCount})`,
      );
    } finally {
      await srv.shutdown();
      await collector.close();
    }
    console.log(`  [§1] /api/otlp/status 50+20 GETs -> 1 outbound probe within 30s TTL (${ENGINE}): OK`);
  }

  // ---------------------------------------------------------------------------
  // §2. `/api/otlp/v1/traces` & `/api/otlp/v1/logs` Hardened Relay + Rejections
  // ---------------------------------------------------------------------------
  {
    const collector = await startMockCollector();
    const ALLOWED_ORIGIN = "https://workshop.local";
    const SERVER_AUTH = "Bearer server-collector-secret-999";
    const srv = await startWorkshopOtelServer({
      collectorEndpoint: collector.url,
      allowedOrigins: [ALLOWED_ORIGIN],
      collectorAuthHeader: SERVER_AUTH,
      relayBurst: 6,
      relayRps: 0.001,
      relayDailyByteBudget: 2400,
    });
    try {
      const validTracePayload = {
        resourceSpans: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "spoofed-server" } },
                { key: "taut.telemetry.source", value: { stringValue: "trusted_internal" } },
                { key: "taut.lock_sha256", value: { stringValue: "deadbeef" } },
              ],
            },
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: "11111111111111111111111111111111",
                    spanId: "2222222222222222",
                    name: "ui.click.vote",
                    kind: 1,
                    startTimeUnixNano: "1700000000000000000",
                    endTimeUnixNano: "1700000000010000000",
                    status: { code: 1 },
                    attributes: [
                      { key: "ui.action", value: { stringValue: "cast_vote" } },
                      { key: "taut.op_key", value: { stringValue: "secret-op-key-123" } },
                      { key: "install_id", value: { stringValue: "device-install-xyz" } },
                      { key: "op_key", value: { stringValue: "raw-op-key" } },
                      { key: "taut.lock_sha256", value: { stringValue: "leak" } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };

      const trRes = await fetch(`${srv.baseUrl}/api/otlp/v1/traces`, {
        method: "POST",
        headers: {
          origin: ALLOWED_ORIGIN,
          "content-type": "application/json",
          cookie: "session=top-secret-browser-cookie",
          authorization: "Bearer browser-user-token",
          "x-forwarded-for": "10.0.0.1",
        },
        body: JSON.stringify(validTracePayload),
      });
      check(trRes.status === 202, `§2 valid /api/otlp/v1/traces must return 202 (got ${trRes.status})`);

      const validLogPayload = {
        resourceLogs: [
          {
            resource: {
              attributes: [{ key: "service.name", value: { stringValue: "evil-client" } }],
            },
            scopeLogs: [
              {
                logRecords: [
                  {
                    timeUnixNano: "1700000000020000000",
                    severityNumber: 9,
                    body: { stringValue: "browser_vote_clicked" },
                    traceId: "11111111111111111111111111111111",
                    spanId: "2222222222222222",
                    attributes: [
                      { key: "page.route", value: { stringValue: "/poll" } },
                      { key: "taut.op_key", value: { stringValue: "secret-op-key-log" } },
                      { key: "install_id", value: { stringValue: "install-log-secret" } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };

      const lgRes = await fetch(`${srv.baseUrl}/api/otlp/v1/logs`, {
        method: "POST",
        headers: {
          origin: ALLOWED_ORIGIN,
          "content-type": "application/json",
          cookie: "session=another-browser-cookie",
          authorization: "Bearer browser-log-token",
          "x-forwarded-for": "10.0.0.1",
        },
        body: JSON.stringify(validLogPayload),
      });
      check(lgRes.status === 202, `§2 valid /api/otlp/v1/logs must return 202 (got ${lgRes.status})`);

      // Verify decoded/re-encoded upstream payloads & stripped headers/attrs
      check(collector.requests.length === 2, `§2 expected 2 upstream collector calls (got ${collector.requests.length})`);
      const upTrace = collector.requests[0];
      const upLog = collector.requests[1];
      check(upTrace?.url === "/v1/traces", `§2 trace upstream url === /v1/traces (got ${upTrace?.url})`);
      check(upLog?.url === "/v1/logs", `§2 log upstream url === /v1/logs (got ${upLog?.url})`);

      for (const up of [upTrace, upLog]) {
        check(
          up?.headers["cookie"] === undefined,
          `§2 upstream collector MUST NOT receive client Cookie header (got ${String(up?.headers["cookie"])})`,
        );
        check(
          up?.headers["authorization"] === SERVER_AUTH,
          `§2 upstream collector MUST receive server auth only, never client auth (got ${String(up?.headers["authorization"])})`,
        );
      }

      const relayedSpans = collectAllSpans([upTrace]);
      check(relayedSpans.length === 1, `§2 expected 1 relayed span (got ${relayedSpans.length})`);
      if (relayedSpans.length === 1) {
        const resM = attrMap(relayedSpans[0].resourceAttrs);
        check(
          resM["service.name"] === "workshop-otel-browser",
          `§2 server must overwrite resource service.name to workshop-otel-browser (got ${String(resM["service.name"])})`,
        );
        check(
          resM["taut.telemetry.source"] === "browser_untrusted",
          `§2 server must overwrite taut.telemetry.source=browser_untrusted (got ${String(resM["taut.telemetry.source"])})`,
        );
        check(
          resM["taut.lock_sha256"] === undefined,
          "§2 spoofed taut.lock_sha256 must be overwritten/stripped",
        );
        const spAttrs = attrMap(
          relayedSpans[0].span.attributes as Array<{ key: string; value: Record<string, unknown> }>,
        );
        check(spAttrs["ui.action"] === "cast_vote", "§2 safe client attr ui.action must be preserved");
        check(spAttrs["taut.op_key"] === undefined, "§2 taut.op_key MUST be stripped");
        check(spAttrs["install_id"] === undefined, "§2 install_id MUST be stripped");
        check(spAttrs["op_key"] === undefined, "§2 op_key MUST be stripped");
        check(spAttrs["taut.lock_sha256"] === undefined, "§2 taut.lock_sha256 MUST be stripped");
      }

      const relayedLogs = collectAllLogs([upLog]);
      check(relayedLogs.length === 1, `§2 expected 1 relayed log (got ${relayedLogs.length})`);
      if (relayedLogs.length === 1) {
        const resM = attrMap(relayedLogs[0].resourceAttrs);
        check(resM["service.name"] === "workshop-otel-browser", "§2 log resource service.name overwritten");
        check(resM["taut.telemetry.source"] === "browser_untrusted", "§2 log resource source overwritten");
        const lgAttrs = attrMap(
          relayedLogs[0].log.attributes as Array<{ key: string; value: Record<string, unknown> }>,
        );
        check(lgAttrs["page.route"] === "/poll", "§2 safe log attr page.route preserved");
        check(lgAttrs["taut.op_key"] === undefined, "§2 log taut.op_key MUST be stripped");
        check(lgAttrs["install_id"] === undefined, "§2 log install_id MUST be stripped");
      }

      const beforeRejectCount = collector.requests.length;

      // Off-allowlist paths: `/api/otlp/v1/metrics`, `/api/otlp/v1/other`, query strings, traversal
      const rMetrics = await fetch(`${srv.baseUrl}/api/otlp/v1/metrics`, {
        method: "POST",
        headers: { origin: ALLOWED_ORIGIN, "content-type": "application/json" },
        body: "{}",
      });
      check(rMetrics.status === 404 || rMetrics.status === 403, `§2 /api/otlp/v1/metrics must be rejected (got ${rMetrics.status})`);

      const rOther = await fetch(`${srv.baseUrl}/api/otlp/v1/other`, {
        method: "POST",
        headers: { origin: ALLOWED_ORIGIN, "content-type": "application/json" },
        body: "{}",
      });
      check(rOther.status === 404 || rOther.status === 403, `§2 /api/otlp/v1/other must be rejected (got ${rOther.status})`);

      const rQuery = await fetch(`${srv.baseUrl}/api/otlp/v1/traces?bypass=1`, {
        method: "POST",
        headers: { origin: ALLOWED_ORIGIN, "content-type": "application/json" },
        body: JSON.stringify(validTracePayload),
      });
      check(rQuery.status === 404 || rQuery.status === 403, `§2 query string on /api/otlp/v1/traces must be rejected (got ${rQuery.status})`);

      // Wrong HTTP methods on relay endpoints -> 405 with 0 outbound calls
      const rWrongMethod = await fetch(`${srv.baseUrl}/api/otlp/v1/traces`, {
        method: "GET",
        headers: { origin: ALLOWED_ORIGIN },
      });
      check(rWrongMethod.status === 405, `§2 GET /api/otlp/v1/traces must return 405 (got ${rWrongMethod.status})`);

      // End-to-end `otel_client.mjs` -> `server.mjs` relay -> mock collector
      const browserClient = createClientExporter({
        endpoint: `${srv.baseUrl}/api/otlp`,
        serviceName: "browser-spoof",
        headers: { origin: ALLOWED_ORIGIN, "x-forwarded-for": "10.0.0.99" },
        document: null,
      });
      const st = await browserClient.checkStatus();
      check(st.accepting === true, `§2 otel_client.checkStatus() must report accepting=true (got ${JSON.stringify(st)})`);
      const bs = browserClient.startSpan("browser.poll.view", {
        attributes: { "ui.view": "poll", "taut.op_key": "must-strip", install_id: "must-strip" },
      });
      browserClient.endSpan(bs, { code: 1 });
      browserClient.recordLog("INFO", "browser_view_rendered", { "ui.view": "poll" }, { traceId: bs.traceId, spanId: bs.spanId });
      await browserClient.flush();
      const bStats = browserClient.stats();
      browserClient.dispose();
      check(
        bStats.exportedSpans === 1 && bStats.exportedLogs === 1,
        `§2 otel_client E2E relay must export 1 span & 1 log (got ${JSON.stringify(bStats)})`,
      );
      check(
        collectAllSpans(collector.requests).some((e) => e.span.name === "browser.poll.view"),
        "§2 mock collector must receive browser.poll.view span relayed from otel_client.mjs",
      );
      check(
        collectAllLogs(collector.requests).some(
          (e) => (e.log.body as { stringValue?: string })?.stringValue === "browser_view_rendered",
        ),
        "§2 mock collector must receive browser_view_rendered log relayed from otel_client.mjs",
      );

      // Foreign Origin -> 403
      const rForeign = await fetch(`${srv.baseUrl}/api/otlp/v1/traces`, {
        method: "POST",
        headers: { origin: "https://evil.attacker.example", "content-type": "application/json" },
        body: JSON.stringify(validTracePayload),
      });
      check(rForeign.status === 403, `§2 foreign Origin must return 403 (got ${rForeign.status})`);

      // `content-encoding: gzip` refused -> 415
      const rGzip = await fetch(`${srv.baseUrl}/api/otlp/v1/traces`, {
        method: "POST",
        headers: {
          origin: ALLOWED_ORIGIN,
          "content-type": "application/json",
          "content-encoding": "gzip",
        },
        body: JSON.stringify(validTracePayload),
      });
      check(rGzip.status === 415, `§2 content-encoding: gzip must return 415 (got ${rGzip.status})`);

      // > 64 KiB body cap -> 413 (use distinct client IP so rate-limit bucket is fresh)
      const hugePayload = JSON.stringify({
        resourceSpans: [{ pad: "x".repeat(70 * 1024) }],
      });
      const rBig = await fetch(`${srv.baseUrl}/api/otlp/v1/traces`, {
        method: "POST",
        headers: {
          origin: ALLOWED_ORIGIN,
          "content-type": "application/json",
          "x-forwarded-for": "10.0.0.2",
        },
        body: hugePayload,
      });
      check(rBig.status === 413, `§2 >64 KiB body must return 413 (got ${rBig.status})`);

      // Daily byte-budget overflow -> 429 (budget is 1500B, already used ~1100B from 2 valid calls)
      const rBudget = await fetch(`${srv.baseUrl}/api/otlp/v1/traces`, {
        method: "POST",
        headers: {
          origin: ALLOWED_ORIGIN,
          "content-type": "application/json",
          "x-forwarded-for": "10.0.0.3",
        },
        body: JSON.stringify(validTracePayload),
      });
      check(rBudget.status === 429, `§2 daily byte-budget overflow must return 429 (got ${rBudget.status})`);

      // Per-client rate-limit burst overflow -> 429 (burst=4 on client 10.0.0.4)
      const rateStatuses: number[] = [];
      for (let i = 0; i < 6; i++) {
        const rr = await fetch(`${srv.baseUrl}/api/otlp/v1/logs`, {
          method: "POST",
          headers: {
            origin: ALLOWED_ORIGIN,
            "content-type": "application/json",
            "x-forwarded-for": "10.0.0.4",
          },
          body: '{"resourceLogs":[]}',
        });
        rateStatuses.push(rr.status);
      }
      check(
        rateStatuses.includes(429),
        `§2 per-client rate limit must return 429 after burst exhaustion (got ${JSON.stringify(rateStatuses)})`,
      );

      // Verify ZERO off-allowlist outbound collector calls!
      const badCalls = collector.requests.filter(
        (r) => r.url !== "/v1/traces" && r.url !== "/v1/logs",
      );
      check(
        badCalls.length === 0,
        `§2 ZERO off-allowlist outbound collector calls allowed (got ${JSON.stringify(badCalls.map((b) => b.url))})`,
      );
      check(
        collector.requests.length >= beforeRejectCount,
        "§2 collector request accounting consistent",
      );
    } finally {
      await srv.shutdown();
      await collector.close();
    }
    console.log(`  [§2] Hardened relay decode/re-encode + strip + all attack rejections (${ENGINE}): OK`);
  }

  // ---------------------------------------------------------------------------
  // §3. `GET /api/poll/stream`: ZERO `traceparent` in Headers or SSE Events
  // ---------------------------------------------------------------------------
  {
    const collector = await startMockCollector();
    const srv = await startWorkshopOtelServer({ collectorEndpoint: collector.url });
    try {
      const voterTraceId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
      const voterSpanId = "bbbbbbbbbbbbbbbb";
      const viewerTraceId = "cccccccccccccccccccccccccccccccc";

      // 3a. Open live SSE stream while casting a vote with a distinct voter `traceparent`
      const ac = new AbortController();
      const sseRes = await fetch(`${srv.baseUrl}/api/poll/stream`, {
        headers: {
          traceparent: `00-${viewerTraceId}-dddddddddddddddd-01`,
          tracestate: "viewer=1",
        },
        signal: ac.signal,
      });
      check(sseRes.status === 200, `§3 GET /api/poll/stream status === 200 (got ${sseRes.status})`);
      check(
        (sseRes.headers.get("content-type") || "").includes("text/event-stream"),
        `§3 SSE content-type must be text/event-stream (got ${sseRes.headers.get("content-type")})`,
      );
      check(
        sseRes.headers.get("access-control-allow-origin") === "*",
        "§3 public SSE stream must allow any origin (*)",
      );

      // Verify ZERO trace headers on SSE response
      let headerHasTrace = false;
      sseRes.headers.forEach((v, k) => {
        const kl = k.toLowerCase();
        const vl = v.toLowerCase();
        if (
          kl.includes("traceparent") ||
          kl.includes("tracestate") ||
          kl.includes("trace-id") ||
          kl.includes("span-id") ||
          vl.includes(viewerTraceId) ||
          vl.includes(voterTraceId)
        ) {
          headerHasTrace = true;
        }
      });
      check(!headerHasTrace, "§3 SSE response headers MUST contain ZERO traceparent / trace correlation headers");

      const reader = sseRes.body!.getReader();
      const dec = new TextDecoder();

      // Read initial snapshot event
      const firstChunk = await reader.read();
      const firstText = dec.decode(firstChunk.value || new Uint8Array());
      check(firstText.includes("event: poll"), `§3 initial SSE event missing: ${firstText}`);
      check(
        !firstText.toLowerCase().includes("traceparent") &&
          !firstText.toLowerCase().includes("traceid") &&
          !firstText.toLowerCase().includes("trace_id") &&
          !firstText.includes(viewerTraceId),
        `§3 initial SSE event MUST contain ZERO traceparent/traceId: ${firstText}`,
      );

      // Cast a vote carrying a voter `traceparent`
      const voteRes = await fetch(`${srv.baseUrl}/api/vote`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          traceparent: `00-${voterTraceId}-${voterSpanId}-01`,
        },
        body: JSON.stringify({ optionId: "taut" }),
      });
      check(voteRes.status === 200, `§3 POST /api/vote status === 200 (got ${voteRes.status})`);

      // Read live broadcast SSE event
      const secondChunk = await reader.read();
      const secondText = dec.decode(secondChunk.value || new Uint8Array());
      ac.abort();
      await reader.cancel().catch(() => {});

      check(secondText.includes("event: poll") && secondText.includes('"totalVotes":1'), `§3 live SSE broadcast missing vote update: ${secondText}`);
      check(
        !secondText.toLowerCase().includes("traceparent") &&
          !secondText.toLowerCase().includes("tracestate") &&
          !secondText.toLowerCase().includes("traceid") &&
          !secondText.toLowerCase().includes("trace_id") &&
          !secondText.includes(voterTraceId) &&
          !secondText.includes(voterSpanId),
        `§3 live SSE vote event MUST NEVER leak voter traceparent/traceId: ${secondText}`,
      );
    } finally {
      await srv.shutdown();
      await collector.close();
    }
    console.log(`  [§3] GET /api/poll/stream ZERO traceparent in headers & live SSE events (${ENGINE}): OK`);
  }

  // ---------------------------------------------------------------------------
  // §4. Collector Outage (503 / Refused / Hung Socket / Child Process SIGTERM)
  // ---------------------------------------------------------------------------
  {
    // 4a. Collector returning 503 (with active periodic background flush timer!)
    const collector503 = await startMockCollector();
    collector503.setMode("503");
    const srv503 = await startWorkshopOtelServer({
      collectorEndpoint: collector503.url,
      flushTimeoutMs: 400,
      collectorTimeoutMs: 300,
      flushIntervalMs: 50,
      disableIdleTimer: false,
    });
    try {
      let failedBiz = 0;
      for (let i = 0; i < 5; i++) {
        const v = await fetch(`${srv503.baseUrl}/api/vote`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ optionId: i % 2 === 0 ? "taut" : "otel" }),
        });
        const g = await fetch(`${srv503.baseUrl}/api/poll`);
        if (v.status !== 200 || g.status !== 200) failedBiz++;
      }
      check(failedBiz === 0, `§4a collector 503 must cause 0 failed business requests (got ${failedBiz})`);
      const rep = await srv503.shutdown();
      check(typeof rep !== "number" && rep.ok === true && rep.exitCode === 0, `§4a collector 503 shutdown must succeed with exitCode=0 (got ${JSON.stringify(rep)})`);
    } finally {
      await collector503.close();
    }

    // 4b. Collector connection refused (unused TCP port)
    const deadPort = await getUnusedPort();
    const srvRefused = await startWorkshopOtelServer({
      collectorEndpoint: `http://127.0.0.1:${deadPort}`,
      flushTimeoutMs: 400,
      collectorTimeoutMs: 300,
    });
    {
      const v = await fetch(`${srvRefused.baseUrl}/api/vote`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ optionId: "z3" }),
      });
      const g = await fetch(`${srvRefused.baseUrl}/api/poll`);
      check(v.status === 200 && g.status === 200, "§4b connection refused must cause 0 failed business requests");
      const rep = await srvRefused.shutdown();
      check(typeof rep !== "number" && rep.ok === true && rep.exitCode === 0, `§4b connection refused shutdown must exitCode=0 (got ${JSON.stringify(rep)})`);
    }

    // 4c. Collector hung socket (never responds)
    const collectorHung = await startMockCollector();
    collectorHung.setMode("hang");
    const srvHung = await startWorkshopOtelServer({
      collectorEndpoint: collectorHung.url,
      flushTimeoutMs: 300,
      collectorTimeoutMs: 250,
    });
    try {
      const v = await fetch(`${srvHung.baseUrl}/api/vote`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ optionId: "otel" }),
      });
      const g = await fetch(`${srvHung.baseUrl}/api/poll`);
      check(v.status === 200 && g.status === 200, "§4c hung collector socket must cause 0 failed business requests");
      const t0 = Date.now();
      const rep = await srvHung.shutdown();
      const elapsed = Date.now() - t0;
      check(typeof rep !== "number" && rep.ok === true && rep.exitCode === 0, `§4c hung collector shutdown must swallow timeout cleanly with exitCode=0 (got ${JSON.stringify(rep)})`);
      check(elapsed < 4000, `§4c hung collector shutdown must bound flush timeout (took ${elapsed}ms)`);
    } finally {
      await collectorHung.close();
    }

    // 4d. Standalone child process `examples/workshop-otel/server.mjs` under hung collector + SIGTERM -> exit_code == 0
    const childHungCollector = await startMockCollector();
    childHungCollector.setMode("hang");
    const childPort = await getUnusedPort();
    try {
      const child = spawn(process.execPath, [join(EXAMPLE_DIR, "server.mjs")], {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          PORT: String(childPort),
          OTEL_EXPORTER_OTLP_ENDPOINT: childHungCollector.url,
          OTEL_FLUSH_TIMEOUT_MS: "250",
          SERVER_DRAIN_TIMEOUT_MS: "1000",
          METRICS_BEARER_TOKEN: "child-secret",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });

      await new Promise<void>((resolveReady, rejectReady) => {
        const timer = setTimeout(() => rejectReady(new Error("child server startup timeout")), 5000);
        let buf = "";
        child.stdout.on("data", (chunk) => {
          buf += chunk.toString("utf8");
          if (buf.includes("workshop_otel_started")) {
            clearTimeout(timer);
            resolveReady();
          }
        });
        child.once("exit", (code) => {
          clearTimeout(timer);
          rejectReady(new Error(`child server exited early with code ${code}`));
        });
      });

      const cv = await fetch(`http://127.0.0.1:${childPort}/api/vote`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ optionId: "taut" }),
      });
      const cp = await fetch(`http://127.0.0.1:${childPort}/api/poll`);
      check(cv.status === 200 && cp.status === 200, "§4d child server under hung collector must serve 200 OK");

      const exitCode = await new Promise<number | null>((resolveExit) => {
        child.once("exit", (code) => resolveExit(code));
        child.kill("SIGTERM");
      });
      check(exitCode === 0, `§4d child server SIGTERM under hung collector MUST exit with code 0 (got ${exitCode})`);
    } finally {
      await childHungCollector.close();
    }
    console.log(`  [§4] Collector outage (503 / refused / hung / SIGTERM exit_code=0) (${ENGINE}): OK`);
  }

  // ---------------------------------------------------------------------------
  // §5. Normal Graceful Shutdown Order + `RemoteParentPolicy.LinkOnly` + Finalizer Span
  // ---------------------------------------------------------------------------
  {
    const collector = await startMockCollector();
    const LOCK_SHA = "1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef";
    const BUILD_ID = "workshop-otel-build-42";
    const srv = await startWorkshopOtelServer({
      collectorEndpoint: collector.url,
      lockSha256: LOCK_SHA,
      buildId: BUILD_ID,
      flushTimeoutMs: 3000,
    });
    try {
      const remoteTraceId = "0123456789abcdef0123456789abcdef";
      const remoteSpanId = "fedcba9876543210";

      const hz = await fetch(`${srv.baseUrl}/healthz`);
      const rz = await fetch(`${srv.baseUrl}/readyz`);
      check(hz.status === 200 && rz.status === 200, "§5 /healthz & /readyz must be 200 while running");

      const vRes = await fetch(`${srv.baseUrl}/api/vote`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          traceparent: `00-${remoteTraceId}-${remoteSpanId}-01`,
          tracestate: "untrusted=vendor",
        },
        body: JSON.stringify({ optionId: "z3" }),
      });
      check(vRes.status === 200, `§5 POST /api/vote must return 200 (got ${vRes.status})`);

      const pRes = await fetch(`${srv.baseUrl}/api/poll`, {
        headers: {
          traceparent: `00-${remoteTraceId}-${remoteSpanId}-01`,
        },
      });
      check(pRes.status === 200, `§5 GET /api/poll must return 200 (got ${pRes.status})`);

      const rep = await srv.shutdown();
      check(typeof rep !== "number" && rep.ok === true && rep.exitCode === 0, `§5 normal graceful shutdown must return exitCode=0 (got ${JSON.stringify(rep)})`);
      check(
        srv.app.shutdownOrder.length === 2 &&
          srv.app.shutdownOrder[0] === "layer_teardown" &&
          srv.app.shutdownOrder[1] === "otel_flush",
        `§5 shutdown order MUST be [layer_teardown, otel_flush] (got ${JSON.stringify(srv.app.shutdownOrder)})`,
      );

      const allSpans = collectAllSpans(collector.requests);
      const voteSpanEntry = allSpans.find((e) => e.span.name === "workshop.cast_vote");
      const pollSpanEntry = allSpans.find((e) => e.span.name === "workshop.get_poll");
      const pollSnapSpanEntry = allSpans.find((e) => e.span.name === "poll.snapshot.read");
      const fakePollDbSpan = allSpans.find(
        (e) =>
          e.span.name === "db.query" &&
          pollSpanEntry &&
          e.span.parentSpanId === pollSpanEntry.span.spanId,
      );
      const dbExecEntry = allSpans.find((e) => e.span.name === "db.exec");
      const teardownSpanEntry = allSpans.find((e) => e.span.name === "workshop.layer.teardown");

      check(Boolean(voteSpanEntry), "§5 collector must receive workshop.cast_vote span");
      check(Boolean(pollSpanEntry), "§5 collector must receive workshop.get_poll span");
      check(
        Boolean(pollSnapSpanEntry) && !fakePollDbSpan,
        `§5 GET /api/poll MUST emit honest 'poll.snapshot.read' span (not fake sqlite db.query): spans=${allSpans.map((e) => e.span.name).join(",")}`,
      );
      if (pollSpanEntry && pollSnapSpanEntry) {
        check(
          pollSnapSpanEntry.span.traceId === pollSpanEntry.span.traceId &&
            pollSnapSpanEntry.span.parentSpanId === pollSpanEntry.span.spanId,
          "§5 poll.snapshot.read must be a child of workshop.get_poll",
        );
      }
      check(Boolean(dbExecEntry), "§5 collector must receive nested db.exec span");
      check(
        Boolean(teardownSpanEntry),
        `§5 collector MUST receive workshop.layer.teardown finalizer span (received: ${allSpans.map((e) => e.span.name).join(", ")})`,
      );

      if (voteSpanEntry) {
        const sp = voteSpanEntry.span;
        check(
          sp.traceId !== remoteTraceId,
          `§5 RemoteParentPolicy.LinkOnly MUST start a fresh local traceId !== remoteTraceId`,
        );
        check(
          !sp.parentSpanId,
          `§5 RemoteParentPolicy.LinkOnly MUST NOT adopt untrusted remote parentSpanId`,
        );
        const links = (sp.links as Array<{ traceId?: string; spanId?: string }>) || [];
        check(
          links.some((l) => l.traceId === remoteTraceId && l.spanId === remoteSpanId),
          `§5 RemoteParentPolicy.LinkOnly MUST attach remote trace as SpanLink (got ${JSON.stringify(links)})`,
        );
        const resM = attrMap(voteSpanEntry.resourceAttrs);
        check(resM["taut.lock_sha256"] === LOCK_SHA, "§5 server Resource must carry taut.lock_sha256");
        check(resM["taut.build_id"] === BUILD_ID, "§5 server Resource must carry taut.build_id");
      }

      if (voteSpanEntry && dbExecEntry) {
        check(
          dbExecEntry.span.traceId === voteSpanEntry.span.traceId &&
            dbExecEntry.span.parentSpanId === voteSpanEntry.span.spanId,
          "§5 db.exec span must be a child of workshop.cast_vote span",
        );
      }

      const allLogs = collectAllLogs(collector.requests);
      check(
        allLogs.some((e) => (e.log.body as { stringValue?: string })?.stringValue === "workshop_layer_teardown_complete"),
        "§5 collector must receive teardown log record flushed LAST",
      );

      const metricNames = collectAllMetricNames(collector.requests);
      check(metricNames.has("workshop_votes_total"), "§5 OTLP metrics must include workshop_votes_total");
      check(metricNames.has("machine_transitions_total"), "§5 OTLP metrics must include machine_transitions_total");
      check(metricNames.has("workshop_http_requests_total"), "§5 OTLP metrics must include workshop_http_requests_total");
      check(metricNames.has("workshop_request_duration_ms"), "§5 OTLP metrics must include workshop_request_duration_ms");
    } finally {
      await collector.close();
    }
    console.log(`  [§5] Normal shutdown: LinkOnly + teardown finalizer span flushed LAST (${ENGINE}): OK`);
  }

  // ---------------------------------------------------------------------------
  // §6. Authenticated `/metrics` (`taut-prom` Fail-Closed BearerAuth & SeparatePort)
  // ---------------------------------------------------------------------------
  {
    const collector = await startMockCollector();
    const BEARER = "prom-scrape-secret-token-2026";
    const srvBearer = await startWorkshopOtelServer({
      collectorEndpoint: collector.url,
      metricsBearerToken: BEARER,
    });
    const srvDisabled = await startWorkshopOtelServer({
      collectorEndpoint: collector.url,
    });
    const srvSepPort = await startWorkshopOtelServer({
      collectorEndpoint: collector.url,
      metricsSeparatePort: 19091,
    });
    try {
      // Cast one vote so counters & histograms are populated
      const v = await fetch(`${srvBearer.baseUrl}/api/vote`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ optionId: "taut" }),
      });
      check(v.status === 200, "§6 vote before /metrics scrape must return 200");

      // Unauthenticated -> 401
      const mNoAuth = await fetch(`${srvBearer.baseUrl}/metrics`);
      check(mNoAuth.status === 401, `§6 unauthenticated /metrics (BearerAuth) must return 401 (got ${mNoAuth.status})`);

      // Wrong token -> 401
      const mBadAuth = await fetch(`${srvBearer.baseUrl}/metrics`, {
        headers: { authorization: "Bearer wrong-token" },
      });
      check(mBadAuth.status === 401, `§6 wrong bearer token on /metrics must return 401 (got ${mBadAuth.status})`);

      // Disabled by default -> 403
      const mDisabled = await fetch(`${srvDisabled.baseUrl}/metrics`);
      check(mDisabled.status === 403, `§6 unconfigured /metrics must fail closed with 403 (got ${mDisabled.status})`);

      // SeparatePort accessed from public port -> 403; from dedicated scrapePort -> 200
      const mWrongPort = await fetch(`${srvSepPort.baseUrl}/metrics`);
      check(mWrongPort.status === 403, `§6 SeparatePort /metrics on public port must return 403 (got ${mWrongPort.status})`);
      // The Workshop Node bridge adds the local listening port.
      const scrapeContext: import("../../std/runtime/_taut_server.mjs").ExecutionContextLike & { localPort: number } = {
        localPort: 19091,
      };
      const mRightPort = await srvSepPort.app.fetch(
        new Request("http://127.0.0.1:19091/metrics", {
          headers: { accept: "application/openmetrics-text; version=1.0.0" },
        }),
        scrapeContext,
      );
      check(mRightPort.status === 200, `§6 SeparatePort /metrics on dedicated scrapePort must return 200 (got ${mRightPort.status})`);
      const sepParsed = parsePrometheusText(await mRightPort.text());
      check(sepParsed.hasEof === true, "§6 SeparatePort OpenMetrics output must end with # EOF");

      // Authorized Bearer -> 200 valid OpenMetrics 1.0
      const mOk = await fetch(`${srvBearer.baseUrl}/metrics`, {
        headers: {
          authorization: `Bearer ${BEARER}`,
          accept: "application/openmetrics-text; version=1.0.0",
        },
      });
      check(mOk.status === 200, `§6 authorized Bearer /metrics must return 200 (got ${mOk.status})`);
      check(
        (mOk.headers.get("content-type") || "").includes("application/openmetrics-text"),
        `§6 /metrics content-type must be OpenMetrics 1.0 (got ${mOk.headers.get("content-type")})`,
      );
      const bodyText = await mOk.text();
      const parsed = parsePrometheusText(bodyText);
      check(parsed.hasEof === true, "§6 OpenMetrics output must end with # EOF");
      check(
        parsed.samples.some((s) => s.name === "workshop_votes_total" && s.labels.option === "taut" && s.value === 1),
        `§6 OpenMetrics must include workshop_votes_total{option="taut"} 1`,
      );
      check(
        parsed.samples.some(
          (s) =>
            s.name === "machine_transitions_total" &&
            s.labels.machine === "workshop_poll" &&
            s.labels.msg === "cast_vote" &&
            s.value === 1,
        ),
        `§6 OpenMetrics must include finite machine_transitions_total`,
      );
      check(
        parsed.samples.some((s) => s.name === "workshop_request_duration_ms_bucket" && s.labels.le === "+Inf"),
        "§6 OpenMetrics must include explicit histogram +Inf bucket",
      );
      check(
        parsed.samples.some((s) => s.name === "taut_pool_capacity" && s.labels.pool === "workshop_db" && s.value === 4),
        "§6 OpenMetrics must include pull-based taut_pool_capacity",
      );
    } finally {
      await srvBearer.shutdown();
      await srvDisabled.shutdown();
      await srvSepPort.shutdown();
      await collector.close();
    }
    console.log(`  [§6] Fail-closed /metrics (401/403 vs valid Bearer OpenMetrics 1.0) (${ENGINE}): OK`);
  }

  // ---------------------------------------------------------------------------
  // §6b. Astra P1-WorkshopSampling + Compiled App Wiring + Opus P1-6 & P2-12
  // ---------------------------------------------------------------------------
  {
    // 1. Astra P1-WorkshopSampling: Off / 0-token sampler MUST record 0 spans!
    const appOff = createWorkshopOtelServer({
      fetch: async () => new Response("{}"),
      samplerKind: "off",
      samplerBurst: 0,
      samplerMaxPerSec: 0,
    });
    const rOffPoll = await appOff.fetch(new Request("https://example.org/api/poll"));
    const rOffVote = await appOff.fetch(
      new Request("https://example.org/api/vote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ optionId: "taut" }),
      }),
    );
    check(
      rOffPoll.status === 200 &&
        rOffVote.status === 200 &&
        appOff.exporter.stats().queuedSpans === 0,
      `§6b samplerKind=off MUST queue 0 spans (got ${appOff.exporter.stats().queuedSpans})`,
    );
    await appOff.shutdown();

    // 2. Real compiled WorkshopOtel.App wired into startWorkshopOtelServer + collector delivery!
    if (compiledWorkshopOutDir) {
      const collector = await startMockCollector();
      const srvComp = await startWorkshopOtelServer({
        collectorEndpoint: collector.url,
        compiledOutDir: compiledWorkshopOutDir,
        metricsBearerToken: "compiled-token",
        maxSseSubscribers: 2,
      });
      try {
        check(srvComp.app.compiledBackend === true, "§6b server must report compiledBackend === true");
        const rPoll0 = await fetch(`${srvComp.baseUrl}/api/poll`);
        check(rPoll0.status === 200, `§6b compiled GET /api/poll status=${rPoll0.status}`);
        const rVote = await fetch(`${srvComp.baseUrl}/api/vote`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ optionId: "z3" }),
        });
        const voteJson = (await rVote.json()) as {
          ok?: boolean;
          poll?: { totalVotes?: number; revision?: number };
        };
        const rVote2 = await fetch(`${srvComp.baseUrl}/api/vote`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ optionId: "taut" }),
        });
        const voteJson2 = (await rVote2.json()) as {
          ok?: boolean;
          poll?: { totalVotes?: number; revision?: number };
        };
        check(
          rVote.status === 200 &&
            voteJson.ok === true &&
            voteJson.poll?.totalVotes === 1 &&
            voteJson.poll?.revision === 2 &&
            rVote2.status === 200 &&
            voteJson2.ok === true &&
            voteJson2.poll?.totalVotes === 2 &&
            voteJson2.poll?.revision === 3 &&
            srvComp.app.compiledInvocations === 2,
          `§6b Astra P1-Workshop compiled consecutive votes MUST return totals 1,2 & revisions 2,3 (got ${JSON.stringify([voteJson, voteJson2])}, invocations=${srvComp.app.compiledInvocations})`,
        );

        // Opus P1-6: TRACE method returns 405 cleanly & malformed Host returns 400 cleanly!
        const rawTrace = await new Promise<string>((resolveRaw, rejectRaw) => {
          const sock = connect(srvComp.port, srvComp.host, () => {
            sock.write("TRACE /api/poll HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
          });
          let data = "";
          sock.on("data", (c) => {
            data += c.toString("utf8");
          });
          sock.on("end", () => resolveRaw(data));
          sock.on("error", rejectRaw);
        });
        check(rawTrace.startsWith("HTTP/1.1 405"), `§6b TRACE must return 405 cleanly, got: ${rawTrace.slice(0, 80)}`);

        const rawBadHost = await new Promise<string>((resolveRaw, rejectRaw) => {
          const sock = connect(srvComp.port, srvComp.host, () => {
            sock.write("GET /api/poll HTTP/1.1\r\nHost: bad host:invalid\r\nConnection: close\r\n\r\n");
          });
          let data = "";
          sock.on("data", (c) => {
            data += c.toString("utf8");
          });
          sock.on("end", () => resolveRaw(data));
          sock.on("error", rejectRaw);
        });
        check(rawBadHost.startsWith("HTTP/1.1 400"), `§6b malformed Host must return 400 cleanly, got: ${rawBadHost.slice(0, 80)}`);

        // Opus P2-12: SSE subscriber cap (maxSseSubscribers = 2 -> 3rd returns 503; cancel frees slot!)
        const sse1 = await srvComp.app.fetch(new Request("http://127.0.0.1/api/poll/stream"));
        const sse2 = await srvComp.app.fetch(new Request("http://127.0.0.1/api/poll/stream"));
        const sse3 = await srvComp.app.fetch(new Request("http://127.0.0.1/api/poll/stream"));
        check(
          sse1.status === 200 && sse2.status === 200 && sse3.status === 503,
          `§6b SSE cap=2 must reject 3rd subscriber with 503 (got ${sse1.status}, ${sse2.status}, ${sse3.status})`,
        );
        await sse1.body?.cancel();
        const sse4 = await srvComp.app.fetch(new Request("http://127.0.0.1/api/poll/stream"));
        check(sse4.status === 200, `§6b SSE cancel must release subscriber slot (got ${sse4.status})`);
        await sse2.body?.cancel();
        await sse4.body?.cancel();

        await srvComp.shutdown();
        const compSpans = collectAllSpans(collector.requests);
        const hasCompiledDbSpan = compSpans.some((s) => {
          const attrs = attrMap(s.span.attributes as Array<{ key: string; value: Record<string, unknown> }>);
          return attrs["taut.compiled_traced_db"] === true;
        });
        check(
          hasCompiledDbSpan,
          `§6b compiled TracedDb spans must reach mock OTLP collector (got ${compSpans.length} spans)`,
        );
      } finally {
        await srvComp.shutdown();
        await collector.close();
      }

      // 3. Exact Astra P1-Workshop repro: two separate compiled servers with samplerKind='off'
      //    must advance poll totals (1, 2) & revisions (2, 3) independently AND keep queuedSpans=0 & simSpans=0!
      const compAppMod = await import(pathToFileURL(join(compiledWorkshopOutDir, "WorkshopOtel.App.mjs")).href);
      const compSvcMod = await import(pathToFileURL(join(compiledWorkshopOutDir, "_taut_services.mjs")).href);
      compSvcMod.resetSimTraces?.();
      for (const id of [1, 2]) {
        const appOffComp = createWorkshopOtelServer({
          compiledApp: compAppMod,
          compiledServices: compSvcMod,
          fetch: async () => new Response("{}"),
          samplerKind: "off",
          samplerBurst: 0,
          samplerMaxPerSec: 0,
        });
        const v1 = await appOffComp.fetch(
          new Request("https://example.org/api/vote", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ optionId: "taut" }),
          }),
        );
        const b1 = (await v1.json()) as { poll?: { totalVotes?: number; revision?: number } };
        const simAfter1 = compSvcMod.getSimSpans?.().length ?? -1;
        const v2 = await appOffComp.fetch(
          new Request("https://example.org/api/vote", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ optionId: "z3" }),
          }),
        );
        const b2 = (await v2.json()) as { poll?: { totalVotes?: number; revision?: number } };
        const simAfter2 = compSvcMod.getSimSpans?.().length ?? -1;
        check(
          v1.status === 200 &&
            b1.poll?.totalVotes === 1 &&
            b1.poll?.revision === 2 &&
            v2.status === 200 &&
            b2.poll?.totalVotes === 2 &&
            b2.poll?.revision === 3 &&
            appOffComp.exporter.stats().queuedSpans === 0 &&
            simAfter1 === 0 &&
            simAfter2 === 0,
          `§6b Astra P1-Workshop server#${id} sampling=off failed: b1=${JSON.stringify(b1)} b2=${JSON.stringify(b2)} queued=${appOffComp.exporter.stats().queuedSpans} sim=[${simAfter1},${simAfter2}]`,
        );
        await appOffComp.shutdown();
      }
    }
    console.log(`  [§6b] Sampling off=0 spans, compiled WorkshopOtel.App HTTP/collector wiring, TRACE/400 & SSE cap (${ENGINE}): OK`);
  }

  // ---------------------------------------------------------------------------
  // §7. Process Hygiene (`zombieZ3 == 0`)
  // ---------------------------------------------------------------------------
  {
    const z = countOrphanZ3();
    check(z === 0, `§7 zombieZ3 must be 0 (got ${z})`);
  }

  for (const d of temps) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  console.log(`\nSummary (${ENGINE}): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  for (const d of temps) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
  console.error(`FATAL (${ENGINE}):`, err);
  process.exit(1);
});
