import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runProgramFn, vInt } from "../../../phase0/0a-kernel/src/interpreter.ts";
import { parseModule } from "../../../phase0/0a-kernel/src/parser.ts";
import { typecheckProgram } from "../../../phase0/0a-kernel/src/typecheck.ts";
import { verifyProgram } from "../../../phase0/0b-verify/src/vcgen.ts";
import { edit, fixtures, read, statuses, type Verdict, type Suite } from "./harness.ts";

function oracleSource(source: string) {
  let program = source.split("summary rule")[0].replace("realm shared", "level L3\nrealm shared");
  for (const [, name, predicate] of source.matchAll(/^summary rule "[^"]+" for (\w+) \{\n([^]*?)\n\}/gm)) {
    const value = predicate.trim();
    const condition = value.startsWith("match outcome") ? value
      : `match outcome { Ok(r) => ${value.replaceAll("result", "r")}, Fail(_) => false, }`;
    program = edit(program, [new RegExp(`(fn ${name}\\([^]*?\\n)=`), `$1  ensures ${condition}\n=`]);
  }
  return program;
}

export async function failureParity({ tmp, run }: Suite) {
  const src = join(tmp, "src");
  mkdirSync(src);
  writeFileSync(join(tmp, "taut.toml"), '[package]\nname = "failure"\nversion = "0.1.0"\n');
  const program = typecheckProgram(["H", "M"].map(name => {
    const file = name + ".tt";
    const source = read(join(fixtures, "failure/src", file));
    writeFileSync(join(src, file), source);
    // The frozen oracle consumes its own contract spelling.
    return parseModule(oracleSource(source));
  }));
  const oracle = await verifyProgram(program);
  const native = JSON.parse(run(1, "verify", "--no-cache", "--json", tmp)).report;
  assert.equal(native.modules.length, oracle.size);
  for (const m of native.modules) {
    assert.deepEqual(statuses(m.functions), statuses(oracle.get(m.module)!.functions));
  }
  assert.deepEqual(statuses(oracle.get("M")!.functions), {
    never_fails: "Refuted", never_fails_plain: "Refuted", recover: "Proved", rethrow: "Refuted",
    always: "Refuted", bounded: "Proved", as_bool: "Refuted", catch_wrong: "Refuted",
  });

  // A solver model for the unconstrained callee need not replay. Exercise a
  // concrete witness independently in the frozen interpreter and generated JS.
  const js = join(tmp, "js");
  run(0, "build", "--js", "--no-cache", "--out", js, tmp);
  const m = await import(pathToFileURL(join(js, "M.mjs")).href);
  for (const name of ["never_fails", "never_fails_plain", "rethrow", "always", "as_bool"]) {
    const result = runProgramFn(program, "M", name, [vInt(-1)], { checkContracts: false });
    assert.ok(!result.ok && result.error.kind === "Variant" && result.error.variant === "Neg", name);
    assert.equal(m[name](-1).error.kind, "H.E.Neg", name);
    const replay = JSON.parse(run(0, "__diff-eval", tmp, "--fn", `M.${name}`, "--args", '[{"k":"Int","v":"-1"}]'));
    assert.equal(replay.kind, "PostconditionViolation", name);
  }
  assert.equal(m.recover(-1).value, -1);
  assert.equal(m.recover(1001).value, -2);
  assert.equal(m.recover(6).value, 3);
  // Exclude the negative controls. The original promises by themselves
  // must be sufficient to stop a verified build.
  const moduleFile = join(src, "M.tt");
  const original = edit(read(moduleFile), [/^pub export fn recover[^]*?(?=^summary rule)/m, ""], [/^summary rule "recover"[^]*/m, ""]);
  writeFileSync(moduleFile, original);
  const blocked = join(tmp, "blocked");
  run(0, "lock", tmp);
  run(1, "build", "--js", "--verified", "--no-cache", "--out", blocked, tmp);
  assert.ok(!existsSync(join(blocked, "M.mjs")));

  // A failed argument exits before the outer function can be called.
  writeFileSync(moduleFile, `module M
realm shared
import H
fn identity(x: Int) -> Int = x
pub fn nested(x: Int) -> Int
  fails H.E
= identity(x: H.half(x: x)?)
summary rule "nested" for nested { match outcome { Ok(_) => true, Fail(_) => false, } }
`);
  const nested = JSON.parse(run(1, "verify", "--no-cache", "--json", tmp));
  const verdict = nested.report.modules.find((mod: { module: string }) => mod.module === "M");
  assert.equal(statuses(verdict.functions).nested, "Refuted");

  // A same-package proof can use the checked body of a helper.
  writeFileSync(join(src, "H.tt"), `module H
realm shared
pub type R = | Good(Int) | Neg | TooBig
pub fn half(x: Int) -> R =
  if x < 0 { R.Neg } else if x > 1_000 { R.TooBig } else { R.Good(x / 2) }
`);
  writeFileSync(moduleFile, `module M
realm shared
import H
fn accepted(x: Int) -> Bool = match H.half(x: x) {
  H.R.Good(h) => h * 2 <= x,
  H.R.Neg => false,
  H.R.TooBig => false,
}
rule "valid range" for x: Int when 0 <= x && x <= 1000 { accepted(x: x) }
rule "one too many" for x: Int when 0 <= x && x <= 1001 { accepted(x: x) }
`);
  const direct = JSON.parse(run(1, "verify", "--no-cache", "--json", tmp));
  assert.deepEqual(direct.rules.map((r: Verdict) => r.status), ["Proved", "Refuted"]);

  return [...oracle.values()].flatMap(m => m.functions).length;
}
