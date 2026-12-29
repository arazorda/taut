/**
 * Taut RFC-0002 Stage 1a / Stage 3 Driver Tooling Suite (`diff_rfc2_s1a_lock_sqlmanifest.ts`)
 *
 * Verifies on BOTH Bun and Node:
 *   §1. `taut.lock` SHA-256 Package Lockfile Pinning:
 *       - `tautc lock` on multi-package `[dependencies]` referencing real
 *         `packages/taut-money`, `packages/taut-otel`, `packages/taut-ai`
 *       - Deterministic & byte-identical `taut.lock` across repeated runs
 *       - `tautc lock --check --json`, `tautc check --locked`, `tautc build --js --locked`,
 *         and `tautc verify --locked`
 *       - Transitive dependency pinning (`app -> pkg_a -> pkg_b`)
 *       - Excluded directories (`.blood/`, `node_modules/`, `dist/`) ignored by SHA-256
 *       - Fail-closed tamper detection (modifying a dep `.tt` or `runtime/*.mjs` fails
 *         `check`/`build`/`verify` BOTH with AND without `--locked` with `LockfileMismatch`)
 *       - Stale/missing/extra dep detection (`LockfileStale`) and `--update-lock` recovery
 *       - Missing `taut.lock` with `--locked` fails closed (`LockfileMissing`); without
 *         `--locked` has zero impact on existing projects
 *       - Legacy `tautc lock` contract-lockfile preservation for non-dep projects
 *   §2. `tautc check --emit-sql-manifest <path>` (and `--emit-sql-manifest=-`):
 *       - Real `Std.Sql` project (`Sql.read`, `Sql.write`, `Sql.all`, `Sql.one`, `Sql.maybe_one`,
 *         `Sql.execute`, `Sql.concat`, `Sql.when`, `let` fragment bindings, `Sql.transaction`)
 *       - `Sql.{query,exec,frag,sql,concat,when}` & `SqlAsync.{query,exec,stream}` extraction
 *       - Exact 2^N `Sql.when` variant enumeration, nested `Sql.when`, and `<= 64` cap (`truncated: true`)
 *       - Row schema extraction (`"User.schema"` vs `null`)
 *       - Byte-for-byte JSON determinism across repeated runs
 *       - Typecheck failure writes no manifest file
 *   §3. Binary hygiene (`0 B` `libsqlite3` in `tautc`).
 *
 * Usage:
 *   bun run compiler/tests/diff_rfc2_s1a_lock_sqlmanifest.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_rfc2_s1a_lock_sqlmanifest.ts [--bin <path-to-tautc>]
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const STD_DIR = resolve(REPO_ROOT, "std");

const PKG_MONEY = resolve(REPO_ROOT, "packages/taut-money");
const PKG_OTEL = resolve(REPO_ROOT, "packages/taut-otel");
const PKG_AI = resolve(REPO_ROOT, "packages/taut-ai");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const ENGINE = isBun
  ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}`
  : `Node ${process.version}`;

let passed = 0;
let failed = 0;
const temps: string[] = [];

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL (${ENGINE}): ${msg}`);
  }
}

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
}

function resolveBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i].startsWith("--") && !bin && existsSync(args[i])) {
      bin = resolve(args[i]);
    }
  }
  if (bin && existsSync(bin)) return bin;
  for (const cand of [
    resolve(COMPILER_DIR, ".blood/bin/tautc"),
    resolve(COMPILER_DIR, "tautc"),
  ]) {
    if (existsSync(cand)) return cand;
  }
  throw new Error("Could not find tautc binary; build it or pass --bin <path>");
}

let ACTIVE_STD_DIR = STD_DIR;

/**
 * Returns `STD_DIR` directly when all files match `std/manifest.json`.
 * If running mid-branch while `std/` has unpinned updates ahead of manifest re-pinning,
 * materializes a temp pinned `std` directory from git history so strict verification
 * runs with zero `--allow-unpinned-std` bypasses.
 */
function resolvePinnedStd(baseTmp: string): string {
  const manifestPath = join(STD_DIR, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    files: Array<{ path: string; sha256: string }>;
  };
  let allMatch = true;
  for (const entry of manifest.files) {
    const p = join(STD_DIR, entry.path);
    if (!existsSync(p)) {
      allMatch = false;
      break;
    }
    const h = createHash("sha256").update(readFileSync(p)).digest("hex");
    if (h !== entry.sha256) {
      allMatch = false;
      break;
    }
  }
  if (allMatch) return STD_DIR;

  const pinStd = join(baseTmp, "pin_std");
  mkdirSync(pinStd, { recursive: true });
  cpSync(manifestPath, join(pinStd, "manifest.json"));
  for (const entry of manifest.files) {
    const dst = join(pinStd, entry.path);
    mkdirSync(dirname(dst), { recursive: true });
    const livePath = join(STD_DIR, entry.path);
    const liveBuf = existsSync(livePath) ? readFileSync(livePath) : null;
    if (liveBuf && createHash("sha256").update(liveBuf).digest("hex") === entry.sha256) {
      writeFileSync(dst, liveBuf);
      continue;
    }
    const revList = spawnSync("git", ["rev-list", "-n", "20", "HEAD", "--", `std/${entry.path}`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    const commits = revList.status === 0 ? revList.stdout.trim().split(/\s+/).filter(Boolean) : [];
    let matched: Buffer | null = null;
    for (const sha of commits) {
      const blob = spawnSync("git", ["show", `${sha}:std/${entry.path}`], {
        cwd: REPO_ROOT,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (blob.status === 0 && blob.stdout) {
        if (createHash("sha256").update(blob.stdout).digest("hex") === entry.sha256) {
          matched = blob.stdout;
          break;
        }
      }
    }
    if (!matched) {
      throw new Error(`Could not resolve pinned git blob for std/${entry.path} (${entry.sha256})`);
    }
    writeFileSync(dst, matched);
  }
  return pinStd;
}

function runTautc(bin: string, args: string[], cwd?: string) {
  const r = spawnSync(bin, ["--std-dir", ACTIVE_STD_DIR, ...args], {
    cwd: cwd ?? REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
  });
  if (r.error) throw r.error;
  return {
    status: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

interface SqlManifestJson {
  schema_version: number;
  project: string;
  migrations: Array<{
    version: number;
    name: string;
    sql: string;
    module: string;
    line: number;
  }>;
  queries: Array<{
    module: string;
    fn: string;
    file: string;
    line: number;
    is_dependency: boolean;
    mode: string;
    sql: string;
    param_count: number;
    row_schema: string | null;
    row_columns?: Array<{
      name: string;
      type: string;
      nullable: boolean;
    }>;
    has_when: boolean;
    truncated?: boolean;
    variants: Array<{
      sql: string;
      param_count: number;
      branch_bits: string;
    }>;
  }>;
}

function main(): void {
  const bin = resolveBin();
  const stdTmp = mkTmp("taut_rfc2_pinstd_");
  ACTIVE_STD_DIR = resolvePinnedStd(stdTmp);
  console.log(
    `=== RFC-0002 S1a/S3 Lockfile & SQL Manifest Suite (${ENGINE}, bin=${bin}) ===`,
  );

  // =========================================================================
  // §1a. Real Multi-Package `[dependencies]` (`taut-money`, `taut-otel`, `taut-ai`)
  // =========================================================================
  const realRoot = mkTmp("taut_rfc2_lock_real_");
  const relMoney = relative(realRoot, PKG_MONEY).split("\\").join("/");
  const relOtel = relative(realRoot, PKG_OTEL).split("\\").join("/");
  const relAi = relative(realRoot, PKG_AI).split("\\").join("/");

  writeFiles(realRoot, {
    "taut.toml": `[package]
name = "multi_pkg_app"
version = "0.1.0"
edition = "2026"

[dependencies]
taut-money = { path = "${relMoney}", version = "0.1.0" }
taut-otel = { path = "${relOtel}", version = "0.1.0" }
taut-ai = { path = "${relAi}", version = "0.1.0" }
`,
    "src/App/Main.tt": `module App.Main
level L3
realm shared

import Money.Kernel
import Otel.Policy
import TautAi.Permit

pub export fn demo_money() -> Int
  uses {}
  ensures match outcome {
    Ok(v) => v == 64,
    Fail(_) => false,
  }
= {
  let cfg = Otel.Policy.default_relay_config()
  let _ = TautAi.Permit.propose(value: "read", source_model: "m", arg_hash: "h", has_untrusted_input: false)
  let _ = Money.Kernel.split_even_base(total: Money.Kernel.WasmMinor.from_int(100), parts: Money.Kernel.WasmParts.from_int(4))
  cfg.max_batch_items
}
`,
  });

  // Missing taut.lock with --locked MUST fail closed on check, build, verify
  const chkMiss = runTautc(bin, ["check", "--locked", "--json", realRoot]);
  check(
    chkMiss.status === 1 && chkMiss.stdout.includes("LockfileMissing"),
    `§1a check --locked without taut.lock must fail with LockfileMissing: ${chkMiss.stdout} ${chkMiss.stderr}`,
  );
  const bldMiss = runTautc(bin, [
    "build",
    "--js",
    "--locked",
    "--out",
    join(realRoot, "dist-miss"),
    "--json",
    realRoot,
  ]);
  check(
    bldMiss.status === 1 && bldMiss.stdout.includes("LockfileMissing"),
    `§1a build --locked without taut.lock must fail with LockfileMissing: ${bldMiss.stdout} ${bldMiss.stderr}`,
  );
  const verMiss = runTautc(bin, ["verify", "--locked", "--json", realRoot]);
  check(
    verMiss.status === 1 && verMiss.stdout.includes("LockfileMissing"),
    `§1a verify --locked without taut.lock must fail with LockfileMissing: ${verMiss.stdout} ${verMiss.stderr}`,
  );

  // Without --locked and without taut.lock -> check passes normally (zero impact)
  const chkUnlocked = runTautc(bin, ["check", realRoot]);
  check(
    chkUnlocked.status === 0,
    `§1a check without taut.lock must succeed: ${chkUnlocked.stdout}\n${chkUnlocked.stderr}`,
  );

  // `tautc lock --json <dir>` writes deterministic `taut.lock`
  const lock1 = runTautc(bin, ["lock", "--json", realRoot]);
  check(
    lock1.status === 0,
    `§1a tautc lock --json failed: ${lock1.stdout}\n${lock1.stderr}`,
  );
  const lockFile = join(realRoot, "taut.lock");
  check(existsSync(lockFile), "§1a taut.lock must exist next to taut.toml");
  const lockTxt1 = readFileSync(lockFile, "utf8");
  const lockJson1 = JSON.parse(lock1.stdout.trim()) as {
    ok: boolean;
    status: string;
    package_count: number;
    lock_sha256: string;
    packages: Array<{
      name: string;
      version: string;
      path: string;
      sha256: string;
      file_count: number;
    }>;
  };
  check(lockJson1.ok === true && lockJson1.status === "written", "§1a lock JSON ok+written");
  check(lockJson1.package_count === 3, `§1a expected 3 locked packages, got ${lockJson1.package_count}`);
  const lockedNames = lockJson1.packages.map((p) => p.name);
  check(
    JSON.stringify(lockedNames) === JSON.stringify(["taut-ai", "taut-money", "taut-otel"]),
    `§1a packages must be sorted deterministically, got ${JSON.stringify(lockedNames)}`,
  );
  for (const p of lockJson1.packages) {
    check(/^[0-9a-f]{64}$/.test(p.sha256), `§1a ${p.name} sha256 must be 64 lower hex: ${p.sha256}`);
    check(p.file_count >= 4, `§1a ${p.name} file_count >= 4, got ${p.file_count}`);
  }

  // Idempotent re-run produces byte-identical `taut.lock`
  const lock2 = runTautc(bin, ["lock", "--json", realRoot]);
  check(lock2.status === 0, `§1a second tautc lock failed: ${lock2.stderr}`);
  const lockTxt2 = readFileSync(lockFile, "utf8");
  check(lockTxt1 === lockTxt2, "§1a taut.lock must be byte-identical across repeated runs");

  // `tautc lock --check --json` passes
  const lockChk = runTautc(bin, ["lock", "--check", "--json", realRoot]);
  check(
    lockChk.status === 0 && lockChk.stdout.includes('"status":"ok"'),
    `§1a tautc lock --check failed: ${lockChk.stdout} ${lockChk.stderr}`,
  );

  // `tautc check --locked` and `tautc build --js --locked` PASS on all 3 real packages!
  const chkLocked = runTautc(bin, ["check", "--locked", realRoot]);
  check(chkLocked.status === 0, `§1a check --locked failed: ${chkLocked.stderr}`);
  const bldLocked = runTautc(bin, [
    "build",
    "--js",
    "--locked",
    "--no-cache",
    "--out",
    join(realRoot, "dist-ok"),
    realRoot,
  ]);
  check(bldLocked.status === 0, `§1a build --js --locked failed: ${bldLocked.stderr}`);

  // `tautc verify --locked` on L3-verified real packages (`taut-money` + `taut-otel`) PASSES!
  const l3RealRoot = mkTmp("taut_rfc2_lock_l3_");
  writeFiles(l3RealRoot, {
    "taut.toml": `[package]
name = "l3_locked_app"
version = "0.1.0"

[dependencies]
taut-money = { path = "${relative(l3RealRoot, PKG_MONEY).split("\\").join("/")}", version = "0.1.0" }
taut-otel = { path = "${relative(l3RealRoot, PKG_OTEL).split("\\").join("/")}", version = "0.1.0" }
`,
    "src/App/Verified.tt": `module App.Verified
level L3
realm shared

import Money.Kernel
import Otel.Policy

pub export fn verified_check() -> Int
  uses {}
  ensures match outcome {
    Ok(v) => v == 64,
    Fail(_) => false,
  }
= {
  let _ = Money.Kernel.split_even_base(total: Money.Kernel.WasmMinor.from_int(100), parts: Money.Kernel.WasmParts.from_int(4))
  Otel.Policy.default_relay_config().max_batch_items
}
`,
  });
  check(runTautc(bin, ["lock", l3RealRoot]).status === 0, "§1a lock L3 realRoot failed");
  const verLocked = runTautc(bin, ["verify", "--locked", "--no-cache", l3RealRoot]);
  check(
    verLocked.status === 0,
    `§1a verify --locked failed: ${verLocked.stdout}\n${verLocked.stderr}`,
  );
  console.log(
    `  [§1a] Real multi-package lock (taut-ai, taut-money, taut-otel): byte-identical, --locked check/build/verify OK`,
  );

  // =========================================================================
  // §1b. Transitive Deps, Excluded Dirs, Tamper Detection & `--update-lock`
  // =========================================================================
  const tmpWs = mkTmp("taut_rfc2_lock_tamper_");
  const pkgB = join(tmpWs, "pkg_b");
  const pkgA = join(tmpWs, "pkg_a");
  const pkgC = join(tmpWs, "pkg_c");
  const appDir = join(tmpWs, "app");

  writeFiles(pkgB, {
    "taut.toml": `[package]\nname = "pkg_b"\nversion = "0.2.0"\n`,
    "src/PkgB/Core.tt": `module PkgB.Core\nlevel L3\nrealm shared\npub fn base_val() -> Int\n  uses {}\n  ensures match outcome { Ok(v) => v == 40, Fail(_) => false }\n= 40\n`,
    "runtime/rt_b.mjs": `export const rtB = 40;\n`,
    "runtime/rt_b.d.ts": `export declare const rtB: number;\n`,
    ".blood/cache/ignore.tt": `garbage`,
    "node_modules/some-pkg/index.mjs": `export const ignored = 1;`,
    "dist/bundle.mjs": `export const distIgnored = 1;`,
  });
  writeFiles(pkgA, {
    "taut.toml": `[package]\nname = "pkg_a"\nversion = "0.3.0"\n\n[dependencies]\npkg_b = { path = "../pkg_b" }\n`,
    "src/PkgA/Lib.tt": `module PkgA.Lib\nlevel L3\nrealm shared\nimport PkgB.Core\npub fn add_two() -> Int\n  uses {}\n  ensures match outcome { Ok(v) => v == 42, Fail(_) => false }\n= PkgB.Core.base_val() + 2\n`,
  });
  writeFiles(pkgC, {
    "taut.toml": `[package]\nname = "pkg_c"\nversion = "0.1.0"\n`,
    "src/PkgC/Extra.tt": `module PkgC.Extra\nlevel L3\nrealm shared\npub fn extra() -> Int = 1\n`,
  });
  writeFiles(appDir, {
    "taut.toml": `[package]\nname = "tamper_app"\nversion = "0.1.0"\n\n[dependencies]\npkg_a = { path = "../pkg_a" }\n`,
    "src/App/Use.tt": `module App.Use\nlevel L3\nrealm shared\nimport PkgA.Lib\npub export fn answer() -> Int\n  uses {}\n  ensures match outcome { Ok(v) => v == 42, Fail(_) => false }\n= PkgA.Lib.add_two()\n`,
  });

  // Lock transitive deps (`pkg_a` + transitive `pkg_b`)
  const tLock = runTautc(bin, ["lock", "--json", appDir]);
  check(tLock.status === 0, `§1b lock transitive failed: ${tLock.stderr}`);
  const tLockJson = JSON.parse(tLock.stdout.trim()) as {
    package_count: number;
    packages: Array<{ name: string; file_count: number; sha256: string }>;
  };
  check(tLockJson.package_count === 2, `§1b expected 2 transitive packages, got ${tLockJson.package_count}`);
  const bEntry = tLockJson.packages.find((p) => p.name === "pkg_b");
  check(bEntry?.file_count === 4, `§1b pkg_b file_count must be 4 (taut.toml + Core.tt + rt_b.mjs + rt_b.d.ts), got ${bEntry?.file_count}`);

  // Modifying excluded dirs (`.blood/`, `node_modules/`, `dist/`) MUST NOT invalidate lock
  writeFileSync(join(pkgB, ".blood/cache/ignore.tt"), "changed-ignored", "utf8");
  writeFileSync(join(pkgB, "node_modules/some-pkg/index.mjs"), "export const ignored = 999;", "utf8");
  writeFileSync(join(pkgB, "dist/bundle.mjs"), "export const distIgnored = 999;", "utf8");
  check(
    runTautc(bin, ["check", "--locked", appDir]).status === 0,
    "§1b excluded dir edits must NOT invalidate taut.lock",
  );

  // Tampering a dep `runtime/*.mjs` MUST fail closed EVEN WITHOUT `--locked`!
  writeFileSync(join(pkgB, "runtime/rt_b.mjs"), "export const rtB = 999; // TAMPERED\n", "utf8");
  const tamperRtNoFlag = runTautc(bin, ["check", appDir]);
  check(
    tamperRtNoFlag.status === 1 && tamperRtNoFlag.stderr.includes("LockfileMismatch"),
    `§1b runtime/*.mjs tamper without --locked must fail with LockfileMismatch: ${tamperRtNoFlag.stderr}`,
  );
  const tamperRtBuild = runTautc(bin, ["build", "--js", "--out", join(appDir, "dist-t"), appDir]);
  check(
    tamperRtBuild.status === 1 && tamperRtBuild.stderr.includes("LockfileMismatch"),
    `§1b build on tampered runtime/*.mjs must fail with LockfileMismatch: ${tamperRtBuild.stderr}`,
  );
  const tamperRtVerify = runTautc(bin, ["verify", appDir]);
  check(
    tamperRtVerify.status === 1 && tamperRtVerify.stderr.includes("LockfileMismatch"),
    `§1b verify on tampered runtime/*.mjs must fail with LockfileMismatch: ${tamperRtVerify.stderr}`,
  );

  // `--update-lock` recovers cleanly and re-pins the lockfile
  const updRt = runTautc(bin, ["check", "--update-lock", appDir]);
  check(updRt.status === 0, `§1b check --update-lock failed: ${updRt.stderr}`);
  check(
    runTautc(bin, ["check", "--locked", appDir]).status === 0,
    "§1b check --locked after --update-lock must pass",
  );

  // Tampering a dep `.tt` file MUST fail closed with LockfileMismatch
  writeFileSync(
    join(pkgA, "src/PkgA/Lib.tt"),
    `module PkgA.Lib\nlevel L3\nrealm shared\nimport PkgB.Core\n-- tampered comment\npub fn add_two() -> Int\n  uses {}\n  ensures match outcome { Ok(v) => v == 42, Fail(_) => false }\n= PkgB.Core.base_val() + 2\n`,
    "utf8",
  );
  const tamperTt = runTautc(bin, ["check", "--json", appDir]);
  check(
    tamperTt.status === 1 && tamperTt.stdout.includes("LockfileMismatch"),
    `§1b .tt tamper must fail with LockfileMismatch: ${tamperTt.stdout}`,
  );
  // Re-lock after `.tt` tamper so next check isolates `LockfileStale` on added dep!
  check(runTautc(bin, ["lock", appDir]).status === 0, "§1b re-lock after .tt tamper failed");

  // Adding a new dependency in taut.toml without updating taut.lock -> LockfileStale
  writeFileSync(
    join(appDir, "taut.toml"),
    `[package]\nname = "tamper_app"\nversion = "0.1.0"\n\n[dependencies]\npkg_a = { path = "../pkg_a" }\npkg_c = { path = "../pkg_c" }\n`,
    "utf8",
  );
  const staleAdd = runTautc(bin, ["check", "--json", appDir]);
  check(
    staleAdd.status === 1 && staleAdd.stdout.includes("LockfileStale"),
    `§1b adding dep without updating lock must fail with LockfileStale: ${staleAdd.stdout}`,
  );

  // Update lock via `tautc verify --update-lock` -> passes!
  const verUpd = runTautc(bin, ["verify", "--update-lock", "--no-cache", appDir]);
  check(verUpd.status === 0, `§1b verify --update-lock failed: ${verUpd.stdout}\n${verUpd.stderr}`);
  check(
    runTautc(bin, ["lock", "--check", appDir]).status === 0,
    "§1b lock --check after verify --update-lock must pass",
  );

  // Legacy contract lockfile test: project WITHOUT `[dependencies]` still writes `taut.contracts.lock`!
  const legacyDir = mkTmp("taut_rfc2_legacy_lock_");
  writeFiles(legacyDir, {
    "taut.toml": `[package]\nname = "legacy_no_deps"\nversion = "0.1.0"\n`,
    "src/Pure/Math.tt": `module Pure.Math\nlevel L3\nrealm shared\npub fn double(x: Int) -> Int\n  requires -1000 <= x && x <= 1000\n  ensures match outcome { Ok(r) => r == x + x, Fail(_) => false }\n= x + x\n`,
  });
  const legLock = runTautc(bin, ["lock", legacyDir]);
  check(
    legLock.status === 0 && existsSync(join(legacyDir, "taut.contracts.lock")) && !existsSync(join(legacyDir, "taut.lock")),
    `§1b legacy project without deps must still write taut.contracts.lock: ${legLock.stderr}`,
  );
  console.log(
    `  [§1b] Transitive lock, excluded dirs, .tt & runtime/*.mjs tamper detection, LockfileStale & --update-lock: OK`,
  );

  // =========================================================================
  // §2. `tautc check --emit-sql-manifest <path>` & `--emit-sql-manifest=-`
  // =========================================================================
  const sqlProj = mkTmp("taut_rfc2_sql_manifest_");
  writeFiles(sqlProj, {
    "taut.toml": `[package]\nname = "sql_manifest_demo"\nversion = "0.1.0"\nedition = "2026"\n`,
    // Local typed stub for `SqlAsync` so real typechecking passes cleanly alongside real `Std.Sql`!
    "src/Demo/SqlAsync.tt": `module Demo.SqlAsync
level L1
realm server

import Std.Sql

pub fn query(q: Std.Sql.Sql(Std.Sql.SqlRead), row: Schema(a, rd, re)) -> Array(a) = []
pub fn exec(q: Std.Sql.Sql(Std.Sql.SqlWrite)) -> Int = 0
pub fn stream(q: Std.Sql.Sql(Std.Sql.SqlRead), row: Schema(a, rd, re)) -> Array(a) = []
`,
    "src/Demo/Repo.tt": `module Demo.Repo
level L1
realm server

import Std.Sql
import Demo.SqlAsync

pub struct User {
  id: Int,
  email: Text,
}

pub struct AuditRow {
  id: Int,
  kind: Text,
}

pub fn find_users(org_id: Int, only_active: Bool, filter_role: Bool, role: Text) -> Array(User)
  fails Std.Sql.SqlError
  uses { Std.Sql.Db }
= {
  let base = Std.Sql.read(sql: "SELECT id, email FROM users WHERE org_id = ?", params: [Std.Sql.SqlParam.Int(org_id)])
  let f_active = Std.Sql.when(cond: only_active, piece: Std.Sql.read(sql: "AND active = ?", params: [Std.Sql.SqlParam.Bool(true)]))
  let f_role = Std.Sql.when(cond: filter_role, piece: Std.Sql.read(sql: "AND role = ?", params: [Std.Sql.SqlParam.Text(role)]))
  let full = Std.Sql.concat(parts: [base, f_active, f_role])
  Std.Sql.all(q: full, row: User.schema)?
}

pub fn nested_when_users(org_id: Int, has_filter: Bool, with_tier: Bool, tier: Text) -> Array(User)
  fails Std.Sql.SqlError
  uses { Std.Sql.Db }
= {
  let base = Std.Sql.read(sql: "SELECT id, email FROM users WHERE org_id = ?", params: [Std.Sql.SqlParam.Int(org_id)])
  let inner = Std.Sql.when(cond: with_tier, piece: Std.Sql.read(sql: "AND tier = ?", params: [Std.Sql.SqlParam.Text(tier)]))
  let outer = Std.Sql.when(
    cond: has_filter,
    piece: Std.Sql.concat(parts: [Std.Sql.read(sql: "AND active = ?", params: [Std.Sql.SqlParam.Bool(true)]), inner]),
  )
  Std.Sql.all(q: Std.Sql.concat(parts: [base, outer]), row: User.schema)?
}

pub fn delete_user(user_id: Int) -> Int
  fails Std.Sql.SqlError
  uses { Std.Sql.Db, Write }
= {
  let q = Std.Sql.write(sql: "DELETE FROM users WHERE id = ?", params: [Std.Sql.SqlParam.Int(user_id)])
  Std.Sql.execute(q: q)?
}

pub fn async_stream_audit(org_id: Int) -> Array(AuditRow) = {
  let q = Std.Sql.read(sql: "SELECT id, kind FROM audit WHERE org_id = ?", params: [Std.Sql.SqlParam.Int(org_id)])
  Demo.SqlAsync.stream(q: q, row: AuditRow.schema)
}

pub fn async_exec_cleanup(cutoff: Int) -> Int = {
  let q = Std.Sql.write(sql: "DELETE FROM audit WHERE ts < ?", params: [Std.Sql.SqlParam.Int(cutoff)])
  Demo.SqlAsync.exec(q: q)
}

pub fn standalone_frag(org_id: Int) -> Std.Sql.Sql(Std.Sql.SqlRead) =
  Std.Sql.read(sql: "SELECT count(*) FROM users WHERE org_id = ?", params: [Std.Sql.SqlParam.Int(org_id)])

pub fn capped_variants(a: Bool, b: Bool, c: Bool, d: Bool, e: Bool, f: Bool, g: Bool) -> Array(User)
  fails Std.Sql.SqlError
  uses { Std.Sql.Db }
= {
  let q = Std.Sql.concat(parts: [
    Std.Sql.read(sql: "SELECT id, email FROM users WHERE 1 = 1", params: []),
    Std.Sql.when(cond: a, piece: Std.Sql.read(sql: "AND a = ?", params: [Std.Sql.SqlParam.Int(1)])),
    Std.Sql.when(cond: b, piece: Std.Sql.read(sql: "AND b = ?", params: [Std.Sql.SqlParam.Int(2)])),
    Std.Sql.when(cond: c, piece: Std.Sql.read(sql: "AND c = ?", params: [Std.Sql.SqlParam.Int(3)])),
    Std.Sql.when(cond: d, piece: Std.Sql.read(sql: "AND d = ?", params: [Std.Sql.SqlParam.Int(4)])),
    Std.Sql.when(cond: e, piece: Std.Sql.read(sql: "AND e = ?", params: [Std.Sql.SqlParam.Int(5)])),
    Std.Sql.when(cond: f, piece: Std.Sql.read(sql: "AND f = ?", params: [Std.Sql.SqlParam.Int(6)])),
    Std.Sql.when(cond: g, piece: Std.Sql.read(sql: "AND g = ?", params: [Std.Sql.SqlParam.Int(7)])),
  ])
  Std.Sql.all(q: q, row: User.schema)?
}
`,
  });

  const manifestPath1 = join(sqlProj, "out/sql_manifest_1.json");
  const manifestPath2 = join(sqlProj, "out/sql_manifest_2.json");

  const sm1 = runTautc(bin, ["check", "--emit-sql-manifest", manifestPath1, sqlProj]);
  check(
    sm1.status === 0 && existsSync(manifestPath1),
    `§2 check --emit-sql-manifest failed: ${sm1.stdout}\n${sm1.stderr}`,
  );
  const sm2 = runTautc(bin, ["check", `--emit-sql-manifest=${manifestPath2}`, sqlProj]);
  check(
    sm2.status === 0 && existsSync(manifestPath2),
    `§2 check --emit-sql-manifest=path failed: ${sm2.stdout}\n${sm2.stderr}`,
  );
  const smStdout = runTautc(bin, ["check", "--emit-sql-manifest=-", sqlProj]);
  check(
    smStdout.status === 0,
    `§2 check --emit-sql-manifest=- failed: ${smStdout.stderr}`,
  );

  const raw1 = readFileSync(manifestPath1, "utf8");
  const raw2 = readFileSync(manifestPath2, "utf8");
  check(raw1 === raw2, "§2 SQL manifest JSON must be byte-identical across repeated runs");
  check(raw1 === smStdout.stdout, "§2 --emit-sql-manifest=- stdout must match file output byte-for-byte");

  const parsed = JSON.parse(raw1) as SqlManifestJson;
  check(parsed.schema_version === 1, `§2 schema_version must be 1, got ${parsed.schema_version}`);
  check(parsed.project === "sql_manifest_demo", `§2 project mismatch: ${parsed.project}`);
  check(parsed.queries.length === 7, `§2 expected 7 queries, got ${parsed.queries.length}`);

  const byFn = new Map(parsed.queries.map((q) => [q.fn, q]));

  // 1. find_users: 2 Sql.when -> 4 variants ("00", "01", "10", "11") + resolved row_columns
  const qFind = byFn.get("find_users");
  check(qFind && qFind.mode === "query" && qFind.row_schema === "User.schema", "§2 find_users mode & row_schema");
  check(
    qFind &&
      Array.isArray(qFind.row_columns) &&
      qFind.row_columns.length === 2 &&
      qFind.row_columns[0].name === "id" &&
      qFind.row_columns[0].type === "Int" &&
      qFind.row_columns[0].nullable === false &&
      qFind.row_columns[1].name === "email" &&
      qFind.row_columns[1].type === "Text" &&
      qFind.row_columns[1].nullable === false,
    `§2 find_users row_columns mismatch: ${JSON.stringify(qFind?.row_columns)}`,
  );
  check(qFind && qFind.has_when === true && !qFind.truncated, "§2 find_users has_when=true, not truncated");
  check(qFind && qFind.variants.length === 4, `§2 find_users expected 4 variants, got ${qFind?.variants.length}`);
  check(
    qFind &&
      qFind.variants[0].branch_bits === "00" &&
      qFind.variants[0].param_count === 1 &&
      qFind.variants[0].sql === "SELECT id, email FROM users WHERE org_id = ?",
    `§2 find_users variant 00 mismatch: ${JSON.stringify(qFind?.variants[0])}`,
  );
  check(
    qFind &&
      qFind.variants[3].branch_bits === "11" &&
      qFind.variants[3].param_count === 3 &&
      qFind.variants[3].sql === "SELECT id, email FROM users WHERE org_id = ? AND active = ? AND role = ?",
    `§2 find_users variant 11 mismatch: ${JSON.stringify(qFind?.variants[3])}`,
  );

  // 2. nested_when_users: 3 reachable variants ("0", "10", "11")
  const qNest = byFn.get("nested_when_users");
  check(qNest && qNest.variants.length === 3, `§2 nested_when_users expected 3 variants, got ${qNest?.variants.length}`);
  check(
    qNest &&
      JSON.stringify(qNest.variants.map((v) => v.branch_bits)) === JSON.stringify(["0", "10", "11"]),
    `§2 nested_when_users branch_bits mismatch: ${JSON.stringify(qNest?.variants)}`,
  );

  // 3. delete_user: mode=exec, row_schema=null
  const qDel = byFn.get("delete_user");
  check(
    qDel && qDel.mode === "exec" && qDel.row_schema === null && qDel.param_count === 1 && qDel.has_when === false,
    `§2 delete_user mismatch: ${JSON.stringify(qDel)}`,
  );

  // 4. async_stream_audit: mode=stream, row_schema=AuditRow.schema
  const qStream = byFn.get("async_stream_audit");
  check(
    qStream && qStream.mode === "stream" && qStream.row_schema === "AuditRow.schema" && qStream.param_count === 1,
    `§2 async_stream_audit mismatch: ${JSON.stringify(qStream)}`,
  );

  // 5. async_exec_cleanup: mode=exec, row_schema=null
  const qAExec = byFn.get("async_exec_cleanup");
  check(
    qAExec && qAExec.mode === "exec" && qAExec.row_schema === null && qAExec.param_count === 1,
    `§2 async_exec_cleanup mismatch: ${JSON.stringify(qAExec)}`,
  );

  // 6. standalone_frag: mode=frag
  const qFrag = byFn.get("standalone_frag");
  check(
    qFrag && qFrag.mode === "frag" && qFrag.row_schema === null && qFrag.param_count === 1,
    `§2 standalone_frag mismatch: ${JSON.stringify(qFrag)}`,
  );

  // 7. capped_variants: 2^7 = 128 capped at 64 with truncated: true
  const qCap = byFn.get("capped_variants");
  check(
    qCap && qCap.truncated === true && qCap.variants.length === 64,
    `§2 capped_variants expected truncated=true and 64 variants, got ${qCap?.variants.length} trunc=${qCap?.truncated}`,
  );

  // Typecheck failure MUST NOT emit manifest file
  const badSqlProj = mkTmp("taut_rfc2_sql_bad_");
  writeFiles(badSqlProj, {
    "taut.toml": `[package]\nname = "bad_sql"\nversion = "0.1.0"\n`,
    "src/Bad/Mod.tt": `module Bad.Mod\nlevel L1\npub fn broken() -> Int = "not_an_int"\n`,
  });
  const badManifestOut = join(badSqlProj, "should_not_exist.json");
  const smBad = runTautc(bin, ["check", "--emit-sql-manifest", badManifestOut, badSqlProj]);
  check(
    smBad.status !== 0 && !existsSync(badManifestOut),
    "§2 failed typecheck must exit non-zero and NOT write SQL manifest",
  );
  console.log(
    `  [§2] --emit-sql-manifest: 7 queries (Std.Sql + SqlAsync, concat, nested when, 64-cap truncated, row_columns, stdout & file byte-identical): OK`,
  );

  // =========================================================================
  // §2b. End-to-End Pipe: `tautc check --emit-sql-manifest` -> `taut_sql_check.mjs`
  //      (Verifies missing `email` column caught, 1-param query accepted, and
  //      all `Sql.when` variants checked!)
  // =========================================================================
  {
    const sqlCheckBin = resolve(REPO_ROOT, "packages/taut-sql-check/bin/taut_sql_check.mjs");

    // 2b-1: Project with missing `email` column (`SELECT 1 AS id`) + 2 `Sql.when` variants -> MUST fail as Error!
    const missingColProj = mkTmp("taut_rfc2_e2e_missing_col_");
    writeFiles(missingColProj, {
      "taut.toml": `[package]\nname = "e2e_missing_col"\nversion = "0.1.0"\nedition = "2026"\n`,
      "src/Demo/BadQuery.tt": `module Demo.BadQuery
level L1
realm server

import Std.Sql

pub struct User {
  id: Int,
  email: Text,
}

pub fn missing_email(filter: Bool) -> Array(User)
  fails Std.Sql.SqlError
  uses { Std.Sql.Db }
= {
  let q = Std.Sql.concat(parts: [
    Std.Sql.read(sql: "SELECT 1 AS id", params: []),
    Std.Sql.when(cond: filter, piece: Std.Sql.read(sql: "WHERE 1 = 1", params: [])),
  ])
  Std.Sql.all(q: q, row: User.schema)?
}
`,
    });
    const badManRes = runTautc(bin, ["check", "--emit-sql-manifest=-", missingColProj]);
    check(badManRes.status === 0, `§2b-1 emit-sql-manifest failed: ${badManRes.stderr}`);
    const badManParsed = JSON.parse(badManRes.stdout) as SqlManifestJson;
    const badExpectedId = `Demo.BadQuery.missing_email@line${badManParsed.queries[0].line}`;
    const badPipe = spawnSync(process.execPath, [sqlCheckBin, "-", "--json"], {
      input: badManRes.stdout,
      encoding: "utf8",
    });
    check(badPipe.status === 1, `§2b-1 taut_sql_check must exit 1 on missing email column, got rc=${badPipe.status}\n${badPipe.stdout}\n${badPipe.stderr}`);
    const badRep = JSON.parse(badPipe.stdout.trim()) as {
      ok: boolean;
      status: string;
      queries: Array<{
        id: string;
        mode: string;
        status: string;
        variants_checked: number;
        variants: Array<{ id: string; errors: string[] }>;
      }>;
    };
    check(
      badRep.ok === false &&
        badRep.status === "Error" &&
        badRep.queries.length === 1 &&
        badRep.queries[0].id === badExpectedId &&
        badRep.queries[0].mode === "read" &&
        badRep.queries[0].variants_checked === 2 &&
        badRep.queries[0].variants[0].id === `${badExpectedId}[branch=0]` &&
        badRep.queries[0].variants[1].id === `${badExpectedId}[branch=1]` &&
        badRep.queries[0].variants.every((v) => v.errors.some((e) => e.includes("Missing column 'email'"))),
      `§2b-1 expected 2 variants catching missing 'email' on ${badExpectedId}, got ${JSON.stringify(badRep)}`,
    );

    // 2b-2: Valid 1-param query (`SELECT ? AS id, 'a' AS email`) + `Sql.when` -> MUST NOT fail with param mismatch!
    const validParamProj = mkTmp("taut_rfc2_e2e_valid_param_");
    writeFiles(validParamProj, {
      "taut.toml": `[package]\nname = "e2e_valid_param"\nversion = "0.1.0"\nedition = "2026"\n`,
      "src/Demo/GoodQuery.tt": `module Demo.GoodQuery
level L1
realm server

import Core.Option
import Std.Sql

pub struct User {
  id: Int,
  email: Text,
  bio: Core.Option.Option(Text),
}

pub fn valid_one_param(uid: Int, extra: Bool) -> Array(User)
  fails Std.Sql.SqlError
  uses { Std.Sql.Db }
= {
  let q = Std.Sql.concat(parts: [
    Std.Sql.read(sql: "SELECT ? AS id, 'a' AS email, NULL AS bio", params: [Std.Sql.SqlParam.Int(uid)]),
    Std.Sql.when(cond: extra, piece: Std.Sql.read(sql: "WHERE ? = 1", params: [Std.Sql.SqlParam.Int(1)])),
  ])
  Std.Sql.all(q: q, row: User.schema)?
}
`,
    });
    const okManRes = runTautc(bin, ["check", "--emit-sql-manifest=-", validParamProj]);
    check(okManRes.status === 0, `§2b-2 emit-sql-manifest failed: ${okManRes.stderr}`);
    const okManParsed = JSON.parse(okManRes.stdout) as SqlManifestJson;
    check(
      okManParsed.queries[0]?.row_columns?.length === 3 &&
        okManParsed.queries[0].row_columns[2].name === "bio" &&
        okManParsed.queries[0].row_columns[2].nullable === true,
      `§2b-2 Option(Text) field 'bio' must emit nullable:true in row_columns: ${JSON.stringify(okManParsed.queries[0]?.row_columns)}`,
    );
    const okPipe = spawnSync(process.execPath, [sqlCheckBin, "-", "--json"], {
      input: okManRes.stdout,
      encoding: "utf8",
    });
    check(okPipe.status === 0, `§2b-2 valid 1-param query piped to taut_sql_check must exit 0, got rc=${okPipe.status}\n${okPipe.stdout}\n${okPipe.stderr}`);
    const okExpectedId = `Demo.GoodQuery.valid_one_param@line${okManParsed.queries[0].line}`;
    const okRep = JSON.parse(okPipe.stdout.trim()) as {
      ok: boolean;
      status: string;
      queries: Array<{ id: string; mode: string; variants_checked: number; variants: Array<{ id: string; errors: string[] }> }>;
    };
    check(
      okRep.ok === true &&
        okRep.queries[0].id === okExpectedId &&
        okRep.queries[0].mode === "read" &&
        okRep.queries[0].variants_checked === 2 &&
        okRep.queries[0].variants[0].id === `${okExpectedId}[branch=0]` &&
        okRep.queries[0].variants[1].id === `${okExpectedId}[branch=1]` &&
        okRep.queries[0].variants.every((v) => v.errors.length === 0),
      `§2b-2 expected 2 error-free variants on ${okExpectedId}, got ${JSON.stringify(okRep)}`,
    );

    // 2b-3: Real table-backed manifest (from `sqlProj` + migrations) -> 100% `Verified` across all 4 `find_users` variants!
    const tableManifest = {
      migrations: [
        {
          version: 1,
          name: "001_users",
          sql: "CREATE TABLE users (id INTEGER PRIMARY KEY NOT NULL, email TEXT NOT NULL, org_id INTEGER NOT NULL, active INTEGER NOT NULL, role TEXT NOT NULL, tier TEXT NOT NULL, a INTEGER, b INTEGER, c INTEGER, d INTEGER, e INTEGER, f INTEGER, g INTEGER);",
        },
      ],
      queries: [parsed.queries.find((q) => q.fn === "find_users")!],
    };
    const tblPipe = spawnSync(process.execPath, [sqlCheckBin, "-", "--json", "--strict"], {
      input: JSON.stringify(tableManifest),
      encoding: "utf8",
    });
    check(tblPipe.status === 0, `§2b-3 strict Verified table-backed find_users must exit 0, got rc=${tblPipe.status}\n${tblPipe.stdout}\n${tblPipe.stderr}`);
    const tblRep = JSON.parse(tblPipe.stdout.trim()) as { ok: boolean; status: string; queries: Array<{ variants_checked: number }> };
    check(
      tblRep.ok === true && tblRep.status === "Verified" && tblRep.queries[0].variants_checked === 4,
      `§2b-3 expected Verified with 4 variants, got ${JSON.stringify(tblRep)}`,
    );

    console.log(
      `  [§2b] End-to-end pipe (tautc --emit-sql-manifest -> taut_sql_check.mjs): missing email caught (2 variants), valid 1-param accepted, table-backed find_users 4-variant strict Verified: OK`,
    );

    // 2c. M2 Regression (Astra P1-SqlManifest + P1-SqlCheck):
    //     REAL `Std.SqlAsync` transactional entrypoints (`tx_execute`, `tx_all`, `tx_one`,
    //     `tx_maybe_one`, `tx_all_writing`, `stream`) + unaliased `FROM a LEFT JOIN b` -> PartialNullability!
    const realAsyncTxProj = mkTmp("taut_rfc2_real_sqlasync_tx_");
    writeFiles(realAsyncTxProj, {
      "taut.toml": `[package]\nname = "real_sqlasync_tx"\nversion = "0.1.0"\nedition = "2026"\n`,
      "src/App/TxRepo.tt": `module App.TxRepo
level L1
realm server

import Core.Array
import Core.Option
import Core.Outcome
import Std.Sql
import Std.SqlAsync
import Std.Stream

@derive(Schema)
pub struct Item {
  id: Int,
  title: Text,
}

pub fn run_tx_ops(item_id: Int, new_title: Text) -> Std.SqlAsync.CommitOutcome(Int, Unit)
  fails Std.Sql.SqlError
  uses { Std.SqlAsync.AsyncDb, Write, Async }
= Std.SqlAsync.transaction(body: fn(tx) => {
  let _ = Std.SqlAsync.tx_execute(
    tx: tx,
    q: Std.SqlAsync.write(sql: "UPDATE items SET title = ? WHERE id = ?", params: [Std.Sql.SqlParam.Text(new_title), Std.Sql.SqlParam.Int(item_id)]),
  ).await?
  let rows = Std.SqlAsync.tx_all(
    tx: tx,
    q: Std.SqlAsync.read(sql: "SELECT id, title FROM items WHERE id = ?", params: [Std.Sql.SqlParam.Int(item_id)]),
    row: Item.schema,
  ).await?
  let _one = Std.SqlAsync.tx_one(
    tx: tx,
    q: Std.SqlAsync.read(sql: "SELECT id, title FROM items WHERE id = ?", params: [Std.Sql.SqlParam.Int(item_id)]),
    row: Item.schema,
  ).await?
  let _maybe = Std.SqlAsync.tx_maybe_one(
    tx: tx,
    q: Std.SqlAsync.read(sql: "SELECT id, title FROM items WHERE id = ?", params: [Std.Sql.SqlParam.Int(item_id)]),
    row: Item.schema,
  ).await?
  let _ret = Std.SqlAsync.tx_all_writing(
    tx: tx,
    q: Std.SqlAsync.write(sql: "INSERT INTO items (id, title) VALUES (?, ?) RETURNING id, title", params: [Std.Sql.SqlParam.Int(item_id), Std.Sql.SqlParam.Text(new_title)]),
    row: Item.schema,
  ).await?
  let out: Outcome(Int, Unit) = Ok(Array.len(rows))
  out
}).await?

pub fn unaliased_left_join_read() -> Array(Item)
  fails Std.Sql.SqlError
  uses { Std.SqlAsync.AsyncDb, Async }
= Std.SqlAsync.all(
  q: Std.SqlAsync.read(sql: "SELECT a.id, b.title FROM a LEFT JOIN b ON a.id = b.id", params: []),
  row: Item.schema,
).await?

pub fn stream_items(scope: Scope(r)) -> Std.Stream.Stream(Outcome(Item, Std.Sql.SqlError))
  fails Std.Sql.SqlError
  uses { Std.SqlAsync.AsyncDb, Async }
= Std.SqlAsync.stream(
  scope: scope,
  q: Std.SqlAsync.read(sql: "SELECT id, title FROM items", params: []),
  row: Item.schema,
  max_rows: 100,
  max_bytes: 65536,
).await?
`,
    });
    const txManRes = runTautc(bin, ["check", "--emit-sql-manifest=-", realAsyncTxProj]);
    check(txManRes.status === 0, `§2c real Std.SqlAsync tx manifest check failed:\n${txManRes.stdout}\n${txManRes.stderr}`);
    const txMan = JSON.parse(txManRes.stdout) as SqlManifestJson;
    check(
      txMan.queries.length === 7,
      `§2c expected 7 queries (5 tx_* + 1 left join + 1 stream), got ${txMan.queries.length}: ${JSON.stringify(txMan.queries.map((q) => ({ fn: q.fn, mode: q.mode, sql: q.sql })))}`,
    );
    const txOps = txMan.queries.filter((q) => q.fn === "run_tx_ops");
    check(
      txOps.length === 5 &&
        txOps.some((q) => q.mode === "exec" && q.sql.startsWith("UPDATE items SET title = ?") && q.param_count === 2) &&
        txOps.some((q) => q.mode === "query" && q.sql.startsWith("INSERT INTO items") && q.row_schema === "Item.schema" && q.param_count === 2) &&
        txOps.filter((q) => q.mode === "query" && q.sql.startsWith("SELECT id, title FROM items")).length === 3,
      `§2c expected all 5 real Std.SqlAsync tx_* queries extracted, got ${JSON.stringify(txOps)}`,
    );
    const joinQuery = txMan.queries.find((q) => q.fn === "unaliased_left_join_read");
    check(Boolean(joinQuery && joinQuery.sql.includes("FROM a LEFT JOIN b")), "§2c unaliased_left_join_read emitted");
    const streamQuery = txMan.queries.find((q) => q.fn === "stream_items");
    check(Boolean(streamQuery && streamQuery.mode === "stream" && streamQuery.row_schema === "Item.schema"), "§2c real Std.SqlAsync.stream emitted");

    // Pipe emitted unaliased LEFT JOIN query into `taut_sql_check.mjs --strict` -> MUST report PartialNullability (exit 1)!
    const joinCheckManifest = {
      migrations: [
        {
          version: 1,
          name: "001_ab",
          sql: "CREATE TABLE a (id INTEGER PRIMARY KEY NOT NULL); CREATE TABLE b (id INTEGER PRIMARY KEY NOT NULL, title TEXT NOT NULL);",
        },
      ],
      queries: [joinQuery!],
    };
    const joinPipe = spawnSync(process.execPath, [sqlCheckBin, "-", "--json", "--strict"], {
      input: JSON.stringify(joinCheckManifest),
      encoding: "utf8",
    });
    check(joinPipe.status === 1, `§2c unaliased LEFT JOIN emitted by tautc MUST fail --strict with PartialNullability (rc=1), got rc=${joinPipe.status}\n${joinPipe.stdout}`);
    const joinRep = JSON.parse(joinPipe.stdout.trim()) as { status: string };
    check(joinRep.status === "PartialNullability", `§2c expected status=PartialNullability, got ${joinRep.status}`);
    console.log(
      `  [§2c] Real Std.SqlAsync tx_* extraction (tx_execute, tx_all, tx_one, tx_maybe_one, tx_all_writing, stream) + unaliased LEFT JOIN PartialNullability: OK`,
    );

    // 2d. M3 Regressions (Opus P1-B + Astra P1-SqlCheck):
    //     Parenthesized RIGHT JOIN / LEFT JOIN, CTE LEFT JOIN, and SQL VIEW containing LEFT JOIN
    //     MUST ALL fail-closed to `PartialNullability` (strict rc=1) on BOTH Node & Bun, while
    //     direct non-nullable base-table queries stay `Verified` (strict rc=0)!
    const m3Migrations = [
      {
        version: 1,
        name: "001_m3_joins_views",
        sql: "CREATE TABLE a (id INTEGER PRIMARY KEY NOT NULL); CREATE TABLE b (id INTEGER PRIMARY KEY NOT NULL, title TEXT NOT NULL); INSERT INTO a VALUES (1); INSERT INTO b VALUES (2, 'has title'); CREATE VIEW joined AS SELECT a.id, b.title FROM a LEFT JOIN b ON a.id = b.id; CREATE TABLE orders (id INTEGER PRIMARY KEY NOT NULL, cid INTEGER NOT NULL); CREATE TABLE customers (id INTEGER PRIMARY KEY NOT NULL, name TEXT NOT NULL); CREATE VIEW ov AS SELECT o.id AS id, c.name AS name FROM orders o LEFT JOIN customers c ON c.id = o.cid;",
      },
    ];
    const m3PartialCases: Array<{ id: string; sql: string; col: string }> = [
      { id: "paren_right_join", sql: "SELECT b.title FROM (b) RIGHT JOIN a ON a.id = b.id", col: "title" },
      { id: "paren_left_join", sql: "SELECT b.title FROM a LEFT JOIN (b) ON a.id = b.id", col: "title" },
      { id: "cte_left_join_inner", sql: "WITH bb AS (SELECT * FROM b) SELECT bb.title FROM a LEFT JOIN bb ON bb.id = a.id", col: "title" },
      { id: "cte_left_join_outer", sql: "WITH s AS (SELECT c.name AS name FROM orders o LEFT JOIN customers c ON c.id = o.cid) SELECT name FROM s", col: "name" },
      { id: "view_with_left_join", sql: "SELECT name FROM ov", col: "name" },
      // M4 Regressions (Astra joins_view.mjs): view/CTE wildcard alongside same base table MUST fail closed on BOTH Node & Bun!
      { id: "m4_view_col_cross_base", sql: "SELECT j.title FROM joined AS j CROSS JOIN b AS other", col: "title" },
      { id: "m4_view_star_cross_base", sql: "SELECT j.* FROM joined AS j CROSS JOIN b AS other", col: "title" },
      { id: "m4_star_view_cross_subq", sql: "SELECT * FROM joined AS j CROSS JOIN (SELECT id FROM b) AS other", col: "title" },
      { id: "m4_view_star_inner_base", sql: "SELECT j.* FROM joined AS j INNER JOIN b AS other ON other.id = j.id + 1", col: "title" },
      { id: "m4_cte_star_cross_base", sql: "WITH x AS (SELECT * FROM joined) SELECT x.* FROM x CROSS JOIN b AS other", col: "title" },
      { id: "m4_star_view", sql: "SELECT * FROM joined", col: "title" },
    ];
    for (const tc of m3PartialCases) {
      const m = {
        schema_version: 1,
        project: "m3_sqlcheck",
        migrations: m3Migrations,
        queries: [
          {
            module: "App",
            fn: tc.id,
            file: "src/App.tt",
            line: 1,
            mode: "query",
            sql: tc.sql,
            param_count: 0,
            row_schema: "Row.schema",
            row_columns: [{ name: tc.col, type: "Text", nullable: false }],
            has_when: false,
            variants: [{ sql: tc.sql, param_count: 0, branch_bits: "" }],
          },
        ],
      };
      const pr = spawnSync(process.execPath, [sqlCheckBin, "-", "--json", "--strict"], {
        input: JSON.stringify(m),
        encoding: "utf8",
      });
      const rep = JSON.parse(pr.stdout.trim()) as { status: string };
      check(
        pr.status === 1 && rep.status === "PartialNullability",
        `§2d ${tc.id} MUST report PartialNullability (strict rc=1) on ${ENGINE}, got rc=${pr.status} status=${rep.status}`,
      );
    }
    const m3VerifiedCases: Array<{ id: string; sql: string; col: string }> = [
      { id: "inner_join_ok", sql: "SELECT c.name FROM orders o JOIN customers c ON c.id = o.cid", col: "name" },
      { id: "plain_table_ok", sql: "SELECT name FROM customers", col: "name" },
      { id: "left_keep_side_ok", sql: "SELECT cu.name FROM customers cu LEFT JOIN orders o ON cu.id = o.cid", col: "name" },
      { id: "m4_plain_star_base_ok", sql: "SELECT * FROM b", col: "title" },
    ];
    for (const tc of m3VerifiedCases) {
      const m = {
        schema_version: 1,
        project: "m3_sqlcheck_ok",
        migrations: m3Migrations,
        queries: [
          {
            module: "App",
            fn: tc.id,
            file: "src/App.tt",
            line: 1,
            mode: "query",
            sql: tc.sql,
            param_count: 0,
            row_schema: "Row.schema",
            row_columns: [{ name: tc.col, type: "Text", nullable: false }],
            has_when: false,
            variants: [{ sql: tc.sql, param_count: 0, branch_bits: "" }],
          },
        ],
      };
      const pr = spawnSync(process.execPath, [sqlCheckBin, "-", "--json", "--strict"], {
        input: JSON.stringify(m),
        encoding: "utf8",
      });
      const rep = JSON.parse(pr.stdout.trim()) as { status: string };
      check(
        pr.status === 0 && rep.status === "Verified",
        `§2d ${tc.id} MUST stay Verified (strict rc=0) on ${ENGINE}, got rc=${pr.status} status=${rep.status}`,
      );
    }
    console.log(
      `  [§2d] M3/M4 SQL-check regressions (paren RIGHT/LEFT JOIN, CTE LEFT JOIN, VIEW w/ LEFT JOIN, view/CTE wildcards -> PartialNullability; controls -> Verified, ${ENGINE}): OK`,
    );

    // =========================================================================
    // §2e. GAP-015 Pipe-to-Pipe E2E: `tautc check --emit-sql-manifest` -> `taut_sql_check.mjs`
    //      (Zero bridge script! Migrations extraction, `is_dependency` scoping,
    //       `--include-deps`, `row_columns`, `mode: "query"|"exec"`, `SqlAsync.when` variants)
    // =========================================================================
    const gap015Ws = mkTmp("taut_gap015_e2e_");
    const depPkg = join(gap015Ws, "alpha_dep");
    const appPkg = join(gap015Ws, "zeta_app");

    writeFiles(depPkg, {
      "taut.toml": `[package]\nname = "alpha_dep"\nversion = "0.1.0"\nedition = "2026"\n`,
      // Intentionally sorts alphabetically BEFORE `Zeta` to prove scoping does NOT rely on path sorting!
      "src/AlphaDep/Outbox.tt": `module AlphaDep.Outbox
level L1
realm server

import Std.Sql
import Std.SqlAsync

@derive(Schema)
pub struct DepRow {
  id: Int,
  payload: Text,
}

pub fn dep_migrations() -> Array(Std.Sql.Migration) = [
  Std.Sql.Migration {
    version: 1,
    name: "dep_outbox_ddl",
    sql: "CREATE TABLE _dep_only_outbox (id INTEGER PRIMARY KEY NOT NULL, payload TEXT NOT NULL);",
  },
]

pub fn list_dep_outbox() -> Array(DepRow)
  fails Std.Sql.SqlError
  uses { Std.SqlAsync.AsyncDb, Async }
= Std.SqlAsync.all(
  q: Std.SqlAsync.read(sql: "SELECT id, payload FROM _dep_only_outbox ORDER BY id ASC", params: []),
  row: DepRow.schema,
).await?

pub fn purge_dep_outbox(max_id: Int) -> Int
  fails Std.Sql.SqlError
  uses { Std.SqlAsync.AsyncDb, Write, Async }
= Std.SqlAsync.execute(
  q: Std.SqlAsync.write(sql: "DELETE FROM _dep_only_outbox WHERE id < ?", params: [Std.Sql.SqlParam.Int(max_id)]),
).await?
`,
    });

    writeFiles(appPkg, {
      "taut.toml": `[package]\nname = "my_custom_pkg_name"\nversion = "0.1.0"\nedition = "2026"\n\n[dependencies]\nalpha_dep = { path = "../alpha_dep", version = "0.1.0" }\n`,
      "src/Zeta/Migrations.tt": `module Zeta.Migrations
level L1
realm server

import Std.Sql

let ver_one = 1
let name_one = "create_accounts"
let ddl_part_a = "CREATE TABLE accounts (id INTEGER PRIMARY KEY NOT NULL, owner TEXT NOT NULL, "
let ddl_part_b = "note TEXT, active INTEGER NOT NULL DEFAULT 1);"

pub fn all_migrations() -> Array(Std.Sql.Migration) = {
  let v2 = 2
  let m2 = Std.Sql.Migration {
    version: v2,
    name: "create_ledger",
    sql: \\\\CREATE TABLE ledger (
    \\\\  id INTEGER PRIMARY KEY NOT NULL,
    \\\\  account_id INTEGER NOT NULL REFERENCES accounts(id),
    \\\\  amount INTEGER NOT NULL
    \\\\);
    \\\\CREATE INDEX idx_ledger_acct ON ledger(account_id);
    ,
  }
  let m1 = Std.Sql.Migration {
    version: ver_one,
    name: name_one,
    sql: ddl_part_a ++ ddl_part_b,
  }
  -- Intentionally emit v2 before v1 AND duplicate m1 to test deterministic sort + dedup
  [m2, m1, Std.Sql.Migration { version: 1, name: "create_accounts", sql: ddl_part_a ++ ddl_part_b }]
}

test "dummy migration in test block must not pollute manifest" = {
  let _dummy = Std.Sql.Migration {
    version: 1,
    name: "test_only_collision",
    sql: "CREATE TABLE bogus (id INT);",
  }
  ()
}
`,
      "src/Zeta/Repo.tt": `module Zeta.Repo
level L1
realm server

import AlphaDep.Outbox
import Core.Option
import Std.Sql
import Std.SqlAsync

@derive(Schema)
pub struct AccountRow {
  id: Int,
  owner: Text,
  note: Core.Option.Option(Text),
}

pub fn touch_dep() -> Array(Std.Sql.Migration) = AlphaDep.Outbox.dep_migrations()

pub fn find_accounts(only_active: Bool, owner_filter: Bool, owner_name: Text) -> Array(AccountRow)
  fails Std.Sql.SqlError
  uses { Std.SqlAsync.AsyncDb, Async }
= {
  let q = Std.SqlAsync.concat(parts: [
    Std.SqlAsync.read(sql: "SELECT id, owner, note FROM accounts WHERE 1 = 1", params: []),
    Std.SqlAsync.when(cond: only_active, piece: Std.SqlAsync.read(sql: "AND active = ?", params: [Std.Sql.SqlParam.Int(1)])),
    Std.SqlAsync.when(cond: owner_filter, piece: Std.SqlAsync.read(sql: "AND owner = ?", params: [Std.Sql.SqlParam.Text(owner_name)])),
  ])
  Std.SqlAsync.all(q: q, row: AccountRow.schema).await?
}

pub fn insert_account(id: Int, owner: Text) -> Int
  fails Std.Sql.SqlError
  uses { Std.SqlAsync.AsyncDb, Write, Async }
= Std.SqlAsync.execute(
  q: Std.SqlAsync.write(sql: "INSERT INTO accounts (id, owner) VALUES (?, ?)", params: [Std.Sql.SqlParam.Int(id), Std.Sql.SqlParam.Text(owner)]),
).await?
`,
    });

    const gap015ManifestPath = join(gap015Ws, "gap015_manifest.json");
    const gap015Emit = runTautc(bin, ["check", "--emit-sql-manifest", gap015ManifestPath, appPkg]);
    check(
      gap015Emit.status === 0 && existsSync(gap015ManifestPath),
      `§2e emit-sql-manifest failed: ${gap015Emit.stdout}\n${gap015Emit.stderr}`,
    );
    const gap015Json = JSON.parse(readFileSync(gap015ManifestPath, "utf8")) as SqlManifestJson;

    // 1. Migrations extracted strictly from root project, sorted ascending by version, deduped by (version, name, sql)
    check(
      gap015Json.migrations.length === 2 &&
        gap015Json.migrations[0].version === 1 &&
        gap015Json.migrations[0].name === "create_accounts" &&
        gap015Json.migrations[0].sql.includes("CREATE TABLE accounts") &&
        gap015Json.migrations[0].module === "Zeta.Migrations" &&
        gap015Json.migrations[0].line > 0 &&
        gap015Json.migrations[1].version === 2 &&
        gap015Json.migrations[1].name === "create_ledger" &&
        gap015Json.migrations[1].sql.includes("CREATE TABLE ledger"),
      `§2e expected 2 root migrations sorted v1, v2 (excluding dep & test migrations), got ${JSON.stringify(gap015Json.migrations)}`,
    );

    // 2. Dependency queries flagged `is_dependency: true`, root queries flagged `is_dependency: false`
    const depQs = gap015Json.queries.filter((q) => q.module === "AlphaDep.Outbox");
    const rootQs = gap015Json.queries.filter((q) => q.module === "Zeta.Repo");
    check(
      depQs.length === 2 && depQs.every((q) => q.is_dependency === true),
      `§2e expected 2 AlphaDep.Outbox queries with is_dependency:true, got ${JSON.stringify(depQs)}`,
    );
    check(
      rootQs.length === 2 && rootQs.every((q) => q.is_dependency === false),
      `§2e expected 2 Zeta.Repo queries with is_dependency:false, got ${JSON.stringify(rootQs)}`,
    );

    // 3. Feed manifest DIRECTLY into `taut_sql_check.mjs <path> --json --strict` (ZERO adapter script!)
    const directCheck = spawnSync(process.execPath, [sqlCheckBin, gap015ManifestPath, "--json", "--strict"], {
      encoding: "utf8",
    });
    check(
      directCheck.status === 0,
      `§2e direct taut_sql_check --strict failed (rc=${directCheck.status}):\n${directCheck.stdout}\n${directCheck.stderr}`,
    );
    const directRep = JSON.parse(directCheck.stdout.trim()) as {
      ok: boolean;
      status: string;
      migrations_applied: number;
      skipped_dependency_queries: number;
      queries: Array<{
        id: string;
        mode: string;
        status: string;
        variants_checked: number;
        variants: Array<{ id: string; status: string; errors: string[] }>;
      }>;
      summary: {
        verified: number;
        partial_nullability: number;
        errors: number;
        total_variants: number;
        skipped_dependency_queries: number;
      };
    };
    check(
      directRep.ok === true &&
        directRep.status === "Verified" &&
        directRep.migrations_applied === 2 &&
        directRep.skipped_dependency_queries === 2 &&
        directRep.summary.skipped_dependency_queries === 2 &&
        directRep.summary.errors === 0 &&
        directRep.summary.verified === 2 &&
        directRep.summary.total_variants === 5 &&
        directRep.queries.length === 2,
      `§2e direct pipe report mismatch: ${JSON.stringify(directRep)}`,
    );
    const repFind = directRep.queries.find((q) => q.id.startsWith("Zeta.Repo.find_accounts@line"));
    const repIns = directRep.queries.find((q) => q.id.startsWith("Zeta.Repo.insert_account@line"));
    check(
      Boolean(
        repFind &&
          repFind.mode === "read" &&
          repFind.variants_checked === 4 &&
          repFind.variants.map((v) => v.id).every((vid) => vid.startsWith(`${repFind.id}[branch=`)),
      ),
      `§2e find_accounts normalized mode=read & 4 branch variant IDs mismatch: ${JSON.stringify(repFind)}`,
    );
    check(
      Boolean(repIns && repIns.mode === "write" && repIns.variants_checked === 1 && repIns.status === "Verified"),
      `§2e insert_account normalized mode=write mismatch: ${JSON.stringify(repIns)}`,
    );

    // 4. `--include-deps` includes dependency queries (fails on missing `_dep_only_outbox` table as expected)
    const inclDeps = spawnSync(process.execPath, [sqlCheckBin, gap015ManifestPath, "--json", "--include-deps"], {
      encoding: "utf8",
    });
    check(inclDeps.status === 1, `§2e --include-deps must include dep queries and catch missing _dep_only_outbox (rc=1), got rc=${inclDeps.status}`);
    const inclRep = JSON.parse(inclDeps.stdout.trim()) as {
      ok: boolean;
      skipped_dependency_queries: number;
      queries: Array<{ id: string; status: string; variants: Array<{ errors: string[] }> }>;
      summary: { skipped_dependency_queries: number; errors: number };
    };
    check(
      inclRep.ok === false &&
        inclRep.skipped_dependency_queries === 0 &&
        inclRep.summary.skipped_dependency_queries === 0 &&
        inclRep.queries.length === 4 &&
        inclRep.summary.errors === 2 &&
        inclRep.queries
          .filter((q) => q.id.startsWith("AlphaDep.Outbox."))
          .every((q) => q.variants[0].errors.some((e) => e.includes("_dep_only_outbox"))),
      `§2e --include-deps report mismatch: ${JSON.stringify(inclRep)}`,
    );

    // 5. Direct interop check: `mode: "query"` enforces read-only (`ReadOnlyViolation` on DELETE)
    //    and `row_columns` works when `row_schema` is absent!
    const interopCheck = spawnSync(process.execPath, [sqlCheckBin, "-", "--json"], {
      input: JSON.stringify({
        migrations: [{ version: 1, name: "init", sql: "CREATE TABLE items (id INTEGER PRIMARY KEY NOT NULL, label TEXT NOT NULL);" }],
        queries: [
          {
            module: "Mod",
            fn: "illegal_delete_in_query",
            line: 10,
            mode: "query",
            sql: "DELETE FROM items WHERE id = ?",
            param_count: 1,
            variants: [{ sql: "DELETE FROM items WHERE id = ?", param_count: 1, branch_bits: "" }],
          },
          {
            module: "Mod",
            fn: "missing_row_schema_uses_row_columns",
            line: 20,
            mode: "query",
            sql: "SELECT id, label FROM items WHERE id = ?",
            param_count: 1,
            row_columns: [
              { name: "id", type: "Int", nullable: false },
              { name: "label", type: "Text", nullable: false },
            ],
            variants: [{ sql: "SELECT id, label FROM items WHERE id = ?", param_count: 1, branch_bits: "" }],
          },
        ],
      }),
      encoding: "utf8",
    });
    check(interopCheck.status === 1, `§2e interop check must exit 1 on ReadOnlyViolation, got rc=${interopCheck.status}`);
    const interopRep = JSON.parse(interopCheck.stdout.trim()) as {
      queries: Array<{ id: string; mode: string; status: string; variants: Array<{ errors: string[] }> }>;
    };
    check(
      interopRep.queries[0].id === "Mod.illegal_delete_in_query@line10" &&
        interopRep.queries[0].mode === "read" &&
        interopRep.queries[0].status === "Error" &&
        interopRep.queries[0].variants[0].errors.some((e) => e.includes("ReadOnlyViolation")) &&
        interopRep.queries[1].id === "Mod.missing_row_schema_uses_row_columns@line20" &&
        interopRep.queries[1].status === "Verified",
      `§2e interop mode=query read-only & absent row_schema check mismatch: ${JSON.stringify(interopRep)}`,
    );

    console.log(
      `  [§2e] GAP-015 direct pipe-to-pipe (migrations auto-extracted, dep queries flagged/skipped & --include-deps verified, mode/row_columns/variants/id interop, ${ENGINE}): OK`,
    );
  }

  // =========================================================================
  // §3. Binary Hygiene: 0 B `libsqlite3` in `tautc` (macOS otool -L)
  // =========================================================================
  if (process.platform === "darwin") {
    const otool = spawnSync("otool", ["-L", bin], { encoding: "utf8" });
    check(otool.status === 0, "§3 otool -L must succeed");
    check(
      !otool.stdout.toLowerCase().includes("sqlite"),
      `§3 tautc must contain 0 B libsqlite3, got:\n${otool.stdout}`,
    );
    const libs = otool.stdout
      .split("\n")
      .slice(1)
      .map((l) => l.trim())
      .filter(Boolean);
    check(
      libs.length === 1 && libs[0].startsWith("/usr/lib/libSystem.B.dylib"),
      `§3 tautc must be strictly libc-only, got: ${JSON.stringify(libs)}`,
    );
    console.log(`  [§3] Binary hygiene (otool -L): strictly libc-only, 0 B libsqlite3: OK`);
  }

  console.log(`\nSUMMARY (${ENGINE}): passed=${passed}, failed=${failed}`);
  if (failed > 0) process.exit(1);
}

try {
  main();
} finally {
  for (const d of temps) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
}
