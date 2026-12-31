/**
 * RFC-0002 Stage 1b — Resilient Outbound HTTP Client & Production Server Lifecycle Suite
 * (`std/Std/HttpClient.tt`, `std/Std/Server.tt`,
 *  `std/runtime/_taut_http_client.{mjs,d.ts}`, `std/runtime/_taut_server.{mjs,d.ts}`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_s1b_http_server.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_rfc2_s1b_http_server.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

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
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    }
  }
  if (!bin) {
    for (const cand of [
      resolve(__dirname, "../tautc"),
      resolve(__dirname, "../taut_driver"),
      "/tmp/tautc_s0_opt3",
      "/tmp/tautc-s1b",
      "/tmp/tautc-s0-rfc2",
    ]) {
      if (existsSync(cand)) {
        bin = cand;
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

function collectStdFiles(root: string, dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "manifest.json" || name === "build_manifest.ts" || name === ".keep") continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) collectStdFiles(root, p, out);
    else if (st.isFile()) out.push(relative(root, p).replace(/\\/g, "/"));
  }
}

function createStage1bStdSidecar(baseTmp: string): string {
  const stdCopy = join(baseTmp, "std_s1b");
  cpSync(STD_DIR, stdCopy, { recursive: true });
  const rels: string[] = [];
  collectStdFiles(stdCopy, stdCopy, rels);
  rels.sort();
  const manifest = {
    format_version: 1,
    taut_spec_version: "3.4",
    files: rels.map((rel) => {
      const buf = readFileSync(join(stdCopy, rel));
      return {
        path: rel,
        sha256: createHash("sha256").update(buf).digest("hex"),
        bytes: buf.length,
      };
    }),
  };
  writeFileSync(join(stdCopy, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return stdCopy;
}

async function startTestHttpServer(): Promise<{
  port: number;
  baseUrl: string;
  hits: Record<string, number>;
  lastHeaders: Record<string, Record<string, string | string[] | undefined>>;
  close: () => Promise<void>;
}> {
  const hits: Record<string, number> = {};
  const lastHeaders: Record<string, Record<string, string | string[] | undefined>> = {};
  let flakyCount = 0;

  const srv = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    hits[path] = (hits[path] ?? 0) + 1;
    lastHeaders[path] = { ...req.headers };

    if (path === "/ok") {
      res.writeHead(200, { "content-type": "application/octet-stream", "x-custom": "hello" });
      res.end(Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x42]));
      return;
    }
    if (path === "/CasePath") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("CASE_OK:" + (req.url ?? ""));
      return;
    }
    if (path === "/echo-trace") {
      const tp = typeof req.headers["traceparent"] === "string" ? req.headers["traceparent"] : "";
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(tp);
      return;
    }
    if (path === "/redir-meta") {
      res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
      res.end("redirecting");
      return;
    }
    if (path === "/redir-ok") {
      res.writeHead(302, { location: "/ok" });
      res.end("redirecting");
      return;
    }
    if (path === "/stream-huge") {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      const chunk = Buffer.alloc(1024, 0x61);
      let sent = 0;
      const sendNext = (): void => {
        if (res.destroyed || sent >= 20) {
          if (!res.destroyed) res.end();
          return;
        }
        sent++;
        res.write(chunk);
        setTimeout(sendNext, 2);
      };
      sendNext();
      return;
    }
    if (path === "/cl-huge") {
      res.writeHead(200, { "content-length": "10485760", "content-type": "application/octet-stream" });
      res.write(Buffer.alloc(128, 0x62));
      return;
    }
    if (path === "/slow") {
      setTimeout(() => {
        if (!res.destroyed) {
          res.writeHead(200, { "content-type": "text/plain" });
          res.end("finally");
        }
      }, 400);
      return;
    }
    if (path === "/flaky") {
      flakyCount++;
      if (flakyCount === 1) {
        res.writeHead(503, { "retry-after": "0" });
        res.end("busy");
      } else {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("recovered:" + flakyCount);
      }
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  await new Promise<void>((resolveListen) => srv.listen(0, "127.0.0.1", () => resolveListen()));
  const addr = srv.address() as AddressInfo;
  return {
    port: addr.port,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    hits,
    lastHeaders,
    close: () =>
      new Promise<void>((resolveClose) => {
        srv.closeAllConnections?.();
        srv.close(() => resolveClose());
      }),
  };
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`=== RFC-0002 Stage 1b Std.HttpClient & Std.Server Suite (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  const baseTmp = mkTmp("taut_s1b_http_srv_");
  const stdDir = createStage1bStdSidecar(baseTmp);

  try {
    // -------------------------------------------------------------------------
    // §0. Format, tsc --strict, Gzip-9 Budgets, 0 B Unused, & Realm Checks
    // -------------------------------------------------------------------------
    {
      const hcTt = join(STD_DIR, "Std/HttpClient.tt");
      const hcMjs = join(STD_DIR, "runtime/_taut_http_client.mjs");
      const hcDts = join(STD_DIR, "runtime/_taut_http_client.d.ts");
      const svTt = join(STD_DIR, "Std/Server.tt");
      const svMjs = join(STD_DIR, "runtime/_taut_server.mjs");
      const svDts = join(STD_DIR, "runtime/_taut_server.d.ts");

      for (const p of [hcTt, hcMjs, hcDts, svTt, svMjs, svDts]) {
        check(existsSync(p), `§0 missing file ${p}`);
      }

      const fmtHc = runBin(bin, ["fmt", "--check", hcTt]);
      check(fmtHc.status === 0, `§0 tautc fmt --check failed on Std/HttpClient.tt: ${fmtHc.stdout}\n${fmtHc.stderr}`);
      const fmtSv = runBin(bin, ["fmt", "--check", svTt]);
      check(fmtSv.status === 0, `§0 tautc fmt --check failed on Std/Server.tt: ${fmtSv.stdout}\n${fmtSv.stderr}`);

      const tsc = runBin("tsc", ["--noEmit", "--strict", hcDts, svDts]);
      check(tsc.status === 0, `§0 tsc --noEmit --strict failed: ${tsc.stdout}\n${tsc.stderr}`);

      const hcBytes = readFileSync(hcMjs);
      const svBytes = readFileSync(svMjs);
      const hcGz9 = gzipSync(hcBytes, { level: 9 }).length;
      const svGz9 = gzipSync(svBytes, { level: 9 }).length;
      check(hcGz9 <= 3100, `§0 _taut_http_client.mjs gz9 ${hcGz9} B exceeds 3,100 B budget (raw=${hcBytes.length} B)`);
      check(svGz9 <= 3100, `§0 _taut_server.mjs gz9 ${svGz9} B exceeds 3,100 B budget (raw=${svBytes.length} B)`);

      for (const [name, src] of [
        ["_taut_http_client.mjs", hcBytes.toString("utf8")],
        ["_taut_server.mjs", svBytes.toString("utf8")],
      ]) {
        check(!/\bimport\b|\brequire\s*\(/.test(src), `§0 ${name} must have ZERO external imports/requires`);
      }

      // 0 B unused: pure module must not import or emit either runtime
      const pureProj = mkTmp("taut_s1b_pure_");
      const pureOut = join(pureProj, "out");
      writeProjFile(
        pureProj,
        "src/App/Pure.tt",
        `module App.Pure
realm shared
pub export fn dbl(x: Int) -> Int
  requires x >= -1000 && x <= 1000
= x + x
`,
      );
      const bp = runBin(bin, ["--std-dir", stdDir, "--allow-unpinned-std", "build", "--js", "--no-cache", pureProj, "--out", pureOut]);
      check(bp.status === 0, `§0 pure build failed: ${bp.stderr}`);
      const pureJs = readFileSync(join(pureOut, "_internal/App.Pure.mjs"), "utf8");
      check(!pureJs.includes("_taut_http_client.mjs"), "§0 pure module must NOT import _taut_http_client.mjs");
      check(!pureJs.includes("_taut_server.mjs"), "§0 pure module must NOT import _taut_server.mjs");
      check(!existsSync(join(pureOut, "_taut_http_client.mjs")), "§0 pure project must NOT emit _taut_http_client.mjs");
      check(!existsSync(join(pureOut, "_taut_server.mjs")), "§0 pure project must NOT emit _taut_server.mjs");

      // Realm checks: Std.HttpClient (carries LiveHttpClient uses { Host }) & Std.Server are realm server
      const clientBadHcProj = mkTmp("taut_s1b_client_hc_bad_");
      writeProjFile(
        clientBadHcProj,
        "src/App/ClientHttp.tt",
        `module App.ClientHttp
realm client
import Std.HttpClient
pub fn check_url(u: Text) -> Bool = match Std.HttpClient.validate_url(url: u, allow_private_ips: false, allowed_hosts: []) {
  Ok(_) => true,
  Fail(_err) => false,
}
`,
      );
      const rBadHc = runBin(bin, ["--std-dir", stdDir, "--allow-unpinned-std", "check", "--json", clientBadHcProj]);
      check(rBadHc.status !== 0, "§0 realm client must REJECT importing realm server Std.HttpClient");

      const clientBadProj = mkTmp("taut_s1b_client_bad_");
      writeProjFile(
        clientBadProj,
        "src/App/ClientSrv.tt",
        `module App.ClientSrv
realm client
import Std.Server
pub fn bad() -> Int = Std.Server.default_lifecycle_config().drain_timeout_ms
`,
      );
      const rBad = runBin(bin, ["--std-dir", stdDir, "--allow-unpinned-std", "check", "--json", clientBadProj]);
      check(rBad.status !== 0, "§0 realm client must REJECT importing realm server Std.Server");

      // Astra P0-5 compile-time effect exclusion checks + Opus P2-11 opaque handle checks
      const p05Negs: Array<[string, string]> = [
        [
          "live_post_bypasses_without_host_write_nonidemp",
          `module App.NegLivePost
realm server
import Core.Option
import Std.HttpClient
fn guard(f: fn() -> Int uses e without { NonIdempotent, Write, Host }) -> Int uses e without { NonIdempotent, Write, Host } = f()
pub fn send() -> Int uses { Async } = guard(f: fn() => with_layer(Std.HttpClient.LiveHttpClient, fn() => {
  let _ = Std.HttpClient.request(req: Std.HttpClient.ClientRequest {
    method: Std.HttpClient.HttpMethod.Post,
    url: "https://example.org",
    headers: [],
    body: Core.Option.Option.None,
    traceparent: Core.Option.Option.None,
    idempotency_key: Core.Option.Option.None,
    config: Std.HttpClient.default_config(),
  }).await
  1
})).await
`,
        ],
        [
          "live_get_rejected_without_host",
          `module App.NegLiveHost
realm server
import Std.HttpClient
fn no_host(f: fn() -> Int uses e without { Host }) -> Int uses e without { Host } = f()
pub fn send() -> Int uses { Async, Host } = no_host(f: fn() => with_layer(Std.HttpClient.LiveHttpClient, fn() => {
  let _ = Std.HttpClient.get(url: "https://example.org", config: Std.HttpClient.default_config()).await
  1
})).await
`,
        ],
        [
          "sim_write_rejected_without_write",
          `module App.NegSimWrite
realm server
import Core.Option
import Std.HttpClient
fn no_write(f: fn() -> Int uses e without { Write }) -> Int uses e without { Write } = f()
pub fn send() -> Int uses { Async, Write, NonIdempotent } = no_write(f: fn() => with_layer(Std.HttpClient.SimHttpClient, fn() => {
  let _ = Std.HttpClient.request_write(req: Std.HttpClient.ClientRequest {
    method: Std.HttpClient.HttpMethod.Post,
    url: "https://example.org",
    headers: [],
    body: Core.Option.Option.None,
    traceparent: Core.Option.Option.None,
    idempotency_key: Core.Option.Option.None,
    config: Std.HttpClient.default_config(),
  }).await
  1
})).await
`,
        ],
        [
          "sim_write_rejected_without_nonidemp",
          `module App.NegSimNonIdemp
realm server
import Core.Option
import Std.HttpClient
fn idemp_only(f: fn() -> Int uses e without { NonIdempotent }) -> Int uses e without { NonIdempotent } = f()
pub fn send() -> Int uses { Async, Write, NonIdempotent } = idemp_only(f: fn() => with_layer(Std.HttpClient.SimHttpClient, fn() => {
  let _ = Std.HttpClient.request_write(req: Std.HttpClient.ClientRequest {
    method: Std.HttpClient.HttpMethod.Post,
    url: "https://example.org",
    headers: [],
    body: Core.Option.Option.None,
    traceparent: Core.Option.Option.None,
    idempotency_key: Core.Option.Option.None,
    config: Std.HttpClient.default_config(),
  }).await
  1
})).await
`,
        ],
        [
          "opaque_server_handle_unforgeable",
          `module App.NegForgeServer
realm server
import Std.Server
pub fn bad() -> Std.Server.ServerHandle = Std.Server.ServerHandle { id: 1 }
`,
        ],
        [
          "raw_send_idempotent_write_without_opkey",
          `module App.NegRawRetry
realm server
import Std.HttpClient
import Core.Bytes
pub fn bad() -> Int uses { Async, Write, Host } = with_layer(Std.HttpClient.LiveHttpClient, fn() => {
  let req = Std.HttpClient.RawClientRequest { method: "POST", url: "https://example.org/x", headers: [], body: Core.Bytes.from_utf8(s: "count"), hasBody: true, timeoutMs: 100, maxBytes: 100, allowPrivate: false, allowedHosts: ["example.org"], maxRedirects: 0, tracePolicy: 0, traceOrigin: "", traceAllow: [], traceparent: "" }
  let res = Std.HttpClient.OutboundHttp.send_idempotent_write(req: req).await
  res.status
}).await
`,
        ],
        [
          "sync_on_teardown_missing_scope",
          `module App.NegSyncTeardown
realm server
import Std.Server
pub fn bad() -> Int uses { Async } = {
  let srv = Std.Server.create(config: Std.Server.default_lifecycle_config())
  let _ = with_scope(fn(s) => {
    Std.Server.on_teardown(srv: srv, cb: fn() => ())
  }).await
  1
}
`,
        ],
        [
          "sync_on_telemetry_flush_missing_scope",
          `module App.NegSyncFlush
realm server
import Std.Server
pub fn bad() -> Int uses { Async } = {
  let srv = Std.Server.create(config: Std.Server.default_lifecycle_config())
  let _ = with_scope(fn(s) => {
    Std.Server.on_telemetry_flush(srv: srv, cb: fn() => ())
  }).await
  1
}
`,
        ],
      ];
      for (const [lbl, src] of p05Negs) {
        const np = mkTmp(`taut_s1b_neg_${lbl}_`);
        const modNm = src.match(/^module App\.(\w+)/m)![1];
        writeProjFile(np, `src/App/${modNm}.tt`, src);
        const nr = runBin(bin, ["--std-dir", stdDir, "--allow-unpinned-std", "check", "--json", np]);
        check(nr.status !== 0, `§0 negative '${lbl}' MUST be statically rejected: ${nr.stdout}`);
      }

      // Positive check: SimHttpClient + get PASSES without { Host, Write, NonIdempotent },
      // and request_idempotent_write PASSES without { Host, NonIdempotent }!
      const p05Pos = mkTmp("taut_s1b_pos_excl_");
      writeProjFile(
        p05Pos,
        "src/App/PosExcl.tt",
        `module App.PosExcl
realm server
import Core.Option
import Std.HttpClient
import Std.Ui.OpKey
fn guard_read(f: fn() -> Int uses e without { NonIdempotent, Write, Host }) -> Int uses e without { NonIdempotent, Write, Host } = f()
fn guard_idemp(f: fn() -> Int uses e without { NonIdempotent, Host }) -> Int uses e without { NonIdempotent, Host } = f()
pub fn ok_read() -> Int uses { Async } = guard_read(f: fn() => with_layer(Std.HttpClient.SimHttpClient, fn() => {
  let _ = Std.HttpClient.get(url: "https://example.org", config: Std.HttpClient.default_config()).await
  1
})).await
pub fn ok_idemp() -> Int uses { Async, Write } = guard_idemp(f: fn() => with_layer(Std.HttpClient.SimHttpClient, fn() => {
  let key = Std.Ui.OpKey.initial("inst-1")
  let _ = Std.HttpClient.request_idempotent_write(
    req: Std.HttpClient.ClientRequest {
      method: Std.HttpClient.HttpMethod.Post,
      url: "https://example.org",
      headers: [],
      body: Core.Option.Option.None,
      traceparent: Core.Option.Option.None,
      idempotency_key: Core.Option.Option.Some(key),
      config: Std.HttpClient.default_config(),
    },
    idempotency_key: key,
  ).await
  1
})).await
`,
      );
      const rPos = runBin(bin, ["--std-dir", stdDir, "--allow-unpinned-std", "check", "--json", p05Pos]);
      check(rPos.status === 0, `§0 positive effect exclusion check failed: ${rPos.stdout}\n${rPos.stderr}`);

      console.log(
        `  [§0] fmt --check, tsc --strict, gz9 (_taut_http_client=${hcGz9} B, _taut_server=${svGz9} B <= 3,100 B), 0 B unused, realms, effect exclusions & opaque handles (${engine}): OK`,
      );
    }

    // -------------------------------------------------------------------------
    // Build unified compiled Taut harness exercising Std.HttpClient & Std.Server
    // -------------------------------------------------------------------------
    const appProj = mkTmp("taut_s1b_app_");
    const appOut = join(appProj, "out");
    writeProjFile(
      appProj,
      "src/App/Harness.tt",
      `module App.Harness
realm server

import Core.Bytes
import Core.Option
import Core.Outcome
import Std.CircuitBreaker
import Std.HttpClient
import Std.Schedule
import Std.Server
import Std.Ui.OpKey

pub fn validate_url_str(url: Text, allow_priv: Bool, allowed: Array(Text)) -> (Bool, Text) = {
  match Std.HttpClient.validate_url(url: url, allow_private_ips: allow_priv, allowed_hosts: allowed) {
    Ok(u) => (true, u),
    Fail(err) => match err {
      Std.HttpClient.ClientError.SsrfBlocked(r) => (false, r),
      Std.HttpClient.ClientError.Transport(_)
      | Std.HttpClient.ClientError.Timeout
      | Std.HttpClient.ClientError.Aborted(_)
      | Std.HttpClient.ClientError.ResponseTooLarge { .. }
      | Std.HttpClient.ClientError.CircuitOpen { .. }
      | Std.HttpClient.ClientError.RedirectBlocked(_)
      | Std.HttpClient.ClientError.InvalidConfig(_) => (false, "other"),
    },
  }
}

pub fn parse_ra(raw: Text, now_ms: Int, max_wait: Int) -> Int = {
  match Std.HttpClient.parse_retry_after(header_value: raw, now_ms: now_ms, max_wait_ms: max_wait) {
    Core.Option.Option.Some(ms) => ms,
    Core.Option.Option.None => -1,
  }
}

pub fn sim_get(
  url: Text,
  allow_priv: Bool,
  allowed: Array(Text),
  max_bytes: Int,
  max_redir: Int,
  tp_mode: Int,
  tp_origin: Text,
  tp_allow: Array(Text),
  tp_val: Text,
) -> Outcome(Std.HttpClient.ClientResponse, Std.HttpClient.ClientError)
  uses { Async }
= {
  let pol = if tp_mode == 0 {
    Std.HttpClient.TracePropagation.Disabled
  } else if tp_mode == 1 {
    Std.HttpClient.TracePropagation.SameOrigin(tp_origin)
  } else {
    Std.HttpClient.TracePropagation.Allowlist(tp_allow)
  }
  let cfg = Std.HttpClient.ClientConfig {
    attempt_timeout_ms: 5_000,
    total_deadline_ms: 5_000,
    max_response_bytes: max_bytes,
    allow_private_ips: allow_priv,
    allowed_hosts: allowed,
    max_redirects: max_redir,
    trace_propagation: pol,
  }
  let tp_opt = if tp_val == "" {
    Core.Option.Option.None
  } else {
    Core.Option.Option.Some(tp_val)
  }
  with_layer(
    Std.HttpClient.SimHttpClient,
    fn() => Std.HttpClient.request_read(
      method: Std.HttpClient.ReadMethod.Get,
      url: url,
      headers: [("X-Test", "1"), ("traceparent", "00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01")],
      traceparent: tp_opt,
      config: cfg,
    ).await,
  ).await
}

pub fn live_get(
  url: Text,
  allow_priv: Bool,
  allowed: Array(Text),
  max_bytes: Int,
  max_redir: Int,
  timeout_ms: Int,
  tp_mode: Int,
  tp_origin: Text,
  tp_allow: Array(Text),
  tp_val: Text,
) -> Outcome(Std.HttpClient.ClientResponse, Std.HttpClient.ClientError)
  uses { Host, Async }
= {
  let pol = if tp_mode == 0 {
    Std.HttpClient.TracePropagation.Disabled
  } else if tp_mode == 1 {
    Std.HttpClient.TracePropagation.SameOrigin(tp_origin)
  } else {
    Std.HttpClient.TracePropagation.Allowlist(tp_allow)
  }
  let cfg = Std.HttpClient.ClientConfig {
    attempt_timeout_ms: timeout_ms,
    total_deadline_ms: timeout_ms,
    max_response_bytes: max_bytes,
    allow_private_ips: allow_priv,
    allowed_hosts: allowed,
    max_redirects: max_redir,
    trace_propagation: pol,
  }
  let tp_opt = if tp_val == "" {
    Core.Option.Option.None
  } else {
    Core.Option.Option.Some(tp_val)
  }
  with_layer(
    Std.HttpClient.LiveHttpClient,
    fn() => Std.HttpClient.request_read(
      method: Std.HttpClient.ReadMethod.Get,
      url: url,
      headers: [],
      traceparent: tp_opt,
      config: cfg,
    ).await,
  ).await
}

pub fn sim_retry(
  is_post: Bool,
  use_op_key: Bool,
  url: Text,
  max_attempts: Int,
) -> Outcome(Std.HttpClient.ClientResponse, Std.HttpClient.ClientError)
  uses { Async, Write, NonIdempotent }
= {
  let cfg = Std.HttpClient.ClientConfig {
    attempt_timeout_ms: 5_000,
    total_deadline_ms: 5_000,
    max_response_bytes: 65_536,
    allow_private_ips: false,
    allowed_hosts: [],
    max_redirects: 0,
    trace_propagation: Std.HttpClient.TracePropagation.Disabled,
  }
  let method = if is_post {
    Std.HttpClient.HttpMethod.Post
  } else {
    Std.HttpClient.HttpMethod.Get
  }
  let key_opt = if use_op_key {
    Core.Option.Option.Some(Std.Ui.OpKey.initial("inst-retry-1"))
  } else {
    Core.Option.Option.None
  }
  let req = Std.HttpClient.ClientRequest {
    method: method,
    url: url,
    headers: [],
    body: Core.Option.Option.None,
    traceparent: Core.Option.Option.None,
    idempotency_key: key_opt,
    config: cfg,
  }
  let sched = Std.Schedule.intersect(
    left: Std.Schedule.fixed(delay_ms: 5),
    right: Std.Schedule.max_attempts(limit: max_attempts),
  )
  with_layer(
    Std.HttpClient.SimHttpClient,
    fn() => Std.HttpClient.request_with_retry(req: req, schedule: sched, now_ms: 1_700_000_000_000, jitter_permille: 1000).await,
  ).await
}

pub fn sim_retry_deadlines(
  url: Text,
  attempt_to: Int,
  total_to: Int,
  delay_ms: Int,
  max_attempts: Int,
) -> Outcome(Std.HttpClient.ClientResponse, Std.HttpClient.ClientError)
  uses { Async }
= {
  let cfg = Std.HttpClient.ClientConfig {
    attempt_timeout_ms: attempt_to,
    total_deadline_ms: total_to,
    max_response_bytes: 65_536,
    allow_private_ips: false,
    allowed_hosts: [],
    max_redirects: 0,
    trace_propagation: Std.HttpClient.TracePropagation.Disabled,
  }
  let sched = Std.Schedule.intersect(
    left: Std.Schedule.fixed(delay_ms: delay_ms),
    right: Std.Schedule.max_attempts(limit: max_attempts),
  )
  with_layer(
    Std.HttpClient.SimHttpClient,
    fn() => Std.HttpClient.get_with_retry(url: url, config: cfg, schedule: sched, now_ms: 1_700_000_000_000, jitter_permille: 1000).await,
  ).await
}

pub fn sim_stream_get(
  url: Text,
  max_bytes: Int,
) -> (Outcome(Std.HttpClient.StreamMeta, Std.HttpClient.ClientError), Int, Int)
  uses { Async }
= {
  let cfg = Std.HttpClient.ClientConfig {
    attempt_timeout_ms: 5_000,
    total_deadline_ms: 5_000,
    max_response_bytes: max_bytes,
    allow_private_ips: false,
    allowed_hosts: [],
    max_redirects: 0,
    trace_propagation: Std.HttpClient.TracePropagation.Disabled,
  }
  let chunk_count = Ref.new(0)
  let total_seen = Ref.new(0)
  let res = with_layer(
    Std.HttpClient.SimHttpClient,
    fn() => Std.HttpClient.get_stream(
      url: url,
      config: cfg,
      on_chunk: fn(chunk: Core.Bytes.Bytes) => {
        Ref.set(chunk_count, Ref.get(chunk_count) + 1)
        Ref.set(total_seen, Ref.get(total_seen) + Core.Bytes.len(b: chunk))
      },
    ).await,
  ).await
  (res, Ref.get(chunk_count), Ref.get(total_seen))
}

pub fn live_retry(url: Text, allowed: Array(Text)) -> Outcome(Std.HttpClient.ClientResponse, Std.HttpClient.ClientError)
  uses { Host, Async }
= {
  let cfg = Std.HttpClient.ClientConfig {
    attempt_timeout_ms: 5_000,
    total_deadline_ms: 5_000,
    max_response_bytes: 65_536,
    allow_private_ips: false,
    allowed_hosts: allowed,
    max_redirects: 0,
    trace_propagation: Std.HttpClient.TracePropagation.Disabled,
  }
  let sched = Std.Schedule.intersect(
    left: Std.Schedule.fixed(delay_ms: 5),
    right: Std.Schedule.max_attempts(limit: 3),
  )
  with_layer(
    Std.HttpClient.LiveHttpClient,
    fn() => Std.HttpClient.get_with_retry(url: url, config: cfg, schedule: sched, now_ms: 1_700_000_000_000, jitter_permille: 1000).await,
  ).await
}

pub fn shared_breaker() -> Std.HttpClient.Breaker
= Std.HttpClient.new_breaker(cfg: Std.CircuitBreaker.config(failure_threshold: 2, cooldown_ms: 1000, max_probes: 1, success_threshold: 1))

pub fn lower_threshold(b: Std.HttpClient.Breaker) -> Bool
= Std.HttpClient.reconfigure_breaker(b, cfg: Std.CircuitBreaker.config(failure_threshold: 1, cooldown_ms: 1000, max_probes: 1, success_threshold: 1))

pub fn shared_call(b: Std.HttpClient.Breaker, now: Int) -> Bool
  uses { Async }
= with_layer(
  Std.HttpClient.SimHttpClient,
  fn() => {
    let (state, _) = Std.HttpClient.get_with_breaker(url: "https://api.example.com/cb", config: Std.HttpClient.default_config(), schedule: Std.Schedule.max_attempts(limit: 0), breaker: b, now_ms: now, jitter_permille: 1000).await
    Std.CircuitBreaker.is_open(state)
  },
).await

pub fn cancel_call(b: Std.HttpClient.Breaker, now: Int) -> Bool
  uses { Async }
= Scope.timeout(20, fn() => shared_call(b: b, now: now).await).await

pub fn sim_breaker_sequence(url: Text) -> (Bool, Bool, Bool, Bool)
  uses { Async }
= {
  let bcfg = Std.CircuitBreaker.config(failure_threshold: 2, cooldown_ms: 1000, max_probes: 1, success_threshold: 1)
  let breaker = Std.HttpClient.new_breaker(cfg: bcfg)
  let cfg = Std.HttpClient.default_config()
  let no_retry = Std.Schedule.max_attempts(limit: 0)
  with_layer(
    Std.HttpClient.SimHttpClient,
    fn() => {
      let (_s1, _r1) = Std.HttpClient.get_with_breaker(url: url, config: cfg, schedule: no_retry, breaker: breaker, now_ms: 1000, jitter_permille: 1000).await
      let (s2, _r2) = Std.HttpClient.get_with_breaker(url: url, config: cfg, schedule: no_retry, breaker: breaker, now_ms: 1010, jitter_permille: 1000).await
      let opened = Std.CircuitBreaker.is_open(s2)
      let (_s3, r3) = Std.HttpClient.get_with_breaker(url: url, config: cfg, schedule: no_retry, breaker: breaker, now_ms: 1500, jitter_permille: 1000).await
      let rejected_open = match r3 {
        Ok(_) => false,
        Fail(err) => match err {
          Std.HttpClient.ClientError.CircuitOpen { retry_after_ms } => retry_after_ms > 0,
          Std.HttpClient.ClientError.SsrfBlocked(_)
          | Std.HttpClient.ClientError.Transport(_)
          | Std.HttpClient.ClientError.Timeout
          | Std.HttpClient.ClientError.Aborted(_)
          | Std.HttpClient.ClientError.ResponseTooLarge { .. }
          | Std.HttpClient.ClientError.RedirectBlocked(_)
          | Std.HttpClient.ClientError.InvalidConfig(_) => false,
        },
      }
      let (s4, r4) = Std.HttpClient.get_with_breaker(url: url, config: cfg, schedule: no_retry, breaker: breaker, now_ms: 2500, jitter_permille: 1000).await
      let recovered_ok = match r4 {
        Ok(resp) => resp.status == 200,
        Fail(_err) => false,
      }
      let closed_again = Std.CircuitBreaker.is_closed(s4)
      (opened, rejected_open, recovered_ok, closed_again)
    },
  ).await
}

pub fn taut_parse_tp(raw: Text) -> Std.Server.ParsedTraceparent = Std.Server.parse_traceparent(raw: raw)

pub fn taut_extract_flood(
  policy_mode: Int,
  sampler_mode: Int,
  ratio: Int,
  max_ps: Int,
  burst: Int,
  tp: Text,
  ts: Text,
  count: Int,
  now_ms: Int,
) -> (Std.Server.IngressTrace, Std.Server.SamplerStats) = {
  let pol = if policy_mode == 1 {
    Std.Server.RemoteParentPolicy.TrustContinue
  } else {
    Std.Server.RemoteParentPolicy.LinkOnly
  }
  let smp = if sampler_mode == 0 {
    Std.Server.SamplerPolicy.Off
  } else if sampler_mode == 2 {
    Std.Server.SamplerPolicy.TrustedParent
  } else {
    Std.Server.SamplerPolicy.Ratio(ratio)
  }
  let h = Std.Server.create_sampler(
    config: Std.Server.IngressTraceConfig { remote_policy: pol, sampler: smp, max_per_sec: max_ps, burst: burst },
  )
  let first = Std.Server.extract_ingress_trace(sampler: h, traceparent: tp, tracestate: ts, now_ms: now_ms)
  let _ = flood_loop(h: h, tp: tp, ts: ts, now_ms: now_ms, rem: count - 1)
  let st = Std.Server.sampler_stats(sampler: h)
  let _ = Std.Server.destroy_sampler(sampler: h)
  (first, st)
}

fn flood_loop(h: Std.Server.SamplerHandle, tp: Text, ts: Text, now_ms: Int, rem: Int) -> Int = if rem <= 0 {
  0
} else {
  let _ = Std.Server.extract_ingress_trace(sampler: h, traceparent: tp, tracestate: ts, now_ms: now_ms)
  flood_loop(h: h, tp: tp, ts: ts, now_ms: now_ms, rem: rem - 1)
}

pub fn taut_server_probes_and_shutdown() -> (Int, Int, Int, Int, Bool)
  uses { Async }
= {
  let srv = Std.Server.create(config: Std.Server.default_lifecycle_config())
  let h1 = Std.Server.probe_healthz(srv: srv).status
  let r1 = Std.Server.probe_readyz(srv: srv).status
  let rep = Std.Server.shutdown(srv: srv).await
  let h2 = Std.Server.probe_healthz(srv: srv).status
  let r2 = Std.Server.probe_readyz(srv: srv).status
  let _ = Std.Server.destroy(srv: srv)
  (h1, r1, h2, r2, rep.ok && rep.exit_code == 0)
}

pub fn taut_defer_mode(req_ctx: c) -> (Text, Bool)
  uses { Async }
= {
  let srv = Std.Server.create(config: Std.Server.default_lifecycle_config())
  let mode = Std.Server.defer(srv: srv, req_ctx: req_ctx, cb: fn() => ())
  let rep = Std.Server.shutdown(srv: srv).await
  let _ = Std.Server.destroy(srv: srv)
  (mode, rep.ok && rep.exit_code == 0)
}

pub fn taut_server_revoked_scope_teardown() -> Int
  uses { Async }
= {
  let srv = Std.Server.create(config: Std.Server.default_lifecycle_config())
  let log = Ref.new(0)
  let _ = with_scope(fn(s) => {
    Std.Server.on_teardown_async(srv: srv, scope: s, cb: fn() => {
      Scope.sleep(1).await
      Scope.on_exit(s, fn() => Ref.set(log, 3))
      Ref.set(log, 2)
    })
    Scope.on_exit(s, fn() => Ref.set(log, 1))
  }).await
  let _ = Std.Server.shutdown(srv: srv).await
  let _ = Std.Server.destroy(srv: srv)
  Ref.get(log)
}

pub fn taut_server_live_scope_teardown() -> Int
  uses { Async }
= {
  let srv = Std.Server.create(config: Std.Server.default_lifecycle_config())
  let log = Ref.new(0)
  let _ = with_scope(fn(s) => {
    Std.Server.on_teardown_async(srv: srv, scope: s, cb: fn() => {
      Scope.sleep(1).await
      Ref.set(log, 2)
    })
    let _ = Std.Server.shutdown(srv: srv).await
    ()
  }).await
  let _ = Std.Server.destroy(srv: srv)
  Ref.get(log)
}

pub fn taut_server_sync_revoked_teardown_and_flush() -> (Int, Int)
  uses { Async }
= {
  let srv = Std.Server.create(config: Std.Server.default_lifecycle_config())
  let td_log = Ref.new(0)
  let fl_log = Ref.new(0)
  let _ = with_scope(fn(s) => {
    Std.Server.on_teardown(srv: srv, scope: s, cb: fn() => {
      Scope.on_exit(s, fn() => Ref.set(td_log, 3))
      Ref.set(td_log, 2)
    })
    Std.Server.on_telemetry_flush(srv: srv, scope: s, cb: fn() => {
      Scope.on_exit(s, fn() => Ref.set(fl_log, 3))
      Ref.set(fl_log, 2)
    })
    Scope.on_exit(s, fn() => {
      Ref.set(td_log, 1)
      Ref.set(fl_log, 1)
    })
  }).await
  let _ = Std.Server.shutdown(srv: srv).await
  let _ = Std.Server.destroy(srv: srv)
  (Ref.get(td_log), Ref.get(fl_log))
}

pub fn taut_server_race_teardown_timeout() -> Int
  uses { Async }
= {
  let srv = Std.Server.create(config: Std.Server.LifecycleConfig { drain_timeout_ms: 10, flush_timeout_ms: 10, max_in_flight: 0 })
  let log = Ref.new(0)
  let _ = with_scope(fn(s) => {
    Std.Server.on_teardown_async(srv: srv, scope: s, cb: fn() => {
      Scope.sleep(50).await
      Scope.on_exit(s, fn() => Ref.set(log, 3))
      Ref.set(log, 2)
    })
    Scope.on_exit(s, fn() => Ref.set(log, 1))
    let _ = Std.Server.shutdown(srv: srv).await
    ()
  }).await
  Scope.sleep(80).await
  let _ = Std.Server.destroy(srv: srv)
  Ref.get(log)
}

pub fn taut_server_finalizer_owner(is_flush: Bool, timeout_ms: Int) -> Int
  uses { Async }
= {
  let srv = Std.Server.create(config: Std.Server.LifecycleConfig { drain_timeout_ms: timeout_ms, flush_timeout_ms: timeout_ms, max_in_flight: 0 })
  let log = Ref.new(0)
  let _ = with_scope(fn(s) => {
    if is_flush {
      Std.Server.on_telemetry_flush_async(srv: srv, scope: s, cb: fn() => {
        let _ = with_scope(fn(inner) => {
          Scope.on_exit(inner, fn() => {
            Scope.sleep(50).await
            Scope.on_exit(s, fn() => Ref.set(log, Ref.get(log) * 10 + 3))
            Ref.set(log, Ref.get(log) * 10 + 2)
          })
          Scope.sleep(100).await
        }).await
        ()
      })
    } else {
      Std.Server.on_teardown_async(srv: srv, scope: s, cb: fn() => {
        let _ = with_scope(fn(inner) => {
          Scope.on_exit(inner, fn() => {
            Scope.sleep(50).await
            Scope.on_exit(s, fn() => Ref.set(log, Ref.get(log) * 10 + 3))
            Ref.set(log, Ref.get(log) * 10 + 2)
          })
          Scope.sleep(100).await
        }).await
        ()
      })
    }
    Scope.on_exit(s, fn() => Ref.set(log, Ref.get(log) * 10 + 1))
    let _ = Std.Server.shutdown(srv: srv).await
    ()
  }).await
  Scope.sleep(120).await
  let _ = Std.Server.destroy(srv: srv)
  Ref.get(log)
}

pub fn sim_retry_elapsed_then_attempts(
  url: Text,
  is_post_keyed: Bool,
  now_ms: Int,
) -> Outcome(Std.HttpClient.ClientResponse, Std.HttpClient.ClientError)
  uses { Async, Write, NonIdempotent }
= {
  let cfg = Std.HttpClient.ClientConfig {
    attempt_timeout_ms: 30,
    total_deadline_ms: 100,
    max_response_bytes: 65_536,
    allow_private_ips: false,
    allowed_hosts: [],
    max_redirects: 0,
    trace_propagation: Std.HttpClient.TracePropagation.Disabled,
  }
  let sched = Std.Schedule.and_then(
    first: Std.Schedule.max_elapsed(max_ms: 10),
    second: Std.Schedule.max_attempts(limit: 1),
  )
  with_layer(
    Std.HttpClient.SimHttpClient,
    fn() => if is_post_keyed {
      let key = Std.Ui.OpKey.initial("inst-elapsed-1")
      let req = Std.HttpClient.ClientRequest {
        method: Std.HttpClient.HttpMethod.Post,
        url: url,
        headers: [],
        body: Core.Option.Option.None,
        traceparent: Core.Option.Option.None,
        idempotency_key: Core.Option.Option.Some(key),
        config: cfg,
      }
      Std.HttpClient.request_with_retry(req: req, schedule: sched, now_ms: now_ms, jitter_permille: 1000).await
    } else {
      Std.HttpClient.get_with_retry(url: url, config: cfg, schedule: sched, now_ms: now_ms, jitter_permille: 1000).await
    },
  ).await
}

pub fn sim_retry_redirect_deadlines(
  url: Text,
  attempt_to: Int,
  total_to: Int,
  max_redirects: Int,
  max_attempts: Int,
) -> Outcome(Std.HttpClient.ClientResponse, Std.HttpClient.ClientError)
  uses { Async }
= {
  let cfg = Std.HttpClient.ClientConfig {
    attempt_timeout_ms: attempt_to,
    total_deadline_ms: total_to,
    max_response_bytes: 65_536,
    allow_private_ips: false,
    allowed_hosts: [],
    max_redirects: max_redirects,
    trace_propagation: Std.HttpClient.TracePropagation.Disabled,
  }
  let sched = Std.Schedule.intersect(
    left: Std.Schedule.fixed(delay_ms: 0),
    right: Std.Schedule.max_attempts(limit: max_attempts),
  )
  with_layer(
    Std.HttpClient.SimHttpClient,
    fn() => Std.HttpClient.get_with_retry(url: url, config: cfg, schedule: sched, now_ms: 1_700_000_000_000, jitter_permille: 1000).await,
  ).await
}

pub fn sim_raw_read_method(method: Text) -> (Bool, Text)
  uses { Async }
= with_layer(
  Std.HttpClient.SimHttpClient,
  fn() => {
    let req = Std.HttpClient.RawClientRequest {
      method: method,
      url: "https://example.org/x",
      headers: [],
      body: Core.Bytes.empty(),
      hasBody: false,
      timeoutMs: 100,
      maxBytes: 100,
      allowPrivate: false,
      allowedHosts: ["example.org"],
      maxRedirects: 0,
      tracePolicy: 0,
      traceOrigin: "",
      traceAllow: [],
      traceparent: "",
    }
    let res = Std.HttpClient.OutboundHttp.send_read(req: req).await
    (res.ok, res.kind)
  },
).await

pub fn sim_raw_idempotent_write_keyed(install: Text) -> (Bool, Int)
  uses { Async, Write }
= with_layer(
  Std.HttpClient.SimHttpClient,
  fn() => {
    let key = Std.Ui.OpKey.initial(install)
    let req = Std.HttpClient.RawClientRequest {
      method: "POST",
      url: "https://example.org/x",
      headers: [],
      body: Core.Bytes.from_utf8(s: "count"),
      hasBody: true,
      timeoutMs: 100,
      maxBytes: 100,
      allowPrivate: false,
      allowedHosts: ["example.org"],
      maxRedirects: 0,
      tracePolicy: 0,
      traceOrigin: "",
      traceAllow: [],
      traceparent: "",
    }
    let res = Std.HttpClient.OutboundHttp.send_idempotent_write(req: req, idempotency_key: key).await
    (res.ok, res.status)
  },
).await

pub fn live_scope_timeout(url: Text, allowed: Array(Text)) -> Outcome(Std.HttpClient.ClientResponse, Std.HttpClient.ClientError)
  uses { Host, Async }
= {
  let cfg = Std.HttpClient.ClientConfig {
    attempt_timeout_ms: 5_000,
    total_deadline_ms: 5_000,
    max_response_bytes: 1024,
    allow_private_ips: false,
    allowed_hosts: allowed,
    max_redirects: 0,
    trace_propagation: Std.HttpClient.TracePropagation.Disabled,
  }
  with_layer(
    Std.HttpClient.LiveHttpClient,
    fn() => Scope.timeout(40, fn() => Std.HttpClient.get(url: url, config: cfg).await).await,
  ).await
}
`,
    );

    const buildApp = runBin(bin, ["--std-dir", stdDir, "--allow-unpinned-std", "build", "--js", "--no-cache", appProj, "--out", appOut]);
    assert(buildApp.status === 0, `App.Harness build failed:\n${buildApp.stdout}\n${buildApp.stderr}`);

    cpSync(join(STD_DIR, "runtime/_taut_bytes.mjs"), join(appOut, "_taut_bytes.mjs"));
    cpSync(join(STD_DIR, "runtime/_taut_http_client.mjs"), join(appOut, "_taut_http_client.mjs"));
    cpSync(join(STD_DIR, "runtime/_taut_server.mjs"), join(appOut, "_taut_server.mjs"));

    const harnessMod = await import(pathToFileURL(join(appOut, "_internal/App.Harness.mjs")).href);
    const fn = (name: string): ((...args: any[]) => any) => {
      const f = harnessMod[`_fn$App_DHarness$${name}$raw`];
      assert(typeof f === "function", `Missing compiled harness function _fn$App_DHarness$${name}$raw`);
      return f;
    };
    const asyncRt = await import(pathToFileURL(join(appOut, "_taut_async.mjs")).href);
    const httpClientRt = await import(pathToFileURL(join(appOut, "_taut_http_client.mjs")).href);
    const serverRt = await import(pathToFileURL(join(appOut, "_taut_server.mjs")).href);
    const runAsync = asyncRt.runAsync as <T>(fn: (ctx: unknown) => T) => Promise<Awaited<T>>;

    // -------------------------------------------------------------------------
    // §1. SSRF Blocking Matrix + Opt-In Loopback Allowlist on Real HTTP Server
    // -------------------------------------------------------------------------
    {
      const blockedUrls = [
        "http://127.0.0.1/secret",
        "http://127.255.255.254/",
        "http://127.1/",
        "http://0x7f000001/",
        "http://2130706433/",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.1/",
        "http://172.16.0.1/",
        "http://172.31.255.254/",
        "http://192.168.1.1/",
        "http://192.0.0.1/",
        "http://198.18.0.1/",
        "http://198.19.255.254/",
        "http://0.0.0.0/",
        "http://[::1]/",
        "http://[::]/",
        "http://[::ffff:127.0.0.1]/",
        "http://[::ffff:169.254.169.254]/",
        "http://[0:0:0:0:0:ffff:10.0.0.1]/",
        "http://[::ffff:0:0:0]/",
        "http://[::ffff:0:127.0.0.1]/",
        "http://[64:ff9b:1::1]/",
        "http://[fc00::1]/",
        "http://[fd12::1]/",
        "http://[fe80::1]/",
        "http://[fec0::1]/",
        "http://localhost/",
        "http://sub.localhost/",
        "http://LOCALHOST./",
        "http://printer.local/",
        "http://metadata.google.internal/",
        "http://metadata.goog/",
        "http://secret.internal/",
        "http://api.default.svc/",
        "http://api.default.svc.cluster.local/",
        "file:///etc/passwd",
        "data:text/plain,hello",
        "gopher://127.0.0.1:70/",
        "ftp://example.com/file",
      ];

      for (const u of blockedUrls) {
        const [ok] = fn("validate_url_str")(u, false, []);
        check(ok === false, `§1 SSRF matrix MUST block ${u}`);
      }

      // Non-HTTP(S) schemes MUST remain blocked even when allow_private_ips == true
      for (const u of ["file:///etc/passwd", "data:text/plain,x", "gopher://127.0.0.1:70/"]) {
        const [ok] = fn("validate_url_str")(u, true, ["127.0.0.1"]);
        check(ok === false, `§1 non-http(s) scheme ${u} MUST stay blocked even with allow_private_ips=true`);
      }

      // Public IPs / domains allowed & path case preserved
      for (const u of [
        "https://api.example.com/v1/Items?Token=AbC",
        "http://93.184.216.34/data",
        "http://172.15.0.1/",
        "http://172.32.0.1/",
        "http://[2606:2800:220:1:248:1893:25c8:1946]/",
      ]) {
        const [ok, outUrl] = fn("validate_url_str")(u, false, []);
        check(ok === true, `§1 public URL MUST be allowed: ${u}`);
        if (u.includes("Token=AbC")) {
          check(outUrl.includes("/v1/Items?Token=AbC"), `§1 URL path/query case must be preserved: got ${outUrl}`);
        }
      }

      // Real in-process HTTP server tests (LiveHttpClient)
      const srv = await startTestHttpServer();
      try {
        // Default config blocks loopback 127.0.0.1 without ever contacting server
        // ClientError tags: 0=SsrfBlocked, 1=Transport, 2=Timeout, 3=Aborted, 4=ResponseTooLarge, 5=CircuitOpen, 6=RedirectBlocked, 7=InvalidConfig
        const rBlocked = await runAsync((ctx) =>
          fn("live_get")(ctx, `${srv.baseUrl}/ok`, false, [], 1024, 0, 2000, 0, "", [], ""),
        );
        check(rBlocked.ok === false && rBlocked.error._tag === 0, `§1 live default must SsrfBlock 127.0.0.1: ${JSON.stringify(rBlocked)}`);
        check((srv.hits["/ok"] ?? 0) === 0, "§1 SSRF-blocked request must NEVER reach server");

        // Opt-in loopback allowlist ["127.0.0.1"] succeeds & returns zero-copy Uint8Array
        const rOk = await runAsync((ctx) =>
          fn("live_get")(ctx, `${srv.baseUrl}/ok`, false, ["127.0.0.1"], 1024, 0, 2000, 0, "", [], ""),
        );
        check(rOk.ok === true && rOk.value.status === 200, `§1 live allowlisted 127.0.0.1 failed: ${JSON.stringify(rOk)}`);
        check(rOk.value.body instanceof Uint8Array, "§1 response body MUST be Uint8Array (Core.Bytes)");
        check(
          rOk.value.body.length === 5 && rOk.value.body[0] === 0xde && rOk.value.body[4] === 0x42,
          `§1 response bytes mismatch: ${Array.from(rOk.value.body)}`,
        );

        // Path case preservation over live HTTP
        const rCase = await runAsync((ctx) =>
          fn("live_get")(ctx, `${srv.baseUrl}/CasePath?Key=ValUe`, false, ["127.0.0.1"], 1024, 0, 2000, 0, "", [], ""),
        );
        check(rCase.ok === true && new TextDecoder().decode(rCase.value.body) === "CASE_OK:/CasePath?Key=ValUe", "§1 live URL path/query case preserved");

        // Redirect-to-metadata (169.254.169.254) MUST return SsrfBlocked BOTH with max_redirects=0 AND max_redirects=3!
        for (const maxRedir of [0, 3]) {
          const rMeta = await runAsync((ctx) =>
            fn("live_get")(ctx, `${srv.baseUrl}/redir-meta`, false, ["127.0.0.1"], 1024, maxRedir, 2000, 0, "", [], ""),
          );
          check(
            rMeta.ok === false && rMeta.error._tag === 0,
            `§1 redirect-to-metadata (max_redirects=${maxRedir}) MUST return SsrfBlocked, got: ${JSON.stringify(rMeta)}`,
          );
        }

        // Safe same-host redirect blocked when max_redirects=0, followed when max_redirects=2
        const rRedir0 = await runAsync((ctx) =>
          fn("live_get")(ctx, `${srv.baseUrl}/redir-ok`, false, ["127.0.0.1"], 1024, 0, 2000, 0, "", [], ""),
        );
        check(rRedir0.ok === false && rRedir0.error._tag === 6, `§1 max_redirects=0 must block redirect: ${JSON.stringify(rRedir0)}`);
        const rRedir2 = await runAsync((ctx) =>
          fn("live_get")(ctx, `${srv.baseUrl}/redir-ok`, false, ["127.0.0.1"], 1024, 2, 2000, 0, "", [], ""),
        );
        check(rRedir2.ok === true && rRedir2.value.status === 200 && rRedir2.value.final_url.endsWith("/ok"), "§1 max_redirects=2 follows safe redirect");

        // Streaming chunked max_response_bytes enforcement (20 KiB streamed, cap 4 KiB)
        const rHuge = await runAsync((ctx) =>
          fn("live_get")(ctx, `${srv.baseUrl}/stream-huge`, false, ["127.0.0.1"], 4096, 0, 5000, 0, "", [], ""),
        );
        check(
          rHuge.ok === false && rHuge.error._tag === 4 && rHuge.error.max_bytes === 4096 && rHuge.error.seen_bytes > 4096,
          `§1 streaming huge response must fail ResponseTooLarge: ${JSON.stringify(rHuge)}`,
        );

        // Content-Length fast-reject without buffering
        const rClHuge = await runAsync((ctx) =>
          fn("live_get")(ctx, `${srv.baseUrl}/cl-huge`, false, ["127.0.0.1"], 1024, 0, 5000, 0, "", [], ""),
        );
        check(
          rClHuge.ok === false && rClHuge.error._tag === 4 && rClHuge.error.seen_bytes === 10485760,
          `§1 Content-Length fast-reject must fail ResponseTooLarge: ${JSON.stringify(rClHuge)}`,
        );

        // Timeout enforcement via AbortSignal
        const rTo = await runAsync((ctx) =>
          fn("live_get")(ctx, `${srv.baseUrl}/slow`, false, ["127.0.0.1"], 1024, 0, 40, 0, "", [], ""),
        );
        check(rTo.ok === false && rTo.error._tag === 2, `§1 slow endpoint must fail Timeout: ${JSON.stringify(rTo)}`);

        // Scope.timeout cancels underlying live fetch via _ctx.signal (`cancel AbortSignal`)
        let scopeTimedOut = false;
        try {
          await runAsync((ctx) => fn("live_scope_timeout")(ctx, `${srv.baseUrl}/slow`, ["127.0.0.1"]));
        } catch (err: any) {
          scopeTimedOut = Boolean(err?._tautTimeout || err?.name === "TautTimeoutError");
        }
        check(scopeTimedOut === true, "§1 Scope.timeout cancels live fetch via _ctx.signal");

        // Outbound traceparent: Allowlist attaches valid W3C traceparent; third-party/non-allowlisted omits!
        const validTp = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
        const rTpAllowed = await runAsync((ctx) =>
          fn("live_get")(ctx, `${srv.baseUrl}/echo-trace`, false, ["127.0.0.1"], 1024, 0, 2000, 2, "", [srv.baseUrl], validTp),
        );
        check(rTpAllowed.ok === true && new TextDecoder().decode(rTpAllowed.value.body) === validTp, "§1 allowlisted origin receives valid traceparent");

        const rTpThirdParty = await runAsync((ctx) =>
          fn("live_get")(ctx, `${srv.baseUrl}/echo-trace`, false, ["127.0.0.1"], 1024, 0, 2000, 1, "https://other.example.com", [], validTp),
        );
        check(rTpThirdParty.ok === true && new TextDecoder().decode(rTpThirdParty.value.body) === "", "§1 non-matching origin MUST omit traceparent");

        // Live retry against /flaky (503 -> 200)
        const rFlaky = await runAsync((ctx) =>
          fn("live_retry")(ctx, `${srv.baseUrl}/flaky`, ["127.0.0.1"]),
        );
        check(rFlaky.ok === true && rFlaky.value.status === 200 && new TextDecoder().decode(rFlaky.value.body) === "recovered:2", "§1 live_retry recovers after 503");

        // Opus P1-5: DNS resolution SSRF check blocks public hostnames resolving to private/metadata IPs BEFORE fetch!
        for (const badIp of ["169.254.169.254", "127.0.0.1", "::1", "::ffff:169.254.169.254"]) {
          let fetchCalled = false;
          const rDns = await httpClientRt.liveRequest({
            url: "https://rebind-test.example.org/secret",
            dnsLookup: async () => [{ address: badIp, family: badIp.includes(":") ? 6 : 4 }],
            fetchImpl: async () => {
              fetchCalled = true;
              return new Response("SHOULD_NOT_HAPPEN");
            },
          });
          check(
            rDns.ok === false && rDns.kind === "ssrf" && rDns.message.startsWith("dns:") && !fetchCalled,
            `§1 DNS SSRF MUST block hostname resolving to ${badIp} before fetch: ${JSON.stringify(rDns)}`,
          );
        }

        // Opus P2: DNS lookup failure (SERVFAIL / EAI_AGAIN) and empty DNS result MUST fail closed (never reach fetch!)
        for (const [label, dnsLookup] of [
          ["SERVFAIL", async () => { throw new Error("EAI_AGAIN"); }],
          ["empty", async () => []],
        ] as const) {
          let fetchCalled = false;
          const rFailClosed = await httpClientRt.liveRequest({
            url: "https://servfail-test.example.org/secret",
            dnsLookup,
            fetchImpl: async () => {
              fetchCalled = true;
              return new Response("SHOULD_NOT_HAPPEN");
            },
          });
          check(
            rFailClosed.ok === false && rFailClosed.kind === "ssrf" && rFailClosed.message.startsWith("dns:") && !fetchCalled,
            `§1 Opus P2 DNS ${label} MUST fail closed before fetch: ${JSON.stringify(rFailClosed)}`,
          );
        }

        // Opus P2: Slow DNS lookup MUST be bounded by attempt timeoutMs (never hang past timeoutMs!)
        {
          let fetchCalled = false;
          const tDns0 = Date.now();
          const rSlowDns = await httpClientRt.liveRequest({
            url: "https://slow-dns.example.org/",
            timeoutMs: 100,
            dnsLookup: () => new Promise((resolveDns) => setTimeout(() => resolveDns([{ address: "93.184.216.34" }]), 1500)),
            fetchImpl: async () => {
              fetchCalled = true;
              return new Response("SHOULD_NOT_HAPPEN");
            },
          });
          const dtDns = Date.now() - tDns0;
          check(
            rSlowDns.ok === false && rSlowDns.kind === "timeout" && !fetchCalled && dtDns < 500,
            `§1 Opus P2 slow DNS MUST timeout within attempt timeoutMs (got kind=${rSlowDns.kind}, dt=${dtDns}ms, fetchCalled=${fetchCalled})`,
          );
        }

        // Opus P2-7: Transport error messages MUST redact user:pass@ credentials from URLs!
        const rCredErr = await httpClientRt.liveRequest({
          url: "https://alice:SUPER_SECRET_PASS@api.example.org/pay",
          dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
          fetchImpl: async () => {
            throw new Error("connect ECONNREFUSED https://alice:SUPER_SECRET_PASS@api.example.org/pay");
          },
        });
        check(
          rCredErr.ok === false &&
            rCredErr.kind === "transport" &&
            !rCredErr.message.includes("SUPER_SECRET_PASS") &&
            !rCredErr.message.includes("alice:") &&
            rCredErr.message.includes("://***@"),
          `§1 Transport error MUST redact URL credentials: ${JSON.stringify(rCredErr)}`,
        );
      } finally {
        await srv.close();
      }
      console.log(`  [§1] SSRF matrix (28 blocked + 5 allowed), redirect-to-metadata, streaming bounds, timeout & live HTTP (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. Retry-After Parsing, Std.Schedule Retries, CircuitBreaker & Sim traceparent
    // -------------------------------------------------------------------------
    {
      const baseNow = Date.parse("Wed, 21 Oct 2015 07:28:00 GMT");
      check(fn("parse_ra")("3", baseNow, -1) === 3000, "§2 Retry-After integer seconds");
      check(fn("parse_ra")("1.5", baseNow, -1) === 1500, "§2 Retry-After decimal seconds");
      check(fn("parse_ra")("0", baseNow, -1) === 0, "§2 Retry-After zero seconds");
      check(fn("parse_ra")("120", baseNow, 5000) === 5000, "§2 Retry-After clamped to remaining deadline");
      check(
        fn("parse_ra")("Wed, 21 Oct 2015 07:28:05 GMT", baseNow, -1) === 5000,
        "§2 Retry-After RFC 9110 HTTP-date",
      );
      check(
        fn("parse_ra")("Wed, 21 Oct 2015 07:28:30 GMT", baseNow, 4000) === 4000,
        "§2 Retry-After HTTP-date clamped to remaining deadline",
      );
      check(
        fn("parse_ra")("Wed, 21 Oct 2015 07:27:00 GMT", baseNow, -1) === 0,
        "§2 Retry-After past HTTP-date clamps to 0",
      );
      check(fn("parse_ra")("garbage", baseNow, -1) === -1, "§2 Retry-After malformed -> None");
      check(fn("parse_ra")("", baseNow, -1) === -1, "§2 Retry-After empty -> None");

      // SimHttpClient: traceparent omitted on third-party (even when spoofed in headers), attached on same-origin/allowlist
      const validTp = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
      let seenHeaders: Record<string, string> = {};
      httpClientRt.setSimClientHandler((req: { headers: Record<string, string> }) => {
        seenHeaders = { ...req.headers };
        return { ok: true, status: 200, headers: [["content-type", "application/octet-stream"]], chunks: [new Uint8Array([1, 2]), new Uint8Array([3, 4])] };
      });
      try {
        // Default SameOrigin("") omits traceparent for third-party
        const sThird = await runAsync((ctx) =>
          fn("sim_get")(ctx, "https://third-party.example.org/api", false, [], 16, 0, 1, "", [], validTp),
        );
        check(sThird.ok === true && sThird.value.body instanceof Uint8Array && sThird.value.body.length === 4, "§2 sim chunked Uint8Array response");
        check(!("traceparent" in seenHeaders), `§2 third-party MUST omit traceparent: ${JSON.stringify(seenHeaders)}`);

        // SameOrigin match attaches valid W3C traceparent
        await runAsync((ctx) =>
          fn("sim_get")(ctx, "https://app.example.com/v1", false, [], 16, 0, 1, "https://app.example.com", [], validTp),
        );
        check(seenHeaders["traceparent"] === validTp, "§2 SameOrigin match attaches traceparent");

        // Malformed traceparent NEVER attached even to allowlisted origin
        await runAsync((ctx) =>
          fn("sim_get")(
            ctx,
            "https://internal.example.com/v1",
            false,
            [],
            16,
            0,
            2,
            "",
            ["https://internal.example.com"],
            "00-00000000000000000000000000000000-b7ad6b7169203331-01",
          ),
        );
        check(!("traceparent" in seenHeaders), "§2 malformed traceparent must NEVER be attached");

        // Streaming chunked cap in SimHttpClient
        const sOver = await runAsync((ctx) =>
          fn("sim_get")(ctx, "https://app.example.com/v1", false, [], 3, 0, 0, "", [], ""),
        );
        check(sOver.ok === false && sOver.error._tag === 4 && sOver.error.seen_bytes === 4, "§2 sim enforces max_response_bytes on chunks");

        // Cross-origin redirect strips Authorization, Cookie & traceparent on hop 1!
        const hopLog: Array<{ url: string; headers: Record<string, string> }> = [];
        httpClientRt.setSimClientHandler((req: { url: string; headers: Record<string, string> }) => {
          hopLog.push({ url: req.url, headers: { ...req.headers } });
          if (req.url.startsWith("https://app.example.com/")) {
            return { ok: true, status: 302, headers: [["location", "https://third-party.example.org/landing"]] };
          }
          return { ok: true, status: 200, headers: [], body: "landed" };
        });
        const rCross = await httpClientRt.simRequest({
          url: "https://app.example.com/start",
          headers: { Authorization: "Bearer secret", Cookie: "sid=123" },
          maxRedirects: 2,
          tracePolicy: 1,
          traceOrigin: "https://app.example.com",
          traceparent: validTp,
        });
        check(rCross.ok === true && hopLog.length === 2, "§2 cross-origin redirect followed when maxRedirects=2");
        check(
          hopLog[0]?.headers["traceparent"] === validTp && hopLog[0]?.headers["Authorization"] === "Bearer secret",
          "§2 hop 0 same-origin includes traceparent and Authorization",
        );
        check(
          !("traceparent" in (hopLog[1]?.headers ?? {})) &&
            !("Authorization" in (hopLog[1]?.headers ?? {})) &&
            !("Cookie" in (hopLog[1]?.headers ?? {})),
          `§2 hop 1 cross-origin MUST strip traceparent, Authorization & Cookie: ${JSON.stringify(hopLog[1]?.headers)}`,
        );

        // Retry tests: GET retries 429 & 503; POST does NOT retry unless opted in; 400 does NOT retry
        let attempts = 0;
        httpClientRt.setSimClientHandler(() => {
          attempts++;
          if (attempts === 1) return { ok: true, status: 429, headers: [["retry-after", "0"]], body: "slow" };
          if (attempts === 2) return { ok: true, status: 503, headers: [], body: "down" };
          return { ok: true, status: 200, headers: [], body: "ok" };
        });
        const rGetRetry = await runAsync((ctx) =>
          fn("sim_retry")(ctx, false, false, "https://api.example.com/data", 3),
        );
        check(rGetRetry.ok === true && rGetRetry.value.status === 200 && attempts === 3, `§2 GET retries 429->503->200 (attempts=${attempts})`);

        attempts = 0;
        httpClientRt.setSimClientHandler(() => {
          attempts++;
          return { ok: true, status: 503, headers: [], body: "down" };
        });
        const rPostNoRetry = await runAsync((ctx) =>
          fn("sim_retry")(ctx, true, false, "https://api.example.com/charge", 3),
        );
        check(rPostNoRetry.ok === true && rPostNoRetry.value.status === 503 && attempts === 1, `§2 POST must NOT retry by default (attempts=${attempts})`);

        attempts = 0;
        let seenIdempKey = "";
        httpClientRt.setSimClientHandler((req: { headers: Record<string, string> }) => {
          attempts++;
          seenIdempKey = req.headers["Idempotency-Key"] ?? "";
          return attempts < 3 ? { ok: true, status: 503, headers: [], body: "down" } : { ok: true, status: 200, headers: [], body: "ok" };
        });
        const rPostOptIn = await runAsync((ctx) =>
          fn("sim_retry")(ctx, true, true, "https://api.example.com/idemp", 3),
        );
        check(
          rPostOptIn.ok === true && rPostOptIn.value.status === 200 && attempts === 3 && seenIdempKey === "inst-retry-1:0",
          `§2 POST retries ONLY with explicit OpKey idempotency_key & Idempotency-Key header (attempts=${attempts}, key=${seenIdempKey})`,
        );

        // Opus P2-6: Retry-After exceeding remaining total_deadline_ms returns 429 IMMEDIATELY (never sleeps into Timeout!)
        attempts = 0;
        httpClientRt.setSimClientHandler(() => {
          attempts++;
          return { ok: true, status: 429, headers: [["retry-after", "120"]], body: "rate_limited" };
        });
        const tRa0 = Date.now();
        const rRaLong = await runAsync((ctx) =>
          fn("sim_retry_deadlines")(ctx, "https://api.example.com/ra", 500, 500, 5, 5),
        );
        const dtRa = Date.now() - tRa0;
        check(
          rRaLong.ok === true && rRaLong.value.status === 429 && attempts === 1 && dtRa < 200,
          `§2 Retry-After > total_deadline_ms must return 429 immediately (attempts=${attempts}, dt=${dtRa}ms, res=${JSON.stringify(rRaLong)})`,
        );

        // Astra P0-3: Exact read-method match (`GETX` / `XHEAD` / `POST` MUST be rejected on send_read!)
        {
          let readHits = 0;
          httpClientRt.setSimClientHandler(() => {
            readHits++;
            return { ok: true, status: 200, body: "should_not_run" };
          });
          for (const badMethod of ["GETX", "XHEAD", "POST", "DELETE"]) {
            const [rOk, rKind] = await runAsync((ctx) => fn("sim_raw_read_method")(ctx, badMethod));
            check(
              rOk === false && rKind === "invalid_config",
              `§2 Astra P0-3 send_read MUST reject '${badMethod}': ok=${rOk} kind=${rKind}`,
            );
          }
          check(readHits === 0, `§2 Astra P0-3 rejected read methods must NEVER hit handler (hits=${readHits})`);

          // Astra P0-3: `send_idempotent_write` ALWAYS attaches Idempotency-Key from required OpKey,
          // and direct JS `lI`/`sI` without a non-empty key MUST fail with invalid_config!
          let seenDirectKey = "";
          httpClientRt.setSimClientHandler((req: { headers: Record<string, string> }) => {
            seenDirectKey = req.headers["Idempotency-Key"] ?? "";
            return { ok: true, status: 201, body: "created" };
          });
          const [idOk, idSt] = await runAsync((ctx) => fn("sim_raw_idempotent_write_keyed")(ctx, "inst-direct"));
          check(
            idOk === true && idSt === 201 && seenDirectKey === "inst-direct:0",
            `§2 Astra P0-3 send_idempotent_write MUST attach Idempotency-Key from OpKey: ok=${idOk} st=${idSt} key=${seenDirectKey}`,
          );
          const rNoKeySim = await httpClientRt.sI({ method: "POST", url: "https://example.org/x" });
          const rEmptyKeySim = await httpClientRt.sI({ method: "POST", url: "https://example.org/x" }, "   ");
          const rNoKeyLive = await httpClientRt.lI({ method: "POST", url: "https://example.org/x" });
          check(
            rNoKeySim.ok === false && rNoKeySim.kind === "invalid_config" &&
              rEmptyKeySim.ok === false && rEmptyKeySim.kind === "invalid_config" &&
              rNoKeyLive.ok === false && rNoKeyLive.kind === "invalid_config",
            `§2 Astra P0-3 lI/sI without non-empty key MUST reject: ${JSON.stringify([rNoKeySim, rEmptyKeySim, rNoKeyLive])}`,
          );
        }

        // Astra P1-HttpTime / P1-SimHttpTimeout: Virtual clock caps timed-out attempt at attempt_timeout_ms!
        httpClientRt.resetSimClient();
        let simAtt = 0;
        httpClientRt.setSimClientHandler(() => {
          simAtt++;
          // First attempt hits per-attempt timeout (delayMs=35 >= attempt_timeout_ms=30),
          // advancing virtual clock by min(35, 30)=30 ms; second attempt takes 10 ms -> total 40 ms!
          if (simAtt === 1) return { ok: true, status: 200, body: "late", delayMs: 35 };
          return { ok: true, status: 200, body: "fast_ok", delayMs: 10 };
        });
        const tSim0 = Date.now();
        const rAttVsTot = await runAsync((ctx) =>
          fn("sim_retry_deadlines")(ctx, "https://api.example.com/sim", 30, 100, 0, 3),
        );
        const dtSim = Date.now() - tSim0;
        check(
          rAttVsTot.ok === true &&
            rAttVsTot.value.status === 200 &&
            new TextDecoder().decode(rAttVsTot.value.body) === "fast_ok" &&
            simAtt === 2 &&
            dtSim < 100 &&
            httpClientRt.simClock(0) === 40,
          `§2 distinct attempt_timeout_ms vs total_deadline_ms + virtual sim clock failed: att=${simAtt} dt=${dtSim}ms clk=${httpClientRt.simClock(0)} res=${JSON.stringify(rAttVsTot)}`,
        );

        // Exact Astra P1-SimHttpTimeout repro: attempt_timeout_ms=30, total_deadline_ms=100, delayMs=101 then 5 -> succeeds at 35ms!
        httpClientRt.resetSimClient();
        let simBigAtt = 0;
        httpClientRt.setSimClientHandler(() => {
          simBigAtt++;
          return { ok: true, status: 200, bodyText: "ok", delayMs: simBigAtt === 1 ? 101 : 5 };
        });
        const rBigDelay = await runAsync((ctx) =>
          fn("sim_retry_deadlines")(ctx, "https://example.org", 30, 100, 0, 2),
        );
        check(
          rBigDelay.ok === true &&
            rBigDelay.value.status === 200 &&
            simBigAtt === 2 &&
            httpClientRt.simClock(0) === 35,
          `§2 Astra P1-SimHttpTimeout (101ms -> capped 30ms + 5ms = 35ms) failed: att=${simBigAtt} clk=${httpClientRt.simClock(0)} res=${JSON.stringify(rBigDelay)}`,
        );

        // Astra M4 Finding #5 (schedhttp): Stateful ScheduleState threaded through get_with_retry & request_with_retry
        // (10ms max_elapsed phase followed by max_attempts(1); two 503s at 5ms each then 200 -> succeeds with 200 at 15ms;
        //  two 503s at 10ms each then 200 -> stops at second 503 at 20ms!)
        for (const isPostKeyed of [false, true]) {
          for (const [delay, expStatus, expCalls, expClk, now] of [
            [5, 200, 3, 15, 1_700_000_000_000],
            [10, 503, 2, 20, 1_700_000_000_000],
            [5, 200, 3, 15, Number.MAX_SAFE_INTEGER],
          ] as const) {
            httpClientRt.resetSimClient();
            let schedCalls = 0;
            httpClientRt.setSimClientHandler(() => ({
              ok: true,
              status: ++schedCalls < 3 ? 503 : 200,
              headers: now === Number.MAX_SAFE_INTEGER ? [["retry-after", "0"]] : [],
              bodyText: "ok",
              delayMs: delay,
            }));
            const rSched = await runAsync((ctx) =>
              fn("sim_retry_elapsed_then_attempts")(ctx, "https://example.org", isPostKeyed, now),
            );
            check(
              rSched.ok === true &&
                rSched.value.status === expStatus &&
                schedCalls === expCalls &&
                httpClientRt.simClock(0) === expClk,
              `§2 Astra M4 schedhttp (post=${isPostKeyed}, delay=${delay}, now=${now}): expected status=${expStatus} calls=${expCalls} clk=${expClk}, got status=${rSched.value?.status} calls=${schedCalls} clk=${httpClientRt.simClock(0)}`,
            );
          }
        }

        // Astra M4 Finding #6 (simredirect): Multi-hop redirect shares a single attempt timeout budget!
        for (const [delay, expCalls, expClk, expUrls] of [
          [10, 2, 20, ["https://example.org/", "https://example.org/second"]],
          [20, 3, 35, ["https://example.org/", "https://example.org/second", "https://example.org/"]],
          [35, 2, 35, ["https://example.org/", "https://example.org/"]],
        ] as const) {
          httpClientRt.resetSimClient();
          let redirCalls = 0;
          const urls: string[] = [];
          httpClientRt.setSimClientHandler(async (req: { url: string }) => {
            urls.push(req.url);
            if (++redirCalls === 1) {
              return { status: 302, headers: { location: "/second" }, delayMs: delay };
            }
            return {
              status: 200,
              bodyText: "ok",
              delayMs: redirCalls === 2 && req.url.endsWith("/second") ? delay : 5,
            };
          });
          const rRedir = await runAsync((ctx) =>
            fn("sim_retry_redirect_deadlines")(ctx, "https://example.org", 30, 100, 1, 2),
          );
          check(
            rRedir.ok === true &&
              rRedir.value.status === 200 &&
              redirCalls === expCalls &&
              httpClientRt.simClock(0) === expClk &&
              JSON.stringify(urls) === JSON.stringify(expUrls),
            `§2 Astra M4 simredirect (delay=${delay}): expected calls=${expCalls} clk=${expClk} urls=${JSON.stringify(expUrls)}, got calls=${redirCalls} clk=${httpClientRt.simClock(0)} urls=${JSON.stringify(urls)} res=${JSON.stringify(rRedir)}`,
          );
        }

        // Live-mode multi-hop redirect also shares a single attempt timeout budget!
        {
          let liveHop = 0;
          const rLiveRedirTo = await httpClientRt.liveRequest({
            url: "https://example.org/start",
            maxRedirects: 1,
            timeoutMs: 50,
            dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
            fetchImpl: async () => {
              liveHop++;
              await new Promise((r) => setTimeout(r, 35));
              return liveHop === 1
                ? new Response("", { status: 302, headers: { location: "/target" } })
                : new Response("late", { status: 200 });
            },
          });
          check(
            rLiveRedirTo.ok === false && rLiveRedirTo.kind === "timeout" && liveHop === 2,
            `§2 live multi-hop redirect must share single 50ms attempt budget (35ms+35ms -> timeout): ${JSON.stringify(rLiveRedirTo)} hops=${liveHop}`,
          );
        }

        // Astra P1-HttpTime: Bounded streaming get_stream delivers chunks incrementally & enforces max_response_bytes
        httpClientRt.setSimClientHandler(() => ({
          ok: true,
          status: 200,
          headers: [["content-type", "application/octet-stream"]],
          chunks: [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5]), new Uint8Array([6, 7, 8, 9])],
        }));
        const [stOk, stChunks, stBytes] = await runAsync((ctx) =>
          fn("sim_stream_get")(ctx, "https://api.example.com/stream", 16),
        );
        check(
          stOk.ok === true && stOk.value.status === 200 && stOk.value.total_bytes === 9 && stChunks === 3 && stBytes === 9,
          `§2 get_stream bounded chunks ok: meta=${JSON.stringify(stOk)} chunks=${stChunks} bytes=${stBytes}`,
        );
        const [stTooBig, stBigChunks] = await runAsync((ctx) =>
          fn("sim_stream_get")(ctx, "https://api.example.com/stream", 6),
        );
        check(
          stTooBig.ok === false && stTooBig.error._tag === 4 && stTooBig.error.seen_bytes === 9 && stBigChunks === 2,
          `§2 get_stream must abort on ResponseTooLarge after 2 chunks: meta=${JSON.stringify(stTooBig)} chunks=${stBigChunks}`,
        );

        attempts = 0;
        httpClientRt.setSimClientHandler(() => {
          attempts++;
          return { ok: true, status: 400, headers: [], body: "bad" };
        });
        const r400 = await runAsync((ctx) =>
          fn("sim_retry")(ctx, false, false, "https://api.example.com/bad", 3),
        );
        check(r400.ok === true && r400.value.status === 400 && attempts === 1, "§2 400 must NOT retry");

        // CircuitBreaker integration: 2 failures open breaker -> 3rd call short-circuits without hitting handler -> cooldown probe recovers!
        let cbCalls = 0;
        httpClientRt.setSimClientHandler(() => {
          cbCalls++;
          return cbCalls <= 2
            ? { ok: true, status: 503, headers: [], body: "fail" }
            : { ok: true, status: 200, headers: [], body: "ok" };
        });
        const [opened, rejectedOpen, recoveredOk, closedAgain] = await runAsync((ctx) =>
          fn("sim_breaker_sequence")(ctx, "https://api.example.com/cb"),
        );
        check(opened && rejectedOpen && recoveredOk && closedAgain, "§2 CircuitBreaker open -> reject -> cooldown probe -> closed");
        check(cbCalls === 3, `§2 CircuitOpen must short-circuit without calling handler (expected 3 calls, got ${cbCalls})`);

        const breaker = fn("shared_breaker")();
        const call = (now: number, name = "shared_call") => runAsync(ctx => fn(name)(ctx, breaker, now));
        let arrivals = 0;
        let unblock!: () => void;
        const pause = new Promise<void>(resolve => { unblock = resolve; });
        httpClientRt.setSimClientHandler(async () => {
          arrivals++;
          await pause;
          return { ok: true, status: 503, headers: [], body: "fail" };
        });
        const both = [call(1000), call(1000)];
        await new Promise(resolve => setTimeout(resolve, 10));
        check(arrivals === 2 && !fn("lower_threshold")(breaker), "overlapping calls must reserve before I/O and pin their configuration");
        unblock();
        const outcomes = await Promise.all(both);
        check(outcomes.includes(true), "two overlapping failures must open the shared breaker");
        await call(1100);
        check(arrivals === 2, "open circuit must reject before I/O");
        httpClientRt.setSimClientHandler(async () => {
          arrivals++;
          await new Promise(resolve => setTimeout(resolve, 60));
          return { ok: true, status: 200, headers: [], body: "ok" };
        });
        let cancelled = false;
        try { await call(4000, "cancel_call"); } catch { cancelled = true; }
        check(cancelled && arrivals === 3, "a cancelled half-open probe must have entered the client");
        await Promise.all([call(5000), call(5000)]);
        check(arrivals === 4, "only one half-open probe enters after cancellation");
        check(fn("lower_threshold")(breaker), "valid quiescent reconfiguration");
        const changed = fn("shared_breaker")();
        httpClientRt.setSimClientHandler(() => ({ ok: true, status: 503, headers: [], body: "fail" }));
        await runAsync(ctx => fn("shared_call")(ctx, changed, 100));
        check(!fn("lower_threshold")(changed), "existing failures must satisfy the new configuration");
      } finally {
        httpClientRt.resetSimClient();
      }
      console.log(`  [§2] Retry-After, Schedule retries, idempotency, CircuitBreaker & outbound traceparent (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. Graceful Shutdown Drain Order, Probes, & Dead Collector Swallowing
    // -------------------------------------------------------------------------
    {
      // Compiled Taut probe & shutdown smoke
      const [h1, r1, h2, r2, cleanOk] = await runAsync((ctx) =>
        fn("taut_server_probes_and_shutdown")(ctx),
      );
      check(h1 === 200 && r1 === 200 && h2 === 503 && r2 === 503 && cleanOk, "§3 compiled Taut Std.Server probes & clean shutdown");

      // Exact causal drain order test:
      // shutdown -> /readyz==503 (/healthz==200) -> in-flight completes -> LIFO teardown runs & records span
      // -> outermost telemetry on_flush runs LAST (seeing teardown span!)
      const events: string[] = [];
      const recordedSpans: string[] = [];
      const flushedSpans: string[] = [];

      const lc = serverRt.createServerLifecycle({ drainTimeoutMs: 2000, flushTimeoutMs: 500, maxInFlight: 2 });
      check(lc.healthz().status === 200 && lc.readyz().status === 200, "§3 initial /healthz=200 and /readyz=200");

      // Admit 1 in-flight request + verify load shedding at maxInFlight=2
      check(lc.beginRequest() === true, "§3 admit req 1");
      check(lc.beginRequest() === true, "§3 admit req 2");
      check(lc.beginRequest() === false, "§3 load shed req 3 when maxInFlight=2");
      lc.endRequest(); // back to in_flight == 1

      // Register app layers T1 (outer) then T2 (inner) -> LIFO teardown runs T2 then T1
      lc.onTeardown(async () => {
        events.push("teardown_T1");
        recordedSpans.push("span:teardown_T1");
      });
      lc.onTeardown(async () => {
        events.push("teardown_T2");
        recordedSpans.push("span:teardown_T2");
      });
      // Register outermost telemetry flush hook -> MUST run LAST after T2 & T1!
      lc.onTelemetryFlush(async () => {
        events.push("telemetry_flush");
        flushedSpans.push(...recordedSpans);
      });

      // Trigger shutdown while 1 request is in-flight
      const sdPromise = lc.shutdown();
      check(lc.readyz().status === 503, "§3 /readyz MUST immediately switch to 503 on shutdown");
      check(lc.healthz().status === 200, "§3 /healthz MUST stay 200 while draining");
      check(lc.beginRequest() === false, "§3 new requests rejected during draining");
      check(events.length === 0, "§3 teardowns must NOT run before in-flight drains");

      // Finish in-flight request after 20ms
      setTimeout(() => {
        events.push("inflight_done");
        lc.endRequest();
      }, 20);

      const report = await sdPromise;
      check(report.ok === true && report.exitCode === 0, `§3 clean shutdown report: ${JSON.stringify(report)}`);
      check(report.drainTimedOut === false && report.remainingInFlight === 0, "§3 drained cleanly");
      check(
        JSON.stringify(events) === JSON.stringify(["inflight_done", "teardown_T2", "teardown_T1", "telemetry_flush"]),
        `§3 exact drain order mismatch: ${JSON.stringify(events)}`,
      );
      check(
        JSON.stringify(flushedSpans) === JSON.stringify(["span:teardown_T2", "span:teardown_T1"]),
        `§3 outermost on_flush MUST observe teardown finalizer spans: ${JSON.stringify(flushedSpans)}`,
      );
      check(lc.healthz().status === 503 && lc.readyz().status === 503, "§3 stopped probes return 503");

      // Dead / hanging telemetry on_flush MUST be swallowed cleanly (exitCode == 0, NO Defect!)
      const lcHang = serverRt.createServerLifecycle({ drainTimeoutMs: 500, flushTimeoutMs: 40 });
      lcHang.onTelemetryFlush(() => new Promise(() => {})); // hangs forever
      const t0 = Date.now();
      const repHang = await lcHang.shutdown();
      const dtHang = Date.now() - t0;
      check(repHang.ok === true && repHang.exitCode === 0 && repHang.flushTimedOut === true, `§3 hanging on_flush must swallow timeout cleanly: ${JSON.stringify(repHang)}`);
      check(dtHang < 500, `§3 hanging on_flush bounded by flushTimeoutMs (took ${dtHang}ms)`);

      // Throwing telemetry on_flush MUST be swallowed cleanly (exitCode == 0, NO Defect!)
      const lcThrow = serverRt.createServerLifecycle({ drainTimeoutMs: 500, flushTimeoutMs: 200 });
      lcThrow.onTelemetryFlush(async () => {
        throw new Error("collector connection refused");
      });
      const repThrow = await lcThrow.shutdown();
      check(
        repThrow.ok === true && repThrow.exitCode === 0 && repThrow.flushErrorsSwallowed === 1 && repThrow.flushTimedOut === false,
        `§3 throwing on_flush must be swallowed cleanly: ${JSON.stringify(repThrow)}`,
      );

      // SIGTERM signal handler triggers immediate /readyz=503 & cleans up listener on stop
      const lcSig = serverRt.createServerLifecycle({ drainTimeoutMs: 500, flushTimeoutMs: 100 });
      const beforeListeners = process.listenerCount("SIGTERM");
      check(lcSig.installSignalHandlers() === true, "§3 installSignalHandlers returns true");
      check(process.listenerCount("SIGTERM") === beforeListeners + 1, "§3 SIGTERM listener registered");
      process.emit("SIGTERM", "SIGTERM");
      check(lcSig.readyz().status === 503, "§3 SIGTERM immediately switches /readyz to 503");
      const repSig = await lcSig.shutdown();
      check(repSig.ok === true && repSig.exitCode === 0, "§3 SIGTERM shutdown completes cleanly");
      check(process.listenerCount("SIGTERM") === beforeListeners, "§3 SIGTERM listener uninstalled after stop (0 leaks)");

      // Astra P0-3: on_teardown_async MUST revoke hook on inner scope exit (NEVER invoke dead scope!)
      const revokedLog = await runAsync((ctx) => fn("taut_server_revoked_scope_teardown")(ctx));
      check(
        revokedLog === 1,
        `§3 Astra P0-3: dead-scope on_teardown_async MUST be revoked on scope exit (expected 1, got ${revokedLog})`,
      );
      const liveLog = await runAsync((ctx) => fn("taut_server_live_scope_teardown")(ctx));
      check(
        liveLog === 2,
        `§3 live-scope on_teardown_async MUST still run when scope is alive (expected 2, got ${liveLog})`,
      );

      // Astra P0-4: scope-bound sync on_teardown & on_telemetry_flush MUST revoke on scope exit
      const [syncTdLog, syncFlLog] = await runAsync((ctx) =>
        fn("taut_server_sync_revoked_teardown_and_flush")(ctx),
      );
      check(
        syncTdLog === 1 && syncFlLog === 1,
        `§3 Astra P0-4: sync on_teardown & on_telemetry_flush MUST revoke on scope exit (expected [1,1], got [${syncTdLog},${syncFlLog}])`,
      );

      // Astra P0-4 (serverrace): timed-out async teardown hook MUST be cancelled & NEVER mutate dead scope after exit!
      const raceLog = await runAsync((ctx) => fn("taut_server_race_teardown_timeout")(ctx));
      check(
        raceLog === 1,
        `§3 Astra P0-4 (serverrace): timed-out teardown hook MUST be cancelled before scope exit (expected 1, got ${raceLog})`,
      );

      // Astra M4 P0-4 (serverfinalowner / serverfinalflush): nested uninterruptible inner finalizer inside a timed-out
      // async teardown OR telemetry flush hook MUST settle strictly BEFORE owner scope cleanup runs (231, NEVER 12)!
      const finalOwnerTd = await runAsync((ctx) => fn("taut_server_finalizer_owner")(ctx, false, 10));
      check(
        finalOwnerTd === 231,
        `§3 Astra M4 P0-4 (serverfinalowner teardown): nested finalizer MUST settle before owner cleanup (expected 231, got ${finalOwnerTd})`,
      );
      const finalOwnerFl = await runAsync((ctx) => fn("taut_server_finalizer_owner")(ctx, true, 10));
      check(
        finalOwnerFl === 231,
        `§3 Astra M4 P0-4 (serverfinalowner flush): nested finalizer MUST settle before owner cleanup (expected 231, got ${finalOwnerFl})`,
      );
      const finalOwnerCtrl = await runAsync((ctx) => fn("taut_server_finalizer_owner")(ctx, false, 500));
      check(
        finalOwnerCtrl === 231,
        `§3 Astra M4 P0-4 (serverfinalcontrol): non-timed-out control MUST return 231 (got ${finalOwnerCtrl})`,
      );

      // Opus P2-11: Hung on_teardown hook MUST time out cleanly & STILL run outermost onTelemetryFlush!
      let flushRanAfterHungTd = false;
      const lcHungTd = serverRt.createServerLifecycle({
        drainTimeoutMs: 200,
        teardownTimeoutMs: 35,
        flushTimeoutMs: 200,
      });
      lcHungTd.onTeardown(() => new Promise(() => {})); // hangs forever
      lcHungTd.onTelemetryFlush(async () => {
        flushRanAfterHungTd = true;
      });
      const tTd0 = Date.now();
      const repHungTd = await lcHungTd.shutdown();
      const dtTd = Date.now() - tTd0;
      check(
        repHungTd.ok === true &&
          repHungTd.exitCode === 0 &&
          repHungTd.teardownErrors === 1 &&
          Boolean(flushRanAfterHungTd) &&
          dtTd < 500,
        `§3 hung teardown hook must time out cleanly & run telemetry flush: ${JSON.stringify(repHungTd)} dt=${dtTd}ms flush=${flushRanAfterHungTd}`,
      );

      // Astra P1-ServerDrain: wrapFetch holds inFlight until open ReadableStream body finishes/cancels/errors!
      {
        const sDrain = serverRt.createServerLifecycle({ drainTimeoutMs: 250 });
        const order: string[] = [];
        let ctl: ReadableStreamDefaultController<Uint8Array> | null = null;
        sDrain.onTeardown(() => order.push("teardown"));
        sDrain.onTelemetryFlush(() => order.push("flush"));
        const hStream = sDrain.wrapFetch(
          async () =>
            new Response(
              new ReadableStream<Uint8Array>({
                start(c) {
                  ctl = c;
                },
              }),
            ),
        );
        const rStream = await hStream(new Request("https://example.org/data"));
        check(
          sDrain.stats().inFlight === 1,
          `§3 Astra P1-ServerDrain: open ReadableStream MUST keep inFlight===1 (got ${sDrain.stats().inFlight})`,
        );
        const drP = sDrain.shutdown();
        await new Promise((resolve) => setTimeout(resolve, 10));
        check(order.length === 0, `§3 teardown must wait for open stream body: order=${JSON.stringify(order)}`);
        ctl!.enqueue(new TextEncoder().encode("body"));
        ctl!.close();
        order.push(await rStream.text());
        await drP;
        check(
          JSON.stringify(order) === JSON.stringify(["body", "teardown", "flush"]) && sDrain.stats().inFlight === 0,
          `§3 Astra P1-ServerDrain order must be ['body','teardown','flush'], got ${JSON.stringify(order)}`,
        );

        // SSE stream exemption (`text/event-stream`) does NOT deadlock shutdown drain!
        const sSse = serverRt.createServerLifecycle({ drainTimeoutMs: 250 });
        const hSse = sSse.wrapFetch(
          async () =>
            new Response(new ReadableStream({ start() {} }), {
              headers: { "content-type": "text/event-stream; charset=utf-8" },
            }),
        );
        await hSse(new Request("https://example.org/events"));
        check(sSse.stats().inFlight === 0, "§3 SSE text/event-stream releases request admission immediately");
        await sSse.shutdown();
      }

      console.log(`  [§3] Graceful drain order, P0-3 scope revocation, P2-11 teardown timeout & P1 streaming drain (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. Cloudflare Workers / Edge `defer` (`waitUntil`) & Node/Bun Drain
    // -------------------------------------------------------------------------
    {
      const lc = serverRt.createServerLifecycle({ drainTimeoutMs: 2000, flushTimeoutMs: 500 });
      const waitUntilPromises: Promise<unknown>[] = [];
      let workersDeferredRan = false;
      const mockExecutionCtx = {
        waitUntil(p: Promise<unknown>) {
          waitUntilPromises.push(p);
        },
      };

      const fetchHandler = lc.wrapFetch(async (_req: Request, ctx: { defer: (fn: () => Promise<void>) => string }) => {
        const mode = ctx.defer(async () => {
          await new Promise((r) => setTimeout(r, 15));
          workersDeferredRan = true;
        });
        return new Response(mode, { status: 200 });
      });

      // Workers path: routes to executionCtx.waitUntil(p)
      const wRes = await fetchHandler(new Request("https://worker.example/work"), mockExecutionCtx);
      check(wRes.status === 200 && (await wRes.text()) === "waitUntil", "§4 Workers defer routes to waitUntil");
      check(waitUntilPromises.length === 1, "§4 executionCtx.waitUntil called once");
      await Promise.all(waitUntilPromises);
      check(Boolean(workersDeferredRan), "§4 waitUntil background promise completed");

      // Error containment inside waitUntil task (must never produce unhandled rejection)
      const errPromises: Promise<unknown>[] = [];
      const modeErr = lc.defer({ waitUntil: (p: Promise<unknown>) => errPromises.push(p) }, async () => {
        throw new Error("background flush boom");
      });
      check(modeErr === "waitUntil" && errPromises.length === 1, "§4 error-contained waitUntil");
      await Promise.all(errPromises); // must resolve cleanly

      // Node/Bun path (no executionCtx): tracked in bounded server drain!
      let nodeDeferredDone = false;
      const nRes = await fetchHandler(new Request("https://node.example/work"), null);
      check(nRes.status === 200 && (await nRes.text()) === "drain", "§4 Node/Bun defer routes to server drain");
      lc.defer(null, async () => {
        await new Promise((r) => setTimeout(r, 25));
        nodeDeferredDone = true;
      });
      const rep = await lc.shutdown();
      check(rep.ok === true && rep.exitCode === 0 && Boolean(nodeDeferredDone), "§4 shutdown awaits Node/Bun deferred tasks");

      // /healthz & /readyz via wrapFetch
      const lc2 = serverRt.createServerLifecycle();
      const fh2 = lc2.wrapFetch(async () => new Response("ok"));
      check((await fh2(new Request("http://localhost/healthz"))).status === 200, "§4 wrapFetch /healthz 200");
      check((await fh2(new Request("http://localhost/readyz"))).status === 200, "§4 wrapFetch /readyz 200");
      await lc2.shutdown();
      check((await fh2(new Request("http://localhost/readyz"))).status === 503, "§4 wrapFetch /readyz 503 after shutdown");

      // Compiled Taut Std.Server.defer routing for both Workers executionCtx & Node/Bun null ctx
      const tautWuPs: Promise<unknown>[] = [];
      const [tModeW, tOkW] = await runAsync((ctx) =>
        fn("taut_defer_mode")(ctx, { waitUntil: (p: Promise<unknown>) => tautWuPs.push(p) }),
      );
      await Promise.all(tautWuPs);
      check(tModeW === "waitUntil" && tOkW === true && tautWuPs.length === 1, "§4 compiled Taut Server.defer uses waitUntil");
      const [tModeN, tOkN] = await runAsync((ctx) => fn("taut_defer_mode")(ctx, null));
      check(tModeN === "drain" && tOkN === true, "§4 compiled Taut Server.defer uses server drain when no waitUntil");

      console.log(`  [§4] Workers waitUntil defer & Node/Bun drain tracking (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §5. Strict W3C traceparent Fuzzing, LinkOnly Default & 10,000-Req Flood Cap
    // -------------------------------------------------------------------------
    {
      const validTp01 = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
      const validTp00 = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00";
      const validV01Extra = "01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01-extra";

      const p1 = fn("taut_parse_tp")(validTp01);
      check(p1.valid === true && p1.version === "00" && p1.sampled === true && p1.trace_id === "4bf92f3577b34da6a3ce929d0e0e4736", "§5 valid v00 traceparent");
      const p0 = fn("taut_parse_tp")(validTp00);
      check(p0.valid === true && p0.sampled === false, "§5 valid v00 unsampled traceparent");
      const pFut = fn("taut_parse_tp")(validV01Extra);
      check(pFut.valid === true && pFut.version === "01", "§5 valid future v01 traceparent with trailing segment");

      const malformedInputs = [
        "",
        "   ",
        "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01 ", // trailing space
        " 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01", // leading space
        "00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01", // uppercase hex
        "00-4bf92f3577b34da6a3ce929d0e0e4736-00F067AA0BA902B7-01", // uppercase parent
        "00-00000000000000000000000000000000-00f067aa0ba902b7-01", // all-zero trace_id
        "00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01", // all-zero parent_id
        "ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01", // version ff forbidden
        "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01-extra", // v00 trailing segment forbidden
        "01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01-", // empty trailing segment
        "00-4bf92f3577b34da6a3ce929d0e0e473-00f067aa0ba902b7-01", // 31-char trace_id
        "00-4bf92f3577b34da6a3ce929d0e0e47360-00f067aa0ba902b7-01", // 33-char trace_id
        "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b-01", // 15-char parent_id
        "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-1", // 1-char flags
        "00-4bf92f3577b34da6a3ce929d0e0e473g-00f067aa0ba902b7-01", // non-hex 'g'
        "00_4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01", // wrong delimiter
        "00-4bf92f3577b34da6a3ce929d0e0e4736_00f067aa0ba902b7-01",
        "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7_01",
        "invalid-header-completely",
      ];

      const trustSampler = serverRt.createIngressSampler({
        remotePolicy: "trust_continue",
        samplerKind: "trusted_parent",
        maxPerSec: 1000,
        burst: 1000,
      });

      for (const bad of malformedInputs) {
        const parsed = fn("taut_parse_tp")(bad);
        check(parsed.valid === false, `§5 malformed traceparent MUST fail parse: ${JSON.stringify(bad)}`);
        const ext = trustSampler.extract(bad, "vendor=secret123,foo=bar");
        check(
          ext.remoteValid === false &&
            ext.hasParent === false &&
            ext.hasLink === false &&
            ext.tracestate === "" &&
            serverRt.parseTraceparent(ext.traceparent).valid === true,
          `§5 malformed traceparent MUST restart fresh trace & discard tracestate: ${JSON.stringify(bad)}`,
        );
      }

      // RemoteParentPolicy.LinkOnly default: fresh local trace_id, remote as SpanLink, ignores sampled=01 AND sampled=00!
      const [linkSampled01, linkStats01] = fn("taut_extract_flood")(
        0, // LinkOnly
        1, // Ratio(0) -> 0%
        0,
        100,
        100,
        validTp01,
        "vendor=untrusted",
        10,
        1000,
      );
      check(
        linkSampled01.trace_id !== "4bf92f3577b34da6a3ce929d0e0e4736" &&
          linkSampled01.parent_span_id._tag === 0 &&
          linkSampled01.remote_link._tag === 1 &&
          linkSampled01.remote_link._0.trace_id === "4bf92f3577b34da6a3ce929d0e0e4736" &&
          linkSampled01.tracestate === "" &&
          linkStats01.sampled === 0,
        "§5 LinkOnly + Ratio(0) ignores forged sampled=01, creates fresh trace_id + SpanLink",
      );

      const [linkSampled00, linkStats00] = fn("taut_extract_flood")(
        0, // LinkOnly
        1, // Ratio(1000) -> 100%
        1000,
        100,
        100,
        validTp00,
        "vendor=untrusted",
        5,
        1000,
      );
      check(
        linkSampled00.sampled === true && linkStats00.sampled === 5,
        "§5 LinkOnly + Ratio(1000) ignores untrusted sampled=00 (cannot hide traces!)",
      );

      // TrustContinue: honors remote trace_id & parent_id, caps tracestate <= 32 members & <= 512 chars
      const manyMembers = Array.from({ length: 50 }, (_, i) => `k${i}=v${i}`).join(",");
      const [tcRes] = fn("taut_extract_flood")(
        1, // TrustContinue
        2, // TrustedParent
        0,
        100,
        100,
        validTp01,
        manyMembers,
        1,
        1000,
      );
      check(
        tcRes.trace_id === "4bf92f3577b34da6a3ce929d0e0e4736" &&
          tcRes.parent_span_id._tag === 1 &&
          tcRes.parent_span_id._0 === "00f067aa0ba902b7" &&
          tcRes.remote_link._tag === 0 &&
          tcRes.tracestate.split(",").length === 32 &&
          tcRes.tracestate.length <= 512,
        `§5 TrustContinue caps tracestate at 32 members: got len=${tcRes.tracestate.split(",").length}`,
      );

      const longTs = Array.from({ length: 20 }, (_, i) => `vendor${i}=${"x".repeat(40)}`).join(",");
      const cleanLongTs = serverRt.sanitizeTracestate(longTs);
      check(cleanLongTs.length <= 512 && cleanLongTs.length > 400 && !cleanLongTs.endsWith(","), `§5 tracestate capped cleanly <= 512 chars (got ${cleanLongTs.length})`);

      // 10,000-request forged `sampled=01` flood strictly bounded by local token bucket cap (burst=50)!
      const [, floodLinkRatio] = fn("taut_extract_flood")(
        0, // LinkOnly
        1, // Ratio(1000)
        1000,
        50,
        50,
        validTp01,
        "",
        10_000,
        1000,
      );
      check(
        floodLinkRatio.total === 10_000 && floodLinkRatio.sampled === 50 && floodLinkRatio.rate_limited_drops === 9_950,
        `§5 10k flood (LinkOnly+Ratio1000) must cap at burst=50: ${JSON.stringify(floodLinkRatio)}`,
      );

      const [, floodLinkTp] = fn("taut_extract_flood")(
        0, // LinkOnly
        2, // TrustedParent (untrusted remote -> ignored!)
        0,
        50,
        50,
        validTp01,
        "",
        10_000,
        1000,
      );
      check(
        floodLinkTp.total === 10_000 && floodLinkTp.sampled === 0,
        `§5 10k flood (LinkOnly+TrustedParent) must sample 0: ${JSON.stringify(floodLinkTp)}`,
      );

      const [, floodTrustTp] = fn("taut_extract_flood")(
        1, // TrustContinue
        2, // TrustedParent
        0,
        50,
        50,
        validTp01,
        "",
        10_000,
        1000,
      );
      check(
        floodTrustTp.total === 10_000 && floodTrustTp.sampled === 50 && floodTrustTp.rate_limited_drops === 9_950,
        `§5 10k flood (TrustContinue+TrustedParent) must STILL cap at burst=50: ${JSON.stringify(floodTrustTp)}`,
      );

      // Token bucket refills cleanly over time & Ratio sampler NEVER hashes attacker trace_id
      let now = 1000;
      const sRand = serverRt.createIngressSampler({
        remotePolicy: "link_only",
        samplerKind: "ratio",
        ratioPermille: 500,
        maxPerSec: 1000,
        burst: 1000,
        nowMs: () => now,
      });
      let trues = 0;
      let falses = 0;
      for (let i = 0; i < 200; i++) {
        const r = sRand.extract(validTp01);
        if (r.sampled) trues++;
        else falses++;
      }
      check(
        trues > 40 && falses > 40,
        `§5 Ratio sampler MUST use local randomness, NEVER hash trace_id (same trace_id yielded true=${trues}, false=${falses})`,
      );

      // Token refill check: drain burst=10, advance +500ms at 10/sec -> exactly 5 more sampled
      let vNow = 5000;
      const sRefill = serverRt.createIngressSampler({
        remotePolicy: "link_only",
        samplerKind: "ratio",
        ratioPermille: 1000,
        maxPerSec: 10,
        burst: 10,
        nowMs: () => vNow,
      });
      for (let i = 0; i < 20; i++) sRefill.extract(validTp01);
      check(sRefill.stats().sampled === 10, "§5 initial burst=10 drained");
      vNow += 500;
      for (let i = 0; i < 20; i++) sRefill.extract(validTp01);
      check(sRefill.stats().sampled === 15, `§5 +500ms at 10/s refills exactly 5 tokens (got ${sRefill.stats().sampled})`);

      console.log(`  [§5] W3C traceparent fuzzing (20 malformed), LinkOnly/TrustContinue, tracestate caps & 10,000-req flood cap (${engine}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\nSUMMARY (${engine}): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
