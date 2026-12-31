/**
 * Taut Anti-Drift & Isolated-Install Discovery Exit-Gate Runner (`run_discovery_gate.ts`)
 *
 * Works cleanly on BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/run_discovery_gate.ts [--bin <path-to-tautc>]
 *   node compiler/tests/run_discovery_gate.ts [--bin <path-to-tautc>]
 *
 * Verifies:
 *   §1. Reproducibility & anti-drift:
 *       - `std/build_manifest.ts --check` (108 files, 25 runtime_units, pinned SHA-256)
 *       - `docs/build_catalog.ts --check` (catalog/skill/CAPABILITIES.md + pinned `PINNED_CATALOG_SHA256`)
 *   §2. Byte / token budgets:
 *       - `share/taut/skill/SKILL.md <= 8,192 B` (8 KiB)
 *       - `CAPABILITIES.md <= 4,200 B`
 *       - Every topic in `share/taut/catalog/topics.tsv`: `topics/<id>.md <= max_bytes`
 *       - `tautc docs` root output `<= 2,000 B`
 *       - `tautc init` generated `AGENTS.md <= 2,800 B`
 *   §3. Isolated-install release smoke test (OUTSIDE the compiler repo!):
 *       - Packages an isolated SDK into `<tmp>/prefix` via `docs/package_release.ts`
 *       - Creates symlink `<tmp>/symlink-bin/tautc -> <tmp>/prefix/bin/tautc`
 *       - Strips `TAUT_STD_DIR`, `TAUT_HOME`, `TAUT_CATALOG_DIR` from env
 *       - Runs in an empty temp dir outside the checkout:
 *         * `tautc --help`, `tautc doctor --json`, `tautc spec --json`
 *         * `tautc docs`, `tautc docs "offline sync"`, `tautc docs "server rendered HTML"`,
 *           `tautc docs clipboard` (`SHIPPED`), `tautc docs hydration` (`SHIPPED`),
 *           `tautc docs Core.Array.filter Core.Array.find_index`, `tautc docs fullstack --example`
 *         * `tautc init my-fs --template fullstack` -> `fmt --check` -> `check` ->
 *           `verify --ci` -> `test` -> `build --js` (checking `_taut_artifacts.json`,
 *           `_taut_router.mjs`, `_taut_ssr.mjs`, `_taut_hydrate.mjs`, `.d.mts` with
 *           `Ssr`/`Block`/`__tautSsrMeta`)
 *         * `tautc add taut-ui-kit` & `tautc add taut-mcp` (transitive `taut-ai` + `taut.lock`)
 *           -> `tautc check --locked`
 *         * Corrupt `<prefix>/share/taut/catalog/index.tsv` -> `tautc docs` fails closed with
 *           `CatalogIntegrityError` while `tautc check` STILL succeeds!
 *         * Remove `<prefix>/share/taut/catalog` -> `tautc docs` fails closed with
 *           `CatalogUnavailable` (NOT empty results) while `tautc check` STILL succeeds!
 *   §4. All 6 Wave 1/2/GAP-022 discovery & hydration suites against the same binary:
 *       - `diff_disc_cli.ts`
 *       - `diff_disc_dts_stubs.ts`
 *       - `diff_disc_runtime_query.ts`
 *       - `diff_disc_wire_diag.ts`
 *       - `diff_disc_lsp.ts`
 *       - `diff_gap_022_hydrate.ts`
 *       - `diff_platform_hosts.ts`
 *   §5. Zero zombie `z3` and zero orphan test Chromium processes.
 */

import { countSolvers, countTestZ3 as countZombieZ3, countOrphanTestChromium } from "./helpers/process_leaks.ts";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const STD_DIR = resolve(REPO_ROOT, "std");

const BLOOD_DEFAULT = resolve(homedir(), ".blood/bin/blood");
const BLOOD_BIN = process.env.BLOOD_BIN
  ? process.env.BLOOD_BIN
  : existsSync(BLOOD_DEFAULT)
    ? BLOOD_DEFAULT
    : "blood";

const CHILD_ENV: NodeJS.ProcessEnv = BLOOD_BIN.includes("/")
  ? { ...process.env, PATH: `${dirname(BLOOD_BIN)}${delimiter}${process.env.PATH ?? ""}` }
  : { ...process.env };

const ENGINE = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun" : "node";

const MAX_AGENTS_BYTES = 2800;
const MAX_DOCS_ROOT_BYTES = 2000;
const MAX_SKILL_BYTES = 8192;
const MAX_CAPABILITIES_BYTES = 4200;
const EXPECTED_STD_FILES = 108;
const EXPECTED_RUNTIME_UNITS = 25;

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    failures.push(msg);
    console.error(`  FAIL: ${msg}`);
  }
}

function parseArgs(): { bin: string; skipSuites: boolean } {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  let skipSuites = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (a === "--skip-suites") {
      skipSuites = true;
    } else if (!a.startsWith("--") && !bin) {
      bin = resolve(a);
    }
  }
  return { bin, skipSuites };
}

function cleanIsolatedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...CHILD_ENV };
  delete env.TAUT_STD_DIR;
  delete env.TAUT_HOME;
  delete env.TAUT_CATALOG_DIR;
  return env;
}

function runCmd(
  cmd: string,
  args: string[],
  opts?: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number },
): { status: number; stdout: string; stderr: string; elapsedMs: number } {
  const t0 = performance.now();
  const r = spawnSync(cmd, args, {
    cwd: opts?.cwd ?? REPO_ROOT,
    env: opts?.env ?? CHILD_ENV,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: opts?.timeoutMs ?? 240_000,
  });
  const elapsedMs = performance.now() - t0;
  if (r.error) throw r.error;
  return {
    status: r.status ?? -1,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    elapsedMs,
  };
}

function walkTtFiles(dir: string): string[] {
  const out: string[] = [];
  const rec = (cur: string): void => {
    for (const ent of readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = join(cur, ent.name);
      if (ent.isDirectory()) rec(abs);
      else if (ent.isFile() && ent.name.endsWith(".tt")) out.push(abs);
    }
  };
  if (existsSync(dir)) rec(dir);
  return out;
}

function main(): void {
  const tAll = performance.now();
  const { bin: argBin, skipSuites } = parseArgs();
  const scratch = mkdtempSync(join(tmpdir(), "taut_discovery_gate_"));
  let builtTempBin = false;
  let binPath = argBin;

  console.log(`=== Taut Discovery & Isolated-Install Gate (${ENGINE}) ===`);

  try {
    if (!binPath || !existsSync(binPath)) {
      binPath = join(scratch, "tautc_release");
      builtTempBin = true;
      const br = runCmd(
        BLOOD_BIN,
        ["build", "--release", "--opt", "3", "--lto", "thin", "-o", binPath, "taut_driver.main"],
        { cwd: COMPILER_DIR, timeoutMs: 300_000 },
      );
      check(
        br.status === 0 && existsSync(binPath),
        `build release tautc failed (rc=${br.status}): ${br.stderr.slice(0, 400)}`,
      );
      if (br.status !== 0) {
        process.exit(1);
      }
      console.log(`  [BUILD] Built temporary release binary (${Math.round(br.elapsedMs)} ms)`);
    }

    // =========================================================================
    // §1. Anti-Drift & Reproducibility (`std/build_manifest.ts --check` &
    //     `docs/build_catalog.ts --check`)
    // =========================================================================
    let expectedStdSha = "";
    let expectedCatalogSha = "";
    {
      const mChk = runCmd(process.execPath, [join(STD_DIR, "build_manifest.ts"), "--check"], {
        cwd: REPO_ROOT,
      });
      check(mChk.status === 0, `§1a std/build_manifest.ts --check failed: ${mChk.stdout}\n${mChk.stderr}`);
      if (mChk.status === 0) {
        const mj = JSON.parse(mChk.stdout.trim());
        expectedStdSha = mj.manifest_sha256;
        check(
          mj.status === "OK" &&
            mj.files === EXPECTED_STD_FILES &&
            mj.runtime_units === EXPECTED_RUNTIME_UNITS &&
            /^[0-9a-f]{64}$/.test(expectedStdSha),
          `§1a std manifest check unexpected output: ${mChk.stdout.trim()}`,
        );
      }

      const cChk = runCmd(process.execPath, [join(REPO_ROOT, "docs/build_catalog.ts"), "--check"], {
        cwd: REPO_ROOT,
      });
      check(cChk.status === 0, `§1b docs/build_catalog.ts --check failed: ${cChk.stdout}\n${cChk.stderr}`);
      if (cChk.status === 0) {
        const cj = JSON.parse(cChk.stdout.trim());
        expectedCatalogSha = cj.catalog_sha256;
        check(
          cj.status === "OK" &&
            cj.std_sha256 === expectedStdSha &&
            /^[0-9a-f]{64}$/.test(expectedCatalogSha),
          `§1b catalog check mismatch: std=${cj.std_sha256} expected=${expectedStdSha}`,
        );
      }
      console.log(
        `  [§1] Anti-drift reproducibility OK (std=${expectedStdSha.slice(0, 12)}…, catalog=${expectedCatalogSha.slice(0, 12)}…)`,
      );
    }

    // =========================================================================
    // §2. Byte / Token Budgets (SKILL.md, CAPABILITIES.md, topics/*.md)
    // =========================================================================
    {
      const skillBytes = readFileSync(join(REPO_ROOT, "share/taut/skill/SKILL.md")).byteLength;
      check(
        skillBytes > 0 && skillBytes <= MAX_SKILL_BYTES,
        `§2a SKILL.md byte budget: ${skillBytes} B <= ${MAX_SKILL_BYTES} B`,
      );

      const capBytes = readFileSync(join(REPO_ROOT, "CAPABILITIES.md")).byteLength;
      check(
        capBytes > 0 && capBytes <= MAX_CAPABILITIES_BYTES,
        `§2b CAPABILITIES.md byte budget: ${capBytes} B <= ${MAX_CAPABILITIES_BYTES} B`,
      );

      const topicsTsv = readFileSync(join(REPO_ROOT, "share/taut/catalog/topics.tsv"), "utf8");
      let topicsChecked = 0;
      for (const line of topicsTsv.split(/\r?\n/)) {
        if (!line.trim() || line.startsWith("#")) continue;
        const [id, maxStr] = line.split("\t");
        const maxB = Number(maxStr);
        const topicFile = join(REPO_ROOT, "share/taut/catalog/topics", `${id}.md`);
        check(existsSync(topicFile), `§2c missing catalog topic file topics/${id}.md`);
        if (existsSync(topicFile)) {
          const b = readFileSync(topicFile).byteLength;
          check(b > 0 && b <= maxB, `§2c topic '${id}' exceeds budget: ${b} B > ${maxB} B`);
          topicsChecked++;
        }
      }
      check(topicsChecked >= 13, `§2c expected >= 13 catalog topics, checked ${topicsChecked}`);
      console.log(
        `  [§2] Budgets OK (SKILL.md=${skillBytes} B, CAPABILITIES.md=${capBytes} B, ${topicsChecked} topics)`,
      );
    }

    // =========================================================================
    // §3. Isolated-Install Release Smoke Test (OUTSIDE compiler checkout!)
    // =========================================================================
    {
      const prefix = join(scratch, "sdk-prefix");
      const pkgRun = runCmd(
        process.execPath,
        [join(REPO_ROOT, "docs/package_release.ts"), "--bin", binPath, "--out", prefix, "--force"],
        { cwd: REPO_ROOT },
      );
      check(
        pkgRun.status === 0,
        `§3a docs/package_release.ts failed (rc=${pkgRun.status}): ${pkgRun.stdout}\n${pkgRun.stderr}`,
      );
      if (pkgRun.status === 0) {
        const pj = JSON.parse(pkgRun.stdout.trim());
        check(
          pj.status === "PACKAGED" &&
            pj.std_sha256 === expectedStdSha &&
            pj.catalog_sha256 === expectedCatalogSha &&
            pj.std_files_verified === EXPECTED_STD_FILES &&
            pj.packages_count === 21,
          `§3a packaged release metadata mismatch: ${pkgRun.stdout.trim()}`,
        );
      }

      // Create symlink `<tmpdir>/bin/tautc -> <prefix>/bin/tautc`
      const symBinDir = join(scratch, "bin");
      mkdirSync(symBinDir, { recursive: true });
      const symTautc = join(symBinDir, "tautc");
      symlinkSync(join(prefix, "bin/tautc"), symTautc);

      // Empty temp workspace strictly outside the compiler repo
      const emptyCwd = join(scratch, "empty-cwd");
      mkdirSync(emptyCwd, { recursive: true });
      const isoEnv = cleanIsolatedEnv();

      // 3b. --help, doctor --json, spec --json
      const hRes = runCmd(symTautc, ["--help"], { cwd: emptyCwd, env: isoEnv });
      check(
        hRes.status === 0 && hRes.stdout.includes("tautc docs") && !hRes.stdout.includes("__diff-"),
        `§3b isolated tautc --help failed: ${hRes.stderr}`,
      );

      const docRes = runCmd(symTautc, ["doctor", "--json"], { cwd: emptyCwd, env: isoEnv });
      check(docRes.status === 0, `§3b isolated tautc doctor --json failed: ${docRes.stderr}\n${docRes.stdout}`);
      if (docRes.status === 0) {
        const dj = JSON.parse(docRes.stdout.trim());
        const realPrefix = realpathSync(prefix);
        check(
          dj.ok === true &&
            dj.executable?.realpath === join(realPrefix, "bin/tautc") &&
            dj.std?.status === "ok" &&
            dj.std?.pinned === true &&
            dj.std?.path === join(realPrefix, "std") &&
            dj.share?.catalog?.available === true &&
            dj.share?.packages?.available === true &&
            dj.share?.skill?.available === true,
          `§3b isolated doctor --json fields invalid: ${docRes.stdout.trim()}`,
        );
      }

      const specRes = runCmd(symTautc, ["spec", "--json"], { cwd: emptyCwd, env: isoEnv });
      check(specRes.status === 0, `§3b isolated tautc spec --json failed: ${specRes.stderr}`);
      if (specRes.status === 0) {
        const sj = JSON.parse(specRes.stdout.trim());
        check(
          sj.std_sha256 === expectedStdSha && sj.catalog?.available === true,
          `§3b isolated spec --json mismatch: std=${sj.std_sha256} catalog=${JSON.stringify(sj.catalog)}`,
        );
      }

      // 3c. Offline `tautc docs` queries from isolated symlinked install
      const dRoot = runCmd(symTautc, ["docs"], { cwd: emptyCwd, env: isoEnv });
      const dRootBytes = Buffer.byteLength(dRoot.stdout, "utf8");
      check(
        dRoot.status === 0 && dRoot.stdout.includes("Taut Capability Map") && dRootBytes <= MAX_DOCS_ROOT_BYTES,
        `§3c isolated tautc docs root failed or exceeded ${MAX_DOCS_ROOT_BYTES} B (rc=${dRoot.status}, bytes=${dRootBytes})`,
      );

      const dSync = runCmd(symTautc, ["docs", "offline sync"], { cwd: emptyCwd, env: isoEnv });
      check(
        dSync.status === 0 && (dSync.stdout.includes("taut-local") || dSync.stdout.includes("Std.Ui.Storage")),
        `§3c docs "offline sync" missed storage/taut-local:\n${dSync.stdout}`,
      );

      const dSsr = runCmd(symTautc, ["docs", "server rendered HTML"], { cwd: emptyCwd, env: isoEnv });
      check(
        dSsr.status === 0 && (dSsr.stdout.includes("viewSsr") || dSsr.stdout.includes("renderToString")),
        `§3c docs "server rendered HTML" missed SSR:\n${dSsr.stdout}`,
      );

      const dClip = runCmd(symTautc, ["docs", "clipboard"], { cwd: emptyCwd, env: isoEnv });
      check(
        dClip.status === 0 && dClip.stdout.includes("Std.Clipboard") && !dClip.stdout.includes("NOT SHIPPED"),
        `§3c docs clipboard must report Std.Clipboard:\n${dClip.stdout}`,
      );

      for (const [alias, expected] of [
        ["window.history", "Std.Router"], ["indexeddb", "Std.Storage"],
        ["ssr page", "Std.HttpServer.GetRoute"], ["csv download", "Std.HttpServer.TextResponse"],
      ]) {
        const item = runCmd(symTautc, ["docs", alias], { cwd: emptyCwd, env: isoEnv });
        check(item.status === 0 && item.stdout.includes(expected), "docs " + alias + " missing " + expected);
      }
      const dHyd = runCmd(symTautc, ["docs", "hydration"], { cwd: emptyCwd, env: isoEnv });
      check(
        dHyd.status === 0 && dHyd.stdout.includes("hydrateDirect") && !dHyd.stdout.includes("NOT SHIPPED"),
        `§3c docs hydration must report SHIPPED (GAP-022 fixed):\n${dHyd.stdout}`,
      );

      const dMulti = runCmd(symTautc, ["docs", "Core.Array.filter", "Core.Array.find_index"], {
        cwd: emptyCwd,
        env: isoEnv,
      });
      check(
        dMulti.status === 0 &&
          dMulti.stdout.includes("Core.Array.filter") &&
          dMulti.stdout.includes("Core.Array.find_index"),
        `§3c multi-ID docs failed:\n${dMulti.stdout}`,
      );

      const dEx = runCmd(symTautc, ["docs", "fullstack", "--example"], { cwd: emptyCwd, env: isoEnv });
      check(
        dEx.status === 0 && dEx.stdout.includes("hydrateDirect") && dEx.stdout.includes("createSsrResponse"),
        `§3c docs fullstack --example failed:\n${dEx.stdout.slice(0, 300)}`,
      );

      // 3d. Fullstack vertical slice: init -> fmt --check -> check -> verify --ci -> test -> build --js
      const fsProj = join(emptyCwd, "my-fs");
      const initR = runCmd(symTautc, ["init", fsProj, "--template", "fullstack"], {
        cwd: emptyCwd,
        env: isoEnv,
      });
      check(initR.status === 0, `§3d init --template fullstack failed: ${initR.stderr}\n${initR.stdout}`);
      const agentsPath = join(fsProj, "AGENTS.md");
      check(existsSync(agentsPath), `§3d fullstack AGENTS.md created`);
      if (existsSync(agentsPath)) {
        const agRaw = readFileSync(agentsPath, "utf8");
        const agBytes = Buffer.byteLength(agRaw, "utf8");
        check(agBytes > 0 && agBytes <= MAX_AGENTS_BYTES, `§3d AGENTS.md budget: ${agBytes} B <= ${MAX_AGENTS_BYTES} B`);
        check(
          !agRaw.includes("Text.len(") &&
            agRaw.includes("Text.utf16_len") &&
            agRaw.includes("Array.fold(xs, init:") &&
            !agRaw.includes("21 packages"),
          `§3d AGENTS.md contains stale/invalid Taut snippet`,
        );
        // Compile a Taut module exercising the exact idioms taught in AGENTS.md
        const snipDir = join(emptyCwd, "agents-snip-check");
        mkdirSync(join(snipDir, "src/Snip"), { recursive: true });
        writeFileSync(
          join(snipDir, "taut.toml"),
          `[package]\nname = "agents-snip"\nversion = "0.1.0"\n`,
          "utf8",
        );
        writeFileSync(
          join(snipDir, "src/Snip/Idioms.tt"),
          [
            "module Snip.Idioms",
            "realm shared",
            "import Core.Array",
            "import Core.Text",
            "pub fn check_idioms(s: Text, xs: Array(Int)) -> Int = {",
            "  let n = Text.utf16_len(s) + Text.scalar_count(s)",
            "  let ys = Array.push(xs, value: n)",
            "  Array.fold(ys, init: 0, step: fn(acc: Int, x: Int) => acc + x)",
            "}",
            "",
          ].join("\n"),
          "utf8",
        );
        const snipChk = runCmd(symTautc, ["check", snipDir], { cwd: emptyCwd, env: isoEnv });
        check(snipChk.status === 0, `§3d AGENTS.md idioms compile check failed: ${snipChk.stderr}\n${snipChk.stdout}`);
      }
      check(existsSync(join(fsProj, "CLAUDE.md")), `§3d fullstack CLAUDE.md created`);

      const fsTtFiles = walkTtFiles(join(fsProj, "src"));
      check(fsTtFiles.length === 6, `§3d fullstack generated 6 .tt modules (got ${fsTtFiles.length})`);
      for (const tt of fsTtFiles) {
        const fr = runCmd(symTautc, ["fmt", "--check", tt], { cwd: fsProj, env: isoEnv });
        check(fr.status === 0, `§3d fmt --check failed on ${tt}: ${fr.stderr}\n${fr.stdout}`);
      }

      const chkR = runCmd(symTautc, ["check", fsProj], { cwd: emptyCwd, env: isoEnv });
      check(chkR.status === 0, `§3d fullstack check failed: ${chkR.stderr}\n${chkR.stdout}`);

      const lockR = runCmd(symTautc, ["lock", fsProj], { cwd: emptyCwd, env: isoEnv });
      check(lockR.status === 0, `§3d fullstack lock failed: ${lockR.stderr}\n${lockR.stdout}`);
      const verR = runCmd(symTautc, ["verify", "--ci", fsProj], { cwd: emptyCwd, env: isoEnv });
      check(verR.status === 0, `§3d fullstack verify --ci failed: ${verR.stderr}\n${verR.stdout}`);

      const tstR = runCmd(symTautc, ["test", fsProj], { cwd: emptyCwd, env: isoEnv });
      check(tstR.status === 0, `§3d fullstack test failed: ${tstR.stderr}\n${tstR.stdout}`);

      const bldR = runCmd(symTautc, ["build", "--js", fsProj], { cwd: emptyCwd, env: isoEnv });
      check(bldR.status === 0, `§3d fullstack build --js failed: ${bldR.stderr}\n${bldR.stdout}`);

      const distDir = join(fsProj, "dist");
      for (const reqFile of [
        "_taut_artifacts.json",
        "_taut_router.mjs",
        "_taut_ssr.mjs",
        "_taut_hydrate.mjs",
        "MyFs.View.d.mts",
      ]) {
        check(existsSync(join(distDir, reqFile)), `§3d fullstack build missing dist/${reqFile}`);
      }
      const viewDtsPath = join(distDir, "MyFs.View.d.mts");
      if (existsSync(viewDtsPath)) {
        const viewDts = readFileSync(viewDtsPath, "utf8");
        check(
          viewDts.includes("app_viewSsr") && viewDts.includes("app_viewBlock") && viewDts.includes("__tautSsrMeta"),
          `§3d MyFs.View.d.mts missing Ssr/Block/__tautSsrMeta:\n${viewDts}`,
        );
      }

      // 3e. `tautc add taut-ui-kit` & `tautc add taut-mcp` (transitive `taut-ai` + `taut.lock`) -> `check --locked`
      const addUi = runCmd(symTautc, ["add", "taut-ui-kit", "--project", fsProj], {
        cwd: emptyCwd,
        env: isoEnv,
      });
      check(addUi.status === 0, `§3e add taut-ui-kit failed: ${addUi.stderr}\n${addUi.stdout}`);

      const addMcp = runCmd(symTautc, ["add", "taut-mcp", "--project", fsProj], {
        cwd: emptyCwd,
        env: isoEnv,
      });
      check(addMcp.status === 0, `§3e add taut-mcp failed: ${addMcp.stderr}\n${addMcp.stdout}`);
      check(
        existsSync(join(fsProj, ".taut/vendor/taut-ui-kit/taut.toml")) &&
          existsSync(join(fsProj, ".taut/vendor/taut-mcp/taut.toml")) &&
          existsSync(join(fsProj, ".taut/vendor/taut-ai/taut.toml")) &&
          existsSync(join(fsProj, "taut.lock")),
        `§3e vendored taut-ui-kit, taut-mcp, transitive taut-ai, and taut.lock present`,
      );

      const lockedChk = runCmd(symTautc, ["check", "--locked", fsProj], {
        cwd: emptyCwd,
        env: isoEnv,
      });
      check(lockedChk.status === 0, `§3e tautc check --locked failed: ${lockedChk.stderr}\n${lockedChk.stdout}`);

      // 3f. Corrupt `share/taut/catalog/index.tsv` -> `docs` fails closed with `CatalogIntegrityError`,
      //     while `tautc check` STILL succeeds!
      const catIndex = join(prefix, "share/taut/catalog/index.tsv");
      writeFileSync(catIndex, readFileSync(catIndex, "utf8") + "\n# corrupted\n", "utf8");

      const badDocs = runCmd(symTautc, ["docs"], { cwd: emptyCwd, env: isoEnv });
      const badDocsComb = `${badDocs.stdout}\n${badDocs.stderr}`;
      check(
        badDocs.status !== 0 && badDocsComb.includes("CatalogIntegrityError"),
        `§3f corrupted catalog must fail closed with CatalogIntegrityError (rc=${badDocs.status}): ${badDocsComb}`,
      );

      const badDocsJson = runCmd(symTautc, ["docs", "--json"], { cwd: emptyCwd, env: isoEnv });
      check(
        badDocsJson.status !== 0 && badDocsJson.stdout.includes("CatalogIntegrityError"),
        `§3f corrupted catalog --json must fail closed with CatalogIntegrityError: ${badDocsJson.stdout}`,
      );

      const chkAfterCorrupt = runCmd(symTautc, ["check", fsProj], { cwd: emptyCwd, env: isoEnv });
      check(
        chkAfterCorrupt.status === 0,
        `§3f tautc check must STILL succeed when catalog is corrupted: ${chkAfterCorrupt.stderr}`,
      );

      // 3g. Remove `share/taut/catalog` -> `docs` fails closed with `CatalogUnavailable` (NOT empty results!),
      //     while `tautc check` STILL succeeds!
      rmSync(join(prefix, "share/taut/catalog"), { recursive: true, force: true });

      const missDocs = runCmd(symTautc, ["docs"], { cwd: emptyCwd, env: isoEnv });
      const missDocsComb = `${missDocs.stdout}\n${missDocs.stderr}`;
      check(
        missDocs.status !== 0 && missDocsComb.includes("CatalogUnavailable"),
        `§3g removed catalog must fail closed with CatalogUnavailable (rc=${missDocs.status}): ${missDocsComb}`,
      );

      const missDocsSearch = runCmd(symTautc, ["docs", "offline sync", "--json"], {
        cwd: emptyCwd,
        env: isoEnv,
      });
      check(
        missDocsSearch.status !== 0 &&
          missDocsSearch.stdout.includes("CatalogUnavailable") &&
          !missDocsSearch.stdout.includes('"hits":[]'),
        `§3g removed catalog search must return CatalogUnavailable, NOT empty results: ${missDocsSearch.stdout}`,
      );

      const chkAfterRemove = runCmd(symTautc, ["check", fsProj], { cwd: emptyCwd, env: isoEnv });
      check(
        chkAfterRemove.status === 0,
        `§3g tautc check must STILL succeed when catalog is missing: ${chkAfterRemove.stderr}`,
      );

      console.log(`  [§3] Isolated-install SDK smoke test (symlink + fullstack + add + tamper/missing catalog): OK`);
    }

    // =========================================================================
    // §4. All 6 Discovery & Hydration Suites on active engine
    // =========================================================================
    if (!skipSuites) {
      const suites = [
        "diff_disc_cli.ts",
        "diff_disc_dts_stubs.ts",
        "diff_disc_runtime_query.ts",
        "diff_disc_wire_diag.ts",
        "diff_disc_lsp.ts",
        "diff_disc_astra_fixes.ts",
        "diff_gap_022_hydrate.ts",
        "diff_platform_hosts.ts",
      ];
      for (const s of suites) {
        const script = join(THIS_DIR, s);
        const args = ENGINE === "bun" ? ["run", script, "--bin", binPath] : [script, "--bin", binPath];
        const sr = runCmd(process.execPath, args, { cwd: REPO_ROOT, timeoutMs: 300_000 });
        const lastLine = (sr.stdout.trim().split("\n").pop() ?? "").trim();
        check(
          sr.status === 0,
          `§4 suite ${s} failed on ${ENGINE} (rc=${sr.status}): ${(sr.stderr || sr.stdout).trim().slice(-300)}`,
        );
        console.log(
          `  [§4] ${sr.status === 0 ? "PASS" : "FAIL"} ${s.padEnd(32)} (${Math.round(sr.elapsedMs)} ms) ${lastLine}`,
        );
      }
    }

    // =========================================================================
    // §5. Process Hygiene
    // =========================================================================
    const zombies = countZombieZ3();
    const tree = "10 1 10 node\n11 10 10 tautc\n12 11 10 /bin/z3\n13 1 10 (z3)\n" +
      "20 1 20 bun\n21 20 20 z3\n22 1 20 z3\n23 10 10 notz3";
    check(countSolvers(tree, 10) === 2 && countSolvers(tree, 11) === 1 && countSolvers(tree, 99) === 0,
      "§5 solver counts exclude unrelated parallel runs");
    const orphans = countOrphanTestChromium();
    check(zombies === 0, `§5 zombieZ3=${zombies} (expected 0)`);
    check(orphans === 0, `§5 orphanChromium=${orphans} (expected 0)`);

    const totalMs = Math.round(performance.now() - tAll);
    const summary = {
      status: failed === 0 ? "PASS" : "FAIL",
      engine: ENGINE,
      passed,
      failed,
      std_sha256: expectedStdSha,
      catalog_sha256: expectedCatalogSha,
      zombieZ3: zombies,
      orphanChromium: orphans,
      elapsedMs: totalMs,
    };
    console.log(JSON.stringify(summary));
    if (failed > 0) {
      console.error(`\nDISCOVERY GATE FAILED (${failed} failures):`);
      for (const f of failures) console.error(`  - ${f}`);
      process.exit(1);
    }
  } finally {
    if (builtTempBin && existsSync(binPath)) rmSync(binPath, { force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
}

main();
