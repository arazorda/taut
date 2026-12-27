# Taut Phase 4 Exit-Gate Report (Proof-Guided JS Optimization, Certified Loop Fusion, & Facade Fast Paths)

> **Status:** **PASS — 69/69 exit-gate steps green (`45/45` Phase 1 + `8/8` Phase 2 + `6/6` Phase 3A + `5/5` Phase 3B + `5/5` Phase 4, `313.4 s` total) — Release Candidate (Commit 143)**
> **Commit Series:**
> - **Commit 141 (`b6036c8`):** Blood `0.0.25 (store vintage #e480e909)` compiler upgrade — removed `195` `BI-004` workarounds, migrated `taut_base/src/hash.blood` to pure `std.crypto.sha256` (`BI-002`), fixed `check_module.blood` ownership, removed stale `compiler/.blood/`, updated `BLOOD_ISSUES.md` (`BI-007` `#9515`, `BI-008` `#9514`, re-verified `BI-003` `#7331` & `BI-005` `#7330`), and measured release binary sizes (`--opt 3` `7.26 MiB`, `--opt s` `5.73 MiB`, `--opt z` `4.13 MiB`, libc-only).
> - **Commit 142 (`e080f8d`):** Milestone 4.1 — `opt_pass.blood` (`JsOptConfig`), `proof_cert.blood` (`ProvedErasureSet` certification), bare-`Proved` safety-check erasure inside pure sync L2/L3 functions, `--opt` / `--verified --opt` / `--erase-proved-checks` CLI & cache keying (`COMPILER_CACHE_VERSION = "tautc-phase4-c142"`).
> - **Commit 143 (this commit):** Milestones 4.2–4.4 — certified pure `Array` pipeline fusion (`/* taut-fused */` with fail-closed `is_fusion_certified_expr`, type-checked `is_safe_bounded_arith` for `Int`/`Int32`/`WrapInt32`, `ty_may_trap_construct` for invariant/domain `StructLit`, `RecordLit.spread` check, `StmtKind.Let` guard), inline `Array` HOF loops (`expr_has_control_effect`), constant-scale `Decimal.mul` specialization to `_d53MulHalfEven`, bare-`Proved` direct `new _S$` construction & opaque/param check erasure, TCO param-check hoisting above `while (true)` + per-iteration `const p = _lpN;` closure snapshots, V8/JSC public facade fast paths (direct safe-number `requires` guards without `BigInt`, direct `new _S$` struct ingress with inline cross-field invariant check, `ty_is_statically_flat` `_Budget` elision with `32 MiB` byte-cap guard), downward-closed `L0`/`L1`/unverified/`foreign` callee taint fixpoint in `proof_cert.blood` (with pure builtin `Core.*` exemption), human-mode typecheck error output on `stderr` in `verify_cli.blood`, `diff_phase4.ts`, `bench_phase4.ts`, `run_phase4_gate.ts`, `package.json` `test:phase4`, and `PHASE4_REPORT.md`; `COMPILER_CACHE_VERSION = "tautc-phase4-c143"`.
> **Toolchain:** `blood 0.0.25 (store vintage #e480e909)` · `Z3 version 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase4` (`package.json` → `compiler/tests/run_phase4_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`), `compiler/PHASE3A_REPORT.md` (`phase3a-freeze` `e2c06ac`), and `compiler/PHASE3B_REPORT.md` (`phase3b-freeze` `5441241`) untouched.

---

## 1. Architecture Overview

Phase 4 layers semantics-preserving and proof-certified optimizations onto `taut_js` and `taut_verify` **without weakening a single public JS boundary check** (`diff_js_boundary.ts` `20/20`, `diff_matrix.ts` `2,506/2,506`) and without changing unverified trap order:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `taut_js/src/opt_pass.blood` | 936 | `JsOptConfig`, `erased-proved=[...]` header formatting, `is_safe_bounded_arith` (type-checked `Int`/`Int32`/`WrapInt32`, fail-closed on `Decimal`/`BigInt`/float), `ty_may_trap_construct` (rejects invariants/domains/opaques), `is_fusion_certified_expr` (incl. `RecordLit.spread` & `StmtKind.Let` guards), `try_emit_fused_array_pipeline`, `try_emit_inline_array_hof` (`expr_has_control_effect`), `_d53MulHalfEven` helpers |
| `taut_js/src/emit_expr.blood` | 18,716 | Wires certified loop fusion, inline `Array` HOF loops, constant-scale `_d53MulHalfEven`, bare-`Proved` direct `new _S$` struct construction, opaque-read check erasure, and erased `i53`/`i32`/`d53` arithmetic |
| `taut_js/src/emit_module.blood` | 2,434 | Restores `while (true)` TCO for lambda-containing loops with per-iteration `const p = _lpN;` snapshots (`captures_lam`, collision-free `_lpN` loop vars), hoists initial param domain checks above `while (true)` |
| `taut_js/src/facade.blood` | 4,260 | Safe-number fast `requires` guards (eliminates `BigInt(...)` on `Int`/`Int32`/`WrapInt32`/`Decimal53`/`Array.len`), direct `new _S$` struct ingress (inline `_checkStruct$` when cross-field invariants exist), `ty_is_statically_flat` `_Budget` elision (keeps `_Budget` for `Array`/recursive/multi-`Text` > `32 MiB`) |
| `taut_js/src/runtime.blood` | 1,047 | Exact `_d53MulHalfEven(a, b, div, divBig)` with exact `BigInt` fallback for `|a*b| > 9007199254740991` |
| `taut_js/src/js_tests.blood` | 1,481 | Unit tests for bare-`Proved` erasure, `lam_rec` `while (true)` + `const n = _lp0;`, certified fusion (`PosPair143`, `Box143`, `Big32`, `Small32`, `fused_rec_spread`), `_d53MulHalfEven`, direct `new _S$`, and inline `Array` HOFs |
| `taut_verify/src/proof_cert.blood` | 632 | `ProvedErasureSet` downward-closure fixpoint (`L2`/`L3` pure sync only; excludes `L0`/`L1`, `ProvedModulo`, `assume`, `foreign`, unverified, and transitive callers; exempts shadowed-free pure builtin `Core.*` imports); fixed `ast.stmts` indexing in `pc_collect_expr_callees` |
| `taut_verify/src/verify_tests.blood` | 3,483 | Regression tests for `L3Caller.let_calls_l1` exclusion, transitive `calls_calls_l1` exclusion, and `Billing.Invoice.compute_totals` staying certified |
| `taut_driver/src/main.blood` | 1,419 | `--opt`, `--verified --opt`, `--erase-proved-checks` (exit `2` without `--verified`), and cache-keyed JS build integration |
| `taut_driver/src/verify_cli.blood` | 1,093 | `print_verify_human` prints `tautc verify: ...` to `stderr` on typecheck failure instead of silent exit `1` |
| `taut_cache/src/fingerprints.blood` | 950 | `COMPILER_CACHE_VERSION = "tautc-phase4-c143"` |
| `taut_cache/src/incremental.blood` | 2,213 | Cache keying isolating `default`, `--opt`, `--verified --opt`, and `--runtime-check-specs` |
| `taut_cache/src/cache_tests.blood` | 484 | Updated `COMPILER_CACHE_VERSION == "tautc-phase4-c143"` assertion |
| `tests/diff_phase4.ts` | 1,362 | Dual-runtime Phase 4 differential equivalence, flag/erasure soundness, cache isolation, fusion positive/negative trap ordering, TCO `n=50_000` + direct param capture (`cap_direct = 150_000`), and automated V8 `--trace-deopt` 0-deopt audit |
| `tests/bench_phase4.ts` | 1,045 | Isolated child-process 5-alternating-triple benchmark (`default` vs `verified-opt` vs Phase 0C hand JS across all 6 core workloads + 2 internal 1k-element pure `Array` pipeline fusion workloads) |
| `tests/run_phase4_gate.ts` | 875 | Master 69-step Phase 4 exit-gate runner (`bun run test:phase4`) |

---

## 2. Compiler Health, Sanitizers, Release Binary, Runtime Sizes & Benchmarks

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`8 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | **`153/153 passed`** (`executed=38, cached=115, 0 fail/skip/refused`) | 100% pass | PASS |
| ASan | `blood test --asan` | **`153/153 passed`** (`executed=153, 0 leaks/ASan issues`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`153/153 passed`** (`executed=153, 0 UB`) | 0 UB | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`7.38 MiB`** (`7,740,114 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` (libc-only=`true`) | libc-only | PASS |
| Build time / RSS | `run_phase4_gate.ts` release build | **`670 ms`** (`669.7 ms`), **`peakRSS = 848.8 MiB`** (`890,044,416 B`) | measured | PASS |
| Non-UI sync UI/RPC cost | `SyncOnly` | **`0 B`** (`syncLeak = false`) | `0 B` | PASS |
| Async-only UI/RPC cost | `AsyncOnly` (`uses { Async }`, no UI/RPC) | **`0 B`** (`asyncHasAsync = true`, `asyncLeakUiRpc = false`) | `0 B` | PASS |
| `_taut_ui.mjs` size | `gzip -9` | **`9,251 B` raw / `4,666 B` gz** | `<= 4,736 B` gz | PASS |
| `_taut_rpc.mjs` size | `gzip -9` | **`2,689 B` raw / `1,348 B` gz** | `<= 1,536 B` gz | PASS |
| `_taut_async.mjs` / `_taut_sim.mjs` | `gzip -9` | **`2,523 B` / `4,257 B` gz** (`6,780 B` combined) | `<= 7,168 B` gz | PASS |
| Zombie Z3 check | PID-scoped descendant check (`ps -eo pid,ppid,comm`) | **`0` zombie processes** | `0` | PASS |
| Bun baseline bench (`JSC`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.91x`** (`ledger(f):1.16x inventory(f):1.33x invoice(f):1.15x ledger(i):1.91x inventory(i):1.24x invoice(i):1.02x`) | `<= 2.00x` | PASS |
| Node baseline bench (`V8`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.77x`** (`ledger(f):1.27x inventory(f):1.41x invoice(f):1.26x ledger(i):1.45x inventory(i):1.77x invoice(i):1.35x`) | `<= 2.00x` | PASS |

---

## 3. Phase 4 Optimization Benchmarks (`bench_phase4.ts`) & V8 `--trace-deopt` Audit

Isolated child-process harness, **5 alternating triples** per workload, **64-entry varied ring-buffer pools**, compared against the exact frozen Phase 0C hand-written exact-arithmetic validated JS baselines. Hard gate: `Opt/Hand <= 2.00x` (stretch target: `<= 1.50x`), fusion gate: `Opt/Default < 0.85x`. Both engines emitted `/* taut-fused */` markers = **`2`**.

### 3.1 Bun `1.4.5` (JSC) — Peak `Opt/Hand = 1.339x` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `309.7 ns` | `296.1 ns` | `265.5 ns` | `1.046x` | **`1.115x`** | PASS |
| `inventory.reserve (facade)` | `33.2 ns` | `33.3 ns` | `24.8 ns` | `0.997x` | **`1.339x`** | PASS |
| `invoice.50 items (facade)` | `1,791.1 ns` | `1,783.6 ns` | `1,539.3 ns` | `1.004x` | **`1.159x`** | PASS |
| `ledger (internal fast path)` | `12.6 ns` | `6.2 ns` | `6.3 ns` | **`2.039x`** | **`0.980x`** | PASS |
| `inventory (internal fast path)` | `3.5 ns` | `3.0 ns` | `3.0 ns` | **`1.157x`** | **`0.982x`** | PASS |
| `invoice.50 (internal fast path)` | `53.6 ns` | `44.5 ns` | `57.1 ns` | **`1.205x`** | **`0.779x`** | PASS |
| `map \|> count_by (1k internal, fused)` | `19,462.4 ns` | `818.4 ns` | `868.6 ns` | **`0.042x` (`23.8x` faster)** | **`0.942x`** | PASS |
| `map \|> all (1k internal, fused)` | `14,626.0 ns` | `637.5 ns` | `674.5 ns` | **`0.044x` (`22.9x` faster)** | **`0.945x`** | PASS |

### 3.2 Node `v26.15.1` (V8 `14.6.202.34-node.59`) — Peak `Opt/Hand = 1.357x` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `268.8 ns` | `243.9 ns` | `212.1 ns` | `1.102x` | **`1.150x`** | PASS |
| `inventory.reserve (facade)` | `76.1 ns` | `74.9 ns` | `55.2 ns` | `1.017x` | **`1.357x`** | PASS |
| `invoice.50 items (facade)` | `2,975.3 ns` | `2,948.8 ns` | `2,398.9 ns` | `1.009x` | **`1.229x`** | PASS |
| `ledger (internal fast path)` | `12.1 ns` | `2.8 ns` | `9.0 ns` | **`4.411x`** | **`0.305x`** | PASS |
| `inventory (internal fast path)` | `4.2 ns` | `2.8 ns` | `2.9 ns` | **`1.525x`** | **`0.958x`** | PASS |
| `invoice.50 (internal fast path)` | `56.3 ns` | `30.4 ns` | `44.9 ns` | **`1.853x`** | **`0.677x`** | PASS |
| `map \|> count_by (1k internal, fused)` | `3,730.5 ns` | `525.3 ns` | `575.3 ns` | **`0.141x` (`7.1x` faster)** | **`0.913x`** | PASS |
| `map \|> all (1k internal, fused)` | `3,558.1 ns` | `495.3 ns` | `527.2 ns` | **`0.139x` (`7.2x` faster)** | **`0.939x`** | PASS |

### 3.3 V8 `--trace-deopt` Steady-State Audit

Executed inside `diff_phase4.ts` §6 under `node --trace-deopt` on `Billing.Ledger`, `Inventory.Reserve`, and `Billing.Invoice` compiled with `--verified --opt` (100,000 warmup calls followed by `=== STEADY_STATE_START ===` sentinel and 100,000 steady-state calls): **`0` steady-state TurboFan bailouts/deopts** referencing any emitted `_fn$`, `_in$`, `_d53`, `_fmtDec53`, `transfer`, `reserve`, or `compute_totals` function.

---

## 4. Master Phase 4 Exit Gate (`bun run test:phase4` — `69/69` Steps, `313.4 s`)

### 4.1 Phase 4 Steps (`5/5` PASS)

| Step | Runtime / Mode | Measured Result | Elapsed | Status |
|---|---|---|---:|---|
| `bun: diff_phase4.ts` | Bun `1.4.5` (JSC) | `PASS` (`423/423` checks, `zombieZ3 = 0`) | `730 ms` | PASS |
| `bun: bench_phase4.ts` | Bun `1.4.5` (JSC) | `PASS` (`peak Opt/Hand = 1.339x`, `markers = 2`) | `60,692 ms` | PASS |
| `node: diff_phase4.ts` | Node `v26.15.1` (V8) | `PASS` (`429/429` checks, `0` V8 deopts, `zombieZ3 = 0`) | `1,140 ms` | PASS |
| `node: bench_phase4.ts` | Node `v26.15.1` (V8) | `PASS` (`peak Opt/Hand = 1.357x`, `markers = 2`) | `35,905 ms` | PASS |
| `zero zombie z3 processes` | PID-scoped runner tree | `0 zombie z3 processes (runner PID tree)` | `21 ms` | PASS |

### 4.2 Phase 3B, Phase 3A, Phase 2 & Phase 1 Regression Steps (`64/64` PASS)

- **Phase 3B (`5/5` PASS):** `diff_phase3b.ts` **`558/558`** (Bun `1,480 ms` & Node `1,530 ms`, `zombieZ3=0`), `checkout_ui` (`L3 = 3/3 Proved`, `witnesses = 4`, `lowered = 1`, `56 ms`), `shadcn_wrappers` (`10` wrappers, max `18 LOC`, `build = true`, `tsc = OK`, `13 .d.mts`, `334 ms`), `ui/rpc` runtime sizes (`sync = 0 B`, `asyncOnly = 0 B`, `ui = 4,666 B gz`, `rpc = 1,348 B gz`, `9 ms`).
- **Phase 3A (`6/6` PASS):** `diff_phase3a.ts` **`417/417`** (Bun `1,009 ms` & Node `1,155 ms`, `zombieZ3=0`), async/sim runtime sizes (`syncAsync = 0 B`, `async = 2,523 B gz`, `sim = 4,257 B gz`, `total = 6,780 B / 7,168 B gz`, `5 ms`), `order_service.tt` L3 `verify --ci` (`reserve_cas = Proved`, `order_total = Proved`, `40 ms`), `sim_races.tt` `--sim --dpor --shrink` (Bun `54 ms` & Node `81 ms`, `bug=false(sw=3), cas_fixed=true`).
- **Phase 2 (`8/8` PASS):** `diff_verify.ts` PASS (Bun `6,651 ms` & Node `6,791 ms`), `diff_machine.ts` PASS (`tscStrict = OK`, Bun `1,670 ms` & Node `1,662 ms`), all 4 L3 cores `build --js --verified --ci` PASS (`ledger` `63 ms`, `inventory` `57 ms`, `invoice` `149 ms`, `checkout_machine` `100 ms`).
- **Phase 1 (`45/45` PASS, dual-runtime Bun & Node):** `blood check --all-errors` (`8 ms`), `blood test` (`153/153`, `5,174 ms`), `blood test --asan` (`153/153`, `13,839 ms`), `blood test --ubsan` (`153/153`, `8,060 ms`), release build (`7.38 MiB` libc-only, `670 ms`, `peakRSS = 848.8 MiB`), `diff_numerics` (`5,245`), `diff_syntax`, `diff_resolve` (`26`), `diff_typecheck_decls` (`42`), `diff_typecheck` (`918`), `diff_corpus` (`multimod 52`, `0` mismatches), `diff_opus_probes` (`555/565`, `10` allow), `diff_l1_trust` (`59`), `diff_eval` (`818`), `diff_js_core` (`52`, incl. `tco/closure-capture-in-tail-loop-50000` on BOTH Bun & Node), `diff_js_boundary` (`20`), `diff_gate2_probes` (`1,328`), `diff_matrix` (`2,506`), `fuzz_typecheck` (`24,500` ×2 + seeds `860001` `24,092` & `5550123` `24,374`, `0` uns/`0` fr/`0` cr), `fuzz_codegen` (`500` / `447`, `0` disc), `diff_cache` (`26` tests, warm `2 ms`, body `3 ms`), `diff_audit_cli` (`15`), and `bench_js_v1.ts` (`12/12 <= 2.00x`, Bun `1.91x` / Node `1.77x`).

---

## 5. Known Deferred Items (Tracked Outside Commit 143)

- `Array.filter` and `Array.any` codegen/fusion hooks exist in `taut_js`, pending wiring in `taut_typecheck/src/check_call.blood` and `taut_interp/src/{builtins,eval}.blood`; `Array.sum_by` remains contract-only (`ContractOnlyBuiltin`).
- `vcgen.blood` does not yet emit universal element-domain axioms for `Array(Int)` / `Array(Domain)` parameters on `Array.get` return-range VCs (`BoundsCheck` itself proves cleanly).
