# Taut Verification Model — Foundational Language-Design Review (`neon`)

This directory contains an independent, evidence-backed foundational design review of Taut's verification model, together with reproducible corpus audits, competing language designs, an isolated executable Z3/PBT prototype, dual-engine experimental evaluations, and a proposed replacement verification specification.

## Artifacts Index

| File | Description |
|---|---|
| [`REPORT.md`](REPORT.md) | Full 6-part foundational design review (Primary evidence, language-design diagnosis, prior art synthesis, 4 competing designs, 7-part empirical evaluation, and concrete recommendation + falsification experiment). |
| [`PROPOSED_SPEC.md`](PROPOSED_SPEC.md) | Concrete, implementable replacement verification specification (Design C: Level-Free, Single-Source Verification). |
| [`scripts/audit_corpus.py`](scripts/audit_corpus.py) | Reproducible read-only audit of all 152 `.tt` files (`std/`, `packages/`, `examples/`, `eval/`), all 15 `packages/*/runtime/*.mjs` files, and live `tautc verify --ci --no-cache` runs. |
| [`prototype/smt_engine.ts`](prototype/smt_engine.ts) | Real Z3 (`z3 -smt2 -in`) verification, direct semantic equivalence diffing (`f_old == f_new`), and deterministic property-based testing engine. |
| [`prototype/connectivity_audit.ts`](prototype/connectivity_audit.ts) | Prototype static call-graph runtime-connectivity & boundary-integrity auditor (`UnwiredPolicyModule`, `DisconnectedJsRuntime`, `UncheckedCallerPrecondition`, `IgnoredWireIdentityField`, `TautologicalConstantProof`). |
| [`prototype/cases_design_c.ts`](prototype/cases_design_c.ts) | Executable Design C & Design D models, AoRTE VCs, first-class laws, hybrid semantic diffs, and intent anchors across all 5 representative cases + 1 positive control (`Std.RateLimiter`). |
| [`experiments/run_experiments.ts`](experiments/run_experiments.ts) | Reproducible dual-engine (Bun JSC & Node V8) experimental harness covering Experiments 1–4 and 7 (implementation mutation, spec mutation, correlated AI bugs, runtime integration failures, latency & multi-seed stability). |
| [`experiments/exp5_exp6_ablation_and_change.py`](experiments/exp5_exp6_ablation_and_change.py) | Reproducible measurement script for Experiment 5 (proof & test ablation across existing suites) and Experiment 6 (code/spec footprint & requirement-change amplification). |
| [`designs/design_b/`](designs/design_b/SUMMARY_AND_SAMPLES.tt), [`designs/design_c/`](designs/design_c/), [`designs/design_d/`](designs/design_d/SUMMARY_AND_SAMPLES.tt) | Concrete side-by-side proposed Taut source files for the competing designs across the representative cases. |
| [`data/corpus_audit.json`](data/corpus_audit.json), [`data/experiment_results_bun.json`](data/experiment_results_bun.json), [`data/experiment_results_node.json`](data/experiment_results_node.json), [`data/exp5_exp6_results.json`](data/exp5_exp6_results.json) | Raw reproducible JSON outputs from every audit and experiment run. |

## Reproducing All Measurements

Build an isolated `tautc` binary in a temporary directory (so the checkout remains completely clean), then run:

```bash
# 1. Corpus & live verification audit
python3 research/verification-review/neon/scripts/audit_corpus.py \
  --tautc /path/to/tautc \
  --out research/verification-review/neon/data/corpus_audit.json

# 2. Experiments 1–4 & 7 (dual-engine: Bun and Node)
bun run research/verification-review/neon/experiments/run_experiments.ts \
  --tautc /path/to/tautc \
  --out research/verification-review/neon/data/experiment_results_bun.json
node research/verification-review/neon/experiments/run_experiments.ts \
  --tautc /path/to/tautc \
  --out research/verification-review/neon/data/experiment_results_node.json

# 3. Experiments 5 & 6 (test ablation & requirement-change amplification)
python3 research/verification-review/neon/experiments/exp5_exp6_ablation_and_change.py
```
