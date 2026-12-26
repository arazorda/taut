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

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TautTrap } from "../../phase0/0a-kernel/src/errors.ts";
import {
  type TautValue,
  V_UNIT,
  runModuleFn,
  runProgramFn,
  vArray,
  vBigInt,
  vBool,
  vDecimal53,
  vDomain,
  vFiniteFloat,
  vFloat64,
  vInt,
  vInt32,
  vOpaque,
  vRecord,
  vRoundingMode,
  vStruct,
  vText,
  vTuple,
  vVariant,
  vWrapInt32,
} from "../../phase0/0a-kernel/src/interpreter.ts";
import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";
import { typecheckModule, typecheckProgram } from "../../phase0/0a-kernel/src/typecheck.ts";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const CORES_DIR = resolve(REPO_ROOT, "phase0/0b-verify/cores");

// =============================================================================
// Tagged JSON Codec (exact match to `#327` §3 / `#392`)
// =============================================================================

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

// =============================================================================
// Cases
// =============================================================================

interface EvalCase {
  id: string;
  group: "ledger" | "inventory" | "invoice" | "tco" | "patterns" | "contracts" | "numerics" | "text" | "array" | "multimod";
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
      id: "ledger/fail-to-frozen",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("a", 50_00, false), mkAccount("b", 50_00, true), mkUsd(10_00)],
      expectStatus: "fail",
    },
    {
      id: "ledger/fail-insufficient-funds",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("a", 9_99), mkAccount("b", 0), mkUsd(10_00)],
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
      id: "inventory/fail-insufficient-stock",
      group: "inventory",
      src: invSrc,
      fn: "Inventory.Reserve.reserve",
      args: [mkStock(4, 10, 3), mkVersion(3), mkUnits(5)],
      expectStatus: "fail",
    },
    {
      id: "inventory/fail-version-limit-exceeded",
      group: "inventory",
      src: invSrc,
      fn: "Inventory.Reserve.reserve",
      args: [mkStock(50, 10, 1_000_000_000_000), mkVersion(1_000_000_000_000), mkUnits(5)],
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
      id: "tco/sum-50000",
      group: "tco",
      src: `module Tco.Sum
level L1
realm shared

pub fn sum_to(n: Int, acc: Int) -> Int = {
  if n == 0 {
    acc
  } else {
    sum_to(n: n - 1, acc: acc + n)
  }
}
`,
      fn: "Tco.Sum.sum_to",
      args: [vInt(50_000), vInt(0)],
      expectStatus: "ok",
    },
    {
      id: "tco/match-and-try-prop",
      group: "tco",
      src: `module Tco.Match
level L1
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
level L3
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
level L3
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
    {
      id: "patterns/try-catch-catches-fail",
      group: "patterns",
      src: `module Pat.Try
level L3
realm shared

pub error E =
  | Bad(Int)

pub fn risky(x: Int) -> Int fails E = {
  if x < 0 { fail Bad(x) } else { x * 2 }
}

pub fn handle(x: Int) -> Int = {
  try {
    risky(x: x)?
  } catch {
    Bad(v) => 0 - v,
  }
}
`,
      fn: "Pat.Try.handle",
      args: [vInt(-9)],
      expectStatus: "ok",
    },

    // --- 6. Contracts & Domain Narrowing ---
    {
      id: "contracts/postcondition-violation-trap",
      group: "contracts",
      src: `module C.Post
level L3
realm shared

pub fn broken(x: Int) -> Int
  ensures outcome == Ok(x + 1)
= {
  x + 2
}
`,
      fn: "C.Post.broken",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "PostconditionViolation",
    },
    {
      id: "contracts/loop-invariant-violation-trap",
      group: "contracts",
      src: `module C.Loop
level L3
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
      id: "contracts/domain-unnarrowed-intermediate-ok",
      group: "contracts",
      src: `module C.Dom
level L3
realm shared

pub domain Pct = Int in 0..=100

pub fn rebound(a: Pct, b: Pct, c: Pct) -> Pct = {
  let mid = a - b
  mid + c
}
`,
      fn: "C.Dom.rebound",
      args: [
        vDomain("C.Dom", "Pct", { kind: "Int", value: 10 }),
        vDomain("C.Dom", "Pct", { kind: "Int", value: 40 }),
        vDomain("C.Dom", "Pct", { kind: "Int", value: 50 }),
      ],
      expectStatus: "ok",
    },
    {
      id: "contracts/short-circuit-partial-div",
      group: "contracts",
      src: `module C.Wd
level L3
realm shared

pub fn safe(x: Int) -> Int
  ensures x == 0 || 10 / x >= 0 || 10 / x < 0
= {
  x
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
level L3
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
      id: "numerics/wrapint32-overflow-wraps",
      group: "numerics",
      src: `module Num.W32
level L3
realm shared

pub fn wrap_add(a: WrapInt32, b: WrapInt32) -> WrapInt32 = {
  a + b
}
`,
      fn: "Num.W32.wrap_add",
      args: [vWrapInt32(2147483647), vWrapInt32(1)],
      expectStatus: "ok",
    },
    {
      id: "numerics/decimal-rounding-modes",
      group: "numerics",
      src: `module Num.Dec
level L3
realm shared
import Core.Decimal

pub fn round_mul(a: Decimal53(2), b: Decimal53(2), m: RoundingMode) -> Decimal53(2) = {
  Decimal.mul(a, b, to: 2, round: m)
}
`,
      fn: "Num.Dec.round_mul",
      args: [vDecimal53(250, 2), vDecimal53(150, 2), vRoundingMode("HalfEven")],
      expectStatus: "ok",
    },
    {
      id: "numerics/float64-neg-zero-bits",
      group: "numerics",
      src: `module Num.F64
level L3
realm shared

pub fn neg_zero(x: Float64) -> Float64 = {
  -x
}
`,
      fn: "Num.F64.neg_zero",
      args: [vFloat64(0.0)],
      expectStatus: "ok",
    },
    {
      id: "numerics/int-div-by-zero-trap",
      group: "numerics",
      src: `module Num.Div0
level L3
realm shared

pub fn div(a: Int, b: Int) -> Int = {
  a / b
}
`,
      fn: "Num.Div0.div",
      args: [vInt(10), vInt(0)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "numerics/int-trunc-div-and-rem",
      group: "numerics",
      src: `module Num.Trunc
level L3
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
      id: "text/metrics",
      group: "text",
      src: `module Txt.M
level L3
realm shared
import Core.Text

pub fn metrics(s: Text) -> (Int, Int, Int) = {
  (Text.utf16_len(s), Text.utf8_byte_len(s), Text.scalar_count(s))
}
`,
      fn: "Txt.M.metrics",
      args: [vText("hi😀")],
      expectStatus: "ok",
    },
    {
      id: "array/build-and-map",
      group: "array",
      src: `module Arr.Ops
level L3
realm shared
import Core.Array

pub fn build_double(n: Int) -> Array(Int) = {
  let xs = Array.build(fn(b) => {
    b.push(n)
    b.push(n + 1)
  })
  Array.map(xs, fn(x: Int) => x * 2)
}
`,
      fn: "Arr.Ops.build_double",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "array/oob-trap",
      group: "array",
      src: `module Arr.Oob
level L3
realm shared
import Core.Array

pub fn pick(xs: Array(Int), i: Int) -> Int = {
  xs[i]
}
`,
      fn: "Arr.Oob.pick",
      args: [vArray([vInt(1), vInt(2)]), vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "IndexOutOfBounds",
    },
    {
      id: "array/prefix-sum-by-inner-let",
      group: "array",
      src: `module Arr.Prefix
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
level L3
realm shared

pub fn twice(x: Int) -> Int = {
  x * 2
}
`,
        "src/App/Run.tt": `module App.Run
level L3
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
level L1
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
    {
      id: "domain/import-alias-let-qty",
      group: "domain",
      files: {
        "src/Lib/B.tt": `module Lib.B
level L1
realm shared

pub domain Qty = Int in 0..=100
pub fn mk(n: Int) -> Qty = { Qty.from_int(n) }
`,
        "src/App/Main.tt": `module App.Main
level L3
realm shared
import Lib.B

pub export fn f(n: Int) -> Int = {
  let a = B.mk(n: n)
  let x: B.Qty = a + a
  1
}
`,
      },
      fn: "App.Main.f",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/import-alias-let-array",
      group: "domain",
      files: {
        "src/Lib/B.tt": `module Lib.B
level L1
realm shared

pub domain Qty = Int in 0..=100
pub fn mk(n: Int) -> Qty = { Qty.from_int(n) }
`,
        "src/App/Main.tt": `module App.Main
level L3
realm shared
import Core.Array
import Lib.B

pub export fn f(n: Int) -> Int = {
  let a = B.mk(n: n)
  let xs: Array(B.Qty) = [a + a]
  Array.len(xs)
}
`,
      },
      fn: "App.Main.f",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/import-alias-let-tuple",
      group: "domain",
      files: {
        "src/Lib/B.tt": `module Lib.B
level L1
realm shared

pub domain Qty = Int in 0..=100
pub fn mk(n: Int) -> Qty = { Qty.from_int(n) }
`,
        "src/App/Main.tt": `module App.Main
level L3
realm shared
import Lib.B

pub export fn f(n: Int) -> Int = {
  let a = B.mk(n: n)
  let t: (B.Qty, Int) = (a + a, 1)
  t.1
}
`,
      },
      fn: "App.Main.f",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/import-alias-let-struct",
      group: "domain",
      files: {
        "src/Lib/B.tt": `module Lib.B
level L1
realm shared

pub domain Qty = Int in 0..=100
pub struct Bx(a) { v: a }
pub fn mk(n: Int) -> Qty = { Qty.from_int(n) }
`,
        "src/App/Main.tt": `module App.Main
level L3
realm shared
import Lib.B

pub export fn f(n: Int) -> Int = {
  let a = B.mk(n: n)
  let b: B.Bx(B.Qty) = B.Bx { v: a + a }
  1
}
`,
      },
      fn: "App.Main.f",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/import-alias-let-adt",
      group: "domain",
      files: {
        "src/Lib/B.tt": `module Lib.B
level L1
realm shared

pub domain Qty = Int in 0..=100
pub type Opt(a) =
  | Some(a)
  | None
pub fn mk(n: Int) -> Qty = { Qty.from_int(n) }
`,
        "src/App/Main.tt": `module App.Main
level L3
realm shared
import Lib.B

pub export fn f(n: Int) -> Int = {
  let a = B.mk(n: n)
  let o: B.Opt(B.Qty) = Some(a + a)
  1
}
`,
      },
      fn: "App.Main.f",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/fold-empty-array-init",
      group: "domain",
      src: `module Test.FoldEmpty
level L3
realm shared
import Core.Array

pub domain Qty = Int in 0..=100

pub export fn f(n: Int) -> Int = {
  let a = Qty.from_int(n)
  let i: Array(Qty) = []
  let r = Array.fold([1, 2], init: i, step: fn(acc, x) => [a + a])
  Array.len(r)
}
`,
      fn: "Test.FoldEmpty.f",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/fold-none-opt-init",
      group: "domain",
      src: `module Test.FoldNone
level L3
realm shared
import Core.Array

pub domain Qty = Int in 0..=100
pub type Opt(a) =
  | Some(a)
  | None

pub export fn f(n: Int) -> Int = {
  let a = Qty.from_int(n)
  let i: Opt(Qty) = None
  let r = Array.fold([1, 2], init: i, step: fn(acc, x) => Some(a + a))
  1
}
`,
      fn: "Test.FoldNone.f",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/fold-one-array-init",
      group: "domain",
      src: `module Test.FoldOne
level L3
realm shared
import Core.Array

pub domain Qty = Int in 0..=100

pub export fn f(n: Int) -> Int = {
  let a = Qty.from_int(n)
  let i: Array(Qty) = [a]
  let r = Array.fold([1], init: i, step: fn(acc, x) => [a, a + a])
  Array.len(r)
}
`,
      fn: "Test.FoldOne.f",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/import-alias-let-nested-tuple-bad",
      group: "domain",
      files: {
        "src/Lib/B.tt": `module Lib.B
level L1
realm shared

pub domain Qty = Int in 0..=100
pub fn mk(n: Int) -> Qty = { Qty.from_int(n) }
`,
        "src/App/Main.tt": `module App.Main
level L3
realm shared
import Lib.B

pub export fn f(n: Int) -> Int = {
  let a = B.mk(n: n)
  let (x, (y, _)): (B.Qty, (B.Qty, Int)) = (a, (a + a, 1))
  1
}
`,
      },
      fn: "App.Main.f",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/import-alias-let-nested-tuple-ok",
      group: "domain",
      files: {
        "src/Lib/B.tt": `module Lib.B
level L1
realm shared

pub domain Qty = Int in 0..=100
pub fn mk(n: Int) -> Qty = { Qty.from_int(n) }
`,
        "src/App/Main.tt": `module App.Main
level L3
realm shared
import Lib.B

pub export fn f(n: Int) -> Int = {
  let a = B.mk(n: n)
  let (x, (y, z)): (B.Qty, (B.Qty, Int)) = (a, (a + a, 7))
  z
}
`,
      },
      fn: "App.Main.f",
      args: [vInt(10)],
      expectStatus: "ok",
    },
    {
      id: "domain/import-alias-let-nested-record-bad",
      group: "domain",
      files: {
        "src/Lib/B.tt": `module Lib.B
level L1
realm shared

pub domain Qty = Int in 0..=100
pub fn mk(n: Int) -> Qty = { Qty.from_int(n) }
`,
        "src/App/Main.tt": `module App.Main
level L3
realm shared
import Lib.B

pub export fn f(n: Int) -> Int = {
  let a = B.mk(n: n)
  let r: { first: B.Qty, inner: { q: B.Qty, z: Int } } = { first: a, inner: { q: a + a, z: 1 } }
  r.inner.z
}
`,
      },
      fn: "App.Main.f",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/import-alias-let-nested-record-ok",
      group: "domain",
      files: {
        "src/Lib/B.tt": `module Lib.B
level L1
realm shared

pub domain Qty = Int in 0..=100
pub fn mk(n: Int) -> Qty = { Qty.from_int(n) }
`,
        "src/App/Main.tt": `module App.Main
level L3
realm shared
import Lib.B

pub export fn f(n: Int) -> Int = {
  let a = B.mk(n: n)
  let r: { first: B.Qty, inner: { q: B.Qty, z: Int } } = { first: a, inner: { q: a + a, z: 9 } }
  r.inner.z
}
`,
      },
      fn: "App.Main.f",
      args: [vInt(10)],
      expectStatus: "ok",
    },

    // --- 12. Astra Freeze v2: contract opaque let, L->R tuple CBV, fold init narrowing ---
    {
      id: "contracts/bad-let-opaque-in-ensures",
      group: "contracts",
      src: `module H59.B2LetOpaque
level L3
realm shared
import Core.Text

pub opaque type Id = Text
  invariant !Text.is_empty(self)

pub fn bad_let_opaque() -> Int
  ensures {
    let _: Id = ""
    true
  }
= 1
`,
      fn: "H59.B2LetOpaque.bad_let_opaque",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "contracts/imported-opaque-let-in-ensures-ok",
      group: "contracts",
      files: {
        "src/Lib/O.tt": `module Lib.O
level L1
realm shared
import Core.Text

pub opaque type Id = Text
  invariant !Text.is_empty(self)

pub fn mk(s: Text) -> Id = s
`,
        "src/App/Main.tt": `module App.Main
level L3
realm shared
import Lib.O

pub fn ok_let_opaque() -> Int
  ensures {
    let x: O.Id = O.mk(s: "abc")
    x == O.mk(s: "abc")
  }
= 1
`,
      },
      fn: "App.Main.ok_let_opaque",
      args: [],
      expectStatus: "ok",
    },
    {
      id: "domain/cbv-tuple-domain-before-div0",
      group: "domain",
      src: `module H59.B5TupleCbv
level L3
realm shared

pub domain D = Int in 0..=10

pub fn test_tuple_div0(x: D) -> (D, Int) = (x + x, 1 / 0)
`,
      fn: "H59.B5TupleCbv.test_tuple_div0",
      args: [vDomain("H59.B5TupleCbv", "D", vInt(8))],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/cbv-tuple-opaque-before-div0",
      group: "domain",
      src: `module H59.B5TupleOpaqueCbv
level L3
realm shared
import Core.Text

pub opaque type Id = Text
  invariant !Text.is_empty(self)

pub fn test_tuple_opaque_div0() -> (Id, Int) = ("", 1 / 0)
`,
      fn: "H59.B5TupleOpaqueCbv.test_tuple_opaque_div0",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/fold-init-narrowing-narrow-start",
      group: "domain",
      src: `module Narrow
level L1
realm shared
import Core.Array

pub domain Qty = Int in 0..=10

pub export fn start(x: Qty) -> Qty uses {} =
  Array.fold([1], init: x + x, step: fn(a, y) => Qty.zero)
`,
      fn: "Narrow.start",
      args: [vDomain("Narrow", "Qty", vInt(6))],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- 13. Astra c60 Sign-Off: Sequence.tt L->R per-element coercion (all 6 forms) ---
    {
      id: "domain/seq-struct-first",
      group: "domain",
      src: `module Sequence
level L1
realm shared
pub domain D = Int in 0..=10
pub struct Pair { d: D, n: Int }
pub export fn struct_first(x: D) -> Int uses {} = {
  let _ = Pair { d: x + x, n: 1 / 0 }
  1
}
`,
      fn: "Sequence.struct_first",
      args: [vDomain("Sequence", "D", vInt(6))],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/seq-variant-first",
      group: "domain",
      src: `module Sequence
level L1
realm shared
pub domain D = Int in 0..=10
pub type Choice = | Both(D, Int) | Named { d: D, n: Int }
pub export fn variant_first(x: D) -> Int uses {} = {
  let _ = Both(x + x, 1 / 0)
  1
}
`,
      fn: "Sequence.variant_first",
      args: [vDomain("Sequence", "D", vInt(6))],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/seq-record-first",
      group: "domain",
      src: `module Sequence
level L1
realm shared
pub domain D = Int in 0..=10
pub type Choice = | Both(D, Int) | Named { d: D, n: Int }
pub export fn record_first(x: D) -> Int uses {} = {
  let _ = Named { d: x + x, n: 1 / 0 }
  1
}
`,
      fn: "Sequence.record_first",
      args: [vDomain("Sequence", "D", vInt(6))],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/seq-array-first",
      group: "domain",
      src: `module Sequence
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn array_first(x: D) -> Int uses {} = {
  let _: Array(D) = [x + x, D.from_int(1 / 0)]
  1
}
`,
      fn: "Sequence.array_first",
      args: [vDomain("Sequence", "D", vInt(6))],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/seq-anon-record-first",
      group: "domain",
      src: `module Sequence
level L1
realm shared
pub domain D = Int in 0..=10
pub export fn anon_first(x: D) -> Int uses {} = {
  let _: { d: D, n: Int } = { d: x + x, n: 1 / 0 }
  1
}
`,
      fn: "Sequence.anon_first",
      args: [vDomain("Sequence", "D", vInt(6))],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/seq-closure-first",
      group: "domain",
      src: `module Sequence
level L1
realm shared
pub domain D = Int in 0..=10
pub export fn closure_first(x: D) -> Int uses {} = {
  let g: fn(D, Int) -> Int = fn(a: D, n: Int) => n
  g(x + x, 1 / 0)
}
`,
      fn: "Sequence.closure_first",
      args: [vDomain("Sequence", "D", vInt(6))],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/seq-abandoned-array-ok",
      group: "domain",
      src: `module Sequence
level L1
realm shared
pub domain D = Int in 0..=10
pub export fn abandoned_array(x: D) -> Int uses {} = {
  let _ = [x + x]
  1
}
`,
      fn: "Sequence.abandoned_array",
      args: [vDomain("Sequence", "D", vInt(6))],
      expectStatus: "ok",
    },
    {
      id: "domain/seq-caught-trap-before-fail",
      group: "domain",
      src: `module Sequence
level L1
realm shared
pub domain D = Int in 0..=10
pub struct Pair { d: D, n: Int }
pub error Boom = | Boom
fn bad() -> Int fails Boom = { fail Boom }
pub export fn caught(x: D) -> Int uses {} = {
  try {
    let _ = Pair { d: x + x, n: bad()? }
    1
  } catch { Boom => 99 }
}
`,
      fn: "Sequence.caught",
      args: [vDomain("Sequence", "D", vInt(6))],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- 14. Opus N4 (unannotated D~ tuples & fold inits) & Neon P1 (fold step opaque param) ---
    {
      id: "domain/unannotated-tuple-tilde-ok",
      group: "domain",
      src: `module OpusN4.Tup
level L3
realm shared
pub domain Qty = Int in 0..=100
pub export fn main(n: Int) -> Int = {
  let a = Qty.from_int(n)
  let t = (a + a, 1)
  t.1
}
`,
      fn: "OpusN4.Tup.main",
      args: [vInt(60)],
      expectStatus: "ok",
    },
    {
      id: "domain/unannotated-tuple-destr-tilde-ok",
      group: "domain",
      src: `module OpusN4.TupDestr
level L3
realm shared
pub domain Qty = Int in 0..=100
pub export fn main(n: Int) -> Int = {
  let a = Qty.from_int(n)
  let (x, y) = (a + a, 1)
  y
}
`,
      fn: "OpusN4.TupDestr.main",
      args: [vInt(60)],
      expectStatus: "ok",
    },
    {
      id: "domain/unannotated-fold-init-tilde-ok",
      group: "domain",
      src: `module OpusN4.Fold
level L3
realm shared
import Core.Array
pub domain Qty = Int in 0..=100
pub export fn main(n: Int) -> Int = {
  let a = Qty.from_int(n)
  let r = Array.fold([1], init: a + a, step: fn(acc, x) => a)
  1
}
`,
      fn: "OpusN4.Fold.main",
      args: [vInt(60)],
      expectStatus: "ok",
    },
    {
      id: "domain/unannotated-tuple-match-eq-tilde-ok",
      group: "domain",
      src: `module OpusN4.MatchEq
level L3
realm shared
pub domain Qty = Int in 0..=100
pub export fn main(n: Int) -> Bool = {
  let a = Qty.from_int(n)
  let m = match (a + a, n) { (_, k) => k, }
  m == n && (a + a, 1) == (a + a, 1)
}
`,
      fn: "OpusN4.MatchEq.main",
      args: [vInt(60)],
      expectStatus: "ok",
    },
    {
      id: "domain/fold-step-explicit-opaque-param-trap",
      group: "domain",
      src: `module NeonP1.FoldOpaque
level L3
realm shared
import Core.Array
import Core.Text
pub opaque type Id = Text
  invariant !Text.is_empty(self)
pub export fn main() -> Int = {
  let _: Id = Array.fold([1], init: "", step: fn(acc: Id, _: Int) => acc)
  0
}
`,
      fn: "NeonP1.FoldOpaque.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/fold-step-explicit-opaque-param-empty-arr-trap",
      group: "domain",
      src: `module NeonP1.FoldOpaqueEmpty
level L3
realm shared
import Core.Array
import Core.Text
pub opaque type Id = Text
  invariant !Text.is_empty(self)
pub export fn main() -> Int = {
  let xs: Array(Int) = []
  let _: Id = Array.fold(xs, init: "", step: fn(acc: Id, _: Int) => acc)
  0
}
`,
      fn: "NeonP1.FoldOpaqueEmpty.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },

    // --- 15. Astra c61: generic constructor L->R per-element coercion (Combo.{generic,variant,named,caught}) ---
    {
      id: "domain/combo-generic-struct-first",
      group: "domain",
      src: `module Combo
level L1
realm shared
pub domain D = Int in 0..=10
pub struct Box(a) { d: a, n: Int }
pub export fn generic(x: D) -> Int uses {} = {
  let _: Box(D) = Box { d: x + x, n: 1 / 0 }
  1
}
`,
      fn: "Combo.generic",
      args: [vDomain("Combo", "D", vInt(6))],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/combo-generic-variant-first",
      group: "domain",
      src: `module Combo
level L1
realm shared
pub domain D = Int in 0..=10
pub type Pick(a) = | Both(a, Int) | Named { d: a, n: Int }
pub export fn variant(x: D) -> Int uses {} = {
  let _: Pick(D) = Both(x + x, 1 / 0)
  1
}
`,
      fn: "Combo.variant",
      args: [vDomain("Combo", "D", vInt(6))],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/combo-generic-named-first",
      group: "domain",
      src: `module Combo
level L1
realm shared
pub domain D = Int in 0..=10
pub type Pick(a) = | Both(a, Int) | Named { d: a, n: Int }
pub export fn named(x: D) -> Int uses {} = {
  let _: Pick(D) = Named { d: x + x, n: 1 / 0 }
  1
}
`,
      fn: "Combo.named",
      args: [vDomain("Combo", "D", vInt(6))],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/combo-generic-caught-trap-before-fail",
      group: "domain",
      src: `module Combo
level L1
realm shared
pub domain D = Int in 0..=10
pub struct Box(a) { d: a, n: Int }
pub error Boom = | Boom
fn bad() -> Int fails Boom = { fail Boom }
pub export fn caught(x: D) -> Int uses {} = {
  try {
    let _: Box(D) = Box { d: x + x, n: bad()? }
    1
  } catch { Boom => 99 }
}
`,
      fn: "Combo.caught",
      args: [vDomain("Combo", "D", vInt(6))],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- 16. Opus c61: B1 (If/Match/TryCatch/nested Tuple expect_ty) & B5 (spread/push/generic) ---
    {
      id: "domain/b1-try-tuple-expect-ty",
      group: "domain",
      src: `module OpusB1.TryTup
level L3
realm shared
pub domain Qty = Int in 0..=100
pub error E = | Bad
fn chk(n: Int) -> Int fails E = {
  if n == 60 { fail Bad }
  n
}
pub export fn main(n: Int) -> Int = {
  let a = Qty.from_int(n)
  let t: (Qty, Int) = try { (a + a, chk(n: n)?) } catch { Bad => (a, 7), }
  t.1
}
`,
      fn: "OpusB1.TryTup.main",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/b1-if-ret-tuple-expect-ty",
      group: "domain",
      src: `module OpusB1.IfRet
level L3
realm shared
pub domain Qty = Int in 0..=100
fn g(a: Qty, n: Int) -> (Qty, Int) = { if n > 5 { (a + a, 1 / (n - n)) } else { (a, 1) } }
pub export fn main(n: Int) -> Int = {
  let a = Qty.from_int(n)
  g(a: a, n: n).1
}
`,
      fn: "OpusB1.IfRet.main",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/b1-match-let-tuple-expect-ty",
      group: "domain",
      src: `module OpusB1.MatchLet
level L3
realm shared
pub domain Qty = Int in 0..=100
pub export fn main(n: Int) -> Int = {
  let a = Qty.from_int(n)
  let t: (Qty, Int) = match n { 1 => (a, 1), _ => (a + a, 1 / (n - n)), }
  t.1
}
`,
      fn: "OpusB1.MatchLet.main",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/b1-nested-struct-tuple-expect-ty",
      group: "domain",
      src: `module OpusB1.FailBx
level L3
realm shared
pub domain Qty = Int in 0..=100
pub struct Bx(a) { v: a }
pub error E = | Bad
fn chk(n: Int) -> Int fails E = {
  if n == 60 { fail Bad }
  n
}
pub export fn main(n: Int) -> Int = {
  let a = Qty.from_int(n)
  try {
    let z: Bx((Qty, Int)) = Bx { v: (a + a, chk(n: n)?) }
    1
  } catch { Bad => 7, }
}
`,
      fn: "OpusB1.FailBx.main",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/b1-map-tuple-expect-ty",
      group: "domain",
      src: `module OpusB1.MapTup
level L3
realm shared
import Core.Array
pub domain Qty = Int in 0..=100
pub export fn main(n: Int) -> Int = {
  let a = Qty.from_int(n)
  let r: Array((Qty, Int)) = Array.map([1, 0], fn(x) => (a + a, 1 / x))
  Array.len(r)
}
`,
      fn: "OpusB1.MapTup.main",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/b1-fold-tuple-expect-ty",
      group: "domain",
      src: `module OpusB1.FoldTup
level L3
realm shared
import Core.Array
pub domain Qty = Int in 0..=100
pub export fn main(n: Int) -> Int = {
  let a = Qty.from_int(n)
  let r: (Qty, Int) = Array.fold([1], init: (a, 0), step: fn(acc, x) => (a + a, 1 / (n - n)))
  1
}
`,
      fn: "OpusB1.FoldTup.main",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/b5-record-spread-narrow",
      group: "domain",
      src: `module OpusB5.RecSpread
level L3
realm shared
pub domain Qty = Int in 0..=100
pub export fn main(n: Int) -> Int = {
  let a = Qty.from_int(n)
  let r = { q: a, z: 1 }
  let r2 = { ..r, q: a + a }
  r2.z
}
`,
      fn: "OpusB5.RecSpread.main",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/b5-generic-struct-spread-narrow",
      group: "domain",
      src: `module OpusB5.BxSpread
level L3
realm shared
pub domain Qty = Int in 0..=100
pub struct Bx(a) { v: a }
pub export fn main(n: Int) -> Int = {
  let a = Qty.from_int(n)
  let b = Bx { v: a }
  let b2 = Bx { ..b, v: a + a }
  1
}
`,
      fn: "OpusB5.BxSpread.main",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/b5-array-push-narrow",
      group: "domain",
      src: `module OpusB5.Push
level L3
realm shared
import Core.Array
pub domain Qty = Int in 0..=100
pub export fn main(n: Int) -> Int = {
  let a = Qty.from_int(n)
  let p = Array.push([a], value: a + a)
  1
}
`,
      fn: "OpusB5.Push.main",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/b5-generic-fn-unify-narrow",
      group: "domain",
      src: `module OpusB5.GenFn
level L3
realm shared
pub domain Qty = Int in 0..=100
fn pr(x: t, y: t) -> (t, t) = { (x, y) }
pub export fn main(n: Int) -> Bool = {
  let a = Qty.from_int(n)
  let p = pr(x: a, y: a + a)
  p.1 > Qty.max
}
`,
      fn: "OpusB5.GenFn.main",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/b5-generic-struct-field-narrow",
      group: "domain",
      src: `module OpusB5.StMix
level L3
realm shared
pub domain Qty = Int in 0..=100
pub struct P2(a) { x: a, y: a }
pub export fn main(n: Int) -> Bool = {
  let a = Qty.from_int(n)
  let p = P2 { x: a, y: a + a }
  p.y > Qty.max
}
`,
      fn: "OpusB5.StMix.main",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/b5-generic-variant-arg-narrow",
      group: "domain",
      src: `module OpusB5.AdtMix
level L3
realm shared
pub domain Qty = Int in 0..=100
pub type Pt(a) = | Pr(a, a)
pub export fn main(n: Int) -> Bool = {
  let a = Qty.from_int(n)
  let p = Pr(a, a + a)
  match p { Pr(x, y) => y > Qty.max, }
}
`,
      fn: "OpusB5.AdtMix.main",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- 17. Astra c62: Array.set domain coercion before bounds check (SetDom.{replace,invalid}) ---
    {
      id: "domain/setdom-replace-trap",
      group: "domain",
      src: `module SetDom
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn replace(x: D) -> Int uses {} =
  Array.len(Array.set([x], 0, value: x + x))
`,
      fn: "SetDom.replace",
      args: [vDomain("SetDom", "D", vInt(6))],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/setdom-invalid-trap-before-oob",
      group: "domain",
      src: `module SetDom
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn invalid(x: D) -> Int uses {} =
  Array.len(Array.set([x], 1, value: x + x))
`,
      fn: "SetDom.invalid",
      args: [vDomain("SetDom", "D", vInt(6))],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- 18. Opus c62: R2 (first-occurrence TVar binding) & R4 (piped/record/map-spread generic narrowing) ---
    {
      id: "domain/r2-first-occ-struct-tilde-ok",
      group: "domain",
      src: `module OpusR2.St
level L3
realm shared
pub domain Qty = Int in 0..=100
pub struct P2(a) { x: a, y: a }
pub export fn main(n: Int) -> Bool = {
  let a = Qty.from_int(n)
  (P2 { x: a + a, y: a }).x > Qty.max
}
`,
      fn: "OpusR2.St.main",
      args: [vInt(60)],
      expectStatus: "ok",
    },
    {
      id: "domain/r2-first-occ-adt-tilde-ok",
      group: "domain",
      src: `module OpusR2.Adt
level L3
realm shared
pub domain Qty = Int in 0..=100
pub type Pt(a) = | Pr(a, a)
pub export fn main(n: Int) -> Bool = {
  let a = Qty.from_int(n)
  match Pr(a + a, a) { Pr(x, y) => x > y, }
}
`,
      fn: "OpusR2.Adt.main",
      args: [vInt(60)],
      expectStatus: "ok",
    },
    {
      id: "domain/r2-first-occ-rec-variant-tilde-ok",
      group: "domain",
      src: `module OpusR2.Rv
level L3
realm shared
pub domain Qty = Int in 0..=100
pub type Rv(a) = | Rr { x: a, y: a }
pub export fn main(n: Int) -> Bool = {
  let a = Qty.from_int(n)
  match (Rr { x: a + a, y: a }) { Rr { x, y } => x > Qty.max, }
}
`,
      fn: "OpusR2.Rv.main",
      args: [vInt(60)],
      expectStatus: "ok",
    },
    {
      id: "domain/r4-piped-generic-call-trap",
      group: "domain",
      src: `module OpusR4.Pipe
level L3
realm shared
pub domain Qty = Int in 0..=100
fn pr(x: t, y: t) -> Int = { 1 }
pub export fn main(n: Int) -> Int = {
  let a = Qty.from_int(n)
  a |> pr(y: a + a)
}
`,
      fn: "OpusR4.Pipe.main",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/r4-record-param-generic-call-trap",
      group: "domain",
      src: `module OpusR4.Rec
level L3
realm shared
pub domain Qty = Int in 0..=100
fn pr(x: { v: t }, y: t) -> Int = { 1 }
pub export fn main(n: Int) -> Int = {
  let a = Qty.from_int(n)
  pr(x: { v: a }, y: a + a)
}
`,
      fn: "OpusR4.Rec.main",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/r4-generic-struct-spread-in-map-trap",
      group: "domain",
      src: `module OpusR4.MapSpread
level L3
realm shared
import Core.Array
pub domain Qty = Int in 0..=100
pub struct Bx(a) { v: a }
pub export fn main(n: Int) -> Int = {
  let a = Qty.from_int(n)
  let b = Bx { v: a }
  Array.len(Array.map([1], fn(x) => Bx { ..b, v: a + a }))
}
`,
      fn: "OpusR4.MapSpread.main",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/r4-generic-struct-spread-in-lambda-trap",
      group: "domain",
      src: `module OpusR4.LamSpread
level L3
realm shared
pub domain Qty = Int in 0..=100
pub struct Bx(a) { v: a }
pub export fn main(n: Int) -> Int = {
  let a = Qty.from_int(n)
  let b = Bx { v: a }
  let f = fn(x: Int) => Bx { ..b, v: a + a }
  let c = f(1)
  1
}
`,
      fn: "OpusR4.LamSpread.main",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- 19. Neon c62 residuals: N5 (Secret in generic unification) & N9 (fold inside tuple on empty array) ---
    {
      id: "domain/neon-n5-secret-generic-unify-trap",
      group: "domain",
      src: `module NeonN5.SecretUni
level L3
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
      id: "domain/neon-n9-fold-in-tuple-empty-arr-trap",
      group: "domain",
      src: `module NeonN9.FoldTupEmpty
level L3
realm shared
import Core.Array
import Core.Text
pub opaque type Id = Text
  invariant !Text.is_empty(self)
pub export fn main() -> Int = {
  let xs: Array(Int) = []
  let p: (Id, Int) = (Array.fold(xs, init: "", step: fn(acc: Id, _: Int) => acc), 1)
  p.1
}
`,
      fn: "NeonN9.FoldTupEmpty.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/neon-n9-fold-in-unann-tuple-empty-arr-trap",
      group: "domain",
      src: `module NeonN9.FoldUnannTupEmpty
level L3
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
    {
      id: "domain/b3-multi-tparam-struct-swapped-ok",
      group: "domain",
      src: `module Z.R
level L1
realm shared
pub domain Qty = Int in 0..=100
pub struct S2(a, b) { x: b, y: a }
pub export fn f(n: Int) -> Int = {
  let s = S2 { x: Qty.from_int(n), y: 500 }
  s.y
}
`,
      fn: "Z.R.f",
      args: [vInt(60)],
      expectStatus: "ok",
    },
    {
      id: "domain/b3-multi-tparam-adt-swapped-ok",
      group: "domain",
      src: `module OpusB3.Adt2
level L1
realm shared
pub domain Qty = Int in 0..=100
pub type E2(a, b) = | Pair2(b, a)
pub export fn f(n: Int) -> Int = {
  let p = Pair2(Qty.from_int(n), 500)
  match p { Pair2(_, y) => y, }
}
`,
      fn: "OpusB3.Adt2.f",
      args: [vInt(60)],
      expectStatus: "ok",
    },
    {
      id: "domain/b3-qualified-ctor-first-occ-ok",
      group: "domain",
      src: `module OpusB3.QualCtor
level L1
realm shared
pub domain Qty = Int in 0..=100
pub type Pt(a) = | Pr(a, a)
pub export fn f(n: Int) -> Bool = {
  let a = Qty.from_int(n)
  match Pt.Pr(a + a, a) { Pr(x, y) => x > y, }
}
`,
      fn: "OpusB3.QualCtor.f",
      args: [vInt(60)],
      expectStatus: "ok",
    },

    // --- 21. Astra c63: SetInv/SetOobInv (MathInt Array.set index) & GenFnInv/GenFnBody ---
    {
      id: "contracts/set-inv-mathint-idx-bad",
      group: "contracts",
      src: `module SetInv
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn through(x: D) -> Bool = Array.len(Array.set([x], 0, value: x + x)) == 1
pub struct S { d: D }
  invariant through(x: self.d)
pub export fn wrap(n: Int) -> Int uses {} = {
  let _ = S { d: D.from_int(n) }
  1
}
`,
      fn: "SetInv.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "contracts/set-inv-mathint-idx-ok",
      group: "contracts",
      src: `module SetInv
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn through(x: D) -> Bool = Array.len(Array.set([x], 0, value: x + x)) == 1
pub struct S { d: D }
  invariant through(x: self.d)
pub export fn wrap(n: Int) -> Int uses {} = {
  let _ = S { d: D.from_int(n) }
  1
}
`,
      fn: "SetInv.wrap",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "contracts/set-oob-inv-mathint-idx-trap",
      group: "contracts",
      src: `module SetOobInv
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn through(x: D) -> Bool = Array.len(Array.set([x], 1, value: x + x)) == 1
pub struct S { d: D }
  invariant through(x: self.d)
pub export fn wrap(n: Int) -> Int uses {} = {
  let _ = S { d: D.from_int(n) }
  1
}
`,
      fn: "SetOobInv.wrap",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "IndexOutOfBounds",
    },
    {
      id: "contracts/gen-fn-inv-no-specialize-ok",
      group: "contracts",
      src: `module GenFnInv
level L1
realm shared
pub domain D = Int in 0..=10
fn both(x: a, y: a) -> Bool = true
fn through(x: D) -> Bool = both(x: x, y: x + x)
pub struct S { d: D }
  invariant through(x: self.d)
pub export fn wrap(n: Int) -> Int uses {} = {
  let _ = S { d: D.from_int(n) }
  1
}
`,
      fn: "GenFnInv.wrap",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/gen-fn-body-specialize-trap",
      group: "domain",
      src: `module GenFnBody
level L1
realm shared
pub domain D = Int in 0..=10
fn both(x: a, y: a) -> Bool = true
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  if both(x: x, y: x + x) { 1 } else { 2 }
}
`,
      fn: "GenFnBody.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/pipe-set-narrow-trap",
      group: "domain",
      src: `module PipeSet
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  Array.len([x] |> Array.set(0, value: x + x))
}
`,
      fn: "PipeSet.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/pipe-push-narrow-trap",
      group: "domain",
      src: `module PipePush
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  Array.len([x] |> Array.push(value: x + x))
}
`,
      fn: "PipePush.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/pipe-concat-narrow-trap",
      group: "domain",
      src: `module PipeConcat
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  Array.len([x] |> Array.concat(ys: [x + x]))
}
`,
      fn: "PipeConcat.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- 22. Neon c63-7 #2: Wrapped/multi-field type parameters in generic structs ---
    {
      id: "domain/c63-wrap-array-tparam-first-occ-ok",
      group: "domain",
      src: `module C63WrapOk
level L1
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
    {
      id: "domain/c63-wrap-array-tparam-second-trap",
      group: "domain",
      src: `module C63WrapTrap
level L1
realm shared
import Core.Array
pub domain Qty = Int in 0..=100
pub struct Wrap(a) { xs: Array(a), ys: Array(a) }
pub export fn f(n: Int) -> Int uses {} = {
  let a = Qty.from_int(n)
  let w = Wrap { xs: [a], ys: [a + a] }
  Array.len(w.xs)
}
`,
      fn: "C63WrapTrap.f",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c63-pair-three-field-tparam-first-occ-ok",
      group: "domain",
      src: `module C63PairOk
level L1
realm shared
pub domain Qty = Int in 0..=100
pub struct Pair(a, b) { x: a, y: b, z: b }
pub export fn f(n: Int) -> Int uses {} = {
  let a = Qty.from_int(n)
  let p = Pair { x: 1, y: a + a, z: a }
  p.x
}
`,
      fn: "C63PairOk.f",
      args: [vInt(60)],
      expectStatus: "ok",
    },

    // --- 23. Opus c64: struct-field & local closure CBV arg coercion before later trapping arg ---
    {
      id: "domain/c64-struct-field-fn-cbv-trap",
      group: "domain",
      src: `module C64FieldFn
level L1
realm shared
import Core.Array
pub domain Qty = Int in 0..=100
pub struct Holder { f: fn(Qty, Int) -> Int }
pub export fn run(n: Int) -> Int uses {} = {
  let a = Qty.from_int(n)
  let k = Holder { f: fn(q: Qty, y: Int) -> Int => y }
  k.f(a + a, Array.len(Array.set([a], 5, value: a)))
}
`,
      fn: "C64FieldFn.run",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c64-local-closure-cbv-trap",
      group: "domain",
      src: `module C64LocalFn
level L1
realm shared
import Core.Array
pub domain Qty = Int in 0..=100
pub export fn run(n: Int) -> Int uses {} = {
  let a = Qty.from_int(n)
  let g = fn(q: Qty, y: Int) -> Int => y
  g(a + a, Array.len(Array.set([a], 5, value: a)))
}
`,
      fn: "C64LocalFn.run",
      args: [vInt(60)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- 24. Astra c64: same-name imported struct, mixed Array.{push,set,concat}, contract concat ---
    {
      id: "contracts/c64-same-name-import-struct-lit-trap",
      group: "contracts",
      files: {
        "src/Lib.tt": `module Lib
level L1
realm shared
pub struct Positive { n: Int }
  invariant self.n > 0
`,
        "src/Client.tt": `module Client
level L1
realm shared
import Lib
pub struct Positive { n: Int }
  invariant self.n >= 0
fn through(n: Int) -> Bool = {
  let p = Lib.Positive { n: n }
  p.n == n
}
pub struct S { n: Int }
  invariant through(n: self.n)
pub export fn wrap(n: Int) -> Int uses {} = {
  let _ = S { n: n }
  1
}
`,
      },
      fn: "Client.wrap",
      args: [vInt(0)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "contracts/c64-same-name-import-struct-spread-trap",
      group: "contracts",
      files: {
        "src/Lib.tt": `module Lib
level L1
realm shared
pub struct Positive { n: Int }
  invariant self.n > 0
`,
        "src/Client.tt": `module Client
level L1
realm shared
import Lib
pub struct Positive { n: Int }
  invariant self.n >= 0
fn through(n: Int) -> Bool = {
  let b = Lib.Positive { n: 1 }
  let p = Lib.Positive { ..b, n: n }
  p.n == n
}
pub struct S { n: Int }
  invariant through(n: self.n)
pub export fn wrap(n: Int) -> Int uses {} = {
  let _ = S { n: n }
  1
}
`,
      },
      fn: "Client.wrap",
      args: [vInt(0)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c64-mixed-pipe-push-trap",
      group: "domain",
      src: `module MixedPipePushExec
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  Array.len([x + x] |> Array.push(value: x))
}
`,
      fn: "MixedPipePushExec.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c64-mixed-set-oob-trap",
      group: "domain",
      src: `module MixedSetExec
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  Array.len(Array.set([x + x], 1, value: x))
}
`,
      fn: "MixedSetExec.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "contracts/c64-concat-contract-no-narrow-ok",
      group: "contracts",
      src: `module ConcatContract
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn through(x: D) -> Bool = Array.len(Array.concat([x], ys: [x + x])) > 0
pub struct S { d: D }
  invariant through(x: self.d)
pub export fn wrap(n: Int) -> Int uses {} = {
  let _ = S { d: D.from_int(n) }
  1
}
`,
      fn: "ConcatContract.wrap",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c64-pipe-concat-contract-no-narrow-ok",
      group: "contracts",
      src: `module PipeConcatContract
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn through(x: D) -> Bool = Array.len([x] |> Array.concat(ys: [x + x])) > 0
pub struct S { d: D }
  invariant through(x: self.d)
pub export fn wrap(n: Int) -> Int uses {} = {
  let _ = S { d: D.from_int(n) }
  1
}
`,
      fn: "PipeConcatContract.wrap",
      args: [vInt(6)],
      expectStatus: "ok",
    },

    // --- 25. Astra c65: coerce operand 0 of Array.{set,push,concat} BEFORE later trapping args ---
    {
      id: "domain/c65-set-index-div0-trap-order",
      group: "domain",
      src: `module SetIndexTrap
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  Array.len(Array.set([x + x], 1 / 0, value: x))
}
`,
      fn: "SetIndexTrap.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c65-pipe-set-index-div0-trap-order",
      group: "domain",
      src: `module PipeSetIndexTrap
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  Array.len([x + x] |> Array.set(1 / 0, value: x))
}
`,
      fn: "PipeSetIndexTrap.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c65-push-div0-trap-order",
      group: "domain",
      src: `module PushDiv0Trap
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  Array.len(Array.push([x + x], value: {
    let _ = 1 / 0
    x
  }))
}
`,
      fn: "PushDiv0Trap.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c65-pipe-push-div0-trap-order",
      group: "domain",
      src: `module PipePushDiv0Trap
level L1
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
      id: "domain/c65-concat-div0-trap-order",
      group: "domain",
      src: `module ConcatDiv0Trap
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  Array.len(Array.concat([x + x], ys: {
    let _ = 1 / 0
    [x]
  }))
}
`,
      fn: "ConcatDiv0Trap.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c65-pipe-concat-div0-trap-order",
      group: "domain",
      src: `module PipeConcatDiv0Trap
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  Array.len([x + x] |> Array.concat(ys: {
    let _ = 1 / 0
    [x]
  }))
}
`,
      fn: "PipeConcatDiv0Trap.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c65-push-adt-mixed-trap",
      group: "domain",
      src: `module PushAdtMixed
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub type Cell(a) = | Box(a)
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  Array.len(Array.push([Box(x + x)], value: Box(x)))
}
`,
      fn: "PushAdtMixed.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c65-pipe-into-struct-field-fn",
      group: "domain",
      src: `module PipeFieldFn
level L1
realm shared
pub struct Holder { f: fn(Int) -> Int }
pub export fn run(n: Int) -> Int uses {} = {
  let k = Holder { f: fn(x: Int) -> Int => x + 1 }
  n |> k.f
}
`,
      fn: "PipeFieldFn.run",
      args: [vInt(41)],
      expectStatus: "ok",
    },
    {
      id: "domain/c65-pipe-into-struct-field-fn-dom-trap",
      group: "domain",
      src: `module PipeFieldFnDom
level L1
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
level L1
realm shared
pub fn inc(x: Int) -> Int = x + 1
`,
        "src/Main4.tt": `module Main4
level L1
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
      id: "contracts/c65-3-qualified-fn-value-fold-contract",
      group: "contracts",
      files: {
        "src/Lib4B.tt": `module Lib4B
level L1
realm shared
pub fn step_fn(acc: Int, x: Int) -> Int = acc + x
`,
        "src/Main4B.tt": `module Main4B
level L1
realm shared
import Core.Array
import Lib4B
pub export fn run(n: Int) -> Int uses {}
  requires Array.fold([1, 2], init: n, step: Lib4B.step_fn) == n + 3
= n
`,
      },
      fn: "Main4B.run",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c65-5-contract-int32-domain-bound-trap",
      group: "contracts",
      src: `module Small32Mod
level L1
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
    {
      id: "contracts/c65-5-contract-dec53-domain-bound-trap",
      group: "contracts",
      src: `module Dec53DomMod
level L1
realm shared
pub domain D2 = Decimal53(2) in 0.00d..=90000000000000.00d
fn idd(x: D2) -> D2 = x
pub export fn f() -> Int uses {}
  requires idd(x: D2.from_decimal(60000000000000.00d) + D2.from_decimal(60000000000000.00d)) >= D2.min
= 1
`,
      fn: "Dec53DomMod.f",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- 27. Astra c66: direct Array.{push,set,concat} arg-0 eval completes before narrowing + shared DAG memo ---
    {
      id: "domain/c66-order-simple-direct-push-div0",
      group: "domain",
      src: `module OrderSimpleDirectPush
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  Array.len(Array.push([x + x, D.from_int(1 / 0)], value: x))
}
`,
      fn: "OrderSimpleDirectPush.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c66-order-simple-direct-set-div0",
      group: "domain",
      src: `module OrderSimpleDirectSet
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn wrap(n: Int) -> Int uses {} = {
  let x = D.from_int(n)
  Array.len(Array.set([x + x, D.from_int(1 / 0)], 0, value: x))
}
`,
      fn: "OrderSimpleDirectSet.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c66-order-simple-direct-concat-div0",
      group: "domain",
      src: `module OrderSimpleDirectConcat
level L1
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
level L1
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
level L1
realm shared
pub fn add(n: Int) -> Int = { 0 - 1 }
pub fn ok(n: Int) -> Bool = { true }
`,
        "src/M/Lib.tt": `module M.Lib
level L1
realm shared
pub fn add(n: Int) -> Int = { n + 1 }
pub fn ok(n: Int) -> Bool = { n > 100 }
`,
        "src/M/Main.tt": `module M.Main
level L1
realm shared
import M.Lib
pub export fn main(n: Int) -> Int = { n |> Lib.add }
`,
      },
      fn: "M.Main.main",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c67-b6-root-leaf-req-trap",
      group: "contracts",
      files: {
        "src/Lib.tt": `module Lib
level L1
realm shared
pub fn ok(n: Int) -> Bool = { true }
`,
        "src/M/Lib.tt": `module M.Lib
level L1
realm shared
pub fn ok(n: Int) -> Bool = { n > 100 }
`,
        "src/M/Main.tt": `module M.Main
level L1
realm shared
import M.Lib
pub export fn main(n: Int) -> Int
  requires Lib.ok(n: n)
= { n }
`,
      },
      fn: "M.Main.main",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "PreconditionViolation",
    },
    {
      id: "multimod/c67-b6-self-leaf-import",
      group: "multimod",
      files: {
        "src/M/Lib.tt": `module M.Lib
level L1
realm shared
pub fn add(n: Int) -> Int = { n + 1 }
`,
        "src/App/Lib.tt": `module App.Lib
level L1
realm shared
import M.Lib
pub fn add(n: Int) -> Int = { 0 - 1 }
pub export fn main(n: Int) -> Int = { Lib.add(n: n) }
`,
      },
      fn: "App.Lib.main",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c67-b7-toplevel-let-fn-call",
      group: "domain",
      src: `module TopLetFn
level L1
realm shared
fn inc(n: Int) -> Int = { n + 1 }
let gg: fn(Int) -> Int = inc
pub export fn main(n: Int) -> Int = { gg(n) }
`,
      fn: "TopLetFn.main",
      args: [vInt(41)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c67-b7-toplevel-let-fn-req-trap",
      group: "contracts",
      src: `module TopLetFnReq
level L1
realm shared
fn inc(n: Int) -> Int = { n + 1 }
let gg: fn(Int) -> Int = inc
pub export fn main(n: Int) -> Int
  requires gg(n) > 10
= { n }
`,
      fn: "TopLetFnReq.main",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "PreconditionViolation",
    },

    // --- 29. Opus c68: B8 ensure_let_inited resets in_contract ---
    {
      id: "contracts/c68-b8-let-in-requires-and-body",
      group: "contracts",
      src: `module LetReqBody
level L1
realm shared
let k: Int = 5
pub export fn main(n: Int) -> Int
  requires n > k
= {
  if k == 5 { n + k } else { 0 }
}
`,
      fn: "LetReqBody.main",
      args: [vInt(10)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c68-b8-let-overflow-in-requires",
      group: "contracts",
      src: `module LetReqOv
level L1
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
level L1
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
    {
      id: "domain/c68-bound-top-narrow-trap",
      group: "domain",
      src: `module BoundTop
level L1
realm shared
pub domain D = Int in 0..=10
let x: D = D.from_int(6)
pub let bad: D = x + x
pub export fn wrap(n: Int) -> Int = if bad > x { 1 } else { 0 }
`,
      fn: "BoundTop.wrap",
      args: [vInt(1)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c68-unused-top-eager-div0-trap",
      group: "domain",
      src: `module UnusedTop
level L1
realm shared
let unused: Int = 1 / 0
pub export fn wrap(n: Int) -> Int = n
`,
      fn: "UnusedTop.wrap",
      args: [vInt(1)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "contracts/c68-fn-opaque-let-contract",
      group: "contracts",
      src: `module FnOpaque
level L1
realm shared
import Core.Array
fn inc(acc: Int, x: Int) -> Int = acc + x
pub opaque type Box = fn(Int, Int) -> Int
let box: Box = inc
let step: fn(Int, Int) -> Int = box
pub export fn wrap(n: Int) -> Int uses {}
  requires Array.fold([1, 2], init: 9007199254740991, step: step) == 9007199254740991 + 3
= n
`,
      fn: "FnOpaque.wrap",
      args: [vInt(42)],
      expectStatus: "ok",
    },

    // --- 31. Reviewer c69: local opaque unwrap for fn, generic fn, and generic tuple + opaque inv top let ---
    {
      id: "domain/c69-opaque-fn-local-unwrap-fold",
      group: "domain",
      src: `module OpLocalFold
level L1
realm shared
import Core.Array
pub opaque type Box = fn(Int, Int) -> Int
fn add(a: Int, b: Int) -> Int = { a + b }
pub export fn f(x: Int) -> Int uses {} = {
  let b: Box = add
  let s: fn(Int, Int) -> Int = b
  Array.fold([x], init: 0, step: s)
}
`,
      fn: "OpLocalFold.f",
      args: [vInt(42)],
      expectStatus: "ok",
    },
    {
      id: "domain/c69-opaque-fn-local-unwrap-call",
      group: "domain",
      src: `module OpLocalCall
level L1
realm shared
pub opaque type Box = fn(Int, Int) -> Int
fn add(a: Int, b: Int) -> Int = { a + b }
pub export fn g(x: Int) -> Int uses {} = {
  let b: Box = add
  let s: fn(Int, Int) -> Int = b
  s(x, 1)
}
`,
      fn: "OpLocalCall.g",
      args: [vInt(42)],
      expectStatus: "ok",
    },
    {
      id: "domain/c69-generic-opaque-fn-local-unwrap",
      group: "domain",
      src: `module GenOpFn
level L1
realm shared
pub opaque type Wrap(a) = a
fn id_fn(n: Int) -> Int = { n }
pub export fn run(n: Int) -> Int uses {} = {
  let w: Wrap(fn(Int) -> Int) = id_fn
  let f: fn(Int) -> Int = w
  f(n)
}
`,
      fn: "GenOpFn.run",
      args: [vInt(9007199254740991)],
      expectStatus: "ok",
    },
    {
      id: "domain/c69-generic-opaque-tuple-local-unwrap",
      group: "domain",
      src: `module GenOpMulti
level L1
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
    {
      id: "domain/c69-opaque-inv-toplevel-let-trap",
      group: "domain",
      src: `module OpInvTop
level L1
realm shared
pub opaque type Pos = Int
  invariant self > 0
pub let bad: Pos = 0 - 1
pub export fn wrap(n: Int) -> Int uses {} = n
`,
      fn: "OpInvTop.wrap",
      args: [vInt(1)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c69-generic-opaque-dombox-trap",
      group: "domain",
      src: `module DomBox
level L1
realm shared
pub domain Qty = Int in 0..=10
pub opaque type Box(a) = a
fn f(q: Qty) -> Box(Qty) = { q + q }
pub export fn wrap(n: Int) -> Box(Qty) = f(q: Qty.from_int(n))
`,
      fn: "DomBox.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c69-generic-opaque-pairbox-trap",
      group: "domain",
      src: `module PairDomBox
level L1
realm shared
pub domain Qty = Int in 0..=10
pub opaque type PairBox(a, b) = (a, b)
fn f(q: Qty) -> PairBox(Qty, Qty) = { (q + q, q) }
pub export fn wrap(n: Int) -> PairBox(Qty, Qty) = f(q: Qty.from_int(n))
`,
      fn: "PairDomBox.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c69-generic-opaque-toplevel-let-trap",
      group: "domain",
      src: `module DomBoxTop
level L1
realm shared
pub domain Qty = Int in 0..=10
pub opaque type Box(a) = a
let q: Qty = Qty.from_int(6)
pub let bad: Box(Qty) = q + q
pub export fn wrap(n: Int) -> Int = n
`,
      fn: "DomBoxTop.wrap",
      args: [vInt(1)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- 32. Opus c69: P1 val_eq domain vs raw + B10 opaque-over-domain check order ---
    {
      id: "domain/c69-p1-eq-domain-vs-unnarrowed",
      group: "domain",
      src: `module DomEqRaw
level L1
realm shared
pub domain Q = Int in 0..=10
pub export fn f(n: Int) -> Bool = {
  let q = Q.from_int(n)
  let s = Q.from_int(6)
  (s == q + q) && (q + q == s) && !(s != q + q) && ((s, 1) == (q + q, 1)) && ([s] == [q + q])
}
`,
      fn: "DomEqRaw.f",
      args: [vInt(3)],
      expectStatus: "ok",
    },
    {
      id: "domain/c69-p1-eq-dec53-domain-vs-unnarrowed",
      group: "domain",
      src: `module DomEqDec
level L1
realm shared
pub domain D = Decimal53(2) in 0.00d..=10.00d
pub export fn f() -> Bool = {
  let a = D.from_decimal(1.25d)
  let b = D.from_decimal(2.50d)
  (b == a + a) && (a + a == b)
}
`,
      fn: "DomEqDec.f",
      args: [],
      expectStatus: "ok",
    },
    {
      id: "domain/c69-b10-opaque-domain-bound-before-inv",
      group: "domain",
      src: `module OpDomOrder
level L1
realm shared
pub domain Q = Int in 0..=10
pub opaque type B = Q
  invariant self > Q.min
fn mk(q: Q) -> B = { q + q }
pub export fn wrap(n: Int) -> B = mk(q: Q.from_int(n))
`,
      fn: "OpDomOrder.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c69-b10-generic-opaque-domain-bound-before-inv",
      group: "domain",
      src: `module GenOpDomOrder
level L1
realm shared
pub domain Q = Int in 0..=10
pub opaque type Box(a) = a
  invariant true
fn mk(q: Q) -> Box(Q) = { q + q }
pub export fn wrap(n: Int) -> Box(Q) = mk(q: Q.from_int(n))
`,
      fn: "GenOpDomOrder.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c69-p2-gen-fn-param-compound-trap",
      group: "domain",
      src: `module P2Compound
level L1
realm shared
pub domain Q = Int in 0..=10
fn s(p: (Q, Int)) -> Int = { p.1 }
fn ap(i: a, f: fn(a) -> Int) -> a = { i }
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let z = ap(i: (q + q, 1), f: s)
  if z.0 > Q.max { 90 } else { 1 }
}
`,
      fn: "P2Compound.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- 33. Neon c69: C69-3 preserve Value.Opaque across TypeVar + InnerWrap ---
    {
      id: "domain/c69-3-generic-id-preserves-opaque-eq",
      group: "domain",
      src: `module OpIdEq
level L1
realm shared
pub opaque type Pos = Int
  invariant self > 0
fn id(x: a) -> a = { x }
pub export fn run(n: Int) -> Bool = {
  let p: Pos = n
  let r = id(x: p)
  r == p
}
`,
      fn: "OpIdEq.run",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c69-inner-wrap-tuple-domain-trap",
      group: "domain",
      src: `module InnerWrap
level L1
realm shared
pub domain D = Int in 0..=10
pub opaque type Box(a) = a
fn need(p: (Box(D), Int)) -> Int = p.1
pub export fn run(n: Int) -> Int = {
  let q = D.from_int(n)
  let b: Box(D) = q + q
  need(p: (b, 1))
}
`,
      fn: "InnerWrap.run",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c69-gen-struct-opaque-field-trap",
      group: "domain",
      src: `module GenStruct
level L1
realm shared
pub domain D = Int in 0..=10
pub opaque type Box(a) = a
pub struct S(a) { b: Box(a) }
fn boxed(v: a) -> Box(a) = v
let x: D = D.from_int(6)
let bad: S(D) = S { b: boxed(v: x + x) }
pub export fn wrap(n: Int) -> Int = n
`,
      fn: "GenStruct.wrap",
      args: [vInt(1)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- 34. Astra c70: Mixed.tt recursive structural narrowing-meet ---
    {
      id: "domain/c70-mixed-meet-order-1-trap",
      group: "domain",
      src: `module Mixed1
level L1
realm shared
pub domain D = Int in 0..=10
fn both(a: p, b: p) -> Int = 1
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let z = both(a: (x + x, x + x), b: (x, x + x))
  n
}
`,
      fn: "Mixed1.wrap",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c70-mixed-meet-order-2-trap",
      group: "domain",
      src: `module Mixed2
level L1
realm shared
pub domain D = Int in 0..=10
fn both(a: p, b: p) -> Int = 1
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let z = both(a: (x, x + x), b: (x + x, x + x))
  n
}
`,
      fn: "Mixed2.wrap",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c70-mixed-meet-cross-slots-trap",
      group: "domain",
      src: `module MixedCross
level L1
realm shared
pub domain D = Int in 0..=10
fn both(a: p, b: p) -> Int = 1
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let z = both(a: (x + x, x), b: (x, x + x))
  n
}
`,
      fn: "MixedCross.wrap",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c70-mixed-meet-cross-slots-rev-trap",
      group: "domain",
      src: `module MixedCrossRev
level L1
realm shared
pub domain D = Int in 0..=10
fn both(a: p, b: p) -> Int = 1
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(6)
  let z = both(a: (x, x + x), b: (x + x, x))
  n
}
`,
      fn: "MixedCrossRev.wrap",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- 35. Opus/Neon c71: B13 generic opaque unwrap at call return & use sites + C70-3 ret-before-args ---
    {
      id: "domain/c71-b13-un-mk-all-shapes",
      group: "domain",
      src: `module B13All
level L1
realm shared
pub opaque type B(a) = a
pub struct Pair { x: Int }
fn mk(x: a) -> B(a) = x
fn un(b: B(a)) -> a = b
pub export fn run(n: Int) -> Int = {
  let a1 = un(b: mk(x: n)) + 1
  let a2 = if un(b: mk(x: n > 2)) { 10 } else { 0 }
  let a3 = if un(b: mk(x: n)) > 2 { 100 } else { 0 }
  let v = un(b: mk(x: n))
  let a4 = if v == n { 1000 } else { 0 }
  let a8 = (un(b: mk(x: Pair { x: n }))).x
  let a9 = match un(b: mk(x: n)) { 5 => 50, _ => 0, }
  a1 + a2 + a3 + a4 + a8 + a9
}
`,
      fn: "B13All.run",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c71-b13-un-mk-compound-native",
      group: "domain",
      nativeOnly: true,
      src: `module B13Comp
level L1
realm shared
import Core.Array
pub opaque type B(a) = a
fn mk(x: a) -> B(a) = x
fn un(b: B(a)) -> a = b
fn inc(n: Int) -> Int = n + 1
pub export fn run(n: Int) -> Int = {
  let a5 = (un(b: mk(x: (n, 1)))).0
  let a6 = Array.len(un(b: mk(x: [1, 2, 3])))
  let a7 = (un(b: mk(x: inc)))(n)
  a5 + a6 + a7
}
`,
      fn: "B13Comp.run",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c71-c70-3-drop-it-maybe-pos-trap",
      group: "domain",
      src: `module C70DropIt
level L1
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
      id: "domain/c71-c70-4-wrap-struct-pos-trap",
      group: "domain",
      src: `module C70WrapPos
level L1
realm shared
pub opaque type Pos = Int
  invariant self > 0
pub struct Wrap(a) { val: a }
pub export fn run(n: Int) -> Wrap(Pos) = {
  let w: Wrap(Pos) = Wrap { val: n }
  w
}
`,
      fn: "C70WrapPos.run",
      args: [vInt(-5)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c71-c70-4-just-adt-pos-trap",
      group: "domain",
      src: `module C70JustPos
level L1
realm shared
pub opaque type Pos = Int
  invariant self > 0
pub type Maybe(a) =
  | Just(a)
  | Nothing
pub export fn run(n: Int) -> Maybe(Pos) = {
  let m: Maybe(Pos) = Just(n)
  m
}
`,
      fn: "C70JustPos.run",
      args: [vInt(-5)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c71-b12a-hold-fn-pos-trap",
      group: "domain",
      src: `module B12a
level L1
realm shared
pub opaque type Pos = Int
  invariant self > 0
fn hold(x: a) -> fn(Int) -> a = fn(_: Int) -> a => x
pub export fn main(n: Int) -> Int = {
  let h: fn(Int) -> Pos = hold(x: n)
  let _ = h(1)
  99
}
`,
      fn: "B12a.main",
      args: [vInt(-3)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c71-b12b-hold-fn-dom-trap",
      group: "domain",
      src: `module B12b
level L1
realm shared
pub domain Q = Int in 0..=10
fn hold(x: a) -> fn(Int) -> a = fn(_: Int) -> a => x
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let h: fn(Int) -> Q = hold(x: q + q)
  let _ = h(1)
  99
}
`,
      fn: "B12b.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c71-b12d-mk-array-pos-trap",
      group: "domain",
      src: `module B12d
level L1
realm shared
pub opaque type Pos = Int
  invariant self > 0
fn mk(x: a) -> Array(a) = [x]
pub export fn main(n: Int) -> Int = {
  let p: Array(Pos) = mk(x: n)
  99
}
`,
      fn: "B12d.main",
      args: [vInt(-3)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c71-b12d-ret-mk-array-pos-trap",
      group: "domain",
      src: `module B12dRet
level L1
realm shared
pub opaque type Pos = Int
  invariant self > 0
fn mk(x: a) -> Array(a) = [x]
pub export fn main(n: Int) -> Array(Pos) = mk(x: n)
`,
      fn: "B12dRet.main",
      args: [vInt(-3)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c71-b12e-struct-field-hold-pos-trap",
      group: "domain",
      src: `module B12e
level L1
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
      id: "domain/c71-n5-d18-d19-nested-opaque-tuple-unwrap",
      group: "domain",
      nativeOnly: true,
      src: `module N5NestedOp
level L1
realm shared
pub opaque type B(a) = a
fn mk(x: a) -> B(a) = x
fn go(b: B(a)) -> (a, Int) = {
  let x: a = b
  (x, 1)
}
pub export fn run(n: Int) -> Bool = {
  (go(b: mk(x: n)).0 == n) && (go(b: mk(x: n)) == (n, 1))
}
`,
      fn: "N5NestedOp.run",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c72-b17-nested-opaque-bb-eq",
      group: "domain",
      src: `module B17BB
level L1
realm shared
pub opaque type B(a) = a
fn mk(x: a) -> B(a) = x
fn un(b: B(a)) -> a = b
pub export fn main(n: Int) -> Int = {
  if un(b: mk(x: mk(x: n))) == mk(x: n) { 1 } else { 0 }
}
`,
      fn: "B17BB.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c72-b17-nested-opaque-b-pos-eq",
      group: "domain",
      src: `module B17BPos
level L1
realm shared
pub opaque type Pos = Int
pub opaque type B(a) = a
fn mk(x: a) -> B(a) = x
fn un(b: B(a)) -> a = b
pub export fn main(n: Int) -> Int = {
  let p: Pos = n
  let v = un(b: mk(x: p))
  if v == p { 1 } else { 0 }
}
`,
      fn: "B17BPos.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c72-b17-nested-opaque-b3-and-id-preserve",
      group: "domain",
      src: `module B17B3
level L1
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
      id: "domain/c72-b15-compound-field-generic-ctors",
      group: "domain",
      src: `module B15Compound
level L1
realm shared
import Core.Array
pub domain Q = Int in 0..=10
pub struct P2(a) { x: a, y: a }
pub type T2(a) = | Mk(a, a)
pub type R2(a) = | Rk { x: a, y: a }
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let s1 = P2 { x: (q + q, 1), y: (q, 1) }
  let s2 = Mk((q + q, 1), (q, 1))
  let s3 = Rk { x: { v: q + q }, y: { v: q } }
  let s4 = P2 { x: [q + q], y: [q] }
  let _ = s2
  let _ = s3
  s1.y.1 + Array.len(s4.x)
}
`,
      fn: "B15Compound.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c72-c71-3-qual-adt-tuple-cbv-trap-order",
      group: "domain",
      src: `module C713QualTuple
level L1
realm shared
pub opaque type Pos = Int
  invariant self > 0
pub type Pair(a) = | Mk(a, Int)
pub export fn main(n: Int) -> Int = {
  let r: { a: Pair(Pos) } = { a: Pair.Mk(n, 1 / 0) }
  let _ = r
  0
}
`,
      fn: "C713QualTuple.main",
      args: [vInt(-5)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c72-c71-3-unqual-adt-tuple-cbv-trap-order",
      group: "domain",
      src: `module C713UnqualTuple
level L1
realm shared
pub opaque type Pos = Int
  invariant self > 0
pub type Pair(a) = | Mk(a, Int)
pub export fn main(n: Int) -> Int = {
  let r: { a: Pair(Pos) } = { a: Mk(n, 1 / 0) }
  let _ = r
  0
}
`,
      fn: "C713UnqualTuple.main",
      args: [vInt(-5)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c72-c71-3-adt-record-cbv-trap-order",
      group: "domain",
      src: `module C713AdtRec
level L1
realm shared
pub opaque type Pos = Int
  invariant self > 0
pub type Pair(a) = | Mk { x: a, y: Int }
pub export fn main(n: Int) -> Int = {
  let r: { a: Pair(Pos) } = { a: Mk { x: n, y: 1 / 0 } }
  let _ = r
  0
}
`,
      fn: "C713AdtRec.main",
      args: [vInt(-5)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c72-c71-3-struct-cbv-trap-order",
      group: "domain",
      src: `module C713Struct
level L1
realm shared
pub opaque type Pos = Int
  invariant self > 0
pub struct Pair(a) { x: a, y: Int }
pub export fn main(n: Int) -> Int = {
  let r: { a: Pair(Pos) } = { a: Pair { x: n, y: 1 / 0 } }
  let _ = r
  0
}
`,
      fn: "C713Struct.main",
      args: [vInt(-5)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c73-b18-a-bare-pipe-hold",
      group: "domain",
      src: `module B18Bare
level L1
realm shared
pub domain Q = Int in 0..=10
fn hold(x: a) -> fn(Int) -> a = fn(k: Int) => x
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let h: fn(Int) -> Q = (q + q) |> hold
  if h(1) > Q.max { 99 } else { 1 }
}
`,
      fn: "B18Bare.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c73-b18-c-paren-callee-hold",
      group: "domain",
      src: `module B18Paren
level L1
realm shared
pub domain Q = Int in 0..=10
fn hold(x: a) -> fn(Int) -> a = fn(k: Int) => x
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let h: fn(Int) -> Q = (hold)(q + q)
  if h(1) > Q.max { 99 } else { 1 }
}
`,
      fn: "B18Paren.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c73-b18-d-pos-bare-pipe-opaque",
      group: "domain",
      src: `module B18Pos
level L1
realm shared
pub opaque type Pos = Int
  invariant self > 3
fn hold(x: a) -> fn(Int) -> a = fn(k: Int) => x
pub export fn main(n: Int) -> Int = {
  let h: fn(Int) -> Pos = (0 - n) |> hold
  let i: Int = h(1)
  i
}
`,
      fn: "B18Pos.main",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c73-b18-bare-pipe-phantom-em",
      group: "domain",
      src: `module B18Em
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 3
fn em(x: a) -> Array(a) = []
pub export fn main(n: Int) -> Int = {
  let a: Array(Pos) = n |> em
  Array.len(a)
}
`,
      fn: "B18Em.main",
      args: [vInt(1)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c73-b18-multimod-l-hold-pipe",
      group: "domain",
      files: {
        "src/L.tt": `module L
level L1
realm shared
pub fn hold(x: a) -> fn(Int) -> a = fn(k: Int) => x
`,
        "src/M.tt": `module M
level L1
realm shared
import L
pub domain Q = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let h: fn(Int) -> Q = (q + q) |> L.hold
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
      id: "domain/c73-b18-multimod-pl-hold-pipe",
      group: "domain",
      files: {
        "src/P/L.tt": `module P.L
level L1
realm shared
pub fn hold(x: a) -> fn(Int) -> a = fn(k: Int) => x
`,
        "src/M.tt": `module M
level L1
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
      id: "domain/c73-pipe-wrap",
      group: "domain",
      src: `module PipeWrap
level L1
realm shared
pub opaque type B(a) = a
fn mk(v: a) -> B(a) = v
fn id(v: a) -> a = v
fn add(x: a) -> B(a) = x |> id
pub export fn wrap(n: Int) -> Int = {
  if add(x: mk(v: n)) == mk(v: mk(v: n)) { 1 } else { 0 }
}
`,
      fn: "PipeWrap.wrap",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c73-pipe-wrap-call",
      group: "domain",
      src: `module PipeWrapCall
level L1
realm shared
pub opaque type B(a) = a
fn mk(v: a) -> B(a) = v
fn id(v: a) -> a = v
fn add(x: a) -> B(a) = x |> id()
pub export fn wrap(n: Int) -> Int = {
  if add(x: mk(v: n)) == mk(v: mk(v: n)) { 1 } else { 0 }
}
`,
      fn: "PipeWrapCall.wrap",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c73-pipe-peel",
      group: "domain",
      src: `module PipePeel
level L1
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
      id: "domain/c73-let-tuple-peel",
      group: "domain",
      src: `module LetTuple
level L1
realm shared
pub opaque type B(a) = a
fn mk(v: a) -> B(a) = v
fn extract(x: B(a)) -> a = {
  let y: (a, Int) = (x, 1)
  y.0
}
pub export fn wrap(n: Int) -> Int = {
  if extract(x: mk(v: mk(v: n))) == mk(v: n) { 1 } else { 0 }
}
`,
      fn: "LetTuple.wrap",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c73-c72-1-bare-pipe-try-prop",
      group: "domain",
      src: `module BarePipeTryProp
level L1
realm shared
pub error E =
  | Bad
fn boom(x: Int) -> Int fails E = {
  fail Bad
}
pub export fn main(n: Int) -> Int = {
  try { n |> boom? } catch { Bad => 42 }
}
`,
      fn: "BarePipeTryProp.main",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c73-c72-2-record-field-opaque-adjust",
      group: "domain",
      src: `module RecOpaqueAdj
level L1
realm shared
pub opaque type B(a) = a
fn mk(v: a) -> B(a) = v
fn un_rec(b: B(a)) -> { v: a } = { v: b }
fn mk_rec(x: a) -> { v: B(a) } = { v: x }
pub export fn main(n: Int) -> Int = {
  let ok1 = un_rec(b: mk(v: mk(v: n))).v == mk(v: n)
  let ok2 = mk_rec(x: mk(v: n)).v == mk(v: mk(v: n))
  if ok1 && ok2 { 1 } else { 0 }
}
`,
      fn: "RecOpaqueAdj.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c73-c72-2-record-param-typevar-collect",
      group: "domain",
      src: `module RecParamTv
level L1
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
      id: "domain/c74-try-bare-let",
      group: "domain",
      src: `module TryBareLet
level L1
realm shared
pub error E = | Bad
fn boom(x: Int) -> Int fails E = fail Bad
pub export fn wrap(n: Int) -> Int = {
  try {
    let j = n |> boom?
    7
  } catch { Bad => 42 }
}
`,
      fn: "TryBareLet.wrap",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c74-try-bare-arg",
      group: "domain",
      src: `module TryBareArg
level L1
realm shared
pub error E = | Bad
fn boom(x: Int) -> Int fails E = fail Bad
pub export fn wrap(n: Int) -> Int = {
  try { (n |> boom?) + 1 } catch { Bad => 42 }
}
`,
      fn: "TryBareArg.wrap",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c74-good-call-pipe-try",
      group: "domain",
      src: `module GoodCall
level L1
realm shared
pub error E = | Bad
fn boom(x: Int) -> Int fails E = x + 2
pub export fn wrap(n: Int) -> Int = {
  try { n |> boom()? } catch { Bad => 42 }
}
`,
      fn: "GoodCall.wrap",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c74-try-nested-tail",
      group: "domain",
      src: `module TryNestedTail
level L1
realm shared
pub error E = | Bad
fn boom(x: Int) -> Int fails E = fail Bad
pub export fn wrap(n: Int) -> Int = {
  try { n |> boom?? } catch { Bad => 42 }
}
`,
      fn: "TryNestedTail.wrap",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c74-c73-4-pipe-paren-closure-call",
      group: "domain",
      nativeOnly: true,
      src: `module PipeParenClosure
level L1
realm shared
fn mk_add(k: Int) -> fn(Int) -> Int = fn(x: Int) => x + k
pub export fn main(n: Int) -> Int = {
  n |> (mk_add(k: 5))
}
`,
      fn: "PipeParenClosure.main",
      args: [vInt(10)],
      expectStatus: "ok",
    },
    {
      id: "domain/c74-paren-array-len-call",
      group: "domain",
      src: `module ParenArrayLen
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = {
  (Array.len)([n])
}
`,
      fn: "ParenArrayLen.main",
      args: [vInt(7)],
      expectStatus: "ok",
    },
    {
      id: "domain/c74-pipe-try-prop-named-arg",
      group: "domain",
      src: `module PipeTryNamed
level L1
realm shared
pub error E = | Bad
fn add_k(x: Int, k: Int) -> Int fails E = {
  if x < 0 { fail Bad } else { x + k }
}
pub export fn main(n: Int) -> Int = {
  try { n |> add_k(k: 10)? } catch { Bad => 42 }
}
`,
      fn: "PipeTryNamed.main",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "tco/c75-tail-paren-pipe-500",
      group: "tco",
      src: `module TailParen
level L1
realm shared
fn down(i: Int) -> Int = if i == 0 { 7 } else { (i - 1) |> (down) }
pub export fn wrap(n: Int) -> Int = down(i: n)
`,
      fn: "TailParen.wrap",
      args: [vInt(500)],
      expectStatus: "ok",
    },
    {
      id: "domain/c75-deep-prop-33",
      group: "domain",
      src: `module DeepProp
level L1
realm shared
pub error E = | Bad
fn boom(x: Int) -> Int fails E = fail Bad
pub export fn wrap(n: Int) -> Int = {
  try { n |> boom????????????????????????????????? } catch { Bad => 42 }
}
`,
      fn: "DeepProp.wrap",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c75-spread-order-divzero-first",
      group: "domain",
      src: `module SpreadOrder
level L1
realm shared
pub domain D = Int in 0..=10
pub struct S(a) { v: a, w: Int }
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(6)
  let init = S { v: q + q, w: n }
  let s: S(D) = S { ..init, v: q + q, w: n / 0 }
  n
}
`,
      fn: "SpreadOrder.wrap",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c75-spread-order4-domain-first",
      group: "domain",
      src: `module SpreadOrder4
level L1
realm shared
pub domain D = Int in 0..=10
pub struct S(a) { v: a, w: Int }
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(6)
  let init = S { v: q, w: n }
  let s: S(D) = S { ..init, v: q + q, w: n / 0 }
  n
}
`,
      fn: "SpreadOrder4.wrap",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c75-spread-literal-domain-trap",
      group: "domain",
      src: `module SpreadLiteral
level L1
realm shared
pub domain D = Int in 0..=10
pub struct S(a) { v: a }
pub export fn wrap(n: Int) -> Int = {
  let q = D.from_int(6)
  let init = S { v: q + q }
  let s: S(D) = S { ..init, v: 11 }
  n
}
`,
      fn: "SpreadLiteral.wrap",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c76-b21a-pipe-lam-wr-pos-trap",
      group: "domain",
      src: `module B21aWr
level L1
realm shared
pub opaque type Pos = Int
  invariant self > 3
fn wr(f: fn(Int) -> a) -> fn(Int) -> a = f
pub export fn main(n: Int) -> Int = {
  let g: fn(Int) -> Pos = (fn(z: Int) => n) |> wr
  let i: Int = g(1)
  i
}
`,
      fn: "B21aWr.main",
      args: [vInt(3)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c76-b21a-pipe-lam-wr2-pos-trap",
      group: "domain",
      src: `module B21aWr2
level L1
realm shared
pub opaque type Pos = Int
  invariant self > 3
fn wr2(f: fn(Int) -> a, k: Int) -> fn(Int) -> a = f
pub export fn main(n: Int) -> Int = {
  let g: fn(Int) -> Pos = (fn(z: Int) => n) |> wr2(k: 1)
  let i: Int = g(1)
  i
}
`,
      fn: "B21aWr2.main",
      args: [vInt(3)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c76-b21a-pipe-lam-struct-pos-trap",
      group: "domain",
      src: `module B21aStruct
level L1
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
      id: "domain/c76-b21a-pipe-lam-array-pos-trap",
      group: "domain",
      src: `module B21aArr
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 3
fn wrap_a(f: fn(Int) -> a) -> Array(fn(Int) -> a) = [f]
pub export fn main(n: Int) -> Int = {
  let arr: Array(fn(Int) -> Pos) = (fn(z: Int) => n) |> wrap_a
  let g = Array.get(arr, 0)
  let i: Int = g(1)
  i
}
`,
      fn: "B21aArr.main",
      args: [vInt(3)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c76-b21a-pipe-lam-fn-ret-pos-trap",
      group: "domain",
      src: `module B21aRetPos
level L1
realm shared
pub opaque type Pos = Int
  invariant self > 3
fn wr(f: fn(Int) -> a) -> fn(Int) -> a = f
fn make(n: Int) -> fn(Int) -> Pos = (fn(z: Int) => n) |> wr
pub export fn main(n: Int) -> Int = {
  let g = make(n: n)
  let i: Int = g(1)
  i
}
`,
      fn: "B21aRetPos.main",
      args: [vInt(3)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c76-b21a-pipe-lam-dom-narrow-trap",
      group: "domain",
      src: `module B21aDom
level L1
realm shared
pub domain Q = Int in 0..=10
fn wr(f: fn(Int) -> a) -> fn(Int) -> a = f
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let g: fn(Int) -> Q = (fn(z: Int) => q + q) |> wr
  if g(1) > Q.max { 99 } else { 1 }
}
`,
      fn: "B21aDom.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c76-b21b-struct-array-opaque-ok",
      group: "domain",
      src: `module B21bArr
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 3
pub struct R { v: Array(Pos) }
fn id(x: a) -> a = x
pub export fn main(n: Int) -> Int = {
  let r: R = id(x: R { v: [n] })
  Array.len(r.v)
}
`,
      fn: "B21bArr.main",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c76-b21b-struct-tuple-record-opaque-ok",
      group: "domain",
      src: `module B21bTupRec
level L1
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
      id: "domain/c76-b21b-if-let-array-opaque-ok",
      group: "domain",
      src: `module B21bIf
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 3
fn id(x: a) -> a = x
pub export fn main(n: Int) -> Int = {
  let r: Int = id(x: if n > 0 {
    let t: Array(Pos) = [n]
    Array.len(t)
  } else {
    0
  })
  r
}
`,
      fn: "B21bIf.main",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c76-b21b-match-let-array-opaque-ok",
      group: "domain",
      src: `module B21bMatch
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 3
fn id(x: a) -> a = x
pub export fn main(n: Int) -> Int = {
  let r: Int = id(x: match n {
    0 => 0,
    _ => {
      let t: Array(Pos) = [n]
      Array.len(t)
    },
  })
  r
}
`,
      fn: "B21bMatch.main",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c76-cross-mod-domain-from-int-and-max",
      group: "domain",
      files: {
        "src/LibDom.tt": `module LibDom
level L1
realm shared
pub domain Q = Int in 0..=10
`,
        "src/M.tt": `module M
level L1
realm shared
import LibDom
pub export fn main(n: Int) -> Int = {
  let q1 = LibDom.Q.from_int(n)
  let q2 = n |> LibDom.Q.from_int()
  let q3 = n |> LibDom.Q.from_int
  let m = LibDom.Q.max
  if q1 + q2 + q3 > m { 1 } else { 0 }
}
`,
      },
      fn: "M.main",
      args: [vInt(4)],
      expectStatus: "ok",
    },
    {
      id: "domain/c76-array-try-map-direct-and-piped",
      group: "domain",
      nativeOnly: true,
      src: `module TryMapCheck
level L1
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
      id: "domain/c76-chain-outer-ok-pipe",
      group: "domain",
      src: `module ChainOuterOk
level L1
realm shared
pub error E = | Bad
fn inc(x: Int) -> Int = x + 1
fn boom(x: Int) -> Int fails E = if x > 5 { fail Bad } else { x }
pub export fn main(n: Int) -> Int = {
  try { (n |> inc |> boom)? } catch { Bad => 42 }
}
`,
      fn: "ChainOuterOk.main",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c77-b22a-struct-mixed-dom-both-orders",
      group: "domain",
      src: `module B22aStruct
level L1
realm shared
import Core.Array
pub domain Q = Int in 0..=10
pub struct P(a) { v: a, u: a }
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let a = [P { v: q + 1, u: q + 1 }, P { v: q, u: q + 1 }]
  let b = [P { v: q + 1, u: q + 1 }, P { v: q + 1, u: q }]
  Array.len(a) + Array.len(b)
}
`,
      fn: "B22aStruct.main",
      args: [vInt(4)],
      expectStatus: "ok",
    },
    {
      id: "domain/c77-b22a-adt-rec-and-tuple-mixed-dom",
      group: "domain",
      src: `module B22aAdt
level L1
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
      id: "domain/c77-b22b-neg-bigint-let-match-huge",
      group: "domain",
      src: `module B22bBig
level L1
realm shared
pub export fn main(n: Int) -> Int = {
  let i: BigInt = -5
  let m = match i {
    -5 => 1,
    _ => 2,
  }
  let huge: BigInt = -99999999999999999999
  let ok_huge = if huge < -99999999999999999998 { 1 } else { 0 }
  m + ok_huge + n
}
`,
      fn: "B22bBig.main",
      args: [vInt(0)],
      expectStatus: "ok",
    },
    {
      id: "domain/c77-b22b-neg-bigint-domain-opaque",
      group: "domain",
      src: `module B22bBigOp
level L1
realm shared
pub domain B = BigInt in -100..=100
pub opaque type OB = B
pub export fn main(n: Int) -> Int = {
  let d: B = -5
  let o: OB = -5
  let o2: B = o
  if (d == B.from_int(-5)) && (o2 == d) { 1 + n } else { 0 }
}
`,
      fn: "B22bBigOp.main",
      args: [vInt(0)],
      expectStatus: "ok",
    },
    {
      id: "domain/c77-b22b-neg-decbig-and-i32min",
      group: "domain",
      src: `module B22bDecI32
level L1
realm shared
pub export fn main(n: Int) -> Int = {
  let v: DecimalBig(2) = -5.00d
  let x: Int32 = -2147483648
  let ok_d = if v == -5.00d { 1 } else { 0 }
  let ok_i = if x < 0 { 1 } else { 0 }
  ok_d + ok_i + n
}
`,
      fn: "B22bDecI32.main",
      args: [vInt(0)],
      expectStatus: "ok",
    },
    {
      id: "domain/c77-tm300-try-map-inline-fail",
      group: "domain",
      nativeOnly: true,
      src: `module TM300Eval
level L1
realm shared
import Core.Array
pub error E = | Bad
pub export fn wrap(n: Int) -> Int = {
  try {
    let _ = Array.try_map([n], fn(x: Int) => fail Bad)
    7
  } catch { Bad => 42 }
}
`,
      fn: "TM300Eval.wrap",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c77-mixed-struct0-narrow-trap",
      group: "domain",
      src: `module MixedStruct0
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct S(a) { v: a }
pub export fn wrap(n: Int) -> Int = {
  let x = D.from_int(n)
  Array.len(Array.push([S { v: (x + x, x - x) }], value: S { v: (x, x - x) }))
}
`,
      fn: "MixedStruct0.wrap",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c77-piped-big-i32-decbig-literals",
      group: "domain",
      src: `module PipedBaseLits
level L1
realm shared
pub domain B = BigInt in 0..=10
pub domain I = Int32 in 0..=10
pub domain DB = DecimalBig(2) in 0.00d..=10.00d
pub export fn main(n: Int) -> Int = {
  let b = 5 |> B.from_int
  let i = 5 |> I.from_int
  let d = 5.00d |> DB.from_decimal
  let _ = b
  let _ = i
  let _ = d
  n
}
`,
      fn: "PipedBaseLits.main",
      args: [vInt(7)],
      expectStatus: "ok",
    },
    {
      id: "domain/c77-cross-mod-libdom-from-decimal",
      group: "domain",
      files: {
        "src/LibDec.tt": `module LibDec
level L1
realm shared
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
`,
        "src/M.tt": `module M
level L1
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
      id: "domain/c77-neg-int32-domain-from-int",
      group: "domain",
      src: `module NegInt32Dom
level L1
realm shared
pub domain J = Int32 in -2147483648..=10
pub export fn main(n: Int) -> Int = {
  let z: J = 0
  let j1 = J.from_int(-2147483648)
  let j2 = -2147483648 |> J.from_int
  let j3 = J.from_int(-5)
  let j4 = -5 |> J.from_int
  let ok1 = if j1 < 0 { 1 } else { 0 }
  let ok2 = if j2 < z { 1 } else { 0 }
  let ok3 = if j3 < 0 { 1 } else { 0 }
  let ok4 = if j4 < z { 1 } else { 0 }
  ok1 + ok2 + ok3 + ok4 + n
}
`,
      fn: "NegInt32Dom.main",
      args: [vInt(0)],
      expectStatus: "ok",
    },
    {
      id: "domain/c77-neg-bigint-decbig-domain-from",
      group: "domain",
      src: `module NegBigDecDom
level L1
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
      id: "domain/c78-gen-struct-tup-div0",
      group: "domain",
      src: `module C78GenStructTup
level L1
realm shared
pub domain D = Int in 0..=10
pub struct R { v: (D, Int) }
pub fn id(v: a) -> a = v
pub export fn main() -> Int = {
  let r: R = id(v: R { v: (11, 1 / 0) })
  1
}
`,
      fn: "C78GenStructTup.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c78-gen-tup-opaque-div0",
      group: "domain",
      src: `module C78GenTupOp
level L1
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
    {
      id: "domain/c78-gen-tup-div0",
      group: "domain",
      src: `module C78GenTup
level L1
realm shared
pub domain D = Int in 0..=10
pub fn id(v: a) -> a = v
pub export fn main() -> Int = {
  let y: (D, Int) = id(v: (11, 1 / 0))
  1
}
`,
      fn: "C78GenTup.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c78-gen-arr-div0",
      group: "domain",
      src: `module C78GenArr
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub fn id(v: a) -> a = v
pub export fn main() -> Int = {
  let y: Array(D) = id(v: [11, 1 / 0])
  1
}
`,
      fn: "C78GenArr.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c78-gen-rec-div0",
      group: "domain",
      src: `module C78GenRec
level L1
realm shared
pub domain D = Int in 0..=10
pub fn id(v: a) -> a = v
pub export fn main() -> Int = {
  let y: { a: D, b: Int } = id(v: { a: 11, b: 1 / 0 })
  1
}
`,
      fn: "C78GenRec.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c78-gen-pick-arr-bound",
      group: "domain",
      src: `module C78PickArr
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub fn pick(x: a, y: a) -> a = y
pub export fn main(q: D) -> Int = {
  let y: Array(D) = pick(x: [q], y: [11])
  1
}
`,
      fn: "C78PickArr.main",
      args: [vDomain("C78PickArr", "D", vInt(5))],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c78-gen-tup-bound",
      group: "domain",
      src: `module C78GenTupBound
level L1
realm shared
pub domain D = Int in 0..=10
pub fn id(v: a) -> a = v
pub export fn main() -> Int = {
  let y: (D, Int) = id(v: (11, 1))
  1
}
`,
      fn: "C78GenTupBound.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c78-gen-struct-arr-bound",
      group: "domain",
      src: `module C78GenStructArrBound
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct R { v: Array(D) }
pub fn id(v: a) -> a = v
pub export fn main() -> Int = {
  let y: R = id(v: R { v: [11] })
  1
}
`,
      fn: "C78GenStructArrBound.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c78-gen-struct-scalar-bound",
      group: "domain",
      src: `module C78GenStructScalar
level L1
realm shared
pub domain D = Int in 0..=10
pub struct R2 { d: D, n: Int }
pub fn id(v: a) -> a = v
pub export fn main() -> Int = {
  let y: R2 = id(v: R2 { d: 11, n: 1 / 0 })
  1
}
`,
      fn: "C78GenStructScalar.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c78-gen-nested-struct-if-and-arr",
      group: "domain",
      src: `module C78GenNested
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct R { v: (D, Int) }
pub fn id(v: a) -> a = v
pub export fn if_tup() -> Int = {
  let r: R = id(v: R { v: if true { (11, 1 / 0) } else { (0, 0) } })
  1
}
pub export fn arr_struct_tup() -> Int = {
  let r: Array(R) = id(v: [R { v: (11, 1 / 0) }])
  1
}
pub export fn tup_struct_bound() -> Int = {
  let r: (R, Int) = id(v: (R { v: (11, 0) }, 1 / 0))
  1
}
`,
      fn: "C78GenNested.if_tup",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c78-gen-arr-struct-tup-div0",
      group: "domain",
      src: `module C78GenNested2
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct R { v: (D, Int) }
pub fn id(v: a) -> a = v
pub export fn main() -> Int = {
  let r: Array(R) = id(v: [R { v: (11, 1 / 0) }])
  1
}
`,
      fn: "C78GenNested2.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c78-gen-tup-struct-bound",
      group: "domain",
      src: `module C78GenNested3
level L1
realm shared
pub domain D = Int in 0..=10
pub struct R { v: (D, Int) }
pub fn id(v: a) -> a = v
pub export fn main() -> Int = {
  let r: (R, Int) = id(v: (R { v: (11, 0) }, 1 / 0))
  1
}
`,
      fn: "C78GenNested3.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- C78 / Opus B23a, B23b, B23c ---
    {
      id: "domain/c78-b23a-drop-generic-tup-bound",
      group: "domain",
      src: `module C78B23a
level L1
realm shared
pub domain Q = Int in 0..=10
pub type Op(a) = | No | So(a)
fn hd(p: (a, Int)) -> Op(a) = No
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let v: Op(Q) = hd(p: (q + q, 1))
  1
}
`,
      fn: "C78B23a.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c78-b23a-drop-generic-tup-before-div0",
      group: "domain",
      src: `module C78B23a2
level L1
realm shared
pub domain Q = Int in 0..=10
pub type Op(a) = | No | So(a)
fn hd(p: (a, Int), k: Int) -> Op(a) = No
pub export fn main() -> Int = {
  let v: Op(Q) = hd(p: (12, 1), k: 1 / 0)
  1
}
`,
      fn: "C78B23a2.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "numerics/c78-b23b-int32-neg-lit-ops",
      group: "numerics",
      src: `module C78B23b
level L1
realm shared
pub export fn main(n: Int) -> Int = {
  let i1: Int32 = -5
  let r1 = if i1 == -5 { 1 } else { 0 }
  let i2: Int32 = 7
  let r2 = if -5 < i2 { 1 } else { 0 }
  let r3 = if i2 + -5 == 2 { 1 } else { 0 }
  let r4 = if i2 != -5 { 1 } else { 0 }
  r1 + r2 + r3 + r4 + n
}
`,
      fn: "C78B23b.main",
      args: [vInt(0)],
      expectStatus: "ok",
    },
    {
      id: "numerics/c78-b23c-wrap32-neg-min",
      group: "numerics",
      src: `module C78B23c
level L1
realm shared
pub export fn main(n: Int) -> Int = {
  let w: WrapInt32 = -2147483648
  let v = -w
  if v == w { 1 } else { 2 }
}
`,
      fn: "C78B23c.main",
      args: [vInt(0)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c78-b23c-wrap32-requires-min",
      group: "contracts",
      src: `module C78B23cReq
level L1
realm shared
pub export fn f(i: WrapInt32) -> WrapInt32
  requires i > -2147483648
= -i
`,
      fn: "C78B23cReq.f",
      args: [vWrapInt32(1)],
      expectStatus: "ok",
    },
    {
      id: "numerics/c78-opaque-finite-float-unwrap-cmp",
      group: "numerics",
      src: `module C78OpaqueFF
level L1
realm shared
pub opaque type OF = FiniteFloat
pub opaque type OB = Bool
pub opaque type OT = Text
pub export fn main(n: Int) -> Int = {
  let a: OF = 1.5
  let b: OF = -1.5
  let x: FiniteFloat = a
  let y: FiniteFloat = b
  let ob: OB = true
  let xb: Bool = ob
  let ot: OT = "hi"
  let xt: Text = ot
  if x > y && xb && xt == "hi" { 1 } else { 2 }
}
`,
      fn: "C78OpaqueFF.main",
      args: [vInt(0)],
      expectStatus: "ok",
    },

    // --- C79 / #1055: Generic fn concrete param uses deferred compound eval; mono stays strict ---
    {
      id: "domain/c79-gen-fn-concrete-param-div0",
      group: "domain",
      src: `module C79GenConcrete
level L1
realm shared
pub domain D = Int in 0..=10
fn g1(x: (D, Int), y: a) -> Int = x.1
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  g1(x: (q + q, 1 / (n - n)), y: 1)
}
`,
      fn: "C79GenConcrete.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c79-gen-fn-concrete-param-bound-before-arg2",
      group: "domain",
      src: `module C79GenConcrete2
level L1
realm shared
pub domain D = Int in 0..=10
fn g1(x: (D, Int), y: a) -> Int = x.1
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  g1(x: (q + q, 1), y: 1 / (n - n))
}
`,
      fn: "C79GenConcrete2.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c79-mono-fn-concrete-param-strict-bound",
      group: "domain",
      src: `module C79MonoStrict
level L1
realm shared
pub domain D = Int in 0..=10
fn mono(x: (D, Int)) -> Int = x.1
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  mono(x: (q + q, 1 / (n - n)))
}
`,
      fn: "C79MonoStrict.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- C79 / #1061: Astra #2, #8, #9, #10 ---
    {
      id: "domain/c79-astra2-depth15-closure-return-trap",
      group: "domain",
      src: `module C79Depth15Closure
level L1
realm shared
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let g: fn(Int) -> Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(D))))))))))))))) =
    (fn(i: Int) => [[[[[[[[[[[[[[[q + q]]]]]]]]]]]]]]]) |> id
  let _ = g(0)
  5
}
`,
      fn: "C79Depth15Closure.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c79-astra8-depth14-4tuple-dag-fast",
      group: "domain",
      src: `module C79Dag14
level L1
realm shared
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let a0 = (q, q)
  let a1 = (a0, a0, a0, a0)
  let a2 = (a1, a1, a1, a1)
  let a3 = (a2, a2, a2, a2)
  let a4 = (a3, a3, a3, a3)
  let a5 = (a4, a4, a4, a4)
  let a6 = (a5, a5, a5, a5)
  let a7 = (a6, a6, a6, a6)
  let a8 = (a7, a7, a7, a7)
  let a9 = (a8, a8, a8, a8)
  let a10 = (a9, a9, a9, a9)
  let a11 = (a10, a10, a10, a10)
  let a12 = (a11, a11, a11, a11)
  let a13 = (a12, a12, a12, a12)
  let a14 = (a13, a13, a13, a13)
  let _ = id(v: (a14, a14))
  7
}
`,
      fn: "C79Dag14.main",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c79-astra9-array16-generic-div0",
      group: "domain",
      src: `module C79Arr16
level L1
realm shared
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r: (Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(D)))))))))))))))), Int) =
    id(v: ([[[[[[[[[[[[[[[[q + q]]]]]]]]]]]]]]]], 1 / (n - n)))
  r.1
}
`,
      fn: "C79Arr16.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c79-astra9-65param-generic-div0",
      group: "domain",
      src: `module C79Param65
level L1
realm shared
pub domain D = Int in 0..=10
fn f65(
  a0: Int, a1: Int, a2: Int, a3: Int, a4: Int, a5: Int, a6: Int, a7: Int,
  a8: Int, a9: Int, a10: Int, a11: Int, a12: Int, a13: Int, a14: Int, a15: Int,
  a16: Int, a17: Int, a18: Int, a19: Int, a20: Int, a21: Int, a22: Int, a23: Int,
  a24: Int, a25: Int, a26: Int, a27: Int, a28: Int, a29: Int, a30: Int, a31: Int,
  a32: Int, a33: Int, a34: Int, a35: Int, a36: Int, a37: Int, a38: Int, a39: Int,
  a40: Int, a41: Int, a42: Int, a43: Int, a44: Int, a45: Int, a46: Int, a47: Int,
  a48: Int, a49: Int, a50: Int, a51: Int, a52: Int, a53: Int, a54: Int, a55: Int,
  a56: Int, a57: Int, a58: Int, a59: Int, a60: Int, a61: Int, a62: Int, a63: Int,
  p: a,
) -> a = p
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r: (D, Int) = f65(
    a0: 0, a1: 0, a2: 0, a3: 0, a4: 0, a5: 0, a6: 0, a7: 0,
    a8: 0, a9: 0, a10: 0, a11: 0, a12: 0, a13: 0, a14: 0, a15: 0,
    a16: 0, a17: 0, a18: 0, a19: 0, a20: 0, a21: 0, a22: 0, a23: 0,
    a24: 0, a25: 0, a26: 0, a27: 0, a28: 0, a29: 0, a30: 0, a31: 0,
    a32: 0, a33: 0, a34: 0, a35: 0, a36: 0, a37: 0, a38: 0, a39: 0,
    a40: 0, a41: 0, a42: 0, a43: 0, a44: 0, a45: 0, a46: 0, a47: 0,
    a48: 0, a49: 0, a50: 0, a51: 0, a52: 0, a53: 0, a54: 0, a55: 0,
    a56: 0, a57: 0, a58: 0, a59: 0, a60: 0, a61: 0, a62: 0, a63: 0,
    p: (q + q, 1 / (n - n)),
  )
  r.1
}
`,
      fn: "C79Param65.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "numerics/c79-astra10-decbig-domain-min-max-zero",
      group: "numerics",
      src: `module C79DecBigBounds
level L1
realm shared
pub domain B = DecimalBig(2) in -1.00d..=1.00d
pub export fn main(n: Int) -> Int = {
  let x = { -1.00d } |> B.from_decimal
  let y = { 1.00d } |> B.from_decimal
  let z = { 0.00d } |> B.from_decimal
  if x == B.min && y == B.max && z == B.zero { 1 } else { 2 }
}
`,
      fn: "C79DecBigBounds.main",
      args: [vInt(0)],
      expectStatus: "ok",
    },

    // --- C79 / #1068: Contract-mode indirect closure return narrowing (Neon C78-2) ---
    {
      id: "contracts/c79-c78-2-requires-closure-q-trap",
      group: "contracts",
      src: `module C79ReqClosQ
level L1
realm shared
pub domain Q = Int in 1..=10
fn id(v: a) -> a = v
fn chk(g: fn(Int) -> Q) -> Int
  requires g(1) > 0
= 5
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let f: fn(Int) -> Q = (fn(i: Int) => q + q) |> id
  chk(g: f)
}
`,
      fn: "C79ReqClosQ.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "contracts/c79-c78-2-ensures-closure-q-trap",
      group: "contracts",
      src: `module C79EnsClosQ
level L1
realm shared
pub domain Q = Int in 1..=10
fn id(v: a) -> a = v
fn chk(g: fn(Int) -> Q) -> Int
  ensures g(1) > 0
= 5
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let f: fn(Int) -> Q = (fn(i: Int) => q + q) |> id
  chk(g: f)
}
`,
      fn: "C79EnsClosQ.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "contracts/c79-c78-2-requires-closure-pos-trap",
      group: "contracts",
      src: `module C79ReqClosPos
level L1
realm shared
pub opaque type Pos = Int
  invariant self > 3
fn id(v: a) -> a = v
fn chk(g: fn(Int) -> Pos) -> Int
  requires g(1) == g(1)
= 5
pub export fn main(n: Int) -> Int = {
  let f: fn(Int) -> Pos = (fn(i: Int) => n) |> id
  chk(g: f)
}
`,
      fn: "C79ReqClosPos.main",
      args: [vInt(2)],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "contracts/c79-c78-2-requires-sum-by-closure-q-trap",
      group: "contracts",
      src: `module C79ReqSumByQ
level L1
realm shared
import Core.Array
pub domain Q = Int in 1..=10
fn id(v: a) -> a = v
fn chk(g: fn(Int) -> Q) -> Int
  requires Array.sum_by([1], g) > 0
= 5
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  let f: fn(Int) -> Q = (fn(i: Int) => q + q) |> id
  chk(g: f)
}
`,
      fn: "C79ReqSumByQ.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "contracts/c79-c78-2-requires-prefix-sum-by-closure-q-trap",
      group: "contracts",
      src: `module C79ReqPrefixSumByQ
level L1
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
      id: "domain/c80-b3-fn-typevar-generic-div0",
      group: "domain",
      src: `module C80B3FnTv
level L1
realm shared
pub domain D = Int in 0..=10
fn f(v: (D, Int), k: fn(Int) -> a) -> Int = v.1
pub export fn main(n: Int) -> Int = f(v: (11, 1 / (n - n)), k: fn(i: Int) => i)
`,
      fn: "C80B3FnTv.main",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "contracts/c80-b3-contract-generic-defer-div0",
      group: "contracts",
      src: `module C80B3Contract
level L1
realm shared
pub domain D = Int in 0..=10
fn f(v: (D, Int), k: a) -> Int = v.1
pub export fn main(n: Int) -> Int
  requires f(v: (11, 1 / (n - n)), k: n) > 0
= 5
`,
      fn: "C80B3Contract.main",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "numerics/c80-b6-finite-float-arith-ops",
      group: "numerics",
      src: `module C80B6FF
level L1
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
    {
      id: "numerics/c80-b6-finite-float-div-zero",
      group: "numerics",
      src: `module C80B6FFDiv0
level L1
realm shared
pub export fn main() -> Int = {
  let y: FiniteFloat = 1.25
  if y / 0.0 > 1.0 { 1 } else { 2 }
}
`,
      fn: "C80B6FFDiv0.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "numerics/c80-b6-finite-float-rem-zero",
      group: "numerics",
      src: `module C80B6FFRem0
level L1
realm shared
pub export fn main() -> Int = {
  let y: FiniteFloat = 1.25
  if y % 0.0 > 1.0 { 1 } else { 2 }
}
`,
      fn: "C80B6FFRem0.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "numerics/c80-b6-finite-float-overflow",
      group: "numerics",
      src: `module C80B6FFOvf
level L1
realm shared
pub export fn main() -> FiniteFloat = {
  let a: FiniteFloat = 1.0e308
  a + a
}
`,
      fn: "C80B6FFOvf.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "NonFiniteFloat",
    },
    {
      id: "patterns/c80-b7-qualified-record-variant",
      group: "patterns",
      src: `module C80B7QualRecVar
level L1
realm shared
pub type A = | Mk { x: Int }
pub type B = | Mk { y: Int }
pub export fn main(n: Int) -> Int = {
  let v: A = A.Mk { x: n }
  match v {
    A.Mk { x } => x + 1,
  }
}
`,
      fn: "C80B7QualRecVar.main",
      args: [vInt(5)],
      expectStatus: "ok",
    },

    // --- C80 / #1095: Neon C79-2 & C79-6 ---
    {
      id: "domain/c80-c79-2-pipe-paren-call-closure-trap",
      group: "domain",
      src: `module C80C792Exec
level L1
realm shared
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
fn pickf(f: fn(Int) -> D) -> fn(Int) -> D = f
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let f: fn(Int) -> D = (fn(i: Int) => q + q) |> id
  let r = 1 |> (pickf(f: f))
  if r > D.max { 999 } else { 1 }
}
`,
      fn: "C80C792Exec.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
      // Frozen Phase 0A mis-desugars `1 |> (pickf(f: f))` as `pickf(1, f: f)`; both native backends trap DomainBoundViolation.
      nativeOnly: true,
    },
    {
      id: "contracts/c80-c79-2-requires-pipe-paren-pickf-trap",
      group: "contracts",
      src: `module C80C792ReqPickf
level L1
realm shared
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
fn pickf(f: fn(Int) -> D) -> fn(Int) -> D = f
fn chk(g: fn(Int) -> D) -> Int
  requires (1 |> (pickf(f: g))) > 0
= 5
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let f: fn(Int) -> D = (fn(i: Int) => q + q) |> id
  chk(g: f)
}
`,
      fn: "C80C792ReqPickf.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
      nativeOnly: true,
    },
    {
      id: "contracts/c80-c79-2-requires-pipe-paren-arr-get-trap",
      group: "contracts",
      src: `module C80C792ReqArrGet
level L1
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
    {
      id: "domain/c80-c79-6-nested-mono-struct-bound",
      group: "domain",
      src: `module C80C796NestedMono
level L1
realm shared
pub domain D0 = Int in 0..=10
pub struct Inner { v: (D0, Int) }
pub struct Outer { inn: Inner, k: Int }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D0.from_int(n)
  let y: Outer = id(v: Outer { inn: Inner { v: (q + q, 1 / (n - n)) }, k: 1 })
  y.k
}
`,
      fn: "C80C796NestedMono.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- C81 / #1111: Astra C80-2 (no depth cutoffs) + C80-1 (FiniteFloat contract arith) ---
    {
      id: "domain/c81-c80-2-struct-arr26-subst-trap",
      group: "domain",
      src: `module C81Arr26
level L1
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
    {
      id: "domain/c81-c80-2-struct-arr66-subst-trap",
      group: "domain",
      src: `module C81Arr66
level L1
realm shared
pub domain D = Int in 0..=10
pub struct S(a) { v: ${"Array(".repeat(66)}a${")".repeat(66)} }
fn id(v: a) -> a = v
pub export fn main() -> Int = {
  let z: S(D) = id(v: S { v: ${"[".repeat(66)}11${"]".repeat(66)} })
  7
}
`,
      fn: "C81Arr66.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "contracts/c81-c80-1-finite-float-inv-div-trap",
      group: "contracts",
      src: `module C81FFInvDiv
level L1
realm shared
pub opaque type F = FiniteFloat
  invariant self / 2.0 == 0.0
pub export fn main() -> Int = {
  let z: F = 1.0
  7
}
`,
      fn: "C81FFInvDiv.main",
      args: [],
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "contracts/c81-c80-1-finite-float-inv-add-ok",
      group: "contracts",
      src: `module C81FFInvAdd
level L1
realm shared
pub opaque type F = FiniteFloat
  invariant self + 1.25 == 2.5
pub export fn main() -> Int = {
  let z: F = 1.25
  7
}
`,
      fn: "C81FFInvAdd.main",
      args: [],
      expectStatus: "ok",
    },

    // --- C81 / #1114: Opus S2 (generic record spread narrowing soundness) ---
    {
      id: "domain/c81-opus-s2-gen-rec-spread-bound",
      group: "domain",
      src: `module C81OpusS2
level L1
realm shared
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: q, b: 1 }
  let x = id(v: { ..r, a: q + q })
  if x.a > D.max { 99 } else { 1 }
}
`,
      fn: "C81OpusS2.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c81-opus-s2-gen-rec-spread-ok",
      group: "domain",
      src: `module C81OpusS2Ok
level L1
realm shared
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: q, b: 1 }
  let x = id(v: { ..r, a: q + q })
  if x.a > D.max { 99 } else { 1 }
}
`,
      fn: "C81OpusS2Ok.main",
      args: [vInt(5)],
      expectStatus: "ok",
    },

    // --- C81 / #1122: Neon C80-3 (generic Struct/Adt TV-field propagation into Struct child) ---
    {
      id: "domain/c81-c80-3-box-rc-div0",
      group: "domain",
      src: `module C81BoxRc
level L1
realm shared
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub struct Box(a) { val: a }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let y: Box(RC) = id(v: Box { val: RC { v: (11, 1 / (n - n)) } })
  1
}
`,
      fn: "C81BoxRc.main",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c81-c80-3-wrap-rc-div0",
      group: "domain",
      src: `module C81WrapRc
level L1
realm shared
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub type Wrap(a) = | W(a)
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let y: Wrap(RC) = id(v: W(RC { v: (11, 1 / (n - n)) }))
  1
}
`,
      fn: "C81WrapRc.main",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c81-c80-3-fn-box-rc-div0",
      group: "domain",
      src: `module C81FnBoxRc
level L1
realm shared
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub struct Box(a) { val: a }
fn f(x: Box(RC), k: a) -> Int = 1
pub export fn main(n: Int) -> Int = f(x: Box { val: RC { v: (11, 1 / (n - n)) } }, k: n)
`,
      fn: "C81FnBoxRc.main",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c81-c80-3-outerg-concrete-field-bound",
      group: "domain",
      src: `module C81OuterG
level L1
realm shared
pub domain D = Int in 0..=10
pub struct Inner { v: (D, Int) }
pub struct OuterG(a) { inn: Inner, k: a }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let y: OuterG(Int) = id(v: OuterG { inn: Inner { v: (q + q, 1 / (n - n)) }, k: 1 })
  y.k
}
`,
      fn: "C81OuterG.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },

    // --- C82 / #1136: Opus T2, T3 (all 6 shapes), T6 (unann vs ann) ---
    {
      id: "domain/c82-opus-t2-wr-rec-spread-bound",
      group: "domain",
      src: `module C82T2
level L1
realm shared
pub domain D = Int in 0..=10
pub type WrapR(a) = | WR { f: a }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: q, b: 1 }
  let x = id(v: WR { f: { ..r, a: q + q } })
  match x { WR { f: g } => if g.a > D.max { 99 } else { 1 } }
}
`,
      fn: "C82T2.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c82-opus-t3-1-tup-field-spread-bound",
      group: "domain",
      src: `module C82T3_1
level L1
realm shared
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: (q, 0), b: 1 }
  let x = id(v: { ..r, a: (q + q, 1) })
  if x.a.0 > D.max { 99 } else { 1 }
}
`,
      fn: "C82T3_1.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c82-opus-t3-2-rec-field-spread-bound",
      group: "domain",
      src: `module C82T3_2
level L1
realm shared
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: { c: q }, b: 1 }
  let x = id(v: { ..r, a: { c: q + q } })
  if x.a.c > D.max { 99 } else { 1 }
}
`,
      fn: "C82T3_2.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c82-opus-t3-3-block-spread-bound",
      group: "domain",
      src: `module C82T3_3
level L1
realm shared
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: q, b: 1 }
  let x = id(v: {
    let k = 1
    { ..r, a: q + q }
  })
  if x.a > D.max { 99 } else { 1 }
}
`,
      fn: "C82T3_3.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c82-opus-t3-4-box-spread-bound",
      group: "domain",
      src: `module C82T3_4
level L1
realm shared
pub domain D = Int in 0..=10
pub struct Box(a) { val: a }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: q, b: 1 }
  let x = id(v: Box { val: { ..r, a: q + q } })
  if x.val.a > D.max { 99 } else { 1 }
}
`,
      fn: "C82T3_4.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c82-opus-t3-5-spread-before-div0",
      group: "domain",
      src: `module C82T3_5
level L1
realm shared
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: q, b: 1 }
  let x = id(v: { ..r, a: q + q, b: 1 / (n - n) })
  if x.a > D.max { 99 } else { 1 }
}
`,
      fn: "C82T3_5.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c82-opus-t3-6-if-spread-ok99",
      group: "domain",
      src: `module C82T3_6If
level L1
realm shared
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: q, b: 1 }
  let x = id(v: if n > 0 { { ..r, a: q + q } } else { r })
  if x.a > D.max { 99 } else { 1 }
}
`,
      fn: "C82T3_6If.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c82-opus-t3-6-match-spread-ok99",
      group: "domain",
      src: `module C82T3_6Match
level L1
realm shared
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: q, b: 1 }
  let x = id(v: match n { 0 => r, _ => { ..r, a: q + q }, })
  if x.a > D.max { 99 } else { 1 }
}
`,
      fn: "C82T3_6Match.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c82-opus-t6-unann-box-rc-bound",
      group: "domain",
      src: `module C82T6BoxUnann
level L1
realm shared
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub struct Box(a) { val: a }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let y = id(v: Box { val: RC { v: (q + q, 1 / (n - n)) } })
  1
}
`,
      fn: "C82T6BoxUnann.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c82-opus-t6-unann-w-rc-bound",
      group: "domain",
      src: `module C82T6WUnann
level L1
realm shared
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub type Wrap(a) = | W(a)
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let y = id(v: W(RC { v: (q + q, 1 / (n - n)) }))
  1
}
`,
      fn: "C82T6WUnann.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c82-opus-t6-unann-wr-rc-bound",
      group: "domain",
      src: `module C82T6WrUnann
level L1
realm shared
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub type WrapR(a) = | WR { f: a }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let y = id(v: WR { f: RC { v: (q + q, 1 / (n - n)) } })
  1
}
`,
      fn: "C82T6WrUnann.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c82-opus-t6-ann-wr-rc-div0",
      group: "domain",
      src: `module C82T6WrAnn
level L1
realm shared
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub type WrapR(a) = | WR { f: a }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let y: WrapR(RC) = id(v: WR { f: RC { v: (q + q, 1 / (n - n)) } })
  1
}
`,
      fn: "C82T6WrAnn.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c82-astra-c81-10-pipe-map-id-div0",
      group: "domain",
      src: `module C82C81_10PipeMapIdDiv0
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let z: Array(D) = id(v: [n, 0] |> Array.map(fn(i) => if i == 0 { q / (q - q) } else { q + q }))
  1
}
`,
      fn: "C82C81_10PipeMapIdDiv0.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c82-astra-c81-10-pipe-map-oob-bound",
      group: "domain",
      src: `module C82C81_10PipeMapOob
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let z: Array(D) = id(v: [n, 0] |> Array.map(fn(i) => if i == 0 { q } else { q + q }))
  1
}
`,
      fn: "C82C81_10PipeMapOob.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c82-neon-p21-box-pipe-id-bound",
      group: "domain",
      src: `module C82NeonP21BoxPipeId
level L1
realm shared
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub struct Box(a) { val: a }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let y: Box(RC) = Box { val: RC { v: (q + q, 1 / (n - n)) } } |> id()
  1
}
`,
      fn: "C82NeonP21BoxPipeId.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c82-neon-c81-2-struct-spread-bound",
      group: "domain",
      src: `module C82NeonC81_2StructSpread
level L1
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
    {
      id: "domain/c82-neon-c81-7-qual-w-bound",
      group: "domain",
      src: `module C82NeonC81_7QualW
level L1
realm shared
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub type Wrap(a) = | W(a)
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let y: Wrap(RC) = id(v: Wrap.W(RC { v: (q + q, 1 / (n - n)) }))
  1
}
`,
      fn: "C82NeonC81_7QualW.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c82-neon-c81-7-unqual-w-div0",
      group: "domain",
      src: `module C82NeonC81_7UnqualW
level L1
realm shared
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub type Wrap(a) = | W(a)
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let y: Wrap(RC) = id(v: W(RC { v: (q + q, 1 / (n - n)) }))
  1
}
`,
      fn: "C82NeonC81_7UnqualW.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c82-astra-c81-1-mk-owner-match-ok",
      group: "domain",
      src: `module C82AstraC81_1Ok
level L1
realm shared
pub domain D = Int in 0..=10
pub type A = | Mk { x: Int }
pub type B = | Mk { x: D }
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let z: B = Mk { x: q }
  match z { Mk { x } => if x > 3 { 7 } else { 1 } }
}
`,
      fn: "C82AstraC81_1Ok.main",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c82-astra-c81-1-mk-owner-oob-bound",
      group: "domain",
      src: `module C82AstraC81_1Oob
level L1
realm shared
pub domain D = Int in 0..=10
pub type A = | Mk { x: Int }
pub type B = | Mk { x: D }
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let z: B = Mk { x: q + q }
  match z { Mk { x } => if x > 3 { 7 } else { 1 } }
}
`,
      fn: "C82AstraC81_1Oob.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    // --- C83 / #1188: Neon C82-2, X06, X01, C82-7/C82-13 piped builtins ---
    {
      id: "domain/c83-c82-2-b04-err-tuple-bound",
      group: "domain",
      src: `module C83B04
level L1
realm shared
pub domain D = Int in 0..=10
pub error E = | Bad(D)
pub error F = | Bad(Int)
pub export fn main(n: Int) -> Int fails { E, F } = {
  let q = D.from_int(n)
  let z: E = Bad(q + q)
  fail z
}
`,
      fn: "C83B04.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c83-c82-2-x03-big-small-ok2",
      group: "domain",
      src: `module C83X03
level L1
realm shared
pub domain Big = Int in 0..=100
pub domain Small = Int in 0..=5
pub type B = | Mk(Big)
pub type A = | Mk(Small)
pub export fn main(n: Int) -> Int = {
  let bg = Big.from_int(n)
  let z: B = Mk(bg + bg)
  match z { Mk(x) => if x > 10 { 2 } else { 1 }, }
}
`,
      fn: "C83X03.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c83-c82-2-b01-adt-tuple-order",
      group: "domain",
      src: `module C83B01
level L1
realm shared
pub domain D = Int in 0..=10
pub type B = | Mk(D, Int)
pub type A = | Mk(Int, Int)
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let z: B = Mk(q + q, 1 / (n - n))
  1
}
`,
      fn: "C83B01.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c83-c82-2-b03-err-rec-owner",
      group: "domain",
      src: `module C83B03
level L1
realm shared
pub error E = | Bad { x: Int }
pub error F = | Bad { x: Int }
pub export fn main(n: Int) -> Int fails E = {
  let z: E = Bad { x: n }
  fail z
}
`,
      fn: "C83B03.main",
      args: [vInt(5)],
      expectStatus: "fail",
    },
    {
      id: "domain/c83-c82-2-b02-adt-rec-order",
      group: "domain",
      src: `module C83B02
level L1
realm shared
pub domain D = Int in 0..=10
pub type B = | Mk { a: D, b: Int }
pub type A = | Mk { a: Int, b: Int }
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let z: B = Mk { a: q + q, b: 1 / (n - n) }
  1
}
`,
      fn: "C83B02.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c83-c82-2-b05-err-nullary-owner",
      group: "domain",
      src: `module C83B05
level L1
realm shared
pub error E = | Boom
pub error F = | Boom
pub export fn main(n: Int) -> Int fails E = {
  let z: E = Boom
  fail z
}
`,
      fn: "C83B05.main",
      args: [vInt(1)],
      expectStatus: "fail",
    },
    {
      id: "domain/c83-c82-2-b09-adt-nullary-owner",
      group: "domain",
      src: `module C83B09
level L1
realm shared
pub type A = | Z
pub type B = | Z
pub export fn main(n: Int) -> A = {
  let z: A = Z
  z
}
`,
      fn: "C83B09.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "domain/c83-c82-2-b08-catch-f-205",
      group: "domain",
      src: `module C83B08F
level L1
realm shared
pub error E = | Bad(Int)
pub error F = | Bad(Int)
fn boom(n: Int) -> Int fails { E, F } = if n > 0 { fail F.Bad(n) } else { fail E.Bad(n) }
pub export fn main(n: Int) -> Int = try { boom(n: n)? } catch {
  E.Bad(x) => 100 + x,
  F.Bad(x) => 200 + x,
}
`,
      fn: "C83B08F.main",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c83-c82-2-b08-catch-e-95",
      group: "domain",
      src: `module C83B08E
level L1
realm shared
pub error E = | Bad(Int)
pub error F = | Bad(Int)
fn boom(n: Int) -> Int fails { E, F } = if n > 0 { fail F.Bad(n) } else { fail E.Bad(n) }
pub export fn main(n: Int) -> Int = try { boom(n: n)? } catch {
  E.Bad(x) => 100 + x,
  F.Bad(x) => 200 + x,
}
`,
      fn: "C83B08E.main",
      args: [vInt(-5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c83-c82-3-x06-try-spread-ok99",
      group: "domain",
      src: `module C83X06Ok
level L1
realm shared
pub domain D = Int in 0..=10
pub error Err = | Boom
fn may(n: Int) -> Int fails Err = if n == 0 { fail Boom } else { n }
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: q, b: 1 }
  let o = try {
    let _ = may(n: n)?
    { ..r, a: q + q }
  } catch {
    Boom => r,
  }
  if o.a > D.max { 99 } else { 1 }
}
`,
      fn: "C83X06Ok.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c83-c82-3-x06-try-spread-div0",
      group: "domain",
      src: `module C83X06Div0
level L1
realm shared
pub domain D = Int in 0..=10
pub error Err = | Boom
fn may(n: Int) -> Int fails Err = if n == 0 { fail Boom } else { n }
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: q, b: 1 }
  let o = try {
    let _ = may(n: n)?
    { ..r, a: q + q, b: 1 / (n - n) }
  } catch {
    Boom => r,
  }
  if o.a > D.max { 99 } else { 1 }
}
`,
      fn: "C83X06Div0.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c83-c82-5-x01-qual-wr-rc-bound",
      group: "domain",
      src: `module C83X01
level L1
realm shared
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub type WrapR(a) = | WR { val: a }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let y: WrapR(RC) = id(v: WrapR.WR { val: RC { v: (q + q, 1 / (n - n)) } })
  1
}
`,
      fn: "C83X01.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "array/c83-c82-7-pipe-arr-get-ok",
      group: "array",
      src: `module C83PipeGetOk
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = [n, 2] |> Array.get(0)
`,
      fn: "C83PipeGetOk.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c83-c82-7-pipe-arr-get-div0",
      group: "domain",
      src: `module C83PipeGetDiv0
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let z: D = [q + q, q / (q - q)] |> Array.get(0)
  1
}
`,
      fn: "C83PipeGetDiv0.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c83-c82-7-pipe-arr-get-bound",
      group: "domain",
      src: `module C83PipeGetBound
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let z: D = [q + q] |> Array.get(1 / (n - n))
  1
}
`,
      fn: "C83PipeGetBound.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "array/c83-c82-7-pipe-arr-slice-ok",
      group: "array",
      src: `module C83PipeSliceOk
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = Array.len([1, 2, 3] |> Array.slice(start: 0, end: 2))
`,
      fn: "C83PipeSliceOk.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "text/c83-c82-7-pipe-text-utf8-ok",
      group: "text",
      src: `module C83PipeUtf8Ok
level L1
realm shared
import Core.Text
pub export fn main(n: Int) -> Int = "hello" |> Text.utf8_byte_len()
`,
      fn: "C83PipeUtf8Ok.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "numerics/c83-c82-7-pipe-int-div-euclid-ok",
      group: "numerics",
      src: `module C83PipeDivEucOk
level L1
realm shared
import Core.Int
pub export fn main(n: Int) -> Int = n |> Int.div_euclid(rhs: 2)
`,
      fn: "C83PipeDivEucOk.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    // --- C84 / #1208: Neon C83-2 (R28), C83-4 (B3a), C83-5 (bare 1-arg pipes), C83-6 ---
    {
      id: "domain/c84-c83-2-r28-dir-map-rc-bound",
      group: "domain",
      src: `module C84R28Dir
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _xs: Array(RC) = id(v: Array.map([n], fn(i) => RC { v: (q + q, 1 / (i - i)) }))
  1
}
`,
      fn: "C84R28Dir.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c84-c83-2-r28-pipe-map-rc-bound",
      group: "domain",
      src: `module C84R28Pipe
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _xs: Array(RC) = id(v: [n] |> Array.map(fn(i) => RC { v: (q + q, 1 / (i - i)) }))
  1
}
`,
      fn: "C84R28Pipe.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c84-c83-2-r28-box-rc-bound",
      group: "domain",
      src: `module C84R28Box
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub struct Box(a) { val: a }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _xs: Array(Box(RC)) = id(v: Array.map([n], fn(i) => Box { val: RC { v: (q + q, 1 / (i - i)) } }))
  1
}
`,
      fn: "C84R28Box.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c84-c83-2-r28-wr-rc-bound",
      group: "domain",
      src: `module C84R28Wr
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub type WrapR(a) = | WR { f: a }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _xs: Array(WrapR(RC)) = id(v: Array.map([n], fn(i) => WR { f: RC { v: (q + q, 1 / (i - i)) } }))
  1
}
`,
      fn: "C84R28Wr.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c84-c83-4-b3a-dir-push-bound",
      group: "domain",
      src: `module C84B3aDir
level L1
realm shared
import Core.Array
import Core.ArrayBuilder
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let xs: Array(D) = Array.build(fn(b) => {
    ArrayBuilder.push(b, q + q)
    let _ = 1 / (n - n)
    ()
  })
  Array.len(xs)
}
`,
      fn: "C84B3aDir.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c84-c83-4-b3a-pipe-push-bound",
      group: "domain",
      src: `module C84B3aPipe
level L1
realm shared
import Core.Array
import Core.ArrayBuilder
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let xs: Array(D) = Array.build(fn(b) => {
    b |> ArrayBuilder.push(q + q)
    let _ = 1 / (n - n)
    ()
  })
  Array.len(xs)
}
`,
      fn: "C84B3aPipe.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "text/c84-c83-5-bare-pipe-utf8-len",
      group: "text",
      src: `module C84BareUtf8
level L1
realm shared
import Core.Text
pub export fn main(n: Int) -> Int = "hello" |> Text.utf8_byte_len
`,
      fn: "C84BareUtf8.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "array/c84-c83-5-bare-pipe-arr-and-builder-len",
      group: "array",
      src: `module C84BareArrBld
level L1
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
    {
      id: "domain/c84-c83-6-opaque-elseif-match-tup-map",
      group: "domain",
      src: `module C84C83_6Opaque
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let p: Pos = 1
  let xs: Array((Int, Int)) = id(v: Array.map([n], fn(i) =>
    if i == 0 { (1, 1) } else if i > 0 { (p, 1) } else { match i { _ => (1, 1), } },
  ))
  Array.get(xs, 0).0
}
`,
      fn: "C84C83_6Opaque.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c84-c83-6-errorset-fail-boom",
      group: "domain",
      src: `module C84C83_6ErrSet
level L1
realm shared
pub type A = | Boom
pub error E = | Boom
pub error F = | Other
pub export fn main(n: Int) -> Int fails { E, F } = {
  if n == 0 { fail Other } else { fail Boom }
}
`,
      fn: "C84C83_6ErrSet.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    // --- C84 / #1223: Opus V2, V3, V4, V5 (all 5), and Astra C83-4..C83-6 ---
    {
      id: "domain/c84-opus-v2-tup-map-spread-bound",
      group: "domain",
      src: `module C84V2MapSpread
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: q, b: 1 }
  let _ = (Array.map([n], fn(k) => { ..r, a: q + q }), 1)
  99
}
`,
      fn: "C84V2MapSpread.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c84-opus-v3-tup-wrapr-wr-spread-ok99",
      group: "domain",
      src: `module C84V3TupWrapR
level L1
realm shared
pub domain D = Int in 0..=10
pub type WrapR(a) = | WR { f: a }
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: q, b: 1 }
  let _ = (WrapR.WR { f: { ..r, a: q + q } }, 1)
  99
}
`,
      fn: "C84V3TupWrapR.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c84-opus-v3-id-w-mk-spread-div0",
      group: "domain",
      src: `module C84V3IdWMk
level L1
realm shared
pub domain D = Int in 0..=10
pub type W(a) = | Mk { x: a }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { v: (q, 1) }
  let _z: W({ v: (D, Int) }) = id(v: W.Mk { x: { ..r, v: (q + q, 1 / (n - n)) } })
  1
}
`,
      fn: "C84V3IdWMk.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c84-opus-v3-id-wrapr-rc-bound",
      group: "domain",
      src: `module C84V3IdWrapRRc
level L1
realm shared
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub type WrapR(a) = | WR { f: a }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _y: WrapR(RC) = id(v: WrapR.WR { f: RC { v: (q + q, 1 / (n - n)) } })
  1
}
`,
      fn: "C84V3IdWrapRRc.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c84-opus-v4-if-b-mk-or-z-ok42",
      group: "domain",
      src: `module C84V4IfBMkZ
level L1
realm shared
pub type A = | Mk(Int) | Z
pub type B = | Mk(Int) | Z
fn tb(b: B) -> Int = match b {
  Mk(x) => x,
  Z => 42,
}
pub export fn main(n: Int) -> Int = {
  let z = if n > 0 { B.Mk(n) } else { Z }
  tb(b: z)
}
`,
      fn: "C84V4IfBMkZ.main",
      args: [vInt(-5)],
      expectStatus: "ok",
    },
    {
      id: "domain/c84-opus-v5-fold-init-tup-bound",
      group: "domain",
      src: `module C84V5FoldInit
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _x: (D, Int) = Array.fold([1], init: (q + q, 1 / (n - n)), step: fn(acc, x) => acc)
  1
}
`,
      fn: "C84V5FoldInit.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c84-opus-v5-slice-arr-rc-div0",
      group: "domain",
      src: `module C84V5SliceRc
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _x: Array(RC) = Array.slice([RC { v: (q + q, 1 / (n - n)) }], start: 0, end: 1)
  1
}
`,
      fn: "C84V5SliceRc.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c84-opus-v5-arr-1elem-tup-bound",
      group: "domain",
      src: `module C84V5Arr1Tup
level L1
realm shared
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _x: Array((D, Int)) = [(q + q, 1 / (n - n))]
  1
}
`,
      fn: "C84V5Arr1Tup.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c84-opus-v5-ret-rec-tup-bound",
      group: "domain",
      src: `module C84V5RetRecTup
level L1
realm shared
pub domain D = Int in 0..=10
fn f(n: Int) -> { p: (D, Int) } = {
  let q = D.from_int(n)
  { p: (q + q, 1 / (n - n)) }
}
pub export fn main(n: Int) -> Int = {
  let _ = f(n: n)
  1
}
`,
      fn: "C84V5RetRecTup.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c84-opus-v5-arr-get-rc-div0",
      group: "domain",
      src: `module C84V5ArrGetRc
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _x: RC = Array.get([RC { v: (q + q, 1 / (n - n)) }], 0)
  1
}
`,
      fn: "C84V5ArrGetRc.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c84-astra-c83-4-map-arr-get-spread-bound",
      group: "domain",
      src: `module C84C83_4MapArrGet
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { x: q }
  let _z: Array({ x: D }) = Array.map([n], fn(i) => Array.get([{ ..r, x: q + q }, r], 1))
  7
}
`,
      fn: "C84C83_4MapArrGet.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c84-astra-c83-5-id-if-arr-get-ok7",
      group: "domain",
      src: `module C84C83_5IdIfArrGet
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _z: D = id(v: if n > 0 { Array.get([q + q, q], 1) } else { q })
  7
}
`,
      fn: "C84C83_5IdIfArrGet.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c84-astra-c83-6-if-2nd-rc-div0",
      group: "domain",
      src: `module C84C83_6If2ndRc
level L1
realm shared
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _z = if n == 0 { RC { v: (q, n) } } else { RC { v: (q + q, 1 / (n - n)) } }
  1
}
`,
      fn: "C84C83_6If2ndRc.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c84-astra-c83-6-arr-2nd-rc-div0",
      group: "domain",
      src: `module C84C83_6Arr2ndRc
level L1
realm shared
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _z = [RC { v: (q, n) }, RC { v: (q + q, 1 / (n - n)) }]
  1
}
`,
      fn: "C84C83_6Arr2ndRc.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    // =========================================================================
    // Commit 85 (`#1258`): Neon B3/B4/B6, Opus B3/B4/B5 (all 7 rows), Astra §3-§4
    // =========================================================================
    {
      id: "domain/c85-neon-b3a-slice-direct-oob",
      group: "domain",
      src: `module C85B3aSliceDir
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _xs: Array(D) = Array.slice([q + q, q], start: 1, end: 2)
  1
}
`,
      fn: "C85B3aSliceDir.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c85-neon-b3a-slice-pipe-oob",
      group: "domain",
      src: `module C85B3aSlicePipe
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _xs: Array(D) = [q + q, q] |> Array.slice(start: 1, end: 2)
  1
}
`,
      fn: "C85B3aSlicePipe.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c85-neon-b3b-slice-start-div0-order",
      group: "domain",
      src: `module C85B3bSliceStart
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _xs: Array(D) = Array.slice([q + q, q], start: 1 / (n - n), end: 2)
  1
}
`,
      fn: "C85B3bSliceStart.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c85-neon-b4-dot-push-oob",
      group: "domain",
      src: `module C85B4DotPushOob
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _xs: Array(D) = Array.build(fn(b) => {
    b.push(q + q)
    let _ = 1 / (n - n)
  })
  1
}
`,
      fn: "C85B4DotPushOob.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c85-neon-b4-dot-push-tup-div0",
      group: "domain",
      src: `module C85B4DotPushTup
level L1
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
      id: "domain/c85-neon-b4-rec-b-push-oob",
      group: "domain",
      src: `module C85B4RecBPush
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _xs: Array(D) = Array.build(fn(b) => {
    let r = { b: b }
    (r.b).push(q + q)
    let _ = 1 / (n - n)
  })
  1
}
`,
      fn: "C85B4RecBPush.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c85-neon-b4-struct-b-push-oob",
      group: "domain",
      src: `module C85B4StructBPush
level L1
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
      id: "array/c85-neon-b6-map-arr-len",
      group: "array",
      src: `module C85B6MapArrLen
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = {
  let ls = Array.map([[1, 2], [n]], Array.len)
  Array.get(ls, 0) + Array.get(ls, 1)
}
`,
      fn: "C85B6MapArrLen.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "array/c85-neon-b6-let-f-arr-len",
      group: "array",
      src: `module C85B6LetFArrLen
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = {
  let f: fn(Array(Int)) -> Int = Array.len
  f([1, 2, n])
}
`,
      fn: "C85B6LetFArrLen.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "array/c85-neon-b6-let-arr-push",
      group: "array",
      src: `module C85B6LetArrPush
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = {
  let _xs = Array.push
  1
}
`,
      fn: "C85B6LetArrPush.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c85-opus-b3-fold-init-oob",
      group: "domain",
      src: `module C85OpusB3FoldInit
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn tk(v: D) -> Int = 7
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  tk(v: Array.fold([1], init: q + q, step: fn(acc, x) => q))
}
`,
      fn: "C85OpusB3FoldInit.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "patterns/c85-opus-b4-rec-var-if",
      group: "patterns",
      src: `module C85OpusB4RecVarIf
level L1
realm shared
pub type A = | R { x: Int } | Z
pub type B = | R { x: Int } | Z
pub export fn main(n: Int) -> Int = {
  let y = if n > 9 { B.Z } else { R { x: n } }
  match y {
    B.R { x } => x,
    B.Z => 0,
  }
}
`,
      fn: "C85OpusB4RecVarIf.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c85-opus-b5-row1-pipe-fold-init",
      group: "domain",
      src: `module C85OpusB5R1
level L1
realm shared
import Core.Array
pub domain D = Int in 1..=10
pub export fn main(n: Int) -> Int = {
  let q: D = D.from_int(n)
  let r = { a: q, b: 1 }
  let _ = ([1] |> Array.fold(init: { ..r, a: q + q }, step: fn(acc, x) => r), 1)
  1
}
`,
      fn: "C85OpusB5R1.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c85-opus-b5-row2-unann-push",
      group: "domain",
      src: `module C85OpusB5R2
level L1
realm shared
import Core.Array
pub domain D = Int in 1..=10
pub export fn main(n: Int) -> Int = {
  let q: D = D.from_int(n)
  let r = { a: q, b: 1 }
  let _x = Array.build(fn(k) => ArrayBuilder.push(k, { ..r, a: q + q }))
  1
}
`,
      fn: "C85OpusB5R2.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c85-opus-b5-row3-catch-rc",
      group: "domain",
      src: `module C85OpusB5R3
level L1
realm shared
pub domain D = Int in 1..=10
pub error E = | Boom
pub struct RC { v: (D, Int) }
fn may(n: Int) -> Int fails { E } = { if n > 0 { fail Boom } else { n } }
pub export fn main(n: Int) -> Int = {
  let q: D = D.from_int(n)
  let _ = try { RC { v: (D.from_int(may(n: n)?), 1) } } catch { Boom => RC { v: (q + q, 1 / (n - n)) }, }
  1
}
`,
      fn: "C85OpusB5R3.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c85-opus-b5-row4-box-spread",
      group: "domain",
      src: `module C85OpusB5R4
level L1
realm shared
pub domain D = Int in 1..=10
pub struct Box(a) { val: a }
pub export fn main(n: Int) -> Int = {
  let q: D = D.from_int(n)
  let _ = (Box { ..Box { val: (q, 1) }, val: (q + q, 1 / (n - n)) }, 1)
  1
}
`,
      fn: "C85OpusB5R4.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c85-opus-b5-row5-arr-push-lit",
      group: "domain",
      src: `module C85OpusB5R5
level L1
realm shared
import Core.Array
pub domain D = Int in 1..=10
pub export fn main(n: Int) -> Int = {
  let q: D = D.from_int(n)
  let _x: Array(Array(D)) = Array.build(fn(k) => ArrayBuilder.push(k, [q + q, D.from_int(1 / (n - n))]))
  1
}
`,
      fn: "C85OpusB5R5.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c85-opus-b5-row6-map-tup",
      group: "domain",
      src: `module C85OpusB5R6
level L1
realm shared
import Core.Array
pub domain D = Int in 1..=10
pub export fn main(n: Int) -> Array((D, Int)) = {
  let q: D = D.from_int(n)
  Array.map([1], fn(k) => (q + q, 1 / (n - n)))
}
`,
      fn: "C85OpusB5R6.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c85-opus-b5-row7-fold-step",
      group: "domain",
      src: `module C85OpusB5R7
level L1
realm shared
import Core.Array
pub domain D = Int in 1..=10
pub export fn main(n: Int) -> Int = {
  let q: D = D.from_int(n)
  let _ = (Array.fold([1], init: (q, 1), step: fn(acc, x) => (q + q, 1 / (n - n))), 1)
  1
}
`,
      fn: "C85OpusB5R7.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c85-astra-reset-rec-spread",
      group: "domain",
      src: `module C85AstraResetSpread
level L1
realm shared
pub domain D = Int in 0..=10
fn reset(r: { x: D }) -> { x: Int } = { { ..r, x: 99 } }
pub export fn main(n: Int) -> Int = {
  let r = { x: D.from_int(n) }
  reset(r: r).x
}
`,
      fn: "C85AstraResetSpread.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c85-astra-rc-spread-arr-get-div0",
      group: "domain",
      src: `module C85AstraRcSpread
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct RC { v: (D, Int) }
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let rc = RC { v: (q, 1) }
  let _z: RC = Array.get([RC { ..rc, v: (q + q, 1 / (n - n)) }, rc], 1)
  1
}
`,
      fn: "C85AstraRcSpread.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c85-astra-id-if-map-div0",
      group: "domain",
      src: `module C85AstraIdIfMap
level L1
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
      id: "domain/c85-astra-opaque-rec-map-ok7",
      group: "domain",
      src: `module C85AstraOpRecMap
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let p: Pos = n
  let _z: Array({ x: Int }) = id(v: Array.map([n], fn(i) => if n > 0 { { x: p } } else { { x: 0 - n } }))
  7
}
`,
      fn: "C85AstraOpRecMap.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    // =========================================================================
    // Commit 86 (`#1289`): Astra P0 #1/#2/#3, Neon C5, Opus R1/R2/R4/R5/Gap #1
    // =========================================================================
    {
      id: "array/c86-astra-b-push-b-len",
      group: "array",
      src: `module C86BPushBLen
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = {
  let xs: Array(Int) = Array.build(fn(b) => b.push(b.len))
  Array.get(xs, 0)
}
`,
      fn: "C86BPushBLen.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "array/c86-astra-let-put-b-push",
      group: "array",
      src: `module C86LetPutBPush
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = {
  let xs: Array(Int) = Array.build(fn(b) => {
    let put = b.push
    put(n)
  })
  Array.get(xs, 0)
}
`,
      fn: "C86LetPutBPush.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c86-astra-let-put-b-push-oob",
      group: "domain",
      src: `module C86LetPutOob
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _xs: Array(D) = Array.build(fn(b) => {
    let put = b.push
    put(q + q)
  })
  1
}
`,
      fn: "C86LetPutOob.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "array/c86-astra-pipe-b-push-call",
      group: "array",
      src: `module C86PipeBPush
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = {
  let xs: Array(Int) = Array.build(fn(b) => n |> b.push())
  Array.get(xs, 0)
}
`,
      fn: "C86PipeBPush.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "array/c86-astra-contains-direct",
      group: "array",
      src: `module C86ContainsDir
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Bool = Array.contains([n], n)
`,
      fn: "C86ContainsDir.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "array/c86-astra-contains-first-class",
      group: "array",
      src: `module C86ContainsFC
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Bool = {
  let f: fn(Array(Int), Int) -> Bool = Array.contains
  f([n], n)
}
`,
      fn: "C86ContainsFC.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c86-opus-r1-id-fold",
      group: "domain",
      src: `module C86OpusR1
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _d: D = id(v: Array.fold([1, 2], init: q + q, step: fn(ac, x) => q))
  61
}
`,
      fn: "C86OpusR1.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c86-opus-r2-match-pipe-fold",
      group: "domain",
      src: `module C86OpusR2
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: q, b: 1 }
  let y = match n {
    0 => r,
    _ => [1] |> Array.fold(init: { ..r, a: q + q }, step: fn(ac, x) => r),
  }
  if y.a == 6 { 6 } else { 0 }
}
`,
      fn: "C86OpusR2.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c86-opus-r4-k-push-if-spread",
      group: "domain",
      src: `module C86OpusR4
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: q, b: 1 }
  let y: Array({ a: Int, b: Int }) = Array.build(fn(k) => k.push(if n > 0 { { ..r, a: 99 } } else { { a: 1, b: 2 } }))
  Array.get(y, 0).a
}
`,
      fn: "C86OpusR4.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c86-opus-r5-catch-spread",
      group: "domain",
      src: `module C86OpusR5
level L1
realm shared
pub domain D = Int in 0..=10
pub error E = | Boom
fn mk(n: Int) -> { a: Int, b: Int } fails { E } = { if n > 0 { fail Boom } else { { a: 1, b: 2 } } }
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: q, b: 1 }
  let y: { g: { a: Int, b: Int }, h: Int } = { g: try { mk(n: n)? } catch { Boom => { ..r, a: 99 }, }, h: 1 }
  y.g.a
}
`,
      fn: "C86OpusR5.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c86-astra-eq-id-arr",
      group: "domain",
      src: `module C86EqIdArr
level L1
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
      id: "domain/c86-astra-eq-arr",
      group: "domain",
      src: `module C86EqArr
level L1
realm shared
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if [q] == [q + q] { 1 } else { 7 }
}
`,
      fn: "C86EqArr.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c86-neon-c5-fc-arr-push-oob",
      group: "domain",
      src: `module C86NeonC5Push
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let f: fn(Array(D), D) -> Array(D) = Array.push
  let _xs = f([q], q + q)
  1
}
`,
      fn: "C86NeonC5Push.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c86-astra-mixed-dom-opaque-rec",
      group: "domain",
      src: `module C86MixDomOp
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let p: Pos = n
  let q = D.from_int(n)
  let _z: Array({ x: Int, d: D }) = id(v: Array.map([n], fn(i) => { x: p, d: q }))
  7
}
`,
      fn: "C86MixDomOp.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c86-opus-gap1-two-field-rec",
      group: "domain",
      src: `module C86OpusGap1
level L1
realm shared
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _x: { g: (D, Int), h: Int } = { g: (q + q, 1 / (n - n)), h: 1 }
  1
}
`,
      fn: "C86OpusGap1.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    // =========================================================================
    // Commit 87 (`#1316`): Neon D3, Opus B1/B3/B5, Astra P0 #4 / P1 #4
    // =========================================================================
    {
      id: "domain/c87-neon-d3-contains-dir-val",
      group: "domain",
      src: `module C87D3ContDirV
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.contains([q], q + q)
}
`,
      fn: "C87D3ContDirV.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c87-neon-d3-contains-dir-arr",
      group: "domain",
      src: `module C87D3ContDirA
level L1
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
level L1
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
level L1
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
      id: "domain/c87-neon-d3-fc-contains",
      group: "domain",
      src: `module C87D3FcCont
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  let f: fn(Array(D), D) -> Bool = Array.contains
  f([q], q + q)
}
`,
      fn: "C87D3FcCont.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c87-neon-d3-fc-len",
      group: "domain",
      src: `module C87D3FcLen
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let f: fn(Array(D)) -> Int = Array.len
  f([q + q])
}
`,
      fn: "C87D3FcLen.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c87-neon-d3-fc-get",
      group: "domain",
      src: `module C87D3FcGet
level L1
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
      id: "domain/c87-neon-d3-fc-slice",
      group: "domain",
      src: `module C87D3FcSlice
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Array(D) = {
  let q = D.from_int(n)
  let f: fn(Array(D), Int, Int) -> Array(D) = Array.slice
  f([q + q], 0, 1)
}
`,
      fn: "C87D3FcSlice.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c87-neon-d3-fc-set",
      group: "domain",
      src: `module C87D3FcSet
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Array(D) = {
  let q = D.from_int(n)
  let f: fn(Array(D), Int, D) -> Array(D) = Array.set
  f([q], 0, q + q)
}
`,
      fn: "C87D3FcSet.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c87-neon-d3-fc-all",
      group: "domain",
      src: `module C87D3FcAll
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  let f: fn(Array(D), fn(D) -> Bool) -> Bool = Array.all
  f([q + q], fn(x) => x > 0)
}
`,
      fn: "C87D3FcAll.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "numerics/c87-opus-b1-int32-eq-if",
      group: "numerics",
      src: `module C87OpusB1I32
level L1
realm shared
pub export fn main(n: Int) -> Int = {
  let x: Int32 = 1
  if x == if n > 0 { 1 } else { x } { 7 } else { 0 }
}
`,
      fn: "C87OpusB1I32.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "numerics/c87-opus-b1-bigint-eq-if",
      group: "numerics",
      src: `module C87OpusB1Big
level L1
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
      id: "domain/c87-opus-b3-pipe-k-push-oob",
      group: "domain",
      src: `module C87OpusB3Pipe
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { a: q, b: 1 }
  let x = if n == 0 { r } else { Array.get(Array.build(fn(k) => { ..r, a: q + q } |> k.push()), 0) }
  if x.a > 10 { 666 } else { 5 }
}
`,
      fn: "C87OpusB3Pipe.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "patterns/c87-opus-b5-if-n-s",
      group: "patterns",
      src: `module C87OpusB5Join
level L1
realm shared
pub type O(a) = | S(a) | N
pub export fn main(n: Int) -> Int = {
  let y = if n > 9 { N } else { S(n) }
  match y {
    S(v) => v + 1,
    N => 0,
  }
}
`,
      fn: "C87OpusB5Join.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c87-astra-p0-4-eq-lhs-spread",
      group: "domain",
      src: `module C87AstraP0_4
level L1
realm shared
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { x: q }
  if ({ ..r, x: q + q }) == r { 1 } else { 7 }
}
`,
      fn: "C87AstraP0_4.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c87-astra-p1-4-eq-opaque-pipe-fold",
      group: "domain",
      src: `module C87AstraP1_4
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Int = {
  let p: Pos = n
  if ({ x: p }) == ([n] |> Array.fold(init: { x: n }, step: fn(a, i) => a)) { 7 } else { 0 }
}
`,
      fn: "C87AstraP1_4.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    // =========================================================================
    // Commit 88 (`#1342`): Neon E3a / §4, Opus B3/B4, Astra P0 #1/#2/#4, P1 #2
    // =========================================================================
    {
      id: "numerics/c88-neon-e3a-pipe-decbig-mul-int",
      group: "numerics",
      src: `module C88E3aMulInt
level L1
realm shared
import Core.Decimal
pub export fn main(n: Int) -> DecimalBig(2) = {
  let a: DecimalBig(2) = 1.50d
  let b: BigInt = 3
  a |> Decimal.mul_int(b)
}
`,
      fn: "C88E3aMulInt.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "numerics/c88-neon-e3a-pipe-decbig-mul",
      group: "numerics",
      src: `module C88E3aMul
level L1
realm shared
import Core.Decimal
pub export fn main(n: Int) -> DecimalBig(2) = {
  let a: DecimalBig(2) = 1.50d
  let b: DecimalBig(2) = 2.00d
  a |> Decimal.mul(b, to: 2, round: HalfEven)
}
`,
      fn: "C88E3aMul.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "numerics/c88-neon-e3a-pipe-decbig-div",
      group: "numerics",
      src: `module C88E3aDiv
level L1
realm shared
import Core.Decimal
pub export fn main(n: Int) -> DecimalBig(2) = {
  let a: DecimalBig(2) = 3.00d
  let b: DecimalBig(2) = 2.00d
  a |> Decimal.div(divisor: b, to: 2, round: HalfEven)
}
`,
      fn: "C88E3aDiv.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "text/c88-s4-fc-text-utf16-len",
      group: "text",
      src: `module C88TxtUtf16
level L1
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
      id: "text/c88-s4-fc-core-text-utf8-byte-len",
      group: "text",
      src: `module C88TxtUtf8
level L1
realm shared
import Core.Text
pub export fn main(n: Int) -> Int = {
  let f: fn(Text) -> Int = Core.Text.utf8_byte_len
  f("abc")
}
`,
      fn: "C88TxtUtf8.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "text/c88-s4-fc-text-scalar-count",
      group: "text",
      src: `module C88TxtScalar
level L1
realm shared
import Core.Text
pub export fn main(n: Int) -> Int = {
  let f: fn(Text) -> Int = Text.scalar_count
  f("abc")
}
`,
      fn: "C88TxtScalar.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "text/c88-s4-fc-text-compare-scalar",
      group: "text",
      src: `module C88TxtCmpS
level L1
realm shared
import Core.Text
pub export fn main(n: Int) -> Int = {
  let f: fn(Text, Text) -> Int = Text.compare_scalar
  f("a", "b")
}
`,
      fn: "C88TxtCmpS.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "text/c88-s4-fc-core-text-compare-utf16",
      group: "text",
      src: `module C88TxtCmpU
level L1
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
      id: "numerics/c88-s4-fc-int-div-rem-euclid",
      group: "numerics",
      src: `module C88IntEuclid
level L1
realm shared
import Core.Int
pub export fn main(n: Int) -> Int = {
  let fd: fn(Int, Int) -> Int = Int.div_euclid
  let fr: fn(Int, Int) -> Int = Core.Int.rem_euclid
  fd(-7, 3) * 10 + fr(-7, 3)
}
`,
      fn: "C88IntEuclid.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "numerics/c88-s4-fc-f64-total-cmp",
      group: "numerics",
      src: `module C88F64Cmp
level L1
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
      id: "numerics/c88-s4-core-consts-int-i32-arr",
      group: "numerics",
      src: `module C88CoreConsts
level L1
realm shared
import Core.Int
import Core.Int32
import Core.Array
pub export fn main(n: Int) -> Int = {
  if Core.Int.MAX == 9007199254740991 && Core.Int.MIN == -9007199254740991 && Core.Int32.MAX == 2147483647 && Core.Int32.MIN == -2147483648 {
    Core.Array.MAX_LEN
  } else {
    0
  }
}
`,
      fn: "C88CoreConsts.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c88-opus-b3-contains-tup-qq",
      group: "domain",
      src: `module C88OpusB3Tup
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.contains([(q, q + q)], (q + q, q + q))
}
`,
      fn: "C88OpusB3Tup.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c88-opus-b3-contains-rec-qq",
      group: "domain",
      src: `module C88OpusB3Rec
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.contains([{ a: q, b: q - q }], { a: q + q, b: q })
}
`,
      fn: "C88OpusB3Rec.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c88-opus-b3-contains-fold-ok",
      group: "domain",
      src: `module C88OpusB3Fold
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.contains([q], Array.fold([1], init: q + q, step: fn(ac, x) => q))
}
`,
      fn: "C88OpusB3Fold.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c88-opus-b3-contains-tup-div0",
      group: "domain",
      src: `module C88OpusB3Div0
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.contains([(q, 1)], (q + q, 1 / (n - n)))
}
`,
      fn: "C88OpusB3Div0.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c88-opus-b4-eq-fold-oob",
      group: "domain",
      src: `module C88OpusB4Eq
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (Array.fold([1], init: q, step: fn(ac, x) => q + q), 1) == (q, 1) { 1 } else { 2 }
}
`,
      fn: "C88OpusB4Eq.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c88-opus-b4-arr-get-fold-oob",
      group: "domain",
      src: `module C88OpusB4Get
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _x = Array.get([{ a: q - q, b: q - q }, Array.fold([1], init: { a: q, b: q }, step: fn(ac, x) => { a: q + q, b: q })], 1)
  1
}
`,
      fn: "C88OpusB4Get.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c88-astra-p0-1-nested-arr-len",
      group: "domain",
      src: `module C88AstraP0_1
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let f: fn(Array(D)) -> Int = Array.get(Array.map([n], fn(i) => Array.len), 0)
  f([q + q])
}
`,
      fn: "C88AstraP0_1.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c88-astra-p0-2-paren-contains",
      group: "domain",
      src: `module C88AstraP0_2P
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (Array.contains)([q + q], q) { 1 } else { 7 }
}
`,
      fn: "C88AstraP0_2P.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c88-astra-p0-2-spread-contains",
      group: "domain",
      src: `module C88AstraP0_2S
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { x: q }
  if Array.contains([{ ..r, x: q + q }], { ..r, x: q + q }) { 1 } else { 7 }
}
`,
      fn: "C88AstraP0_2S.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c88-astra-p0-4-tryprop-eq",
      group: "domain",
      src: `module C88AstraP0_4T
level L1
realm shared
pub domain D = Int in 0..=10
pub error E = | Bad
fn val(v: a) -> a fails { E } = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { x: q }
  if r == (try { val(v: { ..r, x: q + q })? } catch { Bad => r, }) { 1 } else { 7 }
}
`,
      fn: "C88AstraP0_4T.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c88-astra-p1-2-pipe-fold-op-eq",
      group: "domain",
      src: `module C88AstraP1_2
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = n
  ({ x: n }) == ([n] |> Array.fold(init: { x: p }, step: fn(a, i) => a))
}
`,
      fn: "C88AstraP1_2.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    // =========================================================================
    // Commit 89 (`#1359`): Neon F3 (partial fold init), F5 (user Array HOF), F6 (MathInt euclid)
    // =========================================================================
    {
      id: "domain/c89-neon-f3-fold-partial-narrow-eq",
      group: "domain",
      src: `module C89NeonF3
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if ({ a: q, b: q }, 1) == (Array.fold([1], init: { a: q, b: q + q }, step: fn(ac, x) => { a: q + q, b: q }), 1) { 1 } else { 7 }
}
`,
      fn: "C89NeonF3.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "multimod/c89-neon-f5-user-array-map-fold",
      group: "multimod",
      files: {
        "src/Array.tt": `module Array
level L1
realm shared
pub fn map(xs: Int, y: Int) -> Int = xs + y
pub fn fold(xs: Int, init: Int) -> Int = xs + init
`,
        "src/Main.tt": `module Main
level L1
realm shared
import Array
pub export fn main(n: Int) -> Int = Array.map(xs: n, y: 4) + Array.fold(xs: n, init: 5)
`,
      },
      fn: "Main.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c89-neon-f6-req-div-euclid-big",
      group: "contracts",
      src: `module C89NeonF6Big
level L1
realm shared
import Core.Int
pub export fn main(n: Int) -> Int
  requires Int.div_euclid(lhs: Core.Int.MAX + 100, rhs: 3) > 0
= 7
`,
      fn: "C89NeonF6Big.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c89-neon-f6-req-fc-div-euclid",
      group: "contracts",
      src: `module C89NeonF6Fc
level L1
realm shared
import Core.Int
pub export fn main(n: Int) -> Int
  requires {
    let fi: fn(Int, Int) -> Int = Int.div_euclid
    fi(7, 2) == 3
  }
= 7
`,
      fn: "C89NeonF6Fc.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c89-neon-f6-req-euclid-neg-signs",
      group: "contracts",
      src: `module C89NeonF6Neg
level L1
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
level L1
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
level L1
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
level L1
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
      id: "domain/c89-neon-f4-paren-contains-tup-div0",
      group: "domain",
      src: `module C89NeonF4Div0
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  (Array.contains)([(q, 1)], (q + q, 1 / (n - n)))
}
`,
      fn: "C89NeonF4Div0.main",
      args: [vInt(6)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "multimod/c89-neon-f5-pipe-user-array-contains",
      group: "multimod",
      files: {
        "src/Array.tt": `module Array
level L1
realm shared
pub fn contains(xs: Array(Int), x: Int) -> Int = 97
`,
        "src/Main.tt": `module Main
level L1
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
      id: "multimod/c89-astra-p0-2-user-array-fold-prefix",
      group: "multimod",
      files: {
        "src/Array.tt": `module Array
level L1
realm shared
pub fn fold(xs: Array(Int), init: Int, step: fn(Int, Int) -> Int) -> Int = 99
pub fn prefix_sum_by(xs: Array(Int), init: Int, f: fn(Int) -> Int) -> Int = 88
`,
        "src/Main.tt": `module Main
level L1
realm shared
import Array
pub export fn main(n: Int) -> Int = Array.fold(xs: [n], init: 0, step: fn(a: Int, i: Int) => a + i) * 100 + Array.prefix_sum_by(xs: [n], init: 0, f: fn(i: Int) => i)
`,
      },
      fn: "Main.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c89-astra-p0-3-paren-spread-contains",
      group: "domain",
      src: `module C89AstraP0_3
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { x: q }
  if (Array.contains)([{ ..r, x: q + q }], { ..r, x: q + q }) { 1 } else { 7 }
}
`,
      fn: "C89AstraP0_3.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c89-astra-p0-5-req-let-euclid",
      group: "contracts",
      src: `module C89AstraP0_5
level L1
realm shared
import Core.Int
pub export fn main(n: Int) -> Int
  requires {
    let f = Int.div_euclid
    let g = Int.rem_euclid
    f(6, 2) == 3 && g(-7, 3) == 2
  }
= 7
`,
      fn: "C89AstraP0_5.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c89-astra-p0-4-contains-1-pos-dir",
      group: "domain",
      src: `module C89P04Dir
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Int = {
  let p: Pos = 1
  if Array.contains([1], p) { 1 } else { 7 }
}
`,
      fn: "C89P04Dir.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "domain/c89-astra-p0-4-contains-1-pos-paren",
      group: "domain",
      src: `module C89P04Par
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Int = {
  let p: Pos = 1
  if (Array.contains)([1], p) { 1 } else { 7 }
}
`,
      fn: "C89P04Par.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "domain/c89-astra-p0-4-contains-1-pos-pipe",
      group: "domain",
      src: `module C89P04Pip
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Int = {
  let p: Pos = 1
  if [1] |> Array.contains(p) { 1 } else { 7 }
}
`,
      fn: "C89P04Pip.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "domain/c89-astra-p0-4-contains-pos-1-dir",
      group: "domain",
      src: `module C89P04Rev
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Int = {
  let p: Pos = 1
  if Array.contains([p], 1) { 1 } else { 7 }
}
`,
      fn: "C89P04Rev.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c89-rev-req-paren-contains-spread-qq",
      group: "contracts",
      src: `module C89RevReqSpreadQQ
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn f(n: Int) -> Int
  requires {
    let q = D.from_int(n)
    let r = { x: q }
    (Array.contains)([{ ..r, x: q + q }], { ..r, x: q + q })
  }
= 7
pub export fn main(n: Int) -> Int = f(n: n)
`,
      fn: "C89RevReqSpreadQQ.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c89-rev-req-paren-contains-spread-12",
      group: "contracts",
      src: `module C89RevReqSpread12
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn f(n: Int) -> Int
  requires {
    let q = D.from_int(n)
    let r = { x: q }
    (Array.contains)([{ ..r, x: q + q }], { ..r, x: 12 })
  }
= 7
pub export fn main(n: Int) -> Int = f(n: n)
`,
      fn: "C89RevReqSpread12.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c89-rev-ens-paren-contains-spread-qq",
      group: "contracts",
      src: `module C89RevEnsSpreadQQ
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn f(n: Int) -> Int
  ensures {
    let q = D.from_int(n)
    let r = { x: q }
    (Array.contains)([{ ..r, x: q + q }], { ..r, x: q + q })
  }
= 7
pub export fn main(n: Int) -> Int = f(n: n)
`,
      fn: "C89RevEnsSpreadQQ.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c89-rev-req-paren-contains-q-qq",
      group: "contracts",
      src: `module C89RevReqQQ
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn f(n: Int) -> Int
  requires {
    let q = D.from_int(n)
    (Array.contains)([q], q + q)
  }
= 7
pub export fn main(n: Int) -> Int = f(n: n)
`,
      fn: "C89RevReqQQ.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    {
      id: "contracts/c89-rev-req-paren-contains-tup-div0",
      group: "contracts",
      src: `module C89RevReqTupDiv0
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn f(n: Int) -> Int
  requires {
    let q = D.from_int(n)
    (Array.contains)([(q, 1)], (q + q, 1 / (n - n)))
  }
= 7
pub export fn main(n: Int) -> Int = f(n: n)
`,
      fn: "C89RevReqTupDiv0.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    {
      id: "array/c90-astra-p0-1-builder-len-closed",
      group: "array",
      src: `module C90P01BLen
level L1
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
      id: "domain/c90-astra-p0-3-mixed-spread-rt",
      group: "domain",
      src: `module C90P03MixRt
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = { x: q, y: q }
  if (Array.contains)([{ ..r, x: q + q }], { ..r, x: q + q }) { 1 } else { 7 }
}
`,
      fn: "C90P03MixRt.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c90-astra-p0-3-mixed-spread-req",
      group: "contracts",
      src: `module C90P03MixReq
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn f(n: Int) -> Int
  requires {
    let q = D.from_int(n)
    let r = { x: q, y: q }
    (Array.contains)([{ ..r, x: q + q }], { ..r, x: q + q })
  }
= 7
pub export fn main(n: Int) -> Int = f(n: n)
`,
      fn: "C90P03MixReq.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c90-astra-p0-3-par-tup-mixed",
      group: "domain",
      src: `module C90P03TupMix
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (Array.contains)([(q, q + q)], (q + q, q)) { 1 } else { 7 }
}
`,
      fn: "C90P03TupMix.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    {
      id: "domain/c90-astra-p0-3-par-rec-mixed",
      group: "domain",
      src: `module C90P03RecMix
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (Array.contains)([{ x: q, y: q + q }], { x: q + q, y: q }) { 1 } else { 7 }
}
`,
      fn: "C90P03RecMix.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    {
      id: "domain/c90-astra-p0-4-rec-par",
      group: "domain",
      src: `module C90P04RecPar
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Int = {
  let p: Pos = 1
  if (Array.contains)([{ x: 1 }], { x: p }) { 1 } else { 7 }
}
`,
      fn: "C90P04RecPar.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c90-astra-p0-4-id-dir",
      group: "domain",
      src: `module C90P04IdDir
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let p: Pos = 1
  if Array.contains([1], id(v: p)) { 1 } else { 7 }
}
`,
      fn: "C90P04IdDir.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c90-astra-p0-4-id-par",
      group: "domain",
      src: `module C90P04IdPar
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let p: Pos = 1
  if (Array.contains)([1], id(v: p)) { 1 } else { 7 }
}
`,
      fn: "C90P04IdPar.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c90-astra-p0-4-id-pipe",
      group: "domain",
      src: `module C90P04IdPipe
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let p: Pos = 1
  if [1] |> Array.contains(id(v: p)) { 1 } else { 7 }
}
`,
      fn: "C90P04IdPipe.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c90-astra-p0-4-if-pos",
      group: "domain",
      src: `module C90P04IfPos
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Int = {
  let p: Pos = 1
  if (Array.contains)([1], if n > 0 { p } else { 1 }) { 1 } else { 7 }
}
`,
      fn: "C90P04IfPos.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c90-astra-p0-4-if-neg",
      group: "domain",
      src: `module C90P04IfNeg
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Int = {
  let p: Pos = 1
  if (Array.contains)([1], if n > 0 { p } else { 1 }) { 1 } else { 7 }
}
`,
      fn: "C90P04IfNeg.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c90-astra-p0-4-req",
      group: "contracts",
      src: `module C90P04Req
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn f(n: Int) -> Int
  requires {
    let p: Pos = 1
    Array.contains([1], p)
  }
= 7
pub export fn main(n: Int) -> Int = f(n: n)
`,
      fn: "C90P04Req.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    {
      id: "contracts/c90-astra-p0-4-req-rev",
      group: "contracts",
      src: `module C90P04ReqRev
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn f(n: Int) -> Int
  requires {
    let p: Pos = 1
    Array.contains([p], 1)
  }
= 7
pub export fn main(n: Int) -> Int = f(n: n)
`,
      fn: "C90P04ReqRev.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    {
      id: "domain/c90-astra-p0-5-pipe-fold",
      group: "domain",
      src: `module C90P05PipeFold
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if ((q, q), 1) == ([1] |> Array.fold(init: (q, q + q), step: fn(a, i) => (q + q, q)), 1) { 1 } else { 7 }
}
`,
      fn: "C90P05PipeFold.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c90-astra-p0-5-dir-fold",
      group: "domain",
      src: `module C90P05DirFold
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if ((q, q), 1) == (Array.fold([1], init: (q, q + q), step: fn(a, i) => (q + q, q)), 1) { 1 } else { 7 }
}
`,
      fn: "C90P05DirFold.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    {
      id: "domain/c90-astra-p0-5-adt-fold",
      group: "domain",
      src: `module C90P05AdtFold
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub type A(a) = | V(a)
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (V((q, q)), 1) == (Array.fold([1], init: V((q, q + q)), step: fn(a, i) => V((q + q, q))), 1) { 1 } else { 7 }
}
`,
      fn: "C90P05AdtFold.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    {
      id: "domain/c90-astra-p0-5-struct-fold",
      group: "domain",
      src: `module C90P05StructFold
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct S(a) { v: a }
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (S { v: (q, q) }, 1) == (Array.fold([1], init: S { v: (q, q + q) }, step: fn(a, i) => S { v: (q + q, q) }), 1) { 1 } else { 7 }
}
`,
      fn: "C90P05StructFold.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    {
      id: "numerics/c90-decimal-big-256-mul",
      group: "numerics",
      src: `module C90DecBig256
level L1
realm shared
import Core.Decimal
pub export fn main(n: Int) -> Int = {
  let x: DecimalBig(256) = 3.${"0".repeat(256)}d
  let y: DecimalBig(256) = Decimal.mul(x, x, to: 256, round: HalfEven)
  let w: DecimalBig(256) = 9.${"0".repeat(256)}d
  if y == w { 1 } else { 7 }
}
`,
      fn: "C90DecBig256.main",
      args: [vInt(3)],
      expectStatus: "ok",
    },
    {
      id: "numerics/c90-decimal-big-300-mul",
      group: "numerics",
      src: `module C90DecBig300
level L1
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
      id: "contracts/c90-ob1-inv-contains-ok",
      group: "contracts",
      src: `module C90Ob1InvOk
level L1
realm shared
import Core.Array
pub opaque type Ev = Int
  invariant Array.contains([2, 4, 6], self)
pub export fn main(n: Int) -> Int = {
  let r: Ev = n
  r
}
`,
      fn: "C90Ob1InvOk.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c90-ob1-inv-contains-bad",
      group: "contracts",
      src: `module C90Ob1InvBad
level L1
realm shared
import Core.Array
pub opaque type Ev = Int
  invariant Array.contains([2, 4, 6], self)
pub export fn main(n: Int) -> Int = {
  let r: Ev = n
  r
}
`,
      fn: "C90Ob1InvBad.main",
      args: [vInt(5)],
      expectStatus: "fail",
    },
    {
      id: "contracts/c90-ob1-inv-not-contains-arr",
      group: "contracts",
      src: `module C90Ob1InvArr
level L1
realm shared
import Core.Array
pub opaque type Ev = Array(Int)
  invariant !Array.contains(self, 0)
pub export fn main(n: Int) -> Int = {
  let r: Ev = [0]
  1
}
`,
      fn: "C90Ob1InvArr.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    {
      id: "contracts/c90-ob1-req-contains-ok",
      group: "contracts",
      src: `module C90Ob1ReqOk
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Int
  requires Array.contains([1, 6], n)
= n
`,
      fn: "C90Ob1ReqOk.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c90-ob1-req-contains-xs-mul",
      group: "contracts",
      src: `module C90Ob1ReqMul
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Int
  requires {
    let xs = [12, 6]
    Array.contains(xs, n * 2)
  }
= n
`,
      fn: "C90Ob1ReqMul.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c90-t2d-ob-dir",
      group: "contracts",
      src: `module C90T2dDir
level L1
realm shared
import Core.Array
pub opaque type OB = Bool
fn f(n: Int) -> Int
  requires {
    let b: OB = true
    Array.contains([true], b)
  }
= 7
pub export fn main(n: Int) -> Int = f(n: n)
`,
      fn: "C90T2dDir.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    {
      id: "contracts/c90-t2e-ob-rev",
      group: "contracts",
      src: `module C90T2eRev
level L1
realm shared
import Core.Array
pub opaque type OB = Bool
fn f(n: Int) -> Int
  requires {
    let b: OB = true
    Array.contains([b], true)
  }
= 7
pub export fn main(n: Int) -> Int = f(n: n)
`,
      fn: "C90T2eRev.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    {
      id: "contracts/c90-t2e-ob-par",
      group: "contracts",
      src: `module C90T2ePar
level L1
realm shared
import Core.Array
pub opaque type OB = Bool
fn f(n: Int) -> Int
  requires {
    let b: OB = true
    (Array.contains)([b], true)
  }
= 7
pub export fn main(n: Int) -> Int = f(n: n)
`,
      fn: "C90T2ePar.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    {
      id: "contracts/c90-t2d-ob-not",
      group: "contracts",
      src: `module C90T2dNot
level L1
realm shared
import Core.Array
pub opaque type OB = Bool
fn f(n: Int) -> Int
  requires {
    let b: OB = true
    !Array.contains([true], b)
  }
= 7
pub export fn main(n: Int) -> Int = f(n: n)
`,
      fn: "C90T2dNot.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c90-t2d-ob-ens",
      group: "contracts",
      src: `module C90T2dEns
level L1
realm shared
import Core.Array
pub opaque type OB = Bool
fn f(n: Int) -> Int
  ensures {
    let b: OB = true
    Array.contains([true], b)
  }
= 7
pub export fn main(n: Int) -> Int = f(n: n)
`,
      fn: "C90T2dEns.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    {
      id: "domain/c90-ob2-mk-p-par",
      group: "domain",
      src: `module C90Ob2MkP
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn mk_p(n: Int) -> Pos = 1
pub export fn main(n: Int) -> Int = {
  let p: Pos = 1
  if (Array.contains)([n], mk_p(n: n)) { 1 } else { 7 }
}
`,
      fn: "C90Ob2MkP.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c90-ob2-match-p-par",
      group: "domain",
      src: `module C90Ob2MatchP
level L1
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
      id: "domain/c90-neon-b3-rec-fold",
      group: "domain",
      src: `module C90B3RecFold
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (Array.contains)([{ a: q + q, b: q + q }], Array.fold([1], init: { a: q, b: q }, step: fn(ac, x) => { a: q + q, b: q })) { 1 } else { 7 }
}
`,
      fn: "C90B3RecFold.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c90-neon-b3-rec-fold-req",
      group: "contracts",
      src: `module C90B3RecFoldReq
level L1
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
    // =========================================================================
    // Commit 91 — Astra 6.3 XHigh Commit 90 Review Regressions (P0.2–P0.6)
    // =========================================================================
    {
      id: "contracts/c91-astra-p0-2-req-not-id-p",
      group: "contracts",
      src: `module C91P02NotIdP
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
pub fn id(v: a) -> a = v
pub fn h(n: Int) -> Int
  requires {
    let p: Pos = mk(n: n)
    !Array.contains([1], id(v: p))
  }
= 7
pub export fn main(n: Int) -> Int = h(n: n)
`,
      fn: "C91P02NotIdP.main",
      args: [vInt(1)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "contracts/c91-astra-p0-2-req-pos-id-p",
      group: "contracts",
      src: `module C91P02PosIdP
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
pub fn id(v: a) -> a = v
pub fn h(n: Int) -> Int
  requires {
    let p: Pos = mk(n: n)
    Array.contains([1], id(v: p))
  }
= 7
pub export fn main(n: Int) -> Int = h(n: n)
`,
      fn: "C91P02PosIdP.main",
      args: [vInt(1)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "contracts/c91-astra-p0-2-req-not-id-ob",
      group: "contracts",
      src: `module C91P02NotIdOB
level L1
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
      id: "domain/c91-astra-p0-3-body-pipe-id",
      group: "domain",
      src: `module C91P03BodyPipeId
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
pub fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let p: Pos = mk(n: n)
  if Array.contains([1], p |> id()) { 1 } else { 7 }
}
`,
      fn: "C91P03BodyPipeId.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c91-astra-p0-3-req-pipe-id",
      group: "contracts",
      src: `module C91P03ReqPipeId
level L1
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
      id: "domain/c91-astra-p0-3-body-first",
      group: "domain",
      src: `module C91P03BodyFirst
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
pub fn first(x: a, y: Int) -> a = x
pub export fn main(n: Int) -> Int = {
  let p: Pos = mk(n: n)
  if Array.contains([1], first(x: p, y: n)) { 1 } else { 7 }
}
`,
      fn: "C91P03BodyFirst.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c91-astra-p0-3-req-first",
      group: "contracts",
      src: `module C91P03ReqFirst
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
pub fn first(x: a, y: Int) -> a = x
pub fn h(n: Int) -> Int
  requires {
    let p: Pos = mk(n: n)
    !Array.contains([1], first(x: p, y: n))
  }
= 7
pub export fn main(n: Int) -> Int = h(n: n)
`,
      fn: "C91P03ReqFirst.main",
      args: [vInt(1)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "domain/c91-astra-p0-3-body-rec-if",
      group: "domain",
      src: `module C91P03BodyRecIf
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
pub export fn main(n: Int) -> Int = {
  let p: Pos = mk(n: 1)
  if (Array.contains)([{ x: 1 }], { x: if n > 0 { p } else { 1 } }) { 1 } else { 7 }
}
`,
      fn: "C91P03BodyRecIf.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c91-astra-p0-3-req-rec-if",
      group: "contracts",
      src: `module C91P03ReqRecIf
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
pub fn h(n: Int) -> Int
  requires {
    let p: Pos = mk(n: 1)
    !(Array.contains)([{ x: 1 }], { x: if n > 0 { p } else { 1 } })
  }
= 7
pub export fn main(n: Int) -> Int = h(n: n)
`,
      fn: "C91P03ReqRecIf.main",
      args: [vInt(1)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "contracts/c91-astra-p0-4-rec-sc-xy-false",
      group: "contracts",
      src: `module C91P04ScXY
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
pub fn h(n: Int) -> Int
  requires {
    let p: Pos = mk(n: n)
    !(Array.contains)([{ x: 1, y: 0 }], { x: p, y: 2 })
  }
= 7
pub export fn main(n: Int) -> Int = h(n: n)
`,
      fn: "C91P04ScXY.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c91-astra-p0-4-rec-sc-ax-trap",
      group: "contracts",
      src: `module C91P04ScAX
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
pub fn h(n: Int) -> Int
  requires {
    let p: Pos = mk(n: n)
    !(Array.contains)([{ a: 0, x: 1 }], { a: 2, x: p })
  }
= 7
pub export fn main(n: Int) -> Int = h(n: n)
`,
      fn: "C91P04ScAX.main",
      args: [vInt(1)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "contracts/c91-astra-p0-4-rec-sc-2nd-elem",
      group: "contracts",
      src: `module C91P04Sc2nd
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
pub fn h(n: Int) -> Int
  requires {
    let p: Pos = mk(n: n)
    !(Array.contains)([{ x: 1, y: 0 }, { x: 1, y: 2 }], { x: p, y: 2 })
  }
= 7
pub export fn main(n: Int) -> Int = h(n: n)
`,
      fn: "C91P04Sc2nd.main",
      args: [vInt(1)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "domain/c91-astra-p0-5-paren-push-d-u",
      group: "domain",
      src: `module C91P05PushDU
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  Array.len((Array.push)([q], q + q))
}
`,
      fn: "C91P05PushDU.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c91-astra-p0-5-paren-push-u-d",
      group: "domain",
      src: `module C91P05PushUD
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  Array.len((Array.push)([q + q], q))
}
`,
      fn: "C91P05PushUD.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-astra-p0-5-paren-set-d-u",
      group: "domain",
      src: `module C91P05SetDU
level L1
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
level L1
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
      id: "domain/c91-astra-p0-5-paren-cat-u-d",
      group: "domain",
      src: `module C91P05CatUD
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  Array.len((Array.concat)([q + q], [q]))
}
`,
      fn: "C91P05CatUD.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-astra-p0-5-paren-push-tup-du-ud",
      group: "domain",
      src: `module C91P05PushTupDU
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  Array.len((Array.push)([(q, q + q)], (q + q, q)))
}
`,
      fn: "C91P05PushTupDU.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c91-astra-p0-6-pipe-fold-tup",
      group: "domain",
      src: `module C91P06Tup
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (q, q) == ([1] |> Array.fold(init: (q, q + q), step: fn(a, i) => (q + q, q))) { 1 } else { 7 }
}
`,
      fn: "C91P06Tup.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-astra-p0-6-pipe-fold-rec",
      group: "domain",
      src: `module C91P06Rec
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if ({ a: q, b: q } == ([1] |> Array.fold(init: { a: q, b: q + q }, step: fn(a, i) => { a: q + q, b: q }))) { 1 } else { 7 }
}
`,
      fn: "C91P06Rec.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-astra-p0-6-pipe-fold-nested",
      group: "domain",
      src: `module C91P06Nested
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if ({ a: q, b: q }, 1) == (([1] |> Array.fold(init: { a: q, b: q + q }, step: fn(a, i) => { a: q + q, b: q })), 1) { 1 } else { 7 }
}
`,
      fn: "C91P06Nested.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-astra-p0-6-pipe-fold-gen-struct",
      group: "domain",
      src: `module C91P06Struct
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct Pair(a) { x: a, y: a }
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (Pair { x: q, y: q } == ([1] |> Array.fold(init: Pair { x: q, y: q + q }, step: fn(a, i) => Pair { x: q + q, y: q }))) { 1 } else { 7 }
}
`,
      fn: "C91P06Struct.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-astra-p0-6-pipe-fold-gen-adt",
      group: "domain",
      src: `module C91P06GenAdt
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub type V(a) = | V(a, a)
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if V(q, q) == ([1] |> Array.fold(init: V(q, q + q), step: fn(a, i) => V(q + q, q))) { 1 } else { 7 }
}
`,
      fn: "C91P06GenAdt.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-astra-p0-6-pipe-fold-concrete-adt",
      group: "domain",
      src: `module C91P06ConcAdt
level L1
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
      id: "numerics/c91-neon-b1-dec-mul-256",
      group: "numerics",
      src: `module C91B1Dec256
level L1
realm shared
import Core.Decimal
pub export fn main() -> Int = {
  let a: DecimalBig(1) = 1.5d
  let one: DecimalBig(1) = 1.0d
  let b: DecimalBig(256) = Decimal.mul(a, a, to: 256, round: HalfEven)
  let c: DecimalBig(2) = Decimal.div(b, divisor: one, to: 2, round: HalfEven)
  if c == 2.25d { 1 } else { 0 }
}
`,
      fn: "C91B1Dec256.main",
      args: [],
      expectStatus: "ok",
    },
    {
      id: "numerics/c91-neon-b1-dec-mul-19",
      group: "numerics",
      src: `module C91B1Dec19
level L1
realm shared
import Core.Decimal
pub export fn main() -> Int = {
  let a: DecimalBig(1) = 1.5d
  let one: DecimalBig(1) = 1.0d
  let b: DecimalBig(19) = Decimal.mul(a, a, to: 19, round: HalfEven)
  let c: DecimalBig(2) = Decimal.div(b, divisor: one, to: 2, round: HalfEven)
  if c == 2.25d { 1 } else { 0 }
}
`,
      fn: "C91B1Dec19.main",
      args: [],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-ob1-try-cond",
      group: "domain",
      src: `module C91Ob1TryCond
level L1
realm shared
import Core.Array
pub error E = | Boom
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
fn may(n: Int) -> Int fails E = fail Boom
fn inner(n: Int) -> Int fails E = {
  let p: Pos = mk(n: n)
  if (Array.contains)([n], if may(n: n)? == 5 { p } else { n }) { 1 } else { 0 }
}
pub export fn main(n: Int) -> Int = try { inner(n: n)? } catch { Boom => 99 }
`,
      fn: "C91Ob1TryCond.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-ob1-try-arr-arg",
      group: "domain",
      src: `module C91Ob1TryArr
level L1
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
      id: "domain/c91-ob1-try-leaf",
      group: "domain",
      src: `module C91Ob1TryLeaf
level L1
realm shared
import Core.Array
pub error E = | Boom
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
fn may(n: Int) -> Int fails E = fail Boom
fn inner(n: Int) -> Int fails E = {
  let p: Pos = mk(n: n)
  if (Array.contains)([n], if n > 0 { may(n: n)? } else { p }) { 1 } else { 0 }
}
pub export fn main(n: Int) -> Int = try { inner(n: n)? } catch { Boom => 99 }
`,
      fn: "C91Ob1TryLeaf.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-ob1-try-rec-field",
      group: "domain",
      src: `module C91Ob1TryRec
level L1
realm shared
import Core.Array
pub error E = | Boom
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
fn may(n: Int) -> Int fails E = fail Boom
fn inner(n: Int) -> Int fails E = {
  let p: Pos = mk(n: n)
  if (Array.contains)([{ x: n, y: 1 }], { x: p, y: may(n: n)? }) { 1 } else { 0 }
}
pub export fn main(n: Int) -> Int = try { inner(n: n)? } catch { Boom => 99 }
`,
      fn: "C91Ob1TryRec.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-ob1-try-negated",
      group: "domain",
      src: `module C91Ob1TryNeg
level L1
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
level L1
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
level L1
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
level L1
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
level L1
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
      id: "domain/c91-ob4-rec-spread",
      group: "domain",
      src: `module C91Ob4Spread
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
pub export fn main(n: Int) -> Int = {
  let p: Pos = mk(n: n)
  if (Array.contains)([{ x: n, y: 1 }], { ..{ x: p, y: 2 }, y: 1 }) { 1 } else { 0 }
}
`,
      fn: "C91Ob4Spread.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c91-b3-rev-req-id-p",
      group: "contracts",
      src: `module C91B3RevIdP
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
pub fn id(v: a) -> a = v
fn h(n: Int) -> Int
  requires {
    let p: Pos = mk(n: n)
    !Array.contains([p], id(v: 1))
  }
= 6
pub export fn main(n: Int) -> Int = h(n: n)
`,
      fn: "C91B3RevIdP.main",
      args: [vInt(1)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "contracts/c91-b3-rev-req-if-ob",
      group: "contracts",
      src: `module C91B3RevIfOB
level L1
realm shared
import Core.Array
pub opaque type OB = Bool
pub fn mk(b: Bool) -> OB = b
fn h(n: Int) -> Int
  requires {
    let b: OB = mk(b: true)
    !(Array.contains)([b], if n > 0 { true } else { b })
  }
= 6
pub export fn main(n: Int) -> Int = h(n: n)
`,
      fn: "C91B3RevIfOB.main",
      args: [vInt(1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c91-b3-rev-req-if-p",
      group: "contracts",
      src: `module C91B3RevIfP
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
fn h(n: Int) -> Int
  requires {
    let p: Pos = mk(n: 1)
    !(Array.contains)([p], if n > 0 { 1 } else { p })
  }
= 6
pub export fn main(n: Int) -> Int = h(n: n)
`,
      fn: "C91B3RevIfP.main",
      args: [vInt(1)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "contracts/c91-b3-rev-req-match-p",
      group: "contracts",
      src: `module C91B3RevMatchP
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
fn h(n: Int) -> Int
  requires {
    let p: Pos = mk(n: 1)
    !(Array.contains)([p], match n { 1 => 1, _ => p })
  }
= 6
pub export fn main(n: Int) -> Int = h(n: n)
`,
      fn: "C91B3RevMatchP.main",
      args: [vInt(1)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "contracts/c91-b4-fold-inv-contains",
      group: "contracts",
      src: `module C91B4FoldInv
level L1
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
      id: "domain/c91-b4-pipe-fold-scalar",
      group: "domain",
      src: `module C91B4Scalar
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (q + q) == ([1] |> Array.fold(init: q, step: fn(ac, x) => q + q)) { 1 } else { 7 }
}
`,
      fn: "C91B4Scalar.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-b4-pipe-fold-rec",
      group: "domain",
      src: `module C91B4Rec
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if { a: q + q, b: q + q } == ([1] |> Array.fold(init: { a: q, b: q }, step: fn(ac, x) => { a: q + q, b: q })) { 1 } else { 7 }
}
`,
      fn: "C91B4Rec.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-b4-pipe-fold-gp",
      group: "domain",
      src: `module C91B4GP
level L1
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
      id: "domain/c91-b4-eq-rhs-call-leak",
      group: "domain",
      src: `module C91B4Leak
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn helper(n: Int) -> Int = {
  let q = D.from_int(n)
  if (q, q) == ([1] |> Array.fold(init: (q, q), step: fn(ac, x) => (q + q, q))) { 1 } else { 7 }
}
pub export fn main(n: Int) -> Int = if 0 == helper(n: n) { 1 } else { 2 }
`,
      fn: "C91B4Leak.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-b4-eq-rhs-call-lhs",
      group: "domain",
      src: `module C91B4LeakLhs
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn helper(n: Int) -> Int = {
  let q = D.from_int(n)
  if ([1] |> Array.fold(init: (q, q), step: fn(ac, x) => (q + q, q))) == (q, q) { 1 } else { 7 }
}
pub export fn main(n: Int) -> Int = if 0 == helper(n: n) { 1 } else { 2 }
`,
      fn: "C91B4LeakLhs.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c91-b4-arr-get-pipe-fold",
      group: "domain",
      src: `module C91B4ArrGetPipe
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = Array.get([{ a: q + q, b: q + q }, [1] |> Array.fold(init: { a: q, b: q + q }, step: fn(ac, x) => { a: q + q, b: q })], 1)
  if r.a > 10 { 2 } else { 0 }
}
`,
      fn: "C91B4ArrGetPipe.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c91-fuzz-p249-contains-block-try",
      group: "domain",
      src: `module Fuzz.P249
level L3
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub opaque type Pos = Int
  invariant self > 0
pub error E = | Boom
fn mk_p(x: Int) -> Pos = x
fn may(x: Int) -> Int fails { E } = { if x == 6 { fail E.Boom } else { x } }
pub export fn main(n: Int) -> Int uses {} = {
  let q = D.from_int(n)
  let p = mk_p(x: n)
  try {
    if (Array.contains)([1], {
      let _ = may(x: n)?
      p
    }) { 1 } else { 7 }
  } catch { Boom => 8, }
}
`,
      fn: "Fuzz.P249.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c91-rev-req-decbig-mul-div",
      group: "contracts",
      src: `module C91RevReqDecBig
level L1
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
    // Commit 92 — Opus 5.6 High Commit 91 Review Regressions (#1449)
    {
      id: "domain/c92-ob1-op-arr-int-bare",
      group: "domain",
      src: `module C92Ob1Bare
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
fn has(ps: Array(Pos), n: Int) -> Bool = Array.contains(ps, n)
pub export fn main(n: Int) -> Int = if has(ps: [1, 2, 6], n: n) { 1 } else { 7 }
`,
      fn: "C92Ob1Bare.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c92-ob1-op-arr-int-par",
      group: "domain",
      src: `module C92Ob1Par
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
fn has(ps: Array(Pos), n: Int) -> Bool = (Array.contains)(ps, n)
pub export fn main(n: Int) -> Int = if has(ps: [1, 2, 6], n: n) { 1 } else { 7 }
`,
      fn: "C92Ob1Par.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c92-ob1-op-arr-int-pipe",
      group: "domain",
      src: `module C92Ob1Pipe
level L1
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
      id: "domain/c92-ob1-op-arr-int-inv",
      group: "domain",
      src: `module C92Ob1Inv
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn has(ps: Array(Pos), n: Int) -> Bool = Array.contains(ps, n)
pub export fn main(n: Int) -> Int = if has(ps: [1, 2, 6], n: 0 - n) { 1 } else { 7 }
`,
      fn: "C92Ob1Inv.main",
      args: [vInt(6)],
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c92-ob1-op-arr-bool",
      group: "domain",
      src: `module C92Ob1Bool
level L1
realm shared
import Core.Array
pub opaque type OB = Bool
fn has(ps: Array(OB), b: Bool) -> Bool = Array.contains(ps, b)
pub export fn main(n: Int) -> Int = if has(ps: [true], b: true) { 1 } else { 7 }
`,
      fn: "C92Ob1Bool.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c92-ob1-op-arr-text",
      group: "domain",
      src: `module C92Ob1Text
level L1
realm shared
import Core.Array
pub opaque type OT = Text
fn has(ps: Array(OT), t: Text) -> Bool = Array.contains(ps, t)
pub export fn main(n: Int) -> Int = if has(ps: ["hi"], t: "hi") { 1 } else { 7 }
`,
      fn: "C92Ob1Text.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c92-ob1-pick-true-n-p",
      group: "domain",
      src: `module C92Ob1Pick
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
fn pick(c: Bool, a: x, b: x) -> x = if c { a } else { b }
pub export fn main(n: Int) -> Int = {
  let p: Pos = mk(n: n)
  if Array.contains([n], pick(c: true, a: n, b: p)) { 1 } else { 7 }
}
`,
      fn: "C92Ob1Pick.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c92-ob2-eq-rhs-closure",
      group: "domain",
      src: `module C92Ob2Clos
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let g = fn(k: Int) => {
    let _r = ([1] |> Array.fold(init: q, step: fn(a, x) => q + q))
    1
  }
  if 1 == g(1) { 1 } else { 0 }
}
`,
      fn: "C92Ob2Clos.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92-ob2-eq-rhs-block",
      group: "domain",
      src: `module C92Ob2Blk
level L1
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
level L1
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
      id: "domain/c92-ob3-lhs-pipe-fold-tup",
      group: "domain",
      src: `module C92Ob3LhsTup
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if ([1] |> Array.fold(init: (q, q), step: fn(a, x) => (q + q, q))) == (q + q, q) { 1 } else { 0 }
}
`,
      fn: "C92Ob3LhsTup.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92-ob3-lhs-pipe-fold-arr",
      group: "domain",
      src: `module C92Ob3LhsArr
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if ([1] |> Array.fold(init: [q], step: fn(a, x) => [q + q])) == [q + q] { 1 } else { 0 }
}
`,
      fn: "C92Ob3LhsArr.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "contracts/c92-ob3-rhs-dir-fold-inv",
      group: "contracts",
      src: `module C92Ob3RhsInv
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (q + q, q) == Array.fold([1], init: (q, q), invariant (i, a) => i >= 0, step: fn(a, x) => (q + q, q)) { 1 } else { 0 }
}
`,
      fn: "C92Ob3RhsInv.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92-ob3-rhs-dir-fold-s",
      group: "domain",
      src: `module C92Ob3RhsS
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if q + q == Array.fold([1], init: q, step: fn(a, x) => q + q) { 1 } else { 0 }
}
`,
      fn: "C92Ob3RhsS.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92-ob3-contains-pipe-s",
      group: "domain",
      src: `module C92Ob3CtPipeS
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if Array.contains([q + q], [1] |> Array.fold(init: q, step: fn(a, x) => q + q)) { 1 } else { 0 }
}
`,
      fn: "C92Ob3CtPipeS.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c92-ob4-push-eager-try",
      group: "domain",
      src: `module C92Ob4PushTry
level L1
realm shared
import Core.Array
pub error E = | Boom
pub domain D = Int in 0..=10
fn may(n: Int) -> Int fails E = fail Boom
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  try { Array.len((Array.push)([(q, 1)], (q + q, may(n: n)?))) } catch { Boom => 9 }
}
`,
      fn: "C92Ob4PushTry.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92-ob4-push-eager-div0",
      group: "domain",
      src: `module C92Ob4PushDiv0
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  Array.len((Array.push)([(q, 1)], (q + q, 1 / (n - n))))
}
`,
      fn: "C92Ob4PushDiv0.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92-ob4-set-eager-div0",
      group: "domain",
      src: `module C92Ob4SetDiv0
level L1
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
level L1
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
      id: "domain/c92-ob4-let-arr-d-set",
      group: "domain",
      src: `module C92Ob4LetSet
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _z: Array(D) = (Array.set)([q + q], 0, q)
  1
}
`,
      fn: "C92Ob4LetSet.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92-i5-try-catch-needle",
      group: "domain",
      src: `module C92I5TryCatch
level L1
realm shared
import Core.Array
pub error E = | Boom
pub opaque type Pos = Int
pub fn mk(n: Int) -> Pos = n
pub export fn main(n: Int) -> Int = {
  let p: Pos = mk(n: n)
  if Array.contains([n], try { fail Boom } catch { Boom => p }) { 1 } else { 7 }
}
`,
      fn: "C92I5TryCatch.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "multimod/c92-i5-pipe-pub-let",
      group: "multimod",
      files: {
        "src/Foo.tt": `module Foo
level L1
realm shared
pub let f: fn(Int, Int) -> Int = fn(a, b) => a * 10 + b
`,
        "src/Probe.tt": `module Probe
level L1
realm shared
import Foo
pub export fn main(n: Int) -> Int = n |> Foo.f(2)
`,
      },
      fn: "Probe.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    // Commit 92 — Astra 6.3 XHigh Commit 91 Review Regressions (#1455)
    {
      id: "contracts/c92-p06-req-dec53-div",
      group: "contracts",
      src: `module C92P06Dec53Div
level L1
realm shared
import Core.Decimal
pub export fn main(n: Int) -> Int
  requires {
    let a: Decimal53(2) = 1000000000000.00d
    let b: Decimal53(2) = 0.01d
    Decimal.div(a, divisor: b, to: 2, round: HalfEven) > a
  }
= 7
`,
      fn: "C92P06Dec53Div.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c92-p06-req-dec53-div-pipe",
      group: "contracts",
      src: `module C92P06Dec53DivP
level L1
realm shared
import Core.Decimal
pub export fn main(n: Int) -> Int
  requires {
    let a: Decimal53(2) = 1000000000000.00d
    let b: Decimal53(2) = 0.01d
    (a |> Decimal.div(divisor: b, to: 2, round: HalfEven)) > a
  }
= 7
`,
      fn: "C92P06Dec53DivP.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c92-p05-lhs-tup-wrap",
      group: "domain",
      src: `module C92P05TupWrap
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (([1] |> Array.fold(init: (q, q), step: fn(a, i) => (q + q, q))), 1) == ((q, q), 1) { 1 } else { 7 }
}
`,
      fn: "C92P05TupWrap.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92-p05-lhs-rec-wrap",
      group: "domain",
      src: `module C92P05RecWrap
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (([1] |> Array.fold(init: { a: q, b: q }, step: fn(a, i) => { a: q + q, b: q })), 1) == ({ a: q, b: q }, 1) { 1 } else { 7 }
}
`,
      fn: "C92P05RecWrap.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "contracts/c92-p05-lhs-rec-inv",
      group: "contracts",
      src: `module C92P05RecInv
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct S { a: D, b: D }
  invariant self.a >= 0
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (([1] |> Array.fold(init: { inner: S { a: q, b: q } }, step: fn(a, i) => { inner: S { a: q + q, b: q } })), 1) == ({ inner: S { a: q, b: q } }, 1) { 1 } else { 7 }
}
`,
      fn: "C92P05RecInv.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92-p04-id-rec-body",
      group: "domain",
      src: `module C92P04IdRecB
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub fn mk(n: Int) -> Pos = n
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let p: Pos = mk(n: n)
  if Array.contains([{ x: n }], id(v: { x: id(v: p) })) { 1 } else { 7 }
}
`,
      fn: "C92P04IdRecB.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c92-p04-id-rec-req",
      group: "contracts",
      src: `module C92P04IdRecR
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub fn mk(n: Int) -> Pos = n
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int
  requires {
    let p: Pos = mk(n: n)
    !(Array.contains([{ x: n }], id(v: { x: id(v: p) })))
  }
= 7
`,
      fn: "C92P04IdRecR.main",
      args: [vInt(6)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "contracts/c92-p04-id-rec-rev-req",
      group: "contracts",
      src: `module C92P04IdRecRev
level L1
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
      id: "contracts/c92-p04-id-rec-sc-ok",
      group: "contracts",
      src: `module C92P04IdRecSc
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub fn mk(n: Int) -> Pos = n
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int
  requires {
    let p: Pos = mk(n: n)
    !(Array.contains([{ x: n, y: 0 }], id(v: { x: id(v: p), y: 2 })))
  }
= 7
`,
      fn: "C92P04IdRecSc.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c92-p02-set-eq-body",
      group: "domain",
      src: `module C92P02SetB
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub fn mk(n: Int) -> Pos = n
pub export fn main(n: Int) -> Int = {
  let p: Pos = mk(n: n)
  if (Array.set)([1], 0, p) == [n] { 1 } else { 7 }
}
`,
      fn: "C92P02SetB.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c92-p02-push-eq-body",
      group: "domain",
      src: `module C92P02PushB
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub fn mk(n: Int) -> Pos = n
pub export fn main(n: Int) -> Int = {
  let p: Pos = mk(n: n)
  if (Array.push)([1], p) == [1, n] { 1 } else { 7 }
}
`,
      fn: "C92P02PushB.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c92-p02-get-add-body",
      group: "domain",
      src: `module C92P02GetAdd
level L1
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
      id: "contracts/c92-p02-set-eq-req",
      group: "contracts",
      src: `module C92P02SetR
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub fn mk(n: Int) -> Pos = n
pub export fn main(n: Int) -> Int
  requires {
    let p: Pos = mk(n: n)
    !((Array.set)([1], 0, p) == [n])
  }
= 7
`,
      fn: "C92P02SetR.main",
      args: [vInt(6)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "contracts/c92-p02-push-eq-req",
      group: "contracts",
      src: `module C92P02PushR
level L1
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
    {
      id: "contracts/c92-p02-set-ob-req",
      group: "contracts",
      src: `module C92P02SetOb
level L1
realm shared
import Core.Array
pub opaque type OB = Bool
pub fn mk(b: Bool) -> OB = b
pub export fn main(n: Int) -> Int
  requires {
    let b: OB = mk(b: true)
    !((Array.set)([true], 0, b) == [true])
  }
= 7
`,
      fn: "C92P02SetOb.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    // Commit 92 — Neon XHigh Commit 91 Review Regressions (#1458)
    {
      id: "contracts/c92-nb1-fold-inv-dec-div",
      group: "contracts",
      src: `module C92Nb1FoldDiv
level L1
realm shared
import Core.Array
import Core.Decimal
pub export fn main(n: Int) -> Int = {
  let a: Decimal53(2) = 1000000000000.00d
  let b: Decimal53(2) = 0.01d
  Array.fold([1], init: 1, invariant (i, ac) => Decimal.div(a, divisor: b, to: 2, round: HalfEven) > a, step: fn(ac, x) => ac)
}
`,
      fn: "C92Nb1FoldDiv.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c92-nb1-req-dec-div-calls",
      group: "contracts",
      src: `module C92Nb1ReqDiv
level L1
realm shared
import Core.Decimal
fn big_d() -> Decimal53(2) = 1000000000000.00d
fn small_d() -> Decimal53(2) = 0.01d
pub export fn main(n: Int) -> Int
  requires Decimal.div(big_d(), divisor: small_d(), to: 2, round: HalfEven) > big_d()
= 1
`,
      fn: "C92Nb1ReqDiv.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c92-nb2-wrap-rec-body",
      group: "domain",
      src: `module C92Nb2WrapRec
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub fn mk_p(n: Int) -> Pos = n
fn wrap_rec(x: a) -> { v: a } = { v: x }
pub export fn main(n: Int) -> Int = if Array.contains([{ v: 1 }], wrap_rec(x: mk_p(n: 1))) { 1 } else { 7 }
`,
      fn: "C92Nb2WrapRec.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c92-nb2-wrap-rec-req",
      group: "contracts",
      src: `module C92Nb2WrapRecR
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub fn mk_p(n: Int) -> Pos = n
fn wrap_rec(x: a) -> { v: a } = { v: x }
pub export fn main(n: Int) -> Int
  requires !Array.contains([{ v: 1 }], wrap_rec(x: mk_p(n: 1)))
= 7
`,
      fn: "C92Nb2WrapRecR.main",
      args: [vInt(6)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "domain/c92-nb2-wrap-tup-body",
      group: "domain",
      src: `module C92Nb2WrapTup
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub fn mk_p(n: Int) -> Pos = n
fn wrap_tup(x: a) -> (a, Int) = (x, 0)
pub export fn main(n: Int) -> Int = if Array.contains([(1, 0)], wrap_tup(x: mk_p(n: 1))) { 1 } else { 7 }
`,
      fn: "C92Nb2WrapTup.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c92-nb2-wrap-tup-req",
      group: "contracts",
      src: `module C92Nb2WrapTupR
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub fn mk_p(n: Int) -> Pos = n
fn wrap_tup(x: a) -> (a, Int) = (x, 0)
pub export fn main(n: Int) -> Int
  requires !Array.contains([(1, 0)], wrap_tup(x: mk_p(n: 1)))
= 7
`,
      fn: "C92Nb2WrapTupR.main",
      args: [vInt(6)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "domain/c92-nb2-dir-tup-lit-body",
      group: "domain",
      src: `module C92Nb2DirTup
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub fn mk_p(n: Int) -> Pos = n
pub export fn main(n: Int) -> Int = if (Array.contains)([(1, 2)], (mk_p(n: 1), 2)) { 1 } else { 7 }
`,
      fn: "C92Nb2DirTup.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c92-nb2-id-wrap-rec-req",
      group: "contracts",
      src: `module C92Nb2IdWrapRec
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub fn mk_p(n: Int) -> Pos = n
fn id(v: a) -> a = v
fn wrap_rec(x: a) -> { v: a } = { v: x }
pub export fn main(n: Int) -> Int
  requires !Array.contains([{ v: 1 }], id(v: wrap_rec(x: mk_p(n: 1))))
= 7
`,
      fn: "C92Nb2IdWrapRec.main",
      args: [vInt(6)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "contracts/c92-nb2-id-wrap-tup-req",
      group: "contracts",
      src: `module C92Nb2IdWrapTup
level L1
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
      id: "contracts/c92-nb3-eq-blk-fold-inv",
      group: "contracts",
      src: `module C92Nb3BlkFold
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if 0 == {
    let _y = [1] |> Array.fold(init: q, invariant (i, ac) => i >= 0, step: fn(a, i) => q + q)
    0
  } { 1 } else { 7 }
}
`,
      fn: "C92Nb3BlkFold.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92-nb4-mk-set",
      group: "domain",
      src: `module C92Nb4MkSet
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Array(D) = {
  let q = D.from_int(n)
  (Array.set)([q + q], 99, q)
}
`,
      fn: "C92Nb4MkSet.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92-nb4-mk-slc",
      group: "domain",
      src: `module C92Nb4MkSlc
level L1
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
level L1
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
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Array(Int32) = (Array.push)([1], 2)
`,
      fn: "C92Nb4Mk1.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "array/c92-nb4-mk2-i32-set",
      group: "array",
      src: `module C92Nb4Mk2
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Array(Int32) = (Array.set)([1], 0, 2)
`,
      fn: "C92Nb4Mk2.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "array/c92-nb4-mk3-i32-concat",
      group: "array",
      src: `module C92Nb4Mk3
level L1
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
level L1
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
level L1
realm shared
pub let len: fn(Array(Int)) -> Int = fn(xs) => 999
pub let foo: fn(Int) -> Int = fn(x) => x + 1
`,
        "src/Probe.tt": `module Probe
level L1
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
    {
      id: "multimod/c92-nb5-arr-len-call",
      group: "multimod",
      files: {
        "src/Array.tt": `module Array
level L1
realm shared
pub let len: fn(Array(Int)) -> Int = fn(xs) => 999
pub let foo: fn(Int) -> Int = fn(x) => x + 1
`,
        "src/Probe.tt": `module Probe
level L1
realm shared
import Core.Array
import Array
pub export fn main(n: Int) -> Int = [1, 2] |> Array.len()
`,
      },
      fn: "Probe.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "multimod/c92-nb5-arr-foo-call",
      group: "multimod",
      files: {
        "src/Array.tt": `module Array
level L1
realm shared
pub let len: fn(Array(Int)) -> Int = fn(xs) => 999
pub let foo: fn(Int) -> Int = fn(x) => x + 1
`,
        "src/Probe.tt": `module Probe
level L1
realm shared
import Core.Array
import Array
pub export fn main(n: Int) -> Int = n |> Array.foo()
`,
      },
      fn: "Probe.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "multimod/c92-nb5-arr-foo-bare",
      group: "multimod",
      files: {
        "src/Array.tt": `module Array
level L1
realm shared
pub let len: fn(Array(Int)) -> Int = fn(xs) => 999
pub let foo: fn(Int) -> Int = fn(x) => x + 1
`,
        "src/Probe.tt": `module Probe
level L1
realm shared
import Core.Array
import Array
pub export fn main(n: Int) -> Int = n |> Array.foo
`,
      },
      fn: "Probe.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    // Commit 92 — `@reviewer` Audit Fixes (`#1466`)
    {
      id: "domain/c92r2-o1-pick-false-body",
      group: "domain",
      src: `module C92R2PickFB
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn pick(c: Bool, a: x, b: x) -> x = if c { a } else { b }
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([1], pick(c: false, a: 1, b: p))
}
`,
      fn: "C92R2PickFB.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c92r2-o1-pick-true-body",
      group: "domain",
      src: `module C92R2PickTB
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn pick(c: Bool, a: x, b: x) -> x = if c { a } else { b }
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([1], pick(c: true, a: 1, b: p))
}
`,
      fn: "C92R2PickTB.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c92r2-o1-pick-false-req",
      group: "contracts",
      src: `module C92R2PickFR
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn pick(c: Bool, a: x, b: x) -> x = if c { a } else { b }
pub export fn main(n: Int) -> Int
  requires {
    let p: Pos = 1
    Array.contains([1], pick(c: false, a: 1, b: p))
  }
= n
`,
      fn: "C92R2PickFR.main",
      args: [vInt(6)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "contracts/c92r2-o1-pick-true-req",
      group: "contracts",
      src: `module C92R2PickTR
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn pick(c: Bool, a: x, b: x) -> x = if c { a } else { b }
pub export fn main(n: Int) -> Int
  requires {
    let p: Pos = 1
    Array.contains([1], pick(c: true, a: 1, b: p))
  }
= n
`,
      fn: "C92R2PickTR.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c92r2-o2-eq-match-scrut",
      group: "domain",
      src: `module C92R2MatchS
level L1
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
      id: "contracts/c92r2-o2-eq-match-inv",
      group: "contracts",
      src: `module C92R2MatchInv
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if 1 == (match ([1] |> Array.fold(init: q, invariant (i, ac) => i >= 0, step: fn(a, x) => q + q)) { 0 => 0, _ => 1 }) { 1 } else { 7 }
}
`,
      fn: "C92R2MatchInv.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92r2-o2-eq-tup-elem",
      group: "domain",
      src: `module C92R2TupEl
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if 1 == ([1] |> Array.fold(init: q, step: fn(a, x) => q + q), 1).1 { 1 } else { 7 }
}
`,
      fn: "C92R2TupEl.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92r2-o2-eq-bin-left",
      group: "domain",
      src: `module C92R2BinL
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if 1 == (([1] |> Array.fold(init: q, step: fn(a, x) => q + q)) - 11) { 1 } else { 7 }
}
`,
      fn: "C92R2BinL.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c92r2-p02-set-eq-var",
      group: "domain",
      src: `module C92R2SetV
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  let a = (Array.set)([1], 0, p)
  a == [1]
}
`,
      fn: "C92R2SetV.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c92r2-p02-push-eq-var",
      group: "domain",
      src: `module C92R2PushV
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  let a = (Array.push)([1], p)
  a == [1, 1]
}
`,
      fn: "C92R2PushV.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c92r2-p02-set-eq-var-req",
      group: "contracts",
      src: `module C92R2SetVR
level L1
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
      id: "contracts/c92r2-p02-push-eq-var-req",
      group: "contracts",
      src: `module C92R2PushVR
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Int
  requires {
    let p: Pos = 1
    let a = (Array.push)([1], p)
    !(a == [1, 1])
  }
= n
`,
      fn: "C92R2PushVR.main",
      args: [vInt(6)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "domain/c92r2-p02-set-contains-var",
      group: "domain",
      src: `module C92R2SetCtV
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  let a = (Array.set)([1], 0, p)
  Array.contains(a, 1)
}
`,
      fn: "C92R2SetCtV.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c92r2-p02-get-add-var",
      group: "domain",
      src: `module C92R2GetAddV
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Int = {
  let p: Pos = 1
  let a = (Array.set)([1], 0, p)
  Array.get(a, 0) + 1
}
`,
      fn: "C92R2GetAddV.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c92r3-tc404040-psum-inv",
      group: "contracts",
      src: `module C92R3PsumInv
level L1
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
    // Commit 93 — Opus 5.6 High Commit 92 (`b255cc4`) Review Regressions (`#1475`)
    {
      id: "domain/c93-ob1-eq-rhs-tup-fold",
      group: "domain",
      src: `module C93Ob1Tup
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (q + q, 1) == ([1] |> Array.fold(init: q, step: fn(a, x) => a + a), 1) { 1 } else { 0 }
}
`,
      fn: "C93Ob1Tup.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93-ob1-eq-rhs-id-fold",
      group: "domain",
      src: `module C93Ob1Id
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if q + q == id(v: [1] |> Array.fold(init: q, step: fn(a, x) => a + a)) { 1 } else { 0 }
}
`,
      fn: "C93Ob1Id.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93-ob1-eq-rhs-arr-fold",
      group: "domain",
      src: `module C93Ob1Arr
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if [q + q] == [[1] |> Array.fold(init: q, step: fn(a, x) => a + a)] { 1 } else { 0 }
}
`,
      fn: "C93Ob1Arr.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93-ob1-eq-rhs-rec-fold",
      group: "domain",
      src: `module C93Ob1Rec
level L1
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
      id: "domain/c93-ob1-eq-rhs-var-fold",
      group: "domain",
      src: `module C93Ob1Var
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub type O(a) = | S(a)
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if S(q + q) == S([1] |> Array.fold(init: q, step: fn(a, x) => a + a)) { 1 } else { 0 }
}
`,
      fn: "C93Ob1Var.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93-ob1-eq-rhs-add-fold",
      group: "domain",
      src: `module C93Ob1Add
level L1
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
      id: "domain/c93-ob1-eq-rhs-proj-fold",
      group: "domain",
      src: `module C93Ob1Proj
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if 1 == ([1] |> Array.fold(init: q, step: fn(a, x) => q + q), 1).1 { 1 } else { 0 }
}
`,
      fn: "C93Ob1Proj.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c93-ob1-eq-rhs-sub-fold",
      group: "domain",
      src: `module C93Ob1Sub
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if 1 == (([1] |> Array.fold(init: q, step: fn(a, x) => q + q)) - 11) { 1 } else { 0 }
}
`,
      fn: "C93Ob1Sub.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c93-ob2-contains-len-fold",
      group: "domain",
      src: `module C93Ob2Len
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if Array.contains([1], Array.len([[1] |> Array.fold(init: q, step: fn(a, x) => a + a)])) { 1 } else { 0 }
}
`,
      fn: "C93Ob2Len.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c93-ob2-contains-eq-fold",
      group: "domain",
      src: `module C93Ob2Eq
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if Array.contains([true], 1 == ([1] |> Array.fold(init: q, step: fn(a, x) => a + a))) { 1 } else { 0 }
}
`,
      fn: "C93Ob2Eq.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c93-ob2-contains-match-fold",
      group: "domain",
      src: `module C93Ob2Match
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if Array.contains([1], (match ([1] |> Array.fold(init: q, step: fn(a, x) => a + a)) { 0 => 0, _ => 1 })) { 1 } else { 0 }
}
`,
      fn: "C93Ob2Match.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "contracts/c93-s-scalar-inv-fold-rhs",
      group: "contracts",
      src: `module C93SInvRhs
level L1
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
      id: "domain/c93-s-push-eq-push-self",
      group: "domain",
      src: `module C93SPush2
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = n
  (Array.push)([n], p) == (Array.push)([n], p)
}
`,
      fn: "C93SPush2.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93-s-set-eq-set-self",
      group: "domain",
      src: `module C93SSet2
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = n
  (Array.set)([n], 0, p) == (Array.set)([n], 0, p)
}
`,
      fn: "C93SSet2.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c93-s-req-id-p-eq-p",
      group: "contracts",
      src: `module C93SIdEq
level L1
realm shared
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int
  requires {
    let p: Pos = n
    id(v: p) == p
  }
= n
`,
      fn: "C93SIdEq.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93-s-contains-pick-false-inv",
      group: "domain",
      src: `module C93SPickFInv
level L1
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
      id: "domain/c93-s-contains-pick-true-inv",
      group: "domain",
      src: `module C93SPickTInv
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn pick(c: Bool, a: x, b: x) -> x = if c { a } else { b }
pub export fn main(n: Int) -> Int = {
  let p: Pos = n
  if Array.contains([p], pick(c: true, a: 0 - n, b: p)) { 1 } else { 0 }
}
`,
      fn: "C93SPickTInv.main",
      args: [vInt(6)],
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c93-s-push-id-p-eq",
      group: "domain",
      src: `module C93SPushId
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Bool = {
  let p: Pos = n
  (Array.push)([1], id(v: p)) == [1, 6]
}
`,
      fn: "C93SPushId.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c93-s-wrap-adt-req",
      group: "contracts",
      src: `module C93SWrapSReq
level L1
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
    {
      id: "domain/c93-s-wrap-adt-body",
      group: "domain",
      src: `module C93SWrapSB
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub type O(a) = | S(a)
fn wrap_s(x: a) -> O(a) = S(x)
pub export fn main(n: Int) -> Bool = {
  let p: Pos = n
  Array.contains([S(1)], wrap_s(x: p))
}
`,
      fn: "C93SWrapSB.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    // Commit 93 — Astra 6.3 XHigh & Neon XHigh Commit 92 (`b255cc4`) Review Regressions (`#1480`)
    {
      id: "multimod/c93b-nb1-pipe-let-fail",
      group: "multimod",
      files: {
        "src/Foo.tt": `module Foo
level L1
realm shared
pub error E = | Boom
pub let f: fn(Int) -> Int fails E = fn(x) => fail Boom
`,
        "src/Probe.tt": `module Probe
level L1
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
      id: "domain/c93b-p01-push-single-eval",
      group: "domain",
      src: `module C93BP01PushOnce
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Int = {
  let p: Pos = n
  let xs = Array.build(fn(b) => {
    let a = (Array.push)([1], {
      b.push(n)
      p
    })
    let _ok = a == [1, n]
    ()
  })
  Array.len(xs)
}
`,
      fn: "C93BP01PushOnce.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-p01-set-single-eval",
      group: "domain",
      src: `module C93BP01SetOnce
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Int = {
  let p: Pos = n
  let xs = Array.build(fn(b) => {
    let a = (Array.set)([1], 0, {
      b.push(n)
      p
    })
    let _ok = a == [n]
    ()
  })
  Array.len(xs)
}
`,
      fn: "C93BP01SetOnce.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-p03-contains-var-p",
      group: "domain",
      src: `module C93BP03CtAP
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = n
  let a = (Array.push)([1], p)
  Array.contains(a, p)
}
`,
      fn: "C93BP03CtAP.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-p03-contains-var-raw",
      group: "domain",
      src: `module C93BP03CtARaw
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = n
  let a = (Array.push)([1], p)
  Array.contains(a, n)
}
`,
      fn: "C93BP03CtARaw.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-p03-contains-inline-p",
      group: "domain",
      src: `module C93BP03CtInlP
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = n
  Array.contains((Array.push)([1], p), p)
}
`,
      fn: "C93BP03CtInlP.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-p03-contains-inline-raw",
      group: "domain",
      src: `module C93BP03CtInlRaw
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = n
  Array.contains((Array.set)([1], 0, p), 1)
}
`,
      fn: "C93BP03CtInlRaw.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-p03-chain-push-eq",
      group: "domain",
      src: `module C93BP03ChainEq
level L1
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
      id: "domain/c93b-p03-get-eq",
      group: "domain",
      src: `module C93BP03GetEq
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  let a = (Array.set)([1], 0, p)
  Array.get(a, 0) == 1
}
`,
      fn: "C93BP03GetEq.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-p03-id-arr-eq",
      group: "domain",
      src: `module C93BP03IdAEq
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  let a = (Array.set)([1], 0, p)
  id(v: a) == [1]
}
`,
      fn: "C93BP03IdAEq.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c93b-p03-rev-push-req",
      group: "contracts",
      src: `module C93BP03RevPush
level L1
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
level L1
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
level L1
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
      id: "domain/c93b-p04-id-tup-id-p",
      group: "domain",
      src: `module C93BP04IdTupIdP
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([(1, 2)], id(v: (id(v: p), 2)))
}
`,
      fn: "C93BP04IdTupIdP.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-nb6-contains-pick-dbv",
      group: "domain",
      src: `module C93BNb6PickDbv
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn pick(c: Bool, a: x, b: x) -> x = if c { a } else { b }
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.contains([q], pick(c: true, a: q, b: q + q))
}
`,
      fn: "C93BNb6PickDbv.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "contracts/c93b-p08-req-id-neg",
      group: "contracts",
      src: `module C93BP08ReqIdNeg
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int
  requires {
    let p: Pos = n
    !Array.contains([p], id(v: 0 - n))
  }
= n
`,
      fn: "C93BP08ReqIdNeg.main",
      args: [vInt(6)],
      expectTrapKind: "ContractTypeMismatch",
    },
    {
      id: "domain/c93b-p08-first-neg-inv",
      group: "domain",
      src: `module C93BP08FirstNeg
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn first(x: a, y: a) -> a = x
pub export fn main(n: Int) -> Bool = {
  let p: Pos = n
  Array.contains([p], first(x: p, y: 0 - n))
}
`,
      fn: "C93BP08FirstNeg.main",
      args: [vInt(6)],
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c93b-nb5-pipe-first",
      group: "domain",
      src: `module C93BNb5PipeFirst
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn first(x: a, y: a) -> a = x
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([1], p |> first(y: 1))
}
`,
      fn: "C93BNb5PipeFirst.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-nb5-pipe-pick",
      group: "domain",
      src: `module C93BNb5PipePick
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn pick(c: Bool, a: x, b: x) -> x = if c { a } else { b }
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([1], false |> pick(a: 1, b: p))
}
`,
      fn: "C93BNb5PipePick.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-p05-id-pick-true",
      group: "domain",
      src: `module C93BP05IdPickT
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
fn pick(c: Bool, a: x, b: x) -> x = if c { a } else { b }
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([1], id(v: pick(c: true, a: p, b: 1)))
}
`,
      fn: "C93BP05IdPickT.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-p05-wrap-rec-pick-false",
      group: "domain",
      src: `module C93BP05WrapRecPickF
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn pick(c: Bool, a: x, b: x) -> x = if c { a } else { b }
fn wrap_rec(x: a) -> { v: a } = { v: x }
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([{ v: 1 }], wrap_rec(x: pick(c: false, a: 1, b: p)))
}
`,
      fn: "C93BP05WrapRecPickF.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-p05-wrap-rec-pick-true",
      group: "domain",
      src: `module C93BP05WrapRecPickT
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn pick(c: Bool, a: x, b: x) -> x = if c { a } else { b }
fn wrap_rec(x: a) -> { v: a } = { v: x }
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([{ v: 1 }], wrap_rec(x: pick(c: true, a: 1, b: p)))
}
`,
      fn: "C93BP05WrapRecPickT.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-p05-wrap-tup-pick-false",
      group: "domain",
      src: `module C93BP05WrapTupPickF
level L1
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
      id: "domain/c93b-p05-wrap-arr-pick-false",
      group: "domain",
      src: `module C93BP05WrapArrPickF
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn pick(c: Bool, a: x, b: x) -> x = if c { a } else { b }
fn wrap_arr(x: a) -> Array(a) = [x]
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([[1]], wrap_arr(x: pick(c: false, a: 1, b: p)))
}
`,
      fn: "C93BP05WrapArrPickF.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-p05-id-rec-pick-false",
      group: "domain",
      src: `module C93BP05IdRecPickF
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
fn pick(c: Bool, a: x, b: x) -> x = if c { a } else { b }
pub export fn main(n: Int) -> Bool = {
  let p: Pos = 1
  Array.contains([{ x: 1 }], id(v: { x: pick(c: false, a: 1, b: p) }))
}
`,
      fn: "C93BP05IdRecPickF.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c93b-p05-try-catch-opaque",
      group: "domain",
      src: `module C93BP05TryOp
level L1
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
      id: "domain/c93b-nb4-slice-nonlit-1",
      group: "domain",
      src: `module C93BNb4Slice1
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Array(D) = {
  let q = D.from_int(n)
  let xs = [q + q, q]
  (Array.slice)(xs, 1, 2)
}
`,
      fn: "C93BNb4Slice1.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c93b-nb4-slice-nonlit-99",
      group: "domain",
      src: `module C93BNb4Slice99
level L1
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
      id: "domain/c93b-p06-mixed-lhs-fold",
      group: "domain",
      src: `module C93BP06MixLhs
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  if (([1] |> Array.fold(init: (q, q + q), step: fn(a, i) => (q + q, q))), 1) == ((q, q), 1) { 1 } else { 7 }
}
`,
      fn: "C93BP06MixLhs.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    // =========================================================================
    // Commit 94 (`#1493`, `#1496`, `#1498`): Opus/Astra/Neon C93 regressions
    // =========================================================================
    {
      id: "domain/c94-b1-div-first-eq",
      group: "domain",
      src: `module C94B1DivFirst
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn div_first(v: a, n: Int) -> a = { let _q = 1 / n
 v }
pub export fn main(n: Int) -> Bool = {
  let p: Pos = n
  let a = (Array.push)([1], p)
  div_first(v: a, n: 0) == [1]
}
`,
      fn: "C94B1DivFirst.main",
      args: [vInt(2)],
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c94-b1-first2-fail",
      group: "domain",
      src: `module C94B1First2Fail
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub error E = | Boom
fn may(n: Int) -> Int fails { E } = { if n > 5 { fail E.Boom } else { n } }
fn first2(a: a, b: b) -> a = a
pub export fn main(n: Int) -> Bool fails { E } = {
  let p: Pos = 2
  let a = (Array.push)([1], p)
  first2(a: a, b: may(n: n)?) == [1]
}
`,
      fn: "C94B1First2Fail.main",
      args: [vInt(6)],
      expectStatus: "fail",
    },
    {
      id: "domain/c94-b1-req-drop",
      group: "domain",
      src: `module C94B1ReqDrop
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn chk(x: a, y: Int) -> a
  requires y > 0
= x
pub export fn main(n: Int) -> Bool = {
  let p: Pos = n
  let a = (Array.push)([1], p)
  chk(x: a, y: 0) == [1]
}
`,
      fn: "C94B1ReqDrop.main",
      args: [vInt(2)],
      expectTrapKind: "PreconditionViolation",
    },
    {
      id: "domain/c94-b1-sibling-eff",
      group: "domain",
      src: `module C94B1SibEff
level L1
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
      id: "domain/c94-b1-pipe-div",
      group: "domain",
      src: `module C94B1PipeDiv
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn div_first(v: a, n: Int) -> a = { let _q = 1 / n
 v }
pub export fn main(n: Int) -> Bool = {
  let p: Pos = n
  let a = (Array.push)([1], p)
  (a |> div_first(n: 0)) == [1]
}
`,
      fn: "C94B1PipeDiv.main",
      args: [vInt(2)],
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c94-b1-contains-div",
      group: "domain",
      src: `module C94B1ContDiv
level L1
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
      id: "domain/c94-b1-id-a-eq-false",
      group: "domain",
      src: `module C94B1IdAEq
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Bool = {
  let p: Pos = n
  let a = (Array.push)([1], p)
  id(v: a) == [1]
}
`,
      fn: "C94B1IdAEq.main",
      args: [vInt(2)],
      expectStatus: "ok",
    },
    {
      id: "domain/c94-b2-let-id-push-1x",
      group: "domain",
      src: `module C94B2IdPush
level L1
realm shared
import Core.Array
import Core.ArrayBuilder
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let p: Pos = n
  Array.len(Array.build(fn(b) => {
    let _a = id(v: (Array.push)([1], { b.push(n)
 p }))
  }))
}
`,
      fn: "C94B2IdPush.main",
      args: [vInt(2)],
      expectStatus: "ok",
    },
    {
      id: "domain/c94-b2-let-pipe-id-1x",
      group: "domain",
      src: `module C94B2PipeId
level L1
realm shared
import Core.Array
import Core.ArrayBuilder
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let p: Pos = n
  Array.len(Array.build(fn(b) => {
    let _a = (Array.push)([1], { b.push(n)
 p }) |> id()
  }))
}
`,
      fn: "C94B2PipeId.main",
      args: [vInt(2)],
      expectStatus: "ok",
    },
    {
      id: "domain/c94-b2-let-first2-1x",
      group: "domain",
      src: `module C94B2First2
level L1
realm shared
import Core.Array
import Core.ArrayBuilder
pub opaque type Pos = Int
  invariant self > 0
fn first2(a: a, b: b) -> a = a
pub export fn main(n: Int) -> Int = {
  let p: Pos = n
  Array.len(Array.build(fn(b) => {
    let _a = first2(
      a: (Array.push)([1], { b.push(n)
 p }),
      b: 0,
    )
  }))
}
`,
      fn: "C94B2First2.main",
      args: [vInt(2)],
      expectStatus: "ok",
    },
    {
      id: "domain/c94-b2-let-id-set-1x",
      group: "domain",
      src: `module C94B2IdSet
level L1
realm shared
import Core.Array
import Core.ArrayBuilder
pub opaque type Pos = Int
  invariant self > 0
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let p: Pos = n
  Array.len(Array.build(fn(b) => {
    let _a = id(
      v: (Array.set)([1], 0, { b.push(n)
 p }),
    )
  }))
}
`,
      fn: "C94B2IdSet.main",
      args: [vInt(2)],
      expectStatus: "ok",
    },
    {
      id: "domain/c94-b3-ct-first2-try",
      group: "domain",
      src: `module C94B3First2Try
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub error E = | Boom
fn may(n: Int) -> Int fails { E } = { if n > 5 { fail E.Boom } else { n } }
fn first2(a: a, b: b) -> a = a
pub export fn main(n: Int) -> Int = {
  let p: Pos = 2
  try {
    if Array.contains([1], first2(a: p, b: may(n: n)?)) { 1 } else { 2 }
  } catch {
    Boom => 77,
  }
}
`,
      fn: "C94B3First2Try.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c94-b3-ct-id-blk-try",
      group: "domain",
      src: `module C94B3IdBlkTry
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub error E = | Boom
fn may(n: Int) -> Int fails { E } = { if n > 5 { fail E.Boom } else { n } }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let p: Pos = 2
  try {
    if Array.contains([1], id(v: { let _z = may(n: n)?
 p })) { 1 } else { 2 }
  } catch {
    Boom => 77,
  }
}
`,
      fn: "C94B3IdBlkTry.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c94-b3-ct-id-if-try",
      group: "domain",
      src: `module C94B3IdIfTry
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub error E = | Boom
fn may(n: Int) -> Int fails { E } = { if n > 5 { fail E.Boom } else { n } }
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Int = {
  let p: Pos = 2
  try {
    if Array.contains([1], id(v: if n > 5 { let _z = may(n: n)?
 p } else { p })) { 1 } else { 2 }
  } catch {
    Boom => 77,
  }
}
`,
      fn: "C94B3IdIfTry.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c94-b3-ct-wrap-first2",
      group: "domain",
      src: `module C94B3WrapFirst2
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub error E = | Boom
fn may(n: Int) -> Int fails { E } = { if n > 5 { fail E.Boom } else { n } }
fn first2(a: a, b: b) -> a = a
fn wrap_rec(x: a, y: Int) -> { x: a, y: Int } = { x: x, y: y }
pub export fn main(n: Int) -> Int = {
  let p: Pos = 2
  try {
    if Array.contains([{ x: 1, y: 0 }], wrap_rec(x: first2(a: p, b: may(n: n)?), y: 0)) { 1 } else { 2 }
  } catch {
    Boom => 77,
  }
}
`,
      fn: "C94B3WrapFirst2.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c94-b3-ct-pipe-pick",
      group: "domain",
      src: `module C94B3PipePick
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub error E = | Boom
fn may(n: Int) -> Int fails { E } = { if n > 5 { fail E.Boom } else { n } }
fn pick(cond: Bool, a: a, b: a) -> a = if cond { a } else { b }
pub export fn main(n: Int) -> Int = {
  let p: Pos = 2
  try {
    if Array.contains([1], false |> pick(a: may(n: n)?, b: p)) { 1 } else { 2 }
  } catch {
    Boom => 77,
  }
}
`,
      fn: "C94B3PipePick.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c94-b4-get-oob-before-q",
      group: "domain",
      src: `module C94B4GetOob
level L1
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
level L1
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
      id: "domain/c94-b5-q-arr-get-fold",
      group: "domain",
      src: `module C94B5QArrGet
level L1
realm shared
import Core.Array
pub domain Q = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = Q.from_int(n)
  q == Array.get([[1] |> Array.fold(init: q, step: fn(a, x) => a + a)], 0)
}
`,
      fn: "C94B5QArrGet.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "domain/c94-b5-lit-arr-get-fold-trap",
      group: "domain",
      src: `module C94B5LitArrGet
level L1
realm shared
import Core.Array
pub domain Q = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = Q.from_int(n)
  1 == Array.get([[1] |> Array.fold(init: q, step: fn(a, x) => a + a)], 0)
}
`,
      fn: "C94B5LitArrGet.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "errors/c94-neon-c93-b1-pipe-local-fail",
      group: "errors",
      src: `module C94NeonB1Fail
level L1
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
      id: "errors/c94-neon-c93-b1-pipe-local-add",
      group: "errors",
      src: `module C94NeonB1Add
level L1
realm shared
pub error E = | Boom
pub export fn main(n: Int) -> Int = try {
  let g: fn(Int) -> Int fails { E } = fn(x) => if x < 0 { fail E.Boom } else { x }
  (n |> g()) + 1
} catch {
  Boom => 99,
}
`,
      fn: "C94NeonB1Add.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c94-neon-c93-b2-req-helper",
      group: "contracts",
      src: `module C94NeonB2Req
level L1
realm shared
pub error E = | Boom
fn boom(n: Int) -> Int fails { E } = { if n < 0 { fail E.Boom } else { n } }
fn helper(n: Int) -> Int = try {
  let _y = boom(n: n)
  42
} catch {
  Boom => 99,
}
pub export fn main(n: Int) -> Int
  requires helper(n: n) == 42
= n + 10
`,
      fn: "C94NeonB2Req.main",
      args: [vInt(-1)],
      expectTrapKind: "PreconditionViolation",
    },
    {
      id: "domain/c94-neon-c93-b3-contains-fold-inv",
      group: "domain",
      src: `module C94NeonB3FoldInv
level L1
realm shared
import Core.Array
pub domain Q = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = Q.from_int(n)
  if Array.contains([q], Array.fold([0, 1], init: q, invariant (i, a) => i >= 0, step: fn(a, i) => if i == 0 { q + q } else { q })) { 1 } else { 2 }
}
`,
      fn: "C94NeonB3FoldInv.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c94-neon-c93-b4-f-dom-fold",
      group: "domain",
      src: `module C94NeonB4FDom
level L1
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
level L1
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
      id: "domain/c94-neon-c93-b5-pipe-order",
      group: "domain",
      src: `module C94NeonB5PipeOrd
level L1
realm shared
import Core.Array
import Core.ArrayBuilder
pub opaque type Pos = Int
  invariant self > 0
fn pick(cond: Bool, a: a, b: a) -> a = if cond { a } else { b }
pub export fn main(n: Int) -> Int = {
  let p: Pos = n
  let out = Array.build(fn(b) => {
    let _ = Array.contains([1], { b.push(1)
 false } |> pick(a: { b.push(2)
 1 }, b: p,))
  })
  Array.get(out, 0) * 10 + Array.get(out, 1)
}
`,
      fn: "C94NeonB5PipeOrd.main",
      args: [vInt(2)],
      expectStatus: "ok",
    },
    {
      id: "errors/c94-rev-itry-contains-first2",
      group: "errors",
      src: `module C94RevItryFirst2
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub error E = | Boom
fn boom(n: Int) -> Int fails { E } = { if n < 0 { fail E.Boom } else { n } }
fn first2(a: a, b: b) -> a = a
pub export fn main(n: Int) -> Int = {
  let p: Pos = 2
  try {
    if Array.contains([1], first2(a: p, b: boom(n: n))) { 1 } else { 2 }
  } catch {
    E.Boom => 77,
  }
}
`,
      fn: "C94RevItryFirst2.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c94-rev-itry-contains-req-helper",
      group: "contracts",
      src: `module C94RevItryReq
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub error E = | Boom
fn boom(n: Int) -> Int fails { E } = { if n < 0 { fail E.Boom } else { n } }
fn first2(a: a, b: b) -> a = a
fn h(n: Int) -> Int = {
  let p: Pos = 2
  try {
    if Array.contains([1], first2(a: p, b: boom(n: n))) { 1 } else { 2 }
  } catch {
    E.Boom => 77,
  }
}
pub export fn main(n: Int) -> Int
  requires h(n: n) == 1
= n + 10
`,
      fn: "C94RevItryReq.main",
      args: [vInt(-1)],
      expectTrapKind: "PreconditionViolation",
    },
    {
      id: "contracts/c94-rev-itry-contains-wrap-rec-match",
      group: "contracts",
      src: `module C94RevItryWrapMatch
level L1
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
level L1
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
level L1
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
    // =========================================================================
    // Commit 95 (`#1518`): Astra Commit 94 P0.1–P0.6 regressions
    // =========================================================================
    {
      id: "domain/c95-p01-pipe-arr-get-fold-dbv",
      group: "domain",
      src: `module C95P01PipeGet
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  q == ([[1] |> Array.fold(init: q, step: fn(a, i) => a + a)] |> Array.get(0))
}
`,
      fn: "C95P01PipeGet.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c95-p01-paren-arr-get-fold-dbv",
      group: "domain",
      src: `module C95P01ParenGet
level L1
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
level L1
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
      id: "domain/c95-p02-fst-x-y-fold-dbv",
      group: "domain",
      src: `module C95P02Fst
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn fst(x: a, y: b) -> a = x
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  q == fst(x: q, y: [0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q }))
}
`,
      fn: "C95P02Fst.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c95-p02-pipe-id-fold-dbv",
      group: "domain",
      src: `module C95P02PipeId
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn id(x: a) -> a = x
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  q == ([0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q }) |> id())
}
`,
      fn: "C95P02PipeId.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c95-p02-paren-contains-fold-dbv",
      group: "domain",
      src: `module C95P02ParCont
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  (Array.contains)([q], [0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q }))
}
`,
      fn: "C95P02ParCont.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c95-p05-contains-id-direct-fold-dbv",
      group: "domain",
      src: `module C95P05ContIdG
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn id(x: a) -> a = x
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.contains([q], id(x: Array.fold([0, 1], init: q, step: fn(a, i) => if i == 0 { q + q } else { q })))
}
`,
      fn: "C95P05ContIdG.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c95-p05-contains-arr-get-pipe-fold-ok",
      group: "domain",
      src: `module C95P05ContGetF
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.contains([q], Array.get([[0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })], 0))
}
`,
      fn: "C95P05ContGetF.main",
      args: [vInt(6)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c95-p03-struct-spread-try-req",
      group: "contracts",
      src: `module C95P03SpreadTry
level L1
realm shared
pub error E = | Boom
pub struct R { x: Int }
fn boom(n: Int) -> Int fails { E } = { if n < 0 { fail E.Boom } else { n } }
fn h(n: Int) -> Int = try {
  let _ = R { ..R { x: 0 }, x: boom(n: n)? }
  1
} catch { E.Boom => 2, }
pub export fn main(n: Int) -> Int
  requires h(n: n) == 1
= 42
`,
      fn: "C95P03SpreadTry.main",
      args: [vInt(-1)],
      expectTrapKind: "PreconditionViolation",
    },
    {
      id: "contracts/c95-p03-struct-spread-imp-req",
      group: "contracts",
      src: `module C95P03SpreadImp
level L1
realm shared
pub error E = | Boom
pub struct R { x: Int }
fn boom(n: Int) -> Int fails { E } = { if n < 0 { fail E.Boom } else { n } }
fn h(n: Int) -> Int = try {
  let _ = R { ..R { x: 0 }, x: boom(n: n) }
  1
} catch { E.Boom => 2, }
pub export fn main(n: Int) -> Int
  requires h(n: n) == 1
= 42
`,
      fn: "C95P03SpreadImp.main",
      args: [vInt(-1)],
      expectTrapKind: "PreconditionViolation",
    },
    {
      id: "errors/c95-p04-fold-cb-block-try-ok",
      group: "errors",
      src: `module C95P04FoldCbTry
level L1
realm shared
import Core.Array
pub error E = | Boom
fn boom(n: Int) -> Int fails { E } = { if n < 0 { fail E.Boom } else { n } }
pub export fn main(n: Int) -> Int = try {
  Array.fold([1], init: 0, step: {
    let _ = boom(n: n)?
    fn(a: Int, i: Int) => a + i
  })
} catch { E.Boom => 2, }
`,
      fn: "C95P04FoldCbTry.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "domain/c95-p06-set-div0-before-bad",
      group: "domain",
      src: `module C95P06SetOrder
level L1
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
      id: "contracts/c95-p06-stop-op-mut-req-trap",
      group: "contracts",
      src: `module C95P06StopOpMut
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub error E = | Boom
fn stop(x: a) -> a fails { E } = { fail E.Boom }
fn h() -> Int = {
  let p: Pos = 2
  try {
    let _ = stop(x: (Array.push)([1], p)) == [1]
    1
  } catch { E.Boom => 2, }
}
pub export fn main(n: Int) -> Int
  requires h() == 1
= 42
`,
      fn: "C95P06StopOpMut.main",
      args: [vInt(6)],
      expectTrapKind: "PreconditionViolation",
    },
    // =========================================================================
    // Commit 95 (`#1522`): Opus Blocker 1–3 + Neon C94-B1–B4 regressions
    // =========================================================================
    {
      id: "contracts/c95-neon-b3-1-fail-skip",
      group: "contracts",
      src: `module C95NeonB31FailSkip
level L1
realm shared
pub error E = | Boom
fn cf(n: Int) -> Int fails { E } = {
  let _x: Int = fail E.Boom
  42
}
fn h(n: Int) -> Int = try { cf(n: n) } catch { E.Boom => 99, }
pub export fn main(n: Int) -> Int
  requires h(n: n) == 99
= 6
`,
      fn: "C95NeonB31FailSkip.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c95-opus-b1-struct-req-trap",
      group: "contracts",
      src: `module C95OpusB1Struct
level L1
realm shared
pub domain D = Int in 0..=10
pub error E = | Boom
pub struct S { a: D, b: Int }
fn may(n: Int) -> Int fails { E } = { if n < 0 { fail E.Boom } else { n } }
fn cf(n: Int) -> S fails { E } = {
  let q: D = 2
  S { a: q, b: may(n: n)? }
}
fn h(n: Int) -> Int = try { let _ = cf(n: n)
 1 } catch { E.Boom => 99, }
pub export fn main(n: Int) -> Int
  requires h(n: n) == 1
= 6
`,
      fn: "C95OpusB1Struct.main",
      args: [vInt(-1)],
      expectTrapKind: "PreconditionViolation",
    },
    {
      id: "contracts/c95-opus-b1-rec-req-ok",
      group: "contracts",
      src: `module C95OpusB1Rec
level L1
realm shared
pub domain D = Int in 0..=10
pub error E = | Boom
fn may(n: Int) -> Int fails { E } = { if n < 0 { fail E.Boom } else { n } }
fn cf(n: Int) -> { a: D, b: Int } fails { E } = {
  let q: D = 2
  { a: q, b: may(n: n)? }
}
fn h(n: Int) -> Int = try { let _ = cf(n: n)
 1 } catch { E.Boom => 99, }
pub export fn main(n: Int) -> Int
  requires h(n: n) == 99
= 6
`,
      fn: "C95OpusB1Rec.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c95-opus-b1-tup-req-ok",
      group: "contracts",
      src: `module C95OpusB1Tup
level L1
realm shared
pub domain D = Int in 0..=10
pub error E = | Boom
fn may(n: Int) -> Int fails { E } = { if n < 0 { fail E.Boom } else { n } }
fn cf(n: Int) -> (D, Int) fails { E } = {
  let q: D = 2
  (q, may(n: n)?)
}
fn h(n: Int) -> Int = try { let _ = cf(n: n)
 1 } catch { E.Boom => 99, }
pub export fn main(n: Int) -> Int
  requires h(n: n) == 99
= 6
`,
      fn: "C95OpusB1Tup.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c95-opus-b1-adt-req-ok",
      group: "contracts",
      src: `module C95OpusB1Adt
level L1
realm shared
pub domain D = Int in 0..=10
pub error E = | Boom
pub type W = | Mk { a: D, b: Int }
fn may(n: Int) -> Int fails { E } = { if n < 0 { fail E.Boom } else { n } }
fn cf(n: Int) -> W fails { E } = {
  let q: D = 2
  W.Mk { a: q, b: may(n: n)? }
}
fn h(n: Int) -> Int = try { let _ = cf(n: n)
 1 } catch { E.Boom => 99, }
pub export fn main(n: Int) -> Int
  requires h(n: n) == 99
= 6
`,
      fn: "C95OpusB1Adt.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c95-neon-b3-3-paren-contains-req-ok",
      group: "contracts",
      src: `module C95NeonB33ParenCont
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub error E = | Boom
fn first_f(a: a, n: Int) -> a fails { E } = { if n < 0 { fail E.Boom } else { a } }
fn cf(n: Int) -> Bool fails { E } = {
  let p: Pos = 2
  (Array.contains)([1], first_f(a: p, n: n)?)
}
fn h(n: Int) -> Int = try { let _ = cf(n: n)
 1 } catch { E.Boom => 99, }
pub export fn main(n: Int) -> Int
  requires h(n: n) == 99
= 6
`,
      fn: "C95NeonB33ParenCont.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "errors/c95-neon-b1-fold-dom-arr-fail",
      group: "errors",
      src: `module C95NeonB1FoldArr
level L1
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
      id: "errors/c95-neon-b1-fold-dom-try-catch",
      group: "errors",
      src: `module C95NeonB1FoldTry
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub error E = | Boom
fn may(n: Int) -> Int fails { E } = { if n < 0 { fail E.Boom } else { n } }
pub export fn main(n: Int) -> Int = {
  let q: D = 2
  let g: fn(D, Int) -> D = fn(a, x) => a
  try {
    let _ = Array.fold([may(n: n)?], init: q, step: g)
    1
  } catch { E.Boom => 99, }
}
`,
      fn: "C95NeonB1FoldTry.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "errors/c95-neon-b2-closure-tup-call",
      group: "errors",
      src: `module C95NeonB2ClosTup
level L1
realm shared
pub domain D = Int in 0..=10
pub error E = | Boom
pub export fn main(n: Int) -> Int = {
  let g: fn(Int) -> ((D, Int), Int) fails { E } = fn(x) => if x < 0 { fail E.Boom } else { ((D.from_int(x), 1), 2) }
  try { let _y = g(n)
 42 } catch { E.Boom => 99, }
}
`,
      fn: "C95NeonB2ClosTup.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "errors/c95-neon-b2-closure-tup-pipe",
      group: "errors",
      src: `module C95NeonB2ClosPipe
level L1
realm shared
pub domain D = Int in 0..=10
pub error E = | Boom
pub export fn main(n: Int) -> Int = {
  let g: fn(Int) -> ((D, Int), Int) fails { E } = fn(x) => if x < 0 { fail E.Boom } else { ((D.from_int(x), 1), 2) }
  try { let _y = n |> g()
 42 } catch { E.Boom => 99, }
}
`,
      fn: "C95NeonB2ClosPipe.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "contracts/c95-neon-b2-named-may-tup-req",
      group: "contracts",
      src: `module C95NeonB2MayTup
level L1
realm shared
pub domain D = Int in 0..=10
pub error E = | Boom
fn may_tup(n: Int) -> ((D, Int), Int) fails { E } = { if n < 0 { fail E.Boom } else { ((D.from_int(n), 1), 2) } }
fn h(n: Int) -> Int = try { let _ = may_tup(n: n)
 1 } catch { E.Boom => 99, }
pub export fn main(n: Int) -> Int
  requires h(n: n) == 99
= 6
`,
      fn: "C95NeonB2MayTup.main",
      args: [vInt(-1)],
      expectStatus: "ok",
    },
    {
      id: "errors/c95-neon-b4-1-contains-first-f",
      group: "errors",
      src: `module C95NeonB41FirstF
level L1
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
      id: "domain/c95-neon-b4-3-let-set-div0",
      group: "domain",
      src: `module C95NeonB43SetDiv0
level L1
realm shared
import Core.Array
pub opaque type Pos = Int
  invariant self > 0
pub error E = | Boom
fn may(n: Int) -> Int fails { E } = { if n < 0 { fail E.Boom } else { n } }
pub export fn main(n: Int) -> Int = {
  let p: Pos = 2
  try {
    let _a = (Array.set)([1], 1 / (n - n), { let _ = may(n: n)?
 p })
    1
  } catch { E.Boom => 2, }
}
`,
      fn: "C95NeonB43SetDiv0.main",
      args: [vInt(-1)],
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c95-opus-b2-contains-tup-fold-dbv",
      group: "domain",
      src: `module C95OpusB2TupFold
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.contains([(q, 1)], (Array.fold([0, 1], init: q, step: fn(a, i) => if i == 0 { q + q } else { q }), 1))
}
`,
      fn: "C95OpusB2TupFold.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c95-opus-b3-wrap-hd-fold-inv-dbv",
      group: "domain",
      src: `module C95OpusB3WrapHd
level L1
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
    // Commit 96 — Opus Blocker 1: fallible closures inside contract helpers
    {
      id: "contracts/c96-opus-b1-closure-struct-req-trap",
      group: "contracts",
      src: `module C96OpusB1StructTrap
level L1
realm shared
error E = | Boom
pub struct P { a: Int, b: Int }
fn may(n: Int) -> Int fails E = if n < 0 { fail Boom } else { n }
fn valid(n: Int) -> Bool = {
  let check: fn(Int) -> Bool fails E = fn(x: Int) => {
    let _p = P { a: 1, b: may(n: x)? }
    true
  }
  try { check(n)? } catch { Boom => false, }
}
pub export fn main(n: Int) -> Int requires valid(n: n) = n
`,
      fn: "C96OpusB1StructTrap.main",
      args: [vInt(-1)],
      expectTrapKind: "PreconditionViolation",
    },
    {
      id: "contracts/c96-opus-b1-closure-struct-field-req-ok",
      group: "contracts",
      src: `module C96OpusB1StructFieldOk
level L1
realm shared
error E = | Boom
pub struct P { a: Int, b: Int }
fn may(n: Int) -> Int fails E = if n < 0 { fail Boom } else { n }
fn price(n: Int) -> Int = {
  let f: fn(Int) -> Int fails E = fn(x: Int) => P { a: x, b: may(n: x)? }.b
  try { f(n)? + 1 } catch { Boom => 0, }
}
pub export fn main(n: Int) -> Int requires price(n: n) == 0 = n
`,
      fn: "C96OpusB1StructFieldOk.main",
      args: [vInt(-1)],
    },
    {
      id: "contracts/c96-opus-b1-closure-record-req-ok",
      group: "contracts",
      src: `module C96OpusB1RecordOk
level L1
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
      id: "contracts/c96-opus-b1-closure-tuple-req-ok",
      group: "contracts",
      src: `module C96OpusB1TupleOk
level L1
realm shared
error E = | Boom
fn may(n: Int) -> Int fails E = if n < 0 { fail Boom } else { n }
fn price(n: Int) -> Int = {
  let f: fn(Int) -> (Int, Int) fails E = fn(x: Int) => (x, may(n: x)?)
  try { f(n)?.1 } catch { Boom => 0, }
}
pub export fn main(n: Int) -> Int requires price(n: n) == 0 = n
`,
      fn: "C96OpusB1TupleOk.main",
      args: [vInt(-1)],
    },
    {
      id: "contracts/c96-opus-b1-closure-adt-sv-req-ok",
      group: "contracts",
      src: `module C96OpusB1AdtSvOk
level L1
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
level L1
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
    // Commit 96 — Astra P0.3: Array.contains L->R evaluation order (direct, paren, pipe, implicit-try)
    {
      id: "errors/c96-p03-contains-op-direct-div0-before-boom",
      group: "errors",
      src: `module C96P03Direct
level L1
realm shared
import Core.Array
error E = | Boom
pub opaque type Tok = Int invariant self > 0
fn boom() -> Int fails E = fail Boom
fn mk_tok(n: Int) -> Tok = 10 / n
pub export fn main(n: Int) -> Int = try {
  let _ = Array.contains([mk_tok(n: n)], boom()?)
  1
} catch { Boom => 2, }
`,
      fn: "C96P03Direct.main",
      args: [vInt(0)],
      expectTrapKind: "DivByZero",
    },
    {
      id: "errors/c96-p03-contains-op-paren-div0-before-boom",
      group: "errors",
      src: `module C96P03Paren
level L1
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
      id: "errors/c96-p03-contains-op-pipe-div0-before-boom",
      group: "errors",
      src: `module C96P03Pipe
level L1
realm shared
import Core.Array
error E = | Boom
pub opaque type Tok = Int invariant self > 0
fn boom() -> Int fails E = fail Boom
fn mk_tok(n: Int) -> Tok = 10 / n
pub export fn main(n: Int) -> Int = try {
  let _ = [mk_tok(n: n)] |> Array.contains(boom()?)
  1
} catch { Boom => 2, }
`,
      fn: "C96P03Pipe.main",
      args: [vInt(0)],
      expectTrapKind: "DivByZero",
    },
    {
      id: "errors/c96-p03-contains-op-implicit-try-div0-before-boom",
      group: "errors",
      src: `module C96P03Imp
level L1
realm shared
import Core.Array
error E = | Boom
pub opaque type Tok = Int invariant self > 0
fn boom() -> Int fails E = fail Boom
fn mk_tok(n: Int) -> Tok = 10 / n
pub export fn main(n: Int) -> Int = try {
  let _ = Array.contains([mk_tok(n: n)], boom())
  1
} catch { Boom => 2, }
`,
      fn: "C96P03Imp.main",
      args: [vInt(0)],
      expectTrapKind: "DivByZero",
    },
    // Commit 96 — SSOT `lookup_fold_acc_ty` parity regressions (Astra P0.1/P0.2/P0.6 + Opus B2)
    {
      id: "domain/c96-ssot-01-q-eq-T-sub-q",
      group: "domain",
      src: `module C96Ssot01
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  q == (Array.fold([0, 1], init: q, step: fn(a, i) => if i == 0 { q + q } else { q }) - q)
}
`,
      fn: "C96Ssot01.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c96-ssot-03-first-q-F-eq-q",
      group: "domain",
      src: `module C96Ssot03
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn first(x: a, y: D) -> a = x
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  first(x: q, y: ([0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q }))) == q
}
`,
      fn: "C96Ssot03.main",
      args: [vInt(6)],
    },
    {
      id: "domain/c96-ssot-07-contains-q-fst-q-F",
      group: "domain",
      src: `module C96Ssot07
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn fst(x: a, y: b) -> a = x
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.contains([q], fst(x: q, y: ([0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q }))))
}
`,
      fn: "C96Ssot07.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c96-ssot-08-contains-q-F-pipe-id",
      group: "domain",
      src: `module C96Ssot08
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.contains([q], ([0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })) |> id())
}
`,
      fn: "C96Ssot08.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c96-ssot-09-contains-arr-F-q",
      group: "domain",
      src: `module C96Ssot09
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.contains([[0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })], q)
}
`,
      fn: "C96Ssot09.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c96-ssot-10-arr-q-eq-map-F",
      group: "domain",
      src: `module C96Ssot10
level L1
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
level L1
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
      id: "domain/c96-ssot-12-arr-q-eq-push-F",
      group: "domain",
      src: `module C96Ssot12
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  [q] == Array.push([[0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })], value: q)
}
`,
      fn: "C96Ssot12.main",
      args: [vInt(6)],
    },
    {
      id: "domain/c96-ssot-13-arr-q-eq-concat-F",
      group: "domain",
      src: `module C96Ssot13
level L1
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
level L1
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
      id: "domain/c96-ssot-16-paren-contains-q-id-F",
      group: "domain",
      src: `module C96Ssot16
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn id(v: a) -> a = v
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  (Array.contains)([q], id(v: ([0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q }))))
}
`,
      fn: "C96Ssot16.main",
      args: [vInt(6)],
    },
    {
      id: "domain/c96-ssot-17-contains-q-second-F-q",
      group: "domain",
      src: `module C96Ssot17
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn second(a: a, b: b) -> b = b
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.contains([q], second(a: ([0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })), b: q))
}
`,
      fn: "C96Ssot17.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    // Commit 96 — Neon C95-B2: fallible lambdas & Array.try_map lambdas with non-tail fail / contract helpers
    {
      id: "errors/c96-neon-b2-lam-fail-let",
      group: "errors",
      src: `module C96NB2LamLet
level L1
realm shared
error E = | Boom
pub export fn main(n: Int) -> Int = {
  let f: fn(Int) -> Int fails E = fn(x: Int) => {
    let _y: Int = fail E.Boom
    42
  }
  try { f(n)? } catch { Boom => 99, }
}
`,
      fn: "C96NB2LamLet.main",
      args: [vInt(1)],
    },
    {
      id: "errors/c96-neon-b2-lam-fail-compound",
      group: "errors",
      src: `module C96NB2LamCmp
level L1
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
      id: "contracts/c96-neon-b2-lam-contract-spread",
      group: "contracts",
      src: `module C96NB2LamCSp
level L1
realm shared
error E = | Boom
pub struct R { x: Int }
fn may(n: Int) -> Int fails E = if n < 0 { fail E.Boom } else { n }
fn h(n: Int) -> Int = {
  let f: fn(Int) -> Int fails E = fn(x: Int) => R { ..R { x: 0 }, x: may(n: x)? }.x
  try { f(n)? } catch { Boom => 99, }
}
pub export fn main(n: Int) -> Int requires h(n: n) == 99 = 1
`,
      fn: "C96NB2LamCSp.main",
      args: [vInt(-1)],
    },
    {
      id: "contracts/c96-neon-b2-lam-contract-struct",
      group: "contracts",
      src: `module C96NB2LamCSt
level L1
realm shared
error E = | Boom
pub domain D = Int in 0..=10
pub struct S { a: D, b: Int }
fn may(n: Int) -> Int fails E = if n < 0 { fail E.Boom } else { n }
fn h(n: Int) -> Int = {
  let q = D.from_int(5)
  let f: fn(Int) -> Int fails E = fn(x: Int) => S { a: q, b: may(n: x)? }.b
  try { f(n)? } catch { Boom => 99, }
}
pub export fn main(n: Int) -> Int requires h(n: n) == 99 = 1
`,
      fn: "C96NB2LamCSt.main",
      args: [vInt(-1)],
    },
    {
      id: "errors/c96-neon-b2-trymap-direct-fail",
      group: "errors",
      src: `module C96NB2TmDir
level L1
realm shared
import Core.Array
error E = | Boom
pub struct R { x: Int }
fn add2(a: Int, b: Int) -> Int = a + b
pub export fn main(n: Int) -> Int = {
  let a = try { let _ = Array.try_map([1], fn(x) => { let _y: Int = fail E.Boom
    x + 1 })?
    0 } catch { Boom => 1, }
  let b = try { let _ = Array.try_map([1], fn(x) => if (fail E.Boom) { 1 } else { 2 })?
    0 } catch { Boom => 2, }
  let c = try { let _ = Array.try_map([1], fn(x) => R { x: fail E.Boom }.x)?
    0 } catch { Boom => 4, }
  let d = try { let _ = Array.try_map([1], fn(x) => add2(a: 1, b: fail E.Boom))?
    0 } catch { Boom => 8, }
  a + b + c + d
}
`,
      fn: "C96NB2TmDir.main",
      args: [vInt(1)],
      nativeOnly: true,
      expectStatus: "ok",
    },
    {
      id: "errors/c96-neon-b2-trymap-pipe-fail",
      group: "errors",
      src: `module C96NB2TmPipe
level L1
realm shared
import Core.Array
error E = | Boom
pub export fn main(n: Int) -> Int = try {
  let _ = [1] |> Array.try_map(fn(x) => {
    let _y: Int = fail E.Boom
    x + 1
  })?
  0
} catch { Boom => 99, }
`,
      fn: "C96NB2TmPipe.main",
      args: [vInt(1)],
      nativeOnly: true,
      expectStatus: "ok",
    },
    {
      id: "errors/c96-rev-trymap-implicit-try-direct-pipe",
      group: "errors",
      src: `module C96RevTmImp
level L1
realm shared
import Core.Array
error E = | Boom
fn boom(n: Int) -> Int fails E = if n < 0 { fail E.Boom } else { n }
pub export fn main(n: Int) -> Int = {
  let a = try {
    let _xs = Array.try_map([1], fn(x) => {
      let _y = boom(n: n)
      x + 1
    })
    1
  } catch { Boom => 99, }
  let b = try {
    let _xs = [1] |> Array.try_map(fn(x) => {
      let _y = boom(n: n)
      x + 1
    })
    1
  } catch { Boom => 99, }
  a + b
}
`,
      fn: "C96RevTmImp.main",
      args: [vInt(-1)],
      nativeOnly: true,
      expectStatus: "ok",
    },
    {
      id: "contracts/c96-rev-trymap-implicit-try-req",
      group: "contracts",
      src: `module C96RevTmImpReq
level L1
realm shared
import Core.Array
error E = | Boom
fn boom(n: Int) -> Int fails E = if n < 0 { fail E.Boom } else { n }
fn h(n: Int) -> Int = try {
  let _xs = [1] |> Array.try_map(fn(x) => {
    let _y = boom(n: n)
    x + 1
  })
  1
} catch { Boom => 99, }
pub export fn main(n: Int) -> Int requires h(n: n) == 99 = 1
`,
      fn: "C96RevTmImpReq.main",
      args: [vInt(-1)],
      nativeOnly: true,
      expectStatus: "ok",
    },
    // Commit 97 — Opus B2 & Astra P0.5: explicit HOF element-parameter narrowing
    {
      id: "domain/c97-b2-fold-elem-d-direct",
      group: "domain",
      src: `module C97B2FoldElemDDir
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.fold([q + q], init: false, step: fn(a, i: D) => i > D.max)
}
`,
      fn: "C97B2FoldElemDDir.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-b2-fold-elem-d-pipe",
      group: "domain",
      src: `module C97B2FoldElemDPipe
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  [q + q] |> Array.fold(init: false, step: fn(a, i: D) => i > D.max)
}
`,
      fn: "C97B2FoldElemDPipe.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-b2-fold-elem-d-let-stmt",
      group: "domain",
      src: `module C97B2FoldElemDLet
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  let r = Array.fold([q + q], init: false, step: fn(a, i: D) => i > D.max)
  r
}
`,
      fn: "C97B2FoldElemDLet.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-b2-fold-elem-tup-dd-direct",
      group: "domain",
      src: `module C97B2FoldElemTupDir
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  Array.fold([(q, q + q)], init: 0, step: fn(a, z: (D, D)) => a + (if z.1 > D.max { 99 } else { 1 }))
}
`,
      fn: "C97B2FoldElemTupDir.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-b2-fold-elem-tup-dd-pipe",
      group: "domain",
      src: `module C97B2FoldElemTupPipe
level L1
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
      id: "domain/c97-b2-fold-elem-arr-d",
      group: "domain",
      src: `module C97B2FoldElemArr
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  Array.fold([[q + q]], init: 0, step: fn(a, z: Array(D)) => a + (if Array.get(z, 0) > D.max { 99 } else { 1 }))
}
`,
      fn: "C97B2FoldElemArr.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-b2-fold-elem-rec-d",
      group: "domain",
      src: `module C97B2FoldElemRec
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  Array.fold([{ x: q + q }], init: 0, step: fn(a, z: { x: D }) => a + (if z.x > D.max { 99 } else { 1 }))
}
`,
      fn: "C97B2FoldElemRec.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-b2-fold-elem-struct-d",
      group: "domain",
      src: `module C97B2FoldElemStruct
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct S { v: D }
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  Array.fold([S { v: q + q }], init: 0, step: fn(a, z: S) => a + (if z.v > D.max { 99 } else { 1 }))
}
`,
      fn: "C97B2FoldElemStruct.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-b2-fold-elem-adt-d",
      group: "domain",
      src: `module C97B2FoldElemAdt
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub type Box = | Wrap(D) | Empty
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  Array.fold([Wrap(q + q)], init: 0, step: fn(a, z: Box) => a + match z { Wrap(v) => if v > D.max { 99 } else { 1 }, Empty => 0, })
}
`,
      fn: "C97B2FoldElemAdt.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-b2-map-elem-arr-d-direct",
      group: "domain",
      src: `module C97B2MapElemArrDir
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  Array.get(Array.map([[q + q]], fn(z: Array(D)) => if Array.get(z, 0) > D.max { 99 } else { 1 }), 0)
}
`,
      fn: "C97B2MapElemArrDir.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-b2-map-elem-arr-d-pipe",
      group: "domain",
      src: `module C97B2MapElemArrPipe
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  Array.get([[q + q]] |> Array.map(fn(z: Array(D)) => if Array.get(z, 0) > D.max { 99 } else { 1 }), 0)
}
`,
      fn: "C97B2MapElemArrPipe.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-b2-all-elem-d-pipe",
      group: "domain",
      src: `module C97B2AllElemDPipe
level L1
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
level L1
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
level L1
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
    // Commit 97 — Opus B3, Astra P0.3, Opus NB#2: explicit callback `-> D` / `-> Pos` return annotations
    {
      id: "domain/c97-b3-map-ret-d-eq",
      group: "domain",
      src: `module C97B3MapRetEq
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Bool = {
  let q = D.from_int(n)
  Array.map([q], fn(z: D) -> D => z + z) == [q]
}
`,
      fn: "C97B3MapRetEq.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-p03-fold-ret-d-direct",
      group: "domain",
      src: `module C97P03FoldRetDir
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = Array.fold([1], init: q - q, step: fn(a, i) -> D => q + q)
  if r == q { 1 } else { 0 }
}
`,
      fn: "C97P03FoldRetDir.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-p03-fold-ret-d-pipe",
      group: "domain",
      src: `module C97P03FoldRetPipe
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let r = [1] |> Array.fold(init: q - q, step: fn(a, i) -> D => q + q)
  if r == q { 1 } else { 0 }
}
`,
      fn: "C97P03FoldRetPipe.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-nb2-fold-ret-pos-direct",
      group: "domain",
      src: `module C97NB2FoldRetPosDir
level L1
realm shared
import Core.Array
pub opaque type Pos = Int invariant self > 0
pub export fn main(n: Int) -> Int = {
  let _r = Array.fold([1], init: n - 5, step: fn(z: Int, _w) -> Pos => z)
  1
}
`,
      fn: "C97NB2FoldRetPosDir.main",
      args: [vInt(3)],
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c97-nb2-fold-ret-pos-pipe",
      group: "domain",
      src: `module C97NB2FoldRetPosPipe
level L1
realm shared
import Core.Array
pub opaque type Pos = Int invariant self > 0
pub export fn main(n: Int) -> Int = {
  let _r = [1] |> Array.fold(init: n - 5, step: fn(z: Int, _w) -> Pos => z)
  1
}
`,
      fn: "C97NB2FoldRetPosPipe.main",
      args: [vInt(3)],
      expectTrapKind: "InvariantViolation",
    },
    // Commit 97 — Neon C96-B1 & Astra P0.4: block-tail fold lambdas
    {
      id: "domain/c97-c96b1-blk-fold-nonempty-direct",
      group: "domain",
      src: `module C97B1BlkNonEmptyDir
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _r = Array.fold([1], init: q - q, step: { fn(a: D, i: Int) => q + q })
  1
}
`,
      fn: "C97B1BlkNonEmptyDir.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-c96b1-blk-fold-empty-direct",
      group: "domain",
      src: `module C97B1BlkEmptyDir
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let es: Array(Int) = []
  let _r = Array.fold(es, init: q + q, step: { fn(a: D, i: Int) => a })
  1
}
`,
      fn: "C97B1BlkEmptyDir.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-c96b1c-blk-fold-inv-direct",
      group: "domain",
      src: `module C97B1BlkInvDir
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _r = Array.fold([1], init: q - q, invariant (i, a) => a >= 0 && a <= 10, step: { fn(a: D, i: Int) => q + q })
  1
}
`,
      fn: "C97B1BlkInvDir.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c97-c96b1c-blk-fold-inv-pipe",
      group: "domain",
      src: `module C97B1BlkInvPipe
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _r = [1] |> Array.fold(init: q - q, invariant (i, a) => a >= 0 && a <= 10, step: { fn(a: D, i: Int) => q + q })
  1
}
`,
      fn: "C97B1BlkInvPipe.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    // Commit 98 — Opus B1: explicit fold return annotation must NOT replace accumulator invariant check
    {
      id: "domain/c98-opus-b1-smalld-ret-d-let-direct",
      group: "domain",
      src: `module C98OpusB1LetDir
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub opaque type SmallD = D invariant self < 5
fn small(k: D) -> SmallD = k
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let z = Array.fold([1], init: small(k: D.from_int(3)), step: fn(a, _i) -> D => q)
  let d: D = z
  if d > 5 { 99 } else { 1 }
}
`,
      fn: "C98OpusB1LetDir.main",
      args: [vInt(6)],
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c98-opus-b1-smalld-ret-d-pipe",
      group: "domain",
      src: `module C98OpusB1Pipe
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub opaque type SmallD = D invariant self < 5
fn small(k: D) -> SmallD = k
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let z = [1] |> Array.fold(init: small(k: D.from_int(3)), step: fn(a, _i) -> D => q)
  let d: D = z
  if d > 5 { 99 } else { 1 }
}
`,
      fn: "C98OpusB1Pipe.main",
      args: [vInt(6)],
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c98-opus-b1-smalld-ret-d-expr-inv",
      group: "domain",
      src: `module C98OpusB1ExprInv
level L1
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
      id: "domain/c98-opus-b1-even-ret-pos",
      group: "domain",
      src: `module C98OpusB1EvenPos
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub opaque type EvenD = D invariant self % 2 == 0
fn mk_even(k: D) -> EvenD = k
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let z = Array.fold([1], init: mk_even(k: D.from_int(2)), step: fn(a, _i) -> D => q)
  let _e: EvenD = z
  1
}
`,
      fn: "C98OpusB1EvenPos.main",
      args: [vInt(5)],
      expectTrapKind: "InvariantViolation",
    },
    // Commit 98 — Neon C97-B1: block-tail fold lambdas with `?`/`fail` and `1/(n-n)` preserve CBV order
    {
      id: "errors/c98-neon-b1-blk-fold-boom-direct",
      group: "errors",
      src: `module C98NB1BoomDir
level L1
realm shared
import Core.Array
error E = | Boom
pub domain D = Int in 0..=10
fn boom() -> Int fails E = fail E.Boom
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  try {
    let _r = Array.fold([1], init: q + q, step: {
      let _ = boom()?
      fn(a: D, i: Int) => a
    })
    1
  } catch { Boom => 99, }
}
`,
      fn: "C98NB1BoomDir.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "ok",
    },
    {
      id: "errors/c98-neon-b1-blk-fold-boom-pipe-inv",
      group: "errors",
      src: `module C98NB1BoomPipeInv
level L1
realm shared
import Core.Array
error E = | Boom
pub domain D = Int in 0..=10
fn boom() -> Int fails E = fail E.Boom
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  try {
    let _r = [1] |> Array.fold(init: q + q, invariant (i, a) => i >= 0, step: {
      let _ = boom()?
      fn(a: D, i: Int) => a
    })
    1
  } catch { Boom => 99, }
}
`,
      fn: "C98NB1BoomPipeInv.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "ok",
    },
    {
      id: "errors/c98-neon-b1-blk-fold-div0-direct",
      group: "errors",
      src: `module C98NB1Div0Dir
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let _r = Array.fold([1], init: q + q, step: {
    let _ = 1 / (n - n)
    fn(a: D, i: Int) => a
  })
  1
}
`,
      fn: "C98NB1Div0Dir.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },
    {
      id: "domain/c98-rev-smalld-pre-d-post-empty-let",
      group: "domain",
      src: `module C98RevM11
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub opaque type SmallD = D invariant self < 5
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let es: Array(Int) = []
  let z: D = Array.fold(es, init: q, step: {
    let _k = 1
    fn(a: SmallD, _i: Int) -> D => D.from_int(2)
  })
  if z > 5 { 99 } else { 1 }
}
`,
      fn: "C98RevM11.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c98-rev-smalld-pre-d-post-empty-pipe",
      group: "domain",
      src: `module C98RevX5
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub opaque type SmallD = D invariant self < 5
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let es: Array(Int) = []
  let z: D = es |> Array.fold(init: q, step: {
    let _k = 1
    fn(a: SmallD, _i: Int) -> D => D.from_int(2)
  })
  if z > 5 { 99 } else { 1 }
}
`,
      fn: "C98RevX5.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c98-rev-smalld-pre-d-post-inv-before-loop",
      group: "domain",
      src: `module C98RevM19
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub opaque type SmallD = D invariant self < 5
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let z: D = Array.fold([1], init: q, invariant (i, a) => i > 10, step: fn(a: SmallD, _i: Int) -> D => D.from_int(2))
  if z > 5 { 99 } else { 1 }
}
`,
      fn: "C98RevM19.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    // Commit 99 — Astra P0.3: inline JS fold closures must capture immutable accumulator snapshot
    {
      id: "array/c99-p03-fold-closure-tuple-direct",
      group: "array",
      src: `module C99P03TupDir
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = {
  let r = Array.fold([1], init: (n, fn() => n), step: fn(a, i) => (a.0 + i, fn() => a.0))
  r.1()
}
`,
      fn: "C99P03TupDir.main",
      args: [vInt(6)],
    },
    {
      id: "array/c99-p03-fold-closure-fn-pipe",
      group: "array",
      src: `module C99P03FnPipe
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = {
  let r = [1, 2] |> Array.fold(init: fn() => n, step: fn(a, i) => fn() => a() + i)
  r()
}
`,
      fn: "C99P03FnPipe.main",
      args: [vInt(6)],
    },
    // Commit 99 — Opus B2 & Astra P0.4: wider callback annotations must NOT weaken accumulator invariants
    {
      id: "domain/c99-b2-wider-p0-d-vs-small-init",
      group: "domain",
      src: `module C99B2WiderP0Init
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub opaque type Small = D invariant self < 5
pub export fn main(n: Int) -> Int = {
  let z: Small = Array.fold([0], init: D.from_int(n), step: fn(a: D, i) => D.from_int(2))
  let d: D = z
  if d > 5 { 99 } else { 1 }
}
`,
      fn: "C99B2WiderP0Init.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c99-b2-wider-d-ret-d-vs-small",
      group: "domain",
      src: `module C99B2WiderRetSmall
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub opaque type SmallD = D invariant self < 5
fn small(k: D) -> SmallD = k
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let z = Array.fold([1], init: small(k: D.from_int(3)), step: fn(a: D, _i) -> D => q)
  let d: D = z
  if d > 5 { 99 } else { 1 }
}
`,
      fn: "C99B2WiderRetSmall.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c99-b2-wider-int-vs-pos",
      group: "domain",
      src: `module C99B2WiderIntPos
level L1
realm shared
import Core.Array
pub opaque type Pos = Int invariant self > 0
fn pos(k: Int) -> Pos = k
pub export fn main(n: Int) -> Int = {
  let z = Array.fold([1], init: pos(k: 2), step: fn(a: Int, _i) => a - 5)
  let _p: Pos = z
  1
}
`,
      fn: "C99B2WiderIntPos.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c99-b2-even-ret-smalld",
      group: "domain",
      src: `module C99B2EvenRetSmallD
level L1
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
    // Commit 99 — Neon C98-B1: compound init CBV eval order in block-tail Array.fold
    {
      id: "errors/c99-c98b1-tup-init-boom-direct",
      group: "errors",
      src: `module C99NB1TupBoomDir
level L1
realm shared
import Core.Array
error E = | Boom
pub domain D = Int in 0..=10
fn boom() -> Int fails E = fail E.Boom
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  try {
    let _r = Array.fold([1], init: (q + q, q + q), step: {
      let _ = boom()?
      fn(a: (D, D), i: Int) => a
    })
    1
  } catch { Boom => 99, }
}
`,
      fn: "C99NB1TupBoomDir.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "ok",
    },
    {
      id: "errors/c99-c98b1-tup-init-div0-direct",
      group: "errors",
      src: `module C99NB1TupDiv0Dir
level L1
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
      id: "errors/c99-c98b1-rec-init-boom-pipe",
      group: "errors",
      src: `module C99NB1RecBoomPipe
level L1
realm shared
import Core.Array
error E = | Boom
pub domain D = Int in 0..=10
fn boom() -> Int fails E = fail E.Boom
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  try {
    let _r = [1] |> Array.fold(init: { x: q + q, y: q + q }, step: {
      let _ = boom()?
      fn(a: { x: D, y: D }, i: Int) => a
    })
    1
  } catch { Boom => 99, }
}
`,
      fn: "C99NB1RecBoomPipe.main",
      args: [vInt(6)],
      nativeOnly: true,
      expectStatus: "ok",
    },
    // Commit 100 — Astra P0.2 & Neon C99-B1: fast_add_rhs must NOT skip Opaque invariants
    {
      id: "domain/c100-fast-add-even-int-direct",
      group: "domain",
      src: `module C100EvenDir
level L1
realm shared
import Core.Array
pub opaque type Even = Int invariant self % 2 == 0
pub export fn main(n: Int) -> Int = {
  let e: Even = Array.fold([1, 2], init: 0, step: fn(a: Int, _i) => a + 1)
  let _x: Even = e
  n
}
`,
      fn: "C100EvenDir.main",
      args: [vInt(6)],
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c100-fast-add-even-int-pipe",
      group: "domain",
      src: `module C100EvenPipe
level L1
realm shared
import Core.Array
pub opaque type Even = Int invariant self % 2 == 0
pub export fn main(n: Int) -> Int = {
  let e: Even = [1, 2] |> Array.fold(init: 0, step: fn(a: Int, _i) => a + 1)
  let _x: Even = e
  n
}
`,
      fn: "C100EvenPipe.main",
      args: [vInt(6)],
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c100-fast-add-even-int-tail-ret",
      group: "domain",
      src: `module C100EvenTail
level L1
realm shared
import Core.Array
pub opaque type Even = Int invariant self % 2 == 0
fn mk() -> Even = Array.fold([1, 2], init: 0, step: fn(a: Int, _i) => a + 1)
pub export fn main(n: Int) -> Int = {
  let _e = mk()
  n
}
`,
      fn: "C100EvenTail.main",
      args: [vInt(6)],
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "domain/c100-fast-add-even-dec53",
      group: "domain",
      src: `module C100EvenDec
level L1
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
level L1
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
      id: "contracts/c100-double-discard-inv-expr-pos",
      group: "contracts",
      src: `module C100DiscardExpr
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = (Array.fold([1, 2], init: n, invariant (_, _) => true, step: fn(acc, i) => acc + i)) + 1
`,
      fn: "C100DiscardExpr.main",
      args: [vInt(6)],
    },
    // Commit 101 — bare Ok/Fail/Ceil/Floor on user types (Opus B1, Astra P0.3, Neon C100-B3)
    {
      id: "patterns/c101-user-adt-ok-down",
      group: "patterns",
      src: `module C101UserAdtOk
level L1
realm shared
pub type Health = | Ok | Down
fn code(h: Health) -> Int = match h {
  Ok => 200,
  Down => 503,
}
pub export fn main(n: Int) -> Int = code(h: if n > 0 { Health.Ok } else { Health.Down })
`,
      fn: "C101UserAdtOk.main",
      args: [vInt(1)],
    },
    {
      id: "patterns/c101-user-adt-ok-payload",
      group: "patterns",
      src: `module C101UserResOk
level L1
realm shared
pub type Res = | Ok(Int) | Err(Int)
pub export fn main(n: Int) -> Int = {
  let r: Res = if n > 0 { Res.Ok(42) } else { Res.Err(7) }
  match r {
    Ok(x) => x + 1,
    Err(y) => y,
  }
}
`,
      fn: "C101UserResOk.main",
      args: [vInt(1)],
    },
    {
      id: "errors/c101-user-error-ok-nullary",
      group: "errors",
      src: `module C101ErrOk
level L1
realm shared
pub error E = | Boom | Ok
fn boom() -> Int fails E = fail E.Ok
pub export fn main(n: Int) -> Int = try { boom() } catch {
  Boom => 100,
  Ok => 200,
}
`,
      fn: "C101ErrOk.main",
      args: [vInt(1)],
    },
    {
      id: "errors/c101-user-error-ok-payload",
      group: "errors",
      src: `module C101ErrOkPay
level L1
realm shared
pub error E = | Boom | Ok(Int) | Fail(Int)
fn boom(n: Int) -> Int fails E = if n > 0 { fail E.Ok(42) } else { fail E.Fail(9) }
pub export fn main(n: Int) -> Int = try { boom(n: n) } catch {
  Boom => 100,
  Ok(x) => x,
  Fail(y) => y,
}
`,
      fn: "C101ErrOkPay.main",
      args: [vInt(1)],
    },
    {
      id: "contracts/c101-ensures-outcome-fail-ok",
      group: "contracts",
      src: `module C101EnsFailOk
level L1
realm shared
pub error E = | Boom | Ok
fn boom() -> Int fails E
  ensures match outcome {
    Ok(_) => true,
    Fail(Ok) => false,
    Fail(_) => true,
  }
= fail E.Ok
pub export fn main(n: Int) -> Int = try { boom() } catch { Boom => 1, Ok => 2, }
`,
      fn: "C101EnsFailOk.main",
      args: [vInt(1)],
      expectTrapKind: "PostconditionViolation",
    },
    {
      id: "patterns/c101-user-adt-ceil-floor",
      group: "patterns",
      src: `module C101UserCeilFloor
level L1
realm shared
pub type Mode = | Ceil | Floor
fn val(m: Mode) -> Int = match m {
  Ceil => 11,
  Floor => 22,
}
pub export fn main(n: Int) -> Int = val(m: if n > 0 { Mode.Ceil } else { Mode.Floor })
`,
      fn: "C101UserCeilFloor.main",
      args: [vInt(1)],
    },
    // Commit 101 — Nested BigInt/DecimalBig patterns & contract-mode DecLit (Astra P0.4/P0.5, Neon C100-B2)
    {
      id: "patterns/c101-record-bigint-lit",
      group: "patterns",
      src: `module C101RecBig
level L1
realm shared
pub export fn main(n: Int) -> Int = {
  let x: BigInt = if n > 0 { 1 } else { 2 }
  let r = { x: x }
  match r {
    { x: 1 } => 7,
    _ => 4,
  }
}
`,
      fn: "C101RecBig.main",
      args: [vInt(1)],
    },
    {
      id: "patterns/c101-record-decbig-lit",
      group: "patterns",
      src: `module C101RecDecBig
level L1
realm shared
import Core.Decimal
pub export fn main(n: Int) -> Int = {
  let d: DecimalBig(2) = if n > 0 { 1.25d } else { 2.50d }
  let r = { d: d }
  match r {
    { d: 1.25d } => 1,
    _ => 2,
  }
}
`,
      fn: "C101RecDecBig.main",
      args: [vInt(1)],
    },
    {
      id: "patterns/c101-gen-struct-bigint-decbig",
      group: "patterns",
      src: `module C101GenStructNum
level L1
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
      id: "contracts/c101-ensures-outcome-ok-dec53-lit",
      group: "contracts",
      src: `module C101EnsDec53
level L1
realm shared
import Core.Decimal
pub error E = | A
fn f() -> Decimal53(2) fails E
  ensures match outcome {
    Ok(1.00d) => false,
    Ok(_) => true,
    Fail(E.A) => true,
  }
= 1.00d
pub export fn main(n: Int) -> Int = {
  let _r = try { f() } catch { A => 0.00d, }
  n
}
`,
      fn: "C101EnsDec53.main",
      args: [vInt(1)],
      expectTrapKind: "PostconditionViolation",
    },
    {
      id: "contracts/c101-ensures-outcome-ok-decbig-lit",
      group: "contracts",
      src: `module C101EnsDecBig
level L1
realm shared
import Core.Decimal
pub error E = | A
fn f() -> DecimalBig(2) fails E
  ensures match outcome {
    Ok(1.25d) => false,
    Ok(_) => true,
    Fail(E.A) => true,
  }
= 1.25d
pub export fn main(n: Int) -> Int = {
  let _r = try { f() } catch { A => 0.00d, }
  n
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
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = Array.fold([1, 2], init: n, invariant (i, _a) => 1 / (i - i) == 0, step: fn(a, x) => a + x)
`,
      fn: "C101InvDivDir.main",
      args: [vInt(6)],
      expectTrapKind: "DivByZero",
    },
    {
      id: "contracts/c101-fold-inv-div0-pipe",
      group: "contracts",
      src: `module C101InvDivPipe
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = [1, 2] |> Array.fold(init: n, invariant (i, _a) => 1 / (i - i) == 0, step: fn(a, x) => a + x)
`,
      fn: "C101InvDivPipe.main",
      args: [vInt(6)],
      expectTrapKind: "DivByZero",
    },
    {
      id: "contracts/c101-fold-inv-oob-direct",
      group: "contracts",
      src: `module C101InvOobDir
level L1
realm shared
import Core.Array
pub export fn main(n: Int) -> Int = {
  let arr = [10, 20]
  Array.fold(arr, init: n, invariant (i, _a) => arr[i + 99] > 0, step: fn(a, x) => a + x)
}
`,
      fn: "C101InvOobDir.main",
      args: [vInt(6)],
      expectTrapKind: "IndexOutOfBounds",
    },
    {
      id: "contracts/c101-fold-inv-oob-pipe",
      group: "contracts",
      src: `module C101InvOobPipe
level L1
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
level L1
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
level L1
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
level L1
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
    // Commit 102 — Qualified Outcome.Ok / Core.Outcome.Ok / Outcome.Fail (Astra P0.3)
    {
      id: "contracts/c102-ensures-outcome-qual-ok-trap",
      group: "contracts",
      src: `module C102OutQualEns
level L1
realm shared
pub error E = | Boom
fn f(n: Int) -> Int fails E
  ensures match outcome {
    Outcome.Ok(6) => false,
    Ok(_) => true,
    Core.Outcome.Fail(_) => true,
  }
= n
pub export fn main(n: Int) -> Int = try { f(n: n) } catch { Boom => 0, }
`,
      fn: "C102OutQualEns.main",
      args: [vInt(6)],
      expectTrapKind: "PostconditionViolation",
    },
    {
      id: "contracts/c102-ensures-outcome-core-fail-trap",
      group: "contracts",
      src: `module C102OutCoreFailEns
level L1
realm shared
pub error E = | Boom | Other
fn f() -> Int fails E
  ensures match outcome {
    Outcome.Ok(_) => true,
    Core.Outcome.Fail(E.Boom) => false,
    Outcome.Fail(_) => true,
  }
= fail E.Boom
pub export fn main(n: Int) -> Int = try { f() } catch { Boom => 9, Other => 1, }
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
level L1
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
    {
      id: "contracts/c102-wrap32-pat-requires-trap",
      group: "contracts",
      src: `module C102W32Req
level L1
realm shared
fn g(x: WrapInt32) -> Int
  requires match x {
    4294967295 => false,
    _ => true,
  }
= 1
pub export fn main(n: Int) -> Int = g(x: -1)
`,
      fn: "C102W32Req.main",
      args: [vInt(0)],
      expectTrapKind: "PreconditionViolation",
    },
    // Commit 102 — Leading-zero integer literals in patterns & expressions (Astra P0.5)
    {
      id: "patterns/c102-leading-zero-int-pat",
      group: "patterns",
      src: `module C102LeadZero
level L1
realm shared
pub export fn main(n: Int) -> Int = match n {
  01 => 100 + 01,
  00 => 0,
  _ => 2,
}
`,
      fn: "C102LeadZero.main",
      args: [vInt(1)],
    },
    // Commit 96 — Neon C95-B3: Array.fold init-narrowing strictly before step evaluation
    {
      id: "domain/c96-neon-b3-fold-order-fail-direct-inv",
      group: "domain",
      src: `module C96NB3FODirInv
level L1
realm shared
import Core.Array
error E = | Boom
pub domain D = Int in 0..=10
fn may(n: Int) -> Int fails E = fail E.Boom
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  try {
    let res: D = Array.fold([1], init: q + q, invariant (i, a) => i >= 0, step: {
      let _ = may(n: n)?
      fn(a: D, x: Int) => a
    })
    if res == q { 1 } else { 0 }
  } catch { Boom => 99, }
}
`,
      fn: "C96NB3FODirInv.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c96-neon-b3-fold-order-fail-direct",
      group: "domain",
      src: `module C96NB3FODir
level L1
realm shared
import Core.Array
error E = | Boom
pub domain D = Int in 0..=10
fn may(n: Int) -> Int fails E = fail E.Boom
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  try {
    let res: D = Array.fold([1], init: q + q, step: {
      let _ = may(n: n)?
      fn(a: D, x: Int) => a
    })
    if res == q { 1 } else { 0 }
  } catch { Boom => 99, }
}
`,
      fn: "C96NB3FODir.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c96-neon-b3-fold-order-fail-pipe-inv",
      group: "domain",
      src: `module C96NB3FOPipeInv
level L1
realm shared
import Core.Array
error E = | Boom
pub domain D = Int in 0..=10
fn may(n: Int) -> Int fails E = fail E.Boom
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  try {
    let res: D = [1] |> Array.fold(init: q + q, invariant (i, a) => i >= 0, step: {
      let _ = may(n: n)?
      fn(a: D, x: Int) => a
    })
    if res == q { 1 } else { 0 }
  } catch { Boom => 99, }
}
`,
      fn: "C96NB3FOPipeInv.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c96-neon-b3-fold-order-fail-pipe",
      group: "domain",
      src: `module C96NB3FOPipe
level L1
realm shared
import Core.Array
error E = | Boom
pub domain D = Int in 0..=10
fn may(n: Int) -> Int fails E = fail E.Boom
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  try {
    let res: D = [1] |> Array.fold(init: q + q, step: {
      let _ = may(n: n)?
      fn(a: D, x: Int) => a
    })
    if res == q { 1 } else { 0 }
  } catch { Boom => 99, }
}
`,
      fn: "C96NB3FOPipe.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c96-neon-b3-fold-order-div0-direct",
      group: "domain",
      src: `module C96NB3DivDir
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn mk_step(k: Int) -> fn(D, Int) -> D = fn(a: D, x: Int) => a
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let res: D = Array.fold([1], init: q + q, step: mk_step(k: 1 / (n - n)))
  if res == q { 1 } else { 0 }
}
`,
      fn: "C96NB3DivDir.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "domain/c96-neon-b3-fold-order-div0-pipe",
      group: "domain",
      src: `module C96NB3DivPipe
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
fn mk_step(k: Int) -> fn(D, Int) -> D = fn(a: D, x: Int) => a
pub export fn main(n: Int) -> Int = {
  let q = D.from_int(n)
  let res: D = [1] |> Array.fold(init: q + q, step: mk_step(k: 1 / (n - n)))
  if res == q { 1 } else { 0 }
}
`,
      fn: "C96NB3DivPipe.main",
      args: [vInt(6)],
      expectTrapKind: "DomainBoundViolation",
    },
  ];
}

// =============================================================================
// Oracle & Subprocess Evaluation
// =============================================================================

function evalOracle(tc: EvalCase): EvalResult {
  const opts = { checkContracts: tc.checkContracts ?? true };
  const lastDot = tc.fn.lastIndexOf(".");
  const modName = tc.fn.slice(0, lastDot);
  const fnName = tc.fn.slice(lastDot + 1);
  try {
    let outcome;
    if (tc.files) {
      const prog = typecheckProgram(Object.values(tc.files).map((s) => parseModule(s)));
      outcome = runProgramFn(prog, modName, fnName, tc.args, opts);
    } else {
      const checked = typecheckModule(parseModule(tc.src!));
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

function main(): void {
  const args = process.argv.slice(2);
  let selfCheck = false;
  let filter: string | null = null;
  let binPath: string | null = null;

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--self-check") selfCheck = true;
    else if (a === "--filter" && i + 1 < args.length) filter = args[++i]!;
    else if (!binPath) binPath = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }

  const cases = buildCases().filter((c) => !filter || c.id.includes(filter));
  const byGroup: Record<string, number> = {};
  for (const c of cases) byGroup[c.group] = (byGroup[c.group] ?? 0) + 1;

  if (selfCheck) {
    let failures = 0;
    for (const tc of cases) {
      try {
        if (tc.allowCleanStackTrap || tc.nativeOnly) continue;
        const o = evalOracle(tc);
        if (tc.expectStatus && o.status !== tc.expectStatus) {
          console.error(`SELF-CHECK FAIL [${tc.id}]: expected ${tc.expectStatus}, oracle got ${JSON.stringify(o)}`);
          failures++;
        } else if (tc.expectTrapKind && o.status === "trap" && o.kind !== tc.expectTrapKind) {
          console.error(`SELF-CHECK FAIL [${tc.id}]: expected trap ${tc.expectTrapKind}, oracle got ${o.kind}`);
          failures++;
        }
      } catch (err) {
        console.error(`SELF-CHECK ERROR [${tc.id}]: ${err instanceof Error ? err.message : String(err)}`);
        failures++;
      }
    }
    if (failures > 0) process.exit(1);
    console.log(JSON.stringify({ status: "SELF_CHECK_OK", totalCases: cases.length, byGroup }, null, 2));
    return;
  }

  if (!binPath) {
    console.error("Usage: bun run compiler/tests/diff_eval.ts <path-to-tautc> [--filter <substr>]");
    console.error("       bun run compiler/tests/diff_eval.ts --self-check");
    process.exit(2);
  }

  const started = performance.now();
  let mismatches = 0;
  for (const tc of cases) {
    if (tc.allowCleanStackTrap) {
      const r = evalTautc(binPath, tc);
      if (!r.ok) {
        console.error(`RUN FAIL [${tc.id}]: ${r.err}`);
        mismatches++;
        continue;
      }
      if (r.res.status === "trap" && /StackOverflow|RecursionLimit/.test(r.res.kind)) continue;
      if (r.res.status === "ok" && JSON.stringify(r.res.value) === JSON.stringify({ k: "Int", v: "125250" })) continue;
      console.error(`MISMATCH [${tc.id}]: expected clean StackOverflow/RecursionLimit trap or ok=125250, got ${JSON.stringify(r.res)}`);
      mismatches++;
      continue;
    }
    if (tc.nativeOnly) {
      const r = evalTautc(binPath, tc);
      if (!r.ok) {
        console.error(`RUN FAIL [${tc.id}]: ${r.err}`);
        mismatches++;
        continue;
      }
      if (tc.expectStatus && r.res.status !== tc.expectStatus) {
        console.error(`MISMATCH [${tc.id}]: expected status ${tc.expectStatus}, got ${JSON.stringify(r.res)}`);
        mismatches++;
      } else if (tc.expectTrapKind && r.res.status === "trap" && r.res.kind !== tc.expectTrapKind) {
        console.error(`MISMATCH [${tc.id}]: expected trap ${tc.expectTrapKind}, got ${r.res.kind}`);
        mismatches++;
      }
      continue;
    }
    const oracle = evalOracle(tc);
    const r = evalTautc(binPath, tc);
    if (!r.ok) {
      console.error(`RUN FAIL [${tc.id}]: ${r.err}`);
      mismatches++;
      continue;
    }
    const err = compareEval(oracle, r.res);
    if (err !== null) {
      console.error(`MISMATCH [${tc.id}]: ${err}`);
      mismatches++;
    }
  }

  const elapsedMs = performance.now() - started;
  if (mismatches > 0) {
    console.error(`FAIL: ${mismatches}/${cases.length} eval cases failed (${elapsedMs.toFixed(1)} ms)`);
    process.exit(1);
  }
  console.log(
    JSON.stringify(
      {
        status: "PASS",
        totalCases: cases.length,
        byGroup,
        elapsedMs: Number(elapsedMs.toFixed(1)),
      },
      null,
      2,
    ),
  );
}

main();
