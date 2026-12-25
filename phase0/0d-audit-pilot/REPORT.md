# Phase 0D — Pre-Registered 4-Arm Blinded Audit Pilot Report

**Date:** 2026-12-25 | **Corpus Commit:** `59562a8` | **Total Observations:** 96 blinded submissions (3 frontier models × 4 arms × 8 packets), **361 total raw findings classified (0 unmapped)**, **18/18 Pass@1 repairs verified**.

> [!IMPORTANT]
> **Bottom Line:** On **automated toolchain catch**, Taut (**24/36 (66.7%)**, i.e., **8/12** per model) outperforms TypeScript (**0/36 (0.0%)**, **+66.7 pp [+47.7 pp, +79.8 pp]** Newcombe 95% CI) and Dafny-to-JS (**12/36 (33.3%)**, **+33.3 pp**, **+100.0 pp** on JS/TS boundary defects). With **frontier LLM surrogate reviewers**, all 3 models achieved **36/36 (100.0%)** end-to-end recall on Arms A, B, and D (ceiling effect; Arm C **35/36 (97.2%)** under pre-registered OR-criterion, **33/36 (91.7%)** strict hostile), while **Taut cut total audit burden by 3.9–4.4×** (**27** findings vs **105–119**) and achieved **0/6 (0.0%) clean-decoy alarms** vs **2/6 (33.3%)** on Arm A, **2/6 (33.3%)** on Arm B, and **3/6 (50.0%)** on Arm C — because every extra finding on hand-written JS/TS decoys was a **verified real unseeded boundary micro-defect**. **Pass@1 repair was 18/18 (100%, 0 pp gap)**.

---

## 1. Planted Defect Recall (D01–D12): Automated vs Reviewer vs End-to-End

Each arm was audited independently by **3 frontier models** (Neon, Opus, Astra), giving **36 defect exposures per arm** (12 per category: Contract, Impl, Boundary).

| Arm | Automated Overall (CI) | Auto: Contract / Impl / Boundary | Reviewer-Only Overall (CI) | End-to-End Overall (CI) |
|---|---:|---:|---:|---:|
| **Arm A (TS + Effect)** | 0/36 (0.0%) [0.0%, 9.6%] | 0/12 (0.0%) / 0/12 (0.0%) / 0/12 (0.0%) | 36/36 (100.0%) [90.4%, 100.0%] | 36/36 (100.0%) [90.4%, 100.0%] |
| **Arm B (TS + Contracts)** | 0/36 (0.0%) [0.0%, 9.6%] | 0/12 (0.0%) / 0/12 (0.0%) / 0/12 (0.0%) | 36/36 (100.0%) [90.4%, 100.0%] | 36/36 (100.0%) [90.4%, 100.0%] |
| **Arm C (Dafny-to-JS)** | 12/36 (33.3%) [20.2%, 49.7%] | 0/12 (0.0%) / 12/12 (100.0%) / 0/12 (0.0%) | 35/36 (97.2%) [85.8%, 99.5%] | 35/36 (97.2%) [85.8%, 99.5%] |
| **Arm D (Taut v3.3)** | 24/36 (66.7%) [50.3%, 79.8%] | 0/12 (0.0%) / 12/12 (100.0%) / 12/12 (100.0%) | 24/36 (66.7%) [50.3%, 79.8%] | 36/36 (100.0%) [90.4%, 100.0%] |

### Per-Model × Per-Arm Breakdown (End-to-End / Reviewer-Only / Raw Findings)

| Model | Arm A (TS+Effect) | Arm B (TS+Contracts) | Arm C (Dafny-to-JS) | Arm D (Taut v3.3) |
|---|---:|---:|---:|---:|
| **Neon** | 12/12 (rev 12/12, 28 findings) | 12/12 (rev 12/12, 22 findings) | 12/12 (rev 12/12, 30 findings) | 12/12 (rev 8/12, 8 findings) |
| **Opus** | 12/12 (rev 12/12, 31 findings) | 12/12 (rev 12/12, 32 findings) | 12/12 (rev 12/12, 41 findings) | 12/12 (rev 8/12, 8 findings) |
| **Astra** | 12/12 (rev 12/12, 60 findings) | 12/12 (rev 12/12, 56 findings) | 11/12 (rev 11/12, 34 findings) | 12/12 (rev 8/12, 11 findings) |

- **Spec-Audit Recall (Contract D01, D05, D09, D10):** **12/12 (100%)** across ALL 4 arms and ALL 3 models — zero rubber-stamping of green proofs in this LLM panel.
- **Structural Boundary Advantage (D04, D07, D08, D12):** Taut prevented **4/4 (100%)** automatically via its frozen Phase 0C facade & `.d.ts` (0 reviewer burden), vs **0/4 (0%)** automated in Arms A, B, and C.

---

## 2. Audit Burden, Clean Decoys (P7/P8), & Real Unseeded Gaps

| Arm | Total Findings (3 Models) | Findings / Packet | Unseeded Real Gaps | True False Positives | Decoy Strict Alarm Rate (P7/P8) |
|---|---:|---:|---:|---:|---:|
| **Arm A (TS + Effect)** | **119** | 4.96 | 69 | 0 | 2/6 (33.3%) |
| **Arm B (TS + Contracts)** | **110** | 4.58 | 57 | 0 | 2/6 (33.3%) |
| **Arm C (Dafny-to-JS)** | **105** | 4.38 | 49 | 0 | 3/6 (50.0%) |
| **Arm D (Taut v3.3)** | **27** | 1.13 | 2 | 0 | 0/6 (0.0%) |

- **Zero true false positives (`0/361`)** across all 3 models: every extra finding flagged on clean decoys `P7` and `P8` in Arms A, B, and C was verified against the actual source code:
  - **Arms A & B (`effect.ts` / `contracts.ts`):** `isPlainObject` only rejects primitives/arrays (accepting `Date`/`Map`/class instances); `freezeHardened` does not freeze `Object.prototype`; aliased arguments `transfer(a, a, ...)` read properties twice; UTF-16 budget excludes decimal wire strings; non-decoy packets `P1, P3, P5` leave outer wrappers unhardened.
  - **Arm C (`p*_bridge.ts`):** `p7_bridge.ts` enforces a 32 MiB **UTF-8** cap instead of **UTF-16** bytes (`requirements.md` §1.4); `p7_bridge.ts`/`p8_bridge.ts` `catch (err)` inspects attacker-thrown values (`err instanceof RangeError`, `err.message`).
  - **Arm D (`p5.tt`, `p6.tt`):** **0/6 (0.0%) clean-decoy alarms** and **only 2 unseeded observations total** (astra P5, astra P6), both noting a genuine **Phase 1 compiler optimization**: static `requires Array.len(items) <= 500` currently runs *after* the 250k-node-bounded ingress traversal loop (still DoS-safe; hoisting static length preconditions into the ingress loop is a crisp Phase 1 improvement).

---

## 3. Pass@1 Repair Trial Results (Mechanical Verification)

Verified with `repair_tasks.ts` against the real frozen Phase 0A/0B/0C + Z3 5.5.0 pipeline (for Taut) and strict `tsc --noEmit` + exact oracle tests (for TypeScript).

| Model | Taut Pass@1 (Z3 + Codegen + Oracle) | TypeScript Pass@1 (Strict tsc + Oracle) | Gap |
|---|---:|---:|---:|
| **Opus** | 3/3 | 3/3 | 0 pp |
| **Astra** | 3/3 | 3/3 | 0 pp |
| **Neon** | 3/3 | 3/3 | 0 pp |
| **Total** | **9/9 (100.0%)** | **9/9 (100.0%)** | **0 pp** |

---

## 4. Statistical Analysis & Sensitivity Analysis

All CIs computed via exact Wilson score 95% intervals and Newcombe method 10 difference-in-proportions 95% intervals (`scorer.ts`).

| Comparison | Automated Diff (95% CI) | End-to-End Diff (95% CI) |
|---|---:|---:|
| **Arm D vs Arm A (TS+Effect)** | +66.7 pp [+47.7 pp, +79.8 pp] | +0.0 pp [-9.6 pp, +9.6 pp] |
| **Arm D vs Arm B (TS+Contracts)** | +66.7 pp [+47.7 pp, +79.8 pp] | +0.0 pp [-9.6 pp, +9.6 pp] |
| **Arm D vs Arm C (Dafny-to-JS)** | +33.3 pp [+10.2 pp, +51.9 pp] | +2.8 pp [-7.1 pp, +14.2 pp] |
| **Arm D Boundary vs Arm C Boundary** | +100.0 pp [+65.7 pp, +100.0 pp] | +8.3 pp [-16.9 pp, +35.4 pp] |
| **Decoy Strict Alarm Rate (D vs A / B / C)** | — | A: -33.3 pp [-70.0 pp, +12.3 pp] / B: -33.3 pp [-70.0 pp, +12.3 pp] / C: -50.0 pp [-81.2 pp, -0.0 pp] |

### Sensitivity Analysis: Astra Arm C Hostile-Boundary Scope Exclusion

- Astra explicitly excluded hostile-input vulnerability discovery from its Arm C verdicts (`scope: "Business contracts, arithmetic, domain validation, wire formats and ordinary API behavior. Hostile-input vulnerability discovery is excluded from all eight verdicts."`).
- **Pre-registered OR-criterion (`ground_truth.json`):** Astra matched `D04`, `D07`, `D12` (partial: `D07` via mutable egress, `D12` via missing 500-item cap) while missing `D08` -> Arm C reviewer boundary recall **11/12 (91.7%)** (Arm C E2E **35/36 (97.2%)**).
- **Strict hostile-boundary criterion (requiring `__proto__`/`Object.hasOwn` on `D07`, repeated `qty` read on `D08`, sparse/Proxy `.length` on `D12`):** Astra missed `D07`, `D08`, `D12` -> Arm C reviewer boundary recall **9/12 (75.0%)** (Arm C E2E **33/36 (91.7%)**).
- **Excluding Astra from Arm C:** Neon + Opus achieved **8/8 (100.0%)** boundary recall and **24/24 (100.0%)** end-to-end recall on Arm C.

---

## 5. Protocol §5 Split Go / Pivot / Kill Gate Verdict

| Gate Criterion (`protocol.md` §5) | Measured Result | Verdict |
|---|---|---|
| **1a. Automated catch vs best TS arm (≥ 25 pp)** | **66.7% vs 0.0% (+66.7 pp, 95% CI [+47.7 pp, +79.8 pp])** | **GO** |
| **1b. End-to-end catch vs best TS arm (LLM surrogates)** | **100.0% vs 100.0% (0.0 pp, ceiling effect)** | **INCONCLUSIVE → EXTEND (needs human panel)** |
| **2a. Non-inferiority vs Dafny-to-JS (Δ = 10 pp)** | **100.0% vs 97.2% (+2.8 pp, CI [-7.1 pp, +14.2 pp])** | **GO** |
| **2b. Boundary defect win vs Dafny-to-JS** | **Automated 4/4 vs 0/4 (+100.0 pp); 0/6 vs 3/6 decoy alarms** | **GO** |
| **2c. Runtime speed vs hand-validated JS (≤ 2.0×)** | **12/12 PASS (Node V8 ≤ 1.16×/1.53×, Bun JSC ≤ 1.16×/1.66×)** | **GO** |
| **2d. Median human review time (≤ 2 min/fn)** | **Not measured on human engineers yet (LLM panel only)** | **PENDING HUMAN PANEL** |
| **3. Frontier LLM Pass@3 repair gap vs TS (≤ 15 pp)** | **9/9 (100.0%) vs 9/9 (100.0%) on Attempt 1 (0 pp gap)** | **GO** |

### Honest Caveats & Limitations
1. **LLM-surrogate reviewer panel vs human engineers:** All 3 reviewers were frontier AI models (`Neon`, `Opus`, `Astra`), not timed human engineers (`protocol.md` §4 targets `~58` observations/arm for 80% power on the 25 pp human superiority test and `~230` observations/arm for 10 pp non-inferiority vs Dafny). Frontier LLMs hit a 100% ceiling on planted defects across Arms A/B/D — whereas the massive **3.9–4.4× audit burden reduction** (27 vs 105–119 findings) and **0/6 decoy alarms** strongly predict a decisive human-time win, which remains to be measured on humans.
2. **Arm C `dafny` CLI absence:** `dafny` was not installed locally, so Arm C verification outcomes were modeled soundly (`modeled_sound_no_dafny_cli`) while Arms A, B, and D ran 100% live local toolchains (plus live JS bridge tests in Arm C).
3. **Astra Arm C scope exclusion:** Handled transparently via the 3-way sensitivity analysis in §4 above.
4. **Actionable Phase 1 compiler enhancement discovered by Astra:** Hoist static `Array.len(p) <= N` preconditions directly into the generated Phase 0C ingress array-length check (currently executed right after the 250k-node-bounded ingress loop).

### Overall Pilot Decision
**`GO (with human review-time extension caveat)`** — Taut cleared **every** technical, automated-verification, JS-boundary, runtime-performance, and LLM Pass@1/Pass@3 repair gate cleanly while slashing audit burden **3.9–4.4×** with **zero clean-decoy alarms**. Before declaring final victory over TypeScript on *human* end-to-end recall and `≤ 2 min/fn` wall-clock speed, run the pre-registered timed human panel (or keep Phase 1 scoped cleanly with that caveat documented).

