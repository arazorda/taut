# Taut Phase 3A Exit-Gate Report (`tautc` Structured Async Concurrency, Static Layers & Deterministic Simulation)

> **Status:** **PASS — 60/60 exit-gate steps green (`45/45` Phase 1 + `8/8` Phase 2 + `7/7` Phase 3A, `200.6 s` total) — Release Candidate (Commit 119)**
> **Commit Series:**
> - **Commit 116 (`aa155c9`):** Phase 2 backlog tidy-ups (untruncated `format_type_untruncated` & pool-ID-free `format_type_lock` across `taut_verify`, post-coercion `sym_exec_struct_lit` VCs, `mutate.blood` `++`/`|>` skip & per-`ErrorDecl` `ErrorVariantSwap`; `COMPILER_CACHE_VERSION = "tautc-phase3a-c116"`)
> - **Commit 117 (`83d82aa`):** Milestone 3A.1 (`layer`/`test`/`simulate` contextual syntax, `Scope(r)`/`Task(r, a)` Tofte–Talpin region typecheck, static `layer` DI & `CyclicLayer`, custom `cap` realm checks, tightened `foreign fn` duration/schema checks, `Array.map_seq_async`/`map_par_async`, 1-/2-arg `Schedule.retry`, standalone `async_runtime.blood` & `sim_runtime.blood`; `COMPILER_CACHE_VERSION = "tautc-phase3a-c117"`)
> - **Commit 118 (`96a1288`):** Milestones 3A.2 & 3A.3 (`FiberContext` async/FFI/layer JS & `.d.ts` codegen, pay-as-you-go `_taut_async.mjs`, duration literal lexing, `tautc test --sim --dpor --shrink --faults` CLI & DAG cache, `phase3a_cores/{order_service.tt,sim_races.tt}`; `COMPILER_CACHE_VERSION = "tautc-phase3a-c118"`)
> - **Commit 119 (this commit):** Milestone 3A.4 (`TypeKind.Ref { elem }` + `Ref.{new,get,set}` + `Assert.that`, real DPOR double-reservation & cleanup-leak discovery in `sim_races.tt`, `kd == "write"` fault injection, sync+async `Schedule.retry`, `foreign fn` `encode`/`decode` forwarding, `diff_phase3a.ts` `54/54` Bun/Node, `run_phase3a_gate.ts` `60/60`, and `PHASE3A_REPORT.md`; `COMPILER_CACHE_VERSION = "tautc-phase3a-c119"`)
> **Toolchain:** `blood 0.0.22` · `Z3 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8)
> **Runner:** `bun run test:phase3a` (`package.json` → `compiler/tests/run_phase3a_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), and `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`) untouched.

---

## 1. Architecture Overview

Phase 3A delivers structured async concurrency (`Scope(r)`, `Task(r, a)`), static dependency injection (`layer`, `with_layer`), checked npm FFI with thenable boxing, and a deterministic DPOR + shrinking simulator (`tautc test --sim`), keeping **`0 B` overhead** on sync-only bundles:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `taut_syntax/src/lexer.blood` | 672 | Duration suffixes on integer literals (`10_seconds`, `500_ms`, `5_minutes`, `2_hours`) while rejecting `10_`, `10__seconds`, `10_bogus`, `10d` |
| `taut_syntax/src/ast.blood` | 691 | `TopDecl.Layer(LayerDecl)`, `TopDecl.Test(TestDecl)`, `TopDecl.Simulate(SimulateDecl)`, `Ast.layer_bindings` |
| `taut_syntax/src/parser.blood` | 1,807 | Contextual `layer`/`test`/`simulate` parsing (remaining valid ordinary identifiers) |
| `taut_syntax/src/fmt.blood` | 1,424 | Canonical idempotent formatting for `layer`, `test`, `simulate` |
| `taut_typecheck/src/types.blood` | 675 | `TypeKind.Scope { reg }`, `TypeKind.Task { elem, reg }`, `TypeKind.Ref { elem }` (`mk_scope`, `mk_task`, `mk_ref`) |
| `taut_typecheck/src/regions.blood` | 1,115 | DAG-memoized Tofte–Talpin region-escape tracking extended across `Scope`, `Task`, and invariant `Ref` |
| `taut_typecheck/src/check_call.blood` | 8,878 | `with_scope`, `Scope.{spawn,on_abort,sleep,timeout,step_read,step_write}`, `Task.join`, `with_layer`, `Array.map_seq_async`/`map_par_async`, 1-/2-arg `Schedule.retry` (`NonIdempotent` ban), `Ref.{new,get,set}` (pure `L3` ban), `Assert.that`, full `ctx.check_assign` on pre-declared HOF callbacks |
| `taut_typecheck/src/check_decls.blood` | 2,154 | Pass-1 `Layer` registration, custom `cap` realm checks on both regular `fn` and `foreign fn` |
| `taut_typecheck/src/check_ffi.blood` | 455 | Duration syntax validation (`timeout`, `cancel none(grace: ...)`) & `encode`/`decode` schema type matching |
| `taut_typecheck/src/check_module.blood` | 3,462 | `check_layer_decl` (duplicate `provides`, realm check, missing/extra bindings), `check_layer_cycles` (`CyclicLayer`), `check_test_or_sim_decl` |
| `taut_js/src/async_runtime.blood` | 358 | `_taut_async.mjs` emitter (**`2,820 B` `gzip -9`** Bun / **`2,831 B`** Node): `FiberContext`, `runAsync`, LIFO `onAbort`, `withScope`, `sleep`, `timeout`, `callForeign` (`AbortSignal` & `cancel: "none"` `grace` detachment), `mapSeqAsync`/`mapParAsync`, `scheduleRetry`, `_tautBox`/`_tautUnbox` (`then: undefined`) |
| `taut_js/src/sim_runtime.blood` | 73 | `_taut_sim.mjs` emitter (**`3,624 B` `gzip -9`** Bun / **`3,656 B`** Node): `SimFiberContext` (full `_ctx` parity), `runSimulation`, `xoshiro128**` PRNG, O(1) virtual clock, Flanagan–Godefroid read/write DPOR, fault injection (`io`/`foreign`/`write`, never `spawn`), delta-minimizing shrinker |
| `taut_js/src/emit_module.blood` | 2,082 | `needs_async_runtime` (`false` on sync-only -> `0 B`), `build_js_files_only_ex(..., sim_runtime_import)`, `async function _fn$...(_ctx, ...)`, `foreign npm`/`fn` (`encode`/`decode` forwarding, `passSignal`, sync `0 B` isolation), `_layer$...`, `__taut_tests` |
| `taut_js/src/emit_expr.blood` | 17,910 | `ExprKind.Await` (`instanceof _Fail`), `_ctx` threading, injective `sanitize_js_sym` (`_F$$`/`_U`/`_D`), `Scope.*`/`Task.join`/`with_scope`/`with_layer`/`Array.map_*_async`/sync+async `Schedule.retry`/`Ref.{new,get,set}`/`Assert.that` |
| `taut_js/src/facade.blood` | 3,170 | Async `pub export fn` facade (`runAsync` / `runSimulation` checking `!_simR.ok`, `_tautUnbox` on `opaque foreign`) |
| `taut_js/src/dts.blood` | 1,377 | `Promise<Outcome<T, E | BoundaryError>>` / `Promise<T>`, `Scope`, `Task<T>`, `Ref<T>` (`{ _v: T }`) |
| `taut_cache/src/incremental.blood` | 1,827 | Pay-as-you-go `_taut_async.mjs` emission (`entry_needs_async` checking both `js_bytes` & `_internal/<Mod>.mjs`; removes stale runtime when project becomes sync-only) |
| `taut_audit/src/test_runner.blood` | 1,306 | `run_project_sim_tests`: BLAKE3-nonced temp dir, `out.status` + `out.stderr` surfacing, `mod_file_map` imports, DAG-cached `sim_test_results.cache` strictly for `simulate` & pure `uses {}` tests |
| `taut_driver/src/main.blood` | 968 | `tautc test --sim [--dpor|--no-dpor] [--shrink|--no-shrink] [--seed <N>] [--max-schedules <N>] [--faults] [--runtime bun|node] [--json]` |
| `tests/phase3a_cores/order_service.tt` | 109 | Showcase combining L3 pure core (`reserve_cas`, `order_total` bare `Proved`) with `Async` service layer, `OrderLayer`, `map_seq_async`/`map_par_async`, `Schedule.retry`, and thenable-safe `{ then: Int, ... }` record |
| `tests/phase3a_cores/sim_races.tt` | 108 | 5 `simulate` targets using `Ref` + `Assert.that`: `double_reservation_bug`, `double_reservation_cas_fixed`, `cleanup_leak_bug`, `cleanup_on_abort_fixed`, `grace_timeout_virtual_clock` |
| `tests/diff_phase3a.ts` | 466 | 54-check dual-runtime Bun & Node Phase 3A end-to-end suite (§1–§5) |
| `tests/run_phase3a_gate.ts` | 612 | Master 60-step Phase 3A exit-gate runner (`bun run test:phase3a`) |

---

## 2. Compiler Health, Sanitizers, Release Binary, Runtime Sizes & Benchmarks

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` | 0 errors | PASS |
| Unit tests | `blood test` (incl. `25/25` `taut_typecheck`, `11/11` `taut_js`, `35/35` `taut_verify`) | **`114/114 passed`** (`0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | **`114/114 passed`** (`0` leaks/ASan issues) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`114/114 passed`** (`0` UB) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`6.63 MiB`** (`<= 8 MiB`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Build time / RSS | `run_phase3a_gate.ts` release build | warm **`512 ms`**, **`peakRSS = 306.8 MiB`** (cold clean-archive: `~15 s`, `~1.3 GiB`) | measured | PASS |
| Sync async-runtime cost | `Sync.Only` build `--js` | **`0 B`** (no `_taut_async.mjs` emitted or imported) | `0 B` | PASS |
| `_taut_async.mjs` size | `gzip -9` | **`2,820 B`** (Bun) / **`2,831 B`** (Node) | `<= 3,584 B` | PASS |
| `_taut_sim.mjs` size | `gzip -9` | **`3,624 B`** (Bun) / **`3,656 B`** (Node) | test-only | PASS |
| Combined async + sim | `gzip -9` | **`6,444 B`** (Bun) / **`6,487 B`** (Node) | `<= 7,168 B` | PASS |
| Zombie Z3 check | PID-scoped descendant check (`ps -eo pid,ppid,comm`) | **`0` zombie processes** | `0` | PASS |
| Bun benchmarks (`JSC`) | `bench_js_v1.ts` (6/6) | **`peak = 1.94x`** | `<= 2.00x` | PASS |
| Node benchmarks (`V8`) | `bench_js_v1.ts` (6/6) | **`peak = 1.92x`** | `<= 2.00x` | PASS |

---

## 3. Master Phase 3A Exit Gate (`bun run test:phase3a` — `60/60` Steps, `200.6 s`)

### 3.1 Phase 3A Steps (`7/7` PASS)

| Step | Runtime / Mode | Measured Result | Status |
|---|---|---|---|
| `diff_phase3a.ts` (§1–§5) | Bun 1.4.5 (JSC) | `PASS` (`54/54`), `zombieZ3 = 0` | PASS |
| `diff_phase3a.ts` (§1–§5) | Node v26.15.1 (V8) | `PASS` (`54/54`), `zombieZ3 = 0` | PASS |
| Runtime size budget | `Sync.Only` + `Order.Service` + `Sim.Races` | `syncAsync = 0 B`, `async = 2,820 B gz`, `sim = 3,624 B gz`, `combined = 6,444 B / 7,168 B gz` | PASS |
| `verify --ci: order_service L3` | `order_service.tt` (`Order.Service`) | `reserve_cas = Proved` (`7` VCs), `order_total = Proved` (`3` VCs) | PASS |
| `sim_races --sim --dpor --shrink` | Bun 1.4.5 (JSC) | `5 sims: bug=false(sw=3), cas_fixed=true` (`16 ms`) | PASS |
| `sim_races --sim --dpor --shrink` | Node v26.15.1 (V8) | `5 sims: bug=false(sw=3), cas_fixed=true` (`31 ms`) | PASS |
| Zombie `z3` check | PID-scoped runner tree (`ps -eo pid,ppid,comm`) | `PASS` (`0`) | PASS |

### 3.2 Phase 2 & Phase 1 Regression Steps (`53/53` PASS)

- **Phase 2 (`8/8` PASS):** `diff_verify.ts` PASS (Bun & Node), `diff_machine.ts` PASS (`tscStrict = OK`, Bun & Node), all 4 L3 cores `build --js --verified --ci` PASS (`ledger.tt`, `inventory.tt`, `invoice.tt`, `checkout_machine.tt`).
- **Phase 1 (`45/45` PASS, dual-runtime Bun & Node):** all `diff_*` and `fuzz_*` suites, `diff_cache.ts`, `diff_audit_cli.ts`, `blood check --all-errors`, `blood test`/`--asan`/`--ubsan` (`114/114`), release build (`6.63 MiB` libc-only), and `bench_js_v1.ts` (`12/12 <= 2.00x`).

---

## 4. `diff_phase3a.ts` Coverage & Verified Simulation Results (`54/54` Bun & Node)

- **§1 Pay-as-you-go runtime sizes:** `Sync.Only` emits zero `_taut_async.mjs` (`0 B`); `Order.Service` emits `_taut_async.mjs` (`2,820 B` gz Bun / `2,831 B` gz Node); `_taut_sim.mjs` (`3,624 B` gz Bun / `3,656 B` gz Node); combined `6,444 B` / `6,487 B <= 7,168 B`.
- **§2 Full async service (`order_service.tt`):** `run_order_service([1, 2, 3]) === 46`, `id_async_thenable({ $then: 777, ... }).$then === 777` (zero Promise assimilation), `tsc --noEmit --strict` passes on `Order.Service.d.ts`, and `tautc verify --ci` proves `reserve_cas` and `order_total` bare `Proved` L3.
- **§3 Checked FFI & thenable safety:** `cancel: AbortSignal` fires `signal.aborted === true` on timeout; `cancel: none(grace: 30_ms)` + `timeout: 15_ms` detaches hung Promise with `TautDefect("FinalizerTimeout")`; healthy slow `cancel: none(grace: 10_ms)` taking `35 ms` succeeds (`"ok-slow"`); `opaque foreign` returning `{ then(r) { r("HIJACKED") } }` is boxed via `_tautBox` and unboxed via `_tautUnbox` without invoking `.then`.
- **§4 Static negative typecheck rejections (`11/11`):** `scope_escape`, `task_escape`, `closure_scope_escape`, `retry_non_idempotent`, `cap_realm_violation`, `cyclic_layer`, `layer_cap_leak`, `missing_async`, `unhandled_async`, `predecl_bad_hof`, `ref_in_pure_l3`.
- **§5 Deterministic simulator (`sim_races.tt` via `tautc test --sim --dpor --shrink`):**
  - `double_reservation_bug`: **`ok: false`** (`"double reservation detected"`), DPOR discovers the interleaving and shrinker minimizes switches **`7 -> 3`**.
  - `double_reservation_cas_fixed`: **`ok: true`** across **`11` DPOR schedules**.
  - `cleanup_leak_bug` (`--faults`): **`ok: false`** (fault injected on `Scope.step_write("io:pay", ...)`).
  - `grace_timeout_virtual_clock`: virtual-clock `Scope.sleep(5000)` / `Scope.timeout(100, ...)` completes in **`< 5 ms`** wall time.
  - Same-seed determinism (`--seed 42`) and warm DAG cache hits (**`cache_hits: 5, cache_misses: 0`** preserving exact `schedulesExplored`, `originalSwitches`, `shrunkSwitches`, and `trace`).
- **Cache version:** `COMPILER_CACHE_VERSION = "tautc-phase3a-c119"` in `compiler/pkg/taut_cache/src/fingerprints.blood` and `compiler/pkg/taut_cache/src/cache_tests.blood`.
