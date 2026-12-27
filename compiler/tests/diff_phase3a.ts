/**
 * Phase 3A Milestone 3A.4 (Commit 120) — Comprehensive End-to-End Async, DI,
 * Checked FFI, Thenable, Region Escape, & Deterministic Simulator Suite (`diff_phase3a.ts`)
 *
 * Runs cleanly under both Bun and Node:
 *   bun run compiler/tests/diff_phase3a.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_phase3a.ts [--bin <path-to-tautc>]
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ORDER_SERVICE_PATH = resolve(__dirname, "phase3a_cores/order_service.tt");
const SIM_RACES_PATH = resolve(__dirname, "phase3a_cores/sim_races.tt");

interface CmdResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface SimTestCaseJson {
  module: string;
  fn: string;
  qualified: string;
  pure: boolean;
  cached: boolean;
  ok: boolean;
  status: string;
  message: string;
  schedulesExplored?: number;
  originalSwitches?: number;
  shrunkSwitches?: number;
  trace?: unknown[];
}

interface TestSuiteJson {
  ok: boolean;
  total: number;
  passed: number;
  failed: number;
  cache_hits: number;
  cache_misses: number;
  results: SimTestCaseJson[];
  diagnostics: Array<{ code: string; message: string }>;
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

function parseArgs(): string {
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

function findTsc(): string | null {
  const candidates = [
    "/Users/givigelashvili/Library/pnpm/tsc",
    resolve(__dirname, "../../node_modules/.bin/tsc"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  const w = spawnSync("which", ["tsc"], { encoding: "utf8" });
  return w.status === 0 && w.stdout.trim() ? w.stdout.trim() : null;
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

function countZombieZ3(): number {
  const r = spawnSync("ps", ["-eo", "pid,ppid,comm"], { encoding: "utf8" });
  if (r.status !== 0) return 0;
  let count = 0;
  for (const line of (r.stdout ?? "").split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    const ppid = Number(m[2]);
    const comm = m[3].trim();
    if (comm === "z3" && ppid === process.pid) count++;
  }
  return count;
}

async function runSuite(): Promise<void> {
  const bin = parseArgs();
  const tscBin = findTsc();
  assert(tscBin !== null, "Could not locate tsc for strict .d.ts check");
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  const runtimeFlag = isBun ? "bun" : "node";

  const tempDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(d);
    return d;
  };

  let checks = 0;
  const check = (cond: unknown, label: string): void => {
    assert(cond, label);
    checks++;
  };

  try {
    const orderSrc = readFileSync(ORDER_SERVICE_PATH, "utf8");
    const simSrc = readFileSync(SIM_RACES_PATH, "utf8");

    // -------------------------------------------------------------------------
    // Section 1: Pay-as-you-go runtime sizes (0 B sync incl. string literal "_taut_async.mjs")
    // -------------------------------------------------------------------------
    {
      const syncProj = mkTmp("taut_p3a_sync_");
      const syncOut = join(syncProj, "out");
      writeProjFile(
        syncProj,
        "src/Sync/Only.tt",
        `module Sync.Only\nlevel L1\nrealm shared\npub export fn add(a: Int, b: Int) -> Int = a + b\npub export fn rt_name() -> Text = "_taut_async.mjs"\n`,
      );
      const bs1 = runBin(bin, ["build", "--js", syncProj, "--out", syncOut]);
      check(bs1.status === 0, `sync cold build failed: ${bs1.stderr}`);
      check(!existsSync(join(syncOut, "_taut_async.mjs")), "sync cold build must NOT emit _taut_async.mjs");
      const syncJs = readFileSync(join(syncOut, "Sync.Only.mjs"), "utf8");
      check(!syncJs.includes('from "./_taut_async.mjs"'), "sync module must NOT import _taut_async.mjs");
      // Warm rebuild must also keep 0 B
      const bs2 = runBin(bin, ["build", "--js", syncProj, "--out", syncOut]);
      check(bs2.status === 0, `sync warm build failed: ${bs2.stderr}`);
      check(!existsSync(join(syncOut, "_taut_async.mjs")), "sync warm build must NOT emit _taut_async.mjs");

      const asyncProj = mkTmp("taut_p3a_async_");
      const asyncOut = join(asyncProj, "out");
      writeProjFile(asyncProj, "src/Order/Service.tt", orderSrc);
      const ba = runBin(bin, ["build", "--js", "--no-cache", asyncProj, "--out", asyncOut]);
      check(ba.status === 0, `async build failed: ${ba.stderr}`);
      const asyncRtPath = join(asyncOut, "_taut_async.mjs");
      check(existsSync(asyncRtPath), "async project must emit _taut_async.mjs");
      const asyncEmitGz = gzipSync(readFileSync(asyncRtPath), { level: 9 }).length;

      const simRtBlood = readFileSync(resolve(__dirname, "../pkg/taut_js/src/sim_runtime.blood"), "utf8");
      const simMatch = simRtBlood.match(/r#"([\s\S]*?)"#/);
      check(simMatch !== null, "could not extract sim_runtime.blood JS payload");
      const simGz = gzipSync(Buffer.from(simMatch![1], "utf8"), { level: 9 }).length;
      check(asyncEmitGz + simGz <= 7168, `combined async(${asyncEmitGz}) + sim(${simGz}) = ${asyncEmitGz + simGz} B > 7168 B`);
      console.log(`  [§1] runtime sizes: sync=0B(cold+warm), async=${asyncEmitGz}B gz, sim=${simGz}B gz, combined=${asyncEmitGz + simGz}B gz`);
    }

    // -------------------------------------------------------------------------
    // Section 2: order_service.tt runtime execution + tsc --strict + L3 effectful check
    // -------------------------------------------------------------------------
    {
      const ordProj = mkTmp("taut_p3a_order_");
      const ordOut = join(ordProj, "out");
      writeProjFile(ordProj, "src/Order/Service.tt", orderSrc);
      const build = runBin(bin, ["build", "--js", "--no-cache", ordProj, "--out", ordOut]);
      check(build.status === 0, `order_service build failed: ${build.stdout}\n${build.stderr}`);

      const mod = await import(pathToFileURL(join(ordOut, "_internal/Order.Service.mjs")).href);
      const rt = await import(pathToFileURL(join(ordOut, "_taut_async.mjs")).href);

      const resRun = await rt.runAsync(async (ctx: unknown) => mod.run_order_service(ctx, [1, 2, 3]));
      check(resRun === 46, `run_order_service([1,2,3]) expected 46, got ${String(resRun)}`);

      const recRes = await rt.runAsync(async (ctx: unknown) =>
        mod.id_async_thenable(ctx, { $then: 777, id: 1, amount: 1250 })
      );
      check(recRes.$then === 777, `id_async_thenable mangled $then expected 777, got ${JSON.stringify(recRes)}`);

      // Strict TypeScript check on emitted .d.ts (including Scope / Task<T> export refs!)
      const dtsProj = mkTmp("taut_p3a_dts_");
      const dtsOut = join(dtsProj, "out");
      writeProjFile(
        dtsProj,
        "src/Dts/Refs.tt",
        `module Dts.Refs\nlevel L1\nrealm server\npub export fn touch(t: Task(Int), s: Scope) -> Int = 1\n`,
      );
      const bd = runBin(bin, ["build", "--js", "--no-cache", dtsProj, "--out", dtsOut]);
      check(bd.status === 0, `dts build failed: ${bd.stdout}\n${bd.stderr}`);
      const dtsTxt = readFileSync(join(dtsOut, "Dts.Refs.d.ts"), "utf8");
      check(dtsTxt.includes("interface Scope") && dtsTxt.includes("interface Task"), `Dts.Refs.d.ts missing Scope/Task interfaces:\n${dtsTxt}`);
      const harnessTs = join(dtsOut, "use_refs.ts");
      writeFileSync(harnessTs, `import * as R from "./Dts.Refs.js";\nexport const _check = typeof R;\n`, "utf8");
      const tsc = spawnSync(
        tscBin!,
        ["--noEmit", "--strict", "--moduleResolution", "nodenext", "--module", "nodenext", "--target", "es2022", harnessTs],
        { encoding: "utf8" },
      );
      check(tsc.status === 0, `Dts.Refs.d.ts tsc --strict failed:\n${tsc.stdout}\n${tsc.stderr}`);

      // Pure L3 core verification (`reserve_cas`, `order_total` Proved; effectful fns MUST be Unknown!)
      const ver = runBin(bin, ["verify", "--ci", "--json", ORDER_SERVICE_PATH]);
      const vj = JSON.parse(ver.stdout) as { modules: Array<{ functions: Array<{ fnName: string; status: string }> }> };
      const fns = vj.modules?.[0]?.functions ?? [];
      const stOf = (name: string) => fns.find((f) => f.fnName === name)?.status;
      check(stOf("reserve_cas") === "Proved", `reserve_cas expected Proved, got ${stOf("reserve_cas")}`);
      check(stOf("order_total") === "Proved", `order_total expected Proved, got ${stOf("order_total")}`);
      check(stOf("load_quote") === "Unknown", `effectful load_quote must be Unknown, got ${stOf("load_quote")}`);
      check(stOf("commit_marker") === "Unknown", `effectful commit_marker must be Unknown, got ${stOf("commit_marker")}`);
      check(stOf("run_order_service") === "Unknown", `async run_order_service must be Unknown, got ${stOf("run_order_service")}`);
      console.log(`  [§2] order_service.tt: run=${resRun}, then=${recRes.$then}, L3 pure=Proved, effectful=Unknown, dts=OK`);
    }

    // -------------------------------------------------------------------------
    // Section 3: Checked FFI, copy-on-egress/ingress, passSignal, thenables & _Fail
    // -------------------------------------------------------------------------
    {
      const ffiProj = mkTmp("taut_p3a_ffi_");
      const ffiOut = join(ffiProj, "out");
      writeProjFile(
        ffiProj,
        "src/Ffi/Demo.tt",
        `module Ffi.Demo
level L1
realm server
pub struct Req {
  id: Int,
}
pub opaque foreign type DbHandle
foreign npm "./mock_ffi.mjs" as Mock
foreign fn Mock.get_user(id: Int) -> Int
  via Promise
  uses { Async }
  access read
  idempotent true
foreign fn Mock.abortable(ms: Int) -> Int
  via Promise
  uses { Async }
  access read
  idempotent true
  cancel AbortSignal
  timeout 15_ms
foreign fn Mock.mutate_req(req: Req) -> Req
  via Promise
  uses { Async }
  access read
  idempotent true
  encode Req.schema
  decode Req.schema
foreign fn Mock.bad_decode() -> Req
  via Promise
  uses { Async }
  access read
  idempotent true
  decode Req.schema
foreign fn Mock.basename(p: Text) -> Text
  access read
  idempotent true
foreign fn Mock.evil_handle() -> DbHandle
  via Promise
  uses { Async }
  access read
  idempotent true
pub export fn call_get_user(id: Int) -> Int uses { Async } = Mock.get_user(id: id).await
pub export fn call_basename(p: Text) -> Text = Mock.basename(p: p)
pub export fn call_mutate_req(id: Int) -> Int uses { Async } = {
  let req = Req { id: id }
  let _ = Mock.mutate_req(req: req).await
  req.id
}
pub export fn call_bad_decode() -> Req uses { Async } = Mock.bad_decode().await
pub export fn call_evil() -> DbHandle uses { Async } = Mock.evil_handle().await
`,
      );
      const bffi = runBin(bin, ["build", "--js", "--no-cache", ffiProj, "--out", ffiOut]);
      check(bffi.status === 0, `ffi build failed: ${bffi.stdout}\n${bffi.stderr}`);

      // Drop mock_ffi.mjs next to _internal/ so emitted `import * as _ffi$Mock from "./mock_ffi.mjs"` resolves
      const mockSrc = `
export let evilThenCalls = 0;
export const evilObj = { then(r) { evilThenCalls++; r("HIJACKED"); } };
export async function get_user(id) {
  if (typeof id !== "number") throw new Error("passSignal leaked AbortSignal into get_user! got " + typeof id);
  return id * 10;
}
export async function abortable(_sig, _ms) { return 1; }
export async function mutate_req(req) { try { req.id = 888; } catch {} return { id: 999 }; }
export async function bad_decode() { return { id: "bogus" }; }
export function basename(p) { return p.split("/").pop(); }
export function evil_handle() { return evilObj; }
`;
      writeFileSync(join(ffiOut, "_internal/mock_ffi.mjs"), mockSrc, "utf8");
      const mockMod = await import(pathToFileURL(join(ffiOut, "_internal/mock_ffi.mjs")).href);
      const ffiMod = await import(pathToFileURL(join(ffiOut, "Ffi.Demo.mjs")).href);

      const u = await ffiMod.call_get_user(7);
      check(u.ok && u.value === 70, `call_get_user(7) expected 70 (no spurious AbortSignal): ${JSON.stringify(u)}`);

      const bn = ffiMod.call_basename("/a/b/c.txt");
      check(bn.ok && bn.value === "c.txt", `call_basename failed: ${JSON.stringify(bn)}`);

      const mr = await ffiMod.call_mutate_req(42);
      check(mr.ok && mr.value === 42, `encode Req.schema must copy-on-egress (expected 42, got ${JSON.stringify(mr)})`);

      let badDecThrew = false;
      try {
        const br = await ffiMod.call_bad_decode();
        badDecThrew = !br.ok;
      } catch {
        badDecThrew = true;
      }
      check(badDecThrew, "decode Req.schema must reject { id: 'bogus' }");

      const ev = await ffiMod.call_evil();
      check(ev.ok && ev.value === mockMod.evilObj && mockMod.evilThenCalls === 0, `opaque foreign thenable leaked or assimilated: calls=${mockMod.evilThenCalls}`);

      // Runtime-level _taut_async.mjs checks (AbortSignal, timeout+grace, on_abort, _Fail)
      const rt = await import(pathToFileURL(join(ffiOut, "_taut_async.mjs")).href);
      let sawAbort = false;
      try {
        await rt.runAsync((ctx: { callForeign: (...a: unknown[]) => Promise<unknown> }) =>
          ctx.callForeign({ op: "abortable", cancel: "AbortSignal", timeout: 15, passSignal: true }, (sig: AbortSignal) =>
            new Promise((_res, rej) => {
              sig.addEventListener("abort", () => { sawAbort = true; rej(new Error("aborted")); });
            })
          )
        );
      } catch {}
      check(sawAbort, "FFI AbortSignal did not abort on timeout");

      let detachTag = "";
      try {
        await rt.runAsync((ctx: { callForeign: (...a: unknown[]) => Promise<unknown> }) =>
          ctx.callForeign({ op: "hung", cancel: "none", timeout: 15, grace: 30 }, () => new Promise(() => {}))
        );
      } catch (e: unknown) {
        detachTag = (e as { tag?: string })?.tag ?? "";
      }
      check(detachTag === "FinalizerTimeout", `expected FinalizerTimeout, got ${detachTag}`);

      // Enclosing timeout(6) must NOT mask FinalizerTimeout from hung cancel:none call with 8 ms grace
      let innerGraceTag = "";
      try {
        await rt.runAsync((ctx: { timeout: (ms: number, b: (s: unknown) => Promise<unknown>) => Promise<unknown> }) =>
          ctx.timeout(6, (s: unknown) =>
            (s as { callForeign: (...a: unknown[]) => Promise<unknown> }).callForeign(
              { op: "hung", cancel: "none", grace: 8 },
              () => new Promise(() => {})
            )
          )
        );
      } catch (e: unknown) {
        innerGraceTag = (e as { tag?: string; name?: string })?.tag ?? (e as { name?: string })?.name ?? "";
      }
      check(innerGraceTag === "FinalizerTimeout", `enclosing timeout masked FinalizerTimeout: got ${innerGraceTag}`);

      // Resolution during grace (timeout 5 ms, grace 40 ms, resolves at 20 ms) MUST STILL fail with Timeout!
      let graceResOk = false;
      try {
        await rt.runAsync((ctx: { callForeign: (...a: unknown[]) => Promise<unknown> }) =>
          ctx.callForeign({ op: "late", cancel: "none", timeout: 5, grace: 40 }, () =>
            new Promise((res) => setTimeout(() => res("too-late"), 20))
          )
        );
        graceResOk = true;
      } catch {}
      check(!graceResOk, "call resolving during grace period must still fail with Timeout");

      console.log("  [§3] checked FFI, copy-on-egress/ingress, passSignal, thenables & grace: OK");
    }

    // -------------------------------------------------------------------------
    // Section 4: Static negative typecheck rejections (Commit 120 complete)
    // -------------------------------------------------------------------------
    {
      const negCases: Array<[string, string, string]> = [
        ["scope_escape", `module Neg.Sc\nlevel L1\nrealm server\npub fn bad() -> Scope uses { Async } = with_scope(fn(s) => s).await\n`, "ScopeEscapeForbidden"],
        ["task_escape", `module Neg.Tk\nlevel L1\nrealm server\npub fn bad() -> Task(Int) uses { Async } = with_scope(fn(s) => Scope.spawn(s, fn() => 1)).await\n`, "ScopeEscapeForbidden"],
        ["closure_scope_escape", `module Neg.Cl\nlevel L1\nrealm server\npub fn bad() -> fn() -> () uses { Async } = with_scope(fn(s) => fn() => Scope.on_abort(s, fn() => ())).await\n`, "ScopeEscapeForbidden"],
        ["param_scope_spawn_escape", `module Neg.ParSc\nlevel L1\nrealm server\npub fn bad(outer: Scope) -> Int uses { Async } = with_scope(fn(inner) => {\n  let _ = Scope.spawn(outer, fn() => Scope.spawn(inner, fn() => 1))\n  0\n}).await\n`, "ScopeEscapeForbidden"],
        ["param_scope_on_abort_escape", `module Neg.ParAb\nlevel L1\nrealm server\npub fn bad(outer: Scope) -> Int uses { Async } = with_scope(fn(inner) => {\n  Scope.on_abort(outer, fn() => Scope.on_abort(inner, fn() => ()))\n  0\n}).await\n`, "ScopeEscapeForbidden"],
        ["ref_helper_escape", `module Neg.RefH\nlevel L1\nrealm server\nfn stash(r: Ref(fn() -> () uses { Async }), f: fn() -> () uses { Async }) -> () = Ref.set(r, f)\npub fn bad() -> Int uses { Async } = {\n  let cell: Ref(fn() -> () uses { Async }) = Ref.new(fn() => ())\n  with_scope(fn(s) => {\n    stash(r: cell, f: fn() => Scope.on_abort(s, fn() => ()))\n    0\n  }).await\n}\n`, "TypeMismatch"],
        ["captured_ref_closure_escape", `module Neg.CapRef\nlevel L1\nrealm server\npub fn bad() -> Int uses { Async } = {\n  let cell: Ref(fn() -> ()) = Ref.new(fn() => ())\n  let put = fn(g: fn() -> ()) => Ref.set(cell, g)\n  with_scope(fn(s) => {\n    put(fn() => Scope.on_abort(s, fn() => ()))\n    0\n  }).await\n}\n`, "TypeMismatch"],
        ["duration_in_expr", `module Neg.Dur\nlevel L1\nrealm shared\npub export fn f() -> Int = 10_seconds\n`, ""],
        ["retry_non_idempotent", `module Neg.Retry\nlevel L1\nrealm server\nforeign npm "pay" as Pay\nforeign fn Pay.charge() -> Int idempotent false\npub fn bad() -> Int uses { NonIdempotent } = Schedule.retry(3, fn() => Pay.charge())\n`, "RetryNonIdempotent"],
        ["retry_bad_arity", `module Neg.RetryAr\nlevel L1\nrealm server\nfn takes_int(x: Int) -> Int = x\npub fn bad() -> Int = Schedule.retry(3, takes_int)\n`, ""],
        ["retry_non_fn", `module Neg.RetryNf\nlevel L1\nrealm server\npub fn bad() -> Int = Schedule.retry(3, 42)\n`, ""],
        ["retry_undeclared_fail", `module Neg.RetryFl\nlevel L1\nrealm server\npub error E = | Bad\nfn f() -> Int fails E = fail E.Bad\npub fn bad() -> Int = Schedule.retry(3, fn() => f())\n`, ""],
        ["unawaited_async_fn_val", `module Neg.FnVal\nlevel L1\nrealm server\nfn slow() -> Int uses { Async } = 1\npub fn bad() -> Int uses { Async } = {\n  let g = slow\n  g()\n}\n`, "UnhandledAsync"],
        ["sync_map_async_cb", `module Neg.MapAsync\nlevel L1\nrealm server\nimport Core.Array\npub fn bad(xs: Array(Int)) -> Array(Int) uses { Async } = Array.map(xs, fn(x) => Scope.step_read("k", fn() => x).await)\n`, ""],
        ["cap_realm_violation", `module Neg.CapRealm\nlevel L1\nrealm shared\npub cap SrvOnly in realm server\npub fn bad() -> Int uses { SrvOnly } = 1\n`, "Realm"],
        ["layer_provides_async", `module Neg.LayAsync\nlevel L1\nrealm server\npub layer L provides { Async } = { Async: 1, }\n`, ""],
        ["cyclic_layer", `module Neg.CycLayer\nlevel L1\nrealm server\npub cap A\npub cap B\npub layer LA provides { A } = LB\npub layer LB provides { B } = LA\n`, "CyclicLayer"],
        ["layer_cap_leak", `module Neg.LayerLeak\nlevel L1\nrealm server\npub cap Db in realm server\nfn q() -> Int uses { Db } = 1\npub layer L provides { Db } = { Db: 1, }\npub fn bad() -> Int = {\n  let _ = with_layer(L, fn() => q())\n  q()\n}\n`, "MissingCapability"],
        ["missing_async", `module Neg.NoAsync\nlevel L1\nrealm server\npub fn bad() -> Int = with_scope(fn(s) => 1).await\n`, "MissingCapability"],
        ["unhandled_async", `module Neg.NoAwait\nlevel L1\nrealm server\npub fn bad() -> Int uses { Async } = with_scope(fn(s) => 1)\n`, "UnhandledAsync"],
        ["predecl_bad_hof", `module Neg.PreHof\nlevel L1\nrealm server\nimport Core.Array\npub fn bad_cb(x: Text) -> Int = 1\npub fn f(xs: Array(Int)) -> Array(Int) uses { Async } = Array.map_par_async(xs, 2, bad_cb).await\n`, "TypeMismatch"],
        ["ref_in_pure_l3", `module Neg.RefL3\nlevel L3\nrealm shared\npub fn bad() -> Int = {\n  let r = Ref.new(1)\n  Ref.get(r)\n}\n`, "MissingCapability"],
        ["ref_in_pure_l3_with_layer", `module Neg.RefL3L\nlevel L3\nrealm server\npub cap Db in realm server\npub layer L provides { Db } = { Db: 1, }\npub fn bad() -> Int = {\n  let r = Ref.new(1)\n  with_layer(L, fn() => Ref.set(r, 2))\n}\n`, "MissingCapability"],
      ];
      for (const [name, src, expectedSub] of negCases) {
        const r = runBin(bin, ["__diff-typecheck", "--stdin"], src);
        const j = JSON.parse(r.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
        check(!j.ok, `neg case ${name} unexpectedly passed typecheck`);
        if (expectedSub) {
          const codes = j.diagnostics.map((d) => d.code);
          check(
            codes.some((c) => c.includes(expectedSub)),
            `neg case ${name} expected diag containing '${expectedSub}', got ${JSON.stringify(codes)}`,
          );
        }
      }
      // Positive ergonomics: `fn body(s: Scope) -> Int = 1; with_scope(body).await` & `let t: Task(Int)`
      const posErg = runBin(
        bin,
        ["__diff-typecheck", "--stdin"],
        `module Pos.Erg\nlevel L1\nrealm server\nfn body(s: Scope) -> Int = 1\npub fn ok1() -> Int uses { Async } = with_scope(body).await\npub fn ok2() -> Int uses { Async } = with_scope(fn(s) => {\n  let t: Task(Int) = Scope.spawn(s, fn() => 42)\n  t.await\n}).await\n`,
      );
      const posJ = JSON.parse(posErg.stdout) as { ok: boolean; diagnostics: Array<{ code: string; message: string }> };
      check(posJ.ok, `positive Scope/Task ergonomics failed: ${JSON.stringify(posJ.diagnostics)}`);

      // Cross-module `with_layer(Leaf.MyLayer, ...)`
      const xmProj = mkTmp("taut_p3a_xmlay_");
      const xmOut = join(xmProj, "out");
      writeProjFile(
        xmProj,
        "src/Pkg/Leaf.tt",
        `module Pkg.Leaf\nlevel L1\nrealm server\npub cap MyCap in realm server\npub fn use_c() -> Int uses { MyCap } = 99\npub layer MyLayer provides { MyCap } = { MyCap: 1, }\n`,
      );
      writeProjFile(
        xmProj,
        "src/Pkg/App.tt",
        `module Pkg.App\nlevel L1\nrealm server\nimport Pkg.Leaf\npub export fn run() -> Int = with_layer(Leaf.MyLayer, fn() => Leaf.use_c())\n`,
      );
      const bxm = runBin(bin, ["build", "--js", "--no-cache", xmProj, "--out", xmOut]);
      check(bxm.status === 0, `cross-module with_layer build failed: ${bxm.stdout}\n${bxm.stderr}`);
      const xmMod = await import(pathToFileURL(join(xmOut, "Pkg.App.mjs")).href);
      const xmRes = xmMod.run();
      check(xmRes.ok && xmRes.value === 99, `cross-module with_layer expected 99, got ${JSON.stringify(xmRes)}`);
      console.log(`  [§4] static negative (${negCases.length}/${negCases.length}) + Scope/Task erg + cross-mod with_layer: OK`);
    }

    // -------------------------------------------------------------------------
    // Section 5: End-to-end async semantics (.await in if/match/block/try, 9-path thenables, _Fail, on_abort)
    // -------------------------------------------------------------------------
    {
      const e2eProj = mkTmp("taut_p3a_e2e_");
      const e2eOut = join(e2eProj, "out");
      writeProjFile(
        e2eProj,
        "src/E2e/Async.tt",
        `module E2e.Async
level L1
realm server
import Core.Array
pub error Boom = | Bad
fn async_num(x: Int) -> Int uses { Async } = Scope.step_read("n", fn() => x).await
pub fn await_in_ctrl(flag: Bool) -> Int uses { Async } = {
  let a = if flag { async_num(x: 10).await } else { async_num(x: 20).await }
  let b = match a {
    10 => async_num(x: 3).await,
    _ => async_num(x: 4).await,
  }
  let c = {
    let inner = async_num(x: 5).await
    inner + 1
  }
  a + b + c
}
pub fn retry_sync_in_async() -> Int uses { Async } = {
  Schedule.retry(3, fn() => 7)
}
pub fn on_abort_skips_ok() -> Int uses { Async } = {
  let ran = Ref.new(0)
  with_scope(fn(s) => {
    Scope.on_abort(s, fn() => Ref.set(ran, 1))
    Scope.sleep(1).await
  }).await
  Ref.get(ran)
}
pub fn on_abort_async_cleanup() -> Int uses { Async } = {
  let cleaned = Ref.new(0)
  let _ = try {
    with_scope(fn(s) => {
      Scope.on_abort(s, fn() => {
        Scope.sleep(1).await
        Ref.set(cleaned, 1)
      })
      fail Boom.Bad
    }).await
  } catch {
    Boom.Bad => (),
  }
  Ref.get(cleaned)
}
pub fn generic_id(x: a) -> a uses { Async } = Scope.step_read("gid", fn() => x).await
pub fn inner_id(x: a) -> a uses { Async } = Scope.step_read("iid", fn() => x).await
pub fn mid_id(x: a) -> a uses { Async } = inner_id(x: x).await
fn fail_boom() -> Int fails Boom = fail Boom.Bad
pub fn map_seq_short_circuit(xs: Array(Int)) -> Int uses { Async } fails Boom = {
  let seen = Ref.new(0)
  let _ = try {
    let r = Array.map_seq_async(xs, fn(x) => {
      Ref.set(seen, Ref.get(seen) + 1)
      if x == 2 { fail_boom()? } else { Scope.step_read("ms", fn() => x).await }
    }).await
    let _ = r
  } catch {
    Boom.Bad => (),
  }
  Ref.get(seen)
}
pub fn map_par_fail_cancel() -> Int uses { Async } fails Boom = {
  let sib_ok = Ref.new(0)
  let _ = try {
    Array.map_par_async([0, 1], 2, fn(x) => {
      if x == 0 {
        Scope.sleep(500).await
        0
      } else {
        Scope.sleep(5).await
        fail_boom()?
      }
    }).await
  } catch {
    Boom.Bad => {
      Ref.set(sib_ok, 1)
      [0]
    },
  }
  Ref.get(sib_ok)
}
pub fn retry_async_fail() -> Int uses { Async } fails Boom = {
  let tries = Ref.new(0)
  let _ = try {
    Schedule.retry(3, fn() => {
      Ref.set(tries, Ref.get(tries) + 1)
      if Ref.get(tries) < 3 { fail_boom()? } else { Scope.step_read("ra", fn() => 99).await }
    }).await
  } catch {
    Boom.Bad => 0,
  }
  Ref.get(tries)
}
pub fn non_tail_par_fail() -> Int uses { Async } fails Boom = {
  let caught = Ref.new(0)
  let _ = try {
    let _ = Array.map_par_async([1, 2], 2, fn(x) => fail_boom()?).await
    99
  } catch {
    Boom.Bad => {
      Ref.set(caught, 1)
      0
    },
  }
  Ref.get(caught)
}
pub fn non_tail_scope_fail() -> Int uses { Async } fails Boom = {
  let caught = Ref.new(0)
  let _ = try {
    let _ = with_scope(fn(s) => fail_boom()?).await
    99
  } catch {
    Boom.Bad => {
      Ref.set(caught, 1)
      0
    },
  }
  Ref.get(caught)
}
`,
      );
      const be2e = runBin(bin, ["build", "--js", "--no-cache", e2eProj, "--out", e2eOut]);
      check(be2e.status === 0, `e2e async build failed: ${be2e.stdout}\n${be2e.stderr}`);
      const em = await import(pathToFileURL(join(e2eOut, "_internal/E2e.Async.mjs")).href);
      const rt = await import(pathToFileURL(join(e2eOut, "_taut_async.mjs")).href);

      const ctrl = await rt.runAsync((c: unknown) => em.await_in_ctrl(c, true));
      check(ctrl === 19, `await_in_ctrl(true) expected 19, got ${ctrl}`);
      const rsy = await rt.runAsync((c: unknown) => em.retry_sync_in_async(c));
      check(rsy === 7, `retry_sync_in_async expected 7, got ${rsy}`);
      const okSk = await rt.runAsync((c: unknown) => em.on_abort_skips_ok(c));
      check(okSk === 0, `on_abort must NOT run on Ok exit, got ${okSk}`);
      const ac = await rt.runAsync((c: unknown) => em.on_abort_async_cleanup(c));
      check(ac === 1, `async cleanup inside on_abort must finish cleanly, got ${ac}`);

      // Generic thenable passthrough (single & nested `mid_id -> inner_id`, zero .then calls, no double-boxing!)
      let tc = 0;
      const evil = { then(r: (v: string) => void) { tc++; r("HIJACKED"); } };
      const gOut = await rt.runAsync((c: unknown) => em.generic_id(c, rt._tautBox(evil)));
      check(tc === 0 && rt._tautUnbox(gOut) === evil, `generic_id called .then (${tc} times) or mangled value`);
      const mOut = await rt.runAsync((c: unknown) => em.mid_id(c, rt._tautBox(evil)));
      check(tc === 0 && rt._tautUnbox(mOut) === evil, `mid_id -> inner_id called .then (${tc} times) or double-boxed`);

      // `_Fail` short-circuit in map_seq_async, sibling cancel in map_par_async, async Schedule.retry w/ .await & numeric policy
      const mss = await rt.runAsync((c: unknown) => em.map_seq_short_circuit(c, [1, 2, 3]));
      check(mss === 2, `map_seq_short_circuit expected 2, got ${mss}`);
      const mpc = await rt.runAsync((c: unknown) => em.map_par_fail_cancel(c));
      check(mpc === 1, `map_par_fail_cancel expected 1, got ${mpc}`);
      const raf = await rt.runAsync((c: unknown) => em.retry_async_fail(c));
      check(raf === 3, `retry_async_fail expected 3, got ${raf}`);
      const ntp = await rt.runAsync((c: unknown) => em.non_tail_par_fail(c));
      check(ntp === 1, `non_tail_par_fail expected 1, got ${ntp}`);
      const nts = await rt.runAsync((c: unknown) => em.non_tail_scope_fail(c));
      check(nts === 1, `non_tail_scope_fail expected 1, got ${nts}`);
      console.log("  [§5] e2e async control-flow, sync/async retry, _Fail (incl. non-tail), on_abort & nested thenables: OK");
    }

    // -------------------------------------------------------------------------
    // Section 6: Deterministic Simulator (`tautc test --sim --dpor --shrink`)
    // -------------------------------------------------------------------------
    {
      const simProj = mkTmp("taut_p3a_sim_");
      const cacheDir = join(simProj, ".taut-cache");
      writeProjFile(simProj, "src/Sim/Races.tt", simSrc);

      const t0 = performance.now();
      const s1 = runBin(bin, [
        "test", "--sim", "--dpor", "--shrink", "--seed", "42", "--max-schedules", "64",
        "--runtime", runtimeFlag, "--cache-dir", cacheDir, "--json", simProj,
      ]);
      const wallMs = performance.now() - t0;
      const j1 = JSON.parse(s1.stdout) as TestSuiteJson;
      const byFn = (j: TestSuiteJson, name: string) => j.results.find((r) => r.fn === name);

      const bug = byFn(j1, "double_reservation_bug");
      check(bug !== undefined && !bug.ok, `double_reservation_bug should fail: ${JSON.stringify(bug)}`);
      check(bug!.message.includes("double reservation detected"), `unexpected bug msg: ${bug!.message}`);
      check(
        (bug!.shrunkSwitches ?? 99) <= (bug!.originalSwitches ?? 99) && (bug!.shrunkSwitches ?? 99) <= 3,
        `expected shrunkSwitches <= orig && <= 3, got orig=${bug!.originalSwitches} shrunk=${bug!.shrunkSwitches}`,
      );

      const cas = byFn(j1, "double_reservation_cas_fixed");
      check(cas !== undefined && cas.ok, `double_reservation_cas_fixed should pass: ${JSON.stringify(cas)}`);
      check((cas!.schedulesExplored ?? 0) > 1, `CAS should explore >1 DPOR schedule, got ${cas!.schedulesExplored}`);

      const leak = byFn(j1, "cleanup_leak_bug");
      check(leak !== undefined && !leak.ok && leak.message.includes("lock leaked"), `cleanup_leak_bug must fail with 'lock leaked': ${JSON.stringify(leak)}`);

      const fixed = byFn(j1, "cleanup_on_abort_fixed");
      check(fixed !== undefined && fixed.ok, `cleanup_on_abort_fixed must PASS: ${JSON.stringify(fixed)}`);

      const vt = byFn(j1, "grace_timeout_virtual_clock");
      check(vt !== undefined && !vt.ok && wallMs < 5000, `grace_timeout_virtual_clock unexpected: ${JSON.stringify(vt)}`);

      // Warm cache hits preserve stats
      const s2 = runBin(bin, [
        "test", "--sim", "--dpor", "--shrink", "--seed", "42", "--max-schedules", "64",
        "--runtime", runtimeFlag, "--cache-dir", cacheDir, "--json", simProj,
      ]);
      const j2 = JSON.parse(s2.stdout) as TestSuiteJson;
      check(j2.cache_hits === j1.total && j2.cache_misses === 0, `expected all warm cache hits, got ${j2.cache_hits}/${j2.cache_misses}`);
      const bug2 = byFn(j2, "double_reservation_bug");
      check(
        bug2?.schedulesExplored === bug?.schedulesExplored && bug2?.shrunkSwitches === bug?.shrunkSwitches,
        "warm cache did not preserve simulation stats",
      );

      // Extra simulator checks: `simulate = false`, `simulate = fail E.Bad`, 8 nested `with_scope`s, nested-spawn DPOR
      const extraProj = mkTmp("taut_p3a_simx_");
      writeProjFile(
        extraProj,
        "src/Sim/Extra.tt",
        `module Sim.Extra
level L1
realm server
pub error E = | Bad
simulate "ret_false" = false
simulate "ret_fail" fails E = fail E.Bad
simulate "nest8" uses { Async } = {
  with_scope(fn(s1) => with_scope(fn(s2) => with_scope(fn(s3) => with_scope(fn(s4) => with_scope(fn(s5) => with_scope(fn(s6) => with_scope(fn(s7) => with_scope(fn(s8) => Scope.step_read("k", fn() => 1).await).await).await).await).await).await).await).await).await
}
simulate "nested_spawn_race" uses { Async } = {
  let stock = Ref.new(1)
  let reserved = Ref.new(0)
  with_scope(fn(sc) => {
    let a = Scope.spawn(sc, fn() => {
      let inner = Scope.spawn(sc, fn() => {
        let s = Scope.step_read("nk", fn() => Ref.get(stock)).await
        if s >= 1 {
          Scope.step_write("nk", fn() => {
            Ref.set(stock, s - 1)
            Ref.set(reserved, Ref.get(reserved) + 1)
          }).await
        }
      })
      inner.await
    })
    let b = Scope.spawn(sc, fn() => {
      let s = Scope.step_read("nk", fn() => Ref.get(stock)).await
      if s >= 1 {
        Scope.step_write("nk", fn() => {
          Ref.set(stock, s - 1)
          Ref.set(reserved, Ref.get(reserved) + 1)
        }).await
      }
    })
    a.await
    b.await
  }).await
  Assert.that(Ref.get(reserved) <= 1, "nested race detected")
}
`,
      );
      for (const seed of ["0", "2"]) {
        const sx = runBin(bin, ["test", "--sim", "--dpor", "--shrink", "--seed", seed, "--max-schedules", "64", "--runtime", runtimeFlag, "--no-cache", "--json", extraProj]);
        const jx = JSON.parse(sx.stdout) as TestSuiteJson;
        check(jx.diagnostics.length === 0, `Sim.Extra diags (seed=${seed}): ${JSON.stringify(jx.diagnostics)}`);
        check(byFn(jx, "ret_false")?.ok === false, `ret_false must fail (seed=${seed}): ${JSON.stringify(byFn(jx, "ret_false"))}`);
        check(byFn(jx, "ret_fail")?.ok === false, `ret_fail must fail (seed=${seed})`);
        check(byFn(jx, "nest8")?.ok === true, `nest8 must pass without Deadlock (seed=${seed}): ${JSON.stringify(byFn(jx, "nest8"))}`);
        const nr = byFn(jx, "nested_spawn_race");
        check(nr !== undefined && !nr.ok && nr.message.includes("nested race detected"), `nested_spawn_race missed on seed=${seed}: ${JSON.stringify(nr)}`);
      }
      // `--faults --seed 42` shrinker preserves failure signature & <= switches
      const sf = runBin(bin, ["test", "--sim", "--faults", "--shrink", "--seed", "42", "--max-schedules", "64", "--runtime", runtimeFlag, "--no-cache", "--json", simProj]);
      const jf = JSON.parse(sf.stdout) as TestSuiteJson;
      const fBug = byFn(jf, "double_reservation_bug");
      check(fBug !== undefined && !fBug.ok && (fBug.shrunkSwitches ?? 99) <= (fBug.originalSwitches ?? 99), `fault shrink violated: ${JSON.stringify(fBug)}`);
      console.log(`  [§6] sim (${runtimeFlag}): bug shrunk ${bug!.originalSwitches}->${bug!.shrunkSwitches}, leak=locked, fixed=ok, nest8=ok, nested_race(0,2)=caught, faults_shrink=${fBug!.originalSwitches}->${fBug!.shrunkSwitches}, warmHits=${j2.cache_hits}`);
    }

    const z3Left = countZombieZ3();
    check(z3Left === 0, `lingering zombie z3 processes: ${z3Left}`);
    console.log(`PASS diff_phase3a (${runtimeFlag}): ${checks}/${checks} checks, zombieZ3=${z3Left}`);
  } finally {
    for (const d of tempDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }
}

runSuite().catch((e) => {
  console.error(String(e));
  process.exit(1);
});
