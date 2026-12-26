/**
 * Taut Phase 1 — Master Exit-Gate Runner (`run_phase1_gate.ts`)
 *
 * Cross-runtime safe on BOTH Bun 1.4.5 (JSC) and Node v26.15.1 (V8).
 *
 * Executes every Phase 1 exit gate end-to-end:
 *   1. `blood check --all-errors`, `blood test`, `blood test --asan`, `blood test --ubsan`
 *   2. Release build (`blood build --release --opt 3 --lto thin taut_driver.main -o /tmp/tautc_phase1_gate`),
 *      verifying binary size <= 8 MiB, libc-only dynamic linkage (`otool -L` / `ldd`), and peak RSS
 *   3. ALL 18 differential & fuzz suites on BOTH Bun 1.4.5 AND Node v26.15.1
 *   4. `bench_js_v1.ts` on BOTH Bun 1.4.5 (JSC) AND Node v26.15.1 (V8) (12/12 <= 2.00x)
 *   5. Always removes `/tmp/tautc_phase1_gate` on exit
 *
 * Usage:
 *   bun run compiler/tests/run_phase1_gate.ts [--json-out <path>]
 *   node compiler/tests/run_phase1_gate.ts [--json-out <path>]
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
const OUT_BIN = `/tmp/tautc_phase1_gate_${process.pid}_${Date.now()}`;
const MAX_BIN_BYTES = 8 * 1024 * 1024; // 8 MiB

const BLOOD_BIN = existsSync(resolve(homedir(), ".blood/bin/blood"))
  ? resolve(homedir(), ".blood/bin/blood")
  : "blood";

interface StepResult {
  name: string;
  ok: boolean;
  elapsedMs: number;
  detail: string;
}

interface SuiteSpec {
  id: string;
  file: string;
  extraArgs?: string[];
  extraCheck?: (stdout: string) => string | null;
}

const DIFF_SUITES: SuiteSpec[] = [
  { id: "diff_numerics", file: "diff_numerics.ts", extraArgs: ["--strict-err"] },
  { id: "diff_syntax", file: "diff_syntax.ts", extraArgs: ["--strict-code"] },
  { id: "diff_resolve", file: "diff_resolve.ts", extraArgs: ["--strict-code"] },
  { id: "diff_typecheck_decls", file: "diff_typecheck_decls.ts", extraArgs: ["--strict-code"] },
  { id: "diff_typecheck", file: "diff_typecheck.ts", extraArgs: ["--strict-code"] },
  { id: "diff_corpus", file: "diff_corpus.ts" },
  { id: "diff_opus_probes", file: "diff_opus_probes.ts" },
  { id: "diff_l1_trust", file: "diff_l1_trust.ts" },
  { id: "diff_eval", file: "diff_eval.ts" },
  { id: "diff_js_core", file: "diff_js_core.ts" },
  { id: "diff_js_boundary", file: "diff_js_boundary.ts" },
  { id: "diff_gate2_probes", file: "diff_gate2_probes.ts" },
  { id: "diff_matrix", file: "diff_matrix.ts" },
  { id: "fuzz_typecheck", file: "fuzz_typecheck.ts", extraArgs: ["--mutants", "12000", "--seed", "4174196"] },
  { id: "fuzz_codegen", file: "fuzz_codegen.ts", extraArgs: ["--seed", "42", "--programs", "500"] },
  { id: "fuzz_codegen_nospecs", file: "fuzz_codegen.ts", extraArgs: ["--seed", "42", "--programs", "500", "--no-specs"] },
  {
    id: "diff_cache",
    file: "diff_cache.ts",
    extraCheck: (stdout) => {
      try {
        const j = JSON.parse(stdout.trim()) as {
          warmNoopMedianElapsedMs?: number;
          bodyEditMedianElapsedMs?: number;
        };
        if ((j.warmNoopMedianElapsedMs ?? 999) >= 15) {
          return `warmNoopMedianElapsedMs=${j.warmNoopMedianElapsedMs} >= 15`;
        }
        if ((j.bodyEditMedianElapsedMs ?? 999) >= 50) {
          return `bodyEditMedianElapsedMs=${j.bodyEditMedianElapsedMs} >= 50`;
        }
        return null;
      } catch (e) {
        return `invalid diff_cache JSON: ${String(e)}`;
      }
    },
  },
  { id: "diff_audit_cli", file: "diff_audit_cli.ts" },
];

function runCmd(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs = 180_000,
): { status: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; elapsedMs: number } {
  const t0 = performance.now();
  const proc = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs,
  });
  const elapsedMs = performance.now() - t0;
  if (proc.error) throw proc.error;
  return {
    status: proc.status,
    signal: proc.signal,
    stdout: proc.stdout ?? "",
    stderr: proc.stderr ?? "",
    elapsedMs,
  };
}

function summarizeSuiteJson(stdout: string): string {
  const trimmed = stdout.trim();
  const idx = trimmed.lastIndexOf("\n{");
  const candidate = idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
  try {
    const j = JSON.parse(candidate) as Record<string, unknown>;
    if ("totalCases" in j && "status" in j) return `${j.status} (${j.totalCases} cases)`;
    if ("totalChecks" in j && "totalFailures" in j) return `${j.status} (${j.totalChecks} checks, ${j.totalFailures} fail)`;
    if ("totalTests" in j && "status" in j) return `${j.status} (${j.totalTests} tests)`;
    if ("tested" in j && "discrepancies" in j) return `${j.status} (${j.tested} tested, ${j.discrepancies} disc)`;
    if ("mutated" in j && "unsound" in j) {
      return `${j.status} (${j.mutated} mut, ${j.unsound} uns/${j.falserej} fr/${j.crashes} cr)`;
    }
    if ("total" in j && "same" in j) return `${j.status} (${j.same}/${j.total}, ${j.allowlisted} allow)`;
    if ("warmNoopMedianElapsedMs" in j) {
      return `${j.status} (warm ${j.warmNoopMedianElapsedMs}ms/${j.warmNoopMedianWallMs}ms, body ${j.bodyEditMedianElapsedMs}ms/${j.bodyEditMedianWallMs}ms)`;
    }
    if ("allPass" in j) return j.allPass ? "PASS (6/6)" : "FAIL";
    if ("status" in j) return String(j.status);
  } catch {
    // fallback below
  }
  const lastLine = trimmed.split("\n").pop() ?? "";
  return lastLine.slice(0, 72);
}

function extractBenchSummary(stdout: string): { allPass: boolean; results: Array<{ id: string; tautNs: number; handNs: number; ratio: number; pass: boolean }> } | null {
  const idx = stdout.lastIndexOf("\n{");
  if (idx < 0) return null;
  try {
    return JSON.parse(stdout.slice(idx + 1).trim());
  } catch {
    return null;
  }
}

function checkLibcOnly(binPath: string): { ok: boolean; libs: string[] } {
  if (process.platform === "darwin") {
    const r = runCmd("otool", ["-L", binPath], REPO_ROOT, 15_000);
    if (r.status !== 0) return { ok: false, libs: [r.stderr.trim()] };
    const libs = r.stdout
      .split("\n")
      .slice(1)
      .map((l) => l.trim().split(" ")[0] ?? "")
      .filter((l) => l.length > 0);
    const bad = libs.filter((l) => !l.startsWith("/usr/lib/libSystem."));
    return { ok: bad.length === 0 && libs.length > 0, libs };
  }
  const r = runCmd("ldd", [binPath], REPO_ROOT, 15_000);
  if (r.status !== 0) return { ok: false, libs: [r.stderr.trim()] };
  const libs = r.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const bad = libs.filter((l) => !/(libc\.so|libm\.so|libpthread\.so|libdl\.so|librt\.so|ld-linux|linux-vdso)/.test(l));
  return { ok: bad.length === 0, libs };
}

function main(): void {
  const args = process.argv.slice(2);
  let jsonOut: string | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--json-out" && i + 1 < args.length) jsonOut = args[++i]!;
  }

  const startedAll = performance.now();
  const steps: StepResult[] = [];
  let releaseInfo: Record<string, unknown> = {};
  const benchResults: Record<string, unknown> = {};
  const bloodVersionProc = runCmd(BLOOD_BIN, ["--version"], REPO_ROOT, 10_000);
  const bloodVersion = (bloodVersionProc.stdout || bloodVersionProc.stderr).trim();
  const bunVersion = runCmd("bun", ["--version"], REPO_ROOT, 10_000).stdout.trim();
  const nodeVersion = runCmd("node", ["--version"], REPO_ROOT, 10_000).stdout.trim();

  try {
    // 1. Blood check + test + ASan + UBSan
    const bloodChecks: Array<[string, string[]]> = [
      ["blood check --all-errors", ["check", "--all-errors"]],
      ["blood test", ["test"]],
      ["blood test --asan", ["test", "--asan"]],
      ["blood test --ubsan", ["test", "--ubsan"]],
    ];
    for (const [label, bargs] of bloodChecks) {
      const r = runCmd(BLOOD_BIN, bargs, COMPILER_DIR, 180_000);
      const ok = r.signal === null && r.status === 0;
      const outLine = (r.stdout + "\n" + r.stderr)
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && (l.includes("passed") || l.startsWith("ok:") || l.includes("error:") || l.includes("FAIL")))
        .pop() ?? (ok ? "ok" : `exit=${r.status}`);
      steps.push({ name: label, ok, elapsedMs: r.elapsedMs, detail: outLine });
      console.log(`${ok ? "PASS" : "FAIL"}  ${label.padEnd(36)} ${Math.round(r.elapsedMs).toString().padStart(6)} ms  ${outLine}`);
    }

    // 2. Release build + size + libc-only linkage + peak RSS
    rmSync(OUT_BIN, { force: true });
    const buildArgs =
      process.platform === "darwin"
        ? ["-l", BLOOD_BIN, "build", "--release", "--opt", "3", "--lto", "thin", "taut_driver.main", "-o", OUT_BIN]
        : ["build", "--release", "--opt", "3", "--lto", "thin", "taut_driver.main", "-o", OUT_BIN];
    const buildCmd = process.platform === "darwin" ? "/usr/bin/time" : BLOOD_BIN;
    const br = runCmd(buildCmd, buildArgs, COMPILER_DIR, 180_000);
    const buildOk = br.signal === null && br.status === 0 && existsSync(OUT_BIN);
    let peakRssBytes: number | null = null;
    if (process.platform === "darwin") {
      const m = br.stderr.match(/(\d+)\s+maximum resident set size/);
      if (m) peakRssBytes = Number.parseInt(m[1]!, 10);
    }
    const binBytes = buildOk ? statSync(OUT_BIN).size : 0;
    const sizeOk = buildOk && binBytes <= MAX_BIN_BYTES;
    const link = buildOk ? checkLibcOnly(OUT_BIN) : { ok: false, libs: [] };
    releaseInfo = {
      buildOk,
      buildElapsedMs: Number(br.elapsedMs.toFixed(1)),
      binBytes,
      binMiB: Number((binBytes / (1024 * 1024)).toFixed(2)),
      maxBinBytes: MAX_BIN_BYTES,
      sizeOk,
      peakRssBytes,
      peakRssMiB: peakRssBytes !== null ? Number((peakRssBytes / (1024 * 1024)).toFixed(1)) : null,
      libcOnly: link.ok,
      libs: link.libs,
    };
    const buildDetail = buildOk
      ? `${(binBytes / (1024 * 1024)).toFixed(2)} MiB (<= 8 MiB), libc-only=${link.ok}${peakRssBytes ? `, peakRSS=${(peakRssBytes / (1024 * 1024)).toFixed(1)} MiB` : ""}`
      : `exit=${br.status}: ${(br.stderr || br.stdout).slice(0, 120)}`;
    steps.push({
      name: "release build (opt3+lto thin)",
      ok: buildOk && sizeOk && link.ok,
      elapsedMs: br.elapsedMs,
      detail: buildDetail,
    });
    console.log(`${buildOk && sizeOk && link.ok ? "PASS" : "FAIL"}  ${"release build (opt3+lto thin)".padEnd(36)} ${Math.round(br.elapsedMs).toString().padStart(6)} ms  ${buildDetail}`);

    if (!buildOk) {
      throw new Error("Release build failed; aborting remaining suites");
    }

    // 3. All 18 differential & fuzz suites on BOTH Bun and Node v26
    for (const rt of ["bun", "node"] as const) {
      const rtPrefix = rt === "bun" ? ["run"] : [];
      for (const s of DIFF_SUITES) {
        const scriptPath = resolve(THIS_DIR, s.file);
        const r = runCmd(rt, [...rtPrefix, scriptPath, OUT_BIN, ...(s.extraArgs ?? [])], REPO_ROOT, 180_000);
        let ok = r.signal === null && r.status === 0;
        let detail = summarizeSuiteJson(r.stdout);
        if (ok && s.extraCheck) {
          const cerr = s.extraCheck(r.stdout);
          if (cerr !== null) {
            ok = false;
            detail = cerr;
          }
        }
        if (!ok && r.stderr.trim().length > 0 && detail.length === 0) {
          detail = r.stderr.trim().slice(0, 80);
        }
        const label = `${rt}: ${s.id}`;
        steps.push({ name: label, ok, elapsedMs: r.elapsedMs, detail });
        console.log(`${ok ? "PASS" : "FAIL"}  ${label.padEnd(36)} ${Math.round(r.elapsedMs).toString().padStart(6)} ms  ${detail}`);
      }
    }

    // 3b. Additional unseen fuzz_typecheck seeds (Opus recommendation: 48,000 total checked mutants across 3 seeds)
    const extraFuzzSeeds: Array<readonly ["bun" | "node", string, string]> = [
      ["bun", "fuzz_typecheck_860001", "860001"],
      ["node", "fuzz_typecheck_5550123", "5550123"],
    ];
    for (const [rt, id, seed] of extraFuzzSeeds) {
      const rtPrefix = rt === "bun" ? ["run"] : [];
      const r = runCmd(rt, [...rtPrefix, resolve(THIS_DIR, "fuzz_typecheck.ts"), OUT_BIN, "--mutants", "12000", "--seed", seed], REPO_ROOT, 180_000);
      const ok = r.signal === null && r.status === 0;
      let detail = summarizeSuiteJson(r.stdout);
      if (!ok && r.stderr.trim().length > 0 && detail.length === 0) {
        detail = r.stderr.trim().slice(0, 80);
      }
      const label = `${rt}: ${id}`;
      steps.push({ name: label, ok, elapsedMs: r.elapsedMs, detail });
      console.log(`${ok ? "PASS" : "FAIL"}  ${label.padEnd(36)} ${Math.round(r.elapsedMs).toString().padStart(6)} ms  ${detail}`);
    }

    // 4. Dual-engine V8/JSC Benchmark Gate (12/12 <= 2.00x)
    for (const rt of ["bun", "node"] as const) {
      const rtPrefix = rt === "bun" ? ["run"] : [];
      const r = runCmd(rt, [...rtPrefix, resolve(THIS_DIR, "bench_js_v1.ts"), OUT_BIN], REPO_ROOT, 240_000);
      const parsed = extractBenchSummary(r.stdout);
      const ok = r.signal === null && r.status === 0 && (parsed?.allPass ?? false);
      const detail = parsed
        ? parsed.results.map((x) => `${x.id.replace("-facade", "(f)").replace("-internal", "(i)")}:${x.ratio.toFixed(2)}x`).join(" ")
        : `exit=${r.status}`;
      benchResults[rt] = parsed;
      const label = `${rt}: bench_js_v1`;
      steps.push({ name: label, ok, elapsedMs: r.elapsedMs, detail });
      console.log(`${ok ? "PASS" : "FAIL"}  ${label.padEnd(36)} ${Math.round(r.elapsedMs).toString().padStart(6)} ms  ${detail}`);
    }
  } finally {
    rmSync(OUT_BIN, { force: true });
  }

  const totalElapsedMs = performance.now() - startedAll;
  const passed = steps.filter((s) => s.ok).length;
  const failed = steps.length - passed;
  const report = {
    status: failed === 0 ? "PASS" : "FAIL",
    bloodVersion,
    bunVersion,
    nodeVersion,
    platform: `${process.platform}/${process.arch}`,
    totalSteps: steps.length,
    passed,
    failed,
    totalElapsedMs: Number(totalElapsedMs.toFixed(1)),
    release: releaseInfo,
    benchmarks: benchResults,
    steps,
  };

  if (jsonOut) {
    writeFileSync(jsonOut, JSON.stringify(report, null, 2), "utf8");
  }

  console.log(`\n=== Phase 1 Exit Gate Summary: ${report.status} (${passed}/${steps.length} steps, ${(totalElapsedMs / 1000).toFixed(1)} s) ===`);
  if (failed > 0) process.exit(1);
}

main();
