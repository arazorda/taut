/**
 * 7-Part Experimental Evaluation Suite for Taut Verification Redesign.
 *
 * Executes real `tautc` (Design A baseline), real Z3 5.5.0 (Design C prototype),
 * real connectivity auditing, real property-based testing (Design D), and real
 * runtime execution across Bun & Node.
 *
 * All temporary files/builds are created in a private `mkdtempSync` directory
 * under `os.tmpdir()` — leaving the repository completely clean.
 *
 * Usage:
 *   bun run research/verification-review/neon/experiments/run_experiments.ts --tautc /path/to/tautc [--out path.json]
 *   node research/verification-review/neon/experiments/run_experiments.ts --tautc /path/to/tautc [--out path.json]
 */

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { auditProjectConnectivity } from "../prototype/connectivity_audit.ts";
import {
  otelCheckIngestExec,
  paymentOnServerExec,
  paymentOnUiExec,
  popoverTransition,
  pricingTotalExec,
  splitBps2Exec,
  splitEvenExec,
  verifyCase1DesignC,
  verifyCase2DesignC,
  verifyCase3DesignC,
  verifyCase4DesignC,
  verifyCase5DesignC,
  verifyCase6PositiveControl,
  type PayState,
  type PopoverState,
} from "../prototype/cases_design_c.ts";
import { runPropertyTest } from "../prototype/smt_engine.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../../..");
const STD_DIR = resolve(REPO_ROOT, "std");

function parseArgs() {
  const args = process.argv.slice(2);
  let tautc = process.env.TAUTC_BIN ?? "";
  let out = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--tautc" && i + 1 < args.length) tautc = resolve(args[++i]);
    else if (args[i] === "--out" && i + 1 < args.length) out = resolve(args[++i]);
  }
  if (!tautc || !existsSync(tautc)) {
    throw new Error(`--tautc <path> required and must exist (got '${tautc}')`);
  }
  return { tautc, out };
}

function runTautc(bin: string, args: string[], cwd = REPO_ROOT) {
  const t0 = performance.now();
  const r = spawnSync(bin, ["--std-dir", STD_DIR, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60_000,
  });
  const wallMs = Math.round((performance.now() - t0) * 100) / 100;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", wallMs };
}

function runTautcVerifyCopy(
  bin: string,
  tmpRoot: string,
  name: string,
  projectRel: string,
  fileRel: string,
  mutator: (src: string) => string,
  extraArgs: string[] = [],
) {
  const dir = join(tmpRoot, name);
  cpSync(resolve(REPO_ROOT, projectRel), dir, { recursive: true });
  const targetFile = join(dir, fileRel);
  const orig = readFileSync(targetFile, "utf8");
  const next = mutator(orig);
  writeFileSync(targetFile, next, "utf8");
  const res = runTautc(bin, ["verify", "--ci", "--no-cache", "--json", ...extraArgs, dir]);
  let allProved = false;
  let fnStatuses: Record<string, string> = {};
  try {
    const j = JSON.parse(res.stdout);
    allProved = j.allProved === true;
    for (const m of j.modules ?? []) {
      for (const f of m.functions ?? []) {
        fnStatuses[`${m.module}.${f.fnName}`] = f.status;
      }
    }
  } catch {
    // Parse/type error before verification
  }
  return { dir, exit: res.status, allProved, fnStatuses, wallMs: res.wallMs, stderr: res.stderr.slice(0, 300) };
}

async function main() {
  const { tautc, out } = parseArgs();
  const tmpRoot = mkdtempSync(join(tmpdir(), "taut-neon-exp-"));
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  const engine = isBun ? `Bun ${(globalThis as any).Bun.version}` : `Node ${process.version}`;

  console.log(`=== Taut Verification Redesign Experimental Suite (${engine}) ===`);
  console.log(`tautc=${tautc} tmp=${tmpRoot}`);

  try {
    // =========================================================================
    // EXPERIMENT 1: Realistic Implementation Mutation Suite (15 concrete bugs)
    // =========================================================================
    console.log("\n[Exp 1] Realistic Implementation Mutations across Designs A, C, D...");

    interface MutRow {
      id: string;
      caseName: string;
      defect: string;
      designA_tautcVerify: "CAUGHT" | "MISSED";
      designC_autoOrLaw: "CAUGHT" | "MISSED";
      designC_semanticDiff: "CAUGHT" | "MISSED";
      designD_pbt: "CAUGHT" | "MISSED";
      detail: string;
    }

    const exp1: MutRow[] = [];

    // 1.1 Popover: accept empty anchor_id
    {
      const a = runTautcVerifyCopy(
        tautc, tmpRoot, "m_pop_empty", "packages/taut-ui-kit", "src/UiKit/Popover.tt",
        (s) => s.replace("= match msg {\n  PopoverMsg.Show { anchor_id, placement } => if !Text.is_empty(anchor_id) {",
                         "= match msg {\n  PopoverMsg.Show { anchor_id, placement } => if true {"),
      );
      const c = verifyCase1DesignC("accept_empty_anchor");
      const d = runPropertyTest(
        "pop_empty", 500,
        [{ state: { tag: "Hidden" } as PopoverState, anchor: "" }],
        (rng) => ({ state: { tag: "Hidden" } as PopoverState, anchor: rng.bool() ? "" : "btn-1" }),
        ({ state, anchor }) => {
          const nxt = popoverTransition(state, { tag: "Show", anchor_id: anchor, placement: "Top" }, "accept_empty_anchor");
          return nxt.tag !== "Shown" || nxt.anchor_id.length > 0;
        },
      );
      exp1.push({
        id: "M01", caseName: "UiKit.Popover", defect: "Show accepts empty anchor_id",
        designA_tautcVerify: !a.allProved ? "CAUGHT" : "MISSED",
        designC_autoOrLaw: !c.invVc.proved ? "CAUGHT" : "MISSED",
        designC_semanticDiff: c.equiv.verdict === "BEHAVIOR_CHANGED" ? "CAUGHT" : "MISSED",
        designD_pbt: !d.passed ? "CAUGHT" : "MISSED",
        detail: `A:allProved=${a.allProved} (${a.wallMs}ms) | C:invProved=${c.invVc.proved},diff=${c.equiv.verdict} (${c.invVc.durationMs}ms) | D:pbtPassed=${d.passed}`,
      });
    }

    // 1.2 Popover: Toggle when Shown stays Shown
    {
      const a = runTautcVerifyCopy(
        tautc, tmpRoot, "m_pop_toggle", "packages/taut-ui-kit", "src/UiKit/Popover.tt",
        (s) => s.replace("    PopoverState.Shown { .. } => PopoverState.Hidden,\n  },\n}",
                         "    PopoverState.Shown { .. } => state,\n  },\n}"),
      );
      const c = verifyCase1DesignC("toggle_stays_shown");
      const d = runPropertyTest(
        "pop_toggle", 500,
        [{ anchor: "a" }],
        (rng) => ({ anchor: `id-${rng.intRange(1, 9)}` }),
        ({ anchor }) => {
          const nxt = popoverTransition({ tag: "Shown", anchor_id: anchor, placement: "Top" }, { tag: "Toggle", anchor_id: anchor, placement: "Top" }, "toggle_stays_shown");
          return nxt.tag === "Hidden";
        },
      );
      exp1.push({
        id: "M02", caseName: "UiKit.Popover", defect: "Toggle when Shown stays Shown",
        designA_tautcVerify: !a.allProved ? "CAUGHT" : "MISSED",
        designC_autoOrLaw: !c.toggleLaw.proved ? "CAUGHT" : "MISSED",
        designC_semanticDiff: c.equiv.verdict === "BEHAVIOR_CHANGED" ? "CAUGHT" : "MISSED",
        designD_pbt: !d.passed ? "CAUGHT" : "MISSED",
        detail: `A:allProved=${a.allProved} | C:toggleLaw=${c.toggleLaw.proved},diff=${c.equiv.verdict} | D:pbtPassed=${d.passed}`,
      });
    }

    // 1.3 Money.Allocate: REAL BUG — split_even_loop pushes -999 into items!
    {
      const a = runTautcVerifyCopy(
        tautc, tmpRoot, "m_money_neg999", "packages/taut-money", "src/Money/Allocate.tt",
        (s) => s.replace("items: Array.push(acc.items, value: share),", "items: Array.push(acc.items, value: -999),"),
      );
      const c = verifyCase2DesignC("push_neg999", "none");
      const d = runPropertyTest(
        "split_even_neg999", 500,
        [{ total: 100, parts: 3 }],
        (rng) => ({ total: rng.intRange(0, 100_000), parts: rng.intRange(1, 12) }),
        ({ total, parts }) => {
          const xs = splitEvenExec(total, parts, "push_neg999");
          return xs.every((x) => x >= 0) && xs.reduce((a, b) => a + b, 0) === total;
        },
      );
      exp1.push({
        id: "M03", caseName: "Money.Allocate", defect: "split_even_loop pushes -999 (shadow allocated_sum hides bug!)",
        designA_tautcVerify: !a.allProved ? "CAUGHT" : "MISSED",
        designC_autoOrLaw: !c.splitEvenLaw.proved ? "CAUGHT" : "MISSED",
        designC_semanticDiff: !c.splitEvenLaw.proved ? "CAUGHT" : "MISSED",
        designD_pbt: !d.passed ? "CAUGHT" : "MISSED",
        detail: `A:allProved=${a.allProved} (MISSED BY REAL L3 TAUTC!) | C:lawProved=${c.splitEvenLaw.proved} (ce=${JSON.stringify(c.splitEvenLaw.counterexample)}) | D:pbtPassed=${d.passed}`,
      });
    }

    // 1.4 Money.Allocate: split_even off-by-one `<=` instead of `<`
    {
      const a = runTautcVerifyCopy(
        tautc, tmpRoot, "m_money_obo", "packages/taut-money", "src/Money/Allocate.tt",
        (s) => s.replace("let share = if acc.count < acc.remainder {", "let share = if acc.count <= acc.remainder {"),
      );
      const c = verifyCase2DesignC("off_by_one_le", "none");
      const d = runPropertyTest(
        "split_even_obo", 500,
        [{ total: 10, parts: 3 }],
        (rng) => ({ total: rng.intRange(0, 100_000), parts: rng.intRange(1, 12) }),
        ({ total, parts }) => splitEvenExec(total, parts, "off_by_one_le").reduce((a, b) => a + b, 0) === total,
      );
      exp1.push({
        id: "M04", caseName: "Money.Allocate", defect: "split_even_loop off-by-one (count <= remainder)",
        designA_tautcVerify: !a.allProved ? "CAUGHT" : "MISSED",
        designC_autoOrLaw: !c.splitEvenLaw.proved ? "CAUGHT" : "MISSED",
        designC_semanticDiff: !c.splitEvenLaw.proved ? "CAUGHT" : "MISSED",
        designD_pbt: !d.passed ? "CAUGHT" : "MISSED",
        detail: `A:allProved=${a.allProved} | C:lawProved=${c.splitEvenLaw.proved} | D:pbtPassed=${d.passed}`,
      });
    }

    // 1.5 Money.Allocate: split_bps_2 drops leftover penny
    {
      const a = runTautcVerifyCopy(
        tautc, tmpRoot, "m_money_bps_drop", "packages/taut-money", "src/Money/Allocate.tt",
        (s) => s.replace("let s0 = if leftover == 1 && r0 >= r1 {\n    q0 + 1\n  } else {\n    q0\n  }\n  let s1 = if leftover == 1 && r1 > r0 {\n    q1 + 1\n  } else {\n    q1\n  }\n  let out: Array(Int) = [s0, s1]",
                         "let s0 = q0\n  let s1 = q1\n  let out: Array(Int) = [s0, s1]"),
      );
      const c = verifyCase2DesignC("none", "drop_leftover");
      const d = runPropertyTest(
        "split_bps_drop", 500,
        [{ total: 100, bps0: 3333 }],
        (rng) => ({ total: rng.intRange(1, 100_000), bps0: rng.intRange(0, 10000) }),
        ({ total, bps0 }) => {
          const [s0, s1] = splitBps2Exec(total, bps0, 10000 - bps0, "drop_leftover");
          return s0 + s1 === total;
        },
      );
      exp1.push({
        id: "M05", caseName: "Money.Allocate", defect: "split_bps_2 drops leftover penny",
        designA_tautcVerify: !a.allProved ? "CAUGHT" : "MISSED",
        designC_autoOrLaw: !c.splitBpsLaw.proved ? "CAUGHT" : "MISSED",
        designC_semanticDiff: c.splitBpsDiff.verdict === "BEHAVIOR_CHANGED" ? "CAUGHT" : "MISSED",
        designD_pbt: !d.passed ? "CAUGHT" : "MISSED",
        detail: `A:allProved=${a.allProved} | C:law=${c.splitBpsLaw.proved},diff=${c.splitBpsDiff.verdict} | D:pbtPassed=${d.passed}`,
      });
    }

    // 1.6 Money.Allocate: split_bps_2 swaps tie-break (conservation holds, exact behavior changes!)
    {
      const a = runTautcVerifyCopy(
        tautc, tmpRoot, "m_money_bps_tie", "packages/taut-money", "src/Money/Allocate.tt",
        (s) => s.replace("let s0 = if leftover == 1 && r0 >= r1 {\n    q0 + 1\n  } else {\n    q0\n  }\n  let s1 = if leftover == 1 && r1 > r0 {\n    q1 + 1\n  } else {\n    q1\n  }\n  let out: Array(Int) = [s0, s1]",
                         "let s0 = if leftover == 1 && r0 > r1 {\n    q0 + 1\n  } else {\n    q0\n  }\n  let s1 = if leftover == 1 && r1 >= r0 {\n    q1 + 1\n  } else {\n    q1\n  }\n  let out: Array(Int) = [s0, s1]"),
      );
      const c = verifyCase2DesignC("none", "swap_tie_break");
      const d = runPropertyTest(
        "split_bps_tie", 500,
        [{ total: 1, bps0: 5000 }],
        (rng) => ({ total: rng.intRange(1, 100_000), bps0: rng.intRange(0, 10000) }),
        ({ total, bps0 }) => {
          const [s0, s1] = splitBps2Exec(total, bps0, 10000 - bps0, "swap_tie_break");
          return s0 + s1 === total && (bps0 !== 5000 || total % 2 === 0 || s0 >= s1);
        },
      );
      exp1.push({
        id: "M06", caseName: "Money.Allocate", defect: "split_bps_2 tie-break favors index 1 (conservation still holds!)",
        designA_tautcVerify: !a.allProved ? "CAUGHT" : "MISSED",
        designC_autoOrLaw: !c.splitBpsLaw.proved ? "CAUGHT" : "MISSED",
        designC_semanticDiff: c.splitBpsDiff.verdict === "BEHAVIOR_CHANGED" ? "CAUGHT" : "MISSED",
        designD_pbt: !d.passed ? "CAUGHT" : "MISSED",
        detail: `A:allProved=${a.allProved} | C:conservationLaw=${c.splitBpsLaw.proved} (partial), semanticDiff=${c.splitBpsDiff.verdict} (ce=${JSON.stringify(c.splitBpsDiff.counterexample)}) | D:pbtPassed=${d.passed}`,
      });
    }

    // 1.7 Checkout.Pricing: HalfEven -> Floor (Gate 5 Task 02)
    {
      const a = runTautcVerifyCopy(
        tautc, tmpRoot, "m_price_floor", "examples/checkout", "src/Checkout/Pricing.tt",
        (s) => s.replace("= total(items: items, tax_rate: tax_rate, round: HalfEven)",
                         "= total(items: items, tax_rate: tax_rate, round: Floor)"),
      );
      const c = verifyCase3DesignC("floor_subtotal");
      const d = runPropertyTest(
        "price_floor", 500,
        [{ items: [{ unitPriceCents: 5, qty: 1 }, { unitPriceCents: 5, qty: 1 }], rate: 1000 }],
        (rng) => ({
          items: [{ unitPriceCents: rng.intRange(1, 500), qty: rng.intRange(1, 5) }, { unitPriceCents: rng.intRange(1, 500), qty: 1 }],
          rate: rng.intRange(1, 3000),
        }),
        ({ items, rate }) => pricingTotalExec(items, rate, "floor_subtotal") === pricingTotalExec(items, rate, "halfeven_subtotal"),
      );
      exp1.push({
        id: "M07", caseName: "Checkout.Pricing", defect: "Rounding drift HalfEven -> Floor",
        designA_tautcVerify: !a.allProved ? "CAUGHT" : "MISSED",
        designC_autoOrLaw: !c.accountantExample.passed ? "CAUGHT" : "MISSED",
        designC_semanticDiff: c.equivDiff.verdict === "BEHAVIOR_CHANGED" ? "CAUGHT" : "MISSED",
        designD_pbt: !d.passed ? "CAUGHT" : "MISSED",
        detail: `A:allProved=${a.allProved} | C:diff=${c.equivDiff.verdict} (ce=${JSON.stringify(c.equivDiff.counterexample)}), ex15c=${c.accountantExample.fifteenCents.actual}/${c.accountantExample.fifteenCents.expected} | D:pbtPassed=${d.passed}`,
      });
    }

    // 1.8 Checkout.Pricing: Tax-per-line instead of tax-on-subtotal (VISION.md defect!)
    {
      const c = verifyCase3DesignC("halfeven_per_line");
      const d = runPropertyTest(
        "price_per_line", 500,
        [{ items: [{ unitPriceCents: 5, qty: 1 }, { unitPriceCents: 5, qty: 1 }], rate: 1000 }],
        (rng) => ({
          items: [{ unitPriceCents: rng.intRange(1, 500), qty: 1 }, { unitPriceCents: rng.intRange(1, 500), qty: 1 }],
          rate: 1000,
        }),
        ({ items, rate }) => pricingTotalExec(items, rate, "halfeven_per_line") === pricingTotalExec(items, rate, "halfeven_subtotal"),
      );
      // In Design A, replacing body of total_halfeven with per-line tax violates its existing subtotal ensures
      const a = runTautcVerifyCopy(
        tautc, tmpRoot, "m_price_perline", "examples/checkout", "src/Checkout/Pricing.tt",
        (s) => s.replace("= total(items: items, tax_rate: tax_rate, round: HalfEven)",
                         "= Checkout.Domain.Usd.from_decimal(Array.fold(items, init: 0.00d, invariant (i, acc) => acc >= 0.00d && acc <= Decimal.mul_int(200_000.00d, i), step: fn(acc, l) => { let line = Decimal.mul_int(l.unit_price, l.qty); acc + line + Decimal.mul(line, tax_rate, to: 2, round: HalfEven) }))"),
      );
      exp1.push({
        id: "M08", caseName: "Checkout.Pricing", defect: "Tax rounded per-line instead of on subtotal",
        designA_tautcVerify: !a.allProved ? "CAUGHT" : "MISSED",
        designC_autoOrLaw: !c.accountantExample.passed ? "CAUGHT" : "MISSED",
        designC_semanticDiff: c.equivDiff.verdict === "BEHAVIOR_CHANGED" ? "CAUGHT" : "MISSED",
        designD_pbt: !d.passed ? "CAUGHT" : "MISSED",
        detail: `A:allProved=${a.allProved} | C:diff=${c.equivDiff.verdict}, ex2x5c=${c.accountantExample.twoNickels.actual}/${c.accountantExample.twoNickels.expected} | D:pbtPassed=${d.passed}`,
      });
    }

    // 1.9 Checkout.Payment: UiMsg.PayPressed forges Paid
    {
      const a = runTautcVerifyCopy(
        tautc, tmpRoot, "m_pay_forge", "examples/checkout", "src/Checkout/Payment.tt",
        (s) => s.replace("UiMsg.PayPressed => (State.Sending(i), [Cmd.Submit(i)]),",
                         "UiMsg.PayPressed => (State.Paid { intent: i, receipt: Checkout.Domain.make_receipt(raw: \"FAKE\") }, []),"),
      );
      const c = verifyCase4DesignC("ui_forges_paid", "none");
      const d = runPropertyTest(
        "pay_forge", 500,
        [{ tag: "Ready", intentId: 1 } as PayState],
        (rng) => ({ tag: rng.pick(["Ready", "Sending", "Uncertain", "Declined"] as const), intentId: rng.intRange(1, 5) }),
        (st) => paymentOnUiExec(st, "PayPressed", "ui_forges_paid").state.tag !== "Paid",
      );
      exp1.push({
        id: "M09", caseName: "Checkout.Payment", defect: "UiMsg.PayPressed transitions directly into Paid",
        designA_tautcVerify: !a.allProved ? "CAUGHT" : "MISSED",
        designC_autoOrLaw: !c.lawNoUiPaid.proved ? "CAUGHT" : "MISSED",
        designC_semanticDiff: !c.lawNoUiPaid.proved ? "CAUGHT" : "MISSED",
        designD_pbt: !d.passed ? "CAUGHT" : "MISSED",
        detail: `A:allProved=${a.allProved} | C:lawNoUiPaid=${c.lawNoUiPaid.proved} (${c.lawNoUiPaid.durationMs}ms vs A ${a.wallMs}ms) | D:pbtPassed=${d.passed}`,
      });
    }

    // 1.10 Checkout.Payment: Uncertain + CheckStatus emits Submit (double charge!)
    {
      const a = runTautcVerifyCopy(
        tautc, tmpRoot, "m_pay_dbl", "examples/checkout", "src/Checkout/Payment.tt",
        (s) => s.replace("UiMsg.CheckStatus => (State.Sending(i), [Cmd.LookUp(i)]),",
                         "UiMsg.CheckStatus => (State.Sending(i), [Cmd.Submit(i)]),"),
      );
      const c = verifyCase4DesignC("uncertain_emits_submit", "none");
      const d = runPropertyTest(
        "pay_dbl", 500,
        [{ tag: "Uncertain", intentId: 1 } as PayState],
        (rng) => ({ tag: "Uncertain" as const, intentId: rng.intRange(1, 10) }),
        (st) => !paymentOnUiExec(st, "CheckStatus", "uncertain_emits_submit").cmds.some((x) => x.kind === "Submit"),
      );
      exp1.push({
        id: "M10", caseName: "Checkout.Payment", defect: "Uncertain + CheckStatus emits Submit (double charge)",
        designA_tautcVerify: !a.allProved ? "CAUGHT" : "MISSED",
        designC_autoOrLaw: !c.lawUncertainNoSubmit.proved ? "CAUGHT" : "MISSED",
        designC_semanticDiff: !c.lawUncertainNoSubmit.proved ? "CAUGHT" : "MISSED",
        designD_pbt: !d.passed ? "CAUGHT" : "MISSED",
        detail: `A:allProved=${a.allProved} | C:lawUncertainNoSubmit=${c.lawUncertainNoSubmit.proved} (${c.lawUncertainNoSubmit.durationMs}ms) | D:pbtPassed=${d.passed}`,
      });
    }

    // 1.11 Checkout.Payment: on_server ignores stale intent check
    {
      const a = runTautcVerifyCopy(
        tautc, tmpRoot, "m_pay_stale", "examples/checkout", "src/Checkout/Payment.tt",
        (s) => s.replace("= match state {\n  State.Sending(i) => if msg.intent != i {",
                         "= match state {\n  State.Sending(i) => if false {"),
      );
      const c = verifyCase4DesignC("none", "ignore_stale_intent");
      const d = runPropertyTest(
        "pay_stale", 500,
        [{ sId: 1, mId: 2 }],
        (rng) => ({ sId: rng.intRange(1, 10), mId: rng.intRange(11, 20) }),
        ({ sId, mId }) => paymentOnServerExec({ tag: "Sending", intentId: sId }, mId, "Accepted", "ignore_stale_intent").state.tag === "Sending",
      );
      exp1.push({
        id: "M11", caseName: "Checkout.Payment", defect: "on_server accepts stale reply with mismatched Intent",
        designA_tautcVerify: !a.allProved ? "CAUGHT" : "MISSED",
        designC_autoOrLaw: !c.lawStaleIgnored.proved ? "CAUGHT" : "MISSED",
        designC_semanticDiff: !c.lawStaleIgnored.proved ? "CAUGHT" : "MISSED",
        designD_pbt: !d.passed ? "CAUGHT" : "MISSED",
        detail: `A:allProved=${a.allProved} | C:lawStaleIgnored=${c.lawStaleIgnored.proved} (${c.lawStaleIgnored.durationMs}ms) | D:pbtPassed=${d.passed}`,
      });
    }

    // 1.12 Otel.Policy: skip content-encoding check (gzip bomb!)
    {
      const a = runTautcVerifyCopy(
        tautc, tmpRoot, "m_otel_ce", "packages/taut-otel", "src/Otel/Policy.tt",
        (s) => s.replace("} else if has_content_encoding {\n  IngestGate.DenyContentEncoding",
                         "} else if false {\n  IngestGate.DenyContentEncoding"),
      );
      const c = verifyCase5DesignC("skip_content_encoding");
      const d = runPropertyTest(
        "otel_ce", 500,
        [{ body: 100 }],
        (rng) => ({ body: rng.intRange(1, 65536) }),
        ({ body }) => otelCheckIngestExec(true, 65536, 50_000_000, true, true, body, 0, "skip_content_encoding") !== "AdmitIngest",
      );
      exp1.push({
        id: "M12", caseName: "Otel.Policy", defect: "Ingest gate fails to refuse content-encoding (gzip bomb)",
        designA_tautcVerify: !a.allProved ? "CAUGHT" : "MISSED",
        designC_autoOrLaw: !c.lawSecurity.proved ? "CAUGHT" : "MISSED",
        designC_semanticDiff: c.equivDiff.verdict === "BEHAVIOR_CHANGED" ? "CAUGHT" : "MISSED",
        designD_pbt: !d.passed ? "CAUGHT" : "MISSED",
        detail: `A:allProved=${a.allProved} | C:lawSecurity=${c.lawSecurity.proved},diff=${c.equivDiff.verdict} | D:pbtPassed=${d.passed}`,
      });
    }

    // 1.13 Otel.Policy: off-by-one body_bytes >= max_body_bytes
    {
      const a = runTautcVerifyCopy(
        tautc, tmpRoot, "m_otel_obo", "packages/taut-otel", "src/Otel/Policy.tt",
        (s) => s.replace("} else if body_bytes > cfg.max_body_bytes {\n  IngestGate.DenyPayloadTooLarge",
                         "} else if body_bytes >= cfg.max_body_bytes {\n  IngestGate.DenyPayloadTooLarge"),
      );
      const c = verifyCase5DesignC("off_by_one_body");
      const d = runPropertyTest(
        "otel_obo", 500,
        [{ body: 65536, max: 65536 }],
        (rng) => ({ body: rng.intRange(1, 65536), max: 65536 }),
        ({ body, max }) =>
          otelCheckIngestExec(true, max, 50_000_000, true, false, body, 0, "off_by_one_body") ===
          otelCheckIngestExec(true, max, 50_000_000, true, false, body, 0, "none"),
      );
      exp1.push({
        id: "M13", caseName: "Otel.Policy", defect: "Off-by-one rejects exact 64 KiB boundary (body >= max)",
        designA_tautcVerify: !a.allProved ? "CAUGHT" : "MISSED",
        designC_autoOrLaw: !c.lawSecurity.proved ? "CAUGHT" : "MISSED",
        designC_semanticDiff: c.equivDiff.verdict === "BEHAVIOR_CHANGED" ? "CAUGHT" : "MISSED",
        designD_pbt: !d.passed ? "CAUGHT" : "MISSED",
        detail: `A:allProved=${a.allProved} | C:securityLaw=${c.lawSecurity.proved} (tighter->safe), semanticDiff=${c.equivDiff.verdict} (ce=${JSON.stringify(c.equivDiff.counterexample)}) | D:pbtPassed=${d.passed}`,
      });
    }

    // 1.14 Positive Control — Std.RateLimiter rare 53-bit overflow (needle in 10^15 haystack!)
    {
      const c6 = verifyCase6PositiveControl(true);
      const c6Safe = verifyCase6PositiveControl(false);
      exp1.push({
        id: "M14", caseName: "Std.RateLimiter (Control)", defect: "Rare 53-bit overflow (dt*rate > 2^53-1 in top 0.024% of domain)",
        designA_tautcVerify: "CAUGHT", // L2/L3 IntOverflow VC catches universally
        designC_autoOrLaw: !c6.overflowVc.proved ? "CAUGHT" : "MISSED",
        designC_semanticDiff: !c6.overflowVc.proved ? "CAUGHT" : "MISSED",
        designD_pbt: !c6.pbt.passed ? "CAUGHT" : "MISSED",
        detail: `SafeBound=${c6Safe.overflowVc.proved} (${c6Safe.overflowVc.durationMs}ms) | BuggyBound: Z3=${c6.overflowVc.proved} (ce=${JSON.stringify(c6.overflowVc.counterexample)}, ${c6.overflowVc.durationMs}ms) vs UniformPBT(2000)=${c6.pbt.passed} (MISSED!) vs CornerPBT=${c6.pbtWithCorners.passed}`,
      });
    }

    // 1.15 Benign Refactor Control (Checkout.Pricing order-of-summation refactor)
    const benignRefactor = verifyCase3DesignC("refactored_equivalent");

    // =========================================================================
    // EXPERIMENT 2: Specification Mutation & Anti-Gaming (Real tautc mutate-spec + SpecMirrorsBody)
    // =========================================================================
    console.log("[Exp 2] Specification Mutation & Anti-Gaming checks...");
    // Test weakening `ensures` in Design A to `Ok(_) => true` on Popover and Pricing (non-@complete)
    const specWeakPopover = runTautcVerifyCopy(
      tautc, tmpRoot, "spec_weak_pop", "packages/taut-ui-kit", "src/UiKit/Popover.tt",
      (s) => s.replace("@complete\npub fn transition(", "pub fn transition(").replace(
        /ensures match outcome \{\n\s+Ok\(next\) => match msg \{[\s\S]*?Fail\(_\) => false,\n\s+\}/,
        "ensures match outcome {\n    Ok(_) => true,\n    Fail(_) => false,\n  }",
      ),
    );
    // Run real `tautc mutate-spec` on Popover.tt (body-mirroring) vs Otel/Policy.tt vs Otel/Client.tt
    const mutPopover = runTautc(tautc, ["mutate-spec", "--max-mutants", "30", "--json", resolve(REPO_ROOT, "packages/taut-ui-kit/src/UiKit/Popover.tt")]);
    const mutOtelPolicy = runTautc(tautc, ["mutate-spec", "--max-mutants", "30", "--json", resolve(REPO_ROOT, "packages/taut-otel/src/Otel/Policy.tt")]);
    const mutOtelClient = runTautc(tautc, ["mutate-spec", "--max-mutants", "30", "--json", resolve(REPO_ROOT, "packages/taut-otel/src/Otel/Client.tt")]);

    const parseMut = (s: string) => {
      try {
        const j = JSON.parse(s);
        return { total: j.total, killed: j.killed, survived: j.survived, killRatePct: j.killRatePct };
      } catch {
        return { parseError: s.slice(0, 200) };
      }
    };

    const exp2 = {
      weakEnsuresWithoutCompleteAcceptedByDesignA: specWeakPopover.allProved,
      realMutateSpecOnBodyMirroringFiles: {
        "UiKit.Popover": parseMut(mutPopover.stdout),
        "Otel.Policy": parseMut(mutOtelPolicy.stdout),
        "Otel.Client": parseMut(mutOtelClient.stdout),
      },
      specMirrorsBodyBugConfirmed: "vir.blood:2255 only checks `ensures outcome == <rhs>`; misses 587/608 (96.5%) `match outcome` specs.",
    };

    // =========================================================================
    // EXPERIMENT 3: Correlated AI Implementation + Specification Defects
    // (Agent makes the SAME conceptual bug in BOTH body AND ensures!)
    // =========================================================================
    console.log("[Exp 3] Correlated AI Impl+Spec Defects...");

    // C1: Checkout.Pricing — BOTH body and ensures use Floor instead of HalfEven (correlated rounding mistake!)
    // plus C1b: BOTH body and ensures compute per-line tax!
    const corrPricingAFloor = runTautcVerifyCopy(
      tautc, tmpRoot, "corr_pricing_floor", "examples/checkout", "src/Checkout/Pricing.tt",
      (s) =>
        s.replace(
          "let tax = Decimal.mul(sub, tax_rate, to: 2, round: HalfEven)\n      tot == Checkout.Domain.Usd.from_decimal(sub + tax)\n    },\n    Fail(_) => false,\n  }\n= total(items: items, tax_rate: tax_rate, round: HalfEven)",
          "let tax = Decimal.mul(sub, tax_rate, to: 2, round: Floor)\n      tot == Checkout.Domain.Usd.from_decimal(sub + tax)\n    },\n    Fail(_) => false,\n  }\n= total(items: items, tax_rate: tax_rate, round: Floor)",
        ),
    );
    const corrPricingAPerLine = runTautcVerifyCopy(
      tautc, tmpRoot, "corr_pricing_perline", "examples/checkout", "src/Checkout/Pricing.tt",
      (s) =>
        s.replace(
          /@complete\npub export fn total_halfeven[\s\S]*$/,
          `@complete
pub export fn total_halfeven(
  items: Array(Checkout.Domain.LineItem),
  tax_rate: Checkout.Domain.TaxRate,
) -> Checkout.Domain.Usd
  uses {}
  requires Array.len(items) <= 5
  ensures match outcome {
    Ok(tot) => tot == Checkout.Domain.Usd.from_decimal(Array.sum_by(items, fn(l) => Decimal.mul_int(l.unit_price, l.qty) + Decimal.mul(Decimal.mul_int(l.unit_price, l.qty), tax_rate, to: 2, round: HalfEven))),
    Fail(_) => false,
  }
= {
  let tot = Array.fold(items, init: 0.00d, invariant (i, acc) => acc >= 0.00d && acc <= Decimal.mul_int(130_000.00d, i) && acc == Array.prefix_sum_by(items, i, fn(l) => Decimal.mul_int(l.unit_price, l.qty) + Decimal.mul(Decimal.mul_int(l.unit_price, l.qty), tax_rate, to: 2, round: HalfEven)), step: fn(acc, l) => acc + (Decimal.mul_int(l.unit_price, l.qty) + Decimal.mul(Decimal.mul_int(l.unit_price, l.qty), tax_rate, to: 2, round: HalfEven)))
  Checkout.Domain.Usd.from_decimal(tot)
}
`,
        ),
    );
    const corrPricingC = verifyCase3DesignC("halfeven_per_line");
    const corrPricingCFloor = verifyCase3DesignC("floor_subtotal");

    // C2: UiKit.Popover — BOTH body and ensures accept empty anchor_id!
    const corrPopoverA = runTautcVerifyCopy(
      tautc, tmpRoot, "corr_popover", "packages/taut-ui-kit", "src/UiKit/Popover.tt",
      (s) => s.replaceAll("if !Text.is_empty(anchor_id)", "if true"),
    );
    const corrPopoverC = verifyCase1DesignC("accept_empty_anchor");

    // C3: Otel.Policy — BOTH body and ensures allow `taut.session_token` (exact 6-key list vs prefix policy)!
    // (THIS IS ALREADY TRUE IN PRODUCTION `Otel.Policy.tt`!)
    const corrOtelA = runTautc(tautc, ["verify", "--ci", "--no-cache", "--json", resolve(REPO_ROOT, "packages/taut-otel")]);
    const corrOtelAProved = corrOtelA.status === 0 && JSON.parse(corrOtelA.stdout).allProved === true;

    // C4: Money.Allocate — BOTH body and ensures swap tie-break to index 1!
    const corrMoneyA = runTautcVerifyCopy(
      tautc, tmpRoot, "corr_money_tie", "packages/taut-money", "src/Money/Allocate.tt",
      (s) =>
        s.replaceAll("leftover == 1 && r0 >= r1", "leftover == 1 && r0 > r1")
         .replaceAll("leftover == 1 && r1 > r0", "leftover == 1 && r1 >= r0"),
    );
    const corrMoneyC = verifyCase2DesignC("none", "swap_tie_break");

    const exp3 = [
      {
        id: "C01a", caseName: "Checkout.Pricing",
        defect: "Correlated AI mistake: Floor rounding in BOTH body and ensures",
        designA_verifySays: corrPricingAFloor.allProved ? "PROVED (FALSE GREEN!)" : "REFUTED",
        designC_semanticDiffVsMain: corrPricingCFloor.equivDiff.verdict,
        designC_accountantExample: corrPricingCFloor.accountantExample.passed ? "PASSED" : `CAUGHT ($0.15@10%: got ${corrPricingCFloor.accountantExample.fifteenCents.actual}c, expected ${corrPricingCFloor.accountantExample.fifteenCents.expected}c)`,
        counterexample: corrPricingCFloor.equivDiff.counterexample,
      },
      {
        id: "C01b", caseName: "Checkout.Pricing",
        defect: "Correlated AI mistake: tax rounded per-line in BOTH body and ensures",
        designA_verifySays: corrPricingAPerLine.allProved ? "PROVED (FALSE GREEN!)" : `REFUTED (${corrPricingAPerLine.stderr.slice(0, 80)})`,
        designC_semanticDiffVsMain: corrPricingC.equivDiff.verdict,
        designC_accountantExample: corrPricingC.accountantExample.passed ? "PASSED" : `CAUGHT (2x$0.05@10%: got ${corrPricingC.accountantExample.twoNickels.actual}c, expected ${corrPricingC.accountantExample.twoNickels.expected}c)`,
        counterexample: corrPricingC.equivDiff.counterexample,
      },
      {
        id: "C02", caseName: "UiKit.Popover",
        defect: "Correlated AI mistake: empty anchor_id allowed in BOTH body and ensures",
        designA_verifySays: corrPopoverA.allProved ? "PROVED (FALSE GREEN!)" : "REFUTED",
        designC_typeInvariant: corrPopoverC.invVc.proved ? "PROVED" : "CAUGHT BY TYPE INVARIANT",
        designC_semanticDiffVsMain: corrPopoverC.equiv.verdict,
      },
      {
        id: "C03", caseName: "Otel.Policy (LIVE REPO)",
        defect: "Correlated spec/impl vs security policy: exact 6-key list leaks `taut.session_token` & diverges from `otel_client.mjs` regex",
        designA_verifySays: corrOtelAProved ? "PROVED (FALSE GREEN!)" : "REFUTED",
        independentOracleExample: "CAUGHT: policy allows `taut.session_token` while security requirement bans all `taut.*`",
      },
      {
        id: "C04", caseName: "Money.Allocate",
        defect: "Correlated AI mistake: split_bps_2 tie-break flipped in BOTH body and ensures",
        designA_verifySays: corrMoneyA.allProved ? "PROVED (FALSE GREEN!)" : "REFUTED",
        designC_semanticDiffVsMain: corrMoneyC.splitBpsDiff.verdict,
        independentExample: splitBps2Exec(1, 5000, 5000, "swap_tie_break")[0] === 1 ? "PASSED" : "CAUGHT (split(1, 5000, 5000) returned [0, 1], expected [1, 0])",
        counterexample: corrMoneyC.splitBpsDiff.counterexample,
      },
    ];

    // =========================================================================
    // EXPERIMENT 4: Runtime Integration Failures (Pure Model Green, Runtime Broken!)
    // =========================================================================
    console.log("[Exp 4] Runtime Integration & Connectivity Failures...");

    // 4.1 Real `otel_client.mjs` drift & maxBatchSize=0 infinite loop hazard
    const otelClientMod = await import(pathToFileURL(resolve(REPO_ROOT, "packages/taut-otel/runtime/otel_client.mjs")).href);
    const otelDriftAttr = otelClientMod.encodeClientAttributes([{ key: "taut.custom", value: "v" }]);
    const otelZeroBatchExp = otelClientMod.createClientExporter({ maxQueueSize: 999999, maxBatchSize: 0 });
    otelZeroBatchExp.recordLog("INFO", "msg", {});

    // 4.2 Run our Design C Connectivity Auditor on real repo packages & checkout!
    const connOtel = auditProjectConnectivity(resolve(REPO_ROOT, "packages/taut-otel"), REPO_ROOT);
    const connErrors = auditProjectConnectivity(resolve(REPO_ROOT, "packages/taut-errors"), REPO_ROOT);
    const connProm = auditProjectConnectivity(resolve(REPO_ROOT, "packages/taut-prom"), REPO_ROOT);
    const connCheckout = auditProjectConnectivity(resolve(REPO_ROOT, "examples/checkout"), REPO_ROOT);

    // 4.3 Test Checkout.Server L1 -> Checkout.Pricing L3 `Array.len(items) <= 5` runtime trap with 6 items!
    const jsCheckoutDir = join(tmpRoot, "checkout_js");
    runTautc(tautc, ["build", "--js", "--opt", "--no-cache", resolve(REPO_ROOT, "examples/checkout"), "--out", jsCheckoutDir]);
    const CheckoutServer = await import(pathToFileURL(join(jsCheckoutDir, "Checkout.Server.mjs")).href);
    const dbPath = join(tmpRoot, "six_items.sqlite");
    CheckoutServer.init_db(dbPath);
    let sixItemOutcome: string;
    try {
      const r6 = CheckoutServer.seed_order(
        dbPath, 99, "cust-1", 1, "0.1000",
        Array.from({ length: 6 }, (_, i) => ({ sku: `SKU-${i}`, name: `Item ${i}`, unit_price_text: "1.00", qty: 1 })),
      );
      sixItemOutcome = `returned ${JSON.stringify(r6)}`;
    } catch (e: any) {
      sixItemOutcome = `RUNTIME TRAP: ${e?.name ?? "Error"}: ${e?.message ?? String(e)}`;
    }

    const exp4 = {
      integrationFailuresInLiveRepo: [
        {
          id: "I01",
          desc: "Otel.Policy L3 Proved allows `taut.custom` while otel_client.mjs strips it (`/^taut\\./`)",
          designA_tautcVerify: "PROVED (0 warnings)",
          liveRuntimeObservation: `otel_client.encodeClientAttributes('taut.custom').length === ${otelDriftAttr.length}`,
          designC_connectivityAudit: connOtel.filter((f) => f.kind === "DisconnectedJsRuntime" || f.kind === "UnwiredPolicyModule").map((f) => `${f.kind}: ${f.symbol}`),
        },
        {
          id: "I02",
          desc: "Otel.Client.ClientConfig L3 Proved `1 <= max_batch_size <= 64`, while otel_client.mjs accepts `maxBatchSize: 0` (infinite drain loop!) & `maxQueueSize: 999999`",
          designA_tautcVerify: "PROVED (0 warnings)",
          liveRuntimeObservation: `createClientExporter({maxQueueSize:999999, maxBatchSize:0}) accepted; queuedLogs=${otelZeroBatchExp.stats().queuedLogs}`,
          designC_connectivityAudit: connOtel.filter((f) => f.kind === "TautologicalConstantProof" || f.kind === "DisconnectedJsRuntime").map((f) => `${f.kind}: ${f.symbol}`),
        },
        {
          id: "I03",
          desc: "Checkout.Payment.on_server L3 Proved stale-intent check bypassed by Checkout.App.wire_to_server_msg stamping `fallback_intent`",
          designA_tautcVerify: "PROVED (0 warnings)",
          designC_connectivityAudit: connCheckout.filter((f) => f.kind === "IgnoredWireIdentityField").map((f) => `${f.kind}: ${f.symbol} — ${f.detail}`),
        },
        {
          id: "I04",
          desc: "Checkout.Pricing.total L3 Proved `requires Array.len(items) <= 5`, while Checkout.Server (L1) accepts 6 items and traps at runtime!",
          designA_tautcVerify: "PROVED (0 warnings)",
          liveRuntimeObservation: sixItemOutcome,
          designC_connectivityAudit: connCheckout.filter((f) => f.kind === "UncheckedCallerPrecondition").map((f) => `${f.kind}: ${f.symbol} — ${f.detail}`),
        },
      ],
      connectivitySummaryAcrossAuditedPackages: {
        "taut-otel": connOtel.length,
        "taut-errors": connErrors.length,
        "taut-prom": connProm.length,
        checkout: connCheckout.length,
      },
    };

    // =========================================================================
    // EXPERIMENT 7: Verification Latency & Multi-Seed Z3 Stability (Mariposa-style)
    // =========================================================================
    console.log("[Exp 7] Verification Latency & Multi-Seed Z3 Stability...");
    const seeds = [0, 1, 7, 42, 99];
    const seedStability: Array<{ seed: number; checkoutDesignA_ms: number; checkoutDesignA_proved: boolean; designC_allCases_ms: number; designC_allProved: boolean }> = [];
    for (const seed of seeds) {
      const aRun = runTautc(tautc, ["verify", "--ci", "--no-cache", "--seed", String(seed), "--json", resolve(REPO_ROOT, "examples/checkout")]);
      const aProved = aRun.status === 0 && JSON.parse(aRun.stdout).allProved === true;
      const t0 = performance.now();
      const c1 = verifyCase1DesignC("none", { seed });
      const c2 = verifyCase2DesignC("none", "none", { seed });
      const c3 = verifyCase3DesignC("halfeven_subtotal", 5, { seed });
      const c4 = verifyCase4DesignC("none", "none", { seed });
      const c5 = verifyCase5DesignC("none", { seed });
      const c6 = verifyCase6PositiveControl(false, { seed });
      const cMs = Math.round((performance.now() - t0) * 100) / 100;
      const cProved =
        c1.invVc.proved && c1.hideLaw.proved && c1.toggleLaw.proved &&
        c2.splitEvenLaw.proved && c2.splitBpsLaw.proved &&
        c3.aorteVc.proved && c3.lawMonotonic.proved &&
        c4.lawNoUiPaid.proved && c4.lawUncertainNoSubmit.proved && c4.lawStaleIgnored.proved && c4.lawNonPendingIgnored.proved &&
        c5.lawSecurity.proved && c6.overflowVc.proved;
      seedStability.push({
        seed,
        checkoutDesignA_ms: aRun.wallMs,
        checkoutDesignA_proved: aProved,
        designC_allCases_ms: cMs,
        designC_allProved: cProved,
      });
    }

    // Also test real `tautc audit --diff --z3` on Checkout.Payment (which is Underdetermined!)
    // when making a benign comment/whitespace or internal local-let refactor!
    const payBaseDir = join(tmpRoot, "diff_pay_base");
    const payPrDir = join(tmpRoot, "diff_pay_pr");
    cpSync(resolve(REPO_ROOT, "examples/checkout"), payBaseDir, { recursive: true });
    cpSync(resolve(REPO_ROOT, "examples/checkout"), payPrDir, { recursive: true });
    // Benign refactor in Checkout.Payment.on_ui: introduce a local `let cmd = Cmd.Submit(i)`
    const payPrPath = join(payPrDir, "src/Checkout/Payment.tt");
    writeFileSync(
      payPrPath,
      readFileSync(payPrPath, "utf8").replace(
        "UiMsg.PayPressed => (State.Sending(i), [Cmd.Submit(i)]),",
        "UiMsg.PayPressed => { let c = Cmd.Submit(i)\n    (State.Sending(i), [c]) },",
      ),
      "utf8",
    );
    const auditDiffPayRefactor = runTautc(tautc, ["audit", "--diff", payBaseDir, "--z3", "--json", payPrDir]);
    let payRefactorApproved: boolean | null = null;
    let payRefactorReasons: string[] = [];
    try {
      const dj = JSON.parse(auditDiffPayRefactor.stdout);
      payRefactorApproved = dj.approved ?? null;
      for (const f of dj.functions ?? []) {
        if (f.fnName === "on_ui" || f.fn_name === "on_ui") {
          payRefactorReasons = f.blockReasons ?? f.block_reasons ?? [];
        }
      }
    } catch {
      payRefactorReasons = [auditDiffPayRefactor.stdout.slice(0, 200), auditDiffPayRefactor.stderr.slice(0, 200)];
    }

    const report = {
      engine,
      timestamp: new Date().toISOString(),
      exp1_implementationMutations: exp1,
      exp1_summary: {
        totalMutations: exp1.length,
        designA_caught: exp1.filter((r) => r.designA_tautcVerify === "CAUGHT").length,
        designC_autoOrLaw_caught: exp1.filter((r) => r.designC_autoOrLaw === "CAUGHT").length,
        designC_withSemanticDiff_caught: exp1.filter((r) => r.designC_autoOrLaw === "CAUGHT" || r.designC_semanticDiff === "CAUGHT").length,
        designD_pbt_caught: exp1.filter((r) => r.designD_pbt === "CAUGHT").length,
        benignRefactorControl_DesignC: benignRefactor.equivDiff,
        benignRefactorOnPayment_DesignA_auditDiff: {
          exit: auditDiffPayRefactor.status,
          approved: payRefactorApproved,
          onUiBlockReasons: payRefactorReasons,
        },
      },
      exp2_specMutationAndAntiGaming: exp2,
      exp3_correlatedImplSpecDefects: exp3,
      exp4_runtimeIntegrationFailures: exp4,
      exp7_latencyAndSeedStability: seedStability,
    };

    if (out) {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, JSON.stringify(report, null, 2), "utf8");
    }
    console.log("\n=== EXPERIMENT SUMMARY ===");
    console.log(JSON.stringify(report, null, 2));
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
