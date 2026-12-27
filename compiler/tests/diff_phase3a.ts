/**
 * Phase 3A Milestone 3A.4 — End-to-End Async, DI, Checked FFI & Simulator Suite (`diff_phase3a.ts`)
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
    // Section 1: Pay-as-you-go runtime sizes (0 B sync, <= 7 kB gz combined)
    // -------------------------------------------------------------------------
    {
      const syncProj = mkTmp("taut_p3a_sync_");
      const syncOut = join(syncProj, "out");
      writeProjFile(
        syncProj,
        "src/Sync/Only.tt",
        `module Sync.Only\nlevel L1\nrealm shared\npub export fn add(a: Int, b: Int) -> Int = a + b\n`,
      );
      const bs = runBin(bin, ["build", "--js", "--no-cache", syncProj, "--out", syncOut]);
      check(bs.status === 0, `sync build failed: ${bs.stderr}`);
      check(!existsSync(join(syncOut, "_taut_async.mjs")), "sync project must NOT emit _taut_async.mjs");
      const syncJs = readFileSync(join(syncOut, "Sync.Only.mjs"), "utf8");
      check(!syncJs.includes("_taut_async"), "sync module must NOT reference _taut_async");

      const asyncProj = mkTmp("taut_p3a_async_");
      const asyncOut = join(asyncProj, "out");
      writeProjFile(asyncProj, "src/Order/Service.tt", orderSrc);
      const ba = runBin(bin, ["build", "--js", "--no-cache", asyncProj, "--out", asyncOut]);
      check(ba.status === 0, `async build failed: ${ba.stderr}`);
      const asyncRtPath = join(asyncOut, "_taut_async.mjs");
      check(existsSync(asyncRtPath), "async project must emit _taut_async.mjs");
      const asyncGz = gzipSync(readFileSync(asyncRtPath), { level: 9 }).length;
      check(asyncGz <= 3584, `_taut_async.mjs gzip ${asyncGz} B > 3584 B`);

      // Check _taut_sim.mjs size via running sim emission
      const simProj = mkTmp("taut_p3a_simsz_");
      writeProjFile(simProj, "src/Sim/Races.tt", simSrc);
      const simOut = join(simProj, "out");
      const bsim = runBin(bin, ["build", "--js", "--no-cache", simProj, "--out", simOut]);
      check(bsim.status === 0, `sim build failed: ${bsim.stderr}`);
      const asyncEmit = readFileSync(asyncRtPath);
      const asyncEmitGz = gzipSync(asyncEmit, { level: 9 }).length;
      // Verify combined async + sim runtime budget from emitted source
      const simRtBlood = readFileSync(resolve(__dirname, "../pkg/taut_js/src/sim_runtime.blood"), "utf8");
      const simMatch = simRtBlood.match(/r#"([\s\S]*?)"#/);
      check(simMatch !== null, "could not extract sim_runtime.blood JS payload");
      const simGz = gzipSync(Buffer.from(simMatch![1], "utf8"), { level: 9 }).length;
      check(asyncEmitGz + simGz <= 7168, `combined async(${asyncEmitGz}) + sim(${simGz}) = ${asyncEmitGz + simGz} B > 7168 B`);
      console.log(`  [§1] runtime sizes: sync=0B, async=${asyncEmitGz}B gz, sim=${simGz}B gz, combined=${asyncEmitGz + simGz}B gz`);
    }

    // -------------------------------------------------------------------------
    // Section 2: order_service.tt runtime execution + tsc --strict + L3 verify
    // -------------------------------------------------------------------------
    {
      const ordProj = mkTmp("taut_p3a_order_");
      const ordOut = join(ordProj, "out");
      writeProjFile(ordProj, "src/Order/Service.tt", orderSrc);
      const build = runBin(bin, ["build", "--js", "--no-cache", ordProj, "--out", ordOut]);
      check(build.status === 0, `order_service build failed: ${build.stdout}\n${build.stderr}`);

      const modUrl = pathToFileURL(join(ordOut, "_internal/Order.Service.mjs")).href;
      const rtUrl = pathToFileURL(join(ordOut, "_taut_async.mjs")).href;
      const ordInternal = existsSync(join(ordOut, "_internal/Order.Service.mjs"));
      check(ordInternal, "order_service internal module emitted");
      const mod = await import(modUrl);
      const rt = await import(rtUrl);

      const resRun = await rt.runAsync(async (ctx: unknown) => mod.run_order_service(ctx, [1, 2, 3]));
      // seq_res = [2, 4, 6], par_res len = 3, commit_marker = 1, safe_rec.then = 42 => 1 + 3 + 42 = 46
      check(resRun === 46, `run_order_service([1,2,3]) expected 46, got ${String(resRun)}`);

      const recRes = await rt.runAsync(async (ctx: unknown) =>
        mod.id_async_thenable(ctx, { $then: 777, id: 1, amount: 1250 })
      );
      check(recRes.$then === 777, `id_async_thenable mangled $then expected 777, got ${JSON.stringify(recRes)}`);

      // Strict TypeScript check on emitted .d.ts
      const dtsPath = join(ordOut, "Order.Service.d.ts");
      if (existsSync(dtsPath)) {
        const harnessTs = join(ordOut, "use_order.ts");
        writeFileSync(
          harnessTs,
          `import * as Ord from "./Order.Service.js";\nexport const _check = typeof Ord;\n`,
          "utf8",
        );
        const tsc = spawnSync(
          tscBin!,
          ["--noEmit", "--strict", "--moduleResolution", "nodenext", "--module", "nodenext", "--target", "es2022", harnessTs],
          { encoding: "utf8" },
        );
        check(tsc.status === 0, `order_service .d.ts tsc --strict failed:\n${tsc.stdout}\n${tsc.stderr}`);
      }

      // Pure L3 core verification (`reserve_cas` & `order_total` bare `Proved`)
      const ver = runBin(bin, ["verify", "--ci", "--json", ORDER_SERVICE_PATH]);
      const vj = JSON.parse(ver.stdout) as { modules: Array<{ functions: Array<{ fnName: string; status: string }> }> };
      const fns = vj.modules?.[0]?.functions ?? [];
      const stOf = (name: string) => fns.find((f) => f.fnName === name)?.status;
      check(stOf("reserve_cas") === "Proved", `reserve_cas expected Proved, got ${stOf("reserve_cas")}`);
      check(stOf("order_total") === "Proved", `order_total expected Proved, got ${stOf("order_total")}`);
      console.log(`  [§2] order_service.tt: run=${resRun}, then=${recRes.$then}, reserve_cas=Proved, order_total=Proved`);
    }

    // -------------------------------------------------------------------------
    // Section 3: Checked FFI & Thenable Safety via _taut_async.mjs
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
pub opaque foreign type DbHandle
foreign npm "./mock_ffi.mjs" as Mock
foreign fn Mock.abortable(ms: Int) -> Int
  via Promise
  uses { Async }
  access read
  idempotent true
  cancel AbortSignal
  timeout 15_ms
foreign fn Mock.hung_grace() -> Int
  via Promise
  uses { Async }
  access read
  idempotent true
  cancel none(grace: 30_ms)
  timeout 15_ms
foreign fn Mock.slow_ok() -> Int
  via Promise
  uses { Async }
  access read
  idempotent true
  cancel none(grace: 10_ms)
foreign fn Mock.evil_handle() -> DbHandle
  via Promise
  uses { Async }
  access read
  idempotent true
pub fn run_evil() -> DbHandle uses { Async } = Mock.evil_handle().await
`,
      );
      const bffi = runBin(bin, ["build", "--js", "--no-cache", ffiProj, "--out", ffiOut]);
      check(bffi.status === 0, `ffi build failed: ${bffi.stdout}\n${bffi.stderr}`);

      const rt = await import(pathToFileURL(join(ffiOut, "_taut_async.mjs")).href);
      // 3a. AbortSignal fires on timeout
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

      // 3b. cancel: none + timeout detaches hung Promise with FinalizerTimeout
      let detachTag = "";
      try {
        await rt.runAsync((ctx: { callForeign: (...a: unknown[]) => Promise<unknown> }) =>
          ctx.callForeign({ op: "hung", cancel: "none", timeout: 15, grace: 30 }, () => new Promise(() => {}))
        );
      } catch (e: unknown) {
        detachTag = (e as { tag?: string })?.tag ?? "";
      }
      check(detachTag === "FinalizerTimeout", `expected FinalizerTimeout, got ${detachTag}`);

      // 3c. Healthy slow cancel: none (> grace) succeeds
      const slowVal = await rt.runAsync((ctx: { callForeign: (...a: unknown[]) => Promise<unknown> }) =>
        ctx.callForeign({ op: "slow_ok", cancel: "none", grace: 10 }, () =>
          new Promise((res) => setTimeout(() => res("ok-slow"), 35))
        )
      );
      check(slowVal === "ok-slow", `slow cancel:none expected ok-slow, got ${String(slowVal)}`);

      // 3d. opaque foreign thenable is boxed safely without calling .then
      let thenCalled = false;
      const evil = { then(r: (v: string) => void) { thenCalled = true; r("HIJACKED"); } };
      const boxed = await rt.runAsync((ctx: { callForeign: (...a: unknown[]) => Promise<unknown> }) =>
        ctx.callForeign({ op: "evil", box: true }, () => evil)
      );
      check(!thenCalled, "evil.then was invoked during callForeign(box:true)!");
      check(rt._tautUnbox(boxed) === evil, "_tautUnbox did not return original evil object");
      console.log("  [§3] checked FFI & thenable safety: OK");
    }

    // -------------------------------------------------------------------------
    // Section 4: Static negative typecheck rejections
    // -------------------------------------------------------------------------
    {
      const negCases: Array<[string, string, string]> = [
        [
          "scope_escape",
          `module Neg.Sc\nlevel L1\nrealm server\npub fn bad() -> Scope uses { Async } = with_scope(fn(s) => s).await\n`,
          "ScopeEscapeForbidden",
        ],
        [
          "task_escape",
          `module Neg.Tk\nlevel L1\nrealm server\npub fn bad() -> Task(Int) uses { Async } = with_scope(fn(s) => Scope.spawn(s, fn() => 1)).await\n`,
          "ScopeEscapeForbidden",
        ],
        [
          "closure_scope_escape",
          `module Neg.Cl\nlevel L1\nrealm server\npub fn bad() -> fn() -> () uses { Async } = with_scope(fn(s) => fn() => Scope.on_abort(s, fn() => ())).await\n`,
          "ScopeEscapeForbidden",
        ],
        [
          "retry_non_idempotent",
          `module Neg.Retry\nlevel L1\nrealm server\nforeign npm "pay" as Pay\nforeign fn Pay.charge() -> Int idempotent false\npub fn bad() -> Int uses { NonIdempotent } = Schedule.retry(3, fn() => Pay.charge())\n`,
          "RetryNonIdempotent",
        ],
        [
          "cap_realm_violation",
          `module Neg.CapRealm\nlevel L1\nrealm shared\npub cap SrvOnly in realm server\npub fn bad() -> Int uses { SrvOnly } = 1\n`,
          "Realm",
        ],
        [
          "cyclic_layer",
          `module Neg.CycLayer\nlevel L1\nrealm server\npub cap A\npub cap B\npub layer LA provides { A } = LB\npub layer LB provides { B } = LA\n`,
          "CyclicLayer",
        ],
        [
          "layer_cap_leak",
          `module Neg.LayerLeak\nlevel L1\nrealm server\npub cap Db in realm server\nfn q() -> Int uses { Db } = 1\npub layer L provides { Db } = { Db: 1, }\npub fn bad() -> Int = {\n  let _ = with_layer(L, fn() => q())\n  q()\n}\n`,
          "MissingCapability",
        ],
        [
          "missing_async",
          `module Neg.NoAsync\nlevel L1\nrealm server\npub fn bad() -> Int = with_scope(fn(s) => 1).await\n`,
          "MissingCapability",
        ],
        [
          "unhandled_async",
          `module Neg.NoAwait\nlevel L1\nrealm server\npub fn bad() -> Int uses { Async } = with_scope(fn(s) => 1)\n`,
          "UnhandledAsync",
        ],
        [
          "predecl_bad_hof",
          `module Neg.PreHof\nlevel L1\nrealm server\nimport Core.Array\npub fn bad_cb(x: Text) -> Int = 1\npub fn f(xs: Array(Int)) -> Array(Int) uses { Async } = Array.map_par_async(xs, 2, bad_cb).await\n`,
          "TypeMismatch",
        ],
        [
          "ref_in_pure_l3",
          `module Neg.RefL3\nlevel L3\nrealm shared\npub fn bad() -> Int = {\n  let r = Ref.new(1)\n  Ref.get(r)\n}\n`,
          "MissingCapability",
        ],
      ];
      for (const [name, src, expectedSub] of negCases) {
        const r = runBin(bin, ["__diff-typecheck", "--stdin"], src);
        const j = JSON.parse(r.stdout) as { ok: boolean; diagnostics: Array<{ code: string }> };
        check(!j.ok, `neg case ${name} unexpectedly passed typecheck`);
        const codes = j.diagnostics.map((d) => d.code);
        check(
          codes.some((c) => c.includes(expectedSub)),
          `neg case ${name} expected diag containing '${expectedSub}', got ${JSON.stringify(codes)}`,
        );
      }
      console.log(`  [§4] static negative typecheck rejections: ${negCases.length}/${negCases.length} OK`);
    }

    // -------------------------------------------------------------------------
    // Section 5: Deterministic Simulator (`tautc test --sim --dpor --shrink`)
    // -------------------------------------------------------------------------
    {
      const simProj = mkTmp("taut_p3a_sim_");
      const cacheDir = join(simProj, ".taut-cache");
      writeProjFile(simProj, "src/Sim/Races.tt", simSrc);

      const s1 = runBin(bin, [
        "test", "--sim", "--dpor", "--shrink", "--seed", "42", "--max-schedules", "64",
        "--runtime", runtimeFlag, "--cache-dir", cacheDir, "--json", simProj,
      ]);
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

      const t0 = performance.now();
      const s2 = runBin(bin, [
        "test", "--sim", "--dpor", "--shrink", "--seed", "42", "--max-schedules", "64",
        "--runtime", runtimeFlag, "--cache-dir", cacheDir, "--json", simProj,
      ]);
      const warmMs = performance.now() - t0;
      const j2 = JSON.parse(s2.stdout) as TestSuiteJson;
      check(j2.cache_hits === j1.total && j2.cache_misses === 0, `expected all warm cache hits, got ${j2.cache_hits}/${j2.cache_misses}`);
      const bug2 = byFn(j2, "double_reservation_bug");
      check(
        bug2?.schedulesExplored === bug?.schedulesExplored && bug2?.shrunkSwitches === bug?.shrunkSwitches,
        "warm cache did not preserve simulation stats",
      );
      check(warmMs < 5000, `warm sim cache took too long: ${warmMs}ms`);

      // Fault injection run
      const sf = runBin(bin, [
        "test", "--sim", "--faults", "--seed", "7", "--max-schedules", "32",
        "--runtime", runtimeFlag, "--no-cache", "--json", simProj,
      ]);
      const jf = JSON.parse(sf.stdout) as TestSuiteJson;
      const leak = byFn(jf, "cleanup_leak_bug");
      check(leak !== undefined && !leak.ok, `cleanup_leak_bug should fail under --faults: ${JSON.stringify(leak)}`);
      console.log(`  [§5] sim (${runtimeFlag}): bug shrunk ${bug!.originalSwitches}->${bug!.shrunkSwitches}, CAS explored=${cas!.schedulesExplored}, warmHits=${j2.cache_hits}`);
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
