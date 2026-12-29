/**
 * Taut RFC-0002 Master Unified Exit-Gate Runner (`run_rfc2_gate.ts`)
 *
 * Verifies the complete RFC-0002 delivery AND full Gates 0–5 + Phases 1–6F regression matrix
 * against a single built `--release --opt 3 --lto thin` compiler binary on BOTH Bun (JSC) and Node (V8):
 *
 *   1. Blood workspace checks & sanitizers (`BLOOD_BIN`, `~/.blood/bin/blood`, or `PATH`):
 *        - `blood check --all-errors`, `blood test`, `blood test --asan`, `blood test --ubsan`
 *   2. Sidecar manifest integrity (`105` files, `25` runtime_units, pinned SHA-256) on BOTH Bun & Node
 *      + `_taut_dom.mjs <= 4,096 B` gz9 cap & full `std/runtime/*.mjs` size inventory
 *   3. Strictly libc-only release builds (`otool -L` / `ldd`):
 *        - `--release --opt 3 --lto thin` (`<= 12.00 MiB` cap) — single binary used by all suites
 *        - `--release --opt s --lto thin` (`<= 12.00 MiB`, measured)
 *        - `--release --opt z --lto thin` (`<= 8.00 MiB` compact cap)
 *   4. Canonical `tautc fmt --check`:
 *        - ALL `std/` `.tt` files (`std/Core` & `std/Std`)
 *        - ALL `packages/` `.tt` files
 *        - ALL `examples/workshop-otel/` `.tt` files
 *   5. All 21 zero-dep Tier-2 `packages/*` + `examples/workshop-otel`:
 *        - Zero `package.json` / `node_modules` across all 21 packages
 *        - `tautc check` across all 19 `packages/*` with `taut.toml` + `examples/workshop-otel` (`0` diagnostics)
 *        - Pure-JS zero-dep verification for the 2 JS-only tool packages (`taut-devtools`, `taut-import-openapi`)
 *        - `tautc verify --ci --no-cache --json` across all L3 packages, `examples/workshop-otel`,
 *          and RFC-0002 L3 `std/Std/` modules (100% bare Z3 `Proved`, `0` unproven, `0` `ProvedModulo`)
 *   6. ALL `compiler/tests/diff_rfc2_*.ts` suites (dynamically discovered, sorted) on BOTH Bun & Node
 *   7. FULL Gate 5 regression matrix (Gates 5, 4 `--strict-gate4`, 3 `--strict-gate3`, 2 + Checkout + Workshop,
 *      Gate 1, Gate 0, Phases 6B–6F, 6A/6.0, 5B, 4, 3B, 3A, 2, 1) on BOTH Bun & Node
 *   8. Final `zombieZ3 == 0` AND `orphanChromium == 0` process hygiene checks
 *   9. Clean Markdown summary table + structured JSON output (`--json-out <path>`)
 *
 * Usage:
 *   bun run compiler/tests/run_rfc2_gate.ts [--json-out <path>] [--markdown-out <path>]
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const STD_DIR = resolve(REPO_ROOT, "std");
const PACKAGES_DIR = resolve(REPO_ROOT, "packages");
const WORKSHOP_OTEL_DIR = resolve(REPO_ROOT, "examples/workshop-otel");

const MAX_OPT3_BYTES = 12 * 1024 * 1024; // 12.00 MiB libc-only cap at --opt 3
const MAX_OPTZ_BYTES = 8 * 1024 * 1024;  // 8.00 MiB compact libc-only cap at --opt z
const MAX_DOM_RT_GZ9 = 4096;             // 4.00 KiB gzip-9 cap for std/runtime/_taut_dom.mjs
const EXPECTED_MANIFEST_FILES = 105;
const EXPECTED_RUNTIME_UNITS = 25;
const EXPECTED_PACKAGES_TOTAL = 21;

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

function parseFlag(flag: string): string | null {
  const i = process.argv.indexOf(flag);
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

interface BloodTestCounts {
  passed: number;
  failed: number;
  skipped: number;
  elapsedMs: number;
}

interface ManifestSummary {
  status: string;
  files: number;
  runtime_units: number;
  manifest_sha256: string;
}

interface VerifyJson {
  allProved: boolean;
  modules: Array<{
    module: string;
    level: string;
    allProved: boolean;
    functions: Array<{
      fnName: string;
      status: string;
      vcs: Array<{ id: string; passed: boolean }>;
    }>;
  }>;
}

interface L3VerifyRecord {
  target: string;
  category: "package" | "example" | "std";
  modules: string[];
  fns: number;
  vcs: number;
  provedModulo: number;
  unproven: number;
  allProved: boolean;
  elapsedMs: number;
}

interface PackageCheckRecord {
  name: string;
  hasTautToml: boolean;
  ttFiles: number;
  mjsFiles: number;
  l3Files: number;
  zeroDeps: boolean;
  checkOk: boolean;
  elapsedMs: number;
}

interface DualSuiteRecord {
  file: string;
  phase: string;
  bunOk: boolean;
  bunMs: number;
  bunDetail: string;
  bunChecks: number | null;
  nodeOk: boolean;
  nodeMs: number;
  nodeDetail: string;
  nodeChecks: number | null;
}

function captureVersion(cmd: string, args: string[]): string {
  const r = spawnSync(cmd, args, { encoding: "utf8", env: CHILD_ENV });
  return (r.stdout || r.stderr || "").trim().split("\n")[0] ?? "unknown";
}

function parseBloodTestCounts(stdout: string, stderr: string, elapsedMs: number): BloodTestCounts {
  const combined = `${stdout}\n${stderr}`;
  const kv = combined.match(/passed=(\d+)\s+failed=(\d+)(?:\s+skipped=(\d+))?/i);
  if (kv) {
    return {
      passed: Number.parseInt(kv[1], 10),
      failed: Number.parseInt(kv[2], 10),
      skipped: kv[3] ? Number.parseInt(kv[3], 10) : 0,
      elapsedMs: Number(elapsedMs.toFixed(1)),
    };
  }
  const m = combined.match(/(\d+)\s+passed[,;\s]+(\d+)\s+failed(?:[,;\s]+(\d+)\s+skipped)?/i);
  if (m) {
    return {
      passed: Number.parseInt(m[1], 10),
      failed: Number.parseInt(m[2], 10),
      skipped: m[3] ? Number.parseInt(m[3], 10) : 0,
      elapsedMs: Number(elapsedMs.toFixed(1)),
    };
  }
  return { passed: 0, failed: 0, skipped: 0, elapsedMs: Number(elapsedMs.toFixed(1)) };
}

function parseTrailingJson(stdout: string): unknown | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // fall through
    }
  }
  const startIdx = trimmed.lastIndexOf("\n{");
  if (startIdx >= 0) {
    try {
      return JSON.parse(trimmed.slice(startIdx + 1));
    } catch {
      // fall through
    }
  }
  return null;
}

function extractCheckCount(stdout: string): number | null {
  const obj = parseTrailingJson(stdout) as Record<string, unknown> | null;
  if (obj && typeof obj === "object") {
    for (const k of ["passed", "checks", "totalCases", "totalTests", "tests"]) {
      if (typeof obj[k] === "number") return obj[k] as number;
    }
  }
  const lines = stdout.trim().split("\n").reverse();
  for (const line of lines.slice(0, 8)) {
    let m = line.match(/(\d+)\s*\/\s*(\d+)\s+(?:checks?|PASS|passed|suites?|tests?)/i);
    if (m) return Number.parseInt(m[1], 10);
    m = line.match(/passed\s*=\s*(\d+)/i);
    if (m) return Number.parseInt(m[1], 10);
    m = line.match(/(\d+)\s+passed,\s*\d+\s+failed/i);
    if (m) return Number.parseInt(m[1], 10);
    m = line.match(/(\d+)\s+(?:checks|assertions|cases|tests)\b/i);
    if (m) return Number.parseInt(m[1], 10);
  }
  return null;
}

function extractPassDetail(stdout: string): string {
  const trimmed = stdout.trim();
  if (!trimmed) return "PASS";
  const obj = parseTrailingJson(trimmed) as Record<string, unknown> | null;
  if (obj && typeof obj === "object") {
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
      "files",
      "runtime_units",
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
  }
  const lines = trimmed.split("\n");
  return (lines[lines.length - 1] ?? "PASS").trim();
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
    : `exit=${r.status}${r.signal ? ` sig=${r.signal}` : ""}: ${(r.stderr || r.stdout).trim().split("\n").slice(-3).join(" | ").slice(0, 260)}`;
  const res: StepResult = { phase, name, ok, elapsedMs, detail };
  console.log(
    `${ok ? "PASS" : "FAIL"}  [${phase.padEnd(7)}] ${name.padEnd(56)} ${Math.round(elapsedMs).toString().padStart(6)} ms  ${detail}`,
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

function walkFilesByExt(baseDir: string, relPrefix: string, ext: string, out: string[]): void {
  const dir = relPrefix ? join(baseDir, relPrefix) : baseDir;
  if (!existsSync(dir)) return;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const ent of entries) {
    if (ent.name === ".blood" || ent.name === ".taut-cache" || ent.name === "node_modules") continue;
    const rel = relPrefix ? join(relPrefix, ent.name) : ent.name;
    if (ent.isDirectory()) {
      walkFilesByExt(baseDir, rel, ext, out);
    } else if (ent.isFile() && ent.name.endsWith(ext)) {
      out.push(rel);
    }
  }
}

function hasForbiddenNodeDepFiles(dir: string): string[] {
  const found: string[] = [];
  function walk(cur: string, rel: string) {
    if (!existsSync(cur)) return;
    for (const ent of readdirSync(cur, { withFileTypes: true })) {
      const nextRel = rel ? join(rel, ent.name) : ent.name;
      if (ent.name === "package.json" || ent.name === "node_modules") {
        found.push(nextRel);
        continue;
      }
      if (ent.isDirectory() && ent.name !== ".taut-cache" && ent.name !== ".blood") {
        walk(join(cur, ent.name), nextRel);
      }
    }
  }
  walk(dir, "");
  return found;
}

function collectStdTtFiles(): string[] {
  const out: string[] = [];
  for (const sub of ["Core", "Std"]) {
    walkFilesByExt(STD_DIR, sub, ".tt", out);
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

function measureAllRuntimes(): Record<string, { raw: number; gz9: number; cliGz9: number }> {
  const out: Record<string, { raw: number; gz9: number; cliGz9: number }> = {};
  const rtDir = join(STD_DIR, "runtime");
  if (!existsSync(rtDir)) return out;
  const files = readdirSync(rtDir)
    .filter((f) => f.endsWith(".mjs"))
    .sort();
  for (const fn of files) {
    const p = join(rtDir, fn);
    const buf = readFileSync(p);
    const cli = spawnSync("gzip", ["-9", "-c", p]);
    out[fn] = {
      raw: buf.byteLength,
      gz9: gzipSync(buf, { level: 9 }).byteLength,
      cliGz9: cli.status === 0 ? cli.stdout.byteLength : -1,
    };
  }
  return out;
}

function runFmtGroup(
  phase: string,
  label: string,
  binPath: string,
  baseDir: string,
  relFiles: string[],
): StepResult {
  const t0 = performance.now();
  const failedFiles: string[] = [];
  for (const rel of relFiles) {
    const abs = join(baseDir, rel);
    const r = spawnSync(binPath, ["fmt", "--check", abs], {
      cwd: REPO_ROOT,
      env: CHILD_ENV,
      encoding: "utf8",
      timeout: 60_000,
    });
    if (r.status !== 0 || r.signal !== null) {
      failedFiles.push(`${rel} (exit=${r.status})`);
    }
  }
  const elapsedMs = performance.now() - t0;
  const ok = relFiles.length > 0 && failedFiles.length === 0;
  const step: StepResult = {
    phase,
    name: label,
    ok,
    elapsedMs,
    detail: ok
      ? `${relFiles.length}/${relFiles.length} .tt files formatted cleanly`
      : `count=${relFiles.length} failed (${failedFiles.length}): ${failedFiles.slice(0, 6).join(", ")}`,
  };
  console.log(
    `${step.ok ? "PASS" : "FAIL"}  [${step.phase.padEnd(7)}] ${step.name.padEnd(56)} ${Math.round(elapsedMs).toString().padStart(6)} ms  ${step.detail}`,
  );
  return step;
}

function summarizeVerifyReport(
  rep: VerifyJson,
  onlyModules?: Set<string>,
): { modules: string[]; fns: number; vcs: number; provedModulo: number; unproven: number } {
  const modules: string[] = [];
  let fns = 0;
  let vcs = 0;
  let provedModulo = 0;
  let unproven = 0;
  for (const m of rep.modules) {
    if (onlyModules && !onlyModules.has(m.module)) continue;
    modules.push(m.module);
    for (const f of m.functions) {
      fns++;
      vcs += f.vcs.length;
      if (f.status === "ProvedModulo") provedModulo++;
      if (f.status !== "Proved") unproven++;
      for (const v of f.vcs) {
        if (!v.passed) unproven++;
      }
    }
  }
  return { modules, fns, vcs, provedModulo, unproven };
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
  const rDiff = spawnSync(
    binPath,
    ["audit", "--diff", checkoutDir, "--separated", "--filmstrip", checkoutDir],
    {
      cwd: REPO_ROOT,
      env: CHILD_ENV,
      encoding: "utf8",
      timeout: 60_000,
    },
  );
  const elapsedMs = performance.now() - t0;

  const errs: string[] = [];
  if (rIx.status !== 0) errs.push(`--interactions exit=${rIx.status}`);
  if (rFs.status !== 0) errs.push(`--filmstrip exit=${rFs.status}`);
  if (rDiff.status !== 0) errs.push(`--diff --separated --filmstrip exit=${rDiff.status}`);

  const ix = rIx.stdout ?? "";
  for (const tok of [
    "PayPressed",
    "CheckStatus",
    "Checkout.Payment.on_ui",
    "[L3 Proved]",
    "Cmd.Submit",
    "Cmd.LookUp",
  ]) {
    if (!ix.includes(tok)) errs.push(`--interactions missing '${tok}'`);
  }
  const fsOut = rFs.stdout ?? "";
  for (const tok of [
    "[Ready]",
    "[Sending]",
    "[Uncertain]",
    "[Paid]",
    "[Declined]",
    "PayPressed",
    "CheckStatus",
  ]) {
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
    `${step.ok ? "PASS" : "FAIL"}  [${step.phase.padEnd(7)}] ${step.name.padEnd(56)} ${Math.round(elapsedMs).toString().padStart(6)} ms  ${step.detail}`,
  );
  return step;
}

function extractLinkerMetrics(stdout: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.includes("[§1]") && trimmed.includes("Pure L3")) out.pureL3 = trimmed;
    if (trimmed.includes("[§2]") && (trimmed.includes("gz9") || trimmed.includes("_taut_rt."))) {
      out.linkedSummary = trimmed;
    }
    if (trimmed.includes("cold import") || trimmed.includes("individual") || trimmed.includes("_taut_rt.")) {
      if (!out.perfLine && (trimmed.includes("gz9") || trimmed.includes("ms"))) {
        out.perfLine = trimmed;
      }
    }
  }
  return out;
}

function buildMarkdownSummary(report: {
  status: string;
  gitSha: string;
  bloodVersion: string;
  bunVersion: string;
  nodeVersion: string;
  totalSteps: number;
  passed: number;
  failed: number;
  totalElapsedMs: number;
  releases: Record<string, ReleaseMeasurement>;
  bloodTests: Record<string, BloodTestCounts>;
  manifest: ManifestSummary | null;
  fmtCounts: { std: number; packages: number; workshopOtel: number };
  packageChecks: PackageCheckRecord[];
  l3Verifications: L3VerifyRecord[];
  rfc2Suites: DualSuiteRecord[];
  gate5Suites: DualSuiteRecord[];
  zombieZ3: number;
  orphanChromium: number;
}): string {
  const lines: string[] = [];
  lines.push(`# RFC-0002 Master Exit-Gate Summary (${report.status})`);
  lines.push("");
  lines.push(
    `- **Commit:** \`${report.gitSha}\` | **Blood:** \`${report.bloodVersion}\` | **Bun:** \`${report.bunVersion}\` | **Node:** \`${report.nodeVersion}\``,
  );
  lines.push(
    `- **Result:** **${report.status}** (\`${report.passed}/${report.totalSteps}\` steps, \`${(report.totalElapsedMs / 1000).toFixed(1)} s\`, \`zombieZ3=${report.zombieZ3}\`, \`orphanChromium=${report.orphanChromium}\`)`,
  );
  if (report.manifest) {
    lines.push(
      `- **Stdlib Manifest:** \`${report.manifest.files}\` files, \`${report.manifest.runtime_units}\` \`runtime_units\`, \`sha256=${report.manifest.manifest_sha256}\``,
    );
  }
  lines.push("");
  lines.push("## Release Binaries (Strictly Libc-Only)");
  lines.push("| Flag | Size (B) | Size (MiB) | Cap | Libc-Only | Build Time |");
  lines.push("|---|---:|---:|---:|:---:|---:|");
  for (const key of ["opt_3", "opt_s", "opt_z"]) {
    const r = report.releases[key];
    if (!r) continue;
    const cap = r.capBytes ? `${(r.capBytes / 1048576).toFixed(2)} MiB` : "Measured";
    lines.push(
      `| \`--opt ${r.opt} --lto thin\` | \`${r.bytes.toLocaleString("en-US")}\` | **${r.mib} MiB** | ${cap} | ${r.libcOnly ? "YES" : "NO"} | ${Math.round(r.elapsedMs)} ms |`,
    );
  }
  lines.push("");
  lines.push("## Blood Workspace & Sanitizers");
  lines.push("| Suite | Passed | Failed | Skipped | Time |");
  lines.push("|---|---:|---:|---:|---:|");
  for (const [k, v] of Object.entries(report.bloodTests)) {
    lines.push(`| \`${k}\` | ${v.passed} | ${v.failed} | ${v.skipped} | ${Math.round(v.elapsedMs)} ms |`);
  }
  lines.push("");
  const totalL3Mods = report.l3Verifications.reduce((a, r) => a + r.modules.length, 0);
  const totalL3Fns = report.l3Verifications.reduce((a, r) => a + r.fns, 0);
  const totalL3Vcs = report.l3Verifications.reduce((a, r) => a + r.vcs, 0);
  const totalL3Unp = report.l3Verifications.reduce((a, r) => a + r.unproven + r.provedModulo, 0);
  lines.push(
    `## L3 Z3 Verification Totals (${totalL3Mods} modules, ${totalL3Fns} fns, ${totalL3Vcs} bare-Proved VCs, ${totalL3Unp} unproven/ProvedModulo)`,
  );
  lines.push("| Category | Target | Modules | Functions | Bare-Proved VCs | Unproven / Modulo |");
  lines.push("|---|---|---:|---:|---:|---:|");
  for (const v of report.l3Verifications) {
    lines.push(
      `| ${v.category} | \`${v.target}\` | ${v.modules.length} | ${v.fns} | ${v.vcs} | ${v.unproven} / ${v.provedModulo} |`,
    );
  }
  lines.push("");
  lines.push(`## RFC-0002 Dual-Engine Suites (${report.rfc2Suites.length} suites × 2 engines)`);
  lines.push("| Suite | Bun | Node | Checks (Bun / Node) |");
  lines.push("|---|---:|---:|---|");
  for (const s of report.rfc2Suites) {
    const b = `${s.bunOk ? "PASS" : "FAIL"} (${Math.round(s.bunMs)} ms)`;
    const n = `${s.nodeOk ? "PASS" : "FAIL"} (${Math.round(s.nodeMs)} ms)`;
    const c = `${s.bunChecks ?? "-"} / ${s.nodeChecks ?? "-"}`;
    lines.push(`| \`${s.file}\` | ${b} | ${n} | ${c} |`);
  }
  lines.push("");
  lines.push(`## Gate 5 Regression Matrix (${report.gate5Suites.length} suites × 2 engines)`);
  lines.push("| Phase | Suite | Bun | Node | Checks (Bun / Node) |");
  lines.push("|---|---|---:|---:|---|");
  for (const s of report.gate5Suites) {
    const b = `${s.bunOk ? "PASS" : "FAIL"} (${Math.round(s.bunMs)} ms)`;
    const n = `${s.nodeOk ? "PASS" : "FAIL"} (${Math.round(s.nodeMs)} ms)`;
    const c = `${s.bunChecks ?? "-"} / ${s.nodeChecks ?? "-"}`;
    lines.push(`| ${s.phase} | \`${s.file}\` | ${b} | ${n} | ${c} |`);
  }
  lines.push("");
  return lines.join("\n");
}

function main(): void {
  const jsonOut = parseFlag("--json-out");
  const mdOut = parseFlag("--markdown-out");
  const tAll = performance.now();

  const steps: StepResult[] = [];
  const releases: Record<string, ReleaseMeasurement> = {};
  const bloodTests: Record<string, BloodTestCounts> = {};
  const packageChecks: PackageCheckRecord[] = [];
  const l3Verifications: L3VerifyRecord[] = [];
  const rfc2Suites: DualSuiteRecord[] = [];
  const gate5Suites: DualSuiteRecord[] = [];
  const linkerMetrics: Record<string, Record<string, string>> = {};
  const gate5Results: Record<string, unknown> = {};
  const gate4BenchResults: Record<string, unknown> = {};
  const gate4FuzzResults: Record<string, unknown> = {};
  const gate3BenchResults: Record<string, unknown> = {};
  const e2eBudgets: Record<string, unknown> = {};
  let manifestInfo: ManifestSummary | null = null;
  const fmtCounts = { std: 0, packages: 0, workshopOtel: 0 };

  const gitSha = captureVersion("git", ["rev-parse", "HEAD"]);
  const bloodVersion = captureVersion(BLOOD_BIN, ["--version"]);
  const bunVersion = captureVersion("bun", ["--version"]);
  const nodeVersion = captureVersion("node", ["--version"]);
  const runtimes = measureAllRuntimes();

  console.log(
    `=== Taut RFC-0002 Master Unified Exit Gate ===\n` +
      `Commit: ${gitSha}\n` +
      `Blood : ${bloodVersion} (${BLOOD_BIN})\n` +
      `Bun   : ${bunVersion} | Node: ${nodeVersion}\n`,
  );

  const stamp = `${process.pid}_${Date.now()}`;
  const outBinOpt3 = `/tmp/tautc_rfc2_opt3_${stamp}`;
  const outBinOptS = `/tmp/tautc_rfc2_opts_${stamp}`;
  const outBinOptZ = `/tmp/tautc_rfc2_optz_${stamp}`;

  let zombies = 0;
  let orphanChr = 0;

  try {
    // =========================================================================
    // 1. Blood workspace checks & sanitizers
    // =========================================================================
    steps.push(runStep("BLOOD", "blood check --all-errors", BLOOD_BIN, ["check", "--all-errors"], COMPILER_DIR).res);
    {
      const r = runStep("BLOOD", "blood test", BLOOD_BIN, ["test"], COMPILER_DIR);
      steps.push(r.res);
      bloodTests["blood test"] = parseBloodTestCounts(r.stdout, r.stderr, r.res.elapsedMs);
    }
    {
      const r = runStep("BLOOD", "blood test --asan", BLOOD_BIN, ["test", "--asan"], COMPILER_DIR);
      steps.push(r.res);
      bloodTests["blood test --asan"] = parseBloodTestCounts(r.stdout, r.stderr, r.res.elapsedMs);
    }
    {
      const r = runStep("BLOOD", "blood test --ubsan", BLOOD_BIN, ["test", "--ubsan"], COMPILER_DIR);
      steps.push(r.res);
      bloodTests["blood test --ubsan"] = parseBloodTestCounts(r.stdout, r.stderr, r.res.elapsedMs);
    }

    // =========================================================================
    // 2. Sidecar manifest integrity (105 files, 25 runtime_units, pinned SHA-256)
    //    on BOTH Bun & Node + Gate 3/4/5 `_taut_dom.mjs <= 4,096 B` gz9 cap
    // =========================================================================
    const manifestScript = resolve(STD_DIR, "build_manifest.ts");
    let bunManifest: ManifestSummary | null = null;
    let nodeManifest: ManifestSummary | null = null;
    {
      const rb = runStep("SIDECAR", "bun: std/build_manifest.ts --check", "bun", ["run", manifestScript, "--check"], REPO_ROOT, 120_000);
      const parsed = parseTrailingJson(rb.stdout) as ManifestSummary | null;
      const valid =
        rb.res.ok &&
        !!parsed &&
        parsed.status === "OK" &&
        parsed.files === EXPECTED_MANIFEST_FILES &&
        parsed.runtime_units === EXPECTED_RUNTIME_UNITS &&
        typeof parsed.manifest_sha256 === "string" &&
        /^[0-9a-f]{64}$/.test(parsed.manifest_sha256);
      if (!valid && rb.res.ok) {
        rb.res.ok = false;
        rb.res.detail = `manifest mismatch: ${rb.stdout.trim()}`;
      }
      bunManifest = parsed;
      manifestInfo = parsed;
      steps.push(rb.res);
    }
    {
      const rn = runStep("SIDECAR", "node: std/build_manifest.ts --check", "node", [manifestScript, "--check"], REPO_ROOT, 120_000);
      const parsed = parseTrailingJson(rn.stdout) as ManifestSummary | null;
      const valid =
        rn.res.ok &&
        !!parsed &&
        parsed.status === "OK" &&
        parsed.files === EXPECTED_MANIFEST_FILES &&
        parsed.runtime_units === EXPECTED_RUNTIME_UNITS &&
        !!bunManifest &&
        parsed.manifest_sha256 === bunManifest.manifest_sha256;
      if (!valid && rn.res.ok) {
        rn.res.ok = false;
        rn.res.detail = `manifest mismatch vs bun: ${rn.stdout.trim()}`;
      }
      nodeManifest = parsed;
      steps.push(rn.res);
    }
    void nodeManifest;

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
        `${step.ok ? "PASS" : "FAIL"}  [${step.phase.padEnd(7)}] ${step.name.padEnd(56)}      0 ms  ${step.detail}`,
      );
      steps.push(step);
    }

    // =========================================================================
    // 3. Strictly libc-only release builds: --opt 3 (<=12 MiB), --opt s, --opt z (<=8 MiB)
    // =========================================================================
    const releaseSpecs: Array<[string, string, string, number | null]> = [
      ["release --opt 3 --lto thin (<= 12.00 MiB libc-only)", "3", outBinOpt3, MAX_OPT3_BYTES],
      ["release --opt s --lto thin (measured, libc-only)", "s", outBinOptS, MAX_OPT3_BYTES],
      ["release --opt z --lto thin (<= 8.00 MiB libc-only)", "z", outBinOptZ, MAX_OPTZ_BYTES],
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
        `${ok ? "PASS" : "FAIL"}  [${step.phase.padEnd(7)}] ${step.name.padEnd(56)} ${Math.round(bMs).toString().padStart(6)} ms  ${step.detail}`,
      );
      steps.push(step);
    }

    // =========================================================================
    // 4. `tautc fmt --check` across ALL `std/`, ALL `packages/`, and `examples/workshop-otel`
    // =========================================================================
    {
      const stdFiles = collectStdTtFiles();
      fmtCounts.std = stdFiles.length;
      steps.push(runFmtGroup("FMT", `tautc fmt --check std/**/*.tt (${stdFiles.length} files)`, outBinOpt3, STD_DIR, stdFiles));
    }
    {
      const pkgFiles: string[] = [];
      walkFilesByExt(PACKAGES_DIR, "", ".tt", pkgFiles);
      pkgFiles.sort();
      fmtCounts.packages = pkgFiles.length;
      steps.push(runFmtGroup("FMT", `tautc fmt --check packages/**/*.tt (${pkgFiles.length} files)`, outBinOpt3, PACKAGES_DIR, pkgFiles));
    }
    {
      const wOtelFiles: string[] = [];
      walkFilesByExt(WORKSHOP_OTEL_DIR, "", ".tt", wOtelFiles);
      wOtelFiles.sort();
      fmtCounts.workshopOtel = wOtelFiles.length;
      steps.push(
        runFmtGroup(
          "FMT",
          `tautc fmt --check examples/workshop-otel (${wOtelFiles.length} files)`,
          outBinOpt3,
          WORKSHOP_OTEL_DIR,
          wOtelFiles,
        ),
      );
    }

    // =========================================================================
    // 5. All 21 zero-dep `packages/*` (`tautc check` + zero-dep audit) & `examples/workshop-otel`
    //    + L3 Z3 bare-Proved VC totals across packages, workshop-otel, and RFC-0002 L3 stdlib
    // =========================================================================
    {
      const pkgDirs = readdirSync(PACKAGES_DIR, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();

      const tPkg = performance.now();
      const pkgErrs: string[] = [];
      if (pkgDirs.length !== EXPECTED_PACKAGES_TOTAL) {
        pkgErrs.push(`expected ${EXPECTED_PACKAGES_TOTAL} packages, found ${pkgDirs.length}`);
      }
      let checkedTomlCount = 0;
      let jsOnlyCount = 0;

      for (const name of pkgDirs) {
        const dir = join(PACKAGES_DIR, name);
        const hasTautToml = existsSync(join(dir, "taut.toml"));
        const ttFiles: string[] = [];
        const mjsFiles: string[] = [];
        walkFilesByExt(dir, "", ".tt", ttFiles);
        walkFilesByExt(dir, "", ".mjs", mjsFiles);
        const l3Files = ttFiles.filter((rel) => /^level L3\b/m.test(readFileSync(join(dir, rel), "utf8")));
        const forbidden = hasForbiddenNodeDepFiles(dir);
        const zeroDeps = forbidden.length === 0;
        if (!zeroDeps) pkgErrs.push(`${name}: forbidden npm dep files ${forbidden.join(",")}`);

        const tOne = performance.now();
        let checkOk = true;
        if (hasTautToml) {
          checkedTomlCount++;
          const r = spawnSync(outBinOpt3, ["check", dir], {
            cwd: REPO_ROOT,
            env: CHILD_ENV,
            encoding: "utf8",
            timeout: 120_000,
          });
          checkOk = r.status === 0 && r.signal === null;
          if (!checkOk) {
            pkgErrs.push(`${name}: tautc check exit=${r.status} ${(r.stderr || r.stdout).trim().slice(0, 120)}`);
          }
        } else {
          jsOnlyCount++;
          if (ttFiles.length > 0 || mjsFiles.length === 0) {
            checkOk = false;
            pkgErrs.push(`${name}: missing taut.toml (tt=${ttFiles.length}, mjs=${mjsFiles.length})`);
          }
        }
        packageChecks.push({
          name,
          hasTautToml,
          ttFiles: ttFiles.length,
          mjsFiles: mjsFiles.length,
          l3Files: l3Files.length,
          zeroDeps,
          checkOk,
          elapsedMs: Number((performance.now() - tOne).toFixed(1)),
        });
      }

      const pkgElapsed = performance.now() - tPkg;
      const pkgStep: StepResult = {
        phase: "PKG-CHK",
        name: `tautc check across ALL 21 packages/* (0 npm deps)`,
        ok: pkgErrs.length === 0,
        elapsedMs: pkgElapsed,
        detail:
          pkgErrs.length === 0
            ? `${pkgDirs.length}/21 packages verified (${checkedTomlCount} taut.toml checked with 0 diagnostics, ${jsOnlyCount} zero-dep JS tool pkgs, 0 npm deps)`
            : pkgErrs.join("; ").slice(0, 260),
      };
      console.log(
        `${pkgStep.ok ? "PASS" : "FAIL"}  [${pkgStep.phase.padEnd(7)}] ${pkgStep.name.padEnd(56)} ${Math.round(pkgElapsed).toString().padStart(6)} ms  ${pkgStep.detail}`,
      );
      steps.push(pkgStep);

      // `tautc check examples/workshop-otel`
      steps.push(
        runStep(
          "PKG-CHK",
          "tautc check examples/workshop-otel",
          outBinOpt3,
          ["check", WORKSHOP_OTEL_DIR],
          REPO_ROOT,
          120_000,
        ).res,
      );

      // Measure L3 Z3 bare-Proved VC totals across every L3 package, workshop-otel, and RFC-0002 L3 stdlib
      const tL3 = performance.now();
      const l3Errs: string[] = [];

      for (const pkg of packageChecks) {
        if (!pkg.hasTautToml || pkg.l3Files === 0) continue;
        const dir = join(PACKAGES_DIR, pkg.name);
        const ttFiles: string[] = [];
        walkFilesByExt(dir, "", ".tt", ttFiles);
        const localL3Mods = new Set<string>();
        const localL3Paths: string[] = [];
        for (const rel of ttFiles) {
          const abs = join(dir, rel);
          const src = readFileSync(abs, "utf8");
          if (/^level L3\b/m.test(src)) {
            localL3Paths.push(abs);
            const m = src.match(/^module\s+([A-Za-z0-9_.]+)/m);
            if (m) localL3Mods.add(m[1]);
          }
        }

        const tOne = performance.now();
        // Pure-L3 packages or intra-dependent multi-L3 mixed packages (e.g. taut-cron): verify dir,
        // checking all local L3 modules are 100% bare Proved.
        // Single-L3 or independent-L3 mixed packages (e.g. taut-ai, taut-regex, taut-os, taut-cli, taut-intl, taut-sql-pg):
        // verify each L3 .tt file individually (one path per `tautc verify` CLI invocation).
        if (pkg.l3Files === pkg.ttFiles || pkg.name === "taut-cron") {
          const vr = spawnSync(outBinOpt3, ["verify", "--ci", "--no-cache", "--json", dir], {
            cwd: REPO_ROOT,
            env: CHILD_ENV,
            encoding: "utf8",
            timeout: 180_000,
            maxBuffer: 64 * 1024 * 1024,
          });
          const oneMs = performance.now() - tOne;
          const rep = parseTrailingJson(vr.stdout) as VerifyJson | null;
          if (!rep || !Array.isArray(rep.modules)) {
            l3Errs.push(`${pkg.name}: verify --ci exit=${vr.status} invalid JSON`);
            continue;
          }
          const sum = summarizeVerifyReport(rep, localL3Mods.size > 0 ? localL3Mods : undefined);
          const allLocalL3Proved =
            sum.modules.length === localL3Mods.size &&
            sum.unproven === 0 &&
            sum.provedModulo === 0 &&
            sum.vcs > 0 &&
            (pkg.l3Files !== pkg.ttFiles || (vr.status === 0 && rep.allProved));
          if (!allLocalL3Proved) {
            l3Errs.push(
              `${pkg.name}: mods=${sum.modules.length}/${localL3Mods.size} vcs=${sum.vcs} unproven=${sum.unproven} modulo=${sum.provedModulo}`,
            );
          }
          l3Verifications.push({
            target: `packages/${pkg.name}`,
            category: "package",
            modules: sum.modules,
            fns: sum.fns,
            vcs: sum.vcs,
            provedModulo: sum.provedModulo,
            unproven: sum.unproven,
            allProved: allLocalL3Proved,
            elapsedMs: Number(oneMs.toFixed(1)),
          });
        } else {
          const aggMods: string[] = [];
          let aggFns = 0;
          let aggVcs = 0;
          let aggMod = 0;
          let aggUnp = 0;
          let allOk = true;
          for (const abs of localL3Paths) {
            const vr = spawnSync(outBinOpt3, ["verify", "--ci", "--no-cache", "--json", abs], {
              cwd: REPO_ROOT,
              env: CHILD_ENV,
              encoding: "utf8",
              timeout: 180_000,
              maxBuffer: 64 * 1024 * 1024,
            });
            const rep = parseTrailingJson(vr.stdout) as VerifyJson | null;
            if (vr.status !== 0 || vr.signal !== null || !rep) {
              allOk = false;
              l3Errs.push(`${pkg.name} (${abs}): verify --ci exit=${vr.status}`);
              continue;
            }
            const sum = summarizeVerifyReport(rep, localL3Mods);
            aggMods.push(...sum.modules);
            aggFns += sum.fns;
            aggVcs += sum.vcs;
            aggMod += sum.provedModulo;
            aggUnp += sum.unproven;
            if (!rep.allProved || sum.unproven !== 0 || sum.provedModulo !== 0 || sum.vcs === 0) {
              allOk = false;
            }
          }
          const oneMs = performance.now() - tOne;
          if (!allOk || aggMods.length !== localL3Mods.size) {
            l3Errs.push(
              `${pkg.name}: mods=${aggMods.length}/${localL3Mods.size} vcs=${aggVcs} unproven=${aggUnp} modulo=${aggMod}`,
            );
          }
          l3Verifications.push({
            target: `packages/${pkg.name}`,
            category: "package",
            modules: aggMods,
            fns: aggFns,
            vcs: aggVcs,
            provedModulo: aggMod,
            unproven: aggUnp,
            allProved: allOk && aggMods.length === localL3Mods.size,
            elapsedMs: Number(oneMs.toFixed(1)),
          });
        }
      }

      // examples/workshop-otel local L3 (`WorkshopOtel.Policy`)
      {
        const tOne = performance.now();
        const vr = spawnSync(
          outBinOpt3,
          ["verify", "--ci", "--no-cache", "--json", WORKSHOP_OTEL_DIR],
          {
            cwd: REPO_ROOT,
            env: CHILD_ENV,
            encoding: "utf8",
            timeout: 180_000,
            maxBuffer: 64 * 1024 * 1024,
          },
        );
        const oneMs = performance.now() - tOne;
        const rep = parseTrailingJson(vr.stdout) as VerifyJson | null;
        if (!rep || !Array.isArray(rep.modules)) {
          l3Errs.push(`examples/workshop-otel: verify --ci exit=${vr.status} invalid JSON`);
        } else {
          const sum = summarizeVerifyReport(rep, new Set(["WorkshopOtel.Policy"]));
          const policyMod = rep.modules.find((m) => m.module === "WorkshopOtel.Policy");
          const okOne =
            !!policyMod && policyMod.allProved && sum.unproven === 0 && sum.provedModulo === 0 && sum.vcs > 0;
          if (!okOne) {
            l3Errs.push(
              `examples/workshop-otel: policyAllProved=${policyMod?.allProved} vcs=${sum.vcs} unproven=${sum.unproven} modulo=${sum.provedModulo}`,
            );
          }
          l3Verifications.push({
            target: "examples/workshop-otel",
            category: "example",
            modules: sum.modules,
            fns: sum.fns,
            vcs: sum.vcs,
            provedModulo: sum.provedModulo,
            unproven: sum.unproven,
            allProved: okOne,
            elapsedMs: Number(oneMs.toFixed(1)),
          });
        }
      }

      // RFC-0002 L3 stdlib modules (verified via a temporary user-namespace mirror project,
      // matching `diff_rfc2_resilience_l3.ts`, because `Std.*` is a reserved namespace on direct CLI paths)
      const rfc2StdL3Files = [
        ["Std/Schedule.tt", "Std.Schedule", "VerifyStd.Schedule"],
        ["Std/CircuitBreaker.tt", "Std.CircuitBreaker", "VerifyStd.CircuitBreaker"],
        ["Std/RateLimiter.tt", "Std.RateLimiter", "VerifyStd.RateLimiter"],
        ["Std/Outbox.tt", "Std.Outbox", "VerifyStd.Outbox"],
        ["Std/Durable.tt", "Std.Durable", "VerifyStd.Durable"],
      ] as const;
      const tmpStdL3 = mkdtempSync(join(tmpdir(), "taut_rfc2_stdl3_"));
      try {
        mkdirSync(join(tmpStdL3, "src/VerifyStd"), { recursive: true });
        writeFileSync(
          join(tmpStdL3, "taut.toml"),
          `[package]\nname = "verify-std-l3"\nversion = "0.1.0"\nedition = "2026"\n`,
          "utf8",
        );
        for (const [rel, origMod, mirrorMod] of rfc2StdL3Files) {
          let src = readFileSync(join(STD_DIR, rel), "utf8");
          src = src.replace(`module ${origMod}`, `module ${mirrorMod}`);
          src = src.replaceAll("import Std.Outbox", "import VerifyStd.Outbox");
          src = src.replaceAll("Std.Outbox.", "VerifyStd.Outbox.");
          const baseName = rel.split("/").pop()!;
          writeFileSync(join(tmpStdL3, "src/VerifyStd", baseName), src, "utf8");
        }
        const tOne = performance.now();
        const vr = spawnSync(outBinOpt3, ["verify", "--ci", "--no-cache", "--json", tmpStdL3], {
          cwd: REPO_ROOT,
          env: CHILD_ENV,
          encoding: "utf8",
          timeout: 180_000,
          maxBuffer: 64 * 1024 * 1024,
        });
        const oneMs = performance.now() - tOne;
        const rep = parseTrailingJson(vr.stdout) as VerifyJson | null;
        if (vr.status !== 0 || vr.signal !== null || !rep || !rep.allProved) {
          l3Errs.push(`std L3 mirror verify --ci exit=${vr.status} allProved=${rep?.allProved}`);
        } else {
          for (const [rel, origMod, mirrorMod] of rfc2StdL3Files) {
            const sum = summarizeVerifyReport(rep, new Set([mirrorMod]));
            const okOne = sum.modules.length === 1 && sum.unproven === 0 && sum.provedModulo === 0 && sum.vcs > 0;
            if (!okOne) {
              l3Errs.push(`std/${rel}: vcs=${sum.vcs} unproven=${sum.unproven} modulo=${sum.provedModulo}`);
            }
            l3Verifications.push({
              target: `std/${rel}`,
              category: "std",
              modules: [origMod],
              fns: sum.fns,
              vcs: sum.vcs,
              provedModulo: sum.provedModulo,
              unproven: sum.unproven,
              allProved: okOne,
              elapsedMs: Number((oneMs / rfc2StdL3Files.length).toFixed(1)),
            });
          }
        }
      } finally {
        rmSync(tmpStdL3, { recursive: true, force: true });
      }

      const l3Elapsed = performance.now() - tL3;
      const totMods = l3Verifications.reduce((a, x) => a + x.modules.length, 0);
      const totFns = l3Verifications.reduce((a, x) => a + x.fns, 0);
      const totVcs = l3Verifications.reduce((a, x) => a + x.vcs, 0);
      const l3Step: StepResult = {
        phase: "L3-Z3",
        name: "tautc verify --ci --no-cache (packages + otel + L3 std)",
        ok: l3Errs.length === 0 && totVcs > 0,
        elapsedMs: l3Elapsed,
        detail:
          l3Errs.length === 0
            ? `${totMods} L3 modules, ${totFns} fns, ${totVcs} bare-Proved Z3 VCs (0 unproven, 0 ProvedModulo)`
            : l3Errs.join("; ").slice(0, 260),
      };
      console.log(
        `${l3Step.ok ? "PASS" : "FAIL"}  [${l3Step.phase.padEnd(7)}] ${l3Step.name.padEnd(56)} ${Math.round(l3Elapsed).toString().padStart(6)} ms  ${l3Step.detail}`,
      );
      steps.push(l3Step);
    }

    // =========================================================================
    // 6. ALL `compiler/tests/diff_rfc2_*.ts` suites on BOTH Bun & Node
    // =========================================================================
    {
      const rfc2Files = readdirSync(THIS_DIR)
        .filter((f) => f.startsWith("diff_rfc2_") && f.endsWith(".ts"))
        .sort();
      if (rfc2Files.length < 28) {
        const errStep: StepResult = {
          phase: "RFC2",
          name: "discover compiler/tests/diff_rfc2_*.ts",
          ok: false,
          elapsedMs: 0,
          detail: `expected >= 28 diff_rfc2_*.ts suites, discovered ${rfc2Files.length}`,
        };
        console.log(`FAIL  [RFC2   ] ${errStep.name.padEnd(56)}      0 ms  ${errStep.detail}`);
        steps.push(errStep);
      }

      const noBinRfc2Suites = new Set<string>(["diff_rfc2_s0_async_rt.ts"]);

      for (const file of rfc2Files) {
        const scriptPath = resolve(THIS_DIR, file);
        const extraArgs = noBinRfc2Suites.has(file) ? [] : ["--bin", outBinOpt3];
        const rBun = runStep("RFC2", `bun: ${file}`, "bun", ["run", scriptPath, ...extraArgs], REPO_ROOT, 600_000);
        steps.push(rBun.res);
        const rNode = runStep("RFC2", `node: ${file}`, "node", [scriptPath, ...extraArgs], REPO_ROOT, 600_000);
        steps.push(rNode.res);
        rfc2Suites.push({
          file,
          phase: "RFC2",
          bunOk: rBun.res.ok,
          bunMs: Number(rBun.res.elapsedMs.toFixed(1)),
          bunDetail: rBun.res.detail,
          bunChecks: extractCheckCount(rBun.stdout),
          nodeOk: rNode.res.ok,
          nodeMs: Number(rNode.res.elapsedMs.toFixed(1)),
          nodeDetail: rNode.res.detail,
          nodeChecks: extractCheckCount(rNode.stdout),
        });
        if (file === "diff_rfc2_s1a_rt_linker.ts") {
          linkerMetrics.bun = extractLinkerMetrics(rBun.stdout);
          linkerMetrics.node = extractLinkerMetrics(rNode.stdout);
        }
      }
    }

    // =========================================================================
    // 7. Full Gate 5 Master Regression Matrix (Gates 0–5 + Phases 1–6F)
    //    on BOTH Bun & Node against the single built `--opt 3` binary
    // =========================================================================
    const runDualGate5 = (
      phase: string,
      label: string,
      scriptPath: string,
      bunArgs: string[],
      nodeArgs: string[],
      timeoutMs = 600_000,
    ) => {
      const rBun = runStep(phase, `bun: ${label}`, "bun", ["run", scriptPath, ...bunArgs], REPO_ROOT, timeoutMs);
      steps.push(rBun.res);
      const rNode = runStep(phase, `node: ${label}`, "node", [scriptPath, ...nodeArgs], REPO_ROOT, timeoutMs);
      steps.push(rNode.res);
      gate5Suites.push({
        file: label,
        phase,
        bunOk: rBun.res.ok,
        bunMs: Number(rBun.res.elapsedMs.toFixed(1)),
        bunDetail: rBun.res.detail,
        bunChecks: extractCheckCount(rBun.stdout),
        nodeOk: rNode.res.ok,
        nodeMs: Number(rNode.res.elapsedMs.toFixed(1)),
        nodeDetail: rNode.res.detail,
        nodeChecks: extractCheckCount(rNode.stdout),
      });
      return { rBun, rNode };
    };

    // 7a. ALL 4 Gate 5 suites (BOTH Bun & Node)
    for (const file of [
      "diff_gate5_wasm.ts",
      "diff_gate5_packages.ts",
      "diff_gate5_devtools_codegen.ts",
      "diff_gate5_eval.ts",
    ]) {
      const { rBun, rNode } = runDualGate5(
        "GATE5",
        file,
        resolve(THIS_DIR, file),
        ["--bin", outBinOpt3],
        ["--bin", outBinOpt3],
      );
      gate5Results[file] = {
        bun: { detail: rBun.res.detail, elapsedMs: Number(rBun.res.elapsedMs.toFixed(1)), json: parseTrailingJson(rBun.stdout) },
        node: { detail: rNode.res.detail, elapsedMs: Number(rNode.res.elapsedMs.toFixed(1)), json: parseTrailingJson(rNode.stdout) },
      };
    }

    // 7b. ALL 4 Gate 4 suites (BOTH Bun & Node, strictly --strict-gate4 on fuzzer & benchmark)
    const gate4Specs: Array<[string, string[]]> = [
      ["diff_gate4_ssr_rt.ts", ["--bin", outBinOpt3]],
      ["diff_gate4_ssr_compiler.ts", ["--bin", outBinOpt3]],
      ["diff_gate4_hydration_fuzz.ts", ["--bin", outBinOpt3, "--strict-gate4"]],
      ["bench_gate4_ssr.ts", ["--bin", outBinOpt3, "--strict-gate4"]],
    ];
    for (const [file, extraArgs] of gate4Specs) {
      const label = extraArgs.includes("--strict-gate4") ? `${file} --strict-gate4` : file;
      const { rBun, rNode } = runDualGate5("GATE4", label, resolve(THIS_DIR, file), extraArgs, extraArgs);
      if (file === "bench_gate4_ssr.ts") {
        gate4BenchResults.bun = parseTrailingJson(rBun.stdout);
        gate4BenchResults.node = parseTrailingJson(rNode.stdout);
      } else if (file === "diff_gate4_hydration_fuzz.ts") {
        gate4FuzzResults.bun = parseTrailingJson(rBun.stdout);
        gate4FuzzResults.node = parseTrailingJson(rNode.stdout);
      }
    }

    // 7c. ALL 4 Gate 3 suites (BOTH Bun & Node, strictly --strict-gate3 on real-Chromium benchmark)
    const gate3Specs: Array<[string, string[]]> = [
      ["diff_gate3_dom_perf.ts", ["--bin", outBinOpt3]],
      ["diff_gate3_compiler_opt.ts", ["--bin", outBinOpt3]],
      ["diff_gate3_equiv.ts", ["--bin", outBinOpt3]],
      ["bench_gate3_dom.ts", ["--bin", outBinOpt3, "--strict-gate3"]],
    ];
    for (const [file, extraArgs] of gate3Specs) {
      const label = file === "bench_gate3_dom.ts" ? `${file} --strict-gate3` : file;
      const { rBun, rNode } = runDualGate5("GATE3", label, resolve(THIS_DIR, file), extraArgs, extraArgs);
      if (file === "bench_gate3_dom.ts") {
        gate3BenchResults.bun = parseTrailingJson(rBun.stdout);
        gate3BenchResults.node = parseTrailingJson(rNode.stdout);
      }
    }

    // 7d. End-to-End Checkout Audit Integration
    steps.push(runCheckoutAuditCheck(outBinOpt3));

    // 7e. ALL Gate 2 + Checkout + Workshop suites (BOTH Bun & Node)
    const gate2Specs: Array<[string, string, string]> = [
      ["GATE2", "diff_gate2_http_sim_rt.ts", resolve(THIS_DIR, "diff_gate2_http_sim_rt.ts")],
      ["GATE2", "diff_gate2_http_compiler.ts", resolve(THIS_DIR, "diff_gate2_http_compiler.ts")],
      ["GATE2", "diff_gate2_audit_interactions.ts", resolve(THIS_DIR, "diff_gate2_audit_interactions.ts")],
      ["CHECKOT", "examples/checkout/test/Checkout.test.ts", resolve(REPO_ROOT, "examples/checkout/test/Checkout.test.ts")],
      ["WKSHP", "examples/workshop/test/WorkshopE2E.test.ts", resolve(REPO_ROOT, "examples/workshop/test/WorkshopE2E.test.ts")],
      ["WKSHP", "examples/workshop/test/Polling.test.ts", resolve(REPO_ROOT, "examples/workshop/test/Polling.test.ts")],
      ["WKSHP", "examples/workshop/test/RoomStore.test.ts", resolve(REPO_ROOT, "examples/workshop/test/RoomStore.test.ts")],
    ];
    for (const [phase, label, scriptPath] of gate2Specs) {
      runDualGate5(phase, label, scriptPath, ["--bin", outBinOpt3], ["--bin", outBinOpt3]);
    }

    // 7f. ALL 5 Gate 1 suites (BOTH Bun & Node)
    const gate1Specs: Array<[string, boolean]> = [
      ["diff_gate1_dom_runtime.ts", false],
      ["diff_gate1_std_spa.ts", true],
      ["diff_gate1_compiler_dom.ts", true],
      ["diff_gate1_cli_cost.ts", true],
      ["diff_gate1_e2e_apps.ts", true],
    ];
    for (const [file, passBin] of gate1Specs) {
      const extra = passBin ? ["--bin", outBinOpt3] : [];
      const { rBun, rNode } = runDualGate5("GATE1", file, resolve(THIS_DIR, file), extra, extra);
      if (file === "diff_gate1_e2e_apps.ts") {
        e2eBudgets.bun = parseTrailingJson(rBun.stdout);
        e2eBudgets.node = parseTrailingJson(rNode.stdout);
      }
    }

    // 7g. ALL 6 Gate 0 suites (BOTH Bun & Node)
    for (const file of [
      "diff_gate0_runtime.ts",
      "diff_gate0_std_client.ts",
      "diff_gate0_verify_manifest.ts",
      "diff_gate0_schema.ts",
      "diff_gate0_html_registry.ts",
      "diff_gate0_machine_app.ts",
    ]) {
      runDualGate5("GATE0", file, resolve(THIS_DIR, file), ["--bin", outBinOpt3], ["--bin", outBinOpt3]);
    }

    // 7h. Phase 6B / 6B-c99 / 6C / 6D / 6F / 6E-syntax regression suites (BOTH Bun & Node)
    const phase6bSpecs: Array<[string, string, boolean]> = [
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
    for (const [phase, file, passBin] of phase6bSpecs) {
      const extra = passBin ? ["--bin", outBinOpt3] : [];
      runDualGate5(phase, file, resolve(THIS_DIR, file), extra, extra);
    }

    // 7i. Full Phase 6A & 6.0 regression suites (BOTH Bun & Node)
    const phase6aSpecs: Array<[string, string]> = [
      ["P6A", "diff_phase6a.ts"],
      ["P6A", "diff_phase6a_sidecar.ts"],
      ["P6A", "diff_phase6a_caps.ts"],
      ["P6A", "diff_phase6a_rows.ts"],
      ["P6A", "diff_phase6a_fp7.ts"],
      ["P6.0", "diff_phase6_0.ts"],
    ];
    for (const [phase, file] of phase6aSpecs) {
      runDualGate5(phase, file, resolve(THIS_DIR, file), ["--bin", outBinOpt3], ["--bin", outBinOpt3], 300_000);
    }

    // 7j. Full Phase 5B / 4 / 3B / 3A / 2 / 1 regression suites (BOTH Bun & Node)
    for (const file of ["diff_phase5b.ts", "diff_phase3b.ts", "diff_phase3a.ts", "diff_verify.ts"]) {
      runDualGate5("REG", file, resolve(THIS_DIR, file), ["--bin", outBinOpt3], ["--bin", outBinOpt3], 300_000);
    }

    if (existsSync(resolve(THIS_DIR, "diff_phase4.ts"))) {
      runDualGate5(
        "REG",
        "diff_phase4.ts",
        resolve(THIS_DIR, "diff_phase4.ts"),
        ["--bin", outBinOpt3, "--runtime", "bun"],
        ["--bin", outBinOpt3, "--runtime", "node"],
        300_000,
      );
    }

    for (const file of [
      "diff_typecheck.ts",
      "diff_l1_trust.ts",
      "diff_cache.ts",
      "diff_audit_cli.ts",
      "diff_js_boundary.ts",
      "diff_syntax.ts",
    ]) {
      runDualGate5("REG", file, resolve(THIS_DIR, file), [outBinOpt3], [outBinOpt3], 300_000);
    }

      runDualGate5(
        "DISC",
        "run_discovery_gate.ts",
        resolve(THIS_DIR, "run_discovery_gate.ts"),
        ["--bin", outBinOpt3],
        ["--bin", outBinOpt3],
        600_000,
      );

    // =========================================================================
    // 8. Final zero zombie Z3 & zero orphan Chromium checks
    // =========================================================================
    zombies = countZombieZ3();
    const zStep: StepResult = {
      phase: "HYGIENE",
      name: "zombieZ3 == 0",
      ok: zombies === 0,
      elapsedMs: 0,
      detail: `zombieZ3=${zombies}`,
    };
    console.log(
      `${zStep.ok ? "PASS" : "FAIL"}  [${zStep.phase.padEnd(7)}] ${zStep.name.padEnd(56)}      0 ms  ${zStep.detail}`,
    );
    steps.push(zStep);

    orphanChr = countOrphanTestChromium();
    const cStep: StepResult = {
      phase: "HYGIENE",
      name: "orphanChromium == 0",
      ok: orphanChr === 0,
      elapsedMs: 0,
      detail: `orphanChromium=${orphanChr}`,
    };
    console.log(
      `${cStep.ok ? "PASS" : "FAIL"}  [${cStep.phase.padEnd(7)}] ${cStep.name.padEnd(56)}      0 ms  ${cStep.detail}`,
    );
    steps.push(cStep);
  } finally {
    rmSync(outBinOpt3, { force: true });
    rmSync(outBinOptS, { force: true });
    rmSync(outBinOptZ, { force: true });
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
    totalElapsedMs: Number(totalElapsedMs.toFixed(1)),
    manifest: manifestInfo,
    fmtCounts,
    runtimes,
    releases,
    bloodTests,
    packageChecks,
    l3Verifications,
    l3Totals: {
      targets: l3Verifications.length,
      modules: l3Verifications.reduce((a, r) => a + r.modules.length, 0),
      functions: l3Verifications.reduce((a, r) => a + r.fns, 0),
      vcs: l3Verifications.reduce((a, r) => a + r.vcs, 0),
      provedModulo: l3Verifications.reduce((a, r) => a + r.provedModulo, 0),
      unproven: l3Verifications.reduce((a, r) => a + r.unproven, 0),
    },
    linkerMetrics,
    rfc2Suites,
    gate5Suites,
    gate5Results,
    gate4BenchResults,
    gate4FuzzResults,
    gate3BenchResults,
    e2eBudgets,
    zombieZ3: zombies,
    orphanChromium: orphanChr,
    steps,
  };

  const md = buildMarkdownSummary(report);
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2) + "\n", "utf8");
  if (mdOut) writeFileSync(mdOut, md, "utf8");

  console.log(`\n${md}`);
  console.log(
    `=== RFC-0002 Master Unified Exit Gate Summary: ${report.status} (${passed}/${steps.length} steps | ${(totalElapsedMs / 1000).toFixed(1)} s) ===`,
  );
  if (failed > 0) {
    console.error("\nFAILING STEPS:");
    for (const s of steps.filter((x) => !x.ok)) {
      console.error(`  - [${s.phase}] ${s.name}: ${s.detail}`);
    }
    process.exit(1);
  }
}

main();
