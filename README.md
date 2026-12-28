# Taut

> A clean-break, human-auditable, AI-authored verified programming language compiling to ultra-fast, boundary-safe modern JavaScript (ES Modules + strict `.d.ts`/`.d.mts` + Source Map v3).

Authoritative specification: [SPEC.md](SPEC.md) (**v3.3**).

## What Taut Delivers

- **Proof-Verified Business Logic (`L2`/`L3`):** Built-in exact `Int` (53-bit checked), `Int32`, `WrapInt32`, `BigInt`, `Decimal53(s)`, `DecimalBig(s)`, nominal `domain` bounds, cross-field struct `invariant`s, `opaque` types, `requires`/`ensures`, full-outcome determinacy, and Z3-backed SMT verification with offline `.tmi` FP7 proof caching.
- **Hostile-JS-Safe Boundary Facades:** Every exported `pub export fn`, `pub view`, `pub let`, and `remote fn` validates external JS inputs (`Proxy`, `__proto__`, sparse arrays, lone UTF-16 surrogates, `NaN`/`-0`, precision loss, `32 MiB` byte cap, 32-object DAG budget) and returns frozen tagged results with strict `.d.ts`/`.d.mts` definitions.
- **Structured Concurrency & Deterministic Simulation:** Explicit `Scope`/`Async`/`Ref` capabilities, zero runtime overhead on sync builds (`0 B`), pay-as-you-go `_taut_async.mjs` (`2,523 B` gz) & `_taut_sim.mjs` (`4,257 B` gz), and DPOR+shrinking simulation testing (`tautc test --sim --dpor --shrink`).
- **Verified UI (`View(M)`) & Shared `remote fn`:** Finite HTML5 content-model bitset, compile-time XSS & a11y checks, zero-user-Hooks React 19 adapter (`_taut_ui.mjs` `4,666 B` gz), typed wire RPC (`_taut_rpc.mjs` `1,348 B` gz), View Witness Tables (`tautc audit --witnesses`), and hole-emitting JSX migration (`tautc import-jsx`).
- **Proof-Guided JS Optimization (Phase 4):** Bare-`Proved` safety-check erasure inside pure sync `L2`/`L3` functions, downward-closed `L0`/`L1`/`view`/`Let`-alias taint tracking, certified pure `Array` loop fusion (`/* taut-fused */`), constant-scale `_d53MulHalfEven`, `while (true)` TCO with per-iteration closure snapshots, and zero-`BigInt` safe-number facade `requires` guards.
- **v1.0 Developer Experience (Phase 5A):** `taut.toml` project manifest, `tautc init` (`core`/`async`/`ui` templates), file/directory `tautc fmt [--check|--write]`, VLQ v3 sourcemaps (`--sourcemap`), realm-partitioned `package.json` `"exports"` (`--emit-pkg-json`), and native Language Server Protocol (`tautc lsp`).

## Quickstart

### Build `tautc` (stock Blood `0.0.25+`)

```bash
cd compiler
blood build --release --opt 3 --lto thin taut_driver.main -o /usr/local/bin/tautc
```

### Scaffold, Check, Verify, Build & Run LSP

```bash
tautc init my-app --template core      # L3 verified ledger core (+ test)
# or: --template ui                    # L3 verified counter machine + View(M)
# or: --template async                 # L1 structured-concurrency server (Scope/Ref + DPOR simulate)
cd my-app
tautc check                            # reads taut.toml (or pass <project-root>)
tautc fmt --check src                  # check formatting (or --write to format in place)
tautc verify                           # Z3 verification + FP7 proof cache (core / ui L3 templates)
tautc test                             # run unit tests (or --sim --dpor --shrink for async simulate)
tautc build --js --verified --opt --sourcemap --emit-pkg-json --out dist   # core/ui (L3)
# or for async (L1): tautc build --js --opt --sourcemap --emit-pkg-json --out dist
tautc lsp --stdio                      # stdio LSP 3.17 server for editors
```

## Measured Performance & Binary Stats (Phase 5A / v1.0.0 — Commit 158)

Measured on `darwin/arm64` · `blood 0.0.25 (store vintage #e480e909)` · `Z3 5.5.0` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`):

| Metric | Measured Result |
|---|---|
| Release binary (`--opt 3 --lto thin`) | **`7.68 MiB`** (`8,054,163 B`), libc-only (`/usr/lib/libSystem.B.dylib`) |
| Compiler test suite (`normal` / `--asan` / `--ubsan`) | **`180/180 PASS`** (0 leaks, 0 ASan/UBSan issues) |
| Sync-only UI/RPC/Async runtime overhead | **`0 B`** |
| `_taut_async.mjs` / `_taut_sim.mjs` | `2,523 B` / `4,257 B` `gzip -9` |
| `_taut_ui.mjs` / `_taut_rpc.mjs` | `4,666 B` / `1,348 B` `gzip -9` |
| V8 `--trace-deopt` steady-state audit | **`0` deopts** in emitted core functions |
| Phase 5A exit gate (`bun run test:phase5a`) | **`71/71 PASS`** (`319.3 s`, `0` zombie `z3`) |

### `bench_phase4.ts` (`--verified --opt` vs. Hand-Written Exact-Math Validated JS)

| Workload | Bun (JSC) Def → Opt | Bun `Opt/Hand` | Node (V8) Def → Opt | Node `Opt/Hand` |
|---|---:|---:|---:|---:|
| `ledger.transfer (facade)` | `310.6 → 297.4 ns` | **`1.119x`** | `269.2 → 246.5 ns` | **`1.162x`** |
| `inventory.reserve (facade)` | `32.4 → 33.1 ns` | **`1.332x`** | `76.4 → 74.8 ns` | **`1.379x`** |
| `invoice.50 items (facade)` | `1,776.4 → 1,758.5 ns` | **`1.148x`** | `3,023.7 → 2,976.8 ns` | **`1.256x`** |
| `ledger (internal fast path)` | `12.5 → 6.5 ns` (`1.94x`) | **`0.997x`** | `12.3 → 2.8 ns` (`4.45x`) | **`0.306x`** |
| `inventory (internal fast path)` | `3.6 → 3.1 ns` (`1.17x`) | **`0.989x`** | `4.3 → 2.8 ns` (`1.53x`) | **`0.941x`** |
| `invoice.50 (internal fast path)` | `55.7 → 45.6 ns` (`1.22x`) | **`0.871x`** | `56.6 → 30.6 ns` (`1.85x`) | **`0.676x`** |
| `map \|> count_by (1k, fused)` | `19,484.2 → 771.8 ns` (`25.2x`) | **`1.021x`** | `3,745.0 → 544.2 ns` (`6.9x`) | **`1.067x`** |
| `map \|> all (1k, fused)` | `14,737.4 → 636.0 ns` (`23.2x`) | **`0.941x`** | `3,580.7 → 512.5 ns` (`7.0x`) | **`0.996x`** |

Peak `Opt/Hand`: **Bun `1.332x`**, **Node `1.379x`** (both well under the `1.50x` stretch target and `2.00x` hard gate).

## Guarantees vs. Non-Guarantees

| Taut Guarantees | Taut Explicitly Does NOT Guarantee |
|---|---|
| Checked exact arithmetic (`Int`, `Int32`, `Decimal53`, `BigInt`) matching interpreter & emitted JS | Protection against a compromised JS runtime, host OS, or malicious `foreign fn` implementation |
| Full hostile-JS ingress validation on every `pub export fn`, `pub view`, `pub let`, and `remote fn` | Unchecked performance when crossing the public boundary with large nested object graphs |
| Bare-`Proved` check erasure ONLY for pure sync `L2`/`L3` functions with downward-closed `Proved` callees & zero unverified `TopDecl`/first-class references | Check erasure for `L0`/`L1`, `ProvedModulo` (`assume`, `foreign fn`), `view`, `machine`, or `async` functions |
| HTML5 content-model & compile-time XSS/a11y enforcement on all `View(M)` elements | Runtime correctness of arbitrary third-party React/DOM components wrapped via `foreign component` |
| Deterministic DPOR scheduling & trace shrinking inside `simulate` tests | Formal liveness/fairness proofs across arbitrary real-world OS network partitions |

## Documentation & Frozen Phase Reports

- [SPEC.md](SPEC.md) — Authoritative Language & Verification Specification (v3.3)
- [compiler/PHASE1_REPORT.md](compiler/PHASE1_REPORT.md) — Phase 1: Native Blood Compiler & JS Backend (`phase1-freeze` `a6b01b5`)
- [compiler/PHASE2_REPORT.md](compiler/PHASE2_REPORT.md) — Phase 2: Z3 Verification Engine & State Machines (`phase2-freeze` `af9252a`)
- [compiler/PHASE3A_REPORT.md](compiler/PHASE3A_REPORT.md) — Phase 3A: Structured Async, Static DI, FFI & DPOR Simulation (`phase3a-freeze` `e2c06ac`)
- [compiler/PHASE3B_REPORT.md](compiler/PHASE3B_REPORT.md) — Phase 3B: `Taut UI`, React 19 Adapter, Shared `remote fn` & `import-jsx` (`phase3b-freeze` `5441241`)
- [compiler/PHASE4_REPORT.md](compiler/PHASE4_REPORT.md) — Phase 4: Proof-Guided Optimization, Certified Loop Fusion & Facade Fast Paths (`phase4-freeze` `7aabe66`)
- [compiler/PHASE5A_REPORT.md](compiler/PHASE5A_REPORT.md) — Phase 5A: v1.0 DX, `taut_lsp`, VLQ v3 Sourcemaps & Packaging (Commit 158)

## Prerequisites

- **Blood** `>= 0.0.25` (to build `tautc` from source)
- **Z3** `>= 4.13` (verified on `5.5.0`)
- **Bun** `>= 1.4` (verified on `1.4.5`) and/or **Node** `>= 24` (verified on `v26.15.1`)
