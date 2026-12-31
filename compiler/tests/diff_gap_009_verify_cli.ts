/** Check rule and safety decisions through the public CLI. */
import { countTestZ3 as countZ3Processes } from "./helpers/process_leaks.ts";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i]?.startsWith("--") && !bin) {
      bin = resolve(args[i]);
    }
  }
  if (!bin) {
    const candidate = resolve(__dirname, "../tautc");
    if (existsSync(candidate)) bin = candidate;
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (binary not found)");
  }
  return bin;
}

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

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

async function main(): Promise<void> {
  const bin = parseBin();
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  const engine = isBun ? "bun" : "node";
  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  let passed = 0;
  let failed = 0;
  const check = (cond: unknown, label: string): void => {
    if (cond) {
      passed++;
    } else {
      failed++;
      console.error(`FAIL [${engine}]: ${label}`);
    }
  };

  const z3Before = countZ3Processes();

  try {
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
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  const z3After = countZ3Processes();
  const zombieZ3 = Math.max(0, z3After - z3Before);
  check(zombieZ3 === 0, `zombieZ3 must be 0 (before=${z3Before}, after=${z3After})`);

  console.log(`[diff_gap_009_verify_cli] ${engine}: ${passed} passed, ${failed} failed (zombieZ3=${zombieZ3})`);
  if (failed > 0) process.exit(1);
}

main();
