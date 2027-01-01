/** A type of a module hides an imported module with the same last name, in the checker and in every backend. */
import { check, mkTmp, parseBin, run, writeFiles } from "./helpers/harness.ts";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const bin = parseBin();
const dir = mkTmp("taut_names_");
writeFiles(dir, {
  "taut.toml": '[package]\nname = "names"\nversion = "0.1.0"\n',
  "src/Lib/Shape.tt": "module Lib.Shape\nrealm shared\n\npub type Other =\n  | Box(Text)\n\npub fn one() -> Int = 1\n",
  "src/A.tt": `module A
realm shared

import Lib.Shape

pub type Shape =
  | Dot
  | Box(Int)
  | Rect { w: Int, h: Int }

pub fn shape(n: Int) -> Shape = if n > 2 { Shape.Rect { w: n, h: 1 } } else if n > 0 { Shape.Box(n) } else { Shape.Dot }

pub export fn area(n: Int) -> Int = match shape(n: n) {
  Shape.Dot => Lib.Shape.one() + Shape.one(),
  Shape.Box(k) => k * 100,
  Shape.Rect { w, h } => w * h * 1000,
}
`,
});

const out = join(dir, "dist");
const js = run(bin, ["build", "--js", "--no-cache", "--out", out, dir]);
check(js.status === 0, `build --js: ${js.stdout}${js.stderr}`);
const native = run(bin, ["build", "--native", "--no-cache", "--out", join(dir, "native"), dir]);
check(native.status === 0, `build --native: ${native.stdout}${native.stderr}`);
const { area } = (await import(pathToFileURL(join(out, "A.mjs")).href)) as { area(n: number): { ok: boolean; value: number } };

for (const [n, want] of [[0, 2], [2, 200], [3, 3000]] as const) {
  const fromJs = area(n);
  check(fromJs.ok && fromJs.value === want, `js area(${n}) = ${JSON.stringify(fromJs)}`);
  const fromC = JSON.parse(run(join(dir, "native/taut_app"), ["A.area", `[${n}]`]).stdout) as { value: number };
  check(fromC.value === want, `native area(${n}) = ${JSON.stringify(fromC)}`);
  const replay = JSON.parse(run(bin, ["run", dir, "--fn", "A.area", "--args", `[{"k":"Int","v":"${n}"}]`]).stdout) as { value: { v: string } };
  check(Number(replay.value.v) === want, `interpreter area(${n}) = ${JSON.stringify(replay)}`);
}
