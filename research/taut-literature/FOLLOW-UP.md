# Can an agent replace checkout safely?

**Revised draft · 28 December 2026 · Review together after the final phase**

[Vision](../../VISION.md) · [Current plan](PLAN.md) · [Product assessment](VISION-ASSESSMENT.md) · [Opus and Neon review with experiments](FOLLOW-UP-REVIEW.md)

> Replace the checkout experience. Keep the amount charged and payment recovery behavior unchanged.

An agent should be able to take that one request, iterate on its own and return a change a person can judge in minutes. The reviewer should be able to tell what the customer pays, what happens after a timeout and which decisions still need an owner.

**Start with pricing inside an existing TypeScript app.** Expand to a full React checkout once reviewers can spot a policy change and the compiler reliably enforces the agreed rule.

**[Less is more](../../VISION.md#less-is-more) applies to every milestone.** A rule should have one place to change and protect every place it applies. Keep the words that explain a decision. Remove the repeated work of enforcing it.

## When we come back to this

Read the final phase report alongside the [current correctness plan](PLAN.md#delivery-order). Record the compiler revision, unresolved findings and inconclusive studies. Recheck the [original measurements](VISION-ASSESSMENT.md#local-measurements) and [checkout experiments](FOLLOW-UP-REVIEW.md#what-i-checked). Retire work already covered. Any remaining false proof or incorrect approval takes priority over expanding the product.

Decide together which milestones to take on and which ideas to [explore later](#what-to-explore-later). The [frozen specification](../../SPEC.md) and current phase gates stay unchanged.

## Proposed work

### 1. Test the compiler against the code it accepts

- Start with the [imported fold case](REVIEWS-v2.md#1-the-result-that-changes-the-order). Confirm the test exposes the false proof on the affected compiler.
- Generate small programs with imports, captured values, multiple folds, decimals and pattern alternatives. Include correct contracts and deliberately false ones with known counterexamples. For every valid input in each tiny domain, check the contract against the frozen interpreter’s result. Compare native and frozen verifier verdicts on the same programs using Node and Bun. Save each disagreement and distinguish false proofs from rejected valid programs.
- Give every built-in available at runtime a compiled example that runs on both JavaScript engines. Include valid and malformed inputs for the [JSON price decoder](VISION-ASSESSMENT.md#a-price-decoder-that-builds-and-fails-at-runtime). Reject unsupported operations during compilation.

**Done when** the tests catch the historical failure, no checked execution contradicts a proof on the repaired build, and every advertised runtime operation has a passing example. Record the tested domains, unsupported cases and unresolved discrepancies.

### 2. Make the next edit fast without losing evidence

First fix [the warning lost on a cache hit](FOLLOW-UP-REVIEW.md#faster-verification-can-hide-a-useful-warning). Preserve the verdict, assumptions, unresolved dependencies, proof obligations and whether the contract determines a unique result. Then reuse proofs by module, recheck affected callers and rerun affected pure and simulated tests. Keep live I/O tests uncached.

Generate a searchable, versioned library reference from compiler declarations and the runnable examples in step 1. Distribute it alongside the compiler. Include argument labels, failures, required capabilities and a minimal working call.

**Done when** a leaf edit rechecks only affected modules, a shared contract change reaches every dependent that needs checking, and warm results agree with clean CI on the evidence. Measure cold, unchanged and edited runs on the same project. Give a fresh agent only the shipped tools and docs and see whether it can find a built-in and repair a failing call unaided.

### 3. Ship one readable price rule and test the review experience

Keep the decision visible at the call site.

```taut
let subtotal = Invoice.subtotal(items: items)
let tax = Tax.calculate(on: subtotal, rate: tax_rate, round: HalfEven)
subtotal + tax
```

Put reusable bounds and loop invariants in the helpers. Verify the total against its own contract with the rounding argument visible. Run the generated package alongside the TypeScript implementation on Node and Bun. Keep the accountant’s independent example. Retire a repetitive test only when we can identify the proved property that covers it.

Organize the audit around three questions. What changed? What can we prove stayed the same? What remains open? Preserve the existing approval rules. Distinguish two outcomes a contract *allows* from results *observed* by replaying the same input on both builds. Use the existing checkout samples for an early review pilot.

| Review case | What the reviewer should see |
|---|---|
| Two 5¢ items at 10% tax | Rounding once gives 11¢. Rounding each line gives 10¢. Show the cart and both replayed totals. |
| “Pay Now” becomes “Place order” | The label changed. Both versions dispatch `PayPressed`. Show standing application warnings separately. |
| Retry contract only counts commands | Show two different charge amounts the same contract permits for one input, or state why a concrete example is unavailable. |

**Done when** the readable invoice verifies and independent reviewers can distinguish all three cases and an unchanged control. Record the rule each reviewer cites, time, mistaken approvals and unnecessary blocks. Use the pilot to improve the report before building the full app.

### 4. Cover the whole payment decision with existing Taut contracts

Start with `struct` invariants and `update` postconditions. Prove the initial state satisfies the invariant and every allowed transition preserves it. Relate the previous state, input message, new state and outgoing commands. [One shared rule caught four incorrect implementations](FOLLOW-UP-REVIEW.md#one-rule-can-cover-every-outgoing-charge) in the review.

- **First charge.** A valid payment request must issue exactly one command. Check its amount against the incoming cart total and its key against the operation being started. The outgoing command and pending state can agree and still both be wrong.
- **Retry.** Reuse the original operation key and payment payload. Reject duplicate independent charges while one is pending. Ignore stale replies.
- **Confirmation.** Separate UI requests from validated server results. Only a matching success can confirm an order. Preserve the paid amount and distinguish a decline from an unknown result.
- **Recovery.** Give every unresolved state a route to reconciliation or explicit human review, including [retry exhaustion](FOLLOW-UP-REVIEW.md#recovery-can-stop-even-when-every-step-follows-its-contract). A timeout alone cannot establish a decline. Showing a recovery path exists leaves eventual progress open.

**Done when** the intended transitions verify and each seeded fault fails the relevant check. Change the key, amount, order identity, confirmation source and decline handling independently. Include a case that changes the amount in both the state and the command. Report any surviving fault as an open decision and resolve payment-critical gaps before proceeding.

### 5. Make recovery survive a crash or deployment

**Build the library around one service call.** Support versioned package dependencies. Use working layer bindings or explicit service parameters so the same code can run against a local HTTP server or test doubles with a controllable clock. Allow the app to supply its database client. Follow Effect’s example with consistent typed failures, deadlines, cancellation, cleanup and tracing. Add the text, collection, configuration and logging operations the call uses. Exercise valid data, malformed JSON, a server error, cancellation and a simulated deadline on Node and Bun. Keep unused services and UI code out of the invoice bundle.

**Verify the server’s decision separately.** Define how the provider scopes keys, how long it remembers them, whether it records declines and what happens if parameters change. Prove that a pure decision function requests a charge only for a new operation, returns a stored result for a settled duplicate, rejects conflicting reuse and requests reconciliation for an unresolved attempt. Have the server atomically reserve and persist the operation before sending it. Test the storage and provider assumptions separately.

**Explore the compiled machine first.** Run the generated JavaScript with a small model of two tabs, the server, storage and the provider. Vary reply order, loss, duplicates, restarts, key expiry and provider assumptions. Compare with the [repaired simulator](PLAN.md#timers-and-bounded-exploration). Save bounds, outcomes, stopping reasons and replayable traces. Include a deliberately broken deduplication control to show that the experiment can detect a duplicate charge.

**Done when** the React checkout recovers in a real browser through HTTP, durable storage and a sandbox provider. Replay failure traces from the explorer. Interrupt checkout between saving, sending, charging and receiving the reply. Reload, restore validated state and reconcile. Check the provider and database for a single charge in the successful case. Require every confirmed order to have its own matching charge. Repeat with an old client against a new server and with saved state restored after deployment.

### 6. Replace the interface and compare the results

First have a fresh agent rewrite the React checkout. Then try a small Solid adapter over the exported machine, keeping pricing, order state, protocol and recovery tests unchanged. Record the adapter code and any business rule that had to move.

Compare with strict TypeScript, Effect and Zod on unseen tasks using the same models, time budgets, requirements and hidden cases. Include a clean redesign, an accidental pricing change, an authorized price revision, interrupted payments and a genuinely undecided policy where asking the owner is correct.

## How we decide what to ship

Agree on thresholds before scoring. The proposed review target is **five minutes to reach the right decision and explain the controlling rule**. Set a maximum false-approval rate as well as a time target. Keep this comparison separate from the [human-audit study](PLAN.md#5-test-the-human-audit-thesis) and [frontend gates](../../SPEC.md#L410).

| Question | Evidence |
|---|---|
| Can an agent finish from one request? | Hidden failures, total time, repair attempts, unnecessary interventions and appropriate policy questions |
| Can a person judge the change? | Correct explanations, review time, false approvals, unnecessary blocks and assumptions missed |
| Does less code cover more behavior? | For equivalent behavior and guarantees, count maintained lines including helpers, proof annotations, tests and bindings. Change the minimum payment and count the places edited across the form, request validation and service. Check that reviewers can still find the rule. |
| What does verification cost? | Additional defects caught, time spent on proofs and feedback latency after an edit |
| What does the user experience? | Compressed bundle size, startup and interaction latency, server latency, throughput and memory at equivalent load |

Expand toward full-stack use if payment behavior holds, agents match or beat TypeScript on completion and time, and reviewers make better decisions within the agreed limits. If the benefit is concentrated in pricing and state transitions, ship those modules first. For mixed results, choose the smallest follow-up experiment that could change the decision.

## What to explore later

Keep [source proofs, bounded simulations, model checks and live tests](../../SPEC.md#L264) distinct in every report. Show assumptions and unresolved claims. A passing simulation or model check cannot authorize removal of runtime checks.

| Revisit when… | First experiment |
|---|---|
| Existing contracts make the same transition rule hard to express or review | Prototype dedicated **machine invariant syntax** on the checkout rules. Compare repeated code and reviewer accuracy with step 4. |
| The compiled explorer leaves a distributed failure or progress question open | Write a small external **TLA+ model**. Run [TLC](https://lamport.azurewebsites.net/tla/tools.html) on the same two-tab and recovery cases. Replay traces against the sandbox. Consider automatic TLA+ generation only if the model adds coverage and corresponding transitions agree with the application. |
| The product needs an eventual outcome guarantee | Try **temporal contracts** in the external model first. State assumptions about provider replies, delivery and fair scheduling. Reach a pending state, then remove an assumption and look for an execution that stays pending forever. |
| We need independent evidence about solver answers | Compare Z3 and cvc5 on the same supported obligations. Record disagreements, unsupported inputs and unknowns. If needed, try **proof certificates** for arithmetic with an independent checker that rejects corrupted or mismatched proofs. Both solvers can agree on a mistranslated rule. |
| We can connect a formal rule directly to the production verifier | Use **Coq (Rocq)** to formalize callback evaluation across modules, starting with the [imported fold](REVIEWS-v2.md#1-the-result-that-changes-the-order). Compare an executable model or extracted checker with the compiler and document what remains trusted. |
| Module-level reuse leaves measured delays | Try **per-function proof reuse** on the slowest real edits and repeat the evidence checks from step 2. |
| Multiple services need the same integration code | Extract reusable **library packages** for the repeated work. Check that applications pay only for the features they import. |
| The Solid adapter forces duplicate application rules or misses lifecycle guarantees | Prototype a dedicated **Solid renderer** and rerun the same recovery tests before committing to a second UI implementation. |
| A real workload misses an agreed JavaScript performance target | Profile the generated code first. Evaluate **additional backends** only if the workload can use them and a prototype improves the measured outcome. |
