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

import { oracleInput } from "./oracleInput.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";
import { PatternCompileError } from "../../phase0/0a-kernel/src/patterns.ts";
import {
  TautTypeError,
  typecheckModule,
  typecheckProgram,
} from "../../phase0/0a-kernel/src/typecheck.ts";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const CORES_DIR = resolve(REPO_ROOT, "compiler/tests/cores");
const PILOT_D_DIR = CORES_DIR;

// =============================================================================
// Types (exact match to `#304`)
// =============================================================================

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

// =============================================================================
// Helpers
// =============================================================================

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

// =============================================================================
// Fixture Suite
// =============================================================================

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

  // --- 1. Flagship Phase 0B Cores ---
  add("core/ledger", "core", readFileSync(resolve(CORES_DIR, "ledger.tt"), "utf8"), {
    ok: true,
    minNarrowings: 2,
    minPatternTrees: 1,
    fnFails: { transfer: ["TransferError"] },
    fnUses: { transfer: [] },
  });
  add("core/inventory", "core", readFileSync(resolve(CORES_DIR, "inventory.tt"), "utf8"), {
    ok: true,
    minNarrowings: 3,
    minPatternTrees: 1,
  });
  add("core/invoice", "core", readFileSync(resolve(CORES_DIR, "invoice.tt"), "utf8"), {
    ok: true,
    minPatternTrees: 1,
  });

  // --- 2. All 8 Phase 0D Arm D Pilot Packets ---
  // Note: `p6.tt` intentionally contains a seeded `DomainMismatch` defect (`InvoiceUsd * TaxRate`).
  for (let i = 1; i <= 8; i++) {
    const src = readFileSync(resolve(PILOT_D_DIR, `p${i}.tt`), "utf8");
    if (i === 6) {
      add(`pilot/p${i}`, "pilot", src, { ok: false, code: "DomainMismatch" });
    } else {
      add(`pilot/p${i}`, "pilot", src, { ok: true });
    }
  }

  // --- 3. Pattern & DecisionTree Parity ---
  add(
    "pattern/or-pattern-valid",
    "pattern",
    wrapMod(`
pub type Shape =
  | Circle { r: Int }
  | Rect { w: Int, h: Int }
  | Point

pub fn area_tag(s: Shape) -> Int = {
  match s {
    Circle { r: x } | Rect { w: x, .. } => x,
    Point => 0,
  }
}
`),
    { ok: true, minPatternTrees: 1 },
  );

  add(
    "pattern/or-pattern-overlap",
    "pattern",
    wrapMod(`
pub type Color =
  | Red
  | Green
  | Blue

pub fn bad(c: Color) -> Int = {
  match c {
    Red | Red => 1,
    Green => 2,
    Blue => 3,
  }
}
`),
    { ok: false, code: "OverlappingOrPattern" },
  );

  add(
    "pattern/or-pattern-binding-mismatch",
    "pattern",
    wrapMod(`
pub type Pair =
  | A(Int)
  | B(Int)

pub fn bad(p: Pair) -> Int = {
  match p {
    A(x) | B(y) => 1,
  }
}
`),
    { ok: false, code: "OrPatternBindingMismatch" },
  );

  add(
    "pattern/closed-adt-wildcard-banned",
    "pattern",
    wrapMod(`
pub type Color =
  | Red
  | Green
  | Blue

pub fn bad(c: Color) -> Int = {
  match c {
    Red => 1,
    _ => 2,
  }
}
`),
    { ok: false, code: "WildcardOnAdtForbidden" },
  );

  add(
    "pattern/nested-closed-adt-wildcard-banned",
    "pattern",
    wrapMod(`
pub type Color =
  | Red
  | Blue

pub struct Box(a) {
  value: a,
}

pub fn bad(b: Box(Box(Box(Color)))) -> Int = {
  match b {
    Box { value: Box { value: Box { value: Red } } } => 1,
    _ => 2,
  }
}
`),
    { ok: false, code: "WildcardOnAdtForbidden" },
  );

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

  add(
    "pattern/non-exhaustive-match",
    "pattern",
    wrapMod(`
pub type Color =
  | Red
  | Green
  | Blue

pub fn bad(c: Color) -> Int = {
  match c {
    Red => 1,
    Green => 2,
  }
}
`),
    { ok: false, code: "NonExhaustiveMatch" },
  );

  add(
    "pattern/unreachable-or-arm",
    "pattern",
    wrapMod(`
pub type State =
  | Open
  | Closed
  | Archived

pub fn f(s: State) -> Int = {
  match s {
    Open => 1,
    Closed | Archived => unreachable,
  }
}
`),
    { ok: true, minPatternTrees: 1 },
  );

  add(
    "pattern/rest-ignores-payload-fields",
    "pattern",
    wrapMod(`
pub type Ev =
  | Click { x: Int, y: Int }
  | Quit

pub fn f(e: Ev) -> Int = {
  match e {
    Click { x, .. } => x,
    Quit => 0,
  }
}
`),
    { ok: true, minPatternTrees: 1 },
  );

  add(
    "pattern/wrapint32-literal-ok",
    "pattern",
    wrapMod(`
pub fn f(x: WrapInt32) -> Int = {
  match x {
    0 => 1,
    2147483647 => 2,
    -2147483648 => 3,
    _ => 4,
  }
}
`),
    { ok: true, minPatternTrees: 1 },
  );

  // --- 4. Domains, Opaques & Contracts ---
  add(
    "domain/mix-usd-eur-forbidden",
    "domain",
    wrapMod(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub domain Eur = Decimal53(2) in 0.00d..=100.00d

pub fn bad(a: Usd, b: Eur) -> Usd = {
  a + b
}
`),
    { ok: false, code: "DomainMismatch" },
  );

  add(
    "domain/mix-usd-raw-decimal-forbidden",
    "domain",
    wrapMod(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d

pub fn bad(a: Usd, b: Decimal53(2)) -> Usd = {
  a + b
}
`),
    { ok: false, code: "DomainMismatch" },
  );

  add(
    "domain/unnarrowed-let-and-narrowed-return",
    "domain",
    wrapMod(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d

pub fn ok(a: Usd, b: Usd, c: Usd) -> Usd = {
  let mid = a - b
  mid + c
}
`),
    { ok: true, minNarrowings: 1 },
  );

  add(
    "domain/zero-absent-when-excluded",
    "domain",
    wrapMod(`
pub domain Qty = Int in 1..=100

pub fn bad() -> Qty = {
  Qty.zero
}
`),
    { ok: false, code: "DomainHasNoZero" },
  );

  add(
    "domain/zero-present-when-included",
    "domain",
    wrapMod(`
pub domain Bal = Int in 0..=100

pub fn ok() -> Bal = {
  Bal.zero
}
`),
    { ok: true },
  );

  add(
    "domain/from-int-first-class-forbidden",
    "domain",
    wrapMod(`
pub domain Qty = Int in 1..=100

pub fn bad() -> fn(Int) -> Qty = {
  Qty.from_int
}
`),
    { ok: false, code: "FirstClassConversionForbidden" },
  );

  add(
    "domain/direct-decimal-mul-forbidden",
    "domain",
    wrapMod(`
pub fn bad(a: Decimal53(2), b: Decimal53(2)) -> Decimal53(2) = {
  a * b
}
`),
    { ok: false, code: "DecimalOperatorForbidden" },
  );

  add(
    "domain/opaque-obligation-recorded",
    "domain",
    wrapMod(`
import Core.Text

pub opaque type AccountId = Text
  invariant !Text.is_empty(self)

pub fn mk(raw: Text) -> AccountId = {
  raw
}
`),
    { ok: true, minOpaqueObligations: 1 },
  );

  add(
    "domain/contract-requires-pure",
    "domain",
    wrapMod(`
pub fn helper() -> Int uses { Clock } = { 1 }

pub fn bad(x: Int) -> Int
  requires helper() > 0
= {
  x
}
`),
    { ok: false, code: "ImpureContractExpr" },
  );

  add(
    "domain/bigint-domain-bounds",
    "domain",
    wrapMod(`
pub domain BigId = BigInt in 0..=1000000000000000000000

pub fn ok(x: BigId) -> BigId
  requires x >= 0
= {
  x
}
`),
    { ok: true },
  );

  addFiles("domain/opaque-encapsulation-cross-mod", "domain", {
    "src/Auth/Id.tt": `module Auth.Id
realm shared
import Core.Text
pub opaque type AccountId = Text
  invariant !Text.is_empty(self)
`,
    "src/Auth/Bad.tt": `module Auth.Bad
realm shared
import Core.Text
import Auth.Id
pub fn leak(a: Id.AccountId) -> Bool = {
  Text.is_empty(a)
}
`,
  }, { ok: false, code: "OpaqueTypeEncapsulated" });

  // --- 5. Traits, B2/S5 Unification, Rigid Vars & Calls ---
  add(
    "trait/float64-eq-forbidden",
    "trait",
    wrapMod(`
pub fn bad(a: Float64, b: Float64) -> Bool = {
  a == b
}
`),
    { ok: false, code: "NonEqType" },
  );

  add(
    "trait/secret-eq-forbidden",
    "trait",
    wrapMod(`
pub fn bad(a: Secret(Text), b: Secret(Text)) -> Bool = {
  a == b
}
`),
    { ok: false, code: "NonEqType" },
  );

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
    "trait/positional-same-type-needs-commutative",
    "trait",
    wrapMod(`
pub fn bad(_ a: Int, _ b: Int) -> Int = {
  a + b
}
`),
    { ok: false, code: "SameTypePositionalRequiresCommutative" },
  );

  add(
    "trait/commutative-positional-ok",
    "trait",
    wrapMod(`
@commutative
pub fn add(_ a: Int, _ b: Int) -> Int = {
  a + b
}
`),
    { ok: true },
  );

  add(
    "trait/missing-try-prop-on-fails",
    "trait",
    wrapMod(`
pub error E =
  | Boom

pub fn may_fail() -> Int fails E = {
  fail Boom
}

pub fn bad() -> Int = {
  may_fail()
}
`),
    { ok: false, code: "UnhandledFailure" },
  );

  add(
    "trait/fails-propagated-with-question",
    "trait",
    wrapMod(`
pub error E =
  | Boom

pub fn may_fail() -> Int fails E = {
  fail Boom
}

pub fn ok() -> Int fails E = {
  may_fail()?
}
`),
    { ok: true, fnFails: { ok: ["E"] } },
  );

  add(
    "unify/n1-rigid-var-blocks-universal-cast",
    "unify",
    wrapMod(`
pub fn bad(x: a) -> b = {
  x
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "unify/s5-symmetric-domain-narrowing-lhs",
    "unify",
    wrapMod(`
pub domain Usd = Int in 0..=100
pub fn tri(x: a, y: a, z: a) -> a = { x }
pub fn f(a: Usd, b: Usd) -> Int = {
  let _ = tri(x: a - b, y: a, z: a)
  0
}
`),
    { ok: true, minNarrowings: 1 },
  );

  add(
    "unify/s5-symmetric-domain-narrowing-rhs",
    "unify",
    wrapMod(`
pub domain Usd = Int in 0..=100
pub fn tri(x: a, y: a, z: a) -> a = { x }
pub fn f(a: Usd, b: Usd) -> Int = {
  let _ = tri(x: a, y: a - b, z: a)
  0
}
`),
    { ok: true, minNarrowings: 1 },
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

  add(
    "unify/top-level-let-order",
    "unify",
    wrapMod(`
pub let c: Int = b + 1
pub let a: Int = 10
pub let b: Int = a * 2
`),
    { ok: true, topLevelLetOrder: ["a", "b", "c"] },
  );

  add(
    "unify/top-level-let-cycle",
    "unify",
    wrapMod(`
pub let a: Int = b + 1
pub let b: Int = a + 1
`),
    { ok: false, code: "CyclicTopLevelValue" },
  );

  // --- 6. ArrayBuilder Region Soundness ---
  add(
    "region/h8-outer-push-escape",
    "region",
    wrapMod(`
import Core.Array

pub fn bad() -> Array(fn() -> Int) = {
  Array.build(fn(o) => {
    let _: Array(Int) = Array.build(fn(inner) => {
      o.push(fn() => inner.len)
    })
  })
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "region/fail-payload-escape",
    "region",
    wrapMod(`
import Core.Array

pub error E =
  | Bad(fn() -> ())

pub fn inline_fail_escape() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let _ = try {
        fail Bad(fn() => b.push(9))
      } catch {
        Bad(g) => {
          o.push(g)
          0
        },
      }
      ()
    })
  })
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "region/param-join-implicit-zero-208",
    "region",
    wrapMod(`
import Core.Array

pub fn feed(x: fn() -> (), u: fn(fn() -> ()) -> ()) -> () = { u(x) }
pub fn bad_param_join(p: ArrayBuilder(fn() -> ()), c: Bool) -> Array(fn() -> ()) = {
  Array.build(fn(b) => {
    let j = if c { p } else { b }
    feed(x: fn() => j.push(fn() => ()), u: fn(g: fn() -> ()) => p.push(g))
  })
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "region/fn-ret-join-208",
    "region",
    wrapMod(`
import Core.Array

pub fn feed(x: fn() -> Int, u: fn(fn() -> Int) -> ()) -> () = { u(x) }
pub fn bad_fn_ret_join(c: Bool) -> Array(fn() -> Int) = {
  Array.build(fn(o) => {
    let _: Array(fn() -> Int) = Array.build(fn(b) => {
      let m = if c { fn() => o } else { fn() => b }
      let j = m()
      feed(x: fn() => j.len, u: fn(g: fn() -> Int) => o.push(g))
    })
  })
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "region/j-sink-param-join-214",
    "region",
    wrapMod(`
import Core.Array

pub fn feed(x: fn() -> (), u: fn(fn() -> ()) -> ()) -> () = { u(x) }
pub fn bad_j_sink(p: ArrayBuilder(fn() -> ()), c: Bool) -> Array(fn() -> ()) = {
  Array.build(fn(b) => {
    let j = if c { p } else { b }
    feed(x: fn() => b.push(fn() => ()), u: fn(g: fn() -> ()) => j.push(g))
  })
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "region/self-rec-exp-eq-act-214b-neg",
    "region",
    wrapMod(`
import Core.Array

pub fn rec(p: ArrayBuilder(fn() -> ()), x: fn() -> (), go: Bool) -> () = {
  p.push(x)
  if go {
    let _: Array(fn() -> ()) = Array.build(fn(b) => {
      rec(p: if go { p } else { b }, x: fn() => b.push(fn() => ()), go: false)
    })
    ()
  }
}
`, "module Test.Mod\nrealm shared\n"),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "region/self-rec-exp-eq-act-214b-pos",
    "region",
    wrapMod(`
import Core.Array

pub fn rec(p: ArrayBuilder(fn() -> ()), x: fn() -> (), go: Bool) -> () = {
  p.push(x)
  if go {
    let _: Array(fn() -> ()) = Array.build(fn(b) => {
      rec(p: if go { p } else { b }, x: x, go: false)
    })
    ()
  }
}
`, "module Test.Mod\nrealm shared\n"),
    { ok: true },
  );

  // --- 7. Phase 1 L1 Caps, Uses, Realm Compatibility & HOF Disjointness ---
  add(
    "l1/cap-server-ok",
    "l1",
    `module App.Db
realm server

pub cap DbRead in realm server

pub fn query(x: Int) -> Int
  uses { DbRead }
= {
  x
}
`,
    { ok: true, fnUses: { query: ["DbRead"] } },
  );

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
    "l1/cap-missing-from-uses",
    "l1",
    `module App.Svc
realm server

pub cap Clock in realm shared

pub fn read_clock() -> Int
  uses { Clock }
= {
  0
}

pub fn bad_caller() -> Int
  uses {}
= {
  read_clock()
}
`,
    { ok: false, code: "MissingCapability" },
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
    "trait/array-map-fallible-fn-value",
    "trait",
    wrapMod(`
import Core.Array

pub error Boom =
  | Bad

pub fn fallible(x: Int) -> Int fails Boom = {
  fail Boom.Bad
}

pub fn bad(xs: Array(Int)) -> Array(Int) = {
  Array.map(xs, fallible)
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "trait/fail-undeclared-error",
    "trait",
    wrapMod(`
pub error E1 =
  | A
pub error E2 =
  | B

pub fn bad() -> Int fails E1 = {
  fail E2.B
}
`),
    { ok: false, code: "InvalidFailError" },
  );

  add(
    "unify/generic-mismatch-same-int-str",
    "unify",
    wrapMod(`
pub fn same(x: a, y: a) -> Bool = {
  true
}

pub fn bad() -> Bool = {
  same(x: 1, y: "hello")
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "trait/int-eq-str",
    "trait",
    wrapMod(`
pub fn bad() -> Bool = {
  1 == "hi"
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "domain/heterogeneous-array",
    "domain",
    wrapMod(`
pub fn bad() -> Array(Int) = {
  [1, "oops"]
}
`),
    { ok: false, code: "TypeMismatch" },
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
    "domain/pipe-type-mismatch",
    "domain",
    wrapMod(`
pub fn inc(x: Int) -> Int = {
  x + 1
}

pub fn bad() -> Int = {
  "hi" |> inc
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "pattern/non-exhaustive-nested-ctor",
    "pattern",
    wrapMod(`
pub type Wrap =
  | Wrap(Bool)

pub fn bad(w: Wrap) -> Int = {
  match w {
    Wrap(true) => 1,
  }
}
`),
    { ok: false, code: "NonExhaustiveMatch" },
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
    "trait/fail-non-error-int",
    "trait",
    wrapMod(`
pub error E =
  | A

pub fn bad() -> Int fails E = {
  fail 3
}
`),
    { ok: false, code: "InvalidFailError" },
  );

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
    "trait/try-catch-non-exhaustive",
    "trait",
    wrapMod(`
pub error E =
  | A
  | B

pub fn g() -> Int fails E = {
  fail E.A
}

pub fn bad() -> Int = {
  try { g() } catch {
    E.A => 0,
  }
}
`),
    { ok: false, code: "NonExhaustiveMatch" },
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

  add(
    "pattern/let-refutable-adt-variant",
    "pattern",
    wrapMod(`
pub type Opt =
  | None
  | Some(Int)

pub fn bad(o: Opt) -> Int = {
  let Some(x) = o
  x
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "domain/for-non-array-iter",
    "domain",
    wrapMod(`
pub fn bad() -> Int = {
  for y in 5 {
    y
  }
  0
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "domain/sum-by-outside-contract",
    "domain",
    wrapMod(`
import Core.Array

pub fn bad(xs: Array(Int)) -> Int = {
  Array.sum_by(xs, fn(x: Int) => x)
}
`),
    { ok: false, code: "ContractOnlyBuiltin" },
  );

  add(
    "l1/fs-cap-in-client-realm",
    "l1",
    `module App.ClientFs
realm client

pub fn bad() -> Int
  uses { Fs }
= {
  0
}
`,
    { ok: false, code: "CapabilityRealmViolation" },
  );

  add(
    "domain/opaque-wrap-in-tuple-forbidden",
    "domain",
    wrapMod(`
import Core.Text

pub opaque type Id = Text
  invariant !Text.is_empty(self)

pub fn bad(x: (Text, Int)) -> (Id, Int) = {
  x
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "domain/ensures-outcome-fail-wrong-type",
    "domain",
    wrapMod(`
pub error E =
  | A

pub fn bad() -> Int
  fails E
= fail E.A
summary rule "failure" for bad {
  match outcome { Ok(_) => false, Fail(e) => e == 3, }
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 10. Neon XHigh Gate #1 Reproducers (`#350` B1–B7) ---
  add(
    "unify/neon-b1-evil-cast",
    "unify",
    wrapMod(`
pub fn pick(x: a, y: a) -> a = { y }
pub fn evil_cast(x: a) -> Int = {
  pick(x: x, y: 1)
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "unify/neon-b2-bad-match",
    "unify",
    wrapMod(`
pub fn bad_match(b: Bool) -> Int = {
  match b {
    true => 1,
    false => "x",
  }
}
`),
    { ok: false, code: "TypeMismatch" },
  );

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
    "region/neon-b4-qualified-push",
    "region",
    wrapMod(`
import Core.Array

pub fn bad() -> Array(fn() -> Int) = {
  Array.build(fn(o) => {
    let _: Array(Int) = Array.build(fn(inner) => {
      ArrayBuilder.push(o, fn() => inner.len)
    })
  })
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "region/neon-b4-self-escape",
    "region",
    wrapMod(`
import Core.Array

pub fn bad() -> Array(fn() -> Int) = {
  Array.build(fn(b) => {
    b.push(fn() => b.len)
  })
}
`),
    { ok: false, code: "TypeMismatch" },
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

  addFiles("trait/neon-b5-error-leaf-collision", "trait", {
    "src/A/Mod.tt": `module A.Mod
realm shared
pub error Err =
  | Bad
`,
    "src/B/Mod.tt": `module B.Mod
realm shared
pub error Err =
  | Bad
pub fn boom() -> Int fails Err = {
  fail Err.Bad
}
`,
    "src/App.tt": `module App
realm shared
import A.Mod
import B.Mod
pub fn bad() -> Int fails A.Mod.Err = {
  B.Mod.boom()?
}
`,
  }, { ok: false, code: "UnhandledFailure" });

  add(
    "pattern/neon-b6-nested-adt-tuple-pos",
    "pattern",
    wrapMod(`
pub type Opt =
  | None
  | Some(Bool)

pub fn ok(p: (Opt, Int)) -> Int = {
  match p {
    (Some(true), _) => 1,
    (Some(false), _) => 2,
    (None, _) => 0,
  }
}
`),
    { ok: true, minPatternTrees: 1 },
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
    "domain/neon-b7-record-variant-adt",
    "domain",
    wrapMod(`
pub type Ev =
  | Click { x: Int, y: Int }
  | Quit

pub fn mk() -> Ev = {
  Click { x: 1, y: 2 }
}
`),
    { ok: true },
  );

  addFiles("domain/neon-b7-cross-mod-opaque-id", "domain", {
    "src/Auth/Id.tt": `module Auth.Id
realm shared
import Core.Text
pub opaque type AccountId = Text
  invariant !Text.is_empty(self)
`,
    "src/Auth/Use.tt": `module Auth.Use
realm shared
import Auth.Id
pub fn passthrough(a: Id.AccountId) -> Id.AccountId = {
  a
}
`,
  }, { ok: true });

  addFiles("domain/neon-b7-cross-mod-domain-lit", "domain", {
    "src/Money.tt": `module Money
realm shared
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
`,
    "src/Use.tt": `module Use
realm shared
import Money
pub fn zero_ish() -> Money.Usd = {
  1.00d
}
`,
  }, { ok: true });

  add(
    "domain/neon-b7-from-int-str-neg",
    "domain",
    wrapMod(`
pub domain Qty = Int in 1..=100
pub fn bad() -> Qty = {
  Qty.from_int("hi")
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  add(
    "domain/neon-b7-decimal-mul-no-labels",
    "domain",
    wrapMod(`
import Core.Decimal
pub fn bad(a: Decimal53(2), b: Decimal53(2)) -> Decimal53(2) = {
  Decimal.mul(a, b, 2, HalfEven)
}
`),
    { ok: false, code: "ArgumentOrderOrLabelMismatch" },
  );

  add(
    "domain/neon-b7-record-spread",
    "domain",
    wrapMod(`
pub fn update(r: { x: Int, y: Int }) -> { x: Int, y: Int } = {
  { ..r, x: 2 }
}
`),
    { ok: true },
  );

  add(
    "pattern/neon-b7-ensures-partial-match",
    "pattern",
    wrapMod(`
pub error E =
  | A
  | B

pub fn bad() -> Int
  fails E
= 0
summary rule "result" for bad {
  match outcome {
    Ok(v) => v == 0,
    Fail(E.A) => true,
  }
}
`),
    { ok: false, code: "NonExhaustiveMatch" },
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
  add(
    "perf/neon-b6-t26-closed-direct",
    "perf",
    wrapMod(`
pub type Color =
  | Red
  | Blue

pub fn f(x0: Color) -> Int = {
${t26Lets}
  let _ = x26
  0
}
`),
    { ok: true },
    { oracleCheck: false, maxElapsedMs: 250 },
  );

  // --- 11. `#367` Narrowing & Perf Lock-In Cases ---
  add(
    "domain/narrow-if-2nd",
    "domain",
    wrapMod(`
pub domain Usd = Int in 0..=100
pub fn f(c: Bool, a: Usd, b: Usd) -> Usd = {
  if c { a } else { a - b }
}
`),
    { ok: true, minNarrowings: 1 },
  );

  add(
    "domain/narrow-match-2nd",
    "domain",
    wrapMod(`
pub domain Usd = Int in 0..=100
pub fn f(c: Bool, a: Usd, b: Usd) -> Usd = {
  match c {
    true => a,
    false => a - b,
  }
}
`),
    { ok: true, minNarrowings: 1 },
  );

  add(
    "domain/narrow-catch-arm",
    "domain",
    wrapMod(`
pub domain Usd = Int in 0..=100
pub error E =
  | Boom
pub fn g(x: Usd) -> Usd fails E = { x }
pub fn f(a: Usd, b: Usd) -> Usd = {
  try { g(x: a)? } catch {
    Boom => a - b,
  }
}
`),
    { ok: true, minNarrowings: 1 },
  );

  add(
    "domain/narrow-tuple-if",
    "domain",
    wrapMod(`
pub domain Usd = Int in 0..=100
pub fn f(c: Bool, a: Usd, b: Usd) -> (Usd, Usd) = {
  if c { (a, a) } else { (a, a - b) }
}
`),
    { ok: true, minNarrowings: 1 },
  );

  add(
    "domain/narrow-opaque-match",
    "domain",
    wrapMod(`
pub opaque type Id = Int
  invariant self > 0
pub fn f(c: Bool, x: Id) -> Id = {
  match c {
    true => x,
    false => 0,
  }
}
`),
    { ok: true, minOpaqueObligations: 1 },
  );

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

  add(
    "pattern/fuzz2-or-unit-parens-in-ctor",
    "pattern",
    wrapMod(`
pub type C =
  | Red
  | Blue
pub type Opt(a) =
  | Some(a)
  | None
pub fn bad(x: Opt(C)) -> Int = {
  match x {
    Some(Red | Blue()) => 1,
    None => 0,
  }
}
`),
    { ok: false, code: "PatternPayloadMismatch" },
  );

  add(
    "trait/fuzz2-try-block-callee",
    "trait",
    wrapMod(`
pub error E =
  | Boom { n: Int }
pub fn g() -> Int fails E = {
  fail Boom { n: 1 }
}
pub fn ok() -> Int = {
  try { { g }()? } catch {
    Boom { n } => n,
  }
}
`),
    { ok: true },
  );

  add(
    "domain/fuzz2-inv-triple-lit-add",
    "domain",
    wrapMod(`
pub domain E = Int in 0..=100
  invariant self % 2 == 0 + 0 + 1
`),
    { ok: true },
  );

  add(
    "perf/fuzz2-pipe-chain-520",
    "perf",
    wrapMod(`
pub fn g(_ x: Int) -> Int = { x }
pub fn f(x: Int) -> Int = {
  x${" |> g".repeat(520)}
}
`),
    { ok: true },
    { maxElapsedMs: 250 },
  );

  // --- 13. DAG Performance Gates ---
  const dag22Lets = Array.from({ length: 22 }, (_, i) => `  let x${i + 1} = (x${i}, x${i})`).join("\n");
  add(
    "perf/snd-x22-dag",
    "perf",
    wrapMod(`
pub fn snd(_ x: a, y: a) -> a = { y }
pub fn f(x0: Int) -> Int = {
${dag22Lets}
  let _ = snd(x22, y: x22)
  0
}
`),
    { ok: true },
    { maxElapsedMs: 250 },
  );

  const dag60Lets = Array.from({ length: 60 }, (_, i) => `  let x${i + 1} = (x${i}, x${i})`).join("\n");
  add(
    "perf/60-level-tuple-dag",
    "perf",
    wrapMod(`
pub fn ok(x0: Int) -> Int = {
${dag60Lets}
  let _ = (x60, x60)
  0
}
`),
    { ok: true },
    { oracleCheck: false, maxElapsedMs: 250 },
  );

  // --- 14. Gate #3 Typecheck Regressions ---
  add(
    "domain/gate3-lit-add-cmp-oob",
    "domain",
    wrapMod(`
pub domain S = Int in 0..=100
pub fn bad(x: S) -> Bool = {
  500 + 1 < x
}
`),
    { ok: false, code: "DomainMismatch" },
  );

  // --- 15. Astra c64/c65 Array.{push,set,concat} label/order/type & DAG perf ---
  for (const [id, expr, code] of [
    ["core/array-set-wrong-first-label", "Array.len(Array.set(wrong: [1], 0, value: n))", "ArgumentOrderOrLabelMismatch"],
    ["core/array-set-xs-first-label", "Array.len(Array.set(xs: [1], 0, value: n))", "ArgumentOrderOrLabelMismatch"],
    ["core/array-push-wrong-first-label", "Array.len(Array.push(wrong: [1], value: n))", "ArgumentOrderOrLabelMismatch"],
    ["core/array-push-xs-first-label", "Array.len(Array.push(xs: [1], value: n))", "ArgumentOrderOrLabelMismatch"],
    ["core/array-concat-wrong-first-label", "Array.len(Array.concat(wrong: [1], ys: [n]))", "ArgumentOrderOrLabelMismatch"],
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
  add(
    "perf/28-level-tuple-dag-concat",
    "perf",
    wrapMod(`
import Core.Array
pub fn ok(x0: Int) -> Int = {
${dag28Lets}
  Array.len(Array.concat([x28], ys: [x28]))
}
`),
    { ok: true },
    { oracleCheck: false, maxElapsedMs: 250 },
  );

  // --- 16. Opus c65 B3 contextual Array.concat typing ---
  add(
    "domain/b3-concat-int-lit-rhs",
    "domain",
    wrapMod(`
import Core.Array
pub domain Qty = Int in 0..=100
pub fn ok(a: Qty) -> Int = {
  Array.len(Array.concat([a + a], ys: [5]))
}
`),
    { ok: true },
  );
  add(
    "domain/b3-concat-nested-empty-rhs",
    "domain",
    wrapMod(`
import Core.Array
pub domain Qty = Int in 0..=100
pub fn ok(a: Qty) -> Int = {
  Array.len(Array.concat([[a + a]], ys: [[]]))
}
`),
    { ok: true },
  );
  add(
    "domain/b3-concat-unann-lambda-rhs",
    "domain",
    wrapMod(`
import Core.Array
pub fn ok() -> Int = {
  Array.len(Array.concat([fn(x: Int) => x], ys: [fn(x) => x]))
}
`),
    { ok: true },
  );

  // --- 17. Astra c66 #2 multi-element compound array joins ---
  add(
    "domain/c66-multi-nested-array-concat",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  Array.len(Array.concat([[x + x]], ys: [[x], [x + x]]))
}
`),
    { ok: true },
  );
  add(
    "domain/c66-pair-nested-array-push",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  Array.len(Array.push([[x], [x + x]], value: [x]))
}
`),
    { ok: true },
  );

  // --- 18. Neon C66-3 Array.fold init: D~ with narrowed step fn value ---
  add(
    "domain/c66-fold-init-unnarrowed-sfn-reject",
    "domain",
    wrapMod(`
import Core.Array
pub domain Qty = Int in 0..=10
fn sfn(acc: Qty, x: Int) -> Qty = { acc }
pub export fn f(a: Qty) -> Int = {
  let empty: Array(Int) = []
  let q = Array.fold(empty, init: a + a, step: sfn)
  0
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c66-pipe-fold-init-unnarrowed-sfn-reject",
    "domain",
    wrapMod(`
import Core.Array
pub domain Qty = Int in 0..=10
fn sfn(acc: Qty, x: Int) -> Qty = { acc }
pub export fn f(a: Qty) -> Int = {
  let empty: Array(Int) = []
  let q = empty |> Array.fold(init: a + a, step: sfn)
  0
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c66-fold-init-unnarrowed-lam-ann-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain Qty = Int in 0..=10
pub export fn f(a: Qty) -> Int = {
  let empty: Array(Int) = []
  let q = Array.fold(empty, init: a + a, step: fn(acc: Qty, x: Int) => acc)
  0
}
`),
    { ok: true },
  );

  // --- 19. Opus c67 mixed record array element join ---
  add(
    "domain/c67-record-array-mixed-len-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain Qty = Int in 0..=100
pub export fn wrap(n: Int) -> Int uses {} = {
  let a = Qty.from_int(n)
  Array.len([{ q: a, k: 1 }, { q: a + a, k: 2 }])
}
`),
    { ok: true },
  );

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
  add(
    "domain/c67-fold-nonlam-ret-unnarrowed-reject",
    "domain",
    wrapMod(`
import Core.Array
pub domain Qty = Int in 0..=10
pub export fn f(a: Qty) -> Int = {
  let s = fn(acc: Qty, x: Int) => acc + acc
  let q = Array.fold([1], init: a, step: s)
  0
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c67-fold-paren-lambda-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain Qty = Int in 0..=10
pub export fn f(a: Qty) -> Int = {
  let empty: Array(Int) = []
  let q = Array.fold(empty, init: a + a, step: (fn(acc: Qty, x: Int) => acc))
  0
}
`),
    { ok: true },
  );
  add(
    "domain/c67-record-array-reordered-push-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain Qty = Int in 0..=100
pub export fn f(a: Qty) -> Int = {
  let xs = [{ x: a, y: 1 }, { y: 2, x: a + a }]
  Array.len(Array.push(xs, value: { x: a, y: 3 }))
}
`),
    { ok: true },
  );
  add(
    "domain/c67-secret-array-mixed-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain Qty = Int in 0..=100
pub export fn f(a: Qty) -> Int = {
  Array.len([Secret.wrap(a), Secret.wrap(a + a)])
}
`),
    { ok: true },
    { oracleCheck: false },
  );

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
  add(
    "domain/c68-generic-opaque-box-int-ok",
    "domain",
    wrapMod(`
pub opaque type Box(a) = a
pub fn boxed(n: Int) -> Box(Int) = { n }
pub export fn wrap(n: Int) -> Int = {
  let b = boxed(n: n)
  n
}
`),
    { ok: true },
  );
  add(
    "domain/c68-generic-opaque-join-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub opaque type Box(a) = a
fn boxed(v: a) -> Box(a) = { v }
pub export fn wrap(n: Int) -> Int = {
  let a = D.from_int(n)
  Array.len([boxed(v: a), boxed(v: a + a)])
}
`),
    { ok: true },
  );

  // --- 23. Commit 69 #780 #4a/#4b/#4c ---
  add(
    "domain/c69-opaque-box-domain-narrow-ok",
    "domain",
    wrapMod(`
pub domain Qty = Int in 0..=10
pub opaque type Box(a) = a
pub export fn f(q: Qty) -> Box(Qty) = { q + q }
`),
    { ok: true },
  );
  add(
    "domain/c69-opaque-of-opaque-reject",
    "domain",
    wrapMod(`
pub opaque type Inner = Int
pub opaque type Outer = Inner
pub fn mk(x: Int) -> Outer = {
  let inn: Inner = x
  let out: Outer = inn
  out
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c69-generic-opaque-of-opaque-reject",
    "domain",
    wrapMod(`
pub opaque type Inner(a) = a
pub opaque type Outer(a) = Inner(a)
pub fn mk(x: Int) -> Outer(Int) = {
  let inn: Inner(Int) = x
  let out: Outer(Int) = inn
  out
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "core/c69-pipe-core-array-fold-no-import-reject",
    "core",
    wrapMod(`
pub export fn f() -> Int = { [1, 2, 3] |> Core.Array.fold(init: 0, step: fn(a, x) => a + x) }
`),
    { ok: false, code: "UnknownConstructor" },
  );
  add(
    "core/c69-pipe-core-array-fold-imported-ok",
    "core",
    wrapMod(`
import Core.Array
pub export fn f() -> Int = { [1, 2, 3] |> Core.Array.fold(init: 0, step: fn(a, x) => a + x) }
`),
    { ok: true },
  );

  // --- 24. Neon C69-1 Split.tt generic Opaque mismatch (matches Phase 0A: reject) & Secret structural assignability ---
  add(
    "domain/c69-opaque-split-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type Box(a) = a
fn boxed(v: a) -> Box(a) = { v }
pub export fn f(x: D) -> Int = {
  let raw = boxed(v: x + x)
  let b: Box(D) = raw
  0
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c69-secret-domain-narrow-ok",
    "domain",
    wrapMod(`
pub domain Qty = Int in 0..=10
pub export fn f(a: Qty) -> Int = {
  let s: Secret(Qty) = Secret.wrap(a + a)
  0
}
`),
    { ok: true },
    { oracleCheck: false },
  );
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
  add(
    "domain/c69-b11-outer-pos-double-wrap-reject",
    "domain",
    wrapMod(`
pub opaque type Pos = Int
  invariant self > 0
pub opaque type Outer = Pos
pub export fn f(n: Int) -> Outer = { n }
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c69-b11-generic-o-pos-double-wrap-reject",
    "domain",
    wrapMod(`
pub opaque type Pos = Int
  invariant self > 0
pub opaque type O(a) = a
pub export fn g(n: Int) -> O(Pos) = { n }
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c69-b11-non-generic-opaque-domain-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub opaque type B = Q
pub export fn f(q: Q) -> B = { q + q }
`),
    { ok: true },
  );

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
    "domain/c69-arr-opaque-unwrap-reject",
    "domain",
    wrapMod(`
pub opaque type Id = Int
pub fn f(xs: Array(Id)) -> Array(Int) = { xs }
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c69-fnbox-esc1a-reject",
    "domain",
    wrapMod(`
pub domain Qty = Int in 0..=10
pub opaque type FnBox(a) = fn(Int) -> a
fn mk(g: fn(Int) -> a) -> FnBox(a) = { g }
pub export fn f(q: Qty) -> Int = {
  let g = fn(_: Int) => q + q
  let b: FnBox(Qty) = mk(g: g)
  0
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c69-opaque-static-text-unwrap-reject",
    "domain",
    wrapMod(`
pub opaque type Box(a) = a
pub fn convert(b: Box(Text)) -> StaticText = { b }
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );
  add(
    "domain/c69-hold-struct-opaque-tvar-ok",
    "domain",
    wrapMod(`
pub opaque type Box(a) = a
pub struct Hold(a) { b: Box(a) }
pub fn mk(x: a) -> Hold(a) = { Hold { b: x } }
`),
    { ok: true },
  );
  add(
    "domain/c69-hold-adt-opaque-tvar-ok",
    "domain",
    wrapMod(`
pub opaque type Box(a) = a
pub type Hold(a) = | Mk(Box(a))
pub fn mk(x: a) -> Hold(a) = { Mk(x) }
`),
    { ok: true },
  );
  add(
    "domain/c69-gen-op-fn-param-ok",
    "domain",
    wrapMod(`
pub opaque type Box(a) = a
fn id_box(b: Box(a)) -> Box(a) = { b }
pub domain Qty = Int in 0..=10
pub export fn f(q: Qty) -> Int = {
  let b: Box(Qty) = q
  let r = id_box(b: b)
  0
}
`),
    { ok: true },
  );
  add(
    "domain/c69-gen-op-id-box-raw-arg-ok",
    "domain",
    wrapMod(`
pub opaque type Box(a) = a
fn id_box(b: Box(a)) -> Box(a) = { b }
pub domain Qty = Int in 0..=10
pub export fn f(q: Qty) -> Int = {
  let b: Box(Qty) = id_box(b: q)
  0
}
`),
    { ok: true },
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
    "domain/c70-maybe-box-contextual-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type Box(a) = a
fn boxed(v: a) -> Box(a) = { v }
let x: D = D.from_int(6)
pub let bad: Box(D) = boxed(v: x + x)
pub export fn wrap(n: Int) -> Int = { n }
`),
    { ok: true },
  );
  add(
    "domain/c70-inner-tuple-contextual-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type Box(a) = a
fn boxed(v: a) -> Box(a) = { v }
let x: D = D.from_int(6)
let bad: (Box(D), Int) = (boxed(v: x + x), 1)
pub export fn wrap(n: Int) -> Int = { n }
`),
    { ok: true },
  );
  add(
    "domain/c70-gen-struct-contextual-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type Box(a) = a
pub struct S(a) { b: Box(a) }
fn boxed(v: a) -> Box(a) = { v }
let x: D = D.from_int(6)
let bad: S(D) = S { b: boxed(v: x + x) }
pub export fn wrap(n: Int) -> Int = { n }
`),
    { ok: true },
  );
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
  add(
    "domain/c70-u1-id-box-return-contextual-ok",
    "domain",
    wrapMod(`
pub domain Qty = Int in 0..=10
pub opaque type Box(a) = a
fn id_box(b: Box(a)) -> Box(a) = { b }
pub export fn f(q: Qty) -> Box(Qty) = { id_box(b: q + q) }
`),
    { ok: true },
  );

  // --- 28. Commit 71 #836 Astra c70 contextual typing, NoHint reject, and opaque invariance ---
  add(
    "domain/c71-pipe-contextual-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type Box(a) = a
fn boxed(v: a) -> Box(a) = { v }
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let b: Box(D) = (x + x) |> boxed()
  n
}
`),
    { ok: true },
  );
  add(
    "domain/c71-rec-contextual-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type Box(a) = a
fn boxed(v: a) -> Box(a) = { v }
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let r: { b: Box(D) } = { b: boxed(v: x + x) }
  n
}
`),
    { ok: true },
  );
  add(
    "domain/c71-direct-lambda-contextual-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type FnBox(a) = fn(Int) -> a
fn mk(g: fn(Int) -> a) -> FnBox(a) = { g }
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let b: FnBox(D) = mk(g: fn(i: Int) => x + x)
  n
}
`),
    { ok: true },
  );
  add(
    "domain/c71-ctor-contextual-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type Box(a) = a
pub type S(a) = | Mk(Box(a))
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let s: S(D) = Mk(x + x)
  n
}
`),
    { ok: true },
  );
  add(
    "domain/c71-struct-field-contextual-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type Box(a) = a
pub struct S(a) { b: Box(a) }
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let s: S(D) = S { b: x + x }
  n
}
`),
    { ok: true },
  );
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
  add(
    "domain/c71-nominal-opaque-invariance-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type Box(a) = a
fn boxed(v: a) -> Box(a) = { v }
fn both(b: Box(a), y: a) -> Int = { 1 }
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let raw = boxed(v: x + x)
  let z = both(b: raw, y: x)
  n
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 29. Commit 71 #845 Opus/Neon C70 blockers: C70-1, C70-2a, C70-2b, B14, C70-4, B12 ---
  add(
    "unify/c71-type-confusion2-never-fn-reject",
    "unify",
    wrapMod(`
fn coerce(z: Never) -> Text = { z }
fn forge(f: fn(a) -> Text, x: a) -> (a, Text) = { (x, f(x)) }
pub export fn run(n: Int) -> Int = {
  let pair: (Int, Text) = forge(f: coerce, x: n)
  pair.0
}
`),
    { ok: false, code: "TypeMismatch" },
  );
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
    "domain/c71-fn-join-take-order1-reject",
    "domain",
    wrapMod(`
pub domain Qty = Int in 0..=10
fn take(f: fn(Int) -> a, x: a) -> Int = { 0 }
pub export fn run(q: Qty) -> Int = {
  let g = fn(i: Int) => q + q
  take(f: g, x: q)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c71-fn-join-take-order2-reject",
    "domain",
    wrapMod(`
pub domain Qty = Int in 0..=10
fn take(x: a, f: fn(Int) -> a) -> Int = { 0 }
pub export fn run(q: Qty) -> Int = {
  let g = fn(i: Int) => q + q
  take(x: q, f: g)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c71-fnbox-join-take-reject",
    "domain",
    wrapMod(`
pub domain Qty = Int in 0..=10
pub opaque type FnBox(a) = fn(Int) -> a
fn mk(g: fn(Int) -> a) -> FnBox(a) = { g }
fn take(b: FnBox(a), x: a) -> Int = { 0 }
pub export fn run(q: Qty) -> Int = {
  let g = fn(i: Int) => q + q
  take(b: mk(g: g), x: q)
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
  add(
    "domain/c71-b14-tuple-lit-opaque-unwrap-ok",
    "domain",
    wrapMod(`
pub opaque type Pos = Int invariant self > 0
pub opaque type Id = Text
pub export fn run(p: Pos, id: Id) -> ((Int, Int), (Text, Int)) = {
  let a: (Int, Int) = (p, 1)
  let b: (Text, Int) = (id, 2)
  (a, b)
}
`),
    { ok: true },
  );
  add(
    "domain/c71-b14-tuple-var-opaque-unwrap-reject",
    "domain",
    wrapMod(`
pub opaque type Pos = Int invariant self > 0
pub export fn run(p: Pos) -> (Int, Int) = {
  let t: (Pos, Int) = (p, 1)
  t
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c71-b14-record-lit-opaque-unwrap-ok",
    "domain",
    wrapMod(`
pub opaque type Pos = Int invariant self > 0
pub export fn run(p: Pos) -> { x: Int } = {
  let r: { x: Int } = { x: p }
  r
}
`),
    { ok: true },
  );
  add(
    "domain/c71-b14-ctor-opaque-unwrap-ok",
    "domain",
    wrapMod(`
pub opaque type Pos = Int invariant self > 0
pub type Box(a) = | Mk(a)
pub export fn run(p: Pos) -> Box(Int) = {
  let b: Box(Int) = Mk(p)
  b
}
`),
    { ok: true },
  );
  add(
    "domain/c71-c70-4-contextual-wrap-struct-ctor-ok",
    "domain",
    wrapMod(`
pub opaque type Pos = Int invariant self > 0
pub struct Wrap(a) { val: a }
pub type Maybe(a) = | Just(a) | Nothing
pub export fn run(n: Int) -> Int = {
  let w: Wrap(Pos) = Wrap { val: n }
  let m: Maybe(Pos) = Just(n)
  n
}
`),
    { ok: true },
  );
  add(
    "domain/c71-b12e-struct-fn-hold-contextual-ok",
    "domain",
    wrapMod(`
pub opaque type Pos = Int invariant self > 0
pub struct W(a) { f: fn(Int) -> a }
fn hold(x: a) -> fn(Int) -> a = { fn(i: Int) => x }
pub export fn run(n: Int) -> Int = {
  let w: W(Pos) = W { f: hold(x: n) }
  n
}
`),
    { ok: true },
  );
  add(
    "domain/c71-adt-record-ctor-contextual-ok",
    "domain",
    wrapMod(`
pub opaque type Pos = Int invariant self > 0
pub type Maybe(a) = | Mk { val: a } | Empty
pub export fn run(n: Int) -> Int = {
  let m: Maybe(Pos) = Mk { val: n }
  n
}
`),
    { ok: true },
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
    "unify/c72-forge-record-never-fn-reject",
    "unify",
    wrapMod(`
fn coerce(z: Never) -> Text = { z }
pub type S(a) = | Mk { f: fn(a) -> Text, v: a }
pub export fn wrap(n: Int) -> Int = {
  let x = n
  let a = Mk { f: coerce, v: x }
  n
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "unify/c72-forge-tuple-never-fn-reject",
    "unify",
    wrapMod(`
fn coerce(z: Never) -> Text = { z }
pub type S(a) = | Mk(fn(a) -> Text, a)
pub export fn wrap(n: Int) -> Int = {
  let x = n
  let a = Mk(coerce, x)
  n
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c72-solved-opaque-arg-ok",
    "domain",
    wrapMod(`
pub opaque type B(a) = a
fn f(b: B(a), y: a) -> Int = { 1 }
pub export fn wrap(n: Int) -> Int = { f(b: n, y: n) }
`),
    { ok: true },
  );
  add(
    "domain/c72-box-arg-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type Box(a) = a
fn ignore(b: Box(a), y: a) -> Int = { 1 }
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let s = ignore(b: x + x, y: x)
  n
}
`),
    { ok: true },
  );
  add(
    "domain/c72-box-arg-rev-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type Box(a) = a
fn ignore(y: a, b: Box(a)) -> Int = { 1 }
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let s = ignore(y: x, b: x + x)
  n
}
`),
    { ok: true },
  );
  add(
    "domain/c72-solved-struct-ok",
    "domain",
    wrapMod(`
pub opaque type B(a) = a
pub struct S(a) { v: a, b: B(a) }
pub export fn wrap(n: Int) -> Int = {
  let s = S { v: n, b: n }
  n
}
`),
    { ok: true },
  );
  add(
    "domain/c72-prior-tuple-ok",
    "domain",
    wrapMod(`
pub opaque type Box(a) = a
pub type S(a) = | Mk(a, Box(a))
pub export fn wrap(n: Int) -> Int = {
  let s = Mk(n, n)
  n
}
`),
    { ok: true },
  );
  add(
    "domain/c72-prior-record-ok",
    "domain",
    wrapMod(`
pub opaque type Box(a) = a
pub type S(a) = | Mk { v: a, b: Box(a) }
pub export fn wrap(n: Int) -> Int = {
  let s = Mk { v: n, b: n }
  n
}
`),
    { ok: true },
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
  add(
    "domain/c72-join-opaque-constrains-plain-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type B(a) = a
fn f(y: a, b: B(a)) -> Int = { 1 }
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let b: B(D) = x
  f(y: x + x, b: b)
}
`),
    { ok: true },
  );
  add(
    "domain/c72-cast-pipe-call-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn use(d: D) -> Int = { 1 }
pub export fn wrap(n: Int) -> Int = { 6 |> use() }
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "domain/c72-inner-id-pipe-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type Box(a) = a
fn boxed(v: a) -> Box(a) = { v }
fn id(v: a) -> a = { v }
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let b: Box(D) = boxed(v: x + x) |> id()
  n
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c72-pos-bare-pipe-ok",
    "domain",
    wrapMod(`
pub opaque type Pos = Int invariant self > 0
fn id(x: a) -> a = { x }
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = (0 - n) |> id
  n
}
`),
    { ok: true },
  );

  // --- 31. Commit 72 #879 Opus c71 B16a/B16b/B16c + f22 ---
  add(
    "domain/c72-b16a-struct-fn-narrow-reject",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct W(a) { v: a, f: fn(Int) -> a }
fn u(w: W(Q)) -> Int = {
  let g = w.f
  if g(1) > Q.max { 99 } else { 1 }
}
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let g0 = fn(k: Int) => q + q
  let s = W { v: q, f: g0 }
  u(w: s)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c72-b16b-struct-spread-fn-narrow-reject",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct W(a) { v: a, f: fn(Int) -> a }
fn u(w: W(Q)) -> Int = {
  let g = w.f
  if g(1) > Q.max { 99 } else { 1 }
}
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let g0 = fn(k: Int) => q + q
  let s = W { v: q, f: fn(k: Int) => q }
  let s2 = W { ..s, f: g0 }
  u(w: s2)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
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
  add(
    "domain/c72-f22-compose-lambda-subst-hint-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
fn t(q: Q) -> Int = { if q > Q.max { 99 } else { 1 } }
fn cmp(f: fn(b) -> c, g: fn(a) -> b, x: a) -> c = { f(g(x)) }
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  cmp(f: t, g: fn(v: Q) => v + v, x: q)
}
`),
    { ok: true },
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
    "unify/c72-c71-1-boxfn-adt-tuple-mismatch-reject",
    "unify",
    wrapMod(`
pub type BoxFn(a, b) = | Mk(fn(a) -> b)
pub export fn main() -> Int = {
  let bf: BoxFn(Text, Bool) = Mk(fn(x: Int) => x + 1)
  0
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "unify/c72-c71-1-boxfn-adt-record-mismatch-reject",
    "unify",
    wrapMod(`
pub type BoxFn(a, b) = | Mk { f: fn(a) -> b }
pub export fn main() -> Int = {
  let bf: BoxFn(Text, Bool) = Mk { f: fn(x: Int) => x + 1 }
  0
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "unify/c72-c71-1-boxfn-static-sink-reject",
    "unify",
    wrapMod(`
fn sql_sink(q: StaticText) -> Text = { q }
pub struct BoxFn(a) { f: fn(a) -> Text }
pub export fn main() -> Int = {
  let bf: BoxFn(Text) = BoxFn { f: sql_sink }
  0
}
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );
  add(
    "unify/c72-c71-1-boxsec-mismatch-reject",
    "unify",
    wrapMod(`
pub struct BoxSec(a) { s: Secret(a) }
pub export fn main(n: Int) -> Int = {
  let bs: BoxSec(Text) = BoxSec { s: Secret.wrap(n) }
  0
}
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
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
  add(
    "domain/c73-b18b-pipe-block-call-reject",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
fn hold(x: a) -> fn(Int) -> a = { fn(k: Int) => x }
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let h: fn(Int) -> Q = (q + q) |> { hold }()
  if h(1) > Q.max { 99 } else { 1 }
}
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "domain/c73-b18b-pipe-paren-reject",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
fn hold(x: a) -> fn(Int) -> a = { fn(k: Int) => x }
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let h: fn(Int) -> Q = (q + q) |> (hold)
  if h(1) > Q.max { 99 } else { 1 }
}
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "domain/c73-b18b-pipe-paren-call-reject",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
fn hold(x: a) -> fn(Int) -> a = { fn(k: Int) => x }
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let h: fn(Int) -> Q = (q + q) |> (hold)()
  if h(1) > Q.max { 99 } else { 1 }
}
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "core/c73-b18b-pipe-requires-block-reject",
    "core",
    wrapMod(`
fn df(x: Int) -> Int requires x > 0 = { x }
pub export fn main(n: Int) -> Int = { n |> { df } }
`),
    { ok: false, code: "RequiresFunctionAsValueForbidden" },
  );
  add(
    "core/c73-b18b-pipe-requires-paren-reject",
    "core",
    wrapMod(`
fn df(x: Int) -> Int requires x > 0 = { x }
pub export fn main(n: Int) -> Int = { n |> (df) }
`),
    { ok: false, code: "RequiresFunctionAsValueForbidden" },
  );
  add(
    "domain/c73-fo27-adt-tuple-lambda-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub type W(a) = | Wm(fn(a) -> a, a)
fn t(z: Q) -> Int = { 1 }
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let s = Wm(fn(z: Q) => z + z, q)
  match s { Wm(g, v) => t(z: g(v)), }
}
`),
    { ok: true },
  );
  add(
    "domain/c73-fo28-struct-lambda-first-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct W(a) { f: fn(a) -> a, v: a }
fn t(z: Q) -> Int = { 1 }
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let s = W { f: fn(z: Q) => z + z, v: q }
  let g = s.f
  t(z: g(s.v))
}
`),
    { ok: true },
  );
  add(
    "domain/c73-fo29-struct-lambda-second-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct W(a) { v: a, f: fn(a) -> a }
fn t(z: Q) -> Int = { 1 }
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let s = W { v: q, f: fn(z: Q) => z + z }
  let g = s.f
  t(z: g(s.v))
}
`),
    { ok: true },
  );
  add(
    "domain/c73-fo-adt-record-lambda-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub type W(a) = | Mk { f: fn(a) -> a, v: a }
fn t(z: Q) -> Int = { 1 }
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let s = Mk { f: fn(z: Q) => z + z, v: q }
  match s { Mk { f, v } => t(z: f(v)), }
}
`),
    { ok: true },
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
    "unify/c73-reverse-record-never-fn-reject",
    "unify",
    wrapMod(`
pub type Opt(b) = | Just(b) | Nothing
fn coerce(z: Never) -> Text = { z }
pub type S(a, b) = | Mk { f: (fn(a) -> Text, Opt(b)), v: a }
pub export fn wrap(n: Int) -> Text = {
  let s = Mk { v: n, f: (coerce, Nothing) }
  match s { Mk { f, v } => f.0(v), }
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "unify/c73-reverse-tuple-never-fn-reject",
    "unify",
    wrapMod(`
pub type Opt(b) = | Just(b) | Nothing
fn coerce(z: Never) -> Text = { z }
pub type S(a, b) = | Mk(a, (fn(a) -> Text, Opt(b)))
pub export fn wrap(n: Int) -> Text = {
  let s = Mk(n, (coerce, Nothing))
  match s { Mk(v, f) => f.0(v), }
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "unify/c73-reverse-fn-never-fn-reject",
    "unify",
    wrapMod(`
pub type Opt(b) = | Just(b) | Nothing
fn coerce(z: Never) -> Text = { z }
fn call(v: a, f: (fn(a) -> Text, Opt(b))) -> Text = { f.0(v) }
pub export fn wrap(n: Int) -> Text = {
  let s = call(v: n, f: (coerce, Nothing))
  s
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c73-later-tuple-reject",
    "domain",
    wrapMod(`
pub opaque type B(a) = a
pub type S(a) = | Mk(B(a), a)
pub export fn wrap(n: Int) -> Int = {
  let s = Mk(n, n)
  1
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
  add(
    "domain/c73-lambda-dom-struct-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub struct S(a) { v: a, b: fn(Int) -> a }
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let s = S { v: x, b: fn(i: Int) => x + x }
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c73-pipe-fn-call-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type F(a) = fn(Int) -> a
fn mk(g: fn(Int) -> a) -> F(a) = { g }
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let a: F(D) = (fn(i: Int) => x + x) |> mk()
  n
}
`),
    { ok: true },
  );
  add(
    "domain/c73-pipe-fn-bare-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type F(a) = fn(Int) -> a
fn mk(g: fn(Int) -> a) -> F(a) = { g }
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let a: F(D) = (fn(i: Int) => x + x) |> mk
  n
}
`),
    { ok: true },
  );
  add(
    "domain/c73-spread-overwrite-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub struct S(a) { v: a }
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(6)
  let init = S { v: q + q }
  let s: S(D) = S { ..init, v: q }
  n
}
`),
    { ok: true },
  );

  // --- 35. Commit 74 #920 Astra c73 findings (#2, #3, #5) ---
  add(
    "unify/c74-spread-retain-ok",
    "unify",
    wrapMod(`
pub struct S(a) { v: a, b: Bool }
pub export fn wrap(n: Int) -> Int = {
  let init = S { v: n, b: true }
  let s: S(Int) = S { ..init, b: false }
  s.v
}
`),
    { ok: true },
  );
  add(
    "unify/c74-spread-change-type-reject",
    "unify",
    wrapMod(`
pub struct S(a) { v: a }
pub export fn wrap(n: Int) -> Int = {
  let init = S { v: true }
  let s: S(Int) = S { ..init, v: n }
  s.v
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "unify/c74-hint-plain-bare-reject",
    "unify",
    wrapMod(`
fn ap(g: fn(Int) -> a) -> a = { g(1) }
pub export fn wrap(n: Int) -> Int = {
  let y: Int = (fn(i) => i + n) |> ap
  y
}
`),
    { ok: false, code: "TypeMismatch" },
  );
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
    "domain/c74-pipe-literal-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn ap(g: fn(Int) -> a) -> a = { g(0) }
pub export fn wrap(n: Int) -> Int = {
  let y: D = (fn(i: Int) => 1) |> ap
  n
}
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "core/c74-try-nested-pipe-ok",
    "core",
    wrapMod(`
pub error E = | Bad
fn boom(x: Int) -> Int fails E = { fail Bad }
pub export fn wrap(n: Int) -> Int = {
  try { n |> boom?? } catch { Bad => 42, }
}
`),
    { ok: true },
  );
  add(
    "unify/c74-fixed-return-lambda-ok",
    "unify",
    wrapMod(`
pub struct S(a) { v: a, f: fn(a) -> Int }
pub export fn wrap(n: Int) -> Int = {
  let s = S { v: n, f: fn(i) => 1 }
  n
}
`),
    { ok: true },
  );
  add(
    "unify/c74-unann01-tuple-lambda-ok",
    "unify",
    wrapMod(`
pub type S(a) = | Mk(a, fn(a) -> Int)
pub export fn wrap(n: Int) -> Int = {
  let s = Mk(n, fn(i) => 1)
  n
}
`),
    { ok: true },
  );
  add(
    "unify/c74-unann02-record-lambda-ok",
    "unify",
    wrapMod(`
pub type S(a) = | Mk { v: a, f: fn(a) -> Int }
pub export fn wrap(n: Int) -> Int = {
  let s = Mk { v: n, f: fn(i) => 1 }
  n
}
`),
    { ok: true },
  );
  add(
    "unify/c74-unann03-call-lambda-ok",
    "unify",
    wrapMod(`
fn g(v: a, f: fn(a) -> Int) -> Int = { 1 }
pub export fn wrap(n: Int) -> Int = {
  let s = g(v: n, f: fn(i) => 1)
  n
}
`),
    { ok: true },
  );
  add(
    "unify/c74-empty-struct-hint-ok",
    "unify",
    wrapMod(`
pub struct S(a) { v: a, b: a }
pub export fn wrap(n: Int) -> Int = {
  let s = S { v: [n], b: [] }
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c74-literal-struct-hint-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub struct S(a) { v: a, b: a }
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let s = S { v: x, b: 1 }
  1
}
`),
    { ok: true },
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
    "domain/c74-peel-fn-ok",
    "domain",
    wrapMod(`
pub opaque type B(a) = a
fn go(m: a) -> B(a) = { m }
fn f(v: a, b: a) -> Int = { 1 }
pub export fn wrap(n: Int) -> Int = {
  let r = go(m: n)
  let s = f(v: n, b: r)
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
  add(
    "domain/c74-direct-compound-reject",
    "domain",
    wrapMod(`
pub opaque type B = Int
fn id(v: a) -> a = { v }
pub export fn wrap(n: Int) -> Int = {
  let y: (B, Int) = id(v: (n, n))
  y.1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c74-peel-tuple-direct-reject",
    "domain",
    wrapMod(`
pub opaque type B(a) = a
fn mk(v: a) -> B(a) = { v }
fn id(v: a) -> a = { v }
fn take(x: B(a)) -> a = {
  let y: (a, Int) = id(v: (x, 1))
  y.0
}
pub export fn wrap(n: Int) -> Int = {
  if take(x: mk(v: mk(v: n))) == mk(v: n) { 1 } else { 0 }
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 36. Commit 74 #930 Opus B19c (parenthesized requires fn) & Neon C73-2 spread confirmations ---
  add(
    "core/c74-b19c-paren-requires-local-reject",
    "core",
    wrapMod(`
fn df(x: Int) -> Int requires x > 0 = { x }
pub export fn main(n: Int) -> Int = { (df)(n) }
`),
    { ok: false, code: "RequiresFunctionAsValueForbidden" },
  );
  add(
    "core/c74-b19c-double-paren-requires-local-reject",
    "core",
    wrapMod(`
fn df(x: Int) -> Int requires x > 0 = { x }
pub export fn main(n: Int) -> Int = { ((df))(n) }
`),
    { ok: false, code: "RequiresFunctionAsValueForbidden" },
  );
  add(
    "unify/c74-c73-2-spread-untouched-ok",
    "unify",
    wrapMod(`
pub struct S(a) { v: a, w: Int }
pub export fn wrap(n: Int) -> Int = {
  let init = S { v: n, w: 1 }
  let s: S(Int) = S { ..init, w: 2 }
  s.v
}
`),
    { ok: true },
  );
  add(
    "domain/c74-c73-2-spread-2param-partial-override-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub struct S(a, b) { v: a, w: b }
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(6)
  let init = S { v: q + q, w: n }
  let s: S(D, Int) = S { ..init, v: q }
  s.w
}
`),
    { ok: true },
  );
  add(
    "domain/c74-c73-2-spread-zero-explicit-narrow-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub struct S(a) { v: a }
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(6)
  let init = S { v: q + q }
  let s: S(D) = S { ..init }
  n
}
`),
    { ok: true },
  );
  add(
    "unify/c74-c73-2-spread-untouched-fn-ok",
    "unify",
    wrapMod(`
pub struct S(a) { f: fn(a) -> Int, x: Int }
pub export fn wrap(n: Int) -> Int = {
  let init = S { f: fn(v: Int) => v + 1, x: 1 }
  let s: S(Int) = S { ..init, x: 2 }
  let g = s.f
  g(n)
}
`),
    { ok: true },
  );

  // --- 37. Commit 75 #942 Astra c74 findings (#3, #4, #5, #6, #7, #8) ---
  add(
    "core/c75-outer-prop-pipe-reject",
    "core",
    wrapMod(`
pub error E = | Bad
fn boom(x: Int) -> Int fails E = { fail Bad }
pub export fn wrap(n: Int) -> Int = {
  try { (n |> boom?)? } catch { Bad => 42, }
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "core/c75-try-outer-let-pipe-ok",
    "core",
    wrapMod(`
pub error E = | Bad
fn boom(x: Int) -> Int fails E = { fail Bad }
pub export fn wrap(n: Int) -> Int = {
  try {
    let j = (n |> boom)?
    7
  } catch { Bad => 42, }
}
`),
    { ok: true },
  );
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
    "unify/c75-generic-empty-array-ok",
    "unify",
    wrapMod(`
fn id(v: a) -> a = { v }
fn take(x: a) -> Int = {
  let y: Array(a) = id(v: [])
  5
}
pub export fn wrap(n: Int) -> Int = { take(x: n) }
`),
    { ok: true },
  );
  add(
    "domain/c75-spread-order-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub struct S(a) { v: a, w: Int }
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(6)
  let init = S { v: q + q, w: n }
  let s: S(D) = S { ..init, v: q + q, w: n / 0 }
  n
}
`),
    { ok: true },
  );
  add(
    "domain/c75-spread-literal-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub struct S(a) { v: a }
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(6)
  let init = S { v: q + q }
  let s: S(D) = S { ..init, v: 11 }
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
    "core/c75-requires-inside-direct-ok",
    "core",
    wrapMod(`
fn foo(x: Int) -> Int requires x > 0 = { x }
pub export fn wrap(n: Int) -> Int requires foo(x: n) == n = { n }
`),
    { ok: true },
  );
  add(
    "domain/c75-block-literal-pipe-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn ap(g: fn(Int) -> a) -> a = { g(0) }
pub export fn wrap(n: Int) -> Int = {
  let y: D = (fn(i: Int) => { 1 }) |> ap
  n
}
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "domain/c75-if-literal-pipe-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn ap(g: fn(Int) -> a) -> a = { g(0) }
pub export fn wrap(n: Int) -> Int = {
  let y: D = (fn(i: Int) => if i == 0 { 1 } else { 2 }) |> ap
  n
}
`),
    { ok: false, code: "DomainMismatch" },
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
  add(
    "domain/c75-nested-struct-unnarrowed-hint-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub struct S(a) { v: a }
pub struct T(a) { v: a, w: S(a) }
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(6)
  let s = T { v: q + q, w: S { v: 1 } }
  n
}
`),
    { ok: true },
  );
  add(
    "domain/c75-nested-adt-unnarrowed-hint-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub type M(a) = | Just(a) | Nothing
pub struct T(a) { v: a, w: M(a) }
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(6)
  let s = T { v: q + q, w: Just(1) }
  n
}
`),
    { ok: true },
  );

  // --- 38. Commit 75 #949 Opus c74 regressions (B20a & B20c) ---
  add(
    "unify/c75-b20a-struct-fn-field-ok",
    "unify",
    wrapMod(`
pub struct F(a, b) { f: fn(a) -> b }
pub export fn wrap(n: Int) -> Int = {
  let s = F { f: fn(z: Int) => z + 1 }
  let g = s.f
  g(n)
}
`),
    { ok: true },
  );
  add(
    "unify/c75-b20a-adt-tuple-fn-field-ok",
    "unify",
    wrapMod(`
pub type C(a, b) = | Mk(fn(a) -> b, a)
pub export fn wrap(n: Int) -> Int = {
  match Mk(fn(z: Int) => z + 1, n) {
    Mk(f, x) => f(x),
  }
}
`),
    { ok: true },
  );
  add(
    "unify/c75-b20a-adt-record-fn-field-ok",
    "unify",
    wrapMod(`
pub type C(a, b) = | Rk { f: fn(a) -> b, x: a }
pub export fn wrap(n: Int) -> Int = {
  let s = Rk { f: fn(z: Int) => z + 1, x: n }
  1
}
`),
    { ok: true },
  );
  add(
    "unify/c75-b20a-struct-codec-fn-fields-ok",
    "unify",
    wrapMod(`
pub struct Cd(a, b) { enc: fn(a) -> b, dec: fn(b) -> a }
pub export fn wrap(n: Int) -> Int = {
  let s = Cd { enc: fn(z: Int) => "a", dec: fn(t) => 1 }
  1
}
`),
    { ok: true },
  );
  add(
    "unify/c75-b20a-fn-call-chain-ok",
    "unify",
    wrapMod(`
fn cp(f: fn(a) -> b, g: fn(b) -> c, x: a) -> c = { g(f(x)) }
pub export fn wrap(n: Int) -> Int = {
  cp(f: fn(z: Int) => z + 1, g: fn(z) => z + 1, x: n)
}
`),
    { ok: true },
  );
  add(
    "domain/c75-b20a-lm20-domain-fn-fields-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
fn t(z: Q) -> Int = { if z > Q.max { 99 } else { 1 } }
pub struct H(a, b) { f: fn(a) -> b, g: fn(b) -> a, v: a }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let s = H { f: fn(z: Q) => z + z, g: fn(z) => z + z, v: q }
  let g = s.f
  t(z: g(q))
}
`),
    { ok: true },
  );
  add(
    "domain/c75-b20c-spread-array-dom-up-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct P2(a) { x: a, y: a }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let a = P2 { x: [q + q], y: [q + q] }
  let b: P2(Array(Q)) = P2 { ..a, x: [q] }
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c75-b20c-spread-tuple-dom-up-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct P2(a) { x: a, y: a }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let a = P2 { x: (q + q, 1), y: (q + q, 1) }
  let b: P2((Q, Int)) = P2 { ..a, x: (q, 1) }
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c75-b20c-spread-record-dom-up-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct P2(a) { x: a, y: a }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let a = P2 { x: { k: q + q }, y: { k: q + q } }
  let b: P2({ k: Q }) = P2 { ..a, x: { k: q } }
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c75-b20c-spread-scalar-dom-up-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct P2(a) { x: a, y: a }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let a = P2 { x: q + q, y: q + q }
  let b: P2(Q) = P2 { ..a, x: q }
  1
}
`),
    { ok: true },
  );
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
  add(
    "domain/c75-c74-3-tuple-opaque-and-dom-lit-ok",
    "domain",
    wrapMod(`
pub opaque type B = Int
pub domain D = Int in 0..=10
fn id(v: a) -> a = { v }
pub export fn wrap(n: Int) -> Int = {
  let x: B = n
  let y: (B, D) = id(v: (x, 1))
  1
}
`),
    { ok: true },
  );
  add(
    "unify/c75-c74-3-tuple-opaque-and-empty-arr-ok",
    "unify",
    wrapMod(`
pub opaque type B = Int
fn id(v: a) -> a = { v }
pub export fn wrap(n: Int) -> Int = {
  let x: B = n
  let z: (B, Array(Int)) = id(v: (x, []))
  1
}
`),
    { ok: true },
  );
  add(
    "unify/c75-c74-3-tuple-opaque-and-unann-lam-ok",
    "unify",
    wrapMod(`
pub opaque type B = Int
fn id(v: a) -> a = { v }
pub export fn wrap(n: Int) -> Int = {
  let x: B = n
  let w: (B, fn(Int) -> Int) = id(v: (x, fn(i) => i + 1))
  1
}
`),
    { ok: true },
  );
  add(
    "unify/c75-c74-3-tuple-partial-var-opaque-wrap-reject",
    "unify",
    wrapMod(`
pub opaque type B = Int
fn id2(v: (a, Int)) -> (a, Int) = { v }
pub export fn wrap(n: Int) -> Int = {
  let y: (B, Int) = id2(v: (n, n))
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );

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
  add(
    "domain/c76-overflow-nested-struct-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub struct S(a) { v: a }
pub struct T(a) { v: a, w: S(a) }
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(6)
  let s = T { v: q + q, w: S { v: 9007199254740992 } }
  n
}
`),
    { ok: false, code: "InvalidLiteralBounds" },
  );
  add(
    "domain/c76-overflow-nested-adt-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub type M(a) = | Just(a) | Nothing
pub struct T(a) { v: a, w: M(a) }
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(6)
  let s = T { v: q + q, w: Just(9007199254740992) }
  n
}
`),
    { ok: false, code: "InvalidLiteralBounds" },
  );
  add(
    "domain/c76-bound-simple-generic-lit-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn id(v: a) -> a = { v }
pub export fn wrap(n: Int) -> Int = {
  let y: D = id(v: 11)
  n
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "unify/c76-gen-struct-direct-opaque-reject",
    "unify",
    wrapMod(`
pub opaque type B = Int
fn id(v: a) -> a = { v }
pub struct S(a) { x: a }
pub export fn wrap(n: Int) -> Int = {
  let y: S(B) = id(v: S { x: n })
  n
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "unify/c76-gen-adt-direct-opaque-reject",
    "unify",
    wrapMod(`
pub opaque type B = Int
fn id(v: a) -> a = { v }
pub type M(a) = | Just(a) | Nothing
pub export fn wrap(n: Int) -> Int = {
  let y: M(B) = id(v: Just(n))
  n
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "unify/c76-gen-adt-rec-direct-opaque-reject",
    "unify",
    wrapMod(`
pub opaque type B = Int
fn id(v: a) -> a = { v }
pub type M(a) = | Rec { x: a } | Nothing
pub export fn wrap(n: Int) -> Int = {
  let y: M(B) = id(v: Rec { x: n })
  n
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "unify/c76-scope-block-stmt-let-ok",
    "unify",
    wrapMod(`
pub opaque type B = Int
fn id(v: a) -> a = { v }
pub export fn wrap(n: Int) -> Int = {
  id(v: {
    let x: Array(B) = [n]
    n
  })
}
`),
    { ok: true },
  );
  add(
    "unify/c76-scope-tuple-inner-let-ok",
    "unify",
    wrapMod(`
pub opaque type B = Int
fn id(v: a) -> a = { v }
pub export fn wrap(n: Int) -> Int = {
  let y: (B, Int) = id(v: {
    let x: (B, Int) = (n, n)
    x
  })
  n
}
`),
    { ok: true },
  );
  add(
    "unify/c76-scope-record-inner-let-ok",
    "unify",
    wrapMod(`
pub opaque type B = Int
fn id(v: a) -> a = { v }
pub export fn wrap(n: Int) -> Int = {
  let y: { x: B, y: Int } = id(v: {
    let x: { x: B, y: Int } = { x: n, y: n }
    x
  })
  n
}
`),
    { ok: true },
  );

  // --- 41. Commit 76 #968 Opus c75 regressions (B21a & B21b) ---
  add(
    "domain/c76-b21a-pipe-lam-opaque-inv-ok",
    "domain",
    wrapMod(`
pub opaque type Pos = Int
  invariant self > 3
fn wr(f: fn(Int) -> a) -> fn(Int) -> a = { f }
pub export fn wrap(n: Int) -> Int = {
  let g: fn(Int) -> Pos = (fn(z: Int) => n) |> wr
  let i: Int = g(1)
  i
}
`),
    { ok: true, minOpaqueObligations: 1 },
  );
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
  add(
    "domain/c76-b21a-pipe-lam-array-opaque-reject",
    "domain",
    wrapMod(`
pub opaque type Pos = Int
  invariant self > 3
fn ap(f: fn(Int) -> a) -> a = { f(1) }
pub export fn wrap(n: Int) -> Int = {
  let v: Array(Pos) = (fn(z: Int) => [n]) |> ap
  let i: Int = v[0]
  i
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c76-b21a-pipe-lam-dom-mismatch-reject",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
fn t(z: Q) -> Int = { if z > Q.max { 99 } else { 1 } }
fn rt(f: fn(a) -> Int) -> fn(a) -> Int = { f }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let g: fn(Int) -> Int = (fn(z: Q) => t(z: z)) |> rt
  g(50)
}
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "domain/c76-b21b-non-generic-struct-array-opaque-ok",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int
  invariant self > 3
pub struct R { v: Array(Pos) }
fn id(x: a) -> a = { x }
pub export fn wrap(n: Int) -> Int = {
  let r: R = id(x: R { v: [n] })
  Array.len(r.v)
}
`),
    { ok: true, minOpaqueObligations: 1 },
  );
  add(
    "domain/c76-b21b-non-generic-struct-tuple-opaque-ok",
    "domain",
    wrapMod(`
pub opaque type Pos = Int
  invariant self > 3
pub struct R { v: (Pos, Int) }
fn id(x: a) -> a = { x }
pub export fn wrap(n: Int) -> Int = {
  let r: R = id(x: R { v: (n, 1) })
  1
}
`),
    { ok: true, minOpaqueObligations: 1 },
  );
  add(
    "domain/c76-b21b-non-generic-struct-record-opaque-ok",
    "domain",
    wrapMod(`
pub opaque type Pos = Int
  invariant self > 3
pub struct R { v: { a: Pos } }
fn id(x: a) -> a = { x }
pub export fn wrap(n: Int) -> Int = {
  let r: R = id(x: R { v: { a: n } })
  1
}
`),
    { ok: true, minOpaqueObligations: 1 },
  );
  add(
    "domain/c76-b21b-if-let-array-opaque-ok",
    "domain",
    wrapMod(`
pub opaque type Pos = Int
  invariant self > 3
fn id(x: a) -> a = { x }
pub export fn wrap(n: Int) -> Int = {
  id(x: if n > 0 {
    let t: Array(Pos) = [n]
    1
  } else {
    2
  })
}
`),
    { ok: true, minOpaqueObligations: 1 },
  );
  add(
    "domain/c76-b21b-match-let-array-opaque-ok",
    "domain",
    wrapMod(`
pub opaque type Pos = Int
  invariant self > 3
fn id(x: a) -> a = { x }
pub export fn wrap(n: Int) -> Int = {
  id(x: match n {
    6 => {
      let t: Array(Pos) = [n]
      1
    },
    _ => {
      let t: Array(Pos) = [n]
      2
    },
  })
}
`),
    { ok: true, minOpaqueObligations: 1 },
  );

  // --- 42. Commit 76 #976 Neon c75 findings (#1, #2, #3 residual, #4, #5) ---
  add(
    "domain/c76-from-decimal-pipe-scale-mismatch-reject",
    "domain",
    wrapMod(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub export fn wrap(n: Int) -> Int = {
  let u = 1.0000d |> Usd.from_decimal
  n
}
`),
    { ok: false, code: "ScaleMismatch" },
  );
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
    "domain/c76-from-int-direct-bigint-reject",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let x: BigInt = 5
  let q = Q.from_int(x)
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
  add(
    "core/c76-pipe-try-map-unhandled-failure-reject",
    "core",
    wrapMod(`
import Core.Array
pub error E = | Bad
fn boom(x: Int) -> Int fails E = { fail Bad }
pub export fn wrap(n: Int) -> Int = {
  let ys = [n] |> Array.try_map(boom)
  Array.len(ys)
}
`),
    { ok: false, code: "UnhandledFailure" },
    { oracleCheck: false },
  );
  add(
    "core/c76-pipe-try-map-prop-ok",
    "core",
    wrapMod(`
import Core.Array
pub error E = | Bad
fn boom(x: Int) -> Int fails E = { fail Bad }
pub export fn wrap(n: Int) -> Int fails E = {
  let ys = ([n] |> Array.try_map(boom))?
  Array.len(ys)
}
`),
    { ok: true },
    { oracleCheck: false },
  );
  add(
    "core/c76-direct-try-map-prop-ok",
    "core",
    wrapMod(`
import Core.Array
pub error E = | Bad
fn boom(x: Int) -> Int fails E = { fail Bad }
pub export fn wrap(n: Int) -> Int fails E = {
  let ys = Array.try_map([n], boom)?
  Array.len(ys)
}
`),
    { ok: true },
    { oracleCheck: false },
  );
  add(
    "domain/c76-dec-lit-generic-hint-only-ok",
    "domain",
    wrapMod(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
fn id(v: a) -> a = { v }
pub export fn wrap(n: Int) -> Int = {
  let y: Usd = id(v: 999.00d)
  n
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c76-neg-int-lit-generic-tuple-hint-ok",
    "domain",
    wrapMod(`
pub opaque type B = Int
pub domain D = Int in 0..=10
fn id(v: a) -> a = { v }
pub export fn wrap(n: Int) -> Int = {
  let x: B = n
  let y: (B, D) = id(v: (x, -5))
  n
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "core/c76-chain-outer-prop-ok",
    "core",
    wrapMod(`
pub error E = | Bad
fn inc(x: Int) -> Int = { x + 1 }
fn boom(x: Int) -> Int fails E = { fail Bad }
pub export fn wrap(n: Int) -> Int = {
  try { (n |> inc |> boom)? } catch { Bad => 42, }
}
`),
    { ok: true },
  );
  add(
    "core/c76-chain-inner-q-outer-q-reject",
    "core",
    wrapMod(`
pub error E = | Bad
fn inc(x: Int) -> Int = { x + 1 }
fn boom(x: Int) -> Int fails E = { fail Bad }
pub export fn wrap(n: Int) -> Int = {
  try { (n |> inc |> boom?)? } catch { Bad => 42, }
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
  add(
    "core/c77-pipe-try-map-inline-lambda-unhandled-reject",
    "core",
    wrapMod(`
import Core.Array
pub error E = | Bad
pub export fn wrap(n: Int) -> Int fails E = {
  let y = [n] |> Array.try_map(fn(x: Int) => fail Bad)
  7
}
`),
    { ok: false, code: "UnhandledFailure" },
    { oracleCheck: false },
  );
  add(
    "unify/c77-bad-try-opaque-wrap-reject",
    "unify",
    wrapMod(`
pub opaque type B = Int
fn id(v: a) -> a = { v }
pub error E = | Bad
pub export fn wrap(n: Int) -> Int = {
  let y: Array(B) = id(v: try { fail Bad } catch { Bad => [n], })
  n
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c77-bad-try-dom-lit-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn id(v: a) -> a = { v }
pub error E = | Bad
pub export fn wrap(n: Int) -> Int = {
  let y: D = id(v: try { fail Bad } catch { Bad => 11, })
  n
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c77-pipe-lit-int32-ok",
    "domain",
    wrapMod(`
pub domain D = Int32 in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let q = 5 |> D.from_int
  let q2 = 5 |> D.from_int()
  n
}
`),
    { ok: true, minNarrowings: 2 },
  );
  add(
    "domain/c77-pipe-lit-bigint-ok",
    "domain",
    wrapMod(`
pub domain D = BigInt in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let q = 5 |> D.from_int
  n
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c77-pipe-lit-decbig-ok",
    "domain",
    wrapMod(`
pub domain D = DecimalBig(2) in 0.00d..=10.00d
pub export fn wrap(n: Int) -> Int = {
  let q = 1.00d |> D.from_decimal
  n
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c77-contract-int53-overflow-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int
  requires D.max < 9007199254740992
= { n }
`),
    { ok: true },
  );
  add(
    "domain/c77-contract-int32-overflow-ok",
    "domain",
    wrapMod(`
pub domain D = Int32 in 0..=10
pub export fn wrap(n: Int) -> Int
  requires D.max < 2147483648
= { n }
`),
    { ok: true },
  );
  add(
    "unify/c77-fixed-arg-struct-ok",
    "unify",
    wrapMod(`
pub opaque type B = Int
fn id(v: a) -> a = { v }
pub struct S(a) { x: a, y: a }
pub export fn wrap(n: Int) -> Int = {
  let b: B = n
  let r: S(Array(B)) = id(v: S { x: [b], y: [n] })
  n
}
`),
    { ok: true },
  );
  add(
    "unify/c77-fixed-arg-adt-rec-ok",
    "unify",
    wrapMod(`
pub opaque type B = Int
fn id(v: a) -> a = { v }
pub type M(a) = | Rec { x: a, y: a }
pub export fn wrap(n: Int) -> Int = {
  let b: B = n
  let r: M(Array(B)) = id(v: Rec { x: [b], y: [n] })
  n
}
`),
    { ok: true },
  );
  add(
    "unify/c77-fixed-arg-adt-tuple-ok",
    "unify",
    wrapMod(`
pub opaque type B = Int
fn id(v: a) -> a = { v }
pub type M(a) = | Pair(a, a)
pub export fn wrap(n: Int) -> Int = {
  let b: B = n
  let r: M(Array(B)) = id(v: Pair([b], [n]))
  n
}
`),
    { ok: true },
  );

  // --- 44. Commit 77 #989 Opus c76 blockers (B22a & B22b) ---
  add(
    "domain/c77-b22a-struct-pair-mixed-dom-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct P(a) { v: a, u: a }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let xs = [P { v: q + 1, u: q + 1 }, P { v: q, u: q + 1 }]
  let ys = [P { v: q + 1, u: q + 1 }, P { v: q + 1, u: q }]
  let p = xs[1]
  if p.v == q { 1 } else { 0 }
}
`),
    { ok: true, minNarrowings: 2 },
  );
  add(
    "domain/c77-b22a-adt-rec-mixed-dom-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub type M(a) = | Rec { v: a, u: a }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let xs = [Rec { v: q + 1, u: q + 1 }, Rec { v: q, u: q + 1 }]
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c77-b22a-adt-tuple-mixed-dom-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub type M(a) = | Pair(a, a)
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let xs = [Pair(q + 1, q + 1), Pair(q, q + 1)]
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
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
    "domain/c77-b22a-partial-subst-struct-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain Q = Int in 0..=10
pub struct C(a, b) { first: a, pair: (a, b) }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(3)
  let xs = [C { first: q + 1, pair: (q + 1, "a") }, C { first: q, pair: (q + 1, "b") }]
  Array.len(xs)
}
`),
    { ok: true },
  );
  add(
    "domain/c77-b22a-partial-subst-adt-rec-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain Q = Int in 0..=10
pub type CR(a, b) = | MkCR { first: a, pair: (a, b) }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(3)
  let xs = [MkCR { first: q + 1, pair: (q + 1, "a") }, MkCR { first: q, pair: (q + 1, "b") }]
  Array.len(xs)
}
`),
    { ok: true },
  );
  add(
    "domain/c77-b22a-partial-subst-adt-tuple-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain Q = Int in 0..=10
pub type CT(a, b) = | MkCT(a, (a, b))
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(3)
  let xs = [MkCT(q + 1, (q + 1, "a")), MkCT(q, (q + 1, "b"))]
  Array.len(xs)
}
`),
    { ok: true },
  );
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
    "domain/c77-1007-partial-subst-array-compound-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct CA(a, b) { first: a, xs: Array((a, b)) }
pub type Mb(x) = | None | Some(x)
pub struct CAdt(a, b) { first: a, m: Mb((a, b)) }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let arr = [(q + q, "a")]
  let _ = CA { first: q, xs: arr }
  let _ = CAdt { first: q, m: Some((q + q, "a")) }
  1
}
`),
    { ok: true, minNarrowings: 2 },
  );
  add(
    "domain/c77-1007-partial-subst-inner-struct-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct Inn(x, y) { x: x, y: y }
pub struct CSt(a, b) { first: a, inner: Inn(a, b) }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let _ = CSt { first: q, inner: Inn { x: q + q, y: "a" } }
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c77-1007-fn-param-contravariant-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
pub struct CF(a, b) { first: a, f: fn((a, Int)) -> b }
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let base = CF { first: q + q, f: fn(p) => 1 }
  let _ = CF { first: q, f: base.f }
  1
}
`),
    { ok: true },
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
    "domain/c77-neon1-scale-mismatch-pipe-blk",
    "domain",
    wrapMod(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub export fn wrap(n: Int) -> Int = {
  let _ = { 1.0000d } |> Usd.from_decimal
  1
}
`),
    { ok: false, code: "ScaleMismatch" },
  );
  add(
    "domain/c77-neon43-scale-mismatch-lit-annot",
    "domain",
    wrapMod(`
pub export fn wrap(n: Int) -> Int = {
  let y: Decimal53(2) = 1.0000d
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
    "domain/c77-neon43-scale-mismatch-id-usd",
    "domain",
    wrapMod(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let y: Usd = id(v: 999.0000d)
  1
}
`),
    { ok: false, code: "ScaleMismatch" },
  );
  add(
    "domain/c77-neon43-non-generic-struct-hint-only-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub struct R { v: Array(D) }
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let y: R = id(v: R { v: [11] })
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c77-neon41-try-catch-hint-only-dom-ok",
    "domain",
    wrapMod(`
pub error Bad = | Bad { msg: Text }
fn boom(x: Int) -> Int fails Bad = { fail Bad { msg: "e" } }
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> D = {
  id(v: try {
    let _ = boom(x: n)?
    11
  } catch { Bad { .. } => 1 })
}
`),
    { ok: true, minNarrowings: 1 },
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
    "domain/c77-neon2-pipe-lambda-id-escapes-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
fn id(x: a) -> a = x
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let g: fn(Int) -> Q = (fn(z: Int) => q + q) |> id
  let r: Q = g(1)
  1
}
`),
    { ok: true, minNarrowings: 2 },
  );
  add(
    "domain/c77-neon2-pipe-lambda-ap-div0-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
fn ap_div0(f: fn(Int) -> a) -> a = {
  let r = f(1)
  let _ = 1 / 0
  r
}
pub export fn wrap(n: Int) -> Int = {
  let q = Q.from_int(n)
  let v: (Q, Int) = (fn(z: Int) => (q + q, 1)) |> ap_div0
  1
}
`),
    { ok: true },
  );
  add(
    "core/c77-neon3-try-map-direct-and-piped-ok",
    "core",
    wrapMod(`
import Core.Array
pub error Bad = | Bad { msg: Text }
fn boom(x: Int) -> Int fails Bad = { fail Bad { msg: "e" } }
pub export fn wrap(n: Int) -> Int fails Bad = {
  let xs = Array.try_map([n], fn(x: Int) => fail Bad { msg: "x" })?
  let ys = [n] |> Array.try_map(fn(x: Int) => boom(x: x)?)?
  Array.len(xs) + Array.len(ys)
}
`),
    { ok: true },
    { oracleCheck: false },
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
    "domain/c78-astra7-pipe-block-if-match-domain-from-ok",
    "domain",
    wrapMod(`
pub domain B = BigInt in -100..=100
pub domain I32 = Int32 in -100..=100
pub domain DB = DecimalBig(2) in -100.00d..=100.00d
pub export fn wrap(n: Int) -> Int = {
  let _ = { 5 } |> B.from_int
  let _ = (if n == 5 { 5 } else { -5 }) |> B.from_int
  let _ = match n { 5 => 5, _ => -5, } |> B.from_int
  let _ = { 5 } |> I32.from_int
  let _ = (if n == 5 { 1.00d } else { -1.00d }) |> DB.from_decimal
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c78-astra8-generic-same-mod-opaque-lit-ok",
    "domain",
    wrapMod(`
pub opaque type X(a) = a
pub export fn wrap(n: Int) -> Int = {
  let x1: X(BigInt) = -5
  let x2: X(Int32) = -5
  let x3: X(DecimalBig(2)) = -1.00d
  let x4: X(BigInt) = 5
  1
}
`),
    { ok: true },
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
    "domain/c78-neon1-ap-discard-d-and-pos-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type Pos = Int invariant self > 3
fn ap(g: fn(Int) -> a, x: a) -> fn(Int) -> a = {
  let y = g(0)
  fn(j: Int) => x
}
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(n)
  let a: fn(Int) -> D = (fn(i: Int) => q + q) |> ap(x: q)
  let b: fn(Int) -> Pos = (fn(i: Int) => 1) |> ap(x: n)
  n
}
`),
    { ok: true },
  );
  add(
    "domain/c78-neon2-hint-only-prior-field-ctors-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub struct Pair(a) { x: a, y: a }
pub type R(a) = | MkR { x: a, y: a }
pub type T(a) = | MkT(a, a)
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(n)
  let p: Pair(D) = id(v: Pair { x: q, y: 11 })
  let r: R(D) = id(v: MkR { x: q, y: 11 })
  let t: T(D) = id(v: MkT(q, 11))
  let pa: Pair(Array(D)) = id(v: Pair { x: [q], y: [11] })
  1
}
`),
    { ok: true, minNarrowings: 4 },
  );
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
    "domain/c78-neon42-opaque-float-lit-ok",
    "domain",
    wrapMod(`
pub opaque type OF = FiniteFloat
pub opaque type OG(a) = a
pub export fn wrap(n: Int) -> Int = {
  let x1: OF = 1.5
  let x2: OF = -1.5
  let x3: OG(FiniteFloat) = 2.5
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
    "domain/c79-opus-gen-concrete-param-hint-only-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn g1(x: (D, Int), y: a) -> Int = x.1
pub export fn wrap(n: Int) -> Int = {
  g1(x: (11, 1 / (n - n)), y: 1)
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c79-opus-mono-concrete-param-oob-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn mono(x: (D, Int)) -> Int = x.1
pub export fn wrap(n: Int) -> Int = {
  mono(x: (11, 1 / (n - n)))
}
`),
    { ok: false, code: "InvalidLiteralBounds" },
  );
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
    "domain/c79-astra5-concrete-adt-tuple-oob-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub type A = | Mk(D)
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let s: A = id(v: Mk(11))
  1
}
`),
    { ok: false, code: "InvalidLiteralBounds" },
  );
  add(
    "domain/c79-astra5-concrete-adt-rec-oob-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub type A = | Mk { x: D }
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let s: A = id(v: Mk { x: 11 })
  1
}
`),
    { ok: false, code: "InvalidLiteralBounds" },
  );
  add(
    "domain/c79-astra6-gen-struct-adt-record-hint-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub struct S(a) { v: a }
pub type AT(a) = | MkT(a)
pub type AR(a) = | MkR { v: a }
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let r1: S({ x: D }) = id(v: S { v: { x: 5 } })
  let r2: AT({ x: D }) = id(v: MkT({ x: 5 }))
  let r3: AR({ x: D }) = id(v: MkR { v: { x: 5 } })
  1
}
`),
    { ok: true, minNarrowings: 3 },
  );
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
  add(
    "domain/c79-astra11-finite-float-cmp-lit-ok",
    "domain",
    wrapMod(`
pub opaque type X(a) = a
pub export fn wrap(n: Int) -> Int = {
  let x: X(FiniteFloat) = 1.25
  let y: FiniteFloat = x
  if y == 1.25 && y > -1.25 { 1 } else { 2 }
}
`),
    { ok: true },
  );

  // --- 52. Commit 79 #1070 Neon C78 blockers (#4.1, #5, #6a, #6b) ---
  add(
    "domain/c79-neon-c78-41-nested-gen-call-hint-only-ok",
    "domain",
    wrapMod(`
pub domain Q = Int in 0..=10
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let y: ((Q, Int), Int) = id(v: (id(v: (11, 1)), 1 / (n - n)))
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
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
    "domain/c80-b4-gen-adt-tup-hint-only-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub type A(a) = | Mk(D, a)
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let z: A(Int) = id(v: Mk(11, n))
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c80-b4-gen-adt-rec-matches-p0a-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub type A(a) = | Mk { d: D, v: a }
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let z: A(Int) = id(v: Mk { d: 11, v: n })
  1
}
`),
    { ok: false, code: "InvalidLiteralBounds" },
  );
  add(
    "domain/c80-b5-1-gen-empty-arr-hint-ok",
    "domain",
    wrapMod(`
fn f(x: a, y: a) -> Int = 7
pub export fn wrap(n: Int) -> Int = f(x: [n], y: [])
`),
    { ok: true },
  );
  add(
    "domain/c80-b5-2-gen-dom-arr-hint-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn f(x: a, y: a) -> Int = 7
pub export fn wrap(n: Int) -> Int = f(x: [D.from_int(n)], y: [5])
`),
    { ok: true },
  );
  add(
    "domain/c80-b5-3-gen-tuple-opaque-pos-reject",
    "domain",
    wrapMod(`
pub opaque type Pos = Int invariant self > 0
fn f(v: (Pos, Int), k: a) -> Int = 7
pub export fn wrap(n: Int) -> Int = f(v: (1, 2), k: n)
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c80-b5-4-gen-tuple-dom-opaque-hint-only-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type Pos = Int invariant self > 0
fn f(v: (D, Pos), k: a) -> Int = 7
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = n
  f(v: (11, p), k: n)
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c80-b6-finite-float-rev-eq-reject",
    "domain",
    wrapMod(`
pub export fn wrap(y: FiniteFloat) -> Bool = 1.25 == y
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c80-b6-finite-float-rev-add-reject",
    "domain",
    wrapMod(`
pub export fn wrap(y: FiniteFloat) -> Bool = 1.25 + y > 0.0
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c80-b6-finite-float-fwd-ops-ok",
    "domain",
    wrapMod(`
pub export fn wrap(y: FiniteFloat) -> Bool = y == 1.25 && y + 1.25 == 2.5 && y / 0.0 > 1.0 && y % 0.0 > 1.0
`),
    { ok: true },
  );
  add(
    "domain/c80-b7-dup-rec-field-reject",
    "domain",
    wrapMod(`
pub export fn wrap() -> Int = {
  let r = { x: 1, x: 2 }
  r.x
}
`),
    { ok: false, code: "DuplicateField" },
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
  add(
    "domain/c80-b7-spread-oob-lit-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let b = { x: D.from_int(n) }
  let c = { ..b, x: 11 }
  1
}
`),
    { ok: false, code: "InvalidLiteralBounds" },
  );
  add(
    "domain/c80-b7-spread-base-hint-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let c: { x: D, y: Int } = { ..{ x: 5, y: n }, y: 2 }
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c80-b7-qual-rec-var-ok",
    "domain",
    wrapMod(`
pub type A = | Mk { x: Int }
pub export fn wrap(n: Int) -> Int = {
  let v = A.Mk { x: n }
  1
}
`),
    { ok: true },
  );

  // --- 54. Commit 80 #1089 Opus C79 blockers (B25a, B25c, B25d, B25e) ---
  add(
    "domain/c80-b25a-map-lambda-ret-domain-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(n)
  let _ = Array.map([n], fn(i: Int) -> D => q + q)
  1
}
`),
    { ok: true, minNarrowings: 2 },
  );
  add(
    "domain/c80-b25a-map-lambda-ret-opaque-ok",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type B = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let _ = Array.map([n], fn(i: Int) -> B => 0 - i)
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c80-b25c-map-ret-ann-dom-lit-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let _ = Array.map([n], fn(i: Int) -> D => 5)
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c80-b25c-map-expected-array-dom-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let y: Array(D) = Array.map([n], fn(i) => 5)
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c80-b25c-pipe-map-expected-array-dom-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let y: Array(D) = [n] |> Array.map(fn(i) => 5)
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c80-b25c-map-expected-array-opaque-ok",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type B = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let y: Array(B) = Array.map([n], fn(i: Int) -> B => i)
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c80-b25c-map-expected-array-i32-ok",
    "domain",
    wrapMod(`
import Core.Array
pub export fn wrap(n: Int) -> Int = {
  let y: Array(Int32) = Array.map([n], fn(i) => 5)
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c80-b25c-map-expected-array-dom-oob-reject",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let y: Array(D) = Array.map([n], fn(i) => 11)
  1
}
`),
    { ok: false, code: "InvalidLiteralBounds" },
  );
  add(
    "domain/c80-b25d-if-unann-dom-lit-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(n)
  let y = if n > 0 { q } else { 5 }
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c80-b25d-if-unann-tup-lit-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(n)
  let y = if n > 0 { (q, 1) } else { (5, 1) }
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c80-b25d-if-unann-arr-lit-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(n)
  let y = if n > 0 { [q] } else { [5] }
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c80-b25d-match-unann-dom-tup-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(n)
  let y = match n {
    0 => q,
    _ => 5,
  }
  let z = match n {
    0 => (q, 1),
    _ => (5, 1),
  }
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c80-b25d-if-unann-opaque-lit-reject",
    "domain",
    wrapMod(`
pub opaque type Pos = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = n
  let y = if n > 0 { p } else { 5 }
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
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
  add(
    "domain/c80-b25d-match-unann-opaque-lit-reject",
    "domain",
    wrapMod(`
pub opaque type Pos = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = n
  let y = match n {
    0 => p,
    _ => 5,
  }
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c80-b25e-gen-hof-lambda-ret-dom-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn um1(x: a, g: fn(a) -> b) -> b = g(x)
pub export fn wrap(n: Int) -> Int = {
  let y: D = um1(x: n, g: fn(i) => 5)
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c80-b25e-gen-hof-lambda-ret-dom-oob-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn um1(x: a, g: fn(a) -> b) -> b = g(x)
pub export fn wrap(n: Int) -> Int = {
  let y: D = um1(x: n, g: fn(i) => 11)
  1
}
`),
    { ok: false, code: "InvalidLiteralBounds" },
  );
  add(
    "domain/c80-b25e-gen-hof-lambda-ret-dom-narrow-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn um1(x: a, g: fn(a) -> b) -> b = g(x)
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(n)
  let y: D = um1(x: n, g: fn(i) => q + q)
  1
}
`),
    { ok: true, minNarrowings: 2 },
  );

  // --- 55. Commit 80 #1097 Neon C79-7/C79-8 audit ---
  add(
    "domain/c80-c79-7-mixop-rec-box-fn-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub opaque type Pos = Int invariant self > 0
pub struct Box(a) { v: a }
fn id(v: a) -> a = v
fn mixop(x: a, y: (Pos, D)) -> Int = 1
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = n
  let r: { a: (Pos, D) } = id(v: { a: (p, 11) })
  let b: Box((Pos, D)) = id(v: Box { v: (p, 11) })
  mixop(x: 1, y: (p, 11))
}
`),
    { ok: true, minNarrowings: 3 },
  );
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
    "domain/c80-rev-rec-list-dom-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub type List(a) = | Nil | Cons(a, List(a))
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(n)
  let xs: List(D) = id(v: Cons(q + q, Nil))
  1
}
`),
    { ok: true, minNarrowings: 2 },
  );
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
  add(
    "domain/c80-rev-sink-list-cov-reject",
    "domain",
    wrapMod(`
pub type SinkList(a) = | SNil | SCons(fn(a) -> Int, SinkList(a))
pub export fn wrap(s: SinkList(Never)) -> Int = {
  let bad: SinkList(Int) = s
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 57. Commit 81 #1112 Astra C80 blockers (C80-4..C80-8) ---
  add(
    "domain/c81-c80-4-qual-gen-adt-oob-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub type A(a) = | Mk(D, a)
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let z: A(Int) = id(v: A.Mk(11, n))
  1
}
`),
    { ok: false, code: "InvalidLiteralBounds" },
  );
  add(
    "domain/c81-c80-5-pos-spread-under-id-reject",
    "domain",
    wrapMod(`
pub opaque type Pos = Int invariant self > 0
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let z: { x: Pos, y: Int } = id(v: { ..{ x: 1, y: n }, y: 2 })
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c81-c80-5-dom-spread-under-id-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let z: { x: D, y: Int } = id(v: { ..{ x: 5, y: n }, y: 2 })
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c81-c80-6-um1-under-id-lam-param-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
fn um1(x: a, g: fn(a) -> b) -> b = g(x)
pub export fn wrap(n: Int) -> Int = {
  let z: D = id(v: um1(x: n, g: fn(i) => D.from_int(i)))
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c81-c80-7-spread-override-ty-reject",
    "domain",
    wrapMod(`
pub export fn wrap(n: Int) -> Int = {
  let r = { ..{ x: n }, x: true }
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c81-c80-7-spread-override-dom-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let r = { ..{ x: D.from_int(n) }, x: n }
  1
}
`),
    { ok: false, code: "DomainMismatch" },
  );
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
  add(
    "domain/c81-c80-7-err-qual-ok",
    "domain",
    wrapMod(`
pub error E = | Bad { x: Int }
pub export fn wrap(n: Int) -> Int = {
  let e = E.Bad { x: n }
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c81-c80-7-gen-qual-rec-var-dom-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub type A(a) = | Mk { x: a }
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let z: A(D) = id(v: A.Mk { x: 5 })
  1
}
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "domain/c81-c80-7-ambig-rec-var-unann-reject",
    "domain",
    wrapMod(`
pub type A = | Mk { x: Int }
pub type B = | Mk { x: Int }
pub export fn wrap(n: Int) -> Int = {
  let v = Mk { x: n }
  1
}
`),
    { ok: false, code: "AmbiguousConstructor" },
  );
  add(
    "domain/c81-c80-7-ambig-rec-var-ann-ok",
    "domain",
    wrapMod(`
pub type A = | Mk { x: Int }
pub type B = | Mk { x: Int }
pub export fn wrap(n: Int) -> Int = {
  let v: B = Mk { x: n }
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c81-c80-8-map-under-id-oob-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let xs: Array(D) = id(v: Array.map([n], fn(i) => 11))
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c81-c80-8-pipe-map-under-id-oob-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let xs: Array(D) = id(v: [n] |> Array.map(fn(i) => 11))
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );

  // --- 58. Commit 81 #1113 Opus C80 blockers (R1/S1, R2/S3, R3, bonuses) ---
  add(
    "domain/c81-opus-r1-if-fold-narrow-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(n)
  let y = if n > 9 { q } else { Array.fold([n], init: q, step: fn(acc, i) => acc + acc) }
  1
}
`),
    { ok: true, minNarrowings: 2 },
  );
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
  add(
    "domain/c81-opus-r2-nested-if-opaque-reject",
    "domain",
    wrapMod(`
pub opaque type B = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let bb: B = 1
  let y = if n > 9 { bb } else { if n > 0 { 0 - n } else { bb } }
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c81-opus-s3-arr-if-opaque-reject",
    "domain",
    wrapMod(`
pub opaque type B = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let bb: B = 1
  let y = [bb, if n > 0 { 0 - n } else { bb }]
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c81-opus-r2-nested-match-opaque-reject",
    "domain",
    wrapMod(`
pub opaque type B = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let bb: B = 1
  let y = if n > 9 { bb } else { match n { 0 => 0 - n, _ => bb } }
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c81-opus-r3-if-um1-q-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn um1(x: a, g: fn(a) -> b) -> b = g(x)
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(n)
  let y = if n > 0 { q } else { um1(x: n, g: fn(i) => q) }
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c81-opus-r3-id-um1-q-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
fn um1(x: a, g: fn(a) -> b) -> b = g(x)
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(n)
  let y: D = id(v: um1(x: n, g: fn(i) => q))
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c81-opus-bonus-map-opaque-lit-ok",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type B = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let y: Array(B) = Array.map([n], fn(i) => 1)
  let z: Array(B) = [n] |> Array.map(fn(i) => 1)
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c81-opus-bonus-array-get-dom-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let y: D = Array.get([5], 0)
  let z: D = Array.get(Array.map([n], fn(i: Int) => 5), 0)
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c81-opus-bonus-array-get-opaque-reject",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type B = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let y: B = Array.get([n], 0)
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 59. Commit 81 #1123 Neon C80-5 & C80-4 MapPos ---
  add(
    "domain/c81-neon-c80-5-builder-gen-region-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
fn helper(v: (D, Int), b: ArrayBuilder(a)) -> Int = v.1
pub export fn wrap(n: Int) -> Int = {
  let arr: Array(Int) = Array.build(fn(b) => {
    b.push(1)
    let _ = helper(v: (11, 1 / (n - n)), b: b)
  })
  Array.len(arr)
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c81-neon-c80-4-map-pos-sub-ok",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let y: Array(Pos) = Array.map([n], fn(i) => 0 - i)
  Array.len(y)
}
`),
    { ok: true },
  );

  // --- 60. Commit 82 #1135 Opus C81 blockers (T1, T4, T5) ---
  add(
    "domain/c82-t1-builder-gen-pu-reject",
    "domain",
    wrapMod(`
import Core.Array
fn pu(b: ArrayBuilder(a), v: a) -> () = ArrayBuilder.push(b, v)
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    ArrayBuilder.push(b, n)
    pu(b: b, v: "s")
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c82-t1-builder-nongen-pt-reject",
    "domain",
    wrapMod(`
import Core.Array
fn pt(b: ArrayBuilder(Text)) -> () = ArrayBuilder.push(b, "s")
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    ArrayBuilder.push(b, n)
    pt(b: b)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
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
    "domain/c82-t1-builder-gen-pipe-pu-reject",
    "domain",
    wrapMod(`
import Core.Array
fn pu(b: ArrayBuilder(a), v: a) -> () = ArrayBuilder.push(b, v)
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    ArrayBuilder.push(b, n)
    b |> pu(v: "s")
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c82-t1-builder-gen-dom-oob-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
fn pu(b: ArrayBuilder(a), v: a) -> () = ArrayBuilder.push(b, v)
pub export fn wrap(n: Int) -> Int = {
  let arr: Array(D) = Array.build(fn(b) => {
    let q = D.from_int(n)
    ArrayBuilder.push(b, q)
    pu(b: b, v: 99)
  })
  Array.len(arr)
}
`),
    { ok: true, minNarrowings: 2 },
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
  add(
    "domain/c82-t5-direct-qual-rec-var-dom-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub type A(a) = | Mk { x: a, y: Int }
pub export fn wrap(n: Int) -> Int = {
  let z: A(D) = A.Mk { x: 5, y: 1 }
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c82-t5-id-qual-rec-var-dom-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub type A(a) = | Mk { x: a, y: Int }
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let z: A(D) = id(v: A.Mk { x: 5, y: 1 })
  1
}
`),
    { ok: false, code: "DomainMismatch" },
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
    "domain/c82-c81-6-fold-id-5-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let z: D = id(v: Array.fold([n], init: 5, step: fn(acc, i) => acc))
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c82-c81-6-fold-if-5-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(n)
  let z = if n > 0 { q } else { Array.fold([n], init: 5, step: fn(acc, i) => acc) }
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c82-c81-6-fold-arr-empty-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let z: Array(D) = id(v: Array.fold([n], init: [], step: fn(acc, i) => acc))
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c82-c81-7-array-get-pos-ok",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = 1
  let z: Pos = Array.get([p], 0)
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c82-c81-7-array-get-dom-11-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int = {
  let z: D = Array.get([11], 0)
  1
}
`),
    { ok: true, minNarrowings: 1 },
  );
  add(
    "domain/c82-c81-8-um1-id-5-and-11-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
fn um1(x: a, g: fn(a) -> b) -> b = g(x)
pub export fn wrap(n: Int) -> Int = {
  let z1: D = id(v: um1(x: n, g: fn(i) => 5))
  let z2: D = id(v: um1(x: n, g: fn(i) => 11))
  1
}
`),
    { ok: true, minNarrowings: 2 },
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
    "domain/c82-c81-11-two-err-unann-reject",
    "domain",
    wrapMod(`
pub error E = | Bad { x: Int }
pub error F = | Bad { x: Int }
pub export fn wrap(n: Int) -> Int = {
  let z = Bad { x: n }
  1
}
`),
    { ok: false, code: "AmbiguousConstructor" },
  );
  add(
    "domain/c82-c81-11-two-err-ann-ok",
    "domain",
    wrapMod(`
pub error E = | Bad { x: Int }
pub error F = | Bad { x: Int }
pub export fn wrap(n: Int) -> Int = {
  let z: F = Bad { x: n }
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c82-c81-11-err-adt-unann-reject",
    "domain",
    wrapMod(`
pub error E = | Bad { x: Int }
pub type A = | Bad { x: Int }
pub export fn wrap(n: Int) -> Int = {
  let z = Bad { x: n }
  1
}
`),
    { ok: false, code: "AmbiguousConstructor" },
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
  add(
    "domain/c82-neon-c81-7-qual-wrap-id-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub type Wrap(a) = | W(a)
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let y: Wrap(RC) = id(v: Wrap.W(RC { v: (11, 1 / (n - n)) }))
  1
}
`),
    { ok: false, code: "InvalidLiteralBounds" },
  );
  add(
    "domain/c82-neon-c81-7-qual-wrap-direct-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub type Wrap(a) = | W(a)
pub export fn wrap(n: Int) -> Int = {
  let y: Wrap(D) = Wrap.W(5)
  1
}
`),
    { ok: true },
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
    "domain/c82-rev-shared-tup-ctor-dom-trap-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub type A = | Mk(Int)
pub type B = | Mk(D)
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(n)
  let z: B = Mk(q + q)
  match z {
    Mk(x) => if x > 0 { 6 } else { 1 },
  }
}
`),
    { ok: true, minNarrowings: 2 },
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
  add(
    "domain/c82-rev-shared-err-tup-ann-ok",
    "domain",
    wrapMod(`
pub error E = | Bad(Int)
pub error F = | Bad(Int)
pub export fn wrap(n: Int) -> Int = {
  let z: F = Bad(n)
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c82-rev-shared-err-tup-unann-reject",
    "domain",
    wrapMod(`
pub error E = | Bad(Int)
pub error F = | Bad(Int)
pub export fn wrap(n: Int) -> Int = {
  let z = Bad(n)
  1
}
`),
    { ok: false, code: "AmbiguousConstructor" },
  );

  // --- 63. Commit 83 #1161 Opus U1 ArrayBuilder region preservation ---
  add(
    "domain/c83-u1-builder-if-pt-reject",
    "domain",
    wrapMod(`
import Core.Array
fn pt(b: ArrayBuilder(Text)) -> () = ArrayBuilder.push(b, "s")
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    ArrayBuilder.push(b, n)
    pt(b: if n > 0 { b } else { b })
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c83-u1-builder-match-pt-reject",
    "domain",
    wrapMod(`
import Core.Array
fn pt(b: ArrayBuilder(Text)) -> () = ArrayBuilder.push(b, "s")
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    ArrayBuilder.push(b, n)
    pt(b: match n {
      0 => b,
      _ => b,
    })
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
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
  add(
    "domain/c83-u1-builder-ret-push-mismatch-reject",
    "domain",
    wrapMod(`
import Core.Array
fn ret(b: ArrayBuilder(a)) -> ArrayBuilder(a) = b
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    let c = ret(b: b)
    ArrayBuilder.push(c, "s")
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // --- 64. Commit 83 #1180 Astra/Neon C82 typechecker blockers ---
  add(
    "domain/c83-c82-1-builder-deferred-push-reject",
    "domain",
    wrapMod(`
import Core.Array
fn pu(b: ArrayBuilder(a), v: a) -> () = ArrayBuilder.push(b, v)
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    pu(b: b, v: {
      ArrayBuilder.push(b, n)
      true
    })
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c83-c82-1-builder-tup-wrapper-reject",
    "domain",
    wrapMod(`
import Core.Array
fn pu_tup(p: (ArrayBuilder(Text), Int)) -> () = ArrayBuilder.push(p.0, "s")
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    pu_tup(p: (b, 1))
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c83-c82-1-builder-struct-wrapper-reject",
    "domain",
    wrapMod(`
import Core.Array
pub struct H(a) { b: ArrayBuilder(a) }
fn pu_h(h: H(Text)) -> () = ArrayBuilder.push(h.b, "s")
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    pu_h(h: H { b: b })
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c83-c82-1-builder-struct-local-reject",
    "domain",
    wrapMod(`
import Core.Array
pub struct H(a) { b: ArrayBuilder(a) }
fn pu_h(h: H(Text)) -> () = ArrayBuilder.push(h.b, "s")
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    let h = H { b: b }
    pu_h(h: h)
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c83-c82-5-wrapr-qual-id-oob-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub type WrapR(a) = | WR { val: a }
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let y: WrapR(RC) = id(v: WrapR.WR { val: RC { v: (11, 1 / (n - n)) } })
  1
}
`),
    { ok: false, code: "InvalidLiteralBounds" },
  );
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
    "domain/c83-c82-10-qual-err-owner-ok",
    "domain",
    wrapMod(`
pub error E = | Bad(Int)
pub error F = | Bad(Int)
pub export fn wrap(n: Int) -> Int = {
  let z: F = F.Bad(n)
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c83-c82-11-unit-shared-unann-reject",
    "domain",
    wrapMod(`
pub type A = | Mk
pub type B = | Mk
pub export fn wrap() -> Int = {
  let z = Mk
  1
}
`),
    { ok: false, code: "AmbiguousConstructor" },
  );
  add(
    "domain/c83-c82-11-unit-shared-ann-ok",
    "domain",
    wrapMod(`
pub type A = | Mk
pub type B = | Mk
pub export fn wrap() -> Int = {
  let z: B = Mk
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c83-c82-2-b08-err-union-catch-ok",
    "domain",
    wrapMod(`
pub error E = | Bad(Int)
pub error F = | Bad(Int)
fn boom(n: Int) -> Int fails { E, F } = if n > 0 { fail F.Bad(n) } else { fail E.Bad(n) }
pub export fn wrap(n: Int) -> Int = {
  try {
    boom(n: n)?
  } catch {
    E.Bad(x) => 100 + x,
    F.Bad(x) => 200 + x,
  }
}
`),
    { ok: true },
  );
  add(
    "domain/c83-c82-12-array-get-tup-text-ok",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = 1
  let z: (Pos, Text) = Array.get([(p, "a")], 0)
  1
}
`),
    { ok: true },
  );
  add(
    "domain/c83-c82-12-array-get-tup-dom-reject",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub opaque type Pos = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = 1
  let z: (Pos, D) = Array.get([(p, n)], 0)
  1
}
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "domain/c83-c82-12-array-get-pos-to-int-reject",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = 1
  let z: Int = Array.get([p], 0)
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
    "domain/c83-c82-13-map-id-if-int-ok",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = 1
  let z: Array(Int) = id(v: Array.map([n], fn(i) => if i > 0 { p } else { 1 }))
  let z2: Array(Int) = id(v: [n] |> Array.map(fn(i) => if i > 0 { p } else { 1 }))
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
    "domain/c83-pipe-builder-push-reject",
    "domain",
    wrapMod(`
import Core.Array
pub export fn wrap(n: Int) -> Int = {
  let arr: Array(Int) = Array.build(fn(b) => {
    b |> ArrayBuilder.push("bad")
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c83-rev-builder-ret-struct-reject",
    "domain",
    wrapMod(`
import Core.Array
pub struct H(a) { b: ArrayBuilder(a) }
fn rh(b: ArrayBuilder(a)) -> H(a) = H { b: b }
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    let h = rh(b: b)
    ArrayBuilder.push(h.b, "s")
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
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
  add(
    "domain/c83-rev-text-cmp-missing-label-reject",
    "domain",
    wrapMod(`
import Core.Text
pub export fn wrap() -> Int = Text.compare_scalar("a", "b")
`),
    { ok: false, code: "MissingArgumentLabel" },
  );
  add(
    "domain/c83-rev-f64-cmp-pipe-missing-label-reject",
    "domain",
    wrapMod(`
import Core.Float64
pub export fn wrap() -> Int = 1.0 |> Float64.total_cmp(2.0)
`),
    { ok: false, code: "MissingArgumentLabel" },
  );

  // --- 65. Commit 84 #1201 Neon XHigh C83 blockers ---
  add(
    "domain/c84-c83-1-adt-tuple-wrap-direct-reject",
    "domain",
    wrapMod(`
import Core.Array
pub type H(a) = | Mk(ArrayBuilder(a))
fn pu_g(h: H(a), v: a) -> () = match h { Mk(b) => ArrayBuilder.push(b, v) }
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    pu_g(h: Mk(b), v: "s")
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c84-c83-1-adt-tuple-wrap-local-reject",
    "domain",
    wrapMod(`
import Core.Array
pub type H(a) = | Mk(ArrayBuilder(a))
fn pu_h(h: H(Text)) -> () = match h { Mk(b) => ArrayBuilder.push(b, "s") }
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    let h = Mk(b)
    pu_h(h: h)
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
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
    "domain/c84-c83-1-struct-2lvl-mono-reject",
    "domain",
    wrapMod(`
import Core.Array
pub struct H(a) { b: ArrayBuilder(a) }
pub struct G(a) { h: H(a) }
fn pu_g(g: G(Text)) -> () = ArrayBuilder.push(g.h.b, "s")
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    let g = G { h: H { b: b } }
    pu_g(g: g)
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
  add(
    "domain/c84-c83-6-errset-nullary-ok",
    "domain",
    wrapMod(`
pub type A = | Boom
pub error E = | Boom
pub error F = | Other
pub export fn wrap() -> Int fails { E, F } = {
  fail Boom
}
`),
    { ok: true },
  );

  // --- 66. Commit 84 #1213 Opus V1-V6 + Astra C83-2/3/8/9/10/11/12 ---
  add(
    "domain/c84-v1-let-alias-reject",
    "domain",
    wrapMod(`
import Core.Array
pub struct H(a) { b: ArrayBuilder(a) }
pub export fn wrap(n: Int) -> Int = {
  let arr = Array.build(fn(b) => {
    let tmp = H { b: b }
    let w: H(Bool) = tmp
    ArrayBuilder.push(w.b, true)
    ArrayBuilder.push(b, n)
  })
  Array.len(arr)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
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
    "domain/c84-c83-12-rec-spread-chg-ok",
    "domain",
    wrapMod(`
fn reset(r: { x: Bool }) -> { x: Int } = { { ..r, x: 1 } }
pub export fn wrap() -> Int = 1
`),
    { ok: true },
  );
  add(
    "domain/c84-v6-boom-plus-fail-ok",
    "domain",
    wrapMod(`
pub error A = | A
fn boom() -> Int fails A = fail A
pub export fn wrap() -> Int fails A = boom()? + { fail A }
`),
    { ok: true },
  );
  add(
    "domain/c84-v6-neg-boom-ok",
    "domain",
    wrapMod(`
pub error A = | A
fn boom() -> Int fails A = fail A
pub export fn wrap() -> Int fails A = - { boom()? }
`),
    { ok: true },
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
    "domain/c84-v6-catch-bad-unambig-ok",
    "domain",
    wrapMod(`
pub error E = | Bad(Int)
pub error F = | Bad(Int)
fn boom(n: Int) -> Int fails F = fail F.Bad(n)
pub export fn wrap(n: Int) -> Int = { try { boom(n: n)? } catch { Bad(x) => x, } }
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
  add(
    "domain/c84-c83-9-map-tup-match-pos-ok",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = 1
  let z1: Array((Int, Int)) = id(v: Array.map([n], fn(i) => (p, i)))
  let z2: Array(Int) = id(v: Array.map([n], fn(i) => match i { 0 => 1, _ => p, }))
  Array.len(z1) + Array.len(z2)
}
`),
    { ok: true },
  );

  // --- 67. Commit 84 #1228 Monster Audit Bug C, E, F ---
  add(
    "domain/c84-rev-e-id-match-pos-int-reject",
    "domain",
    wrapMod(`
pub opaque type Pos = Int invariant self > 0
fn id(v: a) -> a = v
pub export fn wrap(n: Int) -> Int = {
  let p: Pos = 1
  let _z: Int = id(v: match n { 0 => 1, 1 => 2, _ => p, })
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c84-rev-e-id-tup-pos-int-reject",
    "domain",
    wrapMod(`
pub opaque type Pos = Int invariant self > 0
fn id(v: a) -> a = v
pub export fn wrap() -> Int = {
  let p: Pos = 1
  let _z: (Int, Int) = id(v: (p, 1))
  1
}
`),
    { ok: false, code: "TypeMismatch" },
  );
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
    "domain/c84-rev-f-424242-arr-push-val-ok",
    "domain",
    wrapMod(`
import Core.Array
pub export fn wrap() -> Int = {
  let _xs = Array.push
  1
}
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
    "domain/c85-b6-map-arr-len-ok",
    "domain",
    wrapMod(`
import Core.Array
pub export fn wrap(n: Int) -> Int = {
  let xs = Array.map([[1, 2], [n]], Array.len)
  let g: fn(Array(Int)) -> Int = Array.len
  Array.len(xs) + g([1, 2])
}
`),
    { ok: true },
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
    "domain/c85-b6-let-map-bad-arg-reject",
    "domain",
    wrapMod(`
import Core.Array
pub export fn wrap() -> Array(Text) = {
  let g = Array.map
  g([1], fn(x: Text) => x)
}
`),
    { ok: false, code: "TypeMismatch" },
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
  add(
    "domain/c85-b6-let-all-bad-reject",
    "domain",
    wrapMod(`
import Core.Array
pub export fn wrap() -> Bool = {
  let g = Array.all
  g([1], fn(x: Text) => true)
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  // --- 69. Commit 85 #1248 Opus 5.6 High & Astra 6.3 XHigh ---
  add(
    "region/c85-opus-b1-mkf-closure-reject",
    "region",
    wrapMod(`
import Core.Array
import Core.ArrayBuilder
pub fn mkf(b: ArrayBuilder(a)) -> fn(a) -> () = { fn(x) => ArrayBuilder.push(b, x) }
pub export fn wrap() -> Array(Int) = {
  Array.build(fn(b) => {
    let tmp = mkf(b: b)
    let w: fn(Text) -> () = tmp
    w("boo")
    ArrayBuilder.push(b, 1)
    ()
  })
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "region/c85-opus-b1-ret-builder-reject",
    "region",
    wrapMod(`
import Core.Array
import Core.ArrayBuilder
pub export fn wrap() -> Array(Int) = {
  Array.build(fn(b) => {
    let tmp = fn() => b
    let w: fn() -> ArrayBuilder(Text) = tmp
    ArrayBuilder.push(b, 1)
    ()
  })
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c85-astra4-op-rec-map-ok",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
pub fn id(v: a) -> a = { v }
pub export fn wrap(n: Int, p: Pos) -> Array({ x: Int }) = {
  id(v: Array.map([n], fn(i) => if n > 0 { { x: p } } else { { x: 0 - n } }))
}
`),
    { ok: true },
  );
  add(
    "domain/c85-astra4-dmul-id-reject",
    "domain",
    wrapMod(`
import Core.Decimal
pub domain D = Int in 0..=10
pub fn id(v: a) -> a = { v }
pub export fn wrap(q: D) -> Int = {
  let _x = Decimal.mul_int(1.00d, id(v: q))
  0
}
`),
    { ok: false, code: "DomainMismatch" },
  );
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
    "region/c85-astra4-ab-ann-mismatch-reject",
    "region",
    wrapMod(`
import Core.Array
import Core.ArrayBuilder
pub export fn wrap() -> Array(Int) = {
  Array.build(fn(b: ArrayBuilder(Int)) => ArrayBuilder.push(b, true))
}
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
    "region/c86-neon-c4-oneb-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub opaque type OneB = ArrayBuilder(Int)
pub export fn wrap() -> Array(OneB) = {
  Array.build(fn(outer) => {
    let _ys = Array.build(fn(inner) => {
      let t: OneB = inner
      outer.push(t)
    })
    ()
  })
}
`),
    { ok: false, code: "TypeMismatch" },
  );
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
  add(
    "domain/c86-neon-c5-arr-push-d-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(q: D) -> Array(D) = {
  let fp: fn(Array(D), D) -> Array(D) = Array.push
  fp([q], q + q)
}
`),
    { ok: true },
  );
  add(
    "core/c86-neon-c5-core-arr-len-ok",
    "core",
    wrapMod(`
import Core.Array
pub export fn wrap() -> Int = {
  let fl: fn(Array(Int)) -> Int = Core.Array.len
  fl([1, 2])
}
`),
    { ok: true },
  );
  add(
    "core/c86-neon-c5-arr-map-tup-ok",
    "core",
    wrapMod(`
import Core.Array
pub export fn wrap() -> Array((Int, Int)) = {
  let fm: fn(Array((Int, Int)), fn((Int, Int)) -> (Int, Int)) -> Array((Int, Int)) = Array.map
  fm([(1, 2)], fn(p) => p)
}
`),
    { ok: true },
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
    "region/c86-astra-err-tup-leak-reject",
    "region",
    wrapMod(`
import Core.Array
import Core.ArrayBuilder
pub error E = | Leak(ArrayBuilder(E))
pub export fn wrap() -> Array(E) = {
  Array.build(fn(b) => { ArrayBuilder.push(b, Leak(b)) })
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
    "region/c86-astra-b-let-put-bad-reject",
    "region",
    wrapMod(`
import Core.Array
pub export fn wrap() -> Array(Int) = {
  Array.build(fn(b) => {
    let put = b.push
    put("s")
    b.push(1)
  })
}
`),
    { ok: false, code: "TypeMismatch" },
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
    "core/c86-astra-pipe-map-len-ok",
    "core",
    wrapMod(`
import Core.Array
pub export fn wrap(n: Int) -> Array(Int) = { [[n]] |> Array.map(Array.len) }
`),
    { ok: true },
  );
  add(
    "core/c86-astra-let-contains-ok",
    "core",
    wrapMod(`
import Core.Array
pub export fn wrap(n: Int) -> Bool = {
  let c: fn(Array(Int), Int) -> Bool = Array.contains
  c([n], n)
}
`),
    { ok: true },
  );
  add(
    "domain/c86-astra-dmul-arr-get-reject",
    "domain",
    wrapMod(`
import Core.Array
import Core.Decimal
pub domain D = Int in 0..=10
pub export fn wrap(q: D) -> Int = {
  let _x = Decimal.mul_int(1.00d, Array.get([q], 0))
  0
}
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "domain/c86-astra-dmul-pipe-id-reject",
    "domain",
    wrapMod(`
import Core.Decimal
pub domain D = Int in 0..=10
pub fn id(v: a) -> a = { v }
pub export fn wrap(q: D) -> Int = {
  let _x = 1.00d |> Decimal.mul_int(id(v: q))
  0
}
`),
    { ok: false, code: "DomainMismatch" },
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
  add(
    "domain/c86-astra-mix-op-dom-map-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub opaque type Pos = Int invariant self > 0
pub fn id(v: a) -> a = { v }
pub export fn wrap(n: Int, p: Pos, q: D) -> Array({ x: Int, d: D }) = {
  id(v: Array.map([n], fn(i) => { x: p, d: q }))
}
`),
    { ok: true },
  );
  add(
    "domain/c86-opus-r2-pipe-fold-match-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int, q: D) -> Int = {
  let r = { a: q, b: 1 }
  let _y = match n { 0 => r, _ => [1] |> Array.fold(init: { ..r, a: q + q }, step: fn(ac, x) => r), }
  6
}
`),
    { ok: true },
  );
  // --- 72. Commit 87 #1303 Neon XHigh D1-D6 ---
  add(
    "region/c87-neon-d2-opaque-wrapf-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub struct WrapF { f: fn(Int) -> () }
pub opaque type OF = WrapF
pub export fn wrap() -> Array(OF) = {
  Array.build(fn(outer) => {
    let _ys = Array.build(fn(inner) => {
      let w: OF = WrapF { f: fn(x) => inner.push(x) }
      outer.push(w)
    })
    ()
  })
}
`),
    { ok: false, code: "TypeMismatch" },
  );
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
    "domain/c87-neon-d5-dmul-if-domain-reject",
    "domain",
    wrapMod(`
import Core.Decimal
pub domain D = Int in 0..=10
pub export fn wrap(n: Int, q: D) -> Int = {
  let _r = Decimal.mul_int(1.00d, if n > 0 { q } else { q })
  0
}
`),
    { ok: false, code: "DomainMismatch" },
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
    "region/c88-e1-exploita1-if-adt-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub type E = | F(fn(Int) -> ()) | V(Int)
pub export fn wrap(n: Int) -> () = {
  let _xs = Array.build(fn(outer) => {
    let _ys = Array.build(fn(inner) => {
      let e = if n > 0 { E.F(fn(x) => inner.push(x)) } else { E.V(1) }
      outer.push(e)
    })
    ()
  })
  ()
}
`),
    { ok: false, code: "TypeMismatch" },
  );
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
    "region/c88-e2-ot-local-ok",
    "region",
    wrapMod(`
import Core.Array
pub struct WrapF { f: fn(Int) -> () }
pub opaque type OT = (WrapF, Int)
pub export fn wrap() -> Int = {
  let _xs = Array.build(fn(inner) => {
    let w: OT = (WrapF { f: fn(x) => inner.push(x) }, 1)
    let _ = w
    ()
  })
  0
}
`),
    { ok: true },
  );
  add(
    "region/c88-e2-ot-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub struct WrapF { f: fn(Int) -> () }
pub opaque type OT = (WrapF, Int)
pub export fn wrap() -> () = {
  let _xs = Array.build(fn(outer) => {
    let _ys = Array.build(fn(inner) => {
      let w: OT = (WrapF { f: fn(x) => inner.push(x) }, 1)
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
    "region/c88-e2-orec-local-ok",
    "region",
    wrapMod(`
import Core.Array
pub struct WrapF { f: fn(Int) -> () }
pub opaque type ORec = { w: WrapF }
pub export fn wrap() -> Int = {
  let _xs = Array.build(fn(inner) => {
    let w: ORec = { w: WrapF { f: fn(x) => inner.push(x) } }
    let _ = w
    ()
  })
  0
}
`),
    { ok: true },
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
    "region/c88-e2-c1p-pure-f2-ok",
    "region",
    wrapMod(`
import Core.Array
pub struct WrapF { f: fn(Int) -> () }
pub opaque type OF = WrapF
pub export fn wrap() -> () = {
  let _xs = Array.build(fn(outer) => {
    let _ys = Array.build(fn(inner) => {
      let w: OF = WrapF { f: fn(x) => inner.push(x) }
      let _ = w
      ()
    })
    let f2: OF = WrapF { f: fn(_x) => () }
    outer.push(f2)
  })
  ()
}
`),
    { ok: true },
  );
  add(
    "region/c88-opus1-annotated-if-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub type AB = | HB(ArrayBuilder(Int)) | NB
pub export fn wrap(n: Int) -> () = {
  let _xs = Array.build(fn(outer) => {
    let _ys = Array.build(fn(inner) => {
      let w: AB = if n > 0 { AB.HB(inner) } else { AB.NB }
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
    "region/c88-opus1-annotated-if-reversed-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub type AB = | HB(ArrayBuilder(Int)) | NB
pub export fn wrap(n: Int) -> () = {
  let _xs = Array.build(fn(outer) => {
    let _ys = Array.build(fn(inner) => {
      let w: AB = if n > 0 { AB.NB } else { AB.HB(inner) }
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
    "domain/c88-e3a-pipe-decbig-mul-div-ok",
    "domain",
    wrapMod(`
import Core.Decimal
pub export fn wrap(a: DecimalBig(2), b: DecimalBig(2), n: BigInt) -> DecimalBig(2) = {
  let p = a |> Decimal.mul(b, to: 2, round: HalfEven)
  let q = p |> Decimal.div(divisor: b, to: 2, round: HalfEven)
  q |> Decimal.mul_int(n)
}
`),
    { ok: true },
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
    "domain/c88-e3b-dmul-try-domain-reject",
    "domain",
    wrapMod(`
import Core.Decimal
domain Qty = Int in 1..=10
error E = | Bad
fn g(q: Qty) -> Qty fails { E } = q
pub export fn wrap(a: Decimal53(2), q: Qty) -> Decimal53(2) fails { E } =
  Decimal.mul_int(a, try g(q: q) catch { E.Bad => q })
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "domain/c88-e3b-pipe-dmul-try-domain-reject",
    "domain",
    wrapMod(`
import Core.Decimal
domain Qty = Int in 1..=10
error E = | Bad
fn g(q: Qty) -> Qty fails { E } = q
pub export fn wrap(a: Decimal53(2), q: Qty) -> Decimal53(2) fails { E } =
  a |> Decimal.mul_int(try g(q: q) catch { E.Bad => q })
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "domain/c88-e4-map-nested-call-rec-reject",
    "domain",
    wrapMod(`
import Core.Array
domain Pos = Int in 1..=10
fn id(v: { x: Int }) -> { x: Int } = v
pub export fn wrap(p: Pos) -> Array({ x: Int }) =
  Array.map([1], fn(_i) => id(v: { x: p }))
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "domain/c88-e4-map-nested-eq-rec-reject",
    "domain",
    wrapMod(`
import Core.Array
domain Pos = Int in 1..=10
pub export fn wrap(p: Pos) -> Array(Bool) =
  Array.map([1], fn(_i) => ({ x: 1 }) == ({ x: p }))
`),
    { ok: false, code: "TypeMismatch" },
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
    "domain/c88-e4-id-map-direct-rec-ok",
    "domain",
    wrapMod(`
import Core.Array
domain Pos = Int in 1..=10
fn id(v: Array({ x: Int, d: Pos })) -> Array({ x: Int, d: Pos }) = v
pub export fn wrap(n: Int, p: Int, q: Pos) -> Array({ x: Int, d: Pos }) =
  id(v: Array.map([n], fn(_i) => { x: p, d: q }))
`),
    { ok: true },
  );
  add(
    "type/c88-e5-contains-fc-opaque-elem-reject",
    "type",
    wrapMod(`
import Core.Array
pub opaque type O = Int
pub export fn wrap() -> Int = {
  let g: fn(Array(O), Int) -> Bool = Array.contains
  let _ = g
  0
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "type/c88-e5-contains-fc-opaque-val-reject",
    "type",
    wrapMod(`
import Core.Array
pub opaque type O = Int
pub export fn wrap() -> Int = {
  let g: fn(Array(Int), O) -> Bool = Array.contains
  let _ = g
  0
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "type/c88-e5-contains-fc-opaque-ret-reject",
    "type",
    wrapMod(`
import Core.Array
pub opaque type OBool = Bool
pub export fn wrap() -> Int = {
  let g: fn(Array(Int), Int) -> OBool = Array.contains
  let _ = g
  0
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "stdlib/c88-s4-fc-stdlib-fns-ok",
    "stdlib",
    wrapMod(`
import Core.Text
import Core.Int
import Core.Float64
pub export fn wrap() -> Int = {
  let f1: fn(Text) -> Int = Text.utf16_len
  let f2: fn(Text) -> Int = Core.Text.utf8_byte_len
  let f3: fn(Text) -> Int = Text.scalar_count
  let f4: fn(Text, Text) -> Int = Text.compare_scalar
  let f5: fn(Text, Text) -> Int = Text.compare_utf16
  let f6: fn(Int, Int) -> Int = Int.div_euclid
  let f7: fn(Int, Int) -> Int = Core.Int.rem_euclid
  let f8: fn(Float64, Float64) -> Int = Float64.total_cmp
  let _ = (f1, f2, f3, f4, f5, f6, f7, f8)
  0
}
`),
    { ok: true },
  );
  add(
    "stdlib/c88-s4-core-consts-ok",
    "stdlib",
    wrapMod(`
import Core.Int
import Core.Int32
import Core.Array
pub export fn wrap() -> Int = {
  let a: Int = Core.Int.MIN
  let b: Int = Core.Int.MAX
  let c: Int32 = Core.Int32.MIN
  let d: Int32 = Core.Int32.MAX
  let e: Int = Core.Array.MAX_LEN
  let _ = (a, b, c, d, e)
  0
}
`),
    { ok: true },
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
    "domain/c88-opus3-contains-dom-lit-ok",
    "domain",
    wrapMod(`
import Core.Array
domain Pos = Int in 1..=10
pub export fn wrap(x: Pos) -> Bool = Array.contains([x], 12)
`),
    { ok: true },
  );
  add(
    "domain/c88-opus3-eq-dom-id-reject",
    "domain",
    wrapMod(`
domain Pos = Int in 1..=10
fn id(v: Int) -> Int = v
pub export fn wrap(x: Pos) -> Bool = x == id(v: 1)
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "domain/c88-astra-paren-contains-ok",
    "domain",
    wrapMod(`
import Core.Array
domain Pos = Int in 1..=10
pub export fn wrap(q: Pos) -> Bool = (Array.contains)([q + q], q)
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
    "domain/c88-astra-pipe-fold-op-p-ok",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type P = Int
pub export fn wrap(n: Int, p: P) -> Bool =
  ({ x: n }) == ([n] |> Array.fold(init: { x: p }, step: fn(a, _i) => a))
`),
    { ok: true },
  );
  add(
    "domain/c88-astra-pipe-fold-op-lhs-p-ok",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type P = Int
pub export fn wrap(n: Int, p: P) -> Bool =
  ({ x: p }) == ([n] |> Array.fold(init: { x: n }, step: fn(a, _i) => a))
`),
    { ok: true },
  );
  add(
    "domain/c88-astra-dmul-user-fn-ok",
    "domain",
    wrapMod(`
import Core.Decimal
domain Qty = Int in 1..=10
fn g(n: Int) -> Qty = Qty.from_int(n)
pub export fn wrap(a: Decimal53(2), n: Int) -> Decimal53(2) =
  Decimal.mul_int(a, g(n: n))
`),
    { ok: true },
  );
  add(
    "domain/c88-astra-dmul-arr-get-reject",
    "domain",
    wrapMod(`
import Core.Decimal
import Core.Array
domain Qty = Int in 1..=10
pub export fn wrap(a: Decimal53(2), q: Qty) -> Decimal53(2) =
  Decimal.mul_int(a, Array.get([q], 0))
`),
    { ok: false, code: "DomainMismatch" },
  );
  add(
    "domain/c88-astra-dmul-pipe-get-reject",
    "domain",
    wrapMod(`
import Core.Decimal
import Core.Array
domain Qty = Int in 1..=10
pub export fn wrap(a: Decimal53(2), n: Int) -> Decimal53(2) =
  Decimal.mul_int(a, [Qty.from_int(n)] |> Array.get(0))
`),
    { ok: false, code: "DomainMismatch" },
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
  add(
    "unify/c88-rev-447213-blk-boom-where-reject",
    "unify",
    `module Test.Int
realm shared
pub error E =
  | A
pub fn boom() -> a where a: Eq fails E = { fail A }
pub fn f() -> Int fails E = { { boom }()? }
`,
    { ok: false, code: "TypeMismatch" },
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
    "region/c89-opus1-record-cb-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub opaque type CB = fn(Int) -> ()
pub export fn wrap() -> () = {
  let _xs: Array(CB) = Array.build(fn(o) => {
    let _ys: Array(Int) = Array.build(fn(i) => {
      let r: { c: CB } = { c: fn(k: Int) => ArrayBuilder.push(i, k) }
      ArrayBuilder.push(o, r.c)
    })
    ()
  })
  ()
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "region/c89-opus1-map-cb-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub opaque type CB = fn(Int) -> ()
pub export fn wrap() -> () = {
  let _xs: Array(CB) = Array.build(fn(o) => {
    let _ys: Array(Int) = Array.build(fn(i) => {
      let cs: Array(CB) = Array.map([1], fn(_z) => fn(k: Int) => ArrayBuilder.push(i, k))
      let c: CB = Array.get(cs, 0)
      ArrayBuilder.push(o, c)
    })
    ()
  })
  ()
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "region/c89-opus1-arr-get-opaque-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub opaque type CB = fn(Int) -> ()
pub export fn wrap() -> () = {
  let _xs: Array(CB) = Array.build(fn(o) => {
    let _ys: Array(Int) = Array.build(fn(i) => {
      let cs: Array(fn(Int) -> ()) = [fn(k: Int) => ArrayBuilder.push(i, k)]
      let c: CB = Array.get(cs, 0)
      ArrayBuilder.push(o, c)
    })
    ()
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
    "region/c89-opus2-a1-build-annot-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub export fn wrap() -> () = {
  let _xs: Array(fn(Int) -> ()) = Array.build(fn(o) => {
    let _ys: Array(Int) = Array.build(fn(i) => {
      let ws: Array(fn(Int) -> ()) = Array.build(fn(b) => {
        ArrayBuilder.push(b, fn(k: Int) => ArrayBuilder.push(i, k))
      })
      ArrayBuilder.push(o, Array.get(ws, 0))
    })
    ()
  })
  ()
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "region/c89-opus2-a2-build-second-push-escape-reject",
    "region",
    wrapMod(`
import Core.Array
pub struct WrapF { f: fn(Int) -> () }
pub export fn wrap() -> () = {
  let _xs: Array(WrapF) = Array.build(fn(o) => {
    let _ys: Array(Int) = Array.build(fn(i) => {
      let ws = Array.build(fn(b) => {
        b.push(WrapF { f: fn(_k) => () })
        b.push(WrapF { f: fn(k) => i.push(k) })
      })
      ArrayBuilder.push(o, Array.get(ws, 0))
    })
    ()
  })
  ()
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "domain/c89-opus-try-catch-pos-ok",
    "domain",
    wrapMod(`
domain Pos = Int in 1..=10
error Boom = | E
fn may(n: Int) -> Int fails Boom = { if n == 0 { fail E } else { n } }
fn mk_p(n: Int) -> Pos = Pos.from_int(n)
pub export fn wrap(n: Int) -> Pos =
  try { let _ = may(n: n)?
    mk_p(n: 1) } catch { Boom.E => 5, }
`),
    { ok: true },
  );
  add(
    "domain/c89-opus-contains-int-pos-reject",
    "domain",
    wrapMod(`
import Core.Array
domain Pos = Int in 1..=10
pub export fn wrap(n: Int, p: Pos) -> Bool = Array.contains([n], p)
`),
    { ok: false, code: "DomainMismatch" },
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
    "domain/c89-neon-f4-paren-contains-lit-oob-reject",
    "domain",
    wrapMod(`
import Core.Array
domain D = Int in 1..=10
pub export fn wrap(q: D) -> Bool = (Array.contains)([q], 12)
`),
    { ok: false, code: "InvalidLiteralBounds" },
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
    "domain/c89-neon-f8-dmul-tryprop-ok",
    "domain",
    wrapMod(`
import Core.Decimal
domain D = Int in 1..=10
error E = | Bad
fn g(q: D) -> D fails E = q
pub export fn wrap(a: Decimal53(2), q: D) -> Decimal53(2) fails E =
  Decimal.mul_int(a, g(q: q)?)
`),
    { ok: true },
  );
  add(
    "domain/c89-neon-f8-decbig-scale-40-ok",
    "domain",
    wrapMod(`
import Core.Decimal
pub export fn wrap(a: DecimalBig(2), b: DecimalBig(2)) -> DecimalBig(40) =
  Decimal.mul(a, b, to: 40, round: HalfEven)
`),
    { ok: true },
  );
  add(
    "domain/c89-neon-f8-pipe-decbig-scale-40-ok",
    "domain",
    wrapMod(`
import Core.Decimal
pub export fn wrap(a: DecimalBig(2), b: DecimalBig(2)) -> DecimalBig(40) =
  a |> Decimal.mul(b, to: 40, round: HalfEven)
`),
    { ok: true },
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
    "domain/c89-astra-p04-contains-int-op-ok",
    "domain",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
pub export fn wrap(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([1], p) && Array.contains([n], p) && (Array.contains)([1], p) && ([1] |> Array.contains(p))
}
`),
    { ok: true },
  );
  add(
    "domain/c89-astra-p1a-dmul-pipe-from-int-ok",
    "domain",
    wrapMod(`
import Core.Decimal
domain D = Int in 1..=10
pub export fn wrap(n: Int) -> Decimal53(2) = Decimal.mul_int(1.00d, n |> D.from_int)
`),
    { ok: true },
  );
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
    "domain/c89-astra-p1b-dir-decbig-39-ok",
    "domain",
    wrapMod(`
import Core.Decimal
pub export fn wrap(x: DecimalBig(2)) -> DecimalBig(39) = Decimal.mul(x, x, to: 39, round: HalfEven)
`),
    { ok: true },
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
    ["pipe-call", `WrapF { f: fn(k: Int) => i.push(k) } |> b.push()`],
    ["pipe-bare", `WrapF { f: fn(k: Int) => i.push(k) } |> b.push`],
    ["paren", `(b.push)(WrapF { f: fn(k: Int) => i.push(k) })`],
    ["let-fc", `let p = b.push\n        p(WrapF { f: fn(k: Int) => i.push(k) })`],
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
    ["map-bpush", `let _ = Array.map([WrapF { f: fn(k: Int) => i.push(k) }], b.push)`],
    ["pipe-map-bpush", `let _ = [WrapF { f: fn(k: Int) => i.push(k) }] |> Array.map(b.push)`],
    ["paren-map-bpush", `let _ = (Array.map)([WrapF { f: fn(k: Int) => i.push(k) }], b.push)`],
    ["map-let-f", `let f = fn(w: WrapF) => b.push(w)\n        let _ = Array.map([WrapF { f: fn(k: Int) => i.push(k) }], f)`],
    ["all-let-f", `let f = fn(w: WrapF) => { b.push(w)\n true }\n        let _ = Array.all([WrapF { f: fn(k: Int) => i.push(k) }], f)`],
    ["count-let-f", `let f = fn(w: WrapF) => { b.push(w)\n true }\n        let _ = Array.count_by([WrapF { f: fn(k: Int) => i.push(k) }], f)`],
    ["fold-elem", `let f = fn(_a: (), w: WrapF) => b.push(w)\n        let _ = Array.fold([WrapF { f: fn(k: Int) => i.push(k) }], init: (), step: f)`],
    ["fold-acc", `let f = fn(a: WrapF, _x: Int) => { b.push(a)\n a }\n        let _ = Array.fold([1], init: WrapF { f: fn(k: Int) => i.push(k) }, step: f)`],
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
    ["push-pos", `(Array.push)([n], n)`, true, ""],
    ["push-lbl", `(Array.push)([n], value: n)`, false, "ArgumentOrderOrLabelMismatch"],
    ["set-pos", `(Array.set)([n], 0, 5)`, true, ""],
    ["set-lbl", `(Array.set)([n], 0, value: 5)`, false, "ArgumentOrderOrLabelMismatch"],
    ["slice-pos", `(Array.slice)([n], 0, 1)`, true, ""],
    ["slice-lbl", `(Array.slice)([n], start: 0, end: 1)`, false, "ArgumentOrderOrLabelMismatch"],
    ["concat-pos", `(Array.concat)([n], [n])`, true, ""],
    ["concat-lbl", `(Array.concat)([n], ys: [n])`, false, "ArgumentOrderOrLabelMismatch"],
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
    "domain/c90-astra-p1-2-decbig-256-ok",
    "domain",
    wrapMod(`
import Core.Decimal
pub export fn wrap(x: DecimalBig(2)) -> DecimalBig(256) = Decimal.mul(x, x, to: 256, round: HalfEven)
`),
    { ok: true },
  );
  add(
    "domain/c90-astra-p1-2-decbig-300-ok",
    "domain",
    wrapMod(`
import Core.Decimal
pub export fn wrap(x: DecimalBig(300)) -> DecimalBig(300) = x
`),
    { ok: true },
  );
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
    "domain/c90-ob3-contains-id-q-ok",
    "domain",
    wrapMod(`
import Core.Array
domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q: D = D.from_int(n)
  if Array.contains([q + q], id(v: q)) { 1 } else { 0 }
}
`),
    { ok: true },
  );
  add(
    "domain/c90-ob3-pipe-contains-id-q-ok",
    "domain",
    wrapMod(`
import Core.Array
domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q: D = D.from_int(n)
  if [q + q] |> Array.contains(id(v: q)) { 1 } else { 0 }
}
`),
    { ok: true },
  );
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
    "domain/c91-astra-p05-paren-push-dir-ok",
    "domain",
    wrapMod(`
import Core.Array
domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q: D = D.from_int(n)
  Array.len((Array.push)([q + q], q))
}
`),
    { ok: true },
  );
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
  // Neon B2 #1 wrapped region-carrying sinks, Neon M1 3+ term `_fn_r` chains, and Opus #4 checks.
  add(
    "region/c91-safe-direct-call-builder-int-ok",
    "region",
    wrapMod(`
import Core.Array
import Core.ArrayBuilder
pub export fn main() -> Int = {
  let _xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {
    let p = fn(c: fn() -> Int) => { b.push(c()) }
    let _ys: Array(Int) = Array.build(fn(i: ArrayBuilder(Int)) => {
      p(fn() => i.len)
    })
    ()
  })
  0
}
`),
    { ok: true },
  );
  add(
    "region/c91-safe-pipe-call-builder-int-ok",
    "region",
    wrapMod(`
import Core.Array
import Core.ArrayBuilder
pub export fn main() -> Int = {
  let _xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {
    let p = fn(c: fn() -> Int) => { b.push(c()) }
    let _ys: Array(Int) = Array.build(fn(i: ArrayBuilder(Int)) => {
      (fn() => i.len) |> p
    })
    ()
  })
  0
}
`),
    { ok: true },
  );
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
    "unify/c91-neon-m1-chain-fn-r-mid-ok",
    "unify",
    `module Test.Mod
realm shared
pub error E =
  | A
pub fn boom() -> a fails E = { fail A }
pub fn f() -> Int fails E = { 1 + { { boom }()? } + 2 }
`,
    { ok: true },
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
  add(
    "opaque/c91-opus-fst2-contains-reject",
    "opaque",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
fn fst2(t: (a, Int)) -> a = t.0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([n], fst2(t: (p, 1)))
}
`),
    { ok: false, code: "TypeMismatch" },
  );

  // Commit 92 (#1450): piping into imported `pub let` closure in user `module Array` (and Foo),
  // plus 2-type-param `fn fst2(t: (x, y)) -> x = t.0` inside `Array.contains`.
  cases.push({
    id: "stdlib/c92-pipe-imported-array-let-closure-ok",
    group: "stdlib",
    files: {
      "src/Array.tt": `module Array\npub let f: fn(Int, Int) -> Int = fn(a, b) => a * 10 + b\n`,
      "src/Main.tt": `module Main\nimport Array\npub export fn main(n: Int) -> Int = n |> Array.f(2)\n`,
    },
    oracleCheck: true,
    expected: { ok: true },
  });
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
  add(
    "opaque/c92-opus-fst2-xy-contains-reject",
    "opaque",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
fn fst2(t: (x, y)) -> x = t.0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([n], fst2(t: (p, 1)))
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "opaque/c92-opus-fst2-xy-par-contains-reject",
    "opaque",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
fn fst2(t: (x, y)) -> x = t.0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  (Array.contains)([n], fst2(t: (p, 1)))
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "opaque/c92-opus-fst2-xy-second-pos-ok",
    "opaque",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
fn fst2(t: (x, y)) -> x = t.0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([n], fst2(t: (n, p)))
}
`),
    { ok: true },
  );

  // Commit 92 (#1457): Neon C91-B4 (parenthesized (Array.{push,set,concat,slice}) honoring
  // non-hint expected Array(T)) & Neon C91-B5 (user module Array `pub let len`/`pub let foo`).
  add(
    "stdlib/c92-neon-b4-paren-push-i32-ok",
    "stdlib",
    wrapMod(`
import Core.Array
pub export fn mk1() -> Array(Int32) = (Array.push)([1], 2)
`),
    { ok: true },
  );
  add(
    "stdlib/c92-neon-b4-paren-set-i32-ok",
    "stdlib",
    wrapMod(`
import Core.Array
pub export fn mk2() -> Array(Int32) = (Array.set)([1], 0, 2)
`),
    { ok: true },
  );
  add(
    "stdlib/c92-neon-b4-paren-concat-i32-ok",
    "stdlib",
    wrapMod(`
import Core.Array
pub export fn mk3() -> Array(Int32) = (Array.concat)([1], [2])
`),
    { ok: true },
  );
  add(
    "stdlib/c92-neon-b4-paren-slice-i32-ok",
    "stdlib",
    wrapMod(`
import Core.Array
pub export fn mk4() -> Array(Int32) = (Array.slice)([1], 0, 1)
`),
    { ok: true },
  );
  add(
    "domain/c92-neon-b4-paren-push-empty-dom-ok",
    "domain",
    wrapMod(`
import Core.Array
domain D = Int in 0..=10
pub export fn mk5(n: Int) -> Array(D) = {
  let q = D.from_int(n)
  (Array.push)([], q + q)
}
`),
    { ok: true, minNarrowings: 2 },
  );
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
  add(
    "unify/c92-rev-tc505051-nested-spread-override-eq-ok",
    "unify",
    wrapMod(`
pub fn ok_eq(r: { x: Int, y: Int }) -> Bool = {
  { ..{ ..r, x: r }, x: 1 } == r
}
`),
    { ok: true },
  );
  add(
    "domain/c92-rev-tc404040-prefix-sum-by-dec-lit-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain Usd = Decimal53(2) in 0.00d..=90_000_000_000_000.00d
pub export fn f(items: Array(Int)) -> Usd = {
  Array.fold(items, init: 0.00d, invariant (i, acc) => acc <= Array.prefix_sum_by(items, i, fn(x) => 10_000_000_000_000.00d), step: fn(acc, x) => acc)
}
`),
    { ok: true },
  );

  // Commit 93 (#1479): Neon C92-B1 (fallible imported `pub let` pipe callee type),
  // C92-B8 #1/#2 (hint_only spread override, direct Array.len reject with user `pub let len`),
  // Astra P0.7 + Neon C92-B7 (partial ret_subst on Adt/Struct and pipe LHS, NOT paren fc calls).
  add(
    "unify/c93-neon-b8-spread-override-eq-ok",
    "unify",
    wrapMod(`
pub fn ok_eq() -> Bool = {
  let r = { x: 1, y: 2 }
  { ..r, x: "hi" } == { x: "hi", y: 2 }
}
`),
    { ok: true },
  );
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
    "opaque/c93-neon-b7-pipe-fst2-contains-reject",
    "opaque",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
fn fst2(t: (x, y)) -> x = t.0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([n], (p, 1) |> fst2())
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
  add(
    "opaque/c93-neon-b7-paren-fc-fst2-contains-ok",
    "opaque",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
fn fst2(t: (x, y)) -> x = t.0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([n], (fst2)((p, 1)))
}
`),
    { ok: true },
  );

  // Commit 94 (#1495): Neon C93-B1 (local fallible closure pipe records `expr_types[callee]`).
  add(
    "stdlib/c94-neon-c93-b1-local-fallible-closure-pipe-ok",
    "stdlib",
    `module Test.Mod
realm shared
pub error E = | Boom
pub export fn main(n: Int) -> Int = {
  let f: fn(Int) -> Int fails E = fn(x) => fail E.Boom
  try {
    let _y = n |> f()
    42
  } catch { Boom => 99 }
}
`,
    { ok: true },
  );

  // Commit 95 (#1517): Astra P0.4 (non-lambda callback construction evaluates in enclosing fails/try ctx).
  add(
    "stdlib/c95-astra-p04-fold-step-block-try-ok",
    "stdlib",
    `module Test.Mod
realm shared
import Core.Array
pub error E = | Boom
fn boom() -> Int fails E = fail E.Boom
pub export fn main(n: Int) -> Int = try {
  Array.fold([1], init: 0, step: {
    let _ = boom()?
    fn(a: Int, i: Int) => a + i
  })
} catch { Boom => 2 }
`,
    { ok: true },
  );
  add(
    "stdlib/c95-astra-p04-pipe-fold-step-block-try-ok",
    "stdlib",
    `module Test.Mod
realm shared
import Core.Array
pub error E = | Boom
fn boom() -> Int fails E = fail E.Boom
pub export fn main(n: Int) -> Int = try {
  [1] |> Array.fold(init: 0, step: {
    let _ = boom()?
    fn(a: Int, i: Int) => a + i
  })
} catch { Boom => 2 }
`,
    { ok: true },
  );
  add(
    "stdlib/c95-astra-p04-map-cb-block-try-ok",
    "stdlib",
    `module Test.Mod
realm shared
import Core.Array
pub error E = | Boom
fn boom() -> Int fails E = fail E.Boom
pub export fn main(n: Int) -> Int = try {
  Array.len(Array.map([1], {
    let _ = boom()?
    fn(x: Int) => x + 1
  }))
} catch { Boom => 2 }
`,
    { ok: true },
  );
  add(
    "stdlib/c95-astra-p04-pipe-map-cb-block-try-ok",
    "stdlib",
    `module Test.Mod
realm shared
import Core.Array
pub error E = | Boom
fn boom() -> Int fails E = fail E.Boom
pub export fn main(n: Int) -> Int = try {
  Array.len([1] |> Array.map({
    let _ = boom()?
    fn(x: Int) => x + 1
  }))
} catch { Boom => 2 }
`,
    { ok: true },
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
    "domain/c95-950101-if-lit-var-sub-reject",
    "domain",
    wrapMod(`
pub domain Usd = Int in 0..=100
pub fn f(a: Usd, b: Usd) -> Usd = {
  let y = if true { 1 } else { a } - b
  a
}
`),
    { ok: false },
  );
  add(
    "domain/c95-950101-if-var-lit-sub-ok",
    "domain",
    wrapMod(`
pub domain Usd = Int in 0..=100
pub fn f(a: Usd, b: Usd) -> Usd = {
  let y = if true { a } else { 1 } - b
  a
}
`),
    { ok: true },
  );

  // Commit 96 (#1535): Astra P0.4 — direct explicitly-typed lambda in generic call (`fn(D) -> D~` vs `fn(D~) -> D~`).
  add(
    "domain/c96-astra-p04-direct-lam-apply-ok",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=100
fn apply(x: a, f: fn(a) -> a) -> a = f(x)
pub fn test(q: D) -> Bool = q == apply(x: q, f: fn(x: D) => x)
`),
    { ok: true },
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

  // Commit 96 (#1535): Astra P0.5 — callback-constructing block ending in lambda in direct & piped Array.fold.
  add(
    "domain/c96-astra-p05-fold-block-lam-ok",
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
    fn(a: D, i: Int) => a
  })
  1
} catch { Boom => 2 }
`),
    { ok: true },
  );
  add(
    "domain/c96-astra-p05-pipe-fold-block-lam-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=100
pub error E = | Boom
fn boom() -> Int fails E = fail E.Boom
pub export fn main(n: Int) -> Int = try {
  let q: D = 5
  let _ = [1] |> Array.fold(init: q - q, step: {
    let _ = boom()?
    fn(a: D, i: Int) => a
  })
  1
} catch { Boom => 2 }
`),
    { ok: true },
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
    "domain/c96-opus-nb2-fold-block-unann-lam-ok",
    "domain",
    wrapMod(`
import Core.Array
pub fn f() -> Int = Array.fold([0, 1], init: 0, step: { fn(a, i) => a + i })
`),
    { ok: true },
  );
  add(
    "domain/c96-opus-nb2-pipe-fold-block-unann-lam-ok",
    "domain",
    wrapMod(`
import Core.Array
pub fn f() -> Int = [0, 1] |> Array.fold(init: 0, step: { fn(a, i) => a + i })
`),
    { ok: true },
  );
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

  // Commit 96 (#1552): Neon C95-B1 — piped Array.all & Array.count_by must reset failure context on Lambda.
  add(
    "stdlib/c96-neon-c95b1-pipe-all-fail-reject",
    "stdlib",
    wrapMod(`
import Core.Array
pub error E = | Boom
pub fn f() -> Bool = [1] |> Array.all(fn(x) => { fail E.Boom })
`),
    { ok: false },
  );
  add(
    "stdlib/c96-neon-c95b1-pipe-all-try-q-reject",
    "stdlib",
    wrapMod(`
import Core.Array
pub error E = | Boom
fn may(n: Int) -> Int fails E = fail E.Boom
pub fn f(n: Int) -> Int = try {
  if ([1] |> Array.all(fn(x) => { let _ = may(n: n)?
    true })) { 1 } else { 0 }
} catch { Boom => 99 }
`),
    { ok: false, code: "UnhandledFailure" },
  );
  add(
    "stdlib/c96-neon-c95b1-pipe-count-by-fail-reject",
    "stdlib",
    wrapMod(`
import Core.Array
pub error E = | Boom
pub fn f() -> Int = [1] |> Array.count_by(fn(x) => { fail E.Boom })
`),
    { ok: false },
    { oracleCheck: false },
  );
  add(
    "stdlib/c96-neon-c95b1-pipe-count-by-try-q-reject",
    "stdlib",
    wrapMod(`
import Core.Array
pub error E = | Boom
fn may(n: Int) -> Int fails E = fail E.Boom
pub fn f(n: Int) -> Int = try {
  if (([1] |> Array.count_by(fn(x) => { let _ = may(n: n)?
    true })) > 0) { 1 } else { 0 }
} catch { Boom => 99 }
`),
    { ok: false, code: "UnhandledFailure" },
    { oracleCheck: false },
  );
  add(
    "stdlib/c96-neon-c95b1-pipe-all-pure-ok",
    "stdlib",
    wrapMod(`
import Core.Array
pub fn f() -> Bool = [1, 2] |> Array.all(fn(x) => x > 0)
`),
    { ok: true },
  );
  add(
    "stdlib/c96-neon-c95b1-pipe-count-by-pure-ok",
    "stdlib",
    wrapMod(`
import Core.Array
pub fn f() -> Int = [1, 2] |> Array.count_by(fn(x) => x > 0)
`),
    { ok: true },
    { oracleCheck: false },
  );

  // Commit 96 (#1552): Neon C95-B2 — fallible lambda & Array.try_map preserve fails/uses on TypeKind.Fn.
  add(
    "stdlib/c96-neon-c95b2-try-map-fail-ok",
    "stdlib",
    wrapMod(`
import Core.Array
pub error E = | Boom
pub fn f() -> Int = try {
  let _ = Array.try_map([1], fn(x) => { let _y: Int = fail E.Boom
    x + 1 })?
  1
} catch { Boom => 99 }
`),
    { ok: true },
    { oracleCheck: false },
  );
  add(
    "stdlib/c96-neon-c95b2-pipe-try-map-fail-ok",
    "stdlib",
    wrapMod(`
import Core.Array
pub error E = | Boom
pub fn f() -> Int = try {
  let _ = ([1] |> Array.try_map(fn(x) => { let _y: Int = fail E.Boom
    x + 1 }))?
  1
} catch { Boom => 99 }
`),
    { ok: true },
    { oracleCheck: false },
  );

  // Commit 97 (#1568): uniform hint_only / unnarrow_hint_ty, P0.2 apply return narrowing, P0.3 explicit fold -> D.
  add(
    "domain/c97-neon-b2-unary-neg-fold-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain DN = Int in -20..=10
pub fn f(q: DN) -> DN = -(Array.fold([1], init: q + q, step: fn(a, i) => a))
`),
    { ok: true },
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
    "domain/c97-astra-p03-fold-ret-ann-d-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub fn f(q: D) -> D = Array.fold([1], init: q - q, step: fn(a, i) -> D => q + q)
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
  // and Astra C97 regression (`D < (id)(12)` rejected matching Phase 0A).
  add(
    "opaque/c98-neon-b2-map-static-text-to-text-reject",
    "opaque",
    wrapMod(`
import Core.Array
fn sql(q: StaticText) -> Int = 1
pub fn f() -> Array(Int) = Array.map(["hello"], fn(s: Text) => sql(q: s))
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );
  add(
    "opaque/c98-neon-b2-map-pos-arith-reject",
    "opaque",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
pub fn f(n: Int) -> Array(Int) = Array.map([n], fn(z: Pos) => z + 1)
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );
  add(
    "opaque/c98-neon-b2-map-pos-to-int-ok",
    "opaque",
    wrapMod(`
import Core.Array
pub opaque type Pos = Int invariant self > 0
fn mk(n: Int) -> Pos = n
pub fn f(n: Int) -> Int = {
  let p: Pos = mk(n: n)
  Array.get(Array.map([p], fn(z: Int) => z + 1), 0)
}
`),
    { ok: true },
    { oracleCheck: false },
  );
  add(
    "domain/c98-neon-b2-map-z-d-closure-ok",
    "domain",
    wrapMod(`
import Core.Array
pub domain D = Int in 0..=10
pub fn f(q: D) -> D = {
  let fs = Array.map([q - q], fn(z: D) => fn() => z)
  let g: fn() -> D = Array.get(fs, 0)
  g()
}
`),
    { ok: true },
  );
  add(
    "type/c98-neon-b3-ensures-nonret-outcome-reject",
    "type",
    wrapMod(`
pub error E = | Boom
pub fn chk(o: Outcome(Text, E)) -> Int = 1
summary rule "result" for chk {
  match o { Ok(s) => s + 1 == 2, Fail(_) => false, }
}
`),
    { ok: false, code: "TypeMismatch" },
  );
  add(
    "type/c98-neon-b3-ensures-nonret-outcome-ok",
    "type",
    wrapMod(`
pub error E = | Boom
pub fn chk(o: Outcome(Text, E)) -> Int = 1
summary rule "result" for chk {
  match o { Ok(s) => s == "hi", Fail(_) => false, }
}
`),
    { ok: true },
  );
  add(
    "domain/c98-astra-d-lt-paren-id-lit-reject",
    "domain",
    wrapMod(`
pub domain D = Int in 0..=10
fn id(x: a) -> a = x
pub fn f(n: Int) -> Bool = D.from_int(n) < (id)(12)
`),
    { ok: false, code: "DomainMismatch" },
  );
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

  // Commit 99 (#1598): Opus B1 & Astra P0.1 — Array.fold StaticText widening must never leak Text into StaticText sink.
  add(
    "opaque/c99-opus-b1-fold-static-text-leak-reject",
    "opaque",
    wrapMod(`
import Core.Array
fn sql(q: StaticText) -> Int = 1
pub fn f(user: Text) -> Text = Array.fold([user, user], init: "SELECT 1", step: fn(a, s) => if sql(q: a) == 666 { "X" } else { s })
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );
  add(
    "opaque/c99-astra-p01-fold-static-text-ann-dir-reject",
    "opaque",
    wrapMod(`
import Core.Array
fn take_static(s: StaticText) -> Text = "ok"
pub fn f(s: Text) -> Text = Array.fold([0, 1], init: "a", step: fn(a: StaticText, i) => if i == 0 { s } else { take_static(s: a) })
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );
  add(
    "opaque/c99-astra-p01-fold-static-text-ann-pipe-reject",
    "opaque",
    wrapMod(`
import Core.Array
fn take_static(s: StaticText) -> Text = "ok"
pub fn f(s: Text) -> Text = [0, 1] |> Array.fold(init: "a", step: fn(a: StaticText, i) => if i == 0 { s } else { take_static(s: a) })
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );
  add(
    "opaque/c99-opus-b1-fold-named-static-text-reject",
    "opaque",
    wrapMod(`
import Core.Array
fn step_st(a: StaticText, s: Text) -> Text = s
pub fn f(user: Text) -> Text = Array.fold([user], init: "a", step: step_st)
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );
  add(
    "opaque/c99-opus-b1-fold-ann-text-ok",
    "opaque",
    wrapMod(`
import Core.Array
pub fn f(user: Text) -> Text = Array.fold([user], init: "a", step: fn(a: Text, s) => a ++ s)
`),
    { ok: true },
    { oracleCheck: false },
  );

  // Commit 99 (#1598): Astra P0.2 & Neon C98-B2 — preserve is_let in Record & Struct patterns.
  add(
    "pattern/c99-astra-p02-let-rec-ok-reject",
    "pattern",
    wrapMod(`
pub fn f(o: Outcome(Int, Never)) -> Int = {
  let { x: Ok(v) } = { x: o }
  v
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
    "opaque/c100-fold-static-text-inv-before-step-reject",
    "opaque",
    wrapMod(`
import Core.Array
fn sql_len(q: StaticText) -> Int = 8
pub fn main(user: Text) -> Text =
  Array.fold([user], init: "SELECT 1", invariant (i, acc) => sql_len(q: acc) == 8, step: fn(a: Text, s) => s)
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );
  add(
    "opaque/c100-pipe-fold-static-text-inv-before-step-reject",
    "opaque",
    wrapMod(`
import Core.Array
fn sql_len(q: StaticText) -> Int = 8
pub fn main(user: Text) -> Text =
  [user] |> Array.fold(init: "SELECT 1", invariant (i, acc) => sql_len(q: acc) == 8, step: fn(a: Text, s) => s)
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );
  add(
    "opaque/c100-fold-named-text-step-ok",
    "opaque",
    wrapMod(`
import Core.Array
fn g(a: Text, v: Text) -> Text = a ++ v
pub fn main(s: Text) -> Text = Array.fold([s], init: "a", step: g)
`),
    { ok: true },
    { oracleCheck: false },
  );
  add(
    "opaque/c100-pipe-fold-named-text-step-ok",
    "opaque",
    wrapMod(`
import Core.Array
fn g(a: Text, v: Text) -> Text = a ++ v
pub fn main(s: Text) -> Text = [s] |> Array.fold(init: "a", step: g)
`),
    { ok: true },
    { oracleCheck: false },
  );
  add(
    "opaque/c100-fold-named-text-step-inv-sql-reject",
    "opaque",
    wrapMod(`
import Core.Array
fn sql_len(q: StaticText) -> Int = 8
fn g(a: Text, v: Text) -> Text = a ++ v
pub fn main(user: Text) -> Text =
  Array.fold([user], init: "SELECT 1", invariant (i, acc) => sql_len(q: acc) == 8, step: g)
`),
    { ok: false, code: "TypeMismatch" },
    { oracleCheck: false },
  );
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
    "opaque/c100-fold-named-opaque-text-step-ok",
    "opaque",
    wrapMod(`
import Core.Array
pub opaque type SqlBuf = Text
fn g(a: SqlBuf, v: Text) -> SqlBuf = a
pub fn main(s: Text) -> SqlBuf = Array.fold([s], init: "SELECT 1", step: g)
`),
    { ok: true },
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
    "pattern/c100-some-rec-nonexh-reject",
    "pattern",
    wrapMod(`
type Opt(a) = | Some(a) | None
pub fn main(n: Int) -> Int = match Opt.Some({ x: n }) { Some({ x: 1 }) => 1, None => 2, }
`),
    { ok: false, code: "NonExhaustiveMatch" },
  );
  add(
    "pattern/c100-some-rec-exh-ok",
    "pattern",
    wrapMod(`
type Opt(a) = | Some(a) | None
pub fn main(n: Int) -> Int = match Opt.Some({ x: n }) { Some({ x: 1 }) => 1, Some({ x: v }) => v, None => 2, }
`),
    { ok: true },
  );
  add(
    "pattern/c100-top-rec-wild-ok",
    "pattern",
    wrapMod(`
pub fn main(n: Int) -> Int = match { x: n } { { x: 1 } => 1, _ => 7, }
`),
    { ok: true },
  );
  add(
    "pattern/c100-top-rec-nonexh-reject",
    "pattern",
    wrapMod(`
pub fn main(n: Int) -> Int = match { x: n } { { x: 1 } => 1, }
`),
    { ok: false, code: "NonExhaustiveMatch" },
  );
  add(
    "pattern/c100-tup-rec-ok",
    "pattern",
    wrapMod(`
pub fn main(n: Int) -> Int = match ({ x: n }, 1) { ({ x: 1 }, 1) => 1, ({ x: 1 }, _) => 2, _ => 3, }
`),
    { ok: true },
  );
  add(
    "pattern/c100-tup-rec-unreachable-reject",
    "pattern",
    wrapMod(`
pub fn main(n: Int) -> Int = match ({ x: n }, 1) { ({ x: 1 }, _) => 1, ({ x: 1 }, 2) => 2, _ => 3, }
`),
    { ok: false, code: "UnreachablePattern" },
  );
  add(
    "pattern/c100-ctor-rec-payload-ok",
    "pattern",
    wrapMod(`
type Shape = | Circle { r: Int }
pub fn main(s: Shape) -> Int = match s { Circle { r: 1 } => 1, Circle { r: v } => v, }
`),
    { ok: true },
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
    "pattern/c100-nested-rec-ctor-ok",
    "pattern",
    wrapMod(`
type Ev = | Click { at: { x: Int, y: Int } }
pub fn main(e: Ev) -> Int = match e { Click { at: { x: 1, y: _ } } => 1, Click { at: { x: v, y: _ } } => v, }
`),
    { ok: true },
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
    "pattern/c100-rec-or-ok",
    "pattern",
    wrapMod(`
pub fn main(n: Int) -> Int = match ({ x: n }, 1) { ({ x: 1 | 2 }, _) => 1, _ => 2, }
`),
    { ok: true },
  );
  add(
    "pattern/c100-nested-rec-in-tup-ok",
    "pattern",
    wrapMod(`
pub fn main(n: Int) -> Int = match (1, { a: { b: n } }) { (_, { a: { b: 1 } }) => 1, _ => 2, }
`),
    { ok: true },
  );
  add(
    "pattern/c100-some-rec-bool-exh-ok",
    "pattern",
    wrapMod(`
type Opt(a) = | Some(a) | None
pub fn main(b: Bool) -> Int = match Opt.Some({ x: b }) { Some({ x: true }) => 1, Some({ x: false }) => 2, None => 3, }
`),
    { ok: true },
    { oracleCheck: false },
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
    "pattern/c100-rec-closed-sum-bypass-reject",
    "pattern",
    wrapMod(`
type Color = | Red | Blue
pub fn main(c: Color) -> Int = match ({ c: c }, 1) { ({ c: Color.Red }, _) => 1, ({ c: x }, _) => 2, }
`),
    { ok: false, code: "WildcardOnAdtForbidden" },
  );

  // Item 3: Generic struct pattern type-arg substitution (Neon C99-B3 & Opus NB#2)
  add(
    "pattern/c100-generic-struct-rest-closed-err-reject",
    "pattern",
    wrapMod(`
pub struct Box(a) { val: a, k: Int }
pub error E = | A | B
pub fn main(b: Box(E)) -> Int = match b { Box { k, .. } => k, }
`),
    { ok: false, code: "WildcardOnAdtForbidden" },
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
    "pattern/c100-generic-struct-let-int-ok",
    "pattern",
    wrapMod(`
pub struct Box(a) { val: a }
pub fn main(n: Int) -> Int = { let Box { val } = Box { val: n }
  val + 1 }
`),
    { ok: true },
  );
  add(
    "pattern/c100-generic-struct-match-err-exh-ok",
    "pattern",
    wrapMod(`
pub struct Box(a) { val: a }
pub error E = | A | B
pub fn main(b: Box(E)) -> Int = match b { Box { val: E.A } => 1, Box { val: E.B } => 2, }
`),
    { ok: true },
  );
  add(
    "pattern/c100-generic-struct-match-err-nonexh-reject",
    "pattern",
    wrapMod(`
pub struct Box(a) { val: a }
pub error E = | A | B
pub fn main(b: Box(E)) -> Int = match b { Box { val: E.A } => 1, }
`),
    { ok: false, code: "NonExhaustiveMatch" },
  );

  // Item 4: Outcome PatKind.Or & nested variants (Astra P0.4, Neon §3, Opus NB#4)
  add(
    "pattern/c100-ensures-outcome-or-ok-fail-ok",
    "pattern",
    wrapMod(`
pub error E = | A | B
pub fn f(o: Outcome(Int, E)) -> Bool = true
summary rule "result" for f {
  match o { Ok(_) | Fail(_) => true, }
}
`),
    { ok: true },
  );
  add(
    "pattern/c100-ensures-outcome-fail-vars-ok",
    "pattern",
    wrapMod(`
pub error E = | A | B
pub fn f(n: Int) -> Int fails E = n
summary rule "result" for f {
  match outcome { Ok(v) => v == 0, Fail(E.A) => true, Fail(E.B) => true, }
}
`),
    { ok: true },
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
    "pattern/c100-exec-outcome-fail-vars-ok",
    "pattern",
    wrapMod(`
pub error E = | A | B
pub fn f(o: Outcome(Int, E)) -> Int = match o { Ok(v) => v, Fail(E.A) => 1, Fail(E.B) => 2, }
`),
    { ok: true },
  );
  add(
    "pattern/c100-exec-outcome-fail-vars-nonexh-reject",
    "pattern",
    wrapMod(`
pub error E = | A | B
pub fn f(o: Outcome(Int, E)) -> Int = match o { Ok(v) => v, Fail(E.A) => 1, }
`),
    { ok: false, code: "NonExhaustiveMatch" },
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
  add(
    "pattern/c100-ensures-outcome-ok-some-none-ok",
    "pattern",
    wrapMod(`
type Opt(a) = | Some(a) | None
pub error E = | A
pub fn f(o: Outcome(Opt(Int), E)) -> Bool = true
summary rule "result" for f {
  match o { Ok(Some(_)) => true, Ok(None) => true, Fail(E.A) => true, }
}
`),
    { ok: true },
  );
  add(
    "pattern/c100-ensures-outcome-err-named-ok-ok",
    "pattern",
    wrapMod(`
pub error E = | Boom | Ok
pub fn g(x: Int) -> Int fails E
= x
summary rule "identity" for g { match outcome { Ok(v) => v == x, Fail(_) => true, } }
`),
    { ok: true },
  );
  add(
    "pattern/c100-exec-outcome-err-named-ok-exh-ok",
    "pattern",
    wrapMod(`
pub error E = | Boom | Ok
pub fn f(o: Outcome(Int, E)) -> Int = match o { Ok(v) => v, Fail(E.Boom) => 1, Fail(E.Ok) => 2, }
`),
    { ok: true },
  );
  add(
    "pattern/c100-exec-outcome-err-named-ok-bare-ok",
    "pattern",
    wrapMod(`
pub error E = | Boom | Ok
pub fn f(o: Outcome(Int, E)) -> Int = match o { Ok(v) => v, Fail(Boom) => 1, Fail(Ok) => 2, }
`),
    { ok: true },
  );
  add(
    "pattern/c100-r4-nonregular-recursive-struct-ok",
    "pattern",
    wrapMod(`
pub struct R(a) { l: R((a, a)), r: R((a, Int)) }
pub fn f(x: R(Int)) -> Int = match x { _ => 0 }
`),
    { ok: true },
  );
  add(
    "pattern/c100-s4-box65-closed-adt-reject",
    "pattern",
    wrapMod(`
pub type Color = | Red | Blue
pub struct Box(a) { v: a }
pub fn f(x: ${"Box(".repeat(65)}Color${")".repeat(65)}) -> Int = match x { _ => 0 }
`),
    { ok: false, code: "WildcardOnAdtForbidden" },
  );

  // --- Commit 101 (#1628): per-instantiation generic struct/ADT, real Record field types, Decimal scale, ErrorSet payloads, StaticText-returning step ---
  add(
    "pattern/c101-box-box-int-bool-ok",
    "pattern",
    wrapMod(`
pub struct Box(a) { x: a }
pub fn f(b: Box(Box(Int)), fl: Bool) -> Int = match (b, fl) { (Box { x: Box { x: v } }, true) => v, (Box { x: Box { x: v } }, false) => v, }
`),
    { ok: true },
  );
  add(
    "pattern/c101-opt-opt-int-bool-ok",
    "pattern",
    wrapMod(`
pub type Opt(a) = | Some(a) | None
pub fn f(o: Opt(Opt(Int)), fl: Bool) -> Int = match (o, fl) { (Some(Some(v)), true) => v, (Some(None), true) => 0, (None, true) => 0, (Some(Some(v)), false) => v, (Some(None), false) => 0, (None, false) => 0, }
`),
    { ok: true },
  );
  add(
    "pattern/c101-or-box-int-text-mismatch-reject",
    "pattern",
    wrapMod(`
pub struct Box(a) { x: a }
pub fn f(c: Bool, a: Box(Int), b: Box(Text)) -> Int = match (c, a, b) { (true, Box { x: v }, _) | (false, _, Box { x: v }) => v, }
`),
    { ok: false, code: "OrPatternTypeMismatch" },
  );
  add(
    "pattern/c101-box-box-color-exh-ok",
    "pattern",
    wrapMod(`
pub type Color = | Red | Blue
pub struct Box(a) { x: a }
pub fn f(b: Box(Box(Color))) -> Int = match b { Box { x: Box { x: Color.Red } } => 1, Box { x: Box { x: Color.Blue } } => 2, }
`),
    { ok: true },
  );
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
    "pattern/c101-opt-opt-color-exh-ok",
    "pattern",
    wrapMod(`
pub type Color = | Red | Blue
pub type Opt(a) = | Some(a) | None
pub fn f(o: Opt(Opt(Color))) -> Int = match o { Some(Some(Color.Red)) => 1, Some(Some(Color.Blue)) => 2, Some(None) => 3, None => 4, }
`),
    { ok: true },
  );
  add(
    "pattern/c101-tup-box-int-color-ok",
    "pattern",
    wrapMod(`
pub type Color = | Red | Blue
pub struct Box(a) { x: a }
pub fn f(p: (Box(Int), Box(Color))) -> Int = match p { (Box { x: n }, Box { x: Color.Red }) => n, (Box { x: n }, Box { x: Color.Blue }) => n + 1, }
`),
    { ok: true },
  );
  add(
    "pattern/c101-tup-box-color-int-ok",
    "pattern",
    wrapMod(`
pub type Color = | Red | Blue
pub struct Box(a) { x: a }
pub fn f(p: (Box(Color), Box(Int))) -> Int = match p { (Box { x: Color.Red }, Box { x: 1 }) => 1, (Box { x: Color.Red }, Box { x: n }) => n, (Box { x: Color.Blue }, Box { x: n }) => n, }
`),
    { ok: true },
  );
  add(
    "pattern/c101-neon-a6-box-color-var-reject",
    "pattern",
    wrapMod(`
pub type Color = | Red | Blue
pub struct Box(a) { val: a }
pub fn f(b: Box(Color)) -> Int = match b { Box { val: x } => 1, }
`),
    { ok: false, code: "WildcardOnAdtForbidden" },
  );
  add(
    "pattern/c101-opus-let-acc-wild-ok",
    "pattern",
    wrapMod(`
pub type Color = | Red | Blue
pub struct Acc { c: Color, k: Int }
pub fn f(acc: Acc) -> Int = { let Acc { c: _, k } = acc
  k }
`),
    { ok: true },
  );
  add(
    "pattern/c101-wrap-wrap-e-exh-ok",
    "pattern",
    wrapMod(`
pub type Wrap(a) = | W(a)
pub error E = | A | B
pub fn f(x: Wrap(Wrap(E))) -> Int = match x { W(W(E.A)) => 1, W(W(E.B)) => 2, }
`),
    { ok: true },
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
    "pattern/c101-rec-int-on-dec-reject",
    "pattern",
    wrapMod(`
import Core.Decimal
pub fn f(r: { price: Decimal53(2) }) -> Int = match r { { price: 5 } => 1, _ => 2, }
`),
    { ok: false, code: "PatternTypeMismatch" },
  );
  add(
    "pattern/c101-rec-tup-field-ok",
    "pattern",
    wrapMod(`
pub fn f(r: { p: (Int, Bool) }) -> Int = match r { { p: (1, b) } => if b { 1 } else { 2 }, _ => 3, }
`),
    { ok: true },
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
    "pattern/c101-dec-wrong-scale-reject",
    "pattern",
    wrapMod(`
import Core.Decimal
pub fn f(x: Decimal53(2)) -> Int = match x { 0.5d => 1, _ => 2, }
`),
    { ok: false, code: "PatternTypeMismatch" },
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
    "pattern/c101-dec-dom-right-scale-ok",
    "pattern",
    wrapMod(`
import Core.Decimal
domain Price = Decimal53(2) in 0.00d..=10.00d
pub fn f(x: Price) -> Int = match x { 5.00d => 1, _ => 2, }
`),
    { ok: true },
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
    "pattern/c101-errorset-shared-adt-payload-ok",
    "pattern",
    wrapMod(`
pub type Color = | Red | Blue
pub error E1 = | A(Color)
pub error E2 = | B(Color)
fn boom(n: Int) -> Int fails { E1, E2 } = { if n > 0 { fail E1.A(Color.Red) } else { fail E2.B(Color.Blue) } }
pub fn f(n: Int) -> Int = try { boom(n: n)? } catch { E1.A(Color.Red) => 1, E1.A(Color.Blue) => 2, E2.B(Color.Red) => 3, E2.B(Color.Blue) => 4, }
`),
    { ok: true },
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
    "opaque/c101-fold-named-static-text-ret-pipe-ok",
    "opaque",
    wrapMod(`
import Core.Array
fn g(a: Text, v: Text) -> StaticText = "x"
pub fn f(s: Text) -> StaticText = [s] |> Array.fold(init: "a", step: g)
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
    "pattern/c102-tup-or-nonrec-reject",
    "pattern",
    wrapMod(`pub fn f(c: Bool, n: Int) -> Int = match (c, n) { (true, v) | (false, { x: v }) => v, }`),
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
    "pattern/c102-struct-or-closed-rest-reject",
    "pattern",
    wrapMod(`
pub type C = | Red | Blue
pub struct S { n: Int, c: C }
pub fn f(s: S) -> Int = match s { S { n: 1, c: Red } | S { n: 2, .. } => 10, _ => 2, }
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
    "pattern/c102-astra-r1-adt-rec-rest-ok",
    "pattern",
    wrapMod(`
pub type C = | A | B
pub type T = | W({ c: C, x: Int })
pub fn f(t: T) -> Int = match t { W({ x, .. }) => x, }
`),
    { ok: true },
  );
  add(
    "pattern/c102-neon-nb1-let-rec-wild-ok",
    "pattern",
    wrapMod(`
pub type C = | A | B
pub fn f(r: { n: Int, c: C }) -> Int = { let { n, c: _ } = r
  n }
`),
    { ok: true },
  );
  add(
    "pattern/c102-neon-nb1-let-struct-rest-ok",
    "pattern",
    wrapMod(`
pub type C = | A | B
pub struct S { n: Int, c: C }
pub fn f(s: S) -> Int = { let S { n, .. } = s
  n }
`),
    { ok: true },
  );
  add(
    "pattern/c102-row-65-fields-color-ok",
    "pattern",
    wrapMod(`
pub type Color = | Red | Blue
pub struct Row { ${c102RowFields}, status: Color }
pub fn f(r: Row) -> Int = match r { Row { ${c102RowPat}, status: Color.Red } => 1, Row { ${c102RowPat}, status: Color.Blue } => 2, }
`),
    { ok: true },
  );
  add(
    "pattern/c102-rec-64-fields-bool-ok",
    "pattern",
    wrapMod(`pub fn f(n: Int, z: Bool) -> Int = match { ${c102Rec64Fields}, z: z } { { ${c102Rec64Pat}, z: true } => 1, { ${c102Rec64Pat}, z: false } => 2, }`),
    { ok: true },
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
    "pattern/c102-cross-col-ctor-reject",
    "pattern",
    wrapMod(`
pub type C = | A | B
pub fn f(n: Int) -> Int = match (C.B, n) { (B, A) => 3, (A, _) => 4, (B, _) => 5, }
`),
    { ok: false, code: "PatternTypeMismatch" },
  );
  add(
    "pattern/c102-cross-col-qual-ctor-reject",
    "pattern",
    wrapMod(`
pub type C = | A | B
pub fn f(n: Int) -> Int = match (C.B, n) { (B, C.A) => 3, (A, _) => 4, (B, _) => 5, }
`),
    { ok: false, code: "PatternTypeMismatch" },
  );
  add(
    "pattern/c102-tup-rm-int-exh-ok",
    "pattern",
    wrapMod(`
import Core.Decimal
pub fn f(m: RoundingMode, n: Int) -> Int = match (m, n) { (HalfEven, _) => 1, (Floor, _) => 2, (Ceil, _) => 3, (Trunc, _) => 4, }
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
    "pattern/c102-box-rm-exh-ok",
    "pattern",
    wrapMod(`
import Core.Decimal
pub struct Box(a) { m: a }
pub fn f(b: Box(RoundingMode)) -> Int = match b { Box { m: HalfEven } => 1, Box { m: Floor } => 2, Box { m: Ceil } => 3, Box { m: Trunc } => 4, }
`),
    { ok: true },
  );
  add(
    "pattern/c102-tup-outcome-int-exh-ok",
    "pattern",
    wrapMod(`
pub error E = | Bad
pub fn f(o: Outcome(Int, E), n: Int) -> Int = match (o, n) { (Ok(x), _) => x, (Fail(E.Bad), _) => 0, }
`),
    { ok: true },
  );
  add(
    "pattern/c102-ensures-tup-outcome-bool-ok",
    "pattern",
    wrapMod(`
pub error E = | Bad
pub fn f(n: Int) -> Int fails E = n
summary rule "result" for f {
  match outcome {
    Ok(value) => match (value, true) { (x, _) => x == n, },
    Fail(E.Bad) => true,
  }
}
`),
    { ok: true },
  );
  add(
    "pattern/c102-box-outcome-exh-ok",
    "pattern",
    wrapMod(`
pub error E = | Bad
pub struct Box(a) { v: a }
pub fn f(b: Box(Outcome(Int, E))) -> Int = match b { Box { v: Ok(x) } => x, Box { v: Fail(E.Bad) } => 0, }
`),
    { ok: true },
  );
  add(
    "pattern/c102-rm-precedence-let-ok",
    "pattern",
    wrapMod(`
import Core.Decimal
pub type Dir = | Ceil | Floor
pub fn f() -> RoundingMode = { let m: RoundingMode = Ceil
  m }
`),
    { ok: true },
  );
  add(
    "pattern/c102-rm-precedence-div-ok",
    "pattern",
    wrapMod(`
import Core.Decimal
pub type Dir = | Ceil | Floor
pub fn f(a: Decimal53(2), b: Decimal53(2)) -> Decimal53(2) = Decimal.div(a, divisor: b, to: 2, round: Ceil)
`),
    { ok: true },
  );
  add(
    "pattern/c102-dec-neg-zero-or-overlap-reject",
    "pattern",
    wrapMod(`
import Core.Decimal
pub fn f(x: Decimal53(2)) -> Int = match x { 0.00d | -0.00d => 1, _ => 2, }
`),
    { ok: false, code: "OverlappingOrPattern" },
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
  add(
    "pattern/c102-dec-leading-zero-overlap-reject",
    "pattern",
    wrapMod(`
import Core.Decimal
pub fn f(x: Decimal53(2)) -> Int = match x { 0.50d | 00.50d => 1, _ => 2, }
`),
    { ok: false, code: "OverlappingOrPattern" },
  );
  add(
    "pattern/c102-neon-nb4-struct-bool-unreach-reject",
    "pattern",
    wrapMod(`
pub struct Box(a) { val: a }
pub fn f(b: Box(Bool)) -> Int = match b { Box { val: true } => 1, Box { val: false } => 2, _ => 3, }
`),
    { ok: false, code: "UnreachablePattern" },
  );

  // --- Commit 103 (#1656): RoundingMode qualifier/owner filter, nested Outcome dedup, dec_pat_fits_bounds canonical/unnarrowed, Outcome payload inside_adt_payload, 4096-field iterative skip ---
  add(
    "pattern/c103-bogus-ceil-reject",
    "pattern",
    wrapMod(`
import Core.Decimal
pub fn f(m: RoundingMode) -> Int = match m { Bogus.Ceil => 1, Floor => 2, HalfEven => 3, Trunc => 4, }
`),
    { ok: false, code: "UnknownPatternConstructor" },
  );
  add(
    "pattern/c103-dir-floor-reject",
    "pattern",
    wrapMod(`
import Core.Decimal
pub type Dir = | Floor(Int) | Ceil
pub fn f(m: RoundingMode) -> Int = match m { Dir.Floor => 1, _ => 2, }
`),
    { ok: false, code: "UnknownPatternConstructor" },
  );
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
    "pattern/c103-rm-floor-with-user-dir-ok",
    "pattern",
    wrapMod(`
import Core.Decimal
pub type Dir = | Floor(Int) | Ceil
pub fn f(m: RoundingMode) -> Int = match m { RoundingMode.HalfEven => 1, RoundingMode.Floor => 2, RoundingMode.Ceil => 3, RoundingMode.Trunc => 4, }
`),
    { ok: true },
  );
  add(
    "pattern/c103-core-rm-floor-with-user-dir-ok",
    "pattern",
    wrapMod(`
import Core.Decimal
pub type Dir = | Floor(Int) | Ceil
pub fn f(m: RoundingMode) -> Int = match m { Core.RoundingMode.HalfEven => 1, Core.RoundingMode.Floor => 2, Core.RoundingMode.Ceil => 3, Core.RoundingMode.Trunc => 4, }
`),
    { ok: true },
  );
  add(
    "pattern/c103-ensures-ret-outcome-ok",
    "pattern",
    wrapMod(`
pub error E = | X
pub fn g(n: Int) -> Outcome(Int, E) = Ok(n)
summary rule "result" for g {
  match outcome { Ok(_) => true, Fail(_) => true, }
}
`),
    { ok: true },
  );
  add(
    "pattern/c103-nested-outcome-match-ok",
    "pattern",
    wrapMod(`
pub error E = | X
pub fn f(o: Outcome(Outcome(Int, E), E)) -> Int = match o { Ok(Ok(x)) => x, Ok(Fail(E.X)) => 1, Fail(E.X) => 2, }
`),
    { ok: true },
  );
  add(
    "pattern/c103-nested-outcome-match-nonexh-reject",
    "pattern",
    wrapMod(`
pub error E = | X
pub fn f(o: Outcome(Outcome(Int, E), E)) -> Int = match o { Ok(Ok(x)) => x, Fail(E.X) => 2, }
`),
    { ok: false, code: "NonExhaustiveMatch" },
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
    "pattern/c103-dec-dom-01-50-oob-reject",
    "pattern",
    wrapMod(`
import Core.Decimal
domain P = Decimal53(2) in 0.00d..=1.00d
pub fn f(x: P) -> Int = match x { 01.50d => 1, _ => 2, }
`),
    { ok: false, code: "PatternTypeMismatch" },
  );
  add(
    "pattern/c103-dec-dom-unnarrowed-ok",
    "pattern",
    wrapMod(`
import Core.Decimal
domain P = Decimal53(2) in 0.00d..=1.00d
pub fn f(x: P) -> Int = match x + x { 1.50d => 1, _ => 2, }
`),
    { ok: true },
  );
  add(
    "pattern/c103-outcome-ok-rec-rest-ok",
    "pattern",
    wrapMod(`
pub type C = | A | B
pub error E = | Bad
pub fn f(o: Outcome({ c: C, x: Int }, E)) -> Int = match o { Ok({ x, .. }) => x, Fail(E.Bad) => 0, }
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
    "pattern/record-rest-or-overlap",
    "pattern",
    wrapMod(`
pub fn f(r: { a: Int, b: Int }) -> Int = {
  match r {
    { a: 1, .. } | { b: 2, .. } => 1,
    _ => 0,
  }
}
`),
    { ok: false, code: "OverlappingOrPattern" },
  );

  add(
    "pattern/record-rest-or-disjoint",
    "pattern",
    wrapMod(`
pub fn f(r: { a: Int, b: Int }) -> Int = {
  match r {
    { a: 1, .. } | { a: 2, .. } => 1,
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
    "type/nested-outcome-ok-fail",
    "type",
    wrapMod(`
pub error E =
  | A
  | B
pub fn f() -> Outcome(Outcome(Int, E), E) = {
  Ok(Fail(E.A))
}
`),
    { ok: true },
  );

  add(
    "type/outcome-bigint-domain-ok",
    "type",
    wrapMod(`
pub domain D = Int in 0..=10
pub error E =
  | A
pub fn f1() -> Outcome(BigInt, E) = {
  Ok(5)
}
pub fn f2() -> Outcome(D, E) = {
  Ok(5)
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

// =============================================================================
// Comparison & CLI
// =============================================================================

function compareTc(tc: TcCase, actual: DiffTcRes, strictCode: boolean): string | null {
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
    if (strictCode && exp.code && !actual.diagnostics.some((d) => d.code === exp.code)) {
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

function main(): void {
  const args = process.argv.slice(2);
  let selfCheck = false;
  let strictCode = false;
  let binPath: string | null = null;

  for (const a of args) {
    if (a === "--self-check") selfCheck = true;
    else if (a === "--strict-code") strictCode = true;
    else if (!binPath) binPath = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }

  const cases = buildCases();
  const byGroup: Record<string, number> = {};
  for (const c of cases) byGroup[c.group] = (byGroup[c.group] ?? 0) + 1;

  if (selfCheck) {
    let failures = 0;
    for (const c of cases) {
      if (!c.oracleCheck) continue;
      const o = evalOracle(c);
      if (o.ok !== c.expected.ok) {
        console.error(
          `SELF-CHECK FAIL [${c.id}]: expected ok=${c.expected.ok} (${c.expected.code ?? ""}), oracle returned ${JSON.stringify(o)}`,
        );
        failures++;
      } else if (!c.expected.ok && c.expected.code && o.code !== c.expected.code) {
        console.error(
          `SELF-CHECK FAIL [${c.id}]: expected code=${c.expected.code}, oracle returned ${JSON.stringify(o)}`,
        );
        failures++;
      }
    }
    if (failures > 0) process.exit(1);
    console.log(
      JSON.stringify({ status: "SELF_CHECK_OK", totalCases: cases.length, byGroup }, null, 2),
    );
    return;
  }

  if (!binPath) {
    console.error(
      "Usage: bun run compiler/tests/diff_typecheck.ts <path-to-tautc> [--strict-code]",
    );
    console.error("       bun run compiler/tests/diff_typecheck.ts --self-check");
    process.exit(2);
  }

  const started = performance.now();
  let mismatches = 0;
  let maxSingleMs = 0;

  for (const tc of cases) {
    const r = runTautcTc(binPath, tc);
    if (!r.ok) {
      console.error(`RUN FAIL [${tc.id}]: ${r.err}`);
      mismatches++;
      continue;
    }
    if (r.elapsedMs > maxSingleMs) maxSingleMs = r.elapsedMs;
    const err = compareTc(tc, r.res, strictCode);
    if (err !== null) {
      console.error(`MISMATCH [${tc.id}] (${tc.group}): ${err}`);
      mismatches++;
      continue;
    }
    if (tc.maxElapsedMs !== undefined && r.elapsedMs > tc.maxElapsedMs) {
      console.error(
        `PERF FAIL [${tc.id}]: took ${r.elapsedMs.toFixed(1)} ms > budget ${tc.maxElapsedMs} ms`,
      );
      mismatches++;
    }
  }

  const elapsedMs = performance.now() - started;
  if (mismatches > 0) {
    console.error(`FAIL: ${mismatches}/${cases.length} cases failed (${elapsedMs.toFixed(1)} ms)`);
    process.exit(1);
  }
  console.log(
    JSON.stringify(
      {
        status: "PASS",
        totalCases: cases.length,
        byGroup,
        strictCode,
        maxSingleMs: Number(maxSingleMs.toFixed(1)),
        elapsedMs: Number(elapsedMs.toFixed(1)),
      },
      null,
      2,
    ),
  );
}

main();
