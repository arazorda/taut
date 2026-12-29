/**
 * Wave 2 — CLI Integration & Driver-Layer Teaching Diagnostics Verification Suite
 * (`compiler/tests/diff_disc_wire_diag.ts`)
 *
 * Dual-engine safe on BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_disc_wire_diag.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_disc_wire_diag.ts --bin <path-to-tautc>
 *
 * Exercises:
 *   §1. `tautc docs` (root map, quoted phrase search, `-s` search, multi-ID lookup,
 *       `SHIPPED` clipboard, `--json`) + `tautc spec --json` (`catalog.available: true`)
 *   §2. `tautc skill path [--json]` & `tautc tool path <taut-devtools|taut-import-openapi> [--json]`
 *   §3. `tautc add taut-ui-kit` & `tautc add taut-mcp` (transitive `taut-ai` vendoring,
 *       `taut.lock`, `tautc check --locked`), `--dry-run --json`, modified-file overwrite refusal
 *   §4. `tautc init --template fullstack` (`AGENTS.md`/`CLAUDE.md`, `--agents` idempotent refresh
 *       preserving user text, `--no-agent-files`, `tautc init --help` flags, `tautc build --js`
 *       materializing `[build] runtime_units` + human host-surface summary)
 *   §5. `tautc query --emitted` (pre-build AST-predicted & post-build `_taut_artifacts.json`,
 *       human + `--json`) & `tautc build --js --runtime-unit router --runtime-unit storage`
 *   §6. Driver-layer teaching diagnostics (`Array.size`, `Array.reduce`, `Array.findIndex`,
 *       `Array.includes`, `Text.len`, `Dialog`/`Modal`/`Toast`, typo `Array.fliter`,
 *       `<error>` cascade suppression) in BOTH human & `--json` across `check`, `build`, `test`,
 *       AND verifies `__diff-typecheck` stays 100% unenriched (Phase 0 parity).
 */

import { spawnSync } from "node:child_process";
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
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");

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

function runCmd(
  cmd: string,
  args: string[],
  opts?: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string },
): { status: number; stdout: string; stderr: string } {
  const r = spawnSync(cmd, args, {
    cwd: opts?.cwd ?? REPO_ROOT,
    env: opts?.env ?? process.env,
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

function prepareStdArgs(): string[] {
  const pinCheck = runCmd(process.execPath, [join(STD_DIR, "build_manifest.ts"), "--check"], {
    cwd: REPO_ROOT,
  });
  if (pinCheck.status === 0) {
    return ["--std-dir", STD_DIR];
  }
  const tmpStd = mkTmp("taut_w2_std_");
  cpSync(STD_DIR, tmpStd, { recursive: true });
  const gen = runCmd(process.execPath, [join(STD_DIR, "build_manifest.ts"), "--dir", tmpStd], {
    cwd: REPO_ROOT,
  });
  assert(gen.status === 0, `std/build_manifest.ts --dir failed:\n${gen.stdout}\n${gen.stderr}`);
  return ["--std-dir", tmpStd, "--allow-unpinned-std"];
}

function main(): void {
  const bin = parseBin();
  const engine = engineName();
  const stdArgs = prepareStdArgs();
  const shareEnv: NodeJS.ProcessEnv = { ...process.env, TAUT_HOME: REPO_ROOT };

  console.log(`=== Wave 2 CLI Integration & Teaching Diagnostics (${engine}, bin=${bin}) ===`);

  try {
    // =========================================================================
    // §1. `tautc docs` + `tautc spec --json` (`catalog.available: true`)
    // =========================================================================
    {
      const dRoot = runCmd(bin, ["docs"], { env: shareEnv });
      check(dRoot.status === 0, `§1a tautc docs exited ${dRoot.status}: ${dRoot.stderr}`);
      check(dRoot.stdout.includes("Taut Capability Map"), `§1a docs root map title present`);
      check(Buffer.byteLength(dRoot.stdout, "utf8") <= 2000, `§1a docs root map <= 2000 B (got ${Buffer.byteLength(dRoot.stdout, "utf8")})`);

      const dRootJson = runCmd(bin, ["docs", "--json"], { env: shareEnv });
      check(dRootJson.status === 0, `§1b tautc docs --json exited ${dRootJson.status}: ${dRootJson.stderr}`);
      const rootJ = JSON.parse(dRootJson.stdout.trim());
      check(rootJ.ok === true && rootJ.mode === "root" && rootJ.entry_count > 100 && Array.isArray(rootJ.topics) && rootJ.topics.length >= 10, `§1b docs --json root valid: entry_count=${rootJ.entry_count}`);

      const dSync = runCmd(bin, ["docs", "offline sync"], { env: shareEnv });
      check(dSync.status === 0, `§1c tautc docs "offline sync" exited ${dSync.status}: ${dSync.stderr}`);
      check(dSync.stdout.includes("taut-local") || dSync.stdout.includes("Std.Ui.Storage"), `§1c docs "offline sync" finds offline sync/storage: ${dSync.stdout.slice(0, 240)}`);

      const dQueue = runCmd(bin, ["docs", "-s", "offline queue", "--json"], { env: shareEnv });
      check(dQueue.status === 0, `§1d tautc docs -s "offline queue" --json exited ${dQueue.status}: ${dQueue.stderr}`);
      const qJ = JSON.parse(dQueue.stdout.trim());
      check(
        qJ.ok === true &&
          qJ.mode === "search" &&
          Array.isArray(qJ.hits) &&
          qJ.hits.length > 0 &&
          qJ.hits.some((h: { id: string }) => h.id.includes("Storage") || h.id.includes("taut-local")),
        `§1d docs -s "offline queue" hits storage/taut-local: ${JSON.stringify(qJ.hits?.map((h: { id: string }) => h.id))}`,
      );

      const dMulti = runCmd(bin, ["docs", "Core.Array.filter", "Core.Array.find_index"], { env: shareEnv });
      check(dMulti.status === 0, `§1e multi-ID docs exited ${dMulti.status}: ${dMulti.stderr}`);
      check(dMulti.stdout.includes("Core.Array.filter") && dMulti.stdout.includes("Core.Array.find_index"), `§1e multi-ID output contains both Core.Array.filter and Core.Array.find_index`);

      const dMultiJ = runCmd(bin, ["docs", "Core.Array.filter", "Core.Array.find_index", "--json"], { env: shareEnv });
      check(dMultiJ.status === 0, `§1e multi-ID --json exited ${dMultiJ.status}`);
      const mJ = JSON.parse(dMultiJ.stdout.trim());
      check(
        mJ.ok === true &&
          mJ.mode === "multi_lookup" &&
          Array.isArray(mJ.results) &&
          mJ.results.length === 2 &&
          mJ.results[0].found === true &&
          mJ.results[1].found === true,
        `§1e multi-ID --json resolved both IDs`,
      );

      const dClip = runCmd(bin, ["docs", "clipboard"], { env: shareEnv });
      check(dClip.status === 0, `§1f tautc docs clipboard exited ${dClip.status}: ${dClip.stderr}`);
      check(dClip.stdout.includes("Std.Clipboard") && !dClip.stdout.includes("NOT SHIPPED"), `§1f tautc docs clipboard lists Std.Clipboard:\n${dClip.stdout}`);

      const specRes = runCmd(bin, ["spec", "--json"], { env: shareEnv });
      check(specRes.status === 0, `§1g tautc spec --json exited ${specRes.status}`);
      const specJ = JSON.parse(specRes.stdout.trim());
      check(specJ.catalog?.available === true, `§1g spec --json reports catalog.available=true: ${JSON.stringify(specJ.catalog)}`);

      console.log(`  [§1] tautc docs + spec --json catalog.available (${engine}): OK`);
    }

    // =========================================================================
    // §2. `tautc skill path` & `tautc tool path`
    // =========================================================================
    {
      const sk = runCmd(bin, ["skill", "path"], { env: shareEnv });
      check(sk.status === 0 && sk.stdout.includes("SKILL.md"), `§2a tautc skill path ok: ${sk.stdout}`);

      const skJ = runCmd(bin, ["skill", "path", "--json"], { env: shareEnv });
      check(skJ.status === 0, `§2b tautc skill path --json exited ${skJ.status}`);
      const sj = JSON.parse(skJ.stdout.trim());
      check(sj.ok === true && typeof sj.path === "string" && existsSync(sj.path), `§2b skill path exists on disk: ${sj.path}`);

      const tl = runCmd(bin, ["tool", "path", "taut-devtools"], { env: shareEnv });
      check(tl.status === 0 && tl.stdout.includes("mcp_server.mjs"), `§2c tautc tool path taut-devtools ok: ${tl.stdout}`);

      const tlJ = runCmd(bin, ["tool", "path", "taut-devtools", "--json"], { env: shareEnv });
      check(tlJ.status === 0, `§2d tautc tool path taut-devtools --json exited ${tlJ.status}`);
      const tj = JSON.parse(tlJ.stdout.trim());
      check(
        tj.ok === true &&
          tj.tool === "taut-devtools" &&
          Array.isArray(tj.entrypoints) &&
          tj.entrypoints.some((p: string) => p.endsWith("mcp_server.mjs") && existsSync(p)),
        `§2d tool path JSON lists existing mcp_server.mjs: ${JSON.stringify(tj)}`,
      );

      const tlOapi = runCmd(bin, ["tool", "path", "taut-import-openapi", "--json"], { env: shareEnv });
      check(tlOapi.status === 0, `§2e tautc tool path taut-import-openapi --json ok`);

      console.log(`  [§2] tautc skill path & tautc tool path (${engine}): OK`);
    }

    // =========================================================================
    // §3. `tautc add taut-ui-kit` & `tautc add taut-mcp` (transitive `taut-ai`
    //     + `taut.lock` + `check --locked` + `--dry-run --json` + overwrite refusal)
    // =========================================================================
    {
      const addProj = mkTmp("taut_w2_add_");
      const initR = runCmd(bin, ["init", addProj, "--name", "vendor-demo", "--template", "core"], { env: shareEnv });
      check(initR.status === 0, `§3a init for add test ok: ${initR.stderr}`);

      // Dry-run JSON makes zero disk changes
      const dryR = runCmd(bin, ["add", "taut-ui-kit", "--dry-run", "--json", "--project", addProj], { env: shareEnv });
      check(dryR.status === 0, `§3b add taut-ui-kit --dry-run --json exited ${dryR.status}: ${dryR.stderr}\n${dryR.stdout}`);
      const dryJ = JSON.parse(dryR.stdout.trim());
      check(
        dryJ.ok === true &&
          dryJ.dry_run === true &&
          dryJ.taut_toml_updated === false &&
          dryJ.lockfile_updated === false &&
          !existsSync(join(addProj, ".taut/vendor/taut-ui-kit")),
        `§3b dry-run wrote nothing: ${dryR.stdout}`,
      );

      // Actual add taut-ui-kit
      const addUi = runCmd(bin, ["add", "taut-ui-kit", "--project", addProj], { env: shareEnv });
      check(addUi.status === 0, `§3c add taut-ui-kit exited ${addUi.status}: ${addUi.stderr}\n${addUi.stdout}`);
      check(existsSync(join(addProj, ".taut/vendor/taut-ui-kit/taut.toml")), `§3c vendored .taut/vendor/taut-ui-kit`);
      check(existsSync(join(addProj, "taut.lock")), `§3c generated taut.lock`);

      // Add taut-mcp -> must transitively vendor taut-ai AND update taut.lock
      const addMcp = runCmd(bin, ["add", "taut-mcp", "--json", "--project", addProj], { env: shareEnv });
      check(addMcp.status === 0, `§3d add taut-mcp --json exited ${addMcp.status}: ${addMcp.stderr}\n${addMcp.stdout}`);
      const mcpJ = JSON.parse(addMcp.stdout.trim());
      check(
        mcpJ.ok === true &&
          mcpJ.lockfile_updated === true &&
          existsSync(join(addProj, ".taut/vendor/taut-mcp/taut.toml")) &&
          existsSync(join(addProj, ".taut/vendor/taut-ai/taut.toml")) &&
          Array.isArray(mcpJ.vendored) &&
          mcpJ.vendored.some((v: { name: string }) => v.name === "taut-ai") &&
          mcpJ.vendored.some((v: { name: string }) => v.name === "taut-mcp"),
        `§3d taut-mcp transitively vendored taut-ai + updated taut.lock: ${addMcp.stdout}`,
      );

      // Verify `tautc check --locked` passes on the project using vendored packages!
      writeFiles(addProj, {
        "src/App/UseVendored.tt": `module App.UseVendored
level L1
realm server

import UiKit.Dialog
import TautMcp.Protocol

pub fn check_dialog() -> Bool = {
  let d = UiKit.Dialog.initial()
  !UiKit.Dialog.is_open(d)
}
`,
      });
      const chkLocked = runCmd(bin, ["check", ...stdArgs, "--locked", addProj], { env: shareEnv });
      check(chkLocked.status === 0, `§3e tautc check --locked failed (rc=${chkLocked.status}): ${chkLocked.stderr}\n${chkLocked.stdout}`);

      // Idempotent re-run succeeds cleanly
      const addAgain = runCmd(bin, ["add", "taut-ui-kit", "--json", "--project", addProj], { env: shareEnv });
      check(addAgain.status === 0, `§3f idempotent re-add succeeded`);
      const againJ = JSON.parse(addAgain.stdout.trim());
      check(againJ.ok === true && againJ.vendored?.[0]?.already_synced === true, `§3f idempotent re-add reports already_synced=true`);

      // Modified-file overwrite refusal!
      const dialogTt = join(addProj, ".taut/vendor/taut-ui-kit/src/UiKit/Dialog.tt");
      writeFileSync(dialogTt, readFileSync(dialogTt, "utf8") + "\n-- local modification\n", "utf8");
      const addRefuse = runCmd(bin, ["add", "taut-ui-kit", "--json", "--project", addProj], { env: shareEnv });
      check(addRefuse.status !== 0, `§3g modified vendored file must refuse overwrite (rc=${addRefuse.status})`);
      const refJ = JSON.parse(addRefuse.stdout.trim());
      check(refJ.ok === false && refJ.error === "VendorModified", `§3g refusal error=VendorModified: ${addRefuse.stdout}`);

      console.log(`  [§3] tautc add + transitive deps + taut.lock + --locked + overwrite refusal (${engine}): OK`);
    }

    // =========================================================================
    // §4. `tautc init --template fullstack` + AGENTS.md/CLAUDE.md + `--agents`
    //     + `--no-agent-files` + `tautc build --js` with `[build] runtime_units`
    // =========================================================================
    {
      // Verify `init --help` advertises `--agents` and `--no-agent-files`
      const initHelp = runCmd(bin, ["init", "--help"], { env: shareEnv });
      check(
        initHelp.status === 0 &&
          initHelp.stdout.includes("--agents") &&
          initHelp.stdout.includes("--no-agent-files"),
        `§4a init --help lists --agents and --no-agent-files`,
      );

      // Fullstack scaffold
      const fsDir = mkTmp("taut_w2_fullstack_");
      const fsInit = runCmd(bin, ["init", fsDir, "--name", "demo-fs", "--template", "fullstack", "--json"], {
        env: shareEnv,
      });
      check(fsInit.status === 0, `§4b init --template fullstack exited ${fsInit.status}: ${fsInit.stderr}`);
      const fsInitJ = JSON.parse(fsInit.stdout.trim());
      check(fsInitJ.ok === true && fsInitJ.template === "fullstack", `§4b init JSON template=fullstack`);
      check(existsSync(join(fsDir, "AGENTS.md")) && existsSync(join(fsDir, "CLAUDE.md")), `§4b AGENTS.md & CLAUDE.md created`);
      const agentsRaw = readFileSync(join(fsDir, "AGENTS.md"), "utf8");
      check(agentsRaw.includes("<!-- taut:begin -->") && agentsRaw.includes("<!-- taut:end -->"), `§4b AGENTS.md has markers`);
      check(readFileSync(join(fsDir, "CLAUDE.md"), "utf8").trim() === "@AGENTS.md", `§4b CLAUDE.md references @AGENTS.md`);

      // Idempotent `--agents` refresh preserves custom content outside markers
      writeFileSync(
        join(fsDir, "AGENTS.md"),
        `# Team Notes Top\n\n<!-- taut:begin -->\nstale-marker-body\n<!-- taut:end -->\n\n# Team Notes Bottom\n`,
        "utf8",
      );
      const refreshR = runCmd(bin, ["init", fsDir, "--agents", "--json"], { env: shareEnv });
      check(refreshR.status === 0, `§4c init --agents exited ${refreshR.status}: ${refreshR.stderr}`);
      const refreshedAgents = readFileSync(join(fsDir, "AGENTS.md"), "utf8");
      check(
        refreshedAgents.includes("# Team Notes Top") &&
          refreshedAgents.includes("# Team Notes Bottom") &&
          !refreshedAgents.includes("stale-marker-body") &&
          refreshedAgents.includes('tautc docs "<words>"'),
        `§4c --agents refreshed marker block while preserving surrounding notes`,
      );

      // `--no-agent-files` skips AGENTS.md / CLAUDE.md
      const noAgDir = mkTmp("taut_w2_no_agents_");
      const noAgR = runCmd(bin, ["init", noAgDir, "--name", "no-ag", "--template", "core", "--no-agent-files"], {
        env: shareEnv,
      });
      check(
        noAgR.status === 0 && !existsSync(join(noAgDir, "AGENTS.md")) && !existsSync(join(noAgDir, "CLAUDE.md")),
        `§4d --no-agent-files skips AGENTS.md and CLAUDE.md`,
      );

      // Fullstack `check`, `test`, and `build --js` (with `[build] runtime_units = ["ssr", "hydrate", "router"]`)
      const fsCheck = runCmd(bin, ["check", ...stdArgs, fsDir], { env: shareEnv });
      check(fsCheck.status === 0, `§4e fullstack tautc check failed: ${fsCheck.stderr}\n${fsCheck.stdout}`);

      const fsTest = runCmd(bin, ["test", ...stdArgs, fsDir], { env: shareEnv });
      check(fsTest.status === 0, `§4e fullstack tautc test failed: ${fsTest.stderr}\n${fsTest.stdout}`);

      const fsBuild = runCmd(bin, ["build", "--js", "--no-verified", ...stdArgs, fsDir], { env: shareEnv });
      check(fsBuild.status === 0, `§4f fullstack tautc build --js failed: ${fsBuild.stderr}\n${fsBuild.stdout}`);
      for (const rtFile of ["_taut_ssr.mjs", "_taut_hydrate.mjs", "_taut_router.mjs", "_taut_artifacts.json"]) {
        check(existsSync(join(fsDir, "dist", rtFile)), `§4f fullstack dist/${rtFile} materialized`);
      }
      // Human output (non-`--json`) prints host surface summary when host surfaces exist!
      check(
        fsBuild.stdout.includes("host:") && fsBuild.stdout.includes("app_viewSsr") && fsBuild.stdout.includes("tautc docs ssr"),
        `§4f fullstack human build prints host surface summary:\n${fsBuild.stdout}`,
      );

      console.log(`  [§4] tautc init --template fullstack + AGENTS.md/--agents/--no-agent-files + runtime_units (${engine}): OK`);
    }

    // =========================================================================
    // §5. `tautc query --emitted` & `tautc build --js --runtime-unit router`
    // =========================================================================
    {
      const qHelp = runCmd(bin, ["query", "--help"], { env: shareEnv });
      check(qHelp.status === 0 && qHelp.stdout.includes("--emitted"), `§5a query --help lists --emitted`);

      const emProj = mkTmp("taut_w2_emitted_");
      writeFiles(emProj, {
        "taut.toml": `[package]\nname = "emitted-demo"\nversion = "0.1.0"\n`,
        "src/App/Page.tt": `module App.Page
level L1
realm client

pub type Msg =
  | Tap

pub view landing(title: Text) -> View(Msg) content { Flow, Heading, Phrasing } = {
  div() {
    h1() {
      text(title)
    }
  }
}
`,
      });

      // Pre-build AST-predicted `query --emitted`
      const qPre = runCmd(bin, ["query", "--emitted", "Ssr", "--json", emProj], { env: shareEnv });
      check(qPre.status === 0, `§5b pre-build query --emitted failed: ${qPre.stderr}`);
      const qPreJ = JSON.parse(qPre.stdout.trim());
      check(
        qPreJ.ok === true &&
          qPreJ.source === "ast_predicted" &&
          qPreJ.matches.some((m: { symbol: string }) => m.symbol === "landingSsr") &&
          qPreJ.matches.some((m: { symbol: string }) => m.symbol === "__tautSsrMeta"),
        `§5b pre-build query --emitted predicts landingSsr & __tautSsrMeta: ${qPre.stdout}`,
      );

      // Build with repeatable `--runtime-unit router --runtime-unit storage` (NOT in taut.toml!)
      const outDir = join(emProj, "dist");
      const bRt = runCmd(
        bin,
        ["build", "--js", ...stdArgs, "--runtime-unit", "router", "--runtime-unit=storage", emProj, "--out", outDir],
        { env: shareEnv },
      );
      check(bRt.status === 0, `§5c build --js --runtime-unit router --runtime-unit=storage failed: ${bRt.stderr}\n${bRt.stdout}`);
      check(existsSync(join(outDir, "_taut_router.mjs")) && existsSync(join(outDir, "_taut_router.d.ts")), `§5c --runtime-unit router materialized`);
      check(existsSync(join(outDir, "_taut_storage.mjs")) && existsSync(join(outDir, "_taut_storage.d.ts")), `§5c --runtime-unit storage materialized`);
      check(bRt.stdout.includes("host:") && bRt.stdout.includes("landingSsr"), `§5c human build stdout includes host surface summary:\n${bRt.stdout}`);

      // Post-build `query --emitted` reads `_taut_artifacts.json`
      const qPost = runCmd(bin, ["query", "--emitted", emProj], { env: shareEnv });
      check(
        qPost.status === 0 &&
          qPost.stdout.includes("landingSsr") &&
          qPost.stdout.includes("_taut_router.mjs") &&
          qPost.stdout.includes("artifacts"),
        `§5d post-build query --emitted reads artifacts:\n${qPost.stdout}`,
      );

      const qPostJ = runCmd(bin, ["query", "--emitted", "--json", emProj], { env: shareEnv });
      check(qPostJ.status === 0, `§5d post-build query --emitted --json ok`);
      const qPostData = JSON.parse(qPostJ.stdout.trim());
      check(
        qPostData.ok === true &&
          qPostData.source === "artifacts" &&
          qPostData.matches.some((m: { symbol: string }) => m.symbol === "landingSsr") &&
          qPostData.matches.some((m: { symbol: string }) => m.symbol === "_taut_router.mjs"),
        `§5d post-build JSON matches artifacts: ${qPostJ.stdout}`,
      );

      console.log(`  [§5] tautc query --emitted + --runtime-unit repeatable + host summary (${engine}): OK`);
    }

    // =========================================================================
    // §6. Driver-layer Teaching Diagnostics + `<error>` Cascade Suppression
    //     + `__diff-typecheck` Parity
    // =========================================================================
    {
      const diagProj = mkTmp("taut_w2_diag_");
      writeFiles(diagProj, {
        "taut.toml": `[package]\nname = "diag-demo"\nversion = "0.1.0"\n`,
        "src/App/Bad.tt": `module App.Bad
level L1
realm shared

import Core.Array
import Core.Text

pub fn bad_array_size(xs: Array(Int)) -> Int = {
  let n = Array.size(xs)
  n + 1
}

pub fn bad_array_find_index(xs: Array(Int)) -> Option(Int) = {
  Array.findIndex(xs, fn(x) => x > 0)
}

pub fn bad_array_reduce(xs: Array(Int)) -> Int = {
  Array.reduce(xs, 0, fn(a, x) => a + x)
}

pub fn bad_array_includes(xs: Array(Int)) -> Bool = {
  Array.includes(xs, 1)
}

pub fn bad_array_typo(xs: Array(Int)) -> Array(Int) = {
  Array.fliter(xs, fn(x) => x > 0)
}

pub fn bad_text_len(s: Text) -> Int = {
  Text.len(s)
}
`,
      });
      const uiDiagProj = mkTmp("taut_w2_uidiag_");
      writeFiles(uiDiagProj, {
        "taut.toml": `[package]\nname = "uidiag-demo"\nversion = "0.1.0"\n`,
        "src/App/BadUi.tt": `module App.BadUi
level L1
realm shared

pub fn bad_dialog(d: Dialog) -> Int = {
  let _ = d
  1
}

pub fn bad_toast(t: Toast) -> Int = {
  let _ = t
  1
}
`,
      });

      // 6a. `tautc check` human output
      const chkHuman = runCmd(bin, ["check", ...stdArgs, diagProj], { env: shareEnv });
      check(chkHuman.status !== 0, `§6a check on bad project exits nonzero`);
      const errH = chkHuman.stderr;
      check(errH.includes("Array.len(xs)") && errH.includes("tautc docs Core.Array.len"), `§6a human check suggests Array.len(xs) & docs:\n${errH}`);
      check(errH.includes("Array.find_index") && errH.includes("tautc docs Core.Array.find_index"), `§6a human check suggests Array.find_index`);
      check(errH.includes("Array.fold") && errH.includes("tautc docs Core.Array.fold"), `§6a human check suggests Array.fold`);
      check(errH.includes("Array.contains") && errH.includes("tautc docs Core.Array.contains"), `§6a human check suggests Array.contains`);
      check(errH.includes("Array.filter"), `§6a human check edit-distance suggests Array.filter for Array.fliter`);
      check(
        errH.includes("Text.scalar_count") && errH.includes("Text.utf16_len") && errH.includes("Text.utf8_byte_len"),
        `§6a human check gives all 3 explicit Text length choices`,
      );
      check(!errH.includes("<error>"), `§6a human check suppresses cascading <error> diagnostics:\n${errH}`);

      const chkUiHuman = runCmd(bin, ["check", ...stdArgs, uiDiagProj], { env: shareEnv });
      check(
        chkUiHuman.status !== 0 &&
          chkUiHuman.stderr.includes("tautc add taut-ui-kit") &&
          chkUiHuman.stderr.includes("UiKit.Dialog.DialogState") &&
          chkUiHuman.stderr.includes("UiKit.Toast.ToastQueue"),
        `§6a human check suggests tautc add taut-ui-kit for Dialog and Toast:\n${chkUiHuman.stderr}`,
      );

      // 6b. `tautc check --json`
      const chkJson = runCmd(bin, ["check", ...stdArgs, "--json", diagProj], { env: shareEnv });
      check(chkJson.status !== 0, `§6b check --json exits nonzero`);
      const cj = JSON.parse(chkJson.stdout.trim());
      check(cj.ok === false && Array.isArray(cj.diagnostics) && cj.diagnostics.length >= 6, `§6b check --json has all primary diagnostics`);
      check(
        !cj.diagnostics.some((d: { message: string }) => d.message.includes("<error>")),
        `§6b check --json suppresses <error> cascades`,
      );
      const findDiag = (needle: string) =>
        cj.diagnostics.find((d: { message: string }) => d.message.includes(needle));
      const dSize = findDiag("Array.size");
      check(
        dSize &&
          typeof dSize.help === "string" &&
          dSize.docs === "tautc docs Core.Array.len" &&
          Array.isArray(dSize.suggestions) &&
          dSize.suggestions.includes("Array.len(xs)") &&
          dSize.suggestions.length <= 3,
        `§6b Array.size JSON enrichment: ${JSON.stringify(dSize)}`,
      );
      const dFindIdx = findDiag("Array.findIndex");
      check(
        dFindIdx &&
          dFindIdx.docs === "tautc docs Core.Array.find_index" &&
          dFindIdx.suggestions?.some((s: string) => s.includes("Array.find_index")),
        `§6b Array.findIndex JSON enrichment: ${JSON.stringify(dFindIdx)}`,
      );
      const dTextLen = findDiag("Text.len");
      check(
        dTextLen &&
          Array.isArray(dTextLen.suggestions) &&
          dTextLen.suggestions.length === 3 &&
          dTextLen.suggestions.includes("Text.scalar_count") &&
          dTextLen.suggestions.includes("Text.utf16_len") &&
          dTextLen.suggestions.includes("Text.utf8_byte_len"),
        `§6b Text.len JSON enrichment: ${JSON.stringify(dTextLen)}`,
      );

      const chkUiJson = runCmd(bin, ["check", ...stdArgs, "--json", uiDiagProj], { env: shareEnv });
      const uij = JSON.parse(chkUiJson.stdout.trim());
      const dDialog = uij.diagnostics?.find((d: { message: string }) => d.message.includes("Dialog"));
      const dToast = uij.diagnostics?.find((d: { message: string }) => d.message.includes("Toast"));
      check(
        dDialog &&
          dDialog.suggestions?.includes("tautc add taut-ui-kit") &&
          dDialog.docs === "tautc docs pkg.taut-ui-kit" &&
          dToast &&
          dToast.suggestions?.includes("tautc add taut-ui-kit"),
        `§6b Dialog & Toast JSON enrichment: ${JSON.stringify(uij.diagnostics)}`,
      );

      // 6c. `tautc build --js --json` & human also enrich & suppress `<error>`
      const bldJson = runCmd(bin, ["build", "--js", ...stdArgs, "--json", diagProj, "--out", join(diagProj, "dist")], {
        env: shareEnv,
      });
      check(bldJson.status !== 0, `§6c build --js --json exits nonzero`);
      const bj = JSON.parse(bldJson.stdout.trim());
      check(
        bj.ok === false &&
          bj.diagnostics.some((d: { docs?: string }) => d.docs === "tautc docs Core.Array.len") &&
          !bj.diagnostics.some((d: { message: string }) => d.message.includes("<error>")),
        `§6c build --js --json enriches diagnostics and suppresses <error>`,
      );

      const bldHuman = runCmd(bin, ["build", "--js", ...stdArgs, diagProj, "--out", join(diagProj, "dist")], {
        env: shareEnv,
      });
      check(
        bldHuman.status !== 0 &&
          bldHuman.stderr.includes("Array.len(xs)") &&
          !bldHuman.stderr.includes("<error>"),
        `§6c build --js human enriches diagnostics and suppresses <error>`,
      );

      // 6d. `tautc test --json` & human also enrich & suppress `<error>`
      const tstJson = runCmd(bin, ["test", ...stdArgs, "--json", diagProj], { env: shareEnv });
      check(tstJson.status !== 0, `§6d test --json exits nonzero`);
      const tj = JSON.parse(tstJson.stdout.trim());
      check(
        tj.ok === false &&
          tj.diagnostics.some((d: { docs?: string }) => d.docs === "tautc docs Core.Array.len") &&
          !tj.diagnostics.some((d: { message: string }) => d.message.includes("<error>")),
        `§6d test --json enriches diagnostics and suppresses <error>`,
      );

      // 6e. `<error>` cascade specifically verified: trigger a real `<error>` cascade and verify
      //     `__diff-typecheck` DOES emit raw unenriched diagnostics (Phase 0 parity) while `tautc check`
      //     suppresses `<error>` and enriches!
      const cascProj = mkTmp("taut_w2_cascade_");
      writeFiles(cascProj, {
        "src/App/Casc.tt": `module App.Casc
level L1
realm shared

import Core.Array

pub fn f(xs: Array(Int)) -> Text = {
  let n = Array.size(xs)
  n
}
`,
      });
      const diffTc = runCmd(bin, ["__diff-typecheck", cascProj], { env: shareEnv });
      check(diffTc.status === 0, `§6e __diff-typecheck exited 0`);
      const dtj = JSON.parse(diffTc.stdout.trim());
      check(
        dtj.ok === false &&
          Array.isArray(dtj.diagnostics) &&
          !dtj.diagnostics.some((d: Record<string, unknown>) => "help" in d || "docs" in d || "suggestions" in d),
        `§6e __diff-typecheck remains strictly unenriched (Phase 0 parity): ${diffTc.stdout}`,
      );

      const chkCasc = runCmd(bin, ["check", ...stdArgs, "--json", cascProj], { env: shareEnv });
      const ccj = JSON.parse(chkCasc.stdout.trim());
      check(
        ccj.ok === false &&
          ccj.diagnostics.length === 1 &&
          ccj.diagnostics[0].message.includes("Array.size") &&
          ccj.diagnostics[0].docs === "tautc docs Core.Array.len" &&
          !ccj.diagnostics.some((d: { message: string }) => d.message.includes("<error>")),
        `§6e check --json suppresses <error> follow-on and keeps enriched primary: ${chkCasc.stdout}`,
      );

      console.log(`  [§6] Teaching diagnostics + <error> cascade suppression + __diff-typecheck parity (${engine}): OK`);
    }

    console.log(`\n[diff_disc_wire_diag] (${engine}): ${passed}/${passed + failed} checks passed`);
    if (failed > 0) {
      process.exit(1);
    }
  } finally {
    for (const d of temps) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {}
    }
  }
}

main();
