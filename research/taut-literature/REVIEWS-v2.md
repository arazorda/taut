# Taut research proposal · Round 2 review

**28 December 2026 · [Draft 2](PROPOSAL.md) · [Round 1](REVIEWS.md) · Decision pending**

**Change the first deliverable.** The native verifier accepted a false contract in a two-module fold. That supersedes Draft 2’s statement that only false rejections had been demonstrated. The first test of a repair is whether the verifier rejects the incorrect program in both module layouts. Recovering proofs of valid programs comes next.

All three reviewers recommend verifier work first. They differ on the scope and on what should follow. This record proposes a sequence for discussion. No implementation, release restriction or specification change has been approved.

| Full review | Judgment | Priority after the verifier |
|---|---|---|
| [Opus 5.6 · Full independent review of Taut draft 2](t3-thread://v2/638f9825-df66-4e14-8471-71f821f1aefb/thread:delegated-task:command%3Amcp%3A52e4caf0-3eac-4765-8d82-3b3039331b14%3Adelegate-task%3Af10e9ce8-e6db-46e0-87ec-45592df2b983) · High | Revise the first deliverable around false proofs and callback ownership. | Fix simulator timers and prepare independent examples in parallel. |
| [Neon · Full independent review of Taut draft 2](t3-thread://v2/638f9825-df66-4e14-8471-71f821f1aefb/thread:delegated-task:command%3Amcp%3A52e4caf0-3eac-4765-8d82-3b3039331b14%3Adelegate-task%3Aeb018e87-65da-4617-81fc-ddab44966f5a) · XHigh | Broaden the verifier cases to multiple folds and distinguish solver failures from refutations. | Establish reliable audit decisions, then address timers and optimized code generation. |
| [Astra 6.3 · Full independent review of Taut draft 2 · retry](t3-thread://v2/638f9825-df66-4e14-8471-71f821f1aefb/thread:delegated-task:command%3Amcp%3A52e4caf0-3eac-4765-8d82-3b3039331b14%3Adelegate-task%3Ab0bbadf8-cce5-4ab8-ab6d-047cc9f1abf6) · XHigh | Support the direction with stronger controls and separate checkpoints for identities and invoices. | Check the consumers of proof evidence and assess the shared pattern tree. Favor independent examples as the next product experiment. |

The reviews covered the whole document. Opus and Neon ran targeted programs. Astra’s completed review used source, tests, research and existing results after its first run stopped. The first run’s preliminary report of a project-wide approval remains separate from the confirmed proof failure below.

## 1. The result that changes the order

In Opus’s fixture a fold adds 7 per element. One postcondition requires 7 times the length. A second calls a specification helper requiring a prefix sum of 2 per element. For a singleton, the function returns 7 and the second clause requires 2. The correct control uses 2 consistently. The split version places the helper in another module.

I reran the four saved fixtures with clean native verification and with the frozen [program verifier](../../phase0/0b-verify/src/vcgen.ts#L7921) on Node and Bun. Phase 0B supports multi-module verification through `verifyProgram`. The single-module entry point alone would miss that comparison.

| Program | Helper location | Native result | Frozen result on both engines |
|---|---|---|---|
| Contradictory contract | Imported | **Proved, Complete** | Refuted |
| Contradictory contract | Local | Refuted | Refuted |
| Consistent control | Imported | Refuted | Refuted |
| Consistent control | Local | Proved, Complete | Refuted |

The arithmetic establishes the false proof independently of the frozen verdict. Phase 0B also rejects both consistent controls on two loop-invariant obligations. Record that disagreement explicitly under the repository’s parity requirement. Keep the frozen oracle read-only. A pass from either implementation in isolation cannot settle the discrepancy.

Opus also reported successful self-comparison and verified optimized compilation of the false case, a bounds trap during verification of a related project, and failed runtime contract evaluation for an imported specification helper. The follow-up reran the proof matrix only. No one demonstrated an incorrectly removed guard or a wrong arithmetic result caused by optimization. Self-comparison says nothing about approval of a change between different projects.

### Acceptance criteria for the first change

1. **Preserve the meaning of each callback.** The [sum registry](../../compiler/pkg/taut_verify/src/vcgen.blood#L2094) records a syntax index and declares symbolic functions over an array and, for prefixes, a count. [Fold induction](../../compiler/pkg/taut_verify/src/vcgen.blood#L2985) evaluates callback bodies in the current context. Preserve the defining module, resolved symbols, types and captured values across inlining. Compare with [frozen capture arguments](../../phase0/0b-verify/src/vcgen.ts#L5799) and [active prefix uses](../../phase0/0b-verify/src/vcgen.ts#L6032). Treat the proposed cause as a diagnosis to test.
2. **Keep value equality and safe evaluation separate.** Two calls to the same helper with different offsets must remain distinguishable. Include different private definitions sharing a name, [separate bindings and a zero prefix](../../phase0/0b-verify/tests/verify_cores.test.ts#L1631), [checked conversion](../../phase0/0b-verify/tests/verify_cores.test.ts#L1750), [changed callback preconditions](../../phase0/0b-verify/tests/audit_diff.test.ts#L655) and [existing native controls](../../compiler/tests/diff_verify.ts#L891). Preserve the individual safety obligations and expected audit reasons.
3. **Fail conservatively.** Where a callback’s meaning cannot be established, withhold bare proof and any authorization that depends on it. A solver error needs an explicit diagnostic. Validate both module layouts, cold and warm builds, clean CI, runtime contract checks and emitted behavior. Keep public ingress checks intact. No blanket change to all module imports is justified by this sample.
4. **Then restore valid proofs.** Retest captured offsets, literal arithmetic across calls, bare rounding constructors, multiple folds and the [first-round invoice cases](REVIEWS.md#a-false-refutation-can-be-reproduced-without-an-invoice). Separate minimal identities from outstanding invoice obligations. Preserve rejection of body-only changes. A coordinated policy change should prove against its own complete contract while remaining blocked against the original for the expected semantic reason.

## 2. What Neon added

### Two folds expose more than an array-type mismatch

I reconstructed Neon’s counting example. Two arrays have length at most five. Each fold starts at zero, adds one and maintains both `acc == i` and equality to the prefix count. The result is the sum of the lengths. The [initial](../../compiler/pkg/taut_verify/src/vcgen.blood#L2930), [step](../../compiler/pkg/taut_verify/src/vcgen.blood#L2985) and [final](../../compiler/pkg/taut_verify/src/vcgen.blood#L3052) rules iterate over the whole sum registry.

| Input types | Native failed obligations | Frozen result on Node and Bun |
|---|---|---|
| Array of integers and array of records | 8 of 17, starting at obligation 9 | Proved, Complete, 13 of 13 passed |
| Two arrays of integers | 2 of 17, obligations 15 and 16 | Proved, Complete, 13 of 13 passed |

Neon observed incompatible SMT sorts for the mixed case. I confirmed the verdicts and counts. Returning just the second count still left failures in both variants. Filtering by array type alone would leave a discrepancy to explain. The native JSON does not establish a solver process crash.

<details>
<summary>Counting fixture used for the follow-up</summary>

```taut
module Lengths
level L3
realm shared
import Core.Array
pub struct Box { n: Int }
@complete
pub export fn count(xs: Array(Int), ys: Array(Box)) -> Int
  uses {}
  requires Array.len(xs) <= 5 && Array.len(ys) <= 5
  ensures outcome == Ok(Array.len(xs) + Array.len(ys))
= {
  let a = Array.fold(
    xs,
    init: 0,
    invariant (i, acc) => acc == i && acc == Array.prefix_sum_by(xs, i, fn(x) => 1),
    step: fn(acc, x) => acc + 1,
  )
  let b = Array.fold(
    ys,
    init: 0,
    invariant (j, acc) => acc == j && acc == Array.prefix_sum_by(ys, j, fn(y) => 1),
    step: fn(acc, y) => acc + 1,
  )
  a + b
}
```

For the same-type comparison, change only the second parameter’s element type to `Int` and give the standalone module its own name. For the second-count control, return `b` and change the expected result to `Ok(Array.len(ys))`.

</details>

### A replay can succeed without implicating a callee

I checked three complete functions with an integer input constrained to 1 and expected result 3. Native verification proved the literal 3. It refuted both `Text.utf8_byte_len("abc")` and `Text.utf16_len("abc")` and labeled both `ModularSpecGap`. Neither calls a user-defined function. Phase 0B proved the UTF-16 case and refuted the UTF-8 case on both engines.

The [replay path](../../compiler/pkg/taut_verify/src/vcgen.blood#L7217) assigns this label after a successful concrete execution. Require evidence of an opaque callee whose contract permits the disputed outcome before making that diagnosis. Preserve [each solver result](../../compiler/pkg/taut_verify/src/vcgen.blood#L5615) alongside the [function summary](../../compiler/pkg/taut_verify/src/vcgen.blood#L5804). Record genuine refutations, unsupported reasoning, solver errors and resource exhaustion separately. A single summary can hide mixed results.

### A report and its final decision can disagree

- **Imported contracts.** Neon changed an imported predicate from positive to nonnegative. The caller was marked equivalent while the project was blocked on the helper. An equivalent inline refactor also blocked. The [comparison context](../../compiler/pkg/taut_verify/src/audit_diff.blood#L745) starts with empty project lookup tables. Test the caller’s relation, transitive dependencies, project verdict and process exit independently. The observed project block limits what this example establishes.
- **Wire compatibility.** Neon observed `WireIncompatible` with success in ordinary audit. The [existing CLI tests](../../compiler/tests/diff_audit_cli.ts#L562) explicitly expect zero exit status alongside [that finding](../../compiler/tests/diff_audit_cli.ts#L589). The [ordinary JSON flag](../../compiler/pkg/taut_driver/src/main.blood#L1178) reflects diagnostics. The [semantic verdict](../../compiler/pkg/taut_driver/src/main.blood#L178) combines semantic and structural findings without directly consulting wire issues. Other checks blocked the L3 examples. Require the approval path to enforce SPEC §§4.5 and 5.3 and explain the wire reason. Decide how report-only clients migrate before changing exit behavior. Test both deployment directions and rollback.
- **Warm proofs.** [Cached reports](../../compiler/pkg/taut_driver/src/verify_cli.blood#L447) lose details. [Verified builds](../../compiler/pkg/taut_driver/src/main.blood#L1617) can consume cached results, while [semantic audit](../../compiler/pkg/taut_driver/src/main.blood#L163) recomputes proofs. Neon observed correct invalidation for a downgraded dependency. Restore missing details or mark them unavailable. Compare authorization and emitted checks for each consumer.

## 3. Simulation and the remaining choices

Neon reproduced a seed-dependent pass and failure for equal deadlines through the public CLI on both engines. Each run explored one schedule. The seed-to-order mapping differed from the earlier embedded harness. Opus used the double-reservation fixture. I checked the saved outputs for 60 Node seeds and 11 Bun seeds. Every run detected the race without sleeps. Every run with equal sleeps passed after one schedule. Unequal sleeps also passed after one schedule.

The [scheduler](../../compiler/pkg/taut_js/src/sim_runtime.blood#L52) services one timer and returns to runnable work. This explains why other fibers may be absent from the choices at a keyed write. **The observed limit is real.** Whether the missing interleaving belongs to the intended model depends on the timer rules. Define simultaneous wakeups and time advancement separately. Compare outcomes allowed by those rules, outcomes reachable by exhaustive enumeration of the implemented rules, and outcomes found by reduced search. Preserve stop reason, effective seed, distinct schedules and distinct outcomes. Report the smallest replay found unless minimality has been established.

| Area | What to carry forward |
|---|---|
| Optimized execution | Extend [generated comparisons](../../compiler/tests/fuzz_codegen.ts#L1215) to eligible optimized modes, complete nominal error payloads and first observable failures. Test the [actual interval threshold](../../compiler/pkg/taut_js/src/emit_expr.blood#L8552) separately from function proof eligibility and fusion. Reconcile interval-based omissions and [helper inlining](../../compiler/pkg/taut_verify/src/vcgen.blood#L4071) with the frozen rules. No arithmetic miscompilation was demonstrated. |
| Patterns | The [existing divisor case](../../phase0/0b-verify/tests/verify_cores.test.ts#L317) and reviewer probes support separate obligations. [Lowering](../../compiler/pkg/taut_interp/src/lower.blood#L446) still leaves the tree root unset. SPEC §2.2 requires the shared tree. Scope the migration separately and demonstrate that all consumers use the same alternatives and bindings. |
| UI | Neon observed rejection of a block inside a transparent link in a paragraph. The [checker permits direct table rows](../../compiler/pkg/taut_typecheck/src/check_view.blood#L112). A browser hydration failure remains untested. Compare rendered markup, parsed DOM and actual hydration before prescribing a syntax restriction. |
| Agent guidance | The [bootstrap summary](../../compiler/pkg/taut_driver/src/spec_json.blood#L7) reports compiler 0.1.0. The tested CLI reports 1.0.0. Use independently versioned study materials until the 733-byte summary can serve as a real reference. |
| Product evaluation | Keep ordinary examples advisory. Seal fresh policies and measure authoring cost, hidden faults caught, stale tests and false alarms before recruiting reviewers. Separate author independence from code visibility. Include correct revisions and hidden policy, implementation and boundary errors that pass visible examples. Compare examples with an equally brief requirements summary. Predeclare decision thresholds and account for excluded tasks. The [four-arm comparison](../../phase0/0d-audit-pilot/protocol.md) and [UI evaluation](../../compiler/PHASE3B_REPORT.md#L133) remain open. |

## 4. Proposed order for the owner’s decision

1. **Stop false proofs first.** Require the cross-module controls, well-definedness checks and explicit handling of unsupported cases before widening callback sharing. Escalate any demonstrated incorrect project approval to the same priority.
2. **Recover valid proofs and reliable decisions.** Track multiple folds, the invoice matrix, diagnostic accuracy and audit outcomes separately. Require the [repository gates](../../AGENTS.md) for compiler changes and document every remaining oracle disagreement.
3. **Define the timer promise and test it.** Prioritize the two-fiber comparison before expanding simulation claims. In parallel, prepare independent policy examples if an owner is available. Scope shared patterns and strengthen optimized comparisons without waiting for a human panel.
4. **Decide what merits product investment.** Agree on who owns expectations, acceptable false approvals, review time and maintenance cost. Keep new commands, automatic witness generation, proof formats, performance projects and additional backends outside the proposed first changes.

**Evidence limits** — The reviewed [proposal](PROPOSAL.md) has SHA-256 `d2ef84b6662e4de8bc31338c31655f3903018b09a59b4a201e32c0db37938fe4`. The review build used `e12fe33`. The verifier, JS, driver, audit and typechecker packages matched checkout `87ce92b`. Follow-up verification used `tautc verify --ci --no-cache --json`, Z3 5.5.0, Node 26.15.1 and Bun 1.4.5. These were targeted checks. No full phase gate, sanitizer suite, browser hydration run or human study was conducted for this record.
