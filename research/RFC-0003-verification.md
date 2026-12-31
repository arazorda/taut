# RFC-0003 — Taut verification by executable rules

**Draft 2.2 · 30 December 2026 · baseline `a0f81d2` · implemented, unratified**

This replaces Taut's assurance ladder and approval algorithm. The text of [SPEC v3.3](../SPEC.md) remains frozen and points here for verification.

**Write each decision once.** A program says what to do. A rule says what must hold, preferably in terms independent of how the program achieves it. Taut can execute, prove and replay that one rule. Ordinary code needs no rule. Extra code is worthwhile when it adds a fact, exposes an assumption, replaces more maintenance, or protects against a failure that realistic tests struggle to find.

**Implementation policy.** Every package uses executable rules. Require independent replay for refutations and keep checks at unproved boundaries.

## 1. A programmer's first five minutes

An uncontrolled popover needs a native view and one browser interaction test. No parallel state machine or proof of its getters. A cyclic tab index benefits from a single mathematical statement about all legal positions.

```taut
module Ui.Tabs
realm shared

pub struct TabState {
  active: Int,
  count: Int,
}
  invariant 0 <= self.active && self.active < self.count

pub fn next_tab(_ s: TabState) -> TabState = {
  let i = if s.active + 1 < s.count { s.active + 1 } else { 0 }
  TabState { active: i, count: s.count }
}

rule "next moves one tab and wraps" for s: TabState {
  next_tab(s) == TabState { active: (s.active + 1) % s.count, count: s.count }
}
```

The invariant implies a positive count and keeps the increment representable. The rule covers count one, every wrap and every interior step. If the body itself becomes the modulo expression, keep a genuinely independent requirement where useful. Avoid a second transcription of the expression.

An example is a rule with no inputs. A person can review the expected cents without having to read an implementation of decimal arithmetic. In this excerpt, the pricing module defines `line` and `total`.

```taut
rule "tax is rounded once on the subtotal" from "RFC-0001 §8.1" {
  total(
    items: [line(price: 0.05d, qty: 1), line(price: 0.05d, qty: 1)],
    tax_rate: 0.1000d,
  ) == 0.11d
}
```

For a protocol, use the same declaration over runs of real code. These excerpts assume local declarations and the named exploration profile in §6.

```taut
rule "UI alone cannot complete payment" for run of Payment using ui_msg {
  never State.Paid
}

rule "an order version is charged at most once" for run of Checkout within recovery {
  always charge_count(snapshot) <= 1
}

rule "a pending order eventually settles" for run of Checkout within recovery {
  pending(snapshot) leads_to settled(snapshot)
}
```

The first claim is local to one machine. The second and third concern a composed system and carry explicit limits. Neither authorizes erasing a runtime check.

## 2. Scope

Unless marked informative, these are requirements for an implementation claiming conformance. “Must” is mandatory. Examples show proposed source. The rollout in §10 permits a compiler to implement a subset while rejecting unsupported syntax with a diagnostic.

| Baseline provision | Change for a package opting in |
|---|---|
| v3.3 §§1.2–1.3, 2.1, 4.4–4.5 | Replace levels, mandatory postconditions, determinacy grading and approval with §§3–9 below. Retain scoped pure guarantees and trust disclosure. |
| §§2.2, 4.1–4.3 | Add rule declarations and dependency checks. Preserve typed patterns, exact contract arithmetic, termination, well-definedness, replay and deterministic solving. |
| §§3, 5–7 and [v3.4 draft](../compiler/SPEC_V3_4_DRAFT.md) | Preserve operational, effect, boundary, capability, realm, schema, host and wire semantics. Replace references to a level with the specific evidence required for that operation. |
| §8, test gates and fixtures | Use the conformance cases in §10. Compare runtime behavior against the frozen oracle. |

The compiler uses one verification policy and has no setting to select another. A file and its dependencies follow the same semantics in the editor, CLI and build.

Keep `requires`, domains, invariants, `decreases`, `proof fn`, `spec fn` and `use_lemma`. Give ordinary functions executable rules. Only proof helpers retain `ensures`.

## 3. Default guarantees

1. **Every program** passes type, exhaustiveness, failure, effect, scope, realm, exposure, schema and sink checks. Ordinary typechecking never invokes a solver. Invalid programs are rejected in all modes.
2. **Every eligible pure function** generates operation and call-site obligations without annotations. Include arithmetic limits, division, indexing, collection limits, nominal construction and preservation, callee preconditions, explicit `unreachable` traps and termination. Preserve the baseline's unified termination graph and rejection rules for invalid recursion. Unproved termination cannot be repaired by adding a runtime guard.
3. **Unresolved operations** keep their checks. For ordinary arithmetic and collection operations with complete runtime guards, a counterexample or inconclusive proof means `RuntimeGuarded`. Report any witness prominently without claiming safety. For example unrestricted `add(a: Int, b: Int)` keeps the overflow trap. A validated violation of an invariant, precondition at an internal call, or explicit `unreachable` blocks verification. An unresolved obligation with no complete executable guard also blocks. Rejecting an invalid external input at a checked boundary is expected. A typed business failure is a valid outcome.
4. **Checked entry is the default.** External, foreign, effectful and unproved callers must establish all argument invariants and preconditions before unchecked entry. Include direct same-package calls and callbacks. Public facades and decoders retain their checks. Failed entry uses existing boundary or contract errors. A body proof conditional on a precondition cannot authorize bypassing it.
5. **Optimization is local.** Only unconditional safety evidence under the baseline trust policy for the exact operation, path, input representation and dependencies can remove its guard. No rule, test or model verdict alone licenses erasure. A build lacking that evidence uses checked code. Proof-only declarations add no production execution or bundle payload. An `Array.fold` invariant is such a proof step. Only `--runtime-check-specs` evaluates it.

`ProvedSafe` means that for every well-formed input satisfying the precondition a pure function terminates with one `Ok` or declared `Fail`, without a defect, interruption, unsafe operation or external effect, under the reference semantics and enumerated baseline trusted computing base. Preserve v3.3 §1.2 exclusions. A function with unresolved executable guards is `RuntimeGuarded`.

The manifest (§7) can require unconditional safety for selected functions. For those functions and all paths used to establish a proof, both a safety refutation and unresolved safety block that proof. Proving a call safe on a rule's restricted input domain is sufficient for that rule only. It never promotes the function globally. A required guarantee cannot silently become a runtime check.

A baseline proof-dependent privilege such as `@commutative` still requires proofs of precondition and full-outcome symmetry. Unsupported evidence disables the privilege. Legacy raw-entry restrictions in §5.4 apply at every unchecked entry.

## 4. One rule surface

```ebnf
declaration = [ "pub" ] [ "check" ] "rule" label [ "from" label ]
              [ "for" (inputs | run) ] [ "when" headExpr ] block
            | [ "pub" ] "summary" "rule" label "for" localFunction block
inputs      = binding { "," binding }
binding     = identifier ":" type
run         = "run" "of" qualifiedName [ "using" identifier ]
              [ "within" identifier ]
label       = stringLiteral
```

Keywords are contextual. Existing block, type, label escaping, named argument, head-expression and scope rules apply. A label is nonempty and unique in its module. Package, module and decoded label identify a rule. `from` records reviewable provenance, never authority. A rename is a delete and an addition until explicitly matched in review. Rule declarations have no value at runtime. Private rules belong beside the implementation or in a normal importing module. Public rules expose only public types and names.

| Form | Required to pass verification | What a caller may use |
|---|---|---|
| Closed `rule` | Evaluate once with no free variables, obtaining true | No general fact |
| Input `rule` | Prove for every admissible tuple | A proved ground instance under §5 |
| `check rule` with inputs | Execute the locked sample plan | Nothing |
| `summary rule` | Prove an explicit function summary | The proved relation at eligible call sites |
| `rule` over a run | Prove the unrestricted property, or exhaust the declared finite model when scoped by `within` | No function summary |
| `check rule` over a run | Complete the locked bounded schedule plan | Nothing |

Only proved input and summary rules may be published with `pub`. Reject `check` on a closed example, `when` without binders or a run, and `check summary`. No automatic downgrade exists. A developer can exercise any rule before its proof finishes. Passing those samples does not meet a proof requirement.

### 4.1 Inputs and outcomes

An input rule quantifies over the well-formed domain D of its binders. For a proof, establish that the optional guard G is defined throughout D, some input in D satisfies G, and the body is defined and true for every such input. Without a guard G is true. Replay an inhabitation witness before accepting. An empty domain or false guard is `Vacuous`. An inability to decide is `Unknown`. A `check rule` instead evaluates the guard for each generated input and checks the body for each admitted input. An undefined guard fails the check. Count only admitted inputs. Report rejected attempts separately. Zero admitted inputs never passes.

Every permitted operation, including `spec fn` bodies and contract-only measures such as `Array.sum_by` and `Array.prefix_sum_by`, must have one reference evaluator for testing and replay. In the test harness lower these to exact reference operations (for example, `BigInt` on JS), never unchecked JS `Number`. Use exact integers and scaled decimals for contract arithmetic even when an intermediate exceeds the program representation. Derive tests and solver obligations from the same checked expression. Differentially check any optimized evaluator and the logical encoding against that reference. Reject operations lacking executable semantics. Authors never supply a second predicate to make a rule runnable.

A rule is a pure, synchronous, terminating Boolean block in the existing exact contract domain. Calls into application code use ordinary program numeric semantics. Check conversions at that boundary. Guard every partial term by its actual evaluation path. A called function's `requires` is an obligation, never an implicit filter. Use the function's existing domain type to avoid repeating constraints. A rule may call several functions, compare two inputs, or constrain only one observable field.

`capture(f(args))` is a contextual rule expression on a direct fallible call. Evaluate arguments exactly once, left to right in the enclosing context. Check `requires` as definedness, then invoke the callee once. Capture only its declared outcome as `Ok(value) | Fail(error)`. For `capture(f(g(x)?))`, a failure from `g` propagates to the enclosing handler or falsifies the rule. A failed precondition never becomes `Fail`. Match the captured outcome exhaustively to state an expected error. A fallible call outside capture must use existing failure syntax. A failure propagated out of the rule through `?` falsifies it. A caught failure follows the actual handler. A defect or an invalid operation never counts as an expected failure. These semantics must agree in the interpreter, verification IR, generated tests and replay.

```taut
rule "reject negative inputs" for x: Int when x < 0 {
  match capture(half(x: x)) {
    Ok(v) => false,
    Fail(e) => e == E.Neg,
  }
}
```

For the pilot, a captured outcome or fallible summary must be matched immediately with separate exhaustive `Ok` and `Fail` arms. For each such match in a quantified rule or summary require a witness under its actual domain and path for each outer arm whose expression is not the literal `false`. Thus `Fail(e) => true` cannot let an always-failing implementation satisfy a promise about successes. To explicitly exclude an outcome, give that arm the literal `false`. A reachable excluded arm refutes the rule. A required arm proved unreachable makes it `Vacuous`. Unknown reachability blocks proof. Samples must hit required arms or report insufficient coverage. Closed rules check only their specific execution. Match nested declared error variants exhaustively. Reachability alone does not prove a branch correct.

### 4.2 Summaries without a second implementation

An infallible function binds `result` to its return value. A fallible function binds `outcome` to the full sum, with the match rules above. Reject name collisions in the summary scope.

```taut
summary rule "partition preserves the input total" for split_even {
  Array.len(result) == parts &&
    Array.sum_by(result, fn(x) => Sum.from_int(x)) == Sum.from_int(total)
}
```

Here `split_even` declares bounded `total` and `parts` and a sufficiently wide `Sum` domain is in scope. A summary binds the function's original parameter names, types and preconditions. Test it by calling the implementation once and checking its actual result or outcome. It does not call the function a second time. Check it against every return and propagated failure. Use this form for induction or an explicit full-outcome relation. A non-recursive input rule can already serve as a summary under §5. Use only one form for a given claim.

## 5. Proof dependencies and diagnostics

Build a single graph of bodies, rules, invariants, summaries, helper lemmas and dependencies. Prove safety and summaries in dependency order. An obligation cannot assume itself directly or via a caller. Recursive groups must prove the declared measure decreases on every recursive edge, with hypotheses only for strictly smaller inputs. Reject all other proof cycles. An unproved or tested claim contributes no premise.

Use these call rules in dependency order, breaking ties by stable declaration order.

1. A fallible call has sort `Outcome(T, E)`. Branch on its discriminant and preserve payloads through every exit, including propagation and catch. Never assume an opaque call succeeded. Facts about a callee require a separate safety and termination justification for the relevant arguments.
2. At recursive edges use only the justified induction hypotheses. Across packages use only published types and proved public summaries. Conjoin all eligible summaries for a callee. A private summary is visible only inside its package. A public summary requires a public function. A public function marked `@transparent` also publishes its body, so a caller in another package may unfold it. Use it for constructors and getters, whose summary would only repeat the body. The body becomes part of the locked policy, and the caller still depends on the callee's own safety proof. Every other body stays opaque across packages.
3. At non-recursive calls within a package, first try proved summaries alone if available. For missing summaries use the body directly. On inconclusive summary reasoning or a counterexample that cannot replay, retry once with eligible bodies in place of their summaries. If replay pinpoints divergent calls, replace only those. Otherwise replace all eligible summarized calls in stable call order. Never assert both representations of one call in the same query. Pin expansion limits and retry strategy in the compiler version. If expansion exceeds the normalized term budget, stop with a resource diagnostic.

A proved input rule with one direct application call `f(x₁, …, xₙ)` or `capture(f(x₁, …, xₙ))` on all its distinct binders in declaration order also supplies a derived summary. For a captured call substitute the entire outcome, including failures. Substitute the actuals and the captured result at each resolved call to that function. Prove the domain and guard first. Attach the relation only to branches that evaluated the call or retain the full conditional, including its paths that skip the call. Never turn a conditional result into an unconditional postcondition.

Other proved input rules are available only by an explicit ground invocation `use_lemma(Module.rule("label", …))` in proof context with its arguments in binder order. Use `rule("label", …)` as the inner invocation for local rules. Both forms require an already proved dependency, respect visibility and exclude any pending proof in the current cycle. The literal label resolves statically in the named module, using the named-lemma form. Never introduce unchecked universal axioms.

Preserve v3.3 contract well-definedness, array equality, typed pattern paths and trust tracking. Emit shared solver terms once. Bound construction memory and term count before solver submission. Use fresh reset per obligation, canonical SMT-LIB2, pinned solver and encoding, seed zero and deterministic resource limits. Do not decide proof by wall time. A solver model is a candidate until replay against the original source semantics. An abstract counterexample that cannot replay yields `Unknown` with its modeling gap. A replayed failure shows the rule, concrete input or schedule, expected and observed values, source spans and replay command, subject to existing secrecy rules.

## 6. Runs derived from application code

The same mechanism applies to a library state machine, a UI, a handler, a queue consumer or a composition of services. An application does not need a separate verification implementation. A pure function without a run uses ordinary input rules.

### 6.1 Executions

An unscoped run begins at the actual machine initializer over all legal flags satisfying `when`. The initial state and initial commands count. At each step choose any admissible message, execute the real handler and observe its resulting state and ordered commands. A channel restriction limits delivered messages, not outputs. Every finite prefix counts, including length zero. A guard on a run filters initial inputs only. An unscoped proof must cover arbitrary run lengths. A depth cutoff never earns this result.

A scoped run starts at a resolved entry point with a named environment profile. `run of X` names an exported machine, application, service entry function or worker function using ordinary module resolution. Unscoped runs require machines. `using` selects one declared machine input channel and is legal only on an unscoped machine. For a scoped run the entry and its executable wiring determine the internal roots. Unresolved dynamic targets remain explicit host edges. A worker needs no UI declaration or artificial machine. The compiler follows the checked call graph, resolved layers, commands, routes, task spawns, subscriptions and storage bindings. Execute compiled code or a validated abstraction of its typed IR. Treat suspension, synchronization, external effects, cancellation and durability transitions as scheduling points. Never merge two potentially interacting steps without justifying independence. An async function or SQL transaction is not automatically an indivisible step. Model the actual isolation and commit boundaries. Recovery keeps exactly the durable state and reconstructs volatile state through the real initialization path.

Profiles describe the missing environment. They may set external implementations, admissible inputs, instance counts, state bounds, scheduler assumptions, resilience guarantees and fault budgets. Reuse library models for queues, storage and foreign services. A profile must never replace reachable Taut business logic with a handwritten happy path. An unresolved host edge needs a checked adapter, a declared model with assumptions, or an `Unknown` result. Show which steps ran real code and which used models. A model assumption must appear in evidence and must be reviewable.

The run extensions are reserved until stage 3. A pure-pilot compiler must reject run declarations, including `within`, rather than treating them as tested. At stage 3 `within recovery` selects the package's `[verification.profile.recovery]` table. Names must resolve in the typed entry graph or its declared hosts. Reject unused, duplicate, contradictory or missing bindings. A profile cannot declare application transitions or observations.

The compiler supplies a read-only, verification-only `Snapshot(X)` type projected from the selected entry's typed state, named tasks, durable records and declared host events. `snapshot` is the implicit value of that type at each observation. Use ordinary pure functions such as `pending(_ s: Snapshot(Checkout)) -> Bool` beside the entry. Enforce visibility and secrecy. Bind fields by stable qualified path, never dynamic string lookup. The example observes one saved unresolved attempt, its acceptance or decline, and actual provider charges for that order version. A local command count alone is insufficient.

The following is the profile contract. The right column describes the checkout fixture. Stage 3 must freeze a typed binding format for each field and validate it against both checkout and a non-UI worker before accepting profile syntax.

| Field | Checkout recovery fixture |
|---|---|
| `instances`, `inputs` | Two checkout clients for one order version, one handler, one provider, distinct operation keys |
| `capacity`, `faults` | Three simultaneous server jobs. A full queue blocks submission until capacity frees. At most one server crash and one lost reply. Retries reuse the finite keys. |
| `hosts` | Committed storage survives restart. Provider remembers outcomes by key. |
| `weak_fair`, `strong_fair` | Weak fairness for restart and processing and delivery of each continuously enabled job. Strong fairness for each waiting client's repeatedly enabled retry, since the queue can fill and drain. |
| `terminal` | Reference to a pure predicate over the entry snapshot identifying expected termination. Here both clients have completed and all jobs have drained. |

The example's [HTTP handler](../examples/checkout/test/Checkout.test.ts#L496) is currently TypeScript. Its handwritten simulation must remain visible as an assumption until the handler is executed or derived. Never label the current prototype an end-to-end proof.

### 6.2 Temporal predicates

A run block contains a single predicate. `never`, `at_most` and `final` use a machine root. `always` and `leads_to` use Boolean snapshot expressions. A `when` clause binds only `flags` for a machine with flags, or the entry's named initial parameters. An unscoped machine has snapshots of its typed state and the current output commands. State observations are pure expressions over the named snapshot. Command observations count occurrences in the transition, including initialization. Bind each observation to a checked field, pure projection or declared external event. Reject missing or ambiguous bindings.

| Predicate | Obligation |
|---|---|
| `never State.X` or `never Cmd.X` | No visited state or emitted command has that constructor |
| `at_most n Cmd.X` | The total occurrence count on each run is at most the nonnegative literal n |
| `final State.X` | After reaching X the entire machine state, including payload, stays equal |
| `always P` | P holds at every snapshot |
| `P leads_to Q` | At every position satisfying P, Q holds there or later on every fair infinite continuation |

Reject `leads_to` without `within` or under `check rule`. For progress checks, terminal states repeat their final observation forever. A nonterminal state with no enabled action is a deadlock and fails the scoped run. A `terminal` predicate cannot suppress an enabled transition. Record fairness per action instance, including the client or job identity. Omitted actions have no fairness guarantee. Faults may never be fair. Weak fairness requires that a continuously enabled action eventually runs. Strong fairness requires infinitely many executions if enabled infinitely often. Never infer fairness from a working network or a testing timeout. Reject impossible initial states and empty fair behavior sets. Every reachable prefix must admit a fair continuation, otherwise report inconsistent assumptions. Report antecedents never reached as vacuous. Do not condition safety on eventual progress.

Exhaustive finite checking needs a closed graph of all reachable states under the profile, including live tasks, channels, timers, durable data, faults remaining and property monitors. Validate state equivalence and any reduction used for the claimed property. For liveness search reachable fair accepting cycles in the product with the negated property, preserving fairness through reductions. A failing progress witness includes the prefix and repeating cycle. A graph search showing that settlement is possible from every state does **not** prove eventual settlement.

A stated model bound limits the theorem. A capacity must define what happens at the limit, such as blocking with an explicit enabling condition or a visible rejection. Exhausted fault budgets disable the corresponding fault actions. Compute enabledness and fairness after applying these semantics. Report how often each bound was reached. A search budget limits the work. Record both. Cutting off work, dropping an enabled edge, losing states to an unvalidated hash collision or reaching a memory cap precludes an exhaustive result. Bounded scheduling may find and shrink failures. It cannot certify liveness. A bounded response deadline is a separate safety rule. A bounded search for a liveness counterexample that finds none reports incomplete progress evidence.

## 7. Evidence and verification commands

Store the requirement separately from the observation. Preserve multiple observations of one rule without merging them into a green module badge.

| Result | Scope and authority |
|---|---|
| `Proved` | Universal under stated domain, operational semantics and baseline TCB. Includes checked induction or exact enumeration of the entire actual input domain. |
| `ProvedModulo(deps)` | Conditional on extra assumptions or unverified dependencies. Cannot discharge a required proof or remove guards. |
| `Evaluated` | A single closed rule ran successfully. |
| `Tested(n, plan)` | n admitted cases passed the versioned sample plan. |
| `Bounded(n, plan)` | n schedules completed. Report remaining choices and truncation when known. |
| `ModelChecked(profile, states)` | Exhaustive for that finite model and assumptions only. |
| `Refuted(witness)` | A replayed failure in the indicated semantics, distinguishing modeled from concrete observations. |
| `Vacuous`, `Unknown`, `ResourceLimit`, `Unchecked` | No positive claim. Include the reason and work completed. |

Only a result for the current code can satisfy an obligation. `RuntimeGuarded` is a safety disposition, never evidence for a rule. Each result identifies source, scope, trusted dependencies, semantics, method, replay information and dependency fingerprints. A validated failure of a given claim dominates a pass for that claim. Conflicting observations invalidate reuse and require investigation. Only a passing result of the required class and matching scope satisfies §4. A time-limited editor preview may be partial. CI cannot silently weaken a requirement.

- `tautc check` resolves and typechecks the code and rule graph without proof search.
- `tautc test` executes examples and test plans. Run affected proof candidates as quick checks when no valid proof exists. An explicit replay always runs.
- `tautc verify --ci` requires all declared rules and the safety policy of the selected packages. It applies the corresponding example, test, model and proof obligations. A verified release must apply the same gate to every reachable package and reviewed project rule. Fail nonzero on missing, stale, truncated or insufficient required evidence. Show the failed requirement independently of any successful samples.
- `tautc audit --diff` applies §8. Existing simulation and interaction commands continue to expose schedules and browser witnesses. JSON output carries the same evidence as human output.

Author policy once in `taut.toml`. These are the pilot's default plans, shown with one optional static safety selection. Omit `require_safe` for an empty selection. `require_safe` accepts only qualified functions declared by this package. Resolve all selected declarations and reject stale entries.

```toml
[verification]
require_safe = ["Ui.Tabs.next_tab"]

[verification.samples]
seed = 0
admitted = 2000
attempts = 20000

[verification.schedules]
seed = 0
completed = 64
steps_per_schedule = 10000
```

In the pilot, the package-wide defaults apply automatically. Counts must be positive, attempts at least admitted, and seeds unsigned 32-bit integers. Generator, scheduler and deterministic per-case resource settings are pinned by the toolchain version. Maintain a separate stable stream per rule. Coverage requirements in §4.1 apply automatically. If a valid finite domain is enumerated completely before reaching a requested count, that satisfies the count. Report actual coverage and exhaustion. Do not promote the result to proof without the exact enumeration checks. Truncating a schedule at its step limit is incomplete, even if the scheduler started the required number.

A sample plan fixes generator version, seed, required admitted count, rejection and resource bounds, and coverage obligations. A schedule plan fixes the scheduler, seed, fault profile and required completed count or full exhaustion. Validate generated values through the declared domain. Include boundary values and shrink valid failures. Never count rejected inputs toward coverage. CI plans use reproducible work limits. A plan that cannot be resolved or executed fails verification.

## 8. Review and incremental work

**Policy.** The lock is generated from source and manifest declarations, never an additional place to author a rule or plan. Regenerate a candidate with `tautc lock` and check consistency in CI. Extend [`taut.contracts.lock`](../compiler/pkg/taut_verify/src/lockfile.blood) with package modes, rule identities, resolved statement and domain hashes, required evidence, selected static safety obligations, protected baselines, dependency and trust metadata, generator plans, model scope and fairness assumptions. Keep [`taut.lock`](../compiler/pkg/taut_driver/src/pkg_lock.blood) for packages. Do not commit transient timings, caches or solver output as policy.

Compare with the trusted merge base in CI. Treat private proof helpers and private summaries of private functions as implementation details. Their edits need ordinary review if no protected claim, locked safety obligation, visibility, exported summary or trust assumption changes and all affected callers reverify. All other rules, including private input rules, remain protected. Require owner review for protected rule removal, change or narrowing, switched modes, weakened evidence, policy changes and any change to a contract, public domain, assumption, exposure, capability, authority, realm, schema or wire guarantee covered by the prior gates. Preserve the v3.4 platform audit fields. An edited candidate lock cannot grant its own approval. No approval turns a failed mandatory proof into a pass. Changing its required class demands an explicit reviewed source and policy change.

**Refactors.** An identical checked graph under identical semantics and trust has no behavior change to review. A body edit alone receives ordinary review when obligations pass. Determinacy and a literal level play no role. Compare old and new eligible pure bodies using the same well-formed input, equivalent preconditions and full observable `Ok` or `Fail` values. Include changed helpers or proved relational summaries. Never identify two changed dependencies by name alone. Reject changed trust, domains, effects or exposure from this comparison. Report `Equivalent`, a replayed difference, `Ineligible` or `Unknown`. A comparison never approves a policy change, substitutes for a rule, or transfers proof by itself.

**Cache.** Track dependencies per safety obligation, function, rule and model. Key reuse on normalized typed semantics, referenced types and invariants, proof premises, unfolded bodies, imported summaries, toolchain, solver options, stdlib, trust, model, plan and target where relevant. Include all generated and handwritten adapters on the observed path. Record each dependency's resolved identity, package mode, trust digest and resolution strategy, including the unfolded body hash or the ordered set of summary hashes used. Key on summary availability even for failed attempts, so introducing a new summary invalidates obsolete diagnostics. An opaque implementation change requires re-establishing its summary and trust before reusing callers. A private unrelated edit must not invalidate a proof. Preserve aggregated transitive evidence even on local proof hits. Cache incomplete results separately for diagnostics. Never promote them to passes. Local cache entries accelerate development only. Verified CI must recompute or authenticate exact CI attestations per v3.3 §4.3.

**Fast path.** Typecheck first. Schedule affected quick checks, then proof and graph exploration off the editor path. Cancel stale jobs. Publish results only against matching dependency keys. Deduplicate identical work across commands within a build. Once a proof is valid, skip generated tests for that exact fact on the covered domain and execution layer. Never drop an independently sourced example, integration check or backend differential test merely because an implementation proof passes.

## 9. How work disappears

Remove a test only after identifying the same observation, admissible inputs, execution layer and failure policy in an enforced rule. Require at least as strong a guarantee. Keep tests that also observe a different property, or split them. A reviewed migration records the mapping once. No permanent duplicate test manifest is required.

| Case | Retire | Keep |
|---|---|---|
| Uncontrolled popover | Duplicate state helpers, contracts and tests once the state is gone | Activation, dismissal, focus and accessibility in a browser |
| Tabs | Pure wrap examples subsumed by the cyclic rule | Keyboard interaction, rendering and compiler conformance |
| Even split | Pure sum and length loops once proved over the actual returned array | Fairness and remainder order until separately covered |
| Checkout | Repeated pure acceptance cases covered by a two-way rule over adapter and machine | Failure branches outside its scope, decoding, persistence, provider behavior and crash recovery |

A rule saying only “a mismatched order cannot be paid” admits discarding all replies. Require the positive direction as well when that is the policy. A proof about `Uncertain` alone cannot retire a test about `Sending`. A proof about one client cannot retire a two-client schedule.

## 10. Adoption and conformance

1. **Soundness first.** Maintain parity with the frozen verifier on the failure propagation probe, handle exits through `?` and handlers, verify checked entry, order laws after their dependencies, validate replay, erase proof helpers from production artifacts, share solver terms and cap construction memory. Until modeled, a dependent claim is unknown. An unexplained disagreement blocks rollout. A native proof contradicted by a replay is always a blocker. A solver-only reference refutation that cannot replay must be investigated and independently reviewed before classification as reference incompleteness. This classification neither changes the frozen oracle nor waives required differential parity.
2. **Pure rules.** Run the acceptance fixtures with the same policy as the standard library, packages and applications. Check generated cases against execution and compare proof results with the reference semantics.
3. **Runs.** Support single-machine induction, then finite composition from executable roots and reusable effect models. Gate a general release on a non-UI worker and a multi-party checkout. Never silently accept an unsupported run.
4. **Application coverage.** Require checked calls across package boundaries and verify dependencies under their own locks. Use the same commands for every template.

Mandatory acceptance cases are for the pure pilot unless marked **Stage 3**. Run the failure propagation probe as a prerequisite, before enabling the pilot.

| Input or change | Required observation |
|---|---|
| [Failure propagation probe](verification-review/round2/opus56/probes/question_mark/bug/src/M.tt) with `-1` | Both callers return the declared error. The no-failure promise must be refuted with replay, never proved. Include matched catch, rethrow and always-fail controls. |
| Empty guard, invalid divisor in a reachable claim, proved caller depending on a sampled claim | Vacuous, failed definedness, and refused dependency respectively |
| Unrestricted addition at maximum Int plus one | Checked overflow and a diagnostic. A required safety policy fails with the same witness. |
| Success-only property with an always-failing implementation, or a failed precondition inside `capture` | Reject vacuous success. A contract defect never passes as an expected business failure. |
| Contract sum beyond program Int, nested fallible argument, unproved callee | Exact test and replay agree with the encoding. Preserve the outer failure. Neither a trusted premise nor erased checks may come from the unproved call. |
| [Tabs](verification-review/round2/opus56/cases/tabs/src/Tabs.tt) stalls at index 511 of 513 | Reproduce the wrong successor. An equivalent rewrite passes without level or determinacy gates. |
| [Split](verification-review/round2/opus56/cases/split/src/Split.tt) returns an empty array or corrupts a pushed share | Length or conservation fails even when an internal counter remains correct. |
| [Checkout](verification-review/round2/opus56/cases/reply/src/Checkout/Reply.tt) gets another order, a valid same-order canonical reply or an always-unknown implementation | Reject wrong identity, permit valid recovery under the declared policy, catch the always-unknown mutation. |
| A run declaration or `within` in the pure pilot | Reject with a diagnostic. Never report it as tested. |
| **Stage 3** · Crash after durable reservation before provider contact | Demonstrate the stuck recovery cycle under the specified assumptions. Include a retry with the stored key, a wrong-key mutation and a provider that forgets keys. |
| **Stage 3** · Bounded search ends before a known failing schedule | Report the bound, never exhaustive success. Check fairness and impossible-environment controls. |
| Rule and implementation changed together, lock rewritten in the same patch | Require review against the trusted base even if all proof obligations pass. |
| Unrelated edit, changed helper, changed assumption, unsupported foreign call, stale editor result | Reuse only unaffected evidence. An unsupported edge or stale result never earns proof. |

Measure cold, unchanged, unrelated-edit and changed-body latency on identical claims and inputs. Publish work counts, cache hits, peak memory, generated code size and runtime overhead. Compare against tuned property tests with shared examples and held-out faults. Track independent edit sites and retained tests. Report time to first useful feedback separately from time to required evidence. Reject a rollout that silently weakens guarantees, accepts invalid evidence or costs more ongoing work without closing a demonstrated gap.

The native implementation remains stock Blood. Apply the repository's differential, sanitizer and release gates. Run baseline-compatible behavior on Node and Bun against the frozen oracle. For new syntax compare desugared obligations with the reference subset where expressible and add independent positive and negative fixtures for new semantics.

## Informative validation notes

- In a temporary build at `464088f`, the §1 Tabs example lowered to today's `proof law` passed. Returning 511 at index 511 kept the function safe and refuted the rule. On input (511, 513), Node and Bun returned 512 for the original and 511 for the mutation.
- In both engines the frozen verifier refuted both [false caller promises](verification-review/round2/opus56/probes/question_mark/bug/src/M.tt). The native verifier marked both proved. The verified JavaScript returned `Neg` at −1. The direct-failure control was refuted by both verifiers.
- In the [explicit-result probe](verification-review/round2/opus56/probes/question_mark/works_today/src/M.tt), the frozen verifier refuted `r0` where native accepted it. Evaluating the body in the frozen interpreter on both engines returned true for all 1,001 allowed inputs. The widened control `r0_false` returned false at 1,001. Track the first discrepancy separately from the replayed failure above.
- A single reply rule took about 0.43 s in the [experiment](verification-review/round2/opus56/results/overlap.jsonl) and 7.2 s alongside the existing contracts. These workloads cover different obligations. This motivates tracking duplicate work and measuring edits under equal claims. It is not a speedup guarantee.

## Review record

Neon and Opus independently reviewed Draft 1 (`6d5bde5a`) and rechecked Draft 2 (`385eadac`). Both judged the pure pilot design implementable after the correctness prerequisites. This is a design review only. No implementation has passed these gates.

- Draft 2 separated migration modes, gave every rule one exact evaluator, closed failure and vacuity gaps, specified summary selection and made the contract lock a generated snapshot. It also distinguished bounded schedules from progress checking.
- Draft 2.1 incorporates the final review clarifications on captured calls, selective unfolding, package-local safety policy, differential discrepancies and stage-specific acceptance criteria.
- The typed profile binding format remains open for stage 3. The composed-run examples are design targets until that format, effect models and executable wiring pass the stage 3 gates.

## Informative evidence

[Design synthesis](verification-review/README.md) · [Neon experiments](verification-review/round2/neon/REPORT.md) · [Opus experiments](verification-review/round2/opus56/REPORT.md) · [Failure replay](verification-review/round2/opus56/results/question_mark.txt) · [Finite checkout model](verification-review/round2/opus56/protocol/Checkout.tla)

These are research artifacts. The draft does not claim that automatic system extraction, per-rule caching or a native rules frontend ships today.
