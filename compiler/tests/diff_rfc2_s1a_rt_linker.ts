/**
 * Taut RFC-0002 Stage 1a — Single Runtime Linker (`--link-runtime` -> `_taut_rt.<hash12>.mjs`),
 * Full 8-Sidecar Out-of-the-Box Wiring, Incremental Caching & Dual-Engine Parity Suite
 * (`diff_rfc2_s1a_rt_linker.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_s1a_rt_linker.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_rfc2_s1a_rt_linker.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");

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
    for (const rel of ["../tautc", "../.blood/bin/tautc"]) {
      const c = resolve(__dirname, rel);
      if (existsSync(c)) {
        bin = c;
        break;
      }
    }
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (binary not found)");
  }
  return bin;
}

function runCmd(cmd: string, args: string[], cwd?: string) {
  const r = spawnSync(cmd, args, {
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

function listRuntimeMjs(outDir: string): { linked: string[]; individual: string[] } {
  const entries = readdirSync(outDir).sort();
  const linked = entries.filter((f) => f.startsWith("_taut_rt.") && f.endsWith(".mjs"));
  const individual = entries.filter(
    (f) => f === "_runtime.mjs" || (f.startsWith("_taut_") && !f.startsWith("_taut_rt.") && f.endsWith(".mjs")),
  );
  return { linked, individual };
}

function measureColdImportMs(mjsPath: string, runs = 5): number {
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const r = spawnSync(process.execPath, ["-e", `await import(${JSON.stringify(pathToFileURL(mjsPath).href)});`], {
      encoding: "utf8",
    });
    const dt = performance.now() - t0;
    if (r.status !== 0) {
      throw new Error(`Cold import failed for ${mjsPath}: ${r.stderr}`);
    }
    times.push(dt);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)];
}

async function main(): Promise<void> {
  const bin = parseBin();
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  const engine = isBun ? "Bun" : "Node";
  console.log(`=== RFC-0002 Stage 1a Single Runtime Linker Suite (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  try {
    // -------------------------------------------------------------------------
    // §1. Pure L3 module: 0 B runtime emitted when unused!
    // -------------------------------------------------------------------------
    {
      const pureProj = mkTmp("taut_s1a_pure_");
      const pureEsmOut = join(pureProj, "out-esm");
      const pureLinkOut = join(pureProj, "out-linked");
      writeProjFile(
        pureProj,
        "src/App/PureZero.tt",
        `module App.PureZero
level L3
realm shared

pub fn answer() -> Int = 42
pub fn identity(x: Int) -> Int = x
`,
      );

      const bEsm = runCmd(bin, ["build", "--js", "--std-dir", STD_DIR, "--no-cache", pureProj, "--out", pureEsmOut]);
      check(bEsm.status === 0, `§1 pure ESM build failed: ${bEsm.stderr}`);
      const bLink = runCmd(bin, [
        "build",
        "--js",
        "--link-runtime",
        "--std-dir",
        STD_DIR,
        "--no-cache",
        pureProj,
        "--out",
        pureLinkOut,
      ]);
      check(bLink.status === 0, `§1 pure --link-runtime build failed: ${bLink.stderr}`);

      const rtLink = listRuntimeMjs(pureLinkOut);
      check(
        rtLink.linked.length === 0 && rtLink.individual.length === 0,
        `§1 pure L3 module with 0 helpers must emit 0 B runtime (0 runtime files), got linked=${JSON.stringify(rtLink.linked)} indiv=${JSON.stringify(rtLink.individual)}`,
      );

      const intEsm = await import(pathToFileURL(join(pureEsmOut, "_internal/App.PureZero.mjs")).href);
      const intLink = await import(pathToFileURL(join(pureLinkOut, "_internal/App.PureZero.mjs")).href);
      check(
        intEsm._fn$App_DPureZero$answer$raw() === 42 && intLink._fn$App_DPureZero$answer$raw() === 42,
        `§1 pure L3 answer() mismatch`,
      );
      check(
        intEsm._fn$App_DPureZero$identity$raw(99) === 99 && intLink._fn$App_DPureZero$identity$raw(99) === 99,
        `§1 pure L3 identity(99) mismatch`,
      );

      console.log(`  [§1] Pure L3 module: 0 B runtime emitted (0 linked, 0 sidecars, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. Full Multi-Sidecar Platform Project:
    //     Async + Std.Sync + Std.Cache + Std.Pool + Core.Bytes + Std.Log/Trace/Metrics
    //     + Std.HttpClient + Std.Server + Std.Batch + Std.Outbox + Std.Durable
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_s1a_full_");
      const outEsm = join(proj, "out-esm");
      const outLinked = join(proj, "out-linked");
      writeProjFile(
        proj,
        "src/App/Platform.tt",
        `module App.Platform
level L1
realm server

import Core.Array
import Core.Bytes
import Core.Option
import Core.Outcome
import Std.Batch
import Std.Cache
import Std.Durable
import Std.HttpClient
import Std.Log
import Std.Metrics
import Std.Outbox
import Std.Pool
import Std.Server
import Std.Sync
import Std.Trace

pub export fn run_bytes_roundtrip() -> (Text, Int, Bool) = {
  let b1 = Core.Bytes.from_utf8(s: "hello-taut")
  let b2 = Core.Bytes.from_array(data: [104, 101, 108, 108, 111, 45, 116, 97, 117, 116])
  let eq_cross = b1 == b2
  let hex = Core.Bytes.to_hex(b: b1)
  (hex, Core.Bytes.len(b: b1), eq_cross)
}

pub export fn run_sync_cache_pool_batch() -> (Int, Int, Int, Int) uses { Async } = {
  with_scope(fn(sc) => {
    -- Std.Sync (Deferred)
    let def = Std.Sync.deferred_make(scope: sc)
    let _ = Std.Sync.deferred_succeed_now(d: def, val: 40)
    let dv = Std.Sync.deferred_await(d: def).await
    -- Std.Cache (sync loader)
    let c_cfg = Std.Cache.CacheConfig {
      max_entries: 16,
      ttl_ms: 60000,
      negative_ttl_ms: 0,
      max_inflight: 8,
    }
    let cache_key: Text = "k1"
    let cache_val = try {
      let c = Std.Cache.make_sync(scope: sc, config: c_cfg, loader: fn(_k: Text) => Ok(2))?
      let r1 = Std.Cache.get(cache: c, key: cache_key).await?
      let r2 = Std.Cache.get(cache: c, key: cache_key).await?
      let st = Std.Cache.stats(cache: c)
      match (r1, r2) {
        (Ok(a), Ok(b)) => a + b + st.hits,
        (Ok(_), Fail(_)) => -1,
        (Fail(_), Ok(_)) => -1,
        (Fail(_), Fail(_)) => -1,
      }
    } catch {
      Std.Cache.CacheError.InvalidConfig => -2,
      Std.Cache.CacheError.Closed => -2,
      Std.Cache.CacheError.InflightLimitExceeded => -2,
    }
    -- Std.Pool
    let pool_val = try {
      let p = Std.Pool.make(
        scope: sc,
        config: Std.Pool.default_config(),
        open: fn() => Ok(7),
        validate: fn(_r: Int) => true,
        destroy: fn(_r: Int) => (),
      ).await?
      let v = Std.Pool.with_resource(scope: sc, pool: p, use: fn(r: Int) => r * 3).await?
      Std.Pool.close(pool: p).await
      v
    } catch {
      Std.Pool.PoolError.InvalidConfig(_) => -3,
      Std.Pool.PoolError.AcquireTimeout => -3,
      Std.Pool.PoolError.PoolClosed => -3,
      Std.Pool.PoolError.OpenFailed(_) => -3,
      Std.Pool.PoolError.ValidateFailed(_) => -3,
    }
    -- Std.Batch
    let b_cfg = Std.Batch.BatchConfig { max_batch_size: 4, flush_delay_ms: 0 }
    let batch_val = match Std.Batch.make(
      scope: sc,
      config: b_cfg,
      resolve_batch: fn(ks: Array(Int)) => Array.map(ks, fn(k) => Ok(k * 10)),
    ) {
      Ok(bt) => match Std.Batch.request(batcher: bt, key: 5).await {
        Ok(v) => v,
        Fail(Std.Batch.BatchError.ResolverError(_)) => -4,
        Fail(Std.Batch.BatchError.Closed) => -4,
        Fail(Std.Batch.BatchError.Cancelled) => -4,
        Fail(Std.Batch.BatchError.InvalidConfig) => -4,
        Fail(Std.Batch.BatchError.ResultLengthMismatch) => -4,
        Fail(Std.Batch.BatchError.ResolverDefect(_)) => -4,
      },
      Fail(Std.Batch.BatchError.ResolverError(_)) => -5,
      Fail(Std.Batch.BatchError.Closed) => -5,
      Fail(Std.Batch.BatchError.Cancelled) => -5,
      Fail(Std.Batch.BatchError.InvalidConfig) => -5,
      Fail(Std.Batch.BatchError.ResultLengthMismatch) => -5,
      Fail(Std.Batch.BatchError.ResolverDefect(_)) => -5,
    }
    (dv, cache_val, pool_val, batch_val)
  }).await
}

pub export fn run_telemetry_http_server_durable() -> (Bool, Bool, Int, Int) = {
  let tp = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
  let hc_ok = Std.HttpClient.is_valid_traceparent(raw: tp)
  let srv = Std.Server.create(config: Std.Server.default_lifecycle_config())
  let hz = Std.Server.probe_healthz(srv: srv)
  let parsed = Std.Server.parse_traceparent(raw: tp)
  let env = Std.Durable.init_envelope(
    tenant: "t1",
    saga_id: "s1",
    machine_name: "ord",
    schema_version: 1,
    schema_hash: "h1",
    initial_state_code: 0,
    max_comp_steps: 2,
    initial_state_json: "{}",
  )
  let ob_ok = Std.Outbox.is_valid_trace_ctx(trace_ctx: Core.Option.Option.Some(tp), byte_len: 55)
  let m_cnt = with_layer(Std.Log.SimLog, fn() => {
    with_layer(Std.Trace.SimTrace, fn() => {
      with_layer(Std.Metrics.SimMetrics, fn() => {
        Std.Log.Log.info(message: "ping", fields: [])
        Std.Trace.with_span(name: "op", attrs: [], body: fn() => {
          Std.Metrics.Metrics.counter_inc(name: "reqs", delta: 1, labels: [])
          Std.Metrics.Metrics.flush()
          1
        })
      })
    })
  })
  (hc_ok && parsed.valid && ob_ok, hz.status == 200, Std.Durable.status_code(env.status), m_cnt)
}

test "sidecar_test_cli_bytes_sync" = {
  let b = Core.Bytes.from_utf8(s: "ok")
  Core.Bytes.len(b: b) == 2
}
`,
      );

      // Build ordinary ESM sidecars
      const bEsm = runCmd(bin, ["build", "--js", "--std-dir", STD_DIR, "--no-cache", proj, "--out", outEsm]);
      check(bEsm.status === 0, `§2 ordinary ESM build failed: ${bEsm.stdout}\n${bEsm.stderr}`);
      assert(bEsm.status === 0, "Cannot continue without ESM build");

      // Verify ALL needed new sidecars were copied automatically out-of-the-box!
      const esmRts = listRuntimeMjs(outEsm);
      check(esmRts.linked.length === 0, `§2 ordinary ESM build must NOT emit _taut_rt.*.mjs: ${JSON.stringify(esmRts.linked)}`);
      for (const expectedSidecar of [
        "_runtime.mjs",
        "_taut_async.mjs",
        "_taut_bytes.mjs",
        "_taut_coord.mjs",
        "_taut_cache.mjs",
        "_taut_pool.mjs",
        "_taut_batch.mjs",
        "_taut_http_client.mjs",
        "_taut_server.mjs",
        "_taut_services.mjs",
      ]) {
        check(
          existsSync(join(outEsm, expectedSidecar)),
          `§2 ordinary ESM build missing out-of-the-box sidecar ${expectedSidecar} (got ${JSON.stringify(esmRts.individual)})`,
        );
      }

      // Build with --link-runtime
      const bLink = runCmd(bin, [
        "build",
        "--js",
        "--link-runtime",
        "--std-dir",
        STD_DIR,
        "--no-cache",
        proj,
        "--out",
        outLinked,
      ]);
      check(bLink.status === 0, `§2 --link-runtime build failed: ${bLink.stdout}\n${bLink.stderr}`);
      assert(bLink.status === 0, "Cannot continue without linked build");

      const linkRts = listRuntimeMjs(outLinked);
      check(
        linkRts.linked.length === 1,
        `§2 --link-runtime must emit EXACTLY ONE _taut_rt.<hash12>.mjs, got ${JSON.stringify(linkRts.linked)}`,
      );
      check(
        linkRts.individual.length === 0,
        `§2 --link-runtime must emit 0 individual _runtime/_taut_*.mjs sidecars, got ${JSON.stringify(linkRts.individual)}`,
      );
      const linkedFileName = linkRts.linked[0];
      check(
        /^_taut_rt\.[0-9a-f]{12}\.mjs$/.test(linkedFileName),
        `§2 linked runtime filename must match _taut_rt.<12hex>.mjs, got ${linkedFileName}`,
      );
      const linkedBody = readFileSync(join(outLinked, linkedFileName), "utf8");
      check(
        !linkedBody.includes("_u$sim") && !linkedBody.includes("runSimulation") && !linkedBody.includes("SimFiberContext"),
        `§2 production linked runtime MUST contain 0 B of _taut_sim code!`,
      );

      // Differential runtime execution parity (ordinary ESM vs single linked runtime)!
      const modEsm = await import(pathToFileURL(join(outEsm, "App.Platform.mjs")).href);
      const modLink = await import(pathToFileURL(join(outLinked, "App.Platform.mjs")).href);

      const bytesEsm = modEsm.run_bytes_roundtrip();
      const bytesLink = modLink.run_bytes_roundtrip();
      check(
        bytesEsm.ok && JSON.stringify(bytesEsm) === JSON.stringify(bytesLink) && bytesLink.value[2] === true,
        `§2 bytes parity mismatch: esm=${JSON.stringify(bytesEsm)} link=${JSON.stringify(bytesLink)}`,
      );

      const asyncEsm = await modEsm.run_sync_cache_pool_batch();
      const asyncLink = await modLink.run_sync_cache_pool_batch();
      check(
        asyncEsm.ok &&
          JSON.stringify(asyncEsm) === JSON.stringify(asyncLink) &&
          JSON.stringify(asyncLink.value) === JSON.stringify([40, 5, 21, 50]),
        `§2 sync/cache/pool/batch parity mismatch: esm=${JSON.stringify(asyncEsm)} link=${JSON.stringify(asyncLink)}`,
      );

      const telEsm = modEsm.run_telemetry_http_server_durable();
      const telLink = modLink.run_telemetry_http_server_durable();
      check(
        telEsm.ok &&
          JSON.stringify(telEsm) === JSON.stringify(telLink) &&
          JSON.stringify(telLink.value) === JSON.stringify([true, true, 0, 1]),
        `§2 telemetry/http_client/server/durable parity mismatch: esm=${JSON.stringify(telEsm)} link=${JSON.stringify(telLink)}`,
      );

      // Verify `tautc test` works seamlessly out-of-the-box with new sidecars!
      const testRun = runCmd(bin, [
        "test",
        "--std-dir",
        STD_DIR,
        "--runtime",
        isBun ? "bun" : "node",
        "--no-cache",
        "--json",
        proj,
      ]);
      check(
        testRun.status === 0 && testRun.stdout.includes("\"ok\":true"),
        `§2 tautc test with Core.Bytes/Std.Sync failed (${engine}): rc=${testRun.status}\n${testRun.stdout}\n${testRun.stderr}`,
      );

      // Gzip-9 size comparison & cold import timing!
      const indivRawBytes = esmRts.individual.reduce((acc, f) => acc + readFileSync(join(outEsm, f)).byteLength, 0);
      const indivGzBytes = esmRts.individual.reduce(
        (acc, f) => acc + gzipSync(readFileSync(join(outEsm, f)), { level: 9 }).byteLength,
        0,
      );
      const linkedRawBytes = readFileSync(join(outLinked, linkedFileName)).byteLength;
      const linkedGzBytes = gzipSync(readFileSync(join(outLinked, linkedFileName)), { level: 9 }).byteLength;
      const esmImportMs = measureColdImportMs(join(outEsm, "App.Platform.mjs"));
      const linkImportMs = measureColdImportMs(join(outLinked, "App.Platform.mjs"));
      const gzDeltaPct = (((linkedGzBytes - indivGzBytes) / indivGzBytes) * 100).toFixed(1);
      check(linkedGzBytes < indivGzBytes, `§2 single linked gz9 (${linkedGzBytes}B) should compress smaller than sum of ${esmRts.individual.length} sidecars (${indivGzBytes}B)`);

      console.log(
        `  [§2] Full multi-sidecar parity (${esmRts.individual.length} sidecars -> 1 ${linkedFileName}, ${engine}): OK`,
      );
      console.log(
        `       Size: individual=${indivRawBytes}B (${indivGzBytes}B gz9) vs linked=${linkedRawBytes}B (${linkedGzBytes}B gz9, ${gzDeltaPct}%)`,
      );
      console.log(
        `       Cold import median (${engine}): individual=${esmImportMs.toFixed(1)}ms vs linked=${linkImportMs.toFixed(1)}ms`,
      );
    }

    // -------------------------------------------------------------------------
    // §3. Incremental `.tmi` Caching, Partial Hash Change & Toggling `--link-runtime`
    // -------------------------------------------------------------------------
    {
      const incProj = mkTmp("taut_s1a_inc_");
      const outDir = join(incProj, "dist");
      const cacheDir = join(incProj, ".taut-cache");

      writeProjFile(
        incProj,
        "src/App/ModA.tt",
        `module App.ModA
level L1
realm server
import Core.Bytes

pub export fn len_a(s: Text) -> Int = Core.Bytes.len(b: Core.Bytes.from_utf8(s: s))
`,
      );
      writeProjFile(
        incProj,
        "src/App/ModB.tt",
        `module App.ModB
level L1
realm server

pub export fn val_b() -> Int = 100
`,
      );

      // 3a. Cold --link-runtime build
      const rCold = runCmd(bin, [
        "build",
        "--js",
        "--link-runtime",
        "--std-dir",
        STD_DIR,
        "--cache-dir",
        cacheDir,
        "--json",
        incProj,
        "--out",
        outDir,
      ]);
      check(rCold.status === 0, `§3a cold linked build failed: ${rCold.stdout}\n${rCold.stderr}`);
      const jCold = JSON.parse(rCold.stdout.trim()) as { ok: boolean; cache_hits: number; cache_misses: number };
      check(jCold.ok && jCold.cache_misses > 0, `§3a expected cold misses > 0: ${rCold.stdout}`);
      const rtsCold = listRuntimeMjs(outDir);
      check(rtsCold.linked.length === 1 && rtsCold.individual.length === 0, `§3a expected 1 linked rt: ${JSON.stringify(rtsCold)}`);
      const hash1 = rtsCold.linked[0];

      // 3b. Warm no-op --link-runtime rebuild -> 0 misses, identical hash!
      const rWarm = runCmd(bin, [
        "build",
        "--js",
        "--link-runtime",
        "--std-dir",
        STD_DIR,
        "--cache-dir",
        cacheDir,
        "--json",
        incProj,
        "--out",
        outDir,
      ]);
      check(rWarm.status === 0, `§3b warm linked build failed: ${rWarm.stdout}\n${rWarm.stderr}`);
      const jWarm = JSON.parse(rWarm.stdout.trim()) as { ok: boolean; cache_hits: number; cache_misses: number };
      check(
        jWarm.ok && jWarm.cache_misses === 0 && jWarm.cache_hits >= 2,
        `§3b warm no-op --link-runtime expected 0 misses & >=2 hits, got ${rWarm.stdout}`,
      );
      const rtsWarm = listRuntimeMjs(outDir);
      check(rtsWarm.linked.length === 1 && rtsWarm.linked[0] === hash1, `§3b warm rebuild changed linked hash: ${hash1} vs ${JSON.stringify(rtsWarm.linked)}`);

      // 3c. Edit ModB to add Std.Server (changes linked runtime hash!), leaving ModA untouched!
      writeProjFile(
        incProj,
        "src/App/ModB.tt",
        `module App.ModB
level L1
realm server
import Std.Server

pub export fn val_b() -> Int = {
  let srv = Std.Server.create(config: Std.Server.default_lifecycle_config())
  if Std.Server.probe_healthz(srv: srv).status == 200 { 200 } else { 0 }
}
`,
      );
      const rPartial = runCmd(bin, [
        "build",
        "--js",
        "--link-runtime",
        "--std-dir",
        STD_DIR,
        "--cache-dir",
        cacheDir,
        "--json",
        incProj,
        "--out",
        outDir,
      ]);
      check(rPartial.status === 0, `§3c partial linked rebuild failed: ${rPartial.stdout}\n${rPartial.stderr}`);
      const jPartial = JSON.parse(rPartial.stdout.trim()) as { ok: boolean; cache_hits: number; cache_misses: number; skipped_modules: string[] };
      check(
        jPartial.ok && jPartial.cache_hits >= 1 && jPartial.skipped_modules.includes("App.ModA"),
        `§3c App.ModA must remain a cache hit on ModB edit: ${rPartial.stdout}`,
      );
      const rtsPartial = listRuntimeMjs(outDir);
      check(
        rtsPartial.linked.length === 1 && rtsPartial.linked[0] !== hash1 && rtsPartial.individual.length === 0,
        `§3c adding Std.Server must produce 1 new linked hash != ${hash1}, got ${JSON.stringify(rtsPartial)}`,
      );
      const hash2 = rtsPartial.linked[0];
      // Verify BOTH untouched cached ModA AND updated ModB execute cleanly against hash2!
      const modA2 = await import(`${pathToFileURL(join(outDir, "App.ModA.mjs")).href}?v=p1`);
      const modB2 = await import(`${pathToFileURL(join(outDir, "App.ModB.mjs")).href}?v=p1`);
      check(modA2.len_a("hello").value === 5, `§3c cached ModA failed after linked hash change ${hash1} -> ${hash2}`);
      check(modB2.val_b().value === 200, `§3c updated ModB failed after linked hash change`);

      // Warm no-op right after hash2 update -> 0 misses!
      const rWarm2 = runCmd(bin, [
        "build",
        "--js",
        "--link-runtime",
        "--std-dir",
        STD_DIR,
        "--cache-dir",
        cacheDir,
        "--json",
        incProj,
        "--out",
        outDir,
      ]);
      const jWarm2 = JSON.parse(rWarm2.stdout.trim()) as { ok: boolean; cache_hits: number; cache_misses: number };
      check(jWarm2.ok && jWarm2.cache_misses === 0, `§3c warm rebuild after hash2 update must have 0 misses: ${rWarm2.stdout}`);

      // 3d. Toggle --link-runtime OFF -> cleanly invalidates, removes _taut_rt.*.mjs, restores individual sidecars!
      const rOff = runCmd(bin, [
        "build",
        "--js",
        "--std-dir",
        STD_DIR,
        "--cache-dir",
        cacheDir,
        "--json",
        incProj,
        "--out",
        outDir,
      ]);
      check(rOff.status === 0, `§3d toggle --link-runtime OFF failed: ${rOff.stdout}\n${rOff.stderr}`);
      const jOff = JSON.parse(rOff.stdout.trim()) as { ok: boolean; cache_misses: number };
      check(jOff.ok && jOff.cache_misses >= 2, `§3d toggling --link-runtime OFF must invalidate cached modules: ${rOff.stdout}`);
      const rtsOff = listRuntimeMjs(outDir);
      check(
        rtsOff.linked.length === 0 &&
          existsSync(join(outDir, "_runtime.mjs")) &&
          existsSync(join(outDir, "_taut_bytes.mjs")) &&
          existsSync(join(outDir, "_taut_server.mjs")),
        `§3d toggling OFF must remove _taut_rt.*.mjs and restore individual sidecars: ${JSON.stringify(rtsOff)}`,
      );
      const modAOff = await import(`${pathToFileURL(join(outDir, "App.ModA.mjs")).href}?v=off`);
      const modBOff = await import(`${pathToFileURL(join(outDir, "App.ModB.mjs")).href}?v=off`);
      check(modAOff.len_a("hello").value === 5 && modBOff.val_b().value === 200, `§3d execution after toggle OFF failed`);

      // 3e. Toggle --link-runtime back ON -> cleanly invalidates, removes individual sidecars, emits identical hash2!
      const rOn = runCmd(bin, [
        "build",
        "--js",
        "--link-runtime",
        "--std-dir",
        STD_DIR,
        "--cache-dir",
        cacheDir,
        "--json",
        incProj,
        "--out",
        outDir,
      ]);
      check(rOn.status === 0, `§3e toggle --link-runtime ON failed: ${rOn.stdout}\n${rOn.stderr}`);
      const rtsOn = listRuntimeMjs(outDir);
      check(
        rtsOn.linked.length === 1 && rtsOn.linked[0] === hash2 && rtsOn.individual.length === 0,
        `§3e toggling ON must restore deterministic ${hash2} with 0 individual sidecars: ${JSON.stringify(rtsOn)}`,
      );
      const modAOn = await import(`${pathToFileURL(join(outDir, "App.ModA.mjs")).href}?v=on`);
      const modBOn = await import(`${pathToFileURL(join(outDir, "App.ModB.mjs")).href}?v=on`);
      check(modAOn.len_a("hello").value === 5 && modBOn.val_b().value === 200, `§3e execution after toggle ON failed`);

      console.log(`  [§3] Incremental .tmi caching (0 warm misses), partial hash update & toggle ON/OFF (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. P0-7: Incremental --link-runtime MUST NOT corrupt user string literals
    //     that match the previous `_taut_rt.<hash12>.mjs` filename!
    // -------------------------------------------------------------------------
    {
      const litProj = mkTmp("taut_s1a_p07_strlit_");
      const outWarm = join(litProj, "out");
      const outCold = join(litProj, "cold");
      const cacheDir = join(litProj, ".taut-cache");

      writeProjFile(litProj, "src/A.tt", `module A\nlevel L1\nrealm server\npub export fn a() -> Text = "placeholder"\n`);
      writeProjFile(litProj, "src/B.tt", `module B\nlevel L1\nrealm server\npub export fn b() -> Int = 1\n`);

      // Discover initial linked runtime filename for A+B without Core.Bytes
      const probe = runCmd(bin, [
        "build",
        "--js",
        "--link-runtime",
        "--std-dir",
        STD_DIR,
        "--no-cache",
        litProj,
        "--out",
        outWarm,
      ]);
      check(probe.status === 0, `§4 probe build failed: ${probe.stdout}\n${probe.stderr}`);
      const initialRt = listRuntimeMjs(outWarm).linked[0];
      check(initialRt !== undefined && initialRt.startsWith("_taut_rt."), `§4 expected initial linked rt, got ${initialRt}`);
      rmSync(outWarm, { recursive: true, force: true });

      // Now embed initialRt verbatim as a user string literal in A.tt and cold-build with cache
      writeProjFile(litProj, "src/A.tt", `module A\nlevel L1\nrealm server\npub export fn a() -> Text = "${initialRt}"\n`);
      const b1 = runCmd(bin, [
        "build",
        "--js",
        "--link-runtime",
        "--std-dir",
        STD_DIR,
        "--cache-dir",
        cacheDir,
        "--json",
        litProj,
        "--out",
        outWarm,
      ]);
      check(b1.status === 0, `§4 initial cached build failed: ${b1.stdout}\n${b1.stderr}`);
      const rt1 = listRuntimeMjs(outWarm).linked[0];
      check(rt1 === initialRt, `§4 expected rt1 === ${initialRt}, got ${rt1}`);

      // Edit B.tt to pull in Core.Bytes -> linked runtime hash changes, A.tt is a cache hit!
      writeProjFile(
        litProj,
        "src/B.tt",
        `module B\nlevel L1\nrealm server\nimport Core.Bytes\npub export fn b() -> Int = Core.Bytes.len(b: Core.Bytes.from_utf8(s: "b"))\n`,
      );
      const b2 = runCmd(bin, [
        "build",
        "--js",
        "--link-runtime",
        "--std-dir",
        STD_DIR,
        "--cache-dir",
        cacheDir,
        "--json",
        litProj,
        "--out",
        outWarm,
      ]);
      check(b2.status === 0, `§4 warm incremental build failed: ${b2.stdout}\n${b2.stderr}`);
      const j2 = JSON.parse(b2.stdout.trim()) as { ok: boolean; skipped_modules: string[] };
      check(j2.ok && j2.skipped_modules.includes("A"), `§4 expected A to be skipped (cached): ${b2.stdout}`);
      const rt2 = listRuntimeMjs(outWarm).linked[0];
      check(rt2 !== rt1, `§4 expected new linked runtime hash != ${rt1}, got ${rt2}`);

      // Cold --no-cache reference build
      const bCold = runCmd(bin, [
        "build",
        "--js",
        "--link-runtime",
        "--std-dir",
        STD_DIR,
        "--no-cache",
        litProj,
        "--out",
        outCold,
      ]);
      check(bCold.status === 0, `§4 cold build failed: ${bCold.stdout}\n${bCold.stderr}`);

      const modWarm = await import(`${pathToFileURL(join(outWarm, "A.mjs")).href}?v=${Date.now()}`);
      const modCold = await import(`${pathToFileURL(join(outCold, "A.mjs")).href}?v=${Date.now()}`);
      const valWarm = modWarm.a();
      const valCold = modCold.a();
      check(
        valWarm.ok && valWarm.value === initialRt && valCold.ok && valCold.value === initialRt,
        `§4 P0-7 warm A.a() must preserve literal '${initialRt}' without corruption (warm=${JSON.stringify(valWarm)}, cold=${JSON.stringify(valCold)})`,
      );
      const warmInt = readFileSync(join(outWarm, "_internal", "A.mjs"), "utf8");
      const coldInt = readFileSync(join(outCold, "_internal", "A.mjs"), "utf8");
      check(
        warmInt === coldInt,
        `§4 P0-7 warm _internal/A.mjs must be byte-identical to cold --no-cache build`,
      );
      console.log(`  [§4] P0-7 incremental --link-runtime string-literal preservation (${engine}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\n=== RFC-0002 Stage 1a Single Runtime Linker Suite (${engine}): ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
