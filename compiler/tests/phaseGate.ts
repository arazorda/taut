/** Each phase includes all preceding checks, using the same freshly built compiler. */
import { PHASE1_DIFF_SUITES } from "./helpers/phase1_suites.ts";
import { buildRelease } from "./helpers/release.ts";
import { countTestZ3 } from "./helpers/process_leaks.ts";
import { MAX_UI_GZ_BYTES, MAX_RPC_GZ_BYTES } from "./helpers/runtime_budgets.ts";
import { lockedCopy, lockedModule } from "./rulesV1.ts";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const MAX_ASYNC_GZ_BYTES = 3584; // 3.5 KiB
const MAX_COMBINED_GZ_BYTES = 7168; // 7 KiB
const MAX_WRAPPER_LOC = 30;

const BLOOD_BIN = existsSync(resolve(homedir(), ".blood/bin/blood"))
  ? resolve(homedir(), ".blood/bin/blood")
  : "blood";

const phases = ["P1", "P2", "P3A", "P3B", "P4", "P5A", "P5B"] as const;
type Phase = typeof phases[number];

interface StepResult {
  phase: Phase;
  name: string;
  ok: boolean;
  elapsedMs: number;
  detail: string;
}

const verifiedCores = [
  ["cores/ledger.tt", "Billing.Ledger"],
  ["cores/inventory.tt", "Inventory.Reserve"],
  ["cores/invoice.tt", "Billing.Invoice"],
  ["phase2_cores/checkout_machine.tt", "Checkout.Machine"],
] as const;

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
      return `${j.status} (${j.typechecked} comparisons, ${j.ruleDiagnostics} rule diagnostics, ${j.unsound} unsound, ${j.falserej} false rejects, ${j.crashes} crashes)`;
    }
    if ("total" in j && "same" in j) return `${j.status} (${j.same} matches, ${j.checkedDifferences} checked differences, ${j.total} probes)`;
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

function runtimeBytes(name: string): Buffer {
  return readFileSync(join(REPO_ROOT, "std/runtime", `_taut_${name}.mjs`));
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

export function runPhaseGate(through: Phase): void {
  const selected = phases.slice(0, phases.indexOf(through) + 1);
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
  const scratchDir = mkdtempSync(join(tmpdir(), "taut_phase_gate_"));
  const OUT_BIN = join(scratchDir, "tautc");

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

    const optimized = buildRelease(BLOOD_BIN, COMPILER_DIR, OUT_BIN, "3");
    record({ phase: "P1", ...optimized.step });
    const compact = buildRelease(BLOOD_BIN, COMPILER_DIR, join(scratchDir, "tautc_z"), "z");
    record({ phase: "P1", ...compact.step });
    releaseInfo = { ...optimized.info, compact: compact.info };
    if (!optimized.info.buildOk) throw new Error("Optimized release failed to build");

    // 3. Phase 1 differential & fuzz suites on BOTH Bun and Node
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

    if (selected.includes("P2")) {
      // 5a. Proof parity and rule regressions on both engines.
      for (const rt of ["bun", "node"] as const) {
        const rtPrefix = rt === "bun" ? ["run"] : [];
        for (const suite of ["diff_verify", "diff_verification_rules"]) {
          const scriptPath = resolve(THIS_DIR, `${suite}.ts`);
          const r = runCmd(rt, [...rtPrefix, scriptPath, "--bin", OUT_BIN], REPO_ROOT, 300_000);
          const ok = r.signal === null && r.status === 0;
          let detail = summarizeSuiteJson(r.stdout);
          if (!ok && r.stderr.trim().length > 0 && detail.length === 0) {
            detail = r.stderr.trim().slice(0, 100);
          }
          record({ phase: "P2", name: `${rt}: ${suite}`, ok, elapsedMs: r.elapsedMs, detail });
        }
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

      // 5c. Import each verified core itself, never an incidental runtime module.
      for (const [file, moduleName] of verifiedCores) {
        const t0 = performance.now();
        const source = readFileSync(resolve(THIS_DIR, file), "utf8");
        const projDir = lockedModule(OUT_BIN, source, join(scratchDir, moduleName));
        const cacheDir = join(scratchDir, `cache_${moduleName}`);
        const outDir = join(scratchDir, `verified_${moduleName}`);
        const brCore = runCmd(
          OUT_BIN,
          ["build", "--js", "--verified", "--ci", "--cache-dir", cacheDir, "--out", outDir, projDir],
          REPO_ROOT,
          180_000,
        );
        const files = existsSync(outDir) ? readdirSync(outDir) : [];
        const mjsFiles = files.filter((f) => f.endsWith(".mjs"));
        const dtsFiles = files.filter((f) => f.endsWith(".d.ts"));
        let ok = brCore.signal === null && brCore.status === 0 && mjsFiles.includes(moduleName + ".mjs") && dtsFiles.includes(moduleName + ".d.ts");
        let detail = ok ? `emitted ${mjsFiles.length} .mjs, ${dtsFiles.length} .d.ts` : `exit=${brCore.status}: ${(brCore.stderr || brCore.stdout).trim().slice(0, 100)}`;

        if (ok) {
          const entryUrl = pathToFileURL(join(outDir, moduleName + ".mjs")).href;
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
        record({ phase: "P2", name: `build --js --verified --ci: ${moduleName}`, ok, elapsedMs: performance.now() - t0, detail });
      }
    }

    if (selected.includes("P3A")) {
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
        writeFileSync(join(syncProj, "src/SyncOnly.tt"), "module SyncOnly\nrealm shared\npub export fn add(a: Int, b: Int) -> Int = a + b\n");
        const sr = runCmd(OUT_BIN, ["build", "--js", "--cache-dir", syncCache, "--out", syncOut, syncProj], REPO_ROOT, 60_000);
        const syncHasAsync = existsSync(join(syncOut, "_taut_async.mjs"));

        const asyncGz = gzipSync(runtimeBytes("async"), { level: 9 }).length;
        const simGz = gzipSync(runtimeBytes("sim"), { level: 9 }).length;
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

      // 6c. order_service.tt pure verification (`reserve_cas` & `order_total` bare `Proved`)
      {
        const vr = runCmd(
          OUT_BIN,
          ["verify", "--ci", "--json", lockedModule(OUT_BIN, readFileSync(resolve(COMPILER_DIR, "tests/phase3a_cores/order_service.tt"), "utf8"), join(scratchDir, "order_service"))],
          REPO_ROOT,
          120_000,
        );
        let ok = false;
        let detail = `exit=${vr.status}`;
        try {
          const j = JSON.parse(vr.stdout.trim()).report as {
            modules?: Array<{ functions?: Array<{ fnName?: string; status?: string }> }>;
          };
          const fns = j.modules?.[0]?.functions ?? [];
          const rc = fns.find((f) => f.fnName === "reserve_cas")?.status;
          const ot = fns.find((f) => f.fnName === "order_total")?.status;
          ok = vr.status === 0 && rc === "Proved" && ot === "Proved";
          detail = `reserve_cas=${rc ?? "?"}, order_total=${ot ?? "?"}`;
        } catch (e) {
          detail = `invalid JSON: ${String(e)}`;
        }
        record({ phase: "P3A", name: "verify --ci: order_service", ok, elapsedMs: vr.elapsedMs, detail });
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
          const j = JSON.parse(sr.stdout.trim()).scenarios as {
            results?: Array<{ fn?: string; ok?: boolean; shrunkSwitches?: number }>;
          };
          const ts = j.results ?? [];
          const byName = new Map(ts.map((t) => [t.fn ?? "", t]));
          const bug = byName.get("double_reservation_bug");
          const fixed = byName.get("double_reservation_cas_fixed");
          ok = sr.status === 1 && ts.length === 5 &&
            bug?.ok === false && (bug.shrunkSwitches ?? 0) > 0 && fixed?.ok === true &&
            byName.get("cleanup_leak_bug")?.ok === false &&
            byName.get("cleanup_on_abort_fixed")?.ok === true &&
            byName.get("grace_timeout_virtual_clock")?.ok === false;
          detail = `${ts.length} sims: bug=${bug?.ok}(sw=${bug?.shrunkSwitches}), cas_fixed=${fixed?.ok}`;
        } catch (e) {
          detail = `invalid sim JSON (exit=${sr.status}): ${(sr.stderr || sr.stdout).trim().slice(0, 80)}`;
        }
        record({ phase: "P3A", name: `${rt}: sim_races --sim --dpor --shrink`, ok, elapsedMs: performance.now() - t0, detail });
      }
    }

    if (selected.includes("P3B")) {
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
        const vr = runCmd(OUT_BIN, ["verify", "--ci", "--json", lockedCopy(OUT_BIN, uiProj, join(scratchDir, "checkout_ui"))], REPO_ROOT, 180_000);
        let provedOk = false;
        let provedCount = 0;
        let totalMachineFns = 0;
        try {
          const j = JSON.parse(vr.stdout.trim()).report as {
            modules?: Array<{ module?: string; functions?: Array<{ fnName?: string; status?: string }> }>;
          };
          const mach = (j.modules ?? []).find((m) => m.module === "Checkout.Machine");
          const fns = mach?.functions ?? [];
          totalMachineFns = fns.length;
          provedCount = fns.filter((f) => f.status === "Proved").length;
          provedOk = vr.status === 0 && totalMachineFns > 0 && provedCount === totalMachineFns;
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
        p3bInfo.checkoutUi = { provedOk, provedCount, totalMachineFns, witnessOk, witnessRows, lowerOk, loweredCount };
        record({
          phase: "P3B",
          name: "checkout_ui verify/witness/lower",
          ok: provedOk && witnessOk && lowerOk,
          elapsedMs: performance.now() - t0,
          detail: `Machine=${provedCount}/${totalMachineFns} Proved, witnesses=${witnessRows}, lowered=${loweredCount}`,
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
          "module SyncOnly\nrealm shared\npub export fn s() -> Text = \"from './_taut_ui.mjs' and './_taut_rpc.mjs'\"\n",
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
          "module AsyncOnly\nrealm server\npub fn later(x: Int) -> Int uses { Async } = with_scope(fn(s) => x).await\n",
        );
        const ar = runCmd(OUT_BIN, ["build", "--js", "--cache-dir", asyncCache, "--out", asyncOut, asyncProj], REPO_ROOT, 60_000);
        const asyncHasAsync = existsSync(join(asyncOut, "_taut_async.mjs"));
        const asyncLeakUiRpc = existsSync(join(asyncOut, "_taut_ui.mjs")) || existsSync(join(asyncOut, "_taut_rpc.mjs"));

        const uiJs = runtimeBytes("ui");
        const rpcJs = runtimeBytes("rpc");
        const uiGz = gzipSync(uiJs, { level: 9 }).length;
        const rpcGz = gzipSync(rpcJs, { level: 9 }).length;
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
    }

    if (selected.includes("P4")) {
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
        let bOk = false;
        const bIdx = rb.stdout.lastIndexOf("\n{");
        if (bIdx >= 0) {
          try {
            const parsed = JSON.parse(rb.stdout.slice(bIdx + 1).trim()) as {
              allPass?: boolean;
              maxOptOverHand?: number;
              fusionMarkerCount?: number;
            };
            p4BenchResults[rt.label] = parsed as Record<string, unknown>;
            bOk = rb.status === 0 && rb.signal === null && parsed.allPass === true;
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
    }

    if (selected.includes("P5A")) {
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
    }

    if (selected.includes("P5B")) {
      // 10. Native C99 differential and performance checks.
      for (const [rt, file] of [["bun", "diff_phase5b.ts"], ["node", "diff_phase5b.ts"], ["bun", "bench_phase5b.ts"]] as const) {
        const r = runCmd(rt, [...(rt === "bun" ? ["run"] : []), resolve(THIS_DIR, file), "--bin", OUT_BIN], REPO_ROOT);
        record({
          phase: "P5B", name: `${rt}: ${file}`, ok: r.status === 0, elapsedMs: r.elapsedMs,
          detail: r.status === 0 ? summarizeSuiteJson(r.stdout) : (r.stderr || r.stdout).trim().slice(-200),
        });
      }
    }

    // Final solver check
    const tz = performance.now();
    const solvers = countTestZ3();
    record({
      phase: through,
      name: "zero remaining z3 processes",
      ok: solvers === 0,
      elapsedMs: performance.now() - tz,
      detail: `${solvers} solver processes in runner tree`,
    });
  } finally {
    rmSync(scratchDir, { recursive: true, force: true });
  }

  const totalElapsedMs = performance.now() - startedAll;
  const counts = selected.map(phase => {
    const rows = steps.filter(s => s.phase === phase);
    return { phase, passed: rows.filter(s => s.ok).length, total: rows.length };
  });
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
    ...Object.fromEntries(counts.map(({ phase, passed, total }) => ["phase" + phase.slice(1).toLowerCase(), { passed, total }])),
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

  const summary = counts.map(c => `${c.phase} ${c.passed}/${c.total}`).join(", ");
  console.log(`\n=== Phase ${through.slice(1)} Exit Gate Summary: ${report.status} (${passed}/${steps.length} steps | ${summary} | ${(totalElapsedMs / 1000).toFixed(1)} s) ===`);
  if (failed > 0) process.exitCode = 1;
}
