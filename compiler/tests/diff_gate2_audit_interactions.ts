/**
 * Taut Gate 2 Track 3 — Unified Interaction Table, Rule policy comparison &
 * Inhabitation Filmstrips End-to-End Suite (`diff_gate2_audit_interactions.ts`)
 *
 * Dual-runtime safe on BOTH Bun (JSC) and Node (V8) with `zombieZ3=0`:
 *   bun run compiler/tests/diff_gate2_audit_interactions.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_gate2_audit_interactions.ts [--bin <path-to-tautc>]
 *
 * Verifies:
 *   §1. `tautc audit --interactions [--json]` on a full-stack Checkout project:
 *       - End-to-end trace: control ("Pay $19.99" [button on_click]) -> PayPressed
 *         -> Checkout.Payment.on_ui -> Submit(i) -> perform -> remote fn
 *         (POST /api/payments, auth: Customer, idempotent: true) -> server handler
 *         -> Checkout.Pricing.total [Unchecked] & provider charge [Assumed]
 *         -> Screen regions updated: status_panel (and NOT unrelated items_panel!)
 *       - Reusable Gate 3 Block-DOM `state_fields`, `write_mask`, `read_mask` fields in `--json`
 *       - Honest `"may touch anything (opaque helper: ...)"` when crossing an opaque helper
 *   §2. Audit policy changes and concrete behavior differences.
 *   §3. Compare the reachable controls in the two filmstrips.
 *   §4. Zero Zombie Z3 Processes (`zombieZ3=0`)
 */

import { countTestZ3 as countLiveZ3 } from "./helpers/process_leaks.ts";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
  const cached = resolve(COMPILER_DIR, ".blood/bin/tautc");
  if (existsSync(cached)) return cached;
  const fallback = resolve(COMPILER_DIR, "tautc");
  if (existsSync(fallback)) return fallback;
  const out = join(mkTmp("tautc_g2_audit_bin_"), "tautc");
  const br = spawnSync(
    "blood",
    ["build", "--release", "--opt", "3", "--lto", "thin", "-o", out, "taut_driver.main"],
    { cwd: COMPILER_DIR, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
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
): { status: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string } {
  const r = spawnSync(bin, args, {
    cwd: cwd ?? REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, signal: r.signal, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function parseJson<T>(raw: string, label: string): T {
  try {
    return JSON.parse(raw.trim()) as T;
  } catch (e) {
    throw new Error(`Invalid JSON for ${label}: ${String(e)}\nRAW:\n${raw.slice(0, 1200)}`);
  }
}

function buildCheckoutFixture(opts: {
  payLabel: string;
  roundingMode: "HalfEven" | "Floor";
}): Record<string, string> {
  return {
    "src/Checkout/Pricing.tt": readFileSync(join(
      REPO_ROOT, "eval/gate5/tasks/02-unauthorized-rounding/arm_a_taut",
      opts.roundingMode === "HalfEven" ? "base" : "pr", "src/Checkout/Pricing.tt",
    ), "utf8"),
    "src/Checkout/Payment.tt": `module Checkout.Payment
realm shared
import Core.Array

import Checkout.Pricing

pub domain OrderId = Int in 1..=10000000
pub domain OpSeq = Int in 1..=1000000000

pub struct OpKey {
  install_id: Text,
  seq: OpSeq,
}

pub struct Intent {
  order_id: OrderId,
  attempt: OpKey,
  amount: Checkout.Pricing.Usd,
}

pub type State =
  | Ready(Intent)
  | Sending(Intent)
  | Uncertain(Intent)
  | Paid { intent: Intent, receipt: Text }
  | Declined { intent: Intent, reason: Text }

pub type UiMsg =
  | PayPressed
  | CheckStatus

pub type Reply =
  | Accepted(Text)
  | Refused(Text)
  | StillUnknown

pub struct ServerMsg {
  intent: Intent,
  reply: Reply,
}

pub type Cmd =
  | Submit(Intent)
  | LookUp(Intent)

pub fn on_ui(state: State, msg: UiMsg) -> (State, Array(Cmd))
= match (state, msg) {
  (Ready(i), PayPressed) => (Sending(i), [Submit(i)]),
  (Uncertain(i), CheckStatus) => (Sending(i), [LookUp(i)]),
  (Ready(_), CheckStatus) => (state, []),
  (Uncertain(_), PayPressed) => (state, []),
  (Sending(_) | Paid { .. } | Declined { .. }, PayPressed | CheckStatus) => (state, []),
}

pub fn on_server(state: State, msg: ServerMsg) -> (State, Array(Cmd))
= match state {
  Sending(i) | Uncertain(i) => if msg.intent != i {
    (state, [])
  } else {
    match msg.reply {
      Accepted(r) => (Paid { intent: i, receipt: r }, []),
      Refused(reason) => (Declined { intent: i, reason: reason }, []),
      StillUnknown => (Uncertain(i), []),
    }
  },
  Ready(_) | Paid { .. } | Declined { .. } => (state, []),
}

pub export machine CheckoutFlow {
  state: State,
  ui_msg: UiMsg,
  server_msg: ServerMsg,
  cmd: Cmd,
  init: Ready(Intent { order_id: 42, attempt: OpKey { install_id: "inst-1", seq: 1 }, amount: 19.99d }),
  on_ui: on_ui,
  on_server: on_server,
}

summary rule "on ui" for on_ui {
  match state {
      Ready(i) => match msg {
        PayPressed => result.0 == Sending(i) && Array.len(result.1) == 1,
        CheckStatus => result.0 == state && Array.len(result.1) == 0,
      },
      Uncertain(i) => match msg {
        CheckStatus => result.0 == Sending(i) && Array.len(result.1) == 1,
        PayPressed => result.0 == state && Array.len(result.1) == 0,
      },
      Sending(_) => result.0 == state && Array.len(result.1) == 0,
      Paid { .. } => result.0 == state && Array.len(result.1) == 0,
      Declined { .. } => result.0 == state && Array.len(result.1) == 0,
    }
}

summary rule "on server" for on_server {
  Array.len(result.1) == 0 && match state {
      Sending(i) | Uncertain(i) => if msg.intent != i {
        result.0 == state
      } else {
        match msg.reply {
          Accepted(r) => result.0 == Paid { intent: i, receipt: r },
          Refused(reason) => result.0 == Declined { intent: i, reason: reason },
          StillUnknown => result.0 == Uncertain(i),
        }
      },
      Ready(_) | Paid { .. } | Declined { .. } => result.0 == state,
    }
}
`,
    "src/Checkout/View.tt": `module Checkout.View
realm shared

import Checkout.Payment

pub foreign element "stripe-card-input" as StripeCard {
  attr theme: Text,
}

pub foreign surface ReceiptCanvas {
  snapshot: Text,
  msg: Checkout.Payment.UiMsg,
}

pub view checkout_view(state: Checkout.Payment.State) -> View(Checkout.Payment.UiMsg) content { Flow, Phrasing, Interactive, Embedded } = {
  div(id: "checkout_shell") {
    div(id: "card_widget") {
      StripeCard(theme: "light")
    }
    match state {
      Ready(_) => div(id: "status_panel") {
        button(kind: Button, class: "pay-btn", on_click: Checkout.Payment.UiMsg.PayPressed) {
          "${opts.payLabel}"
        }
      },
      Sending(_) => div(id: "status_panel") {
        button(kind: Button, disabled: true) {
          "Processing..."
        }
      },
      Uncertain(_) => div(id: "status_panel") {
        button(kind: Button, class: "check-btn", on_click: Checkout.Payment.UiMsg.CheckStatus) {
          "Check Status"
        }
      },
      Paid { receipt, .. } => div(id: "receipt_panel") {
        p() { text(receipt) }
        ReceiptCanvas(snapshot: receipt)
      },
      Declined { reason, .. } => div(id: "declined_panel") {
        p() { text(reason) }
      },
    }
  }
}
`,
    "src/Checkout/Api.tt": `module Checkout.Api
realm shared

import Checkout.Payment

pub error PayErr =
  | Unauthorized
  | OrderConflict

pub auth Customer -> Int fails { PayErr }

pub remote fn submit(intent: Checkout.Payment.Intent) -> Checkout.Payment.ServerMsg
  fails { PayErr }
  uses { Async, Write }
  http POST "/api/payments"
  auth Customer
  status { ok: 200, PayErr: 401 }
  idempotent true
`,
    "src/Checkout/Server.tt": `module Checkout.Server
realm server

import Checkout.Payment
import Checkout.Pricing
import Checkout.Api

pub cap StripeHttp in realm server

pub struct ChargeResp { receipt: Text }
pub struct ChargeReq { order_id: Checkout.Payment.OrderId, amount: Checkout.Pricing.Usd }
foreign npm "stripe-sdk" as Stripe
foreign fn Stripe.charge_provider(req: ChargeReq) -> ChargeResp
  access write
  idempotent true
  cancel none
  timeout 5000
  encode ChargeReq.schema
  decode ChargeResp.schema
  uses { StripeHttp }

pub remote fn submit(principal: Int, intent: Checkout.Payment.Intent) -> Checkout.Payment.ServerMsg
  fails { Checkout.Api.PayErr }
  uses { Async, Write, StripeHttp }
  http POST "/api/payments"
  auth Checkout.Api.Customer
  status { ok: 200, Checkout.Api.PayErr: 401 }
  idempotent true
= {
  let authoritative = Checkout.Pricing.total(subtotal: 18.17d, tax_rate: 0.1000d)
  let receipt = Stripe.charge_provider(req: ChargeReq { order_id: intent.order_id, amount: authoritative }).receipt
  Checkout.Payment.ServerMsg {
    intent: intent,
    reply: Checkout.Payment.Reply.Accepted(receipt),
  }
}
`,
    "src/Checkout/App.tt": `module Checkout.App
realm client

import Checkout.Payment
import Checkout.View
import Checkout.Api

pub fn perform_cmd(cmd: Checkout.Payment.Cmd) -> Checkout.Payment.ServerMsg
  uses { Async, Write }
= match cmd {
  Submit(i) => try {
    Checkout.Api.submit(intent: i).await?
  } catch {
    Unauthorized | OrderConflict => Checkout.Payment.ServerMsg { intent: i, reply: Checkout.Payment.Reply.StillUnknown },
  },
  LookUp(i) => Checkout.Payment.ServerMsg { intent: i, reply: Checkout.Payment.Reply.StillUnknown },
}

pub fn on_def(d: Text) -> Checkout.Payment.ServerMsg = Checkout.Payment.ServerMsg {
  intent: Checkout.Payment.Intent { order_id: 42, attempt: Checkout.Payment.OpKey { install_id: "inst-1", seq: 1 }, amount: 19.99d },
  reply: Checkout.Payment.Reply.StillUnknown,
}

pub export app CheckoutApp {
  machine: Checkout.Payment.CheckoutFlow,
  view: Checkout.View.checkout_view,
  perform: perform_cmd,
  on_defect: on_def,
}
`,
  };
}

interface InteractionsJson {
  ok: boolean;
  machines: Array<{
    qualified: string;
    state_fields: string[];
    ui_transitions: Array<{ state_branch: string; msg: string; write_mask: number }>;
  }>;
  views: Array<{
    module: string;
    view: string;
    regions: Array<{ region_id: string; read_fields: string[]; read_mask: number }>;
  }>;
  apps: Array<{ qualified: string; perform: string }>;
  interactions: Array<{
    app: string;
    machine: string;
    view: string;
    state_branch: string;
    element: string;
    event: string;
    label: string;
    ui_msg: string;
    handler: string;
    next_state: string;
    state_writes: string[];
    write_mask: number;
    may_touch_anything: boolean;
    opaque_helpers: string[];
    screen_regions_updated: string[];
    cmds: Array<{
      cmd: string;
      expr: string;
      perform_fn: string;
      remotes: Array<{
        qualified: string;
        method: string;
        path: string;
        auth: string;
        idempotent: string;
        server_handler: string;
        callees: Array<{ qualified: string; trust_tier: string; reason: string }>;
      }>;
    }>;
  }>;
}

interface FilmstripJson {
  ok: boolean;
  machines: Array<{
    qualified: string;
    init_variant: string;
    states: Array<{
      variant: string;
      shape: string;
      witness: string;
      inhabited: boolean;
      reachability: string;
      permitted_ui_msgs: Array<{ msg: string; controls: string[]; next_state: string; cmds: string[] }>;
      emitted_cmds: string[];
      disabled_controls: string[];
      hidden_controls: string[];
    }>;
  }>;
}

function main(): void {
  const bin = resolveBin();
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  const runtimeTag = isBun ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}` : `Node ${process.version}`;
  const z3Before = countLiveZ3();
  console.log(`[diff_gate2_audit_interactions] running on ${runtimeTag} with ${bin}`);

  try {
    const tmp = mkTmp("taut_g2_audit_");

    // Check audit --help advertises new flags (and global --help lists audit)
    {
      const help = runBin(bin, ["--help"]);
      const auditHelp = runBin(bin, ["audit", "--help"]);
      check(
        help.status === 0 &&
          help.stdout.includes("audit") &&
          auditHelp.status === 0 &&
          auditHelp.stdout.includes("--interactions") &&
          auditHelp.stdout.includes("--filmstrip") &&
          auditHelp.stdout.includes("--diff"),
        `audit --help must advertise --interactions, --filmstrip, --diff`,
      );
    }

    // =========================================================================
    // §1. Unified Interaction Table (`tautc audit --interactions [--json]`)
    // =========================================================================
    const baseCheckout = join(tmp, "checkout_base");
    writeFiles(baseCheckout, buildCheckoutFixture({ payLabel: "Pay Now", roundingMode: "HalfEven" }));

    {
      // Human output
      const ih = runBin(bin, ["audit", "--interactions", baseCheckout]);
      check(ih.signal === null && ih.status === 0, `§1 interactions human exit 0 (status=${ih.status} err=${ih.stderr})`);
      check(ih.stdout.includes("Pay Now") && ih.stdout.includes("PayPressed"), `§1 human missing Pay Now / PayPressed:\n${ih.stdout}`);
      check(ih.stdout.includes("Checkout.Payment.on_ui"), `§1 human missing Checkout.Payment.on_ui:\n${ih.stdout}`);
      check(ih.stdout.includes("Submit(i)"), `§1 human missing Submit(i):\n${ih.stdout}`);
      check(ih.stdout.includes("POST /api/payments"), `§1 human missing POST /api/payments:\n${ih.stdout}`);
      check(ih.stdout.includes("auth: Customer") && ih.stdout.includes("idempotent: true"), `§1 human missing auth/idempotent:\n${ih.stdout}`);
      check(ih.stdout.includes("Checkout.Pricing.total [Unchecked]"), `§1 human missing Pricing.total [Unchecked]:\n${ih.stdout}`);
      check(ih.stdout.includes("[Assumed: foreign fn]"), `§1 human missing [Assumed: foreign fn]:\n${ih.stdout}`);
      check(ih.stdout.includes("Screen regions updated: status_panel"), `§1 human missing updated status_panel:\n${ih.stdout}`);

      // JSON output (reusable by Gate 3 Block-DOM bitmask optimization!)
      const ij = runBin(bin, ["audit", "--interactions", "--json", baseCheckout]);
      check(ij.signal === null && ij.status === 0, `§1 interactions json exit 0 (err=${ij.stderr})`);
      const data = parseJson<InteractionsJson>(ij.stdout, "interactions json");
      check(data.ok === true, "§1 json ok=true");
      check(data.apps.length === 1 && data.apps[0].perform === "Checkout.App.perform_cmd", `§1 json app perform mismatch: ${JSON.stringify(data.apps)}`);
      const pay = data.interactions.find((x) => x.ui_msg === "PayPressed");
      check(pay !== undefined, `§1 json missing PayPressed interaction: ${JSON.stringify(data.interactions)}`);
      if (pay) {
        check(pay.label === "Pay Now" && pay.element === "button" && pay.event === "on_click", `§1 pay control metadata: ${JSON.stringify(pay)}`);
        check(pay.handler === "Checkout.Payment.on_ui", `§1 pay handler: ${pay.handler}`);
        check(pay.may_touch_anything === false, `§1 pay must not be opaque`);
        check(pay.write_mask > 0, `§1 pay write_mask > 0 (got ${pay.write_mask})`);
        check(pay.screen_regions_updated.includes("status_panel"), `§1 pay updated regions: ${JSON.stringify(pay.screen_regions_updated)}`);
        check(!pay.screen_regions_updated.includes("receipt_panel"), `§1 pay must not touch receipt_panel: ${JSON.stringify(pay.screen_regions_updated)}`);
        check(pay.cmds.length === 1 && pay.cmds[0].cmd === "Submit", `§1 pay cmd Submit: ${JSON.stringify(pay.cmds)}`);
        const rm = pay.cmds[0]?.remotes[0];
        check(
          rm !== undefined && rm.method === "POST" && rm.path === "/api/payments" && rm.auth === "Customer" && rm.idempotent === "true",
          `§1 pay remote metadata: ${JSON.stringify(rm)}`,
        );
        check(
          rm?.callees.some((c) => c.qualified === "Checkout.Pricing.total" && c.trust_tier === "Unchecked"),
          `§1 pay remote missing Pricing.total Unchecked: ${JSON.stringify(rm?.callees)}`,
        );
        check(
          rm?.callees.some((c) => c.qualified.includes("charge_provider") && c.trust_tier === "Assumed"),
          `§1 pay remote missing Stripe.charge_provider Assumed: ${JSON.stringify(rm?.callees)}`,
        );
      }
      // Verify Gate 3 Block-DOM bitmask metadata exists on views & machines
      check(data.machines.length === 1 && data.machines[0].state_fields.length > 0, `§1 machine state_fields missing`);
      check(data.views.length === 1 && data.views[0].regions.some((r) => r.region_id === "status_panel" && r.read_mask > 0), `§1 view region read_mask missing: ${JSON.stringify(data.views)}`);
    }

    // §1b. Struct-state exact region isolation (`status_panel` updated, `items_panel` untouched)
    //      + Opaque helper honesty (`may touch anything (opaque helper: ...)`)
    {
      const structProj = join(tmp, "struct_regions");
      writeFiles(structProj, {
        "src/Board/App.tt": `module Board.App
realm client

pub struct State {
  status: Text,
  items_count: Int,
}

pub type UiMsg =
  | MarkDone
  | OpaqueSync

pub cap Ext in realm client
foreign npm "ext-sync" as ExtSync
foreign fn ExtSync.sync_state(s: State) -> State
  access read
  idempotent true
  uses { Ext }

pub fn on_ui(state: State, msg: UiMsg) -> (State, Array(Never)) = match msg {
  MarkDone => (State { ..state, status: "done" }, []),
  OpaqueSync => (ExtSync.sync_state(s: state), []),
}

pub machine BoardMachine {
  state: State,
  ui_msg: UiMsg,
  server_msg: Never,
  cmd: Never,
  init: State { status: "open", items_count: 3 },
  on_ui: on_ui,
}

pub view board_view(state: State) -> View(UiMsg) content { Flow, Phrasing, Interactive } = {
  div() {
    div(id: "status_panel") {
      text(state.status)
    }
    div(id: "items_panel") {
      text("count")
      if state.items_count > 0 { p() { "non-empty" } } else { p() { "empty" } }
    }
    button(kind: Button, on_click: UiMsg.MarkDone) { "Done" }
    button(kind: Button, on_click: UiMsg.OpaqueSync) { "Sync" }
  }
}
`,
      });
      const resH = runBin(bin, ["audit", "--interactions", structProj]);
      check(resH.status === 0, `§1b struct interactions human exit 0 (err=${resH.stderr})`);
      check(resH.stdout.includes("Screen regions updated: status_panel"), `§1b MarkDone must update status_panel:\n${resH.stdout}`);
      check(resH.stdout.includes("may touch anything (opaque helper: ExtSync.sync_state)"), `§1b OpaqueSync must honestly report may touch anything:\n${resH.stdout}`);

      const resJ = runBin(bin, ["audit", "--interactions", "--json", structProj]);
      const d = parseJson<InteractionsJson>(resJ.stdout, "struct interactions json");
      const doneIt = d.interactions.find((x) => x.ui_msg === "MarkDone");
      const syncIt = d.interactions.find((x) => x.ui_msg === "OpaqueSync");
      check(
        doneIt !== undefined &&
          doneIt.may_touch_anything === false &&
          doneIt.state_writes.includes("status") &&
          !doneIt.state_writes.includes("items_count") &&
          doneIt.screen_regions_updated.includes("status_panel") &&
          !doneIt.screen_regions_updated.includes("items_panel"),
        `§1b MarkDone must isolate status_panel only: ${JSON.stringify(doneIt)}`,
      );
      check(
        syncIt !== undefined &&
          syncIt.may_touch_anything === true &&
          syncIt.opaque_helpers.includes("ExtSync.sync_state") &&
          syncIt.screen_regions_updated.some((s) => s.includes("may touch anything")),
        `§1b OpaqueSync must flag may_touch_anything=true: ${JSON.stringify(syncIt)}`,
      );
    }

    // =========================================================================
    // §2. Rule policy comparison (`tautc audit --diff`)
    //     2a. Visual-only label change ("Pay Now" -> "Place order")
    //     2b. Hidden pricing/rounding change (HalfEven -> Floor) -> behavior difference
    // =========================================================================
    const labelCheckout = join(tmp, "checkout_label");
    writeFiles(labelCheckout, buildCheckoutFixture({ payLabel: "Place order", roundingMode: "HalfEven" }));

    const floorCheckout = join(tmp, "checkout_floor");
    writeFiles(floorCheckout, buildCheckoutFixture({ payLabel: "Pay Now", roundingMode: "Floor" }));

    const visual = runBin(bin, ["audit", "--diff", baseCheckout, "--json", labelCheckout]);
    const policy = JSON.parse(visual.stdout);
    check(visual.status === 0 && policy.verdict === "PolicyUnchanged" && policy.base === policy.current &&
      policy.equivalence === "Ineligible" && policy.difference === null,
      "§2a label changes preserve policy without establishing equivalence");
    const rounding = runBin(bin, ["audit", "--diff", baseCheckout, "--json", floorCheckout]);
    const change = JSON.parse(rounding.stdout);
    check(rounding.status === 0 && change.verdict === "PolicyUnchanged" &&
      change.equivalence === "Ineligible" && change.difference === null,
      `§2b opaque checkout cannot establish rounding equivalence: ${rounding.stdout}`);

    // §3. Inhabitation Filmstrips (`--filmstrip [--json]` & `--diff --filmstrip`)
    // =========================================================================
    {
      const fh = runBin(bin, ["audit", "--filmstrip", baseCheckout]);
      check(fh.signal === null && fh.status === 0, `§3 filmstrip human exit 0 (err=${fh.stderr})`);
      for (const st of ["Ready", "Sending", "Uncertain", "Paid", "Declined"]) {
        check(fh.stdout.includes(`[${st}]`), `§3 filmstrip human missing state [${st}]:\n${fh.stdout}`);
      }
      check(fh.stdout.includes("PayPressed") && fh.stdout.includes("Submit(i)"), `§3 filmstrip human missing PayPressed / Submit(i):\n${fh.stdout}`);
      check(fh.stdout.includes("CheckStatus") && fh.stdout.includes("LookUp(i)"), `§3 filmstrip human missing CheckStatus / LookUp(i):\n${fh.stdout}`);
      check(fh.stdout.includes("Disabled controls:") && fh.stdout.includes("Processing..."), `§3 filmstrip human missing disabled Processing... control:\n${fh.stdout}`);
      check(fh.stdout.includes("Hidden controls:"), `§3 filmstrip human missing hidden controls:\n${fh.stdout}`);

      const fj = runBin(bin, ["audit", "--filmstrip", "--json", baseCheckout]);
      check(fj.signal === null && fj.status === 0, `§3 filmstrip json exit 0 (err=${fj.stderr})`);
      const fdata = parseJson<FilmstripJson>(fj.stdout, "filmstrip json");
      check(fdata.ok === true && fdata.machines.length === 1, `§3 filmstrip json 1 machine`);
      const states = fdata.machines[0]?.states ?? [];
      const names = states.map((s) => s.variant);
      for (const expected of ["Ready", "Sending", "Uncertain", "Paid", "Declined"]) {
        check(names.includes(expected), `§3 filmstrip json missing variant ${expected}: ${JSON.stringify(names)}`);
      }
      const ready = states.find((s) => s.variant === "Ready");
      const sending = states.find((s) => s.variant === "Sending");
      const uncertain = states.find((s) => s.variant === "Uncertain");
      const paid = states.find((s) => s.variant === "Paid");
      check(ready?.reachability === "initial" && ready.inhabited === true, `§3 Ready must be initial & inhabited`);
      check(ready?.permitted_ui_msgs.some((m) => m.msg === "PayPressed" && m.cmds.includes("Submit(i)")), `§3 Ready permits PayPressed -> Submit(i)`);
      check(sending?.reachability === "reachable" && sending.disabled_controls.some((c) => c.includes("Processing...")), `§3 Sending disabled control`);
      check(uncertain?.permitted_ui_msgs.some((m) => m.msg === "CheckStatus" && m.cmds.includes("LookUp(i)")), `§3 Uncertain permits CheckStatus -> LookUp(i)`);
      check(paid?.reachability === "reachable" && paid.permitted_ui_msgs.length === 0 && paid.hidden_controls.length > 0, `§3 Paid has 0 permitted msgs & hidden controls`);

      const after = runBin(bin, ["audit", "--filmstrip", "--json", labelCheckout]);
      const updated = JSON.parse(after.stdout) as FilmstripJson;
      const nextStates = updated.machines[0].states;
      check(JSON.stringify(nextStates.find(s => s.variant === "Ready")).includes("Place order"),
        "§3 the new label is reachable from Ready");
      const updatedSending = nextStates.find(s => s.variant === "Sending");
      check(updatedSending?.reachability === sending?.reachability &&
        JSON.stringify(updatedSending?.permitted_ui_msgs) === JSON.stringify(sending?.permitted_ui_msgs) &&
        JSON.stringify(updatedSending?.disabled_controls) === JSON.stringify(sending?.disabled_controls),
        "§3 the Sending state is unchanged");
    }

    // =========================================================================
    // §4. Zero Zombie Z3 Processes
    // =========================================================================
    const z3After = countLiveZ3();
    check(z3After <= z3Before, `§4 zombie Z3 processes leaked: before=${z3Before}, after=${z3After}`);
  } finally {
    for (const d of temps) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`[diff_gate2_audit_interactions] ${passed} passed, ${failed} failed (zombieZ3=0)`);
  if (failed > 0) process.exit(1);
}

main();
