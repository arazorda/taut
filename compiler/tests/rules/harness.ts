import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const fixtures = dirname(fileURLToPath(import.meta.url));
export const here = dirname(fixtures);
const binArg = process.argv.indexOf("--bin");
export const bin = binArg < 0 ? "tautc" : resolve(process.argv[binArg + 1]);
export const read = (path: string) => readFileSync(path, "utf8");
export const policy = read(join(fixtures, "pilot/taut.toml"));
export const byLabel = (result: any, label: string) => {
  const row = result.rules.find((r: any) => r.label === label);
  assert.ok(row, `Missing verdict for ${label}`);
  return row;
};

export type Verdict = { fnName: string; status: string };
export const statuses = (fs: readonly Verdict[]) => Object.fromEntries(fs.map(f => [f.fnName, f.status]));

export function lspBatch(cwd: string, requests: object[]) {
  const frames = requests.map(msg => {
    const text = JSON.stringify({ jsonrpc: "2.0", ...msg });
    return "Content-Length: " + Buffer.byteLength(text) + "\r\n\r\n" + text;
  });
  const editorRun = spawnSync(bin, ["lsp", "--std-dir", resolve(here, "../../std")], { cwd, input: frames.join(""), encoding: "utf8" });
  assert.equal(editorRun.status, 0, editorRun.stderr);
  return editorRun.stdout.split(/Content-Length: \d+\r\n\r\n/).filter(Boolean).map(body => JSON.parse(body));
}

// Isolate the actual checkout policy and run profile for destructive edits.
// Keep the model and its budgets in one place, in the application.
export function checkoutRecovery(dir: string) {
  const checkout = resolve(here, "../../examples/checkout");
  mkdirSync(join(dir, "src/Checkout"), { recursive: true });
  for (const file of ["Attempt.tt", "Recovery.tt"]) {
    const rel = join("src/Checkout", file);
    copyFileSync(join(checkout, rel), join(dir, rel));
  }
  copyFileSync(join(checkout, "taut.toml"), join(dir, "taut.toml"));
}

// Fail at fixture setup if an edit stops applying after a source change.
export function edit(source: string, ...changes: [string | RegExp, string][]) {
  for (const [pattern, replacement] of changes) {
    const matches = typeof pattern === "string"
      ? source.split(pattern).length - 1
      : [...source.matchAll(pattern.global ? pattern : new RegExp(pattern, pattern.flags + "g"))].length;
    assert.equal(matches, 1, `Expected one fixture match for ${pattern}`);
    const next = source.replace(pattern, replacement);
    assert.notEqual(next, source, `Fixture edit had no effect: ${pattern}`);
    source = next;
  }
  return source;
}

// Give each suite its own cwd, policy files, build outputs, and evidence cache.
function context(tmp: string) {
  function run(status: number, ...args: string[]) {
    const r = spawnSync(bin, [...args, "--std-dir", resolve(here, "../../std")], { encoding: "utf8", cwd: tmp });
    if (r.error) throw r.error;
    assert.equal(r.status, status, [args.join(" "), r.stdout, r.stderr].join("\n"));
    return r.stdout;
  }
  function packageDir(name: string, dependency = "") {
    const dir = join(tmp, name);
    mkdirSync(join(dir, "src"), { recursive: true });
    const deps = dependency ? `[dependencies]\n${dependency} = { path = "../${dependency}" }\n` : "";
    writeFileSync(join(dir, "taut.toml"), `[package]\nname = "${name}"\nversion = "0.1.0"\n${deps}`);
    return dir;
  }
  return { tmp, run, packageDir };
}
export type Suite = ReturnType<typeof context>;

export async function runSuite<T>(suite: (ctx: Suite) => Promise<T>) {
  const tmp = mkdtempSync(join(tmpdir(), `taut-${suite.name}-`));
  try {
    return await suite(context(tmp));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
