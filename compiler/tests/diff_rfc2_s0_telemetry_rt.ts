/**
 * Taut RFC-0002 Stage 0 — Telemetry Runtime & Stdlib Verification Suite
 * (`R0-12`, `R0-14a/b/c/d`, `R0-15`, `R0-4` Host on live trace FFI)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_s0_telemetry_rt.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_rfc2_s0_telemetry_rt.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");

interface CmdResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

let passed = 0;
let failed = 0;

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    }
  }
  if (!bin) {
    for (const rel of ["../tautc", "../.blood/tautc"]) {
      const candidate = resolve(__dirname, rel);
      if (existsSync(candidate)) {
        bin = candidate;
        break;
      }
    }
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (binary not found)");
  }
  return bin;
}

function runBin(bin: string, args: string[], cwd?: string): CmdResult {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    cwd,
    maxBuffer: 32 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

function createPinnedBaselineStd(baseTmp: string): string {
  const pinStd = join(baseTmp, "pin_std");
  mkdirSync(join(pinStd, "Core"), { recursive: true });
  mkdirSync(join(pinStd, "runtime"), { recursive: true });
  const manifest = JSON.parse(readFileSync(join(STD_DIR, "manifest.json"), "utf8")) as {
    files: Array<{ path: string; sha256: string }>;
  };
  cpSync(join(STD_DIR, "manifest.json"), join(pinStd, "manifest.json"));
  for (const entry of manifest.files) {
    const dst = join(pinStd, entry.path);
    mkdirSync(dirname(dst), { recursive: true });
    const livePath = join(STD_DIR, entry.path);
    const liveBuf = existsSync(livePath) ? readFileSync(livePath) : null;
    const liveHash = liveBuf ? createHash("sha256").update(liveBuf).digest("hex") : "";
    if (liveBuf && liveHash === entry.sha256) {
      writeFileSync(dst, liveBuf);
      continue;
    }
    const revList = spawnSync("git", ["rev-list", "-n", "20", "HEAD", "--", `std/${entry.path}`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    const commits = revList.status === 0 ? revList.stdout.trim().split(/\s+/).filter(Boolean) : [];
    let matchedBuf: Buffer | null = null;
    for (const sha of commits) {
      const blob = spawnSync("git", ["show", `${sha}:std/${entry.path}`], {
        cwd: REPO_ROOT,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (blob.status === 0 && blob.stdout) {
        const h = createHash("sha256").update(blob.stdout).digest("hex");
        if (h === entry.sha256) {
          matchedBuf = blob.stdout;
          break;
        }
      }
    }
    if (!matchedBuf) {
      throw new Error(`Unable to locate pinned baseline blob for std/${entry.path} (sha256=${entry.sha256})`);
    }
    writeFileSync(dst, matchedBuf);
  }
  return pinStd;
}

function rewriteForTestStd(src: string): string {
  return src
    .replace(/\bCore\.(Time|Bytes)\b/g, "TelCore.$1")
    .replace(/\bStd\.Host\.(Client|Server)\b/g, "TelStd.Host.$1")
    .replace(/\bStd\.(Clock|Random|Config|Log|Trace|Metrics|Crypto)\b/g, "TelStd.$1");
}

function stageTelemetryStdlib(projRoot: string, includeClient = false): void {
  for (const f of ["Time", "Bytes"]) {
    const raw = readFileSync(join(STD_DIR, `Core/${f}.tt`), "utf8");
    writeProjFile(projRoot, `src/TelCore/${f}.tt`, rewriteForTestStd(raw));
  }
  for (const f of ["Clock", "Random", "Config", "Log", "Trace", "Metrics", "Crypto"]) {
    const raw = readFileSync(join(STD_DIR, `Std/${f}.tt`), "utf8");
    writeProjFile(projRoot, `src/TelStd/${f}.tt`, rewriteForTestStd(raw));
  }
  const serverRaw = readFileSync(join(STD_DIR, "Std/Host/Server.tt"), "utf8");
  writeProjFile(projRoot, "src/TelStd/Host/Server.tt", rewriteForTestStd(serverRaw));
  if (includeClient) {
    const clientRaw = readFileSync(join(STD_DIR, "Std/Host/Client.tt"), "utf8");
    writeProjFile(projRoot, "src/TelStd/Host/Client.tt", rewriteForTestStd(clientRaw));
  }
}

function makeDeferred<T = void>(): {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
} {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(n = 8): Promise<void> {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`=== RFC-0002 Stage 0 Telemetry Runtime & Stdlib Suite (${engine}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  const baseTmp = mkTmp("taut_rfc2_tel_base_");
  const pinStd = createPinnedBaselineStd(baseTmp);

  try {
    const svc = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_services.mjs")).href);
    const simRt = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_sim.mjs")).href);

    // -----------------------------------------------------------------------
    // §1. R0-14a: Explicit Upper-Inclusive Histogram Buckets, NaN/±Inf Rejection, 5M Heap
    // -----------------------------------------------------------------------
    {
      svc.resetLiveMetrics();
      svc.resetSimMetrics();

      // Non-finite rejection BEFORE mutating count/sum/min/max or creating a bucket
      svc.live_metrics_histogram_observe("nan_only", Number.NaN, [{ key: "k", value: "v" }]);
      svc.live_metrics_histogram_observe("nan_only", Number.POSITIVE_INFINITY, [{ key: "k", value: "v" }]);
      svc.live_metrics_histogram_observe("nan_only", Number.NEGATIVE_INFINITY, [{ key: "k", value: "v" }]);
      const snapNanOnly = svc.getLiveMetrics();
      check(
        snapNanOnly.histograms["nan_only|k=v"] === undefined,
        `§1a non-finite observations must NOT create histogram bucket: ${JSON.stringify(snapNanOnly.histograms)}`,
      );
      check(
        snapNanOnly.stats.dropped_count === 3,
        `§1a 3 non-finite observations must increment dropped_count=3, got ${snapNanOnly.stats.dropped_count}`,
      );

      // Valid observations + subsequent NaN/±Inf must NOT poison count/sum/min/max/counts
      svc.resetLiveMetrics();
      const samples = [-5, 0, 5, 5.0001, 10, 10000, 10000.01];
      for (const s of samples) {
        svc.live_metrics_histogram_observe("req_ms", s, [{ key: "route", value: "/orders" }]);
      }
      svc.live_metrics_histogram_observe("req_ms", Number.NaN, [{ key: "route", value: "/orders" }]);
      svc.live_metrics_histogram_observe("req_ms", Infinity, [{ key: "route", value: "/orders" }]);
      svc.live_metrics_histogram_observe("req_ms", -Infinity, [{ key: "route", value: "/orders" }]);

      const hSnap = svc.getLiveMetrics().histograms["req_ms|route=/orders"];
      check(hSnap !== undefined, "§1a histogram bucket must exist");
      check(!("values" in hSnap), "§1a histogram bucket must NOT retain raw values[] array");
      check(hSnap.counts instanceof Uint32Array, "§1a histogram counts must be Uint32Array");
      check(
        hSnap.counts.length === hSnap.bounds.length + 1,
        `§1a counts.length (${hSnap.counts.length}) must equal bounds.length + 1 (${hSnap.bounds.length + 1})`,
      );
      check(hSnap.count === 7, `§1a count must stay 7 after NaN/±Inf, got ${hSnap.count}`);
      check(hSnap.min === -5 && hSnap.max === 10000.01, `§1a min/max corrupted: min=${hSnap.min}, max=${hSnap.max}`);
      check(Number.isFinite(hSnap.sum) && Math.abs(hSnap.sum - 20015.0101) < 1e-6, `§1a sum mismatch: ${hSnap.sum}`);
      // Default bounds: [0, 5, 10, 25, 50, 75, 100, 250, 500, 750, 1000, 2500, 5000, 7500, 10000]
      // -5, 0 -> bucket 0 (<=0): 2
      // 5 -> bucket 1 (<=5): 1
      // 5.0001, 10 -> bucket 2 (<=10): 2
      // 10000 -> bucket 14 (<=10000): 1
      // 10000.01 -> bucket 15 (+Inf): 1
      check(hSnap.counts[0] === 2, `§1a bucket[<=0] expected 2, got ${hSnap.counts[0]}`);
      check(hSnap.counts[1] === 1, `§1a bucket[<=5] expected 1, got ${hSnap.counts[1]}`);
      check(hSnap.counts[2] === 2, `§1a bucket[<=10] expected 2, got ${hSnap.counts[2]}`);
      check(hSnap.counts[14] === 1, `§1a bucket[<=10000] expected 1, got ${hSnap.counts[14]}`);
      check(hSnap.counts[15] === 1, `§1a bucket[+Inf] expected 1, got ${hSnap.counts[15]}`);

      // Non-finite guard on counter & gauge too
      svc.live_metrics_counter_inc("c_guard", 5, []);
      svc.live_metrics_counter_inc("c_guard", Number.NaN, []);
      svc.live_metrics_counter_inc("c_guard", Infinity, []);
      svc.live_metrics_gauge_set("g_guard", 42.5, []);
      svc.live_metrics_gauge_set("g_guard", Number.NaN, []);
      svc.live_metrics_gauge_set("g_guard", -Infinity, []);
      const gSnap = svc.getLiveMetrics();
      check(gSnap.counters["c_guard|"] === 5, `§1a counter poisoned by non-finite: ${gSnap.counters["c_guard|"]}`);
      check(gSnap.gauges["g_guard|"] === 42.5, `§1a gauge poisoned by non-finite: ${gSnap.gauges["g_guard|"]}`);

      // 5,000,000 histogram observations: O(B) constant memory (~0 MB heap growth, 0 drops!)
      svc.resetLiveMetrics();
      if (typeof (globalThis as { gc?: () => void }).gc === "function") {
        (globalThis as { gc: () => void }).gc();
      }
      const heapBefore = process.memoryUsage().heapUsed;
      const labels5M = [{ key: "op", value: "query" }];
      for (let i = 0; i < 5_000_000; i++) {
        svc.live_metrics_histogram_observe("latency_5m", (i & 16383) * 0.75, labels5M);
      }
      const heapAfter = process.memoryUsage().heapUsed;
      const heapDeltaMb = (heapAfter - heapBefore) / (1024 * 1024);
      const snap5M = svc.getLiveMetrics();
      const b5M = snap5M.histograms["latency_5m|op=query"];
      let bucketSum = 0;
      for (let i = 0; i < b5M.counts.length; i++) bucketSum += b5M.counts[i];
      check(b5M.count === 5_000_000, `§1b 5M histogram count expected 5000000, got ${b5M.count}`);
      check(bucketSum === 5_000_000, `§1b 5M histogram bucket sum expected 5000000, got ${bucketSum}`);
      check(snap5M.stats.dropped_count === 0, `§1b 5M live histogram must have 0 drops, got ${snap5M.stats.dropped_count}`);
      check(heapDeltaMb < 20, `§1b 5M histogram heap growth must be near 0 MB (O(B)), got ${heapDeltaMb.toFixed(2)} MB`);

      console.log(`  [§1] R0-14a explicit histogram buckets, NaN/±Inf safety & 5M obs (${heapDeltaMb.toFixed(2)} MB delta, ${engine}): OK`);
    }

    // -----------------------------------------------------------------------
    // §2. R0-14b: Draining Trace Ring Buffer (5k & 1M spans), Single-Flight Flush Storm,
    //     Stale-Resolve Isolation, and `flush_async` Hook Support
    // -----------------------------------------------------------------------
    {
      // 2a. 5,000/5,000 live spans reach exporter with maxBuffer: 1024 (old bug dropped after 1024!)
      let exported5k = 0;
      svc.configureTracing({
        maxBuffer: 1024,
        exporter: () => {
          exported5k++;
        },
      });
      const liveTracer = svc.trace_create_live_tracer_state();
      for (let i = 0; i < 5000; i++) {
        const h = svc.trace_start_span_owned(liveTracer, "req", []);
        svc.trace_end_span_owned(liveTracer, h, true, "");
      }
      const st5k = svc.getTraceStats();
      check(exported5k === 5000 && st5k.exported_count === 5000, `§2a expected 5000/5000 spans exported, got ${exported5k} / ${JSON.stringify(st5k)}`);
      check(st5k.dropped_count === 0 && st5k.buffered_count === 0, `§2a expected 0 drops & 0 buffered, got ${JSON.stringify(st5k)}`);

      // 2b. 1,000,000/1,000,000 live spans reach exporter with tiny maxBuffer: 64!
      let exported1M = 0;
      svc.configureTracing({
        maxBuffer: 64,
        exporter: () => {
          exported1M++;
        },
      });
      const liveTracer1M = svc.trace_create_live_tracer_state();
      for (let i = 0; i < 1_000_000; i++) {
        const h = svc.trace_start_span_owned(liveTracer1M, "fast", []);
        svc.trace_end_span_owned(liveTracer1M, h, true, "");
      }
      const st1M = svc.getTraceStats();
      check(exported1M === 1_000_000 && st1M.exported_count === 1_000_000, `§2b expected 1M/1M spans exported, got ${exported1M}`);
      check(st1M.dropped_count === 0 && st1M.buffered_count === 0, `§2b expected 0 drops on 1M spans, got ${JSON.stringify(st1M)}`);

      // 2c. Single-flight async trace exporter & 256x flush storm protection + bounded drop
      const traceDeferreds: Array<ReturnType<typeof makeDeferred>> = [];
      let activeTraceExports = 0;
      let maxConcurrentTraceExports = 0;
      svc.configureTracing({
        maxBuffer: 8,
        exporter: () => {
          activeTraceExports++;
          if (activeTraceExports > maxConcurrentTraceExports) {
            maxConcurrentTraceExports = activeTraceExports;
          }
          const d = makeDeferred();
          traceDeferreds.push(d);
          return d.promise.finally(() => {
            activeTraceExports--;
          });
        },
      });
      const asyncTracer = svc.trace_create_live_tracer_state();
      // 1 in-flight + 8 buffered + 3 dropped = 12 total spans
      for (let i = 0; i < 12; i++) {
        const h = svc.trace_start_span_owned(asyncTracer, "async_span", []);
        svc.trace_end_span_owned(asyncTracer, h, true, "");
      }
      // Fire 256 repeated flush() calls while exporter is pending
      for (let i = 0; i < 256; i++) {
        svc.live_trace_flush();
      }
      check(
        maxConcurrentTraceExports === 1 && traceDeferreds.length === 1,
        `§2c single-flight trace exporter must never spawn concurrent Promises (max=${maxConcurrentTraceExports}, count=${traceDeferreds.length})`,
      );
      check(
        svc.getTraceStats().dropped_count === 3 && svc.getTraceStats().buffered_count === 8,
        `§2c expected 3 dropped & 8 buffered while pending: ${JSON.stringify(svc.getTraceStats())}`,
      );
      // Drain all 9 (1 in-flight + 8 buffered) sequentially
      while (traceDeferreds.length > 0) {
        const d = traceDeferreds.shift()!;
        d.resolve();
        await flushMicrotasks();
      }
      const stAfterDrain = svc.getTraceStats();
      check(
        maxConcurrentTraceExports === 1 && stAfterDrain.exported_count === 9 && stAfterDrain.dropped_count === 3 && stAfterDrain.buffered_count === 0,
        `§2c single-flight drain mismatch: max=${maxConcurrentTraceExports} stats=${JSON.stringify(stAfterDrain)}`,
      );

      // 2d. Stale trace Promise resolving/rejecting AFTER reset MUST NOT corrupt fresh pipeline!
      const staleTraceOk = makeDeferred();
      svc.configureTracing({ maxBuffer: 8, exporter: () => staleTraceOk.promise });
      const tStale = svc.trace_create_live_tracer_state();
      const hStale = svc.trace_start_span_owned(tStale, "stale", []);
      svc.trace_end_span_owned(tStale, hStale, true, "");
      // Reset to fresh pipeline before stale resolves
      svc.configureTracing({ maxBuffer: 8, exporter: () => {} });
      staleTraceOk.resolve();
      await flushMicrotasks();
      const stFresh1 = svc.getTraceStats();
      check(
        stFresh1.exported_count === 0 && stFresh1.dropped_count === 0,
        `§2d stale trace resolve corrupted fresh collector: ${JSON.stringify(stFresh1)}`,
      );

      const staleTraceErr = makeDeferred();
      svc.configureTracing({ maxBuffer: 8, exporter: () => staleTraceErr.promise });
      const hStale2 = svc.trace_start_span_owned(tStale, "stale_err", []);
      svc.trace_end_span_owned(tStale, hStale2, true, "");
      svc.configureTracing({ maxBuffer: 8, exporter: () => {} });
      staleTraceErr.reject(new Error("late 503"));
      await flushMicrotasks();
      const stFresh2 = svc.getTraceStats();
      check(
        stFresh2.exported_count === 0 && stFresh2.dropped_count === 0,
        `§2d stale trace reject corrupted fresh collector: ${JSON.stringify(stFresh2)}`,
      );

      // 2e. Single-flight metrics flush storm (256x flush!) + stale resolve isolation (live & sim)
      for (const mode of ["live", "sim"] as const) {
        const mDeferreds: Array<ReturnType<typeof makeDeferred>> = [];
        let activeM = 0;
        let maxConcurrentM = 0;
        const expFn = () => {
          activeM++;
          if (activeM > maxConcurrentM) maxConcurrentM = activeM;
          const d = makeDeferred();
          mDeferreds.push(d);
          return d.promise.finally(() => {
            activeM--;
          });
        };
        if (mode === "live") {
          svc.resetLiveMetrics({ exporter: expFn });
          svc.live_metrics_counter_inc("storm", 1, []);
          for (let i = 0; i < 256; i++) {
            svc.live_metrics_counter_inc("storm", 1, []);
            svc.live_metrics_flush();
          }
        } else {
          svc.resetSimMetrics({ maxBufferSize: 512, exporter: expFn });
          svc.sim_metrics_counter_inc("storm", 1, []);
          for (let i = 0; i < 256; i++) {
            svc.sim_metrics_counter_inc("storm", 1, []);
            svc.sim_metrics_flush();
          }
        }
        check(
          maxConcurrentM === 1 && mDeferreds.length === 1,
          `§2e ${mode} metrics flush storm spawned ${mDeferreds.length} concurrent Promises (max=${maxConcurrentM})`,
        );
        while (mDeferreds.length > 0) {
          mDeferreds.shift()!.resolve();
          await flushMicrotasks();
        }
        const mStats = mode === "live" ? svc.live_metrics_get_stats() : svc.sim_metrics_get_stats();
        check(
          maxConcurrentM === 1 && mStats.exported_count > 0 && mStats.dropped_count === 0,
          `§2e ${mode} metrics coalesced drain failed: max=${maxConcurrentM} stats=${JSON.stringify(mStats)}`,
        );

        // Stale metrics resolve/reject after reset cannot corrupt fresh collector
        const staleM = makeDeferred();
        if (mode === "live") {
          svc.resetLiveMetrics({ exporter: () => staleM.promise });
          svc.live_metrics_counter_inc("old", 1, []);
          svc.live_metrics_flush();
          svc.resetLiveMetrics({ exporter: () => {} });
        } else {
          svc.resetSimMetrics({ exporter: () => staleM.promise });
          svc.sim_metrics_counter_inc("old", 1, []);
          svc.sim_metrics_flush();
          svc.resetSimMetrics({ exporter: () => {} });
        }
        staleM.reject(new Error("stale collector err"));
        await flushMicrotasks();
        const freshMStats = mode === "live" ? svc.live_metrics_get_stats() : svc.sim_metrics_get_stats();
        check(
          freshMStats.exported_count === 0 && freshMStats.dropped_count === 0,
          `§2e ${mode} stale metrics reject corrupted fresh collector: ${JSON.stringify(freshMStats)}`,
        );
      }

      // 2f. `flush_async` hook support on exporters (traces, live metrics, sim metrics, combined)
      let traceHookCalled = 0;
      let traceHookDeadline = -1;
      let metricsHookCalled = 0;
      let metricsHookDeadline = -1;
      let traceExportedViaObj = 0;
      let metricsExportedViaObj = 0;
      svc.configureTracing({
        maxBuffer: 16,
        exporter: {
          export: async () => {
            await Promise.resolve();
            traceExportedViaObj++;
          },
          flush_async: async (deadlineMs: number) => {
            traceHookCalled++;
            traceHookDeadline = deadlineMs;
            await Promise.resolve();
          },
        },
      });
      svc.resetLiveMetrics({
        exporter: {
          export: async (batch: unknown[]) => {
            await Promise.resolve();
            metricsExportedViaObj += batch.length;
          },
          flush_async: async (deadlineMs: number) => {
            metricsHookCalled++;
            metricsHookDeadline = deadlineMs;
            await Promise.resolve();
          },
        },
      });
      const tf = svc.trace_create_live_tracer_state();
      const hf = svc.trace_start_span_owned(tf, "hook_span", []);
      svc.trace_end_span_owned(tf, hf, true, "");
      svc.live_metrics_counter_inc("hook_counter", 3, []);
      const flRes = await svc.flushTelemetryAsync(2500);
      check(
        flRes.ok && !flRes.timedOut && traceExportedViaObj === 1 && metricsExportedViaObj === 1,
        `§2f flushTelemetryAsync mismatch: ${JSON.stringify(flRes)} t=${traceExportedViaObj} m=${metricsExportedViaObj}`,
      );
      check(
        traceHookCalled === 1 && traceHookDeadline === 2500 && metricsHookCalled === 1 && metricsHookDeadline === 2500,
        `§2f flush_async hooks not invoked with deadline: t=${traceHookCalled}/${traceHookDeadline} m=${metricsHookCalled}/${metricsHookDeadline}`,
      );

      // Deadline timeout on stalled flush_async must resolve cleanly without throwing!
      const neverSettling = new Promise<void>(() => {});
      svc.configureTracing({ maxBuffer: 8, exporter: () => neverSettling });
      const hs = svc.trace_start_span_owned(tf, "hang", []);
      svc.trace_end_span_owned(tf, hs, true, "");
      const toRes = await svc.live_trace_flush_async(15);
      check(toRes.timedOut === true && toRes.ok === false, `§2f stalled flush_async must time out cleanly: ${JSON.stringify(toRes)}`);
      svc.configureTracing({ maxBuffer: 1024, exporter: null });

      console.log(`  [§2] R0-14b draining ring buffer (5k & 1M spans), single-flight flush, stale isolation & flush_async (${engine}): OK`);
    }

    // -----------------------------------------------------------------------
    // §3. R0-14c: Direct Live Aggregation, Label Collision Fix, W3C Validation,
    //     Owner Authentication & Zero `_tracers` Map Leak
    // -----------------------------------------------------------------------
    {
      // 3a. Live metrics aggregate directly without 1,024-sample queue stall
      svc.resetLiveMetrics({ maxCardinality: 64, maxBufferSize: 16 });
      for (let i = 0; i < 5000; i++) {
        svc.live_metrics_counter_inc("live_reqs", 1, [{ key: "status", value: "200" }]);
        svc.live_metrics_gauge_set("live_mem", i, [{ key: "pool", value: "main" }]);
      }
      const liveAggSnap = svc.getLiveMetrics();
      check(liveAggSnap.counters["live_reqs|status=200"] === 5000, `§3a live counter expected 5000, got ${liveAggSnap.counters["live_reqs|status=200"]}`);
      check(liveAggSnap.gauges["live_mem|pool=main"] === 4999, `§3a live gauge expected 4999, got ${liveAggSnap.gauges["live_mem|pool=main"]}`);
      check(liveAggSnap.stats.dropped_count === 0, `§3a live direct aggregation must have 0 drops without flush(), got ${liveAggSnap.stats.dropped_count}`);
      check(liveAggSnap.queueLength === 0, `§3a live direct aggregation must not accumulate raw sample queue, got ${liveAggSnap.queueLength}`);

      // 3b. `,`/`=`/`|`/`%` label delimiter collision prevention + `__overflow` sentinel safety
      svc.resetLiveMetrics({ maxCardinality: 64 });
      svc.live_metrics_counter_inc("collide", 10, [{ key: "a", value: "1,b=2" }]);
      svc.live_metrics_counter_inc("collide", 7, [{ key: "a", value: "1" }, { key: "b", value: "2" }]);
      svc.live_metrics_counter_inc("collide", 13, [{ key: "a=1", value: "2" }]);
      svc.live_metrics_counter_inc("collide", 17, [{ key: "a", value: "1=2" }]);
      svc.live_metrics_counter_inc("collide", 19, [{ key: "a", value: "1%2Cb%3D2" }]);
      svc.live_metrics_counter_inc("collide", 23, [{ key: "__overflow", value: "true" }]);
      const colCounters = svc.getLiveMetrics().counters;
      const colVals = Object.values(colCounters).sort((x: any, y: any) => x - y);
      check(
        Object.keys(colCounters).length === 6 && JSON.stringify(colVals) === "[7,10,13,17,19,23]",
        `§3b label delimiter collision detected! counters=${JSON.stringify(colCounters)}`,
      );
      check(
        colCounters["collide|__overflow=true"] === undefined,
        `§3b user label {__overflow:"true"} must NOT collide with synthetic |__overflow=true: ${JSON.stringify(colCounters)}`,
      );

      // 3c. Strict W3C traceparent validation (reject all-zero, uppercase, non-hex, wrong length)
      const validTid = "4bf92f3577b34da6a3ce929d0e0e4736";
      const validSid = "00f067aa0ba902b7";
      check(
        svc.trace_format_traceparent_str(validTid, validSid) === `00-${validTid}-${validSid}-01`,
        "§3c valid traceparent must format cleanly",
      );
      for (const [badTid, badSid, label] of [
        ["0".repeat(32), validSid, "all-zero traceId"],
        [validTid, "0".repeat(16), "all-zero spanId"],
        ["0".repeat(32), "0".repeat(16), "all-zero both"],
        [validTid.toUpperCase(), validSid, "uppercase traceId"],
        [validTid, validSid.toUpperCase(), "uppercase spanId"],
        ["g".repeat(32), validSid, "non-hex traceId"],
        [validTid, "z".repeat(16), "non-hex spanId"],
        ["1234", validSid, "short traceId"],
        [validTid, "1234", "short spanId"],
      ]) {
        check(
          svc.trace_format_traceparent_str(badTid, badSid) === "",
          `§3c trace_format_traceparent_str MUST reject ${label}`,
        );
        const opt = svc.trace_format_traceparent(badTid, badSid);
        check(opt._tag === 0, `§3c trace_format_traceparent MUST return None for ${label}`);
      }

      // 3d. Owner-authenticated span closing & zero `_tracers` Map leak
      const exportedOwned: any[] = [];
      svc.configureTracing({ maxBuffer: 64, exporter: (s: any) => exportedOwned.push(s) });
      const tracerA = svc.trace_create_live_tracer_state();
      const tracerB = svc.trace_create_live_tracer_state();
      const hA = svc.trace_start_span_owned(tracerA, "secret_span_A", []);
      // Wrong owner attempts to record event & close A's span (both raw & forged tracer_id)
      svc.trace_record_event_owned(tracerB, hA, "injected_ev", []);
      svc.trace_end_span_owned(tracerB, hA, true, "");
      svc.trace_end_span_owned(tracerB, { ...hA, tracer_id: tracerB.id }, true, "");
      check(exportedOwned.length === 0, `§3d wrong tracer owner closed A's span! exported=${exportedOwned.length}`);
      // Real owner closes A's span cleanly
      svc.trace_end_span_owned(tracerA, hA, true, "");
      check(
        exportedOwned.length === 1 && exportedOwned[0].name === "secret_span_A" && exportedOwned[0].events.length === 0,
        `§3d real owner failed to close span or event leaked: ${JSON.stringify(exportedOwned)}`,
      );

      // Legacy numeric API also enforces tracer_id ownership
      const legA = svc.trace_create_live_tracer();
      const legB = svc.trace_create_live_tracer();
      const hLeg = svc.trace_start_root(legA, "legacy_A", []);
      svc.trace_end_span_raw({ ...hLeg, tracer_id: legB }, true, "");
      check(exportedOwned.length === 1, "§3d legacy numeric API allowed wrong tracer_id to close span");
      svc.trace_end_span_raw(hLeg, true, "");
      check(exportedOwned.length === 2, "§3d legacy numeric API real owner failed to close span");

      // Source & leak sanity: `_tracers` Map is completely eliminated!
      const rtSrc = readFileSync(join(STD_DIR, "runtime/_taut_services.mjs"), "utf8");
      check(!rtSrc.includes("const _tracers = new Map"), "§3d global `_tracers` Map must be eliminated");
      for (let i = 0; i < 50_000; i++) {
        svc.trace_create_live_tracer_state();
        svc.trace_create_live_tracer();
      }
      svc.configureTracing({ maxBuffer: 1024, exporter: null });

      console.log(`  [§3] R0-14c direct live aggregation, label collision fix, W3C validation & owner auth (${engine}): OK`);
    }

    // -----------------------------------------------------------------------
    // §4. R0-14d: Per-Schedule `SimEnv` Isolation on `_ctx?.sim`
    // -----------------------------------------------------------------------
    {
      svc.resetAllSimServices({ seed: 1, startMs: 1000 });
      svc.sim_log_emit("info", "default_env_log", []);

      const env1 = svc.createSimEnv({ seed: 101, startMs: 5000, config: { env: "sched-1" } });
      const env2 = svc.createSimEnv({ seed: 202, startMs: 9000, config: { env: "sched-2" } });
      const ctx1: any = { sim: env1 };
      const ctx2: any = { sim: env2 };

      // Run isolated telemetry on ctx1 via bindSimContext(ctx1)
      const unbind1 = svc.bindSimContext(ctx1);
      try {
        svc.sim_log_emit("info", "sched1_log", [{ key: "s", value: "1" }]);
        svc.sim_metrics_counter_inc("req", 3, [{ key: "s", value: "1" }]);
        const tr1 = svc.trace_create_sim_tracer_state();
        const h1 = svc.trace_start_span_owned(tr1, "sched1_span", []);
        svc.trace_end_span_owned(tr1, h1, true, "");
      } finally {
        unbind1();
      }

      // Run isolated telemetry on ctx2 via bindSimContext(ctx2)
      const unbind2 = svc.bindSimContext(ctx2);
      try {
        svc.sim_log_emit("warn", "sched2_log", [{ key: "s", value: "2" }]);
        svc.sim_metrics_counter_inc("req", 9, [{ key: "s", value: "2" }]);
        const tr2 = svc.trace_create_sim_tracer_state();
        const h2 = svc.trace_start_span_owned(tr2, "sched2_span", []);
        svc.trace_end_span_owned(tr2, h2, true, "");
      } finally {
        unbind2();
      }

      // Assert zero bleed across env1, env2, and default env!
      check(
        svc.getSimLogs(ctx1).length === 1 && svc.getSimLogs(ctx1)[0].message === "sched1_log",
        `§4 env1 logs leaked: ${JSON.stringify(svc.getSimLogs(ctx1))}`,
      );
      check(
        svc.getSimLogs(ctx2).length === 1 && svc.getSimLogs(ctx2)[0].message === "sched2_log",
        `§4 env2 logs leaked: ${JSON.stringify(svc.getSimLogs(ctx2))}`,
      );
      check(
        svc.getSimLogs().length === 1 && svc.getSimLogs()[0].message === "default_env_log",
        `§4 default env logs polluted: ${JSON.stringify(svc.getSimLogs())}`,
      );
      check(
        svc.getSimSpans(ctx1).length === 1 && svc.getSimSpans(ctx1)[0].name === "sched1_span",
        `§4 env1 spans leaked: ${JSON.stringify(svc.getSimSpans(ctx1))}`,
      );
      check(
        svc.getSimSpans(ctx2).length === 1 && svc.getSimSpans(ctx2)[0].name === "sched2_span",
        `§4 env2 spans leaked: ${JSON.stringify(svc.getSimSpans(ctx2))}`,
      );
      check(svc.getSimSpans().length === 0, `§4 default env spans polluted: ${svc.getSimSpans().length}`);
      check(
        svc.getSimMetrics(ctx1).counters["req|s=1"] === 3 && svc.getSimMetrics(ctx1).counters["req|s=2"] === undefined,
        `§4 env1 metrics leaked: ${JSON.stringify(svc.getSimMetrics(ctx1).counters)}`,
      );
      check(
        svc.getSimMetrics(ctx2).counters["req|s=2"] === 9 && svc.getSimMetrics(ctx2).counters["req|s=1"] === undefined,
        `§4 env2 metrics leaked: ${JSON.stringify(svc.getSimMetrics(ctx2).counters)}`,
      );
      check(
        Object.keys(svc.getSimMetrics().counters).length === 0,
        `§4 default env metrics polluted: ${JSON.stringify(svc.getSimMetrics().counters)}`,
      );

      // Verify multi-schedule DPOR simulation with per-schedule `attachSimEnv(ctx)` never accumulates across schedules!
      const scheduleSnapshots: Array<{ logs: number; spans: number; spanDur: number; counter: number }> = [];
      const simRes = await simRt.runSimulation(
        async (ctx: any) => {
          svc.attachSimEnv(ctx, { seed: 42 });
          const unbind = svc.bindSimContext(ctx);
          try {
            const tr = svc.trace_create_sim_tracer_state();
            const h = svc.trace_start_span_owned(tr, "dpor_op", []);
            const f1 = ctx.spawn(async (c: any) => {
              await c.sleep(10);
              await c.step({ op: "write", kind: "write", key: "k" }, () => {
                svc.sim_log_emit("info", "f1", []);
                svc.sim_metrics_counter_inc("ops", 1, []);
              });
            });
            const f2 = ctx.spawn(async (c: any) => {
              await c.sleep(10);
              await c.step({ op: "write", kind: "write", key: "k" }, () => {
                svc.sim_log_emit("info", "f2", []);
                svc.sim_metrics_counter_inc("ops", 1, []);
              });
            });
            await f1.join();
            await f2.join();
            svc.trace_end_span_owned(tr, h, true, "");
            const spans = svc.getSimSpans(ctx);
            scheduleSnapshots.push({
              logs: svc.getSimLogs(ctx).length,
              spans: spans.length,
              spanDur: spans[0]?.durationMs ?? -1,
              counter: svc.getSimMetrics(ctx).counters["ops|"] ?? 0,
            });
            return true;
          } finally {
            unbind();
          }
        },
        { seed: 7, maxSchedules: 4, dpor: true },
      );
      check(simRes.ok && scheduleSnapshots.length >= 2, `§4 DPOR sim failed: ${JSON.stringify(simRes)} snaps=${JSON.stringify(scheduleSnapshots)}`);
      for (const snap of scheduleSnapshots) {
        check(
          snap.logs === 2 && snap.spans === 1 && snap.spanDur === 10 && snap.counter === 2,
          `§4 DPOR schedule telemetry mismatch or accumulated across schedules! snap=${JSON.stringify(snap)}`,
        );
      }

      console.log(`  [§4] R0-14d per-schedule SimEnv isolation on _ctx?.sim (${scheduleSnapshots.length} DPOR schedules, ${engine}): OK`);
    }

    // -----------------------------------------------------------------------
    // §5. R0-15: Monotonic Span Durations (Sub-ms Precision & Wall-Clock Step Back)
    // -----------------------------------------------------------------------
    {
      const exportedMono: any[] = [];
      svc.configureTracing({ maxBuffer: 16, exporter: (s: any) => exportedMono.push(s) });

      const origDateNow = Date.now;
      const origPerfNow = globalThis.performance.now.bind(globalThis.performance);
      let fakeWall = 1710000000000;
      let fakeMono = 100.125;
      Date.now = () => fakeWall;
      globalThis.performance.now = () => fakeMono;

      try {
        const tr = svc.trace_create_live_tracer_state();
        const h = svc.trace_start_span_owned(tr, "fast_query", []);
        // Simulate NTP backward wall-clock jump of -60,000 ms while monotonic advances +0.125 ms
        fakeWall = 1709999940000;
        fakeMono = 100.25;
        svc.trace_record_event_owned(tr, h, "row_fetched", []);
        // Advance monotonic another +0.25 ms (total +0.375 ms) with wall clock still behind
        fakeMono = 100.5;
        svc.trace_end_span_owned(tr, h, true, "");
      } finally {
        Date.now = origDateNow;
        globalThis.performance.now = origPerfNow;
        svc.configureTracing({ maxBuffer: 1024, exporter: null });
      }

      check(exportedMono.length === 1, `§5 expected 1 exported span, got ${exportedMono.length}`);
      const sp = exportedMono[0];
      check(sp.startMs === 1710000000000, `§5 startMs expected 1710000000000, got ${sp.startMs}`);
      check(sp.durationMs === 0.375, `§5 sub-ms durationMs expected 0.375, got ${sp.durationMs}`);
      check(sp.endMs === 1710000000000.375, `§5 endMs expected 1710000000000.375 (never negative!), got ${sp.endMs}`);
      check(sp.endMs >= sp.startMs, "§5 endMs must never go below startMs on backward wall-clock jump");
      check(
        sp.events.length === 1 && sp.events[0].timestamp_ms === 1710000000000.125,
        `§5 event timestamp_ms must also use monotonic delta: ${JSON.stringify(sp.events)}`,
      );
      // Verify JSON.stringify works cleanly (no BigInt property on span!) and BigInt ns helper is exact
      check(typeof JSON.stringify(sp) === "string", "§5 span must remain JSON-serializable");
      const ns = svc.spanTimesToUnixNanoStrings(sp);
      check(
        ns.startTimeUnixNano === "1710000000000000000" && ns.endTimeUnixNano === "1710000000000375000",
        `§5 BigInt nanosecond export mismatch: ${JSON.stringify(ns)}`,
      );

      console.log(`  [§5] R0-15 monotonic span durations (0.375 ms precision under -60s NTP step, ${engine}): OK`);
    }

    // -----------------------------------------------------------------------
    // §6. R0-12 & R0-4 End-to-End Compiled Taut Stdlib Tests
    //     - `uses { Host }` on live trace FFI in Client.tt & Server.tt
    //     - `Metrics.stats()` via `cap Metrics` (custom, LiveMetrics, SimMetrics)
    //     - `Log.enabled(level)` via `cap Log` (custom, LiveLog, SimLog)
    //     - `ActiveSpanTrace` delegates to custom Taut `Trace` layer (0 sim leak!)
    //     - `LiveTrace` 5,000/5,000 end-to-end compiled from Taut
    // -----------------------------------------------------------------------
    {
      // 6a. Verify `tautc fmt --check` passes on all 5 edited stdlib `.tt` files
      for (const rel of [
        "Std/Log.tt",
        "Std/Trace.tt",
        "Std/Metrics.tt",
        "Std/Host/Client.tt",
        "Std/Host/Server.tt",
      ]) {
        const fmtRes = runBin(bin, ["fmt", "--check", join(STD_DIR, rel)]);
        check(fmtRes.status === 0, `§6a tautc fmt --check failed on ${rel}: ${fmtRes.stdout}\n${fmtRes.stderr}`);
      }

      // 6b. Verify every live trace `foreign fn` in Client.tt and Server.tt declares `uses { Host }`
      for (const rel of ["Std/Host/Client.tt", "Std/Host/Server.tt"]) {
        const src = readFileSync(join(STD_DIR, rel), "utf8");
        const traceForeigns = src.match(/foreign fn Services\.trace_[\s\S]*?idempotent true/g) ?? [];
        check(traceForeigns.length >= 4, `§6b expected >=4 live trace foreign fns in ${rel}, got ${traceForeigns.length}`);
        for (const decl of traceForeigns) {
          check(decl.includes("uses { Host }"), `§6b missing uses { Host } on live trace FFI in ${rel}:\n${decl}`);
        }
      }

      // 6c. Compile-time negative: LiveTrace cannot be used inside `uses {}` (Host is non-dischargeable)
      const negHostProj = mkTmp("taut_rfc2_tel_neghost_");
      stageTelemetryStdlib(negHostProj, true);
      writeProjFile(
        negHostProj,
        "src/App/NegLiveTrace.tt",
        `module App.NegLiveTrace
level L1
realm server
import TelStd.Trace
import TelStd.Host.Server
pub fn bad_live_trace() -> Int =
  with_layer(TelStd.Host.Server.LiveTrace, fn() => TelStd.Trace.with_span(name: "op", attrs: [], body: fn() => 42))
`,
      );
      const negServerChk = runBin(bin, ["--std-dir", pinStd, "check", "--json", negHostProj]);
      check(
        negServerChk.status !== 0 && negServerChk.stdout.includes("Host"),
        `§6c LiveTrace (server) MUST require Host: ${negServerChk.stdout}`,
      );

      // 6d. Verify Client.tt compiles cleanly in `realm client`
      const clientProj = mkTmp("taut_rfc2_tel_client_");
      stageTelemetryStdlib(clientProj, true);
      writeProjFile(
        clientProj,
        "src/App/ClientTelemetry.tt",
        `module App.ClientTelemetry
level L1
realm client
import TelStd.Log
import TelStd.Trace
import TelStd.Metrics
import TelStd.Host.Client

pub export fn client_check() -> (Bool, Int) uses { Host } =
  with_layer(TelStd.Host.Client.LiveLog, fn() => {
    with_layer(TelStd.Host.Client.LiveTrace, fn() => {
      with_layer(TelStd.Host.Client.LiveMetrics, fn() => {
        let en = TelStd.Log.Log.enabled(level: TelStd.Log.LogLevel.Warn)
        let n = TelStd.Trace.with_span(name: "client.render", attrs: [], body: fn() => {
          TelStd.Metrics.Metrics.counter_inc(name: "renders", delta: 1, labels: [])
          TelStd.Metrics.stats().dropped_count
        })
        (en, n)
      })
    })
  })
`,
      );
      const clientChk = runBin(bin, ["--std-dir", pinStd, "check", "--json", clientProj]);
      check(clientChk.status === 0, `§6d Client.tt telemetry check failed: ${clientChk.stdout}\n${clientChk.stderr}`);

      // 6e. Full runtime E2E harness: custom Trace layer, custom Metrics layer, custom Log layer,
      //     SimLog/LiveLog enabled(), LiveMetrics/SimMetrics stats(), LiveTrace 5,000 spans!
      const e2eProj = mkTmp("taut_rfc2_tel_e2e_");
      const e2eOut = join(e2eProj, "out");
      stageTelemetryStdlib(e2eProj, false);
      writeProjFile(
        e2eProj,
        "src/App/TelemetryE2e.tt",
        `module App.TelemetryE2e
level L1
realm server

import TelStd.Log
import TelStd.Trace
import TelStd.Metrics
import TelStd.Host.Server

pub error DemoFail =
  | Boom

-- Custom Metrics layer returning sentinel stats via cap Metrics (not global!)
layer CustomMetrics provides { TelStd.Metrics.Metrics } = provide {
  TelStd.Metrics.Metrics: {
    counter_inc: fn(name: StaticText, delta: Int, labels: Array(TelStd.Metrics.MetricLabel)) => (),
    gauge_set: fn(name: StaticText, value: Float64, labels: Array(TelStd.Metrics.MetricLabel)) => (),
    histogram_observe: fn(name: StaticText, value: Float64, labels: Array(TelStd.Metrics.MetricLabel)) => (),
    flush: fn() => (),
    stats: fn() => TelStd.Metrics.MetricStats {
      exported_count: 777,
      dropped_count: 88,
      cardinality_overflow_count: 9,
    },
  },
}

-- Custom Log layer testing cap Log.enabled()
layer CustomLog provides { TelStd.Log.Log } = provide {
  TelStd.Log.Log: {
    debug: fn(message: StaticText, fields: Array(TelStd.Log.LogField)) => (),
    info: fn(message: StaticText, fields: Array(TelStd.Log.LogField)) => (),
    warn: fn(message: StaticText, fields: Array(TelStd.Log.LogField)) => (),
    err: fn(message: StaticText, fields: Array(TelStd.Log.LogField)) => (),
    emit: fn(level: TelStd.Log.LogLevel, message: StaticText, fields: Array(TelStd.Log.LogField)) => (),
    enabled: fn(level: TelStd.Log.LogLevel) => match level {
      TelStd.Log.LogLevel.Debug => false,
      TelStd.Log.LogLevel.Info => false,
      TelStd.Log.LogLevel.Warn => false,
      TelStd.Log.LogLevel.Error => true,
    },
  },
}

foreign npm "./_custom_trace_sink.mjs" as CustomSink

@pure_foreign
foreign fn CustomSink.record_start(name: StaticText) -> TelStd.Trace.SpanHandle
  access read
  idempotent true

@pure_foreign
foreign fn CustomSink.record_end(is_ok: Bool, err_msg: Text) -> Unit
  access read
  idempotent true

@pure_foreign
foreign fn CustomSink.record_ev(name: StaticText) -> Unit
  access read
  idempotent true

layer CustomTrace provides { TelStd.Trace.Trace } = provide {
  TelStd.Trace.Trace: {
    start_span: fn(name: StaticText, attrs: Array(TelStd.Trace.TraceAttr)) => CustomSink.record_start(name: name),
    end_span: fn(handle: TelStd.Trace.SpanHandle, status: TelStd.Trace.SpanStatus) => match status {
      TelStd.Trace.SpanStatus.Ok => CustomSink.record_end(is_ok: true, err_msg: ""),
      TelStd.Trace.SpanStatus.Error(msg) => CustomSink.record_end(is_ok: false, err_msg: msg),
    },
    record_event: fn(handle: TelStd.Trace.SpanHandle, name: StaticText, attrs: Array(TelStd.Trace.TraceAttr)) => CustomSink.record_ev(name: name),
    current_traceparent: fn() => TelStd.Trace.Traceparent.NoTraceparent,
  },
}

pub export fn test_custom_trace_sync_ok() -> Text =
  with_layer(CustomTrace, fn() => {
    TelStd.Trace.with_span(name: "outer", attrs: [], body: fn() => {
      let tp = match TelStd.Trace.Trace.current_traceparent() {
        TelStd.Trace.Traceparent.NoTraceparent => "none",
        TelStd.Trace.Traceparent.Traceparent(s) => s,
      }
      let _ = TelStd.Trace.with_span(name: "inner", attrs: [], body: fn() => {
        let h_ev = TelStd.Trace.SpanHandle {
          tracer_id: 9001,
          trace_id: "11111111111111111111111111111111",
          span_id: "2222222222222222",
        }
        TelStd.Trace.Trace.record_event(handle: h_ev, name: "ev1", attrs: [])
        99
      })
      tp
    })
  })

pub export fn test_custom_trace_async() -> Text uses { Async } =
  with_layer(CustomTrace, fn() => {
    TelStd.Trace.with_span(name: "async_outer", attrs: [], body: fn() => {
      with_scope(fn(s) => {
        let t = Scope.spawn(s, fn() => {
          Scope.sleep(1).await
          TelStd.Trace.with_span(name: "async_child", attrs: [], body: fn() => {
            match TelStd.Trace.Trace.current_traceparent() {
              TelStd.Trace.Traceparent.NoTraceparent => "none",
              TelStd.Trace.Traceparent.Traceparent(tp) => tp,
            }
          })
        })
        Task.join(t).await
      }).await
    }).await
  })

pub export fn test_custom_trace_fail() -> Int fails DemoFail =
  with_layer(CustomTrace, fn() => {
    TelStd.Trace.with_span(name: "will_fail", attrs: [], body: fn() => {
      fail DemoFail.Boom
    })?
  })

pub export fn test_custom_metrics_stats() -> TelStd.Metrics.MetricStats =
  with_layer(CustomMetrics, fn() => TelStd.Metrics.stats())

pub export fn test_custom_log_enabled() -> (Bool, Bool) =
  with_layer(CustomLog, fn() => (
    TelStd.Log.Log.enabled(level: TelStd.Log.LogLevel.Warn),
    TelStd.Log.Log.enabled(level: TelStd.Log.LogLevel.Error),
  ))

pub export fn test_sim_log_enabled() -> (Bool, Bool, Bool, Bool) =
  with_layer(TelStd.Log.SimLog, fn() => {
    TelStd.Log.Log.debug(message: "dbg_msg", fields: [])
    TelStd.Log.Log.warn(message: "warn_msg", fields: [])
    (
      TelStd.Log.Log.enabled(level: TelStd.Log.LogLevel.Debug),
      TelStd.Log.Log.enabled(level: TelStd.Log.LogLevel.Info),
      TelStd.Log.Log.enabled(level: TelStd.Log.LogLevel.Warn),
      TelStd.Log.Log.enabled(level: TelStd.Log.LogLevel.Error),
    )
  })

pub export fn test_live_log_enabled() -> (Bool, Bool, Bool, Bool) uses { Host } =
  with_layer(TelStd.Host.Server.LiveLog, fn() => (
    TelStd.Log.Log.enabled(level: TelStd.Log.LogLevel.Debug),
    TelStd.Log.Log.enabled(level: TelStd.Log.LogLevel.Info),
    TelStd.Log.Log.enabled(level: TelStd.Log.LogLevel.Warn),
    TelStd.Log.Log.enabled(level: TelStd.Log.LogLevel.Error),
  ))

pub export fn test_live_trace_nested() -> Int uses { Host } =
  with_layer(TelStd.Host.Server.LiveTrace, fn() => {
    TelStd.Trace.with_span(name: "root", attrs: [], body: fn() => {
      TelStd.Trace.with_span(name: "mid", attrs: [], body: fn() => {
        TelStd.Trace.with_span(name: "leaf", attrs: [], body: fn() => 123)
      })
    })
  })

fn bulk_span_inner(rem: Int, acc: Int) -> Int uses { TelStd.Trace.Trace } =
  if rem <= 0 {
    acc
  } else {
    let _ = TelStd.Trace.with_span(name: "bulk.span", attrs: [], body: fn() => 1)
    bulk_span_inner(rem: rem - 1, acc: acc + 1)
  }

fn bulk_span_batches(batches: Int, per_batch: Int, acc: Int) -> Int uses { TelStd.Trace.Trace } =
  if batches <= 0 {
    acc
  } else {
    let next_acc = bulk_span_inner(rem: per_batch, acc: acc)
    bulk_span_batches(batches: batches - 1, per_batch: per_batch, acc: next_acc)
  }

pub export fn test_live_trace_bulk(batches: Int, per_batch: Int) -> Int uses { Host } =
  with_layer(TelStd.Host.Server.LiveTrace, fn() => bulk_span_batches(batches: batches, per_batch: per_batch, acc: 0))

pub export fn test_live_metrics_stats_op() -> TelStd.Metrics.MetricStats uses { Host } =
  with_layer(TelStd.Host.Server.LiveMetrics, fn() => {
    TelStd.Metrics.Metrics.counter_inc(name: "live_op_c", delta: 4, labels: [])
    TelStd.Metrics.Metrics.flush()
    TelStd.Metrics.stats()
  })
`,
      );

      const chkE2e = runBin(bin, ["--std-dir", pinStd, "check", "--json", e2eProj]);
      check(chkE2e.status === 0, `§6e E2E telemetry check failed: ${chkE2e.stdout}\n${chkE2e.stderr}`);
      const bldE2e = runBin(bin, ["--std-dir", pinStd, "build", "--js", "--no-cache", e2eProj, "--out", e2eOut]);
      check(bldE2e.status === 0, `§6e E2E telemetry build failed: ${bldE2e.stdout}\n${bldE2e.stderr}`);
      assert(bldE2e.status === 0, "Cannot run E2E runtime checks without successful build");

      cpSync(join(STD_DIR, "runtime/_taut_services.mjs"), join(e2eOut, "_taut_services.mjs"));
      cpSync(join(STD_DIR, "runtime/_taut_bytes.mjs"), join(e2eOut, "_taut_bytes.mjs"));
      writeFileSync(
        join(e2eOut, "_internal/_custom_trace_sink.mjs"),
        `export const log = { starts: [], ends: [], events: [] };
let seq = 1;
export function reset() { log.starts.length = 0; log.ends.length = 0; log.events.length = 0; seq = 1; }
export function record_start(name) {
  log.starts.push(name);
  const sid = (seq++).toString(16).padStart(16, "0");
  return { tracer_id: 9001, trace_id: "11111111111111111111111111111111", span_id: sid };
}
export function record_end(is_ok, err_msg) {
  log.ends.push({ is_ok, err_msg });
}
export function record_ev(name) {
  log.events.push(name);
}
`,
        "utf8",
      );

      const e2eMod = await import(pathToFileURL(join(e2eOut, "App.TelemetryE2e.mjs")).href);
      const e2eSvc = await import(pathToFileURL(join(e2eOut, "_taut_services.mjs")).href);
      const customSink = await import(pathToFileURL(join(e2eOut, "_internal/_custom_trace_sink.mjs")).href);

      // Custom Trace layer: sync nested ok
      e2eSvc.resetSimTraces(1);
      customSink.reset();
      const ctOk = e2eMod.test_custom_trace_sync_ok();
      check(
        ctOk.ok && ctOk.value === "00-11111111111111111111111111111111-0000000000000001-01",
        `§6e custom Trace traceparent mismatch: ${JSON.stringify(ctOk)}`,
      );
      check(
        JSON.stringify(customSink.log.starts) === JSON.stringify(["outer", "inner"]),
        `§6e custom Trace must receive BOTH outer & inner start_span: ${JSON.stringify(customSink.log)}`,
      );
      check(
        customSink.log.ends.length === 2 && customSink.log.ends.every((e: any) => e.is_ok === true),
        `§6e custom Trace must receive BOTH end_span(Ok) exactly once (no double close): ${JSON.stringify(customSink.log)}`,
      );
      check(
        JSON.stringify(customSink.log.events) === JSON.stringify(["ev1"]),
        `§6e custom Trace must receive record_event: ${JSON.stringify(customSink.log)}`,
      );
      check(
        e2eSvc.getSimSpans().length === 0,
        `§6e custom Trace MUST NEVER leak spans into sim sink! leaked=${JSON.stringify(e2eSvc.getSimSpans())}`,
      );

      // Custom Trace layer: async Scope.spawn nested spans
      e2eSvc.resetSimTraces(11);
      customSink.reset();
      const ctAsync = await e2eMod.test_custom_trace_async();
      check(
        ctAsync.ok && ctAsync.value === "00-11111111111111111111111111111111-0000000000000002-01",
        `§6e custom Trace async traceparent mismatch: ${JSON.stringify(ctAsync)}`,
      );
      check(
        JSON.stringify(customSink.log.starts) === JSON.stringify(["async_outer", "async_child"]),
        `§6e custom Trace async must receive both start_span calls: ${JSON.stringify(customSink.log)}`,
      );
      check(
        customSink.log.ends.length === 2 && customSink.log.ends.every((e: any) => e.is_ok === true),
        `§6e custom Trace async must receive both end_span(Ok) calls: ${JSON.stringify(customSink.log)}`,
      );
      check(
        e2eSvc.getSimSpans().length === 0,
        `§6e custom Trace async MUST NEVER leak into sim sink! leaked=${e2eSvc.getSimSpans().length}`,
      );

      // Custom Log layer: enabled() capability dispatch
      const clEn = e2eMod.test_custom_log_enabled();
      check(
        clEn.ok && JSON.stringify(clEn.value) === "[false,true]",
        `§6e CustomLog.enabled() mismatch: ${JSON.stringify(clEn)}`,
      );

      // Custom Trace layer: fail body closes span ONCE with Error("AbortedOrFailed")
      e2eSvc.resetSimTraces(2);
      customSink.reset();
      const ctFail = e2eMod.test_custom_trace_fail();
      check(!ctFail.ok, `§6e custom Trace fail test must return Fail: ${JSON.stringify(ctFail)}`);
      check(
        JSON.stringify(customSink.log.starts) === JSON.stringify(["will_fail"]),
        `§6e custom Trace fail start_span mismatch: ${JSON.stringify(customSink.log)}`,
      );
      check(
        customSink.log.ends.length === 1 && customSink.log.ends[0].is_ok === false,
        `§6e custom Trace fail must receive end_span(Error) ONCE: ${JSON.stringify(customSink.log)}`,
      );
      check(
        e2eSvc.getSimSpans().length === 0,
        `§6e custom Trace fail MUST NOT leak into sim sink! leaked=${e2eSvc.getSimSpans().length}`,
      );

      // Custom Metrics layer: Std.Metrics.stats() calls cap Metrics op, NOT global!
      e2eSvc.resetSimMetrics();
      const cmStats = e2eMod.test_custom_metrics_stats();
      check(
        cmStats.ok &&
          cmStats.value.exported_count === 777 &&
          cmStats.value.dropped_count === 88 &&
          cmStats.value.cardinality_overflow_count === 9,
        `§6e Metrics.stats() must dispatch through cap Metrics: ${JSON.stringify(cmStats)}`,
      );

      // Log.enabled(level) on SimLog & LiveLog
      e2eSvc.resetAllSimServices({ logMinLevel: "warn" });
      const simLogEn = e2eMod.test_sim_log_enabled();
      check(
        simLogEn.ok && JSON.stringify(simLogEn.value) === "[false,false,true,true]",
        `§6e SimLog.enabled(warn) mismatch: ${JSON.stringify(simLogEn)}`,
      );
      check(
        e2eSvc.getSimLogs().length === 1 && e2eSvc.getSimLogs()[0].message === "warn_msg",
        `§6e SimLog min level should suppress debug and keep warn: ${JSON.stringify(e2eSvc.getSimLogs())}`,
      );

      e2eSvc.setLiveLogLevel("error");
      const liveLogEn = e2eMod.test_live_log_enabled();
      check(
        liveLogEn.ok && JSON.stringify(liveLogEn.value) === "[false,false,false,true]",
        `§6e LiveLog.enabled(error) mismatch: ${JSON.stringify(liveLogEn)}`,
      );
      e2eSvc.setLiveLogLevel("debug");

      // LiveTrace 3-level nesting parentSpanId chain (root -> mid -> leaf)
      const nestedSpans: any[] = [];
      e2eSvc.configureTracing({ maxBuffer: 64, exporter: (s: any) => nestedSpans.push(s) });
      const nestRes = e2eMod.test_live_trace_nested();
      check(nestRes.ok && nestRes.value === 123, `§6e LiveTrace 3-level nested failed: ${JSON.stringify(nestRes)}`);
      const spRoot = nestedSpans.find((s) => s.name === "root");
      const spMid = nestedSpans.find((s) => s.name === "mid");
      const spLeaf = nestedSpans.find((s) => s.name === "leaf");
      check(
        spRoot &&
          spMid &&
          spLeaf &&
          spRoot.parentSpanId === null &&
          spMid.traceId === spRoot.traceId &&
          spMid.parentSpanId === spRoot.spanId &&
          spLeaf.traceId === spRoot.traceId &&
          spLeaf.parentSpanId === spMid.spanId,
        `§6e 3-level LiveTrace parent chain broken: ${JSON.stringify(nestedSpans)}`,
      );

      // LiveTrace 5,000/5,000 end-to-end compiled from Taut!
      let bulkCount = 0;
      e2eSvc.configureTracing({ maxBuffer: 256, exporter: () => bulkCount++ });
      const bulkRes = e2eMod.test_live_trace_bulk(50, 100);
      check(
        bulkRes.ok && bulkRes.value === 5000 && bulkCount === 5000 && e2eSvc.getTraceStats().dropped_count === 0,
        `§6e LiveTrace E2E 5000 spans mismatch: res=${JSON.stringify(bulkRes)} count=${bulkCount} stats=${JSON.stringify(e2eSvc.getTraceStats())}`,
      );

      // LiveMetrics stats() isolated from SimMetrics stats()
      e2eSvc.resetSimMetrics();
      e2eSvc.resetLiveMetrics({ exporter: () => {} });
      const liveMRes = e2eMod.test_live_metrics_stats_op();
      check(
        liveMRes.ok && liveMRes.value.exported_count === 1 && liveMRes.value.dropped_count === 0,
        `§6e LiveMetrics.stats() mismatch: ${JSON.stringify(liveMRes)}`,
      );
      check(
        e2eSvc.sim_metrics_get_stats().exported_count === 0,
        `§6e LiveMetrics must not pollute SimMetrics stats`,
      );

      console.log(`  [§6] R0-12 & R0-4 stdlib E2E (custom Trace/Metrics/Log, Host FFI, 3-level nesting, 5k LiveTrace, ${engine}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\n=== RFC-0002 Stage 0 Telemetry Suite (${engine}): ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
