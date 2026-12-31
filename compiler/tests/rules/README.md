# Executable rules

Write a rule about real code. Use a summary when a caller needs the result. Keep tests for behavior outside the claim.

```sh
tautc verify --rules-preview --json compiler/tests/rules/Tabs.tt
```

The preview accepts one self-contained file, skips proof caching and rejects `--ci`. The Tabs rule proves that every valid transition advances one tab and wraps. Changing the increment to stay put at index 511 preserves the state invariant but fails the rule. The regression exercises that mutation and compares the predicate with a postcondition in the frozen verifier.

## Try a package

Copy [pilot](pilot) into a temporary directory so that generated locks and artifacts stay outside the fixture.

```sh
demo="$(mktemp -d)"
cp -R compiler/tests/rules/pilot/. "$demo/"
tautc check "$demo"
tautc test "$demo"
tautc lock "$demo"
tautc verify --ci --json "$demo"
tautc build --js --verified --out "$demo/dist" "$demo"
```

An ordinary function needs no rule. The compiler checks its operations independently. In [Math.tt](pilot/src/Math.tt), unrestricted addition retains its overflow check and the rule for a small successor proves. Add the following section to require static safety for every input of `add`. Running `tautc verify` now fails with the same overflow inputs.

```toml
[verification]
require_safe = ["Math.add"]
```

The [manifest](pilot/taut.toml) also sets a small sample budget. Defaults are seed 0, 2,000 admitted cases and 20,000 attempts. The generator uses a separate stream per package, module and label. A rejected guard consumes an attempt. A broken guard fails the check. Small products of booleans, closed sums, records, tuples and bounded domains can exhaust their input space early. The checker replays candidate reductions before reporting smaller failing integers, booleans, strings or arrays.

## What the rules catch

[Money.Allocate](../../../packages/taut-money/src/Money/Allocate.tt) proves length, conservation and the exact distribution of the returned shares. [Replay](replay.ts) compiles the package source with three defects and replays the reported inputs in JavaScript. The third defect reverses two unequal shares while preserving their sum and spread.

[Checkout.Recover](pilot/src/Checkout/Recover.tt) is a reduced two-module example of a single recovery step. A matching, accepted reply with a receipt must settle the order. Other replies must leave it uncertain. The suite removes the identity check and separately makes the function always return uncertainty. Both changes must yield concrete failures. This example has no scheduler, payment service or durability model.

[Checkout.Reply](../../../examples/checkout/src/Checkout/Reply.tt) uses the actual adapter and payment reducer in both waiting states. The regression exports the adapter only in a temporary build, then replays both solver witnesses through the original and mutated JavaScript facades. The recovery profile covers a separate set of host interactions.

[Payment.tt](Payment.tt) uses the executable initializer, UI and server handlers. The checker explores finite input products and tracks command counts alongside state. It counts outputs at startup and compares the entire payload after a final state. A completed bounded search yields `Bounded`. An unscoped `Proved` requires closing the reachable graph.

The finite input search checks invariants before choosing messages or flags. It counts a false invariant as a rejected candidate. A defect while evaluating that invariant stops the check. For example, constructing an invalid record inside the invariant can no longer discard an inconvenient input. If no flags survive, the result is `Vacuous`. A finite domain too large to construct yields `ResourceLimit`. A domain the checker cannot enumerate yields `Unknown`.

## Fair delivery to a machine

A machine can also be the root of a finite profile. The [regression](machines.ts) uses a variant of Payment with a nullary `Settled` message and a Boolean startup flag. This rule lives in another module that imports Payment.

```taut
rule "settles" for run of Payment.Payment within messages {
  snapshot.cmds == [Payment.Cmd.Charge] leads_to snapshot.state == Payment.State.Paid(true)
}
```

Bind `instances = ["Payment"]` and set `initial` to the actual initializer's name. List every message constructor across both channels in `inputs`. They must be distinct and nullary. Leave `hosts` and `capacity` empty. The machine continues to accept messages, so its terminal predicate returns false. With `weak_fair = ["Settled"]` the rule passes. With no fairness, the checker returns startup flags and a trace where repeated Pay messages keep the order pending.

The graph records the ordered commands at each observation, even if a different transition leads to the same machine state. It models external delivery and observes outputs. It does not execute a payment provider. Use a composed profile to check the provider's behavior.

Use the same qualified syntax for an imported worker or async function in the same package. Visibility and realm restrictions still apply. The profile's function names resolve in the entry module. Guard and predicate expressions resolve in the module declaring the rule.

## Fair delivery to an application

The [counter regression](applications.ts) adds this rule to an exported SPA and reduces the count domain to 0 through 3.

```taut
spec fn away(s: Snapshot(SpaApp)) -> Bool = s.state > 0

rule "returns to zero" for run of SpaApp within user {
  away(s: snapshot) leads_to snapshot.state == 0
}
```

```toml
[verification.profile.user]
initial = "init"
terminal = "stopped"
instances = ["SpaApp"]
hosts = ["view"]
inputs = ["Inc", "Dec", "Reset"]
faults = []
capacity = []
weak_fair = ["Reset"]
strong_fair = []
```

The compiler resolves the app's machine, then runs its initializer and UI handler. Declare `fn stopped(s: Count) -> Bool = false` in the machine module because it always accepts another input. The lock and evidence identify both declarations and assume successful rendering with arbitrary UI messages. The graph closes at four states and twelve transitions. Removing fairness permits a cycle of increments and decrements that never reaches zero. The suite replays the prefix and cycle through the generated JavaScript.

[Dispatch](dispatch/src/App.tt) uses a split machine and a pure, synchronous `perform` function. List only the external UI messages in [its profile](dispatch/taut.toml). The checker calls the resolved performer and feeds the returned value to the real server handler. A profile cannot inject an arbitrary reply. The controller must have started and stay mounted, with successful rendering and no reentrant UI input. Loading, routes, subscriptions, dynamic or effectful performers need an explicit model. Keep the browser test for what a user can actually click, see and focus.

The controller drains replies in queue order before accepting another UI message. If the first of two replies emits a follow-up command, the second reply runs before the follow-up. During startup each initial command drains its descendants before the next initial command. The checker observes every handler result. In addition to `state` and `cmds`, `Snapshot(DispatchApp)` exposes `pending` for the commands whose replies are due and `startup` for the remaining initial commands. Both ordered lists participate in state identity. A profile trace labels each internal delivery `perform`. An unbounded queue can exhaust the search budget and never earns a closed result.

## Finite worker profiles

See [the queue worker](worker/src/Worker.tt) and [its manifest](worker/taut.toml). The worker exposes a scheduling point as a pure exported `step(state, action) -> (Bool, World)` in the rule's module. Its first result says whether the action ran. A disabled action must leave the entire state unchanged. The checked function is also the implementation emitted to JavaScript. The profile supplies no next-state expression.

```taut
rule "eventually delivered" for run of step within delivery {
  snapshot.worker == Waiting leads_to done(s: snapshot)
}
```

The first profile format has nine required fields. Every name must resolve. List unused categories as empty arrays.

| Field | Meaning |
| --- | --- |
| `initial` | Local zero-argument function returning the exact state record |
| `terminal` | Pure function from that record to Bool. Every action must be disabled when it returns true. |
| `instances`, `hosts` | Separate state fields identifying actors and modeled external resources |
| `inputs` | Complete set of nullary constructors of the closed action type. Give distinct schedulable instances distinct constructors. |
| `capacity` | Pure predicates that report when a resource is full. The dispatcher implements blocking or rejection. |
| `faults` | Actions allowed at most once per run. A spent budget disables that action. |
| `weak_fair`, `strong_fair` | Disjoint action sets. Faults cannot be fair. Weak fairness covers continuous enablement. Strong fairness also covers repeated enablement. |

The state record is the read-only `snapshot`. A scoped `always` checks each reachable state. A progress rule needs a reachable antecedent and no fair cycle that can avoid the target indefinitely. A terminal state repeats forever. A nonterminal deadlock fails. Every nonterminal state in a closed graph has an outgoing edge. Every prefix can therefore reach a terminal or a bottom strongly connected component where a walk covering all internal edges satisfies the positive fairness obligations.

A failing schedule reports `prefix` and `cycle` in action order and the typed `snapshot` at the end of the prefix. For an on-disk refutation, `replayArgv` gives the deterministic uncached command. Run it with the same working directory, compiler and standard library. Compare the rule's `dependencyHash` and `inputs` before drawing conclusions from another checkout. A success is `ModelChecked` for the named finite profile. It grants no function proof or check erasure. Bounded runs cannot certify progress. Consecutive unguarded exhaustive rules on one entry and profile share the explored graph. They evaluate their predicates independently.

[Checkout.Recovery](../../../examples/checkout/src/Checkout/Recovery.tt) has two clients with distinct keys, a FIFO with three slots, one serial handler, durable storage and an idempotent provider. The [profile](../../../examples/checkout/taut.toml) allows a crash and a lost reply. The dispatcher executes each reservation, provider call, commit or delivery separately. The server and model call the same [reservation decision](../../../examples/checkout/src/Checkout/Attempt.tt). A retry uses the stored key. The regression suite executes reported traces in generated JavaScript and checks enabledness, the fault budget, cycle closure and fairness independently. The storage and provider in this fixture are models.

The stuck recovery witness also drives a separate [checkout integration check](recovery.ts). It interrupts the [shared submit handler](../../../examples/checkout/test/sandbox.ts) once SQLite has committed the reservation. The other tab submits its own key first on retry. The test checks that both tabs receive the same receipt and that the provider sees one charge under the original key. It repeats the interruption immediately after the provider accepts. These concrete checks cover two interruption points. The exhaustive verdict applies only to the finite dispatcher.

## Scheduling actual async code

[Reservation](async/src/Reservation.tt) has two buyers and one item. Both call the same implementation. The checker reads the entry's lowered code and enumerates all six ways to interleave two reads and two writes in task order. The 19 prefixes keep each task's position and captured values. Removing `&& now.available` lets Alice and Bob both read available stock and both commit. The regression reproduces that four-step trace in the JavaScript simulator.

[The profile](async/taut.toml) binds `inputs` to the entry parameter, `hosts` to the shared Ref bindings and `instances` to the spawn bindings. Fairness uses task names. The structured form has one scope, direct spawns followed by one join per task and a final read. The entry can use one Ref for its state or a separate Ref for each state field. The return expression must read each field back from the corresponding cell. The terminal predicate must agree with completion. A scoped `when` filters only the initial state.

[Receipts](receipts/src/Reservation.tt) keeps inventory and orders in separate cells. Each buyer calls an [imported helper](receipts/src/ReadStock.tt) to read availability. A buyer who sees no stock skips the sale. The graph covers 59 prefixes and 18 complete schedules. Removing the stock recheck inside `sell` gives both buyers a receipt. The JavaScript simulator reproduces the two reads and two sales in the same order. A separate test enumerates the enabled callbacks in emitted JavaScript and compares the prefix and completion counts with the checker for both fixtures.

Task bodies may branch and call named async functions in the same package. Use `Scope.step_read` or `Scope.step_write` with a literal key and a synchronous callback for shared operations. Callbacks execute atomically. The checker explores all task orders even when the keys differ. Each prefix retains every cell and the values returned to each task. Replaying local code to the next suspension reuses those values without repeating any callback. A shared read or write outside a callback, extra allocation or unsupported suspension stops exploration.

Bind `SimClock` alongside the cells in `hosts` to run `Scope.sleep(ms).await`. Time starts at zero and advances to the next deadline only when no task is runnable. A nonpositive delay waits for the next idle turn. The checker explores all orderings of simultaneous wakeups and subsequent callbacks. A deadline outside the exact integer range stops the search. In the [reservation regression](tasks.ts), two buyers wait five and nine milliseconds and get one schedule. Giving both the same deadline admits 20 schedules and exposes the missing stock recheck. The emitted JS simulator replays the same six-step failure. This model says nothing about wall-clock timing or cancellation.

### Sharing predicates

Use the implicit `snapshot` directly for one-off observations. A private `spec fn` beside the rule can share a predicate. Give its parameter the type `Snapshot(reserve)` or use the same qualified entry as the run.

```taut
spec fn one(s: Snapshot(Reservation.reserve)) -> Bool = !(s.first && s.second)

rule "reserved" for run of Reservation.reserve within race when initial.available {
  always one(s: snapshot)
}
```

For workers this projects the entry's named state. For an application or machine, `Snapshot(SpaApp)` or `Snapshot(Payment.Payment)` exposes `state` and `cmds` with their declared types. The module must import the types it uses. A helper cannot expose an imported private state. Rule-only helpers disappear from emitted JavaScript. Executable preconditions keep the helpers they call.

Async code has no universal safety verdict. A successful run covers only this profile. External faults and capacity constraints require the dispatcher form. Unmodeled suspensions, extra mutable storage or unsupported wiring cannot produce `ModelChecked`. A service with hidden transaction boundaries still needs an explicit execution model.

## Read the evidence

- A closed `rule` evaluates once. A `check rule` executes its sample plan. Neither is available as a proof premise.
- An input `rule` needs a universal proof, including guard definedness, plus a concrete admissible input. Local `use_lemma(rule("label", x))` checks the binder order and guard. Failed and conditional proofs cannot supply an unconditional premise.
- A `summary rule` binds the subject's parameters and checks its actual return. Use `result` for an infallible function. For a fallible function, match `outcome` directly as in [Half.tt](pilot/src/Half.tt).
- `match capture(f(...))` observes a declared failure. Overflow, invalid inputs and a failure propagated by an argument remain separate. Use separate `Ok` and `Fail` arms. The suite covers handlers, nested calls and unions of declared errors with distinct constructors. An arm other than literal `false` needs a witness in a quantified claim.
- `test` runs scenarios and exercises proof candidates as tests. `verify` checks each declared evidence requirement. Missing witnesses or unreproduced rule counterexamples leave the claim unproved. JSON separates `scenarios`, `safety`, `rules`, the sample `plan` and the underlying verification `report`. Read `ok` for the command verdict. An allowed runtime guard can leave the underlying report's `allProved` false.

A public input rule can be used as `use_lemma(Laws.rule("label", x))` within its package. For eligible direct calls the verifier can instantiate previously proved relations on the actual arguments. An insufficient summary triggers a retry with the body. The JSON `premises` field identifies used rule dependencies.

In JSON, `semantics` identifies the compiler, intrinsic models, standard library and solver work limit. A function's safety row includes its declaration span, dependency hash, method and proof premises. A reproduced defect also includes the expected and observed outcome and the arguments for replay against the on-disk project. For example, `Math.add` can report `RuntimeGuarded` with `IntOverflow` and a concrete input. Requiring static safety changes whether verification succeeds. The same input must reproduce the overflow under both policies. Editor overlays have no disk replay command.

Local verification caches discharged obligations. An unchanged proof can skip generated cases in `test`. An exhaustive result can skip generated schedules under the same bindings. Read `dependencyHash` and `cached` in JSON. Work counts refer to this invocation. Examples, scenarios and explicit checks still run. Use `--no-cache` to bypass reuse. CI recomputes evidence.

The language server sends `taut/verification` notifications after quick checks and again after verification. The payload includes the phase, source key and open document versions. A new edit cancels superseded work, including solver subprocesses. The server uses unsaved buffers, checks the source key before publishing and leaves the project cache alone. These previews cannot authorize a build.

## Review changes

`tautc lock` writes a candidate `taut.contracts.lock` from declarations and manifest policy. `tautc lock --check` and `tautc verify --ci` detect drift. Supply a trusted original directory to compare policies independently of an edited candidate.

```sh
tautc audit --diff compiler/tests/rules/pilot --json "$demo"
```

A changed protected guard, rule, evidence requirement or sample plan requires review. A body-only rewrite with identical policy can return `PolicyUnchanged`. The separate `equivalence` result compares public pure calls in independent interpreters. An exhaustive finite comparison or a symbolic comparison of both checked bodies can establish `Equivalent`. The symbolic check requires matching inhabited domains and compares the entire return or failure, including changed helper bodies. A concrete difference must replay against both programs. Sampling alone leaves agreement `Unknown`. Inspect `comparisonMethod` for the method used. Neither result authorizes release. CI must supply a trusted base separately for this comparison.

## Which checks to keep

- The default midpoint project has one summary. It compares the implementation with the mathematical average even when adding the bounds would overflow at runtime. An example with two small numbers would miss that distinction.
- [Money.Allocate](../../../packages/taut-money/src/Money/Allocate.tt) checks the length and sum of the returned shares. [Replay](replay.ts) tests the compiler by executing its counterexamples in JavaScript. Applications can use the rule alone.
- [Checkout recovery](recovery.ts) observes durable writes and provider calls across a crash. A proof about the reply adapter cannot observe those effects.
- [The pilot](pilot/src/Math.tt) includes one example to exercise scenario handling in the compiler. [The policy suite](policy.ts) deliberately breaks the example and checks that CI and verified builds fail. The sample in [Half](pilot/src/Half.tt) checks progress on positive inputs. Its summary describes the two possible exits for callers.

## Regression suite

See [the benchmark](BENCHMARK.md) for the measured feedback time, cache behavior, executable size and held-out mutations.

```sh
node compiler/tests/diff_verification_rules.ts --bin "$(command -v tautc)"
bun compiler/tests/diff_verification_rules.ts --bin "$(command -v tautc)"
```

The [failure fixtures](failure/src/M.tt) intentionally contain false claims. The suite compares native execution with the frozen reference interpreter and verifier.

### What the release checks cover

| RFC-0003 risk | Independent check |
| --- | --- |
| Lost failure through `?`, catch or rethrow | Frozen verifier, interpreter and emitted JavaScript agree on the negative controls. |
| False assurance from an empty guard, undefined expression or missing outcome | Reject the rule and any attempted reliance on an unproved premise. Replay overflow and failed entry separately from business failure. |
| A locally plausible but wrong implementation | Mutate Tabs, Split and Checkout, then replay witnesses on emitted code. Compare sample and proof coverage in the benchmark. |
| Ignored scheduling choices or invalid fairness | Compare complete JavaScript callback schedules, check bounded cutoffs and replay finite prefixes and repeating cycles. |
| Crash between durable intent and provider contact | Replay the stuck model and interrupt the SQLite-backed handler around provider acceptance. |
| Stale approval or proof | Rewrite the candidate lock, change a dependency, test an unsupported foreign call and supersede an editor request. |

The [phase 2 gate](../run_phase2_gate.ts) runs the [differential cases](../diff_verification_rules.ts) on Node and Bun. The separate [checkout suite](../../../examples/checkout/test/Checkout.test.ts) drives Chromium over HTTP. The [UI package suite](../diff_gate5_packages.ts) checks native popover activation, dismissal, accessibility state and focus. These browser observations remain outside the scope of pure proofs.

## Limits

Split covers length and sum. Keep independent checks for order and fairness. Typed solver replay handles scalar values, records and nominal wrappers in its supported subset. Unsupported models fall back to deterministic generation. A missing witness cannot establish a proof. Unscoped machine exploration requires a fully enumerable message and flag domain. The pilot does not establish end-to-end reliability of the checkout service. Keep the independent browser and integration checks.


## Release coverage

The [master gate](../run_rfc2_gate.ts) writes a Markdown summary and a JSON `coverage` object. The JSON lists every rule by target and module, obligations left open by each function, mandatory safety, unreplayed candidates and the defects detected on each engine. The [protected properties](../helpers/verification_coverage.ts) must retain their declared evidence class even after regenerating locks. Module counts measure the presence of rules. They do not measure line or branch coverage.

The benchmark reports cold, cached and edited Tabs verification times. Each engine runs the same mutations. A failed suite contributes no successful mutation count. Timing varies with the machine and does not determine proof status.

```sh
bun run compiler/tests/run_rfc2_gate.ts --json-out /tmp/taut-gate.json --markdown-out /tmp/taut-gate.md
```
