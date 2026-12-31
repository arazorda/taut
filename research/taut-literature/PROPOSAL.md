# Taut after Phase 5A — what to verify before expanding the tools

**Review draft 2 · 28 December 2026 · Decision pending**

**Recommendation** — Fund one narrowly scoped change first. Restore agreement between native verification and the frozen verifier on repeated array sums. The native compiler rejects an equality between two identical expressions. Until that is resolved, a reviewer cannot tell from the invoice result alone whether a failure comes from a policy change or the verifier.

The next decision is where to spend the following increment. I favor measuring which schedules the simulator misses because we already have a reproducible failure. If the priority is the product thesis that humans can audit agent-written rules, run the independent-example study first. Neither experiment requires a new command. The [frozen spec](../../SPEC.md) and every existing acceptance rule remain in force.

**What changed since [Draft 1](PROPOSAL-v1.md)** — The [first reviews and reproductions](REVIEWS.md) changed the recommended order. The proposed review tool now depends on evidence that the examples help people. The compiler work separates three optimization paths and identifies a pattern-matching architecture gap. The phase labels have been removed to leave sequencing open. The 32 research findings remain below.

- [Evidence from Taut](#evidence-from-taut)
- [First deliverable](#first-deliverable)
- [Conformance checks](#conformance-checks)
- [Which experiment comes next?](#which-experiment-comes-next)
- [Deferred work](#deferred-work)
- [Findings from all 32 searches](#findings-from-all-32-searches)
- [Questions for independent review](#questions-for-independent-review)

## Evidence from Taut

The [original experiment](README.md) used [four deliberately selected policy defects](../../phase0/0d-audit-pilot/ground_truth.json). For each [written requirement](../../phase0/0d-audit-pilot/requirements.md) we checked the original, a changed implementation under the original contract, and the same implementation with a matching change to the contract. The distinguishing inputs were handpicked. [Replay script](replay.py) · [Recorded JSON](results.json)

| Case | Input that separates the policies | Required → altered result | Body only | Body and contract | Reported kills on altered policy |
|---|---|---|---|---|---|
| D01 | Transfer 1¢ from a frozen account to itself | SameAccount → AccountFrozen | Refuted | Proved, complete | 9/9 |
| D05 | Empty stock, quantity 1, expected version 1, actual 2 | VersionConflict → InsufficientStock | Refuted | Proved, complete | 9/9 |
| D09 | One 5¢ line at 10%, change half-even to ceiling | Tax 0¢ → 1¢ | Refuted | Proved, complete | 6/6 |
| D10 | Two 5¢ lines at 10%, round each line instead of the subtotal | Tax 1¢ → 0¢ | Refuted | Refuted, underdetermined | Skipped |

All original programs proved and passed self-comparison. Native semantic diff blocked all four policy changes as incomparable. The original run used compiler `31cc4b9`, Blood 0.0.25, Z3 5.5.0, Node 26.15.1 and Bun 1.4.5. The review build matched the tracked compiler packages at `e12fe33` and reproduced the recorded JSON. For proved versions the tested public JS results agreed across checked and verified optimized builds on both engines. The altered D10 ran in checked mode only. The body-only controls were verification runs. These targeted checks establish neither prevalence nor general correctness.

**Two different failures matter for review.** D05 proves its changed rule yet tells a caller to handle a stock shortage when the requirement says to refresh the version. D09's fold and mathematical description share a wrong rounding choice despite passing the independent-clause heuristic. The [mutation generator](../../compiler/pkg/taut_verify/src/mutate.blood#L155) changes the implementation. Its [scorer](../../compiler/pkg/taut_verify/src/mutate.blood#L583) excludes empty-module reports and counts remaining failures to prove as kills. A perfect score can coexist with a wrong policy. D10 adds a second problem. A correct proof of the altered rule is possible, yet the native verifier fails two domain bounds and two postconditions.

### What the first review established

| Observation | What it means for the plan |
|---|---|
| Phase 0B on Node and Bun proves both the altered D10 and two smaller identities. Native verification refutes them and native audit calls their postconditions incomparable with themselves. | This is a false rejection. No unsound acceptance was demonstrated. Restore proof of each internally consistent version while continuing to block changes to the approved policy. |
| Two fibers sleep for one tick and write to the same key. Seed 0 explored only BA, seed 2 only AB. With a budget of 64 the assertion requiring BA passed at seed 0 and failed at seed 2. Removing the sleeps exposed both orders at each seed. | The embedded simulator can finish a search having missed an outcome seen under another seed. Establish the intended timer semantics and search bounds before claiming coverage. |
| An ordinary D05 test caught the wrong rule on both engines. Weakening its assertion from `r == 1` to `r == r` on the original still received automatic contract approval. | Native tests can express independent decisions. The team must decide who reviews changes to the examples themselves. |
| A warm invoice proof kept `Proved` while determinacy changed from `Complete` to `Unchecked` and the reported obligation count fell from 24 to zero. A low resource limit returned `Unknown`. | Some results lose detail. Check the effect on downstream decisions separately. A low limit alone does not establish the solver's reason. |

The [review record](REVIEWS.md) gives the controls, code locations and scope of the probes. Cross-module approval, wire verdicts, invalid-model classification and table hydration remain **hypotheses**. Require a minimal failing example and a passing control before proposing a fix for any of them.

## First deliverable

### Restore verifier parity for repeated sums · findings 04, 09, 14

Start by adding a failing differential case to [the existing verifier suite](../../compiler/tests/diff_verify.ts). Use the [complete reproducer](REVIEWS.md#a-false-refutation-can-be-reproduced-without-an-invoice) with this postcondition.

```taut
ensures Array.sum_by(xs, fn(x) => x + offset) == Array.sum_by(xs, fn(x) => x + offset)
```

The [native normalizer](../../compiler/pkg/taut_verify/src/vcgen.blood#L2017) rejects non-parameter variables. The [fallback](../../compiler/pkg/taut_verify/src/vcgen.blood#L2094) can give distinct symbolic functions to repeated occurrences. Compare the generated terms and their arguments with [Phase 0B](../../phase0/0b-verify/src/vcgen.ts#L5799). A literal-rate decimal multiplication also fails without a captured rate. Trace that case independently before choosing the repair.

| Fixture | Required observation after repair |
|---|---|
| Identical sums using `x + offset` and, separately, `x + 1` | Both identities prove. The complete unchanged functions meet the strict self-approval conditions. |
| Identical sums using `Decimal.mul(x, 0.1000d, to: 2, round: HalfEven)` and, separately, `Decimal.mul_int(x, 1)` | Both prove and compare equivalent to themselves. |
| Different offsets on a singleton array, or half-even versus ceiling on one 5¢ line at 10% | A concrete input separates the results. The verifier must never prove the unrestricted equality or approve a policy change. Exercise distinct bindings with the same printed name in separate scopes. |
| Original invoice, per-line ceiling (P5), per-line half-even (D10), and D10 with a literal rate | Match the frozen proofs and determinacy on both engines. Check each version against itself and each altered policy against the original. Keep the latter comparisons blocked. |
| Implementation changed under the original contract | Preserve rejection. Record the failed obligations and replay an actual discrepancy where available. |

**Exit criteria** — Record the source revision, build inputs, engine and solver versions, resource settings, per-obligation results and audit reasons. Run clean native verification and the frozen suite on Node and Bun. Compare the meaning of obligations even when their identifiers differ. Re-run the four public examples, including verified optimized D10 once eligible. Preserve the historical JSON and explain each changed result in a new run. Run the applicable compiler gates below.

If either identity is fixed while invoice failures remain, reduce the outstanding bound, prefix and final-equality obligations individually. Keep parity open. Source-text equality alone cannot establish that two callbacks capture the same values. Any newly proved false equality stops the change immediately. Never weaken a contract, relax a bound or add an unchecked axiom to obtain agreement.

## Conformance checks

These are separately reviewable investigations. Only the repeated-sum work belongs in the first change. An incorrect approval, an unjustified removal of a guard or a demonstrated execution mismatch takes priority over expanding any experiment.

### Make evidence interpretable · findings 01–05, 26

- **Cache and audit.** Compare clean, warm and clean-CI runs after a private edit, a changed contract, a new assumption and a reversion. Check proof status, transitive assurance, determinacy, approval, emitted guards and observable results. Distinguish omitted detail from a changed decision. [Cache reconstruction](../../compiler/pkg/taut_driver/src/verify_cli.blood#L447) should either restore details or state which are unavailable. For a partial unchanged contract, preserve the block and report missing determinacy without implying that a body changed. Test this against an actual body edit and the [current diagnostic](../../compiler/pkg/taut_verify/src/audit_diff.blood#L304).
- **Solver and mutation.** Capture the solver's reason before setting a [resource-limit status](../../compiler/pkg/taut_verify/src/vcgen.blood#L5589). Exercise invalid, refuted, unknown, resource-limited and proved mutants separately. Report the full denominator, equivalent cases and unresolved survivors. Score body changes, contract changes and coordinated policy changes separately. Preserve client exit behavior and test existing JSON consumers before any output change.
- **Replay.** [Semantic diff](../../compiler/pkg/taut_verify/src/audit_diff.blood#L826) currently makes no model request. Start with supplied inputs. Validate domain membership on each side, report one-sided acceptance, and distinguish an observed outcome from one merely permitted by a partial contract. A failed concrete reproduction alone cannot diagnose a weak callee contract. Test invalid and incomplete replays and one abstract callee execution before extending replay. Redact secrets and keep unknown results unresolved.

### Check optimized behavior against the right oracle · findings 07–14, 16, 23, 27, 32

Extend [the existing generator](../../compiler/tests/fuzz_codegen.ts) and [Phase 4 tests](../../compiler/tests/diff_phase4.ts). Compare the frozen Phase 0A interpreter, native interpreter, checked JS, optimized JS and eligible verified optimized JS on the common subset. Report refusals and unsupported programs separately. Compare full values, nominal error tags and payloads, trap order and boundary failures where applicable. Save minimized typed programs, modes, seeds and versions. Inject a known fault in a disposable test copy to show the harness detects it.

| Path | Smallest discriminating test | Evidence needed |
|---|---|---|
| [Function-level proof eligibility](../../compiler/pkg/taut_verify/src/proof_cert.blood#L35) | Trace one integer addition in a function with two similar operations. Remove a required premise and introduce a transitively assumed callee in separate controls. | Map the original operation, path conditions, safety obligation and emitted guard. Check the public facade remains validated. A function flag alone cannot identify a particular operation. |
| [Local interval reasoning](../../compiler/pkg/taut_js/src/emit_expr.blood#L8552) | Exercise a range endpoint and its neighbor, including an overflowing intermediate in `(x + 1) - 1`. | Identify the reason for each omitted check and test it against §3.2 and §6.2. Preserve the check when the required justification is absent. |
| [Fusion](../../compiler/pkg/taut_js/src/opt_pass.blood) | A strict map adds one to `[0, Int.max]` before a predicate rejects the first element. Pair with a total producer. | Preserve the later overflow in the trapping case. Establish totality, effects and alias safety separately for an eligible fusion. |

There is no demonstrated incorrect arithmetic output in the first review. If the evidence cannot identify a site, report that gap before proposing a per-operation proof format. A test pass cannot authorize erasure.

**Pattern matching needs a separate design decision.** [Lowering](../../compiler/pkg/taut_interp/src/lower.blood#L446) sets the match root to `NO_NODE`. The [interpreter](../../compiler/pkg/taut_interp/src/eval.blood#L5305), [verifier](../../compiler/pkg/taut_verify/src/vcgen.blood#L5110) and [emitter](../../compiler/pkg/taut_js/src/emit_expr.blood#L3104) traverse patterns separately. SPEC §2.2 requires one shared typed decision tree. Enumerate a small ADT with disjoint alternatives that bind the same type but give different facts about a divisor. Compare expanded arms, exhaustiveness, dispatch, reachability and each alternative's obligations. A green corpus leaves the architectural requirement open. Scope the shared-tree migration independently of the sum repair.

## Which experiment comes next?

The choice depends on the decision the team needs to make. The scheduler experiment can run entirely in the repository. The review experiment needs fresh policies and independent people. Either can begin with fixtures while verifier work proceeds. Exclude unresolved verifier discrepancies from any study of reviewer judgment and report those exclusions.

### Option A · Find the limits of schedule exploration · findings 19–21

**Question** — Under what conditions can a passing bounded run miss a failure? Start with the [embedded simulator](../../compiler/pkg/taut_js/src/sim_runtime.blood#L53) and extend [Phase 3A tests](../../compiler/tests/diff_phase3a.ts).

1. Write down the enabled transitions for two fibers, their program counters, virtual time, equal deadlines, a shared key and an output log. Define when time advances, which wakeups may permute, and what a seed controls. Fix finite step and schedule budgets. Enumerate the transition system independently of the simulator's reduction code.
2. Record every terminal outcome with early stopping disabled in the harness. Compare the reference set with each seed's set on Node and Bun. Report missing and extra outcomes separately, plus seed, steps, schedules and stop reason. A union across seeds can hide a single-run miss. If the seed changes the model itself, compare within that model and label the difference.
3. Replay the BA assertion with seeds 0 and 2, then remove the sleeps. Keep inconsistent resource keys as a separate test of declared independence. Confirm the public test runner reproduces the embedded behavior before claiming an end-to-end defect.
4. **Stop at the first unexplained difference.** Save the input, original trace and shortest replay preserving the violated invariant and resource. Distinguish a timer rule, a reduction error, a declared bound and a reference-model error. Expand to nested spawn, cancellation and cleanup only after reconciliation.

The deliverable is a table of reachable and observed outcomes for a named finite model. Empty search queue, budget reached, step limit and first failure are distinct reasons for stopping. Even exact agreement on this model cannot establish general scheduler completeness or network progress.

### Option B · Test independent examples before building a review tool · findings 02, 04, 28, 29, 31

**Question** — Can an independent example catch a plausible wrong rule and help a person make the right decision? Test those propositions separately.

**First, measure the examples.** Have a policy owner seal fresh requirements, expected decisions and hidden variants before generation. Give separate authors the same neutral requirements and time budget. Randomize visibility of the proposed code. Use ordinary native tests and keep the example sets fixed before revealing the variants. Include wrong precedence, changed input domains, rounding boundaries, valid refactors and intentional policy revisions. Use D01, D05, D09 and D10 for calibration only. Compare the fraction of unseen faulty policies caught, correct versions rejected, authoring time and stale expectations per revision. Track author and task variation. If the examples add no useful detections or reject legitimate changes too often, revisit ownership and task design before building tooling.

**Then, measure decisions.** Prepare a static comparison from supplied cases. For D05 show the requirement, stale version, empty stock, old and new errors, and the caller's resulting action. For first approvals show the owner's expected outcome. Include a domain-only change, an unavailable example and a wrong policy that passes every visible example. Preserve the full outcome behind the summary. A changed result always needs interpretation.

Randomize reviewers between ordinary Taut output and the same output plus examples across balanced tasks. Give both groups the same requirements. No person sees the same underlying defect twice. Record decisions, controlling rule, elapsed time, false approvals on wrong policies, false rejections on correct policies and abstentions. Report first approvals and revisions separately. Include realistic maintenance work and keep seeded tasks identifiable in analysis.

**Decide before recruitment** how much improvement would warrant investment, the maximum tolerable false-approval increase, the review-time budget and the rule for inconclusive results. A small pilot estimates feasibility and variance. Size a subsequent study for variation across reviewers and tasks. If passing examples induce false confidence, stop integration and investigate. Only a useful effect within the agreed limits warrants trying an integrated report. Automatic witness discovery, including [concolic generation](https://2024.splashcon.org/details/prolala-2024-papers/6/CUTECat-Generating-Testcases-for-Fiscal-Laws-through-Concolic-Execution), would need separate evidence that important changes lack supplied cases.

**Ownership remains open.** Keep examples advisory in the experiment. Before relying on them in approval, decide who can change them, how a legitimate rule revision updates expectations and whether a weakened or deleted assertion requires independent sign-off. A passing example cannot grant semantic approval.

### What these studies cannot decide

The [Phase 0D report](../../phase0/0d-audit-pilot/REPORT.md#L98) recorded automatic detection of eight of twelve Taut defects, including zero of the four contract defects. Three model reviewers reached a ceiling on combined recall for Taut and both TypeScript arms. The prompts drew attention to disputed decisions, and Dafny verification was modeled. Neither findings counts nor model recall establish human review time or accuracy.

Keep the [four-arm protocol](../../phase0/0d-audit-pilot/protocol.md) and its thresholds separate. A valid comparison requires the actual toolchains, a predefined rule for selecting the stronger TypeScript arm, the noninferiority margin and an inconclusive branch. Neither experiment above closes that gate or the separate [UI evaluation](../../compiler/PHASE3B_REPORT.md).

## Deferred work

Each item below needs evidence of a problem worth solving before expanding scope. Numbers refer to the survey.

| Direction | Next evidence to collect |
|---|---|
| Proof diagnostics and independent checking · 03–07, 09 | Compare premise use for safety and functional goals, verdict stability across benign edits and solver resource spread. Treat an absent core premise as unused in that proof. Try offline checking of linear formulas and retain unsupported outcomes in the denominator. Extend existing octagon tests before changing closure algorithms. |
| Caching and JS performance · 01, 17, 18, 26 | Require clean and warm decision parity. Measure avoidable recomputation, latency distributions, cache size and matched V8/JSC processes before changing reuse granularity or layouts. |
| Runtime and version boundaries · 15, 16, 22–25 | Extend [machine](../../compiler/tests/diff_machine.ts), [wire and audit](../../compiler/tests/diff_audit_cli.ts) and [UI](../../compiler/tests/diff_phase3b.ts) fixtures. Replay stale replies, duplicate submission, timeout after commit, restart and deduplication expiry. Compare supported writer/reader pairs through rollback. Check transparent links and table context against parsed DOM and hydrated event targets. |
| Agent authoring and maintenance · 27–31 | The observed `spec --json` output was a 733-byte bootstrap summary. Compare a versioned primer, full static reference and targeted feedback under matched budgets. Measure Pass@1, Pass@3, hidden behavior, elapsed time and tokens per success including failed attempts. Report zero successes. Extend existing UTF-16 and source-map checks. |
| Other backends · 32 | Retain portable outcome fixtures. Defer representation and ownership changes until a specific target is justified. |

### Constraints on any adopted work

Follow [AGENTS.md](../../AGENTS.md) and [SPEC v3.3](../../SPEC.md). Keep Phase 0A–0C read-only, native code in the acyclic stock Blood workspace and ordinary typechecking independent of Z3. Use canonical SMT-LIB, fresh reset per obligation, pinned solver, seed zero and deterministic resource limits. Preserve proof, trust, waiver, lockfile and strict approval rules. Tests, bounded exploration and diagnostics never authorize erasure or change the trusted computing base.

For compiler changes require differential parity on Node and Bun against Phase 0A for execution and Phase 0B for verification wherever supported. Identify uncovered features and their independent checks. Run the applicable phase gates, `blood check`, `blood test`, `blood test --asan`, `blood test --ubsan` and the libc-only `blood build --release --opt 3 --lto thin taut_driver.main`. No compiler changes, new CLI, language extensions or phase commitments are authorized by this draft.

## Findings from all 32 searches

The 32 GPT-6 Luna searches were a targeted literature survey. Each entry pairs a finding or limitation with its proposed application. Results from other languages motivate tests in Taut. The [field guide](field-guide.md) gives additional context.

### Verification and language semantics

**01 · Reusing proofs.** Separate local justification, imported facts and transitive trust. A body-only edit, a weaker postcondition and a new assumption should exercise different invalidation paths. [Leino and Wüstholz](https://pm.inf.ethz.ch/publications/LeinoWuestholz2015.pdf)

**02 · Mutation in both directions.** Test implementations against fixed contracts, contracts against independent properties, and coordinated changes against requirements. Keep the three scores separate. [IronSpec](https://www.usenix.org/conference/osdi24/presentation/goldweber) · [MutDafny](https://arxiv.org/abs/2511.15403)

**03 · Proof coverage.** Premises that support arithmetic safety may constrain no business result. A premise missing from one solver core is a lead to investigate. Cores need not be minimal or unique. [Dafny’s proof-dependency post](https://dafny.org/blog/2023/10/27/proof-dependencies/)

**04 · Counterexamples.** Run real code and a second execution using contract-permitted callee outcomes. A concrete pass alone cannot establish a weak subcontract. Include bad models and unsupported types in the tests. [Giant-step checking](https://arxiv.org/abs/2108.02967) · [Why3](https://why3.gitlabpages.inria.fr/why3/manpages.html)

**05 · Repeatability and stability.** Reproducibility on one query says little about benign edits. Measure resource use and verdicts after safe renaming and independent declaration edits within a pinned solver version. [Dafny's engineering guidance](https://dafny.org/blog/2023/12/01/avoiding-verification-brittleness/) · [an SMT workshop case study](https://ceur-ws.org/Vol-4008/SMT_paper21.pdf) · [input normalization research](https://arxiv.org/abs/2410.22419)

**06 · Independently checking a proof.** A second proof checker can check selected emitted formulas. It cannot establish correct translation from Taut or justify unproved collection axioms. Track incomplete proofs and unsupported rules. [cvc5's Alethe documentation](https://cvc5.github.io/docs-ci/docs-main/proofs/output_alethe.html) · [Carcara](https://github.com/ufmg-smite/carcara/blob/main/README.md)

**07 · Fast integer reasoning.** Adding a guard to a closed octagon can admit quadratic incremental closure. Test odd negative bounds such as `2x ≤ −1` over integers and recheck every positive native answer against Z3. [Integer tight closure](https://arxiv.org/abs/0705.4618) · [incremental octagon algorithms](https://arxiv.org/abs/1610.02952) · [APRON's implementation notes](https://aibolem.github.io/apron/octagons/oct_doc.html)

**08 · Higher-order termination.** A callback can close a recursive cycle. Test named fold callbacks, a terminating mutually recursive pair with explicit descent, and a negative recursive type before expanding inference. [Agda's checker notes](https://agda.github.io/agda/Agda-Termination-Termination.html) · [size change as a contract](https://arxiv.org/abs/1808.02101) · [positivity rules](https://rocq-prover.org/doc/V8.12%2Bbeta1/refman/language/core/inductive.html)

**09 · Folds and arrays.** A fold needs a bridge between the accumulator and prefix meaning. Check induction and extensional equality separately. Keep any new lemma justified and instantiated at concrete terms. [Dafny’s sum example](https://dafny.org/v4.6.0/HowToFAQ/FAQFunctionByMethodProof) · [Local theory extensions](https://arxiv.org/abs/1508.06827)

**10 · Pattern coverage.** Coverage and dispatch ask different questions. Compare disjoint or-patterns with expanded arms on all values of a small type, retaining separate reachability and verification obligations. [Maranget](https://pauillac.inria.fr/~maranget/papers/warn/warn001.html) · [Lower Your Guards](https://www.microsoft.com/en-us/research/publication/lower-your-guards-a-compositional-pattern-match-coverage-checker/) · [Rust compiler guide](https://rustc-dev-guide.rust-lang.org/pat-exhaustive-checking.html)

### Compilation and the JavaScript boundary

**11 · Validate individual passes.** Later optimizations can mask an earlier mistake. Compare individual transformations under Taut's exact trap and failure rules. Validator results apply only to the modeled operations. [Alive2](https://web.ist.utl.pt/nuno.lopes/pubs.php?id=alive2-pldi21) · [CoVaC](https://llvm.org/pubs/2008-05-CoVaC.pdf) · [Lopes and Regehr's small-program experiments](https://blog.regehr.org/archives/1510)

**12 · Generate useful programs.** Generate well-typed programs and shrink them without losing types, effects or the original discrepancy. Add equivalent forms such as a non-narrowing local binding. [Effect-Driven QuickChecking](https://janmidtgaard.dk/papers/Midtgaard-al%3AICFP17-full.pdf)

**13 · Fusion and strictness.** A strict map of add-one over zero and the largest Int must encounter overflow even when a subsequent all-predicate rejects the first value. Pair a trapping producer with a proved-total one. [Stream Fusion](https://www.cs.tufts.edu/~nr/cs257/archive/duncan-coutts/stream-fusion.pdf) · [Swift’s array optimization notes](https://github.com/swiftlang/swift/blob/main/docs/HighLevelSILOptimizations.rst)

**14 · Exact decimal arithmetic.** Adapt only compatible finite decimal vectors. Cover signed ties, adjacent remainders, post-rounding bounds, canonical zero and the safe-integer transition. Test line splitting separately. [Cowlishaw's decimal corpus](https://speleotrove.com/decimal/decimal.html) · [test format](https://speleotrove.com/decimal/dtintro.html)

**15 · Rolling deployments.** Rolling deployment needs every supported writer/reader pair. Defaults and lost fields can change meaning despite successful decoding. Include a rollback past an intermediate release. [Creek Service's schema evolution article](https://www.creekservice.org/articles/2024/01/09/json-schema-evolution-part-2.html) · [Avro resolution](https://avro.apache.org/docs/1.12.0/specification/) · [JSON Schema witness generation](https://arxiv.org/abs/2104.14828)

**16 · Boundary semantics.** Test nested values and shared subtrees across copies. Check detached facade values separately from revision-stable external-store snapshots and verify diagnostics point to the right field. [Transient Typed Racket](https://arxiv.org/abs/2111.10411) · [Complete Monitors](https://users.cs.northwestern.edu/~chrdimo/pubs/oopsla19-gfd.pdf)

**17 · Benchmark uncertainty.** A fixed warmup can hide tier changes. Preserve round order and resample matched process groups. Measure startup, internal loops and sustained facade performance separately. [Virtual Machine Warmup Blows Hot and Cold](https://www.theunixzoo.co.uk/pubs/pdf/barrett2017warmup.pdf)

**18 · JavaScript layout.** Mix field layouts, numeric representations and error variants at the same call site. Stable layouts can help both engines, but only version-specific measurements support a performance change. [V8 properties](https://v8.dev/blog/fast-properties) · [element kinds](https://v8.dev/blog/elements-kinds) · [inline caching](https://webkit.org/blog/10298/inline-caching-delete/) · [speculation](https://webkit.org/blog/10308/speculation-in-javascriptcore/)

### Concurrency, simulation and UI

**19 · Schedule coverage.** A schedule cap differs from a preemption bound. Test the declared independence relation against a tiny exhaustive scheduler, including aliasing, nested spawns and timer ties. [Bounded partial-order reduction](https://www.microsoft.com/en-us/research/publication/bounded-partial-order-reduction/)

**20 · Shrinking for explanation.** Keep the original trace and causal predecessors. Delete dependent groups and replay. A shorter trace with the same error tag can still explain a different failure. [FoundationDB's paper](https://www.foundationdb.org/files/fdb-paper.pdf) · [Pierre Zemb's implementation tour](https://pierrezemb.fr/posts/diving-into-foundationdb-simulation/) · [Hypothesis's shrinking guide](https://github.com/HypothesisWorks/hypothesis/blob/master/guides/strategies-that-shrink.rst)

**21 · Cancellation.** Interrupt before and after acquisition, during work and during release. Count handles released, late completions and the winning cause when child failure races cancellation. [Haskell asynchronous exceptions](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/07/asynch-exns.pdf) · [Trio](https://trio.readthedocs.io/en/stable/reference-core.html) · [Tokio's cancellation safety notes](https://docs.rs/tokio/latest/tokio/macro.select.html)

**22 · Ambiguous writes.** A persisted key may outlive remote deduplication. Test replay with the same key and payload on either side of expiry, then require an explicit decision about reconciliation. [RFC 9110 §9.2.2](https://www.rfc-editor.org/rfc/rfc9110.html) · [Stripe's API guide](https://docs.stripe.com/api/idempotent_requests)

**23 · Escaping state.** A harmless-looking returned closure may retain a region. Test escaping through a record, cell or higher-order helper, paired with a closure that captures no scoped capability. [Koka](https://arxiv.org/abs/1406.2061) · [Scala capture checking](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/overview.html) · [Brachthäuser's regions essay](https://b-studios.de/functional%20programming/scala/2019/01/17/even-more-lightweight-monadic-regions.html)

**24 · Event order in UI.** Finite state/message exploration complements local transition proofs. Extend stale-response tests through dismissal, remount, duplicate success and a response that never arrives. [Elm's async semantics](https://people.seas.harvard.edu/~chong/pubs/pldi13-elm.pdf) · [elm-tla](https://github.com/Arkham/elm-tla) · [Reactive Temporal Logic](https://trustworthy.systems/publications/full_text/vanGlabbeek_20_3.pdf)

**25 · What a browser actually renders.** Transparent HTML inherits context. Compare a link wrapping a block inside flow content and inside a paragraph. Check parser repair, hydration targets and accessible names separately. [context-dependent content models](https://html.spec.whatwg.org/multipage/dom.html#content-models) · [tree construction](https://html.spec.whatwg.org/multipage/parsing.html) · [React's hydration contract](https://react.dev/reference/react-dom/client/hydrateRoot) · [WAI guidance](https://www.w3.org/WAI/ARIA/apg/practices/names-and-descriptions/)

### Tools, adoption and later targets

**26 · Incremental compilation.** Cache granularity has a bookkeeping cost. Replay private edits, signature changes, source-root moves and reversions. Compare clean diagnostics, outputs and maps before optimizing. [Woerister's 2017 artifact-cache note](https://michaelwoerister.github.io/2017/01/25/incr-comp-artifact-caching.html) · [Riker](https://www.usenix.org/conference/atc22/presentation/curtsinger)

**27 · Coordinates and formatting.** In `a🔥b`, the start of `b` is byte 5, scalar 2 and UTF-16 unit 3. Follow one location through edits, formatting twice, diagnostics and a mapped stack frame. Include CRLF. [ECMA-426](https://ecma-international.org/wp-content/uploads/ECMA-426_1st_edition_december_2024.pdf) · [LSP 3.17](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/) · [R language-server tests](https://rdrr.io/cran/languageserver/src/tests/testthat/test-semantic-tokens.R)

**28 · AI-generated contracts.** An author who sees faulty code can repeat its assumptions in tests. Vary code visibility and keep hidden requirements sealed. Score overrestricted inputs and wrong accepted outcomes separately. [Spec-Harness](https://arxiv.org/abs/2604.00280) · [coding-before-testing research](https://arxiv.org/abs/2607.05139)

**29 · Human review.** More reviewers cannot always compensate for too few tasks. Mix realistic faults with seeds and report them separately. Use the preregistered noninferiority margin and confidence rule. [Crossed-design power analysis](https://pubmed.ncbi.nlm.nih.gov/25111580/) · [Do and Rothermel](https://digitalcommons.unl.edu/csearticles/18/)

**30 · Learning an unfamiliar language.** Compact language guidance can outperform longer prompts per token. Test a primer against full reference and feedback. Familiar-language examples can also induce foreign syntax. [CangjieBench](https://drops.dagstuhl.de/storage/00lipics/lipics-vol394-esem2026/LIPIcs.ESEM.2026.44/LIPIcs.ESEM.2026.44.pdf) · [MultiPL-T](https://www.microsoft.com/en-us/research/publication/knowledge-transfer-from-high-resource-to-low-resource-programming-languages-for-code-llms/) · [Grammar-Aligned Decoding](https://proceedings.neurips.cc/paper_files/paper/2024/hash/2bdc2267c3d7d01523e2e17ac0a754f3-Abstract-Conference.html)

**31 · Adoption.** A readable independent model and differential testing found complementary classes of mistakes in Cedar. Pilot ongoing policy maintenance with the person who owns the rule. [Cedar's experience](https://arxiv.org/abs/2407.01688) · [Catala's field guide](https://book.catala-lang.org/en/3-5-lawyers-agile.html)

**32 · Future backends.** Prepare portable outcomes for signed division, Int32 minimum divided by −1 versus remainder, negative zero, scalar ordering and nominal errors. Defer target-specific storage and reference counting. [Perceus](https://www.microsoft.com/en-us/research/wp-content/uploads/2021/06/perceus-pldi21.pdf) · [Dafny's JS integration notes](https://dafny.org/dafny/DafnyRef/integration-js/IntegrationJS)

## Questions for independent review

Review the whole proposal and challenge the recommended order. These questions are starting points. Raise any issue that changes the decision.

1. Which conclusions overreach the evidence, miss existing functionality or conflict with the frozen spec? Which first-round objections remain unresolved?
2. Will the first deliverable detect both false rejection and accidental acceptance? Which counterexample would expose a misleading success?
3. What would you fund first, and why? What can be cut or deferred without compromising a required guarantee?
4. Do the proposed experiments distinguish competing explanations? What would each result let the team decide, and where would uncertainty remain?
5. What still requires the owner's judgment about product priorities, example ownership, acceptable evidence for erasure or the coverage promised by simulation?

The next decision is scope. Implementation awaits that decision.
