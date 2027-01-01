/**
 * Taut Phase 1 — Differential Full Typechecker Harness
 * (`taut_typecheck` vs Frozen Phase 0A `typecheck.ts` Oracle).
 *
 * Usage:
 *   bun run compiler/tests/diff_typecheck.ts <path-to-tautc> [--strict-code]
 *   node compiler/tests/diff_typecheck.ts <path-to-tautc> [--strict-code]
 *   bun run compiler/tests/diff_typecheck.ts --self-check
 *   node compiler/tests/diff_typecheck.ts --self-check
 *
 * Targets the exact CLI/JSON interface defined in `#304`:
 *   - `tautc __diff-typecheck --stdin` (single module, path derived from `module` header)
 *   - `tautc __diff-typecheck <project-root>` (multi-module temp project)
 *
 *   ok:  {"ok":true,"modules":[{"name":"...","narrowings":[...],"opaque_obligations":[...],"pattern_trees":N,"fn_effects":[...],"fn_fails":[...],"top_level_let_order":[...]}],"diagnostics":[]}
 *   err: {"ok":false,"modules":[...],"diagnostics":[{"code":"...","file":"...","line":1,"col":1,"message":"..."}]}
 *
 * Covers:
 *   1. All 3 flagship Phase 0B cores (`ledger.tt`, `inventory.tt`, `invoice.tt`).
 *   2. All 8 Phase 0D Arm D Taut pilot packets (`p1.tt` .. `p8.tt`).
 *   3. Phase 0A pattern / or-pattern / closed-ADT / exhaustiveness / WrapInt32 cases.
 *   4. Nominal domains, unnarrowed D~, .zero, opaque encapsulation, traits, contracts.
 *   5. B2/S5 unification, rigid vs infer vars, H1 Fn narrowing, variance, let ordering.
 *   6. ArrayBuilder region soundness (#135, #142, #145, #164, #191, #208, #214, #214b).
 *   7. Phase 1 L1 `cap`/`uses` + realm compatibility + HOF error-var disjointness.
 *   8. 60-level shared tuple DAG performance gate (`< 5 ms` per-check budget / cold-CLI tracked).
 */

import { parseBin, runCases, run, REPO_ROOT } from "./helpers/harness.ts";
import { oracleInput } from "./oracleInput.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";
import { PatternCompileError } from "../../phase0/0a-kernel/src/patterns.ts";
import {
  TautTypeError,
  typecheckModule,
  typecheckProgram,
} from "../../phase0/0a-kernel/src/typecheck.ts";

const BIN = parseBin();

const CORES_DIR = resolve(REPO_ROOT, "compiler/tests/cores");
const PILOT_D_DIR = CORES_DIR;

// Types (exact match to `#304`)

interface NarrowingEntry {
  target: string;
  reason: string;
}

interface ObligationEntry {
  target: string;
  reason: string;
}

interface FnEffectEntry {
  name: string;
  uses: string[];
}

interface FnFailEntry {
  name: string;
  fails: string[];
}

interface ModuleTcEntry {
  name: string;
  narrowings: NarrowingEntry[];
  opaque_obligations: ObligationEntry[];
  pattern_trees: number;
  fn_effects: FnEffectEntry[];
  fn_fails: FnFailEntry[];
  top_level_let_order: string[];
}

interface TcDiagEntry {
  code: string;
  file: string;
  line: number;
  col: number;
  message: string;
}

interface DiffTcRes {
  ok: boolean;
  modules: ModuleTcEntry[];
  diagnostics: TcDiagEntry[];
}

interface ExpectedSpec {
  ok: boolean;
  code?: string;
  minNarrowings?: number;
  minPatternTrees?: number;
  minOpaqueObligations?: number;
  topLevelLetOrder?: string[];
  fnFails?: Record<string, string[]>;
  fnUses?: Record<string, string[]>;
}

interface TcCase {
  id: string;
  group:
    | "core"
    | "pilot"
    | "pattern"
    | "domain"
    | "trait"
    | "unify"
    | "region"
    | "l1"
    | "stdlib"
    | "opaque"
    | "type"
    | "perf";
  files?: Record<string, string>;
  src?: string;
  oracleCheck: boolean;
  expected: ExpectedSpec;
  maxElapsedMs?: number;
}

// Helpers

function wrapMod(body: string, header = "module Test.Mod\nrealm shared\n"): string {
  return `${header}\n${body}\n`;
}

function evalOracle(tc: TcCase): { ok: boolean; code?: string; msg?: string } {
  try {
    if (tc.files) {
      const mods = Object.values(tc.files).map((s) => parseModule(s));
      typecheckProgram(mods);
      return { ok: true };
    }
    typecheckModule(parseModule(oracleInput(tc.src!)));
    return { ok: true };
  } catch (err) {
    if (err instanceof TautTypeError || err instanceof PatternCompileError) {
      return { ok: false, code: err.code, msg: err.message };
    }
    return {
      ok: false,
      code: "UnknownError",
      msg: err instanceof Error ? err.message : String(err),
    };
  }
}

function runTautcTc(
  binPath: string,
  tc: TcCase,
): { ok: true; res: DiffTcRes; elapsedMs: number } | { ok: false; err: string } {
  if (tc.files) {
    const dir = mkdtempSync(join(tmpdir(), "taut-diff-tc-"));
    try {
      for (const [rel, content] of Object.entries(tc.files)) {
        const abs = join(dir, rel);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, content, "utf8");
      }
      const t0 = performance.now();
      const proc = spawnSync(binPath, ["__diff-typecheck", dir], {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      });
      const elapsedMs = performance.now() - t0;
      if (proc.status !== 0) {
        return {
          ok: false,
          err: `exit ${proc.status}: ${(proc.stderr || proc.stdout).trim()}`,
        };
      }
      const parsed = JSON.parse(proc.stdout.trim()) as DiffTcRes;
      return { ok: true, res: parsed, elapsedMs };
    } catch (err) {
      return { ok: false, err: err instanceof Error ? err.message : String(err) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const t0 = performance.now();
  const proc = spawnSync(binPath, ["__diff-typecheck", "--stdin"], {
    input: tc.src!,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  const elapsedMs = performance.now() - t0;
  if (proc.status !== 0) {
    return {
      ok: false,
      err: `exit ${proc.status}: ${(proc.stderr || proc.stdout).trim()}`,
    };
  }
  try {
    const parsed = JSON.parse(proc.stdout.trim()) as DiffTcRes;
    return { ok: true, res: parsed, elapsedMs };
  } catch (err) {
    return {
      ok: false,
      err: `invalid JSON: ${err instanceof Error ? err.message : String(err)} :: ${proc.stdout.slice(0, 200)}`,
    };
  }
}

// Fixture Suite

function buildCases(): TcCase[] {
  const cases: TcCase[] = [];

  const add = (
    id: string,
    group: TcCase["group"],
    src: string,
    expected: ExpectedSpec,
    opts?: { oracleCheck?: boolean; maxElapsedMs?: number },
  ) => {
    cases.push({
      id,
      group,
      src,
      oracleCheck: opts?.oracleCheck ?? group !== "l1",
      expected,
      maxElapsedMs: opts?.maxElapsedMs,
    });
  };

  const addFiles = (
    id: string,
    group: TcCase["group"],
    files: Record<string, string>,
    expected: ExpectedSpec,
    oracleCheck = group !== "l1",
  ) => {
    cases.push({ id, group, files, oracleCheck, expected });
  };

  // --- 3. Pattern & DecisionTree Parity ---

  add(
    "pattern/product-closed-adt-wildcard-banned",
    "pattern",
    wrapMod(`
pub type Color =
  | Red
  | Blue

pub struct Box(a) {
  value: a,
}

pub fn bad(p: (Box(Int), Box(Color))) -> Int = {
  match p {
    (Box { value: 0 }, Box { value: Red }) => 1,
    _ => 2,
  }
}
`),
    { ok: false, code: "WildcardOnAdtForbidden" },
  );

  // --- 4. Domains, Opaques & Contracts ---

  // --- 5. Traits, B2/S5 Unification, Rigid Vars & Calls ---

  add(
    "trait/fn-eq-forbidden",
    "trait",
    wrapMod(`
pub fn bad(a: fn(Int) -> Int, b: fn(Int) -> Int) -> Bool = {
  a == b
}
`),
    { ok: false, code: "NonEqType" },
  );

  add(
    "unify/h1-reject-fn-narrowing-return",
    "unify",
    wrapMod(`
pub domain Usd = Int in 0..=100
pub fn mk(f: fn(Usd, Usd) -> Usd) -> Int = { 0 }
pub fn bad() -> Int = {
  let g = fn(a: Usd, b: Usd) => a - b
  mk(f: g)
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 6. ArrayBuilder Region Soundness ---

  // --- 7. Phase 1 L1 Caps, Uses, Realm Compatibility & HOF Disjointness ---

  add(
    "l1/cap-server-in-client-rejected",
    "l1",
    `module App.Ui
realm client

pub cap DbRead in realm server

pub fn render() -> Int
  uses { DbRead }
= {
  0
}
`,
    { ok: false, code: "RealmViolation" },
  );

  add(
    "l1/cap-propagated-in-uses",
    "l1",
    `module App.Svc2
realm server

pub cap Clock in realm shared

pub fn read_clock() -> Int
  uses { Clock }
= {
  0
}

pub fn ok_caller() -> Int
  uses { Clock }
= {
  read_clock()
}
`,
    { ok: true, fnUses: { ok_caller: ["Clock"] } },
  );

  // --- 8. `#317` Soundness Regression Cases ---
  add(
    "l1/pure-calls-impure-without-uses",
    "l1",
    `module App.PureLeak
realm server

pub cap Db in realm server

pub fn query() -> Int
  uses { Db }
= {
  0
}

pub fn pure_caller() -> Int = {
  query()
}
`,
    { ok: false, code: "MissingCapability" },
  );

  add(
    "domain/decimal-mul-bad-args",
    "domain",
    wrapMod(`
import Core.Decimal

pub fn bad() -> Decimal53(2) = {
  Decimal.mul("bad", true, to: 2, round: HalfEven)
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "pattern/non-exhaustive-tuple-lit",
    "pattern",
    wrapMod(`
pub fn bad(p: (Bool, Bool)) -> Int = {
  match p {
    (true, false) => 1,
  }
}
`),
    { ok: false, code: "NonExhaustiveMatch" },
  );

  // --- 9. `#341` Adversarial Soundness Regression Cases ---

  add(
    "trait/try-catch-unrelated-ctor",
    "trait",
    wrapMod(`
pub error E1 =
  | A
pub error E2 =
  | B

pub fn g() -> Int fails E1 = {
  fail E1.A
}

pub fn bad() -> Int = {
  try { g() } catch {
    E2.B => 0,
  }
}
`),
    { ok: false, code: "UnknownPatternConstructor" },
  );

  add(
    "pattern/let-destructure-non-tuple",
    "pattern",
    wrapMod(`
pub fn bad() -> Int = {
  let (a, b) = 1
  a + b
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 10. Neon XHigh Gate #1 Reproducers (`#350` B1–B7) ---

  add(
    "unify/neon-b3-bogus-qualified-path",
    "unify",
    wrapMod(`
pub fn bad() -> Int = {
  Totally.Bogus.Path.anything(1)
}
`),
    { ok: false, code: "UnknownConstructor" },
  );

  add(
    "trait/neon-b5-hof-map-fail",
    "trait",
    wrapMod(`
import Core.Array

pub error Boom =
  | Bad

pub fn bad(xs: Array(Int)) -> Array(Int) fails Boom = {
  Array.map(xs, fn(x: Int) => {
    if x == 0 { fail Boom.Bad }
    x
  })
}
`),
    { ok: false, code: "InvalidFailError" },
  );

  add(
    "l1/neon-b5-fnty-ghost-cap",
    "l1",
    `module App.GhostCap
realm server

pub fn bad(f: fn() -> Int uses { NonExistentCap }) -> Int = {
  0
}
`,
    { ok: false, code: "UnknownCapability" },
  );

  add(
    "pattern/neon-b6-record-field-color-wild",
    "pattern",
    wrapMod(`
pub type Color =
  | Red
  | Blue

pub struct Rec {
  c: Color,
}

pub fn bad(r: Rec) -> Int = {
  match r {
    Rec { c: _ } => 1,
  }
}
`),
    { ok: false, code: "WildcardOnAdtForbidden" },
  );

  add(
    "pattern/neon-b6-overlap-or-some",
    "pattern",
    wrapMod(`
pub type Opt =
  | None
  | Some(Bool)

pub fn bad(o: Opt) -> Int = {
  match o {
    Some(true) | Some(_) => 1,
    None => 0,
  }
}
`),
    { ok: false, code: "OverlappingOrPattern" },
  );

  add(
    "pattern/neon-b6-let-true-neg",
    "pattern",
    wrapMod(`
pub fn bad(b: Bool) -> Int = {
  let true = b
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "l1/neon-b7-foreign-fn-call",
    "l1",
    `module App.Gw
realm server

foreign npm "stripe" as Stripe
foreign fn Stripe.charge(amount: Int) -> Int
  idempotent true
  uses { Http }

pub fn run_charge() -> Int
  uses { Http }
= {
  Stripe.charge(amount: 100)
}
`,
    { ok: true, fnUses: { run_charge: ["Http"] } },
  );

  const t26Lets = Array.from({ length: 26 }, (_, i) => `  let x${i + 1} = (x${i}, x${i})`).join("\n");

  // --- 11. `#367` Narrowing & Perf Lock-In Cases ---

  add(
    "perf/pipe-try-30",
    "perf",
    wrapMod(`
pub error E =
  | Boom
pub fn g(_ x: Int) -> Int fails E = { fail Boom }
pub fn f(x: Int) -> Int fails E = {
  x${" |> g?".repeat(30)}
}
`),
    { ok: true },
    { maxElapsedMs: 250 },
  );

  const gjDagX = Array.from({ length: 60 }, (_, i) => `  let x${i + 1} = (x${i}, x${i})`).join("\n");
  const gjDagY = Array.from({ length: 60 }, (_, i) => `  let y${i + 1} = (y${i}, y${i})`).join("\n");
  add(
    "perf/generic-join-60",
    "perf",
    wrapMod(`
pub domain U = Int in 0..=100
pub fn two(p: a, q: a) -> Int = { 0 }
pub fn f(a: U, b: U) -> Int = {
  let x0 = a - b
  let y0 = a
${gjDagX}
${gjDagY}
  two(p: x60, q: y60)
}
`),
    { ok: true },
    { oracleCheck: false, maxElapsedMs: 250 },
  );

  const topLets4k = Array.from({ length: 4000 }, (_, i) => `pub let c${i}: Int = ${i ? `c${i - 1}` : "1"}`).join("\n");
  add(
    "perf/top-lets-4000",
    "perf",
    wrapMod(topLets4k),
    { ok: true },
    { oracleCheck: false, maxElapsedMs: 250 },
  );

  // --- 12. `#410` Seed-2 Fuzz & Depth Regressions ---
  add(
    "region/fuzz2-paren-array-build-escape",
    "region",
    wrapMod(`
import Core.Array

pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let put = fn(g: fn() -> ()) => o.push(g)
    let ys: Array(Int) = (Array.build)(fn(i) => { (fn() => i.push(1)) |> put })
  })
}
`),
    { ok: false, code: "UnknownField" },
  );

  // --- 13. DAG Performance Gates ---
  const dag22Lets = Array.from({ length: 22 }, (_, i) => `  let x${i + 1} = (x${i}, x${i})`).join("\n");

  const dag60Lets = Array.from({ length: 60 }, (_, i) => `  let x${i + 1} = (x${i}, x${i})`).join("\n");

  // --- 14. Gate #3 Typecheck Regressions ---

  // --- 15. Astra c64/c65 Array.{push,set,concat} label/order/type & DAG perf ---
  for (const [id, expr, code] of [
    ["core/array-push-wrong-first-label", "Array.len(Array.push(wrong: [1], value: n))", "ArgumentOrderOrLabelMismatch"],
    ["core/array-concat-xs-first-label", "Array.len(Array.concat(xs: [1], ys: [n]))", "ArgumentOrderOrLabelMismatch"],
    ["core/array-concat-non-array", "Array.concat(n, ys: n)", "TypeMismatch"],
    ["core/array-pipe-set-swapped", "Array.get([1] |> Array.set(value: n, i: 0), 0)", "ArgumentOrderOrLabelMismatch"],
    ["core/array-pipe-concat-missing-ys", "Array.get([1] |> Array.concat([n]), 0)", "MissingArgumentLabel"],
  ] as const) {
    add(
      id,
      "core",
      wrapMod(`
import Core.Array
pub fn bad(n: Int) -> Int = {
  ${expr}
}
`),
      { ok: false, code },
    );
  }
  const dag28Lets = Array.from({ length: 28 }, (_, i) => `  let x${i + 1} = (x${i}, x${i})`).join("\n");

  // --- 16. Opus c65 B3 contextual Array.concat typing ---

  // --- 17. Astra c66 #2 multi-element compound array joins ---

  // --- 18. Neon C66-3 Array.fold init: D~ with narrowed step fn value ---

  // --- 19. Opus c67 mixed record array element join ---

  // --- 20. Astra c67 #3 recursive compound deferred fold callback check ---
  for (const [id, decl, accTy, initExpr] of [
    ["domain/c67-fold-pair-unnarrowed-sfn-reject", "", "(D, Int)", "(a + a, 1)"],
    ["domain/c67-fold-array-unnarrowed-sfn-reject", "", "Array(D)", "[a + a]"],
    ["domain/c67-fold-record-unnarrowed-sfn-reject", "", "{ q: D }", "{ q: a + a }"],
    ["domain/c67-fold-struct-unnarrowed-sfn-reject", "pub struct Box(t) { v: t }\n", "Box(D)", "Box { v: a + a }"],
    ["domain/c67-fold-adt-unnarrowed-sfn-reject", "pub type Opt(t) = | None | Some(t)\n", "Opt(D)", "Some(a + a)"],
  ] as const) {
    add(
      id,
      "domain",
      wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
${decl}fn sfn(acc: ${accTy}, x: Int) -> ${accTy} = { acc }
pub export fn wrap(a: D) -> Int = {
  let empty: Array(Int) = []
  let result = Array.fold(empty, init: ${initExpr}, step: sfn)
  0
}
`),
      { ok: false, code: "TypeMismatch" },
    );
  }

  // --- 21. Neon C67-1 Parts 2 & 3 + C67-4 Repros 2 & 3 ---

  // --- 22. Astra c68 #4 Array.fold order/import & #6 generic opaque ---
  add(
    "core/c68-fold-swapped-args-reject",
    "core",
    wrapMod(`
import Core.Array
fn plus(a: Int, b: Int) -> Int = { a + b }
pub export fn wrap(n: Int) -> Int = { Array.fold([1], step: plus, init: n) }
`),
    { ok: false, code: "ArgumentOrderOrLabelMismatch" },
  );
  add(
    "core/c68-fold-pipe-swapped-args-reject",
    "core",
    wrapMod(`
import Core.Array
fn plus(a: Int, b: Int) -> Int = { a + b }
pub export fn wrap(n: Int) -> Int = { [1] |> Array.fold(step: plus, init: n) }
`),
    { ok: false, code: "ArgumentOrderOrLabelMismatch" },
  );
  add(
    "core/c68-fold-pipe-no-import-reject",
    "core",
    wrapMod(`
fn plus(a: Int, b: Int) -> Int = { a + b }
pub export fn wrap(n: Int) -> Int = { [1] |> Array.fold(init: n, step: plus) }
`),
    { ok: false, code: "UnknownConstructor" },
  );

  // --- 23. Commit 69 #780 #4a/#4b/#4c ---
  add(
    "core/c69-pipe-core-array-fold-no-import-reject",
    "core",
    wrapMod(`
pub export fn f() -> Int = { [1, 2, 3] |> Core.Array.fold(init: 0, step: fn(a, x) => a + x) }
`),
    { ok: false, code: "UnknownConstructor" },
  );

  // --- 24. Neon C69-1 Split.tt generic Opaque mismatch (matches Phase 0A: reject) & Secret structural assignability ---
  add(
    "domain/c69-secret-array-push-mixed-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain Qty = Int in 0..=10
pub export fn f(a: Qty) -> Int = {
  Array.len(Array.push([Secret.wrap(a), Secret.wrap(a + a)], value: Secret.wrap(a)))
}
`),
    { ok: true },
    { oracleCheck: false },
  );

  // --- 25. Opus c69 B11 disallow double opaque wrap ---

  // --- 26. Astra c69 / Neon C69-1/4b/6/7 ---
  add(
    "core/c69-fold-invariant-first-arg-reject",
    "core",
    wrapMod(`
import Core.Array
pub export fn f(n: Int) -> Int = {
  Array.fold(invariant (i, a) => [1], init: n, step: fn(a, b) => a + b)
}
`),
    { ok: false, code: "ArgumentOrderOrLabelMismatch" },
  );
  add(
    "domain/c69-outer-flip-reject",
    "domain",
    wrapMod(`
pub opaque type Inner = Int
pub opaque type Outer = Inner
pub fn wrong(x: Outer) -> Inner = { x }
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "core/c69-direct-core-array-fold-no-import-reject",
    "core",
    wrapMod(`
pub export fn f() -> Int = { Core.Array.fold([1, 2], init: 0, step: fn(a, b) => a + b) }
`),
    { ok: false, code: "UnknownConstructor" },
  );

  // --- 27. Commit 70 #829 contextual generic call/struct return propagation (MaybeBox, InnerTuple, GenStruct, StructGen, U1) ---
  add(
    "domain/c70-struct-gen-contextual-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type Box(a) = a
pub struct S(a) { b: Box(a) }
fn boxed(v: a) -> S(a) = {
  let b: Box(a) = v
  S { b: b }
}
let x: D = D.from_int(6)
let bad: S(D) = boxed(v: x + x)
pub export fn wrap(n: Int) -> Int = { n }
`),
    { ok: true },
  );

  // --- 28. Commit 71 #836 Astra c70 contextual typing, NoHint reject, and opaque invariance ---
  add(
    "domain/c71-no-hint-opaque-infer-reject",
    "domain",
    wrapMod(`
pub opaque type Box(a) = a
fn id_box(b: Box(a)) -> Box(a) = { b }
pub export fn wrap(n: Int) -> Int = {
  let b = id_box(b: n)
  n
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 29. Commit 71 #845 Opus/Neon C70 blockers: C70-1, C70-2a, C70-2b, B14, C70-4, B12 ---
  add(
    "unify/c71-static-sink-bypass-reject",
    "unify",
    wrapMod(`
fn sql_sink(q: StaticText) -> Text = { q }
fn bypass(f: fn(a) -> Text, x: a) -> (a, Text) = { (x, f(x)) }
pub export fn run(user_sql: Text) -> Text = {
  let r: (Text, Text) = bypass(f: sql_sink, x: user_sql)
  r.1
}
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );
  add(
    "domain/c71-struct-fnbox-live-esc-reject",
    "domain",
    wrapMod(`
pub domain Qty = Int in 0..=10
pub opaque type FnBox(a) = fn(Int) -> a
pub struct Wrap(a) { fb: FnBox(a) }
fn mk_fb(g: fn(Int) -> a) -> FnBox(a) = { g }
pub export fn run(q: Qty) -> Int = {
  let f_un = fn(i: Int) => q + q
  let fb_un = mk_fb(g: f_un)
  let w_un = Wrap { fb: fb_un }
  let w_nar: Wrap(Qty) = w_un
  0
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c71-nested-struct-fn-variance-reject",
    "domain",
    wrapMod(`
pub domain Qty = Int in 0..=10
pub struct Inner(a) { f: fn(Int) -> a }
pub struct Outer(a) { inn: Inner(a) }
pub export fn run(q: Qty) -> Int = {
  let f_un = fn(i: Int) => q + q
  let inn = Inner { f: f_un }
  let o_un = Outer { inn: inn }
  let o_nar: Outer(Qty) = o_un
  0
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c71-fn-contextual-take-reject",
    "domain",
    wrapMod(`
pub domain Qty = Int in 0..=10
fn take(f: fn(Int) -> a, x: a) -> (fn(Int) -> a, a) = { (f, x) }
pub export fn run(q: Qty) -> Int = {
  let g = fn(i: Int) => q + q + q
  let p: (fn(Int) -> Qty, Qty) = take(f: g, x: q + q)
  0
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 30. Commit 72 #871 Astra c71 findings (#1, #3, #4, #5, #6) ---
  add(
    "unify/c72-return-type-struct-never-fn-reject",
    "unify",
    wrapMod(`
pub struct S(a) { f: fn(a) -> Text, v: a }
fn coerce(z: Never) -> Text = { z }
pub export fn run(n: Int) -> Text = {
  let s = S { f: coerce, v: n }
  s.f(s.v)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c72-auto-plain-domain-mismatch-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type Box(a) = a
fn id_box(b: Box(a)) -> Box(a) = { b }
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let b = id_box(b: x)
  n
}
`),
    { ok: false, code: "DomainMismatch" },
  );

  // --- 31. Commit 72 #879 Opus c71 B16a/B16b/B16c + f22 ---
  add(
    "unify/c72-b16c-struct-spread-never-fn-reject",
    "unify",
    wrapMod(`
fn nev(z: Never) -> Text = { z }
pub struct Z(a) { f: fn(a) -> Text, x: a }
pub export fn main(n: Int) -> Text = {
  let z = Z { f: fn(a: Int) => "ok", x: n }
  let z2 = Z { ..z, f: nev }
  let f = z2.f
  f(z2.x)
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 32. Commit 72 #886 Neon C71-1 (find_subst_for_var_name Fn/Secret/ArrayBuilder) & C71-2 (spread base) ---
  add(
    "unify/c72-c71-1-boxfn-mismatch-reject",
    "unify",
    wrapMod(`
pub struct BoxFn(a, b) { f: fn(a) -> b }
pub export fn main() -> Int = {
  let bf: BoxFn(Text, Bool) = BoxFn { f: fn(x: Int) => x + 1 }
  0
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "trait/c72-c71-1-need-eq-fn-ret-ok",
    "trait",
    wrapMod(`
fn need_eq(f: fn(Int) -> a) -> Int where a: Eq = { 1 }
pub export fn main() -> Int = { need_eq(f: fn(i: Int) => i + 1) }
`),
    { ok: true },
  );
  add(
    "unify/c72-c71-2-spread-base-never-fn-reject",
    "unify",
    wrapMod(`
fn coerce(z: Never) -> Text = { z }
pub type Opt(a) = | Just(a) | Nothing
pub struct S(a) { f: fn(a) -> Text, x: Opt(a) }
pub export fn main(n: Int) -> Int = {
  let base: S(Never) = S { f: coerce, x: Nothing }
  let s: S(Int) = S { ..base, x: Just(n) }
  0
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 33. Commit 73 #895 Opus c72 B18b (no Block/Paren unwrap on pipe targets) & fo27-fo29 ---
  add(
    "domain/c73-b18b-pipe-block-reject",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
fn hold(x: a) -> fn(Int) -> a = { fn(k: Int) => x }
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let h: fn(Int) -> Q = (q + q) |> { hold }
  if h(1) > Q.max { 99 } else { 1 }
}
`),
    { ok: false, code: "DomainMismatch" },
  );

  // --- 34. Commit 73 #903 Astra c72 findings (#1, #3, #5, #6) ---
  add(
    "unify/c73-reverse-struct-never-fn-reject",
    "unify",
    wrapMod(`
pub type Opt(b) = | Just(b) | Nothing
fn coerce(z: Never) -> Text = { z }
pub struct S(a, b) { f: (fn(a) -> Text, Opt(b)), v: a }
pub export fn wrap(n: Int) -> Text = {
  let s = S { v: n, f: (coerce, Nothing) }
  s.f.0(s.v)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c73-later-struct-reject",
    "domain",
    wrapMod(`
pub opaque type B(a) = a
pub struct S(a) { v: B(a), b: a }
pub export fn wrap(n: Int) -> Int = {
  let s = S { v: n, b: n }
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c73-later-record-reject",
    "domain",
    wrapMod(`
pub opaque type B(a) = a
pub type S(a) = | Mk { v: B(a), b: a }
pub export fn wrap(n: Int) -> Int = {
  let s = Mk { v: n, b: n }
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c73-later-dom-struct-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type B(a) = a
pub struct S(a) { v: B(a), b: a }
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let s = S { v: x + x, b: x }
  1
}
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "domain/c73-rigid-tuple-ok",
    "domain",
    wrapMod(`
pub opaque type B(a) = a
pub type S(a) = | Mk(a, B(a))
fn go(n: t) -> Int = {
  let s = Mk(n, n)
  1
}
pub export fn wrap(n: Int) -> Int = { go(n: n) }
`),
    { ok: true },
  );
  add(
    "domain/c73-rigid-struct-ok",
    "domain",
    wrapMod(`
pub opaque type B(a) = a
pub struct S(a) { v: a, b: B(a) }
fn go(n: t) -> Int = {
  let s = S { v: n, b: n }
  1
}
pub export fn wrap(n: Int) -> Int = { go(n: n) }
`),
    { ok: true },
  );
  add(
    "domain/c73-rigid-record-ok",
    "domain",
    wrapMod(`
pub opaque type B(a) = a
pub type S(a) = | Mk { v: a, b: B(a) }
fn go(n: t) -> Int = {
  let s = Mk { v: n, b: n }
  1
}
pub export fn wrap(n: Int) -> Int = { go(n: n) }
`),
    { ok: true },
  );

  // --- 35. Commit 74 #920 Astra c73 findings (#2, #3, #5) ---
  add(
    "unify/c74-hint-plain-call-reject",
    "unify",
    wrapMod(`
fn ap(g: fn(Int) -> a) -> a = { g(1) }
pub export fn wrap(n: Int) -> Int = {
  let y: Int = (fn(i) => i + n) |> ap()
  y
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c74-peel-struct-ok",
    "domain",
    wrapMod(`
pub opaque type B(a) = a
fn go(m: a) -> B(a) = { m }
pub struct S(a) { v: a, b: a }
pub export fn wrap(n: Int) -> Int = {
  let r = go(m: n)
  let s = S { v: n, b: r }
  n
}
`),
    { ok: true },
  );
  add(
    "domain/c74-reverse-peel-fn-ok",
    "domain",
    wrapMod(`
pub opaque type B(a) = a
fn go(m: a) -> B(a) = { m }
fn f(v: a, b: a) -> Int = { 1 }
pub export fn wrap(n: Int) -> Int = {
  let r = go(m: n)
  let s = f(v: r, b: n)
  n
}
`),
    { ok: true },
  );

  // --- 36. Commit 74 #930 Opus B19c (parenthesized requires fn) & Neon C73-2 spread confirmations ---

  // --- 37. Commit 75 #942 Astra c74 findings (#3, #4, #5, #6, #7, #8) ---
  add(
    "domain/c75-empty-opaque-array-ok",
    "domain",
    wrapMod(`
pub opaque type B = Int
fn id(v: a) -> a = { v }
pub export fn wrap(n: Int) -> Int = {
  let v: Array(B) = id(v: [])
  n
}
`),
    { ok: true },
  );
  add(
    "core/c75-requires-inside-paren-reject",
    "core",
    wrapMod(`
fn foo(x: Int) -> Int requires x > 0 = { x }
pub export fn wrap(n: Int) -> Int requires (foo)(n) == n = { n }
`),
    { ok: false, code: "RequiresFunctionAsValueForbidden" },
  );
  add(
    "unify/c75-empty-lambda-pipe-reject",
    "unify",
    wrapMod(`
fn ap(g: fn(Int) -> a) -> a = { g(0) }
pub export fn wrap(n: Int) -> Int = {
  let y: Array(Int) = (fn(i: Int) => []) |> ap
  n
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 38. Commit 75 #949 Opus c74 regressions (B20a & B20c) ---
  add(
    "domain/c75-b20c-spread-opaque-invariant-reject",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub opaque type Op(a) = a
fn mk_op(v: a) -> Op(a) = { v }
pub struct P2(a) { x: a, y: a }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let a = P2 { x: mk_op(v: q + q), y: mk_op(v: q + q) }
  let b: P2(Op(Q)) = P2 { ..a, x: mk_op(v: q) }
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 39. Commit 75 #954 Neon c74 C74-3 (hint_only compound opaque forwarding) ---

  // --- 40. Commit 76 #962 Astra c75 findings (#1, #2, #3, #4, #6) ---
  add(
    "domain/c76-overflow-spread-literal-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub struct S(a) { v: a }
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(6)
  let init = S { v: q + q }
  let s: S(D) = S { ..init, v: 9007199254740992 }
  n
}
`),
    { ok: false, code: "InvalidLiteralBounds" },
  );

  // --- 41. Commit 76 #968 Opus c75 regressions (B21a & B21b) ---
  add(
    "domain/c76-b21a-pipe-lam-tuple-opaque-reject",
    "domain",
    wrapMod(`
pub opaque type Pos = Int
  invariant self > 3
fn ap(f: fn(Int) -> a) -> a = { f(1) }
pub export fn wrap(n: Int) -> Int = {
  let v: (Pos, Int) = (fn(z: Int) => (n, 1)) |> ap
  v.0
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 42. Commit 76 #976 Neon c75 findings (#1, #2, #3 residual, #4, #5) ---
  add(
    "domain/c76-from-decimal-pipe-big-vs-d53-reject",
    "domain",
    wrapMod(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub export fn wrap(n: Int) -> Int = {
  let x: DecimalBig(2) = 1.00d
  let u = x |> Usd.from_decimal
  n
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c76-from-int-pipe-int32-reject",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let x: Int32 = 5
  let q = x |> Q.from_int
  n
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 43. Commit 77 #985 Astra c76 findings (#1-#8) ---
  add(
    "domain/c77-wrong-unit-from-decimal-on-int-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let y = D.from_decimal(0.05d)
  n
}
`),
    { ok: false, code: "UnknownField" },
  );
  add(
    "domain/c77-from-int-labeled-arg-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let y = D.from_int(x: 5)
  n
}
`),
    { ok: false, code: "ArityMismatch" },
  );
  add(
    "core/c77-try-map-inline-lambda-unhandled-reject",
    "core",
    wrapMod(`
import Core.Array
pub error E = | Bad
pub export fn wrap(n: Int) -> Int fails E = {
  let y = Array.try_map([n], fn(x: Int) => fail Bad)
  7
}
`),
    { ok: false, code: "UnhandledFailure" },
    { oracleCheck: false },
  );

  // --- 44. Commit 77 #989 Opus c76 blockers (B22a & B22b) ---
  add(
    "core/c77-b22b-neg-bigint-and-decbig-ok",
    "core",
    wrapMod(`
pub domain B = BigInt in -100..=100
pub opaque type OB = B
pub domain DB = DecimalBig(2) in -100.00d..=100.00d
pub export fn wrap(n: Int) -> Int = {
  let i: BigInt = -5
  let j: BigInt = -99999999999999999999
  let b: B = -5
  let ob: OB = -5
  let db: DecimalBig(2) = -5.00d
  let ddb: DB = -5.00d
  let x: Int32 = -2147483648
  match i { -5 => 1, _ => 2, }
}
`),
    { ok: true },
  );

  // --- 45. Commit 77 #997 B22a partial substitution across compound fields ---
  add(
    "domain/c77-b22a-partial-subst-fn-field-spread-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct W(a) { v: a, f: fn(Int) -> a }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let s = W { v: q, f: fn(k: Int) => q }
  let s2 = W { ..s, f: fn(k: Int) => q }
  let s3: W(Q) = W { v: q, f: fn(k: Int) => q + q }
  if s2.v > Q.max { 99 } else { 1 }
}
`),
    { ok: true },
  );

  // --- 46. Commit 77 #1007 Secret/Opaque prior-subst, Fn contravariance, partial-subst hints ---
  add(
    "domain/c77-1007-secret-prior-subst-reject",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct CS(a, b) { first: a, pair: (Secret(a), b) }
pub export fn wrap(n: Int, s: Secret(Int)) -> Int = {
  let q = Q.from_int(n)
  let _ = CS { first: q, pair: (s, "a") }
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c77-1007-fn-param-contravariant-narrow-reject",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct CF(a, b) { first: a, f: fn((a, Int)) -> b }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let base = CF { first: q, f: fn(p) => 1 }
  let _ = CF { first: q + q, f: base.f }
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 47. Commit 77 #1009 Neon XHigh Commit 76 findings (#1-#4) ---
  add(
    "domain/c77-neon1-scale-mismatch-blk-if-pipe",
    "domain",
    wrapMod(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub export fn wrap(n: Int) -> Int = {
  let _ = Usd.from_decimal({ 1.0000d })
  1
}
`),
    { ok: false, code: "ScaleMismatch" },
  );
  add(
    "domain/c77-neon43-scale-mismatch-decbig-annot",
    "domain",
    wrapMod(`
pub export fn wrap(n: Int) -> Int = {
  let y: DecimalBig(2) = 1.0000d
  1
}
`),
    { ok: false, code: "ScaleMismatch" },
  );
  add(
    "domain/c77-neon41-try-catch-hint-only-pos-reject",
    "domain",
    wrapMod(`
pub error Bad = | Bad { msg: Text }
fn boom(x: Int) -> Int fails Bad = { fail Bad { msg: "e" } }
pub opaque type Pos = Int invariant self > 0
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Array(Pos) = {
  id(v: try {
    let _ = boom(x: n)?
    [n]
  } catch { Bad { .. } => [n] })
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "core/c77-neon3-try-map-pipe-boom-unhandled",
    "core",
    wrapMod(`
import Core.Array
pub error Bad = | Bad { msg: Text }
fn boom(x: Int) -> Int fails Bad = { fail Bad { msg: "e" } }
pub export fn wrap(n: Int) -> Int fails Bad = {
  let xs = [n] |> Array.try_map(boom)
  1
}
`),
    { ok: false, code: "UnhandledFailure" },
    { oracleCheck: false },
  );

  // --- 48. Commit 78 #1020 Astra C77 findings (#2, #4, #7, #8, #9) ---
  add(
    "domain/c78-astra2-contract-int53-overflow-reject",
    "domain",
    wrapMod(`
pub export fn wrap(n: Int) -> Int
  requires n < 9007199254740992
= { n }
`),
    { ok: false, code: "InvalidLiteralBounds" },
  );
  add(
    "domain/c78-astra2-contract-dec53-overflow-reject",
    "domain",
    wrapMod(`
pub export fn wrap(n: Int) -> Int
  requires 1.00d < 90071992547409.92d
= { n }
`),
    { ok: false, code: "InvalidLiteralBounds" },
  );
  add(
    "perf/c78-astra4-meet-domain-narrowing-dag24",
    "perf",
    wrapMod(`
import Core.Array
pub domain Q = Int in 0..=10
pub struct S(a) { v: a }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let a0 = q + q
  let b0 = q
  let a1 = (a0, a0)
  let b1 = (b0, b0)
  let a2 = (a1, a1)
  let b2 = (b1, b1)
  let a3 = (a2, a2)
  let b3 = (b2, b2)
  let a4 = (a3, a3)
  let b4 = (b3, b3)
  let a5 = (a4, a4)
  let b5 = (b4, b4)
  let a6 = (a5, a5)
  let b6 = (b5, b5)
  let a7 = (a6, a6)
  let b7 = (b6, b6)
  let a8 = (a7, a7)
  let b8 = (b7, b7)
  let a9 = (a8, a8)
  let b9 = (b8, b8)
  let a10 = (a9, a9)
  let b10 = (b9, b9)
  let a11 = (a10, a10)
  let b11 = (b10, b10)
  let a12 = (a11, a11)
  let b12 = (b11, b11)
  let a13 = (a12, a12)
  let b13 = (b12, b12)
  let a14 = (a13, a13)
  let b14 = (b13, b13)
  let a15 = (a14, a14)
  let b15 = (b14, b14)
  let a16 = (a15, a15)
  let b16 = (b15, b15)
  let a17 = (a16, a16)
  let b17 = (b16, b16)
  let a18 = (a17, a17)
  let b18 = (b17, b17)
  let a19 = (a18, a18)
  let b19 = (b18, b18)
  let a20 = (a19, a19)
  let b20 = (b19, b19)
  let a21 = (a20, a20)
  let b21 = (b20, b20)
  let a22 = (a21, a21)
  let b22 = (b21, b21)
  let a23 = (a22, a22)
  let b23 = (b22, b22)
  let a24 = (a23, a23)
  let b24 = (b23, b23)
  let xs = Array.push([S { v: a24 }], value: S { v: b24 })
  Array.len(xs)
}
`),
    { ok: true },
    { maxElapsedMs: 250 },
  );
  add(
    "core/c78-astra9-try-map-dedup-error-defs",
    "core",
    wrapMod(`
import Core.Array
pub error Bad = | Bad { msg: Text }
pub export fn wrap(n: Int) -> Int fails Bad = {
  let xs = Array.try_map([n], fn(x: Int) => if x > 1 { fail Bad { msg: "a" } } else { fail Bad { msg: "b" } })?
  Array.len(xs)
}
`),
    { ok: true },
    { oracleCheck: false },
  );

  // --- 49. Commit 78 #1042 Neon XHigh Commit 77 blockers (#1-#5) ---
  add(
    "domain/c78-neon31-fn-slot-variance-compounds-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct Box(a) { v: a }
pub type Mb(a) = | None | Some(a)
pub struct CF(a, b) { first: a, f: fn(Box(a)) -> b }
pub struct CR(a, b) { first: a, f: fn({ a: a }) -> b }
pub struct CM(a, b) { first: a, f: fn(Mb(a)) -> b }
pub struct CO(a, b) { first: a, f: fn(Int) -> { a: a } }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let base_b = CF { first: q + q, f: fn(b) => 1 }
  let _ = CF { first: q, f: base_b.f }
  let base_r = CR { first: q + q, f: fn(r) => 1 }
  let _ = CR { first: q, f: base_r.f }
  let base_m = CM { first: q + q, f: fn(m) => 1 }
  let _ = CM { first: q, f: base_m.f }
  let base_o = CO { first: q, f: fn(i: Int) => { a: q } }
  let _ = CO { first: q + q, f: base_o.f }
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c78-neon31-fn-slot-sink-contra-reject",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct Sink(a) { put: fn(a) -> Int }
pub struct CS(a, b) { first: a, f: fn(Sink(a)) -> b }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let base = CS { first: q + q, f: fn(s) => 1 }
  let _ = CS { first: q, f: base.f }
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c78-neon32-arr-join-fn-field-qtilde-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct S(a) { x: a, f: fn(Int) -> a }
pub type R(a) = | MkR { x: a, f: fn(Int) -> a }
pub type T(a) = | MkT(a, fn(Int) -> a)
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let bs = S { x: q + q, f: fn(i: Int) => q + q }
  let xs = [bs, S { x: q, f: fn(i: Int) => q + q }]
  let br = MkR { x: q + q, f: fn(i: Int) => q + q }
  let rs = [br, MkR { x: q, f: fn(i: Int) => q + q }]
  let bt = MkT(q + q, fn(i: Int) => q + q)
  let ts = [bt, MkT(q, fn(i: Int) => q + q)]
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c78-neon43-opaque-chain-single-layer-reject",
    "domain",
    wrapMod(`
pub opaque type O1 = BigInt
pub opaque type O2 = O1
pub export fn wrap(n: Int) -> Int = {
  let x: O2 = -99999999999999999999
  1
}
`),
    { ok: false, code: "InvalidLiteralBounds" },
  );

  // --- 50. Commit 79 #1056 Opus C78 generic fn hint_only & nested (D, a) ---
  add(
    "domain/c79-opus-gen-nested-d-a-array-and-struct-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub struct R(a) { v: a }
fn fa(xs: Array((D, a))) -> Int = 1
fn fr(r: R((D, a))) -> Int = 1
pub export fn wrap(n: Int) -> Int = {
  let _ = fa(xs: [(11, 1)])
  let _ = fr(r: R { v: (11, 1) })
  1
}
`),
    { ok: true, minNarrowings: 2 },
  );

  // --- 51. Commit 79 #1062 Astra C78 findings (#5, #6, #7, #11) ---
  add(
    "perf/c79-astra7-fn-slot-compat-rec-dag18",
    "perf",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct S(a, b) { first: a, f: fn(a) -> b }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let a0 = q + q
  let b0 = q
  let a1 = { l: a0, r: a0, m: a0 }
  let b1 = { l: b0, r: b0, m: b0 }
  let a2 = { l: a1, r: a1, m: a1 }
  let b2 = { l: b1, r: b1, m: b1 }
  let a3 = { l: a2, r: a2, m: a2 }
  let b3 = { l: b2, r: b2, m: b2 }
  let a4 = { l: a3, r: a3, m: a3 }
  let b4 = { l: b3, r: b3, m: b3 }
  let a5 = { l: a4, r: a4, m: a4 }
  let b5 = { l: b4, r: b4, m: b4 }
  let a6 = { l: a5, r: a5, m: a5 }
  let b6 = { l: b5, r: b5, m: b5 }
  let a7 = { l: a6, r: a6, m: a6 }
  let b7 = { l: b6, r: b6, m: b6 }
  let a8 = { l: a7, r: a7, m: a7 }
  let b8 = { l: b7, r: b7, m: b7 }
  let a9 = { l: a8, r: a8, m: a8 }
  let b9 = { l: b8, r: b8, m: b8 }
  let a10 = { l: a9, r: a9, m: a9 }
  let b10 = { l: b9, r: b9, m: b9 }
  let a11 = { l: a10, r: a10, m: a10 }
  let b11 = { l: b10, r: b10, m: b10 }
  let a12 = { l: a11, r: a11, m: a11 }
  let b12 = { l: b11, r: b11, m: b11 }
  let a13 = { l: a12, r: a12, m: a12 }
  let b13 = { l: b12, r: b12, m: b12 }
  let a14 = { l: a13, r: a13, m: a13 }
  let b14 = { l: b13, r: b13, m: b13 }
  let a15 = { l: a14, r: a14, m: a14 }
  let b15 = { l: b14, r: b14, m: b14 }
  let a16 = { l: a15, r: a15, m: a15 }
  let b16 = { l: b15, r: b15, m: b15 }
  let a17 = { l: a16, r: a16, m: a16 }
  let b17 = { l: b16, r: b16, m: b16 }
  let a18 = { l: a17, r: a17, m: a17 }
  let b18 = { l: b17, r: b17, m: b17 }
  let s = S { first: a18, f: fn(x) => 1 }
  let _ = S { first: b18, f: s.f }
  1
}
`),
    { ok: true },
    { maxElapsedMs: 250 },
  );

  // --- 52. Commit 79 #1070 Neon C78 blockers (#4.1, #5, #6a, #6b) ---
  add(
    "domain/c79-neon-c78-5-mixed-opaque-domain-hint-only-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub opaque type Pos = Int invariant self > 0
pub struct Pair(a) { x: a, y: a }
pub type AT(a) = | MkT(a, a)
pub type AR(a) = | MkR { x: a, y: a }
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = n
  let q = Q.from_int(n)
  let r1: Pair((Pos, Q)) = id(v: Pair { x: (p, q), y: (p, 11) })
  let r2: AT((Pos, Q)) = id(v: MkT((p, q), (p, 11)))
  let r3: AR((Pos, Q)) = id(v: MkR { x: (p, q), y: (p, 11) })
  1
}
`),
    { ok: true, minNarrowings: 3 },
  );
  add(
    "domain/c79-neon-c78-6a-nested-tuple-fn-field-reject",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct STup(a) { x: a, p: (Int, fn(Int) -> a) }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let base = STup { x: q + q, p: (1, fn(i: Int) => q + q) }
  let xs = [base, STup { x: q, p: (2, fn(i: Int) => q + q) }]
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c79-neon-c78-6b-contract-unann-decbig-ok",
    "domain",
    wrapMod(`
pub export fn wrap(n: Int) -> Int
  requires 90071992547409.92d > 0.00d
= { n }
`),
    { ok: true },
  );

  // --- 53. Commit 80 #1083 Astra C79 blockers (B4–B7) ---
  add(
    "domain/c80-b6-finite-float-rev-add-reject",
    "domain",
    wrapMod(`
pub export fn wrap(y: FiniteFloat) -> Bool = 1.25 + y > 0.0
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c80-b7-dup-var-field-reject",
    "domain",
    wrapMod(`
pub type A = | Mk { x: Int }
pub export fn wrap() -> Int = {
  let v = Mk { x: 1, x: 2 }
  1
}
`),
    { ok: false, code: "DuplicateField" },
  );

  // --- 54. Commit 80 #1089 Opus C79 blockers (B25a, B25c, B25d, B25e) ---
  add(
    "domain/c80-b25d-if-unann-tup-opaque-lit-reject",
    "domain",
    wrapMod(`
pub opaque type Pos = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = n
  let y = if n > 0 { (p, 1) } else { (5, 1) }
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 55. Commit 80 #1097 Neon C79-7/C79-8 audit ---
  add(
    "domain/c80-c79-8-ofp-inv-rev-reject",
    "domain",
    `module Test.Mod

pub opaque type OFP = FiniteFloat invariant 0.0 < self
`,
    { ok: false, code: "TypeMismatch" },
  );

  // --- 56. Commit 80 #1104 Reviewer recursive/mutual ADT variance ---
  add(
    "domain/c80-rev-mutual-adt-dom-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub type A(a) = | NA | CA(a, B(a))
pub type B(a) = | NB | CB(a, A(a))
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(n)
  let a: A(D) = id(v: CA(q, CB(q + q, NA)))
  1
}
`),
    { ok: true, minNarrowings: 2 },
  );
  add(
    "domain/c80-rev-sink-list-contra-reject",
    "domain",
    wrapMod(`
pub type SinkList(a) = | SNil | SCons(fn(a) -> Int, SinkList(a))
pub export fn wrap(s: SinkList(Int)) -> Int = {
  let bad: SinkList(Never) = s
  1
}
`),
    { ok: true },
  );

  // --- 57. Commit 81 #1112 Astra C80 blockers (C80-4..C80-8) ---
  add(
    "domain/c81-c80-7-var-spread-reject",
    "domain",
    wrapMod(`
pub type A = | Mk { x: Int }
pub export fn wrap(n: Int) -> Int = {
  let v = A.Mk { ..n, x: n }
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c81-c80-7-err-dup-field-reject",
    "domain",
    wrapMod(`
pub error E = | Bad { x: Int }
pub export fn wrap(n: Int) -> Int = {
  let e = Bad { x: n, x: 2 }
  1
}
`),
    { ok: false, code: "DuplicateField" },
  );

  // --- 58. Commit 81 #1113 Opus C80 blockers (R1/S1, R2/S3, R3, bonuses) ---
  add(
    "domain/c81-opus-s1-arr-fold-narrow-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(n)
  let y = Array.get([q, Array.fold([n], init: q, step: fn(acc, i) => acc + acc)], 1)
  1
}
`),
    { ok: true, minNarrowings: 2 },
  );

  // --- 59. Commit 81 #1123 Neon C80-5 & C80-4 MapPos ---

  // --- 60. Commit 82 #1135 Opus C81 blockers (T1, T4, T5) ---
  add(
    "domain/c82-t1-builder-gen-pu-rev-reject",
    "domain",
    wrapMod(`
import Core.Array
fn pu(b: ArrayBuilder(a), v: a) -> () = ArrayBuilder.push(b, v)
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    pu(b: b, v: "s")
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c82-t4-array-get-nested-opaque-reject",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type B = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let y: (B, Int) = Array.get([(n, 1)], 0)
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c82-t4-array-get-rec-opaque-reject",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type B = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let y: { a: B } = Array.get([{ a: n }], 0)
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c82-t4-array-get-arr-opaque-reject",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type B = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let y: Array(B) = Array.get([[n]], 0)
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 61. Commit 82 #1146 Astra/Neon C81 blockers ---
  add(
    "domain/c82-c81-5-id-spread-override-bool-ok",
    "domain",
    wrapMod(`
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let z: { x: Bool } = id(v: { ..{ x: n }, x: true })
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c82-c81-8-map-pos-id-and-if-ok",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = 1
  let z1: Array(Pos) = id(v: Array.map([n], fn(i) => 0 - i))
  let z2: Array(Pos) = id(v: Array.map([n], fn(i) => if n > 0 { p } else { 1 }))
  let x1 = if n > 9 { [p] } else { Array.map([n], fn(i) => 1) }
  let x2 = if n > 9 { [p] } else { Array.map([n], fn(i) => 0 - i) }
  let x3 = if n > 9 { [p] } else { [n] |> Array.map(fn(i) => 1) }
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c82-c81-11-tup-rec-unann-reject",
    "domain",
    wrapMod(`
pub type A = | Mk(Int)
pub type B = | Mk { x: Int }
pub export fn wrap(n: Int) -> Int = {
  let z = Mk { x: n }
  1
}
`),
    { ok: false, code: "AmbiguousConstructor" },
  );

  // --- 62. Commit 82 #1155 shared bare tuple constructors ---
  add(
    "domain/c82-rev-shared-tup-ctor-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub type A = | Mk(Int)
pub type B = | Mk(D)
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(n)
  let z: B = Mk(q)
  match z {
    Mk(x) => if x > 0 { 6 } else { 1 },
  }
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c82-rev-shared-tup-ctor-unann-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub type A = | Mk(Int)
pub type B = | Mk(D)
pub export fn wrap(n: Int) -> Int = {
  let z = Mk(n)
  1
}
`),
    { ok: false, code: "AmbiguousConstructor" },
  );

  // --- 63. Commit 83 #1161 Opus U1 ArrayBuilder region preservation ---
  add(
    "domain/c83-u1-builder-ret-pt-reject",
    "domain",
    wrapMod(`
import Core.Array
fn pt(b: ArrayBuilder(Text)) -> () = ArrayBuilder.push(b, "s")
fn ret(b: ArrayBuilder(a)) -> ArrayBuilder(a) = b
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    ArrayBuilder.push(b, n)
    let c = ret(b: b)
    pt(b: c)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 64. Commit 83 #1180 Astra/Neon C82 typechecker blockers ---
  add(
    "domain/c83-c82-10-qual-tup-owner-reject",
    "domain",
    wrapMod(`
pub type A = | Mk(Int)
pub type B = | Mk(Int)
pub export fn wrap(n: Int) -> Int = {
  let z: B = B.Mk(n)
  let bad: A = B.Mk(n)
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c83-c82-8-map-nested-opaque-ok",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = 1
  let x1 = if n > 9 { [(p, 1)] } else { Array.map([n], fn(i) => (1, i)) }
  let x2 = if n > 9 { [[p]] } else { Array.map([n], fn(i) => [1]) }
  let x3 = if n > 9 { [{ k: p }] } else { Array.map([n], fn(i) => { k: 1 }) }
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c83-c82-13-piped-builtins-ok",
    "domain",
    wrapMod(`
import Core.Array
import Core.Int
import Core.Text
pub export fn wrap(n: Int) -> Int = {
  let a = [n, 2] |> Array.get(0)
  let b = [1, 2, 3] |> Array.slice(start: 0, end: 2)
  let c = "hello" |> Text.utf8_byte_len()
  let d = n |> Int.div_euclid(rhs: 2)
  a + Array.len(b) + c + d
}
`),
    { ok: true },
  );
  add(
    "domain/c83-pipe-builder-push-ok",
    "domain",
    wrapMod(`
import Core.Array
import Core.Float64
pub export fn wrap(n: Int) -> Int = {
  let arr: Array(Int) = Array.build(fn(b) => {
    b |> ArrayBuilder.push(n)
    let _k = b |> ArrayBuilder.len()
    ()
  })
  let _cmp = 1.0 |> Float64.total_cmp(rhs: 2.0)
  Array.len(arr) + _cmp
}
`),
    { ok: true },
  );
  add(
    "domain/c83-rev-builder-ret-struct-tup-reject",
    "domain",
    wrapMod(`
import Core.Array
pub struct H(a) { b: ArrayBuilder(a) }
fn rh(b: ArrayBuilder(a)) -> (H(a), Int) = (H { b: b }, 1)
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    let p = rh(b: b)
    ArrayBuilder.push(p.0.b, "s")
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c83-rev-builder-ret-nested-struct-reject",
    "domain",
    wrapMod(`
import Core.Array
pub struct H(a) { b: ArrayBuilder(a) }
pub struct G(a) { h: H(a) }
fn rg(b: ArrayBuilder(a)) -> G(a) = G { h: H { b: b } }
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    ArrayBuilder.push(rg(b: b).h.b, "s")
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c83-rev-builder-ret-adt-reject",
    "domain",
    wrapMod(`
import Core.Array
pub type W(a) = | W(ArrayBuilder(a))
fn rw(b: ArrayBuilder(a)) -> W(a) = W(b)
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    let w = rw(b: b)
    match w {
      W(b2) => ArrayBuilder.push(b2, "s"),
    }
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c83-rev-slice-pipe-order-reject",
    "domain",
    wrapMod(`
import Core.Array
pub export fn wrap() -> Array(Int) = [1, 2, 3] |> Array.slice(end: 2, start: 0)
`),
    { ok: false, code: "ArgumentOrderOrLabelMismatch" },
  );
  add(
    "domain/c83-rev-slice-pipe-missing-label-reject",
    "domain",
    wrapMod(`
import Core.Array
pub export fn wrap() -> Array(Int) = [1, 2, 3] |> Array.slice(0, 2)
`),
    { ok: false, code: "MissingArgumentLabel" },
  );

  // --- 65. Commit 84 #1201 Neon XHigh C83 blockers ---
  add(
    "domain/c84-c83-1-adt-tuple-wrap-rev-reject",
    "domain",
    wrapMod(`
import Core.Array
pub type H(a) = | Mk(ArrayBuilder(a))
fn pu_h(h: H(Text)) -> () = match h { Mk(b) => ArrayBuilder.push(b, "s") }
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    let h = Mk(b)
    ArrayBuilder.push(b, n)
    pu_h(h: h)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c84-c83-1-adt-rec-wrap-reject",
    "domain",
    wrapMod(`
import Core.Array
pub type H(a) = | Mk { b: ArrayBuilder(a) }
fn pu_h(h: H(Text)) -> () = match h { Mk { b } => ArrayBuilder.push(b, "s") }
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    let h = Mk { b: b }
    pu_h(h: h)
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c84-c83-1-struct-2lvl-gen-reject",
    "domain",
    wrapMod(`
import Core.Array
pub struct H(a) { b: ArrayBuilder(a) }
pub struct G(a) { h: H(a) }
fn pu_g(g: G(a), v: a) -> () = ArrayBuilder.push(g.h.b, v)
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    let g = G { h: H { b: b } }
    pu_g(g: g, v: "s")
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c84-c83-1-struct-tup-wrap-reject",
    "domain",
    wrapMod(`
import Core.Array
pub struct W(a) { p: (ArrayBuilder(a), Int) }
fn pu_w(w: W(Text)) -> () = ArrayBuilder.push(w.p.0, "s")
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    let w = W { p: (b, 1) }
    pu_w(w: w)
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c84-c83-1-struct-rec-wrap-reject",
    "domain",
    wrapMod(`
import Core.Array
pub struct R(a) { r: { b: ArrayBuilder(a) } }
fn pu_r(r: R(Text)) -> () = ArrayBuilder.push(r.r.b, "s")
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    let r = R { r: { b: b } }
    pu_r(r: r)
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c84-c83-1-struct-arr-wrap-reject",
    "domain",
    wrapMod(`
import Core.Array
pub struct A(a) { bs: Array(ArrayBuilder(a)) }
fn pu_a(a: A(Text)) -> () = ArrayBuilder.push(Array.get(a.bs, 0), "s")
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    let a = A { bs: [b] }
    pu_a(a: a)
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c84-c83-5-pipe-arr-is-empty-reject",
    "domain",
    wrapMod(`
import Core.Array
pub export fn wrap() -> Bool = [1, 2] |> Array.is_empty()
`),
    { ok: false, code: "UnknownField" },
  );
  add(
    "domain/c84-c83-5-pipe-bare-1arg-ok",
    "domain",
    wrapMod(`
import Core.Array
import Core.Text
pub export fn wrap() -> Int = {
  let a = "hello" |> Text.utf8_byte_len
  let b = [1, 2] |> Array.len
  let c = if "hi" |> Text.is_empty { 1 } else { 0 }
  a + b + c
}
`),
    { ok: true },
  );
  add(
    "domain/c84-c83-5-pipe-int-no-import-reject",
    "domain",
    wrapMod(`
pub export fn wrap(n: Int) -> Int = n |> Int.div_euclid(rhs: 2)
`),
    { ok: false, code: "UnknownConstructor" },
  );
  add(
    "domain/c84-c83-5-pipe-f64-no-import-reject",
    "domain",
    wrapMod(`
pub export fn wrap() -> Int = 1.0 |> Float64.total_cmp(rhs: 2.0)
`),
    { ok: false, code: "UnknownConstructor" },
  );
  add(
    "domain/c84-c83-5-pipe-core-text-no-import-reject",
    "domain",
    wrapMod(`
pub export fn wrap() -> Int = "hi" |> Core.Text.utf8_byte_len()
`),
    { ok: false, code: "UnknownConstructor" },
  );
  add(
    "domain/c84-c83-5-arr-get-labeled-reject",
    "domain",
    wrapMod(`
import Core.Array
pub export fn wrap() -> Int = Array.get([1, 2], i: 0)
`),
    { ok: false, code: "ArgumentOrderOrLabelMismatch" },
  );
  add(
    "domain/c84-c83-5-pipe-arr-get-labeled-reject",
    "domain",
    wrapMod(`
import Core.Array
pub export fn wrap() -> Int = [1, 2] |> Array.get(i: 0)
`),
    { ok: false, code: "ArgumentOrderOrLabelMismatch" },
  );
  add(
    "domain/c84-c83-5-pipe-builder-push-labeled-reject",
    "domain",
    wrapMod(`
import Core.Array
pub export fn wrap() -> Int = Array.len(Array.build(fn(b) => { b |> ArrayBuilder.push(item: 1) }))
`),
    { ok: false, code: "ArityMismatch" },
  );
  add(
    "domain/c84-c83-6-if-elseif-match-compound-opaque-ok",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = 1
  let z1: Array(Int) = id(v: Array.map([n], fn(i) => if i > 10 { p } else if i > 0 { p } else { 1 }))
  let z2: Array((Int, Int)) = id(v: Array.map([n], fn(i) => if i > 0 { (p, 1) } else { (1, 1) }))
  let z3: Array(Int) = id(v: Array.map([n], fn(i) => match i { 0 => 1, _ => p }))
  Array.len(z1) + Array.len(z2) + Array.len(z3)
}
`),
    { ok: true },
  );

  // --- 66. Commit 84 #1213 Opus V1-V6 + Astra C83-2/3/8/9/10/11/12 ---
  add(
    "domain/c84-v1-ret-closure-reject",
    "domain",
    wrapMod(`
import Core.Array
fn mkf(b: ArrayBuilder(a)) -> fn(a) -> () = fn(x) => ArrayBuilder.push(b, x)
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    mkf(b: b)("s")
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c84-v1-if-struct-2b-reject",
    "domain",
    wrapMod(`
import Core.Array
pub struct H(a) { b: ArrayBuilder(a) }
pub export fn wrap(n: Int) -> Int = {
  let a1 = Array.build(fn(b) => {
    let a2 = Array.build(fn(o) => {
      let x = if n > 0 { H { b: b } } else { H { b: o } }
      ArrayBuilder.push(x.b, 1)
      ()
    })
    ArrayBuilder.push(b, Array.len(a2))
  })
  Array.len(a1)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c84-v1-arr-struct-2b-reject",
    "domain",
    wrapMod(`
import Core.Array
pub struct H(a) { b: ArrayBuilder(a) }
pub export fn wrap(n: Int) -> Int = {
  let a1 = Array.build(fn(b) => {
    let a2 = Array.build(fn(o) => {
      let xs = [H { b: b }, H { b: o }]
      ArrayBuilder.push(Array.get(xs, 0).b, 1)
      ()
    })
    ArrayBuilder.push(b, Array.len(a2))
  })
  Array.len(a1)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c84-v1-h2-2param-reject",
    "domain",
    wrapMod(`
import Core.Array
pub struct H2(a, b) { x: ArrayBuilder(a), y: ArrayBuilder(b) }
fn pu(h: H2(Text, Bool)) -> () = {
  ArrayBuilder.push(h.x, "s")
  ArrayBuilder.push(h.y, true)
}
pub export fn wrap(n: Int) -> Int = {
  let a1 = Array.build(fn(b) => {
    let a2 = Array.build(fn(o) => {
      let h = H2 { x: b, y: o }
      pu(h: h)
      ArrayBuilder.push(b, n)
      ()
    })
    Array.len(a2)
    ()
  })
  Array.len(a1)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c84-c83-2-ambig-catch-reject",
    "domain",
    wrapMod(`
pub error E = | Bad(Int)
pub error F = | Bad(Int)
fn boom(n: Int) -> Int fails { E, F } = fail E.Bad(n)
pub export fn wrap(n: Int) -> Int = {
  try { boom(n: n)? } catch { Bad(x) => x, }
}
`),
    { ok: false, code: "UnknownPatternConstructor" },
  );
  add(
    "domain/c84-c83-11-nonunit-err-val-reject",
    "domain",
    wrapMod(`
pub error E = | Bad(Int)
pub export fn wrap() -> Int = {
  let z = E.Bad
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c84-c83-10-pipe-get-arity-reject",
    "domain",
    wrapMod(`
import Core.Array
pub export fn wrap(n: Int) -> Int = [n] |> Array.get()
`),
    { ok: false, code: "ArityMismatch" },
  );
  add(
    "domain/c84-v6-neg-generic-boom-ok",
    "domain",
    wrapMod(`
pub error E = | A
pub fn boom() -> a fails E = { fail A }
pub export fn wrap() -> Int fails E = - { boom()? }
`),
    { ok: true },
  );
  add(
    "domain/c84-v6-fail-bad-unambig-ok",
    "domain",
    wrapMod(`
pub error E = | Bad(Int)
pub error F = | Bad(Int)
pub export fn wrap(n: Int) -> Int fails F = { fail Bad(n) }
`),
    { ok: true },
  );
  add(
    "domain/c84-v6-eq-z-Z-ok",
    "domain",
    wrapMod(`
pub type A = | Mk(Int) | Z
pub type B = | Mk(Int) | Z
pub export fn wrap(n: Int) -> Bool = {
  let z: B = B.Mk(n)
  z == Z
}
`),
    { ok: true },
  );
  add(
    "domain/c84-v6-eq-Z-z-reject",
    "domain",
    wrapMod(`
pub type A = | Mk(Int) | Z
pub type B = | Mk(Int) | Z
pub export fn wrap(n: Int) -> Bool = {
  let z: B = B.Mk(n)
  Z == z
}
`),
    { ok: false, code: "AmbiguousConstructor" },
  );

  // --- 67. Commit 84 #1228 Monster Audit Bug C, E, F ---
  add(
    "domain/c84-rev-e-arr-get-tup-pos-int-reject",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
pub export fn wrap() -> Int = {
  let p: Pos = 1
  let _z: (Int, Text) = Array.get([(p, "a")], 0)
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c84-rev-f-101010-match-async-call-ok",
    "domain",
    wrapMod(`
pub fn h() -> Int uses { Async } = { 1 }
pub export fn wrap() -> Int uses { Async } = { (match 1 { _ => h, })().await }
`),
    { ok: true },
  );
  add(
    "domain/c84-rev-f-202020-gen-boom-plus-fail-ok",
    "domain",
    wrapMod(`
pub error E = | A
pub fn boom() -> a fails E = { fail A }
pub export fn wrap() -> Int fails E = { boom()? + { fail A } }
`),
    { ok: true },
  );
  add(
    "domain/c84-rev-f-5551234-ver-eq-if-add-ok",
    "domain",
    wrapMod(`
pub domain Version = Int in 1..=100
pub struct Row { version: Version }
pub export fn wrap(row: Row, next: Row) -> Bool = next.version == if true { 1 } else { row.version } + 1
`),
    { ok: true },
  );
  add(
    "domain/c84-rev-f-424242-lit-cmp-if-dom-ok",
    "domain",
    wrapMod(`
pub domain S = Int in 0..=100
pub export fn wrap(x: S) -> Bool = { 500 < if true { x } else { 1 } }
`),
    { ok: true },
  );
  add(
    "domain/c84-rev-f-987654-fail-gen-boom-ok",
    "domain",
    wrapMod(`
pub error E = | A
pub fn boom() -> a fails E = { fail A }
pub export fn wrap() -> Int fails E = { fail { boom()? } }
`),
    { ok: true },
  );

  // --- 68. Commit 85 #1238 Neon XHigh B1/B2/B5/B6/B7 ---
  add(
    "domain/c85-b5-errset-nullary-ambig-reject",
    "domain",
    wrapMod(`
pub error E1 = | Boom
pub error E2 = | Boom
pub export fn wrap() -> Int fails { E1, E2 } = { fail Boom }
`),
    { ok: false, code: "AmbiguousConstructor" },
  );
  add(
    "domain/c85-b6-err-eq-boom-ok",
    "domain",
    wrapMod(`
pub error E = | Boom | Other
pub export fn wrap(e: E) -> Bool = e == Boom
`),
    { ok: true },
  );
  add(
    "domain/c85-b6-let-map-bad-ret-reject",
    "domain",
    wrapMod(`
import Core.Array
pub export fn wrap() -> Array(Int) = {
  let g = Array.map
  g([1], fn(x: Int) => "hi")
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  // --- 69. Commit 85 #1248 Opus 5.6 High & Astra 6.3 XHigh ---
  add(
    "domain/c85-astra4-err-no-payload-reject",
    "domain",
    wrapMod(`
pub error E = | Bad(Int)
pub export fn wrap() -> E = {
  let z: E = Bad
  z
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "region/c85-astra4-ab-push-labeled-reject",
    "region",
    wrapMod(`
import Core.Array
import Core.ArrayBuilder
pub export fn wrap() -> Array(Int) = {
  Array.build(fn(b) => { ArrayBuilder.push(b, item: 1) })
}
`),
    { ok: false, code: "ArityMismatch" },
  );
  add(
    "region/c85-astra4-ab-len-nonbuilder-reject",
    "region",
    wrapMod(`
import Core.ArrayBuilder
pub export fn wrap(n: Int) -> Int = { ArrayBuilder.len(n) }
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "core/c85-astra4-pipe-core-arr-no-import-reject",
    "core",
    wrapMod(`
pub export fn wrap(n: Int) -> Int = { [n] |> Core.Array.len() }
`),
    { ok: false, code: "UnknownConstructor" },
  );
  add(
    "core/c85-astra4-pipe-arr-map-no-import-reject",
    "core",
    wrapMod(`
pub export fn wrap(n: Int) -> Array(Int) = { [n] |> Array.map(fn(x) => x + 1) }
`),
    { ok: false, code: "UnknownConstructor" },
  );
  // --- 70. Commit 86 #1276 Neon XHigh C2-C6 ---
  add(
    "region/c86-neon-c4-oneb-join-reject",
    "region",
    wrapMod(`
import Core.Array
pub opaque type OneB = ArrayBuilder(Int)
pub export fn wrap(n: Int) -> Array(Int) = {
  Array.build(fn(b1) => {
    let _y = Array.build(fn(b2) => {
      let o1: OneB = b1
      let o2: OneB = b2
      let _j = if n > 0 { o1 } else { o2 }
      ()
    })
    ()
  })
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "region/c86-neon-c4-twob-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub opaque type TwoB = (ArrayBuilder(Int), ArrayBuilder(Int))
pub export fn wrap() -> Array(TwoB) = {
  Array.build(fn(outer) => {
    let _ys = Array.build(fn(inner) => {
      let t: TwoB = (outer, inner)
      outer.push(t)
    })
    ()
  })
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  // --- 71. Commit 86 #1280 Astra & #1283 Opus ---
  add(
    "region/c86-astra-err-rec-leak-reject",
    "region",
    wrapMod(`
import Core.Array
import Core.ArrayBuilder
pub error E = | Leak { b: ArrayBuilder(E) }
pub export fn wrap() -> Array(E) = {
  Array.build(fn(b) => { ArrayBuilder.push(b, Leak { b: b }) })
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "region/c86-astra-b-props-ok",
    "region",
    wrapMod(`
import Core.Array
pub export fn wrap(n: Int) -> Array(Int) = {
  Array.build(fn(b) => {
    b.push(b.len)
    let put = b.push
    put(n)
    n |> b.push()
  })
}
`),
    { ok: true },
  );
  add(
    "region/c86-astra-b-push-labeled-reject",
    "region",
    wrapMod(`
import Core.Array
pub export fn wrap(n: Int) -> Array(Int) = {
  Array.build(fn(b) => { b.push(item: n) })
}
`),
    { ok: false, code: "ArityMismatch" },
  );
  add(
    "core/c86-opus-pipe-no-dec-reject",
    "core",
    wrapMod(`
pub export fn wrap(n: Int) -> Int = {
  let _x = 1.00d |> Decimal.mul_int(n)
  0
}
`),
    { ok: false, code: "UnknownConstructor" },
  );
  add(
    "core/c86-astra-pipe-no-arr-push-reject",
    "core",
    wrapMod(`
pub export fn wrap(n: Int) -> Array(Int) = { [n] |> Core.Array.push(value: n) }
`),
    { ok: false, code: "UnknownConstructor" },
  );
  // --- 72. Commit 87 #1303 Neon XHigh D1-D6 ---
  add(
    "domain/c87-neon-d5-dmul-int32-reject",
    "domain",
    wrapMod(`
import Core.Decimal
pub export fn wrap(x: Int32) -> Int = {
  let _r = Decimal.mul_int(1.00d, x)
  0
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c87-neon-d5-dmul-pipe-if-domain-reject",
    "domain",
    wrapMod(`
import Core.Decimal
pub domain D = Int in 0..=10
pub export fn wrap(n: Int, q: D) -> Int = {
  let _r = 1.00d |> Decimal.mul_int(if n > 0 { q } else { q })
  0
}
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "core/c87-neon-d6-fc-core-text-no-import-reject",
    "core",
    wrapMod(`
pub export fn wrap() -> Bool = {
  let f: fn(Text) -> Bool = Core.Text.is_empty
  f("")
}
`),
    { ok: false, code: "UnknownConstructor" },
  );
  add(
    "core/c87-neon-d6-fc-arr-contains-no-import-reject",
    "core",
    wrapMod(`
pub export fn wrap() -> Bool = {
  let f: fn(Array(Int), Int) -> Bool = Array.contains
  f([1], 1)
}
`),
    { ok: false, code: "UnknownConstructor" },
  );
  add(
    "domain/c84-c83-9-id-if-pos-int-reject",
    "domain",
    wrapMod(`
pub opaque type Pos = Int invariant self > 0
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = 1
  let z: Int = id(v: if n > 0 { p } else { 1 })
  z
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- Commit 88 (#1330 Neon E1-E5 + §4 & #1333 Opus Blockers 1-4) ---
  add(
    "region/c88-e2-exploitb1-unwrap-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub struct WrapF { f: fn(Int) -> () }
pub opaque type OF = WrapF
pub export fn wrap() -> () = {
  let _xs = Array.build(fn(outer) => {
    let _ys = Array.build(fn(inner) => {
      let w: OF = WrapF { f: fn(x) => inner.push(x) }
      let u: WrapF = w
      outer.push(u)
    })
    ()
  })
  ()
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "region/c88-e2-orec-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub struct WrapF { f: fn(Int) -> () }
pub opaque type ORec = { w: WrapF }
pub export fn wrap() -> () = {
  let _xs = Array.build(fn(outer) => {
    let _ys = Array.build(fn(inner) => {
      let w: ORec = { w: WrapF { f: fn(x) => inner.push(x) } }
      outer.push(w)
    })
    ()
  })
  ()
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "region/c88-opus1-match-nested-adt-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub type O(a) = | S(a) | N
pub export fn wrap() -> () = {
  let _xs = Array.build(fn(outer) => {
    let _ys = Array.build(fn(inner) => {
      let w: O(ArrayBuilder(Int)) = match O.S(O.S(inner)) {
        O.S(t) => t,
        O.N => O.N,
      }
      outer.push(w)
    })
    ()
  })
  ()
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c88-e3a-pipe-mix-dec53-decbig-reject",
    "domain",
    wrapMod(`
import Core.Decimal
pub export fn wrap(a: Decimal53(2), b: DecimalBig(2)) -> DecimalBig(2) =
  a |> Decimal.mul(b, to: 2, round: HalfEven)
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c88-e3a-direct-mix-dec53-decbig-reject",
    "domain",
    wrapMod(`
import Core.Decimal
pub export fn wrap(a: Decimal53(2), b: DecimalBig(2)) -> DecimalBig(2) =
  Decimal.mul(a, b, to: 2, round: HalfEven)
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c88-e3b-dmul-named-arg-reject",
    "domain",
    wrapMod(`
import Core.Decimal
pub export fn wrap(a: Decimal53(2), n: Int) -> Decimal53(2) =
  Decimal.mul_int(a, n: n)
`),
    { ok: false, code: "ArgumentOrderOrLabelMismatch" },
  );
  add(
    "domain/c88-e3b-pipe-dmul-named-arg-reject",
    "domain",
    wrapMod(`
import Core.Decimal
pub export fn wrap(a: Decimal53(2), n: Int) -> Decimal53(2) =
  a |> Decimal.mul_int(n: n)
`),
    { ok: false, code: "ArgumentOrderOrLabelMismatch" },
  );
  add(
    "domain/c88-e4-map-nested-let-rec-reject",
    "domain",
    wrapMod(`
import Core.Array
domain Pos = Int in 1..=10
fn id(v: { x: Int }) -> { x: Int } = v
pub export fn wrap(p: Pos) -> Array({ x: Int }) =
  Array.map([1], fn(_i) => {
    let r: { x: Int } = id(v: { x: p })
    r
  })
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "domain/c88-opus3-contains-none-some-ok",
    "domain",
    wrapMod(`
import Core.Array
pub type O(a) = | N | S(a)
pub export fn wrap(n: Int) -> Bool = Array.contains([O.N], O.S(n))
`),
    { ok: true },
  );
  add(
    "domain/c88-astra-contains-labeled-reject",
    "domain",
    wrapMod(`
import Core.Array
pub export fn wrap(n: Int) -> Bool = Array.contains([n], x: n)
`),
    { ok: false, code: "ArgumentOrderOrLabelMismatch" },
  );
  add(
    "unify/c88-rev-447213-blk-boom-ok",
    "unify",
    `module Test.Int
realm shared
pub error E =
  | A
pub fn boom() -> a fails E = { fail A }
pub fn f() -> Int fails E = { { boom }()? }
`,
    { ok: true },
  );

  // --- Commit 89 (#1356 Opus Commit 88 Review Fixes) ---
  add(
    "region/c89-opus1-tuple-cb-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub opaque type CB = fn(Int) -> ()
pub export fn wrap() -> () = {
  let _xs: Array(Int) = Array.build(fn(o) => {
    let _ys: Array(Int) = Array.build(fn(i) => {
      let t: (CB, Int) = (fn(k: Int) => ArrayBuilder.push(i, k), 1)
      ArrayBuilder.push(o, t.0)
    })
    o.push(1)
  })
  ()
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "region/c89-opus1-arr-push-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub opaque type CB = fn(Int) -> ()
pub export fn wrap() -> () = {
  let _xs: Array(CB) = Array.build(fn(o) => {
    let _ys: Array(Int) = Array.build(fn(i) => {
      let base: Array(CB) = [fn(_k: Int) => ()]
      let next: Array(CB) = Array.push(base, value: fn(k: Int) => ArrayBuilder.push(i, k))
      ArrayBuilder.push(o, Array.get(next, 1))
    })
    ()
  })
  ()
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "region/c89-opus1-arr-concat-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub opaque type CB = fn(Int) -> ()
pub export fn wrap() -> () = {
  let _xs: Array(CB) = Array.build(fn(o) => {
    let _ys: Array(Int) = Array.build(fn(i) => {
      let a: Array(CB) = [fn(_k: Int) => ()]
      let b: Array(CB) = [fn(k: Int) => ArrayBuilder.push(i, k)]
      let c: Array(CB) = Array.concat(a, ys: b)
      ArrayBuilder.push(o, Array.get(c, 1))
    })
    ()
  })
  ()
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "stdlib/c89-opus-paren-div-euclid-ok",
    "stdlib",
    wrapMod(`
import Core.Int
pub export fn wrap() -> Int = (Int.div_euclid)(7, 2)
`),
    { ok: true },
  );
  add(
    "trait/c89-opus-let-wr-uninst-reject",
    "trait",
    wrapMod(`
pub fn wr(x: a) -> Bool where a: Eq = x == x
pub export fn wrap() -> Int = { let g = wr
  let _ = g
  0 }
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "trait/c89-opus-let-wr-annot-ok",
    "trait",
    wrapMod(`
pub fn wr(x: a) -> Bool where a: Eq = x == x
pub export fn wrap() -> Bool = { let g: fn(Int) -> Bool = wr
  g(1) }
`),
    { ok: true },
  );

  // --- Commit 89 Addendum (#1358 Neon F2, F4, F7, F8, F9) ---
  add(
    "region/c89-neon-f2-empty-arr-not-poisoned-ok",
    "region",
    wrapMod(`
import Core.Array
pub struct WrapF { f: fn(Int) -> () }
pub export fn wrap() -> () = {
  let _xs: Array(Array(WrapF)) = Array.build(fn(outer) => {
    let empty: Array(WrapF) = []
    let _ys: Array(Int) = Array.build(fn(inner) => {
      let _p = Array.push(empty, value: WrapF { f: fn(k) => inner.push(k) })
      let _c = Array.concat(empty, ys: [WrapF { f: fn(k) => inner.push(k) }])
      ()
    })
    outer.push(empty)
  })
  ()
}
`),
    { ok: true },
  );
  add(
    "domain/c89-neon-f7-pipe-div-missing-divisor-reject",
    "domain",
    wrapMod(`
import Core.Decimal
pub export fn wrap(a: Decimal53(2), b: Decimal53(2)) -> Decimal53(2) =
  a |> Decimal.div(b, to: 2, round: HalfEven)
`),
    { ok: false, code: "ArgumentOrderOrLabelMismatch" },
  );
  add(
    "domain/c89-neon-f7-pipe-mul-unexpected-b-reject",
    "domain",
    wrapMod(`
import Core.Decimal
pub export fn wrap(a: Decimal53(2), b: Decimal53(2)) -> Decimal53(2) =
  a |> Decimal.mul(b: b, to: 2, round: HalfEven)
`),
    { ok: false, code: "ArgumentOrderOrLabelMismatch" },
  );
  add(
    "domain/c89-neon-f9-fc-contains-dom-reject",
    "domain",
    wrapMod(`
import Core.Array
domain D = Int in 1..=10
pub export fn wrap() -> Int = { let g: fn(Array(D), Int) -> Bool = Array.contains
  let _ = g
  0 }
`),
    { ok: false, code: "DomainMismatch" },
  );

  // --- Commit 89 Astra Final Deltas (#1369) ---
  add(
    "domain/c89-astra-p1a-pipe-dmul-pipe-g-ok",
    "domain",
    wrapMod(`
import Core.Decimal
domain D = Int in 1..=10
fn g(n: Int) -> D = D.from_int(n)
pub export fn wrap(n: Int) -> Decimal53(2) = 1.00d |> Decimal.mul_int(n |> g())
`),
    { ok: true },
  );
  add(
    "domain/c89-astra-p1a-dmul-paren-arr-get-reject",
    "domain",
    wrapMod(`
import Core.Decimal
import Core.Array
domain D = Int in 1..=10
pub export fn wrap(n: Int) -> Decimal53(2) = Decimal.mul_int(1.00d, (Array.get)([D.from_int(n)], 0))
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "domain/c89-astra-p1b-dir-mul-unexpected-b-reject",
    "domain",
    wrapMod(`
import Core.Decimal
pub export fn wrap() -> Decimal53(2) = Decimal.mul(1.00d, b: 2.00d, to: 2, round: HalfEven)
`),
    { ok: false, code: "ArgumentOrderOrLabelMismatch" },
  );
  add(
    "type/c89-astra-p1c-fail-nullary-args-reject",
    "type",
    wrapMod(`
error Bad = | E
pub export fn wrap() -> Int fails Bad = { fail E(7) }
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- Commit 89 Reviewer A2 First-Class/Piped `b.push` Escape Fixes (#1378) ---
  for (const [id, pushLine] of [
    ["pipe-bare", `WrapF { f: fn(k: Int) => i.push(k) } |> b.push`],
    ["paren", `(b.push)(WrapF { f: fn(k: Int) => i.push(k) })`],
  ] as const) {
    add(
      `region/c89-rev-a2-fc-bpush-${id}-escape-reject`,
      "region",
      wrapMod(`
import Core.Array
pub struct WrapF { f: fn(Int) -> () }
pub export fn wrap() -> () = {
  let _xs: Array(WrapF) = Array.build(fn(o) => {
    let _ys: Array(Int) = Array.build(fn(i) => {
      let ws: Array(WrapF) = Array.build(fn(b) => {
        b.push(WrapF { f: fn(_k: Int) => () })
        ${pushLine}
      })
      o.push(Array.get(ws, 1))
    })
    ()
  })
  ()
}
`),
      { ok: false, code: "TypeMismatch" },
      { oracleCheck: false },
    );
  }

  // --- Commit 89 Reviewer Round 2 HOF Callback Value `A2` Escapes + `(Array.try_map)` (#1382) ---
  for (const [id, pushExpr] of [
    ["fold-elem", `let f = fn(_a: (), w: WrapF) => b.push(w)\n        let _ = Array.fold([WrapF { f: fn(k: Int) => i.push(k) }], init: (), step: f)`],
  ] as const) {
    add(
      `region/c89-rev-r2-hof-${id}-escape-reject`,
      "region",
      wrapMod(`
import Core.Array
pub struct WrapF { f: fn(Int) -> () }
pub export fn wrap() -> () = {
  let _xs: Array(WrapF) = Array.build(fn(o) => {
    let _ys: Array(Int) = Array.build(fn(i) => {
      let ws: Array(WrapF) = Array.build(fn(b) => {
        b.push(WrapF { f: fn(_k: Int) => () })
        ${pushExpr}
        ()
      })
      o.push(Array.get(ws, 1))
    })
    ()
  })
  ()
}
`),
      { ok: false, code: "TypeMismatch" },
      { oracleCheck: false },
    );
  }
  add(
    "type/c89-rev-r2-paren-try-map-reject",
    "type",
    wrapMod(`
import Core.Array
pub export fn wrap(n: Int) -> Array(Int) = (Array.try_map)([1, 2], fn(x) => x + n)
`),
    { ok: false, code: "UnknownField" },
  );

  // --- Commit 90 (#1389 Astra P0.2, P1-1, P1-3) ---
  for (const [id, expr, ok, code] of [
    ["slice-lbl", `(Array.slice)([n], start: 0, end: 1)`, false, "ArgumentOrderOrLabelMismatch"],
  ] as const) {
    add(
      `stdlib/c90-astra-p1-3-paren-${id}`,
      "stdlib",
      wrapMod(`
import Core.Array
pub export fn wrap(n: Int) -> Array(Int) = ${expr}
`),
      ok ? { ok: true } : { ok: false, code },
    );
  }

  add(
    "domain/c90-decbig-256-domain-ok",
    "domain",
    wrapMod(`
import Core.Decimal
pub domain B = DecimalBig(256) in 0.${"0".repeat(256)}d..=100.${"0".repeat(256)}d
pub export fn wrap() -> B = 42.${"0".repeat(256)}d
`),
    { ok: true },
  );
  add(
    "unify/c90-rev-314159-blk-boom-add-reject",
    "unify",
    `module Test.Mod
realm shared
pub error E =
  | A
pub fn boom() -> a fails E = { fail A }
pub fn f() -> Int fails E = { { boom }()? + 1 }
`,
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "unify/c90-rev-r2-blk-boom-add-rhs-ok",
    "unify",
    `module Test.Mod
realm shared
pub error E =
  | A
pub fn boom() -> a fails E = { fail A }
pub fn f() -> Int fails E = { 1 + { { boom }()? } }
`,
    { ok: true },
  );
  add(
    "unify/c90-rev-r2-blk-boom-neg-reject",
    "unify",
    `module Test.Mod
realm shared
pub error E =
  | A
pub fn boom() -> a fails E = { fail A }
pub fn f() -> Int fails E = { -{ { boom }()? } }
`,
    { ok: false, code: "TypeMismatch" },
  );

  // Commit 90 (#1410): Opus Blocker 3 (generic needle in Array.contains),
  // Neon B2 T2g (StaticText vs same-module opaque Text in Array.contains),
  // Neon M1 ((Array.try_map) without Core.Array -> UnknownConstructor),
  // Neon B4 P6f (opaque ArrayBuilder(OF) sink escape),
  // Opus safe-callback on ArrayBuilder(Int).
  add(
    "domain/c90-ob3-contains-tup-id-q-ok",
    "domain",
    wrapMod(`
import Core.Array
domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q: D = D.from_int(n)
  if Array.contains([(q + q, 1)], id(v: (q, 1))) { 1 } else { 0 }
}
`),
    { ok: true },
  );
  add(
    "opaque/c90-t2g-static-ot-direct-ok",
    "opaque",
    wrapMod(`
import Core.Array
pub opaque type OT = Text
pub export fn main(_n: Int) -> Bool = {
  let t: OT = "a"
  Array.contains(["a"], t)
}
`),
    { ok: true },
  );
  add(
    "opaque/c90-t2g-static-ot-paren-ok",
    "opaque",
    wrapMod(`
import Core.Array
pub opaque type OT = Text
pub export fn main(_n: Int) -> Bool = {
  let t: OT = "a"
  (Array.contains)(["a"], t)
}
`),
    { ok: true },
  );
  add(
    "opaque/c90-t2g-static-ot-pipe-ok",
    "opaque",
    wrapMod(`
import Core.Array
pub opaque type OT = Text
pub export fn main(_n: Int) -> Bool = {
  let t: OT = "a"
  ["a"] |> Array.contains(t)
}
`),
    { ok: true },
  );
  add(
    "stdlib/c90-m1-paren-try-map-no-import-reject",
    "stdlib",
    wrapMod(`
pub export fn main(n: Int) -> Array(Int) = (Array.try_map)([1, 2], fn(x) => x + n)
`),
    { ok: false, code: "UnknownConstructor" },
  );
  add(
    "region/c90-p6f-opaque-builder-sink-reject",
    "region",
    wrapMod(`
import Core.Array
import Core.ArrayBuilder
pub type WrapF = WrapF { f: fn(Int) -> Unit }
pub opaque type OF = WrapF
pub export fn main() -> Int = {
  let _xs = Array.build(fn(o) => {
    let _ys: Array(Int) = Array.build(fn(i: ArrayBuilder(Int)) => {
      let ws: Array(OF) = Array.build(fn(b: ArrayBuilder(OF)) => {
        b.push(WrapF { f: fn(k: Int) => () })
        let f = fn(w: WrapF) => b.push(w)
        f(WrapF { f: fn(k: Int) => i.push(k) })
      })
      ArrayBuilder.push(o, Array.get(ws, 0))
    })
    ()
  })
  0
}
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );
  add(
    "region/c90-safe-map-cb-builder-int-ok",
    "region",
    wrapMod(`
import Core.Array
import Core.ArrayBuilder
pub export fn main() -> Int = {
  let _xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {
    let p = fn(c: fn() -> Int) => { b.push(c()) }
    let _ys = Array.map([fn() => 1], p)
    ()
  })
  0
}
`),
    { ok: true },
  );

  // Commit 91 (#1429): Astra P0.1 (parenthesized (Array.*) must not shadow imported user-module
  // `let` values or missing members), P0.5 (directional (Array.{push,set,concat})), and P0.6
  // (piped Array.fold under ==/!= preserves unnarrowed domain leaves).
  cases.push({
    id: "stdlib/c91-astra-p01-paren-user-mod-let-fn-reject",
    group: "stdlib",
    files: {
      "src/Array.tt": `module Array\npub let push: fn(Array(Int), Int) -> Bool = fn(xs, x) => true\n`,
      "src/Probe.tt": `module Probe\nimport Array\nimport Core.Array\npub export fn main(n: Int) -> Int = Core.Array.len((Array.push)([n], n))\n`,
    },
    oracleCheck: true,
    expected: { ok: false, code: "TypeMismatch" },
  });
  cases.push({
    id: "stdlib/c91-astra-p01-paren-user-mod-let-int-reject",
    group: "stdlib",
    files: {
      "src/Array.tt": `module Array\npub let push: Int = 1\n`,
      "src/Probe.tt": `module Probe\nimport Array\nimport Core.Array\npub export fn main(n: Int) -> Int = Core.Array.len((Array.push)([n], n))\n`,
    },
    oracleCheck: true,
    expected: { ok: false, code: "NonCallableType" },
  });
  for (const [m, args] of [
    ["push", "[n], n"],
    ["set", "[n], 0, n"],
    ["slice", "[n], 0, 1"],
    ["concat", "[n], [n]"],
    ["contains", "[n], n"],
  ] as const) {
    cases.push({
      id: `stdlib/c91-astra-p01-paren-user-mod-missing-${m}-reject`,
      group: "stdlib",
      files: {
        "src/Array.tt": `module Array\npub fn other() -> Int = 1\n`,
        "src/Probe.tt": `module Probe\nimport Array\nimport Core.Array\npub export fn main(n: Int) -> Int = {\n  let _ = (Array.${m})(${args})\n  1\n}\n`,
      },
      oracleCheck: true,
      expected: { ok: false, code: "UnknownField" },
    });
  }
  add(
    "domain/c91-astra-p06-pipe-fold-eq-pair-ok",
    "domain",
    wrapMod(`
import Core.Array
domain D = Int in 0..=10
pub type Pair(t) = Pair { l: t, r: t }
pub export fn main(n: Int) -> Int = {
  let q: D = D.from_int(n)
  if (Pair { l: q, r: q } == ([1] |> Array.fold(init: Pair { l: q, r: q + q }, step: fn(a, i) => Pair { l: q + q, r: q }))) { 1 } else { 7 }
}
`),
    { ok: true },
  );
  add(
    "domain/c91-astra-p06-pipe-fold-eq-adt-ok",
    "domain",
    wrapMod(`
import Core.Array
domain D = Int in 0..=10
pub type V(t) = | V(t, t)
pub export fn main(n: Int) -> Int = {
  let q: D = D.from_int(n)
  if V.V(q, q) == ([1] |> Array.fold(init: V.V(q, q + q), step: fn(a, i) => V.V(q + q, q))) { 1 } else { 7 }
}
`),
    { ok: true },
  );

  // Commit 91 (#1433): Neon B2 #2 + Opus safe-callback on ArrayBuilder(Int) (direct & piped),
  add(
    "region/c91-neon-b2-wrapped-wrapf-sink-reject",
    "region",
    wrapMod(`
import Core.Array
import Core.ArrayBuilder
pub type WrapF = WrapF { f: fn(Int) -> Unit }
pub export fn main() -> Int = {
  let _xs = Array.build(fn(o) => {
    let _ys: Array(Int) = Array.build(fn(i: ArrayBuilder(Int)) => {
      let ws: Array(WrapF) = Array.build(fn(b: ArrayBuilder(WrapF)) => {
        b.push(WrapF { f: fn(k: Int) => () })
        let f = fn(g: fn(Int) -> Unit) => b.push(WrapF { f: g })
        f(fn(k: Int) => i.push(k))
      })
      ArrayBuilder.push(o, Array.get(ws, 0))
    })
    ()
  })
  0
}
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );
  add(
    "region/c91-neon-b2-wrapped-of-tuple-sink-reject",
    "region",
    wrapMod(`
import Core.Array
import Core.ArrayBuilder
pub type WrapF = WrapF { f: fn(Int) -> Unit }
pub opaque type OF = WrapF
pub export fn main() -> Int = {
  let _xs = Array.build(fn(o) => {
    let _ys: Array(Int) = Array.build(fn(i: ArrayBuilder(Int)) => {
      let ws: Array((OF, Int)) = Array.build(fn(b: ArrayBuilder((OF, Int))) => {
        b.push((WrapF { f: fn(k: Int) => () }, 1))
        let f = fn(g: fn(Int) -> Unit) => b.push((WrapF { f: g }, 1))
        f(fn(k: Int) => i.push(k))
      })
      ArrayBuilder.push(o, Array.get(ws, 0))
    })
    ()
  })
  0
}
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );
  add(
    "region/c91-neon-b2-wrapped-of-record-sink-reject",
    "region",
    wrapMod(`
import Core.Array
import Core.ArrayBuilder
pub type WrapF = WrapF { f: fn(Int) -> Unit }
pub opaque type OF = WrapF
pub export fn main() -> Int = {
  let _xs = Array.build(fn(o) => {
    let _ys: Array(Int) = Array.build(fn(i: ArrayBuilder(Int)) => {
      let ws: Array({ w: OF }) = Array.build(fn(b: ArrayBuilder({ w: OF })) => {
        b.push({ w: WrapF { f: fn(k: Int) => () } })
        let f = fn(g: fn(Int) -> Unit) => b.push({ w: WrapF { f: g } })
        f(fn(k: Int) => i.push(k))
      })
      ArrayBuilder.push(o, Array.get(ws, 0))
    })
    ()
  })
  0
}
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );
  add(
    "unify/c91-neon-m1-chain-fn-r-end-ok",
    "unify",
    `module Test.Mod
realm shared
pub error E =
  | A
pub fn boom() -> a fails E = { fail A }
pub fn f() -> Int fails E = { 1 + 2 + { { boom }()? } }
`,
    { ok: true },
  );

  // Commit 92 (#1450): piping into imported `pub let` closure in user `module Array` (and Foo),
  cases.push({
    id: "stdlib/c92-pipe-imported-foo-let-closure-ok",
    group: "stdlib",
    files: {
      "src/Foo.tt": `module Foo\npub let f: fn(Int, Int) -> Int = fn(a, b) => a * 10 + b\n`,
      "src/Main.tt": `module Main\nimport Foo\npub export fn main(n: Int) -> Int = n |> Foo.f(2)\n`,
    },
    oracleCheck: true,
    expected: { ok: true },
  });

  // Commit 92 (#1457): Neon C91-B4 (parenthesized (Array.{push,set,concat,slice}) honoring
  cases.push({
    id: "stdlib/c92-neon-b5-user-array-let-pipes-ok",
    group: "stdlib",
    files: {
      "src/Array.tt": `module Array\npub let len: fn(Array(Int)) -> Int = fn(xs) => 999\npub let foo: fn(Int) -> Int = fn(x) => x + 1\n`,
      "src/Main.tt": `module Main\nimport Array\nimport Core.Array\npub export fn main(n: Int) -> Int = ([1, 2] |> Array.len) + ([1, 2] |> Array.len()) + (n |> Array.foo()) + (n |> Array.foo)\n`,
    },
    oracleCheck: true,
    expected: { ok: true },
  });

  // Commit 92 (#1466): @reviewer unseen fuzz bugs TC 505051 (nested record spread override)
  // and TC 404040 (unannotated Decimal literal in Array.prefix_sum_by compared to Domain).
  add(
    "unify/c92-rev-tc505051-nested-spread-override-reject",
    "unify",
    wrapMod(`
pub fn bad(r: { x: Int, y: Int }) -> { x: Int, y: Int } = {
  { ..{ ..r, x: r }, x: 1 }
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // Commit 93 (#1479): Neon C92-B1 (fallible imported `pub let` pipe callee type),
  // C92-B8 #1/#2 (hint_only spread override, direct Array.len reject with user `pub let len`),
  cases.push({
    id: "stdlib/c93-neon-b8-direct-array-let-len-reject",
    group: "stdlib",
    files: {
      "src/Array.tt": `module Array\npub let len: fn(Array(Int)) -> Int = fn(xs) => 999\n`,
      "src/Main.tt": `module Main\nimport Array\nimport Core.Array\npub export fn main() -> Int = Array.len([1, 2])\n`,
    },
    oracleCheck: true,
    expected: { ok: false, code: "UnknownField" },
  });
  cases.push({
    id: "stdlib/c93-neon-b1-pipe-fallible-let-closure-ok",
    group: "stdlib",
    files: {
      "src/Foo.tt": `module Foo\npub error E = | Boom\npub let f: fn(Int) -> Int fails E = fn(x) => { if x == 0 { fail E.Boom } else { x } }\n`,
      "src/Main.tt": `module Main\nimport Foo\npub export fn main(n: Int) -> Int = try { n |> Foo.f() } catch { Boom => 99 }\n`,
    },
    oracleCheck: true,
    expected: { ok: true },
  });
  add(
    "opaque/c93-astra-p07-fstp-adt-contains-reject",
    "opaque",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
pub type Pair(x, y) = | Pair(x, y)
fn fstp(t: Pair(x, y)) -> x = match t { Pair.Pair(a, _) => a }
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([n], fstp(t: Pair.Pair(p, 1)))
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "opaque/c93-neon-b7-pipe-bare-fst2-contains-reject",
    "opaque",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
fn fst2(t: (x, y)) -> x = t.0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([n], (p, 1) |> fst2)
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // Commit 95 (#1521): Opus non-blocking #1 (piped Array.fold inside generic call w/ unbound TypeVar).
  add(
    "unify/c95-opus-pipe-fold-generic-call-ok",
    "unify",
    wrapMod(`
import Core.Array
fn hd(xs: Array(t)) -> t = Array.get(xs, 0)
pub export fn main(n: Int) -> Int = {
  let z = hd(xs: [[1, 2] |> Array.fold(init: 0, step: fn(acc, x) => acc + x)])
  z
}
`),
    { ok: true },
  );

  // Commit 95 (#1528): fuzz_typecheck seed 950101 — unannotated `if { lit } else { dom } - dom`
  // must NOT peek RHS domain as binding `arith_hint` for LHS `if` (matches Phase 0A).
  add(
    "domain/c95-950101-nested-if-sub-reject",
    "domain",
    wrapMod(`
pub domain Usd = Int in 0..=100
pub fn f(a: Usd, b: Usd) -> Usd = {
  let y = if true { if true { 1 } else { a } } else { a } - b
  a
}
`),
    { ok: false },
  );

  add(
    "domain/c96-astra-p04-direct-lam-wrong-param-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=100
fn apply(x: a, f: fn(a) -> a) -> a = f(x)
pub fn test(q: D) -> Bool = q == apply(x: q, f: fn(x: Int) => q)
`),
    { ok: false, code: "DomainMismatch" },
  );

  add(
    "domain/c96-astra-p05-fold-block-var-step-reject",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=100
pub error E = | Boom
fn boom() -> Int fails E = fail E.Boom
pub export fn main(n: Int) -> Int = try {
  let q: D = 5
  let _ = Array.fold([1], init: q - q, step: {
    let _ = boom()?
    let g = fn(a: D, i: Int) => a
    g
  })
  1
} catch { Boom => 2 }
`),
    { ok: false, code: "TypeMismatch" },
  );

  // Commit 96 (#1538): Opus non-blocking #2 & #3.
  add(
    "domain/c96-opus-nb3-toplevel-let-fallible-fn-ok",
    "domain",
    wrapMod(`
pub error E = | Boom
fn may(n: Int) -> Int fails E = fail E.Boom
pub let chk: fn(Int) -> Int fails E = fn(x: Int) => may(n: x)?
`),
    { ok: true },
  );
  add(
    "domain/c96-opus-nb3-toplevel-let-direct-call-reject",
    "domain",
    wrapMod(`
pub error E = | Boom
fn may(n: Int) -> Int fails E = fail E.Boom
pub let bad: Int = may(n: 1)
`),
    { ok: false, code: "UnhandledFailure" },
  );

  add(
    "domain/c97-astra-p02-apply-return-narrow-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn apply(x: a, f: fn(a) -> a) -> a = f(x)
pub fn run(q: D) -> Bool = q == (q |> apply(f: fn(x: D) => x + q))
`),
    { ok: true },
  );
  add(
    "domain/c97-opus-nb2-fold-ret-ann-mismatch-reject",
    "domain",
    wrapMod(`
import Core.Array
pub domain Pos = Int in 1..=100
pub fn f(n: Int) -> Int = Array.fold([1], init: n - 5, step: fn(z: Int, _w) -> Pos => z)
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "pattern/c97-rev-971101-fail-empty-rec-never-reject",
    "pattern",
    wrapMod(`
pub fn f(o: Outcome(Int, Never)) -> Bool = match o {
  Ok(_) => true,
  Fail({}) => false,
}
`),
    { ok: false, code: "PatternTypeMismatch" },
  );

  // Commit 98 (#1584): Neon C97-B2 (explicit callback param ann), C97-B3 (ensures non-return Outcome),
  add(
    "domain/c98-astra-paren-id-lit-lt-d-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn id(x: a) -> a = x
pub fn f(n: Int) -> Bool = (id)(12) < D.from_int(n)
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "pattern/c98-fuzz-980202-let-ok-refutable-reject",
    "pattern",
    wrapMod(`
pub fn f() -> Int = {
  let Ok(1) = Ok(1)
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "pattern/c99-neon-b2-let-struct-ok-reject",
    "pattern",
    wrapMod(`
pub struct Box { a: Outcome(Int, Never) }
pub fn f(o: Outcome(Int, Never)) -> Int = {
  let Box { a: Ok(v) } = Box { a: o }
  v
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "pattern/c99-astra-p02-let-rec-lit-reject",
    "pattern",
    wrapMod(`
pub fn f(n: Int) -> Int = {
  let { a: 1 } = { a: n }
  n
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "pattern/c99-astra-p02-let-rec-or-reject",
    "pattern",
    wrapMod(`
pub fn f(n: Int) -> Int = {
  let { a: 1 | 2 } = { a: n }
  n
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c99-rev-991101-fake-core-prefix-reject",
    "domain",
    wrapMod(`
import Core.Decimal
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn bad(e: Usd) -> Usd = { Core.Usd.from_decimal(e) }
`),
    { ok: false, code: "UnknownConstructor" },
  );

  // --- Commit 100 (#1612): StaticText fold ordering/named step, CovPat.Record, generic struct patterns, Outcome Or/nested variants ---
  add(
    "opaque/c100-fold-named-static-text-step-reject",
    "opaque",
    wrapMod(`
import Core.Array
fn step_st(a: StaticText, s: Text) -> Text = a ++ s
pub fn main(s: Text) -> Text = Array.fold([s], init: "a", step: step_st)
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );
  add(
    "opaque/c100-fold-named-opaque-text-step-inv-sql-reject",
    "opaque",
    wrapMod(`
import Core.Array
fn sql_len(q: StaticText) -> Int = 8
pub opaque type SqlBuf = Text
fn g(a: SqlBuf, v: Text) -> SqlBuf = a
pub fn main(user: Text) -> SqlBuf =
  Array.fold([user], init: "SELECT 1", invariant (i, acc) => sql_len(q: acc) == 8, step: g)
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );

  // Item 2: CovPat.Record (Opus B1 & NB#3)
  add(
    "pattern/c100-tup-rec-unreachable-reject",
    "pattern",
    wrapMod(`
pub fn main(n: Int) -> Int = match ({ x: n }, 1) { ({ x: 1 }, _) => 1, ({ x: 1 }, 2) => 2, _ => 3, }
`),
    { ok: false, code: "UnreachablePattern" },
  );
  add(
    "pattern/c100-ctor-rec-payload-nonexh-reject",
    "pattern",
    wrapMod(`
type Shape = | Circle { r: Int }
pub fn main(s: Shape) -> Int = match s { Circle { r: 1 } => 1, }
`),
    { ok: false, code: "NonExhaustiveMatch" },
  );
  add(
    "pattern/c100-nested-rec-ctor-or-overlap-reject",
    "pattern",
    wrapMod(`
type Ev = | Click { at: { x: Int, y: Int } }
pub fn main(e: Ev) -> Int = match e { Click { at: { x: 1 | 1, y: _ } } => 1, Click { at: _ } => 2, }
`),
    { ok: false, code: "OverlappingOrPattern" },
  );
  add(
    "pattern/c100-rec-opt-nonexh-reject",
    "pattern",
    wrapMod(`
type Opt(a) = | Some(a) | None
pub fn main(o: Opt(Int)) -> Int = match ({ x: o }, 1) { ({ x: Some(v) }, _) => v, }
`),
    { ok: false, code: "NonExhaustiveMatch" },
  );
  add(
    "pattern/c100-rec-field-order-dup-reject",
    "pattern",
    wrapMod(`
type Opt(a) = | Some(a) | None
pub fn main(n: Int, m: Int) -> Int = match Opt.Some({ x: n, y: m }) { Some({ x: 1, y: 2 }) => 1, Some({ y: 2, x: 1 }) => 2, Some({ x: v, y: w }) => v + w, None => 0, }
`),
    { ok: false, code: "UnreachablePattern" },
  );

  add(
    "pattern/c100-generic-struct-wild-closed-err-reject",
    "pattern",
    wrapMod(`
pub struct Box(a) { val: a, k: Int }
pub error E = | A | B
pub fn main(b: Box(E)) -> Int = match b { Box { val: _, k } => k, }
`),
    { ok: false, code: "WildcardOnAdtForbidden" },
  );

  add(
    "pattern/c100-ensures-outcome-fail-vars-nonexh-reject",
    "pattern",
    wrapMod(`
pub error E = | A | B
pub fn f(n: Int) -> Int fails E = n
summary rule "result" for f {
  match outcome { Ok(v) => v == 0, Fail(E.A) => true, }
}
`),
    { ok: false, code: "NonExhaustiveMatch" },
  );
  add(
    "pattern/c100-ensures-outcome-fail-or-vars-ok",
    "pattern",
    wrapMod(`
pub error E = | A | B
pub fn f(n: Int) -> Int fails E = n
summary rule "result" for f {
  match outcome { Ok(_) => true, Fail(E.A | E.B) => true, }
}
`),
    { ok: true },
  );
  add(
    "pattern/c100-ensures-outcome-errorset-ok",
    "pattern",
    wrapMod(`
pub error E1 = | A1
pub error E2 = | B1
pub fn f(n: Int) -> Int fails { E1, E2 } = n
summary rule "result" for f {
  match outcome { Ok(_) => true, Fail(E1.A1) => true, Fail(E2.B1) => true, }
}
`),
    { ok: true },
  );
  add(
    "pattern/c100-ensures-outcome-errorset-nonexh-reject",
    "pattern",
    wrapMod(`
pub error E1 = | A1
pub error E2 = | B1
pub fn f(n: Int) -> Int fails { E1, E2 } = n
summary rule "result" for f {
  match outcome { Ok(_) => true, Fail(E2.B1) => true, }
}
`),
    { ok: false, code: "NonExhaustiveMatch" },
  );

  // --- Commit 101 (#1628): per-instantiation generic struct/ADT, real Record field types, Decimal scale, ErrorSet payloads, StaticText-returning step ---
  add(
    "pattern/c101-box-box-color-nonexh-reject",
    "pattern",
    wrapMod(`
pub type Color = | Red | Blue
pub struct Box(a) { x: a }
pub fn f(b: Box(Box(Color))) -> Int = match b { Box { x: Box { x: Color.Red } } => 1, }
`),
    { ok: false, code: "NonExhaustiveMatch" },
  );
  add(
    "pattern/c101-box-box-e-match-ok",
    "pattern",
    wrapMod(`
pub struct Box(a) { val: a, k: Int }
pub error E = | A | B
pub fn f(x: Box(Box(E))) -> Int = match x { Box { val: Box { val: E.A, .. }, .. } => 1, Box { val: Box { val: E.B, .. }, .. } => 2, }
`),
    { ok: true },
  );
  add(
    "pattern/c101-rec-or-type-mismatch-reject",
    "pattern",
    wrapMod(`
pub fn f(c: Bool, a: { x: Int }, b: { x: Text }) -> Int = match (c, a, b) { (true, { x: v }, _) | (false, _, { x: v }) => 1, }
`),
    { ok: false, code: "OrPatternTypeMismatch" },
  );
  add(
    "pattern/c101-rec-dec-on-int-reject",
    "pattern",
    wrapMod(`
import Core.Decimal
pub fn f(r: { a: Int }) -> Int = match r { { a: 0.02d } => 1, _ => 2, }
`),
    { ok: false, code: "PatternTypeMismatch" },
  );
  add(
    "pattern/c101-rec-disambig-ctors-ok",
    "pattern",
    wrapMod(`
pub type T1 = | A | B
pub type T2 = | A | B
pub fn f(r: { a: T1, b: T2 }) -> Int = match r { { a: A, b: B } => 1, { a: B, b: A } => 2, { a: A, b: A } => 3, { a: B, b: B } => 4, }
`),
    { ok: true },
    { oracleCheck: false },
  );
  add(
    "pattern/c101-rec-rest-closed-sum-reject",
    "pattern",
    wrapMod(`
pub type Color = | Red | Blue
pub fn f(r: { n: Int, c: Color }) -> Int = match r { { n: 1, .. } => 1, _ => 2, }
`),
    { ok: false, code: "WildcardOnAdtForbidden" },
  );
  add(
    "pattern/c101-rec-or-alt2-unknown-field-reject",
    "pattern",
    wrapMod(`
pub fn f(r: { x: Int }) -> Int = match r { { x: 1 } | { nonexistent: 2 } => 1, _ => 2, }
`),
    { ok: false, code: "UnknownPatternField" },
  );
  add(
    "pattern/c101-dec-on-int-dom-reject",
    "pattern",
    wrapMod(`
import Core.Decimal
domain Small = Int in 0..=10
pub fn f(x: Small) -> Int = match x { 0.5d => 1, _ => 2, }
`),
    { ok: false, code: "PatternTypeMismatch" },
  );
  add(
    "pattern/c101-int-on-dec-dom-reject",
    "pattern",
    wrapMod(`
import Core.Decimal
domain Price = Decimal53(2) in 0.00d..=10.00d
pub fn f(x: Price) -> Int = match x { 5 => 1, _ => 2, }
`),
    { ok: false, code: "PatternTypeMismatch" },
  );
  add(
    "pattern/c101-decbig-wrong-scale-reject",
    "pattern",
    wrapMod(`
import Core.Decimal
pub fn f(x: DecimalBig(3)) -> Int = match x { 1.25d => 1, _ => 2, }
`),
    { ok: false, code: "PatternTypeMismatch" },
  );
  add(
    "pattern/c101-errorset-shared-adt-payload-nonexh-reject",
    "pattern",
    wrapMod(`
pub type Color = | Red | Blue
pub error E1 = | A(Color)
pub error E2 = | B(Color)
fn boom(n: Int) -> Int fails { E1, E2 } = { if n > 0 { fail E1.A(Color.Red) } else { fail E2.B(Color.Blue) } }
pub fn f(n: Int) -> Int = try { boom(n: n)? } catch { E1.A(Color.Red) => 1, E2.B(Color.Red) => 3, E2.B(Color.Blue) => 4, }
`),
    { ok: false, code: "NonExhaustiveMatch" },
  );
  add(
    "pattern/c101-errorset-bare-dup-variant-ok",
    "pattern",
    wrapMod(`
pub type Color = | Red | Blue
pub error E1 = | Bad(Color)
pub error E2 = | Other(Color)
fn boom(n: Int) -> Int fails { E1, E2 } = { if n > 0 { fail E1.Bad(Color.Red) } else { fail E2.Other(Color.Blue) } }
pub fn f(n: Int) -> Int = try { boom(n: n)? } catch { Bad(Red) => 1, Bad(Blue) => 2, Other(Red) => 3, Other(Blue) => 4, }
`),
    { ok: true },
  );
  add(
    "opaque/c101-fold-named-static-text-ret-dir-ok",
    "opaque",
    wrapMod(`
import Core.Array
fn sql_len(q: StaticText) -> Int = 8
fn g(a: Text, v: Text) -> StaticText = "x"
pub fn f(s: Text) -> Int = { let q = Array.fold([s], init: "a", step: g)
  sql_len(q: q) }
`),
    { ok: true },
    { oracleCheck: false },
  );
  add(
    "opaque/c101-fold-block-tail-lam-inv-sql-reject",
    "opaque",
    wrapMod(`
import Core.Array
fn sql_len(q: StaticText) -> Int = 8
pub fn f(user: Text) -> Text = Array.fold([user], init: "SELECT 1", invariant (i, acc) => sql_len(q: acc) == 8, step: { fn(a: Text, v) => a ++ v })
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );

  // --- Commit 102 (#1643): Or alt 2+ non-record/missing/closed-sum .., Astra R1, Neon NB1, width vs depth, cross-col ctor, nested RoundingMode/Outcome, Decimal bounds & -0.00d, NB4 Struct usefulness ---
  const c102RowFields = Array.from({ length: 65 }, (_, i) => `c${i}: Int`).join(", ");
  const c102RowPat = Array.from({ length: 65 }, (_, i) => `c${i}: _`).join(", ");
  const c102Rec64Fields = Array.from({ length: 64 }, (_, i) => `x${i}: n`).join(", ");
  const c102Rec64Pat = Array.from({ length: 64 }, (_, i) => `x${i}: _`).join(", ");
  const c102S33Fields = Array.from({ length: 33 }, (_, i) => `f${i}: Int`).join(", ");
  const c102S33Pat = Array.from({ length: 33 }, (_, i) => `f${i}: _`).join(", ");
  add(
    "pattern/c102-int-or-rec-reject",
    "pattern",
    wrapMod(`pub fn f(n: Int) -> Int = match n { 1 | { a: { b: 2 } } => 10, _ => 0, }`),
    { ok: false, code: "PatternTypeMismatch" },
  );
  add(
    "pattern/c102-tup-or-nonrec-lhs-reject",
    "pattern",
    wrapMod(`pub fn f(n: Int) -> Int = match (n, 1) { (1, y) | ({ a: y }, 2) => y, _ => 0, }`),
    { ok: false, code: "PatternTypeMismatch" },
  );
  add(
    "pattern/c102-rec-or-missing-field-reject",
    "pattern",
    wrapMod(`pub fn f(r: { n: Int, m: Int }) -> Int = match r { { n: 1, m: 2 } | { n: 2 } => 10, _ => 0, }`),
    { ok: false, code: "MissingPatternField" },
  );
  add(
    "pattern/c102-rec-or-closed-rest-reject",
    "pattern",
    wrapMod(`
pub type C = | A | B
pub fn f(r: { b: Bool, c: C }) -> Int = match r { { b: true, c: A } | { b: false, .. } => 1, _ => 2, }
`),
    { ok: false, code: "WildcardOnAdtForbidden" },
  );
  add(
    "pattern/c102-struct-or-missing-field-reject",
    "pattern",
    wrapMod(`
pub struct S { n: Int, m: Int }
pub fn f(s: S) -> Int = match s { S { n: 1, m: 2 } | S { n: 2 } => 10, _ => 0, }
`),
    { ok: false, code: "MissingPatternField" },
  );
  add(
    "pattern/c102-tup-two-33-structs-ok",
    "pattern",
    wrapMod(`
pub type Color = | Red | Blue
pub struct A { ${c102S33Fields} }
pub struct B { ${c102S33Fields}, c: Color }
pub fn f(a: A, b: B) -> Int = match (a, b) { (A { ${c102S33Pat} }, B { ${c102S33Pat}, c: Color.Red }) => 1, (A { ${c102S33Pat} }, B { ${c102S33Pat}, c: Color.Blue }) => 2, }
`),
    { ok: true },
  );
  add(
    "pattern/c102-tup-rm-int-nonexh-reject",
    "pattern",
    wrapMod(`
import Core.Decimal
pub fn f(m: RoundingMode, n: Int) -> Int = match (m, n) { (HalfEven, _) => 1, (Floor, _) => 2, (Ceil, _) => 3, }
`),
    { ok: false, code: "NonExhaustiveMatch" },
  );
  add(
    "pattern/c102-outcome-rm-exh-ok",
    "pattern",
    wrapMod(`
import Core.Decimal
pub error E = | Bad
pub fn f(o: Outcome(RoundingMode, E)) -> Int = match o { Ok(HalfEven) => 1, Ok(Floor) => 2, Ok(Ceil) => 3, Ok(Trunc) => 4, Fail(E.Bad) => 5, }
`),
    { ok: true },
  );
  add(
    "pattern/c102-rec-rm-exh-ok",
    "pattern",
    wrapMod(`
import Core.Decimal
pub fn f(m: RoundingMode) -> Int = match { m: m } { { m: HalfEven } => 1, { m: Floor } => 2, { m: Ceil } => 3, { m: Trunc } => 4, }
`),
    { ok: true },
  );
  add(
    "pattern/c102-dec-neg-zero-unreach-reject",
    "pattern",
    wrapMod(`
import Core.Decimal
pub fn f(x: Decimal53(2)) -> Int = match x { 0.00d => 1, -0.00d => 2, _ => 3, }
`),
    { ok: false, code: "UnreachablePattern" },
  );
  add(
    "pattern/c102-dec53-oob-coeff-reject",
    "pattern",
    wrapMod(`
import Core.Decimal
pub fn f(x: Decimal53(2)) -> Int = match x { 90071992547409.92d => 1, _ => 2, }
`),
    { ok: false, code: "PatternTypeMismatch" },
  );
  add(
    "pattern/c102-dec-dom-oob-reject",
    "pattern",
    wrapMod(`
import Core.Decimal
domain P = Decimal53(2) in 0.00d..=1.00d
pub fn f(x: P) -> Int = match x { 2.00d => 1, _ => 2, }
`),
    { ok: false, code: "PatternTypeMismatch" },
  );

  // --- Commit 103 (#1656): RoundingMode qualifier/owner filter, nested Outcome dedup, dec_pat_fits_bounds canonical/unnarrowed, Outcome payload inside_adt_payload, 4096-field iterative skip ---
  add(
    "pattern/c103-foo-rm-ceil-reject",
    "pattern",
    wrapMod(`
import Core.Decimal
pub fn f(m: RoundingMode) -> Int = match m { Foo.RoundingMode.Ceil => 1, _ => 2, }
`),
    { ok: false, code: "UnknownPatternConstructor" },
  );
  add(
    "pattern/c103-dec-leading-zeros-ok",
    "pattern",
    wrapMod(`
import Core.Decimal
pub fn f(x: Decimal53(2)) -> Int = match x { 00.50d => 1, 01.00d => 2, -01.00d => 3, 0_2.00d => 4, _ => 5, }
`),
    { ok: true },
  );
  add(
    "pattern/c103-outcome-ok-struct-rest-ok",
    "pattern",
    wrapMod(`
pub type C = | A | B
pub struct S { c: C, x: Int }
pub error E = | Bad
pub fn f(o: Outcome(S, E)) -> Int = match o { Ok(S { x, .. }) => x, Fail(E.Bad) => 0, }
`),
    { ok: true },
  );
  add(
    "pattern/c103-outcome-fail-rec-rest-ok",
    "pattern",
    wrapMod(`
pub type C = | A | B
pub error E = | Bad({ c: C, x: Int })
pub fn f(o: Outcome(Int, E)) -> Int = match o { Ok(v) => v, Fail(E.Bad({ x, .. })) => x, }
`),
    { ok: true },
  );
  const c103Fields4096 = Array.from({ length: 4096 }, (_, i) => `f${i}: Int`).join(", ");
  const c103Pat4096 = Array.from({ length: 4096 }, (_, i) => `f${i}: _`).join(", ");
  add(
    "pattern/c103-rec-4096-incomplete-reject",
    "pattern",
    wrapMod(`pub fn f(r: { ${c103Fields4096}, b: Bool }) -> Int = match r { { ${c103Pat4096}, b: true } => 1, }`),
    { ok: false, code: "NonExhaustiveMatch" },
    { oracleCheck: false, maxElapsedMs: 250 },
  );
  add(
    "pattern/c103-rec-4096-complete-ok",
    "pattern",
    wrapMod(`pub fn f(r: { ${c103Fields4096}, b: Bool }) -> Int = match r { { ${c103Pat4096}, b: true } => 1, { ${c103Pat4096}, b: false } => 2, }`),
    { ok: true },
    { oracleCheck: false, maxElapsedMs: 250 },
  );

  // --- Phase 2 Backlog Fixes (Unnarrowed D~, Record Rest Overlap, Nested Outcome, is_pat_useful, Interleaved Diag) ---
  add(
    "domain/unnarrowed-int-pat-in-match",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub fn f(a: D) -> Int = {
  match a - 1 {
    -1 => 1,
    _ => 0,
  }
}
`),
    { ok: true },
  );

  add(
    "type/nested-outcome-ok-ok",
    "type",
    wrapMod(`
pub error E =
  | A
  | B
pub fn f() -> Outcome(Outcome(Int, E), E) = {
  Ok(Ok(5))
}
`),
    { ok: true },
  );

  add(
    "pattern/is-pat-useful-exhaustive-sum-in-tuple",
    "pattern",
    wrapMod(`
pub type C =
  | Red
  | Blue
pub fn f(x: C, y: Bool) -> Int = {
  match (x, y) {
    (Red, true) => 1,
    (Blue, true) => 2,
    (Red, false) => 3,
    (Blue, false) => 4,
    _ => 5,
  }
}
`),
    { ok: false, code: "UnreachablePattern" },
  );

  const hdN = 20;
  const hdTy = "(" + Array.from({ length: hdN }, (_, i) => (i % 2 === 0 ? "Int" : "Bool")).join(", ") + ")";
  const hdArms = Array.from({ length: hdN }, (_, i) => {
    const r = Array.from({ length: hdN }, (_, j) => {
      if (j === i) return j % 2 === 0 ? "1" : "true";
      if (j === (i + hdN / 2) % hdN) return j % 2 === 0 ? "2" : "false";
      return "_";
    });
    return `    (${r.join(", ")}) => ${i},`;
  }).join("\n");
  add(
    "pattern/interleaved-diag-20-complexity",
    "pattern",
    wrapMod(`
pub fn f(x: ${hdTy}) -> Int = {
  match x {
${hdArms}
    _ => 99,
  }
}
`),
    { ok: false, code: "PatternComplexityExceeded" },
  );

  return cases;
}

// Comparison & CLI

function compareTc(tc: TcCase, actual: DiffTcRes): string | null {
  const exp = tc.expected;
  if (actual.ok !== exp.ok) {
    return `ok: expected ${exp.ok}, got ${actual.ok} (${JSON.stringify(actual.diagnostics)})`;
  }
  if (!exp.ok) {
    if (actual.diagnostics.length === 0) {
      return `expected ok=false with non-empty diagnostics, got []`;
    }
    const d0 = actual.diagnostics[0]!;
    if (!d0.code || d0.line < 1 || d0.col < 1) {
      return `invalid diagnostic payload: ${JSON.stringify(d0)}`;
    }
    if (exp.code && !actual.diagnostics.some((d) => d.code === exp.code)) {
      return `error code: expected ${exp.code}, got ${JSON.stringify(actual.diagnostics.map((d) => ({ code: d.code, msg: d.message })))}`;
    }
    return null;
  }

  if (actual.diagnostics.length > 0) {
    return `expected 0 diagnostics, got ${JSON.stringify(actual.diagnostics)}`;
  }
  const m = actual.modules[0];
  if (!m) {
    return `expected at least 1 module in output, got []`;
  }
  if (exp.minNarrowings !== undefined && m.narrowings.length < exp.minNarrowings) {
    return `narrowings: expected >= ${exp.minNarrowings}, got ${m.narrowings.length}`;
  }
  if (exp.minPatternTrees !== undefined && m.pattern_trees < exp.minPatternTrees) {
    return `pattern_trees: expected >= ${exp.minPatternTrees}, got ${m.pattern_trees}`;
  }
  if (
    exp.minOpaqueObligations !== undefined &&
    m.opaque_obligations.length < exp.minOpaqueObligations
  ) {
    return `opaque_obligations: expected >= ${exp.minOpaqueObligations}, got ${m.opaque_obligations.length}`;
  }
  if (exp.topLevelLetOrder) {
    const got = JSON.stringify(m.top_level_let_order);
    const want = JSON.stringify(exp.topLevelLetOrder);
    if (got !== want) {
      return `top_level_let_order: expected ${want}, got ${got}`;
    }
  }
  if (exp.fnFails) {
    for (const [fnName, wantFails] of Object.entries(exp.fnFails)) {
      const ent = m.fn_fails.find((f) => f.name === fnName);
      if (!ent) return `fn_fails missing '${fnName}'`;
      const got = JSON.stringify([...ent.fails].sort());
      const want = JSON.stringify([...wantFails].sort());
      if (got !== want) return `fn_fails['${fnName}']: expected ${want}, got ${got}`;
    }
  }
  if (exp.fnUses) {
    for (const [fnName, wantUses] of Object.entries(exp.fnUses)) {
      const ent = m.fn_effects.find((f) => f.name === fnName);
      if (!ent) return `fn_effects missing '${fnName}'`;
      const got = JSON.stringify([...ent.uses].sort());
      const want = JSON.stringify([...wantUses].sort());
      if (got !== want) return `fn_effects['${fnName}']: expected ${want}, got ${got}`;
    }
  }
  return null;
}

await runCases(buildCases(), (tc) => {
  const r = runTautcTc(BIN, tc);
  if (!r.ok) throw new Error(r.err);
  const err = compareTc(tc, r.res);
  if (err !== null) throw new Error(`(${tc.group}) ${err}`);
  if (tc.maxElapsedMs !== undefined && r.elapsedMs > tc.maxElapsedMs) throw new Error(`took ${r.elapsedMs.toFixed(1)} ms, budget ${tc.maxElapsedMs} ms`);
});
