/**
 * Taut Dual-Engine E2E Regression Suite — P0 GAP-017 & P1 GAP-018
 * (`compiler/tests/diff_gap_017_018_server.ts`)
 *
 * Verifies on BOTH Bun (JSC) and Node (V8):
 *   1. Formatting (`tautc fmt --check`), strict TS declarations (`tsc --noEmit --strict`),
 *      Cloudflare-portable zero top-level `node:*` imports in `_taut_http_server.mjs`,
 *      and `tautc check packages/taut-sql-pg` (0 diagnostics).
 *   2. P0 GAP-017: `realm server` `pub remote fn` with `uses { Host, Async }` and
 *      `uses { Host, Async, Write }` against `realm shared` stubs, while preserving
 *      `HttpReadMethodEffectForbidden` (`GET` + `Write`) and `RemoteContractMismatch`.
 *   3. P1 GAP-018: 100% pure-`.tt` full-stack server entrypoint (`Std.HttpServer.serve_modules`)
 *      with ZERO JS server glue:
 *        - `GET /api/now` (`uses { Host, Async }` calling `LiveClock` + `LiveRandom` + `LiveMetrics`)
 *        - `POST /api/items` (`uses { Host, Async, Write }` calling `TautPg.Driver.with_sim_pg`)
 *        - `GET /healthz` -> `200 {"ok":true}`
 *        - `GET /app.js`, `GET /style.css` -> path-contained static serving with MIME types & `nosniff`
 *        - `GET /deep/spa/route` -> SPA `index.html` fallback; `GET /api/missing` -> `404`
 *        - `GET /../etc/passwd`, `GET /%2e%2e/etc/passwd`, symlink escape -> blocked (`403`)
 *        - `GET /metrics` -> fail-closed (`401` without/wrong bearer token or unconfigured token;
 *          `200` OpenMetrics with live `Std.Metrics` counters on valid bearer token)
 *        - `Std.HttpServer.close_server` graceful shutdown
 *   4. P1 GAP-018: `TautPg.Driver.register_pool_from_url` credential redaction (`://***@`,
 *      zero password leakage) & `close_registered_pool` lifecycle cleanup.
 *   5. Process hygiene: `zombieZ3 === 0`.
 *
 * Usage:
 *   bun run compiler/tests/diff_gap_017_018_server.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gap_017_018_server.ts --bin <path-to-tautc>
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
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");
const PKG_PG_DIR = resolve(REPO_ROOT, "packages/taut-sql-pg");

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
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
}

function writeProjFile(root: string, rel: string, content: string): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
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
    "/tmp/tautc_gap017_018_opt3",
    resolve(__dirname, "../tautc"),
    resolve(__dirname, "../.blood/bin/tautc"),
  ]) {
    if (existsSync(cand)) return cand;
  }
  throw new Error("Missing --bin <path-to-tautc> (binary not found)");
}

function findTsc(): string | null {
  for (const cand of [
    resolve(REPO_ROOT, "node_modules/.bin/tsc"),
    resolve(REPO_ROOT, "phase0/0a-kernel/node_modules/.bin/tsc"),
    "tsc",
  ]) {
    const r = spawnSync(cand, ["--version"], { encoding: "utf8" });
    if (r.status === 0) return cand;
  }
  return null;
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

function createLiveStdCopy(): string {
  const stdCopy = mkTmp("taut_gap017_018_std_");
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

function runTautc(bin: string, args: string[], cwd = REPO_ROOT) {
  const r = spawnSync(bin, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
  });
  if (r.error) throw r.error;
  return {
    status: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

function countLiveZ3(): number {
  const r = spawnSync("pgrep", ["-x", "z3"], { encoding: "utf8" });
  if (r.status !== 0 || !r.stdout.trim()) return 0;
  return r.stdout.trim().split(/\s+/).filter(Boolean).length;
}

function rawHttpGet(port: number, rawPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolveReq, rejectReq) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: "GET",
        path: rawPath,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () => {
          resolveReq({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", rejectReq);
    req.end();
  });
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const z3Before = countLiveZ3();
  const liveStd = createLiveStdCopy();

  console.log(`=== GAP-017 & GAP-018 Pure-.tt Server & PG Pool Suite (${ENGINE}, bin=${bin}) ===`);

  try {
    // =========================================================================
    // §1. Formatting, Strict .d.ts, Portability, and `taut-sql-pg` Check
    // =========================================================================
    {
      const fmtHttp = runTautc(bin, ["fmt", "--check", join(STD_DIR, "Std/HttpServer.tt")]);
      check(fmtHttp.status === 0, `tautc fmt --check std/Std/HttpServer.tt: ${fmtHttp.stderr}`);

      const fmtPg = runTautc(bin, ["fmt", "--check", join(PKG_PG_DIR, "src/TautPg/Driver.tt")]);
      check(fmtPg.status === 0, `tautc fmt --check packages/taut-sql-pg/src/TautPg/Driver.tt: ${fmtPg.stderr}`);

      const rtSrc = readFileSync(join(STD_DIR, "runtime/_taut_http_server.mjs"), "utf8");
      check(
        !/^\s*import\s+.*["']node:/m.test(rtSrc),
        "_taut_http_server.mjs has zero top-level node:* imports",
      );
      check(!/\breact\b/i.test(rtSrc), "_taut_http_server.mjs has zero React references");

      const tsc = findTsc();
      check(tsc !== null, "tsc executable available");
      if (tsc) {
        const tscRes = spawnSync(
          tsc,
          [
            "--noEmit",
            "--strict",
            "--target",
            "ES2022",
            "--module",
            "ESNext",
            "--moduleResolution",
            "bundler",
            join(STD_DIR, "runtime/_taut_http_server.d.ts"),
          ],
          { encoding: "utf8" },
        );
        check(
          tscRes.status === 0,
          `tsc --noEmit --strict std/runtime/_taut_http_server.d.ts: ${tscRes.stderr} ${tscRes.stdout}`,
        );
      }

      const pgCheck = runTautc(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", "--json", PKG_PG_DIR]);
      const pgParsed = JSON.parse(pgCheck.stdout || "{}") as { diagnostics?: unknown[] };
      check(
        pgCheck.status === 0 && (pgParsed.diagnostics?.length ?? 0) === 0,
        `tautc check packages/taut-sql-pg clean: status=${pgCheck.status} diags=${pgCheck.stdout} stderr=${pgCheck.stderr}`,
      );
    }

    // =========================================================================
    // §2. GAP-017 Negative Compiler Guards (`GET`+`Write` & Missing `Write`)
    // =========================================================================
    {
      const negGetProj = mkTmp("taut_gap017_neg_get_");
      writeProjFile(negGetProj, "taut.toml", `[package]\nname = "gap017_neg_get"\nversion = "0.1.0"\n`);
      writeProjFile(
        negGetProj,
        "src/Neg/Api.tt",
        `module Neg.Api
level L1
realm shared

pub remote fn bad_get() -> Int
  uses { Async, Write }
  http GET "/api/bad"
  auth public
`,
      );
      writeProjFile(
        negGetProj,
        "src/Neg/Srv.tt",
        `module Neg.Srv
level L1
realm server

import Neg.Api

pub remote fn bad_get() -> Int
  uses { Host, Async, Write }
= 1
`,
      );
      const negGetRes = runTautc(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", "--json", negGetProj]);
      const negGetParsed = JSON.parse(negGetRes.stdout || "{}") as {
        diagnostics?: Array<{ code: string }>;
      };
      check(
        negGetRes.status !== 0 &&
          (negGetParsed.diagnostics ?? []).some((d) => d.code === "HttpReadMethodEffectForbidden"),
        `GET + Host + Write still emits HttpReadMethodEffectForbidden: ${negGetRes.stdout}`,
      );

      const negMissProj = mkTmp("taut_gap017_neg_miss_");
      writeProjFile(negMissProj, "taut.toml", `[package]\nname = "gap017_neg_miss"\nversion = "0.1.0"\n`);
      writeProjFile(
        negMissProj,
        "src/Neg/Api.tt",
        `module Neg.Api
level L1
realm shared

pub remote fn create_x(name: Text) -> Int
  uses { Async }
  http POST "/api/x"
  auth public
`,
      );
      writeProjFile(
        negMissProj,
        "src/Neg/Srv.tt",
        `module Neg.Srv
level L1
realm server

import Neg.Api

pub remote fn create_x(name: Text) -> Int
  uses { Host, Async, Write }
= 1
`,
      );
      const negMissRes = runTautc(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", "--json", negMissProj]);
      const negMissParsed = JSON.parse(negMissRes.stdout || "{}") as {
        diagnostics?: Array<{ code: string }>;
      };
      check(
        negMissRes.status !== 0 &&
          (negMissParsed.diagnostics ?? []).some((d) => d.code === "RemoteContractMismatch"),
        `POST missing Write on shared stub still emits RemoteContractMismatch: ${negMissRes.stdout}`,
      );
    }

    // =========================================================================
    // §3. 100% Pure-`.tt` Full-Stack App (ZERO JS Glue!) — GAP-017 + GAP-018
    // =========================================================================
    const appRoot = mkTmp("taut_gap017_018_app_");
    writeProjFile(
      appRoot,
      "taut.toml",
      `[package]
name = "gap_017_018_fullstack"
version = "0.1.0"

[dependencies]
taut-sql-pg = { path = "${PKG_PG_DIR.replace(/\\/g, "/")}" }
`,
    );

    writeProjFile(
      appRoot,
      "src/App/Api.tt",
      `module App.Api
level L1
realm shared

pub struct NowReply {
  now_ms: Int,
  rand_n: Int,
}

pub struct CreateItemInput {
  label: Text,
}

pub struct ItemReply {
  id: Int,
  label: Text,
}

pub error AppErr =
  | EmptyLabel
  | DbFailure(Text)

pub remote fn get_now() -> NowReply
  uses { Async }
  http GET "/api/now"
  auth public
  status { ok: 200, }

pub remote fn create_item(
  input: CreateItemInput,
) -> ItemReply
  fails { AppErr }
  uses { Async, Write }
  http POST "/api/items"
  auth public
  status { ok: 201, AppErr.EmptyLabel: 400, AppErr.DbFailure: 500, }
`,
    );

    writeProjFile(
      appRoot,
      "src/App/Server.tt",
      `module App.Server
level L1
realm server

import App.Api
import Core.Array
import Core.Text
import Core.Time
import Std.Clock
import Std.Host.Server
import Std.Metrics
import Std.Random
import Std.Sql
import Std.SqlAsync
import TautPg.Driver

@derive(Schema)
struct StoredItemRow {
  id: Int,
  label: Text,
}

pub remote fn get_now() -> App.Api.NowReply
  uses { Host, Async }
= {
  let now_ms = with_layer(
    Std.Host.Server.LiveClock,
    fn() => Core.Time.instant_to_ms(t: Std.Clock.Clock.now()),
  )
  let rand_n = with_layer(
    Std.Host.Server.LiveRandom,
    fn() => try {
      Std.Random.Random.int_range(lo: 1, hi: 1000)?
    } catch {
      Std.Random.RandomError.InvalidLength => 1,
      Std.Random.RandomError.InvalidRange => 1,
    },
  )
  let _ = with_layer(
    Std.Host.Server.LiveMetrics,
    fn() => Std.Metrics.counter_inc_static(name: "app_now_requests", delta: 1, labels: []),
  )
  App.Api.NowReply { now_ms: now_ms, rand_n: rand_n }
}

pub remote fn create_item(
  input: App.Api.CreateItemInput,
) -> App.Api.ItemReply
  fails { App.Api.AppErr }
  uses { Host, Async, Write }
= {
  if Text.is_empty(input.label) {
    fail App.Api.AppErr.EmptyLabel
  }
  try {
    TautPg.Driver.with_sim_pg(
      key: "gap_017_018_items",
      body: fn() => {
        Std.SqlAsync.migrate(
          migrations: [
            Std.Sql.Migration {
              version: 1,
              name: "create_items",
              sql: "CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL)",
            },
          ],
        ).await?
        let ins_q = Std.SqlAsync.write(
          sql: "INSERT INTO items (label) VALUES (?)",
          params: [Std.Sql.SqlParam.Text(input.label)],
        )
        let _ = Std.SqlAsync.execute(q: ins_q).await?
        let sel_q = Std.SqlAsync.read(
          sql: "SELECT id, label FROM items WHERE label = ?",
          params: [Std.Sql.SqlParam.Text(input.label)],
        )
        let rows = Std.SqlAsync.all(q: sel_q, row: StoredItemRow.schema).await?
        App.Api.ItemReply { id: Array.len(rows), label: input.label }
      },
    ).await?
  } catch {
    Std.Sql.SqlError.ReadOnlyViolation(m) => fail App.Api.AppErr.DbFailure(m),
    Std.Sql.SqlError.SyntaxError(m) => fail App.Api.AppErr.DbFailure(m),
    Std.Sql.SqlError.ConstraintViolation(m) => fail App.Api.AppErr.DbFailure(m),
    Std.Sql.SqlError.Decode(m) => fail App.Api.AppErr.DbFailure(m),
    Std.Sql.SqlError.NotFound => fail App.Api.AppErr.DbFailure("not_found"),
    Std.Sql.SqlError.MultipleRows(_n) => fail App.Api.AppErr.DbFailure("multiple_rows"),
    Std.Sql.SqlError.TransactionError(m) => fail App.Api.AppErr.DbFailure(m),
    Std.Sql.SqlError.MigrationTampered(_v, m) => fail App.Api.AppErr.DbFailure(m),
    Std.Sql.SqlError.MigrationMissing(_v, m) => fail App.Api.AppErr.DbFailure(m),
    Std.Sql.SqlError.MigrationError(m) => fail App.Api.AppErr.DbFailure(m),
    Std.Sql.SqlError.DriverError(m) => fail App.Api.AppErr.DbFailure(m),
  }
}
`,
    );

    writeProjFile(
      appRoot,
      "src/App/Main.tt",
      `module App.Main
level L1
realm server

import Core.Option
import Core.Outcome
import Std.HttpServer
import TautPg.Driver

pub export fn start_app(
  base_dir: Text,
  static_dir: Text,
  metrics_token_raw: Text,
) -> Outcome(Std.HttpServer.RunningServer, Text)
  uses { Host, Async }
= {
  let base_opts = Std.HttpServer.default_serve_options(allowed_origin: "http://127.0.0.1")
  let tok: Secret(Text) = Secret.wrap(metrics_token_raw)
  let opts = Std.HttpServer.ServeOptions {
    hostname: base_opts.hostname,
    port: base_opts.port,
    allowed_origin: base_opts.allowed_origin,
    max_body_bytes: base_opts.max_body_bytes,
    keep_alive_ms: base_opts.keep_alive_ms,
    static_dir: Core.Option.Option.Some(static_dir),
    spa_fallback: Core.Option.Option.Some("index.html"),
    health_path: Core.Option.Option.Some("/healthz"),
    metrics_path: Core.Option.Option.Some("/metrics"),
    metrics_bearer_token: Core.Option.Option.Some(tok),
    otlp_endpoint: base_opts.otlp_endpoint,
    otlp_service_name: base_opts.otlp_service_name,
    graceful_shutdown_ms: 1_000,
    install_signal_handlers: false,
  }
  Std.HttpServer.serve_modules(base_dir: base_dir, route_modules: ["App.Server.mjs"], opts: opts).await
}

pub export fn start_metrics_fail_closed(
  base_dir: Text,
) -> Outcome(Std.HttpServer.RunningServer, Text)
  uses { Host, Async }
= {
  let base_opts = Std.HttpServer.default_serve_options(allowed_origin: "http://127.0.0.1")
  let opts = Std.HttpServer.ServeOptions {
    hostname: base_opts.hostname,
    port: base_opts.port,
    allowed_origin: base_opts.allowed_origin,
    max_body_bytes: base_opts.max_body_bytes,
    keep_alive_ms: base_opts.keep_alive_ms,
    static_dir: Core.Option.Option.None,
    spa_fallback: Core.Option.Option.None,
    health_path: Core.Option.Option.Some("/healthz"),
    metrics_path: Core.Option.Option.Some("/metrics"),
    metrics_bearer_token: Core.Option.Option.None,
    otlp_endpoint: base_opts.otlp_endpoint,
    otlp_service_name: base_opts.otlp_service_name,
    graceful_shutdown_ms: 1_000,
    install_signal_handlers: false,
  }
  Std.HttpServer.serve_modules(base_dir: base_dir, route_modules: ["App.Server.mjs"], opts: opts).await
}

pub export fn stop_app(
  srv: Std.HttpServer.RunningServer,
) -> Unit
  uses { Host, Async }
= Std.HttpServer.close_server(srv: srv).await

pub export fn server_url(
  srv: Std.HttpServer.RunningServer,
) -> Text
= Std.HttpServer.url(srv: srv)

pub export fn server_port(
  srv: Std.HttpServer.RunningServer,
) -> Int
= Std.HttpServer.port(srv: srv)

pub export fn register_pg_url(
  key: Text,
  url_raw: Text,
  max_conns: Int,
) -> Outcome(Unit, TautPg.Driver.PgError)
  uses { Host, Async }
= {
  let sec: Secret(Text) = Secret.wrap(url_raw)
  TautPg.Driver.register_pool_from_url(key: key, url: sec, max_conns: max_conns).await
}

pub export fn close_pg_pool(
  key: Text,
) -> Unit
  uses { Host, Async }
= TautPg.Driver.close_registered_pool(key: key).await
`,
    );

    // Check & build pure-`.tt` app
    const checkApp = runTautc(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", "--json", appRoot]);
    const checkAppParsed = JSON.parse(checkApp.stdout || "{}") as { diagnostics?: unknown[] };
    check(
      checkApp.status === 0 && (checkAppParsed.diagnostics?.length ?? 0) === 0,
      `pure-.tt fullstack app typechecks cleanly (GAP-017 + GAP-018): status=${checkApp.status} stdout=${checkApp.stdout} stderr=${checkApp.stderr}`,
    );

    const distDir = join(appRoot, "dist");
    const buildApp = runTautc(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "build", "--js", "--no-cache", appRoot, "--out", distDir]);
    check(buildApp.status === 0, `pure-.tt fullstack app build --js ok: ${buildApp.stderr}`);

    // Copy Tier-2 package runtime `taut_pg.mjs` alongside compiled `dist/`
    if (!existsSync(join(distDir, "taut_pg.mjs"))) {
      cpSync(join(PKG_PG_DIR, "runtime/taut_pg.mjs"), join(distDir, "taut_pg.mjs"));
    }

    // Stage static directory + symlink escape test file
    const publicDir = join(appRoot, "public");
    writeProjFile(publicDir, "index.html", "<!doctype html><html><body>SPA_SHELL_OK</body></html>");
    writeProjFile(publicDir, "app.js", 'console.log("APP_JS_OK");');
    writeProjFile(publicDir, "style.css", "body { color: #111; }");
    try {
      symlinkSync("/etc/hosts", join(publicDir, "escape.txt"));
    } catch {
      // ignore if symlink creation fails
    }

    const mainMod = await import(pathToFileURL(join(distDir, "App.Main.mjs")).href);
    const pgRtPath = join(distDir, "taut_pg.mjs");
    const pgRtMod = await import(pathToFileURL(existsSync(pgRtPath) ? pgRtPath : join(PKG_PG_DIR, "runtime/taut_pg.mjs")).href);

    const unwrapFacadeOutcome = (res: any): { ok: boolean; value?: any; error?: any } => {
      const inner = res && typeof res === "object" && res.ok === true && "value" in res ? res.value : res;
      if (inner && typeof inner === "object" && "ok" in inner) {
        return { ok: Boolean(inner.ok), value: inner.value, error: inner.error };
      }
      if (inner && typeof inner === "object" && inner.tag === "Ok") {
        return { ok: true, value: inner._0 };
      }
      if (inner && typeof inner === "object" && inner.tag === "Fail") {
        return { ok: false, error: inner._0 };
      }
      return { ok: false, error: inner };
    };

    const unwrapFacadeVal = (res: any): any =>
      res && typeof res === "object" && res.ok === true && "value" in res ? res.value : res;

    const metricsToken = "taut-metrics-secret-bearer-9911";
    const startedRaw = await mainMod.start_app(distDir, publicDir, metricsToken);
    const started = unwrapFacadeOutcome(startedRaw);
    check(started.ok, `start_app returned Ok: ${JSON.stringify(startedRaw)}`);

    if (started.ok) {
      const srv = { ...started.value };
      const urlRes = mainMod.server_url(srv);
      const portRes = mainMod.server_port(srv);
      const baseUrl: string = unwrapFacadeVal(urlRes);
      const boundPort: number = unwrapFacadeVal(portRes);
      check(
        typeof boundPort === "number" && boundPort > 0 && baseUrl === `http://127.0.0.1:${boundPort}`,
        `bound url=${JSON.stringify(baseUrl)} port=${JSON.stringify(boundPort)}`,
      );
      if (typeof baseUrl !== "string" || !baseUrl.startsWith("http://")) {
        await mainMod.stop_app(srv);
        throw new Error(`Invalid baseUrl: ${JSON.stringify(baseUrl)}`);
      }

      try {
        // 1. GET /healthz
        const rHealth = await fetch(`${baseUrl}/healthz`);
        const healthBody = (await rHealth.json()) as { ok?: boolean };
        check(rHealth.status === 200 && healthBody.ok === true, `GET /healthz -> 200 {ok:true}, got ${rHealth.status}`);

        // 2. GET /api/now (GAP-017: uses { Host, Async } with LiveClock + LiveRandom + LiveMetrics)
        const rNow = await fetch(`${baseUrl}/api/now`);
        const nowBody = (await rNow.json()) as { now_ms?: number; rand_n?: number };
        check(
          rNow.status === 200 &&
            typeof nowBody.now_ms === "number" &&
            nowBody.now_ms > 1_700_000_000_000 &&
            typeof nowBody.rand_n === "number" &&
            nowBody.rand_n >= 1 &&
            nowBody.rand_n <= 1000,
          `GET /api/now -> 200 valid LiveClock+LiveRandom: status=${rNow.status} body=${JSON.stringify(nowBody)}`,
        );

        // 3. POST /api/items (GAP-017: uses { Host, Async, Write } with TautPg.Driver.with_sim_pg)
        const rItemOk = await fetch(`${baseUrl}/api/items`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ label: "coffee" }),
        });
        const itemBody = (await rItemOk.json()) as { id?: number; label?: string };
        check(
          rItemOk.status === 201 && itemBody.id === 1 && itemBody.label === "coffee",
          `POST /api/items -> 201 {id:1,label:"coffee"}, got status=${rItemOk.status} body=${JSON.stringify(itemBody)}`,
        );

        // 4. POST /api/items empty label -> mapped 400 domain error
        const rItemErr = await fetch(`${baseUrl}/api/items`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ label: "" }),
        });
        check(rItemErr.status === 400, `POST /api/items empty label -> 400, got ${rItemErr.status}`);

        // 5. Static asset serving: /app.js & /style.css
        const rJs = await fetch(`${baseUrl}/app.js`);
        const jsTxt = await rJs.text();
        check(
          rJs.status === 200 &&
            (rJs.headers.get("content-type") || "").includes("application/javascript") &&
            rJs.headers.get("x-content-type-options") === "nosniff" &&
            jsTxt.includes("APP_JS_OK"),
          `GET /app.js -> 200 JS with nosniff`,
        );

        const rCss = await fetch(`${baseUrl}/style.css`);
        check(
          rCss.status === 200 && (rCss.headers.get("content-type") || "").includes("text/css"),
          `GET /style.css -> 200 text/css`,
        );

        // 6. SPA fallback for non-/api/ GET
        const rSpa = await fetch(`${baseUrl}/deep/spa/route`);
        const spaTxt = await rSpa.text();
        check(
          rSpa.status === 200 &&
            (rSpa.headers.get("content-type") || "").includes("text/html") &&
            spaTxt.includes("SPA_SHELL_OK"),
          `GET /deep/spa/route -> 200 SPA index.html fallback`,
        );

        // 7. /api/* 404 MUST NOT fall back to SPA index.html
        const rApi404 = await fetch(`${baseUrl}/api/nonexistent`);
        check(rApi404.status === 404, `GET /api/nonexistent -> 404 (not SPA), got ${rApi404.status}`);

        // 8. Path traversal defenses (raw /../, raw /%2e%2e/, encoded /%2e%2e%2f, symlink escape)
        const rTravRaw = await rawHttpGet(boundPort, "/../etc/passwd");
        check(
          (rTravRaw.status === 400 || rTravRaw.status === 403 || rTravRaw.status === 404) &&
            !rTravRaw.body.includes("root:") &&
            !rTravRaw.body.includes("SPA_SHELL_OK"),
          `raw GET /../etc/passwd blocked: status=${rTravRaw.status} body=${rTravRaw.body.slice(0, 120)}`,
        );

        const rTravRawEnc = await rawHttpGet(boundPort, "/%2e%2e/etc/passwd");
        check(
          (rTravRawEnc.status === 400 || rTravRawEnc.status === 403 || rTravRawEnc.status === 404) &&
            !rTravRawEnc.body.includes("root:") &&
            !rTravRawEnc.body.includes("SPA_SHELL_OK"),
          `raw GET /%2e%2e/etc/passwd blocked: status=${rTravRawEnc.status}`,
        );

        const rTravEnc = await fetch(`${baseUrl}/%2e%2e%2fetc%2fpasswd`);
        const travEncBody = await rTravEnc.text();
        check(
          (rTravEnc.status === 400 || rTravEnc.status === 403 || rTravEnc.status === 404) &&
            !travEncBody.includes("root:") &&
            !travEncBody.includes("SPA_SHELL_OK"),
          `encoded GET /%2e%2e%2fetc%2fpasswd blocked: status=${rTravEnc.status}`,
        );

        if (existsSync(join(publicDir, "escape.txt"))) {
          const rSym = await fetch(`${baseUrl}/escape.txt`);
          const symBody = await rSym.text();
          check(
            rSym.status === 403 && !symBody.includes("localhost"),
            `symlink escape /escape.txt blocked with 403, got ${rSym.status}`,
          );
        }

        // 9. Fail-closed `/metrics` (401 without token, 401 wrong token, 200 with valid bearer token)
        const rMetNoAuth = await fetch(`${baseUrl}/metrics`);
        check(rMetNoAuth.status === 401, `GET /metrics without auth -> 401, got ${rMetNoAuth.status}`);

        const rMetBadAuth = await fetch(`${baseUrl}/metrics`, {
          headers: { authorization: "Bearer wrong-token-value" },
        });
        check(rMetBadAuth.status === 401, `GET /metrics with wrong token -> 401, got ${rMetBadAuth.status}`);

        const rMetOk = await fetch(`${baseUrl}/metrics`, {
          headers: { authorization: `Bearer ${metricsToken}` },
        });
        const metText = await rMetOk.text();
        check(
          rMetOk.status === 200 &&
            (rMetOk.headers.get("content-type") || "").includes("openmetrics-text") &&
            metText.includes("app_now_requests_total") &&
            metText.includes("taut_metrics_exported_total") &&
            metText.includes("# EOF"),
          `GET /metrics with valid bearer -> 200 OpenMetrics with live counter: status=${rMetOk.status} body=${metText}`,
        );
      } finally {
        await mainMod.stop_app(srv);
      }

      // Verify server is actually closed after close_server
      let postCloseFailed = false;
      try {
        await fetch(`${baseUrl}/healthz`);
      } catch {
        postCloseFailed = true;
      }
      check(postCloseFailed, "server refuses connections after close_server");
    }

    // 10. Fail-closed `/metrics` when `metrics_bearer_token: None`
    const startedNoTokRaw = await mainMod.start_metrics_fail_closed(distDir);
    const startedNoTok = unwrapFacadeOutcome(startedNoTokRaw);
    check(startedNoTok.ok, `start_metrics_fail_closed returned Ok: ${JSON.stringify(startedNoTokRaw)}`);
    if (startedNoTok.ok) {
      const srv2 = { ...startedNoTok.value };
      const u2: string = unwrapFacadeVal(mainMod.server_url(srv2));
      try {
        const r401 = await fetch(`${u2}/metrics`, {
          headers: { authorization: "Bearer anything" },
        });
        check(
          r401.status === 401,
          `GET /metrics with metrics_bearer_token=None MUST fail closed with 401, got ${r401.status}`,
        );
      } finally {
        await mainMod.stop_app(srv2);
      }
    }

    // =========================================================================
    // §4. `TautPg.Driver.register_pool_from_url` Credential Redaction & Lifecycle
    // =========================================================================
    {
      const pgErrKind = (e: any): string => String(e?._kind ?? e?.tag ?? "");
      const pgErrMsg = (e: any): string => String(e?._0 ?? e?.message ?? JSON.stringify(e));

      const secretPw1 = "SuperSecretPgPass_98765";
      const badScheme = unwrapFacadeOutcome(
        await mainMod.register_pg_url(
          "bad_scheme_pool",
          `mysql://alice:${secretPw1}@127.0.0.1:3306/appdb`,
          4,
        ),
      );
      const badSchemeMsg = pgErrMsg(badScheme.error);
      check(
        !badScheme.ok &&
          pgErrKind(badScheme.error).endsWith("InvalidConfig") &&
          badSchemeMsg.includes("://***@") &&
          !badSchemeMsg.includes(secretPw1) &&
          !badSchemeMsg.includes("alice:"),
        `invalid scheme redacts credentials as ://***@: ${badSchemeMsg}`,
      );

      const secretPw2 = "UltraSecretConnPw_54321";
      const unreach = unwrapFacadeOutcome(
        await mainMod.register_pg_url(
          "unreach_pool",
          `postgres://bob:${secretPw2}@127.0.0.1:1/mydb`,
          4,
        ),
      );
      const unreachMsg = pgErrMsg(unreach.error);
      const unreachKind = pgErrKind(unreach.error);
      check(
        !unreach.ok &&
          (unreachKind.endsWith("ConnectionFailed") || unreachKind.endsWith("DriverUnavailable")) &&
          unreachMsg.includes("://***@") &&
          !unreachMsg.includes(secretPw2) &&
          !unreachMsg.includes("bob:"),
        `unreachable PG redacts credentials as ://***@ (${unreachKind}): ${unreachMsg}`,
      );

      const secretPw3 = "MaxConnsSecretPw_11111";
      const badMax = unwrapFacadeOutcome(
        await mainMod.register_pg_url(
          "bad_max_pool",
          `postgres://carol:${secretPw3}@127.0.0.1:5432/mydb`,
          0,
        ),
      );
      const badMaxMsg = pgErrMsg(badMax.error);
      check(
        !badMax.ok &&
          pgErrKind(badMax.error).endsWith("InvalidConfig") &&
          !badMaxMsg.includes(secretPw3),
        `invalid max_conns fails cleanly without leaking secret: ${badMaxMsg}`,
      );

      // Lifecycle: close_registered_pool invokes adapter.end() and unregisters key
      let endCalled = 0;
      pgRtMod.registerPgAdapter("lifecycle_mock_pool", {
        async connect() {
          return {
            async query() {
              return { rows: [], rowCount: 0 };
            },
            release() {},
          };
        },
        async end() {
          endCalled++;
        },
      });
      await mainMod.close_pg_pool("lifecycle_mock_pool");
      check(endCalled === 1, `close_registered_pool invoked adapter.end() once (got ${endCalled})`);
      // Idempotent second close
      await mainMod.close_pg_pool("lifecycle_mock_pool");
      check(endCalled === 1, `close_registered_pool second call is idempotent (got ${endCalled})`);
    }

    // =========================================================================
    // §5. Process Hygiene (`zombieZ3 === 0`)
    // =========================================================================
    const z3After = countLiveZ3();
    const zombieZ3 = Math.max(0, z3After - z3Before);
    check(zombieZ3 === 0, `zombieZ3 === 0 (before=${z3Before}, after=${z3After})`);

    console.log(`=== Result (${ENGINE}): ${passed} passed, ${failed} failed, zombieZ3=${zombieZ3} ===`);
    if (failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    for (const d of temps) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
  }
}

main().catch((err) => {
  console.error(`FATAL (${ENGINE}):`, err);
  process.exit(1);
});
