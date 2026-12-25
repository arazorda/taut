import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { TautTrap } from "../src/errors.ts";
import {
  ReferenceInterpreter,
  runModuleFn,
  runProgramFn,
  V_UNIT,
  vArray,
  vBool,
  vDecimal53,
  vDomain,
  vFiniteFloat,
  vInt,
  vInt32,
  vOpaque,
  vStruct,
  vText,
  vTuple,
  vVariant,
  vWrapInt32,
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

// ============================================================================
// 11. Hardening #59: B1–B5 Soundness, Majors 1–7, & P1/P2 Stress/Perf
// ============================================================================

describe("Hardening #59: B1–B5 soundness, Majors 1–7, & P1/P2 perf", () => {
  test("B1: lambda/closure & Array.fold coerce params and return values (domains & opaques)", () => {
    const modFoldDom = compileAndCheck(`
module H59.B1FoldDom
level L3
realm shared
import Core.Array

pub domain D = Int in 0..=10

pub fn f(xs: Array(D)) -> D = {
  Array.fold(xs, init: 0, step: fn(acc: D, x: D) => acc - x)
}
`);
    expectTrap(
      () =>
        runModuleFn(modFoldDom, "f", [
          vArray([vDomain("H59.B1FoldDom", "D", vInt(2))]),
        ]),
      "DomainBoundViolation",
    );

    const modFoldOpaque = compileAndCheck(`
module H59.B1FoldOpaque
level L3
realm shared
import Core.Array
import Core.Text

pub opaque type Id = Text
  invariant !Text.is_empty(self)

pub fn f() -> Id = {
  Array.fold([1], init: "", step: fn(acc: Id, _: Int) => acc)
}

pub fn ret_bad() -> Id = {
  let g: fn(Text) -> Id = fn(s: Text) => s
  g("")
}

pub fn abandoned() -> Int = {
  let g: fn(Text) -> Id = fn(s: Text) => s
  let _ = g("")
  1
}
`);
    expectTrap(() => runModuleFn(modFoldOpaque, "f", []), "InvariantViolation");
    expectTrap(() => runModuleFn(modFoldOpaque, "ret_bad", []), "InvariantViolation");
    expectTrap(() => runModuleFn(modFoldOpaque, "abandoned", []), "InvariantViolation");

    const modLamTuple = compileAndCheck(`
module H59.B1LamTuple
level L3
realm shared

pub domain D = Int in 0..=10

pub fn tuple_ret(x: D) -> Int = {
  let g: fn(D) -> (D, Int) = fn(a: D) => (a + a, 1)
  let (_, n) = g(x)
  n
}

pub fn param_hide(x: D) -> Int = {
  let g: fn(D) -> Int = fn(_: D) => 1
  g(x + x)
}
`);
    expectTrap(
      () => runModuleFn(modLamTuple, "tuple_ret", [vDomain("H59.B1LamTuple", "D", vInt(8))]),
      "DomainBoundViolation",
    );
    expectTrap(
      () => runModuleFn(modLamTuple, "param_hide", [vDomain("H59.B1LamTuple", "D", vInt(8))]),
      "DomainBoundViolation",
    );
  });

  test("B2: contract mode enforces struct/ADT/domain/opaque/let invariants & bounds while keeping arithmetic unbounded", () => {
    const modContract = compileAndCheck(`
module H59.B2Contract
level L3
realm shared
import Core.Text

pub domain D = Int in 0..=10
pub domain Even = Int in 0..=10
  invariant self % 2 == 0
pub opaque type Id = Text
  invariant !Text.is_empty(self)

pub struct S { id: Id }
pub struct BoxD { d: D }
pub struct ArrD { xs: Array(D) }
pub type Wrap = | W(D)

pub fn bad_struct_opaque() -> Int
  ensures {
    let _ = S { id: "" }
    true
  }
= 1

pub fn bad_struct_array(x: D) -> Int
  ensures {
    let _ = ArrD { xs: [x + x] }
    true
  }
= 1

pub fn bad_struct_direct(x: D) -> Int
  ensures {
    let _ = BoxD { d: x + x }
    true
  }
= 1

pub fn bad_ctor(x: D) -> Int
  ensures {
    let _ = W(x + x)
    true
  }
= 1

pub fn bad_domain_fn(x: D) -> Int
  ensures {
    let _ = D.from_int(x + x)
    true
  }
= 1

pub fn bad_domain_inv_fn() -> Int
  ensures {
    let _ = Even.from_int(3)
    true
  }
= 1

pub fn bad_let_opaque() -> Int
  ensures {
    let _: Id = ""
    true
  }
= 1

pub fn bad_let_domain(x: D) -> Int
  ensures {
    let y: D = x + x
    y == y
  }
= 1

pub fn good_struct_opaque() -> S
  ensures match outcome { Ok(s) => s == S { id: "x" }, Fail(_) => false }
= S { id: "x" }

pub fn unbounded_mid(x: Int) -> Int
  ensures match outcome { Ok(r) => (x + x) - x == r, Fail(_) => false }
= x
`);
    const d8 = vDomain("H59.B2Contract", "D", vInt(8));
    expectTrap(() => runModuleFn(modContract, "bad_struct_opaque", []), "InvariantViolation");
    expectTrap(() => runModuleFn(modContract, "bad_struct_array", [d8]), "DomainBoundViolation");
    expectTrap(() => runModuleFn(modContract, "bad_struct_direct", [d8]), "DomainBoundViolation");
    expectTrap(() => runModuleFn(modContract, "bad_ctor", [d8]), "DomainBoundViolation");
    expectTrap(() => runModuleFn(modContract, "bad_domain_fn", [d8]), "DomainBoundViolation");
    expectTrap(() => runModuleFn(modContract, "bad_domain_inv_fn", []), "InvariantViolation");
    expectTrap(() => runModuleFn(modContract, "bad_let_opaque", []), "InvariantViolation");
    expectTrap(() => runModuleFn(modContract, "bad_let_domain", [d8]), "DomainBoundViolation");
    expect(runModuleFn(modContract, "good_struct_opaque", [])).toEqual({
      ok: true,
      value: vStruct("H59.B2Contract", "S", {
        id: vOpaque("H59.B2Contract", "Id", vText("x")),
      }),
    });
    expect(runModuleFn(modContract, "unbounded_mid", [vInt(9_007_199_254_740_991)])).toEqual({
      ok: true,
      value: vInt(9_007_199_254_740_991),
    });

    // Struct invariant callee requires fires even when checkContracts: false
    const modInvCallee = compileAndCheck(`
module H59.B2InvCallee
level L3
realm shared

pub fn g(n: Int) -> Bool
  requires n > 0
= n > 0

pub struct S { n: Int }
  invariant g(n: self.n)

pub fn mk(n: Int) -> S = S { n: n }
`);
    expectTrap(
      () => runModuleFn(modInvCallee, "mk", [vInt(0)], { checkContracts: false }),
      "PreconditionViolation",
    );
    expectTrap(
      () => runModuleFn(modInvCallee, "mk", [vInt(0)], { checkContracts: true }),
      "PreconditionViolation",
    );
  });

  test("B3: TCO preserves closure capture per iteration and discharges every tail-call ensures frame LIFO", () => {
    const modCapture = compileAndCheck(`
module H59.B3Capture
level L3
realm shared

pub fn loop_cap(n: Int, f: fn() -> Int) -> Int = {
  if n == 0 {
    f()
  } else {
    loop_cap(n: n - 1, f: fn() => n)
  }
}

pub fn run() -> Int = loop_cap(n: 3, f: fn() => 99)
`);
    expect(runModuleFn(modCapture, "run", [])).toEqual({ ok: true, value: vInt(1) });

    // TCO ensures frame check on Ok return
    const modTcoEnsures = compileAndCheck(`
module H59.B3TcoEnsures
level L3
realm shared

pub fn f(n: Int) -> Int
  ensures match outcome { Ok(r) => r == n, Fail(_) => false }
= {
  if n == 0 { 0 } else { f(n: n - 1) }
}
`);
    expectTrap(() => runModuleFn(modTcoEnsures, "f", [vInt(2)]), "PostconditionViolation");

    // TCO ensures frame check on Fail return
    const modTcoFail = compileAndCheck(`
module H59.B3TcoFail
level L3
realm shared

pub error Boom = | Boom

pub fn f(n: Int) -> Int
  fails Boom
  ensures match outcome { Ok(_) => true, Fail(_) => n == 0 }
= {
  if n == 0 { fail Boom } else { f(n: n - 1)? }
}
`);
    expectTrap(() => runModuleFn(modTcoFail, "f", [vInt(2)]), "PostconditionViolation");
  });

  test("B4: WrapInt32 stays exact 32-bit wrapping in contracts (never promoted to MathInt)", () => {
    const modWrap = compileAndCheck(`
module H59.B4Wrap
level L3
realm shared

pub fn wrap_post(x: WrapInt32) -> WrapInt32
  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }
= x + 1

pub fn wrap_req(x: WrapInt32) -> WrapInt32
  requires x + 1 > x
= x

pub fn wrap_lit() -> WrapInt32 = 4294967295
`);
    expect(runModuleFn(modWrap, "wrap_post", [vWrapInt32(2_147_483_647)])).toEqual({
      ok: true,
      value: vWrapInt32(-2_147_483_648),
    });
    expectTrap(
      () => runModuleFn(modWrap, "wrap_req", [vWrapInt32(2_147_483_647)]),
      "PreconditionViolation",
    );
    expect(runModuleFn(modWrap, "wrap_lit", [])).toEqual({
      ok: true,
      value: vWrapInt32(-1),
    });
  });

  test("B5: strict left-to-right call-by-value coerces each arg BEFORE evaluating subsequent args", () => {
    const modCbv = compileAndCheck(`
module H59.B5Cbv
level L3
realm shared
import Core.Text

pub domain D = Int in 0..=10
pub opaque type Id = Text
  invariant !Text.is_empty(self)
pub error Boom = | Boom

pub fn take_id(id: Id, n: Int) -> Int = n
pub fn take_d(d: D, n: Int) -> Int = n
pub fn bad_fail() -> Int fails Boom = { fail Boom }

pub fn test_opaque_div0() -> Int = take_id(id: "", n: 1 / 0)
pub fn test_opaque_fail() -> Int fails Boom = take_id(id: "", n: bad_fail()?)
pub fn test_domain_div0(x: D) -> Int = take_d(d: x + x, n: 1 / 0)
pub fn test_tuple_div0(x: D) -> (D, Int) = (x + x, 1 / 0)
pub fn test_try_order() -> Int = {
  try take_id(id: "", n: bad_fail()?)
  catch { Boom => 99 }
}
`);
    const d8 = vDomain("H59.B5Cbv", "D", vInt(8));
    expectTrap(() => runModuleFn(modCbv, "test_opaque_div0", []), "InvariantViolation");
    expectTrap(() => runModuleFn(modCbv, "test_opaque_fail", []), "InvariantViolation");
    expectTrap(() => runModuleFn(modCbv, "test_domain_div0", [d8]), "DomainBoundViolation");
    expectTrap(() => runModuleFn(modCbv, "test_tuple_div0", [d8]), "DomainBoundViolation");
    expectTrap(() => runModuleFn(modCbv, "test_try_order", []), "InvariantViolation");
  });

  test("Majors 1–7: pipe-?, pipe/bool/contract TCO, forward top-level let, opaque unwrap, piped measures, entry validation, guard-if Unit", () => {
    const modMajors = compileAndCheck(`
module H59.Majors
level L3
realm shared
import Core.Array
import Core.Text

pub domain D = Int in 0..=10
pub domain E = Int in 0..=10
pub opaque type Flag = Bool
  invariant self == true || self == false
pub opaque type OInt = Int
  invariant self >= 0

pub error Boom = | Boom

pub let a: Int = b + 1
pub let b: Int = 41

pub fn read_a() -> Int = a

pub fn fallible_id(_ x: Int) -> Int fails Boom = x

pub fn pipe_q() -> Int fails Boom = 1 |> fallible_id()?

pub fn pipe_tco(n: Int) -> Int = {
  if n == 0 { 42 } else { (n - 1) |> pipe_tco }
}

pub fn bool_tco(n: Int) -> Bool = {
  if n == 0 { true } else { true && bool_tco(n: n - 1) }
}

pub fn contract_tco_helper(n: Int) -> Int = {
  if n == 0 { 0 } else { contract_tco_helper(n: n - 1) }
}

pub fn contract_tco(n: Int) -> Int
  ensures match outcome { Ok(r) => r == contract_tco_helper(n: n), Fail(_) => false }
= 0

pub fn opaque_if(flag: Flag, x: OInt) -> Int = {
  let n: Int = x
  if flag { n + 1 } else { 0 }
}

pub fn opaque_ret(x: OInt) -> Int = x

pub fn piped_measures(xs: Array(D)) -> D
  ensures match outcome {
    Ok(r) =>
      r == (xs |> Array.sum_by(fn(x: D) => x))
      && r == (xs |> Array.prefix_sum_by(Array.len(xs), fn(x: D) => x)),
    Fail(_) => false,
  }
= {
  Array.fold(xs, init: 0, step: fn(acc: D, x: D) => acc + x)
}

pub fn guard_unit(c: Bool) -> ()
  ensures match outcome { Ok(r) => r == (), Fail(_) => false }
= {
  if c { 1 }
}

pub fn check_d(d: D) -> D = d
pub fn check_dec(d: Decimal53(2)) -> Decimal53(2) = d
`);
    // Major 3: forward top-level let
    expect(runModuleFn(modMajors, "read_a", [])).toEqual({ ok: true, value: vInt(42) });
    // Major 1: 1 |> mk_fn()?
    expect(runModuleFn(modMajors, "pipe_q", [])).toEqual({ ok: true, value: vInt(1) });
    // Major 2: 100k pipe TCO, bool TCO, contract TCO
    expect(runModuleFn(modMajors, "pipe_tco", [vInt(100_000)], { checkContracts: false })).toEqual({
      ok: true,
      value: vInt(42),
    });
    expect(runModuleFn(modMajors, "bool_tco", [vInt(100_000)], { checkContracts: false })).toEqual({
      ok: true,
      value: vBool(true),
    });
    expect(runModuleFn(modMajors, "contract_tco", [vInt(100_000)], { checkContracts: true })).toEqual({
      ok: true,
      value: vInt(0),
    });
    // Major 4: opaque unwrapping in `if` & arithmetic
    expect(
      runModuleFn(modMajors, "opaque_if", [
        vOpaque("H59.Majors", "Flag", vBool(true)),
        vOpaque("H59.Majors", "OInt", vInt(41)),
      ]),
    ).toEqual({ ok: true, value: vInt(42) });
    // Major 5: piped Array.sum_by & Array.prefix_sum_by (both non-empty & empty typedZero!)
    const d1 = vDomain("H59.Majors", "D", vInt(1));
    const d0 = vDomain("H59.Majors", "D", vInt(0));
    expect(runModuleFn(modMajors, "piped_measures", [vArray([d1])])).toEqual({
      ok: true,
      value: d1,
    });
    expect(runModuleFn(modMajors, "piped_measures", [vArray([])])).toEqual({
      ok: true,
      value: d0,
    });
    // Major 6: strict entry validation (domain mismatch, scale mismatch)
    expectTrap(
      () => runModuleFn(modMajors, "check_d", [vDomain("H59.Majors", "E", vInt(1))]),
      "DomainMismatch",
    );
    expectTrap(
      () => runModuleFn(modMajors, "check_dec", [vDecimal53(100, 3)]),
      "ScaleMismatch",
    );
    // Major 7: guard-form `if` without `else` evaluates to Unit
    expect(runModuleFn(modMajors, "guard_unit", [vBool(true)])).toEqual({
      ok: true,
      value: V_UNIT,
    });
    expect(runModuleFn(modMajors, "guard_unit", [vBool(false)])).toEqual({
      ok: true,
      value: V_UNIT,
    });
  });

  test("Perf P1: 500-item invoice.tt with contracts, depth-17 shared DAGs, and 20,000-node linked lists", () => {
    // 1. 500-item invoice.tt with checkContracts: true (incremental prefix_sum_by cache)
    const invChecked = loadCore("invoice.tt");
    const lines500 = vArray(
      Array.from({ length: 500 }, (_, i) =>
        vStruct("Billing.Invoice", "LineItem", {
          sku: vText(`SKU-${i}`),
          qty: vDomain("Billing.Invoice", "Qty", vInt(2)),
          unit_price: vDomain("Billing.Invoice", "UnitPrice", vDecimal53(150, 2)),
        }),
      ),
    );
    const taxRate = vDomain("Billing.Invoice", "TaxRate", vDecimal53(875, 4));
    const invOut = runModuleFn(invChecked, "compute_totals", [lines500, taxRate], {
      checkContracts: true,
    });
    expect(invOut.ok).toBe(true);
    if (invOut.ok && invOut.value.kind === "Struct") {
      expect(invOut.value.fields.get("subtotal")).toEqual(
        vDomain("Billing.Invoice", "InvoiceUsd", vDecimal53(150_000, 2)),
      );
      expect(invOut.value.fields.get("tax")).toEqual(
        vDomain("Billing.Invoice", "InvoiceUsd", vDecimal53(13_125, 2)),
      );
      expect(invOut.value.fields.get("grand_total")).toEqual(
        vDomain("Billing.Invoice", "InvoiceUsd", vDecimal53(163_125, 2)),
      );
    }

    // 2. Two distinct depth-17 shared binary DAGs (131,072 paths each)
    const dagMod = compileAndCheck(`
module H59.Dag
level L3
realm shared

pub type Tree = | Leaf(Int) | Node(Tree, Tree)

pub fn same(a: Tree, b: Tree) -> Bool
  ensures match outcome { Ok(r) => r == (a == b), Fail(_) => false }
= a == b
`);
    const mkDag = (depth: number): TautValue => {
      let node: TautValue = vVariant("H59.Dag", "Tree", "Leaf", {
        kind: "Tuple",
        args: [vInt(1)],
      });
      for (let i = 0; i < depth; i++) {
        node = vVariant("H59.Dag", "Tree", "Node", { kind: "Tuple", args: [node, node] });
      }
      return node;
    };
    const tDag0 = performance.now();
    const dagOut = runModuleFn(dagMod, "same", [mkDag(17), mkDag(17)], { checkContracts: true });
    const tDag1 = performance.now();
    expect(dagOut).toEqual({ ok: true, value: vBool(true) });
    expect(tDag1 - tDag0).toBeLessThan(250);

    // 3. Two distinct 20,000-node deep linked lists (zero JS stack overflow)
    const listMod = compileAndCheck(`
module H59.List
level L3
realm shared

pub type List = | Nil | Cons(Int, List)

pub fn same_list(a: List, b: List) -> Bool
  ensures match outcome { Ok(r) => r == (a == b), Fail(_) => false }
= a == b
`);
    const mkList = (n: number): TautValue => {
      let cur: TautValue = vVariant("H59.List", "List", "Nil", { kind: "Nullary" });
      for (let i = 0; i < n; i++) {
        cur = vVariant("H59.List", "List", "Cons", { kind: "Tuple", args: [vInt(i), cur] });
      }
      return cur;
    };
    const listOut = runModuleFn(listMod, "same_list", [mkList(20_000), mkList(20_000)], {
      checkContracts: true,
    });
    expect(listOut).toEqual({ ok: true, value: vBool(true) });
  });

  test("Follow-up #64: prefix_sum_by cache skips inner invariant let bindings & WrapInt32 wide switch (>= 8 arms)", () => {
    // 1. Inner `let k = i` captured by prefix_sum_by lambda inside Array.fold invariant MUST NOT reuse stale sum!
    const modPrefixLet = compileAndCheck(`
module H64.PrefixLet
level L3
realm shared
import Core.Array

pub fn sum_with_inner_let(xs: Array(Int)) -> Int = {
  Array.fold(
    xs,
    init: 0,
    invariant (i, acc) => {
      let k = i
      Array.prefix_sum_by(xs, i, fn(x: Int) => x + k) == acc + i * i
    },
    step: fn(acc: Int, x: Int) => acc + x,
  )
}
`);
    expect(
      runModuleFn(modPrefixLet, "sum_with_inner_let", [vArray([vInt(10), vInt(20), vInt(30)])], {
        checkContracts: true,
      }),
    ).toEqual({ ok: true, value: vInt(60) });

    // 2. Wide WrapInt32 switch (>= 8 branches) canonicalizes 4294967295 to -1 in fast index
    const modWideWrap = compileAndCheck(`
module H64.WideWrap
level L3
realm shared

pub fn wide_wrap(x: WrapInt32) -> Int = {
  match x {
    0 => 0,
    1 => 1,
    2 => 2,
    3 => 3,
    4 => 4,
    5 => 5,
    6 => 6,
    7 => 7,
    4294967295 => 99,
    _ => -1,
  }
}
`);
    expect(runModuleFn(modWideWrap, "wide_wrap", [vWrapInt32(-1)])).toEqual({
      ok: true,
      value: vInt(99),
    });
    expect(runModuleFn(modWideWrap, "wide_wrap", [vWrapInt32(5)])).toEqual({
      ok: true,
      value: vInt(5),
    });
  });

  test("Final Polish #89 (H1–H5): annotated let with FnType, container path narrowings, end-to-end ArrayBuilder, closure capture in contracts", () => {
    // H2: annotated let containing FnType coerces sibling domain element!
    const modH2 = compileAndCheck(`
module H89.LetFn
level L3
realm shared

pub domain Usd = Decimal53(2) in 0.00d..=100.00d

pub fn bad_let_fn(a: Usd, b: Usd) -> Bool = {
  let t = (a - b, fn(x: Int) => x)
  let q: (Usd, fn(Int) -> Int) = t
  q.0 >= Usd.zero
}
`);
    expectTrap(
      () =>
        runModuleFn(modH2, "bad_let_fn", [
          vDomain("H89.LetFn", "Usd", vDecimal53(100, 2)),
          vDomain("H89.LetFn", "Usd", vDecimal53(200, 2)),
        ]),
      "DomainBoundViolation",
    );

    // H3: container path narrowings on Array.concat & generic container return
    const modH3 = compileAndCheck(`
module H89.PathNarrow
level L3
realm shared
import Core.Array

pub domain Usd = Decimal53(2) in 0.00d..=100.00d

pub fn bad_concat(xs: Array(Usd), a: Usd, b: Usd) -> Bool = {
  Array.concat(xs, ys: [a - b])[1] >= Usd.zero
}

pub fn snd(a: t, y: t) -> t = y

pub fn bad_generic(xs: Array(Usd), a: Usd, b: Usd) -> Bool = {
  snd(a: xs, y: [a - b])[0] >= Usd.zero
}

pub fn bad_generic_let(xs: Array(Usd), a: Usd, b: Usd) -> Bool = {
  let ys = [a - b]
  snd(a: xs, y: ys)[0] >= Usd.zero
}
`);
    const u1 = vDomain("H89.PathNarrow", "Usd", vDecimal53(100, 2));
    const u2 = vDomain("H89.PathNarrow", "Usd", vDecimal53(200, 2));
    expectTrap(
      () => runModuleFn(modH3, "bad_concat", [vArray([u1]), u1, u2]),
      "DomainBoundViolation",
    );
    expectTrap(
      () => runModuleFn(modH3, "bad_generic", [vArray([u1]), u1, u2]),
      "DomainBoundViolation",
    );
    expectTrap(
      () => runModuleFn(modH3, "bad_generic_let", [vArray([u1]), u1, u2]),
      "DomainBoundViolation",
    );

    // H4: REAL end-to-end parse -> typecheck -> execute for ArrayBuilder.push/len & b.push/len
    const modH4 = compileAndCheck(`
module H89.BuildE2E
level L3
realm shared
import Core.Array

pub fn build_all() -> Array(Int) = {
  Array.build(fn(b) => {
    ArrayBuilder.push(b, 10)
    b.push(20)
    b.push(ArrayBuilder.len(b) + b.len + 26)
  })
}
`);
    expect(runModuleFn(modH4, "build_all", [])).toEqual({
      ok: true,
      value: vArray([vInt(10), vInt(20), vInt(30)]),
    });

    // H5: closure capturing executable numeric values invoked inside ensures / requires / fold invariant
    const modH5 = compileAndCheck(`
module H89.CapContract
level L3
realm shared
import Core.Array

pub fn call_in_ens(g: fn(Int) -> Int) -> Int
  ensures outcome == Ok(g(1))
= g(1)

pub fn test_cap(k: Int) -> Int = {
  call_in_ens(g: fn(x) => x + k)
}

pub fn test_usd_cap(xs: Array(Int), base: Int) -> Int = {
  Array.fold(
    xs,
    init: 0,
    invariant (i, acc) =>
      Array.prefix_sum_by(xs, i, fn(x) => x + base) == acc + i * base,
    step: fn(acc, x) => acc + x,
  )
}
`);
    expect(runModuleFn(modH5, "test_cap", [vInt(4)], { checkContracts: true })).toEqual({
      ok: true,
      value: vInt(5),
    });
    expect(
      runModuleFn(modH5, "test_usd_cap", [vArray([vInt(10), vInt(20), vInt(30)]), vInt(7)], {
        checkContracts: true,
      }),
    ).toEqual({ ok: true, value: vInt(60) });
  });

  test("Final Polish #89 (Perf #1, #2, #3, #4, #6): 22-level tuple DAG, 3,000-term + / && spines, 2,000-step Array(Usd) tail loop, 4,000-arm decimal match", () => {
    // Perf #1: 22-level shared tuple DAG (zero O(2^22) tyMemoKey string blowup!)
    const dagLines = ["module H89.TupleDag22", "level L3", "realm shared", "pub fn run() -> Int = {"];
    dagLines.push("  let x0 = 1");
    for (let i = 1; i <= 22; i++) dagLines.push(`  let x${i} = (x${i - 1}, x${i - 1})`);
    dagLines.push("  x22.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0", "}");
    const modDag22 = compileAndCheck(dagLines.join("\n"));
    const td0 = performance.now();
    const dagRes = runModuleFn(modDag22, "run", [], { checkContracts: true });
    const td1 = performance.now();
    expect(dagRes).toEqual({ ok: true, value: vInt(1) });
    expect(td1 - td0).toBeLessThan(200);

    // Perf #2: 3,000 chained `+` and `&&` terms (iterative left spine — zero RangeError!)
    const plusTerms = Array.from({ length: 3000 }, () => "1").join(" + ");
    const andTerms = Array.from({ length: 3000 }, () => "true").join(" && ");
    const modSpines = compileAndCheck(`
module H89.Spines
level L3
realm shared
pub fn sum3000() -> Int = ${plusTerms}
pub fn and3000() -> Bool = ${andTerms}
`);
    expect(runModuleFn(modSpines, "sum3000", [])).toEqual({ ok: true, value: vInt(3000) });
    expect(runModuleFn(modSpines, "and3000", [])).toEqual({ ok: true, value: vBool(true) });

    // Perf #3 & #4: 2,000-step Array(Usd) tail loop with `requires i >= 0` (O(1) per-step cache hit!)
    const modTailArr = compileAndCheck(`
module H89.TailArr
level L3
realm shared
import Core.Array

pub domain Usd = Decimal53(2) in 0.00d..=100_000.00d

pub fn loop(xs: Array(Usd), i: Int) -> Int
  requires i >= 0
= {
  if i == 0 {
    Array.len(xs)
  } else {
    loop(xs: xs, i: i - 1)
  }
}
`);
    const usd2000 = vArray(
      Array.from({ length: 2000 }, (_, i) => vDomain("H89.TailArr", "Usd", vDecimal53(i, 2))),
    );
    const tl0 = performance.now();
    const tailRes = runModuleFn(modTailArr, "loop", [usd2000, vInt(2000)], { checkContracts: true });
    const tl1 = performance.now();
    expect(tailRes).toEqual({ ok: true, value: vInt(2000) });
    expect(tl1 - tl0).toBeLessThan(200);

    // Perf #6: 4,000-arm decimal match (O(1) Map lookup by canonical scaled coeff!)
    const decArms = Array.from({ length: 4000 }, (_, i) => {
      const whole = Math.floor(i / 100);
      const frac = String(i % 100).padStart(2, "0");
      return `    ${whole}.${frac}d => ${i},`;
    }).join("\n");
    const modDecMatch = compileAndCheck(`
module H89.DecMatch4k
level L3
realm shared
pub fn classify(d: Decimal53(2)) -> Int = {
  match d {
${decArms}
    _ => -1,
  }
}
`);
    const dm0 = performance.now();
    const dmRes = runModuleFn(modDecMatch, "classify", [vDecimal53(3999, 2)]);
    const dm1 = performance.now();
    expect(dmRes).toEqual({ ok: true, value: vInt(3999) });
    expect(dm1 - dm0).toBeLessThan(100);
  });

  test("Final Polish #110 (R1, S1, R3, R5): targetExprTy/TypeArg precision, non-stacking Fn wrappers (20k), O(n) Array(Usd) fold push (2k)", () => {
    // R1: TypeArg <0> MUST NOT narrow unrelated `Int` field in `P(a, Int)` or `struct B(a) { v: a, n: Int }`
    const modR1 = compileAndCheck(`
module H110.R1
level L3
realm shared

pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub type P(a) = | P(a, Int)
pub struct B(a) { v: a, n: Int }
pub type Pr(a, b) = | Pr(a, b)

pub fn ok_p(x: Usd) -> Int = {
  let p = P(x, 5)
  let q: P(Usd) = p
  match q { P(_, n) => n }
}

pub fn bad_p(a: Usd, b: Usd) -> Int = {
  let p = P(a - b, 5)
  let q: P(Usd) = p
  match q { P(_, n) => n }
}

pub fn ok_b(x: Usd) -> Int = {
  let s = B { v: x, n: 999 }
  let q: B(Usd) = s
  q.n
}

pub fn bad_b(a: Usd, b: Usd) -> Int = {
  let s = B { v: a - b, n: 999 }
  let q: B(Usd) = s
  q.n
}

pub fn ok_pr(x: Usd) -> Int = {
  let p = Pr(x, 999)
  let q: Pr(Usd, Int) = p
  match q { Pr(_, n) => n }
}
`);
    const u1 = vDomain("H110.R1", "Usd", vDecimal53(100, 2));
    const u2 = vDomain("H110.R1", "Usd", vDecimal53(200, 2));
    expect(runModuleFn(modR1, "ok_p", [u1])).toEqual({ ok: true, value: vInt(5) });
    expectTrap(() => runModuleFn(modR1, "bad_p", [u1, u2]), "DomainBoundViolation");
    expect(runModuleFn(modR1, "ok_b", [u1])).toEqual({ ok: true, value: vInt(999) });
    expectTrap(() => runModuleFn(modR1, "bad_b", [u1, u2]), "DomainBoundViolation");
    expect(runModuleFn(modR1, "ok_pr", [u1])).toEqual({ ok: true, value: vInt(999) });

    // S1: nested containers inside generic ADTs/structs through `snd(x, y: y)`
    const modS1 = compileAndCheck(`
module H110.S1
level L3
realm shared
import Core.Array

pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub type W(a) = | W(a)
pub struct Bx(a) { v: a }

pub fn snd(x: t, y: t) -> t = y

pub fn bad_w_arr(a: Usd, b: Usd) -> Int = {
  let x = W([a])
  let y = W([a - b])
  match snd(x: x, y: y) { W(_) => 1 }
}

pub fn bad_w_tup(a: Usd, b: Usd) -> Int = {
  let x = W((a, 5))
  let y = W((a - b, 5))
  match snd(x: x, y: y) { W(_) => 1 }
}

pub fn bad_w_rec(a: Usd, b: Usd) -> Int = {
  let x = W({ x: a })
  let y = W({ x: a - b })
  match snd(x: x, y: y) { W(_) => 1 }
}

pub fn bad_w_bx(a: Usd, b: Usd) -> Int = {
  let x = W(Bx { v: a })
  let y = W(Bx { v: a - b })
  match snd(x: x, y: y) { W(_) => 1 }
}
`);
    const s1u1 = vDomain("H110.S1", "Usd", vDecimal53(100, 2));
    const s1u2 = vDomain("H110.S1", "Usd", vDecimal53(200, 2));
    expectTrap(() => runModuleFn(modS1, "bad_w_arr", [s1u1, s1u2]), "DomainBoundViolation");
    expectTrap(() => runModuleFn(modS1, "bad_w_tup", [s1u1, s1u2]), "DomainBoundViolation");
    expectTrap(() => runModuleFn(modS1, "bad_w_rec", [s1u1, s1u2]), "DomainBoundViolation");
    expectTrap(() => runModuleFn(modS1, "bad_w_bx", [s1u1, s1u2]), "DomainBoundViolation");

    // R3: 20,000-step closure re-annotation loop (zero wrapper stacking, zero stack overflow!)
    const modR3 = compileAndCheck(`
module H110.R3
level L3
realm shared

pub fn loop_fn(g: fn(Int) -> Int, n: Int) -> Int = {
  if n == 0 {
    g(41)
  } else {
    let h: fn(Int) -> Int = g
    loop_fn(g: h, n: n - 1)
  }
}

pub fn run() -> Int = loop_fn(g: fn(x: Int) => x + 1, n: 20_000)
`);
    expect(runModuleFn(modR3, "run", [])).toEqual({ ok: true, value: vInt(42) });

    // R5: building a 2,000-item Array(Usd) inside Array.fold stays O(n)!
    const modR5 = compileAndCheck(`
module H110.R5
level L3
realm shared
import Core.Array

pub domain Usd = Decimal53(2) in 0.00d..=100_000.00d

pub fn build_usd_fold(src: Array(Usd)) -> Int = {
  let out: Array(Usd) = Array.fold(
    src,
    init: [],
    step: fn(acc: Array(Usd), x: Usd) => Array.push(acc, value: x),
  )
  Array.len(out)
}
`);
    const src2000 = vArray(
      Array.from({ length: 2000 }, (_, i) => vDomain("H110.R5", "Usd", vDecimal53(i, 2))),
    );
    const t0 = performance.now();
    const r5Res = runModuleFn(modR5, "build_usd_fold", [src2000], { checkContracts: true });
    const t1 = performance.now();
    expect(r5Res).toEqual({ ok: true, value: vInt(2000) });
    expect(t1 - t0).toBeLessThan(150);
  });
});
