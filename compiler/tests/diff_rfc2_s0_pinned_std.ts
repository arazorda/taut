/**
 * Taut RFC-0002 Stage 0 — Real-Namespace, Pinned-Sidecar Stdlib Integration Suite
 * (`diff_rfc2_s0_pinned_std.ts`, R0-9 Regression Prevention)
 *
 * Strictly verifies REAL user Taut modules against the LIVE pinned sidecar
 * (`--std-dir std`, ZERO `--allow-unpinned-std`, ZERO Git archive tricks,
 * ZERO `P6cStd.*` namespace rewriting):
 *
 *   §0. Live sidecar pin integrity:
 *       - `std/build_manifest.ts --check` passes on active engine (Bun / Node).
 *       - `tautc --std-dir std spec --json` passes without `--allow-unpinned-std`
 *         and matches the live `std/manifest.json` SHA-256.
 *       - Tampering a single byte in a sidecar copy fails closed with
 *         `StdlibIntegrityError` when `--allow-unpinned-std` is omitted.
 *   §1. Real `Core.*` modules (`Core.{Text,Int,Decimal,Option,Outcome,Map,Set,Bytes,Time}`):
 *       - `tautc check` + `tautc build --js --no-cache` + real JS execution on Bun & Node.
 *   §2. Real `Std.*` service modules (`Std.{Clock,Random,Config,Log,Trace,Metrics,Crypto}`):
 *       - `tautc check` + `tautc build --js --no-cache` + real JS execution on Bun & Node
 *         with deterministic `Sim*` layers (`SimClock`, `SimRandom`, `SimConfig`, `SimLog`,
 *         `SimTrace`, `SimMetrics`, `SimCrypto`).
 *   §3. Real `Std.*` concurrency & streaming modules (`Std.{Channel,Stream,PubSub,KeyedFeed}`):
 *       - `tautc check` + `tautc build --js --no-cache` + real async execution on Bun & Node
 *         verifying FIFO channels, lazy stream pipelines, PubSub fanout, and KeyedFeed
 *         0->1 producer start & 1->0 teardown.
 *   §4. Real `Std.{Sql,Http,HttpServer}` modules:
 *       - `tautc check` + `tautc build --js --no-cache` + real JS execution on Bun & Node
 *         verifying real SQLite (`MemoryDb`, migrations, `Sql.transaction`, `Sql.read`/`concat`/
 *         `when`, `Sql.after_commit`), typed `Std.Http` over `SimHttp`, and `Std.HttpServer`
 *         CSRF & SSE framing helpers.
 *   §5. Client-realm isolation (`realm client`) & reserved-namespace guards:
 *       - Positive: `realm client` CAN import, typecheck, compile, and run
 *         `Std.{Clock,Random,Log,Trace,Metrics,Crypto,Channel,Stream,Http}` + `Std.Host.Client`
 *         (+ `Std.Host.ClientHttp`).
 *       - Negative: `realm client` CANNOT import `Std.Sql`, `Std.Config`, `Std.Host.Server`,
 *         `Std.HttpServer`, or `Std.Host.ServerHttp` (fail-closed compile rejection).
 *       - Reserved namespace: user module declaring `module Std.Clock` is rejected with
 *         `ReservedStdNamespace`.
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_s0_pinned_std.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_rfc2_s0_pinned_std.ts --bin <path-to-tautc>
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
const REPO_STD_DIR = resolve(REPO_ROOT, "std");

const ENGINE = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun" : "node";
const tmpDirs: string[] = [];
let checks = 0;

interface CmdResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    }
  }
  if (!bin) {
    for (const candidate of [
      resolve(__dirname, "../tautc"),
      resolve(__dirname, "../taut_driver"),
      "/tmp/tautc-s0-rfc2",
    ]) {
      if (existsSync(candidate)) {
        bin = candidate;
        break;
      }
    }
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Usage: diff_rfc2_s0_pinned_std.ts --bin <path-to-tautc>");
  }
  return bin;
}

const BIN = parseBin();

function check(cond: unknown, msg: string): void {
  checks++;
  if (!cond) {
    throw new Error(`ASSERT FAIL [${checks}] (${ENGINE}): ${msg}`);
  }
}

function mkTmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

function writeProjFile(root: string, rel: string, content: string): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

function runCmd(cmd: string, args: string[], cwd?: string): CmdResult {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    cwd,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/**
 * Invokes `tautc` strictly against the live repo `std/` directory WITHOUT
 * `--allow-unpinned-std`. Throws immediately if any caller ever attempts
 * to pass `--allow-unpinned-std`.
 */
function runTautcPinned(args: string[], cwd?: string): CmdResult {
  if (args.includes("--allow-unpinned-std")) {
    throw new Error("INVARIANT VIOLATION: diff_rfc2_s0_pinned_std.ts must NEVER pass --allow-unpinned-std");
  }
  return runCmd(BIN, ["--std-dir", REPO_STD_DIR, ...args], cwd);
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function unwrapOk(res: any, label: string): any {
  if (res && typeof res === "object" && "ok" in res) {
    check(res.ok === true, `${label}: expected ok=true, got ${JSON.stringify(res)}`);
    return res.value;
  }
  return res;
}

async function importFresh(absPath: string): Promise<any> {
  // Each test section compiles into a fresh mkdtempSync directory, so importing
  // the exact file:// URL (without query-string cache busters) ensures Node & Bun
  // share the exact same ESM runtime module instance as the generated Taut modules.
  return await import(pathToFileURL(absPath).href);
}

// =============================================================================
// §0. Live Sidecar Pin Integrity (Zero `--allow-unpinned-std`)
// =============================================================================
function testSection0PinIntegrity(): void {
  // 0a. `std/build_manifest.ts --check` passes under active engine (Bun / Node)
  const checkManifest = runCmd(process.execPath, [join(REPO_STD_DIR, "build_manifest.ts"), "--check"], REPO_ROOT);
  check(
    checkManifest.status === 0,
    `std/build_manifest.ts --check failed (rc=${checkManifest.status}): ${checkManifest.stdout} ${checkManifest.stderr}`,
  );
  check(checkManifest.stdout.includes("OK"), `expected OK from build_manifest.ts --check, got: ${checkManifest.stdout}`);

  const manifestRaw = JSON.parse(readFileSync(join(REPO_STD_DIR, "manifest.json"), "utf8")) as {
    files: Array<{ path: string; sha256: string; bytes: number }>;
  };
  check(Array.isArray(manifestRaw.files) && manifestRaw.files.length >= 70, `expected >= 70 pinned std files, got ${manifestRaw.files?.length}`);

  // 0b. `tautc --std-dir std spec --json` validates pinned manifest without `--allow-unpinned-std`
  const specRes = runTautcPinned(["spec", "--json"]);
  check(specRes.status === 0, `tautc --std-dir std spec --json failed (rc=${specRes.status}): ${specRes.stderr}`);
  const specObj = JSON.parse(specRes.stdout) as { std_sha256?: string };
  const expectedSha = sha256File(join(REPO_STD_DIR, "manifest.json"));
  check(
    specObj.std_sha256 === expectedSha,
    `tautc pinned std_sha256 (${specObj.std_sha256}) != live std/manifest.json sha256 (${expectedSha})`,
  );

  // 0c. Tampered sidecar copy MUST fail closed with `StdlibIntegrityError`
  const tamperRoot = mkTmp("taut_rfc2_s0_tamper_");
  const tamperStd = join(tamperRoot, "std");
  cpSync(REPO_STD_DIR, tamperStd, { recursive: true });
  const clockPath = join(tamperStd, "Std", "Clock.tt");
  writeFileSync(clockPath, readFileSync(clockPath, "utf8") + "\n-- tampered\n", "utf8");
  const tamperProj = join(tamperRoot, "proj");
  writeProjFile(tamperProj, "taut.toml", `[package]\nname = "tamper_check"\nversion = "0.1.0"\n`);
  writeProjFile(
    tamperProj,
    "src/Main.tt",
    `module Main\nlevel L1\nrealm server\nimport Std.Clock\npub fn t() -> Text uses { Std.Clock.Clock } = Std.Clock.now_iso_utc()\n`,
  );
  const tamperCheck = runCmd(BIN, ["--std-dir", tamperStd, "check", tamperProj]);
  const tamperOut = tamperCheck.stdout + "\n" + tamperCheck.stderr;
  check(tamperCheck.status !== 0, `tampered sidecar unexpectedly passed check: ${tamperOut}`);
  check(
    tamperOut.includes("StdlibIntegrityError") || tamperOut.includes("integrity") || tamperOut.includes("hash"),
    `expected StdlibIntegrityError on tampered sidecar, got: ${tamperOut}`,
  );
}

// =============================================================================
// §1. Real `Core.*` Modules (`Text,Int,Decimal,Option,Outcome,Map,Set,Bytes,Time`)
// =============================================================================
async function testSection1CoreModules(): Promise<void> {
  const proj = mkTmp("taut_rfc2_s0_core_");
  const outDir = join(proj, "dist");
  writeProjFile(proj, "taut.toml", `[package]\nname = "pinned_core"\nversion = "0.1.0"\n`);
  writeProjFile(
    proj,
    "src/CoreCheck.tt",
    `module CoreCheck
level L3
realm shared

import Core.Text
import Core.Int
import Core.Decimal
import Core.Option
import Core.Outcome
import Core.Map
import Core.Set
import Core.Bytes
import Core.Time

pub struct CoreSummary {
  text_len: Int,
  text_upper: Text,
  div_q: Int,
  rem_r: Int,
  dec_total_str: Text,
  opt_val: Int,
  out_val: Int,
  map_size: Int,
  map_hit: Int,
  set_union_size: Int,
  set_inter_size: Int,
  bytes_hex: Text,
  bytes_b64: Text,
  bytes_ct_eq: Bool,
  iso_utc: Text,
}

pub export fn exercise_core() -> CoreSummary = {
  let t_len = Text.scalar_count("taut-s0")
  let t_up = Text.to_upper_ascii("taut")

  let q = Int.div_euclid(lhs: 17, rhs: 5)
  let r = Int.rem_euclid(lhs: 17, rhs: 5)

  let price: Decimal53(2) = 12.35d
  let qty = 3
  let total: Decimal53(2) = Decimal.mul_int(price, qty)
  let total_s = Decimal.to_text(total)

  let o1 = Core.Option.Option.Some(10)
  let o2 = Core.Option.map(o1, f: fn(v) => v * 4)
  let o_val = Core.Option.with_default(o2, default: 0)

  let r1: Outcome(Int, Text) = Ok(21)
  let r2 = Core.Outcome.map(r1, f: fn(v) => v * 2)
  let r_val = Core.Outcome.with_default(r2, default: -1)

  let ka: Text = "alpha"
  let kb: Text = "beta"
  let m0: Core.Map.Map(Text, Int) = Core.Map.empty()
  let m1 = Core.Map.insert(m0, key: ka, value: 100)
  let m2 = Core.Map.insert(m1, key: kb, value: 200)
  let m_hit = Core.Option.with_default(Core.Map.get(m2, key: kb), default: 0)

  let sa: Text = "a"
  let sb: Text = "b"
  let sc: Text = "c"
  let s1 = Core.Set.insert(Core.Set.singleton(sa), value: sb)
  let s2 = Core.Set.insert(Core.Set.singleton(sb), value: sc)
  let s_u = Core.Set.union(s1, other: s2)
  let s_i = Core.Set.intersection(s1, other: s2)

  let b1 = Core.Bytes.from_array(data: [72, 105, 33])
  let hex = Core.Bytes.to_hex(b: b1)
  let b64 = Core.Bytes.to_base64url(b: b1)
  let b_eq = Core.Bytes.equal_constant_time(a: b1, b: Core.Bytes.from_array(data: [72, 105, 33]))

  let t0 = Core.Time.instant_from_ms(epoch_ms: 1700000000000)
  let t1 = Core.Time.add(t: t0, d: Core.Time.seconds(n: 90))
  let iso = Core.Time.format_iso_utc(inst: t1)

  CoreSummary {
    text_len: t_len,
    text_upper: t_up,
    div_q: q,
    rem_r: r,
    dec_total_str: total_s,
    opt_val: o_val,
    out_val: r_val,
    map_size: Core.Map.size(m2),
    map_hit: m_hit,
    set_union_size: Core.Set.size(s_u),
    set_inter_size: Core.Set.size(s_i),
    bytes_hex: hex,
    bytes_b64: b64,
    bytes_ct_eq: b_eq,
    iso_utc: iso,
  }
}
`,
  );

  const chk = runTautcPinned(["check", proj]);
  check(chk.status === 0, `CoreCheck tautc check failed: ${chk.stdout}\n${chk.stderr}`);

  const bld = runTautcPinned(["build", "--js", "--no-cache", "--out", outDir, proj]);
  check(bld.status === 0, `CoreCheck tautc build --js failed: ${bld.stdout}\n${bld.stderr}`);

  const modPath = join(outDir, "CoreCheck.mjs");
  check(existsSync(modPath), `CoreCheck.mjs not emitted at ${modPath}`);
  const mod = await importFresh(modPath);
  const s = unwrapOk(mod.exercise_core(), "CoreCheck.exercise_core");

  check(s.text_len === 7, `expected text_len=7, got ${s.text_len}`);
  check(s.text_upper === "TAUT", `expected text_upper="TAUT", got ${s.text_upper}`);
  check(s.div_q === 3 && s.rem_r === 2, `expected 17/5 -> (3,2), got (${s.div_q},${s.rem_r})`);
  check(s.dec_total_str === "37.05", `expected dec_total_str="37.05", got ${s.dec_total_str}`);
  check(s.opt_val === 40, `expected opt_val=40, got ${s.opt_val}`);
  check(s.out_val === 42, `expected out_val=42, got ${s.out_val}`);
  check(s.map_size === 2 && s.map_hit === 200, `expected map (2,200), got (${s.map_size},${s.map_hit})`);
  check(s.set_union_size === 3 && s.set_inter_size === 1, `expected set (3,1), got (${s.set_union_size},${s.set_inter_size})`);
  check(s.bytes_hex === "486921", `expected bytes_hex="486921", got ${s.bytes_hex}`);
  check(s.bytes_b64 === "SGkh", `expected bytes_b64="SGkh", got ${s.bytes_b64}`);
  check(s.bytes_ct_eq === true, `expected bytes_ct_eq=true, got ${s.bytes_ct_eq}`);
  check(s.iso_utc === "2023-11-14T22:14:50.000Z", `expected iso_utc="2023-11-14T22:14:50.000Z", got ${s.iso_utc}`);
}

// =============================================================================
// §2. Real `Std.*` Service Modules (`Clock,Random,Config,Log,Trace,Metrics,Crypto`)
// =============================================================================
async function testSection2ServiceModules(): Promise<void> {
  const proj = mkTmp("taut_rfc2_s0_services_");
  const outDir = join(proj, "dist");
  writeProjFile(proj, "taut.toml", `[package]\nname = "pinned_services"\nversion = "0.1.0"\n`);
  writeProjFile(
    proj,
    "src/ServiceCheck.tt",
    `module ServiceCheck
level L1
realm server

import Core.Text
import Core.Bytes
import Core.Time
import Std.Clock
import Std.Random
import Std.Config
import Std.Log
import Std.Trace
import Std.Metrics
import Std.Crypto
import Std.Host.Server
import Std.Host.ServerHttp

@derive(ConfigSchema)
pub struct AppCfg {
  port: Int,
  service_name: Text,
  api_key: Secret(Text),
}

pub struct ServiceSummary {
  iso_now: Text,
  rand_n: Int,
  uuid4_len: Int,
  uuid7_len: Int,
  cfg_port: Int,
  cfg_name: Text,
  trace_has_parent: Bool,
  metric_stats_ok: Bool,
  sha256_hex_len: Int,
  jwt_sub: Text,
  ct_eq: Bool,
}

fn inner_work() -> ServiceSummary
  fails { Std.Random.RandomError, Std.Config.ConfigError, Std.Crypto.CryptoError }
  uses { Std.Clock.Clock, Std.Random.Random, Std.Config.Config, Std.Log.Log, Std.Trace.Trace, Std.Metrics.Metrics, Std.Crypto.Crypto, Async }
= {
  let iso = Std.Clock.now_iso_utc()
  let rn = Std.Random.Random.int_range(lo: 10, hi: 20)?
  let u4 = Std.Random.uuid_v4()?
  let u7 = Std.Random.uuid_v7_now()?

  let cfg = Std.Config.load_or_fail(schema: AppCfg.config_schema)?

  Std.Log.Log.info(
    message: "pinned_std_service_check",
    fields: [
      Std.Log.LogField.Str("service", cfg.service_name),
      Std.Log.LogField.Int("port", cfg.port),
    ],
  )

  Std.Metrics.Metrics.counter_inc(
    name: "pinned_std_requests",
    delta: 1,
    labels: [Std.Metrics.label(key: "env", value: "sim")],
  )
  Std.Metrics.Metrics.gauge_set(name: "pinned_std_active", value: 3.0, labels: [])
  Std.Metrics.Metrics.histogram_observe(name: "pinned_std_latency_ms", value: 12.5, labels: [])
  Std.Metrics.Metrics.flush()
  let mstats = Std.Metrics.stats()

  let has_tp = Std.Trace.with_span(
    name: "pinned_root_span",
    attrs: [Std.Trace.TraceAttr.Str("suite", "r0-9")],
    body: fn() => match Std.Trace.Trace.current_traceparent() {
      Std.Trace.Traceparent.Traceparent(tp) => Text.starts_with(tp, prefix: "00-"),
      Std.Trace.Traceparent.NoTraceparent => false,
    },
  )

  let msg_bytes = Core.Bytes.from_array(data: [116, 97, 117, 116])
  let digest = Std.Crypto.sha256(data: msg_bytes).await
  let digest_hex = Core.Bytes.to_hex(b: digest)
  let b64 = Std.Crypto.base64url_encode(data: msg_bytes)
  let decoded = Std.Crypto.base64url_decode(raw: b64)?
  let ct_same = Std.Crypto.equal_constant_time(a: msg_bytes, b: decoded)

  let sec_key = Secret.wrap(Core.Bytes.from_array(data: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]))
  let tok = Std.Crypto.sign_jwt_hs256(secret: sec_key, payload_json: "{\\"sub\\":\\"user-42\\",\\"iss\\":\\"taut\\",\\"aud\\":\\"s0\\"}").await?
  let claims = Std.Crypto.verify_jwt_hs256(
    token: tok,
    secret: sec_key,
    opts: Std.Crypto.JwtVerifyOptions {
      allowed_algs: [Std.Crypto.JwtAlg.HS256],
      expected_iss: "taut",
      expected_aud: "s0",
      clock_skew_seconds: 60,
    },
  ).await?

  ServiceSummary {
    iso_now: iso,
    rand_n: rn,
    uuid4_len: Text.scalar_count(u4),
    uuid7_len: Text.scalar_count(u7),
    cfg_port: cfg.port,
    cfg_name: cfg.service_name,
    trace_has_parent: has_tp,
    metric_stats_ok: mstats.dropped_count == 0,
    sha256_hex_len: Text.scalar_count(digest_hex),
    jwt_sub: claims.sub,
    ct_eq: ct_same,
  }
}

pub export fn server_live_wired() -> Bool
  fails Std.Random.RandomError
  uses { Host, Async }
= with_layer(
  Std.Host.Server.LiveClock,
  fn() => with_layer(
    Std.Host.Server.LiveRandom,
    fn() => with_layer(
      Std.Host.Server.LiveLog,
      fn() => with_layer(
        Std.Host.Server.LiveTrace,
        fn() => with_layer(
          Std.Host.Server.LiveMetrics,
          fn() => with_layer(
            Std.Host.Server.LiveCrypto,
            fn() => with_layer(
              Std.Host.ServerHttp.LiveHttp,
              fn() => {
                let _iso = Std.Clock.now_iso_utc()
                let _n = Std.Random.Random.int_range(lo: 1, hi: 2)?
                Std.Log.Log.info(message: "server_boot", fields: [])
                Std.Metrics.Metrics.counter_inc(name: "server_boots", delta: 1, labels: [])
                let _d = Std.Crypto.sha256(data: Core.Bytes.from_array(data: [66])).await
                Std.Trace.with_span(
                  name: "server_span",
                  attrs: [],
                  body: fn() => true,
                )
              },
            ),
          ),
        ),
      ),
    ),
  ),
)

pub export fn run_services() -> ServiceSummary
  fails { Std.Random.RandomError, Std.Config.ConfigError, Std.Crypto.CryptoError }
  uses { Async }
= with_layer(
  Std.Clock.SimClock,
  fn() => with_layer(
    Std.Random.SimRandom,
    fn() => with_layer(
      Std.Config.SimConfig,
      fn() => with_layer(
        Std.Log.SimLog,
        fn() => with_layer(
          Std.Trace.SimTrace,
          fn() => with_layer(
            Std.Metrics.SimMetrics,
            fn() => with_layer(
              Std.Crypto.SimCrypto,
              fn() => inner_work().await?,
            ),
          ),
        ),
      ),
    ),
  ),
)
`,
  );

  const chk = runTautcPinned(["check", proj]);
  check(chk.status === 0, `ServiceCheck tautc check failed: ${chk.stdout}\n${chk.stderr}`);

  const bld = runTautcPinned(["build", "--js", "--no-cache", "--out", outDir, proj]);
  check(bld.status === 0, `ServiceCheck tautc build --js failed: ${bld.stdout}\n${bld.stderr}`);

  const svcRtPath = join(outDir, "_taut_services.mjs");
  const modPath = join(outDir, "ServiceCheck.mjs");
  check(existsSync(svcRtPath), `_taut_services.mjs not emitted at ${svcRtPath}`);
  check(existsSync(modPath), `ServiceCheck.mjs not emitted at ${modPath}`);

  const svcRt = await importFresh(svcRtPath);
  svcRt.setSimClock(1700000000000, 5000);
  svcRt.resetSimRandom(1337);
  svcRt.setSimConfig({ port: 8080, service_name: "taut-pinned", api_key: "super-secret-value" });
  svcRt.resetSimLogs();
  svcRt.resetSimTraces(1337);
  svcRt.resetSimMetrics();

  const mod = await importFresh(modPath);
  const res = unwrapOk(await mod.run_services(), "ServiceCheck.run_services");

  check(res.iso_now === "2023-11-14T22:13:20.000Z", `expected iso_now, got ${res.iso_now}`);
  check(res.rand_n >= 10 && res.rand_n <= 20, `expected rand_n in 10..20, got ${res.rand_n}`);
  check(res.uuid4_len === 36 && res.uuid7_len === 36, `expected uuid lengths 36, got (${res.uuid4_len},${res.uuid7_len})`);
  check(res.cfg_port === 8080 && res.cfg_name === "taut-pinned", `expected cfg (8080, taut-pinned), got (${res.cfg_port}, ${res.cfg_name})`);
  check(res.trace_has_parent === true, `expected trace_has_parent=true inside with_span`);
  check(res.metric_stats_ok === true, `expected metric_stats_ok=true`);
  check(res.sha256_hex_len === 64, `expected sha256_hex_len=64, got ${res.sha256_hex_len}`);
  check(res.jwt_sub === "user-42", `expected jwt_sub="user-42", got ${res.jwt_sub}`);
  check(res.ct_eq === true, `expected ct_eq=true`);

  const simLogs = svcRt.getSimLogs();
  check(Array.isArray(simLogs) && simLogs.length >= 1, `expected >= 1 sim log entry, got ${simLogs?.length}`);
  check(simLogs.some((e: any) => e.message === "pinned_std_service_check"), `missing expected sim log entry`);

  const simSpans = svcRt.getSimSpans();
  check(Array.isArray(simSpans) && simSpans.length >= 1, `expected >= 1 sim trace span, got ${simSpans?.length}`);
  check(simSpans.some((sp: any) => sp.name === "pinned_root_span"), `missing expected sim span`);
}

// =============================================================================
// §3. Real `Std.*` Concurrency & Streaming (`Channel,Stream,PubSub,KeyedFeed`)
// =============================================================================
async function testSection3StreamModules(): Promise<void> {
  const proj = mkTmp("taut_rfc2_s0_stream_");
  const outDir = join(proj, "dist");
  writeProjFile(proj, "taut.toml", `[package]\nname = "pinned_streams"\nversion = "0.1.0"\n`);
  writeProjFile(
    proj,
    "src/StreamCheck.tt",
    `module StreamCheck
level L1
realm shared

import Core.Array
import Core.Option
import Std.Channel
import Std.Stream
import Std.PubSub
import Std.KeyedFeed

pub struct StreamSummary {
  chan_items: Array(Int),
  stream_items: Array(Int),
  pubsub_items: Array(Int),
  feed_items: Array(Int),
  feed_starts: Int,
  feed_stops: Int,
  feed_active_after: Int,
}

pub export fn run_streams() -> StreamSummary
  fails { Std.Channel.ChannelError, Std.PubSub.PubSubError, Std.KeyedFeed.KeyedFeedError }
  uses { Async }
= with_scope(
  fn(sc) => {
    -- 1. Std.Channel bounded FIFO
    let ch: Std.Channel.Channel(Int) = Std.Channel.bounded(
      scope: sc,
      capacity: 4,
      policy: Std.Channel.OverflowPolicy.Suspend,
    )?
    Std.Channel.try_send(ch: ch, item: 10)?
    Std.Channel.try_send(ch: ch, item: 20)?
    Std.Channel.close(ch: ch).await
    let ch_st = Std.Stream.from_channel(ch: ch)
    let ch_out = Std.Stream.collect(stream: ch_st).await

    -- 2. Std.Stream pipeline (from_array -> filter -> map -> take -> collect)
    let s0 = Std.Stream.from_array(scope: sc, items: [1, 2, 3, 4, 5, 6])
    let s1 = Std.Stream.filter(stream: s0, pred: fn(x) => x % 2 == 0)
    let s2 = Std.Stream.map(stream: s1, f: fn(x) => x * 10)
    let s3 = Std.Stream.take(stream: s2, n: 2)
    let st_out = Std.Stream.collect(stream: s3).await

    -- 3. Std.PubSub bounded fanout
    let ps: Std.PubSub.PubSub(Int) = Std.PubSub.create(scope: sc)
    let ps_out = Std.PubSub.with_subscription(
      pubsub: ps,
      capacity: 4,
      policy: Std.Channel.OverflowPolicy.DropOldest,
      body: fn(sub_stream) => {
        let _ = Std.PubSub.publish(pubsub: ps, item: 7).await
        let _ = Std.PubSub.publish(pubsub: ps, item: 8).await
        let first_two = Std.Stream.take(stream: sub_stream, n: 2)
        Std.Stream.collect(stream: first_two).await
      },
    ).await?

    -- 4. Std.KeyedFeed ref-counted 0->1 start & 1->0 stop
    let room_key: Text = "room-1"
    let feed: Std.KeyedFeed.KeyedFeed(Text, Int) = Std.KeyedFeed.create(
      scope: sc,
      capacity: 4,
      policy: Std.Channel.OverflowPolicy.DropOldest,
      on_start: fn(_k) => (),
      on_stop: fn(_k) => (),
    )?
    let feed_out = Std.KeyedFeed.with_subscription(
      feed: feed,
      key: room_key,
      body: fn(fst) => {
        let _ = Std.KeyedFeed.publish(feed: feed, key: room_key, item: 101).await
        let _ = Std.KeyedFeed.publish(feed: feed, key: room_key, item: 202).await
        let two = Std.Stream.take(stream: fst, n: 2)
        Std.Stream.collect(stream: two).await
      },
    ).await?

    StreamSummary {
      chan_items: ch_out,
      stream_items: st_out,
      pubsub_items: ps_out,
      feed_items: feed_out,
      feed_starts: Std.KeyedFeed.producer_start_count(feed: feed, key: room_key),
      feed_stops: Std.KeyedFeed.producer_stop_count(feed: feed, key: room_key),
      feed_active_after: Std.KeyedFeed.active_key_count(feed: feed),
    }
  },
).await
`,
  );

  const chk = runTautcPinned(["check", proj]);
  check(chk.status === 0, `StreamCheck tautc check failed: ${chk.stdout}\n${chk.stderr}`);

  const bld = runTautcPinned(["build", "--js", "--no-cache", "--out", outDir, proj]);
  check(bld.status === 0, `StreamCheck tautc build --js failed: ${bld.stdout}\n${bld.stderr}`);

  const modPath = join(outDir, "StreamCheck.mjs");
  check(existsSync(modPath), `StreamCheck.mjs not emitted at ${modPath}`);
  const mod = await importFresh(modPath);
  const s = unwrapOk(await mod.run_streams(), "StreamCheck.run_streams");

  check(JSON.stringify(s.chan_items) === "[10,20]", `expected chan_items [10,20], got ${JSON.stringify(s.chan_items)}`);
  check(JSON.stringify(s.stream_items) === "[20,40]", `expected stream_items [20,40], got ${JSON.stringify(s.stream_items)}`);
  check(JSON.stringify(s.pubsub_items) === "[7,8]", `expected pubsub_items [7,8], got ${JSON.stringify(s.pubsub_items)}`);
  check(JSON.stringify(s.feed_items) === "[101,202]", `expected feed_items [101,202], got ${JSON.stringify(s.feed_items)}`);
  check(s.feed_starts === 1 && s.feed_stops === 1, `expected KeyedFeed starts=1,stops=1, got (${s.feed_starts},${s.feed_stops})`);
  check(s.feed_active_after === 0, `expected KeyedFeed active_key_count=0 after exit, got ${s.feed_active_after}`);
}

// =============================================================================
// §4. Real `Std.{Sql,Http,HttpServer}` Modules (SQLite + SimHttp + Fetch Server)
// =============================================================================
async function testSection4SqlHttpServerModules(): Promise<void> {
  const proj = mkTmp("taut_rfc2_s0_sql_http_");
  const outDir = join(proj, "dist");
  writeProjFile(proj, "taut.toml", `[package]\nname = "pinned_sql_http"\nversion = "0.1.0"\n`);
  writeProjFile(
    proj,
    "src/PlatformCheck.tt",
    `module PlatformCheck
level L1
realm server

import Core.Array
import Core.Option
import Core.Text
import Std.Sql
import Std.Http
import Std.HttpServer
import Std.Ui.OpKey

@derive(Schema)
pub struct ItemRow {
  id: Int,
  label: Text,
}

@derive(Schema)
pub struct ApiReply {
  ok: Bool,
  code: Int,
}

pub struct PlatformSummary {
  sql_count: Int,
  sql_first_label: Text,
  after_commit_ran: Bool,
  http_ok: Bool,
  http_code: Int,
  csrf_get_ok: Bool,
  csrf_bad_origin_blocked: Bool,
  sse_frame: Text,
  server_default_port: Int,
}

pub error TxWrapErr =
  | SqlFailed

pub export fn run_sql_and_server() -> PlatformSummary
  fails { Std.Sql.SqlError, TxWrapErr }
  uses { Async, Write }
= {
  let committed_flag = Ref.new(false)
  let rows = with_scoped_layer(
    Std.Sql.MemoryDb,
    fn() => {
      Std.Sql.migrate(
        migrations: [
          Std.Sql.Migration {
            version: 1,
            name: "init_items",
            sql: "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL)",
          },
        ],
      )?
      let _ = Std.Sql.transaction(
        body: fn(tx) => try {
          let _ = Std.Sql.execute(
            q: Std.Sql.write(
              sql: "INSERT INTO items (id, label) VALUES (?, ?)",
              params: [Std.Sql.SqlParam.Int(1), Std.Sql.SqlParam.Text("alpha")],
            ),
          )?
          let _ = Std.Sql.execute(
            q: Std.Sql.write(
              sql: "INSERT INTO items (id, label) VALUES (?, ?)",
              params: [Std.Sql.SqlParam.Int(2), Std.Sql.SqlParam.Text("beta")],
            ),
          )?
          Std.Sql.after_commit(tx: tx, f: fn() => Ref.set(committed_flag, true))
          2
        } catch {
          Std.Sql.SqlError.ReadOnlyViolation(_m) => fail TxWrapErr.SqlFailed,
          Std.Sql.SqlError.SyntaxError(_m) => fail TxWrapErr.SqlFailed,
          Std.Sql.SqlError.ConstraintViolation(_m) => fail TxWrapErr.SqlFailed,
          Std.Sql.SqlError.Decode(_m) => fail TxWrapErr.SqlFailed,
          Std.Sql.SqlError.NotFound => fail TxWrapErr.SqlFailed,
          Std.Sql.SqlError.MultipleRows(_n) => fail TxWrapErr.SqlFailed,
          Std.Sql.SqlError.TransactionError(_m) => fail TxWrapErr.SqlFailed,
          Std.Sql.SqlError.MigrationTampered(_v, _m) => fail TxWrapErr.SqlFailed,
          Std.Sql.SqlError.MigrationMissing(_v, _m) => fail TxWrapErr.SqlFailed,
          Std.Sql.SqlError.MigrationError(_m) => fail TxWrapErr.SqlFailed,
          Std.Sql.SqlError.DriverError(_m) => fail TxWrapErr.SqlFailed,
        },
      )?
      let q = Std.Sql.concat(
        parts: [
          Std.Sql.read(sql: "SELECT id, label FROM items", params: []),
          Std.Sql.when(
            cond: true,
            piece: Std.Sql.read(sql: "WHERE id >= ?", params: [Std.Sql.SqlParam.Int(1)]),
          ),
          Std.Sql.read(sql: "ORDER BY id ASC", params: []),
        ],
      )
      Std.Sql.all(q: q, row: ItemRow.schema)?
    },
  )?

  let opk = Std.Ui.OpKey.initial("inst-r09")
  let http_res = with_layer(
    Std.Http.SimHttp,
    fn() => Std.Http.post(
      url: "https://api.taut.test/v1/items",
      headers: [("x-suite", "r0-9")],
      body: Core.Option.Option.Some("{\\"ping\\":true}"),
      idempotency_key: Core.Option.Option.Some(opk),
      timeout_ms: 2000,
      decode: ApiReply.schema,
      status_err: fn(_code) => Core.Option.Option.None,
    ).await,
  )

  let (h_ok, h_code) = match http_res {
    Ok(r) => (r.ok, r.code),
    Fail(_e) => (false, -1),
  }

  let cfg = Std.HttpServer.default_config(allowed_origin: "https://app.taut.test")
  let v_get = Std.HttpServer.check_csrf(
    method: "GET",
    has_cookie: true,
    origin: Core.Option.Option.None,
    sec_fetch_site: Core.Option.Option.None,
    allowed_origin: cfg.allowed_origin,
  )
  let v_bad = Std.HttpServer.check_csrf(
    method: "POST",
    has_cookie: true,
    origin: Core.Option.Option.Some("https://evil.test"),
    sec_fetch_site: Core.Option.Option.None,
    allowed_origin: cfg.allowed_origin,
  )
  let get_ok = match v_get {
    Std.HttpServer.CsrfVerdict.Allowed => true,
    Std.HttpServer.CsrfVerdict.RejectedOriginMismatch => false,
    Std.HttpServer.CsrfVerdict.RejectedOriginNull => false,
    Std.HttpServer.CsrfVerdict.RejectedMissingOrigin => false,
    Std.HttpServer.CsrfVerdict.RejectedNoAllowedOrigin => false,
  }
  let bad_blocked = match v_bad {
    Std.HttpServer.CsrfVerdict.Allowed => false,
    Std.HttpServer.CsrfVerdict.RejectedOriginMismatch => true,
    Std.HttpServer.CsrfVerdict.RejectedOriginNull => false,
    Std.HttpServer.CsrfVerdict.RejectedMissingOrigin => false,
    Std.HttpServer.CsrfVerdict.RejectedNoAllowedOrigin => false,
  }
  let sse = Std.HttpServer.format_sse_frame(Std.HttpServer.SseFrame.Event { id: "42", data: "{\\"v\\":1}" })

  let first_lbl = if Array.len(rows) > 0 {
    Array.get(rows, 0).label
  } else {
    ""
  }

  PlatformSummary {
    sql_count: Array.len(rows),
    sql_first_label: first_lbl,
    after_commit_ran: Ref.get(committed_flag),
    http_ok: h_ok,
    http_code: h_code,
    csrf_get_ok: get_ok,
    csrf_bad_origin_blocked: bad_blocked,
    sse_frame: sse,
    server_default_port: cfg.port,
  }
}
`,
  );

  const chk = runTautcPinned(["check", proj]);
  check(chk.status === 0, `PlatformCheck tautc check failed: ${chk.stdout}\n${chk.stderr}`);

  const bld = runTautcPinned(["build", "--js", "--no-cache", "--out", outDir, proj]);
  check(bld.status === 0, `PlatformCheck tautc build --js failed: ${bld.stdout}\n${bld.stderr}`);

  const httpRtPath = join(outDir, "_taut_http.mjs");
  const modPath = join(outDir, "PlatformCheck.mjs");
  check(existsSync(httpRtPath), `_taut_http.mjs not emitted at ${httpRtPath}`);
  check(existsSync(modPath), `PlatformCheck.mjs not emitted at ${modPath}`);

  const httpRt = await importFresh(httpRtPath);
  let sawIdempotencyKey = "";
  httpRt.setSimHttpHandler((req: any) => {
    sawIdempotencyKey = req.idempotencyKey ?? "";
    return { ok: true, status: 200, headers: { "content-type": "application/json" }, bodyText: JSON.stringify({ ok: true, code: 201 }) };
  });

  const mod = await importFresh(modPath);
  const s = unwrapOk(await mod.run_sql_and_server(), "PlatformCheck.run_sql_and_server");

  check(s.sql_count === 2, `expected sql_count=2, got ${s.sql_count}`);
  check(s.sql_first_label === "alpha", `expected sql_first_label="alpha", got ${s.sql_first_label}`);
  check(s.after_commit_ran === true, `expected after_commit_ran=true`);
  check(s.http_ok === true && s.http_code === 201, `expected http (true,201), got (${s.http_ok},${s.http_code})`);
  check(sawIdempotencyKey.includes("inst-r09"), `expected Idempotency-Key containing inst-r09, got ${sawIdempotencyKey}`);
  check(s.csrf_get_ok === true && s.csrf_bad_origin_blocked === true, `expected CSRF (true,true), got (${s.csrf_get_ok},${s.csrf_bad_origin_blocked})`);
  check(s.sse_frame === "id: 42\ndata: {\"v\":1}\n\n", `unexpected sse_frame: ${JSON.stringify(s.sse_frame)}`);
  check(s.server_default_port === 0, `expected default_config port=0, got ${s.server_default_port}`);
}

// =============================================================================
// §5. Client-Realm Isolation (`realm client`) & `ReservedStdNamespace`
// =============================================================================
async function testSection5ClientRealmIsolation(): Promise<void> {
  // 5a. Positive: `realm client` CAN import all shared/client Std modules + Std.Host.Client + Std.Host.ClientHttp
  const posProj = mkTmp("taut_rfc2_s0_client_ok_");
  const posOut = join(posProj, "dist");
  writeProjFile(posProj, "taut.toml", `[package]\nname = "client_realm_ok"\nversion = "0.1.0"\n`);
  writeProjFile(
    posProj,
    "src/ClientApp.tt",
    `module ClientApp
level L1
realm client

import Core.Array
import Core.Bytes
import Core.Option
import Core.Text
import Std.Clock
import Std.Random
import Std.Log
import Std.Trace
import Std.Metrics
import Std.Crypto
import Std.Channel
import Std.Stream
import Std.Http
import Std.Host.Client
import Std.Host.ClientHttp

@derive(Schema)
pub struct PingDto {
  pong: Bool,
}

pub export fn client_live_wired() -> Bool
  fails Std.Random.RandomError
  uses { Host, Async }
= with_layer(
  Std.Host.Client.LiveClock,
  fn() => with_layer(
    Std.Host.Client.LiveRandom,
    fn() => with_layer(
      Std.Host.Client.LiveLog,
      fn() => with_layer(
        Std.Host.Client.LiveTrace,
        fn() => with_layer(
          Std.Host.Client.LiveMetrics,
          fn() => with_layer(
            Std.Host.Client.LiveCrypto,
            fn() => with_layer(
              Std.Host.ClientHttp.LiveHttp,
              fn() => {
                let _iso = Std.Clock.now_iso_utc()
                let _n = Std.Random.Random.int_range(lo: 1, hi: 2)?
                Std.Log.Log.info(message: "client_boot", fields: [])
                Std.Metrics.Metrics.counter_inc(name: "client_boots", delta: 1, labels: [])
                let _d = Std.Crypto.sha256(data: Core.Bytes.from_array(data: [65])).await
                Std.Trace.with_span(
                  name: "client_span",
                  attrs: [],
                  body: fn() => true,
                )
              },
            ),
          ),
        ),
      ),
    ),
  ),
)

pub export fn client_sim_smoke() -> Int
  fails Std.Channel.ChannelError
  uses { Async }
= with_scope(
  fn(sc) => {
    let ch: Std.Channel.Channel(Int) = Std.Channel.bounded(
      scope: sc,
      capacity: 2,
      policy: Std.Channel.OverflowPolicy.Suspend,
    )?
    Std.Channel.try_send(ch: ch, item: 99)?
    Std.Channel.close(ch: ch).await
    let items = Std.Stream.collect(stream: Std.Stream.from_channel(ch: ch)).await
    let http_ok = with_layer(
      Std.Http.SimHttp,
      fn() => match Std.Http.get(
        url: "https://client.taut.test/ping",
        headers: [],
        timeout_ms: 1000,
        decode: PingDto.schema,
        status_err: fn(_c) => Core.Option.Option.None,
      ).await {
        Ok(p) => p.pong,
        Fail(_e) => false,
      },
    )
    if http_ok && Array.len(items) == 1 {
      Array.get(items, 0)
    } else {
      -1
    }
  },
).await
`,
  );

  const posCheck = runTautcPinned(["check", posProj]);
  check(posCheck.status === 0, `realm client positive check failed: ${posCheck.stdout}\n${posCheck.stderr}`);

  const posBuild = runTautcPinned(["build", "--js", "--no-cache", "--out", posOut, posProj]);
  check(posBuild.status === 0, `realm client positive build --js failed: ${posBuild.stdout}\n${posBuild.stderr}`);

  const clientHttpRt = await importFresh(join(posOut, "_taut_http.mjs"));
  clientHttpRt.setSimHttpHandler(() => ({ ok: true, status: 200, bodyText: JSON.stringify({ pong: true }) }));
  const clientMod = await importFresh(join(posOut, "ClientApp.mjs"));
  const clientVal = unwrapOk(await clientMod.client_sim_smoke(), "ClientApp.client_sim_smoke");
  check(clientVal === 99, `expected client_sim_smoke=99, got ${clientVal}`);

  // 5b. Negative: `realm client` MUST reject server-only Std modules
  const forbiddenImports = [
    { name: "Std.Sql", mod: "Std.Sql" },
    { name: "Std.Config", mod: "Std.Config" },
    { name: "Std.Host.Server", mod: "Std.Host.Server" },
    { name: "Std.HttpServer", mod: "Std.HttpServer" },
    { name: "Std.Host.ServerHttp", mod: "Std.Host.ServerHttp" },
  ];

  for (const item of forbiddenImports) {
    const negProj = mkTmp(`taut_rfc2_s0_client_deny_${item.name.replaceAll(".", "_")}_`);
    writeProjFile(negProj, "taut.toml", `[package]\nname = "client_deny"\nversion = "0.1.0"\n`);
    writeProjFile(
      negProj,
      "src/BadClient.tt",
      `module BadClient\nlevel L1\nrealm client\nimport ${item.mod}\npub fn noop() -> Int = 1\n`,
    );
    const r = runTautcPinned(["check", negProj]);
    const out = r.stdout + "\n" + r.stderr;
    check(r.status !== 0, `realm client MUST reject importing ${item.mod}, but check exited 0`);
    check(
      out.includes("realm") || out.includes("Realm") || out.includes("server"),
      `expected realm violation error when realm client imports ${item.mod}, got: ${out}`,
    );
  }

  // 5c. ReservedStdNamespace: user project cannot declare `module Std.Clock`
  const resProj = mkTmp("taut_rfc2_s0_reserved_ns_");
  writeProjFile(resProj, "taut.toml", `[package]\nname = "shadow_std"\nversion = "0.1.0"\n`);
  writeProjFile(
    resProj,
    "src/Clock.tt",
    `module Std.Clock\nlevel L1\nrealm shared\npub fn fake() -> Int = 42\n`,
  );
  const resChk = runTautcPinned(["check", resProj]);
  const resOut = resChk.stdout + "\n" + resChk.stderr;
  check(resChk.status !== 0, `shadowing module Std.Clock unexpectedly passed check`);
  check(
    resOut.includes("ReservedStdNamespace") || resOut.includes("reserved") || resOut.includes("Std"),
    `expected ReservedStdNamespace error when shadowing Std.Clock, got: ${resOut}`,
  );
}

// =============================================================================
// Main
// =============================================================================
async function main(): Promise<void> {
  try {
    testSection0PinIntegrity();
    await testSection1CoreModules();
    await testSection2ServiceModules();
    await testSection3StreamModules();
    await testSection4SqlHttpServerModules();
    await testSection5ClientRealmIsolation();

    console.log(
      JSON.stringify(
        {
          suite: "diff_rfc2_s0_pinned_std",
          engine: ENGINE,
          status: "PASS",
          checks,
          allowUnpinnedStd: false,
          coreModulesTested: 9,
          stdModulesTested: 14,
          clientRealmNegativeChecks: 5,
        },
        null,
        2,
      ),
    );
  } finally {
    for (const d of tmpDirs) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
  }
}

main().catch((err) => {
  console.error(`FAIL (${ENGINE}):`, err instanceof Error ? err.message : String(err));
  process.exit(1);
});
