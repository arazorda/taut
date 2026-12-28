/**
 * Taut Phase 6A Wave 1 — Capability Operations, `Scope.on_exit`, Multi-Realm Caps,
 * Non-Dischargeable `Host`, & `Scope(r)` Scoped Layers Verification Suite (`diff_phase6a_caps.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_phase6a_caps.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6a_caps.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));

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

function typecheckProj(bin: string, projDir: string): { ok: boolean; diagnostics: Array<{ code: string; message: string }> } {
  const r = runBin(bin, ["check", "--json", projDir]);
  const raw = r.stdout.trim();
  const parsed = JSON.parse(raw) as { ok?: boolean; diagnostics?: Array<{ code: string; message: string }> };
  return {
    ok: r.status === 0 && (parsed.ok ?? (parsed.diagnostics?.length ?? 0) === 0),
    diagnostics: parsed.diagnostics ?? [],
  };
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`=== Phase 6A Wave 1 Caps & Layers Suite (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  try {
    // -------------------------------------------------------------------------
    // §1. Scope.on_exit vs Scope.on_abort (Prod == Sim parity + gz size cap)
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p6a_onexit_");
      const outProd = join(proj, "out_prod");
      const rtFlag = engine.toLowerCase();
      writeProjFile(
        proj,
        "src/App/OnExit.tt",
        `module App.OnExit
level L1
realm server
import Core.Array

pub error Boom = | Failed

pub export fn on_exit_ok() -> Array(Int) uses { Async } = {
  let log = Ref.new([0])
  let _ = with_scope(fn(s) => {
    Scope.on_abort(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: 10)))
    Scope.on_exit(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: 20)))
    Scope.on_abort(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: 30)))
    Scope.on_exit(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: 40)))
    1
  }).await
  Ref.get(log)
}

pub export fn on_exit_fail() -> Array(Int) uses { Async } = {
  let log = Ref.new([0])
  let _ = try {
    with_scope(fn(s) => {
      Scope.on_abort(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: 10)))
      Scope.on_exit(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: 20)))
      Scope.on_abort(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: 30)))
      Scope.on_exit(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: 40)))
      fail Boom.Failed
    }).await
  } catch {
    Boom.Failed => 0,
  }
  Ref.get(log)
}

pub export fn on_exit_defect_primary(zero: Int) -> Int uses { Async } = {
  let log = Ref.new([0])
  let _ = with_scope(fn(s) => {
    Scope.on_abort(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: 1)))
    Scope.on_exit(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: 2)))
    10 / zero
  }).await
  Array.len(Ref.get(log))
}

pub export fn on_exit_finalizer_defect_on_ok(zero: Int) -> Int uses { Async } = {
  with_scope(fn(s) => {
    Scope.on_exit(s, fn() => { let _ = 1 + 1
      () })
    Scope.on_exit(s, fn() => { let _ = 10 / zero
      () })
    42
  }).await
}

pub export fn on_exit_finalizer_defect_on_fail(zero: Int) -> Array(Int) uses { Async } = {
  let log = Ref.new([0])
  let _ = try {
    with_scope(fn(s) => {
      Scope.on_exit(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: 100)))
      Scope.on_exit(s, fn() => { let _ = 10 / zero
        () })
      Scope.on_abort(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: 200)))
      fail Boom.Failed
    }).await
  } catch {
    Boom.Failed => 0,
  }
  Ref.get(log)
}

simulate "sim_on_exit_ok_and_fail_parity" uses { Async } = {
  let r1 = on_exit_ok().await
  Assert.that(Array.len(r1) == 3, "sim on_exit_ok len")
  let r2 = on_exit_fail().await
  Assert.that(Array.len(r2) == 5, "sim on_exit_fail len")
  let r3 = on_exit_finalizer_defect_on_fail(zero: 0).await
  Assert.that(Array.len(r3) == 3, "sim on_exit_finalizer_defect_on_fail len")
  true
}
`,
      );
      const bp = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", outProd]);
      check(bp.status === 0, `§1 prod build failed: ${bp.stdout}\n${bp.stderr}`);
      const simRun1 = runBin(bin, ["test", "--sim", "--runtime", rtFlag, "--no-cache", proj]);
      check(simRun1.status === 0, `§1 tautc test --sim failed: ${simRun1.stdout}\n${simRun1.stderr}`);

      // Extract _taut_sim.mjs and measure combined gzipped size of _taut_async.mjs + _taut_sim.mjs (<= 7,168 B)
      const simRtPath = join(proj, "_taut_sim.mjs");
      const simRtBlood = readFileSync(resolve(__dirname, "../pkg/taut_js/src/sim_runtime.blood"), "utf8");
      const simMatch = simRtBlood.match(/r#"([\s\S]*?)"#/);
      assert(simMatch !== null, "could not extract sim_runtime.blood JS payload");
      writeFileSync(simRtPath, simMatch[1], "utf8");
      const asyncGz = gzipSync(readFileSync(join(outProd, "_taut_async.mjs")), { level: 9 }).length;
      const simGz = gzipSync(readFileSync(simRtPath), { level: 9 }).length;
      check(asyncGz + simGz <= 7168, `async+sim gz ${asyncGz}+${simGz}=${asyncGz + simGz} B exceeds 7,168 B budget`);

      const modProd = await import(pathToFileURL(join(outProd, "App.OnExit.mjs")).href);

      // 1. Ok exit: ONLY on_exit runs LIFO [0, 40, 20]; on_abort skipped!
      const rOk = await modProd.on_exit_ok();
      check(rOk.ok && JSON.stringify(rOk.value) === "[0,40,20]", `Prod on_exit_ok expected [0,40,20], got ${JSON.stringify(rOk)}`);

      // 2. Fail exit: ALL on_exit + on_abort run LIFO [0, 40, 30, 20, 10]!
      const rFail = await modProd.on_exit_fail();
      check(rFail.ok && JSON.stringify(rFail.value) === "[0,40,30,20,10]", `Prod on_exit_fail expected [0,40,30,20,10], got ${JSON.stringify(rFail)}`);

      // 3. Finalizer Defect on Ok exit escalates scope exit to Defect!
      let threwOnOkDef = false;
      try {
        await modProd.on_exit_finalizer_defect_on_ok(0);
      } catch {
        threwOnOkDef = true;
      }
      check(threwOnOkDef, `Prod on_exit_finalizer_defect_on_ok must escalate to Defect`);

      // 4. Finalizer Defect on Fail exit preserves primary Fail AND still runs earlier finalizers LIFO [0, 200, 100]!
      const rFinDefFail = await modProd.on_exit_finalizer_defect_on_fail(0);
      check(
        rFinDefFail.ok && JSON.stringify(rFinDefFail.value) === "[0,200,100]",
        `Prod on_exit_finalizer_defect_on_fail expected [0,200,100], got ${JSON.stringify(rFinDefFail)}`,
      );

      // 5. Primary Defect exit: runs both on_exit & on_abort LIFO before propagating Defect!
      let threwPrimaryDef = false;
      try {
        await modProd.on_exit_defect_primary(0);
      } catch {
        threwPrimaryDef = true;
      }
      check(threwPrimaryDef, `Prod on_exit_defect_primary must propagate Defect`);

      // Direct runtime Ok, Fail, Interrupt, Defect & Finalizer-Defect LIFO parity on BOTH _taut_async.mjs & _taut_sim.mjs!
      const rtAsync = await import(pathToFileURL(join(outProd, "_taut_async.mjs")).href);
      const rtSim = await import(pathToFileURL(simRtPath).href);
      const runOkTest = async (runner: (fn: (ctx: unknown) => Promise<unknown>) => Promise<unknown>): Promise<string> => {
        const log: number[] = [];
        await runner(async (ctx: any) => {
          await ctx.withScope(async (sc: any) => {
            sc.onAbort(() => log.push(1));
            sc.onExit(() => log.push(2));
            sc.onAbort(() => log.push(3));
            sc.onExit(() => log.push(4));
            return 99;
          });
        });
        return JSON.stringify(log);
      };
      check((await runOkTest((fn) => rtAsync.runAsync(fn))) === "[4,2]", "Prod Ok LIFO must be [4,2]");
      check((await runOkTest((fn) => rtSim.runSimulation(fn, { seed: 1, maxSchedules: 4 }))) === "[4,2]", "Sim Ok LIFO must be [4,2]");

      const runFailTest = async (runner: (fn: (ctx: unknown) => Promise<unknown>) => Promise<unknown>): Promise<string> => {
        const log: number[] = [];
        await runner(async (ctx: any) => {
          await ctx.withScope(async (sc: any) => {
            sc.onAbort(() => log.push(1));
            sc.onExit(() => log.push(2));
            sc.onAbort(() => log.push(3));
            sc.onExit(() => log.push(4));
            return { _tautFail: true, _fail: true, error: { tag: "E" } };
          });
        });
        return JSON.stringify(log);
      };
      check((await runFailTest((fn) => rtAsync.runAsync(fn))) === "[4,3,2,1]", "Prod Fail LIFO must be [4,3,2,1]");
      check((await runFailTest((fn) => rtSim.runSimulation(fn, { seed: 1, maxSchedules: 4 }))) === "[4,3,2,1]", "Sim Fail LIFO must be [4,3,2,1]");

      const runInterruptTest = async (runner: (fn: (ctx: unknown) => Promise<unknown>) => Promise<unknown>): Promise<string> => {
        const log: number[] = [];
        try {
          await runner(async (ctx: any) => {
            await ctx.timeout(10, async (sc: any) => {
              sc.onAbort(() => log.push(1));
              sc.onExit(() => log.push(2));
              sc.onAbort(() => log.push(3));
              sc.onExit(() => log.push(4));
              await sc.sleep(500);
            });
          });
        } catch {
          // expected TimeoutError
        }
        return JSON.stringify(log);
      };
      const prodIntLog = await runInterruptTest((fn) => rtAsync.runAsync(fn));
      const simIntLog = await runInterruptTest((fn) => rtSim.runSimulation(fn, { seed: 1, maxSchedules: 4 }));
      check(prodIntLog === "[4,3,2,1]", `Prod interrupt LIFO expected [4,3,2,1], got ${prodIntLog}`);
      check(simIntLog === "[4,3,2,1]", `Sim interrupt LIFO expected [4,3,2,1], got ${simIntLog}`);

      const runDefectTest = async (runner: (fn: (ctx: unknown) => Promise<unknown>) => Promise<unknown>): Promise<string> => {
        const log: number[] = [];
        try {
          await runner(async (ctx: any) => {
            await ctx.withScope(async (sc: any) => {
              sc.onAbort(() => log.push(1));
              sc.onExit(() => log.push(2));
              sc.onAbort(() => log.push(3));
              sc.onExit(() => log.push(4));
              throw new Error("boom-defect");
            });
          });
        } catch {
          // expected Defect
        }
        return JSON.stringify(log);
      };
      const prodDefLog = await runDefectTest((fn) => rtAsync.runAsync(fn));
      const simDefLog = await runDefectTest((fn) => rtSim.runSimulation(fn, { seed: 1, maxSchedules: 4 }));
      check(prodDefLog === "[4,3,2,1]", `Prod defect LIFO expected [4,3,2,1], got ${prodDefLog}`);
      check(simDefLog === "[4,3,2,1]", `Sim defect LIFO expected [4,3,2,1], got ${simDefLog}`);

      // Finalizer defect on Ok escalates in Sim too!
      const simFinDef = await rtSim.runSimulation(async (ctx: any) => {
        const log: number[] = [];
        await ctx.withScope(async (sc: any) => {
          sc.onExit(() => log.push(1));
          sc.onExit(() => { throw new Error("fin-boom"); });
          return 42;
        });
        return log.length === 1;
      }, { seed: 1, maxSchedules: 4 });
      check(!simFinDef.ok, `Sim finalizer defect on Ok must escalate to failure: ${JSON.stringify(simFinDef)}`);

      // Prod == Sim parity: spawned child throws unhandled Defect AND Scope.on_exit also throws ->
      // primary child Defect is preserved with `on_exit_boom` attached in `.suppressed`!
      const childAndOnExitScenario = async (ctx: any) => {
        return await ctx.withScope(async (sc: any) => {
          sc.onExit(() => { throw new Error("on_exit_boom"); });
          sc.spawn(async (cc: any) => {
            await cc.sleep(5);
            throw new Error("child_boom");
          });
          return 42;
        });
      };
      let prodChildErr: any = null;
      try {
        await rtAsync.runAsync(childAndOnExitScenario);
      } catch (e) {
        prodChildErr = e;
      }
      const simChildRes = await rtSim.runSimulation(childAndOnExitScenario, { seed: 1, maxSchedules: 4 });
      const prodSup = prodChildErr?.suppressed?.map((e: any) => e?.message);
      const simSup = simChildRes?.error?.suppressed?.map((e: any) => e?.message);
      check(
        prodChildErr?.message === "child_boom" && JSON.stringify(prodSup) === JSON.stringify(["on_exit_boom"]),
        `Prod child+onExit defect mismatch: msg=${prodChildErr?.message} suppressed=${JSON.stringify(prodSup)}`,
      );
      check(
        !simChildRes.ok && simChildRes.error?.message === "child_boom" && JSON.stringify(simSup) === JSON.stringify(["on_exit_boom"]),
        `Sim child+onExit defect must match Prod (.suppressed=['on_exit_boom']): msg=${simChildRes.error?.message} suppressed=${JSON.stringify(simSup)}`,
      );

      console.log(`  [§1] Scope.on_exit vs Scope.on_abort Prod==Sim (async=${asyncGz}B + sim=${simGz}B = ${asyncGz + simGz}B gz <= 7168B, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. Multi-Realm CapInfo.realm_mask
    // -------------------------------------------------------------------------
    {
      // `pub cap DualCap in realm client | server` works in BOTH `realm client` AND `realm server`!
      const okServer = typecheckStdin(
        bin,
        `module Use.DualServer
level L1
realm server
pub cap DualCap in realm client | server {
  pub fn value() -> Int
}
pub cap SharedCap in realm shared {
  pub fn tag() -> Int
}
pub fn read_srv() -> Int uses { DualCap, SharedCap } = DualCap.value() + SharedCap.tag()
`,
      );
      check(okServer.ok, `§2 client|server cap must pass in realm server (fixes env.blood:495 single-realm bug): ${JSON.stringify(okServer)}`);

      const okClient = typecheckStdin(
        bin,
        `module Use.DualClient
level L1
realm client
pub cap DualCap in realm client | server {
  pub fn value() -> Int
}
pub cap SharedCap in realm shared {
  pub fn tag() -> Int
}
pub fn read_cli() -> Int uses { DualCap, SharedCap } = DualCap.value() + SharedCap.tag()
`,
      );
      check(okClient.ok, `§2 client|server cap must pass in realm client: ${JSON.stringify(okClient)}`);

      // `client | server` cap rejected in `realm shared`
      const badShared = typecheckStdin(
        bin,
        `module Use.DualSharedBad
level L1
realm shared
pub cap DualCap in realm client | server {
  pub fn value() -> Int
}
pub fn bad() -> Int uses { DualCap } = DualCap.value()
`,
      );
      check(
        !badShared.ok && badShared.diagnostics.some((d) => d.code === "CapabilityRealmViolation" || d.code === "RealmViolation"),
        `§2 client|server cap must fail in realm shared: ${JSON.stringify(badShared)}`,
      );

      // `shared` cap works in `shared`, `client`, and `server` (cross-module import)
      const sharedProj = mkTmp("taut_p6a_realms_shared_");
      writeProjFile(
        sharedProj,
        "src/Cap/Sh.tt",
        `module Cap.Sh
level L1
realm shared
pub cap SharedCap in realm shared {
  pub fn tag() -> Int
}
`,
      );
      writeProjFile(
        sharedProj,
        "src/Use/Cli.tt",
        `module Use.Cli
level L1
realm client
import Cap.Sh
pub fn f() -> Int uses { Sh.SharedCap } = Sh.SharedCap.tag()
`,
      );
      writeProjFile(
        sharedProj,
        "src/Use/Srv.tt",
        `module Use.Srv
level L1
realm server
import Cap.Sh
pub fn f() -> Int uses { Sh.SharedCap } = Sh.SharedCap.tag()
`,
      );
      const okSh = typecheckProj(bin, sharedProj);
      check(okSh.ok, `§2 shared cap must pass in shared/client/server: ${JSON.stringify(okSh)}`);

      // Server-only cap rejected in client
      const badClient = typecheckStdin(
        bin,
        `module Use.SrvInClientBad
level L1
realm client
pub cap ServerOnly in realm server {
  pub fn secret() -> Int
}
pub fn bad() -> Int uses { ServerOnly } = ServerOnly.secret()
`,
      );
      check(
        !badClient.ok && badClient.diagnostics.some((d) => d.code === "CapabilityRealmViolation" || d.code === "RealmViolation"),
        `§2 server-only cap must fail in realm client: ${JSON.stringify(badClient)}`,
      );

      console.log(`  [§2] Multi-realm CapInfo.realm_mask (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. Cap Ops, Layer Swapping, Nesting, Qualified Keys, Sync 0B & Interp Parity
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p6a_capops_");
      const out = join(proj, "out");
      writeProjFile(
        proj,
        "src/ModA/Store.tt",
        `module ModA.Store
level L1
realm server
pub cap Store in realm server {
  pub fn get(k: Text) -> Int
}
pub layer StoreA provides { Store } = provide {
  Store: {
    get: fn(k: Text) => 111,
  },
}
`,
      );
      writeProjFile(
        proj,
        "src/ModB/Store.tt",
        `module ModB.Store
level L1
realm server
pub cap Store in realm server {
  pub fn get(k: Text) -> Int
}
pub layer StoreB provides { Store } = provide {
  Store: {
    get: fn(k: Text) => 222,
  },
}
`,
      );
      writeProjFile(
        proj,
        "src/App/CapOps.tt",
        `module App.CapOps
level L1
realm server
import ModA.Store
import ModB.Store

pub cap Clock in realm client | server {
  pub fn now() -> Int
  pub fn offset(delta: Int) -> Int
}

pub error StoreErr = | Missing

pub cap Kv in realm server {
  pub fn read(key: Text) -> Int fails StoreErr
  pub fn write(key: Text, v: Int) -> Int uses { Write }
}

pub layer Clock100 provides { Clock } = provide {
  Clock: {
    now: fn() => 100,
    offset: fn(delta: Int) => 100 + delta,
  },
}

pub layer Clock500 provides { Clock } = provide {
  Clock: {
    now: fn() => 500,
    offset: fn(delta: Int) => 500 + delta,
  },
}

pub layer KvTest provides { Kv } = provide {
  Kv: {
    read: fn(key: Text) => if key == "ok" { 77 } else { fail StoreErr.Missing },
    write: fn(key: Text, v: Int) => v + 1,
  },
}

pub layer MergedLayer provides { Clock, Kv } = Layer.merge(Clock100, KvTest)

pub cap Config in realm server {
  pub fn base() -> Int
}
pub layer ConfigLayer provides { Config } = provide {
  Config: {
    base: fn() => 1000,
  },
}
pub layer DerivedClock provides { Clock } uses { Config } = {
  let b = Config.base()
  provide {
    Clock: {
      now: fn() => b + 23,
      offset: fn(delta: Int) => b + 23 + delta,
    },
  }
}
pub layer ComposedClock provides { Config, Clock } = Layer.compose(base: ConfigLayer, over: DerivedClock)

pub fn read_clock() -> Int uses { Clock } = Clock.now() + Clock.offset(delta: 7)

pub export fn swap_a() -> Int = with_layer(Clock100, fn() => read_clock())
pub export fn swap_b() -> Int = with_layer(Clock500, fn() => read_clock())

pub export fn nested_restore() -> Int = {
  with_layer(Clock100, fn() => {
    let a = Clock.now()
    let b = with_layer(Clock500, fn() => Clock.now())
    let c = Clock.now()
    a + b + c
  })
}

pub export fn cross_mod_no_collision() -> Int = {
  with_layer(ModA.Store.StoreA, fn() => {
    with_layer(ModB.Store.StoreB, fn() => {
      ModA.Store.Store.get("x") + ModB.Store.Store.get("y")
    })
  })
}

pub export fn merged_test() -> Int uses { Write } = {
  with_layer(MergedLayer, fn() => {
    let t = Clock.now()
    let v = try { Kv.read("ok") } catch { StoreErr.Missing => -1 }
    let m = try { Kv.read("nope") } catch { StoreErr.Missing => -5 }
    let w = Kv.write("k", 9)
    t + v + m + w
  })
}

pub export fn composed_test() -> Int = {
  with_layer(ComposedClock, fn() => Clock.now())
}
`,
      );
      const b = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", out]);
      check(b.status === 0, `§3 build failed: ${b.stdout}\n${b.stderr}`);
      // Sync capability modules MUST have 0 B async runtime overhead!
      check(!existsSync(join(out, "_taut_async.mjs")), `§3 sync cap module must NOT emit _taut_async.mjs`);

      const mod = await import(pathToFileURL(join(out, "App.CapOps.mjs")).href);
      const cases: Array<[string, number]> = [
        ["swap_a", 207],
        ["swap_b", 1007],
        ["nested_restore", 700],
        ["cross_mod_no_collision", 333],
        ["merged_test", 182],
        ["composed_test", 1023],
      ];
      for (const [fnName, expected] of cases) {
        const jsR = mod[fnName]();
        check(jsR.ok && jsR.value === expected, `JS ${fnName} expected ${expected}, got ${JSON.stringify(jsR)}`);
        const ir = runBin(bin, ["run", proj, "--fn", `App.CapOps.${fnName}`, "--args", "[]", "--json"]);
        check(ir.status === 0, `interp ${fnName} failed: ${ir.stdout}\n${ir.stderr}`);
        const ij = JSON.parse(ir.stdout.trim()) as { status: string; value?: { v?: string } };
        check(ij.status === "ok" && ij.value?.v === String(expected), `interp ${fnName} expected ${expected}, got ${JSON.stringify(ij)}`);
      }
      console.log(`  [§3] Cap ops, layer swap, nesting, qualified keys, Layer.merge/compose, 0B sync & interp parity (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. Scoped Layers, Scope.on_exit Cleanup, & Fallible with_layer (Prod == Sim + Interp)
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p6a_scoped_");
      const outProd = join(proj, "out_prod");
      const rtFlag4 = engine.toLowerCase();
      writeProjFile(
        proj,
        "src/App/Scoped.tt",
        `module App.Scoped
level L1
realm server
import Core.Array

pub error DbErr =
  | InitFailed
  | QueryFailed

pub cap Db in realm server {
  pub fn query(n: Int) -> Int fails DbErr
}

pub layer LiveDb(scope: Scope(r))
  provides { Db }
  uses { Async, Write, Host }
  fails DbErr
= {
  let closed = Ref.new(0)
  Scope.on_exit(scope, fn() => Ref.set(closed, 1))
  provide {
    Db: {
      query: fn(n: Int) => if n < 0 { fail DbErr.QueryFailed } else { n * 2 + Ref.get(closed) },
    },
  }
}

pub layer FailingDb(scope: Scope(r))
  provides { Db }
  uses { Async, Write, Host }
  fails DbErr
= {
  fail DbErr.InitFailed
}

pub layer SyncScopedDb(scope: Scope(r))
  provides { Db }
  fails DbErr
= {
  let state = Ref.new(10)
  Scope.on_exit(scope, fn() => Ref.set(state, 99))
  provide {
    Db: {
      query: fn(n: Int) => Ref.get(state) + n,
    },
  }
}

pub layer SyncFailingDb(scope: Scope(r))
  provides { Db }
  fails DbErr
= {
  fail DbErr.InitFailed
}

pub export fn scoped_ok() -> Int uses { Async, Write, Host } fails DbErr = {
  with_scope(fn(s) => {
    with_layer(s, LiveDb, fn() => Db.query(21)?)?
  }).await
}

pub export fn scoped_cleanup_on_ok_and_fail() -> Array(Int) uses { Async, Write, Host } = {
  let log = Ref.new([0])
  let _ = with_scope(fn(s) => {
    Scope.on_exit(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: 1)))
    try {
      with_layer(s, LiveDb, fn() => {
        Scope.on_exit(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: 2)))
        Db.query(5)?
      })?
    } catch {
      DbErr.InitFailed => -1,
      DbErr.QueryFailed => -2,
    }
  }).await
  let _ = with_scope(fn(s) => {
    Scope.on_exit(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: 3)))
    try {
      with_layer(s, LiveDb, fn() => {
        Scope.on_exit(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: 4)))
        Db.query(-1)?
      })?
    } catch {
      DbErr.InitFailed => -1,
      DbErr.QueryFailed => -2,
    }
  }).await
  Ref.get(log)
}

pub export fn fallible_layer_try_catch() -> Int uses { Async, Write, Host } = {
  with_scope(fn(s) => {
    let outer_val = try {
      with_layer(s, LiveDb, fn() => {
        let inner = try {
          with_layer(s, FailingDb, fn() => 999)?
        } catch {
          DbErr.InitFailed => 100,
          DbErr.QueryFailed => 200,
        }
        -- Outer _ctx.caps must remain intact after inner FailingDb failed!
        let after = Db.query(5)?
        inner + after
      })?
    } catch {
      DbErr.InitFailed => -1,
      DbErr.QueryFailed => -2,
    }
    outer_val
  }).await
}

pub export fn fallible_layer_prop() -> Int uses { Async, Write, Host } fails DbErr = {
  with_scope(fn(s) => {
    with_layer(s, FailingDb, fn() => 999)?
  }).await
}

pub export fn sync_with_scoped_layer_ok() -> Int fails DbErr = {
  with_scoped_layer(SyncScopedDb, fn() => Db.query(5)?)?
}

pub export fn sync_with_scoped_layer_fail() -> Int = {
  try {
    with_scoped_layer(SyncFailingDb, fn() => 999)?
  } catch {
    DbErr.InitFailed => 77,
    DbErr.QueryFailed => 88,
  }
}

simulate "sim_scoped_and_fallible_layer_parity" uses { Async, Write, Host } = {
  let okv = try { scoped_ok().await } catch { DbErr.InitFailed => -1, DbErr.QueryFailed => -2 }
  Assert.that(okv == 42, "sim scoped_ok must be 42")
  let log = scoped_cleanup_on_ok_and_fail().await
  Assert.that(Array.len(log) == 5, "sim scoped_cleanup len must be 5")
  let tc = fallible_layer_try_catch().await
  Assert.that(tc == 110, "sim fallible_layer_try_catch must be 110")
  let pf = try { fallible_layer_prop().await } catch { DbErr.InitFailed => 55, DbErr.QueryFailed => 66 }
  Assert.that(pf == 55, "sim fallible_layer_prop must catch InitFailed")
  true
}
`,
      );
      const bp = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", outProd]);
      check(bp.status === 0, `§4 prod build failed: ${bp.stdout}\n${bp.stderr}`);
      const simRun4 = runBin(bin, ["test", "--sim", "--runtime", rtFlag4, "--no-cache", proj]);
      check(simRun4.status === 0, `§4 tautc test --sim failed: ${simRun4.stdout}\n${simRun4.stderr}`);

      const modProd = await import(pathToFileURL(join(outProd, "App.Scoped.mjs")).href);

      const r1 = await modProd.scoped_ok();
      check(r1.ok && r1.value === 42, `Prod scoped_ok expected 42, got ${JSON.stringify(r1)}`);

      const r2 = await modProd.scoped_cleanup_on_ok_and_fail();
      check(r2.ok && JSON.stringify(r2.value) === "[0,2,1,4,3]", `Prod scoped_cleanup expected [0,2,1,4,3], got ${JSON.stringify(r2)}`);

      const r3 = await modProd.fallible_layer_try_catch();
      check(r3.ok && r3.value === 110, `Prod fallible_layer_try_catch expected 110, got ${JSON.stringify(r3)}`);

      const r4 = await modProd.fallible_layer_prop();
      check(!r4.ok && r4.error?.kind === "App.Scoped.DbErr.InitFailed", `Prod fallible_layer_prop expected InitFailed, got ${JSON.stringify(r4)}`);

      const r5 = modProd.sync_with_scoped_layer_ok();
      check(r5.ok && r5.value === 15, `Prod sync_with_scoped_layer_ok expected 15, got ${JSON.stringify(r5)}`);

      const r6 = modProd.sync_with_scoped_layer_fail();
      check(r6.ok && r6.value === 77, `Prod sync_with_scoped_layer_fail expected 77, got ${JSON.stringify(r6)}`);

      // Interp parity for sync with_scoped_layer!
      const ir5 = runBin(bin, ["run", proj, "--fn", "App.Scoped.sync_with_scoped_layer_ok", "--args", "[]", "--json"]);
      check(ir5.status === 0 && JSON.parse(ir5.stdout.trim()).value?.v === "15", `interp sync_with_scoped_layer_ok failed: ${ir5.stdout}`);
      const ir6 = runBin(bin, ["run", proj, "--fn", "App.Scoped.sync_with_scoped_layer_fail", "--args", "[]", "--json"]);
      check(ir6.status === 0 && JSON.parse(ir6.stdout.trim()).value?.v === "77", `interp sync_with_scoped_layer_fail failed: ${ir6.stdout}`);

      // Pure sync `with_scoped_layer` + `Scope.on_exit` Defect escalation, `.suppressed`, and 0 B async runtime!
      const syncDefProj = mkTmp("taut_p6a_sync_on_exit_");
      const syncDefOut = join(syncDefProj, "out");
      writeProjFile(
        syncDefProj,
        "src/App/SyncOnExit.tt",
        `module App.SyncOnExit
level L1
realm server

pub cap Res in realm server {
  pub fn get() -> Int
}

pub layer BadClose(scope: Scope(r))
  provides { Res }
  uses {}
= {
  Scope.on_exit(scope, fn() => {
    Assert.that(false, "sync_on_exit_second")
    ()
  })
  Scope.on_exit(scope, fn() => {
    Assert.that(false, "sync_on_exit_first")
    ()
  })
  provide {
    Res: {
      get: fn() => 42,
    },
  }
}

pub export fn escalate_on_ok() -> Int uses {} = {
  with_scoped_layer(BadClose, fn() => Res.get())
}

pub export fn preserve_primary_defect() -> Int uses {} = {
  with_scoped_layer(BadClose, fn() => {
    Assert.that(false, "primary_body_defect")
    Res.get()
  })
}
`,
      );
      const bSyncDef = runBin(bin, ["build", "--js", "--no-cache", syncDefProj, "--out", syncDefOut]);
      check(bSyncDef.status === 0, `§4 sync on_exit build failed: ${bSyncDef.stdout}\n${bSyncDef.stderr}`);
      check(!existsSync(join(syncDefOut, "_taut_async.mjs")), "§4 pure sync scoped layer must NOT emit _taut_async.mjs (0 B async runtime)");
      const syncMod = await import(pathToFileURL(join(syncDefOut, "App.SyncOnExit.mjs")).href);
      let okEscErr: any = null;
      try {
        syncMod.escalate_on_ok();
      } catch (e) {
        okEscErr = e;
      }
      check(
        okEscErr instanceof Error &&
          okEscErr.message.includes("sync_on_exit_first") &&
          Array.isArray(okEscErr.suppressed) &&
          okEscErr.suppressed.length === 1 &&
          String(okEscErr.suppressed[0]?.message).includes("sync_on_exit_second"),
        `§4 sync on_exit defect on Ok must escalate synchronously with .suppressed: err=${okEscErr?.message} sup=${JSON.stringify(okEscErr?.suppressed?.map((x: any) => x?.message))}`,
      );
      let primDefErr: any = null;
      try {
        syncMod.preserve_primary_defect();
      } catch (e) {
        primDefErr = e;
      }
      check(
        primDefErr instanceof Error &&
          primDefErr.message.includes("primary_body_defect") &&
          Array.isArray(primDefErr.suppressed) &&
          primDefErr.suppressed.length === 2 &&
          String(primDefErr.suppressed[0]?.message).includes("sync_on_exit_first") &&
          String(primDefErr.suppressed[1]?.message).includes("sync_on_exit_second"),
        `§4 sync on_exit defect on primary Defect must preserve primary with .suppressed: err=${primDefErr?.message} sup=${JSON.stringify(primDefErr?.suppressed?.map((x: any) => x?.message))}`,
      );

      console.log(`  [§4] Scoped layers, Scope.on_exit cleanup, fallible with_layer Prod==Sim & interp (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §5. Compile-Time Negatives (RegionEscape, Host, CapOpEffectMismatch, etc.)
    // -------------------------------------------------------------------------
    {
      const negatives: Array<[string, string, string]> = [
        [
          "RegionEscape via Scope.spawn(outer_s, fn() => Db.query().await)",
          `module Neg.SpawnEsc
level L1
realm server
pub cap Db in realm server {
  pub fn query() -> Int uses { Async }
}
pub layer LiveDb(scope: Scope(r)) provides { Db } uses { Async, Host } = provide {
  Db: {
    query: fn() => Scope.step_read("q", fn() => 1).await,
  },
}
pub fn bad() -> Int uses { Async, Host } = {
  with_scope(fn(outer_s) => {
    with_scope(fn(inner_s) => {
      with_layer(inner_s, LiveDb, fn() => {
        let t = Scope.spawn(outer_s, fn() => Db.query().await)
        t.await
      })
    }).await
  }).await
}
`,
          "RegionEscape",
        ],
        [
          "RegionEscape via Scope.on_exit(outer_s, fn() => Db.query())",
          `module Neg.OnExitEsc
level L1
realm server
pub cap Db in realm server {
  pub fn query() -> Int
}
pub layer LiveDb(scope: Scope(r)) provides { Db } = provide {
  Db: {
    query: fn() => 42,
  },
}
pub fn bad() -> Int uses { Async } = {
  with_scope(fn(outer_s) => {
    with_scoped_layer(LiveDb, fn() => {
      Scope.on_exit(outer_s, fn() => {
        let _ = Db.query()
        ()
      })
      1
    })
  }).await
}
`,
          "RegionEscape",
        ],
        [
          "RegionEscape via returning fn() => Db.query() from with_scoped_layer",
          `module Neg.RetEsc
level L1
realm server
pub cap Db in realm server {
  pub fn query() -> Int
}
pub layer LiveDb(scope: Scope(r)) provides { Db } = provide {
  Db: {
    query: fn() => 42,
  },
}
pub fn bad() -> fn() -> Int uses { Db } = {
  with_scoped_layer(LiveDb, fn() => fn() => Db.query())
}
`,
          "RegionEscape",
        ],
        [
          "RegionEscape via returning fn() => Db.query() from with_scope + with_layer",
          `module Neg.RetScopeEsc
level L1
realm server
pub cap Db in realm server {
  pub fn query() -> Int
}
pub layer LiveDb(scope: Scope(r)) provides { Db } = provide {
  Db: {
    query: fn() => 42,
  },
}
pub fn bad() -> (fn() -> Int uses { Db }) uses { Async } = {
  with_scope(fn(s) => with_layer(s, LiveDb, fn() => fn() => Db.query())).await
}
`,
          "RegionEscape",
        ],
        [
          "RegionEscape via storing fn() => Db.query() in outer Ref",
          `module Neg.RefEsc
level L1
realm server
pub cap Db in realm server {
  pub fn query() -> Int
}
pub layer LiveDb(scope: Scope(r)) provides { Db } = provide {
  Db: {
    query: fn() => 42,
  },
}
pub fn bad() -> Int = {
  let cell: Ref(fn() -> Int uses { Db }) = Ref.new(fn() => 0)
  let _ = with_scoped_layer(LiveDb, fn() => {
    Ref.set(cell, fn() => Db.query())
    1
  })
  0
}
`,
          "RegionEscape",
        ],
        [
          "RegionEscape via make_reader() returning fn() -> Int uses { Db }",
          `module Neg.MakeReaderEsc
level L1
realm server
pub cap Db in realm server {
  pub fn query() -> Int
}
pub layer LiveDb(scope: Scope(r)) provides { Db } = provide {
  Db: {
    query: fn() => 42,
  },
}
fn make_reader() -> fn() -> Int uses { Db } = fn() => Db.query()
pub fn bad() -> fn() -> Int uses { Db } = {
  with_scoped_layer(LiveDb, fn() => make_reader())
}
`,
          "RegionEscape",
        ],
        [
          "Host purity bypass: with_layer(LiveClock, ...) claiming uses {}",
          `module Neg.HostPurity
level L1
realm server
pub cap Clock in realm client | server {
  pub fn now() -> Int
}
pub layer LiveClock provides { Clock } uses { Host } = provide {
  Clock: {
    now: fn() => 1,
  },
}
pub fn bad() -> Int uses {} = with_layer(LiveClock, fn() => Clock.now())
`,
          "UnhandledEffect",
        ],
        [
          "CannotProvideHostEffect: layer provides { Host }",
          `module Neg.ProvideHost
level L1
realm server
pub layer FakeHost provides { Host } = provide {
  Host: 1,
}
`,
          "CannotProvideHostEffect",
        ],
        [
          "Host forbidden in realm shared",
          `module Neg.HostShared
level L1
realm shared
pub fn bad() -> Int uses { Host } = 1
`,
          "CapabilityRealmViolation",
        ],
        [
          "CapOpEffectMismatch: hiding Write inside read-only CapOpDecl",
          `module Neg.HideWrite
level L1
realm server
pub cap Store in realm server {
  pub fn read() -> Int
}
fn mutate() -> Int uses { Write } = 1
pub layer BadStore provides { Store } uses { Write } = provide {
  Store: {
    read: fn() => mutate(),
  },
}
`,
          "CapOpEffectMismatch",
        ],
        [
          "CapOpEffectMismatch: passing named Write fn to read-only CapOpDecl",
          `module Neg.HideWriteRef
level L1
realm server
pub cap Store in realm server {
  pub fn read() -> Int
}
fn mutate() -> Int uses { Write } = 1
pub layer BadStore provides { Store } uses { Write } = provide {
  Store: {
    read: mutate,
  },
}
`,
          "CapOpEffectMismatch",
        ],
        [
          "CapOpEffectMismatch: introducing undeclared failure in CapOpDecl",
          `module Neg.HideFail
level L1
realm server
pub error E = | Boom
pub cap Store in realm server {
  pub fn read() -> Int
}
pub layer BadStore provides { Store } fails E = provide {
  Store: {
    read: fn() => fail E.Boom,
  },
}
`,
          "CapOpEffectMismatch",
        ],
        [
          "DuplicateLayerProvider in Layer.merge",
          `module Neg.DupMerge
level L1
realm server
pub cap Clock in realm server {
  pub fn now() -> Int
}
pub layer C1 provides { Clock } = provide { Clock: { now: fn() => 1 } }
pub layer C2 provides { Clock } = provide { Clock: { now: fn() => 2 } }
pub layer Bad provides { Clock } = Layer.merge(C1, C2)
`,
          "DuplicateLayerProvider",
        ],
        [
          "CyclicLayer via Layer.merge",
          `module Neg.CycMerge
level L1
realm server
pub cap A in realm server
pub cap B in realm server
pub layer LA provides { A } = Layer.merge(LB, LB)
pub layer LB provides { B } = LA
`,
          "CyclicLayer",
        ],
        [
          "GenericCapOpForbidden on cap op",
          `module Neg.GenCapOp
level L1
realm server
pub cap Box in realm server {
  pub fn id(x: a) -> a
}
`,
          "GenericCapOpForbidden",
        ],
        [
          "MissingScopeForLayer on 2-arg with_layer with scoped layer",
          `module Neg.NoScope
level L1
realm server
pub cap Db in realm server {
  pub fn query() -> Int
}
pub layer LiveDb(scope: Scope(r)) provides { Db } = provide {
  Db: {
    query: fn() => 1,
  },
}
pub fn bad() -> Int = with_layer(LiveDb, fn() => Db.query())
`,
          "MissingScopeForLayer",
        ],
        [
          "ProvideOutsideLayer in regular function",
          `module Neg.ProvOut
level L1
realm server
pub cap Db in realm server
pub fn bad() -> Int = {
  let _ = provide { Db: 1 }
  0
}
`,
          "ProvideOutsideLayer",
        ],
        [
          "C2: RegionEscape via nominal struct Box { f: fn() -> Text uses { Db } } returned from with_scoped_layer",
          `module Neg.C2BoxRet
level L1
realm server
pub cap Db in realm server {
  pub fn query() -> Text
}
pub layer LiveDb(scope: Scope(r)) provides { Db } = provide {
  Db: {
    query: fn() => "ok",
  },
}
pub struct Box {
  f: fn() -> Text uses { Db },
}
fn mk() -> Box uses { Db } = Box { f: fn() => Db.query() }
pub fn bad() -> Box = {
  with_scoped_layer(LiveDb, fn() => mk())
}
`,
          "RegionEscape",
        ],
        [
          "C2: RegionEscape via ADT payload Hold { f: fn() -> Text uses { Db } } returned from with_scoped_layer",
          `module Neg.C2AdtRet
level L1
realm server
pub cap Db in realm server {
  pub fn query() -> Text
}
pub layer LiveDb(scope: Scope(r)) provides { Db } = provide {
  Db: {
    query: fn() => "ok",
  },
}
pub type Holder =
  | Hold { f: fn() -> Text uses { Db } }
  | Empty
fn mk() -> Holder uses { Db } = Holder.Hold { f: fn() => Db.query() }
pub fn bad() -> Holder = {
  with_scoped_layer(LiveDb, fn() => mk())
}
`,
          "RegionEscape",
        ],
        [
          "C2: RegionEscape via opaque wrapping Box returned from with_scoped_layer",
          `module Neg.C2OpaqueRet
level L1
realm server
pub cap Db in realm server {
  pub fn query() -> Text
}
pub layer LiveDb(scope: Scope(r)) provides { Db } = provide {
  Db: {
    query: fn() => "ok",
  },
}
pub struct Box {
  f: fn() -> Text uses { Db },
}
opaque type OBox = Box
fn mk() -> OBox uses { Db } = OBox(Box { f: fn() => Db.query() })
pub fn bad() -> OBox = {
  with_scoped_layer(LiveDb, fn() => mk())
}
`,
          "RegionEscape",
        ],
        [
          "C2: RegionEscape via Ref.set(outer, mk()) with nominal Box",
          `module Neg.C2RefSet
level L1
realm server
pub cap Db in realm server {
  pub fn query() -> Text
}
pub layer LiveDb(scope: Scope(r)) provides { Db } = provide {
  Db: {
    query: fn() => "ok",
  },
}
pub struct Box {
  f: fn() -> Text uses { Db },
}
fn mk() -> Box uses { Db } = Box { f: fn() => Db.query() }
pub fn bad() -> Int = {
  let outer: Ref(Box) = Ref.new(Box { f: fn() => "init" })
  let _ = with_scoped_layer(LiveDb, fn() => {
    Ref.set(outer, mk())
    1
  })
  0
}
`,
          "RegionEscape",
        ],
        [
          "C2: RegionEscape via Scope.spawn capturing local Box = mk()",
          `module Neg.C2SpawnBox
level L1
realm server
pub cap Db in realm server {
  pub fn query() -> Text
}
pub layer LiveDb(scope: Scope(r)) provides { Db } = provide {
  Db: {
    query: fn() => "ok",
  },
}
pub struct Box {
  f: fn() -> Text uses { Db },
}
fn mk() -> Box uses { Db } = Box { f: fn() => Db.query() }
pub fn bad() -> Int uses { Async } = {
  with_scope(fn(outer_s) => {
    with_scoped_layer(LiveDb, fn() => {
      let b = mk()
      let t = Scope.spawn(outer_s, fn() => {
        let _ = b
        1
      })
      t.await
    })
  }).await
}
`,
          "RegionEscape",
        ],
        [
          "C3: RegionEscape when cap op returns scope from scoped layer (Mk.sc() -> Scope)",
          `module Neg.C3CapOpScope
level L1
realm server
pub cap Mk in realm server {
  pub fn sc() -> Scope
}
pub layer LiveMk(scope: Scope(r)) provides { Mk } = provide {
  Mk: {
    sc: fn() => scope,
  },
}
pub fn bad() -> Scope = {
  with_scoped_layer(LiveMk, fn() => Mk.sc())
}
`,
          "RegionEscape",
        ],
        [
          "C3: RegionEscape when cap op returns closure capturing scope from scoped layer",
          `module Neg.C3CapOpClosure
level L1
realm server
pub cap Mk in realm server {
  pub fn mk_cb() -> fn() -> Int
}
pub layer LiveMk(scope: Scope(r)) provides { Mk } = provide {
  Mk: {
    mk_cb: fn() => fn() => {
      Scope.on_exit(scope, fn() => ())
      1
    },
  },
}
pub fn bad() -> fn() -> Int = {
  with_scoped_layer(LiveMk, fn() => Mk.mk_cb())
}
`,
          "RegionEscape",
        ],
      ];

      for (const [label, src, wantCode] of negatives) {
        const res = typecheckStdin(bin, src);
        check(
          !res.ok && res.diagnostics.some((d) => d.code === wantCode),
          `§5 negative '${label}' expected ${wantCode}, got ${JSON.stringify(res)}`,
        );
      }

      // C3 positive control: scoped layer op using `scope` internally and returning plain `Int` MUST PASS!
      const c3Pos = typecheckStdin(
        bin,
        `module Pos.C3ScopedInternal
level L1
realm server
pub cap Worker in realm server {
  pub fn run() -> Int uses { Async }
}
pub layer LiveWorker(scope: Scope(r)) provides { Worker } uses { Async } = provide {
  Worker: {
    run: fn() => {
      let t = Scope.spawn(scope, fn() => 42)
      t.await
    },
  },
}
pub fn ok() -> Int uses { Async } = with_scoped_layer(LiveWorker, fn() => Worker.run().await)
`,
      );
      check(c3Pos.ok, `§5 C3 positive control must pass: ${JSON.stringify(c3Pos)}`);

      // C4: Capability forgery by bare-name matching MUST be rejected in with_layer, Layer.compose, and nested with_layer!
      const c4BaseFiles = (projDir: string): void => {
        writeProjFile(
          projDir,
          "src/M/A.tt",
          `module M.A
level L1
realm server
pub cap Store in realm server {
  pub fn get() -> Int
}
pub layer LA provides { Store } = provide {
  Store: {
    get: fn() => 1,
  },
}
`,
        );
        writeProjFile(
          projDir,
          "src/M/B.tt",
          `module M.B
level L1
realm server
pub cap Store in realm server {
  pub fn get() -> Int
}
pub layer LB provides { Store } = provide {
  Store: {
    get: fn() => 2,
  },
}
`,
        );
        writeProjFile(
          projDir,
          "src/M/C.tt",
          `module M.C
level L1
realm server
pub cap Store in realm server {
  pub fn get() -> Int
}
pub cap Other in realm server {
  pub fn val() -> Int
}
pub fn need() -> Int uses { Store } = Store.get()
pub layer LStoreC provides { Store } = provide {
  Store: {
    get: fn() => 3,
  },
}
pub layer LC provides { Other } uses { Store } = {
  let x = Store.get()
  provide {
    Other: {
      val: fn() => x,
    },
  }
}
`,
        );
      };

      // C4.1: Direct with_layer(M.A.LA, fn() => M.C.need()) MUST fail with MissingCapability
      {
        const p = mkTmp("taut_p6a_c4_wl_");
        c4BaseFiles(p);
        writeProjFile(
          p,
          "src/M/Main.tt",
          `module M.Main
level L1
realm server
import M.A
import M.C
pub fn bad() -> Int uses {} = with_layer(M.A.LA, fn() => M.C.need())
`,
        );
        const r = typecheckProj(bin, p);
        check(
          !r.ok && r.diagnostics.some((d) => d.code === "MissingCapability"),
          `§5 C4.1 M.A.LA MUST NOT discharge M.C.Store in with_layer: ${JSON.stringify(r)}`,
        );
      }

      // C4.2: Layer.compose(base: M.A.LA, over: M.C.LC) MUST NOT discharge M.C.Store
      {
        const p = mkTmp("taut_p6a_c4_compose_");
        c4BaseFiles(p);
        writeProjFile(
          p,
          "src/M/Main.tt",
          `module M.Main
level L1
realm server
import M.A
import M.C
pub layer BadComposed provides { M.A.Store, M.C.Other } = Layer.compose(base: M.A.LA, over: M.C.LC)
`,
        );
        const r = typecheckProj(bin, p);
        check(
          !r.ok && r.diagnostics.some((d) => d.code === "MissingCapability"),
          `§5 C4.2 Layer.compose(M.A.LA, M.C.LC) MUST NOT discharge M.C.Store: ${JSON.stringify(r)}`,
        );
      }

      // C4.3: Nested with_layer(M.A.LA, fn() => with_layer(M.B.LB, fn() => M.C.need())) MUST fail with MissingCapability
      {
        const p = mkTmp("taut_p6a_c4_nested_");
        c4BaseFiles(p);
        writeProjFile(
          p,
          "src/M/Main.tt",
          `module M.Main
level L1
realm server
import M.A
import M.B
import M.C
pub fn bad() -> Int uses {} = {
  with_layer(M.A.LA, fn() => {
    with_layer(M.B.LB, fn() => M.C.need())
  })
}
`,
        );
        const r = typecheckProj(bin, p);
        check(
          !r.ok && r.diagnostics.some((d) => d.code === "MissingCapability"),
          `§5 C4.3 nested with_layer(M.A.LA, M.B.LB) MUST NOT discharge M.C.Store: ${JSON.stringify(r)}`,
        );
      }

      // C4.4: First-class function value pass with_layer(M.A.LA, M.C.need) MUST fail
      {
        const p = mkTmp("taut_p6a_c4_fnval_");
        c4BaseFiles(p);
        writeProjFile(
          p,
          "src/M/Main.tt",
          `module M.Main
level L1
realm server
import M.A
import M.C
pub fn bad() -> Int uses {} = with_layer(M.A.LA, M.C.need)
`,
        );
        const r = typecheckProj(bin, p);
        check(!r.ok, `§5 C4.4 with_layer(M.A.LA, M.C.need) MUST fail: ${JSON.stringify(r)}`);
      }

      // C4.5: Layer alias forgery (`pub layer FakeC provides { Store } = M.A.LA` inside M.C) MUST fail
      {
        const p = mkTmp("taut_p6a_c4_alias_");
        c4BaseFiles(p);
        writeProjFile(
          p,
          "src/M/Forge.tt",
          `module M.Forge
level L1
realm server
import M.A
pub cap Store in realm server {
  pub fn get() -> Int
}
pub layer FakeStore provides { Store } = M.A.LA
`,
        );
        const r = typecheckProj(bin, p);
        check(
          !r.ok && r.diagnostics.some((d) => d.code === "MissingLayerBinding"),
          `§5 C4.5 layer alias M.A.LA MUST NOT satisfy local Store: ${JSON.stringify(r)}`,
        );
      }

      // C4.6: Cross-module C2 Box + Fn escape from with_scoped_layer MUST fail with RegionEscape
      {
        const p = mkTmp("taut_p6a_c2_xmod_");
        writeProjFile(
          p,
          "src/M/DbMod.tt",
          `module M.DbMod
level L1
realm server
pub cap Db in realm server {
  pub fn query() -> Text
}
pub layer LiveDb(scope: Scope(r)) provides { Db } = provide {
  Db: {
    query: fn() => "ok",
  },
}
pub struct Box {
  f: fn() -> Text uses { Db },
}
pub fn mk_box() -> Box uses { Db } = Box { f: fn() => Db.query() }
pub fn mk_fn() -> fn() -> Text uses { Db } = fn() => Db.query()
`,
        );
        writeProjFile(
          p,
          "src/M/UseBox.tt",
          `module M.UseBox
level L1
realm server
import M.DbMod
pub fn bad_box() -> M.DbMod.Box = with_scoped_layer(M.DbMod.LiveDb, fn() => M.DbMod.mk_box())
`,
        );
        const r1 = typecheckProj(bin, p);
        check(
          !r1.ok && r1.diagnostics.some((d) => d.code === "RegionEscape"),
          `§5 C2 cross-mod Box escape MUST fail with RegionEscape: ${JSON.stringify(r1)}`,
        );

        const p2 = mkTmp("taut_p6a_c2_xmod_fn_");
        writeProjFile(
          p2,
          "src/M/DbMod.tt",
          readFileSync(join(p, "src/M/DbMod.tt"), "utf8"),
        );
        writeProjFile(
          p2,
          "src/M/UseFn.tt",
          `module M.UseFn
level L1
realm server
import M.DbMod
pub fn bad_fn() -> fn() -> Text uses { M.DbMod.Db } = with_scoped_layer(M.DbMod.LiveDb, fn() => M.DbMod.mk_fn())
`,
        );
        const r2 = typecheckProj(bin, p2);
        check(
          !r2.ok && r2.diagnostics.some((d) => d.code === "RegionEscape"),
          `§5 C2 cross-mod Fn escape MUST fail with RegionEscape: ${JSON.stringify(r2)}`,
        );
      }

      // C4.7: Positive control: matching canonical M.C.LStoreC discharges M.C.Store in with_layer & Layer.compose
      {
        const p = mkTmp("taut_p6a_c4_ok_");
        c4BaseFiles(p);
        writeProjFile(
          p,
          "src/M/Main.tt",
          `module M.Main
level L1
realm server
import M.A
import M.C
pub layer GoodComposed provides { M.C.Store, M.C.Other } = Layer.compose(base: M.C.LStoreC, over: M.C.LC)
pub fn ok() -> Int uses {} = with_layer(GoodComposed, fn() => M.C.need() + M.C.Other.val())
`,
        );
        const r = typecheckProj(bin, p);
        check(r.ok, `§5 C4.7 matching canonical layer must pass: ${JSON.stringify(r)}`);
      }

      console.log(`  [§5] ${negatives.length} compile-time negative soundness tests + C3/C4 matrix (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §6. Lockfile (`taut.contracts.lock`) & `taut audit --diff` Coverage
    // -------------------------------------------------------------------------
    {
      const baseProj = mkTmp("taut_p6a_lock_base_");
      writeProjFile(
        baseProj,
        "src/App/Svc.tt",
        `module App.Svc
level L3
realm server

pub cap Clock in realm server {
  pub fn now() -> Int
}

fn helper_time() -> Int = 100

pub layer TestClock provides { Clock } = provide {
  Clock: {
    now: fn() => helper_time(),
  },
}

pub fn pure_add(x: Int) -> Int
  requires x >= 0
  requires x < 1000
  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }
= x + 1
`,
      );
      const lockPath = join(baseProj, "taut.contracts.lock");
      const lkGen = runBin(bin, ["lock", baseProj, "--out", lockPath]);
      check(lkGen.status === 0, `§6 tautc lock failed: ${lkGen.stdout}\n${lkGen.stderr}`);
      const lkJson = JSON.parse(readFileSync(lockPath, "utf8")) as {
        std_sha256?: string;
        modules: Record<string, { caps?: Array<{ name: string; realmMask: number; ops: unknown[] }>; layers?: Array<{ name: string; bodyHash: string; uses: string[] }> }>;
      };
      const specRes = runBin(bin, ["spec", "--json"]);
      const specSha = (JSON.parse(specRes.stdout.trim()) as { std_sha256: string }).std_sha256;
      check(
        typeof lkJson.std_sha256 === "string" && lkJson.std_sha256.length === 64 && lkJson.std_sha256 === specSha,
        `§6 M1 lockfile must pin std_sha256 (${specSha}), got ${JSON.stringify(lkJson.std_sha256)}`,
      );
      const mLock = lkJson.modules["App.Svc"];
      check(mLock?.caps?.length === 1 && mLock.caps[0].name === "Clock" && mLock.caps[0].realmMask === 4 && mLock.caps[0].ops.length === 1,
        `§6 lockfile missing cap metadata: ${JSON.stringify(mLock)}`);
      check(mLock?.layers?.length === 1 && mLock.layers[0].name === "TestClock" && mLock.layers[0].bodyHash.length === 64,
        `§6 lockfile missing layer metadata: ${JSON.stringify(mLock)}`);

      // `tautc lock --check` round-trip succeeds!
      const lkChk = runBin(bin, ["lock", "--check", baseProj, "--out", lockPath]);
      check(lkChk.status === 0, `§6 tautc lock --check failed: ${lkChk.stdout}\n${lkChk.stderr}`);

      // M1: Tampering `std_sha256` in `taut.contracts.lock` MUST fail `tautc lock --check`!
      const tamperedLockPath = join(baseProj, "taut.contracts.tampered.lock");
      writeFileSync(
        tamperedLockPath,
        readFileSync(lockPath, "utf8").replace(specSha, "0".repeat(64)),
        "utf8",
      );
      const lkTamper = runBin(bin, ["lock", "--check", baseProj, "--out", tamperedLockPath]);
      check(lkTamper.status !== 0, `§6 M1 tampered std_sha256 lockfile MUST fail lock --check: ${lkTamper.stdout}`);

      // Diff 1: Identical project -> AUTO-APPROVED
      const sameProj = mkTmp("taut_p6a_lock_same_");
      writeProjFile(sameProj, "src/App/Svc.tt", readFileSync(join(baseProj, "src/App/Svc.tt"), "utf8"));
      const dSame = runBin(bin, ["audit", "--diff", baseProj, "--z3", "--json", sameProj]);
      check(dSame.status === 0 && JSON.parse(dSame.stdout.trim()).verdict === "AUTO-APPROVED",
        `§6 identical diff expected AUTO-APPROVED, got status=${dSame.status} out=${dSame.stdout} err=${dSame.stderr}`);

      // Diff 2: Widening pub layer `uses` (`uses {}` -> `uses { Host }`) -> BLOCKED (UsesWidened + LayerChanged)
      const usesProj = mkTmp("taut_p6a_lock_uses_");
      writeProjFile(
        usesProj,
        "src/App/Svc.tt",
        readFileSync(join(baseProj, "src/App/Svc.tt"), "utf8").replace(
          "pub layer TestClock provides { Clock } =",
          "pub layer TestClock provides { Clock } uses { Host } =",
        ),
      );
      const dUses = runBin(bin, ["audit", "--diff", baseProj, "--z3", "--json", usesProj]);
      const dUsesJ = JSON.parse(dUses.stdout.trim()) as { verdict: string; functions: Array<{ fnName: string; blockReasons: string[] }> };
      check(
        dUses.status !== 0 &&
          dUsesJ.verdict === "BLOCKED" &&
          dUsesJ.functions.some((f) => f.fnName === "layer:TestClock" && f.blockReasons.includes("UsesWidened") && f.blockReasons.includes("LayerChanged")),
        `§6 layer uses widening must be BLOCKED (UsesWidened+LayerChanged), got ${dUses.stdout}`,
      );

      // Diff 3: Swapping private helper body called by `pub layer` -> BLOCKED (LayerChanged + TrustIncreased)
      const bodyProj = mkTmp("taut_p6a_lock_body_");
      writeProjFile(
        bodyProj,
        "src/App/Svc.tt",
        readFileSync(join(baseProj, "src/App/Svc.tt"), "utf8").replace(
          "fn helper_time() -> Int = 100",
          "fn helper_time() -> Int = 999",
        ),
      );
      const dBody = runBin(bin, ["audit", "--diff", baseProj, "--z3", "--json", bodyProj]);
      const dBodyJ = JSON.parse(dBody.stdout.trim()) as { verdict: string; functions: Array<{ fnName: string; blockReasons: string[] }> };
      check(
        dBody.status !== 0 &&
          dBodyJ.verdict === "BLOCKED" &&
          dBodyJ.functions.some((f) => f.fnName === "layer:TestClock" && f.blockReasons.includes("LayerChanged") && f.blockReasons.includes("TrustIncreased")),
        `§6 layer transitive body swap must be BLOCKED (LayerChanged+TrustIncreased), got ${dBody.stdout}`,
      );

      // Diff 4: Widening `pub cap` realm (`server` -> `client | server`) -> BLOCKED (RealmWidened)
      const capRealmProj = mkTmp("taut_p6a_lock_caprealm_");
      writeProjFile(
        capRealmProj,
        "src/App/Svc.tt",
        readFileSync(join(baseProj, "src/App/Svc.tt"), "utf8").replace(
          "pub cap Clock in realm server {",
          "pub cap Clock in realm client | server {",
        ),
      );
      const dCap = runBin(bin, ["audit", "--diff", baseProj, "--z3", "--json", capRealmProj]);
      const dCapJ = JSON.parse(dCap.stdout.trim()) as { verdict: string; functions: Array<{ fnName: string; blockReasons: string[] }> };
      check(
        dCap.status !== 0 &&
          dCapJ.verdict === "BLOCKED" &&
          dCapJ.functions.some((f) => f.fnName === "cap:Clock" && f.blockReasons.includes("RealmWidened")),
        `§6 cap realm widening must be BLOCKED (RealmWidened), got ${dCap.stdout}`,
      );

      console.log(`  [§6] Lockfile & audit --diff coverage for pub cap & pub layer (${engine}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }

  console.log(`\nPhase 6A Caps & Layers (${engine}): ${passed}/${passed + failed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
