/**
 * Taut Phase 6.0 — Truth & Headroom Exit-Gate Runner (`run_phase6_0_gate.ts`)
 *
 * Runs:
 *   1. `blood check --all-errors`
 *   2. `blood test`
 *   3. `blood test --asan`
 *   4. `blood test --ubsan`
 *   5. Release build (`blood build --release --opt 3 --lto thin taut_driver.main`) and compact build (12 and 8 MiB, libc-only)
 *   6. `bun: diff_phase6_0.ts` & `node: diff_phase6_0.ts`
 *   7. `bun: diff_l1_trust.ts` & `node: diff_l1_trust.ts`
 *   8. `bun: diff_phase3a.ts` & `node: diff_phase3a.ts`
 *   9. `bun: diff_audit_cli.ts` & `node: diff_audit_cli.ts`
 *
 * Usage:
 *   bun run test:phase6_0 [--json-out <path>]
 */

import { buildRelease } from "./helpers/release.ts";
import { spawnSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const BLOOD_BIN = existsSync(resolve(homedir(), ".blood/bin/blood"))
  ? resolve(homedir(), ".blood/bin/blood")
  : "blood";

function parseJsonOut(): string | null {
  const i = process.argv.indexOf("--json-out");
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

interface StepResult {
  phase: string;
  name: string;
  ok: boolean;
  elapsedMs: number;
  detail: string;
}

function runStep(phase: string, name: string, cmd: string, args: string[], cwd: string, timeoutMs = 600_000): StepResult {
  const t0 = performance.now();
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  const elapsedMs = performance.now() - t0;
  const ok = r.status === 0 && r.signal === null;
  const detail = ok
    ? (r.stdout.trim().split("\n").slice(-1)[0] ?? "PASS")
    : `exit=${r.status}: ${(r.stderr || r.stdout).trim().split("\n").slice(-2).join(" | ").slice(0, 180)}`;
  const res: StepResult = { phase, name, ok, elapsedMs, detail };
  console.log(`${ok ? "PASS" : "FAIL"}  [${phase}] ${name.padEnd(36)} ${Math.round(elapsedMs).toString().padStart(6)} ms  ${detail}`);
  return res;
}

function main() {
  const jsonOut = parseJsonOut();
  const tAll = performance.now();
  const steps: StepResult[] = [];
  const outBin = `/tmp/tautc_phase6_0_gate_${process.pid}_${Date.now()}`;

  try {
    steps.push(runStep("P6.0", "blood check --all-errors", BLOOD_BIN, ["check", "--all-errors"], COMPILER_DIR));
    steps.push(runStep("P6.0", "blood test", BLOOD_BIN, ["test"], COMPILER_DIR));
    steps.push(runStep("P6.0", "blood test --asan", BLOOD_BIN, ["test", "--asan"], COMPILER_DIR));
    steps.push(runStep("P6.0", "blood test --ubsan", BLOOD_BIN, ["test", "--ubsan"], COMPILER_DIR));

    for (const opt of ["3", "z"] as const) {
      const { step } = buildRelease(BLOOD_BIN, COMPILER_DIR, opt === "3" ? outBin : outBin + "_z", opt);
      steps.push({ phase: "P6.0", ...step });
      console.log(`${step.ok ? "PASS" : "FAIL"}  [P6.0] ${step.name}  ${step.detail}`);
    }

    steps.push(runStep("P6.0", "bun: diff_phase6_0.ts", "bun", ["run", resolve(THIS_DIR, "diff_phase6_0.ts"), "--bin", outBin], REPO_ROOT, 180_000));
    steps.push(runStep("P6.0", "node: diff_phase6_0.ts", "node", [resolve(THIS_DIR, "diff_phase6_0.ts"), "--bin", outBin], REPO_ROOT, 180_000));
    steps.push(runStep("P6.0", "bun: diff_l1_trust.ts", "bun", ["run", resolve(THIS_DIR, "diff_l1_trust.ts"), outBin], REPO_ROOT, 180_000));
    steps.push(runStep("P6.0", "node: diff_l1_trust.ts", "node", [resolve(THIS_DIR, "diff_l1_trust.ts"), outBin], REPO_ROOT, 180_000));
    steps.push(runStep("P6.0", "bun: diff_phase3a.ts", "bun", ["run", resolve(THIS_DIR, "diff_phase3a.ts"), "--bin", outBin], REPO_ROOT, 180_000));
    steps.push(runStep("P6.0", "node: diff_phase3a.ts", "node", [resolve(THIS_DIR, "diff_phase3a.ts"), "--bin", outBin], REPO_ROOT, 180_000));
    steps.push(runStep("P6.0", "bun: diff_audit_cli.ts", "bun", ["run", resolve(THIS_DIR, "diff_audit_cli.ts"), outBin], REPO_ROOT, 180_000));
    steps.push(runStep("P6.0", "node: diff_audit_cli.ts", "node", [resolve(THIS_DIR, "diff_audit_cli.ts"), outBin], REPO_ROOT, 180_000));
  } finally {
    rmSync(outBin + "_z", { force: true });
    rmSync(outBin, { force: true });
  }

  const totalElapsedMs = performance.now() - tAll;
  const passed = steps.filter((s) => s.ok).length;
  const failed = steps.length - passed;
  const report = {
    status: failed === 0 ? "PASS" : "FAIL",
    totalSteps: steps.length,
    passed,
    failed,
    totalElapsedMs: Number(totalElapsedMs.toFixed(1)),
    steps,
  };
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2), "utf8");
  console.log(`\n=== Phase 6.0 Exit Gate Summary: ${report.status} (${passed}/${steps.length} steps | ${(totalElapsedMs / 1000).toFixed(1)} s) ===`);
  if (failed > 0) process.exit(1);
}

main();
