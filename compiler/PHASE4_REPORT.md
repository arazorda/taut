# Taut Phase 4 Exit-Gate Report (Proof-Guided JS Optimization, Certified Loop Fusion, & Facade Fast Paths)

> **Status:** **PASS — 69/69 exit-gate steps green (`45/45` Phase 1 + `8/8` Phase 2 + `6/6` Phase 3A + `5/5` Phase 3B + `5/5` Phase 4, `321.6 s` total) — Release Candidate (Commit 145)**
> **Commit Series:**
> - **Commit 141 (`b6036c8`):** Blood `0.0.25 (store vintage #e480e909)` compiler upgrade — removed `195` `BI-004` workarounds, migrated `taut_base/src/hash.blood` to pure `std.crypto.sha256` (`BI-002`), fixed `check_module.blood` ownership, removed stale `compiler/.blood/`, updated `BLOOD_ISSUES.md` (`BI-007` `#9515`, `BI-008` `#9514`, re-verified `BI-003` `#7331` & `BI-005` `#7330`), and measured release binary sizes (`--opt 3` `7.26 MiB`, `--opt s` `5.73 MiB`, `--opt z` `4.13 MiB`, libc-only).
> - **Commit 142 (`e080f8d`):** Milestone 4.1 — `opt_pass.blood` (`JsOptConfig`), `proof_cert.blood` (`ProvedErasureSet` certification), bare-`Proved` safety-check erasure inside pure sync L2/L3 functions, `--opt` / `--verified --opt` / `--erase-proved-checks` CLI & cache keying (`COMPILER_CACHE_VERSION = "tautc-phase4-c142"`).
> - **Commit 143 (`1557e95`):** Milestones 4.2–4.4 — certified pure `Array` pipeline fusion (`/* taut-fused */`), inline `Array` HOF loops, constant-scale `Decimal.mul` specialization to `_d53MulHalfEven`, bare-`Proved` direct `new _S$` construction & opaque/param check erasure, TCO param-check hoisting + per-iteration `const p = _lpN;` closure snapshots, V8/JSC public facade fast paths (direct safe-number `requires` guards, direct `new _S$` struct ingress with inline cross-field invariant check, `ty_is_statically_flat` `_Budget` elision with `32 MiB` byte-cap guard), downward-closed `L0`/`L1`/unverified/`foreign` callee taint fixpoint in `proof_cert.blood` (with pure builtin `Core.*` exemption), human-mode typecheck error output on `stderr` in `verify_cli.blood`, `diff_phase4.ts`, `bench_phase4.ts`, `run_phase4_gate.ts`, `package.json` `test:phase4`, and `PHASE4_REPORT.md`; `COMPILER_CACHE_VERSION = "tautc-phase4-c143"`.
> - **Commit 144 (`b14d698`):** 3-model external Phase 4 Freeze Confirmation remediation — closed all 7 blockers (unverified `TopDecl` caller taint & collision-free `resolve_callee_qns` in `proof_cert.blood`, lambda param/ret narrowing guards / `.await` bailout / L→R `pending_stmts` isolation in `opt_pass.blood`, baseline `Array.fold` `await` hoisting in `emit_expr.blood`, `fg_is_shadowed_array_mod` in `facade.blood`, `TMI_VERSION = 3` `bare_proved_fns` + warm FP7 reconstruction in `tmi.blood`/`incremental.blood`/`verify_cli.blood`, `diff_phase4.ts` §7 `508/514`); `COMPILER_CACHE_VERSION = "tautc-phase4-c144"`.
> - **Commit 145 (this commit):** Final 3-model Commit 144 audit remediation — closed all 3 remaining surgical blockers:
>   1. `emit_expr.blood`: complete `Array.fold` `.await` / control-effect hoisting across ALL fold IIFE lowering sites (`emit_array_fold_with_inv` & `emit_array_fold_inline`), verified across piped, nested, `map |> fold`, `invariant`, and short-circuit `&&`/`||` shapes under default, `--opt`, and `--runtime-check-specs`.
>   2. `opt_pass.blood` + `emit_expr.blood`: `fold_acc_may_narrow` checking `lookup_fold_acc_ty`, `expr_ty(fold_expr_id)`, `expr_recorded_expected(fold_expr_id)`, and `expr_ty(init_id)` for both fused pipelines and single-stage inline `Array.fold` (`taut_typecheck/src/check_call.blood` left untouched so existing tuple/domain trap ordering remains 100% preserved!).
>   3. `proof_cert.blood`: `out_first_class` taint tracking across ALL `TopDecl` variants (incl. L0–L3 `TopDecl.Let` aliases, chained aliases, `[f]`, `{ cb: f }`, `(f)`, `if c { f } else { g }`, and local `let f = pos` inside `view`/`fn`).
>   4. `diff_phase4.ts`: added §7.8–§7.10 (`574/574` Bun, `580/580` Node, `0` V8 deopts); `COMPILER_CACHE_VERSION = "tautc-phase4-c145"`.
> **Toolchain:** `blood 0.0.25 (store vintage #e480e909)` · `Z3 version 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase4` (`package.json` → `compiler/tests/run_phase4_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`), `compiler/PHASE3A_REPORT.md` (`phase3a-freeze` `e2c06ac`), and `compiler/PHASE3B_REPORT.md` (`phase3b-freeze` `5441241`) untouched.

---

## 1. Architecture Overview

Phase 4 layers semantics-preserving and proof-certified optimizations onto `taut_js`, `taut_verify`, `taut_cache`, and `taut_driver` **without weakening a single public JS boundary check** (`diff_js_boundary.ts` `20/20`, `diff_matrix.ts` `2,506/2,506`), without altering unverified trap order, and without modifying `taut_typecheck`:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `taut_js/src/opt_pass.blood` | 1,295 | `JsOptConfig`, `erased-proved=[...]` header, type-checked `is_safe_bounded_arith`, `ty_may_trap_construct`, `is_fusion_certified_expr`, lambda narrowing guards, `fold_acc_may_narrow`, `pub fn expr_has_control_effect`, strict L→R `pending_stmts` isolation inside fused/inline IIFEs, `_d53MulHalfEven` helpers |
| `taut_js/src/emit_expr.blood` | 18,729 | Certified loop fusion, inline `Array` HOFs (`fold_expr_id` threading), complete `Array.fold` `await`/control-effect hoisting across all fold IIFE sites, constant-scale `_d53MulHalfEven`, bare-`Proved` direct `new _S$`, opaque-read check erasure, erased `i53`/`i32`/`d53` arithmetic |
| `taut_js/src/emit_module.blood` | 2,434 | Restores `while (true)` TCO for lambda-containing loops with per-iteration `const p = _lpN;` snapshots (`captures_lam`, collision-free `_lpN`), hoists initial param domain checks above `while (true)` |
| `taut_js/src/facade.blood` | 4,283 | Safe-number fast `requires` guards (guarded by `fg_is_shadowed_array_mod` for `Array.len`), direct `new _S$` struct ingress (inline `_checkStruct$` when cross-field invariants exist), `ty_is_statically_flat` `_Budget` elision (keeps `_Budget` for `Array`/recursive/multi-`Text` > `32 MiB`) |
| `taut_js/src/runtime.blood` | 1,047 | Exact `_d53MulHalfEven(a, b, div, divBig)` with exact `BigInt` fallback for `|a*b| > 9007199254740991` |
| `taut_js/src/js_tests.blood` | 1,672 | Unit tests for bare-`Proved` erasure, `lam_rec` `while (true)` + `const n = _lp0;`, fusion guards, lambda narrowing, `fold` `await` hoisting (all sites), unannotated fused `fold` accumulators, `ShadowG`, `_d53MulHalfEven`, direct `new _S$` |
| `taut_verify/src/proof_cert.blood` | 911 | `ProvedErasureSet` downward-closure fixpoint + unverified `TopDecl` & `out_first_class` (`TopDecl.Let` L0–L3, chained aliases, containers, local `let f = pos`) forward-taint worklist; collision-free `resolve_callee_qns` with shadowed-free pure builtin `Core.*` exemption |
| `taut_verify/src/verify_tests.blood` | 3,665 | Regression tests for `let_calls_l1`, `calls_calls_l1`, `Billing.Invoice.compute_totals`, `view` taint, same-leaf `C.B`, unimported `Util` collision, and first-class fn aliases/containers |
| `taut_driver/src/main.blood` | 1,419 | `--opt`, `--verified --opt`, `--erase-proved-checks` (exit `2` without `--verified`), cache-keyed JS build integration |
| `taut_driver/src/verify_cli.blood` | 1,161 | `print_verify_human` stderr typecheck error reporting; `collect_mod_bare_proved_names` + `reconstruct_cached_proved_fns` for warm FP7 hits |
| `taut_cache/src/tmi.blood` | 318 | `TMI_VERSION = 3` binary format adding CRC32C-checked `bare_proved_fns: Vec<str>` (`n_bp <= 100000u64`, rejects v1/v2 headers) |
| `taut_cache/src/fingerprints.blood` | 950 | `COMPILER_CACHE_VERSION = "tautc-phase4-c145"` |
| `taut_cache/src/incremental.blood` | 2,232 | Cache keying isolating `default`/`--opt`/`--verified --opt`/`--runtime-check-specs`; preserves FP7 fields & `bare_proved_fns` across rebuilds when `fp_ast` matches (`evidence_tag != EVIDENCE_UNCHECKED`) |
| `taut_cache/src/cache_tests.blood` | 497 | `"tautc-phase4-c145"` assertion + `.tmi` v3 `bare_proved_fns` round-trip & v1/v2 rejection |
| `tests/diff_phase4.ts` | 1,937 | Dual-runtime Phase 4 suite §1–§7.10 (incl. all 10 external-audit regressions + V8 `--trace-deopt` 0-deopt audit) |
| `tests/bench_phase4.ts` | 1,045 | Isolated child-process 5-alternating-triple benchmark (`default` vs `verified-opt` vs Phase 0C hand JS across all 6 core workloads + 2 internal 1k-element pure `Array` pipeline fusion workloads) |
| `tests/run_phase4_gate.ts` | 875 | Master 69-step Phase 4 exit-gate runner (`bun run test:phase4`) |

---

## 2. Compiler Health, Sanitizers, Release Binary, Runtime Sizes & Benchmarks

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`772 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | **`155/155 passed`** (`executed=39, cached=116, 0 fail/skip/refused`) | 100% pass | PASS |
| ASan | `blood test --asan` | **`155/155 passed`** (`executed=155, 0 leaks/ASan issues`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`155/155 passed`** (`executed=155, 0 UB`) | 0 UB | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`7.40 MiB`** (`7,756,642 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` (libc-only=`true`) | libc-only | PASS |
| Build time / RSS | `run_phase4_gate.ts` release build | **`574 ms`** (`573.9 ms`), **`peakRSS = 342.8 MiB`** (`359,415,808 B`) | measured | PASS |
| Non-UI sync UI/RPC cost | `SyncOnly` | **`0 B`** (`syncLeak = false`) | `0 B` | PASS |
| Async-only UI/RPC cost | `AsyncOnly` (`uses { Async }`, no UI/RPC) | **`0 B`** (`asyncHasAsync = true`, `asyncLeakUiRpc = false`) | `0 B` | PASS |
| `_taut_ui.mjs` size | `gzip -9` | **`9,251 B` raw / `4,666 B` gz** | `<= 4,736 B` gz | PASS |
| `_taut_rpc.mjs` size | `gzip -9` | **`2,689 B` raw / `1,348 B` gz** | `<= 1,536 B` gz | PASS |
| `_taut_async.mjs` / `_taut_sim.mjs` | `gzip -9` | **`2,523 B` / `4,257 B` gz** (`6,780 B` combined) | `<= 7,168 B` gz | PASS |
| Zombie Z3 check | PID-scoped descendant check (`ps -eo pid,ppid,comm`) | **`0` zombie processes** | `0` | PASS |
| Bun baseline bench (`JSC`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.92x`** (`ledger(f):1.16x inventory(f):1.31x invoice(f):1.17x ledger(i):1.92x inventory(i):1.21x invoice(i):1.27x`) | `<= 2.00x` | PASS |
| Node baseline bench (`V8`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.86x`** (`ledger(f):1.26x inventory(f):1.41x invoice(f):1.29x ledger(i):1.44x inventory(i):1.86x invoice(i):1.34x`) | `<= 2.00x` | PASS |

---

## 3. Phase 4 Optimization Benchmarks (`bench_phase4.ts`) & V8 `--trace-deopt` Audit

Isolated child-process harness, **5 alternating triples** per workload, **64-entry varied ring-buffer pools**, compared against the exact frozen Phase 0C hand-written exact-arithmetic validated JS baselines. Hard gate: `Opt/Hand <= 2.00x` (stretch target: `<= 1.50x`), fusion gate: `Opt/Default < 0.85x`. Both engines emitted `/* taut-fused */` markers = **`2`**.

### 3.1 Bun `1.4.5` (JSC) — Peak `Opt/Hand = 1.312x` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `308.2 ns` | `295.3 ns` | `263.6 ns` | `1.044x` | **`1.120x`** | PASS |
| `inventory.reserve (facade)` | `32.6 ns` | `32.4 ns` | `24.7 ns` | `1.004x` | **`1.312x`** | PASS |
| `invoice.50 items (facade)` | `1,770.7 ns` | `1,754.5 ns` | `1,517.6 ns` | `1.009x` | **`1.156x`** | PASS |
| `ledger (internal fast path)` | `12.0 ns` | `6.1 ns` | `6.2 ns` | **`1.950x`** | **`0.995x`** | PASS |
| `inventory (internal fast path)` | `3.5 ns` | `3.0 ns` | `3.0 ns` | **`1.189x`** | **`0.982x`** | PASS |
| `invoice.50 (internal fast path)` | `53.4 ns` | `40.3 ns` | `51.5 ns` | **`1.323x`** | **`0.783x`** | PASS |
| `map \|> count_by (1k internal, fused)` | `19,190.6 ns` | `810.2 ns` | `722.5 ns` | **`0.042x` (`23.7x` faster)** | **`1.121x`** | PASS |
| `map \|> all (1k internal, fused)` | `14,451.0 ns` | `729.3 ns` | `767.3 ns` | **`0.050x` (`19.8x` faster)** | **`0.951x`** | PASS |

### 3.2 Node `v26.15.1` (V8 `14.6.202.34-node.59`) — Peak `Opt/Hand = 1.371x` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `270.1 ns` | `245.0 ns` | `213.4 ns` | `1.102x` | **`1.148x`** | PASS |
| `inventory.reserve (facade)` | `76.2 ns` | `74.9 ns` | `54.6 ns` | `1.017x` | **`1.371x`** | PASS |
| `invoice.50 items (facade)` | `3,046.0 ns` | `2,996.3 ns` | `2,390.0 ns` | `1.017x` | **`1.254x`** | PASS |
| `ledger (internal fast path)` | `12.2 ns` | `2.7 ns` | `9.0 ns` | **`4.431x`** | **`0.305x`** | PASS |
| `inventory (internal fast path)` | `4.2 ns` | `2.8 ns` | `3.0 ns` | **`1.529x`** | **`0.926x`** | PASS |
| `invoice.50 (internal fast path)` | `59.8 ns` | `30.4 ns` | `45.1 ns` | **`1.968x`** | **`0.674x`** | PASS |
| `map \|> count_by (1k internal, fused)` | `3,723.4 ns` | `524.9 ns` | `613.2 ns` | **`0.141x` (`7.1x` faster)** | **`0.856x`** | PASS |
| `map \|> all (1k internal, fused)` | `3,518.7 ns` | `502.2 ns` | `525.7 ns` | **`0.143x` (`7.0x` faster)** | **`0.955x`** | PASS |

### 3.3 V8 `--trace-deopt` Steady-State Audit

Executed inside `diff_phase4.ts` §6 under `node --trace-deopt` on `Billing.Ledger`, `Inventory.Reserve`, and `Billing.Invoice` compiled with `--verified --opt` (100,000 warmup calls followed by `=== STEADY_STATE_START ===` sentinel and 100,000 steady-state calls): **`0` steady-state TurboFan bailouts/deopts** referencing any emitted `_fn$`, `_in$`, `_d53`, `_fmtDec53`, `transfer`, `reserve`, or `compute_totals` function.

---

## 4. Master Phase 4 Exit Gate (`bun run test:phase4` — `69/69` Steps, `321.6 s`)

### 4.1 Phase 4 Steps (`5/5` PASS)

| Step | Runtime / Mode | Measured Result | Elapsed | Status |
|---|---|---|---:|---|
| `bun: diff_phase4.ts` | Bun `1.4.5` (JSC) | `PASS` (`574/574` checks, `zombieZ3 = 0`) | `952 ms` | PASS |
| `bun: bench_phase4.ts` | Bun `1.4.5` (JSC) | `PASS` (`peak Opt/Hand = 1.312x`, `markers = 2`) | `59,773 ms` | PASS |
| `node: diff_phase4.ts` | Node `v26.15.1` (V8) | `PASS` (`580/580` checks, `0` V8 deopts, `zombieZ3 = 0`) | `1,446 ms` | PASS |
| `node: bench_phase4.ts` | Node `v26.15.1` (V8) | `PASS` (`peak Opt/Hand = 1.371x`, `markers = 2`) | `36,377 ms` | PASS |
| `zero zombie z3 processes` | PID-scoped runner tree | `0 zombie z3 processes (runner PID tree)` | `20 ms` | PASS |

### 4.2 Phase 3B, Phase 3A, Phase 2 & Phase 1 Regression Steps (`64/64` PASS)

- **Phase 3B (`5/5` PASS):** `diff_phase3b.ts` **`558/558`** (Bun `1,471 ms` & Node `1,519 ms`, `zombieZ3=0`), `checkout_ui` (`L3 = 3/3 Proved`, `witnesses = 4`, `lowered = 1`, `55 ms`), `shadcn_wrappers` (`10` wrappers, max `18 LOC`, `build = true`, `tsc = OK`, `13 .d.mts`, `329 ms`), `ui/rpc` runtime sizes (`sync = 0 B`, `asyncOnly = 0 B`, `ui = 4,666 B gz`, `rpc = 1,348 B gz`, `8 ms`).
- **Phase 3A (`6/6` PASS):** `diff_phase3a.ts` **`417/417`** (Bun `1,009 ms` & Node `1,132 ms`, `zombieZ3=0`), async/sim runtime sizes (`syncAsync = 0 B`, `async = 2,523 B gz`, `sim = 4,257 B gz`, `total = 6,780 B / 7,168 B gz`, `5 ms`), `order_service.tt` L3 `verify --ci` (`reserve_cas = Proved`, `order_total = Proved`, `40 ms`), `sim_races.tt` `--sim --dpor --shrink` (Bun `53 ms` & Node `80 ms`, `bug=false(sw=3), cas_fixed=true`).
- **Phase 2 (`8/8` PASS):** `diff_verify.ts` PASS (Bun `6,621 ms` & Node `6,691 ms`), `diff_machine.ts` PASS (`tscStrict = OK`, Bun `1,620 ms` & Node `1,672 ms`), all 4 L3 cores `build --js --verified --ci` PASS (`ledger` `61 ms`, `inventory` `55 ms`, `invoice` `148 ms`, `checkout_machine` `100 ms`).
- **Phase 1 (`45/45` PASS, dual-runtime Bun & Node):** `blood check --all-errors` (`772 ms`), `blood test` (`155/155`, `7,676 ms`), `blood test --asan` (`155/155`, `17,370 ms`), `blood test --ubsan` (`155/155`, `8,775 ms`), release build (`7.40 MiB` libc-only, `574 ms`, `peakRSS = 342.8 MiB`), `diff_numerics` (`5,245`), `diff_syntax`, `diff_resolve` (`26`), `diff_typecheck_decls` (`42`), `diff_typecheck` (`918`), `diff_corpus` (`multimod 52`, `0` mismatches), `diff_opus_probes` (`555/565`, `10` allow), `diff_l1_trust` (`59`), `diff_eval` (`818`), `diff_js_core` (`52`, incl. `tco/closure-capture-in-tail-loop-50000` on BOTH Bun & Node), `diff_js_boundary` (`20`), `diff_gate2_probes` (`1,328`), `diff_matrix` (`2,506`), `fuzz_typecheck` (`24,500` ×2 + seeds `860001` `24,092` & `5550123` `24,374`, `0` uns/`0` fr/`0` cr), `fuzz_codegen` (`500` / `447`, `0` disc), `diff_cache` (`26` tests, warm `2 ms`, body `3 ms`), `diff_audit_cli` (`15`), and `bench_js_v1.ts` (`12/12 <= 2.00x`, Bun `1.92x` / Node `1.86x`).

---

## 5. Known Deferred Items (Tracked Outside Commit 145)

- `Array.filter` and `Array.any` codegen/fusion hooks exist in `taut_js`, pending wiring in `taut_typecheck/src/check_call.blood` and `taut_interp/src/{builtins,eval}.blood`; `Array.sum_by` remains contract-only (`ContractOnlyBuiltin`).
- `vcgen.blood` does not yet emit universal element-domain axioms for `Array(Int)` / `Array(Domain)` parameters on `Array.get` return-range VCs (`BoundsCheck` itself proves cleanly).
