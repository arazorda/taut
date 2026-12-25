import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseModule } from "../src/parser.ts";
import {
  type DecisionLeaf,
  type DecisionTree,
  type PatternErrorCode,
  PatternCompileError,
  compileMatch,
} from "../src/patterns.ts";
import {
  type TypeErrorCode,
  TautTypeError,
  typecheckModule,
  typecheckProgram,
} from "../src/typecheck.ts";

const CORES_DIR = resolve(import.meta.dir, "../../0b-verify/cores");

function readCore(name: string): string {
  return readFileSync(resolve(CORES_DIR, `${name}.tt`), "utf8");
}

function wrapModule(body: string, header = "module Test.Mod\nlevel L3\nrealm shared\n"): string {
  return `${header}\n${body}\n`;
}

function checkSrc(src: string) {
  return typecheckModule(parseModule(src));
}

function expectTypeError(fn: () => unknown, code: TypeErrorCode | PatternErrorCode): void {
  try {
    fn();
  } catch (err) {
    if (err instanceof TautTypeError || err instanceof PatternCompileError) {
      expect(err.code).toBe(code);
      expect(err.span.start.line).toBeGreaterThanOrEqual(1);
      return;
    }
    throw err;
  }
  throw new Error(`Expected error code '${code}', but typechecking succeeded`);
}

function collectLeaves(tree: DecisionTree, out: DecisionLeaf[] = []): DecisionLeaf[] {
  if (tree.kind === "Leaf") {
    out.push(tree);
  } else if (tree.kind === "Switch") {
    for (const b of tree.branches) collectLeaves(b.subtree, out);
    if (tree.defaultBranch !== null) collectLeaves(tree.defaultBranch, out);
  }
  return out;
}

// ============================================================================
// 1. All 3 Phase 0B v3.3 Decision Cores
// ============================================================================

describe("Phase 0B v3.3 cores typechecking", () => {
  test("typechecks Billing.Ledger (ledger.tt) with domain narrowings & decision tree", () => {
    const checked = checkSrc(readCore("ledger"));
    expect(checked.iface.moduleName).toBe("Billing.Ledger");
    expect(checked.iface.domains.get("Usd")?.hasZero).toBe(true);
    expect(checked.fnSigs.size).toBe(1);
    // `ensures match outcome { ... }` compiles into a decision tree
    expect(checked.compiledMatches.size).toBe(1);
    // `from.balance - amount` and `to.balance + amount` narrow `Usd~` -> `Usd`
    expect(checked.narrowings.length).toBeGreaterThanOrEqual(2);
    expect(checked.narrowings.every((n) => n.targetDomain.name === "Usd")).toBe(true);
  });

  test("typechecks Inventory.Reserve (inventory.tt) with StockRow invariant & narrowings", () => {
    const checked = checkSrc(readCore("inventory"));
    expect(checked.iface.moduleName).toBe("Inventory.Reserve");
    expect(checked.iface.domains.get("Units")?.hasZero).toBe(true);
    expect(checked.iface.domains.get("Version")?.hasZero).toBe(true);
    expect(checked.compiledMatches.size).toBe(1);
    expect(checked.narrowings.length).toBeGreaterThanOrEqual(3);
  });

  test("typechecks Billing.Invoice (invoice.tt) with Array.fold invariant, Decimal.mul & RHS->LHS literals", () => {
    const checked = checkSrc(readCore("invoice"));
    expect(checked.iface.moduleName).toBe("Billing.Invoice");
    // Qty = Int in 1..=10_000 does NOT contain 0
    expect(checked.iface.domains.get("Qty")?.hasZero).toBe(false);
    expect(checked.iface.domains.get("InvoiceUsd")?.hasZero).toBe(true);
    // `ensures match outcome { Ok(t) => ..., Fail(_) => false, }` compiles with Outcome(InvoiceTotals, Never)
    expect(checked.compiledMatches.size).toBe(1);
    const compiled = [...checked.compiledMatches.values()][0]!;
    expect(compiled.inContract).toBe(true);
    const leaves = collectLeaves(compiled.tree);
    expect(leaves).toHaveLength(2);
  });
});

// ============================================================================
// 2. Shared Typed Pattern Decision Tree (patterns.ts)
// ============================================================================

describe("Shared typed pattern decision tree", () => {
  test("emits separate per-alternative leaves for or-patterns without merging disjuncts", () => {
    const checked = checkSrc(
      wrapModule(`
pub type Item =
  | A { n: Int }
  | B { n: Int }
  | C

pub fn eval_item(x: Item) -> Int
  uses {}
= {
  match x {
    A { n } | B { n } => 100 / n,
    C => 0,
  }
}
`),
    );

    expect(checked.compiledMatches.size).toBe(1);
    const compiled = [...checked.compiledMatches.values()][0]!;
    const leaves = collectLeaves(compiled.tree);
    expect(leaves).toHaveLength(3);

    const arm0Leaves = leaves.filter((l) => l.armIndex === 0);
    expect(arm0Leaves).toHaveLength(2);
    expect(arm0Leaves.map((l) => l.altIndex).sort()).toEqual([0, 1]);

    // Each alternative leaf binds `n` via its own distinct variant AccessPath
    const paths = arm0Leaves.map((l) => l.bindings[0]!.path);
    expect(paths).toContainEqual({ kind: "CtorField", parent: { kind: "Root" }, variant: "A", field: "n" });
    expect(paths).toContainEqual({ kind: "CtorField", parent: { kind: "Root" }, variant: "B", field: "n" });
  });

  test("marks `unreachable` arms explicitly on every or-pattern alternative leaf", () => {
    const checked = checkSrc(
      wrapModule(`
pub type Phase = | Ready | Running | Done
pub fn f(p: Phase) -> Int = {
  match p {
    Ready => 1,
    Running | Done => unreachable,
  }
}
`),
    );
    const compiled = [...checked.compiledMatches.values()][0]!;
    const leaves = collectLeaves(compiled.tree);
    const unreach = leaves.filter((l) => l.isUnreachable);
    expect(unreach).toHaveLength(2);
    expect(unreach.map((l) => l.altIndex).sort()).toEqual([0, 1]);
  });

  test("rejects overlapping or-patterns within a single arm", () => {
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type T = | A { id: Int } | B
pub fn f(x: T) -> Int = {
  match x {
    A { .. } | A { id: 1 } => 0,
    B => 1,
  }
}
`),
        ),
      "OverlappingOrPattern",
    );

    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn f(n: Int) -> Int = {
  match n {
    0 | 0 => 1,
    _ => 2,
  }
}
`),
        ),
      "OverlappingOrPattern",
    );
  });

  test("rejects mismatched or-pattern variable names and declared types (incl. narrowed vs unnarrowed)", () => {
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type T = | A(Int) | B(Int)
pub fn f(x: T) -> Int = {
  match x {
    A(a) | B(b) => a,
  }
}
`),
        ),
      "OrPatternBindingMismatch",
    );

    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type T = | A(Int) | B(Text)
pub fn f(x: T) -> Int = {
  match x {
    A(v) | B(v) => 0,
  }
}
`),
        ),
      "OrPatternTypeMismatch",
    );

    // Narrowed `Usd` vs unnarrowed `Usd~` in an or-pattern MUST fail strict type equality
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn f(a: Usd, b: Usd) -> Int = {
  let raw = a - b
  match (a, raw) {
    (x, 0.00d) | (0.00d, x) => 1,
    _ => 0,
  }
}
`),
        ),
      "OrPatternTypeMismatch",
    );
  });

  test("rejects `_` and catch-all variables on closed ADTs/errors via resolved scrutinee type (#25)", () => {
    // Single-arm `match s { _ => 0 }` has NO constructor arms — only resolved type catches it!
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type Color = | Red | Blue
pub fn f(c: Color) -> Int = {
  match c {
    _ => 0,
  }
}
`),
        ),
      "WildcardOnAdtForbidden",
    );

    // Single-arm catch-all variable `match c { other => 0 }` on closed ADT
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type Color = | Red | Blue
pub fn f(c: Color) -> Int = {
  match c {
    other => 0,
  }
}
`),
        ),
      "WildcardOnAdtForbidden",
    );

    // Same-named variant in an `open type` MUST NOT exempt a closed ADT!
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub open type OpenWire = | Active | Inactive
pub type ClosedStatus = | Active | Closed
pub fn f(s: ClosedStatus) -> Int = {
  match s {
    Active => 1,
    _ => 0,
  }
}
`),
        ),
      "WildcardOnAdtForbidden",
    );

    // Imported `open type` wire enum IS allowed to match `_` (single `_` arm passes parser and tests resolved `AdtTy.isOpen`)
    const mOpen = parseModule(`module Wire.Types
level L1
realm shared
pub open type WireStatus = | Active | Inactive
`);
    const mUser = parseModule(`module Wire.Consumer
level L1
realm shared
import Wire.Types
pub fn code(s: Types.WireStatus) -> Int = {
  match s {
    _ => 0,
  }
}
`);
    const prog = typecheckProgram([mOpen, mUser]);
    expect(prog.modules.size).toBe(2);

    // Also verify closed imported ADT rejects single `_` arm
    const mClosed = parseModule(`module Closed.Types
level L1
realm shared
pub type ClosedStatus = | Active | Inactive
`);
    const mBadUser = parseModule(`module Closed.Consumer
level L1
realm shared
import Closed.Types
pub fn code(s: Types.ClosedStatus) -> Int = {
  match s {
    _ => 0,
  }
}
`);
    expectTypeError(() => typecheckProgram([mClosed, mBadUser]), "WildcardOnAdtForbidden");
  });

  test("enforces exhaustiveness and per-alternative reachability; `{ .. }` ignores payload fields only", () => {
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub error E = | A { x: Int } | B | C
pub fn f(e: E) -> Int = {
  match e {
    A { .. } => 1,
    B => 2,
  }
}
`),
        ),
      "NonExhaustiveMatch",
    );

    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn f(n: Int) -> Int = {
  match n {
    0 => 1,
    1 => 2,
  }
}
`),
        ),
      "NonExhaustiveMatch",
    );

    // Redundant arm / unreachable alternative
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn f(n: Int) -> Int = {
  match n {
    _ => 1,
    0 => 2,
  }
}
`),
        ),
      "UnreachablePattern",
    );
  });
});

// ============================================================================
// 3. Nominal Domains, Unnarrowed Intermediates & Exact Decimal Rules (§3.2)
// ============================================================================

describe("Nominal domains & exact decimal typing", () => {
  test("forbids mixing Usd with Eur or raw Decimal53(2) in BOTH code and contracts", () => {
    // Code: Usd + Eur
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub domain Eur = Decimal53(2) in 0.00d..=100.00d
pub fn bad(a: Usd, b: Eur) -> Usd = { a + b }
`),
        ),
      "DomainMismatch",
    );

    // Contract: Usd == Eur
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub domain Eur = Decimal53(2) in 0.00d..=100.00d
pub fn bad(a: Usd, b: Eur) -> Bool
  requires a == b
= { true }
`),
        ),
      "DomainMismatch",
    );

    // Code: Usd + raw Decimal53(2)
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn bad(a: Usd, raw: Decimal53(2)) -> Usd = { a + raw }
`),
        ),
      "DomainMismatch",
    );

    // Contract: Usd + raw Decimal53(2)
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn bad(a: Usd, raw: Decimal53(2)) -> Bool
  requires a == raw
= { true }
`),
        ),
      "DomainMismatch",
    );

    // Unnarrowed `Usd~` cannot leak into `Eur` or raw `Decimal53(2)`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub domain Eur = Decimal53(2) in 0.00d..=100.00d
pub fn bad(a: Usd, b: Usd) -> Eur = {
  let diff = a - b
  diff
}
`),
        ),
      "DomainMismatch",
    );
  });

  test("preserves unnarrowed D~ on unannotated let and narrows at annotated let / return / field", () => {
    const checked = checkSrc(
      wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn adjust(a: Usd, b: Usd, c: Usd) -> Usd = {
  let mid = a - b
  let narrowed: Usd = mid + c
  narrowed
}
`),
    );
    // Only `mid + c` -> `narrowed: Usd` narrows; `mid = a - b` stays unnarrowed `Usd~`!
    expect(checked.narrowings).toHaveLength(1);
    expect(checked.narrowings[0]!.targetDomain.name).toBe("Usd");
  });

  test("exposes .zero ONLY when 0 in lo..=hi and rejects invalid scales / direct decimal * or /", () => {
    // Qty = 1..=10 has NO .zero
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Qty = Int in 1..=10
pub fn z() -> Qty = { Qty.zero }
`),
        ),
      "DomainHasNoZero",
    );

    // Units = 0..=10 and Temp = -5..=5 DO have .zero
    const ok = checkSrc(
      wrapModule(`
pub domain Units = Int in 0..=10
pub domain Temp = Int in -5..=5
pub fn zeros() -> (Units, Temp) = { (Units.zero, Temp.zero) }
`),
    );
    expect(ok.fnSigs.size).toBe(1);

    // Direct `*` on decimal domain forbidden
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn bad(a: Usd, b: Usd) -> Usd = { a * b }
`),
        ),
      "DecimalOperatorForbidden",
    );

    // Decimal.mul with invalid `to: 7` scale
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Decimal
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn bad(a: Usd, b: Usd) -> Decimal53(2) = {
  Decimal.mul(a, b, to: 7, round: HalfEven)
}
`),
        ),
      "InvalidDecimalScale",
    );

    // Decimal.div requires named `divisor:` label
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Decimal
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn bad(a: Usd, b: Usd) -> Decimal53(2) = {
  Decimal.div(a, b, to: 2, round: HalfEven)
}
`),
        ),
      "ArgumentOrderOrLabelMismatch",
    );

    // Out-of-bounds literal at narrowing point
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Qty = Int in 1..=10
pub fn bad() -> Qty = { 0 }
`),
        ),
      "InvalidLiteralBounds",
    );

    // Scale mismatch on literal
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn bad(a: Usd) -> Bool = { 0.000d <= a }
`),
        ),
      "ScaleMismatch",
    );
  });
});

// ============================================================================
// 4. Opaque Type Encapsulation & Fail-Closed Realm DAG
// ============================================================================

describe("Opaque encapsulation & fail-closed realm DAG", () => {
  test("enforces opaque type encapsulation outside defining module while allowing Eq", () => {
    const mDef = parseModule(`module Auth.Id
level L3
realm shared
import Core.Text

pub opaque type AccountId = Text
  invariant !Text.is_empty(self)

pub fn same(a: AccountId, b: AccountId) -> Bool = { a == b }
`);
    const mGood = parseModule(`module Auth.Good
level L3
realm shared
import Auth.Id

pub fn equal_ids(a: Id.AccountId, b: Id.AccountId) -> Bool = { a == b }
`);
    const okProg = typecheckProgram([mDef, mGood]);
    expect(okProg.modules.size).toBe(2);

    // External module trying to pass opaque AccountId to Text.is_empty must fail!
    const mBad = parseModule(`module Auth.Bad
level L3
realm shared
import Core.Text
import Auth.Id

pub fn leak(a: Id.AccountId) -> Bool = { Text.is_empty(a) }
`);
    expectTypeError(() => typecheckProgram([mDef, mBad]), "OpaqueTypeEncapsulated");
  });

  test("enforces fail-closed realm import matrix and detects import cycles", () => {
    const shared = parseModule("module App.Shared\nlevel L1\nrealm shared\npub let x: Int = 1\n");
    const server = parseModule("module App.Server\nlevel L1\nrealm server\npub let y: Int = 2\n");
    const omitted = parseModule("module App.Internal\nlevel L1\npub let z: Int = 3\n");
    const client = parseModule("module App.Client\nlevel L1\nrealm client\nimport App.Shared\npub let c: Int = Shared.x\n");

    expect(typecheckProgram([shared, server, omitted, client]).modules.size).toBe(4);

    // client -> server forbidden
    const badClientServer = parseModule(
      "module App.BadClient1\nlevel L1\nrealm client\nimport App.Server\npub let v: Int = Server.y\n",
    );
    expectTypeError(() => typecheckProgram([server, badClientServer]), "RealmImportViolation");

    // client -> omitted-realm forbidden (omitted fails closed as non-client-importable!)
    const badClientOmitted = parseModule(
      "module App.BadClient2\nlevel L1\nrealm client\nimport App.Internal\npub let v: Int = Internal.z\n",
    );
    expectTypeError(() => typecheckProgram([omitted, badClientOmitted]), "RealmImportViolation");

    // shared -> server forbidden
    const badSharedServer = parseModule(
      "module App.BadShared\nlevel L1\nrealm shared\nimport App.Server\npub let v: Int = Server.y\n",
    );
    expectTypeError(() => typecheckProgram([server, badSharedServer]), "RealmImportViolation");

    // server -> client forbidden
    const badServerClient = parseModule(
      "module App.BadServer\nlevel L1\nrealm server\nimport App.Client\npub let v: Int = Client.c\n",
    );
    expectTypeError(() => typecheckProgram([shared, client, badServerClient]), "RealmImportViolation");

    // Import cycle A -> B -> A forbidden
    const cycA = parseModule("module Cyc.A\nlevel L1\nrealm shared\nimport Cyc.B\n");
    const cycB = parseModule("module Cyc.B\nlevel L1\nrealm shared\nimport Cyc.A\n");
    expectTypeError(() => typecheckProgram([cycA, cycB]), "ImportCycle");
  });
});

// ============================================================================
// 5. Named Args, @commutative, Effects, Failures & Security Rules
// ============================================================================

describe("Named arguments, @commutative, fails/uses & adversarial checks", () => {
  test("rejects two same-type positional params without @commutative; enforces labels & decl order", () => {
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn sub(_ a: Int, _ b: Int) -> Int = { a - b }
`),
        ),
      "SameTypePositionalRequiresCommutative",
    );

    // With `@commutative` -> allowed; different types -> allowed; pipe `|>` supplies first param
    const ok = checkSrc(
      wrapModule(`
@commutative
pub fn add(_ a: Int, _ b: Int) -> Int = { a + b }
pub fn index_of(_ xs: Array(Int), _ i: Int) -> Int = { xs[i] }
pub fn scale(base: Int, factor: Int) -> Int = { base * factor }
pub fn use_all() -> Int = {
  let s = add(1, 2)
  s |> scale(factor: 3)
}
`),
    );
    expect(ok.fnSigs.size).toBe(4);

    // Missing label
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn f(a: Int, b: Int) -> Int = { a + b }
pub fn g() -> Int = { f(1, b: 2) }
`),
        ),
      "MissingArgumentLabel",
    );

    // Wrong argument order
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn f(a: Int, b: Int) -> Int = { a + b }
pub fn g() -> Int = { f(b: 2, a: 1) }
`),
        ),
      "ArgumentOrderOrLabelMismatch",
    );
  });

  test("enforces explicit `?` / `try catch` for `fails`, capability subset for `uses`, and pure contracts", () => {
    // Calling `fails` fn without `?` or `try ... catch`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub error E = | Boom
pub fn risky() -> Int fails E = { fail Boom }
pub fn caller() -> Int fails E = { risky() }
`),
        ),
      "UnhandledFailure",
    );

    // Propagating `?` when caller omits error from `fails`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub error E = | Boom
pub fn risky() -> Int fails E = { fail Boom }
pub fn caller() -> Int = { risky()? }
`),
        ),
      "UnhandledFailure",
    );

    // Valid `?` propagation AND valid `try ... catch`
    const ok = checkSrc(
      wrapModule(`
pub error E = | Boom
pub fn risky() -> Int fails E = { fail Boom }
pub fn prop() -> Int fails E = { risky()? }
pub fn handled() -> Int = {
  try risky() catch {
    Boom => 0,
  }
}
`),
    );
    expect(ok.fnSigs.size).toBe(3);

    // Missing capability in `uses`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn now() -> Int uses { Clock } = { 0 }
pub fn pure_caller() -> Int uses {} = { now() }
`),
        ),
      "MissingCapability",
    );

    // Impure call inside `requires` contract
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn now() -> Int uses { Clock } = { 0 }
pub fn f(x: Int) -> Int
  requires x > now()
= { x }
`),
        ),
      "ImpureContractExpr",
    );
  });

  test("rejects misplaced fold invariant, variable shadowing, and Eq/Ord on Float64/Secret", () => {
    // Misplaced `invariant (...) => ...` outside `Array.fold` (#25)
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn foo(_ x: Int) -> Int = { x }
pub fn bad() -> Int = { foo(invariant (i, acc) => true) }
`),
        ),
      "MisplacedFoldInvariant",
    );

    // Variable shadowing forbidden (§2.2.1)
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn bad(x: Int) -> Int = {
  let x = 2
  x
}
`),
        ),
      "VariableShadowingForbidden",
    );

    // Float64 has no Eq or Ord (§3.2)
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn bad(a: Float64, b: Float64) -> Bool = { a == b }
`),
        ),
      "NonEqType",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn bad(a: Float64, b: Float64) -> Bool = { a < b }
`),
        ),
      "NonOrdType",
    );

    // Secret(a) and structs containing Float64/Secret have no Eq
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn bad(a: Secret(Text), b: Secret(Text)) -> Bool = { a == b }
`),
        ),
      "NonEqType",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub struct S { x: Float64, }
pub fn bad(a: S, b: S) -> Bool = { a == b }
`),
        ),
      "NonEqType",
    );

    // Top-level `let` cannot propagate `?`, call `uses { ... }` fns, or `.await`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub error E = | Boom
pub fn risky() -> Int fails E = { fail Boom }
pub let bad: Int = risky()?
`),
        ),
      "UnhandledFailure",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn now() -> Int uses { Clock } = { 0 }
pub let bad: Int = now()
`),
        ),
      "MissingCapability",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub let bad: Int = 1.await
`),
        ),
      "MissingCapability",
    );
  });

  test("fixes #31: lambda effects/unordered sets, .await?/(call())?, pipe on built-ins, opaque ops, let patterns, rep bounds, minor disambiguation", () => {
    // 1. Lambda `fails`/`uses` + unordered set equality on Fn types
    const lamOk = checkSrc(
      wrapModule(`
pub error E1 = | A
pub error E2 = | B
pub fn run_cb(cb: fn(Int) -> Int fails { E1, E2 } uses { Clock, Db }) -> Int
  fails { E2, E1 }
  uses { Db, Clock }
= {
  cb(1)?
}
pub fn tick() -> Int uses { Clock } = { 1 }
pub fn use_cb() -> Int fails { E1, E2 } uses { Clock, Db } = {
  let f: fn(Int) -> Int fails { E2, E1 } uses { Db, Clock } = fn(x) => {
    let t = tick()
    x + t
  }
  run_cb(cb: f)?
}
`),
    );
    expect(lamOk.fnSigs.size).toBe(3);

    // 2. `.await?`, `(risky())?`, `try { risky()? } catch`, and reject `42?`
    const propOk = checkSrc(
      wrapModule(`
pub error E = | Boom
pub struct Res { id: Int, }
pub fn authorize(amount: Int) -> Res fails E uses { Async } = { Res { id: amount } }
pub fn caller() -> Int fails E uses { Async } = {
  let a = authorize(amount: 5).await?.id
  let b = (authorize(amount: 6))?.id
  let c = try { authorize(amount: 7)?.id } catch { Boom => 0, }
  a + b + c
}
`),
    );
    expect(propOk.fnSigs.size).toBe(2);

    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub error E = | Boom
pub fn bad() -> Int fails E = { 42? }
`),
        ),
      "TypeMismatch",
    );

    // 3. Pipe `|>` on Array.fold, Decimal.mul, and Domain.from_decimal (recording narrowing!)
    const pipeChecked = checkSrc(
      wrapModule(`
import Core.Array
import Core.Decimal
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn piped(xs: Array(Int), a: Usd, b: Usd) -> (Int, Usd) = {
  let sum = xs |> Array.fold(init: 0, step: fn(acc, x) => acc + x)
  let prod: Usd = a |> Decimal.mul(b, to: 2, round: HalfEven) |> Usd.from_decimal
  (sum, prod)
}
`),
    );
    expect(pipeChecked.narrowings.length).toBeGreaterThanOrEqual(1);

    // 4. Opaque construction & `<` inside defining module; rejected outside
    const opaqueOk = checkSrc(
      wrapModule(`
import Core.Text
pub opaque type AccountId = Text
  invariant !Text.is_empty(self)
pub opaque type Score = Int
pub fn make_id(raw: Text) -> AccountId = { raw }
pub fn zero_score() -> Score = { 0 }
pub fn lt_score(a: Score, b: Score) -> Bool = { a < b }
`),
    );
    expect(opaqueOk.fnSigs.size).toBe(3);

    // 5. `bindLetPattern` rejects wrong struct name, missing fields without `..`, duplicate fields
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub struct A { id: Int, }
pub struct B { id: Int, }
pub fn bad(a: A) -> Int = {
  let B { id } = a
  id
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub struct Account { id: Int, balance: Int, }
pub fn bad(a: Account) -> Int = {
  let Account { id } = a
  id
}
`),
        ),
      "MissingField",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn bad(r: { x: Int, y: Int }) -> Int = {
  let { x } = r
  x
}
`),
        ),
      "MissingField",
    );
    // With `..` rest it succeeds
    checkSrc(
      wrapModule(`
pub struct Account { id: Int, balance: Int, }
pub fn ok(a: Account) -> Int = {
  let Account { id, .. } = a
  id
}
`),
    );

    // 6. Parametric opaque type `Box(Float64)` still rejects `==`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub opaque type Box(a) = a
pub fn bad(a: Box(Float64), b: Box(Float64)) -> Bool = { a == b }
`),
        ),
      "NonEqType",
    );

    // 8. Unnarrowed domain literals in executable code still enforce base 53-bit rep bounds
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn bad(a: Usd) -> Bool = { a > 99_999_999_999_999.00d }
`),
        ),
      "InvalidLiteralBounds",
    );

    // Minor 1: User ADT with `Trunc` variant resolves cleanly against expected type
    checkSrc(
      wrapModule(`
pub type Mode = | Full | Trunc
pub fn m() -> Mode = { Trunc }
`),
    );

    // Minor 2: Two modules both defining `error E = | Boom` in `fails { A.E, B.E }` disambiguate cleanly
    const modA = parseModule("module Mod.A\nlevel L1\nrealm shared\npub error E = | Boom\npub fn fa() -> Int fails E = { fail Boom }\n");
    const modB = parseModule("module Mod.B\nlevel L1\nrealm shared\npub error E = | Boom\npub fn fb() -> Int fails E = { fail Boom }\n");
    const modC = parseModule(`module Mod.C
level L1
realm shared
import Mod.A
import Mod.B
pub fn both() -> Int = {
  try {
    let x = A.fa()?
    let y = B.fb()?
    x + y
  } catch {
    A.E.Boom => 1,
    B.E.Boom => 2,
  }
}
`);
    expect(typecheckProgram([modA, modB, modC]).modules.size).toBe(3);
  });
});
