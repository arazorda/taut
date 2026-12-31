/**
 * Astra 6.3 XHigh P2-8, P2-9, P2-10, P2-11, P2-12, and P3-13 Regression Suite
 * (`compiler/tests/diff_disc_astra_fixes.ts`)
 *
 * Dual-engine safe on BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_disc_astra_fixes.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_disc_astra_fixes.ts --bin <path-to-tautc>
 */

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CdpBrowser } from "./helpers/browser_cdp.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");
const BUILD_MANIFEST_SCRIPT = resolve(STD_DIR, "build_manifest.ts");

let passed = 0;
let failed = 0;
const temps: string[] = [];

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

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i].startsWith("--") && !bin) {
      bin = resolve(args[i]);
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

function engineName(): string {
  return typeof (globalThis as Record<string, unknown>).Bun !== "undefined" ? "bun" : "node";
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
  cmd: string,
  args: string[],
  opts?: { cwd?: string; env?: NodeJS.ProcessEnv },
): { status: number; stdout: string; stderr: string } {
  const r = spawnSync(cmd, args, {
    cwd: opts?.cwd ?? REPO_ROOT,
    env: opts?.env ?? process.env,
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

function extractFencedBlocks(md: string): Array<{ lang: string; body: string }> {
  const out: Array<{ lang: string; body: string }> = [];
  const re = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(md)) !== null) {
    out.push({ lang: m[1], body: m[2] });
  }
  return out;
}

async function main(): Promise<void> {
  const bin = parseBin();
  const realBin = realpathSync(bin);
  const engine = engineName();
  // Support both post-pin `std/` and pre-pin worktree (temp copy matching pinned manifest.json for `--ci` & `doctor`)
  const stdCheck = runCmd(process.execPath, [BUILD_MANIFEST_SCRIPT, "--check"]);
  let activeStdDir = STD_DIR;
  let stdExtraArgs: string[] = [];
  if (stdCheck.status !== 0) {
    const pinStd = mkTmp("taut_astra_pin_std_");
    const manifest = JSON.parse(readFileSync(join(STD_DIR, "manifest.json"), "utf8")) as {
      files: Array<{ path: string; sha256: string }>;
    };
    cpSync(join(STD_DIR, "manifest.json"), join(pinStd, "manifest.json"));
    for (const entry of manifest.files) {
      const dst = join(pinStd, entry.path);
      mkdirSync(dirname(dst), { recursive: true });
      const livePath = join(STD_DIR, entry.path);
      const liveBuf = existsSync(livePath) ? readFileSync(livePath) : null;
      if (liveBuf && createHash("sha256").update(liveBuf).digest("hex") === entry.sha256) {
        writeFileSync(dst, liveBuf);
        continue;
      }
      const blob = spawnSync("git", ["show", `HEAD:std/${entry.path}`], {
        cwd: REPO_ROOT,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (blob.status === 0 && blob.stdout && createHash("sha256").update(blob.stdout).digest("hex") === entry.sha256) {
        writeFileSync(dst, blob.stdout);
      } else if (liveBuf) {
        writeFileSync(dst, liveBuf);
      }
    }
    activeStdDir = pinStd;
  }
  const shareEnv: NodeJS.ProcessEnv = { ...process.env, TAUT_HOME: REPO_ROOT, TAUT_STD_DIR: activeStdDir };

  console.log(`=== Astra P2-8..P2-12 + P3-13 Regression Suite (${engine}, bin=${bin}) ===`);

  try {
    // =========================================================================
    const empty = mkTmp("taut-no-modules-");
    mkdirSync(join(empty, "src"));
    for (const args of [["build", "--js", "--out", join(empty, "dist")], ["test"], ["verify"]]) {
      for (const json of [true, false]) {
        const r = runCmd(bin, [...args, ...(json ? ["--json"] : []), "src"], { cwd: empty, env: shareEnv });
        check(r.status === 1 && (json ? JSON.parse(r.stdout).error === "NoModulesFound" :
          r.stderr.includes("NoModulesFound")), "empty project " + args[0] + " " + r.stdout + r.stderr);
      }
    }
    const match = spawnSync(bin, ["check", "--stdin", "--json"], {
      env: shareEnv, encoding: "utf8",
      input: "module Test\npub fn bad() -> Int = match missing { true => 1, false => 2, }\n" +
        "pub fn other(n: Int) -> Int = match n { true => 1, _ => 2, }\n",
    });
    const errors = JSON.parse(match.stdout).diagnostics;
    check(match.status === 1 && errors.some((d: any) => d.code === "UnknownIdentifier") &&
      !errors.some((d: any) => d.line === 2 && d.code === "PatternTypeMismatch") &&
      errors.some((d: any) => d.line === 3 && d.code === "PatternTypeMismatch"),
      "only suppress the failed scrutinee cascade: " + match.stdout);

    // §1. P2-8: `query --emitted` & `_taut_artifacts.json` public-only parity
    // =========================================================================
    {
      const fsProj = mkTmp("taut_astra_p2_8_");
      const initR = runCmd(bin, ["init", fsProj, "--name", "fsapp", "--template", "fullstack", "--no-agent-files"], {
        env: shareEnv,
      });
      check(initR.status === 0, `§1 init fullstack ok: ${initR.stderr}`);

      // Add an extra module with `pub export machine` vs `pub machine` and `pub fn` vs `pub export fn`
      writeFiles(fsProj, {
        "src/Fsapp/Extra.tt": `module Fsapp.Extra
realm shared

pub type EMsg = | Tick
pub fn em_init() -> (Int, Array(Never)) = (0, [])
pub fn em_ui(s: Int, _m: EMsg) -> (Int, Array(Never)) = (s + 1, [])

pub export machine ExportedMachine {
  state: Int,
  ui_msg: EMsg,
  server_msg: Never,
  cmd: Never,
  init: em_init,
  on_ui: em_ui,
}

pub fn hidden_helper(x: Int) -> Int = x + 1
pub export fn visible_helper(x: Int) -> Int = hidden_helper(x: x)
`,
      });

      // Pre-build `query --emitted --json`
      const qPre = runCmd(bin, ["query", "--emitted", "--json", fsProj], { env: shareEnv });
      check(qPre.status === 0, `§1 pre-build query --emitted ok: ${qPre.stderr}`);
      const qPreJ = JSON.parse(qPre.stdout.trim());
      check(qPreJ.ok === true && qPreJ.source === "ast_predicted", `§1 pre-build source=ast_predicted`);
      const preSyms: string[] = qPreJ.matches.map((m: { module: string; symbol: string }) => `${m.module}.${m.symbol}`);
      check(!preSyms.includes("Fsapp.Machine.createCounterMachine"), `§1 pre-build does NOT predict createCounterMachine for plain pub machine`);
      check(!preSyms.includes("Fsapp.Machine.CounterMachine"), `§1 pre-build does NOT predict CounterMachine for plain pub machine`);
      check(!preSyms.includes("Fsapp.Machine.on_ui"), `§1 pre-build does NOT predict non-export pub fn on_ui`);
      check(!preSyms.includes("Fsapp.Extra.hidden_helper"), `§1 pre-build does NOT predict non-export pub fn hidden_helper`);
      check(!preSyms.includes("Fsapp.Server.save_count"), `§1 pre-build does NOT predict bare Fsapp.Server.save_count`);
      check(preSyms.includes("Fsapp.Extra.ExportedMachine") && preSyms.includes("Fsapp.Extra.createExportedMachine"), `§1 pre-build predicts pub export machine ExportedMachine`);
      check(preSyms.includes("Fsapp.Extra.visible_helper"), `§1 pre-build predicts pub export fn visible_helper`);
      check(preSyms.includes("Fsapp.Server.save_count_handler") && preSyms.includes("Fsapp.Server.__tautRemoteHandlers"), `§1 pre-build predicts save_count_handler & __tautRemoteHandlers`);
      check(
        preSyms.includes("Fsapp.View.app_view") &&
          preSyms.includes("Fsapp.View.app_viewSsr") &&
          preSyms.includes("Fsapp.View.app_viewBlock") &&
          preSyms.includes("Fsapp.View.__tautSsrMeta"),
        `§1 pre-build predicts full pub view exports`,
      );
      check(
        preSyms.includes("Fsapp.Client.createFullstackAppController") &&
          preSyms.includes("Fsapp.Client.mountFullstackApp") &&
          preSyms.includes("Fsapp.Client.hydrateFullstackApp"),
        `§1 pre-build predicts pub export app controller/mount/hydrate`,
      );

      // Build ordinary & --link-runtime and compare _taut_artifacts.json exports to actual ES module imports!
      const distOrd = join(fsProj, "dist");
      const distLinked = join(fsProj, "linked");
      const bOrd = runCmd(bin, [...stdExtraArgs, "build", "--js", "--no-verified", fsProj, "--out", distOrd], { env: shareEnv });
      check(bOrd.status === 0, `§1 ordinary build ok: ${bOrd.stderr}`);
      const bLink = runCmd(bin, [...stdExtraArgs, "build", "--js", "--no-verified", "--link-runtime", "--no-cache", fsProj, "--out", distLinked], {
        env: shareEnv,
      });
      check(bLink.status === 0, `§1 linked build ok: ${bLink.stderr}`);

      for (const [label, outDir] of [
        ["dist", distOrd],
        ["linked", distLinked],
      ] as const) {
        const art = JSON.parse(readFileSync(join(outDir, "_taut_artifacts.json"), "utf8"));
        for (const [modName, modInfo] of Object.entries<any>(art.modules)) {
          const imported = await import(pathToFileURL(join(outDir, modInfo.file)).href);
          const actualKeys = Object.keys(imported);
          const extra = modInfo.exports.filter((k: string) => !actualKeys.includes(k));
          const missing = actualKeys.filter((k: string) => !modInfo.exports.includes(k));
          check(
            extra.length === 0 && missing.length === 0,
            `§1 ${label} ${modName} exports exact match (extra=${JSON.stringify(extra)}, missing=${JSON.stringify(missing)})`,
          );
        }
      }

      // Post-build `query --emitted on_ui --json` must NOT report Fsapp.Machine.on_ui!
      const qOnUi = runCmd(bin, ["query", "--emitted", "on_ui", "--json", fsProj], { env: shareEnv });
      check(qOnUi.status === 0, `§1 post-build query --emitted on_ui ok`);
      const qOnUiJ = JSON.parse(qOnUi.stdout.trim());
      check(
        qOnUiJ.source === "artifacts" && qOnUiJ.matches.length === 0,
        `§1 post-build query --emitted on_ui has 0 matches (got ${qOnUi.stdout})`,
      );

      // Warm cached build produces byte-identical _taut_artifacts.json
      const artCold = readFileSync(join(distOrd, "_taut_artifacts.json"), "utf8");
      const bWarm = runCmd(bin, [...stdExtraArgs, "build", "--js", "--no-verified", fsProj, "--out", distOrd], { env: shareEnv });
      check(bWarm.status === 0, `§1 warm build ok`);
      check(readFileSync(join(distOrd, "_taut_artifacts.json"), "utf8") === artCold, `§1 warm _taut_artifacts.json byte-identical`);

      console.log(`  [§1] P2-8 query --emitted & _taut_artifacts.json public-only parity (${engine}): OK`);
    }

    // =========================================================================
    // §2. P2-9: `tautc add` version mismatch, atomic rollback, dry-run preflight, PWD bug
    // =========================================================================
    {
      // 2a. Wrong version in existing taut.toml entry -> fail closed, ZERO disk writes
      const wrongVerProj = mkTmp("taut_astra_p2_9_ver_");
      check(runCmd(bin, ["init", wrongVerProj, "--name", "wrongver", "--no-agent-files"], { env: shareEnv }).status === 0, `§2a init ok`);
      const wrongTomlPath = join(wrongVerProj, "taut.toml");
      const wrongOrig = readFileSync(wrongTomlPath, "utf8") + `\n[dependencies]\ntaut-mcp = { path = ".taut/vendor/taut-mcp", version = "5.6.7" }\n`;
      writeFileSync(wrongTomlPath, wrongOrig, "utf8");

      const addWrong = runCmd(bin, ["add", "taut-mcp", "--json", "--project", wrongVerProj], { env: shareEnv });
      check(addWrong.status !== 0, `§2a add with mismatched version 5.6.7 must fail (rc=${addWrong.status}, out=${addWrong.stdout})`);
      const addWrongJ = JSON.parse(addWrong.stdout.trim());
      check(
        addWrongJ.ok === false &&
          addWrongJ.error === "ManifestConflict" &&
          String(addWrongJ.message).includes("5.6.7") &&
          String(addWrongJ.message).includes("0.1.0"),
        `§2a add reports clear version mismatch: ${addWrong.stdout}`,
      );
      check(!existsSync(join(wrongVerProj, ".taut/vendor")), `§2a wrong version left NO .taut/vendor`);
      check(!existsSync(join(wrongVerProj, "taut.lock")), `§2a wrong version left NO taut.lock`);
      check(readFileSync(wrongTomlPath, "utf8") === wrongOrig, `§2a wrong version left taut.toml unchanged`);

      // 2b. Unrelated missing dependency -> BOTH --dry-run and real add fail with ZERO partial writes
      const brokenProj = mkTmp("taut_astra_p2_9_broken_");
      check(runCmd(bin, ["init", brokenProj, "--name", "broken", "--no-agent-files"], { env: shareEnv }).status === 0, `§2b init ok`);
      const brokenTomlPath = join(brokenProj, "taut.toml");
      const brokenOrig = readFileSync(brokenTomlPath, "utf8") + `\n[dependencies]\nunrelated = { path = "missing" }\n`;
      writeFileSync(brokenTomlPath, brokenOrig, "utf8");

      const dryBroken = runCmd(bin, ["add", "taut-mcp", "--dry-run", "--json", "--project", brokenProj], { env: shareEnv });
      check(dryBroken.status !== 0, `§2b --dry-run with unrelated missing dep must fail (rc=${dryBroken.status}, out=${dryBroken.stdout})`);

      const realBroken = runCmd(bin, ["add", "taut-mcp", "--json", "--project", brokenProj], { env: shareEnv });
      check(realBroken.status !== 0, `§2b real add with unrelated missing dep must fail (rc=${realBroken.status})`);
      check(readFileSync(brokenTomlPath, "utf8") === brokenOrig, `§2b failed add left taut.toml completely unchanged`);
      check(!existsSync(join(brokenProj, ".taut/vendor")), `§2b failed add left NO .taut/vendor`);
      check(!existsSync(join(brokenProj, ".taut")), `§2b failed add left NO .taut`);
      check(!existsSync(join(brokenProj, "taut.lock")), `§2b failed add left NO taut.lock`);

      // 2c. Subprocess with `cwd` and poisoned/stale `PWD` env var (via installed SDK layout)
      const pwdSdk = mkTmp("taut_astra_p2_9_sdk_");
      mkdirSync(join(pwdSdk, "bin"), { recursive: true });
      mkdirSync(join(pwdSdk, "share/taut/packages"), { recursive: true });
      const pwdSdkBin = join(pwdSdk, "bin/tautc");
      copyFileSync(realBin, pwdSdkBin);
      chmodSync(pwdSdkBin, 0o755);
      cpSync(activeStdDir, join(pwdSdk, "std"), { recursive: true });
      cpSync(join(REPO_ROOT, "packages/taut-ai"), join(pwdSdk, "share/taut/packages/taut-ai"), { recursive: true });
      cpSync(join(REPO_ROOT, "packages/taut-mcp"), join(pwdSdk, "share/taut/packages/taut-mcp"), { recursive: true });

      const pwdProj = mkTmp("taut_astra_p2_9_pwd_");
      check(runCmd(pwdSdkBin, ["init", pwdProj, "--name", "pwdtest", "--no-agent-files"], { env: cleanEnv() }).status === 0, `§2c init ok`);
      const staleEnv: NodeJS.ProcessEnv = cleanEnv({ PWD: "/nonexistent/stale/inherited/pwd" });

      const addStale = runCmd(pwdSdkBin, ["add", "taut-mcp", "--json"], { cwd: pwdProj, env: staleEnv });
      check(addStale.status === 0, `§2c add with stale PWD succeeded (rc=${addStale.status}, out=${addStale.stdout}, err=${addStale.stderr})`);
      const lockTxt = readFileSync(join(pwdProj, "taut.lock"), "utf8");
      check(
        lockTxt.includes('path = ".taut/vendor/taut-ai"') &&
          lockTxt.includes('path = ".taut/vendor/taut-mcp"') &&
          !lockTxt.includes("../"),
        `§2c taut.lock has clean relative paths despite stale PWD:\n${lockTxt}`,
      );

      const chkStale = runCmd(pwdSdkBin, [...stdExtraArgs, "check", "--locked"], { cwd: pwdProj, env: staleEnv });
      check(chkStale.status === 0, `§2c check --locked succeeds despite stale PWD (rc=${chkStale.status}, err=${chkStale.stderr})`);

      // 2d. Post-install manifest.blood version mismatch check: tamper dep version to 9.9.9 -> check MUST fail
      const pwdTomlPath = join(pwdProj, "taut.toml");
      const fixedWrongDep = readFileSync(pwdTomlPath, "utf8").replace(
        'taut-mcp = { path = ".taut/vendor/taut-mcp", version = "0.1.0" }',
        'taut-mcp = { path = ".taut/vendor/taut-mcp", version = "9.9.9" }',
      );
      writeFileSync(pwdTomlPath, fixedWrongDep, "utf8");
      const chkVerMismatch = runCmd(pwdSdkBin, [...stdExtraArgs, "check", pwdProj], { env: cleanEnv() });
      check(
        chkVerMismatch.status !== 0 &&
          `${chkVerMismatch.stdout}\n${chkVerMismatch.stderr}`.includes("version mismatch"),
        `§2d manifest.blood rejects dep version mismatch (rc=${chkVerMismatch.status}, err=${chkVerMismatch.stderr})`,
      );

      console.log(`  [§2] P2-9 add version mismatch + atomic rollback + dry-run preflight + PWD fix (${engine}): OK`);
    }

    // =========================================================================
    // §3. P2-10: `docs/recipes/fullstack.md` builds, verifies, tests, and boots cleanly
    // =========================================================================
    {
      const recipeMd = readFileSync(join(REPO_ROOT, "docs/recipes/fullstack.md"), "utf8");
      const blocks = extractFencedBlocks(recipeMd);
      const tomlBlock = blocks.find((b) => b.lang === "toml");
      const tautBlocks = blocks.filter((b) => b.lang === "taut");
      const jsBlocks = blocks.filter((b) => b.lang === "js");
      check(Boolean(tomlBlock) && tautBlocks.length === 6 && jsBlocks.length === 2, `§3 parsed fullstack.md blocks (toml=${Boolean(tomlBlock)}, taut=${tautBlocks.length}, js=${jsBlocks.length})`);

      const recipeDir = mkTmp("taut_astra_p2_10_recipe_");
      const files: Record<string, string> = {
        "taut.toml": tomlBlock!.body,
        "server.mjs": jsBlocks[0].body,
        "dist/client.mjs": jsBlocks[1].body,
      };
      for (const tb of tautBlocks) {
        const m = tb.body.match(/^module\s+([A-Za-z0-9_.]+)/m);
        assert(m, `§3 taut block missing module header: ${tb.body.slice(0, 80)}`);
        const relPath = `src/${m[1].replaceAll(".", "/")}.tt`;
        files[relPath] = tb.body;
      }
      writeFiles(recipeDir, files);

      // P2-8 Round 2 regression: pre-build `query --emitted list_items --json` MUST predict
      // `App.Api.list_items_http` (NOT `App.Api.list_items_endpoint`!) for HTTP `pub remote fn` stubs!
      const qHttpPre = runCmd(bin, [...stdExtraArgs, "query", "--emitted", "list_items", "--json", recipeDir], { env: shareEnv });
      check(qHttpPre.status === 0, `§3 P2-8 pre-build query --emitted list_items ok: ${qHttpPre.stderr}`);
      const qHttpPreJ = JSON.parse(qHttpPre.stdout.trim());
      const httpPreSyms: string[] = qHttpPreJ.matches.map((m: { module: string; symbol: string }) => `${m.module}.${m.symbol}`);
      check(
        qHttpPreJ.source === "ast_predicted" &&
          httpPreSyms.includes("App.Api.list_items_http") &&
          httpPreSyms.includes("App.Api.list_items") &&
          !httpPreSyms.includes("App.Api.list_items_endpoint") &&
          httpPreSyms.includes("App.Server.list_items_route"),
        `§3 P2-8 pre-build HTTP stub prediction must emit list_items_http (not _endpoint): ${JSON.stringify(httpPreSyms)}`,
      );

      const rCheck = runCmd(bin, [...stdExtraArgs, "check", recipeDir], { env: shareEnv });
      check(rCheck.status === 0, `§3 recipe tautc check ok: ${rCheck.stderr}\n${rCheck.stdout}`);
      const rLock = runCmd(bin, [...stdExtraArgs, "lock", "--contracts", recipeDir], { env: shareEnv });
      check(rLock.status === 0, `§3 recipe tautc lock ok: ${rLock.stderr}\n${rLock.stdout}`);
      const rVerify = runCmd(bin, [...stdExtraArgs, "verify", "--ci", recipeDir], { env: shareEnv });
      check(rVerify.status === 0, `§3 recipe tautc verify --ci ok: ${rVerify.stderr}\n${rVerify.stdout}`);
      const rTest = runCmd(bin, [...stdExtraArgs, "test", recipeDir], { env: shareEnv });
      check(rTest.status === 0, `§3 recipe tautc test ok: ${rTest.stderr}\n${rTest.stdout}`);
      const rBuild = runCmd(bin, [...stdExtraArgs, "build", "--js", "--verified", "--opt", recipeDir, "--out", join(recipeDir, "dist")], {
        env: shareEnv,
      });
      check(rBuild.status === 0, `§3 recipe tautc build --js --verified --opt ok: ${rBuild.stderr}\n${rBuild.stdout}`);

      // Ensure live runtime sidecars are exercised even pre-repin
      cpSync(join(STD_DIR, "runtime/_taut_hydrate.mjs"), join(recipeDir, "dist/_taut_hydrate.mjs"));
      cpSync(join(STD_DIR, "runtime/_taut_http_server.mjs"), join(recipeDir, "dist/_taut_http_server.mjs"));

      // Verify post-build `App.Api.mjs` actual exports match pre-build `query --emitted`!
      const apiImported = await import(pathToFileURL(join(recipeDir, "dist/App.Api.mjs")).href);
      check(
        typeof apiImported.list_items === "function" &&
          typeof apiImported.list_items_http === "object" &&
          !("list_items_endpoint" in apiImported),
        `§3 P2-8 actual App.Api.mjs exports match list_items + list_items_http: ${JSON.stringify(Object.keys(apiImported))}`,
      );

      // Verify dist/client.mjs imports cleanly on both Node & Bun!
      const clientMod = await import(pathToFileURL(join(recipeDir, "dist/client.mjs")).href);
      check(typeof clientMod.bootClient === "function", `§3 dist/client.mjs loaded cleanly and exports bootClient`);

      // Boot server.mjs on ephemeral port 0 and test SSR + API + healthz + ALL browser ESM assets + Real Headless Chrome!
      const srvProc = spawn(process.execPath, [join(recipeDir, "server.mjs")], {
        cwd: recipeDir,
        env: { ...process.env, PORT: "0" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      try {
        const srvUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
          let stdout = "";
          let stderr = "";
          const timer = setTimeout(() => {
            rejectUrl(new Error(`recipe server.mjs timed out. stdout=${stdout} stderr=${stderr}`));
          }, 15_000);
          srvProc.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString("utf8");
            const m = stdout.match(/Listening on (http:\/\/[^\s]+)/);
            if (m) {
              clearTimeout(timer);
              resolveUrl(m[1]);
            }
          });
          srvProc.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
          });
          srvProc.once("exit", (code) => {
            clearTimeout(timer);
            rejectUrl(new Error(`recipe server.mjs exited early (${code}). stdout=${stdout} stderr=${stderr}`));
          });
        });

        const ssrRes = await fetch(srvUrl);
        const ssrHtml = await ssrRes.text();
        check(
          ssrRes.status === 200 && ssrHtml.includes('<div id="app">') && ssrHtml.includes("Items"),
          `§3 recipe GET / returned 200 SSR HTML (status=${ssrRes.status})`,
        );

        for (const assetPath of ["/client.mjs", "/_taut_hydrate.mjs", "/App.Client.mjs"]) {
          const aRes = await fetch(`${srvUrl}${assetPath}`);
          const aBody = await aRes.text();
          check(
            aRes.status === 200 && aBody.length > 0,
            `§3 recipe GET ${assetPath} returned 200 OK (status=${aRes.status})`,
          );
        }

        const apiRes = await fetch(`${srvUrl}/api/items`);
        const apiJson = await apiRes.text();
        check(
          apiRes.status === 200 && apiJson.includes("Verified full-stack item"),
          `§3 recipe GET /api/items returned 200 JSON (status=${apiRes.status}, body=${apiJson})`,
        );

        const hzRes = await fetch(`${srvUrl}/healthz`);
        check(hzRes.status === 200, `§3 recipe GET /healthz returned 200 (status=${hzRes.status})`);

        // Real Headless Chrome check: load `/`, verify 0 404s & 0 pageerrors, click Refresh -> live GET /api/items!
        const browser = await CdpBrowser.launch();
        try {
          browser.clearErrors();
          await browser.navigate(`${srvUrl}/`);
          const chromeRes = await browser.evaluate<any>(`(async () => {
            const seen = [];
            const origFetch = window.fetch.bind(window);
            window.fetch = async (input, init) => {
              const res = await origFetch(input, init);
              seen.push({ url: typeof input === "string" ? input : input?.url, status: res.status });
              return res;
            };
            for (let i = 0; i < 60 && !document.querySelector("button"); i++) {
              await new Promise((r) => setTimeout(r, 25));
            }
            await new Promise((r) => setTimeout(r, 250));
            const perf = performance.getEntriesByType("resource").map((e) => ({
              name: new URL(e.name).pathname,
              status: e.responseStatus ?? 200,
            }));
            const btn = document.querySelector("button");
            btn?.click();
            await new Promise((r) => setTimeout(r, 300));
            return {
              hasBtn: Boolean(btn),
              btnText: btn?.textContent?.trim(),
              perf,
              seen,
            };
          })()`);
          const badAssets = (chromeRes.perf ?? []).filter((e: any) => e.status !== 200);
          const loadedClient = (chromeRes.perf ?? []).some((e: any) => e.name === "/client.mjs");
          const clickedItems = (chromeRes.seen ?? []).some(
            (e: any) => String(e.url).includes("/api/items") && e.status === 200,
          );
          check(
            loadedClient && badAssets.length === 0,
            `§3 Chrome loaded /client.mjs with 0 non-200 assets: perf=${JSON.stringify(chromeRes.perf)}`,
          );
          check(
            chromeRes.hasBtn && chromeRes.btnText === "Refresh" && clickedItems,
            `§3 Chrome clicking Refresh triggered live 200 GET /api/items: ${JSON.stringify(chromeRes)}`,
          );
          check(browser.getErrors().length === 0, `§3 Chrome page errors: ${browser.getErrors().join(" | ")}`);
        } finally {
          await browser.close();
        }
      } finally {
        try {
          srvProc.kill("SIGTERM");
        } catch {}
        await new Promise((r) => setTimeout(r, 100));
        if (srvProc.exitCode === null) {
          try {
            srvProc.kill("SIGKILL");
          } catch {}
        }
      }

      console.log(`  [§3] P2-10 docs/recipes/fullstack.md check/verify/test/build/boot + Chrome Refresh (${engine}): OK`);
    }

    // =========================================================================
    // §4. P2-11: `Array.append` hint suggests compilable `Array.push(xs, value: x)`
    // =========================================================================
    {
      const hintProj = mkTmp("taut_astra_p2_11_hints_");
      const header = `module App
realm shared
import Core.Array
`;
      writeFiles(hintProj, {
        "taut.toml": `[package]\nname = "hints"\nversion = "0.1.0"\n`,
        "src/App.tt": `${header}pub fn f(xs: Array(Int), x: Int) -> Array(Int) = Array.append(xs, x)\n`,
      });

      const badChk = runCmd(bin, [...stdExtraArgs, "check", "--json", hintProj], { env: shareEnv });
      check(badChk.status !== 0, `§4 Array.append fails check`);
      const badJ = JSON.parse(badChk.stdout.trim());
      const diag0 = badJ.diagnostics?.[0];
      check(
        diag0?.code === "UnknownField" &&
          diag0?.help?.includes("Array.push(xs, value: x)") &&
          diag0?.suggestions?.[0] === "Array.push(xs, value: x)",
        `§4 Array.append suggests 'Array.push(xs, value: x)': ${JSON.stringify(diag0)}`,
      );

      // Substitute the suggestion verbatim -> MUST compile cleanly!
      writeFileSync(
        join(hintProj, "src/App.tt"),
        `${header}pub fn f(xs: Array(Int), x: Int) -> Array(Int) = ${diag0.suggestions[0]}\n`,
        "utf8",
      );
      const okChk = runCmd(bin, [...stdExtraArgs, "check", "--json", hintProj], { env: shareEnv });
      check(okChk.status === 0, `§4 substituting Array.append suggestion compiles cleanly (rc=${okChk.status}, out=${okChk.stdout})`);

      console.log(`  [§4] P2-11 Array.append hint compiles cleanly (${engine}): OK`);
    }

    // =========================================================================
    // §5. P2-12: Catalog metadata drift (`compiler_version` & `std_sha256`) rejected by `docs` & `doctor`
    // =========================================================================
    {
      const sdkDir = mkTmp("taut_astra_p2_12_sdk_");
      const emptyCwd = mkTmp("taut_astra_p2_12_empty_");
      mkdirSync(join(sdkDir, "bin"), { recursive: true });
      mkdirSync(join(sdkDir, "share/taut"), { recursive: true });
      const sdkBin = join(sdkDir, "bin/tautc");
      copyFileSync(realBin, sdkBin);
      chmodSync(sdkBin, 0o755);
      cpSync(activeStdDir, join(sdkDir, "std"), { recursive: true });
      cpSync(join(REPO_ROOT, "share/taut/catalog"), join(sdkDir, "share/taut/catalog"), { recursive: true });

      // Baseline healthy SDK
      const baseDocs = runCmd(sdkBin, ["docs", "--json"], { cwd: emptyCwd, env: cleanEnv() });
      const baseDoc = runCmd(sdkBin, ["doctor", "--json"], { cwd: emptyCwd, env: cleanEnv() });
      check(baseDocs.status === 0 && JSON.parse(baseDocs.stdout).compiler_version === "1.0.0", `§5 baseline docs ok`);
      check(baseDoc.status === 0 && JSON.parse(baseDoc.stdout).ok === true, `§5 baseline doctor ok`);

      const manPath = join(sdkDir, "share/taut/catalog/manifest.json");
      const origMan = readFileSync(manPath, "utf8");

      // 5a. Drifted compiler_version = 50.0.0
      const badVerObj = JSON.parse(origMan);
      badVerObj.compiler_version = "50.0.0";
      writeFileSync(manPath, JSON.stringify(badVerObj), "utf8");
      const dVer = runCmd(sdkBin, ["docs", "--json"], { cwd: emptyCwd, env: cleanEnv() });
      const docVer = runCmd(sdkBin, ["doctor", "--json"], { cwd: emptyCwd, env: cleanEnv() });
      check(
        dVer.status !== 0 &&
          `${dVer.stdout}\n${dVer.stderr}`.includes("CatalogIntegrityError") &&
          `${dVer.stdout}\n${dVer.stderr}`.includes("compiler_version"),
        `§5a docs rejects drifted compiler_version=50.0.0 (rc=${dVer.status}, out=${dVer.stdout})`,
      );
      const docVerJ = JSON.parse(docVer.stdout.trim());
      check(
        docVer.status !== 0 &&
          docVerJ.ok === false &&
          docVerJ.share?.catalog?.status === "integrity_error" &&
          String(docVerJ.share?.catalog?.error).includes("compiler_version"),
        `§5a doctor rejects drifted compiler_version=50.0.0 (rc=${docVer.status}, out=${docVer.stdout})`,
      );

      // 5b. Drifted std_sha256 = 64 zeros
      const badStdObj = JSON.parse(origMan);
      badStdObj.std_sha256 = "0".repeat(64);
      writeFileSync(manPath, JSON.stringify(badStdObj), "utf8");
      const dStd = runCmd(sdkBin, ["docs", "--json"], { cwd: emptyCwd, env: cleanEnv() });
      const docStd = runCmd(sdkBin, ["doctor", "--json"], { cwd: emptyCwd, env: cleanEnv() });
      check(
        dStd.status !== 0 &&
          `${dStd.stdout}\n${dStd.stderr}`.includes("CatalogIntegrityError") &&
          `${dStd.stdout}\n${dStd.stderr}`.includes("std_sha256"),
        `§5b docs rejects drifted std_sha256 (rc=${dStd.status}, out=${dStd.stdout})`,
      );
      const docStdJ = JSON.parse(docStd.stdout.trim());
      check(
        docStd.status !== 0 &&
          docStdJ.ok === false &&
          docStdJ.share?.catalog?.status === "integrity_error" &&
          String(docStdJ.share?.catalog?.error).includes("std_sha256"),
        `§5b doctor rejects drifted std_sha256 (rc=${docStd.status}, out=${docStd.stdout})`,
      );

      // 5c. Restore manifest, corrupt index.tsv -> doctor also fails with ok:false
      writeFileSync(manPath, origMan, "utf8");
      const idxPath = join(sdkDir, "share/taut/catalog/index.tsv");
      writeFileSync(idxPath, readFileSync(idxPath, "utf8") + "\ncorrupt\n", "utf8");
      const docIdx = runCmd(sdkBin, ["doctor", "--json"], { cwd: emptyCwd, env: cleanEnv() });
      const docIdxJ = JSON.parse(docIdx.stdout.trim());
      check(
        docIdx.status !== 0 && docIdxJ.ok === false && docIdxJ.share?.catalog?.status === "integrity_error",
        `§5c doctor rejects corrupted index.tsv (rc=${docIdx.status}, out=${docIdx.stdout})`,
      );

      // 5d. Remove catalog directory alongside installed std/ -> doctor exits nonzero with ok:false (Opus P2-7)
      rmSync(join(sdkDir, "share/taut/catalog"), { recursive: true, force: true });
      const docMissCat = runCmd(sdkBin, ["doctor", "--json"], { cwd: emptyCwd, env: cleanEnv() });
      const docMissCatJ = JSON.parse(docMissCat.stdout.trim());
      check(
        docMissCat.status !== 0 &&
          docMissCatJ.ok === false &&
          docMissCatJ.std?.status === "ok" &&
          docMissCatJ.share?.catalog?.status === "not_found",
        `§5d doctor fails when catalog is missing alongside installed std (rc=${docMissCat.status}, out=${docMissCat.stdout})`,
      );

      console.log(`  [§5] P2-12 + Opus P2-7 catalog drift & missing catalog rejected by docs & doctor (${engine}): OK`);
    }

    // =========================================================================
    // §6. P3-13: Unknown `--unknown-flag` rejected with exit code 2 on verify/lock/mutate-spec/import-jsx
    // =========================================================================
    {
      const emptyDir = mkTmp("taut_astra_p3_13_empty_");
      const projDir = mkTmp("taut_astra_p3_13_proj_");
      writeFiles(projDir, {
        "taut.toml": `[package]\nname = "p313"\nversion = "0.1.0"\n`,
        "src/Main.tt": `module Main\nrealm shared\npub fn ok() -> Int = 1\n`,
      });

      for (const [label, cwd] of [
        ["empty", emptyDir],
        ["proj", projDir],
      ] as const) {
        for (const cmd of ["verify", "lock", "mutate-spec", "import-jsx"]) {
          const r = runCmd(bin, [cmd, "--unknown-flag"], { cwd, env: shareEnv });
          check(
            r.status === 2 && r.stderr.includes("unknown option"),
            `§6 ${label} '${cmd} --unknown-flag' exits 2 with unknown option (rc=${r.status}, err=${r.stderr.trim()})`,
          );
        }
      }

      // Missing values for value-taking flags also exit 2
      for (const argv of [
        ["verify", "--rlimit"],
        ["lock", "--out"],
        ["mutate-spec", "--max-mutants"],
        ["import-jsx", "--module"],
      ]) {
        const r = runCmd(bin, argv, { cwd: emptyDir, env: shareEnv });
        check(
          r.status === 2 && r.stderr.includes("requires a value"),
          `§6 '${argv.join(" ")}' exits 2 with missing value (rc=${r.status}, err=${r.stderr.trim()})`,
        );
      }

      console.log(`  [§6] P3-13 unknown flags exit 2 on verify/lock/mutate-spec/import-jsx (${engine}): OK`);
    }

    // =========================================================================
    // §7. Opus 5.6 High fixes: query default `.`, 0-module reject, check --stdin,
    //     Std.Resumability NOT SHIPPED hint, and Never-call cascade suppression
    // =========================================================================
    {
      const opProj = mkTmp("taut_opus_cli_");
      writeFiles(opProj, {
        "taut.toml": `[package]\nname = "opus-cli"\nversion = "0.1.0"\n`,
        "src/App/Main.tt": `module App.Main\nrealm shared\npub fn greet_user(name: Text) -> Text = name\n`,
      });

      // 7a. `tautc query <pattern>` defaults to `.` when project dir omitted
      const qDef = runCmd(bin, ["query", "greet_user", "--json"], { cwd: opProj, env: shareEnv });
      check(qDef.status === 0, `§7a query <pattern> defaults to '.' (rc=${qDef.status}, err=${qDef.stderr})`);
      const qDefJ = JSON.parse(qDef.stdout.trim());
      check(
        qDefJ.ok === true && qDefJ.matches?.some((m: { name: string }) => m.name === "greet_user"),
        `§7a query default '.' finds greet_user: ${qDef.stdout}`,
      );

      // 7b. One file is checked for real. A directory without modules is rejected.
      const chkFile = runCmd(bin, [...stdExtraArgs, "check", "--json", join(opProj, "src/App/Main.tt")], { cwd: opProj, env: shareEnv });
      check(chkFile.status === 0 && JSON.parse(chkFile.stdout.trim()).ok === true, `§7b check accepts a valid .tt file (rc=${chkFile.status}, out=${chkFile.stdout})`);
      const badFile = join(mkTmp("taut_opus_bad_"), "Bad.tt");
      writeFileSync(badFile, "module Bad\nrealm shared\npub fn f(x: Int) -> Text = x\n");
      const chkBad = runCmd(bin, [...stdExtraArgs, "check", "--json", badFile], { cwd: opProj, env: shareEnv });
      check(chkBad.status !== 0 && JSON.parse(chkBad.stdout.trim()).diagnostics.some((d: any) => d.code === "TypeMismatch"),
        `§7b check reports errors in one .tt file (rc=${chkBad.status}, out=${chkBad.stdout})`);

      const chkSrc = runCmd(bin, [...stdExtraArgs, "check", "--json", join(opProj, "src")], { cwd: opProj, env: shareEnv });
      check(chkSrc.status !== 0 && JSON.parse(chkSrc.stdout.trim()).ok === false, `§7b check src/ dir fails closed (rc=${chkSrc.status}, out=${chkSrc.stdout})`);

      const audSrc = runCmd(bin, [...stdExtraArgs, "audit", "--json", join(opProj, "src")], { cwd: opProj, env: shareEnv });
      check(audSrc.status !== 0 && JSON.parse(audSrc.stdout.trim()).ok === false, `§7b audit src/ dir fails closed (rc=${audSrc.status}, out=${audSrc.stdout})`);

      // 7c. `tautc check --stdin` works on valid & invalid modules
      const stdinOk = spawnSync(bin, [...stdExtraArgs, "check", "--stdin"], {
        input: "module StdinDemo\nrealm shared\npub fn add1(x: Int) -> Int = x + 1\n",
        encoding: "utf8",
        env: shareEnv,
      });
      check(stdinOk.status === 0, `§7c check --stdin valid module exits 0 (rc=${stdinOk.status}, err=${stdinOk.stderr})`);

      const stdinBad = spawnSync(bin, [...stdExtraArgs, "check", "--stdin", "--json"], {
        input: "module StdinBad\nrealm shared\nimport Std.Resumability\npub fn copy(s: Text) -> Text = s\n",
        encoding: "utf8",
        env: shareEnv,
      });
      check(stdinBad.status !== 0, `§7c/7d check --stdin with Std.Resumability fails nonzero`);
      const sbJ = JSON.parse((stdinBad.stdout ?? "").trim());
      check(
        sbJ.ok === false &&
          sbJ.diagnostics?.some((d: { help?: string; docs?: string }) =>
            String(d.help).includes("NOT SHIPPED (1.0.0)") && d.docs === "tautc docs ssr.compiler_resumability",
          ),
        `§7d import Std.Resumability emits NOT SHIPPED (1.0.0) + tautc docs ssr.compiler_resumability: ${stdinBad.stdout}`,
      );

      // 7e. `Cannot call value of non-function type 'Never'` cascade suppression
      const neverProj = mkTmp("taut_opus_never_");
      writeFiles(neverProj, {
        "taut.toml": `[package]\nname = "never-casc"\nversion = "0.1.0"\n`,
        "src/App.tt": `module App\nrealm shared\nimport Core.Array\npub fn bad(xs: Array(Int)) -> Int = Array.size(xs)\n`,
      });
      const nevChk = runCmd(bin, [...stdExtraArgs, "check", "--json", neverProj], { env: shareEnv });
      const nevJ = JSON.parse(nevChk.stdout.trim());
      check(
        nevChk.status !== 0 &&
          !nevJ.diagnostics?.some((d: { message: string }) => d.message.includes("Cannot call value of non-function type 'Never'")),
        `§7e check --json suppresses Never non-function cascade: ${nevChk.stdout}`,
      );

      console.log(`  [§7] Opus P1-3/P1-6/P2-12/P3 CLI & diagnostic fixes (${engine}): OK`);
    }

    console.log(`\n[diff_disc_astra_fixes] (${engine}): ${passed}/${passed + failed} checks passed`);
    if (failed > 0) process.exit(1);
  } finally {
    for (const d of temps) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {}
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
