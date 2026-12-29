/**
 * GAP-021 — `tautc test` Automatic Tier-2 Dependency & Relative `foreign npm`
 * FFI Shim Copying, Transitive JS Helpers, Std Sidecars, Fresh Shim Execution,
 * Negative Diagnostics & Read-Only `spliit-taut` Smoke Check (`diff_gap_021_test_shims.ts`)
 *
 * Dual-engine safe on BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_gap_021_test_shims.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gap_021_test_shims.ts --bin <path-to-tautc>
 */

import { countTestZ3 as countZombieZ3 } from "./helpers/process_leaks.ts";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
    timeout: 120_000,
  });
  if (r.error) throw r.error;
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

function engineName(): string {
  return typeof (globalThis as Record<string, unknown>).Bun !== "undefined" ? "bun" : "node";
}

function collectStdFiles(root: string, dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "manifest.json" || name === "build_manifest.ts" || name === ".keep") continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) collectStdFiles(root, p, out);
    else if (st.isFile()) out.push(relative(root, p).replace(/\\/g, "/"));
  }
}

function createLiveStdCopy(mkTmp: (pfx: string) => string): string {
  const stdCopy = mkTmp("taut_gap021_std_");
  cpSync(STD_DIR, stdCopy, { recursive: true });
  const rels: string[] = [];
  collectStdFiles(stdCopy, stdCopy, rels);
  rels.sort();
  const manifest = {
    format_version: 1,
    taut_spec_version: "3.4",
    files: rels.map((rel) => {
      const buf = readFileSync(join(stdCopy, rel));
      return {
        path: rel,
        sha256: createHash("sha256").update(buf).digest("hex"),
        bytes: buf.length,
      };
    }),
  };
  writeFileSync(join(stdCopy, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return stdCopy;
}

function detectStdFlags(bin: string, probeDir: string, mkTmp: (pfx: string) => string): string[] {
  const pinned = runCmd(bin, ["--std-dir", STD_DIR, "check", probeDir]);
  if (pinned.status === 0) {
    return ["--std-dir", STD_DIR];
  }
  const stdCopy = createLiveStdCopy(mkTmp);
  return ["--std-dir", stdCopy, "--allow-unpinned-std"];
}

interface TestSuiteJson {
  ok: boolean;
  total: number;
  passed: number;
  failed: number;
  cache_hits: number;
  cache_misses: number;
  results: Array<{
    module: string;
    fn: string;
    qualified: string;
    ok: boolean;
    status: string;
    message: string;
    cached: boolean;
  }>;
  diagnostics?: Array<{ code: string; message: string }>;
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

  console.log(`=== GAP-021 tautc test Tier-2 FFI Shim Sync Suite (${engine}) ===`);

  try {
    // =========================================================================
    // §1. Multi-dep project: taut-sql-pg (`with_sim_pg`) + taut-cron
    //     (`InMemoryLeaseStore`) + custom path dep with transitive `./helper.mjs`
    //     -> `./deep.mjs` + root local shim + std sidecar `_taut_http_server.mjs`
    // =========================================================================
    const rootTmp = mkTmp("taut_gap021_main_");
    const customDep = join(rootTmp, "custom-dep");
    const appDir = join(rootTmp, "app");
    const cacheDir = join(rootTmp, "cache");

    writeProjFile(
      customDep,
      "taut.toml",
      `[package]\nname = "custom-dep"\nversion = "0.1.0"\nedition = "2026"\n`,
    );
    writeProjFile(
      customDep,
      "runtime/deep.mjs",
      `export const DEEP_BIAS = 11;\n`,
    );
    writeProjFile(
      customDep,
      "runtime/helper.mjs",
      `import { DEEP_BIAS } from "./deep.mjs";\nexport function transformVal(x) { return x * 4 + DEEP_BIAS; }\n`,
    );
    writeProjFile(
      customDep,
      "runtime/custom_shim.mjs",
      `import { transformVal } from "./helper.mjs";\nimport { createHttpHandler } from "./_taut_http_server.mjs";\nexport function custom_calc(x) { return transformVal(x); }\nexport function has_http_sidecar() { return typeof createHttpHandler === "function"; }\n`,
    );
    writeProjFile(
      customDep,
      "src/CustomDep/Bridge.tt",
      `module CustomDep.Bridge
level L1
realm server

foreign npm "../custom_shim.mjs" as CustomRt

@pure_foreign
foreign fn CustomRt.custom_calc(x: Int) -> Int
  access read
  idempotent true

@pure_foreign
foreign fn CustomRt.has_http_sidecar() -> Bool
  access read
  idempotent true

pub fn run_calc(x: Int) -> Int = CustomRt.custom_calc(x: x)
pub fn check_sidecar() -> Bool = CustomRt.has_http_sidecar()
`,
    );

    writeProjFile(
      appDir,
      "taut.toml",
      `[package]
name = "gap021_demo"
version = "0.1.0"
edition = "2026"

[dependencies]
taut-sql-pg = { path = "${join(PKGS_DIR, "taut-sql-pg")}", version = "0.1.0" }
taut-cron = { path = "${join(PKGS_DIR, "taut-cron")}", version = "0.1.0" }
custom-dep = { path = "../custom-dep", version = "0.1.0" }
`,
    );
    writeProjFile(
      appDir,
      "runtime/local_test_shim.mjs",
      `export function local_bump(x) { return x + 100; }\n`,
    );
    writeProjFile(
      appDir,
      "src/App/Tests.tt",
      `module App.Tests
level L1
realm server

import Core.Array
import Core.Option
import Core.Outcome
import Core.Text
import CustomDep.Bridge
import Std.Sql
import Std.SqlAsync
import TautCron.Runner
import TautPg.Driver

foreign npm "../local_test_shim.mjs" as LocalTestRt

@pure_foreign
foreign fn LocalTestRt.local_bump(x: Int) -> Int
  access read
  idempotent true

pub struct ItemRow {
  id: Int,
  label: Text,
}

test "TautPg with_sim_pg: migrate, insert, and query rows" uses { Host, Write, Async } fails Std.Sql.SqlError = {
  let key = "gap021-sim-pg"
  TautPg.Driver.sim_reset(key: key)
  TautPg.Driver.with_sim_pg(key: key, body: fn() => {
    let migs = [
      Std.Sql.Migration {
        version: 1,
        name: "create_items",
        sql: "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL)",
      },
    ]
    let _ = Std.SqlAsync.migrate(migrations: migs).await?
    let _ = Std.SqlAsync.execute(
      q: Std.SqlAsync.write(
        sql: "INSERT INTO items (id, label) VALUES (?, ?)",
        params: [Std.Sql.SqlParam.Int(1), Std.Sql.SqlParam.Text("alpha")],
      ),
    ).await?
    let _ = Std.SqlAsync.execute(
      q: Std.SqlAsync.write(
        sql: "INSERT INTO items (id, label) VALUES (?, ?)",
        params: [Std.Sql.SqlParam.Int(2), Std.Sql.SqlParam.Text("beta")],
      ),
    ).await?
    let rows = Std.SqlAsync.all(
      q: Std.SqlAsync.read(sql: "SELECT id, label FROM items ORDER BY id ASC", params: []),
      row: ItemRow.schema,
    ).await?
    Array.len(rows) == 2 && Array.get(rows, 0).label == "alpha" && Array.get(rows, 1).id == 2
  }).await?
}

test "TautCron InMemoryLeaseStore: 2-node race fires at-most-once" uses { Async } = {
  with_scoped_layer(TautCron.Runner.InMemoryLeaseStore, fn() => {
    let cfg_a = TautCron.Runner.RunnerConfig {
      job_id: "daily-rollup",
      node_id: "node-a",
      lease_ttl_ms: 10_000,
      poll_interval_ms: 1_000,
      max_scan_minutes: 60,
    }
    let cfg_b = TautCron.Runner.RunnerConfig {
      job_id: "daily-rollup",
      node_id: "node-b",
      lease_ttl_ms: 10_000,
      poll_interval_ms: 1_000,
      max_scan_minutes: 60,
    }
    let tick = 1_750_000_060_000
    let (tok_a, fired_a) = TautCron.Runner.try_execute_due_tick(
      cfg: cfg_a,
      scheduled_tick_ms: tick,
      now_ms: tick,
      current_token: 0,
    )
    let (_tok_b, fired_b) = TautCron.Runner.try_execute_due_tick(
      cfg: cfg_b,
      scheduled_tick_ms: tick,
      now_ms: tick,
      current_token: 0,
    )
    let a_ok = match fired_a {
      Core.Option.Option.Some(ft) => ft.node_id == "node-a" && ft.tick_ms == tick && tok_a == 1,
      Core.Option.Option.None => false,
    }
    let b_blocked = match fired_b {
      Core.Option.Option.Some(_) => false,
      Core.Option.Option.None => true,
    }
    let all_fires = TautCron.Runner.LeaseStore.fired_ticks(job_id: "daily-rollup")
    a_ok && b_blocked && Array.len(all_fires) == 1
  })
}

test "Custom path dep transitive ./helper.mjs -> ./deep.mjs shim" = {
  CustomDep.Bridge.run_calc(x: 6) == 35
}

test "Shim-referenced std sidecar _taut_http_server.mjs synced into temp dir" = {
  CustomDep.Bridge.check_sidecar()
}

test "Root package local relative foreign npm shim" = {
  LocalTestRt.local_bump(x: 7) == 107
}
`,
    );

    const stdFlags = detectStdFlags(bin, appDir, mkTmp);

    for (const rt of ["bun", "node"] as const) {
      const rJson = runCmd(bin, [
        ...stdFlags,
        "test",
        "--runtime",
        rt,
        "--no-cache",
        "--cache-dir",
        cacheDir,
        "--json",
        appDir,
      ]);
      check(
        rJson.status === 0,
        `§1 tautc test --runtime ${rt} --json failed (status=${rJson.status}):\nstdout=${rJson.stdout}\nstderr=${rJson.stderr}`,
      );
      if (rJson.status === 0) {
        const parsed = JSON.parse(rJson.stdout.trim()) as TestSuiteJson;
        check(
          parsed.ok === true && parsed.total === 5 && parsed.passed === 5 && parsed.failed === 0,
          `§1 --runtime ${rt} expected 5/5 passed, got ${rJson.stdout}`,
        );
        for (const item of parsed.results) {
          check(item.ok === true, `§1 --runtime ${rt} test failed: ${item.qualified}: ${item.message}`);
        }
      }

      // Human output mode check
      const rHuman = runCmd(bin, [
        ...stdFlags,
        "test",
        "--runtime",
        rt,
        "--no-cache",
        "--cache-dir",
        cacheDir,
        appDir,
      ]);
      check(
        rHuman.status === 0 &&
          rHuman.stdout.includes("PASS App.Tests.TautPg with_sim_pg") &&
          rHuman.stdout.includes("PASS App.Tests.TautCron InMemoryLeaseStore") &&
          rHuman.stdout.includes("PASS App.Tests.Custom path dep transitive") &&
          rHuman.stdout.includes("PASS App.Tests.Shim-referenced std sidecar") &&
          rHuman.stdout.includes("PASS App.Tests.Root package local relative"),
        `§1 --runtime ${rt} human output missing PASS lines:\nstdout=${rHuman.stdout}\nstderr=${rHuman.stderr}`,
      );
    }
    console.log(`  [§1] Multi-dep tautc test (taut-sql-pg + taut-cron + transitive dep + root shim) on bun & node: OK`);

    // =========================================================================
    // §2. Non-vacuous failure & live transitive shim refresh (even with cache on)
    // =========================================================================
    // Prime cache first
    const rPrime = runCmd(bin, [
      ...stdFlags,
      "test",
      "--runtime",
      "bun",
      "--cache-dir",
      cacheDir,
      "--json",
      appDir,
    ]);
    check(rPrime.status === 0, `§2a prime test cache failed: ${rPrime.stdout}\n${rPrime.stderr}`);

    // Mutate transitive `./helper.mjs` so `run_calc(6)` becomes `6 * 10 + 11 = 71 != 35`!
    // Foreign-dependent tests must NOT serve a stale cached PASS.
    writeProjFile(
      customDep,
      "runtime/helper.mjs",
      `import { DEEP_BIAS } from "./deep.mjs";\nexport function transformVal(x) { return x * 10 + DEEP_BIAS; }\n`,
    );
    for (const rt of ["bun", "node"] as const) {
      const rFail = runCmd(bin, [
        ...stdFlags,
        "test",
        "--runtime",
        rt,
        "--cache-dir",
        cacheDir,
        "--json",
        appDir,
      ]);
      check(
        rFail.status !== 0,
        `§2b --runtime ${rt} must fail after mutating helper.mjs (non-vacuous + no stale foreign cache), got status=0 out=${rFail.stdout}`,
      );
      if (rFail.stdout.trim().startsWith("{")) {
        const jFail = JSON.parse(rFail.stdout.trim()) as TestSuiteJson;
        check(
          jFail.ok === false && jFail.passed === 4 && jFail.failed === 1,
          `§2b --runtime ${rt} expected 4 passed / 1 failed after helper edit, got ${rFail.stdout}`,
        );
      }
    }

    // Restore helper.mjs -> passes again
    writeProjFile(
      customDep,
      "runtime/helper.mjs",
      `import { DEEP_BIAS } from "./deep.mjs";\nexport function transformVal(x) { return x * 4 + DEEP_BIAS; }\n`,
    );
    const rRestored = runCmd(bin, [
      ...stdFlags,
      "test",
      "--runtime",
      "node",
      "--cache-dir",
      cacheDir,
      "--json",
      appDir,
    ]);
    check(rRestored.status === 0, `§2c restored helper.mjs must pass again: ${rRestored.stdout}\n${rRestored.stderr}`);

    console.log(`  [§2] Non-vacuous test failure & live transitive shim refresh on bun & node: OK`);

    // =========================================================================
    // §3. Negative diagnostics: MissingForeignShim, InvalidForeignShimPath,
    //     ShimNameCollision inside `tautc test`
    // =========================================================================
    {
      const missProj = mkTmp("taut_gap021_miss_");
      writeProjFile(missProj, "taut.toml", `[package]\nname = "miss_test"\nversion = "0.1.0"\n`);
      writeProjFile(
        missProj,
        "src/Miss.tt",
        `module Miss
level L1
realm server
foreign npm "../ghost_test_shim.mjs" as Ghost
@pure_foreign
foreign fn Ghost.ping() -> Int
  access read
  idempotent true
test "calls missing shim" = Ghost.ping() == 1
`,
      );
      const rMiss = runCmd(bin, [...stdFlags, "test", "--runtime", "bun", "--no-cache", "--json", missProj]);
      check(
        rMiss.status !== 0 && rMiss.stdout.includes("MissingForeignShim"),
        `§3a missing shim must report MissingForeignShim, got status=${rMiss.status} out=${rMiss.stdout} err=${rMiss.stderr}`,
      );

      const travProj = mkTmp("taut_gap021_trav_");
      writeProjFile(travProj, "taut.toml", `[package]\nname = "trav_test"\nversion = "0.1.0"\n`);
      writeProjFile(
        travProj,
        "src/Trav.tt",
        `module Trav
level L1
realm server
foreign npm "../../escape_test_shim.mjs" as Esc
@pure_foreign
foreign fn Esc.steal() -> Int
  access read
  idempotent true
test "calls traversal shim" = Esc.steal() == 1
`,
      );
      const rTrav = runCmd(bin, [...stdFlags, "test", "--runtime", "bun", "--no-cache", "--json", travProj]);
      check(
        rTrav.status !== 0 && rTrav.stdout.includes("InvalidForeignShimPath"),
        `§3b path traversal must report InvalidForeignShimPath, got status=${rTrav.status} out=${rTrav.stdout} err=${rTrav.stderr}`,
      );

      const colRoot = mkTmp("taut_gap021_col_");
      const depA = join(colRoot, "dep-a");
      const depB = join(colRoot, "dep-b");
      const colApp = join(colRoot, "app");
      writeProjFile(depA, "taut.toml", `[package]\nname = "dep-a"\nversion = "0.1.0"\n`);
      writeProjFile(depA, "runtime/dup_shim.mjs", `export const A = 1;\n`);
      writeProjFile(depA, "src/DepA.tt", `module DepA\nlevel L1\nrealm server\npub fn a() -> Int = 1\n`);
      writeProjFile(depB, "taut.toml", `[package]\nname = "dep-b"\nversion = "0.1.0"\n`);
      writeProjFile(depB, "runtime/dup_shim.mjs", `export const B = 2;\n`);
      writeProjFile(depB, "src/DepB.tt", `module DepB\nlevel L1\nrealm server\npub fn b() -> Int = 2\n`);
      writeProjFile(
        colApp,
        "taut.toml",
        `[package]\nname = "col_test"\nversion = "0.1.0"\n[dependencies]\ndep-a = { path = "../dep-a" }\ndep-b = { path = "../dep-b" }\n`,
      );
      writeProjFile(
        colApp,
        "src/Main.tt",
        `module Main\nlevel L1\nrealm server\nimport DepA\nimport DepB\ntest "sum" = DepA.a() + DepB.b() == 3\n`,
      );
      const rCol = runCmd(bin, [...stdFlags, "test", "--runtime", "bun", "--no-cache", "--json", colApp]);
      check(
        rCol.status !== 0 && rCol.stdout.includes("ShimNameCollision"),
        `§3c shim collision must report ShimNameCollision, got status=${rCol.status} out=${rCol.stdout} err=${rCol.stderr}`,
      );

      console.log(`  [§3] Negative shim diagnostics (MissingForeignShim, InvalidForeignShimPath, ShimNameCollision): OK`);
    }

    // =========================================================================
    // §4. Read-only smoke check against `TAUT_SPLIIT_DIR`
    //     (ZERO modifications to spliit-taut — uses `--no-cache` + temp `--cache-dir`)
    // =========================================================================
    if (SPLIIT_DIR) {
      assert(existsSync(join(SPLIIT_DIR, "taut.toml")), "TAUT_SPLIIT_DIR must point to a Spliit checkout");
      const src = join(SPLIIT_DIR, "src");
      const declared = readdirSync(src, { recursive: true, encoding: "utf8" })
        .filter(file => file.endsWith(".tt"))
        .reduce((n, file) => n + (readFileSync(join(src, file), "utf8").match(/^\s*test\s+"/gm)?.length ?? 0), 0);
      assert(declared > 0, "Expected Spliit test declarations");
      const spliitCache = mkTmp("taut_gap021_spliit_cache_");
      for (const rt of ["bun", "node"] as const) {
        const rSp = runCmd(bin, [
          ...stdFlags,
          "test",
          "--runtime",
          rt,
          "--no-cache",
          "--cache-dir",
          spliitCache,
          "--json",
          SPLIIT_DIR,
        ]);
        check(
          rSp.status === 0,
          `§4 spliit-taut tautc test --runtime ${rt} failed (status=${rSp.status}):\nstdout=${rSp.stdout}\nstderr=${rSp.stderr}`,
        );
        if (rSp.status === 0) {
          const jSp = JSON.parse(rSp.stdout.trim()) as TestSuiteJson;
          check(
            jSp.ok === true && jSp.failed === 0 && jSp.passed === declared && jSp.results.length === declared && jSp.results.every((x) => x.ok),
            `§4 spliit-taut --runtime ${rt} expected ${declared} passed & 0 failed, got passed=${jSp.passed} failed=${jSp.failed}`,
          );
        }
      }
      console.log(`  [§4] Read-only spliit-taut smoke test (bun & node): OK`);
    } else {
      console.log(`  [§4] optional integration skipped (set TAUT_SPLIIT_DIR)`);
    }

    // =========================================================================
    // §5. Zero zombie Z3 processes
    // =========================================================================
    const zombies = countZombieZ3();
    check(zombies === 0, `§5 expected 0 zombie z3 processes, found ${zombies}`);
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\n=== GAP-021 summary (${engine}): ${passed} passed, ${failed} failed ===`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
