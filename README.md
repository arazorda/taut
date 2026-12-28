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

## Measured Performance & Binary Stats (Phase 5A / v1.0.0 — Commit 159)

Measured on `darwin/arm64` · `blood 0.0.25 (store vintage #e480e909)` · `Z3 5.5.0` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`):

| Metric | Measured Result |
|---|---|
| Release binary (`--opt 3 --lto thin`) | **`7.68 MiB`** (`8,054,179 B`), libc-only (`/usr/lib/libSystem.B.dylib`) |
| Compiler test suite (`normal` / `--asan` / `--ubsan`) | **`181/181 PASS`** (0 leaks, 0 ASan/UBSan issues) |
| Sync-only UI/RPC/Async runtime overhead | **`0 B`** |
| `_taut_async.mjs` / `_taut_sim.mjs` | `2,523 B` / `4,257 B` `gzip -9` |
| `_taut_ui.mjs` / `_taut_rpc.mjs` | `4,666 B` / `1,348 B` `gzip -9` |
| V8 `--trace-deopt` steady-state audit | **`0` deopts** in emitted core functions |
| Phase 5A exit gate (`bun run test:phase5a`) | **`71/71 PASS`** (`322.2 s`, `0` zombie `z3`) |

### `bench_phase4.ts` (`--verified --opt` vs. Hand-Written Exact-Math Validated JS)

| Workload | Bun (JSC) Def → Opt | Bun `Opt/Hand` | Node (V8) Def → Opt | Node `Opt/Hand` |
|---|---:|---:|---:|---:|
| `ledger.transfer (facade)` | `310.9 → 296.6 ns` | **`1.111x`** | `272.0 → 245.7 ns` | **`1.160x`** |
| `inventory.reserve (facade)` | `32.7 → 33.2 ns` | **`1.321x`** | `77.3 → 75.3 ns` | **`1.352x`** |
| `invoice.50 items (facade)` | `1,769.0 → 1,757.2 ns` | **`1.158x`** | `3,017.4 → 2,989.9 ns` | **`1.274x`** |
| `ledger (internal fast path)` | `12.5 → 6.4 ns` (`1.95x`) | **`0.990x`** | `12.3 → 2.8 ns` (`4.47x`) | **`0.307x`** |
| `inventory (internal fast path)` | `3.5 → 3.0 ns` (`1.16x`) | **`0.977x`** | `4.3 → 2.8 ns` (`1.54x`) | **`0.914x`** |
| `invoice.50 (internal fast path)` | `54.0 → 46.9 ns` (`1.15x`) | **`0.899x`** | `57.1 → 30.5 ns` (`1.87x`) | **`0.675x`** |
| `map \|> count_by (1k, fused)` | `19,376.1 → 787.2 ns` (`24.6x`) | **`1.072x`** | `3,761.7 → 550.4 ns` (`6.8x`) | **`1.056x`** |
| `map \|> all (1k, fused)` | `14,782.4 → 718.0 ns` (`20.6x`) | **`1.055x`** | `3,548.5 → 484.3 ns` (`7.3x`) | **`1.024x`** |

Peak `Opt/Hand`: **Bun `1.321x`**, **Node `1.352x`** (both well under the `1.50x` stretch target and `2.00x` hard gate).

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
- [compiler/PHASE5A_REPORT.md](compiler/PHASE5A_REPORT.md) — Phase 5A: v1.0 DX, `taut_lsp`, VLQ v3 Sourcemaps & Packaging (Commit 159)

## Prerequisites

- **Blood** `>= 0.0.25` (to build `tautc` from source)
- **Z3** `>= 4.13` (verified on `5.5.0`)
- **Bun** `>= 1.4` (verified on `1.4.5`) and/or **Node** `>= 24` (verified on `v26.15.1`)
