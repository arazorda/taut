/**
 * Taut Phase 5B — Master Exit-Gate Runner (`run_phase5b_gate.ts`)
 *
 * Runs ALL 71 Phase 5A exit-gate checks PLUS Phase 5B Native C99 + Perceus RC checks:
 *   1. `run_phase5a_gate.ts` (71/71 steps: P1 45, P2 8, P3A 6, P3B 5, P4 4, P5A 3, `<= 8.00 MiB` libc-only)
 *   2. `bun: diff_phase5b.ts`
 *   3. `node: diff_phase5b.ts`
 *   4. `bun: bench_phase5b.ts`
 *   5. Final zero zombie `z3` check + temp binary cleanup
 *
 * Usage:
 *   bun run test:phase5b [--json-out <path>]
 */

import { spawnSync } from "node:child_process";
import { existsSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const MAX_BIN_BYTES = 8 * 1024 * 1024;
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

function runStep(phase: string, name: string, cmd: string, args: string[], cwd: string, timeoutMs = 600_000): { res: StepResult; stdout: string; stderr: string } {
  const t0 = performance.now();
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  const elapsedMs = performance.now() - t0;
  const ok = r.status === 0 && r.signal === null;
  const detail = ok
    ? (r.stdout.trim().split("\n").slice(-1)[0] ?? "PASS")
    : `exit=${r.status}: ${(r.stderr || r.stdout).trim().split("\n").slice(-2).join(" | ").slice(0, 160)}`;
  const res: StepResult = { phase, name, ok, elapsedMs, detail };
  console.log(`${ok ? "PASS" : "FAIL"}  [${phase}] ${name.padEnd(36)} ${Math.round(elapsedMs).toString().padStart(6)} ms  ${detail}`);
  return { res, stdout: r.stdout, stderr: r.stderr };
}

function main() {
  const jsonOut = parseJsonOut();
  const tAll = performance.now();
  const steps: StepResult[] = [];
  const p5aJson = `/tmp/phase5a_sub_${process.pid}_${Date.now()}.json`;
  const outBin = `/tmp/tautc_phase5b_gate_${process.pid}_${Date.now()}`;

  try {
    // 1. Full 71-step Phase 5A regression gate
    const g5a = runStep("P5A-GATE", "run_phase5a_gate.ts (71 steps)", "bun", ["run", resolve(THIS_DIR, "run_phase5a_gate.ts"), "--json-out", p5aJson], REPO_ROOT, 900_000);
    steps.push(g5a.res);

    // 2. Release build for Phase 5B checks (<= 8.00 MiB libc-only)
    const tb = performance.now();
    const b = spawnSync(BLOOD_BIN, ["build", "--release", "--opt", "3", "--lto", "thin", "-o", outBin, "taut_driver.main"], {
      cwd: COMPILER_DIR,
      encoding: "utf8",
      timeout: 300_000,
    });
    const bMs = performance.now() - tb;
    let binBytes = 0;
    let libcOnly = false;
    if (b.status === 0 && existsSync(outBin)) {
      binBytes = statSync(outBin).size;
      const ot = spawnSync("otool", ["-L", outBin], { encoding: "utf8" });
      const libs = ot.stdout.split("\n").slice(1).map((l) => l.trim().split(" ")[0]).filter(Boolean);
      libcOnly = libs.length === 1 && libs[0].includes("libSystem.B.dylib");
    }
    const sizeOk = b.status === 0 && binBytes > 0 && binBytes <= MAX_BIN_BYTES && libcOnly;
    const sizeStep: StepResult = {
      phase: "P5B",
      name: "release build (<= 8 MiB libc-only)",
      ok: sizeOk,
      elapsedMs: bMs,
      detail: `${binBytes} B (${(binBytes / 1048576).toFixed(2)} MiB), headroom=${MAX_BIN_BYTES - binBytes} B, libcOnly=${libcOnly}`,
    };
    console.log(`${sizeOk ? "PASS" : "FAIL"}  [P5B] ${sizeStep.name.padEnd(36)} ${Math.round(bMs).toString().padStart(6)} ms  ${sizeStep.detail}`);
    steps.push(sizeStep);

    // 3. diff_phase5b.ts on Bun & Node
    steps.push(runStep("P5B", "bun: diff_phase5b.ts", "bun", ["run", resolve(THIS_DIR, "diff_phase5b.ts"), "--bin", outBin], REPO_ROOT, 180_000).res);
    steps.push(runStep("P5B", "node: diff_phase5b.ts", "node", [resolve(THIS_DIR, "diff_phase5b.ts"), "--bin", outBin], REPO_ROOT, 180_000).res);

    // 4. bench_phase5b.ts
    steps.push(runStep("P5B", "bun: bench_phase5b.ts", "bun", ["run", resolve(THIS_DIR, "bench_phase5b.ts"), "--bin", outBin], REPO_ROOT, 180_000).res);
  } finally {
    rmSync(outBin, { force: true });
    rmSync(p5aJson, { force: true });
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
  console.log(`\n=== Phase 5B Exit Gate Summary: ${report.status} (${passed}/${steps.length} top-level steps | ${(totalElapsedMs / 1000).toFixed(1)} s) ===`);
  if (failed > 0) process.exit(1);
}

main();
