// Experiment 1: Modularity, Relational Summaries, Spurious Refutation, and Recursive Induction.
// Tests whether standalone `rule` + return ranges can replace postcondition summaries without losing
// modular reasoning (deep chains + recursion).
// Runs real `tautc` (memory/time capped) and real `z3` (`rlimit=1000000`, `random-seed=0`).
//
// Usage:
//   TAUTC=/abs/path/to/tautc node exp1_modularity.mjs
//   TAUTC=/abs/path/to/tautc bun exp1_modularity.mjs

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../../../..");
const STD_DIR = resolve(REPO_ROOT, "std");
const TAUTC = process.env.TAUTC;
if (!TAUTC) {
  console.error("Set TAUTC=/abs/path/to/tautc");
  process.exit(2);
}

function runZ3(smt, timeoutMs = 10000) {
  const t0 = performance.now();
  const r = spawnSync("z3", ["-in", "-smt2"], {
    input: smt,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
  const ms = Number((performance.now() - t0).toFixed(2));
  const lines = (r.stdout || "").trim().split(/\r?\n/).filter(Boolean);
  const verdict = lines[0] || (r.signal ? `killed:${r.signal}` : `err:${r.status}`);
  return { verdict, ms, stdout: (r.stdout || "").trim().slice(0, 300), stderr: (r.stderr || "").trim().slice(0, 200) };
}

function runTautcVerify(rootDir, name, files, timeoutMs = 15000) {
  const dir = join(rootDir, name);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "taut.toml"), '[package]\nname = "exp1"\nversion = "0.1.0"\nedition = "2026"\n');
  for (const [rel, content] of Object.entries(files)) {
    const p = join(dir, "src", rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  const t0 = performance.now();
  const r = spawnSync(TAUTC, ["--std-dir", STD_DIR, "verify", "--json", "--no-cache", dir], {
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
  });
  const ms = Number((performance.now() - t0).toFixed(2));
  try {
    const j = JSON.parse(r.stdout);
    const fns = (j.modules || []).flatMap((m) =>
      m.functions.map((f) => ({
        fn: `${m.module}.${f.fnName}`,
        status: f.status,
        failedVcs: f.vcs.filter((v) => !v.passed).map((v) => v.kind),
        gaps: f.modularSpecGaps || [],
      })),
    );
    return { exit: r.status, ms, allProved: j.allProved, fns };
  } catch {
    return { exit: r.status, ms, parseError: (r.stdout + r.stderr).slice(0, 400) };
  }
}

function buildChainSmt(n, mode) {
  // Proves `0 <= x_n <= a` given `0 <= a <= 1000`, where step(x, v) = if x > v { x - v } else { x }.
  // Modes:
  //   "dag_inline_only"        : define-const DAG sharing, NO summary axiom
  //   "range_cut_only"         : Opus constant return-range cut `0 <= uf(x,v) <= 1_000_000`, body hidden
  //   "dag_inline_plus_summary": define-const DAG sharing + relational summary `0 <= x_i <= x_{i-1}` BOTH visible
  //   "relational_summary_cut" : uf_step + relational summary `0 <= r <= x` ONLY, body hidden
  const lines = [
    "(set-option :random-seed 0)",
    "(set-option :rlimit 1000000)",
    "(declare-const x0 Int)",
    "(assert (and (<= 0 x0) (<= x0 1000)))",
  ];
  if (mode === "range_cut_only" || mode === "relational_summary_cut") {
    lines.push("(declare-fun uf_step (Int Int) Int)");
  }
  for (let i = 1; i <= n; i++) {
    const prev = `x${i - 1}`;
    const cur = `x${i}`;
    if (mode === "dag_inline_only") {
      lines.push(`(define-const ${cur} Int (ite (> ${prev} ${i}) (- ${prev} ${i}) ${prev}))`);
    } else if (mode === "dag_inline_plus_summary") {
      lines.push(`(define-const ${cur} Int (ite (> ${prev} ${i}) (- ${prev} ${i}) ${prev}))`);
      lines.push(`(assert (and (<= 0 ${cur}) (<= ${cur} ${prev})))`);
    } else if (mode === "range_cut_only") {
      lines.push(`(define-const ${cur} Int (uf_step ${prev} ${i}))`);
      lines.push(`(assert (=> (and (<= 0 ${prev}) (<= ${prev} 1000000)) (and (<= 0 ${cur}) (<= ${cur} 1000000))))`);
    } else if (mode === "relational_summary_cut") {
      lines.push(`(define-const ${cur} Int (uf_step ${prev} ${i}))`);
      lines.push(`(assert (=> (and (<= 0 ${prev}) (<= ${prev} 1000000)) (and (<= 0 ${cur}) (<= ${cur} ${prev}))))`);
    }
  }
  // Goal: assert negation of (0 <= x_n <= x0), which also implies x_n <= 1000.
  lines.push(`(assert (not (and (<= 0 x${n}) (<= x${n} x0))))`);
  lines.push("(check-sat)");
  return lines.join("\n") + "\n";
}

const work = mkdtempSync(join(tmpdir(), "taut-r2-exp1-"));
try {
  const results = { runtime: typeof Bun !== "undefined" ? `bun ${Bun.version}` : `node ${process.version}`, probe1A: {}, probe1B: {}, probe1C: {} };

  // --- Probe 1A: 21-call chain in Z3 (direct SMT comparison of 4 modularization strategies) ---
  for (const mode of ["dag_inline_only", "range_cut_only", "dag_inline_plus_summary", "relational_summary_cut"]) {
    results.probe1A[`z3_21_${mode}`] = runZ3(buildChainSmt(21, mode));
  }
  // Also test the exact cross-module real tautc verification for chain-21 with relational summary vs constant-range summary
  const chainBody = (modPrefix) => {
    let body = "  let x0 = a\n";
    for (let i = 1; i <= 21; i++) {
      body += `  let x${i} = ${modPrefix}step(x: x${i - 1}, v: ${i})\n`;
    }
    return body + "  x21\n";
  };
  const chainMain = (goalExpr) => `module M
level L3
realm shared
import H

pub fn chain(a: Int) -> Int
  requires 0 <= a && a <= 1_000
  ensures match outcome { Ok(r) => ${goalExpr}, Fail(_) => false }
= {
${chainBody("H.")}}
`;
  results.probe1A.tautc_21_relational_summary = runTautcVerify(work, "c21_rel", {
    "H.tt": `module H
level L3
realm shared
pub fn step(x: Int, v: Int) -> Int
  requires 0 <= x && x <= 1_000_000 && 0 <= v && v <= 1_000
  ensures match outcome { Ok(r) => 0 <= r && r <= x, Fail(_) => false }
= if x > v { x - v } else { x }
`,
    "M.tt": chainMain("0 <= r && r <= a"),
  });
  results.probe1A.tautc_21_constant_range_summary = runTautcVerify(work, "c21_const", {
    "H.tt": `module H
level L3
realm shared
pub fn step(x: Int, v: Int) -> Int
  requires 0 <= x && x <= 1_000_000 && 0 <= v && v <= 1_000
  ensures match outcome { Ok(r) => 0 <= r && r <= 1_000_000, Fail(_) => false }
= if x > v { x - v } else { x }
`,
    "M.tt": chainMain("0 <= r && r <= a"),
  });

  // --- Probe 1B: Spurious Refuted when partial `ensures` hides cross-module body (Opus §5 trap) ---
  results.probe1B.cross_mod_no_ensures = runTautcVerify(work, "p1b_no_ens", {
    "H.tt": `module H
level L3
realm shared
pub fn inc(x: Int) -> Int
  requires 0 <= x && x <= 1_000
= x + 1
`,
    "M.tt": `module M
level L3
realm shared
import H
proof law inc_adds_one(x: Int)
  requires 0 <= x && x <= 1_000
  ensures H.inc(x: x) == x + 1
`,
  });
  results.probe1B.cross_mod_partial_ensures = runTautcVerify(work, "p1b_part_ens", {
    "H.tt": `module H
level L3
realm shared
pub fn inc(x: Int) -> Int
  requires 0 <= x && x <= 1_000
  ensures match outcome { Ok(r) => r >= x, Fail(_) => false }
= x + 1
`,
    "M.tt": `module M
level L3
realm shared
import H
proof law inc_adds_one(x: Int)
  requires 0 <= x && x <= 1_000
  ensures H.inc(x: x) == x + 1
`,
  });

  // --- Probe 1C: Recursive `split_even` / `shares` in REAL tautc: without IH vs with inductive `ensures` vs `-999` mutant ---
  const sharesNoEns = `module SplitNoIH
level L3
realm shared
import Core.Array

fn shares(base: Int, spare: Int, parts: Int, done: Array(Int)) -> Array(Int)
  requires 0 <= base && base <= 100_000_000_000
  requires 0 <= spare && spare < parts
  requires 1 <= parts && parts <= 10_000
  requires Array.len(done) <= parts
  decreases parts - Array.len(done)
= if Array.len(done) == parts {
  done
} else {
  let share = if Array.len(done) < spare { base + 1 } else { base }
  shares(base: base, spare: spare, parts: parts, done: Array.push(done, value: share))
}

pub export fn split_even(total: Int, parts: Int) -> Array(Int)
  requires 0 <= total && total <= 100_000_000_000
  requires 1 <= parts && parts <= 10_000
= {
  let empty: Array(Int) = []
  shares(base: total / parts, spare: total % parts, parts: parts, done: empty)
}

proof law split_len(total: Int, parts: Int)
  requires 0 <= total && total <= 100_000_000_000
  requires 1 <= parts && parts <= 10_000
  ensures Array.len(split_even(total: total, parts: parts)) == parts
`;
  results.probe1C.recursive_external_law_no_ih = runTautcVerify(work, "p1c_no_ih", { "SplitNoIH.tt": sharesNoEns });

  const makeSharesWithIH = (modName, pushExpr) => `module ${modName}
level L3
realm shared
import Core.Array

fn shares(base: Int, spare: Int, parts: Int, done: Array(Int)) -> Array(Int)
  requires 0 <= base && base <= 100_000_000_000
  requires 0 <= spare && spare < parts
  requires 1 <= parts && parts <= 10_000
  requires Array.len(done) <= parts
  decreases parts - Array.len(done)
  ensures match outcome {
    Ok(out) => Array.len(out) == parts
      && Array.sum_by(out, fn(x) => x) == Array.sum_by(done, fn(x) => x)
         + (parts - Array.len(done)) * base
         + (if Array.len(done) < spare { spare - Array.len(done) } else { 0 }),
    Fail(_) => false,
  }
= if Array.len(done) == parts {
  done
} else {
  let share = if Array.len(done) < spare { base + 1 } else { base }
  shares(base: base, spare: spare, parts: parts, done: Array.push(done, value: ${pushExpr}))
}

pub export fn split_even(total: Int, parts: Int) -> Array(Int)
  requires 0 <= total && total <= 100_000_000_000
  requires 1 <= parts && parts <= 10_000
= {
  let empty: Array(Int) = []
  shares(base: total / parts, spare: total % parts, parts: parts, done: empty)
}

proof law split_conserves_and_len(total: Int, parts: Int)
  requires 0 <= total && total <= 100_000_000_000
  requires 1 <= parts && parts <= 10_000
  ensures {
    let out = split_even(total: total, parts: parts)
    Array.len(out) == parts && Array.sum_by(out, fn(x) => x) == total
  }
`;
  const makeSharesLenIH = (modName, badDrop) => `module ${modName}
level L3
realm shared
import Core.Array

fn shares(base: Int, spare: Int, parts: Int, done: Array(Int)) -> Array(Int)
  requires 0 <= base && base <= 100_000_000_000
  requires 0 <= spare && spare < parts
  requires 1 <= parts && parts <= 10_000
  requires Array.len(done) <= parts
  decreases parts - Array.len(done)
  ensures match outcome {
    Ok(out) => Array.len(out) == parts,
    Fail(_) => false,
  }
= if Array.len(done) == parts {
  done
} else {
  let share = if Array.len(done) < spare { base + 1 } else { base }
  ${badDrop ? "done" : "shares(base: base, spare: spare, parts: parts, done: Array.push(done, value: share))"}
}

pub export fn split_even(total: Int, parts: Int) -> Array(Int)
  requires 0 <= total && total <= 100_000_000_000
  requires 1 <= parts && parts <= 10_000
= {
  let empty: Array(Int) = []
  shares(base: total / parts, spare: total % parts, parts: parts, done: empty)
}

proof law split_len(total: Int, parts: Int)
  requires 0 <= total && total <= 100_000_000_000
  requires 1 <= parts && parts <= 10_000
  ensures Array.len(split_even(total: total, parts: parts)) == parts
`;
  results.probe1C.recursive_len_ih_correct = runTautcVerify(work, "p1c_len_ok", {
    "SplitLenOK.tt": makeSharesLenIH("SplitLenOK", false),
  });
  results.probe1C.recursive_len_ih_early_stop_mutant = runTautcVerify(work, "p1c_len_bad", {
    "SplitLenBad.tt": makeSharesLenIH("SplitLenBad", true),
  });
  results.probe1C.recursive_sum_ih_without_push_lemma = runTautcVerify(work, "p1c_ih_ok", {
    "SplitIH.tt": makeSharesWithIH("SplitIH", "share"),
  });
  results.probe1C.recursive_sum_ih_neg999_mutant = runTautcVerify(work, "p1c_ih_bad", {
    "SplitIHBad.tt": makeSharesWithIH("SplitIHBad", "-999"),
  });

  console.log(JSON.stringify(results, null, 2));
} finally {
  rmSync(work, { recursive: true, force: true });
}
