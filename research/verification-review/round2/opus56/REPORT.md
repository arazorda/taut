# One rule, used everywhere

Round two, opus56. Code studied at `464088f`; the verifier, packages and examples are the same at `a0f81d2`. Research only.
**Works** means I ran it on the stock compiler. **Proposed** means syntax or tooling that does not exist yet.

## Decision

**Ship one construct, `rule`: a named, executable statement about code.** Write a fact once. Taut tests it while you type, tries to
prove it, and replays it when it breaks. Once proved, it also tells callers what the function promises. Unit tests for the same fact are deleted.

| Where | What you write |
|---|---|
| Inputs | Types and ranges. Overflow, bounds and invariants are checked automatically |
| A decision | `rule "name" for inputs { true or false }`. With no inputs it is an example: one concrete case |
| A pure refactor | Nothing. The tool compares old and new code |
| Several parties, durable state | The same `rule`, over every order of events. The tool derives the events from the code |

`ensures` stays only as a helper step for recursion and library lemmas. Levels, `@complete` and the contract-strength gate go.

**Do this first: fix a soundness bug I found.** Any failure that passes through `?` is invisible to the prover. A verified build
printed "Proved" for a function that promises never to fail, and it failed on Node and Bun ([evidence](results/question_mark.txt)).

## 1. Before and after

### Popover: no rule at all (works)

Before: [107 lines](../../../../packages/taut-ui-kit/src/UiKit/Popover.tt#L10) of state, messages, three helpers and four contracts, each
contract repeating its body. The click and the browser's own toggle event both flip that state, so it was wrong in
[3 of 6 browser steps](../../opus56/experiments/results/popover_shipped.json). After ([right in all six](../../opus56/experiments/results/popover_stateless.json)):

```taut
view popover(id: Text, label: Text, content: Text) -> View(Never) content { Flow, Phrasing, Interactive } = {
  div(class: "taut-popover-root") {
    button(kind: Button, id: id ++ "-trigger", popovertarget: id) { text(label) }
    div(id: id, popover: "auto", role: "region", aria_label: label) {
      p(class: "taut-popover-content") { text(content) }
    }
  }
}
```

The browser already owns open and closed. A proof about a second copy of that state proves nothing about the screen.

### Tabs: one line replaces the contract (rule syntax proposed; its proof works)

```taut
-- before: @complete, plus this, which repeats the body
  ensures match outcome {
    Ok(next) => next.count == state.count && 0 <= next.active && next.active < next.count && next.active == if state.active + 1 < state.count {
      state.active + 1
    } else {
      0
    },
    Fail(_) => false,
  }

-- after: says it differently from the code, so copying a mistake is harder
rule "next moves one tab and wraps" for s: TabState {
  next_tab(s) == TabState { active: (s.active + 1) % s.count, count: s.count }
}
```

### Splitting money: the promise is now about the money (rule syntax proposed; its proof works)

Today `split_even` promises only [`Array.len(out) <= 10_000`](../../../../packages/taut-money/src/Money/Allocate.tt#L200). A separate counter is proved correct;
the returned array is not. After:

```taut
rule "a split loses nothing" for total: Int in 0..=100_000_000_000, parts: Int in 1..=10_000 {
  let out = split_even(total: total, parts: parts)
  Array.len(out) == parts && Array.sum_by(out, fn(x) => Sum.from_int(x)) == Sum.from_int(total)
}
rule "shares differ by at most one, larger first" for total: ..., parts: ..., i: Int in 1..=9_999 when i < parts { ... }
rule "spare units go to the first shares" from "Money.Allocate, line 199" { split_even(total: 11, parts: 3) == [4, 4, 3] }
```

The first is **proved for all inputs**. The other two are only **tested**. The proof needs a 20-line lemma, "pushing v adds v to the
sum", which belongs in the standard library, and one summary on the recursive helper ([source](cases/split/src/Split.tt)).

### Checkout: a reply for another order (rule syntax proposed; its proof works)

[The shipped adapter](../../../../examples/checkout/src/Checkout/App.tt#L47) attaches our own order to whatever reply arrives. After:

```taut
  reply: if wire.order_id == asked.order_id && wire.order_version == asked.order_version { read_reply(wire: wire) } else { StillUnknown }

rule "a waiting order is Paid exactly when a receipt for it arrives" for asked: Intent, wire: PaymentWireReply {
  let after = on_server(state: State.Uncertain(asked), msg: wire_to_server_msg(asked: asked, wire: wire)).0
  is_paid(after) == (wire.order_id == asked.order_id && wire.order_version == asked.order_version
                     && wire.status == "Accepted" && !Text.is_empty(wire.receipt))
}
```

(Shortened; [full source](cases/reply/src/Checkout/Reply.tt).) It is proved across the adapter and the machine together. "Exactly when" rejects
both accepting the wrong order and ignoring every reply. A receipt under the other tab's key still counts, on
[Node and Bun](results/replay_reply.txt). A person must still confirm the policy: order and version must match, the attempt key need not.

## 2. Which tests go, which stay

| | Goes, because the rule is proved or the code is gone | Stays, because it protects something else |
|---|---|---|
| Popover | State, helpers, four contracts | One browser test: open, close, click outside. Attribute checks |
| Tabs | [The wrapper contract and two wrap checks](../../../../compiler/tests/diff_gate5_packages.ts#L990) | Arrow keys, focus and attributes [in a browser](../../../../compiler/tests/diff_gate5_packages.ts#L926) |
| Split | [Length and sum checks](../../../../compiler/tests/diff_rfc2_money_regex.ts#L540) in the 77-case loop | Fairness and order until proved, as rules, not a TypeScript copy. JS/WASM/C agreement |
| Checkout | [The stale "Accepted" case](../../../../examples/checkout/test/Checkout.test.ts#L1134), by the same rule started from `Sending` ([proved](cases/reply_sending/src/Checkout/Reply.tt)) | The stale "Refused" case, decoding, HTTP, SQLite uniqueness, browser recovery |

The general test for redundancy: same fact, same layer. A proof is about Taut code. It says nothing about the browser, the
network, the database, or whether the rule is what you wanted.

## 3. The experiment: does proving add anything over good property tests?

I made 69 broken versions mechanically: 21 ordinary operator slips, and 48 "needles" that misbehave only for a rare input.
Every method got the same claim. fast-check had generators tuned by hand. Unchanged code passed every method.

| Caught | Ordinary slips (21) | Needles (48) |
|---|---|---|
| fast-check, 1,000 runs | 19 | 8 |
| fast-check, up to 100,000 runs or 1.5 s | 19 | 19 |
| Rule, tested (up to 2,000 runs, tries constants found in the code) | 19 | 28 |
| **Rule, proved** | 19 | **48** |
| Old against new (Tabs and checkout only) | 16 of 16 | 32 of 32 |

- **For ordinary slips, proof and tests tie.** Proof earns its place on rare inputs, and by removing the tests.
- Needles are built to defeat testing. They are not a rate of real bugs.
- Both survivors change the *Declined* branch, which the rule does not mention. Old-against-new caught them. It cannot tell you the old code was wrong.
- My first generator caught 1 of 10 slips on checkout, because it never produced the word "Accepted". I fixed it after seeing that; [the first results are kept](results/first_generator).

**A failing call must make a rule false.** In round one I said the rule "does not apply". Under that reading, a function that
always fails [passes everything](probes/failure_semantics/run.ts).

**What would change my mind:** property tests matching proof on real bugs from project history, rules often coming back "unknown", or
agents copying the body into the rule.

## 4. What TLA+ catches

The question is about order: two tabs, a server that crashes, a provider that charged but whose reply was lost. I checked four designs three ways.
Safety: never charged twice. Recovery: a customer who keeps asking gets an answer.

| Design | [Every order, over compiled Taut](protocol/explore.mjs) | [TLA+, written by hand](protocol/Checkout.tla) | [Taut `simulate`, rewritten by hand](protocol/dpor/src/Pay.tt) |
|---|---|---|---|
| As it is today | Safe. **Recovery fails** | Safe. **Recovery fails** | Safe. Recovery fails in a crash test I wrote |
| Charge again with the stored key | Both hold | Both hold | Both pass |
| Charge again with the caller's key | **Charged twice** | **Charged twice** | **Charged twice** |
| Stored key, but the provider forgets keys | **Charged twice** | **Charged twice** | Not tried |

**The new finding, in three steps:** tab A pays; the server saves the attempt; the server crashes before charging. From then on
[every answer is "uncertain"](../../../../examples/checkout/test/Checkout.test.ts#L640), forever. No money moves and the order cannot be paid. The fix is to charge again
with the *stored* key. The obvious slip, using the caller's key, charges twice. The handler involved is the example's only one, and it lives in test code.

| Tool | Finds | Misses |
|---|---|---|
| A rule on one function or one tab | Wrong replies, wrong transitions | Everything above: each tab submits at most once, and two tabs still submit twice |
| `simulate --dpor` today | Double charge, on the 8th order tried | Recovery in general. It does not say if it ran out of budget: with a limit of 7 it prints PASS for the broken design |
| Every order over the compiled code | Double charge, stuck states, and slips in the code itself | Anything outside its limits |
| TLA+ | The same, plus true "eventually" under stated fairness | Slips in the code. It checks a second copy |

That last miss is real. I made `Server.tt` return the caller's key instead of the stored one. With the repair in place, exploring the code
found the double charge. The TLA+ model still passes, because it never sees that file.

**How strong each result is.** The exploration is complete only within its limits: two tabs, one crash, one lost reply, at most three requests at once
(241,550 states for the repair, 10 s; with two requests, 27,690 states, 0.8 s, same verdicts). "Recovery" there means never trapped, which is weaker than "eventually".
TLA+ checks "eventually" on its own small model, assuming the customer keeps asking and the server keeps working. Neither is a proof for any number of tabs.

**Economical coverage:** no second model. Derive the exploration from the code, and use it only where durable state meets an outside side effect.

## 5. Deriving the system from the code, everywhere in Taut

**Yes, and this is about the whole language**, not the frontend. The checkout happens to have a screen. A queue worker, a cron job or a
service calling another service has the same shape: entry points, durable state, outside calls.

| Derived from code | Has to be stated, because no code contains it |
|---|---|
| Who acts: `app`, `remote fn`, routes, workers | What outsiders guarantee: "the provider remembers a key" |
| Where orders can interleave and crashes can land: each capability call | How bad it gets: crashes, lost replies, how many instances |
| What survives a crash: SQL and storage | What keeps happening: "the customer asks again" |
| The steps: the compiled functions themselves | The rule itself |

```taut
-- proposed
rule "a customer is charged at most once" for run of Checkout with 2 tabs, 1 crash, 1 lost reply { run.charges.len() <= 1 }
```

My explorer already runs the real client machine, adapter, page boot and server transactions on SQLite. Three parts are still handwritten:
the handler's call order (it is TypeScript test code, so there is no Taut to derive from), the provider, and the faults. **So "derived from code" is
partly demonstrated, not built.** It also needs database calls to become `simulate` steps; today steps are marked by hand.

## 6. Speed, and not doing the work twice

| Measured, one machine | Cold | Nothing changed | Unrelated function added |
|---|---|---|---|
| Tabs rule | 39 ms | 7 ms | 40 ms |
| Split rules | 234 ms | 236 ms, never cached | 236 ms |
| Checkout reply rule | 434 ms | 7 ms | 281 ms |
| Shipped checkout project | 6.2 s | 10 ms | 5.9 s in `Payment`, 17 ms in `App` |

- **Repeated contracts are the slow part.** The same checkout rule takes 0.43 s alone and 7.2 s with today's `Payment` and `Domain` contracts beside it.
- **The cache works per module.** Touch anything in `Payment` and all of it is proved again. One unproved claim stops its module being cached at all. Track dependencies per function and remember failures too.
- Testing costs 4 to 6 ms for 2,000 runs on Tabs and checkout, plus 6 to 10 ms to build. Split hits its 2 s limit per rule, after about 400 and 190 runs, because arrays are long.
- **Not measured:** browser tests, the full test suites, a large app with many rules, per-function caching.

**Proposed loop.** On save: test the rules your edit reaches, then prove them in the background. Once proved, skip random testing for that rule and keep one compiled
smoke run per backend. In CI: reuse proofs whose code did not change. The lock file records "proved" or "tested" per rule, and slipping from proved to tested fails the build.
A rule that is only *tested* must never be used as a promise to callers. Stock Taut already [refuses that](probes/tested_summary/src/T.tt) for contracts; keep it.

Places to edit per decision: the code and one rule. Today a Tabs change touches the body, the contract, a test wrapper's contract and the test.

## 7. What I changed my mind about

| Round one | Now |
|---|---|
| Separate `rule` and `example` | One `rule`; an example is a rule with no inputs |
| Delete `ensures` | Keep it for recursion and lemmas only |
| A failing call means the rule does not apply | It makes the rule false |
| The prover cannot do `split_even` | It proves length and sum in about 0.2 s. Not yet fairness |
| Run rules cover checkout | They cover one tab. The failures are between parties |

## 8. Where I disagree with the synthesis

1. **"Keep one positive example that recovers a receipt from a second tab."** Not needed for that purpose. An "exactly when" rule rejects "always unknown" and covers every key.
2. **"Prove a smaller function, because the full mapping is unknown."** The full path proves once the parsers return an option instead of failing. The obstacle is how the prover treats failure, not size.
3. **"Shadow comparison first."** Valuable, and it caught what my rule missed. But fix `?` first: old-against-new comparison uses the same prover.
4. **The biggest checkout problem was missing.** Wrong-order replies need a server that misbehaves. The stuck order needs one crash.

I agree on Popover, on retiring levels, on keeping summaries for callers, and that equivalence preserves old mistakes.

## 9. Order of work

1. Model failure through `?` and `try/catch` in the prover, with the [three probes](probes/question_mark) as tests. Until then, report "unknown" for any claim that depends on it.
2. Add `rule` for pure functions: test, prove, attach to callers when proved. Add old-against-new. Cache per function.
3. Fix the checkout reply check and the stuck order, and replace the Popover.
4. Move the checkout handler into Taut. Make `simulate` say whether it finished, and explore its orders from code.

Stop after step 2 if real edits show rules being copied from bodies, or proofs often unknown.

## 10. Limits

- `rule` is a [small prototype](rule.ts) (89 dense lines, plus a parser and input generator from round one) that rewrites text into stock Taut. It is not a compiler feature. Rules that use `?` are tested only.
- Three small cases, chosen because they were disputed. No measurement of people or agents writing rules in this round.
- "Refuted" from the stock prover can mean "could not prove": it says so for the true fairness rule. Trust "refuted" only with a replayed input.
- `simulate --faults` told me nothing here: injected faults escaped the test, so even the correct design failed.
- I did not check whether the Phase 0 reference has the `?` bug, or how often shipped contracts rely on it.

## 11. Reproduce

`TAUTC=<tautc built at 464088f> TAUT_STD_DIR=<its std> ./run.sh <repo snapshot> <node_modules/fast-check> <dir with the tla npm package>`, about 4 minutes. fast-check 5.0.1.

| | |
|---|---|
| [cases/](cases) | Proposed source for Tabs, split and reply |
| [exp/](exp), [results/](results) | Mutants, timing, replay, and their raw output |
| [protocol/](protocol) | Explorer, TLA+ model with four configurations, `simulate` version |
| [probes/](probes) | The `?` bug, failure meaning, unproved summaries |
