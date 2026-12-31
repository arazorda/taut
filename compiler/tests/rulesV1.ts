import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Records the reviewed contracts of `root`, as an owner does before `verify --ci`. */
export function lockContracts(bin: string, root: string, std: readonly string[] = []): void {
  const run = spawnSync(bin, [...std, "lock", "--contracts", root], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`tautc lock --contracts ${root} failed:\n${run.stdout}${run.stderr}`);
}

/** Create an isolated project and lock it against the same library used for verification. */
export function lockedModule(bin: string, source: string, dir: string, stdDir?: string): string {
  const name = /^\s*(?:--[^\n]*\n\s*)*module\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\b/.exec(source)?.[1];
  if (!name) throw new Error("Source has no module declaration");
  const file = join(dir, "src", `${name.replaceAll(".", "/")}.tt`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(join(dir, "taut.toml"), '[package]\nname = "fixture"\nversion = "0.1.0"\n');
  writeFileSync(file, source);
  lockContracts(bin, dir, stdDir ? ["--std-dir", stdDir] : []);
  return dir;
}

/** Copies a project and locks its rules, ready for `verify --ci`. */
export function lockedCopy(bin: string, project: string, dir: string): string {
  cpSync(project, dir, { recursive: true });
  lockContracts(bin, dir);
  return dir;
}

export interface AuditReview {
  verdict: "PolicyUnchanged" | "ReviewRequired" | "WireIncompatible";
  equivalence: string;
  comparisonMethod: string;
  findings: Array<{ kind: string; module: string; symbol: string; detail: string }>;
  wire_compat: Array<{ kind: string; symbol: string; reason: string }>;
  /** Finding kinds reported for one symbol. */
  kinds(symbol: string): string[];
}

/** Result of an `audit --diff --json` run. */
export function auditReview(stdout: string): AuditReview {
  const run = JSON.parse(stdout.trim());
  return { ...run, kinds: (symbol: string) => (run as AuditReview).findings.filter((f) => f.symbol === symbol).map((f) => f.kind) };
}

export interface ScenarioReport { ok: boolean; total: number; passed: number; failed: number }

/** Counts of the `test` and `simulate` scenarios in a `test --json` run. `ok` covers rules as well. */
export function scenarioReport(stdout: string): ScenarioReport {
  const run = JSON.parse(stdout.trim());
  return { ...run.scenarios, ok: run.ok };
}

/**
 * Copies the standard library and adds `files` to it. Only library modules may use the `Core.*` and
 * `Std.*` names, so fixtures for library-only features live here rather than in a project.
 */
export function stdOverlay(dir: string, std: string, files: Record<string, string>): string[] {
  cpSync(std, dir, { recursive: true });
  for (const [path, source] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), source, "utf8");
  }
  const manifestPath = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const added = Object.entries(files).map(([path, source]) => ({
    path, sha256: createHash("sha256").update(source).digest("hex"), bytes: Buffer.byteLength(source),
  }));
  manifest.files = [...manifest.files.filter((f: { path: string }) => !(f.path in files)), ...added]
    .sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return ["--std-dir", dir, "--allow-unpinned-std"];
}
