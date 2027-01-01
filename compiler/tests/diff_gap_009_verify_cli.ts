/** Check rule and safety decisions through the public CLI. */

import { check, mkTmp, parseBin, writeProjFile } from "./helpers/harness.ts";
import { spawnSync } from "node:child_process";

function runCmd(cmd: string, args: string[], cwd?: string) {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    cwd,
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    status: r.status,
    signal: r.signal,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

const bin = parseBin();

const project = mkTmp("taut-mixed-rules-");
const manifest = '[package]\nname = "mixed"\n';
const identity = "module Math\nrealm shared\npub fn identity(n: Int) -> Int = n\n";
const service = "module Service\nrealm server\npub fn divide(n: Int) -> Int = 42 / n\n";
writeProjFile(project, "taut.toml", manifest);
writeProjFile(project, "src/Service.tt", service);
writeProjFile(project, "src/Math.tt", identity + 'rule "identity" for n: Int { identity(n: n) == n }\n');
const lock = () => check(runCmd(bin, ["lock", "--contracts", project]).status === 0, "valid policy");
const verify = (...args: string[]) => runCmd(bin, ["verify", ...args, project]);
lock();
const initial = verify("--ci", "--json");
const report = JSON.parse(initial.stdout);
check(initial.status === 0 && report.rules[0]?.status === "Proved", "mixed project proves the identity");
check(report.safety.some((v: {function:string;status:string}) =>
  v.function === "Service.divide" && v.status === "RuntimeGuarded"), "division retains its runtime guard");
check(report.report.modules.every((m: object) => !("level" in m)), "no module levels");
check(verify().status === 0 && JSON.parse(verify("--json").stdout).cache_hits > 0, "reuse local evidence");

writeProjFile(project, "taut.toml", manifest + '[verification]\nrequire_safe = ["Service.divide"]\n');
const drift = verify("--ci", "--json");
check(drift.status === 1 && JSON.parse(drift.stdout).error.includes("policy drift"), "safety policy change requires review");
lock();
const required = verify("--ci");
check(required.status === 1 && required.stdout.includes("Service.divide") && required.stdout.includes("DivByZero"),
  "the replay explains why required safety failed");
writeProjFile(project, "src/Service.tt", service.replace("42 / n", "if n == 0 { 0 } else { 42 / n }"));
check(verify().status === 0, "valid guard restores safety");
writeProjFile(project, "src/Math.tt", identity.replace("= n", "= 0") + 'rule "identity" for n: Int { identity(n: n) == n }\n');
const stale = verify();
check(stale.status === 1 && stale.stdout.includes("Refuted") && stale.stdout.includes("replay"), "body edit invalidates local proof");
writeProjFile(project, "src/Math.tt", identity);
check(verify().status === 0, "modules without rules still typecheck");
writeProjFile(project, "src/Math.tt", identity.replace("= n", "= true"));
check(verify().status === 1, "ill-typed code without rules is rejected");

for (const [name, source, status] of [
  ["recursive", "pub fn loop(n: Int) -> Int = loop(n: n)", "Unknown"],
  ["assumed", 'pub fn f(x: Int) -> Int = { let _ = assume("tcb-demo") true\n x }', "ProvedModulo"],
  ["vacuous", 'rule "empty" for n: Int when n < 0 && n >= 0 { n == n }', "Vacuous"],
]) {
  writeProjFile(project, "src/Math.tt", `module Math\nrealm shared\n${source}\n`);
  const result = verify();
  check(result.status === 1 && result.stdout.includes(status), `${name} expected ${status}: ${result.stdout} ${result.stderr}`);
}

