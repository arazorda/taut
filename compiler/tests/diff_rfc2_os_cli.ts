/**
 * Taut RFC-0002 Tier-2 First-Party Packages Suite (`diff_rfc2_os_cli.ts`)
 *   - `packages/taut-os/` (`TautOs.Path`, `TautOs.PathText`, `TautOs.Fs`, `TautOs.Process`, `TautOs.Kv`)
 *   - `packages/taut-cli/` (`TautCli.Spec`, `TautCli.Help`, `TautCli.Parse`)
 *
 * Verifies on BOTH Bun (JSC) and Node (V8):
 *   §1. `tautc fmt --check`, `tautc check`, `R0-4` Host/Write/Shell.arg/realm soundness,
 *       and `tautc verify --ci --no-cache` on `TautOs.Path` & `TautCli.Spec`
 *       (100% pure bare Z3 `Proved`, 0 `ProvedModulo`, 0 unproven).
 *   §2. Compiled `TautOs.Path` & `TautOs.PathText` lexical normalization, `join_safe`,
 *       `is_traversing`, `basename`, `extname` (rejecting `..`, leading `/`, NUL,
 *       Windows drive letters, backslashes).
 *   §3. Compiled `TautOs.Fs` (`LiveFs`, `uses { Host }`): `RootDir`-jailed CRUD +
 *       adversarial path-traversal AND real OS symlink-escape attacks (file symlink,
 *       directory symlink, dangling symlink, prefix-collision sibling `<root>2`)
 *       all failing with typed `FsError.PathEscape`.
 *   §4. Compiled `TautOs.Fs` (`SimFs`, `uses {}`, zero `Host`): deterministic in-memory
 *       CRUD, sorted `list_dir`, isolation between layer invocations, and escape rejection.
 *   §5. Compiled `TautOs.Process`: real subprocess spawn (`LiveProcess`, `shell: false`,
 *       zero shell interpolation, bounded stdout capture truncation without pipe deadlock,
 *       timeout `SIGTERM` -> grace -> `SIGKILL` killing a SIGTERM-ignoring child, and
 *       `Scope(r)` abort termination with 0 orphan processes) + deterministic `SimProcess`.
 *   §6. Compiled `TautOs.Kv`: `MemoryKv` / `SimKv` virtual-clock TTL expiration + CAS
 *       (swap, conflict, post-expiry CAS) + `RootDir`-jailed `FileKv` over both `LiveFs`
 *       and `SimFs` (including traversal-shaped keys safely jailed inside `RootDir`).
 *   §7. Compiled `TautCli`: declarative spec, subcommands, long/short/combined flags,
 *       `--` separator, typed values & defaults, deterministic `--help` / `--version`,
 *       structured exit codes (`0` ok, `2` usage error, `1` runtime error), and
 *       unknown-flag / unknown-subcommand rejection + Levenshtein typo suggestions.
 *   §8. Process hygiene: `zombieZ3 = 0`, active child process count `= 0`.
 *
 * Usage:
 *   bun run compiler/tests/diff_rfc2_os_cli.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_rfc2_os_cli.ts [--bin <path-to-tautc>]
 */

import { lockedModule } from "./rulesV1.ts";
import { countTestZ3 as countLiveZ3 } from "./helpers/process_leaks.ts";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const STD_DIR = resolve(REPO_ROOT, "std");

const PKG_OS = resolve(REPO_ROOT, "packages/taut-os");
const PKG_CLI = resolve(REPO_ROOT, "packages/taut-cli");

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
    console.error(`  FAIL (${ENGINE}): ${msg}`);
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
  throw new Error("Missing tautc binary (pass --bin <path-to-tautc>)");
}

/**
 * Resolves a pinned `std/` directory matching `std/manifest.json`.
 * Uses live `STD_DIR` directly when `std/` matches `std/manifest.json`;
 * falls back to reconstructing the pinned baseline from git history if Stage 0
 * `std/` edits are mid-flight before final manifest re-pinning.
 */
function resolvePinnedStdDir(): string {
  const manifest = JSON.parse(readFileSync(join(STD_DIR, "manifest.json"), "utf8")) as {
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

  const pinStd = mkTmp("taut_os_cli_pin_std_");
  cpSync(join(STD_DIR, "manifest.json"), join(pinStd, "manifest.json"));
  for (const entry of manifest.files) {
    const dst = join(pinStd, entry.path);
    mkdirSync(dirname(dst), { recursive: true });
    const livePath = join(STD_DIR, entry.path);
    const liveBuf = existsSync(livePath) ? readFileSync(livePath) : null;
    const liveHash = liveBuf ? createHash("sha256").update(liveBuf).digest("hex") : "";
    if (liveBuf && liveHash === entry.sha256) {
      writeFileSync(dst, liveBuf);
      continue;
    }
    const revList = spawnSync("git", ["rev-list", "-n", "20", "HEAD", "--", `std/${entry.path}`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    const commits = revList.status === 0 ? revList.stdout.trim().split(/\s+/).filter(Boolean) : [];
    let matchedBuf: Buffer | null = null;
    for (const sha of commits) {
      const blob = spawnSync("git", ["show", `${sha}:std/${entry.path}`], {
        cwd: REPO_ROOT,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (blob.status === 0 && blob.stdout) {
        const h = createHash("sha256").update(blob.stdout).digest("hex");
        if (h === entry.sha256) {
          matchedBuf = blob.stdout;
          break;
        }
      }
    }
    if (!matchedBuf) {
      throw new Error(`Could not locate pinned std blob for ${entry.path} (sha256=${entry.sha256})`);
    }
    writeFileSync(dst, matchedBuf);
  }
  return pinStd;
}

function runTautc(bin: string, stdDir: string, args: string[], cwd?: string) {
  const fullArgs = args[0] === "fmt" ? args : ["--std-dir", stdDir, ...args];
  const r = spawnSync(bin, fullArgs, {
    cwd: cwd ?? REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, signal: r.signal, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: unknown) {
    const code = (e as { code?: string })?.code;
    return code === "EPERM";
  }
}

interface VerifyJson {
  allProved: boolean;
  modules: Array<{
    module: string;
    allProved: boolean;
    functions: Array<{
      fnName: string;
      status: string;
      vcs: Array<{ id: string; passed: boolean }>;
    }>;
  }>;
}

function summarizeVerify(rep: VerifyJson): {
  modules: number;
  fns: number;
  vcs: number;
  nonBareProved: string[];
} {
  let fns = 0;
  let vcs = 0;
  const nonBareProved: string[] = [];
  for (const m of rep.modules) {
    for (const f of m.functions) {
      fns++;
      vcs += f.vcs.length;
      if (f.status !== "Proved") nonBareProved.push(`${m.module}.${f.fnName}:${f.status}`);
      for (const v of f.vcs) {
        if (!v.passed) nonBareProved.push(`${m.module}.${f.fnName}:${v.id}`);
      }
    }
  }
  return { modules: rep.modules.length, fns, vcs, nonBareProved };
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const z3Before = countLiveZ3();
  const stdDir = resolvePinnedStdDir();

  console.log(`=== RFC-0002 Tier-2 Packages Suite: taut-os & taut-cli (${ENGINE}, bin=${bin}) ===`);

  try {
    // =========================================================================
    // §1. Formatting, Typechecking, Z3 Bare-Proved Verification & Static Guards
    // =========================================================================
    for (const pkg of [
      { name: "taut-os", dir: PKG_OS },
      { name: "taut-cli", dir: PKG_CLI },
    ]) {
      const fmtRes = runTautc(bin, stdDir, ["fmt", "--check", pkg.dir]);
      check(fmtRes.status === 0, `§1 ${pkg.name} fmt --check failed:\n${fmtRes.stdout}\n${fmtRes.stderr}`);

      const chkRes = runTautc(bin, stdDir, ["check", pkg.dir]);
      check(chkRes.status === 0, `§1 ${pkg.name} check failed:\n${chkRes.stdout}\n${chkRes.stderr}`);
    }

    // bare `Proved` verification of `TautOs.Path`
    const verPath = runTautc(bin, stdDir, [
      "verify",
      "--ci",
      "--no-cache",
      "--json",
      lockedModule(bin, readFileSync(join(PKG_OS, "src/TautOs/Path.tt"), "utf8"), mkTmp("taut_verify_"), stdDir),
    ]);
    check(verPath.status === 0, `§1 TautOs.Path verify --ci failed:\n${verPath.stdout}\n${verPath.stderr}`);
    const pathRep = JSON.parse(verPath.stdout.trim()).report as VerifyJson;
    const pathSum = summarizeVerify(pathRep);
    check(pathRep.allProved === true, "§1 TautOs.Path allProved must be true");
    check(
      pathSum.nonBareProved.length === 0,
      `§1 TautOs.Path must be 100% bare Proved (0 ProvedModulo/unproven), got ${JSON.stringify(pathSum.nonBareProved)}`,
    );
    check(pathSum.fns >= 15 && pathSum.vcs >= 100, `§1 TautOs.Path expected >=15 fns and >=100 VCs, got ${JSON.stringify(pathSum)}`);

    // bare `Proved` verification of `TautCli.Spec`
    const verSpec = runTautc(bin, stdDir, [
      "verify",
      "--ci",
      "--no-cache",
      "--json",
      lockedModule(bin, readFileSync(join(PKG_CLI, "src/TautCli/Spec.tt"), "utf8"), mkTmp("taut_verify_"), stdDir),
    ]);
    check(verSpec.status === 0, `§1 TautCli.Spec verify --ci failed:\n${verSpec.stdout}\n${verSpec.stderr}`);
    const specRep = JSON.parse(verSpec.stdout.trim()).report as VerifyJson;
    const spec = specRep.modules.find((m) => m.module === "TautCli.Spec");
    if (!spec) throw new Error("Missing TautCli.Spec verification report");
    const specSum = summarizeVerify({ allProved: spec.allProved, modules: [spec] });
    check(spec.functions.length > 0 && spec.allProved === true, "§1 TautCli.Spec allProved must be true");
    check(
      specSum.nonBareProved.length === 0,
      `§1 TautCli.Spec must be 100% bare Proved, got ${JSON.stringify(specSum.nonBareProved)}`,
    );
    console.log(
      `  [§1a] fmt=OK, check=OK, Z3 bare Proved: TautOs.Path (${pathSum.fns} fns, ${pathSum.vcs} VCs) & TautCli.Spec (${specSum.fns} fns, ${specSum.vcs} VCs)`,
    );

    // Static negative capability / realm / Shell.arg checks
    const negRoot = mkTmp("taut_os_cli_neg_");
    const runNeg = (name: string, moduleSrc: string, expectCode: string, expectOk = false) => {
      const dir = join(negRoot, name);
      const relOs = relative(dir, PKG_OS).split("\\").join("/");
      const relCli = relative(dir, PKG_CLI).split("\\").join("/");
      writeFiles(dir, {
        "taut.toml": `[package]
name = "neg_${name}"
version = "0.1.0"
edition = "2026"

[dependencies]
taut-os = { path = "${relOs}", version = "0.1.0" }
taut-cli = { path = "${relCli}", version = "0.1.0" }
`,
        "src/Neg/Test.tt": moduleSrc,
      });
      const r = runTautc(bin, stdDir, ["check", "--json", dir]);
      if (expectOk) {
        check(r.status === 0, `§1b positive '${name}' expected OK, got:\n${r.stdout}\n${r.stderr}`);
      } else {
        const out = `${r.stdout}\n${r.stderr}`;
        check(
          r.status !== 0 && out.includes(expectCode),
          `§1b negative '${name}' expected ${expectCode}, got rc=${r.status}:\n${out}`,
        );
      }
    };

    runNeg(
      "live_fs_requires_host",
      `module Neg.Test
realm server
import TautOs.Fs
pub fn bad() -> Outcome(Bool, TautOs.Fs.FsError) =
  with_layer(TautOs.Fs.LiveFs, fn() => match TautOs.Fs.open_root(root_path: "/tmp") {
    Ok(r) => TautOs.Fs.exists(root: r, rel_path: "a.txt"),
    Fail(e) => Fail(e),
  })
`,
      "UnhandledEffect",
    );

    runNeg(
      "live_process_requires_host",
      `module Neg.Test
realm server
import TautOs.Process
pub fn bad() -> Outcome(TautOs.Process.ProcessOutput, TautOs.Process.ProcessError) uses { Async } =
  with_layer(TautOs.Process.LiveProcess, fn() => TautOs.Process.run(exe: "echo", args: [TautOs.Process.arg(Shell.arg("hi"))], opts: TautOs.Process.default_options()).await)
`,
      "UnhandledEffect",
    );

    runNeg(
      "fs_write_requires_write_cap",
      `module Neg.Test
realm server
import TautOs.Fs
pub fn bad(r: TautOs.Fs.RootDir) -> Outcome(Unit, TautOs.Fs.FsError) uses { TautOs.Fs.Fs } =
  TautOs.Fs.write_text(root: r, rel_path: "x.txt", content: "hi")
`,
      "MissingCapability",
    );

    runNeg(
      "shell_arg_rejects_injection",
      `module Neg.Test
realm server
import TautOs.Process
pub fn bad() -> TautOs.Process.ShellArg =
  TautOs.Process.arg(Shell.arg("ok; rm -rf /"))
`,
      "DynamicSinkText",
    );

    runNeg(
      "taut_os_blocked_in_client_realm",
      `module Neg.Test
realm client
import TautOs.Fs
pub fn bad() -> Int = 1
`,
      "Realm",
    );

    runNeg(
      "taut_cli_allowed_in_client_realm",
      `module Neg.Test
realm client
import TautCli.Spec
import TautCli.Parse
pub fn ok() -> Int = TautCli.Spec.runtime_error_exit_code()
`,
      "",
      true,
    );

    console.log(`  [§1b] R0-4 Host/Write/Shell.arg/realm static guards (6 checks, ${ENGINE}): OK`);

    // =========================================================================
    // Build Genuine Consumer Project Depending on BOTH `taut-os` & `taut-cli`
    // =========================================================================
    const consumerDir = mkTmp("taut_os_cli_consumer_");
    const distDir = join(consumerDir, "dist");
    const relOs = relative(consumerDir, PKG_OS).split("\\").join("/");
    const relCli = relative(consumerDir, PKG_CLI).split("\\").join("/");

    writeFiles(consumerDir, {
      "taut.toml": `[package]
name = "os_cli_consumer"
version = "0.1.0"
edition = "2026"

[dependencies]
taut-os = { path = "${relOs}", version = "0.1.0" }
taut-cli = { path = "${relCli}", version = "0.1.0" }
`,
      "src/Consumer/Harness.tt": `module Consumer.Harness
realm server

import Core.Array
import Core.Bytes
import Core.Int
import Core.Option
import Core.Outcome
import Core.Text
import Core.Time
import Std.Clock
import TautOs.Path
import TautOs.PathText
import TautOs.Fs
import TautOs.Process
import TautOs.Kv
import TautCli.Spec
import TautCli.Help
import TautCli.Parse

-- ===========================================================================
-- §2. TautOs.Path / TautOs.PathText Exports
-- ===========================================================================
pub export fn path_is_traversing(p: Text) -> Bool = TautOs.PathText.is_traversing(p)

pub export fn path_normalize(p: Text) -> Text = match TautOs.PathText.normalize_rel(p) {
  Ok(n) => "OK:" ++ n,
  Fail(TautOs.Path.PathError.EmptyPath) => "ERR:EmptyPath",
  Fail(TautOs.Path.PathError.NullByteForbidden) => "ERR:NullByteForbidden",
  Fail(TautOs.Path.PathError.BackslashForbidden) => "ERR:BackslashForbidden",
  Fail(TautOs.Path.PathError.AbsolutePath) => "ERR:AbsolutePath",
  Fail(TautOs.Path.PathError.DriveLetterForbidden) => "ERR:DriveLetterForbidden",
  Fail(TautOs.Path.PathError.TraversalForbidden) => "ERR:TraversalForbidden",
}

pub export fn path_join_safe(base: Text, rel: Text) -> Text = match TautOs.PathText.join_safe(base: base, rel: rel) {
  Ok(j) => "OK:" ++ j,
  Fail(TautOs.Path.PathError.EmptyPath) => "ERR:EmptyPath",
  Fail(TautOs.Path.PathError.NullByteForbidden) => "ERR:NullByteForbidden",
  Fail(TautOs.Path.PathError.BackslashForbidden) => "ERR:BackslashForbidden",
  Fail(TautOs.Path.PathError.AbsolutePath) => "ERR:AbsolutePath",
  Fail(TautOs.Path.PathError.DriveLetterForbidden) => "ERR:DriveLetterForbidden",
  Fail(TautOs.Path.PathError.TraversalForbidden) => "ERR:TraversalForbidden",
}

pub export fn path_basename(p: Text) -> Text = TautOs.PathText.basename(p)
pub export fn path_extname(p: Text) -> Text = TautOs.PathText.extname(p)

-- ===========================================================================
-- §3. TautOs.Fs LiveFs Exports (uses { Host })
-- ===========================================================================
fn fmt_fs_err(_ e: TautOs.Fs.FsError) -> Text = match e {
  TautOs.Fs.FsError.PathEscape(m) => "PathEscape:" ++ m,
  TautOs.Fs.FsError.NotFound(m) => "NotFound:" ++ m,
  TautOs.Fs.FsError.PermissionDenied(m) => "PermissionDenied:" ++ m,
  TautOs.Fs.FsError.NotADirectory(m) => "NotADirectory:" ++ m,
  TautOs.Fs.FsError.IsADirectory(m) => "IsADirectory:" ++ m,
  TautOs.Fs.FsError.InvalidRoot(m) => "InvalidRoot:" ++ m,
  TautOs.Fs.FsError.IoError(m) => "IoError:" ++ m,
}

pub export fn live_fs_crud(root_path: Text) -> Text uses { Host, Write } =
  with_layer(TautOs.Fs.LiveFs, fn() => match TautOs.Fs.open_root(root_path: root_path) {
    Fail(e) => "OPEN_FAIL:" ++ fmt_fs_err(e),
    Ok(root) => {
      let r1 = TautOs.Fs.mkdir_p(root: root, rel_path: "sub/deep")
      let r2 = TautOs.Fs.write_text(root: root, rel_path: "sub/deep/hello.txt", content: "hello-taut-os")
      let r3 = TautOs.Fs.read_text(root: root, rel_path: "sub/deep/hello.txt")
      let raw_bytes = Core.Bytes.from_array(data: [0, 1, 127, 255])
      let r4 = TautOs.Fs.write_bytes(root: root, rel_path: "sub/bin.dat", data: raw_bytes)
      let r5 = TautOs.Fs.read_bytes(root: root, rel_path: "sub/bin.dat")
      let r6 = TautOs.Fs.exists(root: root, rel_path: "sub/deep/hello.txt")
      let r7 = TautOs.Fs.list_dir(root: root, rel_path: "sub")
      let r8 = TautOs.Fs.remove(root: root, rel_path: "sub/bin.dat")
      let r9 = TautOs.Fs.exists(root: root, rel_path: "sub/bin.dat")
      TautOs.Fs.close_root(root: root)
      let _ = (r1, r2, r4, r8)
      let txt = match r3 { Ok(t) => t, Fail(e) => fmt_fs_err(e) }
      let hex = match r5 { Ok(b) => Core.Bytes.to_hex(b: b), Fail(e) => fmt_fs_err(e) }
      let ex1 = match r6 { Ok(b) => if b { "true" } else { "false" }, Fail(e) => fmt_fs_err(e) }
      let ls = match r7 { Ok(xs) => Text.join(xs, ","), Fail(e) => fmt_fs_err(e) }
      let ex2 = match r9 { Ok(b) => if b { "true" } else { "false" }, Fail(e) => fmt_fs_err(e) }
      txt ++ "|" ++ hex ++ "|" ++ ex1 ++ "|" ++ ls ++ "|" ++ ex2
    },
  })

pub export fn live_fs_try_read(root_path: Text, rel_path: Text) -> Text uses { Host } =
  with_layer(TautOs.Fs.LiveFs, fn() => match TautOs.Fs.open_root(root_path: root_path) {
    Fail(e) => fmt_fs_err(e),
    Ok(root) => {
      let out = match TautOs.Fs.read_text(root: root, rel_path: rel_path) {
        Ok(t) => "OK:" ++ t,
        Fail(e) => fmt_fs_err(e),
      }
      TautOs.Fs.close_root(root: root)
      out
    },
  })

pub export fn live_fs_try_read_bytes(root_path: Text, rel_path: Text) -> Text uses { Host } =
  with_layer(TautOs.Fs.LiveFs, fn() => match TautOs.Fs.open_root(root_path: root_path) {
    Fail(e) => fmt_fs_err(e),
    Ok(root) => {
      let out = match TautOs.Fs.read_bytes(root: root, rel_path: rel_path) {
        Ok(b) => "OK:" ++ Core.Bytes.to_hex(b: b),
        Fail(e) => fmt_fs_err(e),
      }
      TautOs.Fs.close_root(root: root)
      out
    },
  })

pub export fn live_fs_try_write(root_path: Text, rel_path: Text, content: Text) -> Text uses { Host, Write } =
  with_layer(TautOs.Fs.LiveFs, fn() => match TautOs.Fs.open_root(root_path: root_path) {
    Fail(e) => fmt_fs_err(e),
    Ok(root) => {
      let out = match TautOs.Fs.write_text(root: root, rel_path: rel_path, content: content) {
        Ok(_) => "OK",
        Fail(e) => fmt_fs_err(e),
      }
      TautOs.Fs.close_root(root: root)
      out
    },
  })

pub export fn live_fs_try_exists(root_path: Text, rel_path: Text) -> Text uses { Host } =
  with_layer(TautOs.Fs.LiveFs, fn() => match TautOs.Fs.open_root(root_path: root_path) {
    Fail(e) => fmt_fs_err(e),
    Ok(root) => {
      let out = match TautOs.Fs.exists(root: root, rel_path: rel_path) {
        Ok(b) => if b { "OK:true" } else { "OK:false" },
        Fail(e) => fmt_fs_err(e),
      }
      TautOs.Fs.close_root(root: root)
      out
    },
  })

pub export fn live_fs_try_list(root_path: Text, rel_path: Text) -> Text uses { Host } =
  with_layer(TautOs.Fs.LiveFs, fn() => match TautOs.Fs.open_root(root_path: root_path) {
    Fail(e) => fmt_fs_err(e),
    Ok(root) => {
      let out = match TautOs.Fs.list_dir(root: root, rel_path: rel_path) {
        Ok(xs) => "OK:" ++ Text.join(xs, ","),
        Fail(e) => fmt_fs_err(e),
      }
      TautOs.Fs.close_root(root: root)
      out
    },
  })

pub export fn live_fs_try_mkdir(root_path: Text, rel_path: Text) -> Text uses { Host, Write } =
  with_layer(TautOs.Fs.LiveFs, fn() => match TautOs.Fs.open_root(root_path: root_path) {
    Fail(e) => fmt_fs_err(e),
    Ok(root) => {
      let out = match TautOs.Fs.mkdir_p(root: root, rel_path: rel_path) {
        Ok(_) => "OK",
        Fail(e) => fmt_fs_err(e),
      }
      TautOs.Fs.close_root(root: root)
      out
    },
  })

pub export fn live_fs_try_remove(root_path: Text, rel_path: Text) -> Text uses { Host, Write } =
  with_layer(TautOs.Fs.LiveFs, fn() => match TautOs.Fs.open_root(root_path: root_path) {
    Fail(e) => fmt_fs_err(e),
    Ok(root) => {
      let out = match TautOs.Fs.remove(root: root, rel_path: rel_path) {
        Ok(_) => "OK",
        Fail(e) => fmt_fs_err(e),
      }
      TautOs.Fs.close_root(root: root)
      out
    },
  })

-- ===========================================================================
-- §4. TautOs.Fs Pure Deterministic SimFs Exports (ZERO Host!)
-- ===========================================================================
pub export fn sim_fs_roundtrip() -> Text uses { Write } =
  with_layer(TautOs.Fs.SimFs, fn() => match TautOs.Fs.open_root(root_path: "/virtual-app") {
    Fail(e) => fmt_fs_err(e),
    Ok(root) => {
      let _ = TautOs.Fs.mkdir_p(root: root, rel_path: "a/b")
      let _ = TautOs.Fs.write_text(root: root, rel_path: "a/b/note.txt", content: "sim-ok")
      let _ = TautOs.Fs.write_bytes(root: root, rel_path: "a/raw.bin", data: Core.Bytes.from_array(data: [10, 20, 30]))
      let txt = match TautOs.Fs.read_text(root: root, rel_path: "./a//b/note.txt") { Ok(t) => t, Fail(e) => fmt_fs_err(e) }
      let hex = match TautOs.Fs.read_bytes(root: root, rel_path: "a/raw.bin") { Ok(b) => Core.Bytes.to_hex(b: b), Fail(e) => fmt_fs_err(e) }
      let ls = match TautOs.Fs.list_dir(root: root, rel_path: "a") { Ok(xs) => Text.join(xs, ","), Fail(e) => fmt_fs_err(e) }
      let esc = match TautOs.Fs.read_text(root: root, rel_path: "../../etc/passwd") { Ok(t) => t, Fail(e) => fmt_fs_err(e) }
      let _ = TautOs.Fs.remove(root: root, rel_path: "a/b")
      let gone = match TautOs.Fs.exists(root: root, rel_path: "a/b/note.txt") { Ok(b) => if b { "true" } else { "false" }, Fail(e) => fmt_fs_err(e) }
      txt ++ "|" ++ hex ++ "|" ++ ls ++ "|" ++ gone ++ "|" ++ esc
    },
  })

-- ===========================================================================
-- §5. TautOs.Process LiveProcess & SimProcess Exports
-- ===========================================================================
fn fmt_proc_res(_ res: Outcome(TautOs.Process.ProcessOutput, TautOs.Process.ProcessError)) -> Text = match res {
  Ok(o) => "OK:" ++ Int.to_text(o.exit_code) ++ ":" ++ (if o.stdout_truncated { "T" } else { "F" }) ++ ":" ++ o.stdout ++ "|" ++ o.stderr,
  Fail(TautOs.Process.ProcessError.SpawnFailed(m)) => "SpawnFailed:" ++ m,
  Fail(TautOs.Process.ProcessError.TimedOut { timeout_ms, stdout, .. }) => "TimedOut:" ++ Int.to_text(timeout_ms) ++ ":" ++ stdout,
  Fail(TautOs.Process.ProcessError.Aborted { stdout, .. }) => "Aborted:" ++ stdout,
  Fail(TautOs.Process.ProcessError.InvalidOption(m)) => "InvalidOption:" ++ m,
}

pub export fn live_proc_echo_no_shell(payload: Text) -> Text uses { Host, Async } =
  with_layer(TautOs.Process.LiveProcess, fn() => match TautOs.Process.arg_text(payload) {
    Fail(e) => fmt_proc_res(Fail(e)),
    Ok(a) => fmt_proc_res(TautOs.Process.run(exe: "/bin/echo", args: [a], opts: TautOs.Process.default_options()).await),
  })

pub export fn live_proc_run_node_script(root_path: Text, max_bytes: Int, timeout_ms: Int, grace_ms: Int) -> Text uses { Host, Async } =
  with_layer(TautOs.Fs.LiveFs, fn() =>
    with_layer(TautOs.Process.LiveProcess, fn() => match TautOs.Fs.open_root(root_path: root_path) {
      Fail(e) => "OPEN:" ++ fmt_fs_err(e),
      Ok(root) => {
        let opts = TautOs.Process.ProcessOptions { timeout_ms: timeout_ms, grace_ms: grace_ms, max_output_bytes: max_bytes, cwd: Core.Option.Option.Some(root) }
        let res = TautOs.Process.run(exe: "node", args: [TautOs.Process.arg(Shell.arg("script.mjs"))], opts: opts).await
        TautOs.Fs.close_root(root: root)
        fmt_proc_res(res)
      },
    }))

pub export fn live_proc_scope_abort(root_path: Text, scope_timeout_ms: Int, grace_ms: Int) -> Text uses { Host, Async } =
  with_layer(TautOs.Fs.LiveFs, fn() =>
    with_layer(TautOs.Process.LiveProcess, fn() => match TautOs.Fs.open_root(root_path: root_path) {
      Fail(e) => "OPEN:" ++ fmt_fs_err(e),
      Ok(root) => {
        let opts = TautOs.Process.ProcessOptions { timeout_ms: 30000, grace_ms: grace_ms, max_output_bytes: 4096, cwd: Core.Option.Option.Some(root) }
        let out = Scope.timeout(scope_timeout_ms, fn() => {
          with_scope(fn(sc) => {
            fmt_proc_res(TautOs.Process.run_in_scope(scope: sc, exe: "node", args: [TautOs.Process.arg(Shell.arg("sleeper.mjs"))], opts: opts).await)
          }).await
        }).await
        TautOs.Fs.close_root(root: root)
        out
      },
    }))

pub export fn sim_proc_roundtrip() -> Text uses { Async } =
  with_layer(TautOs.Process.SimProcess, fn() => {
    let fake_out = TautOs.Process.ProcessOutput { exit_code: 0, stdout: "git-clean", stderr: "", stdout_truncated: false, stderr_truncated: false, signal: "" }
    TautOs.Process.stub_response(exe: "git", args: ["status", "--short"], result: Ok(fake_out))
    let r1 = TautOs.Process.run(exe: "git", args: [TautOs.Process.arg(Shell.arg("status")), TautOs.Process.arg(Shell.arg("--short"))], opts: TautOs.Process.default_options()).await
    let r2 = TautOs.Process.run(exe: "unknown-bin", args: [], opts: TautOs.Process.default_options()).await
    let invs = TautOs.Process.recorded_invocations()
    fmt_proc_res(r1) ++ "||" ++ fmt_proc_res(r2) ++ "||invs=" ++ Int.to_text(Array.len(invs))
  })

-- ===========================================================================
-- §6. TautOs.Kv Exports (MemoryKv Virtual-Clock TTL + CAS, FileKv)
-- ===========================================================================
fn fmt_kv_err(_ e: TautOs.Kv.KvError) -> Text = match e {
  TautOs.Kv.KvError.InvalidKey(m) => "InvalidKey:" ++ m,
  TautOs.Kv.KvError.InvalidTtl(n) => "InvalidTtl:" ++ Int.to_text(n),
  TautOs.Kv.KvError.StorageError(m) => "StorageError:" ++ m,
}

fn fmt_opt_entry(_ o: Outcome(Core.Option.Option(TautOs.Kv.KvEntry), TautOs.Kv.KvError)) -> Text = match o {
  Fail(e) => fmt_kv_err(e),
  Ok(Core.Option.Option.None) => "NONE",
  Ok(Core.Option.Option.Some(e)) => "SOME:" ++ e.value ++ "@v" ++ Int.to_text(e.version),
}

fn fmt_cas(_ o: Outcome(TautOs.Kv.CasResult, TautOs.Kv.KvError)) -> Text = match o {
  Fail(e) => fmt_kv_err(e),
  Ok(TautOs.Kv.CasResult.Swapped { new_version }) => "SWAPPED:" ++ Int.to_text(new_version),
  Ok(TautOs.Kv.CasResult.Conflict { current_version }) => "CONFLICT:" ++ Int.to_text(current_version),
}

-- Runs MemoryKv under a custom controllable virtual clock (no Host, no external timers)
pub cap ManualTime in realm server {
  pub fn now_ms() -> Int
  pub fn advance(delta_ms: Int) -> Unit
}

layer ManualClock provides { Std.Clock.Clock } uses { ManualTime } =
  provide { Std.Clock.Clock: { now: fn() => Core.Time.instant_from_ms(epoch_ms: ManualTime.now_ms()), monotonic: fn() => Core.Time.mono_from_ms(monotonic_ms: ManualTime.now_ms()) } }

layer LiveManualTime provides { ManualTime } = {
  let t = Ref.new(1000)
  provide { ManualTime: { now_ms: fn() => Ref.get(t), advance: fn(delta_ms: Int) => Ref.set(t, Ref.get(t) + delta_ms) } }
}

pub export fn kv_memory_ttl_and_cas() -> Text uses { Write } =
  with_layer(LiveManualTime, fn() =>
    with_layer(ManualClock, fn() =>
      with_layer(TautOs.Kv.MemoryKv, fn() => {
        let _ = TautOs.Kv.set(key: "session", value: "tok1", ttl_ms: Core.Option.Option.Some(500))
        ManualTime.advance(delta_ms: 499)
        let before_exp = fmt_opt_entry(TautOs.Kv.get(key: "session"))
        ManualTime.advance(delta_ms: 1)
        let after_exp = fmt_opt_entry(TautOs.Kv.get(key: "session"))
        let c1 = fmt_cas(TautOs.Kv.cas(key: "lock", expected_version: 0, new_value: "ownerA", ttl_ms: Core.Option.Option.None))
        let c2 = fmt_cas(TautOs.Kv.cas(key: "lock", expected_version: 0, new_value: "ownerB", ttl_ms: Core.Option.Option.None))
        let c3 = fmt_cas(TautOs.Kv.cas(key: "lock", expected_version: 1, new_value: "ownerC", ttl_ms: Core.Option.Option.Some(200)))
        ManualTime.advance(delta_ms: 200)
        let c4 = fmt_cas(TautOs.Kv.cas(key: "lock", expected_version: 2, new_value: "stale", ttl_ms: Core.Option.Option.None))
        let c5 = fmt_cas(TautOs.Kv.cas(key: "lock", expected_version: 0, new_value: "fresh", ttl_ms: Core.Option.Option.None))
        let bad_ttl = match TautOs.Kv.set(key: "x", value: "y", ttl_ms: Core.Option.Option.Some(0)) { Ok(v) => Int.to_text(v), Fail(e) => fmt_kv_err(e) }
        let d1 = match TautOs.Kv.delete(key: "lock") { Ok(b) => if b { "true" } else { "false" }, Fail(e) => fmt_kv_err(e) }
        let d2 = match TautOs.Kv.delete(key: "lock") { Ok(b) => if b { "true" } else { "false" }, Fail(e) => fmt_kv_err(e) }
        before_exp ++ "|" ++ after_exp ++ "|" ++ c1 ++ "|" ++ c2 ++ "|" ++ c3 ++ "|" ++ c4 ++ "|" ++ c5 ++ "|" ++ bad_ttl ++ "|" ++ d1 ++ "|" ++ d2
      })))

pub export fn kv_sim_and_file_layer(root_path: Text) -> Text uses { Host, Write } =
  with_layer(LiveManualTime, fn() =>
    with_layer(ManualClock, fn() => {
      let sim_out = with_layer(TautOs.Kv.SimKv, fn() => {
        let _ = TautOs.Kv.set(key: "sim_k", value: "v1", ttl_ms: Core.Option.Option.Some(50))
        let a = fmt_opt_entry(TautOs.Kv.get(key: "sim_k"))
        ManualTime.advance(delta_ms: 50)
        let b = fmt_opt_entry(TautOs.Kv.get(key: "sim_k"))
        a ++ "/" ++ b
      })
      let file_out = with_layer(TautOs.Fs.LiveFs, fn() => match TautOs.Fs.open_root(root_path: root_path) {
        Fail(e) => "OPEN:" ++ fmt_fs_err(e),
        Ok(root) => {
          let r = TautOs.Kv.file_set(root: root, key: "layer_k", value: "disk_val", ttl_ms: Core.Option.Option.None)
          let _ = r
          let g = fmt_opt_entry(TautOs.Kv.file_get(root: root, key: "layer_k"))
          let d = match TautOs.Kv.file_delete(root: root, key: "layer_k") { Ok(b) => if b { "del=true" } else { "del=false" }, Fail(e) => fmt_kv_err(e) }
          let g2 = fmt_opt_entry(TautOs.Kv.file_get(root: root, key: "layer_k"))
          TautOs.Fs.close_root(root: root)
          g ++ "/" ++ d ++ "/" ++ g2
        },
      })
      sim_out ++ "||" ++ file_out
    }))

pub export fn kv_file_version_limit(root_path: Text, version: Int) -> Text uses { Host, Write } =
  with_layer(LiveManualTime, fn() =>
    with_layer(ManualClock, fn() =>
      with_layer(TautOs.Fs.LiveFs, fn() => match TautOs.Fs.open_root(root_path: root_path) {
        Fail(e) => fmt_fs_err(e),
        Ok(root) => {
          let result = if version < 0 {
            match TautOs.Kv.file_set(root: root, key: "a", value: "last", ttl_ms: Core.Option.Option.None) {
              Ok(v) => Int.to_text(v),
              Fail(e) => fmt_kv_err(e),
            }
          } else {
            fmt_cas(TautOs.Kv.file_cas(root: root, key: "a", expected_version: version, new_value: "changed", ttl_ms: Core.Option.Option.None))
          }
          TautOs.Fs.close_root(root: root)
          result
        },
      })))

pub export fn kv_file_live_roundtrip(root_path: Text) -> Text uses { Host, Write } =
  with_layer(LiveManualTime, fn() =>
    with_layer(ManualClock, fn() =>
      with_layer(TautOs.Fs.LiveFs, fn() => match TautOs.Fs.open_root(root_path: root_path) {
        Fail(e) => "OPEN:" ++ fmt_fs_err(e),
        Ok(root) => {
          let _ = TautOs.Kv.file_set(root: root, key: "../../etc/passwd", value: "jailed-safely", ttl_ms: Core.Option.Option.Some(100))
          let r1 = fmt_opt_entry(TautOs.Kv.file_get(root: root, key: "../../etc/passwd"))
          let c1 = fmt_cas(TautOs.Kv.file_cas(root: root, key: "../../etc/passwd", expected_version: 99, new_value: "bad", ttl_ms: Core.Option.Option.None))
          let c2 = fmt_cas(TautOs.Kv.file_cas(root: root, key: "../../etc/passwd", expected_version: 1, new_value: "updated", ttl_ms: Core.Option.Option.Some(100)))
          let r2 = fmt_opt_entry(TautOs.Kv.file_get(root: root, key: "../../etc/passwd"))
          ManualTime.advance(delta_ms: 100)
          let r3 = fmt_opt_entry(TautOs.Kv.file_get(root: root, key: "../../etc/passwd"))
          TautOs.Fs.close_root(root: root)
          r1 ++ "|" ++ c1 ++ "|" ++ c2 ++ "|" ++ r2 ++ "|" ++ r3
        },
      })))

-- ===========================================================================
-- §7. TautCli Exports
-- ===========================================================================
pub export fn cli_distance(a: Text, b: Text) -> Int
= TautCli.Parse.edit_distance(a: a, b: b)

fn demo_cli_spec() -> TautCli.Spec.CliSpec = {
  let f_verbose = TautCli.Spec.bool_flag(long_name: "verbose", short_name: Core.Option.Option.Some("v"), description: "Enable verbose logging")
  let f_jobs = TautCli.Spec.int_flag(long_name: "jobs", short_name: Core.Option.Option.Some("j"), required: false, default_value: Core.Option.Option.Some(4), value_name: "N", description: "Parallel worker count")
  let f_release = TautCli.Spec.bool_flag(long_name: "release", short_name: Core.Option.Option.Some("r"), description: "Build with release optimizations")
  let f_out = TautCli.Spec.text_flag(long_name: "output", short_name: Core.Option.Option.Some("o"), required: true, default_value: Core.Option.Option.None, value_name: "DIR", description: "Output directory")
  let a_target = TautCli.Spec.arg_def(name: "target", required: true, variadic: false, description: "Build target module")
  let a_extras = TautCli.Spec.arg_def(name: "files", required: false, variadic: true, description: "Extra input files")
  let sub_build = TautCli.Spec.subcommand(name: "build", summary: "Compile a Taut package", flags: [f_release, f_out], args: [a_target, a_extras])
  let sub_test = TautCli.Spec.subcommand(name: "test", summary: "Run test suite", flags: [], args: [])
  TautCli.Spec.cli_spec(name: "taut-demo", version: "1.2.3", summary: "Demo Taut CLI tool", flags: [f_verbose, f_jobs], args: [], subcommands: [sub_build, sub_test])
}

pub export fn cli_parse_summary(argv: Array(Text)) -> Text = {
  let spec = demo_cli_spec()
  let res = TautCli.Parse.parse(spec: spec, argv: argv)
  let exit_code = TautCli.Parse.exit_code_for_parse(res)
  match res {
    Ok(p) => {
      let none_str: Text = "<none>"
      let sub = Core.Option.with_default(p.subcommand, default: none_str)
      let verb = match TautCli.Parse.get_bool(parsed: p, name: "verbose") { Core.Option.Option.Some(b) => if b { "true" } else { "false" }, Core.Option.Option.None => "?" }
      let rel = match TautCli.Parse.get_bool(parsed: p, name: "release") { Core.Option.Option.Some(b) => if b { "true" } else { "false" }, Core.Option.Option.None => "none" }
      let jobs = match TautCli.Parse.get_int(parsed: p, name: "jobs") { Core.Option.Option.Some(n) => Int.to_text(n), Core.Option.Option.None => "?" }
      let out = Core.Option.with_default(TautCli.Parse.get_text(parsed: p, name: "output"), default: none_str)
      let pos = Text.join(p.positionals, ",")
      "OK|exit=" ++ Int.to_text(exit_code) ++ "|sub=" ++ sub ++ "|v=" ++ verb ++ "|r=" ++ rel ++ "|j=" ++ jobs ++ "|o=" ++ out ++ "|pos=" ++ pos
    },
    Fail(err) => {
      let tag = match err {
        TautCli.Spec.CliError.HelpRequested { command, .. } => "Help:" ++ command,
        TautCli.Spec.CliError.VersionRequested { .. } => "Version",
        TautCli.Spec.CliError.UnknownFlag { .. } => "UnknownFlag",
        TautCli.Spec.CliError.UnknownSubcommand { .. } => "UnknownSubcommand",
        TautCli.Spec.CliError.MissingFlagValue { .. } => "MissingFlagValue",
        TautCli.Spec.CliError.InvalidFlagValue { .. } => "InvalidFlagValue",
        TautCli.Spec.CliError.MissingRequiredFlag { .. } => "MissingRequiredFlag",
        TautCli.Spec.CliError.MissingRequiredArg { .. } => "MissingRequiredArg",
        TautCli.Spec.CliError.UnexpectedArg { .. } => "UnexpectedArg",
        TautCli.Spec.CliError.DuplicateFlag { .. } => "DuplicateFlag",
      }
      "FAIL|exit=" ++ Int.to_text(exit_code) ++ "|tag=" ++ tag ++ "|msg=" ++ TautCli.Help.format_error(err)
    },
  }
}

pub export fn cli_help_text() -> Text = TautCli.Help.format_help(demo_cli_spec())
pub export fn cli_runtime_exit_code() -> Int = TautCli.Spec.runtime_error_exit_code()
`,
    });

    const chkConsumer = runTautc(bin, stdDir, ["check", consumerDir]);
    check(chkConsumer.status === 0, `consumer check failed:\n${chkConsumer.stdout}\n${chkConsumer.stderr}`);

    const bldConsumer = runTautc(bin, stdDir, [
      "build",
      "--js",
      "--no-cache",
      consumerDir,
      "--out",
      distDir,
    ]);
    check(bldConsumer.status === 0, `consumer build --js failed:\n${bldConsumer.stdout}\n${bldConsumer.stderr}`);

    // Stage `packages/taut-os/runtime/taut_os.mjs` at `<dist>/taut_os.mjs`
    cpSync(join(PKG_OS, "runtime/taut_os.mjs"), join(distDir, "taut_os.mjs"));

    const harness = (await import(pathToFileURL(join(distDir, "Consumer.Harness.mjs")).href)) as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const osRt = (await import(pathToFileURL(join(distDir, "taut_os.mjs")).href)) as {
      getActiveProcessCount: () => number;
      live_fs_open_root: (p: string) => { err_code: number; root_id: number };
      live_fs_close_root: (id: number) => void;
      live_fs_write_bytes: (id: number, rel: string, data: Uint8Array) => { err_code: number };
      live_fs_read_bytes: (id: number, rel: string) => { err_code: number; bytes: unknown };
      live_process_run: (
        signal: AbortSignal | null,
        exe: string,
        args: string[],
        timeoutMs: number,
        graceMs: number,
        maxOutputBytes: number,
        cwdRootId: number,
        env?: Record<string, string>,
      ) => Promise<{
        err_code: number;
        exit_code: number;
        stdout: string;
        stderr: string;
        signal: string;
        message: string;
      }>;
    };

    const unwrapOk = (res: unknown, label: string): unknown => {
      const o = res as { ok?: boolean; value?: unknown; error?: unknown };
      check(o && o.ok === true, `${label} expected ok:true, got ${JSON.stringify(o)}`);
      return o?.value;
    };

    // =========================================================================
    // §2. `TautOs.Path` & `TautOs.PathText` Compiled Lexical Tests
    // =========================================================================
    {
      check(unwrapOk(harness.path_normalize("a/b/c.txt"), "§2 norm") === "OK:a/b/c.txt", "§2 normal relative path");
      check(unwrapOk(harness.path_normalize("./a//b/./c/"), "§2 collapse") === "OK:a/b/c", "§2 collapse redundant / and .");
      check(unwrapOk(harness.path_normalize("."), "§2 dot") === "OK:.", "§2 dot normalizes to .");
      check(unwrapOk(harness.path_normalize("./."), "§2 dotdot-self") === "OK:.", "§2 ./. normalizes to .");
      check(unwrapOk(harness.path_normalize("..hidden/foo..bar"), "§2 valid dots") === "OK:..hidden/foo..bar", "§2 valid filename dots");
      check(unwrapOk(harness.path_join_safe("a/b", "c/d.txt"), "§2 join") === "OK:a/b/c/d.txt", "§2 join_safe normal");
      check(unwrapOk(harness.path_join_safe(".", "sub/f.tt"), "§2 join dot") === "OK:sub/f.tt", "§2 join_safe from .");

      // Adversarial lexical rejections
      check(unwrapOk(harness.path_normalize(""), "§2 empty") === "ERR:EmptyPath", "§2 empty rejected");
      check(unwrapOk(harness.path_normalize("../../etc/passwd"), "§2 dotdot") === "ERR:TraversalForbidden", "§2 ../../etc/passwd rejected");
      check(unwrapOk(harness.path_normalize("a/b/../c"), "§2 mid-dotdot") === "ERR:TraversalForbidden", "§2 a/b/../c rejected");
      check(unwrapOk(harness.path_normalize(".."), "§2 bare-dotdot") === "ERR:TraversalForbidden", "§2 bare .. rejected");
      check(unwrapOk(harness.path_normalize("/etc/passwd"), "§2 abs") === "ERR:AbsolutePath", "§2 leading / rejected");
      check(unwrapOk(harness.path_normalize("//server/share"), "§2 unc") === "ERR:AbsolutePath", "§2 UNC // rejected");
      check(unwrapOk(harness.path_normalize("a\\b\\c"), "§2 backslash") === "ERR:BackslashForbidden", "§2 backslash rejected");
      check(unwrapOk(harness.path_normalize("C:foo/bar"), "§2 drive") === "ERR:DriveLetterForbidden", "§2 C: drive rejected");
      check(unwrapOk(harness.path_normalize("z:/Windows"), "§2 drive-lower") === "ERR:DriveLetterForbidden", "§2 z:/ drive rejected");
      check(unwrapOk(harness.path_normalize("ok\0.txt"), "§2 nul") === "ERR:NullByteForbidden", "§2 NUL byte rejected");

      check(unwrapOk(harness.path_is_traversing("../etc/passwd"), "§2 trav1") === true, "§2 is_traversing(../etc/passwd)");
      check(unwrapOk(harness.path_is_traversing("/etc/passwd"), "§2 trav2") === true, "§2 is_traversing(/etc/passwd)");
      check(unwrapOk(harness.path_is_traversing("C:foo"), "§2 trav3") === true, "§2 is_traversing(C:foo)");
      check(unwrapOk(harness.path_is_traversing("a\\b"), "§2 trav4") === true, "§2 is_traversing(a\\b)");
      check(unwrapOk(harness.path_is_traversing("a\0b"), "§2 trav5") === true, "§2 is_traversing(NUL)");
      check(unwrapOk(harness.path_is_traversing("safe/path.txt"), "§2 trav-ok") === false, "§2 is_traversing(safe/path.txt) == false");

      check(unwrapOk(harness.path_join_safe("safe", "../escape"), "§2 join esc") === "ERR:TraversalForbidden", "§2 join_safe rejects traversal");
      check(unwrapOk(harness.path_basename("a/b/archive.tar.gz"), "§2 base1") === "archive.tar.gz", "§2 basename normal");
      check(unwrapOk(harness.path_basename("a/b/dir///"), "§2 base2") === "dir", "§2 basename trailing slash");
      check(unwrapOk(harness.path_basename("/"), "§2 base3") === "", "§2 basename /");
      check(unwrapOk(harness.path_basename("."), "§2 base4") === "", "§2 basename .");
      check(unwrapOk(harness.path_extname("a/b/archive.tar.gz"), "§2 ext1") === ".gz", "§2 extname .gz");
      check(unwrapOk(harness.path_extname(".gitignore"), "§2 ext2") === "", "§2 extname dotfile");
      check(unwrapOk(harness.path_extname("dir.v1/README"), "§2 ext3") === "", "§2 extname dir dot only");
      check(unwrapOk(harness.path_extname("trailing."), "§2 ext4") === "", "§2 extname trailing dot");
      console.log(`  [§2] TautOs.Path / PathText lexical safety & normalization (31 checks, ${ENGINE}): OK`);
    }

    // =========================================================================
    // §3. `TautOs.Fs` Live `RootDir` + Adversarial Traversal & Real Symlink Escapes
    // =========================================================================
    {
      const sandboxBase = mkTmp("taut_os_fs_jail_");
      const rootDir = join(sandboxBase, "root");
      const prefixSibling = join(sandboxBase, "root2"); // Tests `/tmp/.../root` vs `/tmp/.../root2` prefix collision!
      const outsideDir = join(sandboxBase, "outside");
      mkdirSync(rootDir, { recursive: true });
      mkdirSync(prefixSibling, { recursive: true });
      mkdirSync(outsideDir, { recursive: true });

      writeFileSync(join(outsideDir, "secret.txt"), "TOP-SECRET-OUTSIDE", "utf8");
      writeFileSync(join(prefixSibling, "sibling_secret.txt"), "SIBLING-PREFIX-SECRET", "utf8");

      // Normal CRUD inside RootDir
      const crudRes = unwrapOk(harness.live_fs_crud(rootDir), "§3 live_fs_crud") as string;
      check(
        crudRes === "hello-taut-os|00017fff|true|bin.dat,deep|false",
        `§3 live_fs_crud mismatch: got '${crudRes}'`,
      );

      // Lexical traversal escapes -> ALL must fail `PathEscape`
      for (const badPath of [
        "../../etc/passwd",
        "../outside/secret.txt",
        "sub/../../outside/secret.txt",
        "/etc/passwd",
        "sub\\..\\secret.txt",
        "C:secret.txt",
        "hello.txt\0.png",
      ]) {
        const rr = unwrapOk(harness.live_fs_try_read(rootDir, badPath), `§3 read ${badPath}`) as string;
        check(rr.startsWith("PathEscape:"), `§3 read('${badPath}') expected PathEscape, got '${rr}'`);
      }

      const wEsc = unwrapOk(harness.live_fs_try_write(rootDir, "../outside/pwn.txt", "pwned"), "§3 write escape") as string;
      check(wEsc.startsWith("PathEscape:"), `§3 write(../outside/pwn.txt) expected PathEscape, got '${wEsc}'`);
      check(!existsSync(join(outsideDir, "pwn.txt")), "§3 ../outside/pwn.txt must NOT be created");

      const rmRoot = unwrapOk(harness.live_fs_try_remove(rootDir, "."), "§3 remove root") as string;
      check(rmRoot.startsWith("PathEscape:"), `§3 remove('.') expected PathEscape, got '${rmRoot}'`);

      // REAL OS SYMLINK ESCAPE ATTACKS
      // (a) File symlink pointing outside RootDir
      symlinkSync(join(outsideDir, "secret.txt"), join(rootDir, "leak_file.txt"));
      // (b) Directory symlink pointing outside RootDir
      symlinkSync(outsideDir, join(rootDir, "leak_dir"));
      // (c) Dangling symlink pointing to non-existent file outside RootDir
      symlinkSync(join(outsideDir, "dangling_pwn.txt"), join(rootDir, "dangling_out.txt"));
      // (d) Prefix-collision sibling symlink (`<base>/root2/sibling_secret.txt`)
      symlinkSync(join(prefixSibling, "sibling_secret.txt"), join(rootDir, "prefix_leak.txt"));
      // (e) Safe internal symlink staying strictly inside RootDir
      writeFileSync(join(rootDir, "sub/deep/internal.txt"), "safe-inside-root", "utf8");
      symlinkSync(join(rootDir, "sub/deep/internal.txt"), join(rootDir, "safe_link.txt"));

      const rSymFile = unwrapOk(harness.live_fs_try_read(rootDir, "leak_file.txt"), "§3 sym file read") as string;
      check(rSymFile.startsWith("PathEscape:"), `§3 symlink file read expected PathEscape, got '${rSymFile}'`);

      const rbSymFile = unwrapOk(harness.live_fs_try_read_bytes(rootDir, "leak_file.txt"), "§3 sym file read_bytes") as string;
      check(rbSymFile.startsWith("PathEscape:"), `§3 symlink file read_bytes expected PathEscape, got '${rbSymFile}'`);

      const wSymFile = unwrapOk(harness.live_fs_try_write(rootDir, "leak_file.txt", "CORRUPTED"), "§3 sym file write") as string;
      check(wSymFile.startsWith("PathEscape:"), `§3 symlink file write expected PathEscape, got '${wSymFile}'`);
      check(
        readFileSync(join(outsideDir, "secret.txt"), "utf8") === "TOP-SECRET-OUTSIDE",
        "§3 outside secret.txt must remain completely unmodified",
      );

      const exSymFile = unwrapOk(harness.live_fs_try_exists(rootDir, "leak_file.txt"), "§3 sym file exists") as string;
      check(exSymFile.startsWith("PathEscape:"), `§3 symlink file exists expected PathEscape, got '${exSymFile}'`);

      const rSymDir = unwrapOk(harness.live_fs_try_read(rootDir, "leak_dir/secret.txt"), "§3 sym dir read") as string;
      check(rSymDir.startsWith("PathEscape:"), `§3 symlink dir read expected PathEscape, got '${rSymDir}'`);

      const wSymDir = unwrapOk(harness.live_fs_try_write(rootDir, "leak_dir/created_outside.txt", "pwn"), "§3 sym dir write") as string;
      check(wSymDir.startsWith("PathEscape:"), `§3 symlink dir write expected PathEscape, got '${wSymDir}'`);
      check(!existsSync(join(outsideDir, "created_outside.txt")), "§3 leak_dir write must NOT create outside file");

      const lsSymDir = unwrapOk(harness.live_fs_try_list(rootDir, "leak_dir"), "§3 sym dir list") as string;
      check(lsSymDir.startsWith("PathEscape:"), `§3 symlink dir list expected PathEscape, got '${lsSymDir}'`);

      const mkSymDir = unwrapOk(harness.live_fs_try_mkdir(rootDir, "leak_dir/pwn_sub"), "§3 sym dir mkdir") as string;
      check(mkSymDir.startsWith("PathEscape:"), `§3 symlink dir mkdir expected PathEscape, got '${mkSymDir}'`);
      check(!existsSync(join(outsideDir, "pwn_sub")), "§3 leak_dir mkdir_p must NOT create outside dir");

      const wDangling = unwrapOk(harness.live_fs_try_write(rootDir, "dangling_out.txt", "pwn"), "§3 dangling write") as string;
      check(wDangling.startsWith("PathEscape:"), `§3 dangling symlink write expected PathEscape, got '${wDangling}'`);
      check(!existsSync(join(outsideDir, "dangling_pwn.txt")), "§3 dangling symlink must NOT create outside file");

      const rPrefix = unwrapOk(harness.live_fs_try_read(rootDir, "prefix_leak.txt"), "§3 prefix collision") as string;
      check(rPrefix.startsWith("PathEscape:"), `§3 prefix-collision root2 symlink expected PathEscape, got '${rPrefix}'`);

      const rSafeSym = unwrapOk(harness.live_fs_try_read(rootDir, "safe_link.txt"), "§3 safe internal symlink") as string;
      check(rSafeSym === "OK:safe-inside-root", `§3 safe internal symlink expected OK:safe-inside-root, got '${rSafeSym}'`);

      // Opus P1-13: remove("link") MUST unlink ONLY the symlink itself, NEVER recursively deleting target dir!
      {
        const keepDir = join(rootDir, "keep_dir");
        mkdirSync(keepDir, { recursive: true });
        writeFileSync(join(keepDir, "precious.txt"), "DO-NOT-DELETE", "utf8");
        symlinkSync(keepDir, join(rootDir, "internal_dir_link"));
        const rmInternalLink = unwrapOk(harness.live_fs_try_remove(rootDir, "internal_dir_link"), "§3 P1-13 remove internal dir symlink") as string;
        check(rmInternalLink === "OK", `§3 P1-13 remove(internal_dir_link) expected OK, got '${rmInternalLink}'`);
        let internalLinkGone = false;
        try { lstatSync(join(rootDir, "internal_dir_link")); } catch { internalLinkGone = true; }
        check(internalLinkGone, "§3 P1-13 internal_dir_link itself must be unlinked");
        check(
          existsSync(join(keepDir, "precious.txt")) && readFileSync(join(keepDir, "precious.txt"), "utf8") === "DO-NOT-DELETE",
          "§3 P1-13 remove(internal_dir_link) MUST NOT delete symlink target directory!",
        );

        writeFileSync(join(outsideDir, "outside_keep.txt"), "OUTSIDE-INTACT", "utf8");
        symlinkSync(outsideDir, join(rootDir, "outside_dir_link"));
        const rmOutsideLink = unwrapOk(harness.live_fs_try_remove(rootDir, "outside_dir_link"), "§3 P1-13 remove outside dir symlink") as string;
        check(rmOutsideLink === "OK", `§3 P1-13 remove(outside_dir_link) expected OK, got '${rmOutsideLink}'`);
        let outsideLinkGone = false;
        try { lstatSync(join(rootDir, "outside_dir_link")); } catch { outsideLinkGone = true; }
        check(outsideLinkGone, "§3 P1-13 outside_dir_link itself must be unlinked");
        check(
          existsSync(join(outsideDir, "outside_keep.txt")) && readFileSync(join(outsideDir, "outside_keep.txt"), "utf8") === "OUTSIDE-INTACT",
          "§3 P1-13 remove(outside_dir_link) MUST NOT delete outside target directory!",
        );

        // Removing a file THROUGH a symlinked ancestor pointing outside root MUST still fail PathEscape!
        const rmThroughEscape = unwrapOk(harness.live_fs_try_remove(rootDir, "leak_dir/secret.txt"), "§3 P1-13 remove through escape ancestor") as string;
        check(rmThroughEscape.startsWith("PathEscape:"), `§3 P1-13 remove(leak_dir/secret.txt) expected PathEscape, got '${rmThroughEscape}'`);
        check(existsSync(join(outsideDir, "secret.txt")), "§3 P1-13 outside secret.txt must remain intact");
      }

      // Uint8Array interop regression: live_fs_read_bytes returns a `Uint8Array` (not legacy `{ data: [...] }`)
      {
        const opened = osRt.live_fs_open_root(rootDir);
        check(opened.err_code === 0 && opened.root_id > 0, `§3 uint8 open_root failed: ${JSON.stringify(opened)}`);
        const wRes = osRt.live_fs_write_bytes(opened.root_id, "u8_interop.bin", new Uint8Array([0, 42, 127, 255]));
        check(wRes.err_code === 0, `§3 uint8 write_bytes failed: ${JSON.stringify(wRes)}`);
        const rRes = osRt.live_fs_read_bytes(opened.root_id, "u8_interop.bin");
        check(rRes.err_code === 0, `§3 uint8 read_bytes failed: ${JSON.stringify(rRes)}`);
        check(
          rRes.bytes instanceof Uint8Array,
          `§3 live_fs_read_bytes MUST return Uint8Array, got ${Object.prototype.toString.call(rRes.bytes)}`,
        );
        check(
          rRes.bytes instanceof Uint8Array &&
            JSON.stringify(Array.from(rRes.bytes)) === JSON.stringify([0, 42, 127, 255]),
          `§3 live_fs_read_bytes payload mismatch`,
        );
        const rMiss = osRt.live_fs_read_bytes(opened.root_id, "does_not_exist.bin");
        check(
          rMiss.err_code !== 0 && rMiss.bytes instanceof Uint8Array && rMiss.bytes.length === 0,
          `§3 missing live_fs_read_bytes MUST return empty Uint8Array`,
        );
        osRt.live_fs_close_root(opened.root_id);
      }

      console.log(`  [§3] TautOs.Fs LiveFs RootDir CRUD + lexical & real symlink-escape rejection + Uint8Array interop (${ENGINE}): OK`);
    }

    // =========================================================================
    // §4. `TautOs.Fs` Pure Deterministic `SimFs` Layer (`uses {}`, Zero `Host`)
    // =========================================================================
    {
      const sim1 = unwrapOk(harness.sim_fs_roundtrip(), "§4 sim_fs_roundtrip 1") as string;
      const sim2 = unwrapOk(harness.sim_fs_roundtrip(), "§4 sim_fs_roundtrip 2") as string;
      check(sim1 === sim2, `§4 SimFs must be 100% deterministic & isolated across invocations: '${sim1}' vs '${sim2}'`);
      check(
        sim1.startsWith("sim-ok|0a141e|b,raw.bin|false|PathEscape:"),
        `§4 SimFs roundtrip mismatch: got '${sim1}'`,
      );
      console.log(`  [§4] TautOs.Fs SimFs pure deterministic in-memory FS (${ENGINE}): OK`);
    }

    // =========================================================================
    // §5. `TautOs.Process` Real Spawn + No-Shell + Output Cap + Timeout/Scope Kill + SimProcess
    // =========================================================================
    {
      // 5a. Zero shell interpolation (`/bin/echo` receives literal metacharacters, NEVER runs a shell!)
      const noShell = unwrapOk(
        await harness.live_proc_echo_no_shell("safe; echo INJECTED $(whoami)"),
        "§5a echo no-shell",
      ) as string;
      check(
        noShell === "OK:0:F:safe; echo INJECTED $(whoami)\n|",
        `§5a shell:false metacharacter literal check failed: got ${JSON.stringify(noShell)}`,
      );

      // 5b. Real node child with bounded stdout capture byte cap (4096 bytes emitted, capped to 32 bytes!)
      const procRoot = mkTmp("taut_os_proc_");
      writeFileSync(
        join(procRoot, "script.mjs"),
        `process.stdout.write("A".repeat(4096));\nprocess.stderr.write("err-note");\n`,
        "utf8",
      );
      const capRes = unwrapOk(
        await harness.live_proc_run_node_script(procRoot, 32, 5000, 100),
        "§5b bounded stdout",
      ) as string;
      check(
        capRes === `OK:0:T:${"A".repeat(32)}|err-note`,
        `§5b bounded output capture mismatch: got ${JSON.stringify(capRes)}`,
      );

      // 5c. Timeout kill (`SIGTERM` -> grace -> `SIGKILL`) on a child that ignores `SIGTERM`!
      const pidFile1 = join(procRoot, "term_ignorer.pid");
      writeFileSync(
        join(procRoot, "script.mjs"),
        `import { writeFileSync } from "node:fs";
process.on("SIGTERM", () => { /* intentionally ignore SIGTERM to test SIGKILL escalation */ });
writeFileSync(${JSON.stringify(pidFile1)}, String(process.pid));
process.stdout.write("started");
setTimeout(() => {}, 30000);
`,
        "utf8",
      );
      const t0 = Date.now();
      const toRes = unwrapOk(
        await harness.live_proc_run_node_script(procRoot, 4096, 350, 100),
        "§5c timeout sigkill",
      ) as string;
      const elapsed1 = Date.now() - t0;
      check(toRes.startsWith("TimedOut:350:"), `§5c expected TimedOut:350:..., got ${JSON.stringify(toRes)}`);
      check(elapsed1 < 4000, `§5c timeout+SIGKILL took too long (${elapsed1} ms)`);
      check(existsSync(pidFile1), "§5c SIGTERM-ignoring child must have started and written PID file");
      if (existsSync(pidFile1)) {
        const pid1 = Number.parseInt(readFileSync(pidFile1, "utf8").trim(), 10);
        check(!isPidAlive(pid1), `§5c child PID ${pid1} must be dead after SIGTERM->grace->SIGKILL`);
      }

      // 5d. `Scope(r)` abort termination (`Scope.timeout` kills child cleanly via `run_in_scope`!)
      const pidFile2 = join(procRoot, "scope_sleeper.pid");
      writeFileSync(
        join(procRoot, "sleeper.mjs"),
        `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidFile2)}, String(process.pid));
setTimeout(() => {}, 30000);
`,
        "utf8",
      );
      const t1 = Date.now();
      let scopeAborted = false;
      try {
        const abortRaw = (await harness.live_proc_scope_abort(procRoot, 350, 100)) as {
          ok?: boolean;
          error?: unknown;
        };
        scopeAborted = Boolean(abortRaw && abortRaw.ok === false);
      } catch (e: unknown) {
        const errObj = e as { _tautTimeout?: number; _tautInterrupt?: number; name?: string };
        scopeAborted = Boolean(
          errObj && (errObj._tautTimeout === 1 || errObj._tautInterrupt === 1 || errObj.name === "TautTimeoutError"),
        );
      }
      const elapsed2 = Date.now() - t1;
      check(scopeAborted, "§5d Scope.timeout expected TautTimeoutError/Interrupt abort");
      check(elapsed2 < 4000, `§5d Scope.timeout abort took too long (${elapsed2} ms)`);
      check(existsSync(pidFile2), "§5d Scope-bound child must have started and written PID file");
      if (existsSync(pidFile2)) {
        const pid2 = Number.parseInt(readFileSync(pidFile2, "utf8").trim(), 10);
        check(!isPidAlive(pid2), `§5d Scope-aborted child PID ${pid2} must be dead (0 orphan processes)`);
      }
      check(
        osRt.getActiveProcessCount() === 0,
        `§5d active child process count must be 0, got ${osRt.getActiveProcessCount()}`,
      );

      // 5e. Opus P1-12: Process group kill (`detached: true` + `-child.pid`) settles quickly & kills backgrounded grandchildren!
      if (process.platform !== "win32") {
        const pgT0 = Date.now();
        const pgRes = await osRt.live_process_run(
          null,
          "/bin/sh",
          ["-c", "sleep 6 & p1=$!; sleep 6 & p2=$!; echo $p1,$p2; wait"],
          200,
          50,
          4096,
          0,
        );
        const pgElapsed = Date.now() - pgT0;
        check(pgRes.err_code === 2, `§5e P1-12 expected TimedOut (err_code=2), got ${JSON.stringify(pgRes)}`);
        check(pgElapsed < 2000, `§5e P1-12 sh -c 'sleep 6 & sleep 6' must settle promptly (<2s), took ${pgElapsed}ms`);
        const pidMatch = pgRes.stdout.trim().match(/^(\d+),(\d+)$/);
        check(Boolean(pidMatch), `§5e P1-12 expected grandchild PIDs in stdout, got ${JSON.stringify(pgRes.stdout)}`);
        if (pidMatch) {
          const gp1 = Number.parseInt(pidMatch[1], 10);
          const gp2 = Number.parseInt(pidMatch[2], 10);
          check(!isPidAlive(gp1) && !isPidAlive(gp2), `§5e P1-12 grandchildren (${gp1}, ${gp2}) MUST be dead after process-group kill`);
        }
        check(osRt.getActiveProcessCount() === 0, `§5e P1-12 active children must be 0, got ${osRt.getActiveProcessCount()}`);
      }

      // 5f. Opus P2: Default child env uses minimal allowlist (NEVER leaks ambient process.env secrets!)
      {
        const prevCanary = process.env.TAUT_OS_SECRET_CANARY;
        process.env.TAUT_OS_SECRET_CANARY = "SUPER-SECRET-CANARY-VALUE";
        try {
          const envScript =
            "process.stdout.write(JSON.stringify({ canary: process.env.TAUT_OS_SECRET_CANARY ?? null, hasPath: typeof process.env.PATH === 'string', custom: process.env.EXPLICIT_OK ?? null }))";
          const defEnvRes = await osRt.live_process_run(null, "node", ["-e", envScript], 5000, 100, 4096, 0);
          check(defEnvRes.err_code === 0 && defEnvRes.exit_code === 0, `§5f P2 default env child failed: ${JSON.stringify(defEnvRes)}`);
          const defParsed = JSON.parse(defEnvRes.stdout) as { canary: string | null; hasPath: boolean; custom: string | null };
          check(
            defParsed.canary === null && defParsed.hasPath === true && defParsed.custom === null,
            `§5f P2 default child env MUST NOT leak ambient secret canary, got ${JSON.stringify(defParsed)}`,
          );

          const expEnvRes = await osRt.live_process_run(null, "node", ["-e", envScript], 5000, 100, 4096, 0, {
            PATH: process.env.PATH ?? "",
            EXPLICIT_OK: "yes",
          });
          check(expEnvRes.err_code === 0 && expEnvRes.exit_code === 0, `§5f P2 explicit env child failed: ${JSON.stringify(expEnvRes)}`);
          const expParsed = JSON.parse(expEnvRes.stdout) as { canary: string | null; hasPath: boolean; custom: string | null };
          check(
            expParsed.canary === null && expParsed.custom === "yes",
            `§5f P2 explicit child env mismatch: ${JSON.stringify(expParsed)}`,
          );
        } finally {
          if (prevCanary === undefined) delete process.env.TAUT_OS_SECRET_CANARY;
          else process.env.TAUT_OS_SECRET_CANARY = prevCanary;
        }
      }

      // 5g. Deterministic `SimProcess` (`uses {}`, Zero `Host`)
      const simProc = unwrapOk(await harness.sim_proc_roundtrip(), "§5g SimProcess") as string;
      check(
        simProc === "OK:0:F:git-clean|||SpawnFailed:SimProcess: no stubbed response for 'unknown-bin'||invs=2",
        `§5g SimProcess mismatch: got ${JSON.stringify(simProc)}`,
      );
      console.log(`  [§5] TautOs.Process LiveProcess (no-shell, cap, SIGKILL timeout, pgrp kill, safe env, Scope abort) & SimProcess (${ENGINE}): OK`);
    }

    // =========================================================================
    // §6. `TautOs.Kv` (`MemoryKv` Virtual-Clock TTL + CAS & `RootDir`-Jailed `FileKv`)
    // =========================================================================
    {
      const memRes = unwrapOk(harness.kv_memory_ttl_and_cas(), "§6 MemoryKv TTL+CAS") as string;
      check(
        memRes === "SOME:tok1@v1|NONE|SWAPPED:1|CONFLICT:1|SWAPPED:2|CONFLICT:0|SWAPPED:1|InvalidTtl:0|true|false",
        `§6 MemoryKv TTL/CAS mismatch: got '${memRes}'`,
      );

      const kvRoot = mkTmp("taut_os_filekv_");
      const record = join(kvRoot, "kv_000061.tautkv");
      const max = Number.MAX_SAFE_INTEGER;
      writeFileSync(record, [max - 1, "none", "penultimate"].join("\n"));
      const writeVersion = (expected: number) =>
        unwrapOk(harness.kv_file_version_limit(kvRoot, expected), "§6 FileKv version limit");
      check(writeVersion(-1) === String(max), "FileKv must allow the last representable version");
      check(writeVersion(max - 1) === `CONFLICT:${max}`, "A stale CAS must still report a conflict");
      for (const expected of [-1, max]) {
        check(writeVersion(expected) === "StorageError:version exhausted", "FileKv must reject version overflow");
        check(readFileSync(record, "utf8") === [max, "none", "last"].join("\n"), "Rejected write changed the record");
      }
      const fileRes = unwrapOk(harness.kv_file_live_roundtrip(kvRoot), "§6 FileKv") as string;
      check(
        fileRes === "SOME:jailed-safely@v1|CONFLICT:1|SWAPPED:2|SOME:updated@v2|NONE",
        `§6 FileKv jailed roundtrip mismatch: got '${fileRes}'`,
      );
      const simFileRes = unwrapOk(harness.kv_sim_and_file_layer(kvRoot), "§6 SimKv + FileKv delete") as string;
      check(
        simFileRes === "SOME:v1@v1/NONE||SOME:disk_val@v1/del=true/NONE",
        `§6 SimKv + FileKv delete mismatch: got '${simFileRes}'`,
      );
      console.log(`  [§6] TautOs.Kv MemoryKv (virtual-clock TTL + CAS) & FileKv (RootDir-jailed) (${ENGINE}): OK`);
    }

    // =========================================================================
    // §7. `TautCli` Parsing, Deterministic `--help`, Exit Codes & Typo Suggestions
    // =========================================================================
    {
      // Happy path: global + subcommand flags, short flags, positional + variadic args, `--` separator
      const p1 = unwrapOk(
        harness.cli_parse_summary(["-v", "build", "--release", "-o", "dist", "--jobs=8", "App.Main", "--", "--not-a-flag"]),
        "§7 happy parse",
      ) as string;
      check(
        p1 === "OK|exit=0|sub=build|v=true|r=true|j=8|o=dist|pos=App.Main,--not-a-flag",
        `§7 happy parse mismatch: got '${p1}'`,
      );

      // Defaults + `--no-verbose` + combined short boolean cluster `-vr`
      const p2 = unwrapOk(
        harness.cli_parse_summary(["build", "-vr", "--output=out_dir", "Core.Mod"]),
        "§7 short cluster + defaults",
      ) as string;
      check(
        p2 === "OK|exit=0|sub=build|v=true|r=true|j=4|o=out_dir|pos=Core.Mod",
        `§7 short cluster/defaults mismatch: got '${p2}'`,
      );

      const p3 = unwrapOk(
        harness.cli_parse_summary(["--no-verbose", "test"]),
        "§7 --no-verbose",
      ) as string;
      check(
        p3 === "OK|exit=0|sub=test|v=false|r=none|j=4|o=<none>|pos=",
        `§7 --no-verbose mismatch: got '${p3}'`,
      );

      // Deterministic auto-generated `--help` (top-level & subcommand) + `--version` -> exit code `0`
      const h1 = unwrapOk(harness.cli_help_text(), "§7 help 1") as string;
      const h2 = unwrapOk(harness.cli_help_text(), "§7 help 2") as string;
      check(h1 === h2, "§7 format_help must be strictly deterministic");
      check(
        h1.includes("taut-demo 1.2.3") &&
          h1.includes("Usage:") &&
          h1.includes("Commands:") &&
          h1.includes("build") &&
          h1.includes("--verbose") &&
          h1.includes("--help") &&
          h1.includes("--version"),
        `§7 help text missing expected sections:\n${h1}`,
      );

      const helpFlag = unwrapOk(harness.cli_parse_summary(["--help"]), "§7 --help") as string;
      check(helpFlag.startsWith("FAIL|exit=0|tag=Help:taut-demo|msg=taut-demo 1.2.3"), `§7 --help mismatch: ${helpFlag}`);

      const subHelp = unwrapOk(harness.cli_parse_summary(["build", "--help"]), "§7 build --help") as string;
      check(
        subHelp.startsWith("FAIL|exit=0|tag=Help:build|msg=taut-demo build") &&
          subHelp.includes("--output") &&
          subHelp.includes("<target>"),
        `§7 build --help mismatch: ${subHelp}`,
      );

      const verFlag = unwrapOk(harness.cli_parse_summary(["--version"]), "§7 --version") as string;
      check(verFlag === "FAIL|exit=0|tag=Version|msg=taut-demo 1.2.3", `§7 --version mismatch: ${verFlag}`);

      // Generate the edit graph independently. A breadth-first search
      // measures the minimum number of edits, counting Unicode scalars.
      const alphabet = ["a", "😀"];
      const words = [""];
      for (let i = 0; i < words.length; i++) {
        if ([...words[i]].length < 3) for (const ch of alphabet) words.push(words[i] + ch);
      }
      for (const word of words) {
        const distance = new Map([[word, 0]]);
        for (const [s, d] of distance) {
          const chars = [...s];
          const add = (t: string) => { if (!distance.has(t)) distance.set(t, d + 1) };
          for (let i = 0; i <= chars.length; i++) {
            const left = chars.slice(0, i).join("");
            const right = chars.slice(i + 1).join("");
            if (i < chars.length) add(left + right);
            for (const ch of alphabet) {
              if (i < chars.length) add(left + ch + right);
              if (chars.length < 3) add(left + ch + chars.slice(i).join(""));
            }
          }
        }
        for (const target of words) {
          const d = unwrapOk(harness.cli_distance(word, target), "§7 distance");
          check(d === distance.get(target), `§7 scalar edit distance ${word} → ${target} returned ${d}`);
        }
      }

      // Unknown-flag rejection + Levenshtein typo suggestions -> exit code `2`
      const typoFlag = unwrapOk(harness.cli_parse_summary(["--verbos", "test"]), "§7 flag typo") as string;
      check(
        typoFlag === "FAIL|exit=2|tag=UnknownFlag|msg=error: unknown flag '--verbos'. Did you mean '--verbose'?",
        `§7 flag typo suggestion mismatch: '${typoFlag}'`,
      );

      const typoSubFlag = unwrapOk(harness.cli_parse_summary(["build", "--outptu", "dist", "App"]), "§7 sub flag typo") as string;
      check(
        typoSubFlag === "FAIL|exit=2|tag=UnknownFlag|msg=error: unknown flag '--outptu'. Did you mean '--output'?",
        `§7 subcommand flag typo suggestion mismatch: '${typoSubFlag}'`,
      );

      const farFlag = unwrapOk(harness.cli_parse_summary(["--zzzzzzzz", "test"]), "§7 far unknown flag") as string;
      check(
        farFlag === "FAIL|exit=2|tag=UnknownFlag|msg=error: unknown flag '--zzzzzzzz'",
        `§7 far unknown flag should have no suggestion: '${farFlag}'`,
      );

      const typoSub = unwrapOk(harness.cli_parse_summary(["buld"]), "§7 subcommand typo") as string;
      check(
        typoSub === "FAIL|exit=2|tag=UnknownSubcommand|msg=error: unknown command 'buld'. Did you mean 'build'?",
        `§7 subcommand typo suggestion mismatch: '${typoSub}'`,
      );

      // Missing required flag, missing flag value, invalid int value, missing required arg, unexpected arg, duplicate flag -> ALL exit code `2`
      const missReqFlag = unwrapOk(harness.cli_parse_summary(["build", "App"]), "§7 missing req flag") as string;
      check(missReqFlag.startsWith("FAIL|exit=2|tag=MissingRequiredFlag|"), `§7 missing req flag: '${missReqFlag}'`);

      const missVal = unwrapOk(harness.cli_parse_summary(["build", "--output"]), "§7 missing flag value") as string;
      check(missVal.startsWith("FAIL|exit=2|tag=MissingFlagValue|"), `§7 missing flag value: '${missVal}'`);

      const badInt = unwrapOk(harness.cli_parse_summary(["--jobs", "notanint", "test"]), "§7 invalid int") as string;
      check(badInt.startsWith("FAIL|exit=2|tag=InvalidFlagValue|"), `§7 invalid int: '${badInt}'`);

      const missArg = unwrapOk(harness.cli_parse_summary(["build", "-o", "dist"]), "§7 missing req arg") as string;
      check(missArg.startsWith("FAIL|exit=2|tag=MissingRequiredArg|"), `§7 missing req arg: '${missArg}'`);

      const extraArg = unwrapOk(harness.cli_parse_summary(["test", "extra"]), "§7 unexpected arg") as string;
      check(extraArg.startsWith("FAIL|exit=2|tag=UnexpectedArg|"), `§7 unexpected arg: '${extraArg}'`);

      const dupFlag = unwrapOk(harness.cli_parse_summary(["--verbose", "-v", "test"]), "§7 duplicate flag") as string;
      check(dupFlag.startsWith("FAIL|exit=2|tag=DuplicateFlag|"), `§7 duplicate flag: '${dupFlag}'`);

      // Runtime error structured exit code (`1`)
      check(unwrapOk(harness.cli_runtime_exit_code(), "§7 runtime exit code") === 1, "§7 runtime exit code must be 1");

      console.log(`  [§7] TautCli declarative spec, parser, --help, exit codes & typo suggestions (${ENGINE}): OK`);
    }

    // =========================================================================
    // §8. Process Hygiene (`zombieZ3 == 0`)
    // =========================================================================
    const z3After = countLiveZ3();
    check(z3After <= z3Before, `§8 zombie Z3 processes detected: before=${z3Before}, after=${z3After}`);
    console.log(`  [§8] Process hygiene: zombieZ3=${Math.max(0, z3After - z3Before)}, activeChildren=0 (${ENGINE}): OK`);
  } finally {
    for (const d of temps) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\nSummary (${ENGINE}): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
