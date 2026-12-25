# Phase 0D — Pre-Registered 4-Arm Blinded Audit Pilot Protocol

## 1. Objective
Empirically falsify (or confirm) Taut's core thesis before investing in the native `blood-ml` compiler:
> Does Taut measurably improve defect detection and human audit accuracy on AI-authored decision cores without crippling LLM repair rates or JS runtime performance?

## 2. Four Experimental Arms
1. **Arm A:** Strict TypeScript + Effect
2. **Arm B:** Strict TypeScript + runtime contract checks
3. **Arm C:** Dafny-to-JS
4. **Arm D:** Taut (v3.3 + ~10k-token `taut spec --json`)

## 3. Workload & 12 Seeded Defects (4 per Core)
Cores: `Billing.Ledger.transfer`, `Inventory.Reserve.reserve`, `Billing.Invoice.compute_totals`.
- **≥4 defects planted inside the contracts/requirements themselves** (wrong precedence, missing frame, wrong rounding mode, missing overflow guard / weak conservation), testing whether humans catch *specification* errors rather than rubber-stamping green proofs.
- **≥4 implementation/arithmetic/overflow defects** (e.g., off-by-1¢ float rounding, `..from`↔`..to` swap, stale version check).
- **≥4 JS/TS boundary defects** (hostile Proxy, sparse array, JSON truncation, egress mutation, `Usd` 100× scaling error).

## 4. Design & Power
- **Blinded Latin-square assignment** with independent non-author reviewers; track both true-positive defect detection and false-positive rate.
- **Early Paper Audit (immediately after Phase 0A):** Run a fast paper audit on `Billing.Ledger.transfer` (including `SpecMirrorsBody`) before building full 0D tooling.
- **Statistical Power & Inconclusive Branch:** Pre-register non-inferiority margin vs. Dafny (`Δ = 10 pp`) and sample size (`~58` observations/arm for 80% power on the `25 pp` TS superiority test; `~230` observations/arm for `10 pp` non-inferiority vs. Dafny). If pilot variance yields an inconclusive CI, execute an explicit `"inconclusive -> extend"` branch rather than declaring a false win.

## 5. Hard Split Go / Pivot / Kill Gate
Proceed to Phase 1 (`blood-ml` native compiler) **only if ALL hold**:
1. **vs. Best TypeScript arm (`TS+Effect` / `TS+contracts`):** `≥ 25 pp` higher seeded-defect detection.
2. **vs. Dafny-to-JS:** Non-inferior defect detection (within pre-registered margin) **AND** clear wins on JS/TS boundary defect detection, median human review time (`≤ 2 min/fn`), and runtime speed (`≤ 2×` hand-written exact-arithmetic validated JS).
3. **Agent Authoring:** Frontier LLM Pass@3 repair rate within `15 pp` of TypeScript.
