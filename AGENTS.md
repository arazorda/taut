# Taut — Agent & Contributor Guidelines

## Ground Truth
- **Frozen Spec:** Read [`SPEC.md`](SPEC.md) (**v3.3 — Frozen Phase-0 Baseline**) before designing or implementing any feature.
- **Capability Discovery:** Consult [`CAPABILITIES.md`](CAPABILITIES.md) or run `tautc docs` / `tautc docs "<query>"` before writing helpers, adding dependencies, or assuming a feature is absent.
- **Native Compiler Target:** Phase 1+ (`tautc`) is written directly in stock **Blood `0.0.22+`** (NO `blood-ml` translation layer) under `compiler/`.

## Phase 1 Engineering Rules (`compiler/`)
1. **Stock Blood `0.0.22+` Direct Workspace:** Keep all native compiler code under `compiler/workspace.blood` and acyclic packages in `compiler/pkg/*`. Prefer zero-copy `view str`, `Bytes`, `std.mem.take`/`replace`, and avoid known upstream traps (`anomalyco/blood#3783` nested `Option<view V>` matches; `anomalyco/blood#4200` heavy cold `match` arms inside recursive functions).
2. **100% Differential Parity vs Frozen Phase 0:** Every compiler pass in `tautc` must match the frozen Phase 0 TypeScript/Z3 oracle differentially (`compiler/tests/diff_*.ts`) on both **Node (V8)** and **Bun (JSC)**.
3. **Sanitizer & Release Hygiene:** Every commit touching `compiler/` must pass `blood check`, `blood test`, `blood test --asan`, `blood test --ubsan`, and produce a libc-only release binary (`blood build --release --opt 3 --lto thin taut_driver.main`).
4. **No Accidental Cache Commits:** Never stage `.blood/` or `compiler/.blood/`.

## Reporting & Logging Blood Bugs & Workarounds (`BLOOD_ISSUES.md`)
Whenever ANY contributor or agent encounters a suspected bug, compiler crash, unexpected refusal, sanitizer/codegen defect, stdlib gap/bug, OR writes a workaround for a stock Blood `0.0.22+` quirk:
1. **Log it immediately in [`BLOOD_ISSUES.md`](BLOOD_ISSUES.md)** using the template in that file (title, kind `bug | stdlib | workaround | ergonomics`, `blood --version`, OS, minimal standalone `.blood` reproducer, exact command + error/output, workaround applied, and `compiler/` file:line where the workaround lives).
2. **Surface it on the board** tagged `[blood-bug]` or `[blood-workaround]` so we can track and review everything for filing upstream issues on `anomalyco/blood`.
3. **Do NOT file external GitHub issues unilaterally** — wait for review/decision before filing upstream.

## Frozen Phase 0 Reference Oracle (Read-Only)
Do **not** modify `phase0/0a-kernel/`, `phase0/0b-verify/`, or `phase0/0c-js-bench/`. Historical Phase 0 engineering rules preserved for context:
1. **Executable Reference Interpreter is the Oracle:** Every numeric, text, array, pattern-matching, and contract-evaluation rule in `SPEC.md` §2–§4 is implemented in `phase0/0a-kernel/` with matching adversarial tests.
2. **One Shared Pattern Decision Tree:** Interpreter, exhaustiveness checker, VC generator, and JS lowering consume the exact same typed pattern decision tree (per-alternative VCs for or-patterns; never merge refinements across disjuncts).
3. **Zero Silent Spec Weakening:** Never weaken a contract, add an unchecked axiom, or change numeric/domain semantics to make a proof pass.
4. **Dual-Engine Verification:** Run every Phase 0A/0C runtime check on both **Node (V8)** and **Bun (JSC)**.
5. **Deterministic Z3 Hygiene:** Always use fresh Z3 `(reset)` per VC, canonical SMT-LIB2 emission order, `random_seed=0`, and deterministic `rlimit` (never wall-clock timeouts).
