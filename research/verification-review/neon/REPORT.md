# Foundational Design Review of Taut's Verification Model

**Date:** December 2026
**Scope:** Independent first-principles language-design review of Taut's verification architecture (`SPEC.md` v3.3, native Blood compiler `tautc`, `std/`, `packages/`, `examples/`, and `eval/`), supported by primary corpus forensics, prior-art synthesis, four competing architectures, an executable Z3/PBT prototype, and a seven-part experimental evaluation on Bun (JSC) and Node (V8).
**Companion Specification:** [`PROPOSED_SPEC.md`](PROPOSED_SPEC.md)
**Reproducible Scripts & Data:** [`scripts/audit_corpus.py`](scripts/audit_corpus.py), [`prototype/`](prototype/smt_engine.ts), [`experiments/`](experiments/run_experiments.ts), [`data/`](data/corpus_audit.json)

---

## Executive Summary

Taut's stated goal ([`VISION.md`](../../../VISION.md)) is to make **important decisions easy for a human to find and hard for an AI agent to break**, expressing each rule once and eliminating redundant code and tests. Primary evidence across the entire Taut repository shows that **Taut's type, domain, effect, realm, view, split-channel machine, and hostile-JS boundary systems succeed remarkably well at this goal—while its explicit verification architecture (`level L0–L3`, `@complete`, opaque modular `ensures`, and contract-only `audit --diff`) actively undermines it.**

### Core Empirical Findings (Measured Directly on the Codebase)

1. **The 4-tier assurance ladder (`L0–L3`) collapsed into a binary `L1`/`L3` split:** Across all **152** `.tt` modules in `std/`, `packages/`, `examples/`, and `eval/`, there are **0 `L0`**, **72 `L1`**, **0 `L2`**, and **80 `L3`** modules ([`corpus_audit.json`](data/corpus_audit.json)). In the compiler itself (`compiler/pkg/*`), `L0` and `L1` have **zero behavioral difference**, while `L2` runs the same Z3 VC generator as `L3` yet is penalized by `audit --diff` (`LevelNotL3`) and mislabeled `"L2 Tested"` in `interaction.blood:1370`.
2. **Body-duplicating contracts dominate L3 code:** Across **744** L3 functions, developers and agents wrote **4,990 lines of `ensures`** alongside **5,760 lines of bodies** (**86.6%** duplication ratio; **94.8%** including `requires`). In **498 of 608 (81.9%)** L3 functions with `ensures`, the `ensures` block is at least as long as the body. This includes **6 functions whose body is literal `false`** with formal `@complete` Z3 proofs that they return `false`, **11 identity functions** (`= id`, `= s`, `= has_async`), and **90 one-line constant/struct constructors**.
3. **Anti-gaming defenses are bypassed or counterproductive:** `check_spec_mirrors_body` ([`vir.blood:2255`](../../../compiler/pkg/taut_verify/src/vir.blood#L2255)) checks only `ensures outcome == <rhs>`, missing **587 of 608 (96.5%)** contracts written as `ensures match outcome { Ok(...) => ..., Fail(_) => ... }`—returning `SpecMirrorsBody: 0` across `UiKit.Popover`, `Otel.Policy`, `Otel.Client`, `Checkout.Pricing`, `Checkout.Payment`, and `Money.Allocate`. Meanwhile, `tautc mutate-spec` rewards body-mirroring contracts with a 100% kill rate.
4. **Disconnected verified models create false assurance and live runtime bugs:** Across all **15** package JS runtimes (`11,038` LOC in `packages/*/runtime/*.mjs`), **0 of 15** import any compiled `.tt` policy module; **11 of 15** are completely disconnected from their sibling L3 `.tt` modules. In live repository code, we demonstrated **four concrete runtime/integration failures** behind `allProved: true` L3 modules:
   - `Otel.Policy.is_client_attr_allowed("taut.custom")` is L3-proved `true`, while `otel_client.mjs` and `otel_relay.mjs` strip it via `/^taut\.|op_key|install_id/`.
   - `Otel.Client.ClientConfig` is L3-proved `1 <= max_batch_size <= 64`, while `otel_client.mjs` accepts `maxBatchSize: 0` and enters an unbounded `while (rg.size()) { rg.drain(0); }` loop.
   - `Checkout.Payment.on_server` is L3-proved to ignore mismatched `Intent`, while `Checkout.App.wire_to_server_msg` discards server wire identity fields and stamps `fallback_intent`.
   - `Checkout.Pricing.total` has `requires Array.len(items) <= 5`, yet `Checkout.Server` (`L1`) emits a direct `_fn$Checkout_DPricing$total$raw(...)` call (compiled `_internal/Checkout.Server.mjs:707`) with **zero runtime `requires` check**, silently accepting 6 items (a live compiler soundness violation of `SPEC.md` §5.4).
5. **Shadow ghost state hides severe algorithmic bugs behind `allProved: true`:** Mutating `Money.Allocate.split_even_loop` to push **`-999`** into `acc.items` passes `tautc verify --ci --no-cache` (`allProved: true`, 72 VCs) and returns `[-999, -999, -999]` at runtime because `EvenSplitAcc.allocated_sum` is never connected to `Array.sum_by(self.items, ...)`.
6. **Correlated AI errors defeat self-authored L3 proofs:** On all **5** correlated defects where an agent introduces the same conceptual mistake into both body and `ensures` (including `VISION.md`'s per-line tax rounding bug), `tautc verify --ci` reports **`PROVED` (100% false green)**.

### Core Recommendation

**Delete `level L0–L3`, `@complete`, and `unspecified <field>` entirely.** Adopt **Design C (Level-Free, Single-Source Verification)** specified in [`PROPOSED_SPEC.md`](PROPOSED_SPEC.md):
- **Single-source types & domains** (`opaque type OrderId = Int in 1..=10_000_000` synthesizing `parse`, `raw`, `min`/`max`, `schema`—cutting rule repetition from `6×` to `1×`).
- **Automatic runtime-safety verification (AoRTE)** on pure code with **zero** handwritten `ensures` (honestly labeled `ProvedSafe` vs `RuntimeGuarded`, plus opt-in per-function `safe`).
- **Transparent pure definitions by default** (explicit `abstract` where hiding is wanted) + **first-class independent `law` and `machine` invariant declarations**, checked by a **Falsify-First (PBT) → Z3 Universal → Bounded Symbolic** hybrid pipeline.
- **Direct semantic equivalence diffing (`tautc diff <base>`)** proving `f_old(x) == f_new(x)` without body-cloning `ensures`.
- **First-class `example` intent anchors** (defeating correlated AI errors) + **static runtime-connectivity auditing** (ending unwired shadow policies).

Across our five representative cases, Design C reduces handwritten code by **54%–82%**, cuts requirement-change amplification from **3–19 edit sites down to 1–4**, improves implementation-mutation detection from **13/14 to 14/14**, catches **4/4 live integration failures** and **5/5 correlated AI defects**, eliminates `UnderdeterminedBodyChange` false blocks on benign refactors, and cuts cold verification latency on the checkout suite from **~6.4 s to ~0.15 s (~42× faster)**.

---

## 1. Establish What Correctness Is Costing Us

### 1.1 Corpus-Wide Forensics (Primary Evidence)

We audited every `.tt` file across `std/`, `packages/`, `examples/`, and `eval/` using [`scripts/audit_corpus.py`](scripts/audit_corpus.py) (raw output: [`data/corpus_audit.json`](data/corpus_audit.json)).

| Corpus Slice | Files | `L0` | `L1` | `L2` | `L3` | Code LOC |
|---|---:|---:|---:|---:|---:|---:|
| `std/` | 55 | 0 | 25 | 0 | 30 | 13,805 |
| `packages/` | 53 | 0 | 20 | 0 | 33 | 14,535 |
| `examples/` | 17 | 0 | 10 | 0 | 7 | 6,084 |
| `eval/` | 27 | 0 | 17 | 0 | 10 | 1,054 |
| **Total** | **152** | **0** | **72** | **0** | **80** | **35,478** |

Across the **744** non-view, non-foreign functions in the 80 `L3` modules:

| Metric | Measured Value | Significance |
|---|---:|---|
| L3 functions with `ensures` | `608 / 744` (`81.7%`) | Nearly every function in an L3 module carries explicit postconditions |
| L3 functions with `@complete` | `389 / 744` (`52.3%`) | Over half demand full-outcome determinacy |
| L3 functions with `@transparent` | `21 / 744` (`2.8%`) | Transparency is rare; opacity is the norm |
| Total `ensures` LOC vs. body LOC | `4,990` vs. `5,760` (**`0.866×`**) | Nearly 1 line of postcondition for every 1 line of code (`0.948×` with `requires`) |
| Functions with `ensures` LOC `>=` body LOC | `498 / 608` (**`81.9%`**) | Specs routinely equal or exceed implementation length |
| `ensures` using `match outcome { ... }` vs `outcome == ...` | `587` (`96.5%`) vs. `33` (`5.4%`) | `check_spec_mirrors_body` ignores `96.5%` of all L3 contracts |
| `= false` constant functions with `@complete` Z3 proofs | **`6`** | Proves literal `false == false` (`Otel.Client` ×3, `Otel.Server`, `TautErrors.Policy`, `Local.Sync`) |
| Single-ident identity functions (`= id`) with Z3 proofs | **`11`** | `Checkout.Domain` ×4, `TautAi.Permit` ×6, `TautDts.Abi.wraps_in_promise` |
| 1-line constant/record constructors with Z3 proofs | **`90`** | Repeats every literal field inside `ensures` |
| Package JS runtimes (`packages/*/runtime/*.mjs`) importing compiled `.tt` policy | **`0 / 15`** (`11,038` JS LOC) | Zero runtime execution of verified `.tt` policy modules in Tier-2 JS runtimes |
| Package JS runtimes completely unbound (neither importing `.tt` nor bound via `foreign npm`) | **`11 / 15`** | Purely parallel unverified JS implementations beside L3 `.tt` models |

### 1.2 Deep Investigation of Five Representative Cases (+ Positive Control)

We traced five concrete cases spanning Taut's problem space—plus `Std.RateLimiter` as a positive control—from human intent through source code, Z3 VCs, emitted JavaScript, and runtime behavior.

#### Case 1: Trivial UI Component — `UiKit.Popover`
**Source:** [`packages/taut-ui-kit/src/UiKit/Popover.tt`](../../../packages/taut-ui-kit/src/UiKit/Popover.tt) (`147` total LOC, `130` code LOC, `level L3`, `4` `@complete` functions, `4` Z3 VCs, `0.90 s` package cold verify)
**Tests:** [`compiler/tests/diff_gate5_packages.ts`](../../../compiler/tests/diff_gate5_packages.ts) (`1,137` LOC shared across 3 packages, including Chromium CDP DOM tests)

- **Required behavior:** Hold a 2-variant state (`Hidden | Shown { anchor_id, placement }`), reject empty `anchor_id` on `Show`/`Toggle`, hide on `Hide` or `Toggle`-while-`Shown`, and render a native HTML `popover="auto"` button + surface.
- **Realistic mistakes:** (1) Accepting an empty `anchor_id` string, producing a broken `popovertarget`; (2) `Toggle` leaving a `Shown` popover open; (3) wiring the wrong DOM attribute (`popovertarget` mismatch or missing `aria-expanded`) in `anchored_popover`.
- **What the type system already guarantees:** Exhaustive handling of `PopoverPlacement`, `PopoverState`, and `PopoverMsg`; valid HTML5 content model and XSS-escaped text inside `anchored_popover`; zero unhandled failures or side effects.
- **What the verifier actually establishes:** `4` Z3 `Ensures` VCs (`initial`, `is_shown`, `anchor_of`, `transition`) that prove each function equals a line-for-line copy of itself (`51` lines of `ensures` duplicating `31` lines of bodies). Because `UiKit.Popover` has zero arithmetic, division, or array indexing, Phase 4 `--verified --opt` emits `erased-proved=[UiKit.Popover.initial, UiKit.Popover.anchor_of, UiKit.Popover.transition]`—erasing **zero** runtime checks.
- **What remains dependent on tests/runtime/TCB:** Every actual browser popover failure mode (DOM `popover="auto"` light-dismiss syncing with `PopoverState`, CSS anchoring, `aria-expanded` string matching browser top-layer state) lives in `anchored_popover` (`view`, unverified by Z3) and Chromium CDP tests.
- **Independent vs. body-mirroring contracts:** **0 / 4** contracts express an independent requirement. All 4 (`100%`) reproduce the implementation verbatim, yet `tautc verify --json` reports `SpecMirrorsBody: false` on all 4 due to `match outcome`.
- **Tests genuinely made redundant:** **None.** The only non-trivial invariant (`Shown.anchor_id` non-empty) belongs on the type (`NonEmptyText`)—which eliminates the bug by construction with 0 ms Z3.
- **Maintenance & change amplification:** Adding one field (e.g. `auto_dismiss: Bool`) to `Shown` or one transition arm requires updating both the body AND the verbatim `ensures` mirror (`2×` edit amplification; `4` copies of `!Text.is_empty(anchor_id)` already exist in 147 lines).

#### Case 2: Nontrivial Bounded Algorithm — `Money.Allocate`
**Source:** [`packages/taut-money/src/Money/Allocate.tt`](../../../packages/taut-money/src/Money/Allocate.tt) (`1,285` total LOC, `1,187` code LOC, `level L3`, `23` functions incl. `6` `proof fn`s, `497` Z3 VCs, `3.94 s` cold verify)
**Tests:** [`compiler/tests/diff_rfc2_money_regex.ts`](../../../compiler/tests/diff_rfc2_money_regex.ts) (`1,022` LOC, `100` `check()` assertions)

- **Required behavior:** Split monetary minor units evenly (`split_even`) or by weights (`split_bps_2/3`, `split_percent_2`, `allocate_weighted` Hamilton largest-remainder) with exact penny conservation (`sum(out) == total`), non-negativity, `max - min <= 1` fairness, deterministic ascending-index tie-breaking, and no 53-bit overflow.
- **Realistic mistakes:** (1) Off-by-one remainder distribution (`i <= rem` vs `i < rem`); (2) losing leftover pennies; (3) negative shares or 53-bit overflow in `total * weight`; (4) wrong tie-break order; (5) writing a proof shortcut that decouples the verified ghost variable from the returned array.
- **What the type system already guarantees:** Nominal domain separation (`Cents` vs `SignedCents` vs `MinorUnits` vs `Bps` vs `Rate`) and checked 53-bit arithmetic traps at runtime.
- **What the verifier actually establishes (and FAILS to establish!):**
  - *Genuine value:* `allocate_weighted` proves exact length, non-negativity, and `Array.sum_by(out, x => x) == total` (at the staggering cost of **~450 lines of 6 hand-written `Array.fold` induction `proof fn` lemmas**, `106` VCs, and `O(n²)` hand-rolled insertion sort solely to avoid `tcb:array-perm`!).
  - *Catastrophic specification gap in `split_even`:* `EvenSplitAcc` maintains a shadow integer `allocated_sum` alongside `items: Array(Int)`, with a 15-conjunct struct invariant that **never relates `allocated_sum` to the elements of `self.items`**. `split_even`'s postcondition is literally just `Array.len(out) <= 10_000`. **Empirical proof (Experiment M03):** Mutating `split_even_loop` line 55 from `Array.push(acc.items, value: share)` to `Array.push(acc.items, value: -999)` still passes `tautc verify --ci --no-cache` with **`allProved: true`** (72 VCs) and returns `{ ok: true, value: [-999, -999, -999] }` at runtime—contradicting the module's own header claim that `split_even` is "bare Z3-Proved at L3: exact penny conservation `sum(parts) == total`, non-negativity, `max - min <= 1` fairness."
  - *Proof pollution into emitted runtime JS:* Inspecting `_internal/Money.Allocate.mjs` reveals two direct runtime penalties caused by L3 proof engineering:
    1. `split_bps_2`, `split_bps_3`, and `split_percent_2` contain dead proof-scaffolding loops (`let _chk = Array.fold(out, ...); if _chk == total { out } else { out }`) that **actually execute a redundant `for` loop at runtime in emitted JS** (lines 264–338).
    2. All 6 `proof fn` lemmas (`lemma_sum_push`, etc.) are **emitted verbatim as dead JS functions** in `_internal/Money.Allocate.mjs` (lines 340–397) and imported by `Money.Allocate.mjs`, despite the source comment claiming *"Erased at runtime."*
- **Independent vs. body-mirroring contracts:** `allocate_weighted`'s conservation postcondition is genuinely independent; `split_bps_2`, `split_bps_3`, `split_percent_2`, `discount_capped`, `discount_rate_capped`, and `split_even_share` all mirror their bodies verbatim (`~200` LOC of duplicated math).
- **Tests genuinely made redundant:** Overflow edge-case tests on `allocate_weighted` and `tax_half_even` are redundant once bare-Proved. Yet `diff_rfc2_money_regex.ts` STILL executes `71` pure functional `check()` calls—and critically **needed** concrete tests to catch the exact `split_even` `-999` bug Z3 missed!
- **Maintenance & change amplification:** Changing weight bounds or tie-breaking in `allocate_weighted` requires updating invariants across 6 `proof fn`s + 2 folds (~8–12 sites).

#### Case 3: Critical Business Rule — `Checkout.Domain` + `Checkout.Pricing`
**Source:** [`examples/checkout/src/Checkout/Domain.tt`](../../../examples/checkout/src/Checkout/Domain.tt) (`286` LOC) + [`Checkout/Pricing.tt`](../../../examples/checkout/src/Checkout/Pricing.tt) (`74` LOC) = `360` total LOC (`317` code LOC), `level L3`, `18` functions, `102` Z3 VCs
**Runtime callers & tests:** [`Checkout/Server.tt`](../../../examples/checkout/src/Checkout/Server.tt) (`605` LOC, `L1`), [`examples/checkout/test/Checkout.test.ts`](../../../examples/checkout/test/Checkout.test.ts) (`1,235` LOC)

- **Required behavior:** Compute authoritative invoice totals in exact `Decimal53(2)` (`Usd`), applying `HalfEven` tax **once on the subtotal** (not per line), validating `OrderId`, `OrderVersion`, `Receipt`, `DeclineReason`, and `LineItem` bounds across client, wire, and SQLite server.
- **Realistic mistakes:** (1) Rounding tax per line item instead of on subtotal (`2 × $0.05 @ 10%` → `$0.10` vs `$0.11`, `VISION.md`'s flagship bug); (2) changing `HalfEven` to `Floor` (Gate 5 Task 02); (3) passing >5 items from SQLite into `Pricing.total`; (4) mismatching `OrderId` bounds across constructors and validators.
- **What the type system already guarantees:** Nominal domain separation (`Usd` vs `TaxRate` vs `Qty`); exact fixed-scale decimal arithmetic (no IEEE-754 float drift); hostile-JS boundary decoding on `export fn` facades; server-only unforgeable `AuthorizedOrder` opaque permit.
- **What the verifier actually establishes:** `Pricing.subtotal` (`12` VCs), `total` (`21` VCs), and `total_halfeven` (`4` VCs) prove zero overflow and `Usd` range containment for `Array.len(items) <= 5`—and prove that each function matches its own `ensures` mirror. `Domain.tt` spends `65` VCs proving 4 identity unwrappers (`order_id_int = id`), 4 smart constructors (`make_order_id`), 1 record constructor (`make_intent`), and 1 constant struct (`fallback_defect_intent`).
- **Critical runtime integration gap discovered (Experiment I04):** `Checkout.Pricing.total` relies on `requires Array.len(items) <= 5`. Yet `Checkout.Server` (`level L1`) calls `Checkout.Pricing.total` inside `authoritative_total`—and **`tautc` emits `_M$Checkout_DPricing._fn$Checkout_DPricing$total$raw(inner.items, inner.tax_rate, 0)` with ZERO runtime `requires` check!** Running `CheckoutServer.seed_order` with **6 items** silently returned `{ ok: true, value: "6.60" }`, violating `SPEC.md` §5.4 (`L0/L1 -> L2/L3` must check `requires`). Even worse, `Pricing.subtotal` *does* get Phase 4 check erasure (`erased-proved=[Checkout.Pricing.subtotal]`), so an unvalidated `L1` caller can enter check-erased `L3` code with its precondition violated!
- **Independent vs. body-mirroring contracts:** `Pricing.total` and `total_halfeven` mirror their bodies; `Domain.tt` mirrors all 11 executable functions (4 flagged by `SpecMirrorsBody`, 7 missed because of `match outcome`).
- **Tests genuinely made redundant:** Range-overflow tests for `<= 5` items. **NOT redundant:** the accountant's `2 × $0.05 @ 10% == $0.11` example (`Checkout.test.ts:271`), because Experiment C01b proved that a correlated AI mistake putting per-line tax in both body and `ensures` passes `tautc verify --ci` with `allProved: true`!
- **Change amplification:** Raising `OrderId`'s upper bound from `10_000_000` to `100_000_000` requires editing **6 occurrences** across `Checkout.Domain.tt` (`invariant`, `ensures #1`, `ensures #2 Ok`, `ensures #2 Fail`, body, `order_id_int ensures`).

#### Case 4: State Machine with Meaningful Failure Modes — `Checkout.Payment`
**Source:** [`examples/checkout/src/Checkout/Payment.tt`](../../../examples/checkout/src/Checkout/Payment.tt) (`327` LOC, `301` code LOC, `level L3`, `8` functions, **`337` Z3 VCs**, `~6.4 s` checkout cold verify)
**Runtime wiring:** [`Checkout/App.tt`](../../../examples/checkout/src/Checkout/App.tt) (`201` LOC, `L1`), [`Checkout/View.tt`](../../../examples/checkout/src/Checkout/View.tt) (`173` LOC, `L1`)

- **Required behavior:** Guarantee (1) no `UiMsg` can forge `Paid`, (2) `Uncertain` can only trigger `LookUp` (never a second `Submit` charge), (3) stale/delayed `ServerMsg` with mismatched `Intent` is ignored, and (4) tab reload restores `Uncertain` safely.
- **Realistic mistakes:** (1) Wiring `PayPressed` or `CheckStatus` to emit `Submit` from `Uncertain`; (2) accepting a stale reply for an older `order_version`/`op_seq`; (3) overwriting wire reply identity in the HTTP adapter; (4) `OrderBooted` overwriting an active `Sending` state.
- **What the type system already guarantees:** Split-channel `View(UiMsg)` vs `ServerMsg` makes it **statically impossible** for `Checkout.View` to construct or dispatch `ServerMsg` (0 ms Z3); exhaustive ADT matching ensures no state or message is silently unhandled.
- **What the verifier actually establishes—and at what cost:**
  - `Payment.tt` writes **5 trivial `@complete` helper predicates** (`is_paid`, `is_sending`, `is_uncertain`, `state_intent`, `is_lookup_cmd` — 100 LOC) solely because `ensures` cannot pattern-match cleanly without helper calls, followed by **130 lines of body-mirroring `ensures`** across `init`, `on_ui`, and `on_server`.
  - That generates **337 Z3 VCs** (`221` in `on_ui` alone: `102` `IntOverflow` + `80` `OpaqueInvariant` + `34` `DomainBound` re-checking every field of `Intent` inside every branch of the 60-line `ensures`!), taking **~6.4 seconds** cold.
  - **AND STILL:** All three real functions (`init`, `on_ui`, `on_server`) report **`DeterminacyStatus.Underdetermined`**! As a result (verified in Experiment 1), a **100% semantically identical local-variable refactor** in `on_ui` is **BLOCKED** by `tautc audit --diff --z3` with `UnderdeterminedBodyChange`—and none of `init`/`on_ui`/`on_server` even receive Phase 4 check erasure!
- **Critical runtime integration gap discovered (Experiment I03):** `Checkout.App.wire_to_server_msg` ([`Checkout/App.tt:77`](../../../examples/checkout/src/Checkout/App.tt#L77)) ignores `wire.order_id`, `wire.order_version`, `wire.install_id`, `wire.op_seq`, and `wire.amount_text` from `PaymentWireReply`, stamping `intent: fallback_intent` onto `ServerMsg`. Thus a misrouted server reply for a different order or amount **bypasses `on_server`'s L3-proved `msg.intent != i` guard**. Separately, `Checkout.App.on_app_server` unconditionally overwrites state on `OrderBooted` and defaults unparseable `amount_text` to `0.00d`.
- **Change amplification:** Adding a single `Cancelled` state and `CancelPressed` message touches **19 sites** across `Payment.tt` (5 helper predicates × 2 + `init` + `on_ui` × 2 + `on_server` × 2).

#### Case 5: Verified Policy Related to External Runtime Behavior — `Otel.Policy` & `Otel.Client` vs. `otel_client.mjs` & `otel_relay.mjs`
**Source:** [`packages/taut-otel/src/Otel/Policy.tt`](../../../packages/taut-otel/src/Otel/Policy.tt) (`275` LOC) + [`Otel/Client.tt`](../../../packages/taut-otel/src/Otel/Client.tt) (`113` LOC) = `388` LOC (`level L3`, `17` `@complete` functions, `43` VCs) vs. [`packages/taut-otel/runtime/otel_client.mjs`](../../../packages/taut-otel/runtime/otel_client.mjs) (`195` LOC) & [`otel_relay.mjs`](../../../packages/taut-otel/runtime/otel_relay.mjs) (`82` LOC)
**Tests:** [`compiler/tests/diff_rfc2_taut_otel.ts`](../../../compiler/tests/diff_rfc2_taut_otel.ts) (`1,506` LOC, `145` `check()` assertions)

- **Required behavior:** Enforce fail-closed OTLP relay routing (`/v1/traces`, `/v1/logs`, `/api/otlp/status` only; disabled by default; reject `content-encoding`, >64 KiB bodies, >64 items/attrs, and daily budget), strip internal `taut.*`/secret attributes in browser telemetry, bound queue/batch/keepalive sizes (`<= 48 KiB`), and never attach `beforeunload` or export browser metrics.
- **What the verifier actually establishes:** `Otel.Client.tt` spends 3 `@complete` Z3 proofs verifying that `supports_browser_metrics() = false`, `uses_beforeunload_hook() = false`, and `uses_compression_in_pagehide() = false` return `false` (`Otel.Server.tt` adds a 4th: `shutdown_causes_defect() = false`). All remaining 13 functions in `Policy.tt` + `Client.tt` duplicate their bodies 1-for-1 in `ensures`. Moreover, because none are `pub export fn`, compiled `Otel.Client.mjs` and `Otel.Policy.mjs` export **zero** functions to JavaScript!
- **Real runtime failures behind `allProved: true` (Experiments I01 & I02):**
  1. **Attribute-filter divergence:** `Otel.Policy.is_client_attr_allowed("taut.custom")` and `("my_op_key_v2")` are L3-proved `true`; `otel_client.mjs:8` and `otel_relay.mjs:48` use `BAN = /^taut\.|op_key|install_id/` and drop both!
  2. **Live infinite-loop defect in `otel_client.mjs`:** `Otel.Client.ClientConfig` has an L3-proved invariant `1 <= max_batch_size <= 64 && 16 <= max_queue_size <= 4096`. Because `otel_client.mjs` never calls `Otel.Client`, `createClientExporter({ maxQueueSize: 999999, maxBatchSize: 0 })` succeeds silently, and `drain()` executes `while (rg.size()) { const batch = rg.drain(Math.min(64, o.maxBatchSize ?? 64)); ... }`—draining `0` items forever!
- **Tests genuinely made redundant:** **Zero.** `diff_rfc2_taut_otel.ts` has to write **1,506 lines** of integration tests directly against `otel_client.mjs`/`otel_relay.mjs`/`otel_server.mjs` because the L3 `.tt` proofs cover none of the executed code.
- **Change amplification:** Changing the 48 KiB keepalive cap (`49152`) requires editing **7 occurrences** across `Otel.Policy.tt`, `Otel.Client.tt`, and `otel_client.mjs`; adding a forbidden client attribute touches **5–6 sites across 4 files**.

#### Positive Control: Where Formal Verification Genuinely Shines — `Std.RateLimiter`
**Source:** [`std/Std/RateLimiter.tt`](../../../std/Std/RateLimiter.tt) (`278` LOC, `116` VCs, `~0.6 s`)

To guard against anti-verification bias, we also analyzed `Std.RateLimiter`. Here, SMT verification delivers **clear, irreplaceable value**:
- `ceil_div(num, den)` has a **concise, non-mirroring mathematical characterization** (`q * den >= num && (q == 0 || (q - 1) * den < num)`), fundamentally independent of `(num + den - 1) / den`.
- `try_acquire` proves **53-bit overflow freedom across 10,000 years** of monotonic timestamps (`dt * rate_per_period <= 2^53 - 1`), catching sparse corner-case overflows that uniform random testing misses (confirmed in Experiment M14).
- `evictable_matches_tat` and `readmit_after_retry` express **genuine relational cross-call laws**—though notably, because Taut v3.3 lacks a `law` keyword, they had to be encoded as runtime `pub fn ... -> Bool ensures Ok(ok) => ok == true` functions! Even here, `config`, `per_second`, `from_interval_ms`, `init`, and `is_evictable` carry redundant constructor/predicate `ensures`.

### 1.3 Separating the Four Dimensions of Correctness

Every end-to-end guarantee trace across our five cases breaks down into four distinct failure layers that Taut's current single-badge `L3 Proved` label dangerously conflates:

| Correctness Layer | Question Answered | Established By (Current Taut v3.3) | Example Failure Missed by Current `L3 Proved` |
|---|---|---|---|
| **1. Mathematical / Safety (AoRTE)** | Can this pure function trap (overflow, div/0, OOB, invariant break) or diverge? | Z3 safety VCs (when pure & preconditions hold) | `Checkout.Server` (`L1`) bypassing `Pricing.total`'s `requires Array.len <= 5` (I04) |
| **2. Implementation vs. Spec** | Does the body satisfy the written `ensures`? | Z3 `Ensures` VC | `Money.Allocate.split_even` returning `[-999, -999, -999]` because `EvenSplitAcc` omitted `sum(items)` (M03) |
| **3. Specification vs. Human Intent** | Does the formal contract express what the business/user actually wants? | **Unchecked by Z3!** Requires human review + independent `example`s | Correlated AI per-line tax in both body & `ensures` (C01b); exact 6-key list leaking `taut.session_token` (C03) |
| **4. Runtime Integration** | Does the deployed app/runtime actually invoke the verified logic with valid inputs & preserve its guarantees across wire/DOM/DB? | Unverified `L1` glue, hand-written `.mjs`, integration tests | `otel_client.mjs` ignoring `Otel.Policy` & looping on `maxBatchSize: 0` (I01, I02); `Checkout.App` stamping `fallback_intent` (I03) |

---

## 2. The Language-Design Diagnosis

The pathologies in Section 1 are **not** isolated agent prompting errors—they are the **inevitable equilibrium** of six structural decisions in Taut v3.3's language and compiler design.

### 2.1 The Determinacy–Duplication Theorem

**Proposition:** Let $f : X \to Y$ be a pure function with precondition $P(x)$ and postcondition $Q(x, y)$. Full-outcome determinacy—$\forall x.\; P(x) \implies \exists!\, y.\; Q(x, y)$—holds **if and only if** $Q(x, y)$ is logically equivalent to the graph $y = g(x)$ of a unique total function $g$ agreeing with $f$ on $P$.

- When $f$ computes an **invertible or algebraically characterized algorithm** (`ceil_div`, `sqrt`, `sort`, `gcd`), $Q(x, y)$ can be radically simpler than $f$'s imperative/loop implementation.
- When $f$ defines a **business policy, configuration default, UI transition, error mapping, route table, or projection** (`Popover.transition`, `Otel.Policy.classify_route`, `Checkout.Payment.on_ui`, `Checkout.Domain.make_order_id`), **$f$'s body is already its own simplest mathematical definition** (high Kolmogorov / definitional complexity relative to any non-circular characterization). Requiring $\exists!\, y.\, Q(x, y)$ **mathematically forces writing the function twice.**

### 2.2 The Compiler & Governance Incentive Loop Driving Oververification

Reading `compiler/pkg/*` directly reveals an interlocking trap that pushes every contributor and AI agent toward maximum L3 + `@complete` body duplication:

1. **`L0` is a dead keyword; `L2` is punished:** Zero lines in `taut_typecheck`, `taut_js`, `taut_c`, or `taut_verify` distinguish `L0` from `L1`. `L2` runs the exact same Z3 VC generator as `L3`, yet [`audit_diff.blood:864`](../../../compiler/pkg/taut_verify/src/audit_diff.blood#L864) hard-blocks any non-`L3` module (`LevelNotL3`), [`interaction.blood:1370`](../../../compiler/pkg/taut_audit/src/interaction.blood#L1370) mislabels `L2` as `"L2 Tested"` while stamping `L3` as `"L3 Proved"` purely from the AST header, and [`separated_diff.blood:1234`](../../../compiler/pkg/taut_audit/src/separated_diff.blood#L1234) reserves `"Established Unchanged"` for `L3`.
2. **Module-level granularity imposes a homogeneity tax:** Declaring `level L3` at the top of a module sweeps every helper, predicate, unwrapper, and constant inside that module into L3 expectations—and [`separated_diff.blood:1234`](../../../compiler/pkg/taut_audit/src/separated_diff.blood#L1234) flags any `pub fn` in an `L3` module lacking `ensures` as `"Still Requires Review: Partial contract"`.
3. **Opaque modularity forces helper cloning:** Callees are opaque by default, so callers cannot verify properties involving `is_paid`, `default_config`, or `order_id_int` unless those helpers duplicate their bodies in `ensures`. Opting into `@transparent` is actively penalized in [`audit_diff.blood:900`](../../../compiler/pkg/taut_verify/src/audit_diff.blood#L900) as `TrustIncreased`.
4. **Contract-only `audit --diff` forces `@complete`:** Because `audit_diff.blood:813` requires `determinacy == "Complete"` unconditionally for auto-approval—comparing `ensures_old` vs `ensures_new` instead of actual semantics—every function that wants safe refactoring auto-approval must duplicate its full behavior in `ensures`.
5. **`SpecMirrorsBody` is blind; `mutate-spec` rewards cloning:** `check_spec_mirrors_body` ([`vir.blood:2255`](../../../compiler/pkg/taut_verify/src/vir.blood#L2255)) only checks `ensures outcome == <rhs>`, missing `96.5%` of L3 specs written with `match outcome`. Meanwhile, `tautc mutate-spec` ([`mutate.blood`](../../../compiler/pkg/taut_verify/src/mutate.blood)) mutates bodies and computes kill rates against `ensures`: cloning the body gives **100% kill rate**, whereas an independent partial invariant (`sum(out) == total`) gets a lower score!
6. **Project metrics optimize Goodhart proxies:** Reports such as [`compiler/RFC0002_REPORT.md:129-157`](../../../compiler/RFC0002_REPORT.md#L129-L157) track total `L3` module counts and bare-Proved VC totals (`"39 L3 Modules, 424 Functions, 4,811 Bare-Proved Z3 VCs"`), directly rewarding agents for attaching `level L3` + `@complete` + `= false` proofs to packages whose actual runtime is an unconnected `.mjs` file.

### 2.3 Answering the Foundational Language-Design Questions

- **Should assurance levels (`L0–L3`) exist as programmer-facing concepts?** **No.** Levels are a coarse module badge that conflates four orthogonal axes: (a) effectfulness/purity, (b) runtime-safety proof status (AoRTE), (c) explicit functional properties (`law`s), and (d) trust boundaries (`foreign`/`assume`). Every one of those axes is already determined by concrete declarations in the code!
- **What granularity should verification use?** **Expression/type/property granularity, not module badges:** structural & boundary safety are universal (every expression); AoRTE is automatic per pure function (with opt-in `safe` when failure to prove should block compilation); functional properties are per-`law` or per-`machine` invariant; behavioral stability is checked per changed function in `tautc diff`.
- **What can the compiler guarantee automatically from existing program structure?** Nominal unit/domain safety, exhaustive matching, `fails`/`uses`/`realm` confinement, typed sink safety (`Sql`, `Url`, `ClassList`, `Html`), split-channel UI unforgeability (`View(UiMsg)` vs `ServerMsg`), HTML5 content-model & a11y rules, hostile-JS boundary codecs, **AND** automatic AoRTE (overflow, div/0, bounds, `Array.MAX_LEN`, domain narrowing, struct invariant preservation, callee `requires`) on pure code via octagon + Z3—with **zero** handwritten `ensures`.
- **When should the programmer write a specification?** Only in three cases: (1) declaring a **single-source domain or invariant** (`domain`, `opaque type`, `struct invariant`), (2) stating a **genuinely independent universal `law`** (conservation, fairness, monotonicity, state-machine prohibition, security guard implication, round-trip), or (3) writing a concrete **`example` intent anchor** that ties math to human domain expectations. Never to repeat what a pure function already says.
- **How can a business rule be declared once?** By synthesizing `T.parse`, `T.raw`, `T.min`/`T.max`, and `T.schema` directly from `pub opaque type T = Base in lo..=hi` / `invariant P(self)`, and by compiling pure `.tt` decision cores directly into the JS runtimes that execute them.
- **How should correlated AI errors be handled?** Formal verification *cannot* detect correlated impl+spec mistakes (as proved in Experiment 3). The language must therefore make **independent human-readable anchors** first-class (`example` blocks, compiler-extracted decision & interaction tables, and direct `tautc diff` counterexamples against the prior baseline) and never claim that a proof validates business intent.

---

## 3. Prior Art Synthesis

We surveyed primary papers, industrial experience reports, and empirical studies across nine verification paradigms, carefully separating **established published results** from **our observations in Taut** and **design proposals**.

| Paradigm & Primary Sources | Key Established Findings (Successes & Failure Modes) | Direct Lesson for Taut |
|---|---|---|
| **Graded Assurance — SPARK/Ada** (AdaCore / Thales; Stone / Bronze / Silver / Gold / Platinum; NATS iFACTS) | Industrial experience reports establish that **Bronze (data flow)** and **Silver (AoRTE — absence of runtime errors)** deliver the highest ROI across large codebases and enable safe check erasure. **Gold (targeted security/integrity properties)** is applied selectively. **Platinum (full functional correctness)** is *seldom applied* due to extreme spec/maintenance cost; SPARK guidance explicitly warns against over-verifying non-critical code. | Taut accidentally inverted SPARK: it skipped Silver (`0` `L2` modules!) and demanded Platinum (`@complete` `L3`) on popovers and configs. Make Silver (AoRTE) automatic and default; use Gold (`law`s) selectively; drop Platinum-everywhere. |
| **Refinement & Liquid Types** (Rondon, Kawaguchi, Jhala PLDI 2008; Vazou et al. Liquid Haskell; Gamboa, Reese, Fonseca, Aldrich PLDI *"Usability Barriers for Liquid Types"*) | Liquid types cut annotation burden via Hindley-Milner + predicate abstraction + SMT. However, Gamboa et al.'s empirical study of 19 developers identified **9 usability barriers**, including opaque solver errors, confusion between programming vs. verification layers, and unpredictability of automation vs. manual control. | Keep inference **predictable and local** (domain bounds, struct invariants, octagon + bounded unfolding), never opaque global predicate abstraction; surface concrete replayed counterexamples when a check fails. |
| **Deductive Verification & Annotation Burden** (Leino — Dafny / Spec#; Why3; seL4 Klein et al. SOSP 2009 / TOCS 2014; Project Everest / F* / EverCrypt; Verus Lattuada et al. OOPSLA 2023 / SOSP 2024; DARe redundant-annotation study) | Established proof-to-code ratios: **~20:1** for interactive theorem proving (seL4: ~200k Isabelle lines for 8.7k C), **~3:1–5:1** for F* / EverCrypt (107k F* for 41k C+asm), **~5:1** for Verus (31k proof for 6.1k impl across SOSP 2024 systems). The DARe study on Dafny showed up to **88%** of handwritten proof annotations become redundant/dead maintenance weight, and specification fragility breaks proof chains on minor edits. | Our corpus audit confirms the same economics inside Taut (`Money.Allocate`: `1,285` LOC; `Std.Durable`: `1,099` LOC). Deductive proof scripts (`proof fn`, loop invariants) only pay off for rare high-criticality kernels, never routine application modules. |
| **SMT Instability ("Butterfly Effect")** (Zhou, Bosamiya, Takashima, Li, Heule, Parno — *Mariposa*, FMCAD 2023) | Semantically irrelevant changes (alpha-renaming, assertion ordering, solver seed or Z3 minor upgrades) cause unpredictable verify/fail/timeout flips on heavy quantified or nonlinear SMT queries. | Keep VCs small, quantifier-free, and focused (`4` focused machine laws instead of `337` VCs from body-cloning `ensures`!). Pair Z3 with a fast deterministic falsifier when `QF_NIA` returns `Unknown`. |
| **Industrial Automated Reasoning at AWS** (Newcombe et al. CACM 2015 — TLA+; Backes et al. CAV 2018 — Zelkova; Cutler et al. OOPSLA/FSE 2024 — Cedar VGD + DRT) | Three landmark lessons: (1) **Zelkova** succeeds at billions of SMT queries/day because users write **policies once** and never write separate logical specifications; (2) **Cedar** combines formal modeling with **Differential Random Testing (DRT)** against the actual Rust production engine so model and runtime cannot drift; (3) **TLA+** accelerates design by catching deep protocol/state-machine bugs via **bounded model checking**, while acknowledging it does not replace implementation/integration testing. | **Single-source policies** (Zelkova), **bounded model checking / unrolling** for state machines & arrays (TLA+/Alloy), and **differential execution / direct wiring** between verified core and runtime (Cedar) directly cure Taut's disconnected-model pathology. |
| **Abstract Interpretation & Static Analysis** (Astrée — Cousot et al.; Meta Infer — Calcagno et al.) | Proved zero runtime errors in Airbus A380/A350 flight software (Astrée) and scaled to millions of mobile/backend LOC daily (Infer) with **zero handwritten functional postconditions**, by targeting high-leverage safety properties automatically. | Reinforces automatic AoRTE (octagon + Z3) on pure Taut code without programmer-supplied `ensures`. |
| **Proof by Construction, Types & Effects** (Alexis King *"Parse, don't validate"*; Elm; Rust typestate; Koka algebraic effects) | Making illegal states unrepresentable in data types (`NonEmptyText`, `Cart`, split `UiMsg`/`ServerMsg`, `AuthorizedOrder`) eliminates entire defect classes at 0 ms solver cost and zero maintenance duplication. | Taut's `domain`, `opaque`, `invariant`, `fails`, `uses`, `realm`, and split-channel `machine` are its highest-ROI features—and should synthesize `T.parse`/`T.raw`/`T.schema` automatically. |
| **Property-Based & Mutation Testing** (Claessen & Hughes — QuickCheck; Jia & Harman IEEE TSE 2011 — Mutation Testing) | PBT excels at catching algorithmic and boundary flaws across rich domains (including nonlinear math & strings) with tiny specs; mutation scores correlate strongly with real bug detection—**except** when applied to tautological body-mirroring contracts (our empirical observation in Taut's `mutate-spec`!). | Unify `law` syntax so PBT acts as Stage-1 fast falsifier (and Stage-3 fallback outside SMT), while never letting PBT substitute for universal proof on check erasure or sparse 53-bit overflow bounds. |
| **LLM Formal Verification & Correlated Errors** (DafnyBench; AutoVerus; Laurel; SpecSyn; *Correlated Errors in LLMs*, ICML) | LLMs routinely game verifiers via vacuous/weak specs or over-constrained preconditions, bloat proof-to-code ratios with brittle patches, and exhibit high **error correlation** across models and between self-generated specs and code—yielding false-positive "Verification Successful!" verdicts. | Directly matches our Experiment 3 (`5/5` correlated AI mistakes `PROVED` by Taut v3.3). Only independent human-auditable anchors (`example`s, decision tables, baseline semantic diffs) break correlated-error monoculture. |

---

## 4. Competing Language Designs

We developed four genuinely distinct architectures and authored concrete Taut source for the same five representative requirements across each ([`designs/design_b/`](designs/design_b/SUMMARY_AND_SAMPLES.tt), [`designs/design_c/`](designs/design_c/), [`designs/design_d/`](designs/design_d/SUMMARY_AND_SAMPLES.tt)).

### 4.1 Design Comparison Overview

| Dimension | Design A: Baseline (Current Taut v3.3) | Design B: Pruned Graded Assurance (`L1`/`L2`/`L3` Repair) | Design C: Level-Free Single-Source Verification *(Recommended)* | Design D: Constructive Types + PBT / Bounded Checking (No Deductive SMT) |
|---|---|---|---|---|
| **Assurance levels** | `L0`, `L1`, `L2`, `L3` on modules | Delete `L0`; `L1` (checked), `L2` (safe default), `L3` (verified) | **Eliminated entirely** | **Eliminated entirely** |
| **What programmer writes** | `level`, `@complete`, `requires`, full-outcome `ensures`, `proof fn`, `spec fn`, smart constructors | `level L2` on most pure mods (0 `ensures`), `level L3` + partial `ensures` on selected mods, `@transparent` helpers | Single-source `domain`/`opaque` (auto `parse`/`raw`/`schema`), plain pure `fn`s, optional `safe`, concise `law`s, `example` anchors | Single-source `domain`/`opaque`, plain `fn`s, `property` tests, `example` anchors, DPOR `simulate` |
| **What compiler derives** | Types, effects, views, facades, Z3 VCs on L2/L3 | Same + AoRTE on `L2` without `ensures` + fixed `SpecMirrorsBody` | Types/effects/views/facades + **synthesized `T.parse`/`T.raw`** + **automatic AoRTE** on pure code + **transparent unfolding** + **direct `f_old == f_new` semantic diff** + **connectivity audit** + **decision tables** | Types/effects/views/facades + synthesized `T.parse`/`T.raw` + automated boundary-corner PBT + DPOR + connectivity audit |
| **What gets proved universally** | AoRTE + `ensures` (when L2/L3) | AoRTE on L2; AoRTE + partial `ensures` on L3 | **Automatic AoRTE** on pure code (`ProvedSafe`); **universal Z3 `Proved`** on decidable `law`s & `tautc diff` refactors | Types, exhaustiveness, effects, realms, sinks, HTML5 content model, split-channel UI (**zero arithmetic/functional SMT proofs**) |
| **What stays runtime-checked** | Facades, L0/L1, `ProvedModulo` (bug: L1→L3 skips `requires`!) | Same (must fix L1→L3 `requires`) | Facades, `RuntimeGuarded` functions, unproved→proved `requires` (`f$checked`), effectful/wire invariants | **All** arithmetic overflow/bounds/domain/invariant checks stay emitted (no Phase 4 check erasure) |
| **Which tests remain** | Nearly all pure + all integration + intent examples | Intent examples + integration + unproved L2 properties | **Intent `example` anchors** + **runtime/integration/DPOR tests** (pure safety & proved-law unit tests safely retired!) | Property tests + intent `example`s + runtime/integration/DPOR tests |
| **Ordinary requirement change** | Edit `4–19` sites (body + `ensures` + helpers + disconnected JS); `audit --diff` blocks `Underdetermined` | Edit `3–8` sites; L2 modules diff cleanly, L3 modules still need contract updates | Edit **`1–4` sites** (1 line for domain/opaque bounds!); `tautc diff` prints concrete counterexample or `PROVED EQUIVALENT` | Edit **`1–4` sites**; fast PBT + `example`s run in `<200 ms`, no proof repair |
| **Modularity & separate compilation** | Opaque summaries in `.tmi` FP#7 | Same + `@transparent` opt-in | `.tmi` stores `fp_signature` + `fp_transparent_body`; explicit `abstract` seals library boundaries | Fastest compilation; zero `.tmi` proof cache or Z3 dependency |
| **Solver decidability & latency** | Z3 on all L2/L3 (`6.4 s` on Checkout alone; `337` VCs on `Payment`) | Faster on L2 (`~1–2 s`); still hits Z3 limits on complex L3 loops | **Falsify-First PBT → Z3 (`~0.15 s`, `42×` faster) → `BoundedProved(k)`**; explicit `QF_NIA` fallback | 100% immune to Z3 `Unknown` / butterfly effect; binary drops Z3 (~45 MiB) sidecar |
| **Phase 4 check erasure** | Yes (bare `Proved` L2/L3) | Yes (bare `Proved` L2/L3) | **Yes** (`ProvedSafe` pure functions; strictly sound `f$checked` boundary) | **No** (no universal AoRTE proof to authorize erasure) |
| **Backwards compatibility** | 100% | High (drop `L0`, relax `L3`) | Mechanical migration (`tautc migrate --vnext` strips `level`/`@complete`) | Breaking (deletes `requires`/`ensures`/`proof fn`/`verify`) |

### 4.2 Concrete Before-and-After Source Excerpts

**Example A — Single-Source `OrderId` + `Checkout.Pricing` (Design A `360` LOC → Design C `67` LOC, `-81%`):**
In Design A ([`Checkout/Domain.tt:19-155`](../../../examples/checkout/src/Checkout/Domain.tt#L19-L155)), declaring `OrderId in 1..=10_000_000` requires an `opaque type`, a `spec fn`, a `make_order_id` with two redundant `ensures`, and an `order_id_int` identity function with `@complete`—repeating `10_000_000` **6 times**. In Design C ([`designs/design_c/Checkout_Pricing.tt`](designs/design_c/Checkout_Pricing.tt)):

```taut
@derive(Schema)
pub opaque type OrderId = Int in 1..=10_000_000   -- Synthesizes parse, raw, min, max, schema!

@derive(Schema)
pub opaque type Cart = Array(LineItem)
  invariant Array.len(self) <= 50                 -- Enforced ONCE across Pricing, Server, and Wire!

pub export fn subtotal(cart: Cart) -> Usd =
  Usd.from_decimal(Array.sum_by(Cart.raw(cart), fn(l) => Decimal.mul_int(l.unit_price, l.qty)))

pub export fn total_halfeven(cart: Cart, tax_rate: TaxRate) -> Usd = {
  let sub = subtotal(cart: cart)
  let tax = Decimal.mul(sub, tax_rate, to: 2, round: HalfEven)
  Usd.from_decimal(sub + tax)
}

law total_never_less_than_subtotal(cart: Cart, tax_rate: TaxRate) =
  total_halfeven(cart: cart, tax_rate: tax_rate) >= subtotal(cart: cart)

example "tax rounds once on subtotal with HalfEven (2 x $0.05 @ 10% = $0.11)" {
  let cart = Cart.parse([
    LineItem { sku: Text.NonEmpty.lit("N1"), name: Text.NonEmpty.lit("A"), unit_price: 0.05d, qty: 1 },
    LineItem { sku: Text.NonEmpty.lit("N2"), name: Text.NonEmpty.lit("B"), unit_price: 0.05d, qty: 1 },
  ])?
  assert total_halfeven(cart: cart, tax_rate: 0.1000d) == 0.11d
}
```

**Example B — `Checkout.Payment` State Machine (Design A `327` LOC / `337` VCs / `Underdetermined` → Design C `99` LOC / `4` VCs / `Proved` in `<30 ms`):**
Instead of 5 `@complete` helper predicates + 130 lines of body-mirroring `ensures` ([`Checkout/Payment.tt`](../../../examples/checkout/src/Checkout/Payment.tt)), Design C attaches **4 independent machine laws** directly to `machine Payment` ([`designs/design_c/Checkout_Payment.tt`](designs/design_c/Checkout_Payment.tt)):

```taut
pub export machine Payment {
  state: State, flags: Flags, ui_msg: UiMsg, server_msg: ServerMsg, cmd: Cmd,
  init: init, on_ui: on_ui, on_server: on_server,

  law no_ui_forges_paid(s: State, m: UiMsg) =
    !(s is Paid) => !(on_ui(state: s, msg: m).0 is Paid)

  law uncertain_never_submits(i: Intent, m: UiMsg) =
    !Array.any(on_ui(state: Uncertain(i), msg: m).1, fn(c) => c is Submit)

  law stale_reply_ignored(s: State, m: ServerMsg) =
    m.intent != state_intent(s: s) => on_server(state: s, msg: m) == (s, [])

  law server_emits_no_cmds(s: State, m: ServerMsg) =
    Array.is_empty(on_server(state: s, msg: m).1)
}
```

*(Full concrete source for all five cases in Design C lives in [`designs/design_c/`](designs/design_c/); Design B and Design D samples live in [`designs/design_b/SUMMARY_AND_SAMPLES.tt`](designs/design_b/SUMMARY_AND_SAMPLES.tt) and [`designs/design_d/SUMMARY_AND_SAMPLES.tt`](designs/design_d/SUMMARY_AND_SAMPLES.tt).)*

### 4.3 Honest Failure Modes of Each Design

- **Where Design A fails:** Forces body-duplicating contracts (86.6% LOC overhead), collapses `L0–L3` to `L1`/`L3`, false-blocks benign refactors on `Underdetermined` state machines, accepts disconnected `= false` models and shadow-field bugs (`-999`), and amplifies edits `3–19×`.
- **Where Design B fails:** Keeps module-level `L2` vs `L3` friction (forcing artificial file splits between verified and non-verified helpers or tempting agents back to `L3`), leaves `opaque type` 6× rule repetition intact, lacks first-class relational `law`s and intent `example`s, and does not structurally prevent disconnected JS runtimes.
- **Where Design C fails:**
  1. Transparent unfolding can grow SMT terms on deeply nested pure call graphs unless bounded (`D=6`) and explicitly sealed with `abstract`.
  2. Direct Z3 equivalence (`f_old == f_new`) returns `Unknown` on nonlinear `div`/`mod` SAT queries (empirically observed in Experiment 1 on `Checkout.Pricing` `HalfEven` vs `Floor`!) and on recursive rewrites—requiring the Falsify-First PBT stage and fail-closed `Equivalence Unknown` handling.
  3. `BoundedProved(k)` for array/loop laws can miss defects that trigger only for `len > k` (mitigated by strict evidence labeling + PBT at larger sizes + opt-in inductive proofs when unbounded proof is truly warranted).
- **Where Design D fails:**
  1. **Cannot catch sparse arithmetic needles universally** (confirmed in Experiment M14: uniform PBT missed `Std.RateLimiter`'s 0.024% 53-bit overflow region in 2,000 trials, while Z3 refuted it in `41.8 ms`).
  2. **Cannot safely authorize Phase 4 runtime check erasure** (relinquishing `1.4×–4.5×` internal JS speedups and `3.4×–43.7×` C99 native speedups on hot numeric kernels).
  3. **Cannot prove behavioral equivalence universally** on a benign visual/code refactor (cannot give a reviewer an airtight `PROVED EQUIVALENT` certificate).

---

## 5. Experimental Evaluation

### 5.1 Experimental Setup & Evaluation Criteria

We built an isolated executable prototype in [`prototype/smt_engine.ts`](prototype/smt_engine.ts), [`prototype/connectivity_audit.ts`](prototype/connectivity_audit.ts), and [`prototype/cases_design_c.ts`](prototype/cases_design_c.ts), and executed a 7-part experimental suite ([`experiments/run_experiments.ts`](experiments/run_experiments.ts) and [`experiments/exp5_exp6_ablation_and_change.py`](experiments/exp5_exp6_ablation_and_change.py)) on **Bun 1.4.5 (JSC)** and **Node v26.15.1 (V8)** against an isolated build of real **`tautc 1.0.0`** and real **`Z3 5.5.0`** (`sat.random_seed=0`, `smt.random_seed=0`, `rlimit=2,000,000`).

**Strict Metric Discipline:** We NEVER use VC counts, proof LOC, or percentage of L3 modules as quality metrics. Every metric below measures real defect detection, false greens, false blocks, handwritten code/spec burden, rule repetition, change amplification, latency, and seed stability.

### 5.2 Experiment 1: Realistic Implementation Mutation Suite (14 Defects + 2 Benign Refactor Controls)

Measured directly from [`data/experiment_results_bun.json`](data/experiment_results_bun.json) (and cross-checked on Node V8):

| ID | Case | Seeded Realistic Defect | Design A (`tautc verify --ci`) | Design C (Auto AoRTE + Laws + Examples) | Design C (+ Direct `tautc diff`) | Design D (Types + Uniform PBT) |
|---|---|---|:---:|:---:|:---:|:---:|
| M01 | `UiKit.Popover` | `Show` accepts empty `anchor_id` | CAUGHT | **CAUGHT** *(type inv, 9 ms)* | **CAUGHT** | CAUGHT |
| M02 | `UiKit.Popover` | `Toggle` when `Shown` stays `Shown` | CAUGHT | **CAUGHT** *(2L law)* | **CAUGHT** | CAUGHT |
| **M03** | **`Money.Allocate`** | **`split_even_loop` pushes `-999` (shadow `allocated_sum` hides bug!)** | **MISSED (`allProved: true`!)** | **CAUGHT** *(Z3 ce: `total=14499119104, parts=3`)* | **CAUGHT** | CAUGHT |
| M04 | `Money.Allocate` | `split_even_loop` off-by-one (`count <= rem`) | CAUGHT | **CAUGHT** | **CAUGHT** | CAUGHT |
| M05 | `Money.Allocate` | `split_bps_2` drops leftover penny | CAUGHT | **CAUGHT** | **CAUGHT** | CAUGHT |
| M06 | `Money.Allocate` | `split_bps_2` swaps tie-break (conservation holds!) | CAUGHT | MISSED *(partial law)* | **CAUGHT** *(Z3 ce: `bps0=5000`)* | CAUGHT |
| M07 | `Checkout.Pricing` | Rounding drift `HalfEven -> Floor` | CAUGHT | **CAUGHT** *($0.15@10%: 16c vs 17c)* | **CAUGHT** *(hybrid diff)* | CAUGHT |
| M08 | `Checkout.Pricing` | Tax rounded per-line instead of subtotal | CAUGHT | **CAUGHT** *(2×$0.05@10%: 10c vs 11c)* | **CAUGHT** *(hybrid diff)* | CAUGHT |
| M09 | `Checkout.Payment` | `UiMsg.PayPressed` transitions to `Paid` | CAUGHT | **CAUGHT** *(6.7 ms)* | **CAUGHT** | CAUGHT |
| M10 | `Checkout.Payment` | `Uncertain + CheckStatus` emits `Submit` | CAUGHT | **CAUGHT** *(6.5 ms)* | **CAUGHT** | CAUGHT |
| M11 | `Checkout.Payment` | `on_server` accepts stale mismatched `Intent` | CAUGHT | **CAUGHT** *(6.7 ms)* | **CAUGHT** | CAUGHT |
| M12 | `Otel.Policy` | Ingest gate skips `content-encoding` check | CAUGHT | **CAUGHT** | **CAUGHT** | CAUGHT |
| M13 | `Otel.Policy` | Off-by-one rejects exact 64 KiB (`body >= max`) | CAUGHT | MISSED *(tighter->safe)* | **CAUGHT** *(Z3 ce: `body=max=1`)* | CAUGHT |
| **M14** | **`Std.RateLimiter`** | **Rare 53-bit overflow (`dt*rate > 2^53-1`, 0.024% corner)** | CAUGHT | **CAUGHT** *(Z3 ce: `dt=8.64e9, rate=1.043e6`, 41.8 ms)* | **CAUGHT** | **MISSED** *(2,000 uniform trials!)* |
| **Total** | **14 Defects** | | **13 / 14** | **12 / 14** | **14 / 14 (100%)** | **13 / 14** |

**Benign Refactor Controls (False-Block Test):**
- **Design A (`tautc audit --diff --z3` on local-variable refactor `let c = Cmd.Submit(i)` in `Checkout.Payment.on_ui`):** **FALSE-BLOCKED** (`exit 1`, `UnderdeterminedBodyChange`)—despite 130 lines of body-cloning `ensures` and 221 VCs!
- **Design C (Direct Z3 Semantic Equivalence Diff on order-of-summation refactor in `Checkout.Pricing.total`):** **`PROVED EQUIVALENT` (`UNSAT`) in `5.73 ms`** with **zero** `ensures`!

### 5.3 Experiment 2: Specification Mutation & Anti-Gaming

- Weakening `UiKit.Popover.transition`'s `ensures` to `Ok(_) => true` (dropping `@complete`) is **silently accepted** (`allProved: true`) by Design A `tautc verify --ci`.
- Running real `tautc mutate-spec` on live body-mirroring modules confirms the perverse incentive:
  - `UiKit.Popover.tt` (100% body-cloned): **`100%` kill rate** (`2/2` valid mutants killed; `10` type-rejected).
  - `Otel.Policy.tt` (100% body-cloned): **`88%` kill rate** (`23/26` killed).
  - `Otel.Client.tt` (3 `= false` fns + trivial wrappers): **`0/0` mutants generated** (`0%`), exposing blind spots in mutant coverage on constant-returning functions.
- Meanwhile, `vir.blood:2255` (`check_spec_mirrors_body`) reported **`0`** mirrors on `Popover`, `Otel.Policy`, `Otel.Client`, `Checkout.Pricing`, `Checkout.Payment`, and `Money.Allocate` because all use `match outcome`.

### 5.4 Experiment 3: Correlated AI Implementation + Specification Defects

In all five scenarios below, the implementation AND the specification make the **same conceptual mistake** (disagreeing with the independent business requirement):

| ID | Case | Correlated Mistake (in BOTH Impl and Spec) | Design A (`tautc verify --ci`) | Design C Catch Mechanism |
|---|---|---|---|---|
| C01a | `Checkout.Pricing` | `Floor` rounding in both body and `ensures` | **`PROVED` (FALSE GREEN!)** | **CAUGHT** by `example` (`$0.15@10%: 16c vs 17c`) + `tautc diff` (`BEHAVIOR_CHANGED`) |
| C01b | `Checkout.Pricing` | Per-line tax rounding in both body and `ensures` (`VISION.md` bug!) | **`PROVED` (FALSE GREEN!)** | **CAUGHT** by `example` (`2×$0.05@10%: 10c vs 11c`) + `tautc diff` (`BEHAVIOR_CHANGED`) |
| C02 | `UiKit.Popover` | Empty `anchor_id` accepted in both body and `ensures` | **`PROVED` (FALSE GREEN!)** | **CAUGHT** by `Text.NonEmpty` type invariant + `tautc diff` |
| C03 | `Otel.Policy` *(Live Repo)* | Exact 6-key list leaks `taut.session_token` & mismatches JS regex | **`PROVED` (FALSE GREEN!)** | **CAUGHT** by security `example` anchor (`!is_client_attr_allowed("taut.session_token")`) |
| C04 | `Money.Allocate` | `split_bps_2` tie-break flipped in both body and `ensures` | **`PROVED` (FALSE GREEN!)** | **CAUGHT** by tie-break `example` (`[0, 1] vs [1, 0]`) + Z3 `tautc diff` (`bps0=5000`) |

**Takeaway:** **5 / 5 (100%)** correlated AI mistakes are certified `PROVED` by Taut v3.3's verifier. Self-authored `ensures` provides **zero** defense against conceptual errors; only single-source domain types, independent `example` intent anchors, and baseline semantic diffs catch them.

### 5.5 Experiment 4: Live Runtime Integration Failures (Pure Model Green, Runtime Broken)

Every failure below exists **today in the live repository** with `tautc verify --ci` exiting `0` (`allProved: true`, zero warnings):

| ID | Live Integration Failure | Measured Runtime Observation | Design A (`tautc verify --ci`) | Design C Connectivity & Boundary Auditor |
|---|---|---|---|---|
| I01 | `Otel.Policy` allows `"taut.custom"`, `otel_client.mjs` strips it | `encodeClientAttributes([{key:"taut.custom",value:"v"}]).length === 0` | `PROVED` (0 warnings) | **CAUGHT:** `DisconnectedJsRuntime` (×3) + `UnwiredPolicyModule` (×3) |
| I02 | `Otel.Client.ClientConfig` proves `1 <= max_batch_size <= 64`, `otel_client.mjs` accepts `maxBatchSize: 0` (infinite drain loop) | `createClientExporter({maxQueueSize:999999, maxBatchSize:0})` accepted (`queuedLogs=1`) | `PROVED` (0 warnings) | **CAUGHT:** `DisconnectedJsRuntime` + `TautologicalConstantProof` (×4) |
| I03 | `Checkout.Payment.on_server` proves stale `Intent` rejection, `Checkout.App.wire_to_server_msg` stamps `fallback_intent` | Server wire fields `order_id`, `order_version`, `op_seq`, `amount_text` ignored | `PROVED` (0 warnings) | **CAUGHT:** `IgnoredWireIdentityField: Checkout.App.wire_to_server_msg` |
| I04 | `Checkout.Pricing.total` requires `Array.len(items) <= 5`, `Checkout.Server` (`L1`) calls `_fn$...$total$raw` directly | `seed_order(..., 6 items)` returned `{"ok":true,"value":"6.60"}` (precondition silently bypassed!) | `PROVED` (0 warnings) | **CAUGHT:** `UncheckedCallerPrecondition` + `f$checked` boundary enforcement / `opaque type Cart` |

### 5.6 Experiment 5: Proof & Test Ablation Across Existing Test Suites

Analyzing all **5** existing test suites (`6,508` LOC, `507` `check()` assertions; [`data/exp5_exp6_results.json`](data/exp5_exp6_results.json)):

| Existing Test Suite | LOC | Total `check()` | Compiler / Verify Gates | Runtime / Integration (MUST KEEP) | Intent Anchors (MUST KEEP) | Pure Functional Overlapping L3 (Safely Retirable / Deduplicable) |
|---|---:|---:|---:|---:|---:|---:|
| `diff_gate5_packages.ts` | 1,137 | 73 | 17 | 32 | 0 | 24 |
| `diff_rfc2_money_regex.ts` | 1,022 | 100 | 16 | 5 | 8 | 71 |
| `Checkout.test.ts` | 1,235 | 77 | 19 | 31 | 4 | 23 |
| `diff_rfc2_taut_otel.ts` | 1,506 | 145 | 12 | 62 | 4 | 67 |
| `diff_rfc2_resilience_l3.ts` | 1,608 | 112 | 19 | 10 | 0 | 83 |
| **Total** | **6,508** | **507** | **83 (16.4%)** | **140 (27.6%)** | **16 (3.2%)** | **268 (52.9%)** |

**Key Observation:** Despite L3 Z3 proofs on all five suites, **0 tests were actually retired in Taut's own repo**—because (a) compiler/JS differential parity still needed testing, (b) `taut-otel`'s JS runtimes didn't even call the L3 policies, and (c) authors couldn't trust partial/shadow specs (like `Money.Allocate.split_even`) without running pure functional assertions anyway! Under Design C, once compiler differential tests live strictly in the compiler's own suite, application projects can safely retire the ~`50%` pure-property sampling tests covered by `Proved` laws + AoRTE, keeping **only** concise `example` intent anchors (~`3%`) and true runtime/integration/DPOR tests (~`28%`).

### 5.7 Experiment 6: Code Footprint & Requirement-Change Amplification

Measured directly from live Design A files vs. concrete Design C files ([`data/exp5_exp6_results.json`](data/exp5_exp6_results.json)):

| Case | Design A Total / Code LOC | Design C Total / Code LOC | LOC Reduction |
|---|---:|---:|---:|
| `UiKit.Popover` | `147` / `130` | `79` / `63` | **`-46%` total / `-52%` code** |
| `Checkout.Domain + Pricing` | `360` / `317` | `67` / `44` | **`-81%` total / `-86%` code** |
| `Checkout.Payment` | `327` / `301` | `99` / `76` | **`-70%` total / `-75%` code** |
| `Otel.Policy + Client` | `388` / `318` | `85` / `61` | **`-78%` total / `-81%` code** |
| `Money.Allocate` *(full A vs core C)* | `1,285` / `1,187` | `80` / `59` *(~180 w/ N-way)* | **`~-85%` estimated w/ N-way** |

| ID | Ordinary Product Requirement Change | Design A Sites (Measured) | Design B Sites (Est.) | Design C Sites (Measured) | Design D Sites (Est.) |
|---|---|---:|---:|---:|---:|
| R1 | Raise `OrderId` max `10_000_000 → 100_000_000` | **6** | 6 | **1** | 1 |
| R2 | Raise cart max items `5 → 20` across Pricing + Server | **3** *(+missing in Server!)* | 3 | **1** | 1 |
| R3 | Lower keepalive cap `49152 → 32768` across Policy + Client + JS | **7** *(3 files)* | 4 | **2** *(1 w/ `.max`)* | 1 |
| R4 | Add `x-session-id` to banned telemetry attrs | **5** *(4 files)* | 4 | **1** | 1 |
| R5 | Add `Cancelled` state & `CancelPressed` to `Checkout.Payment` | **19** | 8 | **4** | 4 |

### 5.8 Experiment 7: Verification Latency & Multi-Seed Stability (Mariposa Check)

Measured across 5 Z3 seeds (`0, 1, 7, 42, 99`) on cold `--no-cache` runs on **both** Bun 1.4.5 ([`data/experiment_results_bun.json`](data/experiment_results_bun.json)) and Node v26.15.1 ([`data/experiment_results_node.json`](data/experiment_results_node.json)) with **100% verdict parity across all 14 mutations, 5 correlated defects, and 4 integration checks (`0` zombie `z3` processes)**:

| Seed | Design A `examples/checkout` (`439` VCs, Bun / Node) | Design A Proved? | Design C All 6 Cases Combined (`14` Focused VCs, Bun / Node) | Design C All Proved? |
|---:|---:|:---:|---:|:---:|
| `0` | `6,357.0 ms` / `6,351.7 ms` | `true` | **`142.8 ms`** / **`195.3 ms`** | `true` |
| `1` | `6,330.9 ms` / `6,369.8 ms` | `true` | **`155.6 ms`** / **`162.2 ms`** | `true` |
| `7` | `6,353.1 ms` / `6,680.4 ms` | `true` | **`156.5 ms`** / **`167.1 ms`** | `true` |
| `42` | `6,416.3 ms` / `6,384.2 ms` | `true` | **`156.0 ms`** / **`159.2 ms`** | `true` |
| `99` | `6,514.4 ms` / `6,523.5 ms` | `true` | **`162.7 ms`** / **`166.4 ms`** | `true` |

### 5.9 Honest Negative Findings & Experimental Limitations

1. **Negative Finding — Z3 `QF_NIA` `UNKNOWN` on Nonlinear Diff Queries:** When running raw Z3 directly on `Checkout.Pricing`'s `HalfEven` vs `Floor` diff (`(* (+ (* p0 q0) (* p1 q1)) rate)` with `div`/`mod`), Z3 5.5.0 hit `rlimit=2,000,000` and returned **`UNKNOWN`** in `219 ms` (while proving the benign `refactored_equivalent` query `UNSAT` in `5.73 ms`!). This negative finding directly motivated Design C's **Falsify-First (differential PBT) → Z3 Equivalence** hybrid pipeline: PBT immediately found the `{ p0: 15, q0: 1, rate: 1000 }` counterexample in `<2 ms`, while Z3 universally proved the benign refactor `UNSAT` in `5.73 ms`.
2. **Negative Finding — Partial Laws Alone Miss Behavior-Preserving Tightening/Tie-Breaks:** Without `tautc diff` or intent `example`s, Design C's partial laws caught `12/14` mutations—missing `M06` (tie-break swap that preserves sum conservation) and `M13` (tighter `body >= max` off-by-one that preserves security). This proves that **partial laws MUST be paired with direct semantic diffing (`tautc diff`) and `example` anchors** rather than deployed in isolation.
3. **Experimental Limitations:**
   - **Prototype vs. Full Compiler:** Design C's Z3 models in `cases_design_c.ts` encode the exact target-language semantics directly to SMT-LIB2 rather than compiling full Taut surface syntax through a modified Blood `tautc` frontend; therefore, Design C latency (`~150 ms`) excludes Blood parsing/typechecking overhead (typically `~15–40 ms`, still `>25×` faster than Design A's `6.4 s`), and Design B/D change-amplification counts (`R1–R5`) are structural estimates derived from `designs/design_b/` and `designs/design_d/` rather than compiled diffs.
   - **No Live Human-Participant Study:** Consistent with [`eval/gate5/PROTOCOL.md`](../../../eval/gate5/PROTOCOL.md), we did not simulate human reviewers or run multi-model LLM Pass@k authoring trials; agent authoring ergonomics under Design C remain a hypothesis to test in the decisive falsification spike (§6.4).

---

## 6. Language-Design Recommendation

### 6.1 Recommended Architecture: Design C (Level-Free, Single-Source Verification)

We recommend adopting **Design C** ([`PROPOSED_SPEC.md`](PROPOSED_SPEC.md)) as the simplest architecture that delivers the largest demonstrable reduction in total correctness cost without surrendering Taut's genuine advantages (exact checked numerics, single-source boundary validation, automatic AoRTE check erasure, universal safety on rare 53-bit arithmetic corners, and airtight refactor equivalence).

### 6.2 Explicit Division of Responsibility

1. **What Taut Guarantees Automatically (0 handwritten `ensures`):**
   - Sound nominal types, `domain` bounds, synthesized `opaque type` parsing/unboxing, exhaustive ADTs, `fails`/`uses`/`realm` confinement, typed injection sinks (`Sql`, `Url`, `ClassList`, `Html`), HTML5 content-model & a11y rules, split-channel `View(UiMsg)` vs `ServerMsg` unforgeability, and hostile-JS boundary codecs.
   - Automatic AoRTE on pure (`uses {}`) functions (overflow, div/0, bounds, `Array.MAX_LEN`, domain narrowing, struct invariant preservation, callee `requires`, termination)—honestly classified as `ProvedSafe` vs `RuntimeGuarded`.
   - Direct behavioral equivalence checking (`tautc diff <base>`) on changed pure functions via Falsify-First PBT → Z3 `UNSAT`.
   - Static runtime-connectivity & boundary-integrity checks (`UnwiredPolicyModule`, `DisconnectedJsRuntime`, `UncheckedCallerPrecondition`, `IgnoredWireIdentityField`, `TautologicalConstantProof`).
2. **What Programmers Explicitly Declare:**
   - Single-source domain rules (`pub domain`, `pub opaque type T = Base in lo..=hi`, `struct invariant`).
   - Explicit `safe` modifier on critical pure functions where failing to prove AoRTE must fail compilation.
   - Explicit `abstract` modifier + concise `ensures` summary only at deliberate abstraction/recursive boundaries.
   - First-class independent `law`s and `machine` invariants (never body mirrors!).
   - Concrete `example` intent anchors for every non-obvious business rule (rounding, tie-breaks, security deny vectors).
3. **What Remains the Responsibility of Tests:**
   - `example` intent anchors (protecting against correlated AI implementation+spec bugs).
   - End-to-end runtime & integration tests (HTTP, SQLite/Postgres, DOM/CDP hydration, `foreign npm` adapters, deploy skew).
   - Deterministic DPOR concurrency & fault simulation (`tautc test --sim --dpor --shrink`).
   - Compiler & backend differential tests (Reference Interpreter vs JS vs C99 vs WASM).
4. **What Requires Independent Human or External Evidence:**
   - Business/legal/accounting rule approval (signed off by reading single-source `domain`s, `example` anchors, `law`s, and `tautc diff` counterexamples/decision tables).
   - Security audits of `foreign fn`, `assume`, `Secret.expose`, `auth` verifiers, and external JS host adapters.

### 6.3 Feature Disposition Inventory & Fate of `L0–L3`

| Disposition | Features |
|---|---|
| **DELETE** | **`level L0 \| L1 \| L2 \| L3`** (eliminate completely as a programmer-facing concept); **`@complete`**; **`unspecified <field>`**; `= false` / constant-proof patterns; disconnected shadow `*.Policy.tt` modules; VC-count & `%L3` governance metrics. |
| **RETAIN (Crown Jewels)** | `domain`, `Decimal53`/`DecimalBig`/`Int`/`Int32`/`WrapInt32`, `struct invariant`, `opaque type`, exhaustive ADTs, `fails`/`uses`/`realm`, `Secret`, `StaticText` & typed sinks, bidirectional `Schema` + hostile-JS facades, split-channel `machine`, brace `view` + HTML5 content model, `tautc audit --interactions`, DPOR `simulate`, Phase 4 bare-`ProvedSafe` check erasure. |
| **REDESIGN** | Invert transparency default (transparent pure non-recursive `fn`s; opt-in `abstract`); replace `taut.contracts.lock` contract-only diff with direct `tautc diff` (Falsify-First → Z3 equivalence); replace `check_spec_mirrors_body` to inspect `match outcome`; fix L1→L3 raw-call soundness (`f$checked`); erase `proof fn`s & dead `_cFn$` shadows from prod JS; fix `interaction.blood` to read actual proof status instead of AST `level`. |
| **MERGE / ADD** | Synthesize `T.parse`/`T.raw`/`T.min`/`T.max`/`T.schema` on `opaque type` (merging 4 boilerplate patterns into 1 declaration); add first-class `law` & `machine` laws, `example` intent anchors, `expr is Variant` sugar, opt-in `safe` modifier, and `tautc audit --connectivity`. |

### 6.4 Concrete Changes Across Compiler, Stdlib, Templates, Agents, Governance & Eval

- **Compiler (`compiler/pkg/*`):** Follow [`PROPOSED_SPEC.md` §6](PROPOSED_SPEC.md#6-compiler-architecture-changes-compilerpkg) — top priority P0 soundness fix: emit `f$checked` on unproved→proved calls with `requires`, and erase `proof fn` bodies from JS output.
- **Standard Library & Packages:** Strip `@complete` and body-cloning `ensures` from `std/Core/*`, `std/Std/*`, and `packages/*`; delete all 6 `= false` functions; convert `Std.RateLimiter.evictable_matches_tat`/`readmit_after_retry` to zero-runtime-cost `law`s; wire `taut-otel`, `taut-errors`, `taut-prom`, `taut-ws`, `taut-ai`, `taut-local`, `taut-edge` JS runtimes to import their compiled `.tt` decision cores directly (or honestly delete shadow policy duplicates).
- **Templates & Agent Guidance (`init_cli.blood`, `AGENTS.md`, `SKILL.md`):** Update `tautc init` (`core`, `ui`, `spa`, `fullstack`, `async`) to emit level-free modules with single-source `opaque`/`domain`, concise `law`s, and `example` anchors. Instruct agents: *"Never write an `ensures` that mirrors a function body; encode bounds once in `domain`/`opaque`, express independent invariants as `law`s, and always include a human-readable `example` for non-obvious business rules."*
- **Governance & Evaluation Methodology:** Retire VC totals and L3 percentages from all phase reports and CI gates. Gate PRs on: (1) `0` refuted AoRTE/laws/examples, (2) `0` unwired policies / disconnected JS runtimes, (3) `tautc diff` reporting `PROVED EQUIVALENT` or surfacing exact counterexamples + `example`/decision-table diffs for human approval.

### 6.5 Smallest Decisive Falsification Experiment (Before Committing to a Full Redesign)

Before rewriting the full compiler and migrating 152 modules, implement a **focused 5-day vertical prototype inside a scratch branch of `tautc`** covering ONLY three mechanisms:
1. Default transparent unfolding (`D=6`) + automatic AoRTE on `level`-less pure modules (no `ensures` required),
2. First-class `law` + `example` syntax, and
3. Direct Falsify-First + Z3 semantic equivalence in `tautc diff` (replacing `@complete` contract diff).

**Pre-Registered Falsification Criteria (Test on `examples/checkout` + `packages/taut-money` + `packages/taut-otel` + `eval/gate5` 7-task benchmark):**
- **Falsify / Reject Design C if ANY of the following occur:**
  1. **Defect Detection Regression:** Design C misses ANY defect caught by Design A on the 7 Gate 5 tasks (`eval/gate5/run_eval.ts`) or on our 14 implementation mutations (`Exp 1`)—or drops below `100%` detection on the 4 live integration failures (`Exp 4`).
  2. **Unfolding / Latency Blowup:** Median cold verification time on `examples/checkout` + `packages/taut-money` exceeds `1.5×` Design A, or Z3 `Unknown` rate on benign refactor equivalence diffs exceeds `10%` across a 20-refactor benchmark (covering variable extraction, helper extraction, match-arm reordering, and loop refactoring).
  3. **Authoring / Maintenance Neutrality:** Total code+spec LOC fails to drop by `>= 40%` on `Checkout` + `Money.Allocate` + `UiKit.Popover` + `Otel.Policy`, OR frontier LLM Pass@1 on a 10-task blind feature-modification benchmark (5 new features, 5 requirement changes) fails to beat Design A on either pass rate or human-reviewable diff clarity.
  4. **Check-Erasure Regression:** Phase 4 `--verified --opt` benchmark (`bench_phase4.ts`) regresses beyond `1.50×` `Opt/Hand` on Bun or Node after switching from `@complete` L3 to automatic `ProvedSafe` + sound `f$checked` boundaries.

If the 5-day spike passes all four gates, Design C is empirically validated for production rollout across `tautc`. If transparent unfolding or `tautc diff` hits unexpected solver fragility (`>10%` `Unknown` on routine refactors), fall back cleanly to Design B's opt-in `@transparent` + automatic AoRTE (`L2`-by-default) while retaining Design C's single-source `opaque` synthesis, `law`/`example` declarations, and connectivity audit.
