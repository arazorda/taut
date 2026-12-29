/**
 * Taut Gate 1 Track 4 — `tautc init --template spa`, `tautc build --spa`,
 * & Auditable Browser Cost Explanations (`tautc query <Target> --cost [--json]`)
 * (`diff_gate1_cli_cost.ts`)
 *
 * Dual-runtime safe on BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_gate1_cli_cost.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_gate1_cli_cost.ts [--bin <path-to-tautc>]
 */

import { spawnSync } from "node:child_process";
import {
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
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");

let passed = 0;
let failed = 0;
const temps: string[] = [];

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${msg}`);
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
  let bin = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i].startsWith("--") && !bin) {
      bin = resolve(args[i]);
    }
  }
  if (bin && existsSync(bin)) return bin;
  const cached = resolve(COMPILER_DIR, ".blood/bin/tautc_g1_cli");
  if (existsSync(cached)) return cached;
  const fallback = resolve(COMPILER_DIR, "tautc");
  if (existsSync(fallback)) return fallback;
  const out = join(mkTmp("tautc_g1_cli_bin_"), "tautc");
  const br = spawnSync(
    "blood",
    ["build", "--release", "--opt", "3", "--lto", "thin", "-o", out, "taut_driver.main"],
    { cwd: COMPILER_DIR, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  if (br.status !== 0) {
    throw new Error(`blood build failed: ${br.stdout}\n${br.stderr}`);
  }
  return out;
}

function runBin(
  bin: string,
  args: string[],
  cwd?: string,
): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(bin, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function countZombieZ3(): number {
  const r = spawnSync("ps", ["-eo", "pid,ppid,comm"], { encoding: "utf8" });
  if (r.status !== 0) return 0;
  let count = 0;
  for (const line of (r.stdout ?? "").split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    const comm = m[3].trim();
    const ppid = Number(m[2]);
    if ((comm === "z3" || comm.endsWith("/z3")) && (ppid === process.pid || ppid === 1)) count++;
  }
  return count;
}

function listAllMjsFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...listAllMjsFiles(full));
    } else if (ent.name.endsWith(".mjs")) {
      out.push(full);
    }
  }
  return out;
}

interface SpaManifest {
  schema_version: number;
  mode: string;
  package: string;
  entry: string;
  entry_module: string;
  entry_app: string;
  opt: boolean;
  sourcemap: boolean;
  react_bytes: number;
  total_raw_bytes: number;
  total_gzip_bytes: number;
  js_raw_bytes: number;
  js_gzip_bytes: number;
  runtime_files: string[];
  unused_runtimes: string[];
  files: Array<{ path: string; kind: string; raw_bytes: number; gzip_bytes: number }>;
}

interface CostJson {
  ok: boolean;
  target: string;
  resolved_target: string;
  target_kind: string;
  target_module: string;
  summary: {
    reached_modules: number;
    included_runtimes: number;
    total_raw_bytes: number;
    total_gzip_bytes: number;
    modules_raw_bytes: number;
    modules_gzip_bytes: number;
    runtimes_raw_bytes: number;
    runtimes_gzip_bytes: number;
    react_bytes: number;
  };
  modules: Array<{
    module: string;
    realm: string;
    level: string;
    raw_bytes: number;
    gzip_bytes: number;
    facade_raw_bytes: number;
    internal_raw_bytes: number;
    why_included: string;
  }>;
  runtimes: Array<{
    name: string;
    included: boolean;
    raw_bytes: number;
    gzip_bytes: number;
    why_included: string;
  }>;
  regions: Array<{
    module: string;
    view: string;
    qualified: string;
    classification: string;
    msg_type: string;
    skipped_optimization: string;
    reason: string;
  }>;
  diagnostics: Array<{ code: string; message: string }>;
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const isBun = typeof (globalThis as any).Bun !== "undefined";
  const runtimeFlag = isBun ? "bun" : "node";
  const runtimeTag = isBun ? `Bun ${(globalThis as any).Bun.version}` : `Node ${process.version}`;
  console.log(`[diff_gate1_cli_cost] running on ${runtimeTag} with ${bin}`);

  try {
    // =========================================================================
    // §1. `tautc init my_spa --template spa` -> fmt -> check -> verify --ci ->
    //     test -> build --spa --opt --out dist (end-to-end)
    // =========================================================================
    const tmp = mkTmp("taut_g1_cli_");
    const spaDir = join(tmp, "my_spa");
    {
      const help = runBin(bin, ["--help"]);
      const initHelp = runBin(bin, ["init", "--help"]);
      check(
        help.status === 0 &&
          help.stdout.includes("--template <core|async|ui|spa|fullstack>") &&
          help.stdout.includes("--spa") &&
          help.stdout.includes("--cost") &&
          initHelp.status === 0 &&
          initHelp.stdout.includes("--template <core|async|ui|spa|fullstack>"),
        `--help / init --help must advertise --template spa, --spa, and --cost`,
      );

      const initRes = runBin(bin, ["init", spaDir, "--template", "spa", "--json"]);
      check(initRes.status === 0, `init --template spa failed: ${initRes.stderr}\n${initRes.stdout}`);
      const initJson = JSON.parse(initRes.stdout.trim()) as {
        ok: boolean;
        name: string;
        template: string;
        files: string[];
      };
      check(initJson.ok === true && initJson.name === "my_spa" && initJson.template === "spa", `init spa JSON metadata mismatch: ${initRes.stdout}`);
      for (const rel of [
        "taut.toml",
        ".gitignore",
        "index.html",
        "src/MySpa/Machine.tt",
        "src/MySpa/View.tt",
        "src/MySpa/App.tt",
      ]) {
        check(initJson.files.includes(rel), `init spa JSON missing '${rel}'`);
        check(existsSync(join(spaDir, rel)), `init spa file missing on disk: '${rel}'`);
      }

      // Non-clobber preflight check
      check(runBin(bin, ["init", spaDir, "--template", "spa"]).status === 1, `init spa must refuse overwrite without --force`);
      const preflightDir = join(tmp, "spa_preflight");
      writeFiles(preflightDir, { "index.html": "<html></html>\n" });
      check(runBin(bin, ["init", preflightDir, "--template", "spa"]).status === 1, `init spa must refuse clobbering existing index.html`);
      check(!existsSync(join(preflightDir, "taut.toml")), `init spa preflight failure must not create taut.toml`);
      check(runBin(bin, ["init", spaDir, "--template", "spa", "--force"]).status === 0, `init spa --force failed`);

      // Zero React in scaffolded HTML and .tt sources
      const rootHtml = readFileSync(join(spaDir, "index.html"), "utf8");
      check(rootHtml.includes('<div id="app"></div>'), `index.html missing #app root`);
      check(rootHtml.includes('./dist/app.mjs'), `index.html missing ./dist/app.mjs module script`);
      check(!rootHtml.toLowerCase().includes("react"), `index.html must not mention React`);

      // Full compiler & proof pipeline: fmt --check -> check -> verify --ci -> test
      const fmtRes = runBin(bin, ["fmt", "--check", "src"], spaDir);
      check(fmtRes.status === 0, `spa template must be fmt --check clean: ${fmtRes.stdout}\n${fmtRes.stderr}`);

      const chkRes = runBin(bin, ["check"], spaDir);
      check(chkRes.status === 0, `spa tautc check failed: ${chkRes.stdout}\n${chkRes.stderr}`);

      const verRes = runBin(bin, ["verify", "--ci"], spaDir);
      check(verRes.status === 0, `spa tautc verify --ci failed: ${verRes.stdout}\n${verRes.stderr}`);

      const tstRes = runBin(bin, ["test", "--runtime", runtimeFlag, "--no-cache", "--json"], spaDir);
      check(tstRes.status === 0, `spa tautc test (${runtimeFlag}) failed: ${tstRes.stdout}\n${tstRes.stderr}`);
      const tstJson = JSON.parse(tstRes.stdout.trim()) as { ok: boolean; total: number; passed: number; failed: number };
      check(tstJson.ok && tstJson.total >= 1 && tstJson.passed >= 1 && tstJson.failed === 0, `spa test JSON unexpected: ${tstRes.stdout}`);

      // Build `--spa --opt --out dist` vs `--no-opt` comparison
      const distUnopt = join(spaDir, "dist_unopt");
      const bUnopt = runBin(bin, ["build", "--spa", "--no-opt", "--out", distUnopt, "--json"], spaDir);
      check(bUnopt.status === 0, `spa build --no-opt failed: ${bUnopt.stderr}\n${bUnopt.stdout}`);
      const bUnoptJson = JSON.parse(bUnopt.stdout.trim()) as { ok: boolean; js_raw_bytes: number };

      const distDir = join(spaDir, "dist");
      const bOpt = runBin(bin, ["build", "--spa", "--opt", "--sourcemap", "--out", distDir, "--json"], spaDir);
      check(bOpt.status === 0, `spa build --opt failed: ${bOpt.stderr}\n${bOpt.stdout}`);
      const bOptJson = JSON.parse(bOpt.stdout.trim()) as {
        ok: boolean;
        mode: string;
        react_bytes: number;
        js_raw_bytes: number;
        js_gzip_bytes: number;
      };
      check(bOptJson.ok && bOptJson.mode === "spa" && bOptJson.react_bytes === 0, `spa build JSON mismatch: ${bOpt.stdout}`);
      check(bOptJson.js_raw_bytes < bUnoptJson.js_raw_bytes, `spa --opt (${bOptJson.js_raw_bytes}) must be smaller than --no-opt (${bUnoptJson.js_raw_bytes})`);

      // Verify static-host-ready dist/index.html, dist/app.mjs, dist/spa_manifest.json, and sourcemaps
      const distHtml = readFileSync(join(distDir, "index.html"), "utf8");
      check(distHtml.includes('<div id="app"></div>'), `dist/index.html missing #app`);
      check(distHtml.includes('./app.mjs') && !distHtml.includes('./dist/app.mjs'), `dist/index.html must reference ./app.mjs for static hosting`);
      check(existsSync(join(distDir, "app.mjs")), `dist/app.mjs missing`);
      check(existsSync(join(distDir, "MySpa.App.mjs.map")), `dist/MySpa.App.mjs.map missing with --sourcemap`);

      const mfPath = join(distDir, "spa_manifest.json");
      check(existsSync(mfPath), `dist/spa_manifest.json missing`);
      const mf = JSON.parse(readFileSync(mfPath, "utf8")) as SpaManifest;
      check(mf.schema_version === 1 && mf.mode === "spa", `manifest schema/mode mismatch`);
      check(mf.entry === "app.mjs" && mf.entry_module === "MySpa.App" && mf.entry_app === "SpaApp", `manifest entry mismatch: ${JSON.stringify(mf)}`);
      check(mf.react_bytes === 0 && mf.opt === true && mf.sourcemap === true, `manifest flags mismatch`);
      check(mf.files.length >= 6, `manifest files too few: ${mf.files.length}`);

      // Verify deterministic sorted manifest & exact file byte sizes
      const paths = mf.files.map((f) => f.path);
      const sorted = [...paths].sort();
      check(JSON.stringify(paths) === JSON.stringify(sorted), `spa_manifest.json files must be sorted deterministically`);
      for (const f of mf.files) {
        const abs = join(distDir, f.path);
        check(existsSync(abs), `manifest lists missing file '${f.path}'`);
        const sz = statSync(abs).size;
        check(f.raw_bytes === sz, `manifest raw_bytes (${f.raw_bytes}) != actual (${sz}) for '${f.path}'`);
        check(f.gzip_bytes > 0 && f.gzip_bytes <= f.raw_bytes + 25, `manifest gzip_bytes (${f.gzip_bytes}) out of range for '${f.path}' (raw=${f.raw_bytes})`);
      }

      // Zero React imports and zero unused runtime files in dist/
      for (const unused of ["_taut_rpc.mjs", "_taut_sql.mjs", "_taut_async.mjs", "_taut_services.mjs", "_taut_stream.mjs"]) {
        check(!existsSync(join(distDir, unused)), `unused runtime '${unused}' must NOT be copied into SPA dist/`);
        check(mf.unused_runtimes.includes(unused), `manifest unused_runtimes missing '${unused}'`);
      }
      for (const mjs of listAllMjsFiles(distDir)) {
        const txt = readFileSync(mjs, "utf8");
        check(!/from\s+["']react["']/.test(txt), `emitted SPA file '${mjs}' must NOT import react`);
      }

      // Dynamically import dist/app.mjs and run the compiled SPA machine & view on Bun/Node!
      const appMod = await import(pathToFileURL(join(distDir, "app.mjs")).href);
      check(appMod.appSpec && typeof appMod.appSpec.createController === "function", `dist/app.mjs missing appSpec.createController`);
      const ctrl = appMod.appSpec.createController();
      ctrl.start();
      check(ctrl.getSnapshot() === 0, `initial count expected 0, got ${ctrl.getSnapshot()}`);
      ctrl.dispatch("Inc");
      check(ctrl.getSnapshot() === 1, `after Inc expected 1, got ${ctrl.getSnapshot()}`);
      ctrl.dispatch("Dec");
      check(ctrl.getSnapshot() === 0, `after Dec expected 0, got ${ctrl.getSnapshot()}`);
      ctrl.dispatch("Dec");
      check(ctrl.getSnapshot() === 0, `Dec at 0 must clamp to 0, got ${ctrl.getSnapshot()}`);
      ctrl.dispatch("Inc");
      ctrl.dispatch("Inc");
      ctrl.dispatch("Reset");
      check(ctrl.getSnapshot() === 0, `after Reset expected 0, got ${ctrl.getSnapshot()}`);
      const rendered = ctrl.render();
      check(rendered && rendered._k === "H" && rendered.tag === "main", `SPA render() expected <main> VNode, got ${JSON.stringify(rendered)}`);
      ctrl.destroy();

      // Verify `--no-sourcemap` removes stale maps
      const bNoSm = runBin(bin, ["build", "--spa", "--opt", "--no-sourcemap", "--out", distDir, "--json"], spaDir);
      check(bNoSm.status === 0, `spa build --no-sourcemap failed: ${bNoSm.stderr}`);
      check(!existsSync(join(distDir, "MySpa.App.mjs.map")), `--no-sourcemap must prune .mjs.map`);
    }

    // =========================================================================
    // §2. `tautc build --spa` realm server rejection & isolation
    // =========================================================================
    {
      // 2a. Client importing realm server module -> REJECTED!
      const badImpDir = join(tmp, "bad_server_import");
      writeFiles(badImpDir, {
        "taut.toml": `[package]\nname = "bad_imp"\nversion = "0.1.0"\n`,
        "src/Bad/Secret.tt": `module Bad.Secret\nlevel L1\nrealm server\npub fn db_secret() -> Int = 42\n`,
        "src/Bad/Client.tt": `module Bad.Client\nlevel L1\nrealm client\nimport Bad.Secret\npub fn leaked() -> Int = Bad.Secret.db_secret()\n`,
      });
      const rBadImp = runBin(bin, ["build", "--spa", "--no-verified", "--json", badImpDir, "--out", join(badImpDir, "dist")]);
      check(rBadImp.status === 1 && rBadImp.stdout.includes("SpaServerRealmImport"), `client importing realm server must fail with SpaServerRealmImport: ${rBadImp.stdout}\n${rBadImp.stderr}`);

      // 2b. Server-only project -> REJECTED!
      const srvOnlyDir = join(tmp, "server_only");
      check(runBin(bin, ["init", srvOnlyDir, "--template", "async"]).status === 0, `init async failed`);
      const rSrvOnly = runBin(bin, ["build", "--spa", "--no-verified", "--json", srvOnlyDir, "--out", join(srvOnlyDir, "dist")]);
      check(rSrvOnly.status === 1 && rSrvOnly.stdout.includes("SpaServerRealmEntry"), `server-only project must fail --spa with SpaServerRealmEntry: ${rSrvOnly.stdout}\n${rSrvOnly.stderr}`);

      // 2c. Full-stack repo with unimported realm server module -> SPA compiles client/shared only!
      const mixedDir = join(tmp, "mixed_repo");
      check(runBin(bin, ["init", mixedDir, "--template", "spa", "--name", "mixed_spa"]).status === 0, `init mixed_spa failed`);
      writeFiles(mixedDir, {
        "src/MixedSpa/ServerOnly.tt": `module MixedSpa.ServerOnly\nlevel L1\nrealm server\npub fn admin_secret() -> Text = "top-secret"\n`,
      });
      const mixedDist = join(mixedDir, "dist");
      const rMixed = runBin(bin, ["build", "--spa", "--opt", "--out", mixedDist, "--json"], mixedDir);
      check(rMixed.status === 0, `mixed repo with unimported server module must succeed --spa: ${rMixed.stderr}\n${rMixed.stdout}`);
      check(!existsSync(join(mixedDist, "MixedSpa.ServerOnly.mjs")), `unimported realm server module must NOT be emitted into SPA dist/`);
    }

    // =========================================================================
    // §3. `tautc init --template ui` native-first zero-React verification
    // =========================================================================
    {
      const uiDir = join(tmp, "native_ui");
      check(runBin(bin, ["init", uiDir, "--template", "ui"]).status === 0, `init --template ui failed`);
      const uiSrc = readFileSync(join(uiDir, "src/App/Counter.tt"), "utf8");
      check(uiSrc.includes("ui_msg:") && uiSrc.includes("server_msg: Never") && !uiSrc.toLowerCase().includes("react"), `ui template must be split-channel native-first and zero-React`);
      check(runBin(bin, ["fmt", "--check", "src"], uiDir).status === 0, `ui template must be fmt --check clean`);
      check(runBin(bin, ["check"], uiDir).status === 0, `ui template check failed`);
      check(runBin(bin, ["verify", "--ci"], uiDir).status === 0, `ui template verify --ci failed`);
    }

    // =========================================================================
    // §4. Auditable Browser Cost Explanations (`tautc query <Target> --cost [--json]`)
    // =========================================================================
    {
      // 4a. JSON output on `my_spa` targeting `SpaApp`
      const qJsonRes = runBin(bin, ["query", "SpaApp", "--cost", "--json", spaDir]);
      check(qJsonRes.status === 0, `query SpaApp --cost --json failed: ${qJsonRes.stderr}\n${qJsonRes.stdout}`);
      const cj = JSON.parse(qJsonRes.stdout.trim()) as CostJson;
      check(cj.ok === true, `cost report ok must be true`);
      check(cj.target_kind === "app" && cj.resolved_target === "MySpa.App.SpaApp", `cost target mismatch: ${cj.target_kind} ${cj.resolved_target}`);
      check(cj.summary.react_bytes === 0, `SPA react_bytes must be 0, got ${cj.summary.react_bytes}`);
      check(cj.summary.reached_modules === 3, `expected 3 reached modules, got ${cj.summary.reached_modules}`);
      check(cj.summary.total_raw_bytes > 0 && cj.summary.total_gzip_bytes > 0, `total bytes must be positive`);
      check(
        cj.summary.total_raw_bytes === cj.summary.modules_raw_bytes + cj.summary.runtimes_raw_bytes,
        `total_raw_bytes must equal modules + runtimes`,
      );

      const modMap = new Map(cj.modules.map((m) => [m.module, m]));
      check(modMap.has("MySpa.App") && modMap.has("MySpa.View") && modMap.has("MySpa.Machine"), `missing expected reached modules: ${JSON.stringify([...modMap.keys()])}`);
      for (const m of cj.modules) {
        check(m.raw_bytes > 0 && m.gzip_bytes > 0, `module ${m.module} bytes must be > 0`);
        check(m.why_included.length > 0, `module ${m.module} missing why_included`);
      }
      check(modMap.get("MySpa.View")!.why_included.includes("MySpa.App.SpaApp"), `MySpa.View provenance should cite MySpa.App.SpaApp: ${modMap.get("MySpa.View")!.why_included}`);
      check(modMap.get("MySpa.Machine")!.why_included.includes("MySpa.App.SpaApp"), `MySpa.Machine provenance should cite MySpa.App.SpaApp: ${modMap.get("MySpa.Machine")!.why_included}`);

      const rtMap = new Map(cj.runtimes.map((r) => [r.name, r]));
      check(rtMap.get("_runtime.mjs")?.included === true && (rtMap.get("_runtime.mjs")?.raw_bytes ?? 0) > 0, `_runtime.mjs must be included`);
      check(rtMap.get("_taut_ui.mjs")?.included === true && (rtMap.get("_taut_ui.mjs")?.why_included.includes("-> _taut_ui.mjs") ?? false), `_taut_ui.mjs must be included with provenance`);
      for (const unusedRt of ["_taut_async.mjs", "_taut_rpc.mjs", "_taut_sql.mjs", "_taut_services.mjs", "_taut_stream.mjs"]) {
        const entry = rtMap.get(unusedRt);
        check(entry && !entry.included && entry.raw_bytes === 0 && entry.gzip_bytes === 0 && entry.why_included === "not reached", `unused runtime '${unusedRt}' mismatch: ${JSON.stringify(entry)}`);
      }
      const reactEntry = rtMap.get("react");
      check(reactEntry && !reactEntry.included && reactEntry.raw_bytes === 0 && reactEntry.why_included.includes("0 B React"), `react entry mismatch: ${JSON.stringify(reactEntry)}`);

      const regMap = new Map(cj.regions.map((r) => [r.qualified, r]));
      const bannerReg = regMap.get("MySpa.View.header_banner");
      const appViewReg = regMap.get("MySpa.View.app_view");
      check(bannerReg && bannerReg.classification === "static" && bannerReg.msg_type === "Never" && bannerReg.skipped_optimization === "none", `header_banner region mismatch: ${JSON.stringify(bannerReg)}`);
      check(appViewReg && appViewReg.classification === "direct-dom" && appViewReg.skipped_optimization === "none", `app_view region mismatch: ${JSON.stringify(appViewReg)}`);

      // 4b. Human-readable table output
      const qHumanRes = runBin(bin, ["query", "SpaApp", "--cost", spaDir]);
      check(qHumanRes.status === 0, `query SpaApp --cost human failed: ${qHumanRes.stderr}`);
      check(
        qHumanRes.stdout.includes("Cost Report: MySpa.App.SpaApp (app)") &&
          qHumanRes.stdout.includes("0 B React") &&
          qHumanRes.stdout.includes("Modules (3 reached)") &&
          qHumanRes.stdout.includes("Runtime Chunks:") &&
          qHumanRes.stdout.includes("Views & Regions") &&
          qHumanRes.stdout.includes("static") &&
          qHumanRes.stdout.includes("direct-dom"),
        `human --cost table missing expected sections:\n${qHumanRes.stdout}`,
      );

      // 4c. Querying specific targets: `fn` (on_ui), `machine` (Counter), `view` (header_banner), `module` (MySpa.Machine)
      const qFn = JSON.parse(runBin(bin, ["query", "on_ui", "--cost", "--json", spaDir]).stdout.trim()) as CostJson;
      check(qFn.ok && qFn.target_kind === "fn" && qFn.summary.reached_modules === 1 && qFn.modules[0].module === "MySpa.Machine", `fn cost target should reach only MySpa.Machine: ${JSON.stringify(qFn.modules)}`);
      const qFnUiRt = qFn.runtimes.find((r) => r.name === "_taut_ui.mjs");
      check(qFnUiRt && !qFnUiRt.included && qFnUiRt.raw_bytes === 0, `pure fn on_ui must NOT pull _taut_ui.mjs`);

      const qView = JSON.parse(runBin(bin, ["query", "header_banner", "--cost", "--json", spaDir]).stdout.trim()) as CostJson;
      check(qView.ok && qView.target_kind === "view" && qView.regions.length === 1 && qView.regions[0].classification === "static", `view cost target mismatch: ${JSON.stringify(qView.regions)}`);

      // 4d. Multi-region project testing `eager` (foreign component), `opaque helper in view`, and `_taut_async.mjs` provenance!
      const complexDir = join(tmp, "cost_complex");
      writeFiles(complexDir, {
        "taut.toml": `[package]\nname = "cost_complex"\nversion = "0.1.0"\n`,
        "src/Demo/Api.tt": `module Demo.Api
level L1
realm client

pub fn load_count() -> Int
  uses { Async }
= 7
`,
        "src/Demo/Views.tt": `module Demo.Views
level L1
realm client

pub type UiMsg = | Click

foreign component LegacyPicker(val: Int) -> View(UiMsg)
  from "./picker"
  content { Flow }
  retains true

pub fn format_label(n: Int) -> Text = "item"

pub view static_card() -> View(Never) content { Flow, Phrasing } = {
  div() {
    "Static only"
  }
}

pub view helper_view(n: Int) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  div() {
    button(kind: Button, on_click: Click) {
      text(format_label(n: n))
    }
  }
}

pub view eager_view(n: Int) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  div() {
    LegacyPicker(val: n)
  }
}
`,
        "src/Demo/Entry.tt": `module Demo.Entry
level L1
realm client

import Demo.Api
import Demo.Views

pub fn boot() -> Int
  uses { Async }
= Demo.Api.load_count().await
`,
      });
      const qViews = JSON.parse(runBin(bin, ["query", "Demo.Views", "--cost", "--json", complexDir]).stdout.trim()) as CostJson;
      check(qViews.ok && qViews.target_kind === "module", `Demo.Views cost query failed: ${JSON.stringify(qViews.diagnostics)}`);
      const vReg = new Map(qViews.regions.map((r) => [r.view, r]));
      check(vReg.get("static_card")?.classification === "static", `static_card expected static`);
      check(
        vReg.get("helper_view")?.classification === "direct-dom" &&
          (vReg.get("helper_view")?.skipped_optimization.includes("opaque helper in view") ?? false),
        `helper_view must flag opaque helper in view: ${JSON.stringify(vReg.get("helper_view"))}`,
      );
      check(vReg.get("eager_view")?.classification === "eager", `eager_view must classify as eager: ${JSON.stringify(vReg.get("eager_view"))}`);

      const qAsync = JSON.parse(runBin(bin, ["query", "Demo.Entry.boot", "--cost", "--json", complexDir]).stdout.trim()) as CostJson;
      check(qAsync.ok && qAsync.target_kind === "fn", `Demo.Entry.boot cost query failed`);
      const asyncRt = qAsync.runtimes.find((r) => r.name === "_taut_async.mjs");
      check(
        asyncRt && asyncRt.included && asyncRt.raw_bytes > 0 && asyncRt.why_included.includes("uses Async") && asyncRt.why_included.includes("_taut_async.mjs"),
        `async provenance mismatch: ${JSON.stringify(asyncRt)}`,
      );

      // 4e. Missing target returns exit 1 with CostTargetNotFound
      const qMiss = runBin(bin, ["query", "NoSuchSymbolXYZ", "--cost", "--json", spaDir]);
      check(qMiss.status === 1 && qMiss.stdout.includes("CostTargetNotFound"), `missing cost target must exit 1 with CostTargetNotFound: ${qMiss.stdout}`);
    }

    // =========================================================================
    // §5. Zero zombie Z3 processes
    // =========================================================================
    const zombies = countZombieZ3();
    check(zombies === 0, `expected zombieZ3=0, found ${zombies}`);
  } finally {
    for (const d of temps) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }

  console.log(`[diff_gate1_cli_cost] ${passed} passed, ${failed} failed (zombieZ3=${countZombieZ3()})`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
