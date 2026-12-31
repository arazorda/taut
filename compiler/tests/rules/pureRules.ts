import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseModule } from "../../../phase0/0a-kernel/src/parser.ts";
import { typecheckProgram } from "../../../phase0/0a-kernel/src/typecheck.ts";
import { verifyProgram } from "../../../phase0/0b-verify/src/vcgen.ts";
import { edit, fixtures, read, statuses, type Verdict, type Suite } from "./harness.ts";

export async function pureRules({ tmp, run, packageDir }: Suite) {
  const file = join(tmp, "Tabs.tt");
  const cache = join(tmp, "preview-cache");
  function preview(source: string, exit: number) {
    writeFileSync(file, source);
    const result = JSON.parse(run(exit, "verify", "--rules-preview", "--json", "--cache-dir", cache, file));
    assert.equal(result.preview, true);
    assert.ok(!existsSync(cache));
    return result;
  }
  // A false invariant legitimately rejects a candidate. A nested
  // construction that traps inside that invariant invalidates the run.
  // A stale size can make an insertion appear to shrink a map. Enforce
  // the construction boundary used by both the sampler and collection model.
  const mapSource = `module Tabs
realm shared
import Core.Map
pub fn counts() -> Core.Map.Map(Int, Int)
= Core.Map.singleton(key: 1, value: 1)
`;
  writeFileSync(file, mapSource);
  run(0, "check", file);
  writeFileSync(file, edit(mapSource, ["Core.Map.singleton(key: 1, value: 1)",
    "Core.Map.Map.Bin { size: 42, key: 1, value: 1, left: Core.Map.Map.Tip, right: Core.Map.Map.Tip }"]));
  const invalidMap = JSON.parse(run(1, "check", "--json", file));
  assert.deepEqual(invalidMap.diagnostics.map((d: { code: string }) => d.code), ["PrivateConstructor"]);

  const invalidInput = `module Tabs
realm shared
pub struct Permit { valid: Bool }
  invariant self.valid
pub struct Input { b: Bool }
  invariant (Permit { valid: self.b }).valid
check rule "candidate" for p: Input { p.b }
`;
  const defect = preview(invalidInput, 1).rules[0];
  assert.equal(defect.status, "Refuted");
  assert.equal(defect.rejected, 0);
  assert.match(defect.detail, /invariant violated for 'Permit'/);
  const direct = preview(edit(invalidInput, ["(Permit { valid: self.b }).valid", "self.b"]), 0).rules[0];
  assert.deepEqual([direct.admitted, direct.rejected], [1, 1]);

  const tabs = read(join(fixtures, "Tabs.tt"));
  // The frozen parser has no rule declaration. Check the very same predicate
  // as a postcondition on next_tab, substituting the actual return value.
  async function verifyTabsInOracle(source: string) {
    const rule = /^rule "next moves one tab and wraps" for s: TabState \{([^]*)\}\s*$/m;
    const claim = source.match(rule);
    assert.ok(claim, "Missing next_tab predicate");
    const fn = source.slice(0, claim.index);
    const predicate = edit(claim[1].trim(), ["next_tab(s)", "r"]);
    const legacy = edit(fn,
    ["realm shared", "level L3\nrealm shared"],
    ["-> TabState =", `-> TabState\n  ensures match outcome { Ok(r) => ${predicate}, Fail(_) => false, }\n=`],
  );
    const tabsProgram = typecheckProgram([parseModule(legacy)]);
    return (await verifyProgram(tabsProgram)).get("Ui.Tabs")!.functions[0].status;
  }
  const label = "rule: next moves one tab and wraps";
  assert.equal(await verifyTabsInOracle(tabs), "Proved");
  assert.deepEqual(statuses(preview(tabs, 0).report.functions), { next_tab: "Proved", [label]: "Proved" });
  writeFileSync(file, edit(tabs, ["realm shared", "level L3\nrealm shared"]));
  run(1, "verify", "--no-cache", file);
  run(2, "verify", "--rules-preview", "--ci", file);
  const mutant = edit(tabs, ["let i = if", "let i = if s.active == 511 { 511 } else if"]);
  assert.equal(await verifyTabsInOracle(mutant), "Refuted");
  assert.deepEqual(statuses(preview(mutant, 1).report.functions), { next_tab: "Proved", [label]: "Refuted" });

  const header = "module Example\nrealm shared\n";
  const rule = 'rule "ordered" for x: Int, y: Int when x < y { before(x: x, y: y) }\n';
  const body = "fn before(x: Int, y: Int) -> Bool = x != y\n";
  const ordered = preview(header + rule + body, 0).report.functions;
  assert.deepEqual(ordered.map((f: Verdict) => f.fnName), ["before", "rule: ordered"]);
  assert.equal(preview(header + edit(rule, ["x < y", "x < x"]) + body, 1).report.functions.at(-1).status, "Vacuous");
  const wd = preview(header + `
fn positive(x: Int) -> Int requires x > 0 = x
rule "unchecked" for x: Int { positive(x: x) == x }
rule "undefined" for x: Int { x / x == 1 }
rule "guarded" for x: Int when x > 0 { positive(x: x) == x }
`, 1);
  assert.deepEqual(statuses(wd.report.functions), {
    positive: "Proved", "rule: unchecked": "Refuted", "rule: undefined": "Refuted", "rule: guarded": "Proved",
  });
  for (const bad of [rule + rule + body, 'rule "" for x: Int { true }', 'rule "x" for x: Int { x }',
    'rule "x" for run of Worker within recovery { true }', 'check rule "x" { true }', body]) {
    assert.ok(preview(header + bad, 1).error);
  }
  const finiteInputs = preview(header + `
pub domain Slot = Int in 1..=3
pub type Command = | Ready | Push(Bool)
check rule "finite product" for c: Command, d: Slot { c == c && d == d }
`, 0).rules[0];
  assert.equal(finiteInputs.admitted, 9);
  assert.equal(finiteInputs.exhausted, true);
  // Independent integer draws rarely hit x == y or differ by exactly one.
  const paired = preview(header + `
check rule "neighbors" for x: Int, y: Int { x <= 0 || x + 1 != y }
check rule "ties" for x: Int, y: Int { x <= 0 || x != y }
`, 1);
  assert.deepEqual(paired.rules.map((r: Verdict) => r.status), ["Refuted", "Refuted"]);
  const reduced = preview(header + `
check rule "shrink" for x: Int when x > 20 { x < 42 }
`, 1).rules[0];
  assert.equal(reduced.inputs[0].v, "42");
  const narrow = preview(header + `
rule "rare" for x: Int when x == 177771 { x > 0 }
rule "rare false" for x: Int when x == 177771 { x < 0 }
`, 1);
  assert.deepEqual(narrow.rules.map((r: Verdict) => r.status), ["Proved", "Refuted"]);
  assert.equal(narrow.rules[1].inputs[0].v, "177771");
  const failure = header + `
pub error E = | Neg
fn failer(x: Int) -> Int fails E = fail E.Neg
fn pos(x: Int) -> Int fails E requires x > 0 = fail E.Neg
`;
  const badOutcome = preview(failure + `
rule "no successes" for x: Bool { match capture(failer(x: 0)) { Ok(_) => true, Fail(_) => true, } }
rule "bad pre" { match capture(pos(x: 0)) { Ok(_) => false, Fail(_) => true, } }
`, 1);
  assert.deepEqual(badOutcome.rules.map((r: Verdict) => r.status), ["Vacuous", "Refuted"]);
  assert.match(badOutcome.rules[1].detail, /Precondition/);
  assert.ok(preview(failure + 'rule "bad" { capture(pos(x: 1)) == capture(pos(x: 1)) }', 1).error);
  assert.ok(preview(failure + 'summary rule "bad" for pos { true }', 1).error);

  const inst = header + `
rule "base" for x: Int when x > 0 { x != 0 }
rule "derived" for x: Int when x > 0 {
  use_lemma(rule("base", x))
  true
}
`;
  assert.equal(preview(inst, 0).rules[1].status, "Proved");
  assert.ok(preview(edit(inst, ['rule "base"', 'check rule "base"']), 1).error);
  assert.match(preview(edit(inst, ['Int when x > 0 {\n', 'Int {\n']), 1).rules[1].detail, /Guard failed/);
  assert.notEqual(preview(edit(inst, ["x != 0", "false"]), 1).rules[1].status, "Proved");
  const missingArm = preview(`module Dep
realm shared
pub error E = | Bad
fn f(x: Int) -> Int fails E = if x < 0 { fail E.Bad } else { x }
rule "consumer" for n: Int when n > 0 { use_lemma(rule("base", n))
  true }
rule "base" for n: Int when n > 0 {
  match capture(f(x: n)) { Ok(v) => v == n, Fail(_) => true, }
}
`, 1);
  assert.equal(missingArm.rules[0].status, "ProvedModulo");
  assert.equal(missingArm.rules[1].status, "Unknown");
  assert.match(missingArm.rules[1].detail, /witness/);
  const prop = failure + `
rule "nested" for x: Int {
  match capture(pos(x: failer(x: x)?)) { Ok(_) => false, Fail(_) => true, }
}
`;
  assert.equal(preview(prop, 1).rules[0].status, "Refuted");
  const caught = `module Nested
realm shared
pub error E = | Low
fn f(x: Int) -> Int fails E = if x < 0 { fail E.Low } else { x }
rule "argument failure belongs to catch" for x: Int {
  try {
    match capture(f(x: f(x: x)?)) {
      Ok(v) => v == x && x >= 0,
      Fail(_) => false,
    }
  } catch { E.Low => x < 0, }
}
`;
  assert.equal(preview(caught, 0).rules[0].status, "Proved");
  assert.equal(preview(edit(caught, ["E.Low => x < 0", "E.Low => false"]), 1).rules[0].status, "Refuted");
  const union = `module Union
realm shared
pub error E = | Low(Int)
pub error F = | High
fn f(x: Int) -> Int fails { E, F } =
  if x < 0 { fail E.Low(x) } else if x > 10 { fail F.High } else { x }
rule "classify" for x: Int {
  match capture(f(x: x)) {
    Ok(v) => x >= 0 && x <= 10 && v == x,
    Fail(e) => match e { E.Low(n) => n == x && x < 0, F.High => x > 10, },
  }
}
`;
  assert.equal(preview(union, 0).rules[0].status, "Proved");
  assert.equal(preview(edit(union, ["E.Low(x)", "E.Low(0)"]), 1).rules[0].status, "Refuted");
  assert.match(preview(edit(union, ["F.High => x > 10,", ""]), 1).error, /exhaustive/);
  const ground = preview(`module Ground
realm shared
fn id(x: Int) -> Int = x
rule "nonnegative" for x: Int when x >= 0 { id(x: x) >= 0 }
rule "guarded" for a: Int when a > 10 { id(x: a) >= 0 }
rule "identity" for a: Int { id(x: a) == a }
rule "no guard" for a: Int { id(x: a) >= 0 }
`, 1);
  assert.deepEqual(ground.rules[1].premises, ["Ground.rule: nonnegative"]);
  assert.deepEqual(ground.rules[2].premises, []); // weaker summary discarded for the body retry
  assert.deepEqual(ground.rules.map((r: Verdict) => r.status), ["Proved", "Proved", "Proved", "Refuted"]);
  const captured = preview(`module Check
realm shared
pub error E = | Neg
fn f(x: Int) -> Int fails E = if x < 0 { fail E.Neg } else { x }
rule "reject negatives" for x: Int when x > 0 {
  match capture(f(x: x)) { Ok(v) => v == x, Fail(_) => false, }
}
rule "consumer" for n: Int when n > 1 {
  match capture(f(x: n)) { Ok(v) => v == n, Fail(_) => false, }
}
`, 0);
  assert.deepEqual(captured.rules[1].premises, ["Check.rule: reject negatives"]);
  const generated = preview(header + `
import Core.Array
check rule "arrays" for xs: Array(Int) { Array.len(xs) >= 0 }
check rule "text" for s: Text { s == s }
check rule "decimal" for d: Decimal53(2) { d == d }
`, 0);
  assert.deepEqual(generated.rules.map((r: Verdict) => r.status), ["Tested", "Tested", "Tested"]);

  // A fold invariant is a proof step. Checking it per element would make this loop quadratic, so
  // only `--runtime-check-specs` does. The entry precondition stays in both builds.
  const loop = packageDir("loop");
  writeFileSync(join(loop, "src/Loop.tt"), `module Loop
realm shared
import Core.Array
pub export fn total(xs: Array(Bool)) -> Int requires Array.len(xs) <= 500
= {
  let n = Array.fold(xs, init: 0, invariant (i, acc) => acc == i, step: fn(acc, _) => acc + 1)
  n
}
summary rule "total" for total { result == Array.len(xs) }
`);
  assert.equal(JSON.parse(run(0, "verify", "--json", loop)).rules[0].status, "Proved");
  for (const [flags, checks] of [[[], false], [["--runtime-check-specs"], true]] as const) {
    run(0, "build", "--js", ...flags, "--out", join(loop, "out"), loop);
    const emitted = read(join(loop, "out/_internal/Loop.mjs"));
    assert.equal(emitted.includes("Array.fold invariant violated"), checks);
    assert.match(emitted, /requires violated in total/);
  }
}
