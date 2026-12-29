# Taut

> A clean-break, human-auditable, AI-authored verified programming language compiling to ultra-fast, boundary-safe modern JavaScript (ES Modules + strict `.d.ts`/`.d.mts` + Source Map v3).

Authoritative specification: [SPEC.md](SPEC.md) (**v3.3**).

## What Taut Delivers

- **Proof-Verified Business Logic (`L2`/`L3`):** Built-in exact `Int` (53-bit checked), `Int32`, `WrapInt32`, `BigInt`, `Decimal53(s)`, `DecimalBig(s)`, nominal `domain` bounds, cross-field struct `invariant`s, `opaque` types, `requires`/`ensures`, full-outcome determinacy, and Z3-backed SMT verification with offline `.tmi` FP7 proof caching.
- **Hostile-JS-Safe Boundary Facades:** Every exported `pub export fn`, `pub view`, `pub let`, and `remote fn` validates external JS inputs (`Proxy`, `__proto__`, sparse arrays, lone UTF-16 surrogates, `NaN`/`-0`, precision loss, `32 MiB` byte cap, 32-object DAG budget) and returns frozen tagged results with strict `.d.ts`/`.d.mts` definitions.
- **Structured Concurrency & Deterministic Simulation:** Explicit `Scope`/`Async`/`Ref` capabilities, zero runtime overhead on sync builds (`0 B`), pay-as-you-go `_taut_async.mjs` (`2,523 B` gz) & `_taut_sim.mjs` (`4,257 B` gz), and DPOR+shrinking simulation testing (`tautc test --sim --dpor --shrink`).
- **Verified UI (`View(M)`) & Shared `remote fn`:** Finite HTML5 content-model bitset, compile-time XSS & a11y checks, zero-user-Hooks React 19 adapter (`_taut_ui.mjs` `4,666 B` gz), typed wire RPC (`_taut_rpc.mjs` `1,348 B` gz), View Witness Tables (`tautc audit --witnesses`), and hole-emitting JSX migration (`tautc import-jsx`).
- **Proof-Guided JS Optimization (Phase 4):** Bare-`Proved` safety-check erasure inside pure sync `L2`/`L3` functions, downward-closed `L0`/`L1`/`view`/`Let`-alias taint tracking, certified pure `Array` loop fusion (`/* taut-fused */`), constant-scale `_d53MulHalfEven`, `while (true)` TCO with per-iteration closure snapshots, and zero-`BigInt` safe-number facade `requires` guards.
- **v1.0 Developer Experience (Phase 5A):** `taut.toml` project manifest, `tautc init` (`core`/`async`/`ui`/`spa`/`fullstack` templates), offline capability catalog (`tautc docs` & [CAPABILITIES.md](CAPABILITIES.md)), file/directory `tautc fmt [--check|--write]`, VLQ v3 sourcemaps (`--sourcemap`), realm-partitioned `package.json` `"exports"` (`--emit-pkg-json`), and native Language Server Protocol (`tautc lsp`).
- **Native C99 + Perceus RC Backend (Phase 5B):** `tautc build --c` (clean C99 ABI library) and `tautc build --native` (standalone libc-only binary via `cc -std=c99 -O2`), reusing the shared `CoreModule` IR and `ProvedErasureSet` bare-`Proved` check erasure with freestanding `taut_rt.h` (`23,847 B`, **`3.4–43.7x` faster** than JS facades on the 3 L3 cores).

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
# or: --template spa                   # Zero-React pure client SPA (Machine + View + App)
# or: --template fullstack             # 6-layer vertical slice (Domain/Machine/Api/Server/View/Client)
# or: --template async                 # L1 structured-concurrency server (Scope/Ref + DPOR simulate)
tautc docs                             # Offline capability map (or: tautc docs "<task>")
cd my-app
tautc check                            # reads taut.toml (or pass <project-root>)
tautc fmt --check src                  # check formatting (or --write to format in place)
tautc verify                           # Z3 verification + FP7 proof cache (core / ui L3 templates)
tautc test                             # run unit tests (or --sim --dpor --shrink for async simulate)
tautc build --js --verified --opt --sourcemap --emit-pkg-json --out dist   # core/ui (L3)
# or for async (L1): tautc build --js --opt --sourcemap --emit-pkg-json --out dist
tautc lsp --stdio                      # stdio LSP 3.17 server for editors
```

## Measured Performance & Binary Stats (Phase 5B — Commit 169)

Measured on `darwin/arm64` · `blood 0.0.25 (store vintage #e480e909)` · `Z3 5.5.0` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`):

| Metric | Measured Result |
|---|---|
| Release binary (`--opt 3 --lto thin`) | **`8.00 MiB`** (`8,384,659 B`, **`3,949 B` headroom** under `8.00 MiB`), libc-only (`/usr/lib/libSystem.B.dylib`) |
| Compiler test suite (`normal` / `--asan` / `--ubsan`) | **`191/191 PASS`** (0 leaks, 0 ASan/UBSan issues) |
| Sync-only UI/RPC/Async runtime overhead | **`0 B`** |
| `_taut_async.mjs` / `_taut_sim.mjs` | `2,523 B` / `4,257 B` `gzip -9` |
| `_taut_ui.mjs` / `_taut_rpc.mjs` | `4,666 B` / `1,348 B` `gzip -9` |
| Freestanding C99 runtime (`taut_rt.h`) | **`23,847 B`** (`diff_phase5b.ts`: **`681/681`** Bun & Node) |
| Phase 5A regression gate (`run_phase5a_gate.ts`) | **`71/71 PASS`** (`337.1 s`, P4 peak `Opt/Hand`: Bun **`1.32x`**, Node **`1.34x`**) |
| Phase 5B exit gate (`bun run test:phase5b`) | **`5/5 PASS`** (`375.8 s`, `0` zombie `z3`) |

### `bench_phase4.ts` (`--verified --opt` vs. Hand-Written Exact-Math Validated JS)

| Workload | Bun (JSC) Def → Opt | Bun `Opt/Hand` | Node (V8) Def → Opt | Node `Opt/Hand` |
|---|---:|---:|---:|---:|
| `ledger.transfer (facade)` | `327.9 → 313.5 ns` | **`1.119x`** | `277.6 → 251.5 ns` | **`1.152x`** |
| `inventory.reserve (facade)` | `34.3 → 35.5 ns` | **`1.381x`** | `79.0 → 77.0 ns` | **`1.361x`** |
| `invoice.50 items (facade)` | `1,869.5 → 1,839.6 ns` | **`1.140x`** | `3,101.5 → 3,034.3 ns` | **`1.234x`** |
| `ledger (internal fast path)` | `13.5 → 7.1 ns` (`1.90x`) | **`1.001x`** | `12.6 → 2.8 ns` (`4.49x`) | **`0.305x`** |
| `inventory (internal fast path)` | `3.9 → 3.3 ns` (`1.17x`) | **`0.988x`** | `4.4 → 2.9 ns` (`1.53x`) | **`0.941x`** |
| `invoice.50 (internal fast path)` | `54.4 → 38.1 ns` (`1.43x`) | **`0.796x`** | `58.7 → 31.5 ns` (`1.86x`) | **`0.673x`** |
| `map \|> count_by (1k, fused)` | `21,075.8 → 732.7 ns` (`28.8x`) | **`1.101x`** | `3,862.0 → 563.0 ns` (`6.9x`) | **`0.990x`** |
| `map \|> all (1k, fused)` | `16,016.5 → 643.4 ns` (`24.9x`) | **`1.033x`** | `3,693.5 → 526.2 ns` (`7.0x`) | **`1.011x`** |

Peak `Opt/Hand`: **Bun `1.381x`**, **Node `1.361x`** (both well under the `1.50x` stretch target and `2.00x` hard gate).

## Guarantees vs. Non-Guarantees

| Taut Guarantees | Taut Explicitly Does NOT Guarantee |
|---|---|
| Checked exact arithmetic (`Int`, `Int32`, `Decimal53`, `BigInt`) matching interpreter & emitted JS | Protection against a compromised JS runtime, host OS, or malicious `foreign fn` implementation |
| Full hostile-JS ingress validation on every `pub export fn`, `pub view`, `pub let`, and `remote fn` | Unchecked performance when crossing the public boundary with large nested object graphs |
| Bare-`Proved` check erasure ONLY for pure sync `L2`/`L3` functions with downward-closed `Proved` callees & zero unverified `TopDecl`/first-class references | Check erasure for `L0`/`L1`, `ProvedModulo` (`assume`, `foreign fn`), `view`, `machine`, or `async` functions |
| HTML5 content-model & compile-time XSS/a11y enforcement on all `View(M)` elements | Runtime correctness of arbitrary third-party React/DOM components wrapped via `foreign component` |
| Deterministic DPOR scheduling & trace shrinking inside `simulate` tests | Formal liveness/fairness proofs across arbitrary real-world OS network partitions |

## Documentation & Frozen Phase Reports

- [CAPABILITIES.md](CAPABILITIES.md) — Auto-generated Offline Capability Inventory (also searchable via `tautc docs`)
- [SPEC.md](SPEC.md) — Authoritative Language & Verification Specification (v3.3)
- [compiler/PHASE1_REPORT.md](compiler/PHASE1_REPORT.md) — Phase 1: Native Blood Compiler & JS Backend (`phase1-freeze` `a6b01b5`)
- [compiler/PHASE2_REPORT.md](compiler/PHASE2_REPORT.md) — Phase 2: Z3 Verification Engine & State Machines (`phase2-freeze` `af9252a`)
- [compiler/PHASE3A_REPORT.md](compiler/PHASE3A_REPORT.md) — Phase 3A: Structured Async, Static DI, FFI & DPOR Simulation (`phase3a-freeze` `e2c06ac`)
- [compiler/PHASE3B_REPORT.md](compiler/PHASE3B_REPORT.md) — Phase 3B: `Taut UI`, React 19 Adapter, Shared `remote fn` & `import-jsx` (`phase3b-freeze` `5441241`)
- [compiler/PHASE4_REPORT.md](compiler/PHASE4_REPORT.md) — Phase 4: Proof-Guided Optimization, Certified Loop Fusion & Facade Fast Paths (`phase4-freeze` `7aabe66`)
- [compiler/PHASE5A_REPORT.md](compiler/PHASE5A_REPORT.md) — Phase 5A: v1.0 DX, `taut_lsp`, VLQ v3 Sourcemaps & Packaging (`phase5a-freeze` `46dc63f`)
- [compiler/PHASE5B_REPORT.md](compiler/PHASE5B_REPORT.md) — Phase 5B: Native C99 + Perceus RC Backend (`--c` / `--native`, Commit 169)

## Prerequisites

- **Blood** `>= 0.0.25` (to build `tautc` from source)
- **Z3** `>= 4.13` (verified on `5.5.0`)
- **Bun** `>= 1.4` (verified on `1.4.5`) and/or **Node** `>= 24` (verified on `v26.15.1`)
