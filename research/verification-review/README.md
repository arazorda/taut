# What a proof should buy in Taut

Decision memo from the [Astra](astra/README.md), [Neon](neon/REPORT.md) and [Opus](opus56/REPORT.md) studies. Research only. The frozen spec, compiler, packages and tests are unchanged.

**Retire the module level as a goal for authors. Change the approval rule first.** A handwritten proof earns its cost if it rules out a consequential failure that realistic tests leave open, or replaces more test and review work than it adds. Ask which failure it protects against, where that failure is observable, and which test can go away. An agent should be able to answer in one sentence.

## Why a popover ended up at L3

The [reviewer](../../compiler/pkg/taut_verify/src/audit_diff.blood#L813) rewards both a fully determined output and the literal L3 label. A complete Tabs proof at L2 caught the broken wrap. Review blocked an equivalent rewrite solely for `LevelNotL3`. It also [blocked Payment compared with itself](astra/evidence/extra.jsonl) for three underdetermined functions. [Tests](../../compiler/tests/diff_gate1_std_spa.ts#L424) pin level spelling. The easy way to satisfy those incentives is to write the implementation twice. This explains the pressure on an agent. We have no transcript establishing the original author's motive.

In the Gate 5 consumer, [click and native toggle](../../packages/taut-ui-kit/src/UiKit/Popover.tt#L116) both invert the same state. Two independent browser runs saw the panel open while `aria-expanded` said false. In [one trace](opus56/experiments/results/popover_shipped.json), the attribute disagreed with visibility at three of six observations. Chromium's accessibility tree still reflected actual visibility. The [native-only variant](opus56/experiments/results/popover_stateless.json) worked without a second state machine. Use it for uncontrolled popovers. Keep a browser test for activation and dismissal. If an app needs controlled state, consume observed visibility explicitly.

## Three different jobs for the language

| Question | Evidence to ask for | Work it can replace |
|---|---|---|
| Can this operation fail on an allowed input? | Generate checks from types, invariants and operations. Show any runtime guards or outstanding obligations. | Repetitive bounds and arithmetic scaffolding |
| Did a refactor change observable behavior? | Compare old and new pure code over the same valid inputs, including failures. Return a replayable difference, proved equivalence or unknown. | A complete second implementation written to get a refactor approved |
| Is this the intended behavior? | An independent rule or example at the point where the decision is made. Run the rule as a property test and try to prove the same expression. | Duplicate cases covered by that claim in the same execution layer |

Keep explicit summaries for callers. Opus's [helper chain](opus56/REPORT.md#27-the-memory-failure) exhausted the experiment's memory cap at 21 calls. A cross-module summary let it prove in 0.2 seconds. Inlining everything has a real cost. A summary used to bound solver work carries no special authority about what the product should do.

**Tabs earns a short proof.** A stall at index 511 of 513 survived safety checks and six small examples. Both a cyclic rule and a 500,500-state sweep found it. The [native rule](astra/README.md#tabs-and-the-cost-of-protecting-a-change) added 113 non-whitespace characters against the safety-only version. The [test loop](astra/evidence/sample.mjs) added 219 excluding its import and stopped at count 1,000. The proof covers larger legal counts. Drop redundant pure wrap examples once the proof is required. Keep keyboard, rendering and backend checks.

**Money earns a different proof.** The [public split](../../packages/taut-money/src/Money/Allocate.tt#L200) promises an upper bound on length. Returning an empty array or [pushing −999 into every slot](neon/REPORT.md#L96) can pass verification. The internal counter can be correct while the array is wrong. State length, conservation, fairness and remainder order over the returned array. Keep independent property tests until those obligations are actually discharged. The Opus prototype only tested its money rules.

## A new experiment joining the three studies

Astra found a saved sequence could be reset before recovery. Neon noticed [the app attaches the request intent to a reply](../../examples/checkout/src/Checkout/App.tt#L47). Opus studied rules over entire runs. Together they raise a narrower question. Can a receipt for another order make the current one look paid?

I built the checkout app from `464088f` with four internal functions exported in a temporary copy. Starting from an uncertain order, I requested status and supplied typed replies. [Node and Bun agreed](replies.jsonl).

| Input while waiting for order 1, version 1 | Observed state |
|---|---|
| Matching acceptance | Paid |
| Same order and version, canonical key from another tab | Paid |
| Acceptance for order 2 through the adapter | Paid |
| Acceptance for version 2 through the adapter | Paid |
| Acceptance tagged with order 2 directly at the machine | Sending, unchanged |
| Unknown status through the adapter | Uncertain |

The adapter erases the distinction before the verified machine gets a vote. These are synthetic inputs after decoding. The experiment does not show that the server emits a mismatched response or that money moved. A blanket equality check on the attempt would also be suspect. The [two-tab test](../../examples/checkout/test/Checkout.test.ts#L1109) explicitly requires tab B to recover tab A's canonical key. The [wire response](../../examples/checkout/test/Checkout.test.ts#L479) carries that key.

I tested one candidate policy in scratch code. **A terminal reply must concern the requested order and version.** Other replies become uncertain. This policy still needs a decision about authenticated canonical attempts and amounts.

| Implementation under the same claim | Full mapping function in isolation | Smaller function taking any decoded reply |
|---|---|---|
| No guard, order only, or version only | Refuted | Refuted |
| Check both fields | Unknown | Proved |
| Always return unknown, even for valid receipts | Unknown | Proved |

The full function reported an unmodeled expression. An individual passing condition cannot override that status. The smaller function proves the narrow claim, even in the deliberately broken last row. **Keep one positive example that recovers a valid receipt from a second tab.** It catches a failure the proof permits. Proving the smaller function also leaves the caller responsible for passing the original record and using the result.

[Replay script](replay-replies.sh) · [Runtime inputs](replay-replies.mjs) · [Proof variants](check-replies.py) · [Results](replies.jsonl). From the repository root, use a native compiler built against the study snapshot and run `TAUTC=/absolute/path/to/tautc bash research/verification-review/replay-replies.sh`. It uses temporary copies and compares both engines.

## What the numbers justify

- Recounting the [Opus matrix](opus56/experiments/results/matrix.json), today's contracts caught 20 of 20 implementation-only edits and 1 of 13 cases where code and contract shared a mistake. Requirement-based properties flagged all 41 cases. Those include two existing behaviors and two runtime invariant failures. The [runner](opus56/experiments/matrix.ts#L52) explicitly credits one proposed result, A-W6. The study does not establish superior detection over well-written property tests.
- Neon's [14 cases](neon/experiments/run_experiments.ts#L466) combine equivalence checks, targeted laws and a synthetic overflow control whose current-compiler outcome is assigned in the harness. The [timing](neon/REPORT.md#L415) compares 439 obligations with 14 focused ones. It supports trying the approach. It cannot predict a compiler speedup.
- A simultaneous rule and code change can pass verification. Today's [change reviewer](astra/evidence/change.jsonl) held the pricing case. Preserve review of changed intent. Equivalence also preserves any mistake already in the baseline.

## Smallest next decision

Run a **shadow comparison on pure refactors** before changing syntax or approval. Start with Tabs and pricing. Compare the actual old and new compiler representations, retaining today's checks for changed domains, dependencies, assumptions and policies. Feed it identical code, a harmless rewrite, a rare behavior change, an intentional policy edit and an unchanged wrong baseline. It must distinguish equivalence, a replayable difference and unknown. A policy edit still requires review. An unchanged wrong baseline still needs an independent requirement.

Separately, try **one executable claim** on the payment boundary above. Use the same source for generated tests and proof. Keep required proofs fail-closed. Test against held-out mistakes and a property-test implementation with the same requirements. Count all maintained code, helpers, fixtures, remaining integration tests and edits for a requirement change. Adopt the feature only if it closes a meaningful gap or removes work at equal coverage. If neither happens, keep the tests.

That gives a concrete reason to retire mandatory levels without deleting useful contracts, weakening review or introducing another quota for agents to meet.
