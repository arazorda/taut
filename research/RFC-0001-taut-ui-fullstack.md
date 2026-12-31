# RFC-0001: Next-Gen Taut Native UI & Full-Stack Architecture

> **Status:** Ratified Architectural RFC (Decisions D1–D6 Ratified — Native-First UI, React Frozen)
> **Repository Baseline:** `51a6f79` (`SPEC.md` v3.3 Frozen Baseline + [`compiler/SPEC_V3_4_DRAFT.md`](../compiler/SPEC_V3_4_DRAFT.md) + [`compiler/PHASE6_PLAN.md`](../compiler/PHASE6_PLAN.md) + [`compiler/PHASE6A_REPORT.md`](../compiler/PHASE6A_REPORT.md); coordinating with active Phase 6B/6C/6F Wave 2 landing in [Effect vs Taut examples](t3-thread://v2/638f9825-df66-4e14-8471-71f821f1aefb/a6dffb37-4df0-47bc-8542-e1ee9d4e2992))
> **Scope:** Native-first Taut UI & Full-Stack Framework covering **pure client-side applications** (SPAs, static hosts, PWAs, desktop webviews, embedded widgets) and **full-stack applications** (SSR, streaming, RPC, durable recovery) with **`0 B` React**.
> **Evidence & Review Provenance:** Synthesized from a 20-agent web/PL/browser/security research sweep and reconciled across three independent adversarial reviews ([Neon XHigh](t3-thread://v2/638f9825-df66-4e14-8471-71f821f1aefb/thread:delegated-task:command%3Amcp%3Ae637e3ef-dc6c-47b4-bc46-59be77fa5e73%3Adelegate-task%3Ataut-ui-review-neon-xhigh-1), [Opus 5.6 High](t3-thread://v2/638f9825-df66-4e14-8471-71f821f1aefb/thread:delegated-task:command%3Amcp%3Ae637e3ef-dc6c-47b4-bc46-59be77fa5e73%3Adelegate-task%3Ataut-ui-review-opus56-high-1), and [Astra 6.3 XHigh](t3-thread://v2/638f9825-df66-4e14-8471-71f821f1aefb/thread:delegated-task:command%3Amcp%3Ae637e3ef-dc6c-47b4-bc46-59be77fa5e73%3Adelegate-task%3Ataut-ui-review-astra63-xhigh-1)), including live compiler and runtime probes against `HEAD` (`a8a3bcf`).

---

## 1. Executive Summary & Central Product Promise

Taut’s thesis ([`VISION.md`](../VISION.md), [`SPEC.md`](../SPEC.md) §1.1) is **not** to accumulate every runtime workaround invented to compensate for JavaScript’s missing guarantees (`'use client'`, `'use server'`, `'use cache'`, Qwik `$` closures, `NotReadyError` throws, `taintObjectReference`, `createSelector`, `useSyncExternalStore`, `AbortController` refs). Its thesis is **“Less is more” / “AI Writes, Human Audits”**:

> **The Central Product Promise:** Give an AI agent permission to replace an entire user interface. Give a human reviewer enough mechanical evidence to determine, in **five minutes**, whether the change altered what a customer pays, which actions are permitted, or what happens after a network timeout.

That single promise works identically for:
1. A **pure client-side SPA, PWA, desktop webview, or embedded widget** talking to an existing REST/GraphQL backend (`tautc init --template spa`, `Std.Http`, `pub export widget`).
2. A **full-stack Taut application** with typed HTTP/SSE routes, Direct Block-DOM, direct-bytes SSR, per-boundary streaming, and deterministic recovery (`pub export app`, `remote fn`).
3. A **headless verified core** embedded into any external host app (`pub export machine` or standards-based Custom Element `pub export widget`).

To beat existing frameworks on **safety, readability, startup size, and DOM performance simultaneously**, Taut bets on **five structural properties** that unconstrained JS/TS frameworks cannot retrofit:
1. **One pure, split-channel `Machine`** (`UiMsg` vs. `ServerMsg`) with one deterministic transition/command contract across every adapter and simulator.
2. **One checked `View(UiMsg)` IR** lowering to **three differentially-tested backends** (Test-Only Pure VNode Oracle, Compiled Direct Block-DOM, Direct-Bytes HTML SSR) with static `(state, msg)` field read/write analysis and **`0 B` React**.
3. **Single-declaration Rule Continuity** (`pub domain Usd = Decimal53(2) in ...` driving form inputs, wire `Schema`, OpenAPI, server validation, and L3 Z3 arithmetic proofs).
4. **Unified Performance & Audit Analysis (The Interaction Table)** — the exact same static `(state, msg)` dependency analysis that drives Block-DOM patching and bundle splitting also generates human-readable **Action-to-Outcome Decision Explanations** and **Inhabitation Filmstrips** in `tautc audit --diff`.
5. **Interrupted-Execution & Deploy-Skew Simulation (`tautc test --sim --dpor --shrink`)** — systematically testing timeouts after server commit, tab reloads, concurrent tabs, account switches, and previous-client-vs.-new-server deploy skew before shipping.

---

## 2. Ground-Truth Baseline & P0 Blockers at `a8a3bcf`

Before building any new UI renderer or full-stack layer, this RFC anchors itself in what `HEAD` (`a8a3bcf`) actually does today.

### 2.1 What Has Already Landed (Phase 6A & 6B-c99)
Per [`compiler/PHASE6A_REPORT.md`](../compiler/PHASE6A_REPORT.md):
- **Single canonical intrinsic registry** (`taut_core/src/intrinsics.blood`, 70 entries, separated `KernelAxiom | CollectionLemma | Uninterpreted` trust tiers).
- **TOCTOU-free hash-pinned sidecar** (`std/<sha256>/`) with `std_sha256` pinned in `taut.contracts.lock`.
- **Shared `TypeEnv` `DefId` reachability pruning** (`reachability.blood`) wired into `taut_js` and `taut_c`.
- **Capability operations, `CapInfo.realm_mask`, `Host`, `Scope.on_exit`, `Scope(r)` scoped layers with region tainting, and rank-1 effect rows** (`SPEC_V3_4_DRAFT.md` §A–§B).
- **Per-module FP#7 proof cache (`TMI_VERSION = 6`)** storing full `FnVerifyReport`s (`11` hits / `1` miss on a 12-module single-file edit).
- **End-to-end `<Type>.schema` and decode-only `ConfigSchema(T)`** (`SPEC_V3_4_DRAFT.md` §E.3).
- **Phase 6 binary caps:** `<= 8.00 MiB` (`8,388,608 B`) for `--opt s --lto thin` (recommended distribution build) and `<= 12.00 MiB` (`12,582,912 B`) for `--opt 3 --lto thin`, strictly libc-only.
- **Native C99 (`taut_c`):** Pure decision cores + generic structs/ADTs + recursive Perceus RC with iterative drop. Explicitly refuses `uses` capabilities, `Async`, `view`, `machine`, `remote fn`, and `app`.

### 2.2 Seven P0 Blockers Verified on `HEAD` `a8a3bcf` (Must Close in Gate 0 / Gate 1)

| # | Defect Verified on `a8a3bcf` | Location / Evidence | Required Fix |
|---|---|---|---|
| **P0-1** | **Imported-helper false-proof soundness gate** | [`vcgen.blood:2480,3419`](../compiler/pkg/taut_verify/src/vcgen.blood), [`PLAN.md`](../research/taut-literature/PLAN.md) | Lock down the full original imported/local fold matrix, distinct captures, multiple folds, warm/cold/CI agreement, and `round: HalfEven` readable call-site proofs before authorizing any proof-dependent UI optimizations. |
| **P0-2** | **Flagship checkout allows forged confirmation & double-charges while `Proved`** | [`Checkout/Machine.tt:21`](../compiler/tests/phase3b_cores/checkout_ui/src/Checkout/Machine.tt#L21), [`ast.blood:560`](../compiler/pkg/taut_syntax/src/ast.blood#L560) | `MachineDecl` still holds a single `msg_ty` (leaving a hole in `SPEC_V3_4_DRAFT.md` §D). `Checkout/View.tt` currently typechecks `on_click: SubmitSucceeded("RCPT-FAKE")`, and `Ready → PayPressed → Submitting → SubmitFailed → Ambiguous → Reset → Ready → PayPressed` emits `SendPayment` twice with no `OpKey`. Split `MachineDecl` into `ui_msg` + `server_msg`, separate `Declined` from `Uncertain`, require `OpKey` on any command reaching `NonIdempotent`, and replace the checkout fixture. |
| **P0-3** | **Controller vs. exported machine command reordering, per-dispatch `deepEq`, and `keyedList` key-equality bug** | [`_taut_ui.mjs`](../std/runtime/_taut_ui.mjs), [`emit_machine.blood:443`](../compiler/pkg/taut_js/src/emit_machine.blood) | In `_taut_ui.mjs`, releasing the dispatch guard before subscriber notification causes nested dispatch `B` to run `perform B` **before** `perform A` (`emit_machine.blood` preserves order). `_taut_ui.mjs` also starts reads before `start()` when `autoStart: false`, runs full-state `deepEq` on every dispatch, and `keyedList`'s `rS` key hashing treats structurally equal objects differently depending on internal reference sharing (`deepEq == true` while `keyedList` accepts both). Unify onto one canonical transition executor (§4.2) and `Eq`-consistent key canonicalization. |
| **P0-4** | **Equal-deadline DPOR coverage blind spot** | [`_taut_sim.mjs:26`](../std/runtime/_taut_sim.mjs) | Probed on Node 26.15.1 & Bun 1.4.5: concurrent reservation race detected `20/20` without sleep, **`0/20` (1 schedule explored)** when both fibers sleep `10 ms` because the scheduler drains one timer before returning to runnable work. Specify simultaneous-wakeup tie-breaking and compare DPOR against exhaustive small models. |
| **P0-5** | **Sidecar manifest drift, binary size overrun, client-realm stdlib gap & missing `[dependencies]`** | [`std/manifest.json`](../std/manifest.json), [`Std/Clock.tt`](../std/Std/Clock.tt), [`Std/Random.tt`](../std/Std/Random.tt), [`manifest.blood:352`](../compiler/pkg/taut_driver/src/manifest.blood) | Multi-root stdlib sidecar resolution (`51a6f79`) and Wave 2 `std/manifest.json` + `PINNED_STD_SHA256` regeneration are already in flight in [Effect vs Taut examples](t3-thread://v2/638f9825-df66-4e14-8471-71f821f1aefb/a6dffb37-4df0-47bc-8542-e1ee9d4e2992). Remaining items post-6B/6C: verify `Std.Clock`/`Std.Random`/`Std.Stream` split shared interfaces from server/client providers so `realm client` can import them; reclaim `--opt s <= 8.00 MiB`; add versioned `[dependencies]` to `taut.toml`. |
| **P0-6** | **HTML5 parser-repair bugs, missing elements/events, and duplicated element tables** | [`check_view.blood:39-178`](../compiler/pkg/taut_typecheck/src/check_view.blood#L39-L178), [`emit_view.blood:7`](../compiler/pkg/taut_js/src/emit_view.blood#L7), [`witness.blood:24`](../compiler/pkg/taut_audit/src/witness.blood#L24) | `check_view.blood` currently accepts `table > tr` (triggers browser implicit `<tbody>`!), `textarea > strong` (invalid RCDATA), `select > div`, typoed attributes (`clas: "x"`), and unlabelled inputs; bans `form(action:)` and rejects payload-less `on_submit: Sent`; lacks pointer events, `<canvas>`, `<svg>`, `<dialog>`, `<details>`, `<summary>`, `<fieldset>`, `<legend>`, `<optgroup>`, `<tfoot>`, `<progress>`, `<meter>`, `<time>`. Unify into **one closed declarative element registry** (§7.1). |
| **P0-7** | **Function-name role checks, RPC global reviver, and driver audit exit-code split** | [`check_module.blood:2980`](../compiler/pkg/taut_typecheck/src/check_module.blood), [`_taut_rpc.mjs`](../std/runtime/_taut_rpc.mjs), [`main.blood:159`](../compiler/pkg/taut_driver/src/main.blood) | Replace brittle function-name checks (`load`/`perform`) with `app` role binding; remove `_taut_rpc.mjs`'s global `__taut_bigint` reviver (sentinel spoofing) while keeping **lexeme-preserving bounded parsing** (never plain `JSON.parse`, which silently converts `"9007199254740991.4"` into safe integer `9007199254740991`!); ensure `tautc audit --diff` wire-incompatibility findings always govern the final approval verdict and process exit code. |

---

## 3. Architectural Triage & Resolution of Hidden Contradictions

Our initial 20-agent research sweep surfaced powerful techniques across modern frameworks, but the 3-model adversarial review exposed **12 structural contradictions** when naively combined. Every cut below protects Taut’s `<= 10k` core + `<= 2.5k` UI spec budget and compiler simplicity.

### 3.1 Contradictions Resolved

1. **Qwik 2.0 tail-of-stream VMap vs. Out-of-Order Streaming PPR:** Tail metadata arrives *after* the slowest deferred hole (deadlocking clicks in the static shell for seconds), and OOO DOM swaps shift document-wide node indices before tail metadata arrives. **Resolution:** Cut document-wide tail VMaps completely. Every resumable/streaming boundary ships its own **boundary-relative resume record** flushed alongside that boundary (shell record flushed before any hole).
2. **Streaming hole HTML vs. a client model that already moved on ($S_0 \to S_1$):** If a user clicks before a late SSR hole lands, raw HTML rendered from $S_0$ is stale. **Resolution:** Every streaming hole delivers a **`ServerMsg` + optional HTML**. The `ServerMsg` *always* runs through the machine; the streamed HTML is adopted **only if** the fields read by that region remain unchanged, otherwise the client renders it. *(Honest corollary: “zero double data” does not hold for interactive streaming holes.)*
3. **CDN-cached static PPR shells vs. per-request CSP nonces:** Immutable CDN-cached shell bytes cannot embed a fresh per-request CSP nonce (CSP Level 3 requires unique nonces per response). **Resolution:** Use **one constant, SHA-256 hash-allowed bootstrap observer script** that watches inert `<template>` fragments and swaps each when its end marker arrives — **streamed holes carry zero inline `<script>` tags**.
4. **Pure immutable TEA `view(state)` vs. Tier-B `alien-signals` reactive graph:** Introducing a second reactive graph creates competing sources of truth, update orders, and ownership semantics, while Taut’s immutable `{ ..state, x: y }` already yields O(1) reference equality (`prev.x === next.x`) via structural sharing. **Resolution:** **Cut `alien-signals` completely.** Use pure immutable state + static `(state, msg)` field read/write dependency masks + O(1) `===` cutoffs + compiler-hoisted O(1) key selectors.
5. **`View(Never)` ≠ static, zero-JS, publicly cacheable HTML:** `Never` proves only *event reachability* (the subtree emits no messages). A user-specific invoice or live exchange rate can be `View(Never)`. **Resolution:** Track three orthogonal compiler properties internally: **(a) event reachability**, **(b) update reachability**, and **(c) data provenance**.
6. **Update write-set analysis is insufficient for resume-state pruning:** An immutable `currency` or `account_id` never written by `update` may still be required by a future `match` branch, newly added list row, or button command. **Resolution:** Prune resume state only via sound **future observability** across *all* `app` roles (`on_ui`, `on_server`, `view`, `needs`, `subscriptions`, `on_defect`, persistence, contracts) — **start conservative (full state)** and prune only when provably observationally equivalent.
7. **`NoCache` effect blacklist fails open — and closures leak ambient data:** A pure closure `cache_public(fn() => greeting(name))` can capture `name` read earlier from `Session`! **Resolution:** Cut `NoCache` blacklists. Public caching requires a **named pure function with an explicit public cache input schema** (no arbitrary captured environments), `http GET`, `auth public`, and capability whitelist `uses ⊆ { Async, PublicRead }`. Authenticated responses default to private.
8. **Type-level `Cap(Principal, Resource, Action)` vs. Taut’s zero-type-level-programming rule (`SPEC.md` §1.4):** Encoding a specific `order_id` or action string in type parameters requires dependent/type-level machinery. **Resolution:** Use ordinary server-only **`opaque type AuthorizedOrder = Order`** / **`opaque type OrderWritePermit`** constructed solely in an audited policy module (zero wire decoder), checked by L3 contracts (`permit.order_id == order.id`), and re-verified on DB commit.
9. **Optimistic rebase vs. `in_flight == 0` suppression & universal commutativity:** Suppressing invalidation until `in_flight == 0` starves refreshes under continuous editing; requiring universal commutativity (`SetTitle`, `SetQty(2)` vs. `SetQty(5)`) is false for ordinary apps; rebasing without a per-client acknowledgement watermark double-applies already-committed ops. **Resolution:** Cut `in_flight == 0` suppression and commutativity proofs. Use deterministic ordered replay `visible = replay(base, unacked_ops)` keyed by a per-client sequence watermark (`OpKey = (install_id, seq)`), with Z3 proving **per-step totality & invariant preservation** and DPOR falsifying interleavings.
10. **Mid-reconcile yielding (`scheduler.yield()` mid-patch):** An input event arriving between yield slices observes a half-patched DOM. **Resolution:** Keep `update` + DOM patch synchronous and atomic; handle 10k+ row views with list virtualization.
11. **“One `Machine`, 4 transparent modes” (including C99 Server-Live HTTP/2 SSE):** Switching a machine between Client-Resumable and Server-Live changes trust boundaries (`realm`), latency (120 ms RTT on keystrokes), offline behavior, and per-user server RAM; `taut_c` intentionally rejects effectful/UI code. **Resolution:** **Cut C99 Server-Live and C99 HTTP/2 hosting.** Run servers on JS Fetch hosts (Bun, Node, Workers, Durable Objects); repurpose `taut_c` optionally as **`--wasm`** for pure verified client-side compute cores.
12. **Uncontrolled DOM forms vs. pure `view(state)`:** Silently pretending uncontrolled inputs are pure TEA creates split state ownership on `Reset` and validation. **Resolution:** Explicitly define **Draft fields** (default: browser owns editing buffer, composition, and caret; machine receives `RawForm` on submit and resets explicitly via revision key) vs. **Model fields** (revision-aware controlled reconciliation preserving caret and WebKit IME composition).

### 3.2 Ruthless Scope Triage

| Verdict | Architectural Items |
|---|---|
| **CUT** | Qwik 2.0 tail-of-stream VMap; Tier-B `alien-signals`; C99 Server-Live HTTP/2 SSE & transparent 4-mode `Machine`; built-in DBSP/ZQL IVM engine; Z3 mutator commutativity proofs; Z3 proofs modeling native `<dialog>`/popover focus behavior; `NoCache` effect blacklists; type-level `Cap(P, R, A)`; mid-patch `scheduler.yield()`; overbroad “CVE-proof” / “Z3 proves liveness” claims. |
| **DERIVE / SIMPLIFY** | Public cacheability derived from named pure fn + explicit public input schema + `GET` + `auth public` + `uses ⊆ { Async, PublicRead }`. Speculation allowed only when `!Write` ∧ `!NonIdempotent` ∧ explicit route opt-in. CSRF already enforced by `SPEC_V3_4_DRAFT.md` §C.4. Spinner delay defaults to CSS `transition-delay` / `animation-delay` (`0 B` JS) with optional controllable-clock presentation policy. `RevealGroup` simplifies to one `together` option. `CacheSeed` vs. `Placeholder` simplifies to an explicit `stale` / `placeholder` tag on `Resource`. |
| **MOVE TO PACKAGES** | Optional future React / Solid / Vue adapters (React 19 frozen, ignored for active core work); `taut-ui-kit` (Baseline overlays + pure widget statecharts); `taut-local` (`SharedWorker` / `navigator.locks` / `opfs-sahpool` SQLite / offline sync); `taut-db-*` / `taut-edge-*` vendor adapters (`CausalToken`, `103 Early Hints`, `Use-As-Dictionary`, CDN tags); OpenAPI / GraphQL code generators; Canvas/WebGL engines; DevTools UI & MCP server; optional `tautc build --wasm`. |
| **NON-NEGOTIABLE CORE** | Split `UiMsg` / `ServerMsg` `machine` + unified 6-step transition contract; `app` role binding + exhaustive `Std.Http` client (`foreign remote fn` deferred unless earned); closed declarative HTML/SVG element registry; One View IR → three differentially-tested backends (Test-Only Pure VNode Oracle, Direct Block-DOM, Direct-Bytes SSR — `0 B` React); static `(state, msg)` read/write **Interaction Table** + **End-to-End Decision Explanations** + **Inhabitation Filmstrips**; uncertain writes with mandatory `OpKey`; `Scope(r)` cancellation & lexeme-preserving closed codecs; **Interrupted-Execution & Deploy-Skew DPOR Simulation**; auditable browser `--cost` explanations; `taut.toml [dependencies]`. |

---

## 4. The Unified Execution Contract: Pure Split-Channel Machines & Authority

### 4.1 Closing the `MachineDecl` Split (`UiMsg` vs. `ServerMsg`)
Amend [`ast.blood:560`](../compiler/pkg/taut_syntax/src/ast.blood#L560) and [`SPEC_V3_4_DRAFT.md`](../compiler/SPEC_V3_4_DRAFT.md) §D so a `machine` declares two distinct message channels and pure handlers:

```taut
pub machine Checkout {
  state: State,
  flags: Flags,           -- optional; defaults to Unit; must be <Flags>.schema-eligible
  ui_msg: UiMsg,
  server_msg: ServerMsg,  -- use `Never` for pure local-only machines (omits `on_server`)
  cmd: Cmd,               -- use `Never` for command-free machines (omits interpreter)
  init: init,             -- fn(Flags) -> (State, Array(Cmd)) uses {} fails {}
  on_ui: request,         -- fn(State, UiMsg) -> (State, Array(Cmd)) uses {} fails {}
  on_server: receive,     -- fn(State, ServerMsg) -> (State, Array(Cmd)) uses {} fails {}
}
```

- **Channel authority:** `view(state) -> View(UiMsg)` structurally **cannot construct or emit `ServerMsg`**. The public host/controller API exposes only `dispatch(UiMsg)`, `subscribe(listener)`, `getSnapshot()`, and `destroy()`. The internal `ServerMsg` settlement entrypoint is private to the audited runtime interpreter.
- **Narrow adapter authority (beyond a flat `ServerMsg`):** Even inside `perform`/`on_defect`, a defect handler should not be able to fabricate a `Receipt` — use narrow nominal result types (e.g., `Accepted(Receipt)` requires a schema-decoded server response, while `on_defect` returns only `Uncertain` carrying the same `OpKey`).
- **Role-based checking (removing function-name heuristics):** Remove [`check_module.blood:2980`](../compiler/pkg/taut_typecheck/src/check_module.blood)'s name-based checks (`load`/`perform`); apply `!Write`, `!NonIdempotent`, and outward `fails {}` strictly to whichever functions are bound into `app`'s `load`, `perform`, `subscriptions`, and `on_defect` roles.

### 4.2 One Observable Transition Contract (All Adapters + Simulator)
To eliminate the command-reordering bug reproduced between `_taut_ui.mjs` and `emit_machine.blood`, **every** adapter (Direct Block-DOM, Web Component, `--sim`, and any optional future host adapter) obeys one exact 6-step contract:
1. Validate and enqueue incoming `UiMsg` or `ServerMsg` (rejecting inputs before `start()` or after `destroy()`).
2. Run pure `on_ui(state, msg)` or `on_server(state, msg)` to compute `(next_state, ordered_cmds)`.
3. Commit the new immutable state revision (`rev + 1`) and append `ordered_cmds` to the committed command queue atomically **while holding the dispatch guard**.
4. Reconcile pure `needs(next_state)` and `subscriptions(next_state)` (retiring superseded epochs **before** calling `Scope(r)` abort).
5. Notify view/external observers **without allowing any re-entrant dispatch to overtake the already-committed command sequence**.
6. Start eligible commands in committed FIFO order (completion remains asynchronous; ordering dependencies belong in the machine state).
- **Zero full-state `deepEq` per dispatch:** Track state change via immutable reference inequality (`next_state !== prev_state`) plus per-field dependency masks from static analysis (§7.2).

### 4.3 Five Distinct Identities (Never Conflate)

| Identity | Purpose | Lifetime |
|---|---|---|
| **Read Key** | Which semantic resource is requested (`Order(id)`) | Logical entity |
| **Generation** | Which read attempt may publish to presentation (defeats A→B→A races) | Single `needs` cycle |
| **Operation ID (`OpKey`)** | Durable business intent `(install_id, seq)` for idempotent writes & rebase acknowledgement | Survives unmount, timeout & reload |
| **Revision** | Authoritative server state version / monotonic stream sequence | Server + `(source_id, instance_id)` |
| **Scope (`Scope(r)`)** | Which local tasks, fetches, listeners & handles must be torn down | Lexical / mount lifetime |

> **Rule:** Canceling a `Scope(r)` cancels the local HTTP request; it **never** undoes an external server write. A payment’s persisted `Uncertain(intent)` must survive `Scope(r)` teardown and page reload.

---

## 5. Async UI, Loading States, Optimistic Rebase & Consistency

### 5.1 Hold-by-Default `Resource` (Stdlib `.tt`, Zero Hidden Throws)

```taut
module Std.Ui.Resource
level L3
realm shared

pub type Refresh(e) =
  | Idle
  | Refreshing
  | RefreshFailed(e)

pub type Resource(a, e) =
  | Loading
  | Available { value: a, refresh: Refresh(e) }
  | Unavailable(e)
```

- **Hold committed data by default:** Refreshing an `Available` resource keeps `value` visible while flipping `refresh: Refreshing` (Solid `isPending` / Svelte `$effect.pending()` semantics with zero `NotReadyError` exceptions and zero spinner flash).
- **Security exception (mandatory):** When **principal, tenant, or authorization scope changes**, protected resources, projections, and subscriptions **must flush immediately** — never hold the previous user’s data on screen while a new user’s fetch is pending.
- **Timing belongs in presentation, not the data ADT:** Default anti-flicker hysteresis uses CSS (`transition-delay: 250ms` + `@starting-style` = `0 B` JS), with an optional stdlib timer policy using `Std.Clock` (testable under virtual time in `--sim`) when a DOM fallback must unmount cleanly.
- **Seeding vs. presentation placeholder:** Keep cache seeds (`CacheSeed` carrying `updated_at`) distinct from presentation placeholders (`stale: Bool` / `Placeholder(a)`) so pagination placeholders never poison cache freshness.
- **Coordinated reveal:** Provide one simple `Reveal.together` boundary option + geometry-locked skeleton helpers (`width`/`height`/`aspect_ratio`).
- **Held navigation (`Router.unsettled`):** Track independent `displayed: Route` and `requested: Option(Route)`. Safety law (L3-provable): *no superseded reply replaces the active navigation, and every terminal reply (`Succeeded | Denied | Missing | Failed | TimedOut`) leaves the held state.*

### 5.2 Uncertain Writes & Pure Layered Optimistic Rebase

1. **Mandatory `OpKey` lint:** Any `Cmd` variant whose `perform` path invokes a `NonIdempotent` operation **must carry an `OpKey`** (`(install_id, seq)`, where `install_id` enters via validated `Flags`, keeping key generation 100% pure and replayable in `--sim`!).
2. **4-way write outcomes:** Always distinguish `Pending`, `Accepted(T)`, `Refused(E)` (definite domain rejection — safe to generate `OpKey.next(attempt)`), and `Uncertain` (timeout/504/dropped connection — **must keep the exact `OpKey` & payload** and route through reconciliation).
3. **Pure Rebase Stack (`Std.Ui.Pending`):**
   ```text
   visible = Pending.over(base: authoritative_base, ops: unacked_ops, apply: apply_op)
   ```
   - `authoritative_base` carries the server’s **last acknowledged client sequence number** (`ack_seq`) so ops already reflected in the server snapshot are dropped and **never double-applied**.
   - **No `in_flight == 0` invalidation suppression** (avoids starving background refreshes) and **no commutativity proof requirement**. Each `apply_op` step is Z3-checked for **totality and invariant preservation**; each replay explicitly returns `Applied | Superseded | Conflict | Invalidated`.
   - For payments, optimistic UI may express only **payment requested** (`Sending`); `Paid` always requires validated server confirmation.
4. **Single-flight mutations & causal read-after-write:**
   - Mutations may return refreshed query payloads alongside the mutation receipt in 1 HTTP RTT.
   - Instead of comparing raw vendor tokens (`Bookmark`/`TxId`/`LSN`) as integers, expose an abstract server capability op `ReadModel.load_after(position: CommittedPos, deadline: Duration) -> ReadOutcome(a)` bound to `(source_id, restart_epoch)` whose provider (Postgres `WAIT FOR LSN`, D1 Sessions, LiteFS TXID) returns `Fresh(a) | Unavailable | TimedOut`.
5. **Speculative prefetching:** Authorized **only** when four independent conditions hold: (1) resolved route `uses` excludes both `Write` and `NonIdempotent`, (2) route explicitly opts into speculation (`speculate: true`), (3) request identity & cache scope match, and (4) runtime budget allows it. Client effects automatically defer while `document.prerendering == true`.

---

## 6. First-Class Pure Client-Side Applications (Zero Server Tax)

A pure client-side app (static-hosted SPA on S3/Cloudflare Pages/GitHub Pages, PWA, Tauri/Electron desktop webview, or embedded widget) must pay **zero bytes and zero conceptual overhead** for SSR, streaming, `remote fn` servers, or React.

### 6.1 `tautc init --template spa` & Honest Client Size Budgets
```sh
tautc init tasks --template spa
cd tasks
tautc check && tautc test && tautc build --spa --opt --sourcemap --out dist
```
Emits a real `index.html`, ordinary CSS, and static hashed ESM chunks deployable anywhere. Because `app` is a closed world, `--spa` drops unused internal ESM facades (validating strictly at real untrusted boundaries: DOM events, storage, network, flags, foreign callbacks) and prunes all SSR/server/RPC code via `reachability.blood`.

| Benchmark Fixture (All Required Browser JS, Gzip Level 9) | Target Initial JS Budget |
|---|---:|
| Public static HTML with native links (`View(Never)`, no client updates) | **`0 B`** |
| Self-contained interactive widget (`pub export widget`) | **`<= 3–4 KiB`** |
| Two-route local SPA with history & keyed list interaction | **`<= 5 KiB`** |
| Client SPA over existing REST API (`Http` + schemas + cancellation + forms) | **`<= 8–12 KiB`** |
| Full-stack starter with typed RPC, forms & routing | **`<= 15 KiB`** |

*(Measured baseline at `a8a3bcf` for reference: current `ui` template counter is `3,576 B` gz without a DOM renderer and **`73,484 B` gz with React** — React alone accounts for `65,600 B`.)*

### 6.2 Talking to Existing Non-Taut Backends: Exhaustive `Std.Http` First (`foreign remote fn` Deferred)
Per **Decision D4**, pure client-side Taut SPAs talk to existing Go, Rust, Python, Rails, or Stripe backends through an exhaustive, zero-rejected-Promise **`Std.Http` client** (plus optional `import-openapi` / GraphQL codegen packages). This spends zero new language syntax and avoids pretending an unverified external server obeys Taut’s `auth`/`idempotent` server contracts:

```taut
-- src/Tasks/Api.tt (pure client SPA talking to an existing REST backend via Std.Http)
module Tasks.Api
level L1
realm client

import Std.Http
import Tasks.Domain

pub error TaskApiError =
  | ServiceDown
  | TaskGone

pub fn list_tasks() -> Array(Task)
  fails { Http.Error(TaskApiError) }
  uses  { Async, TasksHttp }
= Http.get(
  client: TasksHttp,
  url: Url.parse_literal("/v1/tasks"),
  decode: Array.schema(Task.schema),
  status_err: fn(code) => if code == 503 { Some(ServiceDown) } else { None },
  timeout: 5_seconds,
).await?

pub fn rename_task(id: TaskId, title: Title, key: OpKey) -> Task
  fails { Http.Error(TaskApiError) }
  uses  { Async, TasksHttp, Write }
= Http.patch(
  client: TasksHttp,
  url: Routes.task_url(id: id),
  body: RenameBody { title: title }.schema_encode(),
  idempotency_key: Some(key),
  decode: Task.schema,
  status_err: fn(code) => if code == 404 { Some(TaskGone) } else { None },
  timeout: 5_seconds,
).await?
```

*(If real Gate 1 SPA ergonomics later justify declarative sugar, `foreign remote fn` may be added as a client-stub shorthand recorded strictly under `Assumed` TCB in `taut.contracts.lock`.)*

```taut
-- src/Tasks/Machine.tt (L3 pure optimistic rebase with OpKey sequence watermark)
module Tasks.Machine
level L3
realm shared

import Std.Ui.Pending
import Std.Ui.Resource
import Tasks.Api
import Tasks.Domain

pub struct State {
  tasks: Resource(Array(Task), Http.Error(Api.TaskApiError)),
  renames: Pending.Stack(Rename),
  selected_id: Option(TaskId),
}

-- What the person sees: authoritative server list with unacknowledged renames replayed on top
pub fn visible_tasks(state: State) -> Array(Task) =
  Pending.over(state.renames, base: Resource.value_or(state.tasks, []), apply: rename_in)

pub fn on_ui(state: State, msg: UiMsg) -> (State, Array(Cmd)) = match msg {
  SelectTask { id } => (State { ..state, selected_id: Some(id) }, []),
  TitleSubmitted { id, title } => {
    let (renames, key) = Pending.add(state.renames, Rename { id: id, title: title })
    (State { ..state, renames: renames }, [SaveRename { id: id, title: title, key: key }])
  },
}

pub fn on_server(state: State, reply: ServerMsg) -> (State, Array(Cmd)) = match reply {
  TasksLoaded { tasks, ack_seq } => (
    State {
      ..state,
      tasks: Resource.available(tasks),
      renames: Pending.ack_through(state.renames, seq: ack_seq),
    },
    [],
  ),
  RenameSaved { key, task } => (
    State {
      ..state,
      tasks: Resource.map(state.tasks, fn(xs) => replace_task(xs, task)),
      renames: Pending.settle(state.renames, key: key),
    },
    [],
  ),
  RenameRefused { key } => (State { ..state, renames: Pending.drop(state.renames, key: key) }, []),
  RenameUnclear { key } => (State { ..state, renames: Pending.mark_uncertain(state.renames, key: key) }, []),
}
```

- **Exhaustive `Std.Http` client:** Distinguishes transport failure, timeout, non-2xx application status, malformed JSON, and schema mismatch as one exhaustive `Http.Error(app_err)` ADT — **never an untyped rejected JS Promise**. Cancellation stays on the separate `Scope(r)` interrupt channel.
- **Instant onboarding packages:** Optional `tautc import-openapi` and GraphQL codegen packages emit plain `.tt` `struct`s, `<Type>.schema`s, and typed `Std.Http` client wrappers (preserving GraphQL partial data + field errors without adding new syntax to Taut).

### 6.3 Example: Complete Zero-Server Local SPA (`server_msg: Never`, `cmd: Never`)
```taut
module Tickets.Party
level L3
realm shared

pub domain Seats = Int in 1..=8

pub type UiMsg = | AddSeat | RemoveSeat

@complete
pub fn change(state: Seats, msg: UiMsg) -> (Seats, Array(Never))
  ensures match outcome {
    Ok((next, _)) => match msg {
      AddSeat => next == if state < Seats.max { state + 1 } else { state },
      RemoveSeat => next == if state > Seats.min { state - 1 } else { state },
    },
    Fail(_) => false,
  }
= match msg {
  AddSeat => (if state < Seats.max { state + 1 } else { state }, []),
  RemoveSeat => (if state > Seats.min { state - 1 } else { state }, []),
}

pub machine Picker {
  state: Seats,
  ui_msg: UiMsg,
  server_msg: Never,
  cmd: Never,
  init: 1,
  on_ui: change,
}
```
One domain declaration (`1..=8`) governs the L3 proof, button `disabled:` guards (`state == Party.Seats.min`), and rendered output — emitting **`<= 3 KiB` gz** with `0 B` async, RPC, React, or SSR runtime.

### 6.4 Routing, Interop, 60/120fps Surfaces, Offline & WASM Compute
- **Routing:** Nominal `Route` ADT + pure `parse(UrlPath) -> Option(Route)` and `print(Route) -> UrlPath` (round-trip property tested across percent-encoding, Unicode, duplicate query params, and base paths). Uses **Navigation API** (Baseline Jan 2026: Chrome 102+, Safari 26.2, Firefox 147+) with a compact History + Hash fallback for static hosts without server rewrites.
- **Bidirectional Ecosystem Interop (Standards-First, Zero React Dependency):**
  - **Taut inside any external web app:** `mount(el, flags)` primitive + **`pub export widget`** (standards-based Custom Element `<taut-checkout />` with schema-validated attrs/props and typed `CustomEvent`s) + `pub export machine` headless store.
  - **External widgets inside Taut:** **`foreign element`** for native Web Components (Lit, Shoelace, Monaco, Mapbox) rendering directly inside Block-DOM with **`0 B` React**. *(Legacy React 19 `foreign component` / `createReactApp` is frozen in maintenance-only mode per Decision D1; optional framework adapters belong in future packages.)*
- **60/120fps Gestures, Canvas/WebGL & WASM Turbo:**
  - **Declarative gestures:** `Gesture.drag(axis: X, moves: "--card-x", drop: CardDropped)` updates a typed CSS custom property (`Style.vars`) at 120fps on the compositor thread; the pure machine receives one semantic `CardDropped` message on release.
  - **Scoped imperative islands (`foreign surface`):** `Scope(r)`-owned `<canvas>` / WebGL / rich-editor surface (`mount`, `update(snapshot)`, `dispose`, pointer capture, coalesced input, frame clock) committing only discrete semantic `UiMsg`s (`StrokeCompleted(points)`) to the verified machine.
  - **Optional client compute turbo (`tautc build --wasm`):** Repurpose `taut_c`'s bare-`Proved` freestanding C99 backend as an optional WebAssembly compute module for pure client SPAs (spreadsheets, DSP, local search, pricing).
- **Offline & Multi-Tab Honesty:** Ship versioned IndexedDB snapshot + transactional outbox in stdlib/packages (build fails if the new schema cannot decode the previous persisted version). Treat `SharedWorker` (Chrome Android 148+) and `navigator.locks` (releasing cleanly on `pagehide` bfcache) strictly as **deduplication optimizations** — correctness must survive multiple active tabs, lock loss, and browser storage eviction (WHATWG best-effort storage + Safari 7-day ITP purge). Never claim local browser storage is unconditionally durable; expose durability tier and export/sync recovery explicitly.

---

## 7. Unified View Compiler: Direct Block-DOM, Forms & 2026 Platform APIs

### 7.1 One Closed Declarative Element Registry
Replace the duplicated element lists in `check_view.blood:39`, `emit_view.blood:7`, and `witness.blood:24` with **one closed declarative registry** specifying content masks, parser mode (HTML / RCDATA / SVG), typed per-element attributes (eliminating silent typos like `clas: "x"`), event payload types, sink types, and supported renderers:
- Fix `table` (forbid direct `<tr>`; require `<thead>`/`<tbody>`/`<tfoot>`), `textarea` & `option` (text-only RCDATA), `select` (`<option>`/`<optgroup>`/`<hr>`), `form(action:)` (accept typed `Url`/`Route` + payload-less `on_submit: Msg`), and required input labels.
- Add missing HTML5/media/overlay/graphics tags: `<dialog>`, `<details>`, `<summary>`, `<fieldset>`, `<legend>`, `<optgroup>`, `<tfoot>`, `<canvas>`, `<progress>`, `<meter>`, `<time>`, `<video>`, `<audio>`, and the closed SVG subset (`svg`, `g`, `path`, `rect`, `circle`, `line`, `text`, `title` — banning `foreignObject`, `<script>`, external SVG `href`s).
- Enforce `createElementNS` for SVG, `width`/`height`/`aspect_ratio` CLS checks on media, and compile-time `commandfor="id"` target validation for Baseline Invoker Commands.

### 7.2 One Checked View IR → Three Differentially-Tested Backends (`0 B` React)
All three backends consume the exact same normalized typed View IR (no source syntax change):
1. **Test-Only Pure VNode Reference Oracle** — a tiny (~50-line) pure VNode→DOM interpreter used strictly in differential tests so native DOM optimizations can never silently diverge (zero React dependency, `0 B` shipped to users).
2. **Compiled Direct Block-DOM Backend (`_taut_dom.mjs`, target `<= 3.5 KiB` gz)** — the sole active browser renderer for native Taut UI:
   - Module-hoisted `<template>` blueprints instantiated via C++ `cloneNode(true)` with compile-time-inlined `firstChild`/`nextSibling` slot extraction into flat monomorphic ES classes (zero VNodes, zero Signals, zero reactive `Link` objects per list row).
   - **Static `(state, msg)` Read/Write Dependency Analysis:** Computes which state fields each message arm writes and which DOM slots/loops read them, emitting O(1) bitmask + `===` structural-sharing cutoffs (automatic `Html.lazy`).
   - **Compiler-Hoisted O(1) Key Selectors:** When a keyed loop `for row in rows key row.id` has `next.rows === prev.rows` and only an external equality predicate (`row.id == state.selected_id`) changed, patch only the 2 affected row blocks via the reconciler's existing `Map<Key, RowBlock>` — **without re-evaluating the 1,000-row loop**!
   - **`Eq`-Consistent Keyed Reconciler:** Fast path for primitive keys (`Int`, `Text`, nominal domains); equality-consistent canonicalization for structural keys (fixing `_taut_ui.mjs`'s `rS` reference-sharing bug!). Preserves Taut's strict CBV evaluation order (never skips a side-effect-checked/trapping expression just because a slot is unchanged). Start with a simple verified reconciler (`parent.textContent = ""` on empty clear, prefix/suffix trim, 2-row swap fast-path); add LIS with pooled `Int32Array` buffers once benchmarked.
   - **Synchronous Patching + Root Event Delegation:** Single delegated root listener per bubbling event type; update+patch runs synchronously (no mid-patch yielding); ship a virtualized list library for 10k+ row tables.
   - **Focus Restoration & Live Regions:** Preserve focus across keyed moves/patches and expose declarative `aria_live` announcements as first-class view attributes.
3. **Direct-Bytes HTML SSR Emitter** — writes static HTML chunks directly to UTF-8 string/byte buffers, escaping only dynamic `text(...)` and dynamic attribute values (skipping escaping on `StaticText`, `ClassList`, `ButtonKind`, literal `Url`).

> **Differential Renderer Equivalence (Compiler Property):** For every generated application trace, fresh pure-view evaluation == incrementally patched Block-DOM == browser-parsed SSR HTML == hydrated/resumed DOM == dispatched `UiMsg`s (including attributes, properties, focus, selection, and editing buffers).

### 7.3 Explicit Two-Discipline Forms & Real Browser Input Semantics
- **Draft Fields (Default):** Browser owns the live editing buffer, IME composition, caret, and autofill (`defaultValue={RE(initial)}` + explicit `reset_rev` key for `Reset`). Machine receives `RawForm` on submit and stores only validated domain values (`ValidatedForm`). Works 100% pre-JS via native `<form method="POST" action={Route}>` + `303 See Other` PRG and Conform-style `<button name="_intent">` multi-step wizards; `animationstart` on `:-webkit-autofill` + `FormData` read-back prevents silent password-manager desync; `Secret` fields never echo back in SSR HTML.
- **Model Fields (Explicit Opt-In for Per-Keystroke Derived UI):** Machine holds raw `Text` separately from parsed domain values (`"-"`, `"1."`, `""` remain valid draft states); adapter reconciles `el.value` only when `!isComposing && !(el === document.activeElement && el.value === next)`, preserving caret via logical-digit-offset restoration.
- **Hard Browser Fixes Built In:**
  - `Decimal53` domains always emit `<input type="text" inputMode="decimal">` (never `type="number"`), derived directly from one `pub domain` declaration.
  - Gate Enter-to-submit handlers with `if (e.isComposing || e.keyCode === 229) return;` (Safari WebKit Bug #165004).
  - Async field checks (e.g., username availability) run inside a debounced `Scope(r)` cancelling superseded `AbortSignal`s.
  - Server multipart uploads stream directly via Web Streams (`@mjackson/multipart-parser`, zero whole-file RAM buffering).

### 7.4 Leaning on 2026 Baseline Browser Primitives
Replace ~100+ KB of traditional JS framework plumbing with standardized platform APIs:
- **Navigation API** (Baseline Jan 2026) + History/Hash fallback; **View Transitions API** (SPA & MPA `@view-transition` Baseline) with compile-time `view-transition-name` uniqueness / `match-element`; **Popover API + `<dialog closedby="any">` + CSS Anchor Positioning + Invoker Commands (`commandfor`/`command`)** (`0 B` JS overlays, tested in real browsers & assistive tech rather than Z3-modeled); **CSS `@layer` + `@scope` (Baseline FF 146+) + `ClassList`** (Tailwind v4 Oxide / Lightning CSS compatible); **Trusted Types (Baseline 2026)** mapped to Taut's static `SafeHtml`.

---

## 8. Full-Stack SSR, Streaming, Region-Local Resumability, Caching & Security

### 8.1 Full-Stack Flagship Example: Recoverable Checkout (Closing P0-2)

```taut
-- src/Checkout/Payment.tt (L3 shared: unforgeable confirmation + stable Intent + OpKey)
module Checkout.Payment
level L3
realm shared

pub struct Intent {
  order_id: OrderId,
  order_version: OrderVersion,
  attempt: OpKey,
  amount: Usd,
}

pub type State =
  | Ready(Intent)
  | Sending(Intent)
  | Uncertain(Intent)
  | Paid { intent: Intent, receipt: Receipt }
  | Declined { intent: Intent, reason: DeclineReason }

pub type UiMsg = | PayPressed | CheckStatus
pub type Cmd   = | Submit(Intent) | LookUp(Intent)

pub type Reply =
  | Accepted(Receipt)
  | Refused(DeclineReason)
  | StillUnknown

pub struct ServerMsg { intent: Intent, reply: Reply, }

@complete
pub fn on_ui(state: State, msg: UiMsg) -> (State, Array(Cmd))
  ensures match outcome {
    -- Proof: NO user action can ever transition into Paid, or submit twice from Uncertain!
    Ok((next, cmds)) => match state {
      Ready(i) => !is_paid(next) && Array.len(cmds) <= 1,
      Uncertain(i) => !is_paid(next) && preserves_intent(i, next),
      Sending(_) | Paid { .. } | Declined { .. } => next == state && Array.len(cmds) == 0,
    },
    Fail(_) => false,
  }
= match (state, msg) {
  (Ready(i), PayPressed) => (Sending(i), [Submit(i)]),
  (Uncertain(i), CheckStatus) => (Sending(i), [LookUp(i)]),
  (Ready(_), CheckStatus) => (state, []),
  (Uncertain(_), PayPressed) => (state, []),
  (Sending(_) | Paid { .. } | Declined { .. }, PayPressed | CheckStatus) => (state, []),
}

@complete
pub fn on_server(state: State, msg: ServerMsg) -> (State, Array(Cmd))
  ensures match outcome {
    Ok((next, _)) => match state {
      Sending(i) | Uncertain(i) =>
        if msg.intent != i { next == state } else { preserves_intent_unless_declined(i, msg.reply, next) },
      Ready(_) | Paid { .. } | Declined { .. } => next == state,
    },
    Fail(_) => false,
  }
= match state {
  Sending(i) | Uncertain(i) => {
    if msg.intent != i {
      (state, [])
    } else {
      match msg.reply {
        Accepted(r) => (Paid { intent: i, receipt: r }, []),
        Refused(reason) => (Declined { intent: i, reason: reason }, []),
        StillUnknown => (Uncertain(i), []),
      }
    }
  },
  Ready(_) | Paid { .. } | Declined { .. } => (state, []),
}
```

```taut
-- src/Checkout/Server.tt (realm server: opaque permit + authoritative pricing + two-tab-safe reserve)
module Checkout.Server
level L1
realm server

pub remote fn submit(customer: Customer, intent: Payment.Intent) -> Payment.ServerMsg
  fails { Unauthorized, OrderConflict }
  uses { Async, OrdersDb, StripeHttp, Write }
  http POST "/api/payments"
  auth Customer
  status { ok: 200, Unauthorized: 401, OrderConflict: 409, }
  idempotent true
= {
  -- Opaque server permit (no wire decoder): cannot charge or mark paid without authorization
  let order = Orders.authorize_payment(customer: customer, order_id: intent.order_id)?
  -- Server owns authoritative price; client amount is strictly a consistency check
  let total = Pricing.total(items: order.items, tax_rate: order.tax_rate, round: HalfEven)?
  -- Atomically prevents two concurrent tabs (with distinct OpKeys!) from creating two active attempts
  -- for the same (order_id, order_version), persists before calling Stripe, and respects Stripe's 24h horizon
  let attempt = Payments.reserve_or_resume(order: order, requested: intent, authoritative_total: total)?
  Payments.resolve(attempt: attempt).await?
}
```

### 8.2 SSR, Out-of-Order Streaming & Region-Local Resumability (Staged & Earned)
1. **Stage 1 — Direct-Bytes Complete SSR + Fast Eager Hydration:** Compile `view` directly to UTF-8 HTML + hydrate directly onto Block-DOM preserving pre-hydration input edits (no VNode rebuild). Explicit Locale/Timezone passed as deterministic `Flags` (eliminating the #1 real-world hydration mismatch).
2. **Stage 2 — Two-Phase Streaming SSR & Moving-Model Consistency:**
   - **Pre-flush shell:** Auth, 404 checks, `302`/`303` redirects, and `<head>`/OpenGraph resolve before HTTP headers flush. `isbot` crawlers switch to `wait_for_all` (complete HTML + exact HTTP status codes).
   - **Post-flush `Defer` holes:** Require explicit `fallback` + typed `on_error` fragments, bounded `16–64 KiB` pull-driven backpressure, and HTTP/2 `RST_STREAM` → `Scope(r)` cancellation.
   - **Zero-inline-script, CSP-safe swapping:** Static cached shells ship **one constant SHA-256 hash-allowed observer script** watching inert `<template>` chunks (nested comment boundaries only at verified flow-container positions; no page-wide Declarative Shadow DOM). **Streamed holes contain zero inline `<script>` tags** — compatible with both strict CSP and immutable CDN shell caching!
   - **Moving-model safety ($S_0 \to S_1$):** Each interactive hole carries a `ServerMsg` + optional HTML. `ServerMsg` always runs through the machine; streamed HTML is adopted **only if** the region's read fields and parent revision are unchanged, otherwise the client patches from the moved-on model.
3. **Stage 3 — Region-Local Resumability (Earned Only If Benchmarks Beat Eager Hydration):**
   - Each independently resumable region ships its own boundary-relative resume record (stable mount ID, schema/code version, conservative serialized state — pruned *only* by sound future observability across all `app` roles — event table, module refs).
   - Note that [`check_view.blood:1718`](../compiler/pkg/taut_typecheck/src/check_view.blood#L1718) accepts pure 0/1-arg closures alongside message data; Taut supports ordinary pure closures normally, permitting resumability where captures are safely serializable and falling back cleanly to eager boot with an explicit compiler report (`static` / `resumable` / `eager: retains foreign callback`).
   - Split message-arm bundles **only above a ~15–20 KiB uncompressed floor** (preserving Brotli L11 compression and preventing micro-chunk click waterfalls), preloaded via flat `<link rel="modulepreload">` (never Service Worker chunk proxies).
4. **Fail-Closed Public Caching:** Prefer build-time static generation; runtime public caching requires a **named pure function** with an explicit public input schema (no ambient closures!), `http GET`, `auth public`, and `uses ⊆ { Async, PublicRead }`. Authenticated responses default to private. CDN-specific features (`103 Early Hints`, `Speculation-Rules`, `Use-As-Dictionary`, `Surrogate-Key` / `Cache-Tag` adapters) live strictly in optional host packages.

### 8.3 Defensible Security Guarantees & Hardened Wire Parsing
Taut avoids blanket “CVE-proof” claims (remembering `SPEC.md` §7.3 excludes server-side runtime/host security) and instead enforces **exact, verifiable mechanism exclusions**:

| Mechanism | Exact Defensible Guarantee |
|---|---|
| **Fail-closed `realm` DAG** | Typed client modules cannot import server-only modules or capabilities. |
| **`Secret(a)` + non-wire sinks** | Supported accidental disclosure paths (`<Type>.schema`, `Log`, `Trace`, `Debug`, `View`, `remote fn`) reject `Secret(a)` at compile time. |
| **Closed HTML/SVG element & sink registry** | Eliminates raw HTML injection, `javascript:` URLs, unescaped attribute keys, and HTML5 parser-repair mismatches on supported views. |
| **Closed algebraic `RD`/`RE` codecs + lexeme-preserving bounded parsing** | Eliminates prototype/Promise/Function revival, `9007199254740991.4` precision spoofing, `__taut_bigint` sentinel spoofing, and sync/async depth-cap mismatches (`depth <= 32`, `250k nodes`, `32 MiB` pre-parse scanner). Single-pass `<script>` escaper (`<`, `>`, `&`, `U+2028`, `U+2029`) closes `</script>` and HTML5 double-escaped `<!--`+`<script>` traps. |
| **Mandatory `auth` + opaque server permits** | Registered `remote fn` routes cannot compile without a bound verifier (`MissingAuthVerifier`); domain writes require opaque server permits constructed in audited policy modules (and re-verified at DB commit). Internal routing state is never parsed from untrusted HTTP headers. |
| **Fail-closed CSRF (`SPEC_V3_4_DRAFT.md` §C.4)** | Cookie-authenticated `Write` routes reject mismatched `Origin`, `Origin: null`, and missing `Origin` (unless `Sec-Fetch-Site: same-origin`) against a static canonical `ORIGIN`. |
| **Pure L3 `Machine` + Multi-Tab DPOR Sim** | Specified pure transition laws hold under documented TCB assumptions; explored multi-tab/fault schedules satisfy tested business invariants or emit a minimal shrunk counterexample. |

---

## 9. The Five Flagship Differentiators (What Makes Taut Truly #1)

These five compiler/tool capabilities are nearly impossible to retrofit onto unconstrained TypeScript/React/Solid/Svelte and directly realize [`VISION.md`](../VISION.md):

1. **The Unified Interaction Table & End-to-End Decision Explanations:**
   One static `(state, msg)` analysis drives Block-DOM slot patching, optional arm-level code splitting, selective test reruns, **and** extends [`witness.blood`](../compiler/pkg/taut_audit/src/witness.blood) into an end-to-end human review trace from any UI control to the authoritative server policy:
   ```text
   "Pay $19.99"
     → PayPressed (Checkout.Payment.on_ui)
     → Submit(order 42, rev 7, attempt 7f3-12, amount 1999)
     → Checkout.Api.submit [POST /api/payments, idempotent: true]
     → Auth: Customer → Pricing.total(round: HalfEven) [L3 Proved]
     → Payments.reserve_or_resume → Provider charge
     Screen regions updated: status_panel only
   ```
   *(Whenever an opaque helper is crossed, the table states `"may touch anything"` honestly.)*
2. **Separated Change Explanations + Inhabitation Filmstrips ("Stories Nobody Writes"):**
   Without weakening conservative approval, `tautc audit --diff` separates **Changed** (`"Pay Now" → "Place order"`), **Established Unchanged** (`UI action: PayPressed`, `Pricing: Equivalent`, `Payment payload: Equivalent`), and **Still Requires Review** (`Provider: Assumed`, `Timeout recovery: partial contract`), printing concrete counterexamples (`2 × $0.05 @ 10% HalfEven: $0.11 → $0.10`) and rendering every reachable state variant from SPEC §4.2’s replayed inhabitation witnesses before/after alongside commands.
3. **Interrupted-Execution & Deploy-Skew Simulation (`tautc test --sim --dpor --shrink`):**
   A standard simulation harness suspends execution after every durable/observable step (*intent persisted → request submitted → provider accepted → server committed → response received*) and resumes with: fresh reload, a second concurrent tab with an independent `OpKey`, delayed earlier reply, **previous client against new server (deploy skew)**, account switch, or cleared browser storage — plus replaying browser-owned boundary observations (`CompositionStarted`, `DraftChanged`, `RemoteRefreshCompleted`, `CompositionCommitted`).
4. **Single-Declaration Rule Continuity:**
   One `pub domain Usd = Decimal53(2) in 0.01d..=100_000.00d` drives `<input inputMode="decimal">` parsing/validation, `RD`/`RE` wire codecs, OpenAPI bounds, server ingress, and L3 Z3 arithmetic proofs.
5. **Auditable Browser Cost Explanations (`tautc query App --cost --json`):**
   Prints exact gzipped bytes per included module, which source declaration made it reachable (flagging e.g. why `_taut_async.mjs`, a schema, or a `foreign element` entered the bundle), why each region is `static`/`resumable`/`eager`, and why any optimization was skipped.

---

## 10. Strict Layer Boundaries & Spec Token Budget

### 10.1 Compiler Core vs. Standard Library vs. Optional Ecosystem

| Layer | Owns | Constraints |
|---|---|---|
| **Compiler Core (`tautc`)** | Closed declarative HTML/SVG element & sink registry; split `UiMsg`/`ServerMsg` `machine` + `app` role binding + `foreign element` + `pub export widget`; One View IR + 3 differentially-tested backends (Test-Only Pure VNode Oracle, Direct Block-DOM, Direct-Bytes SSR); static `(state, msg)` read/write analysis + Interaction Table + End-to-End Witness/Inhabitation Filmstrips + `--cost`; lexeme-preserving bounded codecs; `taut.toml [dependencies]` resolver. | Strictly libc-only; **`<= 8.00 MiB`** (`--opt s`) / **`<= 12.00 MiB`** (`--opt 3`). Only put guarantees a library cannot express into `tautc`. |
| **Shipped Standard Library (`std/<sha256>/`)** | `Core.*` & `Std.*` with shared interfaces + realm-specific providers (`Clock`, `Random`, `Stream` usable on `client`!); `Std.Ui.{Resource, Pending, OpKey, Form, Router, Gesture, Surface}`; `_taut_dom.mjs` (`<= 3.5 KiB` gz), unified controller executor, Navigation/History router, exhaustive `Std.Http` client & Fetch server, versioned snapshot/outbox storage, `Std.Sim` interrupted-execution & deploy-skew harness. | Hash-pinned sidecar; **100% `DefId` reachability-pruned** (`0 B` when unused); runnable examples indexed by `tautc query`. |
| **Optional Packages (`taut.toml [dependencies]`)** | `taut-ui-kit` (Baseline overlays + pure widget statecharts); `taut-local` (`SharedWorker` / `opfs-sahpool` SQLite / local-first sync); `taut-edge-*` / `taut-db-*` (`CausalToken`, `103 Early Hints`, `Speculation-Rules`, CDN tags); `taut-import-{openapi,graphql,jsx}`; Canvas/WebGL engines; DevTools UI & MCP trace server; optional `tautc build --wasm`; future optional host adapters (`taut-react`/`taut-solid`/`taut-vue`). | Zero impact on `tautc` binary size or core spec token budget. |

### 10.2 UI Spec Token Budget (`<= 2,500` Tokens, Preserving `SPEC.md` §7)
Measured with a fixed tokenizer before adding any new language construct:
- View elaboration & closed element/sink rules: **650 tokens**
- Split-channel `machine` & authority rules: **450 tokens**
- `app` & role binding: **350 tokens**
- Reads, commands, subscriptions & 5-identity lifecycle: **450 tokens**
- Direct Block-DOM renderer, forms, gestures & Web Component/Surface boundary: **300 tokens**
- Defensible guarantees & explicit exclusions: **250 tokens**
- **Total UI chapter: `<= 2,450` tokens** (loading policies, optimistic algorithms, persistence, styling, and hosting live in searchable library docs).

---

## 11. Phased Execution Roadmap & Hard Falsifiable Gates

Execute strictly in order — no phase advances until its exit gate passes on both **Node (V8)** and **Bun (JSC)** (plus Chromium, Firefox, and WebKit for browser gates).

> **Sequencing with Active Phase 6B/6C/6F Work on `main`:** Gate 0 starts immediately after the in-flight Phase 6B/6C/6F Wave 2 + Blood `0.0.26` migration lands on `main`, inheriting whatever Phase 6B/6C items are already closed (`std/manifest.json` sync, Phase 6C verifier hardening, Wave 2 stdlib/runtime landings) and closing every remaining P0 defect before any new UI renderer or Phase 6G Workshop UI work begins.

| Gate | Scope | Must Pass (Falsifiable Criteria) | Stop / Change-Course Rule |
|---|---|---|---|
| **Gate 0 — Honesty & Pre-6G Foundations (Post-6B/6C)** | Close all remaining P0-1 through P0-7 defects: verify imported-helper soundness regression; split `MachineDecl` (`ui_msg`/`server_msg`); fix flagship checkout + `OpKey` `NonIdempotent` lint; unify controller & machine transition executor (drop per-dispatch `deepEq`, fix `keyedList` `Eq` keys); fix equal-deadline DPOR; verify `std/manifest.json` sync & split `Clock`/`Random`/`Stream` for `client`; reclaim `--opt s <= 8.00 MiB`; add `taut.toml [dependencies]`; unify closed declarative HTML/SVG element registry & fix HTML5 parser-repair bugs; kill global `__taut_bigint` reviver; align `audit --diff` wire exit codes. | Forged `SubmitSucceeded` fails to compile; double-charge checkout trace fails verification/lint; nested dispatch preserves command order across all adapters; equal-deadline DPOR finds race `20/20`; `build_manifest.ts --check` & `--opt s <= 8.00 MiB` pass cleanly; `client` modules import `Std.{Clock,Random,Stream}` cleanly. | If any P0 soundness fix requires an unchecked axiom, halt and redesign. |
| **Gate 1 — Minimal Native Direct DOM + Client-Only SPA (`--template spa`)** | Build Minimal Direct Block-DOM backend (`_taut_dom.mjs <= 3.5 KiB` gz, template clone + direct slots + simple `Eq`-consistent keyed reconciler + root event delegation + focus restoration) verified against a ~50-line test-only pure VNode→DOM oracle (`0 B` React); ship `tautc init --template spa`, exhaustive `Std.Http` client (zero rejected Promises), Navigation/History/Hash `Router`, Draft + Model `Form` disciplines, `Gesture.drag`, `foreign surface`, `foreign element` (Web Components), `pub export widget` (Custom Elements), and `tautc query --cost`. | Four working apps with **`0 B` React** (static 2-route SPA, SPA over an existing REST API via `Std.Http`, embedded `<taut-*>` widget, offline document editor with recoverable local outbox); static 2-route SPA `<= 5 KiB` gz (`0 B` RPC/async/SSR); REST SPA `<= 12 KiB` gz; real-browser tests pass on Chromium, Firefox & WebKit (IME, Safari #165004, caret, autofill, focus restoration, account switch). | If Minimal Direct DOM + `Std.Http` proves too verbose for external REST SPAs in practice, evaluate adding a narrowly scoped `Assumed` `foreign remote fn` wrapper before Gate 3; if Direct DOM fails to stay `<= 5 KiB` gz on the 2-route SPA, audit runtime reachability immediately. |
| **Gate 2 — Phase 6G Native Workshop UI & Real Recoverable Checkout** | Build Phase 6G Workshop UI and one real recoverable checkout **directly on Native Direct DOM (`0 B` React)** paired with Phase 6E/6F HTTP/SSE/SQL + `app` role binding: real HTTP server, durable SQLite store, sandbox payment provider, two-tab atomic `reserve_or_resume`, reload & deploy-skew recovery, separated `tautc audit --diff` + Unified Interaction Table. | `0` double charges across timeout-after-accept, tab reload, two concurrent tabs (distinct `OpKey`s), and deploy-skew simulations; reviewers answer *"did the amount change?"* within 5 minutes; `0 B` React shipped in Workshop UI or checkout. | Never fall back to React to unblock Workshop UI — fix any missing native primitive or form/overlay ergonomics directly in Gate 1's Direct DOM layer. |
| **Gate 3 — Compiled Block-DOM Performance & Differential Parity** | Static `(state, msg)` field read/write bitmasks, compiler-hoisted O(1) key-selector maps, benchmark-justified keyed reconciler optimizations (LIS with pooled `Int32Array` only where benchmarks prove a win), and exhaustive differential equivalence suite (fresh pure VNode oracle == patched Block-DOM == browser DOM == `UiMsg`s). | Selection change in 10,000 stable keyed rows patches `<= 2` rows without re-evaluating unaffected rows; aggregate `js-framework-benchmark` within `<= 1.15×` of Solid / `<= 1.5×` of hand-written DOM (reporting full interaction cost, allocations & heap MB); 60 Hz drag keeps `>= 99%` frames `<= 16.7 ms`; `0` differential mismatches. | Publish workload-by-workload losses honestly; keep the simpler reconciler wherever LIS or bitmask complexity fails to pay off. |
| **Gate 4 — Direct-Bytes SSR, Moving-Model Streaming & Region Resumability** | Direct-Bytes HTML SSR emitter; two-phase streaming with `ServerMsg` + conditional HTML moving-model reconciliation & constant SHA-256 hash-allowed `<template>` observer (zero inline hole scripts); conservative region-local resumability (with explicit compiler explanation report); optional future-observability pruning. | Shell flushes while a hole stalls `10 s`; clicking before hole lands never reverts to stale $S_0$; static `View(Never)` page ships `0 B` JS; SSR throughput `>= 3×` React 19 on Node & Bun; `0` hydration mismatches across HTML5 parser-repair fuzz suite; interrupted stream releases all `Scope(r)` resources. | If region resumability fails to beat eager Block-DOM hydration by `>= 10%` on LCP/INP on real apps, drop region resumability and keep eager Block-DOM hydration. |
| **Gate 5 — Preregistered Human & Agent Evaluation + Earned Ecosystem** | Run preregistered blinded evaluation vs. strict TypeScript + Effect + Zod across unseen tasks (visual redesign, unauthorized rounding change, delayed confirmation, malformed response, offline conflict, authorized policy change, undecided rule); ship earned packages (`taut-ui-kit`, `taut-local`, `taut-edge-*`, `tautc build --wasm`, DevTools/MCP). | `>= 25 pp` higher hidden-defect detection vs. TypeScript arm; median human review `<= 5 min` with separated mistaken-approval vs. false-block accounting; agent completion rate & time competitive with TypeScript. | If advantage concentrates strictly in headless decision & recovery machines, focus product positioning there and keep the UI layer minimal. |

---

## 12. Ratified Strategic Decisions (D1–D6)

All six architectural decisions are **ratified** and govern Phase 6G+ and native UI implementation:

1. **D1 — Native-First UI (Ignore React for Now; Freeze Legacy Adapter):** Compiled Direct Block-DOM (`_taut_dom.mjs <= 3.5 KiB` gz) is the sole active browser renderer for `tautc init`, client SPAs, full-stack apps, and Phase 6G Workshop UI. The existing React 19 adapter (`createReactApp` / `foreign component`) is frozen in maintenance-only mode with zero new investment; React is removed from active roadmap gates and replaced as the differential test oracle by a ~50-line test-only pure VNode→DOM interpreter (`0 B` shipped). UI richness leans on 2026 Baseline platform primitives (`<dialog>`, Popover, CSS Anchor Positioning, `commandfor`/`command`), `ClassList`, `foreign element` (Web Components), `foreign surface` (Canvas/WebGL), and `pub export widget` (Custom Elements).
2. **D2 — Gate 0 Honesty Fixes Block New UI Work (Post-6B/6C Handoff):** Wait for the active Phase 6B/6C/6F Wave 2 + Blood `0.0.26` migration to land on `main`, then close every remaining Gate 0 P0 soundness/runtime/registry/size defect before writing the Direct DOM backend or Phase 6G UI.
3. **D3 — Two-Step Native DOM Rollout (Minimal First, Compiled Optimizations Earned):** Ship Minimal Direct DOM + `--template spa` at **Gate 1** so both React-free client SPAs and **Gate 2** (Phase 6G Workshop UI + real recoverable checkout) build natively right away; earn Compiled Block-DOM bitmasks, O(1) key-selector maps, and LIS at **Gate 3** strictly behind differential parity and benchmark gates.
4. **D4 — `Std.Http` First for External Backends (`foreign remote fn` Deferred):** Client SPAs calling existing REST/GraphQL backends use exhaustive `Std.Http` (typed error variants, zero rejected Promises) plus optional OpenAPI/GraphQL codegen packages; `foreign remote fn` is deferred unless Gate 1 real-world SPA usage demonstrates excessive boilerplate (and if ever added, is explicitly marked `Assumed` in TCB).
5. **D5 — Strict Core Cuts & Earned-Only Streaming/Resumability:** Permanently cut `alien-signals`, Qwik tail VMaps, C99 Server-Live HTTP/2 SSE, built-in DBSP/ZQL, Z3 commutativity/browser-focus proofs, `NoCache` blacklists, type-level `Cap(P,R,A)`, and mid-patch yielding. Direct-Bytes SSR, moving-model OOO streaming (constant hash-allowed `<template>` observer, zero inline hole scripts), and conservative region-local resumability are earned strictly at **Gate 4** (region resumability dropped if `< 10%` LCP/INP win over eager Block-DOM hydration).
6. **D6 — Lead With Taut’s Five Unfair Differentiators:** Center the product and evaluation on what unconstrained TS/JS frameworks cannot match: (1) Unified `(state, msg)` Interaction Table & End-to-End Decision Explanations, (2) Separated `tautc audit --diff` + Inhabitation Filmstrips, (3) Interrupted-Execution & Deploy-Skew DPOR Simulation, (4) Single-Declaration Rule Continuity (`domain` → form/wire/server/Z3), and (5) Auditable Browser Cost Explanations (`tautc query --cost`).
