/**
 * Taut RFC-0002 Stage 1b/2 — Tier-1 Telemetry Completion Suite
 * (`Std.Log`, `Std.Trace`, `Std.Metrics`, `_taut_services.mjs`, `taut-otel`, `taut-prom`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_s1b_telemetry_tier1.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_rfc2_s1b_telemetry_tier1.ts --bin <path-to-tautc>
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
  console.log(`=== RFC-0002 Stage 1b/2 Tier-1 Telemetry Suite (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  const baseTmp = mkTmp("taut_s1b_tel_base_");
  const liveStd = createLiveUpdatedStd(baseTmp);

  try {
    // -------------------------------------------------------------------------
    // §0. Formatter Check (`tautc fmt --check`) & Host Layer Compatibility
    // -------------------------------------------------------------------------
    {
      for (const rel of ["Std/Log.tt", "Std/Trace.tt", "Std/Metrics.tt"]) {
        const abs = join(STD_DIR, rel);
        const fmtRes = runBin(bin, ["fmt", "--check", abs]);
        check(fmtRes.status === 0, `§0 tautc fmt --check failed on ${rel}: ${fmtRes.stdout}\n${fmtRes.stderr}`);
      }

      // Verify both Std.Host.Client & Std.Host.Server compile cleanly against updated Std.{Log,Trace,Metrics}
      const clientCheckProj = mkTmp("taut_s1b_tel_client_");
      writeProjFile(
        clientCheckProj,
        "src/App/ClientCompat.tt",
        `module App.ClientCompat
level L1
realm client

import Std.Log
import Std.Trace
import Std.Metrics
import Std.Host.Client

pub export fn client_smoke() -> Bool uses { Host } =
  with_layer(Std.Host.Client.LiveLog, fn() => {
    with_layer(Std.Host.Client.LiveTrace, fn() => {
      with_layer(Std.Host.Client.LiveMetrics, fn() => {
        Std.Log.with_field(key: "surface", value: "web", body: fn() => {
          Std.Trace.with_span_opts(
            name: "ui.click",
            kind: Std.Trace.SpanKind.Client,
            links: [],
            attrs: [Std.Trace.attr_static(key: "btn", value: "buy")],
            body: fn() => {
              Std.Metrics.counter_inc_static(
                name: "ui_clicks",
                delta: 1,
                labels: [Std.Metrics.static_label(key: "btn", value: "buy")],
              )
              Std.Log.enabled(level: Std.Log.LogLevel.Info)
            },
          )
        })
      })
    })
  })
`,
      );
      const clientChk = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", "--json", clientCheckProj]);
      check(clientChk.status === 0, `§0 client realm + Std.Host.Client compat failed: ${clientChk.stdout}\n${clientChk.stderr}`);
      console.log(`  [§0] fmt --check & Std.Host.{Client,Server} compatibility (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §1. Compile-Time Soundness Negatives (Effectful/Fallible Thunks, Dynamic
    //     Metric Labels, Dynamic StaticText Log Keys, Secret Prevention)
    // -------------------------------------------------------------------------
    {
      const negCases: Array<[string, string]> = [
        [
          "log_debug_with_effectful_cap_thunk",
          `module App.NegLogEff
level L1
realm server
import Std.Log
import Std.Clock
pub fn bad() -> Unit uses { Std.Log.Log, Std.Clock.Clock } =
  Std.Log.debug_with(message: "bad", fields_thunk: fn() => {
    let _ = Std.Clock.Clock.now()
    []
  })
`,
        ],
        [
          "log_debug_with_log_effect_thunk",
          `module App.NegLogSelfEff
level L1
realm server
import Std.Log
pub fn bad() -> Unit uses { Std.Log.Log } =
  Std.Log.debug_with(message: "bad", fields_thunk: fn() => {
    Std.Log.Log.info(message: "nested", fields: [])
    []
  })
`,
        ],
        [
          "log_debug_with_fallible_thunk",
          `module App.NegLogFail
level L1
realm server
import Std.Log
pub error ThunkErr =
  | Nope
pub fn bad() -> Unit uses { Std.Log.Log } fails ThunkErr =
  Std.Log.debug_with(message: "bad", fields_thunk: fn() => {
    fail ThunkErr.Nope
  })
`,
        ],
        [
          "log_field_static_runtime_key",
          `module App.NegLogKey
level L1
realm server
import Std.Log
pub fn bad(dyn_key: Text) -> Std.Log.LogField =
  Std.Log.field_static(key: dyn_key, value: "v")
`,
        ],
        [
          "log_with_field_runtime_key",
          `module App.NegLogWithFieldKey
level L1
realm server
import Std.Log
pub fn bad(dyn_key: Text) -> Unit uses { Std.Log.Log } =
  Std.Log.with_field(key: dyn_key, value: "v", body: fn() => ())
`,
        ],
        [
          "metrics_static_label_runtime_user_id",
          `module App.NegMetricUserId
level L1
realm server
import Std.Metrics
pub fn bad(user_id: Text) -> Unit uses { Std.Metrics.Metrics } =
  Std.Metrics.counter_inc_static(
    name: "requests",
    delta: 1,
    labels: [Std.Metrics.static_label(key: "user_id", value: user_id)],
  )
`,
        ],
        [
          "metrics_static_struct_runtime_user_id",
          `module App.NegMetricStructUserId
level L1
realm server
import Std.Metrics
pub fn bad(user_id: Text) -> Std.Metrics.StaticLabel =
  Std.Metrics.StaticLabel { key: "user_id", value: user_id }
`,
        ],
        [
          "metrics_dynamic_label_runtime_key",
          `module App.NegMetricDynKey
level L1
realm server
import Std.Metrics
pub fn bad(dyn_key: Text, v: Text) -> Std.Metrics.MetricLabel =
  Std.Metrics.dynamic_label(key: dyn_key, value: v)
`,
        ],
        [
          "metrics_dynamic_label_secret_value",
          `module App.NegMetricDynSecret
level L1
realm server
import Std.Metrics
pub fn bad(tok: Secret(Text)) -> Std.Metrics.MetricLabel =
  Std.Metrics.dynamic_label(key: "tok", value: tok)
`,
        ],
        [
          "trace_attr_static_runtime_key",
          `module App.NegTraceKey
level L1
realm server
import Std.Trace
pub fn bad(dyn_key: Text) -> Std.Trace.TraceAttr =
  Std.Trace.attr_static(key: dyn_key, value: "v")
`,
        ],
        [
          "raw_logfield_runtime_key",
          `module App.NegRawLogFieldKey
level L1
realm server
import Std.Log
pub fn bad(dyn_key: Text) -> Std.Log.LogField =
  Std.Log.LogField.Str(dyn_key, "v")
`,
        ],
        [
          "raw_traceattr_runtime_key",
          `module App.NegRawTraceAttrKey
level L1
realm server
import Std.Trace
pub fn bad(dyn_key: Text) -> Std.Trace.TraceAttr =
  Std.Trace.TraceAttr.Str(dyn_key, "v")
`,
        ],
        [
          "raw_metriclabel_runtime_key",
          `module App.NegRawMetricLabelKey
level L1
realm server
import Std.Metrics
pub fn bad(dyn_key: Text) -> Std.Metrics.MetricLabel =
  Std.Metrics.MetricLabel { key: dyn_key, value: "v" }
`,
        ],
      ];

      for (const [label, src] of negCases) {
        const negProj = mkTmp(`taut_s1b_neg_${label}_`);
        const modMatch = src.match(/^module App\.(\w+)/m);
        writeProjFile(negProj, `src/App/${modMatch![1]}.tt`, src);
        const r = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", "--json", negProj]);
        check(r.status !== 0, `§1 compile-time negative '${label}' MUST be rejected! stdout=${r.stdout}`);
      }
      console.log(`  [§1] All ${negCases.length} compile-time soundness negatives rejected (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. Build Comprehensive Tier-1 Runtime Harness (Sync, Async, Live, Sim)
    // -------------------------------------------------------------------------
    const proj = mkTmp("taut_s1b_tel_full_");
    const outDir = join(proj, "out");

    writeProjFile(
      proj,
      "src/App/TelemetryTier1.tt",
      `module App.TelemetryTier1
level L1
realm server

import Core.Option
import Core.Text
import Core.Time
import Std.Clock
import Std.Log
import Std.Trace
import Std.Metrics
import Std.Host.Server

pub error AppErr =
  | ValidationBad(Secret(Text))
  | UpstreamDown(Secret(Text))
  | NotFound

-- 1. Std.Log: nested sync with_fields + with_field + trace correlation + clean pop on fail/defect
pub export fn log_nested_sync_and_trace() -> Text =
  with_layer(Std.Log.SimLog, fn() => {
    with_layer(Std.Trace.SimTrace, fn() => {
      Std.Log.Log.info(message: "outside_all", fields: [Std.Log.field_static(key: "phase", value: "pre")])
      let tp_inside = Std.Trace.with_span_opts(
        name: "req.outer",
        kind: Std.Trace.SpanKind.Server,
        links: [],
        attrs: [Std.Trace.attr_static(key: "route", value: "/orders")],
        body: fn() => {
          Std.Log.with_fields(
            fields: [
              Std.Log.field_static(key: "service", value: "orders"),
              Std.Log.field_static(key: "env", value: "prod"),
              Std.Log.field_static(key: "authorization", value: "Bearer SUPER_SECRET_HDR"),
            ],
            body: fn() => {
              Std.Log.with_field(
                key: "env",
                value: "canary",
                body: fn() => {
                  Std.Log.Log.info(
                    message: "inside_nested",
                    fields: [
                      Std.Log.field_static_int(key: "attempt", value: 2),
                      Std.Log.field_static(key: "trace_id", value: "spoofed_trace_id"),
                    ],
                  )
                  match Std.Trace.current_context() {
                    None => "none",
                    Some(c) => Std.Trace.format_traceparent(ctx: c),
                  }
                },
              )
            },
          )
        },
      )
      Std.Log.Log.info(message: "after_all", fields: [Std.Log.field_static(key: "phase", value: "post")])
      tp_inside
    })
  })

-- Log.with_fields clean pop on Fail
pub export fn log_with_fields_fail_pop() -> Text =
  with_layer(Std.Log.SimLog, fn() => {
    let _ = try {
      Std.Log.with_field(
        key: "ephemeral",
        value: "should_not_leak",
        body: fn() => {
          Std.Log.Log.warn(message: "about_to_fail", fields: [])
          fail AppErr.NotFound
        },
      )
    } catch {
      AppErr.NotFound => 0,
      AppErr.ValidationBad(_) => 0,
      AppErr.UpstreamDown(_) => 0,
    }
    Std.Log.Log.info(message: "after_fail", fields: [])
    "recovered"
  })

-- Log.with_fields concurrent async fibers via Scope.spawn (zero cross-fiber contamination!)
pub export fn log_with_fields_async_spawn() -> (Int, Int) uses { Async } =
  with_layer(Std.Log.SimLog, fn() => {
    with_scope(fn(s) => {
      let f1 = Scope.spawn(s, fn() => {
        Std.Log.with_field(key: "fiber", value: "alpha", body: fn() => {
          Scope.sleep(10).await
          Std.Log.with_field(key: "step", value: "a2", body: fn() => {
            Scope.sleep(5).await
            Std.Log.Log.info(message: "fiber_log", fields: [Std.Log.field_static_int(key: "id", value: 1)])
            1
          }).await
        }).await
      })
      let f2 = Scope.spawn(s, fn() => {
        Std.Log.with_field(key: "fiber", value: "beta", body: fn() => {
          Scope.sleep(3).await
          Std.Log.Log.info(message: "fiber_log", fields: [Std.Log.field_static_int(key: "id", value: 2)])
          Scope.sleep(12).await
          Std.Log.Log.info(message: "fiber_log_2", fields: [Std.Log.field_static_int(key: "id", value: 22)])
          2
        }).await
      })
      let r1 = Task.join(f1).await
      let r2 = Task.join(f2).await
      (r1, r2)
    }).await
  })

-- 2. Std.Log.debug_with / info_with: gating & pure runtime defect containment!
pub export fn log_debug_with_normal(n: Int) -> Int =
  with_layer(Std.Log.SimLog, fn() => {
    Std.Log.debug_with(message: "lazy_debug", fields_thunk: fn() => [
      Std.Log.field_static_int(key: "computed", value: n * 2),
      Std.Log.field_static_bool(key: "ok", value: true),
    ])
    Std.Log.info_with(message: "lazy_info", fields_thunk: fn() => [
      Std.Log.field_static_float(key: "ratio", value: 0.75),
    ])
    n + 1
  })

-- When min_level = Info, a trapping debug thunk MUST NOT be invoked (0 allocations, no defect field)!
-- When min_level = Debug, the trapping thunk IS invoked, caught cleanly, and records taut.log.thunk_defect!
pub export fn log_debug_with_trapping_thunk(divisor: Int) -> Text =
  with_layer(Std.Log.SimLog, fn() => {
    Std.Log.debug_with(message: "risky_debug", fields_thunk: fn() => {
      let q = 100 / divisor
      [Std.Log.field_static_int(key: "q", value: q)]
    })
    "BUSINESS_OK"
  })

-- 3. Std.Trace: SpanKind, SpanLink, 4-Way Outcome Mapping (Succeeded, Failed, Interrupted, Defected)
pub export fn trace_kinds_and_links() -> (Text, Text) =
  with_layer(Std.Trace.SimTrace, fn() => {
    let prod_ctx = Std.Trace.with_span_opts(
      name: "queue.publish",
      kind: Std.Trace.SpanKind.Producer,
      links: [],
      attrs: [Std.Trace.attr_static(key: "topic", value: "orders")],
      body: fn() => match Std.Trace.current_context() {
        None => Std.Trace.SpanContext { trace_id: "", span_id: "", trace_flags: 0 },
        Some(c) => c,
      },
    )
    let link = Std.Trace.span_link_from_context(ctx: prod_ctx)
    let cons_tp = Std.Trace.with_span_opts(
      name: "queue.consume",
      kind: Std.Trace.SpanKind.Consumer,
      links: [link],
      attrs: [Std.Trace.attr_static_bool(key: "dedup", value: true)],
      body: fn() => match Std.Trace.current_context() {
        None => "none",
        Some(c) => Std.Trace.format_traceparent(ctx: c),
      },
    )
    (Std.Trace.format_traceparent(ctx: prod_ctx), cons_tp)
  })

pub export fn trace_failed_client_secret() -> Text =
  with_layer(Std.Trace.SimTrace, fn() => {
    let sec = Secret.wrap("TOP_SECRET_CANARY_888")
    try {
      let _ = Std.Trace.with_span_opts(
        name: "http.client.charge",
        kind: Std.Trace.SpanKind.Client,
        links: [],
        attrs: [Std.Trace.attr_static(key: "peer", value: "stripe")],
        body: fn() => fail AppErr.UpstreamDown(sec),
      )?
      "ok"
    } catch {
      AppErr.UpstreamDown(_) => "caught_upstream",
      AppErr.ValidationBad(_) => "caught_val",
      AppErr.NotFound => "caught_nf",
    }
  })

pub export fn trace_failed_server_4xx() -> Text =
  with_layer(Std.Trace.SimTrace, fn() => {
    let sec = Secret.wrap("TOP_SECRET_CANARY_888")
    try {
      let _ = Std.Trace.with_span_opts(
        name: "http.server.400",
        kind: Std.Trace.SpanKind.Server,
        links: [],
        attrs: [Std.Trace.attr_static(key: "route", value: "/pay")],
        body: fn() => {
          Std.Trace.set_attr(attr: Std.Trace.attr_static_int(key: "http.response.status_code", value: 400))
          fail AppErr.ValidationBad(sec)
        },
      )?
      "ok"
    } catch {
      AppErr.ValidationBad(_) => "caught_val",
      AppErr.UpstreamDown(_) => "caught_upstream",
      AppErr.NotFound => "caught_nf",
    }
  })

pub export fn trace_failed_server_5xx() -> Text =
  with_layer(Std.Trace.SimTrace, fn() => {
    let sec = Secret.wrap("TOP_SECRET_CANARY_888")
    try {
      let _ = Std.Trace.with_span_opts(
        name: "http.server.503",
        kind: Std.Trace.SpanKind.Server,
        links: [],
        attrs: [Std.Trace.attr_static_int(key: "http.response.status_code", value: 503)],
        body: fn() => fail AppErr.UpstreamDown(sec),
      )?
      "ok"
    } catch {
      AppErr.UpstreamDown(_) => "caught_upstream",
      AppErr.ValidationBad(_) => "caught_val",
      AppErr.NotFound => "caught_nf",
    }
  })

pub export fn trace_failed_internal() -> Text =
  with_layer(Std.Trace.SimTrace, fn() => {
    try {
      let _ = Std.Trace.with_span_opts(
        name: "internal.lookup",
        kind: Std.Trace.SpanKind.Internal,
        links: [],
        attrs: [],
        body: fn() => fail AppErr.NotFound,
      )?
      "ok"
    } catch {
      AppErr.NotFound => "caught_nf",
      AppErr.ValidationBad(_) => "caught_val",
      AppErr.UpstreamDown(_) => "caught_upstream",
    }
  })

pub fn trace_interrupted_caller_job() -> Int uses { Async } =
  with_layer(Std.Trace.SimTrace, fn() => {
    Std.Trace.with_span_opts(
      name: "job.cancelled",
      kind: Std.Trace.SpanKind.Internal,
      links: [],
      attrs: [],
      body: fn() => {
        Scope.sleep(500).await
        1
      },
    ).await
  })

pub export fn trace_interrupted_deadline() -> Int uses { Async } =
  with_layer(Std.Trace.SimTrace, fn() => {
    Scope.timeout(15, fn() => {
      Std.Trace.with_span_opts(
        name: "job.timed_out",
        kind: Std.Trace.SpanKind.Client,
        links: [],
        attrs: [],
        body: fn() => {
          Scope.sleep(500).await
          1
        },
      ).await
    }).await
  })

pub export fn trace_defected(zero: Int) -> Int =
  with_layer(Std.Trace.SimTrace, fn() => {
    Std.Trace.with_span_opts(
      name: "op.defected",
      kind: Std.Trace.SpanKind.Server,
      links: [],
      attrs: [],
      body: fn() => 10 / zero,
    )
  })

-- 4. Std.Trace.without_tracing suppression + clean restoration on return & Fail
pub export fn trace_without_tracing_scenario() -> (Bool, Bool, Bool) =
  with_layer(Std.Trace.SimTrace, fn() => {
    with_layer(Std.Log.SimLog, fn() => {
      Std.Trace.with_span_opts(
        name: "outer.visible",
        kind: Std.Trace.SpanKind.Server,
        links: [],
        attrs: [],
        body: fn() => {
          let before_has = match Std.Trace.current_context() {
            None => false,
            Some(_) => true,
          }
          let during_has = Std.Trace.without_tracing(body: fn() => {
            Std.Log.Log.info(message: "suppressed_log", fields: [])
            Std.Trace.with_span_opts(
              name: "exporter.hidden",
              kind: Std.Trace.SpanKind.Client,
              links: [],
              attrs: [],
              body: fn() => match Std.Trace.current_context() {
                None => false,
                Some(_) => true,
              },
            )
          })
          -- Verify suppression also restores cleanly when body fails!
          let _ = try {
            Std.Trace.without_tracing(body: fn() => {
              let _ = Std.Trace.with_span(name: "hidden.fail", attrs: [], body: fn() => 1)
              fail AppErr.NotFound
            })
          } catch {
            AppErr.NotFound => 0,
            AppErr.ValidationBad(_) => 0,
            AppErr.UpstreamDown(_) => 0,
          }
          let after_has = Std.Trace.with_span(name: "after.visible", attrs: [], body: fn() => match Std.Trace.current_context() {
            None => false,
            Some(_) => true,
          })
          (before_has, during_has, after_has)
        },
      )
    })
  })

-- Concurrent async overlapping spans log correlation (Astra P1-CrossFiberLogs):
-- Fiber A and Fiber B overlap in time with distinct trace_ids; each fiber's logs
-- MUST receive ONLY its own trace_id/span_id (zero cross-fiber contamination!).
pub export fn trace_cross_fiber_overlapping_logs() -> (Int, Int) uses { Async } =
  with_layer(Std.Trace.SimTrace, fn() => {
    with_layer(Std.Log.SimLog, fn() => {
      with_scope(fn(s) => {
        let fa = Scope.spawn(s, fn() => {
          Std.Trace.with_span(name: "span_A", attrs: [], body: fn() => {
            Scope.sleep(10).await
            Std.Log.Log.info(message: "from_A", fields: [])
            1
          }).await
        })
        let fb = Scope.spawn(s, fn() => {
          Std.Trace.with_span(name: "span_B", attrs: [], body: fn() => {
            Scope.sleep(25).await
            Std.Log.Log.info(message: "from_B", fields: [])
            2
          }).await
        })
        (Task.join(fa).await, Task.join(fb).await)
      }).await
    })
  })

-- Concurrent async Scope.spawn isolation: Fiber A sleeps inside without_tracing
-- while sibling Fiber B records sibling.visible concurrently (zero global clobber!)
pub export fn trace_without_tracing_concurrent_fibers() -> (Int, Int, Bool, Bool) uses { Async } =
  with_layer(Std.Trace.SimTrace, fn() => {
    with_scope(fn(s) => {
      let fiber_a = Scope.spawn(s, fn() => {
        Std.Trace.without_tracing(body: fn() => {
          Scope.sleep(20).await
          Std.Trace.with_span(name: "exporter.hidden", attrs: [], body: fn() => {
            let has_ctx = match Std.Trace.current_context() {
              None => false,
              Some(_) => true,
            }
            (1, has_ctx)
          })
        }).await
      })
      let fiber_b = Scope.spawn(s, fn() => {
        Scope.sleep(5).await
        Std.Trace.with_span_opts(
          name: "sibling.visible",
          kind: Std.Trace.SpanKind.Server,
          links: [],
          attrs: [Std.Trace.attr_static(key: "fiber", value: "sibling")],
          body: fn() => {
            let has_ctx = match Std.Trace.current_context() {
              None => false,
              Some(_) => true,
            }
            (2, has_ctx)
          },
        )
      })
      let ra = Task.join(fiber_a).await
      let rb = Task.join(fiber_b).await
      (ra.0, rb.0, ra.1, rb.1)
    }).await
  })

pub export fn trace_parse_tp_valid(raw: Text) -> Bool =
  match Std.Trace.parse_traceparent(raw: raw) {
    None => false,
    Some(c) => Std.Trace.format_traceparent(ctx: c) == raw,
  }

-- 5. LiveTrace + LiveLog routed to pluggable OTel / custom sinks
pub export fn live_otel_pipeline_op() -> Int uses { Host } =
  with_layer(Std.Host.Server.LiveLog, fn() => {
    with_layer(Std.Host.Server.LiveTrace, fn() => {
      Std.Trace.with_span_opts(
        name: "live.checkout",
        kind: Std.Trace.SpanKind.Server,
        links: [],
        attrs: [Std.Trace.attr_static(key: "region", value: "us-east")],
        body: fn() => {
          Std.Log.with_field(key: "tenant", value: "acme", body: fn() => {
            Std.Log.Log.info(message: "live_order_ok", fields: [Std.Log.field_static_int(key: "items", value: 3)])
            77
          })
        },
      )
    })
  })

-- 6. Std.Metrics: StaticLabel, dynamic_label cardinality cap, and Metrics.snapshot()
pub export fn metrics_static_and_snapshot() -> Std.Metrics.MetricsSnapshot =
  with_layer(Std.Metrics.SimMetrics, fn() => {
    Std.Metrics.counter_inc_static(
      name: "http_requests_total",
      delta: 3,
      labels: [
        Std.Metrics.static_label(key: "method", value: "GET"),
        Std.Metrics.static_label(key: "status", value: "200"),
      ],
    )
    Std.Metrics.gauge_set_static(
      name: "worker_queue_depth",
      value: 14.0,
      labels: [Std.Metrics.static_label(key: "pool", value: "jobs")],
    )
    Std.Metrics.histogram_observe_static(
      name: "http_duration_ms",
      value: 4.0,
      labels: [Std.Metrics.static_label(key: "route", value: "/api")],
    )
    Std.Metrics.histogram_observe_static(
      name: "http_duration_ms",
      value: 42.0,
      labels: [Std.Metrics.static_label(key: "route", value: "/api")],
    )
    Std.Metrics.histogram_observe_static(
      name: "http_duration_ms",
      value: 300.0,
      labels: [Std.Metrics.static_label(key: "route", value: "/api")],
    )
    Std.Metrics.snapshot()
  })

pub export fn metrics_dynamic_escape_hatch(uid: Text) -> Std.Metrics.MetricStats =
  with_layer(Std.Metrics.SimMetrics, fn() => {
    Std.Metrics.Metrics.counter_inc(
      name: "tenant_hits",
      delta: 1,
      labels: [Std.Metrics.dynamic_label(key: "user_id", value: uid)],
    )
    Std.Metrics.stats()
  })

-- Log.with_fields clean pop on Defect (pure runtime trap 10 / 0)
pub export fn log_with_fields_defect(zero: Int) -> Int =
  with_layer(Std.Log.SimLog, fn() => {
    Std.Log.with_field(
      key: "defect_field",
      value: "must_pop",
      body: fn() => {
        Std.Log.Log.warn(message: "before_defect", fields: [])
        10 / zero
      },
    )
  })

pub export fn log_after_defect_probe() -> Unit =
  with_layer(Std.Log.SimLog, fn() => {
    Std.Log.Log.info(message: "after_defect_probe", fields: [])
  })

-- Log.debug_with inside Log.with_fields + Trace.with_span_opts (combined correlation!)
pub export fn log_debug_with_in_fields_and_span() -> Unit =
  with_layer(Std.Log.SimLog, fn() => {
    with_layer(Std.Trace.SimTrace, fn() => {
      Std.Trace.with_span_opts(
        name: "combo.span",
        kind: Std.Trace.SpanKind.Internal,
        links: [],
        attrs: [],
        body: fn() => {
          Std.Log.with_field(key: "req", value: "r-99", body: fn() => {
            Std.Log.debug_with(message: "combo_dbg", fields_thunk: fn() => [
              Std.Log.field_static_int(key: "k", value: 7),
            ])
          })
        },
      )
    })
  })

-- LiveMetrics snapshot test (isolated from SimMetrics)
pub export fn live_metrics_static_and_snapshot() -> Std.Metrics.MetricsSnapshot uses { Host } =
  with_layer(Std.Host.Server.LiveMetrics, fn() => {
    Std.Metrics.counter_inc_static(
      name: "live_reqs_total",
      delta: 5,
      labels: [Std.Metrics.static_label(key: "env", value: "prod")],
    )
    Std.Metrics.histogram_observe_static(
      name: "live_lat_ms",
      value: 15.0,
      labels: [Std.Metrics.static_label(key: "op", value: "pay")],
    )
    Std.Metrics.snapshot()
  })

-- Opus P2: Nested LiveLog / SimLog layer installed INSIDE an active span must still stamp active trace/span IDs
fn nested_cur_tid() -> Text uses { Std.Trace.Trace } =
  match Std.Trace.current_context() {
    Core.Option.Option.Some(c) => c.trace_id,
    Core.Option.Option.None => "none",
  }

fn nested_emit_tag(tag: Text) -> Unit uses { Std.Trace.Trace, Std.Log.Log } =
  Std.Log.Log.info(
    message: "nested_log_probe",
    fields: [
      Std.Log.field_static(key: "tag", value: tag),
      Std.Log.field_static(key: "true_trace", value: nested_cur_tid()),
    ],
  )

pub export fn log_layer_inside_span_async() -> Int uses { Async, Host } =
  with_layer(
    Std.Host.Server.LiveTrace,
    fn() => Std.Trace.with_span(
      name: "outer_span_for_nested_log",
      attrs: [],
      body: fn() => with_layer(
        Std.Host.Server.LiveLog,
        fn() => {
          Scope.sleep(2).await
          nested_emit_tag(tag: "layer_inside_span")
          1
        },
      ).await,
    ).await,
  ).await

pub export fn log_layer_inside_span_sync() -> Int =
  with_layer(
    Std.Trace.SimTrace,
    fn() => Std.Trace.with_span(
      name: "sync_span_for_nested_log",
      attrs: [],
      body: fn() => with_layer(
        Std.Log.SimLog,
        fn() => {
          nested_emit_tag(tag: "sync_layer_inside_span")
          1
        },
      ),
    ),
  )

pub export fn log_layer_child_and_suppressed_async() -> Int uses { Async, Host } =
  with_layer(
    Std.Host.Server.LiveTrace,
    fn() => with_layer(
      Std.Host.Server.LiveLog,
      fn() => Std.Trace.with_span(
        name: "parent_span",
        attrs: [],
        body: fn() => with_scope(fn(s) => {
          let t = Scope.spawn(s, fn() => {
            Scope.sleep(3).await
            nested_emit_tag(tag: "child_fiber")
            1
          })
          let n = Std.Trace.with_span(
            name: "nested_span",
            attrs: [],
            body: fn() => {
              Scope.sleep(4).await
              nested_emit_tag(tag: "nested_span")
              1
            },
          ).await
          let _ = Std.Trace.without_tracing(
            body: fn() => {
              Scope.sleep(1).await
              Std.Log.Log.info(message: "nested_supp", fields: [])
              1
            },
          ).await
          nested_emit_tag(tag: "after_supp")
          Task.join(t).await + n
        }).await,
      ).await,
    ).await,
  ).await

-- 7. Determinism under --sim: identical business return value with telemetry ON vs OFF
fn business_calc(x: Int) -> Int uses { Std.Clock.Clock, Std.Log.Log, Std.Trace.Trace, Std.Metrics.Metrics, Async } =
  Std.Trace.with_span_opts(
    name: "biz.workflow",
    kind: Std.Trace.SpanKind.Internal,
    links: [],
    attrs: [Std.Trace.attr_static(key: "kind", value: "det")],
    body: fn() => {
      Std.Log.with_field(key: "flow", value: "calc", body: fn() => {
        Std.Log.debug_with(message: "step_start", fields_thunk: fn() => [
          Std.Log.field_static_int(key: "x", value: x),
        ])
        Scope.sleep(10).await
        let t = Std.Clock.Clock.now()
        Std.Metrics.counter_inc_static(
          name: "biz_steps",
          delta: 1,
          labels: [Std.Metrics.static_label(key: "stage", value: "done")],
        )
        x * 3 + Core.Time.instant_to_ms(t: t)
      }).await
    },
  ).await

pub fn sim_biz_telemetry_on(x: Int) -> Int uses { Async } =
  with_layer(Std.Clock.SimClock, fn() => {
    with_layer(Std.Log.SimLog, fn() => {
      with_layer(Std.Trace.SimTrace, fn() => {
        with_layer(Std.Metrics.SimMetrics, fn() => business_calc(x: x).await)
      })
    })
  })

pub fn sim_biz_telemetry_off(x: Int) -> Int uses { Async } =
  with_layer(Std.Clock.SimClock, fn() => {
    with_layer(Std.Log.SimLog, fn() => {
      with_layer(Std.Trace.SimTrace, fn() => {
        with_layer(Std.Metrics.SimMetrics, fn() => {
          Std.Trace.without_tracing(body: fn() => business_calc(x: x).await).await
        })
      })
    })
  })
`,
    );

    const chk = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", "--json", proj]);
    check(chk.status === 0, `§2 Tier-1 harness check failed:\n${chk.stdout}\n${chk.stderr}`);
    const bld = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "build", "--js", "--no-cache", proj, "--out", outDir]);
    check(bld.status === 0, `§2 Tier-1 harness build failed:\n${bld.stdout}\n${bld.stderr}`);
    assert(bld.status === 0, "Cannot continue without successful JS build");

    cpSync(join(STD_DIR, "runtime/_taut_services.mjs"), join(outDir, "_taut_services.mjs"));
    cpSync(join(STD_DIR, "runtime/_taut_async.mjs"), join(outDir, "_taut_async.mjs"));
    if (existsSync(join(STD_DIR, "runtime/_taut_bytes.mjs"))) {
      cpSync(join(STD_DIR, "runtime/_taut_bytes.mjs"), join(outDir, "_taut_bytes.mjs"));
    }

    const mod = await import(pathToFileURL(join(outDir, "App.TelemetryTier1.mjs")).href);
    const internalMod = await import(pathToFileURL(join(outDir, "_internal/App.TelemetryTier1.mjs")).href);
    const svc = await import(pathToFileURL(join(outDir, "_taut_services.mjs")).href);
    const asyncRt = await import(pathToFileURL(join(outDir, "_taut_async.mjs")).href);
    const simRt = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_sim.mjs")).href);
    const otelServer = await import(pathToFileURL(join(REPO_ROOT, "packages/taut-otel/runtime/otel_server.mjs")).href);
    const tautProm = await import(pathToFileURL(join(REPO_ROOT, "packages/taut-prom/runtime/taut_prom.mjs")).href);

    // -------------------------------------------------------------------------
    // §3. Std.Log: with_fields (Sync, Async, Fail Pop, Trace Correlation, Scrubbing, _ctx.tel)
    // -------------------------------------------------------------------------
    {
      svc.resetAllSimServices({ seed: 42, startMs: 1710000000000, logMinLevel: "debug" });
      const res = mod.log_nested_sync_and_trace();
      check(res.ok && /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/.test(res.value), `§3 traceparent inside span invalid: ${JSON.stringify(res)}`);
      const tpParts = String(res.value).split("-");
      const expectedTraceId = tpParts[1];
      const expectedSpanId = tpParts[2];

      const logs = svc.getSimLogs();
      check(logs.length === 3, `§3 expected 3 logs, got ${logs.length}: ${JSON.stringify(logs)}`);
      const [preLog, nestedLog, postLog] = logs;
      check(
        preLog.message === "outside_all" && preLog.fields.phase === "pre" && preLog.trace_id === undefined && preLog.fields.service === undefined,
        `§3 preLog must not have span or nested fields: ${JSON.stringify(preLog)}`,
      );
      check(
        nestedLog.message === "inside_nested" &&
          nestedLog.fields.service === "orders" &&
          nestedLog.fields.env === "canary" &&
          nestedLog.fields.attempt === 2 &&
          nestedLog.fields.authorization === "Secret(<redacted>)" &&
          nestedLog.trace_id === expectedTraceId &&
          nestedLog.span_id === expectedSpanId &&
          nestedLog.fields.trace_id === expectedTraceId &&
          nestedLog.fields.span_id === expectedSpanId,
        `§3 nestedLog fields/precedence/correlation/scrubbing mismatch: ${JSON.stringify(nestedLog)}`,
      );
      check(
        postLog.message === "after_all" &&
          postLog.fields.phase === "post" &&
          postLog.fields.service === undefined &&
          postLog.fields.env === undefined &&
          postLog.trace_id === undefined,
        `§3 postLog must have cleanly popped all fields and trace context: ${JSON.stringify(postLog)}`,
      );

      // Fail pop check
      svc.resetSimLogs();
      const failPop = mod.log_with_fields_fail_pop();
      check(failPop.ok && failPop.value === "recovered", `§3 fail pop return mismatch: ${JSON.stringify(failPop)}`);
      const failLogs = svc.getSimLogs();
      check(
        failLogs.length === 2 &&
          failLogs[0].fields.ephemeral === "should_not_leak" &&
          failLogs[1].message === "after_fail" &&
          failLogs[1].fields.ephemeral === undefined,
        `§3 with_fields must pop cleanly on Fail: ${JSON.stringify(failLogs)}`,
      );

      // Concurrent async Scope.spawn isolation check
      svc.resetSimLogs();
      const asyncRes = await mod.log_with_fields_async_spawn();
      check(asyncRes.ok && JSON.stringify(asyncRes.value) === "[1,2]", `§3 async spawn failed: ${JSON.stringify(asyncRes)}`);
      const asyncLogs = svc.getSimLogs();
      const alphaLog = asyncLogs.find((l: any) => l.fields.id === 1);
      const betaLog1 = asyncLogs.find((l: any) => l.fields.id === 2);
      const betaLog2 = asyncLogs.find((l: any) => l.fields.id === 22);
      check(
        alphaLog && alphaLog.fields.fiber === "alpha" && alphaLog.fields.step === "a2",
        `§3 alpha fiber lost or mixed nested fields: ${JSON.stringify(alphaLog)}`,
      );
      check(
        betaLog1 && betaLog1.fields.fiber === "beta" && betaLog1.fields.step === undefined,
        `§3 beta fiber 1 contaminated by alpha: ${JSON.stringify(betaLog1)}`,
      );
      check(
        betaLog2 && betaLog2.fields.fiber === "beta" && betaLog2.fields.step === undefined,
        `§3 beta fiber 2 contaminated by alpha across await: ${JSON.stringify(betaLog2)}`,
      );

      // Direct JS `_ctx.tel` O(1) linked frame check (zero copy of ancestor arrays!)
      svc.resetSimLogs();
      const outerArr = Object.freeze([{ key: "k1", value: "outer" }, { key: "shared", value: "v1" }]);
      const innerArr = Object.freeze([{ key: "shared", value: "v2" }, { key: "k2", value: "inner" }]);
      const baseCtx = svc.createTelSpanContext(
        { sim: svc.getSimEnv() },
        { trace_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", span_id: "bbbbbbbbbbbbbbbb", trace_flags: 1 },
      );
      svc.withTelFields(baseCtx, outerArr, (c1: any) => {
        check(c1.tel.fields.fields === outerArr && c1.tel.fields.parent === null, "§3 _ctx.tel O(1) outer frame shares exact array ref (0 copy)");
        svc.withTelFields(c1, innerArr, (c2: any) => {
          check(c2.tel.fields.fields === innerArr && c2.tel.fields.parent === c1.tel.fields, "§3 _ctx.tel O(1) inner frame links parent without copying");
          svc.sim_log_emit("info", "tel_linked", [{ key: "call", value: "yes" }], c2);
        });
        svc.sim_log_emit("info", "tel_outer_restored", [], c1);
      });
      const telLogs = svc.getSimLogs();
      check(
        telLogs.length === 2 &&
          telLogs[0].fields.k1 === "outer" &&
          telLogs[0].fields.shared === "v2" &&
          telLogs[0].fields.k2 === "inner" &&
          telLogs[0].fields.call === "yes" &&
          telLogs[0].trace_id === "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" &&
          telLogs[1].fields.k1 === "outer" &&
          telLogs[1].fields.shared === "v1" &&
          telLogs[1].fields.k2 === undefined,
        `§3 _ctx.tel linked frame merge/restore mismatch: ${JSON.stringify(telLogs)}`,
      );

      // Defect pop check (pure runtime trap 10 / 0 inside with_field must not leak frame!)
      svc.resetSimLogs();
      let defectTrapped = false;
      try {
        const dr = mod.log_with_fields_defect(0);
        if (!dr.ok) defectTrapped = true;
      } catch {
        defectTrapped = true;
      }
      check(defectTrapped, "§3 defect inside with_field must propagate trap");
      mod.log_after_defect_probe();
      const defLogs = svc.getSimLogs();
      check(
        defLogs.length === 2 &&
          defLogs[0].fields.defect_field === "must_pop" &&
          defLogs[1].message === "after_defect_probe" &&
          defLogs[1].fields.defect_field === undefined,
        `§3 with_fields must pop cleanly on Defect: ${JSON.stringify(defLogs)}`,
      );

      // Combined debug_with + with_fields + with_span_opts correlation
      svc.resetAllSimServices({ seed: 44, logMinLevel: "debug" });
      mod.log_debug_with_in_fields_and_span();
      const comboLogs = svc.getSimLogs();
      const comboSpans = svc.getSimSpans();
      check(
        comboLogs.length === 1 &&
          comboSpans.length === 1 &&
          comboLogs[0].fields.req === "r-99" &&
          comboLogs[0].fields.k === 7 &&
          comboLogs[0].trace_id === comboSpans[0].traceId &&
          comboLogs[0].span_id === comboSpans[0].spanId,
        `§3 combined debug_with + with_fields + with_span_opts mismatch: logs=${JSON.stringify(comboLogs)} spans=${JSON.stringify(comboSpans)}`,
      );

      // Astra P1-CrossFiberLogs: concurrent overlapping spans MUST keep per-fiber log trace_id isolated!
      svc.resetAllSimServices({ seed: 919, logMinLevel: "debug" });
      const cfRes = await mod.trace_cross_fiber_overlapping_logs();
      check(cfRes.ok && JSON.stringify(cfRes.value) === "[1,2]", `§3 cross-fiber overlapping logs ok: ${JSON.stringify(cfRes)}`);
      const cfLogs = svc.getSimLogs();
      const cfSpans = svc.getSimSpans();
      const spanA = cfSpans.find((s: any) => s.name === "span_A");
      const spanB = cfSpans.find((s: any) => s.name === "span_B");
      const logA = cfLogs.find((l: any) => l.message === "from_A");
      const logB = cfLogs.find((l: any) => l.message === "from_B");
      check(
        spanA &&
          spanB &&
          spanA.traceId !== spanB.traceId &&
          logA &&
          logB &&
          logA.trace_id === spanA.traceId &&
          logA.span_id === spanA.spanId &&
          logB.trace_id === spanB.traceId &&
          logB.span_id === spanB.spanId,
        `§3 Astra P1-CrossFiberLogs: Fiber A/B logs contaminated! spans=${JSON.stringify(cfSpans.map((s: any) => [s.name, s.traceId, s.spanId]))} logs=${JSON.stringify(cfLogs.map((l: any) => [l.message, l.trace_id, l.span_id]))}`,
      );

      // Opus P2: Nested LiveLog / SimLog layer installed INSIDE an active span MUST carry active trace_id/span_id!
      {
        const capturedLive: Array<any> = [];
        svc.configureLogging({
          minLevel: "debug",
          writer: (_line: string, rec: any) => capturedLive.push(rec),
        });
        try {
          const [rInner, rChild] = await Promise.all([
            mod.log_layer_inside_span_async(),
            mod.log_layer_child_and_suppressed_async(),
          ]);
          check(rInner.ok && rInner.value === 1 && rChild.ok && rChild.value === 2, "§3 Opus P2 nested LiveLog runs cleanly");
          const byTag = new Map<string, any>();
          let suppRec: any = null;
          for (const rec of capturedLive) {
            if (rec.message === "nested_supp") suppRec = rec;
            else if (rec.fields?.tag) byTag.set(rec.fields.tag, rec);
          }
          for (const tag of ["layer_inside_span", "child_fiber", "nested_span", "after_supp"]) {
            const rec = byTag.get(tag);
            check(
              rec &&
                typeof rec.trace_id === "string" &&
                rec.trace_id.length === 32 &&
                rec.trace_id === rec.fields.true_trace,
              `§3 Opus P2 nested LiveLog '${tag}' MUST be stamped with active trace_id: ${JSON.stringify(rec)}`,
            );
          }
          check(
            suppRec && suppRec.trace_id === undefined,
            `§3 Opus P2 suppressed log inside span MUST NOT be stamped: ${JSON.stringify(suppRec)}`,
          );
        } finally {
          svc.resetLiveLogging();
        }

        // Sync nested SimLog inside active span
        svc.resetAllSimServices({ seed: 920, logMinLevel: "debug" });
        const rSyncNested = mod.log_layer_inside_span_sync();
        check(rSyncNested.ok && rSyncNested.value === 1, "§3 Opus P2 sync nested SimLog ok");
        const syncNestedLogs = svc.getSimLogs();
        const syncNestedSpans = svc.getSimSpans();
        check(
          syncNestedLogs.length === 1 &&
            syncNestedSpans.length === 1 &&
            syncNestedLogs[0].trace_id === syncNestedSpans[0].traceId &&
            syncNestedLogs[0].span_id === syncNestedSpans[0].spanId &&
            syncNestedLogs[0].trace_id === syncNestedLogs[0].fields.true_trace,
          `§3 Opus P2 sync nested SimLog MUST stamp active trace_id/span_id: logs=${JSON.stringify(syncNestedLogs)} spans=${JSON.stringify(syncNestedSpans)}`,
        );
      }

      console.log(`  [§3] Std.Log with_fields (sync, async spawn, cross-fiber & nested-layer trace correlation, fail/defect pop, _ctx.tel O(1), ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. Std.Log.debug_with: Level Gating (0 evals when disabled) & Defect Containment
    // -------------------------------------------------------------------------
    {
      // Disabled level (min_level = Info): trapping debug thunk MUST NOT be evaluated!
      svc.resetAllSimServices({ logMinLevel: "info" });
      const resDisabled = mod.log_debug_with_trapping_thunk(0);
      check(resDisabled.ok && resDisabled.value === "BUSINESS_OK", `§4 disabled debug_with must return BUSINESS_OK: ${JSON.stringify(resDisabled)}`);
      check(svc.getSimLogs().length === 0, `§4 disabled debug_with must emit 0 logs (thunk not evaluated): ${JSON.stringify(svc.getSimLogs())}`);

      // Disabled level normal check: debug skipped, info runs
      const resNormInfo = mod.log_debug_with_normal(21);
      check(resNormInfo.ok && resNormInfo.value === 22, `§4 normal debug_with under info failed: ${JSON.stringify(resNormInfo)}`);
      const infoLogs = svc.getSimLogs();
      check(
        infoLogs.length === 1 && infoLogs[0].level === "info" && infoLogs[0].message === "lazy_info" && infoLogs[0].fields.ratio === 0.75,
        `§4 under min_level=info only lazy_info should emit: ${JSON.stringify(infoLogs)}`,
      );

      // Enabled level (min_level = Debug): debug thunk IS evaluated!
      svc.resetAllSimServices({ logMinLevel: "debug" });
      const resNormDbg = mod.log_debug_with_normal(21);
      check(resNormDbg.ok && resNormDbg.value === 22, `§4 normal debug_with under debug failed: ${JSON.stringify(resNormDbg)}`);
      const dbgLogs = svc.getSimLogs();
      check(
        dbgLogs.length === 2 &&
          dbgLogs[0].level === "debug" &&
          dbgLogs[0].message === "lazy_debug" &&
          dbgLogs[0].fields.computed === 42 &&
          dbgLogs[0].fields.ok === true,
        `§4 under min_level=debug lazy_debug must compute fields: ${JSON.stringify(dbgLogs)}`,
      );

      // Enabled level (min_level = Debug): pure runtime defect (100 / 0) inside thunk is CONTAINED!
      svc.resetAllSimServices({ logMinLevel: "debug" });
      const resTrap = mod.log_debug_with_trapping_thunk(0);
      check(resTrap.ok && resTrap.value === "BUSINESS_OK", `§4 defect inside debug_with thunk must NOT crash business code: ${JSON.stringify(resTrap)}`);
      const trapLogs = svc.getSimLogs();
      check(
        trapLogs.length === 1 &&
          trapLogs[0].level === "debug" &&
          trapLogs[0].message === "risky_debug" &&
          typeof trapLogs[0].fields["taut.log.thunk_defect"] === "string" &&
          trapLogs[0].fields["taut.log.thunk_defect"].length > 0,
        `§4 trapping debug_with thunk must record structured taut.log.thunk_defect field: ${JSON.stringify(trapLogs)}`,
      );

      console.log(`  [§4] Std.Log debug_with gating & pure defect containment (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §5. Std.Trace: SpanKind, SpanLink, 4-Way Outcome Mapping, without_tracing, current_context
    // -------------------------------------------------------------------------
    {
      // 5a. Producer + Consumer + SpanLink + W3C traceparent parsing
      svc.resetAllSimServices({ seed: 77 });
      const kl = mod.trace_kinds_and_links();
      check(kl.ok, `§5a trace_kinds_and_links failed: ${JSON.stringify(kl)}`);
      const klSpans = svc.getSimSpans();
      const prodSpan = klSpans.find((s: any) => s.name === "queue.publish");
      const consSpan = klSpans.find((s: any) => s.name === "queue.consume");
      check(
        prodSpan && prodSpan.kind === 4 && prodSpan.kindName === "Producer" && prodSpan.outcome === "succeeded" && prodSpan.otlpStatus.code === 1,
        `§5a Producer span mismatch: ${JSON.stringify(prodSpan)}`,
      );
      check(
        consSpan &&
          consSpan.kind === 5 &&
          consSpan.kindName === "Consumer" &&
          consSpan.links.length === 1 &&
          consSpan.links[0].traceId === prodSpan.traceId &&
          consSpan.links[0].spanId === prodSpan.spanId,
        `§5a Consumer span kind/link mismatch: ${JSON.stringify(consSpan)}`,
      );

      // Hardened W3C traceparent parser validation
      check(mod.trace_parse_tp_valid(kl.value[0]).value === true, "§5a valid traceparent roundtrips");
      for (const badTp of [
        "",
        "00-00000000000000000000000000000000-1111111111111111-01", // all-zero trace_id
        "00-11111111111111111111111111111111-0000000000000000-01", // all-zero span_id
        "ff-11111111111111111111111111111111-1111111111111111-01", // invalid version
        "00-1111111111111111111111111111111A-1111111111111111-01", // uppercase hex
        "00-1111-2222-01",
      ]) {
        check(mod.trace_parse_tp_valid(badTp).value === false, `§5a malformed traceparent MUST be rejected: '${badTp}'`);
      }

      // 5b. Exact 4-Way Outcome Mapping & Zero Secret Payload Leakage
      const CANARY = "TOP_SECRET_CANARY_888";

      // Failed on Client -> OTLP Error (2) + taut.error_variant, zero payload
      svc.resetSimTraces(101);
      const rCli = mod.trace_failed_client_secret();
      check(rCli.ok && rCli.value === "caught_upstream", `§5b client fail caught cleanly: ${JSON.stringify(rCli)}`);
      const spCli = svc.getSimSpans()[0];
      check(
        spCli &&
          spCli.kind === 3 &&
          spCli.outcome === "failed" &&
          spCli.otlpStatus.code === 2 &&
          spCli.attrs["taut.outcome"] === "failed" &&
          typeof spCli.attrs["taut.error_variant"] === "string" &&
          String(spCli.status).startsWith("Error(") &&
          !JSON.stringify(spCli).includes(CANARY),
        `§5b Client Failed mapping mismatch or secret leaked: ${JSON.stringify(spCli)}`,
      );

      // Failed on Server 4xx -> OTLP Unset (0) + taut.error_variant, zero payload
      svc.resetSimTraces(102);
      const rSrv4 = mod.trace_failed_server_4xx();
      check(rSrv4.ok && rSrv4.value === "caught_val", `§5b server 4xx caught cleanly: ${JSON.stringify(rSrv4)}`);
      const spSrv4 = svc.getSimSpans()[0];
      check(
        spSrv4 &&
          spSrv4.kind === 2 &&
          spSrv4.outcome === "failed" &&
          spSrv4.otlpStatus.code === 0 &&
          spSrv4.attrs["http.response.status_code"] === 400 &&
          spSrv4.attrs["taut.outcome"] === "failed" &&
          String(spSrv4.status).startsWith("Error(") &&
          !JSON.stringify(spSrv4).includes(CANARY),
        `§5b Server 4xx Failed must map to OTLP Unset(0): ${JSON.stringify(spSrv4)}`,
      );

      // Failed on Server 5xx -> OTLP Error (2) + taut.error_variant, zero payload
      svc.resetSimTraces(103);
      const rSrv5 = mod.trace_failed_server_5xx();
      check(rSrv5.ok && rSrv5.value === "caught_upstream", `§5b server 5xx caught cleanly: ${JSON.stringify(rSrv5)}`);
      const spSrv5 = svc.getSimSpans()[0];
      check(
        spSrv5 &&
          spSrv5.kind === 2 &&
          spSrv5.outcome === "failed" &&
          spSrv5.otlpStatus.code === 2 &&
          spSrv5.attrs["http.response.status_code"] === 503 &&
          String(spSrv5.status).startsWith("Error(") &&
          !JSON.stringify(spSrv5).includes(CANARY),
        `§5b Server 5xx Failed must map to OTLP Error(2): ${JSON.stringify(spSrv5)}`,
      );

      // Failed on Internal -> OTLP Unset (0) + taut.error_variant, status starts with Error(
      svc.resetSimTraces(104);
      const rInt = mod.trace_failed_internal();
      check(rInt.ok && rInt.value === "caught_nf", `§5b internal fail caught cleanly: ${JSON.stringify(rInt)}`);
      const spInt = svc.getSimSpans()[0];
      check(
        spInt &&
          spInt.kind === 1 &&
          spInt.outcome === "failed" &&
          spInt.otlpStatus.code === 0 &&
          typeof spInt.attrs["taut.error_variant"] === "string" &&
          String(spInt.status).startsWith("Error("),
        `§5b Internal Failed must map to OTLP Unset(0): ${JSON.stringify(spInt)}`,
      );

      // Interrupted(Caller) -> OTLP Unset (0) + taut.outcome="interrupted" + reason="caller"
      svc.resetSimTraces(105);
      const rCancel = await asyncRt.runAsync(async (ctx: any) => {
        const t = ctx.spawn((c: any) => internalMod._fn$App_DTelemetryTier1$trace_interrupted_caller_job$raw(c));
        await ctx.sleep(10);
        t.cancel("caller_abort");
        try {
          await t.join();
        } catch {
          // expected interrupt
        }
        return 42;
      });
      check(rCancel === 42, `§5b caller interrupt outer scope returns 42: ${JSON.stringify(rCancel)}`);
      const spCancel = svc.getSimSpans().find((s: any) => s.name === "job.cancelled");
      check(
        spCancel &&
          spCancel.outcome === "interrupted" &&
          spCancel.otlpStatus.code === 0 &&
          spCancel.attrs["taut.outcome"] === "interrupted" &&
          spCancel.attrs["taut.interrupt_reason"] === "caller",
        `§5b Interrupted(Caller) mapping mismatch: ${JSON.stringify(spCancel)}`,
      );

      // Interrupted(Deadline) -> OTLP Unset (0) + taut.outcome="interrupted" + reason="deadline"
      svc.resetSimTraces(106);
      let deadlineThrew = false;
      try {
        const rDl = await mod.trace_interrupted_deadline();
        if (!rDl.ok) deadlineThrew = true;
      } catch {
        deadlineThrew = true;
      }
      check(deadlineThrew, "§5b deadline timeout must interrupt");
      const spDl = svc.getSimSpans().find((s: any) => s.name === "job.timed_out");
      check(
        spDl &&
          spDl.outcome === "interrupted" &&
          spDl.otlpStatus.code === 0 &&
          spDl.attrs["taut.outcome"] === "interrupted" &&
          spDl.attrs["taut.interrupt_reason"] === "deadline",
        `§5b Interrupted(Deadline) mapping mismatch: ${JSON.stringify(spDl)}`,
      );

      // Defected(tag) -> OTLP Error (2) + taut.outcome="defect" + taut.defect_tag
      svc.resetSimTraces(107);
      let defectedThrew = false;
      try {
        const rDef = mod.trace_defected(0);
        if (!rDef.ok) defectedThrew = true;
      } catch {
        defectedThrew = true;
      }
      check(defectedThrew, "§5b defected span must propagate trap");
      const spDef = svc.getSimSpans().find((s: any) => s.name === "op.defected");
      check(
        spDef &&
          spDef.outcome === "defect" &&
          spDef.otlpStatus.code === 2 &&
          spDef.attrs["taut.outcome"] === "defect" &&
          typeof spDef.attrs["taut.defect_tag"] === "string" &&
          spDef.attrs["taut.defect_tag"].length > 0,
        `§5b Defected mapping mismatch: ${JSON.stringify(spDef)}`,
      );

      // 5c. Trace.without_tracing suppression & clean restoration
      svc.resetAllSimServices({ seed: 108 });
      const wtRes = mod.trace_without_tracing_scenario();
      check(
        wtRes.ok && JSON.stringify(wtRes.value) === "[true,false,true]",
        `§5c without_tracing context visibility expected [true,false,true], got ${JSON.stringify(wtRes)}`,
      );
      const wtSpans = svc.getSimSpans();
      const wtNames = wtSpans.map((s: any) => s.name);
      check(
        wtNames.includes("outer.visible") &&
          wtNames.includes("after.visible") &&
          !wtNames.includes("exporter.hidden") &&
          !wtNames.includes("hidden.fail") &&
          wtSpans.length === 2,
        `§5c without_tracing must emit 0 suppressed spans and keep outer/after spans: ${JSON.stringify(wtNames)}`,
      );
      // 5c-async. Concurrent Scope.spawn isolation: sleeping `without_tracing` fiber MUST NOT drop sibling fiber's span!
      svc.resetSimTraces(110);
      const concRes = await mod.trace_without_tracing_concurrent_fibers();
      check(
        concRes.ok && JSON.stringify(concRes.value) === "[1,2,false,true]",
        `§5c-async concurrent without_tracing expected [1,2,false,true], got ${JSON.stringify(concRes)}`,
      );
      const concSpans = svc.getSimSpans();
      const concNames = concSpans.map((s: any) => s.name);
      check(
        concSpans.length === 1 &&
          concNames[0] === "sibling.visible" &&
          concSpans[0].kind === 2 &&
          concSpans[0].status === "Ok" &&
          !concNames.includes("exporter.hidden"),
        `§5c-async sibling.visible MUST be recorded while exporter.hidden is suppressed: ${JSON.stringify(concSpans)}`,
      );

      // 5d. Direct JS `_ctx.tel.suppressed` check (per-context isolation: sibling ctx unaffected!)
      svc.resetAllSimServices({ seed: 109 });
      const simTracer = svc.trace_create_sim_tracer_state();
      const activeParentCtx = svc.createTelSpanContext(
        { sim: svc.getSimEnv() },
        { trace_id: "11111111111111111111111111111111", span_id: "2222222222222222", trace_flags: 1 },
      );
      svc.withSuppressedTracing(activeParentCtx, (supCtx: any) => {
        check(svc.isTracingSuppressed(supCtx) === true, "§5d isTracingSuppressed true on cloned frame");
        check(svc.isTracingSuppressed(activeParentCtx) === false, "§5d sibling/parent ctx remains unsuppressed");
        const hSup = svc.trace_start_span_owned(simTracer, "js.suppressed", [], supCtx);
        svc.trace_end_span_owned(simTracer, hSup, true, "");
        svc.sim_log_emit("info", "js_suppressed_log", [], supCtx);
        // Concurrent sibling ctx still records spans normally!
        const hSib = svc.trace_start_span_owned(simTracer, "js.sibling", [], activeParentCtx);
        svc.trace_end_span_owned(simTracer, hSib, true, "");
      });
      const jsSpans = svc.getSimSpans();
      const jsLogs = svc.getSimLogs();
      check(
        jsSpans.length === 1 && jsSpans[0].name === "js.sibling",
        `§5d _ctx.tel.suppressed emits 0 spans on supCtx without blocking sibling ctx: ${JSON.stringify(jsSpans)}`,
      );
      check(
        jsLogs.length === 1 && jsLogs[0].message === "js_suppressed_log" && jsLogs[0].trace_id === undefined,
        `§5d log on supCtx must not attach suppressed span id: ${JSON.stringify(jsLogs)}`,
      );

      console.log(`  [§5] Std.Trace SpanKind/SpanLink, 4-way ExitCause mapping, without_tracing & current_context (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §6. Pluggable SpanSink & LogSink Integration with `packages/taut-otel` & Drop-on-Full
    // -------------------------------------------------------------------------
    {
      const posted: Array<{ url: string; body: any }> = [];
      const mockFetch = async (url: string, init: any) => {
        const text = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body);
        posted.push({ url, body: JSON.parse(text) });
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      };
      const exporter = otelServer.createServerExporter({
        endpoint: "http://127.0.0.1:4318",
        serviceName: "tier1-test",
        fetch: mockFetch,
        gzip: false,
        disableIdleTimer: true,
      });

      svc.resetLiveTracing({ maxBuffer: 64, sink: exporter });
      svc.resetLiveLogging({ minLevel: "debug", maxBuffer: 64, sink: exporter });

      const liveRes = mod.live_otel_pipeline_op();
      check(liveRes.ok && liveRes.value === 77, `§6 live_otel_pipeline_op failed: ${JSON.stringify(liveRes)}`);

      const flushRes = await svc.flushTelemetryAsync(2000);
      check(flushRes.ok && !flushRes.timedOut, `§6 flushTelemetryAsync failed: ${JSON.stringify(flushRes)}`);

      const tracePost = posted.find((p) => p.url.endsWith("/v1/traces"));
      const logPost = posted.find((p) => p.url.endsWith("/v1/logs"));
      const otlpSpan = tracePost?.body?.resourceSpans?.[0]?.scopeSpans?.[0]?.spans?.[0];
      const otlpLog = logPost?.body?.resourceLogs?.[0]?.scopeLogs?.[0]?.logRecords?.[0];

      check(
        otlpSpan &&
          otlpSpan.name === "live.checkout" &&
          otlpSpan.kind === 2 &&
          otlpSpan.status?.code === 1 &&
          /^\d+$/.test(otlpSpan.startTimeUnixNano),
        `§6 LiveTrace -> taut-otel OTLP span mismatch: ${JSON.stringify(otlpSpan)}`,
      );
      check(
        otlpLog &&
          otlpLog.body?.stringValue === "live_order_ok" &&
          otlpLog.traceId === otlpSpan?.traceId &&
          otlpLog.spanId === otlpSpan?.spanId,
        `§6 LiveLog -> taut-otel OTLP log correlation mismatch: ${JSON.stringify(otlpLog)}`,
      );

      // Bounded drop-on-full check on LiveLog sink (never crashes business code!)
      let releaseLog!: () => void;
      const slowLogGate = new Promise<void>((r) => {
        releaseLog = r;
      });
      svc.configureLogging({
        minLevel: "debug",
        maxBuffer: 2,
        sink: () => slowLogGate,
      });
      for (let i = 0; i < 6; i++) {
        svc.live_log_emit("info", "burst", []);
      }
      const logStats = svc.getLogStats();
      check(logStats.dropped_count >= 3, `§6 bounded LogSink drop-on-full expected >=3 drops, got ${JSON.stringify(logStats)}`);
      releaseLog();
      await svc.flushLogsAsync(1000);
      svc.resetLiveLogging();
      svc.resetLiveTracing();

      console.log(`  [§6] Pluggable SpanSink & LogSink <-> packages/taut-otel + drop-on-full (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §7. Std.Metrics: StaticLabel, Audited dynamic_label Cap, Uint32Array Histogram & taut-prom
    // -------------------------------------------------------------------------
    {
      svc.resetSimMetrics({ maxCardinality: 16, maxBufferSize: 64 });
      const snapRes = mod.metrics_static_and_snapshot();
      check(snapRes.ok, `§7 metrics_static_and_snapshot failed: ${JSON.stringify(snapRes)}`);
      const snap = snapRes.value;

      // Verify raw collector uses Uint32Array for histogram bucket counts
      const rawSimMetrics = svc.getSimMetrics();
      const rawHist = rawSimMetrics.histograms["http_duration_ms|route=/api"];
      check(
        rawHist && rawHist.counts instanceof Uint32Array && rawHist.count === 3 && rawHist.sum === 346,
        `§7 fixed-bucket histogram must use Uint32Array counters: ${JSON.stringify(rawHist)}`,
      );

      // Verify Metrics.snapshot() exposes cumulative histogram counts + counters + gauges
      check(snap.counters.length === 1 && snap.counters[0].value === 3, `§7 snapshot counter mismatch: ${JSON.stringify(snap.counters)}`);
      check(snap.gauges.length === 1 && snap.gauges[0].value === 14, `§7 snapshot gauge mismatch: ${JSON.stringify(snap.gauges)}`);
      check(
        snap.histograms.length === 1 &&
          snap.histograms[0].cumulative === true &&
          snap.histograms[0].count === 3 &&
          snap.histograms[0].sum === 346 &&
          snap.histograms[0].counts[snap.histograms[0].counts.length - 1] === 3,
        `§7 snapshot histogram mismatch: ${JSON.stringify(snap.histograms)}`,
      );

      // Feed Metrics.snapshot() directly into packages/taut-prom!
      const promText = tautProm.renderPrometheusText(snap, { format: "openmetrics" });
      const parsedProm = tautProm.parsePrometheusText(promText);
      check(parsedProm.hasEof === true, "§7 OpenMetrics output must end with # EOF");
      const reqSample = parsedProm.samples.find(
        (s: any) => s.name === "http_requests_total" && s.labels.method === "GET" && s.labels.status === "200",
      );
      const gaugeSample = parsedProm.samples.find(
        (s: any) => s.name === "worker_queue_depth" && s.labels.pool === "jobs",
      );
      const histLe5 = parsedProm.samples.find(
        (s: any) => s.name === "http_duration_ms_bucket" && s.labels.le === "5",
      );
      const histLe50 = parsedProm.samples.find(
        (s: any) => s.name === "http_duration_ms_bucket" && s.labels.le === "50",
      );
      const histLeInf = parsedProm.samples.find(
        (s: any) => s.name === "http_duration_ms_bucket" && s.labels.le === "+Inf",
      );
      const histSum = parsedProm.samples.find((s: any) => s.name === "http_duration_ms_sum");
      const histCount = parsedProm.samples.find((s: any) => s.name === "http_duration_ms_count");
      check(reqSample && reqSample.value === 3, `§7 taut-prom counter sample mismatch: ${promText}`);
      check(gaugeSample && gaugeSample.value === 14, `§7 taut-prom gauge sample mismatch: ${promText}`);
      check(
        histLe5?.value === 1 && histLe50?.value === 2 && histLeInf?.value === 3 && histSum?.value === 346 && histCount?.value === 3,
        `§7 taut-prom cumulative histogram buckets mismatch: ${promText}`,
      );

      // Audited dynamic_label escape hatch strictly enforces cardinality cap (__overflow) & 128-char cap
      svc.resetSimMetrics({ maxCardinality: 3, maxBufferSize: 32 });
      const longUid = "u_" + "x".repeat(200);
      mod.metrics_dynamic_escape_hatch(longUid);
      for (let i = 1; i <= 7; i++) {
        mod.metrics_dynamic_escape_hatch(`user-${i}`);
      }
      const dynSnap = svc.getSimMetrics();
      const firstKey = Object.keys(dynSnap.counters).find((k) => k.startsWith("tenant_hits|user_id=u_"));
      check(
        firstKey !== undefined && firstKey.length <= "tenant_hits|user_id=".length + 128,
        `§7 dynamic_label value must cap at 128 chars: ${firstKey}`,
      );
      check(
        dynSnap.stats.cardinality_overflow_count === 5 && dynSnap.counters["tenant_hits|__overflow=true"] === 5,
        `§7 dynamic_label must strictly enforce maxCardinality=3 (__overflow=5): ${JSON.stringify(dynSnap)}`,
      );

      // LiveMetrics.snapshot() isolated from SimMetrics & feeds cleanly into taut-prom
      svc.resetLiveMetrics({ maxCardinality: 16 });
      const liveSnapRes = mod.live_metrics_static_and_snapshot();
      check(
        liveSnapRes.ok &&
          liveSnapRes.value.counters.length === 1 &&
          liveSnapRes.value.counters[0].name === "live_reqs_total" &&
          liveSnapRes.value.counters[0].value === 5 &&
          liveSnapRes.value.histograms.length === 1 &&
          liveSnapRes.value.histograms[0].count === 1,
        `§7 LiveMetrics.snapshot() mismatch: ${JSON.stringify(liveSnapRes)}`,
      );
      const liveProm = tautProm.renderPrometheusText(liveSnapRes.value, { format: "openmetrics" });
      check(
        liveProm.includes('live_reqs_total{env="prod"} 5') && liveProm.includes('live_lat_ms_count{op="pay"} 1'),
        `§7 LiveMetrics.snapshot() -> taut-prom render mismatch: ${liveProm}`,
      );

      console.log(`  [§7] Std.Metrics StaticLabel, dynamic_label cap, Uint32Array histogram & taut-prom (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §8. Determinism Under `--sim`: Identical Business Return Values With Telemetry ON vs OFF
    // -------------------------------------------------------------------------
    {
      let valOn1 = -1;
      let valOn2 = -1;
      let valOff = -1;

      const simOn1 = await simRt.runSimulation(
        async (ctx: any) => {
          svc.attachSimEnv(ctx, { seed: 2026, startMs: 1000, logMinLevel: "debug" });
          const unbind = svc.bindSimContext(ctx);
          try {
            valOn1 = await internalMod._fn$App_DTelemetryTier1$sim_biz_telemetry_on$raw(ctx, 100);
            return valOn1 === 310;
          } finally {
            unbind();
          }
        },
        { seed: 2026, maxSchedules: 4 },
      );

      const simOn2 = await simRt.runSimulation(
        async (ctx: any) => {
          svc.attachSimEnv(ctx, { seed: 2026, startMs: 1000, logMinLevel: "debug" });
          const unbind = svc.bindSimContext(ctx);
          try {
            valOn2 = await internalMod._fn$App_DTelemetryTier1$sim_biz_telemetry_on$raw(ctx, 100);
            return valOn2 === 310;
          } finally {
            unbind();
          }
        },
        { seed: 2026, maxSchedules: 4 },
      );

      const simOff = await simRt.runSimulation(
        async (ctx: any) => {
          svc.attachSimEnv(ctx, { seed: 2026, startMs: 1000, logMinLevel: "off" });
          const unbind = svc.bindSimContext(ctx);
          try {
            valOff = await internalMod._fn$App_DTelemetryTier1$sim_biz_telemetry_off$raw(ctx, 100);
            const spans = svc.getSimSpans(ctx);
            const logs = svc.getSimLogs(ctx);
            return valOff === 310 && spans.length === 0 && logs.length === 0;
          } finally {
            unbind();
          }
        },
        { seed: 2026, maxSchedules: 4 },
      );

      check(
        simOn1.ok && simOn2.ok && simOff.ok && valOn1 === valOn2 && valOn1 === valOff && valOn1 === 310,
        `§8 --sim determinism failed (ON1=${valOn1}, ON2=${valOn2}, OFF=${valOff}): on1=${JSON.stringify(simOn1)} off=${JSON.stringify(simOff)}`,
      );

      console.log(`  [§8] --sim determinism: identical business output (${valOn1}) with telemetry ON vs OFF (${engine}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\n=== RFC-0002 Stage 1b/2 Tier-1 Telemetry Suite (${engine}): ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
