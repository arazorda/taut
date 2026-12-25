# Taut

> A clean-break, human-auditable, AI-authored verified programming language compiling to ultra-performant modern JavaScript (ES Modules + `.d.ts`).

Authoritative frozen baseline specification: [SPEC.md](SPEC.md) (**v3.3 — Frozen Phase-0 Baseline**).

## Current Stage: Phase 0 (Empirical Falsification Spike)

**Zero `blood-ml` compiler code is written until Phase 0 passes its hard falsifiable gates.**

| Directory | Deliverable | Goal |
|---|---|---|
| [`phase0/0a-kernel/`](phase0/0a-kernel/) | Throwaway parser, typechecker & **Executable Reference Interpreter** | Lock exact v3.3 semantics (statement termination, `HeadExpr`, or-patterns, checked `Int`/`Int32`/`Decimal53`/`BigInt`, `MathInt`/`MathDecimal` contracts) + adversarial test suite. |
| [`phase0/0b-verify/`](phase0/0b-verify/) | VC generator → SMT-LIB2 + pinned Z3 runner | Prove 3 real decision cores (`ledger.tt`, `inventory.tt`, `invoice.tt`) with path-sensitive well-definedness, full-outcome determinacy, `SpecMirrorsBody`, and Z3 `audit --diff`. |
| [`phase0/0c-js-bench/`](phase0/0c-js-bench/) | Emitted ESM + `.d.ts` + hostile JS boundary suite + V8/JSC benchmarks | Verify hostile boundary defenses (Proxies, sparse arrays, lone surrogates, JSON truncation, 32-object DAG OOM, egress mutation) and `≤2×` speed vs. hand-written exact-math validated JS on Node (V8) & Bun (JSC). |
| [`phase0/0d-audit-pilot/`](phase0/0d-audit-pilot/) | Pre-registered 4-arm blinded audit pilot | Compare `TS+Effect`, `TS+contracts`, `Dafny-to-JS`, and `Taut` across 12 seeded defects (≥4 inside contracts) + frontier LLM Pass@3 repair runs. |

## Prerequisites
- **Node** `>= 24` (verified on `v26.15.1` V8)
- **Bun** `>= 1.4` (verified on `1.4.5` JSC)
- **Z3** pinned `4.13+` / `4.15.x` (required starting in Phase 0B; install via `brew install z3`)
