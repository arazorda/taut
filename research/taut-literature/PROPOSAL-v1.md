# Taut after Phase 5A — findings and candidate work plan

**Review draft 1 · 28 December 2026 · No milestones approved**

**Decision requested after review** — Which experiment should come first, what would justify shipping it, and which ideas should we drop? The labels 5B–5D are convenient names for this discussion. [SPEC v3.3](../../SPEC.md) remains frozen.

My first choice is a small review tool that shows **one input where two policies disagree**. Build it outside the compiler from existing CLI output and independently written examples. It could help reviewers immediately and tell us whether the cost of reconstructing arbitrary solver models is justified. For a first approval, where there is no baseline, compare the proposed behavior with examples from the person responsible for the rule.

A competing first choice is a test of the compiler's own guarantees. If the team prioritizes correctness of optimized execution over explanation quality, start with the check-erasure experiment in 5C. Both choices have a small testable first deliverable. Neither requires new syntax.

- [Evidence from Taut](#evidence-from-taut)
- [Candidate work plan](#candidate-work-plan)
- [Findings from all 32 searches](#findings-from-all-32-searches)
- [Questions for independent review](#questions-for-independent-review)

## Evidence from Taut

The [original experiment](README.md) isolated four contract defects from the [Phase 0D requirements](../../phase0/0d-audit-pilot/requirements.md) and [seed descriptions](../../phase0/0d-audit-pilot/ground_truth.json). For each rule it tested an unchanged implementation, a body-only edit under the original contract, and the same edit with a matching change to the contract. The examples were chosen by hand. [Replay script](replay.py) · [Recorded JSON](results.json)

| Case | Input that separates the policies | Required → altered result | Body only | Body and contract | Reported kills on altered policy |
|---|---|---|---|---|---|
| D01 | Transfer 1¢ from a frozen account to itself | SameAccount → AccountFrozen | Refuted | Proved, complete | 9/9 |
| D05 | Empty stock, quantity 1, expected version 1, actual 2 | VersionConflict → InsufficientStock | Refuted | Proved, complete | 9/9 |
| D09 | One 5¢ line at 10%, change half-even to ceiling | Tax 0¢ → 1¢ | Refuted | Proved, complete | 6/6 |
| D10 | Two 5¢ lines at 10%, round each line instead of the subtotal | Tax 1¢ → 0¢ | Refuted | Refuted, underdetermined | Skipped |

All original programs proved. Semantic diff auto-approved all four unchanged comparisons and blocked all four altered policies. Each altered postcondition was incomparable with its baseline. The D10 change also failed two domain bounds and two postconditions. The root cause of those failed obligations remains open. The changed D10 ran only in checked mode. For the other changed policies and all originals, checked and verified optimized public JS results agreed across Node and Bun. The body-only controls were verification runs.

These observations are from compiler `31cc4b9`, Blood 0.0.25, Z3 5.5.0, Node 26.15.1 and Bun 1.4.5. Draft preparation used checkout `e12fe33`. Re-establish the baseline at the revision chosen for implementation. Four deliberately selected cases demonstrate a failure mode. They cannot estimate prevalence, human benefit or general compiler correctness.

**Why the outcomes matter.** Conservation says nothing about which error wins. D09 passed the independent-clause heuristic even though the fold and the mathematical description shared the wrong rounding choice. A complete proof can identify the unique result of the wrong business rule. The [mutation generator](../../compiler/pkg/taut_verify/src/mutate.blood#L155) currently changes body spans. The [scorer](../../compiler/pkg/taut_verify/src/mutate.blood#L583) excludes empty-module reports and counts remaining failures to prove as kills. The recorded kill totals therefore tell us neither which mutants were refuted nor whether the rule matches intent.

**Human benefit remains unmeasured.** In the [pilot](../../phase0/0d-audit-pilot/REPORT.md), Taut automatically caught eight of twelve seeded defects, including zero of the four contract defects. Three model reviewers reached a ceiling on combined recall for both TypeScript arms and Taut. Repeating the same defects gives correlated observations. Findings counts do not measure review time. The human comparison and the separate [UI evaluation](../../compiler/PHASE3B_REPORT.md) remain open.

## Candidate work plan

The order expresses a preference for early evidence. Each row below can be accepted, split or declined independently. Search numbers link the work to the findings later in this document. Effort is relative. Small means an isolated fixture or script, medium touches an existing subsystem, and large crosses subsystems or requires a study.

| Candidate | First deliverable | Evidence for continuing | Reason to stop or narrow |
|---|---|---|---|
| 5B · Review and diagnosis | Small, replay the four decisions and clean controls from existing JSON | Correctly show each change and which requirement decides it | If extra context fails to help reviewers on unseen tasks, keep a test harness |
| 5C · Compiler assurance | Medium, trace one optimized arithmetic check to its evidence | Catch deliberately incorrect removals and retain behavior on valid programs | If the trace cannot identify a check unambiguously, fix provenance before broadening validation |
| 5D · Behavior over time | Medium, enumerate tiny scheduling models and a finite checkout machine | Reproduce each discovered outcome and explain search bounds | If model and runtime disagree, reconcile their semantics before exposing coverage counts |
| Parallel evaluation | Small design study first, larger human panel only after review | Establish review decisions, repair success, cost and uncertainty on held-out work | If the task set is too easy or too small, redesign it before drawing comparative conclusions |

### 5B · Make verification useful to a reviewer

1. **Build an example-based report (02, 04, 28, 31).** Use a fixture per rule with requirement reference, typed input, expected acceptance, expected outcome and provenance. Keep fixtures outside the frozen directories. Compare original and revised public behavior, including error payloads. For first approval show the independently supplied expectation. For D05 the reviewer should see that an empty stale row changed the caller's next action from refreshing the version to handling a stock shortage. Include an intentional policy change, an unchanged control, a domain-only change and an unavailable witness. A changed answer is a review decision, never an automatic finding of error. [CUTECat](https://2024.splashcon.org/details/prolala-2024-papers/6/CUTECat-Generating-Testcases-for-Fiscal-Laws-through-Concolic-Execution) offers a related approach to generating cases for domain experts. For invoices, add 5¢ and 15¢ at 10% to force opposite half-even choices, then compare a 10¢ line with two 5¢ lines.
2. **Separate what the verifier knows (02–05, 09).** Prototype additive JSON diagnostics in the verification and audit tools. Distinguish invalid, refuted, unknown, resource-limited and still-proved mutants. Track equivalent and unclassified survivors separately. Test a known mutant in each category. Preserve existing exit behavior during the experiment and explicitly decide how clients should migrate before changing it. Reduce D10 to separate bounds, prefix and final-equality queries.
3. **Expand replay only if useful (04).** Begin with records and integers for D05, then nominal amounts and text for D01, then decimal arrays for invoices. Validate well-formedness and both preconditions before comparing outcomes. A partial specification may permit a result the actual body never produces. Label solver-permitted and observed results separately. Add abstract replay of one opaque call before attempting loops. Keep invalid models, incomplete replay and possible weak contracts distinct. Never print secrets or turn an unknown solver result into a claimed counterexample.
4. **Trial two opt-in diagnostics (03, 05).** Track premise use separately for safety and functional obligations. Try a diagnostic stability suite over semantically equivalent source variants with fixed solver settings. Record verdict changes, resource spread, run cost and false alarms. Compare only within a fixed solver version. Label a clause absent from a proof core as unused in that proof, without claiming it is redundant. Neither metric may affect approval, cache eligibility or optimization. A proposed `tautc verify --stability` is a possible interface if the diagnostics prove useful.

**Decision after 5B.** Compare plain audit output and output with examples on fresh tasks. If human decisions improve within a predeclared time budget, consider integrating the report into `audit --diff`. If diagnostic accuracy is poor, retain examples and expose uncertainty. Revisit solver-driven minimization only when manual examples leave important changes unexplained.

### 5C · Test the compiler independently

1. **Trace one erased check (11–14).** Inspect [proof eligibility](../../compiler/pkg/taut_verify/src/proof_cert.blood), [optimization logic](../../compiler/pkg/taut_js/src/opt_pass.blood) and [emission](../../compiler/pkg/taut_js/src/emit_expr.blood). Capture source span, operation, path assumptions, proof identity and emitted operation for one checked integer addition. Verify the same observable outcome on the valid domain and retain checked public ingress. Test a missing premise, a tainted caller and an unsafe rewrite. A missing justification must retain the check. Investigate any validated mismatch as a compiler failure. Consider redundant guard elimination, decimal specialization and simple fusion only after that first pass. A bounded pass test cannot certify arbitrary emitted JS.
2. **Grow an independent test corpus (07–10, 12–14, 16, 23, 27, 32).** Reuse the differential harness. Add typed, effect-preserving generation and shrinking, decimal vectors, strict-fusion traps and small pattern enumeration. Save the smallest program reproducing each discrepancy, seed, versions and execution mode. Demonstrate detection of deliberately seeded faults before growing the generator. Keep the production match tree shared.
3. **Measure before making caches finer (01, 05, 26).** Replay edits through warm and clean builds. Compare evidence, audit decisions, diagnostics, emitted guards and outputs. Record recomputation, solver calls, latency distributions and cache size. Try function-level reuse only if repeated work dominates. Consider obligation-level reuse later. Invalidate transitive assurance independently even when a caller's formula stays identical. Preserve clean CI re-verification.
4. **Keep expensive alternatives conditional (06, 07, 17, 18).** Profile integer closure and actual JS workloads before changing representations. Trial independent proof checking offline on linear obligations only. Retain unsupported results in the denominator. Introduce no new runtime solver dependency and make no change to the trusted computing base on the strength of a prototype.

**Decision after 5C.** Any warm-versus-clean evidence disagreement or observable behavior difference blocks adoption of the candidate optimization. Advance additional passes only after the first check can be independently located and tested. Favor smaller changes when improvements fall within measurement uncertainty.

### 5D · Explore behavior across steps and versions

1. **Test the scheduler (19–21).** Define a finite model of runnable fibers, keyed reads and writes, spawn, cancellation and timers. Enumerate every enabled transition for two fibers first. Compare reachable outcomes with reduction enabled under identical semantics. Collect every terminal result in the test harness, since a runner stopping at the first failure cannot supply that set. Distinguish search queue empty, schedule budget reached, step limit and first failure. Check that shrinking preserves the violated invariant and resource.
2. **Test the machine separately (22, 24).** Enumerate a finite set of checkout states, messages, generations and external outcomes. Start with duplicate submission, late A→B→A replies, timeout after commit, restart and expired deduplication. Track pending commands as well as state. Replay the shortest observed failing path through the real transition function and adapter. Consider `tautc explore` only after specifying finite inputs, bounds and state equality. Finite reachability cannot imply real network progress.
3. **Exercise version and rendering boundaries (15, 16, 25).** Check the active writer/reader matrix and one rollback. Report rejected payloads separately from accepted values whose meaning changes. Compare typed views with parsed SSR DOM and hydrated event targets in contextual HTML fixtures. Prototype retention windows and reconciliation operations in fixtures. Adding FFI clauses for these, new schema syntax or inherited HTML constraints would each need a separate design decision.

**Decision after 5D.** Investigate every missing outcome in a fully enumerated model. Publish the explored domain and limits alongside any counts. If the runtime cannot reproduce a trace, identify the modeling discrepancy before making a user-facing claim.

### Parallel evaluation · Measure the original product thesis

- Preserve the [original four-arm protocol](../../phase0/0d-audit-pilot/protocol.md) and its thresholds. Run the examples intervention as a separate randomized Taut comparison. Rotate tasks so a reviewer sees a given defect only once. Include correct changes, realistic maintenance bugs and rules with no prior version. Define the stronger TypeScript comparison before seeing results. Estimate power with both reviewer and task variation. Retain the inconclusive branch.
- Compare a short primer of roughly 2,000 tokens, the full `spec --json` and targeted compiler feedback under matched budgets. Potential interfaces include `spec --primer`, `spec --topic`, `query --examples` and `explain`. Start with static artifacts. Measure compilation, Pass@1, Pass@3, verified hidden behavioral success, elapsed time and total tokens per correct solution, including failed attempts. Report zero successes explicitly.
- Use one rule maintained through several revisions with its owner. Record how long it takes to identify the changed policy, how often the examples become stale and what must be updated. Select the minimum useful interface before committing to new commands.

### Constraints on any adopted work

Follow [AGENTS.md](../../AGENTS.md) and the frozen spec. Keep Phase 0A–0C read-only, the stock Blood workspace acyclic, and ordinary typechecking independent of Z3. Use canonical SMT-LIB, a fresh reset per obligation, seed zero and deterministic resource limits. Keep diagnostic experiments isolated from the acceptance path. Preserve the existing proof, trust, waiver and semantic approval rules. Tests, bounded exploration and coverage never justify check erasure.

For compiler changes require differential parity against the frozen oracle on Node and Bun, the relevant phase gates, Blood check, normal tests, ASan, UBSan and the libc-only release build. Identify any gaps in oracle coverage explicitly. Use independent checks for features outside its scope. No proposed CLI, FFI clause, proof format, optimizer or backend is approved by this document.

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

1. Which claims exceed the evidence, overlook existing functionality or conflict with the frozen guarantee? Identify the source or implementation that changes the conclusion.
2. Which first deliverable would you fund if only one were possible? Name the smallest falsifying test, what to measure and what outcome would make you stop.
3. Where could the proposal accidentally conflate a diagnostic with a proof, or an exhausted search queue with complete coverage? Identify any missing negative controls.
4. Which items should be combined, deferred or dropped? Consider implementation cost, maintenance, compatibility and the impact on a reviewer or an agent.
5. What decision still needs the project owner's judgment? Preserve disagreement where the choice depends on product priorities.

The next step after the reviews is to resolve those choices and agree on scope. This draft does not authorize implementation.
