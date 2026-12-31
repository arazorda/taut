# Reproduce and challenge the results

The design study used the [initial protocol](protocol.md), SHA-256 `1348b1bc1404d70a5369d30f91bbf8d9d48f4629331b40a82ea41336b2847f28`. This is a recorded plan, not an externally registered or blinded experiment. The baseline inspection and Popover suspicion predate it. The modulo, cost, no-op audit, changed-law, and payment reconstruction controls followed the initial results.

## Running it

From the repo root on a machine with the study tools, run

```sh
bash research/verification-review/astra/run.sh
```

The script exports the relevant tracked inputs at `464088f24fc444c5b9a942922d546efc37a22b6b` to a fresh temporary directory and prints its path. It builds the stock Blood release compiler unless `TAUTC` already names the matching absolute binary. It leaves raw JSON, individual mutant projects and generated JS under the printed directory for inspection. It never replaces checked-in results. To check the supplied observations without building, run

```sh
cd research/verification-review/astra
python3 check.py evidence
z3 -smt2 evidence/rare.smt2
```

Local setup was macOS arm64, Blood 0.0.26, Z3 5.5.0, Node 26.15.1, Bun 1.4.5, Python 3.15.3, and Chromium headless shell 159.0.8154.6. The repo browser helper takes `CHROME_BIN` for a different installation. Supply Z3 on PATH. The frozen repair scorer uses TypeScript 5.9.3 via the author’s absolute tsc path, so the archived TS arm is machine-specific. The copied sample loop is an evidence artifact. Run it from the generated scratch directory beside its compiled module. For portability the Node loader translates the Bun directory alias only in the pilot runner. No numerical or interpreter source was translated. Results and the exact solver witness are version-sensitive.

The live checkout advanced during research and the compiler refused the changed stdlib manifest. I kept the pinned compiler and reran from the initial Git snapshot. No manifest checks were disabled. The same checkout held the other requested studies. Their material was excluded.

## What was run

| Code | Evidence and interpretation |
|---|---|
| [study.py](study.py) | Checkout.Domain paired separately with Payment and Pricing. Unchanged package checks for UI and Otel. [Native summary](evidence/commerce.jsonl) |
| [tabs.py](tabs.py) | Extract a function and its type, export it, construct candidate sources, verify, mutate, audit and capture the native Z3 input stream. [Native summary](evidence/tabs.jsonl) |
| [change.py](change.py) and [extra.py](extra.py) | Paired old/new proof, equivalent and changed-law controls, [complete L2 and self-audit](evidence/extra.jsonl) |
| [identity.py](identity.py) | Extract init and shared helpers. Compare the same caller before and after each redesign. Also compile the original boot adapter as a test export. [Results](evidence/identity.jsonl) |
| [replay.ts](replay.ts) | Replay checkout, tab, host and boot probes. Use the frozen reference interpreter on 511 of 513 and the BigInt reference for exact rounding. [Node](evidence/replay-node.jsonl) and [Bun](evidence/replay-bun.jsonl) |
| [popover.ts](popover.ts) | Build the actual Gate 5 SPA consumer in three independent package configurations. Click, sample after 60 ms, invoke native hide, sample again. [Node](evidence/popover-node.jsonl) and [Bun](evidence/popover-bun.jsonl) ran the same Chromium binary |
| [pilot.ts](pilot.ts) | Regrade 18 stored repairs, three historical models × three tasks × two languages. [Node](evidence/pilot-node.jsonl) and [Bun](evidence/pilot-bun.jsonl) |
| [cost.py](cost.py) | Same-rule notation control, runnable loop, rotating order of repeated uncached CLI invocations. [Observations](evidence/cost.jsonl) |

In the JSON lines, a function vector contains evidence status, determinacy, mirror flag and failed VC kinds. An absent function may be outside the selected proof subset. The `all` field is the native report for selected functions, not a guarantee for every source declaration. The `joint` replay with `perLineBad` is pricing. The one with `badSmall` is Tabs. A failed semantic proof is counted only when the relevant status is Refuted. Mutator reports exclude TypeRejected from totals. Raw [current](evidence/mutate_current_base.json), [safety](evidence/mutate_safety_base.json) and [law](evidence/mutate_law_base.json) results remain separate.

Verification used `--ci --no-cache --json`. In the captured stream each VC resets the solver with seed zero and resource limit 1,000,000. The tap passes stdin through tee to Z3. Reference replay deliberately turns off runtime postcondition checks for the faulty body. JS builds also omit verified release gating so a refuted mutant can be observed in isolation. No rejected module was installed or shipped.

## Timing and cost

Five fresh CLI processes per Tabs variant ran in rotating order on a shared machine. Median and observed range in milliseconds were 33 (28–36) for the original, 28 (26–29) for safety alone, 36 (33–38) for complete modulo, 36 (32–42) for the lowerer output and 33 (30–38) for the generated equality obligation. These omit prototype generation, base verification, full change audit, and review time. They show feasibility on one small slice. They cannot establish a speedup. The cold Domain + Payment baseline took 6,378 ms in the recorded rerun. No claim about incremental performance follows.

Source size strips whitespace and line comments in these specific slices. The payment comparison includes the flags definition, init and changed construction statements in the adapter. Shared helpers and unchanged code are excluded from each arm. One caller was measured. A public migration could have many. The wire version is a research control and exposes more input than a minimal domain API. A nine-character difference should be treated as a tie.

## Human and agent evidence

The stored repairs passed 9/9 for Taut and 9/9 for TypeScript on each engine. The [task builder](../../../phase0/0d-audit-pilot/repair_tasks.ts#L48) actually restores the correct error precedence before giving the ledger task to the repair agent. That is useful isolation for an implementation-repair study. It removes the correlated policy defect the new design must address. The original [blinded packet](../../../phase0/0d-audit-pilot/arms/arm_d_taut/p1.tt) and [answer key](../../../phase0/0d-audit-pilot/ground_truth.json) retain it.

There was no fresh randomized authoring trial comparing proposed syntax, and the other concurrent research threads were neither subjects nor sources. Archived repairs have no power to rank the new designs. No reviewer times or agent productivity numbers were inferred. The protocol for a new experiment is in [the proposal](proposal.md#migration-and-first-decision).

## Limits

- Five deliberately selected slices, no random sample. The index-511 failure is synthetic. The Popover mismatch was observed in original code.
- Two JS engines exercised emitted logic. UI behavior was observed in one headless browser, without a physical pointer, assistive technology or exhaustive event schedules.
- The pricing grid covers one rate, two lines and quantity one. It exercises both exported pricing entry points with the same arguments the server selects. It does not run the full HTTP server.
- The order adapter experiment ends at the recovered state or command. No transaction was submitted. Additional checks are required for persistence, deduplication and provider behavior.
- The prototype lowerers recognize only these examples. They do not constitute a production compiler. Proofs remain conditional on the trusted compiler and solver. The user-visible diagnostic and the approval policy in the proposal are designs, not shipped features.
