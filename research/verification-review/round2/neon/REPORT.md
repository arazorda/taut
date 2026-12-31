# Taut Verification Language Design — Round Two Reconsideration (Neon)

**Date:** December 30, 2026  
**Snapshot:** `a0f81d2` (verifier, `packages/`, and `examples/` identical to Round-1 snapshot `464088f`; `tautc 1.0.0`, Z3 `5.5.0`, Node `v26.15.1`, Bun `1.4.5`)  
**Workspace:** All Round-2 scripts and raw JSON evidence live under [`research/verification-review/round2/neon/`](.) ([`experiments/`](experiments/), [`data/`](data/)). Zero production, compiler, frozen oracle, or Round-1 files were modified.

---

## 1. Main Decision: The Smallest Coherent Surface We Would Ship

After reading all three Round-1 studies ([Astra](../../astra/README.md), [Neon](../../neon/REPORT.md), [Opus](../../opus56/REPORT.md)) and the [synthesis](../../README.md), inspecting `vcgen.blood` / `smt.blood` / `check_call.blood` / `_taut_sim.mjs` directly, and running four new adversarial experiments on Node and Bun, we **revise our Round-1 recommendation**.

**Delete:** `level L0 | L1 | L2 | L3`, `@complete`, determinacy-gated approval (`LevelNotL3`, `UnderdeterminedBodyChange`), `unspecified <field>`, `spec fn`, `mutate-spec` kill-rate scoring, and VC-count / `% L3` metrics.

**Ship one minimal, language-wide surface (shared libraries, frontend UI, backend servers, and non-UI workers/services) built from four orthogonal constructs:**

| Construct | Role | Evidence & CI Policy | Replaces |
|---|---|---|---|
| **Single-source types + automatic AoRTE** (`domain`, `opaque type` with synthesized `parse`/`raw`/`min`/`max`/`schema` & `(sealed)`, `struct invariant`, `requires`, opt-in `safe`) | Enforces value invariants once and proves runtime safety (overflow, div/0, bounds, invariant preservation, callee `requires`) on all pure functions automatically (`ProvedSafe` vs `RuntimeGuarded`; sound `f$checked` from effectful callers). | `Refuted` safety is always a compile error. `ProvedSafe` authorizes Phase 4 check erasure; `RuntimeGuarded` keeps runtime guards visibly. Opt-in `safe` fails closed on `Unknown`. | `level L0–L3`, 6× repeated smart constructors, repetitive bounds/overflow tests. |
| **One executable requirement: `rule`** (with two explicit modifiers: `check rule` and `summary rule`, plus `for run of` / `for system`) | Expresses an independent property **once** and reuses that exact expression across fast dev testing, universal Z3/graph proving, and counterexample replay. Supports explicit `match try f(...)` outcomes on pure `fails E` functions with mandatory non-vacuity. | Plain `rule`: **fail-closed `proved`** in CI (displaces redundant pure unit tests and skips redundant CI PBT loops once proved). `check rule`: explicit `tested(N)`. `summary rule`: explicit body-hiding modular cut / recursive IH. `for system`: `finite_model(...)`. | Separate `ensures`, `proof law`, and duplicate pure unit / property tests. |
| **Intent anchors: `example "..." from "source"`** | Concrete ground-truth decisions (tie-breaks, rounding site, two-tab canonical recovery, security deny vectors) pinned to human/spec sources. | Always executed (`<5 ms`); rendered **first** in PR review diffs alongside changed `rule`s and `domain`s. | Hidden intent assumptions; stops correlated AI code+rule errors and vacuous safety proofs. |
| **Evidence lock (`taut.lock`), shadow semantic diff (`tautc diff`), and boundary audit (`tautc audit`)** | Pins rule evidence against silent regression; compares eligible pure refactors (`f_old == f_new`, diagnostic first); flags unwired policies and disconnected JS runtimes. | Removed `rule` or weakened evidence fails CI until reviewed. Pure refactor equivalence is a review aid (never auto-approves changed rules, trust, or unvalidated baselines). | `taut.contracts.lock` `@complete` mirror pressure and silent disconnected `.mjs` drift. |

### Direct Answer to the Central Disputed Question

> **Can one concise `rule` replace separate postconditions (`ensures`) and tests without losing modular reasoning, correctness on failures, or increasing authoring cost?**

**Yes — if and only if three compiler-enforced properties are built into `rule`.** Without them, a pure Opus-style `rule` + return-range surface **provably fails** on modular reasoning, failure soundness, and silent proof degradation:

1. **Modular reasoning requires an explicit relational body-hiding cut (`summary rule`), not just constant return ranges or plain inlining.**  
   In **Experiment 1A**, Opus's constant return-range cut (`-> Int in 0..=1_000_000`) **failed** (`SAT` / false `Refuted` in `5.25 ms`; real `tautc`: `Refuted`) on a 21-call chain needing the relational bound `0 <= r <= x`. Even more strikingly, keeping the 21 `ite` bodies visible *alongside* the relational summary (`dag_inline_plus_summary`) caused Z3 to return **`unknown` (`51.35 ms`)**, whereas hiding the body behind a relational summary cut (`uf_step` + `0 <= r <= x`) proved **`unsat` in `6.63 ms`** (real `tautc`: `Proved` in `234.8 ms`). Conversely, in **Experiment 1B**, adding a partial cross-module `ensures` in stock `tautc` silently hid `H.inc`'s body and turned a **true** `proof law` into a spurious **`Refuted`** (`31.9 ms`).  
   **Design resolution:** Plain `rule` is strictly additive and **never** hides callee bodies; `summary rule` (checked for canonical single-callee shape `let r = f(params)` and verified in topological order as `f`'s inductive hypothesis when `f` is recursive) is the explicit modular cut — **same executable `rule` syntax**, zero separate `ensures` language, and every `SAT` on a cut is replayed before reporting `Refuted`.
2. **Correctness on failures (`fails E`) requires outcome-aware `rule`s and mandatory non-vacuity.**  
   In **Experiment 2A**, stock `tautc` **forbids** calling any `fails` function inside a `proof law` (`compiler/pkg/taut_typecheck/src/check_call.blood:10627`: *"Cannot call impure/fallible function 'transfer' inside a contract clause"*). Meanwhile, Opus's `f(x)?` skip-on-fail lowering (`opus56/prototype/rules.ts:68`, `catch => true`) gave a **2,000/2,000 FALSE GREEN** when `transfer` was mutated to **always fail** (`okReached = 0`) and another **2,000/2,000 FALSE GREEN** when `transfer` refused exact balances (`from <= amt`).  
   **Design resolution:** Lift pure `uses {} fails E` functions as `Outcome(T, E)` in `rule`s, support explicit `match try f(...) { Ok(v) => ..., Fail(e) => ... }`, and enforce non-vacuity (`ok_reachable` in Z3; `okReached > 0` and `skipped != passed` in PBT).
3. **Displacing unit tests without silent gaps requires fail-closed proof polarity (`rule` vs `check rule`).**  
   Under the user's priority (*fast feedback, no duplicate code, and not verifying AND also running redundant unit tests*), a plain `rule` **must fail closed** if Z3 returns `Unknown` or `unmodelled_expr` (so teams can safely delete overlapping pure unit tests and skip 2,000-trial CI PBT on proved rules). Rules outside the decidable SMT fragment (e.g., weighted Hamilton allocation, foreign runtime conformance) are declared explicitly as `check rule` (`tested(N)`), so an agent can never silently commit a `tested` rule while intending a universal proof.

---

## 2. Fast Feedback, Reuse of One Requirement, and Zero Redundant Checks

Raw lines written by AI are a secondary metric; what dominates total engineering cost is **(a) feedback latency**, **(b) independent places to edit/review per decision**, and **(c) avoiding redundant verification + unit-test execution**.

### One Executable Requirement Across Three Modes

Every `rule` is compiled to one internal representation and executed selectively by stage:

1. **Fast local dev loop (`tautc check --fast`, target `<50 ms`):** Runs all `example`s + fast boundary/corner PBT on touched `check rule`s and touched uncached `rule`s (catching broken edits in milliseconds before invoking Z3, without requiring separate unit tests).
2. **Incremental verification (`tautc verify`):** Dependency-tracked `.tmi` cache splits `fp_signature` (types, domains, `summary rule`s, `abstract` APIs) from `fp_body` (transparent pure bodies). Editing a function re-verifies **only** that function and the `rule`s that depend on its body (and **never** re-verifies downstream modules separated by a `summary rule`).
3. **No double-work in CI:**
   - Once a plain `rule` is **`Proved`** (0 `Assumed` deps), **CI does NOT also run 2,000 property-test trials on it** — pure behavioral unit tests covering that claim are deleted. (Compiler JS/C99/WASM backend parity belongs once in the compiler's differential test suite, not duplicated per application function.)
   - `example`s still run (`<5 ms`) because they guard human intent against correlated code+rule changes.
   - `check rule`s run deterministic PBT (`N = 2000` in CI) because they are explicitly not proved universally.
   - Counterexample replay runs **only on solver `SAT`** (never on `UNSAT`), eliminating spurious `Refuted` (`ModularSpecGap`).

### Measured Real-`tautc` Timing & Footprint (Cold vs Warm Cache vs Incremental Edit)

All timings below run **real `tautc 1.0.0`** end-to-end (parsing, typechecking, `.tmi` cache, Z3 `5.5.0`) across 3 trials on Node `v26.15.1` and Bun `1.4.5` ([`exp4_cost_timing_and_rivals.mjs`](experiments/exp4_cost_timing_and_rivals.mjs), raw JSON in [`data/exp4_node.json`](data/exp4_node.json) and [`data/exp4_bun.json`](data/exp4_bun.json)). Every timed run asserted `allProved === true`.

| Case (Real Working `.tt` Modules Verified by `tautc`) | Code LOC / Tokens | VCs | Cold `--no-cache` (median, Node / Bun) | Warm Cache Hit (Node / Bun) | Incremental 1-Line Edit (Node / Bun) |
|---|---:|---:|---:|---:|---:|
| **Popover — Before** (shipped `L3` + 4 `@complete` mirrors) | 130 / 703 | 4 | 34.8 ms / 34.9 ms | 8.9 ms / 8.7 ms | 35.0 ms / 34.7 ms |
| **Popover — After** (stateless native `popover="auto"` view) | 25 / 117 | 0 | 11.0 ms / 10.3 ms | 7.8 ms / 8.2 ms | 8.5 ms / 8.5 ms |
| **Tabs — Before** (shipped `L3` + 8 `@complete` mirrors) | 175 / 984 | 45 | 107.9 ms / 96.0 ms | 9.2 ms / 8.6 ms | 108.0 ms / 95.9 ms |
| **Tabs — After** (working lowering: invariant + 2 concise laws) | 77 / 596 | 42 | 80.9 ms / 78.0 ms | 8.7 ms / 8.5 ms | 81.9 ms / 78.6 ms |
| **Tabs — Rival** (500,500-state JS wrap loop only, excl. build) | — | 0 | 43.0 ms / 60.0 ms | N/A (reruns every time) | 43.0 ms / 60.0 ms |
| **Checkout (`Domain` + `Payment`) — Before** (shipped `L3`) | 301* / 2,481* | 402 | 6,540.3 ms / 6,499.1 ms | 10.7 ms / 10.1 ms | 6,366.3 ms / 6,328.7 ms |
| **Checkout (`Domain` + `Payment` + `guard_reply`) — After** (working lowering, 6 laws) | 133* / 1,440* | 92 | **391.7 ms / 356.9 ms** | 9.4 ms / 9.2 ms | **361.7 ms / 334.3 ms** |
| **Checkout 2-Tab + Server + Provider Finite Model Checker** (136–307 states, real compiled `Payment.mjs`) | — | — | 0.67–2.83 ms | N/A | 0.67–2.83 ms |

*Real `tautc` end-to-end speedup on Checkout (`Domain` + `Payment`, while **adding** `guard_reply` + `init` identity proofs that shipped Checkout missed!): **16.7×–18.2× faster cold**, **17.6×–18.9× faster on a 1-line incremental edit** (`6.37 s → 0.36 s`), with **92 vs 402 VCs** (`-77%`). `Checkout` LOC/token counts are for `Payment.tt` alone; timings cover `Checkout.Domain + Checkout.Payment` together. **Unmeasured:** native compiler `rule` frontend parsing, function-level (sub-module) incremental cache invalidation (today `tautc` caches per module, so editing `Payment.tt` hits cache for `Domain.tt` and re-verifies `Payment.tt`), `for run of` tag-graph proof overhead inside `tautc`, and multi-developer human review times.*

---

## 3. Concrete Before / After Examples & Exact Test Disposition

Working stock-Taut code (actually verified by `tautc` in `exp4`) is strictly separated from proposed vNext syntax.

### 3.1 Popover — Delete the Duplicate State Machine

**Before (Shipped [`packages/taut-ui-kit/src/UiKit/Popover.tt`](../../../../packages/taut-ui-kit/src/UiKit/Popover.tt) — 148 LOC, 4 `@complete` functions, 51 lines of body-cloning `ensures`):**  
Defines `PopoverState`, `PopoverMsg`, `initial`, `is_shown`, `anchor_of`, and `transition` (each restated verbatim in `ensures`), then wires BOTH `on_click: on_toggle_msg` and `on_toggle: on_toggle_msg` on a native `popover="auto"` element — producing a live browser bug where `aria-expanded` disagrees with native visibility on 3 of 6 interactions ([Astra](../../astra/README.md#2-a-real-defect-outside-the-proof), [Opus](../../opus56/experiments/results/popover_shipped.json)).

**After (Proposed Syntax — identical to working stock Taut minus `level L1` — 25 code LOC, 0 Z3 VCs):**
```taut
-- PROPOSED SYNTAX (working stock Taut adds only `level L1`, verified in exp4_cost_timing_and_rivals.mjs)
module UiKit.Popover
realm shared

pub view native_popover(
  popover_id: Text,
  trigger_label: Text,
  content_text: Text,
) -> View(m) content { Flow, Phrasing, Interactive } = {
  div(class: "taut-popover-root") {
    button(
      kind: Button,
      id: popover_id ++ "-trigger",
      class: "taut-popover-trigger",
      popovertarget: popover_id,
      popovertargetaction: "toggle",
    ) {
      text(trigger_label)
    }
    div(id: popover_id, class: "taut-popover-surface", popover: "auto", role: "region", aria_label: trigger_label) {
      p(class: "taut-popover-content") { text(content_text) }
    }
  }
}
```
*(If an application genuinely needs controlled popover state, the platform event API must pass the browser's observed `open: Bool` — `on_toggle: fn(open: Bool) => PopoverVisibilityChanged(open)` — as an idempotent assignment, never double-toggling a mirror boolean.)*

- **Tests that disappear:** All pure `Popover.transition` / `initial` / `is_shown` / `anchor_of` unit tests and L3 level-spelling assertions (`diff_gate5_packages.ts:464, 506, 597` duplicate consumer state).
- **Tests that MUST stay:** Real headless browser CDP test exercising trigger click, light-dismiss outside click, `Escape`, rapid double-click, and accessibility-tree expanded state (replacing the passive attribute-at-rest check at [`diff_gate5_packages.ts:922-923`](../../../../compiler/tests/diff_gate5_packages.ts#L922-L923)), because top-layer visibility lives in the browser DOM, not Taut pure code.
- **Edit sites for adding a label/placement attribute:** `1` (view only), down from `2–4`.

---

### 3.2 Tabs — Automatic Safety + Two Concise Mathematical Rules

**Before (Shipped [`packages/taut-ui-kit/src/UiKit/Tabs.tt`](../../../../packages/taut-ui-kit/src/UiKit/Tabs.tt) — 200 LOC, 8 `@complete` functions, 45 VCs):**  
Every helper (`init`, `next_tab`, `prev_tab`, `select_tab`, `first_tab`, `last_tab`, `on_key`, `roving_tabindex`) repeats its entire branch expression inside `ensures match outcome { Ok(...) => ..., Fail(_) => false }`. Changing `level L3` to `level L2` preserved the proof yet caused `audit --diff` to block an equivalent rewrite solely for `LevelNotL3` ([Astra `extra.jsonl`](../../astra/evidence/extra.jsonl)).

**After (Proposed Syntax — working stock-Taut lowering verified in `exp4` uses `level L2` + `proof law`):**
```taut
-- PROPOSED SYNTAX (working stock-Taut lowering with `level L2` + `proof law` proved in exp4, 42 VCs)
module UiKit.Tabs
realm shared

import Core.Array

pub struct TabState { active: Int, count: Int }
  invariant self.count >= 1 && 0 <= self.active && self.active < self.count

pub struct TabItem(m) { index: Int, label: Text, on_select: m }

pub fn init(count: Int in 1..=1000) -> TabState = TabState { active: 0, count: count }

pub export fn next_tab(_ state: TabState) -> TabState = {
  let next_idx = if state.active + 1 < state.count { state.active + 1 } else { 0 }
  TabState { active: next_idx, count: state.count }
}

pub export fn prev_tab(_ state: TabState) -> TabState = {
  let prev_idx = if state.active > 0 { state.active - 1 } else { state.count - 1 }
  TabState { active: prev_idx, count: state.count }
}

pub fn select_tab(_ state: TabState, index: Int) -> TabState =
  if 0 <= index && index < state.count { TabState { active: index, count: state.count } } else { state }

pub fn first_tab(_ state: TabState) -> TabState = TabState { active: 0, count: state.count }
pub fn last_tab(_ state: TabState) -> TabState = TabState { active: state.count - 1, count: state.count }
pub fn roving_tabindex(_ state: TabState, index: Int) -> Int = if state.active == index { 0 } else { -1 }

pub fn on_key(_ state: TabState, key: Text) -> TabState =
  if key == "ArrowRight" { next_tab(state) }
  else if key == "ArrowLeft" { prev_tab(state) }
  else if key == "Home" { first_tab(state) }
  else if key == "End" { last_tab(state) }
  else { state }

-- Two fail-closed proved rules replace 8 body-mirroring @complete ensures blocks:
rule "next_tab wraps modulo count" for state: TabState {
  let n = next_tab(state)
  n.count == state.count && n.active == (state.active + 1) % state.count
}

rule "prev_tab is the inverse of next_tab" for state: TabState {
  prev_tab(next_tab(state)) == state
}

example "wrapping from last tab returns to 0" from "WAI-ARIA APG Tabs" {
  next_tab(TabState { active: 2, count: 3 }).active == 0
}
-- `tab_list` view unchanged.
```

- **Why this beats both safety-only and bounded tests:** Safety-only misses Astra's synthetic index-511-of-513 stall; a 500,500-state JS test loop (`42.9 ms` Node / `62.2 ms` Bun on every single run) stops at `count = 1000` even though `TabState`'s invariant permits larger counts; `rule "next_tab wraps modulo count"` proves **all** legal `TabState` counts universally in Z3, catches the 511 stall immediately, and `prev_inverts_next` simultaneously locks `prev_tab` without duplicating its branch!
- **Tests that disappear:** Pure successor/wrap unit tests ([`diff_gate5_packages.ts:990-991`](../../../../compiler/tests/diff_gate5_packages.ts#L990-L991) `test_tab_wrap_next(2, 3)` and `test_tab_wrap_next(0, 3)`) and any standalone property loop over `next_tab`/`prev_tab` arithmetic.
- **Tests that MUST stay:** Chromium CDP keyboard-to-message & roving `tabindex` DOM assertions ([`diff_gate5_packages.ts:924-929`](../../../../compiler/tests/diff_gate5_packages.ts#L924-L929)), because DOM `keydown` dispatch, `aria-selected`, and `tabindex` rendering live across the view/browser boundary.
- **Edit sites for changing wrap → clamp at last tab:** `3` (`next_tab` body, `rule`, `example`) — and `tautc diff` surfaces the exact changed witness (`active=2, count=3: 0 -> 2`) for human review rather than blocking harmless rewrites for `LevelNotL3`.

---

### 3.3 Consequential Case: Checkout Recovery (`Payment` + Wire Reply Boundary + Full-System TLA+ Protocol)

This single case exercises **every** verification layer in Taut: pure state transitions (`Checkout.Payment`), untrusted wire reply boundaries (`Checkout.App.wire_to_server_msg`), durable backend server & SQLite transactions (`Checkout.Server`), external payment provider assumptions, and multi-actor concurrency/crash/liveness across **two tabs + server + provider**.

#### Part A — Before vs After on `Checkout.Payment` + Wire Reply Guard

**Before (Shipped [`Checkout/Payment.tt`](../../../../examples/checkout/src/Checkout/Payment.tt) — 328 LOC, 337 VCs, ~6.2 s cold verify + [`Checkout/App.tt:47`](../../../../examples/checkout/src/Checkout/App.tt#L47)):**
- Writes 5 `@complete` predicate wrappers (`is_paid`, `is_sending`, `is_uncertain`, `state_intent`, `is_lookup_cmd` — 100 LOC) + 130 lines of body-cloning `ensures` across `init`, `on_ui`, and `on_server`.
- **Still reports `Underdetermined`** on all 3 real functions (so `tautc audit --diff` blocks even an identical self-comparison!).
- **Three real gaps survive `allProved: true`:**
  1. `init` omits `op_seq` identity preservation (Astra's reset-to-zero mutation passes!).
  2. `Checkout.App.wire_to_server_msg` discards `wire.order_id` and `wire.order_version` and stamps `fallback_intent`, letting a synthetic other-order acceptance mark the current order `Paid` ([`replies.jsonl`](../../replies.jsonl)).
  3. No contract captures multi-step runs (Opus's `Declined -> PayPressed -> Submit` double-submit) or multi-actor protocol liveness (our Experiment 3 shipped livelock below).

**After (Proposed Syntax — working stock-Taut lowering of all 6 scalar/transition rules proved in `exp4` and `exp2` Probe 2B!):**
```taut
-- PROPOSED SYNTAX (pure transition + reply-guard subset lowered to `proof law` and proved by real `tautc` in exp2 & exp4;
-- `for run of` and `for system` are proposed syntax backed by our executable checker in exp3_tla_checkout.mjs)
module Checkout.Payment
realm shared

import Core.Array
import Core.Text
import Std.Ui.OpKey
import Checkout.Domain

pub struct Flags {
  order_id: Checkout.Domain.OrderId,
  order_version: Checkout.Domain.OrderVersion,
  install_id: Text,
  op_seq: Int,
  amount: Checkout.Domain.Usd,
  restored_uncertain: Bool,
}
  invariant !Text.is_empty(self.install_id) && self.op_seq >= 0

pub type State =
  | Ready(Checkout.Domain.Intent) | Sending(Checkout.Domain.Intent) | Uncertain(Checkout.Domain.Intent)
  | Paid { intent: Checkout.Domain.Intent, receipt: Checkout.Domain.Receipt }
  | Declined { intent: Checkout.Domain.Intent, reason: Checkout.Domain.DeclineReason }

pub type UiMsg = | PayPressed | CheckStatus
pub type Reply = | Accepted(Checkout.Domain.Receipt) | Refused(Checkout.Domain.DeclineReason) | StillUnknown
pub struct ServerMsg { intent: Checkout.Domain.Intent, reply: Reply }
pub type Cmd = | Submit(Checkout.Domain.Intent) | LookUp(Checkout.Domain.Intent)

pub export fn state_intent(state: State) -> Checkout.Domain.Intent = match state {
  State.Ready(x) | State.Sending(x) | State.Uncertain(x) => x,
  State.Paid { intent, .. } | State.Declined { intent, .. } => intent,
}

pub export fn init(flags: Flags) -> (State, Array(Cmd)) = {
  let key = Std.Ui.OpKey.OpKey { install_id: flags.install_id, seq: flags.op_seq }
  let intent = Checkout.Domain.Intent { order_id: flags.order_id, order_version: flags.order_version, attempt: key, amount: flags.amount }
  if flags.restored_uncertain { (State.Uncertain(intent), []) } else { (State.Ready(intent), []) }
}

pub export fn on_ui(state: State, msg: UiMsg) -> (State, Array(Cmd)) = match state {
  State.Ready(i) => match msg { UiMsg.PayPressed => (State.Sending(i), [Cmd.Submit(i)]), UiMsg.CheckStatus => (state, []) },
  State.Uncertain(i) => match msg { UiMsg.CheckStatus => (State.Sending(i), [Cmd.LookUp(i)]), UiMsg.PayPressed => (state, []) },
  State.Sending(_) | State.Paid { .. } | State.Declined { .. } => (state, []),
}

pub export fn on_server(state: State, msg: ServerMsg) -> (State, Array(Cmd)) = match state {
  State.Sending(i) | State.Uncertain(i) =>
    if msg.intent != i { (state, []) }
    else { match msg.reply {
      Reply.Accepted(r) => (State.Paid { intent: i, receipt: r }, []),
      Reply.Refused(rsn) => (State.Declined { intent: i, reason: rsn }, []),
      Reply.StillUnknown => (State.Uncertain(i), []),
    }},
  State.Ready(_) | State.Paid { .. } | State.Declined { .. } => (state, []),
}

-- Pure reply boundary guard called by Checkout.App.wire_to_server_msg:
-- Rejects mismatched (order_id, order_version), while ALLOWING canonical other-tab OpKey recovery!
pub export fn guard_reply(expected: Checkout.Domain.Intent, wire: Checkout.Domain.PaymentWireReply, decoded: Reply) -> ServerMsg = {
  let reply = if wire.order_id != expected.order_id || wire.order_version != expected.order_version {
    Reply.StillUnknown
  } else {
    decoded
  }
  ServerMsg { intent: expected, reply: reply }
}

pub export machine Payment {
  state: State, flags: Flags, ui_msg: UiMsg, server_msg: ServerMsg, cmd: Cmd,
  init: init, on_ui: on_ui, on_server: on_server,
}

-- 1. Single-step & boundary rules (fail-closed Z3 proved; 0 body mirrors):
rule "init preserves full order and attempt identity" for flags: Flags {
  let (s, cmds) = init(flags: flags)
  let i = state_intent(state: s)
  Array.len(cmds) == 0 && i.order_id == flags.order_id && i.order_version == flags.order_version
    && i.attempt.install_id == flags.install_id && i.attempt.seq == flags.op_seq && i.amount == flags.amount
}

rule "stale server reply is ignored" for state: State, msg: ServerMsg
  when msg.intent != state_intent(state: state)
{
  let res = on_server(state: state, msg: msg)
  res.0 == state && Array.len(res.1) == 0
}

rule "mismatched order or version reply becomes StillUnknown"
  for expected: Checkout.Domain.Intent, wire: Checkout.Domain.PaymentWireReply, decoded: Reply
{
  (wire.order_id == expected.order_id && wire.order_version == expected.order_version)
    || guard_reply(expected: expected, wire: wire, decoded: decoded).reply == Reply.StillUnknown
}

rule "matching order and version preserves reply (including canonical other-tab key)"
  for expected: Checkout.Domain.Intent, wire: Checkout.Domain.PaymentWireReply, decoded: Reply
  when wire.order_id == expected.order_id && wire.order_version == expected.order_version
{
  guard_reply(expected: expected, wire: wire, decoded: decoded).reply == decoded
}

-- 2. Single-machine run rules (tag-graph Z3 proved for all runs of any length):
rule "at most one Submit per tab run" for run of Payment { at_most 1 Cmd.Submit }
rule "UI alone never reaches Paid" for run of Payment using ui_msg { never State.Paid }
rule "restored uncertain tab never submits" for run of Payment when flags.restored_uncertain { never Cmd.Submit }
rule "Paid and Declined are final" for run of Payment { final State.Paid && final State.Declined }

-- 3. Positive recovery intent anchor (defeats vacuous `ignore_all` & overstrict attempt-key checks):
example "tab B recovers canonical receipt created by tab A" from "Checkout.test.ts:1109" {
  let req = Checkout.Domain.Intent { order_id: 1, order_version: 1, attempt: Std.Ui.OpKey.OpKey { install_id: "tab-B", seq: 7 }, amount: 0.11d }
  let wire = Checkout.Domain.PaymentWireReply {
    order_id: 1, order_version: 1, install_id: "tab-A", op_seq: 0, amount_text: "0.11",
    status: "Accepted", receipt: "R", reason: "", provider_tx_id: "p", protocol_version: 2,
  }
  guard_reply(expected: req, wire: wire, decoded: Reply.Accepted("R")).reply == Reply.Accepted("R")
}
```
*(Note: In [`exp2_failures_vacuity.mjs`](experiments/exp2_failures_vacuity.mjs) Probe 2B, real `tautc` universally proved `both_guarded` on both `guard_reply` rules while universally refuting `unguarded`, `order_only`, Astra's vacuous `ignore_all`, AND an overstrict `install_id/op_seq` equality guard that would break two-tab recovery!)*

#### Part B — "What About the Stuff That TLA+ Can Catch?" (Language-Wide Multi-Actor Safety & Liveness Derived From Code)

Local `rule`s and single-machine `for run of Payment` prove properties of **one component in isolation**. They **cannot** see distributed safety or liveness across **multiple tabs, a server with durable storage, a lossy/reordering network, crashes, and an external payment provider** — nor across **backend microservices, outbox relays, cron workers, or distributed locks**.

In **Experiment 3 ([`exp3_tla_checkout.mjs`](experiments/exp3_tla_checkout.mjs))**, we tested the **actual Checkout protocol** across **Two Tabs (`Tab A`, `Tab B`) + Server (`Checkout.Server.tt` + `Checkout.test.ts:498-543`) + Payment Provider** under lost replies, delayed/reordered requests, and crashes — **driving the REAL compiled `Checkout.Payment.mjs` transitions directly** inside the explorer and replaying the discovered failure on **real compiled `Checkout.Server.mjs` + real SQLite**!

**The Two Protocol Properties:**
1. **Multi-Actor Safety (`NoDoubleChargeAndConsistentSettlement`):**  
   Across all interleavings with arbitrary drops/delays/crashes: `provider.charges(order, version) <= 1`, every `Paid` tab holds an actually accepted provider receipt, and `Tab A` and `Tab B` never settle to conflicting receipts/outcomes.
2. **Eventual Recovery Liveness (`EventualRecovery`):**  
   Under explicit **environment assumptions** (`DurableStorage`: SQLite survives server crash; `ProviderIdempotentByOpKey`: provider deduplicates identical `op_key`; `TransientFaultsStop`: at most `F` transient drops/crashes, after which network & server recover) and **Weak Fairness (`WF`)** on retry/handler/delivery actions (`Tab.CheckStatus`, `Server.Handle*`, `Provider.Process`, `DeliverReply`):
   $$\Box\big(\text{started} \implies \Diamond(\text{db.status} \in \{\text{Accepted}, \text{Refused}\} \land \text{active tabs settled})\big)$$

**Finding — A Real Liveness Bug (Permanent Livelock) in Shipped Checkout:**  
Shipped [`Checkout.Server.tt:355-377`](../../../../examples/checkout/src/Checkout/Server.tt#L355-L377) + [`Checkout.test.ts:498-543`](../../../../examples/checkout/test/Checkout.test.ts#L498-L543) persists `(order_id, order_version, op_key, status='Pending')` before calling the provider, and on `ReconcileExisting` returns `"Uncertain"` whenever `provider.lookup(canonical_op_key)` returns `null`. If the server crashes (or the outbound provider request drops) **between DB reservation and provider receipt**, the order enters a **permanent fair livelock**:

```text
Short Fair Lasso Counterexample (V0_shipped_livelock — 3-step prefix + 3-step fair cycle, 2.0 ms):
  Prefix:
    1. TabA.PayPressed
    2. Server.ReserveAndCallProvider(A, key=A)       -- SQLite commits Pending(key=A)
    3. Fault.CrashOrDropBeforeProvider(A, key=A)     -- Transient fault (faultsLeft: 1 -> 0); provider never got key=A
  Cycle (repeats forever under full Weak Fairness; network & server 100% healthy):
    4. DeliverReply(A, StillUnknown)                 -- TabA -> Uncertain
    5. TabA.CheckStatus                              -- TabA -> Sending + LookUp(A)
    6. Server.LookUpMissing->Uncertain(A, key=A)     -- SQLite returns ReconcileExisting; provider.lookup("A") == null -> Uncertain!
```
We **replayed this exact lasso against real compiled `Checkout.Server.mjs` + real SQLite + compiled `Checkout.Payment.mjs`** (`realSqliteLivelockReplay` in [`data/exp3_node.json`](data/exp3_node.json)): across 3 consecutive fair `CheckStatus -> lookup_attempt` cycles, SQLite stayed `Pending` (`ReconcileExisting`), `provider.lookup` returned `false`, and `TabA` stayed `Uncertain`.

And a **naive fix** (`V1_naive_fresh_key`: retry with the caller's fresh `OpKey` when `provider.lookup == null`) fixes liveness but immediately breaks safety via a **6-step double-charge counterexample** when Tab A's original request was **delayed** rather than dropped:

```text
Short Safety Counterexample (V1_naive_fresh_key — 6 steps, 1.62 ms):
  1. TabA.PayPressed
  2. TabB.PayPressed
  3. Server.ReserveAndCallProvider(A, key=A)         -- charge(A) in flight (delayed, NOT dropped!)
  4. Server.NaiveRetryFreshKey(B, key=B)             -- lookup(A)==null -> naive retry sends charge(B)!
  5. Provider.AcceptAndServerCommit(A, key=A)        -- provider_charges = 1
  6. Provider.AcceptAndServerCommit(B, key=B)        -- provider_charges = 2  [SAFETY REFUTED: DoubleCharge!]
```
Only **`V3_fixed_idempotent_recovery`** (re-submitting `provider.charge(canonical_op_key)` with the **persisted canonical key** under explicit `assume ProviderIdempotentByOpKey`) passes BOTH Safety and Eventual Recovery exhaustively — and dropping that assumption (**`V4_env_idempotency_violated`**) immediately refutes safety (`provider_charges = 2`, 6 steps), proving the external assumption is load-bearing!

#### Empirical Comparison: Local Run Rules vs Today's Actual Taut Bounded DPOR vs Finite-State Model Checker

Measured directly on Node `v26.15.1` and Bun `1.4.5` (100% parity; [`data/exp3_node.json`](data/exp3_node.json), [`data/exp3_bun.json`](data/exp3_bun.json)):

| Variant | Local Run Rules (`for run of Payment`) | Actual Taut Bounded DPOR (`_taut_sim.mjs`, 64 scheds) — Safety Only | Actual Taut Bounded DPOR — Naive `assert(Paid)` After 2 Retries | Exhaustive Finite-State Checker (BFS Safety + Tarjan SCC WF Liveness, real `Payment.mjs`) |
|---|---|---|---|---|
| **V0: Shipped Checkout** *(safe, permanent livelock)* | Proved (missed livelock) | Pass (64 scheds; **missed livelock**) | Fails (sched 3, 1 fault) | **Safety: EXHAUSTIVE FINITE-MODEL OK** · **Liveness: REFUTED** (3+3 fair lasso, 142 states, `2.0 ms`) |
| **V1: Naive fresh OpKey** *(double charge, live)* | Proved (**missed double charge**) | **Caught** `DoubleCharge` (sched 8, shrunk to 3 switches) | Fails `NotSettled` (**wrong diagnosis / false liveness fail** on sched 3!) | **Safety: REFUTED** (`DoubleCharge`, 6 steps) · **Liveness: EXHAUSTIVE FINITE-MODEL OK** (210 states, `1.6 ms`) |
| **V2: Non-atomic DB** *(double charge + livelock)* | Proved (**missed both**) | **Caught** `DoubleCharge` (sched 1, shrunk to 4 switches) | **Caught** `DoubleCharge` (sched 1) | **Safety: REFUTED** (`DoubleCharge`, 8 steps) · **Liveness: REFUTED** (fair lasso, 307 states, `2.5 ms`) |
| **V3: Fixed idempotent recovery** *(safe + live)* | Proved | Pass (64 scheds; **bounded**, not exhaustive) | Pass (64 scheds; breaks if 2 faults hit retries!) | **Safety & Liveness: EXHAUSTIVE FINITE-MODEL OK** (136 states, `0.67 ms`) |
| **V4: V3 without `ProviderIdempotentByOpKey`** *(negative control)* | Proved (**missed**) | **Caught** `DoubleCharge` (sched 4, `Timeout` fault) | **Caught** `DoubleCharge` (sched 4) | **Safety: REFUTED** (`DoubleCharge`, 6 steps, 176 states, `0.91 ms`) |

#### Honest Scope Distinction (Never Conflate These Three Evidence Classes!)
- **Bounded traces (Today's Taut DPOR `_taut_sim.mjs`):** Explores up to `maxSchedules` (`64` default) acyclic traces over `Scope.step_read/write` points with single-step fault injection. **Strong at:** catching concrete safety races (`V1`, `V2`, `V4`) in real async code fast. **Misses:** fair infinite livelocks (no global state deduplication, no SCC/lasso search, no fairness — asserting "final Paid" on a bounded retry loop confuses transient fault exhaustion with real livelock, as seen on `V1`!) and races outside `maxSchedules` or unannotated I/O.
- **Exhaustive finite-model result (`finite_model(2 tabs, 1 order, <=1 fault)`):** Exhaustively checks **every** reachable state and **every** fair cycle for that finite instance (`136–307` states in `<3 ms`). Proves absence of bugs *within that topology and fault budget*, **not** for arbitrary $N$ tabs, arbitrary orders, or violated external assumptions.
- **General proof (`proved`):** Universal SMT / inductive proof over unbounded domains (e.g., all `Int`s in `TabState`, all `Flags`/`Intent`s in `Payment`, all single-tab run lengths). Cannot by itself cover multi-process networks or external providers without an inductive global protocol invariant.

#### How to Cover This Economically Across ALL of Taut (Frontend, Backend, Non-UI Workers) Without Rewriting the System Twice

**Everything in our design is language-wide, not frontend-only.** Frontend UI `machine`s (`Checkout.Payment`), backend transactional workflows (`Checkout.Server`), and non-UI workers/services (outbox relays, job queues, cron schedulers, distributed lock coordinators) all expose the same core structure: **pure state transitions + explicit typed effects (`uses { Sql.Db, Http, Queue }`)**.

**Derive the protocol directly from actual Taut code and wiring — declare ONLY the unavoidable external boundary:**
1. **Derived automatically from real code (zero duplicate model):**
   - Every client `machine` (`init`, `on_ui`, `on_server`), every non-UI worker/actor transition (`step`), and every server handler using Taut's `Std.Sql` (executed against an in-memory snapshot-able SQLite/KV test layer!) runs its **actual compiled Taut code** inside the explorer.
   - Effect boundaries (`uses { Http, Sql.Db, Queue }`) and `app`/`remote` wiring already tell the compiler **which messages flow between which actors** — no hand-rewritten TLA+ copy of `Payment.on_ui` or `Server.reserve_or_resume`!
2. **Declared explicitly ONLY for what cannot be derived from your repo's code (because it is external or a scoping choice):**
   - **Topology / finite scope:** e.g. `2 × Checkout.Payment`, `1 × Checkout.Server`, `1 × Order`.
   - **Network & crash model:** standard library presets (`LossyReorderNetwork(faults <= 1)`, `CrashRestartWithDurableSql`).
   - **External dependency assumptions:** e.g. `assume provider_idempotent_by_op_key` (surfaced in `tautc audit` and paired with contract tests against the real provider sandbox).
   - **Fairness (for liveness rules only):** which enabled progress actions are weakly fair (`weak_fairness(CheckStatus, ServerHandle, ProviderDeliver)`).
   - **Counterexample validation:** Any counterexample found under a lightweight DB/stub abstraction is automatically replayed against the real SQLite/runtime stack (as we did in `exp3`) so model drift is impossible to hide.

```taut
-- PROPOSED SYNTAX (language-wide `system` check — works equally for UI+server OR backend worker+queue+DB!)
system CheckoutProtocol {
  actors { tabA: Checkout.Payment, tabB: Checkout.Payment, server: Checkout.Server }
  durable { db: Sql.MemorySnapshot(Checkout.Server.migrations) }
  network { LossyReorder(max_faults: 1) }
  external provider: PaymentProvider assume { idempotent_by_op_key, eventually_responds }
}

rule "no double charge and consistent receipts" for system CheckoutProtocol {
  provider.charges <= 1
    && (tabA is Paid => provider.has_receipt(tabA.receipt))
    && (tabA is Paid && tabB is Paid => tabA.receipt == tabB.receipt)
}

rule "reserved payment eventually settles" for system CheckoutProtocol
  fairness { weak(tabA.CheckStatus, tabB.CheckStatus, server, provider, network.deliver) }
{
  eventually (db.status in { "Accepted", "Refused" } && tabs_settled)
}
```
*(For a non-UI backend service — e.g. `OutboxRelay` + `Postgres` + `WebhookSink` — replace `tabA/tabB` with `worker1: Outbox.Worker, worker2: Outbox.Worker`: exact same `system` construct, zero UI concepts!)*

#### Checkout Test Disposition (Exact Tests Displaced vs Kept)
- **Tests that disappear once `rule`s are proved:**
  - Pure transition & double-submit checks on `Checkout.Payment` directly ([`Checkout.test.ts:1030-1035`](../../../../examples/checkout/test/Checkout.test.ts#L1030-L1035) `PayPressed` in `Uncertain` emits `[]`, `CheckStatus` emits `LookUp`).
  - Direct stale-intent rejection unit tests on `Checkout.Payment.on_server` ([`Checkout.test.ts:1122-1155`](../../../../examples/checkout/test/Checkout.test.ts#L1122-L1155) Scenario 4).
  - Pure `Checkout.Domain` constructor/unwrapper round-trip tests (displaced by synthesized `opaque type` invariants).
- **Tests that MUST stay (protecting boundaries outside the pure proof):**
  - Real SQLite + HTTP + provider integration & two-tab canonical `OpKey` convergence ([`Checkout.test.ts:1095-1119`](../../../../examples/checkout/test/Checkout.test.ts#L1095-L1119) Scenario 3 — validates the external `ProviderIdempotentByOpKey` assumption and real SQLite locking!).
  - Deploy skew (`client_version: 1` vs v2 server, [`Checkout.test.ts:1160+`](../../../../examples/checkout/test/Checkout.test.ts#L1160)), HTTP status/JSON decoding, `Checkout.App.wire_to_server_msg` integration, and Chromium CDP DOM flow.
  - Concrete intent `example`s: pricing `2 × $0.05 @ 10% == $0.11`, `15¢ → 17¢`, `25¢ → 27¢`, and canonical other-tab recovery.

---

## 4. Focused Reproducible Adversarial Experiments (Summary & Falsification Criteria)

All four experiments ran on **both Node `v26.15.1` and Bun `1.4.5`** with **100% verdict parity** (`bash research/verification-review/round2/neon/experiments/run_all.sh`):

| Experiment | Crucial Disputed Assumption Tested | Positive Control | Negative Controls / Adversarial Failures | Result & What Failed |
|---|---|---|---|---|
| **Exp 1 ([`exp1_modularity.mjs`](experiments/exp1_modularity.mjs))** | Can standalone `rule` + return-range cuts replace modular `ensures` without losing scalability or recursion? | `z3_21_relational_summary_cut` (`unsat`, `6.6 ms`); `tautc_21_relational_summary` (`Proved`, `234.8 ms`); `SplitLenOK.shares` (`Proved`) | `z3_21_range_cut_only` (Opus range cut); `z3_21_dag_inline_plus_summary` (inline + summary); `cross_mod_partial_ensures` (Opus §5 trap); `recursive_external_law_no_ih`; `SplitLenBad.shares` (early-stop mutant) | **Opus range cut FAILED** (`sat` / `Refuted`); **inline + summary FAILED** (`unknown`, `51.4 ms`); **stock partial cross-mod `ensures` falsely `Refuted` true `inc_adds_one`**; **stock `tautc` `vcgen.blood:10124` ran `proof law` in pass 0 BEFORE `shares`, falsely refuting true `split_len`!** Proves `summary rule` (explicit cut, topologically ordered after callees) is required. |
| **Exp 2 ([`exp2_failures_vacuity.mjs`](experiments/exp2_failures_vacuity.mjs))** | Can Opus's `rule` (`f(x)?` skips failure) or stock `proof law` soundly check `fails E` and partial reply guards? | Correct `transfer` (passed all modes); `both_guarded` on `apply_reply_guard` (both rules `Proved` in real `tautc`) | `always_fail` (`transfer` always fails); `refuse_exact` (`from <= amt`); `drops_penny`; `unguarded`, `order_only`, `ignore_all` (vacuous), `overstrict_attempt_eq` (breaks 2-tab recovery) | **Stock `proof law` REJECTED `transfer`** (`check_call.blood:10627`: *"Cannot call impure/fallible function"*); **Opus `f(x)?` skip semantics PASSED 2,000/2,000 FALSE GREEN on `always_fail` (`okReached=0`) AND `refuse_exact`!** Proposed outcome `rule` + non-vacuity caught 3/3 `transfer` bugs; paired safety+positive rules on `apply_reply_guard` universally refuted all 4 broken guard variants (`unguarded`, `order_only`, `ignore_all`, `overstrict_attempt_eq`) while proving `both_guarded`! |
| **Exp 3 ([`exp3_tla_checkout.mjs`](experiments/exp3_tla_checkout.mjs))** | What TLA+-class failures do local run rules, actual Taut DPOR (`_taut_sim.mjs`), and a code-driven finite-state model checker catch or miss? | `V3_fixed_idempotent_recovery` (passes Safety + Liveness exhaustively, 136 states, `0.67 ms`) | `V0_shipped_livelock` (confirmed on real SQLite!); `V1_naive_fresh_key`; `V2_nonatomic_db`; `V4_env_idempotency_violated` | Local run rules caught **0/4** multi-actor failures. Actual Taut DPOR caught **3/3** safety races (`V1`, `V2`, `V4`) in 1–8 schedules, **missed `V0` livelock** under safety checks, and **falsely flagged live `V1`** as `NotSettled` when naively asserting final `Paid`. Finite-state checker driving compiled `Payment.mjs` caught **4/4** with exact shortest safety traces & fair lassos in `<3 ms`. |
| **Exp 4 ([`exp4_cost_timing_and_rivals.mjs`](experiments/exp4_cost_timing_and_rivals.mjs))** | End-to-end real-`tautc` cold/warm/incremental timings & token counts vs shipped `L3` and PBT rival | `allProved === true` on all Before/After cold, warm, and incremental 1-line edits | Rival 500,500-state JS loop (reruns every time, misses `count > 1000`) | Real `tautc` Checkout (`Domain`+`Payment`+`guard_reply`) drops `6.54 s → 0.39 s` cold (`16.7×–18.2×`), `6.37 s → 0.36 s` incremental (`17.6×–18.9×`), `402 → 92` VCs; Tabs `107.9 → 80.9 ms` cold; Popover `34.8 → 11.0 ms` cold (0 VCs). |

### What Would Change Our Conclusion (Falsification Conditions)
1. **Drop `summary rule` and keep minimal `ensures` on `abstract`/recursive functions** if a pilot shows authors/agents struggle with `summary rule`'s canonical single-callee syntax restriction or miss which functions act as solver cuts.
2. **Fall back to Types + Property Tests (Design B/D) for behavioral claims** if on real packages/apps the `rule` → Z3 `Unknown` rate forces >40% of intended-`proved` rules down to `check rule` (leaving no net unit tests displaced).
3. **Do not ship `for system` model checking** if deriving snapshot-able DB/effect transitions from real backend/worker code requires more harness glue than writing a direct TLA+/DPOR test, or if state spaces on real multi-order services routinely explode past `<5 s` without manual abstraction.

---

## 5. What I Changed My Mind About, Remaining Disagreements, and First Decision

### What I Changed My Mind About (Neon Round 1 → Round 2)
1. **Popover:** In Round 1 ([`UiKit_Popover.tt`](../../neon/designs/design_c/UiKit_Popover.tt)), I kept `PopoverState`, `PopoverMsg`, 2 laws, and the buggy `on_click`+`on_toggle` wiring. Astra and Opus's Chromium runs proved the duplicate state machine is the bug; uncontrolled native `popover="auto"` needs **zero** client state and **zero** proofs, plus a real browser test.
2. **Transparency & solver cuts:** In Round 1, I assumed stock `tautc` made callees opaque by default and proposed depth-6 transparent unfolding. Reading `vcgen.blood:7582` proved Opus right: `tautc` *already* inlines pure non-recursive callees to depth 6, and `smt.blood:830`'s tree-printing explodes memory (`3^n`) while inlining alone fails Z3 at 21 calls. Fixing DAG printing **and** keeping explicit relational `summary rule` cuts are both mandatory.
3. **Honest timing discipline:** Astra's synthesis rightly called out Round-1 Neon's `42×` (`6.4 s` vs `0.15 s`) comparison as apples-to-oranges (full `tautc` 439 VCs vs 14 handwritten SMT queries) and flagged `M14`'s assigned `Design A = CAUGHT`. Experiment 4 fixes this with **real `tautc` end-to-end cold, warm, and incremental measurements** on comparable `.tt` files.
4. **Role of `tautc diff`:** In Round 1, I leaned too hard on `tautc diff` auto-approval. Equivalence preserves a wrong baseline forever and returns `Unknown` on nonlinear/recursive code; it belongs in **shadow / review-aid mode**, never replacing independent `rule`s + `example`s.
5. **Machine run rules & multi-actor liveness:** Opus's `for run of` tag-graph induction caught multi-step double-submit bugs (`Declined -> PayPressed -> Submit`) that per-step rules miss — AND the TLA+ question revealed that even `for run of` misses multi-actor safety/liveness across tabs + server + provider (catching the live `Checkout` livelock!).

### Remaining Disagreements
- **With Astra (keeping optional `ensures` + explicit determinacy):** Determinacy (`@complete`) only existed because `audit --diff` compared contracts without looking at bodies; keeping it preserves the exact duplication incentive we want to remove. And keeping a separate `ensures` alongside `rule` splits behavioral claims across two constructs (guaranteeing agents will duplicate or misuse them, just as `proof law` went unused `0` times beside `ensures`). Use ONE `rule` construct with an explicit `summary rule` modifier only where a modular cut or recursive IH is genuinely needed.
- **With Opus (deleting all relational summaries, `f(x)?` skip-on-fail, silent `proved -> tested` fallback):** Experiments 1 and 2 falsified all three. Return-range cuts fail on relational chains (`chain-21`); `f(x)? => true` gives 2,000/2,000 false greens on `always_fail` and `refuse_exact`; silent degradation from proof to testing prevents safely retiring pure unit tests.

### The First Implementation Decision (Do This Before Any Syntax Migration)
1. **Fix four concrete compiler defects immediately** (high-value regardless of surface syntax):
   - DAG `let`/`define-const` sharing in [`smt.blood:830`](../../../../compiler/pkg/taut_verify/src/smt.blood#L830) + hard compiler memory cap beside `--rlimit`.
   - Fix [`vcgen.blood:10124`](../../../../compiler/pkg/taut_verify/src/vcgen.blood#L10124) so `proof law` runs **after** regular/recursive functions in topological order, and **replay every solver `SAT` before reporting `Refuted`**.
   - Emit `f$checked` on effectful/unproved calls to `requires`-guarded pure functions (closing the live `Checkout.Server` → `Pricing.total` soundness hole) and erase `proof fn`s from emitted JS.
   - Remove the `LevelNotL3` and `UnderdeterminedBodyChange` self-diff blocks in [`audit_diff.blood:813, 864`](../../../../compiler/pkg/taut_verify/src/audit_diff.blood#L813), and run **shadow pure-refactor equivalence** alongside `audit --diff`.
2. **Ship the smallest vertical slice of the new surface on Checkout + Tabs:**
   - Lift pure `uses {} fails E` calls into `rule` (`check_call.blood:10627`) with mandatory non-vacuity, add fail-closed `rule` / `check rule` / `summary rule` / `example` + `taut.lock`, and test whether proving Tabs (`2` rules) and Checkout (`Payment` + `guard_reply`, `6` rules + `for run of`) actually lets us **delete** the overlapping pure unit tests with `<100 ms` incremental feedback.
   - In parallel, fix the live **Popover** double-toggle and **Checkout `ReconcileExisting` livelock** (`V3`), and validate the code-driven `system` explorer on `Checkout` + one non-UI backend worker (`Local.Outbox` or `Std.Durable`).
