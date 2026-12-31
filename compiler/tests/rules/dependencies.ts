import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { edit, fixtures, read, type Suite } from "./harness.ts";

export async function dependencies({ tmp, run, packageDir }: Suite) {
  // A private dependency implementation cannot establish a public premise.
  const privateLib = packageDir("privateimpl");
  const client = packageDir("client", "privateimpl");
  const clientFile = join(client, "src/New.tt");
  const clientSource = `module New
realm shared
import Old
pub export fn forward(x: Int) -> Int = Old.echo(x: x)
pub export fn identity(x: Int) -> Int = x
rule "local" for x: Int { identity(x: x) == x }
rule "across" for x: Int { forward(x: x) == x }
rule "direct" for x: Int { Old.echo(x: x) == x }
`;
  writeFileSync(clientFile, clientSource);
  {
    writeFileSync(join(privateLib, "src/Old.tt"), `module Old
realm shared
pub export fn echo(x: Int) -> Int = x
`);
    run(0, "lock", "--contracts", client);
    const conditional = JSON.parse(run(1, "verify", "--ci", "--json", client));
    assert.deepEqual(conditional.rules.map((r: any) => r.status), ["Proved", "Unknown", "Unknown"]);
    assert.deepEqual(conditional.safety.map((f: any) => f.status), ["ProvedModulo", "ProvedSafe"]);
    const userModule = conditional.report.modules.find((m: any) => m.module === "New");
    assert.ok(userModule.functions.find((f: any) => f.fnName === "rule: across").unverifiedDeps.includes("Old.echo"));
    run(1, "build", "--verified", "--js", "--out", join(client, "blocked"), client);
  }
  writeFileSync(clientFile, edit(clientSource, [/^rule "across"[^]*/m, ""]));
  writeFileSync(join(privateLib, "src/Old.tt"), "module Old\nrealm shared\npub export fn echo(x: Int) -> Int requires x >= 0 = x\n");
  // Consumers may use the exact published relation only after
  // rechecking its implementation and replaying its coverage witnesses.
  const publishedLib = packageDir("relations");
  const subscriber = packageDir("subscriber", "relations");
  const relFile = join(publishedLib, "src/Relations.tt");
  const ruleFile = join(subscriber, "src/Subscriber.tt");
  const libSource = `module Relations
realm shared
pub export fn echo(x: Int) -> Int requires x >= 0 = x
pub summary rule "identity" for echo { result == x }
`;
  const useSource = `module Subscriber
realm shared
import Relations
pub export fn forward(x: Int) -> Int requires x >= 0 = Relations.echo(x: x)
rule "indirect" for x: Int when x >= 0 { forward(x: x) == x }
rule "direct" for x: Int when x >= 0 { Relations.echo(x: x) == x }
`;
  writeFileSync(ruleFile, useSource);
  writeFileSync(relFile, libSource);
  const consume = (status: number) => JSON.parse(run(status, "verify", "--json", subscriber));
  const importedProof = consume(0);
  assert.equal(importedProof.safety[0].status, "ProvedSafe");
  for (const r of importedProof.rules) {
    assert.equal(r.status, "Proved");
    assert.deepEqual(r.premises, ["Relations.summary: identity"]);
  }
  assert.equal(JSON.parse(run(0, "test", "--json", subscriber)).rules[0].cached, true);
  for (const change of [
    edit(libSource, ["pub summary", "summary"]),
    edit(libSource, ["result == x", "result == 0"]),
    edit(libSource, ["result == x", "result >= 0"]),
    edit(libSource, [/pub summary.*/, 'pub rule "identity" for x: Int when false { echo(x: x) == x }']),
  ]) {
    writeFileSync(relFile, change);
    assert.equal(JSON.parse(run(0, "test", "--json", subscriber)).rules[0].cached, false);
    assert.equal(consume(1).rules[1].status, "Unknown");
  }
  writeFileSync(relFile, edit(libSource, [">= 0 = x", ">= 0 = 0"]));
  assert.equal(consume(1).rules[0].status, "Refuted");
  writeFileSync(relFile, edit(libSource, [/pub summary.*/, 'pub rule "identity" for x: Int when x >= 0 { echo(x: x) == x }']));
  writeFileSync(ruleFile, useSource + `rule "explicit" for x: Int when x >= 0 {
  use_lemma(Relations.rule("identity", x))
  Relations.echo(x: x) == x
}
`);
  for (const r of consume(0).rules) assert.deepEqual(r.premises, ["Relations.rule: identity"]);
  for (const dir of [publishedLib, subscriber]) run(0, "lock", "--contracts", dir);
  const subOut = join(tmp, "subscriber-js");
  run(0, "build", "--verified", "--js", "--out", subOut, subscriber);
  const subApi = await import(pathToFileURL(join(subOut, "Subscriber.mjs")).href);
  assert.equal(subApi.forward(-1).error.kind, "Taut.Boundary.PreconditionViolation");
  assert.equal(subApi.forward(9).value, 9);

  const fallibleLib = packageDir("fallible");
  const fallibleClient = packageDir("fallibleclient", "fallible");
  const half = read(join(fixtures, "pilot/src/Half.tt"));
  writeFileSync(join(fallibleLib, "src/Half.tt"), edit(half,
    [/check rule "progress"[^]*/, ""],
    ["fn half", "pub fn half"],
    ["summary rule", "pub summary rule"],
  ));
  writeFileSync(join(fallibleClient, "src/Client.tt"), `module Client
realm shared
import Half
rule "reject" for x: Int when x < 0 {
  match capture(Half.half(x: x)) {
    Ok(_) => false,
    Fail(e) => e == Half.E.Neg,
  }
}
`);
  const importedExit = JSON.parse(run(0, "verify", "--json", fallibleClient)).rules[0];
  assert.equal(importedExit.status, "Proved");
  assert.deepEqual(importedExit.premises, ["Half.summary: classify"]);

  const newLib = packageDir("newlib");
  writeFileSync(join(newLib, "src/Lib.tt"), `module Lib
realm shared
pub export fn echo(x: Int) -> Int requires x >= 0 = x
rule "zero" { echo(x: 0) == 0 }
`);
  {
    const dir = client;
    const out = join(dir, "out");
    run(0, "build", "--js", "--out", out, dir);
    const api = await import(pathToFileURL(join(out, "New.mjs")).href);
    assert.equal(api.forward(1).value, 1);
    assert.throws(() => api.forward(-1), { kind: "PreconditionViolation" });
  }

  // Each package must satisfy its own rules against the same bytes that
  // ship. An unpublished claim grants no premise or check erasure.
  const middle = packageDir("middle", "newlib");
  const consumer = packageDir("consumer", "middle");
  const middleFile = join(middle, "src/Middle.tt");
  const middleSource = `module Middle
realm shared
import Lib
pub export fn proxy(x: Int) -> Int requires x >= 0 = Lib.echo(x: x)
`;
  writeFileSync(middleFile, middleSource);
  writeFileSync(join(consumer, "src/Consumer.tt"), `module Consumer
realm shared
import Middle
pub export fn echo(x: Int) -> Int requires x >= 0 = Middle.proxy(x: x)
`);
  const shipped = join(consumer, "out");
  const release = (status: number) => JSON.parse(run(status, "build", "--verified", "--js", "--json", "--out", shipped, consumer));
  for (const dir of [middle, consumer]) run(0, "lock", "--contracts", dir);
  assert.match(release(1).error, /Missing taut.contracts.lock/);
  run(0, "lock", "--contracts", newLib);
  release(0);
  const bundle = await import(pathToFileURL(join(shipped, "Consumer.mjs")).href);
  assert.equal(bundle.echo(42).value, 42);
  assert.equal(bundle.echo(-1).error.kind, "Taut.Boundary.PreconditionViolation");
  const libFile = join(newLib, "src/Lib.tt");
  const goodLib = read(libFile);
  writeFileSync(libFile, edit(goodLib, [">= 0 = x", ">= 0 = 1"]));
  assert.equal(release(1).rules[0].status, "Refuted");
  writeFileSync(libFile, goodLib);
  writeFileSync(middleFile, edit(middleSource, [" requires x >= 0", ""]));
  run(0, "lock", "--contracts", middle);
  assert.equal(release(1).safety[0].status, "Refuted");
  writeFileSync(middleFile, middleSource);
  writeFileSync(join(middle, "taut.toml"), read(join(middle, "taut.toml")) + '\n[verification]\nrequire_safe = ["Middle.proxy"]\n');
  run(0, "lock", "--contracts", middle);
  assert.equal(release(1).safety[0].status, "ProvedModulo");
}
