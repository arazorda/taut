import assert from "node:assert/strict";
import { cpSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { edit, byLabel, fixtures, read, type Suite } from "./harness.ts";

export async function applications({ tmp, run }: Suite) {
  // Exercise a real app, including the build gate and runtime guards.
  // A reset rule covers every legal Count. The projected machine keeps
  // its entry checks even under --opt.
  run(0, "init", "counter", "--template", "spa");
  const web = join(tmp, "counter");
  const webPlan = join(web, "taut.toml");
  const webRoot = join(web, "src/Counter");
  const counter = join(webRoot, "Machine.tt");
  const programBody = edit(read(counter), [/^summary rule "counter transitions"[^]*/m, ""]) + `
rule "reset returns to zero" for n: Count { on_ui(state: n, msg: Reset).0 == 0 }
`;
  writeFileSync(counter, programBody);
  run(0, "lock", web);
  const site = join(tmp, "site");
  const spa = (status: number, out: string) => run(status, "build", "--spa", "--verified", "--opt", "--out", out, web);
  spa(0, site);
  assert.equal(JSON.parse(read(join(site, "spa_manifest.json"))).mode, "spa");
  const webModule = join(site, "_internal/Counter.Machine.mjs");
  assert.doesNotMatch(read(webModule), /reset returns to zero|taut-c-erased/);
  const machine = await import(pathToFileURL(webModule).href);
  const reset = machine._V$Counter_DMachine$UiMsg$Reset;
  assert.equal(machine.on_ui(54321, reset)[0], 0);
  assert.throws(() => machine.on_ui(-1, reset), { kind: "DomainBoundViolation" });
  const failedSite = join(tmp, "bad-site");
  writeFileSync(counter, edit(programBody, ["Reset => (0, [])", "Reset => (1, [])"]));
  spa(1, failedSite);
  assert.ok(!existsSync(join(failedSite, "app.mjs")));

  // Follow app -> machine across modules. The host generates arbitrary
  // UI inputs and the browser is only assumed to render successfully.
  const appPath = join(webRoot, "App.tt");
  const appSource = read(appPath) + `
spec fn away(s: Snapshot(SpaApp)) -> Bool = s.state > 0
rule "returns to zero" for run of SpaApp within user {
  away(s: snapshot) leads_to snapshot.state == 0
}
`;
  const appConfig = read(webPlan) + `
[verification.profile.user]
initial = "init"
terminal = "stopped"
instances = ["SpaApp"]
hosts = ["view"]
inputs = ["Inc", "Dec", "Reset"]
faults = []
capacity = []
weak_fair = ["Reset"]
strong_fair = []
`;
  const finiteCounter = edit(programBody, ["1_000_000", "3"]) + "\nfn stopped(s: Count) -> Bool = false\n";
  writeFileSync(counter, finiteCounter);
  writeFileSync(webPlan, appConfig);
  writeFileSync(appPath, appSource);
  run(0, "lock", web);
  const appVerdict = (status: number, ...args: string[]) =>
    byLabel(JSON.parse(run(status, "verify", "--json", ...args, web)), "returns to zero");
  const appRun = appVerdict(0, "--ci");
  assert.deepEqual([appRun.status, appRun.states, appRun.steps], ["ModelChecked", 4, 12]);
  assert.equal(appRun.profile.machine, "Counter.Machine.Counter");
  assert.match(appRun.profile.assumptions[0], /rendering/);
  assert.equal(appRun.profile.app, "Counter.App.SpaApp");
  appVerdict(0);
  assert.equal(byLabel(JSON.parse(run(0, "test", "--json", web)), "returns to zero").cached, true);
  writeFileSync(counter, edit(finiteCounter, ["state + 1", "state"]));
  assert.equal(appVerdict(1).status, "Vacuous");
  writeFileSync(counter, finiteCounter);
  const appOut = join(tmp, "app-cycle");
  spa(0, appOut);
  writeFileSync(webPlan, edit(appConfig, ['weak_fair = ["Reset"]', 'weak_fair = []']));
  assert.match(JSON.parse(run(1, "verify", "--ci", "--json", web)).error, /drift/);
  const appCycle = appVerdict(1).inputs[0];
  run(0, "lock", web);
  spa(1, failedSite);
  const appMachine = await import(pathToFileURL(join(appOut, "_internal/Counter.Machine.mjs")).href);
  const deliver = (state: number, msg: string) => appMachine.on_ui(state, appMachine["_V$Counter_DMachine$UiMsg$" + msg])[0];
  const cycleRoot = appCycle.prefix.reduce(deliver, appMachine.init()[0]);
  assert.ok(cycleRoot > 0 && appCycle.cycle.length);
  assert.equal(appCycle.cycle.reduce((n: number, msg: string) => {
    const after = deliver(n, msg);
    assert.ok(after > 0);
    return after;
  }, cycleRoot), cycleRoot);
  writeFileSync(webPlan, edit(appConfig, ['hosts = ["view"]', "hosts = []"]));
  run(1, "check", web);
  writeFileSync(webPlan, appConfig);
  writeFileSync(appPath, edit(appSource, [" within user", ""]));
  run(1, "check", web);

  // A synchronous perform may itself trigger commands. Compare both
  // production controllers with the model, including their startup order.
  const dispatch = join(tmp, "dispatch");
  cpSync(join(fixtures, "dispatch"), dispatch, { recursive: true });
  const dispatchFile = join(dispatch, "src/App.tt");
  const dispatchPlan = join(dispatch, "taut.toml");
  const dispatchBody = read(dispatchFile);
  const dispatchConfig = read(dispatchPlan);
  const dispatchRules = (code: number, ...opts: string[]) =>
    JSON.parse(run(code, "verify", "--json", ...opts, dispatch));
  const replayDispatch = async (startup: boolean, unit = false) => {
    run(0, "lock", dispatch);
    const result = dispatchRules(0, "--ci");
    const ordered = byLabel(result, "ordered replies");
    assert.equal(ordered.profile.perform, "App.perform_cmd");
    assert.equal(ordered.status, "ModelChecked");
    assert.equal(byLabel(result, "drain").status, "ModelChecked");
    assert.deepEqual([ordered.states, ordered.steps], unit ? [4, 6] : startup ? [4, 5] : [5, 7]);
    for (const kind of ["js", "spa"]) {
      const out = join(tmp, "emit-" + kind + startup + unit);
      run(0, "build", "--" + kind, "--verified", "--opt", "--no-sourcemap", "--out", out, dispatch);
      const js = kind === "js";
      const m = await import(pathToFileURL(join(out, js ? "App.mjs" : "app.mjs")).href);
      const ctrl = js ? m.createDispatchAppController() : m.appSpec.createController();
      const labels = ["Idle", "Waiting", "FirstSeen", "SecondSeen", "Done", "Wrong"];
      const observe = () => js ? ctrl.getSnapshot() : labels[ctrl.getSnapshot().state];
      const trace = [observe()];
      ctrl.subscribe(() => trace.push(observe()));
      ctrl.start();
      if (!startup) {
        const r = ctrl.dispatch(js ? "Start" : 0);
        if (js) assert.deepEqual(r.value.commands, ["First", "Second"]);
      }
      assert.deepEqual(trace, unit ? ["Idle", "Waiting", "Done"] : labels.slice(startup ? 1 : 0, -1));
      ctrl.destroy();
    }
  };
  await replayDispatch(false);
  dispatchRules(0);
  assert.equal(byLabel(JSON.parse(run(0, "test", "--json", dispatch)), "ordered replies").cached, true);
  writeFileSync(dispatchFile, edit(dispatchBody, ["= Ack(c)", "= Ack(First)"]));
  const incorrect = byLabel(JSON.parse(run(1, "test", "--json", dispatch)), "ordered replies");
  assert.equal(incorrect.status, "Refuted");
  assert.deepEqual(incorrect.inputs[0].prefix, ["Start", "perform", "perform"]);
  writeFileSync(dispatchFile, edit(dispatchBody,
    ["= Ack(c)", "= Ack(c)\nfn alternate(c: Cmd) -> Reply = Ack(c)"],
    ["perform: perform_cmd", "perform: alternate"],
  ));
  assert.match(dispatchRules(1, "--ci").error, /drift/);
  writeFileSync(dispatchFile, dispatchBody);
  writeFileSync(dispatchPlan, edit(dispatchConfig, ['"Ignore"', '"Ignore", "Ack"']));
  assert.match(dispatchRules(1).error, /cover every action/);
  writeFileSync(dispatchPlan, dispatchConfig + "\n[verification.schedules]\ncompleted = 1\nsteps_per_schedule = 1\n");
  const partial = JSON.parse(run(0, "test", "--json", dispatch));
  assert.equal(byLabel(partial, "drain").status, "Bounded");
  assert.equal(byLabel(partial, "drain").exhausted, false);
  writeFileSync(dispatchPlan, dispatchConfig);
  writeFileSync(dispatchFile, edit(dispatchBody, ["perform: perform_cmd", "perform: fn(c: Cmd) => Ack(c)"]));
  assert.match(dispatchRules(1).error, /UnsupportedAppRun|resolved performer/);
  writeFileSync(dispatchFile, edit(dispatchBody,
    ["(FirstSeen, [Follow])", "(Waiting, [First])"],
    ["[First, Second]", "[First]"],
  ));
  const loopingReply = byLabel(dispatchRules(1), "drain");
  assert.deepEqual(loopingReply.inputs[0].cycle, ["perform"]);
  writeFileSync(dispatchFile, edit(dispatchBody,
    ["(Idle, [])", "(Waiting, [First, Second])"],
    ["Ack(Second)", "Ack(Swap)"],
    ["Ack(Follow)", "Ack(Second)"],
    ["Ack(Swap)", "Ack(Follow)"],
    ["s.pending == [Second, Follow]", "(s.pending == [Follow] && s.startup == [Second])"],
  ));
  await replayDispatch(true);
  // JavaScript undefined is a valid () reply. Dropping it leaves the
  // emitted controller stuck despite the model's progress proof.
  const unitReply = edit(dispatchBody,
    ["server_msg: Reply", "server_msg: ()"],
    ["-> Reply = Ack(c)", "-> () = ()"],
    ["-> Reply = Defect", "-> () = ()"],
    [/fn receive[^]*?\n}/, "fn receive(s: State, msg: ()) -> (State, Array(Cmd)) = (Done, [])"],
  );
  writeFileSync(dispatchFile, unitReply);
  await replayDispatch(false, true);
}
