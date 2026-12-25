/**
 * Taut Phase 0D — Pre-Registered Audit Pilot Statistical Scorer & Gate Evaluator.
 * Reference: phase0/0d-audit-pilot/protocol.md §4–5.
 *
 * Computes per-arm and per-model:
 * - Automated toolchain catch rate
 * - Blinded reviewer detection rate (overall & by Contract / Impl / Boundary)
 * - False Positive Rate (clean decoys & non-defect claims)
 * - Precision / Recall / F1 & median review time (minutes/fn)
 * - Exact Wilson score 95% CIs and Newcombe difference-in-proportions 95% CIs
 * - Explicit `GO` / `INCONCLUSIVE -> EXTEND` / `KILL` gate verdict
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export type ArmId = "arm_a_ts_effect" | "arm_b_ts_contracts" | "arm_c_dafny_js" | "arm_d_taut";
export type DefectCategory = "contract" | "impl" | "boundary";

export interface GroundTruthDefect {
  readonly id: string;
  readonly packet: string;
  readonly core: string;
  readonly category: DefectCategory;
  readonly title: string;
}

export interface GroundTruth {
  readonly totalPackets: number;
  readonly totalDefects: number;
  readonly cleanDecoys: readonly string[];
  readonly gates: {
    readonly tsSuperiorityMarginPp: number;
    readonly dafnyNonInferiorityDeltaPp: number;
    readonly maxMedianReviewMinutesPerFn: number;
    readonly maxRuntimeRatioVsHandValidatedJs: number;
    readonly maxPassAt3GapVsTsPp: number;
  };
  readonly defects: readonly GroundTruthDefect[];
}

export interface ReviewerFinding {
  readonly arm: ArmId;
  readonly reviewerModel: string;
  readonly packet: string;
  readonly matchedDefectIds: readonly string[];
  readonly falsePositiveCount: number;
  readonly reviewTimeMinutes: number;
  readonly automatedCatchIds?: readonly string[];
}

export interface PilotInput {
  readonly findings: readonly ReviewerFinding[];
  /** Optional runtime ratio vs hand-validated JS per arm (from Phase 0C bench). */
  readonly runtimeRatioVsHandJs?: Partial<Record<ArmId, number>>;
  /** Optional frontier LLM Pass@3 repair rate (0..1) per arm. */
  readonly passAt3RepairRate?: Partial<Record<ArmId, number>>;
}

export interface ProportionCI {
  readonly k: number;
  readonly n: number;
  readonly p: number;
  readonly lower: number;
  readonly upper: number;
}

export interface DiffCI {
  readonly diff: number;
  readonly lower: number;
  readonly upper: number;
}

export interface ArmMetrics {
  readonly arm: ArmId;
  readonly observations: number;
  readonly detectionOverall: ProportionCI;
  readonly detectionByCategory: Record<DefectCategory, ProportionCI>;
  readonly automatedCatch: ProportionCI;
  readonly falsePositiveRateOnDecoys: ProportionCI;
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
  readonly medianReviewMinutesPerFn: number;
}

export type GateVerdict = "GO" | "INCONCLUSIVE -> EXTEND" | "KILL";

export interface PilotScoreReport {
  readonly perArm: Record<ArmId, ArmMetrics>;
  readonly perModel: Record<string, Record<string, { recall: number; precision: number; f1: number; medianMinutes: number }>>;
  readonly comparisons: {
    readonly bestTsArm: ArmId;
    readonly tautVsBestTsPp: DiffCI;
    readonly tautVsDafnyPp: DiffCI;
    readonly tautBoundaryVsDafnyPp: DiffCI;
  };
  readonly gateChecks: {
    readonly tsSuperiority: GateVerdict;
    readonly dafnyNonInferiority: GateVerdict;
    readonly boundaryWinVsDafny: boolean;
    readonly medianReviewTimeOk: boolean;
    readonly runtimeSpeedOk: boolean | null;
    readonly passAt3Ok: boolean | null;
  };
  readonly overallVerdict: GateVerdict;
}

const Z_95 = 1.959963984540054;
const ALL_ARMS: readonly ArmId[] = ["arm_a_ts_effect", "arm_b_ts_contracts", "arm_c_dafny_js", "arm_d_taut"];
const ALL_CATS: readonly DefectCategory[] = ["contract", "impl", "boundary"];

/** Exact Wilson score 95% confidence interval for binomial proportion `k / n`. */
export function wilsonCI(k: number, n: number, z = Z_95): ProportionCI {
  if (n <= 0) return { k: 0, n: 0, p: 0, lower: 0, upper: 0 };
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denom;
  return {
    k,
    n,
    p,
    lower: Math.max(0, center - half),
    upper: Math.min(1, center + half),
  };
}

/** Newcombe method 10 95% CI for difference `p1 - p2` using Wilson intervals. */
export function newcombeDiffCI(a: ProportionCI, b: ProportionCI): DiffCI {
  const diff = a.p - b.p;
  const dLow = a.p - a.lower;
  const dHigh = a.upper - a.p;
  const eLow = b.p - b.lower;
  const eHigh = b.upper - b.p;
  return {
    diff,
    lower: diff - Math.sqrt(dLow * dLow + eHigh * eHigh),
    upper: diff + Math.sqrt(eLow * eLow + dHigh * dHigh),
  };
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function scorePilot(gt: GroundTruth, input: PilotInput): PilotScoreReport {
  const defectsByPacket = new Map<string, GroundTruthDefect[]>();
  const defectById = new Map<string, GroundTruthDefect>();
  for (const d of gt.defects) {
    defectById.set(d.id, d);
    const list = defectsByPacket.get(d.packet) ?? [];
    list.push(d);
    defectsByPacket.set(d.packet, list);
  }
  const decoySet = new Set(gt.cleanDecoys);

  const perArm = {} as Record<ArmId, ArmMetrics>;
  const perModel: PilotScoreReport["perModel"] = {};

  for (const arm of ALL_ARMS) {
    const rows = input.findings.filter((r) => r.arm === arm);
    let tp = 0;
    let totalDefectsExposed = 0;
    let fp = 0;
    let decoyObs = 0;
    let decoyFpObs = 0;
    let autoCaught = 0;
    const catCounts: Record<DefectCategory, { k: number; n: number }> = {
      contract: { k: 0, n: 0 },
      impl: { k: 0, n: 0 },
      boundary: { k: 0, n: 0 },
    };
    const times: number[] = [];

    for (const r of rows) {
      times.push(r.reviewTimeMinutes);
      fp += r.falsePositiveCount;
      if (decoySet.has(r.packet)) {
        decoyObs++;
        if (r.falsePositiveCount > 0 || r.matchedDefectIds.length > 0) decoyFpObs++;
      }
      const pktDefects = defectsByPacket.get(r.packet) ?? [];
      const matchedSet = new Set(r.matchedDefectIds);
      const autoSet = new Set(r.automatedCatchIds ?? []);
      for (const d of pktDefects) {
        totalDefectsExposed++;
        catCounts[d.category].n++;
        if (matchedSet.has(d.id)) {
          tp++;
          catCounts[d.category].k++;
        }
        if (autoSet.has(d.id)) autoCaught++;
      }
    }

    const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const recall = totalDefectsExposed > 0 ? tp / totalDefectsExposed : 0;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

    perArm[arm] = {
      arm,
      observations: rows.length,
      detectionOverall: wilsonCI(tp, totalDefectsExposed),
      detectionByCategory: {
        contract: wilsonCI(catCounts.contract.k, catCounts.contract.n),
        impl: wilsonCI(catCounts.impl.k, catCounts.impl.n),
        boundary: wilsonCI(catCounts.boundary.k, catCounts.boundary.n),
      },
      automatedCatch: wilsonCI(autoCaught, totalDefectsExposed),
      falsePositiveRateOnDecoys: wilsonCI(decoyFpObs, decoyObs),
      precision,
      recall,
      f1,
      medianReviewMinutesPerFn: median(times),
    };
  }

  // Per-model breakdown across arms
  const models = [...new Set(input.findings.map((r) => r.reviewerModel))].sort();
  for (const model of models) {
    perModel[model] = {};
    for (const arm of ALL_ARMS) {
      const rows = input.findings.filter((r) => r.reviewerModel === model && r.arm === arm);
      if (rows.length === 0) continue;
      let tp = 0;
      let n = 0;
      let fp = 0;
      for (const r of rows) {
        const pktDefects = defectsByPacket.get(r.packet) ?? [];
        const matched = new Set(r.matchedDefectIds);
        fp += r.falsePositiveCount;
        for (const d of pktDefects) {
          n++;
          if (matched.has(d.id)) tp++;
        }
      }
      const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
      const recall = n > 0 ? tp / n : 0;
      const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
      perModel[model]![arm] = {
        recall,
        precision,
        f1,
        medianMinutes: median(rows.map((r) => r.reviewTimeMinutes)),
      };
    }
  }

  const bestTsArm: ArmId =
    perArm.arm_b_ts_contracts.detectionOverall.p >= perArm.arm_a_ts_effect.detectionOverall.p
      ? "arm_b_ts_contracts"
      : "arm_a_ts_effect";

  const taut = perArm.arm_d_taut;
  const dafny = perArm.arm_c_dafny_js;
  const bestTs = perArm[bestTsArm];

  const rawTsDiff = newcombeDiffCI(taut.detectionOverall, bestTs.detectionOverall);
  const tautVsBestTsPp: DiffCI = {
    diff: rawTsDiff.diff * 100,
    lower: rawTsDiff.lower * 100,
    upper: rawTsDiff.upper * 100,
  };

  const rawDafnyDiff = newcombeDiffCI(taut.detectionOverall, dafny.detectionOverall);
  const tautVsDafnyPp: DiffCI = {
    diff: rawDafnyDiff.diff * 100,
    lower: rawDafnyDiff.lower * 100,
    upper: rawDafnyDiff.upper * 100,
  };

  const rawBoundDiff = newcombeDiffCI(taut.detectionByCategory.boundary, dafny.detectionByCategory.boundary);
  const tautBoundaryVsDafnyPp: DiffCI = {
    diff: rawBoundDiff.diff * 100,
    lower: rawBoundDiff.lower * 100,
    upper: rawBoundDiff.upper * 100,
  };

  // Gate evaluations per protocol.md §4–5
  const tsMargin = gt.gates.tsSuperiorityMarginPp;
  const tsSuperiority: GateVerdict =
    tautVsBestTsPp.lower >= tsMargin
      ? "GO"
      : tautVsBestTsPp.upper < tsMargin
        ? "KILL"
        : "INCONCLUSIVE -> EXTEND";

  const niMargin = -gt.gates.dafnyNonInferiorityDeltaPp;
  const dafnyNonInferiority: GateVerdict =
    tautVsDafnyPp.lower >= niMargin
      ? "GO"
      : tautVsDafnyPp.upper < niMargin
        ? "KILL"
        : "INCONCLUSIVE -> EXTEND";

  const boundaryWinVsDafny = tautBoundaryVsDafnyPp.diff > 0;
  const medianReviewTimeOk = taut.medianReviewMinutesPerFn <= gt.gates.maxMedianReviewMinutesPerFn;

  const tautRatio = input.runtimeRatioVsHandJs?.arm_d_taut;
  const runtimeSpeedOk =
    tautRatio !== undefined ? tautRatio <= gt.gates.maxRuntimeRatioVsHandValidatedJs : null;

  const tautPass3 = input.passAt3RepairRate?.arm_d_taut;
  const tsPass3 = Math.max(
    input.passAt3RepairRate?.arm_a_ts_effect ?? -Infinity,
    input.passAt3RepairRate?.arm_b_ts_contracts ?? -Infinity,
  );
  const passAt3Ok =
    tautPass3 !== undefined && Number.isFinite(tsPass3)
      ? (tsPass3 - tautPass3) * 100 <= gt.gates.maxPassAt3GapVsTsPp
      : null;

  const verdicts: GateVerdict[] = [tsSuperiority, dafnyNonInferiority];
  let overallVerdict: GateVerdict;
  if (
    verdicts.includes("KILL") ||
    !boundaryWinVsDafny ||
    !medianReviewTimeOk ||
    runtimeSpeedOk === false ||
    passAt3Ok === false
  ) {
    overallVerdict = "KILL";
  } else if (verdicts.includes("INCONCLUSIVE -> EXTEND") || runtimeSpeedOk === null || passAt3Ok === null) {
    overallVerdict = "INCONCLUSIVE -> EXTEND";
  } else {
    overallVerdict = "GO";
  }

  return {
    perArm,
    perModel,
    comparisons: { bestTsArm, tautVsBestTsPp, tautVsDafnyPp, tautBoundaryVsDafnyPp },
    gateChecks: {
      tsSuperiority,
      dafnyNonInferiority,
      boundaryWinVsDafny,
      medianReviewTimeOk,
      runtimeSpeedOk,
      passAt3Ok,
    },
    overallVerdict,
  };
}

function makeSyntheticInput(
  gt: GroundTruth,
  reps: number,
  rates: Record<ArmId, Record<DefectCategory, number>>,
  reviewTimes: Record<ArmId, number>,
  runtimeRatio: number,
  passAt3: Record<ArmId, number>,
): PilotInput {
  const findings: ReviewerFinding[] = [];
  for (let rep = 0; rep < reps; rep++) {
    for (const arm of ALL_ARMS) {
      const pkts = [...new Set(gt.defects.map((d) => d.packet)), ...gt.cleanDecoys];
      for (const pkt of pkts) {
        const pktDefects = gt.defects.filter((d) => d.packet === pkt);
        const matched: string[] = [];
        for (const d of pktDefects) {
          const threshold = rates[arm][d.category];
          // Deterministic fractional rounding matching target rate exactly over `reps`
          if ((rep + 0.5) / reps <= threshold) matched.push(d.id);
        }
        findings.push({
          arm,
          reviewerModel: rep % 2 === 0 ? "model-alpha" : "model-beta",
          packet: pkt,
          matchedDefectIds: matched,
          falsePositiveCount: 0,
          reviewTimeMinutes: reviewTimes[arm],
          automatedCatchIds: matched.filter(() => arm === "arm_d_taut"),
        });
      }
    }
  }
  return {
    findings,
    runtimeRatioVsHandJs: { arm_d_taut: runtimeRatio },
    passAt3RepairRate: passAt3,
  };
}

function runSelfTest(gt: GroundTruth): void {
  // 1. Wilson CI sanity
  const w = wilsonCI(50, 100);
  if (Math.abs(w.p - 0.5) > 1e-9 || w.lower <= 0.39 || w.upper >= 0.61) {
    throw new Error(`Wilson CI sanity failed: ${JSON.stringify(w)}`);
  }

  // 2. GO scenario (large sample, clear win vs TS >= 25pp, non-inferior vs Dafny, boundary win, fast review/runtime/pass@3)
  const goReport = scorePilot(
    gt,
    makeSyntheticInput(
      gt,
      40,
      {
        arm_a_ts_effect: { contract: 0.25, impl: 0.5, boundary: 0.25 },
        arm_b_ts_contracts: { contract: 0.25, impl: 0.75, boundary: 0.25 },
        arm_c_dafny_js: { contract: 0.25, impl: 1.0, boundary: 0.25 },
        arm_d_taut: { contract: 0.5, impl: 1.0, boundary: 1.0 },
      },
      { arm_a_ts_effect: 3.0, arm_b_ts_contracts: 3.0, arm_c_dafny_js: 5.0, arm_d_taut: 1.5 },
      1.2,
      { arm_a_ts_effect: 0.9, arm_b_ts_contracts: 0.88, arm_c_dafny_js: 0.65, arm_d_taut: 0.85 },
    ),
  );
  if (goReport.overallVerdict !== "GO") {
    throw new Error(`Expected GO verdict, got ${goReport.overallVerdict}: ${JSON.stringify(goReport.gateChecks)}`);
  }

  // 3. INCONCLUSIVE -> EXTEND scenario (small sample overlapping 25pp threshold)
  const incReport = scorePilot(
    gt,
    makeSyntheticInput(
      gt,
      2,
      {
        arm_a_ts_effect: { contract: 0.25, impl: 0.5, boundary: 0.25 },
        arm_b_ts_contracts: { contract: 0.25, impl: 0.75, boundary: 0.25 },
        arm_c_dafny_js: { contract: 0.25, impl: 1.0, boundary: 0.5 },
        arm_d_taut: { contract: 0.5, impl: 1.0, boundary: 1.0 },
      },
      { arm_a_ts_effect: 3.0, arm_b_ts_contracts: 3.0, arm_c_dafny_js: 5.0, arm_d_taut: 1.5 },
      1.2,
      { arm_a_ts_effect: 0.9, arm_b_ts_contracts: 0.88, arm_c_dafny_js: 0.65, arm_d_taut: 0.85 },
    ),
  );
  if (incReport.overallVerdict !== "INCONCLUSIVE -> EXTEND") {
    throw new Error(`Expected INCONCLUSIVE -> EXTEND, got ${incReport.overallVerdict}: ${JSON.stringify(incReport.comparisons)}`);
  }

  // 4. KILL scenario (Taut worse than TS / fails speed)
  const killReport = scorePilot(
    gt,
    makeSyntheticInput(
      gt,
      20,
      {
        arm_a_ts_effect: { contract: 0.5, impl: 0.75, boundary: 0.5 },
        arm_b_ts_contracts: { contract: 0.5, impl: 1.0, boundary: 0.5 },
        arm_c_dafny_js: { contract: 0.5, impl: 1.0, boundary: 0.5 },
        arm_d_taut: { contract: 0.25, impl: 0.5, boundary: 0.5 },
      },
      { arm_a_ts_effect: 2.0, arm_b_ts_contracts: 2.0, arm_c_dafny_js: 4.0, arm_d_taut: 3.0 },
      2.8,
      { arm_a_ts_effect: 0.9, arm_b_ts_contracts: 0.9, arm_c_dafny_js: 0.6, arm_d_taut: 0.5 },
    ),
  );
  if (killReport.overallVerdict !== "KILL") {
    throw new Error(`Expected KILL verdict, got ${killReport.overallVerdict}`);
  }

  // Ensure every category key stays referenced
  for (const c of ALL_CATS) {
    if (goReport.perArm.arm_d_taut.detectionByCategory[c].n <= 0) {
      throw new Error(`Missing category ${c}`);
    }
  }

  console.log(
    JSON.stringify(
      {
        selfTest: "PASS",
        wilson50_100: w,
        go: { verdict: goReport.overallVerdict, tautVsBestTsPp: goReport.comparisons.tautVsBestTsPp },
        inconclusive: { verdict: incReport.overallVerdict, tautVsBestTsPp: incReport.comparisons.tautVsBestTsPp },
        kill: { verdict: killReport.overallVerdict, tautVsBestTsPp: killReport.comparisons.tautVsBestTsPp },
      },
      null,
      2,
    ),
  );
}

// CLI entry point
if (import.meta.main) {
  const args = process.argv.slice(2);
  const gtPath = resolve(import.meta.dir, "ground_truth.json");
  const gt = JSON.parse(readFileSync(gtPath, "utf8")) as GroundTruth;
  if (args.includes("--self-test")) {
    runSelfTest(gt);
  } else {
    const idx = args.indexOf("--input");
    if (idx === -1 || !args[idx + 1]) {
      console.error("Usage: bun phase0/0d-audit-pilot/scorer.ts --self-test | --input <results.json>");
      process.exit(1);
    }
    const input = JSON.parse(readFileSync(resolve(args[idx + 1]!), "utf8")) as PilotInput;
    console.log(JSON.stringify(scorePilot(gt, input), null, 2));
  }
}
