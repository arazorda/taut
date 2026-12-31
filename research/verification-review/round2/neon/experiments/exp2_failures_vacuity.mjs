// Experiment 2: Correctness on Failures (`fails E`), Vacuity Traps, and Checkout Reply Boundary.
// Tests:
//   2A: Fallible `transfer(from, to, amt) fails TransferError` under:
//       - stock `tautc` `ensures match outcome` (+ ok_reachable)
//       - stock `tautc` `proof law` calling a `fails` function
//       - Opus `rule` skip-on-fail semantics (`f(x)?` => `try { ... } catch { _ => true }`, opus56/prototype/rules.ts:68)
//       - Proposed non-vacuous outcome `rule` (`match try f(x) { Ok => ..., Fail => ... }` + ok_count > 0)
//   2B: Checkout `wire_to_server_msg` reply boundary (guarded vs unguarded vs `ignore_all` vacuity vs canonical other-tab recovery)
//       compiled with real `tautc` and executed on Node/Bun.
//
// Usage:
//   TAUTC=/abs/path/to/tautc node exp2_failures_vacuity.mjs
//   TAUTC=/abs/path/to/tautc bun exp2_failures_vacuity.mjs

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../../../..");
const STD_DIR = resolve(REPO_ROOT, "std");
const TAUTC = process.env.TAUTC;
if (!TAUTC) {
  console.error("Set TAUTC=/abs/path/to/tautc");
  process.exit(2);
}

function runTautc(args, timeoutMs = 15000) {
  const t0 = performance.now();
  const r = spawnSync(TAUTC, ["--std-dir", STD_DIR, ...args], {
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
  });
  return { code: r.status, ms: Number((performance.now() - t0).toFixed(2)), out: r.stdout || "", err: r.stderr || "" };
}

function makeProject(rootDir, name, files) {
  const dir = join(rootDir, name);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "taut.toml"), '[package]\nname = "exp2"\nversion = "0.1.0"\nedition = "2026"\n');
  for (const [rel, content] of Object.entries(files)) {
    const p = join(dir, "src", rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return dir;
}

function summarizeVerify(r) {
  try {
    const j = JSON.parse(r.out);
    return {
      exit: r.code,
      ms: r.ms,
      allProved: j.allProved,
      diagnostic: j.modules?.length ? undefined : (j.z3Version || r.err || "").slice(0, 260),
      fns: (j.modules || []).flatMap((m) =>
        m.functions.map((f) => ({
          fn: `${m.module}.${f.fnName}`,
          status: f.status,
          okReachable: f.okReachable?.passed,
          failedVcs: f.vcs.filter((v) => !v.passed).map((v) => v.kind),
          gaps: f.modularSpecGaps || [],
        })),
      ),
    };
  } catch {
    return { exit: r.code, ms: r.ms, error: (r.out + r.err).trim().slice(0, 350) };
  }
}

// Deterministic LCG matching standard PBT seed=1
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const TRANSFER_VARIANTS = {
  correct: `  if from < amt {
    fail TransferError.InsufficientFunds
  }
  (from - amt, to + amt)`,
  always_fail: `  fail TransferError.InsufficientFunds`,
  refuse_exact: `  if from <= amt {
    fail TransferError.InsufficientFunds
  }
  (from - amt, to + amt)`,
  drops_penny: `  if from < amt {
    fail TransferError.InsufficientFunds
  }
  (from - amt, to + amt - 1)`,
};

const work = mkdtempSync(join(tmpdir(), "taut-r2-exp2-"));
try {
  const out = { runtime: typeof Bun !== "undefined" ? `bun ${Bun.version}` : `node ${process.version}`, probe2A: {}, probe2B: {} };

  // --- Probe 2A: `transfer` across 4 variants × 4 checking modes ---
  for (const [vname, body] of Object.entries(TRANSFER_VARIANTS)) {
    // (i) Stock tautc `ensures match outcome` (exact Ok/Fail + built-in ok_reachable)
    const dirEns = makeProject(work, `t_ens_${vname}`, {
      "Bank.tt": `module Bank
level L3
realm shared

pub error TransferError = | InsufficientFunds

pub export fn transfer(from: Int, to: Int, amt: Int) -> (Int, Int)
  fails TransferError
  uses {}
  requires 0 <= from && from <= 1_000_000
  requires 0 <= to && to <= 1_000_000
  requires 1 <= amt && amt <= 1_000_000
  ensures match outcome {
    Ok(res) => from >= amt && res.0 + res.1 == from + to && res.0 == from - amt && res.1 == to + amt,
    Fail(TransferError.InsufficientFunds) => from < amt,
  }
= {
${body}
}
`,
    });
    const vEns = summarizeVerify(runTautc(["verify", "--json", "--no-cache", dirEns]));

    // (i-b) Stock tautc partial `ensures` that only checks Ok (ignores Fail) — testing ok_reachable on always_fail!
    const dirEnsOkOnly = makeProject(work, `t_ens_ok_${vname}`, {
      "Bank.tt": `module Bank
level L3
realm shared

pub error TransferError = | InsufficientFunds

pub export fn transfer(from: Int, to: Int, amt: Int) -> (Int, Int)
  fails TransferError
  uses {}
  requires 0 <= from && from <= 1_000_000
  requires 0 <= to && to <= 1_000_000
  requires 1 <= amt && amt <= 1_000_000
  ensures match outcome {
    Ok(res) => res.0 + res.1 == from + to,
    Fail(_) => true,
  }
= {
${body}
}
`,
    });
    const vEnsOkOnly = summarizeVerify(runTautc(["verify", "--json", "--no-cache", dirEnsOkOnly]));

    // (ii) Stock tautc `proof law` calling a `fails` function (via try/catch, simulating lowered rule)
    const dirLaw = makeProject(work, `t_law_${vname}`, {
      "Bank.tt": `module Bank
level L3
realm shared

pub error TransferError = | InsufficientFunds

pub export fn transfer(from: Int, to: Int, amt: Int) -> (Int, Int)
  fails TransferError
  uses {}
  requires 0 <= from && from <= 1_000_000
  requires 0 <= to && to <= 1_000_000
  requires 1 <= amt && amt <= 1_000_000
= {
${body}
}

proof law transfer_conserves(from: Int, to: Int, amt: Int)
  requires 0 <= from && from <= 1_000_000
  requires 0 <= to && to <= 1_000_000
  requires 1 <= amt && amt <= 1_000_000
  ensures try {
    let res = transfer(from: from, to: to, amt: amt)?
    res.0 + res.1 == from + to
  } catch {
    TransferError.InsufficientFunds => from < amt,
  }
`,
    });
    const vLaw = summarizeVerify(runTautc(["verify", "--json", "--no-cache", dirLaw]));

    // Build compiled JS of `transfer` (with NO ensures) to execute Opus-style `f(x)?` PBT vs Proposed Outcome `rule` PBT!
    const jsOut = join(work, `t_js_${vname}`);
    const dirJs = makeProject(work, `t_js_src_${vname}`, {
      "Bank.tt": `module Bank
level L1
realm shared

pub error TransferError = | InsufficientFunds

pub export fn transfer(from: Int, to: Int, amt: Int) -> (Int, Int)
  fails TransferError
  uses {}
  requires 0 <= from && from <= 1_000_000
  requires 0 <= to && to <= 1_000_000
  requires 1 <= amt && amt <= 1_000_000
= {
${body}
}

-- Opus lowering of: rule "conserves" for from, to, amt { let r = transfer(...)?; r.0 + r.1 == from + to }
-- Exact lowering from opus56/prototype/rules.ts:68 (onFail = true):
pub export fn opus_rule_skip_on_fail(from: Int, to: Int, amt: Int) -> Bool
  requires 0 <= from && from <= 1_000_000
  requires 0 <= to && to <= 1_000_000
  requires 1 <= amt && amt <= 1_000_000
= try {
  let res = transfer(from: from, to: to, amt: amt)?
  res.0 + res.1 == from + to
} catch {
  TransferError.InsufficientFunds => true,
}

-- Proposed explicit outcome rule: checks BOTH Ok and Fail explicitly + returns Ok/Fail tag for non-vacuity!
pub export fn proposed_outcome_rule(from: Int, to: Int, amt: Int) -> Bool
  requires 0 <= from && from <= 1_000_000
  requires 0 <= to && to <= 1_000_000
  requires 1 <= amt && amt <= 1_000_000
= try {
  let res = transfer(from: from, to: to, amt: amt)?
  from >= amt && res.0 + res.1 == from + to
} catch {
  TransferError.InsufficientFunds => from < amt,
}
`,
    });
    const b = runTautc(["build", "--js", "--no-cache", "--no-sourcemap", dirJs, "--out", jsOut]);
    if (b.code !== 0) throw new Error(`build failed for ${vname}: ${b.out}${b.err}`);
    const mod = await import(pathToFileURL(join(jsOut, "Bank.mjs")).href);

    // Run 2000 trials (including exact boundary corners from == amt, from == 0, amt == 1)
    const next = rng(1);
    const corners = [
      [0, 0, 1],
      [1, 0, 1],
      [100, 50, 100],
      [100, 50, 101],
      [100, 50, 50],
    ];
    let opusPassed = 0, opusFailed = 0, opusOkReached = 0;
    let propPassed = 0, propFailed = 0, propOkReached = 0;
    let opusFirstFail = null, propFirstFail = null;

    for (let i = 0; i < 2000; i++) {
      const [f, t, a] = i < corners.length
        ? corners[i]
        : [Math.floor(next() * 1001), Math.floor(next() * 1001), 1 + Math.floor(next() * 1000)];
      const raw = mod.transfer(f, t, a);
      const rOpus = mod.opus_rule_skip_on_fail(f, t, a);
      const rProp = mod.proposed_outcome_rule(f, t, a);
      if (raw.ok) {
        opusOkReached++;
        propOkReached++;
      }
      if (rOpus.ok && rOpus.value === true) opusPassed++;
      else {
        opusFailed++;
        if (!opusFirstFail) opusFirstFail = { f, t, a };
      }
      if (rProp.ok && rProp.value === true) propPassed++;
      else {
        propFailed++;
        if (!propFirstFail) propFirstFail = { f, t, a };
      }
    }

    // Proposed non-vacuity rule on partial `f(x)?` even if Fail weren't constrained: require okReached > 0!
    const isBug = vname !== "correct";
    const opusVerdict = opusFailed > 0 ? "CAUGHT" : isBug ? "MISSED (FALSE GREEN!)" : "PASSED";
    const opusWithNonVacuity = opusFailed > 0 ? "CAUGHT" : opusOkReached === 0 ? "CAUGHT (VACUOUS: 0 Ok)" : isBug ? "MISSED" : "PASSED";
    const propVerdict = propFailed > 0 ? "CAUGHT" : propOkReached === 0 ? "CAUGHT (VACUOUS)" : isBug ? "MISSED" : "PASSED";

    out.probe2A[vname] = {
      stock_ensures_full: { allProved: vEns.allProved, okReachable: vEns.fns?.[0]?.okReachable, status: vEns.fns?.[0]?.status, failedVcs: vEns.fns?.[0]?.failedVcs },
      stock_ensures_ok_only: { allProved: vEnsOkOnly.allProved, okReachable: vEnsOkOnly.fns?.[0]?.okReachable, status: vEnsOkOnly.fns?.[0]?.status },
      stock_proof_law_calling_fails: vLaw.error
        ? { compileError: vLaw.error }
        : { allProved: vLaw.allProved, diagnostic: vLaw.diagnostic, fns: vLaw.fns },
      opus_skip_on_fail_pbt: { verdict: opusVerdict, passed: opusPassed, failed: opusFailed, okReached: opusOkReached, firstFail: opusFirstFail },
      partial_skip_with_nonvacuity: { verdict: opusWithNonVacuity, okReached: opusOkReached },
      proposed_outcome_rule_pbt: { verdict: propVerdict, passed: propPassed, failed: propFailed, okReached: propOkReached, firstFail: propFirstFail },
    };
  }

  // --- Probe 2B: Checkout reply boundary (`guard_reply` + positive other-tab recovery example) ---
  // Tests the exact boundary from research/verification-review/check-replies.py with BOTH:
  //   - universal safety rule ("mismatched order_id or order_version MUST become StillUnknown")
  //   - positive recovery rule/example ("matching order_id + order_version with canonical other-tab key preserves Accepted")
  const checkoutSrc = join(REPO_ROOT, "examples/checkout/src/Checkout");
  const domainTt = readFileSync(join(checkoutSrc, "Domain.tt"), "utf8");
  const paymentTt = readFileSync(join(checkoutSrc, "Payment.tt"), "utf8");

  const replyVariants = {
    unguarded: "decoded",
    order_only: "if wire.order_id != expected.order_id { Checkout.Payment.Reply.StillUnknown } else { decoded }",
    both_guarded: "if wire.order_id != expected.order_id || wire.order_version != expected.order_version { Checkout.Payment.Reply.StillUnknown } else { decoded }",
    ignore_all: "Checkout.Payment.Reply.StillUnknown",
    overstrict_attempt_eq: "if wire.order_id != expected.order_id || wire.order_version != expected.order_version || wire.install_id != expected.attempt.install_id || wire.op_seq != expected.attempt.seq { Checkout.Payment.Reply.StillUnknown } else { decoded }",
  };

  for (const [label, replyExpr] of Object.entries(replyVariants)) {
    const modCode = `module Checkout.ReplyGuard
level L3
realm shared
import Checkout.Domain
import Checkout.Payment

pub export fn apply_reply_guard(
  expected: Checkout.Domain.Intent,
  wire: Checkout.Domain.PaymentWireReply,
  decoded: Checkout.Payment.Reply,
) -> Checkout.Payment.ServerMsg
  uses {}
= {
  let reply = ${replyExpr}
  Checkout.Payment.ServerMsg { intent: expected, reply: reply }
}

-- Safety rule: mismatched order_id or order_version can NEVER deliver Accepted/Refused!
proof law safety_mismatched_reply_becomes_unknown(
  expected: Checkout.Domain.Intent,
  wire: Checkout.Domain.PaymentWireReply,
  decoded: Checkout.Payment.Reply,
)
  ensures {
    let msg = apply_reply_guard(expected: expected, wire: wire, decoded: decoded)
    (wire.order_id == expected.order_id && wire.order_version == expected.order_version)
      || msg.reply == Checkout.Payment.Reply.StillUnknown
  }

-- Positive liveness/recovery rule: matching order_id & order_version preserves decoded reply
-- (including when wire carries ANOTHER TAB's canonical install_id/op_seq!).
proof law positive_matching_order_preserves_reply(
  expected: Checkout.Domain.Intent,
  wire: Checkout.Domain.PaymentWireReply,
  decoded: Checkout.Payment.Reply,
)
  requires wire.order_id == expected.order_id && wire.order_version == expected.order_version
  ensures apply_reply_guard(expected: expected, wire: wire, decoded: decoded).reply == decoded
`;
    const dir = makeProject(work, `reply_${label}`, {
      "Checkout/Domain.tt": domainTt,
      "Checkout/Payment.tt": paymentTt,
      "Checkout/ReplyGuard.tt": modCode,
    });
    const vr = summarizeVerify(runTautc(["verify", "--json", "--no-cache", dir]));
    const byName = Object.fromEntries((vr.fns || []).filter((f) => f.fn.startsWith("Checkout.ReplyGuard.")).map((f) => [f.fn.split(".").pop(), f.status]));
    out.probe2B[label] = {
      safety_rule: byName.safety_mismatched_reply_becomes_unknown,
      positive_rule: byName.positive_matching_order_preserves_reply,
      both_pass: byName.safety_mismatched_reply_becomes_unknown === "Proved" && byName.positive_matching_order_preserves_reply === "Proved",
    };
  }

  console.log(JSON.stringify(out, null, 2));
} finally {
  rmSync(work, { recursive: true, force: true });
}
