import { check, parseBin, run, runCases } from "./helpers/harness.ts";
import { checkCodes, project } from "./helpers/ui_project.ts";
import { auditReview } from "./rulesV1.ts";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const bin = parseBin();

const machine = `module Shop.Mach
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
    button(kind: Button, on_click: UiMsg.Start) { "Go" }
  }
}
`;

const app = `module Shop.App
realm client
import Shop.Mach

pub fn no_needs(s: Shop.Mach.State) -> Array(Int) = []
pub fn read_shop(n: Int) -> Shop.Mach.ServerMsg uses { Async } = Shop.Mach.ServerMsg.Finished(n)
pub fn run_fetch(c: Shop.Mach.Cmd) -> Shop.Mach.ServerMsg = Shop.Mach.ServerMsg.Finished(1)
pub fn run_twice(c: Shop.Mach.Cmd) -> Shop.Mach.ServerMsg = Shop.Mach.ServerMsg.Finished(2)
pub fn on_defect(d: Text) -> Shop.Mach.ServerMsg = Shop.Mach.ServerMsg.Failed(d)

pub export app ShopApp {
  machine: Shop.Mach.ShopMachine,
  view: Shop.Mach.shop_view,
  needs: no_needs,
  load: read_shop,
  perform: run_fetch,
  on_defect: on_defect,
}
`;

type Edit = readonly [from: string, to: string];

function edited(source: string, edits: readonly Edit[]): string {
  return edits.reduce((text, [from, to]) => {
    if (!text.includes(from)) throw new Error(`the fixture no longer contains ${from}`);
    return text.replace(from, to);
  }, source);
}

const charge = `pub fn charge(cents: Int) -> Shop.Mach.ServerMsg uses { Async, Write, NonIdempotent } = Shop.Mach.ServerMsg.Finished(cents)
pub fn run_fetch(c: Shop.Mach.Cmd) -> Shop.Mach.ServerMsg uses { Async, Write, NonIdempotent } = match c {
  Fetch(FETCHED) => charge(cents: CENTS).await,
}`;
const runFetch = "pub fn run_fetch(c: Shop.Mach.Cmd) -> Shop.Mach.ServerMsg = Shop.Mach.ServerMsg.Finished(1)";

interface RuleCase { id: string; machine?: Edit[]; app?: Edit[]; code?: string }

const rules: RuleCase[] = [
  { id: "a valid app" },
  { id: "a view forges a server message", code: "TypeMismatch", machine: [["UiMsg.Start)", "ServerMsg.Finished(9))"]] },
  {
    id: "one message channel",
    code: "SingleMsgMachineForbiddenInApp",
    machine: [["  ui_msg: UiMsg,\n  server_msg: ServerMsg,\n", "  msg: UiMsg,\n"], ["  on_ui: on_ui,\n  on_server: on_server,\n", "  update: on_ui,\n"]],
  },
  { id: "load writes", code: "LoadEffectForbidden", app: [["uses { Async }", "uses { Async, Write }"]] },
  { id: "load is not idempotent", code: "LoadEffectForbidden", app: [["uses { Async }", "uses { Async, NonIdempotent }"]] },
  { id: "an unrelated helper is called load", app: [["pub fn on_defect", "pub fn load(x: Int) -> Int uses { Write } = x\npub fn on_defect"]] },
  { id: "on_defect takes the failed command", app: [["import Shop.Mach\n", "import Shop.Mach\nimport Core.Option\n"], ["on_defect(d: Text)", "on_defect(d: Text, _cmd: Option(Shop.Mach.Cmd))"]] },
  { id: "on_defect takes a command that may be missing", code: "InvalidAppDecl", app: [["on_defect(d: Text)", "on_defect(d: Text, _cmd: Shop.Mach.Cmd)"]] },
  { id: "on_defect takes another type", code: "InvalidAppDecl", app: [["import Shop.Mach\n", "import Shop.Mach\nimport Core.Option\n"], ["on_defect(d: Text)", "on_defect(d: Text, _cmd: Option(Int))"]] },
  { id: "on_defect takes the failed need", app: [["import Shop.Mach\n", "import Shop.Mach\nimport Core.Option\n"], ["on_defect(d: Text)", "on_defect(d: Text, _cmd: Option(Shop.Mach.Cmd), _need: Option(Int))"]] },
  { id: "on_defect takes a need of another type", code: "InvalidAppDecl", app: [["import Shop.Mach\n", "import Shop.Mach\nimport Core.Option\n"], ["on_defect(d: Text)", "on_defect(d: Text, _cmd: Option(Shop.Mach.Cmd), _need: Option(Text))"]] },
  { id: "on_defect takes a need without needs", code: "InvalidAppDecl", app: [["import Shop.Mach\n", "import Shop.Mach\nimport Core.Option\n"], ["  needs: no_needs,\n  load: read_shop,\n", ""], ["on_defect(d: Text)", "on_defect(d: Text, _cmd: Option(Shop.Mach.Cmd), _need: Option(Int))"]] },
  { id: "app in a shared module", code: "AppRealmViolation", app: [["realm client", "realm shared"]] },
  {
    id: "a charge without an operation key",
    code: "MissingOpKeyOnNonIdempotentCmd",
    app: [[runFetch, charge.replace("FETCHED", "n").replace("CENTS", "n")]],
  },
  {
    id: "a charge with an operation key",
    machine: [
      ["pub type Cmd =\n  | Fetch(Int)", "pub struct OpKey { install_id: Text, seq: Int }\npub struct Intent { attempt: OpKey, cents: Int }\npub type Cmd =\n  | Fetch(Intent)"],
      ["[Fetch(n)]", '[Fetch(Intent { attempt: OpKey { install_id: "i", seq: n }, cents: n })]'],
    ],
    app: [[runFetch, charge.replace("FETCHED", "intent").replace("CENTS", "intent.cents")]],
  },
];

await runCases(rules, (c) => {
  const codes = checkCodes({ "Shop/Mach.tt": edited(machine, c.machine ?? []), "Shop/App.tt": edited(app, c.app ?? []) });
  const ok = c.code === undefined ? codes.length === 0 : codes.includes(c.code);
  if (!ok) throw new Error(`expected ${c.code ?? "no diagnostics"}, got ${codes.join(", ") || "none"}`);
});

// A lock approves an app. A later change to what it does or accepts needs a new review.
const base = project({ "Shop/Mach.tt": machine, "Shop/App.tt": app });
check(run(bin, ["lock", base]).status === 0, "lock an app");
check(run(bin, ["lock", "--check", base]).status === 0, "an unchanged app matches its lock");

interface ReviewCase { id: string; file: "Mach" | "App"; edit: Edit; kind: string; symbol: string; lock: "current" | "stale" }

await runCases<ReviewCase>([
  { id: "flags gain a field", file: "Mach", edit: ["shop_id: Int,", "shop_id: Int,\n  extra: Text,"], kind: "WireIncompatible", symbol: "Flags", lock: "stale" },
  { id: "another function performs commands", file: "App", edit: ["perform: run_fetch", "perform: run_twice"], kind: "ExposureChanged", symbol: "ShopApp", lock: "stale" },
  { id: "a button is relabelled", file: "Mach", edit: ['"Go"', '"Click"'], kind: "ViewBehaviorChanged", symbol: "shop_view", lock: "current" },
  { id: "a button is disconnected", file: "Mach", edit: [", on_click: UiMsg.Start", ""], kind: "ViewBehaviorChanged", symbol: "shop_view", lock: "stale" },
], (c) => {
  const changed = project({});
  cpSync(base, changed, { recursive: true });
  const file = join(changed, `src/Shop/${c.file}.tt`);
  writeFileSync(file, edited(readFileSync(file, "utf8"), [c.edit]));
  const review = auditReview(run(bin, ["audit", "--diff", base, "--json", changed]).stdout);
  const kinds = [...review.kinds(c.symbol), ...review.wire_compat.filter((w) => w.symbol === c.symbol).map((w) => w.kind)];
  if (!kinds.includes(c.kind)) throw new Error(`audit --diff reports ${kinds.join(", ") || "nothing"} for ${c.symbol}`);
  if ((run(bin, ["lock", "--check", changed]).status === 0) !== (c.lock === "current")) throw new Error(`the lock must be ${c.lock}`);
});

// A transaction handle must not outlive its transaction, whatever carries it out.
const transaction = (result: string, body: string): Record<string, string> => ({
  "Esc.tt": `module Esc
realm server
import Std.Sql

pub struct Box {
  cb: fn() -> Unit,
}

pub fn wrap(tx: Std.Sql.Tx(Std.Sql.TxScope)) -> Box = Box { cb: fn() => {
  let _ = tx
  ()
} }

pub fn go() -> ${result} fails { Std.Sql.SqlError } uses { Std.Sql.Db, Write } =
  Std.Sql.transaction(body: ${body})?
`,
});
const scoped = "fn(tx: Std.Sql.Tx(Std.Sql.TxScope)) =>";

await runCases([
  { id: "tx stays inside", result: "Int", body: `${scoped} 1`, escapes: false },
  { id: "tx leaves through an alias", result: "Box", body: `${scoped} {\n    let alias = tx\n    Box { cb: fn() => {\n      let _ = alias\n      ()\n    } }\n  }`, escapes: true },
  { id: "tx leaves in a tuple", result: "(Int, fn() -> Unit)", body: `${scoped} (1, fn() => {\n    let _ = tx\n    ()\n  })`, escapes: true },
  { id: "tx leaves through a named function", result: "Box", body: `${scoped} wrap(tx: tx)`, escapes: true },
  { id: "tx leaves through a named callback", result: "Box", body: "wrap", escapes: true },
], (c) => {
  const codes = checkCodes(transaction(c.result, c.body));
  if (c.escapes !== codes.includes("RegionEscape") || (!c.escapes && codes.length > 0)) throw new Error(`got ${codes.join(", ") || "no diagnostics"}`);
});
