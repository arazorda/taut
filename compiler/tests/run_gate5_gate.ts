/**
 * Taut Gate 5 (RFC-0001 Optional Client Compute Turbo `--wasm`, Optional Ecosystem Packages
 * `taut-ui-kit`/`taut-local`/`taut-edge`, Zero-React DevTools Trace Inspector + MCP JSON-RPC 2.0
 * Server + OpenAPI 3.1 / GraphQL Client Codegen, and Preregistered 7-Task Taut vs. Strict
 * TS+Effect+Zod Evaluation) — Complete Gates 0–5 Master Unified Exit-Gate Runner (`run_gate5_gate.ts`)
 *
 * Runs:
 *   1. Blood workspace checks & sanitizers (`BLOOD_BIN`, `~/.blood/bin/blood`, or `PATH`):
 *        - `blood check --all-errors`, `blood test`, `blood test --asan`, `blood test --ubsan`
 *   2. Sidecar manifest integrity (70 files) on BOTH Bun & Node + Gate 3/4 runtime gzip-9 check
 *      (`_taut_dom.mjs <= 4,096 B` gz9, plus honest size measurements for all shipped runtimes):
 *        - `std/build_manifest.ts --check`
 *   3. Strictly libc-only release builds (`otool -L` / `ldd`):
 *        - `--release --opt 3 --lto thin` (`<= 12.00 MiB` cap)
 *        - `--release --opt z --lto thin` (`<= 8.00 MiB` compact cap)
 *        - `--release --opt s --lto thin` (measured & recorded honestly; libc-only, `<= 12.00 MiB`)
 *   4. `tautc fmt --check` on ALL `42/42` `.tt` files under `std/` (recursively across `std/Core` & `std/Std`)
 *   5. ALL 4 Gate 5 suites on BOTH Bun & Node:
 *        - `diff_gate5_wasm.ts`
 *        - `diff_gate5_packages.ts`
 *        - `diff_gate5_devtools_codegen.ts`
 *        - `diff_gate5_eval.ts`
 *   6. ALL 4 Gate 4 suites on BOTH Bun & Node (in `--strict-gate4` mode):
 *        - `diff_gate4_ssr_rt.ts`
 *        - `diff_gate4_ssr_compiler.ts`
 *        - `diff_gate4_hydration_fuzz.ts --strict-gate4`
 *        - `bench_gate4_ssr.ts --strict-gate4`
 *   7. ALL 4 Gate 3 suites on BOTH Bun & Node (including `bench_gate3_dom.ts --strict-gate3`)
 *   8. End-to-End Checkout Audit Integration + ALL 7 Gate 2 & Checkout/Workshop suites on BOTH Bun & Node
 *   9. ALL 5 Gate 1 suites (including 4 real-Chromium flagship apps & budgets) on BOTH Bun & Node
 *  10. ALL 6 Gate 0 differential suites on BOTH Bun & Node
 *  11. ALL Phase 6B / 6B-c99 / 6C / 6D / 6F / 6E-syntax regression suites on BOTH Bun & Node
 *  12. FULL Phase 6A / 6.0 / 5B / 4 / 3B / 3A / 2 / 1 regression suites on BOTH Bun & Node
 *  13. Final `zombieZ3 == 0` AND `orphanChromium == 0` hygiene checks
 *
 * Usage:
 *   bun run test:gate5 [--json-out <path>]
 */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const STD_DIR = resolve(REPO_ROOT, "std");

const MAX_OPT3_BYTES = 12 * 1024 * 1024; // 12.00 MiB libc-only cap at --opt 3
const MAX_OPTZ_BYTES = 8 * 1024 * 1024;  // 8.00 MiB compact libc-only cap at --opt z
const MAX_DOM_RT_GZ9 = 4096;             // 4.00 KiB gzip-9 cap for std/runtime/_taut_dom.mjs

const BLOOD_DEFAULT = resolve(homedir(), ".blood/bin/blood");
const BLOOD_BIN = process.env.BLOOD_BIN
  ? process.env.BLOOD_BIN
  : existsSync(BLOOD_DEFAULT)
    ? BLOOD_DEFAULT
    : "blood";

const CHILD_ENV: NodeJS.ProcessEnv =
  BLOOD_BIN.includes("/")
    ? {
        ...process.env,
        PATH: `${dirname(BLOOD_BIN)}${delimiter}${process.env.PATH ?? ""}`,
      }
    : { ...process.env };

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

interface ReleaseMeasurement {
  opt: string;
  bytes: number;
  mib: string;
  capBytes: number | null;
  libcOnly: boolean;
  libs: string[];
  elapsedMs: number;
}

function captureVersion(cmd: string, args: string[]): string {
  const r = spawnSync(cmd, args, { encoding: "utf8", env: CHILD_ENV });
  return (r.stdout || r.stderr || "").trim().split("\n")[0] ?? "unknown";
}

function extractPassDetail(stdout: string): string {
  const trimmed = stdout.trim();
  if (!trimmed) return "PASS";
  const lines = trimmed.split("\n");
  const last = lines[lines.length - 1] ?? "";
  if (last.trim() === "}") {
    const startIdx = trimmed.lastIndexOf("\n{");
    const jsonSlice = startIdx >= 0 ? trimmed.slice(startIdx + 1) : trimmed;
    try {
      const obj = JSON.parse(jsonSlice) as Record<string, unknown>;
      const parts: string[] = [];
      if (typeof obj.status === "string") parts.push(obj.status);
      for (const k of [
        "checks",
        "passed",
        "totalCases",
        "viewsTested",
        "totalTests",
        "tests",
        "totalDomStates",
        "mismatches",
        "parseCases",
        "lexChecked",
        "fmtChecked",
        "zombieZ3",
        "orphanChromium",
      ]) {
        if (typeof obj[k] === "number") parts.push(`${k}=${obj[k]}`);
      }
      if (obj.geomean && typeof obj.geomean === "object") {
        const gm = obj.geomean as Record<string, unknown>;
        if (typeof gm.vsSolid === "number" && typeof gm.vsVanilla === "number") {
          parts.push(`geomean=${gm.vsSolid}xSolid/${gm.vsVanilla}xVanilla`);
        }
      }
      if (obj.partA && typeof obj.partA === "object") {
        const pa = obj.partA as Record<string, { speedup?: number }>;
        if (pa.rows_500?.speedup && pa.rows_1000?.speedup) {
          parts.push(`ssr=${pa.rows_500.speedup}x(500)/${pa.rows_1000.speedup}x(1000)`);
        }
      }
      if (parts.length > 0) return parts.join(" ");
    } catch {
      // fall through
    }
  }
  return last;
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
    env: CHILD_ENV,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  const elapsedMs = performance.now() - t0;
  const ok = r.status === 0 && r.signal === null;
  const detail = ok
    ? extractPassDetail(r.stdout ?? "")
    : `exit=${r.status}${r.signal ? ` sig=${r.signal}` : ""}: ${(r.stderr || r.stdout).trim().split("\n").slice(-2).join(" | ").slice(0, 220)}`;
  const res: StepResult = { phase, name, ok, elapsedMs, detail };
  console.log(
    `${ok ? "PASS" : "FAIL"}  [${phase.padEnd(7)}] ${name.padEnd(54)} ${Math.round(elapsedMs).toString().padStart(6)} ms  ${detail}`,
  );
  return { res, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function checkLibcOnly(binPath: string): { libcOnly: boolean; libs: string[] } {
  if (!existsSync(binPath)) return { libcOnly: false, libs: [] };
  if (process.platform === "darwin") {
    const ot = spawnSync("otool", ["-L", binPath], { encoding: "utf8" });
    const libs = ot.stdout
      .split("\n")
      .slice(1)
      .map((l) => l.trim().split(" ")[0])
      .filter(Boolean);
    const libcOnly = libs.length === 1 && libs[0].includes("libSystem.B.dylib");
    return { libcOnly, libs };
  }
  if (process.platform === "linux") {
    const ld = spawnSync("ldd", [binPath], { encoding: "utf8" });
    const libs = ld.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
    const libcOnly = libs.every((l) =>
      /libc\.so|libm\.so|libdl\.so|libpthread\.so|ld-linux|linux-vdso/.test(l),
    );
    return { libcOnly, libs };
  }
  return { libcOnly: true, libs: [] };
}

function walkTtFiles(baseDir: string, relPrefix: string, out: string[]): void {
  const dir = join(baseDir, relPrefix);
  if (!existsSync(dir)) return;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const ent of entries) {
    const rel = join(relPrefix, ent.name);
    if (ent.isDirectory()) {
      walkTtFiles(baseDir, rel, out);
    } else if (ent.isFile() && ent.name.endsWith(".tt")) {
      out.push(rel);
    }
  }
}

function collectStdTtFiles(): string[] {
  const out: string[] = [];
  for (const sub of ["Core", "Std"]) {
    walkTtFiles(STD_DIR, sub, out);
  }
  out.sort();
  return out;
}

function countZombieZ3(): number {
  const ps = spawnSync("pgrep", ["-x", "z3"], { encoding: "utf8" });
  if (ps.status !== 0) return 0;
  return ps.stdout.trim().split("\n").filter(Boolean).length;
}

function countOrphanTestChromium(): number {
  const ps = spawnSync("pgrep", ["-f", "taut_cdp_profile_"], { encoding: "utf8" });
  if (ps.status !== 0) return 0;
  return ps.stdout.trim().split("\n").filter(Boolean).length;
}

function measureRuntimes(): Record<string, { raw: number; gz9: number; cliGz9: number }> {
  const out: Record<string, { raw: number; gz9: number; cliGz9: number }> = {};
  for (const fn of [
    "_taut_dom.mjs",
    "_taut_ssr.mjs",
    "_taut_hydrate.mjs",
    "_taut_http.mjs",
    "_taut_router.mjs",
    "_taut_storage.mjs",
    "_taut_http_server.mjs",
    "_taut_sse_client.mjs",
    "_taut_sim_e2e.mjs",
  ]) {
    const p = join(STD_DIR, "runtime", fn);
    if (existsSync(p)) {
      const buf = readFileSync(p);
      const cli = spawnSync("gzip", ["-9", "-c", p]);
      out[fn] = {
        raw: buf.byteLength,
        gz9: gzipSync(buf, { level: 9 }).byteLength,
        cliGz9: cli.status === 0 ? cli.stdout.byteLength : -1,
      };
    }
  }
  return out;
}

function runCheckoutAuditCheck(binPath: string): StepResult {
  const t0 = performance.now();
  const checkoutDir = resolve(REPO_ROOT, "examples/checkout");
  const rIx = spawnSync(binPath, ["audit", "--interactions", checkoutDir], {
    cwd: REPO_ROOT,
    env: CHILD_ENV,
    encoding: "utf8",
    timeout: 60_000,
  });
  const rFs = spawnSync(binPath, ["audit", "--filmstrip", checkoutDir], {
    cwd: REPO_ROOT,
    env: CHILD_ENV,
    encoding: "utf8",
    timeout: 60_000,
  });
  const rDiff = spawnSync(binPath, ["audit", "--diff", checkoutDir, "--separated", "--filmstrip", checkoutDir], {
    cwd: REPO_ROOT,
    env: CHILD_ENV,
    encoding: "utf8",
    timeout: 60_000,
  });
  const elapsedMs = performance.now() - t0;

  const errs: string[] = [];
  if (rIx.status !== 0) errs.push(`--interactions exit=${rIx.status}`);
  if (rFs.status !== 0) errs.push(`--filmstrip exit=${rFs.status}`);
  if (rDiff.status !== 0) errs.push(`--diff --separated --filmstrip exit=${rDiff.status}`);

  const ix = rIx.stdout ?? "";
  for (const tok of ["PayPressed", "CheckStatus", "Checkout.Payment.on_ui", "[L3 Proved]", "Cmd.Submit", "Cmd.LookUp"]) {
    if (!ix.includes(tok)) errs.push(`--interactions missing '${tok}'`);
  }
  const fsOut = rFs.stdout ?? "";
  for (const tok of ["[Ready]", "[Sending]", "[Uncertain]", "[Paid]", "[Declined]", "PayPressed", "CheckStatus"]) {
    if (!fsOut.includes(tok)) errs.push(`--filmstrip missing '${tok}'`);
  }
  const diffOut = rDiff.stdout ?? "";
  for (const tok of ["Checkout.Pricing.total", "Checkout.Payment.on_ui", "Inhabitation Filmstrip Diff:"]) {
    if (!diffOut.includes(tok)) errs.push(`--diff --separated --filmstrip missing '${tok}'`);
  }

  const ok = errs.length === 0;
  const step: StepResult = {
    phase: "GATE2",
    name: "tautc audit --interactions/--filmstrip/--diff checkout",
    ok,
    elapsedMs,
    detail: ok
      ? "PayPressed, CheckStatus, Ready/Sending/Uncertain/Paid/Declined, [L3 Proved] Pricing/Payment"
      : errs.join("; "),
  };
  console.log(
    `${step.ok ? "PASS" : "FAIL"}  [${step.phase.padEnd(7)}] ${step.name.padEnd(54)} ${Math.round(elapsedMs).toString().padStart(6)} ms  ${step.detail}`,
  );
  return step;
}

function parseTrailingJson(stdout: string): unknown | null {
  const trimmed = stdout.trim();
  const startIdx = trimmed.lastIndexOf("\n{");
  const jsonSlice = startIdx >= 0 ? trimmed.slice(startIdx + 1) : trimmed;
  try {
    return JSON.parse(jsonSlice);
  } catch {
    return null;
  }
}

function main(): void {
  const jsonOut = parseJsonOut();
  const tAll = performance.now();
  const steps: StepResult[] = [];
  const releases: Record<string, ReleaseMeasurement> = {};
  const gate5Results: Record<string, unknown> = {};
  const gate4BenchResults: Record<string, unknown> = {};
  const gate4FuzzResults: Record<string, unknown> = {};
  const gate3BenchResults: Record<string, unknown> = {};
  const e2eBudgets: Record<string, unknown> = {};

  const gitSha = captureVersion("git", ["rev-parse", "HEAD"]);
  const bloodVersion = captureVersion(BLOOD_BIN, ["--version"]);
  const bunVersion = captureVersion("bun", ["--version"]);
  const nodeVersion = captureVersion("node", ["--version"]);
  const runtimes = measureRuntimes();

  console.log(
    `=== Taut Gates 0–5 Master Unified Exit Gate ===\n` +
      `Commit: ${gitSha}\n` +
      `Blood : ${bloodVersion} (${BLOOD_BIN})\n` +
      `Bun   : ${bunVersion} | Node: ${nodeVersion}\n`,
  );

  const stamp = `${process.pid}_${Date.now()}`;
  const outBinOpt3 = `/tmp/tautc_gate5_opt3_${stamp}`;
  const outBinOptZ = `/tmp/tautc_gate5_optz_${stamp}`;
  const outBinOptS = `/tmp/tautc_gate5_opts_${stamp}`;

  let stdFmtFilesChecked = 0;

  try {
    // 1. Blood compiler checks & sanitizers
    steps.push(runStep("BLOOD", "blood check --all-errors", BLOOD_BIN, ["check", "--all-errors"], COMPILER_DIR).res);
    steps.push(runStep("BLOOD", "blood test", BLOOD_BIN, ["test"], COMPILER_DIR).res);
    steps.push(runStep("BLOOD", "blood test --asan", BLOOD_BIN, ["test", "--asan"], COMPILER_DIR).res);
    steps.push(runStep("BLOOD", "blood test --ubsan", BLOOD_BIN, ["test", "--ubsan"], COMPILER_DIR).res);

    // 2. Sidecar manifest check (70 files, Bun & Node) + runtime gzip-9 budget check
    const manifestScript = resolve(STD_DIR, "build_manifest.ts");
    steps.push(runStep("SIDECAR", "bun: std/build_manifest.ts --check", "bun", ["run", manifestScript, "--check"], REPO_ROOT, 120_000).res);
    steps.push(runStep("SIDECAR", "node: std/build_manifest.ts --check", "node", [manifestScript, "--check"], REPO_ROOT, 120_000).res);

    {
      const domRt = runtimes["_taut_dom.mjs"];
      const ok = !!domRt && domRt.gz9 <= MAX_DOM_RT_GZ9 && domRt.cliGz9 > 0 && domRt.cliGz9 <= MAX_DOM_RT_GZ9;
      const step: StepResult = {
        phase: "BUDGET",
        name: "_taut_dom.mjs <= 4,096 B (4.0 KiB) gz9",
        ok,
        elapsedMs: 0,
        detail: domRt
          ? `raw=${domRt.raw} B, cliGz9=${domRt.cliGz9} B, bunGz9=${domRt.gz9} B (headroom=${MAX_DOM_RT_GZ9 - Math.max(domRt.cliGz9, domRt.gz9)} B)`
          : "missing _taut_dom.mjs",
      };
      console.log(
        `${step.ok ? "PASS" : "FAIL"}  [${step.phase.padEnd(7)}] ${step.name.padEnd(54)}      0 ms  ${step.detail}`,
      );
      steps.push(step);
    }

    // 3. Libc-only release builds: --opt 3 (<= 12 MiB), --opt z (<= 8 MiB), --opt s (measured & libc-only)
    const releaseSpecs: Array<[string, string, string, number | null]> = [
      ["release --opt 3 (<= 12 MiB libc-only)", "3", outBinOpt3, MAX_OPT3_BYTES],
      ["release --opt z (<= 8 MiB libc-only)", "z", outBinOptZ, MAX_OPTZ_BYTES],
      ["release --opt s (measured, libc-only)", "s", outBinOptS, MAX_OPT3_BYTES],
    ];
    for (const [label, optArg, outPath, maxBytes] of releaseSpecs) {
      const tb = performance.now();
      const b = spawnSync(
        BLOOD_BIN,
        ["build", "--release", "--opt", optArg, "--lto", "thin", "-o", outPath, "taut_driver.main"],
        { cwd: COMPILER_DIR, env: CHILD_ENV, encoding: "utf8", timeout: 300_000 },
      );
      const bMs = performance.now() - tb;
      const bytes = b.status === 0 && existsSync(outPath) ? statSync(outPath).size : 0;
      const { libcOnly, libs } = b.status === 0 ? checkLibcOnly(outPath) : { libcOnly: false, libs: [] };
      const capOk = maxBytes === null ? true : bytes <= maxBytes;
      const ok = b.status === 0 && bytes > 0 && capOk && libcOnly;
      const mib = (bytes / 1048576).toFixed(2);
      releases[`opt_${optArg}`] = {
        opt: optArg,
        bytes,
        mib,
        capBytes: maxBytes,
        libcOnly,
        libs,
        elapsedMs: Number(bMs.toFixed(1)),
      };
      const headroom = maxBytes !== null ? `, headroom=${maxBytes - bytes} B` : "";
      const step: StepResult = {
        phase: "RELEASE",
        name: label,
        ok,
        elapsedMs: bMs,
        detail: `${bytes} B (${mib} MiB)${headroom}, libcOnly=${libcOnly} [${libs.join(", ")}]`,
      };
      console.log(
        `${ok ? "PASS" : "FAIL"}  [${step.phase.padEnd(7)}] ${step.name.padEnd(54)} ${Math.round(bMs).toString().padStart(6)} ms  ${step.detail}`,
      );
      steps.push(step);
    }

    // 4. `tautc fmt --check` on ALL `42/42` `std/**/*.tt` files
    {
      const tFmt = performance.now();
      const stdFiles = collectStdTtFiles();
      stdFmtFilesChecked = stdFiles.length;
      const failedFiles: string[] = [];
      for (const rel of stdFiles) {
        const abs = join(STD_DIR, rel);
        const r = spawnSync(outBinOpt3, ["fmt", "--check", abs], {
          cwd: REPO_ROOT,
          env: CHILD_ENV,
          encoding: "utf8",
          timeout: 60_000,
        });
        if (r.status !== 0 || r.signal !== null) {
          failedFiles.push(`${rel} (exit=${r.status})`);
        }
      }
      const fmtMs = performance.now() - tFmt;
      const ok = stdFiles.length === 42 && failedFiles.length === 0;
      const fmtStep: StepResult = {
        phase: "STD-FMT",
        name: "tautc fmt --check std/**/*.tt",
        ok,
        elapsedMs: fmtMs,
        detail: ok
          ? `${stdFiles.length}/${stdFiles.length} std .tt files formatted cleanly`
          : `count=${stdFiles.length} failed (${failedFiles.length}): ${failedFiles.join(", ")}`,
      };
      console.log(
        `${fmtStep.ok ? "PASS" : "FAIL"}  [${fmtStep.phase.padEnd(7)}] ${fmtStep.name.padEnd(54)} ${Math.round(fmtMs).toString().padStart(6)} ms  ${fmtStep.detail}`,
      );
      steps.push(fmtStep);
    }

    // 5. ALL 4 Gate 5 suites (BOTH Bun & Node)
    const gate5Suites: Array<[string, string, string[]]> = [
      ["GATE5", "diff_gate5_wasm.ts", ["--bin", outBinOpt3]],
      ["GATE5", "diff_gate5_packages.ts", ["--bin", outBinOpt3]],
      ["GATE5", "diff_gate5_devtools_codegen.ts", ["--bin", outBinOpt3]],
      ["GATE5", "diff_gate5_eval.ts", ["--bin", outBinOpt3]],
    ];
    for (const [phase, file, extraArgs] of gate5Suites) {
      const rBun = runStep(phase, `bun: ${file}`, "bun", ["run", resolve(THIS_DIR, file), ...extraArgs], REPO_ROOT, 600_000);
      steps.push(rBun.res);
      const rNode = runStep(phase, `node: ${file}`, "node", [resolve(THIS_DIR, file), ...extraArgs], REPO_ROOT, 600_000);
      steps.push(rNode.res);
      gate5Results[file] = {
        bun: { detail: rBun.res.detail, elapsedMs: Number(rBun.res.elapsedMs.toFixed(1)), json: parseTrailingJson(rBun.stdout) },
        node: { detail: rNode.res.detail, elapsedMs: Number(rNode.res.elapsedMs.toFixed(1)), json: parseTrailingJson(rNode.stdout) },
      };
    }

    // 6. ALL 4 Gate 4 suites (BOTH Bun & Node, strictly --strict-gate4 on fuzzer & benchmark)
    const gate4Suites: Array<[string, string, string[]]> = [
      ["GATE4", "diff_gate4_ssr_rt.ts", ["--bin", outBinOpt3]],
      ["GATE4", "diff_gate4_ssr_compiler.ts", ["--bin", outBinOpt3]],
      ["GATE4", "diff_gate4_hydration_fuzz.ts", ["--bin", outBinOpt3, "--strict-gate4"]],
      ["GATE4", "bench_gate4_ssr.ts", ["--bin", outBinOpt3, "--strict-gate4"]],
    ];
    for (const [phase, file, extraArgs] of gate4Suites) {
      const hasStrict = extraArgs.includes("--strict-gate4");
      const bunLabel = hasStrict ? `bun: ${file} --strict-gate4` : `bun: ${file}`;
      const nodeLabel = hasStrict ? `node: ${file} --strict-gate4` : `node: ${file}`;
      const rBun = runStep(phase, bunLabel, "bun", ["run", resolve(THIS_DIR, file), ...extraArgs], REPO_ROOT, 600_000);
      steps.push(rBun.res);
      const rNode = runStep(phase, nodeLabel, "node", [resolve(THIS_DIR, file), ...extraArgs], REPO_ROOT, 600_000);
      steps.push(rNode.res);
      if (file === "bench_gate4_ssr.ts") {
        gate4BenchResults.bun = parseTrailingJson(rBun.stdout);
        gate4BenchResults.node = parseTrailingJson(rNode.stdout);
      } else if (file === "diff_gate4_hydration_fuzz.ts") {
        gate4FuzzResults.bun = parseTrailingJson(rBun.stdout);
        gate4FuzzResults.node = parseTrailingJson(rNode.stdout);
      }
    }

    // 7. ALL 4 Gate 3 suites (BOTH Bun & Node, including --strict-gate3 real-Chromium benchmark)
    const gate3Suites: Array<[string, string, string[]]> = [
      ["GATE3", "diff_gate3_dom_perf.ts", ["--bin", outBinOpt3]],
      ["GATE3", "diff_gate3_compiler_opt.ts", ["--bin", outBinOpt3]],
      ["GATE3", "diff_gate3_equiv.ts", ["--bin", outBinOpt3]],
      ["GATE3", "bench_gate3_dom.ts", ["--bin", outBinOpt3, "--strict-gate3"]],
    ];
    for (const [phase, file, extraArgs] of gate3Suites) {
      const bunLabel = file === "bench_gate3_dom.ts" ? `bun: ${file} --strict-gate3` : `bun: ${file}`;
      const nodeLabel = file === "bench_gate3_dom.ts" ? `node: ${file} --strict-gate3` : `node: ${file}`;
      const rBun = runStep(phase, bunLabel, "bun", ["run", resolve(THIS_DIR, file), ...extraArgs], REPO_ROOT, 600_000);
      steps.push(rBun.res);
      if (file === "bench_gate3_dom.ts") gate3BenchResults.bun = parseTrailingJson(rBun.stdout);
      const rNode = runStep(phase, nodeLabel, "node", [resolve(THIS_DIR, file), ...extraArgs], REPO_ROOT, 600_000);
      steps.push(rNode.res);
      if (file === "bench_gate3_dom.ts") gate3BenchResults.node = parseTrailingJson(rNode.stdout);
    }

    // 8. End-to-End Checkout Audit Integration (`--interactions`, `--filmstrip`, `--diff --separated --filmstrip`)
    steps.push(runCheckoutAuditCheck(outBinOpt3));

    // 9. ALL Gate 2 suites + Checkout & Workshop suites (BOTH Bun & Node)
    const gate2Suites: Array<[string, string, string]> = [
      ["GATE2", "diff_gate2_http_sim_rt.ts", resolve(THIS_DIR, "diff_gate2_http_sim_rt.ts")],
      ["GATE2", "diff_gate2_http_compiler.ts", resolve(THIS_DIR, "diff_gate2_http_compiler.ts")],
      ["GATE2", "diff_gate2_audit_interactions.ts", resolve(THIS_DIR, "diff_gate2_audit_interactions.ts")],
      ["CHECKOT", "examples/checkout/test/Checkout.test.ts", resolve(REPO_ROOT, "examples/checkout/test/Checkout.test.ts")],
      ["WKSHP", "examples/workshop/test/WorkshopE2E.test.ts", resolve(REPO_ROOT, "examples/workshop/test/WorkshopE2E.test.ts")],
      ["WKSHP", "examples/workshop/test/Polling.test.ts", resolve(REPO_ROOT, "examples/workshop/test/Polling.test.ts")],
      ["WKSHP", "examples/workshop/test/RoomStore.test.ts", resolve(REPO_ROOT, "examples/workshop/test/RoomStore.test.ts")],
    ];
    for (const [phase, label, scriptPath] of gate2Suites) {
      steps.push(
        runStep(phase, `bun: ${label}`, "bun", ["run", scriptPath, "--bin", outBinOpt3], REPO_ROOT, 600_000).res,
      );
      steps.push(
        runStep(phase, `node: ${label}`, "node", [scriptPath, "--bin", outBinOpt3], REPO_ROOT, 600_000).res,
      );
    }

    // 10. ALL 5 Gate 1 suites (BOTH Bun & Node)
    const gate1Suites: Array<[string, string, boolean]> = [
      ["GATE1", "diff_gate1_dom_runtime.ts", false],
      ["GATE1", "diff_gate1_std_spa.ts", true],
      ["GATE1", "diff_gate1_compiler_dom.ts", true],
      ["GATE1", "diff_gate1_cli_cost.ts", true],
      ["GATE1", "diff_gate1_e2e_apps.ts", true],
    ];
    for (const [phase, file, passBin] of gate1Suites) {
      const extra = passBin ? ["--bin", outBinOpt3] : [];
      const rB = runStep(phase, `bun: ${file}`, "bun", ["run", resolve(THIS_DIR, file), ...extra], REPO_ROOT, 600_000);
      steps.push(rB.res);
      const rN = runStep(phase, `node: ${file}`, "node", [resolve(THIS_DIR, file), ...extra], REPO_ROOT, 600_000);
      steps.push(rN.res);
      if (file === "diff_gate1_e2e_apps.ts") {
        e2eBudgets.bun = parseTrailingJson(rB.stdout);
        e2eBudgets.node = parseTrailingJson(rN.stdout);
      }
    }

    // 11. ALL 6 Gate 0 dual-runtime suites (BOTH Bun & Node)
    const gate0Suites: Array<[string, string]> = [
      ["GATE0", "diff_gate0_runtime.ts"],
      ["GATE0", "diff_gate0_std_client.ts"],
      ["GATE0", "diff_gate0_verify_manifest.ts"],
      ["GATE0", "diff_gate0_schema.ts"],
      ["GATE0", "diff_gate0_html_registry.ts"],
      ["GATE0", "diff_gate0_machine_app.ts"],
    ];
    for (const [phase, file] of gate0Suites) {
      steps.push(runStep(phase, `bun: ${file}`, "bun", ["run", resolve(THIS_DIR, file), "--bin", outBinOpt3], REPO_ROOT, 600_000).res);
      steps.push(runStep(phase, `node: ${file}`, "node", [resolve(THIS_DIR, file), "--bin", outBinOpt3], REPO_ROOT, 600_000).res);
    }

    // 12. Phase 6B / 6B-c99 / 6C / 6D / 6F / 6E-syntax dual-runtime regression suites (BOTH Bun & Node)
    const phase6bFlagSuites: Array<[string, string, boolean]> = [
      ["P6B", "diff_phase6b_p1.ts", true],
      ["P6B", "diff_phase6b_collections.ts", true],
      ["P6B", "diff_phase6b_smt.ts", true],
      ["P6B", "diff_phase6b_map_boundary.ts", false],
      ["P6B", "diff_phase6b_map_wire.ts", true],
      ["P6B-C99", "diff_phase6b_c99.ts", true],
      ["P6B", "diff_phase6b_std_resolve.ts", true],
      ["P6C", "diff_phase6c_services.ts", true],
      ["P6D", "diff_phase6d_stream.ts", true],
      ["P6F", "diff_phase6f_sql.ts", true],
      ["P6E-SYN", "diff_phase6e_syntax.ts", true],
    ];
    for (const [phase, file, passBin] of phase6bFlagSuites) {
      const extra = passBin ? ["--bin", outBinOpt3] : [];
      steps.push(runStep(phase, `bun: ${file}`, "bun", ["run", resolve(THIS_DIR, file), ...extra], REPO_ROOT, 600_000).res);
      steps.push(runStep(phase, `node: ${file}`, "node", [resolve(THIS_DIR, file), ...extra], REPO_ROOT, 600_000).res);
    }

    // 13. Full Phase 6A & 6.0 regression suites (BOTH Bun & Node)
    const phase6aSuites: Array<[string, string]> = [
      ["P6A", "diff_phase6a.ts"],
      ["P6A", "diff_phase6a_sidecar.ts"],
      ["P6A", "diff_phase6a_caps.ts"],
      ["P6A", "diff_phase6a_rows.ts"],
      ["P6A", "diff_phase6a_fp7.ts"],
      ["P6.0", "diff_phase6_0.ts"],
    ];
    for (const [phase, file] of phase6aSuites) {
      steps.push(runStep(phase, `bun: ${file}`, "bun", ["run", resolve(THIS_DIR, file), "--bin", outBinOpt3], REPO_ROOT, 300_000).res);
      steps.push(runStep(phase, `node: ${file}`, "node", [resolve(THIS_DIR, file), "--bin", outBinOpt3], REPO_ROOT, 300_000).res);
    }

    // 14. Full Phase 5B / 4 / 3B / 3A / 2 / 1 regression suites (BOTH Bun & Node)
    const priorFlagBin: Array<[string, string]> = [
      ["REG", "diff_phase5b.ts"],
      ["REG", "diff_phase3b.ts"],
      ["REG", "diff_phase3a.ts"],
      ["REG", "diff_verify.ts"],
    ];
    for (const [phase, file] of priorFlagBin) {
      steps.push(runStep(phase, `bun: ${file}`, "bun", ["run", resolve(THIS_DIR, file), "--bin", outBinOpt3], REPO_ROOT, 300_000).res);
      steps.push(runStep(phase, `node: ${file}`, "node", [resolve(THIS_DIR, file), "--bin", outBinOpt3], REPO_ROOT, 300_000).res);
    }

    if (existsSync(resolve(THIS_DIR, "diff_phase4.ts"))) {
      steps.push(
        runStep(
          "REG",
          "bun: diff_phase4.ts",
          "bun",
          ["run", resolve(THIS_DIR, "diff_phase4.ts"), "--bin", outBinOpt3, "--runtime", "bun"],
          REPO_ROOT,
          300_000,
        ).res,
      );
      steps.push(
        runStep(
          "REG",
          "node: diff_phase4.ts",
          "node",
          [resolve(THIS_DIR, "diff_phase4.ts"), "--bin", outBinOpt3, "--runtime", "node"],
          REPO_ROOT,
          300_000,
        ).res,
      );
    }

    const priorPositionalBin: Array<[string, string]> = [
      ["REG", "diff_typecheck.ts"],
      ["REG", "diff_l1_trust.ts"],
      ["REG", "diff_cache.ts"],
      ["REG", "diff_audit_cli.ts"],
      ["REG", "diff_js_boundary.ts"],
      ["REG", "diff_syntax.ts"],
    ];
    for (const [phase, file] of priorPositionalBin) {
      steps.push(runStep(phase, `bun: ${file}`, "bun", ["run", resolve(THIS_DIR, file), outBinOpt3], REPO_ROOT, 300_000).res);
      steps.push(runStep(phase, `node: ${file}`, "node", [resolve(THIS_DIR, file), outBinOpt3], REPO_ROOT, 300_000).res);
    }

    // 15. Final zero zombie Z3 & zero orphan Chromium checks
    const zombies = countZombieZ3();
    const zStep: StepResult = {
      phase: "HYGIENE",
      name: "zombieZ3 == 0",
      ok: zombies === 0,
      elapsedMs: 0,
      detail: `zombieZ3=${zombies}`,
    };
    console.log(
      `${zStep.ok ? "PASS" : "FAIL"}  [${zStep.phase.padEnd(7)}] ${zStep.name.padEnd(54)}      0 ms  ${zStep.detail}`,
    );
    steps.push(zStep);

    const orphanChr = countOrphanTestChromium();
    const cStep: StepResult = {
      phase: "HYGIENE",
      name: "orphanChromium == 0",
      ok: orphanChr === 0,
      elapsedMs: 0,
      detail: `orphanChromium=${orphanChr}`,
    };
    console.log(
      `${cStep.ok ? "PASS" : "FAIL"}  [${cStep.phase.padEnd(7)}] ${cStep.name.padEnd(54)}      0 ms  ${cStep.detail}`,
    );
    steps.push(cStep);
  } finally {
    rmSync(outBinOpt3, { force: true });
    rmSync(outBinOptZ, { force: true });
    rmSync(outBinOptS, { force: true });
  }

  const totalElapsedMs = performance.now() - tAll;
  const passed = steps.filter((s) => s.ok).length;
  const failed = steps.length - passed;
  const report = {
    status: failed === 0 ? "PASS" : "FAIL",
    gitSha,
    bloodVersion,
    bloodBin: BLOOD_BIN,
    bunVersion,
    nodeVersion,
    totalSteps: steps.length,
    passed,
    failed,
    stdFmtFilesChecked,
    runtimes,
    releases,
    gate5Results,
    gate4BenchResults,
    gate4FuzzResults,
    gate3BenchResults,
    e2eBudgets,
    totalElapsedMs: Number(totalElapsedMs.toFixed(1)),
    steps,
  };
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2), "utf8");
  console.log(
    `\n=== Gates 0–5 Master Unified Exit Gate Summary: ${report.status} (${passed}/${steps.length} steps | ${(totalElapsedMs / 1000).toFixed(1)} s) ===`,
  );
  if (failed > 0) process.exit(1);
}

main();
