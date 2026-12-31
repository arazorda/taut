/**
 * Real Z3 SMT Engine + Level-Free Verification Prototype (Design C)
 * and Property-Based Falsification Engine (Design D).
 *
 * Uses the system's real `z3` binary (`z3 -smt2 -in`) with deterministic
 * `random_seed=0` and bounded `rlimit` per query (fresh `(reset)` per VC).
 *
 * Zero mocked solver results: every `Proved` / `Refuted` / `Equivalent` /
 * `BehaviorChanged` verdict comes directly from executing Z3 5.5.0.
 */

import { spawnSync } from "node:child_process";

export interface Z3Result {
  status: "unsat" | "sat" | "unknown" | "error";
  model: Record<string, string>;
  rawModel: string;
  durationMs: number;
  smtLib: string;
  rlimitExceeded: boolean;
  error?: string;
}

export interface VerifyOptions {
  seed?: number;
  rlimit?: number;
  z3Bin?: string;
}

const DEFAULT_SEED = 0;
const DEFAULT_RLIMIT = 2_000_000;

/**
 * Executes a single SMT-LIB2 script in an isolated Z3 invocation with
 * deterministic seed and rlimit. Extracts concrete variable bindings on SAT.
 */
export function runZ3(
  smtBody: string,
  wantModel: boolean = true,
  opts: VerifyOptions = {},
): Z3Result {
  const seed = opts.seed ?? DEFAULT_SEED;
  const rlimit = opts.rlimit ?? DEFAULT_RLIMIT;
  const z3Bin = opts.z3Bin ?? "z3";

  const script = [
    `(set-option :sat.random_seed ${seed})`,
    `(set-option :smt.random_seed ${seed})`,
    `(set-option :rlimit ${rlimit})`,
    ...(wantModel ? [`(set-option :produce-models true)`] : []),
    smtBody,
    `(check-sat)`,
    ...(wantModel ? [`(get-model)`] : []),
  ].join("\n");

  const t0 = performance.now();
  const proc = spawnSync(z3Bin, ["-smt2", "-in"], {
    input: script,
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const durationMs = Math.round((performance.now() - t0) * 100) / 100;

  if (proc.error) {
    return {
      status: "error",
      model: {},
      rawModel: "",
      durationMs,
      smtLib: script,
      rlimitExceeded: false,
      error: String(proc.error),
    };
  }

  const out = (proc.stdout ?? "").trim();
  const lines = out.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const first = lines[0]?.trim() ?? "";

  if (first === "unsat") {
    return {
      status: "unsat",
      model: {},
      rawModel: "",
      durationMs,
      smtLib: script,
      rlimitExceeded: false,
    };
  }

  if (first === "sat") {
    const rawModel = lines.slice(1).join("\n");
    const model = parseSimpleZ3Model(rawModel);
    return {
      status: "sat",
      model,
      rawModel,
      durationMs,
      smtLib: script,
      rlimitExceeded: false,
    };
  }

  if (first === "unknown") {
    const rlimitExceeded = out.includes("rlimit") || out.includes("resource");
    return {
      status: "unknown",
      model: {},
      rawModel: out,
      durationMs,
      smtLib: script,
      rlimitExceeded,
    };
  }

  return {
    status: "error",
    model: {},
    rawModel: out,
    durationMs,
    smtLib: script,
    rlimitExceeded: false,
    error: `${proc.stderr ?? ""}\n${out}`.trim(),
  };
}

function parseSimpleZ3Model(raw: string): Record<string, string> {
  const model: Record<string, string> = {};
  const re = /\(define-fun\s+([^\s()]+)\s+\(\)\s+([^\s()]+|\([^)]+\))\s+([^)]+(?:\([^)]*\))*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const name = m[1];
    const val = m[3].trim().replace(/\s+/g, " ");
    model[name] = val;
  }
  // Handle negative integers like `(- 5)` cleanly
  const negRe = /\(define-fun\s+([^\s()]+)\s+\(\)\s+Int\s+\(-\s+(\d+)\)\)/g;
  while ((m = negRe.exec(raw)) !== null) {
    model[m[1]] = `-${m[2]}`;
  }
  return model;
}

// ============================================================================
// Reusable Exact Arithmetic SMT Helpers (Matching Taut SPEC §3.2)
// ============================================================================

export const I53_MAX = 9007199254740991n;
export const I53_MIN = -9007199254740991n;

/**
 * Exact integer truncating division matching Taut `Int` `/` semantics
 * (for non-negative `a >= 0, b > 0`, SMT `div` equals truncating division).
 */
export const SMT_NUMERIC_PRELUDE = `
; Exact HalfEven rounding of (num / den) for non-negative num >= 0, den > 0
; Matches SPEC.md §3.2 Decimal.mul(..., round: HalfEven)
(define-fun half_even_div ((num Int) (den Int)) Int
  (let ((q (div num den))
        (r (mod num den)))
    (let ((two_r (* 2 r)))
      (ite (< two_r den) q
        (ite (> two_r den) (+ q 1)
          (ite (= (mod q 2) 0) q (+ q 1)))))))

(define-fun floor_div ((num Int) (den Int)) Int
  (div num den))

(define-fun ceil_div_pos ((num Int) (den Int)) Int
  (ite (= num 0) 0 (div (+ num (- den 1)) den)))

(define-fun in_i53 ((x Int)) Bool
  (and (>= x (- 9007199254740991)) (<= x 9007199254740991)))
`;

/**
 * Checks a single safety or law VC:
 * Given assumptions (types, domain bounds, invariants, requires) and an obligation,
 * asserts `(and assumptions (not obligation))` -> UNSAT means PROVED!
 */
export function checkVc(
  name: string,
  declarations: string[],
  assumptions: string[],
  obligation: string,
  opts: VerifyOptions = {},
): {
  name: string;
  proved: boolean;
  status: Z3Result["status"];
  counterexample: Record<string, string>;
  durationMs: number;
  error?: string;
} {
  const smt = [
    SMT_NUMERIC_PRELUDE,
    ...declarations,
    ...assumptions.map((a) => `(assert ${a})`),
    `(assert (not ${obligation}))`,
  ].join("\n");
  const r = runZ3(smt, true, opts);
  return {
    name,
    proved: r.status === "unsat",
    status: r.status,
    counterexample: r.model,
    durationMs: r.durationMs,
    error: r.error,
  };
}

/**
 * Direct Semantic Equivalence Differ (Design C core innovation):
 * Given two encodings of a pure function (oldExpr, newExpr) over inputs with
 * shared domain/invariant assumptions — with ZERO handwritten `ensures` —
 * asks Z3 whether `exists x. valid(x) /\ oldExpr(x) != newExpr(x)`.
 *
 * UNSAT => PROVED EQUIVALENT across ALL inputs (safe refactor!)
 * SAT   => BEHAVIOR CHANGED with exact concrete counterexample!
 */
export function checkSemanticEquivalence(
  name: string,
  declarations: string[],
  inputValidity: string[],
  oldExpr: string,
  newExpr: string,
  opts: VerifyOptions = {},
): {
  name: string;
  verdict: "EQUIVALENT" | "BEHAVIOR_CHANGED" | "UNKNOWN" | "ERROR";
  counterexample: Record<string, string>;
  durationMs: number;
  error?: string;
} {
  const smt = [
    SMT_NUMERIC_PRELUDE,
    ...declarations,
    ...inputValidity.map((a) => `(assert ${a})`),
    `(declare-const __old_out Int)`,
    `(declare-const __new_out Int)`,
    `(assert (= __old_out ${oldExpr}))`,
    `(assert (= __new_out ${newExpr}))`,
    `(assert (not (= __old_out __new_out)))`,
  ].join("\n");
  const r = runZ3(smt, true, opts);
  const verdict =
    r.status === "unsat"
      ? "EQUIVALENT"
      : r.status === "sat"
        ? "BEHAVIOR_CHANGED"
        : r.status === "unknown"
          ? "UNKNOWN"
          : "ERROR";
  return {
    name,
    verdict,
    counterexample: r.model,
    durationMs: r.durationMs,
    error: r.error,
  };
}

/**
 * General-sort Semantic Equivalence Differ (for ADTs, Bools, Structs, etc.).
 */
export function checkSemanticEquivalenceGeneral(
  name: string,
  declarations: string[],
  inputValidity: string[],
  inequalityAssertion: string,
  opts: VerifyOptions = {},
): {
  name: string;
  verdict: "EQUIVALENT" | "BEHAVIOR_CHANGED" | "UNKNOWN" | "ERROR";
  counterexample: Record<string, string>;
  durationMs: number;
  error?: string;
} {
  const smt = [
    SMT_NUMERIC_PRELUDE,
    ...declarations,
    ...inputValidity.map((a) => `(assert ${a})`),
    `(assert ${inequalityAssertion})`,
  ].join("\n");
  const r = runZ3(smt, true, opts);
  const verdict =
    r.status === "unsat"
      ? "EQUIVALENT"
      : r.status === "sat"
        ? "BEHAVIOR_CHANGED"
        : r.status === "unknown"
          ? "UNKNOWN"
          : "ERROR";
  return {
    name,
    verdict,
    counterexample: r.model,
    durationMs: r.durationMs,
    error: r.error,
  };
}

// ============================================================================
// Deterministic Property-Based Testing Engine (Design D + Design C fallback)
// ============================================================================

export class SeededRng {
  private state: bigint;
  constructor(seed: number = 0x5eed1234) {
    this.state = BigInt(seed >>> 0) || 1n;
  }
  nextU32(): number {
    // xorshift32
    let x = Number(this.state & 0xffffffffn) >>> 0;
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    this.state = BigInt(x >>> 0);
    return x >>> 0;
  }
  intRange(lo: number, hi: number): number {
    if (hi <= lo) return lo;
    const span = hi - lo + 1;
    return lo + (this.nextU32() % span);
  }
  bool(): boolean {
    return (this.nextU32() & 1) === 1;
  }
  pick<T>(xs: readonly T[]): T {
    return xs[this.nextU32() % xs.length];
  }
}

export interface PbtResult<T> {
  name: string;
  passed: boolean;
  trials: number;
  counterexample?: T;
  detail?: string;
  durationMs: number;
}

export function runPropertyTest<T>(
  name: string,
  trials: number,
  boundaryCases: readonly T[],
  gen: (rng: SeededRng) => T,
  prop: (x: T) => boolean | string,
  seed: number = 42,
): PbtResult<T> {
  const t0 = performance.now();
  const rng = new SeededRng(seed);
  let tested = 0;

  for (const bc of boundaryCases) {
    tested++;
    const res = prop(bc);
    if (res !== true) {
      return {
        name,
        passed: false,
        trials: tested,
        counterexample: bc,
        detail: typeof res === "string" ? res : "property falsified on boundary case",
        durationMs: Math.round((performance.now() - t0) * 100) / 100,
      };
    }
  }

  for (let i = 0; i < trials; i++) {
    tested++;
    const sample = gen(rng);
    const res = prop(sample);
    if (res !== true) {
      return {
        name,
        passed: false,
        trials: tested,
        counterexample: sample,
        detail: typeof res === "string" ? res : "property falsified on random trial",
        durationMs: Math.round((performance.now() - t0) * 100) / 100,
      };
    }
  }

  return {
    name,
    passed: true,
    trials: tested,
    durationMs: Math.round((performance.now() - t0) * 100) / 100,
  };
}
