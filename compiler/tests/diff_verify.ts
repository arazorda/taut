/**
 * Phase 2 Milestone 2.6 Part A — End-to-End Verification & Anti-Gaming Suite (`diff_verify.ts`)
 *
 * Covers every Phase 2 exit-gate requirement from SPEC.md §8 across Bun and Node:
 *   1. All 4 L3 cores (`ledger.tt`, `inventory.tt`, `invoice.tt`, `checkout_machine.tt`)
 *      bare `Proved` L3 (default, `--z3-only`, `--ci`), differential check of the 3 frozen
 *      cores against frozen `phase0/0b-verify`, and 5-seed Z3 stability (0, 1, 7, 42, 999).
 *   2. Full adversarial verifier suite (overflow, div-by-zero, array OOB, `Array.MAX_LEN`,
 *      domain bound, decimal div-by-zero, `ContractWD`, `MissingDecreases`, non-decreasing
 *      `decreases`, `NegativeRecursion`, escaping recursive `Tot` closure, circular
 *      `spec fn`/`proof fn`/`proof law`, `Vacuous`, unreachable `Ok`, `Underdetermined`,
 *      `SpecMirrorsBody`, `ModularSpecGap`, and transitive `ProvedModulo` taint).
 *   3. Contract lockfile (`tautc lock`: deterministic write, `--check` match/drift/malformed,
 *      private helper `uses` non-churn) & strict `Equivalent`-only semantic `tautc audit --diff --z3`
 *      (`AUTO-APPROVED` single/multi-module refactors + `BLOCKED` reason checks).
 *   4. Mutation testing (`tautc mutate-spec`: 100% kill on `ledger`/`inventory`, weak-spec
 *      survivor, broken baseline returning `0/0` rather than fake `100%`).
 *   5. `.tmi` FP#7 proof cache, unforgeable `--ci`, cross-module transitive invalidation, and
 *      `tautc build --js --verified` (emits runnable JS on bare `Proved` L3; refuses with 0 `.mjs`
 *      on unproved and `ProvedModulo` modules).
 *   6. Cleanup of all `/tmp/` scratch directories + assertion of 0 lingering zombie `z3` processes.
 *
 * Usage:
 *   bun run compiler/tests/diff_verify.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_verify.ts [--bin <path-to-tautc>]
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";
import { typecheckModule } from "../../phase0/0a-kernel/src/typecheck.ts";
import { verifyModule as verifyModuleP0 } from "../../phase0/0b-verify/src/vcgen.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const LEDGER_PATH = resolve(REPO_ROOT, "phase0/0b-verify/cores/ledger.tt");
const INVENTORY_PATH = resolve(REPO_ROOT, "phase0/0b-verify/cores/inventory.tt");
const INVOICE_PATH = resolve(REPO_ROOT, "phase0/0b-verify/cores/invoice.tt");
const CHECKOUT_PATH = resolve(__dirname, "phase2_cores/checkout_machine.tt");

interface CmdResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

interface VcJson {
  id: string;
  kind: string;
  passed: boolean;
  dischargedBy: string;
  durationMs: number;
  modularSpecGap?: boolean;
}

interface FnVerifyJson {
  fnName: string;
  status: string;
  vacuity: { passed: boolean };
  okReachable: { passed: boolean };
  determinacy: { status: string; differences: string[] };
  specMirrorsBody: { mirrorsBody: boolean; hasIndependentEnsures: boolean };
  assumedDeps: string[];
  unverifiedDeps: string[];
  modularSpecGaps: string[];
  vcs: VcJson[];
}

interface ModVerifyJson {
  module: string;
  level: string;
  allProved: boolean;
  z3Version: string;
  totalDurationMs: number;
  functions: FnVerifyJson[];
}

interface ProjectVerifyJson {
  allProved: boolean;
  z3Version: string;
  totalDurationMs: number;
  modules: ModVerifyJson[];
  cache_hits?: number;
}

interface DiffFnJson {
  module: string;
  fnName: string;
  verdict: string;
  preconditionRelation: string;
  postconditionRelation: string;
  blockReasons: string[];
  summary: string;
}

interface SemanticDiffJson {
  verdict: string;
  totalDurationMs: number;
  functions: DiffFnJson[];
}

interface MutateJson {
  module: string;
  total: number;
  killed: number;
  survived: number;
  killRatePct: number;
  totalDurationMs: number;
}

function parseBinArg(argv: string[]): string {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--bin" && i + 1 < argv.length) return resolve(argv[i + 1]!);
    if (a.startsWith("--bin=")) return resolve(a.slice(6));
    if (!a.startsWith("-")) return resolve(a);
  }
  const defaultBin = resolve(REPO_ROOT, "compiler/target/release/tautc");
  if (existsSync(defaultBin)) return defaultBin;
  throw new Error(
    "Missing tautc binary path. Usage: bun|node compiler/tests/diff_verify.ts [--bin <path-to-tautc>]",
  );
}

function runBin(binPath: string, args: string[], input?: string): CmdResult {
  const r = spawnSync(binPath, args, {
    input,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 15000,
  });
  return {
    status: r.status,
    signal: r.signal,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

function parseJson<T>(res: CmdResult, label: string): T {
  const txt = res.stdout.trim();
  if (txt.length === 0) {
    throw new Error(`${label}: empty stdout (exit=${res.status}, stderr=${res.stderr.slice(0, 400)})`);
  }
  try {
    return JSON.parse(txt) as T;
  } catch (e) {
    throw new Error(`${label}: invalid JSON (${String(e)}): ${txt.slice(0, 400)}`);
  }
}

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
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

function findFn(rep: ProjectVerifyJson, fnName: string): FnVerifyJson | undefined {
  for (const m of rep.modules) {
    for (const f of m.functions) {
      if (f.fnName === fnName) return f;
    }
  }
  return undefined;
}

function countZombieZ3(): number {
  const r = spawnSync("ps", ["-eo", "pid,ppid,comm"], { encoding: "utf8" });
  if (r.status !== 0 || !r.stdout.trim()) return 0;
  const children = new Map<number, number[]>();
  const commByPid = new Map<number, string>();
  for (const line of r.stdout.trim().split("\n").slice(1)) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const comm = m[3]!.trim();
    commByPid.set(pid, comm);
    const list = children.get(ppid);
    if (list) list.push(pid);
    else children.set(ppid, [pid]);
  }
  let count = 0;
  const stack = [...(children.get(process.pid) ?? [])];
  const seen = new Set<number>();
  while (stack.length > 0) {
    const pid = stack.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const comm = commByPid.get(pid) ?? "";
    const base = comm.split("/").pop() ?? comm;
    if (base === "z3") count++;
    const kids = children.get(pid);
    if (kids) stack.push(...kids);
  }
  return count;
}

function findMjsFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) out.push(...findMjsFiles(p));
    else if (ent.name.endsWith(".mjs")) out.push(p);
  }
  return out;
}

async function main(): Promise<void> {
  const binPath = parseBinArg(process.argv.slice(2));
  const started = performance.now();
  const work = mkdtempSync(join(tmpdir(), "taut-diff-verify-"));
  let passed = 0;
  const sectionMs: Record<string, number> = {};

  function check(name: string, fn: () => void): void {
    fn();
    passed++;
  }

  async function checkAsync(name: string, fn: () => Promise<void>): Promise<void> {
    await fn();
    passed++;
  }

  function runSingle(name: string, src: string, extraArgs: string[] = []): { res: CmdResult; json: ProjectVerifyJson } {
    const dir = join(work, "adv_" + name.replace(/[^a-zA-Z0-9_]/g, "_"));
    const modMatch = /^module\s+([A-Za-z0-9_.]+)/m.exec(src);
    const modRel = modMatch ? `src/${modMatch[1]!.replace(/\./g, "/")}.tt` : "src/Test/Mod.tt";
    const file = join(dir, modRel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, src, "utf8");
    const res = runBin(binPath, ["verify", "--no-cache", "--json", ...extraArgs, file]);
    const json = parseJson<ProjectVerifyJson>(res, `verify(${name})`);
    return { res, json };
  }

  function runTypecheck(name: string, src: string): { res: CmdResult; ok: boolean; codes: string[] } {
    const res = runBin(binPath, ["__diff-typecheck", "--stdin"], src);
    const j = parseJson<{ ok: boolean; diagnostics: { code: string; message: string }[] }>(
      res,
      `typecheck(${name})`,
    );
    return { res, ok: j.ok, codes: j.diagnostics.map((d) => d.code) };
  }

  try {
    // =========================================================================
    // Section 1: All 4 L3 Cores + Frozen Phase 0B Differential + 5-Seed Stability
    // =========================================================================
    const s1 = performance.now();
    const coreEntries = [
      { id: "ledger", path: LEDGER_PATH, fns: ["transfer"], mirror: true },
      { id: "inventory", path: INVENTORY_PATH, fns: ["reserve"], mirror: true },
      { id: "invoice", path: INVOICE_PATH, fns: ["compute_totals"], mirror: false },
      { id: "checkout_machine", path: CHECKOUT_PATH, fns: ["init", "update"], mirror: false },
    ];

    for (const c of coreEntries) {
      check(`core/${c.id}/default`, () => {
        const res = runBin(binPath, ["verify", "--no-cache", "--json", c.path]);
        assert(res.status === 0, `${c.id} default exit=${res.status}: ${res.stdout.slice(0, 300)}`);
        const j = parseJson<ProjectVerifyJson>(res, `core/${c.id}/default`);
        assert(j.allProved === true, `${c.id} allProved must be true`);
        for (const fnName of c.fns) {
          const f = findFn(j, fnName);
          assert(f !== undefined, `${c.id}: missing fn ${fnName}`);
          assert(f!.status === "Proved", `${c.id}.${fnName}: expected Proved, got ${f!.status}`);
          assert(f!.vacuity.passed === true, `${c.id}.${fnName}: vacuity failed`);
          assert(f!.okReachable.passed === true, `${c.id}.${fnName}: okReachable failed`);
          if (c.id !== "checkout_machine") {
            assert(f!.determinacy.status === "Complete", `${c.id}.${fnName}: expected Complete determinacy`);
          }
          if (c.mirror) {
            assert(f!.specMirrorsBody.mirrorsBody === true, `${c.id}.${fnName}: expected mirrorsBody=true`);
            assert(
              f!.specMirrorsBody.hasIndependentEnsures === true,
              `${c.id}.${fnName}: expected hasIndependentEnsures=true`,
            );
          }
        }
      });

      check(`core/${c.id}/z3-only-and-ci`, () => {
        for (const flag of ["--z3-only", "--ci"]) {
          const res = runBin(binPath, ["verify", flag, "--no-cache", "--json", c.path]);
          assert(res.status === 0, `${c.id} ${flag} exit=${res.status}: ${res.stdout.slice(0, 300)}`);
          const j = parseJson<ProjectVerifyJson>(res, `core/${c.id}/${flag}`);
          assert(j.allProved === true, `${c.id} ${flag} allProved must be true`);
          if (flag === "--z3-only" || flag === "--ci") {
            for (const m of j.modules) {
              for (const f of m.functions) {
                for (const vc of f.vcs) {
                  assert(
                    vc.dischargedBy !== "octagon",
                    `${c.id} ${flag}: VC ${vc.id} must not be discharged by octagon`,
                  );
                }
              }
            }
          }
        }
      });

      check(`core/${c.id}/5-seeds`, () => {
        for (const seed of [0, 1, 7, 42, 999]) {
          const res = runBin(binPath, ["verify", "--no-cache", "--seed", String(seed), "--json", c.path]);
          assert(res.status === 0, `${c.id} seed=${seed} exit=${res.status}`);
          const j = parseJson<ProjectVerifyJson>(res, `core/${c.id}/seed=${seed}`);
          assert(j.allProved === true, `${c.id} seed=${seed} allProved must be true`);
        }
      });
    }

    // Differential check against frozen Phase 0B verifier (read-only)
    for (const c of coreEntries.slice(0, 3)) {
      await checkAsync(`core/${c.id}/diff-phase0b`, async () => {
        const src = readFileSync(c.path, "utf8");
        const ast = parseModule(src, c.path);
        const mod = typecheckModule(ast);
        const p0 = await verifyModuleP0(mod);
        assert(p0.allProved === true, `Phase 0B ${c.id} should be allProved`);
        const res = runBin(binPath, ["verify", "--no-cache", "--json", c.path]);
        const j = parseJson<ProjectVerifyJson>(res, `diff-p0b/${c.id}`);
        assert(j.allProved === p0.allProved, `${c.id} allProved mismatch vs Phase 0B`);
        for (const p0Fn of p0.functions) {
          const natFn = findFn(j, p0Fn.fnName);
          assert(natFn !== undefined, `${c.id}: native missing fn ${p0Fn.fnName}`);
          assert(natFn!.status === p0Fn.status, `${c.id}.${p0Fn.fnName}: status ${natFn!.status} vs Phase 0B ${p0Fn.status}`);
          assert(
            natFn!.determinacy.status === p0Fn.determinacy.status,
            `${c.id}.${p0Fn.fnName}: determinacy ${natFn!.determinacy.status} vs Phase 0B ${p0Fn.determinacy.status}`,
          );
        }
      });
    }
    sectionMs.cores = Math.round(performance.now() - s1);

    // =========================================================================
    // Section 2: Full Adversarial Verifier Suite
    // =========================================================================
    const s2 = performance.now();

    check("adv/int-overflow", () => {
      const { res, json } = runSingle(
        "int_overflow",
        `module Adv.Overflow\nlevel L2\nrealm shared\npub fn boom(x: Int) -> Int = x + 1\n`,
      );
      assert(res.status !== 0 && !json.allProved, "IntOverflow must fail");
      const f = findFn(json, "boom")!;
      assert(f.vcs.some((v) => !v.passed && v.kind === "IntOverflow"), `expected failed IntOverflow VC, got ${JSON.stringify(f.vcs)}`);
    });

    check("adv/div-by-zero", () => {
      const { res, json } = runSingle(
        "div_by_zero",
        `module Adv.DivZero\nlevel L2\nrealm shared\npub fn d(x: Int, y: Int) -> Int = x / y\n`,
      );
      assert(res.status !== 0 && !json.allProved, "DivByZero must fail");
      const f = findFn(json, "d")!;
      assert(f.vcs.some((v) => !v.passed && v.kind === "DivByZero"), `expected failed DivByZero VC, got ${JSON.stringify(f.vcs)}`);
    });

    check("adv/array-bounds", () => {
      const { res, json } = runSingle(
        "array_bounds",
        `module Adv.ArrOob\nlevel L2\nrealm shared\nimport Core.Array\npub fn first(xs: Array(Int)) -> Int = Array.get(xs, 0)\n`,
      );
      assert(res.status !== 0 && !json.allProved, "ArrayBounds must fail");
      const f = findFn(json, "first")!;
      assert(f.vcs.some((v) => !v.passed && v.kind === "ArrayBounds"), `expected failed ArrayBounds VC, got ${JSON.stringify(f.vcs)}`);
    });

    check("adv/array-max-len", () => {
      const { res, json } = runSingle(
        "array_max_len",
        `module Adv.ArrMax\nlevel L2\nrealm shared\nimport Core.Array\npub fn push_it(xs: Array(Int)) -> Array(Int) = Array.push(xs, value: 1)\n`,
      );
      assert(res.status !== 0 && !json.allProved, "ArrayMaxLen must fail");
      const f = findFn(json, "push_it")!;
      assert(f.vcs.some((v) => !v.passed && v.kind === "ArrayMaxLen"), `expected failed ArrayMaxLen VC, got ${JSON.stringify(f.vcs)}`);
    });

    check("adv/domain-bound-transfer-mutant", () => {
      const ledgerSrc = readFileSync(LEDGER_PATH, "utf8");
      const mutant = ledgerSrc.replace("  if from.balance < amount {", "  if false {");
      assert(mutant !== ledgerSrc, "mutant replace failed");
      const { res, json } = runSingle("domain_bound", mutant);
      assert(res.status !== 0 && !json.allProved, "DomainBound mutant must fail");
      const f = findFn(json, "transfer")!;
      assert(f.status === "Refuted", `expected Refuted, got ${f.status}`);
      assert(f.vcs.some((v) => !v.passed && v.kind === "DomainBound"), "expected failed DomainBound VC");
    });

    check("adv/decimal-div-by-zero", () => {
      const { res, json } = runSingle(
        "decimal_div_zero",
        `module Adv.DecDiv\nlevel L2\nrealm shared\nimport Core.Decimal\npub fn dd(a: Decimal53(2), b: Decimal53(2)) -> Decimal53(2) = {\n  Decimal.div(a, divisor: b, to: 2, round: HalfEven)\n}\n`,
      );
      assert(res.status !== 0 && !json.allProved, "Decimal div-by-zero must fail");
      const f = findFn(json, "dd")!;
      assert(f.vcs.some((v) => !v.passed && (v.kind === "DivByZero" || v.kind === "DomainBound")), `expected failed DivByZero/DomainBound, got ${JSON.stringify(f.vcs)}`);
    });

    check("adv/contract-wd", () => {
      const { res, json } = runSingle(
        "contract_wd",
        `module Adv.Wd\nlevel L3\nrealm shared\npub fn f(x: Int) -> Int\n  ensures match outcome { Ok(_) => (1 / x) - (1 / x) == 0, Fail(_) => false }\n= x\n`,
      );
      assert(res.status !== 0 && !json.allProved, "unguarded ContractWD must fail");
      const f = findFn(json, "f")!;
      assert(f.vcs.some((v) => !v.passed && v.kind === "ContractWD"), `expected failed ContractWD VC, got ${JSON.stringify(f.vcs)}`);
    });

    check("adv/missing-decreases-direct-and-mutual", () => {
      const tc1 = runTypecheck("miss_dec_dir", `module Adv.M1\nlevel L3\nrealm shared\npub fn loop(n: Int) -> Int = loop(n: n)\n`);
      assert(!tc1.ok && tc1.codes.includes("MissingDecreases"), `expected MissingDecreases, got ${tc1.codes}`);
      const tc2 = runTypecheck(
        "miss_dec_mut",
        `module Adv.M2\nlevel L3\nrealm shared\npub fn a(n: Int) -> Int = b(n: n)\npub fn b(n: Int) -> Int = a(n: n)\n`,
      );
      assert(!tc2.ok && tc2.codes.includes("MissingDecreases"), `expected mutual MissingDecreases, got ${tc2.codes}`);
    });

    check("adv/non-decreasing-termination", () => {
      const { res, json } = runSingle(
        "non_decreasing",
        `module Adv.Term\nlevel L3\nrealm shared\npub fn bad(n: Int) -> Int\n  requires n >= 0\n  decreases n\n= {\n  if n == 0 { 0 } else { bad(n: n) }\n}\n`,
      );
      assert(res.status !== 0 && !json.allProved, "non-decreasing decreases must fail");
      const f = findFn(json, "bad")!;
      assert(f.vcs.some((v) => !v.passed && (v.kind === "Decreases" || v.kind === "Termination")), `expected failed Decreases/Termination VC, got ${JSON.stringify(f.vcs)}`);
    });

    check("adv/negative-recursion", () => {
      const tc = runTypecheck("neg_rec", `module Adv.Neg\nlevel L3\nrealm shared\npub type Bad = | Mk(fn(Bad) -> Int)\n`);
      assert(!tc.ok && tc.codes.includes("NegativeRecursion"), `expected NegativeRecursion, got ${tc.codes}`);
    });

    check("adv/escaping-recursive-tot-closure", () => {
      const tc = runTypecheck(
        "esc_rec",
        `module Adv.Esc\nlevel L3\nrealm shared\npub fn f(n: Int) -> Int decreases n = {\n  if n <= 0 { 0 } else { f(n: n - 1) }\n}\npub fn g() -> fn(Int) -> Int = f\n`,
      );
      assert(!tc.ok && tc.codes.includes("RecursiveFnAsValueForbidden"), `expected RecursiveFnAsValueForbidden, got ${tc.codes}`);
    });

    check("adv/circular-spec-proof-law", () => {
      const tcS = runTypecheck("cyc_spec", `module Adv.CS\nlevel L1\nrealm shared\nspec fn s(x: Int) -> Int = s(x: x) + 1\n`);
      assert(!tcS.ok && tcS.codes.includes("MissingDecreases"), `spec cycle: ${tcS.codes}`);
      const tcP = runTypecheck("cyc_proof", `module Adv.CP\nlevel L3\nrealm shared\nproof fn p(x: Int) -> () = p(x: x)\n`);
      assert(!tcP.ok && tcP.codes.includes("MissingDecreases"), `proof cycle: ${tcP.codes}`);
      const tcL = runTypecheck(
        "cyc_law",
        `module Adv.CL\nlevel L3\nrealm shared\nproof law a(x: Int) ensures b(x: x)\nproof law b(x: Int) ensures a(x: x)\n`,
      );
      assert(!tcL.ok && tcL.codes.includes("MissingDecreases"), `law cycle: ${tcL.codes}`);
    });

    check("adv/vacuous-requires", () => {
      const { res, json } = runSingle(
        "vacuous",
        `module Adv.Vac\nlevel L3\nrealm shared\npub fn f(x: Int) -> Int\n  requires x > 10\n  requires x < 0\n  ensures match outcome { Ok(r) => r == x, Fail(_) => false }\n= x\n`,
      );
      assert(res.status !== 0 && !json.allProved, "vacuous requires must fail");
      const f = findFn(json, "f")!;
      assert(f.status === "Vacuous" || !f.vacuity.passed, `expected Vacuous, got ${JSON.stringify(f)}`);
    });

    check("adv/unreachable-ok", () => {
      const { json } = runSingle(
        "unreach_ok",
        `module Adv.UnreachOk\nlevel L3\nrealm shared\npub error E = | Neg\npub fn f(x: Int) -> Int\n  fails E\n  requires x < 0\n  ensures match outcome { Ok(r) => r == x, Fail(Neg) => true }\n= {\n  if x < 0 { fail Neg }\n  x\n}\n`,
      );
      const f = findFn(json, "f")!;
      assert(f.okReachable.passed === false, `expected okReachable=false, got ${JSON.stringify(f.okReachable)}`);
    });

    check("adv/underdetermined-complete", () => {
      const { res, json } = runSingle(
        "underdetermined",
        `module Adv.Undet\nlevel L3\nrealm shared\npub struct Box {\n  a: Int,\n  b: Int,\n}\n@complete\npub fn bump(x: Box) -> Box\n  requires x.a < 100\n  ensures match outcome { Ok(r) => r.a == x.a + 1, Fail(_) => false }\n= Box { ..x, a: x.a + 1 }\n`,
      );
      assert(res.status !== 0 && !json.allProved, "underdetermined @complete must fail");
      const f = findFn(json, "bump")!;
      assert(f.determinacy.status !== "Complete", `expected non-Complete determinacy, got ${JSON.stringify(f.determinacy)}`);
    });

    check("adv/modular-spec-gap-vs-complete", () => {
      const weak = runSingle(
        "msg_weak",
        `module Adv.Msg\nlevel L3\nrealm shared\npub fn weak_rec(n: Int) -> Int\n  requires n >= 0\n  requires n < 10\n  decreases n\n  ensures match outcome { Ok(r) => r >= 0, Fail(_) => false }\n= if n == 0 { 1 } else { 1 + weak_rec(n: n - 1) }\npub fn caller(n: Int) -> Int\n  requires n >= 0\n  requires n < 10\n  ensures match outcome { Ok(r) => r > 0, Fail(_) => false }\n= weak_rec(n: n)\n`,
      );
      assert(weak.res.status !== 0 && !weak.json.allProved, "weak callee must fail caller");
      const cw = findFn(weak.json, "caller")!;
      assert(cw.modularSpecGaps.length > 0 || cw.vcs.some((v) => v.modularSpecGap === true), `expected modularSpecGap, got ${JSON.stringify(cw)}`);

      const strong = runSingle(
        "msg_strong",
        `module Adv.MsgOk\nlevel L3\nrealm shared\npub fn exact_callee(n: Int) -> Int\n  requires n >= 0\n  requires n < 10\n  ensures match outcome { Ok(r) => r == n + 1, Fail(_) => false }\n= n + 1\npub fn caller(n: Int) -> Int\n  requires n >= 0\n  requires n < 10\n  ensures match outcome { Ok(r) => r > 0, Fail(_) => false }\n= exact_callee(n: n)\n`,
      );
      assert(strong.res.status === 0 && strong.json.allProved, `complete callee must prove caller: ${JSON.stringify(strong.json)}`);
    });

    check("adv/proved-modulo-assume-direct-and-dep", () => {
      const dir = writeProj(join(work, "pm_proj"), {
        "src/Dep/A.tt": `module Dep.A\nlevel L3\nrealm shared\npub fn inc(x: Int) -> Int\n  requires x >= 0\n  requires x < 100\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= {\n  let _ = assume("tcb-a") true\n  x + 1\n}\n`,
        "src/Dep/B.tt": `module Dep.B\nlevel L3\nrealm shared\nimport Dep.A\npub fn use_inc(x: Int) -> Int\n  requires x >= 0\n  requires x < 100\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= A.inc(x: x)\n`,
      });
      const cacheDir = join(work, "pm_cache");
      const outDir = join(work, "pm_out");
      // Cold & warm verify must BOTH exit non-zero and never launder ProvedModulo -> Proved
      const vCold = runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", dir]);
      assert(vCold.status !== 0, "ProvedModulo cold verify must exit non-zero");
      const jCold = parseJson<ProjectVerifyJson>(vCold, "pm/cold");
      assert(!jCold.allProved, "ProvedModulo cold allProved must be false");
      const fA = findFn(jCold, "inc")!;
      assert(fA.status === "ProvedModulo", `expected Dep.A.inc ProvedModulo, got ${fA.status}`);
      const fB = findFn(jCold, "use_inc")!;
      assert(fB.status === "ProvedModulo", `expected Dep.B.use_inc ProvedModulo, got ${fB.status}`);

      const vWarm = runBin(binPath, ["verify", "--cache-dir", cacheDir, "--json", dir]);
      assert(vWarm.status !== 0, "ProvedModulo warm verify must exit non-zero");
      const jWarm = parseJson<ProjectVerifyJson>(vWarm, "pm/warm");
      const fAWarm = findFn(jWarm, "inc")!;
      const fBWarm = findFn(jWarm, "use_inc")!;
      assert(
        !jWarm.allProved && fAWarm.status === "ProvedModulo" && fBWarm.status === "ProvedModulo" && (jWarm.cache_hits ?? 0) === 2,
        `ProvedModulo warm hit must preserve ProvedModulo with cache_hits=2: ${vWarm.stdout}`,
      );

      // build --js --verified must refuse on BOTH cold and warm
      for (const phase of ["cold", "warm"]) {
        const b = runBin(binPath, ["build", "--js", "--verified", "--cache-dir", cacheDir, "--out", outDir, dir]);
        assert(b.status !== 0, `build --js --verified (${phase}) must refuse ProvedModulo`);
        assert(findMjsFiles(outDir).length === 0, `build --js --verified (${phase}) must emit 0 .mjs files`);
      }
    });
    sectionMs.adversarial = Math.round(performance.now() - s2);

    // =========================================================================
    // Section 3: Contract Lockfile (`tautc lock`) & Semantic Z3 `audit --diff`
    // =========================================================================
    const s3 = performance.now();

    check("lock/write-check-drift-malformed-private-uses", () => {
      const lockDir = writeProj(join(work, "lock_proj"), {
        "src/Demo/Lock.tt": `module Demo.Lock\nlevel L3\nrealm server\npub cap Audit in realm server\nfn priv(x: Int) -> Int uses {} = x\npub fn api(x: Int) -> Int\n  requires x >= 0\n  requires x < 100\n  ensures match outcome { Ok(r) => r == x, Fail(_) => false }\n= x\n`,
      });
      const lockPath = join(work, "demo.lock");
      const w1 = runBin(binPath, ["lock", "--out", lockPath, "--json", lockDir]);
      assert(w1.status === 0, `lock write failed: ${w1.stdout} ${w1.stderr}`);
      const lj1 = parseJson<{ ok: boolean; hash: string }>(w1, "lock/w1");
      assert(lj1.ok && lj1.hash.length === 64, "lock hash must be 64 hex chars");

      const ckOk = runBin(binPath, ["lock", "--check", "--out", lockPath, "--json", lockDir]);
      assert(ckOk.status === 0, `lock --check match failed: ${ckOk.stdout}`);

      // Determinism: rewrite same project -> exact same hash
      const lockPath2 = join(work, "demo2.lock");
      const w2 = runBin(binPath, ["lock", "--out", lockPath2, "--json", lockDir]);
      const lj2 = parseJson<{ ok: boolean; hash: string }>(w2, "lock/w2");
      assert(lj1.hash === lj2.hash, "lock hash must be deterministic");

      // Private helper `uses` change must NOT churn lockfile hash
      const lockPrivDir = writeProj(join(work, "lock_priv"), {
        "src/Demo/Lock.tt": `module Demo.Lock\nlevel L3\nrealm server\npub cap Audit in realm server\nfn priv(x: Int) -> Int uses { Audit } = x\npub fn api(x: Int) -> Int\n  requires x >= 0\n  requires x < 100\n  ensures match outcome { Ok(r) => r == x, Fail(_) => false }\n= x\n`,
      });
      const lockPrivPath = join(work, "demo_priv.lock");
      const wp = runBin(binPath, ["lock", "--out", lockPrivPath, "--json", lockPrivDir]);
      assert(wp.status === 0, `lock priv write failed: ${wp.stdout}`);
      const ljp = parseJson<{ hash: string }>(wp, "lock/priv");
      assert(lj1.hash === ljp.hash, `private helper uses must not churn lock hash (${lj1.hash} vs ${ljp.hash})`);

      // Drift on contract edit -> non-zero
      const lockDriftDir = writeProj(join(work, "lock_drift"), {
        "src/Demo/Lock.tt": `module Demo.Lock\nlevel L3\nrealm server\npub cap Audit in realm server\nfn priv(x: Int) -> Int uses {} = x\npub fn api(x: Int) -> Int\n  requires x >= 0\n  requires x < 200\n  ensures match outcome { Ok(r) => r == x, Fail(_) => false }\n= x\n`,
      });
      const ckDrift = runBin(binPath, ["lock", "--check", "--out", lockPath, "--json", lockDriftDir]);
      assert(ckDrift.status !== 0, "lock --check must fail on contract drift");

      // Malformed JSON -> non-zero
      const badLock = join(work, "bad.lock");
      writeFileSync(badLock, "{not valid json", "utf8");
      const ckBad = runBin(binPath, ["lock", "--check", "--out", badLock, "--json", lockDir]);
      assert(ckBad.status !== 0, "lock --check must fail on malformed JSON");
      const jBad = parseJson<{ ok: boolean; status: string }>(ckBad, "lock/bad");
      assert(!jBad.ok && jBad.status === "invalid", `expected invalid status, got ${JSON.stringify(jBad)}`);
    });

    function runDiffCase(name: string, oldSrc: string, newSrc: string): { res: CmdResult; json: SemanticDiffJson } {
      const oldP = join(work, `diff_${name}_old.tt`);
      const newP = join(work, `diff_${name}_new.tt`);
      writeFileSync(oldP, oldSrc, "utf8");
      writeFileSync(newP, newSrc, "utf8");
      const res = runBin(binPath, ["audit", "--diff", oldP, "--z3", "--json", newP]);
      const json = parseJson<SemanticDiffJson>(res, `diff/${name}`);
      return { res, json };
    }

    const baseFn = (opts?: { header?: string; req?: string; ens?: string; body?: string; attrs?: string; extra?: string }) =>
      `module Demo.D\nlevel ${opts?.header ?? "L3\nrealm server"}\n${opts?.extra ?? ""}${opts?.attrs ?? ""}pub fn check_val(x: Int) -> Int\n${opts?.req ?? "  requires x >= 0\n  requires x <= 100\n"}${opts?.ens ?? "  ensures match outcome { Ok(r) => r == x, Fail(_) => false }\n"}= ${opts?.body ?? "x"}\n`;

    check("audit-diff/auto-approved-refactor", () => {
      const { res, json } = runDiffCase("eq", baseFn(), baseFn({ body: "x + 0" }));
      assert(res.status === 0 && json.verdict === "AUTO-APPROVED", `expected AUTO-APPROVED, got ${JSON.stringify(json)}`);
    });

    check("audit-diff/auto-approved-multimod", () => {
      const oDir = writeProj(join(work, "mm_diff_old"), {
        "src/Dep/A.tt": `module Dep.A\nlevel L3\nrealm shared\npub fn inc(x: Int) -> Int\n  requires x >= 0\n  requires x < 100\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= x + 1\n`,
        "src/Dep/B.tt": `module Dep.B\nlevel L3\nrealm shared\nimport Dep.A\npub fn run(x: Int) -> Int\n  requires x >= 0\n  requires x < 100\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= A.inc(x: x)\n`,
      });
      const nDir = writeProj(join(work, "mm_diff_new"), {
        "src/Dep/A.tt": `module Dep.A\nlevel L3\nrealm shared\npub fn inc(x: Int) -> Int\n  requires x >= 0\n  requires x < 100\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= (x + 1) + 0\n`,
        "src/Dep/B.tt": `module Dep.B\nlevel L3\nrealm shared\nimport Dep.A\npub fn run(x: Int) -> Int\n  requires x >= 0\n  requires x < 100\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= A.inc(x: x)\n`,
      });
      const res = runBin(binPath, ["audit", "--diff", oDir, "--z3", "--json", nDir]);
      const json = parseJson<SemanticDiffJson>(res, "diff/multimod");
      assert(res.status === 0 && json.verdict === "AUTO-APPROVED", `expected multimod AUTO-APPROVED, got ${JSON.stringify(json)}`);
    });

    const expectBlocked = (name: string, oldSrc: string, newSrc: string, expectedReason: string) => {
      check(`audit-diff/blocked-${name}`, () => {
        const { res, json } = runDiffCase(name, oldSrc, newSrc);
        assert(res.status !== 0 && json.verdict === "BLOCKED", `${name}: expected BLOCKED, got ${JSON.stringify(json)}`);
        const allReasons = json.functions.flatMap((f) => f.blockReasons);
        assert(
          allReasons.includes(expectedReason),
          `${name}: expected blockReason ${expectedReason}, got ${JSON.stringify(allReasons)}`,
        );
      });
    };

    expectBlocked("domain-widened", baseFn(), baseFn({ req: "  requires x >= 0\n  requires x <= 200\n" }), "DomainWidened");
    expectBlocked(
      "weakened",
      baseFn(),
      baseFn({ ens: "  ensures match outcome { Ok(r) => r >= 0, Fail(_) => false }\n" }),
      "Weakened",
    );
    expectBlocked(
      "strengthened",
      baseFn({ ens: "  ensures match outcome { Ok(r) => r >= 0, Fail(_) => false }\n" }),
      baseFn(),
      "Strengthened",
    );
    expectBlocked(
      "underdetermined-body",
      `module Demo.D\nlevel L3\nrealm server\npub struct S {\n  a: Int,\n  b: Int,\n}\npub fn upd(s: S) -> S\n  requires s.a < 100\n  ensures match outcome { Ok(r) => r.a == s.a + 1, Fail(_) => false }\n= S { ..s, a: s.a + 1 }\n`,
      `module Demo.D\nlevel L3\nrealm server\npub struct S {\n  a: Int,\n  b: Int,\n}\npub fn upd(s: S) -> S\n  requires s.a < 100\n  ensures match outcome { Ok(r) => r.a == s.a + 1, Fail(_) => false }\n= S { a: s.a + 1, b: 0 }\n`,
      "UnderdeterminedBodyChange",
    );
    expectBlocked("realm-widened", baseFn({ header: "L3\nrealm server" }), baseFn({ header: "L3\nrealm shared" }), "RealmWidened");
    expectBlocked("level-downgraded", baseFn({ header: "L3\nrealm server" }), baseFn({ header: "L2\nrealm server" }), "LevelDowngraded");
    expectBlocked(
      "evidence-downgraded",
      baseFn(),
      baseFn({ body: `{\n  let _ = assume("tcb") true\n  x\n}` }),
      "EvidenceDowngraded",
    );
    expectBlocked(
      "trust-increased-unchecked-export",
      `module Demo.D\nlevel L3\nrealm server\npub export fn check_val(x: Int) -> Int\n  requires x >= 0\n  requires x <= 100\n  ensures match outcome { Ok(r) => r == x, Fail(_) => false }\n= x\n`,
      `module Demo.D\nlevel L3\nrealm server\n@unchecked_export\npub export fn check_val(x: Int) -> Int\n  requires x >= 0\n  requires x <= 100\n  ensures match outcome { Ok(r) => r == x, Fail(_) => false }\n= x\n`,
      "TrustIncreased",
    );
    expectBlocked(
      "types-changed-adt",
      baseFn({ extra: `pub type Kind =\n  | A\n` }),
      baseFn({ extra: `pub type Kind =\n  | A\n  | B\n` }),
      "TypesChanged",
    );
    expectBlocked(
      "fn-added",
      baseFn(),
      baseFn() + `\npub fn extra_fn(y: Int) -> Int\n  requires y >= 0\n  requires y <= 10\n  ensures match outcome { Ok(r) => r == y, Fail(_) => false }\n= y\n`,
      "FunctionAdded",
    );
    expectBlocked(
      "fn-removed",
      baseFn() + `\npub fn extra_fn(y: Int) -> Int\n  requires y >= 0\n  requires y <= 10\n  ensures match outcome { Ok(r) => r == y, Fail(_) => false }\n= y\n`,
      baseFn(),
      "FunctionRemoved",
    );
    sectionMs.lockAndDiff = Math.round(performance.now() - s3);

    // =========================================================================
    // Section 4: Mutation Testing (`tautc mutate-spec`)
    // =========================================================================
    const s4 = performance.now();

    for (const [id, p] of [
      ["ledger", LEDGER_PATH],
      ["inventory", INVENTORY_PATH],
    ] as const) {
      check(`mutate/${id}-100pct`, () => {
        const res = runBin(binPath, ["mutate-spec", "--max-mutants", "12", "--json", p]);
        assert(res.status === 0, `mutate-spec ${id} exit=${res.status}: ${res.stdout.slice(0, 300)}`);
        const j = parseJson<MutateJson>(res, `mutate/${id}`);
        assert(j.total > 0 && j.survived === 0 && j.killRatePct === 100, `mutate ${id}: ${JSON.stringify(j)}`);
      });
    }

    check("mutate/weak-spec-survivor", () => {
      const f = join(work, "weak_mut.tt");
      writeFileSync(
        f,
        `module Mut.Weak\nlevel L3\nrealm shared\npub fn check_v(x: Int) -> Int\n  requires x >= 0\n  requires x < 10\n  ensures match outcome { Ok(r) => r >= 0, Fail(_) => false }\n= {\n  if x > 5 { x } else { x + 1 }\n}\n`,
        "utf8",
      );
      const res = runBin(binPath, ["mutate-spec", "--max-mutants", "8", "--json", f]);
      assert(res.status !== 0, "weak spec mutate-spec must exit non-zero");
      const j = parseJson<MutateJson>(res, "mutate/weak");
      assert(j.total > 0 && j.survived > 0, `expected surviving mutant, got ${JSON.stringify(j)}`);
    });

    check("mutate/broken-baseline-0-of-0", () => {
      const f = join(work, "bad_mut.tt");
      writeFileSync(
        f,
        `module Mut.Bad\nlevel L3\nrealm shared\npub fn bad(x: Int) -> Int\n  requires x >= 0\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= x\n`,
        "utf8",
      );
      const res = runBin(binPath, ["mutate-spec", "--max-mutants", "8", "--json", f]);
      assert(res.status !== 0, "broken baseline mutate-spec must exit non-zero");
      const j = parseJson<MutateJson>(res, "mutate/bad");
      assert(j.total === 0 && j.killed === 0 && j.killRatePct === 0, `expected 0/0 (never fake 100%), got ${JSON.stringify(j)}`);
    });
    sectionMs.mutate = Math.round(performance.now() - s4);

    // =========================================================================
    // Section 5: `.tmi` FP#7 Proof Cache, Unforgeable `--ci`, & `build --js --verified`
    // =========================================================================
    const s5 = performance.now();

    check("cache/fp7-cold-warm-z3only-ci", () => {
      const cdir = join(work, "fp7_cache");
      const c1 = parseJson<ProjectVerifyJson>(runBin(binPath, ["verify", "--cache-dir", cdir, "--json", INVENTORY_PATH]), "fp7/cold");
      assert(c1.allProved && (c1.cache_hits ?? -1) === 0, `expected cold cache_hits=0, got ${c1.cache_hits}`);

      const c2 = parseJson<ProjectVerifyJson>(runBin(binPath, ["verify", "--cache-dir", cdir, "--json", INVENTORY_PATH]), "fp7/warm");
      assert(c2.allProved && (c2.cache_hits ?? 0) === 1, `expected warm cache_hits=1, got ${c2.cache_hits}`);

      // --z3-only must reject octagon-cached proof!
      const c3 = parseJson<ProjectVerifyJson>(runBin(binPath, ["verify", "--z3-only", "--cache-dir", cdir, "--json", INVENTORY_PATH]), "fp7/z3only-cold");
      assert(c3.allProved && (c3.cache_hits ?? -1) === 0, `expected z3-only cache_hits=0 after octagon, got ${c3.cache_hits}`);

      const c4 = parseJson<ProjectVerifyJson>(runBin(binPath, ["verify", "--z3-only", "--cache-dir", cdir, "--json", INVENTORY_PATH]), "fp7/z3only-warm");
      assert(c4.allProved && (c4.cache_hits ?? 0) === 1, `expected z3-only warm cache_hits=1, got ${c4.cache_hits}`);

      // --ci must ALWAYS bypass local proof cache!
      const c5 = parseJson<ProjectVerifyJson>(runBin(binPath, ["verify", "--ci", "--cache-dir", cdir, "--json", INVENTORY_PATH]), "fp7/ci");
      assert(c5.allProved && (c5.cache_hits ?? -1) === 0, `expected --ci cache_hits=0, got ${c5.cache_hits}`);
    });

    check("cache/cross-mod-dep-degradation-and-verified-build", () => {
      const proj = writeProj(join(work, "xmod_fp7"), {
        "src/Dep/A.tt": `module Dep.A\nlevel L3\nrealm shared\npub fn inc(x: Int) -> Int\n  requires x >= 0\n  requires x < 100\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= x + 1\n`,
        "src/Dep/B.tt": `module Dep.B\nlevel L3\nrealm shared\nimport Dep.A\npub fn use_inc(x: Int) -> Int\n  requires x >= 0\n  requires x < 100\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= A.inc(x: x)\n`,
      });
      const cdir = join(work, "xmod_cache");
      const odir = join(work, "xmod_out");
      const v1 = parseJson<ProjectVerifyJson>(runBin(binPath, ["verify", "--cache-dir", cdir, "--json", proj]), "xmod/cold");
      assert(v1.allProved && (v1.cache_hits ?? -1) === 0, "xmod cold should prove with 0 hits");
      const v2 = parseJson<ProjectVerifyJson>(runBin(binPath, ["verify", "--cache-dir", cdir, "--json", proj]), "xmod/warm");
      assert(v2.allProved && (v2.cache_hits ?? 0) === 2, `xmod warm should have 2 hits, got ${v2.cache_hits}`);

      // build --js --verified + --ci emit runnable JS
      const bOk = runBin(binPath, ["build", "--js", "--verified", "--ci", "--cache-dir", cdir, "--out", odir, proj]);
      assert(bOk.status === 0, `verified --ci build failed: ${bOk.stderr || bOk.stdout}`);
      assert(findMjsFiles(odir).length >= 2, "verified build must emit .mjs files");

      // Degrade Dep.A to ProvedModulo -> both cold & warm must fail and emit 0 .mjs
      writeFileSync(
        join(proj, "src/Dep/A.tt"),
        `module Dep.A\nlevel L3\nrealm shared\npub fn inc(x: Int) -> Int\n  requires x >= 0\n  requires x < 100\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= {\n  let _ = assume("tcb") true\n  x + 1\n}\n`,
        "utf8",
      );
      const odirFail = join(work, "xmod_out_fail");
      const vd = runBin(binPath, ["verify", "--cache-dir", cdir, "--json", proj]);
      assert(vd.status !== 0, "degraded dep verify must fail");
      const vdWarm = runBin(binPath, ["verify", "--cache-dir", cdir, "--json", proj]);
      assert(vdWarm.status !== 0, "degraded dep warm verify must fail");
      const bd = runBin(binPath, ["build", "--js", "--verified", "--cache-dir", cdir, "--out", odirFail, proj]);
      assert(bd.status !== 0 && findMjsFiles(odirFail).length === 0, "degraded dep build --verified must fail with 0 .mjs");

      // Also verify unproved L3 module is refused by build --js --verified
      const unpDir = writeProj(join(work, "unp_proj"), {
        "src/Bad/B.tt": `module Bad.B\nlevel L3\nrealm shared\npub fn boom(x: Int) -> Int = x + 1\n`,
      });
      const odirUnp = join(work, "unp_out");
      const bu = runBin(binPath, ["build", "--js", "--verified", "--no-cache", "--out", odirUnp, unpDir]);
      assert(bu.status !== 0 && findMjsFiles(odirUnp).length === 0, "unproved build --verified must fail with 0 .mjs");
    });
    sectionMs.cacheAndBuild = Math.round(performance.now() - s5);

    // -----------------------------------------------------------------------
    // 6. Commit 108 External Freeze Audit Hardening Regressions
    // -----------------------------------------------------------------------
    const s6 = performance.now();
    const verifyOne = (name: string, src: string, modFile = "Mod.tt"): CmdResult => {
      const p = writeProj(join(work, `c108_${name}`), { [`src/${modFile}`]: src });
      return runBin(binPath, ["verify", "--no-cache", "--json", p]);
    };

    check("c108/standalone-if-fallthrough-1-div-0", () => {
      const r = verifyOne(
        "if_fall",
        `module C108.IfFall\nlevel L3\nrealm shared\npub fn f(x: Int) -> Int = {\n  if x == 0 { () }\n  1 / x\n}\n`,
        "C108/IfFall.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c108/if-fall");
      assert(r.status !== 0 && !j.allProved && findFn(j, "f")?.status !== "Proved", `standalone if fallthrough must not prove 1/x: ${r.stdout}`);
    });

    check("c108/smt-type-encoder-no-invariant-leak", () => {
      const r = verifyOne(
        "enc_leak",
        `module C108.EncLeak\nlevel L3\nrealm shared\nimport Core.Array\npub domain Small = Int in 0..=10\npub fn pair_leak(p: (Small, Small), q: (Int, Int)) -> Bool\n  ensures match outcome { Ok(b) => b, Fail(_) => false }\n= q.0 >= 0\npub fn arr_leak(a: Array(Small), b: Array(Int)) -> Bool\n  requires Array.len(b) > 0\n  ensures match outcome { Ok(r) => r, Fail(_) => false }\n= Array.get(b, 0) >= 0\n`,
        "C108/EncLeak.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c108/enc-leak");
      assert(j.modules.length === 1 && !j.allProved, `Small invariant must not leak onto (Int, Int) or Array(Int): ${r.stdout}`);
      assert(findFn(j, "pair_leak")?.status !== "Proved", "pair_leak must not be Proved");
      assert(findFn(j, "arr_leak")?.status !== "Proved", "arr_leak must not be Proved");
    });

    check("c108/decimal-div-mul-overflow", () => {
      const r = verifyOne(
        "dec",
        `module C108.Dec\nlevel L3\nrealm shared\nimport Core.Decimal\npub fn bad_div(a: Decimal53(2), b: Decimal53(2)) -> Decimal53(2)\n  requires b != 0.00d\n= Decimal.div(a, divisor: b, to: 2, round: HalfEven)\npub fn bad_mul_int(a: Decimal53(2), n: Int) -> Decimal53(2) = Decimal.mul_int(a, n)\npub fn bad_mul(a: Decimal53(2), b: Decimal53(2)) -> Decimal53(2) = Decimal.mul(a, b, to: 2, round: HalfEven)\n`,
        "C108/Dec.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c108/dec");
      assert(j.modules.length === 1 && !j.allProved, `unbounded Decimal ops must not prove: ${r.stdout}`);
      assert(findFn(j, "bad_div")?.status !== "Proved", "bad_div must not prove");
      assert(findFn(j, "bad_mul_int")?.status !== "Proved", "bad_mul_int must not prove");
      assert(findFn(j, "bad_mul")?.status !== "Proved", "bad_mul must not prove");
    });

    check("c108/int32-min-div-neg1-and-wrap-div-rem", () => {
      const r = verifyOne(
        "i32",
        `module C108.I32\nlevel L3\nrealm shared\npub fn i32_div(x: Int32, y: Int32) -> Int32\n  requires y != 0\n= x / y\npub fn wrap_div(x: WrapInt32, y: WrapInt32) -> WrapInt32 = x / y\npub fn wrap_rem(x: WrapInt32, y: WrapInt32) -> WrapInt32 = x % y\n`,
        "C108/I32.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c108/i32");
      assert(j.modules.length === 1 && !j.allProved, `Int32.MIN/-1 and WrapInt32 div/rem without guard must not prove: ${r.stdout}`);
      assert(findFn(j, "i32_div")?.status !== "Proved", "i32_div must catch INT32_MIN/-1");
      assert(findFn(j, "wrap_div")?.status !== "Proved", "wrap_div must catch y==0");
      assert(findFn(j, "wrap_rem")?.status !== "Proved", "wrap_rem must catch y==0");
    });

    check("c108/unmodelled-exprs-fail-closed-unknown", () => {
      const r = verifyOne(
        "unmod",
        `module C108.Unmod\nlevel L3\nrealm shared\nimport Core.Text\nimport Core.Array\npub fn u_text(s: Text) -> Int\n  ensures match outcome { Ok(r) => r == 0, Fail(_) => false }\n= Text.utf16_len(s)\npub fn u_count(xs: Array(Int)) -> Int\n  ensures match outcome { Ok(r) => r == 0, Fail(_) => false }\n= Array.count_by(xs, fn(x) => x > 0)\npub fn u_map(xs: Array(Int)) -> Array(Int) = Array.map(xs, fn(x) => x + 1)\npub fn u_for(xs: Array(Int)) -> Int = {\n  for x in xs { () }\n  0\n}\n`,
        "C108/Unmod.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c108/unmod");
      assert(j.modules.length === 1 && !j.allProved, `unmodelled calls/exprs must fail closed: ${r.stdout}`);
      for (const fn of ["u_text", "u_count", "u_map", "u_for"]) {
        const st = findFn(j, fn)?.status;
        assert(st !== "Proved", `${fn} must not be Proved, got ${st}`);
      }
    });

    check("c108/index-and-array-set-oob", () => {
      const r = verifyOne(
        "arr_idx",
        `module C108.ArrIdx\nlevel L3\nrealm shared\nimport Core.Array\npub fn bad_idx(xs: Array(Int), i: Int) -> Int = xs[i]\npub fn bad_set(xs: Array(Int), i: Int) -> Array(Int) = Array.set(xs, i, value: 0)\n`,
        "C108/ArrIdx.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c108/arr-idx");
      assert(j.modules.length === 1, `arr-idx failed to load: ${r.stdout}`);
      assert(findFn(j, "bad_idx")?.status === "Refuted", `bad_idx must be Refuted: ${r.stdout}`);
      assert(findFn(j, "bad_set")?.status === "Refuted", `bad_set must be Refuted: ${r.stdout}`);
    });

    check("c108/fold-sum-by-and-nested-or", () => {
      const r = verifyOne(
        "fold",
        `module C108.Fold\nlevel L3\nrealm shared\nimport Core.Array\npub type Pair = | A | B\npub fn bad_fold_no_inv(xs: Array(Int)) -> Int =\n  Array.fold(xs, init: 0, step: fn(acc, x) => acc + (1 / x))\npub fn bad_sum_by(xs: Array(Int)) -> Int\n  ensures match outcome { Ok(_) => Array.sum_by(xs, fn(x) => 1 / x) >= 0, Fail(_) => false }\n= 0\npub fn distinct_sum_by(xs: Array(Int)) -> Int\n  requires Array.len(xs) == 1\n  ensures match outcome { Ok(_) => Array.sum_by(xs, fn(x) => -1) == Array.sum_by(xs, fn(x) => -2), Fail(_) => false }\n= 0\npub fn nested_or(p: (Pair, Int)) -> Int\n  ensures match outcome { Ok(r) => r == 1, Fail(_) => false }\n= match p {\n  (A | B, 0) => 1,\n  (A, _) => 1,\n  (B, _) => 2,\n}\n`,
        "C108/Fold.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c108/fold");
      assert(j.modules.length === 1, `fold failed to load: ${r.stdout}`);
      assert(findFn(j, "bad_fold_no_inv")?.status !== "Proved", "bad_fold_no_inv must not prove");
      assert(findFn(j, "bad_sum_by")?.status !== "Proved", "bad_sum_by must not prove");
      assert(findFn(j, "distinct_sum_by")?.status !== "Proved", "distinct_sum_by must not collide");
      assert(findFn(j, "nested_or")?.status !== "Proved", "nested_or alt B must not prove r==1");
    });

    check("c108/mutual-recursion-decreases-and-replay-guard", () => {
      const r = verifyOne(
        "mut_rec",
        `module C108.MutRec\nlevel L3\nrealm shared\npub fn ping(n: Int) -> Int\n  requires n >= 0\n  decreases n\n= if n == 0 { 0 } else { pong(n: n) }\npub fn pong(n: Int) -> Int\n  requires n >= 0\n  decreases n\n= if n == 0 { 0 } else { ping(n: n) }\n`,
        "C108/MutRec.tt",
      );
      assert(r.signal === null, `mutual recursion must not SIGSEGV/hang (signal=${r.signal})`);
      const j = parseJson<ProjectVerifyJson>(r, "c108/mut-rec");
      assert(j.modules.length === 1 && !j.allProved, `non-decreasing mutual recursion must fail: ${r.stdout}`);
    });

    check("c108/transitive-proved-modulo-and-refuted-lemma", () => {
      const r = verifyOne(
        "taint",
        `module C108.Taint\nlevel L3\nrealm shared\npub proof fn bad_lem(x: Int) -> ()\n  ensures x > x + 1\n= ()\npub fn h(x: Int) -> Int\n  requires x >= 0\n  requires x < 10\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= {\n  let _ = assume("tcb") true\n  x + 1\n}\npub fn g(x: Int) -> Int\n  requires x >= 0\n  requires x < 10\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= h(x: x)\npub fn f(x: Int) -> Int\n  requires x >= 0\n  requires x < 10\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= g(x: x)\npub fn uses_bad(x: Int) -> Int\n  ensures match outcome { Ok(r) => r > x + 1, Fail(_) => false }\n= {\n  use_lemma(bad_lem, x: x)\n  x\n}\n`,
        "C108/Taint.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c108/taint");
      assert(j.modules.length === 1, `taint failed to load: ${r.stdout}`);
      assert(findFn(j, "h")?.status === "ProvedModulo", `h must be ProvedModulo: ${r.stdout}`);
      assert(findFn(j, "g")?.status === "ProvedModulo", `g must inherit ProvedModulo: ${r.stdout}`);
      assert(findFn(j, "f")?.status === "ProvedModulo", `f must transitively inherit ProvedModulo: ${r.stdout}`);
      assert(findFn(j, "uses_bad")?.status !== "Proved", `caller of refuted lemma must not prove: ${r.stdout}`);
    });

    check("c108/invariants-inhabitation-wd-complete-and-comm", () => {
      const r = verifyOne(
        "attrs",
        `module C108.Attrs\nlevel L3\nrealm shared\npub domain Small = Int in 0..=10\npub struct Empty { v: Int } invariant false\npub struct BadWd { v: Int } invariant 1 / self.v == 1 / self.v\npub fn bad_let(x: Small) -> Int = {\n  let y: Small = x + 1\n  0\n}\npub fn bad_arr(x: Small) -> Array(Small) = [x + 1]\npub fn bad_tup(x: Small) -> (Small, Int) = (x + 1, 0)\n@complete\npub fn inc_no_ens(x: Int) -> Int = x\n@commutative\npub fn asym_req(a: Int, b: Int) -> Int\n  requires a >= 0\n  ensures match outcome { Ok(r) => r == a + b, Fail(_) => false }\n= a + b\n`,
        "C108/Attrs.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c108/attrs");
      assert(j.modules.length === 1 && !j.allProved, `invariant/inhabitation/WD/complete/commutative checks must fail: ${r.stdout}`);
      assert(findFn(j, "bad_let")?.status !== "Proved", "bad_let must catch DomainBound");
      assert(findFn(j, "bad_arr")?.status !== "Proved", "bad_arr must catch DomainBound");
      assert(findFn(j, "bad_tup")?.status !== "Proved", "bad_tup must catch DomainBound");
      assert(findFn(j, "inc_no_ens")?.status !== "Proved", "inc_no_ens must fail @complete");
      assert(findFn(j, "asym_req")?.status !== "Proved", "asym_req must fail @commutative requires symmetry");
    });

    check("c108/use-lemma-ghost-erasure-js-and-interp", () => {
      const proj = writeProj(join(work, "ul_proj"), {
        "src/UseLem.tt": `module UseLem\nlevel L3\nrealm shared\npub proof law add_comm(a: Int, b: Int)\n  ensures a + b == b + a\npub fn add_ok(a: Int, b: Int) -> Int\n  requires a >= 0\n  requires a < 100\n  requires b >= 0\n  requires b < 100\n  ensures match outcome { Ok(r) => r == a + b, Fail(_) => false }\n= {\n  use_lemma(add_comm(a: a, b: b))\n  use_lemma(add_comm, a: a, b: b)\n  a + b\n}\n`,
      });
      const odir = join(work, "ul_out");
      const b = runBin(binPath, ["build", "--js", "--verified", "--ci", "--no-cache", "--out", odir, proj]);
      assert(b.status === 0, `use_lemma verified build failed: ${b.stderr || b.stdout}`);
      const mjs = readFileSync(join(odir, "UseLem.mjs"), "utf8");
      assert(!mjs.includes("use_lemma"), "use_lemma must be erased from emitted JS");
      const rn = runBin(binPath, ["run", proj, "--fn", "UseLem.add_ok", "--args", JSON.stringify([{ k: "Int", v: "3" }, { k: "Int", v: "4" }]), "--json"]);
      assert(rn.status === 0 && rn.stdout.includes("\"7\""), `tautc run use_lemma failed: ${rn.status} ${rn.stdout} ${rn.stderr}`);
    });

    check("c108/audit-diff-ci-bypass-and-multi-mutate", () => {
      // 1. foreign fn lockfile/audit diff no crash + trust flip BLOCKED (valid syntax!)
      const ffiBase = writeProj(join(work, "ffi_base"), {
        "src/F.tt": `module F\nlevel L1\nrealm server\nforeign npm "foo" as Foo\nforeign fn Foo.bar(x: Int) -> Int\n  access read\n  idempotent true\n  timeout 1000\npub fn id(x: Int) -> Int = x\n`,
      });
      const ffiHead = writeProj(join(work, "ffi_head"), {
        "src/F.tt": `module F\nlevel L1\nrealm server\nforeign npm "foo" as Foo\nforeign fn Foo.bar(x: Int) -> Int\n  access write\n  idempotent false\n  timeout 5000\npub fn id(x: Int) -> Int = x\n`,
      });
      const fLk = runBin(binPath, ["lock", "--out", join(work, "ffi.lock"), "--json", ffiBase]);
      assert(fLk.status === 0, `foreign fn lock must succeed: ${fLk.stderr || fLk.stdout}`);
      const fDiff = runBin(binPath, ["audit", "--diff", ffiBase, "--z3", "--json", ffiHead]);
      assert(fDiff.status === 1, `foreign fn trust flip must be BLOCKED: ${fDiff.stdout}`);

      // 2. Module-level realm change on 0-pub-fn module -> BLOCKED
      const rmBase = writeProj(join(work, "rm_base"), {
        "src/Types.tt": `module Types\nlevel L3\nrealm client\npub struct S { x: Int }\n`,
      });
      const rmHead = writeProj(join(work, "rm_head"), {
        "src/Types.tt": `module Types\nlevel L3\nrealm server\npub struct S { x: Int }\n`,
      });
      const rmDiff = runBin(binPath, ["audit", "--diff", rmBase, "--z3", "--json", rmHead]);
      assert(rmDiff.status === 1, "0-pub-fn realm change must be BLOCKED");

      // 3. Export removal -> BLOCKED
      const exBase = writeProj(join(work, "ex_base"), {
        "src/E.tt": `module E\nlevel L3\nrealm shared\npub export fn f(x: Int) -> Int\n  requires x >= 0\n  requires x < 10\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= x + 1\n`,
      });
      const exHead = writeProj(join(work, "ex_head"), {
        "src/E.tt": `module E\nlevel L3\nrealm shared\npub fn f(x: Int) -> Int\n  requires x >= 0\n  requires x < 10\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= x + 1\n`,
      });
      const exDiff = runBin(binPath, ["audit", "--diff", exBase, "--z3", "--json", exHead]);
      assert(exDiff.status === 1, "export removal must be BLOCKED");

      // 4. --verified --ci codegen cache bypass (recompiled_modules non-empty!)
      const ciProj = writeProj(join(work, "ci_cg_proj"), {
        "src/C.tt": `module C\nlevel L3\nrealm shared\npub fn inc(x: Int) -> Int\n  requires x >= 0\n  requires x < 10\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= x + 1\n`,
      });
      const ciCache = join(work, "ci_cg_cache");
      const ciOut = join(work, "ci_cg_out");
      runBin(binPath, ["build", "--js", "--verified", "--cache-dir", ciCache, "--out", ciOut, ciProj]);
      const ciRes = parseJson<{ ok: boolean; recompiled_modules?: string[] }>(
        runBin(binPath, ["build", "--js", "--verified", "--ci", "--cache-dir", ciCache, "--out", ciOut, "--json", ciProj]),
        "c108/ci-bypass",
      );
      assert(ciRes.ok && (ciRes.recompiled_modules?.length ?? 0) >= 1, `--verified --ci must bypass codegen cache: ${JSON.stringify(ciRes)}`);

      // 5. Multi-occurrence mutate-spec: R { a: x + 1, b: y + 1 } mutates BOTH `+` sites
      const mProj = writeProj(join(work, "mmut_proj"), {
        "src/M.tt": `module M\nlevel L3\nrealm shared\npub struct R { a: Int, b: Int }\npub fn mk(x: Int, y: Int) -> R\n  requires x >= 0\n  requires x < 10\n  requires y >= 0\n  requires y < 10\n  ensures match outcome { Ok(r) => r.a == x + 1 && r.b == y + 1, Fail(_) => false }\n= R { a: x + 1, b: y + 1 }\n`,
      });
      const mRes = parseJson<MutateJson & { results?: Array<{ kind: string; description: string }> }>(runBin(binPath, ["mutate-spec", "--json", mProj]), "c108/multi-mutate");
      const plusFlips = (mRes.results ?? []).filter((x) => x.kind === "ArithmeticFlip").length;
      assert(mRes.total >= 3 && plusFlips >= 2 && mRes.killed === mRes.total, `expected >=2 ArithmeticFlip mutants (both + sites), got ${JSON.stringify(mRes)}`);
    });

    sectionMs.commit108 = Math.round(performance.now() - s6);

    // -----------------------------------------------------------------------
    // 7. Commit 109 Final Phase 2 Soundness & Completeness Closure
    // -----------------------------------------------------------------------
    const s7 = performance.now();

    check("c109/fail-prop-and-no-double-wrap", () => {
      const r = verifyOne(
        "c109_fail",
        `module C109.FailProp\nlevel L3\nrealm shared\npub error E = | Boom\npub fn valid_branch(x: Int) -> Int fails E\n  ensures match outcome { Ok(v) => x != 0 && v == 1, Fail(_) => x == 0 }\n= if x == 0 { fail Boom } else { 1 }\npub fn let_fail_bug(x: Int) -> Int fails E\n  ensures match outcome { Ok(v) => v == 42, Fail(_) => false }\n= {\n  let _ = if x == 0 { fail Boom } else { 0 }\n  42\n}\npub fn match_fail_bug(x: Int) -> Int fails E\n  ensures match outcome { Ok(v) => v == 42, Fail(_) => false }\n= {\n  match x { 0 => fail Boom, _ => () }\n  42\n}\npub fn direct_fail_bug() -> Int fails E\n  ensures match outcome { Ok(v) => v == 0, Fail(_) => false }\n= {\n  fail Boom\n  0\n}\n`,
        "C109/FailProp.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c109/fail-prop");
      assert(j.modules.length === 1, `c109/fail-prop load failed: ${r.stdout}`);
      assert(findFn(j, "valid_branch")?.status === "Proved", `valid_branch must be Proved: ${r.stdout}`);
      assert(findFn(j, "let_fail_bug")?.status === "Refuted", `let_fail_bug must be Refuted: ${r.stdout}`);
      assert(findFn(j, "match_fail_bug")?.status === "Refuted", `match_fail_bug must be Refuted: ${r.stdout}`);
      assert(findFn(j, "direct_fail_bug")?.status === "Refuted", `direct_fail_bug must be Refuted: ${r.stdout}`);
    });

    check("c109/neg-dec-dynamic-round-and-callbacks", () => {
      const r = verifyOne(
        "c109_dec_cb",
        `module C109.DecCb\nlevel L3\nrealm shared\nimport Core.Decimal\nimport Core.Array\npub fn neg_mul() -> Decimal53(2)\n  ensures match outcome { Ok(v) => v == -0.02d, Fail(_) => false }\n= Decimal.mul(-0.03d, 0.50d, to: 2, round: Floor)\npub fn dyn_round(a: Decimal53(2), b: Decimal53(2), rm: RoundingMode) -> Decimal53(2)\n  ensures match outcome { Ok(_) => true, Fail(_) => false }\n= Decimal.mul(a, b, to: 2, round: rm)\npub fn distinct_if_cb(xs: Array(Int)) -> Int\n  requires Array.len(xs) == 1\n  ensures match outcome { Ok(_) => Array.sum_by(xs, fn(x) => if x > 0 { 1 } else { 2 }) == Array.sum_by(xs, fn(x) => if x > 0 { 1 } else { 3 }), Fail(_) => false }\n= 0\n`,
        "C109/DecCb.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c109/dec-cb");
      assert(j.modules.length === 1, `c109/dec-cb load failed: ${r.stdout}`);
      assert(findFn(j, "neg_mul")?.status === "Proved", `neg_mul must be Proved: ${r.stdout}`);
      assert(findFn(j, "dyn_round")?.status === "Unknown", `dyn_round must fail closed to Unknown: ${r.stdout}`);
      assert(findFn(j, "distinct_if_cb")?.status !== "Proved", `distinct_if_cb must not collide: ${r.stdout}`);
    });

    check("c109/narrowing-wildcard-push-record-and-machine", () => {
      const r = verifyOne(
        "c109_nar",
        `module C109.Nar\nlevel L3\nrealm shared\nimport Core.Array\npub domain Small = Int in 0..=10\npub fn wild_let(x: Small) -> Int = {\n  let _: Small = x + 1\n  0\n}\npub fn bad_push(xs: Array(Small), x: Small) -> Array(Small) = Array.push(xs, value: x + 1)\npub fn bad_rec(x: Small) -> { a: Small } = { a: x + 1 }\npub fn bad_prefix(xs: Array(Int), n: Int) -> Int\n  ensures match outcome { Ok(_) => Array.prefix_sum_by(xs, n, fn(x) => x) >= 0, Fail(_) => false }\n= 0\npub domain Even = Int in 0..=10 invariant self % 2 == 0\npub fn bad_even(x: Even) -> Even = x + 1\npub fn bad_cast_ens() -> Int\n  ensures match outcome { Ok(_) => Small.from_int(12) == 12, Fail(_) => false }\n= 0\n`,
        "C109/Nar.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c109/nar");
      assert(j.modules.length === 1, `c109/nar load failed: ${r.stdout}`);
      assert(findFn(j, "wild_let")?.status !== "Proved", "wild_let must catch DomainBound");
      assert(findFn(j, "bad_push")?.status !== "Proved", "bad_push must catch DomainBound");
      assert(findFn(j, "bad_rec")?.status !== "Proved", "bad_rec must catch DomainBound");
      assert(findFn(j, "bad_prefix")?.status !== "Proved", "bad_prefix must catch OOB");
      assert(findFn(j, "bad_even")?.status !== "Proved", "bad_even must catch Even invariant");
      assert(findFn(j, "bad_cast_ens")?.status !== "Proved", "bad_cast_ens must catch Small.from_int(12) WD");

      // Machine with init: 1 / 0 must fail verification
      const mRes = verifyOne(
        "c109_mach_bad",
        `module C109.BadMach\nlevel L3\nrealm shared\npub type Msg = | Go\nfn m_init() -> (Int, Array(Int)) = (1 / 0, [])\nfn m_update(s: Int, m: Msg) -> (Int, Array(Int)) = (s, [])\npub export machine M { state: Int, msg: Msg, cmd: Int, init: m_init, update: m_update }\n`,
        "C109/BadMach.tt",
      );
      assert(mRes.status !== 0, `machine with 1/0 init must fail verify: ${mRes.stdout}`);

      // Contract-position mutual recursion must not SIGSEGV
      const crRes = verifyOne(
        "c109_crec",
        `module C109.CRec\nlevel L3\nrealm shared\npub spec fn sf(n: Int) -> Bool\n  requires sg(n: n)\n= n > 0\npub spec fn sg(n: Int) -> Bool\n  requires sf(n: n)\n= n > 0\npub fn ok() -> Int = 1\n`,
        "C109/CRec.tt",
      );
      assert(crRes.signal === null && crRes.status !== 0, `contract mutual recursion must fail cleanly without SIGSEGV: sig=${crRes.signal} ${crRes.stdout}`);
    });

    check("c109/lock-rejects-errors-and-audit-diff-and-unspaced-mutate", () => {
      // 1. tautc lock rejects parse/typecheck errors and writes NO lockfile
      const badDir = writeProj(join(work, "c109_bad_lock"), {
        "src/Bad.tt": `module Bad\nlevel L3\nrealm shared\npub fn f(x: Int) -> Bool = x + 1\n`,
      });
      const badLockOut = join(work, "should_not_exist.lock");
      const bl = runBin(binPath, ["lock", "--out", badLockOut, "--json", badDir]);
      assert(bl.status === 1, `tautc lock must exit 1 on typecheck error, got ${bl.status}: ${bl.stdout}`);
      assert(!existsSync(badLockOut), "tautc lock must NOT write lockfile on typecheck error");

      // 2. 0-pub-fn L2 -> L3 blocked
      const lvBase = writeProj(join(work, "c109_lv_b"), { "src/T.tt": `module T\nlevel L2\nrealm shared\npub struct S { x: Int }\n` });
      const lvHead = writeProj(join(work, "c109_lv_h"), { "src/T.tt": `module T\nlevel L3\nrealm shared\npub struct S { x: Int }\n` });
      assert(runBin(binPath, ["audit", "--diff", lvBase, "--z3", "--json", lvHead]).status === 1, "0-pub-fn L2->L3 must be BLOCKED");

      // 3. unspaced `y+1` mutated by mutate-spec
      const umProj = writeProj(join(work, "c109_umut"), {
        "src/UM.tt": `module UM\nlevel L3\nrealm shared\npub fn f(y: Int) -> Int\n  requires y >= 0\n  requires y < 10\n  ensures match outcome { Ok(r) => r == y+1, Fail(_) => false }\n= y+1\n`,
      });
      const umRes = parseJson<MutateJson>(runBin(binPath, ["mutate-spec", "--json", umProj]), "c109/unspaced-mut");
      assert(umRes.total >= 1 && umRes.killed === umRes.total, `unspaced y+1 must produce mutants: ${JSON.stringify(umRes)}`);
    });

    check("c109/imported-recursive-fn-in-escaping-lambda", () => {
      const proj = writeProj(join(work, "c109_rec_lam"), {
        "src/P/RecMod.tt": `module P.RecMod\nlevel L3\nrealm shared\npub fn rec_fn(n: Int) -> Int\n  requires n >= 0\n  decreases n\n= if n == 0 { 0 } else { rec_fn(n: n - 1) }\n`,
        "src/P/Caller.tt": `module P.Caller\nlevel L3\nrealm shared\nimport P.RecMod\npub fn escape() -> fn(Int) -> Int = fn(x: Int) => RecMod.rec_fn(n: x)\n`,
      });
      const r = runBin(binPath, ["check", "--json", proj]);
      assert(r.status !== 0 && r.stdout.includes("RecursiveFnAsValueForbidden"), `imported recursive fn in escaping lambda must be rejected: ${r.stdout}`);
    });

    sectionMs.commit109 = Math.round(performance.now() - s7);

    // -----------------------------------------------------------------------
    // 8. Commit 110 Structural Fail-Closed Closure
    // -----------------------------------------------------------------------
    const s8 = performance.now();

    check("c110/strlit-auth-and-audit-diff", () => {
      const base = writeProj(join(work, "c110_str_b"), {
        "src/Auth.tt": `module Auth\nlevel L3\nrealm shared\npub fn is_admin(role: Text) -> Bool\n  ensures match outcome { Ok(r) => r == (role == "admin"), Fail(_) => false }\n= match role {\n  "admin" => true,\n  _ => false,\n}\n`,
      });
      const head = writeProj(join(work, "c110_str_h"), {
        "src/Auth.tt": `module Auth\nlevel L3\nrealm shared\npub fn is_admin(role: Text) -> Bool\n  ensures match outcome { Ok(r) => r == (role == "guest"), Fail(_) => false }\n= match role {\n  "guest" => true,\n  _ => false,\n}\n`,
      });
      const vb = parseJson<ProjectVerifyJson>(runBin(binPath, ["verify", "--no-cache", "--json", base]), "c110/str-b");
      assert(vb.allProved && findFn(vb, "is_admin")?.status === "Proved", `StrLit auth base should prove: ${JSON.stringify(vb)}`);
      const diff = runBin(binPath, ["audit", "--diff", base, "--z3", "--json", head]);
      assert(diff.status === 1, "StrLit admin->guest audit diff must be BLOCKED");
    });

    check("c110/subexpr-fail-propagation-and-user-shadow", () => {
      const r = verifyOne(
        "c110_subfail",
        `module C110.SubFail\nlevel L3\nrealm shared\npub error E = | Bad\npub fn fail_not(x: Int) -> Bool fails E\n  ensures match outcome { Ok(_) => true, Fail(_) => false }\n= !(if x > 0 { fail Bad } else { true })\npub fn fail_and(x: Int) -> Bool fails E\n  ensures match outcome { Ok(_) => true, Fail(_) => false }\n= true && (if x > 0 { fail Bad } else { true })\npub fn fail_eq(x: Int) -> Bool fails E\n  ensures match outcome { Ok(_) => true, Fail(_) => false }\n= (if x > 0 { fail Bad } else { true }) == true\n`,
        "C110/SubFail.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c110/subfail");
      assert(j.modules.length === 1 && !j.allProved, `subexpr fail must not prove: ${r.stdout}`);
      for (const fn of ["fail_not", "fail_and", "fail_eq"]) {
        assert(findFn(j, fn)?.status !== "Proved", `${fn} must not be Proved`);
      }

      // User module `Lib.Array.len` must NOT be hijacked as `Core.Array.len`
      const shadowProj = writeProj(join(work, "c110_shadow"), {
        "src/Lib/Array.tt": `module Lib.Array\nlevel L3\nrealm shared\npub fn len(x: Int) -> Int\n  requires x >= 0\n  requires x < 100\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= x + 1\n`,
        "src/Use.tt": `module Use\nlevel L3\nrealm shared\nimport Lib.Array\npub fn f(x: Int) -> Int\n  requires x >= 0\n  requires x < 100\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= Array.len(x: x)\n`,
      });
      const sr = runBin(binPath, ["verify", "--no-cache", "--json", shadowProj]);
      const sj = parseJson<ProjectVerifyJson>(sr, "c110/shadow");
      assert(sj.allProved, `Lib.Array.len must resolve as user fn, not Core.Array.len: ${sr.stdout}`);
    });

    check("c110/machine-lambda-top-let-domain-wd-and-sum-by", () => {
      const mRes = verifyOne(
        "c110_mach_lam",
        `module C110.MachLam\nlevel L3\nrealm shared\npub type Msg = | Go\npub export machine M {\n  state: Int,\n  msg: Msg,\n  cmd: Int,\n  init: (1 / 0, []),\n  update: fn(s: Int, m: Msg) => (s, []),\n}\n`,
        "C110/MachLam.tt",
      );
      assert(mRes.status !== 0, `machine with lambda update & 1/0 init must fail: ${mRes.stdout}`);

      const letRes = verifyOne(
        "c110_toplet",
        `module C110.TopLet\nlevel L3\nrealm shared\npub let bad: Int = 1 / 0\npub fn ok() -> Int = 1\n`,
        "C110/TopLet.tt",
      );
      assert(letRes.status !== 0, `TopDecl.Let 1/0 must fail verify: ${letRes.stdout}`);

      const domRes = verifyOne(
        "c110_domwd",
        `module C110.DomWd\nlevel L3\nrealm shared\npub domain Circ = Int in 0..=10 invariant 1 / self == 1 && self != 0\npub fn ok() -> Int = 1\n`,
        "C110/DomWd.tt",
      );
      assert(domRes.status !== 0, `circular domain invariant 1/self==1 && self!=0 must fail WD: ${domRes.stdout}`);

      const sbRes = verifyOne(
        "c110_sb",
        `module C110.SumBy\nlevel L3\nrealm shared\nimport Core.Array\npub spec fn bad_spec(x: Int) -> Int\n  requires x > 0\n= x\npub fn f(xs: Array(Int)) -> Int\n  ensures match outcome { Ok(_) => Array.sum_by(xs, bad_spec) >= 0, Fail(_) => false }\n= 0\n`,
        "C110/SumBy.tt",
      );
      assert(sbRes.status !== 0, `Array.sum_by named spec fn requires violation must fail: ${sbRes.stdout}`);
    });

    check("c110/fp7-uninhabited-void-cache-poison-and-cross-mod-inv", () => {
      const voidProj = writeProj(join(work, "c110_void"), {
        "src/VoidMod.tt": `module VoidMod\nlevel L3\nrealm shared\npub struct Void { v: Int } invariant false\npub fn ok() -> Int = 1\n`,
      });
      const vCache = join(work, "c110_void_cache");
      const vOut = join(work, "c110_void_out");
      const vc = runBin(binPath, ["verify", "--cache-dir", vCache, "--json", voidProj]);
      assert(vc.status !== 0, `uninhabited Void cold verify must fail: ${vc.stdout}`);
      const vw = runBin(binPath, ["verify", "--cache-dir", vCache, "--json", voidProj]);
      assert(vw.status !== 0, `uninhabited Void warm verify must NOT be cache-poisoned: ${vw.stdout}`);
      const vb = runBin(binPath, ["build", "--js", "--verified", "--cache-dir", vCache, "--out", vOut, voidProj]);
      assert(vb.status !== 0 && findMjsFiles(vOut).length === 0, "uninhabited Void build --verified must fail with 0 .mjs");

      // Cross-module struct invariant referencing Limit.max (tests mod_idx + all_reports swap!)
      const cmProj = writeProj(join(work, "c110_cminv"), {
        "src/Def/Limit.tt": `module Def.Limit\nlevel L3\nrealm shared\npub domain Lim = Int in 0..=10\npub struct Bounded { v: Int } invariant self.v <= Lim.max\n`,
        "src/Use/B.tt": `module Use.B\nlevel L3\nrealm shared\nimport Def.Limit\npub fn bad_b() -> Limit.Bounded = Limit.Bounded { v: 20 }\n`,
      });
      const cmr = runBin(binPath, ["verify", "--no-cache", "--json", cmProj]);
      assert(cmr.status !== 0, `cross-mod Limit.Bounded { v: 20 } must fail: ${cmr.stdout}`);
    });

    check("c110/audit-diff-machine-assume-level-and-mutate-invalid", () => {
      // 1. Public fn L2 -> L3 blocked
      const lvB = writeProj(join(work, "c110_pub_l2"), { "src/P.tt": `module P\nlevel L2\nrealm shared\npub fn f(x: Int) -> Int = x\n` });
      const lvH = writeProj(join(work, "c110_pub_l3"), { "src/P.tt": `module P\nlevel L3\nrealm shared\npub fn f(x: Int) -> Int = x\n` });
      assert(runBin(binPath, ["audit", "--diff", lvB, "--z3", "--json", lvH]).status === 1, "public fn L2->L3 must be BLOCKED");

      // 2. assume decl body change on 0-pub-fn module -> BLOCKED
      const asB = writeProj(join(work, "c110_as_b"), { "src/A.tt": `module A\nlevel L3\nrealm shared\npub assume ax(x: Int) -> Bool = x >= 0\n` });
      const asH = writeProj(join(work, "c110_as_h"), { "src/A.tt": `module A\nlevel L3\nrealm shared\npub assume ax(x: Int) -> Bool = x > 10\n` });
      assert(runBin(binPath, ["audit", "--diff", asB, "--z3", "--json", asH]).status === 1, "assume decl body change must be BLOCKED");

      // 3. Parenthesized machine init `(start)` edit -> BLOCKED
      const mb = writeProj(join(work, "c110_mb"), {
        "src/M.tt": `module M\nlevel L3\nrealm shared\npub type Msg = | Go\nfn start() -> (Int, Array(Int)) = (0, [])\nfn step(s: Int, m: Msg) -> (Int, Array(Int)) = (s, [])\npub export machine App { state: Int, msg: Msg, cmd: Int, init: (start), update: fn(s: Int, m: Msg) => step(s: s, m: m) }\n`,
      });
      const mh = writeProj(join(work, "c110_mh"), {
        "src/M.tt": `module M\nlevel L3\nrealm shared\npub type Msg = | Go\nfn start() -> (Int, Array(Int)) = (99, [])\nfn step(s: Int, m: Msg) -> (Int, Array(Int)) = (s, [])\npub export machine App { state: Int, msg: Msg, cmd: Int, init: (start), update: fn(s: Int, m: Msg) => step(s: s, m: m) }\n`,
      });
      assert(runBin(binPath, ["audit", "--diff", mb, "--z3", "--json", mh]).status === 1, "parenthesized machine init edit must be BLOCKED");

      // 4. mutate-spec: unspaced `b:y` with unconstrained field produces surviving mutant (not TypeRejected=killed!)
      const mutProj = writeProj(join(work, "c110_mut"), {
        "src/Mt.tt": `module Mt\nlevel L3\nrealm shared\npub struct R { a: Int, b: Text }\npub fn mk(x: Int, y: Text) -> R\n  requires x >= 0\n  requires x < 10\n  ensures match outcome { Ok(r) => r.a == x + 1, Fail(_) => false }\n= R { a: x + 1, b:y }\n`,
      });
      const mr = runBin(binPath, ["mutate-spec", "--json", mutProj]);
      const mj = parseJson<MutateJson>(mr, "c110/mut-text");
      assert(mr.status === 1 && mj.survived >= 1 && mj.killRatePct < 100, `unconstrained Text field must survive mutation (not inflate kill%): ${mr.stdout}`);
    });

    sectionMs.commit110 = Math.round(performance.now() - s8);

    // -----------------------------------------------------------------------
    // 9. Commit 111 Final 6 Surgical Soundness Fixes
    // -----------------------------------------------------------------------
    const s9 = performance.now();

    check("c111/nested-generic-narrowing-and-idr", () => {
      const r = verifyOne(
        "c111_gen",
        `module C111.Gen\nlevel L3\nrealm shared\nimport Core.Array\npub domain Small = Int in 0..=10\npub type Opt(a) = | Non | Som(a)\npub struct Box(a) { items: Array(a) }\npub struct Nested(a) { o: Opt(a) }\npub fn idr(x: a, n: Int) -> a = x\npub fn bad_arr_opt(x: Small, c: Bool) -> Array(Opt(Small)) = if c { [Som(x + 1)] } else { [Non] }\npub fn bad_box(x: Small) -> Box(Small) = Box { items: [x + 1] }\npub fn bad_nested(x: Small) -> Nested(Small) = Nested { o: Som(x + 1) }\npub fn bad_idr(x: Small) -> Small = idr(x: x + 1, n: 3)\n`,
        "C111/Gen.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c111/gen");
      assert(j.modules.length === 1 && !j.allProved, `nested generic narrowing must fail: ${r.stdout}`);
      for (const fn of ["bad_arr_opt", "bad_box", "bad_nested", "bad_idr"]) {
        assert(findFn(j, fn)?.status !== "Proved", `${fn} must not be Proved: ${r.stdout}`);
      }
    });

    check("c111/foreign-fn-effectful-and-proved-modulo", () => {
      const r = verifyOne(
        "c111_ffi",
        `module C111.Ffi\nlevel L2\nrealm server\npub cap RndCap in realm server\nforeign npm "rng" as Rnd\nforeign fn Rnd.next(x: Int) -> Int\n  access read\n  idempotent false\n  uses { RndCap }\npub fn same_twice(x: Int) -> Bool uses { RndCap, NonIdempotent }\n  ensures match outcome { Ok(b) => b, Fail(_) => false }\n= Rnd.next(x: x) == Rnd.next(x: x)\npub fn call_one(x: Int) -> Int uses { RndCap, NonIdempotent } = Rnd.next(x: x)\n`,
        "C111/Ffi.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c111/ffi");
      assert(j.modules.length === 1, `c111/ffi load failed: ${r.stdout}`);
      assert(findFn(j, "same_twice")?.status !== "Proved", `Rnd.next(x) == Rnd.next(x) must not prove: ${r.stdout}`);
      assert(findFn(j, "call_one")?.status === "ProvedModulo", `foreign fn caller must be ProvedModulo: ${r.stdout}`);
    });

    check("c111/subexpr-fail-builtins-fold-tuple-and-machine-narrow", () => {
      const r = verifyOne(
        "c111_sf",
        `module C111.Sf\nlevel L3\nrealm shared\nimport Core.Array\npub error E = | Bad\npub fn fail_len(xs: Array(Int), c: Bool) -> Int fails E\n  ensures match outcome { Ok(_) => true, Fail(_) => false }\n= Array.len(if c { fail Bad } else { xs })\npub fn fail_fold(xs: Array(Int), c: Bool) -> Int fails E\n  ensures match outcome { Ok(_) => true, Fail(_) => false }\n= Array.fold(xs, init: if c { fail Bad } else { 0 }, step: fn(a, x) => a + x)\npub fn fail_tup(c: Bool) -> (Int, Int) fails E\n  ensures match outcome { Ok(_) => true, Fail(_) => false }\n= (if c { fail Bad } else { 0 }, 1)\n`,
        "C111/Sf.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c111/sf");
      assert(j.modules.length === 1 && !j.allProved, `builtin/fold/tuple fail must not prove: ${r.stdout}`);
      for (const fn of ["fail_len", "fail_fold", "fail_tup"]) {
        assert(findFn(j, fn)?.status !== "Proved", `${fn} must not be Proved`);
      }

      const mr = verifyOne(
        "c111_mach",
        `module C111.MachNar\nlevel L3\nrealm shared\npub domain Small = Int in 0..=10\npub type Msg = | Go\nfn empty() -> Array(Int) = []\npub export machine M {\n  state: Small,\n  msg: Msg,\n  cmd: Int,\n  init: (20, empty()),\n  update: fn(s: Small, m: Msg) => (s, empty()),\n}\n`,
        "C111/MachNar.tt",
      );
      assert(mr.status !== 0, `machine init out-of-range Small must fail: ${mr.stdout}`);
    });

    check("c111/mutate-literal-string-and-bool-fields", () => {
      const mProj = writeProj(join(work, "c111_mut_lit"), {
        "src/ML.tt": `module ML\nlevel L3\nrealm shared\npub struct R { a: Int, b: Text, c: Bool }\npub fn mk(x: Int) -> R\n  requires x >= 0\n  requires x < 10\n  ensures match outcome { Ok(r) => r.a == x + 1, Fail(_) => false }\n= R { a: x + 1, b: "k", c: true }\n`,
      });
      const mr = runBin(binPath, ["mutate-spec", "--json", mProj]);
      const mj = parseJson<MutateJson>(mr, "c111/mut-lit");
      assert(mr.status === 1 && mj.survived >= 2 && mj.killRatePct < 100, `literal b/c fields must survive mutation: ${mr.stdout}`);
    });

    sectionMs.commit111 = Math.round(performance.now() - s9);

    // -----------------------------------------------------------------------
    // 10. Commit 112 Scoped Soundness & Must-Prove Fixes
    // -----------------------------------------------------------------------
    const s10 = performance.now();

    check("c112/recursive-generic-smt-encoder-must-prove", () => {
      const r = verifyOne(
        "c112_gen_ok",
        `module C112.GenOk\nlevel L3\nrealm shared\nimport Core.Array\npub domain Small = Int in 0..=10\npub type Opt(a) = | Non | Som(a)\npub struct Box(a) { items: Array(a) }\npub struct Nested(a) { o: Opt(a) }\npub fn id_nr(x: a) -> a = x\npub fn wrap_poly(x: a) -> a = id_nr(x: x)\npub fn use_nested_int(n: Nested(Int)) -> Nested(Int) = n\npub fn good_box(x: Small) -> Box(Small) = Box { items: [x] }\npub fn good_nested(x: Small) -> Nested(Small) = Nested { o: Som(x) }\npub fn empty_box() -> Box(Small) = Box { items: [] }\npub fn none_nested() -> Nested(Small) = Nested { o: Non }\npub fn bad_rec_nest(x: Small) -> { a: Array(Array(Small)) } = {\n  let r = { a: [[x + 1]] }\n  r\n}\n`,
        "C112/GenOk.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c112/gen-ok");
      assert(j.modules.length === 1, `c112/gen-ok load failed: ${r.stdout}`);
      for (const fn of ["wrap_poly", "use_nested_int", "good_box", "good_nested", "empty_box", "none_nested"]) {
        assert(findFn(j, fn)?.status === "Proved", `${fn} must prove Proved: ${r.stdout}`);
      }
      assert(findFn(j, "bad_rec_nest")?.status !== "Proved", `bad_rec_nest must NOT prove: ${r.stdout}`);
    });

    check("c112/scoped-foreign-and-arg-narrowing-and-extra-axioms", () => {
      const proj = writeProj(join(work, "c112_ffi_scope"), {
        "src/Lib/Rnd.tt": `module Lib.Rnd\nlevel L3\nrealm shared\npub fn next(x: Int) -> Int\n  requires x >= 0\n  requires x < 10\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= x + 1\n`,
        "src/PureUser.tt": `module PureUser\nlevel L3\nrealm shared\nimport Lib.Rnd\npub fn use_pure(x: Int) -> Int\n  requires x >= 0\n  requires x < 10\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= Rnd.next(x: x)\n`,
        "src/Other.tt": `module Other\nlevel L2\nrealm server\npub cap OtherCap in realm server\nforeign npm "other" as Rnd\nforeign fn Rnd.next(x: Int) -> Int\n  access read\n  idempotent true\n  uses { OtherCap }\npub fn call_o(x: Int) -> Int uses { OtherCap } = Rnd.next(x: x)\n`,
      });
      const r = runBin(binPath, ["verify", "--no-cache", "--json", proj]);
      const j = parseJson<ProjectVerifyJson>(r, "c112/ffi-scope");
      assert(findFn(j, "use_pure")?.status === "Proved", `PureUser.use_pure must prove Proved despite unrelated Other.Rnd: ${r.stdout}`);
      assert(findFn(j, "call_o")?.status === "ProvedModulo", `Other.call_o must be ProvedModulo: ${r.stdout}`);

      const fArg = verifyOne(
        "c112_ffi_arg",
        `module C112.FfiArg\nlevel L2\nrealm server\npub domain Small = Int in 0..=10\npub cap FC in realm server\nforeign npm "pp" as Pp\nforeign fn Pp.g(x: Small) -> Small\n  access read\n  idempotent true\n  uses { FC }\npub fn bad_arg(x: Small) -> Small uses { FC } = Pp.g(x: x + 1)\npub fn branch_ok(b: Bool, x: Small) -> Small uses { FC } = if b { Pp.g(x: x) } else { x }\n`,
        "C112/FfiArg.tt",
      );
      const fj = parseJson<ProjectVerifyJson>(fArg, "c112/ffi-arg");
      assert(findFn(fj, "bad_arg")?.status === "Refuted", `bad_arg must be Refuted (DomainBound): ${fArg.stdout}`);
      assert(findFn(fj, "branch_ok")?.status === "ProvedModulo", `branch_ok must be ProvedModulo (extra_axioms): ${fArg.stdout}`);
    });

    check("c112/machine-tuple-state-and-unann-var-must-prove", () => {
      const mTup = verifyOne(
        "c112_mach_tup",
        `module C112.MachTup\nlevel L3\nrealm shared\npub type Msg = | Go\npub export machine T {\n  state: (Int, Int),\n  msg: Msg,\n  cmd: Int,\n  init: (1, 2),\n  update: fn(s: (Int, Int), m: Msg) => {\n    let cmds: Array(Int) = []\n    (s, cmds)\n  },\n}\n`,
        "C112/MachTup.tt",
      );
      assert(mTup.status === 0, `machine with state:(Int,Int) and init:(1,2) must prove: ${mTup.stdout}`);

      const mVar = verifyOne(
        "c112_mach_var",
        `module C112.MachVar\nlevel L3\nrealm shared\npub domain Small = Int in 0..=10\npub type Msg = | Go\nfn empty() -> Array(Int) = []\nfn init_s() -> (Small, Array(Int)) = (0, empty())\nfn upd_s(s: Small, m: Msg) -> (Small, Array(Int)) = {\n  let next_s: Small = if s < 10 { s + 1 } else { s }\n  let p = (next_s, empty())\n  p\n}\npub export machine V {\n  state: Small,\n  msg: Msg,\n  cmd: Int,\n  init: init_s,\n  update: upd_s,\n}\n`,
        "C112/MachVar.tt",
      );
      assert(mVar.status === 0, `machine with unannotated tuple var p must prove: ${mVar.stdout}`);
    });

    check("c112/assume-sig-diff-and-mutate-after-domain", () => {
      const asB = writeProj(join(work, "c112_as_b"), {
        "src/A.tt": `module A\nlevel L3\nrealm shared\npub domain Small = Int in 0..=10\npub assume pos(x: Small) -> Bool = x >= 0\n`,
      });
      const asH = writeProj(join(work, "c112_as_h"), {
        "src/A.tt": `module A\nlevel L3\nrealm shared\npub domain Small = Int in 0..=10\npub assume pos(x: Int) -> Bool = x >= 0\n`,
      });
      assert(runBin(binPath, ["audit", "--diff", asB, "--z3", "--json", asH]).status === 1, "TopDecl.Assume param type change must be BLOCKED");

      const mProj = writeProj(join(work, "c112_mut_dom"), {
        "src/MD.tt": `module MD\nlevel L3\nrealm shared\npub domain Small = Int in 0..=10\npub fn weak(x: Int) -> Int = if x > 0 { 1 } else { 2 }\n`,
      });
      const mr = runBin(binPath, ["mutate-spec", "--json", mProj]);
      const mj = parseJson<MutateJson>(mr, "c112/mut-dom");
      assert(mr.status === 1 && mj.total >= 1 && mj.survived >= 1, `single-line weak fn after domain must be mutated: ${mr.stdout}`);
    });

    sectionMs.commit112 = Math.round(performance.now() - s10);

    // -----------------------------------------------------------------------
    // 11. Commit 113 Final 5 Tiny Surgical Fixes
    // -----------------------------------------------------------------------
    const s11 = performance.now();

    check("c113/record-cache-canonical-and-ite-owner-must-prove", () => {
      const r = verifyOne(
        "c113_rec_ite",
        `module C113.RecIte\nlevel L3\nrealm shared\nimport Core.Array\npub domain Small = Int in 0..=10\npub struct RS { r: { a: Array(Small) } }\npub struct Row { items: Array(Small) }\npub fn pass_rec(r: { a: Array(Small) }) -> { a: Array(Small) } = r\npub fn wrap_rec(xs: Array(Small)) -> { a: Array(Small) } = { a: xs }\npub fn empty_rec() -> { a: Array(Small) } = { a: [] }\npub fn lit_rec(x: Small) -> { a: Array(Small) } = { a: [x] }\npub fn wrap_rec2(xs: Array(Array(Small))) -> { a: Array(Array(Small)) } = { a: xs }\npub fn wrap_rs(xs: Array(Small)) -> RS = RS { r: { a: xs } }\npub fn ite_row(b: Bool, r: Row, q: Row) -> Row = Row { items: (if b { r } else { q }).items }\npub fn bad_rec_nest(x: Small) -> { a: Array(Array(Small)) } = {\n  let r = { a: [[x + 1]] }\n  r\n}\n`,
        "C113/RecIte.tt",
      );
      const j = parseJson<ProjectVerifyJson>(r, "c113/rec-ite");
      assert(j.modules.length === 1, `c113/rec-ite load failed: ${r.stdout}`);
      for (const fn of ["pass_rec", "wrap_rec", "empty_rec", "lit_rec", "wrap_rec2", "wrap_rs", "ite_row"]) {
        assert(findFn(j, fn)?.status === "Proved", `${fn} must prove Proved: ${r.stdout}`);
      }
      assert(findFn(j, "bad_rec_nest")?.status !== "Proved", `bad_rec_nest must NOT prove: ${r.stdout}`);
    });

    check("c113/assume-req-ens-helper-deps-and-multiline-mutate", () => {
      const asB = writeProj(join(work, "c113_as_b"), {
        "src/A.tt": `module A\nlevel L3\nrealm shared\npub domain Small = Int in 0..=10\nspec fn helper(x: Small) -> Bool = x >= 0\npub assume pos(x: Small) -> Bool\n  requires helper(x: x)\n= x >= 0\n`,
      });
      const asH = writeProj(join(work, "c113_as_h"), {
        "src/A.tt": `module A\nlevel L3\nrealm shared\npub domain Small = Int in 0..=10\nspec fn helper(x: Small) -> Bool = x > 5\npub assume pos(x: Small) -> Bool\n  requires helper(x: x)\n= x >= 0\n`,
      });
      assert(runBin(binPath, ["audit", "--diff", asB, "--z3", "--json", asH]).status === 1, "TopDecl.Assume requires helper edit must be BLOCKED");

      const mProj = writeProj(join(work, "c113_mut_ml"), {
        "src/MM.tt": `module MM\nlevel L3\nrealm shared\npub fn weak(x: Int)\n  -> Array(Int) = if x > 0 { [1] } else { [2] }\n`,
      });
      const mr = runBin(binPath, ["mutate-spec", "--json", mProj]);
      const mj = parseJson<MutateJson>(mr, "c113/mut-ml");
      assert(mr.status === 1 && mj.total >= 1 && mj.survived >= 1, `multiline single-expr weak fn must be mutated: ${mr.stdout}`);
    });

    sectionMs.commit113 = Math.round(performance.now() - s11);

    // -----------------------------------------------------------------------
    // 12. Commit 114 Untruncated Record Keys, Generic Recs & Mutate Guards
    // -----------------------------------------------------------------------
    const s12 = performance.now();

    check("c114/untruncated-140-field-record-and-generic-record-structs", () => {
      const fieldsA: string[] = [];
      const fieldsB: string[] = [];
      for (let i = 0; i < 140; i++) {
        fieldsA.push(`f_${String(i).padStart(3, "0")}: Int`);
        fieldsB.push(`f_${String(i).padStart(3, "0")}: Int`);
      }
      fieldsA.push("z: Small");
      fieldsB.push("z: Int");
      const src = `module C114.Rec140\nlevel L3\nrealm shared\npub domain Small = Int in 0..=10\npub struct Box(a) { r: { x: a } }\npub struct PairBox(a) { r: { z: a, a: Int } }\npub fn bad_140(a: { ${fieldsA.join(", ")} }, b: { ${fieldsB.join(", ")} }) -> Bool\n  ensures match outcome { Ok(r) => r, Fail(_) => false }\n= b.z >= 0\npub fn wrap_param(x: Small) -> Box(Small) = Box { r: { x: x } }\npub fn wrap_pair(x: Small, n: Int) -> PairBox(Small) = PairBox { r: { z: x, a: n } }\npub fn bad_small(x: Small) -> Box(Small) = Box { r: { x: x + 1 } }\n`;
      const r = verifyOne("c114_rec140", src, "C114/Rec140.tt");
      const j = parseJson<ProjectVerifyJson>(r, "c114/rec140");
      assert(j.modules.length === 1, `c114/rec140 load failed: ${r.stdout}`);
      assert(findFn(j, "bad_140")?.status === "Refuted", `bad_140 must be Refuted (no 2048-byte truncation): ${r.stdout}`);
      assert(findFn(j, "wrap_param")?.status === "Proved", `wrap_param must prove Proved: ${r.stdout}`);
      assert(findFn(j, "wrap_pair")?.status === "Proved", `wrap_pair must prove Proved: ${r.stdout}`);
      assert(findFn(j, "bad_small")?.status !== "Proved", `bad_small must NOT prove: ${r.stdout}`);
    });

    check("c114/mutate-comment-let-skip-and-multiline-fn-forms", () => {
      const strongCmt = writeProj(join(work, "c114_mut_cmt"), {
        "src/MC.tt": `module MC\nlevel L3\nrealm shared\n-- positive(x) = x > 0\npub fn inc(x: Int) -> Int\n  requires x >= 0\n  requires x < 10\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= x + 1\n`,
      });
      const rCmt = runBin(binPath, ["mutate-spec", "--json", strongCmt]);
      const jCmt = parseJson<MutateJson>(rCmt, "c114/mut-cmt");
      assert(rCmt.status === 0 && jCmt.total >= 1 && jCmt.survived === 0, `comment before strong fn must not cause false survivor: ${rCmt.stdout}`);

      const strongLet = writeProj(join(work, "c114_mut_let"), {
        "src/ML.tt": `module ML\nlevel L3\nrealm shared\npub let c: Array(Int) = [1 + 2]\npub fn inc(x: Int) -> Int\n  requires x >= 0\n  requires x < 10\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }\n= x + 1\n`,
      });
      const rLet = runBin(binPath, ["mutate-spec", "--json", strongLet]);
      const jLet = parseJson<MutateJson>(rLet, "c114/mut-let");
      assert(rLet.status === 0 && jLet.total >= 1 && jLet.survived === 0, `top-level let before strong fn must not be mutated: ${rLet.stdout}`);

      const weakMl = writeProj(join(work, "c114_mut_wml"), {
        "src/MW.tt": `module MW\nlevel L3\nrealm shared\npub fn weak(\n  x: Int,\n  y: Int,\n) -> Int = if x > y { 1 } else { 2 }\n`,
      });
      const rWml = runBin(binPath, ["mutate-spec", "--json", weakMl]);
      const jWml = parseJson<MutateJson>(rWml, "c114/mut-wml");
      assert(rWml.status === 1 && jWml.total >= 1 && jWml.survived >= 1, `multiline params weak fn must be mutated: ${rWml.stdout}`);
    });

    sectionMs.commit114 = Math.round(performance.now() - s12);

    // -----------------------------------------------------------------------
    // 13. Commit 115 AST-Span mutate.blood (Comments, Multiline & Param Names)
    // -----------------------------------------------------------------------
    const s13 = performance.now();

    check("c115/ast-span-mutate-multiline-comments-and-params", () => {
      // 1. Multiline `->\n  Array(Int) = ...` weak fn paired with strong fn
      const mlProj = writeProj(join(work, "c115_ml"), {
        "src/ML.tt": `module ML\nlevel L3\nrealm shared\npub fn positive(x: Int) -> Bool\n  ensures match outcome { Ok(r) => r == (x > 0), Fail(_) => false }\n= x > 0\npub fn weak(x: Int) ->\n  Array(Int) = if x > 0 { [1] } else { [2] }\n`,
      });
      const rMl = runBin(binPath, ["mutate-spec", "--json", mlProj]);
      const jMl = parseJson<MutateJson>(rMl, "c115/ml");
      assert(rMl.status === 1 && jMl.survived >= 1 && jMl.killRatePct < 100, `multiline ->\\nArray(Int) weak fn must survive: ${rMl.stdout}`);

      // 2. Trailing `--` comments inside strong fn body and before `\n= `
      const cmtProj = writeProj(join(work, "c115_cmt"), {
        "src/CM.tt": `module CM\nlevel L3\nrealm shared\n-- positive(x) = x > 0\npub let c: Array(Int) = [1 + 2]\npub fn inc(x: Int) -> Int -- picks next\n  requires x >= 0 -- non-negative\n  requires x < 10\n  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false } -- postcondition\n= {\n  -- comment + 1 > 0\n  x + 1\n}\n`,
      });
      const rCmt = runBin(binPath, ["mutate-spec", "--json", cmtProj]);
      const jCmt = parseJson<MutateJson>(rCmt, "c115/cmt");
      assert(rCmt.status === 0 && jCmt.total >= 2 && jCmt.survived === 0 && jCmt.killRatePct === 100, `strong fn with -- comments must be 100% killed: ${rCmt.stdout}`);

      // 3. Params named `outlet` / `my_error` must not confuse AST-span mutate
      const nmProj = writeProj(join(work, "c115_nm"), {
        "src/NM.tt": `module NM\nlevel L3\nrealm shared\npub fn weak_names(outlet: Int, my_error: Int) -> Int = if outlet > my_error { 1 } else { 2 }\n`,
      });
      const rNm = runBin(binPath, ["mutate-spec", "--json", nmProj]);
      const jNm = parseJson<MutateJson>(rNm, "c115/nm");
      assert(rNm.status === 1 && jNm.survived >= 1 && jNm.killRatePct < 100, `weak fn with outlet/my_error params must survive: ${rNm.stdout}`);
    });

    sectionMs.commit115 = Math.round(performance.now() - s13);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  const zombies = countZombieZ3();
  assert(zombies === 0, `Detected ${zombies} lingering zombie z3 process(es)`);

  const elapsedMs = Math.round(performance.now() - started);
  const rt = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun" : "node";
  console.log(
    JSON.stringify(
      {
        status: "PASS",
        runtime: rt,
        checks: passed,
        zombieZ3: zombies,
        sectionMs,
        elapsedMs,
      },
      null,
      2,
    ),
  );
}

main().catch((e) => {
  console.error(e instanceof Error ? e.stack || e.message : String(e));
  process.exit(1);
});
