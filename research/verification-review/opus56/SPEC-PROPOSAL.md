# Proposed specification: rules, not levels

Status: proposal. It replaces the assurance parts of `SPEC.md` (levels, `ensures`, `@complete`, determinacy,
`mutate-spec`, approval classes). Types, effects, realms, numerics and the Phase 0 semantics stay as they are.
**[P]** marks behaviour that runs in `prototype/`. Everything else is design and has not been built.

## 1. What the programmer writes

| Construct | Meaning |
|---|---|
| Types with ranges | Limits on one value. The compiler derives parse, value, schema and boundary checks. |
| `requires` | A condition that links several inputs. |
| Pure functions | Their own definition. Never restated. |
| `rule` | Something that must stay true if the function is rewritten. |
| `example … from "source"` | One decision that could have gone the other way, copied from a requirement. |
| `proof fn` | Optional help for the prover in a critical kernel. Kept from today. |

There is no `level`, `ensures`, `@complete`, `spec fn` or `mutate-spec`.

```ebnf
rule     = "rule" string "for" ( params | run ) [ "when" expr ] "{" ( expr | run_prop ) "}" ;
params   = name ":" type [ "in" range ] { "," … } ;
run      = "run" "of" Machine [ "using" ( "ui_msg" | "server_msg" ) ] ;
run_prop = "at_most" int Ctor | "never" Ctor | "final" Ctor ;
example  = "example" string [ "from" string ] "{" ( expr | call "fails" Ctor ) "}" ;
```

All forms above run in the prototype **[P]**, including ranges in signatures: `parts: Int in 1..=10_000`.

## 2. What each construct means

**Rule over inputs.** For all inputs of the given types that satisfy `when` and every `requires` of the functions
called, the body is `true`. If a call written `f(x)?` fails, the rule does not apply to that input.

**Rule over runs.** A run starts at `init` and handles any finite sequence of messages.
`at_most n C`: command `C` is emitted at most `n` times. `never C`: state or command `C` never occurs.
`final C`: once in `C`, the state no longer changes.

**Example.** A closed `Bool`. A failing call makes it false unless it says `fails E`.
`from` names where the expected answer came from. The compiler cannot check that claim, so review shows it.

**Safety.** Overflow, bounds, division, `requires` and invariants are checked for every pure function without being
asked. An obligation that is not proved leaves a runtime check in the build and is reported.

## 3. Evidence is output, not a declaration

| Evidence | Meaning | Allowed in a release |
|---|---|---|
| proved | Holds for every input or every run | yes |
| tested | No failure in *n* generated cases; the count is shown | yes, visibly |
| FAILS | A concrete failing input or trace, reproduced by running the code | no |

- A solver answer of "refuted" is **never** shown on its own. It is replayed. If the replay does not fail, the result
  is "tested, not proved". Today the verifier reports `Refuted` for laws that are true (REPORT §2.6).
- `taut.lock` records the evidence of each rule. A removed rule, or proved → tested, fails the build until the lock is
  updated in a reviewed change **[P]**.
- No percentage of proved functions is published. It rewards easy proofs.

## 4. Decisions nobody has made

After the rules and examples pass, the compiler tries near-miss versions of the code: a neighbouring boundary, two
checks in the other order, another rounding mode. If a variant passes everything and behaves differently, it is
reported as a question with a concrete input **[P]**:

```text
? decide, line 36: decide({ …, days: 31, final_sale: true }, "0.01")
    gives fails FinalSale; with 'order.days > 30' tested before 'order.final_sale' it would give fails TooLate
```

This is a prompt for the author and the reviewer. It is not a score and does not block a build.

## 5. Modules, summaries and separate compilation

- Inside a package, a pure non-recursive function is transparent to the prover.
- Across packages, callers see the signature: parameter and result types with ranges, `requires`, the possible errors,
  and rules marked `pub rule`. A private body can change without re-proving its users.
- **A result range is a cut.** `-> Int in 0..=1_000` is proved once and may replace the body for callers.
  The prover tries the summary first and opens the body only if that is not enough.

The last point is a correctness-of-tooling requirement, not a convenience. Today a chain of 12 calls to a helper with
one `if` ends in `Unknown`, and 21 calls exhaust memory; with a summary, 21 calls take 0.2 s (REPORT §2.7).

Adding a claim must never hide information. Today, adding a partial `ensures` to a function in another module replaces
its body and can turn a proved law into a refuted one. Rules never replace a body.

## 6. Verification of run rules

1. Reduce each state to its constructor. Run the compiled code to suggest which constructor-to-constructor steps exist
   and how many counted commands each step emits.
2. For each constructor and message channel, ask the prover to confirm that there are no other steps.
3. Search the confirmed graph. If no path breaks the rule, no run of any length does: **proved**.
4. Otherwise search short real runs for a failing trace, then shrink it. If none is found: **tested**.

This is sound because step 2 is proved; step 1 only guesses **[P]**. It is incomplete: a rule that depends on data
inside a state, such as a counter, will stay "tested". Adding a user-written invariant for such cases is left open.

## 7. Code outside the prover

```taut
extern module Ws.Runtime from "./runtime/taut_ws.mjs" follows TautWs.Protocol {
  decide_outbound_enqueue via "enqueue"
}
```

`follows` generates a differential test between the model and the foreign code. Its evidence can only be "tested".
A model that no shipped code imports, exports or `follows` gets a warning: *proved, but nothing uses it*.
The syntax is unbuilt; the test it would generate is `experiments/ws_conformance.mjs`.

## 8. Review and approval

| Change | Review |
|---|---|
| Rule, example, public type, range, `requires` or error removed or changed | Always, first in the list |
| Evidence weakened | Always |
| Body changed, all rules and examples unchanged and passing | Normal review; show behaviour differences found by running old against new |
| No difference | Nothing to approve |

Being "fully specified" no longer buys automatic approval. That reward is what produced contracts that copy bodies.

## 9. Standard library

- `Array.sum_by` and `prefix_sum_by` become ordinary callable functions. Today they exist only in contracts, so authors
  write the loop in code and the sum in the contract.
- `domain T = Int in a..=b` derives `T.parse`, `T.value` and `T.schema`. `Money.from_decimal` and its siblings are
  documented: 4 of 6 agents following today's guidance rebuilt that conversion by hand.

## 10. Compiler architecture

| Part | Change |
|---|---|
| Parser | Add `rule`, `example`, `for run of`, inline ranges. Remove `level` after migration. |
| Type checker | Infer "provable" from effects. Range types on parameters and results. |
| Obligation generator | Safety for all pure code. Rules become the existing `proof law`. Run rules follow §6. |
| **SMT printer** | Emit each shared term once (`define-const` or `let`). Text must grow with the term graph, not the tree. |
| **Solver driver** | A memory cap next to `rlimit`. Past the cap: "tested", with the function named. |
| Summaries | Honour result ranges within a module as well as across modules (`vcgen.blood:7434` skips this case today). |
| Runner | Input generation, shrinking and replay on compiled code. In the prototype this is about 80 lines. |
| Lock and audit | Store evidence per rule. Drop determinacy classes. Fix the self-diff result (REPORT §2.8). |
| Oracle | Phase 0 stays frozen. Lowered rules are ordinary laws, so the differential tests still apply. |

## 11. Migration

1. Fix the printer, the memory cap and the self-diff. These are defects whatever happens to this proposal.
2. Add `rule` and `example` beside `ensures`. Nothing existing breaks.
3. Run the decisive experiment (REPORT §7). Stop here if it fails.
4. Convert module by module: delete contracts that equal their body, turn the rest into rules, copy examples from the
   requirement. Record which claims were dropped.
5. Remove `level`, `@complete`, `mutate-spec` and determinacy gating one edition later.

## 12. New problems this creates

- **Weaker evidence can look the same.** All money rules drop from "proved" (by 3,033 tokens of proof) to "tested".
  The lock and the visible count reduce this risk; they do not remove it.
- **Weak generators hide failures.** The prototype missed real failures three times because of how it chose inputs.
- **Examples add places to edit.** Changing tax rounding went from 2 edits to 3.
- **Authors can still write worthless rules.** Nothing stops a rule that repeats the formula. The guide discourages it.
- **Transparent bodies cost prover time** unless §5 and the shared printer are in place.
- **Rules on functions that can fail** cannot be proved yet: the stock verifier refuses such calls inside a law.
