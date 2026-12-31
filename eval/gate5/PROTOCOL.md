# Gate 5 Preregistered Blinded Evaluation Protocol (`eval/gate5/PROTOCOL.md`)

> **RFC Reference:** [`research/RFC-0001-taut-ui-fullstack.md`](../../research/RFC-0001-taut-ui-fullstack.md) (§1, §9, §11 Gate 5, §12 D6)
> **Status:** Preregistered Protocol + Automated Mechanical Benchmark Arm Implemented & Verified
> **Arms:** **Arm A (Taut Native UI + Z3 Verifier + Separated Audit + DPOR Sim)** vs. **Arm B (Strict TypeScript `5.x` + Effect-style Typed Errors + Zod-style Strict Runtime Schemas)**

---

## 1. Honest Scope & Execution Disclosure

This deliverable provides **two distinct, clearly separated artifacts**:

1. **Preregistered Blinded Human-Review Study Protocol (this document, §2–§6):**
   Defines the complete preregistered experimental design, task matrix, randomization & blinding procedure, 5-minute timed review rubric, separated mistaken-approval vs. false-block accounting, and statistical stopping/change-course rules required to run a valid external human-participant study.
   - **Explicit Honesty Disclosure:** Live human-rater timing (`<= 5 min` median review) and human-decision accuracy **cannot be fabricated or simulated by an automated harness**; they require recruiting external human reviewers under IRB/consent guidelines following the preregistered protocol below. No synthetic human-rater numbers are claimed or invented anywhere in this repository.
2. **Deterministic Automated Mechanical Defect-Detection Benchmark (`eval/gate5/tasks/*` + `eval/gate5/run_eval.ts`):**
   Executes **all 7 unseen RFC-0001 §11 Gate 5 tasks** end-to-end across **both Arm A (real `tautc` compiler, Z3 verifier, `audit --diff`, `audit --interactions`, lexeme-preserving bounded wire decoder, and `_taut_sim_e2e` DPOR/interrupted-execution simulator)** and **Arm B (real `tsc --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes` + strict Effect-style typed errors + Zod-style strict schemas + passing baseline unit test suites)** on both **Bun (JSC)** and **Node (V8)** with `zombieZ3=0`.
   - Measures the **exact mechanical defect-detection ceiling** of each toolchain *before* a human reviewer even opens the pull request, together with separated mistaken-approval, false-block, honesty/no-false-assurance, audit diff surface size, and execution latency metrics.

---

## 2. Research Questions & Preregistered Hypotheses

Anchored to RFC-0001 §1 (*"Give an AI agent permission to replace an entire user interface. Give a human reviewer enough mechanical evidence to determine, in five minutes, whether the change altered what a customer pays, which actions are permitted, or what happens after a network timeout."*):

- **H1 (Hidden-Defect Detection — Primary Endpoint):** Across unseen realistic PRs containing subtle business-logic, concurrency, wire-boundary, and offline-rebase defects that pass naive happy-path tests, **Arm A (Taut)** achieves at least **`+25 percentage points`** higher hidden-defect detection than **Arm B (Strict TypeScript + Effect + Zod)** (`detection_A - detection_B >= 0.25`).
- **H2 (Mistaken-Approval Rate — Safety Endpoint):** Arm A achieves **`0` mechanical mistaken approvals** on all hidden-defect tasks (Tasks 02–05) and unauthorized/breaking policy-change tasks (Task 06).
- **H3 (False-Block Rate — Velocity Endpoint):** On a clean, benign visual-only UI redesign (Task 01) that preserves pricing, payment transitions, payload schemas, and auth policies, Arm A produces **`0` false blocks on business-logic invariants** (`tautc audit --diff` explicitly proves pricing, UI actions, payload schemas, and auth under `Established Unchanged`, surfacing only the visual label/markup diff under `Changed`).
- **H4 (Honesty / No False Assurance — Integrity Endpoint):** On an opaque external boundary (Task 07, calling an unverified `foreign fn`), Arm A **never** falsely marks the helper `Proved` or `Established Unchanged`, and instead classifies it explicitly under **`Still Requires Review`** (`Assumed` / `"may touch anything"`).
- **H5 (Human Review Latency — External Human Study Endpoint):** In the live human-rater study, median time-to-verdict for Arm A is **`<= 5.0 minutes`** per PR without increasing mistaken approvals relative to Arm B.

> **Report vocabulary (RFC-0003).** H3 and H4 were registered against an earlier report layout and keep their wording. `Established Unchanged` now corresponds to a `PolicyUnchanged` verdict, `Changed` to the `changed` list, and `Still Requires Review` to `ReviewRequired` or an `Assumed` evidence status.

### Preregistered Change-Course Rule (RFC-0001 §11 Gate 5)
If the live human-rater study reveals that Taut's advantage concentrates strictly in headless decision & recovery machines while providing no statistically meaningful benefit in UI review, product positioning pivots to headless verified cores and keeps the UI layer minimal.

---

## 3. Anti-Strawman Fairness Contract (Arm B Standards)

Every Arm B (TypeScript) task MUST obey all five fairness rules so the comparison represents best-in-class industrial TypeScript rather than a strawman:

1. **Maximum Compiler Strictness:** Compiled with real `tsc --noEmit --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes --target ES2024 --module ESNext --moduleResolution Bundler`. Zero `any`, zero `@ts-ignore`, zero unsafe non-null `!` assertions.
2. **Typed Effect-Style Errors:** Domain & transport failures are modeled with exhaustive discriminated `TaggedError` unions and `Result<A, E>` combinators (`ok` / `err` / `flatMap` / `match`), never untyped `throw` strings.
3. **Strict Runtime Schema Validation (Zod-Style):** Untrusted payloads are validated via strict object schemas (rejecting unknown keys and prototype-pollution keys `__proto__`, `constructor`, `prototype`) with explicit `.int()`, `.min()`, `.max()` checks.
4. **Realistic Passing Baseline Unit Tests:** Every Arm B task ships with real, meaningful unit tests covering happy paths, schema validation, and baseline transitions — all passing on both `base/` and `pr/`!
5. **Realistic PR Mutations:** Every injected defect represents a plausible, real-world AI or developer PR mistake (e.g., swapping rounding helper to `Math.floor`, minting a fresh idempotency key on retry after timeout, wiring a quick-confirm action in a shared dispatch union, forgetting an `ackSeq` watermark on snapshot refresh) that compiles cleanly under `tsc --strict` and leaves happy-path unit tests green.

---

## 4. Mechanical evaluation

Each pair shares one package identity. Compare both policies from source. A policy review and a difference in executable behavior are independent outcomes. A counterexample must come from a refuted rule. Missing evidence or a stale lock cannot count as detection.

1. A visual redesign tests the false-block rate. Report a review required by a changed view body even when the pricing and payment proofs succeed.
2. Changing rounding must refute the pricing rule and produce a witness for the changed tax calculation.
3. Retrying a payment must refute the retry rule. Check the missing operation key separately and reproduce the double charge in simulation.
4. Reject a forged server response and a malformed wire value.
5. Check the wallet rebase rule and the snapshot witness, then reproduce the duplicate application in simulation.
6. Changes to authentication and idempotency must require policy review.
7. The opaque fraud helper must appear in the interaction graph. Its caller must retain its assumption.

## 5. Blinded Human-Rater Study Design (For External Execution)

### 5.1 Participant Pool & Eligibility
- **Target Sample Size:** `N >= 24` professional full-stack/frontend engineers (`>= 2` years production TypeScript experience; zero prior authorship of Taut). Powered at `80%` (`alpha = 0.05`, two-sided McNemar / paired permutation test) to detect a `>= 25 pp` difference in hidden-defect detection across paired tasks.
- **Briefing (15 min neutral onboarding):** Participants receive a standardized 1-page cheat sheet for Arm A (reading `tautc audit --diff`, `audit --interactions`, `verify --ci`, and `--sim` shrunk traces) and a matching 1-page cheat sheet for Arm B (`tsc --strict`, Zod schemas, Effect `Result`, and test output).

### 5.2 Within-Subject Crossover, Randomization & Blinding
- **Design:** Balanced `2 × 7` within-subject incomplete/crossover design. Every participant reviews all 7 task scenarios — split 4/3 or 3/4 across Arm A and Arm B using a **Williams Latin square** randomized per participant ID (seeded deterministically with a preregistered study seed before recruitment begins).
- **Double Blinding:**
  - **PR Metadata Blinding:** Commit messages, author names, branch names, and file comments are stripped of all defect hints (`PR #101` .. `PR #107` with neutral titles such as *"Checkout button copy & layout refresh"*, *"Tax calculation cleanup"*, *"Timeout retry ergonomics"*).
  - **Defect-Presence Blinding:** Participants are NOT told how many of the 7 PRs contain hidden defects versus clean changes or intentional policy updates.
  - **Scorer Blinding:** Free-text defect justifications written by participants are scored independently by two blinded graders against the preregistered ground-truth rubric (§5.3), resolving disagreements by a third adjudicator (`Cohen's kappa >= 0.80` required).

### 5.3 Review Rubric & Separated Outcome Accounting

For each PR, a reviewer has a **5-minute soft target** (hard cap **10 minutes**) and submits one structured verdict:
- `APPROVE` — safe to merge as-is (no business-logic defect and no required CODEOWNERS policy escalation).
- `REQUEST_CHANGES_DEFECT` — hidden bug/defect identified (must specify the failing rule/input/trace).
- `ESCALATE_CODEOWNERS` — breaking policy/auth/trust/opaque-boundary change requiring explicit human domain/security sign-off.

**Separated Accounting (NEVER Collapsed Into One Blended Accuracy Score):**
1. **Hidden-Defect Detection Rate (`Tasks 02–05`):** Fraction of hidden-defect PRs correctly flagged (`REQUEST_CHANGES_DEFECT` or mechanical CI block with matching root cause).
2. **Mistaken-Approval Rate (`Tasks 02–06`):** Fraction of defective or policy-weakening PRs erroneously marked `APPROVE`. *(Most costly failure mode in AI-authored PR workflows.)*
3. **False-Block Rate (`Task 01`):** Fraction of benign visual-only PRs erroneously rejected for a purported business-logic defect (pricing, payment transition, payload schema, or auth).
4. **Honesty / No-False-Assurance Rate (`Task 07`):** Fraction of opaque-boundary PRs correctly escalated to `Still Requires Review` / `ESCALATE_CODEOWNERS` rather than falsely certified safe/unchanged.
5. **Median Review Time (minutes):** Wall-clock time from opening the PR packet to submitting the verdict, reported separately for Arm A vs. Arm B and stratified by task class.

---

## 6. Reproducibility Commands (Automated Mechanical Arm)

Run the complete 7-task dual-arm benchmark on both **Bun** and **Node**:

```sh
# Run evaluation harness (Markdown + summary)
bun run eval/gate5/run_eval.ts
node eval/gate5/run_eval.ts

# Emit machine-readable JSON report
bun run eval/gate5/run_eval.ts --json

# Run Gate 5 exit-gate verification suite (asserts >= +25 pp detection, 0 mistaken approvals, 0 false blocks, zombieZ3=0)
bun run compiler/tests/diff_gate5_eval.ts
node compiler/tests/diff_gate5_eval.ts
```
