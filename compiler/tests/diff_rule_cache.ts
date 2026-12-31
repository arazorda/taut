/** Rule evidence caching. Compare every warm edit to a fresh CI run over the same declarations. */
import { countTestZ3 as countZombieZ3 } from "./helpers/process_leaks.ts";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");

interface CmdResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  wallMs: number;
}


type Evidence = { status: string; fnName: string; assumedDeps: string[] };
type Verification = {
  ok: boolean;
  cache_hits: number;
  cache_misses: number;
  report: { allProved: boolean; modules: Array<{module: string; functions: Evidence[]}> };
  rules: Array<{module: string; label: string; status: string}>;
  safety: Array<{function: string; status: string}>;
};

function findFn(rep: Verification, mod: string, name: string) {
  return rep.report.modules.find(m => m.module === mod)?.functions.find(f => f.fnName === name);
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function parseBinArg(argv: string[]): string {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--bin" && i + 1 < argv.length) return resolve(argv[i + 1]!);
    if (a.startsWith("--bin=")) return resolve(a.slice(6));
    if (!a.startsWith("-")) return resolve(a);
  }
  const c1 = resolve(REPO_ROOT, "compiler/target/release/tautc");
  if (existsSync(c1)) return c1;
  throw new Error("Missing --bin <path-to-tautc>");
}

function runBin(binPath: string, args: string[]): CmdResult {
  const t0 = performance.now();
  const r = spawnSync(binPath, args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 30_000,
  });
  const wallMs = performance.now() - t0;
  if (r.error) throw r.error;
  return {
    status: r.status,
    signal: r.signal,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    wallMs,
  };
}

function parseJson<T>(res: CmdResult, label: string): T {
  const txt = res.stdout.trim();
  assert(txt.length > 0, `${label}: empty stdout (status=${res.status}, stderr=${res.stderr.slice(0, 400)})`);
  try {
    return JSON.parse(txt) as T;
  } catch (e) {
    throw new Error(`${label}: invalid JSON (${String(e)}): ${txt.slice(0, 400)}`);
  }
}

function writeProj(root: string, files: Record<string, string>): string {
  mkdirSync(root, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  return root;
}

interface TwelveModOpts {
  m01BodyExpr?: string;
  m05BodyExpr?: string;
  m04SpecDelta?: number;
  m04StructMin?: number;
  m04EnsWeak?: boolean;
  m04Assume?: boolean;
  m06OpaqueMin?: number;
}

function makeTwelveModuleProject(opts: TwelveModOpts = {}): Record<string, string> {
  const m01Body = opts.m01BodyExpr ?? "x + 1";
  const m05Body = opts.m05BodyExpr ?? "M02.step(x: x) + M03.step(x: x)";
  const m04SpecDelta = opts.m04SpecDelta ?? 2;
  const m04StructMin = opts.m04StructMin ?? 0;
  const m04EnsClause = opts.m04EnsWeak
    ? "result >= x"
    : "result == bonus(x: x)";
  const m04Body = opts.m04Assume
    ? `{\n  let _ = assume("tcb-m04") true\n  x + ${m04SpecDelta}\n}`
    : `x + ${m04SpecDelta}`;
  const m06OpaqueMin = opts.m06OpaqueMin ?? 0;

  return {
    "src/P/M01.tt": `module P.M01
realm shared

pub fn base(x: Int) -> Int
  requires x >= 0
  requires x < 100
= ${m01Body}

summary rule "base" for base {
  result == x + 1
}
`,
    "src/P/M02.tt": `module P.M02
realm shared
import P.M01

pub fn step(x: Int) -> Int
  requires x >= 0
  requires x < 100
= M01.base(x: x) + 1

summary rule "step" for step {
  result == x + 2
}
`,
    "src/P/M03.tt": `module P.M03
realm shared
import P.M01

pub fn step(x: Int) -> Int
  requires x >= 0
  requires x < 100
= M01.base(x: x) + 2

summary rule "step" for step {
  result == x + 3
}
`,
    "src/P/M04.tt": `module P.M04
realm shared

pub struct Boxed {
  v: Int,
} invariant self.v >= ${m04StructMin}

pub spec fn bonus(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= x + ${m04SpecDelta}

pub fn calc(x: Int) -> Int
  requires x >= 0
  requires x < 100
= ${m04Body}

summary rule "calc" for calc { ${m04EnsClause} }
`,
    "src/P/M05.tt": `module P.M05
realm shared
import P.M02
import P.M03

pub fn combine(x: Int) -> Int
  requires x >= 0
  requires x < 100
= ${m05Body}

summary rule "combine" for combine {
  result == (x + 2) + (x + 3)
}
`,
    "src/P/M06.tt": `module P.M06
realm shared

pub opaque type Token = Int invariant self >= ${m06OpaqueMin}

pub fn make_tok(x: Int) -> Token
  requires x >= ${m06OpaqueMin}
  requires x < 100
= x

pub fn read_tok(t: Token) -> Int
= t

summary rule "make tok" for make_tok {
  true
}

summary rule "read tok" for read_tok {
  result >= ${m06OpaqueMin}
}
`,
    "src/P/M07.tt": `module P.M07
realm shared
import P.M04

pub fn use_calc(x: Int) -> Int
  requires x >= 0
  requires x < 100
= M04.calc(x: x)

pub fn make_box(x: Int) -> M04.Boxed
  requires x >= 1
  requires x < 100
= M04.Boxed { v: x }

summary rule "use calc" for use_calc {
  result == x + 2
}

summary rule "make box" for make_box {
  result.v == x
}
`,
    "src/P/M08.tt": `module P.M08
realm shared
import P.M05

pub fn shift(x: Int) -> Int
  requires x >= 0
  requires x < 100
= M05.combine(x: x) + 1

summary rule "shift" for shift {
  result == 2 * x + 6
}
`,
    "src/P/M09.tt": `module P.M09
realm shared
import P.M06

pub fn use_tok(x: Int) -> Int
  requires x >= 5
  requires x < 100
= M06.read_tok(t: M06.make_tok(x: x))

summary rule "use tok" for use_tok {
  result >= 0
}
`,
    "src/P/M10.tt": `module P.M10
realm shared
import P.M07

pub fn top_b(x: Int) -> Int
  requires x >= 1
  requires x < 100
= M07.use_calc(x: x) + 1

summary rule "top b" for top_b {
  result == x + 3
}
`,
    "src/P/M11.tt": `module P.M11
realm shared
import P.M08

pub fn top_a(x: Int) -> Int
  requires x >= 0
  requires x < 100
= M08.shift(x: x) + 1

summary rule "top a" for top_a {
  result == 2 * x + 7
}
`,
    "src/P/M12.tt": `module P.M12
realm shared
import P.M09

pub fn top_c(x: Int) -> Int
  requires x >= 5
  requires x < 100
= M09.use_tok(x: x)

summary rule "top c" for top_c {
  result >= 0
}
`,
  };
}

function main(): void {
  const binPath = parseBinArg(process.argv.slice(2));
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun" : "node";
  const work = mkdtempSync(join(tmpdir(), "taut-rule-cache-"));
  let checks = 0;
  const check = (cond: unknown, msg: string): void => {
    assert(cond, msg);
    checks++;
  };

  try {

    const cacheDir = join(work, "proofs");
    function verify(dir: string, ci = false) {
      if (ci) {
        const lock = runBin(binPath, ["lock", "--contracts", dir]);
        check(lock.status === 0, lock.stdout + lock.stderr);
      }
      const result = runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", ...(ci ? ["--ci"] : []), dir]);
      const data = parseJson<Verification>(result, dir);
      check(!!data.report && result.status === (data.ok ? 0 : 1), `${dir}: ${result.stdout.slice(0, 300)}`);
      if (ci) check(data.cache_hits === 0, "CI must ignore local evidence");
      return data;
    }
    function compare(dir: string) {
      const warm = verify(dir);
      const fresh = verify(dir, true);
      const verdicts = (r: Verification) => JSON.stringify([
        r.ok, r.rules.map(v => [v.module, v.label, v.status]), r.safety.map(v => [v.function, v.status]),
        r.report.modules.map(m => [m.module, m.functions.map(f => [f.fnName, f.status, f.assumedDeps])]),
      ]);
      check(verdicts(warm) === verdicts(fresh), `stale proof after edit in ${dir}`);
      return warm;
    }
    const proj = writeProj(join(work, "proj12"), makeTwelveModuleProject());
    const cold = verify(proj);
    check(cold.ok && cold.report.modules.length === 12 && cold.cache_hits === 0 && cold.cache_misses > 0, "cold proof");
    const hot = compare(proj);
    check(hot.cache_hits > 0 && hot.cache_misses + hot.cache_hits === cold.cache_misses, `warm ${hot.cache_hits} hits, ${hot.cache_misses} misses, cold ${cold.cache_misses}`);
    const edits: TwelveModOpts[] = [
      { m05BodyExpr: "(M02.step(x: x) + M03.step(x: x)) + 0" },
      { m01BodyExpr: "(x + 1) + 0" }, { m04EnsWeak: true }, { m04SpecDelta: 3 },
      { m04StructMin: 10 }, { m06OpaqueMin: 2 }, { m04Assume: true },
    ];
    for (const edit of edits) {
      writeProj(proj, makeTwelveModuleProject(edit));
      const changed = compare(proj);
      check(changed.cache_hits > 0 && changed.cache_misses > 0, `reuse only unaffected evidence: ${JSON.stringify(edit)}`);
      if (edit.m04Assume) check(!changed.ok && findFn(changed, "P.M04", "calc")?.status === "ProvedModulo", "assumption retained");
      writeProj(proj, makeTwelveModuleProject());
      check(verify(proj).ok, "restored baseline");
    }
    const cache = join(cacheDir, "rule-obligations-v1");
    const prior = readFileSync(cache, "utf8");
    writeFileSync(cache, prior.slice(0, -64));
    const recovered = compare(proj);
    check(recovered.ok && recovered.cache_misses > hot.cache_misses, "recover from truncated evidence");
    check(runBin(binPath, ["verify", "--std-sha256", "0".repeat(64), proj]).status === 2, "cannot supply a standard library identity");

    {
      const advA = writeProj(join(work, "adv_weak_contract"), {
        "src/Adv/A.tt": `module Adv.A
realm shared
pub fn f(x: Int) -> Int
  requires x >= 0
  requires x < 100
= x + 10

summary rule "f" for f {
  result >= x
}

pub fn count(x: Int) -> Int
  requires x >= 0
  requires x < 100
  decreases x
= if x == 0 { 0 } else { 1 + count(x: x - 1) }

summary rule "count" for count {
  result >= 0
}
`,
        "src/Adv/B.tt": `module Adv.B
realm shared
import Adv.A
pub fn g_strong_claim(x: Int) -> Int
  requires x >= 0
  requires x < 100
= A.f(x: x)
pub fn g_modular(x: Int) -> Int
  requires x >= 0
  requires x < 100
= A.f(x: x)

pub fn g_recursive(x: Int) -> Int
  requires x >= 0
  requires x < 100
= A.count(x: x)

summary rule "g recursive" for g_recursive {
  result == x
}

summary rule "g strong claim" for g_strong_claim {
  result == x + 10
}

summary rule "g modular" for g_modular {
  result >= x
}
`,
      });

      const weak = compare(advA);
      check(findFn(weak, "Adv.B", "g_strong_claim")?.status === "Proved", "a partial summary leaves the body available");
      check(!weak.ok && findFn(weak, "Adv.B", "g_recursive")?.status !== "Proved", "weak recursive summary cannot prove strong claim");
      check(findFn(weak, "Adv.B", "g_modular")?.status === "Proved", "modular claim holds");
      const advMod = writeProj(join(work, "adv_mod_ok"), {
        "src/Adv/A.tt": `module Adv.A
realm shared
pub fn f(x: Int) -> Int
  requires x >= 0
  requires x < 100
= x + 10

summary rule "f" for f {
  result >= x
}
`,
        "src/Adv/B.tt": `module Adv.B
realm shared
import Adv.A
pub fn g_modular(x: Int) -> Int
  requires x >= 0
  requires x < 100
= A.f(x: x)

summary rule "g modular" for g_modular {
  result >= x
}
`,
      });

      check(verify(advMod).ok, "modular baseline");
      writeProj(advMod, {
        "src/Adv/A.tt": `module Adv.A
realm shared
pub fn f(x: Int) -> Int
  requires x >= 0
  requires x < 100
= x + 5

summary rule "f" for f {
  result >= x
}
`,
      });

      check(compare(advMod).ok, "implementation edit preserving summary");
    }
    //    8b. Private helper transitively called by `pub spec fn` OR uncontracted `pub fn`:
    //        editing private helper body MUST invalidate downstream caller so warm == --ci (`Refuted`)!
    {
      const advPriv = writeProj(join(work, "adv_priv_spec"), {
        "src/Priv/A.tt": `module Priv.A
realm shared
fn priv_inner(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= x + 2
fn priv_bonus(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= priv_inner(x: x)
pub spec fn bonus(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= priv_bonus(x: x)
pub fn pub_step(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= priv_inner(x: x)
`,
        "src/Priv/B.tt": `module Priv.B
realm shared
import Priv.A
pub fn check_bonus(x: Int) -> Int
  requires x >= 0
  requires x < 100
= x + 2
pub fn check_step(x: Int) -> Int
  requires x >= 0
  requires x < 100
= A.pub_step(x: x)

summary rule "check bonus" for check_bonus {
  result == A.bonus(x: x)
}

summary rule "check step" for check_step {
  result == x + 2
}
`,
      });

      check(verify(advPriv).ok, "private helper baseline");
      writeProj(advPriv, {
        "src/Priv/A.tt": `module Priv.A
realm shared
fn priv_inner(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= x + 5
fn priv_bonus(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= priv_inner(x: x)
pub spec fn bonus(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= priv_bonus(x: x)
pub fn pub_step(x: Int) -> Int
  requires x >= 0
  requires x < 1000
= priv_inner(x: x)
`,
      });

      const jP2 = compare(advPriv);
      check(!jP2.ok, "private helper change breaks callers");
      check(findFn(jP2, "Priv.B", "check_bonus")?.status === "Refuted", "8b/warm check_bonus must be Refuted");
      check(findFn(jP2, "Priv.B", "check_step")?.status === "Refuted", "8b/warm check_step must be Refuted");
    }
    // -------------------------------------------------------------------------
    // 9. C1 regression: 80-term deep contract/body edit (`K=1 -> K=2`) MUST NOT
    //    produce a stale `Proved` cache hit (no depth-64 hash truncation!).
    // -------------------------------------------------------------------------
    {
      const deepZeros = " + 0".repeat(78);
      const makeDeepD = (k: number): string => `module Deep.D
realm shared
pub fn d(x: Int) -> Int
  requires x >= 0
  requires x < 100
= x + ${k}${deepZeros}

summary rule "d" for d {
  result == x + ${k}${deepZeros}
}
`;
      const deepE = `module Deep.E
realm shared
import Deep.D
pub fn e(x: Int) -> Int
  requires x >= 0
  requires x < 100
= D.d(x: x)

summary rule "e" for e {
  result == x + 1
}
`;
      const deepProj = writeProj(join(work, "c1_deep80"), {
        "src/Deep/D.tt": makeDeepD(1),
        "src/Deep/E.tt": deepE,
      });

      check(verify(deepProj).ok, "deep baseline");
      writeProj(deepProj, { "src/Deep/D.tt": makeDeepD(2) });

      const jD2 = compare(deepProj);
      check(!jD2.ok, "deep expression edit must invalidate caller");
      check(findFn(jD2, "Deep.D", "d")?.status === "Proved", "9/c1 warm K=2 D.d Proved");
      check(findFn(jD2, "Deep.E", "e")?.status === "Refuted", `9/c1 warm K=2 E.e MUST be Refuted (not stale Proved!), got ${findFn(jD2, "Deep.E", "e")?.status}`);
    }
    // -------------------------------------------------------------------------
    // 10. H1 regression: `Z <- A (assume "tcb-x") <- B (new)` warm verify MUST
    //     report `B.g` as `ProvedModulo` with `tcb-x` on the VERY FIRST warm run!
    // -------------------------------------------------------------------------
    {
      const makeZ = (body: string): string => `module H1.Z
realm shared
pub fn z(x: Int) -> Int
  requires x >= 0
  requires x < 100
= ${body}

summary rule "z" for z {
  result == x + 1
}
`;
      const modA = `module H1.A
realm shared
import H1.Z
pub fn f(x: Int) -> Int
  requires x >= 0
  requires x < 100
= {
  let _ = assume("tcb-x") true
  Z.z(x: x)
}

summary rule "f" for f {
  result == x + 1
}
`;
      const modB = `module H1.B
realm shared
import H1.A
pub fn g(x: Int) -> Int
  requires x >= 0
  requires x < 100
= A.f(x: x)

summary rule "g" for g {
  result == x + 1
}
`;
      const h1Proj = writeProj(join(work, "h1_launder"), {
        "src/H1/Z.tt": makeZ("x + 1"),
        "src/H1/A.tt": modA,
      });

      const jH1Cold = verify(h1Proj);
      check(findFn(jH1Cold, "H1.A", "f")?.status === "ProvedModulo", "10/h1 cold A.f ProvedModulo");
      check(findFn(jH1Cold, "H1.A", "f")?.assumedDeps.includes("tcb-x"), "10/h1 cold A.f has tcb-x");

      // Warm edit: edit ONLY Z's body + add NEW uncached module B importing A!
      writeProj(h1Proj, {
        "src/H1/Z.tt": makeZ("(x + 1) + 0"),
        "src/H1/B.tt": modB,
      });

      const jH1Warm1 = compare(h1Proj);
      const bg1 = findFn(jH1Warm1, "H1.B", "g");
      check(jH1Warm1.report.allProved === false, "10/h1 warm1 allProved must be false");
      check(
        bg1?.status === "ProvedModulo",
        `10/h1 warm1 B.g MUST be ProvedModulo on VERY FIRST warm run (not laundered Proved!), got ${JSON.stringify(bg1)}`,
      );
      check(
        bg1?.assumedDeps.includes("tcb-x"),
        `10/h1 warm1 B.g MUST carry tcb-x in assumedDeps, got ${JSON.stringify(bg1?.assumedDeps)}`,
      );

      check(!compare(h1Proj).ok, "assumed dependencies remain unproved on repeated verification");
    }
    // -------------------------------------------------------------------------
    // 11. H2 regression: warm incremental JS build invalidates downstream when
    //     a `pub cap` op's `uses` changes OR a `pub layer` becomes scoped!
    // -------------------------------------------------------------------------
    {
      const makeCapMod = (opUses: string, layerHdr: string): string => `module H2.CapMod
realm server

pub cap T in realm server

pub cap C in realm server {
  pub fn d() -> Int${opUses}
}

${layerHdr} provides { C } = provide {
  C: {
    d: fn() => 42,
  },
}
`;
      const useMod = `module H2.UseMod
realm server
import H2.CapMod

pub fn call_d() -> Int uses { CapMod.C } = CapMod.C.d()

pub export fn run_it() -> Int = with_layer(CapMod.L, fn() => call_d())
`;
      const h2Proj = writeProj(join(work, "h2_cap_layer"), {
        "src/H2/CapMod.tt": makeCapMod("", "pub layer L"),
        "src/H2/UseMod.tt": useMod,
      });
      const h2Out = join(work, "h2_out");
      const h2Cache = join(work, "h2_cache");

      const bCold = runBin(binPath, ["build", "--js", "--cache-dir", h2Cache, "--out", h2Out, h2Proj]);
      check(bCold.status === 0, `11/h2 cold build failed: ${bCold.stdout}\n${bCold.stderr}`);

      // Edit 1: add `uses { T }` to `C.d` without editing UseMod -> warm build MUST fail (re-check UseMod)!
      writeProj(h2Proj, {
        "src/H2/CapMod.tt": makeCapMod(" uses { T }", "pub layer L"),
      });
      const bCapEdit = runBin(binPath, ["build", "--js", "--cache-dir", h2Cache, "--out", h2Out, h2Proj]);
      check(
        bCapEdit.status !== 0,
        `11/h2 warm build after Cap op uses edit MUST invalidate UseMod and fail, got rc=0: ${bCapEdit.stdout}`,
      );

      // Restore valid baseline and warm cache
      writeProj(h2Proj, {
        "src/H2/CapMod.tt": makeCapMod("", "pub layer L"),
      });
      const bRestore = runBin(binPath, ["build", "--js", "--cache-dir", h2Cache, "--out", h2Out, h2Proj]);
      check(bRestore.status === 0, `11/h2 restore build failed: ${bRestore.stdout}\n${bRestore.stderr}`);

      // Edit 2: make `pub layer L` scoped `(scope: Scope(r))` without editing UseMod -> warm build MUST fail!
      writeProj(h2Proj, {
        "src/H2/CapMod.tt": makeCapMod("", "pub layer L(scope: Scope(r))"),
      });
      const bLayerEdit = runBin(binPath, ["build", "--js", "--cache-dir", h2Cache, "--out", h2Out, h2Proj]);
      check(
        bLayerEdit.status !== 0,
        `11/h2 warm build after Layer scoped-ness edit MUST invalidate UseMod and fail, got rc=0: ${bLayerEdit.stdout}`,
      );
    }

    // -------------------------------------------------------------------------
    // 12. M1 regression: `tautc lock --allow-unpinned-std` MUST be rejected
    //     with `StdlibIntegrityError` (exit 1), matching `tautc audit` and `--ci`!
    // -------------------------------------------------------------------------
    {
      const rLock = runBin(binPath, ["lock", "--allow-unpinned-std", "--json", proj]);
      const lockAll = `${rLock.stdout}\n${rLock.stderr}`;
      check(
        rLock.status === 1 && lockAll.includes("StdlibIntegrityError"),
        `12/m1 tautc lock --allow-unpinned-std must fail with StdlibIntegrityError (rc=1), got rc=${rLock.status}: ${lockAll}`,
      );
    }

    const zombies = countZombieZ3();
    check(zombies === 0, `Detected ${zombies} lingering zombie z3 process(es)`);

    console.log(
      JSON.stringify(
        {
          status: "PASS",
          runtime: engine,
          checks,
          zombieZ3: zombies,
        },
        null,
        2,
      ),
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main();
