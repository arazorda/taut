/**
 * Taut Gate 0 Wave B Track 4 — Split-Channel `MachineDecl` (`UiMsg`/`ServerMsg`),
 * `app` Declaration (`SPEC_V3_4_DRAFT.md` §D), `OpKey` `NonIdempotent` Lint,
 * Fixed Flagship Checkout, and 6B-FU2 `Tx(r)` Region Propagation Suite
 * (`diff_gate0_machine_app.ts`)
 *
 * Dual-runtime safe on BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_gate0_machine_app.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_gate0_machine_app.ts [--bin <path-to-tautc>]
 */

import { lockContracts } from "./rulesV1.ts";
import { countTestZ3 as countZombieZ3 } from "./helpers/process_leaks.ts";
import { spawnSync } from "node:child_process";
import { cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const CHECKOUT_UI_DIR = resolve(__dirname, "phase3b_cores/checkout_ui");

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
  const cached = resolve(COMPILER_DIR, ".blood/bin/tautc_gate0_machine_app");
  if (existsSync(cached)) return cached;
  const fallback = resolve(COMPILER_DIR, "tautc");
  if (existsSync(fallback)) return fallback;
  const out = join(mkTmp("tautc_g0_ma_bin_"), "tautc");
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

function checkProject(bin: string, files: Record<string, string>): { ok: boolean; codes: string[]; raw: string } {
  const dir = mkTmp("taut_g0_ma_chk_");
  writeFiles(dir, {
    "taut.toml": `[package]\nname = "test_proj"\nversion = "0.1.0"\n`,
    ...files,
  });
  const r = runBin(bin, ["check", "--json", dir]);
  let j: any = null;
  try {
    j = JSON.parse(r.stdout.trim());
  } catch {
    return { ok: false, codes: ["PARSE_ERR"], raw: `${r.stdout}\n${r.stderr}` };
  }
  const diags: any[] = Array.isArray(j?.diagnostics) ? j.diagnostics : [];
  return {
    ok: r.status === 0 && j?.ok === true,
    codes: diags.map((d) => String(d.code ?? "")),
    raw: r.stdout,
  };
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const runtimeTag = typeof (globalThis as any).Bun !== "undefined" ? `Bun ${(globalThis as any).Bun.version}` : `Node ${process.version}`;
  console.log(`[diff_gate0_machine_app] running on ${runtimeTag} with ${bin}`);

  try {
    // =========================================================================
    // §1. Forged ServerMsg in `view` fails to compile!
    // =========================================================================
    {
      const forged = checkProject(bin, {
        "src/Checkout/Machine.tt": readFileSync(join(CHECKOUT_UI_DIR, "src/Checkout/Machine.tt"), "utf8"),
        "src/Checkout/View.tt": `module Checkout.View
realm shared
import Checkout.Machine

pub view forged_view(state: Checkout.Machine.CheckoutState) -> View(Checkout.Machine.UiMsg) content { Flow, Phrasing, Interactive } = {
  match state {
    Ready(i) => div() {
      button(
        kind: Button,
        on_click: Checkout.Machine.ServerMsg { intent: i, reply: Checkout.Machine.Reply.Accepted("RCPT-FAKE") },
      ) {
        "Forge Paid"
      }
    },
    _ => div() { "other" },
  }
}
`,
      });
      check(!forged.ok && forged.codes.some((c) => c === "TypeMismatch"), `Forged ServerMsg in view must fail to compile, got ok=${forged.ok} codes=${JSON.stringify(forged.codes)}`);
    }

    // =========================================================================
    // §2. Single-`msg` machine in `app` fails (`SingleMsgMachineForbiddenInApp`)!
    // =========================================================================
    {
      const single = checkProject(bin, {
        "src/Bad/App.tt": `module Bad.App
realm client

pub type S = | A
pub type M = | B
pub type C = | D

pub fn upd(s: S, m: M) -> (S, Array(C)) = (s, [])

pub export machine LegacyM {
  state: S,
  msg: M,
  cmd: C,
  init: A,
  update: upd,
}

pub view v(s: S) -> View(M) content { Flow } = {
  div() {
    "hi"
  }
}

pub fn on_def(d: Text) -> M = B

pub export app BadApp {
  machine: LegacyM,
  view: v,
  on_defect: on_def,
}
`,
      });
      check(!single.ok && single.codes.includes("SingleMsgMachineForbiddenInApp"), `Single-msg machine in app must fail with SingleMsgMachineForbiddenInApp, got ${JSON.stringify(single.codes)}`);
    }

    // =========================================================================
    // §3. Role-based `load` with Write / NonIdempotent fails (`LoadEffectForbidden`),
    //     while unrelated helper named `load` in an `app` module passes!
    // =========================================================================
    {
      const baseMach = `module Role.Mach
realm shared

pub type S = | Ready
pub type U = | Click
pub type Sm = | Got(Int) | Def(Text)
pub fn ou(s: S, m: U) -> (S, Array(Never)) = (s, [])
pub fn os(s: S, m: Sm) -> (S, Array(Never)) = (s, [])

pub machine M {
  state: S,
  ui_msg: U,
  server_msg: Sm,
  cmd: Never,
  init: Ready,
  on_ui: ou,
  on_server: os,
}

pub view v(s: S) -> View(U) content { Flow } = {
  div() {
    "ok"
  }
}
`;
      const loadWrite = checkProject(bin, {
        "src/Role/Mach.tt": baseMach,
        "src/Role/App.tt": `module Role.App
realm client
import Role.Mach

pub fn my_needs(s: Role.Mach.S) -> Array(Int) = []
pub fn fetch_reader(n: Int) -> Role.Mach.Sm uses { Async, Write } = Role.Mach.Sm.Got(n)
pub fn on_def(d: Text) -> Role.Mach.Sm = Role.Mach.Sm.Def(d)

pub export app MyApp {
  machine: Role.Mach.M,
  view: Role.Mach.v,
  needs: my_needs,
  load: fetch_reader,
  on_defect: on_def,
}
`,
      });
      check(!loadWrite.ok && loadWrite.codes.includes("LoadEffectForbidden"), `load with Write must fail with LoadEffectForbidden, got ${JSON.stringify(loadWrite.codes)}`);

      const loadNonIdem = checkProject(bin, {
        "src/Role/Mach.tt": baseMach,
        "src/Role/App.tt": `module Role.App
realm client
import Role.Mach

pub fn my_needs(s: Role.Mach.S) -> Array(Int) = []
pub fn fetch_reader(n: Int) -> Role.Mach.Sm uses { Async, NonIdempotent } = Role.Mach.Sm.Got(n)
pub fn on_def(d: Text) -> Role.Mach.Sm = Role.Mach.Sm.Def(d)

pub export app MyApp {
  machine: Role.Mach.M,
  view: Role.Mach.v,
  needs: my_needs,
  load: fetch_reader,
  on_defect: on_def,
}
`,
      });
      check(!loadNonIdem.ok && loadNonIdem.codes.includes("LoadEffectForbidden"), `load with NonIdempotent must fail with LoadEffectForbidden, got ${JSON.stringify(loadNonIdem.codes)}`);

      // Arbitrary helper named `load` in an `app` module MUST NOT misfire!
      const helperNamedLoad = checkProject(bin, {
        "src/Role/Mach.tt": baseMach,
        "src/Role/App.tt": `module Role.App
realm client
import Role.Mach

pub fn load(x: Int) -> Int uses { Write } = x
pub fn my_needs(s: Role.Mach.S) -> Array(Int) = []
pub fn read_only_loader(n: Int) -> Role.Mach.Sm uses { Async } = Role.Mach.Sm.Got(n)
pub fn on_def(d: Text) -> Role.Mach.Sm = Role.Mach.Sm.Def(d)

pub export app MyApp {
  machine: Role.Mach.M,
  view: Role.Mach.v,
  needs: my_needs,
  load: read_only_loader,
  on_defect: on_def,
}
`,
      });
      check(helperNamedLoad.ok, `Unrelated helper named 'load' in an app module must NOT fail: ${helperNamedLoad.raw}`);

      // App in realm shared fails with AppRealmViolation
      const wrongRealm = checkProject(bin, {
        "src/Role/Mach.tt": baseMach,
        "src/Role/BadRealm.tt": `module Role.BadRealm
realm shared
import Role.Mach

pub fn on_def(d: Text) -> Role.Mach.Sm = Role.Mach.Sm.Def(d)

pub export app BadRealmApp {
  machine: Role.Mach.M,
  view: Role.Mach.v,
  on_defect: on_def,
}
`,
      });
      check(!wrongRealm.ok && wrongRealm.codes.includes("AppRealmViolation"), `App in realm shared must fail with AppRealmViolation, got ${JSON.stringify(wrongRealm.codes)}`);
    }

    // =========================================================================
    // §4. P0-2b: `perform` calling `NonIdempotent` without `OpKey` fails
    //     (`MissingOpKeyOnNonIdempotentCmd`), WITH `OpKey` passes!
    // =========================================================================
    {
      const noOpKey = checkProject(bin, {
        "src/Pay/App.tt": `module Pay.App
realm client

pub type State = | Ready | Paid
pub type UiMsg = | Pay
pub type ServerMsg = | OkPaid | Err(Text)
pub type Cmd = | SendCharge { order_id: Int, cents: Int }

pub fn ou(s: State, m: UiMsg) -> (State, Array(Cmd)) = (s, [])
pub fn os(s: State, m: ServerMsg) -> (State, Array(Cmd)) = (s, [])

pub machine PayMach {
  state: State,
  ui_msg: UiMsg,
  server_msg: ServerMsg,
  cmd: Cmd,
  init: Ready,
  on_ui: ou,
  on_server: os,
}

pub view pay_view(s: State) -> View(UiMsg) content { Flow } = {
  div() {
    "pay"
  }
}

pub fn charge_api(order_id: Int, cents: Int) -> ServerMsg uses { Async, Write, NonIdempotent } = OkPaid

pub fn run_cmd(c: Cmd) -> ServerMsg uses { Async, Write, NonIdempotent } = match c {
  SendCharge { order_id, cents } => charge_api(order_id: order_id, cents: cents).await,
}

pub fn on_def(d: Text) -> ServerMsg = Err(d)

pub export app PayApp {
  machine: PayMach,
  view: pay_view,
  perform: run_cmd,
  on_defect: on_def,
}
`,
      });
      check(!noOpKey.ok && noOpKey.codes.includes("MissingOpKeyOnNonIdempotentCmd"), `NonIdempotent perform without OpKey must fail with MissingOpKeyOnNonIdempotentCmd, got ${JSON.stringify(noOpKey.codes)}`);

      const withOpKey = checkProject(bin, {
        "src/Pay/App.tt": `module Pay.App
realm client

pub struct OpKey {
  install_id: Text,
  seq: Int,
}

pub struct Intent {
  order_id: Int,
  attempt: OpKey,
  cents: Int,
}

pub type State = | Ready | Paid
pub type UiMsg = | Pay
pub type ServerMsg = | OkPaid | Err(Text)
pub type Cmd =
  | SendCharge(Intent)
  | LookUpStatus(Int)

pub fn ou(s: State, m: UiMsg) -> (State, Array(Cmd)) = (s, [])
pub fn os(s: State, m: ServerMsg) -> (State, Array(Cmd)) = (s, [])

pub machine PayMach {
  state: State,
  ui_msg: UiMsg,
  server_msg: ServerMsg,
  cmd: Cmd,
  init: Ready,
  on_ui: ou,
  on_server: os,
}

pub view pay_view(s: State) -> View(UiMsg) content { Flow } = {
  div() {
    "pay"
  }
}

pub fn charge_api(intent: Intent) -> ServerMsg uses { Async, Write, NonIdempotent } = OkPaid
pub fn lookup_api(order_id: Int) -> ServerMsg uses { Async } = OkPaid

pub fn run_cmd(c: Cmd) -> ServerMsg uses { Async, Write, NonIdempotent } = match c {
  SendCharge(intent) => charge_api(intent: intent).await,
  LookUpStatus(oid) => lookup_api(order_id: oid).await,
}

pub fn on_def(d: Text) -> ServerMsg = Err(d)

pub export app PayApp {
  machine: PayMach,
  view: pay_view,
  perform: run_cmd,
  on_defect: on_def,
}
`,
      });
      check(withOpKey.ok, `NonIdempotent perform with OpKey on Submit (and idempotent LookUp without OpKey) must pass: ${withOpKey.raw}`);
    }

    // =========================================================================
    // §5. Fixed Flagship `checkout_ui`: L3 Z3 `verify --ci` Proved + Unforgeable
    // =========================================================================
    {
      const checkoutProj = mkTmp("taut_checkout_ui_");
      cpSync(CHECKOUT_UI_DIR, checkoutProj, { recursive: true });
      lockContracts(bin, checkoutProj);
      const vRes = runBin(bin, ["verify", "--ci", "--json", checkoutProj]);
      check(vRes.status === 0, `checkout_ui verify --ci failed: ${vRes.stdout}\n${vRes.stderr}`);
      const vj = JSON.parse(vRes.stdout.trim()).report;
      // Effectful wrappers are outside pure safety. The machine itself must be proved.
      const machine = vj.modules.find((m: any) => m.module === "Checkout.Machine");
      check(machine?.allProved === true && machine.functions.length === 5, `Checkout.Machine must be fully proved: ${JSON.stringify(machine)}`);
      check(!/"(Unknown|Refuted)"/.test(JSON.stringify(machine)) && !vRes.stdout.includes('"Refuted"'), `checkout_ui must have 0 unproven/refuted VCs: ${vRes.stdout}`);

      // Verify runtime behavior of upgraded CheckoutFlow (Ready -> Sending -> Uncertain -> CheckStatus preserves exact OpKey!)
      const coOut = join(mkTmp("taut_g0_co_"), "out");
      const bRes = runBin(bin, ["build", "--js", CHECKOUT_UI_DIR, "--out", coOut]);
      check(bRes.status === 0, `checkout_ui build --js failed: ${bRes.stdout}\n${bRes.stderr}`);
      const coMach = await import(pathToFileURL(join(coOut, "Checkout.Machine.mjs")).href);
      const flow = coMach.CheckoutFlow.create();
      check(typeof flow.dispatch === "function" && typeof flow.subscribe === "function" && typeof flow.getSnapshot === "function" && typeof flow.destroy === "function", "split machine must expose dispatch/subscribe/getSnapshot/destroy");
      check(!("_dispatchServer" in flow) && !("dispatchServer" in flow), "public split machine handle must NOT expose _dispatchServer");

      const rPay = flow.dispatch("PayPressed");
      check(rPay.ok === true && rPay.value.commands.length === 1 && rPay.value.commands[0].tag === "Submit", `PayPressed must emit [Submit(Intent)], got ${JSON.stringify(rPay)}`);
      check(rPay.value.commands[0].value.attempt.install_id === "inst-1" && rPay.value.commands[0].value.attempt.seq === 1, `Submit must carry OpKey, got ${JSON.stringify(rPay.value.commands[0])}`);
      const rForge = flow.dispatch({ tag: "Accepted", value: "RCPT-FAKE" });
      check(rForge.ok === false, `public dispatch must reject forged ServerMsg: ${JSON.stringify(rForge)}`);
      check(flow.getSnapshot().tag === "Sending", "forged ServerMsg must leave CheckoutFlow in Sending");

      // Full E2E split-channel app driving CheckoutFlow:
      // Ready -> PayPressed -> Sending -> (perform Submit -> StillUnknown) -> Uncertain
      // -> PayPressed (NO-OP, zero duplicate Submit!) -> CheckStatus -> Sending (LookUp with exact same OpKey!) -> Paid
      const coAppDir = mkTmp("taut_g0_co_app_");
      const coAppOut = join(coAppDir, "out");
      writeFiles(coAppDir, {
        "taut.toml": `[package]\nname = "co_app"\nversion = "0.1.0"\n`,
        "src/Checkout/Machine.tt": readFileSync(join(CHECKOUT_UI_DIR, "src/Checkout/Machine.tt"), "utf8"),
        "src/Checkout/App.tt": `module Checkout.App
realm client
import Checkout.Machine

pub view simple_view(s: Checkout.Machine.CheckoutState) -> View(Checkout.Machine.UiMsg) content { Flow } = {
  div() {
    "checkout"
  }
}

pub fn run_checkout(c: Checkout.Machine.CheckoutCmd) -> Checkout.Machine.ServerMsg = match c {
  Submit(intent) => Checkout.Machine.ServerMsg {
    intent: intent,
    reply: Checkout.Machine.Reply.StillUnknown("gateway timeout"),
  },
  LookUp(intent) => Checkout.Machine.ServerMsg {
    intent: intent,
    reply: Checkout.Machine.Reply.Accepted("RCPT-REAL"),
  },
}

pub fn on_def(d: Text) -> Checkout.Machine.ServerMsg = Checkout.Machine.ServerMsg {
  intent: Checkout.Machine.Intent {
    order_id: 1,
    attempt: Checkout.Machine.OpKey { install_id: "inst-1", seq: 1 },
    total: 1999,
  },
  reply: Checkout.Machine.Reply.StillUnknown(d),
}

pub export app CheckoutApp {
  machine: Checkout.Machine.CheckoutFlow,
  view: simple_view,
  perform: run_checkout,
  on_defect: on_def,
}
`,
      });
      const bCoApp = runBin(bin, ["build", "--js", coAppDir, "--out", coAppOut]);
      check(bCoApp.status === 0, `CheckoutApp build --js failed: ${bCoApp.stdout}\n${bCoApp.stderr}`);
      const coAppMod = await import(pathToFileURL(join(coAppOut, "Checkout.App.mjs")).href);
      const coCtrl = coAppMod.createController();
      coCtrl.start();
      // PayPressed -> Submit(Intent(seq=1)) -> StillUnknown -> Uncertain(Intent(seq=1))
      const r1 = coCtrl.dispatch("PayPressed");
      check(r1.ok === true && r1.value.commands.length === 1 && r1.value.commands[0].tag === "Submit", `PayPressed must emit [Submit], got ${JSON.stringify(r1)}`);
      check(coCtrl.getSnapshot().tag === "Uncertain" && coCtrl.getSnapshot().intent.attempt.seq === 1, `Submit StillUnknown must land in Uncertain(seq=1), got ${JSON.stringify(coCtrl.getSnapshot())}`);
      // Uncertain + PayPressed MUST NOT emit duplicate Submit!
      const r2 = coCtrl.dispatch("PayPressed");
      check(r2.ok === true && r2.value.commands.length === 0 && coCtrl.getSnapshot().tag === "Uncertain", `Uncertain + PayPressed must be NO-OP (zero duplicate Submit), got ${JSON.stringify(r2)}`);
      // Uncertain + CheckStatus -> LookUp keeping exact same Intent/OpKey -> Paid("RCPT-REAL")!
      const r3 = coCtrl.dispatch("CheckStatus");
      check(r3.ok === true && r3.value.commands.length === 1 && r3.value.commands[0].tag === "LookUp" && r3.value.commands[0].value.attempt.seq === 1, `Uncertain + CheckStatus must emit LookUp keeping exact OpKey, got ${JSON.stringify(r3)}`);
      check(coCtrl.getSnapshot().tag === "Paid" && coCtrl.getSnapshot().receipt === "RCPT-REAL", `LookUp Accepted must settle Paid(RCPT-REAL), got ${JSON.stringify(coCtrl.getSnapshot())}`);
      coCtrl.destroy();
    }

    // =========================================================================
    // §6. `app` round-trip through `tautc fmt --check`, locks into `taut.contracts.lock`,
    //     and blocks `tautc audit --diff` on target / witness / Flags / provider changes!
    // =========================================================================
    {
      const baseDir = mkTmp("taut_g0_app_base_");
      const baseFiles = {
        "taut.toml": `[package]\nname = "app_audit"\nversion = "0.1.0"\n`,
        "src/Shop/Mach.tt": `module Shop.Mach
realm shared

pub struct Flags {
  shop_id: Int,
}

pub type State =
  | Idle(Int)
  | Running(Int)

pub type UiMsg =
  | Start

pub type ServerMsg =
  | Finished(Int)
  | Failed(Text)

pub type Cmd =
  | Fetch(Int)

pub fn init(f: Flags) -> (State, Array(Cmd)) = (Idle(f.shop_id), [])

pub fn on_ui(s: State, m: UiMsg) -> (State, Array(Cmd)) = match s {
  Idle(n) => (Running(n), [Fetch(n)]),
  Running(_) => (s, []),
}

pub fn on_server(s: State, m: ServerMsg) -> (State, Array(Cmd)) = match m {
  Finished(n) => (Idle(n), []),
  Failed(_) => (Idle(0), []),
}

pub machine ShopMachine {
  state: State,
  flags: Flags,
  ui_msg: UiMsg,
  server_msg: ServerMsg,
  cmd: Cmd,
  init: init,
  on_ui: on_ui,
  on_server: on_server,
}

pub view shop_view(s: State) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  div(class: "shop") {
    button(kind: Button, on_click: UiMsg.Start) {
      "Go"
    }
  }
}
`,
        "src/Shop/App.tt": `module Shop.App
realm client
import Shop.Mach

pub fn run_fetch(c: Shop.Mach.Cmd) -> Shop.Mach.ServerMsg = match c {
  Fetch(n) => Shop.Mach.ServerMsg.Finished(n + 1),
}

pub fn handle_defect(d: Text) -> Shop.Mach.ServerMsg = Shop.Mach.ServerMsg.Failed(d)

pub export app ShopApp {
  machine: Shop.Mach.ShopMachine,
  view: Shop.Mach.shop_view,
  perform: run_fetch,
  on_defect: handle_defect,
}
`,
      };
      writeFiles(baseDir, baseFiles);

      // 6a. Format round-trip (`tautc fmt --check`)
      const fmt1 = runBin(bin, ["fmt", join(baseDir, "src/Shop/Mach.tt")]);
      const fmt2 = runBin(bin, ["fmt", join(baseDir, "src/Shop/App.tt")]);
      check(fmt1.status === 0 && fmt2.status === 0, `tautc fmt on split machine & app failed: ${fmt1.stderr} ${fmt2.stderr}`);
      writeFileSync(join(baseDir, "src/Shop/Mach.tt"), fmt1.stdout, "utf8");
      writeFileSync(join(baseDir, "src/Shop/App.tt"), fmt2.stdout, "utf8");
      const chkFmt1 = runBin(bin, ["fmt", "--check", join(baseDir, "src/Shop/Mach.tt")]);
      const chkFmt2 = runBin(bin, ["fmt", "--check", join(baseDir, "src/Shop/App.tt")]);
      check(chkFmt1.status === 0 && chkFmt2.status === 0, `tautc fmt --check failed after formatting: ${chkFmt1.stderr} ${chkFmt2.stderr}`);

      // 6b. Lock into `taut.contracts.lock` via `tautc lock` + verify `tautc lock --check`
      const lockRes = runBin(bin, ["lock", baseDir]);
      check(lockRes.status === 0, `tautc lock failed: ${lockRes.stdout}\n${lockRes.stderr}`);
      const lockChk = runBin(bin, ["lock", "--check", baseDir]);
      check(lockChk.status === 0, `tautc lock --check failed: ${lockChk.stdout}\n${lockChk.stderr}`);
      const lockPath = join(baseDir, "taut.contracts.lock");
      check(existsSync(lockPath), `taut.contracts.lock not created at ${lockPath}`);
      const lockJson = JSON.parse(readFileSync(lockPath, "utf8"));
      const appMod = lockJson?.modules?.["Shop.App"];
      check(Array.isArray(appMod?.apps) && appMod.apps.length === 1 && appMod.apps[0].name === "ShopApp", `lockfile missing ShopApp entry: ${JSON.stringify(appMod?.apps)}`);
      check(typeof appMod?.apps?.[0]?.flagsSchemaHash === "string" && appMod.apps[0].flagsSchemaHash.length === 64, "lockfile ShopApp must have 64-char flagsSchemaHash");
      check(typeof appMod?.apps?.[0]?.viewWitnessHash === "string" && appMod.apps[0].viewWitnessHash.length === 64, "lockfile ShopApp must have 64-char viewWitnessHash");
      check(typeof appMod?.apps?.[0]?.providersHash === "string" && appMod.apps[0].providersHash.length === 64, "lockfile ShopApp must have 64-char providersHash");

      // 6c. `audit --diff` flags Flags schema change (`WireIncompatible`) & `lock --check` rejects drift
      const flagsDir = mkTmp("taut_g0_app_flags_");
      writeFiles(flagsDir, {
        ...baseFiles,
        "src/Shop/Mach.tt": readFileSync(join(baseDir, "src/Shop/Mach.tt"), "utf8").replace("shop_id: Int,", "shop_id: Int,\n  extra: Text,"),
        "src/Shop/App.tt": readFileSync(join(baseDir, "src/Shop/App.tt"), "utf8"),
        "taut.contracts.lock": readFileSync(lockPath, "utf8"),
      });
      const diffFlags = runBin(bin, ["audit", "--diff", baseDir, "--json", flagsDir]);
      const diffFlagsJ = JSON.parse(diffFlags.stdout.trim());
      check(Array.isArray(diffFlagsJ.wire_compat) && diffFlagsJ.wire_compat.some((w: any) => w.kind === "WireIncompatible" && w.symbol === "Flags"), `audit --diff must report WireIncompatible on Flags change: ${diffFlags.stdout}`);
      const lockDriftFlags = runBin(bin, ["lock", "--check", flagsDir]);
      check(lockDriftFlags.status !== 0, `tautc lock --check must block on Flags schema drift: ${lockDriftFlags.stdout}`);
      const semFlags = runBin(bin, ["audit", "--diff", baseDir, "--json", flagsDir]);
      check(semFlags.status !== 0 && semFlags.stdout.includes("WireIncompatible"), `audit --diff must BLOCK with WireIncompatible on Flags change: ${semFlags.stdout}`);

      // 6d. `audit --diff` flags app target change (`ExposureChanged`) & `lock --check` + `--semantic` block
      const targetDir = mkTmp("taut_g0_app_target_");
      writeFiles(targetDir, {
        ...baseFiles,
        "src/Shop/Mach.tt": readFileSync(join(baseDir, "src/Shop/Mach.tt"), "utf8"),
        "src/Shop/App.tt": readFileSync(join(baseDir, "src/Shop/App.tt"), "utf8")
          .replace("pub fn handle_defect", "pub fn run_fetch2(c: Shop.Mach.Cmd) -> Shop.Mach.ServerMsg = match c {\n  Fetch(n) => Shop.Mach.ServerMsg.Finished(n + 2),\n}\n\npub fn handle_defect")
          .replace("perform: run_fetch,", "perform: run_fetch2,"),
        "taut.contracts.lock": readFileSync(lockPath, "utf8"),
      });
      const diffTarget = runBin(bin, ["audit", "--diff", baseDir, "--json", targetDir]);
      const diffTargetJ = JSON.parse(diffTarget.stdout.trim());
      check(diffTargetJ.findings.some((d: any) => d.kind === "ExposureChanged" && d.symbol === "ShopApp"), `audit --diff must report ExposureChanged on app target change: ${diffTarget.stdout}`);
      const semTarget = runBin(bin, ["audit", "--diff", baseDir, "--json", targetDir]);
      check(semTarget.status !== 0 && semTarget.stdout.includes("ExposureChanged"), `audit --diff must BLOCK with ExposureChanged on app target change: ${semTarget.stdout}`);

      // 6e. `audit --diff` flags view witness change (`ViewBehaviorChanged`) & `--semantic` blocks
      const viewDir = mkTmp("taut_g0_app_view_");
      writeFiles(viewDir, {
        ...baseFiles,
        "src/Shop/Mach.tt": readFileSync(join(baseDir, "src/Shop/Mach.tt"), "utf8").replace('"Go"', '"Click Now"'),
        "src/Shop/App.tt": readFileSync(join(baseDir, "src/Shop/App.tt"), "utf8"),
        "taut.contracts.lock": readFileSync(lockPath, "utf8"),
      });
      const diffView = runBin(bin, ["audit", "--diff", baseDir, "--json", viewDir]);
      const diffViewJ = JSON.parse(diffView.stdout.trim());
      check(diffViewJ.findings.some((d: any) => d.kind === "ViewBehaviorChanged" && d.symbol === "shop_view"), `audit --diff must report ViewBehaviorChanged on view witness change: ${diffView.stdout}`);
      // Rewording a control needs a reader. Disconnecting it changes the policy.
      check(runBin(bin, ["lock", "--check", viewDir]).status === 0, "a new label must not make the lock stale");
      const viewMach = join(viewDir, "src/Shop/Mach.tt");
      const rewired = readFileSync(viewMach, "utf8").replace(", on_click: UiMsg.Start", "");
      writeFileSync(viewMach, rewired);
      const lockDriftView = runBin(bin, ["lock", "--check", viewDir]);
      check(lockDriftView.status !== 0, `tautc lock --check must block on view witness drift: ${lockDriftView.stdout}`);
    }

    // =========================================================================
    // §7. Nested Re-Entrant Dispatch Preserves Strict FIFO Command Order
    //     (`perform A` strictly before `perform B`) + Hostile Flags Fail-Closed
    // =========================================================================
    {
      const fifoDir = mkTmp("taut_g0_fifo_");
      const fifoOut = join(fifoDir, "out");
      writeFiles(fifoDir, {
        "taut.toml": `[package]\nname = "fifo_app"\nversion = "0.1.0"\n`,
        "src/Fifo/Mach.tt": `module Fifo.Mach
realm shared

pub struct Flags {
  seed: Int,
}

pub type State = | S(Int)
pub type UiMsg = | MsgA | MsgB
pub type ServerMsg = | Done(Text) | Err(Text)
pub type Cmd = | CmdA | CmdB

pub fn init(f: Flags) -> (State, Array(Cmd)) = (S(f.seed), [])

pub fn on_ui(s: State, m: UiMsg) -> (State, Array(Cmd)) = match m {
  MsgA => match s {
    S(n) => (S(n + 1), [CmdA]),
  },
  MsgB => match s {
    S(n) => (S(n + 10), [CmdB]),
  },
}

pub fn on_server(s: State, m: ServerMsg) -> (State, Array(Cmd)) = (s, [])

pub export machine FifoMach {
  state: State,
  flags: Flags,
  ui_msg: UiMsg,
  server_msg: ServerMsg,
  cmd: Cmd,
  init: init,
  on_ui: on_ui,
  on_server: on_server,
}

pub view fifo_view(s: State) -> View(UiMsg) content { Flow } = {
  div() {
    "fifo"
  }
}
`,
        "src/Fifo/App.tt": `module Fifo.App
realm client
import Fifo.Mach

pub fn do_perf(c: Fifo.Mach.Cmd) -> Fifo.Mach.ServerMsg = match c {
  CmdA => Fifo.Mach.ServerMsg.Done("A"),
  CmdB => Fifo.Mach.ServerMsg.Done("B"),
}

pub fn on_def(d: Text) -> Fifo.Mach.ServerMsg = Fifo.Mach.ServerMsg.Err(d)

pub export app FifoApp {
  machine: Fifo.Mach.FifoMach,
  view: Fifo.Mach.fifo_view,
  perform: do_perf,
  on_defect: on_def,
}
`,
      });
      const bFifo = runBin(bin, ["build", "--js", fifoDir, "--out", fifoOut]);
      check(bFifo.status === 0, `fifo_app build --js failed: ${bFifo.stdout}\n${bFifo.stderr}`);

      // 7a. Split-channel machine facade nested dispatch FIFO order
      const machMod = await import(pathToFileURL(join(fifoOut, "Fifo.Mach.mjs")).href);
      // Hostile flags fail closed before init!
      let badFlagsThrew = false;
      try {
        machMod.createFifoMach({ seed: "not-an-int" });
      } catch (e: any) {
        badFlagsThrew = e instanceof TypeError && "boundaryError" in e && Boolean(e.boundaryError);
      }
      check(badFlagsThrew, "createFifoMach must fail closed on invalid flags");

      const store = machMod.createFifoMach({ seed: 1 });
      let triggeredB = false;
      store.subscribe(() => {
        if (!triggeredB) {
          triggeredB = true;
          store.dispatch("MsgB");
        }
      });
      const resM = store.dispatch("MsgA");
      check(resM.ok === true, `nested dispatch on split machine failed: ${JSON.stringify(resM)}`);
      check(resM.value.commands.length === 2 && resM.value.commands[0] === "CmdA" && resM.value.commands[1] === "CmdB", `split machine nested dispatch MUST preserve FIFO [CmdA, CmdB], got ${JSON.stringify(resM.value.commands)}`);
      check(store.getSnapshot().value === 12, `expected S(12) after MsgA+MsgB, got ${JSON.stringify(store.getSnapshot())}`);

      // Post-destroy() dispatch is ignored
      store.destroy();
      const postD = store.dispatch("MsgA");
      check(postD.ok === true && postD.value.commands.length === 0 && store.getSnapshot().value === 12, `post-destroy dispatch must be ignored: ${JSON.stringify(postD)}`);

      // 7b. App facade `createController` / `mount` nested dispatch FIFO + hostile flags + structural isolation
      const appMod = await import(pathToFileURL(join(fifoOut, "Fifo.App.mjs")).href);
      let badAppFlags = false;
      try {
        appMod.createController({ seed: "bad" });
      } catch (e: any) {
        badAppFlags = e instanceof TypeError && "boundaryError" in e && Boolean(e.boundaryError);
      }
      check(badAppFlags, "app createController must reject invalid flags before init");

      const ctrl = appMod.createController({ seed: 5 });
      check(!("_dispatchServer" in ctrl) && !("dispatchServer" in ctrl), "app controller must NOT expose _dispatchServer");
      ctrl.start();
      let triggeredAppB = false;
      ctrl.subscribe(() => {
        if (!triggeredAppB) {
          triggeredAppB = true;
          ctrl.dispatch("MsgB");
        }
      });
      const resA = ctrl.dispatch("MsgA");
      check(resA.ok === true && resA.value.commands.length === 2 && resA.value.commands[0] === "CmdA" && resA.value.commands[1] === "CmdB", `app nested dispatch MUST preserve FIFO [CmdA, CmdB], got ${JSON.stringify(resA.value.commands)}`);
      check(ctrl.getSnapshot().value === 16, `expected S(16) after MsgA+MsgB on app controller, got ${JSON.stringify(ctrl.getSnapshot())}`);
      // Forged ServerMsg rejected by app controller dispatch()
      const forgedApp = ctrl.dispatch({ tag: "Done", value: "forged" });
      check(forgedApp.ok === false, `app dispatch must reject forged ServerMsg: ${JSON.stringify(forgedApp)}`);
      ctrl.destroy();

      // Verify mount(el, flags)
      const hostEl: any = {};
      const mounted = appMod.mount(hostEl, { seed: 3 });
      check(mounted.controller.getSnapshot().value === 3 && hostEl.__tautVNode != null, "app mount(el, flags) must render initial view");
      mounted.unmount();
    }

    // =========================================================================
    // §8. 6B-FU2: Explicit `fn(tx: Std.Sql.Tx(Std.Sql.TxScope))` Region Escape
    //     Caught Statically (let-alias, tuple-wrap, named-fn capture, after_commit)!
    // =========================================================================
    {
      const sqlHeader = `module SqlEsc.Test
realm server
import Std.Sql
`;
      // 8a. Let-aliased explicitly-annotated `tx` escaping via closure
      const rAlias = checkProject(bin, {
        "src/SqlEsc/Test.tt": `${sqlHeader}
pub struct BoxFn {
  cb: fn() -> Unit,
}

pub fn bad_alias() -> BoxFn fails { Std.Sql.SqlError } uses { Std.Sql.Db, Write } =
  Std.Sql.transaction(body: fn(tx: Std.Sql.Tx(Std.Sql.TxScope)) => {
    let alias = tx
    BoxFn { cb: fn() => {
      let _ = alias
      ()
    } }
  })?
`,
      });
      check(!rAlias.ok && rAlias.codes.includes("RegionEscape"), `6B-FU2 let-aliased explicit Tx(TxScope) must fail with RegionEscape, got ok=${rAlias.ok} codes=${JSON.stringify(rAlias.codes)}`);

      // 8b. Tuple-wrapped explicitly-annotated `tx` closure escaping
      const rTuple = checkProject(bin, {
        "src/SqlEsc/Test.tt": `${sqlHeader}
pub fn bad_tuple() -> (Int, fn() -> Unit) fails { Std.Sql.SqlError } uses { Std.Sql.Db, Write } =
  Std.Sql.transaction(body: fn(tx: Std.Sql.Tx(Std.Sql.TxScope)) => {
    let f = fn() => {
      let _ = tx
      ()
    }
    (1, f)
  })?
`,
      });
      check(!rTuple.ok && rTuple.codes.includes("RegionEscape"), `6B-FU2 tuple-wrapped explicit Tx(TxScope) must fail with RegionEscape, got ok=${rTuple.ok} codes=${JSON.stringify(rTuple.codes)}`);

      // 8c. Captured by named helper function called inside transaction
      const rNamedCall = checkProject(bin, {
        "src/SqlEsc/Test.tt": `${sqlHeader}
pub struct BoxFn {
  cb: fn() -> Unit,
}

pub fn wrap_tx(tx: Std.Sql.Tx(Std.Sql.TxScope)) -> BoxFn = BoxFn { cb: fn() => {
  let _ = tx
  ()
} }

pub fn bad_named_call() -> BoxFn fails { Std.Sql.SqlError } uses { Std.Sql.Db, Write } =
  Std.Sql.transaction(body: fn(tx: Std.Sql.Tx(Std.Sql.TxScope)) => wrap_tx(tx: tx))?
`,
      });
      check(!rNamedCall.ok && rNamedCall.codes.includes("RegionEscape"), `6B-FU2 named-fn capture of explicit Tx(TxScope) must fail with RegionEscape, got ok=${rNamedCall.ok} codes=${JSON.stringify(rNamedCall.codes)}`);

      // 8d. Named helper function passed directly as callback to `Sql.transaction(body: wrap_tx)`
      const rNamedDirect = checkProject(bin, {
        "src/SqlEsc/Test.tt": `${sqlHeader}
pub struct BoxFn {
  cb: fn() -> Unit,
}

pub fn wrap_tx(tx: Std.Sql.Tx(Std.Sql.TxScope)) -> BoxFn = BoxFn { cb: fn() => {
  let _ = tx
  ()
} }

pub fn bad_named_direct() -> BoxFn fails { Std.Sql.SqlError } uses { Std.Sql.Db, Write } =
  Std.Sql.transaction(body: wrap_tx)?
`,
      });
      check(!rNamedDirect.ok && rNamedDirect.codes.includes("RegionEscape"), `6B-FU2 direct named-fn callback capturing Tx(TxScope) must fail with RegionEscape, got ok=${rNamedDirect.ok} codes=${JSON.stringify(rNamedDirect.codes)}`);

      // 8e. Explicit `tx: Std.Sql.Tx(Std.Sql.TxScope)` let-aliased into `Sql.after_commit`
      const rAfterCommit = checkProject(bin, {
        "src/SqlEsc/Test.tt": `${sqlHeader}
pub fn bad_after_commit() -> Unit fails { Std.Sql.SqlError } uses { Std.Sql.Db, Write } =
  Std.Sql.transaction(body: fn(tx: Std.Sql.Tx(Std.Sql.TxScope)) => {
    let alias = tx
    Std.Sql.after_commit(tx: tx, f: fn() => {
      let _ = alias
      ()
    })
  })?
`,
      });
      check(!rAfterCommit.ok && rAfterCommit.codes.includes("RegionEscape"), `6B-FU2 explicit Tx(TxScope) let-aliased in after_commit must fail with RegionEscape, got ok=${rAfterCommit.ok} codes=${JSON.stringify(rAfterCommit.codes)}`);

      // 8f. Positive control: valid explicit `fn(tx: Std.Sql.Tx(Std.Sql.TxScope))` returning Int passes!
      const rOkSql = checkProject(bin, {
        "src/SqlEsc/Test.tt": `${sqlHeader}
pub fn helper_ok(tx: Std.Sql.Tx(Std.Sql.TxScope)) -> Int = 42

pub fn good_tx() -> Int fails { Std.Sql.SqlError } uses { Std.Sql.Db, Write } =
  Std.Sql.transaction(body: fn(tx: Std.Sql.Tx(Std.Sql.TxScope)) => {
    let n = helper_ok(tx: tx)
    Std.Sql.after_commit(tx: tx, f: fn() => ())
    n
  })?
`,
      });
      check(rOkSql.ok, `Valid explicit Tx(TxScope) transaction must pass: ${rOkSql.raw}`);
    }

    const zombies = countZombieZ3();
    check(zombies === 0, `expected zombieZ3=0, found ${zombies}`);
    console.log(`[diff_gate0_machine_app] ${passed} passed, ${failed} failed (zombieZ3=${zombies})`);
    if (failed > 0) process.exit(1);
  } finally {
    for (const d of temps) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {}
    }
  }
}

await main();
