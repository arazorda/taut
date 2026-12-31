# Design proposal for a shadow verifier

**Status** Research proposal. The only new source form implemented here is a small experimental adapter. No normative spec, lockfile or compiler behavior has changed.

## The smallest language change might be no syntax change

Consider an ordinary request to reorganize a tab component without changing how selection works. The decision to wrap was already approved. Requiring the author to describe wrapping all over again invites them to copy the new branch, including any mistake. The reviewer needs an answer about the difference.

There are four ways to handle that request. These fragments use the same state invariant and branch body as [the executable cases](tabs.py). The first two use stock syntax. C and D are proposals.

**A. Exact contracts today.** Use a stable, independently understandable mathematical law when available.

```taut
level L3
-- inside next_tab
@complete
pub export fn next_tab(_ state: TabState) -> TabState
  ensures match outcome {
    Ok(n) => n.count == state.count && n.active == (state.active + 1) % state.count,
    Fail(_) => false,
  }
= { ... }
```

The result must be unique, the law must hold, and ordinary safety checks must succeed. An honest wrap-to-stop change requires changing the law, the branch and the product expectation. Audit can detect the law change. Partial public requirements still cause friction. This option is viable without redesign for small functions.

**B. Invariant only.** Use checked types to enforce valid states, then let a behavioral test define wrap.

```taut
level L2
pub struct TabState { active: Int, count: Int }
  invariant self.count >= 1 && 0 <= self.active && self.active < self.count

pub export fn next_tab(_ state: TabState) -> TabState = { ... }
```

An invalid index fails a proof. Stalling inside the valid range succeeds. The wrap-to-stop change touches the branch and test. This is a good default if the test has to run at a higher boundary anyway and universal wrap is not a supported guarantee. Today even an equivalent rewrite can be held by audit. Merely changing the header on A does not remove its postcondition work.

**C. Property-directed source.** Eliminate the source level for new code. For an infallible function allow this spelling.

```taut
pub export fn next_tab(_ state: TabState) -> TabState
  promises result.count == state.count &&
           result.active == (state.active + 1) % state.count
= { ... }
```

This is an optional assertion about an actual return value. In the [prototype](evidence/concise.proposed), one line expands to an L2 module and a normal outcome postcondition. The full proposal would keep ordinary `ensures` for functions with failures and might reuse that keyword in both forms. No conclusion depends on spelling. A programmer edits one behavioral rule and one implementation when the policy changes. A missing proof must be actionable. For instance, “next_tab returned index 511 instead of 512 for count 513.” A type alone cannot infer the product decision to wrap. For constructors, prefer existing ADTs over writing rules for copying every field.

**D. Compare the change.** Write the same executable code as B without the header. The compiler derives a one-use regression check from a previously approved revision.

```taut
pub export fn next_tab(_ state: TabState) -> TabState = {
  let next_idx = if state.active < state.count - 1 { state.active + 1 } else { 0 }
  TabState { active: next_idx, count: state.count }
}
```

On a pure refactor, the only authored change is to the branch. A stop-at-end request should produce a decision for a person to review, for example “at index 1 of 2, old 0, proposed 1.” The user authorizes a changed behavior with an updated acceptance example or rule. The tool may not update the accepted revision as part of proposing the change. D cannot judge a first implementation. It can faithfully preserve a defect forever. It is unsuitable for deliberate presentation churn, ambient state and unmodeled effects.

**Recommend C and D together, implemented in reverse order.** Try D in shadow mode for a small closed subset using today's syntax. Separately permit a simpler spelling for C if its meaning survives human review. Keep A for stable, fully specified results. B remains a valid choice where the only guarantee is safety. Removing mandatory module-level assurance is a destination, contingent on demonstrated compatibility.

## Proposed replacement for the assurance ladder

A declaration can owe more than one obligation. Ordinary authors should not have to pick an ordinal level.

| Origin | Obligation | If unresolved |
|---|---|---|
| Every program | Type, nominal representation, exhaustiveness, effect, realm, sink and boundary rules | Reject invalid programs |
| Partial operation or construction | Prove the operation safe on every reachable path, or preserve the checked operation | Refute a reachable violation. Show where dynamic checks remain. A required static guarantee blocks on Unknown |
| Explicit contract or public domain | Check well-definedness, non-vacuity, satisfiable inputs, preservation, and each promised result | Fail closed in CI. No disappearance of a guarantee after a resource limit |
| Requested unique outcome | Check two legal outcomes on the same inputs cannot differ, including failure tags, payloads and returned commands | No claim of determinacy without proof |
| Requested preservation across an edit | Compare observable results to the accepted revision with matching inputs and trust | Show changed behavior with a witness or report unknown and require review |
| Host behavior | Name the actual emitter, host operation, or integration test | Report only observed evidence unless a checked refinement connects that implementation to a model |

Types remain runtime checked at external boundaries. The compiler may discharge facts from immutable values, ADT case splits, guards, static effects, ranges, and well-founded iteration. Inferred facts can justify local safety. An inferred fact must never silently become a business requirement. A public caller can rely only on a declared interface or a tracked proof dependency. Keep `requires`, `ensures`, partial laws, invariants, `decreases`, and explicit full determinacy. Do not synthesize missing business preconditions to get a proof.

For an infallible function `promises P(result)` elaborates to `Ok(v) => P(v), Fail(_) => false`. Reject the shorthand when declared failures are possible. Success properties alone cannot rule out an implementation that always fails. A function with failures must use an outcome rule with explicit success and failure policy or retain a visible partial contract. Distinguish “not requested,” “unknown,” “refuted,” “proved with dependencies,” and “proved.” No blanket green badge for a file or widget. Preserve the stronger existing checks for legacy modules.

## A feasible comparison pass

1. Select a public decision reachable from a changed body. Materialize the approved base and candidate as separate checked IR graphs. Reject auto-approval on lost contracts, domain changes, ABI or wire changes, effect or trust expansion, changed exposure, mutable inputs, or missing pinned dependencies. Unchanged verified graphs can reuse attestations only under identical semantics and trust inputs.
2. Initially accept only closed, total, first-order, pure functions over bounded scalars and finite records. Require both revisions to establish termination, safety, representation validity and every explicit law independently. Unknown on any mandatory check blocks. Equality of results cannot justify erasing safety checks.
3. Emit a shared symbolic input and two independent computations with versioned local variables. Ask whether there exists any valid input satisfying the preserved preconditions whose **observable outcomes differ**. Compare the full success or failure result, including fields, command order, keys and payloads. Avoid equating unobservable solver artifacts. Only a separately reviewed relation can exclude an observation.
4. If satisfiable, replay against reference semantics for both revisions. Show input, old result, new result and source spans. A failed replay is an unresolved modeling gap. For unsatisfiable, record conditional equivalence with both body and dependency fingerprints. For unsupported, timeout by deterministic resource budget, or missing evidence, report unknown. Keep existing escalation rules.
5. Expand only with evidence. Prefer summaries where two contracts are equivalent **and uniquely determine outcomes**. Otherwise compare changed callee bodies as part of the paired graph, reuse a separately established relational summary, or stop. Calling the same uninterpreted function on both sides for a changed helper would silently assume the conclusion. Cap inlining and VC size. Treat recursion, closures, floating point, arrays with noncanonical representations, effects and host calls as unsupported until separately justified.

[change.py](change.py) implements a narrow instance. It embeds the approved, independently safe old integer body as the expected value in a temporary postcondition, renaming the local. Because the slice is pure, total, integer-only, with identical valid inputs and no overflowing intermediates, lifting it to contract math is appropriate here. The script is a source transformation specific to that example. A general implementation requires checked IR, exact rounding and failure semantics, and dependency tracking.

## How this changes the other four cases

| Case | Existing pressure | New boundary and remaining test |
|---|---|---|
| Popover | Fully specify an inversion function | Prefer native visibility. If state is needed, feed the observed state through a typed event. Keep browser activation and dismissal checks |
| Checkout | Reconstruct identity and separately prove many state predicates | Bind intent to the trusted order input, prove identity and permitted commands. Test decoding, lookup transport and server deduplication separately |
| Pricing | Repeat rounding branch selection across layers | Keep the chosen business rounding site explicit and the fold law separate. Compare pure refactors against approved behavior. Retain independently sourced tie and subtotal examples |
| Telemetry | Assert a constant about a host implementation | Measure host registrations. If policy is data, have the actual installation path consume it and test that path |

A possible future event API would expose `on_toggle: fn(open: Bool) => VisibilityChanged(open)`. This is proposed syntax and requires a renderer change. Passing a constant message with the current helper cannot supply the browser's resulting state. A possible recovery assertion is `state_intent(state: res.0) == flags.intent`. The [adapter experiment](identity.py) explains why the conversion from the original order still needs protection.

## Migration and first decision

- Keep v3.3 source and lockfiles valid. Treat old levels as floors. Start with a diagnostic-only comparison adjacent to [audit_diff](../../../compiler/pkg/taut_verify/src/audit_diff.blood). Preserve cache semantics, pinned CI, realm rules, and transitive trust. No widening of the bare-proof optimizer gate. Never allow automatic rewriting of approved policy.
- Log why a review was held. A no-op on unchanged input and identical evidence should not be called a body change. Distinguish changed requirement, observed change, incompleteness, missing evidence and unsupported comparison. Replace the mirror check's claim of independence with a description of the syntax it recognized.
- Pilot with a copied Tabs module. Begin with the six cases in [change.py](change.py), then hide additional mutants and valid rewrites from authors. Include a changed helper, a widened input and a trust change as exclusion tests. Compare current audit, paired comparison, and ordinary property tests. Require no false “unchanged” on known behavior changes, no automatic pass on exclusions, successful replay of every claimed witness, and fewer unwarranted holds. Stop automatic approval work on the first false-equivalence claim.
- Only after shadow results justify it, have independent reviewers compare randomized paired tasks. Give authors the same product brief and tool budget. Include equivalent refactors, permitted policy changes and matched wrong code plus spec. Measure missed violations, median review time, time to a correct edit, changed rule sites and retained tests. Predefine the acceptable loss margin before collecting outcomes. If human work does not fall for equivalent protection, keep the simpler current syntax.
- Change templates and package guidance last. Show one ordinary component without proof boilerplate, one bounded algorithm with a law, and one recovery claim with an executable boundary test. Test the properties that matter. Keep level-specific assertions only in compatibility tests.

**Rejection conditions.** Do not ship this architecture if it hides mandatory proof failures behind dynamic fallback, makes the approved baseline editable by the same unreviewed change, produces flaky approval outcomes, or shifts more effort into maintaining policies and exceptions than it saves in code and tests.
