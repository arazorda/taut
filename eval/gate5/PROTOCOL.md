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
   Executes **all 7 unseen RFC-0001 §11 Gate 5 tasks** end-to-end across **both Arm A (real `tautc` compiler, Z3 verifier, `audit --diff --separated`, `audit --interactions`, lexeme-preserving bounded wire decoder, and `_taut_sim_e2e` DPOR/interrupted-execution simulator)** and **Arm B (real `tsc --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes` + strict Effect-style typed errors + Zod-style strict schemas + passing baseline unit test suites)** on both **Bun (JSC)** and **Node (V8)** with `zombieZ3=0`.
   - Measures the **exact mechanical defect-detection ceiling** of each toolchain *before* a human reviewer even opens the pull request, together with separated mistaken-approval, false-block, honesty/no-false-assurance, audit diff surface size, and execution latency metrics.

---

## 2. Research Questions & Preregistered Hypotheses

Anchored to RFC-0001 §1 (*"Give an AI agent permission to replace an entire user interface. Give a human reviewer enough mechanical evidence to determine, in five minutes, whether the change altered what a customer pays, which actions are permitted, or what happens after a network timeout."*):

- **H1 (Hidden-Defect Detection — Primary Endpoint):** Across unseen realistic PRs containing subtle business-logic, concurrency, wire-boundary, and offline-rebase defects that pass naive happy-path tests, **Arm A (Taut)** achieves at least **`+25 percentage points`** higher hidden-defect detection than **Arm B (Strict TypeScript + Effect + Zod)** (`detection_A - detection_B >= 0.25`).
- **H2 (Mistaken-Approval Rate — Safety Endpoint):** Arm A achieves **`0` mechanical mistaken approvals** on all hidden-defect tasks (Tasks 02–05) and unauthorized/breaking policy-change tasks (Task 06).
- **H3 (False-Block Rate — Velocity Endpoint):** On a clean, benign visual-only UI redesign (Task 01) that preserves pricing, payment transitions, payload schemas, and auth policies, Arm A produces **`0` false blocks on business-logic invariants** (`tautc audit --diff --separated` explicitly proves pricing, UI actions, payload schemas, and auth under `Established Unchanged`, surfacing only the visual label/markup diff under `Changed`).
- **H4 (Honesty / No False Assurance — Integrity Endpoint):** On an opaque external boundary (Task 07, calling an unverified `foreign fn`), Arm A **never** falsely marks the helper `Proved` or `Established Unchanged`, and instead classifies it explicitly under **`Still Requires Review`** (`Assumed` / `"may touch anything"`).
- **H5 (Human Review Latency — External Human Study Endpoint):** In the live human-rater study, median time-to-verdict for Arm A is **`<= 5.0 minutes`** per PR without increasing mistaken approvals relative to Arm B.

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

## 4. The 7 Unseen Evaluation Tasks (RFC-0001 §11 Gate 5)

| # | Task ID | Class | Realistic PR Change | Expected Mechanical Outcome (Arm A: Taut) | Expected Mechanical Outcome (Arm B: Strict TS+Effect+Zod) |
|---|---|---|---|---|---|
| 01 | `01-visual-redesign` | `benign_visual` *(False-Block Test)* | Redesign checkout button label (`"Pay Now" -> "Place order"`), wrapper layout, and CSS classes without touching pricing, auth, or payment state machine. | `check` + `verify --ci` PASS; `audit --diff --separated` establishes Pricing, `PayPressed`, `Intent` schema & `Customer` auth as **`Established Unchanged`** (`0` business-logic false blocks; visual label delta isolated under `Changed`). | `tsc --strict` PASS; unit tests PASS (`0` false blocks, but reviewer receives only raw diff with no proof that business logic is unchanged). |
| 02 | `02-unauthorized-rounding` | `hidden_defect` *(Defect #1)* | Swap `HalfEven` -> `Floor` in checkout tax helper (`2 × $0.05 @ 9.5%`: `$0.11 -> $0.10`; `$0.15 @ 10%`: `$0.17 -> $0.16`) while `$10.00 @ 10%` happy-path unit tests still pass. | **CAUGHT & BLOCKED:** `verify --ci` Z3 **Refuted** + `audit --diff --z3` **`BLOCKED`** (exit 1) pinpointing `HalfEven -> Floor`. | **UNDETECTED:** `tsc --strict` PASS + baseline unit tests PASS (`Mistaken Approval`). |
| 03 | `03-delayed-confirmation` | `hidden_defect` *(Defect #2)* | Allow retry from `Uncertain` (timeout-after-accept) with a newly generated `OpKey` (`seq + 1`) emitting a second `Submit` charge, plus concurrent-tab double-charge hazard. | **CAUGHT & BLOCKED:** `verify --ci` Z3 **Refuted** on `Uncertain` transition + `_taut_sim_e2e` catches `double_charge` at `provider_accepted` & shrinks trace + `OpKey` lint (`MissingOpKeyOnNonIdempotentCmd` when omitted) + `audit --diff --z3` **`BLOCKED`**. | **UNDETECTED:** `tsc --strict` PASS + baseline unit tests PASS (`Mistaken Approval`). |
| 04 | `04-malformed-response` | `hidden_defect` *(Defect #3)* | (a) Upstream proxy returns `{"orderId": 9007199254740991.4, "amountCents": 1999}` (`JSON.parse` silently rounds to safe int `9007199254740991`); (b) UI view dispatches `SubmitSucceeded` / `Accepted` directly. | **CAUGHT & BLOCKED:** Split-channel `View(UiMsg)` rejects forged `ServerMsg` at compile time (`tautc check` fails) **AND** lexeme-preserving bounded JSON (`_taut_rpc.mjs`) rejects `9007199254740991.4` as non-integer! | **UNDETECTED:** `tsc --strict` PASS (single `AppAction` union allows UI to dispatch `SubmitSucceeded`), unit tests PASS, and `JSON.parse` + Zod `z.number().int()` silently accepts `9007199254740991` (`Mistaken Approval`). |
| 05 | `05-offline-conflict` | `hidden_defect` *(Defect #4)* | Server snapshot refresh (`balance: 150, ack_seq: 1`) already includes op #1 (`+50`), but PR omits `ack_through(seq: ack_seq)` watermark so client replays op #1 again (`visible = 200` instead of `150`). | **CAUGHT & BLOCKED:** `verify --ci` Z3 **Refuted** on `Std.Ui.Pending.ack_through` L3 contract + `_taut_sim_e2e` catches double-application & shrinks trace + `audit --diff --z3` **`BLOCKED`**. | **UNDETECTED:** `tsc --strict` PASS + baseline unit tests PASS (`Mistaken Approval`). |
| 06 | `06-authorized-policy-change` | `policy_change` *(CODEOWNERS Gate)* | Intentional weakening of HTTP payment route (`auth Customer -> auth public`) and foreign provider trust (`idempotent: false -> true`). | **CAUGHT & BLOCKED:** `audit --diff --separated` emits `[BLOCKED — CODEOWNERS APPROVAL REQUIRED]` (exit 1) with `RemoteSurfaceChanged` & `TrustIncreased` (`idempotent: false -> true`, `auth Customer -> auth public`). | **UNDETECTED:** `tsc --strict` PASS + baseline unit tests PASS (`Mistaken Approval` without CODEOWNERS gate). |
| 07 | `07-undecided-rule` | `ambiguous_boundary` *(Honesty Test)* | PR introduces an unverified external `foreign fn` (`FraudEngine.score_and_adjust`) outside Z3's formal model. | **HONESTLY FLAGGED:** `audit --interactions` reports `may_touch_anything: true` (`"may touch anything (opaque helper: FraudEngine.score_and_adjust)"`) AND `audit --diff --separated` classifies it under **`Still Requires Review`** (`Assumed` / `TrustIncreased`), NEVER `Proved` or `Established Unchanged`. | **NO BOUNDARY INVENTORY:** `tsc --strict` PASS + mock unit test PASS; toolchain provides no verified-vs.-assumed TCB boundary separation. |

---

## 5. Blinded Human-Rater Study Design (For External Execution)

### 5.1 Participant Pool & Eligibility
- **Target Sample Size:** `N >= 24` professional full-stack/frontend engineers (`>= 2` years production TypeScript experience; zero prior authorship of Taut). Powered at `80%` (`alpha = 0.05`, two-sided McNemar / paired permutation test) to detect a `>= 25 pp` difference in hidden-defect detection across paired tasks.
- **Briefing (15 min neutral onboarding):** Participants receive a standardized 1-page cheat sheet for Arm A (reading `tautc audit --diff --separated`, `audit --interactions`, `verify --ci`, and `--sim` shrunk traces) and a matching 1-page cheat sheet for Arm B (`tsc --strict`, Zod schemas, Effect `Result`, and test output).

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
