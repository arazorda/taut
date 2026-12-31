import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { edit, byLabel, fixtures, policy, read, type Verdict, type Suite } from "./harness.ts";

export async function machines({ tmp, run }: Suite) {
  const payment = join(tmp, "payment");
  const machineFile = join(payment, "src/Payment.tt");
  const paymentSource = read(join(fixtures, "Payment.tt"));
  mkdirSync(dirname(machineFile), { recursive: true });
  const planFile = join(payment, "taut.toml");
  const schedule = policy + "\n[verification.schedules]\nseed = 17\ncompleted = 2\nsteps_per_schedule = 10\n";
  writeFileSync(planFile, schedule);
  writeFileSync(machineFile, paymentSource);
  const explore = (cmd: string, status = 0, ...opts: string[]) =>
    JSON.parse(run(status, cmd, "--json", ...opts, payment));
  explore("lock");
  const closed = explore("verify", 0, "--ci");
  assert.equal(closed.rules.length, 4);
  for (const rule of closed.rules) {
    assert.equal(rule.status, "Proved");
    assert.equal(rule.exhausted, true);
  }
  assert.equal(byLabel(closed, "one charge").admitted, 17);
  const bounded = byLabel(explore("test"), "one charge");
  assert.equal(bounded.status, "Bounded");
  assert.equal(bounded.exhausted, false);
  assert.equal(bounded.required, "Proved");
  function mutation(before: string, after: string, label: string) {
    assert.ok(paymentSource.includes(before));
    writeFileSync(machineFile, edit(paymentSource, [before, after]));
    const evidence = byLabel(explore("verify", 1), label);
    assert.equal(evidence.status, "Refuted");
    return evidence.inputs;
  }
  assert.equal(mutation("at_most 1 Cmd.Ready", "never Cmd.Ready", "ready only at startup").length, 1);
  assert.equal(mutation("using ui_msg", "", "UI alone cannot complete payment").length, 3);
  const repeat = mutation("s == Idle && m == Pay", "m == Pay", "one charge");
  assert.equal(repeat.at(-1).count, 2);
  const changedReceipt = mutation("s == Pending", "s != Idle", "settlement is final");
  assert.equal(changedReceipt.length, 4);
  assert.notDeepEqual(changedReceipt.at(-2).state, changedReceipt.at(-1).state);
  for (const bad of ["using msg", "using ghost", "within recovery"]) {
    writeFileSync(machineFile, edit(paymentSource, ["using ui_msg", bad]));
    explore("check", 1);
  }
  writeFileSync(machineFile, edit(paymentSource, ["never State.Paid", "never State.Missing"]));
  explore("check", 1);
  writeFileSync(machineFile, edit(paymentSource, ["at_most 1 Cmd.Charge", "at_most 2 Cmd.Charge"]));
  explore("verify", 1, "--ci");
  writeFileSync(machineFile, edit(paymentSource, ["rule \"one charge", "check rule \"one charge"]));
  assert.equal(byLabel(explore("verify"), "one charge").required, "Bounded");
  writeFileSync(machineFile, edit(paymentSource,
    ["Settled(Bool)", "Settled(Int)"],
    ["Paid(b)", "Paid(b == 0)"],
  ));
  const open = explore("verify", 1);
  assert.equal(byLabel(open, "one charge").status, "Unknown");
  assert.equal(byLabel(open, "UI alone cannot complete payment").status, "Proved");
  writeFileSync(machineFile, paymentSource);

  assert.equal(bounded.completed, 2);
  assert.equal(byLabel(closed, "one charge").states, 4);
  assert.equal(byLabel(closed, "one charge").steps, 16);
  writeFileSync(planFile, edit(schedule,
    ["completed = 2", "completed = 64"],
    ["schedule = 10", "schedule = 1"],
  ));
  assert.equal(byLabel(explore("test", 1), "settlement is final").status, "ResourceLimit");
  explore("verify", 1, "--ci");
  writeFileSync(planFile, schedule);
  // Exclude illegal flags and payloads before scheduling. The remaining
  // three messages cover every edge in each of the three legal states.
  const filteredInputs = edit(paymentSource,
    ["pub type State", "pub struct Permit { valid: Bool }\n  invariant self.valid\n\npub type State"],
    ["Settled(Bool)", "Settled(Permit)"],
    ["Paid(b)", "Paid(b.valid)"],
    ["fn init()", "fn init(f: Permit)"],
    ["= (Idle, [Ready])", "= if f.valid { (Idle, [Ready]) } else { (Pending, [Ready]) }"],
    ["state: State,", "state: State, flags: Permit,"],
  );
  writeFileSync(machineFile, filteredInputs);
  const legal = byLabel(explore("verify"), "one charge");
  assert.deepEqual([legal.status, legal.states, legal.steps, legal.rejected], ["Proved", 3, 9, 2]);
  writeFileSync(machineFile, edit(filteredInputs, ["invariant self.valid", "invariant false"]));
  assert.equal(byLabel(explore("verify", 1), "one charge").status, "Vacuous");
  writeFileSync(machineFile, edit(paymentSource,
    ["pub type State", "pub domain Large = Int in 0..=4096\n\npub type State"],
    ["Settled(Bool)", "Settled(Large)"],
    ["Paid(b)", "Paid(b == 0)"],
  ));
  assert.equal(byLabel(explore("verify", 1), "one charge").status, "ResourceLimit");
  const flagged = edit(paymentSource,
    ["fn init()", "fn init(f: Bool)"],
    ["= (Idle, [Ready])", "= if f { (Idle, [Ready]) } else { (Paid(true), []) }"],
    ["state: State,", "state: State, flags: Bool,"],
    ["using ui_msg {", "using ui_msg when flags {"],
  ) +
    'rule "no UI" for run of Payment using server_msg when flags { always snapshot.state == Idle }\n';
  writeFileSync(machineFile, flagged);
  assert.equal(byLabel(explore("verify"), "no UI").rejected, 1);
  writeFileSync(machineFile, edit(flagged, ["when flags { always", "when false { always"]));
  assert.equal(byLabel(explore("verify", 1), "no UI").status, "Vacuous");
  writeFileSync(machineFile, edit(flagged, ["always snapshot.state == Idle", "always snapshot.state != Idle"]));
  assert.equal(byLabel(explore("verify", 1), "no UI").inputs.length, 1);
  writeFileSync(machineFile, edit(flagged, ["snapshot.state", "snapshot.missing"]));
  explore("check", 1);
  writeFileSync(machineFile, paymentSource);

  const watched = paymentSource + `
spec fn no_restart(s: Snapshot(Payment)) -> Bool = s.state != Pending || s.cmds != [Ready]
rule "no restart" for run of Payment { always no_restart(s: snapshot) }
`;
  writeFileSync(machineFile, watched);
  assert.equal(byLabel(explore("verify"), "no restart").status, "Proved");
  const paymentOut = join(tmp, "payment-helpers");
  run(0, "build", "--js", "--no-cache", "--out", paymentOut, payment);
  assert.doesNotMatch(read(join(paymentOut, "_internal/Payment.mjs")), /no_restart|Snapshot/);
  writeFileSync(machineFile, edit(watched, ["s.state != Pending", "s.state != Idle"]));
  assert.equal(byLabel(explore("verify", 1), "no restart").status, "Refuted");
  writeFileSync(machineFile, edit(watched, ["Snapshot(Payment)", "Snapshot(Other)"]));
  explore("check", 1);
  writeFileSync(machineFile, edit(watched, ["spec fn no_restart", "fn no_restart"]));
  explore("check", 1);
  writeFileSync(machineFile, paymentSource);

  // The same machine can carry a profile. Observe actual output edges
  // separately even when both reach Pending. Fairness is per message.
  const fairPlan = schedule + `
[verification.profile.messages]
initial = "init"
terminal = "done"
instances = ["Payment"]
hosts = []
inputs = ["Pay", "Refresh", "Settled"]
faults = []
capacity = []
weak_fair = ["Settled"]
strong_fair = []
`;
  const fairMachine = edit(flagged,
    [/^rule "UI alone cannot complete payment"[^]*/m, ""],
    ["Paid(true)", "Paid(false)"],
    ["Settled(Bool)", "Settled"],
    ["Settled(b)", "Settled"],
    ["Paid(b)", "Paid(true)"],
  ) + `
fn done(s: State) -> Bool = false
rule "startup" for run of Payment within messages when flags { always snapshot.state != Paid(false) }
rule "settles" for run of Payment within messages {
  snapshot.cmds == [Charge] leads_to snapshot.state == Paid(true)
}
`;
  writeFileSync(machineFile, fairMachine);
  writeFileSync(planFile, fairPlan);
  explore("lock");
  const fair = explore("verify");
  assert.deepEqual(fair.rules.map((r: any) => [r.status, r.states, r.rejected]),
    [["ModelChecked", 5, 1], ["ModelChecked", 6, 0]]);
  assert.ok(explore("test").rules.every((r: any) => r.cached && !r.steps));
  assert.ok(explore("verify", 0, "--ci").rules.every((r: any) => r.steps && !r.cached));
  writeFileSync(machineFile, edit(fairMachine, ["Paid(true), []", "Pending, []"]));
  assert.equal(byLabel(explore("test"), "settles").cached, false);
  assert.equal(byLabel(explore("verify", 1), "settles").status, "Refuted");
  writeFileSync(machineFile, edit(fairMachine, ["when flags", "when false"]));
  assert.equal(byLabel(explore("verify", 1), "startup").status, "Vacuous");
  writeFileSync(machineFile, edit(fairMachine, ["when flags", ""]));
  assert.equal(byLabel(explore("verify", 1), "startup").inputs[0].flags.v, false);
  writeFileSync(machineFile, fairMachine);
  writeFileSync(planFile, edit(fairPlan, ['weak_fair = ["Settled"]', 'weak_fair = []']));
  assert.match(explore("verify", 1, "--ci").error, /drift/);
  const starved = byLabel(explore("verify", 1), "settles").inputs[0];
  assert.ok(starved.flags.v && starved.prefix[0] === "Pay" && starved.cycle.length);
  assert.ok([...starved.prefix, ...starved.cycle].every(m => m === "Pay" || m === "Refresh"));
  for (const invalid of [edit(fairPlan, ['"init"', '"done"']), edit(fairPlan, ['["Payment"]', '["State"]']),
    edit(fairPlan, ['"Refresh", ', '']), edit(fairPlan, ['faults = []', 'faults = ["Settled"]'])]) {
    writeFileSync(planFile, invalid);
    explore("check", 1);
  }
  // The observer owns its own names. The initializer, terminal and
  // handlers belong to the imported module even with local homonyms.
  const observer = join(payment, "src/Checks.tt");
  const wiring = edit(fairMachine, [/^rule "startup"[^]*/m, ""]);
  const observations = `module Checks
realm shared
import Payment
fn init() -> Bool = false
fn done(s: Bool) -> Bool = true
spec fn success(s: Snapshot(Payment.Payment)) -> Bool = s.state == Payment.State.Paid(true)
rule "unscoped" for run of Payment.Payment using ui_msg when flags { never State.Paid }
rule "settles" for run of Payment.Payment within messages {
  snapshot.cmds == [Payment.Cmd.Charge] leads_to success(s: snapshot)
}
`;
  writeFileSync(planFile, fairPlan);
  writeFileSync(machineFile, wiring);
  writeFileSync(observer, observations);
  explore("lock");
  assert.deepEqual(explore("verify").rules.map((r: Verdict) => r.status), ["Proved", "ModelChecked"]);
  assert.ok(explore("test").rules.every((r: any) => r.cached));
  writeFileSync(machineFile, edit(wiring, ["Paid(true), []", "Pending, []"]));
  assert.equal(byLabel(explore("test"), "settles").cached, false);
  assert.equal(byLabel(explore("verify", 1), "settles").status, "Refuted");
  writeFileSync(machineFile, wiring);
  writeFileSync(observer, edit(observations, ["import Payment", ""]));
  explore("check", 1);
  rmSync(observer);
  writeFileSync(planFile, schedule);
  writeFileSync(machineFile, paymentSource);
  explore("lock");
}
