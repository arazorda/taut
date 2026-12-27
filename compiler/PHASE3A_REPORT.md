# Taut Phase 3A Exit-Gate Report (`tautc` Structured Async Concurrency, Static Layers & Deterministic Simulation)

> **Status:** **PASS — 60/60 exit-gate steps green (`45/45` Phase 1 + `8/8` Phase 2 + `7/7` Phase 3A, `214.9 s` total) — Release Candidate (Commit 120)**
> **Commit Series:**
> - **Commit 116 (`aa155c9`):** Phase 2 backlog tidy-ups (untruncated `format_type_untruncated` & pool-ID-free `format_type_lock` across `taut_verify`, post-coercion `sym_exec_struct_lit` VCs, `mutate.blood` `++`/`|>` skip & per-`ErrorDecl` `ErrorVariantSwap`; `COMPILER_CACHE_VERSION = "tautc-phase3a-c116"`)
> - **Commit 117 (`83d82aa`):** Milestone 3A.1 (`layer`/`test`/`simulate` contextual syntax, `Scope(r)`/`Task(r, a)` Tofte–Talpin region typecheck, static `layer` DI & `CyclicLayer`, custom `cap` realm checks, tightened `foreign fn` duration/schema checks, `Array.map_seq_async`/`map_par_async`, 1-/2-arg `Schedule.retry`, standalone `async_runtime.blood` & `sim_runtime.blood`; `COMPILER_CACHE_VERSION = "tautc-phase3a-c117"`)
> - **Commit 118 (`96a1288`):** Milestones 3A.2 & 3A.3 (`FiberContext` async/FFI/layer JS & `.d.ts` codegen, pay-as-you-go `_taut_async.mjs`, duration literal lexing, `tautc test --sim --dpor --shrink --faults` CLI & DAG cache, `phase3a_cores/{order_service.tt,sim_races.tt}`; `COMPILER_CACHE_VERSION = "tautc-phase3a-c118"`)
> - **Commit 119 (`31a137a`):** Milestone 3A.4 (`TypeKind.Ref { elem }` + `Ref.{new,get,set}` + `Assert.that`, real DPOR double-reservation & cleanup-leak discovery in `sim_races.tt`, `kd == "write"` fault injection, sync+async `Schedule.retry`, `foreign fn` `encode`/`decode` forwarding, `diff_phase3a.ts` `54/54`, `run_phase3a_gate.ts` `60/60`, `PHASE3A_REPORT.md`; `COMPILER_CACHE_VERSION = "tautc-phase3a-c119"`)
> - **Commit 120 (this commit):** External audit hardening (duration literal ban in ordinary exprs/patterns, `Scope`/`Task`/`Ref` parameter & captured-closure region escapes, `Schedule.retry` sync/async + arity/`uses`/`fails`, unawaited async fn-values, sync `Array.*` HOF async ban, `layer` builtin effect ban & cross-module `with_layer`, pure-L3 `Ref` check via `fn_declared_uses`, import-only `_taut_async.mjs` check, engine version in sim cache key, compiled `foreign fn` wrapper dispatch & `encode`/`decode` copy-on-egress/ingress & explicit `passSignal`, `.await` in `if`/`match`/`block`/`try`, idempotent `_tautBox` & nested thenable safety, `_tautFail` + `onAbort` Ok-skip & uninterruptible async cleanup, `timeout`/`grace` non-masking, `.d.ts` recursive `Scope`/`Task` scan, effectful L3 -> `Unknown` in `vcgen.blood`, adaptive quiescence drain + isolated child scopes + ancestor DPOR + failure-preserving shrinker in `sim_runtime.blood`, real `cleanup_leak_bug` `"lock leaked"` / `cleanup_on_abort_fixed` `ok`, non-tail `_Fail` propagation in `emit_expr.blood`, and `diff_phase3a.ts` `107/107` Bun/Node; `COMPILER_CACHE_VERSION = "tautc-phase3a-c120"`)
> **Toolchain:** `blood 0.0.22` · `Z3 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8)
> **Runner:** `bun run test:phase3a` (`package.json` → `compiler/tests/run_phase3a_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), and `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`) untouched.

---

## 1. Architecture Overview

Phase 3A delivers structured async concurrency (`Scope(r)`, `Task(r, a)`), static dependency injection (`layer`, `with_layer`), checked npm FFI with copy-on-egress/ingress schemas and thenable boxing, and a deterministic DPOR + shrinking simulator (`tautc test --sim`), keeping **`0 B` overhead** on sync-only bundles:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `taut_syntax/src/lexer.blood` | 672 | Duration suffixes on integer literals (`10_seconds`, `500_ms`, `5_minutes`, `2_hours`) while rejecting `10_`, `10__seconds`, `10_bogus`, `10d` |
| `taut_syntax/src/ast.blood` | 691 | `TopDecl.Layer(LayerDecl)`, `TopDecl.Test(TestDecl)`, `TopDecl.Simulate(SimulateDecl)`, `Ast.layer_bindings` |
| `taut_syntax/src/parser.blood` | 1,807 | Contextual `layer`/`test`/`simulate` parsing (remaining valid ordinary identifiers) |
| `taut_syntax/src/fmt.blood` | 1,424 | Canonical idempotent formatting for `layer`, `test`, `simulate` |
| `taut_typecheck/src/types.blood` | 675 | `TypeKind.Scope { reg }`, `TypeKind.Task { elem, reg }`, `TypeKind.Ref { elem }` (`mk_scope`, `mk_task`, `mk_ref`) |
| `taut_typecheck/src/regions.blood` | 1,134 | DAG-memoized Tofte–Talpin region-escape tracking across `Scope`, `Task`, and sink-region-tracked `Ref` (blocking helper `stash`/`put_fn` & captured-`Ref` closure escapes) |
| `taut_typecheck/src/check_call.blood` | 9,131 | `with_scope`, `Scope.{spawn,on_abort,sleep,timeout,step_read,step_write}`, `Task.join`, cross-module `with_layer`, `Array.map_seq_async`/`map_par_async`, sync `Array.*` HOF async ban, sync/async `Schedule.retry`, `Ref.{new,get,set}` (`fn_declared_uses` pure-L3 ban), `Assert.that`, `expr_contains_await` (`ast.stmts` direct indexing), unawaited async fn-value checks |
| `taut_typecheck/src/check_decls.blood` | 2,154 | Pass-1 `Layer` registration, custom `cap` realm checks on both regular `fn` and `foreign fn` |
| `taut_typecheck/src/check_ffi.blood` | 455 | Duration syntax validation (`timeout`, `cancel none(grace: ...)`) & `encode`/`decode` schema type matching |
| `taut_typecheck/src/check_module.blood` | 3,482 | `check_layer_decl` (forbids `Async`/`Write`/`NonIdempotent`/`Div`), `check_layer_cycles` (`CyclicLayer`), `check_test_or_sim_decl` |
| `taut_verify/src/vcgen.blood` | 7,468 | Effectful / `uses { Async }` L3 functions report `Unknown` (never bare `Proved`); pure L3 cores stay `Proved`; `foreign fn` callers stay `ProvedModulo` |
| `taut_js/src/async_runtime.blood` | 45 | `_taut_async.mjs` emitter (**`2,425 B` `gzip -9`** Bun / **`2,432 B`** Node): `FiberContext`, `runAsync`, `onAbort` (Ok-skip, uninterruptible LIFO async cleanup on `_tautFail`/`Interrupt`/`Defect`), `withScope`, `sleep`, `timeout` (never masks `FinalizerTimeout`), `callForeign`, `mapSeqAsync`/`mapParAsync`, `scheduleRetry`, idempotent `_tautBox`/`_tautUnbox` |
| `taut_js/src/sim_runtime.blood` | 73 | `_taut_sim.mjs` emitter (**`4,086 B` `gzip -9`** Bun / **`4,109 B`** Node): `SimFiberContext` (full `_ctx` parity), `runSimulation`, `xoshiro128**` PRNG, adaptive quiescence drain, isolated child scopes per `spawn`, ancestor DPOR backtracking (`parentOf`), fault injection (`io`/`foreign`/`write`, never `spawn`), failure-signature-preserving shrinker |
| `taut_js/src/emit_module.blood` | 2,183 | `needs_async_runtime` (`false` on sync-only -> `0 B`), `foreign npm`/`fn` wrappers (explicit-only `passSignal`, copy-on-egress `encode` & copy-on-ingress `decode` `.schema` validation on sync & async), `_layer$...`, `__taut_tests` |
| `taut_js/src/emit_expr.blood` | 18,265 | Compiled `foreign fn` wrapper dispatch, `ExprKind.Await` (`instanceof _Fail` + non-tail `_tautFail` propagation), `.await` in `if`/`match`/`block`/`try` (`_tautUnbox(await (async () => ...)())`), cross-module `with_layer`, idempotent thenable boxing, sync+async `Schedule.retry`, `Ref.{new,get,set}`, `Assert.that` |
| `taut_js/src/facade.blood` | 3,170 | Async `pub export fn` facade (`runAsync` / `runSimulation` checking `!_simR.ok`, `_tautUnbox` on `opaque foreign`) |
| `taut_js/src/dts.blood` | 1,586 | Recursive `dts_module_scan_async_refs` emitting `Scope` & `Task<T>` whenever referenced in exported types/signatures, `Promise<Outcome<T, E | BoundaryError>>` / `Promise<T>`, `Ref<T>` |
| `taut_cache/src/incremental.blood` | 1,841 | Import-only `_taut_async.mjs` detection (`bytes_has_async_runtime_import`, checking both `js_bytes` & `_internal/<Mod>.mjs`) |
| `taut_audit/src/test_runner.blood` | 1,347 | `run_project_sim_tests`: BLAKE3-nonced temp dir, engine `--version` in DAG cache key, `rv === false` & `rv._tautFail` failure detection, `sim_test_results.cache` |
| `taut_driver/src/main.blood` | 968 | `tautc test --sim [--dpor|--no-dpor] [--shrink|--no-shrink] [--seed <N>] [--max-schedules <N>] [--faults] [--runtime bun|node] [--json]` |
| `tests/phase3a_cores/order_service.tt` | 109 | Showcase combining L3 pure core (`reserve_cas`, `order_total` bare `Proved`) with `Async` service layer, `OrderLayer`, `map_seq_async`/`map_par_async`, `Schedule.retry`, and thenable-safe `{ then: Int, ... }` record |
| `tests/phase3a_cores/sim_races.tt` | 127 | 5 `simulate` targets using `Ref` + `Assert.that` + `try/catch`: `double_reservation_bug`, `double_reservation_cas_fixed`, `cleanup_leak_bug` (`"lock leaked"`), `cleanup_on_abort_fixed` (`ok: true`), `grace_timeout_virtual_clock` |
| `tests/diff_phase3a.ts` | 757 | 107-check dual-runtime Bun & Node Phase 3A end-to-end suite (§1–§6) |
| `tests/run_phase3a_gate.ts` | 612 | Master 60-step Phase 3A exit-gate runner (`bun run test:phase3a`) |

---

## 2. Compiler Health, Sanitizers, Release Binary, Runtime Sizes & Benchmarks

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` | 0 errors | PASS |
| Unit tests | `blood test` (incl. `26/26` `taut_typecheck`, `12/12` `taut_js`, `36/36` `taut_verify`) | **`117/117 passed`** (`executed=36, cached=81, 0 fail/skip/refused`) | 100% pass | PASS |
| ASan | `blood test --asan` | **`117/117 passed`** (`executed=117, 0 leaks/ASan issues`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`117/117 passed`** (`executed=117, 0 UB`) | 0 UB | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`6.67 MiB`** (`<= 8 MiB`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Build time / RSS | `run_phase3a_gate.ts` release build | warm **`504 ms`**, **`peakRSS = 307.7 MiB`** (cold clean-archive: `~15 s`, `~1.3 GiB`) | measured | PASS |
| Sync async-runtime cost | `Sync.Only` (incl. `"_taut_async.mjs"` string literal, cold & warm) | **`0 B`** (no `_taut_async.mjs` emitted or imported) | `0 B` | PASS |
| `_taut_async.mjs` size | `gzip -9` | **`2,425 B`** (Bun) / **`2,432 B`** (Node) | `<= 3,584 B` | PASS |
| `_taut_sim.mjs` size | `gzip -9` | **`4,086 B`** (Bun) / **`4,109 B`** (Node) | test-only | PASS |
| Combined async + sim | `gzip -9` | **`6,511 B`** (Bun) / **`6,541 B`** (Node) | `<= 7,168 B` | PASS |
| Zombie Z3 check | PID-scoped descendant check (`ps -eo pid,ppid,comm`) | **`0` zombie processes** | `0` | PASS |
| Bun benchmarks (`JSC`) | `bench_js_v1.ts` (6/6) | **`peak = 1.92x`** (`ledger(f):1.20x inventory(f):1.91x invoice(f):1.21x ledger(i):1.92x inventory(i):1.22x invoice(i):1.14x`) | `<= 2.00x` | PASS |
| Node benchmarks (`V8`) | `bench_js_v1.ts` (6/6) | **`peak = 1.92x`** (`ledger(f):1.34x inventory(f):1.57x invoice(f):1.28x ledger(i):1.45x inventory(i):1.75x invoice(i):1.92x`) | `<= 2.00x` | PASS |

---

## 3. Master Phase 3A Exit Gate (`bun run test:phase3a` — `60/60` Steps, `214.9 s`)

### 3.1 Phase 3A Steps (`7/7` PASS)

| Step | Runtime / Mode | Measured Result | Status |
|---|---|---|---|
| `diff_phase3a.ts` (§1–§6) | Bun 1.4.5 (JSC) | `PASS` (`107/107`), `zombieZ3 = 0` | PASS |
| `diff_phase3a.ts` (§1–§6) | Node v26.15.1 (V8) | `PASS` (`107/107`), `zombieZ3 = 0` | PASS |
| Runtime size budget | `Sync.Only` + `Order.Service` + `Sim.Races` | `syncAsync = 0 B`, `async = 2,425 B gz`, `sim = 4,086 B gz`, `total = 6,511 B / 7,168 B gz` | PASS |
| `verify --ci: order_service L3` | `order_service.tt` (`Order.Service`) | `reserve_cas = Proved`, `order_total = Proved` (`40 ms`) | PASS |
| `sim_races --sim --dpor --shrink` | Bun 1.4.5 (JSC) | `5 sims: bug=false(sw=3), cas_fixed=true` (`19 ms`) | PASS |
| `sim_races --sim --dpor --shrink` | Node v26.15.1 (V8) | `5 sims: bug=false(sw=3), cas_fixed=true` (`45 ms`) | PASS |
| Zombie `z3` check | PID-scoped runner tree (`ps -eo pid,ppid,comm`) | `PASS` (`0`) | PASS |

### 3.2 Phase 2 & Phase 1 Regression Steps (`53/53` PASS)

- **Phase 2 (`8/8` PASS):** `diff_verify.ts` PASS (Bun `6,625 ms` & Node `6,680 ms`), `diff_machine.ts` PASS (`tscStrict = OK`, Bun `1,633 ms` & Node `1,668 ms`), all 4 L3 cores `build --js --verified --ci` PASS (`ledger` `62 ms`, `inventory` `55 ms`, `invoice` `149 ms`, `checkout_machine` `99 ms`).
- **Phase 1 (`45/45` PASS, dual-runtime Bun & Node):** all `diff_*` and `fuzz_*` suites, `diff_cache.ts` (warm `1–2 ms`, body `3–4 ms`), `diff_audit_cli.ts`, `blood check --all-errors`, `blood test`/`--asan`/`--ubsan` (`117/117`), release build (`6.67 MiB` libc-only), and `bench_js_v1.ts` (`12/12 <= 2.00x`, Bun `1.92x` / Node `1.92x`).

---

## 4. `diff_phase3a.ts` Coverage & Verified Simulation Results (`107/107` Bun & Node)

- **§1 Pay-as-you-go runtime sizes:** `Sync.Only` (containing string literal `"_taut_async.mjs"`) emits zero `_taut_async.mjs` on both cold & warm builds (`0 B`); `Order.Service` emits `_taut_async.mjs` (`2,425 B` gz Bun / `2,432 B` gz Node); `_taut_sim.mjs` (`4,086 B` gz Bun / `4,109 B` gz Node); combined `6,511 B` / `6,541 B <= 7,168 B`.
- **§2 Full async service (`order_service.tt`) & `.d.ts`:** `run_order_service([1, 2, 3]) === 46`, `id_async_thenable({ $then: 777, ... }).$then === 777`, `Dts.Refs.d.ts` emits `interface Scope` & `interface Task` and passes `tsc --noEmit --strict`, and `tautc verify --ci` proves `reserve_cas` & `order_total` bare `Proved` L3 while reporting `load_quote`, `commit_marker`, and `run_order_service` as `Unknown`.
- **§3 Checked FFI, copy-on-egress/ingress & thenables:** `call_get_user(7) === 70` (default `passSignal: false` — no leaked `AbortSignal`), `call_basename("/a/b/c.txt") === "c.txt"` (sync wrapper, `0 B` async runtime), `encode Req.schema` freezes/copies outbound object (`call_mutate_req(42) === 42`), `decode Req.schema` rejects `{ id: "bogus" }`, `call_evil()` returns original `evilObj` with `evilThenCalls === 0`, `cancel: AbortSignal` fires on timeout, `timeout(6)` does not mask `FinalizerTimeout` from `cancel: none(grace: 8)`, and resolving during `grace` still fails with `Timeout`.
- **§4 Static negative rejections (`23/23`) & positive ergonomics:** `scope_escape`, `task_escape`, `closure_scope_escape`, `param_scope_spawn_escape`, `param_scope_on_abort_escape`, `ref_helper_escape`, `captured_ref_closure_escape`, `duration_in_expr`, `retry_non_idempotent`, `retry_bad_arity`, `retry_non_fn`, `retry_undeclared_fail`, `unawaited_async_fn_val`, `sync_map_async_cb`, `cap_realm_violation`, `layer_provides_async`, `cyclic_layer`, `layer_cap_leak`, `missing_async`, `unhandled_async`, `predecl_bad_hof`, `ref_in_pure_l3`, `ref_in_pure_l3_with_layer`; plus positive `fn body(s: Scope) -> Int` / `let t: Task(Int)` and cross-module `with_layer(Leaf.MyLayer, ...)` returning `99`.
- **§5 End-to-end async semantics:** `.await` inside `if`/`match`/`block`/`try` (`await_in_ctrl(true) === 19`), sync `Schedule.retry` in async fn (`7`), `on_abort` skipped on `Ok` exit (`0`), async `Scope.sleep(1).await` cleanup inside `on_abort` (`1`), single & nested `mid_id -> inner_id` thenable passthrough (`0` `.then` calls, no double-boxing), `map_seq_short_circuit` (`2`), `map_par_fail_cancel` (`1`), async `retry_async_fail` (`3`), `non_tail_par_fail` (`1`), and `non_tail_scope_fail` (`1`).
- **§6 Deterministic simulator (`sim_races.tt` + `Sim.Extra`):**
  - `double_reservation_bug`: **`ok: false`** (`"double reservation detected"`), shrunk **`7 -> 3`**.
  - `double_reservation_cas_fixed`: **`ok: true`** across **`11` DPOR schedules**.
  - `cleanup_leak_bug`: **`ok: false`** specifically with **`"lock leaked"`**.
  - `cleanup_on_abort_fixed`: **`ok: true`**.
  - `grace_timeout_virtual_clock`: virtual-clock `Scope.sleep(5000)` / `Scope.timeout(100, ...)` completes cleanly in `< 5 ms`.
  - `ret_false` & `ret_fail`: **`ok: false`**; `nest8`: **`ok: true`** (zero false `Deadlock`); `nested_spawn_race`: caught on seeds **`0` & `2`**; `--faults --seed 42` shrinker preserves signature **`4 -> 3`**; warm DAG cache **`cache_hits: 5, cache_misses: 0`**.
- **Cache version:** `COMPILER_CACHE_VERSION = "tautc-phase3a-c120"` in `compiler/pkg/taut_cache/src/fingerprints.blood` and `compiler/pkg/taut_cache/src/cache_tests.blood`.
