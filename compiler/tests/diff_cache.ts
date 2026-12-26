/**
 * Taut Phase 1 — Incremental `.tmi` Cache & Latency Test Suite (`diff_cache.ts`)
 *
 * Cross-runtime safe on BOTH Bun 1.4.5 (JSC) and Node v26.15.1 (V8).
 *
 * Tests `tautc build --js --cache-dir <dir> --json` and `tautc cache clean <dir>`
 * on a 10-module diamond DAG plus a 3-flagship-core project:
 *   1. Cold build compiles all 10 modules and writes valid `TMI1` `.tmi` files.
 *   2. Warm no-op rebuild hits 100% cache (`recompiled_modules: []`, median `< 15 ms`).
 *   3. Whitespace/comment-only edit in leaf `Mod.Base` triggers 0 downstream rebuilds.
 *   4. Body-only edit in middle `Mod.D` recompiles ONLY `Mod.D` (`length === 1`,
 *      median `< 50 ms`), 0 downstream rebuilds, and executes with new behavior.
 *   5. Public domain-bound edit in `Mod.D` recompiles exact minimal transitive
 *      dependents (`Mod.D`, `Mod.G`, `Mod.H`, `Mod.I`) and matches clean cold build
 *      byte-for-byte across all `.mjs`, `.d.ts`, and `.mjs.map` outputs.
 *   6. Flipping `--runtime-check-specs` invalidates `fp_codegen` and matches clean
 *      cold `--runtime-check-specs` build byte-for-byte.
 *   7. Bit-flipped, truncated, and empty `.tmi` files recover cleanly without crashing
 *      and produce byte-identical outputs.
 *   8. `tautc cache clean <dir>` removes all `.tmi` files so next build is cold.
 *   9. 3 flagship cores (`Billing.Ledger`, `Inventory.Reserve`, `Billing.Invoice`)
 *      cold -> warm no-op (`recompiled_modules: []`) + live facade sanity calls.
 *
 * Usage:
 *   bun run compiler/tests/diff_cache.ts <path-to-tautc>
 *   node compiler/tests/diff_cache.ts <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const CORES_DIR = resolve(REPO_ROOT, "phase0/0b-verify/cores");

const WARM_NOOP_GATE_MS = 15.0;
const BODY_EDIT_GATE_MS = 50.0;

// =============================================================================
// Helpers
// =============================================================================

function fail(msg: string): never {
  throw new Error(msg);
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) fail(msg);
}

function assertEq<T>(actual: T, expected: T, label: string): void {
  if (!Object.is(actual, expected)) {
    fail(`${label}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

function assertDeepEq(actual: unknown, expected: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) fail(`${label}: expected ${b}, got ${a}`);
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

interface BuildCacheJson {
  ok: boolean;
  out_dir?: string;
  cache_dir?: string;
  cache_hits?: number;
  cache_misses?: number;
  recompiled_modules?: string[];
  skipped_modules?: string[];
  elapsed_ms?: number;
  diagnostics?: unknown[];
}

function runTautc(
  binPath: string,
  args: string[],
): { status: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; wallMs: number } {
  for (let attempt = 0; attempt < 2; attempt++) {
    const t0 = performance.now();
    const proc = spawnSync(binPath, args, {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeout: 30_000,
    });
    const wallMs = performance.now() - t0;
    if (proc.error && (proc.error as NodeJS.ErrnoException).code === "ETIMEDOUT" && attempt === 0) {
      continue;
    }
    if (proc.error) throw proc.error;
    return {
      status: proc.status,
      signal: proc.signal,
      stdout: proc.stdout ?? "",
      stderr: proc.stderr ?? "",
      wallMs,
    };
  }
  throw new Error("unreachable retry exhaustion");
}

function buildProject(
  binPath: string,
  projDir: string,
  outDir: string,
  cacheDir: string | null,
  runtimeCheckSpecs = false,
): { meta: BuildCacheJson; wallMs: number } {
  const args = ["build", "--js", "--json", "--out", outDir];
  if (runtimeCheckSpecs) args.push("--runtime-check-specs");
  if (cacheDir !== null) args.push("--cache-dir", cacheDir);
  else args.push("--no-cache");
  args.push(projDir);

  const proc = runTautc(binPath, args);
  assert(
    proc.signal === null && proc.status === 0,
    `tautc build failed (status=${proc.status} sig=${proc.signal}): ${(proc.stderr || proc.stdout).slice(0, 400)}`,
  );
  let meta: BuildCacheJson;
  try {
    meta = JSON.parse(proc.stdout.trim()) as BuildCacheJson;
  } catch (e) {
    fail(`invalid JSON from tautc: ${proc.stdout.slice(0, 300)} (${String(e)})`);
  }
  assert(meta.ok, `tautc build ok=false: ${JSON.stringify(meta.diagnostics)}`);
  return { meta, wallMs: proc.wallMs };
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
}

function snapshotDir(dir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (cur: string, prefix: string) => {
    for (const ent of readdirSync(cur, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const abs = join(cur, ent.name);
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(abs, rel);
      else out.set(rel, readFileSync(abs));
    }
  };
  walk(dir, "");
  return out;
}

function assertDirsByteEqual(actualDir: string, expectedDir: string, label: string): void {
  const a = snapshotDir(actualDir);
  const b = snapshotDir(expectedDir);
  assertDeepEq([...a.keys()], [...b.keys()], `${label}: file list`);
  for (const [name, bufB] of b) {
    const bufA = a.get(name)!;
    assert(bufA.equals(bufB), `${label}: byte mismatch in ${name} (${bufA.length} vs ${bufB.length} bytes)`);
  }
}

function listTmiFiles(cacheDir: string): string[] {
  if (!existsSync(cacheDir)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name.endsWith(".tmi")) out.push(p);
    }
  };
  walk(cacheDir);
  return out.sort();
}

// =============================================================================
// 10-Module Diamond DAG Fixture
// =============================================================================
//   Mod.Base
//    ├── Mod.A -> Mod.D (domain DVal) -> Mod.G, Mod.H -> Mod.I
//    │         -> Mod.E -> Mod.H -> Mod.I
//    ├── Mod.B -> Mod.D, Mod.F -> Mod.I
//    └── Mod.C -> Mod.E, Mod.F -> Mod.I

function makeDagFiles(opts: {
  baseExtra?: string;
  dDelta?: number;
  dMax?: number;
} = {}): Record<string, string> {
  const baseExtra = opts.baseExtra ?? "";
  const dDelta = opts.dDelta ?? 10;
  const dMax = opts.dMax ?? 100;

  return {
    "src/Mod/Base.tt": `${baseExtra}module Mod.Base
level L3
realm shared

pub fn base(x: Int) -> Int = { x + 1 }
`,
    "src/Mod/A.tt": `module Mod.A
level L3
realm shared
import Mod.Base

pub fn compute(x: Int) -> Int = { Mod.Base.base(x: x) + 2 }
`,
    "src/Mod/B.tt": `module Mod.B
level L3
realm shared
import Mod.Base

pub fn compute(x: Int) -> Int = { Mod.Base.base(x: x) + 3 }
`,
    "src/Mod/C.tt": `module Mod.C
level L3
realm shared
import Mod.Base

pub fn compute(x: Int) -> Int = { Mod.Base.base(x: x) + 4 }
`,
    "src/Mod/D.tt": `module Mod.D
level L3
realm shared
import Mod.A
import Mod.B

pub domain DVal = Int in 0..=${dMax}

pub fn compute(x: Int) -> Int = { Mod.A.compute(x: x) + Mod.B.compute(x: x) + ${dDelta} }
`,
    "src/Mod/E.tt": `module Mod.E
level L3
realm shared
import Mod.A
import Mod.C

pub fn compute(x: Int) -> Int = { Mod.A.compute(x: x) + Mod.C.compute(x: x) + 20 }
`,
    "src/Mod/F.tt": `module Mod.F
level L3
realm shared
import Mod.B
import Mod.C

pub fn compute(x: Int) -> Int = { Mod.B.compute(x: x) + Mod.C.compute(x: x) + 30 }
`,
    "src/Mod/G.tt": `module Mod.G
level L3
realm shared
import Mod.D

pub fn compute(x: Int) -> Int = { Mod.D.compute(x: x) + 40 }
`,
    "src/Mod/H.tt": `module Mod.H
level L3
realm shared
import Mod.D
import Mod.E

pub fn compute(x: Int) -> Int = { Mod.D.compute(x: x) + Mod.E.compute(x: x) + 50 }
`,
    "src/Mod/I.tt": `module Mod.I
level L3
realm shared
import Mod.F
import Mod.G
import Mod.H

pub export fn total(x: Int) -> Int uses {} = {
  Mod.F.compute(x: x) + Mod.G.compute(x: x) + Mod.H.compute(x: x)
}
`,
  };
}

function expectedDagTotal(x: number, dDelta: number): number {
  const base = x + 1;
  const a = base + 2;
  const b = base + 3;
  const c = base + 4;
  const d = a + b + dDelta;
  const e = a + c + 20;
  const f = b + c + 30;
  const g = d + 40;
  const h = d + e + 50;
  return f + g + h;
}

// =============================================================================
// Main Suite
// =============================================================================

async function main(): Promise<void> {
  const binPath = process.argv[2];
  if (!binPath) {
    console.error("Usage: bun run compiler/tests/diff_cache.ts <path-to-tautc>");
    console.error("       node compiler/tests/diff_cache.ts <path-to-tautc>");
    process.exit(2);
  }

  const workDir = mkdtempSync(join(tmpdir(), "taut-cache-test-"));
  const projDir = join(workDir, "dag");
  const outDir = join(workDir, "out");
  const cacheDir = join(workDir, "cache");
  const coldOut = join(workDir, "cold");
  const coldSpecOut = join(workDir, "cold-spec");
  const coresProj = join(workDir, "cores");
  const coresOut = join(workDir, "cores-out");
  const coresCache = join(workDir, "cores-cache");
  let seq = 0;

  try {
    mkdirSync(outDir, { recursive: true });
    mkdirSync(cacheDir, { recursive: true });
    writeFiles(projDir, makeDagFiles());

    // 1. Cold build: all 10 modules compiled & valid TMI1 files written
    const cold = buildProject(binPath, projDir, outDir, cacheDir, false);
    assertEq(cold.meta.recompiled_modules?.length, 10, "cold build recompiled_modules len");
    assertEq(cold.meta.cache_hits ?? 0, 0, "cold build cache_hits");
    const tmis = listTmiFiles(cacheDir);
    assertEq(tmis.length, 10, "cold build wrote 10 .tmi files");
    for (const p of tmis) {
      const buf = readFileSync(p);
      assert(buf.length >= 16, `tmi too small: ${p}`);
      assertEq(buf.subarray(0, 4).toString("ascii"), "TMI1", `tmi magic in ${p}`);
    }

    // 2. Warm no-op rebuild (5 runs): 100% cache hit, median < 15 ms (compiler elapsed_ms & check wall-clock)
    const warmElapsed: number[] = [];
    const warmWall: number[] = [];
    for (let i = 0; i < 5; i++) {
      const w = buildProject(binPath, projDir, outDir, cacheDir, false);
      assertDeepEq(w.meta.recompiled_modules ?? [], [], `warm run ${i} recompiled_modules`);
      assertEq(w.meta.cache_hits, 10, `warm run ${i} cache_hits`);
      assertEq(w.meta.cache_misses ?? 0, 0, `warm run ${i} cache_misses`);
      warmElapsed.push(w.meta.elapsed_ms ?? w.wallMs);
      warmWall.push(w.wallMs);
    }
    const warmMedMs = median(warmElapsed);
    const warmWallMedMs = median(warmWall);
    assert(
      warmMedMs < WARM_NOOP_GATE_MS,
      `warm no-op median elapsed_ms ${warmMedMs.toFixed(2)} ms >= ${WARM_NOOP_GATE_MS} ms (wall ${warmWallMedMs.toFixed(2)} ms)`,
    );

    // 3. Comment/whitespace-only edit in leaf Mod.Base -> 0 downstream rebuilds!
    writeFiles(projDir, {
      "src/Mod/Base.tt": `-- harmless leading comment\n\nmodule Mod.Base\nlevel L3\nrealm shared\n\npub fn base(x: Int) -> Int = {  x + 1  } -- trailing\n`,
    });
    const ws = buildProject(binPath, projDir, outDir, cacheDir, false);
    const wsRecomp = (ws.meta.recompiled_modules ?? []).sort();
    for (const m of wsRecomp) {
      assertEq(m, "Mod.Base", `whitespace edit must trigger 0 downstream rebuilds (saw ${JSON.stringify(wsRecomp)})`);
    }

    // 4. Body-only edit in middle Mod.D -> ONLY Mod.D recompiled, median < 50 ms, new JS behavior executes!
    const bodyElapsed: number[] = [];
    const bodyWall: number[] = [];
    const deltas = [99, 123, 77];
    for (const dDelta of deltas) {
      writeFiles(projDir, {
        "src/Mod/D.tt": `module Mod.D
level L3
realm shared
import Mod.A
import Mod.B

pub domain DVal = Int in 0..=100

pub fn compute(x: Int) -> Int = { Mod.A.compute(x: x) + Mod.B.compute(x: x) + ${dDelta} }
`,
      });
      const b = buildProject(binPath, projDir, outDir, cacheDir, false);
      assertDeepEq(b.meta.recompiled_modules, ["Mod.D"], `body-only edit delta=${dDelta} recompiled_modules`);
      assertEq(b.meta.cache_hits, 9, `body-only edit delta=${dDelta} cache_hits`);
      bodyElapsed.push(b.meta.elapsed_ms ?? b.wallMs);
      bodyWall.push(b.wallMs);

      // Copy `outDir` into a fresh directory per iteration so transitive ESM imports (`./Mod.D.mjs`)
      // bypass Bun/Node's in-process module registry cache.
      const runDir = join(workDir, `run-delta-${dDelta}-${seq++}`);
      cpSync(outDir, runDir, { recursive: true });
      const modI = (await import(pathToFileURL(join(runDir, "Mod.I.mjs")).href)) as {
        total: (x: number) => { ok: boolean; value: number };
      };
      const res = modI.total(5);
      assertEq(res.ok, true, `Mod.I.total ok after delta=${dDelta}`);
      assertEq(res.value, expectedDagTotal(5, dDelta), `Mod.I.total value after delta=${dDelta}`);
    }
    const bodyMedMs = median(bodyElapsed);
    const bodyWallMedMs = median(bodyWall);
    assert(
      bodyMedMs < BODY_EDIT_GATE_MS,
      `body-only median elapsed_ms ${bodyMedMs.toFixed(2)} ms >= ${BODY_EDIT_GATE_MS} ms (wall ${bodyWallMedMs.toFixed(2)} ms)`,
    );

    // 5. Public domain-bound edit in Mod.D (0..=100 -> 0..=200) -> exact minimal transitive set + byte-identical to cold!
    writeFiles(projDir, {
      "src/Mod/D.tt": `module Mod.D
level L3
realm shared
import Mod.A
import Mod.B

pub domain DVal = Int in 0..=200

pub fn compute(x: Int) -> Int = { Mod.A.compute(x: x) + Mod.B.compute(x: x) + 77 }
`,
    });
    const domEdit = buildProject(binPath, projDir, outDir, cacheDir, false);
    const domRecomp = [...(domEdit.meta.recompiled_modules ?? [])].sort();
    assertDeepEq(
      domRecomp,
      ["Mod.D", "Mod.G", "Mod.H", "Mod.I"],
      "domain-bound edit exact transitive dependent set",
    );
    mkdirSync(coldOut, { recursive: true });
    buildProject(binPath, projDir, coldOut, null, false);
    assertDirsByteEqual(outDir, coldOut, "domain-bound edit vs clean cold build");

    // 6. Flipping --runtime-check-specs invalidates fp_codegen & matches cold --runtime-check-specs byte-for-byte
    const specInc = buildProject(binPath, projDir, outDir, cacheDir, true);
    assertEq(specInc.meta.recompiled_modules?.length, 10, "spec flag flip recompiles all 10 modules");
    mkdirSync(coldSpecOut, { recursive: true });
    buildProject(binPath, projDir, coldSpecOut, null, true);
    assertDirsByteEqual(outDir, coldSpecOut, "--runtime-check-specs incremental vs cold");

    // 7. Corrupt (bit-flip), truncate, and empty .tmi files recover cleanly
    const tmisAfter = listTmiFiles(cacheDir);
    assert(tmisAfter.length === 10, "expected 10 .tmi files before corruption test");
    const flipPath = tmisAfter[0]!;
    const flipBuf = Buffer.from(readFileSync(flipPath));
    flipBuf[Math.floor(flipBuf.length / 2)]! ^= 0xff;
    writeFileSync(flipPath, flipBuf);
    writeFileSync(tmisAfter[1]!, readFileSync(tmisAfter[2]!).subarray(0, 12));
    writeFileSync(tmisAfter[3]!, Buffer.alloc(0));

    const recovered = buildProject(binPath, projDir, outDir, cacheDir, true);
    assert(
      (recovered.meta.recompiled_modules?.length ?? 0) >= 3,
      `expected >= 3 recovered modules, got ${JSON.stringify(recovered.meta.recompiled_modules)}`,
    );
    assertDirsByteEqual(outDir, coldSpecOut, "corruption recovery vs cold");

    // 8. tautc cache clean <dir>
    const cleanProc = runTautc(binPath, ["cache", "clean", cacheDir]);
    assert(
      cleanProc.signal === null && cleanProc.status === 0,
      `tautc cache clean failed: ${(cleanProc.stderr || cleanProc.stdout).slice(0, 300)}`,
    );
    assertEq(listTmiFiles(cacheDir).length, 0, "cache clean removed all .tmi files");
    const postClean = buildProject(binPath, projDir, outDir, cacheDir, true);
    assertEq(postClean.meta.recompiled_modules?.length, 10, "post-clean build is fully cold");
    assertEq(postClean.meta.cache_hits ?? 0, 0, "post-clean build cache_hits");

    // 9. 3 flagship cores cold -> warm no-op + live facade sanity check
    mkdirSync(coresOut, { recursive: true });
    mkdirSync(coresCache, { recursive: true });
    writeFiles(coresProj, {
      "src/Billing/Ledger.tt": readFileSync(resolve(CORES_DIR, "ledger.tt"), "utf8"),
      "src/Inventory/Reserve.tt": readFileSync(resolve(CORES_DIR, "inventory.tt"), "utf8"),
      "src/Billing/Invoice.tt": readFileSync(resolve(CORES_DIR, "invoice.tt"), "utf8"),
    });
    const coresCold = buildProject(binPath, coresProj, coresOut, coresCache, false);
    assertEq(coresCold.meta.recompiled_modules?.length, 3, "cores cold build count");
    const coresWarm = buildProject(binPath, coresProj, coresOut, coresCache, false);
    assertDeepEq(coresWarm.meta.recompiled_modules ?? [], [], "cores warm no-op");
    assertEq(coresWarm.meta.cache_hits, 3, "cores warm cache_hits");

    const ledMod = (await import(
      `${pathToFileURL(join(coresOut, "Billing.Ledger.mjs")).href}?v=${Date.now()}-${seq++}`
    )) as { transfer: (f: unknown, t: unknown, a: unknown) => { ok: boolean; value?: [{ balance: string }, { balance: string }] } };
    const rLed = ledMod.transfer(
      { id: "a", balance: "100.00", frozen: false },
      { id: "b", balance: "20.00", frozen: false },
      "15.00",
    );
    assertEq(rLed.ok, true, "cached ledger transfer ok");
    assertEq(rLed.value?.[0].balance, "85.00", "cached ledger from balance");

    const invMod = (await import(
      `${pathToFileURL(join(coresOut, "Inventory.Reserve.mjs")).href}?v=${Date.now()}-${seq++}`
    )) as { reserve: (r: unknown, v: number, q: number) => { ok: boolean; value?: { available: number } } };
    assertEq(invMod.reserve({ available: 20, reserved: 0, version: 1 }, 1, 5).value?.available, 15, "cached reserve");

    const invoiceMod = (await import(
      `${pathToFileURL(join(coresOut, "Billing.Invoice.mjs")).href}?v=${Date.now()}-${seq++}`
    )) as { compute_totals: (it: unknown, tr: string) => { ok: boolean; value?: { grand_total: string } } };
    assertEq(
      invoiceMod.compute_totals([{ sku: "S", unit_price: "10.00", qty: 2 }], "0.1000").value?.grand_total,
      "22.00",
      "cached invoice",
    );

    // 10. Alternating --out dirs (o1 -> o2 -> o1) + truncated output repair
    const altOut1 = join(workDir, "alt-out-1");
    const altOut2 = join(workDir, "alt-out-2");
    mkdirSync(altOut1, { recursive: true });
    mkdirSync(altOut2, { recursive: true });
    buildProject(binPath, coresProj, altOut1, coresCache, false);
    // Truncate an output file in altOut1; warm build MUST repair it byte-identically!
    writeFileSync(join(altOut1, "Billing.Ledger.mjs"), "");
    buildProject(binPath, coresProj, altOut2, coresCache, false);
    assertDirsByteEqual(altOut2, coresOut, "alternating out2 matches coresOut");
    buildProject(binPath, coresProj, altOut1, coresCache, false);
    assertDirsByteEqual(altOut1, coresOut, "alternating out1 repaired truncated file");

    // 11. Deleting an imported module on warm build MUST fail (not silently hit stale cache!)
    const delProj = join(workDir, "del-proj");
    const delOut = join(workDir, "del-out");
    const delCache = join(workDir, "del-cache");
    mkdirSync(delOut, { recursive: true });
    mkdirSync(delCache, { recursive: true });
    writeFiles(delProj, {
      "src/App/Lib.tt": `module App.Lib\nlevel L3\nrealm shared\npub fn x() -> Int = { 7 }\n`,
      "src/App/Main.tt": `module App.Main\nlevel L3\nrealm shared\nimport App.Lib\npub export fn f() -> Int uses {} = { App.Lib.x() }\n`,
    });
    buildProject(binPath, delProj, delOut, delCache, false);
    rmSync(join(delProj, "src/App/Lib.tt"), { force: true });
    const delProc = runTautc(binPath, [
      "build",
      "--js",
      "--json",
      "--out",
      delOut,
      "--cache-dir",
      delCache,
      delProj,
    ]);
    const delFailed =
      delProc.status !== 0 ||
      (() => {
        try {
          return !JSON.parse(delProc.stdout.trim()).ok;
        } catch {
          return true;
        }
      })();
    assert(delFailed, `warm build after deleting imported App.Lib MUST fail (got status=${delProc.status}, out=${delProc.stdout.slice(0, 200)})`);

    // 12. Deleting an unimported module removes stale output files from outDir
    const staleProj = join(workDir, "stale-proj");
    const staleOut = join(workDir, "stale-out");
    const staleCache = join(workDir, "stale-cache");
    mkdirSync(staleOut, { recursive: true });
    mkdirSync(staleCache, { recursive: true });
    writeFiles(staleProj, {
      "src/App/Keep.tt": `module App.Keep\nlevel L3\nrealm shared\npub export fn k() -> Int uses {} = { 1 }\n`,
      "src/App/Drop.tt": `module App.Drop\nlevel L3\nrealm shared\npub export fn d() -> Int uses {} = { 2 }\n`,
    });
    buildProject(binPath, staleProj, staleOut, staleCache, false);
    assert(existsSync(join(staleOut, "App.Drop.mjs")), "expected App.Drop.mjs before delete");
    rmSync(join(staleProj, "src/App/Drop.tt"), { force: true });
    buildProject(binPath, staleProj, staleOut, staleCache, false);
    assert(!existsSync(join(staleOut, "App.Drop.mjs")), "stale App.Drop.mjs must be removed after module deletion");

    // 13. `@complete` / fd.attrs edit invalidates cached module cleanly (P1-3)
    const attrProj = join(workDir, "attr-proj");
    const attrOut = join(workDir, "attr-out");
    const attrCache = join(workDir, "attr-cache");
    mkdirSync(attrOut, { recursive: true });
    mkdirSync(attrCache, { recursive: true });
    writeFiles(attrProj, {
      "src/App/Attr.tt": `module App.Attr\nlevel L3\nrealm shared\npub export fn f(x: Int) -> Int uses {} = { x + 1 }\n`,
    });
    buildProject(binPath, attrProj, attrOut, attrCache, false);
    writeFiles(attrProj, {
      "src/App/Attr.tt": `module App.Attr\nlevel L3\nrealm shared\n@complete\npub export fn f(x: Int) -> Int uses {} = { x + 1 }\n`,
    });
    const attrRes = buildProject(binPath, attrProj, attrOut, attrCache, false);
    assertDeepEq(
      attrRes.meta.recompiled_modules,
      ["App.Attr"],
      "adding @complete attr MUST invalidate App.Attr cache",
    );

    // 14. Truncated `_runtime.mjs` is automatically repaired on warm build (Commit 59)
    const rtPath = join(coresOut, "_runtime.mjs");
    const goodRt = readFileSync(rtPath);
    assert(goodRt.length > 100, "expected non-trivial _runtime.mjs");
    writeFileSync(rtPath, "// truncated");
    buildProject(binPath, coresProj, coresOut, coresCache, false);
    const repairedRt = readFileSync(rtPath);
    assert(
      repairedRt.equals(goodRt),
      `truncated _runtime.mjs was NOT repaired on warm build (${repairedRt.length} vs ${goodRt.length} bytes)`,
    );

    // 15. Same-destination --no-cache interleaving: build(1) -> --no-cache build(2) -> build(1) MUST return 1!
    const ilProj = join(workDir, "il-proj");
    const ilOut = join(workDir, "il-out");
    const ilCache = join(workDir, "il-cache");
    mkdirSync(ilOut, { recursive: true });
    mkdirSync(ilCache, { recursive: true });
    writeFiles(ilProj, {
      "src/App/Il.tt": `module App.Il\nlevel L3\nrealm shared\npub export fn val() -> Int uses {} = { 1 }\n`,
    });
    buildProject(binPath, ilProj, ilOut, ilCache, false);
    writeFiles(ilProj, {
      "src/App/Il.tt": `module App.Il\nlevel L3\nrealm shared\npub export fn val() -> Int uses {} = { 2 }\n`,
    });
    buildProject(binPath, ilProj, ilOut, null, false);
    writeFiles(ilProj, {
      "src/App/Il.tt": `module App.Il\nlevel L3\nrealm shared\npub export fn val() -> Int uses {} = { 1 }\n`,
    });
    buildProject(binPath, ilProj, ilOut, ilCache, false);
    const ilRunDir = join(workDir, `il-run-${seq++}`);
    cpSync(ilOut, ilRunDir, { recursive: true });
    const ilMod = (await import(pathToFileURL(join(ilRunDir, "App.Il.mjs")).href)) as {
      val: () => { ok: boolean; value: number };
    };
    assertEq(ilMod.val().value, 1, "interleaved --no-cache build must NOT leave stale 2 in out_dir");

    // 16. Alternating destinations A/B with deleted module Old: rebuilding B then A removes Old from BOTH!
    const abProj = join(workDir, "ab-proj");
    const abOutA = join(workDir, "ab-out-a");
    const abOutB = join(workDir, "ab-out-b");
    const abCache = join(workDir, "ab-cache");
    mkdirSync(abOutA, { recursive: true });
    mkdirSync(abOutB, { recursive: true });
    mkdirSync(abCache, { recursive: true });
    writeFiles(abProj, {
      "src/App/Keep.tt": `module App.Keep\nlevel L3\nrealm shared\npub export fn k() -> Int uses {} = { 1 }\n`,
      "src/App/Old.tt": `module App.Old\nlevel L3\nrealm shared\npub export fn o() -> Int uses {} = { 2 }\n`,
    });
    buildProject(binPath, abProj, abOutA, abCache, false);
    buildProject(binPath, abProj, abOutB, abCache, false);
    assert(existsSync(join(abOutA, "App.Old.mjs")), "App.Old.mjs expected in A before delete");
    assert(existsSync(join(abOutB, "App.Old.mjs")), "App.Old.mjs expected in B before delete");
    rmSync(join(abProj, "src/App/Old.tt"), { force: true });
    buildProject(binPath, abProj, abOutB, abCache, false);
    buildProject(binPath, abProj, abOutA, abCache, false);
    for (const [label, dir] of [["B", abOutB], ["A", abOutA]] as const) {
      for (const rel of [
        "App.Old.mjs",
        "App.Old.d.ts",
        "App.Old.d.mts",
        "App.Old.mjs.map",
        "_internal/App.Old.mjs",
        "_internal/App.Old.mjs.map",
      ]) {
        assert(!existsSync(join(dir, rel)), `stale ${rel} remained in destination ${label} after delete`);
      }
    }

    // 17. Generic type_params on pub opaque / struct / adt MUST NOT crash fingerprinting (#556)
    const genProj = join(workDir, "gen-proj");
    const genOut = join(workDir, "gen-out");
    const genCache = join(workDir, "gen-cache");
    mkdirSync(genOut, { recursive: true });
    mkdirSync(genCache, { recursive: true });
    writeFiles(genProj, {
      "src/App/Gen.tt": `module App.Gen
level L3
realm shared

pub opaque type Wrap(a) = a
pub struct Box(a, b) { x: a, y: b }
pub type Opt(a) =
  | None
  | Some(a)
pub type Pair(a, b) =
  | MkPair(a, b)

pub export fn id_int(n: Int) -> Int uses {} = {
  let b: Box(Int, Int) = Box { x: n, y: n }
  let o: Opt(Int) = Some(b.x)
  match o {
    None => 0,
    Some(v) => v,
  }
}
`,
    });
    const genCold = buildProject(binPath, genProj, genOut, genCache, false);
    assertDeepEq(genCold.meta.recompiled_modules, ["App.Gen"], "generic cold build compiles App.Gen");
    const genWarm = buildProject(binPath, genProj, genOut, genCache, false);
    assertDeepEq(genWarm.meta.recompiled_modules ?? [], [], "generic warm build is no-op");
    assertEq(genWarm.meta.cache_hits, 1, "generic warm build hits cache");

    // 18. TypeKind.FnTy fails/uses with large id_pool MUST NOT crash + invalidates on change (#578 P0-1)
    const fnTyProj = join(workDir, "fnty-proj");
    const fnTyOut = join(workDir, "fnty-out");
    const fnTyCache = join(workDir, "fnty-cache");
    mkdirSync(fnTyOut, { recursive: true });
    mkdirSync(fnTyCache, { recursive: true });
    writeFiles(fnTyProj, {
      "src/App/Base.tt": `module App.Base
level L1
realm server

pub cap CapA in realm server
pub cap CapB in realm server
pub error E1 =
  | Bad
pub error E2 =
  | Worse

pub fn pad(x: (Int, Int, Int, Int, Int, Int, Int, Int, Int, Int, Int, Int, Int, Int, Int)) -> Int = { x.0 }
pub fn use_h(h: fn(Int, Int) -> Int fails E1 uses { CapA }, x: Int) -> Int fails E1 uses { CapA } = { h(x, 1)? }
`,
      "src/App/Caller.tt": `module App.Caller
level L1
realm server
import App.Base

pub export fn run(x: Int) -> Int uses {} = { x + 1 }
`,
    });
    const fnCold = buildProject(binPath, fnTyProj, fnTyOut, fnTyCache, false);
    assertDeepEq(fnCold.meta.recompiled_modules, ["App.Base", "App.Caller"], "FnTy cold build");
    writeFiles(fnTyProj, {
      "src/App/Base.tt": `module App.Base
level L1
realm server

pub cap CapA in realm server
pub cap CapB in realm server
pub error E1 =
  | Bad
pub error E2 =
  | Worse

pub fn pad(x: (Int, Int, Int, Int, Int, Int, Int, Int, Int, Int, Int, Int, Int, Int, Int)) -> Int = { x.0 }
pub fn use_h(h: fn(Int, Int) -> Int fails E1 uses { CapB }, x: Int) -> Int fails E1 uses { CapB } = { h(x, 1)? }
`,
    });
    const fnEdit = buildProject(binPath, fnTyProj, fnTyOut, fnTyCache, false);
    assertDeepEq(fnEdit.meta.recompiled_modules, ["App.Base", "App.Caller"], "FnTy uses edit invalidates downstream");

    // 19. Capability realm_mask narrowing (`server | client` -> `server`) invalidates downstream (#578 P1)
    const capProj = join(workDir, "cap-proj");
    const capOut = join(workDir, "cap-out");
    const capCache = join(workDir, "cap-cache");
    mkdirSync(capOut, { recursive: true });
    mkdirSync(capCache, { recursive: true });
    writeFiles(capProj, {
      "src/App/Cap.tt": `module App.Cap
level L1
realm server

pub cap Db in realm server | client
`,
      "src/App/Use.tt": `module App.Use
level L1
realm server
import App.Cap

pub export fn ok() -> Int uses {} = { 1 }
`,
    });
    buildProject(binPath, capProj, capOut, capCache, false);
    writeFiles(capProj, {
      "src/App/Cap.tt": `module App.Cap
level L1
realm server

pub cap Db in realm server
`,
    });
    const capEdit = buildProject(binPath, capProj, capOut, capCache, false);
    assertDeepEq(capEdit.meta.recompiled_modules, ["App.Cap", "App.Use"], "cap realm_mask change invalidates downstream");

    // 20. Leading `--` comment before `import` preserves raw_imports (no false rebuilds & keeps edge!) (#578 P1)
    const cmtProj = join(workDir, "cmt-proj");
    const cmtOut = join(workDir, "cmt-out");
    const cmtCache = join(workDir, "cmt-cache");
    mkdirSync(cmtOut, { recursive: true });
    mkdirSync(cmtCache, { recursive: true });
    writeFiles(cmtProj, {
      "src/App/Dep.tt": `module App.Dep
level L1
realm shared

pub fn d() -> Int = { 10 }
`,
      "src/App/Top.tt": `-- leading comment before module
module App.Top
level L1
realm shared
-- comment before import
import App.Dep

pub export fn f() -> Int uses {} = { App.Dep.d() }
`,
    });
    buildProject(binPath, cmtProj, cmtOut, cmtCache, false);
    writeFiles(cmtProj, {
      "src/App/Dep.tt": `module App.Dep
level L1
realm shared

pub fn d() -> Int = { 10 }
pub fn extra() -> Int = { 20 }
`,
    });
    const cmtEdit = buildProject(binPath, cmtProj, cmtOut, cmtCache, false);
    assertDeepEq(cmtEdit.meta.recompiled_modules, ["App.Dep", "App.Top"], "comment before import preserves dep edge");

    // 21. Astra cache-add.py: cached Keep -> --no-cache Keep+Old -> delete Old -> cached Keep cleans Old.* (#578 P1)
    const addProj = join(workDir, "add-proj");
    const addOut = join(workDir, "add-out");
    const addClean = join(workDir, "add-clean");
    const addCache = join(workDir, "add-cache");
    mkdirSync(addOut, { recursive: true });
    mkdirSync(addClean, { recursive: true });
    mkdirSync(addCache, { recursive: true });
    writeFiles(addProj, {
      "src/Keep.tt": `module Keep\nlevel L1\nrealm shared\npub export fn value() -> Int uses {} = { 1 }\n`,
    });
    buildProject(binPath, addProj, addOut, addCache, false);
    writeFiles(addProj, {
      "src/Old.tt": `module Old\nlevel L1\nrealm shared\npub export fn value() -> Int uses {} = { 2 }\n`,
    });
    buildProject(binPath, addProj, addOut, null, false);
    assert(existsSync(join(addOut, "Old.mjs")), "expected Old.mjs after --no-cache build");
    rmSync(join(addProj, "src/Old.tt"), { force: true });
    buildProject(binPath, addProj, addOut, addCache, false);
    buildProject(binPath, addProj, addOut, addCache, false);
    buildProject(binPath, addProj, addClean, null, false);
    assert(!existsSync(join(addOut, "Old.mjs")), "Old.mjs must be pruned after --no-cache add + delete");
    assertDirsByteEqual(addOut, addClean, "cache-add clean parity");
    // Non-Taut consumer.mjs placed in outDir MUST NOT be deleted by prune_extra_out_files!
    writeFileSync(join(addOut, "consumer.mjs"), "// hand-written consumer\nexport const ok = true;\n");
    buildProject(binPath, addProj, addOut, addCache, false);
    assert(existsSync(join(addOut, "consumer.mjs")), "non-Taut consumer.mjs must be preserved in outDir");

    // 22. Astra cache-owner.py: per-artifact ownership checks across all 4 scenarios (#595)
    for (const scenario of ["distinct-out", "same-out", "prune-map", "prune-no-cache-map"] as const) {
      const oProj = join(workDir, `owner-${scenario}-proj`);
      const oA = join(workDir, `owner-${scenario}-a`);
      const oOut = join(workDir, `owner-${scenario}-out`);
      const oCache = join(workDir, `owner-${scenario}-cache`);
      mkdirSync(oA, { recursive: true });
      mkdirSync(oOut, { recursive: true });
      mkdirSync(oCache, { recursive: true });
      writeFiles(oProj, {
        "src/Keep.tt": `module Keep\nlevel L1\nrealm shared\npub export fn value() -> Int uses {} = { 1 }\n`,
      });
      if (scenario.includes("map")) {
        buildProject(binPath, oProj, oOut, oCache, false);
      }
      writeFiles(oProj, {
        "src/Old.tt": `module Old\nlevel L1\nrealm shared\npub export fn value() -> Int uses {} = { 2 }\n`,
      });
      buildProject(
        binPath,
        oProj,
        scenario === "distinct-out" ? oA : oOut,
        scenario.includes("map") ? null : oCache,
        false,
      );
      const fixtures: Record<string, string> = {
        "Old.mjs": "export const mine = true;\n",
        "Old.mjs.map": "{\"version\":3,\"sources\":[\"mine.ts\"],\"names\":[],\"mappings\":\"AAAA\"}\n",
        "consumer.mjs": "export const mine = 1;\n",
      };
      if (!scenario.includes("map")) {
        fixtures["Old.d.ts"] = "export declare const mine: true;\n";
        fixtures["Old.d.mts"] = "export declare const mine: true;\n";
      }
      for (const [fn, content] of Object.entries(fixtures)) {
        writeFileSync(join(oOut, fn), content);
      }
      rmSync(join(oProj, "src/Old.tt"), { force: true });
      buildProject(binPath, oProj, oOut, scenario.includes("no-cache") ? null : oCache, false);
      for (const [fn, content] of Object.entries(fixtures)) {
        const fp = join(oOut, fn);
        assert(existsSync(fp), `${scenario}: handwritten ${fn} must be preserved`);
        assertEq(readFileSync(fp, "utf8"), content, `${scenario}: handwritten ${fn} contents unchanged`);
      }
    }

    // 23. Astra cache-failed-remove.py: immutable Old.mjs MUST NOT orphan Old.mjs.map & surfaces diagnostic (#622)
    if (process.platform === "darwin") {
      for (const scenario of ["cached", "prune", "prune-no-cache"] as const) {
        const uProj = join(workDir, `unlink-${scenario}-proj`);
        const uOut = join(workDir, `unlink-${scenario}-out`);
        const uCache = join(workDir, `unlink-${scenario}-cache`);
        mkdirSync(uOut, { recursive: true });
        mkdirSync(uCache, { recursive: true });
        writeFiles(uProj, {
          "src/Keep.tt": `module Keep\nlevel L1\nrealm shared\npub export fn n() -> Int uses {} = { 1 }\n`,
        });
        if (scenario !== "cached") {
          buildProject(binPath, uProj, uOut, uCache, false);
        }
        writeFiles(uProj, {
          "src/Old.tt": `module Old\nlevel L1\nrealm shared\npub export fn n() -> Int uses {} = { 1 }\n`,
        });
        buildProject(binPath, uProj, uOut, scenario === "cached" ? uCache : null, false);
        const oldJs = join(uOut, "Old.mjs");
        const oldMap = join(uOut, "Old.mjs.map");
        assert(existsSync(oldJs) && existsSync(oldMap), `${scenario}: expected Old.mjs & Old.mjs.map`);
        rmSync(join(uProj, "src/Old.tt"), { force: true });
        const lockProc = spawnSync("chflags", ["uchg", oldJs], { encoding: "utf8" });
        assertEq(lockProc.status, 0, `${scenario}: chflags uchg failed: ${lockProc.stderr}`);
        try {
          const args = ["build", "--js", "--json", "--out", uOut];
          if (scenario === "prune-no-cache") args.push("--no-cache");
          else args.push("--cache-dir", uCache);
          args.push(uProj);
          const proc = runTautc(binPath, args);
          const meta = JSON.parse(proc.stdout.trim()) as {
            ok: boolean;
            diagnostics: Array<{ code: string }>;
          };
          assertEq(meta.ok, false, `${scenario}: failed unlink MUST report ok=false`);
          assert(
            meta.diagnostics.some((d) => d.code === "StaleArtifactUnlinkFailed"),
            `${scenario}: expected StaleArtifactUnlinkFailed diag: ${JSON.stringify(meta.diagnostics)}`,
          );
          assert(existsSync(oldJs) && existsSync(oldMap), `${scenario}: Old.mjs.map MUST NOT be deleted when Old.mjs unlink fails`);
        } finally {
          spawnSync("chflags", ["nouchg", oldJs], { encoding: "utf8" });
        }
      }
    }

    // 24. Astra cache-map-owner62.py: replacing Old.mjs.map with a handwritten map while leaving generated Old.mjs MUST preserve the handwritten map
    for (const mode of ["cached", "uncached", "prune"] as const) {
      const mProj = join(workDir, `map-owner-${mode}-proj`);
      const mOut = join(workDir, `map-owner-${mode}-out`);
      const mCache = join(workDir, `map-owner-${mode}-cache`);
      mkdirSync(mOut, { recursive: true });
      mkdirSync(mCache, { recursive: true });
      writeFiles(mProj, {
        "src/Keep.tt": `module Keep\nlevel L1\nrealm shared\npub export fn n() -> Int uses {} = { 1 }\n`,
      });
      if (mode === "prune") {
        buildProject(binPath, mProj, mOut, mCache, false);
      }
      writeFiles(mProj, {
        "src/Old.tt": `module Old\nlevel L1\nrealm shared\npub export fn n() -> Int uses {} = { 1 }\n`,
      });
      buildProject(binPath, mProj, mOut, mode === "cached" ? mCache : null, false);
      rmSync(join(mProj, "src/Old.tt"), { force: true });
      const sidecar = join(mOut, "Old.mjs.map");
      const replacement = "{\"version\":3,\"sources\":[\"mine.ts\"],\"names\":[],\"mappings\":\"AAAA\"}\n";
      assert(existsSync(sidecar), `${mode}: expected Old.mjs.map`);
      assert(
        readFileSync(join(mOut, "Old.mjs"), "utf8").startsWith("// Generated by tautc (taut_js)"),
        `${mode}: expected generated Old.mjs`,
      );
      writeFileSync(sidecar, replacement);
      buildProject(binPath, mProj, mOut, mode === "uncached" ? null : mCache, false);
      assert(existsSync(sidecar), `${mode}: handwritten Old.mjs.map must be preserved`);
      assertEq(readFileSync(sidecar, "utf8"), replacement, `${mode}: handwritten Old.mjs.map contents unchanged`);
      assert(!existsSync(join(mOut, "Old.mjs")), `${mode}: generated Old.mjs must be removed`);
    }

    // 25. Astra cache-map62.py: immutable Old.mjs.map fails once (deduped diag) & is cleaned up on unlocked retry
    if (process.platform === "darwin") {
      for (const mode of ["cached", "uncached", "prune"] as const) {
        for (const layer of ["", "_internal"] as const) {
          const rProj = join(workDir, `map-retry-${mode}-${layer || "pub"}-proj`);
          const rOut = join(workDir, `map-retry-${mode}-${layer || "pub"}-out`);
          const rCache = join(workDir, `map-retry-${mode}-${layer || "pub"}-cache`);
          mkdirSync(rOut, { recursive: true });
          mkdirSync(rCache, { recursive: true });
          writeFiles(rProj, {
            "src/Keep.tt": `module Keep\nlevel L1\nrealm shared\npub export fn n() -> Int uses {} = { 1 }\n`,
          });
          if (mode === "prune") {
            buildProject(binPath, rProj, rOut, rCache, false);
          }
          writeFiles(rProj, {
            "src/Old.tt": `module Old\nlevel L1\nrealm shared\npub export fn n() -> Int uses {} = { 1 }\n`,
          });
          buildProject(binPath, rProj, rOut, mode === "cached" ? rCache : null, false);
          rmSync(join(rProj, "src/Old.tt"), { force: true });
          const oldJs = join(rOut, layer, "Old.mjs");
          const oldMap = join(rOut, layer, "Old.mjs.map");
          assert(existsSync(oldJs) && existsSync(oldMap), `${mode}/${layer}: expected Old.mjs & Old.mjs.map`);
          assert(
            readFileSync(oldMap, "utf8").includes("\"x_tautc\":true"),
            `${mode}/${layer}: expected x_tautc marker on emitted sourcemap`,
          );
          const lockProc = spawnSync("chflags", ["uchg", oldMap], { encoding: "utf8" });
          assertEq(lockProc.status, 0, `${mode}/${layer}: chflags uchg failed: ${lockProc.stderr}`);
          const args = ["build", "--js", "--json", "--out", rOut];
          if (mode === "uncached") args.push("--no-cache");
          else args.push("--cache-dir", rCache);
          args.push(rProj);
          try {
            const proc = runTautc(binPath, args);
            const meta = JSON.parse(proc.stdout.trim()) as {
              ok: boolean;
              diagnostics: Array<{ code: string; file: string }>;
            };
            assertEq(meta.ok, false, `${mode}/${layer}: locked Old.mjs.map MUST report ok=false`);
            const matching = meta.diagnostics.filter(
              (d) => d.code === "StaleArtifactUnlinkFailed" && d.file === oldMap,
            );
            assertEq(
              matching.length,
              1,
              `${mode}/${layer}: expected exactly 1 deduped StaleArtifactUnlinkFailed for ${oldMap}, got ${JSON.stringify(meta.diagnostics)}`,
            );
          } finally {
            spawnSync("chflags", ["nouchg", oldMap], { encoding: "utf8" });
          }
          const retry1 = runTautc(binPath, args);
          const retry1Meta = JSON.parse(retry1.stdout.trim()) as { ok: boolean };
          assertEq(retry1Meta.ok, true, `${mode}/${layer}: unlocked retry 1 must succeed`);
          assert(!existsSync(oldJs) && !existsSync(oldMap), `${mode}/${layer}: unlocked retry 1 must remove stale Old.mjs.map`);
          const retry2 = runTautc(binPath, args);
          const retry2Meta = JSON.parse(retry2.stdout.trim()) as { ok: boolean };
          assertEq(retry2Meta.ok, true, `${mode}/${layer}: unlocked retry 2 must succeed`);
          assert(!existsSync(oldJs) && !existsSync(oldMap), `${mode}/${layer}: unlocked retry 2 must stay clean`);
        }
      }
    }

    // 26. Astra graph65.py: inlining ModA into ModB (same exports) & deleting ModA.tt MUST recompile ModC and drop _M$ModA
    const gProj = join(workDir, "graph65-proj");
    const gOut = join(workDir, "graph65-out");
    const gClean = join(workDir, "graph65-clean");
    const gCache = join(workDir, "graph65-cache");
    mkdirSync(gOut, { recursive: true });
    mkdirSync(gClean, { recursive: true });
    mkdirSync(gCache, { recursive: true });
    const gMod = (name: string, dep: string | null, add: number) =>
      `module ${name}\nlevel L1\nrealm shared\n${dep ? `import ${dep}\n` : ""}pub export fn f(x: Int) -> Int uses {} = ${dep ? `${dep}.f(x: x)` : "x"} + ${add}\n`;
    writeFiles(gProj, {
      "src/ModA.tt": gMod("ModA", null, 1),
      "src/ModB.tt": gMod("ModB", "ModA", 1),
      "src/ModC.tt": gMod("ModC", "ModB", 1),
    });
    buildProject(binPath, gProj, gOut, gCache, false);
    buildProject(binPath, gProj, gOut, gCache, false);
    // Inline ModA into ModB (keeping ModB's signature identical) and delete ModA.tt
    writeFiles(gProj, { "src/ModB.tt": gMod("ModB", null, 2) });
    rmSync(join(gProj, "src/ModA.tt"), { force: true });
    const gRebuilt = buildProject(binPath, gProj, gOut, gCache, false);
    assert(
      gRebuilt.meta.recompiled_modules.includes("ModB") && gRebuilt.meta.recompiled_modules.includes("ModC"),
      `graph65: expected ModB and ModC recompiled, got ${JSON.stringify(gRebuilt.meta.recompiled_modules)}`,
    );
    assert(!existsSync(join(gOut, "ModA.mjs")), "graph65: ModA.mjs must be pruned");
    for (const mf of ["ModC.mjs", "_internal/ModC.mjs"]) {
      const txt = readFileSync(join(gOut, mf), "utf8");
      assert(!txt.includes("_M$ModA"), `graph65: ${mf} must not import deleted _M$ModA`);
    }
    const gWarm = buildProject(binPath, gProj, gOut, gCache, false);
    assertDeepEq(gWarm.meta.recompiled_modules, [], "graph65: subsequent warm build must be 0 recompiles");
    buildProject(binPath, gProj, gClean, null, false);
    assertDirsByteEqual(gOut, gClean, "graph65 clean parity");
    const modCUrl = pathToFileURL(join(gOut, "ModC.mjs")).href;
    const modC = (await import(modCUrl)) as { f: (x: number) => { ok: boolean; value: number } };
    assertDeepEq(modC.f(1), { ok: true, value: 4 }, "graph65: ModC.f(1) must return { ok: true, value: 4 }");

    console.log(
      JSON.stringify(
        {
          status: "PASS",
          runtime: typeof Bun !== "undefined" ? `bun-${Bun.version}` : `node-${process.version}`,
          tests: 26,
          dagModules: 10,
          warmNoopMedianElapsedMs: Number(warmMedMs.toFixed(2)),
          warmNoopMedianWallMs: Number(warmWallMedMs.toFixed(2)),
          bodyEditMedianElapsedMs: Number(bodyMedMs.toFixed(2)),
          bodyEditMedianWallMs: Number(bodyWallMedMs.toFixed(2)),
          coresWarmElapsedMs: Number((coresWarm.meta.elapsed_ms ?? coresWarm.wallMs).toFixed(2)),
          gates: {
            warmNoopMs: WARM_NOOP_GATE_MS,
            bodyEditMs: BODY_EDIT_GATE_MS,
          },
        },
        null,
        2,
      ),
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

void main();
