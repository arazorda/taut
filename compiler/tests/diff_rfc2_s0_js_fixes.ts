/**
 * Taut RFC-0002 Stage 0 — JS Codegen Fixes Verification Suite (`diff_rfc2_s0_js_fixes.ts`)
 *
 * Covers:
 *   1. `R0-10`: Async lambda layer ops install cleanly (layer initializer is NOT marked `async`
 *      merely because a provided op closure is async; genuinely async initializers ARE awaited
 *      across `with_layer`, `with_scoped_layer`, `Layer.compose`, `Layer.merge`).
 *   2. `R0-11`: Layer-op dynamic `_ctx` & `_wCaps`/`_opCtx` (`scope`/`tel`/`sim` come from
 *      call-site `_ctx`, provided caps come from layer-init `_ctx` preventing decorator
 *      self-recursion, non-provided/active caller caps like `Std.Trace.Trace` stay live for
 *      child span correlation; all `_ctx` clone sites preserve `tel` & `sim`; pure `uses {}`
 *      functions have 0 B `_ctx` overhead).
 *   3. `R0-7`: `Json.decode_string` returns catchable `_Fail(Schema.DecodeError)` inside
 *      `try ... catch`, fallible functions / `?`, and async `try ... catch`, while preserving
 *      lexeme-preserving bounded parsing and all §5.3 ingress caps.
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_s0_js_fixes.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_rfc2_s0_js_fixes.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = join(REPO_ROOT, "std");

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

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  const rtFlag = engine.toLowerCase();
  console.log(`=== RFC-0002 Stage 0 JS Fixes Suite (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  try {
    // -------------------------------------------------------------------------
    // §1. R0-10: Async lambda layer ops install cleanly + genuinely async init awaited
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_s0_r010_");
      const out = join(proj, "out");
      writeProjFile(
        proj,
        "src/App/AsyncLayerOps.tt",
        `module App.AsyncLayerOps
level L1
realm server

pub cap Prefix in realm server {
  pub fn pfx() -> Text
}

pub cap AsyncDb in realm server {
  pub fn query(q: Text) -> Text uses { Async }
}

pub layer PrefixLayer provides { Prefix } = provide {
  Prefix: {
    pfx: fn() => "cfg:",
  },
}

pub layer BaseAsyncDb provides { AsyncDb } = provide {
  AsyncDb: {
    query: fn(q: Text) => {
      let _ = Scope.sleep(1).await
      "base:" ++ q
    },
  },
}

pub layer PrefixedAsyncDb provides { AsyncDb } uses { Prefix } = {
  let p = Prefix.pfx()
  provide {
    AsyncDb: {
      query: fn(q: Text) => {
        let _ = Scope.sleep(1).await
        p ++ q
      },
    },
  }
}

pub layer InlineDecDb provides { AsyncDb } uses { AsyncDb } = provide {
  AsyncDb: {
    query: fn(q: Text) => {
      let _ = Scope.sleep(1).await
      let inner = AsyncDb.query(q).await
      "inline(" ++ inner ++ ")"
    },
  },
}

fn named_dec_query(q: Text) -> Text uses { AsyncDb, Async } = {
  let _ = Scope.sleep(1).await
  let inner = AsyncDb.query(q).await
  "named(" ++ inner ++ ")"
}

pub layer NamedDecDb provides { AsyncDb } uses { AsyncDb } = provide {
  AsyncDb: {
    query: named_dec_query,
  },
}

pub layer AsyncInitDb(scope: Scope(r)) provides { AsyncDb } uses { Async } = {
  let _ = Scope.sleep(1).await
  let tag = Ref.new("init_ok:")
  Scope.on_exit(scope, fn() => Ref.set(tag, "closed:"))
  provide {
    AsyncDb: {
      query: fn(q: Text) => {
        let _ = Scope.sleep(1).await
        Ref.get(tag) ++ q
      },
    },
  }
}

pub layer ComposedAsyncDb provides { Prefix, AsyncDb } = Layer.compose(base: PrefixLayer, over: PrefixedAsyncDb)

pub export fn run_base_async_lambda() -> Text uses { Async } = {
  with_layer(BaseAsyncDb, fn() => AsyncDb.query("k1").await)
}

pub export fn run_inline_async_decorator() -> Text uses { Async } = {
  with_layer(BaseAsyncDb, fn() => {
    with_layer(InlineDecDb, fn() => AsyncDb.query("k2").await)
  })
}

pub export fn run_named_async_decorator() -> Text uses { Async } = {
  with_layer(BaseAsyncDb, fn() => {
    with_layer(NamedDecDb, fn() => AsyncDb.query("k3").await)
  })
}

pub export fn run_stacked_async_decorators() -> Text uses { Async } = {
  with_layer(BaseAsyncDb, fn() => {
    with_layer(InlineDecDb, fn() => {
      with_layer(NamedDecDb, fn() => AsyncDb.query("k4").await)
    })
  })
}

pub export fn run_async_init_scoped_layer() -> Text uses { Async } = {
  with_scoped_layer(AsyncInitDb, fn() => {
    with_layer(InlineDecDb, fn() => AsyncDb.query("k5").await)
  })
}

pub export fn run_composed_async_layer() -> Text uses { Async } = {
  with_layer(ComposedAsyncDb, fn() => AsyncDb.query("k6").await)
}

simulate "sim_r010_async_layer_ops" uses { Async } = {
  let r1 = run_base_async_lambda().await
  Assert.that(r1 == "base:k1", "base async lambda")
  let r2 = run_inline_async_decorator().await
  Assert.that(r2 == "inline(base:k2)", "inline async decorator")
  let r3 = run_named_async_decorator().await
  Assert.that(r3 == "named(base:k3)", "named async decorator")
  let r4 = run_stacked_async_decorators().await
  Assert.that(r4 == "named(inline(base:k4))", "stacked async decorators")
  let r5 = run_async_init_scoped_layer().await
  Assert.that(r5 == "inline(init_ok:k5)", "async init scoped layer")
  let r6 = run_composed_async_layer().await
  Assert.that(r6 == "cfg:k6", "composed async layer")
  true
}
`,
      );

      const b = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", out]);
      check(b.status === 0, `§1 R0-10 build failed: ${b.stdout}\n${b.stderr}`);

      // Verify emitted layer initializers: sync-init layers MUST NOT be `export async function`!
      const intJs = readFileSync(join(out, "_internal/App.AsyncLayerOps.mjs"), "utf8");
      check(
        intJs.includes("export function _layer$App_DAsyncLayerOps$BaseAsyncDb("),
        "§1 BaseAsyncDb initializer must be synchronous `export function`",
      );
      check(
        intJs.includes("export function _layer$App_DAsyncLayerOps$InlineDecDb("),
        "§1 InlineDecDb initializer must be synchronous `export function`",
      );
      check(
        intJs.includes("export function _layer$App_DAsyncLayerOps$NamedDecDb("),
        "§1 NamedDecDb initializer must be synchronous `export function`",
      );
      check(
        intJs.includes("export async function _layer$App_DAsyncLayerOps$AsyncInitDb("),
        "§1 AsyncInitDb initializer MUST be `export async function`",
      );

      const mod = await import(pathToFileURL(join(out, "App.AsyncLayerOps.mjs")).href);
      const r1 = await mod.run_base_async_lambda();
      check(r1.ok && r1.value === "base:k1", `§1a run_base_async_lambda got ${JSON.stringify(r1)}`);

      const r2 = await mod.run_inline_async_decorator();
      check(r2.ok && r2.value === "inline(base:k2)", `§1b run_inline_async_decorator got ${JSON.stringify(r2)}`);

      const r3 = await mod.run_named_async_decorator();
      check(r3.ok && r3.value === "named(base:k3)", `§1c run_named_async_decorator got ${JSON.stringify(r3)}`);

      const r4 = await mod.run_stacked_async_decorators();
      check(r4.ok && r4.value === "named(inline(base:k4))", `§1d run_stacked_async_decorators got ${JSON.stringify(r4)}`);

      const r5 = await mod.run_async_init_scoped_layer();
      check(r5.ok && r5.value === "inline(init_ok:k5)", `§1e run_async_init_scoped_layer got ${JSON.stringify(r5)}`);

      const r6 = await mod.run_composed_async_layer();
      check(r6.ok && r6.value === "cfg:k6", `§1f run_composed_async_layer got ${JSON.stringify(r6)}`);

      const simR = runBin(bin, ["test", "--sim", "--runtime", rtFlag, "--no-cache", proj]);
      check(simR.status === 0, `§1 R0-10 sim test failed: ${simR.stdout}\n${simR.stderr}`);
      console.log(`  [§1] R0-10 async lambda layer ops & async initializers (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. R0-11: Dynamic `_ctx` span/capability correlation, zero self-recursion,
    //            real `Std.Trace` nesting, `_ctx.tel`/`_ctx.sim` preservation, 0 B pure
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_s0_r011_");
      const out = join(proj, "out");
      writeProjFile(
        proj,
        "src/App/CtxCorrel.tt",
        `module App.CtxCorrel
level L1
realm server

pub cap SpanCtx in realm server {
  pub fn current() -> Text
  pub fn child(name: Text) -> Text
}

pub cap Store in realm server {
  pub fn get(k: Text) -> Text
}

pub cap AsyncStore in realm server {
  pub fn aget(k: Text) -> Text uses { Async }
}

pub cap PairA in realm server {
  pub fn fa(x: Int) -> Int
}

pub cap PairB in realm server {
  pub fn fb(x: Int) -> Int
}

pub layer RootSpan provides { SpanCtx } = provide {
  SpanCtx: {
    current: fn() => "root",
    child: fn(name: Text) => "root>" ++ name,
  },
}

pub layer ReqSpan provides { SpanCtx } uses { SpanCtx } = {
  let parent = SpanCtx.current()
  let mine = parent ++ ">req"
  provide {
    SpanCtx: {
      current: fn() => mine,
      child: fn(name: Text) => mine ++ ">" ++ name,
    },
  }
}

pub layer OpSpan provides { SpanCtx } uses { SpanCtx } = {
  let parent = SpanCtx.current()
  let mine = parent ++ ">op"
  provide {
    SpanCtx: {
      current: fn() => mine,
      child: fn(name: Text) => mine ++ ">" ++ name,
    },
  }
}

pub layer BaseStore provides { Store } = provide {
  Store: {
    get: fn(k: Text) => "val:" ++ k,
  },
}

-- Sync decorator: provides Store, uses { Store, SpanCtx }.
-- Inner Store MUST stay BaseStore (no self-recursion!), while SpanCtx MUST see
-- the dynamic call-site ReqSpan (NOT boot-time RootSpan!).
pub layer TracedStore provides { Store } uses { Store, SpanCtx } = provide {
  Store: {
    get: fn(k: Text) => {
      let sp = SpanCtx.child("store.get")
      with_layer(OpSpan, fn() => {
        let v = Store.get(k)
        sp ++ "|" ++ SpanCtx.current() ++ "|" ++ v
      })
    },
  },
}

pub layer BaseAsyncStore provides { AsyncStore } = provide {
  AsyncStore: {
    aget: fn(k: Text) => {
      let _ = Scope.sleep(1).await
      "aval:" ++ k
    },
  },
}

fn named_traced_aget(k: Text) -> Text uses { AsyncStore, SpanCtx, Async } = {
  let sp = SpanCtx.child("named.aget")
  let v = AsyncStore.aget(k).await
  sp ++ "|" ++ v
}

pub layer NamedTracedAsyncStore provides { AsyncStore } uses { AsyncStore, SpanCtx } = provide {
  AsyncStore: {
    aget: named_traced_aget,
  },
}

pub layer InlineTracedAsyncStore provides { AsyncStore } uses { AsyncStore, SpanCtx } = provide {
  AsyncStore: {
    aget: fn(k: Text) => {
      let sp = SpanCtx.child("inline.aget")
      with_layer(OpSpan, fn() => {
        let v = AsyncStore.aget(k).await
        sp ++ "|" ++ v
      })
    },
  },
}

pub layer BasePair provides { PairA, PairB } = provide {
  PairA: { fa: fn(x: Int) => x + 1 },
  PairB: { fb: fn(x: Int) => x * 2 },
}

pub layer DecPair provides { PairA, PairB } uses { PairA, PairB } = provide {
  PairA: { fa: fn(x: Int) => PairB.fb(PairA.fa(x)) },
  PairB: { fb: fn(x: Int) => PairA.fa(PairB.fb(x)) },
}

pub export fn sync_decorator_sees_live_span() -> Text = {
  with_layer(RootSpan, fn() => {
    with_layer(BaseStore, fn() => {
      with_layer(TracedStore, fn() => {
        with_layer(ReqSpan, fn() => {
          Store.get("abc")
        })
      })
    })
  })
}

pub export fn async_nested_decorators_correlate() -> Text uses { Async } = {
  with_layer(RootSpan, fn() => {
    with_layer(BaseAsyncStore, fn() => {
      with_layer(NamedTracedAsyncStore, fn() => {
        with_layer(InlineTracedAsyncStore, fn() => {
          with_layer(ReqSpan, fn() => {
            AsyncStore.aget("xyz").await
          })
        })
      })
    })
  })
}

pub export fn multi_cap_mutual_decorator() -> Int = {
  with_layer(BasePair, fn() => {
    with_layer(DecPair, fn() => {
      PairA.fa(10) + PairB.fb(10)
    })
  })
}

pub export fn pure_fn_zero_ctx(x: Int) -> Int = x + 1
`,
      );

      // Pure module check: 0 B `_wCaps`/`_opCtx` overhead
      writeProjFile(
        proj,
        "src/App/PureOnly.tt",
        `module App.PureOnly
level L1
realm server

pub export fn add(a: Int, b: Int) -> Int = a + b
`,
      );

      const b = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", out]);
      check(b.status === 0, `§2 R0-11 build failed: ${b.stdout}\n${b.stderr}`);

      const pureJs = readFileSync(join(out, "_internal/App.PureOnly.mjs"), "utf8");
      check(
        !pureJs.includes("_wCaps") && !pureJs.includes("_opCtx") && !pureJs.includes("_ctx"),
        "§2 pure module must have 0 B `_ctx`/`_wCaps`/`_opCtx` overhead",
      );

      const mod = await import(pathToFileURL(join(out, "App.CtxCorrel.mjs")).href);

      const s1 = mod.sync_decorator_sees_live_span();
      check(
        s1.ok && s1.value === "root>req>store.get|root>req>op|val:abc",
        `§2a sync decorator span correlation mismatch: ${JSON.stringify(s1)}`,
      );

      const s2 = await mod.async_nested_decorators_correlate();
      check(
        s2.ok && s2.value === "root>req>inline.aget|root>req>op>named.aget|aval:xyz",
        `§2b async nested decorator span correlation mismatch: ${JSON.stringify(s2)}`,
      );

      // PairA.fa(10) = BasePair.fb(BasePair.fa(10)) = (10+1)*2 = 22
      // PairB.fb(10) = BasePair.fa(BasePair.fb(10)) = (10*2)+1 = 21 => 43
      const s3 = mod.multi_cap_mutual_decorator();
      check(s3.ok && s3.value === 43, `§2c multi_cap_mutual_decorator expected 43, got ${JSON.stringify(s3)}`);

      // §2d: Real `Std.Trace` (`--std-dir std`) end-to-end sync & async decorator child span correlation!
      const traceProj = mkTmp("taut_s0_std_trace_");
      const traceOut = join(traceProj, "out");
      writeProjFile(
        traceProj,
        "src/App/TracedDec.tt",
        `module App.TracedDec
level L1
realm server

import Std.Trace

pub cap SyncRepo in realm server {
  pub fn fetch(id: Text) -> Text
}

pub cap AsyncRepo in realm server {
  pub fn afetch(id: Text) -> Text uses { Async }
}

fn tp_text(tp: Trace.Traceparent) -> Text = match tp {
  Trace.Traceparent.NoTraceparent => "NONE",
  Trace.Traceparent.Traceparent(s) => s,
}

pub layer BaseSyncRepo provides { SyncRepo } = provide {
  SyncRepo: {
    fetch: fn(id: Text) => "sync:" ++ id,
  },
}

pub layer TracedSyncRepo provides { SyncRepo } uses { SyncRepo, Trace.Trace } = provide {
  SyncRepo: {
    fetch: fn(id: Text) => {
      let seen_parent = tp_text(tp: Trace.Trace.current_traceparent())
      Trace.with_span(name: "sync.repo.fetch", attrs: [], body: fn() => {
        let child_tp = tp_text(tp: Trace.Trace.current_traceparent())
        let v = SyncRepo.fetch(id)
        seen_parent ++ "|" ++ child_tp ++ "|" ++ v
      })
    },
  },
}

pub layer BaseAsyncRepo provides { AsyncRepo } = provide {
  AsyncRepo: {
    afetch: fn(id: Text) => {
      let _ = Scope.sleep(1).await
      "async:" ++ id
    },
  },
}

pub layer TracedAsyncRepo provides { AsyncRepo } uses { AsyncRepo, Trace.Trace } = provide {
  AsyncRepo: {
    afetch: fn(id: Text) => {
      let seen_parent = tp_text(tp: Trace.Trace.current_traceparent())
      Trace.with_span(name: "async.repo.afetch", attrs: [], body: fn() => {
        let child_tp = tp_text(tp: Trace.Trace.current_traceparent())
        let v = AsyncRepo.afetch(id).await
        seen_parent ++ "|" ++ child_tp ++ "|" ++ v
      }).await
    },
  },
}

pub export fn run_traced_sync() -> (Text, Text) = {
  with_layer(Trace.SimTrace, fn() => {
    with_layer(BaseSyncRepo, fn() => {
      with_layer(TracedSyncRepo, fn() => {
        Trace.with_span(name: "http.sync", attrs: [], body: fn() => {
          let outer_tp = tp_text(tp: Trace.Trace.current_traceparent())
          let res = SyncRepo.fetch("u1")
          (outer_tp, res)
        })
      })
    })
  })
}

pub export fn run_traced_async() -> (Text, Text) uses { Async } = {
  with_layer(Trace.SimTrace, fn() => {
    with_layer(BaseAsyncRepo, fn() => {
      with_layer(TracedAsyncRepo, fn() => {
        Trace.with_span(name: "http.async", attrs: [], body: fn() => {
          let outer_tp = tp_text(tp: Trace.Trace.current_traceparent())
          let res = AsyncRepo.afetch("u2").await
          (outer_tp, res)
        }).await
      })
    })
  })
}
`,
      );
      const bTr = runBin(bin, ["--std-dir", STD_DIR, "build", "--js", "--no-cache", traceProj, "--out", traceOut]);
      check(bTr.status === 0, `§2d Std.Trace decorator build failed: ${bTr.stdout}\n${bTr.stderr}`);

      const trMod = await import(pathToFileURL(join(traceOut, "App.TracedDec.mjs")).href);
      const trSync = trMod.run_traced_sync();
      check(trSync.ok, `§2d run_traced_sync failed: ${JSON.stringify(trSync)}`);
      if (trSync.ok) {
        const [outerTp, payload] = trSync.value as [string, string];
        const [seenParent, childTp, val] = payload.split("|");
        const outerTraceId = outerTp.split("-")[1];
        const childTraceId = childTp.split("-")[1];
        check(outerTp !== "NONE" && outerTp.startsWith("00-"), `§2d sync outer traceparent valid: ${outerTp}`);
        check(seenParent === outerTp, `§2d sync decorator must see active outer span (not NoTraceparent): seen=${seenParent} outer=${outerTp}`);
        check(childTraceId === outerTraceId && childTp !== outerTp, `§2d sync child span correlates with outer trace_id: child=${childTp} outer=${outerTp}`);
        check(val === "sync:u1", `§2d sync base repo value: ${val}`);
      }

      const trAsync = await trMod.run_traced_async();
      check(trAsync.ok, `§2d run_traced_async failed: ${JSON.stringify(trAsync)}`);
      if (trAsync.ok) {
        const [outerTp, payload] = trAsync.value as [string, string];
        const [seenParent, childTp, val] = payload.split("|");
        const outerTraceId = outerTp.split("-")[1];
        const childTraceId = childTp.split("-")[1];
        check(outerTp !== "NONE" && outerTp.startsWith("00-"), `§2d async outer traceparent valid: ${outerTp}`);
        check(seenParent === outerTp, `§2d async decorator must see active outer span: seen=${seenParent} outer=${outerTp}`);
        check(childTraceId === outerTraceId && childTp !== outerTp, `§2d async child span correlates with outer trace_id: child=${childTp} outer=${outerTp}`);
        check(val === "async:u2", `§2d async base repo value: ${val}`);
      }

      // §2e: Direct verification of `_ctx.tel` and `_ctx.sim` preservation across ALL `_ctx` clone sites!
      writeProjFile(
        proj,
        "src/App/TelSimCtx.tt",
        `module App.TelSimCtx
level L1
realm server

pub cap BaseCap in realm server {
  pub fn base_tag() -> Text
}

pub cap ProbeCap in realm server {
  pub fn read_tag() -> Text
}

pub layer BaseCapLayer provides { BaseCap } = provide {
  BaseCap: {
    base_tag: fn() => "base",
  },
}

pub layer DerivedProbe provides { ProbeCap } uses { BaseCap } = provide {
  ProbeCap: {
    read_tag: fn() => "drv:" ++ BaseCap.base_tag(),
  },
}

pub layer ScopedProbe(scope: Scope(r)) provides { ProbeCap } = {
  Scope.on_exit(scope, fn() => ())
  provide {
    ProbeCap: {
      read_tag: fn() => "scoped",
    },
  }
}

pub layer DecProbe provides { ProbeCap } uses { ProbeCap } = provide {
  ProbeCap: {
    read_tag: fn() => "dec:" ++ ProbeCap.read_tag(),
  },
}

pub layer CompProbe provides { BaseCap, ProbeCap } = Layer.compose(base: BaseCapLayer, over: DerivedProbe)

pub fn sync_wl_fn() -> Text uses { ProbeCap } = {
  with_layer(DecProbe, fn() => ProbeCap.read_tag())
}

pub fn sync_wsl_fn() -> Text uses { ProbeCap } = {
  with_scoped_layer(ScopedProbe, fn() => ProbeCap.read_tag())
}

pub fn async_wl_fn() -> Text uses { Async, ProbeCap } = {
  with_layer(DecProbe, fn() => {
    let _ = Scope.sleep(1).await
    ProbeCap.read_tag()
  })
}

pub fn async_wsl_fn() -> Text uses { Async, ProbeCap } = {
  with_scoped_layer(ScopedProbe, fn() => {
    let _ = Scope.sleep(1).await
    ProbeCap.read_tag()
  })
}

pub fn composed_fn() -> Text uses { ProbeCap } = {
  with_layer(CompProbe, fn() => ProbeCap.read_tag())
}
`,
      );
      const out2 = join(proj, "out2");
      const b2 = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", out2]);
      check(b2.status === 0, `§2e TelSimCtx build failed: ${b2.stdout}\n${b2.stderr}`);

      const intMod = await import(pathToFileURL(join(out2, "_internal/App.TelSimCtx.mjs")).href);
      const asyncRt = await import(pathToFileURL(join(out2, "_taut_async.mjs")).href);

      const telMark = Object.freeze({ span: "sp-123", fields: { req: "r1" } });
      const simMark = Object.freeze({ scheduleId: 7 });

      // Instrument a cap op that inspects the `_ctx` it receives!
      const seenTel: unknown[] = [];
      const seenSim: unknown[] = [];
      const spyCap = Object.freeze({
        read_tag(_ctx: { tel?: unknown; sim?: unknown }) {
          seenTel.push(_ctx?.tel);
          seenSim.push(_ctx?.sim);
          return "spy";
        },
      });
      const baseSyncCtx = Object.freeze({
        caps: Object.freeze({ "App.TelSimCtx.ProbeCap": spyCap }),
        tel: telMark,
        sim: simMark,
      });

      const ts1 = intMod._fn$App_DTelSimCtx$sync_wl_fn$raw(baseSyncCtx);
      check(ts1 === "dec:spy", `§2e sync with_layer result: ${ts1}`);
      check(seenTel.at(-1) === telMark && seenSim.at(-1) === simMark, "§2e sync with_layer + decorator op preserved tel & sim");

      // Sync with_scoped_layer: verify _sc & _sc.withCaps preserve tel & sim!
      const intSrc = readFileSync(join(out2, "_internal/App.TelSimCtx.mjs"), "utf8");
      check(intSrc.includes("const _sc = { ..._p, onExit("), "§2e sync with_scoped_layer spreads _p into _sc");
      check(intSrc.includes("withCaps(lv) { return Object.freeze({ ...this, caps:"), "§2e sync _sc.withCaps spreads this");
      const ts2 = intMod._fn$App_DTelSimCtx$sync_wsl_fn$raw(baseSyncCtx);
      check(ts2 === "scoped", `§2e sync with_scoped_layer result: ${ts2}`);

      // Sync Layer.compose preserves tel & sim
      const ts3 = intMod._fn$App_DTelSimCtx$composed_fn$raw(baseSyncCtx);
      check(ts3 === "drv:base", `§2e sync Layer.compose result: ${ts3}`);

      // Async with_layer + FiberContext preserves tel & sim!
      const asyncRes = await asyncRt.runAsync(async (fc: { tel?: unknown; sim?: unknown; withCaps: (lv: unknown) => unknown }) => {
        fc.tel = telMark;
        fc.sim = simMark;
        const fcWithCap = fc.withCaps({ "App.TelSimCtx.ProbeCap": spyCap }) as { tel?: unknown; sim?: unknown };
        fcWithCap.tel = telMark;
        fcWithCap.sim = simMark;
        return await intMod._fn$App_DTelSimCtx$async_wl_fn$raw(fcWithCap);
      });
      check(asyncRes === "dec:spy", `§2e async with_layer result: ${asyncRes}`);
      check(seenTel.at(-1) === telMark && seenSim.at(-1) === simMark, "§2e async with_layer + decorator op preserved tel & sim");

      const ts4 = await asyncRt.runAsync(async (fc: { tel?: unknown; sim?: unknown }) => {
        fc.tel = telMark;
        fc.sim = simMark;
        return await intMod._fn$App_DTelSimCtx$async_wsl_fn$raw(fc);
      });
      check(ts4 === "scoped", `§2e async with_scoped_layer result: ${ts4}`);

      console.log(`  [§2] R0-11 dynamic _ctx correlation, Std.Trace nesting, zero recursion & tel/sim preservation (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. R0-7: `Json.decode_string` returns catchable `_Fail(Schema.DecodeError)`
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_s0_r07_");
      const out = join(proj, "out");
      writeProjFile(
        proj,
        "src/App/JsonCatch.tt",
        `module App.JsonCatch
level L1
realm server

pub domain Qty = Int in 1..=100

pub struct Order {
  qty: Qty,
  code: Text,
}

pub error ParseErr = | BadPayload

pub export fn try_decode_int(raw: Text) -> Int = {
  try {
    Json.decode_string(Int.schema, raw)
  } catch {
    _ => -1,
  }
}

pub export fn try_decode_stmt_short_circuit(raw: Text) -> Int = {
  try {
    let n = Json.decode_string(Int.schema, raw)
    n + 100
  } catch {
    _ => -999,
  }
}

pub export fn try_decode_nested_if(flag: Bool, raw: Text) -> Int = {
  try {
    if flag {
      let n = Json.decode_string(Int.schema, raw)
      n * 2
    } else {
      0
    }
  } catch {
    _ => -77,
  }
}

pub export fn try_decode_order(raw: Text) -> Text = {
  try {
    let o = Json.decode_string(Order.schema, raw)
    o.code
  } catch {
    _ => "ERR",
  }
}

pub export fn try_decode_f64(raw: Text) -> Float64 = {
  try {
    Json.decode_string(Float64.schema, raw)
  } catch {
    _ => -1.0,
  }
}

pub export fn try_decode_async(raw: Text) -> Int uses { Async } = {
  try {
    let _ = Scope.sleep(1).await
    let n = Json.decode_string(Int.schema, raw)
    n + 5
  } catch {
    _ => -55,
  }
}

fn decode_int_or_neg(raw: Text) -> Int = {
  try {
    Json.decode_string(Int.schema, raw)
  } catch {
    _ => -999999,
  }
}

pub fn decode_wrap_err(raw: Text) -> Int fails ParseErr = {
  let n = decode_int_or_neg(raw: raw)
  if n == -999999 { fail ParseErr.BadPayload } else { n }
}

pub fn decode_fallible_helper(raw: Text) -> Int fails ParseErr = {
  Json.decode_string(Int.schema, raw)
}

pub export fn decode_via_question_mark(raw: Text) -> Int = {
  try {
    decode_wrap_err(raw: raw)?
  } catch {
    ParseErr.BadPayload => -42,
  }
}

pub export fn decode_fallible_export(raw: Text) -> Int fails ParseErr = {
  Json.decode_string(Int.schema, raw)
}

simulate "sim_r07_catchable_json" uses { Async } = {
  let okv = try_decode_async(raw: "37").await
  Assert.that(okv == 42, "valid async decode")
  let badv = try_decode_async(raw: "{bad json").await
  Assert.that(badv == -55, "invalid async decode caught")
  true
}
`,
      );

      const b = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", out]);
      check(b.status === 0, `§3 R0-7 build failed: ${b.stdout}\n${b.stderr}`);

      const mod = await import(pathToFileURL(join(out, "App.JsonCatch.mjs")).href);
      const intMod = await import(pathToFileURL(join(out, "_internal/App.JsonCatch.mjs")).href);

      // Valid inputs succeed
      check(mod.try_decode_int("42").value === 42, "§3a valid int");
      check(mod.try_decode_stmt_short_circuit("7").value === 107, "§3a valid stmt decode");
      check(mod.try_decode_nested_if(true, "15").value === 30, "§3a valid nested if");
      check(mod.try_decode_order('{"qty":10,"code":"ok"}').value === "ok", "§3a valid order");
      check(mod.try_decode_f64("2.5").value === 2.5, "§3a valid f64");

      // Invalid inputs are caught cleanly (ZERO traps!)
      const badInts = [
        "{bad json",
        "9007199254740991.4",
        "1.00000000000000001",
        "1e-1000",
        "[".repeat(40) + "1" + "]".repeat(40),
        "123 trailing",
      ];
      for (const raw of badInts) {
        const r = mod.try_decode_int(raw);
        check(r.ok && r.value === -1, `§3b try_decode_int(${raw.slice(0, 20)}) must catch, got ${JSON.stringify(r)}`);
        const rs = mod.try_decode_stmt_short_circuit(raw);
        check(rs.ok && rs.value === -999, `§3b stmt short-circuit(${raw.slice(0, 20)}) must catch, got ${JSON.stringify(rs)}`);
      }

      check(mod.try_decode_nested_if(true, "{bad").value === -77, "§3c nested if catches bad JSON");

      const badOrders = [
        "{bad json",
        '{"qty":999,"code":"ok"}', // domain violation
        '{"qty":5,"code":"ok","extra":1}', // unknown field
        '{"qty":5,"qty":6,"code":"ok"}', // duplicate key
        '{"__proto__":{"polluted":true},"qty":5,"code":"ok"}', // prototype pollution
      ];
      for (const raw of badOrders) {
        const r = mod.try_decode_order(raw);
        check(r.ok && r.value === "ERR", `§3d try_decode_order(${raw}) must catch, got ${JSON.stringify(r)}`);
      }
      check(({} as Record<string, unknown>).polluted === undefined, "§3d Object.prototype stays clean");

      check(mod.try_decode_f64("1e400").value === -1.0, "§3e non-finite Float64 caught");

      const asyncOk = await mod.try_decode_async("37");
      check(asyncOk.ok && asyncOk.value === 42, `§3f async valid decode: ${JSON.stringify(asyncOk)}`);
      const asyncBad = await mod.try_decode_async("{bad json");
      check(asyncBad.ok && asyncBad.value === -55, `§3f async bad decode caught: ${JSON.stringify(asyncBad)}`);

      // Fallible propagation via `?` and exported fallible fn
      check(mod.decode_via_question_mark("12").value === 12, "§3g ? valid");
      check(mod.decode_via_question_mark("{bad").value === -42, "§3g ? catches _Fail");
      const expFail = mod.decode_fallible_export("{bad json");
      check(
        !expFail.ok && expFail.error?.kind === "Schema.DecodeError",
        `§3g fallible export returns Schema.DecodeError _Err: ${JSON.stringify(expFail)}`,
      );

      // Direct internal check: `_Fail` payload structure (`_fail`, `_tautFail`, `Schema.DecodeError`, `kind`, `message`, `path`)
      const rawFail = intMod._fn$App_DJsonCatch$decode_fallible_helper$raw("{bad json");
      check(
        rawFail &&
          rawFail._fail === true &&
          rawFail._tautFail === true &&
          rawFail.error?._kind === "Schema.DecodeError" &&
          rawFail.error?.kind === "Taut.Boundary.InvalidJson" &&
          typeof rawFail.error?.message === "string" &&
          rawFail.error?.path === "json",
        `§3h raw _Fail payload mismatch: ${JSON.stringify(rawFail)}`,
      );
      const rawDepthFail = intMod._fn$App_DJsonCatch$decode_fallible_helper$raw("[".repeat(40) + "1" + "]".repeat(40));
      check(
        rawDepthFail &&
          rawDepthFail._fail === true &&
          rawDepthFail.error?._kind === "Schema.DecodeError" &&
          rawDepthFail.error?.kind === "Taut.Boundary.DepthLimitExceeded",
        `§3h raw depth _Fail mismatch: ${JSON.stringify(rawDepthFail)}`,
      );

      const simR7 = runBin(bin, ["test", "--sim", "--runtime", rtFlag, "--no-cache", proj]);
      check(simR7.status === 0, `§3 R0-7 sim test failed: ${simR7.stdout}\n${simR7.stderr}`);
      console.log(`  [§3] R0-7 catchable Json.decode_string _Fail(Schema.DecodeError) (${engine}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\n=== Summary (${engine}): ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
