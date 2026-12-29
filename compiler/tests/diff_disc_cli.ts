/**
 * P0a + P0b — Toolchain Distribution Resolution, Honest CLI Errors,
 * Declarative CMD_TABLE, Derived `spec --json`, and `tautc doctor`
 * (`compiler/tests/diff_disc_cli.ts`)
 *
 * Dual-engine safe on BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_disc_cli.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_disc_cli.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");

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
    for (const rel of ["../tautc", "../.blood/out/taut_driver.main", "../.blood/bin/tautc"]) {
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

function cleanEnv(extra?: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.TAUT_STD_DIR;
  delete env.TAUT_HOME;
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }
  return env;
}

function runCmd(
  bin: string,
  args: string[],
  opts?: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string },
) {
  const r = spawnSync(bin, args, {
    cwd: opts?.cwd,
    env: opts?.env ?? cleanEnv(),
    input: opts?.input,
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

function countZombieZ3(): number {
  const r = spawnSync("ps", ["-eo", "pid,ppid,comm"], { encoding: "utf8" });
  if (r.status !== 0) return 0;
  let count = 0;
  for (const line of (r.stdout ?? "").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length >= 3 && parts[2].toLowerCase().includes("z3") && parts[1] === "1") {
      count++;
    }
  }
  return count;
}

function main() {
  const bin = parseBin();
  const realBin = realpathSync(bin);
  const engine = engineName();
  const scratch = mkdtempSync(join(tmpdir(), "taut-disc-cli-"));

  try {
    const outsideCwd = join(scratch, "outside-cwd");
    mkdirSync(outsideCwd, { recursive: true });

    // Shared sample project importing Std.Clock
    const stdProj = join(scratch, "std-proj");
    writeProjFile(
      stdProj,
      "taut.toml",
      `[package]\nname = "std-proj"\nversion = "0.1.0"\n`,
    );
    writeProjFile(
      stdProj,
      "src/App/Main.tt",
      `module App.Main
level L1
realm server
import Std.Clock

pub fn read_now() -> Text uses { Std.Clock.Clock } = {
  Std.Clock.now_iso_utc()
}
`,
    );

    // Pure project (no Std.* imports)
    const pureProj = join(scratch, "pure-proj");
    writeProjFile(
      pureProj,
      "taut.toml",
      `[package]\nname = "pure-proj"\nversion = "0.1.0"\n`,
    );
    writeProjFile(
      pureProj,
      "src/App/Pure.tt",
      `module App.Pure
level L3
realm shared

pub fn add(a: Int, b: Int) -> Int = {
  a + b
}
`,
    );

    // OpenAPI sample project
    const apiProj = join(scratch, "api-proj");
    writeProjFile(
      apiProj,
      "taut.toml",
      `[package]\nname = "api-proj"\nversion = "0.1.0"\n`,
    );
    writeProjFile(
      apiProj,
      "src/Api/Users.tt",
      `module Api.Users
level L1
realm shared

pub struct User {
  id: Int,
  name: Text,
}

pub remote fn get_user(id: Int) -> User
  http GET "/api/users/{id}"
  auth public
`,
    );

    // =========================================================================
    // §1. Symlink-safe SDK path resolution & TAUT_HOME / share/taut discovery
    // =========================================================================
    {
      // 1a. Installed prefix layout: <prefix>/bin/tautc + <prefix>/std + <prefix>/share/taut/{catalog,packages,skill,templates}
      const sdkPrefix = join(scratch, "installed-sdk");
      mkdirSync(join(sdkPrefix, "bin"), { recursive: true });
      mkdirSync(join(sdkPrefix, "share/taut/catalog"), { recursive: true });
      mkdirSync(join(sdkPrefix, "share/taut/packages"), { recursive: true });
      mkdirSync(join(sdkPrefix, "share/taut/skill"), { recursive: true });
      mkdirSync(join(sdkPrefix, "share/taut/templates"), { recursive: true });
      const copiedBin = join(sdkPrefix, "bin/tautc");
      copyFileSync(realBin, copiedBin);
      chmodSync(copiedBin, 0o755);
      cpSync(STD_DIR, join(sdkPrefix, "std"), { recursive: true });
      writeFileSync(join(sdkPrefix, "share/taut/catalog/manifest.json"), `{"format_version":1,"files":[]}\n`);
      writeFileSync(join(sdkPrefix, "share/taut/skill/SKILL.md"), `# Taut Skill\n`);

      // Chained relative symlink outside prefix: symlink-bin-2/tautc -> ../symlink-bin-1/tautc -> <sdkPrefix>/bin/tautc
      const linkDir1 = join(scratch, "symlink-bin-1");
      const linkDir2 = join(scratch, "symlink-bin-2");
      mkdirSync(linkDir1, { recursive: true });
      mkdirSync(linkDir2, { recursive: true });
      const sym1 = join(linkDir1, "tautc");
      const sym2 = join(linkDir2, "tautc");
      symlinkSync(copiedBin, sym1);
      symlinkSync("../symlink-bin-1/tautc", sym2);

      const realSdk = realpathSync(sdkPrefix);
      const docSdk = runCmd(sym2, ["doctor", "--json"], { cwd: outsideCwd });
      check(docSdk.status === 0, `§1a chained symlink doctor --json failed (rc=${docSdk.status}): ${docSdk.stderr}\n${docSdk.stdout}`);
      const sdkJ = JSON.parse(docSdk.stdout.trim());
      check(sdkJ.ok === true, `§1a chained symlink doctor ok=true`);
      check(sdkJ.executable.realpath === join(realSdk, "bin/tautc"), `§1a SDK realpath mismatch: ${sdkJ.executable.realpath}`);
      check(sdkJ.std.status === "ok" && sdkJ.std.found === true && sdkJ.std.pinned === true, `§1a SDK resolved pinned std: ${JSON.stringify(sdkJ.std)}`);
      check(sdkJ.std.path === join(realSdk, "std"), `§1a SDK std.path mismatch: ${sdkJ.std.path}`);
      check(sdkJ.share.dir === join(realSdk, "share/taut"), `§1a SDK share.dir mismatch: ${sdkJ.share.dir}`);
      check(sdkJ.share.catalog.available === true && sdkJ.share.catalog.has_manifest === true, `§1a SDK catalog available`);
      check(sdkJ.share.packages.available === true && sdkJ.share.packages.path === join(realSdk, "share/taut/packages"), `§1a SDK packages available`);
      check(sdkJ.share.skill.available === true && sdkJ.share.skill.has_skill_md === true, `§1a SDK skill available`);
      check(sdkJ.share.templates.available === true, `§1a SDK templates available`);
      check(
        sdkJ.tools &&
          typeof sdkJ.tools.z3?.available === "boolean" &&
          typeof sdkJ.tools.node?.available === "boolean" &&
          typeof sdkJ.tools.bun?.available === "boolean",
        `§1a doctor reports z3/node/bun availability`,
      );

      // Check Std.Clock project from outside CWD via chained symlinked binary (NO --std-dir, NO TAUT_STD_DIR!)
      const chkSym = runCmd(sym2, ["check", "--json", stdProj], { cwd: outsideCwd });
      check(chkSym.status === 0, `§1b chained symlink check on Std.Clock project outside repo failed (rc=${chkSym.status}): ${chkSym.stderr}\n${chkSym.stdout}`);

      // spec --json reports catalog.available=true when share/taut/catalog/manifest.json exists
      const specSdk = runCmd(sym2, ["spec", "--json"], { cwd: outsideCwd });
      check(specSdk.status === 0, `§1b SDK spec --json failed`);
      const specSdkJ = JSON.parse(specSdk.stdout.trim());
      check(
        specSdkJ.catalog?.schema === 1 &&
          specSdkJ.catalog?.available === true &&
          specSdkJ.catalog?.command === "tautc docs --json",
        `§1b spec catalog descriptor mismatch: ${JSON.stringify(specSdkJ.catalog)}`,
      );

      // 1c. TAUT_HOME override
      const customHome = join(scratch, "custom-taut-home");
      mkdirSync(join(customHome, "share/taut/catalog"), { recursive: true });
      mkdirSync(join(customHome, "share/taut/skill"), { recursive: true });
      writeFileSync(join(customHome, "share/taut/catalog/manifest.json"), `{"format_version":1,"files":[]}\n`);
      writeFileSync(join(customHome, "share/taut/skill/SKILL.md"), `# Custom Skill\n`);
      const docHome = runCmd(sym2, ["doctor", "--json"], {
        cwd: outsideCwd,
        env: cleanEnv({ TAUT_HOME: customHome }),
      });
      check(docHome.status === 0, `§1c TAUT_HOME doctor failed`);
      const homeJ = JSON.parse(docHome.stdout.trim());
      check(homeJ.env.TAUT_HOME === customHome, `§1c env.TAUT_HOME echoed`);
      check(homeJ.share.dir === join(customHome, "share/taut"), `§1c TAUT_HOME overrides share.dir: ${homeJ.share.dir}`);

      // 1d. If invoked binary lives inside repo checkout, symlink directly to it also resolves repo std/ & packages/
      if (realBin.startsWith(realpathSync(REPO_ROOT))) {
        const repoSym = join(scratch, "repo-tautc-link");
        symlinkSync(bin, repoSym);
        const docRepo = runCmd(repoSym, ["doctor", "--json"], { cwd: outsideCwd });
        check(docRepo.status === 0, `§1d repo-symlink doctor failed: ${docRepo.stderr}\n${docRepo.stdout}`);
        const rj = JSON.parse(docRepo.stdout.trim());
        check(rj.std.status === "ok" && rj.std.pinned === true, `§1d repo-symlink found pinned std`);
        check(rj.share.packages.available === true, `§1d repo-symlink found dev checkout packages/`);
      }
    }

    // =========================================================================
    // §2. StdlibNotFound (NOT ModuleNotFound) & StdlibIntegrityError -> doctor
    // =========================================================================
    {
      const isoDir = join(scratch, "isolated-bin");
      mkdirSync(isoDir, { recursive: true });
      const isoBin = join(isoDir, "tautc");
      copyFileSync(realBin, isoBin);
      chmodSync(isoBin, 0o755);

      // Pure project still works without stdlib
      const pureChk = runCmd(isoBin, ["check", "--json", pureProj], { cwd: outsideCwd });
      check(pureChk.status === 0, `§2a pure project check without stdlib failed: ${pureChk.stderr}\n${pureChk.stdout}`);

      // Std.Clock project MUST fail with StdlibNotFound (NOT ModuleNotFound!)
      const missChk = runCmd(isoBin, ["check", stdProj], { cwd: outsideCwd });
      check(missChk.status !== 0, `§2b check without std must exit nonzero`);
      check(missChk.stderr.includes("StdlibNotFound"), `§2b check stderr must include StdlibNotFound: ${missChk.stderr}`);
      check(!missChk.stderr.includes("ModuleNotFound"), `§2b check stderr must NOT report generic ModuleNotFound`);
      check(missChk.stderr.includes("TAUT_STD_DIR") && missChk.stderr.includes("TAUT_HOME"), `§2b check stderr must mention TAUT_STD_DIR and TAUT_HOME`);
      check(missChk.stderr.includes("tautc doctor"), `§2b check stderr must mention tautc doctor`);

      const missChkJson = runCmd(isoBin, ["check", "--json", stdProj], { cwd: outsideCwd });
      check(missChkJson.status !== 0, `§2c check --json without std must exit nonzero`);
      const mcj = JSON.parse(missChkJson.stdout.trim());
      check(mcj.ok === false && mcj.error === "StdlibNotFound", `§2c check --json error=StdlibNotFound: ${missChkJson.stdout}`);
      check(Array.isArray(mcj.searched_paths) && mcj.searched_paths.length >= 2, `§2c check --json includes searched_paths`);
      check(mcj.diagnostics?.[0]?.code === "StdlibNotFound", `§2c diagnostic code is StdlibNotFound`);

      // Also verify test, build --js, and verify emit StdlibNotFound
      const missTest = runCmd(isoBin, ["test", stdProj], { cwd: outsideCwd });
      check(missTest.status !== 0 && missTest.stderr.includes("StdlibNotFound"), `§2d test without std emits StdlibNotFound: ${missTest.stderr}`);
      const missBuild = runCmd(isoBin, ["build", "--js", stdProj, "--out", join(scratch, "out-miss")], { cwd: outsideCwd });
      check(missBuild.status !== 0 && missBuild.stderr.includes("StdlibNotFound"), `§2e build without std emits StdlibNotFound: ${missBuild.stderr}`);
      const missVerify = runCmd(isoBin, ["verify", stdProj], { cwd: outsideCwd });
      check(missVerify.status !== 0 && missVerify.stderr.includes("StdlibNotFound"), `§2f verify without std emits StdlibNotFound: ${missVerify.stderr}`);

      // doctor on isolated binary reports not_found and exits 1
      const isoDoc = runCmd(isoBin, ["doctor", "--json"], { cwd: outsideCwd });
      check(isoDoc.status === 1, `§2g isolated doctor exits 1`);
      const idj = JSON.parse(isoDoc.stdout.trim());
      check(idj.ok === false && idj.std.status === "not_found", `§2g isolated doctor std.status=not_found`);

      // Tampered stdlib sidecar -> StdlibIntegrityError points to `tautc doctor`, NEVER `--allow-unpinned-std`
      const badStd = join(scratch, "tampered-std");
      cpSync(STD_DIR, badStd, { recursive: true });
      const textTt = join(badStd, "Core/Text.tt");
      writeFileSync(textTt, readFileSync(textTt, "utf8") + "\n// tampered\n", "utf8");

      const tampChk = runCmd(bin, ["--std-dir", badStd, "check", "--json", stdProj], { cwd: outsideCwd });
      check(tampChk.status !== 0, `§2h tampered std check must fail`);
      const tampCombined = `${tampChk.stdout}\n${tampChk.stderr}`;
      check(tampCombined.includes("StdlibIntegrityError"), `§2h tampered std reports StdlibIntegrityError`);
      check(tampCombined.includes("tautc doctor"), `§2h StdlibIntegrityError must point to tautc doctor: ${tampCombined}`);
      check(!tampCombined.includes("--allow-unpinned-std"), `§2h StdlibIntegrityError must NEVER recommend --allow-unpinned-std: ${tampCombined}`);

      const tampDoc = runCmd(bin, ["--std-dir", badStd, "doctor"], { cwd: outsideCwd });
      check(tampDoc.status === 1, `§2i doctor on tampered std exits 1`);
      check(tampDoc.stdout.includes("StdlibIntegrityError") && !tampDoc.stdout.includes("--allow-unpinned-std"), `§2i doctor human output clean`);
    }

    // =========================================================================
    // §3. Declarative CMD_TABLE, Compact Global Help & Per-Command --help
    // =========================================================================
    {
      const gHelp = runCmd(bin, ["--help"], { cwd: outsideCwd });
      check(gHelp.status === 0, `§3a tautc --help exits 0`);
      check(gHelp.stdout.length < 1800, `§3a global help compact (${gHelp.stdout.length} B < 1800 B)`);
      check(!gHelp.stdout.includes("__diff-"), `§3a global help hides __diff-*`);
      check(!gHelp.stdout.includes("--allow-unpinned-std"), `§3a global help does not advertise --allow-unpinned-std`);
      check(
        gHelp.stdout.trimEnd().endsWith(`New to Taut? Run tautc docs (capability map) or tautc docs "<task>" (search).`),
        `§3a global help footer mismatch:\n${gHelp.stdout}`,
      );

      const gAll = runCmd(bin, ["--help", "--all"], { cwd: outsideCwd });
      check(gAll.status === 0 && gAll.stdout.includes("openapi") && gAll.stdout.includes("mutate-spec") && !gAll.stdout.includes("__diff-"), `§3b --help --all shows secondary verbs and hides __diff-*`);

      const gInt = runCmd(bin, ["--help", "--internal"], { cwd: outsideCwd });
      check(gInt.status === 0 && gInt.stdout.includes("__diff-parse") && gInt.stdout.includes("__openapi"), `§3c --help --internal shows internal verbs`);

      const gJson = runCmd(bin, ["--help", "--all", "--json"], { cwd: outsideCwd });
      check(gJson.status === 0, `§3d --help --all --json exits 0`);
      const gj = JSON.parse(gJson.stdout.trim());
      check(Array.isArray(gj.commands) && gj.commands.some((c: { name: string }) => c.name === "doctor"), `§3d global help json contains commands`);

      // Test EVERY public + secondary command with `--help`, `-h`, `--help --json` from empty CWD
      const publicCmds = [
        "init",
        "check",
        "verify",
        "test",
        "build",
        "run",
        "fmt",
        "audit",
        "query",
        "docs",
        "doctor",
        "add",
        "lock",
        "spec",
        "openapi",
        "mutate-spec",
        "import-jsx",
        "cache",
        "lsp",
        "skill",
        "tool",
      ];
      for (const c of publicCmds) {
        const h1 = runCmd(bin, [c, "--help"], { cwd: outsideCwd });
        check(h1.status === 0 && h1.stdout.includes("Usage:") && h1.stdout.includes(`tautc ${c}`), `§3e '${c} --help' failed (rc=${h1.status}): ${h1.stdout}${h1.stderr}`);

        const h2 = runCmd(bin, [c, "-h"], { cwd: outsideCwd });
        check(h2.status === 0 && h2.stdout === h1.stdout, `§3e '${c} -h' must match '${c} --help'`);

        const h3 = runCmd(bin, [c, "--help", "--json"], { cwd: outsideCwd });
        check(h3.status === 0, `§3e '${c} --help --json' exited ${h3.status}`);
        const hj = JSON.parse(h3.stdout.trim());
        check(hj.name === c && typeof hj.usage === "string" && typeof hj.summary === "string" && typeof hj.docs_key === "string" && Array.isArray(hj.flags), `§3e '${c} --help --json' schema valid`);
      }

      // Specific check on `tautc build --help` documenting all backends & JS exports
      const bh = runCmd(bin, ["build", "--help"], { cwd: outsideCwd });
      for (const tok of [
        "--js",
        "<view>Ssr",
        "__tautSsrMeta",
        "__tautHttpRoutes",
        "--spa",
        "--link-runtime",
        "--runtime-unit",
        "--c",
        "--native",
        "--wasm",
      ]) {
        check(bh.stdout.includes(tok), `§3f build --help missing '${tok}'`);
      }
    }

    // =========================================================================
    // §4. Honest CLI Exits (Silent False-Green Fixes) & `tautc openapi` Alias
    // =========================================================================
    {
      // Previously false-green `--help` on check/test/audit
      const chkH = runCmd(bin, ["check", "--help"], { cwd: outsideCwd });
      check(chkH.status === 0 && chkH.stdout.includes("Usage:") && !chkH.stdout.includes("\"diagnostics\""), `§4a check --help prints usage`);
      const tstH = runCmd(bin, ["test", "--help"], { cwd: outsideCwd });
      check(tstH.status === 0 && tstH.stdout.includes("Usage:"), `§4a test --help prints usage`);
      const audH = runCmd(bin, ["audit", "--help"], { cwd: outsideCwd });
      check(audH.status === 0 && audH.stdout.includes("Usage:") && !audH.stdout.includes("\"tcb\""), `§4a audit --help prints usage (NOT running audit!)`);

      // Nonexistent directories MUST print error and exit nonzero!
      const missingDir = join(scratch, "does-not-exist-dir");
      for (const [label, args] of [
        ["check", ["check", missingDir]],
        ["check --json", ["check", "--json", missingDir]],
        ["test", ["test", missingDir]],
        ["test --json", ["test", "--json", missingDir]],
        ["audit", ["audit", missingDir]],
        ["verify", ["verify", missingDir]],
        ["build --js", ["build", "--js", missingDir, "--out", join(scratch, "out-ne")]],
        ["openapi", ["openapi", missingDir]],
      ] as Array<[string, string[]]>) {
        const r = runCmd(bin, args, { cwd: outsideCwd });
        check(r.status !== 0 && r.stderr.includes("path not found"), `§4b '${label} <nonexistent>' must exit nonzero with error (rc=${r.status}, err=${r.stderr})`);
      }

      // Unknown flags must exit 2 (not swallowed as root_path!)
      for (const cmd of ["check", "test", "audit", "build", "run", "query"]) {
        const r = runCmd(bin, [cmd, "--totally-unknown-flag"], { cwd: outsideCwd });
        check(r.status === 2 && r.stderr.includes("unknown option"), `§4c '${cmd} --totally-unknown-flag' must exit 2 (rc=${r.status}, err=${r.stderr})`);
      }

      // `tautc openapi` matches `tautc __openapi`
      const oaPub = runCmd(bin, ["openapi", apiProj], { cwd: outsideCwd });
      const oaInt = runCmd(bin, ["__openapi", apiProj], { cwd: outsideCwd });
      check(oaPub.status === 0 && oaInt.status === 0, `§4d openapi & __openapi exit 0`);
      check(oaPub.stdout === oaInt.stdout && oaPub.stdout.includes("/api/users/{id}"), `§4d openapi output identical to __openapi`);

      // `tautc openapi` defaults to CWD when taut.toml is present
      const oaCwd = runCmd(bin, ["openapi"], { cwd: apiProj });
      check(oaCwd.status === 0 && oaCwd.stdout === oaPub.stdout, `§4e openapi in project CWD matches explicit path`);
    }

    // =========================================================================
    // §5. Accurate Derived `spec --json`
    // =========================================================================
    {
      const specRes = runCmd(bin, ["spec", "--json"], { cwd: REPO_ROOT });
      check(specRes.status === 0, `§5a spec --json exits 0`);
      check(!specRes.stdout.includes("6a-foundation"), `§5a spec --json removed stale 6a-foundation`);
      const spec = JSON.parse(specRes.stdout.trim());
      check(spec.language === "Taut" && spec.spec_version === "3.3", `§5b spec_version=3.3`);
      check(spec.stdlib_spec_version === "3.4", `§5b stdlib_spec_version=3.4`);
      check(
        JSON.stringify(spec.backends) === JSON.stringify(["interp", "js", "spa", "c99", "native", "wasm"]),
        `§5c full backends list: ${JSON.stringify(spec.backends)}`,
      );
      check(
        Array.isArray(spec.capabilities) &&
          spec.capabilities.includes("ssr") &&
          spec.capabilities.includes("spa_zero_react") &&
          spec.capabilities.includes("wasm") &&
          spec.capabilities.includes("openapi") &&
          spec.capabilities.includes("doctor") &&
          spec.capabilities.includes("docs_catalog") &&
          !spec.capabilities.includes("hydration") &&
          !spec.capabilities.includes("resumability") &&
          !spec.capabilities.includes("daemon"),
        `§5d accurate capabilities list: ${JSON.stringify(spec.capabilities)}`,
      );
      check(
        Array.isArray(spec.cli) &&
          spec.cli.some((c: { name: string }) => c.name === "doctor") &&
          spec.cli.some((c: { name: string }) => c.name === "openapi") &&
          spec.cli.some((c: { name: string }) => c.name === "docs") &&
          !spec.cli.some((c: { name: string }) => c.name.startsWith("__")),
        `§5e derived cli commands list accurate`,
      );
      check(
        spec.catalog?.schema === 1 && typeof spec.catalog?.available === "boolean" && spec.catalog?.command === "tautc docs --json",
        `§5f catalog descriptor accurate: ${JSON.stringify(spec.catalog)}`,
      );
      // Backward-compatible fields
      check(Array.isArray(spec.special_forms) && spec.special_forms.length === 4, `§5g special_forms preserved`);
      check(typeof spec.std_sha256 === "string" && spec.std_sha256.length === 64, `§5g std_sha256 preserved`);
      check(spec.default_boundary_caps?.max_nodes === 250000, `§5g default_boundary_caps preserved`);
    }

    const zombies = countZombieZ3();
    check(zombies === 0, `zombieZ3=${zombies} (expected 0)`);

    console.log(`[diff_disc_cli] (${engine}): ${passed}/${passed + failed} checks passed (zombieZ3=${zombies})`);
    if (failed > 0) {
      process.exit(1);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

main();
