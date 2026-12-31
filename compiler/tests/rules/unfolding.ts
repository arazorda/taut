import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { byLabel, edit, statuses, type Suite } from "./harness.ts";

// Which bodies a proof may unfold, and what it still depends on when it does.
export async function unfolding({ run, packageDir }: Suite) {
  const lib = packageDir("lib");
  const app = packageDir("app", "lib");
  const libFile = join(lib, "src/Lib.tt");
  const libSource = `module Lib
realm shared
pub struct P { a: Int, b: Int }
pub error Big = | Over
fn hidden(x: Int) -> Int = x
@transparent
pub fn make(a: Int, b: Int) -> P = P { a: a, b: b }
@transparent
pub fn swap(_ p: P) -> P = P { a: p.b, b: p.a }
@transparent
pub fn small(x: Int) -> Int fails Big = if x > 9 { fail Big.Over } else { x }
@transparent
pub fn through(x: Int) -> Int = hidden(x: x)
pub fn closed(x: Int) -> Int = x
`;
  const appSource = `module App
realm shared
import Lib
rule "swap twice" for p: Lib.P { Lib.swap(Lib.swap(p)) == p }
rule "wrong field" for x: Int { Lib.swap(Lib.make(a: 1, b: x)).a == 1 }
rule "fallible" for x: Int { match capture(Lib.small(x: x)) { Ok(v) => v == x && x <= 9, Fail(e) => x > 9 && e == Lib.Big.Over } }
rule "private helper" for x: Int { Lib.through(x: x) == x }
rule "unmarked" for x: Int { Lib.closed(x: x) == x }
`;
  writeFileSync(libFile, libSource);
  writeFileSync(join(app, "src/App.tt"), appSource);
  const seen = JSON.parse(run(1, "verify", "--json", app));
  assert.deepEqual(seen.rules.map((r: any) => [r.label, r.status]), [
    ["swap twice", "Proved"], ["wrong field", "Refuted"], ["fallible", "Proved"],
    ["private helper", "Unknown"], ["unmarked", "Unknown"],
  ]);
  assert.deepEqual(byLabel(seen, "swap twice").premises, ["Lib.body: swap"]);

  // The published body is evidence, so editing it must reopen the caller's rule.
  const swapOnly = appSource.split("\n").slice(0, 4).join("\n") + "\n";
  writeFileSync(join(app, "src/App.tt"), swapOnly);
  run(0, "verify", "--json", app);
  assert.equal(JSON.parse(run(0, "test", "--json", app)).rules[0].cached, true);
  writeFileSync(libFile, edit(libSource, ["a: p.b, b: p.a", "a: p.b, b: p.b"]));
  assert.equal(JSON.parse(run(1, "verify", "--json", app)).rules[0].status, "Refuted");

  // Unfolding does not discharge the callee's own obligations.
  writeFileSync(libFile, edit(libSource, ["fn hidden(x: Int) -> Int = x", "@transparent\npub fn next(x: Int) -> Int = x + 1\nfn hidden(x: Int) -> Int = x"]));
  writeFileSync(join(app, "src/App.tt"), `module App
realm shared
import Lib
pub fn after(x: Int) -> Int requires x >= 0 && x < 100 = Lib.next(x: x)
rule "after" for x: Int when x >= 0 && x < 100 { after(x: x) == x + 1 }
`);
  const unsafe = JSON.parse(run(1, "verify", "--json", app));
  assert.equal(statuses(unsafe.report.modules.find((m: any) => m.module === "App").functions).after, "ProvedModulo");

  // Bodies that cannot be unfolded, or are not public, cannot be published.
  for (const [declaration, code] of [
    ["@transparent\nfn secret(x: Int) -> Int = x", /TransparentMustBePublic/],
    ["@transparent\npub fn down(x: Int) -> Int requires x >= 0 decreases x = if x == 0 { 0 } else { down(x: x - 1) }", /TransparentMustBeLoopFree/],
  ] as const) {
    writeFileSync(libFile, `module Lib\nrealm shared\n${declaration}\n`);
    assert.match(run(1, "check", "--json", lib), code);
  }

  // Inside a package a summary shortens the proof but does not hide the body.
  const local = packageDir("local");
  writeFileSync(join(local, "src/Inner.tt"), `module Inner
realm shared
pub fn grow(x: Int) -> Int requires x >= 0 && x < 100 = x + 10
summary rule "grow" for grow { result >= x }
`);
  writeFileSync(join(local, "src/Outer.tt"), `module Outer
realm shared
import Inner
rule "from the summary" for x: Int when x >= 0 && x < 100 { Inner.grow(x: x) >= x }
rule "from the body" for x: Int when x >= 0 && x < 100 { Inner.grow(x: x) == x + 10 }
rule "false" for x: Int when x >= 0 && x < 100 { Inner.grow(x: x) == x + 9 }
`);
  const inner = JSON.parse(run(1, "verify", "--json", local));
  assert.equal(byLabel(inner, "from the summary").status, "Proved");
  assert.equal(byLabel(inner, "from the body").status, "Proved");
  assert.equal(byLabel(inner, "false").status, "Refuted");

  // Collections held by a generic record use the caller's type arguments.
  const generic = packageDir("generic");
  const file = join(generic, "src/Queue.tt");
  const source = `module Queue
realm shared
import Core.Array
import Core.Map
pub struct Entry(op) { key: Int, payload: op }
  invariant self.key >= 0
pub struct Pending(op) { list: Array(Entry(op)), index: Core.Map.Map(Int, Entry(op)) }
  invariant Core.Map.size(self.index) <= Array.len(self.list)
pub fn add(p: Pending(b), e: Entry(b)) -> Pending(b)
  requires Array.len(p.list) < 1_000_000
= Pending { list: Array.push(p.list, value: e), index: Core.Map.insert(p.index, key: e.key, value: e) }
pub fn valid(p: Pending(b), key: Int) -> Bool
= match Core.Map.get(p.index, key: key) { Some(e) => e.key >= 0, None => true }
summary rule "valid" for valid { result }
`;
  const verifyQueue = (text: string, code = 0) => {
    writeFileSync(file, text);
    return JSON.parse(run(code, "verify", "--json", "--no-cache", generic));
  };
  const queue = verifyQueue(source);
  assert.deepEqual(statuses(queue.report.modules[0].functions), { add: "Proved", valid: "Proved" });
  assert.equal(byLabel(queue, "valid").status, "Proved");

  // Bounding the list alone says nothing about space for a new map key.
  const unrelated = verifyQueue(edit(source, ["  invariant Core.Map.size(self.index) <= Array.len(self.list)", ""]));
  const add = unrelated.report.modules[0].functions.find((f: any) => f.fnName === "add");
  assert.equal(add.status, "Unknown");
  assert.ok(add.vcs.some((vc: any) => vc.kind === "IntOverflow" && !vc.passed));

  // The invariant must also hold on construction. Dropping the append violates it.
  const broken = verifyQueue(edit(source, ["Array.push(p.list, value: e)", "p.list"]), 1);
  const failure = broken.safety.find((b: any) => b.function === "Queue.add");
  assert.equal(failure.status, "Refuted");
  assert.equal(failure.method, "replay");
  assert.equal(failure.observed, "InvariantViolation");
}
