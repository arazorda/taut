/**
 * Taut Phase 6A — Unified Foundation Exit-Gate Runner (`run_phase6a_gate.ts`)
 *
 * Runs:
 *   1. `blood check --all-errors`, `blood test`, `blood test --asan`, `blood test --ubsan`
 *   2. Release builds:
 *        - `--opt 3 --lto thin` (strictly libc-only, <= 12.00 MiB Phase 6 cap)
 *        - `--opt s --lto thin` (strictly libc-only, <= 8.00 MiB)
 *   3. ALL Phase 6A + 6B-c99 + 6.0 suites on BOTH Bun & Node:
 *        - `diff_phase6a.ts`, `diff_phase6a_sidecar.ts`, `diff_phase6a_fp7.ts`,
 *          `diff_phase6a_caps.ts`, `diff_phase6a_rows.ts`, `diff_phase6b_c99.ts`, `diff_phase6_0.ts`
 *   4. Living Workshop Harness M1:
 *        - `tautc check`, `tautc fmt --check`, `tautc verify --ci` (100% bare `Proved`),
 *          `tautc build --js --verified --opt`, `Polling.test.ts` on BOTH Bun & Node
 *   5. Key prior regression gates on Bun & Node:
 *        - `diff_typecheck`, `diff_verify`, `diff_cache`, `diff_l1_trust`,
 *          `diff_phase3a`, `diff_phase3b`, `diff_phase4`, `diff_phase5b`, `diff_audit_cli`
 *   6. Final `zombieZ3 = 0` check
 *
 * Usage:
 *   bun run test:phase6a [--json-out <path>]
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
const WORKSHOP_DIR = resolve(REPO_ROOT, "examples/workshop");

const MAX_OPT3_BYTES = 12 * 1024 * 1024; // 12.00 MiB measured Phase 6 libc-only cap at --opt 3
const MAX_OPTS_BYTES = 8 * 1024 * 1024;  // 8.00 MiB measured Phase 6 libc-only cap at --opt s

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

function runStep(
  phase: string,
  name: string,
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs = 600_000,
): { res: StepResult; stdout: string; stderr: string } {
  const t0 = performance.now();
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  const elapsedMs = performance.now() - t0;
  const ok = r.status === 0 && r.signal === null;
  const detail = ok
    ? (r.stdout.trim().split("\n").slice(-1)[0] ?? "PASS")
    : `exit=${r.status}: ${(r.stderr || r.stdout).trim().split("\n").slice(-2).join(" | ").slice(0, 180)}`;
  const res: StepResult = { phase, name, ok, elapsedMs, detail };
  console.log(
    `${ok ? "PASS" : "FAIL"}  [${phase.padEnd(7)}] ${name.padEnd(40)} ${Math.round(elapsedMs).toString().padStart(6)} ms  ${detail}`,
  );
  return { res, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function checkLibcOnly(binPath: string): boolean {
  if (!existsSync(binPath)) return false;
  if (process.platform === "darwin") {
    const ot = spawnSync("otool", ["-L", binPath], { encoding: "utf8" });
    const libs = ot.stdout
      .split("\n")
      .slice(1)
      .map((l) => l.trim().split(" ")[0])
      .filter(Boolean);
    return libs.length === 1 && libs[0].includes("libSystem.B.dylib");
  }
  if (process.platform === "linux") {
    const ld = spawnSync("ldd", [binPath], { encoding: "utf8" });
    const libs = ld.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
    return libs.every((l) => /libc\.so|libm\.so|libdl\.so|libpthread\.so|ld-linux|linux-vdso/.test(l));
  }
  return true;
}

function countZombieZ3(): number {
  const ps = spawnSync("pgrep", ["-x", "z3"], { encoding: "utf8" });
  if (ps.status !== 0) return 0;
  return ps.stdout.trim().split("\n").filter(Boolean).length;
}

function main(): void {
  const jsonOut = parseJsonOut();
  const tAll = performance.now();
  const steps: StepResult[] = [];
  const stamp = `${process.pid}_${Date.now()}`;
  const outBinOpt3 = `/tmp/tautc_phase6a_opt3_${stamp}`;
  const outBinOptS = `/tmp/tautc_phase6a_opts_${stamp}`;
  const wsDistDir = `/tmp/tautc_phase6a_ws_dist_${stamp}`;

  let opt3Bytes = 0;
  let optsBytes = 0;

  try {
    // 1. Blood compiler checks & sanitizers
    steps.push(runStep("BLOOD", "blood check --all-errors", BLOOD_BIN, ["check", "--all-errors"], COMPILER_DIR).res);
    steps.push(runStep("BLOOD", "blood test", BLOOD_BIN, ["test"], COMPILER_DIR).res);
    steps.push(runStep("BLOOD", "blood test --asan", BLOOD_BIN, ["test", "--asan"], COMPILER_DIR).res);
    steps.push(runStep("BLOOD", "blood test --ubsan", BLOOD_BIN, ["test", "--ubsan"], COMPILER_DIR).res);

    // 2. Release builds: --opt 3 --lto thin (<= 12 MiB) AND --opt s --lto thin (<= 8 MiB)
    for (const [label, optArg, outPath, maxBytes] of [
      ["release --opt 3 (<= 12 MiB libc-only)", "3", outBinOpt3, MAX_OPT3_BYTES],
      ["release --opt s (<= 8 MiB libc-only)", "s", outBinOptS, MAX_OPTS_BYTES],
    ] as Array<[string, string, string, number]>) {
      const tb = performance.now();
      const b = spawnSync(
        BLOOD_BIN,
        ["build", "--release", "--opt", optArg, "--lto", "thin", "-o", outPath, "taut_driver.main"],
        { cwd: COMPILER_DIR, encoding: "utf8", timeout: 300_000 },
      );
      const bMs = performance.now() - tb;
      const bytes = b.status === 0 && existsSync(outPath) ? statSync(outPath).size : 0;
      const libcOnly = b.status === 0 ? checkLibcOnly(outPath) : false;
      if (optArg === "3") opt3Bytes = bytes;
      if (optArg === "s") optsBytes = bytes;
      const ok = b.status === 0 && bytes > 0 && bytes <= maxBytes && libcOnly;
      const step: StepResult = {
        phase: "RELEASE",
        name: label,
        ok,
        elapsedMs: bMs,
        detail: `${bytes} B (${(bytes / 1048576).toFixed(2)} MiB), headroom=${maxBytes - bytes} B, libcOnly=${libcOnly}`,
      };
      console.log(
        `${ok ? "PASS" : "FAIL"}  [${step.phase.padEnd(7)}] ${step.name.padEnd(40)} ${Math.round(bMs).toString().padStart(6)} ms  ${step.detail}`,
      );
      steps.push(step);
    }

    // 3. ALL Phase 6A + 6B-c99 + 6.0 suites on BOTH Bun & Node
    const phase6Suites: Array<[string, string]> = [
      ["P6A", "diff_phase6a.ts"],
      ["P6A", "diff_phase6a_sidecar.ts"],
      ["P6A", "diff_phase6a_fp7.ts"],
      ["P6A", "diff_phase6a_caps.ts"],
      ["P6A", "diff_phase6a_rows.ts"],
      ["P6B-C99", "diff_phase6b_c99.ts"],
      ["P6.0", "diff_phase6_0.ts"],
    ];
    for (const [phase, file] of phase6Suites) {
      steps.push(
        runStep(phase, `bun: ${file}`, "bun", ["run", resolve(THIS_DIR, file), "--bin", outBinOpt3], REPO_ROOT, 300_000).res,
      );
      steps.push(
        runStep(phase, `node: ${file}`, "node", [resolve(THIS_DIR, file), "--bin", outBinOpt3], REPO_ROOT, 300_000).res,
      );
    }

    // 4. Living Workshop Harness M1
    steps.push(runStep("WS-M1", "tautc check examples/workshop", outBinOpt3, ["check", WORKSHOP_DIR], REPO_ROOT, 120_000).res);
    steps.push(runStep("WS-M1", "tautc fmt --check examples/workshop/src", outBinOpt3, ["fmt", "--check", resolve(WORKSHOP_DIR, "src")], REPO_ROOT, 120_000).res);
    {
      const vr = runStep("WS-M1", "tautc verify --ci examples/workshop", outBinOpt3, ["verify", "--ci", "--json", WORKSHOP_DIR], REPO_ROOT, 180_000);
      if (vr.res.ok) {
        try {
          const vj = JSON.parse(vr.stdout.trim()) as {
            allProved: boolean;
            modules: Array<{ functions: Array<{ name: string; status: string }> }>;
          };
          const allBareProved =
            vj.allProved &&
            vj.modules.every((m) => m.functions.every((f) => f.status === "Proved"));
          if (!allBareProved) {
            vr.res.ok = false;
            vr.res.detail = "Not 100% bare Proved";
          }
        } catch (e) {
          vr.res.ok = false;
          vr.res.detail = `invalid JSON: ${String(e)}`;
        }
      }
      steps.push(vr.res);
    }
    steps.push(
      runStep(
        "WS-M1",
        "tautc build --js --verified --opt ws",
        outBinOpt3,
        ["build", "--js", "--verified", "--opt", "--sourcemap", WORKSHOP_DIR, "--out", wsDistDir],
        REPO_ROOT,
        180_000,
      ).res,
    );
    steps.push(
      runStep("WS-M1", "bun: workshop Polling.test.ts", "bun", ["run", resolve(WORKSHOP_DIR, "test/Polling.test.ts"), wsDistDir], REPO_ROOT, 120_000).res,
    );
    steps.push(
      runStep("WS-M1", "node: workshop Polling.test.ts", "node", [resolve(WORKSHOP_DIR, "test/Polling.test.ts"), wsDistDir], REPO_ROOT, 120_000).res,
    );

    // 5. Key prior regression gates (Bun & Node)
    const priorPositionalBin: Array<[string, string, string[]]> = [
      ["REG", "diff_typecheck.ts", []],
      ["REG", "diff_cache.ts", []],
      ["REG", "diff_l1_trust.ts", []],
      ["REG", "diff_audit_cli.ts", []],
    ];
    for (const [phase, file, extra] of priorPositionalBin) {
      steps.push(
        runStep(phase, `bun: ${file}`, "bun", ["run", resolve(THIS_DIR, file), outBinOpt3, ...extra], REPO_ROOT, 300_000).res,
      );
      steps.push(
        runStep(phase, `node: ${file}`, "node", [resolve(THIS_DIR, file), outBinOpt3, ...extra], REPO_ROOT, 300_000).res,
      );
    }

    const priorFlagBin: Array<[string, string]> = [
      ["REG", "diff_verify.ts"],
      ["REG", "diff_phase3a.ts"],
      ["REG", "diff_phase3b.ts"],
      ["REG", "diff_phase5b.ts"],
    ];
    for (const [phase, file] of priorFlagBin) {
      steps.push(
        runStep(phase, `bun: ${file}`, "bun", ["run", resolve(THIS_DIR, file), "--bin", outBinOpt3], REPO_ROOT, 300_000).res,
      );
      steps.push(
        runStep(phase, `node: ${file}`, "node", [resolve(THIS_DIR, file), "--bin", outBinOpt3], REPO_ROOT, 300_000).res,
      );
    }
    steps.push(
      runStep("REG", "bun: diff_phase4.ts", "bun", ["run", resolve(THIS_DIR, "diff_phase4.ts"), "--bin", outBinOpt3, "--runtime", "bun"], REPO_ROOT, 300_000).res,
    );
    steps.push(
      runStep("REG", "node: diff_phase4.ts", "node", [resolve(THIS_DIR, "diff_phase4.ts"), "--bin", outBinOpt3, "--runtime", "node"], REPO_ROOT, 300_000).res,
    );

    // 6. Zero zombie Z3 processes
    const zombies = countZombieZ3();
    const zStep: StepResult = {
      phase: "HYGIENE",
      name: "zombieZ3 == 0",
      ok: zombies === 0,
      elapsedMs: 0,
      detail: `zombieZ3=${zombies}`,
    };
    console.log(
      `${zStep.ok ? "PASS" : "FAIL"}  [${zStep.phase.padEnd(7)}] ${zStep.name.padEnd(40)}      0 ms  ${zStep.detail}`,
    );
    steps.push(zStep);
  } finally {
    rmSync(outBinOpt3, { force: true });
    rmSync(outBinOptS, { force: true });
    rmSync(wsDistDir, { recursive: true, force: true });
  }

  const totalElapsedMs = performance.now() - tAll;
  const passed = steps.filter((s) => s.ok).length;
  const failed = steps.length - passed;
  const report = {
    status: failed === 0 ? "PASS" : "FAIL",
    totalSteps: steps.length,
    passed,
    failed,
    opt3Bytes,
    optsBytes,
    totalElapsedMs: Number(totalElapsedMs.toFixed(1)),
    steps,
  };
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2), "utf8");
  console.log(
    `\n=== Phase 6A Exit Gate Summary: ${report.status} (${passed}/${steps.length} steps | ${(totalElapsedMs / 1000).toFixed(1)} s) ===`,
  );
  if (failed > 0) process.exit(1);
}

main();
