/**
 * Taut Phase 0B — Tests for `taut.contracts.lock` (`lockfile.ts`) and
 * Z3 5.5.0 Semantic Contract Differ (`audit_diff.ts`).
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §4.4, §4.5.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseModule } from "../../0a-kernel/src/parser.ts";
import { typecheckModule } from "../../0a-kernel/src/typecheck.ts";
import { verifyModule } from "../src/vcgen.ts";
import {
  buildLockfile,
  buildModuleLock,
  hashLockfile,
  parseLockfile,
  serializeLockfile,
} from "../src/lockfile.ts";
import { diffContracts, diffFunctionContracts, diffLockfilesMetadata } from "../src/audit_diff.ts";
import { Z3Session } from "../src/z3_runner.ts";

function compile(src: string) {
  return typecheckModule(parseModule(src));
}

describe("taut.contracts.lock determinism & metadata", () => {
  test("round-trips deterministically and excludes private helper uses churn", async () => {
    const srcA = `
module Billing.Fee
level L3
realm server

fn private_helper(x: Int) -> Int
  requires x >= 0 && x <= 1000
  ensures match outcome {
    Ok(r) => r == x + 1,
    Fail(_) => false,
  }
= { x + 1 }

@complete
pub fn fee(amount: Int) -> Int
  requires amount >= 0 && amount <= 1000
  ensures match outcome {
    Ok(r) => r == amount + 1,
    Fail(_) => false,
  }
= {
  private_helper(x: amount)
}
`;
    const srcB = `
module Billing.Fee
level L3
realm server

fn private_helper(x: Int) -> Int uses { Clock } = { x + 1 }

@complete
pub fn fee(amount: Int) -> Int
  requires amount >= 0 && amount <= 1000
  ensures match outcome {
    Ok(r) => r == amount + 1,
    Fail(_) => false,
  }
= {
  amount + 1
}
`;
    const modA = compile(srcA);
    const modB = compile(srcB);
    const repA = await verifyModule(modA);
    const repB = await verifyModule(modB);

    const lockA = buildLockfile([{ checkedModule: modA, verificationReport: repA }]);
    const lockB = buildLockfile([{ checkedModule: modB, verificationReport: repB }]);

    const ser1 = serializeLockfile(lockA);
    const parsed = parseLockfile(ser1);
    const ser2 = serializeLockfile(parsed);
    expect(ser2).toBe(ser1);
    expect(hashLockfile(parsed)).toBe(hashLockfile(lockA));

    // Private helper is excluded from lockfile so its `uses` change never churns contractHash
    expect(Object.keys(lockA.modules["Billing.Fee"]!.functions)).toEqual(["fee"]);
    expect(lockA.modules["Billing.Fee"]!.functions["fee"]!.contractHash).toBe(
      lockB.modules["Billing.Fee"]!.functions["fee"]!.contractHash,
    );
    expect(lockA.modules["Billing.Fee"]!.functions["fee"]!.evidence).toBe("Proved");
    expect(lockA.modules["Billing.Fee"]!.functions["fee"]!.determinacy).toBe("Complete");
  });
});

describe("Z3 5.5.0 semantic audit --diff (SPEC §4.5.4)", () => {
  test("auto-approves Equivalent contract refactor with proved full-outcome determinacy", async () => {
    const oldMod = compile(`
module Pay.Calc
level L3
realm server

@complete
pub fn total(price: Int, qty: Int) -> Int
  requires price >= 0 && price <= 100 && qty >= 0 && qty <= 10
  ensures match outcome {
    Ok(r) => r == price + qty,
    Fail(_) => false,
  }
= {
  price + qty
}
`);
    const newMod = compile(`
module Pay.Calc
level L3
realm server

@complete
pub fn total(price: Int, qty: Int) -> Int
  requires qty >= 0 && price >= 0 && qty <= 10 && price <= 100
  ensures match outcome {
    Ok(r) => r == qty + price,
    Fail(_) => false,
  }
= {
  let sum = qty + price
  sum
}
`);
    const oldRep = await verifyModule(oldMod);
    const newRep = await verifyModule(newMod);
    expect(oldRep.allProved).toBe(true);
    expect(newRep.allProved).toBe(true);

    const diff = await diffContracts(
      { checkedModule: oldMod, verificationReport: oldRep },
      { checkedModule: newMod, verificationReport: newRep },
    );
    expect(diff.verdict).toBe("AUTO-APPROVED");
    expect(diff.functions[0]!.preconditionRelation).toBe("Equivalent");
    expect(diff.functions[0]!.postconditionRelation).toBe("Equivalent");
    expect(diff.functions[0]!.blockReasons).toEqual([]);
    expect(diff.functions[0]!.summary).toContain("[AUTO-APPROVED]");
  });

  test("blocks DomainWidened when an RBAC/spending-cap guard is removed", async () => {
    const oldMod = compile(`
module Auth.Payout
level L3
realm server

@complete
pub fn payout(approved: Bool, amount: Int, limit: Int) -> Int
  requires approved && amount <= limit && amount > 0 && limit <= 10000
  ensures match outcome {
    Ok(r) => r == amount,
    Fail(_) => false,
  }
= {
  amount
}
`);
    const newMod = compile(`
module Auth.Payout
level L3
realm server

@complete
pub fn payout(approved: Bool, amount: Int, limit: Int) -> Int
  requires amount > 0 && limit <= 10000 && amount <= 10000
  ensures match outcome {
    Ok(r) => r == amount,
    Fail(_) => false,
  }
= {
  amount
}
`);
    const oldRep = await verifyModule(oldMod);
    const newRep = await verifyModule(newMod);

    const diff = await diffContracts(
      { checkedModule: oldMod, verificationReport: oldRep },
      { checkedModule: newMod, verificationReport: newRep },
    );
    expect(diff.verdict).toBe("BLOCKED");
    expect(diff.functions[0]!.preconditionRelation).toBe("DomainWidened");
    expect(diff.functions[0]!.blockReasons).toContain("DomainWidened");
    expect(diff.functions[0]!.summary).toContain("DomainWidened");
  });

  test("blocks PostconditionWeakened and StrictStrengthening (never auto-approves either)", async () => {
    const baseMod = compile(`
module Math.Bound
level L3
realm shared

pub fn clamp_pos(x: Int) -> Int
  requires x >= 0 && x <= 100
  ensures match outcome {
    Ok(r) => r >= 0 && r <= x,
    Fail(_) => false,
  }
= { x }
`);
    const weakMod = compile(`
module Math.Bound
level L3
realm shared

pub fn clamp_pos(x: Int) -> Int
  requires x >= 0 && x <= 100
  ensures match outcome {
    Ok(r) => r >= 0 && r <= 100,
    Fail(_) => false,
  }
= { x }
`);
    const strongMod = compile(`
module Math.Bound
level L3
realm shared

pub fn clamp_pos(x: Int) -> Int
  requires x >= 0 && x <= 100
  ensures match outcome {
    Ok(r) => r == x,
    Fail(_) => false,
  }
= { x }
`);
    const [rBase, rWeak, rStrong] = await Promise.all([
      verifyModule(baseMod),
      verifyModule(weakMod),
      verifyModule(strongMod),
    ]);

    const weakDiff = await diffContracts(
      { checkedModule: baseMod, verificationReport: rBase },
      { checkedModule: weakMod, verificationReport: rWeak },
    );
    expect(weakDiff.verdict).toBe("BLOCKED");
    expect(weakDiff.functions[0]!.postconditionRelation).toBe("Weakened");
    expect(weakDiff.functions[0]!.blockReasons).toContain("PostconditionWeakened");

    const strongDiff = await diffContracts(
      { checkedModule: baseMod, verificationReport: rBase },
      { checkedModule: strongMod, verificationReport: rStrong },
    );
    expect(strongDiff.verdict).toBe("BLOCKED");
    expect(strongDiff.functions[0]!.postconditionRelation).toBe("StrictStrengthening");
    expect(strongDiff.functions[0]!.blockReasons).toContain("StrictStrengthening");
  });

  test("blocks UnderdeterminedBodyChange when a partial-contract body changes", async () => {
    const oldMod = compile(`
module Cap.Fee
level L3
realm server

pub fn fee(cap: Int) -> Int
  requires cap >= 0 && cap <= 100
  ensures match outcome {
    Ok(result) => result >= 0 && result <= cap,
    Fail(_) => false,
  }
= {
  cap
}
`);
    const newMod = compile(`
module Cap.Fee
level L3
realm server

pub fn fee(cap: Int) -> Int
  requires cap >= 0 && cap <= 100
  ensures match outcome {
    Ok(result) => result >= 0 && result <= cap,
    Fail(_) => false,
  }
= {
  0
}
`);
    const oldRep = await verifyModule(oldMod);
    const newRep = await verifyModule(newMod);
    expect(newRep.functions[0]!.determinacy.status).toBe("Underdetermined");

    const diff = await diffContracts(
      { checkedModule: oldMod, verificationReport: oldRep },
      { checkedModule: newMod, verificationReport: newRep },
    );
    expect(diff.verdict).toBe("BLOCKED");
    expect(diff.functions[0]!.blockReasons).toContain("UnderdeterminedBodyChange");
  });

  test("blocks RealmWidened, ExposureIncreased, LevelDowngraded, EvidenceDowngraded (Proved -> ProvedModulo), and WaiverAdded", async () => {
    const oldMod = compile(`
module Sec.Gate
level L3
realm server

@complete
pub fn check_val(x: Int) -> Int
  requires x >= 0 && x <= 10
  ensures match outcome {
    Ok(r) => r == x,
    Fail(_) => false,
  }
= { x }
`);
    const oldRep = await verifyModule(oldMod);

    // 1. realm server -> shared
    const sharedMod = compile(`
module Sec.Gate
level L3
realm shared

@complete
pub fn check_val(x: Int) -> Int
  requires x >= 0 && x <= 10
  ensures match outcome {
    Ok(r) => r == x,
    Fail(_) => false,
  }
= { x }
`);
    const sharedRep = await verifyModule(sharedMod);
    const realmDiff = await diffContracts(
      { checkedModule: oldMod, verificationReport: oldRep },
      { checkedModule: sharedMod, verificationReport: sharedRep },
    );
    expect(realmDiff.verdict).toBe("BLOCKED");
    expect(realmDiff.functions[0]!.blockReasons).toContain("RealmWidened");

    // 2. adding `export`
    const exportMod = compile(`
module Sec.Gate
level L3
realm server

@complete
pub export fn check_val(x: Int) -> Int
  requires x >= 0 && x <= 10
  ensures match outcome {
    Ok(r) => r == x,
    Fail(_) => false,
  }
= { x }
`);
    const exportRep = await verifyModule(exportMod);
    const expDiff = await diffContracts(
      { checkedModule: oldMod, verificationReport: oldRep },
      { checkedModule: exportMod, verificationReport: exportRep },
    );
    expect(expDiff.verdict).toBe("BLOCKED");
    expect(expDiff.functions[0]!.blockReasons).toContain("ExposureIncreased");

    // 3. downgrading L3 -> L0
    const l0Mod = compile(`
module Sec.Gate
level L0
realm server

@complete
pub fn check_val(x: Int) -> Int
  requires x >= 0 && x <= 10
  ensures match outcome {
    Ok(r) => r == x,
    Fail(_) => false,
  }
= { x }
`);
    const l0Rep = await verifyModule(l0Mod);
    const levelDiff = await diffContracts(
      { checkedModule: oldMod, verificationReport: oldRep },
      { checkedModule: l0Mod, verificationReport: l0Rep },
    );
    expect(levelDiff.verdict).toBe("BLOCKED");
    expect(levelDiff.functions[0]!.blockReasons).toContain("LevelDowngraded");

    // 4. downgrading evidence Proved -> ProvedModulo
    const modDiff = await diffContracts(
      { checkedModule: oldMod, verificationReport: oldRep },
      {
        checkedModule: oldMod,
        verificationReport: oldRep,
        evidenceOverrides: {
          check_val: { evidence: "ProvedModulo", provedModuloDeps: ["assume:external_rate"] },
        },
      },
    );
    expect(modDiff.verdict).toBe("BLOCKED");
    expect(modDiff.functions[0]!.blockReasons).toContain("EvidenceDowngraded");

    // 5. Adding an `unspecified` waiver
    const oldLf = buildLockfile([{ checkedModule: oldMod, verificationReport: oldRep }]);
    const waivedBase = buildLockfile([{ checkedModule: oldMod, verificationReport: oldRep }]);
    const waivedLock = {
      ...waivedBase.modules["Sec.Gate"]!,
      functions: {
        ...waivedBase.modules["Sec.Gate"]!.functions,
        check_val: {
          ...waivedBase.modules["Sec.Gate"]!.functions["check_val"]!,
          waivers: ["trace_id"],
        },
      },
    };
    const waiverDiff = await diffContracts(
      { checkedModule: oldMod, verificationReport: oldRep },
      { checkedModule: oldMod, verificationReport: oldRep, lock: waivedLock },
    );
    expect(waiverDiff.verdict).toBe("BLOCKED");
    expect(waiverDiff.functions[0]!.blockReasons).toContain("WaiverAdded");

    // 6. Fast metadata-only diff agrees with all blocks
    const newLf = buildLockfile([
      {
        checkedModule: exportMod,
        verificationReport: exportRep,
        evidenceOverrides: {
          check_val: { evidence: "ProvedModulo", provedModuloDeps: ["assume:x"] },
        },
      },
    ]);
    const metaFindings = diffLockfilesMetadata(oldLf, newLf);
    expect(metaFindings).toHaveLength(1);
    expect(metaFindings[0]!.blockReasons).toContain("ExposureIncreased");
    expect(metaFindings[0]!.blockReasons).toContain("EvidenceDowngraded");
  });

  test("regressions for #87 (B1–B5): L0/Unchecked/ProvedModulo gating, domain Cap.max widening, fails shrink, Decimal.mul_int, invoice.tt self-diff, removed module", async () => {
    // B1: L0 / L3 Unchecked / ProvedModulo growing deps MUST be BLOCKED!
    const l0 = compile(`
module Gate.B1
level L0
realm server
@complete
pub fn id(x: Int) -> Int
  requires x >= 0 && x <= 10
  ensures match outcome { Ok(r) => r == x, Fail(_) => false, }
= { x }
`);
    const l0Diff = await diffContracts({ checkedModule: l0 }, { checkedModule: l0 });
    expect(l0Diff.verdict).toBe("BLOCKED");
    expect(l0Diff.functions[0]!.blockReasons).toContain("LevelNotL3");
    expect(l0Diff.functions[0]!.blockReasons).toContain("EvidenceNotProved");

    const l3 = compile(`
module Gate.B1
level L3
realm server
@complete
pub fn id(x: Int) -> Int
  requires x >= 0 && x <= 10
  ensures match outcome { Ok(r) => r == x, Fail(_) => false, }
= { x }
`);
    const l3Rep = await verifyModule(l3);
    const l3Unchecked = await diffContracts({ checkedModule: l3 }, { checkedModule: l3 });
    expect(l3Unchecked.verdict).toBe("BLOCKED");
    expect(l3Unchecked.functions[0]!.blockReasons).toContain("EvidenceNotProved");

    const pmGrow = await diffContracts(
      {
        checkedModule: l3,
        verificationReport: l3Rep,
        evidenceOverrides: { id: { evidence: "ProvedModulo", provedModuloDeps: ["a"] } },
      },
      {
        checkedModule: l3,
        verificationReport: l3Rep,
        evidenceOverrides: { id: { evidence: "ProvedModulo", provedModuloDeps: ["a", "b"] } },
      },
    );
    expect(pmGrow.verdict).toBe("BLOCKED");
    expect(pmGrow.functions[0]!.blockReasons).toContain("TrustIncreased");
    expect(pmGrow.functions[0]!.blockReasons).toContain("EvidenceNotProved");

    // B2: Domain bound widening `Cap 0..=100 -> 0..=200` with `requires x <= Cap.max` MUST be BLOCKED!
    const cap100 = compile(`
module Gate.Cap
level L3
realm server
pub domain Cap = Int in 0..=100
@complete
pub fn charge(x: Cap) -> Cap
  requires x >= 0 && x <= Cap.max
  ensures match outcome { Ok(r) => r == x, Fail(_) => false, }
= { x }
`);
    const cap200 = compile(`
module Gate.Cap
level L3
realm server
pub domain Cap = Int in 0..=200
@complete
pub fn charge(x: Cap) -> Cap
  requires x >= 0 && x <= Cap.max
  ensures match outcome { Ok(r) => r == x, Fail(_) => false, }
= { x }
`);
    const [rCap100, rCap200] = await Promise.all([verifyModule(cap100), verifyModule(cap200)]);
    const capDiff = await diffContracts(
      { checkedModule: cap100, verificationReport: rCap100 },
      { checkedModule: cap200, verificationReport: rCap200 },
    );
    expect(capDiff.verdict).toBe("BLOCKED");
    expect(capDiff.functions[0]!.blockReasons).toContain("TypesChanged");
    expect(capDiff.functions[0]!.preconditionRelation).toBe("DomainWidened");

    // B3: Shrinking `fails E -> {}` must NOT crash Z3 with recognizer sort mismatch!
    const withFail = compile(`
module Gate.Shrink
level L3
realm server
pub error E = | Bad
@complete
pub fn op(x: Int) -> Int
  fails E
  requires x >= 0 && x <= 10
  ensures match outcome { Ok(r) => r == x, Fail(_) => false, }
= { x }
`);
    const noFail = compile(`
module Gate.Shrink
level L3
realm server
pub error E = | Bad
@complete
pub fn op(x: Int) -> Int
  requires x >= 0 && x <= 10
  ensures match outcome { Ok(r) => r == x, Fail(_) => false, }
= { x }
`);
    const [rWf, rNf] = await Promise.all([verifyModule(withFail), verifyModule(noFail)]);
    const shrinkDiff = await diffContracts(
      { checkedModule: withFail, verificationReport: rWf },
      { checkedModule: noFail, verificationReport: rNf },
    );
    expect(shrinkDiff.verdict).toBe("AUTO-APPROVED");
    expect(shrinkDiff.functions[0]!.postconditionRelation).toBe("Equivalent");

    // B4: Decimal.mul_int(a, 2) == a + a is Equivalent in Z3!
    const decMul = compile(`
module Gate.Dec
level L3
realm server
import Core.Decimal
@complete
pub fn dbl(a: Decimal53(2)) -> Decimal53(2)
  requires a >= 0.00d && a <= 100.00d
  ensures match outcome { Ok(r) => r == Decimal.mul_int(a, 2), Fail(_) => false, }
= { Decimal.mul_int(a, 2) }
`);
    const decAdd = compile(`
module Gate.Dec
level L3
realm server
@complete
pub fn dbl(a: Decimal53(2)) -> Decimal53(2)
  requires a >= 0.00d && a <= 100.00d
  ensures match outcome { Ok(r) => r == a + a, Fail(_) => false, }
= { a + a }
`);
    const [rDm, rDa] = await Promise.all([verifyModule(decMul), verifyModule(decAdd)]);
    const decDiff = await diffContracts(
      { checkedModule: decMul, verificationReport: rDm },
      { checkedModule: decAdd, verificationReport: rDa },
    );
    expect(decDiff.verdict).toBe("AUTO-APPROVED");
    expect(decDiff.functions[0]!.postconditionRelation).toBe("Equivalent");

    // B4: Real `invoice.tt` self-diff is AUTO-APPROVED!
    const invSrc = readFileSync(resolve(import.meta.dir, "../cores/invoice.tt"), "utf8");
    const invMod = compile(invSrc);
    const invRep = await verifyModule(invMod);
    expect(invRep.allProved).toBe(true);
    const invDiff = await diffContracts(
      { checkedModule: invMod, verificationReport: invRep },
      { checkedModule: invMod, verificationReport: invRep },
    );
    expect(invDiff.verdict).toBe("AUTO-APPROVED");

    // B5: Removed/added entire module in `diffLockfilesMetadata` emits FunctionRemoved/FunctionAdded
    const lfCap = buildLockfile([{ checkedModule: cap100, verificationReport: rCap100 }]);
    const lfEmpty = buildLockfile([]);
    const delFindings = diffLockfilesMetadata(lfCap, lfEmpty);
    expect(delFindings).toHaveLength(1);
    expect(delFindings[0]!.blockReasons).toContain("FunctionRemoved");
    const addFindings = diffLockfilesMetadata(lfEmpty, lfCap);
    expect(addFindings).toHaveLength(1);
    expect(addFindings[0]!.blockReasons).toContain("FunctionAdded");

    // M2: Struct invariant change blocks diff
    const stOld = compile(`
module Gate.St
level L3
realm server
pub struct S { x: Int, }
  invariant self.x >= 0
@complete
pub fn get_x(s: S) -> Int
  ensures match outcome { Ok(r) => r == s.x, Fail(_) => false, }
= { s.x }
`);
    const stNew = compile(`
module Gate.St
level L3
realm server
pub struct S { x: Int, }
  invariant self.x >= 1
@complete
pub fn get_x(s: S) -> Int
  ensures match outcome { Ok(r) => r == s.x, Fail(_) => false, }
= { s.x }
`);
    const [rStOld, rStNew] = await Promise.all([verifyModule(stOld), verifyModule(stNew)]);
    const stDiff = await diffContracts(
      { checkedModule: stOld, verificationReport: rStOld },
      { checkedModule: stNew, verificationReport: rStNew },
    );
    expect(stDiff.verdict).toBe("BLOCKED");
    expect(stDiff.functions[0]!.blockReasons).toContain("InvariantChanged");
  });

  test("#126 regressions (R10–R13 + shared rlimit): contractDepsHash, measure lambda ops, decimal scale, strict §4.5.4 gating, stale lock & rlimit", async () => {
    // R10: Private helper change in `requires` MUST block with `ContractDepChanged`
    const helperOld = compile(`
module Demo.Helper
level L3
realm shared
fn cap(x: Int) -> Int ensures outcome == Ok(1) = 1
@complete
pub fn f(x: Int) -> Int requires x <= cap(x: x) ensures outcome == Ok(x) = x
`);
    const helperNew = compile(`
module Demo.Helper
level L3
realm shared
fn cap(x: Int) -> Int ensures outcome == Ok(2) = 2
@complete
pub fn f(x: Int) -> Int requires x <= cap(x: x) ensures outcome == Ok(x) = x
`);
    const [rHO, rHN] = await Promise.all([verifyModule(helperOld), verifyModule(helperNew)]);
    const helperDiff = await diffContracts(
      { checkedModule: helperOld, verificationReport: rHO },
      { checkedModule: helperNew, verificationReport: rHN },
    );
    expect(helperDiff.verdict).toBe("BLOCKED");
    expect(helperDiff.functions[0]!.blockReasons).toContain("ContractDepChanged");

    // R11: `Array.sum_by(xs, fn(x) => x + 1)` vs `fn(x) => x - 1` must NOT collide!
    const opOld = compile(`
module Demo.Op
level L3
realm shared
import Core.Array
@complete
pub fn f(xs: Array(Int)) -> Int requires Array.sum_by(xs, fn(x) => x + 1) <= 0 ensures outcome == Ok(0) = 0
`);
    const opNew = compile(`
module Demo.Op
level L3
realm shared
import Core.Array
@complete
pub fn f(xs: Array(Int)) -> Int requires Array.sum_by(xs, fn(x) => x - 1) <= 0 ensures outcome == Ok(0) = 0
`);
    const [rOO, rON] = await Promise.all([verifyModule(opOld), verifyModule(opNew)]);
    const opDiff = await diffContracts(
      { checkedModule: opOld, verificationReport: rOO },
      { checkedModule: opNew, verificationReport: rON },
    );
    expect(opDiff.verdict).toBe("BLOCKED");
    expect(opDiff.functions[0]!.preconditionRelation).toBe("Incomparable");

    // R12: Decimal scale change (`Decimal53(2) 0.00..=1.00` vs `Decimal53(1) 0.0..=10.0`) MUST block `TypesChanged`
    const scaleOld = compile(`
module Demo.Scale
level L3
realm shared
pub domain Money = Decimal53(2) in 0.00d..=1.00d
@complete
pub fn f(x: Money) -> Money ensures outcome == Ok(x) = x
`);
    const scaleNew = compile(`
module Demo.Scale
level L3
realm shared
pub domain Money = Decimal53(1) in 0.0d..=10.0d
@complete
pub fn f(x: Money) -> Money ensures outcome == Ok(x) = x
`);
    const [rSO, rSN] = await Promise.all([verifyModule(scaleOld), verifyModule(scaleNew)]);
    const scaleDiff = await diffContracts(
      { checkedModule: scaleOld, verificationReport: rSO },
      { checkedModule: scaleNew, verificationReport: rSN },
    );
    expect(scaleDiff.verdict).toBe("BLOCKED");
    expect(scaleDiff.functions[0]!.blockReasons).toContain("TypesChanged");

    // R13 #1: `evidence: "Exhaustive"` MUST be blocked (`EvidenceNotProved`)
    const baseL3 = compile(`
module Demo.Gate
level L3
realm shared
@complete
pub fn f(x: Int) -> Int ensures outcome == Ok(x) = x
`);
    const rBase = await verifyModule(baseL3);
    const exhDiff = await diffContracts(
      { checkedModule: baseL3, verificationReport: rBase },
      { checkedModule: baseL3, verificationReport: rBase, evidenceOverrides: { f: { evidence: "Exhaustive" } } },
    );
    expect(exhDiff.verdict).toBe("BLOCKED");
    expect(exhDiff.functions[0]!.blockReasons).toContain("EvidenceNotProved");

    // R13 #2: `L2 -> L3` level change MUST be blocked (`LevelChanged`)
    const l2Mod = compile(`
module Demo.Gate
level L2
realm shared
@complete
pub fn f(x: Int) -> Int ensures outcome == Ok(x) = x
`);
    const rL2 = await verifyModule(l2Mod);
    const lvlDiff = await diffContracts(
      { checkedModule: l2Mod, verificationReport: rL2 },
      { checkedModule: baseL3, verificationReport: rBase },
    );
    expect(lvlDiff.verdict).toBe("BLOCKED");
    expect(lvlDiff.functions[0]!.blockReasons).toContain("LevelChanged");

    // R13 #3: `shared -> server` realm change MUST be blocked (`RealmChanged`)
    const srvMod = compile(`
module Demo.Gate
level L3
realm server
@complete
pub fn f(x: Int) -> Int ensures outcome == Ok(x) = x
`);
    const rSrv = await verifyModule(srvMod);
    const rlmDiff = await diffContracts(
      { checkedModule: baseL3, verificationReport: rBase },
      { checkedModule: srvMod, verificationReport: rSrv },
    );
    expect(rlmDiff.verdict).toBe("BLOCKED");
    expect(rlmDiff.functions[0]!.blockReasons).toContain("RealmChanged");

    // R13 #4: Removing `export` MUST be blocked (`ExposureChanged`)
    const expMod = compile(`
module Demo.Gate
level L3
realm shared
@complete
export fn f(x: Int) -> Int ensures outcome == Ok(x) = x
`);
    const rExp = await verifyModule(expMod);
    const expDiff = await diffContracts(
      { checkedModule: expMod, verificationReport: rExp },
      { checkedModule: baseL3, verificationReport: rBase },
    );
    expect(expDiff.verdict).toBe("BLOCKED");
    expect(expDiff.functions[0]!.blockReasons).toContain("ExposureChanged");

    // R13 #5: Removing `@complete` MUST be blocked (`CompletenessChanged`)
    const noCompMod = compile(`
module Demo.Gate
level L3
realm shared
pub fn f(x: Int) -> Int ensures outcome == Ok(x) = x
`);
    const rNoComp = await verifyModule(noCompMod);
    const compDiff = await diffContracts(
      { checkedModule: baseL3, verificationReport: rBase },
      { checkedModule: noCompMod, verificationReport: rNoComp },
    );
    expect(compDiff.verdict).toBe("BLOCKED");
    expect(compDiff.functions[0]!.blockReasons).toContain("CompletenessChanged");

    // R13 #6: Module with zero public functions changing `typesHash` MUST emit `TypesChanged`
    const typesOnlyOld = compile(`
module Demo.TypesOnly
level L3
realm shared
pub domain Cap = Int in 0..=10
`);
    const typesOnlyNew = compile(`
module Demo.TypesOnly
level L3
realm shared
pub domain Cap = Int in 0..=20
`);
    const toDiff = await diffContracts({ checkedModule: typesOnlyOld }, { checkedModule: typesOnlyNew });
    expect(toDiff.verdict).toBe("BLOCKED");
    expect(toDiff.functions[0]!.fnName).toBe("<module>");
    expect(toDiff.functions[0]!.blockReasons).toContain("TypesChanged");
    const toMeta = diffLockfilesMetadata(
      buildLockfile([{ checkedModule: typesOnlyOld }]),
      buildLockfile([{ checkedModule: typesOnlyNew }]),
    );
    expect(toMeta).toHaveLength(1);
    expect(toMeta[0]!.blockReasons).toContain("TypesChanged");

    // R13 #7: Forged/stale caller-supplied lock MUST be blocked (`StaleLock`)
    const genuineLock = buildModuleLock({ checkedModule: baseL3, verificationReport: rBase });
    const tamperedLock = {
      ...genuineLock,
      functions: {
        ...genuineLock.functions,
        f: { ...genuineLock.functions["f"]!, bodyHash: "0".repeat(64) },
      },
    };
    const staleDiff = await diffContracts(
      { checkedModule: baseL3, verificationReport: rBase },
      { checkedModule: baseL3, lock: tamperedLock, verificationReport: rBase },
    );
    expect(staleDiff.verdict).toBe("BLOCKED");
    expect(staleDiff.functions[0]!.blockReasons).toContain("StaleLock");

    // Shared Z3Session honors per-call `rlimit: 1`
    const session = new Z3Session({ defaultRlimit: 1_000_000 });
    try {
      const rlDiff = await diffFunctionContracts(
        { checkedModule: baseL3, verificationReport: rBase },
        { checkedModule: baseL3, verificationReport: rBase },
        "f",
        { rlimit: 1 },
        session,
      );
      expect(rlDiff.verdict).toBe("BLOCKED");
      expect(rlDiff.entailments.some((e) => e.status === "unknown")).toBe(true);
    } finally {
      await session.close();
    }
  });

  test("#147 regressions (A1–A6 + P1): nested invariants, imported helpers, domain-only from_int, lock inventory, source-bound reports, strict metadata & struct capture sort", async () => {
    const { typecheckProgram } = await import("../../0a-kernel/src/typecheck.ts");
    const { verifyProgram } = await import("../src/vcgen.ts");

    // A1: Nested struct field invariant helper change (`Box { value: Small }` where `Small` calls private `good`)
    const nestedSrc = `
module Demo.Nested
level L3
realm shared
fn good(x: Int) -> Bool ensures outcome == Ok(x <= 1) = x <= 1
pub struct Small { n: Int } invariant good(x: self.n)
pub struct Box { value: Small }
@complete
pub fn f(b: Box) -> Int ensures outcome == Ok(0) = 0
`;
    const nOld = compile(nestedSrc);
    const nNew = compile(nestedSrc.replaceAll("<= 1", "<= 2"));
    const [rnOld, rnNew] = await Promise.all([verifyModule(nOld), verifyModule(nNew)]);
    expect(buildModuleLock({ checkedModule: nOld, verificationReport: rnOld })).not.toEqual(
      buildModuleLock({ checkedModule: nNew, verificationReport: rnNew }),
    );
    const a1Diff = await diffContracts(
      { checkedModule: nOld, verificationReport: rnOld },
      { checkedModule: nNew, verificationReport: rnNew },
    );
    expect(a1Diff.verdict).toBe("BLOCKED");
    expect(a1Diff.functions[0]!.blockReasons).toContain("ContractDepChanged");

    // A1 types-only module: helper change inside invariant changes `invariantsHash`
    const typesSrc = nestedSrc.split("@complete")[0]!;
    const tOld = compile(typesSrc);
    const tNew = compile(typesSrc.replaceAll("<= 1", "<= 2"));
    const a1Types = await diffContracts({ checkedModule: tOld }, { checkedModule: tNew });
    expect(a1Types.verdict).toBe("BLOCKED");
    expect(a1Types.functions[0]!.blockReasons).toContain("InvariantChanged");

    // A2: Changing `import Old.Lib` -> `import New.Lib` with `Lib.cap(x: x)` blocks with `ContractDepChanged`
    const oldLib = parseModule(`module Old.Lib\nlevel L3\nrealm shared\n@complete\npub fn cap(x: Int) -> Int ensures outcome == Ok(1) = 1\n`);
    const newLib = parseModule(`module New.Lib\nlevel L3\nrealm shared\n@complete\npub fn cap(x: Int) -> Int ensures outcome == Ok(2) = 2\n`);
    const appSrc = (imp: string) =>
      parseModule(`module Demo.App\nlevel L3\nrealm shared\nimport ${imp}\n@complete\npub fn f(x: Int) -> Int requires x <= Lib.cap(x: x) ensures outcome == Ok(x) = x\n`);
    const pOld = typecheckProgram([oldLib, newLib, appSrc("Old.Lib")]);
    const pNew = typecheckProgram([oldLib, newLib, appSrc("New.Lib")]);
    const [rpOld, rpNew] = await Promise.all([verifyProgram(pOld), verifyProgram(pNew)]);
    const a2Diff = await diffContracts(
      { checkedModule: pOld.modules.get("Demo.App")!, verificationReport: rpOld.get("Demo.App")! },
      { checkedModule: pNew.modules.get("Demo.App")!, verificationReport: rpNew.get("Demo.App")! },
    );
    expect(a2Diff.verdict).toBe("BLOCKED");
    expect(a2Diff.functions[0]!.blockReasons).toContain("ContractDepChanged");

    // A3: User helper `Lib.from_int(x: x)` is NEVER stripped as a Domain conversion
    const convLib = parseModule(`module Demo.Lib\nlevel L3\nrealm shared\n@complete\npub fn from_int(x: Int) -> Int ensures outcome == Ok(0) = 0\n`);
    const mBase = `module Demo.Measure\nlevel L3\nrealm shared\nimport Core.Array\nimport Demo.Lib\n@complete\npub fn f(xs: Array(Int)) -> Int requires Array.sum_by(xs, fn(x) => `;
    const pmOld = typecheckProgram([convLib, parseModule(`${mBase}Lib.from_int(x: x)) <= 0 ensures outcome == Ok(0) = 0\n`)]);
    const pmNew = typecheckProgram([convLib, parseModule(`${mBase}x) <= 0 ensures outcome == Ok(0) = 0\n`)]);
    const [rpmOld, rpmNew] = await Promise.all([verifyProgram(pmOld), verifyProgram(pmNew)]);
    const a3Diff = await diffContracts(
      { checkedModule: pmOld.modules.get("Demo.Measure")!, verificationReport: rpmOld.get("Demo.Measure")! },
      { checkedModule: pmNew.modules.get("Demo.Measure")!, verificationReport: rpmNew.get("Demo.Measure")! },
    );
    expect(a3Diff.verdict).toBe("BLOCKED");
    expect(a3Diff.functions[0]!.blockReasons).toContain("PreconditionIncomparable");

    // A4: Supplied lock missing newly added `export fn extra` is caught via complete candidate inventory
    const baseSrc = `module Demo.Inv\nlevel L3\nrealm shared\n@complete\npub fn f(x: Int) -> Int ensures outcome == Ok(x) = x\n`;
    const baseMod = compile(baseSrc);
    const addedMod = compile(`${baseSrc}\nexport fn extra(x: Int) -> Int ensures outcome == Ok(0) = 1\n`);
    const [rBase, rAdded] = await Promise.all([verifyModule(baseMod), verifyModule(addedMod)]);
    const a4Diff = await diffContracts(
      { checkedModule: baseMod, verificationReport: rBase },
      { checkedModule: addedMod, verificationReport: rAdded, lock: buildModuleLock({ checkedModule: baseMod, verificationReport: rBase }) },
    );
    expect(a4Diff.verdict).toBe("BLOCKED");
    expect(a4Diff.functions.some((f) => f.fnName === "extra" && f.blockReasons.includes("StaleLock") && f.blockReasons.includes("FunctionAdded"))).toBe(true);

    // A5: Stale verification report & unverified caller-supplied lock without report are blocked
    const brokenMod = compile(baseSrc.replace("= x", "= 0"));
    const a5StaleRep = await diffContracts(
      { checkedModule: baseMod, verificationReport: rBase },
      { checkedModule: brokenMod, verificationReport: rBase },
    );
    expect(a5StaleRep.verdict).toBe("BLOCKED");
    expect(a5StaleRep.functions[0]!.blockReasons).toContain("StaleLock");

    const a5NoRepLock = await diffContracts(
      { checkedModule: baseMod, verificationReport: rBase },
      { checkedModule: brokenMod, lock: buildModuleLock({ checkedModule: brokenMod, verificationReport: rBase }) },
    );
    expect(a5NoRepLock.verdict).toBe("BLOCKED");
    expect(a5NoRepLock.functions[0]!.blockReasons).toContain("EvidenceNotProved");

    // A6: Refuted -> Proved, waiver removal, zero-function realm change, and removed types-only module
    const rBroken = await verifyModule(brokenMod);
    const a6Ev = await diffContracts(
      { checkedModule: brokenMod, verificationReport: rBroken },
      { checkedModule: baseMod, verificationReport: rBase },
    );
    expect(a6Ev.verdict).toBe("BLOCKED");
    expect(a6Ev.functions[0]!.blockReasons).toContain("EvidenceChanged");

    const waivedMod = compile(baseSrc.replace("= x", "unspecified trace_id = x"));
    const rWaived = await verifyModule(waivedMod);
    const a6Waiver = await diffContracts(
      { checkedModule: waivedMod, verificationReport: rWaived },
      { checkedModule: baseMod, verificationReport: rBase },
    );
    expect(a6Waiver.verdict).toBe("BLOCKED");
    expect(a6Waiver.functions[0]!.blockReasons).toContain("WaiverChanged");

    const zShared = compile(`module Demo.Z\nlevel L3\nrealm shared\npub domain Cap = Int in 0..=1\n`);
    const zServer = compile(`module Demo.Z\nlevel L3\nrealm server\npub domain Cap = Int in 0..=1\n`);
    const a6Realm = await diffContracts({ checkedModule: zShared }, { checkedModule: zServer });
    expect(a6Realm.verdict).toBe("BLOCKED");
    expect(a6Realm.functions[0]!.blockReasons).toContain("RealmChanged");
    const a6MetaRemoved = diffLockfilesMetadata(buildLockfile([{ checkedModule: zShared }]), buildLockfile([]));
    expect(a6MetaRemoved.length).toBeGreaterThan(0);

    // P1: Captured struct free variable in measure lambda uses resolved SMT sort (not hardcoded Int)
    const stMod = compile(`
module Demo.StructCap
level L3
realm shared
import Core.Array
pub struct Y { n: Int }
@complete
pub fn f(xs: Array(Int), y: Y) -> Int requires Array.sum_by(xs, fn(x) => x + y.n) <= 0 ensures outcome == Ok(0) = 0
`);
    const rSt = await verifyModule(stMod);
    const p1Diff = await diffContracts(
      { checkedModule: stMod, verificationReport: rSt },
      { checkedModule: stMod, verificationReport: rSt },
    );
    expect(p1Diff.verdict).toBe("AUTO-APPROVED");
  });

  test("#171 regressions (A1–A2 transitive moduleMap, A5 missing hash + private callee report + omitted waiver, A6 types-only level)", async () => {
    const { typecheckProgram } = await import("../../0a-kernel/src/typecheck.ts");
    const { verifyProgram } = await import("../src/vcgen.ts");

    // A1: Imported domain invariant change inside `moduleMap` (`Box { d: Lib.D }`)
    const domL = parseModule(`module Demo.Lib\nlevel L3\nrealm shared\npub domain D = Int in 0..=1 invariant self == 1\n`);
    const domR = parseModule(`module Demo.Lib\nlevel L3\nrealm shared\npub domain D = Int in 0..=1 invariant self >= 0\n`);
    const boxApp = parseModule(`module Demo.App\nlevel L3\nrealm shared\nimport Demo.Lib\npub struct Box { d: Lib.D }\n@complete\npub fn f(b: Box) -> Int ensures outcome == Ok(0) = 0\n`);
    const pDomL = typecheckProgram([domL, boxApp]);
    const pDomR = typecheckProgram([domR, boxApp]);
    const [rpDomL, rpDomR] = await Promise.all([verifyProgram(pDomL), verifyProgram(pDomR)]);
    const a1Left = { checkedModule: pDomL.modules.get("Demo.App")!, verificationReport: rpDomL.get("Demo.App")!, moduleMap: pDomL.modules };
    const a1Right = { checkedModule: pDomR.modules.get("Demo.App")!, verificationReport: rpDomR.get("Demo.App")!, moduleMap: pDomR.modules };
    expect(buildModuleLock(a1Left)).not.toEqual(buildModuleLock(a1Right));
    const a1Diff = await diffContracts(a1Left, a1Right);
    expect(a1Diff.verdict).toBe("BLOCKED");
    expect(a1Diff.functions[0]!.blockReasons).toContain("ContractDepChanged");

    // A2: Imported private helper change (`Lib.cap -> private lim`) inside `moduleMap`
    const lib1 = parseModule(`module Demo.Lib\nlevel L3\nrealm shared\nfn lim(x: Int) -> Int ensures outcome == Ok(1) = 1\n@complete\npub fn cap(x: Int) -> Int ensures outcome == Ok(lim(x: x)) = lim(x: x)\n`);
    const lib2 = parseModule(`module Demo.Lib\nlevel L3\nrealm shared\nfn lim(x: Int) -> Int ensures outcome == Ok(2) = 2\n@complete\npub fn cap(x: Int) -> Int ensures outcome == Ok(lim(x: x)) = lim(x: x)\n`);
    const cons = parseModule(`module Demo.App\nlevel L3\nrealm shared\nimport Demo.Lib\n@complete\npub fn f(x: Int) -> Int requires x <= Lib.cap(x: x) ensures outcome == Ok(x) = x\n`);
    const pLib1 = typecheckProgram([lib1, cons]);
    const pLib2 = typecheckProgram([lib2, cons]);
    const [rpLib1, rpLib2] = await Promise.all([verifyProgram(pLib1), verifyProgram(pLib2)]);
    const a2Diff = await diffContracts(
      { checkedModule: pLib1.modules.get("Demo.App")!, verificationReport: rpLib1.get("Demo.App")!, moduleMap: pLib1.modules },
      { checkedModule: pLib2.modules.get("Demo.App")!, verificationReport: rpLib2.get("Demo.App")!, moduleMap: pLib2.modules },
    );
    expect(a2Diff.verdict).toBe("BLOCKED");
    expect(a2Diff.functions[0]!.blockReasons).toContain("ContractDepChanged");

    // A5: Stale private helper inside reused ModuleVerificationReport
    const callerSrc = `module Demo.Caller\nlevel L3\nrealm shared\nfn h(x: Int) -> Int ensures outcome == Ok(x) = x\n@complete\npub fn f(x: Int) -> Int ensures outcome == Ok(x) = h(x: x)\n`;
    const cGood = compile(callerSrc);
    const cBad = compile(callerSrc.replace(" = x", " = 0"));
    const rGood = await verifyModule(cGood);
    const a5Priv = await diffContracts(
      { checkedModule: cGood, verificationReport: rGood },
      { checkedModule: cBad, verificationReport: rGood },
    );
    expect(a5Priv.verdict).toBe("BLOCKED");
    expect(a5Priv.functions[0]!.blockReasons).toContain("StaleLock");

    // A5: Verification report missing `sourceBodyHash` is rejected as stale
    const idSrc = `module Demo.Id\nlevel L3\nrealm shared\n@complete\npub fn f(x: Int) -> Int ensures outcome == Ok(x) = x\n`;
    const idBase = compile(idSrc);
    const idBroken = compile(idSrc.replace("= x", "= 0"));
    const rIdBase = await verifyModule(idBase);
    const incomplete = structuredClone(rIdBase);
    delete (incomplete.functions[0] as { sourceBodyHash?: string }).sourceBodyHash;
    const a5Missing = await diffContracts(
      { checkedModule: idBase, verificationReport: rIdBase },
      { checkedModule: idBroken, verificationReport: incomplete },
    );
    expect(a5Missing.verdict).toBe("BLOCKED");
    expect(a5Missing.functions[0]!.blockReasons).toContain("StaleLock");

    // A5: Supplied lock omitting an actual `unspecified` waiver is rejected as `StaleLock`
    const idWaived = compile(idSrc.replace("= x", "unspecified trace_id = x"));
    const rIdWaived = await verifyModule(idWaived);
    const forgedNoWaiver = buildModuleLock({ checkedModule: idWaived, verificationReport: rIdWaived });
    (forgedNoWaiver.functions["f"] as { waivers: string[] }).waivers = [];
    const a6ActualWaiver = await diffContracts(
      { checkedModule: idBase, verificationReport: rIdBase },
      { checkedModule: idWaived, verificationReport: rIdWaived },
    );
    expect(a6ActualWaiver.verdict).toBe("BLOCKED");
    expect(a6ActualWaiver.functions[0]!.blockReasons).toContain("WaiverAdded");
    const a5Waiver = await diffContracts(
      { checkedModule: idBase, verificationReport: rIdBase },
      { checkedModule: idWaived, verificationReport: rIdWaived, lock: forgedNoWaiver },
    );
    expect(a5Waiver.verdict).toBe("BLOCKED");
    expect(a5Waiver.functions[0]!.blockReasons).toContain("StaleLock");

    // A6: Types-only module `L3 -> L0` blocks in both `diffContracts` and `diffLockfilesMetadata`
    const tL3 = compile(`module Demo.TypesLvl\nlevel L3\nrealm shared\npub domain D = Int in 0..=1\n`);
    const tL0 = compile(`module Demo.TypesLvl\nlevel L0\nrealm shared\npub domain D = Int in 0..=1\n`);
    const a6Lvl = await diffContracts({ checkedModule: tL3 }, { checkedModule: tL0 });
    expect(a6Lvl.verdict).toBe("BLOCKED");
    expect(a6Lvl.functions[0]!.blockReasons).toContain("LevelDowngraded");
    const a6LvlMeta = diffLockfilesMetadata(buildLockfile([{ checkedModule: tL3 }]), buildLockfile([{ checkedModule: tL0 }]));
    expect(a6LvlMeta.length).toBeGreaterThan(0);
    expect(a6LvlMeta[0]!.blockReasons).toContain("LevelDowngraded");
  });

  test("#185 regressions: complete report inventory (omitted private callee) & transitive nominal defs (D.max / LetDecl)", async () => {
    const { typecheckProgram } = await import("../../0a-kernel/src/typecheck.ts");
    const { verifyProgram } = await import("../src/vcgen.ts");

    // 1. Omitting private helper `h` from a reused ModuleVerificationReport triggers `StaleLock`
    const callerSrc = `module Demo.PrivOmit\nlevel L3\nrealm shared\nfn h(x: Int) -> Int ensures outcome == Ok(x) = x\n@complete\npub fn f(x: Int) -> Int ensures outcome == Ok(x) = h(x: x)\n`;
    const cGood = compile(callerSrc);
    const cBad = compile(callerSrc.replace(" = x\n", " = 0\n"));
    const rGood = await verifyModule(cGood);
    const partial = { ...rGood, functions: rGood.functions.filter((r) => r.fnName !== "h") };
    const omitDiff = await diffContracts(
      { checkedModule: cGood, verificationReport: rGood },
      { checkedModule: cBad, verificationReport: partial },
    );
    expect(omitDiff.verdict).toBe("BLOCKED");
    expect(omitDiff.functions[0]!.blockReasons).toContain("StaleLock");

    // 2. Imported nominal type range (`Box { d: Lib.D }`), result invariant, and `Lib.cap -> lim -> D.max`
    const checkProg = async (app: string, lib: string) => {
      const program = typecheckProgram([
        parseModule(`module Demo.Lib\nlevel L3\nrealm shared\n${lib}\n`),
        parseModule(`module Demo.App\nlevel L3\nrealm shared\nimport Demo.Lib\n${app}\n`),
      ]);
      const reports = await verifyProgram(program);
      return {
        checkedModule: program.modules.get("Demo.App")!,
        moduleMap: program.modules,
        verificationReport: reports.get("Demo.App")!,
      };
    };

    const dom1 = `pub domain D = Int in 0..=1`;
    const boxApp = `pub struct Box { d: Lib.D }\n@complete\npub fn f(b: Box) -> Int ensures outcome == Ok(0) = 0`;
    const boxDiff = await diffContracts(
      await checkProg(boxApp, dom1),
      await checkProg(boxApp, dom1.replace("0..=1", "0..=2")),
    );
    expect(boxDiff.verdict).toBe("BLOCKED");
    expect(boxDiff.functions[0]!.blockReasons).toContain("ContractDepChanged");

    const capInv = `${dom1} invariant self == 1\n@complete\npub fn cap(x: Int) -> D ensures outcome == Ok(1) = 1`;
    const useCap = `@complete\npub fn f(x: Int) -> Int requires Lib.cap(x: x) == 1 ensures outcome == Ok(x) = x`;
    const capInvDiff = await diffContracts(
      await checkProg(useCap, capInv),
      await checkProg(useCap, capInv.replace("self == 1", "self >= 0")),
    );
    expect(capInvDiff.verdict).toBe("BLOCKED");
    expect(capInvDiff.functions[0]!.blockReasons).toContain("ContractDepChanged");

    const capMax = `${dom1}\nfn lim(x: Int) -> D ensures outcome == Ok(D.max) = D.max\n@complete\npub fn cap(x: Int) -> D ensures outcome == Ok(lim(x: x)) = lim(x: x)`;
    const appMax = `@complete\npub fn f(x: Int) -> Int requires x <= 1 || Lib.cap(x: x) != 1 ensures outcome == Ok(x) = x`;
    const capMaxDiff = await diffContracts(
      await checkProg(appMax, capMax),
      await checkProg(appMax, capMax.replace("0..=1", "0..=2")),
    );
    expect(capMaxDiff.verdict).toBe("BLOCKED");
    expect(capMaxDiff.functions[0]!.blockReasons).toContain("ContractDepChanged");

    // 3. Local top-level `LetDecl` referencing `D.max` inside a contract helper changes `contractDepsHash`
    const letApp = (hi: number) =>
      compile(`module Demo.LetDep\nlevel L3\nrealm shared\npub domain D = Int in 0..=${hi}\nlet lim: D = D.max\nfn cap(x: Int) -> D ensures outcome == Ok(lim) = lim\n@complete\npub fn f(x: D) -> Int requires x <= cap(x: 0) ensures outcome == Ok(0) = 0\n`);
    const lock1 = buildModuleLock({ checkedModule: letApp(1) });
    const lock2 = buildModuleLock({ checkedModule: letApp(2) });
    expect(lock1.functions["f"]!.contractDepsHash).not.toBe(lock2.functions["f"]!.contractDepsHash);
  });

  test("#196 regressions: qualified Lib.D.{max,min,zero} & direct local/imported LetDecl deps in contracts and invariants", async () => {
    const { typecheckProgram } = await import("../../0a-kernel/src/typecheck.ts");
    const { verifyProgram } = await import("../src/vcgen.ts");

    const buildProg = (app: string, lib?: string) => {
      const mod = (name: string, body: string) => parseModule(`module Demo.${name}\nlevel L3\nrealm shared\n${body}\n`);
      const program = typecheckProgram(
        lib ? [mod("Lib", lib), mod("App", `import Demo.Lib\n${app}`)] : [mod("App", app)],
      );
      return { program, moduleMap: program.modules, checkedModule: program.modules.get("Demo.App")! };
    };

    // 1. Qualified `Lib.D.max` / `.min` / `.zero`
    for (const [field, oldRange, newRange, c] of [
      ["max", "0..=1", "0..=2", 1],
      ["min", "1..=2", "0..=2", 1],
      ["zero", "0..=1", "0..=2", 0],
    ] as const) {
      const app = `fn cap(x: Int) -> Bool ensures outcome == Ok(Lib.D.${field} == ${c}) = Lib.D.${field} == ${c}\n@complete\npub fn f(x: Int) -> Int requires x <= 1 || !cap(x: x) ensures outcome == Ok(x) = x`;
      const pL = buildProg(app, `pub domain D = Int in ${oldRange}`);
      const pR = buildProg(app, `pub domain D = Int in ${newRange}`);
      const [rL, rR] = await Promise.all([verifyProgram(pL.program), verifyProgram(pR.program)]);
      const diff = await diffContracts(
        { ...pL, verificationReport: rL.get("Demo.App")! },
        { ...pR, verificationReport: rR.get("Demo.App")! },
      );
      expect(diff.verdict).toBe("BLOCKED");
      expect(diff.functions[0]!.blockReasons).toContain("ContractDepChanged");
    }

    // 2. Direct local & imported `LetDecl` in `requires`
    for (const imported of [false, true]) {
      const side = (n: number) => {
        const binding = `let lim: Int = ${n}`;
        const clause = `x <= ${imported ? "Lib.lim" : "lim"}`;
        const app = `@complete\npub fn f(x: Int) -> Int requires ${clause} ensures outcome == Ok(x) = x`;
        return imported ? buildProg(app, `pub ${binding}`) : buildProg(`${binding}\n${app}`);
      };
      const la = buildModuleLock(side(1));
      const lb = buildModuleLock(side(2));
      expect(la.functions["f"]!.contractDepsHash).not.toBe(lb.functions["f"]!.contractDepsHash);
    }

    // 3. Direct local & imported `LetDecl` in struct `invariant`
    const loc1 = buildProg(`let lim: Int = 1\npub struct Box { n: Int } invariant self.n <= lim`);
    const loc2 = buildProg(`let lim: Int = 2\npub struct Box { n: Int } invariant self.n <= lim`);
    const locDiff = await diffContracts(loc1, loc2);
    expect(locDiff.verdict).toBe("BLOCKED");
    expect(locDiff.functions[0]!.blockReasons).toContain("InvariantChanged");

    const imp1 = buildProg(`pub struct Box { n: Int } invariant self.n <= Lib.lim`, `pub let lim: Int = 1`);
    const imp2 = buildProg(`pub struct Box { n: Int } invariant self.n <= Lib.lim`, `pub let lim: Int = 2`);
    const impDiff = await diffContracts(imp1, imp2);
    expect(impDiff.verdict).toBe("BLOCKED");
    expect(impDiff.functions[0]!.blockReasons).toContain("InvariantChanged");
  });
});
