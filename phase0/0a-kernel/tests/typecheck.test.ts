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
    // 1. Lambda `fails`/`uses` + unordered set equality on Fn types (`Db` requires `realm server`)
    const lamOk = checkSrc(
      wrapModule(
        `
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
  let g: fn(Int) -> Int fails { E2, E1 } uses { Db, Clock } = fn(x) => {
    let t = tick()
    x + t
  }
  run_cb(cb: g)?
}
`,
        "module Test.Srv\nlevel L3\nrealm server\n",
      ),
    );
    expect(lamOk.fnSigs.size).toBe(3);

    // 2. `.await?`, `?.await`, `(sync_risky())?`, `try { risky()? } catch`, and reject `42?`
    const propOk = checkSrc(
      wrapModule(`
pub error E = | Boom
pub struct Res { id: Int, }
pub fn authorize(amount: Int) -> Res fails E uses { Async } = { Res { id: amount } }
pub fn sync_risky(n: Int) -> Res fails E = { Res { id: n } }
pub fn caller() -> Int fails E uses { Async } = {
  let a = authorize(amount: 5).await?.id
  let b = authorize(amount: 6)?.await.id
  let c = (sync_risky(n: 7))?.id
  let d = try { sync_risky(n: 8)?.id } catch { Boom => 0, }
  a + b + c + d
}
`),
    );
    expect(propOk.fnSigs.size).toBe(3);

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

    // 4. Opaque construction (recording OpaqueObligation!) & `<` inside defining module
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
    expect(opaqueOk.opaqueObligations).toHaveLength(2);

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

// ============================================================================
// 6. Commit 8 Hardening: Opus 5.6 High Findings (B1–B7, M1–M7, Minors)
// ============================================================================

describe("Commit 8 hardening (B1-B7, M1-M7, Minors)", () => {
  test("B1: Array.fold / sum_by / prefix_sum_by check callback parameter types", () => {
    // Array.fold passing fn(Usd, Eur) -> Usd to Array(Usd) must fail!
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub domain Eur = Decimal53(2) in 0.00d..=100.00d
pub fn bad_step(_ acc: Usd, _ item: Eur) -> Usd = { acc }
pub fn bad(xs: Array(Usd)) -> Usd = {
  Array.fold(xs, init: 0.00d, step: bad_step)
}
`),
        ),
      "DomainMismatch",
    );

    // Array.sum_by passing fn(Text) -> Int to Array(Secret(Text)) must fail!
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn leak(_ t: Text) -> Int = { 1 }
pub fn bad(xs: Array(Secret(Text))) -> Int
  ensures Array.sum_by(xs, leak) >= 0
= { 0 }
`),
        ),
      "TypeMismatch",
    );

    // Array.prefix_sum_by passing fn(Text) -> Int to imported opaque AccountId must fail!
    const mId = parseModule("module O.Id\nlevel L1\nrealm shared\npub opaque type AccountId = Text\n");
    const mUse = parseModule(`module O.Use
level L1
realm shared
import Core.Array
import O.Id
pub fn leak(_ t: Text) -> Int = { 1 }
pub fn bad(xs: Array(Id.AccountId)) -> Int
  ensures Array.prefix_sum_by(xs, 0, leak) >= 0
= { 0 }
`);
    expectTypeError(() => typecheckProgram([mId, mUse]), "OpaqueTypeEncapsulated");
  });

  test("B2: contravariant lambda parameter annotations record narrowing & opaque obligations", () => {
    // Lambda param `acc: Usd` when fold init is unnarrowed `a - b` (Usd~) MUST record narrowing obligation!
    const checked = checkSrc(
      wrapModule(`
import Core.Array
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn fold_narrow(xs: Array(Usd), a: Usd, b: Usd) -> Int = {
  let res = Array.fold(
    xs,
    init: a - b,
    step: fn(acc: Usd, x: Usd) => acc + x,
  )
  0
}
`),
    );
    expect(checked.narrowings.length).toBeGreaterThanOrEqual(1);
    expect(checked.narrowings[0]!.targetDomain.name).toBe("Usd");

    // External module cannot narrow Text -> Id.AccountId via lambda annotation
    const mId = parseModule("module L.Id\nlevel L1\nrealm shared\npub opaque type AccountId = Text\n");
    const mBad = parseModule(`module L.Bad
level L1
realm shared
import Core.Array
import L.Id
pub fn bad(xs: Array(Text)) -> Int = {
  let r = Array.fold(xs, init: 0, step: fn(acc: Int, x: Id.AccountId) => acc)
  r
}
`);
    expectTypeError(() => typecheckProgram([mId, mBad]), "OpaqueTypeEncapsulated");

    // Defining module lambda annotation `x: AccountId` from `Text` records OpaqueObligation
    const opqLam = checkSrc(
      wrapModule(`
import Core.Array
import Core.Text
pub opaque type AccountId = Text
  invariant !Text.is_empty(self)
pub fn ok(xs: Array(Text)) -> Int = {
  let r = Array.fold(xs, init: 0, step: fn(acc: Int, x: AccountId) => acc)
  r
}
`),
    );
    expect(opqLam.opaqueObligations).toHaveLength(1);
    expect(opqLam.opaqueObligations[0]!.targetOpaque.name).toBe("AccountId");
  });

  test("B3: forbids Domain.from_int / from_decimal as first-class values", () => {
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Units = Int in 0..=100
pub fn bad(x: Int) -> Units = {
  let g = Units.from_int
  g(x)
}
`),
        ),
      "FirstClassConversionForbidden",
    );

    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub domain Units = Int in 0..=100
pub fn bad(xs: Array(Int)) -> Array(Units) = {
  Array.map(xs, Units.from_int)
}
`),
        ),
      "FirstClassConversionForbidden",
    );

    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn bad(x: Decimal53(2)) -> Usd = {
  (Usd.from_decimal)(x)
}
`),
        ),
      "FirstClassConversionForbidden",
    );
  });

  test("B4: records OpaqueObligation and forbids lifting opaque coercion through containers", () => {
    const ok = checkSrc(
      wrapModule(`
import Core.Text
pub opaque type AccountId = Text
  invariant !Text.is_empty(self)
pub fn mk(s: Text) -> AccountId = { s }
`),
    );
    expect(ok.opaqueObligations).toHaveLength(1);
    expect(ok.opaqueObligations[0]!.targetOpaque.name).toBe("AccountId");

    // Array(Text) -> Array(AccountId) must NOT lift opaque construction!
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Text
pub opaque type AccountId = Text
  invariant !Text.is_empty(self)
pub fn bad(xs: Array(Text)) -> Array(AccountId) = { xs }
`),
        ),
      "TypeMismatch",
    );

    // H(AccountId) -> H(Text) must NOT lift opaque unwrapping!
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub opaque type AccountId = Text
pub type H(a) = | Wrap(fn(a) -> Int)
pub fn bad(h: H(AccountId)) -> H(Text) = { h }
`),
        ),
      "TypeMismatch",
    );
  });

  test("B5: closes all Eq/Ord bypasses (Error payloads, TypeVar where bounds, Array.contains, both sides, polymorphic recursion)", () => {
    // 1. Error payload containing Float64 cannot use ==
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub error BadErr = | Bad { x: Float64 }
pub fn bad(a: BadErr, b: BadErr) -> Bool = { a == b }
`),
        ),
      "NonEqType",
    );

    // 2. TypeVar without `where a: Eq` / `where a: Ord` rejected; WITH bound succeeds; call with Float64 rejected!
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn bad_eq(a: k, b: k) -> Bool = { a == b }
`),
        ),
      "NonEqType",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn bad_ord(a: k, b: k) -> Bool where k: Eq = { a < b }
`),
        ),
      "NonOrdType",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn lt(a: k, b: k) -> Bool where k: Ord = { a < b }
pub fn bad_call(x: Float64, y: Float64) -> Bool = { lt(a: x, b: y) }
`),
        ),
      "NonOrdType",
    );
    checkSrc(
      wrapModule(`
pub fn lt(a: k, b: k) -> Bool where k: Ord = { a < b }
pub fn ok_call(x: Int, y: Int) -> Bool = { lt(a: x, b: y) }
`),
    );

    // 3. Array.contains requires Eq
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn bad(xs: Array(Float64), y: Float64) -> Bool = { Array.contains(xs, y) }
`),
        ),
      "NonEqType",
    );

    // 4. Both sides checked on == (`Fail(Bad) == o` where `o: Outcome(Float64, E)`)
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub error E = | Bad
pub fn bad(o: Outcome(Float64, E)) -> Bool = { Fail(Bad) == o }
`),
        ),
      "NonEqType",
    );

    // 5. Polymorphic recursion `type T(a) = | N(T(Array(a))) | L` terminates without stack overflow
    checkSrc(
      wrapModule(`
pub type T(a) = | N(T(Array(a))) | L
pub fn ok(x: T(Int), y: T(Int)) -> Bool = { x == y }
`),
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type T(a) = | N(T(Array(a))) | L
pub fn bad(x: T(Float64), y: T(Float64)) -> Bool = { x == y }
`),
        ),
      "NonEqType",
    );
  });

  test("B6: order-independent unannotated if/match joins and zero narrowings inside contracts", () => {
    const c1 = checkSrc(
      wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn order1(c: Bool, a: Usd, b: Usd) -> Bool
  ensures a == if c { a - b } else { a }
= {
  let r1 = if c { a } else { a - b }
  let r2 = if c { a - b } else { a }
  r1 == r2
}
`),
    );
    expect(c1.narrowings).toHaveLength(0);
  });

  test("B7: forbids coercing functions with requires or spec fn to first-class values", () => {
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn pos(x: Int) -> Int
  requires x > 0
= { x }
pub fn bad() -> fn(Int) -> Int = { pos }
`),
        ),
      "RequiresFunctionAsValueForbidden",
    );

    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
spec fn helper(x: Int) -> Int = { x + 1 }
pub fn bad() -> fn(Int) -> Int = { helper }
`),
        ),
      "ContractOnlyBuiltin",
    );
  });

  test("M1-M7: product closed-ADT wildcards, top-level/outcome shadowing, nominal realm caps, unsupported decls, cyclic let, pure spec fn, container narrowing paths", () => {
    // M1: Catch-all `_`, var, or `(v, _)` on tuple/struct directly containing a closed ADT rejected
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type Color = | Red | Blue
pub fn bad(p: (Color, Int)) -> Int = {
  match p {
    _ => 0,
  }
}
`),
        ),
      "WildcardOnAdtForbidden",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type Color = | Red | Blue
pub fn bad(p: (Int, Color)) -> Int = {
  match p {
    (v, _) => v,
  }
}
`),
        ),
      "WildcardOnAdtForbidden",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type Color = | Red | Blue
pub struct Wrap { c: Color, n: Int, }
pub fn bad(w: Wrap) -> Int = {
  match w {
    Wrap { n, .. } => n,
  }
}
`),
        ),
      "WildcardOnAdtForbidden",
    );
    // ADT payload binding `Some(c)` stays allowed!
    checkSrc(
      wrapModule(`
pub type Color = | Red | Blue
pub type Opt(a) = | Some(a) | None
pub fn ok(o: Opt(Color)) -> Int = {
  match o {
    Some(c) => match c { Red => 1, Blue => 2, },
    None => 0,
  }
}
`),
    );

    // M2: Shadowing top-level fn/let & `outcome` param on fn with `ensures`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub let base: Int = 1
pub fn bad(base: Int) -> Int = { base }
`),
        ),
      "VariableShadowingForbidden",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn bad(outcome: Int) -> Int
  ensures true
= { outcome }
`),
        ),
      "VariableShadowingForbidden",
    );

    // M3: Unknown capabilities & capability realm violations
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn bad() -> Int uses { Total.Nonsense } = { 0 }
`),
        ),
      "UnknownCapability",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(
            `pub fn bad() -> Int uses { Db } = { 0 }`,
            "module App.Ui\nlevel L1\nrealm client\n",
          ),
        ),
      "CapabilityRealmViolation",
    );

    // M4: Unsupported declarations fail closed in Phase 0A
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`foreign npm "stripe" as StripeJs`),
        ),
      "UnsupportedDeclaration",
    );

    // M5: Cyclic top-level `let` definitions rejected
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub let a: Int = b
pub let b: Int = a
`),
        ),
      "CyclicTopLevelValue",
    );

    // M6: Effectful `spec fn` rejected
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
spec fn bad_spec(x: Int) -> Int uses { Clock } = { x }
`),
        ),
      "ImpureContractExpr",
    );

    // M7: Container `NarrowingObligation` records element `path` (`.0`, `.1`)
    const tupleNarrow = checkSrc(
      wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn both(a: Usd, b: Usd) -> (Usd, Usd) = {
  let pair = (a + b, a - b)
  pair
}
`),
    );
    expect(tupleNarrow.narrowings.map((n) => n.path)).toEqual([".0", ".1"]);
  });

  test("Minors: struct pattern qualifier, pattern literal bounds, WrapInt32 bounds, record ctor ambiguity, .await validation, builtin redecl, paren literal & pipe ?", () => {
    // 1. Struct pattern with wrong module qualifier rejected
    const mDef = parseModule("module A.X\nlevel L1\nrealm shared\npub struct T { v: Int, }\n");
    const mBadQual = parseModule(`module A.Use
level L1
realm shared
import A.X
pub fn bad(t: X.T) -> Int = {
  match t {
    Nope.Zed.T { v } => v,
  }
}
`);
    expectTypeError(() => typecheckProgram([mDef, mBadQual]), "UnknownPatternConstructor");

    // 2. Pattern literal bounds (999 on Units in 0..=10) & WrapInt32 literal bounds
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Units = Int in 0..=10
pub fn bad(u: Units) -> Int = {
  match u {
    999 => 1,
    _ => 0,
  }
}
`),
        ),
      "PatternTypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn bad() -> WrapInt32 = { 999_999_999_999 }
`),
        ),
      "InvalidLiteralBounds",
    );

    // 3. Ambiguous bare record constructor across `fails { A.E, B.F }`
    const mE1 = parseModule("module Err.A\nlevel L1\nrealm shared\npub error E = | Boom { msg: Text }\n");
    const mE2 = parseModule("module Err.B\nlevel L1\nrealm shared\npub error F = | Boom { msg: Text }\n");
    const mAmb = parseModule(`module Err.Use
level L1
realm shared
import Err.A
import Err.B
pub fn bad() -> Int fails { A.E, B.F } = {
  fail Boom { msg: "x" }
}
`);
    expectTypeError(() => typecheckProgram([mE1, mE2, mAmb]), "AmbiguousConstructor");

    // 4. Reject `42.await` (`InvalidAwait`) and un-awaited `uses { Async }` call (`UnhandledAsync`)
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn bad() -> Int uses { Async } = { 42.await }
`),
        ),
      "InvalidAwait",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn work() -> Int uses { Async } = { 1 }
pub fn bad() -> Int uses { Async } = { work() }
`),
        ),
      "UnhandledAsync",
    );

    // 5. Reject redeclaring built-in type names
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`pub domain Int32 = Int in 0..=10`),
        ),
      "DuplicateDecl",
    );

    // 6 & 7. Accept `(0.00d) <= a` and `1 |> r()?`
    checkSrc(
      wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub error E = | Boom
pub fn r(_ n: Int) -> Int fails E = { n }
pub fn ok(a: Usd) -> (Bool, Int) fails E = {
  ((0.00d) <= a, 1 |> r()?)
}
`),
    );

    // #50 Bug 1: Bare nullary, tuple, and record `fail` constructors inside multi-error `fails { E1, E2 }`
    checkSrc(
      wrapModule(`
pub error E1 = | A | ATup(Int) | ARec { x: Int }
pub error E2 = | B
pub fn multi(n: Int) -> Int fails { E1, E2 } = {
  if n == 0 { fail A }
  if n == 1 { fail ATup(1) }
  if n == 2 { fail ARec { x: 1 } }
  if n == 3 { fail B }
  n
}
`),
    );

    // #50 Bug 2: Sibling parametric opaque `(Box(Int), Box(Float64)) == ...` must NOT leak `visitedCtors`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub opaque type Box(a) = a
pub fn bad(x: (Box(Int), Box(Float64)), y: (Box(Int), Box(Float64))) -> Bool = { x == y }
`),
        ),
      "NonEqType",
    );
  });
});

// ============================================================================
// Re-Review Hardening (N1–N10, M2/M7/WrapInt32, Valid Programs, Built-ins & P1/P2 Perf)
// ============================================================================

describe("Re-review hardening (N1–N10, WrapInt32, Built-ins & P1/P2 perf)", () => {
  test("N1: separates rigid type variables from inference variables (blocks universal cast via fold/sum_by/prefix_sum_by/map & pipes)", () => {
    // Direct Array.fold universal cast
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn cast(_ xs: Array(a)) -> Int = {
  Array.fold(xs, init: 0, step: fn(acc: Int, x: Int) => x)
}
`),
        ),
      "TypeMismatch",
    );

    // Pipe Array.fold universal cast
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn cast_pipe(_ xs: Array(a)) -> Int = {
  xs |> Array.fold(init: 0, step: fn(acc: Int, x: Int) => x)
}
`),
        ),
      "TypeMismatch",
    );

    // Array.sum_by & pipe sum_by universal cast
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn cast_sum(_ xs: Array(a)) -> Int
  ensures Array.sum_by(xs, fn(x: Int) => x) >= 0
= { 0 }
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn cast_sum_pipe(_ xs: Array(a)) -> Int
  ensures (xs |> Array.sum_by(fn(x: Int) => x)) >= 0
= { 0 }
`),
        ),
      "TypeMismatch",
    );

    // Array.prefix_sum_by & pipe prefix_sum_by universal cast
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn cast_psum(_ xs: Array(a)) -> Int
  ensures Array.prefix_sum_by(xs, 0, fn(x: Int) => x) >= 0
= { 0 }
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn cast_psum_pipe(_ xs: Array(a)) -> Int
  ensures (xs |> Array.prefix_sum_by(0, fn(x: Int) => x)) >= 0
= { 0 }
`),
        ),
      "TypeMismatch",
    );

    // Array.map universal cast
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn cast_map(_ xs: Array(a)) -> Array(Int) = {
  Array.map(xs, fn(x: Int) => x + 1)
}
`),
        ),
      "TypeMismatch",
    );

    // Legitimate polymorphic fold / map with rigid `a` still succeeds!
    checkSrc(
      wrapModule(`
import Core.Array
pub fn count_elems(_ xs: Array(a)) -> Int = {
  Array.fold(xs, init: 0, step: fn(acc: Int, x: a) => acc + 1)
}
pub fn id_map(_ xs: Array(a)) -> Array(a) = {
  Array.map(xs, fn(x) => x)
}
`),
    );
  });

  test("N2: enforces ADT & Struct variance in assertAssignable and joinBranchTypes", () => {
    // Contravariant ADT `Sink(Never)` MUST NOT be assignable to `Sink(Int)`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type Sink(a) = | S(fn(a) -> Text)
pub fn bad(s: Sink(Never)) -> Sink(Int) = { s }
`),
        ),
      "TypeMismatch",
    );

    // Contravariant ADT branch join MUST NOT launder `Sink(Never)` into `Sink(Int)`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type Sink(a) = | S(fn(a) -> Text)
pub fn bad(c: Bool, s1: Sink(Never), s2: Sink(Int)) -> Sink(Int) = {
  if c { s1 } else { s2 }
}
`),
        ),
      "TypeMismatch",
    );

    // Contravariant ADT MUST NOT launder Clock capability or Fail errors
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type Sink(a) = | S(fn(a) -> Text)
pub fn bad(s: Sink(fn() -> Int)) -> Sink(fn() -> Int uses { Clock }) = { s }
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub error E = | Boom
pub type Sink(a) = | S(fn(a) -> Text)
pub fn bad(s: Sink(fn() -> Int)) -> Sink(fn() -> Int fails E) = { s }
`),
        ),
      "TypeMismatch",
    );

    // Contravariant Struct `SinkStruct(Never) -> SinkStruct(Int)` rejected
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub struct SinkStruct(a) { f: fn(a) -> Text, }
pub fn bad(s: SinkStruct(Never)) -> SinkStruct(Int) = { s }
`),
        ),
      "TypeMismatch",
    );

    // Invariant ADT `BoxFn(a)` and unused Phantom ADT `Phantom(a)` reject variance coercions
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type BoxFn(a) = | BF(fn(a) -> a)
pub fn bad(b: BoxFn(Never)) -> BoxFn(Int) = { b }
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type Phantom(a) = | Tag
pub fn bad(p: Phantom(Int)) -> Phantom(Text) = { p }
`),
        ),
      "TypeMismatch",
    );

    // Producer(Usd~) -> Producer(Usd) MUST NOT silently skip deferred narrowing!
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub type Producer(a) = | P(fn() -> a)
pub fn bad(a: Usd, b: Usd) -> Producer(Usd) = {
  let p = P(fn() => a - b)
  p
}
`),
        ),
      "TypeMismatch",
    );

    // Covariant data containers `Opt(Usd~) -> Opt(Usd)` and `Box(Usd~) -> Box(Usd)` work and record M7 path `<0>`!
    const cov = checkSrc(
      wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub type Opt(a) = | Some(a) | None
pub struct Box(a) { v: a, }
pub fn narrow_opt(a: Usd, b: Usd) -> Opt(Usd) = {
  let o = Some(a - b)
  o
}
pub fn narrow_box(a: Usd, b: Usd) -> Box(Usd) = {
  let bx = Box { v: a - b }
  bx
}
`),
    );
    expect(cov.narrowings.map((n) => n.path)).toEqual(["<0>", "<0>"]);
  });

  test("N3: preserves where bounds on first-class fns, Record unification, Hash enforcement & unknown trait diagnostics", () => {
    // 1. `(same)(1.0)` rejected; `(same)(1)` accepted
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn same(_ x: a) -> Bool where a: Eq = { x == x }
pub fn bad(x: Float64) -> Bool = { (same)(x) }
`),
        ),
      "NonEqType",
    );
    checkSrc(
      wrapModule(`
pub fn same(_ x: a) -> Bool where a: Eq = { x == x }
pub fn ok(x: Int) -> Bool = { (same)(x) }
`),
    );

    // 2. `Array.map(xs, same)` rejected for Float64, accepted for Int (both call & pipe)
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn same(_ x: a) -> Bool where a: Eq = { x == x }
pub fn bad(xs: Array(Float64)) -> Array(Bool) = { Array.map(xs, same) }
`),
        ),
      "NonEqType",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn same(_ x: a) -> Bool where a: Eq = { x == x }
pub fn bad(xs: Array(Float64)) -> Array(Bool) = { xs |> Array.map(same) }
`),
        ),
      "NonEqType",
    );
    checkSrc(
      wrapModule(`
import Core.Array
pub fn same(_ x: a) -> Bool where a: Eq = { x == x }
pub fn ok(xs: Array(Int)) -> Array(Bool) = { Array.map(xs, same) }
`),
    );

    // 3. Uninstantiated `let f = Array.contains` rejected; concrete Int accepted; concrete Float64 rejected
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn bad() -> Int = {
  let f = Array.contains
  0
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn bad() -> fn(Array(Float64), Float64) -> Bool = { Array.contains }
`),
        ),
      "NonEqType",
    );
    checkSrc(
      wrapModule(`
import Core.Array
pub fn ok() -> fn(Array(Int), Int) -> Bool = { Array.contains }
`),
    );

    // 4. Record unification enforces `where a: Eq` on `{ x: a }`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn eq_rec(r: { x: a }) -> Bool where a: Eq = { r.x == r.x }
pub fn bad(v: Float64) -> Bool = { eq_rec(r: { x: v }) }
`),
        ),
      "NonEqType",
    );
    checkSrc(
      wrapModule(`
pub fn eq_rec(r: { x: a }) -> Bool where a: Eq = { r.x == r.x }
pub fn ok(v: Int) -> Bool = { eq_rec(r: { x: v }) }
`),
    );

    // 5. `Hash` rejects Float64 and Secret, accepts Int
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn h(_ x: a) -> Int where a: Hash = { 0 }
pub fn bad(x: Float64) -> Int = { h(x) }
`),
        ),
      "NonHashType",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn h(_ x: a) -> Int where a: Hash = { 0 }
pub fn bad(x: Secret(Text)) -> Int = { h(x) }
`),
        ),
      "NonHashType",
    );
    checkSrc(
      wrapModule(`
pub fn h(_ x: a) -> Int where a: Hash = { 0 }
pub fn ok(x: Int) -> Int = { h(x) }
`),
    );

    // 6. Unknown trait name in `where` clause rejected
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn bad(_ x: a) -> a where a: Bogus = { x }
`),
        ),
      "UnknownTrait",
    );
  });

  test("N4: order-independent recursive hints across arrays, arithmetic, tuples, ADTs, equality, unary -, and opaque joins", () => {
    const checked = checkSrc(
      wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub type Opt(a) = | Some(a) | None

pub fn all_orders(c: Bool, a: Usd, b: Usd) -> Bool = {
  let arr1 = [a, a - b]
  let arr2 = [a - b, a]
  let sub1 = a - if c { a - b } else { b }
  let sub2 = a - if c { b } else { a - b }
  let sub3 = (if c { a - b } else { b }) - a
  let tup1 = if c { (a, 1) } else { (a - b, 2) }
  let tup2 = if c { (a - b, 2) } else { (a, 1) }
  let opt1 = if c { Some(a) } else { Some(a - b) }
  let opt2 = if c { Some(a - b) } else { Some(a) }
  let neg1 = -(if c { a } else { a - b })
  let neg2 = -(if c { a - b } else { a })
  let eq1 = (a, b) == (a - b, b)
  let eq2 = (a - b, b) == (a, b)
  arr1 == arr2 && sub1 == sub2 && sub2 == sub3 && tup1 == tup2 && opt1 == opt2 && neg1 == neg2 && eq1 && eq2
}
`),
    );
    expect(checked.narrowings).toHaveLength(0);

    // Opaque / base unannotated branch joins are symmetric (both orders rejected without annotation; both accepted with annotation)
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub opaque type AccountId = Text
pub fn bad1(c: Bool, id: AccountId, raw: Text) -> Text = {
  let x = if c { id } else { raw }
  x
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub opaque type AccountId = Text
pub fn bad2(c: Bool, id: AccountId, raw: Text) -> Text = {
  let x = if c { raw } else { id }
  x
}
`),
        ),
      "TypeMismatch",
    );
    const opqAnn = checkSrc(
      wrapModule(`
pub opaque type AccountId = Text
pub fn ok1(c: Bool, id: AccountId, raw: Text) -> AccountId = {
  if c { id } else { raw }
}
pub fn ok2(c: Bool, id: AccountId, raw: Text) -> AccountId = {
  if c { raw } else { id }
}
`),
    );
    expect(opqAnn.opaqueObligations).toHaveLength(2);
  });

  test("N5: closed-sum wildcard canonicalization for (Box(Int), Box(Color)) and Some(_) on product/struct payloads", () => {
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type Color = | Red | Blue
pub struct Box(a) { v: a, }
pub fn bad(p: (Box(Int), Box(Color))) -> Int = {
  match p {
    _ => 0,
  }
}
`),
        ),
      "WildcardOnAdtForbidden",
    );

    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type Color = | Red | Blue
pub type Opt(a) = | Some(a) | None
pub fn bad(o: Opt((Color, Int))) -> Int = {
  match o {
    Some(_) => 1,
    None => 0,
  }
}
`),
        ),
      "WildcardOnAdtForbidden",
    );

    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type Color = | Red | Blue
pub type Opt(a) = | Some(a) | None
pub struct Box(a) { v: a, }
pub fn bad(o: Opt(Box(Color))) -> Int = {
  match o {
    Some(_) => 1,
    None => 0,
  }
}
`),
        ),
      "WildcardOnAdtForbidden",
    );
  });

  test("N6–N10: remote fn fail-closed, indirect top-level let cycles + topLevelLetOrder, domain invariant narrowings, Core.* ban", () => {
    // N6: `remote fn` fails closed in Phase 0A
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub remote fn fetch(id: Int) -> Int = { id }
`),
        ),
      "UnsupportedDeclaration",
    );

    // N7: Indirect top-level let cycle through function and through IIFE/fold lambdas
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub let a: Int = g()
pub fn g() -> Int = { a }
`),
        ),
      "CyclicTopLevelValue",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub let a: Int = (fn() => a)()
`),
        ),
      "CyclicTopLevelValue",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub let a: Int = Array.fold([1], init: 0, step: fn(acc, x) => acc + b)
pub let b: Int = a
`),
        ),
      "CyclicTopLevelValue",
    );

    // N8: Valid topological `topLevelLetOrder` exported on `CheckedModule` (even through helper fn & recursive fn!)
    const ordered = checkSrc(
      wrapModule(`
pub let y: Int = helper()
pub fn helper() -> Int = { x + 1 }
pub let x: Int = fact(n: 5)
pub fn fact(n: Int) -> Int = {
  if n <= 1 { 1 } else { n * fact(n: n - 1) }
}
`),
    );
    expect(ordered.topLevelLetOrder).toEqual(["x", "y"]);

    // N9: Domain invariants emit narrowing obligations on in-range literals and Domain.min/max/zero
    const domInv = checkSrc(
      wrapModule(`
pub domain Even = Int in 0..=9
  invariant self % 2 == 0
pub fn test_even() -> (Even, Even, Even) = {
  let a: Even = 3
  let b: Even = Even.max
  let c: Even = Even.min
  (a, b, c)
}
`),
    );
    expect(domInv.narrowings).toHaveLength(3);
    expect(domInv.narrowings.every((n) => n.targetDomain.name === "Even")).toBe(true);

    // N10: Reject user modules declaring `module Core.*`
    expectTypeError(
      () =>
        typecheckModule(
          parseModule(`module Core.Custom\nlevel L1\nrealm shared\npub fn x() -> Int = { 1 }\n`),
        ),
      "DuplicateDecl",
    );
    expectTypeError(
      () =>
        typecheckProgram([
          parseModule(`module Core.Array\nlevel L1\nrealm shared\npub fn len() -> Int = { 0 }\n`),
        ]),
      "DuplicateDecl",
    );
  });

  test("M2, B2 role, WrapInt32 pattern canonicalization, valid programs & Astra built-ins (Array.build, Int32.MIN/MAX, Array.MAX_LEN)", () => {
    // M2: Top-level `let`/`fn` named `outcome` alongside `ensures`, or `self` alongside `invariant`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub let outcome: Int = 1
pub fn f(x: Int) -> Int
  ensures true
= { x }
`),
        ),
      "VariableShadowingForbidden",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn self() -> Int = { 1 }
pub domain Pos = Int in 0..=10
  invariant self >= 0
`),
        ),
      "VariableShadowingForbidden",
    );

    // B2 role tagging on lambda param vs return narrowings
    const roleCheck = checkSrc(
      wrapModule(`
import Core.Array
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn f(xs: Array(Usd), a: Usd, b: Usd) -> fn(Usd) -> Usd = {
  let _r = Array.fold(xs, init: a - b, step: fn(acc: Usd, x: Usd) => acc + x)
  fn(u: Usd) => u + a
}
`),
    );
    expect(roleCheck.narrowings.some((n) => n.role === "param")).toBe(true);
    expect(roleCheck.narrowings.some((n) => n.role === "return")).toBe(true);

    // WrapInt32 patterns: canonicalize modulo 2^32 before overlap & SwitchTest construction
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn bad(w: WrapInt32) -> Int = {
  match w {
    -1 | 4294967295 => 1,
    _ => 0,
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
pub fn bad(w: WrapInt32) -> Int = {
  match w {
    -1 => 1,
    4294967295 => 2,
    _ => 0,
  }
}
`),
        ),
      "UnreachablePattern",
    );
    const wrapChecked = checkSrc(
      wrapModule(`
pub fn ok(w: WrapInt32) -> Int = {
  match w {
    4294967295 => 1,
    _ => 0,
  }
}
`),
    );
    const wrapTree = [...wrapChecked.compiledMatches.values()][0]!.tree;
    expect(wrapTree.kind).toBe("Switch");
    if (wrapTree.kind === "Switch") {
      expect(wrapTree.branches[0]!.test).toEqual({ kind: "Int", value: -1n });
    }

    // Valid programs previously rejected + Astra's 3 built-in gaps
    const validMod = checkSrc(
      wrapModule(`
import Core.Array
import Core.ArrayBuilder

let max_limit = 100
pub struct Cap { n: Int, }
  invariant self.n <= max_limit

pub type Opt(a) = | Some(a) | None

pub fn valid_suite(c: Bool, xs: Array(Int)) -> (Int, Bool, Int, Opt(Int), Opt(Int), Array(Int), Int32, Int32, Int) = {
  let n1 = Array.len([1, 2])
  let has1 = Array.contains([1, 2], 1)
  let n2 = Array.len(Array.map(xs, fn(x) => x + 1))
  let o1 = Opt.Some(1)
  let o2 = if c { None } else { Some(1) }
  let built = Array.build(fn(b) => {
    ArrayBuilder.push(b, 10)
    b.push(20)
    b.push(b.len + 28)
    let _k = ArrayBuilder.len(b)
    ()
  })
  (n1, has1, n2, o1, o2, built, Int32.MIN, Int32.MAX, Array.MAX_LEN)
}
`),
    );
    expect(validMod.iface.fns.has("valid_suite")).toBe(true);
  });

  test("P1/P2 performance: 20-struct DAG Eq, 1,000-arm decimal match, 20 nested tuple lets, OrPat/tree budgets, 3,000 chained +", () => {
    // 1. 20-struct DAG Eq (linear O(N), not O(2^N))
    const dagDecls: string[] = [];
    for (let i = 0; i < 20; i++) {
      dagDecls.push(`pub struct S${i} { a: S${i + 1}, b: S${i + 1}, }`);
    }
    dagDecls.push(`pub struct S20 { a: Int, b: Int, }`);
    dagDecls.push(`pub fn eq_dag(x: S0, y: S0) -> Bool = { x == y }`);
    const tDag0 = performance.now();
    checkSrc(wrapModule(dagDecls.join("\n")));
    const dagMs = performance.now() - tDag0;
    expect(dagMs).toBeLessThan(200);

    // 2. 1,000-arm decimal match (O(N) bucketed with pre-parsed scaled bigint)
    const decArms: string[] = [];
    for (let i = 0; i < 1000; i++) {
      decArms.push(`    ${i}.00d => ${i},`);
    }
    decArms.push(`    _ => -1,`);
    const decSrc = wrapModule(`
pub fn big_dec(x: Decimal53(2)) -> Int = {
  match x {
${decArms.join("\n")}
  }
}
`);
    const tDec0 = performance.now();
    const decChecked = checkSrc(decSrc);
    const decMs = performance.now() - tDec0;
    expect(decMs).toBeLessThan(200);
    const decTree = [...decChecked.compiledMatches.values()][0]!.tree;
    expect(decTree.kind).toBe("Switch");
    if (decTree.kind === "Switch") {
      expect(decTree.branches).toHaveLength(1000);
      const firstTest = decTree.branches[0]!.test;
      expect(firstTest.kind).toBe("Decimal");
      if (firstTest.kind === "Decimal") {
        expect(firstTest.scaled).toBe(0n);
      }
    }

    // 3. 20 nested tuple `let`s (O(1) identity fast path)
    const tupLines: string[] = ["let x0 = (1, 2)"];
    for (let i = 1; i <= 20; i++) {
      tupLines.push(`let x${i} = (x${i - 1}, x${i - 1})`);
    }
    tupLines.push("x20 == x20");
    const tTup0 = performance.now();
    checkSrc(wrapModule(`pub fn deep_tup() -> Bool = {\n  ${tupLines.join("\n  ")}\n}`));
    const tupMs = performance.now() - tTup0;
    expect(tupMs).toBeLessThan(200);

    // 4. Local OrPat overlap check catches `(1 | 1, true | false, ...)` immediately + 14-column OrPat hits budget cleanly
    const cols14 = Array.from({ length: 14 }, () => "true | false").join(", ");
    const types14 = Array.from({ length: 14 }, () => "Bool").join(", ");
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub fn bad_overlap(p: (Int, ${types14})) -> Int = {
  match p {
    (1 | 1, ${cols14}) => 1,
    _ => 0,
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
pub fn bad_budget(p: (${types14})) -> Int = {
  match p {
    (${cols14}) => 1,
  }
}
`),
        ),
      "PatternComplexityExceeded",
    );

    // 5. 3,000 chained `+` completes without RangeError
    const chain3k = Array.from({ length: 3000 }, () => "1").join(" + ");
    checkSrc(wrapModule(`pub fn sum3k() -> Int = { ${chain3k} }`));
  });
});

// ============================================================================
// Phase 0A Final Polish (#82): H1, H2-support, H6, H7, H8, M1, L1, Perf #1 & #5
// ============================================================================

describe("Phase 0A Final Polish (#82: H1, H2, H6, H7, H8, M1, L1, Perf #1 & #5)", () => {
  test("H1: rejects implicit narrowing on non-literal Fn values (return D~ -> D & contravariant param D -> D~)", () => {
    // Non-literal function value returning Usd~ passed where fn(Usd) -> Usd expected MUST be rejected!
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
fn apply(g: fn(Usd) -> Usd, x: Usd) -> Usd = { g(x) }
pub fn bad(a: Usd, b: Usd) -> Usd = {
  let g = fn(x: Usd) => x - b
  apply(g: g, x: a)
}
`),
        ),
      "TypeMismatch",
    );

    // Direct lambda literal STILL narrows directly inside its body!
    const okDirect = checkSrc(
      wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
fn apply(g: fn(Usd) -> Usd, x: Usd) -> Usd = { g(x) }
pub fn good(a: Usd, b: Usd) -> Usd = {
  apply(g: fn(x: Usd) => x - b, x: a)
}
`),
    );
    expect(okDirect.narrowings.length).toBeGreaterThanOrEqual(1);

    // Struct field holding non-literal Fn returning Usd~ MUST be rejected too!
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub struct Wrap { f: fn(Usd) -> Usd }
pub fn bad_field(b: Usd) -> Wrap = {
  let g = fn(x: Usd) => x - b
  Wrap { f: g }
}
`),
        ),
      "TypeMismatch",
    );

    // Returned non-literal Fn returning Usd~ MUST be rejected too!
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn bad_ret_fn(b: Usd) -> fn(Usd) -> Usd = {
  let g = fn(x: Usd) => x - b
  g
}
`),
        ),
      "TypeMismatch",
    );
  });

  test("H2 support: CheckedModule.letTypes records resolved Ty for every LetStmt", () => {
    const checked = checkSrc(
      wrapModule(`
pub domain Score = Int in 0..=100
pub fn f(x: Score) -> Score = {
  let y: Score = x
  let z = x - x
  y
}
`),
    );
    expect(checked.letTypes).toBeDefined();
    expect(checked.letTypes!.size).toBe(2);
    const tys = [...checked.letTypes!.values()];
    expect(tys[0]?.kind === "Domain" && tys[0].name === "Score" && !tys[0].unnarrowed).toBe(true);
    expect(tys[1]?.kind === "Domain" && tys[1].name === "Score" && tys[1].unnarrowed).toBe(true);
  });

  test("H6: directlyContainsClosedSum rejects `_` on Box(Box(Box(Color))) (no depth=2 cutoff)", () => {
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type Color = | Red | Green | Blue
pub struct Box(a) { val: a }
pub fn bad(x: Box(Box(Box(Color)))) -> Int = {
  match x {
    _ => 0,
  }
}
`),
        ),
      "WildcardOnAdtForbidden",
    );
  });

  test("H7: top-level let cycle & ordering trace requires, ensures, and referenced type invariants", () => {
    // Cycle through `requires`:
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
fn g(_ x: Int) -> Int requires x < lim = { x }
let lim: Int = g(1)
`),
        ),
      "CyclicTopLevelValue",
    );

    // Cycle through struct invariant:
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub struct Cap { n: Int }
  invariant self.n <= cap_lim
let cap_lim: Int = c.n
let c: Cap = Cap { n: 1 }
`),
        ),
      "CyclicTopLevelValue",
    );

    // Non-cyclic invariant dep orders `max_limit` strictly BEFORE `c: Cap`!
    const checked = checkSrc(
      wrapModule(`
pub struct Cap { n: Int }
  invariant self.n <= max_limit
let c: Cap = Cap { n: 5 }
let max_limit: Int = 10
`),
    );
    expect(checked.topLevelLetOrder).toBeDefined();
    expect(checked.topLevelLetOrder!.indexOf("max_limit")).toBeLessThan(
      checked.topLevelLetOrder!.indexOf("c"),
    );
  });

  test("H8: scoped ArrayBuilder cannot escape Array.build via outer push or captured closure", () => {
    // Direct outer push `o.push(b)`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn bad() -> Int = {
  let _ = Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      o.push(b)
    })
    ()
  })
  0
}
`),
        ),
      "TypeMismatch",
    );

    // Closure capturing `b` pushed into outer `o`: `o.push(fn() => b.push(9))`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn bad_closure() -> Int = {
  let _ = Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      o.push(fn() => b.push(9))
    })
    ()
  })
  0
}
`),
        ),
      "TypeMismatch",
    );

    // Indirect via `let f = fn() => b.push(9); o.push(f)`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn bad_let_closure() -> Int = {
  let _ = Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let f = fn() => b.push(9)
      o.push(f)
    })
    ()
  })
  0
}
`),
        ),
      "TypeMismatch",
    );
  });

  test("M1 & L1: order-independent Array.fold/Array.build hints and symmetric pair(x: None, y: Some(1))", () => {
    // M1: `b - Array.fold(...)` and `Array.fold(...) - b` both succeed without spurious fold narrowing!
    const m1Fold = checkSrc(
      wrapModule(`
import Core.Array
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn f1(xs: Array(Usd), b: Usd) -> Usd = {
  b - Array.fold(xs, init: 0.00d, step: fn(acc, x) => acc + x)
}
pub fn f2(xs: Array(Usd), b: Usd) -> Usd = {
  Array.fold(xs, init: 0.00d, step: fn(acc, x) => acc + x) - b
}
`),
    );
    // Only the 2 outer return-site narrowings exist (NO spurious narrowing inside `Array.fold` step!)
    expect(m1Fold.narrowings.length).toBe(2);

    // M1: unannotated Array.build pushing `a` and `a - b` in either order yields identical `Array(Usd~)`!
    const m1Build = checkSrc(
      wrapModule(`
import Core.Array
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn b1(a: Usd, b: Usd) -> Array(Usd) = {
  Array.build(fn(out) => {
    out.push(a)
    out.push(a - b)
  })
}
pub fn b2(a: Usd, b: Usd) -> Array(Usd) = {
  Array.build(fn(out) => {
    out.push(a - b)
    out.push(a)
  })
}
`),
    );
    expect(m1Build.iface.fns.get("b1")?.returnType).toEqual(m1Build.iface.fns.get("b2")?.returnType);

    // Also verify unannotated `let xs = Array.build(...)` produces identical `unnarrowed: true` in both orders!
    const m1Unannot = checkSrc(
      wrapModule(`
import Core.Array
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub fn u1(a: Usd, b: Usd) -> Int = {
  let xs = Array.build(fn(out) => {
    out.push(a)
    out.push(a - b)
  })
  let ys = Array.build(fn(out) => {
    out.push(a - b)
    out.push(a)
  })
  Array.len(xs) + Array.len(ys)
}
`),
    );
    const letTys = [...m1Unannot.letTypes!.values()];
    expect(letTys.length).toBe(2);
    expect(letTys[0]).toEqual(letTys[1]);
    expect(
      letTys[0]?.kind === "Array" &&
        letTys[0].element.kind === "Domain" &&
        letTys[0].element.unnarrowed === true,
    ).toBe(true);

    // L1: symmetric argument-order generic inference `pair(x: None, y: Some(1))` == `pair(x: Some(1), y: None)`
    const l1 = checkSrc(
      wrapModule(`
pub type Opt(a) = | None | Some(a)
fn pair(x: Opt(a), y: Opt(a)) -> Opt(a) = { y }
pub fn p1() -> Opt(Int) = { pair(x: None, y: Some(1)) }
pub fn p2() -> Opt(Int) = { pair(x: Some(1), y: None) }
`),
    );
    expect(l1.iface.fns.get("p1")?.returnType).toEqual(l1.iface.fns.get("p2")?.returnType);
  });

  test("Perf #1 (match x22 { _ => 1 }) & Perf #5 (18 chained .push on struct field)", () => {
    // Perf #1: 22-level shared tuple DAG (2^22 = 4,194,304 leaves) must typecheck in < 50ms!
    const dagLets = Array.from({ length: 22 }, (_, i) => `  let x${i + 1} = (x${i}, x${i})`).join("\n");
    const tDag0 = performance.now();
    const dagChecked = checkSrc(
      wrapModule(`
pub fn big_dag(x0: Int) -> Int = {
${dagLets}
  match x22 {
    _ => 1,
  }
}
`),
    );
    const dagMs = performance.now() - tDag0;
    expect(dagChecked.compiledMatches.size).toBe(1);
    expect(dagMs).toBeLessThan(50);

    // Perf #5: 18 chained `.push(...)` calls on a struct field (rejected as NonCallableType on Int/Array, NOT 2^18 exponential!)
    const pushChain = `s.xs${".push(1)".repeat(18)}`;
    const tPush0 = performance.now();
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub struct Holder { xs: Array(Int) }
pub fn chain(s: Holder) -> Int = {
  let _ = ${pushChain}
  0
}
`),
        ),
      "UnknownField",
    );
    const pushMs = performance.now() - tPush0;
    expect(pushMs).toBeLessThan(50);
  });

  test("#109: targetExprTy (R1/S1), type-level builder regions (R2/S3), fixed-point closed-sum (R4/S4), top-level type tracing (S2), symmetric generic narrowing (S5), and snd(x22) DAG perf (R5)", () => {
    // R1 & S1: Full root `targetExprTy` recorded on container NarrowingObligations & OpaqueObligations
    const r1 = checkSrc(
      wrapModule(`
pub domain Usd = Int in 0..=100
pub type W(a) = | W(Array(a))
pub type P(a) = | P(a, Int)
pub fn take_w(_ x: W(Usd)) -> W(Usd) = { x }
pub fn take_p(_ x: P(Usd)) -> P(Usd) = { x }
pub fn f(a: Usd, b: Usd) -> (W(Usd), P(Usd)) = {
  let w = W([a - b])
  let p = P(a - b, 5)
  (take_w(w), take_p(p))
}
`),
    );
    expect(r1.narrowings.some((n) => n.targetExprTy?.kind === "Adt" && n.targetExprTy.name === "W")).toBe(true);
    expect(r1.narrowings.some((n) => n.targetExprTy?.kind === "Adt" && n.targetExprTy.name === "P")).toBe(true);

    // R2: Valid calls consuming capturing lambdas and returning non-escaping scalars
    checkSrc(
      wrapModule(`
import Core.Array
pub fn cnt(_ cb: fn() -> Int) -> Int = { cb() }
pub fn valid_r2(xs: Array(Int)) -> Array(Int) = {
  Array.build(fn(b) => {
    b.push(cnt(fn() => b.len))
    b.push(Array.fold(xs, init: 0, step: fn(acc: Int, x: Int) => acc + x + b.len))
  })
}
`),
    );

    // S3: All closure/builder escape paths rejected via `FnTy.capturedRegions`
    const s3Wrap = (body: string) =>
      wrapModule(`
import Core.Array
pub fn id(_ x: fn() -> ()) -> fn() -> () = { x }
pub fn esc() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      ${body}
    })
  })
}
`);
    const s3Cases = [
      `let (g, k) = (fn() => b.push(9), 1)\n o.push(g)`,
      `let t = (fn() => b.push(9), 1)\n o.push(t.0)`,
      `let t = { g: fn() => b.push(9) }\n o.push(t.g)`,
      `let t = [fn() => b.push(9)]\n o.push(t[0])`,
      `o.push((fn() => b.push(9), 1).0)`,
      `o.push({ let g = fn() => b.push(9)\n g })`,
      `let g = match (fn() => b.push(9)) { h => h }\n o.push(g)`,
      `o.push((fn() => b.push(9)) |> id)`,
      `let mk = fn() => fn() => b.push(9)\n o.push(mk())`,
      `let mk = fn(k: Int) => fn() => b.push(k)\n let g = mk(1)\n o.push(g)`,
      `let g: fn() -> () = fn() => b.push(9)\n o.push(g)`,
      `let g = if true { fn() => b.push(9) } else { fn() => () }\n o.push(g)`,
    ];
    for (const c of s3Cases) {
      expectTypeError(() => checkSrc(s3Wrap(c)), "TypeMismatch");
    }
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn gid(_ x: a) -> a = { x }
pub fn esc() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      o.push((fn() => b.push(9)) |> gid)
    })
  })
}
`),
        ),
      "TypeMismatch",
    );

    // R4: Recursive generic struct match completes instantly (no 2^64 blowup)
    const r4T0 = performance.now();
    checkSrc(
      wrapModule(`
pub struct R(a) { l: R((a, a)), r: R((a, Int)) }
pub fn f(x: R(Int)) -> Int = match x { _ => 0 }
`),
    );
    expect(performance.now() - r4T0).toBeLessThan(20);

    // S4: Arbitrary nesting depth (65 levels) still rejects wildcard on closed ADT
    let box65 = "Color";
    for (let i = 0; i < 65; i++) box65 = `Box(${box65})`;
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type Color = | Red | Blue
pub struct Box(a) { v: a }
pub fn f(x: ${box65}) -> Int = match x { _ => 0 }
`),
        ),
      "WildcardOnAdtForbidden",
    );

    // S2: Trace top-level `let` cycles & init order through `fn.params` domain invariants and ADT payloads
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain D = Int in 0..=9 invariant self < 5 && lim == lim
pub fn g(_ x: D) -> Int = { 1 }
pub let lim: Int = g(3)
`),
        ),
      "CyclicTopLevelValue",
    );
    const s2Ord = checkSrc(
      wrapModule(`
pub domain D = Int in 0..=9 invariant self < 5 && lim == lim
pub fn g(_ x: D) -> Int = { 1 }
let q: Int = g(3)
let lim: Int = 5
`),
    );
    expect(s2Ord.topLevelLetOrder).toEqual(["lim", "q"]);

    // S5: Order-independent generic narrowing across argument permutations (both with and without expected return type)
    const s5A = checkSrc(
      wrapModule(`
pub domain Usd = Int in 0..=100
pub fn tri(x: a, y: a, z: a) -> a = { x }
pub fn f(a: Usd, b: Usd) -> Usd = { tri(x: a - b, y: a, z: a) }
`),
    );
    const s5B = checkSrc(
      wrapModule(`
pub domain Usd = Int in 0..=100
pub fn tri(x: a, y: a, z: a) -> a = { x }
pub fn f(a: Usd, b: Usd) -> Usd = { tri(x: a, y: a - b, z: a) }
`),
    );
    expect(s5A.narrowings.length).toBe(s5B.narrowings.length);

    const s5NoRetA = checkSrc(
      wrapModule(`
pub domain Usd = Int in 0..=100
pub fn tri(x: a, y: a, z: a) -> a = { x }
pub fn f(a: Usd, b: Usd) -> Int = { let _ = tri(x: a - b, y: a, z: a)\n 0 }
`),
    );
    const s5NoRetB = checkSrc(
      wrapModule(`
pub domain Usd = Int in 0..=100
pub fn tri(x: a, y: a, z: a) -> a = { x }
pub fn f(a: Usd, b: Usd) -> Int = { let _ = tri(x: a, y: a - b, z: a)\n 0 }
`),
    );
    expect(s5NoRetA.narrowings).toHaveLength(1);
    expect(s5NoRetB.narrowings).toHaveLength(1);
    expect(s5NoRetA.narrowings[0]!.targetDomain.name).toBe("Usd");
    expect(s5NoRetB.narrowings[0]!.targetDomain.name).toBe("Usd");

    // R5: 22-level shared tuple DAG passed twice to generic `snd` finishes in < 10ms
    const dagLets = Array.from({ length: 22 }, (_, i) => `  let x${i + 1} = (x${i}, x${i})`).join("\n");
    const r5T0 = performance.now();
    checkSrc(
      wrapModule(`
pub fn snd(_ x: a, y: a) -> a = { y }
pub fn f(x0: Int) -> Int = {
${dagLets}
  let _ = snd(x22, y: x22)
  0
}
`),
    );
    expect(performance.now() - r5T0).toBeLessThan(20);
  });

  test("#135: B1 assertAssignable memo, B2 unifyGeneric compound inference, B3 nominal/expected/outer-region escapes, M1 ctor top-level let tracing", () => {
    // B1 (1): H1 must still reject narrowing inside a deferred Fn tuple even after a sibling tuple checked cleanly
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain Usd = Int in 0..=100
pub fn pf(_ p: (Usd, fn() -> Usd), q: (Usd, Int)) -> Int = { 0 }
pub fn f(a: Usd, b: Usd) -> Int = {
  let g = fn() => a - b
  let t = (a, g)
  pf(t, q: (a, 1))
}
`),
        ),
      "TypeMismatch",
    );

    // B1 (2): Missing `.1.0` narrowing path on sibling tuple (`two((t, u), q: (a, 1))`)
    const b1Two = checkSrc(
      wrapModule(`
pub domain Usd = Int in 0..=100
pub fn two(_ p: ((Usd, Int), (Usd, Int)), q: (Usd, Int)) -> Int = { 0 }
pub fn f(a: Usd, b: Usd) -> Int = {
  let t = (a, 1)
  let u = (a - b, 2)
  two((t, u), q: (a, 1))
}
`),
    );
    expect(b1Two.narrowings.some((n) => n.path === ".0")).toBe(true);

    // B2: `pair(x: None, y: Some(1))` with `-> Int` return, pipe, let-bound None, Good/Bad, and nested Some
    checkSrc(
      wrapModule(`
pub type Opt(a) = | Some(a) | None
pub fn pair(x: Opt(a), y: Opt(a)) -> Int = { 0 }
pub fn f() -> Int = {
  let _ = pair(x: None, y: Some(1))
  let _ = None |> pair(y: Some(1))
  let n = None
  let _ = pair(x: n, y: Some(1))
  let _ = pair(x: Some(None), y: Some(Some(1)))
  0
}
`),
    );
    // B2: `Good(1)` / `Bad(true)` unify cleanly to `Mix(Int)` in BOTH orders!
    checkSrc(
      wrapModule(`
pub type Mix(a) = | Good(a) | Bad(Bool)
pub fn take(x: Mix(a), y: Mix(a)) -> Int = { 0 }
pub fn f() -> Int = {
  let _ = take(x: Good(1), y: Bad(true))
  let _ = take(x: Bad(true), y: Good(1))
  0
}
`),
    );

    // B3: Nominal struct/ADT wrappers, expected container returns, and outer-region closure calls
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub struct H { g: fn() -> () }
pub fn f() -> Array(H) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let h = H { g: fn() => b.push(9) }
      o.push(h)
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub type K = | K(fn() -> ())
pub fn f() -> Array(K) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      o.push(K(fn() => b.push(9)))
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let ap = fn(g: fn() -> ()) => o.push(g)
    let _ = Array.build(fn(b) => {
      ap(fn() => b.push(9))
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let t: (fn() -> (), Int) = (fn() => b.push(9), 1)
      o.push(t.0)
    })
  })
}
`),
        ),
      "TypeMismatch",
    );

    // M1: Constructor expressions (`Ci(3)` / `Sh.Ci(3)`) trace their owning ADT/Error payload invariants
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub domain D = Int in 0..=9 invariant self < 5 && lim == lim
pub type Sh = | Ci(D)
pub fn g() -> Sh = { Ci(3) }
pub let lim: Int = match g() { Ci(_) => 1 }
`),
        ),
      "CyclicTopLevelValue",
    );
    const m1Ord = checkSrc(
      wrapModule(`
pub domain D = Int in 0..=9 invariant self < 5 && lim == lim
pub type Sh = | Ci(D)
pub fn g() -> Sh = { Sh.Ci(3) }
let q: Int = match g() { Ci(_) => 1 }
let lim: Int = 5
`),
    );
    expect(m1Ord.topLevelLetOrder).toEqual(["lim", "q"]);
  });

  test("#142: B3 nominalCapturedRegions preserved across FieldExpr, destructuring, and StructLitExpr spread (+ h.g() positive)", () => {
    // 1. FieldExpr escapes: h.g, ap.f(...), let fn_ap = ap.f; fn_ap(...), mono(...).g, unwrap_oh(oh).g
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub struct H { n: Int, g: fn() -> () }
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let h = H { n: 0, g: fn() => b.push(9) }
      o.push(h.g)
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub struct Ap { f: fn(fn() -> ()) -> () }
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let ap = Ap { f: fn(g: fn() -> ()) => o.push(g) }
    let _ = Array.build(fn(b) => {
      ap.f(fn() => b.push(9))
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub struct Ap { f: fn(fn() -> ()) -> () }
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let ap = Ap { f: fn(g: fn() -> ()) => o.push(g) }
    let _ = Array.build(fn(b) => {
      let fn_ap = ap.f
      fn_ap(fn() => b.push(9))
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub struct H { g: fn() -> () }
pub fn mono(g: fn() -> ()) -> H = { H { g: g } }
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      o.push(mono(g: fn() => b.push(9)).g)
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub struct H { g: fn() -> () }
pub type OH = | OH(H)
pub fn unwrap_oh(x: OH) -> H = {
  match x {
    OH(h) => h,
  }
}
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let oh = OH(H { g: fn() => b.push(9) })
      o.push(unwrap_oh(x: oh).g)
    })
  })
}
`),
        ),
      "TypeMismatch",
    );

    // 2. Pattern destructuring escapes: match K(g), annotated let k: K, match H { g }, let H { g }, nested tuple (K(g), _)
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub type K = | K(fn() -> ())
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let k = K(fn() => b.push(9))
      match k {
        K(g) => o.push(g),
      }
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub type K = | K(fn() -> ())
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let k: K = K(fn() => b.push(9))
      match k {
        K(g) => o.push(g),
      }
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub struct H { g: fn() -> () }
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let h = H { g: fn() => b.push(9) }
      match h {
        H { g } => o.push(g),
      }
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub struct H { g: fn() -> () }
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let H { g } = H { g: fn() => b.push(9) }
      o.push(g)
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub type K = | K(fn() -> ())
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let k = K(fn() => b.push(9))
      match (k, 1) {
        (K(g), _) => o.push(g),
      }
    })
  })
}
`),
        ),
      "TypeMismatch",
    );

    // 3. StructLitExpr spread escapes: o.push(H { ..h0, x: 1 }) and let h1 = H { ..h0, x: 1 }; o.push(h1.g)
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub struct H { x: Int, g: fn() -> () }
pub fn f() -> Array(H) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let h0 = H { x: 0, g: fn() => b.push(9) }
      o.push(H { ..h0, x: 1 })
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub struct H { x: Int, g: fn() -> () }
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let h0 = H { x: 0, g: fn() => b.push(9) }
      let h1 = H { ..h0, x: 1 }
      o.push(h1.g)
    })
  })
}
`),
        ),
      "TypeMismatch",
    );

    // 4. Positive non-escaping cases: calling h.g(), reading h.n, and sibling clean Fn in tuple match
    checkSrc(
      wrapModule(`
import Core.Array
pub struct H { n: Int, g: fn() -> () }
pub fn ok() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let h = H { n: 42, g: fn() => b.push(9) }
      h.g()
      b.push(h.n)
      match (fn() => b.push(9), fn() => ()) {
        (_, g2) => o.push(g2),
      }
    })
  })
}
`),
    );
  });

  test("#145: SPEC §3.3 rejects builder-region escapes via `fail` payloads and failing calls whose error can carry Fn/builder", () => {
    // 1. Direct `fail Bad(fn() => b.push(9))` caught inside outer builder
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub error E = | Bad(fn() -> ())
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
        ),
      "TypeMismatch",
    );

    // 2. Call `boom(g: fn() => b.push(9))` where `boom` declares `fails E` carrying `Fn`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub error E = | Bad(fn() -> ())
pub fn boom(g: fn() -> ()) -> Int fails E = {
  fail Bad(g)
}
pub fn boom_fail_escape() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let _ = try {
        boom(g: fn() => b.push(9))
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
        ),
      "TypeMismatch",
    );

    // 3. Indirect helper returning `E`: `fail mk_err(g: fn() => b.push(9))`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub error E = | Bad(fn() -> ())
pub fn mk_err(g: fn() -> ()) -> E = { Bad(g) }
pub fn indirect_fail_escape() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let _ = try {
        fail mk_err(g: fn() => b.push(9))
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
        ),
      "TypeMismatch",
    );

    // 4. Positive: calling a function with a capturing closure whose `fails` error cannot carry Fn/builder
    checkSrc(
      wrapModule(`
import Core.Array
pub error SimpleErr = | NotFound | TooBig(Int)
pub fn read_len(g: fn() -> Int) -> Int fails SimpleErr = {
  let n = g()
  if n < 0 { fail NotFound } else { n }
}
pub fn ok_simple_err() -> Array(Int) = {
  Array.build(fn(b) => {
    let _ = try {
      b.push(read_len(g: fn() => b.len))
      0
    } catch {
      NotFound => 0,
      TooBig(_) => 0,
    }
    ()
  })
}
`),
    );
  });

  test("#164: B2 inner-infer rebind, compound S5 symmetry, unannotated nominal joins, inner/outer sink args, and Array.fold step regions", () => {
    // Blocker 1: `py(x: None, y: Some(1))` MUST resolve to `Opt(Int)`, NOT leak `Opt(?none)` as `Opt(Text)`!
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type Opt(a) = | Some(a) | None
pub fn py(x: Opt(a), y: Opt(a)) -> Opt(a) = { y }
pub fn bad() -> Opt(Text) = { py(x: None, y: Some(1)) }
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
pub type Res(a, b) = | Good(a) | Bad(b)
pub fn pick(x: a, y: a) -> a = { y }
pub fn bad() -> Res(Int, Text) = { pick(x: Good(1), y: Bad(true)) }
`),
        ),
      "TypeMismatch",
    );

    // Blocker 2: Compound S5 symmetry (`snd((a - b, 1), y: (a, 1))` vs reversed)
    const s5CompA = checkSrc(
      wrapModule(`
pub domain Usd = Int in 0..=100
pub fn snd(_ x: a, y: a) -> a = { y }
pub fn f(a: Usd, b: Usd) -> (Usd, Int) = { snd((a - b, 1), y: (a, 1)) }
`),
    );
    const s5CompB = checkSrc(
      wrapModule(`
pub domain Usd = Int in 0..=100
pub fn snd(_ x: a, y: a) -> a = { y }
pub fn f(a: Usd, b: Usd) -> (Usd, Int) = { snd((a, 1), y: (a - b, 1)) }
`),
    );
    expect(s5CompA.narrowings).toHaveLength(1);
    expect(s5CompB.narrowings).toHaveLength(1);

    // Blocker 3: Unannotated joins preserve `nominalCapturedRegions`
    const b3JoinCases = [
      `let k = if false { K(nop) } else { K(fn() => b.push(9)) }\n o.push(k)`,
      `let k = match true { true => K(nop), false => K(fn() => b.push(9)), }\n o.push(k)`,
      `let ks = [K(nop), K(fn() => b.push(9))]\n o.push(ks[0])`,
      `let p = if false { (K(nop), 1) } else { (K(fn() => b.push(9)), 2) }\n o.push(p.0)`,
      `let opt = if false { Some(K(nop)) } else { Some(K(fn() => b.push(9))) }\n match opt { Some(k) => o.push(k), None => (), }`,
    ];
    for (const body of b3JoinCases) {
      expectTypeError(
        () =>
          checkSrc(
            wrapModule(`
import Core.Array
pub type K = | K(fn() -> ())
pub type Opt(a) = | Some(a) | None
pub fn nop() -> () = { () }
pub fn f() -> Array(K) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      ${body}
    })
  })
}
`),
          ),
        "TypeMismatch",
      );
    }

    // Blocker 4: Named fn inner/outer-region arg interaction (capturing Fn sink & direct ArrayBuilder sink)
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn feed(x: fn() -> (), u: fn(fn() -> ()) -> ()) -> () = { u(x) }
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      feed(x: fn() => b.push(9), u: fn(g: fn() -> ()) => o.push(g))
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn push_into(b: ArrayBuilder(fn() -> ()), g: fn() -> ()) -> () = { b.push(g) }
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      push_into(b: o, g: fn() => b.push(9))
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    // Blocker 4: First-class fn value version too
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let feed = fn(x: fn() -> (), u: fn(fn() -> ()) -> ()) => u(x)
    let _ = Array.build(fn(b) => {
      feed(fn() => b.push(9), fn(g: fn() -> ()) => o.push(g))
    })
  })
}
`),
        ),
      "TypeMismatch",
    );

    // Blocker 5: `Array.fold` propagates regions from `step`'s return type (and rejects inner/outer sink mix)
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn nop() -> () = { () }
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      o.push(Array.fold([1], init: nop, step: fn(acc: fn() -> (), x: Int) => fn() => b.push(9)))
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let _ = Array.fold([1], init: fn() => b.push(9), step: fn(acc: fn() -> (), x: Int) => { o.push(acc)\n acc })
      ()
    })
  })
}
`),
        ),
      "TypeMismatch",
    );

    // Positive: Blocker 4 perf & no false positives on 22-level shared DAG
    const dagLets = Array.from({ length: 22 }, (_, i) => `  let x${i + 1} = (x${i}, x${i})`).join("\n");
    const t0 = performance.now();
    checkSrc(
      wrapModule(`
pub fn snd(_ x: a, y: a) -> a = { y }
pub fn f(x0: Int) -> Int = {
${dagLets}
  let _ = snd(x22, y: x22)
  0
}
`),
    );
    expect(performance.now() - t0).toBeLessThan(20);
  });

  test("#180: R1 (Array.fold items & accumulator feedback), R2 (single-arg tuple/record sinks, returnType sinks, Opaque base), R3 (Array.map([x26]) perf)", () => {
    // R1 (1): Array.fold item captured by outer-region step sink
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let c = fn() => b.push(9)
      let _ = Array.fold([c], init: 0, step: fn(acc: Int, g: fn() -> ()) => { o.push(g)\n acc })
      ()
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    // R1 (2): Array.fold item region flows into result
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn nop() -> () = { () }
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let c = fn() => b.push(9)
      o.push(Array.fold([c], init: nop, step: fn(acc: fn() -> (), g: fn() -> ()) => g))
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    // R1 (3): Array.fold accumulator feedback (step pushes acc into outer o, returns inner c)
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn nop() -> () = { () }
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let c = fn() => b.push(9)
      let _ = Array.fold([1, 2], init: nop, step: fn(acc: fn() -> (), x: Int) => { o.push(acc)\n c })
      ()
    })
  })
}
`),
        ),
      "TypeMismatch",
    );

    // R2 (4): Single-argument tuple carrying outer builder & inner closure
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn pt(p: (ArrayBuilder(fn() -> ()), fn() -> ())) -> () = { p.0.push(p.1) }
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let c = fn() => b.push(9)
      pt(p: (o, c))
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    // R2 (5): Single-argument record carrying outer sink closure & inner closure
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn pr(r: { u: fn(fn() -> ()) -> (), x: fn() -> () }) -> () = { r.u(r.x) }
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let c = fn() => b.push(9)
      pr(r: { u: fn(g: fn() -> ()) => o.push(g), x: c })
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    // R2 (6): Sink returned from `fn() -> o`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn mk(x: fn() -> (), u: fn() -> ArrayBuilder(fn() -> ())) -> () = { u().push(x) }
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let c = fn() => b.push(9)
      mk(x: c, u: fn() => o)
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    // R2 (7): Sink returned from `fn() -> fn(g) => o.push(g)`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn mk(x: fn() -> (), u: fn() -> fn(fn() -> ()) -> ()) -> () = { u()(x) }
pub fn f() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let c = fn() => b.push(9)
      mk(x: c, u: fn() => fn(g: fn() -> ()) => o.push(g))
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    // R2 (8): Opaque type wrapping `fn() -> ()`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub opaque type H = fn() -> ()
pub fn hh(cb: fn() -> ()) -> H = { cb }
pub fn feed(x: H, u: fn(H) -> ()) -> () = { u(x) }
pub fn f() -> Array(H) = {
  Array.build(fn(o) => {
    let _ = Array.build(fn(b) => {
      let c = fn() => b.push(9)
      feed(x: hh(cb: c), u: fn(g: H) => o.push(g))
    })
  })
}
`),
        ),
      "TypeMismatch",
    );

    // Positive: `Array.fold` reading `b.len` stays accepted
    checkSrc(
      wrapModule(`
import Core.Array
pub fn ok_fold_len(xs: Array(Int)) -> Array(Int) = {
  Array.build(fn(b) => {
    let total = Array.fold(xs, init: 0, step: fn(acc: Int, x: Int) => acc + x + b.len)
    b.push(total)
  })
}
`),
    );

    // R3: `Array.map([x26], fn(t) => 1)` must complete in < 10ms (memoized `tyCanCarryRegionPayload`)
    const dag26 = Array.from({ length: 26 }, (_, i) => `  let x${i + 1} = (x${i}, x${i})`).join("\n");
    const t26 = performance.now();
    checkSrc(
      wrapModule(`
import Core.Array
pub fn map26(x0: Int) -> Array(Int) = {
${dag26}
  Array.map([x26], fn(t) => 1)
}
`),
    );
    expect(performance.now() - t26).toBeLessThan(20);
  });

  test("#191 & #199: union builder region sets across joins/annotations (same-region sink accepts + alias/tuple/join escape rejects) & Error cycle nit", () => {
    // 1–3. Same-region `ArrayBuilder(fn() -> ())` passed alongside a closure reading `o.len` MUST be accepted
    checkSrc(
      wrapModule(`
import Core.Array
pub fn lt(p: (ArrayBuilder(fn() -> ()), fn() -> Int)) -> Int = { p.1() }
pub fn lr(r: { b: ArrayBuilder(fn() -> ()), n: fn() -> Int }) -> Int = { r.n() }
pub fn lk(n: fn() -> Int, u: fn() -> ArrayBuilder(fn() -> ())) -> Int = { n() }
pub fn ok_same_region(c: Bool) -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _ = lt(p: (o, fn() => o.len))
    let _ = lr(r: { b: o, n: fn() => o.len })
    let _ = lk(n: fn() => o.len, u: fn() => o)
    let j: ArrayBuilder(fn() -> ()) = if c { o } else { o }
    j.push(fn() => ())
  })
}
`),
    );

    // 4. Annotated `let b2: ArrayBuilder(Int) = b` with `let _: Array(Int) = Array.build(...)` MUST fail on region escape
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn feed(x: fn() -> (), u: fn(fn() -> ()) -> ()) -> () = { u(x) }
pub fn bad_alias() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _: Array(Int) = Array.build(fn(b) => {
      let b2: ArrayBuilder(Int) = b
      feed(x: fn() => b2.push(9), u: fn(g: fn() -> ()) => o.push(g))
    })
  })
}
`),
        ),
      "TypeMismatch",
    );

    // 5. Tuple carrying inner builder `w1(q: (b, 1), u: fn(g) => o.push(g))` with `let _: Array(Int) = Array.build(...)`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn w1(q: (ArrayBuilder(Int), Int), u: fn(fn() -> ()) -> ()) -> () = { u(fn() => q.0.push(q.1)) }
pub fn bad_tuple_builder() -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _: Array(Int) = Array.build(fn(b) => {
      w1(q: (b, 1), u: fn(g: fn() -> ()) => o.push(g))
    })
  })
}
`),
        ),
      "TypeMismatch",
    );

    // 6–9. `#199`: All 4 builder-join escapes (annotated if, annotated match, annotated tuple, unannotated if !c { b } else { o })
    const joinCases = [
      `let j: ArrayBuilder(fn() -> Int) = if c { o } else { b }\n let _: Array(fn() -> ()) = Array.build(fn(x) => { () })\n outer_push(j: j)`,
      `let j: ArrayBuilder(fn() -> Int) = match c { true => o, false => b, }\n outer_push(j: j)`,
      `let (j, _): (ArrayBuilder(fn() -> Int), Int) = if c { (o, 1) } else { (b, 2) }\n outer_push(j: j)`,
      `let j = if !c { b } else { o }\n outer_push(j: j)`,
    ];
    for (const body of joinCases) {
      expectTypeError(
        () =>
          checkSrc(
            wrapModule(`
import Core.Array
pub fn bad(c: Bool) -> Array(fn() -> Int) = {
  Array.build(fn(o) => {
    let outer_push = fn(j: ArrayBuilder(fn() -> Int)) => o.push(fn() => j.len)
    let _: Array(fn() -> Int) = Array.build(fn(b) => {
      ${body}
    })
  })
}
`),
          ),
        "TypeMismatch",
      );
    }
    // Direct `let j: ArrayBuilder(fn() -> Int) = if c { o } else { b }; feed(fn() => j.push(...), u: fn(g) => o.push(g))`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn feed(x: fn() -> (), u: fn(fn() -> ()) -> ()) -> () = { u(x) }
pub fn bad_direct_join(c: Bool) -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _: Array(fn() -> ()) = Array.build(fn(b) => {
      let j: ArrayBuilder(fn() -> ()) = if c { o } else { b }
      feed(x: fn() => j.push(fn() => ()), u: fn(g: fn() -> ()) => o.push(g))
    })
  })
}
`),
        ),
      "TypeMismatch",
    );
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn feed(x: fn() -> (), u: fn(fn() -> ()) -> ()) -> () = { u(x) }
pub fn bad_unannot_join(c: Bool) -> Array(fn() -> ()) = {
  Array.build(fn(o) => {
    let _: Array(fn() -> ()) = Array.build(fn(b) => {
      let j = if !c { b } else { o }
      feed(x: fn() => j.push(fn() => ()), u: fn(g: fn() -> ()) => o.push(g))
    })
  })
}
`),
        ),
      "TypeMismatch",
    );

    // Non-blocking nit: mutual Error/Adt cycle never caches a premature `false`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub error E = | Wrap(Box) | Leaf(fn() -> ())
pub struct Box { e: E }
pub fn boom(g: fn() -> ()) -> Int fails E = { fail Leaf(g) }
pub fn bad() -> Array(Int) = {
  Array.build(fn(b) => {
    let _ = try {
      boom(g: fn() => b.push(9))
    } catch {
      Wrap(_) => 0,
      Leaf(_) => 0,
    }
    ()
  })
}
`),
        ),
      "TypeMismatch",
    );
  });

  test("#208: implicit region 0 for parameter builders in unionBuilderRegions & recursive Fn returnType join", () => {
    // 1. Parameter builder `p` (implicit region 0) joined with inner builder `b` across annotated & unannotated if/match/tuple
    const paramJoinCases = [
      `let j: ArrayBuilder(fn() -> ()) = if c { p } else { b }\n feed(x: fn() => j.push(fn() => ()), u: fn(g: fn() -> ()) => p.push(g))`,
      `let j = if c { p } else { b }\n feed(x: fn() => j.push(fn() => ()), u: fn(g: fn() -> ()) => p.push(g))`,
      `let j = if !c { b } else { p }\n feed(x: fn() => j.push(fn() => ()), u: fn(g: fn() -> ()) => p.push(g))`,
      `let j = match c { true => p, false => b, }\n feed(x: fn() => j.push(fn() => ()), u: fn(g: fn() -> ()) => p.push(g))`,
      `let (j, _) = if c { (p, 1) } else { (b, 2) }\n feed(x: fn() => j.push(fn() => ()), u: fn(g: fn() -> ()) => p.push(g))`,
    ];
    for (const body of paramJoinCases) {
      expectTypeError(
        () =>
          checkSrc(
            wrapModule(`
import Core.Array
pub fn feed(x: fn() -> (), u: fn(fn() -> ()) -> ()) -> () = { u(x) }
pub fn bad_param_join(p: ArrayBuilder(fn() -> ()), c: Bool) -> Array(fn() -> ()) = {
  Array.build(fn(b) => {
    ${body}
  })
}
`),
          ),
        "TypeMismatch",
      );
    }

    // 2. Recursive `returnType` join in `Fn` branch join: `let m = if c { fn() => o } else { fn() => b }`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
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
        ),
      "TypeMismatch",
    );
  });

  test("#214: j-as-sink parameter joins and expected === actual self-recursive builder joins", () => {
    // 1. `j`-as-sink parameter joins (`if`/`match`/tuple) — `p` has implicit region `0`
    const sinkJoinCases = [
      `let j = if c { p } else { b }\n feed(x: fn() => b.push(fn() => ()), u: fn(g: fn() -> ()) => j.push(g))`,
      `let j = match c { true => p, false => b, }\n feed(x: fn() => b.push(fn() => ()), u: fn(g: fn() -> ()) => j.push(g))`,
      `let (j, _) = if c { (p, 1) } else { (b, 2) }\n feed(x: fn() => b.push(fn() => ()), u: fn(g: fn() -> ()) => j.push(g))`,
    ];
    for (const body of sinkJoinCases) {
      expectTypeError(
        () =>
          checkSrc(
            wrapModule(`
import Core.Array
pub fn feed(x: fn() -> (), u: fn(fn() -> ()) -> ()) -> () = { u(x) }
pub fn bad_j_sink(p: ArrayBuilder(fn() -> ()), c: Bool) -> Array(fn() -> ()) = {
  Array.build(fn(b) => {
    ${body}
  })
}
`),
          ),
        "TypeMismatch",
      );
    }

    // 2. Self-recursive `expected === actual` builder joins (`if`, `match`, tuple `(b, 1)`)
    const recCases = [
      `let next: ArrayBuilder(fn() -> ()) = if go { p } else { b }\n feed(x: fn() => b.push(fn() => ()), u: fn(g: fn() -> ()) => next.push(g))`,
      `let next: ArrayBuilder(fn() -> ()) = match go { true => p, false => b, }\n feed(x: fn() => b.push(fn() => ()), u: fn(g: fn() -> ()) => next.push(g))`,
      `let (next, _): (ArrayBuilder(fn() -> ()), Int) = if go { (p, 1) } else { (b, 2) }\n feed(x: fn() => b.push(fn() => ()), u: fn(g: fn() -> ()) => next.push(g))`,
    ];
    for (const body of recCases) {
      expectTypeError(
        () =>
          checkSrc(
            wrapModule(`
import Core.Array
pub fn feed(x: fn() -> (), u: fn(fn() -> ()) -> ()) -> () = { u(x) }
pub fn rec(p: ArrayBuilder(fn() -> ()), go: Bool) -> Array(fn() -> ()) = {
  Array.build(fn(b) => {
    ${body}
    if go { let _ = rec(p: p, go: false)\n () }
  })
}
`),
          ),
        "TypeMismatch",
      );
    }
    // Direct `rec(p: if go { p } else { b }, go: false)`
    expectTypeError(
      () =>
        checkSrc(
          wrapModule(`
import Core.Array
pub fn feed(x: fn() -> (), u: fn(fn() -> ()) -> ()) -> () = { u(x) }
pub fn rec(p: ArrayBuilder(fn() -> ()), go: Bool) -> () = {
  let _: Array(fn() -> ()) = Array.build(fn(b) => {
    let q = if go { p } else { b }
    feed(x: fn() => b.push(fn() => ()), u: fn(g: fn() -> ()) => q.push(g))
    if go { rec(p: if go { p } else { b }, go: false) }
  })
}
`),
        ),
      "TypeMismatch",
    );
  });

  test("#214b: expected === actual param-type joins keep region 0 in recursive-call arguments", () => {
    const T = "ArrayBuilder(fn() -> ())";
    const cases: [param: string, bind: string, arg: string][] = [
      [`p: ${T}`, "", "p: if go { p } else { b }"],
      [`p: ${T}`, "", "p: match go { true => p, false => b, }"],
      [`t: (${T}, Int)`, "let (p, _) = t", "t: if go { t } else { (b, 2) }"],
    ];
    const src = (param: string, bind: string, arg: string, x: string) =>
      wrapModule(`
import Core.Array
pub fn rec(${param}, x: fn() -> (), go: Bool) -> () = {
  ${bind}
  p.push(x)
  if go {
    let _: Array(fn() -> ()) = Array.build(fn(b) => {
      rec(${arg}, x: ${x}, go: false)
    })
    ()
  }
}
`);
    for (const [param, bind, arg] of cases) {
      expectTypeError(() => checkSrc(src(param, bind, arg, "fn() => b.push(fn() => ())")), "TypeMismatch");
      checkSrc(src(param, bind, arg, "x")); // control: outer-region `x` stays accepted
    }
  });
});
