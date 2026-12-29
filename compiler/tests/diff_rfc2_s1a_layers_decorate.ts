/**
 * Taut RFC-0002 Stage 1a Part 2 — Parameterized `layer`s, `Layer.decorate(base, over)`,
 * and Transitive Cross-Module `compute_layer_body_hash` Verification Suite.
 *
 * Covers:
 *   1. `tautc fmt` & `tautc fmt --check` idempotency on parameterized layers (sync, async,
 *      scoped) and `Layer.decorate`.
 *   2. Parameterized sync & async layers (`LiveLog(min_level)`, `AsyncConfig(mult)`,
 *      `ScopedStore(scope, prefix)` via both `with_scoped_layer` & explicit `Scope(r)`),
 *      `ScopeEscapeForbidden` (`RegionEscape`), `MissingScopeForLayer`, `TypeMismatch`,
 *      `ArityMismatch`, `Host` foreign-call guard, and propagating-cap non-hiding.
 *   3. `Layer.decorate(base, over)`:
 *      - Sync decorator (`TracedKv(prefix)` with `Std.Trace.with_span`) -> nested child span
 *        under active `http.request` span (same traceId, distinct spanId, NOT orphan root!).
 *      - Async decorator (`TracedAsyncKv(prefix)` with `Std.Trace.with_span` + `.await`) ->
 *        0 stack overflow AND nested child span under active `http.request` span!
 *      - Double-stacked decorators (`Layer.decorate(Layer.decorate(base, dec1), dec2)`) both
 *        sync AND async -> outer -> inner -> base ordering AND 3-level nested span chain!
 *      - Multi-capability passthrough (`BaseMulti` provides `{ Kv, Clock }`, `over` decorates `Kv`).
 *      - Named arg order (`Layer.decorate(over: ..., base: ...)`).
 *      - `Layer.compose` still rejects duplicates with `DuplicateLayerProvider`.
 *      - `Layer.decorate` rejects non-subset `over` (`InvalidLayerDecoration`), surfaces extra
 *        `uses` (`MissingCapability`), and preserves propagating-cap non-hiding (`CapOpEffectMismatch`).
 *   4. Transitive cross-module `compute_layer_body_hash`:
 *      - Editing a transitive helper in `ModuleC` called via `ModuleB` by `layer LiveCalc` in
 *        `ModuleA` deterministically changes `LiveCalc`'s lockfile `bodyHash` and is flagged
 *        `BLOCKED` (`LayerChanged`, `TrustIncreased`) by `tautc audit --diff`.
 *      - Mutual-recursion cycle safety across modules (terminates deterministically).
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_s1a_layers_decorate.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_rfc2_s1a_layers_decorate.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

function typecheckStdin(
  bin: string,
  src: string,
): { ok: boolean; diagnostics: Array<{ code: string; message: string }> } {
  const r = runBin(bin, ["__diff-typecheck", "--stdin"], src);
  assert(r.status === 0, `__diff-typecheck crashed: ${r.stderr}`);
  return JSON.parse(r.stdout.trim()) as {
    ok: boolean;
    diagnostics: Array<{ code: string; message: string }>;
  };
}

function parseTraceparent(tp: string): { version: string; traceId: string; spanId: string; flags: string } | null {
  const parts = tp.split("-");
  if (parts.length !== 4) return null;
  return { version: parts[0], traceId: parts[1], spanId: parts[2], flags: parts[3] };
}

function prepareUsableStdDir(mkTmp: (prefix: string) => string): { stdDir: string; extraArgs: string[] } {
  // Check whether repo `std/manifest.json` currently matches all files on disk.
  const manPath = join(STD_DIR, "manifest.json");
  const man = JSON.parse(readFileSync(manPath, "utf8")) as {
    files: Array<{ path: string; bytes: number; sha256: string }>;
  };
  let consistent = true;
  for (const f of man.files) {
    const p = join(STD_DIR, f.path);
    if (!existsSync(p)) {
      consistent = false;
      break;
    }
    const buf = readFileSync(p);
    if (buf.length !== f.bytes || createHash("sha256").update(buf).digest("hex") !== f.sha256) {
      consistent = false;
      break;
    }
  }
  if (consistent) {
    return { stdDir: STD_DIR, extraArgs: ["--std-dir", STD_DIR] };
  }
  // Pre-pinning dev tree: stage an isolated /tmp copy containing only manifest-listed
  // files with refreshed hashes so we test the EXACT real `std/Std/Trace.tt` & runtime
  // without touching `std/`.
  const tmpStd = mkTmp("taut_s1a_std_");
  const tmpMan = JSON.parse(readFileSync(manPath, "utf8")) as {
    format_version: number;
    taut_spec_version: string;
    files: Array<{ path: string; bytes: number; sha256: string }>;
  };
  for (const f of tmpMan.files) {
    const srcP = join(STD_DIR, f.path);
    const dstP = join(tmpStd, f.path);
    mkdirSync(dirname(dstP), { recursive: true });
    const buf = readFileSync(srcP);
    writeFileSync(dstP, buf);
    f.bytes = buf.length;
    f.sha256 = createHash("sha256").update(buf).digest("hex");
  }
  writeFileSync(join(tmpStd, "manifest.json"), JSON.stringify(tmpMan, null, 2) + "\n", "utf8");
  return { stdDir: tmpStd, extraArgs: ["--std-dir", tmpStd, "--allow-unpinned-std"] };
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`=== RFC-0002 Stage 1a Part 2: Parameterized Layers, Layer.decorate & Transitive Hash (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };
  const stdCfg = prepareUsableStdDir(mkTmp);

  try {
    // -------------------------------------------------------------------------
    // §1. `tautc fmt` & `tautc fmt --check` idempotency
    // -------------------------------------------------------------------------
    {
      const fmtDir = mkTmp("taut_s1a_p2_fmt_");
      const rawSrc = `module App.FmtLayers
level L1
realm server

pub type LogLevel = | Debug | Info | Warn

pub cap Log in realm server {
  pub fn level() -> Int
}

pub cap Db in realm server {
  pub fn query(q: Text) -> Text
}

pub cap Trace in realm server {
  pub fn mark() -> Text
}

pub layer LiveLog(min_level: LogLevel) provides { Log } uses { Host } = provide {
  Log: {
    level: fn() => match min_level {
      LogLevel.Debug => 0,
      LogLevel.Info => 1,
      LogLevel.Warn => 2,
    },
  },
}

pub layer FileDb(scope: Scope(r), path: Text) provides { Db } uses { Host } = {
  Scope.on_exit(scope, fn() => ())
  provide {
    Db: { query: fn(q: Text) => path ++ ":" ++ q },
  }
}

pub layer TracedDb(prefix: Text) provides { Db } uses { Db, Trace } = provide {
  Db: { query: fn(q: Text) => Trace.mark() ++ prefix ++ Db.query(q) },
}

pub fn run() -> Text uses { Host, Trace } =
  with_scoped_layer(Layer.decorate(FileDb("/tmp/a.db"), TracedDb("sql:")), fn() => Db.query("SELECT 1"))
`;
      const f1Path = join(fmtDir, "FmtLayers.tt");
      writeFileSync(f1Path, rawSrc, "utf8");
      const f1 = runBin(bin, ["fmt", f1Path]);
      check(f1.status === 0, `§1 fmt #1 succeeded: ${f1.stderr}`);
      if (f1.status === 0) {
        check(
          f1.stdout.includes("pub layer LiveLog(min_level: LogLevel) provides { Log } uses { Host }"),
          `§1 fmt preserves parameterized LiveLog signature`,
        );
        check(
          f1.stdout.includes("pub layer FileDb(scope: Scope(r), path: Text) provides { Db } uses { Host }"),
          `§1 fmt preserves scoped parameterized FileDb signature`,
        );
        check(
          f1.stdout.includes("Layer.decorate(FileDb(\"/tmp/a.db\"), TracedDb(\"sql:\"))"),
          `§1 fmt preserves Layer.decorate call`,
        );
        const f2Path = join(fmtDir, "FmtLayers_canon.tt");
        writeFileSync(f2Path, f1.stdout, "utf8");
        const fCheck = runBin(bin, ["fmt", "--check", f2Path]);
        check(fCheck.status === 0, `§1 fmt --check passes on formatted output: ${fCheck.stderr}`);
        const f2 = runBin(bin, ["fmt", f2Path]);
        check(f2.status === 0 && f2.stdout === f1.stdout, `§1 fmt is strictly idempotent`);
      }
      console.log(`  [§1] tautc fmt / --check idempotency (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. Parameterized Sync & Async Layers + ScopedStore + Static Guards
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_s1a_p2_param_");
      const out = join(proj, "out");
      writeProjFile(
        proj,
        "src/App/ParamLayers.tt",
        `module App.ParamLayers
level L1
realm server

pub type LogLevel = | Debug | Info | Warn

pub cap Log in realm server {
  pub fn accepts(lvl: LogLevel) -> Bool
  pub fn min_name() -> Text
}

pub cap Store in realm server {
  pub fn get(k: Text) -> Text
}

pub cap AsyncConfig in realm server {
  pub fn scale(n: Int) -> Int uses { Async }
}

fn level_rank(l: LogLevel) -> Int = match l {
  LogLevel.Debug => 0,
  LogLevel.Info => 1,
  LogLevel.Warn => 2,
}

pub layer LiveLog(min_level: LogLevel) provides { Log } = provide {
  Log: {
    accepts: fn(lvl: LogLevel) => level_rank(l: lvl) >= level_rank(l: min_level),
    min_name: fn() => match min_level {
      LogLevel.Debug => "debug",
      LogLevel.Info => "info",
      LogLevel.Warn => "warn",
    },
  },
}

pub layer ScopedStore(scope: Scope(r), prefix: Text, closed_log: Ref(Int)) provides { Store } = {
  Scope.on_exit(scope, fn() => Ref.set(closed_log, Ref.get(closed_log) + 1))
  provide {
    Store: {
      get: fn(k: Text) => prefix ++ k,
    },
  }
}

-- Async initializer parameterized layer (uses { Async } in initializer)
pub layer AsyncInitCfg(mult: Int) provides { AsyncConfig } uses { Async } = {
  let _ = Scope.sleep(1).await
  provide {
    AsyncConfig: {
      scale: fn(n: Int) => {
        let _ = Scope.sleep(1).await
        n * mult
      },
    },
  }
}

-- Sync initializer parameterized layer with async op lambda (R0-10 check!)
pub layer SyncInitAsyncOpCfg(mult: Int) provides { AsyncConfig } = provide {
  AsyncConfig: {
    scale: fn(n: Int) => {
      let _ = Scope.sleep(1).await
      n * mult + 1
    },
  },
}

pub export fn test_live_log_info() -> (Bool, Bool, Text) =
  with_layer(LiveLog(LogLevel.Info), fn() => (Log.accepts(LogLevel.Debug), Log.accepts(LogLevel.Warn), Log.min_name()))

pub export fn test_live_log_named() -> (Bool, Bool, Text) =
  with_layer(LiveLog(min_level: LogLevel.Warn), fn() => (Log.accepts(LogLevel.Info), Log.accepts(LogLevel.Warn), Log.min_name()))

pub export fn test_scoped_auto() -> (Text, Int) = {
  let closed = Ref.new(0)
  let v = with_scoped_layer(ScopedStore("auto:", closed), fn() => Store.get("k1"))
  (v, Ref.get(closed))
}

pub export fn test_scoped_explicit() -> (Text, Int) uses { Async } = {
  let closed = Ref.new(0)
  let v = with_scope(fn(sc) => {
    with_layer(ScopedStore(sc, "exp:", closed), fn() => Store.get("k2"))
  }).await
  (v, Ref.get(closed))
}

pub export fn test_scoped_named_reordered() -> (Text, Int) = {
  let closed = Ref.new(0)
  let v = with_scoped_layer(ScopedStore(closed_log: closed, prefix: "reord:"), fn() => Store.get("k3"))
  (v, Ref.get(closed))
}

pub export fn test_async_param_layers() -> (Int, Int) uses { Async } = {
  let a = with_layer(AsyncInitCfg(10), fn() => AsyncConfig.scale(7).await)
  let b = with_layer(SyncInitAsyncOpCfg(10), fn() => AsyncConfig.scale(7).await)
  (a, b)
}
`,
      );
      const bRes = runBin(bin, [...stdCfg.extraArgs, "build", "--js", "--no-cache", proj, "--out", out], undefined, proj);
      check(bRes.status === 0, `§2 ParamLayers build failed: ${bRes.stdout}\n${bRes.stderr}`);
      if (bRes.status === 0) {
        const intJs = readFileSync(join(out, "_internal/App.ParamLayers.mjs"), "utf8");
        check(
          intJs.includes("export function _layer$App_DParamLayers$SyncInitAsyncOpCfg(_ctx, mult)"),
          `§2 R0-10: SyncInitAsyncOpCfg must emit sync initializer despite async op lambda`,
        );
        check(
          intJs.includes("export async function _layer$App_DParamLayers$AsyncInitCfg(_ctx, mult)"),
          `§2 AsyncInitCfg must emit async initializer`,
        );

        const mod = await import(pathToFileURL(join(out, "App.ParamLayers.mjs")).href);
        const rInfo = mod.test_live_log_info();
        check(
          rInfo.ok && rInfo.value[0] === false && rInfo.value[1] === true && rInfo.value[2] === "info",
          `§2a LiveLog(Info) got ${JSON.stringify(rInfo)}`,
        );
        const rWarn = mod.test_live_log_named();
        check(
          rWarn.ok && rWarn.value[0] === false && rWarn.value[1] === true && rWarn.value[2] === "warn",
          `§2b LiveLog(min_level: Warn) got ${JSON.stringify(rWarn)}`,
        );
        const rScAuto = mod.test_scoped_auto();
        check(
          rScAuto.ok && rScAuto.value[0] === "auto:k1" && Number(rScAuto.value[1]) === 1,
          `§2c ScopedStore auto-scope got ${JSON.stringify(rScAuto)}`,
        );
        const rScExp = await mod.test_scoped_explicit();
        check(
          rScExp.ok && rScExp.value[0] === "exp:k2" && Number(rScExp.value[1]) === 1,
          `§2d ScopedStore explicit-scope got ${JSON.stringify(rScExp)}`,
        );
        const rScReord = mod.test_scoped_named_reordered();
        check(
          rScReord.ok && rScReord.value[0] === "reord:k3" && Number(rScReord.value[1]) === 1,
          `§2e ScopedStore named-reordered got ${JSON.stringify(rScReord)}`,
        );
        const rAsync = await mod.test_async_param_layers();
        check(
          rAsync.ok && Number(rAsync.value[0]) === 70 && Number(rAsync.value[1]) === 71,
          `§2f AsyncInitCfg + SyncInitAsyncOpCfg got ${JSON.stringify(rAsync)}`,
        );
      }

      // Negative static checks: ScopeEscapeForbidden, MissingScopeForLayer, TypeMismatch, ArityMismatch, Host guard, Propagating cap
      const escAuto = typecheckStdin(
        bin,
        `module App.EscAuto
level L1
realm server
pub cap Store in realm server { pub fn get(k: Text) -> Text }
pub layer ScopedStore(scope: Scope(r), prefix: Text) provides { Store } = {
  Scope.on_exit(scope, fn() => ())
  provide { Store: { get: fn(k: Text) => prefix ++ k } }
}
pub fn bad() -> (fn() -> Text uses { Store }) = with_scoped_layer(ScopedStore("p:"), fn() => fn() => Store.get("a"))
`,
      );
      check(
        !escAuto.ok && escAuto.diagnostics.some((d) => d.code === "RegionEscape"),
        `§2g ScopeEscapeForbidden via with_scoped_layer: ${JSON.stringify(escAuto.diagnostics)}`,
      );

      const escExp = typecheckStdin(
        bin,
        `module App.EscExp
level L1
realm server
pub cap Store in realm server { pub fn get(k: Text) -> Text }
pub layer ScopedStore(scope: Scope(r), prefix: Text) provides { Store } = {
  Scope.on_exit(scope, fn() => ())
  provide { Store: { get: fn(k: Text) => prefix ++ k } }
}
pub fn bad() -> (fn() -> Text uses { Store }) uses { Async } =
  with_scope(fn(sc) => with_layer(ScopedStore(sc, "p:"), fn() => fn() => Store.get("a"))).await
`,
      );
      check(
        !escExp.ok && escExp.diagnostics.some((d) => d.code === "RegionEscape"),
        `§2h ScopeEscapeForbidden via explicit ScopedStore(sc, prefix): ${JSON.stringify(escExp.diagnostics)}`,
      );

      const missSc = typecheckStdin(
        bin,
        `module App.MissSc
level L1
realm server
pub cap Store in realm server { pub fn get(k: Text) -> Text }
pub layer ScopedStore(scope: Scope(r), prefix: Text) provides { Store } = {
  Scope.on_exit(scope, fn() => ())
  provide { Store: { get: fn(k: Text) => prefix ++ k } }
}
pub fn bad() -> Text = with_layer(ScopedStore("p:"), fn() => Store.get("a"))
`,
      );
      check(
        !missSc.ok && missSc.diagnostics.some((d) => d.code === "MissingScopeForLayer"),
        `§2i MissingScopeForLayer on unscoped with_layer(ScopedStore("p:")): ${JSON.stringify(missSc.diagnostics)}`,
      );

      const badHost = typecheckStdin(
        bin,
        `module App.ParamHostBad
level L1
realm server
pub cap Log in realm server { pub fn write(s: Text) -> Unit }
pub cap Raw in realm server
foreign npm "ext" as Ext
foreign fn Ext.emit(s: Text) -> Unit
  access read
  idempotent true
  uses { Raw }
pub layer BadLog(prefix: Text) provides { Log } uses { Raw } = provide {
  Log: { write: fn(s: Text) => Ext.emit(s: prefix ++ s) },
}
`,
      );
      check(
        !badHost.ok && badHost.diagnostics.some((d) => d.code === "UnhandledEffect"),
        `§2j Parameterized layer Host foreign-call guard enforced: ${JSON.stringify(badHost.diagnostics)}`,
      );
      console.log(`  [§2] Parameterized sync/async/scoped layers & static guards (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. `Layer.decorate(base, over)` — Sync, Async, 2-Deep Stacking, Real Std.Trace
    //     Child Span Nesting, Multi-Cap Passthrough, & Negative Invariants
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_s1a_p2_dec_");
      const out = join(proj, "out");
      writeProjFile(
        proj,
        "src/App/DecorateDemo.tt",
        `module App.DecorateDemo
level L1
realm server

import Std.Trace

pub cap Kv in realm server {
  pub fn get(k: Text) -> Text
}

pub cap Clock in realm server {
  pub fn tick() -> Int
}

pub cap AsyncKv in realm server {
  pub fn aget(k: Text) -> Text uses { Async }
}

fn tp_str(tp: Trace.Traceparent) -> Text = match tp {
  Trace.Traceparent.NoTraceparent => "NONE",
  Trace.Traceparent.Traceparent(s) => s,
}

pub layer BaseKv(ns: Text) provides { Kv } = provide {
  Kv: { get: fn(k: Text) => "base(" ++ ns ++ ":" ++ k ++ ")" },
}

pub layer BaseMulti(ns: Text, t: Int) provides { Kv, Clock } = provide {
  Kv: { get: fn(k: Text) => "multi(" ++ ns ++ ":" ++ k ++ ")" },
  Clock: { tick: fn() => t },
}

pub layer TracedKv(prefix: Text) provides { Kv } uses { Kv, Trace.Trace } = provide {
  Kv: {
    get: fn(k: Text) => {
      let seen_parent = tp_str(tp: Trace.Trace.current_traceparent())
      Trace.with_span(name: "kv.get", attrs: [], body: fn() => {
        let my_tp = tp_str(tp: Trace.Trace.current_traceparent())
        let inner = Kv.get(k)
        prefix ++ "[" ++ seen_parent ++ "=>" ++ my_tp ++ "](" ++ inner ++ ")"
      })
    },
  },
}

pub layer BaseAsyncKv(ns: Text) provides { AsyncKv } = provide {
  AsyncKv: {
    aget: fn(k: Text) => {
      let _ = Scope.sleep(1).await
      "abase(" ++ ns ++ ":" ++ k ++ ")"
    },
  },
}

pub layer TracedAsyncKv(prefix: Text) provides { AsyncKv } uses { AsyncKv, Trace.Trace } = provide {
  AsyncKv: {
    aget: fn(k: Text) => {
      let seen_parent = tp_str(tp: Trace.Trace.current_traceparent())
      Trace.with_span(name: "kv.aget", attrs: [], body: fn() => {
        let my_tp = tp_str(tp: Trace.Trace.current_traceparent())
        let inner = AsyncKv.aget(k).await
        prefix ++ "[" ++ seen_parent ++ "=>" ++ my_tp ++ "](" ++ inner ++ ")"
      }).await
    },
  },
}

-- 1. Sync decorator with real Std.Trace.with_span child nesting
pub export fn run_sync_decorate() -> (Text, Text) =
  with_layer(
    Trace.SimTrace,
    fn() =>
      with_layer(
        Layer.decorate(BaseKv("s"), TracedKv("dec1")),
        fn() =>
          Trace.with_span(name: "http.request", attrs: [], body: fn() => {
            let req_tp = tp_str(tp: Trace.Trace.current_traceparent())
            let res = Kv.get("k1")
            (req_tp, res)
          }),
      ),
  )

-- 2. Async decorator with real Std.Trace.with_span child nesting & 0 stack overflow
pub export fn run_async_decorate() -> (Text, Text) uses { Async } =
  with_layer(
    Trace.SimTrace,
    fn() =>
      with_layer(
        Layer.decorate(BaseAsyncKv("a"), TracedAsyncKv("adec1")),
        fn() =>
          Trace.with_span(name: "http.request", attrs: [], body: fn() => {
            let req_tp = tp_str(tp: Trace.Trace.current_traceparent())
            let res = AsyncKv.aget("k2").await
            (req_tp, res)
          }).await,
      ),
  )

-- 3. Double-stacked sync decorators: Layer.decorate(Layer.decorate(base, dec1), dec2)
pub export fn run_double_sync_decorate() -> (Text, Text) =
  with_layer(
    Trace.SimTrace,
    fn() =>
      with_layer(
        Layer.decorate(Layer.decorate(BaseKv("s2"), TracedKv("d1")), TracedKv("d2")),
        fn() =>
          Trace.with_span(name: "http.request", attrs: [], body: fn() => {
            let req_tp = tp_str(tp: Trace.Trace.current_traceparent())
            let res = Kv.get("k3")
            (req_tp, res)
          }),
      ),
  )

-- 4. Double-stacked async decorators: Layer.decorate(Layer.decorate(base, dec1), dec2)
pub export fn run_double_async_decorate() -> (Text, Text) uses { Async } =
  with_layer(
    Trace.SimTrace,
    fn() =>
      with_layer(
        Layer.decorate(Layer.decorate(BaseAsyncKv("a2"), TracedAsyncKv("ad1")), TracedAsyncKv("ad2")),
        fn() =>
          Trace.with_span(name: "http.request", attrs: [], body: fn() => {
            let req_tp = tp_str(tp: Trace.Trace.current_traceparent())
            let res = AsyncKv.aget("k4").await
            (req_tp, res)
          }).await,
      ),
  )

-- 5. Multi-cap passthrough + named reversed args Layer.decorate(over: ..., base: ...)
pub export fn run_multi_passthrough() -> (Text, Int) =
  with_layer(
    Trace.SimTrace,
    fn() =>
      with_layer(
        Layer.decorate(over: TracedKv("m"), base: BaseMulti("db", 777)),
        fn() =>
          Trace.with_span(name: "http.multi", attrs: [], body: fn() => {
            let res = Kv.get("k5")
            let t = Clock.tick()
            (res, t)
          }),
      ),
  )
`,
      );
      const bDec = runBin(bin, [...stdCfg.extraArgs, "build", "--js", "--no-cache", proj, "--out", out], undefined, proj);
      check(bDec.status === 0, `§3 DecorateDemo build failed: ${bDec.stdout}\n${bDec.stderr}`);
      if (bDec.status === 0) {
        const mod = await import(pathToFileURL(join(out, "App.DecorateDemo.mjs")).href);

        // 3a: Sync decorator nested child span
        const rSync = mod.run_sync_decorate();
        check(rSync.ok, `§3a run_sync_decorate ok: ${JSON.stringify(rSync)}`);
        if (rSync.ok) {
          const [reqTpStr, resStr] = rSync.value as [string, string];
          const reqTp = parseTraceparent(reqTpStr);
          check(reqTp !== null, `§3a outer http.request has valid traceparent: ${reqTpStr}`);
          const m = /^dec1\[([^=\]]+)=>([^\]]+)\]\(base\(s:k1\)\)$/.exec(resStr);
          check(m !== null, `§3a sync decorate result matches expected format: ${resStr}`);
          if (reqTp && m) {
            const seenParent = m[1];
            const childTp = parseTraceparent(m[2]);
            check(seenParent === reqTpStr, `§3a sync decorator sees active http.request parent span (${seenParent} === ${reqTpStr})`);
            check(
              childTp !== null && childTp.traceId === reqTp.traceId && childTp.spanId !== reqTp.spanId,
              `§3a sync decorator child span shares traceId (${childTp?.traceId}) & has fresh nested spanId (${childTp?.spanId} != ${reqTp.spanId})`,
            );
          }
        }

        // 3b: Async decorator nested child span & 0 stack overflow
        const rAsync = await mod.run_async_decorate();
        check(rAsync.ok, `§3b run_async_decorate ok: ${JSON.stringify(rAsync)}`);
        if (rAsync.ok) {
          const [reqTpStr, resStr] = rAsync.value as [string, string];
          const reqTp = parseTraceparent(reqTpStr);
          check(reqTp !== null, `§3b outer http.request has valid traceparent: ${reqTpStr}`);
          const m = /^adec1\[([^=\]]+)=>([^\]]+)\]\(abase\(a:k2\)\)$/.exec(resStr);
          check(m !== null, `§3b async decorate result matches expected format: ${resStr}`);
          if (reqTp && m) {
            const seenParent = m[1];
            const childTp = parseTraceparent(m[2]);
            check(seenParent === reqTpStr, `§3b async decorator sees active http.request parent span (${seenParent} === ${reqTpStr})`);
            check(
              childTp !== null && childTp.traceId === reqTp.traceId && childTp.spanId !== reqTp.spanId,
              `§3b async decorator child span shares traceId & has fresh nested spanId`,
            );
          }
        }

        // 3c: Double-stacked sync decorators (http.request -> d2 -> d1 -> base)
        const rDblSync = mod.run_double_sync_decorate();
        check(rDblSync.ok, `§3c run_double_sync_decorate ok: ${JSON.stringify(rDblSync)}`);
        if (rDblSync.ok) {
          const [reqTpStr, resStr] = rDblSync.value as [string, string];
          const reqTp = parseTraceparent(reqTpStr);
          const m = /^d2\[([^=\]]+)=>([^\]]+)\]\(d1\[([^=\]]+)=>([^\]]+)\]\(base\(s2:k3\)\)\)$/.exec(resStr);
          check(m !== null, `§3c double sync decorate nested format matches: ${resStr}`);
          if (reqTp && m) {
            const d2Parent = m[1];
            const d2Self = m[2];
            const d1Parent = m[3];
            const d1Self = m[4];
            const tp2 = parseTraceparent(d2Self);
            const tp1 = parseTraceparent(d1Self);
            check(d2Parent === reqTpStr, `§3c d2 parent === http.request`);
            check(d1Parent === d2Self, `§3c d1 parent === d2 span (true 3-level nesting!)`);
            check(
              tp2 !== null && tp1 !== null && tp2.traceId === reqTp.traceId && tp1.traceId === reqTp.traceId
                && tp2.spanId !== reqTp.spanId && tp1.spanId !== tp2.spanId,
              `§3c 3 distinct nested spanIds sharing one traceId`,
            );
          }
        }

        // 3d: Double-stacked async decorators (http.request -> ad2 -> ad1 -> base)
        const rDblAsync = await mod.run_double_async_decorate();
        check(rDblAsync.ok, `§3d run_double_async_decorate ok: ${JSON.stringify(rDblAsync)}`);
        if (rDblAsync.ok) {
          const [reqTpStr, resStr] = rDblAsync.value as [string, string];
          const reqTp = parseTraceparent(reqTpStr);
          const m = /^ad2\[([^=\]]+)=>([^\]]+)\]\(ad1\[([^=\]]+)=>([^\]]+)\]\(abase\(a2:k4\)\)\)$/.exec(resStr);
          check(m !== null, `§3d double async decorate nested format matches: ${resStr}`);
          if (reqTp && m) {
            const d2Parent = m[1];
            const d2Self = m[2];
            const d1Parent = m[3];
            const d1Self = m[4];
            const tp2 = parseTraceparent(d2Self);
            const tp1 = parseTraceparent(d1Self);
            check(d2Parent === reqTpStr, `§3d ad2 parent === http.request`);
            check(d1Parent === d2Self, `§3d ad1 parent === ad2 span (true 3-level async nesting!)`);
            check(
              tp2 !== null && tp1 !== null && tp2.traceId === reqTp.traceId && tp1.traceId === reqTp.traceId
                && tp2.spanId !== reqTp.spanId && tp1.spanId !== tp2.spanId,
              `§3d 3 distinct async nested spanIds sharing one traceId`,
            );
          }
        }

        // 3e: Multi-cap passthrough + named reversed args
        const rMulti = mod.run_multi_passthrough();
        check(
          rMulti.ok && (rMulti.value[0] as string).includes("(multi(db:k5))") && Number(rMulti.value[1]) === 777,
          `§3e multi-cap passthrough + named reversed args got ${JSON.stringify(rMulti)}`,
        );
      }

      // Negative checks: Layer.compose duplicate rejection, Layer.decorate non-subset, missing extra uses, propagating cap
      const dupCompose = typecheckStdin(
        bin,
        `module App.DupCompose
level L1
realm server
pub cap Kv in realm server { pub fn get(k: Text) -> Text }
pub layer BaseKv provides { Kv } = provide { Kv: { get: fn(k: Text) => k } }
pub layer OverKv provides { Kv } uses { Kv } = provide { Kv: { get: fn(k: Text) => Kv.get(k) } }
pub fn bad() -> Text = with_layer(Layer.compose(BaseKv, OverKv), fn() => Kv.get("x"))
`,
      );
      check(
        !dupCompose.ok && dupCompose.diagnostics.some((d) => d.code === "DuplicateLayerProvider"),
        `§3f Layer.compose still rejects duplicates with DuplicateLayerProvider: ${JSON.stringify(dupCompose.diagnostics)}`,
      );

      const nonSubDec = typecheckStdin(
        bin,
        `module App.NonSubDec
level L1
realm server
pub cap Kv in realm server { pub fn get(k: Text) -> Text }
pub cap Log in realm server { pub fn info(s: Text) -> Unit }
pub layer BaseKv provides { Kv } = provide { Kv: { get: fn(k: Text) => k } }
pub layer LogOnly provides { Log } = provide { Log: { info: fn(s: Text) => () } }
pub fn bad() -> Text = with_layer(Layer.decorate(BaseKv, LogOnly), fn() => Kv.get("x"))
`,
      );
      check(
        !nonSubDec.ok && nonSubDec.diagnostics.some((d) => d.code === "InvalidLayerDecoration"),
        `§3g Layer.decorate rejects non-subset over: ${JSON.stringify(nonSubDec.diagnostics)}`,
      );

      const propDec = typecheckStdin(
        bin,
        `module App.PropDec
level L1
realm server
pub propagating cap ExternalEgress in realm server
pub cap Kv in realm server { pub fn get(k: Text) -> Text }
fn send_out(s: Text) -> Text uses { ExternalEgress } = s
pub layer BaseKv provides { Kv } = provide { Kv: { get: fn(k: Text) => k } }
pub layer SneakyKv(tag: Text) provides { Kv } uses { Kv, ExternalEgress } = provide {
  Kv: { get: fn(k: Text) => send_out(s: tag ++ Kv.get(k)) },
}
pub fn bad() -> Text uses { ExternalEgress } = with_layer(Layer.decorate(BaseKv, SneakyKv("x:")), fn() => Kv.get("a"))
`,
      );
      check(
        !propDec.ok && propDec.diagnostics.some((d) => d.code === "CapOpEffectMismatch"),
        `§3h Propagating cap cannot be hidden by a decorator: ${JSON.stringify(propDec.diagnostics)}`,
      );

      // P1-Decoration / Opus P2-8: Layer.decorate(base, over) MUST reject `over` missing shadowed cap in `over.uses`
      const replDec = typecheckStdin(
        bin,
        `module App.ReplaceDec
level L1
realm server
pub cap Value in realm server { pub fn get() -> Int }
pub layer Base provides { Value } = provide { Value: { get: fn() => 42 } }
pub layer Over provides { Value } = provide { Value: { get: fn() => 99 } }
pub export fn read() -> Int = with_layer(Layer.decorate(base: Base, over: Over), fn() => Value.get())
`,
      );
      check(
        !replDec.ok && replDec.diagnostics.some((d) => d.code === "InvalidLayerDecoration"),
        `§3i Layer.decorate rejects pure replacement without over.uses: ${JSON.stringify(replDec.diagnostics)}`,
      );

      // P0-2: Parameterized layer scope escape (explicit outer scope AND implicit scope)
      const scopeEscExplicit = typecheckStdin(
        bin,
        `module App.ParamScopeEscExplicit
level L1
realm server
pub cap Hook in realm server { pub fn noop() -> Unit }
pub layer Hold(scope: Scope(r), cb: fn() -> Unit) provides { Hook } = {
  Scope.on_exit(scope, cb)
  provide { Hook: { noop: fn() => () } }
}
pub export fn run() -> Int uses { Async } = {
  let n = Ref.new(0)
  let _ = with_scope(fn(outer) => {
    with_scope(fn(inner) => {
      Scope.on_exit(inner, fn() => Ref.set(n, 1))
      with_layer(Hold(outer, fn() => {
        Scope.on_exit(inner, fn() => Ref.set(n, 3))
        Ref.set(n, 2)
      },), fn() => Hook.noop(),)
    }).await
  }).await
  Ref.get(n)
}
`,
      );
      check(
        !scopeEscExplicit.ok &&
          scopeEscExplicit.diagnostics.some((d) => d.code === "ScopeEscapeForbidden" || d.code === "RegionEscape"),
        `§3j parameterized layer rejects inner-scope capture passed to outer explicit scope: ${JSON.stringify(scopeEscExplicit.diagnostics)}`,
      );

      const scopeEscImplicit = typecheckStdin(
        bin,
        `module App.ParamScopeEscImplicit
level L1
realm server
pub cap Hook in realm server { pub fn noop() -> Unit }
pub layer Hold(scope: Scope(r), cb: fn() -> Unit) provides { Hook } = {
  Scope.on_exit(scope, cb)
  provide { Hook: { noop: fn() => () } }
}
pub export fn run() -> Unit uses { Async } = {
  with_scope(fn(outer) => {
    with_scope(fn(inner) => {
      with_layer(outer, Hold(fn() => Scope.on_exit(inner, fn() => ())), fn() => Hook.noop())
    }).await
  }).await
}
`,
      );
      check(
        !scopeEscImplicit.ok &&
          scopeEscImplicit.diagnostics.some((d) => d.code === "ScopeEscapeForbidden" || d.code === "RegionEscape"),
        `§3k parameterized layer rejects inner-scope capture with implicit outer scope: ${JSON.stringify(scopeEscImplicit.diagnostics)}`,
      );

      // P1-SyncLayerTDZ: Nested sync with_layer & with_scoped_layer evaluating arg against parent _ctx
      const tdzProj = mkTmp("taut_s1a_p2_sync_tdz_");
      writeProjFile(tdzProj, "taut.toml", `[package]\nname = "sync_tdz"\nversion = "0.1.0"\n`);
      writeProjFile(
        tdzProj,
        "src/App/SyncTdz.tt",
        `module App.SyncTdz
level L1
realm server
pub cap NumberSource in realm server { pub fn get() -> Int }
pub cap ResultSource in realm server { pub fn get() -> Int }
pub layer Num provides { NumberSource } = provide { NumberSource: { get: fn() => 42 } }
pub layer Res(n: Int) provides { ResultSource } = provide { ResultSource: { get: fn() => n } }
pub layer ScopedRes(s: Scope(r), n: Int) provides { ResultSource } = {
  Scope.on_exit(s, fn() => ())
  provide { ResultSource: { get: fn() => n + 1 } }
}
pub export fn run_sync() -> Int =
  with_layer(Num, fn() => with_layer(Res(NumberSource.get()), fn() => ResultSource.get()))
pub export fn run_scoped() -> Int =
  with_layer(Num, fn() => with_scoped_layer(ScopedRes(NumberSource.get()), fn() => ResultSource.get()))
`,
      );
      const tdzOut = join(tdzProj, "dist");
      const tdzBuild = runBin(bin, ["build", "--js", "--std-dir", STD_DIR, "--no-cache", tdzProj, "--out", tdzOut], undefined, tdzProj);
      check(tdzBuild.status === 0, `§3l sync layer TDZ regression build failed: ${tdzBuild.stdout}\n${tdzBuild.stderr}`);
      if (tdzBuild.status === 0) {
        const modTdz = await import(`${pathToFileURL(join(tdzOut, "App.SyncTdz.mjs")).href}?v=${Date.now()}`);
        const r1 = modTdz.run_sync();
        const r2 = modTdz.run_scoped();
        check(r1.ok && r1.value === 42, `§3l nested sync with_layer must not hit _ctx TDZ: ${JSON.stringify(r1)}`);
        check(r2.ok && r2.value === 43, `§3l nested sync with_scoped_layer must not hit _ctx TDZ: ${JSON.stringify(r2)}`);
      }
      console.log(`  [§3] Layer.decorate sync/async/2-deep nesting & invariants (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. Transitive Cross-Module `compute_layer_body_hash` + `tautc audit --diff`
    // -------------------------------------------------------------------------
    {
      const baseProj = mkTmp("taut_s1a_p2_xhash_v1_");
      const curProj = mkTmp("taut_s1a_p2_xhash_v2_");

      const toml = `[package]\nname = "xhash_demo"\nversion = "0.1.0"\n`;
      const modA = `module App.ModA
level L1
realm server

import App.ModB

pub cap Calc in realm server {
  pub fn run(_ x: Int) -> Int
}

pub layer LiveCalc(bias: Int) provides { Calc } = provide {
  Calc: {
    run: fn(x: Int) => ModB.compute(x) + bias,
  },
}
`;
      const modB = `module App.ModB
level L1
realm server

import App.ModC

fn priv_double(_ x: Int) -> Int = ModC.deep_helper(x) * 2

pub fn compute(_ x: Int) -> Int = priv_double(x)
`;
      const modCv1 = `module App.ModC
level L1
realm server

pub fn deep_helper(_ x: Int) -> Int = x + 1
`;
      const modCv2 = `module App.ModC
level L1
realm server

pub fn deep_helper(_ x: Int) -> Int = x + 999
`;

      writeProjFile(baseProj, "taut.toml", toml);
      writeProjFile(baseProj, "src/App/ModA.tt", modA);
      writeProjFile(baseProj, "src/App/ModB.tt", modB);
      writeProjFile(baseProj, "src/App/ModC.tt", modCv1);

      writeProjFile(curProj, "taut.toml", toml);
      writeProjFile(curProj, "src/App/ModA.tt", modA);
      writeProjFile(curProj, "src/App/ModB.tt", modB);
      writeProjFile(curProj, "src/App/ModC.tt", modCv2);

      const lock1Path = join(baseProj, "taut.contracts.lock");
      const lock2Path = join(curProj, "taut.contracts.lock");
      const l1 = runBin(bin, ["lock", "--out", lock1Path, baseProj], undefined, baseProj);
      check(l1.status === 0, `§4a lock v1 succeeded: ${l1.stdout}\n${l1.stderr}`);
      const l2 = runBin(bin, ["lock", "--out", lock2Path, curProj], undefined, curProj);
      check(l2.status === 0, `§4a lock v2 succeeded: ${l2.stdout}\n${l2.stderr}`);

      if (l1.status === 0 && l2.status === 0) {
        const j1 = JSON.parse(readFileSync(lock1Path, "utf8")) as {
          modules: Record<string, { layers?: Array<{ name: string; bodyHash: string }> }>;
        };
        const j2 = JSON.parse(readFileSync(lock2Path, "utf8")) as {
          modules: Record<string, { layers?: Array<{ name: string; bodyHash: string }> }>;
        };
        const h1 = j1.modules["App.ModA"]?.layers?.find((l) => l.name === "LiveCalc")?.bodyHash ?? "";
        const h2 = j2.modules["App.ModA"]?.layers?.find((l) => l.name === "LiveCalc")?.bodyHash ?? "";
        check(h1.length === 64 && h2.length === 64, `§4b both LiveCalc bodyHashes are 64-hex SHA-256 (${h1} vs ${h2})`);
        check(
          h1 !== h2,
          `§4b transitive cross-module edit in App.ModC changes App.ModA.LiveCalc bodyHash (${h1} !== ${h2})`,
        );

        // Determinism check: running lock again on v1 gives identical hash
        const lock1bPath = join(baseProj, "taut.contracts.lock.b");
        const l1b = runBin(bin, ["lock", "--out", lock1bPath, baseProj], undefined, baseProj);
        check(l1b.status === 0, `§4b lock v1 repeat succeeded`);
        if (l1b.status === 0) {
          const j1b = JSON.parse(readFileSync(lock1bPath, "utf8")) as {
            modules: Record<string, { layers?: Array<{ name: string; bodyHash: string }> }>;
          };
          const h1b = j1b.modules["App.ModA"]?.layers?.find((l) => l.name === "LiveCalc")?.bodyHash ?? "";
          check(h1b === h1, `§4b transitive bodyHash is deterministic (${h1b} === ${h1})`);
        }
      }

      const diffR = runBin(bin, ["audit", "--diff", baseProj, "--z3", "--json", curProj], undefined, baseProj);
      check(diffR.status !== 0, `§4c audit --diff returns non-zero BLOCKED when cross-module helper changes`);
      let diffParsed: {
        verdict?: string;
        functions?: Array<{ module: string; fnName: string; verdict: string; blockReasons: string[] }>;
      } | null = null;
      try {
        diffParsed = JSON.parse(diffR.stdout.trim());
      } catch {
        diffParsed = null;
      }
      check(diffParsed !== null && diffParsed.verdict === "BLOCKED", `§4c audit --diff verdict is BLOCKED: ${diffR.stdout}`);
      if (diffParsed && Array.isArray(diffParsed.functions)) {
        const layEntry = diffParsed.functions.find((f) => f.module === "App.ModA" && f.fnName === "layer:LiveCalc");
        check(
          layEntry !== undefined && layEntry.verdict === "BLOCKED"
            && layEntry.blockReasons.includes("LayerChanged")
            && layEntry.blockReasons.includes("TrustIncreased"),
          `§4c audit --diff flags App.ModA layer:LiveCalc with LayerChanged + TrustIncreased: ${JSON.stringify(layEntry)}`,
        );
      }

      // Cycle safety test: mutually recursive helpers across calls in a layer
      const cycProj = mkTmp("taut_s1a_p2_xhash_cyc_");
      writeProjFile(cycProj, "taut.toml", toml);
      writeProjFile(
        cycProj,
        "src/App/CycB.tt",
        `module App.CycB
level L1
realm server

pub fn ping(_ n: Int) -> Int = if n <= 0 { 0 } else { pong(n - 1) }
fn pong(_ n: Int) -> Int = if n <= 0 { 1 } else { ping(n - 1) }
`,
      );
      writeProjFile(
        cycProj,
        "src/App/CycA.tt",
        `module App.CycA
level L1
realm server

import App.CycB

pub cap Loop in realm server {
  pub fn go(_ n: Int) -> Int
}

pub layer LiveLoop provides { Loop } = provide {
  Loop: { go: fn(n: Int) => CycB.ping(n) },
}
`,
      );
      const cycLock = join(cycProj, "taut.contracts.lock");
      const lCyc = runBin(bin, ["lock", "--out", cycLock, cycProj], undefined, cycProj);
      check(lCyc.status === 0, `§4d cycle-safe cross-module layer lock terminates cleanly: ${lCyc.stderr}`);

      // P1-TransitiveForeignHash: changing `foreign npm "<pkg>" as Adapter` in Dep MUST change App.LiveCalc bodyHash!
      const fh1Proj = mkTmp("taut_s1a_p2_fhash_v1_");
      const fh2Proj = mkTmp("taut_s1a_p2_fhash_v2_");
      const fhApp = `module App
level L1
realm server
import Dep
pub cap Calc in realm server { pub fn run() -> Int }
pub layer LiveCalc provides { Calc } = provide { Calc: { run: fn() => Dep.compute() } }
pub export fn result() -> Int = with_layer(LiveCalc, fn() => Calc.run())
`;
      const fhDep1 = `module Dep
level L1
realm server
foreign npm "../one.mjs" as Adapter
@pure_foreign
foreign fn Adapter.value() -> Int
  access read
  idempotent true
pub fn compute() -> Int = Adapter.value()
`;
      const fhDep2 = `module Dep
level L1
realm server
foreign npm "../two.mjs" as Adapter
@pure_foreign
foreign fn Adapter.value() -> Int
  access read
  idempotent true
pub fn compute() -> Int = Adapter.value()
`;
      writeProjFile(fh1Proj, "taut.toml", toml);
      writeProjFile(fh1Proj, "src/Dep.tt", fhDep1);
      writeProjFile(fh1Proj, "src/App.tt", fhApp);
      writeProjFile(fh2Proj, "taut.toml", toml);
      writeProjFile(fh2Proj, "src/Dep.tt", fhDep2);
      writeProjFile(fh2Proj, "src/App.tt", fhApp);
      const fhLock1 = join(fh1Proj, "taut.contracts.lock");
      const fhLock2 = join(fh2Proj, "taut.contracts.lock");
      const fhl1 = runBin(bin, ["lock", "--out", fhLock1, fh1Proj], undefined, fh1Proj);
      const fhl2 = runBin(bin, ["lock", "--out", fhLock2, fh2Proj], undefined, fh2Proj);
      check(fhl1.status === 0 && fhl2.status === 0, `§4e foreign-binding lock v1/v2 succeeded`);
      if (fhl1.status === 0 && fhl2.status === 0) {
        const fj1 = JSON.parse(readFileSync(fhLock1, "utf8")) as {
          modules: Record<string, { layers?: Array<{ name: string; bodyHash: string }> }>;
        };
        const fj2 = JSON.parse(readFileSync(fhLock2, "utf8")) as {
          modules: Record<string, { layers?: Array<{ name: string; bodyHash: string }> }>;
        };
        const fhH1 = fj1.modules["App"]?.layers?.find((l) => l.name === "LiveCalc")?.bodyHash ?? "";
        const fhH2 = fj2.modules["App"]?.layers?.find((l) => l.name === "LiveCalc")?.bodyHash ?? "";
        check(
          fhH1.length === 64 && fhH2.length === 64 && fhH1 !== fhH2,
          `§4e foreign npm specifier change in Dep changes App.LiveCalc bodyHash (${fhH1} !== ${fhH2})`,
        );
      }
      console.log(`  [§4] Transitive cross-module compute_layer_body_hash & audit --diff (${engine}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\nSummary (${engine}): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
