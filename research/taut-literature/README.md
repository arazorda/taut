# What a green Taut build can tell a reviewer

**Research synthesis · 28 December 2026 · Taut v3.3 · native compiler 31cc4b9**

> Start with the [final implementation plan](PLAN.md). The [second review](REVIEWS-v2.md) documents the false proof that changed the order in [Draft 2](PROPOSAL.md). The [first review](REVIEWS.md) covers the earlier D10 discrepancy.

Taut has a useful advantage when someone changes a rule. It can compare the proposed contract with the one already approved. **The harder case is accepting a rule for the first time.** Three deliberately incorrect policies passed verification, had a unique outcome and killed every generated implementation mutant. All three produced the wrong answer for a small example taken from the written requirements. The semantic diff blocked them when given a correct baseline.

My recommendation is to make independently chosen examples part of accepting a decision core. For later changes, put the smallest example that distinguishes the two contracts in front of the reviewer. Keep the existing proof and approval rules intact.

[Reproduction script](replay.py) · [Recorded results](results.json) · [Literature and experiments across all 32 searches](field-guide.md)

## What I measured

I isolated the four contract defects from the [Phase 0D ground truth](../../phase0/0d-audit-pilot/ground_truth.json), using its [written business requirements](../../phase0/0d-audit-pilot/requirements.md) to decide the expected answers. The original pilot combined multiple defects per packet. Here each comparison changes one rule at a time. For each, I verified the original, changed only the implementation as a control, then changed the contract to agree with the altered implementation.

| Rule and distinguishing input | Required → altered outcome | Body only | Body and contract | Mutants killed on altered version |
|---|---|---|---|---|
| D01 · Transfer one cent from a frozen account to itself | `SameAccount` → `AccountFrozen` | Refuted | Proved, complete | 9 of 9 |
| D05 · Reserve one unit from empty stock at version 2, expecting 1 | `VersionConflict` → `InsufficientStock` | Refuted | Proved, complete | 9 of 9 |
| D09 · One five-cent line at 10% tax, round upward instead of half-even | Tax 0¢ → 1¢ | Refuted | Proved, complete | 6 of 6 |
| D10 · Two five-cent lines at 10% tax, round each line instead of the subtotal | Tax 1¢ → 0¢ | Refuted | Refuted, underdetermined | Skipped |

The original versions all proved. All four comparisons of each baseline with itself were auto-approved. **All four policy changes were blocked** by `tautc audit --diff <base> --z3`. Each had equivalent preconditions and incomparable postconditions. D10 also lost proof evidence. Its changed version reported two failed domain-bound obligations and two failed postconditions. The report does not establish which of these came from limitations in the encoding. I ran D10 in checked mode only for the changed case.

The first two examples show why a second postcondition alone is insufficient. Conservation of money and stock says nothing about which error wins when two guards fire. D09 is subtler. The compiler reported `mirrorsBody: false` and `hasIndependentEnsures: true` for both versions. The aggregate specification and fold implementation have different structures, yet both can select the same wrong rounding mode. Structural independence and independent judgment are different properties.

The [mutation generator](../../compiler/pkg/taut_verify/src/mutate.blood#L155) selects function **body** spans. Its [scoring loop](../../compiler/pkg/taut_verify/src/mutate.blood#L583) excludes type-rejected cases, then counts a remaining mutant as killed when the project no longer proves. This measures how readily body changes disturb verification. It cannot tell a reviewer who picked the right policy. It also combines refutation and inconclusive proof outcomes. I used the reported counts as delivered and did not individually adjudicate the mutants.

### Reproduction and limits

Run from the repository root with Blood, Z3, Python 3, Node and Bun available.

```sh
work=$(mktemp -d)
cp -R compiler/pkg compiler/workspace.blood "$work/"
(cd "$work" && blood build --release --opt 3 --lto thin taut_driver.main -o "$work/tautc")
python3 research/taut-literature/replay.py "$work/tautc" > "$work/results.json"
diff -u research/taut-literature/results.json "$work/results.json"
```

The run used Blood 0.0.25, Z3 5.5.0, Node 26.15.1 and Bun 1.4.5. I compared the 104 tracked compiler package files in the build copy with commit `31cc4b9`. The script uses temporary projects, clean `verify --ci --no-cache`, default `mutate-spec` for proved versions, and the public JS facades. It checks JSON outcomes on both engines in `--runtime-check-specs` mode and, where proved, `--verified --opt`. All compared outputs agreed. The body-only controls are verification runs. D10 uses the pilot's P5 program with half-even restored to isolate where rounding occurs.

These are four selected examples from three cores. They demonstrate a mechanism, give no estimate of its frequency, and do not constitute a full compiler or frozen-interpreter differential run. The proof successes are consistent with [Taut's scoped guarantee](../../SPEC.md#12-scoped-verification-guarantee-replacing-zero-runtime-error).

## What the literature changes about the next step

### 1. Give reviewers a way to challenge the first contract

[IronSpec](https://www.usenix.org/conference/osdi24/presentation/goldweber) found ten specification bugs across six verified systems by combining sanity checks, independent properties and specification mutation. [MutDafny](https://arxiv.org/abs/2511.15403) asks a complementary question by changing implementations and seeing what the contract permits. The distinction explains the result above. To test a rule's meaning, deliberately change the rule and ask whether an independently written example or property rejects the change. To test how tightly that rule constrains code, hold it fixed and change the code.

[Catala's practitioner guide](https://book.catala-lang.org/en/3-5-lawyers-agile.html) warns that layers of intermediate specifications can obscure the source decision. [CUTECat](https://2024.splashcon.org/details/prolala-2024-papers/6/CUTECat-Generating-Testcases-for-Fiscal-Laws-through-Concolic-Execution) explores generating examples that legal reviewers can inspect. The useful compromise for Taut is a small set of **decisions tied to the original requirement**, with expected outcomes recorded before a reviewer sees generated code.

For the next core, ask the rule owner to choose one case where two failures apply, one exact boundary and a neighboring value, and one transformation that should preserve the outcome. For an invoice, replacing one ten-cent line with two five-cent lines at the same rate should preserve tax when tax is defined on the subtotal. A second pair, one five-cent line and one fifteen-cent line at 10%, distinguishes ties rounding down and up. A test that always rounds ties down would pass the first example alone.

Use D01–D10 as regression examples. For an evaluation, seal new cases before generation. Report separately whether valid inputs were excluded, invalid outcomes admitted, or the wrong unique outcome selected. [Spec-Harness](https://arxiv.org/abs/2604.00280) separates these dimensions for Java specifications. A [study of generated tests](https://arxiv.org/abs/2607.05139) found that exposing test generation to faulty code can reproduce the same error. Neither study establishes an effect size for Taut.

### 2. Turn a blocked semantic diff into a reviewable decision

A reviewer seeing `Incomparable` still has to work out what changed. Start with a small set of already approved examples. Run both versions on them and show the first differing field, including the error payload. Then try to find a smaller distinguishing input from the solver. A useful review would read as follows.

> **Inventory rule changed.** There is no stock left. The row is at version 2 and the caller expects version 1. The prior contract asks the caller to refresh its version. The proposed contract reports insufficient stock. Which recovery should clients perform first?

Validate the example against each version's input domain. If only one accepts it, report a domain change. When both accept, preserve the full old and new outcomes. For a partial contract, distinguish a possible outcome permitted by the formula from one produced by the implementation. If the solver cannot supply a replayable input, keep the block and state what remains unresolved.

The [current replay path](../../compiler/pkg/taut_verify/src/vcgen.blood#L7177) reconstructs booleans and selected integer parameters. It marks a successful concrete replay of a flagged obligation as a modular gap. [Giant-step assertion checking](https://arxiv.org/abs/2108.02967) adds a second execution in which calls and loops take contract-permitted values. A failure only there supports a weak-contract diagnosis. [Why3's implementation](https://why3.gitlabpages.inria.fr/why3/manpages.html) also distinguishes invalid and incomplete replays. Prioritize records, nominal domains, scaled decimals and arrays to make the existing three cores useful here. The witnesses in this report were supplied by hand.

### 3. Test whether the extra evidence helps a person

The [Phase 0D report](../../phase0/0d-audit-pilot/REPORT.md) recorded automatic detection of eight of twelve seeded defects for Taut, including zero of the four contract defects. Three model reviewers reached a ceiling on combined recall for Taut and both TypeScript arms. Counting findings measures reports to process. It does not measure minutes, and independently confirmed extra findings have value.

Keep the [four-arm protocol](../../phase0/0d-audit-pilot/protocol.md) intact. Run a separate randomized comparison of the current Taut review against the same review with examples. Include correct changes and deliberately wrong changes, fresh tasks, and at least one rule with no prior version. Rotate tasks so a person never sees both forms of a defect. Collect correct decisions, false alarms, elapsed review time, and whether the reviewer can explain the controlling requirement. Treat reviewer and task as sources of variation. [Westfall, Kenny and Judd](https://pubmed.ncbi.nlm.nih.gov/25111580/) explain why adding people cannot always compensate for too few distinct tasks. Recalculate power under the actual design before recruitment and retain the inconclusive branch.

## Original recommendations before review

1. **Run the four examples as a standalone review exercise.** Add unseen variants, including legitimate policy changes. Success means the participant can identify the changed rule and choose the required behavior. A blocked diff on its own earns no credit.
2. **Improve evidence in the existing CLI.** Split mutation results into refuted, unproved by resource limit or unknown, invalid, and still proved. Track equivalent or unresolved survivors separately. Attach replayed old and new results to blocked diffs. Neither examples nor mutation scores should grant proof or authorize check removal.
3. **Keep checking the trusted machinery independently.** Compare cached proofs with clean runs after controlled edits, validate the observable behavior of individual optimizations, and compare reduced schedules with tiny exhaustive models. [Cedar](https://arxiv.org/abs/2407.01688) reports four validator bugs found during proofs and 21 additional bugs through differential and property testing. That experience supports funding both activities.
4. **Use the human pilot to set priorities.** If examples improve correctness at a tolerable time cost, extend them to schema evolution and checkout recovery. If reviewers are already correct but slow, test shorter explanations. If neither changes, investigate the task mix before expanding the language.

## Scope of the survey

Thirty-two GPT-6 Luna agents at medium reasoning effort searched separate topics. I selected sources for their relevance to the current implementation, checked the principal claims against primary texts and local code, and tested the central hypothesis above. This is a targeted survey. The [field guide](field-guide.md) covers the other findings, including negative results, older engineering notes and experiments that remain proposals. No compiler, frozen oracle or language rules were changed.
