# Taut compiler correctness and product validation plan

**Final plan · 28 December 2026 · Implementation pending · [SPEC v3.3](../../SPEC.md)**

**First, stop the verifier from proving a false contract when a fold uses an imported specification helper.** In the [reproduced case](REVIEWS-v2.md#1-the-result-that-changes-the-order), a singleton produces 7 and one postcondition requires 2. Moving the helper into the caller’s module changes the verdict. A proof obtained this way can reach a verified build. The reviews did not demonstrate an incorrectly removed guard.

This plan supersedes the sequencing in [Draft 2](PROPOSAL.md). The [32 findings and 76 sources](PROPOSAL.md#findings-from-all-32-searches), [original experiments](README.md), [first review](REVIEWS.md) and [second review](REVIEWS-v2.md) remain the evidence record. The decisions below govern this work. They leave the frozen language, assurance levels and phase gates unchanged.

## Delivery order

| Order | Work | Completion test |
|---|---|---|
| 1 | Stop false proofs | Both module layouts reject the contradictory case. No stale proof, audit decision or verified build can accept it. |
| 2 | Restore valid proofs | Repeated sums, multiple folds and invoices agree with the frozen verifier. Every known discrepancy has a recorded disposition. |
| 3 | Correct audit decisions and diagnostics | Contract dependencies, wire rules and proof consumers agree on the action required. Diagnostics identify the actual evidence. |
| 4 | Validate simulation and generated code | The bounded scheduler covers the reference outcomes. Checked and optimized execution agree with the operational oracle. |
| 5 | Test the human-audit thesis | Independent examples earn a timed study only if they improve detection on unseen work at an acceptable cost. |

Start with 1. Once its regression tests are in place, audit work in 3 can begin independently. Complete the soundness repair before expanding proof coverage in 2. Within 4, do the timer work first if only one engineer is available. Prepare fresh policies for 5 in parallel. Keep unresolved compiler discrepancies out of scored human tasks and report the exclusions. Any newly confirmed false proof, incorrect project approval or unjustified check removal takes precedence over this order.

## 1. Stop false proofs

**First change set.** Extend [the verifier suite](../../compiler/tests/diff_verify.ts#L891) with the four local/imported cases below. Run them against the pre-change binary and save the baseline before editing [sum registration](../../compiler/pkg/taut_verify/src/vcgen.blood#L2094) or [fold induction](../../compiler/pkg/taut_verify/src/vcgen.blood#L2985). Preserve the original fixture layout, including unrelated declarations, alongside the smallest equivalent case. Capture full source in the suite so subsequent runs need no temporary review files.

| Fixture | Required outcome |
|---|---|
| Inconsistent fold, local helper | Retain the failed invariant or postcondition and refuse verified output. |
| Same fold, imported helper | Require the same rejection. The module boundary cannot turn it into a proof. |
| Consistent fold, local helper | Check the result against the mathematical count and the frozen program verdict. |
| Same consistent fold, imported helper | Require identical behavior, proof classification and dependency handling for this equivalent move. |

1. Trace the defining module, resolved symbols, argument and result types, captured values and active path from each callback to the emitted verification conditions. Evaluate the body in its defining context. Preserve the values bound at each call. A source spelling, local expression index or raw type identifier alone cannot identify the computation.
2. Keep value sharing separate from well-definedness. Test the same helper under different offsets, similarly named private helpers with different meanings, [distinct bindings and zero prefixes](../../phase0/0b-verify/tests/verify_cores.test.ts#L1631), [checked nominal conversion](../../phase0/0b-verify/tests/verify_cores.test.ts#L1750) and [different preconditions](../../phase0/0b-verify/tests/audit_diff.test.ts#L655). Assert the specific failed obligation or audit relation. Preserve valid, unrelated proofs.
3. If the verifier cannot resolve a use, withhold bare proof for the affected function and propagate the evidence to its callers. Keep checks in place. Record unsupported reasoning as unknown and expose solver errors distinctly. A compiler trap, blanket refusal of imported functions or generic unknown on every case fails this milestone.
4. Invalidate pre-fix proof and dependent code-generation entries through the [compiler cache version](../../compiler/pkg/taut_cache/src/fingerprints.blood#L13). Seed a cache with the prior build, then compare the repaired build using that cache, a cold cache, a warm cache and clean CI. Check verification, lock evidence, semantic audit, verified build eligibility and emitted guards. Never rewrite the approved lockfile to make a difference disappear.

**Exit.** Both contradictory cases must be refuted on the relevant obligation, remain ineligible for automatic approval and fail verified compilation. Run the imported helper with runtime contract checks to verify the reported runtime failure independently. Record any bounds trap separately. If a narrow containment change has to land before the full repair, label it containment and leave this milestone open.

### Handling an oracle disagreement

The reviewed [frozen program verifier](../../phase0/0b-verify/src/vcgen.ts#L7921) refuted both consistent controls. Native verification proved the local one. The expected runtime value and the verifier’s ability to establish it are separate assertions.

- Use Phase 0A for execution and Phase 0B for verification. Use `verifyProgram` for the entire module graph. Compare the same input, declarations, paths and solver settings on both engines.
- Reduce remaining disagreements to the first divergent obligation. Record source, expected mathematical result, concrete replay, native and frozen verdicts, and the corresponding formulas. Fix mismatched inputs or native translation first.
- If the frozen implementation still conflicts with a required guarantee, keep that parity check open and bring the reduced case to the project owner for a documented resolution. Do not change the oracle, silently exclude the case, manufacture a refutation or count a stronger native verdict as parity. Independent work can continue. A release cannot claim the affected gate passed while the discrepancy remains.

## 2. Restore valid proofs

Deliver in three independently testable changes. Re-run the negative controls from 1 after each.

| Change | Tests and required evidence |
|---|---|
| Callback identity | Prove the [repeated-sum identities](REVIEWS.md#a-false-refutation-can-be-reproduced-without-an-invoice), including captured offsets and literal-rate decimal multiplication. Compare equal preconditions across function calls. Distinguish bare rounding constructors, captures and nominal types. Check equivalent self-comparisons for eligible complete functions. |
| Prefix and fold reasoning | Associate each base, step and final equality with its active array, count, captures and path. Compare with [frozen prefix handling](../../phase0/0b-verify/src/vcgen.ts#L6032). Run [both two-fold cases](REVIEWS-v2.md#two-folds-expose-more-than-an-array-type-mismatch) and the second-count controls. Require valid solver input and proved results. The mixed-type case failed eight obligations and the same-type case failed two. Filtering by type alone leaves work outstanding. |
| Invoice policy matrix | Exercise subtotal and per-line rounding with both half-even and ceiling. Use single 5¢ and 15¢ lines, two 5¢ lines, empty inputs, permitted maxima and a non-10% rate. Include the literal-rate control. Reduce any remaining bounds, prefix and equality failures independently. |

For two 5¢ lines at 10%, expect 1¢ for either subtotal policy, 0¢ for per-line half-even and 2¢ for per-line ceiling. A single 5¢ line distinguishes the two subtotal policies. Keep implementation-only changes under the original contract refuted. Internally consistent policy variants must prove against their own contracts and still trigger review against the original for the correct semantic reason.

Re-run [the four-case replay](replay.py) on Node and Bun. Keep [the historical results](results.json) intact. Save a new report with every changed verdict explained, including checked and verified optimized outcomes for newly eligible cases. Compare complete error payloads and domain acceptance.

## 3. Make audit decisions and diagnostics reliable

**Approval comes first.** Implement the following as separate changes so an output-format migration cannot obscure a change in approval semantics.

| Area | Decision and acceptance test |
|---|---|
| Imported contracts | Resolve old and new [contract contexts](../../compiler/pkg/taut_verify/src/audit_diff.blood#L745) against their own module graphs. Track transitive public dependencies. Test a widened imported predicate, equivalent inlining, unchanged complete and partial contracts, and an actual body edit. Assert caller relation, dependency record, project verdict, text, JSON and exit status separately. The reviewed caller was misclassified while the project still blocked. |
| Wire compatibility | Enforce `WireIncompatible` in both ordinary and semantic diff per SPEC §§4.5 and 5.3. Require a nonzero exit, explicit reason and unsuccessful machine verdict even when no other rule blocks. Test both reader/writer directions, rollback, removed fields, narrowed domains, variant changes and a compatible control. Keep the existing findings array. |
| Cache consumers | Compare [verified builds](../../compiler/pkg/taut_driver/src/main.blood), [fresh semantic audit](../../compiler/pkg/taut_driver/src/main.blood#L163) and lock generation after private edits, dependency downgrades, contract changes and reversions. Warm results must preserve authorization and behavior. Restore omitted metadata or explicitly mark it unavailable. Never present an unavailable obligation count as zero work proved. |
| Solver and replay | Preserve every obligation’s result, including mixed refutations and errors. Report resource exhaustion only with solver evidence. Keep unsupported reasoning and invalid or incomplete replay distinct. Require an identified opaque callee and a contract-permitted alternative before assigning `ModularSpecGap`. Use [both text-length cases](REVIEWS-v2.md#a-replay-can-succeed-without-implicating-a-callee), a literal control and the [weak-callee test](../../compiler/pkg/taut_verify/src/verify_tests.blood#L752). |
| Mutation | Keep the historical score available. Add separate counts for invalid, refuted, unknown, resource-limited, proved and unclassified outcomes. Distinguish body-only, contract-only and coordinated changes. Record the full denominator. Examples and mutation scores never grant approval. |

**Compatibility decision.** [Existing CLI tests](../../compiler/tests/diff_audit_cli.ts#L562) expect ordinary diff to exit successfully even with a wire finding. Treat the new exit behavior as a documented breaking change. Inventory in-repository consumers, update the tests and release notes in the same change, and show report consumers how to retain and parse JSON on a blocked exit. Preserve the distinction between an audit block and a tool failure. A self-comparison with insufficient determinacy remains blocked under the frozen rule, with a reason that accurately describes the missing evidence.

## 4. Validate simulation and generated code

### Timers and bounded exploration

Adopt this model for the [simulator](../../compiler/pkg/taut_js/src/sim_runtime.blood#L52). When no work is runnable, advance to the earliest live deadline. Make all fibers due at that instant eligible before choosing the next application step. Keep deterministic replay for a given seed and recorded choices. Advance to a later deadline only once current runnable work drains. A staggered wakeup may therefore legitimately serialize the example.

Extend [the Phase 3A suite](../../compiler/tests/diff_phase3a.ts) with an independent finite two-fiber enumerator. Compare three outcome sets under identical inputs and explicit bounds — what the declared rules allow, what exhaustive enumeration of the implemented choices reaches, and what reduced search discovers. Collect outcomes without early exit in the harness, then replay failures through the public CLI. Compare per seed, including seeds 0 and 2. Keep unequal deadlines, one runnable fiber, no sleeps and independent keys as controls.

**Exit.** With sufficient budget the reference and reduced search agree on the finite cases, including both equal-deadline write orders and the sleeping double-reservation failure. Replay and shrink while preserving the violated invariant and resource. Report effective seed, unique schedules, outcomes, limits and stop reason. Distinguish first failure, empty queue, schedule cap and step limit. Production claims remain bounded to the declared exploration. Resolve any discrepancy before adding cancellation, nested spawn or cleanup cases.

### Optimized execution

Extend [the generator](../../compiler/tests/fuzz_codegen.ts#L1215) and [Phase 4 regression tests](../../compiler/tests/diff_phase4.ts). Compare Phase 0A, the native interpreter, checked JS, optimized JS and eligible verified optimized JS. Compare full nominal errors, payloads, public validation, numerical results and first observable failure. Keep unsupported cases visible. Save minimized typed failures with mode, seed and versions.

- Trace a specific addition to its safety evidence through [function eligibility](../../compiler/pkg/taut_verify/src/proof_cert.blood#L35) and emission. Include a missing premise and a transitively assumed dependency. Retain checks when required proof is absent.
- Test both sides of the [interval threshold](../../compiler/pkg/taut_js/src/emit_expr.blood#L8552), intermediate overflow and nominal narrowing in every mode. Enforce SPEC §§3.2 and 6.2. Audit helper inlining separately against §4.1.
- Compare a strict map whose last element overflows before a short-circuiting consumer with a total producer eligible for [fusion](../../compiler/pkg/taut_js/src/opt_pass.blood). Confirm the intended path actually ran. Prove the harness detects a deliberately changed expected payload or failure order before expanding the corpus.

**Exit.** Zero unexplained execution differences, no unauthorized guard removal and no public validation regression. No per-operation certificate format is required for this work.

### Shared patterns and UI

Scope the shared-tree migration independently of the fold repair. Start with the [two-obligation divisor test](../../phase0/0b-verify/tests/verify_cores.test.ts#L317) and add nested alternatives, projections, overlap rejection, rest patterns and `unreachable`. Replace the [unset match root](../../compiler/pkg/taut_interp/src/lower.blood#L446) with one typed representation consumed by exhaustiveness, interpretation, verification and JS lowering. Completion requires demonstrable sharing and preserved per-alternative reachability and obligations. Coordinate changes to shared IR with other backend work.

Keep the direct table-row case as a separate validation task. Compare SSR markup, parsed DOM, hydration and event targets against an explicit table-section control. Change UI rules only if the mismatch is observed. The transparent-link rejection already works in the reviewed case.

## 5. Test the human-audit thesis

**Policy examples stay advisory.** A policy owner records expected decisions and signs off on changes to the study materials. Keep versioned examples separate from the contract lockfile. No additional approval mechanism or CLI command is part of this plan.

1. **Feasibility pilot.** Use eight fresh policies, each with two hidden policy faults and one legitimate revision. For every policy, assign one author the requirements alone and another the same requirements plus the proposed implementation. Randomize roles across policies, hold authoring time constant and keep authors independent of the implementation team. Freeze ordinary native tests before revealing variants. Include first approvals, revisions, changing input domains and wrong policies that pass every visible example. Count unexecutable tests, stale expectations, false alarms, hidden faults caught and maintenance time. Score implementation and boundary faults separately.
2. **Decision to recruit.** As a planning default, require the requirements-only group to catch at least 8 of 16 hidden policy faults, outperform the code-visible group, and reject at most 1 of 8 legitimate revisions with no more false alarms than the comparison group. Keep all assigned cases in the denominator. If the comparison is incomplete, resolve the missing data before deciding. If a threshold fails, stop integration and revise the task set or authoring method. These numbers control spending on a larger study and establish no statistical claim.
3. **Timed comparison.** Use a small timing pilot to estimate variation across reviewers and policies. Before the main study, calculate sample size and preregister the minimum useful improvement, false-approval limit, time budget and inconclusive branch. Give everyone the same requirements and ordinary Taut output. Randomize three conditions with no supplement, a concise requirements summary or executable examples of comparable length. No reviewer sees the same underlying defect twice. Score a decision as correct only when the reviewer identifies the controlling rule. Report first approvals, revisions, abstentions, false approvals and false rejections separately.

Proceed to an integrated report only if the timed study clears its preregistered limits. Use versioned materials for any authoring comparison until the [bootstrap summary](../../compiler/pkg/taut_driver/src/spec_json.blood#L7) is a complete reference. The [four-arm human protocol](../../phase0/0d-audit-pilot/protocol.md) and [UI gates](../../SPEC.md#74-frontend-phase-gates-phase-3b-entry--exit) remain separate and open.

## Engineering gates and scope

The evidence came from `e12fe33`. At planning time, committed HEAD was `46dc63f`. The intervening compiler changes concerned formatting, cache versioning and their tests. Record the actual revision and build inputs before starting. Keep concurrent backend changes separate from the baseline.

For each compiler change follow [AGENTS.md](../../AGENTS.md). Keep Phase 0A–0C read-only and the stock Blood workspace acyclic. Preserve canonical SMT-LIB, one fresh reset per obligation, pinned solver, seed zero and deterministic resource limits. Do not weaken contracts or introduce unchecked axioms. Record Blood issues as required and exclude cache directories from commits.

Run the affected differential suites on Node and Bun. Every compiler commit requires the following checks from `compiler/` and verification of libc-only linkage.

```sh
blood check
blood test
blood test --asan
blood test --ubsan
blood build --release --opt 3 --lto thin taut_driver.main
```

Run the applicable [phase scripts](../../package.json) and finish the integrated changes with `bun run test:phase5a` from the repository root. Register the new cases in the [aggregate runner](../../compiler/tests/run_phase5a_gate.ts) or its existing suites. Save the report, changed verdicts, unresolved discrepancies and tool versions. Historical gate counts do not cover new cases.

**Outside this plan** — new backends, language extensions, automatic witness discovery, new proof formats, finer cache reuse, alternative solvers and performance tuning. Preserve the [research index](field-guide.md) for future proposals. This scope does not alter separate work already underway.

## After the final phase

Review the [draft product follow-up](FOLLOW-UP.md) together against the final results. Decide then how much of the checkout experiment to take on.
