/**
 * Taut RFC-0002 Stage 0 Typechecker Soundness Suite (`diff_rfc2_s0_typecheck.ts`)
 *
 * Verifies:
 *   - R0-13: Effect-row lambda inference records `Scope.spawn` and ALL builtins
 *     (`with_scope`, `Scope.sleep`, `Scope.timeout`, `Task.join`, `Scope.on_abort`,
 *     `Scope.on_exit`, `Array.map_seq_async`, `Array.map_par_async`, `Schedule.retry`,
 *     `with_layer`, and callback-forwarded effects). Includes live JS execution of
 *     Astra's exact `Scope.spawn` inside `Trace.with_span` reproducer (`$r110`, zero
 *     `TypeError: _ctx.spawn is not a function`!).
 *   - R0-4: L1 purity closure — bans module-level top-level `Ref.new` & indirect
 *     `Ref`-holding module globals across L0–L3 while keeping local `Ref` legal;
 *     enforces `Host` auto-injection on non-`std`, non-`@pure_foreign` empty-`uses`
 *     `foreign fn`s; validates `@pure_foreign` strictly; enforces layer-discharge
 *     `Host` guard on non-`std` layers calling/referencing impure `foreign fn`s.
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_s0_typecheck.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_rfc2_s0_typecheck.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

function typecheckStdin(bin: string, src: string): { ok: boolean; diagnostics: Array<{ code: string; message: string }> } {
  const r = runBin(bin, ["__diff-typecheck", "--stdin"], src);
  assert(r.status === 0, `__diff-typecheck crashed: ${r.stderr}`);
  return JSON.parse(r.stdout.trim()) as { ok: boolean; diagnostics: Array<{ code: string; message: string }> };
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`=== RFC-0002 Stage 0 Typechecker Soundness Suite (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  try {
    // -------------------------------------------------------------------------
    // §1. R0-13 Live Reproducer: `Scope.spawn` inside `Std.Trace.with_span`
    //     Must specialize `with_span` to `$r110` (async) and execute cleanly
    //     with zero `TypeError: _ctx.spawn is not a function`!
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_r013_span_spawn_");
      const outDir = join(proj, "out");
      writeProjFile(
        proj,
        "src/App/SpanSpawn.tt",
        `module App.SpanSpawn
level L1
realm server

import Std.Trace

pub export fn spawn_only_in_span() -> Int uses { Async } = {
  let ran = Ref.new(0)
  with_layer(Trace.SimTrace, fn() => {
    with_scope(fn(outer) => {
      let n = Trace.with_span(
        name: "outer",
        attrs: [],
        body: fn() => {
          let _ = Scope.spawn(outer, fn() => {
            Scope.sleep(1).await
            Ref.set(ran, 40)
          })
          2
        },
      ).await
      n
    }).await
  }) + Ref.get(ran)
}

pub export fn spawn_and_join_in_span() -> Int uses { Async } = {
  with_layer(Trace.SimTrace, fn() => {
    with_scope(fn(outer) => {
      Trace.with_span(
        name: "outer_join",
        attrs: [],
        body: fn() => {
          let t = Scope.spawn(outer, fn() => {
            Scope.sleep(1).await
            99
          })
          Task.join(t).await
        },
      ).await
    }).await
  })
}
`,
      );
      const b = runBin(bin, ["--std-dir", STD_DIR, "build", "--js", "--no-cache", proj, "--out", outDir]);
      check(b.status === 0, `§1 R0-13 SpanSpawn build failed: ${b.stdout}\n${b.stderr}`);
      if (b.status === 0) {
        const modJsPath = join(outDir, "_internal", "App.SpanSpawn.mjs");
        check(existsSync(modJsPath), `§1 missing emitted ${modJsPath}`);
        const modJs = readFileSync(modJsPath, "utf8");
        check(
          modJs.includes("with_span$r110"),
          `§1 Trace.with_span must specialize to async $r110 when body calls Scope.spawn:\n${modJs}`,
        );
        check(
          !modJs.includes("with_span$r010"),
          `§1 Trace.with_span must NOT specialize to sync $r010 when body calls Scope.spawn`,
        );

        const pubMod = await import(pathToFileURL(join(outDir, "App.SpanSpawn.mjs")).href);
        const r1 = await pubMod.spawn_only_in_span();
        check(r1 && r1.ok === true && r1.value === 42, `§1 spawn_only_in_span expected 42, got ${JSON.stringify(r1)}`);
        const r2 = await pubMod.spawn_and_join_in_span();
        check(r2 && r2.ok === true && r2.value === 99, `§1 spawn_and_join_in_span expected 99, got ${JSON.stringify(r2)}`);
      }

      // Unawaited `Trace.with_span` calling `Scope.spawn` MUST fail with `UnhandledAsync`!
      const badProj = mkTmp("taut_r013_span_no_await_");
      writeProjFile(
        badProj,
        "src/App/BadSpan.tt",
        `module App.BadSpan
level L1
realm server

import Std.Trace

pub fn bad() -> Int uses { Async, Trace.Trace } = {
  with_scope(fn(outer) => {
    Trace.with_span(
      name: "outer",
      attrs: [],
      body: fn() => {
        let _ = Scope.spawn(outer, fn() => {
          Scope.sleep(1).await
          42
        })
        42
      },
    )
  }).await
}
`,
      );
      const chkBad = runBin(bin, ["--std-dir", STD_DIR, "check", badProj]);
      check(
        chkBad.status !== 0 && `${chkBad.stdout}\n${chkBad.stderr}`.includes("UnhandledAsync"),
        `§1 unawaited Trace.with_span containing Scope.spawn must fail UnhandledAsync:\n${chkBad.stdout}\n${chkBad.stderr}`,
      );
      console.log(`  [§1] R0-13 Scope.spawn inside Std.Trace.with_span ($r110 + live execution, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. R0-13 `uses sync e` + `Array.map` + Builtin Effect Propagation
    // -------------------------------------------------------------------------
    {
      // Real `Core.Option.map` (`uses sync e`) rejecting `Scope.spawn`
      const optProj = mkTmp("taut_r013_opt_spawn_");
      writeProjFile(
        optProj,
        "src/App/BadOpt.tt",
        `module App.BadOpt
level L1
realm server

import Core.Option

pub fn bad() -> Option(Int) uses { Async } = {
  with_scope(fn(outer) => {
    Option.map(Option.Some(1), fn(x) => {
      let _ = Scope.spawn(outer, fn() => Scope.sleep(1).await)
      x
    })
  }).await
}
`,
      );
      const chkOpt = runBin(bin, ["--std-dir", STD_DIR, "check", optProj]);
      check(
        chkOpt.status !== 0 && `${chkOpt.stdout}\n${chkOpt.stderr}`.includes("AsyncCallbackForbiddenInSyncRow"),
        `§2 Core.Option.map(uses sync e) must reject Scope.spawn with AsyncCallbackForbiddenInSyncRow:\n${chkOpt.stdout}\n${chkOpt.stderr}`,
      );

      // Stdin matrix covering every builtin & forwarding path
      const syncHdr = `module App.R013
level L1
realm server
import Core.Array

pub fn run_sync(_ f: fn() -> a uses sync e fails x) -> a uses sync e fails x = f()?
pub fn run_any(_ f: fn() -> a uses e fails x) -> a uses e fails x = f()?
fn do_write() -> Unit uses { Write } = ()
fn do_ni() -> Int uses { NonIdempotent } = 1
fn do_host() -> Int uses { Host } = 1
fn do_async() -> Int uses { Async } = 1
`;
      const negCases: Array<[string, string, string]> = [
        [
          "spawn_in_uses_sync_e",
          `${syncHdr}
pub fn bad() -> Int uses { Async } = with_scope(fn(outer) => {
  let _ = run_sync(fn() => Scope.spawn(outer, fn() => Scope.sleep(1).await))
  0
}).await
`,
          "AsyncCallbackForbiddenInSyncRow",
        ],
        [
          "spawn_in_array_map",
          `${syncHdr}
pub fn bad(xs: Array(Int)) -> Array(Int) uses { Async } = with_scope(fn(outer) => {
  Array.map(xs, fn(x) => {
    let _ = Scope.spawn(outer, fn() => Scope.sleep(1).await)
    x
  })
}).await
`,
          "TypeMismatch",
        ],
        [
          "with_scope_in_uses_sync_e",
          `${syncHdr}
pub fn bad() -> Int uses { Async } = run_sync(fn() => with_scope(fn(s) => 1).await)
`,
          "AsyncCallbackForbiddenInSyncRow",
        ],
        [
          "scope_timeout_in_uses_sync_e",
          `${syncHdr}
pub fn bad() -> Int uses { Async } = run_sync(fn() => Scope.timeout(10, fn() => 1).await)
`,
          "AsyncCallbackForbiddenInSyncRow",
        ],
        [
          "task_join_in_uses_sync_e",
          `${syncHdr}
pub fn bad() -> Int uses { Async } = with_scope(fn(s) => {
  let t = Scope.spawn(s, fn() => 1)
  run_sync(fn() => Task.join(t).await)
}).await
`,
          "AsyncCallbackForbiddenInSyncRow",
        ],
        [
          "map_seq_async_in_uses_sync_e",
          `${syncHdr}
pub fn bad(xs: Array(Int)) -> Array(Int) uses { Async } = run_sync(fn() => Array.map_seq_async(xs, fn(x) => x).await)
`,
          "AsyncCallbackForbiddenInSyncRow",
        ],
        [
          "map_par_async_in_uses_sync_e",
          `${syncHdr}
pub fn bad(xs: Array(Int)) -> Array(Int) uses { Async } = run_sync(fn() => Array.map_par_async(xs, 2, fn(x) => x).await)
`,
          "AsyncCallbackForbiddenInSyncRow",
        ],
        [
          "async_retry_in_uses_sync_e",
          `${syncHdr}
pub fn bad() -> Int uses { Async } = run_sync(fn() => Schedule.retry(2, fn() => do_async().await).await)
`,
          "AsyncCallbackForbiddenInSyncRow",
        ],
        [
          "on_exit_async_in_uses_sync_e",
          `${syncHdr}
pub fn bad() -> Int uses { Async } = with_scope(fn(s) => {
  run_sync(fn() => {
    Scope.on_exit(s, fn() => Scope.sleep(1).await)
    1
  })
}).await
`,
          "AsyncCallbackForbiddenInSyncRow",
        ],
        [
          "on_abort_write_propagates",
          `${syncHdr}
pub fn bad() -> Int uses { Async } = with_scope(fn(s) => {
  run_any(fn() => {
    Scope.on_abort(s, fn() => do_write())
    1
  })
}).await
`,
          "MissingCapability",
        ],
        [
          "spawn_body_write_propagates",
          `${syncHdr}
pub fn bad() -> Int uses { Async } = with_scope(fn(s) => {
  run_any(fn() => {
    let _ = Scope.spawn(s, fn() => {
      do_write()
      1
    })
    1
  }).await
}).await
`,
          "MissingCapability",
        ],
        [
          "spawn_body_nonidempotent_propagates",
          `${syncHdr}
pub fn bad() -> Int uses { Async } = with_scope(fn(s) => {
  run_any(fn() => {
    let _ = Scope.spawn(s, fn() => do_ni())
    1
  }).await
}).await
`,
          "MissingCapability",
        ],
        [
          "spawn_body_host_propagates",
          `${syncHdr}
pub fn bad() -> Int uses { Async } = with_scope(fn(s) => {
  run_any(fn() => {
    let _ = Scope.spawn(s, fn() => do_host())
    1
  }).await
}).await
`,
          "MissingCapability",
        ],
        [
          "array_map_fnval_cap_propagates",
          `${syncHdr}
fn map_w(x: Int) -> Int uses { Write } = x
pub fn bad(xs: Array(Int)) -> Array(Int) = run_sync(fn() => Array.map(xs, map_w))
`,
          "MissingCapability",
        ],
        [
          "retry_body_write_propagates",
          `${syncHdr}
pub fn bad() -> Int = run_sync(fn() => Schedule.retry(2, fn() => {
  do_write()
  1
}))
`,
          "MissingCapability",
        ],
      ];

      for (const [name, src, wantCode] of negCases) {
        const res = typecheckStdin(bin, src);
        const codes = res.diagnostics.map((d) => d.code);
        check(
          !res.ok && codes.includes(wantCode),
          `§2 neg '${name}' expected ${wantCode}, got ${JSON.stringify(res.diagnostics)}`,
        );
      }

      // Positive: with_layer discharges its provided cap inside row-inferred lambda
      const wlOk = typecheckStdin(
        bin,
        `module App.R013WlOk
level L1
realm server
pub cap Clock in realm server {
  pub fn now() -> Int
}
pub layer FixedClock provides { Clock } = provide {
  Clock: { now: fn() => 123 },
}
pub fn run_any(_ f: fn() -> a uses e fails x) -> a uses e fails x = f()?
pub fn ok() -> Int = run_any(fn() => with_layer(FixedClock, fn() => Clock.now()))
`,
      );
      check(wlOk.ok, `§2 with_layer inside run_any must discharge Clock cleanly: ${JSON.stringify(wlOk.diagnostics)}`);

      console.log(`  [§2] R0-13 uses sync e & builtin effect propagation (${negCases.length + 2} checks, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. R0-4 Module-Level `Ref` Ban (L0–L3) & Local `Ref` Preservation
    // -------------------------------------------------------------------------
    {
      const refNegs: Array<[string, string]> = [
        ["l1_top_level_ref_new", `module R04.RefL1\nlevel L1\nrealm server\nlet counter = Ref.new(0)\n`],
        ["l0_top_level_ref_new", `module R04.RefL0\nlevel L0\nrealm server\nlet counter = Ref.new(0)\n`],
        ["l2_top_level_ref_new", `module R04.RefL2\nlevel L2\nrealm server\nlet counter = Ref.new(0)\n`],
        ["l3_top_level_ref_new", `module R04.RefL3\nlevel L3\nrealm server\nlet counter = Ref.new(0)\n`],
        [
          "l1_indirect_top_level_ref",
          `module R04.RefInd\nlevel L1\nrealm server\nfn mk() -> Ref(Int) = Ref.new(0)\nlet g = mk()\n`,
        ],
        [
          "l1_record_wrapped_top_level_ref",
          `module R04.RefRec\nlevel L1\nrealm server\nfn mk() -> Ref(Int) = Ref.new(0)\nlet g = { c: mk() }\n`,
        ],
        [
          "l1_array_wrapped_top_level_ref",
          `module R04.RefArr\nlevel L1\nrealm server\nfn mk() -> Ref(Int) = Ref.new(0)\nlet g = [mk()]\n`,
        ],
        [
          "l1_closure_block_top_level_ref",
          `module R04.RefClos\nlevel L1\nrealm server\nlet inc = {\n  let r = Ref.new(0)\n  fn() => {\n    Ref.set(r, Ref.get(r) + 1)\n    Ref.get(r)\n  }\n}\n`,
        ],
      ];
      for (const [name, src] of refNegs) {
        const res = typecheckStdin(bin, src);
        check(
          !res.ok && res.diagnostics.some((d) => d.code === "MissingCapability"),
          `§3 '${name}' expected MissingCapability, got ${JSON.stringify(res.diagnostics)}`,
        );
      }

      // Local Ref in L1 function / layer / simulate remains legal
      const refPos = typecheckStdin(
        bin,
        `module R04.RefLocalOk
level L1
realm server
pub fn local_counter() -> Int = {
  let c = Ref.new(10)
  Ref.set(c, Ref.get(c) + 5)
  Ref.get(c)
}
simulate "local_ref_sim" uses { Async } = {
  let c = Ref.new(0)
  Ref.set(c, 1)
  Assert.that(Ref.get(c) == 1, "ok")
}
`,
      );
      check(refPos.ok, `§3 local Ref in L1 fn & simulate must stay legal: ${JSON.stringify(refPos.diagnostics)}`);
      console.log(`  [§3] R0-4 module-level Ref ban & local Ref preservation (${refNegs.length + 1} checks, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. R0-4 `foreign fn` `Host` Auto-Injection, `@pure_foreign`, & Layer Guard
    // -------------------------------------------------------------------------
    {
      const ffiNegs: Array<[string, string, string]> = [
        [
          "empty_uses_foreign_fn_requires_host_at_caller",
          `module R04.FfiNoHost
level L1
realm server
foreign npm "ext" as Ext
foreign fn Ext.read(x: Int) -> Int
  access read
  idempotent true
pub fn pure_fn() -> Int = Ext.read(x: 1)
`,
          "MissingCapability",
        ],
        [
          "empty_uses_foreign_fn_forbidden_in_shared",
          `module R04.FfiShared
level L1
realm shared
foreign npm "ext" as Ext
foreign fn Ext.read(x: Int) -> Int
  access read
  idempotent true
`,
          "CapabilityRealmViolation",
        ],
        [
          "pure_foreign_rejects_access_write",
          `module R04.PfW
level L1
realm server
foreign npm "ext" as Ext
@pure_foreign
foreign fn Ext.put(x: Int) -> Int
  access write
`,
          "InvalidForeignClause",
        ],
        [
          "pure_foreign_rejects_idempotent_false",
          `module R04.PfNI
level L1
realm server
foreign npm "ext" as Ext
@pure_foreign
foreign fn Ext.fire(x: Int) -> Int
  idempotent false
`,
          "InvalidForeignClause",
        ],
        [
          "pure_foreign_rejects_via_promise",
          `module R04.PfProm
level L1
realm server
foreign npm "ext" as Ext
@pure_foreign
foreign fn Ext.fetch(x: Int) -> Int
  via Promise
`,
          "InvalidForeignClause",
        ],
        [
          "pure_foreign_rejects_uses_clause",
          `module R04.PfUses
level L1
realm server
foreign npm "ext" as Ext
@pure_foreign
foreign fn Ext.u(x: Int) -> Int
  uses { Host }
`,
          "InvalidForeignClause",
        ],
        [
          "pure_foreign_rejected_on_normal_fn",
          `module R04.PfNormalFn
level L1
realm server
@pure_foreign
pub fn f(x: Int) -> Int = x
`,
          "InvalidAttribute",
        ],
        [
          "layer_calling_impure_foreign_fn_without_host_rejected",
          `module R04.LayerFfiNoHost
level L1
realm server
pub cap Store in realm server {
  pub fn get() -> Int
}
pub cap Raw in realm server
foreign npm "ext" as Ext
foreign fn Ext.get() -> Int
  access read
  idempotent true
  uses { Raw }
pub layer BadLayer provides { Store } uses { Raw } = provide {
  Store: { get: fn() => Ext.get() },
}
`,
          "UnhandledEffect",
        ],
        [
          "layer_referencing_impure_foreign_fn_value_without_host_rejected",
          `module R04.LayerFfiValNoHost
level L1
realm server
pub cap Store in realm server {
  pub fn get() -> Int
}
pub cap Raw in realm server
foreign npm "ext" as Ext
foreign fn Ext.get() -> Int
  access read
  idempotent true
  uses { Raw }
pub layer BadLayer provides { Store } uses { Raw } = provide {
  Store: { get: Ext.get },
}
`,
          "UnhandledEffect",
        ],
        [
          "with_layer_host_layer_cannot_discharge_to_pure",
          `module R04.LayerHostNoDischarge
level L1
realm server
pub cap Store in realm server {
  pub fn get() -> Int
}
foreign npm "ext" as Ext
foreign fn Ext.get() -> Int
  access read
  idempotent true
pub layer LiveStore provides { Store } uses { Host } = provide {
  Store: { get: fn() => Ext.get() },
}
pub fn bad_pure() -> Int = with_layer(LiveStore, fn() => Store.get())
`,
          "UnhandledEffect",
        ],
      ];

      for (const [name, src, wantCode] of ffiNegs) {
        const res = typecheckStdin(bin, src);
        const codes = res.diagnostics.map((d) => d.code);
        check(
          !res.ok && codes.includes(wantCode),
          `§4 neg '${name}' expected ${wantCode}, got ${JSON.stringify(res.diagnostics)}`,
        );
      }

      // Positive cases: Host caller, @pure_foreign in shared/server + pure layer, Host-declaring layer
      const ffiPos = typecheckStdin(
        bin,
        `module R04.FfiPos
level L1
realm server
pub cap Store in realm server {
  pub fn get() -> Int
}
foreign npm "ext" as Ext
foreign fn Ext.host_read(x: Int) -> Int
  access read
  idempotent true
@pure_foreign
foreign fn Ext.pure_double(x: Int) -> Int
  access read
  idempotent true
pub layer LiveStore provides { Store } uses { Host } = provide {
  Store: { get: fn() => Ext.host_read(x: 1) },
}
pub layer PureStore provides { Store } = provide {
  Store: { get: fn() => Ext.pure_double(x: 21) },
}
pub fn host_ok() -> Int uses { Host } = with_layer(LiveStore, fn() => Store.get())
pub fn pure_ok() -> Int = with_layer(PureStore, fn() => Store.get()) + Ext.pure_double(x: 1)
`,
      );
      check(ffiPos.ok, `§4 positive Host/@pure_foreign/layer cases must pass: ${JSON.stringify(ffiPos.diagnostics)}`);

      // Live JS execution of `@pure_foreign` end-to-end
      const pfProj = mkTmp("taut_r04_pure_ffi_");
      const pfOut = join(pfProj, "out");
      writeProjFile(
        pfProj,
        "src/App/PureFfi.tt",
        `module App.PureFfi
level L1
realm server
foreign npm "./pure_mod.mjs" as PureMod
@pure_foreign
foreign fn PureMod.triple(n: Int) -> Int
  access read
  idempotent true
pub export fn compute(n: Int) -> Int = PureMod.triple(n: n)
`,
      );
      const bpf = runBin(bin, ["build", "--js", "--no-cache", pfProj, "--out", pfOut]);
      check(bpf.status === 0, `§4 @pure_foreign build failed: ${bpf.stdout}\n${bpf.stderr}`);
      if (bpf.status === 0) {
        writeFileSync(join(pfOut, "_internal", "pure_mod.mjs"), `export function triple(n) { return n * 3; }\n`);
        const pfMod = await import(pathToFileURL(join(pfOut, "App.PureFfi.mjs")).href);
        const r = pfMod.compute(14);
        check(r && r.ok === true && r.value === 42, `§4 @pure_foreign compute(14) expected 42, got ${JSON.stringify(r)}`);
      }
      console.log(`  [§4] R0-4 foreign fn Host / @pure_foreign / layer-discharge guard (${ffiNegs.length + 3} checks, ${engine}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\nSummary (${engine}): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
