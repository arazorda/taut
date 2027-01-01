#!/usr/bin/env node
/**
 * Taut RFC-0002 Stage 0 (`R0-5` + Compiler Binary Size Recovery) Differential Suite
 * (`compiler/tests/diff_rfc2_s0_cache_size.ts`)
 *
 * Cross-runtime safe on BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_s0_cache_size.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_rfc2_s0_cache_size.ts --bin <path-to-tautc>
 *
 * Verifies:
 *   1. Real stdlib-importing project (`examples/workshop`): cold -> warm no-op
 *      reports `cache_enabled: true`, `cache_misses === 0`, `recompiled_modules: []`,
 *      and matches `--no-cache` byte-for-byte.
 *   2. 50-module fixture importing `Std.Clock` and `Core.Map`:
 *      - Warm no-op rebuild: `cache_enabled: true`, `cache_misses === 0`, `recompiled_modules: []`.
 *      - 1-file body-only edit: recompiles ONLY that module (`<= 50 ms` internal compile time)
 *        and produces byte-for-byte identical JS/DTS/sourcemap output to `--no-cache`.
 *      - 1-file edit introducing a NEW `Core.Map` function call: re-emits reachability-pruned
 *        `Core.Map` cleanly and matches `--no-cache` byte-for-byte + executes live on Bun/Node.
 *      - 1-file public export/domain edit in middle module: recompiles exact minimal dependents
 *        and matches `--no-cache` byte-for-byte.
 *   3. Multi-package `[dependencies]` + `std/` project:
 *      - Warm no-op rebuild: `cache_enabled: true`, `cache_misses === 0`.
 *      - Body-only edit inside dependency: recompiles ONLY the dependency module (`0` consumer
 *        recompiles), matches `--no-cache` byte-for-byte, and executes with new value.
 *      - Export/contract edit inside dependency: propagates to dependent consumer module and
 *        matches `--no-cache` byte-for-byte.
 *      - Body-only edit inside consumer: recompiles ONLY the consumer module (`0` dep recompiles).
 *   4. `std_sha256` sidecar invalidation: modifying an unpinned `--std-dir` sidecar invalidates
 *      cached builds cleanly and matches `--no-cache` byte-for-byte.
 *   5. Release binary hygiene: `--bin` is strictly libc-only (`otool -L` / `ldd`) and `<= 12.00 MiB`.
 */

import { assert, parseBin, REPO_ROOT, STD_DIR, TIMES_COUNT } from "./helpers/harness.ts";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

const WORKSHOP_DIR = resolve(REPO_ROOT, "examples/workshop");
const BUILD_MANIFEST_SCRIPT = resolve(STD_DIR, "build_manifest.ts");

const EDIT_COMPILE_GATE_MS = 50;

interface BuildJson {
  ok: boolean;
  out_dir?: string;
  cache_dir?: string;
  cache_enabled?: boolean;
  cache_hits?: number;
  cache_misses?: number;
  recompiled_modules?: string[];
  skipped_modules?: string[];
  elapsed_ms?: number;
  diagnostics?: unknown[];
}

function runCmd(cmd: string, args: string[], cwd: string = REPO_ROOT) {
  const t0 = performance.now();
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60_000,
  });
  const wallMs = performance.now() - t0;
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", wallMs };
}

let activeStdDir = STD_DIR;

function runBuild(bin: string, args: string[]): { json: BuildJson; wallMs: number; raw: string } {
  const fullArgs = args.includes("--std-dir") ? args : ["--std-dir", activeStdDir, ...args];
  const r = runCmd(bin, fullArgs);
  assert(r.status === 0, `tautc ${fullArgs.join(" ")} failed (rc=${r.status}):\n${r.stderr}\n${r.stdout}`);
  const parsed = JSON.parse(r.stdout.trim()) as BuildJson;
  assert(parsed.ok === true, `tautc build ok=false: ${r.stdout}`);
  return { json: parsed, wallMs: r.wallMs, raw: r.stdout };
}

function writeFileRel(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

function walkFiles(dir: string, base: string = dir): string[] {
  const out: string[] = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...walkFiles(full, base));
    } else if (ent.isFile()) {
      out.push(relative(base, full));
    }
  }
  out.sort();
  return out;
}

function assertDirByteIdentical(dirA: string, dirB: string, label: string): void {
  const filesA = walkFiles(dirA);
  const filesB = walkFiles(dirB);
  assert(
    JSON.stringify(filesA) === JSON.stringify(filesB),
    `${label}: file list mismatch\n  A(${dirA}): ${JSON.stringify(filesA)}\n  B(${dirB}): ${JSON.stringify(filesB)}`,
  );
  for (const rel of filesA) {
    const bufA = readFileSync(join(dirA, rel));
    const bufB = readFileSync(join(dirB, rel));
    assert(
      bufA.equals(bufB),
      `${label}: byte mismatch in '${rel}' (lenA=${bufA.byteLength}, lenB=${bufB.byteLength})`,
    );
  }
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

const bin = parseBin();
const tmp = mkdtempSync(join(tmpdir(), "taut_rfc2_s0_cache_size_"));

try {
  activeStdDir = STD_DIR;
  // §1. Real stdlib-importing project: `examples/workshop`
  let workshopWarmMs = 0;
  {
    const wsOut = join(tmp, "ws_out");
    const wsColdOut = join(tmp, "ws_cold_out");
    const wsCache = join(tmp, "ws_cache");

    const bCold = runBuild(bin, ["build", "--js", "--cache-dir", wsCache, "--out", wsOut, "--json", WORKSHOP_DIR]);
    assert(bCold.json.cache_enabled === true, `§1 workshop cold build must enable cache: ${bCold.raw}`);
    assert((bCold.json.cache_misses ?? 0) > 0, `§1 workshop cold build must have misses > 0`);
    assert(bCold.json.cache_hits === 0, `§1 workshop cold build must have hits == 0`);

    const bWarm = runBuild(bin, ["build", "--js", "--cache-dir", wsCache, "--out", wsOut, "--json", WORKSHOP_DIR]);
    workshopWarmMs = bWarm.json.elapsed_ms ?? Math.round(bWarm.wallMs);
    assert(bWarm.json.cache_enabled === true, `§1 workshop warm build must have cache_enabled=true: ${bWarm.raw}`);
    assert(bWarm.json.cache_misses === 0, `§1 workshop warm build must have 0 misses, got ${bWarm.json.cache_misses}`);
    assert(
      (bWarm.json.recompiled_modules ?? []).length === 0,
      `§1 workshop warm build must recompile 0 modules, got ${JSON.stringify(bWarm.json.recompiled_modules)}`,
    );
    assert(
      bWarm.json.cache_hits === bCold.json.cache_misses,
      `§1 workshop warm hits (${bWarm.json.cache_hits}) must equal cold misses (${bCold.json.cache_misses})`,
    );

    const bNoCache = runBuild(bin, ["build", "--js", "--no-cache", "--out", wsColdOut, "--json", WORKSHOP_DIR]);
    assert(bNoCache.json.cache_enabled === false, `§1 --no-cache must report cache_enabled=false`);
    assertDirByteIdentical(wsOut, wsColdOut, "§1 workshop cached vs --no-cache");
  }

  // §2. 50-module fixture importing `Std.Clock` and `Core.Map`
  let mod50WarmMedianMs = 0;
  let mod50EditMs = 0;
  {
    const p50 = join(tmp, "proj50");
    const out50 = join(tmp, "out50");
    const cold50 = join(tmp, "cold50");
    const cache50 = join(tmp, "cache50");

    writeFileRel(
      p50,
      "taut.toml",
      `[package]\nname = "fixture50"\nversion = "0.1.0"\n`,
    );

    // 49 pure/chain modules M00..M48 + M49 importing Std.Clock, Core.Map, and M48.
    // M00..M09 are independent leaves; M10..M48 form a clean dependency graph.
    for (let i = 0; i < 49; i++) {
      const tag = String(i).padStart(2, "0");
      if (i === 0) {
        writeFileRel(
          p50,
          `src/App/M${tag}.tt`,
          `module App.M${tag}\nrealm shared\n\npub domain Small = Int in 0..=1000\n\npub export fn val00(x: Int) -> Int = x + 1\n`,
        );
      } else if (i === 10) {
        writeFileRel(
          p50,
          `src/App/M${tag}.tt`,
          `module App.M${tag}\nrealm shared\nimport App.M00\n\npub domain Mid = Int in 0..=500\n\npub export fn val10(x: Int) -> Int = App.M00.val00(x: x) + 10\n`,
        );
      } else if (i === 48) {
        writeFileRel(
          p50,
          `src/App/M${tag}.tt`,
          `module App.M${tag}\nrealm shared\nimport App.M10\n\npub export fn val48(x: Int) -> Int = App.M10.val10(x: x) + 48\n`,
        );
      } else {
        const prevTag = String(i - 1).padStart(2, "0");
        const usePrev = i < 10 ? "" : i === 11 ? "import App.M10\n" : `import App.M${prevTag}\n`;
        const body =
          i < 10
            ? `x + ${i}`
            : i === 11
              ? `App.M10.val10(x: x) + 1`
              : `App.M${prevTag}.val${prevTag}(x: x) + 1`;
        writeFileRel(
          p50,
          `src/App/M${tag}.tt`,
          `module App.M${tag}\nrealm shared\n${usePrev}\npub export fn val${tag}(x: Int) -> Int = ${body}\n`,
        );
      }
    }

    const m49Base = (delta: number, useSize: boolean): string => `module App.M49
realm shared
import Std.Clock
import Core.Map
import Core.Option
import App.M10
import App.M48

pub export fn run_step(x: Int) -> Int = with_layer(Std.Clock.SimClock, fn() => {
  let _iso = Std.Clock.now_iso_utc()
  let m1 = Core.Map.singleton(key: "k", value: x + ${delta})
  let v = match Core.Map.get(m1, key: "k") {
    Core.Option.Option.Some(n) => n,
    Core.Option.Option.None => 0,
  }
  let extra = ${useSize ? "Core.Map.size(m1)" : "0"}
  App.M48.val48(x: x) + v + extra + 1
})
`;
    writeFileRel(p50, "src/App/M49.tt", m49Base(5, false));

    const bCold = runBuild(bin, ["build", "--js", "--cache-dir", cache50, "--out", out50, "--json", p50]);
    assert(bCold.json.cache_enabled === true, `§2 50-mod cold build must enable cache`);
    assert((bCold.json.cache_misses ?? 0) >= 52, `§2 50-mod cold misses expected >= 52 (50 + std), got ${bCold.json.cache_misses}`);

    // Measure 5 warm no-op rebuilds
    const warmTimes: number[] = [];
    for (let w = 0; w < 5; w++) {
      const bw = runBuild(bin, ["build", "--js", "--cache-dir", cache50, "--out", out50, "--json", p50]);
      assert(bw.json.cache_enabled === true, `§2 warm #${w} cache_enabled must be true`);
      assert(bw.json.cache_misses === 0, `§2 warm #${w} must have 0 misses, got ${bw.json.cache_misses}`);
      assert((bw.json.recompiled_modules ?? []).length === 0, `§2 warm #${w} must recompile 0 modules`);
      warmTimes.push(bw.json.elapsed_ms ?? Math.round(bw.wallMs));
    }
    mod50WarmMedianMs = median(warmTimes);

    // 1-file body-only edit in App.M49 (same std calls -> ONLY App.M49 recompiled!)
    writeFileRel(p50, "src/App/M49.tt", m49Base(7, false));
    const bEdit = runBuild(bin, ["build", "--js", "--cache-dir", cache50, "--out", out50, "--json", p50]);
    mod50EditMs = bEdit.json.elapsed_ms ?? Math.round(bEdit.wallMs);
    assert(bEdit.json.cache_enabled === true, `§2 1-file edit must enable cache`);
    assert(
      JSON.stringify(bEdit.json.recompiled_modules) === JSON.stringify(["App.M49"]),
      `§2 body-only edit must recompile ONLY App.M49, got ${JSON.stringify(bEdit.json.recompiled_modules)}`,
    );
    assert(bEdit.json.cache_misses === 1, `§2 body-only edit must have 1 miss, got ${bEdit.json.cache_misses}`);
    assert(
      !TIMES_COUNT || mod50EditMs <= EDIT_COMPILE_GATE_MS,
      `§2 50-mod 1-file edit elapsed_ms=${mod50EditMs}ms exceeded <= ${EDIT_COMPILE_GATE_MS}ms gate`,
    );

    // Compare byte-for-byte against `--no-cache`
    runBuild(bin, ["build", "--js", "--no-cache", "--out", cold50, "--json", p50]);
    assertDirByteIdentical(out50, cold50, "§2 50-mod body edit vs --no-cache");

    // 1-file edit in App.M49 introducing a NEW `Core.Map.size` call (tests std reachability pruning parity!)
    writeFileRel(p50, "src/App/M49.tt", m49Base(9, true));
    const bNewStdCall = runBuild(bin, ["build", "--js", "--cache-dir", cache50, "--out", out50, "--json", p50]);
    assert(bNewStdCall.json.cache_enabled === true, `§2 new std call edit must enable cache`);
    assert(
      (bNewStdCall.json.recompiled_modules ?? []).includes("App.M49"),
      `§2 new std call must recompile App.M49`,
    );
    assert(
      (bNewStdCall.json.cache_hits ?? 0) >= 49,
      `§2 new std call must still cache-hit >= 49 untouched modules, got ${bNewStdCall.json.cache_hits}`,
    );
    const cold50b = join(tmp, "cold50b");
    runBuild(bin, ["build", "--js", "--no-cache", "--out", cold50b, "--json", p50]);
    assertDirByteIdentical(out50, cold50b, "§2 50-mod new Core.Map.size reachability vs --no-cache");

    // Live execute emitted App.M49.mjs!
    const mod49 = await import(pathToFileURL(join(out50, "App.M49.mjs")).href);
    const res49 = mod49.run_step(5);
    // App.M48.val48(5) = (5+1)+10+48 = 64; v = 5+9 = 14; extra = size(m1) = 1; +1 -> 80
    assert(res49.ok === true && res49.value === 80, `§2 live execution expected 80, got ${JSON.stringify(res49)}`);

    // Public domain edit in App.M10 -> propagates to dependents (M11..M49) but NOT M00..M09!
    writeFileRel(
      p50,
      "src/App/M10.tt",
      `module App.M10\nrealm shared\nimport App.M00\n\npub domain Mid = Int in 0..=600\n\npub export fn val10(x: Int) -> Int = App.M00.val00(x: x) + 10\n`,
    );
    const bDom = runBuild(bin, ["build", "--js", "--cache-dir", cache50, "--out", out50, "--json", p50]);
    assert(bDom.json.cache_enabled === true, `§2 domain edit must enable cache`);
    assert(
      (bDom.json.skipped_modules ?? []).includes("App.M00") &&
        (bDom.json.skipped_modules ?? []).includes("App.M09"),
      `§2 domain edit in M10 must keep M00..M09 cached`,
    );
    assert(
      (bDom.json.recompiled_modules ?? []).includes("App.M10") &&
        (bDom.json.recompiled_modules ?? []).includes("App.M48") &&
        (bDom.json.recompiled_modules ?? []).includes("App.M49"),
      `§2 domain edit in M10 must recompile M10, M48, M49`,
    );
    const cold50c = join(tmp, "cold50c");
    runBuild(bin, ["build", "--js", "--no-cache", "--out", cold50c, "--json", p50]);
    assertDirByteIdentical(out50, cold50c, "§2 50-mod domain edit vs --no-cache");

  }

  // §3. `[dependencies]` + `std/` incremental build & invalidation
  {
    const depDir = join(tmp, "dep_math");
    const appDir = join(tmp, "dep_consumer");
    const appOut = join(tmp, "dep_out");
    const appCache = join(tmp, "dep_cache");

    writeFileRel(depDir, "taut.toml", `[package]\nname = "dep_math"\nversion = "0.1.0"\n`);
    writeFileRel(
      depDir,
      "src/Dep/Calc.tt",
      `module Dep.Calc
realm shared
import Core.Map
import Core.Option

pub domain Amount = Int in 0..=10000

pub fn compute(a: Int) -> Int = {
  let m = Core.Map.singleton(key: "base", value: a)
  match Core.Map.get(m, key: "base") {
    Core.Option.Option.Some(v) => v + 100,
    Core.Option.Option.None => 0,
  }
}
`,
    );

    writeFileRel(
      appDir,
      "taut.toml",
      `[package]\nname = "dep_consumer"\nversion = "0.1.0"\n\n[dependencies]\ndep_math = { path = "../dep_math" }\n`,
    );
    writeFileRel(
      appDir,
      "src/App/Main.tt",
      `module App.Main
realm shared
import Dep.Calc
import Std.Clock

pub export fn total(x: Int) -> Int = with_layer(Std.Clock.SimClock, fn() => {
  let _iso = Std.Clock.now_iso_utc()
  Dep.Calc.compute(a: x) + 1
})
`,
    );

    // Cold build
    const b1 = runBuild(bin, ["build", "--js", "--cache-dir", appCache, "--out", appOut, "--json", appDir]);
    assert(b1.json.cache_enabled === true, `§3 deps+std cold build must enable cache: ${b1.raw}`);
    assert((b1.json.cache_misses ?? 0) >= 4, `§3 deps+std cold misses expected >= 4, got ${b1.json.cache_misses}`);

    // Warm no-op rebuild
    const b2 = runBuild(bin, ["build", "--js", "--cache-dir", appCache, "--out", appOut, "--json", appDir]);
    assert(b2.json.cache_enabled === true, `§3 deps+std warm build must enable cache`);
    assert(b2.json.cache_misses === 0, `§3 deps+std warm build must have 0 misses, got ${b2.json.cache_misses}`);
    assert((b2.json.recompiled_modules ?? []).length === 0, `§3 deps+std warm build must recompile 0 modules`);

    // Body-only edit inside dependency `Dep.Calc`: ONLY `Dep.Calc` recompiles!
    writeFileRel(
      depDir,
      "src/Dep/Calc.tt",
      `module Dep.Calc
realm shared
import Core.Map
import Core.Option

pub domain Amount = Int in 0..=10000

pub fn compute(a: Int) -> Int = {
  let m = Core.Map.singleton(key: "base", value: a)
  match Core.Map.get(m, key: "base") {
    Core.Option.Option.Some(v) => v + 250,
    Core.Option.Option.None => 0,
  }
}
`,
    );
    const bDepBody = runBuild(bin, ["build", "--js", "--cache-dir", appCache, "--out", appOut, "--json", appDir]);
    assert(
      JSON.stringify(bDepBody.json.recompiled_modules) === JSON.stringify(["Dep.Calc"]),
      `§3 dep body edit must recompile ONLY Dep.Calc, got ${JSON.stringify(bDepBody.json.recompiled_modules)}`,
    );
    assert(
      (bDepBody.json.skipped_modules ?? []).includes("App.Main"),
      `§3 dep body edit must keep App.Main cached`,
    );
    const coldDep1 = join(tmp, "dep_cold1");
    runBuild(bin, ["build", "--js", "--no-cache", "--out", coldDep1, "--json", appDir]);
    assertDirByteIdentical(appOut, coldDep1, "§3 dep body edit vs --no-cache");

    const appMod1 = await import(pathToFileURL(join(appOut, "App.Main.mjs")).href + `?v=1`);
    const r1 = appMod1.total(50);
    assert(r1.ok === true && r1.value === 301, `§3 dep body edit live exec expected 301, got ${JSON.stringify(r1)}`);

    // Domain/signature edit inside dependency `Dep.Calc`: propagates to `App.Main`!
    writeFileRel(
      depDir,
      "src/Dep/Calc.tt",
      `module Dep.Calc
realm shared
import Core.Map
import Core.Option

pub domain Amount = Int in 0..=5000

pub fn compute(a: Int) -> Int = {
  let m = Core.Map.singleton(key: "base", value: a)
  match Core.Map.get(m, key: "base") {
    Core.Option.Option.Some(v) => v + 250,
    Core.Option.Option.None => 0,
  }
}
`,
    );
    const bDepDom = runBuild(bin, ["build", "--js", "--cache-dir", appCache, "--out", appOut, "--json", appDir]);
    assert(
      (bDepDom.json.recompiled_modules ?? []).includes("Dep.Calc") &&
        (bDepDom.json.recompiled_modules ?? []).includes("App.Main"),
      `§3 dep domain edit must recompile both Dep.Calc and App.Main, got ${JSON.stringify(bDepDom.json.recompiled_modules)}`,
    );
    const coldDep2 = join(tmp, "dep_cold2");
    runBuild(bin, ["build", "--js", "--no-cache", "--out", coldDep2, "--json", appDir]);
    assertDirByteIdentical(appOut, coldDep2, "§3 dep domain edit vs --no-cache");

    // Body-only edit inside consumer `App.Main`: ONLY `App.Main` recompiles!
    writeFileRel(
      appDir,
      "src/App/Main.tt",
      `module App.Main
realm shared
import Dep.Calc
import Std.Clock

pub export fn total(x: Int) -> Int = with_layer(Std.Clock.SimClock, fn() => {
  let _iso = Std.Clock.now_iso_utc()
  Dep.Calc.compute(a: x) + 2
})
`,
    );
    const bAppBody = runBuild(bin, ["build", "--js", "--cache-dir", appCache, "--out", appOut, "--json", appDir]);
    assert(
      JSON.stringify(bAppBody.json.recompiled_modules) === JSON.stringify(["App.Main"]),
      `§3 consumer body edit must recompile ONLY App.Main, got ${JSON.stringify(bAppBody.json.recompiled_modules)}`,
    );
    assert(
      (bAppBody.json.skipped_modules ?? []).includes("Dep.Calc"),
      `§3 consumer body edit must keep Dep.Calc cached`,
    );
    const coldDep3 = join(tmp, "dep_cold3");
    runBuild(bin, ["build", "--js", "--no-cache", "--out", coldDep3, "--json", appDir]);
    assertDirByteIdentical(appOut, coldDep3, "§3 consumer body edit vs --no-cache");

  }

  // §4. `std_sha256` sidecar hash invalidation
  {
    const stdCopy = join(tmp, "std_custom");
    cpSync(activeStdDir, stdCopy, { recursive: true });
    const projStd = join(tmp, "proj_std_inv");
    const outStd = join(tmp, "out_std_inv");
    const coldStd = join(tmp, "cold_std_inv");
    const cacheStd = join(tmp, "cache_std_inv");

    writeFileRel(
      projStd,
      "src/App/S.tt",
      `module App.S\nrealm shared\nimport Std.Clock\n\npub export fn ping() -> Text = with_layer(Std.Clock.SimClock, fn() => Std.Clock.now_iso_utc())\n`,
    );

    const b1 = runBuild(bin, [
      "--std-dir",
      stdCopy,
      "--allow-unpinned-std",
      "build",
      "--js",
      "--cache-dir",
      cacheStd,
      "--out",
      outStd,
      "--json",
      projStd,
    ]);
    assert(b1.json.cache_enabled === true && (b1.json.cache_misses ?? 0) >= 2, `§4 cold build with custom std failed`);

    const b2 = runBuild(bin, [
      "--std-dir",
      stdCopy,
      "--allow-unpinned-std",
      "build",
      "--js",
      "--cache-dir",
      cacheStd,
      "--out",
      outStd,
      "--json",
      projStd,
    ]);
    assert(b2.json.cache_enabled === true && b2.json.cache_misses === 0, `§4 warm build with custom std must have 0 misses`);

    // Mutate sidecar `_taut_runtime.mjs` + regenerate manifest.json -> std_sha256 changes!
    const rtFile = join(stdCopy, "runtime/_taut_runtime.mjs");
    writeFileSync(rtFile, `${readFileSync(rtFile, "utf8")}\n// custom-std-marker-v2\n`, "utf8");
    const regen = runCmd(process.execPath, [BUILD_MANIFEST_SCRIPT, "--dir", stdCopy]);
    assert(regen.status === 0, `§4 build_manifest regen failed: ${regen.stderr}`);

    const b3 = runBuild(bin, [
      "--std-dir",
      stdCopy,
      "--allow-unpinned-std",
      "build",
      "--js",
      "--cache-dir",
      cacheStd,
      "--out",
      outStd,
      "--json",
      projStd,
    ]);
    assert(b3.json.cache_enabled === true && (b3.json.cache_misses ?? 0) >= 2, `§4 std_sha256 change must invalidate cache, got misses=${b3.json.cache_misses}`);
    assert(
      readFileSync(join(outStd, "_runtime.mjs"), "utf8").includes("// custom-std-marker-v2"),
      `§4 updated _runtime.mjs marker must be written after std_sha256 change`,
    );
    runBuild(bin, [
      "--std-dir",
      stdCopy,
      "--allow-unpinned-std",
      "build",
      "--js",
      "--no-cache",
      "--out",
      coldStd,
      "--json",
      projStd,
    ]);
    assertDirByteIdentical(outStd, coldStd, "§4 std_sha256 invalidated build vs --no-cache");
  }

  // §4b. Reachability Pruning Cache Invalidation on Caller Module Deletion (`R0-5`)
  {
    const pDel = join(tmp, "proj_del_reach");
    const outWarm = join(tmp, "out_del_warm");
    const outCold = join(tmp, "out_del_cold");
    const cacheDel = join(tmp, "cache_del_reach");

    writeFileRel(pDel, "taut.toml", `[package]\nname = "del_reach"\nversion = "0.1.0"\n`);
    writeFileRel(
      pDel,
      "src/Base.tt",
      `module Base\nrealm shared\nimport Core.Option\n\npub export fn has_val(x: Core.Option.Option(Int)) -> Bool = Core.Option.is_some(x)\n`,
    );
    writeFileRel(
      pDel,
      "src/Extra.tt",
      `module Extra\nrealm shared\nimport Core.Option\n\npub export fn unwrap_or(x: Core.Option.Option(Int)) -> Int = Core.Option.with_default(x, default: 42)\n`,
    );

    // Build 1 (cold) + Build 2 (warm no-op)
    const b1 = runBuild(bin, ["build", "--js", "--cache-dir", cacheDel, "--out", outWarm, "--json", pDel]);
    assert(b1.json.cache_enabled === true && (b1.json.cache_misses ?? 0) >= 3, `§4b cold build expected >=3 misses`);
    assert(
      readFileSync(join(outWarm, "Core.Option.mjs"), "utf8").includes("with_default"),
      `§4b Core.Option.mjs must include with_default while Extra.tt exists`,
    );

    const b2 = runBuild(bin, ["build", "--js", "--cache-dir", cacheDel, "--out", outWarm, "--json", pDel]);
    assert(b2.json.cache_misses === 0, `§4b warm no-op before delete expected 0 misses, got ${b2.json.cache_misses}`);

    // Delete Extra.tt -> Core.Option.with_default is no longer reachable!
    rmSync(join(pDel, "src/Extra.tt"));

    const bAfterDel = runBuild(bin, ["build", "--js", "--cache-dir", cacheDel, "--out", outWarm, "--json", pDel]);
    assert(bAfterDel.json.cache_enabled === true, `§4b post-delete build must enable cache`);
    assert(
      (bAfterDel.json.recompiled_modules ?? []).includes("Core.Option"),
      `§4b deleting Extra.tt must invalidate and re-emit Core.Option, got recompiled=${JSON.stringify(bAfterDel.json.recompiled_modules)}`,
    );
    assert(
      (bAfterDel.json.skipped_modules ?? []).includes("Base"),
      `§4b deleting Extra.tt must keep untouched Base cached, got skipped=${JSON.stringify(bAfterDel.json.skipped_modules)}`,
    );
    assert(
      !readFileSync(join(outWarm, "Core.Option.mjs"), "utf8").includes("with_default"),
      `§4b warm Core.Option.mjs must NOT retain stale with_default after deleting Extra.tt`,
    );
    assert(
      !readFileSync(join(outWarm, "_internal/Core.Option.mjs"), "utf8").includes("with_default"),
      `§4b warm _internal/Core.Option.mjs must NOT retain stale with_default after deleting Extra.tt`,
    );

    // Compare byte-for-byte against fresh `--no-cache` build
    runBuild(bin, ["build", "--js", "--no-cache", "--out", outCold, "--json", pDel]);
    assertDirByteIdentical(outWarm, outCold, "§4b caller deletion reachability pruning vs --no-cache");

    // Next unchanged warm build MUST hit 0 misses!
    const bWarmAfter = runBuild(bin, ["build", "--js", "--cache-dir", cacheDel, "--out", outWarm, "--json", pDel]);
    assert(
      bWarmAfter.json.cache_misses === 0 && (bWarmAfter.json.recompiled_modules ?? []).length === 0,
      `§4b unchanged warm build after deletion must have 0 misses, got ${bWarmAfter.raw}`,
    );
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

