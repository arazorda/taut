/**
 * Taut RFC-0002 Stage 1b — Tier-1 Telemetry Decorator Layers Verification Suite
 * (`Std.Sql.TracedDb`, `Std.Http.TracedHttp`, `Std.HttpClient.TracedHttpClient`,
 * `Std.HttpClient.traced_request`, parameterized `Std.Log.FilteredLog(min_level)`,
 * and `@pure_foreign` hygiene on `Std.{Clock,Random,Config,Crypto}`).
 *
 * Covers:
 *   §0. `tautc fmt --check` on ALL 8 modified `std/Std/*.tt` files + realm client
 *       compatibility for shared-realm decorators (`TracedHttp`, `TracedHttpClient`,
 *       `FilteredLog`).
 *   §1. Compile-time soundness & composition-root isolation:
 *       - Business functions keep `uses { Db }` / `uses { HttpClient, Async }` /
 *         `uses { OutboundHttp, Async }` with ZERO `Trace` pollution.
 *       - Composing `TracedDb` / `TracedHttp` / `TracedHttpClient` without an
 *         enclosing `Trace` provider is statically rejected (`MissingCapability` /
 *         `UnhandledEffect`).
 *       - `@pure_foreign` hygiene verified on `Std.{Clock,Random,Config,Crypto}`
 *         staged outside `std/` under R0-4.
 *   §2. `TracedDb` (`Layer.decorate(SimSql, TracedDb)` & `Layer.decorate(MemoryDb, TracedDb)`):
 *       - Emits nested child `SpanKind.Client` spans (`db.exec`, `db.tx`, `db.query`)
 *         under active `"http.request"` span (same `traceId`, `parentSpanId === httpReq.spanId`,
 *         NOT orphan roots!), `0` recursion, safe static attrs (`db.system="sqlite"`,
 *         `db.operation=...`), `0` raw SQL / bound param / secret leakage.
 *       - Maps SQL errors (`NotFound`, `ConstraintViolation`) cleanly to `Error(...)`
 *         span status (`otlpStatus.code === 2`) with zero secret param leakage.
 *       - `Sql.after_commit` still runs cleanly inside decorated transactions.
 *       - Without `TracedDb`, emits `0` DB spans!
 *   §3. `TracedHttp` (`Layer.decorate(SimHttp, TracedHttp)` — async!):
 *       - Nested child `SpanKind.Client` `"http.client"` span under active `"http.request"`
 *         span, `0` stack overflow / `0` recursion.
 *       - Sanitizes URL (`user:pass@host:port/v1/orders?token=SECRET#frag` -> `url.path="/v1/orders"`)
 *         and never leaks `Authorization` / `Cookie` headers or query tokens.
 *       - Maps 2xx -> `Ok`, 4xx / 5xx / timeout / transport -> `Error(...)` (`otlpStatus.code === 2`)
 *         with `http.response.status_code` recorded on HTTP responses and zero secret message leak.
 *       - Without `TracedHttp`, emits `0` `"http.client"` spans!
 *   §4. `TracedHttpClient(origin_policy)` (`Layer.decorate(SimHttpClient, TracedHttpClient(...))`)
 *       & `Std.HttpClient.traced_request` (async!):
 *       - Nested child `SpanKind.Client` `"http.client"` span under `"http.request"`, `0` stack overflow.
 *       - Propagates W3C `traceparent` from `Std.Trace.current_context()` (carrying the child
 *         `"http.client"` span's `spanId`!) ONLY to same-origin / allowlisted origins, NEVER to
 *         third-party origins, and always honors explicit per-request `TracePropagation.Disabled`.
 *       - Maps 5xx / SSRF / timeout cleanly to `Error(...)` span status with zero secret leak.
 *       - Without `TracedHttpClient`, emits `0` `"http.client"` spans!
 *   §5. Parameterized `FilteredLog(min_level: LogLevel)` (`Layer.decorate(SimLog, FilteredLog(...))`):
 *       - `FilteredLog(LogLevel.Warn)` drops `Debug`/`Info` and forwards `Warn`/`Error`.
 *       - `enabled(Debug/Info) === false`, `enabled(Warn/Error) === true`.
 *       - `debug_with`/`info_with` thunks are NEVER evaluated (zero allocation verified via
 *         trapping thunk `100 / 0`), while `warn_with`/`err_with` evaluate & forward cleanly.
 *       - Composes cleanly with `Log.with_fields` and active `Trace` span correlation.
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_s1b_traced_decorators.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_rfc2_s1b_traced_decorators.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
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
    } else if (!args[i].startsWith("-") && !bin) {
      bin = resolve(args[i]);
    }
  }
  if (!bin) {
    for (const rel of ["../taut_driver", "../tautc", "../.blood/tautc"]) {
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
    cwd: cwd ?? REPO_ROOT,
    maxBuffer: 32 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

function createLiveUpdatedStd(baseTmp: string): string {
  const stdCopy = join(baseTmp, "live_std");
  cpSync(STD_DIR, stdCopy, { recursive: true });
  const r = spawnSync(process.execPath, [join(STD_DIR, "build_manifest.ts"), "--dir", stdCopy], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (r.status !== 0) {
    throw new Error(`build_manifest.ts failed: ${r.stdout}\n${r.stderr}`);
  }
  return stdCopy;
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`=== RFC-0002 Stage 1b Traced Decorators & @pure_foreign Suite (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  const baseTmp = mkTmp("taut_s1b_dec_base_");
  const liveStd = createLiveUpdatedStd(baseTmp);

  try {
    // -------------------------------------------------------------------------
    // §0. `tautc fmt --check` on ALL 8 Modified `std/Std/*.tt` Files & Client Realm Compat
    // -------------------------------------------------------------------------
    {
      const modifiedStdFiles = [
        "Std/Sql.tt",
        "Std/Http.tt",
        "Std/HttpClient.tt",
        "Std/Log.tt",
        "Std/Clock.tt",
        "Std/Random.tt",
        "Std/Config.tt",
        "Std/Crypto.tt",
      ];
      for (const rel of modifiedStdFiles) {
        const abs = join(STD_DIR, rel);
        const fmtRes = runBin(bin, ["fmt", "--check", abs]);
        check(
          fmtRes.status === 0,
          `§0 tautc fmt --check failed on ${rel}: ${fmtRes.stdout}\n${fmtRes.stderr}`,
        );
      }

      // Verify shared-realm decorators (`TracedHttp`, `TracedHttpClient`, `FilteredLog`) compile in `realm client`
      const clientProj = mkTmp("taut_s1b_dec_client_");
      writeProjFile(
        clientProj,
        "src/App/ClientDecCompat.tt",
        `module App.ClientDecCompat
level L1
realm client

import Core.Option
import Std.Http
import Std.HttpClient
import Std.Log
import Std.Trace

pub export fn client_traced_smoke() -> Bool uses { Async } =
  with_layer(
    Std.Trace.SimTrace,
    fn() => with_layer(
      Layer.decorate(Std.Log.SimLog, Std.Log.FilteredLog(Std.Log.LogLevel.Warn)),
      fn() => with_layer(
        Layer.decorate(Std.Http.SimHttp, Std.Http.TracedHttp),
        fn() => with_layer(
          Layer.decorate(
            Std.HttpClient.SimHttpClient,
            Std.HttpClient.TracedHttpClient(Std.HttpClient.TracePropagation.SameOrigin("https://app.example.com")),
          ),
          fn() => Std.Log.enabled(level: Std.Log.LogLevel.Warn),
        ),
      ),
    ),
  )
`,
      );
      const cChk = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", "--json", clientProj]);
      check(cChk.status === 0, `§0 realm client decorator compat failed: ${cChk.stdout}\n${cChk.stderr}`);
      console.log(`  [§0] tautc fmt --check (8/8 std files) & realm client compat (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §1. Compile-Time Composition-Root Isolation & R0-4 `@pure_foreign` Hygiene
    // -------------------------------------------------------------------------
    {
      // 1a. Missing `Trace` at composition root MUST be statically rejected for all 3 traced decorators
      const negCases: Array<[string, string]> = [
        [
          "traced_db_missing_trace",
          `module App.NegTracedDb
level L1
realm server
import Std.Sql
pub struct Row { n: Int }
pub fn bad() -> Array(Row) fails Std.Sql.SqlError =
  with_scoped_layer(
    Layer.decorate(Std.Sql.MemoryDb, Std.Sql.TracedDb),
    fn() => Std.Sql.all(q: Std.Sql.read(sql: "SELECT 1 AS n", params: []), row: Row.schema)?,
  )
`,
        ],
        [
          "traced_http_missing_trace",
          `module App.NegTracedHttp
level L1
realm server
import Core.Option
import Std.Http
pub fn bad() -> Outcome(Std.Http.HttpResponse, Std.Http.HttpError(Never)) uses { Async } =
  with_layer(
    Layer.decorate(Std.Http.SimHttp, Std.Http.TracedHttp),
    fn() => Std.Http.request_raw(
      method: Std.Http.HttpMethod.Get,
      url: "https://api.example.com/ok",
      headers: [],
      body: Core.Option.Option.None,
      idempotency_key: Core.Option.Option.None,
      timeout_ms: 1000,
    ).await,
  )
`,
        ],
        [
          "traced_hc_missing_trace",
          `module App.NegTracedHc
level L1
realm server
import Std.HttpClient
pub fn bad() -> Outcome(Std.HttpClient.ClientResponse, Std.HttpClient.ClientError) uses { Async } =
  with_layer(
    Layer.decorate(
      Std.HttpClient.SimHttpClient,
      Std.HttpClient.TracedHttpClient(Std.HttpClient.TracePropagation.Disabled),
    ),
    fn() => Std.HttpClient.get(url: "https://api.example.com/ok", config: Std.HttpClient.default_config()).await,
  )
`,
        ],
      ];

      for (const [label, src] of negCases) {
        const negProj = mkTmp(`taut_s1b_dec_neg_${label}_`);
        const modMatch = src.match(/^module App\.(\w+)/m);
        writeProjFile(negProj, `src/App/${modMatch![1]}.tt`, src);
        const r = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", "--json", negProj]);
        check(
          r.status !== 0,
          `§1a missing Trace negative '${label}' MUST be statically rejected: stdout=${r.stdout}`,
        );
      }

      // 1b. R0-4 `@pure_foreign` hygiene: staging `Std.{Clock,Random,Config,Crypto}` outside `std/`
      //     (mirroring legacy `diff_phase6c_services.ts` & `diff_rfc2_s0_telemetry_rt.ts`) must pass `check` with 0 errors!
      const stagedProj = mkTmp("taut_s1b_dec_r04_");
      const rewriteStaged = (s: string): string =>
        s
          .replace(/\bStd\.(Clock|Random|Config|Crypto)\b/g, "StagedStd.$1");
      for (const f of ["Clock", "Random", "Config", "Crypto"]) {
        const raw = readFileSync(join(STD_DIR, `Std/${f}.tt`), "utf8");
        writeProjFile(stagedProj, `src/StagedStd/${f}.tt`, rewriteStaged(raw));
      }
      writeProjFile(
        stagedProj,
        "src/App/UseStaged.tt",
        `module App.UseStaged
level L1
realm server
import Core.Bytes
import Core.Time
import StagedStd.Clock
import StagedStd.Random
import StagedStd.Config
import StagedStd.Crypto

pub fn staged_smoke() -> Text fails StagedStd.Random.RandomError =
  with_layer(
    StagedStd.Clock.SimClock,
    fn() => with_layer(
      StagedStd.Random.SimRandom,
      fn() => with_layer(
        StagedStd.Config.SimConfig,
        fn() => {
          let _ = StagedStd.Clock.now_iso_utc()
          let _ = StagedStd.Crypto.base64url_encode(data: Core.Bytes.empty())
          StagedStd.Random.uuid_v7_now()?
        },
      ),
    ),
  )
`,
      );
      const stChk = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", "--json", stagedProj]);
      check(
        stChk.status === 0,
        `§1b staged Std.{Clock,Random,Config,Crypto} R0-4 @pure_foreign check failed: ${stChk.stdout}\n${stChk.stderr}`,
      );
      console.log(`  [§1] Composition-root Trace isolation & R0-4 @pure_foreign hygiene (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2–§5. Build Full Runtime Decorator Harness & Run End-to-End Checks
    // -------------------------------------------------------------------------
    const proj = mkTmp("taut_s1b_dec_rt_");
    const outDir = join(proj, "out");

    writeProjFile(
      proj,
      "src/App/DecoratorsHarness.tt",
      `module App.DecoratorsHarness
level L1
realm server

import Core.Array
import Core.Bytes
import Core.Option
import Core.Outcome
import Core.Text
import Std.Http
import Std.HttpClient
import Std.Log
import Std.Sql
import Std.Trace

pub struct OrderRow {
  id: Int,
  sku: Text,
}

pub error TxBodyErr =
  | SqlFailed

-- ---------------------------------------------------------------------------
-- Business functions: ZERO \`Trace\` in any business signature!
-- ---------------------------------------------------------------------------
fn biz_sql_setup_and_query(secret_param: Text, after_commit_flag: Ref(Int)) -> (Int, Int, Bool)
  fails { Std.Sql.SqlError, TxBodyErr }
  uses { Std.Sql.Db, Std.Log.Log, Write }
= {
  let migs = [
    Std.Sql.Migration {
      version: 1,
      name: "create_orders",
      sql: "CREATE TABLE orders (id INTEGER PRIMARY KEY, sku TEXT NOT NULL UNIQUE)",
    },
  ]
  Std.Sql.migrate(migrations: migs)?
  let count = Std.Sql.transaction(
    body: fn(tx) => try {
      Std.Sql.after_commit(
        tx: tx,
        f: fn() => {
          Ref.set(after_commit_flag, Ref.get(after_commit_flag) + 1)
          Std.Log.Log.info(message: "order_committed", fields: [Std.Log.field_static_int(key: "rows", value: 2)])
        },
      )
      let _ = Std.Sql.execute(
        q: Std.Sql.write(sql: "INSERT INTO orders (id, sku) VALUES (?, ?)", params: [Std.Sql.SqlParam.Int(1), Std.Sql.SqlParam.Text(secret_param)]),
      )?
      let inserted = Std.Sql.all_writing(
        q: Std.Sql.write(sql: "INSERT INTO orders (id, sku) VALUES (?, ?) RETURNING id, sku", params: [Std.Sql.SqlParam.Int(2), Std.Sql.SqlParam.Text("SKU-TWO")]),
        row: OrderRow.schema,
      )?
      let all_rows = Std.Sql.all(
        q: Std.Sql.read(sql: "SELECT id, sku FROM orders ORDER BY id ASC", params: []),
        row: OrderRow.schema,
      )?
      let one_row = Std.Sql.one(
        q: Std.Sql.read(sql: "SELECT id, sku FROM orders WHERE id = ?", params: [Std.Sql.SqlParam.Int(1)]),
        row: OrderRow.schema,
      )?
      let maybe_missing = Std.Sql.maybe_one(
        q: Std.Sql.read(sql: "SELECT id, sku FROM orders WHERE id = ?", params: [Std.Sql.SqlParam.Int(999)]),
        row: OrderRow.schema,
      )?
      let missing_is_none = match maybe_missing {
        Core.Option.Option.None => true,
        Core.Option.Option.Some(_) => false,
      }
      if missing_is_none && one_row.id == 1 {
        Array.len(all_rows) + Array.len(inserted)
      } else {
        0
      }
    } catch {
      Std.Sql.SqlError.ReadOnlyViolation(_) | Std.Sql.SqlError.SyntaxError(_) | Std.Sql.SqlError.ConstraintViolation(_) | Std.Sql.SqlError.Decode(_) | Std.Sql.SqlError.NotFound | Std.Sql.SqlError.MultipleRows(_) | Std.Sql.SqlError.TransactionError(_) | Std.Sql.SqlError.MigrationTampered(_, _) | Std.Sql.SqlError.MigrationMissing(_, _) | Std.Sql.SqlError.MigrationError(_) | Std.Sql.SqlError.DriverError(_) => fail TxBodyErr.SqlFailed,
    },
  )?
  (count, Ref.get(after_commit_flag), true)
}

fn biz_sql_not_found() -> OrderRow
  fails Std.Sql.SqlError
  uses { Std.Sql.Db, Write }
= {
  let _ = Std.Sql.execute(
    q: Std.Sql.write(sql: "CREATE TABLE items_nf (id INTEGER PRIMARY KEY, sku TEXT NOT NULL)", params: []),
  )?
  Std.Sql.one(
    q: Std.Sql.read(sql: "SELECT id, sku FROM items_nf WHERE id = ?", params: [Std.Sql.SqlParam.Int(404)]),
    row: OrderRow.schema,
  )?
}

fn biz_sql_constraint_error(secret_val: Text) -> Int
  fails Std.Sql.SqlError
  uses { Std.Sql.Db, Write }
= {
  let _ = Std.Sql.execute(
    q: Std.Sql.write(sql: "CREATE TABLE uniq_tbl (id INTEGER PRIMARY KEY, sku TEXT NOT NULL UNIQUE)", params: []),
  )?
  let _ = Std.Sql.execute(
    q: Std.Sql.write(sql: "INSERT INTO uniq_tbl (id, sku) VALUES (?, ?)", params: [Std.Sql.SqlParam.Int(1), Std.Sql.SqlParam.Text(secret_val)]),
  )?
  Std.Sql.execute(
    q: Std.Sql.write(sql: "INSERT INTO uniq_tbl (id, sku) VALUES (?, ?)", params: [Std.Sql.SqlParam.Int(2), Std.Sql.SqlParam.Text(secret_val)]),
  )?
}

fn biz_http_call(url: Text) -> Outcome(Std.Http.HttpResponse, Std.Http.HttpError(Never))
  uses { Std.Http.HttpClient, Async }
= Std.Http.request_raw(
  method: Std.Http.HttpMethod.Get,
  url: url,
  headers: [
    ("Authorization", "Bearer SECRET_BEARER_HEADER_999"),
    ("Cookie", "session=SECRET_COOKIE_VAL_888"),
  ],
  body: Core.Option.Option.None,
  idempotency_key: Core.Option.Option.None,
  timeout_ms: 2000,
).await

fn biz_hc_call(url: Text, cfg: Std.HttpClient.ClientConfig) -> Outcome(Std.HttpClient.ClientResponse, Std.HttpClient.ClientError)
  uses { Std.HttpClient.OutboundHttp, Async }
= Std.HttpClient.request(
  req: Std.HttpClient.ClientRequest {
    method: Std.HttpClient.HttpMethod.Post,
    url: url,
    headers: [
      ("Authorization", "Bearer SECRET_HC_AUTH_777"),
      ("Cookie", "sid=SECRET_HC_COOKIE_666"),
    ],
    body: Core.Option.Option.None,
    traceparent: Core.Option.Option.None,
    config: cfg,
  },
).await

fn biz_emit_all_log_levels(zero: Int) -> (Bool, Bool, Bool, Bool)
  uses { Std.Log.Log }
= {
  let e_dbg = Std.Log.enabled(level: Std.Log.LogLevel.Debug)
  let e_inf = Std.Log.enabled(level: Std.Log.LogLevel.Info)
  let e_wrn = Std.Log.enabled(level: Std.Log.LogLevel.Warn)
  let e_err = Std.Log.enabled(level: Std.Log.LogLevel.Error)
  Std.Log.Log.debug(message: "msg_debug", fields: [Std.Log.field_static(key: "k", value: "d")])
  Std.Log.Log.info(message: "msg_info", fields: [Std.Log.field_static(key: "k", value: "i")])
  Std.Log.Log.warn(message: "msg_warn", fields: [Std.Log.field_static(key: "k", value: "w")])
  Std.Log.Log.err(message: "msg_err", fields: [Std.Log.field_static(key: "k", value: "e")])
  Std.Log.Log.emit(level: Std.Log.LogLevel.Debug, message: "emit_debug", fields: [])
  Std.Log.Log.emit(level: Std.Log.LogLevel.Info, message: "emit_info", fields: [])
  Std.Log.Log.emit(level: Std.Log.LogLevel.Warn, message: "emit_warn", fields: [])
  Std.Log.Log.emit(level: Std.Log.LogLevel.Error, message: "emit_err", fields: [])
  Std.Log.debug_with(message: "lazy_debug_trap", fields_thunk: fn() => [Std.Log.field_static_int(key: "boom", value: 100 / zero)])
  Std.Log.info_with(message: "lazy_info_trap", fields_thunk: fn() => [Std.Log.field_static_int(key: "boom", value: 100 / zero)])
  Std.Log.warn_with(message: "lazy_warn_ok", fields_thunk: fn() => [Std.Log.field_static_int(key: "val", value: 42)])
  Std.Log.err_with(message: "lazy_err_ok", fields_thunk: fn() => [Std.Log.field_static_int(key: "val", value: 99)])
  (e_dbg, e_inf, e_wrn, e_err)
}

-- ---------------------------------------------------------------------------
-- §2. TracedDb Exports (SimSql, MemoryDb, Untraced Baseline, Error Mapping)
-- ---------------------------------------------------------------------------
pub export fn test_traced_db_sim(secret_param: Text) -> (Int, Int, Bool)
  fails { Std.Sql.SqlError, TxBodyErr }
  uses { Write }
= {
  Std.Sql.configure_sim_key(db_key: "db:traced-sim")
  let flag = Ref.new(0)
  with_layer(
    Std.Log.SimLog,
    fn() => with_layer(
      Std.Trace.SimTrace,
      fn() => with_scoped_layer(
        Layer.decorate(Std.Sql.SimSql, Std.Sql.TracedDb),
        fn() => Std.Trace.with_span_opts(
          name: "http.request",
          kind: Std.Trace.SpanKind.Server,
          links: [],
          attrs: [Std.Trace.attr_static(key: "http.route", value: "/orders")],
          body: fn() => biz_sql_setup_and_query(secret_param: secret_param, after_commit_flag: flag)?,
        )?,
      )?,
    ),
  )
}

pub export fn test_traced_db_memory(secret_param: Text) -> (Int, Int, Bool)
  fails { Std.Sql.SqlError, TxBodyErr }
  uses { Write }
= {
  let flag = Ref.new(0)
  with_layer(
    Std.Log.SimLog,
    fn() => with_layer(
      Std.Trace.SimTrace,
      fn() => with_scoped_layer(
        Layer.decorate(Std.Sql.MemoryDb, Std.Sql.TracedDb),
        fn() => Std.Trace.with_span_opts(
          name: "http.request",
          kind: Std.Trace.SpanKind.Server,
          links: [],
          attrs: [],
          body: fn() => biz_sql_setup_and_query(secret_param: secret_param, after_commit_flag: flag)?,
        )?,
      )?,
    ),
  )
}

pub export fn test_untraced_db_sim(secret_param: Text) -> (Int, Int, Bool)
  fails { Std.Sql.SqlError, TxBodyErr }
  uses { Write }
= {
  Std.Sql.configure_sim_key(db_key: "db:untraced-sim")
  let flag = Ref.new(0)
  with_layer(
    Std.Log.SimLog,
    fn() => with_layer(
      Std.Trace.SimTrace,
      fn() => with_scoped_layer(
        Std.Sql.SimSql,
        fn() => Std.Trace.with_span_opts(
          name: "http.request",
          kind: Std.Trace.SpanKind.Server,
          links: [],
          attrs: [],
          body: fn() => biz_sql_setup_and_query(secret_param: secret_param, after_commit_flag: flag)?,
        )?,
      )?,
    ),
  )
}

pub export fn test_traced_db_not_found() -> Text uses { Write } =
  with_layer(
    Std.Trace.SimTrace,
    fn() => {
      let r = try {
        with_scoped_layer(
          Layer.decorate(Std.Sql.MemoryDb, Std.Sql.TracedDb),
          fn() => Std.Trace.with_span_opts(
            name: "http.request",
            kind: Std.Trace.SpanKind.Server,
            links: [],
            attrs: [],
            body: fn() => {
              let _ = biz_sql_not_found()?
              "unexpected"
            },
          )?,
        )?
      } catch {
        Std.Sql.SqlError.NotFound => "caught_not_found",
        Std.Sql.SqlError.ReadOnlyViolation(_) | Std.Sql.SqlError.SyntaxError(_) | Std.Sql.SqlError.ConstraintViolation(_) | Std.Sql.SqlError.Decode(_) | Std.Sql.SqlError.MultipleRows(_) | Std.Sql.SqlError.TransactionError(_) | Std.Sql.SqlError.MigrationTampered(_, _) | Std.Sql.SqlError.MigrationMissing(_, _) | Std.Sql.SqlError.MigrationError(_) | Std.Sql.SqlError.DriverError(_) => "other_err",
      }
      r
    },
  )

pub export fn test_traced_db_constraint(secret_val: Text) -> Text uses { Write } =
  with_layer(
    Std.Trace.SimTrace,
    fn() => try {
      with_scoped_layer(
        Layer.decorate(Std.Sql.MemoryDb, Std.Sql.TracedDb),
        fn() => Std.Trace.with_span_opts(
          name: "http.request",
          kind: Std.Trace.SpanKind.Server,
          links: [],
          attrs: [],
          body: fn() => {
            let _ = biz_sql_constraint_error(secret_val: secret_val)?
            "unexpected"
          },
        )?,
      )?
    } catch {
      Std.Sql.SqlError.ConstraintViolation(_) => "caught_constraint",
      Std.Sql.SqlError.ReadOnlyViolation(_) | Std.Sql.SqlError.SyntaxError(_) | Std.Sql.SqlError.Decode(_) | Std.Sql.SqlError.NotFound | Std.Sql.SqlError.MultipleRows(_) | Std.Sql.SqlError.TransactionError(_) | Std.Sql.SqlError.MigrationTampered(_, _) | Std.Sql.SqlError.MigrationMissing(_, _) | Std.Sql.SqlError.MigrationError(_) | Std.Sql.SqlError.DriverError(_) => "other_err",
    },
  )

-- ---------------------------------------------------------------------------
-- §3. TracedHttp Exports (Async Decorated & Untraced)
-- ---------------------------------------------------------------------------
pub export fn test_traced_http(url: Text) -> Outcome(Std.Http.HttpResponse, Std.Http.HttpError(Never))
  uses { Async }
= with_layer(
  Std.Trace.SimTrace,
  fn() => with_layer(
    Layer.decorate(Std.Http.SimHttp, Std.Http.TracedHttp),
    fn() => Std.Trace.with_span_opts(
      name: "http.request",
      kind: Std.Trace.SpanKind.Server,
      links: [],
      attrs: [],
      body: fn() => biz_http_call(url: url).await,
    ).await,
  ),
)

pub export fn test_untraced_http(url: Text) -> Outcome(Std.Http.HttpResponse, Std.Http.HttpError(Never))
  uses { Async }
= with_layer(
  Std.Trace.SimTrace,
  fn() => with_layer(
    Std.Http.SimHttp,
    fn() => Std.Trace.with_span_opts(
      name: "http.request",
      kind: Std.Trace.SpanKind.Server,
      links: [],
      attrs: [],
      body: fn() => biz_http_call(url: url).await,
    ).await,
  ),
)

-- ---------------------------------------------------------------------------
-- §4. TracedHttpClient & traced_request Exports (Async + Safe W3C traceparent)
-- ---------------------------------------------------------------------------
pub export fn test_traced_hc_same_origin(url: Text) -> Outcome(Std.HttpClient.ClientResponse, Std.HttpClient.ClientError)
  uses { Async }
= with_layer(
  Std.Trace.SimTrace,
  fn() => with_layer(
    Layer.decorate(
      Std.HttpClient.SimHttpClient,
      Std.HttpClient.TracedHttpClient(Std.HttpClient.TracePropagation.SameOrigin("https://api.example.com")),
    ),
    fn() => Std.Trace.with_span_opts(
      name: "http.request",
      kind: Std.Trace.SpanKind.Server,
      links: [],
      attrs: [],
      body: fn() => biz_hc_call(url: url, cfg: Std.HttpClient.default_config()).await,
    ).await,
  ),
)

pub export fn test_traced_hc_allowlist(url: Text) -> Outcome(Std.HttpClient.ClientResponse, Std.HttpClient.ClientError)
  uses { Async }
= with_layer(
  Std.Trace.SimTrace,
  fn() => with_layer(
    Layer.decorate(
      Std.HttpClient.SimHttpClient,
      Std.HttpClient.TracedHttpClient(Std.HttpClient.TracePropagation.Allowlist(["https://partner.example.net"])),
    ),
    fn() => Std.Trace.with_span_opts(
      name: "http.request",
      kind: Std.Trace.SpanKind.Server,
      links: [],
      attrs: [],
      body: fn() => biz_hc_call(url: url, cfg: Std.HttpClient.default_config()).await,
    ).await,
  ),
)

pub export fn test_traced_hc_explicit_opt_out(url: Text) -> Outcome(Std.HttpClient.ClientResponse, Std.HttpClient.ClientError)
  uses { Async }
= {
  let base_cfg = Std.HttpClient.default_config()
  let disabled_cfg = Std.HttpClient.ClientConfig {
    timeout_ms: base_cfg.timeout_ms,
    max_response_bytes: base_cfg.max_response_bytes,
    allow_private_ips: base_cfg.allow_private_ips,
    allowed_hosts: base_cfg.allowed_hosts,
    max_redirects: base_cfg.max_redirects,
    trace_propagation: Std.HttpClient.TracePropagation.Disabled,
    allow_non_idempotent_retry: base_cfg.allow_non_idempotent_retry,
  }
  with_layer(
    Std.Trace.SimTrace,
    fn() => with_layer(
      Layer.decorate(
        Std.HttpClient.SimHttpClient,
        Std.HttpClient.TracedHttpClient(Std.HttpClient.TracePropagation.SameOrigin("https://api.example.com")),
      ),
      fn() => Std.Trace.with_span_opts(
        name: "http.request",
        kind: Std.Trace.SpanKind.Server,
        links: [],
        attrs: [],
        body: fn() => biz_hc_call(url: url, cfg: disabled_cfg).await,
      ).await,
    ),
  )
}

pub export fn test_traced_hc_helper(url: Text) -> Outcome(Std.HttpClient.ClientResponse, Std.HttpClient.ClientError)
  uses { Async }
= {
  let base_cfg = Std.HttpClient.default_config()
  let cfg = Std.HttpClient.ClientConfig {
    timeout_ms: base_cfg.timeout_ms,
    max_response_bytes: base_cfg.max_response_bytes,
    allow_private_ips: base_cfg.allow_private_ips,
    allowed_hosts: base_cfg.allowed_hosts,
    max_redirects: base_cfg.max_redirects,
    trace_propagation: Std.HttpClient.TracePropagation.SameOrigin("https://api.example.com"),
    allow_non_idempotent_retry: base_cfg.allow_non_idempotent_retry,
  }
  with_layer(
    Std.Trace.SimTrace,
    fn() => with_layer(
      Std.HttpClient.SimHttpClient,
      fn() => Std.Trace.with_span_opts(
        name: "http.request",
        kind: Std.Trace.SpanKind.Server,
        links: [],
        attrs: [],
        body: fn() => Std.HttpClient.traced_request(
          req: Std.HttpClient.ClientRequest {
            method: Std.HttpClient.HttpMethod.Get,
            url: url,
            headers: [],
            body: Core.Option.Option.None,
            traceparent: Core.Option.Option.None,
            config: cfg,
          },
        ).await,
      ).await,
    ),
  )
}

pub export fn test_untraced_hc(url: Text) -> Outcome(Std.HttpClient.ClientResponse, Std.HttpClient.ClientError)
  uses { Async }
= with_layer(
  Std.Trace.SimTrace,
  fn() => with_layer(
    Std.HttpClient.SimHttpClient,
    fn() => Std.Trace.with_span_opts(
      name: "http.request",
      kind: Std.Trace.SpanKind.Server,
      links: [],
      attrs: [],
      body: fn() => biz_hc_call(url: url, cfg: Std.HttpClient.default_config()).await,
    ).await,
  ),
)

-- ---------------------------------------------------------------------------
-- §5. Parameterized FilteredLog(min_level) Exports
-- ---------------------------------------------------------------------------
pub export fn test_filtered_log_warn(zero: Int) -> (Bool, Bool, Bool, Bool) =
  with_layer(
    Std.Trace.SimTrace,
    fn() => with_layer(
      Layer.decorate(Std.Log.SimLog, Std.Log.FilteredLog(Std.Log.LogLevel.Warn)),
      fn() => Std.Trace.with_span_opts(
        name: "http.request",
        kind: Std.Trace.SpanKind.Server,
        links: [],
        attrs: [],
        body: fn() => Std.Log.with_field(
          key: "svc",
          value: "billing",
          body: fn() => biz_emit_all_log_levels(zero: zero),
        ),
      ),
    ),
  )

pub export fn test_filtered_log_error(zero: Int) -> (Bool, Bool, Bool, Bool) =
  with_layer(
    Layer.decorate(Std.Log.SimLog, Std.Log.FilteredLog(Std.Log.LogLevel.Error)),
    fn() => biz_emit_all_log_levels(zero: zero),
  )

pub export fn test_filtered_log_stacked(zero: Int) -> (Bool, Bool, Bool, Bool) =
  with_layer(
    Layer.decorate(
      Layer.decorate(Std.Log.SimLog, Std.Log.FilteredLog(Std.Log.LogLevel.Info)),
      Std.Log.FilteredLog(Std.Log.LogLevel.Warn),
    ),
    fn() => biz_emit_all_log_levels(zero: zero),
  )
`,
    );

    const bRes = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "build", "--js", "--no-cache", proj, "--out", outDir]);
    check(bRes.status === 0, `§2-5 DecoratorsHarness build failed: ${bRes.stdout}\n${bRes.stderr}`);
    assert(bRes.status === 0, `Cannot run runtime checks without successful build`);

    for (const rtFile of ["_taut_bytes.mjs", "_taut_http_client.mjs"]) {
      const dst = join(outDir, rtFile);
      const src = join(STD_DIR, "runtime", rtFile);
      if (!existsSync(dst) && existsSync(src)) {
        cpSync(src, dst);
      }
    }

    const mod = await import(pathToFileURL(join(outDir, "App.DecoratorsHarness.mjs")).href);
    const svc = await import(pathToFileURL(join(outDir, "_taut_services.mjs")).href);
    const httpRt = await import(pathToFileURL(join(outDir, "_taut_http.mjs")).href);
    const hcRt = await import(pathToFileURL(join(outDir, "_taut_http_client.mjs")).href);

    // -------------------------------------------------------------------------
    // §2. TracedDb Verification (`SimSql` & `MemoryDb`, Nesting, Secret Safety, Untraced = 0)
    // -------------------------------------------------------------------------
    {
      const SQL_SECRET = "SUPER_SECRET_SQL_PARAM_999";

      // 2a. Layer.decorate(SimSql, TracedDb) inside active http.request span
      svc.resetAllSimServices({ seed: 101 });
      const rSim = mod.test_traced_db_sim(SQL_SECRET);
      check(
        rSim.ok && Number(rSim.value[0]) === 3 && Number(rSim.value[1]) === 1 && rSim.value[2] === true,
        `§2a SimSql + TracedDb business result & after_commit mismatch: ${JSON.stringify(rSim)}`,
      );
      const simSpans = svc.getSimSpans();
      const httpSpan = simSpans.find((s: any) => s.name === "http.request");
      const dbSpans = simSpans.filter((s: any) => String(s.name).startsWith("db."));
      check(httpSpan !== undefined, `§2a outer http.request span must exist`);
      check(
        dbSpans.length >= 7,
        `§2a expected >=7 nested DB spans (migrate, tx.begin, exec, all_writing, all, one, maybe_one, tx.commit), got ${dbSpans.length}: ${JSON.stringify(dbSpans.map((s: any) => [s.name, s.attrs]))}`,
      );
      if (httpSpan) {
        const allNested = dbSpans.every(
          (s: any) =>
            s.traceId === httpSpan.traceId &&
            s.parentSpanId === httpSpan.spanId &&
            s.spanId !== httpSpan.spanId &&
            s.kind === 3 &&
            s.kindName === "Client" &&
            s.attrs["db.system"] === "sqlite" &&
            typeof s.attrs["db.operation"] === "string" &&
            s.status === "Ok" &&
            s.otlpStatus.code === 1,
        );
        check(allNested, `§2a every DB span must be a nested SpanKind.Client child of http.request (not orphan root!): ${JSON.stringify(dbSpans)}`);
      }
      const opsSeen = new Set(dbSpans.map((s: any) => `${s.name}:${s.attrs["db.operation"]}`));
      for (const expectedOp of [
        "db.exec:migrate",
        "db.tx:tx.begin",
        "db.exec:exec",
        "db.query:all_writing",
        "db.query:all",
        "db.query:one",
        "db.query:maybe_one",
        "db.tx:tx.commit",
      ]) {
        check(opsSeen.has(expectedOp), `§2a missing expected DB span '${expectedOp}' in ${JSON.stringify([...opsSeen])}`);
      }
      const simJson = JSON.stringify(simSpans);
      check(!simJson.includes(SQL_SECRET), `§2a DB spans MUST NEVER leak bound SQL parameter secret!`);
      check(!simJson.includes("INSERT INTO") && !simJson.includes("SELECT id"), `§2a DB spans MUST NEVER record raw SQL text!`);
      const acLogs = svc.getSimLogs();
      check(
        acLogs.length === 1 && acLogs[0].message === "order_committed" && acLogs[0].fields.rows === 2 && acLogs[0].trace_id === httpSpan?.traceId,
        `§2a after_commit callback must retain caller Log & Trace correlation under TracedDb: ${JSON.stringify(acLogs)}`,
      );

      // 2b. Layer.decorate(MemoryDb, TracedDb) inside active http.request span
      svc.resetAllSimServices({ seed: 102 });
      const rMem = mod.test_traced_db_memory(SQL_SECRET);
      check(
        rMem.ok && Number(rMem.value[0]) === 3 && Number(rMem.value[1]) === 1,
        `§2b MemoryDb + TracedDb mismatch: ${JSON.stringify(rMem)}`,
      );
      const memSpans = svc.getSimSpans();
      const memHttp = memSpans.find((s: any) => s.name === "http.request");
      const memDb = memSpans.filter((s: any) => String(s.name).startsWith("db."));
      check(
        memHttp && memDb.length >= 7 && memDb.every((s: any) => s.traceId === memHttp.traceId && s.parentSpanId === memHttp.spanId),
        `§2b MemoryDb + TracedDb child nesting failed: ${JSON.stringify(memDb)}`,
      );

      // 2c. Without TracedDb: 0 DB spans emitted!
      svc.resetAllSimServices({ seed: 103 });
      const rUntraced = mod.test_untraced_db_sim(SQL_SECRET);
      check(
        rUntraced.ok && Number(rUntraced.value[0]) === 3 && Number(rUntraced.value[1]) === 1,
        `§2c Untraced SimSql business result mismatch: ${JSON.stringify(rUntraced)}`,
      );
      const untracedSpans = svc.getSimSpans();
      const untracedDb = untracedSpans.filter((s: any) => String(s.name).startsWith("db."));
      check(
        untracedSpans.length === 1 && untracedSpans[0].name === "http.request" && untracedDb.length === 0,
        `§2c Without TracedDb must emit 0 DB spans, got: ${JSON.stringify(untracedSpans)}`,
      );

      // 2d. SQL Error Mapping (`NotFound` & `ConstraintViolation`) with zero param leakage
      svc.resetAllSimServices({ seed: 104 });
      const rNf = mod.test_traced_db_not_found();
      check(rNf.ok && rNf.value === "caught_not_found", `§2d NotFound caught: ${JSON.stringify(rNf)}`);
      const nfQuerySpan = svc.getSimSpans().find((s: any) => s.name === "db.query" && s.attrs["db.operation"] === "one");
      check(
        nfQuerySpan &&
          nfQuerySpan.kind === 3 &&
          nfQuerySpan.otlpStatus.code === 2 &&
          String(nfQuerySpan.status).startsWith("Error(") &&
          String(nfQuerySpan.status).includes("NotFound"),
        `§2d NotFound DB span must map cleanly to Error(NotFound): ${JSON.stringify(nfQuerySpan)}`,
      );

      svc.resetAllSimServices({ seed: 105 });
      const rCon = mod.test_traced_db_constraint(SQL_SECRET);
      check(rCon.ok && rCon.value === "caught_constraint", `§2d ConstraintViolation caught: ${JSON.stringify(rCon)}`);
      const conSpans = svc.getSimSpans();
      const conErrSpan = conSpans.find((s: any) => s.name === "db.exec" && s.otlpStatus.code === 2);
      check(
        conErrSpan &&
          conErrSpan.kind === 3 &&
          String(conErrSpan.status).includes("ConstraintViolation") &&
          !JSON.stringify(conSpans).includes(SQL_SECRET),
        `§2d ConstraintViolation DB span must map to Error with 0 secret leak: ${JSON.stringify(conErrSpan)}`,
      );

      console.log(`  [§2] TracedDb (SimSql + MemoryDb, nested Client spans, error mapping, 0 secret leak, 0 untraced spans, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. TracedHttp Verification (Async, Nested Span, URL Sanitization, Error Status)
    // -------------------------------------------------------------------------
    {
      const DIRTY_URL = "https://user:SECRET_PASS_111@api.example.com:8443/v1/orders?token=SECRET_QUERY_222&foo=bar#SECRET_FRAG_333";

      // 3a. 200 OK — nested child span + strict sanitization
      httpRt.setSimHttpHandler(async () => ({
        ok: true,
        status: 200,
        headers: { "content-type": "application/json" },
        bodyText: "{\"ok\":true}",
      }));
      svc.resetAllSimServices({ seed: 201 });
      const rOk = await mod.test_traced_http(DIRTY_URL);
      check(rOk.ok && rOk.value.ok === true && Number(rOk.value.value.status) === 200, `§3a TracedHttp 200 ok: ${JSON.stringify(rOk)}`);
      const httpSpans = svc.getSimSpans();
      const outerReq = httpSpans.find((s: any) => s.name === "http.request");
      const cliSpan = httpSpans.find((s: any) => s.name === "http.client");
      check(
        outerReq &&
          cliSpan &&
          cliSpan.traceId === outerReq.traceId &&
          cliSpan.parentSpanId === outerReq.spanId &&
          cliSpan.spanId !== outerReq.spanId &&
          cliSpan.kind === 3 &&
          cliSpan.kindName === "Client" &&
          cliSpan.attrs["http.request.method"] === "GET" &&
          cliSpan.attrs["url.path"] === "/v1/orders" &&
          cliSpan.attrs["http.response.status_code"] === 200 &&
          cliSpan.status === "Ok" &&
          cliSpan.otlpStatus.code === 1,
        `§3a TracedHttp nested Client span mismatch: ${JSON.stringify(httpSpans)}`,
      );
      const httpJson = JSON.stringify(httpSpans);
      for (const forbidden of [
        "SECRET_PASS_111",
        "SECRET_QUERY_222",
        "SECRET_FRAG_333",
        "SECRET_BEARER_HEADER_999",
        "SECRET_COOKIE_VAL_888",
      ]) {
        check(!httpJson.includes(forbidden), `§3a TracedHttp span leaked forbidden secret '${forbidden}'!`);
      }

      // 3b. 404 ClientError & 503 ServerError status mapping
      httpRt.setSimHttpHandler(async () => ({ ok: true, status: 404, headers: {}, bodyText: "not found" }));
      svc.resetAllSimServices({ seed: 202 });
      const r404 = await mod.test_traced_http("https://api.example.com/v1/missing?secret=NO");
      check(r404.ok && r404.value.ok === true && Number(r404.value.value.status) === 404, `§3b 404 returned cleanly`);
      const sp404 = svc.getSimSpans().find((s: any) => s.name === "http.client");
      check(
        sp404 &&
          sp404.attrs["http.response.status_code"] === 404 &&
          sp404.otlpStatus.code === 2 &&
          String(sp404.status).includes("ClientError"),
        `§3b 404 span must map to Error(ClientError): ${JSON.stringify(sp404)}`,
      );

      httpRt.setSimHttpHandler(async () => ({ ok: true, status: 503, headers: {}, bodyText: "unavailable" }));
      svc.resetAllSimServices({ seed: 203 });
      const r503 = await mod.test_traced_http("https://api.example.com/v1/down");
      check(r503.ok && r503.value.ok === true && Number(r503.value.value.status) === 503, `§3b 503 returned cleanly`);
      const sp503 = svc.getSimSpans().find((s: any) => s.name === "http.client");
      check(
        sp503 &&
          sp503.attrs["http.response.status_code"] === 503 &&
          sp503.otlpStatus.code === 2 &&
          String(sp503.status).includes("ServerError"),
        `§3b 503 span must map to Error(ServerError): ${JSON.stringify(sp503)}`,
      );

      // 3c. Timeout & Transport error status mapping (never leaking raw transport error string)
      httpRt.setSimHttpHandler(async () => ({ ok: false, kind: "timeout", message: "SECRET_TIMEOUT_DETAIL" }));
      svc.resetAllSimServices({ seed: 204 });
      const rTo = await mod.test_traced_http("https://api.example.com/v1/slow");
      check(rTo.ok && rTo.value.ok === false && rTo.value.error._tag === 1, `§3c timeout outcome preserved: ${JSON.stringify(rTo)}`);
      const spTo = svc.getSimSpans().find((s: any) => s.name === "http.client");
      check(
        spTo &&
          spTo.otlpStatus.code === 2 &&
          String(spTo.status).includes("Timeout") &&
          !JSON.stringify(spTo).includes("SECRET_TIMEOUT_DETAIL"),
        `§3c timeout span error mapping mismatch: ${JSON.stringify(spTo)}`,
      );

      // 3d. Untraced SimHttp: 0 http.client spans
      httpRt.setSimHttpHandler(async () => ({ ok: true, status: 200, headers: {}, bodyText: "ok" }));
      svc.resetAllSimServices({ seed: 205 });
      const rUnt = await mod.test_untraced_http("https://api.example.com/v1/plain");
      check(rUnt.ok && rUnt.value.ok === true, `§3d untraced http ok`);
      const untSpans = svc.getSimSpans();
      check(
        untSpans.length === 1 && untSpans[0].name === "http.request",
        `§3d untraced SimHttp must emit 0 http.client spans, got ${JSON.stringify(untSpans)}`,
      );

      httpRt.resetSimHttp();
      console.log(`  [§3] TracedHttp (async nested Client span, URL/header sanitization, error mapping, 0 untraced spans, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. TracedHttpClient(origin_policy) & traced_request (Safe W3C traceparent)
    // -------------------------------------------------------------------------
    {
      let capturedHeaders: Record<string, string> = {};
      hcRt.setSimClientHandler(async (req: any) => {
        capturedHeaders = { ...(req.headers || {}) };
        return { ok: true, status: 200, headers: [["content-type", "text/plain"]], body: new TextEncoder().encode("ok") };
      });

      // 4a. Same-origin target -> propagates child http.client span's exact W3C traceparent!
      svc.resetAllSimServices({ seed: 301 });
      const rSame = await mod.test_traced_hc_same_origin("https://api.example.com/v2/checkout?api_key=SECRET_HC_QUERY_444");
      check(rSame.ok && rSame.value.ok === true && Number(rSame.value.value.status) === 200, `§4a same-origin ok: ${JSON.stringify(rSame)}`);
      const sameSpans = svc.getSimSpans();
      const sameOuter = sameSpans.find((s: any) => s.name === "http.request");
      const sameClient = sameSpans.find((s: any) => s.name === "http.client");
      check(
        sameOuter &&
          sameClient &&
          sameClient.traceId === sameOuter.traceId &&
          sameClient.parentSpanId === sameOuter.spanId &&
          sameClient.kind === 3 &&
          sameClient.attrs["http.request.method"] === "POST" &&
          sameClient.attrs["url.path"] === "/v2/checkout" &&
          sameClient.attrs["http.response.status_code"] === 200 &&
          sameClient.status === "Ok",
        `§4a TracedHttpClient nested span mismatch: ${JSON.stringify(sameSpans)}`,
      );
      if (sameClient) {
        const expectedTp = `00-${sameClient.traceId}-${sameClient.spanId}-01`;
        check(
          capturedHeaders.traceparent === expectedTp,
          `§4a same-origin must propagate child http.client traceparent (${expectedTp}), got '${capturedHeaders.traceparent}'`,
        );
      }
      const sameJson = JSON.stringify(sameSpans);
      for (const secret of ["SECRET_HC_QUERY_444", "SECRET_HC_AUTH_777", "SECRET_HC_COOKIE_666"]) {
        check(!sameJson.includes(secret), `§4a TracedHttpClient span leaked '${secret}'!`);
      }

      // 4b. Third-party target under SameOrigin -> emits span locally, ZERO outbound traceparent!
      capturedHeaders = {};
      svc.resetAllSimServices({ seed: 302 });
      const rThird = await mod.test_traced_hc_same_origin("https://thirdparty.evil.test/track?secret=NOPE");
      check(rThird.ok && rThird.value.ok === true, `§4b third-party ok`);
      check(
        capturedHeaders.traceparent === undefined,
        `§4b third-party MUST NOT receive traceparent header, got '${capturedHeaders.traceparent}'`,
      );
      check(
        svc.getSimSpans().some((s: any) => s.name === "http.client" && s.attrs["url.path"] === "/track"),
        `§4b third-party still emits sanitized local http.client span`,
      );

      // 4c. Allowlist policy -> propagates to allowlisted origin, blocks unlisted origin
      capturedHeaders = {};
      svc.resetAllSimServices({ seed: 303 });
      const rAllow = await mod.test_traced_hc_allowlist("https://partner.example.net/hook");
      check(rAllow.ok && rAllow.value.ok === true, `§4c allowlist match ok`);
      const allowCli = svc.getSimSpans().find((s: any) => s.name === "http.client");
      check(
        allowCli && capturedHeaders.traceparent === `00-${allowCli.traceId}-${allowCli.spanId}-01`,
        `§4c allowlisted origin must receive child traceparent, got '${capturedHeaders.traceparent}'`,
      );

      capturedHeaders = {};
      svc.resetAllSimServices({ seed: 304 });
      const rUnlisted = await mod.test_traced_hc_allowlist("https://unlisted.example.org/hook");
      check(rUnlisted.ok && rUnlisted.value.ok === true, `§4c unlisted ok`);
      check(
        capturedHeaders.traceparent === undefined,
        `§4c unlisted origin must NOT receive traceparent, got '${capturedHeaders.traceparent}'`,
      );

      // 4d. Explicit per-request TracePropagation.Disabled opt-out honored even under SameOrigin decorator
      capturedHeaders = {};
      svc.resetAllSimServices({ seed: 305 });
      const rOptOut = await mod.test_traced_hc_explicit_opt_out("https://api.example.com/v2/private");
      check(rOptOut.ok && rOptOut.value.ok === true, `§4d explicit opt-out ok`);
      check(
        capturedHeaders.traceparent === undefined,
        `§4d explicit per-request Disabled opt-out MUST NOT send traceparent, got '${capturedHeaders.traceparent}'`,
      );

      // 4e. SSRF block & 502 status error mapping
      svc.resetAllSimServices({ seed: 306 });
      const rSsrf = await mod.test_traced_hc_same_origin("http://169.254.169.254/latest/meta-data");
      check(
        rSsrf.ok && rSsrf.value.ok === false && rSsrf.value.error._tag === 0 && String(rSsrf.value.error._0).includes("169.254.169.254"),
        `§4e SSRF blocked: ${JSON.stringify(rSsrf)}`,
      );
      const ssrfSpan = svc.getSimSpans().find((s: any) => s.name === "http.client");
      check(
        ssrfSpan && ssrfSpan.otlpStatus.code === 2 && String(ssrfSpan.status).includes("SsrfBlocked"),
        `§4e SSRF span must map to Error(SsrfBlocked): ${JSON.stringify(ssrfSpan)}`,
      );

      // 4f. Explicit `Std.HttpClient.traced_request` helper
      capturedHeaders = {};
      svc.resetAllSimServices({ seed: 307 });
      const rHelper = await mod.test_traced_hc_helper("https://api.example.com/v2/helper?k=SECRET_H");
      check(rHelper.ok && rHelper.value.ok === true, `§4f traced_request helper ok`);
      const helperSpans = svc.getSimSpans();
      const hOuter = helperSpans.find((s: any) => s.name === "http.request");
      const hCli = helperSpans.find((s: any) => s.name === "http.client");
      check(
        hOuter &&
          hCli &&
          hCli.traceId === hOuter.traceId &&
          hCli.parentSpanId === hOuter.spanId &&
          hCli.attrs["url.path"] === "/v2/helper" &&
          capturedHeaders.traceparent === `00-${hCli.traceId}-${hCli.spanId}-01` &&
          !JSON.stringify(helperSpans).includes("SECRET_H"),
        `§4f traced_request helper span/propagation mismatch: ${JSON.stringify(helperSpans)} hdr=${capturedHeaders.traceparent}`,
      );

      // 4g. Untraced SimHttpClient -> 0 http.client spans
      svc.resetAllSimServices({ seed: 308 });
      const rUntHc = await mod.test_untraced_hc("https://api.example.com/v2/plain");
      check(rUntHc.ok && rUntHc.value.ok === true, `§4g untraced SimHttpClient ok`);
      check(
        svc.getSimSpans().length === 1 && svc.getSimSpans()[0].name === "http.request",
        `§4g untraced SimHttpClient must emit 0 http.client spans`,
      );

      hcRt.resetSimClient();
      console.log(`  [§4] TracedHttpClient(origin_policy) & traced_request (W3C traceparent, SSRF, sanitization, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §5. Parameterized FilteredLog(min_level: LogLevel) Verification
    // -------------------------------------------------------------------------
    {
      // 5a. FilteredLog(LogLevel.Warn) over SimLog (base SimLog at Debug so ONLY FilteredLog filters!)
      svc.resetAllSimServices({ seed: 401, logMinLevel: "debug" });
      const rWarn = mod.test_filtered_log_warn(0);
      check(
        rWarn.ok &&
          rWarn.value[0] === false &&
          rWarn.value[1] === false &&
          rWarn.value[2] === true &&
          rWarn.value[3] === true,
        `§5a FilteredLog(Warn) enabled() must be (false, false, true, true), got ${JSON.stringify(rWarn)}`,
      );
      const warnLogs = svc.getSimLogs();
      const warnSpans = svc.getSimSpans();
      const reqSpan = warnSpans.find((s: any) => s.name === "http.request");
      const warnMsgs = warnLogs.map((l: any) => `${l.level}:${l.message}`);
      check(
        JSON.stringify(warnMsgs) ===
          JSON.stringify([
            "warn:msg_warn",
            "error:msg_err",
            "warn:emit_warn",
            "error:emit_err",
            "warn:lazy_warn_ok",
            "error:lazy_err_ok",
          ]),
        `§5a FilteredLog(Warn) must drop Debug/Info (incl. trapping lazy thunks!) and forward Warn/Error: got ${JSON.stringify(warnMsgs)}`,
      );
      check(
        reqSpan &&
          warnLogs.every(
            (l: any) =>
              l.fields.svc === "billing" &&
              l.trace_id === reqSpan.traceId &&
              l.span_id === reqSpan.spanId,
          ),
        `§5a FilteredLog(Warn) preserves with_field & active Trace correlation on forwarded logs: ${JSON.stringify(warnLogs)}`,
      );
      const lazyWarn = warnLogs.find((l: any) => l.message === "lazy_warn_ok");
      const lazyErr = warnLogs.find((l: any) => l.message === "lazy_err_ok");
      check(
        lazyWarn?.fields?.val === 42 && lazyErr?.fields?.val === 99,
        `§5a warn_with/err_with evaluated fields cleanly under FilteredLog(Warn)`,
      );

      // 5b. FilteredLog(LogLevel.Error) over SimLog
      svc.resetAllSimServices({ seed: 402, logMinLevel: "debug" });
      const rErr = mod.test_filtered_log_error(0);
      check(
        rErr.ok &&
          rErr.value[0] === false &&
          rErr.value[1] === false &&
          rErr.value[2] === false &&
          rErr.value[3] === true,
        `§5b FilteredLog(Error) enabled() must be (false, false, false, true), got ${JSON.stringify(rErr)}`,
      );
      const errMsgs = svc.getSimLogs().map((l: any) => `${l.level}:${l.message}`);
      check(
        JSON.stringify(errMsgs) === JSON.stringify(["error:msg_err", "error:emit_err", "error:lazy_err_ok"]),
        `§5b FilteredLog(Error) must forward ONLY Error records, got ${JSON.stringify(errMsgs)}`,
      );

      // 5c. Double-stacked FilteredLog(Info) -> FilteredLog(Warn)
      svc.resetAllSimServices({ seed: 403, logMinLevel: "debug" });
      const rStack = mod.test_filtered_log_stacked(0);
      check(
        rStack.ok && rStack.value[0] === false && rStack.value[1] === false && rStack.value[2] === true && rStack.value[3] === true,
        `§5c stacked FilteredLog(Info) + FilteredLog(Warn) enabled() mismatch: ${JSON.stringify(rStack)}`,
      );
      const stackMsgs = svc.getSimLogs().map((l: any) => `${l.level}:${l.message}`);
      check(
        JSON.stringify(stackMsgs) ===
          JSON.stringify([
            "warn:msg_warn",
            "error:msg_err",
            "warn:emit_warn",
            "error:emit_err",
            "warn:lazy_warn_ok",
            "error:lazy_err_ok",
          ]),
        `§5c stacked FilteredLog must forward Warn/Error only, got ${JSON.stringify(stackMsgs)}`,
      );

      console.log(`  [§5] FilteredLog(min_level) (Warn/Error gating, 0-alloc skipped thunks, with_field + Trace correlation, ${engine}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\n=== RFC-0002 Stage 1b Traced Decorators Suite (${engine}): ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
