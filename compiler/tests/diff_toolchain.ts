/** Programs that `tautc` starts: an old Z3 is refused by name, and native links need no extra flags. */
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { check, mkTmp, parseBin, run, STD_DIR, writeFiles, writeProjFile } from "./helpers/harness.ts";

const bin = parseBin();
const dir = mkTmp("taut_toolchain_");
writeFiles(dir, {
  "app/taut.toml": '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2026"\n',
  "app/src/Main.tt": "module Main\nrealm shared\n\npub export fn rest(a: Float64, b: Float64) -> Float64 = a % b\n",
});
const app = join(dir, "app");
const taut = (args: string[], env: NodeJS.ProcessEnv = {}) => run(bin, ["--std-dir", STD_DIR, ...args], { env: { ...process.env, ...env } });

for (const [version, refused] of [["4.13.3", true], ["4.99.9", true], ["5.0.0", false], ["5.10.1", false], ["10.0", false]] as const) {
  const fake = writeProjFile(dir, `z3-${version}`, `#!/bin/sh\n[ "$1" = --version ] && echo 'Z3 version ${version} - 64 bit'\n`);
  chmodSync(fake, 0o755);
  const doctor = JSON.parse(taut(["doctor", "--json"], { Z3_PATH: fake }).stdout).tools.z3;
  check(doctor.path === fake && doctor.version.includes(version) && Boolean(doctor.error) === refused, `doctor on Z3 ${version}: ${JSON.stringify(doctor)}`);
  if (!refused) continue;
  const verify = taut(["verify", app], { Z3_PATH: fake });
  const text = verify.stdout + verify.stderr;
  check(verify.status === 1 && text.includes(`Z3 ${version} is too old`) && text.includes("5.0.0"), `verify must name the old Z3 ${version}:\n${text}`);
}

const built = taut(["build", "--native", "--out", join(dir, "out"), app]);
check(built.status === 0, `a float remainder must link:\n${built.stderr}`);
const ran = built.status === 0 ? run(join(dir, "out/taut_app"), ["Main.rest", "[7.5, 2]"]) : undefined;
check(ran?.stdout.trim() === '{"ok":true,"value":1.5}', `7.5 % 2 = ${ran?.stdout}${ran?.stderr}`);
