// Regression probes for false proofs, failed solver queries, and live rule coverage.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { bin, byLabel, edit, fixtures, here, read, runSuite } from "./rules/harness.ts";

const std = resolve(here, "../../std");

await runSuite(async function integrity({ packageDir, run, tmp }) {
  const ranges = packageDir("ranges");
  const windowFile = join(ranges, "src/Window.tt");
  writeFileSync(windowFile, `module Window
realm shared
import Core.Array
import Core.Text

pub fn window(xs: Array(Int), lo: Int, hi: Int) -> Array(Int)
  requires 0 <= lo && lo < hi && hi <= Array.len(xs)
= Array.slice(xs, start: lo, end: hi)

summary rule "slice length and first element" for window {
  Array.len(result) == hi - lo && Array.get(result, 0) == Array.get(xs, lo)
}

rule "scalar and UTF-16 lengths" for s: Text {
  Text.scalar_count(s) == Array.len(Text.scalars(s)) &&
    Text.scalar_count("a😀") == 2 && Text.utf16_len("a😀") == 3
}

pub export fn bad(start: Int, end: Int) -> Array(Int)
= Array.slice([10, 20], start: start, end: end)
`);
  const checks = JSON.parse(run(0, "verify", "--no-cache", "--json", ranges));
  assert.equal(byLabel(checks, "slice length and first element").status, "Proved");
  assert.equal(byLabel(checks, "scalar and UTF-16 lengths").status, "Proved");
  const badSlice = checks.safety.find((r: any) => r.function === "Window.bad");
  assert.equal(badSlice.status, "RuntimeGuarded");
  assert.equal(badSlice.method, "replay");
  assert.equal(badSlice.observed, "ArrayBounds");
  const js = join(tmp, "ranges-js");
  run(0, "build", "--js", "--no-cache", "--out", js, ranges);
  const win = await import(pathToFileURL(join(js, "Window.mjs")).href);
  for (const [lo, hi] of [[-1, 0], [2, 1], [0, 3]]) {
    assert.throws(() => win.bad(lo, hi), { kind: "IndexOutOfBounds" });
  }
  assert.deepEqual(win.bad(1, 1).value, []);
  assert.deepEqual(win.bad(1, 2).value, [20]);

  const transforms = packageDir("transforms");
  writeFileSync(join(transforms, "src/Transforms.tt"), `module Transforms
realm shared
import Core.Array
domain Positive = Int in 1..=100
fn tags(xs: Array(Bool), flag: Bool) -> Array(Bool)
= Array.map(xs, fn(x) => x == flag)
rule "capture" for xs: Array(Bool) when Array.len(xs) > 0 {
  tags(xs: xs, flag: true) == tags(xs: xs, flag: false)
}
rule "callback domain" for xs: Array(Int) {
  let narrowed = Array.map(xs, fn(x) => Positive.from_int(x))
  Array.len(narrowed) == Array.len(xs)
}
`);
  const invalid = JSON.parse(run(1, "verify", "--json", "--no-cache", transforms));
  const replayed = JSON.parse(run(1, "test", "--json", "--no-cache", transforms));
  for (const label of ["capture", "callback domain"]) {
    assert.notEqual(byLabel(invalid, label).status, "Proved");
    assert.equal(byLabel(replayed, label).status, "Refuted");
  }

  // Crossing the aggregate quick budget without a proof pass must still
  // exercise the original sample plan, including its last case.
  const heavy = packageDir("heavy");
  writeFileSync(join(heavy, "src/Heavy.tt"), `module Heavy
realm shared
fn descend(n: Int) -> Int
  requires 0 <= n && n <= 200
  decreases n
= if n == 0 { 0 } else { descend(n: n - 1) }
rule "full plan" for x: Int { descend(n: 200) == 0 && x == x }
`);
  const full = JSON.parse(run(0, "test", "--json", "--no-cache", heavy));
  assert.equal(byLabel(full, "full plan").status, "Tested");
  assert.equal(byLabel(full, "full plan").admitted, full.plan.admitted);

  // A guard in a nested block must preserve the successful value.
  // A tuple returned as an opaque value needs the outer outcome sort.
  const nested = packageDir("guarded");
  const unit = join(nested, "src/Tiny.tt");
  const source = `module Tiny
realm shared

pub error E = | Nope
pub opaque type Tag = (Int, Int)

pub fn make(b: Bool, bad: Bool) -> Tag
  fails E
= {
  if bad { fail E.Nope }
  if b {
    if bad { fail E.Nope }
    (1, 2)
  } else { (3, 4) }
}

pub fn guarded(b: Bool, bad: Bool) -> Int
  fails E
= if b {
  if bad { fail E.Nope }
  41
} else { 13 }

summary rule "preserve continuation" for guarded {
  match outcome {
    Ok(v) => !(b && bad) && v == (if b { 41 } else { 13 }),
    Fail(_) => b && bad,
  }
}
`;
  writeFileSync(unit, source);
  const valid = JSON.parse(run(0, "verify", "--no-cache", "--json", nested));
  assert.equal(byLabel(valid, "preserve continuation").status, "Proved");
  assert.equal(valid.safety.find((r: any) => r.function === "Tiny.make").status, "ProvedSafe");
  writeFileSync(unit, edit(source, ["\n  41\n", "\n  42\n"]));
  const changed = JSON.parse(run(1, "verify", "--no-cache", "--json", nested));
  assert.equal(byLabel(changed, "preserve continuation").status, "Refuted");

  const negative = packageDir("negative");
  writeFileSync(join(negative, "src/Negative.tt"), read(join(fixtures, "Negative.tt")));
  const refutations = JSON.parse(run(1, "verify", "--no-cache", "--json", negative));
  for (const label of ["nullary branch", "tuple payload", "record payload", "tuple match"]) {
    const row = byLabel(refutations, label);
    assert.equal(row.status, "Refuted");
    assert.deepEqual(row.inputs, [{ k: "Int", v: "987654321" }]);
  }

  const project = packageDir("integrity");
  const src = join(project, "src/Probe.tt");
  const arms = (reverse: boolean, tip: string, branch: string) => {
    const cases = [`  Map.Tip => ${tip},`, `  Map.Bin { .. } => ${branch},`];
    return (reverse ? cases.reverse() : cases).join("\n");
  };
  for (const reverse of [false, true]) {
    writeFileSync(src, `module Probe
import Core.Map

pub fn bump(_ m: Map.Map(Int, Int), x: Int) -> Int = match m {
${arms(reverse, "x + 1", "0")}
}

pub fn allowed(_ m: Map.Map(Int, Int), x: Int) -> Bool = match m {
${arms(reverse, "x != 987_654_321", "true")}
}

rule "always allowed" for m: Map.Map(Int, Int), x: Int {
  allowed(m, x: x)
}

pub export fn empty_allowed(x: Int) -> Bool = {
  let m: Map.Map(Int, Int) = Map.empty()
  allowed(m, x: x)
}

pub export fn empty_bump(x: Int) -> Int = {
  let m: Map.Map(Int, Int) = Map.empty()
  bump(m, x: x)
}
`);
    run(0, "lock", "--contracts", project);
    const result = JSON.parse(run(1, "verify", "--ci", "--no-cache", "--json", project));
    assert.equal(byLabel(result, "always allowed").status, "Unknown");
    assert.equal(result.safety.find((s: {function: string}) => s.function === "Probe.bump")?.status, "Unknown");
    const compiled = join(tmp, "normal-" + reverse);
    run(0, "build", "--js", "--opt", "--out", compiled, project);
    const mod = await import(pathToFileURL(join(compiled, "Probe.mjs")).href);
    const observed = mod.empty_allowed(987654321);
    assert.equal(observed.ok, true);
    assert.equal(observed.value, false);
    assert.throws(() => mod.empty_bump(Number.MAX_SAFE_INTEGER), /Int add overflow/);
    const target = join(tmp, "blocked");
    run(1, "build", "--js", "--verified", "--opt", "--ci", "--out", target, project);
    assert.ok(!existsSync(target));
  }

  writeFileSync(src, `module Probe
import Std.Pool
import Std.KeyedFeed
import Std.PubSub
let limit = 1000
pub fn exceeds(x: Int) -> Bool = x > limit
rule "literal bound" for n: Int { exceeds(x: n) == (n > 1000) }
`);
  const result = JSON.parse(run(0, "verify", "--no-cache", "--json", project));
  assert.equal(byLabel(result, "literal bound").status, "Proved");

  // Trigger a diagnostic followed by a valid solver answer. Even an
  // optional check on an imported function must invalidate the whole run.
  const bad = join(tmp, "bad-query");
  writeFileSync(bad, `#!/bin/sh
if [ "$1" != "-in" ]; then exec z3 "$@"; fi
if [ -n "$BASELINE" ] && [ ! -e "$BASELINE" ]; then
  touch "$BASELINE"
  exec z3 "$@"
fi
printf '%s\\n' '(error "injected query failure")'
exec z3 "$@"
`, { mode: 0o755 });
  function expectSolverError(args: string[], baseline = "") {
    const failed = spawnSync(bin, ["--std-dir", std, ...args], {
      cwd: tmp, env: { ...process.env, Z3_PATH: bad, BASELINE: baseline }, encoding: "utf8",
    });
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(JSON.parse(failed.stdout).error, /SolverError.*injected query failure/s);
  }
  expectSolverError(["verify", "--no-cache", "--json", project]);

  // An error in a mutant's query used to turn a 0% score into 100%.
  const flip = join(tmp, "Flip.tt");
  writeFileSync(flip, `module Flip
realm shared
pub fn step(x: Int) -> Int
  requires x >= 0 && x < 10
= x + 1
summary rule "weak" for step { result <= 100 }
`);
  const args = ["mutate-spec", "--max-mutants", "3", "--json", flip];
  const score = JSON.parse(run(1, ...args));
  assert.ok(score.survived > 0 && score.killed === 0);
  expectSolverError(args, join(tmp, "baseline-complete"));
});

const mutations = await runSuite(async function mutations({ packageDir, run }) {
  const detected: string[] = [];
  const project = packageDir("mutations");
  const dir = join(project, "src/Probe");
  mkdirSync(dir);
  const ack = "acknowledged operations never replay";
  const settle = "settling removes only that operation";
  const mark = "an uncertain operation keeps its place";
  const storage = "acknowledged entries leave the outbox";
  const kept = "Array.filter(stack.entries, fn(entry) => entry.key.seq > seq)";
  const rest = "Array.filter(stack.entries, fn(entry) => !Std.Ui.OpKey.same_attempt(entry.key, key))";
  const outbox = "Array.filter(state.outbox, fn(entry) => entry.key.seq > seq)";
  const faults: [string, string, string][] = [
    [ack, kept, "[]"],
    [ack, kept, `Array.reverse(${kept})`],
    [ack, `next_key: stack.next_key, entries: ${kept}`, `next_key: Std.Ui.OpKey.initial("x"), entries: ${kept}`],
    [settle, rest, "stack.entries"],
    [settle, rest, `if Array.any(stack.entries, fn(e) => Std.Ui.OpKey.same_attempt(e.key, key)) { Array.reverse(${rest}) } else { stack.entries }`],
    [mark, "op: entry.op, status: OpStatus.Uncertain", "op: entry.op, status: entry.status"],
    [mark, "if Std.Ui.OpKey.same_attempt(entry.key, key) {", "if true {"],
    [storage, outbox, "[]"],
    [storage, outbox, `Array.reverse(${outbox})`],
  ];
  const runtime = process.versions.bun ? "bun" : "node";
  const check = (code: number) => JSON.parse(run(code, "test", "--no-cache", "--runtime", runtime, "--json", project));
  const prove = (code: number) => JSON.parse(run(code, "verify", "--no-cache", "--json", project));
  for (const name of ["Pending", "Storage"]) {
    // Only copy the code exercised by these properties. The caller-supplied
    // replay reducer is outside the standalone probe's pure safety policy.
    const source = edit(read(join(std, "Std/Ui", name + ".tt")), [`module Std.Ui.${name}`, `module Probe.${name}`])
      .replace(/pub fn over\([\s\S]*?\n\n/, "");
    const path = join(dir, name + ".tt");
    writeFileSync(path, source);
    const baseline = check(0);
    const proved = prove(0);
    for (const [label, original, mutant] of faults) {
      if ((label === storage) !== (name === "Storage")) continue;
      assert.equal(byLabel(baseline, label).status, "Tested");
      assert.equal(byLabel(proved, label).status, "Proved");
      writeFileSync(path, edit(source, [original, mutant]));
      assert.equal(byLabel(check(1), label).status, "Refuted", `${label} missed ${mutant}`);
      assert.notEqual(byLabel(prove(1), label).status, "Proved", `${label} proved ${mutant}`);
      detected.push("Std.Ui." + name + "/" + label + "/" + mutant);
    }
    writeFileSync(path, source);
  }
  assert.equal(new Set(detected).size, faults.length);
  return detected;
});
console.log(JSON.stringify({ status: "PASS", runtime: process.versions.bun ? "bun" : "node", mutations }));
