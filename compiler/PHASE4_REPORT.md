# Taut Phase 4 Exit-Gate Report (Proof-Guided JS Optimization, Certified Loop Fusion, & Facade Fast Paths)

> **Status:** **PASS — 69/69 exit-gate steps green (`45/45` Phase 1 + `8/8` Phase 2 + `6/6` Phase 3A + `5/5` Phase 3B + `5/5` Phase 4, `333.0 s` total) — Release Candidate (Commit 144)**
> **Commit Series:**
> - **Commit 141 (`b6036c8`):** Blood `0.0.25 (store vintage #e480e909)` compiler upgrade — removed `195` `BI-004` workarounds, migrated `taut_base/src/hash.blood` to pure `std.crypto.sha256` (`BI-002`), fixed `check_module.blood` ownership, removed stale `compiler/.blood/`, updated `BLOOD_ISSUES.md` (`BI-007` `#9515`, `BI-008` `#9514`, re-verified `BI-003` `#7331` & `BI-005` `#7330`), and measured release binary sizes (`--opt 3` `7.26 MiB`, `--opt s` `5.73 MiB`, `--opt z` `4.13 MiB`, libc-only).
> - **Commit 142 (`e080f8d`):** Milestone 4.1 — `opt_pass.blood` (`JsOptConfig`), `proof_cert.blood` (`ProvedErasureSet` certification), bare-`Proved` safety-check erasure inside pure sync L2/L3 functions, `--opt` / `--verified --opt` / `--erase-proved-checks` CLI & cache keying (`COMPILER_CACHE_VERSION = "tautc-phase4-c142"`).
> - **Commit 143 (`1557e95`):** Milestones 4.2–4.4 — certified pure `Array` pipeline fusion (`/* taut-fused */`), inline `Array` HOF loops, constant-scale `Decimal.mul` specialization to `_d53MulHalfEven`, bare-`Proved` direct `new _S$` construction & opaque/param check erasure, TCO param-check hoisting + per-iteration `const p = _lpN;` closure snapshots, V8/JSC public facade fast paths (direct safe-number `requires` guards, direct `new _S$` struct ingress with inline cross-field invariant check, `ty_is_statically_flat` `_Budget` elision with `32 MiB` byte-cap guard), downward-closed `L0`/`L1`/unverified/`foreign` callee taint fixpoint in `proof_cert.blood` (with pure builtin `Core.*` exemption), human-mode typecheck error output on `stderr` in `verify_cli.blood`, `diff_phase4.ts`, `bench_phase4.ts`, `run_phase4_gate.ts`, `package.json` `test:phase4`, and `PHASE4_REPORT.md`; `COMPILER_CACHE_VERSION = "tautc-phase4-c143"`.
> - **Commit 144 (this commit):** 3-model external Phase 4 Freeze Confirmation remediation — all 7 blockers fixed + baseline `Array.fold` `await` hoisting hardened:
>   1. `proof_cert.blood`: unverified `TopDecl` (`View`/`Test`/`Simulate`/`Layer`/`Assume` across L0–L3; `Fn`/`Machine`/`Let`/invariants in L0–L1) forward-taint worklist + downward-closure fixpoint; removed premature early returns in `resolve_callee_qns` closing same-leaf & unimported top-level module collisions.
>   2. `opt_pass.blood`: lambda param/return narrowing checks (`ty_has_domain_or_opaque`, `ty_node_needs_narrow_check`, `ty_is_same_exact_narrowed`, `expr_is_pure_field_or_var`), forward-order element-type tracking across `map` stages, `expr_has_control_effect` bailout on source/`init`, strict L→R `pending_stmts` isolation inside fused/inline IIFEs; `emit_expr.blood` baseline non-`--opt` `Array.fold` `force_hoist_f` for `await`/control effects in source/`init`.
>   3. `facade.blood`: `fg_is_shadowed_array_mod` guarding both `PathExpr` and `Field` arms of `Array.len` / `Core.Array.len` fast `requires` guards.
>   4. `tmi.blood` (`TMI_VERSION = 3`) + `incremental.blood` + `verify_cli.blood`: persists CRC32C-checked `bare_proved_fns` in `.tmi`, preserves FP7 fields & `bare_proved_fns` across incremental JS rebuilds when `fp_ast` matches, reconstructs exact `EVIDENCE_PROVED` `FnVerifyReport` entries on warm FP7 hits (`cache_hits: 1`, `recompiled_modules: []`, erased JS preserved across consecutive runs & after `tautc verify`).
>   5. `diff_phase4.ts`: added §7 end-to-end regression suite covering all 7 blockers (`508/508` Bun, `514/514` Node, `0` V8 deopts); `COMPILER_CACHE_VERSION = "tautc-phase4-c144"`.
> **Toolchain:** `blood 0.0.25 (store vintage #e480e909)` · `Z3 version 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase4` (`package.json` → `compiler/tests/run_phase4_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`), `compiler/PHASE3A_REPORT.md` (`phase3a-freeze` `e2c06ac`), and `compiler/PHASE3B_REPORT.md` (`phase3b-freeze` `5441241`) untouched.

---

## 1. Architecture Overview

Phase 4 layers semantics-preserving and proof-certified optimizations onto `taut_js`, `taut_verify`, `taut_cache`, and `taut_driver` **without weakening a single public JS boundary check** (`diff_js_boundary.ts` `20/20`, `diff_matrix.ts` `2,506/2,506`) and without changing unverified trap order:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `taut_js/src/opt_pass.blood` | 1,260 | `JsOptConfig`, `erased-proved=[...]` header, type-checked `is_safe_bounded_arith`, `ty_may_trap_construct`, `is_fusion_certified_expr` (incl. `RecordLit.spread` & `StmtKind.Let`), lambda narrowing guards (`ty_has_domain_or_opaque`, `ty_node_needs_narrow_check`, `lambda_has_narrow_checks`), `pub fn expr_has_control_effect`, strict L→R `pending_stmts` isolation inside fused/inline IIFEs, `_d53MulHalfEven` helpers |
| `taut_js/src/emit_expr.blood` | 18,719 | Certified loop fusion, inline `Array` HOFs, baseline `Array.fold` `force_hoist_f` (`await`/control effects), constant-scale `_d53MulHalfEven`, bare-`Proved` direct `new _S$`, opaque-read check erasure, erased `i53`/`i32`/`d53` arithmetic |
| `taut_js/src/emit_module.blood` | 2,434 | Restores `while (true)` TCO for lambda-containing loops with per-iteration `const p = _lpN;` snapshots (`captures_lam`, collision-free `_lpN`), hoists initial param domain checks above `while (true)` |
| `taut_js/src/facade.blood` | 4,283 | Safe-number fast `requires` guards (guarded by `fg_is_shadowed_array_mod` for `Array.len`), direct `new _S$` struct ingress (inline `_checkStruct$` when cross-field invariants exist), `ty_is_statically_flat` `_Budget` elision (keeps `_Budget` for `Array`/recursive/multi-`Text` > `32 MiB`) |
| `taut_js/src/runtime.blood` | 1,047 | Exact `_d53MulHalfEven(a, b, div, divBig)` with exact `BigInt` fallback for `|a*b| > 9007199254740991` |
| `taut_js/src/js_tests.blood` | 1,607 | Unit tests for bare-`Proved` erasure, `lam_rec` `while (true)` + `const n = _lp0;`, fusion guards, Commit 144 lambda narrow checks, `Async144.fold_await_init` hoisting, `fold_try_order`, `ShadowG`, `_d53MulHalfEven`, direct `new _S$` |
| `taut_verify/src/proof_cert.blood` | 811 | `ProvedErasureSet` downward-closure fixpoint + unverified `TopDecl` (`View`/`Test`/`Simulate`/`Layer`/`Assume` across L0–L3; `Fn`/`Machine`/`Let`/invariants in L0–L1) forward-taint worklist; collision-free `resolve_callee_qns` (no early returns before `ast.imports`) with shadowed-free pure builtin `Core.*` exemption |
| `taut_verify/src/verify_tests.blood` | 3,622 | Regression tests for `L3Caller.let_calls_l1`, `calls_calls_l1`, `Billing.Invoice.compute_totals`, Opus #1 `view` taint, Neon #2a same-leaf `C.B`, Neon #2b unimported `Util` collision |
| `taut_driver/src/main.blood` | 1,419 | `--opt`, `--verified --opt`, `--erase-proved-checks` (exit `2` without `--verified`), cache-keyed JS build integration |
| `taut_driver/src/verify_cli.blood` | 1,161 | `print_verify_human` stderr typecheck error reporting; `collect_mod_bare_proved_names` + `reconstruct_cached_proved_fns` for warm FP7 hits |
| `taut_cache/src/tmi.blood` | 318 | `TMI_VERSION = 3` binary format adding CRC32C-checked `bare_proved_fns: Vec<str>` (`n_bp <= 100000u64`, rejects v1/v2 headers) |
| `taut_cache/src/fingerprints.blood` | 950 | `COMPILER_CACHE_VERSION = "tautc-phase4-c144"` |
| `taut_cache/src/incremental.blood` | 2,232 | Cache keying isolating `default`/`--opt`/`--verified --opt`/`--runtime-check-specs`; preserves FP7 fields & `bare_proved_fns` across rebuilds when `fp_ast` matches (`evidence_tag != EVIDENCE_UNCHECKED`) |
| `taut_cache/src/cache_tests.blood` | 497 | `"tautc-phase4-c144"` assertion + `.tmi` v3 `bare_proved_fns` round-trip & v1/v2 rejection |
| `tests/diff_phase4.ts` | 1,760 | Dual-runtime Phase 4 suite §1–§7 (incl. all 7 Commit 144 external-audit regressions + V8 `--trace-deopt` 0-deopt audit) |
| `tests/bench_phase4.ts` | 1,045 | Isolated child-process 5-alternating-triple benchmark (`default` vs `verified-opt` vs Phase 0C hand JS across all 6 core workloads + 2 internal 1k-element pure `Array` pipeline fusion workloads) |
| `tests/run_phase4_gate.ts` | 875 | Master 69-step Phase 4 exit-gate runner (`bun run test:phase4`) |

---

## 2. Compiler Health, Sanitizers, Release Binary, Runtime Sizes & Benchmarks

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`1,969 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | **`154/154 passed`** (`executed=124, cached=30, 0 fail/skip/refused`) | 100% pass | PASS |
| ASan | `blood test --asan` | **`154/154 passed`** (`executed=154, 0 leaks/ASan issues`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`154/154 passed`** (`executed=154, 0 UB`) | 0 UB | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`7.40 MiB`** (`7,756,642 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` (libc-only=`true`) | libc-only | PASS |
| Build time / RSS | `run_phase4_gate.ts` release build | **`6,618 ms`** (`6,618.3 ms`), **`peakRSS = 1,332.7 MiB`** (`1,397,473,280 B`) | measured | PASS |
| Non-UI sync UI/RPC cost | `SyncOnly` | **`0 B`** (`syncLeak = false`) | `0 B` | PASS |
| Async-only UI/RPC cost | `AsyncOnly` (`uses { Async }`, no UI/RPC) | **`0 B`** (`asyncHasAsync = true`, `asyncLeakUiRpc = false`) | `0 B` | PASS |
| `_taut_ui.mjs` size | `gzip -9` | **`9,251 B` raw / `4,666 B` gz** | `<= 4,736 B` gz | PASS |
| `_taut_rpc.mjs` size | `gzip -9` | **`2,689 B` raw / `1,348 B` gz** | `<= 1,536 B` gz | PASS |
| `_taut_async.mjs` / `_taut_sim.mjs` | `gzip -9` | **`2,523 B` / `4,257 B` gz** (`6,780 B` combined) | `<= 7,168 B` gz | PASS |
| Zombie Z3 check | PID-scoped descendant check (`ps -eo pid,ppid,comm`) | **`0` zombie processes** | `0` | PASS |
| Bun baseline bench (`JSC`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.91x`** (`ledger(f):1.15x inventory(f):1.32x invoice(f):1.17x ledger(i):1.91x inventory(i):1.19x invoice(i):1.07x`) | `<= 2.00x` | PASS |
| Node baseline bench (`V8`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.84x`** (`ledger(f):1.28x inventory(f):1.42x invoice(f):1.26x ledger(i):1.44x inventory(i):1.84x invoice(i):1.35x`) | `<= 2.00x` | PASS |

---

## 3. Phase 4 Optimization Benchmarks (`bench_phase4.ts`) & V8 `--trace-deopt` Audit

Isolated child-process harness, **5 alternating triples** per workload, **64-entry varied ring-buffer pools**, compared against the exact frozen Phase 0C hand-written exact-arithmetic validated JS baselines. Hard gate: `Opt/Hand <= 2.00x` (stretch target: `<= 1.50x`), fusion gate: `Opt/Default < 0.85x`. Both engines emitted `/* taut-fused */` markers = **`2`**.

### 3.1 Bun `1.4.5` (JSC) — Peak `Opt/Hand = 1.287x` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `306.4 ns` | `292.1 ns` | `261.5 ns` | `1.049x` | **`1.117x`** | PASS |
| `inventory.reserve (facade)` | `32.1 ns` | `32.0 ns` | `24.8 ns` | `1.004x` | **`1.287x`** | PASS |
| `invoice.50 items (facade)` | `1,775.5 ns` | `1,755.7 ns` | `1,515.1 ns` | `1.011x` | **`1.159x`** | PASS |
| `ledger (internal fast path)` | `12.1 ns` | `6.2 ns` | `6.2 ns` | **`1.970x`** | **`1.000x`** | PASS |
| `inventory (internal fast path)` | `3.5 ns` | `3.0 ns` | `3.0 ns` | **`1.166x`** | **`0.983x`** | PASS |
| `invoice.50 (internal fast path)` | `53.6 ns` | `43.9 ns` | `57.4 ns` | **`1.223x`** | **`0.765x`** | PASS |
| `map \|> count_by (1k internal, fused)` | `18,852.6 ns` | `803.7 ns` | `748.0 ns` | **`0.043x` (`23.5x` faster)** | **`1.074x`** | PASS |
| `map \|> all (1k internal, fused)` | `14,690.2 ns` | `633.0 ns` | `672.2 ns` | **`0.043x` (`23.2x` faster)** | **`0.942x`** | PASS |

### 3.2 Node `v26.15.1` (V8 `14.6.202.34-node.59`) — Peak `Opt/Hand = 1.367x` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `271.5 ns` | `243.8 ns` | `211.8 ns` | `1.114x` | **`1.151x`** | PASS |
| `inventory.reserve (facade)` | `76.5 ns` | `74.8 ns` | `54.7 ns` | `1.023x` | **`1.367x`** | PASS |
| `invoice.50 items (facade)` | `2,970.6 ns` | `2,949.1 ns` | `2,377.9 ns` | `1.007x` | **`1.240x`** | PASS |
| `ledger (internal fast path)` | `12.2 ns` | `2.7 ns` | `8.9 ns` | **`4.439x`** | **`0.307x`** | PASS |
| `inventory (internal fast path)` | `4.2 ns` | `2.7 ns` | `3.0 ns` | **`1.546x`** | **`0.900x`** | PASS |
| `invoice.50 (internal fast path)` | `56.5 ns` | `30.3 ns` | `45.1 ns` | **`1.861x`** | **`0.673x`** | PASS |
| `map \|> count_by (1k internal, fused)` | `3,743.4 ns` | `605.3 ns` | `548.8 ns` | **`0.162x` (`6.2x` faster)** | **`1.103x`** | PASS |
| `map \|> all (1k internal, fused)` | `3,536.6 ns` | `509.5 ns` | `479.7 ns` | **`0.144x` (`6.9x` faster)** | **`1.062x`** | PASS |

### 3.3 V8 `--trace-deopt` Steady-State Audit

Executed inside `diff_phase4.ts` §6 under `node --trace-deopt` on `Billing.Ledger`, `Inventory.Reserve`, and `Billing.Invoice` compiled with `--verified --opt` (100,000 warmup calls followed by `=== STEADY_STATE_START ===` sentinel and 100,000 steady-state calls): **`0` steady-state TurboFan bailouts/deopts** referencing any emitted `_fn$`, `_in$`, `_d53`, `_fmtDec53`, `transfer`, `reserve`, or `compute_totals` function.

---

## 4. Master Phase 4 Exit Gate (`bun run test:phase4` — `69/69` Steps, `333.0 s`)

### 4.1 Phase 4 Steps (`5/5` PASS)

| Step | Runtime / Mode | Measured Result | Elapsed | Status |
|---|---|---|---:|---|
| `bun: diff_phase4.ts` | Bun `1.4.5` (JSC) | `PASS` (`508/508` checks, `zombieZ3 = 0`) | `892 ms` | PASS |
| `bun: bench_phase4.ts` | Bun `1.4.5` (JSC) | `PASS` (`peak Opt/Hand = 1.287x`, `markers = 2`) | `60,124 ms` | PASS |
| `node: diff_phase4.ts` | Node `v26.15.1` (V8) | `PASS` (`514/514` checks, `0` V8 deopts, `zombieZ3 = 0`) | `1,417 ms` | PASS |
| `node: bench_phase4.ts` | Node `v26.15.1` (V8) | `PASS` (`peak Opt/Hand = 1.367x`, `markers = 2`) | `36,230 ms` | PASS |
| `zero zombie z3 processes` | PID-scoped runner tree | `0 zombie z3 processes (runner PID tree)` | `21 ms` | PASS |

### 4.2 Phase 3B, Phase 3A, Phase 2 & Phase 1 Regression Steps (`64/64` PASS)

- **Phase 3B (`5/5` PASS):** `diff_phase3b.ts` **`558/558`** (Bun `1,475 ms` & Node `1,528 ms`, `zombieZ3=0`), `checkout_ui` (`L3 = 3/3 Proved`, `witnesses = 4`, `lowered = 1`, `55 ms`), `shadcn_wrappers` (`10` wrappers, max `18 LOC`, `build = true`, `tsc = OK`, `13 .d.mts`, `330 ms`), `ui/rpc` runtime sizes (`sync = 0 B`, `asyncOnly = 0 B`, `ui = 4,666 B gz`, `rpc = 1,348 B gz`, `8 ms`).
- **Phase 3A (`6/6` PASS):** `diff_phase3a.ts` **`417/417`** (Bun `1,012 ms` & Node `1,148 ms`, `zombieZ3=0`), async/sim runtime sizes (`syncAsync = 0 B`, `async = 2,523 B gz`, `sim = 4,257 B gz`, `total = 6,780 B / 7,168 B gz`, `5 ms`), `order_service.tt` L3 `verify --ci` (`reserve_cas = Proved`, `order_total = Proved`, `39 ms`), `sim_races.tt` `--sim --dpor --shrink` (Bun `53 ms` & Node `81 ms`, `bug=false(sw=3), cas_fixed=true`).
- **Phase 2 (`8/8` PASS):** `diff_verify.ts` PASS (Bun `6,584 ms` & Node `6,668 ms`), `diff_machine.ts` PASS (`tscStrict = OK`, Bun `1,626 ms` & Node `1,675 ms`), all 4 L3 cores `build --js --verified --ci` PASS (`ledger` `61 ms`, `inventory` `56 ms`, `invoice` `148 ms`, `checkout_machine` `99 ms`).
- **Phase 1 (`45/45` PASS, dual-runtime Bun & Node):** `blood check --all-errors` (`1,969 ms`), `blood test` (`154/154`, `15,200 ms`), `blood test --asan` (`154/154`, `17,124 ms`), `blood test --ubsan` (`154/154`, `7,864 ms`), release build (`7.40 MiB` libc-only, `6,618 ms`, `peakRSS = 1,332.7 MiB`), `diff_numerics` (`5,245`), `diff_syntax`, `diff_resolve` (`26`), `diff_typecheck_decls` (`42`), `diff_typecheck` (`918`), `diff_corpus` (`multimod 52`, `0` mismatches), `diff_opus_probes` (`555/565`, `10` allow), `diff_l1_trust` (`59`), `diff_eval` (`818`), `diff_js_core` (`52`, incl. `tco/closure-capture-in-tail-loop-50000` on BOTH Bun & Node), `diff_js_boundary` (`20`), `diff_gate2_probes` (`1,328`), `diff_matrix` (`2,506`), `fuzz_typecheck` (`24,500` ×2 + seeds `860001` `24,092` & `5550123` `24,374`, `0` uns/`0` fr/`0` cr), `fuzz_codegen` (`500` / `447`, `0` disc), `diff_cache` (`26` tests, warm `2 ms`, body `3 ms`), `diff_audit_cli` (`15`), and `bench_js_v1.ts` (`12/12 <= 2.00x`, Bun `1.91x` / Node `1.84x`).

---

## 5. Known Deferred Items (Tracked Outside Commit 144)

- `Array.filter` and `Array.any` codegen/fusion hooks exist in `taut_js`, pending wiring in `taut_typecheck/src/check_call.blood` and `taut_interp/src/{builtins,eval}.blood`; `Array.sum_by` remains contract-only (`ContractOnlyBuiltin`).
- `vcgen.blood` does not yet emit universal element-domain axioms for `Array(Int)` / `Array(Domain)` parameters on `Array.get` return-range VCs (`BoundsCheck` itself proves cleanly).
