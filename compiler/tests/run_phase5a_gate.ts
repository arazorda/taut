/**
 * Taut Phase 5A — Master Exit-Gate Runner (`run_phase5a_gate.ts`)
 *
 * Cross-runtime safe on BOTH Bun 1.4.5 (JSC) and Node v26.15.1 (V8).
 *
 * Executes every Phase 1 (45/45) + Phase 2 (8/8) + Phase 3A (6/6) + Phase 3B (5/5) + Phase 4 (4/4)
 * regression check PLUS all Phase 5A (v1.0 DX, LSP, Sourcemaps & Packaging) exit gates (71 total):
 *   1–8. Full Phase 1–4 suites (incl. `blood check --all-errors`, normal/ASan/UBSan `blood test`,
 *        release build `<= 8 MiB` libc-only, all differential/fuzz/benchmark suites on Bun & Node)
 *   9. Phase 5A exit-gate suite:
 *      - `diff_phase5a.ts` on BOTH Bun AND Node (VLQ v3 sourcemaps + `node --enable-source-maps`,
 *        `package.json` `"exports"` blocking `_internal/*`, live `tautc lsp` JSON-RPC 2.0 9/9
 *        capabilities, `tautc init` 3 templates, `taut.toml`, file-mode `tautc fmt`, `tautc 1.0.0`)
 *  10. Final zero zombie `z3` process check (runner PID tree)
 *  11. Always removes `/tmp/tautc_phase5a_gate_*` and scratch build dirs on exit
 *
 * Usage:
 *   bun run compiler/tests/run_phase5a_gate.ts [--json-out <path>]
 *   node compiler/tests/run_phase5a_gate.ts [--json-out <path>]
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const OUT_BIN = `/tmp/tautc_phase5a_gate_${process.pid}_${Date.now()}`;
const MAX_BIN_BYTES = 8 * 1024 * 1024; // 8 MiB
const MAX_ASYNC_GZ_BYTES = 3584; // 3.5 KiB
const MAX_COMBINED_GZ_BYTES = 7168; // 7 KiB
const MAX_UI_GZ_BYTES = 4736; // 4.625 KiB (headroom for Map/Set/srcset/StrictMode/all-nullary thunk/mount ref-count safety)
const MAX_RPC_GZ_BYTES = 1536; // 1.5 KiB
const MAX_WRAPPER_LOC = 30;

const BLOOD_BIN = existsSync(resolve(homedir(), ".blood/bin/blood"))
  ? resolve(homedir(), ".blood/bin/blood")
  : "blood";

interface StepResult {
  phase: "P1" | "P2" | "P3A" | "P3B" | "P4" | "P5A";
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

const PHASE1_DIFF_SUITES: SuiteSpec[] = [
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

const L3_CORES: Array<{ id: string; relPath: string; modRelPath: string }> = [
  { id: "ledger", relPath: "phase0/0b-verify/cores/ledger.tt", modRelPath: "src/Billing/Ledger.tt" },
  { id: "inventory", relPath: "phase0/0b-verify/cores/inventory.tt", modRelPath: "src/Inventory/Reserve.tt" },
  { id: "invoice", relPath: "phase0/0b-verify/cores/invoice.tt", modRelPath: "src/Billing/Invoice.tt" },
  { id: "checkout_machine", relPath: "compiler/tests/phase2_cores/checkout_machine.tt", modRelPath: "src/Checkout/Machine.tt" },
];

interface BenchRow {
  id: string;
  tautNs: number;
  handNs: number;
  ratio: number;
  pass: boolean;
}

interface BenchSummary {
  allPass: boolean;
  results: BenchRow[];
}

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
    if ("passed" in j && "total" in j && "status" in j) return `${j.status} (${j.passed}/${j.total})`;
    if ("tests" in j && "warmNoopMedianElapsedMs" in j) {
      return `${j.status} (${j.tests} tests, warm ${j.warmNoopMedianElapsedMs}ms/${j.warmNoopMedianWallMs}ms, body ${j.bodyEditMedianElapsedMs}ms/${j.bodyEditMedianWallMs}ms)`;
    }
    if ("tested" in j && "discrepancies" in j) return `${j.status} (${j.tested} tested, ${j.discrepancies} disc)`;
    if ("mutated" in j && "unsound" in j) {
      return `${j.status} (${j.mutated} mut, ${j.unsound} uns/${j.falserej} fr/${j.crashes} cr)`;
    }
    if ("total" in j && "same" in j) return `${j.status} (${j.same}/${j.total}, ${j.allowlisted} allow)`;
    if ("tscStrict" in j && "status" in j) return `${j.status} (tscStrict=${j.tscStrict})`;
    if ("allPass" in j) return j.allPass ? "PASS" : "FAIL";
    if ("status" in j) return String(j.status);
  } catch {
    // fallback below
  }
  const lastLine = trimmed.split("\n").pop() ?? "";
  return lastLine.slice(0, 72);
}

function extractBenchSummary(stdout: string): BenchSummary | null {
  const idx = stdout.lastIndexOf("\n{");
  if (idx < 0) return null;
  try {
    return JSON.parse(stdout.slice(idx + 1).trim()) as BenchSummary;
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

function checkZeroZombieZ3(): { ok: boolean; detail: string } {
  const r = runCmd("ps", ["-eo", "pid,ppid,comm"], REPO_ROOT, 10_000);
  if (r.status !== 0) {
    return { ok: false, detail: `ps exit=${r.status}: ${r.stderr.trim()}` };
  }
  const children = new Map<number, number[]>();
  const commByPid = new Map<number, string>();
  for (const line of r.stdout.trim().split("\n").slice(1)) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const comm = m[3]!.trim();
    commByPid.set(pid, comm);
    const list = children.get(ppid);
    if (list) list.push(pid);
    else children.set(ppid, [pid]);
  }
  const z3Pids: number[] = [];
  const stack = [...(children.get(process.pid) ?? [])];
  const seen = new Set<number>();
  while (stack.length > 0) {
    const pid = stack.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const comm = commByPid.get(pid) ?? "";
    const base = comm.split("/").pop() ?? comm;
    if (base === "z3") z3Pids.push(pid);
    const kids = children.get(pid);
    if (kids) stack.push(...kids);
  }
  if (z3Pids.length === 0) {
    return { ok: true, detail: "0 zombie z3 processes (runner PID tree)" };
  }
  return { ok: false, detail: `found ${z3Pids.length} zombie z3 process(es) under runner PID: ${z3Pids.join(",")}` };
}

function extractRawStringFromBlood(filePath: string): string {
  const src = readFileSync(filePath, "utf8");
  const start = src.indexOf('r#"');
  const end = src.lastIndexOf('"#');
  if (start < 0 || end <= start) return "";
  return src.slice(start + 3, end);
}

function extractFnRawString(filePath: string, fnName: string): string {
  const src = readFileSync(filePath, "utf8");
  const fnIdx = src.indexOf(`pub fn ${fnName}`);
  if (fnIdx < 0) return "";
  const start = src.indexOf('r#"', fnIdx);
  if (start < 0) return "";
  const end = src.indexOf('"#', start + 3);
  if (end <= start) return "";
  return src.slice(start + 3, end);
}

function findTtFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && ent.name.endsWith(".tt")) out.push(full);
    }
  };
  if (existsSync(dir)) walk(dir);
  return out.sort();
}

function countLines(filePath: string): number {
  const txt = readFileSync(filePath, "utf8");
  if (txt.length === 0) return 0;
  const parts = txt.split("\n");
  return parts[parts.length - 1] === "" ? parts.length - 1 : parts.length;
}

function logStep(step: StepResult): void {
  const tag = step.ok ? "PASS" : "FAIL";
  const prefix = `[${step.phase}] ${step.name}`;
  console.log(`${tag}  ${prefix.padEnd(50)} ${Math.round(step.elapsedMs).toString().padStart(6)} ms  ${step.detail}`);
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
  const benchResults: Record<string, BenchSummary | null> = {};
  const p4BenchResults: { bun: Record<string, unknown> | null; node: Record<string, unknown> | null } = { bun: null, node: null };
  const p3bInfo: Record<string, unknown> = {};
  const bloodVersion = (runCmd(BLOOD_BIN, ["--version"], REPO_ROOT, 10_000).stdout || "").trim();
  const bunVersion = runCmd("bun", ["--version"], REPO_ROOT, 10_000).stdout.trim();
  const nodeVersion = runCmd("node", ["--version"], REPO_ROOT, 10_000).stdout.trim();
  const tscBin = existsSync(resolve(REPO_ROOT, "node_modules/.bin/tsc"))
    ? resolve(REPO_ROOT, "node_modules/.bin/tsc")
    : "tsc";
  const scratchDir = mkdtempSync(join(tmpdir(), "taut_p3b_gate_"));

  const record = (step: StepResult): void => {
    steps.push(step);
    logStep(step);
  };

  try {
    // 1. Blood check + test + ASan + UBSan
    const bloodChecks: Array<[string, string[]]> = [
      ["blood check --all-errors", ["check", "--all-errors"]],
      ["blood test", ["test"]],
      ["blood test --asan", ["test", "--asan"]],
      ["blood test --ubsan", ["test", "--ubsan"]],
    ];
    for (const [label, bargs] of bloodChecks) {
      const r = runCmd(BLOOD_BIN, bargs, COMPILER_DIR, 240_000);
      const ok = r.signal === null && r.status === 0;
      const outLine = (r.stdout + "\n" + r.stderr)
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && (l.includes("passed") || l.startsWith("ok:") || l.includes("error:") || l.includes("FAIL")))
        .pop() ?? (ok ? "ok" : `exit=${r.status}`);
      record({ phase: "P1", name: label, ok, elapsedMs: r.elapsedMs, detail: outLine });
    }

    // 2. Release build + size <= 8 MiB + libc-only linkage + peak RSS
    rmSync(OUT_BIN, { force: true });
    const buildArgs =
      process.platform === "darwin"
        ? ["-l", BLOOD_BIN, "build", "--release", "--opt", "3", "--lto", "thin", "taut_driver.main", "-o", OUT_BIN]
        : ["build", "--release", "--opt", "3", "--lto", "thin", "taut_driver.main", "-o", OUT_BIN];
    const buildCmd = process.platform === "darwin" ? "/usr/bin/time" : BLOOD_BIN;
    const br = runCmd(buildCmd, buildArgs, COMPILER_DIR, 240_000);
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
    record({
      phase: "P1",
      name: "release build (opt3+lto thin)",
      ok: buildOk && sizeOk && link.ok,
      elapsedMs: br.elapsedMs,
      detail: buildDetail,
    });

    if (!buildOk) {
      throw new Error("Release build failed; aborting remaining suites");
    }

    // 3. All 18 Phase 1 differential & fuzz suites on BOTH Bun and Node
    for (const rt of ["bun", "node"] as const) {
      const rtPrefix = rt === "bun" ? ["run"] : [];
      for (const s of PHASE1_DIFF_SUITES) {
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
        record({ phase: "P1", name: `${rt}: ${s.id}`, ok, elapsedMs: r.elapsedMs, detail });
      }
    }

    // 3b. Additional unseen fuzz_typecheck seeds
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
      record({ phase: "P1", name: `${rt}: ${id}`, ok, elapsedMs: r.elapsedMs, detail });
    }

    // 4. Dual-engine V8/JSC Benchmark Gate (12/12 <= 2.00x)
    for (const rt of ["bun", "node"] as const) {
      const rtPrefix = rt === "bun" ? ["run"] : [];
      const r = runCmd(rt, [...rtPrefix, resolve(THIS_DIR, "bench_js_v1.ts"), OUT_BIN], REPO_ROOT, 240_000);
      const parsed = extractBenchSummary(r.stdout);
      const ok = r.signal === null && r.status === 0 && (parsed?.allPass ?? false);
      const peakRatio = parsed ? Math.max(...parsed.results.map((x) => x.ratio)) : null;
      const detail = parsed
        ? `peak=${peakRatio?.toFixed(2)}x ` + parsed.results.map((x) => `${x.id.replace("-facade", "(f)").replace("-internal", "(i)")}:${x.ratio.toFixed(2)}x`).join(" ")
        : `exit=${r.status}`;
      benchResults[rt] = parsed;
      record({ phase: "P1", name: `${rt}: bench_js_v1`, ok, elapsedMs: r.elapsedMs, detail });
    }

    // 5a. Phase 2 `diff_verify.ts` on Bun & Node
    for (const rt of ["bun", "node"] as const) {
      const rtPrefix = rt === "bun" ? ["run"] : [];
      const r = runCmd(rt, [...rtPrefix, resolve(THIS_DIR, "diff_verify.ts"), "--bin", OUT_BIN], REPO_ROOT, 300_000);
      const ok = r.signal === null && r.status === 0;
      let detail = summarizeSuiteJson(r.stdout);
      if (!ok && r.stderr.trim().length > 0 && detail.length === 0) detail = r.stderr.trim().slice(0, 100);
      record({ phase: "P2", name: `${rt}: diff_verify`, ok, elapsedMs: r.elapsedMs, detail });
    }

    // 5b. Phase 2 `diff_machine.ts` on Bun & Node
    for (const rt of ["bun", "node"] as const) {
      const rtPrefix = rt === "bun" ? ["run"] : [];
      const r = runCmd(rt, [...rtPrefix, resolve(THIS_DIR, "diff_machine.ts"), OUT_BIN], REPO_ROOT, 180_000);
      const ok = r.signal === null && r.status === 0;
      let detail = summarizeSuiteJson(r.stdout);
      if (!ok && r.stderr.trim().length > 0 && detail.length === 0) detail = r.stderr.trim().slice(0, 100);
      record({ phase: "P2", name: `${rt}: diff_machine`, ok, elapsedMs: r.elapsedMs, detail });
    }

    // 5c. Phase 2 `build --js --verified --ci` on all 4 L3 cores
    for (const core of L3_CORES) {
      const t0 = performance.now();
      const projDir = join(scratchDir, `proj_${core.id}`);
      const cacheDir = join(scratchDir, `cache_${core.id}`);
      const outDir = join(scratchDir, `verified_${core.id}`);
      const destFile = join(projDir, core.modRelPath);
      mkdirSync(dirname(destFile), { recursive: true });
      mkdirSync(cacheDir, { recursive: true });
      writeFileSync(destFile, readFileSync(resolve(REPO_ROOT, core.relPath)));
      const brCore = runCmd(
        OUT_BIN,
        ["build", "--js", "--verified", "--ci", "--cache-dir", cacheDir, "--out", outDir, projDir],
        REPO_ROOT,
        180_000,
      );
      const files = existsSync(outDir) ? readdirSync(outDir) : [];
      const mjsFiles = files.filter((f) => f.endsWith(".mjs"));
      const dtsFiles = files.filter((f) => f.endsWith(".d.ts"));
      let ok = brCore.signal === null && brCore.status === 0 && mjsFiles.length >= 1 && dtsFiles.length >= 1;
      let detail = ok ? `emitted ${mjsFiles.length} .mjs, ${dtsFiles.length} .d.ts` : `exit=${brCore.status}: ${(brCore.stderr || brCore.stdout).trim().slice(0, 100)}`;

      if (ok) {
        const entryUrl = pathToFileURL(join(outDir, mjsFiles[0]!)).href;
        const imp = runCmd(
          "node",
          ["--input-type=module", "-e", `import(${JSON.stringify(entryUrl)}).then(m => { const k = Object.keys(m); if (k.length === 0) process.exit(2); console.log(k.length + " exports"); })`],
          REPO_ROOT,
          30_000,
        );
        if (imp.status !== 0) {
          ok = false;
          detail = `import failed: ${(imp.stderr || imp.stdout).trim().slice(0, 90)}`;
        } else {
          detail += `, node import OK (${imp.stdout.trim()})`;
        }
      }
      record({ phase: "P2", name: `build --js --verified --ci: ${core.id}`, ok, elapsedMs: performance.now() - t0, detail });
    }

    // 6a. Phase 3A `diff_phase3a.ts` on BOTH Bun & Node
    for (const rt of ["bun", "node"] as const) {
      const rtPrefix = rt === "bun" ? ["run"] : [];
      const r = runCmd(rt, [...rtPrefix, resolve(THIS_DIR, "diff_phase3a.ts"), "--bin", OUT_BIN], REPO_ROOT, 300_000);
      const ok = r.signal === null && r.status === 0;
      let detail = summarizeSuiteJson(r.stdout);
      if (!ok && r.stderr.trim().length > 0 && detail.length === 0) detail = r.stderr.trim().slice(0, 100);
      record({ phase: "P3A", name: `${rt}: diff_phase3a`, ok, elapsedMs: r.elapsedMs, detail });
    }

    // 6b. Pay-as-you-go async/sim runtime size gate (0 B sync, async <= 3,584 B gz, combined <= 7,168 B gz)
    {
      const t0 = performance.now();
      const syncProj = join(scratchDir, "p3a_sync_only");
      const syncOut = join(scratchDir, "p3a_sync_out");
      const syncCache = join(scratchDir, "p3a_sync_cache");
      mkdirSync(join(syncProj, "src"), { recursive: true });
      mkdirSync(syncCache, { recursive: true });
      writeFileSync(join(syncProj, "src/SyncOnly.tt"), "module SyncOnly\nlevel L2\nrealm shared\npub export fn add(a: Int, b: Int) -> Int = a + b\n");
      const sr = runCmd(OUT_BIN, ["build", "--js", "--cache-dir", syncCache, "--out", syncOut, syncProj], REPO_ROOT, 60_000);
      const syncHasAsync = existsSync(join(syncOut, "_taut_async.mjs"));

      const asyncJs = extractRawStringFromBlood(resolve(COMPILER_DIR, "pkg/taut_js/src/async_runtime.blood"));
      const simJs = extractRawStringFromBlood(resolve(COMPILER_DIR, "pkg/taut_js/src/sim_runtime.blood"));
      const asyncGz = asyncJs.length > 0 ? gzipSync(Buffer.from(asyncJs, "utf8"), { level: 9 }).length : 99999;
      const simGz = simJs.length > 0 ? gzipSync(Buffer.from(simJs, "utf8"), { level: 9 }).length : 99999;
      const combinedGz = asyncGz + simGz;
      const ok = sr.status === 0 && !syncHasAsync && asyncGz <= MAX_ASYNC_GZ_BYTES && combinedGz <= MAX_COMBINED_GZ_BYTES;
      record({
        phase: "P3A",
        name: "async/sim runtime size & 0 B sync",
        ok,
        elapsedMs: performance.now() - t0,
        detail: `syncAsync=${syncHasAsync ? "LEAK" : "0B"}, async=${asyncGz}B gz, sim=${simGz}B gz, total=${combinedGz}B/${MAX_COMBINED_GZ_BYTES}B gz`,
      });
    }

    // 6c. order_service.tt pure L3 verification (`reserve_cas` & `order_total` bare `Proved`)
    {
      const vr = runCmd(
        OUT_BIN,
        ["verify", "--ci", "--json", resolve(COMPILER_DIR, "tests/phase3a_cores/order_service.tt")],
        REPO_ROOT,
        120_000,
      );
      let ok = false;
      let detail = `exit=${vr.status}`;
      try {
        const j = JSON.parse(vr.stdout.trim()) as {
          modules?: Array<{ functions?: Array<{ fnName?: string; status?: string }> }>;
        };
        const fns = j.modules?.[0]?.functions ?? [];
        const rc = fns.find((f) => f.fnName === "reserve_cas")?.status;
        const ot = fns.find((f) => f.fnName === "order_total")?.status;
        ok = rc === "Proved" && ot === "Proved";
        detail = `reserve_cas=${rc ?? "?"}, order_total=${ot ?? "?"}`;
      } catch (e) {
        detail = `invalid JSON: ${String(e)}`;
      }
      record({ phase: "P3A", name: "verify --ci: order_service L3", ok, elapsedMs: vr.elapsedMs, detail });
    }

    // 6d. sim_races.tt `tautc test --sim --dpor --shrink` smoke on Bun & Node
    for (const rt of ["bun", "node"] as const) {
      const t0 = performance.now();
      const simProj = join(scratchDir, `p3a_sim_proj_${rt}`);
      const simCache = join(scratchDir, `p3a_sim_cache_${rt}`);
      mkdirSync(join(simProj, "src/Sim"), { recursive: true });
      mkdirSync(simCache, { recursive: true });
      writeFileSync(join(simProj, "src/Sim/Races.tt"), readFileSync(resolve(COMPILER_DIR, "tests/phase3a_cores/sim_races.tt")));
      const sr = runCmd(
        OUT_BIN,
        ["test", "--sim", "--dpor", "--shrink", "--seed", "0", "--max-schedules", "64", "--runtime", rt, "--json", "--cache-dir", simCache, simProj],
        REPO_ROOT,
        120_000,
      );
      let ok = false;
      let detail = `exit=${sr.status}`;
      try {
        const j = JSON.parse(sr.stdout.trim()) as {
          results?: Array<{ fn?: string; ok?: boolean; shrunkSwitches?: number }>;
        };
        const ts = j.results ?? [];
        const byName = new Map(ts.map((t) => [t.fn ?? "", t]));
        const bug = byName.get("double_reservation_bug");
        const fixed = byName.get("double_reservation_cas_fixed");
        ok = bug?.ok === false && fixed?.ok === true;
        detail = `${ts.length} sims: bug=${bug?.ok}(sw=${bug?.shrunkSwitches}), cas_fixed=${fixed?.ok}`;
      } catch (e) {
        detail = `invalid sim JSON (exit=${sr.status}): ${(sr.stderr || sr.stdout).trim().slice(0, 80)}`;
      }
      record({ phase: "P3A", name: `${rt}: sim_races --sim --dpor --shrink`, ok, elapsedMs: performance.now() - t0, detail });
    }

    // 7a. Phase 3B `diff_phase3b.ts` on BOTH Bun & Node
    for (const rt of ["bun", "node"] as const) {
      const rtPrefix = rt === "bun" ? ["run"] : [];
      const r = runCmd(rt, [...rtPrefix, resolve(THIS_DIR, "diff_phase3b.ts"), "--bin", OUT_BIN], REPO_ROOT, 300_000);
      const ok = r.signal === null && r.status === 0;
      let detail = summarizeSuiteJson(r.stdout);
      if (!ok && r.stderr.trim().length > 0 && detail.length === 0) detail = r.stderr.trim().slice(0, 100);
      record({ phase: "P3B", name: `${rt}: diff_phase3b`, ok, elapsedMs: r.elapsedMs, detail });
    }

    // 7b. Phase 3B `checkout_ui`: `verify --ci` (Checkout.Machine 100% Proved) + `audit --witnesses` + `query --lowered`
    {
      const t0 = performance.now();
      const uiProj = resolve(COMPILER_DIR, "tests/phase3b_cores/checkout_ui");
      const vr = runCmd(OUT_BIN, ["verify", "--ci", "--json", join(uiProj, "src/Checkout/Machine.tt")], REPO_ROOT, 180_000);
      let provedOk = false;
      let provedCount = 0;
      let totalL3Fns = 0;
      try {
        const j = JSON.parse(vr.stdout.trim()) as {
          modules?: Array<{ module?: string; functions?: Array<{ fnName?: string; status?: string }> }>;
        };
        const mach = (j.modules ?? []).find((m) => m.module === "Checkout.Machine");
        const fns = mach?.functions ?? [];
        totalL3Fns = fns.length;
        provedCount = fns.filter((f) => f.status === "Proved").length;
        provedOk = vr.status === 0 && totalL3Fns > 0 && provedCount === totalL3Fns;
      } catch {
        provedOk = false;
      }
      const wr = runCmd(OUT_BIN, ["audit", "--witnesses", "--json", uiProj], REPO_ROOT, 60_000);
      let witnessOk = false;
      let witnessRows = 0;
      try {
        const wj = JSON.parse(wr.stdout.trim()) as { views?: Array<{ rows?: unknown[] }> };
        witnessRows = (wj.views ?? []).reduce((a, v) => a + (v.rows?.length ?? 0), 0);
        witnessOk = wr.status === 0 && (wj.views?.length ?? 0) >= 1 && witnessRows >= 1;
      } catch {
        witnessOk = false;
      }
      const lr = runCmd(OUT_BIN, ["query", "--lowered", "--json", uiProj], REPO_ROOT, 60_000);
      let lowerOk = false;
      let loweredCount = 0;
      try {
        const lj = JSON.parse(lr.stdout.trim()) as { ok?: boolean; views?: Array<{ lowered?: string }> };
        loweredCount = lj.views?.length ?? 0;
        lowerOk = lr.status === 0 && lj.ok === true && loweredCount >= 1 && (lj.views?.[0]?.lowered?.includes("uses {}") ?? false);
      } catch {
        lowerOk = false;
      }
      p3bInfo.checkoutUi = { provedOk, provedCount, totalL3Fns, witnessOk, witnessRows, lowerOk, loweredCount };
      record({
        phase: "P3B",
        name: "checkout_ui verify/witness/lower",
        ok: provedOk && witnessOk && lowerOk,
        elapsedMs: performance.now() - t0,
        detail: `L3=${provedCount}/${totalL3Fns} Proved, witnesses=${witnessRows}, lowered=${loweredCount}`,
      });
    }

    // 7c. Phase 3B `shadcn_wrappers`: 10 wrappers <= 30 LOC + `build --js` + `tsc --strict`
    {
      const t0 = performance.now();
      const swProj = resolve(COMPILER_DIR, "tests/phase3b_cores/shadcn_wrappers");
      const swOut = join(scratchDir, "p3b_shadcn_out");
      const swCache = join(scratchDir, "p3b_shadcn_cache");
      mkdirSync(swCache, { recursive: true });
      const ttFiles = findTtFiles(join(swProj, "src"));
      const wrapperFiles = ttFiles.filter((f) => !f.endsWith("Showcase.tt") && !f.endsWith("Types.tt"));
      const wrapperLocs = wrapperFiles.map((f) => ({
        name: f.split("/").pop() ?? f,
        loc: countLines(f),
      }));
      const maxLoc = wrapperLocs.reduce((m, w) => Math.max(m, w.loc), 0);
      const countOk = wrapperFiles.length >= 10 && wrapperLocs.every((w) => w.loc <= MAX_WRAPPER_LOC);

      const brSw = runCmd(OUT_BIN, ["build", "--js", "--cache-dir", swCache, "--out", swOut, swProj], REPO_ROOT, 120_000);
      const dmtsFiles = existsSync(swOut) ? readdirSync(swOut).filter((f) => f.endsWith(".d.mts")).map((f) => join(swOut, f)) : [];
      let tscOk = false;
      if (brSw.status === 0 && dmtsFiles.length >= 1) {
        const tscDir = join(scratchDir, "p3b_shadcn_tsc");
        mkdirSync(tscDir, { recursive: true });
        const tsconfig = join(tscDir, "tsconfig.json");
        writeFileSync(
          tsconfig,
          JSON.stringify({
            compilerOptions: {
              noEmit: true,
              strict: true,
              module: "NodeNext",
              moduleResolution: "NodeNext",
              target: "ES2022",
              skipLibCheck: false,
            },
            files: dmtsFiles,
          }),
        );
        const tr = runCmd(tscBin, ["-p", tsconfig], tscDir, 60_000);
        tscOk = tr.status === 0;
      }
      p3bInfo.shadcnWrappers = { wrapperCount: wrapperFiles.length, maxLoc, wrapperLocs, buildOk: brSw.status === 0, tscOk, dmtsCount: dmtsFiles.length };
      record({
        phase: "P3B",
        name: "shadcn_wrappers (10<=30 LOC + tsc)",
        ok: countOk && brSw.status === 0 && tscOk,
        elapsedMs: performance.now() - t0,
        detail: `${wrapperFiles.length} wrappers (max ${maxLoc} LOC), build=${brSw.status === 0}, tsc=${tscOk ? "OK" : "FAIL"} (${dmtsFiles.length} .d.mts)`,
      });
    }

    // 7d. Phase 3B UI/RPC pay-as-you-go runtime gzip & 0 B non-UI sync/async budgets
    {
      const t0 = performance.now();
      const syncProj = join(scratchDir, "p3b_sync_only");
      const syncOut = join(scratchDir, "p3b_sync_out");
      const syncCache = join(scratchDir, "p3b_sync_cache");
      mkdirSync(join(syncProj, "src"), { recursive: true });
      mkdirSync(syncCache, { recursive: true });
      writeFileSync(
        join(syncProj, "src/SyncOnly.tt"),
        "module SyncOnly\nlevel L1\nrealm shared\npub export fn s() -> Text = \"from './_taut_ui.mjs' and './_taut_rpc.mjs'\"\n",
      );
      const sr = runCmd(OUT_BIN, ["build", "--js", "--cache-dir", syncCache, "--out", syncOut, syncProj], REPO_ROOT, 60_000);
      const syncLeak =
        existsSync(join(syncOut, "_taut_ui.mjs")) ||
        existsSync(join(syncOut, "_taut_rpc.mjs")) ||
        existsSync(join(syncOut, "_taut_async.mjs"));

      const asyncProj = join(scratchDir, "p3b_async_only");
      const asyncOut = join(scratchDir, "p3b_async_out");
      const asyncCache = join(scratchDir, "p3b_async_cache");
      mkdirSync(join(asyncProj, "src"), { recursive: true });
      mkdirSync(asyncCache, { recursive: true });
      writeFileSync(
        join(asyncProj, "src/AsyncOnly.tt"),
        "module AsyncOnly\nlevel L1\nrealm server\npub fn later(x: Int) -> Int uses { Async } = with_scope(fn(s) => x).await\n",
      );
      const ar = runCmd(OUT_BIN, ["build", "--js", "--cache-dir", asyncCache, "--out", asyncOut, asyncProj], REPO_ROOT, 60_000);
      const asyncHasAsync = existsSync(join(asyncOut, "_taut_async.mjs"));
      const asyncLeakUiRpc = existsSync(join(asyncOut, "_taut_ui.mjs")) || existsSync(join(asyncOut, "_taut_rpc.mjs"));

      const uiRtPath = resolve(COMPILER_DIR, "pkg/taut_js/src/ui_runtime.blood");
      const uiJs = extractFnRawString(uiRtPath, "emit_ui_runtime_js");
      const rpcJs = extractFnRawString(uiRtPath, "emit_rpc_runtime_js");
      const uiGz = uiJs.length > 0 ? gzipSync(Buffer.from(uiJs, "utf8"), { level: 9 }).length : 99999;
      const rpcGz = rpcJs.length > 0 ? gzipSync(Buffer.from(rpcJs, "utf8"), { level: 9 }).length : 99999;
      const ok =
        sr.status === 0 &&
        !syncLeak &&
        ar.status === 0 &&
        asyncHasAsync &&
        !asyncLeakUiRpc &&
        uiGz <= MAX_UI_GZ_BYTES &&
        rpcGz <= MAX_RPC_GZ_BYTES;
      p3bInfo.runtimeSizes = { syncLeak, asyncHasAsync, asyncLeakUiRpc, uiRawBytes: uiJs.length, uiGzBytes: uiGz, rpcRawBytes: rpcJs.length, rpcGzBytes: rpcGz };
      record({
        phase: "P3B",
        name: "ui/rpc runtime size & 0 B sync/async",
        ok,
        elapsedMs: performance.now() - t0,
        detail: `sync=0B(${!syncLeak}), asyncOnly=0B(${!asyncLeakUiRpc}), ui=${uiGz}B gz, rpc=${rpcGz}B gz`,
      });
    }

    // 8. Phase 4 exit-gate suite (diff_phase4 + V8 --trace-deopt + bench_phase4 on Bun & Node)
    for (const rt of [
      { label: "bun", cmd: "bun", prefix: ["run"] },
      { label: "node", cmd: "node", prefix: [] as string[] },
    ] as const) {
      const r = runCmd(
        rt.cmd,
        [...rt.prefix, resolve(THIS_DIR, "diff_phase4.ts"), "--bin", OUT_BIN, "--runtime", rt.label],
        REPO_ROOT,
        240_000,
      );
      record({
        phase: "P4",
        name: `${rt.label}: diff_phase4.ts`,
        ok: r.status === 0 && r.signal === null,
        elapsedMs: r.elapsedMs,
        detail: r.status === 0
          ? summarizeSuiteJson(r.stdout)
          : `exit=${r.status}: ${(r.stderr || r.stdout).trim().split("\n").slice(-2).join(" | ").slice(0, 140)}`,
      });

      const tb = performance.now();
      const rb = runCmd(
        rt.cmd,
        [...rt.prefix, resolve(THIS_DIR, "bench_phase4.ts"), "--bin", OUT_BIN, "--runtime", rt.label],
        REPO_ROOT,
        300_000,
      );
      let bDetail = `exit=${rb.status}`;
      let bOk = rb.status === 0 && rb.signal === null;
      const bIdx = rb.stdout.lastIndexOf("\n{");
      if (bIdx >= 0) {
        try {
          const parsed = JSON.parse(rb.stdout.slice(bIdx + 1).trim()) as {
            allPass?: boolean;
            maxOptOverHand?: number;
            fusionMarkerCount?: number;
          };
          p4BenchResults[rt.label] = parsed as Record<string, unknown>;
          bOk = bOk && parsed.allPass === true;
          bDetail = `${parsed.allPass ? "PASS" : "FAIL"} (peak Opt/Hand=${parsed.maxOptOverHand}x, markers=${parsed.fusionMarkerCount})`;
        } catch {
          bDetail = `invalid bench_phase4 JSON`;
          bOk = false;
        }
      }
      record({
        phase: "P4",
        name: `${rt.label}: bench_phase4.ts`,
        ok: bOk,
        elapsedMs: performance.now() - tb,
        detail: bDetail,
      });
    }

    // 9. Phase 5A exit-gate suite (diff_phase5a on Bun & Node)
    for (const rt of [
      { label: "bun", cmd: "bun", prefix: ["run"] },
      { label: "node", cmd: "node", prefix: [] as string[] },
    ] as const) {
      const r = runCmd(
        rt.cmd,
        [...rt.prefix, resolve(THIS_DIR, "diff_phase5a.ts"), "--bin", OUT_BIN, "--runtime", rt.label],
        REPO_ROOT,
        180_000,
      );
      record({
        phase: "P5A",
        name: `${rt.label}: diff_phase5a.ts`,
        ok: r.status === 0 && r.signal === null,
        elapsedMs: r.elapsedMs,
        detail: r.status === 0
          ? summarizeSuiteJson(r.stdout)
          : `exit=${r.status}: ${(r.stderr || r.stdout).trim().split("\n").slice(-2).join(" | ").slice(0, 140)}`,
      });
    }

    // 10. Final zero zombie z3 check
    const tz = performance.now();
    const zres = checkZeroZombieZ3();
    record({
      phase: "P5A",
      name: "zero zombie z3 processes",
      ok: zres.ok,
      elapsedMs: performance.now() - tz,
      detail: zres.detail,
    });
  } finally {
    rmSync(OUT_BIN, { force: true });
    rmSync(scratchDir, { recursive: true, force: true });
  }

  const totalElapsedMs = performance.now() - startedAll;
  const p1Steps = steps.filter((s) => s.phase === "P1");
  const p2Steps = steps.filter((s) => s.phase === "P2");
  const p3aSteps = steps.filter((s) => s.phase === "P3A");
  const p3bSteps = steps.filter((s) => s.phase === "P3B");
  const p4Steps = steps.filter((s) => s.phase === "P4");
  const p5aSteps = steps.filter((s) => s.phase === "P5A");
  const passed = steps.filter((s) => s.ok).length;
  const failed = steps.length - passed;

  const peakBun = benchResults.bun ? Math.max(...benchResults.bun.results.map((x) => x.ratio)) : null;
  const peakNode = benchResults.node ? Math.max(...benchResults.node.results.map((x) => x.ratio)) : null;
  const p4PeakBun = (p4BenchResults.bun as { maxOptOverHand?: number } | null)?.maxOptOverHand ?? null;
  const p4PeakNode = (p4BenchResults.node as { maxOptOverHand?: number } | null)?.maxOptOverHand ?? null;

  const report = {
    status: failed === 0 ? "PASS" : "FAIL",
    bloodVersion,
    bunVersion,
    nodeVersion,
    platform: `${process.platform}/${process.arch}`,
    totalSteps: steps.length,
    passed,
    failed,
    phase1: { passed: p1Steps.filter((s) => s.ok).length, total: p1Steps.length },
    phase2: { passed: p2Steps.filter((s) => s.ok).length, total: p2Steps.length },
    phase3a: { passed: p3aSteps.filter((s) => s.ok).length, total: p3aSteps.length },
    phase3b: { passed: p3bSteps.filter((s) => s.ok).length, total: p3bSteps.length },
    phase4: { passed: p4Steps.filter((s) => s.ok).length, total: p4Steps.length },
    phase5a: { passed: p5aSteps.filter((s) => s.ok).length, total: p5aSteps.length },
    totalElapsedMs: Number(totalElapsedMs.toFixed(1)),
    release: releaseInfo,
    peakBenchRatios: {
      bun: peakBun !== null ? Number(peakBun.toFixed(2)) : null,
      node: peakNode !== null ? Number(peakNode.toFixed(2)) : null,
      p4Bun: p4PeakBun,
      p4Node: p4PeakNode,
    },
    benchmarks: benchResults,
    phase4Benchmarks: p4BenchResults,
    phase3bInfo: p3bInfo,
    steps,
  };

  if (jsonOut) {
    writeFileSync(jsonOut, JSON.stringify(report, null, 2), "utf8");
  }

  console.log(
    `\n=== Phase 5A Exit Gate Summary: ${report.status} ` +
      `(${passed}/${steps.length} steps | P1: ${report.phase1.passed}/${report.phase1.total}, ` +
      `P2: ${report.phase2.passed}/${report.phase2.total}, P3A: ${report.phase3a.passed}/${report.phase3a.total}, ` +
      `P3B: ${report.phase3b.passed}/${report.phase3b.total}, P4: ${report.phase4.passed}/${report.phase4.total}, ` +
      `P5A: ${report.phase5a.passed}/${report.phase5a.total} | ` +
      `bin: ${String(releaseInfo.binMiB ?? "?")} MiB | ` +
      `P4 peak Opt/Hand: Bun ${p4PeakBun !== null ? p4PeakBun.toFixed(2) + "x" : "?"}, Node ${p4PeakNode !== null ? p4PeakNode.toFixed(2) + "x" : "?"} | ` +
      `${(totalElapsedMs / 1000).toFixed(1)} s) ===`,
  );
  if (failed > 0) process.exit(1);
}

main();
