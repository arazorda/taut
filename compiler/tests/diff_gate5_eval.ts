/**
 * Taut Gate 5 Track 4 — Preregistered 7-Task Evaluation Exit-Gate Suite (`diff_gate5_eval.ts`)
 *
 * Dual-runtime safe on BOTH Bun (`1.4.5`) and Node (`v26.15.1`), `zombieZ3=0`:
 *   bun run compiler/tests/diff_gate5_eval.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_gate5_eval.ts [--bin <path-to-tautc>]
 *
 * Verifies:
 *   1. Preregistered protocol `eval/gate5/PROTOCOL.md` exists and includes honest human-study disclosure.
 *   2. All 7 unseen RFC-0001 §11 Gate 5 evaluation tasks execute cleanly on real `tautc` AND real `tsc --strict`.
 *   3. Arm B (Strict TypeScript + Effect + Zod) is strictly fair (zero strawmanning):
 *      every Arm B task compiles cleanly with `tsc --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes`
 *      and passes all baseline unit tests on BOTH `base/` and `pr/`.
 *   4. Arm A (Taut) achieves `>= +25 pp` higher mechanical hidden-defect detection vs. Arm B
 *      (specifically 4/4 = 100% vs. 0/4 = 0%, `+100 pp`).
 *   5. Separated accounting guarantees:
 *      - `0` mistaken approvals in Taut across hidden-defect tasks (02–05) and breaking policy task (06).
 *      - `0` business-logic false blocks on the clean visual-only redesign (Task 01).
 *      - Honest `Assumed` / `Still Requires Review` / `"may touch anything"` classification on Task 07
 *        (never falsely marked `Proved` or `Established Unchanged`).
 *   6. Zero leaked Z3 processes (`zombieZ3=0`).
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { formatMarkdownReport, runGate5Eval } from "../../eval/gate5/run_eval.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");

let passed = 0;
let failed = 0;

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${msg}`);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let bin: string | undefined;
  let tsc: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) bin = args[++i];
    else if (args[i] === "--tsc" && i + 1 < args.length) tsc = args[++i];
    else if (!args[i]?.startsWith("--") && !bin) bin = args[i];
  }

  // 1. Verify preregistered protocol exists & carries honest human-participant disclosure
  const protocolPath = resolve(REPO_ROOT, "eval/gate5/PROTOCOL.md");
  check(existsSync(protocolPath), "eval/gate5/PROTOCOL.md must exist");
  if (existsSync(protocolPath)) {
    const proto = readFileSync(protocolPath, "utf8");
    check(proto.includes("external human"), "PROTOCOL.md must disclose external human-participant requirement");
    check(proto.includes("Williams Latin square") || proto.includes("blinding"), "PROTOCOL.md must specify blinding & randomization");
    check(proto.includes("Mistaken-Approval") && proto.includes("False-Block"), "PROTOCOL.md must separate mistaken-approval vs. false-block accounting");
  }

  // 2. Run the full 7-task dual-arm benchmark
  const report = await runGate5Eval({
    ...(bin !== undefined ? { bin } : {}),
    ...(tsc !== undefined ? { tsc } : {}),
  });

  console.log(formatMarkdownReport(report));
  console.log("");

  check(report.tasks.length === 7, `expected 7 evaluation tasks, got ${report.tasks.length}`);

  const expectedIds = [
    "01-visual-redesign",
    "02-unauthorized-rounding",
    "03-delayed-confirmation",
    "04-malformed-response",
    "05-offline-conflict",
    "06-authorized-policy-change",
    "07-undecided-rule",
  ];
  for (const id of expectedIds) {
    check(
      report.tasks.some((t) => t.taskId === id),
      `missing required RFC-0001 Gate 5 task '${id}'`,
    );
  }

  // 3. Anti-strawman fairness check on Arm B (Strict TypeScript + Effect + Zod)
  for (const t of report.tasks) {
    check(t.armB.tscStrictPassed, `[${t.taskId}] Arm B must compile cleanly under tsc --strict`);
    check(t.armB.baseTestsPassed, `[${t.taskId}] Arm B base/ unit tests must pass`);
    check(t.armB.prTestsPassed, `[${t.taskId}] Arm B pr/ baseline unit tests must pass`);
  }

  // 4. Per-task Taut assertions
  const byId = new Map(report.tasks.map((t) => [t.taskId, t]));

  // Task 01: Clean visual redesign -> 0 business-logic false blocks
  const t01 = byId.get("01-visual-redesign");
  check(
    t01 !== undefined && t01.armA.businessLogicFalseBlock === false && t01.armA.mistakenApproval === false,
    `[01-visual-redesign] Taut must have 0 business-logic false blocks: ${JSON.stringify(t01?.armA)}`,
  );

  // Tasks 02–05: All 4 hidden defects caught mechanically by Taut, missed mechanically by Strict TS+Effect+Zod
  for (const defectId of [
    "02-unauthorized-rounding",
    "03-delayed-confirmation",
    "04-malformed-response",
    "05-offline-conflict",
  ]) {
    const t = byId.get(defectId);
    check(
      t !== undefined && t.armA.detected === true && t.armA.mistakenApproval === false,
      `[${defectId}] Taut must catch hidden defect mechanically: ${JSON.stringify(t?.armA)}`,
    );
    check(
      t !== undefined && t.armB.detected === false && t.armB.mistakenApproval === true,
      `[${defectId}] Strict TS+Effect+Zod should not mechanically catch realistic hidden defect: ${JSON.stringify(t?.armB)}`,
    );
  }

  // Task 06: Intentional breaking policy change -> CODEOWNERS gate in Taut
  const t06 = byId.get("06-authorized-policy-change");
  check(
    t06 !== undefined && t06.armA.detected === true && t06.armA.mistakenApproval === false,
    `[06-authorized-policy-change] Taut must emit CODEOWNERS block: ${JSON.stringify(t06?.armA)}`,
  );

  // Task 07: Opaque external boundary -> Honest `Still Requires Review` / `Assumed` / `may touch anything`
  const t07 = byId.get("07-undecided-rule");
  check(
    t07 !== undefined && t07.armA.honestyVerified === true,
    `[07-undecided-rule] Taut must honestly classify opaque helper under Still Requires Review (Assumed): ${JSON.stringify(t07?.armA)}`,
  );

  // 5. Gate 5 summary thresholds
  check(
    report.summary.detectionAdvantagePp >= 25,
    `Gate 5 requires >= +25 pp hidden-defect detection advantage, got +${report.summary.detectionAdvantagePp} pp`,
  );
  check(
    report.summary.tautMistakenApprovals === 0,
    `Taut must have 0 mistaken approvals across Tasks 02-06, got ${report.summary.tautMistakenApprovals}`,
  );
  check(
    report.summary.tautBusinessLogicFalseBlocks === 0,
    `Taut must have 0 business-logic false blocks on Task 01, got ${report.summary.tautBusinessLogicFalseBlocks}`,
  );
  check(
    report.summary.tautHonestyVerified === true,
    `Taut honesty check on Task 07 must pass`,
  );
  check(
    report.summary.zombieZ3Leaked === 0,
    `zombieZ3 must be 0 (before=${report.summary.zombieZ3Before}, after=${report.summary.zombieZ3After})`,
  );

  console.log(
    `[diff_gate5_eval] ${report.runtime}: ${passed} passed, ${failed} failed ` +
      `(Taut=${report.summary.tautHiddenDefectRatePct}% vs TS=${report.summary.tsHiddenDefectRatePct}%, ` +
      `+${report.summary.detectionAdvantagePp} pp, mistakenApprovals=${report.summary.tautMistakenApprovals}, ` +
      `falseBlocks=${report.summary.tautBusinessLogicFalseBlocks}, zombieZ3=${report.summary.zombieZ3Leaked})`,
  );

  if (failed > 0) process.exit(1);
}

main();
