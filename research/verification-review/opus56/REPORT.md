# Is Taut's verification model right?

Independent design review, 2026-12-30. Measured on commit `464088f`; the verifier, `packages/` and `examples/` are
unchanged at `a0f81d2`. Proposed specification: [SPEC-PROPOSAL.md](SPEC-PROPOSAL.md). Reproduction: [README.md](README.md).

## 1. Answer

**The prover is worth keeping. The way Taut asks people to use it is not.**

`ensures` asks an author to describe what a function returns. For most application code the shortest complete
description is the function itself, so the contract becomes a second copy. A copy catches slips in the body. It cannot
catch a wrong idea, because the same author writes both.

Can Taut let someone state an important rule once, readably, and get more for less?

- **Yes, for rules the code does not state directly.** `at_most 1 Cmd.Submit` is one line, is proved for every run,
  and catches a double payment that the 327-line shipped module accepts as "all proved".
- **No, for rules that are the formula.** Tax on a subtotal can only be written once, as code. Two or three examples
  from the requirement do the useful work there, and proof adds nothing.
- **Not proven: that this finds more defects than good property tests.** Tests written from the requirements found
  every defect the proposed design found (§5). The gains are less text, proof over all runs, and readable failures.

**Recommendation:** delete L0–L3, `ensures`, `@complete`, determinacy and `mutate-spec`. Check safety automatically
everywhere. Add `rule` and `example`. Report evidence as tool output. Before any migration, run the experiment in §7.

### Fix now, whatever happens to the design

| # | Defect found during the review | Where |
|---|---|---|
| 1 | `tautc verify` memory grows about 3× per chained call; it exhausted this machine | §2.7 |
| 2 | `allocate_weighted(100, [1, 0])` gives `[50, 50]`: an invalid weight silently becomes 1 | §2.2 |
| 3 | The WebSocket runtime checks rate before size; its proved model does the opposite. Configured limits are not enforced | §2.5 |
| 4 | Close codes 1012–1014 are refused by model, contract and runtime. [IANA registers all three](https://www.iana.org/assignments/websocket/websocket.xhtml) | §2.5 |
| 5 | The popover handles one click twice; its `aria-expanded` is wrong in 3 of 6 steps | §2.1 |
| 6 | `audit --diff` against an identical copy answers `BLOCKED … UnderdeterminedBodyChange` | §2.8 |
| 7 | The verifier reports `Refuted` for laws that are true | §2.6 |

## 2. What correctness costs today

I separate four questions. *Mathematical*: does the claim follow? *Specification*: is it the claim we wanted?
*Implementation*: does the function meet it? *Integration*: does the running system use the function?
A prover answers the first and third.

| Case (tokens) | Shipped: runs | states | proves | Proposed: runs | states |
|---|---:|---:|---:|---:|---:|
| Popover | 243 | 274 | 0 | 95 | 0 |
| Money allocation | 1,325 | 290 | 3,033 | 374 | 432 |
| Pricing | 263 | 247 | 96 | 142 | 140 |
| Payment | 969 | 1,193 | 0 | 637 | 129 |
| WebSocket policy | 497 | 473 | 0 | 458 | 234 |
| `OrderId` type | 75 | 142 | 0 | 9 | 0 |

I wrote the proposed versions, knowing the defect list. Read them as "what is possible", not "what authors will do"; §5.3
shows agents write more.

### 2.1 Popover: proof about the wrong thing

**Intent:** `aria-expanded` matches what is visible. **Source:** a four-function state machine, each function restated
in `ensures`. **Proof:** the transition table equals itself. **Runtime:** `popovertarget` already makes the browser
toggle the popover, and the click handler plus the `toggle` event both send `Toggle`. In Chromium the state is wrong in 3 of
6 steps. A 12-line version with no state is right in all six.

Limits: Chromium's accessibility tree still reported the correct value, so harm to screen-reader users was masked there.
The package's browser test never clicks the popover. Changing its level would not help; the state should not exist.

### 2.2 Money allocation: "proved" says less than the comment

The header promises proved exact conservation. The contract of `split_even` is:

```taut
ensures match outcome {
  Ok(out) => Array.len(out) <= 10_000,
  Fail(_) => false,
}
```

So `split_even` returning `[]` is still **Proved**. So are giving spare units to the smallest fraction and reversing ties.
The loop below it does carry a strong invariant; the public promise does not mention it.

The clamp `if 1 <= w && w <= 10_000 { w } else { 1 }` exists so the proof goes through. It appears 13 times and causes defect 2.

`Array.sum_by` is only legal inside contracts. Authors therefore write a loop in the code and a sum in the contract,
which makes the contract look independent.

### 2.3 Pricing: the formula is the rule

The contract repeats the body. Changing half-even to round-down in both gives "all proved". The tax formula appears 9 times
and the line total 7 times. The shipped tests never use a value where half-even and half-up differ.

### 2.4 Payment: the important rule is missing

The header says no user message "can EVER submit a payment twice". No contract states this for a whole run; they
restate each transition. I applied an ordinary request, *a declined customer may press Pay again*:

| | Edits | Result |
|---|---|---|
| Shipped | 2 places, 8 lines | **all proved** |
| Proposed | 1 place, 4 lines | fails "a payment is submitted at most once", with the exact steps |

Whether that retry is acceptable is a product decision. The point is that someone gets asked. Real protection against double
charging is `UNIQUE(order_id, order_version)` in `Server.tt`, which does not import the proved module.

### 2.5 WebSocket policy: a proved model nobody runs

The module exports nothing to JavaScript, and the runtime never mentions it. I compared the two directly:

| Decision | First released runtime | Today |
|---|---:|---:|
| Outbound queue | 1,600 of 3,441 differ | 0 |
| Incoming frame (size against rate) | 665 of 2,000 differ | **665 of 2,000 differ** |
| Limits enforced when set out of range | 0 of 3 | **0 of 3** |

The first row is a real bug, fixed later by hand. The module was "100% proved" before, during and after.

### 2.6 Across the code base

- 397 functions in packages and examples, all proved. **After deleting every `ensures`, `@complete` and lemma, 390 of 391
  are still proved safe.** The exception is `allocate_weighted`. Contracts are not what provides safety.
- Levels do not describe risk. 9 of 26 L1 modules have no effects. I marked those 9 L3: 6 were accepted.
- `proof law`, which can state cross-function rules, is used 0 times in the standard library, packages and examples.
- Past defects in "proved" modules came from wrong claims (`Std.Schedule`, three fixes) or a missing one (`TautAi.Permit`
  could be forged). Most findings in the project's own reviews were in hand-written runtime code.
- The project's 0D pilot agrees: planted **specification** mistakes were caught automatically 0 times out of 12 in every
  arm. Taut's advantage there was on body mistakes.

### 2.7 The memory failure

Agents in §5.3 made `tautc` use many gigabytes. A chain of calls to a helper with one `if` is enough:

| Calls | Longest line sent to Z3 | Peak memory | Result |
|---:|---:|---:|---|
| 6 | 9 KB | 4 MB | proved |
| 8 | 85 KB | 11 MB | proved |
| 10 | 768 KB | 34 MB | proved, 1.7 s |
| 12 | not measured | 248 MB | Unknown, 14 s |
| 21 | about 136 GB (extrapolated) | killed at the cap | none |
| 21, helper in another module with `ensures` | | 4 MB | proved, 0.2 s |

**Cause.** The verifier shares repeated terms internally but prints each use in full, so text triples per call. `ensures` on a
helper in the *same* module is not used as a summary (`compiler/pkg/taut_verify/src/vcgen.blood:7434`). `--rlimit` limits
Z3, not `tautc`; there is no memory cap.

**Two problems, two fixes.** Printing shared terms once kept 21 calls to 15 MB, but Z3 then answered "unknown". A
summary is also needed. This corrects my own starting view that contracts are only copies: **as a boundary for the prover they matter.**
The mistake is using one construct for both the boundary and the claim.

### 2.8 Incentives

| Rule today | What it rewards |
|---|---|
| Auto-approval needs a contract that determines the result fully | Copying the body |
| Any body edit under a partial contract is `BLOCKED` | Never writing a partial, useful claim |
| `mutate-spec` scores contracts by mutants killed | A copy kills everything |
| Faster code (checks removed) needs L2 or L3 | Raising the level for speed |
| "Every `Ok`/`Fail` constrained" | Restating trivial functions |

In the starter template, a `transfer` that moves nothing, one that empties the account and one that refuses an exact
balance are all **Proved**. A harmless rename, those three, *and no change at all* get the same `BLOCKED` verdict.
One check deserves credit: the verifier refused a `transfer` that always fails, because success was unreachable. Keep it.

## 3. What other work says

Links are to the sources; the last column is my conclusion.

| Finding | For Taut |
|---|---|
| Three verified distributed systems had 16 bugs, at interfaces, specs and tools, none in the verified protocol ([Fonseca 2017](https://cs.purdue.edu/homes/pfonseca/papers/eurosys2017-dsbugs.pdf)) | Test the seam to the runtime |
| Cedar: 4 bugs from proofs, 21 from differential and property testing of the real code ([2024](https://arxiv.org/abs/2407.01688)) | Same |
| CCF tied a TLA+ model to C++ by checking traces and found 6 subtle bugs ([2025](https://www.usenix.org/conference/nsdi25/presentation/howard)) | `follows` in the proposal |
| Strong specs found about twice the bugs of weak ones ([Polikarpova 2013](https://arxiv.org/pdf/1208.3337)) | Counter-evidence: partial claims do lose power |
| Independently written programs fail together ([Knight & Leveson 1986](https://ntrs.nasa.gov/api/citations/19870002808/downloads/19870002808.pdf)); so do coding agents, clustered on ambiguous specs ([2026](https://arxiv.org/abs/2606.20158)) | A second statement by the same author is weak evidence |
| Model-written tests tend to record what code does, not what it should do ([2024](https://arxiv.org/abs/2410.21136)) | Examples must name a source |
| Showing people concrete behaviours helped them judge AI code ([TiCoder](https://arxiv.org/abs/2404.10100)) | Undecided-behaviour questions |
| Liquid types: 9 usability barriers with 19 participants ([2025](https://catarinagamboa.github.io/papers/pre_print_barriers_liquid_types.pdf)); Flux still halved spec lines and removed loop annotations ([2023](https://nilehmann.github.io/papers/pldi23-flux.pdf)) | Ranges on types, not full refinement types |
| 2.6% of queries in large verified projects are unstable ([Mariposa 2023](https://www.andrew.cmu.edu/user/bparno/papers/mariposa.pdf)) | Do not let a build depend on every rule being proved |
| Verus lets the author hide or show a function's body to the prover ([guide](https://verus-lang.github.io/verus/guide/spec_functions.html)); Dafny does so at module exports ([tutorial](https://dafny.org/dafny/OnlineTutorial/Modules)) | Keep the boundary separate from the claim |
| SPARK treats absence of runtime errors as its own goal, below functional proof ([guide](https://docs.adacore.com/R/docs/gnat-25.1/spark2014/html/spark2014_ug/en/usage_scenarios.html)) | Automatic safety, chosen rules |
| seL4 needed roughly 20 lines of proof per line of code ([survey](https://arxiv.org/pdf/2003.06458)) | Full proof only for small, critical kernels |

Several figures for the 2026 papers came from abstracts and secondary summaries. I did not read those papers in full.

## 4. Four designs for the same requirement

*A payment is submitted at most once. Tax is taken on the subtotal, half-even. A split loses nothing.*

**A. Today.**

```taut
@complete
pub export fn on_ui(state: State, msg: UiMsg) -> (State, Array(Cmd))
  ensures match outcome { Ok(res) => match state { Ready(i) => match msg { PayPressed => /* the whole table again */ } } }
```

Good at slips in the body. Fails on shared mistakes and rules over a run, and a change touches both copies.

**B. Simplified: types, automatic safety, property tests.** Delete functional proof entirely.

```taut
test "submitted at most once" for run of Payment = submits(run) <= 1
```

The strongest rival. It found everything D found, with a tiny trusted base. It fails on rare inputs, and it never says "for every run".
(The syntax is illustrative; I measured it as TypeScript properties.)

**C. Refinement types.** Put the claim in the type.

```taut
pub fn split_even(total: Int in 0..=1_000_000, parts: Int in 1..=100)
  -> { out: Array(Int) | Array.len(out) == parts && Array.sum_by(out, fn(x) => x) == total }
```

Excellent for limits on one value, and good summaries for callers. It cannot say "at most once per run", its errors are
the known barrier, and `split_even` still needs induction the solver did not find. I did not build this one.
Its useful part, ranges, is in D.

**D. Rules (recommended).** Code is the definition. Say only what must survive a rewrite.

```taut
pub export fn total(items: Array(LineItem), tax_rate: TaxRate) -> Usd = {
  let sub = subtotal(items)
  sub + Usd.from_decimal(Decimal.mul(sub, tax_rate, to: 2, round: HalfEven))
}

example "half a cent rounds to the even cent, up" from "RFC-0001 §8.1, HalfEven" {
  total(items: [line(price: 0.10d, qty: 3)], tax_rate: 0.0500d) == 0.32d
}

rule "a payment is submitted at most once" for run of Payment { at_most 1 Cmd.Submit }
rule "the user alone can never reach Paid" for run of Payment using ui_msg { never State.Paid }
rule "an even split loses nothing" for total: Int in 0..=100_000_000_000, parts: Int in 1..=10_000 {
  Array.sum_by(split_even(total: total, parts: parts), fn(x) => x) == total
}
```

A failure shows the steps:

```text
x rule "a payment is submitted at most once": FAILS
    when start: Ready
      user "PayPressed" -> Sending + Submit
      server same intent, Refused("Enter") -> Declined
      user "PayPressed" -> Sending + Submit
```

| | A today | B tests | C refinements | D rules |
|---|---|---|---|---|
| Written twice | Body and contract | Only if a reference is written | Partly | No |
| Covers every input | Yes, for what is claimed | No | Yes, when it proves | When it proves; otherwise tested, and says so |
| Rules over a run | Not used | Yes | No | Yes |
| Predictability | Fails suddenly (§2.7) | High | Medium | Medium; falls back to testing |
| Main risk | False confidence | Missed rare inputs | Type errors nobody can read | "Tested" read as "proved" |

## 5. Experiments

Requirements and defects were written first ([REQUIREMENTS.md](evaluation/REQUIREMENTS.md)); later changes are listed there.

### 5.1 Which approach notices which defect

41 defects in five modules. *Body*: only the code is wrong. *Shared*: code and contract are wrong together.
*Weak*: the contract cannot see it.

| | Body (20) | Shared (13) | Weak (8) |
|---|---:|---:|---:|
| Types only | 0 | 0 | 0 |
| Automatic safety only | 3 | 1 | 2 |
| **Today's contracts** | **20** | **1** | **3** |
| Examples from requirements | 19 | 12 | 8 |
| **Property tests from requirements** | **20** | **13** | **8** |
| **Proposed rules and examples** | **17 + 3 n/a** | **12 + 1 n/a** | **8** |

"n/a": the defective popover code no longer exists.

Two warnings. Examples, tests and rules caught shared defects only because their expected answers came from outside the code. If the
requirement is misread, all of them miss. And I knew the defect list when writing the rules.

### 5.2 Size against the best rival

Tokens needed to state the checks, with helpers, by the same counting rule:

| | Property tests | Proposed | Ratio |
|---|---:|---:|---:|
| Payment | 633 | 129 | 4.9× |
| Pricing | 405 | 140 | 2.9× |
| WebSocket | 383 | 234 | 1.6× |
| Money | 646 | 432 | 1.5× |

Six of seven payment rules are proved for all runs. **No money rule is proved**; they are tested, where today 3,033
tokens of proof exist, although none of it backs the public promise of `split_even`.

### 5.3 Agents writing code

Twelve Sonnet agents built the same two small modules (refund decision, seat hold), then handled two change requests. The second
request quietly conflicts with "charge the card at most once". A hidden reference scored them.

| | Today's guidance | Proposed |
|---|---|---|
| Runs | 6 | 6 |
| Passed their own check | 2 | 3, and 3 more once my checker was fixed |
| Did not finish | 4 | 0 |
| Final code wrong (4,000 refunds, all hold steps) | **0 of 6** | **0 of 6** |
| Noticed the conflict | 3 of 3 that read the request | 6 of 6 |
| Tokens of claims | 779 and 957 | 553 to 1,048 |

**This is not a fair race, and completion rates should not be compared:**

- Round 1 was spoiled by my setup. `tautc docs` was broken for both arms, and my checker could not read one-line declarations. All three
  proposed-arm solutions pass unmodified with the checker fixed.
- In round 2 I stopped two of today's-guidance agents because the machine ran out of memory.
- All four unfinished runs hit the failure in §2.7 while rebuilding `Money.from_decimal`, which the docs do not mention.

What it does show:

- **Neither style changed whether the code was right.** At this size, the model got it right anyway.
- **The proposed style did not make agents write less.**
- Agents told to verify at L3 copied the whole transition table into `ensures`. None stated "at most once" as a claim.

Then I applied the unsafe reading of the second request to each first version, editing code and contract together:

| | Unsafe change | Safe change |
|---|---|---|
| Today (2 solutions): proof | **all proved, 2 of 2** | all proved |
| Today: their tests | fail, 2 of 2 | also fail, 2 of 2 |
| Proposed (6 solutions) | **6 of 6 fail, showing the double charge** | 6 of 6 pass |

One of the six was missed at first, because the generator rarely reused a seat number. I fixed the generator, not the rule.

### 5.4 Ordinary changes

| Change | Today | Proposed |
|---|---|---|
| Raise the order-number limit | 5 places | 1 |
| Rate limit wins over size limit | 4 places | 3 |
| Tax rounds down | 2 places | **3**, because two examples change too |

### 5.5 Decisions nobody made

For the pilot's four planted specification mistakes, the stock verifier says "Proved" each time. With contracts removed and nothing
added, the question list contained three of the four. One example copied from the requirement catches all four.

## 6. Keep, change, delete

| Keep | Change | Delete |
|---|---|---|
| Z3 back end, Phase 0 oracle, `requires`, invariants, domains, effects | `proof law` → `rule`, with run rules | L0–L3 |
| `ok_reachable` check | `Refuted` only after replay | `ensures`, `@complete`, `spec fn` |
| `proof fn`, for critical kernels | `domain` derives parse, value, schema | Determinacy classes and the approvals based on them |
| Exhaustive matching | Audit reviews rules, examples, types | `mutate-spec` score, VC counts, "% proved" |
| Deterministic solver settings | Agent guide: one page | Proved state for things the platform already does |

- **Guaranteed automatically:** types, exhaustiveness, safety or a remaining runtime check.
- **Declared by people:** limits in types, a few rules, examples with a source.
- **Left to tests:** browsers, databases, foreign code, rules the prover cannot settle.
- **Needs people:** whether a rule is the right one. No tool in this study could tell.

New problems are listed in [SPEC-PROPOSAL.md §12](SPEC-PROPOSAL.md).

## 7. The smallest experiment that could prove this wrong

The real question is **rules against property tests**, not rules against today's contracts.

1. Build `rule … for run of` and `example` in `tautc`, for machines only, with replay. Fix the SMT printer first.
2. Someone other than me picks three machines and writes eight change requests. Two must conflict with a stated requirement.
3. Give them to two groups of at least ten agents each: types plus property tests, and types plus rules. Same model and budget. Test the setup first.
4. Score with a hidden reference: conflicts noticed, wrong code accepted, tokens written, edits per change.

**Drop the proposal, and choose design B, if** the rules group accepts as many conflicting changes as the test group, **or** its
claims are not at least a third smaller. My agent data already hints that the second could happen.

## 8. Limits of this review

- One reviewer chose the cases, wrote the defects, the rival tests and the proposed versions.
- Five modules and two agent tasks. Tokens approximate effort; no human was timed.
- The prototype missed real failures three times before its input generation improved. Others may remain.
- Not tested: removing the database constraint, stability across solver seeds, designs B and C as Taut syntax, separate compilation.
- An early assumption of mine was wrong: the prover does look inside most callees, despite "opaque callees" in SPEC §4.1.
