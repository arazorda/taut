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
        `module Sync.Only\nlevel L1\nrealm shared\npub export fn add(a: Int, b: Int) -> Int = a + b\npub export fn rt_name() -> Text = "_taut_async.mjs"\npub export fn rt_imp() -> Text = "from './_taut_async.mjs'"\n`,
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

      // Commit 122: cold -> warm -> import async build keeps _taut_async.mjs intact (even w/ multi-line import headers)
      const asyncCache = join(asyncProj, ".taut-cache");
      const asyncOutW = join(asyncProj, "out_warm");
      const bw1 = runBin(bin, ["build", "--js", "--cache-dir", asyncCache, asyncProj, "--out", asyncOutW]);
      check(bw1.status === 0 && existsSync(join(asyncOutW, "_taut_async.mjs")), `async cold cached build missing _taut_async.mjs: ${bw1.stderr}`);
      const bw2 = runBin(bin, ["build", "--js", "--cache-dir", asyncCache, asyncProj, "--out", asyncOutW]);
      check(bw2.status === 0 && existsSync(join(asyncOutW, "_taut_async.mjs")), `async warm rebuild deleted _taut_async.mjs: ${bw2.stderr}`);
      const wMod = await import(pathToFileURL(join(asyncOutW, "_internal/Order.Service.mjs")).href);
      const wRt = await import(pathToFileURL(join(asyncOutW, "_taut_async.mjs")).href);
      check((await wRt.runAsync((c: unknown) => wMod.run_order_service(c, [1, 2, 3]))) === 46, "warm async build import failed");
      // Tampered _taut_async.mjs must be overwritten on warm rebuild via BLAKE3 stamp
      writeFileSync(join(asyncOutW, "_taut_async.mjs"), "// CORRUPTED\n", "utf8");
      const bw3 = runBin(bin, ["build", "--js", "--cache-dir", asyncCache, asyncProj, "--out", asyncOutW]);
      check(bw3.status === 0 && !readFileSync(join(asyncOutW, "_taut_async.mjs"), "utf8").includes("CORRUPTED"), "warm rebuild failed to overwrite tampered _taut_async.mjs");
      // Mixed sync/async partial rebuild preserves _taut_async.mjs
      const mixProj = mkTmp("taut_p3a_mix_");
      const mixOut = join(mixProj, "out");
      const mixCache = join(mixProj, ".taut-cache");
      writeProjFile(mixProj, "src/Mix/A.tt", `module Mix.A\nlevel L1\nrealm server\npub fn slow(x: Int) -> Int uses { Async } = Scope.step_read("m", fn() => x).await\n`);
      writeProjFile(mixProj, "src/Mix/B.tt", `module Mix.B\nlevel L1\nrealm shared\npub export fn inc(x: Int) -> Int = x + 1\n`);
      check(runBin(bin, ["build", "--js", "--cache-dir", mixCache, mixProj, "--out", mixOut]).status === 0, "mixed cold build failed");
      writeProjFile(mixProj, "src/Mix/B.tt", `module Mix.B\nlevel L1\nrealm shared\npub export fn inc(x: Int) -> Int = x + 2\n`);
      check(runBin(bin, ["build", "--js", "--cache-dir", mixCache, mixProj, "--out", mixOut]).status === 0 && existsSync(join(mixOut, "_taut_async.mjs")), "mixed partial rebuild deleted _taut_async.mjs");

      const simRtBlood = readFileSync(resolve(__dirname, "../pkg/taut_js/src/sim_runtime.blood"), "utf8");
      const simMatch = simRtBlood.match(/r#"([\s\S]*?)"#/);
      check(simMatch !== null, "could not extract sim_runtime.blood JS payload");
      const simGz = gzipSync(Buffer.from(simMatch![1], "utf8"), { level: 9 }).length;
      check(asyncEmitGz + simGz <= 7168, `combined async(${asyncEmitGz}) + sim(${simGz}) = ${asyncEmitGz + simGz} B > 7168 B`);
      console.log(`  [§1] runtime sizes: sync=0B(cold+warm), async=${asyncEmitGz}B gz, sim=${simGz}B gz, combined=${asyncEmitGz + simGz}B gz, warm/mixed/stamp=OK`);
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

      // Strict TypeScript check on emitted .d.ts (including Scope / Task<T> in fn, pub error, pub opaque, struct!)
      const dtsProj = mkTmp("taut_p3a_dts_");
      const dtsOut = join(dtsProj, "out");
      writeProjFile(
        dtsProj,
        "src/Dts/Refs.tt",
        `module Dts.Refs\nlevel L1\nrealm server\npub error AsyncErr = | Held(Task(Int)) | InScope(Scope)\npub struct Holder { s: Scope, t: Task(Int), }\npub export fn touch(t: Task(Int), s: Scope) -> Int = 1\n`,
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
@pure_foreign
foreign fn Mock.basename(p: Text) -> Text
  access read
  idempotent true
foreign fn Mock.evil_handle() -> DbHandle
  via Promise
  uses { Async }
  access read
  idempotent true
foreign fn Mock.two(a: Int, r: Req) -> Int
  via Promise
  uses { Async }
  access read
  idempotent true
  encode Req.schema
foreign fn Mock.merge(r1: Req, r2: Req) -> Int
  via Promise
  uses { Async }
  access read
  idempotent true
  encode Req.schema
pub export fn call_get_user(id: Int) -> Int uses { Async } = Mock.get_user(id: id).await
pub export fn call_basename(p: Text) -> Text = Mock.basename(p: p)
pub export fn call_mutate_req(id: Int) -> Int uses { Async } = {
  let req = Req { id: id }
  let _ = Mock.mutate_req(req: req).await
  req.id
}
pub export fn call_two(id: Int) -> Int uses { Async } = {
  let req = Req { id: id }
  let _ = Mock.two(a: 1, r: req).await
  req.id
}
pub export fn call_merge(a: Int, b: Int) -> Int uses { Async } = {
  let r1 = Req { id: a }
  let r2 = Req { id: b }
  let _ = Mock.merge(r1: r1, r2: r2).await
  r1.id + r2.id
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
export async function two(a, r) { try { r.id = 777; } catch {} return a + r.id; }
export async function merge(r1, r2) { try { r1.id = 666; } catch {} try { r2.id = 777; } catch {} return r1.id + r2.id; }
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

      const mr2 = await ffiMod.call_two(42);
      check(mr2.ok && mr2.value === 42, `2-param encode Req.schema must copy-on-egress (expected 42, got ${JSON.stringify(mr2)})`);

      const mr3 = await ffiMod.call_merge(11, 22);
      check(mr3.ok && mr3.value === 33, `multi-param (r1: Req, r2: Req) encode Req.schema must copy BOTH params (expected 33, got ${JSON.stringify(mr3)})`);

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

      // Thrown _Fail in unjoined spawn aborts parent immediately and returns _Fail (not TautInterruptError)
      let thrownFailOut: unknown;
      let thrownFailThrew = false;
      try {
        thrownFailOut = await rt.runAsync((ctx: any) => ctx.withScope(async (s: any) => {
          const f = { _tautFail: true, _fail: true, error: { _kind: "M.E.ThrownFail" } };
          s.spawn(async (c: any) => { await c.sleep(5); throw f; });
          await s.scheduleRetry(5, async () => { await s.sleep(50); return f; });
          return "unreachable";
        }));
      } catch (e) {
        thrownFailThrew = true;
        thrownFailOut = e;
      }
      check(!thrownFailThrew && (thrownFailOut as any)?._tautFail === true && (thrownFailOut as any)?.error?._kind === "M.E.ThrownFail",
        `thrown _Fail in unjoined spawn + scheduleRetry must return _Fail, got threw=${thrownFailThrew} val=${String(thrownFailOut)}`);

      // Commit 122: immediately joined synchronous throw of _Fail in spawn (runAsync === true)
      const syncJoinProd = await rt.runAsync((ctx: any) => ctx.withScope(async (s: any) => {
        const t = s.spawn(() => { throw { _tautFail: true, _fail: true, error: { _kind: "E.Bad" } }; });
        try { await t.join(); } catch {}
        return !s.aborted;
      }));
      check(syncJoinProd === true, `runAsync immediately joined sync-throw _Fail must return true, got ${syncJoinProd}`);

      // Commit 123: immediate-cancel spawn skips body (does not hang waiting for abort event)
      const immCancelProd = await rt.runAsync((ctx: any) => ctx.withScope(async (s: any) => {
        s.spawn((child: any) => new Promise((r) => child.signal.addEventListener("abort", r, { once: true }))).cancel();
        return true;
      }));
      check(immCancelProd === true, `runAsync immediate-cancel spawn must resolve true, got ${immCancelProd}`);

      // Commit 122: cross-module qualified `encode Req.schema` must NOT encode `Other.Req`
      const qencProj = mkTmp("taut_p3a_qenc_");
      const qencOut = join(qencProj, "out");
      writeProjFile(qencProj, "src/Other/Types.tt", `module Other.Types\nlevel L1\nrealm server\npub struct Req {\n  n: Int,\n}\n`);
      writeProjFile(
        qencProj,
        "src/Main/App.tt",
        `module Main.App\nlevel L1\nrealm server\nimport Other.Types\npub struct Req {\n  id: Int,\n}\nforeign npm "./mock_q.mjs" as Mock\nforeign fn Mock.read(a: Req, b: Types.Req) -> Int\n  via Promise\n  uses { Async }\n  access read\n  idempotent true\n  encode Req.schema\npub export fn call_read(a: Int, b: Int) -> Int uses { Async } = {\n  let x = Req { id: a }\n  let y = Types.Req { n: b }\n  Mock.read(a: x, b: y).await\n}\n`,
      );
      const bqe = runBin(bin, ["build", "--js", "--no-cache", qencProj, "--out", qencOut]);
      check(bqe.status === 0, `qualified encode build failed: ${bqe.stdout}\n${bqe.stderr}`);
      writeFileSync(join(qencOut, "_internal/mock_q.mjs"), `export async function read(a, b) { if (!Object.isFrozen(a)) throw new Error("a:Req must be encoded/frozen"); if (Object.isFrozen(b)) throw new Error("b:Other.Req must NOT be encoded by Main.Req schema"); return b.n; }\n`, "utf8");
      const qeMod = await import(pathToFileURL(join(qencOut, "Main.App.mjs")).href);
      const qeRes = await qeMod.call_read(10, 42);
      check(qeRes.ok && qeRes.value === 42, `qualified encode corrupted Other.Req (expected 42, got ${JSON.stringify(qeRes)})`);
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
        ["duration_in_expr", `module Neg.Dur\nlevel L1\nrealm shared\npub export fn f() -> Int = 10_seconds\n`, "InvalidNumberLiteral"],
        ["retry_non_idempotent", `module Neg.Retry\nlevel L1\nrealm server\nforeign npm "pay" as Pay\nforeign fn Pay.charge() -> Int idempotent false\npub fn bad() -> Int uses { NonIdempotent } = Schedule.retry(3, fn() => Pay.charge())\n`, "RetryNonIdempotent"],
        ["retry_bad_arity", `module Neg.RetryAr\nlevel L1\nrealm server\nfn takes_int(x: Int) -> Int = x\npub fn bad() -> Int = Schedule.retry(3, takes_int)\n`, "ArityMismatch"],
        ["retry_non_fn", `module Neg.RetryNf\nlevel L1\nrealm server\npub fn bad() -> Int = Schedule.retry(3, 42)\n`, "TypeMismatch"],
        ["retry_undeclared_fail", `module Neg.RetryFl\nlevel L1\nrealm server\npub error E = | Bad\nfn f() -> Int fails E = fail E.Bad\npub fn bad() -> Int = Schedule.retry(3, fn() => f())\n`, "Unhandled"],
        ["unawaited_async_fn_val", `module Neg.FnVal\nlevel L1\nrealm server\nfn slow() -> Int uses { Async } = 1\npub fn bad() -> Int uses { Async } = {\n  let g = slow\n  g()\n}\n`, "UnhandledAsync"],
        ["sync_map_async_cb", `module Neg.MapAsync\nlevel L1\nrealm server\nimport Core.Array\npub fn bad(xs: Array(Int)) -> Array(Int) uses { Async } = Array.map(xs, fn(x) => Scope.step_read("k", fn() => x).await)\n`, "TypeMismatch"],
        ["cap_realm_violation", `module Neg.CapRealm\nlevel L1\nrealm shared\npub cap SrvOnly in realm server\npub fn bad() -> Int uses { SrvOnly } = 1\n`, "Realm"],
        ["layer_provides_async", `module Neg.LayAsync\nlevel L1\nrealm server\npub layer L provides { Async } = { Async: 1, }\n`, "Layer"],
        ["cyclic_layer", `module Neg.CycLayer\nlevel L1\nrealm server\npub cap A\npub cap B\npub layer LA provides { A } = LB\npub layer LB provides { B } = LA\n`, "CyclicLayer"],
        ["layer_cap_leak", `module Neg.LayerLeak\nlevel L1\nrealm server\npub cap Db in realm server\nfn q() -> Int uses { Db } = 1\npub layer L provides { Db } = { Db: 1, }\npub fn bad() -> Int = {\n  let _ = with_layer(L, fn() => q())\n  q()\n}\n`, "MissingCapability"],
        ["missing_async", `module Neg.NoAsync\nlevel L1\nrealm server\npub fn bad() -> Int = with_scope(fn(s) => 1).await\n`, "MissingCapability"],
        ["unhandled_async", `module Neg.NoAwait\nlevel L1\nrealm server\npub fn bad() -> Int uses { Async } = with_scope(fn(s) => 1)\n`, "UnhandledAsync"],
        ["predecl_bad_hof", `module Neg.PreHof\nlevel L1\nrealm server\nimport Core.Array\npub fn bad_cb(x: Text) -> Int = 1\npub fn f(xs: Array(Int)) -> Array(Int) uses { Async } = Array.map_par_async(xs, 2, bad_cb).await\n`, "TypeMismatch"],
        ["ref_in_pure_l3", `module Neg.RefL3\nlevel L3\nrealm shared\npub fn bad() -> Int = {\n  let r = Ref.new(1)\n  Ref.get(r)\n}\n`, "MissingCapability"],
        ["ref_in_pure_l3_with_layer", `module Neg.RefL3L\nlevel L3\nrealm server\npub cap Db in realm server\npub layer L provides { Db } = { Db: 1, }\npub fn bad() -> Int = {\n  let r = Ref.new(1)\n  with_layer(L, fn() => Ref.set(r, 2))\n}\n`, "MissingCapability"],
        ["piped_retry_non_idempotent", `module Neg.PipeRetry\nlevel L1\nrealm server\nforeign npm "pay" as Pay\nforeign fn Pay.charge() -> Int idempotent false\npub fn bad() -> Int uses { NonIdempotent } = (fn() => Pay.charge()) |> Schedule.retry\n`, "RetryNonIdempotent"],
        ["piped_sync_map_async_cb", `module Neg.PipeMap\nlevel L1\nrealm server\nimport Core.Array\nfn a(x: Int) -> Int uses { Async } = x\npub fn bad(xs: Array(Int)) -> Array(Int) uses { Async } = xs |> Array.map(a)\n`, "TypeMismatch"],
        ["fold_async_step", `module Neg.FoldAsync\nlevel L1\nrealm server\nimport Core.Array\nfn async_step(acc: Int, x: Int) -> Int uses { Async } = acc + x\npub fn bad(xs: Array(Int)) -> Int uses { Async } = Array.fold(xs, init: 0, step: async_step)\n`, "TypeMismatch"],
        ["domain_duration_bound", `module Neg.DomDur\nlevel L1\nrealm server\npub domain D = Int in 0..=10_seconds\n`, "InvalidNumberLiteral"],
        ["ref_fn_return_escape", `module Neg.RefRetEsc\nlevel L1\nrealm server\npub fn bad() -> Ref(fn() -> ()) uses { Async } = with_scope(fn(s) => {\n  let cell = Ref.new(fn() => ())\n  Ref.set(cell, fn() => Scope.on_abort(s, fn() => ()))\n  cell\n}).await\n`, "ScopeEscapeForbidden"],
        ["ref_record_put_escape", `module Neg.RefRecPut\nlevel L1\nrealm server\npub fn bad() -> () uses { Async } = {\n  let box = { c: Ref.new(fn() => ()) }\n  let put = fn(g: fn() -> ()) => Ref.set(box.c, g)\n  with_scope(fn(s) => {\n    put(fn() => Scope.on_abort(s, fn() => ()))\n  }).await\n}\n`, "TypeMismatch"],
        ["ref_struct_put_escape", `module Neg.RefStructPut\nlevel L1\nrealm server\npub struct Holder {\n  c: Ref(fn() -> ()),\n}\npub fn bad() -> () uses { Async } = {\n  let box = Holder { c: Ref.new(fn() => ()) }\n  let put = fn(g: fn() -> ()) => Ref.set(box.c, g)\n  with_scope(fn(s) => {\n    put(fn() => Scope.on_abort(s, fn() => ()))\n  }).await\n}\n`, "TypeMismatch"],
        ["ref_adt_put_escape", `module Neg.RefAdtPut\nlevel L1\nrealm server\npub type Holder = | Wrap(Ref(fn() -> ()))\npub fn bad() -> () uses { Async } = {\n  let box = Wrap(Ref.new(fn() => ()))\n  let put = fn(g: fn() -> ()) => match box {\n    Wrap(r) => Ref.set(r, g),\n  }\n  with_scope(fn(s) => {\n    put(fn() => Scope.on_abort(s, fn() => ()))\n  }).await\n}\n`, "TypeMismatch"],
        ["ref_struct_param_stash", `module Neg.RefStParam\nlevel L1\nrealm server\npub struct Holder {\n  c: Ref(fn() -> ()),\n}\nfn stash(h: Holder, s: Scope) -> () = Ref.set(h.c, fn() => Scope.on_abort(s, fn() => ()))\npub fn bad() -> () uses { Async } = {\n  let box = Holder { c: Ref.new(fn() => ()) }\n  with_scope(fn(s) => stash(h: box, s: s)).await\n}\n`, "TypeMismatch"],
        ["ref_adt_param_stash", `module Neg.RefAdtParam\nlevel L1\nrealm server\npub type Holder = | Wrap(Ref(fn() -> ()))\nfn stash(h: Holder, s: Scope) -> () = match h {\n  Wrap(r) => Ref.set(r, fn() => Scope.on_abort(s, fn() => ())),\n}\npub fn bad() -> () uses { Async } = {\n  let box = Wrap(Ref.new(fn() => ()))\n  with_scope(fn(s) => stash(h: box, s: s)).await\n}\n`, "TypeMismatch"],
        ["ref_opaque_param_stash", `module Neg.RefOpParam\nlevel L1\nrealm server\nopaque type Holder = Ref(fn() -> ())\nfn stash(h: Holder, s: Scope) -> () = Ref.set(h, fn() => Scope.on_abort(s, fn() => ()))\npub fn bad(box: Holder) -> () uses { Async } = {\n  with_scope(fn(s) => stash(h: box, s: s)).await\n}\n`, "TypeMismatch"],
        ["sync_map_with_layer_async", `module Neg.MapLayerAsync\nlevel L1\nrealm server\nimport Core.Array\npub cap C in realm server\npub layer L provides { C } = { C: 1, }\nfn an(x: Int) -> Int uses { C, Async } = Scope.step_read("k", fn() => x).await\npub fn bad() -> Array(Int) uses { Async } = Array.map([1, 2], fn(x) => with_layer(L, fn() => an(x: 5).await))\n`, "TypeMismatch"],
        ["fold_escape_direct", `module Neg.FoldEscD\nlevel L1\nrealm server\nimport Core.Array\npub fn bad() -> () uses { Async } = {\n  let r = Ref.new(fn() => ())\n  with_scope(fn(s) => {\n    let _ = Array.fold([1], init: fn() => Scope.on_abort(s, fn() => ()), step: fn(f, x) => {\n      Ref.set(r, f)\n      f\n    })\n    ()\n  }).await\n}\n`, "ScopeEscapeForbidden"],
        ["fold_escape_piped", `module Neg.FoldEscP\nlevel L1\nrealm server\nimport Core.Array\npub fn bad() -> () uses { Async } = {\n  let r = Ref.new(fn() => ())\n  with_scope(fn(s) => {\n    let _ = [1] |> Array.fold(init: fn() => Scope.on_abort(s, fn() => ()), step: fn(f, x) => {\n      Ref.set(r, f)\n      f\n    })\n    ()\n  }).await\n}\n`, "ScopeEscapeForbidden"],
        ["piped_fn_val_orphan_escape", `module Neg.PipeFnEsc\nlevel L1\nrealm server\nfn stash2(f: fn() -> (), r: Ref(fn() -> ())) -> () = Ref.set(r, f)\npub fn bad() -> () uses { Async } = {\n  let r = Ref.new(fn() => ())\n  let f = stash2\n  with_scope(fn(s) => {\n    let g = fn() => Scope.on_abort(s, fn() => ())\n    g |> f(r)\n  }).await\n}\n`, "TypeMismatch"],
        ["outer_ref_in_inner_holder", `module Neg.OutRefInH\nlevel L1\nrealm server\npub struct H {\n  c: Ref(fn() -> ()),\n}\nfn pair(h: H, s: Scope) -> Int = {\n  Ref.set(h.c, fn() => Scope.on_abort(s, fn() => ()))\n  7\n}\npub fn bad() -> Int uses { Async } = {\n  let r = Ref.new(fn() => ())\n  with_scope(fn(s) => pair(h: H { c: r }, s: s)).await\n}\n`, "TypeMismatch"],
        ["outer_holder_with_inner_scope", `module Neg.OutHInS\nlevel L1\nrealm server\npub struct H {\n  c: Ref(fn() -> ()),\n}\nfn pair(h: H, s: Scope) -> Int = {\n  Ref.set(h.c, fn() => Scope.on_abort(s, fn() => ()))\n  7\n}\npub fn bad() -> Int uses { Async } = with_scope(fn(o) => {\n  let h = H { c: Ref.new(fn() => ()) }\n  with_scope(fn(i) => pair(h: h, s: i)).await\n}).await\n`, "TypeMismatch"],
        ["retry_with_layer_no_await", `module Neg.RetryLayNoAw\nlevel L1\nrealm server\npub cap C in realm server\npub layer L provides { C } = { C: 1, }\nfn task() -> Int uses { C, Async } = Scope.step_read("k", fn() => 5).await\npub fn bad() -> Int uses { Async } = Schedule.retry(2, fn() => with_layer(L, task))\n`, "UnhandledAsync"],
        ["sync_map_nested_with_layer_async", `module Neg.MapNestLay\nlevel L1\nrealm server\nimport Core.Array\npub cap C in realm server\npub layer L provides { C } = { C: 1, }\nfn slow() -> Int uses { C, Async } = Scope.step_read("k", fn() => 5).await\npub fn bad() -> Array(Int) uses { Async } = Array.map([1, 2], fn(x) => with_layer(L, fn() => with_layer(L, slow)))\n`, "TypeMismatch"],
        ["sync_fold_nested_with_layer_async", `module Neg.FoldNestLay\nlevel L1\nrealm server\nimport Core.Array\npub cap C in realm server\npub layer L provides { C } = { C: 1, }\nfn slow() -> Int uses { C, Async } = Scope.step_read("k", fn() => 5).await\npub fn bad() -> Int uses { Async } = Array.fold([1], init: 0, step: fn(acc, x) => acc + with_layer(L, fn() => with_layer(L, slow)))\n`, "TypeMismatch"],
        ["mixed_2field_fn_escape", `module Neg.Mix2Fn\nlevel L1\nrealm server\npub struct H {\n  c: Ref(fn() -> ()),\n  g: fn() -> (),\n}\nfn pair(h: H, s: Scope) -> () = {\n  let _ = h\n  let _ = s\n}\npub fn bad() -> () uses { Async } = {\n  let r = Ref.new(fn() => ())\n  with_scope(fn(s) => {\n    let h = H { c: r, g: fn() => Scope.on_abort(s, fn() => ()) }\n    pair(h: h, s: s)\n  }).await\n}\n`, "TypeMismatch"],
        ["mixed_2field_ref_escape", `module Neg.Mix2Ref\nlevel L1\nrealm server\npub struct H {\n  c: Ref(fn() -> ()),\n  d: Ref(fn() -> ()),\n}\nfn pair(h: H, s: Scope) -> () = {\n  let _ = h\n  let _ = s\n}\npub fn bad() -> () uses { Async } = {\n  let r = Ref.new(fn() => ())\n  with_scope(fn(s) => {\n    let h = H { c: r, d: Ref.new(fn() => ()) }\n    pair(h: h, s: s)\n  }).await\n}\n`, "TypeMismatch"],
        ["struct_spread_mixed_ref_escape", `module Neg.SpreadMix\nlevel L1\nrealm server\npub struct H {\n  c: Ref(fn() -> ()),\n  d: Ref(fn() -> ()),\n}\nfn pair(h: H, s: Scope) -> () = {\n  let _ = h\n  let _ = s\n}\npub fn bad(base: H) -> () uses { Async } = {\n  with_scope(fn(s) => {\n    let h = H { ..base, d: Ref.new(fn() => ()) }\n    pair(h: h, s: s)\n  }).await\n}\n`, "TypeMismatch"],
        ["adt_2payload_mixed_ref_escape", `module Neg.Adt2Mix\nlevel L1\nrealm server\npub type W = | W2(Ref(fn() -> ()), Ref(fn() -> ()))\nfn pair(w: W, s: Scope) -> () = {\n  let _ = w\n  let _ = s\n}\npub fn bad() -> () uses { Async } = {\n  let r = Ref.new(fn() => ())\n  with_scope(fn(s) => {\n    let w = W2(r, Ref.new(fn() => ()))\n    pair(w: w, s: s)\n  }).await\n}\n`, "TypeMismatch"],
        ["branch_join_struct_outer_local", `module Neg.BrStruct\nlevel L1\nrealm server\npub struct H {\n  c: Ref(fn() -> ()),\n}\nfn pair(h: H, s: Scope) -> () = {\n  let _ = h\n  let _ = s\n}\npub fn bad(flag: Bool, h: H) -> () uses { Async } = {\n  with_scope(fn(s) => {\n    let x = if flag { h } else { H { c: Ref.new(fn() => ()) } }\n    pair(h: x, s: s)\n  }).await\n}\n`, "TypeMismatch"],
        ["branch_join_adt_outer_local", `module Neg.BrAdt\nlevel L1\nrealm server\npub type H = | Wrap(Ref(fn() -> ()))\nfn pair(h: H, s: Scope) -> () = {\n  let _ = h\n  let _ = s\n}\npub fn bad(flag: Bool, h: H) -> () uses { Async } = {\n  with_scope(fn(s) => {\n    let x = if flag { h } else { Wrap(Ref.new(fn() => ())) }\n    pair(h: x, s: s)\n  }).await\n}\n`, "TypeMismatch"],
        ["branch_join_opaque_outer_local", `module Neg.BrOpaq\nlevel L1\nrealm server\nopaque type OH = Ref(fn() -> ())\nfn unwrap(h: OH) -> Ref(fn() -> ()) = h\nfn pair(h: OH, s: Scope) -> () = Ref.set(unwrap(h: h), fn() => Scope.on_abort(s, fn() => ()))\npub fn bad(flag: Bool, h: OH) -> () uses { Async } = {\n  with_scope(fn(s) => {\n    let x = if flag { h } else { Ref.new(fn() => ()) }\n    pair(h: x, s: s)\n  }).await\n}\n`, "TypeMismatch"],
        ["paren_fold_escape_direct", `module Neg.ParenFoldD\nlevel L1\nrealm server\nimport Core.Array\npub fn bad() -> () uses { Async } = {\n  let c = Ref.new(fn() => ())\n  with_scope(fn(s) => {\n    let g = fn() => Scope.on_abort(s, fn() => ())\n    let _ = Array.fold([0], init: g, step: (fn(a, i) => {\n      Ref.set(c, a)\n      a\n    }))\n    ()\n  }).await\n}\n`, "ScopeEscapeForbidden"],
        ["paren_fold_escape_piped", `module Neg.ParenFoldP\nlevel L1\nrealm server\nimport Core.Array\npub fn bad() -> () uses { Async } = {\n  let c = Ref.new(fn() => ())\n  with_scope(fn(s) => {\n    let g = fn() => Scope.on_abort(s, fn() => ())\n    let _ = [0] |> Array.fold(init: g, step: (fn(a, i) => {\n      Ref.set(c, a)\n      a\n    }))\n    ()\n  }).await\n}\n`, "ScopeEscapeForbidden"],
        ["piped_2nd_arg_fn_sink_escape", `module Neg.Pipe2Arg\nlevel L1\nrealm server\npub fn bad() -> () uses { Async } = {\n  let c = Ref.new(fn() => ())\n  let f = fn(n: Int, cb: fn() -> ()) => Ref.set(c, cb)\n  with_scope(fn(s) => {\n    let g = fn() => Scope.on_abort(s, fn() => ())\n    0 |> f(g)\n  }).await\n}\n`, "TypeMismatch"],
        ["stash_all_inline_array_escape", `module Neg.StashAllArr\nlevel L1\nrealm server\npub struct H {\n  c: Ref(fn() -> ()),\n}\nfn stash_all(xs: Array(H), s: Scope) -> () = {\n  let _ = xs\n  let _ = s\n}\npub fn bad(h: H) -> () uses { Async } = with_scope(fn(s) => {\n  stash_all(xs: [h, H { c: Ref.new(fn() => ()) }], s: s)\n}).await\n`, "TypeMismatch"],
        ["array_push_outer_local_escape", `module Neg.ArrPushEsc\nlevel L1\nrealm server\nimport Core.Array\npub struct H {\n  c: Ref(fn() -> ()),\n}\nfn stash_all(xs: Array(H), s: Scope) -> () = {\n  let _ = xs\n  let _ = s\n}\npub fn bad(h: H) -> () uses { Async } = with_scope(fn(s) => {\n  let xs = Array.push([h], value: H { c: Ref.new(fn() => ()) })\n  stash_all(xs: xs, s: s)\n}).await\n`, "TypeMismatch"],
        ["array_concat_outer_local_escape", `module Neg.ArrCatEsc\nlevel L1\nrealm server\nimport Core.Array\npub struct H {\n  c: Ref(fn() -> ()),\n}\nfn stash_all(xs: Array(H), s: Scope) -> () = {\n  let _ = xs\n  let _ = s\n}\npub fn bad(h: H) -> () uses { Async } = with_scope(fn(s) => {\n  let xs = Array.concat([h], ys: [H { c: Ref.new(fn() => ()) }])\n  stash_all(xs: xs, s: s)\n}).await\n`, "TypeMismatch"],
        ["array_set_outer_local_escape", `module Neg.ArrSetEsc\nlevel L1\nrealm server\nimport Core.Array\npub struct H {\n  c: Ref(fn() -> ()),\n}\nfn stash_all(xs: Array(H), s: Scope) -> () = {\n  let _ = xs\n  let _ = s\n}\npub fn bad(h: H) -> () uses { Async } = with_scope(fn(s) => {\n  let xs = Array.set([h, h], 1, value: H { c: Ref.new(fn() => ()) })\n  stash_all(xs: xs, s: s)\n}).await\n`, "TypeMismatch"],
        ["fn_join_outer_local_escape", `module Neg.FnJoinEsc\nlevel L1\nrealm server\npub struct H {\n  c: Ref(fn() -> ()),\n}\nfn stash(h: H, s: Scope) -> () = {\n  let _ = h\n  let _ = s\n}\npub fn bad(flag: Bool, get_h: fn() -> H) -> () uses { Async } = with_scope(fn(s) => {\n  let g = if flag { get_h } else { fn() => H { c: Ref.new(fn() => ()) } }\n  stash(h: g(), s: s)\n}).await\n`, "TypeMismatch"],
        ["id_ref_escape", `module Neg.IdRefEsc\nlevel L1\nrealm server\npub fn id(r: Ref(fn() -> ())) -> Ref(fn() -> ()) = r\npub fn bad() -> Ref(fn() -> ()) uses { Async } = {\n  with_scope(fn(s) => {\n    let cell = Ref.new(fn() => ())\n    Ref.set(cell, fn() => Scope.on_abort(s, fn() => ()))\n    id(r: cell)\n  }).await\n}\n`, "ScopeEscapeForbidden"],
        ["piped_id_ref_escape", `module Neg.PipeIdRefEsc\nlevel L1\nrealm server\npub fn id_ref(n: Int, r: Ref(fn() -> ())) -> Ref(fn() -> ()) = r\npub fn bad() -> Ref(fn() -> ()) uses { Async } = {\n  let f = id_ref\n  with_scope(fn(s) => {\n    let cell = Ref.new(fn() => ())\n    Ref.set(cell, fn() => Scope.on_abort(s, fn() => ()))\n    0 |> f(cell)\n  }).await\n}\n`, "ScopeEscapeForbidden"],
        ["fold_return_ref_escape", `module Neg.FoldRetRef\nlevel L1\nrealm server\nimport Core.Array\npub fn bad() -> Ref(fn() -> ()) uses { Async } = {\n  with_scope(fn(s) => {\n    let cell = Ref.new(fn() => ())\n    Ref.set(cell, fn() => Scope.on_abort(s, fn() => ()))\n    Array.fold([1], init: cell, step: fn(acc, x) => acc)\n  }).await\n}\n`, "ScopeEscapeForbidden"],
        ["c126_pair_ab", `module Neg.C126PairAB\nlevel L1\nrealm server\npub struct Cell(a) {\n  v: Ref(a),\n}\npub struct P {\n  a: Cell(Int),\n  b: Cell(fn() -> ()),\n}\npub fn pair(p: P, s: Scope) -> Int = 1\npub fn bad(p: P) -> Int uses { Async } = with_scope(fn(s) => pair(p: if true { p } else { P { a: Cell { v: Ref.new(0) }, b: Cell { v: Ref.new(fn() => ()) } } }, s: s)).await\n`, "TypeMismatch"],
        ["c126_pair_ba", `module Neg.C126PairBA\nlevel L1\nrealm server\npub struct Cell(a) {\n  v: Ref(a),\n}\npub struct P {\n  b: Cell(fn() -> ()),\n  a: Cell(Int),\n}\npub fn pair(p: P, s: Scope) -> Int = 1\npub fn bad(p: P) -> Int uses { Async } = with_scope(fn(s) => pair(p: if true { p } else { P { b: Cell { v: Ref.new(fn() => ()) }, a: Cell { v: Ref.new(0) } } }, s: s)).await\n`, "TypeMismatch"],
        ["c126_adt_ca", `module Neg.C126AdtCA\nlevel L1\nrealm server\npub type CA(a) = | Mk(Ref(a))\npub struct P {\n  a: CA(Int),\n  b: CA(fn() -> ()),\n}\npub fn pair(p: P, s: Scope) -> Int = 1\npub fn bad(p: P) -> Int uses { Async } = with_scope(fn(s) => pair(p: if true { p } else { P { a: CA.Mk(Ref.new(0)), b: CA.Mk(Ref.new(fn() => ())) } }, s: s)).await\n`, "TypeMismatch"],
        ["c126_nested_bx", `module Neg.C126NestBx\nlevel L1\nrealm server\npub struct Cell(a) {\n  v: Ref(a),\n}\npub struct Bx(a) {\n  x: a,\n}\npub struct PW {\n  a: Bx(Cell(Int)),\n  b: Bx(Cell(fn() -> ())),\n}\npub fn pair(p: PW, s: Scope) -> Int = 1\npub fn bad(p: PW) -> Int uses { Async } = with_scope(fn(s) => pair(p: if true { p } else { PW { a: Bx { x: Cell { v: Ref.new(0) } }, b: Bx { x: Cell { v: Ref.new(fn() => ()) } } } }, s: s)).await\n`, "TypeMismatch"],
        ["c126_stash_via_getter", `module Neg.C126StashVia\nlevel L1\nrealm server\npub struct H {\n  c: Ref(fn() -> ()),\n}\npub fn get_h() -> H = H { c: Ref.new(fn() => ()) }\npub fn stash_via(g: fn() -> H, s: Scope) -> Int = 1\npub fn bad() -> Int uses { Async } = with_scope(fn(s) => stash_via(g: get_h, s: s)).await\n`, "TypeMismatch"],
        ["c126_run_ws_ref", `module Neg.C126RunWsRef\nlevel L1\nrealm server\npub fn run_ws(f: fn(Scope) -> (), s: Scope) -> () = ()\npub fn bad() -> () uses { Async } = {\n  let c: Ref(fn() -> ()) = Ref.new(fn() => ())\n  with_scope(fn(s) => run_ws(f: fn(sc) => Ref.set(c, fn() => Scope.on_abort(sc, fn() => ())), s: s)).await\n}\n`, "TypeMismatch"],
        ["c126_run_ws_generic", `module Neg.C126RunWsGen\nlevel L1\nrealm server\npub struct H {\n  c: Ref(fn() -> ()),\n}\npub fn stash(h: H, s: Scope) -> () = ()\npub fn run_ws(x: a, f: fn(a, Scope) -> (), s: Scope) -> () = ()\npub fn bad(outer: H) -> () uses { Async } = with_scope(fn(s) => run_ws(x: outer, f: stash, s: s)).await\n`, "TypeMismatch"],
        ["c126_fc_tuple", `module Neg.C126FcTup\nlevel L1\nrealm server\npub struct H {\n  c: Ref(fn() -> ()),\n}\npub fn bad(outer: H) -> Int uses { Async } = {\n  let f = fn(p: (H, Scope)) => 1\n  with_scope(fn(s) => f((outer, s))).await\n}\n`, "TypeMismatch"],
        ["c126_pipe_tuple", `module Neg.C126PipeTup\nlevel L1\nrealm server\npub struct H {\n  c: Ref(fn() -> ()),\n}\npub fn bad(outer: H) -> Int uses { Async } = {\n  let f = fn(p: (H, Scope)) => 1\n  with_scope(fn(s) => (outer, s) |> f).await\n}\n`, "TypeMismatch"],
        ["c126_pipe_tuple_arg2", `module Neg.C126PipeTup2\nlevel L1\nrealm server\npub struct H {\n  c: Ref(fn() -> ()),\n}\npub fn bad(outer: H) -> Int uses { Async } = {\n  let f = fn(n: Int, p: (H, Scope)) => 1\n  with_scope(fn(s) => 0 |> f((outer, s))).await\n}\n`, "TypeMismatch"],
        ["c126_task_h", `module Neg.C126TaskH\nlevel L1\nrealm server\npub struct H {\n  c: Ref(fn() -> ()),\n}\npub fn pair(h: H, s: Scope) -> Int = 1\npub fn bad(t: Task(H)) -> Int uses { Async } = with_scope(fn(s) => {\n  let h = t.await\n  pair(h: h, s: s)\n}).await\n`, "TypeMismatch"],
        ["c126_job_task_h", `module Neg.C126JobTaskH\nlevel L1\nrealm server\npub struct H {\n  c: Ref(fn() -> ()),\n}\npub struct Job {\n  t: Task(H),\n}\npub fn pair(h: H, s: Scope) -> Int = 1\npub fn bad(j: Job) -> Int uses { Async } = with_scope(fn(s) => {\n  let h = j.t.await\n  pair(h: h, s: s)\n}).await\n`, "TypeMismatch"],
        ["c126_map_id_ref", `module Neg.C126MapIdRef\nlevel L1\nrealm server\nimport Core.Array\npub fn id(r: Ref(fn() -> ())) -> Ref(fn() -> ()) = r\npub fn bad() -> Array(Ref(fn() -> ())) uses { Async } = with_scope(fn(s) => {\n  let cell = Ref.new(fn() => ())\n  Ref.set(cell, fn() => Scope.on_abort(s, fn() => ()))\n  Array.map([cell], id)\n}).await\n`, "ScopeEscapeForbidden"],
        ["c126_map_mk_h_direct", `module Neg.C126MapMkHD\nlevel L1\nrealm server\nimport Core.Array\npub struct H {\n  c: Ref(fn() -> ()),\n}\npub fn mk_h(n: Int) -> H = H { c: Ref.new(fn() => ()) }\npub fn stash_all(xs: Array(H), s: Scope) -> Int = 1\npub fn bad() -> Int uses { Async } = with_scope(fn(s) => stash_all(xs: Array.map([1], mk_h), s: s)).await\n`, "TypeMismatch"],
        ["c126_map_mk_h_piped", `module Neg.C126MapMkHP\nlevel L1\nrealm server\nimport Core.Array\npub struct H {\n  c: Ref(fn() -> ()),\n}\npub fn mk_h(n: Int) -> H = H { c: Ref.new(fn() => ()) }\npub fn stash_all(xs: Array(H), s: Scope) -> Int = 1\npub fn bad() -> Int uses { Async } = with_scope(fn(s) => stash_all(xs: [1] |> Array.map(mk_h), s: s)).await\n`, "TypeMismatch"],
        ["c126_paren_push", `module Neg.C126ParenPush\nlevel L1\nrealm server\nimport Core.Array\npub struct H {\n  c: Ref(fn() -> ()),\n}\npub fn stash_all(xs: Array(H), s: Scope) -> Int = 1\npub fn bad(h: H) -> Int uses { Async } = with_scope(fn(s) => {\n  let loc = H { c: Ref.new(fn() => ()) }\n  stash_all(xs: (Array.push)([h], loc), s: s)\n}).await\n`, "TypeMismatch"],
        ["c127_pmap_paren_where", `module Neg.C127PMapParenWhere\nlevel L1\nrealm server\nimport Core.Array\npub struct H {\n  c: Ref(fn() -> ()),\n}\npub fn mk_h(x: a) -> H where a: Eq = H { c: Ref.new(fn() => ()) }\npub fn pair(xs: Array(H), s: Scope) -> Int = 1\npub fn bad() -> Int uses { Async } = with_scope(fn(s) => pair(xs: [1] |> Array.map((mk_h)), s: s)).await\n`, "TypeMismatch"],
        ["c127_named_wrap_scope", `module Neg.C127NamedWrapScope\nlevel L1\nrealm server\npub struct WrapScope {\n  sc: Scope,\n}\nfn body(s: Scope) -> WrapScope = WrapScope { sc: s }\npub fn bad() -> WrapScope uses { Async } = with_scope(body).await\n`, "ScopeEscapeForbidden"],
        ["c127_named_h_escape", `module Neg.C127NamedH\nlevel L1\nrealm server\npub struct H {\n  c: Ref(fn() -> ()),\n}\nfn body(s: Scope) -> H = H { c: Ref.new(fn() => Scope.on_abort(s, fn() => ())) }\npub fn bad() -> H uses { Async } = with_scope(body).await\n`, "ScopeEscapeForbidden"],
        ["c128_fo_ws", `module Neg.C128FoWs\nlevel L1\nrealm server\nopaque foreign type Handle\npub fn bad(f: fn(Scope) -> Handle) -> Handle uses { Async } = with_scope(f).await\n`, "ScopeEscapeForbidden"],
        ["c128_fo_wrap_cb", `module Neg.C128FoWrapCb\nlevel L1\nrealm server\nopaque foreign type Handle\npub fn bad(wrap: fn(fn() -> ()) -> Handle) -> Handle uses { Async } = with_scope(fn(s) => wrap(fn() => Scope.on_abort(s, fn() => ()))).await\n`, "ScopeEscapeForbidden"],
        ["c128_fo_ab", `module Neg.C128FoAb\nlevel L1\nrealm server\nimport Core.Array\nopaque foreign type Handle\npub fn bad(r: Ref(Handle), wrap: fn(ArrayBuilder(Int)) -> Handle) -> Array(Int) = Array.build(fn(b) => Ref.set(r, wrap(b)))\n`, "TypeMismatch"],
        ["c128_fo_wraph", `module Neg.C128FoWrapH\nlevel L1\nrealm server\nopaque foreign type Handle\npub struct WrapH {\n  h: Handle,\n}\npub fn bad(f: fn(Scope) -> WrapH) -> WrapH uses { Async } = with_scope(f).await\n`, "ScopeEscapeForbidden"],
        ["c128_fo_maybe", `module Neg.C128FoMaybe\nlevel L1\nrealm server\nopaque foreign type Handle\npub type MaybeHandle = | None | Some(Handle)\npub fn bad(f: fn(Scope) -> MaybeHandle) -> MaybeHandle uses { Async } = with_scope(f).await\n`, "ScopeEscapeForbidden"],
        ["c128_pmap_unify", `module Neg.C128PMapUnify\nlevel L1\nrealm server\nimport Core.Array\npub fn only_pair(p: (a, a)) -> a where a: Eq = p.0\npub fn bad() -> Array(Int) = [(1, "x")] |> Array.map((only_pair))\n`, "TypeMismatch"],
        ["c128_dmap_unify", `module Neg.C128DMapUnify\nlevel L1\nrealm server\nimport Core.Array\npub fn only_pair(p: (a, a)) -> a where a: Eq = p.0\npub fn bad() -> Array(Int) = Array.map([(1, "x")], (only_pair))\n`, "TypeMismatch"],
        ["c128_pmap_async", `module Neg.C128PMapAsync\nlevel L1\nrealm server\nimport Core.Array\npub fn later(x: a) -> a where a: Eq uses { Async } = x\npub fn bad() -> Array(Int) uses { Async } = [1] |> Array.map((later))\n`, "TypeMismatch"],
        ["c128_dmap_async", `module Neg.C128DMapAsync\nlevel L1\nrealm server\nimport Core.Array\npub fn later(x: a) -> a where a: Eq uses { Async } = x\npub fn bad() -> Array(Int) uses { Async } = Array.map([1], (later))\n`, "TypeMismatch"],
        ["c129_req_dmap_async", `module Neg.C129ReqDMapAsync\nlevel L1\nrealm server\nimport Core.Array\npub fn later(x: a) -> a where a: Eq uses { Async } = x\npub export fn demo() -> Int requires Array.map([1], (later)) == [1] = 2\n`, "TypeMismatch"],
        ["c129_req_pmap_async", `module Neg.C129ReqPMapAsync\nlevel L1\nrealm server\nimport Core.Array\npub fn later(x: a) -> a where a: Eq uses { Async } = x\npub export fn demo() -> Int requires ([1] |> Array.map((later))) == [1] = 2\n`, "TypeMismatch"],
      ];
      for (const [name, src, expectedSub] of negCases) {
        check(expectedSub.length > 0, `neg case ${name} must specify non-empty expectedSub`);
        const r = runBin(bin, ["__diff-typecheck", "--stdin"], src);
        const j = JSON.parse(r.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
        check(!j.ok, `neg case ${name} unexpectedly passed typecheck`);
        const codes = j.diagnostics.map((d) => d.code);
        check(
          codes.some((c) => c.includes(expectedSub)),
          `neg case ${name} expected diag containing '${expectedSub}', got ${JSON.stringify(codes)}`,
        );
      }
      // Positive ergonomics: `fn body(s: Scope) -> Int = 1; with_scope(body).await`, `let t: Task(Int)`, `Ref(Int)` / `Ref(Foo)`, and Commit 124 same-scope nominal/branch/top-level `mk(r)`
      const posErg = runBin(
        bin,
        ["__diff-typecheck", "--stdin"],
        `module Pos.Erg\nlevel L1\nrealm server\nimport Core.Array\npub struct S0 { n: Int, }\npub struct S1 { x: S0, }\npub struct S2 { x: S1, }\npub struct S3 { x: S2, }\npub struct S4 { x: S3, }\npub struct S5 { x: S4, }\npub struct S6 { x: S5, }\npub struct S7 { x: S6, }\npub struct S8 { x: S7, }\npub struct S9 { x: S8, }\npub struct S10 { x: S9, }\npub struct S11 { x: S10, }\npub struct S12 { x: S11, }\npub struct S13 { x: S12, }\npub struct S14 { x: S13, }\npub struct S15 { x: S14, }\npub struct S16 { x: S15, }\npub fn ok_deep17(v: S16) -> Array(S16) = Array.build(fn(b) => ArrayBuilder.push(b, v))\npub type List(a) = | Nil | Cons(a, List(a))\npub fn ok_list_ab(xs: List(Int)) -> Array(List(Int)) = Array.build(fn(b) => ArrayBuilder.push(b, xs))\npub fn pair_list(xs: List(Int), s: Scope) -> Int = 1\npub fn ok_list_ws(xs: List(Int)) -> Int uses { Async } = with_scope(fn(s) => pair_list(xs: xs, s: s)).await\npub type MaybeH = | Nothing | Just(H)\npub fn pair_mh(xs: Array(MaybeH), s: Scope) -> Int = 1\npub fn ok_pmap_nothing() -> Int uses { Async } = with_scope(fn(s) => pair_mh(xs: [1] |> Array.map(fn(n) => MaybeH.Nothing), s: s)).await\npub fn ok_seq_nothing() -> Int uses { Async } = with_scope(fn(s) => pair_mh(xs: Array.map_seq_async([1], fn(n) => MaybeH.Nothing).await, s: s)).await\npub fn ok_par_nothing() -> Int uses { Async } = with_scope(fn(s) => pair_mh(xs: Array.map_par_async([1], 2, fn(n) => MaybeH.Nothing).await, s: s)).await\npub fn pair_ah(xs: Array(Array(H)), s: Scope) -> Int = 1\npub fn ok_pmap_empty() -> Int uses { Async } = with_scope(fn(s) => pair_ah(xs: [1] |> Array.map(fn(n) -> Array(H) => []), s: s)).await\npub struct IntBox { n: Int, }\nfn body_ib(s: Scope) -> IntBox = IntBox { n: 1 }\npub fn ok_named_intbox() -> IntBox uses { Async } = with_scope(body_ib).await\npub struct Bx(a) {\n  x: a,\n}\npub type Op(a) = | None | Some(a)\npub struct N(a) {\n  v: a,\n  n: Op(N(Bx(a))),\n}\npub fn ok_poly_rec(x: N(Int)) -> N(Int) = x\npub struct Foo {\n  n: Int,\n}\npub struct H {\n  c: Ref(fn() -> ()),\n}\npub fn id_int_ref(r: Ref(Int)) -> Ref(Int) = r\npub fn mk(r: Ref(fn() -> ())) -> H = H { c: r }\nfn pair_h(h: H, s: Scope) -> Int = {\n  let _ = h\n  let _ = s\n  7\n}\nfn body(s: Scope) -> Int = 1\npub fn pair(s: Scope, r: Ref(Int)) -> Int = Ref.get(r)\npub fn ok1() -> Int uses { Async } = with_scope(body).await\npub fn ok2() -> Int uses { Async } = with_scope(fn(s) => {\n  let t: Task(Int) = Scope.spawn(s, fn() => 42)\n  t.await\n}).await\npub fn ok3() -> Int uses { Async } = {\n  let v = Ref.new(42)\n  with_scope(fn(s) => pair(s: s, r: v)).await\n}\npub fn ok4() -> Int uses { Async } = {\n  let r = with_scope(fn(s) => Ref.new(7)).await\n  Ref.get(r)\n}\npub fn ok5() -> Int uses { Async } = {\n  let r = with_scope(fn(s) => Ref.new(Foo { n: 1 })).await\n  Ref.get(r).n\n}\npub fn ok6(flag: Bool) -> Int uses { Async } = with_scope(fn(s) => {\n  let local1 = H { c: Ref.new(fn() => ()) }\n  let local2 = H { c: Ref.new(fn() => ()) }\n  let x = if flag { local1 } else { local2 }\n  pair_h(h: x, s: s)\n}).await\npub fn ok7() -> Int uses { Async } = {\n  let r = with_scope(fn(s) => id_int_ref(r: Ref.new(42))).await\n  Ref.get(r)\n}\n`,
      );
      const posJ = JSON.parse(posErg.stdout) as { ok: boolean; diagnostics: Array<{ code: string; message: string }> };
      check(posJ.ok, `positive Scope/Task ergonomics failed: ${JSON.stringify(posJ.diagnostics)}`);

      // Commit 128: shared DAG a0..a17 must typecheck fast (< 1000 ms) and accept
      const dagT0 = performance.now();
      const dagRes = runBin(
        bin,
        ["__diff-typecheck", "--stdin"],
        `module Pos.C128Dag17\nlevel L1\nrealm server\npub struct P(a) {\n  x: a,\n  y: a,\n}\npub fn ok() -> Int = {\n  let a0 = P { x: 1, y: 2 }\n  let a1 = P { x: a0, y: a0 }\n  let a2 = P { x: a1, y: a1 }\n  let a3 = P { x: a2, y: a2 }\n  let a4 = P { x: a3, y: a3 }\n  let a5 = P { x: a4, y: a4 }\n  let a6 = P { x: a5, y: a5 }\n  let a7 = P { x: a6, y: a6 }\n  let a8 = P { x: a7, y: a7 }\n  let a9 = P { x: a8, y: a8 }\n  let a10 = P { x: a9, y: a9 }\n  let a11 = P { x: a10, y: a10 }\n  let a12 = P { x: a11, y: a11 }\n  let a13 = P { x: a12, y: a12 }\n  let a14 = P { x: a13, y: a13 }\n  let a15 = P { x: a14, y: a14 }\n  let a16 = P { x: a15, y: a15 }\n  let _ = P { x: a16, y: a16 }\n  1\n}\n`,
      );
      const dagMs = performance.now() - dagT0;
      const dagJ = JSON.parse(dagRes.stdout) as { ok: boolean; diagnostics: Array<{ code: string; message: string }> };
      check(dagJ.ok, `c128_dag17 failed: ${JSON.stringify(dagJ.diagnostics)}`);
      check(dagMs < 1000, `c128_dag17 too slow: ${dagMs.toFixed(1)} ms (expected < 1000 ms)`);

      // Commit 129: generic recursive L(d(d(d(1)))) (125-leaf 5-tuple cubed) with s: Scope
      const l125Res = runBin(
        bin,
        ["__diff-typecheck", "--stdin"],
        `module Pos.C129L125\nlevel L1\nrealm server\npub type L(a) = | Nil | Cons(a, L(a))\npub fn d(x: a) -> (a, a, a, a, a) = (x, x, x, x, x)\npub fn pair(xs: L(a), s: Scope) -> Int = 1\npub fn ok() -> Int uses { Async } = {\n  let big = d(x: d(x: d(x: 1)))\n  let xs = L.Cons(big, L.Nil)\n  with_scope(fn(s) => pair(xs: xs, s: s)).await\n}\n`,
      );
      const l125J = JSON.parse(l125Res.stdout) as { ok: boolean; diagnostics: Array<{ code: string; message: string }> };
      check(l125J.ok, `c129_l125 failed: ${JSON.stringify(l125J.diagnostics)}`);

      // Commit 130: canon_id hash-consing positive controls
      const labRes = runBin(
        bin,
        ["__diff-typecheck", "--stdin"],
        `module Pos.C130Lab\nlevel L1\nrealm server\npub type L(a, b) = | Nil | Cons(a, b, L(a, Array(a)))\npub fn take(s: Scope, xs: L(Int, Text)) -> Int = 1\npub fn ok(xs: L(Int, Text)) -> Int uses { Async } = with_scope(fn(s) => take(s: s, xs: xs)).await\n`,
      );
      const labJ = JSON.parse(labRes.stdout) as { ok: boolean; diagnostics: Array<{ code: string; message: string }> };
      check(labJ.ok, `c130_lab failed: ${JSON.stringify(labJ.diagnostics)}`);

      const fanT0 = performance.now();
      const fanRes = runBin(
        bin,
        ["__diff-typecheck", "--stdin"],
        `module Pos.C130Fan15\nlevel L1\nrealm server\npub struct S0(a) {\n  x: a,\n}\npub struct S1(a) {\n  x: S0(Array(a)),\n  y: S0(Array(a)),\n  z: S0(Array(a)),\n}\npub struct S2(a) {\n  x: S1(Array(a)),\n  y: S1(Array(a)),\n  z: S1(Array(a)),\n}\npub struct S3(a) {\n  x: S2(Array(a)),\n  y: S2(Array(a)),\n  z: S2(Array(a)),\n}\npub struct S4(a) {\n  x: S3(Array(a)),\n  y: S3(Array(a)),\n  z: S3(Array(a)),\n}\npub struct S5(a) {\n  x: S4(Array(a)),\n  y: S4(Array(a)),\n  z: S4(Array(a)),\n}\npub struct S6(a) {\n  x: S5(Array(a)),\n  y: S5(Array(a)),\n  z: S5(Array(a)),\n}\npub struct S7(a) {\n  x: S6(Array(a)),\n  y: S6(Array(a)),\n  z: S6(Array(a)),\n}\npub struct S8(a) {\n  x: S7(Array(a)),\n  y: S7(Array(a)),\n  z: S7(Array(a)),\n}\npub struct S9(a) {\n  x: S8(Array(a)),\n  y: S8(Array(a)),\n  z: S8(Array(a)),\n}\npub struct S10(a) {\n  x: S9(Array(a)),\n  y: S9(Array(a)),\n  z: S9(Array(a)),\n}\npub struct S11(a) {\n  x: S10(Array(a)),\n  y: S10(Array(a)),\n  z: S10(Array(a)),\n}\npub struct S12(a) {\n  x: S11(Array(a)),\n  y: S11(Array(a)),\n  z: S11(Array(a)),\n}\npub struct S13(a) {\n  x: S12(Array(a)),\n  y: S12(Array(a)),\n  z: S12(Array(a)),\n}\npub struct S14(a) {\n  x: S13(Array(a)),\n  y: S13(Array(a)),\n  z: S13(Array(a)),\n}\npub struct S15(a) {\n  x: S14(Array(a)),\n  y: S14(Array(a)),\n  z: S14(Array(a)),\n}\npub fn pair(x: S15(Int), s: Scope) -> Int = 1\npub fn ok(x: S15(Int)) -> Int uses { Async } = with_scope(fn(s) => pair(x: x, s: s)).await\n`,
      );
      const fanMs = performance.now() - fanT0;
      const fanJ = JSON.parse(fanRes.stdout) as { ok: boolean; diagnostics: Array<{ code: string; message: string }> };
      check(fanJ.ok, `c130_fan15 failed: ${JSON.stringify(fanJ.diagnostics)}`);
      check(fanMs < 1000, `c130_fan15 too slow: ${fanMs.toFixed(1)} ms (expected < 1000 ms)`);

      const expl125Res = runBin(
        bin,
        ["__diff-typecheck", "--stdin"],
        `module Pos.C130Expl125\nlevel L1\nrealm server\npub type L(a) = | Nil | Cons(a, L(a))\npub fn pair(p: L((((Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int)), ((Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int)), ((Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int)), ((Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int)), ((Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int)))), s: Scope) -> Int = 1\npub fn ok(p: L((((Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int)), ((Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int)), ((Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int)), ((Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int)), ((Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int), (Int, Int, Int, Int, Int))))) -> Int uses { Async } = with_scope(fn(s) => pair(p: p, s: s)).await\n`,
      );
      const expl125J = JSON.parse(expl125Res.stdout) as { ok: boolean; diagnostics: Array<{ code: string; message: string }> };
      check(expl125J.ok, `c130_expl125 failed: ${JSON.stringify(expl125J.diagnostics)}`);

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
pub cap LCap in realm server
pub layer CLayer provides { LCap } = { LCap: 1, }
fn read_lcap() -> Int uses { LCap } = 5
pub fn sync_inside_scope() -> Int uses { Async } = {
  with_scope(fn(s) => {
    let y = match 1 {
      1 => 10,
      _ => 20,
    }
    let b = { y + 1 }
    let m = Array.map([1, 2], fn(x) => x + with_layer(CLayer, fn() => read_lcap()))
    b + m[0] + m[1]
  }).await
}
pub fn nested_await_call() -> Int uses { Async } = async_num(x: async_num(x: 12).await).await
pub opaque foreign type OqH
fn sync_id_h(x: OqH) -> OqH = x
pub fn named_cb_thenable(x: OqH) -> Array(OqH) uses { Async } = Array.map_seq_async([x], sync_id_h).await
pub fn nested_sync_retry() -> Int = Schedule.retry(2, fn() => Schedule.retry(2, fn() => 1)) + 2
pub fn async_lambda_val() -> Int uses { Async } = {
  let g: fn(Int) -> Int uses { Async } = fn(x) => async_num(x: x).await
  g(41).await
}
pub fn task_join_non_tail_fail() -> Int uses { Async } fails Boom = {
  let caught = Ref.new(0)
  let _ = try {
    with_scope(fn(s) => {
      let t = Scope.spawn(s, fn() => fail_boom()?)
      let _ = Task.join(t).await
      99
    }).await
  } catch {
    Boom.Bad => {
      Ref.set(caught, 1)
      0
    },
  }
  Ref.get(caught)
}
pub fn layer_in_if_async(flag: Bool) -> Int uses { Async } = {
  if flag {
    with_layer(CLayer, fn() => async_num(x: read_lcap()).await)
  } else {
    0
  }
}
pub fn nested_on_abort_in_timeout() -> Int uses { Async } = {
  let cleaned = Ref.new(0)
  let _ = try {
    with_scope(fn(outer) => {
      Scope.timeout(50, fn() => {
        Scope.on_abort(outer, fn() => {
          Scope.sleep(1).await
          Ref.set(cleaned, 1)
        })
        0
      }).await
      fail Boom.Bad
    }).await
  } catch {
    Boom.Bad => 0,
  }
  Ref.get(cleaned)
}
pub fn unjoined_fail_aborts_parent() -> Int uses { Async } fails Boom = {
  let caught = Ref.new(0)
  let _ = try {
    with_scope(fn(s) => {
      let _ = Scope.spawn(s, fn() => {
        Scope.sleep(5).await
        fail_boom()?
      })
      Scope.sleep(500).await
      99
    }).await
  } catch {
    Boom.Bad => {
      Ref.set(caught, 1)
      0
    },
  }
  Ref.get(caught)
}
fn ap_async(g: fn() -> Int uses { Async }) -> Int uses { Async } = g().await
fn slow4() -> Int uses { Async } = async_num(x: 4).await
pub fn fn_val_4_forms() -> Int uses { Async } = {
  let r1 = ap_async(g: fn() => async_num(x: 4).await).await
  let r2 = ap_async(g: slow4).await
  let g3: fn() -> Int uses { Async } = fn() => async_num(x: 4).await
  let r3 = g3().await
  let g4 = slow4
  let r4 = g4().await
  r1 + r2 + r3 + r4
}
pub fn non_tail_layer_fail_sync() -> Int fails Boom = {
  let caught = Ref.new(0)
  let _ = try {
    let _ = with_layer(CLayer, fn() => fail_boom()?)
    99
  } catch {
    Boom.Bad => {
      Ref.set(caught, 1)
      0
    },
  }
  Ref.get(caught)
}
pub fn non_tail_layer_fail_async() -> Int uses { Async } fails Boom = {
  let caught = Ref.new(0)
  let _ = try {
    let _ = with_layer(CLayer, fn() => {
      let _ = async_num(x: 1).await
      fail_boom()?
    })
    99
  } catch {
    Boom.Bad => {
      Ref.set(caught, 1)
      0
    },
  }
  Ref.get(caught)
}
pub fn id_ens(x: a) -> a uses { Async } = Scope.step_read("ide", fn() => x).await
pub fn a6_tail_try_thenable(x: a) -> a uses { Async } fails Boom = try {
  inner_id(x: x).await
} catch {
  Boom.Bad => x,
}
fn read_lcap_async() -> Int uses { LCap, Async } = async_num(x: read_lcap()).await
pub fn layer_named_async_in_ctrl(flag: Bool) -> Int uses { Async } = {
  let a = if flag { with_layer(CLayer, read_lcap_async) } else { 0 }
  let b = match flag {
    true => with_layer(CLayer, read_lcap_async),
    false => 0,
  }
  let c = { with_layer(CLayer, read_lcap_async) }
  a + b + c
}
pub fn sync_layer_making_async_lambda_in_match() -> Int = match 1 {
  1 => with_layer(CLayer, fn() => {
    let g: fn() -> Int uses { Async } = fn() => async_num(x: 1).await
    42
  }),
  _ => 0,
}
pub fn sync_retry_making_async_lambda() -> Int = Schedule.retry(2, fn() => {
  let g: fn() -> Int uses { Async } = fn() => async_num(x: 1).await
  42
}) + 1
pub domain Pos = Int in 1..=100
fn a_pos(x: Pos) -> Pos uses { Async } = Scope.step_read("ap", fn() => x).await
pub fn async_lambda_pos_domain(x: Pos) -> Pos uses { Async } = {
  let g: fn(Pos) -> Pos uses { Async } = fn(p) => a_pos(x: p).await
  g(x).await
}
pub struct Foo {
  n: Int,
}
pub fn safe_nominal_ref_in_scope() -> Int uses { Async } = {
  let r = with_scope(fn(s) => Ref.new(Foo { n: 1 })).await
  Ref.get(r).n
}
pub struct C123H {
  c: Ref(fn() -> ()),
}
fn c123_pair(h: C123H, s: Scope) -> Int = {
  let _ = h
  let _ = s
  7
}
pub fn same_scope_holder_ok() -> Int uses { Async } = with_scope(fn(s) => c123_pair(h: C123H { c: Ref.new(fn() => ()) }, s: s)).await
pub fn retry_with_layer_awaited() -> Int uses { Async } = Schedule.retry(2, fn() => with_layer(CLayer, read_lcap_async)).await
pub struct C125H {
  n: Int,
  c: Ref(fn() -> ()),
}
opaque type C125O = C125H
pub struct C125FnField {
  f: fn(Ref(fn() -> ())) -> (),
  c: Ref(fn() -> ()),
}
pub type C125Maybe = | Just(C125H) | Nothing
pub fn c125_spread_overwrite_ok() -> Int uses { Async } = {
  let outer = C125H { n: 10, c: Ref.new(fn() => ()) }
  with_scope(fn(s) => {
    let h = C125H { ..outer, c: Ref.new(fn() => ()) }
    let put = fn(x: C125H, g: fn() -> ()) => {
      let _ = x
      let _ = g
      x.n
    }
    put(h, fn() => Scope.on_abort(s, fn() => ()))
  }).await
}
pub fn c125_match_opaque_ok() -> Int uses { Async } = with_scope(fn(s) => {
  let h: C125O = match true {
    _ => C125H { n: 11, c: Ref.new(fn() => ()) },
  }
  let _ = h
  let _ = s
  11
}).await
pub fn c125_try_never_ok() -> Int uses { Async } = with_scope(fn(s) => {
  let h: C125H = try {
    fail Boom.Bad
  } catch {
    Boom.Bad => C125H { n: 12, c: Ref.new(fn() => ()) },
  }
  let _ = s
  h.n
}).await
pub fn c125_fn_param_not_sink_ok() -> Int uses { Async } = with_scope(fn(s) => {
  let h = C125FnField { f: fn(r) => (), c: Ref.new(fn() => ()) }
  let put = fn(x: C125FnField, g: fn() -> ()) => {
    let _ = x
    let _ = g
    13
  }
  put(h, fn() => Scope.on_abort(s, fn() => ()))
}).await
pub fn c125_just_nothing_ok(flag: Bool) -> Int uses { Async } = with_scope(fn(s) => {
  let m = if flag { Just(C125H { n: 14, c: Ref.new(fn() => ()) }) } else { Nothing }
  let _ = s
  match m {
    Just(x) => x.n,
    Nothing => 0,
  }
}).await
pub fn c125_return_nothing_ok() -> C125Maybe uses { Async } = with_scope(fn(s) => Nothing).await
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

      // Commit 121 hardening checks
      const sis = await rt.runAsync((c: unknown) => em.sync_inside_scope(c));
      check(sis === 24, `sync_inside_scope expected 24, got ${sis}`);
      const na = await rt.runAsync((c: unknown) => em.nested_await_call(c));
      check(na === 12, `nested_await_call expected 12, got ${na}`);
      let ntc = 0;
      const evil2 = { then(r: (v: string) => void) { ntc++; r("HIJACKED"); } };
      const ncb = await rt.runAsync((c: unknown) => em.named_cb_thenable(c, rt._tautBox(evil2)));
      check(ntc === 0 && Array.isArray(ncb) && rt._tautUnbox(ncb[0]) === evil2, `named_cb_thenable invoked .then (${ntc}) or mangled`);
      const nsr = em.nested_sync_retry();
      check(nsr === 3, `nested_sync_retry expected 3, got ${nsr}`);
      const alv = await rt.runAsync((c: unknown) => em.async_lambda_val(c));
      check(alv === 41, `async_lambda_val expected 41, got ${alv}`);
      const tjf = await rt.runAsync((c: unknown) => em.task_join_non_tail_fail(c));
      check(tjf === 1, `task_join_non_tail_fail expected 1, got ${tjf}`);
      const lif = await rt.runAsync((c: unknown) => em.layer_in_if_async(c, true));
      check(lif === 5, `layer_in_if_async(true) expected 5, got ${lif}`);
      const noa = await rt.runAsync((c: unknown) => em.nested_on_abort_in_timeout(c));
      check(noa === 1, `nested_on_abort_in_timeout expected 1, got ${noa}`);
      const ufp = await rt.runAsync((c: unknown) => em.unjoined_fail_aborts_parent(c));
      check(ufp === 1, `unjoined_fail_aborts_parent expected 1, got ${ufp}`);

      // Commit 121 #1948: all 4 async fn-value forms, non-tail with_layer _Fail (sync & async), tail try/catch thenable (a6)
      const fv4 = await rt.runAsync((c: unknown) => em.fn_val_4_forms(c));
      check(fv4 === 16, `fn_val_4_forms expected 16, got ${fv4}`);
      const nls = em.non_tail_layer_fail_sync();
      check(nls === 1, `non_tail_layer_fail_sync expected 1, got ${nls}`);
      const nla = await rt.runAsync((c: unknown) => em.non_tail_layer_fail_async(c));
      check(nla === 1, `non_tail_layer_fail_async expected 1, got ${nla}`);
      let a6c = 0;
      const evilA6 = { then(r: (v: string) => void) { a6c++; r("HIJACKED"); } };
      const a6Out = await rt.runAsync((c: unknown) => em.a6_tail_try_thenable(c, rt._tautBox(evilA6)));
      check(a6c === 0 && rt._tautUnbox(a6Out) === evilA6, `a6_tail_try_thenable invoked .then (${a6c}) or mangled`);

      // `--runtime-check-specs` non-export pub fn wrapper `ensures` check w/ thenable (`id_ens`)
      const rcsProj = mkTmp("taut_p3a_rcs_");
      const rcsOut = join(rcsProj, "out");
      writeProjFile(
        rcsProj,
        "src/Rcs/Ens.tt",
        `module Rcs.Ens\nlevel L2\nrealm server\npub fn id_ens(x: Int) -> Int uses { Async }\n  ensures match outcome { Ok(r) => r == x, Fail(_) => false }\n= Scope.step_read("ie", fn() => x).await\n`,
      );
      const brcs = runBin(bin, ["build", "--js", "--runtime-check-specs", "--no-cache", rcsProj, "--out", rcsOut]);
      check(brcs.status === 0, `rcs build failed: ${brcs.stdout}\n${brcs.stderr}`);
      const rcsMod = await import(pathToFileURL(join(rcsOut, "_internal/Rcs.Ens.mjs")).href);
      const rcsRt = await import(pathToFileURL(join(rcsOut, "_taut_async.mjs")).href);
      const rcsVal = await rcsRt.runAsync((c: unknown) => rcsMod.id_ens(c, 55));
      check(rcsRt._tautUnbox(rcsVal) === 55, `id_ens --runtime-check-specs expected 55, got ${rcsVal}`);

      // Commit 122 e2e checks
      const lnac = await rt.runAsync((c: unknown) => em.layer_named_async_in_ctrl(c, true));
      check(lnac === 15, `layer_named_async_in_ctrl(true) expected 15, got ${lnac}`);
      check(em.sync_layer_making_async_lambda_in_match() === 42, "sync_layer_making_async_lambda_in_match expected 42");
      check(em.sync_retry_making_async_lambda() === 43, "sync_retry_making_async_lambda expected 43");
      const alpd = await rt.runAsync((c: unknown) => em.async_lambda_pos_domain(c, 7));
      check(alpd === 7, `async_lambda_pos_domain expected 7, got ${alpd}`);
      const snr = await rt.runAsync((c: unknown) => em.safe_nominal_ref_in_scope(c));
      check(snr === 1, `safe_nominal_ref_in_scope expected 1, got ${snr}`);

      // Commit 123 e2e checks
      const ssh = await rt.runAsync((c: unknown) => em.same_scope_holder_ok(c));
      check(ssh === 7, `same_scope_holder_ok expected 7, got ${ssh}`);
      const rwl = await rt.runAsync((c: unknown) => em.retry_with_layer_awaited(c));
      check(rwl === 5, `retry_with_layer_awaited expected 5 (not boxed), got ${JSON.stringify(rwl)}`);

      // Commit 125 positive controls (compiled & executed on Bun & Node)
      check((await rt.runAsync((c: unknown) => em.c125_spread_overwrite_ok(c))) === 10, "c125_spread_overwrite_ok expected 10");
      check((await rt.runAsync((c: unknown) => em.c125_match_opaque_ok(c))) === 11, "c125_match_opaque_ok expected 11");
      check((await rt.runAsync((c: unknown) => em.c125_try_never_ok(c))) === 12, "c125_try_never_ok expected 12");
      check((await rt.runAsync((c: unknown) => em.c125_fn_param_not_sink_ok(c))) === 13, "c125_fn_param_not_sink_ok expected 13");
      check((await rt.runAsync((c: unknown) => em.c125_just_nothing_ok(c, true))) === 14, "c125_just_nothing_ok(true) expected 14");
      check((await rt.runAsync((c: unknown) => em.c125_just_nothing_ok(c, false))) === 0, "c125_just_nothing_ok(false) expected 0");
      const rn = await rt.runAsync((c: unknown) => em.c125_return_nothing_ok(c));
      check(rn != null, `c125_return_nothing_ok failed: ${JSON.stringify(rn)}`);
      console.log("  [§5] e2e async control-flow, scoping, lambdas, layers, retries, _Fail, on_abort & nested thenables: OK");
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
        const rfCase = byFn(jx, "ret_fail");
        check(rfCase?.ok === false && rfCase.message.includes("E.Bad") && !rfCase.message.includes("[object Object]"),
          `ret_fail must fail with readable E.Bad (seed=${seed}): ${JSON.stringify(rfCase)}`);
        check(byFn(jx, "nest8")?.ok === true, `nest8 must pass without Deadlock (seed=${seed}): ${JSON.stringify(byFn(jx, "nest8"))}`);
        const nr = byFn(jx, "nested_spawn_race");
        check(nr !== undefined && !nr.ok && nr.message.includes("nested race detected"), `nested_spawn_race missed on seed=${seed}: ${JSON.stringify(nr)}`);
      }
      // `--faults --seed 42` shrinker preserves failure signature & <= switches
      const sf = runBin(bin, ["test", "--sim", "--faults", "--shrink", "--seed", "42", "--max-schedules", "64", "--runtime", runtimeFlag, "--no-cache", "--json", simProj]);
      const jf = JSON.parse(sf.stdout) as TestSuiteJson;
      const fBug = byFn(jf, "double_reservation_bug");
      check(fBug !== undefined && !fBug.ok && (fBug.shrunkSwitches ?? 99) <= (fBug.originalSwitches ?? 99), `fault shrink violated: ${JSON.stringify(fBug)}`);

      // Commit 121 sim_runtime quiescence, Prod==Sim parity & shrinker signature tests
      const simRtPath = join(simProj, "_taut_sim.mjs");
      const simRtBlood2 = readFileSync(resolve(__dirname, "../pkg/taut_js/src/sim_runtime.blood"), "utf8");
      const simMatch2 = simRtBlood2.match(/r#"([\s\S]*?)"#/);
      check(simMatch2 !== null, "could not extract sim_runtime.blood JS payload");
      writeFileSync(simRtPath, simMatch2![1], "utf8");
      const sr = await import(pathToFileURL(simRtPath).href);
      const mkFail = (kind: string) => ({ _tautFail: true, _fail: true, error: { _kind: kind } });

      // 200-elem mapSeqAsync without false Deadlock
      const q200 = await sr.runSimulation(async (ctx: any) => {
        const xs = Array.from({ length: 200 }, (_, i) => i + 1);
        const out = await ctx.mapSeqAsync(xs, async (x: number) => { await 0; await 0; return sr._tautBox(x * 2); });
        return out.reduce((a: number, b: number) => a + b, 0) === 200 * 201;
      }, { maxSchedules: 1 });
      check(q200.ok, `sim 200-elem mapSeqAsync failed: ${JSON.stringify(q200)}`);

      // depth-70 non-tail async recursion without false Deadlock
      const go70 = async (ctx: any, n: number): Promise<number> => n <= 0 ? 0 : 1 + await go70(ctx, n - 1);
      const q70 = await sr.runSimulation(async (ctx: any) => (await go70(ctx, 70)) === 70, { maxSchedules: 1 });
      check(q70.ok, `sim depth-70 async recursion failed: ${JSON.stringify(q70)}`);

      // t.join() waits for unfinished grandchildren
      let gcDone = false;
      const gj = await sr.runSimulation(async (ctx: any) => ctx.withScope(async (s: any) => {
        const t = s.spawn(async (c: any) => {
          c.spawn(async (g: any) => { await g.sleep(10); gcDone = true; });
          await c.sleep(1);
          return 7;
        });
        const v = await t.join();
        return v === 7 && gcDone;
      }), { maxSchedules: 1 });
      check(gj.ok && gcDone, `sim t.join() did not wait for grandchildren: ${JSON.stringify(gj)}`);

      // Commit 122: immediately joined synchronous throw of _Fail in spawn (runSimulation === true)
      const syncJoinSim = await sr.runSimulation(async (ctx: any) => ctx.withScope(async (s: any) => {
        const t = s.spawn(() => { throw { _tautFail: true, _fail: true, error: { _kind: "E.Bad" } }; });
        try { await t.join(); } catch {}
        return !s.aborted;
      }), { maxSchedules: 1 });
      check(syncJoinSim.ok === true, `runSimulation immediately joined sync-throw _Fail must pass, got ${JSON.stringify(syncJoinSim)}`);

      // Commit 123: immediate-cancel spawn skips body in sim too (matching runAsync)
      const immCancelSim = await sr.runSimulation(async (ctx: any) => ctx.withScope(async (s: any) => {
        s.spawn((child: any) => new Promise((r) => child.signal.addEventListener("abort", r, { once: true }))).cancel();
        return true;
      }), { maxSchedules: 1 });
      check(immCancelSim.ok === true, `runSimulation immediate-cancel spawn must pass, got ${JSON.stringify(immCancelSim)}`);

      // t.cancel() without t.join()
      const cwj = await sr.runSimulation(async (ctx: any) => ctx.withScope(async (s: any) => {
        const t = s.spawn(async (c: any) => { await c.sleep(50); });
        await s.sleep(1);
        t.cancel();
        return true;
      }), { maxSchedules: 1 });
      check(cwj.ok, `sim t.cancel() without join failed: ${JSON.stringify(cwj)}`);

      // timeout preserves FinalizerTimeout; grace late resolve rejects with TimeoutError
      const tft = await sr.runSimulation(async (ctx: any) => {
        await ctx.timeout(5, (s: any) => s.callForeign({ cancel: "none", grace: 10 }, () => new Promise(() => {})));
        return true;
      }, { maxSchedules: 1 });
      check(!tft.ok && tft.error?.tag === "FinalizerTimeout", `sim FinalizerTimeout lost: ${JSON.stringify(tft)}`);

      const glr = await sr.runSimulation(async (ctx: any) => ctx.withScope(async (s: any) => {
        let rs: (v: string) => void = () => {};
        const p = s.callForeign({ cancel: "none", timeout: 5, grace: 50 }, () => new Promise<string>((r) => { rs = r; }));
        s.spawn(async (c: any) => { await c.sleep(10); rs("late"); });
        await p;
        return true;
      }), { maxSchedules: 1 });
      check(!glr.ok && glr.error instanceof sr.TautTimeoutError, `sim grace late resolve must be TimeoutError: ${JSON.stringify(glr)}`);

      // numeric scheduleRetry uses 0ms delay & stops on abort
      let rTries = 0, rNow = -1;
      const nrOk = await sr.runSimulation(async (ctx: any) => {
        const v = await ctx.scheduleRetry(3, async () => { rTries++; return rTries < 3 ? mkFail("T") : 9; });
        rNow = ctx.now;
        return v === 9;
      }, { maxSchedules: 1 });
      check(nrOk.ok && rTries === 3 && rNow === 0, `sim numeric retry mismatch: tries=${rTries} now=${rNow}`);

      let abTries = 0;
      const nrAb = await sr.runSimulation(async (ctx: any) => ctx.withScope(async (s: any) => {
        await s.scheduleRetry(5, async () => { abTries++; s.scope.ab(new sr.TautInterruptError()); return mkFail("T"); });
        return true;
      }), { maxSchedules: 1 });
      check(!nrAb.ok && abTries === 1, `sim aborted retry did not stop immediately: abTries=${abTries}`);

      // Shrinker preserves E.Grouped vs E.Split signature via rt.v.error._kind
      let sawG = false, sawS = false;
      const sigProg = async (ctx: any) => ctx.withScope(async (s: any) => {
        const log: string[] = [];
        const a = s.spawn(async (c: any) => {
          await c.step({ op: "a1", key: "k", kind: "write" }, () => { log.push("a1"); });
          await c.step({ op: "a2", key: "k", kind: "write" }, () => { log.push("a2"); });
        });
        const b = s.spawn(async (c: any) => {
          await c.step({ op: "b1", key: "k", kind: "write" }, () => { log.push("b1"); });
          await c.step({ op: "b2", key: "k", kind: "write" }, () => { log.push("b2"); });
        });
        await a.join(); await b.join();
        return mkFail(log.join(",") === "a1,a2,b1,b2" ? "M.E.Split" : "M.E.Grouped");
      });
      for (let sd = 0; sd < 16; sd++) {
        const r0 = await sr.runSimulation(sigProg, { seed: sd, maxSchedules: 1, dpor: false, shrink: false });
        const r1 = await sr.runSimulation(sigProg, { seed: sd, maxSchedules: 1, dpor: false, shrink: true });
        check(r0.failure === r1.failure, `shrinker flipped E.Grouped/E.Split on seed=${sd}: ${r0.failure} -> ${r1.failure}`);
        if (r1.failure === "Fail:M.E.Grouped") sawG = true;
        if (r1.failure === "Fail:M.E.Split") sawS = true;
      }
      check(sawG && sawS, `expected both Grouped and Split observed: sawG=${sawG} sawS=${sawS}`);
      console.log(`  [§6] sim (${runtimeFlag}): bug shrunk ${bug!.originalSwitches}->${bug!.shrunkSwitches}, leak=locked, fixed=ok, nest8=ok, nested_race(0,2)=caught, faults_shrink=${fBug!.originalSwitches}->${fBug!.shrunkSwitches}, q200+rec70+parity+sigShrink=OK, warmHits=${j2.cache_hits}`);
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
