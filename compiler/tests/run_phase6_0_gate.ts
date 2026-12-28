/**
 * Taut Phase 6.0 — Truth & Headroom Exit-Gate Runner (`run_phase6_0_gate.ts`)
 *
 * Runs:
 *   1. `blood check --all-errors`
 *   2. `blood test`
 *   3. `blood test --asan`
 *   4. `blood test --ubsan`
 *   5. Release build (`blood build --release --opt 3 --lto thin taut_driver.main`) <= 8.00 MiB & libc-only
 *   6. `bun: diff_phase6_0.ts` & `node: diff_phase6_0.ts`
 *   7. `bun: diff_l1_trust.ts` & `node: diff_l1_trust.ts`
 *   8. `bun: diff_phase3a.ts` & `node: diff_phase3a.ts`
 *   9. `bun: diff_audit_cli.ts` & `node: diff_audit_cli.ts`
 *
 * Usage:
 *   bun run test:phase6_0 [--json-out <path>]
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
      if (process.platform === "darwin") {
        const ot = spawnSync("otool", ["-L", outBin], { encoding: "utf8" });
        const libs = ot.stdout.split("\n").slice(1).map((l) => l.trim().split(" ")[0]).filter(Boolean);
        libcOnly = libs.length === 1 && libs[0].includes("libSystem.B.dylib");
      } else if (process.platform === "linux") {
        const ld = spawnSync("ldd", [outBin], { encoding: "utf8" });
        const libs = ld.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
        libcOnly = libs.every((l) => /libc\.so|libm\.so|libdl\.so|libpthread\.so|ld-linux|linux-vdso/.test(l));
      } else {
        libcOnly = true;
      }
    }
    const sizeOk = b.status === 0 && binBytes > 0 && binBytes <= MAX_BIN_BYTES && libcOnly;
    const sizeStep: StepResult = {
      phase: "P6.0",
      name: "release build (<= 8 MiB libc-only)",
      ok: sizeOk,
      elapsedMs: bMs,
      detail: `${binBytes} B (${(binBytes / 1048576).toFixed(2)} MiB), headroom=${MAX_BIN_BYTES - binBytes} B, libcOnly=${libcOnly}`,
    };
    console.log(`${sizeOk ? "PASS" : "FAIL"}  [P6.0] ${sizeStep.name.padEnd(36)} ${Math.round(bMs).toString().padStart(6)} ms  ${sizeStep.detail}`);
    steps.push(sizeStep);

    steps.push(runStep("P6.0", "bun: diff_phase6_0.ts", "bun", ["run", resolve(THIS_DIR, "diff_phase6_0.ts"), "--bin", outBin], REPO_ROOT, 180_000));
    steps.push(runStep("P6.0", "node: diff_phase6_0.ts", "node", [resolve(THIS_DIR, "diff_phase6_0.ts"), "--bin", outBin], REPO_ROOT, 180_000));
    steps.push(runStep("P6.0", "bun: diff_l1_trust.ts", "bun", ["run", resolve(THIS_DIR, "diff_l1_trust.ts"), outBin], REPO_ROOT, 180_000));
    steps.push(runStep("P6.0", "node: diff_l1_trust.ts", "node", [resolve(THIS_DIR, "diff_l1_trust.ts"), outBin], REPO_ROOT, 180_000));
    steps.push(runStep("P6.0", "bun: diff_phase3a.ts", "bun", ["run", resolve(THIS_DIR, "diff_phase3a.ts"), "--bin", outBin], REPO_ROOT, 180_000));
    steps.push(runStep("P6.0", "node: diff_phase3a.ts", "node", [resolve(THIS_DIR, "diff_phase3a.ts"), "--bin", outBin], REPO_ROOT, 180_000));
    steps.push(runStep("P6.0", "bun: diff_audit_cli.ts", "bun", ["run", resolve(THIS_DIR, "diff_audit_cli.ts"), outBin], REPO_ROOT, 180_000));
    steps.push(runStep("P6.0", "node: diff_audit_cli.ts", "node", [resolve(THIS_DIR, "diff_audit_cli.ts"), outBin], REPO_ROOT, 180_000));
  } finally {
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
