import assert from "node:assert/strict";
import { cpSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { edit, fixtures, lspBatch, read, type Suite } from "./harness.ts";

export async function tasks({ tmp, run }: Suite) {
  // Derive the schedule from real fork/join code. Read-only steps leave
  // the store unchanged, but each task must retain the value it read.
  const race = join(tmp, "reservation");
  cpSync(join(fixtures, "async"), race, { recursive: true });
  const raceEntry = join(race, "src/Reservation.tt");
  const raceSource = read(raceEntry);
  const racePlan = join(race, "taut.toml");
  const raceProfile = read(racePlan);
  run(0, "lock", race);
  const clean = JSON.parse(run(0, "verify", "--ci", "--json", race));
  assert.deepEqual(clean.rules.map((r: any) => [r.status, r.states, r.steps, r.completed]),
    Array(2).fill(["ModelChecked", 19, 18, 6]));
  assert.equal(clean.safety.find((s: any) => s.function === "Reservation.reserve").status, "Unchecked");
  const caller = join(race, "src/Checks.tt");
  writeFileSync(raceEntry, edit(raceSource, [/^spec fn single[^]*/m, ""]));
  const scopedCaller = `module Checks
realm shared
import Reservation
spec fn one(s: Snapshot(Reservation.reserve)) -> Bool = !(s.first && s.second)
rule "reserved" for run of Reservation.reserve within race when initial.available {
  always one(s: snapshot)
}
`;
  writeFileSync(caller, scopedCaller);
  assert.match(JSON.parse(run(1, "check", "--json", race)).error, /cannot import/);
  writeFileSync(caller, edit(scopedCaller, ["realm shared", "realm server"]));
  run(0, "lock", race);
  assert.equal(JSON.parse(run(0, "verify", "--ci", "--json", race)).rules[0].completed, 6);
  const uri = pathToFileURL(caller).href;
  const sourceText = read(caller);
  const outline = lspBatch(race, [
    { id: 1, method: "initialize", params: { rootUri: pathToFileURL(race).href, capabilities: {} } },
    { method: "textDocument/didOpen", params: { textDocument: { uri, text: sourceText, version: 1 } } },
    { method: "textDocument/didChange", params: { textDocument: { uri, version: 2 },
      contentChanges: [{ text: edit(sourceText, ["s.first", "s.unbound"]) }] } },
    { id: 2, method: "textDocument/documentSymbol", params: { textDocument: { uri } } },
    { id: 3, method: "shutdown" }, { method: "exit" },
  ]);
  assert.ok(outline.find(m => m.id === 2).result.some((symbol: any) => symbol.name === "one"));
  const reports = outline.filter(m => m.method === "textDocument/publishDiagnostics" && m.params.uri === uri);
  assert.deepEqual(reports.map(r => r.params.diagnostics.length > 0), [false, true]);
  assert.match(JSON.stringify(reports[1].params.diagnostics), /unbound/);
  writeFileSync(raceEntry, edit(read(raceEntry), ["pub struct Stock", "struct Stock"]));
  assert.match(JSON.parse(run(1, "check", "--json", race)).error, /private symbol 'Stock'/);
  rmSync(caller);
  writeFileSync(raceEntry, raceSource);
  run(0, "lock", race);
  // Local test skips only generated schedules licensed by an exhaustive
  // run. The separate JS simulator and required CI work still run.
  writeFileSync(raceEntry, edit(raceSource, ["!(s.first && s.second)", "true"]));
  assert.match(JSON.parse(run(1, "verify", "--ci", "--json", race)).error, /drift/);
  writeFileSync(raceEntry, raceSource);
  const raceQuick = () => JSON.parse(run(0, "test", "--json", race)).rules[0];
  assert.equal(raceQuick().cached, false);
  const priorRace = JSON.parse(run(0, "verify", "--json", race)).rules[0];
  assert.match(priorRace.dependencyHash, /^[a-f0-9]{64}$/);
  assert.equal(priorRace.dependencyHash, clean.rules[0].dependencyHash);
  assert.equal(raceQuick().cached, true);
  writeFileSync(raceEntry, raceSource + "\nfn unrelated() -> Bool = true\n");
  assert.equal(raceQuick().cached, true);
  writeFileSync(raceEntry, edit(raceSource, ["first: true", "first: false"]));
  const deadlock = JSON.parse(run(1, "test", "--json", race)).rules[0];
  assert.equal(deadlock.cached, false);
  assert.equal(deadlock.detail, "Nonterminal deadlock");
  writeFileSync(raceEntry, raceSource);
  writeFileSync(racePlan, edit(raceProfile, ["weak_fair = []", 'weak_fair = ["alice"]']));
  assert.equal(raceQuick().cached, false);
  writeFileSync(racePlan, raceProfile);
  const { runSimulation } = await import("../../../std/runtime/_taut_sim.mjs");
  // Independent enumeration on the emitted JS. Let all local microtasks
  // drain before choosing an enabled callback. Replay from the initial
  // value for each alternative. No compiler state or task history is used.
  async function jsSchedules(js: any, receipts: boolean) {
    const plans: number[][] = [[]];
    const prefixes = new Set([""]);
    const completed = new Set<string>();
    while (plans.length) {
      const plan = plans.pop()!;
      const path: number[] = [];
      const ready = new Map<number, () => void>();
      let next = 0;
      const ctx = {
        withScope: (run: Function) => run(ctx),
        step: (call: Function) => call(),
        spawn: (_scope: unknown, run: Function) => {
          const id = next++;
          const task = run({
            step: (op: unknown, callback?: () => Promise<unknown>) => {
              if (typeof op === "function") return op();
              assert.ok(callback && !ready.has(id));
              return new Promise(resolve => ready.set(id, () => resolve(callback())));
            },
          });
          return { join: () => task };
        },
      };
      const run = js._fn$Reservation$reserve$raw(ctx, js._fn$Reservation$start$raw());
      for (;;) {
        await new Promise<void>(resolve => setImmediate(resolve));
        if (!ready.size) break;
        const choices = [...ready.keys()];
        const id = plan[path.length] ?? choices[0];
        const resume = ready.get(id);
        assert.ok(resume);
        if (path.length >= plan.length) {
          for (const other of choices.slice(1)) plans.push([...path, other]);
        }
        ready.delete(id);
        path.push(id);
        prefixes.add(path.join(","));
        resume();
      }
      const result = await run;
      const sales = receipts ? result.orders : result;
      assert.ok(js._fn$Reservation$done$raw(result) && !(sales.first && sales.second));
      assert.ok(!completed.has(path.join(",")));
      completed.add(path.join(","));
    }
    return [prefixes.size, completed.size];
  }
  async function simulateRace(suffix: string, receipts = false, graph?: { states: number, completed: number }, seed = 2) {
    const out = join(tmp, "sim-" + suffix);
    run(0, "build", "--js", "--no-cache", "--out", out, race);
    assert.doesNotMatch(read(join(out, "_internal/Reservation.mjs")), /single|Snapshot/);
    const js = await import(pathToFileURL(join(out, "_internal/Reservation.mjs")).href);
    if (graph) assert.deepEqual(await jsSchedules(js, receipts), [graph.states, graph.completed]);
    const endTimes = new Set<number>();
    const result = await runSimulation(async (ctx: { now: number }) => {
      const start = js._fn$Reservation$start$raw();
      const s = await js._fn$Reservation$reserve$raw(ctx, start);
      endTimes.add(ctx.now);
      const sales = receipts ? s.orders : s;
      return !(sales.first && sales.second) && js._fn$Reservation$done$raw(s);
    }, { seed });
    return { ...result, endTimes: [...endTimes] };
  }
  assert.equal((await simulateRace("clean", false, clean.rules[0])).ok, true);
  writeFileSync(raceEntry, edit(raceSource, ["seen && now.available", "seen"]));
  assert.equal(JSON.parse(run(1, "test", "--json", race)).rules[0].cached, false);
  const oversell = JSON.parse(run(1, "verify", "--json", race)).rules[0];
  assert.equal(oversell.status, "Refuted");
  assert.equal(oversell.method, "profile");
  assert.equal(oversell.expected, true);
  assert.equal(oversell.observed, false);
  assert.equal(oversell.span.file, "src/Reservation.tt");
  const soldStock = Object.fromEntries(oversell.inputs[0].snapshot.v);
  assert.ok(soldStock.first.v && soldStock.second.v);
  const repeated = JSON.parse(run(1, ...oversell.replayArgv.slice(1))).rules[0];
  assert.equal(repeated.dependencyHash, oversell.dependencyHash);
  assert.deepEqual(repeated.inputs, oversell.inputs);
  const simulated = await simulateRace("oversell");
  assert.equal(simulated.ok, false);
  assert.equal(simulated.failure, "false");
  const calls = simulated.trace.filter((e: any) => e.key === "inventory");
  assert.deepEqual(calls.map((e: any) => e.op), ["read", "read", "write", "write"]);
  assert.deepEqual(calls.map((e: any) => oversell.profile.instances[e.fiber - 1]),
    oversell.inputs[0].prefix);
  const raceCheck = (status = 1) => JSON.parse(run(status, "verify", "--json", race)).rules;
  writeFileSync(raceEntry, edit(raceSource, ["within race {\n  snapshot", "within race when !initial.available {\n  snapshot"]));
  assert.deepEqual(raceCheck().map((r: any) => r.status), ["ModelChecked", "Vacuous"]);
  writeFileSync(raceEntry, edit(raceSource, ["within race {\n  always", "within race when initial.available {\n  always"]));
  assert.equal(raceCheck(0)[0].status, "ModelChecked");
  writeFileSync(raceEntry, edit(raceSource, ["alice.await", "bob.await"]));
  assert.match(raceCheck()[0].detail, /duplicate join/);
  writeFileSync(raceEntry, edit(raceSource, ["let now =", "let extra = Ref.new(true)\n    let now ="]));
  assert.match(raceCheck()[0].detail, /extra shared state/);
  writeFileSync(raceEntry, raceSource);
  writeFileSync(racePlan, edit(raceProfile, ['"inventory"', '"missing"']));
  assert.equal(raceCheck()[0].status, "Unknown");
  writeFileSync(racePlan, raceProfile + "\n[verification.schedules]\ncompleted = 1\nsteps_per_schedule = 4\n");
  const boundedRace = JSON.parse(run(0, "test", "--json", race)).rules;
  assert.deepEqual(boundedRace.map((r: any) => [r.status, r.completed, r.exhausted]),
    Array(2).fill(["Bounded", 1, false]));
  assert.match(boundedRace[1].detail, /Progress unchecked/);
  writeFileSync(racePlan, edit(read(racePlan), ["schedule = 4", "schedule = 3"]));
  assert.equal(JSON.parse(run(1, "test", "--json", race)).rules[0].status, "ResourceLimit");

  // A virtual timer becomes enabled only when runnable work drains.
  // With the stock recheck removed, equal deadlines expose a double sale.
  const delayed = edit(raceSource,
    ["seen && now.available", "seen"],
    ["let seen =", "Scope.sleep(if first { 5 } else { 9 }).await\n  let seen ="],
  );
  writeFileSync(raceEntry, delayed);
  writeFileSync(racePlan, raceProfile);
  assert.match(raceCheck()[0].detail, /Bind SimClock/);
  writeFileSync(racePlan, edit(raceProfile, ['"inventory"', '"inventory", "SimClock"']));
  writeFileSync(raceEntry, raceSource);
  assert.match(raceCheck()[0].detail, /Unused SimClock/);
  writeFileSync(raceEntry, delayed);
  const staggered = raceCheck(0)[0];
  assert.deepEqual([staggered.status, staggered.states, staggered.completed], ["ModelChecked", 7, 1]);
  assert.match(staggered.profile.assumptions.join(" "), /idle/);
  const separated = await simulateRace("staggered");
  assert.equal(separated.ok, true);
  assert.deepEqual(separated.endTimes, [9]);
  writeFileSync(raceEntry, edit(delayed, ["else { 9 }", "else { 5 }"]));
  const simultaneous = raceCheck()[0];
  assert.deepEqual([simultaneous.status, simultaneous.states, simultaneous.completed], ["Refuted", 69, 20]);
  const sameTime = await simulateRace("same-deadline", false, undefined, 47);
  assert.equal(sameTime.ok, false);
  assert.equal(sameTime.failure, "false");
  const atFive = sameTime.trace.filter((e: any) => e.key);
  assert.deepEqual(atFive.map((e: any) => e.time), Array(6).fill(5));
  assert.deepEqual(atFive.map((e: any) => simultaneous.profile.instances[e.fiber - 1]), simultaneous.inputs[0].prefix);
  writeFileSync(raceEntry, edit(delayed,
    ["if first { 5 } else { 9 }", "9007199254740991"],
    ["let seen =", "Scope.sleep(1).await\n  let seen ="],
  ));
  assert.equal(raceCheck()[0].status, "ResourceLimit");

  // Split the store across two real cells. The first read determines
  // whether to enter an additional helper containing another suspension.
  const receipts = join(fixtures, "receipts");
  const buyers = read(join(receipts, "src/Reservation.tt"));
  const stockRead = read(join(receipts, "src/ReadStock.tt"));
  const stockPath = join(race, "src/ReadStock.tt");
  writeFileSync(stockPath, stockRead);
  const receiptPlan = read(join(receipts, "taut.toml"));
  writeFileSync(raceEntry, buyers);
  writeFileSync(racePlan, receiptPlan);
  run(0, "lock", race);
  const salesReport = raceCheck(0);
  assert.deepEqual(salesReport.map((r: any) => [r.status, r.states, r.steps, r.completed]),
    Array(2).fill(["ModelChecked", 59, 58, 18]));
  assert.ok((await simulateRace("receipts", true, salesReport[0])).ok);
  assert.equal(raceQuick().cached, true);
  writeFileSync(stockPath, edit(stockRead, ["Ref.get(item)", "false"]));
  assert.equal(raceQuick().cached, false);
  assert.equal(raceCheck(0)[0].completed, 6);
  writeFileSync(stockPath, stockRead);
  writeFileSync(raceEntry, edit(buyers, ["if Ref.get(inventory)", "if true"]));
  const staleRead = raceCheck()[0];
  assert.equal(staleRead.status, "Refuted");
  const replaySale = await simulateRace("duplicate", true);
  assert.equal(replaySale.ok, false);
  assert.equal(replaySale.failure, "false");
  assert.deepEqual(replaySale.trace.filter((e: any) => e.key === "inventory")
    .map((e: any) => staleRead.profile.instances[e.fiber - 1]), staleRead.inputs[0].prefix);
  writeFileSync(raceEntry, edit(buyers, ["if seen", "if seen && Ref.get(inventory)"]));
  assert.match(raceCheck()[0].detail, /outside a scheduled callback/);
  writeFileSync(raceEntry, buyers);
  writeFileSync(racePlan, edit(receiptPlan, ['"orders"', '"missing"']));
  assert.equal(raceCheck()[0].status, "Unknown");
}
