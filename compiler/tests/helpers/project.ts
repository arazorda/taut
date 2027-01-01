/** Small Taut projects for suites that run compiled code or compare compile errors. */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { equal } from "./equal.ts";
import { assert, mkTmp, parseBin, run, STD_DIR, writeFiles, writeProjFile, type RunResult } from "./harness.ts";

const bin = parseBin();

export const tautc = (...args: string[]): RunResult => run(bin, ["--std-dir", STD_DIR, ...args]);

/** Writes a project. Every module is stored under the name it declares. */
export function project(modules: readonly string[], files: Record<string, string> = {}): string {
  const root = mkTmp();
  writeFiles(root, files);
  for (const source of modules) {
    const name = /^module (\S+)/m.exec(source)?.[1];
    assert(name, "a module must declare its name");
    writeProjFile(root, `src/${name.replaceAll(".", "/")}.tt`, source);
  }
  return root;
}

/** Builds a project and returns the folder with its JavaScript. */
export function build(root: string): string {
  const out = join(root, "out");
  const { status, stdout, stderr } = tautc("build", "--js", "--no-cache", root, "--out", out);
  assert(status === 0, `build failed: ${stdout}${stderr}`);
  return out;
}

export const load = (dir: string, file: string) => import(pathToFileURL(join(dir, file)).href);

/** Checks many modules in one run. Each is `header` plus one body and must fail with exactly the given diagnostic code. */
export function refuses(header: string, cases: ReadonlyArray<readonly [code: string, body: string]>): void {
  const root = project(cases.map(([, body], i) => `module Refused.C${i}\n${header}\n${body}\n`));
  const report = JSON.parse(tautc("check", "--json", root).stdout) as { diagnostics: Array<{ code: string; file: string }> };
  for (const [i, [code, body]] of cases.entries()) {
    const codes = report.diagnostics.filter(({ file }) => file.endsWith(`/C${i}.tt`)).map((diagnostic) => diagnostic.code);
    equal([...new Set(codes)], [code], body.trim());
  }
}
