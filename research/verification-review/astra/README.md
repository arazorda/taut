# What should a Taut proof buy?

Independent design study • Astra • 30 December 2026 • source snapshot `464088f24fc444c5b9a942922d546efc37a22b6b`

**Move verification decisions from modules to specific claims. Start with the change reviewer.** A programmer who wants to refactor a function without changing its behavior should be able to ask the compiler to compare it with the approved version. Today the easiest way to earn that assurance is often to describe its entire behavior a second time.

Keep a handwritten rule when someone can say what would go wrong without it. Infer safety obligations from operations and types. For a pure refactor, try to prove the old and new results agree. For a new business decision, keep an independent example or law. For browser events, observe the browser.

[Proposed semantics and rollout](proposal.md) · [Research basis](prior-art.md) · [Study protocol](protocol.md) · [Reproduction and scope](methods.md)

## Three results that changed my recommendation

1. **Deleting L3 would leave the incentive intact.** In the native compiler, changing only the Tabs header to L2 preserved the complete proof and still caught a broken wrap. A harmless rewrite then failed change review for exactly one reason, `LevelNotL3`. A separate comparison of Checkout.Payment with itself reported `UnderdeterminedBodyChange` for three functions. [Raw audit comparisons](evidence/extra.jsonl)
2. **Safety alone is too weak even for Tabs.** It accepted a stalled tab at index 511. Six ordinary small examples missed it. A one-line cyclic rule and an automatically generated comparison to the old implementation both found it. A full test over the 500,500 states through count 1,000 also found it. The public state type permits larger counts. [Phase 0 and compiled replay](evidence/replay-node.jsonl)
3. **More valuable proofs need a better boundary.** A payment recovery mutation replaced the saved sequence with zero. Verification passed. A smaller redesign protected the whole intent, until I moved that assignment one call earlier. The second redesign covered the original order record at almost exactly today's cost. [Payment experiments](evidence/identity.jsonl)

These are selected counterexamples. They establish which failures are possible. They do not estimate how often they happen.

## 1. The review rule explains the authoring pattern

[The charter](../../../SPEC.md#11-core-thesis) prices writing as nearly free. [The vision](../../../VISION.md#less-is-more) makes every line someone has to review a cost. The flagship transfer example gives the agent a complete ordered decision tree in the contract and repeats it in the body. The counter template then demonstrates an L3 module containing an ordinary view. The [frozen audit policy](../../../SPEC.md#45-anti-gaming-defenses--exact-taut-audit---diff-algorithm) rewards a unique outcome, and the shipped [audit implementation](../../../compiler/pkg/taut_verify/src/audit_diff.blood#L813) checks both determinacy and the literal level. The [Gate 1 tests](../../../compiler/tests/diff_gate1_std_spa.ts#L424) even assert the level spelling.

This is a plausible explanation of incentives. No original author transcript establishes why the Popover author made that choice. The counter and L3 standard UI helpers predate Popover (`260509e`). The shipped agent skill (`237f1e7`) followed it.

The existing defense against duplication misses common syntax. In this run the [UI and telemetry reports](evidence/commerce.jsonl) flagged **zero of 36** and **zero of 23** functions as mirroring their bodies. The [checker](../../../compiler/pkg/taut_verify/src/vir.blood#L2247) looks for an equality with `outcome` on the left. In the common `ensures match outcome` form, a nonmatch can become `hasIndependentEnsures: true`. The [rare-case report](evidence/law_rare.json) shows the field. Syntactic dissimilarity cannot establish independent intent. A lint could suggest a simplification. It should never certify independence.

## 2. A real defect outside the proof

[UiKit.Popover](../../../packages/taut-ui-kit/src/UiKit/Popover.tt#L116) sends the same message from click and native toggle. The Gate 5 consumer treats that message as an instruction to invert its model. Its [browser assertion](../../../compiler/tests/diff_gate5_packages.ts#L927) checks attributes at rest.

I compiled that consumer and exercised the actual trigger in headless Chromium. Each cell gives **native visibility / explicit aria-expanded** after the events settled.

| Wiring | Click to open | Native hidePopover() | UI package verified |
|---|---|---|---|
| Shipped click + toggle | open / false | closed / true | yes |
| Click only | open / true | closed / true | yes |
| Toggle only | open / true | closed / false | yes |

[Browser events and state](evidence/popover-node.jsonl) • [Harness](popover.ts)

The first click produces two notifications for one state change. The proof checks a single abstract transition. It has no premise about how many messages the DOM delivers. The click-only control shows why a happy-path click test is insufficient. The test establishes an attribute mismatch, not what any particular assistive technology announces.

For a native uncontrolled popover, let the platform own visibility. Where application state is needed, map an observed open/closed value to an idempotent assignment. A toggle-only inversion worked on this trace. It remains sensitive to missed, repeated or coalesced notifications. Retain a browser assertion covering open and dismissal, then extend it to rapid activation, Escape and reconnect before adopting a fix. No production patch was made.

The same distinction applies to [Otel.Client](../../../packages/taut-otel/src/Otel/Client.tt#L53). I added a listener only to an in-memory copy of the real exporter. The verified Taut input stayed byte-identical. The recording host observed an extra `beforeunload`. The existing [host assertion](../../../compiler/tests/diff_rfc2_taut_otel.ts#L900) tests the relevant behavior. Keep it. A constant Boolean can document policy but provides no evidence about registration. The historical fix `0673aff` also changed real exporter behavior by replacing a dirty bit with generation tracking during an in-flight flush. That distinct failure requires a schedule or a model tied to the implementation.

## 3. Where the proof is worth keeping

### Tabs and the cost of protecting a change

I extracted [next_tab and its public invariant](../../../packages/taut-ui-kit/src/UiKit/Tabs.tt#L10) and added an export for replay. Count must be positive and the active index in range. This lets us specify the whole behavior using existing syntax.

```taut
ensures match outcome {
  Ok(n) => n.count == state.count && n.active == (state.active + 1) % state.count,
  Fail(_) => false,
}
```

The stock verifier proved this complete, including arithmetic safety, and refuted the stalled wrap and rare stall. This is the simplest immediate improvement. I would revise my earlier recommendation to downgrade Tabs indiscriminately.

| Matched isolated module | Handwritten characters | Invalid index | Stuck at end | Rare stall |
|---|---:|---|---|---|
| Existing complete contract | 477 | caught | caught | caught |
| Level change alone | 477 | — | caught | — |
| Invariant and safety only | 292 | caught | missed | missed |
| Existing syntax, modulo rule | 405 | — | caught | caught |
| Proposed success law, alternative arithmetic | 394 | caught | caught | caught |
| Level-free body plus generated old/new check | 285 | caught | caught | caught |

A dash means unmeasured. Counts include the type, function, module and body, exclude whitespace and comments, and omit common harnesses. The last row requires an accepted baseline and compiler work. It cannot establish a new requirement. The two shorter law forms use different arithmetic so their difference cannot be attributed to syntax alone. [Cases](evidence/tabs.jsonl) · [Modulo control](evidence/extra.jsonl) · [Generated comparisons](evidence/change.jsonl)

For the proposed success law I used a disjunction of two possible successors. Exactly one is legal under the return invariant. The alternative was deliberately different from both the implementation's branch and the test's modulo. With the index-511 mutation, the compiler's [actual SMT stream](evidence/rare.smt2) yielded [active 511, count 513](evidence/rare-model.txt). The original returns 512. The mutant returns 511 in the reference interpreter and emitted JS. The native verification JSON names the failed clause but omits those argument values in this case. The experiment recovered them from Z3.

**What if the same agent changes both sides?** A matching wrong wrap rule passed verification with full determinacy. Weakening the contract to preserve only count also passed, including with the bad body. Existing semantic audit correctly [blocked the joint edit](evidence/audit_joint.json) and [identified weakening](evidence/audit_weak.json). The proposed law has the same weakness if edited together with the body. The generated comparison found the behavior change without a handwritten law. It accepted two identical wrong implementations and flagged an intentionally requested change to stop at the last tab. It proves preservation. It cannot decide whether wrapping is desirable.

The built-in mutator reported 5 of 5 eligible mutations caught with either full or concise relational contracts, and 4 of 5 with safety alone. The survivor always selected zero. [The generator](../../../compiler/pkg/taut_verify/src/mutate.blood#L110) mutates executable bodies. A perfect score here leaves correlated contract errors unexamined. I seeded those separately.

**Can it actually be cheaper than a test?** In a follow-up with the formula held fixed, [proposed source](evidence/concise.proposed) totals 363 characters. The safety-only body without a level is 285. That makes the incremental rule 78. A [standalone loop](evidence/sample.mjs) for exactly those 500,500 states is 219 beyond its import, or 269 including it. The native complete modulo version adds 113 over the native safety-only version. A library test helper could make a call shorter. Neither proof checks the emitted JavaScript facade, and the shorter prototype omits the complete-outcome audit. [Counts and five repeats](evidence/cost.jsonl)

**Test retirement.** If the cyclic rule is protected, remove examples whose entire purpose is to check successor arithmetic on valid states. Keep the keyboard-to-message and rendered focus test, plus independent boundary and backend checks. On a fresh component with no such rule, a simple test might be cheaper. The remaining markup and the actual role of the test decide that trade.

### Payment recovery and the missing field

The [machine](../../../examples/checkout/src/Checkout/Payment.tt#L162) promises that pending recovery enters uncertainty. A status request must look up the original attempt. The [caller](../../../examples/checkout/src/Checkout/App.tt#L86) copies the sequence from the server bootstrap. Its [effect handler](../../../examples/checkout/src/Checkout/App.tt#L159) sends the sequence found in the command.

I supplied sequence 7 and changed only the initial key constructor to use zero. The emitted app logic entered Uncertain as promised, produced no initial commands, and then requested **LookUp(0)**. Verification passed. The existing transition rules faithfully preserved the wrong identity. An added `state_intent(state: res.0).attempt.seq == flags.op_seq` caught the mutation. This is a seeded defect. The original returned 7.

Two other mutations show why the transition proofs should stay. Replacing lookup with submit was refuted by `on_ui`. Inverting the stale-reply guard for Uncertain made the emitted state Paid after an unrelated acceptance. That was refuted by `on_server`. All three original functions report Proved with Underdetermined outcomes. A useful safety property does not require knowing every output field.

| Input and rule | Definition | Changed caller | Total | What broke |
|---|---:|---:|---:|---|
| Existing flat flags | 856 | 171 | 1,027 | Reset to zero passed |
| Intent as input, exact conditional | 389 | 253 | 642 | Duplicated the state choice, assembly moved outside proof |
| Intent as input, preserve intent and check phase | 492 | 253 | 745 | Internal corruption refuted, caller reset passed |
| Original order record plus parsed amount and recovery flag | 929 | 89 | 1,018 | Reset during conversion refuted |

[Source generator with all variants](identity.py) · [Proof reports](evidence/identity.jsonl) · [Boundary replay](evidence/replay-node.jsonl)

The last design protects the order, version, install ID, sequence and supplied amount from the accepted record through construction. This result says nothing about whether the server supplied the right order, how malformed amounts should be handled or whether the caller computed the correct recovery flag. The prototype changes an exported shape. It is a design experiment, not a compatible upgrade. The 9-character difference is negligible. **The gain is a stronger property at comparable size.** For a production design, keep the wire DTO at the boundary and prove the conversion to a smaller intent there.

The current audit stopped the reset patch, too. It also stopped an identical pair, with the same underdetermination reasons. An automatic hold is valuable insurance. It does not identify the bad sequence. A useful diagnostic would show the input attempt and the command attempt side by side.

### Tax and the difference between a rule and an example

The server explicitly chooses [HalfEven](../../../examples/checkout/src/Checkout/Server.tt#L318). [Pricing](../../../examples/checkout/src/Checkout/Pricing.tt) defines the subtotal via a fold, proves it against a sum, and repeats the rounding decision across the contract, implementation and convenience wrapper.

I compared the two emitted pricing entries against Phase 0's exact BigInt reference. Inputs were all 10,000 ordered pairs of prices from 1 to 100 cents, each quantity one, tax 10%. The original matched throughout.

| Change | Native verification | Wrong totals |
|---|---|---:|
| HalfEven branch floors in body only | Refuted | 4,500 |
| Change contracts and implementation together to floor | Proved, Complete | 4,500 |
| Round each line and add using unmodified exported pricing | Individual calls still conform | 2,550 |

The last case changes composition at the caller. It does not rewrite or verify a per-line Taut implementation. Existing semantic audit classified the jointly changed pricing contracts as Incomparable. [Audit results](evidence/change.jsonl)

Keep these independent acceptance examples. Each distinguishes a different decision at 10%.

| Input | Expected total | What it protects |
|---|---:|---|
| 5¢ + 5¢ | 11¢ | Once per subtotal. Both rounding modes pass this example |
| 15¢ | 17¢ | Tie rounds upward to even, catches floor |
| 25¢ | 27¢ | Tie rounds downward to even, catches always rounding ties up |

The accountant's example in [VISION](../../../VISION.md#code-i-can-read-like-prose) is indispensable but insufficient. The choice of tie policy and the choice of rounding site are separate decisions. Keep a small example for each, the proof that the fold computes the bounded sum, and the backend conformance suite. Do not ask an agent to duplicate every rounding branch as a way of approving a refactor.

## 4. What the evidence supports

The counterexample to blanket L3 is real. The counterexample to blanket removal is real too. The strongest design separates three questions.

| Question | Appropriate evidence |
|---|---|
| Can this operation fail on an allowed input? | Inferred obligations, explicit domains, checks at unproved boundaries |
| Does this code keep the promise someone actually made? | Independent relation, type restriction, example or observed integration behavior |
| Did this edit change the previous behavior? | Comparison to approved code or equivalent complete contracts, subject to the same trust checks |

A function can answer one, two or all three. None answers the other two by implication.

**Decision.** Prototype behavioral comparison in shadow mode before changing source syntax. Keep today's contracts and approval protections while measuring. Separately fix the Popover interaction and add a recovery identity requirement through reviewed changes. For new source, aim to make assurance levels unnecessary to write. The current data do not justify deleting the legacy modes or turning all safety failures into runtime checks.

No existing tests were deleted. The experiments support replacing duplicate arithmetic examples under stated conditions. They do not establish a net reduction in human review time or total maintenance across an entire app.
