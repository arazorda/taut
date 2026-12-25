import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { TautTrap } from "../src/errors.ts";
import {
  ReferenceInterpreter,
  runModuleFn,
  runProgramFn,
  vArray,
  vBool,
  vDomain,
  vFiniteFloat,
  vInt,
  vInt32,
  vOpaque,
  vStruct,
  vText,
  vTuple,
  vVariant,
  type ArrayBuilderVal,
  type TautValue,
} from "../src/interpreter.ts";
import { parseModule } from "../src/parser.ts";
import { ArrayBuilder } from "../src/primitives.ts";
import { typecheckModule, typecheckProgram, type CheckedModule } from "../src/typecheck.ts";

const CORES_DIR = resolve(import.meta.dir, "../../0b-verify/cores");

function loadCore(filename: string) {
  const src = readFileSync(resolve(CORES_DIR, filename), "utf8");
  const mod = parseModule(src);
  return typecheckModule(mod);
}

function compileAndCheck(src: string) {
  return typecheckModule(parseModule(src));
}

function expectTrap(fn: () => unknown, expectedKind: string): TautTrap {
  let caught: unknown = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(TautTrap);
  const trap = caught as TautTrap;
  expect(trap.kind).toBe(expectedKind);
  return trap;
}

// =============================================================================
// 1. End-to-End Core 1: Billing.Ledger (ledger.tt)
// =============================================================================

describe("End-to-end Core 1: Billing.Ledger (ledger.tt)", () => {
  const ledgerChecked = loadCore("ledger.tt");
  const USD_MAX = 10_000_000_000_000; // 100_000_000_000.00d

  function mkAccount(id: string, balanceCents: number, frozen = false): TautValue {
    return vStruct("Billing.Ledger", "Account", {
      id: vOpaque("Billing.Ledger", "AccountId", vText(id)),
      balance: vDomain("Billing.Ledger", "Usd", {
        kind: "Decimal53",
        coeff: balanceCents,
        scale: 2,
      }),
      frozen: vBool(frozen),
    });
  }

  function mkUsd(cents: number): TautValue {
    return vDomain("Billing.Ledger", "Usd", { kind: "Decimal53", coeff: cents, scale: 2 });
  }

  test("executes every Fail branch and verifies full @complete ensures contract", () => {
    // 1. SameAccount
    const same = runModuleFn(
      ledgerChecked,
      "transfer",
      [mkAccount("acc-1", 50_00), mkAccount("acc-1", 50_00), mkUsd(10_00)],
      { checkContracts: true },
    );
    expect(same).toEqual({
      ok: false,
      error: vVariant("Billing.Ledger", "TransferError", "SameAccount"),
    });

    // 2. from.frozen -> AccountFrozen { id: from.id }
    const fromFrozen = runModuleFn(
      ledgerChecked,
      "transfer",
      [mkAccount("acc-1", 50_00, true), mkAccount("acc-2", 20_00, false), mkUsd(10_00)],
      { checkContracts: true },
    );
    expect(fromFrozen.ok).toBe(false);
    if (!fromFrozen.ok && fromFrozen.error.kind === "Variant") {
      expect(fromFrozen.error.variant).toBe("AccountFrozen");
      expect(fromFrozen.error.payload.kind).toBe("Record");
      if (fromFrozen.error.payload.kind === "Record") {
        expect(fromFrozen.error.payload.fields.get("id")).toEqual(
          vOpaque("Billing.Ledger", "AccountId", vText("acc-1")),
        );
      }
    }

    // 3. to.frozen -> AccountFrozen { id: to.id }
    const toFrozen = runModuleFn(
      ledgerChecked,
      "transfer",
      [mkAccount("acc-1", 50_00, false), mkAccount("acc-2", 20_00, true), mkUsd(10_00)],
      { checkContracts: true },
    );
    expect(toFrozen.ok).toBe(false);
    if (!toFrozen.ok && toFrozen.error.kind === "Variant" && toFrozen.error.payload.kind === "Record") {
      expect(toFrozen.error.variant).toBe("AccountFrozen");
      expect(toFrozen.error.payload.fields.get("id")).toEqual(
        vOpaque("Billing.Ledger", "AccountId", vText("acc-2")),
      );
    }

    // 4. InsufficientFunds
    const insuff = runModuleFn(
      ledgerChecked,
      "transfer",
      [mkAccount("acc-1", 5_00), mkAccount("acc-2", 20_00), mkUsd(10_00)],
      { checkContracts: true },
    );
    expect(insuff.ok).toBe(false);
    if (!insuff.ok && insuff.error.kind === "Variant") {
      expect(insuff.error.variant).toBe("InsufficientFunds");
    }

    // 5. BalanceLimitExceeded (to.balance > Usd.max - amount)
    const limit = runModuleFn(
      ledgerChecked,
      "transfer",
      [mkAccount("acc-1", 500_00), mkAccount("acc-2", USD_MAX - 50), mkUsd(100)],
      { checkContracts: true },
    );
    expect(limit.ok).toBe(false);
    if (!limit.ok && limit.error.kind === "Variant") {
      expect(limit.error.variant).toBe("BalanceLimitExceeded");
    }
  });

  test("valid transfer at Usd.max verifies MathDecimal conservation sum > Usd.max", () => {
    // Both balances near Usd.max so `next_from.balance + next_to.balance` (~2 * Usd.max)
    // EXCEEDS Usd.max — must evaluate cleanly in unbounded MathDecimal(2) during `ensures`!
    const res = runModuleFn(
      ledgerChecked,
      "transfer",
      [mkAccount("acc-1", USD_MAX), mkAccount("acc-2", USD_MAX - 100), mkUsd(100)],
      { checkContracts: true },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value).toEqual(
        vTuple([mkAccount("acc-1", USD_MAX - 100), mkAccount("acc-2", USD_MAX)]),
      );
    }
  });

  test("rejects precondition violation (amount == 0.00d) & AccountId empty invariant", () => {
    expectTrap(
      () =>
        runModuleFn(
          ledgerChecked,
          "transfer",
          [mkAccount("acc-1", 100), mkAccount("acc-2", 100), mkUsd(0)],
          { checkContracts: true },
        ),
      "PreconditionViolation",
    );

    expectTrap(
      () =>
        runModuleFn(
          ledgerChecked,
          "transfer",
          [mkAccount("", 100), mkAccount("acc-2", 100), mkUsd(10)],
          { checkContracts: true },
        ),
      "InvariantViolation",
    );
  });
});

// =============================================================================
// 2. End-to-End Core 2: Inventory.Reserve (inventory.tt)
// =============================================================================

describe("End-to-end Core 2: Inventory.Reserve (inventory.tt)", () => {
  const invChecked = loadCore("inventory.tt");
  const UNITS_MAX = 1_000_000_000;
  const VERSION_MAX = 1_000_000_000_000;

  function mkUnits(n: number): TautValue {
    return vDomain("Inventory.Reserve", "Units", { kind: "Int", value: n });
  }
  function mkVersion(n: number): TautValue {
    return vDomain("Inventory.Reserve", "Version", { kind: "Int", value: n });
  }
  function mkStockRow(available: number, reserved: number, version: number): TautValue {
    return vStruct("Inventory.Reserve", "StockRow", {
      available: mkUnits(available),
      reserved: mkUnits(reserved),
      version: mkVersion(version),
    });
  }

  test("executes all error branches, valid CAS reserve, & checks StockRow invariant", () => {
    // 1. VersionConflict
    const conflict = runModuleFn(
      invChecked,
      "reserve",
      [mkStockRow(100, 20, 5), mkVersion(4), mkUnits(10)],
      { checkContracts: true },
    );
    expect(conflict.ok).toBe(false);
    if (!conflict.ok && conflict.error.kind === "Variant") {
      expect(conflict.error.variant).toBe("VersionConflict");
    }

    // 2. InsufficientStock
    const insuff = runModuleFn(
      invChecked,
      "reserve",
      [mkStockRow(5, 20, 5), mkVersion(5), mkUnits(10)],
      { checkContracts: true },
    );
    expect(insuff.ok).toBe(false);
    if (!insuff.ok && insuff.error.kind === "Variant") {
      expect(insuff.error.variant).toBe("InsufficientStock");
    }

    // 3. VersionLimitExceeded
    const verMax = runModuleFn(
      invChecked,
      "reserve",
      [mkStockRow(50, 20, VERSION_MAX), mkVersion(VERSION_MAX), mkUnits(10)],
      { checkContracts: true },
    );
    expect(verMax).toEqual({
      ok: false,
      error: vVariant("Inventory.Reserve", "ReserveError", "VersionLimitExceeded"),
    });

    // 4. Valid reservation at max total stock (available + reserved == Units.max)
    const ok = runModuleFn(
      invChecked,
      "reserve",
      [mkStockRow(UNITS_MAX - 100, 100, 41), mkVersion(41), mkUnits(500)],
      { checkContracts: true },
    );
    expect(ok).toEqual({
      ok: true,
      value: mkStockRow(UNITS_MAX - 600, 600, 42),
    });

    // 5. Invalid StockRow violating `self.available + self.reserved <= Units.max` traps InvariantViolation!
    expectTrap(
      () =>
        runModuleFn(
          invChecked,
          "reserve",
          [mkStockRow(UNITS_MAX, 1, 0), mkVersion(0), mkUnits(1)],
          { checkContracts: true },
        ),
      "InvariantViolation",
    );

    // 6. Precondition violation (qty == 0)
    expectTrap(
      () =>
        runModuleFn(
          invChecked,
          "reserve",
          [mkStockRow(10, 0, 0), mkVersion(0), mkUnits(0)],
          { checkContracts: true },
        ),
      "PreconditionViolation",
    );
  });
});

// =============================================================================
// 3. End-to-End Core 3: Billing.Invoice (invoice.tt)
// =============================================================================

describe("End-to-end Core 3: Billing.Invoice (invoice.tt)", () => {
  const invoiceChecked = loadCore("invoice.tt");

  function mkLine(sku: string, priceCents: number, qty: number): TautValue {
    return vStruct("Billing.Invoice", "LineItem", {
      sku: vText(sku),
      unit_price: vDomain("Billing.Invoice", "UnitPrice", {
        kind: "Decimal53",
        coeff: priceCents,
        scale: 2,
      }),
      qty: vDomain("Billing.Invoice", "Qty", { kind: "Int", value: qty }),
    });
  }

  function mkTaxRate(bps: number): TautValue {
    return vDomain("Billing.Invoice", "TaxRate", {
      kind: "Decimal53",
      coeff: bps,
      scale: 4,
    });
  }

  function mkInvoiceUsd(cents: number): TautValue {
    return vDomain("Billing.Invoice", "InvoiceUsd", {
      kind: "Decimal53",
      coeff: cents,
      scale: 2,
    });
  }

  test("computes exact HalfEven invoice totals with fold invariant & sum_by verification", () => {
    // 1. Empty invoice
    const empty = runModuleFn(invoiceChecked, "compute_totals", [vArray([]), mkTaxRate(825)], {
      checkContracts: true,
    });
    expect(empty).toEqual({
      ok: true,
      value: vStruct("Billing.Invoice", "InvoiceTotals", {
        subtotal: mkInvoiceUsd(0),
        tax: mkInvoiceUsd(0),
        grand_total: mkInvoiceUsd(0),
      }),
    });

    // 2. HalfEven rounding test:
    // Line 1: 1.00 * 1 = 1.00; Line 2: 0.50 * 1 = 0.50 => subtotal = 1.50 (coeff 150)
    // tax_rate = 0.0500 (500): 150 * 500 / 10000 = 7.5 -> HalfEven rounds to 8 (0.08)!
    const tie = runModuleFn(
      invoiceChecked,
      "compute_totals",
      [vArray([mkLine("A", 100, 1), mkLine("B", 50, 1)]), mkTaxRate(500)],
      { checkContracts: true },
    );
    expect(tie).toEqual({
      ok: true,
      value: vStruct("Billing.Invoice", "InvoiceTotals", {
        subtotal: mkInvoiceUsd(150),
        tax: mkInvoiceUsd(8),
        grand_total: mkInvoiceUsd(158),
      }),
    });

    // 3. Large invoice triggering Decimal.mul BigInt fallback:
    // 100 lines * ($1,000,000.00 * 10,000) = $1,000,000,000,000.00 (coeff 10^14)
    // tax_rate = 0.3000 (3000): 10^14 * 3000 = 3 * 10^17 > 2^53 - 1 (BigInt path!)
    // Exact tax = 3 * 10^13 ($300,000,000,000.00), grand_total = 1.3 * 10^14!
    const hugeLines: TautValue[] = [];
    for (let i = 0; i < 100; i++) {
      hugeLines.push(mkLine(`SKU-${i}`, 100_000_000, 10_000));
    }
    const bigRes = runModuleFn(
      invoiceChecked,
      "compute_totals",
      [vArray(hugeLines), mkTaxRate(3000)],
      { checkContracts: true },
    );
    expect(bigRes).toEqual({
      ok: true,
      value: vStruct("Billing.Invoice", "InvoiceTotals", {
        subtotal: mkInvoiceUsd(100_000_000_000_000),
        tax: mkInvoiceUsd(30_000_000_000_000),
        grand_total: mkInvoiceUsd(130_000_000_000_000),
      }),
    });

    // 4. Precondition violation (> 500 items)
    const tooMany: TautValue[] = [];
    for (let i = 0; i < 501; i++) tooMany.push(mkLine("X", 100, 1));
    expectTrap(
      () =>
        runModuleFn(invoiceChecked, "compute_totals", [vArray(tooMany), mkTaxRate(1000)], {
          checkContracts: true,
        }),
      "PreconditionViolation",
    );
  });
});

// =============================================================================
// 4. Self-Tail-Call Optimization (100,000+ steps without stack overflow)
// =============================================================================

describe("Guaranteed self-tail-call loop (SPEC §2.2.4)", () => {
  test("executes 100,000 self-tail-calls in O(1) JS stack depth", () => {
    const mod = compileAndCheck(`
module Bench.TailRec
level L0
realm shared

pub fn sum_down(n: Int, acc: Int) -> Int = {
  if n == 0 {
    acc
  } else {
    sum_down(n: n - 1, acc: acc + n)
  }
}
`);
    const res = runModuleFn(mod, "sum_down", [vInt(100_000), vInt(0)], { checkContracts: false });
    expect(res).toEqual({ ok: true, value: vInt(5_000_050_000) });
  });

  test("preserves self-tail-call optimization across match arms and ? propagation", () => {
    const mod = compileAndCheck(`
module Bench.TailFail
level L0
realm shared

pub error CountErr =
  | Negative

pub fn countdown(n: Int) -> Int
  fails CountErr
= {
  if n < 0 {
    fail Negative
  }
  match n {
    0 => 42,
    _ => countdown(n: n - 1)?,
  }
}
`);
    const ok = runModuleFn(mod, "countdown", [vInt(100_000)], { checkContracts: false });
    expect(ok).toEqual({ ok: true, value: vInt(42) });

    const failRes = runModuleFn(mod, "countdown", [vInt(-1)], { checkContracts: false });
    expect(failRes).toEqual({
      ok: false,
      error: vVariant("Bench.TailFail", "CountErr", "Negative"),
    });
  });
});

// =============================================================================
// 5. Shared Typed DecisionTree (Or-Patterns, Rest Patterns, Unreachable, Try/Catch)
// =============================================================================

describe("Shared DecisionTree execution (or-patterns, { .. }, unreachable, try/catch)", () => {
  test("executes or-patterns with shared bindings and record rest patterns via DecisionTree", () => {
    const mod = compileAndCheck(`
module Demo.Patterns
level L0
realm shared

pub type Event =
  | Created { id: Int, amount: Int }
  | Updated { id: Int, amount: Int, note: Text }
  | Cancelled { id: Int }

pub fn extract(e: Event) -> Int = {
  match e {
    Created { id, amount } | Updated { id, amount, .. } => id * 1000 + amount,
    Cancelled { id } => -id,
  }
}
`);
    expect(
      runModuleFn(mod, "extract", [
        vVariant("Demo.Patterns", "Event", "Created", {
          kind: "Record",
          fields: new Map([
            ["id", vInt(2)],
            ["amount", vInt(345)],
          ]),
        }),
      ]),
    ).toEqual({ ok: true, value: vInt(2345) });

    expect(
      runModuleFn(mod, "extract", [
        vVariant("Demo.Patterns", "Event", "Updated", {
          kind: "Record",
          fields: new Map([
            ["id", vInt(7)],
            ["amount", vInt(89)],
            ["note", vText("ok")],
          ]),
        }),
      ]),
    ).toEqual({ ok: true, value: vInt(7089) });

    expect(
      runModuleFn(mod, "extract", [
        vVariant("Demo.Patterns", "Event", "Cancelled", {
          kind: "Record",
          fields: new Map([["id", vInt(9)]]),
        }),
      ]),
    ).toEqual({ ok: true, value: vInt(-9) });
  });

  test("traps UnreachableExecuted when an unreachable arm is reached at runtime", () => {
    const mod = compileAndCheck(`
module Demo.Unreach
level L0
realm shared

pub type Flag =
  | On
  | Off

pub fn expect_on(f: Flag) -> Int = {
  match f {
    On => 1,
    Off => unreachable,
  }
}
`);
    expect(runModuleFn(mod, "expect_on", [vVariant("Demo.Unreach", "Flag", "On")])).toEqual({
      ok: true,
      value: vInt(1),
    });
    expectTrap(
      () => runModuleFn(mod, "expect_on", [vVariant("Demo.Unreach", "Flag", "Off")]),
      "UnreachableExecuted",
    );
  });

  test("try ... catch catches Fail signals via DecisionTree without catching TautTrap defects", () => {
    const mod = compileAndCheck(`
module Demo.TryCatch
level L0
realm shared

pub error MathErr =
  | BadInput { code: Int }

pub fn risky(x: Int) -> Int
  fails MathErr
= {
  if x < 0 { fail BadInput { code: x } }
  100 / x
}

pub fn safe_call(x: Int) -> Int = {
  try {
    risky(x: x)?
  } catch {
    BadInput { code } => code * -1,
  }
}
`);
    expect(runModuleFn(mod, "safe_call", [vInt(4)])).toEqual({ ok: true, value: vInt(25) });
    expect(runModuleFn(mod, "safe_call", [vInt(-7)])).toEqual({ ok: true, value: vInt(7) });
    // DivByZero is a Defect (TautTrap), NOT a Fail — try/catch MUST NOT catch it!
    expectTrap(() => runModuleFn(mod, "safe_call", [vInt(0)]), "DivByZero");
  });
});

// =============================================================================
// 6. Contract Violations, Path-Sensitive Guards, Domain Intermediates, & Cross-Module
// =============================================================================

describe("Contract checker (--runtime-check-specs), domain intermediates, & signed literals", () => {
  test("catches broken implementation via PostconditionViolation & LoopInvariantViolation", () => {
    const brokenPost = compileAndCheck(`
module Broken.Spec
level L3
realm shared

pub fn bad_double(x: Int) -> Int
  ensures match outcome {
    Ok(r) => r == x + x,
    Fail(_) => false,
  }
= {
  x + 1
}
`);
    expectTrap(
      () => runModuleFn(brokenPost, "bad_double", [vInt(5)], { checkContracts: true }),
      "PostconditionViolation",
    );
    // With checkContracts: false, raw body returns 6
    expect(runModuleFn(brokenPost, "bad_double", [vInt(5)], { checkContracts: false })).toEqual({
      ok: true,
      value: vInt(6),
    });

    const brokenLoop = compileAndCheck(`
module Broken.Loop
level L3
realm shared

import Core.Array

pub fn bad_sum(xs: Array(Int)) -> Int = {
  Array.fold(
    xs,
    init: 1,
    invariant (i, acc) => acc == Array.prefix_sum_by(xs, i, fn(x) => x),
    step: fn(acc, x) => acc + x,
  )
}
`);
    expectTrap(
      () => runModuleFn(brokenLoop, "bad_sum", [vArray([vInt(1), vInt(2)])], { checkContracts: true }),
      "LoopInvariantViolation",
    );
  });

  test("path-sensitive contract evaluation short-circuits guards before partial division", () => {
    const mod = compileAndCheck(`
module Demo.PathSensitive
level L3
realm shared

pub fn safe_div(x: Int) -> Int
  ensures match outcome {
    Ok(r) => if x == 0 { r == 0 } else { r == 100 / x },
    Fail(_) => false,
  }
= {
  if x == 0 { 0 } else { 100 / x }
}
`);
    // At x == 0, `100 / x` is on the untaken else-branch so it must NOT trap DivByZero!
    expect(runModuleFn(mod, "safe_div", [vInt(0)], { checkContracts: true })).toEqual({
      ok: true,
      value: vInt(0),
    });
    expect(runModuleFn(mod, "safe_div", [vInt(4)], { checkContracts: true })).toEqual({
      ok: true,
      value: vInt(25),
    });
  });

  test("domain unnarrowed intermediate allows (a - b + c) without premature trap, traps at narrowing", () => {
    const mod = compileAndCheck(`
module Demo.Domain
level L0
realm shared

pub domain Score = Int in 0..=100

pub fn swing(a: Score, b: Score, c: Score) -> Score = {
  let mid = a - b
  mid + c
}

pub fn overflow_narrow(a: Score, b: Score) -> Score = {
  a + b
}
`);
    // a=10, b=50 => mid = -40 (unnarrowed Score~ allowed!), mid + 60 = 20 (narrowed to 0..=100 OK!)
    const s = (n: number) => vDomain("Demo.Domain", "Score", { kind: "Int", value: n });
    expect(runModuleFn(mod, "swing", [s(10), s(50), s(60)])).toEqual({ ok: true, value: s(20) });

    // a=80, b=30 => 110 violates Score max 100 at return narrowing!
    expectTrap(() => runModuleFn(mod, "overflow_narrow", [s(80), s(30)]), "DomainBoundViolation");
  });

  test("Int32.MIN literal (-2147483648), pipe |>, and multi-module program execution", () => {
    const modA = parseModule(`
module Math.Util
level L0
realm shared

pub fn neg_min32() -> Int32 = {
  -2147483648
}

pub fn add_one(x: Int) -> Int = {
  x + 1
}
`);
    const modB = parseModule(`
module App.Main
level L0
realm shared

import Math.Util

pub fn piped(x: Int) -> Int = {
  x |> Util.add_one
}
`);
    const prog = typecheckProgram([modA, modB]);
    expect(runProgramFn(prog, "Math.Util", "neg_min32", [])).toEqual({
      ok: true,
      value: vInt32(-2_147_483_648),
    });
    expect(runProgramFn(prog, "App.Main", "piped", [vInt(41)])).toEqual({
      ok: true,
      value: vInt(42),
    });

    // ReferenceInterpreter top-level let evaluation
    const modTop = compileAndCheck(`
module Demo.Top
level L0
realm shared

pub let answer: Int = 21 + 21
`);
    const interp = ReferenceInterpreter.fromModule(modTop);
    expect(interp.getTopValue("Demo.Top", "answer")).toEqual(vInt(42));
  });

  test("Opaque invariants, Struct construction invariants, negative-only domains, & stdlib built-ins", () => {
    const mod = compileAndCheck(`
module Demo.Full
level L0
realm shared

import Core.Text
import Core.Array
import Core.Decimal
import Core.Int
import Core.Float64

pub domain Temp = Int in -100..=-1

pub opaque type NonEmpty = Text
  invariant !Text.is_empty(self)

pub struct PairSum {
  a: Int,
  b: Int,
}
  invariant self.a + self.b <= 10

pub fn make_non_empty(s: Text) -> NonEmpty = {
  s
}

pub fn make_pair(a: Int, b: Int) -> PairSum = {
  PairSum { a: a, b: b }
}

pub fn cold_temp() -> Temp = {
  -50
}

pub fn text_order_diff() -> (Int, Int, Int, Int) = {
  (
    Text.compare_scalar(lhs: "\\u{10000}", rhs: "\\u{E000}"),
    Text.compare_utf16(lhs: "\\u{10000}", rhs: "\\u{E000}"),
    Text.utf8_byte_len("😀"),
    Text.scalar_count("😀a"),
  )
}

pub fn array_ops(xs: Array(Int)) -> (Int, Bool, Bool, Int) = {
  let ys = Array.push(xs, value: 4)
  let zs = Array.concat(ys, ys: [5])
  let doubled = Array.map(zs, fn(x) => x * 2)
  let sum = doubled |> Array.fold(init: 0, step: fn(acc, x) => acc + x)
  (
    Array.count_by(doubled, fn(x) => x > 4),
    Array.all(doubled, fn(x) => x > 0),
    Array.contains(doubled, 10),
    sum,
  )
}

pub fn exact_div_and_euclid() -> (Decimal53(2), Int, Int, Int) = {
  let d = Decimal.div(4_000_000_000_000.01d, divisor: 0.05d, to: 2, round: HalfEven)
  (
    d,
    Int.div_euclid(lhs: -7, rhs: 3),
    Int.rem_euclid(lhs: -7, rhs: 3),
    Float64.total_cmp(lhs: -0.0, rhs: 0.0),
  )
}
`);

    // Opaque invariant enforced on construction
    expect(runModuleFn(mod, "make_non_empty", [vText("ok")])).toEqual({
      ok: true,
      value: vOpaque("Demo.Full", "NonEmpty", vText("ok")),
    });
    expectTrap(() => runModuleFn(mod, "make_non_empty", [vText("")]), "InvariantViolation");

    // Struct invariant enforced on construction even with checkContracts: false
    expect(runModuleFn(mod, "make_pair", [vInt(4), vInt(6)], { checkContracts: false })).toEqual({
      ok: true,
      value: vStruct("Demo.Full", "PairSum", { a: vInt(4), b: vInt(6) }),
    });
    expectTrap(
      () => runModuleFn(mod, "make_pair", [vInt(5), vInt(6)], { checkContracts: false }),
      "InvariantViolation",
    );

    // Negative-only domain literal (-50 in -100..=-1)
    expect(runModuleFn(mod, "cold_temp", [])).toEqual({
      ok: true,
      value: vDomain("Demo.Full", "Temp", { kind: "Int", value: -50 }),
    });

    // Text scalar vs UTF-16 order + UTF-8 byte len + scalar count
    expect(runModuleFn(mod, "text_order_diff", [])).toEqual({
      ok: true,
      value: vTuple([vInt(1), vInt(-1), vInt(4), vInt(2)]),
    });

    // Array push/concat/map/piped fold/count_by/all/contains
    expect(runModuleFn(mod, "array_ops", [vArray([vInt(1), vInt(2), vInt(3)])])).toEqual({
      ok: true,
      value: vTuple([vInt(3), vBool(true), vBool(true), vInt(30)]),
    });

    // Exact Decimal53.div (Astra bug vector) + Int Euclidean + Float64.total_cmp(-0.0, +0.0)
    expect(runModuleFn(mod, "exact_div_and_euclid", [])).toEqual({
      ok: true,
      value: vTuple([
        { kind: "Decimal53", coeff: 8_000_000_000_000_020, scale: 2 },
        vInt(-3),
        vInt(2),
        vInt(-1),
      ]),
    });
  });

  test("regressions for #47 (1-8): container narrowing, contract WD/requires, domain invariants, opaque containers/unwrapping, ADT payload validation, ArrayBuilder, FiniteFloat % 0", () => {
    // 1. Container narrowing: returning `(a - b, a + b)` bound in `let pair` as `(Score, Score)`
    const modContainer = compileAndCheck(`
module Reg.Container
level L0
realm shared

pub domain Score = Int in 0..=100

pub fn pair_narrow(a: Score, b: Score) -> (Score, Score) = {
  let pair = (a - b, a + b)
  pair
}
`);
    const sc = (n: number) => vDomain("Reg.Container", "Score", { kind: "Int", value: n });
    expect(runModuleFn(modContainer, "pair_narrow", [sc(40), sc(10)])).toEqual({
      ok: true,
      value: vTuple([sc(30), sc(50)]),
    });
    expectTrap(
      () => runModuleFn(modContainer, "pair_narrow", [sc(10), sc(40)]),
      "DomainBoundViolation",
    );
    expectTrap(
      () => runModuleFn(modContainer, "pair_narrow", [sc(80), sc(30)]),
      "DomainBoundViolation",
    );

    // 2. Domain.from_int / from_decimal inside contracts enforces WD bounds check
    const modContractWd = compileAndCheck(`
module Reg.ContractWd
level L3
realm shared

pub domain Units = Int in 0..=100

pub fn bad_spec(x: Int) -> Units
  ensures match outcome {
    Ok(u) => u == Units.from_int(x),
    Fail(_) => false,
  }
= {
  Units.from_int(0)
}
`);
    expectTrap(
      () => runModuleFn(modContractWd, "bad_spec", [vInt(-5)], { checkContracts: true }),
      "DomainBoundViolation",
    );

    // 3. DomainDecl.invariants enforced on from_int, literals, narrowing, and inputs
    const modDomInv = compileAndCheck(`
module Reg.DomInv
level L0
realm shared

pub domain EvenScore = Int in 0..=100
  invariant self % 2 == 0

pub fn mk_even(x: Int) -> EvenScore = {
  EvenScore.from_int(x)
}

pub fn echo_even(e: EvenScore) -> EvenScore = {
  e
}
`);
    const ev = (n: number) => vDomain("Reg.DomInv", "EvenScore", { kind: "Int", value: n });
    expect(runModuleFn(modDomInv, "mk_even", [vInt(42)])).toEqual({ ok: true, value: ev(42) });
    expectTrap(() => runModuleFn(modDomInv, "mk_even", [vInt(3)]), "InvariantViolation");
    expectTrap(
      () => runModuleFn(modDomInv, "echo_even", [ev(3)], { checkContracts: true }),
      "InvariantViolation",
    );

    // 4. Callee `requires` enforced when called inside `ensures`
    const modCalleeReq = compileAndCheck(`
module Reg.CalleeReq
level L3
realm shared

pub fn pos_only(n: Int) -> Int
  requires n > 0
= {
  n
}

pub fn caller(x: Int) -> Int
  ensures match outcome {
    Ok(r) => r == pos_only(n: x),
    Fail(_) => false,
  }
= {
  x
}
`);
    expect(runModuleFn(modCalleeReq, "caller", [vInt(5)], { checkContracts: true })).toEqual({
      ok: true,
      value: vInt(5),
    });
    expectTrap(
      () => runModuleFn(modCalleeReq, "caller", [vInt(0)], { checkContracts: true }),
      "PreconditionViolation",
    );

    // 6. Opaque wrapping in containers & unwrapping in annotated `let raw: Text = id`
    const modOpaque = compileAndCheck(`
module Reg.Opaque
level L0
realm shared

import Core.Text

pub opaque type NonEmpty = Text
  invariant !Text.is_empty(self)

pub fn mk_tuple(s: Text) -> (NonEmpty, Int) = {
  (s, 1)
}

pub fn unwrap_let(id: NonEmpty) -> Bool = {
  let raw: Text = id
  raw == "abc"
}
`);
    expect(runModuleFn(modOpaque, "mk_tuple", [vText("hi")])).toEqual({
      ok: true,
      value: vTuple([vOpaque("Reg.Opaque", "NonEmpty", vText("hi")), vInt(1)]),
    });
    expectTrap(() => runModuleFn(modOpaque, "mk_tuple", [vText("")]), "InvariantViolation");
    expect(
      runModuleFn(modOpaque, "unwrap_let", [vOpaque("Reg.Opaque", "NonEmpty", vText("abc"))]),
    ).toEqual({ ok: true, value: vBool(true) });

    // 7. validateValueInvariants recurses into generic ADT payloads & generic Struct fields
    const modAdtInv = compileAndCheck(`
module Reg.AdtInv
level L0
realm shared

pub struct PairSum {
  a: Int,
  b: Int,
}
  invariant self.a + self.b <= 10

pub type Opt(a) =
  | None
  | Some(a)

pub fn inspect(o: Opt(PairSum)) -> Int = {
  match o {
    None => 0,
    Some(p) => p.a + p.b,
  }
}
`);
    expect(
      runModuleFn(
        modAdtInv,
        "inspect",
        [
          vVariant("Reg.AdtInv", "Opt", "Some", {
            kind: "Tuple",
            args: [vStruct("Reg.AdtInv", "PairSum", { a: vInt(3), b: vInt(4) })],
          }),
        ],
        { checkContracts: true },
      ),
    ).toEqual({ ok: true, value: vInt(7) });
    expectTrap(
      () =>
        runModuleFn(
          modAdtInv,
          "inspect",
          [
            vVariant("Reg.AdtInv", "Opt", "Some", {
              kind: "Tuple",
              args: [vStruct("Reg.AdtInv", "PairSum", { a: vInt(9), b: vInt(9) })],
            }),
          ],
          { checkContracts: true },
        ),
      "InvariantViolation",
    );

    // 8. FiniteFloat % 0 traps DivByZero (matching finiteFloatDiv)
    const modFloatRem = compileAndCheck(`
module Reg.FloatRem
level L0
realm shared

pub fn rem_ff(a: FiniteFloat, b: FiniteFloat) -> FiniteFloat = {
  a % b
}
`);
    expect(runModuleFn(modFloatRem, "rem_ff", [vFiniteFloat(7.5), vFiniteFloat(2.0)])).toEqual({
      ok: true,
      value: vFiniteFloat(1.5),
    });
    expectTrap(
      () => runModuleFn(modFloatRem, "rem_ff", [vFiniteFloat(7.5), vFiniteFloat(0.0)]),
      "DivByZero",
    );

    // 5. Array.build + ArrayBuilder.push / .len + escaped builder BuilderFinished trap
    const buildAst = parseModule(`
module Reg.Build
level L0
realm shared

pub fn build_three() -> Array(Int) = {
  Array.build(fn(b) => {
    ArrayBuilder.push(b, 10)
    b.push(20)
    b.push(b.len + 28)
  })
}
`);
    // Construct minimal CheckedModule directly for Array.build (pending stdlib registration in typecheck.ts)
    const buildFnDecl = buildAst.decls[0]!;
    if (buildFnDecl.kind !== "FnDecl") throw new Error("expected FnDecl");
    const buildChecked: CheckedModule = {
      module: buildAst,
      iface: {
        moduleName: "Reg.Build",
        realm: "shared",
        effectiveRealm: "shared",
        domains: new Map(),
        opaques: new Map(),
        structs: new Map(),
        adts: new Map(),
        errors: new Map(),
        fns: new Map([
          [
            "build_three",
            {
              moduleName: "Reg.Build",
              name: "build_three",
              isPub: true,
              isExport: false,
              isCommutative: false,
              isContractOnly: false,
              typeParams: [],
              params: [],
              returnType: { kind: "Array", element: { kind: "Int" } },
              fails: [],
              uses: [],
            },
          ],
        ]),
        values: new Map(),
      },
      exprTypes: new Map(),
      compiledMatches: new Map(),
      narrowings: [],
      opaqueObligations: [],
      fnSigs: new Map([
        [
          buildFnDecl,
          {
            moduleName: "Reg.Build",
            name: "build_three",
            isPub: true,
            isExport: false,
            isCommutative: false,
            isContractOnly: false,
            typeParams: [],
            params: [],
            returnType: { kind: "Array", element: { kind: "Int" } },
            fails: [],
            uses: [],
          },
        ],
      ]),
    };
    expect(runModuleFn(buildChecked, "build_three", [], { checkContracts: false })).toEqual({
      ok: true,
      value: vArray([vInt(10), vInt(20), vInt(30)]),
    });

    // Verify ArrayBuilderVal sealing after finish()
    const rawBuilder = new ArrayBuilder<TautValue>();
    const bVal: ArrayBuilderVal = { kind: "ArrayBuilder", builder: rawBuilder };
    bVal.builder.push(vInt(1));
    expect(bVal.builder.len).toBe(1);
    expect(bVal.builder.finish()).toEqual([vInt(1)]);
    expectTrap(() => bVal.builder.push(vInt(2)), "BuilderFinished");
  });
});
