/**
 * Taut Phase 0B — Deterministic Z3 CLI Session Runner.
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §4.3.
 *
 * Uses a single persistent `z3 -in -smt2` child process per verification batch with an explicit
 * fresh `(reset)` + `(set-option :random-seed 0)` + deterministic `(set-option :rlimit <N>)`
 * before EVERY single VC query:
 * - Zero cross-VC state leakage (100% isolated per VC via `(reset)`).
 * - Zero per-VC OS fork/exec overhead (10x faster than spawning Z3 per VC).
 * - Lazy `(get-model)` ONLY when a query returns `sat` and `wantModel` is requested.
 * - Compatible with both Bun (JSC) and Node (V8) via `node:child_process`.
 */

import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";

export type Z3SatStatus = "unsat" | "sat" | "unknown" | "error";

export interface Z3Query {
  readonly id: string;
  readonly smtBody: string;
  readonly wantModel?: boolean | undefined;
  readonly rlimit?: number | undefined;
}

export interface Z3QueryResult {
  readonly id: string;
  readonly status: Z3SatStatus;
  readonly durationMs: number;
  readonly model: ReadonlyMap<string, string> | null;
  readonly rawModel: string | null;
  readonly errorMessage: string | null;
}

export interface Z3SessionOptions {
  readonly z3Path?: string | undefined;
  readonly defaultRlimit?: number | undefined;
  readonly randomSeed?: number | undefined;
}

const EOC_MARKER = "__TAUT_EOC__";
const EOM_MARKER = "__TAUT_EOM__";

let cachedZ3Binary: string | null = null;

/** Locates the `z3` CLI binary deterministically. */
export function findZ3Binary(override?: string | undefined): string {
  if (override !== undefined && override.length > 0) return override;
  if (process.env["Z3_PATH"]) return process.env["Z3_PATH"];
  if (cachedZ3Binary !== null) return cachedZ3Binary;

  const candidates = ["/opt/homebrew/bin/z3", "/usr/local/bin/z3", "/usr/bin/z3"];
  for (const c of candidates) {
    if (existsSync(c)) {
      cachedZ3Binary = c;
      return c;
    }
  }
  // Fall back to PATH lookup
  cachedZ3Binary = "z3";
  return "z3";
}

/** Returns the installed Z3 version string (e.g. "Z3 version 5.5.0 - 64 bit"). */
export function getZ3Version(z3Path?: string | undefined): string {
  const bin = findZ3Binary(z3Path);
  return execFileSync(bin, ["--version"], { encoding: "utf8" }).trim();
}

/**
 * Parses top-level `(define-fun <name> () <sort> <body>)` assignments from Z3 `(get-model)` output.
 */
export function parseZ3Model(rawModel: string): Map<string, string> {
  const result = new Map<string, string>();
  const len = rawModel.length;
  let pos = 0;

  while (pos < len) {
    const idx = rawModel.indexOf("(define-fun ", pos);
    if (idx === -1) break;

    // Extract balanced S-expression for this define-fun
    let depth = 0;
    let inStr = false;
    let end = idx;
    for (; end < len; end++) {
      const ch = rawModel.charCodeAt(end);
      if (ch === 34 /* '"' */) {
        inStr = !inStr;
      } else if (!inStr) {
        if (ch === 40 /* '(' */) depth++;
        else if (ch === 41 /* ')' */) {
          depth--;
          if (depth === 0) {
            end++;
            break;
          }
        }
      }
    }

    const form = rawModel.slice(idx, end);
    pos = end;

    // Match nullary constant definitions: `(define-fun <name> () <sort> <body>)`
    const m = /^\(define-fun\s+([^\s()]+)\s+\(\)\s+/.exec(form);
    if (m === null) continue;
    const name = m[1]!;
    let cursor = m[0].length;

    // Skip sort (either atom or balanced S-expr like `(Array Int Int)`)
    while (cursor < form.length && /\s/.test(form[cursor]!)) cursor++;
    if (form[cursor] === "(") {
      let sDepth = 0;
      while (cursor < form.length) {
        if (form[cursor] === "(") sDepth++;
        else if (form[cursor] === ")") {
          sDepth--;
          if (sDepth === 0) {
            cursor++;
            break;
          }
        }
        cursor++;
      }
    } else {
      while (cursor < form.length && !/\s/.test(form[cursor]!)) cursor++;
    }

    // Remaining content before final `)` is the value expression
    const body = form.slice(cursor, form.length - 1).trim().replace(/\s+/g, " ");
    result.set(name, body);
  }

  return result;
}

interface PendingWait {
  readonly marker: string;
  readonly lines: string[];
  readonly resolve: (lines: string[]) => void;
  readonly reject: (err: Error) => void;
}

/**
 * Persistent Z3 SMT-LIB2 session executing each query after a fresh `(reset)`.
 */
export class Z3Session {
  private readonly proc: ChildProcessWithoutNullStreams;
  private readonly defaultRlimit: number;
  private readonly randomSeed: number;
  private stdoutBuf = "";
  private stderrBuf = "";
  private pending: PendingWait | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(options: Z3SessionOptions = {}) {
    const bin = findZ3Binary(options.z3Path);
    this.defaultRlimit = options.defaultRlimit ?? 1_000_000;
    this.randomSeed = options.randomSeed ?? 0;

    this.proc = spawn(bin, ["-in", "-smt2"], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    this.proc.stdout.setEncoding("utf8");
    this.proc.stderr.setEncoding("utf8");

    this.proc.stdout.on("data", (chunk: string) => {
      this.stdoutBuf += chunk;
      this.drainLines();
    });

    this.proc.stderr.on("data", (chunk: string) => {
      this.stderrBuf += chunk;
    });

    this.proc.on("error", (err: Error) => {
      this.closed = true;
      if (this.pending !== null) {
        const p = this.pending;
        this.pending = null;
        p.reject(err);
      }
    });

    this.proc.on("exit", (code: number | null) => {
      this.closed = true;
      if (this.pending !== null) {
        const p = this.pending;
        this.pending = null;
        p.reject(
          new Error(
            `Z3 exited unexpectedly with code ${code ?? "null"}${this.stderrBuf ? `: ${this.stderrBuf.trim()}` : ""}`,
          ),
        );
      }
    });
  }

  private drainLines(): void {
    let pos = 0;
    const buf = this.stdoutBuf;
    while (this.pending !== null) {
      const nl = buf.indexOf("\n", pos);
      if (nl === -1) break;
      const end = nl > pos && buf.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
      const line = buf.slice(pos, end);
      pos = nl + 1;
      if (line === this.pending.marker || line === `"${this.pending.marker}"`) {
        const p = this.pending;
        this.pending = null;
        p.resolve(p.lines);
      } else {
        this.pending.lines.push(line);
      }
    }
    if (pos > 0) {
      this.stdoutBuf = buf.slice(pos);
    }
  }

  private sendAndReadUntil(payload: string, marker: string): Promise<string[]> {
    if (this.closed) {
      return Promise.reject(new Error("Z3Session is closed"));
    }
    return new Promise<string[]>((resolve, reject) => {
      this.pending = { marker, lines: [], resolve, reject };
      this.proc.stdin.write(payload);
      // In case output already buffered
      this.drainLines();
    });
  }

  /** Runs a single isolated VC query preceded by a fresh `(reset)` (serialized safely). */
  check(query: Z3Query): Promise<Z3QueryResult> {
    const run = this.queue.then(() => this.checkSerialized(query));
    this.queue = run.catch(() => {});
    return run;
  }

  private async checkSerialized(query: Z3Query): Promise<Z3QueryResult> {
    const t0 = performance.now();
    this.stderrBuf = "";
    const rlimit = query.rlimit ?? this.defaultRlimit;
    const header = [
      "(reset)",
      "(set-option :produce-models true)",
      `(set-option :random-seed ${this.randomSeed})`,
      `(set-option :rlimit ${rlimit})`,
    ].join("\n");

    const script = `${header}\n${query.smtBody}\n(check-sat)\n(echo "${EOC_MARKER}")\n`;
    const outLines = await this.sendAndReadUntil(script, EOC_MARKER);

    let status: Z3SatStatus = "error";
    const errors: string[] = [];

    for (let i = 0; i < outLines.length; i++) {
      const trimmed = outLines[i]!.trim();
      if (trimmed === "unsat" || trimmed === "sat" || trimmed === "unknown") {
        status = trimmed;
      } else if (trimmed.length > 0) {
        errors.push(trimmed);
      }
    }

    const stderrTrimmed = this.stderrBuf.trim();
    if (stderrTrimmed.length > 0) {
      errors.push(stderrTrimmed);
    }

    // B1: NEVER let a trailing `sat`/`unsat`/`unknown` overwrite a Z3 `(error ...)` or stderr failure!
    if (errors.length > 0) {
      status = "error";
    }

    let rawModel: string | null = null;
    let model: ReadonlyMap<string, string> | null = null;

    if (status === "sat" && query.wantModel) {
      this.stderrBuf = "";
      const modelLines = await this.sendAndReadUntil(
        `(get-model)\n(echo "${EOM_MARKER}")\n`,
        EOM_MARKER,
      );
      const modelStderr = this.stderrBuf.trim();
      const modelErrors: string[] = [];
      for (let i = 0; i < modelLines.length; i++) {
        const trimmed = modelLines[i]!.trim();
        if (trimmed.startsWith("(error")) {
          modelErrors.push(trimmed);
        }
      }
      if (modelStderr.length > 0) {
        modelErrors.push(modelStderr);
      }
      if (modelErrors.length > 0) {
        // M1: Validate `(get-model)` response — never swallow model errors!
        status = "error";
        errors.push(...modelErrors);
        rawModel = null;
        model = null;
      } else {
        rawModel = modelLines.join("\n").trim();
        model = parseZ3Model(rawModel);
      }
    }

    const durationMs = performance.now() - t0;
    return {
      id: query.id,
      status,
      durationMs,
      model,
      rawModel,
      errorMessage: errors.length > 0 ? errors.join("\n") : null,
    };
  }

  /** Gracefully closes the Z3 process. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      this.proc.stdin.write("(exit)\n");
      this.proc.stdin.end();
    } catch {
      // Ignore broken pipe on close
    }
    await new Promise<void>((resolve) => {
      if (this.proc.exitCode !== null || this.proc.killed) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        try {
          this.proc.kill("SIGKILL");
        } catch {
          // ignore
        }
        resolve();
      }, 500);
      this.proc.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

/** Runs a batch of isolated VCs in one persistent Z3 process (fresh `(reset)` per VC). */
export async function runZ3Batch(
  queries: readonly Z3Query[],
  options: Z3SessionOptions = {},
): Promise<Z3QueryResult[]> {
  const session = new Z3Session(options);
  try {
    const results: Z3QueryResult[] = [];
    for (let i = 0; i < queries.length; i++) {
      results.push(await session.check(queries[i]!));
    }
    return results;
  } finally {
    await session.close();
  }
}
