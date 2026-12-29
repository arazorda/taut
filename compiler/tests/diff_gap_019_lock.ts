/**
 * Regression Suite for GAP-019 (`tautc lock --contracts` resolving `[dependencies]` in `taut.toml`,
 * honoring `--locked`/`--update-lock`, and handling mixed `L3` + `L1` projects cleanly).
 *
 * Dual-runtime safe on BOTH Bun (JSC) and Node (V8), `zombieZ3=0`:
 *   bun run compiler/tests/diff_gap_019_lock.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gap_019_lock.ts --bin <path-to-tautc>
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
const PKG_OTEL = resolve(REPO_ROOT, "packages/taut-otel");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const ENGINE = isBun ? "bun" : "node";

let ACTIVE_STD_DIR = STD_DIR;

function resolveBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i]?.startsWith("--") && !bin && existsSync(args[i])) {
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
  throw new Error("Missing --bin <path-to-tautc> (binary not found)");
}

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
    signal: r.signal,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

function countZ3Processes(): number {
  const r = spawnSync("pgrep", ["-x", "z3"], { encoding: "utf8" });
  if (r.status !== 0 || !r.stdout.trim()) return 0;
  return r.stdout.trim().split("\n").filter((l) => l.trim().length > 0).length;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
}

interface ContractLockCliJson {
  ok: boolean;
  status: string;
  path?: string;
  hash?: string;
  existing_hash?: string;
  all_proved?: boolean;
  error?: string;
}

interface ContractLockfileJson {
  schemaVersion: number;
  std_sha256: string;
  modules: Record<
    string,
    {
      moduleName: string;
      level: string;
      functions: Record<
        string,
        {
          name: string;
          evidence: string;
          contractHash: string;
        }
      >;
    }
  >;
}

function parseJson<T>(raw: string, label: string): T {
  try {
    return JSON.parse(raw.trim()) as T;
  } catch (e) {
    throw new Error(`Invalid JSON for ${label}: ${String(e)}\nraw=${raw.slice(0, 600)}`);
  }
}

function main(): void {
  const bin = resolveBin();
  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  let passed = 0;
  let failed = 0;
  const check = (cond: unknown, label: string): void => {
    if (cond) {
      passed++;
    } else {
      failed++;
      console.error(`FAIL [${ENGINE}]: ${label}`);
    }
  };

  const z3Before = countZ3Processes();

  try {
    const stdTmp = mkTmp("taut_gap019_pinstd_");
    ACTIVE_STD_DIR = resolvePinnedStd(stdTmp);

    // =========================================================================
    // §1. GAP-019 Core: Real `[dependencies]` (`taut-otel` importing `Otel.Server`
    //     + `Otel.Policy`) + mixed `L3` + `L1` modules, write, deterministic hash,
    //     `--check` pass, and `--check` fail after tampering!
    // =========================================================================
    {
      const ws = mkTmp("taut_gap019_otel_mixed_");
      const depDir = join(ws, "dep_math");
      const appDir = join(ws, "app");
      const relOtel = relative(appDir, PKG_OTEL).split("\\").join("/");

      writeFiles(depDir, {
        "taut.toml": `[package]\nname = "dep_math"\nversion = "0.1.0"\n`,
        "src/DepMath/Core.tt": `module DepMath.Core
level L3
realm shared

@complete
pub export fn safe_inc(x: Int) -> Int
  uses {}
  requires x >= 0 && x <= 1000
  ensures outcome == Ok(x + 1)
= x + 1
`,
      });

      const appCoreV1 = `module App.Core
level L3
realm shared

import DepMath.Core
import Otel.Policy

@complete
pub export fn batch_plus_one(x: Int) -> Int
  uses {}
  requires x >= 0 && x <= 100
  ensures outcome == Ok(x + 65)
= {
  let cfg = Otel.Policy.default_relay_config()
  DepMath.Core.safe_inc(x: x) + cfg.max_batch_items
}
`;
      writeFiles(appDir, {
        "taut.toml": `[package]
name = "gap019_mixed_app"
version = "0.1.0"
edition = "2026"

[dependencies]
dep_math = { path = "../dep_math", version = "0.1.0" }
taut-otel = { path = "${relOtel}", version = "0.1.0" }
`,
        "src/App/Core.tt": appCoreV1,
        "src/App/Server.tt": `module App.Server
level L1
realm server

import App.Core
import Otel.Server

-- L1 server module referencing Otel.Server (exact GAP-019 repro!) + uncontracted division
pub fn handle_metric(x: Int, d: Int) -> Int = {
  let _ = Otel.Server.default_config(
    service_name: "gap019",
    lock_sha256: "abc",
    build_id: "b1",
    runtime: Otel.Server.ServerRuntime.NodeOrBun,
  )
  App.Core.batch_plus_one(x: 10) + (x / d)
}
`,
      });

      // 1a. `tautc lock --contracts --json <appDir>` succeeds & writes `taut.contracts.lock`
      const w1 = runTautc(bin, ["lock", "--contracts", "--json", appDir]);
      check(w1.signal === null, "§1a lock --contracts must not crash");
      check(
        w1.status === 0,
        `§1a lock --contracts --json must exit 0, got ${w1.status}:\nstdout=${w1.stdout}\nstderr=${w1.stderr}`,
      );
      const j1 = parseJson<ContractLockCliJson>(w1.stdout, "§1a write json");
      check(
        j1.ok === true && j1.status === "written" && j1.all_proved === true && typeof j1.hash === "string" && /^[0-9a-f]{64}$/.test(j1.hash),
        `§1a unexpected lock write json: ${w1.stdout}`,
      );
      const lockPath = join(appDir, "taut.contracts.lock");
      check(existsSync(lockPath), "§1a taut.contracts.lock must be created");
      check(!existsSync(join(appDir, "taut.lock")), "§1a --contracts must not create taut.lock");

      const lockTxt1 = readFileSync(lockPath, "utf8");
      const lockParsed = parseJson<ContractLockfileJson>(lockTxt1, "§1a lockfile content");
      const modNames = Object.keys(lockParsed.modules);
      const sortedNames = [...modNames].sort();
      check(
        JSON.stringify(modNames) === JSON.stringify(sortedNames),
        `§1a lockfile modules must be sorted deterministically: ${JSON.stringify(modNames)}`,
      );
      const mAppCore = lockParsed.modules["App.Core"];
      const mAppServer = lockParsed.modules["App.Server"];
      const mDepMath = lockParsed.modules["DepMath.Core"];
      const mOtelServer = lockParsed.modules["Otel.Server"];
      check(
        mAppCore !== undefined &&
          mAppCore.level === "L3" &&
          mAppCore.functions["batch_plus_one"]?.evidence === "Proved",
        `§1a App.Core must be L3 Proved in lockfile: ${JSON.stringify(mAppCore)}`,
      );
      check(
        mAppServer !== undefined &&
          mAppServer.level === "L1" &&
          mAppServer.functions["handle_metric"]?.evidence === "Unchecked",
        `§1a App.Server must be L1 Unchecked in lockfile: ${JSON.stringify(mAppServer)}`,
      );
      check(
        mDepMath !== undefined &&
          mDepMath.level === "L3" &&
          mDepMath.functions["safe_inc"]?.evidence === "Proved",
        `§1a DepMath.Core dep module must be L3 Proved in lockfile: ${JSON.stringify(mDepMath)}`,
      );
      check(
        mOtelServer !== undefined &&
          mOtelServer.level === "L3" &&
          mOtelServer.functions["default_config"]?.evidence === "Proved",
        `§1a Otel.Server dep module must be L3 Proved in lockfile: ${JSON.stringify(mOtelServer)}`,
      );

      // 1b. Repeated write is byte-identical with identical hash
      const w2 = runTautc(bin, ["lock", "--contracts", "--json", appDir]);
      check(w2.status === 0, `§1b second lock write failed: ${w2.stderr}`);
      const j2 = parseJson<ContractLockCliJson>(w2.stdout, "§1b second write");
      check(j2.hash === j1.hash, `§1b hash must be deterministic (${j1.hash} vs ${j2.hash})`);
      check(readFileSync(lockPath, "utf8") === lockTxt1, "§1b lockfile must be byte-identical across runs");

      // 1c. `--check` passes (JSON + human)
      const cOkJson = runTautc(bin, ["lock", "--contracts", "--check", "--json", appDir]);
      check(cOkJson.status === 0, `§1c --check --json must exit 0: ${cOkJson.stdout} ${cOkJson.stderr}`);
      const jChkOk = parseJson<ContractLockCliJson>(cOkJson.stdout, "§1c check ok");
      check(jChkOk.ok === true && jChkOk.status === "ok" && jChkOk.hash === j1.hash, `§1c bad check JSON: ${cOkJson.stdout}`);
      const cOkHum = runTautc(bin, ["lock", "--contracts", "--check", appDir]);
      check(cOkHum.status === 0, `§1c --check human must exit 0: ${cOkHum.stderr}`);

      // 1d. `--out <custom-path>` write + `--check --out <custom-path>` pass
      const customOut = join(ws, "custom.contracts.lock.json");
      const wOut = runTautc(bin, ["lock", "--contracts", "--out", customOut, appDir]);
      check(wOut.status === 0 && existsSync(customOut), `§1d --out write failed: ${wOut.stderr}`);
      check(readFileSync(customOut, "utf8") === lockTxt1, "§1d --out output must match default lockfile byte-for-byte");
      const cOut = runTautc(bin, ["lock", "--contracts", "--check", "--out", customOut, appDir]);
      check(cOut.status === 0, `§1d --check --out failed: ${cOut.stderr}`);

      // 1e. Tamper root L3 module -> `--check` MUST fail with drift (exit 1)
      writeFileSync(
        join(appDir, "src/App/Core.tt"),
        appCoreV1.replace("requires x >= 0 && x <= 100", "requires x >= 0 && x <= 200"),
        "utf8",
      );
      const cDriftRoot = runTautc(bin, ["lock", "--contracts", "--check", "--json", appDir]);
      check(cDriftRoot.status === 1, `§1e root tamper --check must exit 1, got ${cDriftRoot.status}`);
      const jDriftRoot = parseJson<ContractLockCliJson>(cDriftRoot.stdout, "§1e root drift");
      check(
        jDriftRoot.ok === false && jDriftRoot.status === "drift" && jDriftRoot.hash !== jDriftRoot.existing_hash,
        `§1e expected drift JSON: ${cDriftRoot.stdout}`,
      );
      // Restore root
      writeFileSync(join(appDir, "src/App/Core.tt"), appCoreV1, "utf8");
      check(runTautc(bin, ["lock", "--contracts", "--check", appDir]).status === 0, "§1e restore root check must pass");

      // 1f. Tamper dependency `.tt` module -> `--check` MUST detect drift (exit 1)
      const depPath = join(depDir, "src/DepMath/Core.tt");
      const depOrig = readFileSync(depPath, "utf8");
      writeFileSync(depPath, depOrig.replace("requires x >= 0 && x <= 1000", "requires x >= 0 && x <= 500"), "utf8");
      const cDriftDep = runTautc(bin, ["lock", "--contracts", "--check", "--json", appDir]);
      check(cDriftDep.status === 1, `§1f dep tamper --check must exit 1, got ${cDriftDep.status}`);
      const jDriftDep = parseJson<ContractLockCliJson>(cDriftDep.stdout, "§1f dep drift");
      check(jDriftDep.ok === false && jDriftDep.status === "drift", `§1f expected drift JSON: ${cDriftDep.stdout}`);
      writeFileSync(depPath, depOrig, "utf8");

      // 1g. Tamper lockfile directly -> `--check` fails with drift / invalid
      writeFileSync(customOut, lockTxt1.replace('"Proved"', '"Unchecked"'), "utf8");
      const cTamperFile = runTautc(bin, ["lock", "--contracts", "--check", "--json", "--out", customOut, appDir]);
      check(
        cTamperFile.status === 1 && cTamperFile.stdout.includes('"status":"drift"'),
        `§1g tampered lockfile must report drift: ${cTamperFile.stdout} ${cTamperFile.stderr}`,
      );
    }

    // =========================================================================
    // §2. Transitive `[dependencies]` + `--locked` / `--update-lock` enforcement
    // =========================================================================
    {
      const ws = mkTmp("taut_gap019_locked_");
      const pkgB = join(ws, "pkg_b");
      const pkgA = join(ws, "pkg_a");
      const appDir = join(ws, "app");

      writeFiles(pkgB, {
        "taut.toml": `[package]\nname = "pkg_b"\nversion = "0.1.0"\n`,
        "src/PkgB/Base.tt": `module PkgB.Base
level L3
realm shared

pub fn base() -> Int
  uses {}
  ensures outcome == Ok(40)
= 40
`,
      });
      writeFiles(pkgA, {
        "taut.toml": `[package]\nname = "pkg_a"\nversion = "0.1.0"\n\n[dependencies]\npkg_b = { path = "../pkg_b" }\n`,
        "src/PkgA/Mid.tt": `module PkgA.Mid
level L3
realm shared

import PkgB.Base

pub fn mid() -> Int
  uses {}
  ensures outcome == Ok(42)
= PkgB.Base.base() + 2
`,
      });
      writeFiles(appDir, {
        "taut.toml": `[package]\nname = "locked_contracts_app"\nversion = "0.1.0"\n\n[dependencies]\npkg_a = { path = "../pkg_a" }\n`,
        "src/App/Main.tt": `module App.Main
level L3
realm shared

import PkgA.Mid

pub export fn run() -> Int
  uses {}
  ensures outcome == Ok(42)
= PkgA.Mid.mid()
`,
      });

      // 2a. `--locked` + `--update-lock` together -> exit 2
      const rBoth = runTautc(bin, ["lock", "--contracts", "--locked", "--update-lock", appDir]);
      check(rBoth.status === 2, `§2a combining --locked and --update-lock must exit 2, got ${rBoth.status}`);

      // 2b. `--locked` without `taut.lock` -> fails closed with LockfileMissing (exit 1)
      const rMiss = runTautc(bin, ["lock", "--contracts", "--locked", "--json", appDir]);
      check(
        rMiss.status === 1 && rMiss.stdout.includes("LockfileMissing"),
        `§2b --contracts --locked without taut.lock must fail with LockfileMissing: ${rMiss.stdout} ${rMiss.stderr}`,
      );

      // 2c. Generate `taut.lock` via `tautc lock <appDir>`, then `lock --contracts --locked` succeeds!
      const rPkgLock = runTautc(bin, ["lock", appDir]);
      check(rPkgLock.status === 0 && existsSync(join(appDir, "taut.lock")), `§2c tautc lock failed: ${rPkgLock.stderr}`);

      const rCLock = runTautc(bin, ["lock", "--contracts", "--locked", "--json", appDir]);
      check(
        rCLock.status === 0 && existsSync(join(appDir, "taut.contracts.lock")),
        `§2c lock --contracts --locked must succeed: ${rCLock.stdout}\n${rCLock.stderr}`,
      );
      const rCCheck = runTautc(bin, ["lock", "--contracts", "--locked", "--check", "--json", appDir]);
      check(rCCheck.status === 0, `§2c lock --contracts --locked --check failed: ${rCCheck.stdout}\n${rCCheck.stderr}`);

      // 2d. Modify transitive dep `pkg_b` without updating `taut.lock` -> fails closed with LockfileMismatch!
      writeFileSync(
        join(pkgB, "src/PkgB/Base.tt"),
        `module PkgB.Base
level L3
realm shared

-- updated comment
pub fn base() -> Int
  uses {}
  ensures outcome == Ok(40)
= 40
`,
        "utf8",
      );
      const rMismatch = runTautc(bin, ["lock", "--contracts", "--json", appDir]);
      check(
        rMismatch.status === 1 && rMismatch.stdout.includes("LockfileMismatch"),
        `§2d tampered dep with existing taut.lock must fail with LockfileMismatch: ${rMismatch.stdout} ${rMismatch.stderr}`,
      );

      // 2e. `--update-lock` refreshes `taut.lock` AND writes `taut.contracts.lock` -> `--locked --check` passes!
      const rUpd = runTautc(bin, ["lock", "--contracts", "--update-lock", "--json", appDir]);
      check(rUpd.status === 0, `§2e lock --contracts --update-lock failed: ${rUpd.stdout}\n${rUpd.stderr}`);
      const rAfter = runTautc(bin, ["lock", "--contracts", "--locked", "--check", appDir]);
      check(rAfter.status === 0, `§2e lock --contracts --locked --check after --update-lock failed: ${rAfter.stderr}`);
    }

    // =========================================================================
    // §3. Pure `L1` project with `[dependencies]` (0 SMT-gated modules)
    // =========================================================================
    {
      const ws = mkTmp("taut_gap019_l1_only_");
      const depDir = join(ws, "dep_l1");
      const appDir = join(ws, "app_l1");
      writeFiles(depDir, {
        "taut.toml": `[package]\nname = "dep_l1"\nversion = "0.1.0"\n`,
        "src/DepL1/Util.tt": `module DepL1.Util
level L1
realm shared

pub fn raw_div(a: Int, b: Int) -> Int = a / b
`,
      });
      writeFiles(appDir, {
        "taut.toml": `[package]\nname = "app_l1"\nversion = "0.1.0"\n\n[dependencies]\ndep_l1 = { path = "../dep_l1" }\n`,
        "src/AppL1/Entry.tt": `module AppL1.Entry
level L1
realm shared

import DepL1.Util

pub fn run(x: Int) -> Int = DepL1.Util.raw_div(a: 100, b: x)
`,
      });
      const rW = runTautc(bin, ["lock", "--contracts", "--json", appDir]);
      check(rW.status === 0, `§3 pure L1 project with deps lock --contracts must exit 0: ${rW.stdout}\n${rW.stderr}`);
      const jW = parseJson<ContractLockCliJson>(rW.stdout, "§3 write json");
      check(jW.ok === true && jW.status === "written" && jW.all_proved === true, `§3 unexpected json: ${rW.stdout}`);
      const rC = runTautc(bin, ["lock", "--contracts", "--check", appDir]);
      check(rC.status === 0, `§3 pure L1 project --check must exit 0: ${rC.stderr}`);
    }

    // =========================================================================
    // §4. Error hygiene: missing dependency path fails cleanly without writing file
    // =========================================================================
    {
      const badProj = mkTmp("taut_gap019_missing_dep_");
      writeFiles(badProj, {
        "taut.toml": `[package]\nname = "bad_dep"\nversion = "0.1.0"\n\n[dependencies]\nmissing = { path = "../does_not_exist" }\n`,
        "src/Bad/Main.tt": `module Bad.Main\nlevel L3\nrealm shared\npub fn ok() -> Int = 1\n`,
      });
      const rBad = runTautc(bin, ["lock", "--contracts", "--json", badProj]);
      check(rBad.status === 1, `§4 missing dep must exit 1, got ${rBad.status}`);
      check(!existsSync(join(badProj, "taut.contracts.lock")), "§4 missing dep must NOT write taut.contracts.lock");
      const jBad = parseJson<ContractLockCliJson>(rBad.stdout, "§4 error json");
      check(jBad.ok === false && jBad.status === "error", `§4 expected error json: ${rBad.stdout}`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  const z3After = countZ3Processes();
  const zombieZ3 = Math.max(0, z3After - z3Before);
  check(zombieZ3 === 0, `zombieZ3 must be 0 (before=${z3Before}, after=${z3After})`);

  console.log(`[diff_gap_019_lock] ${ENGINE}: ${passed} passed, ${failed} failed (zombieZ3=${zombieZ3})`);
  if (failed > 0) process.exit(1);
}

main();
