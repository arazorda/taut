# Taut — Agent & Contributor Guidelines

## Ground Truth
- **Frozen Spec:** Read [`SPEC.md`](SPEC.md) (**v3.3 — Frozen Phase-0 Baseline**) before designing or implementing any feature.
- **No Premature Native Compiler Work:** Do **not** write **Blood `0.0.22+`** compiler code until Phase 0 (0A–0D) passes its documented Go/Pivot/Kill gates in `SPEC.md` §8.

## Phase 0 Engineering Rules
1. **Executable Reference Interpreter is the Oracle:** Every numeric, text, array, pattern-matching, and contract-evaluation rule in `SPEC.md` §2–§4 must be faithfully implemented in `phase0/0a-kernel/` with matching adversarial tests.
2. **One Shared Pattern Decision Tree:** Interpreter, exhaustiveness checker, VC generator, and JS lowering must consume the exact same typed pattern decision tree (per-alternative VCs for or-patterns; never merge refinements across disjuncts).
3. **Zero Silent Spec Weakening:** Never weaken a contract, add an unchecked axiom, or change numeric/domain semantics to make a Phase 0B proof pass. Surface solver/fragment gaps explicitly so the empirical feasibility test stays honest.
4. **Dual-Engine Verification:** Run every Phase 0A/0C runtime check on both **Node (V8)** and **Bun (JSC)**.
5. **Deterministic Z3 Hygiene:** Always use fresh Z3 `(reset)` per VC, canonical SMT-LIB2 emission order, `random_seed=0`, and deterministic `rlimit` (never wall-clock timeouts).
