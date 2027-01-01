// Std.Durable: which saga steps are accepted, the outbox command they emit, and the bounded transition counters.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assert, check, mkTmp, parseBin, run, writeFiles } from "./helpers/harness.ts";

const bin = parseBin();
const app = mkTmp();
writeFiles(app, {
  "src/App/Saga.tt": `module App.Saga
realm shared

import Core.Array
import Core.Option
import Std.Durable

pub export fn start(max_comp_steps: Int) -> Std.Durable.DurableEnvelope
= Std.Durable.init_envelope(tenant: "acme", saga_id: "s1", machine_name: "order", schema_version: 1, schema_hash: "h1", initial_state_code: 0, max_comp_steps: max_comp_steps, initial_state_json: "{}")

pub export fn step(
  env: Std.Durable.DurableEnvelope,
  version: Int,
  hash: Text,
  seq: Int,
  outcome: Std.Durable.StepOutcome,
) -> Std.Durable.DurableTransition
  fails Std.Durable.DurableError
= Std.Durable.apply_step(env: env, expected_version: version, expected_hash: hash, expected_step_seq: seq, step_outcome: outcome, next_state_json: "{}", trace_ctx: Core.Option.Option.Some("trace"))?

-- Counts four transitions, three of them distinct, in a table with room for two.
pub export fn count() -> (Array(Bool), Int, Int)
= {
  let go = Std.Durable.make_edge(machine_name: "m", from_state: "A", msg: "go", to_state: "B")
  let stop = Std.Durable.make_edge(machine_name: "m", from_state: "B", msg: "stop", to_state: "A")
  let lost = Std.Durable.make_edge(machine_name: "m", from_state: "B", msg: "lost", to_state: "C")
  let a = Std.Durable.record_table_transition(table: Std.Durable.new_counter_table(state_count: 3, msg_count: 3, edge_count: 2), edge: go)
  let b = Std.Durable.record_table_transition(table: a.table, edge: go)
  let c = Std.Durable.record_table_transition(table: b.table, edge: stop)
  let d = Std.Durable.record_table_transition(table: c.table, edge: lost)
  ([a.overflowed, b.overflowed, c.overflowed, d.overflowed], d.table.distinct_label_sets, d.table.total_recorded)
}
`,
});
const built = run(bin, ["build", "--js", app, "--out", join(app, "dist")]);
assert(built.status === 0, `build failed: ${built.stdout}${built.stderr}`);

type Outcome =
  | { tag: "Advance"; next_state_code: number; next_action: string; payload_json: string }
  | { tag: "Complete" | "Compensated"; final_state_code: number }
  | { tag: "Compensate"; next_state_code: number; comp_action: string; payload_json: string; reason: string }
  | { tag: "PermanentFail"; reason: string };
interface Envelope { status: string; state_code: number; step_seq: number; comp_steps_taken: number; last_error: string }
interface Command { op_key: { tenant: string; saga_id: string; step_seq: number; action_name: string }; payload_json: string; trace_ctx: unknown }
type StepResult =
  | { ok: true; value: { next_envelope: Envelope; outbox_cmd: { tag: "None" } | { tag: "Some"; value: Command } } }
  | { ok: false; error: { kind: string } };
const saga = await import(pathToFileURL(join(app, "dist/App.Saga.mjs")).href) as {
  start(maxCompSteps: number): { ok: true; value: Envelope };
  step(env: Envelope, version: number, hash: string, seq: number, outcome: Outcome): StepResult;
  count(): unknown;
};

const advance: Outcome = { tag: "Advance", next_state_code: 1, next_action: "charge", payload_json: "{\"cents\":1}" };
const compensate: Outcome = { tag: "Compensate", next_state_code: 5, comp_action: "refund", payload_json: "{}", reason: "declined" };
const complete: Outcome = { tag: "Complete", final_state_code: 4 };
const compensated: Outcome = { tag: "Compensated", final_state_code: 6 };

/** Takes a step that must succeed and compares the state and the emitted command. */
function take(env: Envelope, outcome: Outcome, expected: Partial<Envelope>, action?: string): Envelope {
  const r = saga.step(env, 1, "h1", env.step_seq, outcome);
  assert(r.ok, `${outcome.tag} from ${env.status}: ${JSON.stringify(r)}`);
  const { next_envelope: next, outbox_cmd: command } = r.value;
  const want = { ...env, step_seq: env.step_seq + 1, ...expected };
  check(JSON.stringify(next) === JSON.stringify(want), `${outcome.tag} from ${env.status}: expected ${JSON.stringify(want)}, got ${JSON.stringify(next)}`);
  // The key must not change between attempts of one step: it deduplicates the side effect.
  const op_key = { tenant: "acme", saga_id: "s1", step_seq: next.step_seq, action_name: action };
  const payload_json = "payload_json" in outcome ? outcome.payload_json : "";
  const emitted = action ? { tag: "Some", value: { op_key, payload_json, trace_ctx: { tag: "Some", value: "trace" } } } : { tag: "None" };
  check(JSON.stringify(command) === JSON.stringify(emitted), `${outcome.tag} from ${env.status} emitted ${JSON.stringify(command)}`);
  return next;
}
function refuse(env: Envelope, outcome: Outcome, kind: string, version = 1, hash = "h1", seq = env.step_seq): void {
  const r = saga.step(env, version, hash, seq, outcome);
  check(!r.ok && r.error.kind === `Std.Durable.DurableError.${kind}`, `${outcome.tag} from ${env.status}: expected ${kind}, got ${JSON.stringify(r)}`);
}

const fresh = saga.start(1).value;
refuse(fresh, advance, "WireIncompatible", 2);
refuse(fresh, advance, "WireIncompatible", 1, "h2");
refuse(fresh, compensated, "InvalidTransition");
const running = take(fresh, advance, { status: "Running", state_code: 1 }, "charge");
refuse(running, advance, "InvalidStepSeq", 1, "h1", 0);
refuse(take(running, complete, { status: "Completed", state_code: 4 }), advance, "TerminalSaga");
take(running, { tag: "PermanentFail", reason: "fraud" }, { status: "Failed", last_error: "fraud" });
const undoing = take(running, compensate, { status: "Compensating", state_code: 5, comp_steps_taken: 1, last_error: "declined" }, "refund");
refuse(undoing, advance, "InvalidTransition");
refuse(undoing, complete, "InvalidTransition");
take(undoing, compensated, { status: "Compensated", state_code: 6 });
take(undoing, compensate, { status: "Failed", state_code: 5, last_error: "declined" });

const counted = JSON.stringify(saga.count());
check(counted.includes("[[false,false,false,true],2,4]"), `a full counter table overflows: ${counted}`);

const leak = mkTmp();
writeFiles(leak, {
  "src/Leak.tt": `module Leak
import Std.Durable
pub fn leak(email: Text) -> Std.Durable.TransitionMetric
= Std.Durable.record_transition(machine_name: "order", from_state: email, msg: "Start", to_state: "Reserved")
`,
});
const leaked = run(bin, ["check", "--json", leak]);
check(leaked.status !== 0 && leaked.stdout.includes("TypeMismatch"), `user data must not become a metric label: ${leaked.stdout}`);
