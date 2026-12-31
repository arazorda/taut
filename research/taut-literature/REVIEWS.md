# Taut research proposal — independent review record

**28 December 2026 · [Draft 1](PROPOSAL-v1.md) · [Revised proposal](PROPOSAL.md)**

All three reviewers recommend revision. They agree that the team should establish what each tool result means before adding new commands. They favor different first experiments. This record describes the first draft and the evidence behind its revision.

| Review | First choice | What could change that choice |
|---|---|---|
| [Neon · Independent review of Taut research and plan](t3-thread://v2/638f9825-df66-4e14-8471-71f821f1aefb/thread:delegated-task:command%3Amcp%3A52e4caf0-3eac-4765-8d82-3b3039331b14%3Adelegate-task%3A22e5197c-ea75-4e5f-9399-acea93160a4a) · XHigh | Resolve verifier discrepancies first, then try an external comparison of examples in a timed human pilot. | Include a wrong policy that passes every supplied example. More false approvals would count against the tool. |
| [Opus 5.6 · Independent review of Taut research and plan](t3-thread://v2/638f9825-df66-4e14-8471-71f821f1aefb/thread:delegated-task:command%3Amcp%3A52e4caf0-3eac-4765-8d82-3b3039331b14%3Adelegate-task%3A029aa62e-73f4-4c74-b533-52be445673a8) · High | Use native tests to compare independently authored examples with examples written after seeing the implementation. | If the independent examples miss unseen defects or reject legitimate revisions too often, reconsider investing in new tooling. |
| [Astra 6.3 · Independent review of Taut research and plan](t3-thread://v2/638f9825-df66-4e14-8471-71f821f1aefb/thread:delegated-task:command%3Amcp%3A52e4caf0-3eac-4765-8d82-3b3039331b14%3Adelegate-task%3A3a0ac52f-b7e4-45a9-8012-f9c20a0f034c) · XHigh | Compare the simulator with an exhaustive reference on two fibers. | Stop expanding the model when an outcome is missing. First explain and reproduce the discrepancy. |

## What the follow-up checks established

The native probes used the review build whose 104 tracked compiler package files matched `e12fe33`. The four-case replay output matched [the recorded results](results.json) byte for byte. Targeted checks used Node 26.15.1, Bun 1.4.5 and Z3 5.5.0. These checks do not constitute a full phase-gate run.

### A false refutation can be reproduced without an invoice

The [frozen verifier](../../phase0/0b-verify/src/vcgen.ts#L5799) proved the following function complete on Node and Bun. Native `tautc verify --ci --no-cache --json` reported `Refuted` on `check_identity:Ensures:2`. Native semantic diff classified the postcondition as incomparable with itself. Replacing both occurrences of `offset` in the lambdas with `1` restored proof and self-equivalence.

```taut
module Billing.Invoice
level L3
realm shared

import Core.Array

@complete
pub export fn check_identity(xs: Array(Int), offset: Int) -> Int
  uses {}
  ensures outcome == Ok(0)
  ensures Array.sum_by(xs, fn(x) => x + offset) == Array.sum_by(xs, fn(x) => x + offset)
= 0
```

A second variant imports `Core.Decimal`, takes only `xs: Array(Decimal53(2))`, and uses `fn(x) => Decimal.mul(x, 0.1000d, to: 2, round: HalfEven)` on both sides. It also fails natively and proves under the frozen verifier. Both prove with `fn(x) => Decimal.mul_int(x, 1)`. The decimal variant has no captured tax-rate parameter.

| Invoice case | Frozen Phase 0B on both engines | Native verifier | Native audit against itself |
|---|---|---|---|
| Original invoice | Proved, complete | Proved, complete | Auto-approved |
| P5 with per-line ceiling | Proved, complete | Refuted, underdetermined | Blocked, incomparable |
| D10 with per-line half-even | Proved, complete | Refuted, underdetermined | Blocked, incomparable |
| D10 with a fixed 10% rate in all three relevant expressions | Proved, complete | Refuted, underdetermined | Blocked, incomparable |

The [native callback normalizer](../../compiler/pkg/taut_verify/src/vcgen.blood#L2017) rejects variables other than the lambda parameter. When normalization fails, [sum registration](../../compiler/pkg/taut_verify/src/vcgen.blood#L2094) allocates a distinct symbolic function each time. This supports Neon's diagnosis of lost callback identity. The literal-rate controls rule out attribution to the captured rate alone. A repair must preserve sharing for identical callbacks and distinguish different captured values, rounding modes and types. A simple reuse rule based on source text could conflate distinct computations.

The D10 trials with runtime contract checking passed 20,000 generated cases on each engine. A mismatched implementation failed 3,732 of the same inputs on each. That sampling supports further diagnosis. The small identity examples establish the discrepancy independently. D10 still conflicts with the written business rule. Correcting parity should allow a proof of that altered policy while keeping the original-to-altered audit blocked.

### A simulation pass can miss a reachable failure

With two spawned fibers sleeping for one tick before appending their identifiers through writes to the same key, seed 0 explored only BA and seed 2 only AB. With a budget of 64, the assertion requiring BA passed at seed 0 and failed at seed 2. Runs that collected outcomes without failing early still explored one schedule each. Without sleeps both orders appeared at each seed. Node and Bun agreed. This probe exercised the [embedded simulator](../../compiler/pkg/taut_js/src/sim_runtime.blood#L53) directly.

The scheduler can empty its search queue without covering the reachable outcomes. A separate Opus probe used inconsistent resource keys. Keep that as a test of declared independence, distinct from the equal-deadline case with consistent keys. Report stop reason, seed and explored count. A completeness claim requires an explicit state space and independent enumeration.

### Native tests can express decisions, but changing one can go unreviewed

A D05 test in the same module passed on the original and failed on the coordinated wrong policy on both engines. Both policies verified. Changing only the test's final assertion from `r == 1` to `r == r` on the original produced `AUTO-APPROVED` in semantic diff. This is a governance choice if the team relies on examples as policy evidence. The audit currently compares contracts. It cannot certify that an independent example remained meaningful.

The core template also blocked against itself with `UnderdeterminedBodyChange`. Its conservation contract is partial, so withholding automatic approval is consistent with the strict approval rule. The [diagnostic](../../compiler/pkg/taut_verify/src/audit_diff.blood#L304) suggests a body edit even when the input is unchanged.

### Diagnostic summaries have different meanings

- With the invoice and `--rlimit 1`, native verification returned `Unknown`. The [resource flag](../../compiler/pkg/taut_verify/src/vcgen.blood#L5589) never becomes true in this version. Capture the solver's reason before classifying a limit. Do not infer resource exhaustion from every unknown result.
- The first invoice verification reported `Proved`, `Complete`, 24 obligations and an independent clause. A warm hit reported `Proved`, `Unchecked`, zero obligations and no independent clause. [Cache reconstruction](../../compiler/pkg/taut_driver/src/verify_cli.blood#L447) supplies defaults. The observed discrepancy concerns missing detail. It does not by itself demonstrate incorrect authorization.
- [Semantic diff](../../compiler/pkg/taut_verify/src/audit_diff.blood#L826) does not request solver models. A first prototype can replay supplied inputs. Automatically discovering witnesses is separate work. Validate domain membership, distinguish observed behavior from outcomes allowed by a partial contract and redact secrets before exposing any model.

## Corrections for a future draft

1. **Test three optimization paths separately.** [Function-level eligibility](../../compiler/pkg/taut_verify/src/proof_cert.blood#L35), [local interval reasoning](../../compiler/pkg/taut_js/src/emit_expr.blood#L8552) and [fusion](../../compiler/pkg/taut_js/src/opt_pass.blood) differ. Trace one site before promising per-operation validation. No incorrect emitted arithmetic was demonstrated. Extend the [existing generator](../../compiler/tests/fuzz_codegen.ts#L1175) across optimized modes and compare complete failure payloads with the frozen oracle.
2. **Acknowledge the pattern architecture gap.** The [lowerer](../../compiler/pkg/taut_interp/src/lower.blood#L446) sets the match root to `NO_NODE`. The [interpreter](../../compiler/pkg/taut_interp/src/eval.blood#L5305), [verifier](../../compiler/pkg/taut_verify/src/vcgen.blood#L5110) and [JS emitter](../../compiler/pkg/taut_js/src/emit_expr.blood#L3104) traverse patterns separately. Test disjoint alternatives with different arithmetic obligations. The architecture differs from the frozen requirement even without a demonstrated erroneous output.
3. **Use the correct baseline.** The frozen Phase 0A TypeScript interpreter is the operational oracle. Native `tautc run` is another implementation to compare. Current `tautc spec --json` emits a 733-byte bootstrap summary. Compare versioned static references before proposing new CLI commands. Extend existing octagon, fusion, wire, transparent-link, machine and UTF-16 tests.
4. **Keep the evaluation honest.** The [pilot report](../../phase0/0d-audit-pilot/REPORT.md#L98) discloses modeled Dafny verification. Review prompts included strongly worded requirements that highlighted the disputed choices. Keep authoritative requirements, use neutral wording and unseen tasks, and measure both misses and false approvals. Model-reviewer recall cannot close human review or UI study gates. A small pilot can inform a larger study but cannot establish the preregistered effect sizes by itself.
5. **Require reproductions before assigning fixes.** Neon's cross-module audit, wire-verdict, invalid-model classification and table hydration concerns warrant focused tests. No incorrect approval or hydration failure from those paths was established in these follow-up checks. Avoid bundling those hypotheses with the confirmed verifier discrepancy.

## Decisions still open

- Which comes first after establishing a trustworthy baseline, scheduler coverage or a reviewer experiment?
- Should independently owned examples remain advisory or require explicit approval when changed?
- How much evidence must accompany each removed check? What coverage can simulation promise?
- Who can supply fresh policies and human reviewers, and what would justify a larger study?

The reviews support narrowing the proposal. They do not settle these product decisions.
