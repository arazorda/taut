import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const TESTS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const COMPILER_DIR = dirname(TESTS_DIR);
export const REPO_ROOT = dirname(COMPILER_DIR);
export const STD_DIR = join(REPO_ROOT, "std");
export const RT_DIR = join(STD_DIR, "runtime");
export const TSC = join(REPO_ROOT, "node_modules/.bin/tsc");
export const ENGINE = "Bun" in globalThis ? "bun" : "node";

export function flag(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i < 0 ? undefined : process.argv[i + 1];
}

/** The compiler under test: `--bin <path>`, or the development build. */
export function parseBin(): string {
  const bin = resolve(flag("--bin") ?? join(COMPILER_DIR, "dist/tautc"));
  if (!existsSync(bin)) throw new Error(`Missing compiler binary ${bin}; pass --bin <path-to-tautc>`);
  return bin;
}

export interface RunOptions { cwd?: string; env?: NodeJS.ProcessEnv; input?: string; timeout?: number }
export interface RunResult { status: number | null; stdout: string; stderr: string }

export function run(cmd: string, args: readonly string[], options: RunOptions = {}): RunResult {
  const r = spawnSync(cmd, args, { cwd: REPO_ROOT, timeout: 120_000, maxBuffer: 64 << 20, ...options, encoding: "utf8" });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Apple's clang has no wasm32 target, so macOS names another one here. */
export const WASM_CLANG = process.env.WASM_CLANG ?? "clang";
/** With UBSan, GCC 15.2 drops stores to fresh objects unless dead store elimination is off. Clang refuses that flag. */
export const SANITIZE = ["-fsanitize=address,undefined", ...(run("cc", ["--version"]).stdout.includes("clang") ? [] : ["-fno-tree-dse"])];

/** False when the machine runs other work (`gate.ts --no-bench`), so that a limit in milliseconds says nothing about Taut. */
export const TIMES_COUNT = process.env.TAUT_NO_BENCH !== "1";

/** Checks that `work(4 * n)` takes about 4 times as long as `work(n)`. Quadratic work takes 16 times as long, on any machine. */
export function checkLinear(name: string, n: number, work: (n: number) => void): void {
  let small = Infinity, large = Infinity;
  const time = (size: number): number => {
    const start = performance.now();
    work(size);
    return performance.now() - start;
  };
  time(4 * n); // Compile first: a slow first run of the small size would hide growth.
  for (let i = 0; i < 5; i++) {
    small = Math.min(small, time(n));
    large = Math.min(large, time(4 * n));
  }
  check(large < 8 * small, `${name} must be linear: ${small.toFixed(2)} ms for ${n}, ${large.toFixed(2)} ms for ${4 * n}`);
}

let passed = 0;
let failed = 0;
let reporting = false;
const temps: string[] = [];

export function check(ok: unknown, message: string): void {
  reporting = true;
  if (ok) passed++;
  else {
    failed++;
    console.error(`FAIL: ${message}`);
  }
}

/** Use when later checks cannot run without this one. */
export function assert(ok: unknown, message: string): asserts ok {
  reporting = true;
  if (!ok) throw new Error(message);
  passed++;
}

/** Runs every case; a case fails by throwing. `--filter <text>` picks cases by id. */
export async function runCases<T extends { id: string }>(cases: readonly T[], run: (c: T) => void | Promise<void>): Promise<void> {
  reporting = true;
  const filter = flag("--filter") ?? "";
  for (const c of cases) {
    if (!c.id.includes(filter)) continue;
    try {
      await run(c);
      passed++;
    } catch (e) {
      check(false, `[${c.id}] ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** A temporary folder that is removed when the suite exits. */
export function mkTmp(prefix = "taut_test_"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

export function writeProjFile(root: string, rel: string, content: string): string {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

export function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) writeProjFile(root, rel, content);
}

process.on("exit", (code) => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
  if (!reporting) return;
  if (failed || !passed) process.exitCode = 1;
  console.log(`${basename(process.argv[1]!)} (${ENGINE}): ${passed} passed, ${failed} failed${code ? `, exit ${code}` : ""}`);
});
