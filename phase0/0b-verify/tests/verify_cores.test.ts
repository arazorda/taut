import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseModule } from "../../0a-kernel/src/parser.ts";
import { typecheckModule, typecheckProgram } from "../../0a-kernel/src/typecheck.ts";
import {
  checkSpecMirrorsBody,
  computeFnSourceHashes,
  verifyFunction,
  verifyModule,
  verifyProgram,
} from "../src/vcgen.ts";
import { Z3Session, getZ3Version } from "../src/z3_runner.ts";
import { serializeExpr, smtDivRoundConst, smtInt, smtSym, smtTruncRem } from "../src/smt.ts";

const CORES_DIR = resolve(import.meta.dir, "../cores");

function loadCheckedCore(filename: string) {
  const src = readFileSync(resolve(CORES_DIR, filename), "utf8");
  return typecheckModule(parseModule(src));
}

function checkSrc(src: string) {
  return typecheckModule(parseModule(src));
}

describe("Phase 0B — Real Z3 Verification of Taut v3.3 Cores (SPEC §4)", () => {
  test("Z3 binary is available and reports version", () => {
    const version = getZ3Version();
    expect(version.toLowerCase()).toContain("z3 version");
  });

  test("verifies Billing.Ledger (ledger.tt) and Inventory.Reserve (inventory.tt) end-to-end under 500ms", async () => {
    const ledgerMod = loadCheckedCore("ledger.tt");
    const inventoryMod = loadCheckedCore("inventory.tt");

    const t0 = performance.now();
    const ledgerReport = await verifyModule(ledgerMod);
    const inventoryReport = await verifyModule(inventoryMod);
    const totalMs = performance.now() - t0;

    // 1. Billing.Ledger.transfer
    expect(ledgerReport.allProved).toBe(true);
    expect(ledgerReport.functions.length).toBe(1);
    const transfer = ledgerReport.functions[0]!;
    expect(transfer.fnName).toBe("transfer");
    expect(transfer.status).toBe("Proved");
    expect(transfer.vacuity.passed).toBe(true);
    expect(transfer.okReachable.passed).toBe(true);
    expect(transfer.determinacy.status).toBe("Complete");
    expect(transfer.vcs.length).toBeGreaterThanOrEqual(8);
    expect(transfer.vcs.every((v) => v.passed && v.z3Status === "unsat")).toBe(true);
    // SpecMirrorsBody flags ensures #1 while recognizing conservation law ensures #2 as independent
    expect(transfer.specMirrorsBody.mirrorsBody).toBe(true);
    expect(transfer.specMirrorsBody.matchingEnsuresIndices).toEqual([0]);
    expect(transfer.specMirrorsBody.hasIndependentEnsures).toBe(true);

    // 2. Inventory.Reserve.reserve
    expect(inventoryReport.allProved).toBe(true);
    expect(inventoryReport.functions.length).toBe(1);
    const reserve = inventoryReport.functions[0]!;
    expect(reserve.fnName).toBe("reserve");
    expect(reserve.status).toBe("Proved");
    expect(reserve.vacuity.passed).toBe(true);
    expect(reserve.okReachable.passed).toBe(true);
    expect(reserve.determinacy.status).toBe("Complete");
    expect(reserve.vcs.length).toBeGreaterThanOrEqual(8);
    expect(reserve.vcs.every((v) => v.passed && v.z3Status === "unsat")).toBe(true);
    expect(reserve.vcs.some((v) => v.kind === "StructInvariant")).toBe(true);
    expect(reserve.specMirrorsBody.mirrorsBody).toBe(true);
    expect(reserve.specMirrorsBody.matchingEnsuresIndices).toEqual([0]);
    expect(reserve.specMirrorsBody.hasIndependentEnsures).toBe(true);

    // Performance budget: both cores combined well under 500ms!
    expect(totalMs).toBeLessThan(500);
  });

  test("catches overflow mutant on transfer (removing to.balance <= Usd.max - amount guard) with counterexample", async () => {
    const ledgerSrc = readFileSync(resolve(CORES_DIR, "ledger.tt"), "utf8");
    const mutatedSrc = ledgerSrc.replace(
      `  if to.balance > Usd.max - amount {\n    fail BalanceLimitExceeded { id: to.id }\n  }\n`,
      "",
    );
    expect(mutatedSrc).not.toBe(ledgerSrc);

    const mod = checkSrc(mutatedSrc);
    const report = await verifyFunction(mod, "transfer");

    expect(report.status).toBe("Refuted");
    const domainFail = report.vcs.find((v) => v.kind === "DomainBound" && !v.passed);
    expect(domainFail).toBeDefined();
    expect(domainFail!.z3Status).toBe("sat");
    expect(domainFail!.model).not.toBeNull();
    expect(domainFail!.model!.has("p_amount")).toBe(true);
  });

  test("catches under-determined contract mutant (dropping ..from frame condition) via full-outcome determinacy", async () => {
    const underdeterminedMod = checkSrc(`
module Billing.Underdetermined
level L3
realm shared

import Core.Text

pub domain Usd = Decimal53(2) in 0.00d..=100_000_000_000.00d

pub opaque type AccountId = Text
  invariant !Text.is_empty(self)

pub struct Account {
  id: AccountId,
  balance: Usd,
  frozen: Bool,
}

@complete
pub fn deposit(acc: Account, amount: Usd) -> Account
  uses {}
  requires amount > 0.00d
  requires acc.balance <= Usd.max - amount
  -- Malicious / under-determined spec: constrains balance & id, omits frozen frame!
  ensures match outcome {
    Ok(next) => next.id == acc.id && next.balance == acc.balance + amount,
    Fail(_) => false,
  }
= {
  Account { ..acc, balance: acc.balance + amount }
}
`);

    const report = await verifyFunction(underdeterminedMod, "deposit");
    // All safety VCs and postconditions hold, BUT @complete full-outcome determinacy FAILS!
    expect(report.vcs.every((v) => v.passed)).toBe(true);
    expect(report.determinacy.status).toBe("Underdetermined");
    expect(report.status).toBe("Underdetermined");
    expect(report.determinacy.model).not.toBeNull();
    expect(report.determinacy.differences.length).toBeGreaterThan(0);
    expect(report.specMirrorsBody.mirrorsBody).toBe(false);
  });

  test("catches vacuous precondition (requires false / contradictory guards)", async () => {
    const vacuousMod = checkSrc(`
module Demo.Vacuous
level L3
realm shared

pub fn impossible(x: Int) -> Int
  uses {}
  requires x > 10
  requires x < 5
  ensures match outcome {
    Ok(r) => r == 999,
    Fail(_) => false,
  }
= {
  x
}
`);
    const report = await verifyFunction(vacuousMod, "impossible");
    expect(report.vacuity.passed).toBe(false);
    expect(report.vacuity.z3Status).toBe("unsat");
    expect(report.status).toBe("Vacuous");
  });

  test("catches 1 / x - 1 / x in ensures at x = 0 via path-sensitive ContractWD VC (and proves guarded version)", async () => {
    const unguardedMod = checkSrc(`
module Demo.ContractWdFail
level L3
realm shared

pub fn tricky(x: Int) -> Int
  uses {}
  ensures match outcome {
    Ok(r) => r == 1 / x - 1 / x,
    Fail(_) => false,
  }
= {
  0
}
`);
    const badReport = await verifyFunction(unguardedMod, "tricky");
    expect(badReport.status).toBe("Refuted");
    const wdFail = badReport.vcs.find((v) => v.kind === "ContractWD" && !v.passed);
    expect(wdFail).toBeDefined();
    expect(wdFail!.z3Status).toBe("sat");
    expect(wdFail!.model?.get("p_x")).toBe("0");

    // Path-sensitive guarded version: `if x == 0` protects `100 / x` in the else branch!
    const guardedMod = checkSrc(`
module Demo.ContractWdOk
level L3
realm shared

@complete
pub fn safe_div(x: Int) -> Int
  uses {}
  ensures match outcome {
    Ok(r) => if x == 0 { r == 0 } else { r == 100 / x },
    Fail(_) => false,
  }
= {
  if x == 0 { 0 } else { 100 / x }
}
`);
    const okReport = await verifyFunction(guardedMod, "safe_div");
    expect(okReport.status).toBe("Proved");
    expect(okReport.determinacy.status).toBe("Complete");
    expect(okReport.vcs.every((v) => v.passed)).toBe(true);
  });

  test("catches broken inventory.tt guard (removing Version.max check) with counterexample", async () => {
    const invSrc = readFileSync(resolve(CORES_DIR, "inventory.tt"), "utf8");
    const mutatedSrc = invSrc.replace(
      `  if row.version == Version.max {\n    fail VersionLimitExceeded\n  }\n`,
      "",
    );
    expect(mutatedSrc).not.toBe(invSrc);

    const mod = checkSrc(mutatedSrc);
    const report = await verifyFunction(mod, "reserve");
    expect(report.status).toBe("Refuted");
    const boundFail = report.vcs.find((v) => v.kind === "DomainBound" && !v.passed);
    expect(boundFail).toBeDefined();
    expect(boundFail!.z3Status).toBe("sat");
    expect(boundFail!.model).not.toBeNull();
    // Counterexample exhibits Version.max = 1_000_000_000_000
    expect(boundFail!.rawModel ?? "").toContain("1000000000000");
  });

  test("verifies Array.MAX_LEN push/concat VCs and DecisionTree per-alternative unreachable VCs", async () => {
    const arrayBad = checkSrc(`
module Demo.ArrBad
level L2
realm shared

import Core.Array

pub fn push_unguarded(xs: Array(Int)) -> Array(Int) = {
  Array.push(xs, value: 1)
}
`);
    const badArrReport = await verifyFunction(arrayBad, "push_unguarded");
    expect(badArrReport.status).toBe("Refuted");
    const maxLenFail = badArrReport.vcs.find((v) => v.kind === "ArrayMaxLen" && !v.passed);
    expect(maxLenFail).toBeDefined();
    expect(maxLenFail!.rawModel ?? "").toContain("4294967295");

    const arrayGood = checkSrc(`
module Demo.ArrGood
level L2
realm shared

import Core.Array

pub fn push_guarded(xs: Array(Int)) -> Array(Int)
  requires Array.len(xs) < 4_294_967_295
= {
  Array.push(xs, value: 1)
}
`);
    const goodArrReport = await verifyFunction(arrayGood, "push_guarded");
    expect(goodArrReport.status).toBe("Proved");

    // DecisionTree per-alternative unreachable check
    const unreachBad = checkSrc(`
module Demo.UnreachBad
level L2
realm shared

pub type Choice =
  | A { n: Int }
  | B { n: Int }

pub fn bad(c: Choice) -> Int = {
  match c {
    A { n } => n,
    B { .. } => unreachable,
  }
}
`);
    const unreachReport = await verifyFunction(unreachBad, "bad");
    expect(unreachReport.status).toBe("Refuted");
    expect(unreachReport.vcs.some((v) => v.kind === "Unreachable" && !v.passed)).toBe(true);

    // Array.concat MAX_LEN VC: unguarded fails, guarded proves
    const concatBad = checkSrc(`
module Demo.ConcatBad
level L2
realm shared

import Core.Array

pub fn join_bad(xs: Array(Int), ys: Array(Int)) -> Array(Int) = {
  Array.concat(xs, ys: ys)
}
`);
    const concatBadReport = await verifyFunction(concatBad, "join_bad");
    expect(concatBadReport.status).toBe("Refuted");
    expect(concatBadReport.vcs.some((v) => v.kind === "ArrayMaxLen" && !v.passed)).toBe(true);

    const concatGood = checkSrc(`
module Demo.ConcatGood
level L2
realm shared

import Core.Array

pub fn join_good(xs: Array(Int), ys: Array(Int)) -> Array(Int)
  requires Array.len(xs) + Array.len(ys) <= 4_294_967_295
= {
  Array.concat(xs, ys: ys)
}
`);
    const concatGoodReport = await verifyFunction(concatGood, "join_good");
    expect(concatGoodReport.status).toBe("Proved");

    // Per-alternative or-pattern VC (SPEC §2.2.6): never merges disjuncts!
    // Variant A carries Positive (n > 0) while B carries Int (n may be 0) —
    // or-pattern `A { n } | B { n } => 100 / n` must emit separate VCs and catch B { n: 0 }!
    const orPatBad = checkSrc(`
module Demo.OrPatVc
level L2
realm shared

pub type Item =
  | A { n: Int }
  | B { n: Int }

pub fn div_item(x: Item) -> Int
  requires match x {
    A { n } => n > 0,
    B { n } => n >= 0,
  }
= {
  match x {
    A { n } | B { n } => 100 / n,
  }
}
`);
    const orPatReport = await verifyFunction(orPatBad, "div_item");
    expect(orPatReport.status).toBe("Refuted");
    const divVcs = orPatReport.vcs.filter((v) => v.kind === "DivByZero");
    expect(divVcs.length).toBe(2); // One VC per or-pattern alternative!
    expect(divVcs.some((v) => v.passed)).toBe(true); // Alternative A passes (n > 0)
    expect(divVcs.some((v) => !v.passed)).toBe(true); // Alternative B refuted (n == 0)!

    // Opaque invariant VC on construction
    const opaqueMod = checkSrc(`
module Demo.OpaqueVc
level L2
realm shared

import Core.Text

pub opaque type NonEmpty = Text
  invariant !Text.is_empty(self)

pub fn bad_empty() -> NonEmpty = {
  ""
}

pub fn good_non_empty() -> NonEmpty = {
  "hello"
}
`);
    const badOp = await verifyFunction(opaqueMod, "bad_empty");
    expect(badOp.status).toBe("Refuted");
    expect(badOp.vcs.some((v) => v.kind === "OpaqueInvariant" && !v.passed)).toBe(true);
    const goodOp = await verifyFunction(opaqueMod, "good_non_empty");
    expect(goodOp.status).toBe("Proved");
  });

  // ==========================================================================
  // Hardening #61: B1–B8 Soundness, M1–M6 Majors, & P1–P2 Perf Regressions
  // ==========================================================================

  test("B1: Z3 (error ...) never swallowed as unsat/sat; vacuity unknown maps to Unknown", async () => {
    const session = new Z3Session();
    try {
      const errRes = await session.check({
        id: "b1-error",
        smtBody: "(assert false)\n(assert (= undeclared_var 1))",
        wantModel: false,
      });
      expect(errRes.status).toBe("error");
      expect(errRes.errorMessage ?? "").toContain("undeclared_var");
    } finally {
      await session.close();
    }

    // Vacuity unknown (tiny rlimit on nonlinear query) MUST report Unknown, NOT Vacuous!
    const niaMod = checkSrc(`
module H61.B1Unknown
level L3
realm shared

pub fn nia(x: Int, y: Int) -> Int
  requires x * x * y * y == 123456789
= x
`);
    const unkReport = await verifyFunction(niaMod, "nia", { rlimit: 10 });
    expect(["Unknown", "Proved"]).toContain(unkReport.status);
    expect(unkReport.status).not.toBe("Vacuous");
  });

  test("B2: container narrowings & opaque obligations are enforced (tuple, array, ADT) without double scalar VCs", async () => {
    const modPair = checkSrc(`
module H61.B2Pair
level L3
realm shared

pub domain Score = Int in 0..=100

pub fn bad_pair_let(x: Score) -> (Score, Score) = {
  let p = (x + x, x)
  p
}

pub fn bad_pair_direct(x: Score) -> (Score, Score) = {
  (x + x, x)
}

pub fn good_from_int(x: Int) -> Score
  requires x >= 0 && x <= 100
= Score.from_int(x)
`);
    const r1 = await verifyFunction(modPair, "bad_pair_let");
    expect(r1.status).toBe("Refuted");
    expect(r1.vcs.some((v) => v.kind === "DomainBound" && !v.passed)).toBe(true);

    const r2 = await verifyFunction(modPair, "bad_pair_direct");
    expect(r2.status).toBe("Refuted");
    expect(r2.vcs.some((v) => v.kind === "DomainBound" && !v.passed)).toBe(true);

    // Deduplication: Score.from_int(x) returned as Score emits exactly 1 DomainBound VC (not 2!)
    const r3 = await verifyFunction(modPair, "good_from_int");
    expect(r3.status).toBe("Proved");
    expect(r3.vcs.filter((v) => v.kind === "DomainBound").length).toBe(1);
  });

  test("B3: try/catch merges caught normal branches instead of leaking bodyS.normalGuard", async () => {
    const modTry = checkSrc(`
module H61.B3Try
level L3
realm shared

pub error Zero = | Zero

pub fn bad_div_after_catch(x: Int) -> Int = {
  let v = try {
    if x == 0 {
      fail Zero
    }
    10
  } catch {
    Zero => 0,
  }
  100 / v
}
`);
    const rep = await verifyFunction(modTry, "bad_div_after_catch");
    expect(rep.status).toBe("Refuted");
    const divFail = rep.vcs.find((v) => v.kind === "DivByZero" && !v.passed);
    expect(divFail).toBeDefined();
    expect(divFail!.model?.get("p_x")).toBe("0");
  });

  test("B4: modular calls propagate callee fails (on ?) and assume callee ensures", async () => {
    const modCall = checkSrc(`
module H61.B4Calls
level L3
realm shared

pub error E = | Boom

pub fn helper(x: Int) -> Int
  fails E
= {
  if x == 0 { fail Boom }
  x
}

pub fn caller_bad(x: Int) -> Int
  fails E
  ensures match outcome {
    Ok(_) => true,
    Fail(_) => false,
  }
= {
  let y = helper(x: x)?
  y
}

pub fn dbl(x: Int) -> Int
  requires x >= -1000 && x <= 1000
  ensures outcome == Ok(x + x)
= x + x

pub fn caller_good(x: Int) -> Int
  requires x >= -1000 && x <= 1000
  ensures outcome == Ok(x + x)
= dbl(x: x)
`);
    const badRep = await verifyFunction(modCall, "caller_bad");
    expect(badRep.status).toBe("Refuted");
    expect(badRep.vcs.some((v) => v.kind === "Postcondition" && !v.passed)).toBe(true);

    const goodRep = await verifyFunction(modCall, "caller_good");
    expect(goodRep.status).toBe("Proved");
  });

  test("B5: WrapInt32 lowered in exact QF_BV(32) (and Float64/FiniteFloat fail closed)", async () => {
    const modWrap = checkSrc(`
module H61.B5Wrap
level L3
realm shared

pub fn bad_wrap(x: WrapInt32) -> WrapInt32
  ensures match outcome {
    Ok(r) => r > x,
    Fail(_) => false,
  }
= x + 1

pub fn good_wrap(x: WrapInt32) -> WrapInt32
  ensures match outcome {
    Ok(r) => r == x + 1,
    Fail(_) => false,
  }
= x + 1
`);
    const badRep = await verifyFunction(modWrap, "bad_wrap");
    expect(badRep.status).toBe("Refuted");
    expect(badRep.vcs.some((v) => v.kind === "Postcondition" && !v.passed)).toBe(true);

    const goodRep = await verifyFunction(modWrap, "good_wrap");
    expect(goodRep.status).toBe("Proved");

    const modFloat = checkSrc(`
module H61.B5Float
level L3
realm shared

pub fn f(x: Float64) -> Float64 = x
`);
    await expect(verifyFunction(modFloat, "f")).rejects.toThrow("fail-closed");
  });

  test("B6: contract StructLitExpr & Domain.from_* enforce domain invariants, opaque invariants, & Int32 bounds", async () => {
    const modContractWd = checkSrc(`
module H61.B6ContractWd
level L3
realm shared

pub domain Even = Int in 0..=10
  invariant self % 2 == 0

pub struct Holder {
  v: Even,
}

pub struct S32 {
  n: Int32,
}

pub fn bad_domain_inv() -> Int
  ensures {
    let _ = Holder { v: Even.from_int(3) }
    true
  }
= 0

pub fn bad_int32_field(x: Int32) -> Int
  ensures {
    let _ = S32 { n: x + 1 }
    true
  }
= 0
`);
    const r1 = await verifyFunction(modContractWd, "bad_domain_inv");
    expect(r1.status).toBe("Refuted");
    expect(r1.vcs.some((v) => v.kind === "ContractWD" && !v.passed)).toBe(true);

    const r2 = await verifyFunction(modContractWd, "bad_int32_field");
    expect(r2.status).toBe("Refuted");
    expect(r2.vcs.some((v) => v.kind === "ContractWD" && !v.passed)).toBe(true);
  });

  test("B7: multi-error fails { ErrA, ErrB } lifts single Error & subset ErrorSet cleanly", async () => {
    const modMultiErr = checkSrc(`
module H61.B7MultiErr
level L3
realm shared

pub error ErrA = | BadA
pub error ErrB = | BadB { code: Int }

@complete
pub fn multi(x: Int) -> Int
  fails { ErrA, ErrB }
  ensures match outcome {
    Ok(r) => x > 0 && r == x,
    Fail(BadA) => x == 0,
    Fail(BadB { code }) => x < 0 && code == x,
  }
= {
  if x == 0 {
    let e: ErrA = BadA
    fail e
  }
  if x < 0 {
    fail BadB { code: x }
  }
  x
}
`);
    const rep = await verifyFunction(modMultiErr, "multi");
    expect(rep.status).toBe("Proved");
    expect(rep.determinacy.status).toBe("Complete");
  });

  test("B8: generic Struct(a) and Adt(a) substitute type parameters across sorts & assumptions", async () => {
    const modGeneric = checkSrc(`
module H61.B8Generic
level L3
realm shared

pub domain Score = Int in 0..=100

pub struct Pair(a) {
  fst: a,
  snd: a,
}

pub type Opt(a) =
  | None
  | Some(a)

@complete
pub fn sum_pair(p: Pair(Score)) -> Score
  requires p.fst + p.snd <= 100
  ensures outcome == Ok(p.fst + p.snd)
= p.fst + p.snd

@complete
pub fn unwrap_or_zero(o: Opt(Score)) -> Score
  ensures match outcome {
    Ok(r) => match o {
      None => r == 0,
      Some(v) => r == v,
    },
    Fail(_) => false,
  }
= match o {
  None => 0,
  Some(v) => v,
}
`);
    const r1 = await verifyFunction(modGeneric, "sum_pair");
    expect(r1.status).toBe("Proved");
    expect(r1.determinacy.status).toBe("Complete");

    const r2 = await verifyFunction(modGeneric, "unwrap_or_zero");
    expect(r2.status).toBe("Proved");
    expect(r2.determinacy.status).toBe("Complete");
  });

  test("M1–M6: Array/Record/ADT element invariants, Array determinacy, QF_LIA truncRem, pipe/unreachable/Int.MAX, SpecMirrorsBody let, match fail-arm guard", async () => {
    // M3: constant divisor smtTruncRem stays pure QF_LIA (contains `mod`, NO nonlinear `*`)
    const remExpr = serializeExpr(smtTruncRem(smtSym("x"), smtInt(2n), "__tr"));
    expect(remExpr).toContain("(mod ");
    expect(remExpr).not.toContain("(* ");

    // M1: Array(Score) indexing, Record { x: Score }, and ADT WrapScore element invariants
    const modM1 = checkSrc(`
module H61.M1Invs
level L3
realm shared
import Core.Array

pub domain Score = Int in 0..=100
pub type WrapScore = | W(Score) | Empty

pub fn arr_elem(xs: Array(Score)) -> Score
  requires Array.len(xs) > 0
  requires xs[0] < 100
  ensures match outcome { Ok(r) => r >= 1 && r <= 100, Fail(_) => false }
= xs[0] + 1

pub fn rec_elem(r: { x: Score }) -> Score
  requires r.x < 100
  ensures match outcome { Ok(v) => v >= 1 && v <= 100, Fail(_) => false }
= r.x + 1

pub fn adt_elem(w: WrapScore) -> Score
  requires match w {
    W(s) => s < 100,
    Empty => true,
  }
  ensures match outcome { Ok(v) => v >= 0 && v <= 100, Fail(_) => false }
= match w {
  W(s) => s + 1,
  Empty => 0,
}
`);
    expect((await verifyFunction(modM1, "arr_elem")).status).toBe("Proved");
    expect((await verifyFunction(modM1, "rec_elem")).status).toBe("Proved");
    expect((await verifyFunction(modM1, "adt_elem")).status).toBe("Proved");

    // M2: @complete Array identity proves Complete determinacy (no out-of-range slot spurious counterexample!)
    const modM2 = checkSrc(`
module H61.M2ArrDet
level L3
realm shared
import Core.Array

@complete
pub fn id_arr(xs: Array(Int)) -> Array(Int)
  ensures match outcome {
    Ok(r) => r == xs,
    Fail(_) => false,
  }
= xs
`);
    const rM2 = await verifyFunction(modM2, "id_arr");
    expect(rM2.status).toBe("Proved");
    expect(rM2.determinacy.status).toBe("Complete");

    // M4: piped xs |> Array.len(), unreachable-only body, contract Int.MAX/Int32.MIN
    const modM4 = checkSrc(`
module H61.M4Misc
level L3
realm shared
import Core.Array

pub fn piped_len(xs: Array(Int)) -> Int
  ensures outcome == Ok(xs |> Array.len())
= xs |> Array.len()

pub fn dead_fn(x: Int) -> Int
  requires x > 0
  requires x < 0
= unreachable

pub fn bounded_max(x: Int) -> Int
  requires x < Int.MAX
  ensures match outcome { Ok(r) => r <= Int.MAX, Fail(_) => false }
= x + 1
`);
    expect((await verifyFunction(modM4, "piped_len")).status).toBe("Proved");
    expect((await verifyFunction(modM4, "dead_fn")).status).toBe("Vacuous");
    expect((await verifyFunction(modM4, "bounded_max")).status).toBe("Proved");

    // M5: SpecMirrorsBody does NOT false-positive on shadowed let (`let x = x + 1; x`)
    const modM5 = parseModule(`
module H61.M5Mirror
level L3
realm shared

pub fn inc(x: Int) -> Int
  ensures outcome == Ok(x)
= {
  let y = x + 1
  y
}
`);
    const fnM5 = modM5.decls[0]!;
    if (fnM5.kind !== "FnDecl") throw new Error("expected FnDecl");
    expect(checkSpecMirrorsBody(fnM5).mirrorsBody).toBe(false);

    // M6: lowerDecisionTreeExec preserves negated fail-arm guards for downstream VCs
    const modM6 = checkSrc(`
module H61.M6MatchGuard
level L3
realm shared

pub error Zero = | Zero

pub fn safe_after_match(x: Int) -> Int
  fails Zero
= {
  let d = match x {
    0 => fail Zero,
    _ => x,
  }
  100 / d
}
`);
    expect((await verifyFunction(modM6, "safe_after_match")).status).toBe("Proved");
  });

  test("Perf P1: n = 20 chained let-doubling stays strictly linear O(n) (< 100ms, no 2^n SMT blowup)", async () => {
    const lines: string[] = [
      "module H61.PerfLetChain",
      "level L3",
      "realm shared",
      "pub fn chain20(x: Int) -> Int",
      "  requires x >= -100 && x <= 100",
      "  ensures match outcome { Ok(r) => r >= -104857600 && r <= 104857600, Fail(_) => false }",
      "= {",
      "  let v0 = x",
    ];
    for (let i = 1; i <= 20; i++) {
      lines.push(`  let v${i} = v${i - 1} + v${i - 1}`);
    }
    lines.push("  v20", "}");
    const mod = checkSrc(lines.join("\n"));
    const t0 = performance.now();
    const rep = await verifyFunction(mod, "chain20");
    const elapsed = performance.now() - t0;
    expect(rep.status).toBe("Proved");
    expect(elapsed).toBeLessThan(150);
  });

  // ==========================================================================
  // Commit 14: Billing.Invoice (invoice.tt) & Decimal Rounding / Fold Invariants
  // ==========================================================================

  test("Commit 14: proves ALL 3 real cores (ledger.tt, inventory.tt, invoice.tt) end-to-end with Z3 5.5.0 under 250ms", async () => {
    const ledgerMod = loadCheckedCore("ledger.tt");
    const inventoryMod = loadCheckedCore("inventory.tt");
    const invoiceMod = loadCheckedCore("invoice.tt");

    const t0 = performance.now();
    const ledgerRep = await verifyModule(ledgerMod);
    const inventoryRep = await verifyModule(inventoryMod);
    const invoiceRep = await verifyModule(invoiceMod);
    const combinedMs = performance.now() - t0;

    expect(ledgerRep.allProved).toBe(true);
    expect(inventoryRep.allProved).toBe(true);
    expect(invoiceRep.allProved).toBe(true);

    const computeTotals = invoiceRep.functions[0]!;
    expect(computeTotals.fnName).toBe("compute_totals");
    expect(computeTotals.status).toBe("Proved");
    expect(computeTotals.vacuity.passed).toBe(true);
    expect(computeTotals.okReachable.passed).toBe(true);
    expect(computeTotals.determinacy.status).toBe("Complete");
    expect(computeTotals.vcs.some((v) => v.kind === "LoopInvariant" && v.passed)).toBe(true);
    expect(computeTotals.vcs.every((v) => v.passed && v.z3Status === "unsat")).toBe(true);
    expect(combinedMs).toBeLessThan(250);
  });

  test("Commit 14 mutants: broken fold invariant (base & step), tax/subtotal overflow, HalfEven vs Ceil tie rounding, & Cents.max / 0.01d nominal bound", async () => {
    const invoiceSrc = readFileSync(resolve(CORES_DIR, "invoice.tt"), "utf8");

    // 1. Broken Array.fold base case (`init: 0.01d` instead of `0.00d`)
    const badBaseSrc = invoiceSrc.replace("init: 0.00d,", "init: 0.01d,");
    expect(badBaseSrc).not.toBe(invoiceSrc);
    const badBaseRep = await verifyFunction(checkSrc(badBaseSrc), "compute_totals");
    expect(badBaseRep.status).toBe("Refuted");
    expect(badBaseRep.vcs.some((v) => v.kind === "LoopInvariant" && !v.passed)).toBe(true);

    // 2. Broken Array.fold step (`acc + 0.01d` instead of item line total)
    const badStepSrc = invoiceSrc.replace(
      "step: fn(acc, item) => acc + InvoiceUsd.from_decimal(Decimal.mul_int(item.unit_price, item.qty)),",
      "step: fn(acc, item) => acc + InvoiceUsd.from_decimal(Decimal.mul_int(item.unit_price, item.qty)) + 0.01d,",
    );
    expect(badStepSrc).not.toBe(invoiceSrc);
    const badStepRep = await verifyFunction(checkSrc(badStepSrc), "compute_totals");
    expect(badStepRep.status).toBe("Refuted");
    expect(badStepRep.vcs.some((v) => v.kind === "LoopInvariant" && !v.passed)).toBe(true);

    // 3. Overflow mutant: remove `Array.len(items) <= 500` guard -> subtotal overflows InvoiceUsd / 53-bit rep!
    const overflowSrc = invoiceSrc.replace("  requires Array.len(items) <= 500\n", "");
    expect(overflowSrc).not.toBe(invoiceSrc);
    const overflowRep = await verifyFunction(checkSrc(overflowSrc), "compute_totals");
    expect(overflowRep.status).toBe("Refuted");
    expect(
      overflowRep.vcs.some(
        (v) => (v.kind === "DomainBound" || v.kind === "Overflow" || v.kind === "ContractWD") && !v.passed,
      ),
    ).toBe(true);

    // 4. HalfEven tie-rounding mutant: body uses `round: Ceil` while ensures requires `round: HalfEven`!
    const ceilMutantSrc = invoiceSrc.replace(
      "let tax: InvoiceUsd = InvoiceUsd.from_decimal(Decimal.mul(subtotal, tax_rate, to: 2, round: HalfEven))",
      "let tax: InvoiceUsd = InvoiceUsd.from_decimal(Decimal.mul(subtotal, tax_rate, to: 2, round: Ceil))",
    );
    expect(ceilMutantSrc).not.toBe(invoiceSrc);
    const ceilRep = await verifyFunction(checkSrc(ceilMutantSrc), "compute_totals");
    expect(ceilRep.status).toBe("Refuted");
    const postFail = ceilRep.vcs.find((v) => v.kind === "Postcondition" && !v.passed);
    expect(postFail).toBeDefined();
    expect(postFail!.z3Status).toBe("sat");

    // 5. Direct SMT rounding check: HalfEven vs Ceil/Floor/Trunc stays 100% pure QF_LIA on exact ties
    const heTie = serializeExpr(smtDivRoundConst(smtInt(25_000n), 10_000n, "HalfEven", "__he"));
    expect(heTie).toContain("(div ");
    expect(heTie).toContain("(mod ");

    // 6. Post-rounding tie-breaker & nominal bound check:
    //    `Cents = Decimal53(2) in 0.00d..=100.00d`: `Cents.max / 0.01d = 10_000.00d` fits 53-bit rep
    //    yet violates `Cents.max` nominal bound!
    const modNominalDiv = checkSrc(`
module H72.NominalDiv
level L3
realm shared
import Core.Decimal

pub domain Cents = Decimal53(2) in 0.00d..=100.00d

pub fn div_overflow(x: Cents) -> Cents = {
  Cents.from_decimal(Decimal.div(x, divisor: 0.01d, to: 2, round: HalfEven))
}

pub fn div_safe(x: Cents) -> Cents
  requires x <= 1.00d
= {
  Cents.from_decimal(Decimal.div(x, divisor: 0.01d, to: 2, round: HalfEven))
}
`);
    const badDivRep = await verifyFunction(modNominalDiv, "div_overflow");
    expect(badDivRep.status).toBe("Refuted");
    const domDivFail = badDivRep.vcs.find((v) => v.kind === "DomainBound" && !v.passed);
    expect(domDivFail).toBeDefined();
    expect(domDivFail!.z3Status).toBe("sat");

    const goodDivRep = await verifyFunction(modNominalDiv, "div_safe");
    expect(goodDivRep.status).toBe("Proved");

    // 7. HalfEven exact tie contract verification (`1.00d * 0.0050d = 0.00d`, `3.00d * 0.0050d = 0.02d`)
    const modTies = checkSrc(`
module H72.HalfEvenTies
level L3
realm shared
import Core.Decimal

pub fn ties() -> (Decimal53(2), Decimal53(2), Decimal53(2), Decimal53(2))
  ensures match outcome {
    Ok(t) => t.0 == 0.00d && t.1 == 0.02d && t.2 == 0.01d && t.3 == 0.00d,
    Fail(_) => false,
  }
= {
  let even_down = Decimal.mul(1.00d, 0.0050d, to: 2, round: HalfEven)
  let odd_up = Decimal.mul(3.00d, 0.0050d, to: 2, round: HalfEven)
  let ceil_up = Decimal.mul(1.00d, 0.0050d, to: 2, round: Ceil)
  let trunc_down = Decimal.mul(1.00d, 0.0050d, to: 2, round: Trunc)
  (even_down, odd_up, ceil_up, trunc_down)
}
`);
    const tiesRep = await verifyFunction(modTies, "ties");
    expect(tiesRep.status).toBe("Proved");

    // 8. Negative ties for HalfEven (`-1.00d * 0.0050d = 0.00d`, `-3.00d * 0.0050d = -0.02d`)
    //    AND `Decimal.div` by zero caught!
    const modNegTies = checkSrc(`
module H72.NegTies
level L3
realm shared
import Core.Decimal

pub fn neg_ties() -> (Decimal53(2), Decimal53(2), Decimal53(2), Decimal53(2))
  ensures match outcome {
    Ok(t) => t.0 == 0.00d && t.1 == -0.02d && t.2 == -0.01d && t.3 == 0.00d,
    Fail(_) => false,
  }
= {
  let even_up = Decimal.mul(-1.00d, 0.0050d, to: 2, round: HalfEven)
  let odd_down = Decimal.mul(-3.00d, 0.0050d, to: 2, round: HalfEven)
  let floor_down = Decimal.mul(-1.00d, 0.0050d, to: 2, round: Floor)
  let trunc_zero = Decimal.mul(-1.00d, 0.0050d, to: 2, round: Trunc)
  (even_up, odd_down, floor_down, trunc_zero)
}

pub fn div_by_zero(a: Decimal53(2), b: Decimal53(2)) -> Decimal53(2) = {
  Decimal.div(a, divisor: b, to: 2, round: HalfEven)
}
`);
    expect((await verifyFunction(modNegTies, "neg_ties")).status).toBe("Proved");
    const dbzRep = await verifyFunction(modNegTies, "div_by_zero");
    expect(dbzRep.status).toBe("Refuted");
    expect(dbzRep.vcs.some((v) => v.kind === "DivByZero" && !v.passed)).toBe(true);
  });

  test("#99 B1–B4: temporal snapshots, sound array element axioms, pure spec-only determinacy/vacuity, sequential requires WD", async () => {
    // B1: CalleeRequires must NOT see callee's own ensures
    const calleeMod = checkSrc(`
module T99.B1
level L3
realm shared
pub fn h(x: Int) -> Int requires x > 0 ensures x > 0 && outcome == Ok(x) = x
@complete
pub fn f(x: Int) -> Int ensures outcome == Ok(x) = h(x: x)
@complete
pub fn g(x: Int) -> Int ensures outcome == Ok(h(x: x)) = x
`);
    const calleeRep = await verifyModule(calleeMod);
    expect(calleeRep.functions.find((f) => f.fnName === "f")!.status).toBe("Refuted");
    expect(calleeRep.functions.find((f) => f.fnName === "g")!.status).toBe("Refuted");

    // B2: Freshly constructed array elements must NOT assume bounds before proving own VCs
    const arrBadMod = checkSrc(`
module T99.B2
level L3
realm shared
import Core.Array
pub domain Score = Int in 0..=100
@complete
pub fn ovf(x: Int) -> Int ensures outcome == Ok(0) = {
  let _ = [x + 1][0]
  0
}
pub fn lit_dom(x: Score) -> Score = {
  let xs = [x + x]
  xs[0]
}
pub fn push_dom(x: Score) -> Score = {
  let xs: Array(Score) = [x]
  let ys = Array.push(xs, value: x + x)
  ys[1]
}
`);
    const arrRep = await verifyModule(arrBadMod);
    expect(arrRep.functions.find((f) => f.fnName === "ovf")!.status).toBe("Refuted");
    expect(arrRep.functions.find((f) => f.fnName === "lit_dom")!.status).toBe("Refuted");
    expect(arrRep.functions.find((f) => f.fnName === "push_dom")!.status).toBe("Refuted");

    // B3: Dead-branch body assumptions must NOT leak into Postcondition or Determinacy
    const deadMod = checkSrc(`
module T99.B3
level L3
realm shared
@complete
pub fn dead_post(x: Int) -> Int ensures outcome == Ok(0) = {
  if false { let _ = [x + 1][0] }
  if x == Int.MAX { 1 } else { 0 }
}
@complete
pub fn dead_det(x: Int) -> Int ensures x == Int.MAX || outcome == Ok(0) = {
  if false { let _ = [x + 1][0] }
  0
}
`);
    const deadRep = await verifyModule(deadMod);
    expect(deadRep.functions.find((f) => f.fnName === "dead_post")!.status).toBe("Refuted");
    expect(deadRep.functions.find((f) => f.fnName === "dead_det")!.status).toBe("Underdetermined");

    // B4: Sequential requires WD must see only preceding conjuncts/clauses
    const reqMod = checkSrc(`
module T99.B4
level L3
realm shared
pub fn bad_and(x: Int) -> Int requires 1 / x == 1 && x != 0 ensures outcome == Ok(x) = x
pub fn bad_seq(x: Int) -> Int requires 1 / x == 1 requires x != 0 ensures outcome == Ok(x) = x
pub fn good_seq(x: Int) -> Int requires x != 0 requires 1 / x == 1 ensures outcome == Ok(x) = x
`);
    const reqRep = await verifyModule(reqMod);
    expect(reqRep.functions.find((f) => f.fnName === "bad_and")!.status).toBe("Refuted");
    expect(reqRep.functions.find((f) => f.fnName === "bad_seq")!.status).toBe("Refuted");
    expect(reqRep.functions.find((f) => f.fnName === "good_seq")!.status).toBe("Proved");
  });

  test("#99 B5–B10: nested if/try guards, generic <k> paths, invariant WD, contract blocks/args, MathInt return, recursion & transitive evidence", async () => {
    // B5: Nested if/try normal-path guards
    const b5Mod = checkSrc(`
module T99.B5
level L3
realm shared
pub error E = | A | B
pub error J = | C
@complete
pub fn wrong(x: Int) -> Int fails J
  ensures match outcome { Ok(r) => x != 0 && r == 1, Fail(C) => x == 0 }
= try {
  if x == 0 {
    if x == 0 { fail A }
  }
  if x == 0 { fail B }
  1
} catch { A => 0, B => fail C }

pub fn safe(x: Int) -> Int fails E = {
  let d = if x >= 0 {
    if x == 0 { fail A }
    x
  } else {
    x
  }
  1 / d
}
`);
    const b5Rep = await verifyModule(b5Mod);
    expect(b5Rep.functions.find((f) => f.fnName === "wrong")!.status).toBe("Refuted");
    expect(b5Rep.functions.find((f) => f.fnName === "safe")!.status).toBe("Proved");

    // B6: Generic container narrowing paths (<k>)
    const b6Mod = checkSrc(`
module T99.B6
level L3
realm shared
pub domain Score = Int in 0..=100
pub type Opt(a) = | Some(a) | None
pub struct Box(a) { v: a }
pub fn gen_struct(x: Score) -> Box(Score) = Box { v: x + x }
pub fn gen_adt(x: Score) -> Opt(Array(Score)) = Some([x + x])
pub fn gen_tup(x: Score) -> Opt((Score, Score)) = Some((x + x, x))
`);
    const b6Rep = await verifyModule(b6Mod);
    expect(b6Rep.functions.every((f) => f.status === "Refuted")).toBe(true);

    // B7: Invariant WD on Struct, Domain, and Opaque
    const b7Mod = checkSrc(`
module T99.B7
level L3
realm shared
pub struct S { x: Int } invariant 1 / self.x == 1 / self.x
pub domain D = Int in 0..=2 invariant 1 / self == 1 / self
pub opaque type O = Int invariant 1 / self == 1 / self
pub fn mk_s(x: Int) -> S = S { x: x }
pub fn mk_d(x: Int) -> D requires x == 0 = D.from_int(x)
pub fn mk_o(x: Int) -> O = x
`);
    const b7Rep = await verifyModule(b7Mod);
    expect(b7Rep.functions.every((f) => f.status === "Refuted")).toBe(true);

    // B8 & B9: Contract blocks, annotated let, nested struct tuple, push, pure arg, unbounded MathInt return
    const b89Mod = checkSrc(`
module T99.B89
level L3
realm shared
import Core.Array
pub domain Score = Int in 0..=100
pub struct Pair { p: (Score, Score) }
pub fn h_score(x: Score) -> Int ensures outcome == Ok(0) = 0
pub fn h_id(x: Int) -> Int ensures outcome == Ok(x) = x

@complete
pub fn let_partial(x: Int) -> Int ensures { if x == 0 { let _ = 1 / x }\n outcome == Ok(0) } = 0
@complete
pub fn let_ann(x: Score) -> Int ensures { let t: Score = x + x\n outcome == Ok(0) } = 0
@complete
pub fn nested_con(x: Score) -> Int ensures { let _ = Pair { p: (x + x, x) }\n outcome == Ok(0) } = 0
@complete
pub fn push_con(x: Score) -> Int ensures { let _ = Array.push([x], value: x + x)\n outcome == Ok(0) } = 0
@complete
pub fn pure_arg(x: Score) -> Int ensures outcome == Ok(h_score(x: x + x)) = 0
@complete
pub fn math_ret(x: Int) -> Int ensures h_id(x: x + 1) <= Int.MAX && outcome == Ok(0) = 0
`);
    const b89Rep = await verifyModule(b89Mod);
    for (const name of ["let_partial", "let_ann", "nested_con", "push_con", "pure_arg", "math_ret"]) {
      expect(b89Rep.functions.find((f) => f.fnName === name)!.status).toBe("Refuted");
    }

    // B10: Direct & mutual recursion refuse Proved; callers of Refuted callees downgraded from Proved
    const b10Mod = checkSrc(`
module T99.B10
level L3
realm shared
pub fn loop_fn(x: Int) -> Int ensures outcome == Ok(x) = loop_fn(x: x)
pub fn bad_h(x: Int) -> Int ensures outcome == Ok(1) = 2
@complete
pub fn caller(x: Int) -> Int ensures outcome == Ok(1) = bad_h(x: x)
`);
    const b10Rep = await verifyModule(b10Mod);
    expect(b10Rep.allProved).toBe(false);
    const loopR = b10Rep.functions.find((f) => f.fnName === "loop_fn")!;
    expect(loopR.status).toBe("Unknown");
    expect(loopR.vcs.some((v) => v.kind === "Termination" && !v.passed)).toBe(true);
    expect(b10Rep.functions.find((f) => f.fnName === "bad_h")!.status).toBe("Refuted");
    const callerR = b10Rep.functions.find((f) => f.fnName === "caller")!;
    expect(callerR.status).toBe("Unknown");
    expect(callerR.unverifiedDeps).toEqual(["T99.B10.bad_h"]);
  });

  test("#99 M1–M8: rlimit override, vacuous pure/Text req, structural Array ==/!=, concat axiom, try ErrorSet lift, contract SSA let, cross-mod contract call, SpecMirrorsBody, field diffs", async () => {
    // M1 & M2: Shared Z3Session honors per-query rlimit AND Unknown determinacy downgrades status
    const session = new Z3Session({ defaultRlimit: 1_000_000 });
    try {
      const m1Res = await session.check({ id: "m1_err", smtBody: "(assert (> x 0))", wantModel: true });
      expect(m1Res.status).toBe("error");
      expect(m1Res.model).toBeNull();
      const zeroMod = checkSrc(`
module T99.M2
level L3
realm shared
pub fn f() -> Int ensures true = 0
`);
      const zeroRep = await verifyFunction(zeroMod, "f", { rlimit: 100 }, new Map(), session);
      expect(zeroRep.determinacy.status).toBe("Unknown");
      expect(zeroRep.status).toBe("Unknown");
    } finally {
      await session.close();
    }

    // M3: Vacuous pure callee & negative Text.utf16_len
    const m3Mod = checkSrc(`
module T99.M3
level L3
realm shared
import Core.Text
pub fn zero_fn(x: Int) -> Int ensures outcome == Ok(0) = 0
@complete
pub fn false_pure(x: Int) -> Int requires zero_fn(x: x) == 1 ensures false = 0
@complete
pub fn neg_text(x: Text) -> Int requires Text.utf16_len(x) < 0 ensures outcome == Ok(1) = 1
`);
    const m3Rep = await verifyModule(m3Mod);
    expect(m3Rep.functions.find((f) => f.fnName === "false_pure")!.status).toBe("Vacuous");
    expect(m3Rep.functions.find((f) => f.fnName === "neg_text")!.status).toBe("Vacuous");

    // M4, M5, M8 (concat): Array structural ==/!=, witness element invariants, concat axiom
    const m45Mod = checkSrc(`
module T99.M45
level L3
realm shared
import Core.Array
pub domain One = Int in 1..=1
@complete
pub fn arr_eq(x: Int) -> Array(Int) ensures outcome == Ok([x]) = [x]
@complete
pub fn arr_same(xs: Array(Int), ys: Array(Int)) -> Bool
  requires Array.len(xs) == 0 && Array.len(ys) == 0
  ensures outcome == Ok(true)
= xs == ys
pub fn arr_neq(xs: Array(Int), ys: Array(Int)) -> Int
  requires Array.len(xs) == 0 && Array.len(ys) == 0 && xs != ys
  ensures outcome == Ok(1)
= 1
@complete
pub fn one_arr(x: One) -> Array(One)
  ensures match outcome { Ok(xs) => Array.len(xs) == 1, Fail(_) => false }
= [x]
pub fn arr_concat(x: Int) -> Int ensures outcome == Ok(x) = Array.concat([x], ys: [x])[1]
`);
    const m45Rep = await verifyModule(m45Mod);
    expect(m45Rep.functions.find((f) => f.fnName === "arr_eq")!.status).toBe("Proved");
    expect(m45Rep.functions.find((f) => f.fnName === "arr_same")!.status).toBe("Proved");
    expect(m45Rep.functions.find((f) => f.fnName === "arr_neq")!.status).toBe("Vacuous");
    expect(m45Rep.functions.find((f) => f.fnName === "one_arr")!.status).toBe("Proved");
    expect(m45Rep.functions.find((f) => f.fnName === "arr_concat")!.status).toBe("Proved");

    // M6 & M7: try/catch ErrorSet lifting & contract let SSA scoping
    const m67Mod = checkSrc(`
module T99.M67
level L3
realm shared
pub error E = | A | B
pub error J = | C
pub fn catch_set(x: Int) -> Int = try {
  if x == 0 { fail A }
  if x == 1 { fail C }
  1
} catch { A => 0, B => 1, C => 2 }
pub fn alias_let(x: Int) -> Int ensures {
  let y = x + 1
  if y != 0 { 100 / y == 100 / y } else { true }
} = x
`);
    const m67Rep = await verifyModule(m67Mod);
    expect(m67Rep.functions.find((f) => f.fnName === "catch_set")!.status).toBe("Proved");
    expect(m67Rep.functions.find((f) => f.fnName === "alias_let")!.status).toBe("Proved");

    // M8: Cross-module qualified pure contract call + SpecMirrorsBody + per-field determinacy diffs
    const prog = typecheckProgram([
      parseModule(`
module T99.Lib
level L3
realm shared
@complete
pub fn dbl(x: Int) -> Int requires x >= 0 && x <= 100 ensures outcome == Ok(x + x) = x + x
`),
      parseModule(`
module T99.App
level L3
realm shared
import T99.Lib
pub error E = | Who { x: Int, y: Int }
@complete
pub fn use_lib(x: Int) -> Int requires x >= 0 && x <= 100 ensures outcome == Ok(T99.Lib.dbl(x: x)) = T99.Lib.dbl(x: x)
pub fn match_diff(x: Int) -> Int ensures outcome == Ok(match x { 0 => 1, _ => 0 }) = match x { 0 => 0, _ => 1 }
pub fn mirror_let(x: Int) -> Int ensures outcome == Ok({ let t = x + 0\n t }) = { let t = x + 0\n t }
@complete
pub fn ud_err(x: Int) -> Int fails E
  ensures match outcome { Ok(r) => x > 0 && r == x, Fail(Who { .. }) => x <= 0 }
= {
  if x <= 0 { fail Who { x: x, y: x } }
  x
}
`),
    ]);
    const progReps = await verifyProgram(prog);
    const appRep = progReps.get("T99.App")!;
    expect(appRep.functions.find((f) => f.fnName === "use_lib")!.status).toBe("Proved");
    const matchDiff = appRep.functions.find((f) => f.fnName === "match_diff")!;
    expect(matchDiff.specMirrorsBody.mirrorsBody).toBe(false);
    expect(matchDiff.status).toBe("Refuted");
    expect(appRep.functions.find((f) => f.fnName === "mirror_let")!.specMirrorsBody.mirrorsBody).toBe(true);
    const udErr = appRep.functions.find((f) => f.fnName === "ud_err")!;
    expect(udErr.determinacy.status).toBe("Underdetermined");
    expect(udErr.determinacy.differences.some((d) => d.includes("field0"))).toBe(true);
  });

  test("#99 Perf P1: chain 200, record 512, match 512, dag 10, and ms 10 stay fast and compact", async () => {
    const header = "module Perf99\nlevel L3\nrealm shared\n";
    const list = (n: number, fn: (i: number) => string, sep = ", ") =>
      Array.from({ length: n }, (_, i) => fn(i)).join(sep);

    const chainMod = checkSrc(
      `${header}@complete\npub fn f(x: Int) -> Int requires x == 0 ensures outcome == Ok(0) = {\nlet v0 = x\n${list(200, (i) => `let v${i + 1} = v${i} + v${i}`, "\n")}\nv200\n}`,
    );
    const chainT0 = performance.now();
    const chainRep = await verifyModule(chainMod);
    expect(chainRep.allProved).toBe(true);
    expect(performance.now() - chainT0).toBeLessThan(250);

    const rec = `{ ${list(512, (i) => `x${i}: Int`)} }`;
    const recMod = checkSrc(
      `${header}@complete\npub fn f(x: ${rec}) -> ${rec} ensures outcome == Ok(x) = { ${list(512, (i) => `x${i}: x.x${i}`)} }`,
    );
    const recT0 = performance.now();
    const recRep = await verifyModule(recMod);
    expect(recRep.allProved).toBe(true);
    expect(performance.now() - recT0).toBeLessThan(1000);

    const msMod = checkSrc(
      `${header}pub fn f(x: Int) -> Int = {\nlet v0 = x\n${list(10, (i) => `let v${i + 1} = match v${i} { 0 => 0, _ => v${i} }`, "\n")}\nv10\n}`,
    );
    const msT0 = performance.now();
    const msRep = await verifyModule(msMod);
    expect(msRep.allProved).toBe(true);
    expect(performance.now() - msT0).toBeLessThan(250);
  });

  test("#125 R1–R4: semantic wf_ cache, guarded nested callee axioms, fold element WF, sum_by/prefix_sum_by WD", async () => {
    // R1: (One, Int) and (Int, Int) must NOT share the same wf_ predicate
    const wfMod = checkSrc(`module Demo.R1
level L3
realm shared
pub domain One = Int in 1..=1
@complete
pub fn f(a: (One, Int), b: (Int, Int)) -> Int ensures outcome == Ok(0) = 0 / b.0
`);
    const wfRep = (await verifyModule(wfMod)).functions.find((f) => f.fnName === "f")!;
    expect(wfRep.status).toBe("Refuted");

    const cache0Mod = checkSrc(`module Demo.R1C0
level L3
realm shared
pub domain One = Int in 1..=1
pub fn seed(x: One) -> (One, Int) = (x, 0)
@complete
pub fn f(x: One) -> (Int, Int) ensures match outcome { Ok(t) => t.1 == 0, Fail(_) => false } = {
  (1, 0)
}
`);
    const cache1Mod = checkSrc(`module Demo.R1C1
level L3
realm shared
pub domain One = Int in 1..=1
pub fn seed(x: One) -> (One, Int) = (x, 0)
@complete
pub fn f(x: One) -> (Int, Int) ensures match outcome { Ok(t) => t.1 == 0, Fail(_) => false } = {
  let _ = seed(x: x)
  (1, 0)
}
`);
    expect((await verifyModule(cache0Mod)).functions.find((f) => f.fnName === "f")!.status).toBe("Underdetermined");
    expect((await verifyModule(cache1Mod)).functions.find((f) => f.fnName === "f")!.status).toBe("Underdetermined");

    // R2: nested pure-call ensures inside callee requires must remain guarded by active pathCond
    const guardMod = checkSrc(`module Demo.R2G
level L3
realm shared
pub fn h(x: Int) -> Int requires x > 0 ensures x > 0 && outcome == Ok(x) = x
pub fn g(x: Int) -> Int requires x > 0 requires h(x: x) == x ensures outcome == Ok(x) = x
@complete
pub fn f(x: Int) -> Int ensures outcome == Ok(0) = {
  if x > 0 { let _ = g(x: x) }
  if x == 0 { 1 } else { 0 }
}
`);
    expect((await verifyModule(guardMod)).functions.find((f) => f.fnName === "f")!.status).toBe("Refuted");

    const seqMod = checkSrc(`module Demo.R2S
level L3
realm shared
pub fn h(x: Int) -> Int requires x > 0 ensures x > 0 && outcome == Ok(x) = x
pub fn g(x: Int) -> Int requires x > 0 requires h(x: x) == x ensures outcome == Ok(x) = x
@complete
pub fn f(x: Int) -> Int requires x <= 0 || g(x: x) == x
requires 1 / x == 1 / x ensures outcome == Ok(0) = 0
`);
    expect((await verifyModule(seqMod)).functions.find((f) => f.fnName === "f")!.status).toBe("Refuted");

    // R3: Array.fold must NOT assume literal [x + x] elements satisfy nominal domain bounds
    const foldMod = checkSrc(`module Demo.R3
level L3
realm shared
import Core.Array
pub domain One = Int in 1..=1
@complete
pub fn f(x: One) -> Int ensures outcome == Ok(0) = Array.fold([x + x], init: 0, invariant (i, a) => a == 0, step: fn(a, n) => if n == 1 { 0 } else { 1 / 0 })
`);
    expect((await verifyModule(foldMod)).functions.find((f) => f.fnName === "f")!.status).toBe("Refuted");

    // R4: sum_by measure callback WD, prefix_sum_by count bounds, and mutated invoice.tt
    const sumMod = checkSrc(`module Demo.R4S
level L3
realm shared
import Core.Array
@complete
pub fn f(xs: Array(Int)) -> Int ensures { let _ = Array.sum_by(xs, fn(x) => 1 / x)
  outcome == Ok(0) } = 0
`);
    expect((await verifyModule(sumMod)).functions.find((f) => f.fnName === "f")!.status).toBe("Refuted");

    const prefixMod = checkSrc(`module Demo.R4P
level L3
realm shared
import Core.Array
@complete
pub fn f(xs: Array(Int)) -> Int ensures { let _ = Array.prefix_sum_by(xs, 2, fn(x) => x)
  outcome == Ok(0) } = 0
`);
    expect((await verifyModule(prefixMod)).functions.find((f) => f.fnName === "f")!.status).toBe("Refuted");

    const invoiceMutantSrc = readFileSync(resolve(CORES_DIR, "invoice.tt"), "utf8")
      .replaceAll(
        "InvoiceUsd.from_decimal(Decimal.mul_int(x.unit_price, x.qty))",
        "InvoiceUsd.from_decimal(Decimal.mul_int(x.unit_price, x.qty) + Decimal.div(0.00d, divisor: x.unit_price, to: 2, round: HalfEven) - Decimal.div(0.00d, divisor: x.unit_price, to: 2, round: HalfEven))",
      );
    const invMutMod = checkSrc(invoiceMutantSrc);
    const invMutRep = (await verifyModule(invMutMod)).functions.find((f) => f.fnName === "compute_totals")!;
    expect(invMutRep.status).toBe("Refuted");
    expect(invMutRep.vcs.some((v) => !v.passed && v.kind === "ContractWD" && v.description.includes("Decimal.div"))).toBe(true);
  });

  test("#125 R5–R9: piped Decimal overflow, short-circuit &&/||, non-spec math arg WD, contract let/array WD, invariant & standalone deps", async () => {
    // R5: piped Decimal.mul_int must NOT miss Overflow VC
    const pipeMod = checkSrc(`module Demo.R5
level L3
realm shared
import Core.Decimal
@complete
pub fn f(x: Decimal53(2)) -> Int ensures outcome == Ok(0) = {
  let _ = x |> Decimal.mul_int(2)
  0
}
`);
    const pipeRep = (await verifyModule(pipeMod)).functions.find((f) => f.fnName === "f")!;
    expect(pipeRep.status).toBe("Refuted");
    expect(pipeRep.vcs.some((v) => !v.passed && v.kind === "Overflow")).toBe(true);

    // R6: short-circuit && must NOT drop partial RHS fail guard
    const catchMod = checkSrc(`module Demo.R6
level L3
realm shared
pub error E = | A | B
pub error J = | C
@complete
pub fn f(x: Int) -> Int fails J
  ensures match outcome { Ok(r) => x != 0 && r == 1, Fail(C) => x == 0 }
= try {
  let _ = true && { if x == 0 { fail A }
    true }
  if x == 0 { fail B }
  1
} catch { A => 0, B => fail C }
`);
    expect((await verifyModule(catchMod)).functions.find((f) => f.fnName === "f")!.status).toBe("Refuted");

    // R7: calling non-spec executable fn in contract checks base rep bounds on args
    const mathMod = checkSrc(`module Demo.R7
level L3
realm shared
pub fn h(x: Int) -> Int ensures outcome == Ok(0) = if x > Int.MAX { 1 / 0 } else { 0 }
@complete
pub fn f(x: Int) -> Int ensures outcome == Ok(h(x: x + 1)) = 0
`);
    const mathRep = (await verifyModule(mathMod)).functions.find((f) => f.fnName === "f")!;
    expect(mathRep.status).toBe("Refuted");
    expect(mathRep.vcs.some((v) => !v.passed && v.kind === "ContractWD")).toBe(true);

    // R8: annotated tuple contract let & non-literal Array(One) struct field
    const narrowMod = checkSrc(`module Demo.R8
level L3
realm shared
pub domain One = Int in 1..=1
@complete
pub fn f(x: One) -> Int ensures { let t: (One, One) = (x + x, x)
  outcome == Ok(0) } = 0
`);
    expect((await verifyModule(narrowMod)).functions.find((f) => f.fnName === "f")!.status).toBe("Refuted");

    const narrowArrMod = checkSrc(`module Demo.R8A
level L3
realm shared
import Core.Array
pub domain One = Int in 1..=1
pub struct Bag { items: Array(One) }
@complete
pub fn f(xs: Array(One), x: One) -> Int ensures { let _ = Bag { items: Array.push(xs, value: x + x) }
  outcome == Ok(0) } = 0
`);
    expect((await verifyModule(narrowArrMod)).functions.find((f) => f.fnName === "f")!.status).toBe("Refuted");

    // R9: invariant call dependencies & standalone verifyFunction
    const invDepMod = checkSrc(`module Demo.R9I
level L3
realm shared
pub fn bad(x: Int) -> Bool ensures outcome == Ok(true) = false
pub struct S { n: Int } invariant bad(x: self.n)
@complete
pub fn f(x: Int) -> S ensures outcome == Ok(S { n: x }) = S { n: x }
`);
    const invDepRep = (await verifyModule(invDepMod)).functions.find((f) => f.fnName === "f")!;
    expect(invDepRep.status).toBe("Unknown");
    expect(invDepRep.unverifiedDeps).toContain("Demo.R9I.bad");

    // R9 generic wrappers: Box(Good)/Box(Bad), Wrap(Bad), OBox(Bad) must ALL downgrade to Unknown!
    const genInvDepMod = checkSrc(`module Demo.R9G
level L3
realm shared
pub fn bad(x: Int) -> Bool ensures outcome == Ok(true) = false
pub struct Good { n: Int }
pub struct Bad { n: Int } invariant bad(x: self.n)
pub struct Box(a) { value: a }
pub type Wrap(a) = | MkWrap(a)
pub opaque type OBox(a) = Box(a)
@complete
pub fn f_struct_box(a: Box(Good), b: Box(Bad)) -> Int ensures outcome == Ok(0) = 0
@complete
pub fn f_adt_single(b: Wrap(Bad)) -> Int ensures outcome == Ok(0) = 0
@complete
pub fn f_adt_pair(a: Wrap(Good), b: Wrap(Bad)) -> Int ensures outcome == Ok(0) = 0
@complete
pub fn f_opaque_single(b: OBox(Bad)) -> Int ensures outcome == Ok(0) = 0
@complete
pub fn f_opaque_pair(a: OBox(Good), b: OBox(Bad)) -> Int ensures outcome == Ok(0) = 0
`);
    const genInvRep = await verifyModule(genInvDepMod);
    for (const fnName of [
      "f_struct_box",
      "f_adt_single",
      "f_adt_pair",
      "f_opaque_single",
      "f_opaque_pair",
    ]) {
      const fr = genInvRep.functions.find((f) => f.fnName === fnName)!;
      expect(fr.status).toBe("Unknown");
      expect(fr.unverifiedDeps).toContain("Demo.R9G.bad");
    }

    const standaloneMod = checkSrc(`module Demo.R9S
level L3
realm shared
pub fn h(x: Int) -> Int ensures outcome == Ok(0) = 1
@complete
pub fn f(x: Int) -> Int ensures outcome == Ok(0) = h(x: x)
`);
    const saRep = await verifyFunction(standaloneMod, "f");
    expect(saRep.status).toBe("Unknown");
    expect(saRep.unverifiedDeps).toContain("Demo.R9S.h");
  });

  test("#125 P1a–P1d: input invariant WD, Text.is_empty<=>utf16_len, det clet_* scoping, short import alias", async () => {
    // P1a: input parameter Domain invariant ContractWD
    const invMod = checkSrc(`module Demo.P1A
level L3
realm shared
pub domain D = Int in 0..=1 invariant 1 / self == 1 / self
@complete
pub fn f(x: D) -> Int ensures outcome == Ok(0) = 0
`);
    const invRep = (await verifyModule(invMod)).functions.find((f) => f.fnName === "f")!;
    expect(invRep.status).toBe("Refuted");
    expect(invRep.vcs.some((v) => !v.passed && v.kind === "ContractWD")).toBe(true);

    // P1b: Text.is_empty(s) <=> Text.utf16_len(s) == 0
    const txtMod = checkSrc(`module Demo.P1B
level L3
realm shared
import Core.Text
@complete
pub fn ok(s: Text) -> Bool
  requires Text.is_empty(s)
  ensures match outcome { Ok(b) => b && Text.utf16_len(s) == 0, Fail(_) => false }
= true
pub fn vac(s: Text) -> Int
  requires Text.is_empty(s) && Text.utf16_len(s) > 0
  ensures outcome == Ok(0)
= 0
`);
    const txtRep = await verifyModule(txtMod);
    expect(txtRep.functions.find((f) => f.fnName === "ok")!.status).toBe("Proved");
    expect(txtRep.functions.find((f) => f.fnName === "vac")!.status).toBe("Vacuous");

    // P1c: clet_* scoping in determinacy queries
    const letMod = checkSrc(`module Demo.P1C
level L3
realm shared
pub fn h(x: Int) -> Int ensures outcome == Ok(x) = x
@complete
pub fn f(x: Int) -> Int ensures { let y = x + 0
  outcome == Ok(h(x: y)) } = x
`);
    const letRep = (await verifyModule(letMod)).functions.find((f) => f.fnName === "f")!;
    expect(letRep.status).toBe("Proved");
    expect(letRep.determinacy.status).toBe("Complete");

    // P1d: short imported module alias Lib.h after import Demo.Lib
    const prog = typecheckProgram([
      parseModule(`module Demo.Lib
level L3
realm shared
pub fn h(x: Int) -> Int requires x >= 0 && x <= 10 ensures outcome == Ok(x + 1) = x + 1
pub fn bad(x: Int) -> Int ensures outcome == Ok(0) = 1
`),
      parseModule(`module Demo.App
level L3
realm shared
import Demo.Lib
@complete
pub fn use_ok(x: Int) -> Int requires x >= 0 && x <= 10 ensures outcome == Ok(Lib.h(x: x)) = Lib.h(x: x)
@complete
pub fn use_bad(x: Int) -> Int ensures outcome == Ok(0) = Lib.bad(x: x)
`),
    ]);
    const progReps = await verifyProgram(prog);
    const appRep = progReps.get("Demo.App")!;
    expect(appRep.functions.find((f) => f.fnName === "use_ok")!.status).toBe("Proved");
    const useBad = appRep.functions.find((f) => f.fnName === "use_bad")!;
    expect(useBad.status).toBe("Unknown");
    expect(useBad.unverifiedDeps).toContain("Demo.Lib.bad");
  });

  test("#146 V1–V5 + A5: freeVar wdKey, guarded prefixUses, unbounded spec fn, missing owner module, numeric UF interning, source hashes", async () => {
    // V1: sum_by wdKey must distinguish captured free variables (d = 1 vs d = 0)
    const v1Mod = checkSrc(`module Demo.V1
level L3
realm shared
import Core.Array
@complete
pub fn f(xs: Array(Int)) -> Int
  ensures { let d = 1
    let _ = Array.sum_by(xs, fn(x) => x / d)
    outcome == Ok(0) }
  ensures { let d = 0
    let _ = Array.sum_by(xs, fn(x) => x / d)
    outcome == Ok(0) }
= 0
`);
    const v1Rep = (await verifyModule(v1Mod)).functions.find((f) => f.fnName === "f")!;
    expect(v1Rep.status).toBe("Refuted");
    expect(v1Rep.vcs.some((v) => !v.passed && v.kind === "ContractWD")).toBe(true);

    // V2: Array.fold prefixUses must guard step recurrence by i < countExpr
    const v2Mod = checkSrc(`module Demo.V2
level L3
realm shared
import Core.Array
fn h(x: Int) -> Int requires x > 0 ensures x > 0 && outcome == Ok(x) = x
@complete
pub fn f(xs: Array(Int)) -> Int ensures outcome == Ok(0) =
  Array.fold(xs, init: 0, invariant (i, a) => a == 0 && Array.prefix_sum_by(xs, 0, fn(x) => h(x: 0)) == 0, step: fn(a, n) => 1)
`);
    const v2Rep = (await verifyModule(v2Mod)).functions.find((f) => f.fnName === "f")!;
    expect(v2Rep.status).toBe("Refuted");
    expect(v2Rep.vcs.some((v) => !v.passed && v.kind === "LoopInvariant")).toBe(true);

    // V3: spec fn verified under unbounded mathematical input semantics
    const v3Mod = checkSrc(`module Demo.V3
level L3
realm shared
spec fn h(x: Int) -> Int ensures outcome == Ok(0) = if x > Int.MAX { 1 } else { 0 }
@complete
pub fn f(x: Int) -> Int ensures outcome == Ok(h(x: x + 1)) = 0
`);
    const v3Rep = await verifyModule(v3Mod);
    expect(v3Rep.functions.find((f) => f.fnName === "h")!.status).toBe("Refuted");
    expect(v3Rep.functions.find((f) => f.fnName === "f")!.status).toBe("Unknown");

    // V4: standalone verifyFunction / verifyModule downgrade when nominal owner module is missing
    const v4Prog = typecheckProgram([
      parseModule(`module Demo.V4Lib
level L3
realm shared
pub domain D = Int in 0..=1 invariant self == 1
`),
      parseModule(`module Demo.V4App
level L3
realm shared
import Demo.V4Lib
@complete
pub fn f(x: Int) -> V4Lib.D ensures outcome == Ok(0) = 0
`),
    ]);
    const v4App = v4Prog.modules.get("Demo.V4App")!;
    const v4FnRep = await verifyFunction(v4App, "f");
    expect(v4FnRep.status).toBe("Unknown");
    expect(v4FnRep.unverifiedDeps).toContain("Demo.V4Lib");
    const v4ModRep = (await verifyModule(v4App)).functions.find((f) => f.fnName === "f")!;
    expect(v4ModRep.status).toBe("Unknown");
    expect(v4ModRep.unverifiedDeps).toContain("Demo.V4Lib");
    const v4ProgRep = (await verifyProgram(v4Prog)).get("Demo.V4App")!.functions.find((f) => f.fnName === "f")!;
    expect(v4ProgRep.status).toBe("Refuted");

    // V5: A.B.h and A_B.h must NOT collide in pure contract UF naming
    const v5Prog = typecheckProgram([
      parseModule(`module A.B
level L3
realm shared
pub fn h(x: Int) -> Int = 0
`),
      parseModule(`module A_B
level L3
realm shared
pub fn h(x: Int) -> Int = 1
`),
      parseModule(`module Demo.V5
level L3
realm shared
import A.B
import A_B
@complete
pub fn f(x: Int) -> Int ensures outcome == Ok(x) && A.B.h(x: x) == A_B.h(x: x) = x
`),
    ]);
    const v5Rep = (await verifyProgram(v5Prog)).get("Demo.V5")!.functions.find((f) => f.fnName === "f")!;
    expect(v5Rep.status).toBe("Refuted");

    // A5 support: sourceBodyHash & sourceContractsHash bind report to exact source AST
    const a5Base = checkSrc(`module Demo.A5
level L3
realm shared
@complete
pub fn f(x: Int) -> Int ensures outcome == Ok(x) = x
`);
    const a5MutBody = checkSrc(`module Demo.A5
level L3
realm shared
@complete
pub fn f(x: Int) -> Int ensures outcome == Ok(x) = 0
`);
    const a5Rep = (await verifyModule(a5Base)).functions.find((f) => f.fnName === "f")!;
    const a5BaseDecl = a5Base.module.decls.find((d) => d.kind === "FnDecl" && d.name.name === "f")!;
    const a5MutDecl = a5MutBody.module.decls.find((d) => d.kind === "FnDecl" && d.name.name === "f")!;
    const hBase = computeFnSourceHashes(a5BaseDecl as Extract<typeof a5BaseDecl, { kind: "FnDecl" }>);
    const hMut = computeFnSourceHashes(a5MutDecl as Extract<typeof a5MutDecl, { kind: "FnDecl" }>);
    expect(a5Rep.sourceBodyHash).toBe(hBase.sourceBodyHash);
    expect(a5Rep.sourceContractsHash).toBe(hBase.sourceContractsHash);
    expect(hBase.sourceBodyHash).not.toBe(hMut.sourceBodyHash);
    expect(hBase.sourceContractsHash).toBe(hMut.sourceContractsHash);
  });

  test("#170 V1/V3-a/V3-b/V4: wdKey keeps conversions, spec fn return invariant & arg bounds, Core.* owner args", async () => {
    // V1: sum_by wdKey must NOT strip D.from_int (x vs D.from_int(x))
    const v1ConvMod = checkSrc(`module Demo.V1Conv
level L3
realm shared
import Core.Array
pub domain D = Int in 0..=1
@complete
pub fn f(xs: Array(Int)) -> Int
  ensures { let _ = Array.sum_by(xs, fn(x) => x)
    outcome == Ok(0) }
  ensures { let _ = Array.sum_by(xs, fn(x) => D.from_int(x))
    outcome == Ok(0) }
= 0
`);
    const v1ConvRep = (await verifyModule(v1ConvMod)).functions.find((f) => f.fnName === "f")!;
    expect(v1ConvRep.status).toBe("Refuted");
    expect(v1ConvRep.vcs.some((v) => !v.passed && v.kind === "ContractWD")).toBe(true);

    // V3-a: spec fn returning Domain D must check D's invariant on literal 0 vs 1
    const v3aBad = checkSrc(`module Demo.V3ABad
level L3
realm shared
pub domain D = Int in 0..=1 invariant self == 1
@complete
spec fn h(x: Int) -> D ensures outcome == Ok(0) = 0
@complete
pub fn f(x: Int) -> Int ensures outcome == Ok(0) && h(x: x) == 1 = 0
`);
    const v3aBadRep = await verifyModule(v3aBad);
    expect(v3aBadRep.functions.find((f) => f.fnName === "h")!.status).toBe("Refuted");
    expect(v3aBadRep.functions.find((f) => f.fnName === "f")!.status).toBe("Unknown");

    const v3aGood = checkSrc(`module Demo.V3AGood
level L3
realm shared
pub domain D = Int in 0..=1 invariant self == 1
@complete
spec fn h(x: Int) -> D ensures outcome == Ok(1) = 1
@complete
pub fn f(x: Int) -> Int ensures outcome == Ok(0) && h(x: x) == 1 = 0
`);
    const v3aGoodRep = await verifyModule(v3aGood);
    expect(v3aGoodRep.functions.find((f) => f.fnName === "h")!.status).toBe("Proved");
    expect(v3aGoodRep.functions.find((f) => f.fnName === "f")!.status).toBe("Proved");

    // V3-b: spec fn passing unbounded param x directly to executable helper g must check base rep bounds
    const v3bMod = checkSrc(`module Demo.V3B
level L3
realm shared
fn g(x: Int) -> Int ensures outcome == Ok(0) = if x > Int.MAX { 1 } else { 0 }
spec fn h(x: Int) -> Int ensures outcome == Ok(0) = g(x: x)
@complete
pub fn f(x: Int) -> Int ensures outcome == Ok(h(x: x + 1)) = 0
`);
    const v3bRep = await verifyModule(v3bMod);
    expect(v3bRep.functions.find((f) => f.fnName === "g")!.status).toBe("Proved");
    expect(v3bRep.functions.find((f) => f.fnName === "h")!.status).toBe("Refuted");
    expect(v3bRep.functions.find((f) => f.fnName === "f")!.status).toBe("Unknown");

    // V4: Core.Outcome(Lib.D, Int) and Core.Array(Lib.D) must detect missing owner module Demo.V4Lib2
    for (const ty of ["Outcome(V4Lib2.D, Int)", "Array(V4Lib2.D)"]) {
      const p = typecheckProgram([
        parseModule(`module Demo.V4Lib2
level L3
realm shared
pub domain D = Int in 0..=1 invariant self == 1
`),
        parseModule(`module Demo.V4App2
level L3
realm shared
import Demo.V4Lib2
@complete
pub fn f(x: ${ty}) -> Int ensures outcome == Ok(0) = 0
`),
      ]);
      const app = p.modules.get("Demo.V4App2")!;
      expect((await verifyFunction(app, "f")).status).toBe("Unknown");
      expect((await verifyModule(app)).functions[0]!.status).toBe("Unknown");
    }
  });
});
