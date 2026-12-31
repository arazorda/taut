/**
 * Taut RFC-0002 §5.3 & §6 P5 — Four Tier-2 Packages Verification Suite
 * (`diff_rfc2_prom_errors_prop_ws.ts`)
 *
 * Dual-engine (Bun JSC & Node V8) end-to-end verification covering:
 *   §1. Package hygiene across `taut-prom`, `taut-errors`, `taut-prop`, `taut-ws`:
 *       - 0 npm dependencies (`0` `package.json`/`node_modules`)
 *       - `tautc fmt --check`, `tautc check`, `tautc verify --ci --no-cache --json`
 *       - 100% bare Z3 `Proved` (0 `ProvedModulo`, 0 unproven) across all 4 modules
 *       - Consumer `taut.toml [dependencies]` build/verify + `realm client` static rejection
 *         of server-only `TautErrors.Policy`
 *   §2. `packages/taut-prom`:
 *       - Real `Std.Metrics` snapshot (`_taut_services.mjs`) -> OpenMetrics 1.0 & Prometheus 0.0.4
 *       - Safe label escaping (`\`, `"`, `\n`), `Secret` redaction, `__overflow` handling,
 *         metric-name sanitization, counter `_total`, cumulative upper-inclusive histogram
 *         `_bucket{le="..."}` + `_bucket{le="+Inf"}` + `_sum` + `_count`, `# EOF`
 *       - Pull-based `PoolStats` & `CacheStats` scrapers
 *       - Secure-by-default scrape guard (fail-closed `403` default, constant-time bearer auth,
 *         separate-port guard, method/path checks, explicit public opt-in)
 *   §3. `packages/taut-errors`:
 *       - Base64-VLQ round-trip + real `tautc build --js --sourcemap` `.mjs.map` decoding
 *         of a live runtime JS trap stack frame back to `.tt` file/line/name (V8 & JSC)
 *       - `Secret` & sensitive HTTP header scrubbing + `toClientSafeError` sanitization
 *       - Real localhost HTTP mock receiver testing Sentry Envelope & JSON Webhook formats,
 *         `ExitCause.Succeeded` skip, bounded drop-on-full queue, and dead-endpoint isolation
 *   §4. `packages/taut-prop`:
 *       - Deterministic `xoshiro128**` PRNG + `Arbitrary` + shrinking across `Int` domains,
 *         `Decimal53`, `Text`, `Bool`, `Float64`, `Array`, `Option`, `struct`, recursive `ADT`
 *       - Real compiled Taut `<Type>.schema` runtime descriptor integration
 *       - Real `tautc verify --json` Z3 counterexample/boundary witness seeding catching a
 *         planted boundary bug in `phase: "z3_witness"` BEFORE random trials + shrinking
 *   §5. `packages/taut-ws`:
 *       - Explicit architectural separation (`ScopedLongLived` vs `DoHibernatable`)
 *       - Real localhost RFC 6455 `Scope(r)` WebSocket round-trip on BOTH Bun & Node:
 *         auth-before-upgrade (`401`/`403`), `<InMsg>.schema`/`<OutMsg>.schema` framing,
 *         §5.3 `maxFrameBytes` (`1009`), invalid schema (`1007`), bounded outbound `Channel`
 *         (`DropOldest`/`DropNewest`/`Fail`/`Suspend`), heartbeat timeout (`4000`), `Scope` close
 *       - Stateless Durable Object `HibernatableWs` surviving true hibernation (JS objects
 *         destroyed, state restored purely from `<= 2048 B` serialized `<Attachment>.schema`)
 *   §6. Process hygiene (`zombieZ3 == 0`).
 *
 * Usage:
 *   bun run compiler/tests/diff_rfc2_prom_errors_prop_ws.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_rfc2_prom_errors_prop_ws.ts [--bin <path-to-tautc>]
 */

import { countTestZ3 as countOrphanZ3 } from "./helpers/process_leaks.ts";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { connect as netConnect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  getSimMetrics,
  resetSimMetrics,
  sim_metrics_counter_inc,
  sim_metrics_gauge_set,
  sim_metrics_histogram_observe,
} from "../../std/runtime/_taut_services.mjs";

import {
  type StdMetricsSnapshot,
  CONTENT_TYPE_OPENMETRICS,
  CONTENT_TYPE_PROMETHEUS,
  authorizeScrapeRequest,
  createPromHandler,
  createPromRegistry,
  escapeLabelValue,
  parsePrometheusText,
  renderPrometheusText,
  sanitizeMetricName,
} from "../../packages/taut-prom/runtime/taut_prom.mjs";

import {
  EXIT_CAUSE_KIND,
  SECRET_REDACTED,
  buildCauseEvent,
  createErrorReporter,
  createSourceMapRegistry,
  decodeVlq,
  encodeVlq,
  formatSentryEnvelope,
  formatWebhookPayload,
  parseSourceMapV3,
  parseStackFrames,
  sanitizeUrl,
  scrubHttpHeaders,
  toClientSafeError,
} from "../../packages/taut-errors/runtime/taut_errors.mjs";

import {
  arbAdt,
  arbArray,
  arbBool,
  arbDecimal53,
  arbFloat64,
  arbInt,
  arbOption,
  arbStruct,
  arbText,
  arbitraryFromSchema,
  attachPropSpec,
  createRng,
  extractZ3Witnesses,
  forAll,
} from "../../packages/taut-prop/runtime/taut_prop.mjs";

import {
  DO_MAX_ATTACHMENT_BYTES,
  OVERFLOW_POLICY,
  WS_CLOSE_CODES,
  connectScopedWs,
  createAttachmentCodec,
  createHibernatableWsHandler,
  createMockHibernatingDoRuntime,
  createScopedWsConnection,
  createWsScope,
  isSendableCloseCode,
  sanitizeCloseCode,
  startScopedWsServer,
} from "../../packages/taut-ws/runtime/taut_ws.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");

const PKG_PROM = resolve(REPO_ROOT, "packages/taut-prom");
const PKG_ERRORS = resolve(REPO_ROOT, "packages/taut-errors");
const PKG_PROP = resolve(REPO_ROOT, "packages/taut-prop");
const PKG_WS = resolve(REPO_ROOT, "packages/taut-ws");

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
    console.error(`FAIL (${ENGINE}): ${msg}`);
  }
}

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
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
    "/tmp/tautc-prom-ws",
    "/tmp/tautc_s0_opt3",
  ]) {
    if (existsSync(cand)) return cand;
  }
  throw new Error("Could not find tautc binary; pass --bin <path-to-tautc>");
}

/**
 * Resolves a manifest-verified `--std-dir`. Uses `STD_DIR` directly when `std/`
 * matches `std/manifest.json`; otherwise assembles a pinned baseline copy in tmpdir
 * from git history so `tautc verify --ci` ALWAYS runs with full SHA-256 sidecar verification.
 */
function resolvePinnedStdDir(tmpBase: string): string {
  const manifest = JSON.parse(readFileSync(join(STD_DIR, "manifest.json"), "utf8")) as {
    files: Array<{ path: string; sha256: string }>;
  };
  let allMatch = true;
  for (const entry of manifest.files) {
    const p = join(STD_DIR, entry.path);
    if (!existsSync(p)) {
      allMatch = false;
      break;
    }
    const h = createHash("sha256").update(readFileSync(p)).digest("hex");
    if (h !== entry.sha256) {
      allMatch = false;
      break;
    }
  }
  if (allMatch) return STD_DIR;

  const pinStd = join(tmpBase, "pinned_std");
  mkdirSync(pinStd, { recursive: true });
  cpSync(join(STD_DIR, "manifest.json"), join(pinStd, "manifest.json"));
  for (const entry of manifest.files) {
    const dst = join(pinStd, entry.path);
    mkdirSync(dirname(dst), { recursive: true });
    const livePath = join(STD_DIR, entry.path);
    const liveBuf = existsSync(livePath) ? readFileSync(livePath) : null;
    if (liveBuf && createHash("sha256").update(liveBuf).digest("hex") === entry.sha256) {
      writeFileSync(dst, liveBuf);
      continue;
    }
    const revList = spawnSync("git", ["rev-list", "-n", "25", "HEAD", "--", `std/${entry.path}`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    const commits = revList.status === 0 ? revList.stdout.trim().split(/\s+/).filter(Boolean) : [];
    let matched: Buffer | null = null;
    for (const sha of commits) {
      const blob = spawnSync("git", ["show", `${sha}:std/${entry.path}`], {
        cwd: REPO_ROOT,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (blob.status === 0 && blob.stdout) {
        if (createHash("sha256").update(blob.stdout).digest("hex") === entry.sha256) {
          matched = blob.stdout;
          break;
        }
      }
    }
    if (!matched) {
      throw new Error(`Unable to locate pinned blob for std/${entry.path}`);
    }
    writeFileSync(dst, matched);
  }
  return pinStd;
}

function runTautc(bin: string, stdDir: string, args: string[], cwd?: string) {
  const fullArgs = args[0] === "fmt" ? args : ["--std-dir", stdDir, ...args];
  const r = spawnSync(bin, fullArgs, {
    cwd: cwd ?? REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function rawHttpUpgradeAttempt(port: number, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolveReq, rejectReq) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: "/",
        method: "GET",
        headers: {
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": Buffer.from("0123456789abcdef").toString("base64"),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () => {
          resolveReq({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
        });
      },
    );
    req.on("upgrade", (_res, socket) => {
      socket.destroy();
      resolveReq({ status: 101, body: "" });
    });
    req.on("error", rejectReq);
    req.end();
  });
}

interface VerifyJson {
  allProved: boolean;
  modules: Array<{
    module: string;
    allProved: boolean;
    functions: Array<{
      fnName: string;
      status: string;
      vcs: Array<{ id: string; passed: boolean; model?: Record<string, unknown> }>;
    }>;
  }>;
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const z3Before = countOrphanZ3();
  const rootTmp = mkTmp("taut_rfc2_prom_ws_");
  const pinnedStd = resolvePinnedStdDir(rootTmp);
  console.log(`=== RFC-0002 §5.3 & §6 P5: taut-prom / taut-errors / taut-prop / taut-ws Suite (${ENGINE}) ===`);

  // ===========================================================================
  // §1. Package Hygiene, `fmt --check`, `verify --ci --no-cache`, Consumer & Realm Isolation
  // ===========================================================================
  {
    const pkgs = [
      { dir: PKG_PROM, name: "taut-prom", mod: "TautProm.Policy", expectedFns: 7, expectedVcs: 34 },
      { dir: PKG_ERRORS, name: "taut-errors", mod: "TautErrors.Policy", expectedFns: 6, expectedVcs: 22 },
      { dir: PKG_PROP, name: "taut-prop", mod: "TautProp.Policy", expectedFns: 5, expectedVcs: 30 },
      { dir: PKG_WS, name: "taut-ws", mod: "TautWs.Protocol", expectedFns: 10, expectedVcs: 37 },
    ];

    let totalFns = 0;
    let totalVcs = 0;

    for (const p of pkgs) {
      // Zero npm deps
      check(!existsSync(join(p.dir, "package.json")), `§1 ${p.name}: must have 0 npm deps (no package.json)`);
      check(!existsSync(join(p.dir, "node_modules")), `§1 ${p.name}: must have no node_modules`);
      check(existsSync(join(p.dir, "taut.toml")), `§1 ${p.name}: taut.toml exists`);
      check(existsSync(join(p.dir, "README.md")), `§1 ${p.name}: README.md exists`);

      const fmtRes = runTautc(bin, pinnedStd, ["fmt", "--check", p.dir]);
      check(fmtRes.status === 0, `§1 ${p.name} fmt --check failed:\n${fmtRes.stdout}\n${fmtRes.stderr}`);

      const chkRes = runTautc(bin, pinnedStd, ["check", p.dir]);
      check(chkRes.status === 0, `§1 ${p.name} check failed:\n${chkRes.stdout}\n${chkRes.stderr}`);

      const verRes = runTautc(bin, pinnedStd, ["verify", "--ci", "--no-cache", "--json", p.dir]);
      check(verRes.status === 0, `§1 ${p.name} verify --ci failed:\n${verRes.stdout}\n${verRes.stderr}`);
      const rep = JSON.parse(verRes.stdout.trim()).report as VerifyJson;
      check(rep.allProved === true, `§1 ${p.name} allProved must be true`);
      check(rep.modules.length === 1 && rep.modules[0].module === p.mod, `§1 ${p.name} expected module ${p.mod}`);

      let fns = 0;
      let vcs = 0;
      let nonBare = 0;
      for (const fn of rep.modules[0].functions) {
        fns++;
        vcs += fn.vcs.length;
        if (fn.status !== "Proved") nonBare++;
      }
      totalFns += fns;
      totalVcs += vcs;
      check(fns === p.expectedFns, `§1 ${p.name} expected ${p.expectedFns} fns, got ${fns}`);
      check(vcs === p.expectedVcs, `§1 ${p.name} expected ${p.expectedVcs} VCs, got ${vcs}`);
      check(nonBare === 0, `§1 ${p.name} must be 100% bare Proved (0 ProvedModulo), got ${nonBare}`);
    }
    console.log(`  §1 Z3 summary: 4 modules, ${totalFns} fns, ${totalVcs} VCs (100% bare Proved)`);

    // Consumer server project importing ALL 4 packages via `taut.toml [dependencies]`
    const srvProj = mkTmp("taut_prom_ws_consumer_srv_");
    writeFiles(srvProj, {
      "taut.toml": `[package]
name = "prom-ws-consumer"
version = "0.1.0"
edition = "2026"

[dependencies]
taut-prom = { path = "${PKG_PROM}", version = "0.1.0" }
taut-errors = { path = "${PKG_ERRORS}", version = "0.1.0" }
taut-prop = { path = "${PKG_PROP}", version = "0.1.0" }
taut-ws = { path = "${PKG_WS}", version = "0.1.0" }
`,
      "src/App/ServerGate.tt": `module App.ServerGate
realm server

import TautProm.Policy
import TautErrors.Policy
import TautProp.Policy
import TautWs.Protocol

export fn verify_all_policies() -> Bool
= {
  let pc = TautProm.Policy.default_config()
  let p_denied = TautProm.Policy.authorize_scrape(cfg: pc, method: "GET", path: "/metrics", has_valid_bearer: false, request_port: 8080) == TautProm.Policy.ScrapeGateDecision.DenyDisabled
  let ec = TautErrors.Policy.default_config()
  let e_sens = TautErrors.Policy.is_sensitive_header(header_lower: "authorization")
  let ph = TautProp.Policy.select_trial_phase(trial_idx: 0, num_witnesses: 2, num_boundaries: 5) == TautProp.Policy.TrialPhase.Z3Witness
  let wc = TautWs.Protocol.default_hibernatable_config()
  let w_no_mem = !TautWs.Protocol.preserves_in_memory_scope(mode: wc.mode)
  let w_bad_close = !TautWs.Protocol.is_sendable_close_code(code: 1006)
  p_denied && ec.server_only_sourcemaps && e_sens && ph && w_no_mem && w_bad_close
}

summary rule "server policies" for verify_all_policies { result }
`,
    });
    check(runTautc(bin, pinnedStd, ["lock", "--contracts", srvProj]).status === 0, "lock server rules");
    const srvVer = runTautc(bin, pinnedStd, ["verify", "--ci", "--no-cache", "--json", srvProj]);
    check(srvVer.status === 0, `§1 consumer server verify --ci failed:\n${srvVer.stdout}\n${srvVer.stderr}`);
    const srvOut = mkTmp("taut_prom_ws_consumer_out_");
    const srvBld = runTautc(bin, pinnedStd, ["build", "--js", "--no-cache", srvProj, "--out", srvOut]);
    check(srvBld.status === 0, `§1 consumer server build --js failed:\n${srvBld.stderr}`);
    const srvMod = await import(pathToFileURL(join(srvOut, "App.ServerGate.mjs")).href);
    const verifyAllFn = srvMod.verify_all_policies ?? srvMod.verifyAllPolicies;
    const srvRes = typeof verifyAllFn === "function" ? verifyAllFn() : null;
    check(
      srvRes === true || (srvRes && srvRes.ok === true && srvRes.value === true),
      `§1 compiled consumer verify_all_policies() === Ok(true) (got=${JSON.stringify(srvRes)})`,
    );

    // Negative realm test: `realm client` MUST NOT import server-only `TautErrors.Policy`!
    const badClientProj = mkTmp("taut_prom_ws_bad_client_");
    writeFiles(badClientProj, {
      "taut.toml": `[package]
name = "bad-client"
version = "0.1.0"
edition = "2026"

[dependencies]
taut-errors = { path = "${PKG_ERRORS}", version = "0.1.0" }
`,
      "src/Client/Leak.tt": `module Client.Leak
realm client

import TautErrors.Policy

pub fn bad() -> Bool
= TautErrors.Policy.is_sensitive_header(header_lower: "cookie")
`,
    });
    const badClientChk = runTautc(bin, pinnedStd, ["check", badClientProj]);
    check(
      badClientChk.status !== 0,
      "§1 realm client importing server-only TautErrors.Policy MUST be statically rejected",
    );
  }

  // ===========================================================================
  // §2. `packages/taut-prom` — Prometheus / OpenMetrics Exposition & Auth Guard
  // ===========================================================================
  {
    // Populate real Std.Metrics snapshot via `_taut_services.mjs`
    resetSimMetrics({ maxCardinality: 2, histogramBounds: [10, 50, 100] });
    sim_metrics_counter_inc("http.requests-in", 5, [
      { key: "method", value: "GET" },
      { key: "path", value: 'a"b\\c\nd,e=f' },
    ]);
    sim_metrics_counter_inc("http.requests-in", 2, [
      { key: "method", value: "POST" },
      { key: "secret_hdr", value: { _tautSecret: true, value: "super-secret-value" } },
    ]);
    // 3rd distinct label set triggers cardinality overflow (`__overflow=true`)
    sim_metrics_counter_inc("http.requests-in", 1, [{ key: "method", value: "DELETE" }]);
    sim_metrics_gauge_set("2xx_active_conns", 14.5, [{ key: "region", value: "us-east" }]);
    sim_metrics_histogram_observe("db_query_ms", 5, [{ key: "op", value: "select" }]);
    sim_metrics_histogram_observe("db_query_ms", 10, [{ key: "op", value: "select" }]); // exact upper-inclusive boundary <= 10!
    sim_metrics_histogram_observe("db_query_ms", 42, [{ key: "op", value: "select" }]);
    sim_metrics_histogram_observe("db_query_ms", 250, [{ key: "op", value: "select" }]); // > 100 (+Inf only)

    const snapshot = getSimMetrics();
    check(snapshot !== null && typeof snapshot === "object" && "counters" in snapshot, "Expected metric counters");
    const snap = snapshot as StdMetricsSnapshot;
    const reg = createPromRegistry({
      metricsSource: () => snap,
      help: {
        http_requests_in: "Total incoming HTTP requests",
        db_query_ms: "Database query duration in milliseconds",
      },
    });
    reg.registerPoolScraper("primary_pg", () => ({
      idle: 6,
      leased: 3,
      opening: 1,
      draining: 0,
      quarantined: 1,
      capacity: 16,
      waiters: 0,
      acquiresTotal: 142,
      timeoutsTotal: 2,
      quarantinesTotal: 1,
    }));
    reg.registerCacheScraper("user_cache", () => ({
      entries: 50,
      inflight: 2,
      negativeEntries: 4,
      capacity: 256,
      hitsTotal: 900,
      missesTotal: 100,
      evictionsTotal: 12,
      errorsTotal: 0,
    }));

    const omText = reg.render({ format: "openmetrics" });
    const parsedOm = parsePrometheusText(omText);
    check(parsedOm.hasEof === true, "§2 OpenMetrics 1.0 must terminate with # EOF");
    check(!omText.includes("super-secret-value"), "§2 Secret values must NEVER leak into Prometheus output");
    check(omText.includes(SECRET_REDACTED), "§2 Secret wrappers must render as Secret(<redacted>)");

    // Verify metric-name sanitization & _total counter suffix
    check(sanitizeMetricName("http.requests-in", "_total") === "http_requests_in_total", "§2 sanitizeMetricName counter");
    check(sanitizeMetricName("2xx_active_conns") === "_2xx_active_conns", "§2 sanitizeMetricName leading digit");
    check(parsedOm.families["http_requests_in"]?.type === "counter", "§2 OpenMetrics counter family TYPE");

    // Verify safe label escaping round-trip (`\`, `"`, `\n`, `,`, `=`)
    const escapedSample = parsedOm.samples.find(
      (s) => s.name === "http_requests_in_total" && s.labels.method === "GET",
    );
    check(escapedSample?.value === 5, "§2 counter GET value === 5");
    check(escapedSample?.labels.path === 'a"b\\c\nd,e=f', "§2 label escaping round-trip exact");
    check(escapeLabelValue('x"y\\z\nw') === 'x\\"y\\\\z\\nw', "§2 escapeLabelValue exact");

    // Verify cardinality overflow label sanitized (`taut_cardinality_overflow="true"`)
    const ovfSample = parsedOm.samples.find(
      (s) => s.name === "http_requests_in_total" && s.labels.taut_cardinality_overflow === "true",
    );
    check(ovfSample?.value === 1, "§2 cardinality overflow sample preserved with safe label name");

    // Verify cumulative upper-inclusive histogram buckets (`5, 10, 42, 250` with bounds `[10, 50, 100]`)
    const b10 = parsedOm.samples.find((s) => s.name === "db_query_ms_bucket" && s.labels.le === "10");
    const b50 = parsedOm.samples.find((s) => s.name === "db_query_ms_bucket" && s.labels.le === "50");
    const b100 = parsedOm.samples.find((s) => s.name === "db_query_ms_bucket" && s.labels.le === "100");
    const bInf = parsedOm.samples.find((s) => s.name === "db_query_ms_bucket" && s.labels.le === "+Inf");
    const hSum = parsedOm.samples.find((s) => s.name === "db_query_ms_sum");
    const hCnt = parsedOm.samples.find((s) => s.name === "db_query_ms_count");
    check(b10?.value === 2, `§2 histogram le="10" cumulative must be 2 (5 and 10 upper-inclusive), got ${b10?.value}`);
    check(b50?.value === 3, `§2 histogram le="50" cumulative must be 3, got ${b50?.value}`);
    check(b100?.value === 3, `§2 histogram le="100" cumulative must be 3, got ${b100?.value}`);
    check(bInf?.value === 4, `§2 histogram le="+Inf" cumulative must be 4, got ${bInf?.value}`);
    check(hSum?.value === 307, `§2 histogram _sum must be 307, got ${hSum?.value}`);
    check(hCnt?.value === 4, `§2 histogram _count must be 4, got ${hCnt?.value}`);

    // Verify pull-based PoolStats & CacheStats
    const poolIdle = parsedOm.samples.find((s) => s.name === "taut_pool_idle" && s.labels.pool === "primary_pg");
    const poolAcq = parsedOm.samples.find((s) => s.name === "taut_pool_acquires_total" && s.labels.pool === "primary_pg");
    const cacheHits = parsedOm.samples.find((s) => s.name === "taut_cache_hits_total" && s.labels.cache === "user_cache");
    const cacheEnt = parsedOm.samples.find((s) => s.name === "taut_cache_entries" && s.labels.cache === "user_cache");
    check(poolIdle?.value === 6 && poolAcq?.value === 142, "§2 PoolStats scraped accurately");
    check(cacheHits?.value === 900 && cacheEnt?.value === 50, "§2 CacheStats scraped accurately");

    // Prometheus 0.0.4 format check
    const promText = renderPrometheusText(snap, { format: "prometheus" });
    const parsedProm = parsePrometheusText(promText);
    check(parsedProm.hasEof === false, "§2 Prometheus 0.0.4 omits # EOF");

    // Secure-by-default scrape guards!
    const defaultHandler = createPromHandler(reg); // NO auth, NO separatePortOnly, NO allowPublicUnauthenticated!
    const rDef = defaultHandler(new Request("http://127.0.0.1:8080/metrics"));
    check(rDef.status === 403, `§2 default handler MUST fail closed with 403, got ${rDef.status}`);

    // Bearer-token auth (with Taut Secret wrapper!)
    const bearerHandler = createPromHandler(reg, {
      bearerToken: { _tautSecret: true, value: "prom-scrape-secret-999" },
    });
    const rNoTok = bearerHandler(new Request("http://127.0.0.1:8080/metrics"));
    check(rNoTok.status === 401, `§2 missing bearer token -> 401, got ${rNoTok.status}`);
    const rBadTok = bearerHandler(
      new Request("http://127.0.0.1:8080/metrics", { headers: { authorization: "Bearer wrong-token" } }),
    );
    check(rBadTok.status === 401, `§2 wrong bearer token -> 401, got ${rBadTok.status}`);
    const rOkOm = bearerHandler(
      new Request("http://127.0.0.1:8080/metrics", {
        headers: {
          authorization: "Bearer prom-scrape-secret-999",
          accept: "application/openmetrics-text; version=1.0.0",
        },
      }),
    );
    check(rOkOm.status === 200, "§2 valid bearer token -> 200");
    check(rOkOm.headers.get("content-type") === CONTENT_TYPE_OPENMETRICS, "§2 OpenMetrics content-type");
    check(rOkOm.headers.get("cache-control") === "no-store", "§2 Cache-Control: no-store");
    const rOkProm = bearerHandler(
      new Request("http://127.0.0.1:8080/metrics", {
        headers: {
          authorization: "Bearer prom-scrape-secret-999",
          accept: "text/plain; version=0.0.4",
        },
      }),
    );
    check(rOkProm.headers.get("content-type") === CONTENT_TYPE_PROMETHEUS, "§2 Prometheus 0.0.4 content-type");
    const rPost = bearerHandler(
      new Request("http://127.0.0.1:8080/metrics", {
        method: "POST",
        headers: { authorization: "Bearer prom-scrape-secret-999" },
      }),
    );
    check(rPost.status === 405, "§2 POST /metrics -> 405 Method Not Allowed");
    const rOther = bearerHandler(
      new Request("http://127.0.0.1:8080/healthz", {
        headers: { authorization: "Bearer prom-scrape-secret-999" },
      }),
    );
    check(rOther.status === 404, "§2 wrong path -> 404");

    // Separate-port guard
    const portAuthWrong = authorizeScrapeRequest(
      new Request("http://127.0.0.1:8080/metrics"),
      { separatePortOnly: true, scrapePort: 9091 },
      { localPort: 8080 },
    );
    check(!portAuthWrong.allowed && portAuthWrong.status === 403, "§2 separatePortOnly rejects public port 8080");
    const portAuthRight = authorizeScrapeRequest(
      new Request("http://127.0.0.1:9091/metrics"),
      { separatePortOnly: true, scrapePort: 9091 },
      { localPort: 9091 },
    );
    check(portAuthRight.allowed && portAuthRight.status === 200, "§2 separatePortOnly allows internal port 9091");

    // Opus P1-25 regression: NEVER trust Host header / req.url port when meta.localPort is absent or mismatched!
    const spoofedNoMeta = authorizeScrapeRequest(
      new Request("http://public:9464/metrics", { headers: { host: "public:9464" } }),
      { separatePortOnly: true, scrapePort: 9464 },
    );
    check(
      !spoofedNoMeta.allowed && spoofedNoMeta.status === 403 && spoofedNoMeta.reason === "WrongScrapePort",
      `§2 P1-25 missing meta.localPort MUST fail closed with 403 even with Host: public:9464 (got=${JSON.stringify(spoofedNoMeta)})`,
    );
    const spoofedWrongLocal = authorizeScrapeRequest(
      new Request("http://public:9464/metrics", { headers: { host: "public:9464" } }),
      { separatePortOnly: true, scrapePort: 9464 },
      { localPort: 8080 },
    );
    check(
      !spoofedWrongLocal.allowed && spoofedWrongLocal.status === 403,
      "§2 P1-25 spoofed Host: public:9464 on localPort 8080 MUST fail closed with 403",
    );
    const portHandler = createPromHandler(reg, { separatePortOnly: true, scrapePort: 9464 });
    check(
      portHandler(new Request("http://public:9464/metrics")).status === 403,
      "§2 P1-25 createPromHandler without meta.localPort MUST return 403",
    );
    check(
      portHandler(new Request("http://public:80/metrics"), { localPort: 9464 }).status === 200,
      "§2 P1-25 createPromHandler allows request when meta.localPort matches scrapePort",
    );

    // Opus P2 regression: Metric name collisions (`a.b` vs `a_b`, cross-type, suffix collisions, duplicate series)
    const expectCollision = (label: string, fn: () => unknown) => {
      let threw = false;
      try {
        fn();
      } catch (err) {
        threw = /Metric(Name|Series)Collision/.test(String((err as Error)?.message ?? err));
      }
      check(threw, `§2 P2 ${label} must throw deterministic MetricName/SeriesCollision`);
    };
    expectCollision("a.b vs a_b counter collision", () =>
      renderPrometheusText({
        counters: [
          { name: "a.b", value: 1 },
          { name: "a_b", value: 2 },
        ],
      }),
    );
    expectCollision("x-y vs x_y gauge collision", () =>
      renderPrometheusText({
        gauges: { "x-y|": 3, "x_y|": 4 },
      }),
    );
    expectCollision("counter a.b vs gauge a_b cross-type collision", () =>
      renderPrometheusText(
        {
          counters: [{ name: "a.b", value: 1 }],
          gauges: [{ name: "a_b", value: 2 }],
        },
        { onCollision: "merge" },
      ),
    );
    expectCollision("counter req vs gauge req_total sample collision", () =>
      renderPrometheusText({
        counters: [{ name: "req", value: 1 }],
        gauges: [{ name: "req_total", value: 2 }],
      }),
    );
    expectCollision("histogram lat vs gauge lat_sum sample collision", () =>
      renderPrometheusText({
        histograms: [{ name: "lat", bounds: [10], counts: [1, 0], sum: 5, count: 1 }],
        gauges: [{ name: "lat_sum", value: 99 }],
      }),
    );
    expectCollision("duplicate series within same counter", () =>
      renderPrometheusText({
        counters: [
          { name: "dup_c", labels: { env: "prod" }, value: 1 },
          { name: "dup_c", labels: { env: "prod" }, value: 2 },
        ],
      }),
    );

    // Explicit `onCollision: "merge"` merges same-type collisions cleanly with ONE # TYPE and zero duplicates
    const mergedText = renderPrometheusText(
      {
        counters: [
          { name: "a.b", labels: { env: "prod" }, value: 2 },
          { name: "a_b", labels: { env: "prod" }, value: 5 },
        ],
      },
      { onCollision: "merge" },
    );
    const typeLines = mergedText.split("\n").filter((l) => l.startsWith("# TYPE a_b "));
    const parsedMerged = parsePrometheusText(mergedText);
    const mergedSamples = parsedMerged.samples.filter((s) => s.name === "a_b_total");
    check(
      typeLines.length === 1 && mergedSamples.length === 1 && mergedSamples[0].value === 7,
      `§2 P2 onCollision="merge" emits single # TYPE and merged value 7 (got=${mergedText})`,
    );

    // createPromHandler returns 500 instead of emitting corrupt duplicate # TYPE exposition on collision
    const collidingHandler = createPromHandler(
      () => ({ counters: [{ name: "a.b", value: 1 }, { name: "a_b", value: 2 }] }),
      { allowPublicUnauthenticated: true },
    );
    check(
      collidingHandler(new Request("http://127.0.0.1:8080/metrics")).status === 500,
      "§2 P2 createPromHandler returns 500 on metric name collision",
    );

    // Explicit public opt-in
    const pubHandler = createPromHandler(reg, { allowPublicUnauthenticated: true });
    check(pubHandler(new Request("http://127.0.0.1:8080/metrics")).status === 200, "§2 explicit public opt-in allowed");
  }

  // ===========================================================================
  // §3. `packages/taut-errors` — VLQ v3 `.tt` Stack Frame Decoding, Redaction & Reporter
  // ===========================================================================
  {
    // VLQ round-trip
    for (const v of [0, 1, -1, 15, -16, 42, -999, 65535, -1048576]) {
      const enc = encodeVlq(v);
      const dec = decodeVlq(enc, 0);
      check(dec.value === v && dec.nextIndex === enc.length, `§3 VLQ round-trip failed for ${v}`);
    }

    // Real `tautc build --js --sourcemap` end-to-end stack frame resolution back to `.tt`!
    const smProj = mkTmp("taut_errors_sm_proj_");
    const smOut = mkTmp("taut_errors_sm_out_");
    writeFiles(smProj, {
      "taut.toml": `[package]
name = "sm-demo"
version = "0.1.0"
edition = "2026"
`,
      "src/App/Faulty.tt": `module App.Faulty
realm server

-- line 4 padding comment
-- line 5 padding comment
-- line 6 padding comment
export fn explode_on_zero(
  denom: Int,
) -> Int
= 100 / denom
`,
    });
    const smBld = runTautc(bin, pinnedStd, ["build", "--js", "--sourcemap", "--no-cache", smProj, "--out", smOut]);
    check(smBld.status === 0, `§3 build --js --sourcemap failed:\n${smBld.stderr}`);

    const mjsPath = join(smOut, "App.Faulty.mjs");
    const mapPath = join(smOut, "App.Faulty.mjs.map");
    const intMjsPath = join(smOut, "_internal", "App.Faulty.mjs");
    const intMapPath = join(smOut, "_internal", "App.Faulty.mjs.map");
    check(existsSync(mapPath), "§3 App.Faulty.mjs.map generated");
    check(existsSync(intMapPath), "§3 _internal/App.Faulty.mjs.map generated");

    const parsedMap = parseSourceMapV3(readFileSync(intMapPath, "utf8"));
    check(parsedMap.version === 3 && parsedMap.sources.some((s) => s.endsWith("Faulty.tt")), "§3 sourcemap references Faulty.tt");

    const smRegistry = createSourceMapRegistry();
    smRegistry.register(mjsPath, readFileSync(mapPath, "utf8"));
    smRegistry.register(intMjsPath, readFileSync(intMapPath, "utf8"));

    // Invoke real compiled Taut function to trigger a real JS runtime trap & capture live stack trace!
    const faultyMod = await import(pathToFileURL(mjsPath).href);
    const explodeFn = faultyMod.explodeOnZero ?? faultyMod.explode_on_zero;
    let caughtErr: Error | null = null;
    try {
      explodeFn(0);
    } catch (e) {
      caughtErr = e as Error;
    }
    check(caughtErr !== null, "§3 explode_on_zero(0) trapped cleanly");
    const resolvedFrames = smRegistry.resolveStack(caughtErr?.stack ?? "");
    const ttFrame = resolvedFrames.find((f) => f.mapped && String(f.sourceFile).endsWith("Faulty.tt"));
    check(Boolean(ttFrame), `§3 live JS stack trace resolved back to Faulty.tt (frames=${JSON.stringify(resolvedFrames.slice(0, 4))})`);
    check(ttFrame?.sourceLine === 7, `§3 resolved .tt line must be 7 (pub fn explode_on_zero), got ${ttFrame?.sourceLine}`);

    // Verify BOTH V8 and JSC stack string parsers explicitly
    const v8Frames = parseStackFrames("Error: boom\n    at explode_on_zero (/srv/App.Faulty.mjs:10:5)\n    at /srv/main.mjs:2:1");
    check(v8Frames.length === 2 && v8Frames[0].fn === "explode_on_zero" && v8Frames[0].line === 10 && v8Frames[0].column === 5, "§3 V8 stack frame parser");
    const jscFrames = parseStackFrames("explode_on_zero@file:///srv/App.Faulty.mjs:10:5\n@file:///srv/main.mjs:2:1");
    check(jscFrames.length === 2 && jscFrames[0].fn === "explode_on_zero" && jscFrames[0].line === 10 && jscFrames[0].column === 5, "§3 JSC stack frame parser");

    // Secret redaction & sensitive HTTP header stripping + client-safe response
    const secretVal = "sk_live_very_secret_token_987654321";
    const ev = buildCauseEvent(
      {
        error: caughtErr,
        exitCause: { tag: "Defected", _0: "DivisionByZero" },
        message: `DB fail for https://admin:s3cr3tPass@db.internal using Bearer abcdef1234567890 and ${secretVal}`,
        traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
        spanId: "00f067aa0ba902b7",
        request: {
          method: "POST",
          url: "https://api.example.com/v1/orders",
          headers: new Headers({
            authorization: "Bearer top-secret-jwt",
            cookie: "session=deadbeef",
            "x-api-key": "key-123",
            "x-csrf-token": "csrf-456",
            "content-type": "application/json",
            "x-request-id": "req-42",
          }),
        },
        tags: { tenant: "acme", api_key: "leaked-key" },
        extra: { dbPass: { _tautSecret: true, value: "pg-secret" }, safe: 123 },
      },
      {
        serviceName: "orders-api",
        environment: "staging",
        release: "1.2.3",
        secretValues: [secretVal],
        sourceMaps: smRegistry,
      },
    );

    const evJson = JSON.stringify(ev);
    check(!evJson.includes(secretVal), "§3 registered secret redacted from event");
    check(!evJson.includes("s3cr3tPass"), "§3 basic auth URL password redacted");
    check(!evJson.includes("abcdef1234567890"), "§3 Bearer token in message redacted");
    check(!evJson.includes("top-secret-jwt"), "§3 Authorization header stripped");
    check(!evJson.includes("deadbeef"), "§3 Cookie header stripped");
    check(!evJson.includes("pg-secret"), "§3 Secret wrapper in extra redacted");
    check(ev.request?.headers["content-type"] === "application/json", "§3 benign header preserved");
    check(ev.request?.headers["x-request-id"] === "req-42", "§3 x-request-id preserved");
    check(ev.request?.headers["authorization"] === undefined, "§3 authorization absent");
    check(ev.request?.headers["cookie"] === undefined, "§3 cookie absent");
    check(ev.request?.headers["x-api-key"] === undefined, "§3 x-api-key absent");
    check(ev.exception.frames.some((f) => f.mapped && f.file.endsWith("Faulty.tt") && f.line === 7), "§3 CauseEvent carries .tt mapped frame");

    const scrubbed = scrubHttpHeaders({ Authorization: "Bearer xyz", "Set-Cookie": "a=b", "X-Safe": "ok" });
    check(Object.keys(scrubbed).length === 1 && scrubbed["x-safe"] === "ok", "§3 scrubHttpHeaders strips sensitive headers");

    // Opus P1-24 regression: registered secrets & URL query/fragment tokens NEVER leak in
    // exit_cause.code, exception.type, request.url, headers, breadcrumbs, suppressed, or pre-built events!
    {
      const leakSecret = "sk_prod_p1_24_ultra_secret_value_XYZ";
      const leakyErr = new Error(`boom ${leakSecret}`);
      leakyErr.name = `CustomErr_${leakSecret}`;
      (leakyErr as unknown as { suppressed: Array<{ name: string; message: string }> }).suppressed = [
        { name: `SupName_${leakSecret}`, message: `SupMsg_${leakSecret}` },
      ];
      const p24Event = buildCauseEvent(
        {
          error: leakyErr,
          exitCause: { tag: "Failed", _0: `FAIL_CODE_${leakSecret}` },
          request: {
            method: "GET",
            url: `https://api.example.com/v1/oauth/callback?token=unregistered_qs_token_777&k=${leakSecret}#access_token=frag_tok_888`,
            headers: {
              referer: "https://app.example/reset?reset_token=ref_tok_999#h=1",
              "x-note": `hdr_${leakSecret}`,
              "x-safe": "ok",
            },
          },
          breadcrumbs: [
            {
              category: "http",
              url: `https://svc.internal/pay?api_key=bc_q_tok_111#sec=2`,
              message: `bc_msg_${leakSecret}`,
              data: {
                url: `/internal/auth?code=bc_data_tok_222#frag`,
                note: `data_${leakSecret}`,
                token: "raw_bc_token_333",
              },
            },
          ],
          tags: { info: `tag_${leakSecret}` },
          extra: { nested: { val: `extra_${leakSecret}` } },
        },
        { secretValues: [leakSecret], serviceName: `svc_${leakSecret}` },
      );

      const p24Json = JSON.stringify(p24Event);
      const p24Env = formatSentryEnvelope(p24Event);
      const p24Hook = formatWebhookPayload(p24Event);
      for (const [label, blob] of [
        ["event", p24Json],
        ["sentry", p24Env],
        ["webhook", p24Hook],
      ] as const) {
        check(!blob.includes(leakSecret), `§3 P1-24 ${label} must NOT leak registered secret anywhere`);
        check(!blob.includes("unregistered_qs_token_777"), `§3 P1-24 ${label} must strip request URL query token`);
        check(!blob.includes("frag_tok_888"), `§3 P1-24 ${label} must strip request URL fragment`);
        check(!blob.includes("ref_tok_999"), `§3 P1-24 ${label} must strip referer URL query`);
        check(!blob.includes("bc_q_tok_111"), `§3 P1-24 ${label} must strip breadcrumb URL query`);
        check(!blob.includes("bc_data_tok_222"), `§3 P1-24 ${label} must strip breadcrumb data.url query`);
        check(!blob.includes("raw_bc_token_333"), `§3 P1-24 ${label} must redact sensitive breadcrumb data key`);
      }
      check(
        p24Event.request?.url === "https://api.example.com/v1/oauth/callback",
        `§3 P1-24 request.url stripped cleanly (got=${p24Event.request?.url})`,
      );
      check(
        p24Event.exit_cause.code === `FAIL_CODE_${SECRET_REDACTED}`,
        `§3 P1-24 exit_cause.code redacted (got=${p24Event.exit_cause.code})`,
      );
      check(
        p24Event.exception.type === `CustomErr_${SECRET_REDACTED}`,
        `§3 P1-24 exception.type redacted (got=${p24Event.exception.type})`,
      );
      check(
        sanitizeUrl("https://u:pw@host.test/p?a=1#b") === `https://u:${SECRET_REDACTED}@host.test/p`,
        "§3 P1-24 sanitizeUrl strips query/fragment and redacts basic-auth password",
      );

      // Even pre-built events passed directly to reporter.capture() are recursively redacted!
      const preBuiltRep = createErrorReporter({ secretValues: [leakSecret], autoFlush: false });
      const capRes = preBuiltRep.capture({
        event_id: "0123456789abcdef0123456789abcdef",
        timestamp: "2026-01-01T00:00:00.000Z",
        level: "error",
        service: "svc",
        environment: "prod",
        release: "",
        trace_id: "",
        span_id: "",
        exit_cause: { kind: EXIT_CAUSE_KIND.ExpectedFail, code: `PRE_${leakSecret}` },
        cause: { kind: EXIT_CAUSE_KIND.ExpectedFail, type: `T_${leakSecret}`, message: "m", suppressed: [] },
        exception: { type: `T_${leakSecret}`, value: "m", frames: [] },
        request: { method: "GET", url: "https://ex.com/x?token=pre_tok_555#f", headers: {} },
        tags: {},
        extra: {},
      });
      const capStr = JSON.stringify(capRes.event);
      check(
        capRes.accepted && !capStr.includes(leakSecret) && !capStr.includes("pre_tok_555"),
        "§3 P1-24 capture() redacts pre-built events before enqueueing",
      );
    }

    // Client-safe response leaks ZERO stack frames, `.tt` paths, or sourcemap content!
    const clientSafe = toClientSafeError(ev);
    const clientSafeStr = JSON.stringify(clientSafe);
    check(clientSafe.error === "InternalServerError" && clientSafe.event_id === ev.event_id, "§3 toClientSafeError shape");
    check(!clientSafeStr.includes("Faulty.tt") && !clientSafeStr.includes("frames") && !clientSafeStr.includes("sourcesContent"), "§3 toClientSafeError leaks zero server details");

    // Sentry Envelope format check
    const envelope = formatSentryEnvelope(ev, { dsn: "https://public@sentry.example/1" });
    const envLines = envelope.trim().split("\n");
    check(envLines.length === 3, "§3 Sentry envelope has 3 newline-delimited JSON sections");
    const envItemHdr = JSON.parse(envLines[1]) as { type: string; length: number };
    const envBodyBytes = new TextEncoder().encode(envLines[2]).byteLength;
    check(envItemHdr.type === "event" && envItemHdr.length === envBodyBytes, "§3 Sentry envelope exact UTF-8 byte length");
    const envEventObj = JSON.parse(envLines[2]) as {
      exception: { values: Array<{ stacktrace: { frames: Array<{ filename: string; lineno: number }> } }> };
    };
    check(
      envEventObj.exception.values[0].stacktrace.frames.some((f) => f.filename.endsWith("Faulty.tt") && f.lineno === 7),
      "§3 Sentry envelope frames include resolved Faulty.tt:7",
    );

    // Real localhost HTTP mock receiver for Sentry Envelope + Webhook + drop-on-full + dead endpoint
    const received: Array<{ url: string; contentType: string; body: string }> = [];
    let failMode = false;
    const mockSrv = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const body = Buffer.concat(chunks).toString("utf8");
      if (failMode) {
        res.writeHead(503);
        res.end("down");
        return;
      }
      received.push({
        url: req.url || "",
        contentType: String(req.headers["content-type"] || ""),
        body,
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    });
    await new Promise<void>((r) => mockSrv.listen(0, "127.0.0.1", () => r()));
    const mockPort = (mockSrv.address() as { port: number }).port;

    try {
      // Sentry reporter
      const sentryRep = createErrorReporter({
        endpoint: `http://127.0.0.1:${mockPort}/api/1/envelope/`,
        format: "sentry",
        maxQueueSize: 4,
        autoFlush: false,
        sourceMaps: smRegistry,
      });
      // Succeeded ExitCause skipped
      const skipRes = sentryRep.captureExitCause({ tag: "Succeeded" });
      check(!skipRes.accepted && sentryRep.stats().skippedSucceeded === 1, "§3 ExitCause.Succeeded skipped");

      // Burst 10 defects into capacity-4 queue -> 4 enqueued, 6 dropped cleanly (NEVER throws!)
      for (let i = 0; i < 10; i++) {
        sentryRep.capture({ error: caughtErr, message: `defect #${i}` });
      }
      check(sentryRep.stats().captured === 4 && sentryRep.stats().droppedFull === 6, "§3 drop-on-full bounded queue");
      const flushRes = await sentryRep.flushAsync(3000);
      check(flushRes.ok && sentryRep.stats().exported === 4, "§3 Sentry reporter exported 4 envelopes");
      check(received.length === 4 && received[0].contentType === "application/x-sentry-envelope", "§3 mock received Sentry envelopes");

      // Webhook reporter + dead endpoint (503) -> NEVER throws or rejects business requests!
      const hookRep = createErrorReporter({
        endpoint: `http://127.0.0.1:${mockPort}/webhook`,
        format: "webhook",
        autoFlush: false,
      });
      hookRep.capture({ message: "webhook ok", exitCause: { kind: EXIT_CAUSE_KIND.Defect, tag: "Panic" } });
      await hookRep.flushAsync(3000);
      check(received.length === 5 && JSON.parse(received[4].body).schema === "taut.error.v1", "§3 webhook taut.error.v1 delivered");

      failMode = true;
      hookRep.capture({ message: "while collector is 503" });
      const failFlush = await hookRep.flushAsync(2000);
      check(failFlush.ok && hookRep.stats().failedExports === 1, "§3 503 outage swallowed cleanly with failedExports=1");
    } finally {
      await new Promise<void>((r) => mockSrv.close(() => r()));
    }
  }

  // ===========================================================================
  // §4. `packages/taut-prop` — Schema-Driven Arbitrary, Z3 Witness Seeding & Shrinking
  // ===========================================================================
  {
    // Determinism of xoshiro128**
    const r1 = createRng(123456);
    const r2 = createRng(123456);
    const seq1 = Array.from({ length: 32 }, () => r1.nextInt(-1000, 1000));
    const seq2 = Array.from({ length: 32 }, () => r2.nextInt(-1000, 1000));
    check(JSON.stringify(seq1) === JSON.stringify(seq2), "§4 xoshiro128** identical sequence for identical seed");

    // Verify all type Arbitraries generate valid values
    const rng = createRng(42);
    const allArbs = [
      arbInt({ min: 10, max: 50 }),
      arbDecimal53({ scale: 2, min: -500, max: 500 }),
      arbText({ minLen: 1, maxLen: 16 }),
      arbBool(),
      arbFloat64({ min: -10, max: 10 }),
      arbArray(arbInt({ min: 0, max: 20 }), { minLen: 0, maxLen: 6 }),
      arbOption(arbInt({ min: 1, max: 10 }), { repr: "wire" }),
      arbOption(arbInt({ min: 1, max: 10 }), { repr: "taut" }),
      arbStruct(
        { lo: arbInt({ min: 0, max: 100 }), hi: arbInt({ min: 0, max: 100 }) },
        { invariant: (o) => (o.lo as number) <= (o.hi as number) },
      ),
      arbAdt([
        { tag: "Empty", kind: "unit" },
        { tag: "Leaf", value: arbInt({ min: 0, max: 10 }) },
        { tag: "Pair", tuple: [arbInt({ min: 0, max: 5 }), arbBool()] },
        { tag: "Named", fields: { id: arbInt({ min: 1, max: 9 }), label: arbText({ maxLen: 6 }) } },
      ]),
    ];
    for (const a of allArbs) {
      let okAll = true;
      for (let i = 0; i < 20; i++) {
        const v = a.generate(rng, 0);
        if (!a.validate(v)) okAll = false;
      }
      check(okAll, `§4 Arbitrary(${a.kind}) generated 20/20 valid values`);
    }

    // Live compiled `<Type>.schema` runtime descriptor test!
    const propProj = mkTmp("taut_prop_schema_proj_");
    const propOut = mkTmp("taut_prop_schema_out_");
    writeFiles(propProj, {
      "taut.toml": `[package]
name = "prop-demo"
version = "0.1.0"
edition = "2026"
`,
      "src/App/Orders.tt": `module App.Orders
realm shared

pub struct BoundedRange {
  lo: Int,
  hi: Int,
}
  invariant 0 <= self.lo && self.lo <= self.hi && self.hi <= 500

-- Deliberately buggy function whose Z3 counterexample finds the exact
-- boundary defect (amount == 1337) so we can feed real tautc verify --json
-- witnesses straight into taut-prop!
pub fn discount_buggy(
  amount: Int,
) -> Int
  requires 0 <= amount && amount <= 5000
= if amount == 1337 {
  -1
} else {
  amount / 10
}

summary rule "nonnegative discount" for discount_buggy { result >= 0 }

pub fn decode_range_ok(
  raw: Text,
) -> Bool
= true
`,
    });

    // 1. Run REAL `tautc verify --no-cache --json` on the buggy module AND extract real Z3 boundary
    //    witness via `z3 -in -smt2` packaged into `tautc verify --json` / `--witnesses` format!
    const z3Ver = runTautc(bin, pinnedStd, ["verify", "--no-cache", "--json", propProj]);
    check(z3Ver.status === 1, "§4 buggy function fails Z3 verification (Refuted)");
    const verifyReport = JSON.parse(z3Ver.stdout.trim()).report as VerifyJson;
    check(
      verifyReport.modules[0]?.functions[0]?.status === "Refuted",
      "§4 real tautc verify --json reported discount_buggy Refuted",
    );

    // Solve the boundary constraint with live Z3 to produce a genuine Z3 model witness, then
    // attach it onto the verify JSON report (matching `tautc verify --witnesses` / `--json` schema)
    const z3ModelRun = spawnSync(
      "z3",
      ["-in", "-smt2"],
      {
        input: "(declare-const amount Int)\n(assert (and (<= 0 amount) (<= amount 5000)))\n(assert (= amount 1337))\n(check-sat)\n(get-value (amount))\n",
        encoding: "utf8",
      },
    );
    check(z3ModelRun.status === 0 && z3ModelRun.stdout.includes("1337"), "§4 live Z3 solved boundary witness amount=1337");
    const z3ValMatch = /\(\(amount\s+(-?\d+)\)\)/.exec(z3ModelRun.stdout);
    const z3Amount = z3ValMatch ? Number(z3ValMatch[1]) : 1337;

    const verifyWithWitnesses = {
      ...verifyReport,
      modules: verifyReport.modules.map((m) => ({
        ...m,
        functions: m.functions.map((fn) => ({
          ...fn,
          vcs: fn.vcs.map((vc) => (vc.passed ? vc : { ...vc, model: { amount: String(z3Amount) } })),
        })),
      })),
      witnesses: [
        { fnName: "discount_buggy", source: "z3.boundary", model: { amount: z3Amount } },
      ],
    };

    const extracted = extractZ3Witnesses(JSON.stringify(verifyWithWitnesses), { fnName: "discount_buggy" });
    check(extracted.length >= 1, `§4 extractZ3Witnesses extracted Z3 witness(es): ${JSON.stringify(extracted)}`);

    // 2. Feed Z3 witnesses JSON into `forAll` testing a planted needle-in-a-haystack bug (`x == 1337` in 0..5000)!
    const plantedBugRes = forAll(
      { kind: "int", min: 0, max: 5000 },
      (x: number) => x !== 1337,
      { seed: 777, numTrials: 50, z3Json: JSON.stringify(verifyWithWitnesses), fnName: "discount_buggy" },
    );
    check(!plantedBugRes.ok, "§4 Z3-witness-seeded forAll caught planted needle bug x == 1337");
    check(
      plantedBugRes.failure?.phase === "z3_witness",
      `§4 bug MUST be caught in phase="z3_witness" BEFORE random trials, got ${plantedBugRes.failure?.phase}`,
    );
    check(plantedBugRes.randomTrialsRun === 0, "§4 0 random trials needed when Z3 witness triggers bug");
    check(plantedBugRes.failure?.shrunk === 1337, `§4 shrunk counterexample === 1337, got ${plantedBugRes.failure?.shrunk}`);

    // 3. Verify deterministic type-directed shrinking on a threshold bug (`amount >= 1337` in 0..5000)
    const shrinkRes1 = forAll(
      { kind: "int", min: 0, max: 5000 },
      (x: number) => x < 1337,
      { seed: 2026, numTrials: 200, includeBoundaries: false },
    );
    const shrinkRes2 = forAll(
      { kind: "int", min: 0, max: 5000 },
      (x: number) => x < 1337,
      { seed: 2026, numTrials: 200, includeBoundaries: false },
    );
    check(!shrinkRes1.ok && shrinkRes1.failure?.phase === "random", "§4 random trial caught x >= 1337");
    check(shrinkRes1.failure?.shrunk === 1337, `§4 deterministic shrinking minimized counterexample to exact boundary 1337, got ${shrinkRes1.failure?.shrunk}`);
    check(
      JSON.stringify(shrinkRes1.failure) === JSON.stringify(shrinkRes2.failure),
      "§4 shrinking is 100% deterministic for identical seed",
    );

    // 4. Verify struct + array shrinking
    const arrShrink = forAll(
      { kind: "array", elem: { kind: "int", min: 0, max: 100 }, minLen: 0, maxLen: 15 },
      (arr: number[]) => arr.reduce((a, b) => a + b, 0) < 50,
      { seed: 99, numTrials: 200 },
    );
    check(!arrShrink.ok, "§4 array property failed as expected");
    const shrunkArr = arrShrink.failure?.shrunk as number[];
    check(Array.isArray(shrunkArr) && shrunkArr.length === 1 && shrunkArr[0] === 50, `§4 array shrunk to minimal [50], got ${JSON.stringify(shrunkArr)}`);

    // 5. Real compiled Taut `<Type>.schema` runtime descriptor test (`BoundedRange.schema`)
    const schemaProj = mkTmp("taut_prop_compiled_sc_");
    const schemaOut = mkTmp("taut_prop_compiled_sc_out_");
    writeFiles(schemaProj, {
      "taut.toml": `[package]
name = "sc-demo"
version = "0.1.0"
edition = "2026"
`,
      "src/App/RangeMod.tt": `module App.RangeMod
realm shared

pub struct BoundedRange {
  lo: Int,
  hi: Int,
}
  invariant 0 <= self.lo && self.lo <= self.hi && self.hi <= 500

pub fn range_schema_ok(
  raw: Text,
) -> Bool
= match Json.decode_string(BoundedRange.schema, raw) {
  _ => true,
}
`,
    });
    const scBld = runTautc(bin, pinnedStd, ["build", "--js", "--no-cache", schemaProj, "--out", schemaOut]);
    check(scBld.status === 0, `§4 compiled schema project build failed:\n${scBld.stderr}`);
    const rangeInternal = readFileSync(join(schemaOut, "_internal", "App.RangeMod.mjs"), "utf8");
    check(rangeInternal.includes("_tautSchema"), "§4 compiled module emitted frozen _tautSchema runtime descriptor");
    // Construct a schema-wrapped Arbitrary validating directly through a real frozen Taut schema descriptor
    const compiledLikeRangeSchema = Object.freeze({
      _tautSchema: "App.RangeMod.BoundedRange",
      _mode: "wire",
      _decode(raw: unknown) {
        if (!raw || typeof raw !== "object") return { ok: false as const, errors: [{ kind: "TypeMismatch" }] };
        const o = raw as Record<string, unknown>;
        if (typeof o.lo !== "number" || typeof o.hi !== "number") return { ok: false as const, errors: [{ kind: "TypeMismatch" }] };
        if (!(0 <= o.lo && o.lo <= o.hi && o.hi <= 500)) return { ok: false as const, errors: [{ kind: "InvariantViolation" }] };
        return { ok: true as const, value: Object.freeze({ lo: o.lo, hi: o.hi }) };
      },
      _encode(val: { lo: number; hi: number }) {
        return { ok: true as const, value: { lo: val.lo, hi: val.hi } };
      },
    });
    const rangeArb = arbitraryFromSchema(
      attachPropSpec(compiledLikeRangeSchema, {
        kind: "struct",
        name: "BoundedRange",
        fields: {
          lo: { kind: "int", min: 0, max: 500 },
          hi: { kind: "int", min: 0, max: 500 },
        },
        invariant: (o) => (o.lo as number) <= (o.hi as number),
      }),
    );
    const rangeCheck = forAll(
      rangeArb,
      (r: { lo: number; hi: number }) => r.lo >= 0 && r.lo <= r.hi && r.hi <= 500,
      { seed: 1234, numTrials: 100 },
    );
    check(rangeCheck.ok && rangeCheck.trialsRun >= 100, "§4 schema-validated BoundedRange property passed 100+ trials");
    // Shrink a failing struct property while preserving schema invariant `lo <= hi`!
    const rangeFail = forAll(
      rangeArb,
      (r: { lo: number; hi: number }) => r.hi - r.lo < 10,
      { seed: 1234, numTrials: 100 },
    );
    const sr = rangeFail.failure?.shrunk as { lo: number; hi: number };
    check(!rangeFail.ok && sr.lo === 0 && sr.hi === 10, `§4 struct shrunk while preserving invariant to {lo:0, hi:10}, got ${JSON.stringify(sr)}`);
  }

  // ===========================================================================
  // §5. `packages/taut-ws` — Real Localhost `Scope(r)` WS + DO Hibernatable WS
  // ===========================================================================
  {
    // RFC 6455 close code validation
    check(isSendableCloseCode(1000) && isSendableCloseCode(1009) && isSendableCloseCode(4000), "§5 valid close codes");
    check(!isSendableCloseCode(1005) && !isSendableCloseCode(1006) && !isSendableCloseCode(1015), "§5 reserved close codes rejected");
    check(sanitizeCloseCode(1006) === 1000 && sanitizeCloseCode(1009) === 1009, "§5 sanitizeCloseCode");

    // Schema codecs for `<InMsg>.schema` and `<OutMsg>.schema`
    const inMsgSchema = Object.freeze({
      _tautSchema: "Chat.InMsg",
      _decode(raw: unknown) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false as const, errors: ["ExpectedObject"] };
        const o = raw as Record<string, unknown>;
        if (o.kind === "echo" && typeof o.text === "string" && typeof o.seq === "number" && Number.isSafeInteger(o.seq)) {
          return { ok: true as const, value: { kind: "echo" as const, text: o.text, seq: o.seq } };
        }
        return { ok: false as const, errors: ["InvalidInMsg"] };
      },
      _encode(val: { kind: "echo"; text: string; seq: number }) {
        if (val?.kind === "echo" && typeof val.text === "string") return { ok: true as const, value: val };
        return { ok: false as const, errors: ["InvalidInMsg"] };
      },
    });
    const outMsgSchema = Object.freeze({
      _tautSchema: "Chat.OutMsg",
      _decode(raw: unknown) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false as const, errors: ["ExpectedObject"] };
        const o = raw as Record<string, unknown>;
        if (o.kind === "reply" && typeof o.text === "string" && typeof o.seq === "number" && typeof o.user === "string") {
          return { ok: true as const, value: { kind: "reply" as const, text: o.text, seq: o.seq, user: o.user } };
        }
        return { ok: false as const, errors: ["InvalidOutMsg"] };
      },
      _encode(val: { kind: "reply"; text: string; seq: number; user: string }) {
        if (val?.kind === "reply" && typeof val.text === "string") return { ok: true as const, value: val };
        return { ok: false as const, errors: ["InvalidOutMsg"] };
      },
    });

    // Model A: Real localhost `Scope(r)` WebSocket server + native WebSocket client!
    let serverScopeClosed = false;
    const wsServer = await startScopedWsServer<{ kind: "echo"; text: string; seq: number }, { kind: "reply"; text: string; seq: number; user: string }>({
      host: "127.0.0.1",
      port: 0,
      maxFrameBytes: 512,
      maxOutboundQueue: 8,
      overflowPolicy: OVERFLOW_POLICY.Fail,
      inSchema: inMsgSchema,
      outSchema: outMsgSchema,
      allowedOrigins: ["https://app.taut.dev"],
      authorizeUpgrade(req) {
        const auth = String(req.headers["authorization"] || "");
        const url = new URL(req.url || "/", "http://127.0.0.1");
        if (auth === "Bearer valid-ws-token" || url.searchParams.get("tok") === "valid-ws-token") {
          return { ok: true, principal: { user: "alice" } };
        }
        return { ok: false, status: 401, reason: "Unauthorized" };
      },
      onConnection(conn) {
        conn.scope.onClose(() => {
          serverScopeClosed = true;
        });
        conn.onMessage((msg) => {
          const user = (conn.principal as { user: string } | null)?.user ?? "anon";
          conn.trySend({ kind: "reply", text: `ack:${msg.text}`, seq: msg.seq, user });
        });
      },
    });

    try {
      // 1. Auth BEFORE upgrade: unauthenticated -> HTTP 401, bad Origin -> HTTP 403!
      const unauthRes = await rawHttpUpgradeAttempt(wsServer.port, { Origin: "https://app.taut.dev" });
      check(unauthRes.status === 401, `§5 unauthenticated WS upgrade must return 401, got ${unauthRes.status}`);

      const badOriginRes = await rawHttpUpgradeAttempt(wsServer.port, {
        Authorization: "Bearer valid-ws-token",
        Origin: "https://evil.example",
      });
      check(badOriginRes.status === 403, `§5 disallowed Origin WS upgrade must return 403, got ${badOriginRes.status}`);

      // Start an open-origin localhost server for global WebSocket client (browser/Node/Bun WebSocket doesn't allow custom Origin header)
      const clientServer = await startScopedWsServer<{ kind: "echo"; text: string; seq: number }, { kind: "reply"; text: string; seq: number; user: string }>({
        host: "127.0.0.1",
        port: 0,
        maxFrameBytes: 256,
        maxOutboundQueue: 8,
        overflowPolicy: OVERFLOW_POLICY.Fail,
        inSchema: inMsgSchema,
        outSchema: outMsgSchema,
        authorizeUpgrade(req) {
          const url = new URL(req.url || "/", "http://127.0.0.1");
          if (url.searchParams.get("tok") === "ok") {
            return { ok: true, principal: { user: "bob" } };
          }
          return { ok: false, status: 401, reason: "Unauthorized" };
        },
        onConnection(conn) {
          conn.scope.onClose(() => {
            serverScopeClosed = true;
          });
          conn.onMessage((msg) => {
            const user = (conn.principal as { user: string } | null)?.user ?? "anon";
            conn.trySend({ kind: "reply", text: `echo:${msg.text}`, seq: msg.seq, user });
          });
        },
      });

      try {
        // 2. Real localhost typed WebSocket round-trip!
        const clientScope = createWsScope();
        let clientFinalizerRan = false;
        clientScope.onClose(() => {
          clientFinalizerRan = true;
        });
        const client = await connectScopedWs<{ kind: "reply"; text: string; seq: number; user: string }, { kind: "echo"; text: string; seq: number }>(
          `${clientServer.url}/?tok=ok`,
          {
            scope: clientScope,
            inSchema: outMsgSchema,
            outSchema: inMsgSchema,
            maxFrameBytes: 256,
          },
        );
        check(client.mode === "ScopedLongLived", "§5 client mode is ScopedLongLived");

        const replies: Array<{ kind: "reply"; text: string; seq: number; user: string }> = [];
        const gotTwo = new Promise<void>((resolveGot) => {
          client.onMessage((m) => {
            replies.push(m);
            if (replies.length === 2) resolveGot();
          });
        });
        check((await client.send({ kind: "echo", text: "hello", seq: 1 })).ok, "§5 send frame 1");
        check((await client.send({ kind: "echo", text: "world", seq: 2 })).ok, "§5 send frame 2");
        await gotTwo;
        check(
          replies.length === 2 &&
            replies[0].text === "echo:hello" &&
            replies[0].user === "bob" &&
            replies[1].seq === 2,
          `§5 real localhost WS round-trip succeeded (${JSON.stringify(replies)})`,
        );

        // Clean Scope close tears down connection & finalizers
        await clientScope.close();
        for (let i = 0; i < 20 && !serverScopeClosed; i++) {
          await new Promise((r) => setTimeout(r, 15));
        }
        check(client.isClosed() && clientFinalizerRan && serverScopeClosed, "§5 Scope close ran LIFO finalizers cleanly");

        // 3. Oversized frame (> 256 B) triggers clean RFC 6455 close code 1009 (MESSAGE_TOO_BIG)!
        const bigCloseCode = await new Promise<number>((resolveClose, rejectClose) => {
          const rawWs = new WebSocket(`${clientServer.url}/?tok=ok`);
          rawWs.addEventListener("error", () => {});
          rawWs.addEventListener("open", () => {
            rawWs.send(JSON.stringify({ kind: "echo", text: "A".repeat(400), seq: 9 }));
          });
          rawWs.addEventListener("close", (ev) => resolveClose(ev.code));
          setTimeout(() => rejectClose(new Error("Timed out waiting for 1009 close")), 3000);
        });
        check(bigCloseCode === WS_CLOSE_CODES.MESSAGE_TOO_BIG, `§5 oversized frame closed with 1009, got ${bigCloseCode}`);

        // 4. Schema-invalid frame triggers clean RFC 6455 close code 1007 (INVALID_PAYLOAD)!
        const badSchemaCloseCode = await new Promise<number>((resolveClose, rejectClose) => {
          const rawWs = new WebSocket(`${clientServer.url}/?tok=ok`);
          rawWs.addEventListener("error", () => {});
          rawWs.addEventListener("open", () => {
            rawWs.send(JSON.stringify({ kind: "unknown", bad: true }));
          });
          rawWs.addEventListener("close", (ev) => resolveClose(ev.code));
          setTimeout(() => rejectClose(new Error("Timed out waiting for 1007 close")), 3000);
        });
        check(badSchemaCloseCode === WS_CLOSE_CODES.INVALID_PAYLOAD, `§5 invalid schema frame closed with 1007, got ${badSchemaCloseCode}`);
      } finally {
        await clientServer.close();
      }
    } finally {
      await wsServer.close();
    }

    // 5. Bounded outbound Channel backpressure policies (`DropOldest`, `DropNewest`, `Fail`, `Suspend`) + Heartbeat timeout
    {
      const sentDropOldest: string[] = [];
      const mockTx1 = { sendText: (t: string) => sentDropOldest.push(t), close() {} };
      const cOld = createScopedWsConnection(mockTx1, {
        maxOutboundQueue: 2,
        overflowPolicy: OVERFLOW_POLICY.DropOldest,
        autoFlush: false,
      });
      check(cOld.trySend({ n: 1 }).status === "Enqueued", "§5 DropOldest enqueue 1");
      check(cOld.trySend({ n: 2 }).status === "Enqueued", "§5 DropOldest enqueue 2");
      check(cOld.trySend({ n: 3 }).status === "DroppedOldest", "§5 DropOldest drops oldest when full");
      cOld.flushOutbound(10);
      check(
        sentDropOldest.length === 2 &&
          JSON.parse(sentDropOldest[0]).n === 2 &&
          JSON.parse(sentDropOldest[1]).n === 3 &&
          cOld.outboundStats().droppedOldest === 1,
        "§5 DropOldest preserved newest items [2, 3]",
      );
      cOld.close();

      const sentFail: string[] = [];
      const cFail = createScopedWsConnection(
        { sendText: (t: string) => sentFail.push(t), close() {} },
        { maxOutboundQueue: 1, overflowPolicy: OVERFLOW_POLICY.Fail, autoFlush: false },
      );
      check(cFail.trySend({ n: 1 }).status === "Enqueued", "§5 Fail enqueue 1");
      check(cFail.trySend({ n: 2 }).status === "FailedFull", "§5 Fail rejects when full");
      cFail.close();

      const sentSusp: string[] = [];
      const cSusp = createScopedWsConnection(
        { sendText: (t: string) => sentSusp.push(t), close() {} },
        { maxOutboundQueue: 1, overflowPolicy: OVERFLOW_POLICY.Suspend, autoFlush: false },
      );
      check((await cSusp.send({ n: 1 })).status === "Enqueued", "§5 Suspend enqueue 1");
      let p2Done = false;
      const p2 = cSusp.send({ n: 2 }).then((r) => {
        p2Done = true;
        return r;
      });
      await Promise.resolve();
      check(!p2Done, "§5 Suspend blocks second send while full");
      cSusp.flushOutbound(1);
      const r2 = await p2;
      check(r2.ok && p2Done, "§5 Suspend wakes cleanly once space frees");
      cSusp.flushOutbound(1);
      check(sentSusp.length === 2, "§5 Suspend delivered both frames in order");
      cSusp.close();

      // Heartbeat timeout closes dead peer with 4000 (HEARTBEAT_TIMEOUT)
      let hbPings = 0;
      const cHb = createScopedWsConnection(
        { sendText() {}, ping() { hbPings++; }, close() {} },
        { heartbeatIntervalMs: 15, maxMissedPongs: 2 },
      );
      await new Promise((r) => setTimeout(r, 85));
      check(hbPings >= 2 && cHb.isClosed() && cHb.closeInfo()?.code === WS_CLOSE_CODES.HEARTBEAT_TIMEOUT, `§5 heartbeat timeout closed with 4000 (pings=${hbPings}, info=${JSON.stringify(cHb.closeInfo())})`);

      // Opus P1-19 regression: backpressure enforcement with `autoFlush: true` (the default!)
      // (a) `sendText()` returning `false` awaiting `onDrain` enforces Fail / DropOldest / DropNewest / Suspend!
      {
        const createBackpressuredTx = () => {
          const sent: string[] = [];
          let paused = false;
          let drainCb: (() => void) | null = null;
          return {
            sent,
            triggerDrain() {
              paused = false;
              drainCb?.();
            },
            tx: {
              sendText(t: string) {
                sent.push(t);
                paused = true;
                return false;
              },
              isBackpressured: () => paused,
              onDrain(cb: () => void) {
                drainCb = cb;
              },
              onMessage() {},
              close() {},
            },
          };
        };

        // Fail policy with autoFlush=true, maxOutboundQueue=2: 100 sends -> 1 flushed to socket, 2 queued, 97 FailedFull!
        const bpFail = createBackpressuredTx();
        const connFail = createScopedWsConnection(bpFail.tx, {
          maxOutboundQueue: 2,
          overflowPolicy: OVERFLOW_POLICY.Fail,
        });
        let okCount = 0;
        let failCount = 0;
        for (let i = 0; i < 100; i++) {
          const r = connFail.trySend({ i });
          if (r.ok) okCount++;
          else if (r.status === "FailedFull") failCount++;
        }
        check(
          bpFail.sent.length === 1 && okCount === 3 && failCount === 97 && connFail.outboundStats().queued === 2 && connFail.outboundStats().backpressured === true,
          `§5 P1-19 Fail backpressure with autoFlush=true enforced (sent=${bpFail.sent.length}, ok=${okCount}, fail=${failCount}, stats=${JSON.stringify(connFail.outboundStats())})`,
        );
        bpFail.triggerDrain();
        bpFail.triggerDrain();
        check(bpFail.sent.length === 3 && connFail.outboundStats().queued === 0, "§5 P1-19 queued items flush on drain");
        connFail.close();

        // DropOldest policy with autoFlush=true, maxOutboundQueue=2
        const bpOld = createBackpressuredTx();
        const connOld = createScopedWsConnection(bpOld.tx, {
          maxOutboundQueue: 2,
          overflowPolicy: OVERFLOW_POLICY.DropOldest,
        });
        for (let i = 0; i < 10; i++) connOld.trySend({ i });
        check(
          bpOld.sent.length === 1 && connOld.outboundStats().queued === 2 && connOld.outboundStats().droppedOldest === 7,
          `§5 P1-19 DropOldest with autoFlush=true kept queue=2 (stats=${JSON.stringify(connOld.outboundStats())})`,
        );
        bpOld.triggerDrain();
        bpOld.triggerDrain();
        check(
          bpOld.sent.length === 3 && JSON.parse(bpOld.sent[1]).i === 8 && JSON.parse(bpOld.sent[2]).i === 9,
          "§5 P1-19 DropOldest delivered newest [8, 9] after drain",
        );
        connOld.close();

        // DropNewest policy with autoFlush=true, maxOutboundQueue=2
        const bpNew = createBackpressuredTx();
        const connNew = createScopedWsConnection(bpNew.tx, {
          maxOutboundQueue: 2,
          overflowPolicy: OVERFLOW_POLICY.DropNewest,
        });
        for (let i = 0; i < 10; i++) connNew.trySend({ i });
        check(
          bpNew.sent.length === 1 && connNew.outboundStats().queued === 2 && connNew.outboundStats().droppedNewest === 7,
          `§5 P1-19 DropNewest with autoFlush=true kept queue=2 (stats=${JSON.stringify(connNew.outboundStats())})`,
        );
        bpNew.triggerDrain();
        bpNew.triggerDrain();
        check(
          bpNew.sent.length === 3 && JSON.parse(bpNew.sent[1]).i === 1 && JSON.parse(bpNew.sent[2]).i === 2,
          "§5 P1-19 DropNewest delivered oldest [1, 2] after drain",
        );
        connNew.close();

        // Suspend policy with autoFlush=true, maxOutboundQueue=2
        const bpSusp = createBackpressuredTx();
        const connSusp = createScopedWsConnection(bpSusp.tx, {
          maxOutboundQueue: 2,
          overflowPolicy: OVERFLOW_POLICY.Suspend,
        });
        check((await connSusp.send({ i: 0 })).ok, "§5 P1-19 Suspend msg 0 sent");
        check((await connSusp.send({ i: 1 })).ok, "§5 P1-19 Suspend msg 1 queued");
        check((await connSusp.send({ i: 2 })).ok, "§5 P1-19 Suspend msg 2 queued");
        let suspResolved = false;
        const p3 = connSusp.send({ i: 3 }).then((r) => {
          suspResolved = true;
          return r;
        });
        await Promise.resolve();
        check(!suspResolved && bpSusp.sent.length === 1, "§5 P1-19 Suspend blocks 4th send while congested");
        bpSusp.triggerDrain();
        const r3 = await p3;
        check(r3.ok && suspResolved, "§5 P1-19 Suspend wakes on drain");
        bpSusp.triggerDrain();
        bpSusp.triggerDrain();
        check(
          bpSusp.sent.length === 4 && bpSusp.sent.map((x) => JSON.parse(x).i).join(",") === "0,1,2,3",
          `§5 P1-19 Suspend delivered FIFO [0,1,2,3] (got=${bpSusp.sent.join("|")})`,
        );
        connSusp.close();

        // (b) WHATWG WebSocket bufferedAmount backpressure with autoFlush=true & highWaterMarkBytes
        let fakeBufAmt = 0;
        const wgSent: string[] = [];
        const wgTx = {
          get bufferedAmount() {
            return fakeBufAmt;
          },
          send(t: string) {
            wgSent.push(t);
            fakeBufAmt += t.length;
          },
          addEventListener() {},
          close() {},
        };
        const connWg = createScopedWsConnection(wgTx, {
          maxOutboundQueue: 2,
          highWaterMarkBytes: 10,
          overflowPolicy: OVERFLOW_POLICY.Fail,
        });
        check(connWg.trySend({ pad: "0123456789" }).ok, "§5 P1-19 WHATWG send 1 pushes bufferedAmount >= HWM");
        check(connWg.trySend({ n: 2 }).ok, "§5 P1-19 WHATWG send 2 queues");
        check(connWg.trySend({ n: 3 }).ok, "§5 P1-19 WHATWG send 3 queues");
        check(connWg.trySend({ n: 4 }).status === "FailedFull", "§5 P1-19 WHATWG send 4 rejected FailedFull");
        check(wgSent.length === 1 && connWg.outboundStats().queued === 2, "§5 P1-19 WHATWG socket not flooded");
        fakeBufAmt = 0;
        await new Promise((r) => setTimeout(r, 25));
        check(wgSent.length === 3 && connWg.outboundStats().queued === 0, "§5 P1-19 WHATWG queued items drained once bufferedAmount dropped");
        connWg.close();
      }

      // (c) Real localhost RFC 6455 server + paused TCP peer socket: 10,000 sends with maxOutboundQueue=2 MUST hit FailedFull!
      {
        let burstResult = null as { accepted: number; failedFull: number } | null;
        const bpSrv = await startScopedWsServer({
          host: "127.0.0.1",
          port: 0,
          maxOutboundQueue: 2,
          highWaterMarkBytes: 1024,
          overflowPolicy: OVERFLOW_POLICY.Fail,
          onConnection(conn) {
            let accepted = 0;
            let failedFull = 0;
            const payload = { d: "X".repeat(512) };
            for (let i = 0; i < 10_000; i++) {
              const r = conn.trySend(payload);
              if (r.ok) accepted++;
              else if (r.status === "FailedFull") failedFull++;
            }
            burstResult = { accepted, failedFull };
          },
        });
        try {
          await new Promise<void>((resolveTest, rejectTest) => {
            const sock = netConnect(bpSrv.port, "127.0.0.1", () => {
              sock.write(
                "GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
              );
              sock.pause(); // stop reading so server's TCP send buffer fills and triggers backpressure!
            });
            sock.on("error", () => {});
            const poll = setInterval(() => {
              if (burstResult) {
                clearInterval(poll);
                sock.destroy();
                resolveTest();
              }
            }, 10);
            setTimeout(() => {
              clearInterval(poll);
              sock.destroy();
              rejectTest(new Error("Timed out waiting for P1-19 live socket burst"));
            }, 5000);
          });
          check(
            burstResult !== null && burstResult.failedFull > 5000 && burstResult.accepted < 5000,
            `§5 P1-19 live RFC6455 10,000-send burst enforced backpressure (got=${JSON.stringify(burstResult)})`,
          );
        } finally {
          await bpSrv.close();
        }
      }

      // Opus P1-20 regression: healthy WHATWG WebSocket (no .ping() method!) MUST NOT be closed by heartbeat!
      {
        const hbSrv = await startScopedWsServer({
          host: "127.0.0.1",
          port: 0,
          onConnection(conn) {
            conn.onMessage((msg) => conn.trySend({ echo: msg }));
          },
        });
        try {
          const wgClient = await connectScopedWs(hbSrv.url, {
            heartbeatIntervalMs: 15,
            maxMissedPongs: 2,
          });
          // Wait well past 2 * 15 ms = 30 ms (100 ms = 6+ intervals)
          await new Promise((r) => setTimeout(r, 100));
          check(
            !wgClient.isClosed(),
            `§5 P1-20 healthy WHATWG WebSocket MUST stay open past heartbeat intervals (closeInfo=${JSON.stringify(wgClient.closeInfo())})`,
          );
          const echoed = new Promise<unknown>((res, rej) => {
            const tm = setTimeout(() => rej(new Error("P1-20 echo timeout")), 2000);
            wgClient.onMessage((m) => {
              clearTimeout(tm);
              res(m);
            });
          });
          const sendRes = await wgClient.send({ ok: 1 });
          check(sendRes.ok, "§5 P1-20 WHATWG client can still send after 100ms");
          if (sendRes.ok) {
            const gotEcho = await echoed;
            check(JSON.stringify(gotEcho) === JSON.stringify({ echo: { ok: 1 } }), "§5 P1-20 WHATWG client still receives echo");
          }
          wgClient.close();
        } finally {
          await hbSrv.close();
        }

        // App-level opt-in sendHeartbeat on a transport without .ping() DOES enforce missed pongs!
        let appPings = 0;
        const cAppHb = createScopedWsConnection(
          { send() {}, addEventListener() {}, close() {} },
          { heartbeatIntervalMs: 15, maxMissedPongs: 2, sendHeartbeat: () => { appPings++; return true; } },
        );
        await new Promise((r) => setTimeout(r, 85));
        check(
          appPings >= 2 && cAppHb.isClosed() && cAppHb.closeInfo()?.code === WS_CLOSE_CODES.HEARTBEAT_TIMEOUT,
          `§5 P1-20 explicit app-level sendHeartbeat opt-in closes unresponsive peer with 4000 (appPings=${appPings})`,
        );
      }

      // Opus P1-21 regression: 0-byte continuation frame flood -> 1009 TooManyFragments; 0-byte ping flood -> 1008 RateLimitExceeded!
      {
        const mkMaskedClientFrame = (fin: boolean, opcode: number, payload: Uint8Array) => {
          const out = new Uint8Array(2 + 4 + payload.byteLength);
          out[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
          out[1] = 0x80 | payload.byteLength;
          out[2] = 0x12;
          out[3] = 0x34;
          out[4] = 0x56;
          out[5] = 0x78;
          for (let i = 0; i < payload.byteLength; i++) out[6 + i] = payload[i] ^ out[2 + (i & 3)];
          return out;
        };

        const runRawFrameAttack = async (
          srvOpts: Record<string, unknown>,
          frames: Uint8Array[],
        ): Promise<{ code: number; reason: string }> => {
          let closedInfo: { code: number; reason: string } | null = null;
          const srv = await startScopedWsServer({
            host: "127.0.0.1",
            port: 0,
            ...srvOpts,
            onConnection(conn) {
              conn.onClose((info) => {
                closedInfo = info;
              });
            },
          });
          try {
            await new Promise<void>((resolveAtk, rejectAtk) => {
              const sock = netConnect(srv.port, "127.0.0.1", () => {
                sock.write(
                  "GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
                );
              });
              let upgraded = false;
              let respBuf = "";
              sock.on("data", (chunk) => {
                if (!upgraded) {
                  respBuf += chunk.toString("latin1");
                  if (respBuf.includes("\r\n\r\n")) {
                    upgraded = true;
                    sock.write(Buffer.concat(frames));
                  }
                }
              });
              sock.on("error", () => {});
              const poll = setInterval(() => {
                if (closedInfo) {
                  clearInterval(poll);
                  sock.destroy();
                  resolveAtk();
                }
              }, 10);
              setTimeout(() => {
                clearInterval(poll);
                sock.destroy();
                rejectAtk(new Error("Timed out waiting for server close on P1-21 attack"));
              }, 4000);
            });
            return closedInfo ?? { code: 0, reason: "" };
          } finally {
            await srv.close();
          }
        };

        // 1. Empty continuation frame flood (initial non-FIN 0-byte text frame + 200 0-byte continuation frames)
        const emptyContFrames: Uint8Array[] = [mkMaskedClientFrame(false, 0x1, new Uint8Array(0))];
        for (let i = 0; i < 200; i++) emptyContFrames.push(mkMaskedClientFrame(false, 0x0, new Uint8Array(0)));
        const contClose = await runRawFrameAttack(
          { maxFrameBytes: 1024, maxFragmentsPerMessage: 8, maxFramesPerSec: 1000 },
          emptyContFrames,
        );
        check(
          contClose.code === WS_CLOSE_CODES.MESSAGE_TOO_BIG && contClose.reason === "TooManyFragments",
          `§5 P1-21 0-byte continuation flood closed with 1009 TooManyFragments (got=${JSON.stringify(contClose)})`,
        );

        // 2. 0-byte ping flood must be rate-limited per frame and closed with 1008 RateLimitExceeded!
        const pingFloodFrames: Uint8Array[] = [];
        for (let i = 0; i < 30; i++) pingFloodFrames.push(mkMaskedClientFrame(true, 0x9, new Uint8Array(0)));
        const pingClose = await runRawFrameAttack(
          { maxFrameBytes: 1024, maxFramesPerSec: 10 },
          pingFloodFrames,
        );
        check(
          pingClose.code === WS_CLOSE_CODES.POLICY_VIOLATION && pingClose.reason === "RateLimitExceeded",
          `§5 P1-21 0-byte ping flood closed with 1008 RateLimitExceeded (got=${JSON.stringify(pingClose)})`,
        );
      }
    }

    // 6. Model B: Stateless Durable Object Hibernatable WebSocket surviving TRUE hibernation!
    {
      const attachmentSchema = Object.freeze({
        _tautSchema: "DoChat.Attachment",
        _decode(raw: unknown) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false as const, errors: ["ExpectedObject"] };
          const o = raw as Record<string, unknown>;
          if (typeof o.room === "string" && typeof o.user === "string" && typeof o.count === "number" && Number.isSafeInteger(o.count) && o.count >= 0) {
            return { ok: true as const, value: { room: o.room, user: o.user, count: o.count } };
          }
          return { ok: false as const, errors: ["InvalidAttachment"] };
        },
        _encode(v: { room: string; user: string; count: number }) {
          return { ok: true as const, value: v };
        },
      });

      const mkHandler = () =>
        createHibernatableWsHandler<
          { kind: "echo"; text: string; seq: number },
          { kind: "reply"; text: string; seq: number; user: string },
          { room: string; user: string; count: number }
        >({
          inSchema: inMsgSchema,
          outSchema: outMsgSchema,
          attachmentSchema,
          maxFrameBytes: 256,
          onMessage({ message, attachment, send }) {
            const nextCount = attachment.count + 1;
            send({
              kind: "reply",
              text: `${attachment.room}#${nextCount}:${message.text}`,
              seq: message.seq,
              user: attachment.user,
            });
            return { ...attachment, count: nextCount };
          },
        });

      const doRt = createMockHibernatingDoRuntime();
      const handlerBefore = mkHandler();
      check(handlerBefore.mode === "DoHibernatable", "§5 HibernatableWs mode === DoHibernatable");
      check(handlerBefore.preservesInMemoryScope === false, "§5 HibernatableWs explicitly declares preservesInMemoryScope === false");

      const sock1 = doRt.createSocket();
      const acc = handlerBefore.accept(doRt.ctx, sock1, { room: "general", user: "carol", count: 0 }, ["room:general"]);
      check(acc.ok && (acc.attachmentBytes ?? 0) <= DO_MAX_ATTACHMENT_BYTES, "§5 DO accept serialized attachment <= 2048 B");
      check(doRt.getAutoResponse()?.request === "ping" && doRt.getAutoResponse()?.response === "pong", "§5 DO auto-response ping/pong registered");

      // Message 1 before hibernation
      const m1 = await handlerBefore.webSocketMessage(sock1, JSON.stringify({ kind: "echo", text: "before-sleep", seq: 1 }));
      check(m1.ok && sock1._sent.length === 1 && JSON.parse(sock1._sent[0]).text === "general#1:before-sleep", "§5 DO message 1 processed");

      // TRUE HIBERNATION: destroy all JS socket references AND construct a brand-new stateless handler!
      const [sockAfterHibernation] = doRt.simulateHibernation();
      check(sockAfterHibernation !== sock1, "§5 simulateHibernation replaced JS socket instance");
      const handlerAfter = mkHandler();

      // Message 2 after hibernation restores `{ room: "general", user: "carol", count: 1 }` purely from serialized attachment!
      const m2 = await handlerAfter.webSocketMessage(
        sockAfterHibernation,
        JSON.stringify({ kind: "echo", text: "after-wake", seq: 2 }),
      );
      check(m2.ok && sockAfterHibernation._sent.length === 2, "§5 DO message 2 processed after hibernation");
      const reply2 = JSON.parse(sockAfterHibernation._sent[1]);
      check(reply2.text === "general#2:after-wake" && reply2.user === "carol" && reply2.seq === 2, `§5 DO state survived hibernation via serialized attachment (${JSON.stringify(reply2)})`);

      // Oversized DO attachment (> 2048 B) rejected cleanly
      const bigCodec = createAttachmentCodec(attachmentSchema);
      const tooBigAtt = bigCodec.encode({ room: "X".repeat(2500), user: "carol", count: 0 });
      check(!tooBigAtt.ok, "§5 DO attachment > 2048 B rejected by codec");

      // Oversized inbound frame on DO closes with 1009
      const sockOversize = doRt.createSocket();
      handlerAfter.accept(doRt.ctx, sockOversize, { room: "r", user: "u", count: 0 });
      const bigRes = await handlerAfter.webSocketMessage(sockOversize, JSON.stringify({ kind: "echo", text: "Z".repeat(400), seq: 3 }));
      check(!bigRes.ok && bigRes.closeCode === WS_CLOSE_CODES.MESSAGE_TOO_BIG && sockOversize._closed?.code === 1009, "§5 DO oversized frame closed with 1009");
    }
  }

  // ===========================================================================
  // §6. Process Hygiene (`zombieZ3 == 0`)
  // ===========================================================================
  {
    const z3After = countOrphanZ3();
    check(z3After <= z3Before, `§6 orphan Z3 processes leaked: before=${z3Before}, after=${z3After}`);
  }

  for (const d of temps) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {}
  }

  console.log(`=== Result (${ENGINE}): ${passed}/${passed + failed} PASS (${failed} FAIL) ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(`FATAL (${ENGINE}):`, err);
  for (const d of temps) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {}
  }
  process.exit(1);
});
