/**
 * Taut RFC-0002 §5.3 — `packages/taut-otel` Tier-2 OTLP/HTTP JSON v1 Suite
 * (`diff_rfc2_taut_otel.ts`)
 *
 * Dual-engine (Bun JSC & Node V8) end-to-end verification covering:
 *   §1. Package hygiene (`tautc fmt --check`, `tautc check`, `tautc verify --ci --no-cache`,
 *       strict `.d.ts` check, 0 `@opentelemetry/*` deps, `taut.toml [dependencies]` consumer
 *       realm isolation: `realm client` vs `realm server`).
 *   §2. Strict gzip-9 size budgets (raw + raw-gz9 + minified + min-gz9 + CLI `gzip -9`):
 *       - `otel_client.mjs` <= 3,584 B (3.5 KiB) gz9
 *       - `otel_server.mjs` <= 6,144 B (6.0 KiB) gz9
 *       - `otel_relay.mjs`  <= 1,536 B (1.5 KiB) gz9
 *   §3. Real local in-process mock OTLP HTTP collector (`node:http`):
 *       - `otel_server.mjs`: all 3 signals (traces + explicit-bucket metrics + logs),
 *         BigInt 64-bit ns decimal strings, NTP-safe monotonic span duration, single server
 *         Resource `taut.lock_sha256` / `taut.build_id`, `CompressionStream("gzip")` > 1 KiB,
 *         `partialSuccess` without replay, `Retry-After` backoff, Node/Bun `.unref()` timer,
 *         Durable Object zero idle timers, Cloudflare Workers `ctx.waitUntil` defer hook,
 *         collector outage/timeout -> 0 failed requests & 0 shutdown defects.
 *       - `otel_client.mjs`: traces + logs ONLY (no metrics), forbidden attribute stripping
 *         (`taut.lock_sha256`, `op_key`, `Secret`), `visibilitychange` hidden chunked
 *         `fetch(..., { keepalive: true })` <= 48 KiB UTF-8 chunks, no `beforeunload`,
 *         no `CompressionStream`, `partialSuccess` + `Retry-After`.
 *   §4. Hardened relay fuzzing (`otel_relay.mjs` -> real mock collector):
 *       - Disabled by default; exact 2-path allowlist rejecting `/v1/metrics`, `/../../admin`,
 *         query strings, wildcards, wrong methods; `redirect: "error"`; `content-encoding`
 *         refused; > 64 KiB cap; decode & re-encode capping <= 64 spans/logs & <= 64 attrs;
 *         server-side `resource.attributes` overwrite (`<app>-browser` + `browser_untrusted`);
 *         `Cookie`/`Authorization`/`X-Forwarded-*` stripped & server `Secret` injected;
 *         no collector error/URL reflection; Origin/CSRF check; per-client token bucket +
 *         daily byte budget; 100 concurrent `GET /api/otlp/status` -> 1 upstream probe!
 *   §5. Process hygiene (`zombieZ3 == 0`).
 *
 * Usage:
 *   bun run compiler/tests/diff_rfc2_taut_otel.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_rfc2_taut_otel.ts [--bin <path-to-tautc>]
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

import {
  MAX_KEEPALIVE_BYTES,
  SEVERITY as CLIENT_SEV,
  SPAN_KIND as CLIENT_SPAN_KIND,
  STATUS_CODE as CLIENT_STATUS,
  chunkKeepalivePayload,
  createClientExporter,
  encodeClientAttributes,
  encodeTracePayload,
  toUnixNanoString as clientNano,
} from "../../packages/taut-otel/runtime/otel_client.mjs";
import {
  AGGREGATION_TEMPORALITY,
  SEVERITY as SERVER_SEV,
  SPAN_KIND as SERVER_SPAN_KIND,
  STATUS_CODE as SERVER_STATUS,
  createServerExporter,
  toUnixNanoString as serverNano,
} from "../../packages/taut-otel/runtime/otel_server.mjs";
import { createOtlpRelay } from "../../packages/taut-otel/runtime/otel_relay.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");
const PKG_OTEL = resolve(REPO_ROOT, "packages/taut-otel");
const RT_DIR = resolve(PKG_OTEL, "runtime");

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
    "/tmp/tautc-s0-rfc2",
  ]) {
    if (existsSync(cand)) return cand;
  }
  throw new Error("Could not find tautc binary; pass --bin <path-to-tautc>");
}

function resolvePinnedStd(): string {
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
  if (allMatch) return STD_DIR;
  const pinStd = mkTmp("taut_otel_pin_std_");
  cpSync(manifestPath, join(pinStd, "manifest.json"));
  for (const entry of manifest.files) {
    const dst = join(pinStd, entry.path);
    mkdirSync(dirname(dst), { recursive: true });
    const livePath = join(STD_DIR, entry.path);
    const liveBuf = existsSync(livePath) ? readFileSync(livePath) : null;
    if (liveBuf && createHash("sha256").update(liveBuf).digest("hex") === entry.sha256) {
      writeFileSync(dst, liveBuf);
      continue;
    }
    const revList = spawnSync("git", ["rev-list", "-n", "30", "HEAD", "--", `std/${entry.path}`], {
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
      if (blob.status === 0 && blob.stdout && createHash("sha256").update(blob.stdout).digest("hex") === entry.sha256) {
        matched = blob.stdout;
        break;
      }
    }
    if (!matched) throw new Error(`Could not resolve pinned std file ${entry.path}`);
    writeFileSync(dst, matched);
  }
  return pinStd;
}

let activeStdDir = STD_DIR;

function runTautc(bin: string, args: string[], cwd?: string) {
  const fullArgs = args[0] === "fmt" ? args : ["--std-dir", activeStdDir, ...args];
  const r = spawnSync(bin, fullArgs, {
    cwd: cwd ?? REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function countOrphanZ3(): number {
  const r = spawnSync("ps", ["-eo", "pid=,ppid=,comm="], { encoding: "utf8" });
  if (r.status !== 0 || !r.stdout.trim()) return 0;
  let n = 0;
  for (const line of r.stdout.trim().split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 3 && parts[1] === "1" && (parts[2] === "z3" || parts[2].endsWith("/z3"))) n++;
  }
  return n;
}

interface VerifyJson {
  allProved: boolean;
  modules: Array<{
    module: string;
    level: string;
    allProved: boolean;
    functions: Array<{
      fnName: string;
      status: string;
      vcs: Array<{ id: string; passed: boolean }>;
    }>;
  }>;
}

interface CapturedRequest {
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
  requests: CapturedRequest[];
  probeCount: number;
  setBehavior(fn: ((req: IncomingMessage, res: ServerResponse, body: Buffer) => Promise<boolean> | boolean) | null): void;
  reset(): void;
  close(): Promise<void>;
}

async function startMockCollector(): Promise<MockCollector> {
  const requests: CapturedRequest[] = [];
  let probeCount = 0;
  let customBehavior: ((req: IncomingMessage, res: ServerResponse, body: Buffer) => Promise<boolean> | boolean) | null = null;

  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const raw = Buffer.concat(chunks);

    if (req.method === "HEAD" && req.url === "/v1/traces") {
      probeCount++;
    }

    if (customBehavior) {
      const handled = await customBehavior(req, res, raw);
      if (handled) return;
    }

    if (req.method === "HEAD") {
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
      method: req.method || "",
      url: req.url || "",
      headers: { ...req.headers },
      rawBytes: raw.byteLength,
      gzipped,
      bodyText,
      json,
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });

  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen()));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind mock collector");

  return {
    url: `http://127.0.0.1:${addr.port}`,
    requests,
    get probeCount() {
      return probeCount;
    },
    setBehavior(fn) {
      customBehavior = fn;
    },
    reset() {
      requests.length = 0;
      probeCount = 0;
      customBehavior = null;
    },
    close() {
      return new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    },
  };
}

function minifyFile(filePath: string): Buffer {
  if (isBun) {
    // Synchronous bridge via Bun.spawnSync for clean cross-engine code sharing
    const r = spawnSync("bun", [
      "-e",
      `const b = await Bun.build({ entrypoints: [${JSON.stringify(filePath)}], minify: true, target: "browser", format: "esm" }); process.stdout.write(await b.outputs[0].text());`,
    ]);
    if (r.status === 0 && r.stdout.byteLength > 0) return r.stdout;
  }
  const r = spawnSync("bun", [
    "-e",
    `const b = await Bun.build({ entrypoints: [${JSON.stringify(filePath)}], minify: true, target: "browser", format: "esm" }); process.stdout.write(await b.outputs[0].text());`,
  ]);
  if (r.status !== 0 || r.stdout.byteLength === 0) {
    throw new Error(`Failed to minify ${filePath}: ${r.stderr?.toString("utf8")}`);
  }
  return r.stdout;
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const z3Before = countOrphanZ3();
  activeStdDir = resolvePinnedStd();
  console.log(`=== RFC-0002 §5.3: taut-otel Suite (${ENGINE}, bin=${bin}) ===`);

  // ===========================================================================
  // §1. Package Hygiene, Z3 `verify --ci`, `fmt --check`, `.d.ts`, Realm Isolation
  // ===========================================================================
  {
    const fmtRes = runTautc(bin, ["fmt", "--check", PKG_OTEL]);
    check(fmtRes.status === 0, `§1 fmt --check failed:\n${fmtRes.stdout}\n${fmtRes.stderr}`);

    const chkRes = runTautc(bin, ["check", PKG_OTEL]);
    check(chkRes.status === 0, `§1 check failed:\n${chkRes.stdout}\n${chkRes.stderr}`);

    const verRes = runTautc(bin, ["verify", "--ci", "--no-cache", "--json", PKG_OTEL]);
    check(verRes.status === 0, `§1 verify --ci failed:\n${verRes.stdout}\n${verRes.stderr}`);
    const rep = JSON.parse(verRes.stdout.trim()) as VerifyJson;
    check(rep.allProved === true, "§1 packages/taut-otel allProved must be true");
    const mods = rep.modules.map((m) => m.module).sort();
    check(
      JSON.stringify(mods) === JSON.stringify(["Otel.Client", "Otel.Policy", "Otel.Server"]),
      `§1 expected modules [Otel.Client, Otel.Policy, Otel.Server], got ${JSON.stringify(mods)}`,
    );
    let fns = 0;
    let vcs = 0;
    let nonBareProved = 0;
    for (const m of rep.modules) {
      check(m.level === "L3", `§1 ${m.module} must be L3`);
      for (const f of m.functions) {
        fns++;
        vcs += f.vcs.length;
        if (f.status !== "Proved") nonBareProved++;
      }
    }
    check(nonBareProved === 0, `§1 expected 0 non-Proved fns (no ProvedModulo/Unproven), got ${nonBareProved}`);
    console.log(`  [§1a] taut-otel: fmt=OK, verify --ci=PROVED (${mods.length} mods, ${fns} fns, ${vcs} VCs, 0 unproven)`);

    // Zero @opentelemetry/* deps across package files
    for (const f of ["taut.toml", "runtime/otel_client.mjs", "runtime/otel_server.mjs", "runtime/otel_relay.mjs"]) {
      const txt = readFileSync(join(PKG_OTEL, f), "utf8");
      check(!txt.includes("@opentelemetry/"), `§1 ${f} must have 0 @opentelemetry/* deps`);
      check(!/\bfrom\s+["']node:/.test(txt), `§1 ${f} must have 0 node: imports (edge/browser portable)`);
    }

    // Realm isolation & consumer execution via `taut.toml [dependencies]`
    const tmpRoot = mkTmp("taut_otel_consumer_");
    const posDir = join(tmpRoot, "pos");
    const negClientDir = join(tmpRoot, "neg_client");
    const negServerDir = join(tmpRoot, "neg_server");
    mkdirSync(posDir, { recursive: true });
    mkdirSync(negClientDir, { recursive: true });
    mkdirSync(negServerDir, { recursive: true });

    const relOtelPos = relative(posDir, PKG_OTEL).split("\\").join("/");
    const relOtelNegC = relative(negClientDir, PKG_OTEL).split("\\").join("/");
    const relOtelNegS = relative(negServerDir, PKG_OTEL).split("\\").join("/");

    writeFiles(posDir, {
      "taut.toml": `[package]\nname = "otel_consumer"\nversion = "0.1.0"\nedition = "2026"\n\n[dependencies]\ntaut-otel = { path = "${relOtelPos}", version = "0.1.0" }\n`,
      "src/App/ClientCheck.tt": `module App.ClientCheck
level L3
realm client

import Otel.Client
import Otel.Policy

pub export fn client_allows_lock_attr() -> Bool
= Otel.Client.allow_client_attr(key: "taut.lock_sha256")

pub export fn client_keepalive_ok() -> Bool
= Otel.Client.can_send_keepalive_chunk(cfg: Otel.Client.default_config(service_name: "web"), utf8_bytes: 49152)

pub export fn client_keepalive_over() -> Bool
= Otel.Client.can_send_keepalive_chunk(cfg: Otel.Client.default_config(service_name: "web"), utf8_bytes: 49153)
`,
      "src/App/ServerCheck.tt": `module App.ServerCheck
level L3
realm server

import Otel.Policy
import Otel.Server

pub export fn do_has_idle_timer() -> Bool
= Otel.Server.should_spawn_idle_timer(cfg: Otel.Server.default_config(service_name: "api", lock_sha256: "abc", build_id: "b1", runtime: Otel.Server.ServerRuntime.DurableObject))

pub export fn node_has_idle_timer() -> Bool
= Otel.Server.should_spawn_idle_timer(cfg: Otel.Server.default_config(service_name: "api", lock_sha256: "abc", build_id: "b1", runtime: Otel.Server.ServerRuntime.NodeOrBun))

pub export fn route_metrics_allowed() -> Bool
= Otel.Policy.classify_route(enabled: true, method: "POST", path: "/v1/metrics", has_query: false) != Otel.Policy.RelayRoute.Rejected

pub export fn route_traces_allowed() -> Bool
= Otel.Policy.classify_route(enabled: true, method: "POST", path: "/v1/traces", has_query: false) == Otel.Policy.RelayRoute.IngestTraces
`,
    });

    const posOut = join(posDir, "dist-js");
    const posBuild = runTautc(bin, ["build", "--js", "--no-cache", "--no-sourcemap", "--out", posOut, posDir]);
    check(posBuild.status === 0, `§1 positive consumer build failed:\n${posBuild.stdout}\n${posBuild.stderr}`);

    const unwrap = (r: { ok: boolean; value: boolean }) => (check(r && r.ok === true, "§1 facade Ok"), r.value);
    const clientPath = existsSync(join(posOut, "App/ClientCheck.mjs"))
      ? join(posOut, "App/ClientCheck.mjs")
      : join(posOut, "App.ClientCheck.mjs");
    const serverPath = existsSync(join(posOut, "App/ServerCheck.mjs"))
      ? join(posOut, "App/ServerCheck.mjs")
      : join(posOut, "App.ServerCheck.mjs");

    const clientMod = (await import(pathToFileURL(clientPath).href)) as {
      client_allows_lock_attr(): { ok: boolean; value: boolean };
      client_keepalive_ok(): { ok: boolean; value: boolean };
      client_keepalive_over(): { ok: boolean; value: boolean };
    };
    check(unwrap(clientMod.client_allows_lock_attr()) === false, "§1 compiled Otel.Client must reject taut.lock_sha256");
    check(unwrap(clientMod.client_keepalive_ok()) === true, "§1 compiled Otel.Client must allow 49,152 B keepalive chunk");
    check(unwrap(clientMod.client_keepalive_over()) === false, "§1 compiled Otel.Client must reject 49,153 B keepalive chunk");

    const serverMod = (await import(pathToFileURL(serverPath).href)) as {
      do_has_idle_timer(): { ok: boolean; value: boolean };
      node_has_idle_timer(): { ok: boolean; value: boolean };
      route_metrics_allowed(): { ok: boolean; value: boolean };
      route_traces_allowed(): { ok: boolean; value: boolean };
    };
    check(unwrap(serverMod.do_has_idle_timer()) === false, "§1 compiled Otel.Server must disable idle timers in DurableObject");
    check(unwrap(serverMod.node_has_idle_timer()) === true, "§1 compiled Otel.Server must enable idle timer in NodeOrBun");
    check(unwrap(serverMod.route_metrics_allowed()) === false, "§1 compiled Otel.Policy must reject /v1/metrics");
    check(unwrap(serverMod.route_traces_allowed()) === true, "§1 compiled Otel.Policy must allow POST /v1/traces");

    // Negative realm isolation: realm client CANNOT import Otel.Server
    writeFiles(negClientDir, {
      "taut.toml": `[package]\nname = "neg_client"\nversion = "0.1.0"\nedition = "2026"\n\n[dependencies]\ntaut-otel = { path = "${relOtelNegC}", version = "0.1.0" }\n`,
      "src/BadClient.tt": `module BadClient
level L3
realm client

import Otel.Server

pub fn bad() -> Bool
= Otel.Server.shutdown_causes_defect(Otel.Server.ShutdownOutcome.FlushedCleanly)
`,
    });
    const negClientRes = runTautc(bin, ["check", negClientDir]);
    check(negClientRes.status !== 0, "§1 realm client MUST NOT be allowed to import Otel.Server");

    // Negative realm isolation: realm server CANNOT import Otel.Client
    writeFiles(negServerDir, {
      "taut.toml": `[package]\nname = "neg_server"\nversion = "0.1.0"\nedition = "2026"\n\n[dependencies]\ntaut-otel = { path = "${relOtelNegS}", version = "0.1.0" }\n`,
      "src/BadServer.tt": `module BadServer
level L3
realm server

import Otel.Client

pub fn bad() -> Bool
= Otel.Client.supports_browser_metrics()
`,
    });
    const negServerRes = runTautc(bin, ["check", negServerDir]);
    check(negServerRes.status !== 0, "§1 realm server MUST NOT be allowed to import Otel.Client");
    console.log("  [§1b] Realm isolation + consumer [dependencies] execution: PASS");
  }

  // ===========================================================================
  // §2. Strict Gzip-9 Size Budgets (raw, raw+gz9, minified, min+gz9, CLI gzip -9)
  // ===========================================================================
  const sizeReport: Record<string, { raw: number; rawGz9: number; min: number; minGz9: number; cliMinGz9: number; budget: number }> = {};
  {
    const specs: Array<[string, number]> = [
      ["otel_client.mjs", 3584],
      ["otel_server.mjs", 6144],
      ["otel_relay.mjs", 1536],
    ];
    for (const [name, budget] of specs) {
      const abs = join(RT_DIR, name);
      const rawBuf = readFileSync(abs);
      const rawGz9 = gzipSync(rawBuf, { level: 9 }).byteLength;
      const minBuf = minifyFile(abs);
      const minGz9 = gzipSync(minBuf, { level: 9 }).byteLength;
      const cliMinGz9 = spawnSync("gzip", ["-9", "-c"], { input: minBuf }).stdout.byteLength;
      sizeReport[name] = { raw: rawBuf.byteLength, rawGz9, min: minBuf.byteLength, minGz9, cliMinGz9, budget };
      check(
        minGz9 <= budget && cliMinGz9 <= budget,
        `§2 ${name} exceeded ${budget} B gz9 budget: min+gz9=${minGz9} B, cli=${cliMinGz9} B (raw=${rawBuf.byteLength} B, raw+gz9=${rawGz9} B)`,
      );
    }

    // Realm-clean static assertions on otel_client.mjs
    const clientSrc = readFileSync(join(RT_DIR, "otel_client.mjs"), "utf8");
    check(!clientSrc.includes("resourceMetrics"), "§2 otel_client.mjs must NOT emit browser metrics");
    check(!clientSrc.includes("beforeunload"), "§2 otel_client.mjs must NOT attach beforeunload");
    check(!clientSrc.includes("CompressionStream"), "§2 otel_client.mjs must NOT use CompressionStream");
    console.log(
      `  [§2] Budgets PASS: client=${sizeReport["otel_client.mjs"].minGz9}B/${sizeReport["otel_client.mjs"].budget}B (raw+gz9=${sizeReport["otel_client.mjs"].rawGz9}B), ` +
        `server=${sizeReport["otel_server.mjs"].minGz9}B/${sizeReport["otel_server.mjs"].budget}B (raw+gz9=${sizeReport["otel_server.mjs"].rawGz9}B), ` +
        `relay=${sizeReport["otel_relay.mjs"].minGz9}B/${sizeReport["otel_relay.mjs"].budget}B (raw+gz9=${sizeReport["otel_relay.mjs"].rawGz9}B)`,
    );
  }

  // ===========================================================================
  // §3. Real Local In-Process Mock OTLP HTTP Collector (`otel_server` & `otel_client`)
  // ===========================================================================
  const collector = await startMockCollector();
  try {
    // --- §3a. otel_server: Traces + Metrics + Logs + Single Resource + BigInt ns ---
    {
      let wallMs = 1_735_465_030_123.456;
      let monoMs = 1000.25;
      const exp = createServerExporter({
        endpoint: collector.url,
        serviceName: "checkout-api",
        serviceVersion: "1.2.3",
        environment: "staging",
        lockSha256: "deadbeef0123456789abcdef",
        buildId: "build-42",
        authHeader: { _secret: "Bearer srv-secret-123" },
        flushIntervalMs: 0,
        gzip: true,
        gzipThresholdBytes: 1024,
        now: () => wallMs,
        mono: () => monoMs,
      });

      check(exp.hasIdleTimer() === false, "§3a flushIntervalMs=0 should have no idle timer");

      // Record parent + child spans with simulated NTP backward jump on wallMs
      const root = exp.startSpan("http.request", {
        kind: SERVER_SPAN_KIND.SERVER,
        attributes: [
          { tag: "Str", _0: "http.method", _1: "POST" },
          { tag: "Int", _0: "http.status_code", _1: 201 },
          { tag: "Float", _0: "order.total", _1: 42.5 },
          { tag: "Bool", _0: "order.vip", _1: true },
          { key: "secret.token", value: { _tautSecret: true, value: "DO_NOT_LEAK" } },
        ],
      });
      exp.addSpanEvent(root, "db.query.start", { table: "orders" });
      // Wall clock jumps BACKWARDS by 5 seconds, monotonic advances by 12.75 ms!
      wallMs -= 5000;
      monoMs += 12.75;
      exp.endSpan(root, { code: SERVER_STATUS.OK });

      // Child span via withSpan
      const resVal = await exp.withSpan("db.insert", { parent: root, kind: SERVER_SPAN_KIND.CLIENT }, async () => {
        monoMs += 3.5;
        return 77;
      });
      check(resVal === 77, "§3a withSpan must return async fn result");

      // Metrics: counter, gauge, explicit upper-inclusive histogram, label collision, NaN/Inf rejection, scraper
      exp.counterInc("orders_total", 3, { status: "ok" });
      exp.counterInc("orders_total", 2, { status: "ok" });
      exp.counterInc("orders_total", -1, { status: "ok" }); // rejected negative delta
      exp.counterInc("label_test", 1, { a: "1,b=2" });
      exp.counterInc("label_test", 1, { a: "1", b: "2" }); // must NOT collide!
      exp.gaugeSet("queue_depth", 19, { pool: "pg" });
      exp.gaugeSet("queue_depth", Number.NaN, { pool: "pg" }); // rejected!
      exp.histogramObserve("req_ms", 10, { route: "/pay" }, [10, 50, 100]);   // <= 10 -> bucket 0 (upper-inclusive!)
      exp.histogramObserve("req_ms", 10.1, { route: "/pay" }, [10, 50, 100]); // <= 50 -> bucket 1
      exp.histogramObserve("req_ms", 100, { route: "/pay" }, [10, 50, 100]);  // <= 100 -> bucket 2
      exp.histogramObserve("req_ms", 250, { route: "/pay" }, [10, 50, 100]);  // > 100 -> bucket 3 (+Inf)
      exp.histogramObserve("req_ms", Number.POSITIVE_INFINITY, { route: "/pay" }, [10, 50, 100]); // rejected!
      exp.histogramObserve("req_ms", Number.NaN, { route: "/pay" }, [10, 50, 100]);               // rejected!
      exp.registerScraper(({ gaugeSet }) => {
        gaugeSet("pool_idle", 4, { pool: "primary" });
      });

      // Logs
      exp.recordLog("WARN", "slow checkout", { attempt: 2 }, { traceId: root.traceId, spanId: root.spanId });

      const fl = await exp.flushAsync(3000);
      check(fl.ok === true && fl.timedOut === false, "§3a server flushAsync must succeed");
      check(collector.requests.length === 3, `§3a expected 3 OTLP requests (traces/metrics/logs), got ${collector.requests.length}`);

      const traceReq = collector.requests.find((r) => r.url === "/v1/traces")!;
      const metricReq = collector.requests.find((r) => r.url === "/v1/metrics")!;
      const logReq = collector.requests.find((r) => r.url === "/v1/logs")!;
      check(Boolean(traceReq && metricReq && logReq), "§3a must post to /v1/traces, /v1/metrics, /v1/logs");
      check(traceReq.headers["authorization"] === "Bearer srv-secret-123", "§3a must unwrap Secret auth header");
      check(!traceReq.bodyText.includes("DO_NOT_LEAK"), "§3a must never serialize Secret attribute values");

      // Validate OTLP Traces wire format
      const rs = (traceReq.json as { resourceSpans: Array<Record<string, unknown>> }).resourceSpans;
      check(Array.isArray(rs) && rs.length === 1, "§3a resourceSpans must have 1 entry");
      const rAttrs = (rs[0].resource as { attributes: Array<{ key: string; value: Record<string, unknown> }> }).attributes;
      check(
        rAttrs.filter((a) => a.key === "taut.lock_sha256" && a.value.stringValue === "deadbeef0123456789abcdef").length === 1,
        "§3a server resource must emit taut.lock_sha256 once",
      );
      check(
        rAttrs.filter((a) => a.key === "taut.build_id" && a.value.stringValue === "build-42").length === 1,
        "§3a server resource must emit taut.build_id once",
      );
      const spans = ((rs[0].scopeSpans as Array<{ spans: Array<Record<string, unknown>> }>)[0]).spans;
      check(spans.length === 2, `§3a expected 2 spans, got ${spans.length}`);
      const sp0 = spans[0];
      check(/^[0-9a-f]{32}$/.test(String(sp0.traceId)), "§3a traceId must be 32 lowercase hex");
      check(/^[0-9a-f]{16}$/.test(String(sp0.spanId)), "§3a spanId must be 16 lowercase hex");
      check(sp0.kind === SERVER_SPAN_KIND.SERVER, "§3a numeric SpanKind SERVER=2");
      check((sp0.status as { code: number }).code === SERVER_STATUS.OK, "§3a numeric StatusCode OK=1");
      check(typeof sp0.startTimeUnixNano === "string" && /^\d{19}$/.test(sp0.startTimeUnixNano), "§3a BigInt 64-bit ns decimal string");
      const durNs = BigInt(String(sp0.endTimeUnixNano)) - BigInt(String(sp0.startTimeUnixNano));
      check(durNs === 12_750_000n, `§3a monotonic duration must ignore NTP jump & keep sub-ms precision, got ${durNs}ns`);
      // Never repeat taut.lock_sha256 on spans
      const sp0Attrs = sp0.attributes as Array<{ key: string; value: Record<string, unknown> }>;
      check(!sp0Attrs.some((a) => a.key === "taut.lock_sha256" || a.key === "taut.build_id"), "§3a never repeat lock_sha256 on spans");
      check(sp0Attrs.find((a) => a.key === "http.status_code")?.value.intValue === "201", "§3a intValue must be BigInt decimal string");
      check(spans[1].parentSpanId === sp0.spanId && spans[1].traceId === sp0.traceId, "§3a child span must inherit traceId & parentSpanId");

      // Validate OTLP Metrics wire format
      const rm = (metricReq.json as { resourceMetrics: Array<{ scopeMetrics: Array<{ metrics: Array<Record<string, unknown>> }> }> }).resourceMetrics;
      const metrics = rm[0].scopeMetrics[0].metrics;
      const ordersM = metrics.find((m) => m.name === "orders_total") as { sum: { isMonotonic: boolean; aggregationTemporality: number; dataPoints: Array<{ asInt: string }> } };
      check(ordersM?.sum?.isMonotonic === true && ordersM.sum.aggregationTemporality === AGGREGATION_TEMPORALITY.CUMULATIVE, "§3a counter must be monotonic cumulative sum");
      check(ordersM.sum.dataPoints[0].asInt === "5", `§3a counter asInt must be "5", got ${ordersM.sum.dataPoints[0].asInt}`);
      const labelM = metrics.find((m) => m.name === "label_test") as { sum: { dataPoints: unknown[] } };
      check(labelM.sum.dataPoints.length === 2, "§3a structural label keys must prevent delimiter collisions");
      const histM = metrics.find((m) => m.name === "req_ms") as {
        histogram: {
          dataPoints: Array<{
            count: string;
            sum: number;
            min: number;
            max: number;
            explicitBounds: number[];
            bucketCounts: string[];
          }>;
        };
      };
      const hdp = histM.histogram.dataPoints[0];
      check(hdp.count === "4", `§3a histogram count must be "4", got ${hdp.count}`);
      check(Math.abs(hdp.sum - 370.1) < 1e-6 && hdp.min === 10 && hdp.max === 250, "§3a histogram sum/min/max must ignore NaN/Inf");
      check(JSON.stringify(hdp.explicitBounds) === JSON.stringify([10, 50, 100]), "§3a explicitBounds mismatch");
      check(JSON.stringify(hdp.bucketCounts) === JSON.stringify(["1", "1", "1", "1"]), `§3a upper-inclusive bucketCounts mismatch: ${JSON.stringify(hdp.bucketCounts)}`);
      const poolM = metrics.find((m) => m.name === "pool_idle");
      check(Boolean(poolM), "§3a registered scraper metric must be included");

      // Validate OTLP Logs wire format
      const rl = (logReq.json as { resourceLogs: Array<{ scopeLogs: Array<{ logRecords: Array<Record<string, unknown>> }> }> }).resourceLogs;
      const lr0 = rl[0].scopeLogs[0].logRecords[0];
      check(lr0.severityNumber === SERVER_SEV.WARN && lr0.severityText === "WARN", "§3a log severityNumber WARN=13");
      check((lr0.body as { stringValue: string }).stringValue === "slow checkout", "§3a log body.stringValue");
      check(lr0.traceId === root.traceId && lr0.spanId === root.spanId, "§3a log traceId/spanId correlation");

      // Validate exact BigInt precision beyond 2^53 (unsafe JS number * 1e6 loses low bits!)
      const bigNs = serverNano(1_735_465_030_123, 0.789);
      check(bigNs === "1735465030123789000", `§3a BigInt ns precision mismatch: got ${bigNs}`);
      check(clientNano(1_735_465_030_123, 0.789) === "1735465030123789000", "§3a client BigInt ns precision mismatch");
      check(serverNano(1_735_465_030_123, 0.000001) === "1735465030123000001", "§3a BigInt must preserve 1ns precision beyond 2^53");
      check(clientNano(1_735_465_030_123, 0.000001) === "1735465030123000001", "§3a client BigInt must preserve 1ns precision beyond 2^53");
    }

    // --- §3b. Gzip (> 1 KiB), partialSuccess (no replay), Retry-After, DO/Workers/Node lifecycle, Outage ---
    {
      collector.reset();
      let nowMs = 10_000;
      const exp = createServerExporter({
        endpoint: collector.url,
        serviceName: "gzip-svc",
        gzip: true,
        gzipThresholdBytes: 1024,
        flushIntervalMs: 0,
        now: () => nowMs,
      });
      // Large batch > 1 KiB should use CompressionStream("gzip")
      for (let i = 0; i < 12; i++) {
        exp.recordSpan({ name: `span-${i}`, attributes: { payload: "x".repeat(120) } });
      }
      await exp.flushAsync(3000);
      check(collector.requests.length === 1 && collector.requests[0].gzipped === true, "§3b batch > 1 KiB must be gzip-compressed");
      check(exp.stats().gzippedBatches === 1 && exp.stats().exportedSpans === 12, "§3b gzipped batch stats");

      // Small batch <= 1 KiB must stay uncompressed
      collector.reset();
      exp.recordSpan({ name: "tiny" });
      await exp.flushAsync(3000);
      check(collector.requests.length === 1 && collector.requests[0].gzipped === false, "§3b batch <= 1 KiB must stay uncompressed");

      // partialSuccess without replaying accepted records
      collector.reset();
      let partialHits = 0;
      collector.setBehavior((_req, res) => {
        partialHits++;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ partialSuccess: { rejectedSpans: "1", errorMessage: "1 bad span" } }));
        return true;
      });
      exp.recordSpan({ name: "s1" });
      exp.recordSpan({ name: "s2" });
      exp.recordSpan({ name: "s3" });
      const beforeExp = exp.stats().exportedSpans;
      await exp.flushAsync(3000);
      await exp.flushAsync(3000); // second flush MUST NOT replay the 2 accepted spans!
      check(partialHits === 1, `§3b partialSuccess must NOT replay accepted records, got ${partialHits} requests`);
      check(exp.stats().exportedSpans === beforeExp + 2 && exp.stats().partialRejected === 1, "§3b partialSuccess counts");

      // Retry-After backoff
      collector.reset();
      let raHits = 0;
      collector.setBehavior((_req, res) => {
        raHits++;
        if (raHits === 1) {
          res.writeHead(429, { "retry-after": "2" });
          res.end("{}");
          return true;
        }
        return false;
      });
      exp.recordSpan({ name: "retry-me" });
      await exp.flushAsync(3000);
      check(raHits === 1 && exp.stats().retryAfterDelays === 1 && exp.stats().queuedSpans === 1, "§3b 429 Retry-After must re-enqueue");
      await exp.flushAsync(3000); // still within 2s Retry-After window!
      check(raHits === 1, "§3b flush inside Retry-After window must not hit collector");
      nowMs += 2001;
      await exp.flushAsync(3000);
      check(raHits === 2 && exp.stats().queuedSpans === 0, "§3b flush after Retry-After window must succeed");

      // Lifecycle: Node/Bun unref timer vs Durable Objects no idle timer vs Workers waitUntil
      const nodeExp = createServerExporter({ endpoint: collector.url, flushIntervalMs: 60_000 });
      check(nodeExp.hasIdleTimer() === true, "§3b Node/Bun exporter with flushIntervalMs > 0 has unref timer");
      await nodeExp.shutdown(500);
      check(nodeExp.hasIdleTimer() === false, "§3b shutdown clears idle timer");

      const doExp = createServerExporter({ endpoint: collector.url, durableObject: true, flushIntervalMs: 5000 });
      check(doExp.hasIdleTimer() === false, "§3b Durable Object mode MUST NEVER create idle timer");

      collector.reset();
      const waited: Promise<unknown>[] = [];
      const workerExp = createServerExporter({ endpoint: collector.url, disableIdleTimer: true });
      workerExp.recordSpan({ name: "worker-req" });
      const defer = workerExp.createWorkersDefer({ waitUntil: (p: Promise<unknown>) => waited.push(p) }, 2000);
      defer();
      check(waited.length === 1, "§3b Workers defer hook must call ctx.waitUntil");
      await Promise.all(waited);
      check(collector.requests.length === 1 && workerExp.stats().exportedSpans === 1, "§3b Workers waitUntil flush delivered span");

      // Collector outage & timeout: 0 failed requests, 0 shutdown defects!
      collector.reset();
      collector.setBehavior(async (_req, _res) => {
        await new Promise((r) => setTimeout(r, 400));
        return true; // hang past deadlineMs!
      });
      const slowExp = createServerExporter({ endpoint: collector.url, flushIntervalMs: 0, timeoutMs: 300 });
      slowExp.recordSpan({ name: "hang" });
      const shutTimeout = await slowExp.shutdown(80);
      check(shutTimeout.ok === false && shutTimeout.timedOut === true, "§3b shutdown timeout must swallow defect cleanly");

      const deadExp = createServerExporter({ endpoint: "http://127.0.0.1:1", flushIntervalMs: 0, timeoutMs: 250 });
      deadExp.recordSpan({ name: "dead" });
      const shutDead = await deadExp.shutdown(300);
      check(shutDead.ok === false && shutDead.timedOut === false, "§3b dead collector shutdown must swallow defect cleanly");

      // Concurrent metric update while flushAsync() is in flight MUST NOT be silently dropped!
      collector.reset();
      let releaseFirstPost!: () => void;
      const firstPostPaused = new Promise<void>((r) => { releaseFirstPost = r; });
      let seenFirstPost!: () => void;
      const firstPostArrived = new Promise<void>((r) => { seenFirstPost = r; });
      let metricPosts = 0;
      collector.setBehavior(async (req, _res) => {
        if (req.url === "/v1/metrics" && ++metricPosts === 1) {
          seenFirstPost();
          await firstPostPaused;
        }
        return false;
      });
      const concExp = createServerExporter({ endpoint: collector.url, serviceName: "conc-svc", flushIntervalMs: 0 });
      concExp.counterInc("m", 1);
      const pFirst = concExp.flushAsync(3000);
      await firstPostArrived;
      // Second increment arrives WHILE first POST is in flight!
      concExp.counterInc("m", 1);
      releaseFirstPost();
      await pFirst;
      const pSecond = await concExp.flushAsync(3000);
      check(pSecond.ok === true, "§3b second flushAsync after in-flight metric update must succeed");
      const mReqs = collector.requests.filter((r) => r.url === "/v1/metrics");
      check(mReqs.length === 2, `§3b expected 2 metric POSTs (1 then 2), got ${mReqs.length}`);
      const readCounter = (r: CapturedRequest) =>
        ((r.json as { resourceMetrics: Array<{ scopeMetrics: Array<{ metrics: Array<{ sum: { dataPoints: Array<{ asInt: string }> } }> }> }> })
          .resourceMetrics[0].scopeMetrics[0].metrics[0].sum.dataPoints[0].asInt);
      check(
        mReqs.length === 2 && readCounter(mReqs[0]) === "1" && readCounter(mReqs[1]) === "2",
        `§3b concurrent counterInc must flush "1" then "2", got ${JSON.stringify(mReqs.map(readCounter))}`,
      );
      // Subsequent flush with no new updates must NOT send a duplicate POST
      await concExp.flushAsync(3000);
      check(collector.requests.filter((r) => r.url === "/v1/metrics").length === 2, "§3b idle flush after convergence must not duplicate POST");

      // Opus P1-23: metric recorded while flushAsync is in flight MUST NOT be lost at shutdown()
      collector.reset();
      let releaseShutPost!: () => void;
      const shutPostPaused = new Promise<void>((r) => { releaseShutPost = r; });
      let seenShutPost!: () => void;
      const shutPostArrived = new Promise<void>((r) => { seenShutPost = r; });
      let shutMetricPosts = 0;
      collector.setBehavior(async (req, _res) => {
        if (req.url === "/v1/metrics" && ++shutMetricPosts === 1) {
          seenShutPost();
          await shutPostPaused;
        }
        return false;
      });
      const shutExp = createServerExporter({ endpoint: collector.url, serviceName: "shut-svc", flushIntervalMs: 0 });
      shutExp.counterInc("shut_m", 1);
      const pInfl = shutExp.flushAsync(3000);
      await shutPostArrived;
      shutExp.counterInc("shut_m", 1);
      const pShut = shutExp.shutdown(3000);
      releaseShutPost();
      await Promise.all([pInfl, pShut]);
      const shutMReqs = collector.requests.filter((r) => r.url === "/v1/metrics");
      check(
        shutMReqs.length === 2 && readCounter(shutMReqs[0]) === "1" && readCounter(shutMReqs[1]) === "2",
        `§3b P1-23 in-flight metric update must flush before shutdown resolves, got ${JSON.stringify(shutMReqs.map(readCounter))}`,
      );

      // Opus P1-22: failing /v1/traces (503) MUST NOT block /v1/metrics or /v1/logs from exporting!
      collector.reset();
      collector.setBehavior((req, res) => {
        if (req.url === "/v1/traces") {
          res.writeHead(503, { "content-type": "application/json" });
          res.end("{}");
          return true;
        }
        return false;
      });
      const indepExp = createServerExporter({ endpoint: collector.url, serviceName: "indep-svc", flushIntervalMs: 0 });
      indepExp.recordSpan({ name: "failing-span" });
      indepExp.counterInc("indep_c", 7);
      indepExp.recordLog("INFO", "indep-log");
      const indepRes = await indepExp.flushAsync(3000);
      check(indepRes.ok === false, "§3b P1-22 overall flush ok should be false when /v1/traces returns 503");
      check(
        collector.requests.some((r) => r.url === "/v1/metrics") &&
          collector.requests.some((r) => r.url === "/v1/logs"),
        `§3b P1-22 /v1/traces 503 MUST NOT block metrics or logs, got urls=${JSON.stringify(collector.requests.map((r) => r.url))}`,
      );
      check(
        indepExp.stats().exportedMetrics === 1 && indepExp.stats().exportedLogs === 1 && indepExp.stats().queuedSpans === 1,
        `§3b P1-22 stats mismatch: ${JSON.stringify(indepExp.stats())}`,
      );
      console.log("  [§3a-b] otel_server (all 3 signals, gzip, partialSuccess, Retry-After, Workers/DO/Node, outage, in-flight metric, independent flush): PASS");
    }

    // --- §3c. otel_client: traces + logs only, keepalive <= 48 KiB UTF-8, visibilitychange, attr guard ---
    {
      collector.reset();
      const listeners = new Map<string, Set<() => void>>();
      const mockDoc = {
        visibilityState: "visible" as DocumentVisibilityState,
        addEventListener(ev: string, fn: () => void) {
          if (!listeners.has(ev)) listeners.set(ev, new Set());
          listeners.get(ev)!.add(fn);
        },
        removeEventListener(ev: string, fn: () => void) {
          listeners.get(ev)?.delete(fn);
        },
      };

      const fetchCalls: Array<{ url: string; keepalive: boolean; bytes: number }> = [];
      let clientNow = 50_000;
      const client = createClientExporter({
        endpoint: collector.url,
        serviceName: "shop-web",
        resourceAttrs: {
          "taut.lock_sha256": "MUST_NOT_SEND",
          "taut.build_id": "MUST_NOT_SEND",
          op_key: "MUST_NOT_SEND",
          "app.region": "eu-west",
        },
        document: mockDoc,
        now: () => clientNow,
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const bodyStr = String(init?.body ?? "");
          fetchCalls.push({
            url: String(input),
            keepalive: Boolean(init?.keepalive),
            bytes: Buffer.byteLength(bodyStr, "utf8"),
          });
          return globalThis.fetch(input, init);
        },
      });

      // Verify NO browser metrics methods and NO beforeunload listener
      check(!("counterInc" in client) && !("histogramObserve" in client), "§3c client must NOT expose metrics");
      check(!listeners.has("beforeunload"), "§3c client must NOT attach beforeunload listener");
      check(listeners.get("visibilitychange")?.size === 1, "§3c client must attach visibilitychange listener");

      // Forbidden attrs stripped on spans & logs
      const cs = client.startSpan("ui.click", {
        kind: CLIENT_SPAN_KIND.CLIENT,
        attributes: {
          "taut.lock_sha256": "SECRET_LOCK",
          "taut.op_key": "RAW_OP_KEY",
          op_key: "RAW_OP_KEY_2",
          install_id: "RAW_INSTALL",
          secret: { _secret: "SUPER_SECRET" },
          "ui.button": "checkout",
        },
      });
      client.endSpan(cs, { code: CLIENT_STATUS.OK });
      client.recordLog("INFO", "clicked", { "taut.lock_sha256": "NOPE", button: "checkout" }, { traceId: cs.traceId, spanId: cs.spanId });
      await client.flush();

      check(collector.requests.length === 2, `§3c expected 2 foreground requests, got ${collector.requests.length}`);
      for (const req of collector.requests) {
        check(!req.bodyText.includes("MUST_NOT_SEND"), "§3c forbidden resource attr leaked");
        check(!req.bodyText.includes("SECRET_LOCK") && !req.bodyText.includes("RAW_OP_KEY") && !req.bodyText.includes("RAW_INSTALL") && !req.bodyText.includes("SUPER_SECRET"), "§3c forbidden client attr/secret leaked");
      }
      check(fetchCalls.every((c) => c.keepalive === false), "§3c foreground flush must not force keepalive");

      // visibilitychange -> hidden triggers chunked keepalive <= 48 KiB UTF-8 (with multi-byte UTF-8!)
      collector.reset();
      fetchCalls.length = 0;
      for (let i = 0; i < 40; i++) {
        // Each emoji is 4 UTF-8 bytes, 600 chars -> ~2,400 UTF-8 bytes per span -> ~96 KiB total -> >= 3 chunks!
        client.recordSpan({ name: `mb-${i}`, attributes: { text: "🚀".repeat(550) } });
      }
      mockDoc.visibilityState = "hidden";
      for (const fn of listeners.get("visibilitychange") || []) fn();
      // Wait for async keepalive flush promises
      for (let i = 0; i < 50 && client.stats().queuedSpans > 0; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      await new Promise((r) => setTimeout(r, 30));

      check(fetchCalls.length >= 2, `§3c keepalive must split > 48 KiB batch into multiple chunks, got ${fetchCalls.length}`);
      check(fetchCalls.every((c) => c.keepalive === true), "§3c visibilitychange hidden flush must use keepalive: true");
      check(
        fetchCalls.every((c) => c.bytes <= MAX_KEEPALIVE_BYTES),
        `§3c every keepalive chunk MUST be <= ${MAX_KEEPALIVE_BYTES} B UTF-8, got max ${Math.max(...fetchCalls.map((c) => c.bytes))}`,
      );

      // Direct chunkKeepalivePayload unit check with oversized single record dropped cleanly
      const huge = chunkKeepalivePayload(
        [{ name: "ok" }, { name: "x".repeat(60_000) }],
        (xs) => encodeTracePayload(xs, []),
        MAX_KEEPALIVE_BYTES,
      );
      check(huge.chunks.length === 1 && huge.dropped === 1, "§3c oversize single keepalive item must be dropped cleanly");
      check(encodeClientAttributes({ "taut.lock_sha256": "x", ok: 1 }).length === 1, "§3c encodeClientAttributes guard");
      check(CLIENT_SEV.ERROR === 17, "§3c client severity enum");

      client.dispose();
      check((listeners.get("visibilitychange")?.size ?? 0) === 0, "§3c dispose removes visibilitychange listener");
      console.log(`  [§3c] otel_client (traces+logs only, attr guard, ${fetchCalls.length} keepalive chunks <= 48 KiB UTF-8): PASS`);
    }

    // =========================================================================
    // §4. Hardened Relay Fuzzing (`otel_relay.mjs` -> real local mock collector)
    // =========================================================================
    {
      collector.reset();

      // 4.1 Disabled by default!
      const disabledRelay = createOtlpRelay({ upstream: collector.url, origins: ["https://app.example"] });
      for (const [m, p] of [["POST", "/v1/traces"], ["POST", "/v1/logs"], ["GET", "/api/otlp/status"]] as const) {
        const r = await disabledRelay.handle(new Request(`https://app.example${p}`, { method: m }));
        check(r.status === 404, `§4.1 disabled relay must return 404 on ${m} ${p}, got ${r.status}`);
      }
      check(collector.requests.length === 0 && collector.probeCount === 0, "§4.1 disabled relay must never contact upstream");

      // 4.2 Enabled hardened relay
      let relayNow = 1_700_000_000_000;
      const relay = createOtlpRelay({
        enabled: true,
        upstream: collector.url,
        app: "billing",
        origins: ["https://app.example"],
        auth: { _secret: "Bearer relay-server-secret" },
        burst: 3,
        rps: 1,
        daily: 200_000,
        ttl: 30_000,
        probe: 200,
        key: (req) => req.headers.get("x-test-client") || "c1",
        now: () => relayNow,
      });

      const validTraceBody = JSON.stringify({
        resourceSpans: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "billing-server" } },
                { key: "taut.lock_sha256", value: { stringValue: "spoofed-lock" } },
              ],
            },
            scopeSpans: [
              {
                spans: Array.from({ length: 80 }, (_, idx) => ({
                  traceId: "0123456789abcdef0123456789abcdef",
                  spanId: (idx + 1).toString(16).padStart(16, "0"),
                  name: `browser-span-${idx}`,
                  kind: 3,
                  startTimeUnixNano: "1735465030000000000",
                  endTimeUnixNano: "1735465030005000000",
                  status: { code: 1 },
                  evilInjected: "SHOULD_BE_STRIPPED",
                  attributes:
                    idx === 0
                      ? [
                          { key: "taut.lock_sha256", value: { stringValue: "NO" } },
                          { key: "op_key", value: { stringValue: "NO" } },
                          ...Array.from({ length: 75 }, (_, j) => ({
                            key: `attr_${j}`,
                            value: { stringValue: `val_${j}` },
                          })),
                        ]
                      : [],
                })),
              },
            ],
          },
        ],
      });

      // Path traversal, /v1/metrics, query strings, wildcards, wrong methods -> ZERO upstream hits!
      const badRoutes: Array<[string, string, number]> = [
        ["POST", "/v1/metrics", 404],
        ["POST", "/../admin", 404],
        ["POST", "/../../admin", 404],
        ["POST", "/v1/../admin", 404],
        ["POST", "/v1/%2e%2e/admin", 404],
        ["POST", "/v1/traces?debug=1", 404],
        ["POST", "/v1/logs?foo=bar", 404],
        ["POST", "/v1/traces#frag", 404],
        ["POST", "/v1/traces/extra", 404],
        ["POST", "/api/otlp/v1/traces", 404],
        ["GET", "/v1/traces", 405],
        ["PUT", "/v1/logs", 405],
        ["POST", "/api/otlp/status", 405],
      ];
      for (const [m, p, expectedStatus] of badRoutes) {
        const r = await relay.handle(
          new Request(`https://app.example${p}`, {
            method: m,
            headers: { origin: "https://app.example", "content-type": "application/json" },
            ...(m === "POST" || m === "PUT" ? { body: "{}" } : {}),
          }),
        );
        check(r.status === expectedStatus, `§4.2 ${m} ${p} expected ${expectedStatus}, got ${r.status}`);
      }

      // Origin/CSRF, content-encoding (anti-gzip-bomb), content-type, > 64 KiB body, invalid JSON/OTLP
      const rNoOrigin = await relay.handle(
        new Request("https://app.example/v1/traces", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        }),
      );
      check(rNoOrigin.status === 403, `§4.2 missing Origin must be 403, got ${rNoOrigin.status}`);

      const rEvilOrigin = await relay.handle(
        new Request("https://app.example/v1/traces", {
          method: "POST",
          headers: { origin: "https://evil.attacker", "content-type": "application/json" },
          body: "{}",
        }),
      );
      check(rEvilOrigin.status === 403, `§4.2 evil Origin must be 403, got ${rEvilOrigin.status}`);

      const rGzipBomb = await relay.handle(
        new Request("https://app.example/v1/traces", {
          method: "POST",
          headers: {
            origin: "https://app.example",
            "content-type": "application/json",
            "content-encoding": "gzip",
          },
          body: gzipSync(Buffer.from("{}")),
        }),
      );
      check(rGzipBomb.status === 415, `§4.2 content-encoding: gzip must be 415, got ${rGzipBomb.status}`);

      const rBadCt = await relay.handle(
        new Request("https://app.example/v1/traces", {
          method: "POST",
          headers: { origin: "https://app.example", "content-type": "text/plain" },
          body: "{}",
        }),
      );
      check(rBadCt.status === 415, `§4.2 text/plain must be 415, got ${rBadCt.status}`);

      const rTooBig = await relay.handle(
        new Request("https://app.example/v1/traces", {
          method: "POST",
          headers: {
            origin: "https://app.example",
            "content-type": "application/json",
            "x-test-client": "big-client",
          },
          body: "x".repeat(65_537),
        }),
      );
      check(rTooBig.status === 413, `§4.2 > 64 KiB body must be 413, got ${rTooBig.status}`);

      const rBadJson = await relay.handle(
        new Request("https://app.example/v1/traces", {
          method: "POST",
          headers: {
            origin: "https://app.example",
            "content-type": "application/json",
            "x-test-client": "bad-json-client",
          },
          body: "{not-json",
        }),
      );
      check(rBadJson.status === 400, `§4.2 invalid JSON must be 400, got ${rBadJson.status}`);

      check(collector.requests.length === 0, "§4.2 none of the fuzzed invalid requests may hit upstream");

      // 4.3 Valid traces request: verify decode & re-encode, resource overwrite, caps, header stripping, Secret injection!
      const rOk = await relay.handle(
        new Request("https://app.example/v1/traces", {
          method: "POST",
          headers: {
            origin: "https://app.example",
            "content-type": "application/json; charset=utf-8",
            cookie: "session=super-secret-cookie",
            authorization: "Bearer browser-spoofed-token",
            "x-forwarded-for": "10.0.0.1",
            "x-test-client": "good-1",
          },
          body: validTraceBody,
        }),
      );
      check(rOk.status === 202, `§4.3 valid trace relay expected 202, got ${rOk.status}`);
      check(rOk.headers.get("cache-control") === "no-store", "§4.3 relay must send Cache-Control: no-store");
      check(collector.requests.length === 1, "§4.3 collector should receive 1 re-encoded trace batch");

      const upReq = collector.requests[0];
      check(upReq.headers["cookie"] === undefined, "§4.3 Cookie header MUST be stripped");
      check(upReq.headers["x-forwarded-for"] === undefined, "§4.3 X-Forwarded-For MUST be stripped");
      check(upReq.headers["authorization"] === "Bearer relay-server-secret", "§4.3 server Secret Authorization MUST replace browser header");
      check(!upReq.bodyText.includes("billing-server"), "§4.3 spoofed service.name: billing-server MUST be overwritten");
      check(!upReq.bodyText.includes("spoofed-lock"), "§4.3 spoofed taut.lock_sha256 MUST be stripped");
      check(!upReq.bodyText.includes("SHOULD_BE_STRIPPED"), "§4.3 decode & re-encode MUST strip arbitrary keys");

      const upRs = (upReq.json as { resourceSpans: Array<{ resource: { attributes: Array<{ key: string; value: { stringValue: string } }> }; scopeSpans: Array<{ spans: Array<{ attributes: Array<{ key: string }> }> }> }> }).resourceSpans[0];
      check(
        upRs.resource.attributes.length === 2 &&
          upRs.resource.attributes[0].key === "service.name" &&
          upRs.resource.attributes[0].value.stringValue === "billing-browser" &&
          upRs.resource.attributes[1].key === "taut.telemetry.source" &&
          upRs.resource.attributes[1].value.stringValue === "browser_untrusted",
        `§4.3 server resource overwrite mismatch: ${JSON.stringify(upRs.resource.attributes)}`,
      );
      const upSpans = upRs.scopeSpans[0].spans;
      check(upSpans.length === 64, `§4.3 batch items must be capped to <= 64, got ${upSpans.length}`);
      check(upSpans[0].attributes.length <= 64, `§4.3 attrs must be capped to <= 64, got ${upSpans[0].attributes.length}`);
      check(
        !upSpans[0].attributes.some((a) => a.key === "taut.lock_sha256" || a.key === "op_key"),
        "§4.3 forbidden browser span attrs must be stripped",
      );

      // Valid logs relay
      const rLog = await relay.handle(
        new Request("https://app.example/v1/logs", {
          method: "POST",
          headers: { origin: "https://app.example", "content-type": "application/json", "x-test-client": "good-log" },
          body: JSON.stringify({
            resourceLogs: [{
              resource: { attributes: [{ key: "service.name", value: { stringValue: "spoofed-api" } }] },
              scopeLogs: [{ logRecords: [{ timeUnixNano: "1735465030000000000", severityNumber: 13, body: { stringValue: "hello" }, attributes: [{ key: "ok", value: { boolValue: true } }] }] }],
            }],
          }),
        }),
      );
      check(rLog.status === 202, `§4.3 valid logs relay expected 202, got ${rLog.status}`);
      check(collector.requests[1].bodyText.includes("billing-browser") && !collector.requests[1].bodyText.includes("spoofed-api"), "§4.3 logs resource overwrite");

      // 4.4 Upstream error non-reflection & redirect: "error"
      collector.reset();
      collector.setBehavior((_req, res) => {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("INTERNAL_COLLECTOR_URL=http://10.9.8.7:4318/secret-leak");
        return true;
      });
      const rUpErr = await relay.handle(
        new Request("https://app.example/v1/logs", {
          method: "POST",
          headers: { origin: "https://app.example", "content-type": "application/json", "x-test-client": "err-test" },
          body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [] }] }] }),
        }),
      );
      const errBody = await rUpErr.text();
      check(rUpErr.status === 502, `§4.4 upstream 500 must map to 502, got ${rUpErr.status}`);
      check(!errBody.includes("10.9.8.7") && !errBody.includes("INTERNAL_COLLECTOR_URL"), "§4.4 MUST NEVER reflect collector error/URL to browser");

      collector.setBehavior((_req, res) => {
        res.writeHead(302, { location: "http://127.0.0.1:1/ssrf-target" });
        res.end();
        return true;
      });
      const rRedir = await relay.handle(
        new Request("https://app.example/v1/logs", {
          method: "POST",
          headers: { origin: "https://app.example", "content-type": "application/json", "x-test-client": "redir-test" },
          body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [] }] }] }),
        }),
      );
      check(rRedir.status === 502, `§4.4 redirect: "error" must block 302 with 502, got ${rRedir.status}`);

      // 4.5 Rate-limit burst + token refill + daily byte budget
      collector.reset();
      const tinyLog = JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [] }] }] });
      const rlStatuses: number[] = [];
      for (let i = 0; i < 4; i++) {
        const r = await relay.handle(
          new Request("https://app.example/v1/logs", {
            method: "POST",
            headers: { origin: "https://app.example", "content-type": "application/json", "x-test-client": "burst-ip" },
            body: tinyLog,
          }),
        );
        rlStatuses.push(r.status);
      }
      check(JSON.stringify(rlStatuses) === JSON.stringify([202, 202, 202, 429]), `§4.5 burst=3 rate limit mismatch: ${JSON.stringify(rlStatuses)}`);
      relayNow += 1000; // refill 1 token
      const rRefill = await relay.handle(
        new Request("https://app.example/v1/logs", {
          method: "POST",
          headers: { origin: "https://app.example", "content-type": "application/json", "x-test-client": "burst-ip" },
          body: tinyLog,
        }),
      );
      check(rRefill.status === 202, `§4.5 token bucket refill after 1s expected 202, got ${rRefill.status}`);

      // Daily byte budget exhaustion & UTC day rollover
      let budgetNow = 1_700_000_000_000;
      const budgetRelay = createOtlpRelay({
        enabled: true,
        upstream: collector.url,
        origins: ["https://app.example"],
        burst: 100,
        daily: 120,
        now: () => budgetNow,
      });
      const rB1 = await budgetRelay.handle(new Request("https://app.example/v1/logs", { method: "POST", headers: { origin: "https://app.example", "content-type": "application/json" }, body: tinyLog }));
      const rB2 = await budgetRelay.handle(new Request("https://app.example/v1/logs", { method: "POST", headers: { origin: "https://app.example", "content-type": "application/json" }, body: tinyLog }));
      const rB3 = await budgetRelay.handle(new Request("https://app.example/v1/logs", { method: "POST", headers: { origin: "https://app.example", "content-type": "application/json" }, body: tinyLog }));
      check(rB1.status === 202 && rB2.status === 202 && rB3.status === 429, `§4.5 daily byte budget expected 202/202/429, got ${rB1.status}/${rB2.status}/${rB3.status}`);
      budgetNow += 86_400_000; // next UTC day
      const rBNextDay = await budgetRelay.handle(new Request("https://app.example/v1/logs", { method: "POST", headers: { origin: "https://app.example", "content-type": "application/json" }, body: tinyLog }));
      check(rBNextDay.status === 202, `§4.5 daily budget must reset next UTC day, got ${rBNextDay.status}`);

      // Concurrent daily byte budget race: 2 simultaneous requests against a 1-body cap MUST NEVER both succeed!
      collector.reset();
      const concRelay = createOtlpRelay({
        enabled: true,
        upstream: collector.url,
        origins: ["https://app.example"],
        burst: 100,
        daily: Buffer.byteLength(tinyLog, "utf8"),
        now: () => budgetNow,
      });
      const mkLogReq = () =>
        new Request("https://app.example/v1/logs", {
          method: "POST",
          headers: { origin: "https://app.example", "content-type": "application/json" },
          body: tinyLog,
        });
      const [cr1, cr2] = await Promise.all([concRelay.handle(mkLogReq()), concRelay.handle(mkLogReq())]);
      const concStatuses = [cr1.status, cr2.status].sort((a, b) => a - b);
      check(
        JSON.stringify(concStatuses) === JSON.stringify([202, 429]),
        `§4.5 concurrent 1-body daily cap MUST allow exactly 1 request ([202, 429]), got ${JSON.stringify(concStatuses)}`,
      );
      check(
        collector.requests.length === 1,
        `§4.5 concurrent 1-body daily cap MUST forward exactly 1 upstream request, got ${collector.requests.length}`,
      );

      // Opus P2-5: rotating spoofed `x-forwarded-for` MUST NOT bypass burst rate limit by default!
      collector.reset();
      const untrustedXffRelay = createOtlpRelay({
        enabled: true,
        upstream: collector.url,
        origins: ["https://a.example"],
        burst: 30,
        rps: 0.0001,
        fetch: async () => new Response("{}", { status: 200 }),
        now: () => budgetNow,
      });
      let spoofPassed = 0;
      let spoofLimited = 0;
      for (let i = 0; i < 500; i++) {
        const r = await untrustedXffRelay.handle(
          new Request("https://a.example/v1/logs", {
            method: "POST",
            headers: {
              origin: "https://a.example",
              "content-type": "application/json",
              "x-forwarded-for": `203.0.113.${(i % 250) + 1}`,
            },
            body: tinyLog,
          }),
        );
        if (r.status === 202) spoofPassed++;
        else if (r.status === 429) spoofLimited++;
      }
      check(
        spoofPassed === 30 && spoofLimited === 470,
        `§4.5 P2-5 rotating x-forwarded-for without trustProxy MUST enforce burst=30 (expected 30/470, got ${spoofPassed}/${spoofLimited})`,
      );

      // Non-boolean truthy `trustProxy: "true"` MUST NOT opt in (strict `=== true`)!
      const nonBoolTrustRelay = createOtlpRelay({
        enabled: true,
        upstream: collector.url,
        origins: ["https://a.example"],
        burst: 1,
        rps: 0.0001,
        trustProxy: "true",
        fetch: async () => new Response("{}", { status: 200 }),
        now: () => budgetNow,
      } as never);
      const rNb1 = await nonBoolTrustRelay.handle(
        new Request("https://a.example/v1/logs", {
          method: "POST",
          headers: { origin: "https://a.example", "content-type": "application/json", "x-forwarded-for": "198.51.100.1" },
          body: tinyLog,
        }),
      );
      const rNb2 = await nonBoolTrustRelay.handle(
        new Request("https://a.example/v1/logs", {
          method: "POST",
          headers: { origin: "https://a.example", "content-type": "application/json", "x-forwarded-for": "198.51.100.2" },
          body: tinyLog,
        }),
      );
      check(
        rNb1.status === 202 && rNb2.status === 429,
        `§4.5 P2-5 non-boolean trustProxy="true" must still ignore x-forwarded-for (expected 202/429, got ${rNb1.status}/${rNb2.status})`,
      );

      // Explicit `trustProxy: true` opts into per-client `x-forwarded-for` bucketing
      const trustedXffRelay = createOtlpRelay({
        enabled: true,
        upstream: collector.url,
        origins: ["https://a.example"],
        burst: 1,
        rps: 0.0001,
        trustProxy: true,
        fetch: async () => new Response("{}", { status: 200 }),
        now: () => budgetNow,
      } as never);
      const mkXffReq = (origin: string, xff?: string) =>
        new Request(`${origin}/v1/logs`, {
          method: "POST",
          headers: { origin, "content-type": "application/json", ...(xff ? { "x-forwarded-for": xff } : {}) },
          body: tinyLog,
        });
      const rClientA1 = await trustedXffRelay.handle(mkXffReq("https://a.example", "198.51.100.1"));
      const rClientA2 = await trustedXffRelay.handle(mkXffReq("https://a.example", "198.51.100.1"));
      const rClientB1 = await trustedXffRelay.handle(mkXffReq("https://a.example", "198.51.100.2"));
      check(
        rClientA1.status === 202 && rClientA2.status === 429 && rClientB1.status === 202,
        `§4.5 P2-5 trustProxy:true must isolate x-forwarded-for buckets (expected 202/429/202), got ${rClientA1.status}/${rClientA2.status}/${rClientB1.status}`,
      );

      // Explicit `req.socket.remoteAddress` / `o.peerIp` isolates peers while ignoring spoofed `x-forwarded-for`
      const peerRelay = createOtlpRelay({
        enabled: true,
        upstream: collector.url,
        origins: ["https://a.example"],
        burst: 1,
        rps: 0.0001,
        fetch: async () => new Response("{}", { status: 200 }),
        now: () => budgetNow,
      });
      const mkSockReq = (ip: string, xff: string) => {
        const r = mkXffReq("https://a.example", xff);
        Object.defineProperty(r, "socket", { value: { remoteAddress: ip } });
        return r;
      };
      const rPeer1a = await peerRelay.handle(mkSockReq("10.0.0.1", "1.1.1.1"));
      const rPeer1b = await peerRelay.handle(mkSockReq("10.0.0.1", "2.2.2.2"));
      const rPeer2a = await peerRelay.handle(mkSockReq("10.0.0.2", "3.3.3.3"));
      check(
        rPeer1a.status === 202 && rPeer1b.status === 429 && rPeer2a.status === 202,
        `§4.5 P2-5 req.socket.remoteAddress must isolate peers while ignoring xff (expected 202/429/202), got ${rPeer1a.status}/${rPeer1b.status}/${rPeer2a.status}`,
      );

      // Opus P2: 4,096-key cap MUST evict ONLY the oldest key (FIFO), NEVER map.clear() resetting active clients!
      const evictRelay = createOtlpRelay({
        enabled: true,
        upstream: collector.url,
        origins: ["https://app.example"],
        burst: 1,
        rps: 0.0001,
        key: (req) => req.headers.get("x-k") || "fallback",
        fetch: async () => new Response("{}", { status: 200 }),
        now: () => budgetNow,
      });
      const mkKeyReq = (k: string) =>
        new Request("https://app.example/v1/logs", {
          method: "POST",
          headers: { origin: "https://app.example", "content-type": "application/json", "x-k": k },
          body: tinyLog,
        });
      check((await evictRelay.handle(mkKeyReq("oldest-0"))).status === 202, "§4.5 P2 oldest-0 first req");
      check((await evictRelay.handle(mkKeyReq("active-victim"))).status === 202, "§4.5 P2 active-victim first req");
      check((await evictRelay.handle(mkKeyReq("active-victim"))).status === 429, "§4.5 P2 active-victim exhausted");
      for (let i = 0; i < 4095; i++) {
        await evictRelay.handle(mkKeyReq(`fill-${i}`));
      }
      // Total 4,097 unique keys inserted -> oldest-0 evicted, active-victim STILL rate-limited!
      const victimAfterEvict = await evictRelay.handle(mkKeyReq("active-victim"));
      check(
        victimAfterEvict.status === 429,
        `§4.5 P2 4096-key FIFO eviction MUST NOT clear active-victim's rate limit (expected 429), got ${victimAfterEvict.status}`,
      );

      // 4.6 Single-flight cached GET /api/otlp/status: 100 concurrent requests -> EXACTLY 1 upstream probe!
      collector.reset();
      collector.setBehavior(async (req, res) => {
        if (req.method === "HEAD") {
          await new Promise((r) => setTimeout(r, 30));
          res.writeHead(200);
          res.end();
          return true;
        }
        return false;
      });
      const statusResponses = await Promise.all(
        Array.from({ length: 100 }, () =>
          relay.handle(new Request("https://app.example/api/otlp/status", { method: "GET" })),
        ),
      );
      const statusBodies = await Promise.all(statusResponses.map((r) => r.json() as Promise<{ accepting: boolean }>));
      check(statusResponses.every((r) => r.status === 200 && r.headers.get("cache-control") === "no-store"), "§4.6 all 100 status responses must be 200 + no-store");
      check(statusBodies.every((b) => b.accepting === true), "§4.6 all 100 status responses must report { accepting: true }");
      check(collector.probeCount === 1, `§4.6 100 concurrent /api/otlp/status MUST coalesce into 1 upstream probe, got ${collector.probeCount}`);

      // Subsequent call inside 30s TTL hits cache (still 1 probe!)
      relayNow += 15_000;
      const rCached = await relay.handle(new Request("https://app.example/api/otlp/status", { method: "GET" }));
      check((await rCached.json() as { accepting: boolean }).accepting === true && collector.probeCount === 1, "§4.6 status cache must serve within 30s TTL");

      // After 30s TTL with hanging upstream (> 200ms probe timeout) -> aborts & returns { accepting: false }
      relayNow += 20_000;
      collector.setBehavior(async (req, _res) => {
        if (req.method === "HEAD") {
          await new Promise((r) => setTimeout(r, 500));
          return true;
        }
        return false;
      });
      const rTimedOut = await relay.handle(new Request("https://app.example/api/otlp/status", { method: "GET" }));
      const timedBody = (await rTimedOut.json()) as { accepting: boolean };
      check(rTimedOut.status === 200 && timedBody.accepting === false && collector.probeCount === 2, `§4.6 timed-out probe must return 200 { accepting: false }, got status=${rTimedOut.status} body=${JSON.stringify(timedBody)} probes=${collector.probeCount}`);
      console.log("  [§4] otel_relay fuzzing (disabled default, 2-path allowlist, decode+reencode, spoof/gzip/64KiB/Origin/rate/budget, 100->1 status probe): PASS");
    }
  } finally {
    await collector.close();
  }

  // ===========================================================================
  // §5. Cleanup & Process Hygiene (`zombieZ3 == 0`)
  // ===========================================================================
  for (const d of temps) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {}
  }
  const z3After = countOrphanZ3();
  check(z3After <= z3Before, `§5 orphan Z3 processes detected: before=${z3Before}, after=${z3After}`);

  const summary = {
    status: failed === 0 ? "PASS" : "FAIL",
    engine: ENGINE,
    passed,
    failed,
    sizes: sizeReport,
    zombieZ3: Math.max(0, z3After - z3Before),
  };
  console.log(JSON.stringify(summary, null, 2));
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  for (const d of temps) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {}
  }
  process.exit(1);
});
