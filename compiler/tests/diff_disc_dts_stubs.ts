/**
 * P0c — Complete `.d.mts` Declarations, Verified `std/Core/*.tt` Intrinsic Docs,
 * and 25/25 Runtime Unit `.d.ts` Coverage (`diff_disc_dts_stubs.ts`).
 *
 * Runs cleanly under both Node and Bun:
 *   node compiler/tests/diff_disc_dts_stubs.ts --bin <path-to-tautc>
 *   bun run compiler/tests/diff_disc_dts_stubs.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");
const INTRINSICS_BLOOD = resolve(REPO_ROOT, "compiler/pkg/taut_core/src/intrinsics.blood");

interface CmdResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

function parseBinArg(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (args[i] === "--runtime" && i + 1 < args.length) {
      i++;
    }
  }
  if (!bin) {
    const candidates = [
      resolve(__dirname, "../.blood/release/taut_driver.main"),
      resolve(__dirname, "../.blood/bin/taut_driver.main"),
      resolve(__dirname, "../tautc"),
    ];
    for (const c of candidates) {
      if (existsSync(c)) {
        bin = c;
        break;
      }
    }
  }
  assert(bin && existsSync(bin), `Missing --bin <path-to-tautc> (or TAUTC_BIN); checked '${bin}'`);
  return bin;
}

function findTsc(): string {
  const candidates = [
    resolve(REPO_ROOT, "node_modules/.bin/tsc"),
    resolve(REPO_ROOT, "phase0/0a-kernel/node_modules/.bin/tsc"),
    "/Users/givigelashvili/Library/pnpm/tsc",
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  const w = spawnSync("which", ["tsc"], { encoding: "utf8" });
  if (w.status === 0 && w.stdout.trim()) return w.stdout.trim();
  throw new Error("Could not locate tsc binary");
}

function runCmd(bin: string, args: string[], cwd?: string): CmdResult {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    cwd,
    maxBuffer: 32 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

function dtsDeclaresExport(dts: string, sym: string): boolean {
  const esc = sym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`^export\\s+(?:declare\\s+)?(?:function|const|let|var|class)\\s+${esc}\\b`, "m"),
    new RegExp(`^export\\s*\\{[^}]*\\bas\\s+${esc}\\b`, "m"),
    new RegExp(`^export\\s*\\{[^}]*\\b${esc}\\b`, "m"),
  ];
  return patterns.some((re) => re.test(dts));
}

async function main(): Promise<void> {
  const engine = typeof (globalThis as Record<string, unknown>).Bun !== "undefined" ? "bun" : "node";
  const bin = parseBinArg();
  const tsc = findTsc();
  const tmpRoot = mkdtempSync(join(tmpdir(), "taut_p0c_dts_"));

  try {
    // Prepare std flags: use pinned repo std/ when clean, or a temp rebuilt manifest copy when pre-pin.
    let stdArgs: string[] = [];
    const pinCheck = runCmd(process.execPath, [join(STD_DIR, "build_manifest.ts"), "--check"], REPO_ROOT);
    if (pinCheck.status !== 0) {
      const tmpStd = join(tmpRoot, "std_copy");
      cpSync(STD_DIR, tmpStd, { recursive: true });
      const genRes = runCmd(process.execPath, [join(STD_DIR, "build_manifest.ts"), "--dir", tmpStd], REPO_ROOT);
      assert(
        genRes.status === 0,
        `std/build_manifest.ts --dir temp copy failed:\n${genRes.stdout}\n${genRes.stderr}`,
      );
      stdArgs = ["--std-dir", tmpStd, "--allow-unpinned-std"];
    }

    // =========================================================================
    // §1 Complete `.d.mts` Declarations for All Emitted Public JS Exports
    // =========================================================================
    const proj = join(tmpRoot, "proj");
    const outDir = join(tmpRoot, "out");
    writeProjFile(
      proj,
      "src/HeroPage.tt",
      `module HeroPage
level L1
realm shared

pub struct State { count: Int }

pub type Msg =
  | Inc
  | Click

pub type Cmd =
  | Noop

fn init() -> State = State { count: 0 }

fn update(s: State, m: Msg) -> (State, Array(Cmd)) = match m {
  Inc => (State { count: s.count + 1 }, []),
  Click => (s, []),
}

pub export machine CounterMachine {
  state: State,
  msg: Msg,
  cmd: Cmd,
  init: init,
  update: update,
}

pub view hero(title: Text) -> View(Msg) content { Flow, Heading, Phrasing, Interactive } = {
  div() {
    h1() { text(title) }
    button(kind: Button, on_click: Msg.Click) { "Go" }
  }
}

pub view counter_view(s: State) -> View(Msg) content { Flow, Phrasing, Interactive } = {
  div() {
    button(kind: Button, on_click: Msg.Inc) { text(Debug.show(s.count)) }
  }
}

pub let greeting: Text = "hello"

pub export fn greet(name: Text) -> Text uses {} = greeting ++ " " ++ name

test "greet_works" = {
  Assert.that(true, "ok")
}
`,
    );

    writeProjFile(
      proj,
      "src/ClientApp.tt",
      `module ClientApp
level L1
realm client
import HeroPage

fn c_init() -> HeroPage.State = HeroPage.State { count: 0 }

fn c_on_ui(s: HeroPage.State, m: HeroPage.Msg) -> (HeroPage.State, Array(Never)) = match m {
  HeroPage.Msg.Inc => (HeroPage.State { count: s.count + 1 }, []),
  HeroPage.Msg.Click => (s, []),
}

fn on_def(_d: Text) -> Never = unreachable

pub machine SplitCounter {
  state: HeroPage.State,
  ui_msg: HeroPage.Msg,
  server_msg: Never,
  cmd: Never,
  init: c_init,
  on_ui: c_on_ui,
}

pub export app CounterApp {
  machine: SplitCounter,
  view: HeroPage.counter_view,
  on_defect: on_def,
}

pub export widget CounterWidget {
  tag: "taut-counter-widget",
  app: CounterApp,
}
`,
    );

    writeProjFile(
      proj,
      "src/Api/Shared.tt",
      `module Api.Shared
level L1
realm shared

pub struct Principal { id: Text }
pub struct Item { id: Int, name: Text }
pub error AuthErr = | Denied
pub error ItemErr = | NotFound

pub auth Session -> Principal fails AuthErr

pub remote fn get_item(id: Int) -> Item
  fails { ItemErr, AuthErr }
  http GET "/api/items/{id}"
  auth Session
  status { ok: 200, ItemErr: 404, AuthErr: 401 }

pub remote fn ping() -> Text
  http GET "/api/ping"
  auth public
  status { ok: 200 }

pub remote fn watch_items(scope: Scope(r)) -> Stream(r, Item)
  fails { ItemErr }
  http GET "/api/items/events"
  auth public
  status { ItemErr: 404 }

pub remote fn legacy_ping(x: Int) -> Int
  auth public
`,
    );

    writeProjFile(
      proj,
      "src/Api/Srv.tt",
      `module Api.Srv
level L1
realm server
import Api.Shared

@auth_verifier(Shared.Session)
pub fn verify_session(token: Text) -> Shared.Principal fails Shared.AuthErr = Shared.Principal { id: token }

pub remote fn get_item(p: Shared.Principal, id: Int) -> Shared.Item
  fails { Shared.ItemErr, Shared.AuthErr }
= Shared.Item { id: id, name: p.id }

pub remote fn ping() -> Text = "pong"

pub remote fn watch_items(scope: Scope(r)) -> Stream(r, Shared.Item)
  fails { Shared.ItemErr }
= fail Shared.ItemErr.NotFound

pub remote fn legacy_ping(x: Int) -> Int = x + 1
`,
    );

    const buildRes = runCmd(bin, ["build", "--js", ...stdArgs, proj, "--out", outDir]);
    assert(
      buildRes.status === 0,
      `tautc build --js failed (status=${buildRes.status}):\n${buildRes.stdout}\n${buildRes.stderr}`,
    );

    const modulesToCheck = ["HeroPage", "ClientApp", "Api.Shared", "Api.Srv"];
    for (const modName of modulesToCheck) {
      const mjsPath = join(outDir, `${modName}.mjs`);
      const dmtsPath = join(outDir, `${modName}.d.mts`);
      assert(existsSync(mjsPath), `Missing emitted ${mjsPath}`);
      assert(existsSync(dmtsPath), `Missing emitted ${dmtsPath}`);

      const dts = readFileSync(dmtsPath, "utf8");
      assert(!dts.includes(": any"), `${modName}.d.mts must never emit ': any'`);

      const mod = (await import(`${pathToFileURL(mjsPath).href}?t=${Date.now()}`)) as Record<string, unknown>;
      const publicExports = Object.keys(mod).filter((k) => k !== "_Fail" && k !== "_TautTrap" && k !== "default");
      assert(publicExports.length > 0, `${modName}.mjs exported zero public symbols`);

      const missingInDts = publicExports.filter((sym) => !dtsDeclaresExport(dts, sym));
      assert(
        missingInDts.length === 0,
        `${modName}.d.mts is missing declarations for public .mjs exports: [${missingInDts.join(", ")}]\n--- .d.mts ---\n${dts}`,
      );
    }

    // Specific symbol assertions
    const heroDts = readFileSync(join(outDir, "HeroPage.d.mts"), "utf8");
    for (const sym of [
      "hero",
      "heroSsr",
      "heroBlock",
      "counter_view",
      "counter_viewSsr",
      "counter_viewBlock",
      "__tautSsrMeta",
      "greet",
      "greeting",
      "createCounterMachine",
      "CounterMachine",
      "__taut_tests",
    ]) {
      assert(dtsDeclaresExport(heroDts, sym), `HeroPage.d.mts missing '${sym}'`);
    }

    const clientAppDts = readFileSync(join(outDir, "ClientApp.d.mts"), "utf8");
    for (const sym of [
      "createCounterAppController",
      "mountCounterApp",
      "CounterApp",
      "createController",
      "mount",
      "registerCounterWidget",
      "CounterWidget",
      "__tautSsrMeta",
    ]) {
      assert(dtsDeclaresExport(clientAppDts, sym), `ClientApp.d.mts missing '${sym}'`);
    }

    const sharedDts = readFileSync(join(outDir, "Api.Shared.d.mts"), "utf8");
    for (const sym of [
      "get_item_http",
      "get_item",
      "ping_http",
      "ping",
      "watch_items_http",
      "watch_items",
      "legacy_ping_endpoint",
      "createLegacy_pingClient",
      "legacy_ping",
      "__tautSsrMeta",
    ]) {
      assert(dtsDeclaresExport(sharedDts, sym), `Api.Shared.d.mts missing '${sym}'`);
    }

    const srvDts = readFileSync(join(outDir, "Api.Srv.d.mts"), "utf8");
    for (const sym of [
      "get_item_route",
      "ping_route",
      "watch_items_route",
      "__tautHttpRoutes",
      "__tautAuthVerifiers",
      "legacy_ping_handler",
      "__tautRemoteHandlers",
      "__tautSsrMeta",
    ]) {
      assert(dtsDeclaresExport(srvDts, sym), `Api.Srv.d.mts missing '${sym}'`);
    }
    assert(!srvDts.includes("get_item_handler"), "Api.Srv.d.mts must not emit legacy _handler for HTTP route");

    // Copy _taut_http_server.d.ts as .d.mts into outDir to verify __tautHttpRoutes assignability too
    writeFileSync(
      join(outDir, "_taut_http_server.d.mts"),
      readFileSync(join(STD_DIR, "runtime/_taut_http_server.d.ts"), "utf8"),
    );

    // Strict TypeScript NodeNext consumer check across ALL new declarations
    writeProjFile(
      outDir,
      "consumer.mts",
      `import {
  hero,
  heroSsr,
  heroBlock,
  __tautSsrMeta as heroMeta,
  greet,
  greeting,
  __taut_tests,
  type Msg,
} from "./HeroPage.mjs";
import {
  createCounterAppController,
  mountCounterApp,
  createController,
  mount,
  registerCounterWidget,
  CounterWidget,
  __tautSsrMeta as appMeta,
} from "./ClientApp.mjs";
import {
  get_item_http,
  get_item,
  ping,
  watch_items,
  watch_items_http,
  legacy_ping,
  __tautSsrMeta as sharedMeta,
  type Item,
} from "./Api.Shared.mjs";
import {
  get_item_route,
  ping_route,
  watch_items_route,
  __tautHttpRoutes,
  __tautAuthVerifiers,
  legacy_ping_handler,
  __tautRemoteHandlers,
  __tautSsrMeta as srvMeta,
} from "./Api.Srv.mjs";
import { createHttpHandler } from "./_taut_http_server.mjs";
import type { VNode } from "./_taut_ui.mjs";

const v: VNode<Msg> = hero("hello");
const html: string = heroSsr("hello");
const blk = heroBlock();
blk.patch("world");
blk.destroy();
const rk: "static" | "resumable" | "eager" = heroMeta.views["hero"]!.regionKind;
const g = greet(greeting);
const ctrl = createCounterAppController();
const ctrl2 = createController();
const m = mountCounterApp({});
const m2 = mount({});
m.unmount();
m2.unmount();
const testCount: number = __taut_tests.length;

const itemP: Promise<Item> = get_item(1, { baseUrl: "http://localhost" });
const pingP: Promise<string> = ping();
const sub = watch_items({ onEvent: (_ev: Item) => {} });
sub.close();
const lp: Promise<number> = legacy_ping(41);

const httpHandler = createHttpHandler({ routes: __tautHttpRoutes });
const verifier = __tautAuthVerifiers.Session;

void [
  v, html, rk, g, ctrl, ctrl2, testCount,
  get_item_http, watch_items_http, itemP, pingP, lp,
  get_item_route, ping_route, watch_items_route,
  verifier, legacy_ping_handler, __tautRemoteHandlers,
  sharedMeta, srvMeta, appMeta, registerCounterWidget, CounterWidget, httpHandler,
];
`,
    );

    const tscRes = runCmd(
      tsc,
      ["--noEmit", "--strict", "--module", "NodeNext", "--moduleResolution", "NodeNext", "consumer.mts"],
      outDir,
    );
    assert(
      tscRes.status === 0,
      `tsc --strict --module NodeNext failed on consumer.mts:\n${tscRes.stdout}\n${tscRes.stderr}`,
    );
    console.log(`  [§1] complete .d.mts parity + tsc --strict NodeNext (${engine}): OK`);

    // =========================================================================
    // §2 `std/Core/*.tt` Stale Stub Elimination & 1-to-1 `intrinsics.blood` Docs
    // =========================================================================
    const coreDir = join(STD_DIR, "Core");
    const coreFiles = readdirSync(coreDir).filter((f) => f.endsWith(".tt")).sort();
    assert(coreFiles.length >= 14, `Expected >= 14 Core/*.tt files, found ${coreFiles.length}`);

    for (const f of coreFiles) {
      const content = readFileSync(join(coreDir, f), "utf8");
      assert(!content.includes("Phase 6B"), `Stale 'Phase 6B' comment found in std/Core/${f}`);
      assert(!content.includes("Phase 6A skeleton"), `Stale 'Phase 6A skeleton' comment found in std/Core/${f}`);
      assert(!content.includes("zero declarations"), `Stale 'zero declarations' comment found in std/Core/${f}`);
    }

    // Parse all `Core.*` intrinsics directly from `intrinsics.blood`
    const intrSrc = readFileSync(INTRINSICS_BLOOD, "utf8");
    const entryRe = /mk_entry\(\s*id\s*,\s*"([^"]*)"\s*,\s*"([^"]+)"\s*,/g;
    let m: RegExpExecArray | null;
    let checkedCoreIntrinsics = 0;
    const coreModuleNames = new Set(coreFiles.map((f) => f.replace(/\.tt$/, "")));
    while ((m = entryRe.exec(intrSrc)) !== null) {
      const mod = m[1]!;
      const name = m[2]!;
      if (!coreModuleNames.has(mod)) continue;
      const ttContent = readFileSync(join(coreDir, `${mod}.tt`), "utf8");
      const qualified = `${mod}.${name}`;
      assert(
        ttContent.includes(qualified),
        `Intrinsic '${qualified}' from intrinsics.blood is not documented in std/Core/${mod}.tt`,
      );
      checkedCoreIntrinsics++;
    }
    assert(checkedCoreIntrinsics >= 100, `Expected >= 100 Core.* intrinsics checked, got ${checkedCoreIntrinsics}`);

    // Verify all updated std/Core/*.tt files parse & typecheck cleanly when loaded from the std sidecar
    const coreImportProj = join(tmpRoot, "core_import_proj");
    writeProjFile(
      coreImportProj,
      "src/UseCore.tt",
      `module UseCore
level L1
realm shared

import Core.Array
import Core.ArrayBuilder
import Core.Decimal
import Core.Float64
import Core.Int
import Core.Int32
import Core.Outcome
import Core.Text
import Core.WrapInt32

pub export fn smoke() -> Int uses {} = {
  let n = Array.len([1, 2, 3])
  let s = Text.trim(" hi ")
  let m = Int.max(n, Text.utf16_len(s))
  let q = Int.div_euclid(lhs: -7, rhs: 3)
  let t = Text.compare_scalar(lhs: "a", rhs: "b")
  let w = WrapInt32.to_int(WrapInt32.from_int(m))
  let c = Float64.total_cmp(lhs: 1.0, rhs: 2.0)
  let d = Decimal.to_text(1.25d)
  let ok = Outcome.is_ok(Ok(d))
  let _i32_ok = Int32.MAX > Int32.MIN
  if ok && _i32_ok { w + c + q + t } else { 0 }
}
`,
    );
    const chkCore = runCmd(bin, ["check", ...stdArgs, coreImportProj]);
    assert(chkCore.status === 0, `tautc check importing all updated std/Core/*.tt failed:\n${chkCore.stdout}\n${chkCore.stderr}`);
    console.log(`  [§2] std/Core/*.tt zero stale stubs + ${checkedCoreIntrinsics} intrinsics documented & checked (${engine}): OK`);

    // =========================================================================
    // §3 Runtime Unit `.d.ts` Audit & Strict TypeScript Coverage (25/25 Units)
    // =========================================================================
    const manifest = JSON.parse(readFileSync(join(STD_DIR, "manifest.json"), "utf8")) as {
      runtime_units: { id: string; path: string; exports: string[] }[];
    };
    const hostUnits = new Set([
      "router", "storage", "ssr", "hydrate", "dom", "http",
      "http_server", "rpc", "sql", "stream", "async", "services",
    ]);
    assert(manifest.runtime_units.length === 25, `Expected 25 runtime units, got ${manifest.runtime_units.length}`);

    const allRuntimeDts: string[] = [];
    for (const u of manifest.runtime_units) {
      const dtsAbs = join(STD_DIR, u.path.replace(/\.mjs$/, ".d.ts"));
      assert(existsSync(dtsAbs), `Missing .d.ts for runtime unit '${u.id}': ${dtsAbs}`);
      allRuntimeDts.push(dtsAbs);
      const src = readFileSync(dtsAbs, "utf8");
      const missing = u.exports.filter((exp) => {
        const esc = exp.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return !new RegExp(`export\\s+(?:declare\\s+)?(?:function|const|class)\\s+${esc}\\b`).test(src);
      });
      assert(
        missing.length === 0,
        `Runtime unit '${u.id}' (${dtsAbs}) missing .d.ts exports: [${missing.join(", ")}]`,
      );
      hostUnits.delete(u.id);
    }
    assert(hostUnits.size === 0, `Unchecked host units: [${Array.from(hostUnits).join(", ")}]`);

    const rtTsc = runCmd(
      tsc,
      ["--noEmit", "--strict", "--target", "ES2022", "--module", "ESNext", "--moduleResolution", "bundler", ...allRuntimeDts],
      REPO_ROOT,
    );
    assert(
      rtTsc.status === 0,
      `tsc --strict failed on std/runtime/*.d.ts:\n${rtTsc.stdout}\n${rtTsc.stderr}`,
    );
    console.log(`  [§3] 25/25 runtime units .d.ts export parity + tsc --strict (${engine}): OK`);

    console.log(`PASS diff_disc_dts_stubs (${engine})`);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
