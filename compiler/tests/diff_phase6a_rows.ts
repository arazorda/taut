/**
 * Taut Phase 6A Wave 2A — Rank-1 Effect Rows, `sync` Kinding, Call-Site `_ctx` ABI,
 * Eta-Adapters, 3-Bit Row Specialization, ANF `@transparent` Inlining & Lockfile Row-Graph
 * Verification Suite (`diff_phase6a_rows.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_phase6a_rows.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6a_rows.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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

function interpEvalFn(bin: string, projDir: string, modName: string, fnName: string): { ok: boolean; value?: unknown; raw: string } {
  const r = runBin(bin, ["__diff-eval", projDir, "--fn", `${modName}.${fnName}`, "--args", "[]"]);
  if (r.status !== 0) return { ok: false, raw: `${r.stdout}\n${r.stderr}` };
  try {
    const parsed = JSON.parse(r.stdout.trim()) as { status?: string; kind?: string; value?: unknown };
    let val = parsed.value;
    if (val !== null && typeof val === "object" && (val as { k?: string; v?: string }).k === "Int") {
      val = Number((val as { v: string }).v);
    }
    return { ok: parsed.status === "ok" || parsed.kind === "ok", value: val, raw: r.stdout.trim() };
  } catch {
    return { ok: false, raw: r.stdout.trim() };
  }
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`=== Phase 6A Wave 2A Effect Rows, Callback ABI & ANF @transparent Suite (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  try {
    // -------------------------------------------------------------------------
    // §1. 3-Bit Row Specialization (`map_opt`), Zero-Cost Pure `$r000`, JS == interp
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p6a_rows_spec_");
      const outDir = join(proj, "out");
      const src = `module App.RowSpec
level L1
realm server

pub type Opt(a) =
  | None
  | Some(a)

pub error Boom = | Bad

pub cap Clock in realm server {
  pub fn now() -> Int
}

pub layer FixedClock provides { Clock } = provide {
  Clock: {
    now: fn() => 1000,
  },
}

pub fn map_opt(o: Opt(a), f: fn(a) -> b uses sync e fails x) -> Opt(b) uses sync e fails x =
  match o {
    None => None,
    Some(v) => Some(f(v)?),
  }

pub fn wrap_map(o: Opt(a), f: fn(a) -> b uses sync e fails x) -> Opt(b) uses sync e fails x =
  map_opt(o: o, f: f)?

pub fn pure_call() -> Int =
  match map_opt(o: Some(10), f: fn(x) => x + 5) {
    None => 0,
    Some(v) => v,
  }

pub fn transitive_pure_call() -> Int =
  match wrap_map(o: Some(10), f: fn(x) => x + 7) {
    None => 0,
    Some(v) => v,
  }

pub fn transitive_caps_call() -> Int =
  with_layer(
    FixedClock,
    fn() => match wrap_map(o: Some(12), f: fn(x) => Clock.now() + x) {
      None => 0,
      Some(v) => v,
    },
  )

pub fn write_only(x: Int) -> Int uses { Write } = x + 3

pub fn erased_marker_call() -> Int uses { Write } =
  match map_opt(o: Some(10), f: write_only) {
    None => 0,
    Some(v) => v,
  }

pub fn caps_call() -> Int =
  with_layer(
    FixedClock,
    fn() => match map_opt(o: Some(10), f: fn(x) => Clock.now() + x) {
      None => 0,
      Some(v) => v,
    },
  )

pub fn fallible_ok() -> Int =
  try {
    match map_opt(o: Some(5), f: fn(x) => if x == 0 { fail Bad } else { x + 1 })? {
      None => 0,
      Some(v) => v,
    }
  } catch {
    Bad => -1,
  }

pub fn fallible_err() -> Int =
  try {
    match map_opt(o: Some(0), f: fn(x) => if x == 0 { fail Bad } else { x + 1 })? {
      None => 0,
      Some(v) => v,
    }
  } catch {
    Bad => -1,
  }

pub fn caps_fallible_ok() -> Int =
  with_layer(
    FixedClock,
    fn() => try {
      match map_opt(o: Some(23), f: fn(x) => if Clock.now() > 0 { Clock.now() + x } else { fail Bad })? {
        None => 0,
        Some(v) => v,
      }
    } catch {
      Bad => -9,
    },
  )
`;
      writeProjFile(proj, "src/App/RowSpec.tt", src);

      const b = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", outDir]);
      check(b.status === 0, `§1 build --js failed: ${b.stderr} ${b.stdout}`);
      if (b.status === 0) {
        const modPath = join(outDir, "_internal/App.RowSpec.mjs");
        const jsSrc = readFileSync(modPath, "utf8");
        // Verify 3-bit specializations emitted on demand & pure `$r000` has ZERO `_ctx`, ZERO `async`, ZERO `_fail`!
        const m000 = jsSrc.match(/export function _fn\$App_DRowSpec\$map_opt\$r000\$raw\(([^)]*)\)\s*\{([\s\S]*?)\n\}/);
        check(m000 !== null, `§1 expected pure $r000 specialization in emitted JS`);
        if (m000) {
          check(!m000[1].includes("_ctx"), `§1 pure $r000 must NOT take _ctx (got params: ${m000[1]})`);
          check(!m000[2].includes("_fail"), `§1 pure $r000 must NOT emit _fail checks (0 B overhead)`);
          check(!m000[2].includes("await"), `§1 pure $r000 must NOT contain await`);
        }
        const m010 = jsSrc.match(/export function _fn\$App_DRowSpec\$map_opt\$r010\$raw\(([^)]*)\)/);
        check(m010 !== null && m010[1].startsWith("_ctx,"), `§1 sync-caps $r010 must be sync function taking _ctx`);
        const m001 = jsSrc.match(/export function _fn\$App_DRowSpec\$map_opt\$r001\$raw\(([^)]*)\)/);
        check(m001 !== null && !m001[1].includes("_ctx"), `§1 sync-fallible $r001 must NOT take _ctx`);
        const m011 = jsSrc.match(/export function _fn\$App_DRowSpec\$map_opt\$r011\$raw\(([^)]*)\)/);
        check(m011 !== null && m011[1].startsWith("_ctx,"), `§1 sync-caps-fallible $r011 must take _ctx`);

        const mod = await import(pathToFileURL(modPath).href);
        check(mod.pure_call() === 15, `§1 JS pure_call == 15 (got ${mod.pure_call()})`);
        check(mod.transitive_pure_call() === 17, `§1 JS transitive_pure_call == 17 (got ${mod.transitive_pure_call()})`);
        check(mod.transitive_caps_call() === 1012, `§1 JS transitive_caps_call == 1012 (got ${mod.transitive_caps_call()})`);
        check(mod.erased_marker_call() === 13, `§1 JS erased_marker_call (Write erased) == 13 (got ${mod.erased_marker_call()})`);
        check(mod.caps_call() === 1010, `§1 JS caps_call == 1010 (got ${mod.caps_call()})`);
        check(mod.fallible_ok() === 6, `§1 JS fallible_ok == 6 (got ${mod.fallible_ok()})`);
        check(mod.fallible_err() === -1, `§1 JS fallible_err == -1 (got ${mod.fallible_err()})`);
        check(mod.caps_fallible_ok() === 1023, `§1 JS caps_fallible_ok == 1023 (got ${mod.caps_fallible_ok()})`);

        // Interpreter parity
        const iPure = interpEvalFn(bin, proj, "App.RowSpec", "pure_call");
        const iTrPure = interpEvalFn(bin, proj, "App.RowSpec", "transitive_pure_call");
        const iTrCaps = interpEvalFn(bin, proj, "App.RowSpec", "transitive_caps_call");
        const iErased = interpEvalFn(bin, proj, "App.RowSpec", "erased_marker_call");
        const iCaps = interpEvalFn(bin, proj, "App.RowSpec", "caps_call");
        const iFailOk = interpEvalFn(bin, proj, "App.RowSpec", "fallible_ok");
        const iFailErr = interpEvalFn(bin, proj, "App.RowSpec", "fallible_err");
        const iCapsFail = interpEvalFn(bin, proj, "App.RowSpec", "caps_fallible_ok");
        check(iPure.ok && iPure.value === 15, `§1 interp pure_call == 15 (got ${iPure.raw})`);
        check(iTrPure.ok && iTrPure.value === 17, `§1 interp transitive_pure_call == 17 (got ${iTrPure.raw})`);
        check(iTrCaps.ok && iTrCaps.value === 1012, `§1 interp transitive_caps_call == 1012 (got ${iTrCaps.raw})`);
        check(iErased.ok && iErased.value === 13, `§1 interp erased_marker_call == 13 (got ${iErased.raw})`);
        check(iCaps.ok && iCaps.value === 1010, `§1 interp caps_call == 1010 (got ${iCaps.raw})`);
        check(iFailOk.ok && iFailOk.value === 6, `§1 interp fallible_ok == 6 (got ${iFailOk.raw})`);
        check(iFailErr.ok && iFailErr.value === -1, `§1 interp fallible_err == -1 (got ${iFailErr.raw})`);
        check(iCapsFail.ok && iCapsFail.value === 1023, `§1 interp caps_fallible_ok == 1023 (got ${iCapsFail.raw})`);
      }
    }

    // -------------------------------------------------------------------------
    // §2. Multi-Callback Union Solving & Eta-Adapters (`both(pure, uses_clock)`)
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p6a_rows_both_");
      const outDir = join(proj, "out");
      const src = `module App.Both
level L1
realm server

pub cap Clock in realm server {
  pub fn now() -> Int
}

pub layer FixedClock provides { Clock } = provide {
  Clock: {
    now: fn() => 100,
  },
}

pub fn dbl(v: Int) -> Int = v * 2

pub fn both(
  x: Int,
  f: fn(Int) -> Int uses sync e,
  g: fn(Int) -> Int uses sync e,
) -> Int uses sync e =
  f(x) + g(x)

pub fn test_pure_and_clock() -> Int =
  with_layer(
    FixedClock,
    fn() => both(x: 7, f: fn(a) => a * 2, g: fn(b) => Clock.now() + b),
  )

pub fn test_named_pure_and_clock() -> Int =
  with_layer(
    FixedClock,
    fn() => both(x: 7, f: dbl, g: fn(b) => Clock.now() + b),
  )

pub fn test_clock_and_pure() -> Int =
  with_layer(
    FixedClock,
    fn() => both(x: 7, f: fn(b) => Clock.now() + b, g: fn(a) => a * 3),
  )

pub fn test_both_pure() -> Int =
  both(x: 7, f: fn(a) => a + 1, g: fn(b) => b + 2)
`;
      writeProjFile(proj, "src/App/Both.tt", src);
      const b = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", outDir]);
      check(b.status === 0, `§2 build --js failed: ${b.stderr} ${b.stdout}`);
      if (b.status === 0) {
        const modPath = join(outDir, "_internal/App.Both.mjs");
        const mod = await import(pathToFileURL(modPath).href);
        check(mod.test_pure_and_clock() === 121, `§2 JS pure+clock == 121 (got ${mod.test_pure_and_clock()})`);
        check(mod.test_named_pure_and_clock() === 121, `§2 JS named_pure+clock == 121 (got ${mod.test_named_pure_and_clock()})`);
        check(mod.test_clock_and_pure() === 128, `§2 JS clock+pure == 128 (got ${mod.test_clock_and_pure()})`);
        check(mod.test_both_pure() === 17, `§2 JS both_pure == 17 (got ${mod.test_both_pure()})`);

        const i1 = interpEvalFn(bin, proj, "App.Both", "test_pure_and_clock");
        const i2 = interpEvalFn(bin, proj, "App.Both", "test_named_pure_and_clock");
        const i3 = interpEvalFn(bin, proj, "App.Both", "test_clock_and_pure");
        const i4 = interpEvalFn(bin, proj, "App.Both", "test_both_pure");
        check(i1.ok && i1.value === 121, `§2 interp pure+clock == 121 (got ${i1.raw})`);
        check(i2.ok && i2.value === 121, `§2 interp named_pure+clock == 121 (got ${i2.raw})`);
        check(i3.ok && i3.value === 128, `§2 interp clock+pure == 128 (got ${i3.raw})`);
        check(i4.ok && i4.value === 17, `§2 interp both_pure == 17 (got ${i4.raw})`);
      }
    }

    // -------------------------------------------------------------------------
    // §3. Fixed Outer Effect (`uses { Clock, ..sync e }`) with Pure & Effectful CBs
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p6a_rows_fixed_");
      const outDir = join(proj, "out");
      const src = `module App.FixedOuter
level L1
realm server

pub cap Clock in realm server {
  pub fn now() -> Int
}

pub cap Store in realm server {
  pub fn get() -> Int
}

pub layer FixedClock provides { Clock } = provide {
  Clock: { now: fn() => 100, },
}

pub layer FixedStore provides { Store } = provide {
  Store: { get: fn() => 42, },
}

pub fn run(x: Int, f: fn(Int) -> Int uses sync e) -> Int
  uses { Clock, ..sync e }
= Clock.now() + f(x)

pub fn test_pure_cb() -> Int =
  with_layer(FixedClock, fn() => run(x: 5, f: fn(v) => v * 3))

pub fn test_clock_cb() -> Int =
  with_layer(FixedClock, fn() => run(x: 5, f: fn(v) => Clock.now() + v))

pub fn test_store_cb() -> Int =
  with_layer(
    FixedClock,
    fn() => with_layer(
      FixedStore,
      fn() => run(x: 5, f: fn(v) => Store.get() + v),
    ),
  )
`;
      writeProjFile(proj, "src/App/FixedOuter.tt", src);
      const b = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", outDir]);
      check(b.status === 0, `§3 build --js failed: ${b.stderr} ${b.stdout}`);
      if (b.status === 0) {
        const modPath = join(outDir, "_internal/App.FixedOuter.mjs");
        const mod = await import(pathToFileURL(modPath).href);
        check(mod.test_pure_cb() === 115, `§3 JS run(pure) == 115 (got ${mod.test_pure_cb()})`);
        check(mod.test_clock_cb() === 205, `§3 JS run(clock) == 205 (got ${mod.test_clock_cb()})`);
        check(mod.test_store_cb() === 147, `§3 JS run(store) == 147 (got ${mod.test_store_cb()})`);

        const i1 = interpEvalFn(bin, proj, "App.FixedOuter", "test_pure_cb");
        const i2 = interpEvalFn(bin, proj, "App.FixedOuter", "test_clock_cb");
        const i3 = interpEvalFn(bin, proj, "App.FixedOuter", "test_store_cb");
        check(i1.ok && i1.value === 115, `§3 interp run(pure) == 115 (got ${i1.raw})`);
        check(i2.ok && i2.value === 205, `§3 interp run(clock) == 205 (got ${i2.raw})`);
        check(i3.ok && i3.value === 147, `§3 interp run(store) == 147 (got ${i3.raw})`);
      }
    }

    // -------------------------------------------------------------------------
    // §4. Prebuilt First-Class `Fn` Passed to `with_layer(InnerLayer, f)` (Dynamic `_ctx`)
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p6a_rows_dynctx_");
      const outDir = join(proj, "out");
      const src = `module App.DynCtx
level L1
realm server

pub cap Clock in realm server {
  pub fn now() -> Int
}

pub layer OuterClock provides { Clock } = provide {
  Clock: { now: fn() => 100, },
}

pub layer InnerClock provides { Clock } = provide {
  Clock: { now: fn() => 999, },
}

pub fn read_clock() -> Int uses { Clock } = Clock.now()

pub fn mk_clock_reader() -> fn() -> Int uses { Clock } = fn() => Clock.now()

pub fn test_mk_closure_from_pure() -> Int = {
  let reader = mk_clock_reader()
  let a = with_layer(OuterClock, reader)
  let b = with_layer(InnerClock, reader)
  a * 1000 + b
}

pub fn dbl(x: Int) -> Int = x * 2

pub fn pick_cb(flag: Bool) -> fn(Int) -> Int uses { Clock } =
  if flag { dbl } else { fn(x) => Clock.now() + x }

pub fn test_let_annot_widen() -> Int =
  with_layer(OuterClock, fn() => {
    let f: fn(Int) -> Int uses { Clock } = dbl
    f(7)
  })

pub fn test_if_branch_widen_true() -> Int =
  with_layer(OuterClock, fn() => {
    let f: fn(Int) -> Int uses { Clock } = if true { dbl } else { fn(x) => Clock.now() + x }
    f(7)
  })

pub fn test_if_branch_widen_false() -> Int =
  with_layer(OuterClock, fn() => {
    let f: fn(Int) -> Int uses { Clock } = if false { dbl } else { fn(x) => Clock.now() + x }
    f(7)
  })

pub fn read_clock_add(x: Int) -> Int uses { Clock } = Clock.now() + x

pub fn test_if_unannot_widen() -> Int =
  with_layer(OuterClock, fn() => {
    let f = if false { read_clock_add } else { dbl }
    f(7)
  })

pub fn test_match_widen() -> Int =
  with_layer(OuterClock, fn() => {
    let f: fn(Int) -> Int uses { Clock } = match true {
      true => dbl,
      false => fn(x) => Clock.now() + x,
    }
    f(7)
  })

pub fn test_ret_widen() -> Int =
  with_layer(OuterClock, fn() => {
    let f = pick_cb(flag: true)
    let g = pick_cb(flag: false)
    f(7) + g(7)
  })

pub fn test_prebuilt_lambda() -> Int =
  with_layer(OuterClock, fn() => {
    let f: fn() -> Int uses { Clock } = fn() => Clock.now()
    let a = f()
    let b = with_layer(InnerClock, f)
    let c = f()
    a * 10000 + b * 10 + (if c == 100 { 1 } else { 0 })
  })

pub fn test_top_fn_ref() -> Int =
  with_layer(OuterClock, fn() => {
    let f: fn() -> Int uses { Clock } = read_clock
    let a = f()
    let b = with_layer(InnerClock, f)
    let c = f()
    a * 10000 + b * 10 + (if c == 100 { 1 } else { 0 })
  })
`;
      writeProjFile(proj, "src/App/DynCtx.tt", src);
      const b = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", outDir]);
      check(b.status === 0, `§4 build --js failed: ${b.stderr} ${b.stdout}`);
      if (b.status === 0) {
        const modPath = join(outDir, "_internal/App.DynCtx.mjs");
        const mod = await import(pathToFileURL(modPath).href);
        // Expected: 100 * 10000 + 999 * 10 + 1 = 1009991
        check(mod.test_prebuilt_lambda() === 1009991, `§4 JS prebuilt lambda observes InnerClock (got ${mod.test_prebuilt_lambda()})`);
        check(mod.test_top_fn_ref() === 1009991, `§4 JS top-level fn ref observes InnerClock (got ${mod.test_top_fn_ref()})`);
        check(mod.test_mk_closure_from_pure() === 100999, `§4 JS pure fn returning cap closure observes dynamic _ctx (H3) == 100999 (got ${mod.test_mk_closure_from_pure()})`);
        check(mod.test_let_annot_widen() === 14, `§4 JS let-annot pure->caps widen == 14 (got ${mod.test_let_annot_widen()})`);
        check(mod.test_if_branch_widen_true() === 14, `§4 JS if-branch widen(true) == 14 (got ${mod.test_if_branch_widen_true()})`);
        check(mod.test_if_branch_widen_false() === 107, `§4 JS if-branch widen(false) == 107 (got ${mod.test_if_branch_widen_false()})`);
        check(mod.test_if_unannot_widen() === 14, `§4 JS unannotated if-branch widen == 14 (got ${mod.test_if_unannot_widen()})`);
        check(mod.test_match_widen() === 14, `§4 JS match-branch widen == 14 (got ${mod.test_match_widen()})`);
        check(mod.test_ret_widen() === 121, `§4 JS return-position widen == 121 (got ${mod.test_ret_widen()})`);

        const i1 = interpEvalFn(bin, proj, "App.DynCtx", "test_prebuilt_lambda");
        const i2 = interpEvalFn(bin, proj, "App.DynCtx", "test_top_fn_ref");
        const iMk = interpEvalFn(bin, proj, "App.DynCtx", "test_mk_closure_from_pure");
        const i3 = interpEvalFn(bin, proj, "App.DynCtx", "test_let_annot_widen");
        const i4 = interpEvalFn(bin, proj, "App.DynCtx", "test_if_branch_widen_true");
        const i5 = interpEvalFn(bin, proj, "App.DynCtx", "test_if_branch_widen_false");
        const i6 = interpEvalFn(bin, proj, "App.DynCtx", "test_match_widen");
        const i7 = interpEvalFn(bin, proj, "App.DynCtx", "test_ret_widen");
        check(i1.ok && i1.value === 1009991, `§4 interp prebuilt lambda == 1009991 (got ${i1.raw})`);
        check(i2.ok && i2.value === 1009991, `§4 interp top fn ref == 1009991 (got ${i2.raw})`);
        check(iMk.ok && iMk.value === 100999, `§4 interp pure fn returning cap closure (H3) == 100999 (got ${iMk.raw})`);
        check(i3.ok && i3.value === 14, `§4 interp let-annot widen == 14 (got ${i3.raw})`);
        check(i4.ok && i4.value === 14, `§4 interp if-branch widen(true) == 14 (got ${i4.raw})`);
        check(i5.ok && i5.value === 107, `§4 interp if-branch widen(false) == 107 (got ${i5.raw})`);
        check(i6.ok && i6.value === 14, `§4 interp match widen == 14 (got ${i6.raw})`);
        check(i7.ok && i7.value === 121, `§4 interp ret widen == 121 (got ${i7.raw})`);
      }

      // Also verify --runtime-check-specs (_cFn$ contract mode) preserves exact _ctx eta-adaptation!
      const outDirSpecs = join(proj, "out_specs");
      const bs = runBin(bin, ["build", "--js", "--runtime-check-specs", "--no-cache", proj, "--out", outDirSpecs]);
      check(bs.status === 0, `§4 build --js --runtime-check-specs failed: ${bs.stderr} ${bs.stdout}`);
      if (bs.status === 0) {
        const modPathS = join(outDirSpecs, "_internal/App.DynCtx.mjs");
        const modS = await import(pathToFileURL(modPathS).href);
        check(modS.test_mk_closure_from_pure() === 100999, `§4 --runtime-check-specs pure fn returning cap closure (H3) == 100999 (got ${modS.test_mk_closure_from_pure()})`);
        check(modS.test_let_annot_widen() === 14, `§4 --runtime-check-specs let-annot widen == 14 (got ${modS.test_let_annot_widen()})`);
        check(modS.test_if_branch_widen_true() === 14, `§4 --runtime-check-specs if-branch widen(true) == 14 (got ${modS.test_if_branch_widen_true()})`);
        check(modS.test_if_branch_widen_false() === 107, `§4 --runtime-check-specs if-branch widen(false) == 107 (got ${modS.test_if_branch_widen_false()})`);
        check(modS.test_match_widen() === 14, `§4 --runtime-check-specs match widen == 14 (got ${modS.test_match_widen()})`);
        check(modS.test_ret_widen() === 121, `§4 --runtime-check-specs ret widen == 121 (got ${modS.test_ret_widen()})`);
      }
    }

    // -------------------------------------------------------------------------
    // §5. Unrestricted Async Row (`uses { ..e }` / `uses e`) with Sync & Async CBs
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p6a_rows_async_");
      const outDir = join(proj, "out");
      writeProjFile(
        proj,
        "src/App/AsyncRow.tt",
        `module App.AsyncRow
level L1
realm server

pub cap Trace in realm server {
  pub fn tag() -> Int
}

pub layer LiveTrace provides { Trace } = provide {
  Trace: { tag: fn() => 50, },
}

pub fn wrap_any(x: Int, body: fn(Int) -> Int uses e) -> Int
  uses { Trace, ..e }
= Trace.tag() + body(x)

pub fn both_any(
  x: Int,
  f: fn(Int) -> Int uses e,
  g: fn(Int) -> Int uses e,
) -> Int uses e =
  f(x) + g(x)

pub export fn sync_use() -> Int =
  with_layer(LiveTrace, fn() => wrap_any(x: 7, body: fn(v) => v + 1))

pub export fn async_use() -> Int uses { Async } =
  with_layer(
    LiveTrace,
    fn() => wrap_any(
      x: 7,
      body: fn(v) => {
        Scope.sleep(1).await
        v + Trace.tag()
      },
    ).await,
  )

pub export fn async_both_mixed() -> Int uses { Async } =
  with_layer(
    LiveTrace,
    fn() => both_any(
      x: 5,
      f: fn(v) => v * 2,
      g: fn(v) => {
        Scope.sleep(1).await
        v + Trace.tag()
      },
    ).await,
  )
`,
      );
      const b = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", outDir]);
      check(b.status === 0, `§5 build --js failed: ${b.stderr} ${b.stdout}`);
      if (b.status === 0) {
        const modPath = join(outDir, "App.AsyncRow.mjs");
        const mod = await import(pathToFileURL(modPath).href);
        const rSync = mod.sync_use();
        const rA1 = await mod.async_use();
        const rA2 = await mod.async_both_mixed();
        check(rSync === 58 || (rSync?.ok && rSync?.value === 58), `§5 sync wrap_any == 58 (got ${JSON.stringify(rSync)})`);
        check(rA1?.ok && rA1?.value === 107, `§5 async wrap_any == 107 (got ${JSON.stringify(rA1)})`);
        check(rA2?.ok && rA2?.value === 65, `§5 async both_any(pure, async) == 65 (got ${JSON.stringify(rA2)})`);
      }
    }

    // -------------------------------------------------------------------------
    // §6. Negative Tests (Row rules + `@transparent` rules)
    // -------------------------------------------------------------------------
    {
      // 6a. DroppedEffectRow (callback has `e`, header omits it)
      const rDrop1 = typecheckStdin(
        bin,
        `module Neg.Drop1
level L1
realm shared
pub fn bad(x: Int, f: fn(Int) -> Int uses sync e) -> Int = f(x)
`,
      );
      check(!rDrop1.ok && rDrop1.diagnostics.some((d) => d.code === "DroppedEffectRow"), `§6a DroppedEffectRow (cb->hdr): ${JSON.stringify(rDrop1.diagnostics)}`);

      // 6b. DroppedEffectRow (header has `e`, no callback uses it)
      const rDrop2 = typecheckStdin(
        bin,
        `module Neg.Drop2
level L1
realm shared
pub fn bad(x: Int) -> Int uses sync e = x
`,
      );
      check(!rDrop2.ok && rDrop2.diagnostics.some((d) => d.code === "DroppedEffectRow"), `§6b DroppedEffectRow (hdr->cb): ${JSON.stringify(rDrop2.diagnostics)}`);

      // 6c. DroppedEffectRow for `fails x`
      const rDrop3 = typecheckStdin(
        bin,
        `module Neg.Drop3
level L1
realm shared
pub fn bad(x: Int, f: fn(Int) -> Int fails x) -> Int = x
`,
      );
      check(!rDrop3.ok && rDrop3.diagnostics.some((d) => d.code === "DroppedEffectRow"), `§6c DroppedEffectRow (fails x): ${JSON.stringify(rDrop3.diagnostics)}`);

      // 6d. AsyncCallbackForbiddenInSyncRow
      const rSync = typecheckStdin(
        bin,
        `module Neg.SyncRow
level L1
realm server
pub fn apply(x: Int, f: fn(Int) -> Int uses sync e) -> Int uses sync e = f(x)
pub fn caller() -> Int uses { Async } = apply(x: 1, f: fn(v) => {
  Scope.sleep(1).await
  v
})
`,
      );
      check(!rSync.ok && rSync.diagnostics.some((d) => d.code === "AsyncCallbackForbiddenInSyncRow"), `§6d AsyncCallbackForbiddenInSyncRow: ${JSON.stringify(rSync.diagnostics)}`);

      // 6e. OverlappingErrorRow (`fails { SqlErr, ..x }` called with cb failing with `SqlErr`)
      const rOverlap = typecheckStdin(
        bin,
        `module Neg.Overlap
level L1
realm server
pub error SqlErr = | Busy
pub fn tx(body: fn() -> Int fails x) -> Int fails { SqlErr, ..x } = body()?
pub fn caller() -> Int fails SqlErr = tx(body: fn() => fail Busy)?
`,
      );
      check(!rOverlap.ok && rOverlap.diagnostics.some((d) => d.code === "OverlappingErrorRow"), `§6e OverlappingErrorRow: ${JSON.stringify(rOverlap.diagnostics)}`);

      // 6f. Nested return-type row variable -> InvalidRowVarPosition
      const rRetRow = typecheckStdin(
        bin,
        `module Neg.RetRow
level L1
realm shared
pub fn bad(f: fn(Int) -> Int uses e) -> (fn(Int) -> Int uses e) uses e = f
`,
      );
      check(!rRetRow.ok && rRetRow.diagnostics.some((d) => d.code === "InvalidRowVarPosition"), `§6f nested return-type row var rejected: ${JSON.stringify(rRetRow.diagnostics)}`);

      // 6g. >1 uses row variable -> InvalidRowVarPosition
      const rTwoRows = typecheckStdin(
        bin,
        `module Neg.TwoRows
level L1
realm shared
pub fn bad(f: fn(Int) -> Int uses e1, g: fn(Int) -> Int uses e2) -> Int uses e1 = f(1) + g(1)
`,
      );
      check(!rTwoRows.ok && rTwoRows.diagnostics.some((d) => d.code === "InvalidRowVarPosition"), `§6g >1 row var rejected: ${JSON.stringify(rTwoRows.diagnostics)}`);

      // 6h. @transparent forbidden outside std -> TransparentForbiddenOutsideStd
      const rTrUser = typecheckStdin(
        bin,
        `module App.UserTr
level L1
realm shared
@transparent
pub fn id(x: Int) -> Int = x
`,
      );
      check(!rTrUser.ok && rTrUser.diagnostics.some((d) => d.code === "TransparentForbiddenOutsideStd"), `§6h @transparent in user mod rejected: ${JSON.stringify(rTrUser.diagnostics)}`);

      // 6i. @transparent with `for` loop -> TransparentMustBeLoopFree
      const rTrLoop = typecheckStdin(
        bin,
        `module Std.BadLoop
level L1
realm shared
@transparent
pub fn sum(xs: Array(Int)) -> Int = {
  for x in xs {
    x
  }
  0
}
`,
      );
      check(!rTrLoop.ok && rTrLoop.diagnostics.some((d) => d.code === "TransparentMustBeLoopFree"), `§6i @transparent with loop rejected: ${JSON.stringify(rTrLoop.diagnostics)}`);

      // 6j. @transparent recursive -> TransparentMustBeLoopFree
      const rTrRec = typecheckStdin(
        bin,
        `module Std.BadRec
level L1
realm shared
@transparent
pub fn fact(n: Int) -> Int = if n <= 1 { 1 } else { n * fact(n: n - 1) }
`,
      );
      check(!rTrRec.ok && rTrRec.diagnostics.some((d) => d.code === "TransparentMustBeLoopFree"), `§6j @transparent recursive rejected: ${JSON.stringify(rTrRec.diagnostics)}`);

      // 6k. @transparent with fixed capability `uses { Clock }` -> TransparentMustBeLoopFree
      const rTrCap = typecheckStdin(
        bin,
        `module Std.BadCap
level L1
realm server
pub cap Clock in realm server { pub fn now() -> Int }
@transparent
pub fn tick() -> Int uses { Clock } = Clock.now()
`,
      );
      check(!rTrCap.ok && rTrCap.diagnostics.some((d) => d.code === "TransparentMustBeLoopFree"), `§6k @transparent non-pure rejected: ${JSON.stringify(rTrCap.diagnostics)}`);

      // 6l. @transparent with `assume` -> TransparentMustBeLoopFree
      const rTrAssume = typecheckStdin(
        bin,
        `module Std.BadAssume
level L1
realm shared
@transparent
pub fn cheat(x: Int) -> Int = {
  let _ = assume("A-1") (x > 0)
  x
}
`,
      );
      check(!rTrAssume.ok && rTrAssume.diagnostics.some((d) => d.code === "TransparentMustBeLoopFree"), `§6l @transparent assume rejected: ${JSON.stringify(rTrAssume.diagnostics)}`);
    }

    // -------------------------------------------------------------------------
    // §7. ANF `@transparent` L3 Z3 Verification (`Proved` + unused-arg `Refuted`)
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p6a_rows_verify_");
      writeProjFile(
        proj,
        "src/Std/Opt.tt",
        `module Std.Opt
level L1
realm shared

pub type Opt(a) =
  | None
  | Some(a)

@transparent
pub fn opt_map(o: Opt(a), f: fn(a) -> b uses sync e fails x) -> Opt(b) uses sync e fails x =
  match o {
    None => None,
    Some(v) => Some(f(v)?),
  }

@transparent
pub fn ignore_first(unused: Int, f: fn(Int) -> Int uses sync e fails x) -> Int uses sync e fails x =
  f(1)?

@transparent
pub fn apply_plus1(x: Int, f: fn(Int) -> Int uses sync e fails x) -> Int uses sync e fails x =
  f(x)? + 1

@transparent
pub fn id_tr(x: Int) -> Int = x
`,
      );
      writeProjFile(
        proj,
        "src/App/UseOpt.tt",
        `module App.UseOpt
level L3
realm shared
import Std.Opt

pub error E = | Zero

pub fn inc_opt(o: Opt.Opt(Int)) -> Opt.Opt(Int)
  requires match o {
    Opt.Opt.None => true,
    Opt.Opt.Some(x) => x < 1000,
  }
  ensures match o {
    Opt.Opt.None => match outcome { Ok(Opt.Opt.None) => true, _ => false },
    Opt.Opt.Some(x) => match outcome { Ok(Opt.Opt.Some(y)) => y == x + 1, _ => false },
  }
= Opt.opt_map(o: o, f: fn(x) => x + 1)

pub fn fallible_opt(o: Opt.Opt(Int)) -> Opt.Opt(Int) fails E
  requires match o {
    Opt.Opt.None => true,
    Opt.Opt.Some(x) => x >= 0 && x < 100,
  }
  ensures match o {
    Opt.Opt.None => match outcome { Ok(Opt.Opt.None) => true, _ => false },
    Opt.Opt.Some(x) => if x == 0 {
      match outcome { Fail(Zero) => true, _ => false }
    } else {
      match outcome { Ok(Opt.Opt.Some(y)) => y == x + 1, _ => false }
    },
  }
= Opt.opt_map(o: o, f: fn(x) => if x == 0 { fail Zero } else { x + 1 })?

pub fn fallible_plus1(x: Int) -> Int fails E
  requires x >= 0 && x < 100
  ensures if x == 0 {
    outcome == Fail(Zero)
  } else {
    outcome == Ok(x + 2)
  }
= Opt.apply_plus1(x: x, f: fn(v) => if v == 0 { fail Zero } else { v + 1 })?

pub fn bad_fallible_plus1(x: Int) -> Int fails E
  requires x >= 0 && x < 100
  ensures if x == 0 {
    outcome == Fail(Zero)
  } else {
    outcome == Ok(x + 3)
  }
= Opt.apply_plus1(x: x, f: fn(v) => if v == 0 { fail Zero } else { v + 1 })?

pub fn safe_ignore(n: Int) -> Int
  requires n != 0
  ensures match outcome { Ok(r) => r == 2, Fail(_) => false }
= Opt.ignore_first(unused: 1 / n, f: fn(x) => x + 1)

pub fn bad_ignore(n: Int) -> Int
  ensures match outcome { Ok(r) => r == 2, Fail(_) => false }
= Opt.ignore_first(unused: 1 / n, f: fn(x) => x + 1)

pub fn bad_cb_div(o: Opt.Opt(Int)) -> Opt.Opt(Int)
  ensures true
= Opt.opt_map(o: o, f: fn(x) => 100 / x)

pub fn disguised_clone(x: Int) -> Int
  requires x < 1000
  ensures outcome == Ok(x + 1)
= Opt.id_tr(x: x) + 1
`,
      );

      const v = runBin(bin, ["verify", "--json", proj]);
      const raw = v.stdout.trim();
      assert(raw.length > 0, `§7 verify returned empty output (stderr=${v.stderr})`);
      const rep = JSON.parse(raw) as {
        modules: Array<{
          module: string;
          functions: Array<{ fnName: string; status: string; specMirrorsBody?: { mirrorsBody: boolean } }>;
        }>;
      };
      const modRep = rep.modules.find((m) => m.module === "App.UseOpt");
      assert(modRep !== undefined, `§7 missing App.UseOpt report: ${raw}`);
      const statusOf = (name: string): string => modRep.functions.find((f) => f.fnName === name)?.status ?? "<missing>";
      check(statusOf("inc_opt") === "Proved", `§7 inc_opt via @transparent opt_map must be bare Proved (got ${statusOf("inc_opt")})`);
      check(statusOf("fallible_opt") === "Proved", `§7 fallible_opt via @transparent opt_map (fails x) must be bare Proved (got ${statusOf("fallible_opt")})`);
      check(statusOf("fallible_plus1") === "Proved", `§7 fallible_plus1 via @transparent apply_plus1 (f(x)? + 1) must be bare Proved (got ${statusOf("fallible_plus1")})`);
      check(statusOf("bad_fallible_plus1") === "Refuted", `§7 bad_fallible_plus1 wrong postcondition must be Refuted (got ${statusOf("bad_fallible_plus1")})`);
      check(statusOf("safe_ignore") === "Proved", `§7 safe_ignore (requires n != 0) must be Proved (got ${statusOf("safe_ignore")})`);
      check(statusOf("bad_ignore") === "Refuted", `§7 bad_ignore (ANF unused 1/n at n==0) must be Refuted (got ${statusOf("bad_ignore")})`);
      check(statusOf("bad_cb_div") === "Refuted", `§7 bad_cb_div (100/x inside @transparent cb) must be Refuted (got ${statusOf("bad_cb_div")})`);
      const cloneFn = modRep.functions.find((f) => f.fnName === "disguised_clone");
      check(cloneFn?.specMirrorsBody?.mirrorsBody === true, `§7 disguised_clone via @transparent must trigger SpecMirrorsBody (got ${JSON.stringify(cloneFn?.specMirrorsBody)})`);
    }

    // -------------------------------------------------------------------------
    // §8. Lockfile Row-Occurrence Graph & `tautc audit --diff` + Formatter Round-Trip
    // -------------------------------------------------------------------------
    {
      const baseProj = mkTmp("taut_p6a_rows_lock_base_");
      const movedProj = mkTmp("taut_p6a_rows_lock_moved_");
      const widenedProj = mkTmp("taut_p6a_rows_lock_wide_");

      const baseSrc = `module App.RowLock
level L1
realm shared

pub fn pick(
  x: Int,
  f: fn(Int) -> Int uses sync e,
  g: fn(Int) -> Int,
) -> Int uses sync e =
  f(x) + g(x)
`;
      const movedSrc = `module App.RowLock
level L1
realm shared

pub fn pick(
  x: Int,
  f: fn(Int) -> Int,
  g: fn(Int) -> Int uses sync e,
) -> Int uses sync e =
  f(x) + g(x)
`;
      const widenedSrc = `module App.RowLock
level L1
realm shared

pub fn pick(
  x: Int,
  f: fn(Int) -> Int uses e,
  g: fn(Int) -> Int,
) -> Int uses e =
  f(x) + g(x)
`;

      writeProjFile(baseProj, "src/App/RowLock.tt", baseSrc);
      writeProjFile(movedProj, "src/App/RowLock.tt", movedSrc);
      writeProjFile(widenedProj, "src/App/RowLock.tt", widenedSrc);

      const lockPath = join(baseProj, "taut.contracts.lock");
      const lkGen = runBin(bin, ["lock", baseProj, "--out", lockPath]);
      check(lkGen.status === 0, `§8 tautc lock failed: ${lkGen.stderr} ${lkGen.stdout}`);
      check(existsSync(lockPath), `§8 taut.contracts.lock created`);
      if (existsSync(lockPath)) {
        const lockTxt = readFileSync(lockPath, "utf8");
        check(lockTxt.includes("\"rowGraph\""), `§8 lockfile records rowGraph`);
        const lkChk = runBin(bin, ["lock", "--check", baseProj, "--out", lockPath]);
        check(lkChk.status === 0, `§8 tautc lock --check round-trip failed: ${lkChk.stderr} ${lkChk.stdout}`);

        const dMoved = runBin(bin, ["audit", "--diff", baseProj, "--z3", "--json", movedProj]);
        const dMovedJson = JSON.parse(dMoved.stdout.trim()) as {
          verdict?: string;
          functions?: Array<{ fnName?: string; blockReasons?: string[] }>;
        };
        const movedFinding = dMovedJson.functions?.find((f) => f.fnName === "pick");
        check(
          dMoved.status !== 0 && dMovedJson.verdict === "BLOCKED" && (movedFinding?.blockReasons ?? []).includes("SignatureChanged"),
          `§8 moving row var e from f to g must Block with SignatureChanged (got ${dMoved.stdout})`,
        );

        const dWide = runBin(bin, ["audit", "--diff", baseProj, "--z3", "--json", widenedProj]);
        const dWideJson = JSON.parse(dWide.stdout.trim()) as {
          verdict?: string;
          functions?: Array<{ fnName?: string; blockReasons?: string[] }>;
        };
        const wideFinding = dWideJson.functions?.find((f) => f.fnName === "pick");
        check(
          dWide.status !== 0 && dWideJson.verdict === "BLOCKED" && (wideFinding?.blockReasons ?? []).includes("UsesWidened"),
          `§8 widening uses sync e -> uses e must Block with UsesWidened (got ${dWide.stdout})`,
        );
      }

      // @transparent body hash change -> BLOCKED with TrustIncreased
      const trBase = mkTmp("taut_p6a_rows_tr_base_");
      const trMod = mkTmp("taut_p6a_rows_tr_mod_");
      writeProjFile(
        trBase,
        "src/Std/TrLock.tt",
        `module Std.TrLock
level L1
realm shared

@transparent
pub fn bump(x: Int) -> Int = x + 1
`,
      );
      writeProjFile(
        trMod,
        "src/Std/TrLock.tt",
        `module Std.TrLock
level L1
realm shared

@transparent
pub fn bump(x: Int) -> Int = x + 2
`,
      );
      const trLockPath = join(trBase, "taut.contracts.lock");
      const trLk = runBin(bin, ["lock", trBase, "--out", trLockPath]);
      check(trLk.status === 0, `§8 @transparent lock failed: ${trLk.stderr}`);
      if (existsSync(trLockPath)) {
        const trLockTxt = readFileSync(trLockPath, "utf8");
        check(
          /"isTransparent"\s*:\s*true/.test(trLockTxt) && trLockTxt.includes("\"transparentBodyHash\""),
          `§8 lockfile records isTransparent + transparentBodyHash`,
        );
        const trDiff = runBin(bin, ["audit", "--diff", trBase, "--z3", "--json", trMod]);
        const trDiffJson = JSON.parse(trDiff.stdout.trim()) as {
          verdict?: string;
          functions?: Array<{ fnName?: string; blockReasons?: string[] }>;
        };
        const trFinding = trDiffJson.functions?.find((f) => f.fnName === "bump");
        check(
          trDiff.status !== 0 && trDiffJson.verdict === "BLOCKED" && (trFinding?.blockReasons ?? []).includes("TrustIncreased"),
          `§8 modifying @transparent body must Block with TrustIncreased (got ${trDiff.stdout})`,
        );
      }

      // Formatter round-trip idempotence on row syntax
      const fmtSample = `module App.RowFmt
level L1
realm server

pub error E = | Bad
pub cap Clock in realm server

pub fn h1(f: fn(Int) -> Int uses sync e fails x) -> Int
  fails { E, ..x }
  uses { Clock, ..sync e }
= f(1)?
`;
      const fmtDir = mkTmp("taut_p6a_rows_fmt_");
      const fmtFile = join(fmtDir, "RowFmt.tt");
      writeFileSync(fmtFile, fmtSample, "utf8");
      const f1 = runBin(bin, ["fmt", fmtFile]);
      check(f1.status === 0, `§8 fmt #1 failed: ${f1.stderr}`);
      if (f1.status === 0) {
        const fmtFile2 = join(fmtDir, "RowFmt2.tt");
        writeFileSync(fmtFile2, f1.stdout, "utf8");
        const f2 = runBin(bin, ["fmt", fmtFile2]);
        check(f2.status === 0 && f2.stdout === f1.stdout, `§8 fmt round-trip idempotent on row syntax`);
      }
    }

    console.log(`\nPhase 6A Wave 2A Rows Suite (${engine}): ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exit(1);
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }
}

await main();
