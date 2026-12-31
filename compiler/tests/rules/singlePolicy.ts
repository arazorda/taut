import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { read, type Suite } from "./harness.ts";

export async function singlePolicy({ run, packageDir }: Suite) {
  const dir = packageDir("single");
  const manifest = join(dir, "taut.toml");
  const file = join(dir, "src/M.tt");
  const source = 'module M\nrealm shared\nfn echo(n: Int) -> Int = n\nrule "wrong" for n: Int { echo(n: n) != n }\n';
  writeFileSync(file, source);
  const failure = JSON.parse(run(1, "verify", "--json", dir));
  assert.equal(failure.rules[0].status, "Refuted");
  assert.ok(!("shadow" in failure || "legacy" in failure));
  for (const level of ["L0", "L1", "L2", "L3"]) {
    writeFileSync(file, source.replace("realm", `level ${level}\nrealm`));
    run(1, "check", dir);
    run(1, "build", "--js", "--out", join(dir, "dist"), dir);
  }
  writeFileSync(file, source);
  writeFileSync(manifest, read(manifest) + 'verification = "rules-v1-shadow"\n');
  run(1, "check", dir);
}
