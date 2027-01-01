/**
 * Taut Gate 1 Track 4 — `tautc init --template spa`, `tautc build --spa`,
 * & Auditable Browser Cost Explanations (`tautc query <Target> --cost [--json]`)
 * (`diff_gate1_cli_cost.ts`)
 *
 * Dual-runtime safe on BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_gate1_cli_cost.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_gate1_cli_cost.ts [--bin <path-to-tautc>]
 */

import { check, mkTmp, parseBin, REPO_ROOT, run, writeFiles } from "./helpers/harness.ts";
import { scenarioReport } from "./rulesV1.ts";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// The binary may live outside the repository, where it cannot find the library by itself.
process.env.TAUT_STD_DIR ??= resolve(REPO_ROOT, "std");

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

const bin = parseBin();
const isBun = typeof (globalThis as any).Bun !== "undefined";
const runtimeFlag = isBun ? "bun" : "node";

// §1. `tautc init my_spa --template spa` -> fmt -> check -> verify --ci ->
//     test -> build --spa --opt --out dist (end-to-end)
const tmp = mkTmp("taut_g1_cli_");
const spaDir = join(tmp, "my_spa");
{
  const help = run(bin, ["--help"]);
  const initHelp = run(bin, ["init", "--help"]);
  check(
    help.status === 0 &&
      help.stdout.includes("--template <core|rules|async|ui|spa|fullstack>") &&
      help.stdout.includes("--spa") &&
      help.stdout.includes("--cost") &&
      initHelp.status === 0 &&
      initHelp.stdout.includes("--template <core|rules|async|ui|spa|fullstack>"),
    `--help / init --help must advertise --template spa, --spa, and --cost`,
  );

  const initRes = run(bin, ["init", spaDir, "--template", "spa", "--json"]);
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
  check(run(bin, ["init", spaDir, "--template", "spa"]).status === 1, `init spa must refuse overwrite without --force`);
  const preflightDir = join(tmp, "spa_preflight");
  writeFiles(preflightDir, { "index.html": "<html></html>\n" });
  check(run(bin, ["init", preflightDir, "--template", "spa"]).status === 1, `init spa must refuse clobbering existing index.html`);
  check(!existsSync(join(preflightDir, "taut.toml")), `init spa preflight failure must not create taut.toml`);
  check(run(bin, ["init", spaDir, "--template", "spa", "--force"]).status === 0, `init spa --force failed`);

  // Zero React in scaffolded HTML and .tt sources
  const rootHtml = readFileSync(join(spaDir, "index.html"), "utf8");
  check(rootHtml.includes('<div id="app"></div>'), `index.html missing #app root`);
  check(rootHtml.includes('./dist/app.mjs'), `index.html missing ./dist/app.mjs module script`);
  check(!rootHtml.toLowerCase().includes("react"), `index.html must not mention React`);

  // Full compiler & proof pipeline: fmt --check -> check -> verify --ci -> test
  const fmtRes = run(bin, ["fmt", "--check", "src"], { cwd: spaDir });
  check(fmtRes.status === 0, `spa template must be fmt --check clean: ${fmtRes.stdout}\n${fmtRes.stderr}`);

  const chkRes = run(bin, ["check"], { cwd: spaDir });
  check(chkRes.status === 0, `spa tautc check failed: ${chkRes.stdout}\n${chkRes.stderr}`);

  check(run(bin, ["lock"], { cwd: spaDir }).status === 0, `spa tautc lock failed`);
  const verRes = run(bin, ["verify", "--ci"], { cwd: spaDir });
  check(verRes.status === 0, `spa tautc verify --ci failed: ${verRes.stdout}\n${verRes.stderr}`);

  const tstRes = run(bin, ["test", "--runtime", runtimeFlag, "--no-cache", "--json"], { cwd: spaDir });
  check(tstRes.status === 0, `spa tautc test (${runtimeFlag}) failed: ${tstRes.stdout}\n${tstRes.stderr}`);
  const tstJson = scenarioReport(tstRes.stdout);
  const tstRules = JSON.parse(tstRes.stdout.trim()).rules as Array<{ status: string }>;
  check(tstJson.ok && tstJson.failed === 0 && tstRules.length >= 1 && tstRules.every((r) => r.status === "Tested"), `spa test JSON unexpected: ${tstRes.stdout}`);

  // Build `--spa --opt --out dist` vs `--no-opt` comparison
  const distUnopt = join(spaDir, "dist_unopt");
  const bUnopt = run(bin, ["build", "--spa", "--no-opt", "--out", distUnopt, "--json"], { cwd: spaDir });
  check(bUnopt.status === 0, `spa build --no-opt failed: ${bUnopt.stderr}\n${bUnopt.stdout}`);
  const bUnoptJson = JSON.parse(bUnopt.stdout.trim()) as { ok: boolean; js_raw_bytes: number };

  const distDir = join(spaDir, "dist");
  const bOpt = run(bin, ["build", "--spa", "--opt", "--sourcemap", "--out", distDir, "--json"], { cwd: spaDir });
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
  const bNoSm = run(bin, ["build", "--spa", "--opt", "--no-sourcemap", "--out", distDir, "--json"], { cwd: spaDir });
  check(bNoSm.status === 0, `spa build --no-sourcemap failed: ${bNoSm.stderr}`);
  check(!existsSync(join(distDir, "MySpa.App.mjs.map")), `--no-sourcemap must prune .mjs.map`);
}

// §2. `tautc build --spa` realm server rejection & isolation
{
  // 2a. Client importing realm server module -> REJECTED!
  const badImpDir = join(tmp, "bad_server_import");
  writeFiles(badImpDir, {
    "taut.toml": `[package]\nname = "bad_imp"\nversion = "0.1.0"\n`,
    "src/Bad/Secret.tt": `module Bad.Secret\nrealm server\npub fn db_secret() -> Int = 42\n`,
    "src/Bad/Client.tt": `module Bad.Client\nrealm client\nimport Bad.Secret\npub fn leaked() -> Int = Bad.Secret.db_secret()\n`,
  });
  const rBadImp = run(bin, ["build", "--spa", "--no-verified", "--json", badImpDir, "--out", join(badImpDir, "dist")]);
  check(rBadImp.status === 1 && rBadImp.stdout.includes("RealmViolation"), `client importing realm server must fail with RealmViolation: ${rBadImp.stdout}\n${rBadImp.stderr}`);

  // 2b. Server-only project -> REJECTED!
  const srvOnlyDir = join(tmp, "server_only");
  check(run(bin, ["init", srvOnlyDir, "--template", "async"]).status === 0, `init async failed`);
  const rSrvOnly = run(bin, ["build", "--spa", "--no-verified", "--json", srvOnlyDir, "--out", join(srvOnlyDir, "dist")]);
  check(rSrvOnly.status === 1 && rSrvOnly.stdout.includes("SpaServerRealmEntry"), `server-only project must fail --spa with SpaServerRealmEntry: ${rSrvOnly.stdout}\n${rSrvOnly.stderr}`);

  // 2c. Full-stack repo with unimported realm server module -> SPA compiles client/shared only!
  const mixedDir = join(tmp, "mixed_repo");
  check(run(bin, ["init", mixedDir, "--template", "spa", "--name", "mixed_spa"]).status === 0, `init mixed_spa failed`);
  writeFiles(mixedDir, {
    "src/MixedSpa/ServerOnly.tt": `module MixedSpa.ServerOnly\nrealm server\npub fn admin_secret() -> Text = "top-secret"\n`,
  });
  const mixedDist = join(mixedDir, "dist");
  const rMixed = run(bin, ["build", "--spa", "--opt", "--out", mixedDist, "--json"], { cwd: mixedDir });
  check(rMixed.status === 0, `mixed repo with unimported server module must succeed --spa: ${rMixed.stderr}\n${rMixed.stdout}`);
  check(!existsSync(join(mixedDist, "MixedSpa.ServerOnly.mjs")), `unimported realm server module must NOT be emitted into SPA dist/`);
}

// §3. `tautc init --template ui` native-first zero-React verification
{
  const uiDir = join(tmp, "native_ui");
  check(run(bin, ["init", uiDir, "--template", "ui"]).status === 0, `init --template ui failed`);
  const uiSrc = readFileSync(join(uiDir, "src/App/Counter.tt"), "utf8");
  check(uiSrc.includes("ui_msg:") && uiSrc.includes("server_msg: Never") && !uiSrc.toLowerCase().includes("react"), `ui template must be split-channel native-first and zero-React`);
  check(run(bin, ["fmt", "--check", "src"], { cwd: uiDir }).status === 0, `ui template must be fmt --check clean`);
  check(run(bin, ["check"], { cwd: uiDir }).status === 0, `ui template check failed`);
  check(run(bin, ["lock"], { cwd: uiDir }).status === 0, `ui template lock failed`);
  check(run(bin, ["verify", "--ci"], { cwd: uiDir }).status === 0, `ui template verify --ci failed`);
}

// §4. Auditable Browser Cost Explanations (`tautc query <Target> --cost [--json]`)
{
  // 4a. JSON output on `my_spa` targeting `SpaApp`
  const qJsonRes = run(bin, ["query", "SpaApp", "--cost", "--json", spaDir]);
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
  const qHumanRes = run(bin, ["query", "SpaApp", "--cost", spaDir]);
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
  const qFn = JSON.parse(run(bin, ["query", "on_ui", "--cost", "--json", spaDir]).stdout.trim()) as CostJson;
  check(qFn.ok && qFn.target_kind === "fn" && qFn.summary.reached_modules === 1 && qFn.modules[0].module === "MySpa.Machine", `fn cost target should reach only MySpa.Machine: ${JSON.stringify(qFn.modules)}`);
  const qFnUiRt = qFn.runtimes.find((r) => r.name === "_taut_ui.mjs");
  check(qFnUiRt && !qFnUiRt.included && qFnUiRt.raw_bytes === 0, `pure fn on_ui must NOT pull _taut_ui.mjs`);

  const qView = JSON.parse(run(bin, ["query", "header_banner", "--cost", "--json", spaDir]).stdout.trim()) as CostJson;
  check(qView.ok && qView.target_kind === "view" && qView.regions.length === 1 && qView.regions[0].classification === "static", `view cost target mismatch: ${JSON.stringify(qView.regions)}`);

  // 4d. Multi-region project testing `eager` (foreign component), `opaque helper in view`, and `_taut_async.mjs` provenance!
  const complexDir = join(tmp, "cost_complex");
  writeFiles(complexDir, {
    "taut.toml": `[package]\nname = "cost_complex"\nversion = "0.1.0"\n`,
    "src/Demo/Api.tt": `module Demo.Api
realm client

pub fn load_count() -> Int
  uses { Async }
= 7
`,
    "src/Demo/Views.tt": `module Demo.Views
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
realm client

import Demo.Api
import Demo.Views

pub fn boot() -> Int
  uses { Async }
= Demo.Api.load_count().await
`,
  });
  const qViews = JSON.parse(run(bin, ["query", "Demo.Views", "--cost", "--json", complexDir]).stdout.trim()) as CostJson;
  check(qViews.ok && qViews.target_kind === "module", `Demo.Views cost query failed: ${JSON.stringify(qViews.diagnostics)}`);
  const vReg = new Map(qViews.regions.map((r) => [r.view, r]));
  check(vReg.get("static_card")?.classification === "static", `static_card expected static`);
  check(
    vReg.get("helper_view")?.classification === "direct-dom" &&
      (vReg.get("helper_view")?.skipped_optimization.includes("opaque helper in view") ?? false),
    `helper_view must flag opaque helper in view: ${JSON.stringify(vReg.get("helper_view"))}`,
  );
  check(vReg.get("eager_view")?.classification === "eager", `eager_view must classify as eager: ${JSON.stringify(vReg.get("eager_view"))}`);

  const qAsync = JSON.parse(run(bin, ["query", "Demo.Entry.boot", "--cost", "--json", complexDir]).stdout.trim()) as CostJson;
  check(qAsync.ok && qAsync.target_kind === "fn", `Demo.Entry.boot cost query failed`);
  const asyncRt = qAsync.runtimes.find((r) => r.name === "_taut_async.mjs");
  check(
    asyncRt && asyncRt.included && asyncRt.raw_bytes > 0 && asyncRt.why_included.includes("uses Async") && asyncRt.why_included.includes("_taut_async.mjs"),
    `async provenance mismatch: ${JSON.stringify(asyncRt)}`,
  );

  // 4e. Missing target returns exit 1 with CostTargetNotFound
  const qMiss = run(bin, ["query", "NoSuchSymbolXYZ", "--cost", "--json", spaDir]);
  check(qMiss.status === 1 && qMiss.stdout.includes("CostTargetNotFound"), `missing cost target must exit 1 with CostTargetNotFound: ${qMiss.stdout}`);
}

