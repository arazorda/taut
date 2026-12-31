import assert from "node:assert/strict";
import { cpSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expectOk, SandboxPaymentProvider, submitPayment } from "../../../examples/checkout/test/sandbox.ts";
import { checkoutRecovery, edit, fixtures, here, read, type Suite } from "./harness.ts";

export async function recovery({ tmp, run }: Suite) {
  // Use the reported action sequence, with no test-side implementation
  // of either worker. Recompute enabledness and fairness in generated JS.
  async function replaySchedule(dir: string, module: string, suffix: string, evidence: any) {
    const out = join(dir, "js-" + suffix);
    run(0, "build", "--js", "--no-cache", "--out", out, dir);
    const api = await import(pathToFileURL(join(out, module + ".mjs")).href);
    const { prefix, cycle } = evidence.inputs[0];
    const { weakFair, strongFair, faultsOnce, inputs } = evidence.profile;
    const spent = new Set();
    let state = api.init().value;
    const dispatch = (a: string) => {
      assert.ok(!spent.has(a));
      if (faultsOnce.includes(a)) spent.add(a);
      const [enabled, after] = api.step(state, a).value;
      assert.ok(enabled, a);
      state = after;
    };
    for (const a of prefix) dispatch(a);
    const start = state;
    const enabled: string[][] = [];
    for (const a of cycle) {
      assert.equal(api.done(state).value, false);
      assert.ok(!faultsOnce.includes(a));
      enabled.push(inputs.filter((x: string) => !spent.has(x) && api.step(state, x).value[0]));
      dispatch(a);
    }
    if (cycle.length) {
      assert.deepEqual(structuredClone(state), structuredClone(start));
      for (const a of weakFair) if (enabled.every(row => row.includes(a))) assert.ok(cycle.includes(a), a);
      for (const a of strongFair) if (enabled.some(row => row.includes(a))) assert.ok(cycle.includes(a), a);
    }
    return state;
  }

  const worker = join(tmp, "worker");
  cpSync(join(fixtures, "worker"), worker, { recursive: true });
  const workerPlan = join(worker, "taut.toml");
  const profile = read(workerPlan);
  const workerPath = join(worker, "src/Worker.tt");
  const workerBody = read(workerPath);
  run(0, "lock", worker);
  const progress = (status: number) => JSON.parse(run(status, "verify", "--json", worker)).rules[0];
  assert.equal(progress(0).status, "ModelChecked");
  const weak = edit(profile,
    ['"Restart", "Deliver"]', '"Restart", "Deliver", "Submit"]'],
    ['strong_fair = ["Submit"]', 'strong_fair = []'],
  );
  writeFileSync(workerPlan, weak);
  assert.match(JSON.parse(run(1, "verify", "--ci", "--json", worker)).error, /drift/);
  const starvation = progress(1);
  assert.equal(starvation.status, "Refuted");
  assert.ok(starvation.inputs[0].cycle.includes("Poll"));
  await replaySchedule(worker, "Worker", "weak", starvation);
  for (const bad of [
    edit(weak, ['strong_fair = []', 'strong_fair = ["Submit"]']),
    edit(profile, ['faults = ["Crash"]', 'faults = ["Submit"]']),
    edit(profile, ['["worker"]', '["missing"]']),
    edit(profile, ['["queue"]', '["worker"]']),
    edit(profile, ['["full"]', '["init"]']),
    edit(profile, ['"Restart", "Deliver"]', '"Restart", "Missing"]']),
    edit(profile, ['["Crash"]', '["Crash", "Crash"]']),
    edit(profile, ['terminal = "done"', '']),
    edit(profile, ['profile.delivery', 'profile.other']),
  ]) {
    writeFileSync(workerPlan, bad);
    run(1, "check", worker);
  }
  writeFileSync(workerPlan, profile);
  writeFileSync(workerPath, edit(workerBody, ["snapshot.worker == Waiting", "false"]));
  assert.equal(progress(1).status, "Vacuous");
  writeFileSync(workerPath, edit(workerBody, ["done(s: snapshot)", "false"]));
  assert.deepEqual(progress(1).inputs[0].cycle, ["terminal"]);
  writeFileSync(workerPath, edit(workerBody, ["s.worker == Sent && !s.queue", "false"]));
  assert.match(progress(1).detail, /deadlock/);
  assert.match(JSON.parse(run(1, "verify", "--ci", "--json", worker)).error, /drift/);
  writeFileSync(workerPath, edit(workerBody, ["s.worker == Sent && !s.queue", "true"]));
  assert.match(progress(1).detail, /Terminal/);
  writeFileSync(workerPath, edit(workerBody, ['rule "eventually', 'check rule "eventually']));
  run(1, "check", worker);

  // Carry the model's crash cut across the SQLite boundary. A thrown
  // interruption abandons the handler while retaining the store. The
  // provider keeps its ledger in the second cut, after accepting a charge.
  async function replayReservation(prefix: string[], cycle: string[], owner: string) {
    const serverOut = join(tmp, "checkout-sql");
    run(0, "build", "--js", "--opt", "--no-cache", "--out", serverOut, resolve(here, "../../examples/checkout"));
    const store = await import(pathToFileURL(join(serverOut, "Checkout.Server.mjs")).href);
    const client = (action: string) => action.slice("Retry".length);
    assert.deepEqual(prefix, ["Retry" + owner, "Reserve", "Crash", "Restart"]);
    const clients = [...new Set(cycle.filter(a => a.startsWith("Retry")).map(client))];
    assert.deepEqual([...clients].sort(), ["A", "B"]);
    // Let the other tab retry first to distinguish the two keys.
    const other = clients.find(id => id !== owner)!;
    for (const accepted of [false, true]) {
      const db = join(tmp, `crash-${accepted}.sqlite`);
      expectOk(store.init_db(db), "init");
      const amount = expectOk<string>(store.seed_order(db, 10, "buyer", 1, "0.1000", [
        { sku: "BOOK", name: "Book", unit_price_text: "9.09", qty: 2 },
      ]), "seed");
      const crash = new Error("interrupted");
      class InterruptedProvider extends SandboxPaymentProvider {
        interrupted = false;
        override charge(key: string, order: number, total: string) {
          if (this.interrupted) return super.charge(key, order, total);
          this.interrupted = true;
          if (accepted) super.charge(key, order, total);
          throw crash;
        }
      }
      const provider = new InterruptedProvider();
      const submit = (id: string) => submitPayment(store, db, provider, {
        customer_id: "buyer", order_id: 10, order_version: 1, install_id: "tab-" + id,
        op_seq: 0, amount_text: amount, client_version: 2,
      });
      assert.throws(() => submit(owner), e => e === crash);
      const pending = store.lookup_attempt(db, "buyer", 10, 1);
      const key = `tab-${owner}:0`;
      assert.ok(pending.ok && pending.value.status === "Pending" && pending.value.canonical_op_key === key);
      assert.equal(provider.chargeCount, Number(accepted));
      const resumed = submit(other);
      const repeated = submit(owner);
      assert.ok(resumed.ok && repeated.ok);
      assert.equal(resumed.payload.status, "Accepted");
      assert.equal(resumed.canonicalOpKey, key);
      assert.deepEqual(repeated.payload, resumed.payload);
      assert.equal(provider.chargeCount, 1);
      assert.deepEqual([...provider.ledger.keys()], [key]);
      assert.equal(store.lookup_attempt(db, "buyer", 10, 1).value.receipt, resumed.payload.receipt);
    }
  }

  const recovery = join(tmp, "recovery");
  checkoutRecovery(recovery);
  const recoveryEntry = join(recovery, "src/Checkout/Recovery.tt");
  const policyEntry = join(recovery, "src/Checkout/Attempt.tt");
  const decision = read(policyEntry);
  const handler = read(recoveryEntry);
  const recoveryPlan = join(recovery, "taut.toml");
  const limits = read(recoveryPlan);
  run(0, "lock", recovery);
  const checkedRun = JSON.parse(run(0, "verify", "--ci", "--json", recovery));
  for (const r of checkedRun.rules) {
    assert.equal(r.status, "ModelChecked");
    assert.equal(r.exhausted, true);
    assert.ok(r.states > 1000);
    assert.deepEqual(r.profile.hosts, ["storage", "provider"]);
  }
  const mutations: string[] = [];
  for (const [name, policy, code] of [
    ["stuck", edit(decision, ['"ReconcileExisting"', '"AlreadyAccepted"']), handler],
    ["wrong", edit(decision, ["(action, key)", "(action, requested)"]), handler],
    ["forget", decision, edit(handler, ["if ledger.key == key", "if false"])],
  ]) {
    writeFileSync(policyEntry, policy);
    writeFileSync(recoveryEntry, code);
    const failure = JSON.parse(run(1, "verify", "--json", recovery)).rules[name === "stuck" ? 1 : 0];
    assert.equal(failure.status, "Refuted");
    mutations.push("Checkout.Recovery/" + name);
    const { prefix, cycle } = failure.inputs[0];
    assert.ok(prefix.indexOf("Reserve") >= 0 && prefix.indexOf("Reserve") < prefix.indexOf("Crash"));
    const state = await replaySchedule(recovery, "Checkout.Recovery", name, failure);
    if (name === "stuck") {
      assert.ok(cycle.length);
      assert.equal(state.provider.key, "Empty");
      assert.notEqual(state.storage.key, "Empty");
      await replayReservation(prefix, cycle, state.storage.key);
    } else {
      assert.equal(state.provider.duplicate, true);
      assert.equal(cycle.length, 0);
    }
  }
  writeFileSync(recoveryPlan, limits + "\n[verification.schedules]\ncompleted = 1\nsteps_per_schedule = 10\n");
  const short = JSON.parse(run(0, "test", "--json", recovery)).rules[0];
  assert.equal(short.status, "Bounded");
  assert.equal(short.exhausted, false);
  assert.equal(short.required, "ModelChecked");
  return mutations;
}
