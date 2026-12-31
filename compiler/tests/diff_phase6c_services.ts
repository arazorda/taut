/**
 * Taut Phase 6C — Platform Services (`Core.Time`, `Core.Bytes`,
 * `Std.{Clock,Random,Config,Log,Trace,Metrics,Crypto}` & `_taut_services.mjs`)
 * Dual-Runtime Verification Suite (`diff_phase6c_services.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_phase6c_services.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6c_services.ts --bin <path-to-tautc>
 */

import { lockContracts } from "./rulesV1.ts";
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
    const candidate = resolve(__dirname, "../tautc");
    if (existsSync(candidate)) bin = candidate;
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (binary not found)");
  }
  return bin;
}

function runBin(bin: string, args: string[], input?: string, cwd?: string): CmdResult {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    input,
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

function rewriteForSingleRoot(src: string): string {
  return src
    .replace(/\bCore\.(Time|Bytes)\b/g, "P6cCore.$1")
    .replace(/\bStd\.Host\.(Client|Server)\b/g, "P6cStd.Host.$1")
    .replace(/\bStd\.(Clock|Random|Config|Log|Trace|Metrics|Crypto)\b/g, "P6cStd.$1");
}

function stageServiceStdlibInProject(projRoot: string): void {
  for (const f of ["Time", "Bytes"]) {
    const raw = readFileSync(join(STD_DIR, `Core/${f}.tt`), "utf8");
    writeProjFile(projRoot, `src/P6cCore/${f}.tt`, rewriteForSingleRoot(raw));
  }
  for (const f of ["Clock", "Random", "Config", "Log", "Trace", "Metrics", "Crypto"]) {
    const raw = readFileSync(join(STD_DIR, `Std/${f}.tt`), "utf8");
    writeProjFile(projRoot, `src/P6cStd/${f}.tt`, rewriteForSingleRoot(raw));
  }
  const hostServerRaw = readFileSync(join(STD_DIR, "Std/Host/Server.tt"), "utf8");
  writeProjFile(projRoot, "src/P6cStd/Host/Server.tt", rewriteForSingleRoot(hostServerRaw));
}

function toHex(bytesObj: { data: number[] } | Uint8Array): string {
  const arr = bytesObj instanceof Uint8Array ? bytesObj : bytesObj.data;
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

function utf8BytesObj(s: string): { data: number[] } {
  return { data: Array.from(new TextEncoder().encode(s)) };
}

function repeatByteObj(b: number, count: number): { data: number[] } {
  return { data: Array.from({ length: count }, () => b) };
}

function b64urlJson(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`=== Phase 6C Platform Services Suite (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  const baseTmp = mkTmp("taut_p6c_base_");
  const pinStd = createPinnedBaselineStd(baseTmp);

  try {
    // -------------------------------------------------------------------------
    // §1. All 9 `.tt` modules parse cleanly, pass `tautc check`, non-service
    //     build imports 0 B of `_taut_services.mjs`, and `Live*` layers carry
    //     non-dischargeable `Host`!
    // -------------------------------------------------------------------------
    {
      const stdModules: Array<[string, string]> = [
        ["Core/Time.tt", "Core.Time"],
        ["Core/Bytes.tt", "Core.Bytes"],
        ["Std/Clock.tt", "Std.Clock"],
        ["Std/Random.tt", "Std.Random"],
        ["Std/Config.tt", "Std.Config"],
        ["Std/Log.tt", "Std.Log"],
        ["Std/Trace.tt", "Std.Trace"],
        ["Std/Metrics.tt", "Std.Metrics"],
        ["Std/Crypto.tt", "Std.Crypto"],
        ["Std/Host/Client.tt", "Std.Host.Client"],
        ["Std/Host/Server.tt", "Std.Host.Server"],
      ];
      for (const [rel, expectedMod] of stdModules) {
        const abs = join(STD_DIR, rel);
        check(existsSync(abs), `§1 missing stdlib file ${rel}`);
        const p = runBin(bin, ["--std-dir", pinStd, "__diff-parse", abs]);
        check(p.status === 0, `§1 parse failed for ${rel}: ${p.stdout}\n${p.stderr}`);
        const src = readFileSync(abs, "utf8");
        check(src.includes(`module ${expectedMod}`), `§1 ${rel} must declare module ${expectedMod}`);
      }
      check(existsSync(join(STD_DIR, "runtime/_taut_services.mjs")), "§1 missing std/runtime/_taut_services.mjs");

      // Non-service project imports 0 B of `_taut_services.mjs`
      const pureProj = mkTmp("taut_p6c_pure_");
      const pureOut = join(pureProj, "out");
      writeProjFile(
        pureProj,
        "src/App/PureOnly.tt",
        `module App.PureOnly
realm shared
pub export fn add(a: Int, b: Int) -> Int
  requires a >= -1000 && a <= 1000
  requires b >= -1000 && b <= 1000
= a + b

summary rule "add" for add {
  result == a + b
}
`,
      );
      const bp = runBin(bin, ["--std-dir", pinStd, "build", "--js", "--no-cache", pureProj, "--out", pureOut]);
      check(bp.status === 0, `§1 pure build failed: ${bp.stderr}`);
      const pureJs = readFileSync(join(pureOut, "_internal/App.PureOnly.mjs"), "utf8");
      check(!pureJs.includes("_taut_services.mjs"), "§1 pure project must NOT import _taut_services.mjs (0 B overhead)");
      check(!existsSync(join(pureOut, "_taut_services.mjs")), "§1 pure project must NOT emit _taut_services.mjs");

      // Negative: LiveClock carries non-dischargeable `Host` -> cannot discharge into `uses {}`!
      const hostNegProj = mkTmp("taut_p6c_host_neg_");
      stageServiceStdlibInProject(hostNegProj);
      writeProjFile(
        hostNegProj,
        "src/App/BadHost.tt",
        `module App.BadHost
realm server
import P6cCore.Time
import P6cStd.Clock
import P6cStd.Host.Server
pub fn illegal_pure_live_clock() -> P6cCore.Time.Instant =
  with_layer(P6cStd.Host.Server.LiveClock, fn() => P6cStd.Clock.Clock.now())
`,
      );
      const hostNeg = runBin(bin, ["--std-dir", pinStd, "check", "--json", hostNegProj]);
      check(
        hostNeg.status !== 0 &&
          (hostNeg.stdout.includes("UnhandledEffect") || hostNeg.stdout.includes("MissingCapability")) &&
          hostNeg.stdout.includes("Host"),
        `§1 LiveClock must NOT discharge Host into uses {}: ${hostNeg.stdout}`,
      );

      console.log(`  [§1] All 9 .tt modules parse, 0B pure overhead, non-dischargeable Host (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. `Core.Time` Z3 Verification (`tautc verify --ci`)
    // -------------------------------------------------------------------------
    {
      // 2a. Verify full `Core.Time` module under `tautc verify --ci` (Z3)
      const timeProj = join(baseTmp, "verify_time");
      const timeSrc = readFileSync(join(STD_DIR, "Core/Time.tt"), "utf8").replace(
        /^module Core\.Time$/m,
        "module Verify.CoreTime",
      );
      mkdirSync(join(timeProj, "src/Verify"), { recursive: true });
      writeFileSync(join(timeProj, "src/Verify/CoreTime.tt"), timeSrc, "utf8");
      lockContracts(bin, timeProj, ["--std-dir", pinStd]);
      const vFull = runBin(bin, ["--std-dir", pinStd, "verify", "--ci", "--json", timeProj]);
      const vFullJson = JSON.parse(vFull.stdout.trim()).report as {
        allProved: boolean;
        z3Version: string;
        modules: Array<{
          module: string;
          functions: Array<{
            fnName: string;
            status: string;
            vcs: Array<{ passed: boolean; kind: string }>;
          }>;
        }>;
      };
      check(vFullJson.z3Version.includes("Z3"), `§2a expected real Z3 verification, got ${vFullJson.z3Version}`);
      const fns = vFullJson.modules[0]?.functions ?? [];
      const provedFns = new Set(fns.filter((f) => f.status === "Proved").map((f) => f.fnName));
      const requiredProved = [
        "instant_from_ms",
        "instant_to_ms",
        "mono_from_ms",
        "mono_to_ms",
        "ms",
        "seconds",
        "minutes",
        "hours",
        "duration_to_ms",
        "add",
        "sub",
        "duration_add",
        "duration_sub",
        "elapsed_since",
        "diff",
        "is_before",
        "is_after",
        "is_leap_year",
        "days_in_month",
        "days_from_civil",
        "to_utc_parts",
        "from_utc_parts",
        "digit_text",
        "date_pair",
        "time_millis",
        "parse_iso_date",
        "parse_iso_utc",
      ];
      for (const fnName of requiredProved) {
        check(provedFns.has(fnName), `§2a Core.Time.${fnName} must be Proved under tautc verify --ci`);
      }
      // Every single VC across the entire module (including format/parse helpers) must have ZERO refutations/failures!
      for (const f of fns) {
        check(f.status !== "Refuted" && f.status !== "Vacuous", `§2a Core.Time.${f.fnName} must never be Refuted/Vacuous (got ${f.status})`);
        const failedVcs = f.vcs.filter((v) => !v.passed);
        check(failedVcs.length === 0, `§2a Core.Time.${f.fnName} has failed VCs: ${JSON.stringify(failedVcs)}`);
      }

      // 2b. Verify a pure L3 arithmetic/calendar slice extracted directly from Core.Time passes
      //     `tautc verify --ci` with exit code 0 and `allProved: true`!
      const pureTimeSlice = timeSrc.slice(0, timeSrc.indexOf("-- Pure Deterministic ISO-8601 UTC Formatting & Parsing"));
      const sliceProj = join(baseTmp, "verify_time_pure");
      mkdirSync(join(sliceProj, "src/Verify"), { recursive: true });
      writeFileSync(join(sliceProj, "src/Verify/CoreTime.tt"), pureTimeSlice, "utf8");
      lockContracts(bin, sliceProj, ["--std-dir", pinStd]);
      const vSlice = runBin(bin, ["--std-dir", pinStd, "verify", "--ci", "--json", sliceProj]);
      check(vSlice.status === 0, `§2b Core.Time pure L3 arithmetic/calendar verify --ci must exit 0: ${vSlice.stdout}\n${vSlice.stderr}`);
      const vSliceJson = JSON.parse(vSlice.stdout.trim()).report as { allProved: boolean };
      check(vSliceJson.allProved === true, `§2b Core.Time pure L3 verify --ci must have allProved=true`);

      console.log(`  [§2] Core.Time Z3 verify --ci (${provedFns.size}/${fns.length} Proved, 0 failed VCs, pure slice allProved=true, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3–§7. Build Full Integrated Service Harness & Execute on Bun & Node
    // -------------------------------------------------------------------------
    const proj = mkTmp("taut_p6c_full_");
    const outDir = join(proj, "out");
    stageServiceStdlibInProject(proj);

    writeProjFile(
      proj,
      "src/App/ServicesHarness.tt",
      `module App.ServicesHarness
realm server

import Core.Array
import Core.Text
import P6cCore.Time
import P6cCore.Bytes
import P6cStd.Clock
import P6cStd.Random
import P6cStd.Config
import P6cStd.Log
import P6cStd.Trace
import P6cStd.Metrics
import P6cStd.Crypto
import P6cStd.Host.Server

pub struct AppConfig {
  host: Text,
  port: Int,
  debug_mode: Bool,
  api_key: Secret(Text),
}

pub error BizError =
  | DownstreamFailed

-- Core.Time exports
pub export fn time_format(epoch_ms: Int) -> Text = {
  let t = P6cCore.Time.instant_from_ms(epoch_ms: epoch_ms)
  P6cCore.Time.format_iso_utc(inst: t)
}

pub export fn time_parse(raw: Text) -> Int fails P6cCore.Time.TimeParseError = {
  let t = P6cCore.Time.parse_iso_utc(raw: raw)?
  P6cCore.Time.instant_to_ms(t: t)
}

pub export fn time_arith(base_ms: Int) -> (Int, Int, Int) = {
  let t0 = P6cCore.Time.instant_from_ms(epoch_ms: base_ms)
  let d = P6cCore.Time.duration_add(
    a: P6cCore.Time.hours(n: 1),
    b: P6cCore.Time.duration_add(a: P6cCore.Time.minutes(n: 2), b: P6cCore.Time.seconds(n: 3)),
  )
  let d2 = P6cCore.Time.duration_add(a: d, b: P6cCore.Time.ms(n: 45))
  let t1 = P6cCore.Time.add(t: t0, d: d2)
  let t2 = P6cCore.Time.sub(t: t1, d: P6cCore.Time.seconds(n: 3))
  let m0 = P6cCore.Time.mono_from_ms(monotonic_ms: 1000)
  let m1 = P6cCore.Time.mono_from_ms(monotonic_ms: 1450)
  let el = P6cCore.Time.elapsed_since(later: m1, earlier: m0)
  (
    P6cCore.Time.instant_to_ms(t: t1),
    P6cCore.Time.instant_to_ms(t: t2),
    P6cCore.Time.duration_to_ms(d: el),
  )
}

-- Core.Bytes exports
pub export fn bytes_empty_len() -> Int = P6cCore.Bytes.len(b: P6cCore.Bytes.empty())

pub export fn bytes_eq_ct(a: Array(Int), b: Array(Int)) -> Bool = {
  let ba = P6cCore.Bytes.from_array(data: a)
  let bb = P6cCore.Bytes.from_array(data: b)
  P6cCore.Bytes.equal_constant_time(a: ba, b: bb)
}

pub export fn bytes_to_hex(a: Array(Int)) -> Text =
  P6cCore.Bytes.to_hex(b: P6cCore.Bytes.from_array(data: a))

pub export fn bytes_from_hex(raw: Text) -> Array(Int) fails P6cCore.Bytes.BytesError =
  P6cCore.Bytes.to_array(b: P6cCore.Bytes.from_hex(raw: raw)?)

pub export fn bytes_to_b64url(a: Array(Int)) -> Text =
  P6cCore.Bytes.to_base64url(b: P6cCore.Bytes.from_array(data: a))

pub export fn bytes_from_b64url(raw: Text) -> Array(Int) fails P6cCore.Bytes.BytesError =
  P6cCore.Bytes.to_array(b: P6cCore.Bytes.from_base64url(raw: raw)?)

-- Std.Clock exports
pub export fn sim_clock_read() -> (Int, Int, Text) =
  with_layer(P6cStd.Clock.SimClock, fn() => (
    P6cCore.Time.instant_to_ms(t: P6cStd.Clock.Clock.now()),
    P6cCore.Time.mono_to_ms(m: P6cStd.Clock.Clock.monotonic()),
    P6cStd.Clock.now_iso_utc(),
  ))

pub export fn sim_clock_with_sleep() -> Array(Int) uses { Async } =
  with_layer(P6cStd.Clock.SimClock, fn() => {
    let t0 = P6cCore.Time.instant_to_ms(t: P6cStd.Clock.Clock.now())
    Scope.sleep(150).await
    let t1 = P6cCore.Time.instant_to_ms(t: P6cStd.Clock.Clock.now())
    Scope.sleep(250).await
    let t2 = P6cCore.Time.instant_to_ms(t: P6cStd.Clock.Clock.now())
    [t0, t1, t2]
  })

pub export fn live_clock_read() -> (Int, Int) uses { Host } =
  with_layer(P6cStd.Host.Server.LiveClock, fn() => (
    P6cCore.Time.instant_to_ms(t: P6cStd.Clock.Clock.now()),
    P6cCore.Time.mono_to_ms(m: P6cStd.Clock.Clock.monotonic()),
  ))

-- Std.Random exports
pub export fn sim_random_bundle() -> (Text, Text, Text, Int, Int, Int) fails P6cStd.Random.RandomError =
  with_layer(P6cStd.Clock.SimClock, fn() => {
    with_layer(P6cStd.Random.SimRandom, fn() => {
      let raw_hex = P6cCore.Bytes.to_hex(b: P6cStd.Random.Random.bytes(n: 16)?)
      let u4 = P6cStd.Random.uuid_v4()?
      let u7 = P6cStd.Random.uuid_v7_now()?
      let r1 = P6cStd.Random.Random.int_range(lo: 1, hi: 1000)?
      let r2 = P6cStd.Random.Random.int_range(lo: -50, hi: 50)?
      let r3 = P6cStd.Random.Random.int_range(lo: 7, hi: 7)?
      (raw_hex, u4, u7, r1, r2, r3)
    })
  })

pub export fn sim_random_bad_range() -> Int fails P6cStd.Random.RandomError =
  with_layer(P6cStd.Random.SimRandom, fn() => P6cStd.Random.Random.int_range(lo: 10, hi: 5)?)

pub export fn live_random_sample() -> (Text, Text, Int) uses { Host } fails P6cStd.Random.RandomError =
  with_layer(P6cStd.Host.Server.LiveRandom, fn() => {
    let h = P6cCore.Bytes.to_hex(b: P6cStd.Random.Random.bytes(n: 32)?)
    let u4 = P6cStd.Random.uuid_v4()?
    let n = P6cStd.Random.Random.int_range(lo: 10, hi: 20)?
    (h, u4, n)
  })

-- Std.Config exports
pub export fn sim_config_load() -> Outcome(AppConfig, P6cStd.Config.ConfigError) =
  with_layer(P6cStd.Config.SimConfig, fn() => P6cStd.Config.load(schema: AppConfig.config_schema))

pub export fn sim_config_load_or_fail() -> AppConfig fails P6cStd.Config.ConfigError =
  with_layer(P6cStd.Config.SimConfig, fn() => P6cStd.Config.load_or_fail(schema: AppConfig.config_schema)?)

pub export fn sim_config_secret_len() -> Int fails P6cStd.Config.ConfigError =
  with_layer(P6cStd.Config.SimConfig, fn() => {
    let cfg = P6cStd.Config.load_or_fail(schema: AppConfig.config_schema)?
    Text.utf16_len(Secret.expose(cfg.api_key))
  })

-- Std.Log exports
pub export fn sim_log_scenario() -> Unit =
  with_layer(P6cStd.Log.SimLog, fn() => {
    P6cStd.Log.Log.debug(message: "boot", fields: [P6cStd.Log.LogField.Bool("ready", true)])
    P6cStd.Log.Log.info(message: "request_started", fields: [P6cStd.Log.LogField.Str("method", "GET"), P6cStd.Log.LogField.Int("status", 200)])
    P6cStd.Log.Log.warn(message: "slow_query", fields: [P6cStd.Log.LogField.Float("ms", 123.5)])
    P6cStd.Log.Log.err(message: "downstream_timeout", fields: [P6cStd.Log.LogField.Int("attempt", 3)])
  })

-- Std.Trace exports (incl. async Scope.spawn context inheritance & Fail on_exit!)
pub export fn sim_trace_spawn_scenario() -> (Text, Text, Text) uses { Async } =
  with_layer(P6cStd.Trace.SimTrace, fn() => {
    let outer_before = match P6cStd.Trace.Trace.current_traceparent() {
      P6cStd.Trace.Traceparent.NoTraceparent => "none",
      P6cStd.Trace.Traceparent.Traceparent(s) => s,
    }
    let child_tps = P6cStd.Trace.with_span(
      name: "http.request",
      attrs: [P6cStd.Trace.TraceAttr.Str("route", "/orders"), P6cStd.Trace.TraceAttr.Int("attempt", 1)],
      body: fn() => {
        with_scope(fn(s) => {
          let t1 = Scope.spawn(s, fn() => {
            Scope.sleep(5).await
            P6cStd.Trace.with_span(name: "db.query", attrs: [P6cStd.Trace.TraceAttr.Str("table", "orders")], body: fn() => {
              match P6cStd.Trace.Trace.current_traceparent() {
                P6cStd.Trace.Traceparent.NoTraceparent => "none",
                P6cStd.Trace.Traceparent.Traceparent(tp) => tp,
              }
            })
          })
          let t2 = Scope.spawn(s, fn() => {
            Scope.sleep(2).await
            match P6cStd.Trace.Trace.current_traceparent() {
              P6cStd.Trace.Traceparent.NoTraceparent => "none",
              P6cStd.Trace.Traceparent.Traceparent(tp) => tp,
            }
          })
          let r1 = Task.join(t1).await
          let r2 = Task.join(t2).await
          (r1, r2)
        }).await
      },
    ).await
    let outer_after = match P6cStd.Trace.Trace.current_traceparent() {
      P6cStd.Trace.Traceparent.NoTraceparent => "none",
      P6cStd.Trace.Traceparent.Traceparent(s) => s,
    }
    (outer_before ++ "|" ++ outer_after, child_tps.0, child_tps.1)
  })

pub export fn sim_trace_fail_closes_span() -> Int fails BizError =
  with_layer(P6cStd.Trace.SimTrace, fn() => {
    P6cStd.Trace.with_span(name: "failing.op", attrs: [], body: fn() => {
      fail BizError.DownstreamFailed
    })?
  })

-- Std.Metrics exports
pub export fn sim_metrics_business_op(tag: Text) -> Text =
  with_layer(P6cStd.Metrics.SimMetrics, fn() => {
    P6cStd.Metrics.Metrics.counter_inc(
      name: "http_requests_total",
      delta: 1,
      labels: [P6cStd.Metrics.label(key: "tag", value: tag)],
    )
    P6cStd.Metrics.Metrics.gauge_set(
      name: "active_conns",
      value: 4.0,
      labels: [P6cStd.Metrics.label(key: "pool", value: "main")],
    )
    P6cStd.Metrics.Metrics.histogram_observe(
      name: "req_latency_ms",
      value: 12.5,
      labels: [P6cStd.Metrics.label(key: "route", value: "/api")],
    )
    P6cStd.Metrics.Metrics.flush()
    "ORDER_OK"
  })

pub export fn sim_metrics_stats() -> P6cStd.Metrics.MetricStats =
  with_layer(P6cStd.Metrics.SimMetrics, fn() => P6cStd.Metrics.stats())

-- Std.Crypto exports
pub export fn crypto_sha256_hex(data: Array(Int)) -> Text uses { Async } =
  with_layer(P6cStd.Crypto.SimCrypto, fn() => {
    let digest = P6cStd.Crypto.sha256(data: P6cCore.Bytes.from_array(data: data)).await
    P6cCore.Bytes.to_hex(b: digest)
  })

pub export fn crypto_hmac_hex(key: Secret(P6cCore.Bytes.Bytes), data: Array(Int)) -> Text uses { Async } =
  with_layer(P6cStd.Crypto.SimCrypto, fn() => {
    let mac = P6cStd.Crypto.hmac_sha256(key: key, data: P6cCore.Bytes.from_array(data: data)).await
    P6cCore.Bytes.to_hex(b: mac)
  })

pub export fn crypto_hs256_sign_and_verify(
  secret: Secret(P6cCore.Bytes.Bytes),
  payload_json: Text,
  expected_iss: Text,
  expected_aud: Text,
) -> P6cStd.Crypto.JwtClaims uses { Async } fails P6cStd.Crypto.CryptoError =
  with_layer(P6cStd.Clock.SimClock, fn() => {
    with_layer(P6cStd.Crypto.SimCrypto, fn() => {
      let tok = P6cStd.Crypto.sign_jwt_hs256(secret: secret, payload_json: payload_json).await?
      P6cStd.Crypto.verify_jwt_hs256(
        token: tok,
        secret: secret,
        opts: P6cStd.Crypto.JwtVerifyOptions {
          allowed_algs: [P6cStd.Crypto.JwtAlg.HS256],
          expected_iss: expected_iss,
          expected_aud: expected_aud,
          clock_skew_seconds: 0,
        },
      ).await?
    })
  })

pub export fn crypto_verify_hs256(
  token: Text,
  secret: Secret(P6cCore.Bytes.Bytes),
  allow_hs: Bool,
  allow_rs: Bool,
  expected_iss: Text,
  expected_aud: Text,
) -> P6cStd.Crypto.JwtClaims uses { Async } fails P6cStd.Crypto.CryptoError =
  with_layer(P6cStd.Clock.SimClock, fn() => {
    with_layer(P6cStd.Crypto.SimCrypto, fn() => {
      let algs = if allow_hs && allow_rs {
        [P6cStd.Crypto.JwtAlg.HS256, P6cStd.Crypto.JwtAlg.RS256]
      } else if allow_hs {
        [P6cStd.Crypto.JwtAlg.HS256]
      } else if allow_rs {
        [P6cStd.Crypto.JwtAlg.RS256]
      } else {
        []
      }
      P6cStd.Crypto.verify_jwt_hs256(
        token: token,
        secret: secret,
        opts: P6cStd.Crypto.JwtVerifyOptions {
          allowed_algs: algs,
          expected_iss: expected_iss,
          expected_aud: expected_aud,
          clock_skew_seconds: 0,
        },
      ).await?
    })
  })

pub export fn crypto_verify_rs256(
  token: Text,
  jwk_json: Text,
  allow_hs: Bool,
  allow_rs: Bool,
  expected_iss: Text,
  expected_aud: Text,
) -> P6cStd.Crypto.JwtClaims uses { Async } fails P6cStd.Crypto.CryptoError =
  with_layer(P6cStd.Clock.SimClock, fn() => {
    with_layer(P6cStd.Crypto.SimCrypto, fn() => {
      let algs = if allow_hs && allow_rs {
        [P6cStd.Crypto.JwtAlg.HS256, P6cStd.Crypto.JwtAlg.RS256]
      } else if allow_rs {
        [P6cStd.Crypto.JwtAlg.RS256]
      } else if allow_hs {
        [P6cStd.Crypto.JwtAlg.HS256]
      } else {
        []
      }
      P6cStd.Crypto.verify_jwt_rs256(
        token: token,
        public_jwk_json: jwk_json,
        opts: P6cStd.Crypto.JwtVerifyOptions {
          allowed_algs: algs,
          expected_iss: expected_iss,
          expected_aud: expected_aud,
          clock_skew_seconds: 0,
        },
      ).await?
    })
  })

pub export fn crypto_verify_jwks(
  token: Text,
  cache_ttl_ms: Int,
  expected_iss: Text,
  expected_aud: Text,
) -> P6cStd.Crypto.JwtClaims uses { Async } fails P6cStd.Crypto.CryptoError =
  with_layer(P6cStd.Clock.SimClock, fn() => {
    with_layer(P6cStd.Crypto.SimCrypto, fn() => {
      P6cStd.Crypto.verify_jwt_jwks(
        token: token,
        jwks_url: Url.parse_literal("https://issuer.taut.test/.well-known/jwks.json"),
        cache_ttl_ms: cache_ttl_ms,
        opts: P6cStd.Crypto.JwtVerifyOptions {
          allowed_algs: [P6cStd.Crypto.JwtAlg.RS256],
          expected_iss: expected_iss,
          expected_aud: expected_aud,
          clock_skew_seconds: 0,
        },
      ).await?
    })
  })
`,
    );

    const chk = runBin(bin, ["--std-dir", pinStd, "check", "--json", proj]);
    check(chk.status === 0, `§3 full service harness check failed: ${chk.stdout}\n${chk.stderr}`);
    const bld = runBin(bin, ["--std-dir", pinStd, "build", "--js", "--no-cache", proj, "--out", outDir]);
    check(bld.status === 0, `§3 full service harness build failed: ${bld.stdout}\n${bld.stderr}`);
    assert(bld.status === 0, "Cannot continue without successful JS build");

    cpSync(join(STD_DIR, "runtime/_taut_services.mjs"), join(outDir, "_taut_services.mjs"));
    cpSync(join(STD_DIR, "runtime/_taut_bytes.mjs"), join(outDir, "_taut_bytes.mjs"));

    const mod = await import(pathToFileURL(join(outDir, "App.ServicesHarness.mjs")).href);
    const svc = await import(pathToFileURL(join(outDir, "_taut_services.mjs")).href);
    const simRt = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_sim.mjs")).href);
    const internalHarness = await import(pathToFileURL(join(outDir, "_internal/App.ServicesHarness.mjs")).href);

    // -------------------------------------------------------------------------
    // §3. Pure `Core.Time` & `Core.Bytes` Runtime Parity
    // -------------------------------------------------------------------------
    {
      const isoCases: Array<[number, string]> = [
        [0, "1970-01-01T00:00:00.000Z"],
        [-1, "1969-12-31T23:59:59.999Z"],
        [951827696789, "2000-02-29T12:34:56.789Z"],
        [1709251199000, "2024-02-29T23:59:59.000Z"],
        [1700000000123, "2023-11-14T22:13:20.123Z"],
        [-62167219200000, "0000-01-01T00:00:00.000Z"],
        [253402300799999, "9999-12-31T23:59:59.999Z"],
      ];
      for (const [ms, expectedIso] of isoCases) {
        const f = mod.time_format(ms);
        check(f.ok && f.value === expectedIso, `§3 format_iso_utc(${ms}) expected ${expectedIso}, got ${JSON.stringify(f)}`);
        const p = mod.time_parse(expectedIso);
        check(p.ok && p.value === ms, `§3 parse_iso_utc(${expectedIso}) expected ${ms}, got ${JSON.stringify(p)}`);
      }
      // 20-char ISO without fractional ms
      const pNoMs = mod.time_parse("2026-04-15T08:09:10Z");
      check(pNoMs.ok && pNoMs.value === Date.parse("2026-04-15T08:09:10Z"), `§3 20-char ISO parse mismatch: ${JSON.stringify(pNoMs)}`);
      // Invalid ISO rejections
      for (const badIso of [
        "1900-02-29T00:00:00.000Z", // century non-leap
        "2023-02-29T00:00:00.000Z", // non-leap
        "2026-13-01T00:00:00.000Z", // month 13
        "2026-04-31T00:00:00.000Z", // April 31
        "2026-04-15T24:00:00.000Z", // hour 24
        "2026-04-15T08:09:10+02:00", // non-UTC offset
        "2026-04-15 08:09:10Z", // space instead of T
        "not-a-timestamp",
      ]) {
        const r = mod.time_parse(badIso);
        check(!r.ok, `§3 parse_iso_utc must reject '${badIso}', got ${JSON.stringify(r)}`);
      }

      // Duration & Instant arithmetic
      const arith = mod.time_arith(1700000000000);
      const expectedT1 = 1700000000000 + 3600000 + 120000 + 3000 + 45;
      check(
        arith.ok && arith.value[0] === expectedT1 && arith.value[1] === expectedT1 - 3000 && arith.value[2] === 450,
        `§3 time_arith mismatch: ${JSON.stringify(arith)}`,
      );

      // Core.Bytes
      check(mod.bytes_empty_len().value === 0, "§3 Core.Bytes.empty len == 0");
      check(mod.bytes_eq_ct([1, 2, 3], [1, 2, 3]).value === true, "§3 equal_constant_time equal");
      check(mod.bytes_eq_ct([1, 2, 3], [9, 2, 3]).value === false, "§3 equal_constant_time diff first");
      check(mod.bytes_eq_ct([1, 2, 3], [1, 2, 9]).value === false, "§3 equal_constant_time diff last");
      check(mod.bytes_eq_ct([1, 2, 3], [1, 2]).value === false, "§3 equal_constant_time diff len");

      check(mod.bytes_to_hex([0x00, 0x0f, 0xde, 0xad, 0xbe, 0xef]).value === "000fdeadbeef", "§3 to_hex");
      const fh = mod.bytes_from_hex("000FdeadBEEF");
      check(fh.ok && JSON.stringify(fh.value) === "[0,15,222,173,190,239]", `§3 from_hex: ${JSON.stringify(fh)}`);
      check(!mod.bytes_from_hex("abc").ok, "§3 from_hex rejects odd length");
      check(!mod.bytes_from_hex("zz").ok, "§3 from_hex rejects non-hex");

      // RFC 4648 base64url vectors
      const b64Cases: Array<[number[], string]> = [
        [[], ""],
        [[102], "Zg"], // "f"
        [[102, 111], "Zm8"], // "fo"
        [[102, 111, 111], "Zm9v"], // "foo"
        [[102, 111, 111, 98], "Zm9vYg"], // "foob"
        [[102, 111, 111, 98, 97], "Zm9vYmE"], // "fooba"
        [[102, 111, 111, 98, 97, 114], "Zm9vYmFy"], // "foobar"
        [[0xfb, 0xff, 0xfe], "-__-"], // exercises '-' and '_'
      ];
      for (const [arr, expected] of b64Cases) {
        const enc = mod.bytes_to_b64url(arr);
        check(enc.ok && enc.value === expected, `§3 to_base64url(${JSON.stringify(arr)}) expected ${expected}, got ${JSON.stringify(enc)}`);
        const dec = mod.bytes_from_b64url(expected);
        check(dec.ok && JSON.stringify(dec.value) === JSON.stringify(arr), `§3 from_base64url(${expected}) got ${JSON.stringify(dec)}`);
      }
      for (const badB64 of ["Zg==", "a", "Zm9+", "Zm9/", "Zh"]) {
        // "Zh" has non-zero trailing bits (0x61 = 0b01100001 -> low 4 bits != 0)!
        check(!mod.bytes_from_b64url(badB64).ok, `§3 from_base64url must reject '${badB64}'`);
      }

      console.log(`  [§3] Pure Core.Time ISO-8601 UTC & Core.Bytes hex/base64url/ct-eq (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. Determinism & Virtual Clock (`SimClock`, `SimRandom`, `SimLog`, `SimTrace` + `Scope.spawn`)
    // -------------------------------------------------------------------------
    {
      // 4a. SimClock bound to `_taut_sim.mjs` virtual `S.t` clock
      let simTimes: number[] = [];
      const simRes = await simRt.runSimulation(
        async (ctx: unknown) => {
          const unbind = svc.bindSimContext(ctx);
          try {
            simTimes = await internalHarness._fn$App_DServicesHarness$sim_clock_with_sleep$raw(ctx);
            return simTimes.length === 3 && simTimes[0] === 0 && simTimes[1] === 150 && simTimes[2] === 400;
          } finally {
            unbind();
          }
        },
        { seed: 7, maxSchedules: 4 },
      );
      check(simRes.ok, `§4a SimClock bound to virtual S.t failed: ${JSON.stringify(simRes)} times=${JSON.stringify(simTimes)}`);

      // 4b. Identical seed produces byte-identical UUIDs, random ints, logs, and trace/span IDs!
      const runDeterministicSnapshot = async (seed: number) => {
        svc.resetAllSimServices({ seed, startMs: 1710000000000 });
        const clk = mod.sim_clock_read();
        const rnd = mod.sim_random_bundle();
        mod.sim_log_scenario();
        const logs = svc.getSimLogs();
        const traceOut = await mod.sim_trace_spawn_scenario();
        const spans = svc.getSimSpans();
        return { clk, rnd, logs, traceOut, spans };
      };

      const runA = await runDeterministicSnapshot(1337);
      const runB = await runDeterministicSnapshot(1337);
      const runC = await runDeterministicSnapshot(9999);

      check(JSON.stringify(runA.rnd) === JSON.stringify(runB.rnd), "§4b identical seed must yield byte-identical Random bytes, ints, UUID v4/v7");
      check(JSON.stringify(runA.logs) === JSON.stringify(runB.logs), "§4b identical seed must yield byte-identical SimLog output");
      check(JSON.stringify(runA.traceOut) === JSON.stringify(runB.traceOut), "§4b identical seed must yield byte-identical Traceparent output");
      check(
        JSON.stringify(runA.spans.map((s: any) => ({ ...s, tracerId: 0 }))) ===
          JSON.stringify(runB.spans.map((s: any) => ({ ...s, tracerId: 0 }))),
        "§4b identical seed must yield byte-identical SimTrace spans",
      );
      check(JSON.stringify(runA.rnd) !== JSON.stringify(runC.rnd), "§4b different seed must produce different Random output");

      // RFC 9562 UUID v4 & v7 format validation
      const [, u4, u7, r1, r2, r3] = runA.rnd.value;
      check(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(u4), `§4b invalid UUID v4: ${u4}`);
      check(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(u7), `§4b invalid UUID v7: ${u7}`);
      check(r1 >= 1 && r1 <= 1000 && r2 >= -50 && r2 <= 50 && r3 === 7, `§4b int_range bounds failed: ${r1}, ${r2}, ${r3}`);
      check(!mod.sim_random_bad_range().ok, "§4b int_range(10, 5) must fail with InvalidRange");

      // UUID v7 monotonic time ordering when SimClock advances
      svc.resetAllSimServices({ seed: 11, startMs: 1710000000000 });
      const u7Earlier = mod.sim_random_bundle().value[2];
      svc.advanceSimClock(5000);
      const u7Later = mod.sim_random_bundle().value[2];
      check(u7Earlier < u7Later, `§4b UUID v7 must be monotonically time-ordered: ${u7Earlier} vs ${u7Later}`);

      // Verify Trace.with_span `_ctx` propagation across `Scope.spawn`!
      check(runA.traceOut.ok, `§4c trace spawn scenario failed: ${JSON.stringify(runA.traceOut)}`);
      const [outerBookends, child1Tp, child2Tp] = runA.traceOut.value;
      check(outerBookends === "none|none", `§4c outer traceparent must restore cleanly after with_span: ${outerBookends}`);
      const tpRe = /^00-([0-9a-f]{32})-([0-9a-f]{16})-01$/;
      const m1 = child1Tp.match(tpRe);
      const m2 = child2Tp.match(tpRe);
      check(m1 !== null && m2 !== null, `§4c child traceparents must be valid W3C traceparent: ${child1Tp}, ${child2Tp}`);
      check(m1 && m2 && m1[1] === m2[1], `§4c spawned sibling fibers must inherit identical parent traceId: ${child1Tp} vs ${child2Tp}`);
      check(m1 && m2 && m1[2] !== m2[2], `§4c nested child span in fiber 1 must have distinct spanId from parent span in fiber 2`);
      const rootSpan = runA.spans.find((s: any) => s.name === "http.request");
      const dbSpan = runA.spans.find((s: any) => s.name === "db.query");
      check(
        rootSpan && dbSpan && dbSpan.traceId === rootSpan.traceId && dbSpan.parentSpanId === rootSpan.spanId && rootSpan.status === "Ok" && dbSpan.status === "Ok",
        `§4c db.query span must link parentSpanId to http.request: ${JSON.stringify(runA.spans)}`,
      );

      // Verify failing `with_span` body closes span via `Scope.on_exit` with Error status
      svc.resetSimTraces(55);
      const failSpanRes = mod.sim_trace_fail_closes_span();
      check(!failSpanRes.ok, "§4c failing with_span must propagate BizError");
      const failSpans = svc.getSimSpans();
      check(
        failSpans.length === 1 && failSpans[0].name === "failing.op" && failSpans[0].closed === true && String(failSpans[0].status).startsWith("Error"),
        `§4c Scope.on_exit must close failed span with Error status: ${JSON.stringify(failSpans)}`,
      );

      // Production LiveClock & LiveRandom sanity
      const lc = mod.live_clock_read();
      check(lc.ok && lc.value[0] > 1700000000000 && lc.value[1] >= 0, `§4d LiveClock sanity failed: ${JSON.stringify(lc)}`);
      const lr1 = mod.live_random_sample();
      const lr2 = mod.live_random_sample();
      check(lr1.ok && lr2.ok && lr1.value[0] !== lr2.value[0] && lr1.value[0].length === 64, "§4d LiveRandom CSPRNG must produce distinct 32-byte samples");

      console.log(`  [§4] Determinism, SimClock S.t binding, UUID v4/v7 & Trace Scope.spawn propagation (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §5. Secret Canary Audit (`Secret("CANARY_999")` — Compile-Time & Runtime)
    // -------------------------------------------------------------------------
    {
      // 5a. Compile-time rejection: Secret cannot enter LogField, TraceAttr, MetricLabel, or wire Schema!
      const negCases: Array<[string, string]> = [
        [
          "secret_in_logfield",
          `module App.NegLog
realm server
import P6cStd.Log
pub fn bad(s: Secret(Text)) -> Unit uses { P6cStd.Log.Log } =
  P6cStd.Log.Log.info(message: "hi", fields: [P6cStd.Log.LogField.Str("tok", s)])
`,
        ],
        [
          "secret_in_traceattr",
          `module App.NegTrace
realm server
import P6cStd.Trace
pub fn bad(s: Secret(Text)) -> P6cStd.Trace.SpanHandle uses { P6cStd.Trace.Trace } =
  P6cStd.Trace.Trace.start_span(name: "op", attrs: [P6cStd.Trace.TraceAttr.Str("tok", s)])
`,
        ],
        [
          "secret_in_metriclabel",
          `module App.NegMetric
realm server
import P6cStd.Metrics
pub fn bad(s: Secret(Text)) -> P6cStd.Metrics.MetricLabel =
  P6cStd.Metrics.label(key: "tok", value: s)
`,
        ],
        [
          "secret_in_wire_schema",
          `module App.NegWire
realm server
pub struct BadWire {
  tok: Secret(Text),
}
pub fn bad() -> Schema(BadWire) = BadWire.schema
`,
        ],
        [
          "config_schema_in_json_decode",
          `module App.NegCfgJson
realm server
pub struct Cfg {
  tok: Secret(Text),
}
pub fn bad(raw: Text) -> Cfg = Json.decode_string(Cfg.config_schema, raw)
`,
        ],
      ];

      for (const [label, src] of negCases) {
        const negProj = mkTmp(`taut_p6c_neg_${label}_`);
        stageServiceStdlibInProject(negProj);
        const modMatch = src.match(/^module App\.(\w+)/m);
        writeProjFile(negProj, `src/App/${modMatch![1]}.tt`, src);
        const r = runBin(bin, ["--std-dir", pinStd, "check", "--json", negProj]);
        check(r.status !== 0, `§5a ${label} MUST be rejected at compile time! stdout=${r.stdout}`);
      }

      // 5b. Runtime Secret Canary Audit across Std.Config (error accumulation + redaction!), Log, Trace, Metrics
      const CANARY = "CANARY_999";

      // Valid config with Secret("CANARY_999") loads cleanly and preserves secret internally
      svc.resetAllSimServices({
        seed: 1,
        config: { host: "db.internal", port: 5432, debug_mode: false, api_key: CANARY },
      });
      const okLen = mod.sim_config_secret_len();
      check(okLen.ok && okLen.value === CANARY.length, `§5b valid Config load must expose exact secret length: ${JSON.stringify(okLen)}`);

      // Facade egress on `sim_config_load_or_fail` MUST redact Secret field to "[REDACTED]"!
      const okExported = mod.sim_config_load_or_fail();
      check(
        okExported.ok && okExported.value.api_key === "[REDACTED]" && !JSON.stringify(okExported).includes(CANARY),
        `§5b exported config facade must redact Secret field: ${JSON.stringify(okExported)}`,
      );

      // Invalid config with MULTIPLE errors (missing host + wrong port type + missing api_key)
      // must accumulate ALL errors and redact secret field with `Secret(<redacted>)`!
      svc.setSimConfig({ port: "not-a-number", debug_mode: "nope" });
      const errMulti = mod.sim_config_load_or_fail();
      const errMultiStr = JSON.stringify(errMulti);
      check(!errMulti.ok, `§5b invalid config must fail: ${errMultiStr}`);
      check(errMultiStr.includes("ValidationFailed"), `§5b expected ValidationFailed: ${errMultiStr}`);
      check(errMultiStr.includes("Secret(<redacted>)"), `§5b secret error must redact to Secret(<redacted>): ${errMultiStr}`);
      const rawDetails = errMulti.error?.details;
      const detailsArr = (Array.isArray(rawDetails) && Array.isArray(rawDetails[0]) ? rawDetails[0] : rawDetails ?? []) as Array<{ path: string; message: string }>;
      check(detailsArr.length >= 4, `§5b Config.load must accumulate ALL missing/invalid errors (got ${detailsArr.length}): ${errMultiStr}`);

      // Invalid config where api_key HAS the canary "CANARY_999" (e.g. wrong type or sibling fields fail)
      svc.setSimConfig({ host: 123, port: "bad", debug_mode: true, api_key: CANARY });
      const errWithCanary = mod.sim_config_load_or_fail();
      const errWithCanaryStr = JSON.stringify(errWithCanary);
      check(!errWithCanary.ok && !errWithCanaryStr.includes(CANARY), `§5b CANARY_999 leaked in ConfigError: ${errWithCanaryStr}`);

      // Verify CANARY_999 never appears in any log line, trace span, or metric dump
      const allTelemetryDump = JSON.stringify({
        logs: svc.getSimLogs(),
        spans: svc.getSimSpans(),
        metrics: svc.getSimMetrics(),
      });
      check(!allTelemetryDump.includes(CANARY), "§5b CANARY_999 must NEVER appear in logs, trace spans, or metrics");

      console.log(`  [§5] Secret canary audit (5 compile-time rejections + Config redaction/accumulation, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §6. Crypto & JWT RFC Vectors + Security Negatives + Cached JWKS Rotation
    // -------------------------------------------------------------------------
    {
      // 6a. NIST FIPS 180-4 SHA-256 test vectors
      const shaEmpty = await mod.crypto_sha256_hex([]);
      check(
        shaEmpty.ok && shaEmpty.value === "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        `§6a SHA-256("") mismatch: ${JSON.stringify(shaEmpty)}`,
      );
      const shaAbc = await mod.crypto_sha256_hex(Array.from(new TextEncoder().encode("abc")));
      check(
        shaAbc.ok && shaAbc.value === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        `§6a SHA-256("abc") mismatch: ${JSON.stringify(shaAbc)}`,
      );
      const shaLong = await mod.crypto_sha256_hex(
        Array.from(new TextEncoder().encode("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")),
      );
      check(
        shaLong.ok && shaLong.value === "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
        `§6a SHA-256(448-bit) mismatch: ${JSON.stringify(shaLong)}`,
      );

      // 6b. RFC 4231 HMAC-SHA256 test vectors (Cases 1, 2, 3)
      const hmac1 = await mod.crypto_hmac_hex(
        repeatByteObj(0x0b, 20),
        Array.from(new TextEncoder().encode("Hi There")),
      );
      check(
        hmac1.ok && hmac1.value === "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
        `§6b RFC 4231 Case 1 mismatch: ${JSON.stringify(hmac1)}`,
      );
      const hmac2 = await mod.crypto_hmac_hex(
        utf8BytesObj("Jefe"),
        Array.from(new TextEncoder().encode("what do ya want for nothing?")),
      );
      check(
        hmac2.ok && hmac2.value === "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
        `§6b RFC 4231 Case 2 mismatch: ${JSON.stringify(hmac2)}`,
      );
      const hmac3 = await mod.crypto_hmac_hex(
        repeatByteObj(0xaa, 20),
        Array.from({ length: 50 }, () => 0xdd),
      );
      check(
        hmac3.ok && hmac3.value === "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe",
        `§6b RFC 4231 Case 3 mismatch: ${JSON.stringify(hmac3)}`,
      );

      // 6c. JWT HS256 round-trip & security negatives
      const NOW_MS = 1710000000000; // 1710000000 sec
      const NOW_SEC = 1710000000;
      svc.resetAllSimServices({ seed: 1, startMs: NOW_MS });
      const hsSecret = utf8BytesObj("taut-hs256-super-secret-256bit-key!");
      const validPayload = JSON.stringify({
        sub: "user-42",
        iss: "https://auth.taut.test",
        aud: ["taut-api", "taut-web"],
        nbf: NOW_SEC - 60,
        exp: NOW_SEC + 3600,
        iat: NOW_SEC - 60,
        jti: "jwt-1",
      });
      const hsRound = await mod.crypto_hs256_sign_and_verify(
        hsSecret,
        validPayload,
        "https://auth.taut.test",
        "taut-api",
      );
      check(
        hsRound.ok && hsRound.value.sub === "user-42" && hsRound.value.iss === "https://auth.taut.test",
        `§6c HS256 round-trip failed: ${JSON.stringify(hsRound)}`,
      );

      // Valid HS256 token for negative checks
      const validHsTok = await svc.signJwtHs256("taut-hs256-super-secret-256bit-key!", {
        sub: "user-42",
        iss: "https://auth.taut.test",
        aud: "taut-api",
        nbf: NOW_SEC - 10,
        exp: NOW_SEC + 300,
      });

      // Security negative: alg: none (lowercase, mixed, uppercase, empty sig, fake sig)
      for (const noneAlg of ["none", "None", "NONE"]) {
        const algNoneTok = `${b64urlJson({ alg: noneAlg, typ: "JWT" })}.${b64urlJson({
          sub: "admin",
          iss: "https://auth.taut.test",
          aud: "taut-api",
          exp: NOW_SEC + 300,
        })}.`;
        const rNone1 = await mod.crypto_verify_hs256(algNoneTok, hsSecret, true, false, "https://auth.taut.test", "taut-api");
        check(!rNone1.ok, `§6c alg:${noneAlg} empty sig MUST be rejected`);

        const algNoneFakeSig = `${b64urlJson({ alg: noneAlg, typ: "JWT" })}.${b64urlJson({
          sub: "admin",
          iss: "https://auth.taut.test",
          aud: "taut-api",
          exp: NOW_SEC + 300,
        })}.AAAA`;
        const rNone2 = await mod.crypto_verify_hs256(algNoneFakeSig, hsSecret, true, false, "https://auth.taut.test", "taut-api");
        check(
          !rNone2.ok && String(rNone2.error?.kind).includes("AlgorithmNotAllowed"),
          `§6c alg:${noneAlg} MUST fail with AlgorithmNotAllowed, got ${JSON.stringify(rNone2)}`,
        );
      }

      // Security negative: empty allow-list
      const rEmptyAllow = await mod.crypto_verify_hs256(validHsTok, hsSecret, false, false, "https://auth.taut.test", "taut-api");
      check(
        !rEmptyAllow.ok && String(rEmptyAllow.error?.kind).includes("AlgorithmNotAllowed"),
        `§6c empty allowed_algs MUST fail with AlgorithmNotAllowed: ${JSON.stringify(rEmptyAllow)}`,
      );

      // Security negative: duplicate JSON key in JWT header `{"alg":"HS256","alg":"none"}`
      const dupHdr = Buffer.from('{"alg":"HS256","alg":"none"}', "utf8").toString("base64url");
      const dupTok = `${dupHdr}.${b64urlJson({ sub: "x", exp: NOW_SEC + 300 })}.AAAA`;
      const rDup = await mod.crypto_verify_hs256(dupTok, hsSecret, true, false, "", "");
      check(!rDup.ok && String(rDup.error?.kind).includes("InvalidToken"), `§6c duplicate header key MUST fail: ${JSON.stringify(rDup)}`);

      // Security negative: expired `exp` (advance SimClock past exp!)
      svc.setSimClock((NOW_SEC + 301) * 1000);
      const rExp = await mod.crypto_verify_hs256(validHsTok, hsSecret, true, false, "https://auth.taut.test", "taut-api");
      check(
        !rExp.ok && String(rExp.error?.kind).includes("TokenExpired"),
        `§6c expired token MUST fail with TokenExpired: ${JSON.stringify(rExp)}`,
      );

      // Security negative: future `nbf` (set SimClock before nbf!)
      svc.setSimClock((NOW_SEC - 100) * 1000);
      const rNbf = await mod.crypto_verify_hs256(validHsTok, hsSecret, true, false, "https://auth.taut.test", "taut-api");
      check(
        !rNbf.ok && String(rNbf.error?.kind).includes("TokenNotYetValid"),
        `§6c future nbf MUST fail with TokenNotYetValid: ${JSON.stringify(rNbf)}`,
      );

      // Reset clock to valid window for aud/iss/tamper checks
      svc.setSimClock(NOW_MS);
      const rBadAud = await mod.crypto_verify_hs256(validHsTok, hsSecret, true, false, "https://auth.taut.test", "wrong-aud");
      check(!rBadAud.ok && String(rBadAud.error?.kind).includes("InvalidAudience"), `§6c wrong aud MUST fail: ${JSON.stringify(rBadAud)}`);

      const rBadIss = await mod.crypto_verify_hs256(validHsTok, hsSecret, true, false, "https://evil.test", "taut-api");
      check(!rBadIss.ok && String(rBadIss.error?.kind).includes("InvalidIssuer"), `§6c wrong iss MUST fail: ${JSON.stringify(rBadIss)}`);

      // Tampered signature byte
      const tokParts = validHsTok.split(".");
      const lastCh = tokParts[2][0] === "A" ? "B" : "A";
      const tamperedSigTok = `${tokParts[0]}.${tokParts[1]}.${lastCh}${tokParts[2].slice(1)}`;
      const rTamper = await mod.crypto_verify_hs256(tamperedSigTok, hsSecret, true, false, "https://auth.taut.test", "taut-api");
      check(!rTamper.ok && String(rTamper.error?.kind).includes("InvalidSignature"), `§6c tampered sig MUST fail: ${JSON.stringify(rTamper)}`);

      // 6d. RS256 round-trip, RS256/HS256 algorithm confusion rejection, and Cached JWKS key rotation!
      const kp1 = await svc.generateRsaKeyPair("kid-2026-01");
      const kp2 = await svc.generateRsaKeyPair("kid-2026-02");

      const rsTok1 = await svc.signJwtRs256(
        kp1.privateKey,
        { sub: "alice", iss: "https://issuer.taut.test", aud: "workshop", nbf: NOW_SEC - 10, exp: NOW_SEC + 600 },
        kp1.kid,
      );
      const rsOk = await mod.crypto_verify_rs256(
        rsTok1,
        kp1.publicJwkJson,
        false,
        true,
        "https://issuer.taut.test",
        "workshop",
      );
      check(rsOk.ok && rsOk.value.sub === "alice", `§6d RS256 JWK verification failed: ${JSON.stringify(rsOk)}`);

      // RS256/HS256 Algorithm Confusion #1: verify RS256 token with allowed_algs=[HS256]
      const rConf1 = await mod.crypto_verify_rs256(
        rsTok1,
        kp1.publicJwkJson,
        true,
        false,
        "https://issuer.taut.test",
        "workshop",
      );
      check(
        !rConf1.ok && String(rConf1.error?.kind).includes("AlgorithmNotAllowed"),
        `§6d RS256 token with HS256-only allow-list MUST fail AlgorithmNotAllowed: ${JSON.stringify(rConf1)}`,
      );

      // RS256/HS256 Algorithm Confusion #2: attacker signs HS256 token using RSA public JWK as HMAC secret!
      const forgedHsWithPubKey = await svc.signJwtHs256(kp1.publicJwkJson, {
        sub: "attacker",
        iss: "https://issuer.taut.test",
        aud: "workshop",
        exp: NOW_SEC + 600,
      });
      const rConf2 = await mod.crypto_verify_rs256(
        forgedHsWithPubKey,
        kp1.publicJwkJson,
        true,
        true,
        "https://issuer.taut.test",
        "workshop",
      );
      check(
        !rConf2.ok && String(rConf2.error?.kind).includes("AlgorithmNotAllowed"),
        `§6d HS256-forged token passed to RS256 verifier MUST fail AlgorithmNotAllowed: ${JSON.stringify(rConf2)}`,
      );
      const rConf3 = await mod.crypto_verify_hs256(
        forgedHsWithPubKey,
        utf8BytesObj(kp1.publicJwkJson),
        true,
        false,
        "https://issuer.taut.test",
        "workshop",
      );
      check(
        !rConf3.ok && String(rConf3.error?.kind).includes("AlgorithmNotAllowed"),
        `§6d RSA public JWK passed as HS256 secret MUST fail AlgorithmNotAllowed: ${JSON.stringify(rConf3)}`,
      );

      // Cached JWKS lookup & automatic key rotation refetch!
      svc.clearJwksCache();
      svc.setSimJwks("https://issuer.taut.test/.well-known/jwks.json", { keys: [kp1.publicJwk] });
      const jwksOk1 = await mod.crypto_verify_jwks(rsTok1, 60000, "https://issuer.taut.test", "workshop");
      check(jwksOk1.ok && jwksOk1.value.sub === "alice", `§6d JWKS initial verify failed: ${JSON.stringify(jwksOk1)}`);
      check(svc.getJwksFetchCount() === 1, `§6d JWKS fetch count expected 1, got ${svc.getJwksFetchCount()}`);

      // Second verify within TTL must hit cache (fetchCount stays 1!)
      svc.advanceSimClock(5000);
      const jwksOk2 = await mod.crypto_verify_jwks(rsTok1, 60000, "https://issuer.taut.test", "workshop");
      check(jwksOk2.ok && svc.getJwksFetchCount() === 1, `§6d JWKS cache hit expected fetchCount=1, got ${svc.getJwksFetchCount()}`);

      // Rotate JWKS to kp2; token signed with kp2 triggers automatic cache-miss refetch (fetchCount -> 2) and succeeds!
      svc.setSimJwks("https://issuer.taut.test/.well-known/jwks.json", { keys: [kp2.publicJwk] });
      const rsTok2 = await svc.signJwtRs256(
        kp2.privateKey,
        { sub: "bob", iss: "https://issuer.taut.test", aud: "workshop", nbf: NOW_SEC - 10, exp: NOW_SEC + 600 },
        kp2.kid,
      );
      const jwksRot = await mod.crypto_verify_jwks(rsTok2, 60000, "https://issuer.taut.test", "workshop");
      check(
        jwksRot.ok && jwksRot.value.sub === "bob" && svc.getJwksFetchCount() === 2,
        `§6d JWKS key rotation must refetch and verify kp2: res=${JSON.stringify(jwksRot)} fetches=${svc.getJwksFetchCount()}`,
      );

      // Unknown kid after refetch fails cleanly with KeyNotFound
      const rsUnknownKid = await svc.signJwtRs256(
        kp2.privateKey,
        { sub: "ghost", iss: "https://issuer.taut.test", aud: "workshop", exp: NOW_SEC + 600 },
        "kid-does-not-exist",
      );
      const jwksMissing = await mod.crypto_verify_jwks(rsUnknownKid, 60000, "https://issuer.taut.test", "workshop");
      check(
        !jwksMissing.ok && String(jwksMissing.error?.kind).includes("KeyNotFound"),
        `§6d unknown kid must fail KeyNotFound: ${JSON.stringify(jwksMissing)}`,
      );

      console.log(`  [§6] Crypto SHA-256, RFC 4231 HMAC, JWT HS256/RS256 negatives & JWKS rotation (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §7. `Std.Metrics` Bounded Cardinality & OTLP Drop-on-Full Resilience
    // -------------------------------------------------------------------------
    {
      // 7a. Bounded label cardinality (maxCardinality = 3) + bounded queue drop-on-full (maxBufferSize = 5)
      svc.resetSimMetrics({ maxCardinality: 3, maxBufferSize: 5 });
      for (let i = 0; i < 10; i++) {
        svc.sim_metrics_counter_inc("user_events", 1, [{ key: "user_id", value: `u-${i}` }]);
      }
      const mSnap = svc.getSimMetrics();
      check(
        mSnap.stats.cardinality_overflow_count === 7,
        `§7a expected cardinality_overflow_count=7 (10 distinct - 3 cap), got ${mSnap.stats.cardinality_overflow_count}`,
      );
      check(
        mSnap.counters["user_events|__overflow=true"] === 7,
        `§7a overflow bucket must aggregate 7 events, got ${JSON.stringify(mSnap.counters)}`,
      );
      check(
        mSnap.stats.dropped_count === 5 && mSnap.queueLength === 5,
        `§7a drop-on-full buffer (cap 5) expected dropped_count=5, queueLength=5, got ${JSON.stringify(mSnap)}`,
      );

      // 7b. Failing OTLP exporter increments dropped_count and NEVER fails business requests!
      svc.resetSimMetrics({
        maxCardinality: 16,
        maxBufferSize: 16,
        exporter: () => {
          throw new Error("OTLP collector 503 Service Unavailable");
        },
      });
      const bizRes = mod.sim_metrics_business_op("checkout");
      check(bizRes.ok && bizRes.value === "ORDER_OK", `§7b exporter crash must NEVER fail business request: ${JSON.stringify(bizRes)}`);
      const stAfter = mod.sim_metrics_stats();
      check(
        stAfter.ok && stAfter.value.dropped_count === 3 && stAfter.value.exported_count === 0,
        `§7b failed flush of 3 samples must increment dropped_count=3: ${JSON.stringify(stAfter)}`,
      );

      console.log(`  [§7] Metrics bounded cardinality & OTLP drop-on-full resilience (${engine}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\n=== Phase 6C Services Suite (${engine}): ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
