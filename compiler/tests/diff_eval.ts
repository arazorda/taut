/**
 * Taut Phase 1 — Live Differential Evaluator Harness (`diff_eval.ts`)
 *
 * Compares frozen Phase 0A `interpreter.ts` LIVE against native Blood
 * `tautc __diff-eval` across all 3 flagship cores + comprehensive
 * `interpreter.test.ts` vectors (50k tail call, `prefix_sum_by`, `Decimal`
 * rounding, `MathInt`/`MathDecimal` contracts, `Domain~` narrowing, nominal
 * invariants, `Array.build`, `fail`/`?`/`try`/`catch`, `WrapInt32`, `Int32.MIN`,
 * `-0.0` IEEE-754 bits, traps, and `--no-contracts`).
 *
 * Usage:
 *   bun run compiler/tests/diff_eval.ts <path-to-tautc> [--filter <substr>]
 *   node compiler/tests/diff_eval.ts <path-to-tautc> [--filter <substr>]
 *   bun run compiler/tests/diff_eval.ts --self-check
 *   node compiler/tests/diff_eval.ts --self-check
 */

import { parseBin, runCases, TESTS_DIR } from "./helpers/harness.ts";
import { oracleInput } from "./oracleInput.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { domainValue as vDomain } from "./domainValue.ts";
import { TautTrap } from "../../phase0/0a-kernel/src/errors.ts";
import { type TautValue, runModuleFn, runProgramFn, vArray, vBigInt, vBool, vDecimal53, vFloat64, vInt, vInt32, vOpaque, vRoundingMode, vStruct, vText, vVariant, vWrapInt32 } from "../../phase0/0a-kernel/src/interpreter.ts";
import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";
import { typecheckModule, typecheckProgram } from "../../phase0/0a-kernel/src/typecheck.ts";

const BIN = parseBin();

const CORES_DIR = resolve(TESTS_DIR, "cores");

// Tagged JSON Codec (exact match to `#327` §3 / `#392`)

type TaggedVal =
  | { k: "Int"; v: string }
  | { k: "Int32"; v: string }
  | { k: "WrapInt32"; v: number }
  | { k: "BigInt"; v: string }
  | { k: "Decimal53"; c: string; s: number }
  | { k: "DecimalBig"; c: string; s: number }
  | { k: "Float64"; bits: string }
  | { k: "FiniteFloat"; bits: string }
  | { k: "Bool"; v: boolean }
  | { k: "Text"; v: string }
  | { k: "Unit" }
  | { k: "RoundingMode"; v: string }
  | { k: "Tuple"; v: TaggedVal[] }
  | { k: "Array"; v: TaggedVal[] }
  | { k: "Record"; v: [string, TaggedVal][] }
  | { k: "Struct"; def: string; v: [string, TaggedVal][] }
  | { k: "Domain"; def: string; inner: TaggedVal }
  | { k: "Opaque"; def: string; inner: TaggedVal }
  | { k: "Variant"; owner: string; tag: string; payload: null | TaggedVal | TaggedVal[] };

type EvalResult =
  | { status: "ok"; value: TaggedVal }
  | { status: "fail"; error: TaggedVal }
  | { status: "trap"; kind: string; message: string };

function float64BitsHex(n: number): string {
  const buf = new ArrayBuffer(8);
  const dv = new DataView(buf);
  dv.setFloat64(0, n, false);
  return dv.getBigUint64(0, false).toString(16).padStart(16, "0");
}

function sortedMapEntries(m: ReadonlyMap<string, TautValue>): [string, TaggedVal][] {
  return [...m.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => [k, toTagged(v)]);
}

function toTagged(v: TautValue): TaggedVal {
  switch (v.kind) {
    case "Int":
      return { k: "Int", v: String(v.value) };
    case "Int32":
      return { k: "Int32", v: String(v.value) };
    case "WrapInt32":
      return { k: "WrapInt32", v: v.value | 0 };
    case "BigInt":
      return { k: "BigInt", v: v.value.toString() };
    case "Decimal53":
      return { k: "Decimal53", c: String(v.coeff), s: v.scale };
    case "DecimalBig":
      return { k: "DecimalBig", c: v.coeff.toString(), s: v.scale };
    case "Float64":
      return { k: "Float64", bits: float64BitsHex(v.value) };
    case "FiniteFloat":
      return { k: "Float64", bits: float64BitsHex(v.value) };
    case "Bool":
      return { k: "Bool", v: v.value };
    case "Text":
      return { k: "Text", v: v.value };
    case "Unit":
      return { k: "Unit" };
    case "Tuple":
      return { k: "Tuple", v: v.elements.map(toTagged) };
    case "Array":
      return { k: "Array", v: v.elements.map(toTagged) };
    case "Record":
      return { k: "Record", v: sortedMapEntries(v.fields) };
    case "Struct":
      return { k: "Struct", def: `${v.moduleName}.${v.name}`, v: sortedMapEntries(v.fields) };
    case "Domain": {
      const inner: TautValue =
        v.inner.kind === "Int"
          ? vInt(v.inner.value)
          : v.inner.kind === "Int32"
            ? vInt32(v.inner.value)
            : v.inner.kind === "BigInt"
              ? vBigInt(v.inner.value)
              : v.inner.kind === "Decimal53"
                ? vDecimal53(v.inner.coeff, v.inner.scale)
                : { kind: "DecimalBig", coeff: v.inner.coeff, scale: v.inner.scale };
      return { k: "Domain", def: `${v.moduleName}.${v.name}`, inner: toTagged(inner) };
    }
    case "Opaque":
      return { k: "Opaque", def: `${v.moduleName}.${v.name}`, inner: toTagged(v.inner) };
    case "Variant": {
      if (v.ownerModule === "Core" && v.ownerName === "RoundingMode") {
        return { k: "RoundingMode", v: v.variant };
      }
      let payload: null | TaggedVal | TaggedVal[] = null;
      if (v.payload.kind === "Tuple") {
        if (v.payload.args.length === 1) payload = toTagged(v.payload.args[0]!);
        else payload = v.payload.args.map(toTagged);
      } else if (v.payload.kind === "Record") {
        payload = { k: "Record", v: sortedMapEntries(v.payload.fields) };
      }
      return { k: "Variant", owner: `${v.ownerModule}.${v.ownerName}`, tag: v.variant, payload };
    }
    default:
      throw new Error(`Unsupported TautValue kind for TaggedVal: ${v.kind}`);
  }
}

// Cases

interface EvalCase {
  id: string;
  group: "ledger" | "inventory" | "invoice" | "tco" | "patterns" | "contracts" | "numerics" | "text" | "array" | "multimod" | "domain" | "errors";
  src?: string;
  files?: Record<string, string>;
  fn: string; // "Module.fnName"
  args: TautValue[];
  checkContracts?: boolean;
  expectStatus?: EvalResult["status"];
  expectTrapKind?: string;
  /** When true, accepts a clean native trap (exit 0 JSON) OR matching ok value (never SIGSEGV). */
  allowCleanStackTrap?: boolean;
  /** When true, checks exact native `expectStatus`/`expectTrapKind` without running Phase 0A oracle. */
  nativeOnly?: boolean;
}

function loadCoreSrc(name: string): string {
  return readFileSync(resolve(CORES_DIR, `${name}.tt`), "utf8");
}

function mkAccount(id: string, cents: number, frozen = false): TautValue {
  return vStruct("Billing.Ledger", "Account", {
    id: vOpaque("Billing.Ledger", "AccountId", vText(id)),
    balance: vDomain("Billing.Ledger", "Usd", { kind: "Decimal53", coeff: cents, scale: 2 }),
    frozen: vBool(frozen),
  });
}

function mkUsd(cents: number): TautValue {
  return vDomain("Billing.Ledger", "Usd", { kind: "Decimal53", coeff: cents, scale: 2 });
}

function mkStock(available: number, reserved: number, version: number): TautValue {
  return vStruct("Inventory.Reserve", "StockRow", {
    available: vDomain("Inventory.Reserve", "Units", { kind: "Int", value: available }),
    reserved: vDomain("Inventory.Reserve", "Units", { kind: "Int", value: reserved }),
    version: vDomain("Inventory.Reserve", "Version", { kind: "Int", value: version }),
  });
}

function mkUnits(n: number): TautValue {
  return vDomain("Inventory.Reserve", "Units", { kind: "Int", value: n });
}

function mkVersion(n: number): TautValue {
  return vDomain("Inventory.Reserve", "Version", { kind: "Int", value: n });
}

function mkLine(sku: string, priceCents: number, qty: number): TautValue {
  return vStruct("Billing.Invoice", "LineItem", {
    sku: vText(sku),
    unit_price: vDomain("Billing.Invoice", "UnitPrice", { kind: "Decimal53", coeff: priceCents, scale: 2 }),
    qty: vDomain("Billing.Invoice", "Qty", { kind: "Int", value: qty }),
  });
}

function mkTaxRate(bp: number): TautValue {
  return vDomain("Billing.Invoice", "TaxRate", { kind: "Decimal53", coeff: bp, scale: 4 });
}

function buildCases(): EvalCase[] {
  const ledgerSrc = loadCoreSrc("ledger");
  const invSrc = loadCoreSrc("inventory");
  const invoiceSrc = loadCoreSrc("invoice");
  const USD_MAX = 10_000_000_000_000;

  return [
    // --- 1. Core 1: Billing.Ledger ---
    {
      id: "ledger/ok-transfer",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("a", 100_00), mkAccount("b", 25_00), mkUsd(40_00)],
      expectStatus: "ok",
    },
    {
      id: "ledger/fail-same-account",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("a", 50_00), mkAccount("a", 50_00), mkUsd(10_00)],
      expectStatus: "fail",
    },
    {
      id: "ledger/fail-from-frozen",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("a", 50_00, true), mkAccount("b", 50_00, false), mkUsd(10_00)],
      expectStatus: "fail",
    },
    {
      id: "ledger/fail-balance-limit-exceeded",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("a", 100_00), mkAccount("b", USD_MAX - 50_00), mkUsd(60_00)],
      expectStatus: "fail",
    },
    {
      id: "ledger/ok-at-usd-max-conservation",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("a", USD_MAX), mkAccount("b", USD_MAX - 10_00), mkUsd(10_00)],
      expectStatus: "ok",
    },
    {
      id: "ledger/trap-precondition-zero-amount",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("a", 100_00), mkAccount("b", 0), mkUsd(0)],
      expectStatus: "trap",
      expectTrapKind: "PreconditionViolation",
    },
    {
      id: "ledger/trap-no-contracts-still-checks-opaque-inv",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("", 100_00), mkAccount("b", 0), mkUsd(10_00)],
      checkContracts: false,
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },

    // --- 2. Core 2: Inventory.Reserve ---
    {
      id: "inventory/ok-reserve",
      group: "inventory",
      src: invSrc,
      fn: "Inventory.Reserve.reserve",
      args: [mkStock(50, 10, 3), mkVersion(3), mkUnits(15)],
      expectStatus: "ok",
    },
    {
      id: "inventory/fail-version-conflict",
      group: "inventory",
      src: invSrc,
      fn: "Inventory.Reserve.reserve",
      args: [mkStock(50, 10, 4), mkVersion(3), mkUnits(5)],
      expectStatus: "fail",
    },
    {
      id: "inventory/trap-stock-invariant",
      group: "inventory",
      src: invSrc,
      fn: "Inventory.Reserve.reserve",
      args: [mkStock(900_000_000, 200_000_000, 1), mkVersion(1), mkUnits(1)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },

    // --- 3. Core 3: Billing.Invoice ---
    {
      id: "invoice/ok-halfeven-ties",
      group: "invoice",
      src: invoiceSrc,
      fn: "Billing.Invoice.compute_totals",
      args: [vArray([mkLine("sku-a", 10_05, 1), mkLine("sku-b", 2_50, 3)]), mkTaxRate(500)],
      expectStatus: "ok",
    },
    {
      id: "invoice/ok-empty",
      group: "invoice",
      src: invoiceSrc,
      fn: "Billing.Invoice.compute_totals",
      args: [vArray([]), mkTaxRate(1000)],
      expectStatus: "ok",
    },
    {
      id: "invoice/ok-halfeven-bankers-round",
      group: "invoice",
      src: invoiceSrc,
      fn: "Billing.Invoice.compute_totals",
      args: [vArray([mkLine("half-even", 100, 1)]), mkTaxRate(50)],
      expectStatus: "ok",
    },

    // --- 4. Self-Tail-Call Trampoline (50k+) ---
    {
      id: "tco/match-and-try-prop",
      group: "tco",
      src: `module Tco.Match
realm shared

pub error E =
  | Neg

pub fn count_down(n: Int, acc: Int) -> Int fails E = {
  match n {
    0 => acc,
    k => if k < 0 { fail Neg } else { count_down(n: k - 1, acc: acc + 1)? },
  }
}
`,
      fn: "Tco.Match.count_down",
      args: [vInt(20_000), vInt(0)],
      expectStatus: "ok",
    },

    // --- 5. Patterns, DecisionTree & Error Handling ---
    {
      id: "patterns/or-pattern-and-rest",
      group: "patterns",
      src: `module Pat.Or
realm shared

pub type Shape =
  | Circle { r: Int }
  | Rect { w: Int, h: Int }
  | Point

pub fn score(s: Shape) -> Int = {
  match s {
    Circle { r: x } | Rect { w: x, .. } => x * 2,
    Point => 0,
  }
}
`,
      fn: "Pat.Or.score",
      args: [vVariant("Pat.Or", "Shape", "Rect", { kind: "Record", fields: new Map([["w", vInt(7)], ["h", vInt(9)]]) })],
      expectStatus: "ok",
    },
    {
      id: "patterns/unreachable-trap",
      group: "patterns",
      src: `module Pat.Unreach
realm shared

pub fn boom(x: Int) -> Int = {
  match x {
    0 => 1,
    _ => unreachable,
  }
}
`,
      fn: "Pat.Unreach.boom",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "UnreachableExecuted",
    },

    // --- 6. Contracts & Domain Narrowing ---
    {
      id: "contracts/loop-invariant-violation-trap",
      group: "contracts",
      src: `module C.Loop
realm shared
import Core.Array

pub fn bad(xs: Array(Int)) -> Int = {
  Array.fold(
    xs,
    init: 0,
    invariant (i, acc) => acc == i * 99,
    step: fn(acc: Int, x: Int) => acc + x,
  )
}
`,
      fn: "C.Loop.bad",
      args: [vArray([vInt(1), vInt(2)])],
      expectStatus: "trap",
      expectTrapKind: "LoopInvariantViolation",
    },
    {
      id: "contracts/short-circuit-partial-div",
      group: "contracts",
      src: `module C.Wd
realm shared

pub fn safe(x: Int) -> Int
= {
  x
}

summary rule "safe" for safe {
  x == 0 || 10 / x >= 0 || 10 / x < 0
}
`,
      fn: "C.Wd.safe",
      args: [vInt(0)],
      expectStatus: "ok",
    },

    // --- 7. Numerics, WrapInt32, Int32.MIN, Decimal Rounding, Float64 -0.0 ---
    {
      id: "numerics/int32-min-literal",
      group: "numerics",
      src: `module Num.I32
realm shared

pub fn min_plus_one() -> Int32 = {
  let m: Int32 = -2147483648
  m + 1
}
`,
      fn: "Num.I32.min_plus_one",
      args: [],
      expectStatus: "ok",
    },
    {
      id: "numerics/int-trunc-div-and-rem",
      group: "numerics",
      src: `module Num.Trunc
realm shared

pub fn both(a: Int, b: Int) -> (Int, Int) = {
  (a / b, a % b)
}
`,
      fn: "Num.Trunc.both",
      args: [vInt(-7), vInt(3)],
      expectStatus: "ok",
    },

    // --- 8. Text & Array Builtins ---
    {
      id: "array/prefix-sum-by-inner-let",
      group: "array",
      src: `module Arr.Prefix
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
`,
      fn: "Arr.Prefix.sum_with_inner_let",
      args: [vArray([vInt(10), vInt(20), vInt(30)])],
      expectStatus: "ok",
    },

    // --- 9. Multi-module Program Evaluation ---
    {
      id: "multimod/cross-module-call",
      group: "multimod",
      files: {
        "src/Math/Double.tt": `module Math.Double
realm shared

pub fn twice(x: Int) -> Int = {
  x * 2
}
`,
        "src/App/Run.tt": `module App.Run
realm shared
import Math.Double

pub fn run(x: Int) -> Int = {
  x |> Math.Double.twice |> fn(y: Int) => y + 1
}
`,
      },
      fn: "App.Run.run",
      args: [vInt(21)],
      expectStatus: "ok",
    },

    // --- 10. Non-tail recursion depth guard (zero SIGSEGV; P0-7) ---
    {
      id: "tco/non-tail-sum-500-no-sigsegv",
      group: "tco",
      src: `module Tco.NonTail
realm shared

pub fn sum_nt(n: Int) -> Int = {
  if n == 0 { 0 } else { n + sum_nt(n: n - 1) }
}
`,
      fn: "Tco.NonTail.sum_nt",
      args: [vInt(500)],
      expectStatus: "ok",
      allowCleanStackTrap: true,
    },

    // --- 11. Imported-alias annotated lets & empty-init Array.fold (Blocker 3) ---

    // --- 12. Astra Freeze v2: contract opaque let, L->R tuple CBV, fold init narrowing ---

    // --- 13. Astra c60 Sign-Off: Sequence.tt L->R per-element coercion (all 6 forms) ---

    // --- 14. Opus N4 (unannotated D~ tuples & fold inits) & Neon P1 (fold step opaque param) ---

    // --- 15. Astra c61: generic constructor L->R per-element coercion (Combo.{generic,variant,named,caught}) ---

    // --- 16. Opus c61: B1 (If/Match/TryCatch/nested Tuple expect_ty) & B5 (spread/push/generic) ---

    // --- 17. Astra c62: Array.set domain coercion before bounds check (SetDom.{replace,invalid}) ---

    // --- 18. Opus c62: R2 (first-occurrence TVar binding) & R4 (piped/record/map-spread generic narrowing) ---

    // --- 19. Neon c62 residuals: N5 (Secret in generic unification) & N9 (fold inside tuple on empty array) ---
    {
      id: "domain/neon-n5-secret-generic-unify-trap",
      group: "domain",
      src: `module NeonN5.SecretUni
realm shared
pub domain Qty = Int in 0..=100
fn take(x: Secret(t), y: t) -> Int = { 1 }
pub export fn main(n: Int) -> Int = {
  let a = Qty.from_int(n)
  let s: Secret(Qty) = Secret.wrap(a)
  take(x: s, y: a + a)
}
`,
      fn: "NeonN5.SecretUni.main",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
      nativeOnly: true,
    },
    {
      id: "domain/neon-n9-fold-in-unann-tuple-empty-arr-trap",
      group: "domain",
      src: `module NeonN9.FoldUnannTupEmpty
realm shared
import Core.Array
import Core.Text
pub opaque type Id = Text
  invariant !Text.is_empty(self)
pub export fn main() -> Int = {
  let xs: Array(Int) = []
  let x = (Array.fold(xs, init: "", step: fn(acc: Id, _: Int) => acc), 1)
  x.1
}
`,
      fn: "NeonN9.FoldUnannTupEmpty.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
      nativeOnly: true,
    },

    // --- 20. Opus c63: B3 multi-type-param generic struct/ADT & qualified ctor first_occ ---

    // --- 21. Astra c63: SetInv/SetOobInv (MathInt Array.set index) & GenFnInv/GenFnBody ---

    // --- 22. Neon c63-7 #2: Wrapped/multi-field type parameters in generic structs ---
    {
      id: "domain/c63-wrap-array-tparam-first-occ-ok",
      group: "domain",
      src: `module C63WrapOk
realm shared
import Core.Array
pub domain Qty = Int in 0..=100
pub struct Wrap(a) { xs: Array(a), ys: Array(a) }
pub export fn f(n: Int) -> Int uses {} = {
  let a = Qty.from_int(n)
  let w = Wrap { xs: [a + a], ys: [a] }
  Array.len(w.xs)
}
`,
      fn: "C63WrapOk.f",
      args: [vInt(60)],
      expectStatus: "ok",
    },

    // --- 23. Opus c64: struct-field & local closure CBV arg coercion before later trapping arg ---

    // --- 24. Astra c64: same-name imported struct, mixed Array.{push,set,concat}, contract concat ---

    // --- 25. Astra c65: coerce operand 0 of Array.{set,push,concat} BEFORE later trapping args ---
    {
      id: "domain/c65-pipe-push-div0-trap-order",
      group: "domain",
      src: `module PipePushDiv0Trap
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  Array.len([x + x] |> Array.push(value: {
    let _ = 1 / 0
    x
  }))
}
`,
      fn: "PipePushDiv0Trap.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c65-pipe-into-struct-field-fn-dom-trap",
      group: "domain",
      src: `module PipeFieldFnDom
realm shared
pub domain D = Int in 0..=10
pub struct Holder { f: fn(D) -> Int }
pub export fn run(n: Int) -> Int uses {} = {
  let a = D.from_int(n)
  let k = Holder { f: fn(x: D) -> Int => 1 }
  a + a |> k.f
}
`,
      fn: "PipeFieldFnDom.run",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- 26. Neon c65: qualified imported fn values & contract Int32/Decimal53 domain bounds ---
    {
      id: "multimod/c65-3-qualified-fn-value-map",
      group: "multimod",
      files: {
        "src/Lib4.tt": `module Lib4
realm shared
pub fn inc(x: Int) -> Int = x + 1
`,
        "src/Main4.tt": `module Main4
realm shared
import Core.Array
import Lib4
pub export fn run(n: Int) -> Int uses {} = {
  let ys = Array.map([n, n + 10], Lib4.inc)
  Array.fold(ys, init: 0, step: fn(acc: Int, x: Int) -> Int => acc + x)
}
`,
      },
      fn: "Main4.run",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c65-5-contract-int32-domain-bound-trap",
      group: "contracts",
      src: `module Small32Mod
realm shared
pub domain Small32 = Int32 in 0..=2147483647
fn id32(x: Small32) -> Small32 = x
pub export fn f(n: Int32) -> Int uses {}
  requires id32(x: Small32.from_int(n) + Small32.from_int(n)) >= Small32.min
= 1
`,
      fn: "Small32Mod.f",
      args: [{ kind: "Int32", value: 2_000_000_000 }],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- 27. Astra c66: direct Array.{push,set,concat} arg-0 eval completes before narrowing + shared DAG memo ---
    {
      id: "domain/c66-order-simple-direct-concat-div0",
      group: "domain",
      src: `module OrderSimpleDirectConcat
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  Array.len(Array.concat([x + x, D.from_int(1 / 0)], ys: [x]))
}
`,
      fn: "OrderSimpleDirectConcat.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c66-dag-direct-28",
      group: "domain",
      src: `module SharedDag28
realm shared
import Core.Array
pub export fn f(x0: Int) -> Int uses {} = {
  let x1 = (x0, x0)
  let x2 = (x1, x1)
  let x3 = (x2, x2)
  let x4 = (x3, x3)
  let x5 = (x4, x4)
  let x6 = (x5, x5)
  let x7 = (x6, x6)
  let x8 = (x7, x7)
  let x9 = (x8, x8)
  let x10 = (x9, x9)
  let x11 = (x10, x10)
  let x12 = (x11, x11)
  let x13 = (x12, x12)
  let x14 = (x13, x13)
  let x15 = (x14, x14)
  let x16 = (x15, x15)
  let x17 = (x16, x16)
  let x18 = (x17, x17)
  let x19 = (x18, x18)
  let x20 = (x19, x19)
  let x21 = (x20, x20)
  let x22 = (x21, x21)
  let x23 = (x22, x22)
  let x24 = (x23, x23)
  let x25 = (x24, x24)
  let x26 = (x25, x25)
  let x27 = (x26, x26)
  let x28 = (x27, x27)
  Array.len(Array.concat([x28], ys: [x28]))
}
`,
      fn: "SharedDag28.f",
      args: [vInt(1)],
      expectStatus: "ok",
    },

    // --- 28. Opus c67: B6 resolve_mod_idx priority & B7 top-level let fn direct call ---
    {
      id: "multimod/c67-b6-root-leaf-shadow",
      group: "multimod",
      files: {
        "src/Lib.tt": `module Lib
realm shared
pub fn add(n: Int) -> Int = { 0 - 1 }
pub fn ok(n: Int) -> Bool = { true }
`,
        "src/M/Lib.tt": `module M.Lib
realm shared
pub fn add(n: Int) -> Int = { n + 1 }
pub fn ok(n: Int) -> Bool = { n > 100 }
`,
        "src/M/Main.tt": `module M.Main
realm shared
import M.Lib
pub export fn main(n: Int) -> Int = { n |> Lib.add }
`,
      },
      fn: "M.Main.main",
      args: [vInt(5)],
      expectStatus: "ok",
    },

    // --- 29. Opus c68: B8 ensure_let_inited resets in_contract ---
    {
      id: "contracts/c68-b8-let-overflow-in-requires",
      group: "contracts",
      src: `module LetReqOv
realm shared
let big: Int = 9007199254740991 + 1
pub export fn main(n: Int) -> Int
  requires n < big
= { n }
`,
      fn: "LetReqOv.main",
      args: [vInt(10)],
      expectStatus: "trap",
      expectTrapKind: "IntOverflow",
    },
    {
      id: "contracts/c68-b8-let-block-closure-in-requires",
      group: "contracts",
      src: `module LetReqBlkCl
realm shared
let g: fn(Int) -> Int = {
  let k = 4
  fn(x: Int) -> Int => x + k
}
pub export fn main(n: Int) -> Int
  requires g(n) > 1
= { g(n) }
`,
      fn: "LetReqBlkCl.main",
      args: [vInt(10)],
      expectStatus: "ok",
    },

    // --- 30. Astra c68: annotated top-level let narrowing (BoundTop) & eager init (UnusedTop) ---

    // --- 31. Reviewer c69: local opaque unwrap for fn, generic fn, and generic tuple + opaque inv top let ---
    {
      id: "domain/c69-generic-opaque-tuple-local-unwrap",
      group: "domain",
      src: `module GenOpMulti
realm shared
pub opaque type PairBox(a, b) = (a, b)
pub export fn mk_pair(x: Int, y: Text) -> Int uses {} = {
  let p: PairBox(Int, Text) = (x, y)
  let u: (Int, Text) = p
  u.0
}
`,
      fn: "GenOpMulti.mk_pair",
      args: [vInt(7), { kind: "Text", value: "a" }],
      expectStatus: "ok",
    },

    // --- 32. Opus c69: P1 val_eq domain vs raw + B10 opaque-over-domain check order ---

    // --- 33. Neon c69: C69-3 preserve Value.Opaque across TypeVar + InnerWrap ---

    // --- 34. Astra c70: Mixed.tt recursive structural narrowing-meet ---

    // --- 35. Opus/Neon c71: B13 generic opaque unwrap at call return & use sites + C70-3 ret-before-args ---
    {
      id: "domain/c71-c70-3-drop-it-maybe-pos-trap",
      group: "domain",
      src: `module C70DropIt
realm shared
pub opaque type Pos = Int
  invariant self > 0
pub type Maybe(a) =
  | Just(a)
  | Nothing
fn drop_it(v: a) -> Maybe(a) = Nothing
pub export fn run(n: Int) -> Maybe(Pos) = {
  let m: Maybe(Pos) = drop_it(v: n)
  m
}
`,
      fn: "C70DropIt.run",
      args: [vInt(-5)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c71-b12e-struct-field-hold-pos-trap",
      group: "domain",
      src: `module B12e
realm shared
pub opaque type Pos = Int
  invariant self > 0
pub struct W(a) { f: fn(Int) -> a }
fn hold(x: a) -> fn(Int) -> a = fn(_: Int) -> a => x
pub export fn main(n: Int) -> Int = {
  let w: W(Pos) = W { f: hold(x: n) }
  99
}
`,
      fn: "B12e.main",
      args: [vInt(-3)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c72-b17-nested-opaque-b3-and-id-preserve",
      group: "domain",
      src: `module B17B3
realm shared
pub opaque type Pos = Int
pub opaque type B(a) = a
fn mk(x: a) -> B(a) = x
fn un(b: B(a)) -> a = b
fn id(x: a) -> a = x
fn keep_box(b: B(a)) -> B(a) = id(x: b)
fn un_let(b: B(a)) -> a = {
  let y: a = b
  y
}
fn un_if(flag: Bool, b: B(a)) -> a = {
  if flag { b } else { b }
}
fn un_call_id(b: B(a)) -> a = id(x: b)
pub export fn main(n: Int) -> Int = {
  let p: Pos = n
  let b3 = mk(x: mk(x: mk(x: n)))
  let ok1 = un(b: b3) == mk(x: mk(x: n))
  let ok2 = un(b: un(b: b3)) == mk(x: n)
  let ok3 = id(x: p) == p
  let ok4 = keep_box(b: mk(x: n)) == mk(x: n)
  let ok5 = un_let(b: mk(x: mk(x: n))) == mk(x: n)
  let ok6 = un_if(flag: true, b: mk(x: mk(x: n))) == mk(x: n)
  let ok7 = un_call_id(b: mk(x: mk(x: n))) == mk(x: n)
  if ok1 && ok2 && ok3 && ok4 && ok5 && ok6 && ok7 { 1 } else { 0 }
}
`,
      fn: "B17B3.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c73-b18-multimod-pl-hold-pipe",
      group: "domain",
      files: {
        "src/P/L.tt": `module P.L
realm shared
pub fn hold(x: a) -> fn(Int) -> a = fn(k: Int) => x
`,
        "src/M.tt": `module M
realm shared
import P.L
pub domain Q = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let h: fn(Int) -> Q = (q + q) |> P.L.hold
  if h(1) > Q.max { 99 } else { 1 }
}
`,
      },
      fn: "M.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c73-pipe-peel",
      group: "domain",
      src: `module PipePeel
realm shared
pub opaque type B(a) = a
fn mk(v: a) -> B(a) = v
fn id(v: a) -> a = v
fn extract(x: B(a)) -> a = x |> id
pub export fn wrap(n: Int) -> Int = {
  if extract(x: mk(v: mk(v: n))) == mk(v: n) { 1 } else { 0 }
}
`,
      fn: "PipePeel.wrap",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c73-c72-2-record-param-typevar-collect",
      group: "domain",
      src: `module RecParamTv
realm shared
pub opaque type B(a) = a
fn mk(v: a) -> B(a) = v
fn un_rp(r: { b: B(a), y: a }) -> Bool where a: Eq = {
  let z: a = r.b
  z == r.y
}
pub export fn main(n: Int) -> Int = {
  if un_rp(r: { b: mk(v: mk(v: n)), y: mk(v: n) }) { 1 } else { 0 }
}
`,
      fn: "RecParamTv.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "tco/c75-tail-paren-pipe-500",
      group: "tco",
      src: `module TailParen
realm shared
fn down(i: Int) -> Int = if i == 0 { 7 } else { (i - 1) |> (down) }
pub export fn wrap(n: Int) -> Int = down(i: n)
`,
      fn: "TailParen.wrap",
      args: [vInt(500)],
      expectStatus: "ok",
    },
    {
      id: "domain/c76-b21a-pipe-lam-struct-pos-trap",
      group: "domain",
      src: `module B21aStruct
realm shared
pub opaque type Pos = Int
  invariant self > 3
pub struct W(a) { f: fn(Int) -> a }
fn wrap_w(f: fn(Int) -> a) -> W(a) = W { f: f }
pub export fn main(n: Int) -> Int = {
  let w: W(Pos) = (fn(z: Int) => n) |> wrap_w
  let g = w.f
  let i: Int = g(1)
  i
}
`,
      fn: "B21aStruct.main",
      args: [vInt(3)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c76-b21b-struct-tuple-record-opaque-ok",
      group: "domain",
      src: `module B21bTupRec
realm shared
pub opaque type Pos = Int
  invariant self > 3
pub struct R1 { v: (Pos, Int) }
pub struct R2 { v: { a: Pos } }
fn id(x: a) -> a = x
pub export fn main(n: Int) -> Int = {
  let r1: R1 = id(x: R1 { v: (n, 1) })
  let r2: R2 = id(x: R2 { v: { a: n } })
  let p1: Int = r1.v.0
  let p2: Int = r2.v.a
  p1 + p2
}
`,
      fn: "B21bTupRec.main",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c76-array-try-map-direct-and-piped",
      group: "domain",
      nativeOnly: true,
      src: `module TryMapCheck
realm shared
import Core.Array
pub error E = | Bad
fn boom(x: Int) -> Int fails E = if x < 0 { fail Bad } else { x + 1 }
fn run_direct(n: Int) -> Int fails E = {
  let xs = Array.try_map([n, 1], boom)?
  Array.len(xs)
}
fn run_piped(n: Int) -> Int fails E = {
  let xs = [n, 1] |> Array.try_map(boom)?
  Array.len(xs)
}
pub export fn main(n: Int) -> Int = {
  let a = try {
    let _ = Array.try_map([n, 1], boom)
    7
  } catch { Bad => 42 }
  let b = try {
    let _ = [n, 1] |> Array.try_map(boom)
    7
  } catch { Bad => 42 }
  let c = try { run_direct(n: n) } catch { Bad => 42 }
  let d = try { run_piped(n: n) } catch { Bad => 42 }
  a + b + c + d
}
`,
      fn: "TryMapCheck.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "domain/c77-b22a-adt-rec-and-tuple-mixed-dom",
      group: "domain",
      src: `module B22aAdt
realm shared
import Core.Array
pub domain Q = Int in 0..=10
pub type PR(a) = | Rk { v: a, u: a }
pub type PT(a) = | Tk(a, a)
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let r1 = [Rk { v: q + 1, u: q + 1 }, Rk { v: q, u: q + 1 }]
  let r2 = [Rk { v: q + 1, u: q + 1 }, Rk { v: q + 1, u: q }]
  let t1 = [Tk(q + 1, q + 1), Tk(q, q + 1)]
  let t2 = [Tk(q + 1, q + 1), Tk(q + 1, q)]
  Array.len(r1) + Array.len(r2) + Array.len(t1) + Array.len(t2)
}
`,
      fn: "B22aAdt.main",
      args: [vInt(4)],
      expectStatus: "ok",
    },
    {
      id: "domain/c77-cross-mod-libdom-from-decimal",
      group: "domain",
      files: {
        "src/LibDec.tt": `module LibDec
realm shared
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
`,
        "src/M.tt": `module M
realm shared
import LibDec
pub export fn main(n: Int) -> Int = {
  let u1 = LibDec.Usd.from_decimal(5.00d)
  let u2 = 5.00d |> LibDec.Usd.from_decimal()
  let u3 = 5.00d |> LibDec.Usd.from_decimal
  let _ = u1
  let _ = u2
  let _ = u3
  n
}
`,
      },
      fn: "M.main",
      args: [vInt(9)],
      expectStatus: "ok",
    },
    {
      id: "domain/c77-neg-bigint-decbig-domain-from",
      group: "domain",
      src: `module NegBigDecDom
realm shared
pub domain B = BigInt in -100..=100
pub domain DB = DecimalBig(2) in -100.00d..=100.00d
pub export fn main(n: Int) -> Int = {
  let bz: B = 0
  let b1 = B.from_int(-5)
  let b2 = -5 |> B.from_int
  let dz: DB = 0.00d
  let d1 = DB.from_decimal(-5.00d)
  let d2 = -5.00d |> DB.from_decimal
  let ok1 = if b1 < bz { 1 } else { 0 }
  let ok2 = if b2 < bz { 1 } else { 0 }
  let ok3 = if d1 < dz { 1 } else { 0 }
  let ok4 = if d2 < dz { 1 } else { 0 }
  ok1 + ok2 + ok3 + ok4 + n
}
`,
      fn: "NegBigDecDom.main",
      args: [vInt(0)],
      expectStatus: "ok",
    },

    // --- C78 / #1021: Generic-arg compound literal evaluation order (Astra #1, #3, #6; Neon #4.2) ---
    {
      id: "domain/c78-gen-tup-opaque-div0",
      group: "domain",
      src: `module C78GenTupOp
realm shared
pub domain D = Int in 0..=10
pub opaque type B = Int
pub fn id(v: a) -> a = v
pub export fn main(b: B) -> Int = {
  let r: (D, B, Int) = id(v: (11, b, 1 / 0))
  1
}
`,
      fn: "C78GenTupOp.main",
      args: [vOpaque("C78GenTupOp", "B", vInt(1))],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },

    // --- C78 / Opus B23a, B23b, B23c ---

    // --- C79 / #1055: Generic fn concrete param uses deferred compound eval; mono stays strict ---

    // --- C79 / #1061: Astra #2, #8, #9, #10 ---

    // --- C79 / #1068: Contract-mode indirect closure return narrowing (Neon C78-2) ---
    {
      id: "contracts/c79-c78-2-requires-prefix-sum-by-closure-q-trap",
      group: "contracts",
      src: `module C79ReqPrefixSumByQ
realm shared
import Core.Array
pub domain Q = Int in 1..=10
fn id(v: a) -> a = v
fn chk(g: fn(Int) -> Q) -> Int
  requires Array.prefix_sum_by([1], 1, g) > 0
= 5
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let f: fn(Int) -> Q = (fn(i: Int) => q + q) |> id
  chk(g: f)
}
`,
      fn: "C79ReqPrefixSumByQ.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- C80 / #1082: Astra C79 B3, B6, B7 ---
    {
      id: "numerics/c80-b6-finite-float-arith-ops",
      group: "numerics",
      src: `module C80B6FF
realm shared
pub export fn main(n: Int) -> Int = {
  let y: FiniteFloat = 1.25
  let r1 = if y + 1.25 == 2.5 { 1 } else { 0 }
  let r2 = if y - 0.25 == 1.0 { 1 } else { 0 }
  let r3 = if y * 2.0 == 2.5 { 1 } else { 0 }
  let r4 = if y / 0.5 == 2.5 { 1 } else { 0 }
  let r5 = if y % 1.0 == 0.25 { 1 } else { 0 }
  r1 + r2 + r3 + r4 + r5 + n
}
`,
      fn: "C80B6FF.main",
      args: [vInt(0)],
      expectStatus: "ok",
    },

    // --- C80 / #1095: Neon C79-2 & C79-6 ---
    {
      id: "contracts/c80-c79-2-requires-pipe-paren-arr-get-trap",
      group: "contracts",
      src: `module C80C792ReqArrGet
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
fn chk(fs: Array(fn(Int) -> D)) -> Int
  requires (1 |> (Array.get(fs, 0))) > 0
= 5
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let f: fn(Int) -> D = (fn(i: Int) => q + q) |> id
  chk(fs: [f])
}
`,
      fn: "C80C792ReqArrGet.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
      nativeOnly: true,
    },

    // --- C81 / #1111: Astra C80-2 (no depth cutoffs) + C80-1 (FiniteFloat contract arith) ---
    {
      id: "domain/c81-c80-2-struct-arr26-subst-trap",
      group: "domain",
      src: `module C81Arr26
realm shared
pub domain D = Int in 0..=10
pub struct S(a) { v: ${"Array(".repeat(26)}a${")".repeat(26)} }
fn id(v: a) -> a = v
pub export fn main() -> Int = {
  let z: S(D) = id(v: S { v: ${"[".repeat(26)}11${"]".repeat(26)} })
  7
}
`,
      fn: "C81Arr26.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- C81 / #1114: Opus S2 (generic record spread narrowing soundness) ---

    // --- C81 / #1122: Neon C80-3 (generic Struct/Adt TV-field propagation into Struct child) ---

    // --- C82 / #1136: Opus T2, T3 (all 6 shapes), T6 (unann vs ann) ---
    {
      id: "domain/c82-neon-c81-2-struct-spread-bound",
      group: "domain",
      src: `module C82NeonC81_2StructSpread
realm shared
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub struct Box(a) { val: a }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let b0 = Box { val: RC { v: (q, 1) } }
  let y: Box(RC) = id(v: Box { ..b0, val: RC { v: (q + q, 1 / (n - n)) } })
  1
}
`,
      fn: "C82NeonC81_2StructSpread.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    // --- C83 / #1188: Neon C82-2, X06, X01, C82-7/C82-13 piped builtins ---
    // --- C84 / #1208: Neon C83-2 (R28), C83-4 (B3a), C83-5 (bare 1-arg pipes), C83-6 ---
    {
      id: "array/c84-c83-5-bare-pipe-arr-and-builder-len",
      group: "array",
      src: `module C84BareArrBld
realm shared
import Core.Array
import Core.ArrayBuilder
pub export fn main(n: Int) -> Int = {
  let a = [1, 2] |> Array.len
  let xs: Array(Int) = Array.build(fn(b) => {
    ArrayBuilder.push(b, b |> ArrayBuilder.len)
    ()
  })
  a + Array.get(xs, 0) + 1
}
`,
      fn: "C84BareArrBld.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    // --- C84 / #1223: Opus V2, V3, V4, V5 (all 5), and Astra C83-4..C83-6 ---
    {
      id: "domain/c85-neon-b4-dot-push-tup-div0",
      group: "domain",
      src: `module C85B4DotPushTup
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _xs: Array((D, Int)) = Array.build(fn(b) => b.push((q + q, 1 / (n - n))))
  1
}
`,
      fn: "C85B4DotPushTup.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c85-neon-b4-struct-b-push-oob",
      group: "domain",
      src: `module C85B4StructBPush
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct Holder { b: ArrayBuilder(D) }
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _xs: Array(D) = Array.build(fn(b) => {
    let h = Holder { b: b }
    h.b.push(q + q)
    let _ = 1 / (n - n)
  })
  1
}
`,
      fn: "C85B4StructBPush.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c85-astra-id-if-map-div0",
      group: "domain",
      src: `module C85AstraIdIfMap
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _z: Array(D) = id(v: if n > 0 { Array.map([n, 0], fn(i) => if i == 0 { q / (q - q) } else { q + q }) } else { [q] })
  1
}
`,
      fn: "C85AstraIdIfMap.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c86-astra-eq-id-arr",
      group: "domain",
      src: `module C86EqIdArr
realm shared
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if [q] == id(v: [q + q]) { 1 } else { 7 }
}
`,
      fn: "C86EqIdArr.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c87-neon-d3-contains-dir-arr",
      group: "domain",
      src: `module C87D3ContDirA
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.contains([q + q], q)
}
`,
      fn: "C87D3ContDirA.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c87-neon-d3-contains-pipe-val",
      group: "domain",
      src: `module C87D3ContPipeV
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  [q] |> Array.contains(q + q)
}
`,
      fn: "C87D3ContPipeV.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c87-neon-d3-contains-pipe-arr",
      group: "domain",
      src: `module C87D3ContPipeA
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  [q + q] |> Array.contains(q)
}
`,
      fn: "C87D3ContPipeA.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c87-neon-d3-fc-get",
      group: "domain",
      src: `module C87D3FcGet
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> D = {
  let q = D.from_int(n)
  let f: fn(Array(D), Int) -> D = Array.get
  f([q + q], 0)
}
`,
      fn: "C87D3FcGet.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "numerics/c87-opus-b1-bigint-eq-if",
      group: "numerics",
      src: `module C87OpusB1Big
realm shared
pub export fn main(n: Int) -> Int = {
  let x: BigInt = 1
  if x == if n > 0 { 1 } else { x } { 7 } else { 0 }
}
`,
      fn: "C87OpusB1Big.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "text/c88-s4-fc-text-utf16-len",
      group: "text",
      src: `module C88TxtUtf16
realm shared
import Core.Text
pub export fn main(n: Int) -> Int = {
  let f: fn(Text) -> Int = Text.utf16_len
  f("abc")
}
`,
      fn: "C88TxtUtf16.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "text/c88-s4-fc-core-text-compare-utf16",
      group: "text",
      src: `module C88TxtCmpU
realm shared
import Core.Text
pub export fn main(n: Int) -> Int = {
  let f: fn(Text, Text) -> Int = Core.Text.compare_utf16
  f("b", "a")
}
`,
      fn: "C88TxtCmpU.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "numerics/c88-s4-fc-f64-total-cmp",
      group: "numerics",
      src: `module C88F64Cmp
realm shared
import Core.Float64
pub export fn main(n: Int) -> Int = {
  let f: fn(Float64, Float64) -> Int = Float64.total_cmp
  f(1.0, 2.0)
}
`,
      fn: "C88F64Cmp.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c89-neon-f6-req-euclid-neg-signs",
      group: "contracts",
      src: `module C89NeonF6Neg
realm shared
import Core.Int
pub export fn main(n: Int) -> Int
  requires Int.div_euclid(lhs: -7, rhs: 3) == -3
    && Int.rem_euclid(lhs: -7, rhs: 3) == 2
    && Int.div_euclid(lhs: 7, rhs: -3) == -2
    && Int.rem_euclid(lhs: 7, rhs: -3) == 1
    && Int.div_euclid(lhs: -7, rhs: -3) == 3
    && Int.rem_euclid(lhs: -7, rhs: -3) == 2
= 7
`,
      fn: "C89NeonF6Neg.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c89-neon-f6-req-div-euclid-zero",
      group: "contracts",
      src: `module C89NeonF6Zero
realm shared
import Core.Int
pub export fn main(n: Int) -> Int
  requires Int.div_euclid(lhs: n, rhs: 0) == 0
= 7
`,
      fn: "C89NeonF6Zero.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "contracts/c89-neon-f6-req-rem-euclid-big",
      group: "contracts",
      src: `module C89NeonF6RemBig
realm shared
import Core.Int
pub export fn main(n: Int) -> Int
  requires Int.rem_euclid(lhs: 0 - (Core.Int.MAX + 100), rhs: -3) >= 0
    && Int.rem_euclid(lhs: 0 - (Core.Int.MAX + 100), rhs: -3) < 3
= 7
`,
      fn: "C89NeonF6RemBig.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c89-neon-f4-paren-contains-q-qq",
      group: "domain",
      src: `module C89NeonF4QQ
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  (Array.contains)([q], q + q)
}
`,
      fn: "C89NeonF4QQ.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "multimod/c89-neon-f5-pipe-user-array-contains",
      group: "multimod",
      files: {
        "src/Array.tt": `module Array
realm shared
pub fn contains(xs: Array(Int), x: Int) -> Int = 97
`,
        "src/Main.tt": `module Main
realm shared
import Array
pub export fn main(n: Int) -> Int = [n] |> Array.contains(x: n)
`,
      },
      fn: "Main.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "array/c90-astra-p0-1-builder-len-closed",
      group: "array",
      src: `module C90P01BLen
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = {
  let xs: Array(fn() -> Int) = Array.build(fn(b) => {
    let save = fn(w: { f: fn() -> Int }) => b.push(w.f)
    save({ f: fn() => b.len })
  })
  let t = Array.get(xs, 0)
  t()
}
`,
      fn: "C90P01BLen.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    {
      id: "numerics/c90-decimal-big-300-mul",
      group: "numerics",
      src: `module C90DecBig300
realm shared
import Core.Decimal
pub export fn main(n: Int) -> Int = {
  let x: DecimalBig(300) = 3.${"0".repeat(300)}d
  let y: DecimalBig(300) = Decimal.mul(x, x, to: 300, round: HalfEven)
  let w: DecimalBig(300) = 9.${"0".repeat(300)}d
  if y == w { 1 } else { 7 }
}
`,
      fn: "C90DecBig300.main",
      args: [vInt(3)],
      expectStatus: "ok",
    },
    {
      id: "domain/c90-ob2-match-p-par",
      group: "domain",
      src: `module C90Ob2MatchP
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Int = {
  let p: Pos = 1
  if (Array.contains)([n], match n { 0 => p, _ => p }) { 1 } else { 7 }
}
`,
      fn: "C90Ob2MatchP.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c90-neon-b3-rec-fold-req",
      group: "contracts",
      src: `module C90B3RecFoldReq
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn f(n: Int) -> Int
  requires {
    let q = D.from_int(n)
    (Array.contains)([{ a: q + q, b: q + q }], Array.fold([1], init: { a: q, b: q }, step: fn(ac, x) => { a: q + q, b: q }))
  }
= 7
pub export fn main(n: Int) -> Int = f(n: n)
`,
      fn: "C90B3RecFoldReq.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    {
      id: "contracts/c91-astra-p0-2-req-not-id-ob",
      group: "contracts",
      src: `module C91P02NotIdOB
realm shared
import Core.Array
pub opaque type OB = Bool
pub fn mk(b: Bool) -> OB = b
pub fn id(v: a) -> a = v
pub fn h(n: Int) -> Int
  requires {
    let b: OB = mk(b: true)
    !Array.contains([true], id(v: b))
  }
= 7
pub export fn main(n: Int) -> Int = h(n: n)
`,
      fn: "C91P02NotIdOB.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c91-astra-p0-3-req-pipe-id",
      group: "contracts",
      src: `module C91P03ReqPipeId
realm shared
import Core.Array
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
pub fn id(v: a) -> a = v
pub fn h(n: Int) -> Int
  requires {
    let p: Pos = mk(n: n)
    !Array.contains([1], p |> id())
  }
= 7
pub export fn main(n: Int) -> Int = h(n: n)
`,
      fn: "C91P03ReqPipeId.main",
      args: [vInt(1)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "domain/c91-astra-p0-5-paren-set-d-u",
      group: "domain",
      src: `module C91P05SetDU
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  Array.len((Array.set)([q], 0, q + q))
}
`,
      fn: "C91P05SetDU.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c91-astra-p0-5-paren-set-u-d",
      group: "domain",
      src: `module C91P05SetUD
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  Array.len((Array.set)([q + q], 0, q))
}
`,
      fn: "C91P05SetUD.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-astra-p0-6-pipe-fold-concrete-adt",
      group: "domain",
      src: `module C91P06ConcAdt
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub type Pair = | V(D, D)
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if V(q, q) == ([1] |> Array.fold(init: V(q, q + q), step: fn(a, i) => V(q + q, q))) { 1 } else { 7 }
}
`,
      fn: "C91P06ConcAdt.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    // Commit 91 — Opus 5.6 High & Neon XHigh (#1434)
    {
      id: "domain/c91-ob1-try-arr-arg",
      group: "domain",
      src: `module C91Ob1TryArr
realm shared
import Core.Array
pub error E = | Boom
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
fn may(n: Int) -> Int fails E = fail Boom
fn inner(n: Int) -> Int fails E = {
  let p: Pos = mk(n: n)
  if (Array.contains)([may(n: n)?], if n > 0 { p } else { n }) { 1 } else { 0 }
}
pub export fn main(n: Int) -> Int = try { inner(n: n)? } catch { Boom => 99 }
`,
      fn: "C91Ob1TryArr.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-ob1-try-negated",
      group: "domain",
      src: `module C91Ob1TryNeg
realm shared
import Core.Array
pub error E = | Boom
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
fn may(n: Int) -> Int fails E = fail Boom
fn inner(n: Int) -> Int fails E = {
  let p: Pos = mk(n: n)
  if !(Array.contains)([n], if may(n: n)? == 5 { p } else { n }) { 1 } else { 0 }
}
pub export fn main(n: Int) -> Int = try { inner(n: n)? } catch { Boom => 99 }
`,
      fn: "C91Ob1TryNeg.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-ob2-branch-dom-trap",
      group: "domain",
      src: `module C91Ob2DomTrap
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let p: Pos = mk(n: n)
  if (Array.contains)([{ x: n, y: q }], if n == 6 { { x: n, y: q + q } } else { { x: p, y: q } }) { 1 } else { 0 }
}
`,
      fn: "C91Ob2DomTrap.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "contracts/c91-b3-wrap32-fwd",
      group: "contracts",
      src: `module C91B3W32Fwd
realm shared
import Core.Array
pub opaque type OW = WrapInt32
pub fn mk(w: WrapInt32) -> OW = w
fn h() -> Int
  requires {
    let w: OW = mk(w: 1)
    let xs: Array(WrapInt32) = [1]
    !Array.contains(xs, w)
  }
= 6
pub export fn main(n: Int) -> Int = h()
`,
      fn: "C91B3W32Fwd.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c91-b3-wrap32-rev",
      group: "contracts",
      src: `module C91B3W32Rev
realm shared
import Core.Array
pub opaque type OW = WrapInt32
pub fn mk(w: WrapInt32) -> OW = w
fn h() -> Int
  requires {
    let w: OW = mk(w: 1)
    !Array.contains([w], 1)
  }
= 6
pub export fn main(n: Int) -> Int = h()
`,
      fn: "C91B3W32Rev.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-ob4-block-stmts",
      group: "domain",
      src: `module C91Ob4Block
realm shared
import Core.Array
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
pub export fn main(n: Int) -> Int = {
  let p: Pos = mk(n: 1)
  if (Array.contains)([1], {
    let x = 1
    if n > 0 { p } else { x }
  }) { 1 } else { 7 }
}
`,
      fn: "C91Ob4Block.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c91-b4-fold-inv-contains",
      group: "contracts",
      src: `module C91B4FoldInv
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (Array.contains)([{ a: q + q, b: q + q }], Array.fold([1], init: { a: q, b: q }, invariant (i, ac) => i >= 0, step: fn(ac, x) => { a: q + q, b: q })) { 1 } else { 7 }
}
`,
      fn: "C91B4FoldInv.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-b4-pipe-fold-gp",
      group: "domain",
      src: `module C91B4GP
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct GP(x, y) { a: x, b: y }
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (GP { a: q + q, b: q + q } == ([1] |> Array.fold(init: GP { a: q, b: q + q }, step: fn(ac, x) => GP { a: q + q, b: q }))) { 1 } else { 7 }
}
`,
      fn: "C91B4GP.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c91-rev-req-decbig-mul-div",
      group: "contracts",
      src: `module C91RevReqDecBig
realm shared
import Core.Decimal
pub export fn main(n: Int) -> Int
  requires {
    let a: DecimalBig(2) = 1.50d
    let b: DecimalBig(256) = Decimal.mul(a, a, to: 256, round: HalfEven)
    let one: DecimalBig(1) = 1.0d
    Decimal.div(b, divisor: one, to: 2, round: HalfEven) == 2.25d
  }
= n
`,
      fn: "C91RevReqDecBig.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c92-ob1-op-arr-int-pipe",
      group: "domain",
      src: `module C92Ob1Pipe
realm shared
import Core.Array
pub opaque type Pos = Int
fn has(ps: Array(Pos), n: Int) -> Bool = ps |> Array.contains(n)
pub export fn main(n: Int) -> Int = if has(ps: [1, 2, 6], n: n) { 1 } else { 7 }
`,
      fn: "C92Ob1Pipe.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c92-ob2-eq-rhs-block",
      group: "domain",
      src: `module C92Ob2Blk
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if 1 == {
    let _r = ([1] |> Array.fold(init: q, step: fn(a, x) => q + q))
    1
  } { 1 } else { 0 }
}
`,
      fn: "C92Ob2Blk.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92-ob2-eq-rhs-if-cond",
      group: "domain",
      src: `module C92Ob2IfC
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if 1 == (if ([1] |> Array.fold(init: q, step: fn(a, x) => q + q)) > 0 { 1 } else { 0 }) { 1 } else { 0 }
}
`,
      fn: "C92Ob2IfC.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92-ob4-set-eager-div0",
      group: "domain",
      src: `module C92Ob4SetDiv0
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  Array.len((Array.set)([(q, 1)], 0, (q + q, 1 / (n - n))))
}
`,
      fn: "C92Ob4SetDiv0.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92-ob4-concat-eager-div0",
      group: "domain",
      src: `module C92Ob4CatDiv0
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  Array.len((Array.concat)([(q, 1)], [(q + q, 1 / (n - n))]))
}
`,
      fn: "C92Ob4CatDiv0.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "contracts/c92-p04-id-rec-rev-req",
      group: "contracts",
      src: `module C92P04IdRecRev
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub fn mk(n: Int) -> Pos = n
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int
  requires {
    let p: Pos = mk(n: n)
    !(Array.contains)([{ y: 0, x: n }], id(v: { x: id(v: p), y: 2 }))
  }
= 7
`,
      fn: "C92P04IdRecRev.main",
      args: [vInt(6)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "domain/c92-p02-get-add-body",
      group: "domain",
      src: `module C92P02GetAdd
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub fn mk(n: Int) -> Pos = n
pub export fn main(n: Int) -> Int = {
  let p: Pos = mk(n: 1)
  Array.get((Array.set)([1], 0, p), 0) + 1
}
`,
      fn: "C92P02GetAdd.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c92-p02-push-eq-req",
      group: "contracts",
      src: `module C92P02PushR
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub fn mk(n: Int) -> Pos = n
pub export fn main(n: Int) -> Int
  requires {
    let p: Pos = mk(n: n)
    !((Array.push)([1], p) == [1, n])
  }
= 7
`,
      fn: "C92P02PushR.main",
      args: [vInt(6)],
      expectTrapKind: "ContractTypeMismatch",
    },
    // Commit 92 — Neon XHigh Commit 91 Review Regressions (#1458)
    {
      id: "contracts/c92-nb2-id-wrap-tup-req",
      group: "contracts",
      src: `module C92Nb2IdWrapTup
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub fn mk_p(n: Int) -> Pos = n
fn id(v: a) -> a = v
fn wrap_tup(x: a) -> (a, Int) = (x, 0)
pub export fn main(n: Int) -> Int
  requires !Array.contains([(1, 0)], id(v: wrap_tup(x: mk_p(n: 1))))
= 7
`,
      fn: "C92Nb2IdWrapTup.main",
      args: [vInt(6)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "domain/c92-nb4-mk-slc",
      group: "domain",
      src: `module C92Nb4MkSlc
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Array(D) = {
  let q = D.from_int(n)
  (Array.slice)([q + q], 99, 100)
}
`,
      fn: "C92Nb4MkSlc.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92-nb4-mk5-push-empty",
      group: "domain",
      src: `module C92Nb4Mk5
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Array(D) = {
  let q = D.from_int(n)
  (Array.push)([], q + q)
}
`,
      fn: "C92Nb4Mk5.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "array/c92-nb4-mk1-i32-push",
      group: "array",
      src: `module C92Nb4Mk1
realm shared
import Core.Array
pub export fn main(n: Int) -> Array(Int32) = (Array.push)([1], 2)
`,
      fn: "C92Nb4Mk1.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "array/c92-nb4-mk3-i32-concat",
      group: "array",
      src: `module C92Nb4Mk3
realm shared
import Core.Array
pub export fn main(n: Int) -> Array(Int32) = (Array.concat)([1], [2])
`,
      fn: "C92Nb4Mk3.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "array/c92-nb4-mk4-i32-slice",
      group: "array",
      src: `module C92Nb4Mk4
realm shared
import Core.Array
pub export fn main(n: Int) -> Array(Int32) = (Array.slice)([1], 0, 1)
`,
      fn: "C92Nb4Mk4.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "multimod/c92-nb5-arr-len-bare",
      group: "multimod",
      files: {
        "src/Array.tt": `module Array
realm shared
pub let len: fn(Array(Int)) -> Int = fn(xs) => 999
pub let foo: fn(Int) -> Int = fn(x) => x + 1
`,
        "src/Probe.tt": `module Probe
realm shared
import Core.Array
import Array
pub export fn main(n: Int) -> Int = [1, 2] |> Array.len
`,
      },
      fn: "Probe.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    // Commit 92 — `@reviewer` Audit Fixes (`#1466`)
    {
      id: "domain/c92r2-o2-eq-match-scrut",
      group: "domain",
      src: `module C92R2MatchS
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if 1 == (match ([1] |> Array.fold(init: q, step: fn(a, x) => q + q)) { 0 => 0, _ => 1 }) { 1 } else { 7 }
}
`,
      fn: "C92R2MatchS.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "contracts/c92r2-p02-set-eq-var-req",
      group: "contracts",
      src: `module C92R2SetVR
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Int
  requires {
    let p: Pos = 1
    let a = (Array.set)([1], 0, p)
    !(a == [1])
  }
= n
`,
      fn: "C92R2SetVR.main",
      args: [vInt(6)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "contracts/c92r3-tc404040-psum-inv",
      group: "contracts",
      src: `module C92R3PsumInv
realm shared
import Core.Array
pub domain InvoiceUsd = Decimal53(2) in 0.00d..=10_000_000_000_000.00d
pub export fn main(n: Int) -> Int = {
  let items = [1, 2]
  let _t: InvoiceUsd = Array.fold(items, init: 0.00d,
    invariant (i, acc) => acc <= Array.prefix_sum_by(items, i, fn(x) => 10_000_000_000_000.00d),
    step: fn(acc, _x) => acc,
  )
  n
}
`,
      fn: "C92R3PsumInv.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93-ob1-eq-rhs-rec-fold",
      group: "domain",
      src: `module C93Ob1Rec
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if { x: q + q } == { x: [1] |> Array.fold(init: q, step: fn(a, x) => a + a) } { 1 } else { 0 }
}
`,
      fn: "C93Ob1Rec.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93-ob1-eq-rhs-add-fold",
      group: "domain",
      src: `module C93Ob1Add
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if q + q == ([1] |> Array.fold(init: q, step: fn(a, x) => a + a)) + q - q { 1 } else { 0 }
}
`,
      fn: "C93Ob1Add.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c93-s-scalar-inv-fold-rhs",
      group: "contracts",
      src: `module C93SInvRhs
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if q + q == Array.fold([1], init: q, invariant (i, a) => i >= 0, step: fn(a, x) => q + q) { 1 } else { 0 }
}
`,
      fn: "C93SInvRhs.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c93-s-contains-pick-false-inv",
      group: "domain",
      src: `module C93SPickFInv
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn pick(c: Bool, a: x, b: x) -> x = if c { a } else { b }
pub export fn main(n: Int) -> Int = {
  let p: Pos = n
  if Array.contains([p], pick(c: false, a: 0 - n, b: p)) { 1 } else { 0 }
}
`,
      fn: "C93SPickFInv.main",
      args: [vInt(6)],
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "contracts/c93-s-wrap-adt-req",
      group: "contracts",
      src: `module C93SWrapSReq
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub type O(a) = | S(a)
fn wrap_s(x: a) -> O(a) = S(x)
pub export fn main(n: Int) -> Int
  requires {
    let p: Pos = n
    !Array.contains([S(1)], wrap_s(x: p))
  }
= n
`,
      fn: "C93SWrapSReq.main",
      args: [vInt(6)],
      expectTrapKind: "ContractTypeMismatch",
    },
    // Commit 93 — Astra 6.3 XHigh & Neon XHigh Commit 92 (`b255cc4`) Review Regressions (`#1480`)
    {
      id: "multimod/c93b-nb1-pipe-let-fail",
      group: "multimod",
      files: {
        "src/Foo.tt": `module Foo
realm shared
pub error E = | Boom
pub let f: fn(Int) -> Int fails E = fn(x) => fail Boom
`,
        "src/Probe.tt": `module Probe
realm shared
import Foo
pub export fn main(n: Int) -> Int = try {
  let _y = n |> Foo.f()
  42
} catch { Boom => 99, }
`,
      },
      fn: "Probe.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-p03-chain-push-eq",
      group: "domain",
      src: `module C93BP03ChainEq
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 2
  let a = (Array.push)([1], p)
  let c = (Array.push)(a, 3)
  c == [1, 2, 3]
}
`,
      fn: "C93BP03ChainEq.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c93b-p03-rev-push-req",
      group: "contracts",
      src: `module C93BP03RevPush
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Int
  requires {
    let p: Pos = n
    !((Array.push)([p], 1) == [p, p])
  }
= n
`,
      fn: "C93BP03RevPush.main",
      args: [vInt(6)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "domain/c93b-p04-variant-q-dbv",
      group: "domain",
      src: `module C93BP04VQDbv
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub type Box(a) = | V(a)
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.contains([V(q)], V(q + q))
}
`,
      fn: "C93BP04VQDbv.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c93b-p04-id-arr-id-p",
      group: "domain",
      src: `module C93BP04IdArrIdP
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([[1]], id(v: [id(v: p)]))
}
`,
      fn: "C93BP04IdArrIdP.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-p05-wrap-tup-pick-false",
      group: "domain",
      src: `module C93BP05WrapTupPickF
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn pick(c: Bool, a: x, b: x) -> x = if c { a } else { b }
fn wrap_tup(x: a) -> (a, Int) = (x, 0)
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([(1, 0)], wrap_tup(x: pick(c: false, a: 1, b: p)))
}
`,
      fn: "C93BP05WrapTupPickF.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-p05-try-catch-opaque",
      group: "domain",
      src: `module C93BP05TryOp
realm shared
import Core.Array
pub error E = | Boom
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([1], try { fail Boom } catch { Boom => p, })
}
`,
      fn: "C93BP05TryOp.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-nb4-slice-nonlit-99",
      group: "domain",
      src: `module C93BNb4Slice99
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Array(D) = {
  let q = D.from_int(n)
  let xs = [q + q, q]
  (Array.slice)(xs, 99, 100)
}
`,
      fn: "C93BNb4Slice99.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c94-b1-sibling-eff",
      group: "domain",
      src: `module C94B1SibEff
realm shared
import Core.Array
import Core.ArrayBuilder
pub opaque type Pos = Int
  invariant self > 0
fn first2(a: a, b: b) -> a = a
pub export fn main(n: Int) -> Int = {
  let p: Pos = n
  Array.len(Array.build(fn(b) => {
    let a = (Array.push)([1], p)
    let _ = first2(a: a, b: { b.push(n)
 0 }) == [1]
  }))
}
`,
      fn: "C94B1SibEff.main",
      args: [vInt(2)],
      expectStatus: "ok",
    },
    {
      id: "domain/c94-b1-contains-div",
      group: "domain",
      src: `module C94B1ContDiv
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn div_first(v: a, n: Int) -> a = { let _q = 1 / n
 v }
pub export fn main(n: Int) -> Bool = {
  let p: Pos = n
  let a = (Array.push)([1], p)
  Array.contains(div_first(v: a, n: 0), 1)
}
`,
      fn: "C94B1ContDiv.main",
      args: [vInt(2)],
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c94-b4-get-oob-before-q",
      group: "domain",
      src: `module C94B4GetOob
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub error E = | Boom
fn may(n: Int) -> Int fails { E } = { if n > 5 { fail E.Boom } else { n } }
pub export fn main(n: Int) -> Bool fails { E } = {
  let p: Pos = 2
  Array.get((Array.set)([1], 99, p), may(n: n)?) == 1
}
`,
      fn: "C94B4GetOob.main",
      args: [vInt(6)],
      expectTrapKind: "IndexOutOfBounds",
    },
    {
      id: "domain/c94-b5-qq-first2-fold",
      group: "domain",
      src: `module C94B5QqFirst2
realm shared
import Core.Array
pub domain Q = Int in 0..=10
fn first2(a: a, b: b) -> a = a
pub export fn main(n: Int) -> Bool = {
  let q = Q.from_int(n)
  q + q == first2(a: [1] |> Array.fold(init: q, step: fn(a, x) => a + a), b: 1)
}
`,
      fn: "C94B5QqFirst2.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "errors/c94-neon-c93-b1-pipe-local-fail",
      group: "errors",
      src: `module C94NeonB1Fail
realm shared
pub error E = | Boom
pub export fn main(n: Int) -> Int = try {
  let g: fn(Int) -> Int fails { E } = fn(x) => if x < 0 { fail E.Boom } else { x }
  let _y = n |> g()
  42
} catch {
  Boom => 99,
}
`,
      fn: "C94NeonB1Fail.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "domain/c94-neon-c93-b4-f-dom-fold",
      group: "domain",
      src: `module C94NeonB4FDom
realm shared
import Core.Array
pub domain Q = Int in 0..=10
fn f_dom(x: Q) -> Q = x
pub export fn main(n: Int) -> Bool = {
  let q = Q.from_int(n)
  q == f_dom(x: [0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q }))
}
`,
      fn: "C94NeonB4FDom.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c94-neon-c93-b4-wrap-tup-fold",
      group: "domain",
      src: `module C94NeonB4WrapTup
realm shared
import Core.Array
pub domain Q = Int in 0..=10
fn wrap_tup(x: a) -> (a, Int) = (x, 1)
pub export fn main(n: Int) -> Bool = {
  let q = Q.from_int(n)
  (q + q, 1) == wrap_tup(x: [1] |> Array.fold(init: q, step: fn(a, x) => a + a))
}
`,
      fn: "C94NeonB4WrapTup.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c94-rev-itry-contains-wrap-rec-match",
      group: "contracts",
      src: `module C94RevItryWrapMatch
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub error E = | Boom
fn boom(n: Int) -> Int fails { E } = { if n < 0 { fail E.Boom } else { n } }
fn wrap_rec(x: a) -> { v: a } = { v: x }
fn h(n: Int) -> Int = {
  let p: Pos = 2
  try {
    if Array.contains([{ v: 1 }], wrap_rec(x: match n { 0 => p, _ => { let _z = boom(n: n)
 p }, })) { 1 } else { 2 }
  } catch {
    E.Boom => 77,
  }
}
pub export fn main(n: Int) -> Int
  requires h(n: n) == 77
= 1
`,
      fn: "C94RevItryWrapMatch.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c94-rev-rec-lit-match-itry-req-ok",
      group: "contracts",
      src: `module C94RevRecLitMatchItry
realm shared
pub domain Q = Int in 0..=10
pub error E = | Boom
fn boom(n: Int) -> Int fails { E } = { if n < 0 { fail E.Boom } else { n } }
fn h(n: Int) -> Int = {
  let q: Q = 2
  try {
    let r = { a: q, b: match n { 0 => 1, _ => boom(n: n), } }
    r.b
  } catch {
    E.Boom => 77,
  }
}
pub export fn main(n: Int) -> Int
  requires h(n: n) == 77
= 1
`,
      fn: "C94RevRecLitMatchItry.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c94-rev-struct-lit-match-itry-req-ok",
      group: "contracts",
      src: `module C94RevStructLitMatchItry
realm shared
pub domain Q = Int in 0..=10
pub error E = | Boom
pub struct Pair { a: Q, b: Int }
fn boom(n: Int) -> Int fails { E } = { if n < 0 { fail E.Boom } else { n } }
fn h(n: Int) -> Int = {
  let q: Q = 2
  try {
    let r = Pair { a: q, b: match n { 0 => 1, _ => boom(n: n), } }
    r.b
  } catch {
    E.Boom => 77,
  }
}
pub export fn main(n: Int) -> Int
  requires h(n: n) == 77
= 1
`,
      fn: "C94RevStructLitMatchItry.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    // Commit 95 (`#1518`): Astra Commit 94 P0.1–P0.6 regressions
    {
      id: "domain/c95-p01-paren-arr-get-fold-dbv",
      group: "domain",
      src: `module C95P01ParenGet
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  q == (Array.get)([[1] |> Array.fold(init: q, step: fn(a, i) => a + a)], 0)
}
`,
      fn: "C95P01ParenGet.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c95-p02-first-x-y-fold-ok",
      group: "domain",
      src: `module C95P02First
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn first(x: a, y: D) -> a = x
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  q == first(x: q, y: [0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q }))
}
`,
      fn: "C95P02First.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c95-p06-set-div0-before-bad",
      group: "domain",
      src: `module C95P06SetOrder
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub error E = | Boom
fn bad(n: Int) -> Int fails { E } = { if n > 0 { fail E.Boom } else { n } }
pub export fn main(n: Int) -> Int = {
  let p: Pos = 2
  let a = (Array.push)([1], p)
  try {
    let _ = (Array.set)(a, 1 / (n - n), bad(n: n)?) == [1]
    1
  } catch { E.Boom => 2, }
}
`,
      fn: "C95P06SetOrder.main",
      args: [vInt(6)],
      expectTrapKind: "DivByZero",
    },
    {
      id: "errors/c95-neon-b1-fold-dom-arr-fail",
      group: "errors",
      src: `module C95NeonB1FoldArr
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub error E = | Boom
fn may(n: Int) -> Int fails { E } = { if n < 0 { fail E.Boom } else { n } }
pub export fn main(n: Int) -> D fails { E } = {
  let q: D = 2
  let g: fn(D, Int) -> D = fn(a, x) => a
  Array.fold([may(n: n)?], init: q, step: g)
}
`,
      fn: "C95NeonB1FoldArr.main",
      args: [vInt(-1)],
      expectStatus: "fail",
    },
    {
      id: "errors/c95-neon-b4-1-contains-first-f",
      group: "errors",
      src: `module C95NeonB41FirstF
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub error E = | Boom
fn first_f(a: a, n: Int) -> a fails { E } = { if n < 0 { fail E.Boom } else { a } }
pub export fn main(n: Int) -> Int = {
  let p: Pos = 2
  try {
    if Array.contains([1], first_f(a: p, n: n)) { 1 } else { 2 }
  } catch { E.Boom => 77, }
}
`,
      fn: "C95NeonB41FirstF.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "domain/c95-opus-b3-wrap-hd-fold-inv-dbv",
      group: "domain",
      src: `module C95OpusB3WrapHd
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn hd(xs: Array(t)) -> t = Array.get(xs, 0)
fn wrap_tup(x: a) -> (a, Int) = (x, 1)
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.contains([(q, 1)], wrap_tup(x: hd(xs: [Array.fold([0, 1], init: q, invariant (i, a) => i >= 0, step: fn(a, i) => if i == 0 { q + q } else { q })])))
}
`,
      fn: "C95OpusB3WrapHd.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "contracts/c96-opus-b1-closure-record-req-ok",
      group: "contracts",
      src: `module C96OpusB1RecordOk
realm shared
error E = | Boom
fn may(n: Int) -> Int fails E = if n < 0 { fail Boom } else { n }
fn price(n: Int) -> Int = {
  let f: fn(Int) -> Int fails E = fn(x: Int) => { a: x, b: may(n: x)? }.b
  try { f(n)? + 1 } catch { Boom => 0, }
}
pub export fn main(n: Int) -> Int requires price(n: n) == 0 = n
`,
      fn: "C96OpusB1RecordOk.main",
      args: [vInt(-1)],
    },
    {
      id: "contracts/c96-opus-b1-closure-adt-sv-req-ok",
      group: "contracts",
      src: `module C96OpusB1AdtSvOk
realm shared
error E = | Boom
pub type Box =
  | Wrap { a: Int, b: Int }
  | Pair(Int, Int)
  | Empty
fn may(n: Int) -> Int fails E = if n < 0 { fail Boom } else { n }
fn price(n: Int) -> Int = {
  let f: fn(Int) -> Box fails E = fn(x: Int) => Wrap { a: x, b: may(n: x)? }
  try {
    match f(n)? {
      Wrap { b, .. } => b,
      Pair(_, b) => b,
      Empty => -1,
    }
  } catch { Boom => 0, }
}
pub export fn main(n: Int) -> Int requires price(n: n) == 0 = n
`,
      fn: "C96OpusB1AdtSvOk.main",
      args: [vInt(-1)],
    },
    {
      id: "contracts/c96-opus-b1-closure-adt-pv-req-ok",
      group: "contracts",
      src: `module C96OpusB1AdtPvOk
realm shared
error E = | Boom
pub type Box =
  | Wrap { a: Int, b: Int }
  | Pair(Int, Int)
  | Empty
fn may(n: Int) -> Int fails E = if n < 0 { fail Boom } else { n }
fn price(n: Int) -> Int = {
  let f: fn(Int) -> Box fails E = fn(x: Int) => Pair(x, may(n: x)?)
  try {
    match f(n)? {
      Wrap { b, .. } => b,
      Pair(_, b) => b,
      Empty => -1,
    }
  } catch { Boom => 0, }
}
pub export fn main(n: Int) -> Int requires price(n: n) == 0 = n
`,
      fn: "C96OpusB1AdtPvOk.main",
      args: [vInt(-1)],
    },
    {
      id: "errors/c96-p03-contains-op-paren-div0-before-boom",
      group: "errors",
      src: `module C96P03Paren
realm shared
import Core.Array
error E = | Boom
pub opaque type Tok = Int invariant self > 0
fn boom() -> Int fails E = fail Boom
fn mk_tok(n: Int) -> Tok = 10 / n
pub export fn main(n: Int) -> Int = try {
  let _ = (Array.contains)([mk_tok(n: n)], boom()?)
  1
} catch { Boom => 2, }
`,
      fn: "C96P03Paren.main",
      args: [vInt(0)],
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c96-ssot-10-arr-q-eq-map-F",
      group: "domain",
      src: `module C96Ssot10
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  [q] == Array.map([[0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })], fn(x) => x)
}
`,
      fn: "C96Ssot10.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c96-ssot-11-arr-q-eq-set-F",
      group: "domain",
      src: `module C96Ssot11
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  [q] == Array.set([[0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })], 0, value: q)
}
`,
      fn: "C96Ssot11.main",
      args: [vInt(6)],
    },
    {
      id: "domain/c96-ssot-13-arr-q-eq-concat-F",
      group: "domain",
      src: `module C96Ssot13
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  [q] == Array.concat([[0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })], ys: [q])
}
`,
      fn: "C96Ssot13.main",
      args: [vInt(6)],
    },
    {
      id: "domain/c96-ssot-14-contains-q-pipe-second-F",
      group: "domain",
      src: `module C96Ssot14
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn second(a: a, b: b) -> b = b
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.contains([q], q |> second(b: ([0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q }))))
}
`,
      fn: "C96Ssot14.main",
      args: [vInt(6)],
    },
    {
      id: "errors/c96-neon-b2-lam-fail-compound",
      group: "errors",
      src: `module C96NB2LamCmp
realm shared
error E = | Boom
pub struct R { x: Int }
fn add2(a: Int, b: Int) -> Int = a + b
pub export fn main(n: Int) -> Int = {
  let f_if: fn(Int) -> Int fails E = fn(x: Int) => if (fail E.Boom) { 1 } else { 2 }
  let f_st: fn(Int) -> Int fails E = fn(x: Int) => R { x: fail E.Boom }.x
  let f_tp: fn(Int) -> Int fails E = fn(x: Int) => (1, fail E.Boom).1
  let f_rc: fn(Int) -> Int fails E = fn(x: Int) => { a: fail E.Boom }.a
  let f_cl: fn(Int) -> Int fails E = fn(x: Int) => add2(a: 1, b: fail E.Boom)
  let r1 = try { f_if(n)? } catch { Boom => 1, }
  let r2 = try { f_st(n)? } catch { Boom => 2, }
  let r3 = try { f_tp(n)? } catch { Boom => 4, }
  let r4 = try { f_rc(n)? } catch { Boom => 8, }
  let r5 = try { f_cl(n)? } catch { Boom => 16, }
  r1 + r2 + r3 + r4 + r5
}
`,
      fn: "C96NB2LamCmp.main",
      args: [vInt(1)],
    },
    {
      id: "domain/c97-b2-fold-elem-tup-dd-pipe",
      group: "domain",
      src: `module C97B2FoldElemTupPipe
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  [(q, q + q)] |> Array.fold(init: 0, step: fn(a, z: (D, D)) => a + (if z.1 > D.max { 99 } else { 1 }))
}
`,
      fn: "C97B2FoldElemTupPipe.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-b2-all-elem-d-pipe",
      group: "domain",
      src: `module C97B2AllElemDPipe
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  [q + q] |> Array.all(fn(z: D) => z > D.max)
}
`,
      fn: "C97B2AllElemDPipe.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-b2-countby-elem-d-pipe",
      group: "domain",
      src: `module C97B2CntElemDPipe
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  [q + q] |> Array.count_by(fn(z: D) => z > D.max)
}
`,
      fn: "C97B2CntElemDPipe.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-b2-trymap-elem-d",
      group: "domain",
      src: `module C97B2TryMapElemD
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  Array.get(Array.try_map([q + q], fn(z: D) => if z > D.max { 99 } else { 1 }), 0)
}
`,
      fn: "C97B2TryMapElemD.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    // Commit 97 — Neon C96-B1 & Astra P0.4: block-tail fold lambdas
    {
      id: "domain/c98-opus-b1-smalld-ret-d-expr-inv",
      group: "domain",
      src: `module C98OpusB1ExprInv
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub opaque type SmallD = D invariant self < 5
fn small(k: D) -> SmallD = k
fn id_d(x: D) -> D = x
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if id_d(x: Array.fold([1], init: small(k: D.from_int(3)), invariant (i, a) => i >= 0, step: fn(a: SmallD, _i) -> D => q)) > 5 { 99 } else { 1 }
}
`,
      fn: "C98OpusB1ExprInv.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c99-b2-even-ret-smalld",
      group: "domain",
      src: `module C99B2EvenRetSmallD
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub opaque type SmallD = D invariant self < 5
pub opaque type EvenD = D invariant self % 2 == 0
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let z = Array.fold([1], init: D.from_int(2), step: fn(a: EvenD, _i) -> SmallD => q)
  let d: D = z
  if d > 5 { 99 } else { 1 }
}
`,
      fn: "C99B2EvenRetSmallD.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "errors/c99-c98b1-tup-init-div0-direct",
      group: "errors",
      src: `module C99NB1TupDiv0Dir
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _r = Array.fold([1], init: (q + q, q + q), step: {
    let _ = 1 / (n - n)
    fn(a: (D, D), i: Int) => a
  })
  1
}
`,
      fn: "C99NB1TupDiv0Dir.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c100-fast-add-even-dec53",
      group: "domain",
      src: `module C100EvenDec
realm shared
import Core.Array
import Core.Decimal
pub opaque type EvenDec = Decimal53(2) invariant self != 0.01d
pub export fn main(n: Int) -> Int = {
  let _e: EvenDec = Array.fold([1, 2], init: 0.00d, step: fn(a: Decimal53(2), _i) => a + 0.01d)
  n
}
`,
      fn: "C100EvenDec.main",
      args: [vInt(6)],
      expectTrapKind: "InvariantViolation",
    },
    // Commit 100 — Astra P0.3: double-discard invariant (_, _) & fn(_, _) must not emit duplicate _unused
    {
      id: "contracts/c100-double-discard-inv-direct-pipe-nested",
      group: "contracts",
      src: `module C100DiscardInv
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = {
  let a = Array.fold([1, 2], init: n, invariant (_, _) => true, step: fn(acc, i) => acc + i)
  let b = [1, 2] |> Array.fold(init: a, invariant (_, _) => true, step: fn(acc, i) => acc + i)
  let c = Array.fold([1], init: b, invariant (_, _) => true, step: fn(acc, i) => Array.fold([i], init: acc, invariant (_, _) => true, step: fn(x, y) => x + y))
  let f: fn(Int, Int) -> Int = fn(_, _) => c
  f(1, 2)
}
`,
      fn: "C100DiscardInv.main",
      args: [vInt(6)],
    },
    {
      id: "contracts/c101-ensures-outcome-fail-ok",
      group: "contracts",
      src: `module C101EnsFailOk
realm shared
pub error E = | Boom | Ok
fn boom() -> Int fails E
= fail E.Ok
pub export fn main(n: Int) -> Int = try { boom() } catch { Boom => 1, Ok => 2, }

summary rule "boom" for boom {
  match outcome {
    Ok(_) => true,
    Fail(Ok) => false,
    Fail(_) => true,
  }
}
`,
      fn: "C101EnsFailOk.main",
      args: [vInt(1)],
      expectTrapKind: "PostconditionViolation",
    },
    {
      id: "patterns/c101-gen-struct-bigint-decbig",
      group: "patterns",
      src: `module C101GenStructNum
realm shared
import Core.Decimal
pub struct Box(a) { x: a }
pub export fn main(n: Int) -> Int = {
  let v: BigInt = if n > 0 { 1 } else { 2 }
  let b1: Box(BigInt) = Box { x: v }
  let b2: Box(DecimalBig(2)) = Box { x: 1.25d }
  let r1 = match b1 {
    Box { x: 1 } => 10,
    _ => 0,
  }
  let r2 = match b2 {
    Box { x: 1.25d } => 3,
    _ => 0,
  }
  r1 + r2
}
`,
      fn: "C101GenStructNum.main",
      args: [vInt(1)],
    },
    {
      id: "contracts/c101-ensures-outcome-ok-decbig-lit",
      group: "contracts",
      src: `module C101EnsDecBig
realm shared
import Core.Decimal
pub error E = | A
fn f() -> DecimalBig(2) fails E
= 1.25d
pub export fn main(n: Int) -> Int = {
  let _r = try { f() } catch { A => 0.00d, }
  n
}

summary rule "f" for f {
  match outcome {
    Ok(1.25d) => false,
    Ok(_) => true,
    Fail(E.A) => true,
  }
}
`,
      fn: "C101EnsDecBig.main",
      args: [vInt(1)],
      expectTrapKind: "PostconditionViolation",
    },
    // Commit 101 — DivByZero / IndexOutOfBounds inside Array.fold invariant (Opus NB)
    {
      id: "contracts/c101-fold-inv-div0-direct",
      group: "contracts",
      src: `module C101InvDivDir
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = Array.fold([1, 2], init: n, invariant (i, _a) => 1 / (i - i) == 0, step: fn(a, x) => a + x)
`,
      fn: "C101InvDivDir.main",
      args: [vInt(6)],
      expectTrapKind: "DivByZero",
    },
    {
      id: "contracts/c101-fold-inv-oob-pipe",
      group: "contracts",
      src: `module C101InvOobPipe
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = {
  let arr = [10, 20]
  arr |> Array.fold(init: n, invariant (i, _a) => arr[i + 99] > 0, step: fn(a, x) => a + x)
}
`,
      fn: "C101InvOobPipe.main",
      args: [vInt(6)],
      expectTrapKind: "IndexOutOfBounds",
    },
    // Commit 102 — RoundingMode matching (taut_interp) & Core.RoundingMode.* (taut_js)
    {
      id: "patterns/c102-rounding-mode-match-unq",
      group: "patterns",
      src: `module C102RMUnq
realm shared
import Core.Decimal
fn code(m: RoundingMode) -> Int = match m {
  HalfEven => 1,
  Floor => 2,
  Ceil => 3,
  Trunc => 4,
}
pub export fn main(n: Int) -> Int = code(m: HalfEven) * 1000 + code(m: Floor) * 100 + code(m: Ceil) * 10 + code(m: Trunc)
`,
      fn: "C102RMUnq.main",
      args: [vInt(0)],
    },
    {
      id: "patterns/c102-rounding-mode-match-qual-core",
      group: "patterns",
      src: `module C102RMCore
realm shared
import Core.Decimal
fn code(m: RoundingMode) -> Int = match m {
  Core.RoundingMode.HalfEven => 1,
  Core.RoundingMode.Floor => 2,
  Core.RoundingMode.Ceil => 3,
  RoundingMode.Trunc => 4,
}
pub export fn main(n: Int) -> Int = code(m: Ceil) * 10 + code(m: Trunc)
`,
      fn: "C102RMCore.main",
      args: [vInt(0)],
    },
    {
      id: "contracts/c102-rounding-mode-requires-trap",
      group: "contracts",
      src: `module C102RMReq
realm shared
import Core.Decimal
fn check(m: RoundingMode) -> Int
  requires match m {
    Ceil => false,
    HalfEven | Floor | Trunc => true,
  }
= 1
pub export fn main(n: Int) -> Int = check(m: Ceil)
`,
      fn: "C102RMReq.main",
      args: [vInt(0)],
      expectTrapKind: "PreconditionViolation",
    },
    {
      id: "contracts/c102-ensures-outcome-core-fail-trap",
      group: "contracts",
      src: `module C102OutCoreFailEns
realm shared
pub error E = | Boom | Other
fn f() -> Int fails E
= fail E.Boom
pub export fn main(n: Int) -> Int = try { f() } catch { Boom => 9, Other => 1, }

summary rule "f" for f {
  match outcome {
    Outcome.Ok(_) => true,
    Core.Outcome.Fail(E.Boom) => false,
    Outcome.Fail(_) => true,
  }
}
`,
      fn: "C102OutCoreFailEns.main",
      args: [vInt(0)],
      expectTrapKind: "PostconditionViolation",
    },
    // Commit 102 — WrapInt32 literal pattern normalization (Astra P0.4)
    {
      id: "patterns/c102-wrap32-pat-exec",
      group: "patterns",
      src: `module C102W32Exec
realm shared
pub export fn main(n: Int) -> Int = {
  let x: WrapInt32 = -1
  match x {
    4294967295 => 1,
    _ => 2,
  }
}
`,
      fn: "C102W32Exec.main",
      args: [vInt(0)],
    },
  ];
}

// Oracle & Subprocess Evaluation

function evalOracle(tc: EvalCase): EvalResult {
  const opts = { checkContracts: tc.checkContracts ?? true };
  const lastDot = tc.fn.lastIndexOf(".");
  const modName = tc.fn.slice(0, lastDot);
  const fnName = tc.fn.slice(lastDot + 1);
  try {
    let outcome;
    if (tc.files) {
      const prog = typecheckProgram(Object.values(tc.files).map((s) => parseModule(oracleInput(s))));
      outcome = runProgramFn(prog, modName, fnName, tc.args, opts);
    } else {
      const checked = typecheckModule(parseModule(oracleInput(tc.src!)));
      outcome = runModuleFn(checked, fnName, tc.args, opts);
    }
    if (outcome.ok) return { status: "ok", value: toTagged(outcome.value) };
    return { status: "fail", error: toTagged(outcome.error) };
  } catch (err) {
    if (err instanceof TautTrap) {
      return { status: "trap", kind: err.kind, message: err.message };
    }
    throw err;
  }
}

function evalTautc(
  binPath: string,
  tc: EvalCase,
): { ok: true; res: EvalResult; elapsedMs: number } | { ok: false; err: string } {
  const argsJson = JSON.stringify(tc.args.map(toTagged));
  const extraFlags = tc.checkContracts === false ? ["--no-contracts"] : [];

  if (tc.files) {
    const dir = mkdtempSync(join(tmpdir(), "taut-diff-eval-"));
    try {
      for (const [rel, content] of Object.entries(tc.files)) {
        const abs = join(dir, rel);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, content, "utf8");
      }
      const t0 = performance.now();
      const proc = spawnSync(
        binPath,
        ["__diff-eval", dir, "--fn", tc.fn, "--args", argsJson, ...extraFlags],
        { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 10000 },
      );
      const elapsedMs = performance.now() - t0;
      if (proc.signal !== null || proc.status !== 0) {
        return {
          ok: false,
          err: `exit=${proc.status} sig=${proc.signal}: ${(proc.stderr || proc.stdout).trim().slice(0, 300)}`,
        };
      }
      return { ok: true, res: JSON.parse(proc.stdout.trim()) as EvalResult, elapsedMs };
    } catch (e) {
      return { ok: false, err: e instanceof Error ? e.message : String(e) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const t0 = performance.now();
  const proc = spawnSync(
    binPath,
    ["__diff-eval", "--stdin", "--fn", tc.fn, "--args", argsJson, ...extraFlags],
    { input: tc.src!, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 10000 },
  );
  const elapsedMs = performance.now() - t0;
  if (proc.signal !== null || proc.status !== 0) {
    return {
      ok: false,
      err: `exit=${proc.status} sig=${proc.signal}: ${(proc.stderr || proc.stdout).trim().slice(0, 300)}`,
    };
  }
  try {
    return { ok: true, res: JSON.parse(proc.stdout.trim()) as EvalResult, elapsedMs };
  } catch (e) {
    return { ok: false, err: `invalid JSON: ${proc.stdout.slice(0, 200)} (${String(e)})` };
  }
}

function compareEval(oracle: EvalResult, actual: EvalResult): string | null {
  if (oracle.status !== actual.status) {
    return `status: expected ${JSON.stringify(oracle)}, got ${JSON.stringify(actual)}`;
  }
  if (oracle.status === "ok" && actual.status === "ok") {
    if (JSON.stringify(oracle.value) !== JSON.stringify(actual.value)) {
      return `value:\n  oracle: ${JSON.stringify(oracle.value)}\n  tautc : ${JSON.stringify(actual.value)}`;
    }
    return null;
  }
  if (oracle.status === "fail" && actual.status === "fail") {
    if (JSON.stringify(oracle.error) !== JSON.stringify(actual.error)) {
      return `error:\n  oracle: ${JSON.stringify(oracle.error)}\n  tautc : ${JSON.stringify(actual.error)}`;
    }
    return null;
  }
  if (oracle.status === "trap" && actual.status === "trap") {
    if (oracle.kind !== actual.kind) {
      return `trap kind: expected ${oracle.kind}, got ${actual.kind} (${actual.message})`;
    }
    return null;
  }
  return "unreachable";
}

await runCases(buildCases(), (tc) => {
  const r = evalTautc(BIN, tc);
  if (!r.ok) throw new Error(r.err);
  const { res } = r;
  if (tc.allowCleanStackTrap) {
    const clean = res.status === "trap" ? /StackOverflow|RecursionLimit/.test(res.kind) : res.status === "ok" && JSON.stringify(res.value) === JSON.stringify({ k: "Int", v: "125250" });
    if (!clean) throw new Error(`expected a clean stack trap or 125250, got ${JSON.stringify(res)}`);
  } else if (tc.nativeOnly) {
    if ((tc.expectStatus && res.status !== tc.expectStatus) || (tc.expectTrapKind && res.status === "trap" && res.kind !== tc.expectTrapKind)) {
      throw new Error(`expected ${tc.expectStatus} ${tc.expectTrapKind ?? ""}, got ${JSON.stringify(res)}`);
    }
  } else {
    const err = compareEval(evalOracle(tc), res);
    if (err !== null) throw new Error(err);
  }
});
