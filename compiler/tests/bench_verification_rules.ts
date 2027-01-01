// One held-out-fault benchmark. Keep the oracle outside application code.
// Run node or bun compiler/tests/bench_verification_rules.ts --bin <tautc>.
import { checkoutRecovery } from "./rules/harness.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const TESTS_DIR = dirname(fileURLToPath(import.meta.url));

const flag = process.argv.indexOf("--bin");
const bin = flag < 0 ? "tautc" : resolve(process.argv[flag + 1]);
const root = mkdtempSync(join(tmpdir(), "taut-bench-"));
const fixture = join(root, "src/Ui/Tabs.tt");
const src = readFileSync(join(TESTS_DIR, "rules/Tabs.tt"), "utf8").replace("pub fn next_tab", "pub export fn next_tab");
const median = (xs: number[]) => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)];
const ms = (n: number) => Math.round(n * 100) / 100;

function invoke(status: number | undefined, ...args: string[]) {
  return invokeAt(root, status, ...args);
}

function invokeAt(dir: string, status: number | undefined, ...args: string[]) {
  const start = performance.now();
  const r = spawnSync(bin, [...args, "--std-dir", resolve(TESTS_DIR, "../../std"), "--json", dir],
    { cwd: dir, encoding: "utf8" });
  const elapsed = performance.now() - start;
  if (status === undefined) assert.ok(r.status === 0 || r.status === 1, r.stderr);
  else assert.equal(r.status, status, [args.join(" "), r.stderr, r.stdout].join("\n"));
  return { elapsed, report: JSON.parse(r.stdout) };
}

async function build(name: string) {
  const dir = join(root, name);
  const { elapsed } = invoke(0, "build", "--js", "--no-cache", "--out", dir);
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(f => f.endsWith(".mjs")).sort();
  const payload = Buffer.concat(files.map(f => readFileSync(join(dir, f))));
  const api = await import(pathToFileURL(join(dir, "Ui.Tabs.mjs")).href);
  return { elapsed, payload, api };
}

type Input = { active: number; count: number };
// Shared valid examples, boundary pairs, end positions and seeded interior
// points. Freeze this generator independently of the mutations below.
function examples() {
  const inputs: Input[] = [];
  for (let n = 0; n <= 52; ++n) {
    for (const delta of [-1, 0, 1]) {
      const count = 2 ** n + delta;
      if (count < 1) continue;
      for (const active of new Set([0, Math.floor(count / 2), count - 1, Math.max(0, count - 2)])) {
        inputs.push({ active, count });
      }
    }
  }
  let seed = 1;
  function draw() {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed;
  }
  while (inputs.length < 2000) {
    const count = 1 + draw() % 100_000;
    inputs.push({ active: draw() % count, count });
  }
  return inputs;
}
const inputs = examples();
function counterexample(api: any) {
  return inputs.find(s => {
    const r = api.next_tab(s);
    return !r.ok || r.value.active !== (s.active + 1) % s.count || r.value.count !== s.count;
  });
}

try {
  mkdirSync(dirname(fixture), { recursive: true });
  writeFileSync(join(root, "taut.toml"), '[package]\nname = "tabs"\nversion = "0.1.0"\n');
  writeFileSync(fixture, src);
  invoke(0, "lock");
  const phases = new Map<string, { elapsed: number; report: any }[]>();
  function measure(phase: string, ...args: string[]) {
    if (!phases.has(phase)) phases.set(phase, []);
    phases.get(phase)!.push(invoke(0, ...args));
  }
  for (let iteration = 0; iteration < 7; ++iteration) {
    rmSync(join(root, ".taut-cache"), { recursive: true, force: true });
    writeFileSync(fixture, src);
    measure("typecheck", "check");
    measure("quick", "test", "--no-cache");
    measure("cold", "verify");
    measure("unchanged", "verify");
    measure("coveredTest", "test");
    const unrelated = src + "\nfn unrelated() -> Bool = true\n";
    writeFileSync(fixture, unrelated);
    measure("unrelated", "verify");
    writeFileSync(fixture, unrelated.replace("s.active + 1 < s.count", "s.active < s.count - 1"));
    measure("changed", "verify");
    measure("ci", "verify", "--ci");
  }
  const latency = Object.fromEntries([...phases].map(([key, data]) => {
    const { cache_hits, cache_misses, rules, report } = data.at(-1)!.report;
    if (key === "coveredTest") assert.ok(rules[0].cached && rules[0].admitted === 0);
    if (key === "quick") assert.equal(rules[0].admitted, inputs.length);
    const vcs = report?.modules.flatMap((m: any) => m.functions.flatMap((f: any) => f.vcs)).length;
    return [key, { medianMs: ms(median(data.map(x => x.elapsed))), hits: cache_hits, misses: cache_misses,
      vcs, admitted: rules?.[0]?.admitted, rejected: rules?.[0]?.rejected }];
  }));
  writeFileSync(fixture, src);
  const peak = spawnSync("/usr/bin/time", [process.platform === "darwin" ? "-l" : "-v", bin, "verify", "--ci",
    "--std-dir", resolve(TESTS_DIR, "../../std"), root], { encoding: "utf8" });
  const rss = process.platform === "darwin" ? Number(peak.stderr?.match(/(\d+)\s+maximum resident set size/)?.[1])
    : Number(peak.stderr?.match(/Maximum resident set size \(kbytes\):\s*(\d+)/)?.[1]) * 1024;
  assert.equal(peak.status, 0, peak.stderr);
  assert.ok(rss > 0, "Peak memory was not recorded");
  const withRule = await build("rule");
  writeFileSync(fixture, src.split('\nrule "')[0]);
  const withoutRule = await build("plain");
  assert.ok(withRule.payload.equals(withoutRule.payload), "Rule changed emitted executable code");
  const timings: number[] = [];
  for (let i = 0; i < 25; ++i) {
    const start = performance.now();
    assert.equal(counterexample(withoutRule.api), undefined);
    timings.push(performance.now() - start);
  }
  const faults: Record<string, unknown> = {};
  for (const [name, condition] of [
    ["wrap", "s.active + 1 == s.count && s.count > 1"],
    ["boundary", "s.active == 511 && s.count == 513"],
    ["interior", "s.active == 733 && s.count == 947"],
  ]) {
    const changed = src.replace("let i = if", "let i = if " + condition + " { s.active } else if");
    writeFileSync(fixture, changed);
    const quick = invoke(undefined, "test", "--no-cache");
    const result = invoke(1, "verify", "--ci");
    const failure = result.report.rules[0];
    assert.equal(failure.status, "Refuted");
    const { api } = await build(name);
    const witness = Object.fromEntries(failure.inputs[0].v.map(([k, v]: [string, any]) => [k, Number(v.v)]));
    const actual = api.next_tab(witness);
    assert.equal(actual.ok, true);
    assert.notEqual(actual.value.active, (witness.active + 1) % witness.count);
    faults[name] = { quick: quick.report.rules[0].status, quickMs: ms(quick.elapsed), properties: !!counterexample(api), proof: failure.status, witness, proofMs: ms(result.elapsed) };
  }
  // Count the work that disappears after closing a real task schedule
  // and a profile with crash recovery. CI must still explore every edge.
  const schedules: Record<string, unknown> = {};
  for (const name of ["dispatch", "async", "receipts", "recovery"]) {
    const dir = join(root, name);
    if (name === "recovery") checkoutRecovery(dir);
    else cpSync(join(TESTS_DIR, "rules", name), dir, { recursive: true });
    invokeAt(dir, 0, "lock");
    const full = invokeAt(dir, 0, "verify");
    const { states, steps, completed } = full.report.rules[0];
    const cached: number[] = [];
    for (let n = 0; n < 7; n++) {
      const r = invokeAt(dir, 0, "test");
      for (const rule of r.report.rules) assert.ok(rule.cached && rule.steps === 0);
      cached.push(r.elapsed);
    }
    const gate = invokeAt(dir, 0, "verify", "--ci");
    for (const rule of gate.report.rules) {
      assert.equal(rule.status, "ModelChecked");
      assert.ok(rule.exhausted && !rule.cached);
      assert.deepEqual([rule.states, rule.steps, rule.completed], [states, steps, completed]);
    }
    schedules[name] = { states, steps, completed, cachedTestMs: ms(median(cached)), verifyMs: ms(full.elapsed), ciMs: ms(gate.elapsed) };
  }
  console.log(JSON.stringify({ schedules, runtime: "bun" in process.versions ? "bun" : "node", latency, ciPeakBytes: rss,
    jsBytes: withRule.payload.length, executableIdentical: true, propertyBuildMs: ms(withoutRule.elapsed),
    propertyCases: inputs.length, propertyLoopMs: ms(median(timings)), faults }, null, 2));
} finally {
  rmSync(root, { recursive: true, force: true });
}
