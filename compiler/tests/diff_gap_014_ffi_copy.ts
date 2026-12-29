/**
 * GAP-014 — Automatic Tier-2 Dependency & Relative `foreign npm` FFI Shim Copying,
 * Transitive JS Imports, Incremental Freshness, `--link-runtime` Compatibility,
 * Security/Collision Diagnostics & Real-World `spliit-taut` Scratch Verification
 * (`diff_gap_014_ffi_copy.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_gap_014_ffi_copy.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gap_014_ffi_copy.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import {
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
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");
const PKGS_DIR = resolve(REPO_ROOT, "packages");
const SPLIIT_DIR = process.env.TAUT_SPLIIT_DIR ? resolve(process.env.TAUT_SPLIIT_DIR) : undefined;

let passed = 0;
let failed = 0;

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    }
  }
  if (!bin) {
    for (const rel of ["../tautc", "../.blood/bin/tautc"]) {
      const c = resolve(__dirname, rel);
      if (existsSync(c)) {
        bin = c;
        break;
      }
    }
  }
  assert(bin.length > 0 && existsSync(bin), `tautc binary not found (pass --bin <path>)`);
  return bin;
}

function runCmd(bin: string, args: string[], cwd?: string) {
  const r = spawnSync(bin, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    status: r.status ?? -1,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

function listRuntimeMjs(outDir: string): { linked: string[]; individual: string[] } {
  const entries = readdirSync(outDir);
  const linked = entries.filter((f) => f.startsWith("_taut_rt.") && f.endsWith(".mjs")).sort();
  const individual = entries
    .filter((f) => (f === "_runtime.mjs" || (f.startsWith("_taut_") && !f.startsWith("_taut_rt."))) && f.endsWith(".mjs"))
    .sort();
  return { linked, individual };
}

function walkFilesSorted(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      out.push(...walkFilesSorted(join(dir, ent.name), rel));
    } else {
      out.push(rel);
    }
  }
  return out;
}

function assertDirByteIdentical(aDir: string, bDir: string, label: string): void {
  const aFiles = walkFilesSorted(aDir);
  const bFiles = walkFilesSorted(bDir);
  check(
    JSON.stringify(aFiles) === JSON.stringify(bFiles),
    `${label}: file lists differ:\n  A=${JSON.stringify(aFiles)}\n  B=${JSON.stringify(bFiles)}`,
  );
  if (JSON.stringify(aFiles) !== JSON.stringify(bFiles)) return;
  for (const rel of aFiles) {
    const ab = readFileSync(join(aDir, rel));
    const bb = readFileSync(join(bDir, rel));
    if (!ab.equals(bb)) {
      check(false, `${label}: content differs for ${rel} (${ab.length} B vs ${bb.length} B)`);
      return;
    }
  }
  check(true, `${label}: byte-identical (${aFiles.length} files)`);
}

function engineName(): string {
  return typeof (globalThis as Record<string, unknown>).Bun !== "undefined" ? "bun" : "node";
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = engineName();
  const tmpDirs: string[] = [];
  const mkTmp = (pfx: string) => {
    const d = mkdtempSync(join(tmpdir(), pfx));
    tmpDirs.push(d);
    return d;
  };

  console.log(`=== GAP-014 FFI Shim & Sidecar Auto-Copy Suite (${engine}) ===`);

  try {
    // =========================================================================
    // §1. Multi-dep app (taut-sql-pg, taut-cron, taut-prom, taut-otel, custom
    //     path dep with transitive JS imports, local root shim, explicit std
    //     foreign npm "../_taut_http_server.mjs"): ZERO manual `cp`!
    // =========================================================================
    const rootTmp = mkTmp("taut_gap014_main_");
    const customDep = join(rootTmp, "custom-ffi");
    const appDir = join(rootTmp, "app");
    const outEsm = join(rootTmp, "dist-esm");
    const outOpt = join(rootTmp, "dist-opt");
    const outCold = join(rootTmp, "dist-cold");
    const outLinked = join(rootTmp, "dist-linked");
    const cacheEsm = join(rootTmp, "cache-esm");
    const cacheLinked = join(rootTmp, "cache-linked");

    writeProjFile(
      customDep,
      "taut.toml",
      `[package]\nname = "custom-ffi"\nversion = "0.1.0"\nedition = "2026"\n`,
    );
    writeProjFile(
      customDep,
      "runtime/my_deep.mjs",
      `export const BASE_OFFSET = 7;\n`,
    );
    writeProjFile(
      customDep,
      "runtime/my_helper.mjs",
      `import { BASE_OFFSET } from "./my_deep.mjs";\nexport function scaleValue(x) { return x * 3 + BASE_OFFSET; }\n`,
    );
    writeProjFile(
      customDep,
      "runtime/my_shim.mjs",
      `import { scaleValue } from "./my_helper.mjs";\nexport function compute_custom(x) { return scaleValue(x); }\n`,
    );
    writeProjFile(
      customDep,
      "runtime/my_shim.d.ts",
      `export declare function compute_custom(x: number): number;\n`,
    );
    writeProjFile(
      customDep,
      "src/CustomFfi/Bridge.tt",
      `module CustomFfi.Bridge
level L1
realm server

foreign npm "../my_shim.mjs" as MyShim

@pure_foreign
foreign fn MyShim.compute_custom(x: Int) -> Int
  access read
  idempotent true

pub fn run_custom(x: Int) -> Int = MyShim.compute_custom(x: x)
`,
    );

    writeProjFile(
      appDir,
      "taut.toml",
      `[package]
name = "gap014_demo"
version = "0.1.0"
edition = "2026"

[dependencies]
taut-sql-pg = { path = "${join(PKGS_DIR, "taut-sql-pg")}", version = "0.1.0" }
taut-cron = { path = "${join(PKGS_DIR, "taut-cron")}", version = "0.1.0" }
taut-prom = { path = "${join(PKGS_DIR, "taut-prom")}", version = "0.1.0" }
taut-otel = { path = "${join(PKGS_DIR, "taut-otel")}", version = "0.1.0" }
custom-ffi = { path = "../custom-ffi", version = "0.1.0" }
`,
    );
    writeProjFile(
      appDir,
      "runtime/local_root_shim.mjs",
      `export function local_add_ten(x) { return x + 10; }\n`,
    );
    writeProjFile(
      appDir,
      "runtime/local_root_shim.d.ts",
      `export declare function local_add_ten(x: number): number;\n`,
    );
    writeProjFile(
      appDir,
      "src/App/Main.tt",
      `module App.Main
level L1
realm server

import Core.Option
import CustomFfi.Bridge
import Otel.Server
import Std.Host.Server
import TautCron.Runner
import TautPg.Driver
import TautProm.Policy

foreign npm "../local_root_shim.mjs" as LocalRt
foreign npm "../_taut_http_server.mjs" as HttpSrvRt

@pure_foreign
foreign fn LocalRt.local_add_ten(x: Int) -> Int
  access read
  idempotent true

pub export fn compute_all(x: Int) -> (Int, Int, Bool, Bool, Bool) = {
  let c = CustomFfi.Bridge.run_custom(x: x)
  let l = LocalRt.local_add_ten(x: x)
  TautPg.Driver.sim_reset(key: "gap014_sim")
  let pg_ok = true
  let prom_cfg = TautProm.Policy.default_config()
  let prom_denied = match TautProm.Policy.authorize_scrape(
    cfg: prom_cfg,
    method: "GET",
    path: "/metrics",
    has_valid_bearer: false,
    request_port: 8080,
  ) {
    TautProm.Policy.ScrapeGateDecision.DenyDisabled => true,
    TautProm.Policy.ScrapeGateDecision.AllowScrape => false,
    TautProm.Policy.ScrapeGateDecision.DenyMethod => false,
    TautProm.Policy.ScrapeGateDecision.DenyPath => false,
    TautProm.Policy.ScrapeGateDecision.DenyUnauthorized => false,
    TautProm.Policy.ScrapeGateDecision.DenyWrongPort => false,
  }
  let otel_cfg = Otel.Server.default_config(
    service_name: "gap014-svc",
    lock_sha256: "abc",
    build_id: "b1",
    runtime: Otel.Server.ServerRuntime.NodeOrBun,
  )
  let otel_ok = Otel.Server.should_spawn_idle_timer(cfg: otel_cfg)
  let _cron_cfg = TautCron.Runner.RunnerConfig {
    job_id: "j1",
    node_id: "n1",
    lease_ttl_ms: 5000,
    poll_interval_ms: 1000,
    max_scan_minutes: 60,
  }
  (c, l, pg_ok, prom_denied, otel_ok)
}
`,
    );

    // 1a. Cold cached build (`--js --cache-dir ... --out dist-esm`)
    const b1 = runCmd(bin, [
      "--std-dir",
      STD_DIR,
      "build",
      "--js",
      "--cache-dir",
      cacheEsm,
      "--out",
      outEsm,
      "--json",
      appDir,
    ]);
    check(b1.status === 0, `§1a cold build failed: ${b1.stdout}\n${b1.stderr}`);
    assert(b1.status === 0, "Cannot proceed without successful §1a build");

    const expectedFiles = [
      "taut_pg.mjs",
      "taut_pg.d.ts",
      "taut_cron.mjs",
      "taut_cron.d.ts",
      "taut_prom.mjs",
      "taut_prom.d.ts",
      "otel_server.mjs",
      "otel_server.d.ts",
      "otel_client.mjs",
      "otel_relay.mjs",
      "my_shim.mjs",
      "my_shim.d.ts",
      "my_helper.mjs",
      "my_deep.mjs",
      "local_root_shim.mjs",
      "local_root_shim.d.ts",
      "_taut_http_server.mjs",
      "_taut_rpc.mjs",
      "_taut_services.mjs",
      "_taut_async.mjs",
      "_runtime.mjs",
    ];
    for (const f of expectedFiles) {
      check(existsSync(join(outEsm, f)), `§1a missing auto-copied file in dist: ${f}`);
    }

    // Import and execute directly from dist with ZERO manual `cp`!
    const appMod1 = await import(pathToFileURL(join(outEsm, "App.Main.mjs")).href);
    const res1 = appMod1.compute_all(5);
    check(
      res1.ok === true && JSON.stringify(res1.value) === JSON.stringify([22, 15, true, true, true]),
      `§1a live execution expected [22,15,true,true,true], got ${JSON.stringify(res1)}`,
    );

    // Import companion shims directly from dist/
    const promRt = await import(pathToFileURL(join(outEsm, "taut_prom.mjs")).href);
    const otelRt = await import(pathToFileURL(join(outEsm, "otel_server.mjs")).href);
    const httpSrvRt = await import(pathToFileURL(join(outEsm, "_taut_http_server.mjs")).href);
    const pgRt = await import(pathToFileURL(join(outEsm, "taut_pg.mjs")).href);
    const cronRt = await import(pathToFileURL(join(outEsm, "taut_cron.mjs")).href);
    check(typeof promRt.renderPrometheusText === "function", "§1a dist/taut_prom.mjs exports renderPrometheusText");
    check(typeof otelRt.createServerExporter === "function", "§1a dist/otel_server.mjs exports createServerExporter");
    check(typeof httpSrvRt.createHttpHandler === "function", "§1a dist/_taut_http_server.mjs exports createHttpHandler");
    check(typeof pgRt.registerPgAdapter === "function", "§1a dist/taut_pg.mjs exports registerPgAdapter");
    check(typeof cronRt === "object" && cronRt !== null, "§1a dist/taut_cron.mjs imports cleanly");

    // 1b. `--opt` cold `--no-cache` build also copies all shims cleanly and executes identically
    const bOpt = runCmd(bin, [
      "--std-dir",
      STD_DIR,
      "build",
      "--js",
      "--opt",
      "--no-cache",
      "--out",
      outOpt,
      "--json",
      appDir,
    ]);
    check(bOpt.status === 0, `§1b --opt build failed: ${bOpt.stdout}\n${bOpt.stderr}`);
    for (const f of expectedFiles) {
      check(existsSync(join(outOpt, f)), `§1b --opt build missing auto-copied file: ${f}`);
    }
    const appOpt = await import(pathToFileURL(join(outOpt, "App.Main.mjs")).href);
    const resOpt = appOpt.compute_all(5);
    check(
      resOpt.ok === true && JSON.stringify(resOpt.value) === JSON.stringify([22, 15, true, true, true]),
      `§1b --opt live execution mismatch: ${JSON.stringify(resOpt)}`,
    );

    // 1c. `--no-cache` parity vs cached build
    const bCold = runCmd(bin, [
      "--std-dir",
      STD_DIR,
      "build",
      "--js",
      "--no-cache",
      "--out",
      outCold,
      "--json",
      appDir,
    ]);
    check(bCold.status === 0, `§1c --no-cache build failed: ${bCold.stdout}\n${bCold.stderr}`);
    assertDirByteIdentical(outEsm, outCold, "§1c cached vs --no-cache");

    console.log(`  [§1] Multi-dep FFI shim + transitive helper + std sidecar auto-copy (${engine}): OK`);

    // =========================================================================
    // §2. Warm incremental rebuild (0 recompiles) + shim edit refresh + stale cleanup
    // =========================================================================
    const bWarm = runCmd(bin, [
      "--std-dir",
      STD_DIR,
      "build",
      "--js",
      "--cache-dir",
      cacheEsm,
      "--out",
      outEsm,
      "--json",
      appDir,
    ]);
    check(bWarm.status === 0, `§2a warm rebuild failed: ${bWarm.stdout}\n${bWarm.stderr}`);
    const jWarm = JSON.parse(bWarm.stdout.trim()) as {
      ok: boolean;
      cache_hits: number;
      cache_misses: number;
      recompiled_modules: string[];
    };
    check(
      jWarm.ok && jWarm.cache_misses === 0 && jWarm.recompiled_modules.length === 0 && jWarm.cache_hits > 0,
      `§2a warm no-op expected 0 misses & 0 recompiles, got ${bWarm.stdout}`,
    );

    // Edit transitive helper `my_helper.mjs` (no `.tt` edits!) -> 0 `.tt` recompiles, dist refreshed!
    writeProjFile(
      customDep,
      "runtime/my_helper.mjs",
      `import { BASE_OFFSET } from "./my_deep.mjs";\nexport function scaleValue(x) { return x * 10 + BASE_OFFSET; }\n`,
    );
    const bShimEdit = runCmd(bin, [
      "--std-dir",
      STD_DIR,
      "build",
      "--js",
      "--cache-dir",
      cacheEsm,
      "--out",
      outEsm,
      "--json",
      appDir,
    ]);
    check(bShimEdit.status === 0, `§2b warm rebuild after shim edit failed: ${bShimEdit.stdout}\n${bShimEdit.stderr}`);
    const jShimEdit = JSON.parse(bShimEdit.stdout.trim()) as {
      ok: boolean;
      cache_misses: number;
      recompiled_modules: string[];
    };
    check(
      jShimEdit.ok && jShimEdit.cache_misses === 0 && jShimEdit.recompiled_modules.length === 0,
      `§2b shim-only edit must keep 0 .tt recompiles, got ${bShimEdit.stdout}`,
    );
    const updatedHelper = readFileSync(join(outEsm, "my_helper.mjs"), "utf8");
    check(
      updatedHelper.includes("x * 10 + BASE_OFFSET"),
      `§2b dist/my_helper.mjs was NOT refreshed after shim edit: ${updatedHelper}`,
    );

    // Add a new transitive helper `./my_extra.mjs` imported from `my_shim.mjs` -> copied!
    writeProjFile(customDep, "runtime/my_extra.mjs", `export const EXTRA = 100;\n`);
    writeProjFile(
      customDep,
      "runtime/my_shim.mjs",
      `import { scaleValue } from "./my_helper.mjs";\nimport { EXTRA } from "./my_extra.mjs";\nexport function compute_custom(x) { return scaleValue(x) + EXTRA; }\n`,
    );
    const bAddExtra = runCmd(bin, [
      "--std-dir",
      STD_DIR,
      "build",
      "--js",
      "--cache-dir",
      cacheEsm,
      "--out",
      outEsm,
      "--json",
      appDir,
    ]);
    check(bAddExtra.status === 0, `§2c add extra shim failed: ${bAddExtra.stdout}\n${bAddExtra.stderr}`);
    check(existsSync(join(outEsm, "my_extra.mjs")), "§2c newly imported my_extra.mjs must be copied to dist/");

    // Remove `my_extra.mjs` from `custom-ffi/runtime` and `my_shim.mjs` -> stale `dist/my_extra.mjs` pruned!
    rmSync(join(customDep, "runtime/my_extra.mjs"));
    writeProjFile(
      customDep,
      "runtime/my_shim.mjs",
      `import { scaleValue } from "./my_helper.mjs";\nexport function compute_custom(x) { return scaleValue(x); }\n`,
    );
    const bRmExtra = runCmd(bin, [
      "--std-dir",
      STD_DIR,
      "build",
      "--js",
      "--cache-dir",
      cacheEsm,
      "--out",
      outEsm,
      "--json",
      appDir,
    ]);
    check(bRmExtra.status === 0, `§2d remove extra shim failed: ${bRmExtra.stdout}\n${bRmExtra.stderr}`);
    check(!existsSync(join(outEsm, "my_extra.mjs")), "§2d stale dist/my_extra.mjs must be pruned on rebuild");

    // Verify refreshed execution in a fresh subprocess (avoids ESM module cache for my_helper.mjs)
    const execRefreshed = spawnSync(
      process.execPath,
      [
        "-e",
        `import(${JSON.stringify(pathToFileURL(join(outEsm, "App.Main.mjs")).href)}).then(m => console.log(JSON.stringify(m.compute_all(5))))`,
      ],
      { encoding: "utf8" },
    );
    check(
      execRefreshed.status === 0 && execRefreshed.stdout.trim().includes("[57,15,true,true,true]"),
      `§2e refreshed execution expected [57,15,true,true,true], got stdout=${execRefreshed.stdout} stderr=${execRefreshed.stderr}`,
    );

    console.log(`  [§2] Warm 0-miss incremental cache, shim edit refresh & stale cleanup (${engine}): OK`);

    // =========================================================================
    // §3. `--link-runtime` combined with Tier-2 path-dep FFI shims (cold + warm)
    // =========================================================================
    const bLink1 = runCmd(bin, [
      "--std-dir",
      STD_DIR,
      "build",
      "--js",
      "--link-runtime",
      "--cache-dir",
      cacheLinked,
      "--out",
      outLinked,
      "--json",
      appDir,
    ]);
    check(bLink1.status === 0, `§3a --link-runtime cold build failed: ${bLink1.stdout}\n${bLink1.stderr}`);
    const linkRts = listRuntimeMjs(outLinked);
    check(linkRts.linked.length === 1, `§3a expected 1 _taut_rt.*.mjs, got ${JSON.stringify(linkRts.linked)}`);
    check(linkRts.individual.length === 0, `§3a expected 0 individual _taut_*.mjs, got ${JSON.stringify(linkRts.individual)}`);
    for (const shim of [
      "taut_pg.mjs",
      "taut_cron.mjs",
      "taut_prom.mjs",
      "otel_server.mjs",
      "my_shim.mjs",
      "my_helper.mjs",
      "my_deep.mjs",
      "local_root_shim.mjs",
    ]) {
      check(existsSync(join(outLinked, shim)), `§3a --link-runtime missing Tier-2 shim: ${shim}`);
    }
    const appLinked = await import(pathToFileURL(join(outLinked, "App.Main.mjs")).href);
    const resLinked = appLinked.compute_all(5);
    check(
      resLinked.ok === true && JSON.stringify(resLinked.value) === JSON.stringify([57, 15, true, true, true]),
      `§3a --link-runtime live execution expected [57,15,true,true,true], got ${JSON.stringify(resLinked)}`,
    );

    // Warm no-op --link-runtime rebuild -> 0 misses
    const bLinkWarm = runCmd(bin, [
      "--std-dir",
      STD_DIR,
      "build",
      "--js",
      "--link-runtime",
      "--cache-dir",
      cacheLinked,
      "--out",
      outLinked,
      "--json",
      appDir,
    ]);
    check(bLinkWarm.status === 0, `§3b --link-runtime warm build failed: ${bLinkWarm.stdout}\n${bLinkWarm.stderr}`);
    const jLinkWarm = JSON.parse(bLinkWarm.stdout.trim()) as { ok: boolean; cache_misses: number };
    check(jLinkWarm.ok && jLinkWarm.cache_misses === 0, `§3b --link-runtime warm expected 0 misses: ${bLinkWarm.stdout}`);

    console.log(`  [§3] --link-runtime + Tier-2 FFI shims cold/warm & live execution (${engine}): OK`);

    // =========================================================================
    // §4. Negative diagnostics: missing shim, path traversal, filename collision
    // =========================================================================
    {
      // 4a. Missing declared relative shim
      const missProj = mkTmp("taut_gap014_miss_");
      writeProjFile(missProj, "taut.toml", `[package]\nname = "miss_shim"\nversion = "0.1.0"\n`);
      writeProjFile(
        missProj,
        "src/Miss.tt",
        `module Miss
level L1
realm server
foreign npm "../nonexistent_shim.mjs" as Ghost
@pure_foreign
foreign fn Ghost.ping() -> Int
  access read
  idempotent true
pub export fn go() -> Int = Ghost.ping()
`,
      );
      const rMiss = runCmd(bin, [
        "--std-dir",
        STD_DIR,
        "build",
        "--js",
        "--no-cache",
        "--out",
        join(missProj, "dist"),
        "--json",
        missProj,
      ]);
      check(
        rMiss.status !== 0 && rMiss.stdout.includes("MissingForeignShim"),
        `§4a missing shim must fail with MissingForeignShim, got status=${rMiss.status} out=${rMiss.stdout} err=${rMiss.stderr}`,
      );

      // 4b. Path traversal escaping package root
      const travProj = mkTmp("taut_gap014_trav_");
      writeProjFile(travProj, "taut.toml", `[package]\nname = "trav_shim"\nversion = "0.1.0"\n`);
      writeProjFile(
        travProj,
        "src/Trav.tt",
        `module Trav
level L1
realm server
foreign npm "../../escape_secret.mjs" as Esc
@pure_foreign
foreign fn Esc.steal() -> Int
  access read
  idempotent true
pub export fn go() -> Int = Esc.steal()
`,
      );
      const rTrav = runCmd(bin, [
        "--std-dir",
        STD_DIR,
        "build",
        "--js",
        "--no-cache",
        "--out",
        join(travProj, "dist"),
        "--json",
        travProj,
      ]);
      check(
        rTrav.status !== 0 && rTrav.stdout.includes("InvalidForeignShimPath"),
        `§4b path traversal must fail with InvalidForeignShimPath, got status=${rTrav.status} out=${rTrav.stdout} err=${rTrav.stderr}`,
      );

      // 4c. Shim filename collision between two dependencies
      const colRoot = mkTmp("taut_gap014_col_");
      const depA = join(colRoot, "dep-a");
      const depB = join(colRoot, "dep-b");
      const colApp = join(colRoot, "app");
      writeProjFile(depA, "taut.toml", `[package]\nname = "dep-a"\nversion = "0.1.0"\n`);
      writeProjFile(depA, "runtime/shared_name.mjs", `export const WHO = "A";\n`);
      writeProjFile(depA, "src/DepA.tt", `module DepA\nlevel L1\nrealm server\npub fn a() -> Int = 1\n`);
      writeProjFile(depB, "taut.toml", `[package]\nname = "dep-b"\nversion = "0.1.0"\n`);
      writeProjFile(depB, "runtime/shared_name.mjs", `export const WHO = "B";\n`);
      writeProjFile(depB, "src/DepB.tt", `module DepB\nlevel L1\nrealm server\npub fn b() -> Int = 2\n`);
      writeProjFile(
        colApp,
        "taut.toml",
        `[package]\nname = "col_app"\nversion = "0.1.0"\n[dependencies]\ndep-a = { path = "../dep-a" }\ndep-b = { path = "../dep-b" }\n`,
      );
      writeProjFile(
        colApp,
        "src/Main.tt",
        `module Main\nlevel L1\nrealm server\nimport DepA\nimport DepB\npub export fn sum() -> Int = DepA.a() + DepB.b()\n`,
      );
      const rCol = runCmd(bin, [
        "--std-dir",
        STD_DIR,
        "build",
        "--js",
        "--no-cache",
        "--out",
        join(colApp, "dist"),
        "--json",
        colApp,
      ]);
      check(
        rCol.status !== 0 && rCol.stdout.includes("ShimNameCollision"),
        `§4c shim collision must fail with ShimNameCollision, got status=${rCol.status} out=${rCol.stdout} err=${rCol.stderr}`,
      );

      console.log(`  [§4] Negative checks (MissingForeignShim, InvalidForeignShimPath, ShimNameCollision, ${engine}): OK`);
    }

    // =========================================================================
    // §5. Read-only scratch build of `TAUT_SPLIIT_DIR`
    //     into `/tmp/spliit-gap014-dist-*` (ZERO modifications to spliit-taut!)
    // =========================================================================
    if (SPLIIT_DIR) {
      assert(existsSync(join(SPLIIT_DIR, "taut.toml")), "TAUT_SPLIIT_DIR must point to a Spliit checkout");
      const spliitOut = mkTmp("spliit-gap014-dist-");
      const bSpliit = runCmd(
        bin,
        [
          "--std-dir",
          STD_DIR,
          "build",
          "--js",
          "--opt",
          "--no-cache",
          "--out",
          spliitOut,
          SPLIIT_DIR,
        ],
        SPLIIT_DIR,
      );
      check(bSpliit.status === 0, `§5 spliit-taut scratch build failed: ${bSpliit.stdout}\n${bSpliit.stderr}`);
      assert(bSpliit.status === 0, "spliit-taut scratch build failed");

      // Tier-2 telemetry adapters are optional application dependencies.
      // The required transitive closure is exercised independently in §1.
      const manifest = readFileSync(join(SPLIIT_DIR, "taut.toml"), "utf8");
      for (const [pkg, shim, name] of [
        ["taut-prom", "taut_prom.mjs", "renderPrometheusText"],
        ["taut-otel", "otel_server.mjs", "createServerExporter"],
      ]) {
        if (manifest.includes(pkg)) {
          const rt = await import(pathToFileURL(join(spliitOut, shim)).href);
          check(typeof rt[name] === "function", shim + " exports " + name);
        }
      }
      const spliitExpected = [
        "taut_pg.mjs",
        "taut_cron.mjs",
        "_taut_http_server.mjs",
        "_taut_rpc.mjs",
        "_taut_services.mjs",
        "_taut_sql.mjs",
        "_taut_async.mjs",
        "_taut_outbox.mjs",
        "_taut_pool.mjs",
        "_taut_bytes.mjs",
        "_taut_dom.mjs",
        "_taut_ui.mjs",
        "_runtime.mjs",
        "Spliit.Api.mjs",
        "Spliit.CronJobs.mjs",
      ];
      for (const f of spliitExpected) {
        check(existsSync(join(spliitOut, f)), `§5 spliit-taut scratch dist missing: ${f}`);
      }

      // Import built Spliit server modules & shims cleanly with ZERO manual `cp`!
      const sApi = await import(pathToFileURL(join(spliitOut, "Spliit.Api.mjs")).href);
      const sCron = await import(pathToFileURL(join(spliitOut, "Spliit.CronJobs.mjs")).href);
      const sHttpSrv = await import(pathToFileURL(join(spliitOut, "_taut_http_server.mjs")).href);
      const sPg = await import(pathToFileURL(join(spliitOut, "taut_pg.mjs")).href);
      check(typeof sApi.get_group === "function" && sApi.get_group_http?.method === "GET", "§5 Spliit.Api.mjs imported cleanly");
      check(typeof sCron.db_migrate === "function", "§5 Spliit.CronJobs.mjs imported cleanly");
      check(typeof sHttpSrv.createHttpHandler === "function", "§5 spliit _taut_http_server.mjs imported cleanly");
      check(typeof sPg.registerPgAdapter === "function", "§5 spliit taut_pg.mjs imported cleanly");

      console.log(`  [§5] Read-only spliit-taut scratch build -> dist/ (${engine}): OK`);
    } else {
      console.log(`  [§5] optional integration skipped (set TAUT_SPLIIT_DIR)`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\n=== GAP-014 summary (${engine}): ${passed} passed, ${failed} failed ===`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
