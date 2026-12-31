import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { edit, byLabel, fixtures, policy as manifestText, read, type Suite } from "./harness.ts";

export async function policy({ tmp, run }: Suite) {
  const pilot = join(tmp, "pilot");
  cpSync(join(fixtures, "pilot"), pilot, { recursive: true });
  const manifest = join(pilot, "taut.toml");
  const mathFile = join(pilot, "src/Math.tt");
  const math = read(mathFile);
  const halfFile = join(pilot, "src/Half.tt");
  const half = read(halfFile);
  const invoke = (cmd: string, code = 0) => JSON.parse(run(code, cmd, "--json", pilot));
  assert.ok(invoke("check").ok);
  const quick = invoke("test");
  assert.equal(quick.scenarios.passed, 1);
  assert.equal(quick.rules.find((r: any) => r.label === "classify").status, "Tested");
  assert.match(JSON.parse(run(1, "verify", "--ci", "--json", pilot)).error, /Missing/);
  const candidate = invoke("lock");
  const lock = JSON.parse(read(join(pilot, "taut.contracts.lock")));
  assert.equal(lock.verification.mode, "rules-v1");
  assert.ok(lock.verification.rules.some((r: any) => r.label === "small successor"));
  assert.equal(JSON.parse(run(0, "lock", "--check", "--json", pilot)).hash, candidate.hash);
  const audit = (status: number) => JSON.parse(run(status, "audit", "--diff", join(fixtures, "pilot"), "--json", pilot));
  writeFileSync(mathFile, edit(math, ["a + b", "b + a"]));
  assert.equal(audit(0).verdict, "PolicyUnchanged");
  run(0, "lock", "--check", pilot);
  writeFileSync(mathFile, edit(math, ["x <= 100", "x <= 90"]));
  run(1, "lock", "--check", pilot);
  // Replacing both the implementation and the lock cannot bless a narrowed guard.
  writeFileSync(mathFile, edit(read(mathFile), ["a + b", "b + a"]));
  invoke("lock");
  assert.equal(audit(1).verdict, "ReviewRequired");
  writeFileSync(mathFile, math);
  assert.equal(invoke("lock").hash, candidate.hash);
  writeFileSync(manifest, edit(manifestText, ["seed = 5", "seed = 6"]));
  assert.match(JSON.parse(run(1, "verify", "--ci", "--json", pilot)).error, /drift/);
  writeFileSync(manifest, manifestText);
  const full = JSON.parse(run(0, "verify", "--ci", "--json", pilot));
  assert.equal(full.scenarios.passed, 1);
  writeFileSync(mathFile, edit(math, ["b: 2) == 3", "b: 2) == 4"]));
  const failingScenario = JSON.parse(run(1, "verify", "--ci", "--json", pilot));
  assert.equal(failingScenario.scenarios.failed, 1);
  assert.equal(failingScenario.ok, false);
  run(1, "build", "--verified", "--js", "--out", join(pilot, "blocked"), pilot);
  writeFileSync(mathFile, math);
  assert.deepEqual(full.plan, { version: 6, seed: 5, admitted: 10, attempts: 200 });
  assert.equal(byLabel(full, "exact").from, "integer boundary");
  assert.equal(byLabel(full, "exact").status, "Evaluated");
  assert.equal(byLabel(full, "finite").admitted, 2);
  assert.equal(byLabel(full, "finite").exhausted, true);
  assert.equal(byLabel(full, "progress").admitted, 10);
  assert.ok(byLabel(full, "progress").rejected > 0);
  assert.deepEqual(byLabel(full, "progress"), byLabel(quick, "progress"));
  for (const label of ["classify", "small successor"]) {
    assert.equal(byLabel(full, label).status, "Proved");
  }

  // Production callers still need the transitive precondition helpers.
  const reach = join(tmp, "reach");
  const reachOut = join(tmp, "reach-js");
  mkdirSync(join(reach, "src"), { recursive: true });
  writeFileSync(join(reach, "taut.toml"), manifestText);
  writeFileSync(join(reach, "src/Reach.tt"), `module Reach
realm shared
spec fn needed(n: Int) -> Bool = n > 0
spec fn allowed(n: Int) -> Bool = needed(n: n)
spec fn extra(n: Int) -> Bool = n < 0
spec fn negative(n: Int) -> Bool = extra(n: n)
pub export fn receive(n: Int) -> Int requires allowed(n: n) = n
rule "negative" { negative(n: -1) }
`);
  run(0, "verify", reach);
  run(0, "build", "--js", "--no-cache", "--out", reachOut, reach);
  assert.doesNotMatch(read(join(reachOut, "_internal/Reach.mjs")), /extra|negative/);
  const { receive } = await import(pathToFileURL(join(reachOut, "Reach.mjs")).href);
  assert.equal(receive(0).error.kind, "Taut.Boundary.PreconditionViolation");
  assert.equal(receive(1).value, 1);

  const published = join(tmp, "published");
  const lawsFile = join(published, "src/Laws.tt");
  const clientFile = join(published, "src/Client.tt");
  mkdirSync(dirname(lawsFile), { recursive: true });
  writeFileSync(join(published, "taut.toml"), manifestText);
  const laws = `module Laws
realm shared
pub fn positive(x: Int) -> Bool = x > 0
pub rule "positive.input" for x: Int when x >= 1 { positive(x: x) }
`;
  writeFileSync(lawsFile, laws);
  writeFileSync(clientFile, `module Client
realm shared
import Laws
rule "use imported rule" for n: Int when n > 1 {
  use_lemma(Laws.rule("positive.input", n))
  true
}
`);
  const imported = (cmd: string, status = 0) => JSON.parse(run(status, cmd, ...(cmd == "check" ? [] : ["--no-cache"]), "--json", published));
  assert.equal(byLabel(imported("test"), "use imported rule").status, "Tested");
  assert.equal(byLabel(imported("verify"), "use imported rule").status, "Proved");
  writeFileSync(lawsFile, edit(laws, ["x >= 1", "x >= 10"]));
  assert.match(byLabel(imported("verify", 1), "use imported rule").detail, /Guard failed/);
  writeFileSync(lawsFile, edit(laws, ["positive(x: x)", "false"]));
  assert.notEqual(byLabel(imported("verify", 1), "use imported rule").status, "Proved");
  for (const invalid of [
    edit(laws, ["pub fn", "fn"]), edit(laws, ["pub rule", "rule"]),
    edit(laws, ["pub rule", "pub check rule"]), edit(laws, ["for x: Int when x >= 1 { positive(x: x)", "{ true"]),
  ]) {
    writeFileSync(lawsFile, invalid);
    assert.ok(imported("check", 1).error);
  }
  writeFileSync(lawsFile, laws + 'pub summary rule "public result" for positive { result == (x > 0) }\n');
  assert.equal(byLabel(imported("verify"), "public result").status, "Proved");

  // Exact solver results can be shared locally. Reconstruct all proof
  // dependencies even on a hit and never trust these records in CI.
  const warm = invoke("verify");
  const hot = invoke("verify");
  assert.ok(hot.cache_hits > warm.cache_hits);
  assert.ok(hot.cache_misses < warm.cache_misses);
  assert.equal(full.cache_hits, 0);
  const reused = invoke("test");
  assert.equal(reused.scenarios.passed, 1);
  assert.equal(byLabel(reused, "classify").cached, true);
  assert.equal(byLabel(reused, "classify").admitted, 0);
  assert.equal(byLabel(reused, "finite").status, "Tested");
  assert.equal(byLabel(reused, "exact").status, "Evaluated");
  assert.equal(byLabel(JSON.parse(run(0, "test", "--json", "--no-cache", pilot)), "classify").cached, false);
  writeFileSync(mathFile, math + "\nfn unrelated() -> Int = 47\n");
  assert.equal(byLabel(invoke("test"), "small successor").cached, true);
  writeFileSync(mathFile, edit(math, ["a + b", "b + a"]));
  const changed = invoke("test");
  assert.equal(byLabel(changed, "small successor").cached, false);
  assert.equal(byLabel(changed, "classify").cached, true);
  writeFileSync(mathFile, edit(math, ["x <= 100", "x <= 90"]));
  assert.equal(byLabel(invoke("test"), "small successor").cached, false);
  writeFileSync(mathFile, math);
  writeFileSync(manifest, edit(manifestText, ["seed = 5", "seed = 11"]));
  assert.equal(byLabel(invoke("test"), "classify").cached, false);
  writeFileSync(manifest, manifestText);
  const cacheFile = join(pilot, ".taut-cache/rule-obligations-v1");
  const prior = read(cacheFile);
  writeFileSync(cacheFile, prior.slice(0, -64));
  assert.equal(byLabel(invoke("test"), "classify").cached, false);
  assert.equal(invoke("verify").cache_hits, warm.cache_hits);
  assert.equal(JSON.parse(run(0, "verify", "--json", "--ci", pilot)).cache_hits, 0);

  // The policy accepts valid recovery after uncertainty while rejecting
  // both a reply for another order and an implementation that never settles.
  const recoverFile = join(pilot, "src/Checkout/Recover.tt");
  const recover = read(recoverFile);
  const recoveryLabel = "only a receipt for the waiting order settles payment";
  assert.equal(byLabel(full, recoveryLabel).status, "Proved");
  for (const [sameOrder, mutation] of [
    [false, edit(recover, ["waiting == reply.order && ", ""])],
    [true, edit(recover, ["State.Paid(waiting)", "State.Uncertain(waiting)"])],
  ] as const) {
    writeFileSync(recoverFile, mutation);
    const failure = byLabel(invoke("verify", 1), recoveryLabel);
    assert.equal(failure.status, "Refuted");
    const [waiting, reply] = failure.inputs;
    const fields = Object.fromEntries(reply.v);
    assert.equal(JSON.stringify(waiting) === JSON.stringify(fields.order), sameOrder);
    assert.equal(fields.accepted.v, true);
    assert.ok(fields.receipt.v.length > 0);
  }
  writeFileSync(recoverFile, recover);
  const guard = full.safety.find((s: any) => s.function === "Math.add");
  assert.equal(guard.status, "RuntimeGuarded");
  assert.equal(guard.detail, "IntOverflow");
  assert.deepEqual([guard.method, guard.expected, guard.observed], ["replay", "no defect", "IntOverflow"]);
  assert.deepEqual([guard.span.file, guard.span.line], ["src/Math.tt", 4]);
  assert.match(full.semantics.std, /^[0-9a-f]{64}$/);
  assert.ok(full.semantics.compiler && full.semantics.intrinsics && full.semantics.rlimit > 0);
  assert.ok(full.safety.every((v: any) => v.span && /^[0-9a-f]{64}$/.test(v.dependencyHash)));
  const guardFrom = (report: any) => report.safety.find((v: any) => v.function === "Math.add");
  const replaySafety = (code: number, v: any) => guardFrom(JSON.parse(run(code, ...v.replayArgv.slice(1))));
  assert.deepEqual(replaySafety(0, guard), guard);
  writeFileSync(mathFile, math + "\nfn unrelated_safety() -> Bool = true\n");
  assert.equal(guardFrom(invoke("verify")).dependencyHash, guard.dependencyHash);
  writeFileSync(mathFile, math);
  const output = join(tmp, "pilot-js");
  run(0, "build", "--js", "--out", output, pilot);
  assert.doesNotMatch(read(join(output, "_internal/Math.mjs")), /small successor|integer boundary|rule: /);
  const compiled = await import(pathToFileURL(join(output, "Math.mjs")).href);
  assert.throws(() => compiled.add(...guard.inputs.map((i: any) => Number(i.v))), { kind: "IntOverflow" });
  assert.throws(() => compiled.add(Number.MAX_SAFE_INTEGER, 1), { kind: "IntOverflow" });
  const verifiedOutput = join(tmp, "verified-js");
  JSON.parse(run(0, "build", "--js", "--verified", "--json", "--out", verifiedOutput, pilot));
  const released = await import(pathToFileURL(join(verifiedOutput, "Math.mjs")).href);
  assert.throws(() => released.add(Number.MAX_SAFE_INTEGER, 1), { kind: "IntOverflow" });
  run(2, "build", "--js", "--verified", "--erase-proved-checks", "--out", output, pilot);
  const noOutput = join(tmp, "unproved-js");
  writeFileSync(recoverFile, edit(recover, ["waiting == reply.order && ", ""]));
  run(1, "build", "--js", "--verified", "--out", noOutput, pilot);
  assert.ok(!existsSync(join(noOutput, "Math.mjs")));
  writeFileSync(recoverFile, recover);
  writeFileSync(mathFile, edit(math, ["x <= 100", "x <= 90"]));
  run(1, "build", "--js", "--verified", "--out", noOutput, pilot);
  assert.ok(!existsSync(join(noOutput, "Math.mjs")));
  writeFileSync(mathFile, math);
  writeFileSync(manifest, manifestText + '\n[verification]\nrequire_safe = ["Math.add"]\n');
  const required = invoke("verify", 1).safety.find((s: any) => s.function === "Math.add");
  assert.equal(required.required, true);
  assert.notEqual(required.dependencyHash, guard.dependencyHash);
  assert.deepEqual(required.inputs, guard.inputs);
  assert.deepEqual(replaySafety(1, required), required);
  assert.equal(required.status, guard.status);
  assert.equal(required.observed, guard.observed);
  writeFileSync(manifest, manifestText + '\n[verification]\nrequire_safe = ["Math.missing"]\n');
  assert.match(invoke("check", 1).error, /require_safe/);
  writeFileSync(manifest, manifestText);
  writeFileSync(halfFile, edit(half, ["r == x / 2", "r != x / 2"]));
  for (const cmd of ["test", "verify"]) assert.equal(byLabel(invoke(cmd, 1), "classify").status, "Refuted");
  writeFileSync(halfFile, half);
  writeFileSync(mathFile, math + '\nrule "overflow" { add(a: 9007199254740991, b: 1) > 0 }\n');
  assert.match(byLabel(invoke("verify", 1), "overflow").detail, /IntOverflow/);
  writeFileSync(mathFile, math + '\ncheck rule "never" for x: Int when x != x { true }\n');
  const never = byLabel(invoke("verify", 1), "never");
  assert.equal(never.admitted, 0);
  assert.equal(never.rejected, 200);
  assert.equal(never.status, "Unknown");
  writeFileSync(mathFile, math + '\nrule "ill typed" { 2 }\n');
  run(1, "build", "--js", "--out", output, pilot);
}
