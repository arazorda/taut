# Taut vNext — Proposed Replacement Verification Specification (Design C: Level-Free, Single-Source Verification)

> **Status:** Research Proposal (isolated in `research/verification-review/neon/`; frozen `SPEC.md` v3.3 remains untouched).
> **Replaces:** `SPEC.md` §1.2–§1.3 (Assurance Ladder `L0–L3`), §2.1 (Flagship Contract Style), §4 (Verification IR, Determinacy, Anti-Gaming, `taut.contracts.lock` Diff), and §5.4 (Internal Boundary `requires` Enforcement).
> **Retains Unchanged:** `SPEC.md` §2.2 (Greppability, `\\` strings, named args, exhaustive ADTs), §3 (Target-neutral exact numeric/text/array semantics), §5.1–§5.3 (Capabilities, `Secret`, `StaticText`, `Realm`, `Async`, `Scope(r)`, bidirectional `Schema`), §6 (Compiler engine & V8/JSC codegen), and §7 (Brace `view` blocks, HTML5 content model, split-channel `machine`).

---

## 1. Design Principle: Single-Source Rules & Earned Verification

Every line of specification a human or AI agent writes must express an **independent requirement** that cannot be derived from the types and implementation alone.

1. **Zero programmer-facing assurance levels:** `level L0 | L1 | L2 | L3` is **deleted** from module headers and lockfiles. Verification obligations follow directly from what code declares (`domain`, `opaque`, `invariant`, `requires`, `law`, `example`, `machine`, `uses`, `fails`, `realm`), never from a module prestige badge.
2. **One declaration per domain rule:** A rule such as `OrderId in 1..=10_000_000` or `Cart len <= 50` is declared **once** on a `domain` or `opaque type`, which automatically synthesizes checked parsing (`T.parse`), unboxing (`T.raw`), wire `Schema`, boundary validation, and verifier assumptions.
3. **Automatic runtime-safety verification (AoRTE) by default:** Pure (`uses {}`) functions are checked automatically for overflow, division by zero, array bounds, `Array.MAX_LEN`, domain narrowing, struct invariants, and callee preconditions—requiring **zero** handwritten `ensures` clauses.
4. **Transparent pure definitions by default:** Non-recursive pure functions are semantically transparent to callers, laws, and semantic diffing (within bounded unfolding depth), eliminating body-mirroring `ensures` on helpers, predicates, constructors, configs, and policy tables.
5. **Independent laws + concrete intent anchors:** Universal properties are written as first-class `law` declarations (and `machine` invariants), never as body-cloning `@complete` postconditions. Human intent against correlated AI spec+implementation errors is anchored by executable `example` declarations and compiler-extracted decision tables.
6. **Direct semantic equivalence diffing:** `tautc diff <base>` proves or refutes behavioral equivalence (`f_old(x) == f_new(x)`) directly from function semantics—using a fast **Falsify-First (differential PBT) → Z3 Universal Proof** pipeline—without requiring `@complete` contracts.
7. **Runtime connectivity honesty:** Verification claims never extend to disconnected JavaScript runtimes or uncalled policy files.

---

## 2. Syntax Changes (Diff Against `SPEC.md` v3.3)

### 2.1 Deleted Constructs
| Removed Syntax | Reason | Replacement |
|---|---|---|
| `level L0 \| L1 \| L2 \| L3` | Collapsed empirically to binary `L1`/`L3` (`0` `L0`, `0` `L2` in 152 files); created module-wide contract tax and Goodhart gaming. | Automatic structural + AoRTE checks + explicit `law` / `safe` obligations. |
| `@complete` | Mathematically forced body duplication on non-invertible functions (policies, configs, state machines, UI). | Transparent pure definitions + direct `tautc diff` semantic equivalence. |
| `unspecified <field>` | Only existed to patch `@complete` determinacy failures. | Partial `law`s and `ensures` naturally constrain only the properties stated. |
| `@transparent` *(default inverted)* | Transparency was opt-in and penalized as `TrustIncreased` in diffs, forcing 498 body-cloning `ensures`. | Pure non-recursive functions are transparent by default; opt into opacity with `abstract`. |

### 2.2 Retained & Refined Constructs
1. **Single-Source `opaque type` Synthesis:**
   ```taut
   @derive(Schema)
   pub opaque type OrderId = Int in 1..=10_000_000

   @derive(Schema)
   pub opaque type Receipt = Text
     invariant !Text.is_empty(self)

   @derive(Schema)
   pub opaque type Cart = Array(LineItem)
     invariant Array.len(self) <= 50
   ```
   Every `opaque type T = Base [in lo..=hi | invariant P(self)]` automatically synthesizes (with visibility matching `T`, unless `private_ctor` is specified for server permits like `AuthorizedOrder`):
   - `T.parse(raw: Base) -> T fails ParseError` (validating range/invariant once, zero handwritten smart-constructor boilerplate)
   - `T.raw(_ v: T) -> Base` (zero-cost unbox, transparent to verifier, retaining `P(T.raw(v))` as a fact!)
   - `T.min` / `T.max` (when bounded numeric)
   - `T.schema` (when `@derive(Schema)` is present)
   - Optional `pub opaque type AuthorizedOrder = Inner (sealed)` disables public `T.parse` and `Schema` derivation, preserving unforgeable capability tokens (e.g. `Checkout.Server.AuthorizedOrder`).

2. **Explicit Safety Obligation Modifier (`safe`) — Optional, Function-Scoped:**
   - By default, all pure (`uses {}`) functions run automatic AoRTE verification. If all safety VCs are discharged, the function is certified `ProvedSafe` (eligible for Phase 4 check erasure). If a VC cannot be proved (e.g. nonlinear arithmetic or unmodeled op) and is not refuted, the compiler retains the exact runtime guard and marks the function `RuntimeGuarded` (reported transparently in `tautc audit`, never silently pretending to be proved!).
   - Marking a function `safe pub fn ...` promotes any unproved safety VC (`Unknown` / `ResourceLimit` / `Refuted`) to a hard compile error—giving critical kernels strict Silver-level enforcement per function without infecting sibling helpers.
   - Any `Refuted` safety VC (concrete counterexample showing actual overflow/div-by-zero/OOB/invariant violation!) is **always** a compile error on pure functions, even without `safe`.

3. **First-Class `law` Declarations (Module-Level & `machine`-Scoped):**
   ```taut
   law split_bps_2_conserves(total: MinorUnits, split: BpsPair) = {
     let (s0, s1) = split_bps_2(total: total, split: split)
     s0 + s1 == total
   }

   pub export machine Payment {
     ...
     law no_ui_forges_paid(s: State, m: UiMsg) =
       !(s is Paid) => !(on_ui(state: s, msg: m).0 is Paid)

     law uncertain_never_submits(i: Intent, m: UiMsg) =
       !Array.any(on_ui(state: Uncertain(i), msg: m).1, fn(c) => c is Submit)

     law stale_reply_ignored(s: State, m: ServerMsg) =
       m.intent != state_intent(s: s) => on_server(state: s, msg: m) == (s, [])
   }
   ```
   - `law` parameters carry normal Taut types/domains/invariants; optional `where <precondition>` guards relational inputs.
   - A `law` is erased completely from emitted production JS/C99/WASM (`0 B` runtime overhead).
   - `ensures` remains legal **only** on:
     1. Recursive functions (to state inductive summaries),
     2. `abstract` functions (explicit abstraction boundaries where callers must not depend on the body), or
     3. Functions with genuinely non-mirroring postconditions.
   - **Anti-Mirroring Enforcement:** `tautc check` / `tautc verify` inspects normalized ASTs of BOTH `ensures outcome == <rhs>` AND `ensures match outcome { Ok(x) => ..., Fail(e) => ... }` (closing the `vir.blood:2255` bypass!) and emits an error/lint (`RedundantBodyMirroringEnsures`) whenever an `ensures` clause merely restates a non-recursive, non-`abstract` function's body.

4. **First-Class `example` Declarations (Intent Anchors):**
   ```taut
   example "tax rounds once on subtotal with HalfEven (2 x $0.05 @ 10% = $0.11)" {
     let cart = Cart.parse([
       LineItem { sku: NonEmpty.lit("N1"), name: NonEmpty.lit("A"), unit_price: 0.05d, qty: 1 },
       LineItem { sku: NonEmpty.lit("N2"), name: NonEmpty.lit("B"), unit_price: 0.05d, qty: 1 },
     ])?
     assert total_halfeven(cart: cart, tax_rate: 0.1000d) == 0.11d
   }
   ```
   - Executed by `tautc test` AND rendered in `tautc audit` / `tautc diff` human PR summaries as the **Human-Audited Ground-Truth Anchor** for the module (explicitly separated from auto-generated tests and formal laws).

5. **Pattern-Match Predicate Sugar (`expr is Variant`):**
   - `s is Paid` / `c is Submit` eliminates single-use `is_paid`, `is_sending`, `is_uncertain`, `is_lookup_cmd` boilerplate functions.

---

## 3. Verification Semantics & Honest Evidence Taxonomy

### 3.1 Transparent Unfolding & Separate Compilation
- **Default Transparency Rule:** Every pure (`uses {}`), non-recursive, non-`abstract`, non-`foreign` function `f` is stored in its module's `.tmi` Verification Summary as a compact normalized Core-VIR term (in addition to its signature and any explicit `requires`/`ensures`).
- **Bounded Unfolding:** When symbolically executing a caller, law, or semantic diff, the verifier unfolds transparent callees up to configurable depth `D = 6` (cycle-free by Tarjan SCC check). Recursive functions and `abstract` functions are **never** unfolded past 1 step; callers see only their `requires`/`ensures` and return type/domain invariants.
- **Separate Compilation & Cache Invalidation:**
  - `.tmi` Fingerprint #7 splits into `fp_signature` (types, domains, invariants, `requires`, `abstract` specs) and `fp_transparent_body` (hash of transparent pure body).
  - If a downstream module only calls an `abstract` function, changing its body never invalidates downstream proofs.
  - If a downstream `law` unfolds a transparent helper, changing that helper re-verifies only the affected `law`s (tracked by exact dependency edges in `.tmi`), keeping incremental edits `<50 ms`.

### 3.2 Hybrid Verification Pipeline (Falsify-First → Z3 Universal → Bounded Symbolic)
Every `law` and every `tautc diff` equivalence check runs a **three-stage hybrid pipeline** that directly resolves `QF_NIA` / array / string solver limits observed empirically:

1. **Stage 1 — Fast Differential / Property Falsifier (`<= 10 ms`):**
   - Generates domain boundary corners (`min`, `max`, `min+1`, `max-1`, `0`, empty/singleton/max-len arrays, tie-breaking equal remainders) plus deterministic seeded random samples (`N = 500` in dev, `2,000` in `--ci`).
   - Immediately catches broken implementations on nonlinear arithmetic (`HalfEven` vs `Floor`, per-line vs subtotal tax), strings, regexes, and arbitrary loops where SMT returns `Unknown`, shrinking counterexamples automatically.
2. **Stage 2 — Universal SMT Verification (Octagon + Z3, deterministic `sat.random_seed=0`, `smt.random_seed=0`, fixed `rlimit`):**
   - Runs exact VC discharge in `QF_LIA + QF_DT + QF_UF + QF_AX` + bounded nonlinear multiplication.
   - `UNSAT` → **`Proved`** (universal over the entire mathematical domain; catches rare 1-in-$10^{15}$ overflow needles like `Std.RateLimiter` that PBT misses!).
   - `SAT` → **`Refuted(replayed_counterexample)`** (always replayed on Reference Interpreter to rule out `ModularSpecGap`).
3. **Stage 3 — Bounded Symbolic Unrolling (for array/loop laws where Stage 2 returns `Unknown`):**
   - Unrolls bounded collection sizes `len in 0..=k` (default `k = 6`) in Z3.
   - `SAT` → **`Refuted(replayed_counterexample)`** (e.g., catches `Money.Allocate.split_even` pushing `-999` or off-by-one `<` vs `<=` in `<30 ms` with zero loop invariants!).
   - `UNSAT` → **`BoundedProved(k)`** (explicitly distinguished from unbounded `Proved`!).

### 3.3 Strict Honest Evidence Lattice (Never Conflating Proof, Bounded Proof, and Testing)

| Evidence Status | Meaning | Check Erasure Allowed? | `tautc diff` Auto-Approve? |
|---|---|---|---|
| `ProvedSafe` | All AoRTE VCs UNSAT in Z3, 0 `Assumed` / `RuntimeGuarded` transitive deps, pure sync. | **YES** (exact safety checks erased) | N/A (safety) |
| `Proved` | Law or equivalence UNSAT in Z3 universally, 0 `Assumed` deps. | N/A | **YES** (if `Equivalent` + 0 trust/wire/auth/example changes) |
| `BoundedProved(k)` | Law UNSAT in Z3 for all collections/steps up to bound `k` + `Tested(N)`. | **NO** | **NO** (requires human review on body change) |
| `RuntimeGuarded` | Pure function whose safety check stayed emitted at runtime (`Unknown` or effectful). | **NO** (guard preserved) | **NO** |
| `Tested(n)` | Passed `n` deterministic property trials (outside decidable SMT fragment). | **NO** | **NO** |
| `Assumed(tcb_id)` | Depends on `foreign fn`, `assume`, or `Secret.expose`. | **NO** | **NO** (flags `TrustIncreased` if newly added) |
| `Refuted(ce)` | Concrete replayed counterexample violates AoRTE, law, or example. | **COMPILE / CI ERROR** | **BLOCKED** |

### 3.4 Closing the Unproved → Proved `requires` Soundness Boundary
Fixing the live compiler soundness defect discovered in Experiment I04 (`Checkout.Server` calling `_fn$Checkout_DPricing$total$raw` without checking `requires Array.len(items) <= 5`):
- **Invariant:** Every call from an unproved/effectful caller (`RuntimeGuarded` or `uses != {}`) to a callee `f` with `requires P` MUST invoke `f$checked` (which evaluates `P` at runtime before entering `f$raw`), NEVER `f$raw` directly!
- Even better: expressing the constraint on a nominal `opaque type Cart` with synthesized `Cart.parse` eliminates the `requires` clause altogether, ensuring validation happens **once** at ingress (HTTP / SQLite load) and statically holds everywhere inside!

---

## 4. Direct Semantic Equivalence Diffing (`tautc diff <base>`)

Instead of maintaining a brittle `taut.contracts.lock` that forces `@complete` on every function:

1. **Structural & Trust Diff (Always Runs, 0 ms Z3):**
   - Reports added/removed `export`/`remote`/`auth`/`foreign`/`assume`/`Secret.expose` declarations, `realm` widening, `uses`/`fails` widening, wire `Schema` incompatibility (`WireIncompatible`), and any changed/deleted `example` or `law`.
2. **Direct Behavioral Equivalence Diff (Pure Functions):**
   - For every pure function whose body changed (AST hash differs), runs **Falsify-First → Z3 Equivalence** on `valid_inputs(x) => (f_old(x) == f_new(x))` (unfolding transparent callees):
     - **`[PROVED EQUIVALENT]`:** Behavior identical for ALL valid inputs (e.g., visual redesign, variable extraction, loop fusion, order-of-summation refactor). Zero handwritten `ensures` required!
     - **`[BEHAVIOR CHANGED — COUNTEREXAMPLE]`:** Prints the minimal concrete witness `(input, old_value, new_value)` directly in the PR report (e.g., `Checkout.Pricing.total_halfeven: items=[$0.15×1], rate=0.1000: old=$0.17, new=$0.16`).
     - **`[EQUIVALENCE UNKNOWN — REVIEW REQUIRED]`:** Fail-closed when Z3 returns `Unknown` (e.g., complex recursive algorithm rewrite) alongside differential PBT trial count.
3. **Human-Readable Decision & State Summary:**
   - For changed `machine`s and pure decision/policy functions, emits a compact decision table (state × message → next state + commands; route/guard conditions → decision) plus the list of passing/changed `example` intent anchors.

---

## 5. Runtime Connectivity & Boundary Integrity Audit (`tautc audit --connectivity`)

Runs as part of `tautc audit` and `tautc check --ci` to prevent the disconnected verified-model pathology (`0/15` package `.mjs` runtimes importing `.tt` policies in v3.3):

1. **`UnwiredPolicyModule` (Warning in dev, Error in `audit --ci` unless annotated `@model_only`):** Flags any module containing verified laws/policies that is unreachable from any `export`, `app`, `remote fn`, `view`, or runtime `.mjs` import.
2. **`DisconnectedJsRuntime` (Error in `audit --ci`):** Inside any package containing both `.tt` modules and `runtime/*.mjs` files, flags JS runtime files that neither import a compiled `.tt` module nor are bound via `foreign npm` as thin I/O adapters.
3. **`UncheckedCallerPrecondition` (Compile-time enforcement via `f$checked` + audit warning):** Flags effectful/unverified callers invoking functions with explicit `requires` clauses rather than passing validated `domain`/`opaque` types.
4. **`IgnoredWireIdentityField` (Audit warning):** Flags wire-to-`ServerMsg` adapters that ignore identity fields (`order_id`, `order_version`, `op_seq`, etc.) referenced by a `machine`'s `stale_reply_ignored` law.
5. **`TautologicalConstantProof` (Compile error):** Rejects any function returning a constant literal (`true`, `false`, integer/enum literal) that attaches a formal `ensures` clause.

---

## 6. Compiler Architecture Changes (`compiler/pkg/*`)

| Package | Concrete Implementation Changes |
|---|---|
| `taut_syntax` | Make `level` optional (deprecated warning in migration mode; deleted in vNext); parse `law`, `example`, `abstract`, `safe`, `expr is Pat`, `opaque type T = Base in lo..=hi [(sealed)]`; delete `@complete` and `unspecified`. |
| `taut_typecheck` | Synthesize `T.parse`/`T.raw`/`T.min`/`T.max`/`T.schema` for `opaque type`; resolve `law`/`example` bodies; enforce `is_pure` on transparent/law targets; ban `TautologicalConstantProof`. |
| `taut_verify` | Invert transparency default in `vcgen.blood` (unfold acyclic pure callees up to `D=6`, respecting `abstract`); auto-run AoRTE on all pure functions without requiring `level L2/L3`; add bounded-unrolling Stage 3 for array laws; replace `check_spec_mirrors_body` to inspect `match outcome`; replace contract-only `audit_diff.blood` with direct `f_old == f_new` Falsify-First + Z3 equivalence diffing; strip `@complete` determinacy gate. |
| `taut_js` & `taut_c` | Fix L1→L3 raw-call soundness bug (emit `f$checked` whenever caller is unproved/effectful and callee has `requires`); **erase `proof fn` and `law` declarations completely from emitted JS** (fixing `Money.Allocate.mjs` emitting 6 dead `lemma_*` functions!); omit dead `_cFn$*` shadow copies unless `--runtime-check-specs` is explicitly enabled. |
| `taut_audit` | Fix `interaction.blood` to read real `.tmi` verification status instead of AST `level` headers; add `connectivity.blood` (`UnwiredPolicyModule`, `DisconnectedJsRuntime`, `IgnoredWireIdentityField`); render `example` anchors & decision tables in `audit --diff`. |
| `taut_cache` | Store `fp_transparent_body` + `ProvedSafe`/`Proved`/`BoundedProved`/`RuntimeGuarded` in `.tmi` FP#7; eliminate `level` field from lockfile. |

---

## 7. Honest Accounting of New Risks & Mitigations

| New Risk Introduced by Design C | Why It Happens | Concrete Mitigation |
|---|---|---|
| **Unfolding Blowup / Z3 Latency** | Transparently unfolding deep chains of pure helpers can grow SMT formulas exponentially. | Hard unfolding depth cap (`D = 6`), CSE (`let`-sharing in SMT-LIB2), and explicit `abstract` keyword to create clean modular summaries when a module grows large. |
| **Incremental Re-Verification Churn** | Editing a widely-used transparent helper invalidates downstream `law`s that unfolded it. | Exact callee dependency tracking in `.tmi` FP#7; mark stable public library boundaries `abstract` with explicit `ensures` summaries where callers shouldn't depend on internals. |
| **Equivalence Diff `Unknown` on Recursive / Nonlinear Code** | Z3 cannot always prove `f_old == f_new` UNSAT for recursive functions or nonlinear arithmetic (confirmed empirically in `Checkout.Pricing` `QF_NIA`!). | Falsify-First differential PBT catches real regressions in `<10 ms`; when equivalence cannot be proved UNSAT, fail closed as `Equivalence Unknown (Review Required)` — never false auto-approval! |
| **False Comfort from `BoundedProved(k)`** | A bug appearing only at `len > k` (e.g., `k = 6` vs `len = 10`) could slip past bounded unrolling. | Strictly label `BoundedProved(k)` separately from `Proved`, NEVER authorize check erasure from `BoundedProved(k)`, and pair with PBT over larger sizes (`len` up to `max`). |
| **Migration Friction from v3.3** | Existing 152 `.tt` files use `level L1/L3` and `@complete`. | Provide mechanical `tautc migrate --vnext` that strips `level`/`@complete`, converts `match outcome` body-clones to clean pure bodies + independent laws, and flags unwired `.mjs` runtimes. |
