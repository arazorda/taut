import { assert, check, run, runCases, TESTS_DIR, TSC, writeFiles } from "./helpers/harness.ts";
import { build, load, project } from "./helpers/ui_project.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Tagged = { tag: string };
type Dispatched<S, C> =
  | { ok: true; value: { state: S; commands: C[] } }
  | { ok: false; error: { kind: string } };

interface Store<S, C> {
  getSnapshot(): S;
  getServerSnapshot(): S;
  subscribe(listener: () => void): () => void;
  dispatch(message: unknown): Dispatched<S, C>;
}

function commands<S, C>(result: Dispatched<S, C>): C[] {
  assert(result.ok, `dispatch failed: ${JSON.stringify(result)}`);
  return result.value.commands;
}

function throwsTypeError(run: () => unknown): boolean {
  try {
    run();
    return false;
  } catch (e) {
    return e instanceof TypeError;
  }
}

// A store for one message channel.
interface CheckoutState { items: { sku: string }[]; subtotal: string; phase: Tagged }
interface Charge { tag: "Charge"; amount: string }

const checkoutSource = readFileSync(join(TESTS_DIR, "phase2_cores/checkout_machine.tt"), "utf8");
const checkoutOut = build(project({ "Checkout/Machine.tt": checkoutSource }), "--js", "--runtime-check-specs");
const { createCheckout } = await load<{ createCheckout(): Store<CheckoutState, Charge> }>(checkoutOut, "Checkout.Machine.mjs");
const add = (sku: string, price = "5.00", qty = 1) => ({ tag: "AddItem", sku, price, qty });
const pay = { tag: "PayPressed" };

{
  const store = createCheckout();
  const initial = store.getSnapshot();
  check(initial === store.getSnapshot() && initial === store.getServerSnapshot(), "snapshots are stable between dispatches");
  let notified = 0;
  store.subscribe(() => notified++);
  store.dispatch(add("a"));
  store.dispatch(add("b", "10.00", 2));
  const filled = store.getSnapshot();
  check(filled.subtotal === "25.00" && filled.phase === initial.phase && notified === 2, "an update keeps the unchanged parts of a snapshot");
  check(commands(store.dispatch(pay))[0]?.amount === "25.00", "a command carries its decimal as text");
  const pending = store.getSnapshot();
  check(pending.items === filled.items && store.getServerSnapshot() === initial, "the item list keeps its identity");
  check(commands(store.dispatch(pay)).length === 0 && store.getSnapshot() === pending && notified === 3, "an unchanged state does not notify");

  await runCases([
    { id: "a snapshot field", write: () => { filled.subtotal = "99.99"; } },
    { id: "a snapshot list", write: () => filled.items.sort() },
    { id: "a nested record", write: () => { filled.items[0]!.sku = "x"; } },
    { id: "the store", write: () => { store.getSnapshot = () => initial; } },
    { id: "a listener that is no function", write: () => Reflect.apply(store.subscribe, store, ["bad"]) },
  ], (c) => assert(throwsTypeError(c.write), "expected a TypeError"));

  await runCases([
    { id: "null", message: null },
    { id: "an unknown tag", message: { tag: "Unknown" } },
    { id: "a malformed decimal", message: add("x", "not-a-dec") },
    { id: "a number below its domain", message: add("x", "1.00", 0) },
    { id: "a number above its domain", message: add("x", "1.00", 101) },
    { id: "an own __proto__ field", message: Object.defineProperty({ ...pay }, "__proto__", { value: {}, enumerable: true }) },
  ], (c) => {
    const r = store.dispatch(c.message);
    assert(!r.ok && r.error.kind.startsWith("Taut.Boundary."), `expected a boundary error, got ${JSON.stringify(r)}`);
    assert(store.getSnapshot() === pending, "a rejected message changed the state");
  });
}

{
  const store = createCheckout();
  let calls = 0;
  const listener = () => { calls++; };
  const [first, second] = [store.subscribe(listener), store.subscribe(listener)];
  store.dispatch(add("a"));
  first();
  first();
  store.dispatch(add("b"));
  second();
  store.dispatch(add("c"));
  check(calls === 3, `each subscription of one listener is removed once, got ${calls} calls`);
}

{
  const store = createCheckout();
  const trace: string[] = [];
  store.subscribe(() => {
    trace.push(`throws ${store.getSnapshot().phase.tag}`);
    throw new Error("listener failed");
  });
  store.subscribe(() => {
    trace.push(store.getSnapshot().phase.tag);
    if (store.getSnapshot().phase.tag === "Idle") store.dispatch(pay);
  });
  const sent = commands(store.dispatch(add("a", "7.00", 2)));
  check(trace.join() === "throws Idle,Idle,throws Pending,Pending", `a nested dispatch waits for all listeners: ${trace.join()}`);
  check(sent.length === 1 && sent[0]!.amount === "14.00", "the outer dispatch returns the nested commands");
}

// Two channels: the user interface may not send what only the server can say.
const split = build(project({
  "Fifo/Mach.tt": `module Fifo.Mach
realm shared

pub struct Flags { seed: Text }
pub type State = | S(Text)
pub type UiMsg = | MsgA | MsgB
pub type ServerMsg = | Done(Text) | Err(Text)
pub type Cmd = | CmdA | CmdB

pub fn init(f: Flags) -> (State, Array(Cmd)) = (S(f.seed), [])

pub fn on_ui(s: State, m: UiMsg) -> (State, Array(Cmd)) = match s {
  S(log) => match m {
    MsgA => (S(log ++ "a"), [CmdA]),
    MsgB => (S(log ++ "b"), [CmdB]),
  },
}

pub fn on_server(s: State, m: ServerMsg) -> (State, Array(Cmd)) = match s {
  S(log) => match m {
    Done(t) => (S(log ++ t), []),
    Err(t) => (S(log ++ t), []),
  },
}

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
  div() { "fifo" }
}
`,
  "Fifo/App.tt": `module Fifo.App
realm client
import Fifo.Mach

pub fn perform(c: Fifo.Mach.Cmd) -> Fifo.Mach.ServerMsg = match c {
  CmdA => Fifo.Mach.ServerMsg.Done("A"),
  CmdB => Fifo.Mach.ServerMsg.Done("B"),
}

pub fn on_defect(d: Text) -> Fifo.Mach.ServerMsg = Fifo.Mach.ServerMsg.Err(d)

pub export app FifoApp {
  machine: Fifo.Mach.FifoMach,
  view: Fifo.Mach.fifo_view,
  perform: perform,
  on_defect: on_defect,
}
`,
}), "--js");

interface Handle extends Store<{ value: string }, string> { start?(): void; destroy(): void }
type Create = (flags: unknown) => Handle;
const { createFifoMach } = await load<{ createFifoMach: Create }>(split, "Fifo.Mach.mjs");
const { createController } = await load<{ createController: Create }>(split, "Fifo.App.mjs");

await runCases([
  { id: "machine", create: createFifoMach, log: "0ab" },
  { id: "app", create: createController, log: "0abAB" },
], ({ create, log }) => {
  let rejected: unknown;
  try {
    create({ seed: 1 });
  } catch (e) {
    rejected = e;
  }
  assert(rejected instanceof TypeError && "boundaryError" in rejected, "invalid flags reach init");

  const handle = create({ seed: "0" });
  handle.start?.();
  const off = handle.subscribe(() => {
    off();
    handle.dispatch("MsgB");
  });
  const sent = commands(handle.dispatch("MsgA"));
  assert(sent.join() === "CmdA,CmdB", `nested commands are out of order: ${sent.join()}`);
  assert(handle.getSnapshot().value === log, `expected ${log}, got ${handle.getSnapshot().value}`);
  assert(!("_dispatchServer" in handle) && !("dispatchServer" in handle), "the handle exposes the server channel");
  assert(!handle.dispatch({ tag: "Done", value: "forged" }).ok, "a forged server message was accepted");
  handle.destroy();
  assert(commands(handle.dispatch("MsgA")).length === 0 && handle.getSnapshot().value === log, "a destroyed store still updates");
});

// `on_defect` gets the command that failed, with its arguments.
const failing = build(project({
  "Save/Mach.tt": `module Save.Mach
realm shared
import Core.Int
pub struct State { log: Text }
pub type UiMsg = | Save(Int) | Both
pub type ServerMsg = | Saved(Int) | Lost(Int) | Broken
pub type Cmd = | Write(Int, Int) | Ping(Int)
pub fn init() -> (State, Array(Cmd)) = (State { log: "" }, [Cmd.Ping(0)])
pub fn on_ui(s: State, m: UiMsg) -> (State, Array(Cmd)) = match m {
  Save(n) => (s, [Cmd.Write(n, 1)]),
  Both => (s, [Cmd.Write(4, 0), Cmd.Write(5, 1), Cmd.Write(6, 0)]),
}
pub fn on_server(s: State, m: ServerMsg) -> (State, Array(Cmd)) = match m {
  Saved(n) => (State { log: s.log ++ "+" ++ Int.to_text(n) }, []),
  Lost(n) => (State { log: s.log ++ "-" ++ Int.to_text(n) }, []),
  Broken => (State { log: s.log ++ "?" }, []),
}
pub export machine Saver { state: State, ui_msg: UiMsg, server_msg: ServerMsg, cmd: Cmd, init: init, on_ui: on_ui, on_server: on_server }
pub view page(s: State) -> View(UiMsg) content { Flow } = { div() { text(s.log) } }
`,
  "Save/App.tt": `module Save.App
realm client
import Core.Option
import Save.Mach
pub fn perform(c: Save.Mach.Cmd) -> Save.Mach.ServerMsg = match c {
  Write(n, d) => Save.Mach.ServerMsg.Saved(n / d),
  Ping(d) => Save.Mach.ServerMsg.Saved(1 / d),
}
pub fn on_defect(_info: Text, cmd: Option(Save.Mach.Cmd)) -> Save.Mach.ServerMsg = match cmd {
  Some(Write(n, _d)) => Save.Mach.ServerMsg.Lost(n),
  Some(Ping(_d)) => Save.Mach.ServerMsg.Broken,
  None => Save.Mach.ServerMsg.Broken,
}
pub export app SaveApp { machine: Save.Mach.Saver, view: Save.Mach.page, perform: perform, on_defect: on_defect }
`,
}), "--js");
{
  const { createController } = await load<{ createController: () => { start(): void; dispatch(m: unknown): unknown; getSnapshot(): { log: string } } }>(failing, "Save.App.mjs");
  const saver = createController();
  saver.start();
  saver.dispatch({ tag: "Save", value: 3 });
  saver.dispatch({ tag: "Both" });
  check(saver.getSnapshot().log === "?+3-4+5-6", `on_defect got the wrong command: ${saver.getSnapshot().log}`);
}

// The published types must compile and keep the state, message and command types.
const machineOf = (name: string, state: string, zero: string, msg = "Msg", bump = "Bump", cmd = "Int") => `
fn init_${name}() -> (${state}, Array(${cmd})) = (${zero}, [])
fn update_${name}(s: ${state}, m: ${msg}) -> (${state}, Array(${cmd})) = match m {
  ${bump} => (s, []),
}
pub export machine ${name} {
  state: ${state},
  msg: ${msg},
  cmd: ${cmd},
  init: init_${name},
  update: update_${name},
}
`;
const types = project({
  "Types.tt": `module Types
realm shared
pub struct Counter { count: Int }
pub type Step = | Inc
pub type Log = | Logged(Int)
`,
  "Stores.tt": `module Stores
realm shared
import Types
pub opaque type Id = Int
pub opaque type Amount = Decimal53(2)
pub type Msg = | Bump
${machineOf("DecimalCmd", "Int", "0", "Msg", "Bump", "Decimal53(2)")}
${machineOf("DecimalState", "Decimal53(2)", "0.00d")}
${machineOf("OpaqueId", "Id", "0")}
${machineOf("OpaqueAmount", "Amount", "0.00d")}
${machineOf("Imported", "Types.Counter", "Types.Counter { count: 0 }", "Types.Step", "Types.Step.Inc", "Types.Log")}
`,
});
const typesOut = build(types, "--js");
writeFiles(typesOut, {
  "package.json": '{"type":"module"}',
  "use.ts": `import { createDecimalCmd, createDecimalState, createOpaqueId, createOpaqueAmount, createImported } from "./Stores.mjs";
import type { Amount, Id } from "./Stores.mjs";
import type { Step } from "./Types.mjs";

const decimals = createDecimalCmd().dispatch("Bump");
if (decimals.ok) decimals.value.commands.map((c: string) => c.length);
const text: string = createDecimalState().getSnapshot();
const id: Id = createOpaqueId().getServerSnapshot();
const amount: Amount = createOpaqueAmount().getSnapshot();
const imported = createImported();
const count: number = imported.getSnapshot().count;
const step: Step = "Inc";
imported.dispatch(step);
// @ts-expect-error A message of another type must not be accepted.
imported.dispatch({ tag: "Other" });
// @ts-expect-error A snapshot is read-only.
imported.getSnapshot().count = 1;
void [text, id, amount, count];
`,
});
const tsc = run(TSC, ["--noEmit", "--strict", "--module", "nodenext", "--target", "es2022", join(typesOut, "use.ts")]);
check(tsc.status === 0, `the published machine types do not compile:\n${tsc.stdout}`);
