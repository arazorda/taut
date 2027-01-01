/**
 * Release gate. Runs on Bun and starts every suite on both Bun and Node.
 *   bun compiler/tests/gate.ts [suite-regex] [--bin <tautc>] [--no-bench] [--json-out <file>]
 * `--bin` skips the native tests and release builds and tests that compiler.
 * `--no-bench` skips the suites that only compare timings, and the limits in milliseconds of `TIMES_COUNT`, for machines
 * that run other work.
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";
import { check, COMPILER_DIR, flag, mkTmp, REPO_ROOT, RT_DIR, STD_DIR, TESTS_DIR } from "./helpers/harness.ts";
import { countOrphanTestChromium, countTestZ3 } from "./helpers/process_leaks.ts";
import { verificationErrors, type VerifyRun } from "./helpers/verification_coverage.ts";

const BLOOD = process.env.BLOOD_BIN ?? join(homedir(), ".blood/bin/blood");
const MIB = 1 << 20;
const JOBS = 4;
const NO_BENCH = process.argv.includes("--no-bench");
if (NO_BENCH) process.env.TAUT_NO_BENCH = "1"; // The suites inherit it.

interface Output { code: number | null; stdout: string; stderr: string }
const steps: Array<{ name: string; ms: number; problems: string[] }> = [];

function exec(cmd: string, args: string[], cwd = REPO_ROOT): Promise<Output> {
  return new Promise((done, fail) => {
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"], timeout: 600_000 });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", fail);
    child.on("close", (code) => done({ code, stdout, stderr }));
  });
}

/** Runs `body` for every item, a few at a time so that timeouts and other work on the machine are safe. */
async function each<T>(items: readonly T[], body: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: JOBS }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) await body(next);
  }));
}

/** Records one step. An empty list of problems is a pass. */
async function step(name: string, body: () => Promise<string[]>): Promise<void> {
  const start = performance.now();
  const problems = await body().catch((e: unknown) => [String(e)]);
  const ms = Math.round(performance.now() - start);
  steps.push({ name, ms, problems });
  if (!problems.length) console.log(`PASS: ${name} (${ms} ms)`);
  check(!problems.length, `${name} (${ms} ms)\n${problems.join("\n")}`);
}

const command = (cmd: string, args: string[], cwd?: string) => async (): Promise<string[]> => {
  const r = await exec(cmd, args, cwd);
  return r.code === 0 ? [] : [`exit ${r.code}: ${(r.stderr || r.stdout).trim().slice(-2000)}`];
};

async function buildRelease(opt: string, maxBytes: number, out: string): Promise<string[]> {
  const built = await command(BLOOD, ["build", "--release", "--opt", opt, "--lto", "thin", "-o", out, "taut_driver.main"], COMPILER_DIR)();
  if (built.length) return built;
  const bytes = statSync(out).size;
  const mac = process.platform === "darwin";
  const libs = (await exec(mac ? "otool" : "ldd", mac ? ["-L", out] : [out])).stdout.split("\n").slice(mac ? 1 : 0)
    .map((line) => line.trim().split(/\s+/)[0]!).filter(Boolean);
  const system = /^(\/usr\/lib\/libSystem\.B\.dylib|lib(c|m|pthread|dl|rt)\.so[.\d]*|linux-vdso\.so\.\d+|\S*ld-linux[\w.-]*\.so\.\d+)$/;
  return [
    ...(bytes > maxBytes ? [`${bytes} bytes exceeds ${maxBytes}`] : []),
    ...(libs.length && libs.every((lib) => system.test(lib)) ? [] : [`links more than libc: ${libs.join(", ")}`]),
  ];
}

const filter = process.argv[2]?.startsWith("--") ? undefined : process.argv[2];
let bin = flag("--bin");
if (!bin) {
  bin = join(mkTmp(), "tautc");
  await step("typecheck", command("bun", ["run", "typecheck:tooling"]));
  await step("blood check", command(BLOOD, ["check", "--all-errors"], COMPILER_DIR));
  for (const sanitizer of [[], ["--asan"], ["--ubsan"]]) {
    await step(`blood test ${sanitizer}`, command(BLOOD, ["test", ...sanitizer], COMPILER_DIR));
  }
  await step("release build", () => buildRelease("3", 12 * MIB, bin!));
  await step("compact release build", () => buildRelease("z", 8 * MIB, bin + "-z"));
}

if (!filter) {
  await step("standard library manifest", command("bun", [join(STD_DIR, "build_manifest.ts"), "--check"]));
  await step("catalog", command("bun", [join(REPO_ROOT, "docs/build_catalog.ts"), "--check"]));
  await step("DOM runtime size", async () => {
    const bytes = gzipSync(readFileSync(join(RT_DIR, "_taut_dom.mjs")), { level: 9 }).length;
    return bytes <= 4096 ? [] : [`${bytes} gzipped bytes exceeds 4096`];
  });
  for (const root of ["std", "packages", "examples"]) await step(`fmt ${root}`, command(bin, ["fmt", "--check", join(REPO_ROOT, root)]));

  const packages = readdirSync(join(REPO_ROOT, "packages")).map((name) => join(REPO_ROOT, "packages", name));
  await step("packages have no npm dependencies", async () => packages.flatMap((dir) =>
    readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((path) => /(^|\/)(package\.json|node_modules)$/.test(path))));
  await step("rules and proofs", async () => {
    const targets = [
      ...packages.filter((dir) => existsSync(join(dir, "taut.toml"))),
      ...["checkout", "workshop", "workshop/c99", "workshop-otel"].map((name) => join(REPO_ROOT, "examples", name)),
      STD_DIR,
    ];
    const runs: VerifyRun[] = [], errors: string[] = [];
    await each(targets, async (dir) => {
      const r = await exec(bin!, ["--std-dir", STD_DIR, "verify", "--ci", "--no-cache", "--json", dir]);
      const name = relative(REPO_ROOT, dir);
      if (r.code === 0) runs.push({ ...JSON.parse(r.stdout), name });
      else errors.push(`${name}: exit ${r.code} ${(r.stderr || r.stdout).slice(-2000)}`);
    });
    return [...errors, ...verificationErrors(runs)];
  });
}

const examples = ["checkout", "workshop"].flatMap((name) => {
  const dir = join(REPO_ROOT, "examples", name, "test");
  return readdirSync(dir).filter((file) => file.endsWith(".test.ts")).map((file) => join(dir, file));
});
const suites = [...readdirSync(TESTS_DIR).filter((file) => /^(diff|fuzz|bench)_.*\.ts$/.test(file)).map((file) => join(TESTS_DIR, file)), ...examples]
  .filter((path) => !filter || new RegExp(filter).test(path))
  .flatMap((path) => ["bun", "node"].map((engine) => ({ path, engine })));
const runSuite = ({ path, engine }: typeof suites[number]) => step(`${engine} ${relative(REPO_ROOT, path)}`, command(engine, [path, "--bin", bin!]));

const isTimed = (suite: typeof suites[number]): boolean => suite.path.includes("/bench_");
await each(suites.filter((suite) => !isTimed(suite)), runSuite);
if (!NO_BENCH) for (const suite of suites.filter(isTimed)) await runSuite(suite); // Alone on the machine, so that timings are comparable.

await step("no leaked processes", async () => {
  const leaks = { z3: countTestZ3(), chromium: countOrphanTestChromium() };
  return leaks.z3 || leaks.chromium ? [JSON.stringify(leaks)] : [];
});

const out = flag("--json-out");
if (out) writeFileSync(out, JSON.stringify(steps, null, 2));
