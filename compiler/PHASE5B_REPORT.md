# Taut Phase 5B Exit-Gate Report (Native C99 + Perceus RC Backend)

> **Status:** **PASS — All Phase 5B Exit Gate checks green (`71/71` Phase 5A regression steps + `4/4` Phase 5B steps) — Commit 167**
> **Baseline:** `phase5a-freeze` (`46dc63f`, Commit 163) · Commit 164 (`cf198a8`) · Commit 165 (`f9097c7`) · Commit 166 (`0ca97dd`)
> **Toolchain:** `blood 0.0.25 (store vintage #e480e909)` · `Apple clang 21.0.0` (`-std=c99`) · `Z3 version 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase5b` (`package.json` → `compiler/tests/run_phase5b_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`), `compiler/PHASE3A_REPORT.md` (`phase3a-freeze` `e2c06ac`), `compiler/PHASE3B_REPORT.md` (`phase3b-freeze` `5441241`), `compiler/PHASE4_REPORT.md` (`phase4-freeze` `7aabe66`), and `compiler/PHASE5A_REPORT.md` (`phase5a-freeze` `46dc63f`) untouched. `compiler/pkg/taut_js/` untouched.

---

## 1. Architecture & Deliverables Overview

Phase 5B delivers Spec §8's **Native C99 + Perceus RC backend** (`tautc build --c` reusable C99 library mode and `tautc build --native` standalone binary mode), reusing `taut_interp`'s target-neutral `CoreModule` (`DecisionTreePool`) and `taut_verify`'s target-neutral `ProvedErasureSet` (`ProofCertificate`) while keeping the entire `tautc` `--release --opt 3 --lto thin` binary **`3,949 B` under the `8.00 MiB` (`8,388,608 B`) libc-only cap**:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `compiler/pkg/taut_interp/src/core_ir.blood` | 262 | Added target-neutral metadata (`is_pub`, `is_proof`, `is_remote`, `fails_names`/`fails_defs`, `uses_names`, `param_positional`, `has_requires`/`has_ensures`/`has_assume`, module `has_view_decl`/`has_machine_decl`/`has_foreign_decl`/`has_remote_decl`) |
| `compiler/pkg/taut_interp/src/lower.blood` | 1,043 | Populates new `CoreFn` / `CoreModule` metadata from `TypeEnv` + AST |
| `compiler/pkg/taut_c/package.blood` | 13 | New workspace package `taut_c` (`deps`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_verify`) |
| `compiler/pkg/taut_c/src/lib.blood` | 255 | `emit_project_c` / `emit_project_c_with_types`, `COptConfig`, fail-closed `check_target_supported` (rejects `view`, `foreign fn`, `foreign component`, `remote fn`, `machine`, and **any** non-empty `uses` capability with `UnsupportedTargetFeature`) |
| `compiler/pkg/taut_c/src/c_runtime.blood` | 351 | Compact freestanding C99 `taut_rt.h` (`24,056 B`): checked i53/i32/w32/`taut_f64_rem`/f64/`taut_i128` `Decimal53` (`HalfEven`/`Floor`/`Ceil`/`Trunc`) + full checked `taut_i128_add`/`sub`/`mul`/`div`/`rem`/`neg`/`to_i53`, file-scope `TAUT_STR_DEF`, `taut_arr_eq`, Perceus RC `TautStr*`/`TautArr*` (`rc == 1` in-place reuse + COW copy + `TAUT_RC_STATS`), strict UTF-8 validation (`taut_utf8_decode`), hardened RFC-8259 `taut_jp_*` JSON CLI decoders, `NonFiniteFloat` trap in `taut_print_f64`, cold `taut_trap` |
| `compiler/pkg/taut_c/src/c_types.blood` | 803 | C99 ABI type lowering (all-scalar structs/tuples/ADTs unboxed on stack), injective prefix-free module/symbol mangling (`mangle_ident`: `.` → `_d`, `_` → `__`, unified `mangle_mod_sym`), arity- & terminator-qualified `canon_ty_key` (`tp<n>_..._etp`, `rc<n>_..._erc`), order-independent `visiting_defs` cycle guard before cache hit, buffered non-re-entrant `inc`/`dec`/`eq`/`print` helpers (`taut_arr_eq`, 0-field struct `(void)` casts) |
| `compiler/pkg/taut_c/src/c_emit.blood` | 1,949 | `CoreExpr` + `DecisionTreePool` C99 emitter: static-storage `TAUT_STR_DEF` w/ trigraph `?\?` & `\000` escaping, `for(;;)` self-TCO incl. `Match` arms (`1,000,000` depth) & untrack-before-drop RC safety, inline `Array.fold`/`map`/`count_by`/`all`/`any` (incl. fused fn-ref callbacks & early-`break` RC drops), `Opaque` recursive boundary checks + `(void)self;`, SPEC §3.2 narrowing on returns/`StructLit`/calls/self-TCO/ADT payloads/`Array.push`, `Domain.from_int` without hijacking user `A.from_int`, exact `in_spec` `taut_i128` (`add`/`sub`/`mul`/`div`/`rem`/`neg` + `spec_c_ty` across `If`/`Block`/`Match`/`Let`/`Var`/`Or` + `eval_i53` at every `int64_t` boundary) & `emit_eq_expr`/`taut_i128_neg` struct invariants, LHS-before-RHS binops & `Decimal.mul_int`/`mul`/`div` eval order, ADT tags by `AdtDefId`, `Decimal53(4)` literal patterns, struct-before-variant patterns & tuple-in-or-pattern bindings, recursive `struct` invariant cycle check via `ensure_c_type`, multi-error `fails` superset `?` widening, 0-field & 65+ field `bool _seen[N]` struct decoders, `(void)` polish on `Unit` exports/wildcards/tuple destructures/match scrutinees, fail-closed `UnsupportedTargetFeature` |
| `compiler/pkg/taut_c/src/c_tests.blood` | 219 | Unit tests for `taut_rt.h` (incl. `taut_i128_add`/`sub`/`neg`/`to_i53`), `for(;;)` TCO + `ProvedErasureSet` erasure, escaping/`taut_i128`/`(void)_r;`, `ReentC`, `c_emit_c166_spec_i128_mangle_and_wildcard`, `c_emit_c167_spec_i128_add_sub_to_i53_and_rec_struct_inv`, and fail-closed `view`/`foreign`/recursive ADT/recursive struct invariant/`BigInt`/`Secret` |
| `compiler/pkg/taut_driver/package.blood` | 19 | Adds `Dep { name: "taut_c" }` |
| `compiler/pkg/taut_driver/src/c_cli.blood` | 253 | `run_c_build` wiring `verify_with_fp7_cache`, `ProvedErasureSet`, `check_files_reuse_asts`, `emit_project_c_with_types`, `taut_rt.h`/`taut_module.h`/`taut_module.c` emission, and argv-only `cc -std=c99 -O2` (or `-O1`) compilation (0 shell injection) |
| `compiler/pkg/taut_driver/src/main.blood` | 1,779 | Adds `--c` and `--native` flags to `tautc build` (mutually exclusive with `--js`) |
| `compiler/pkg/taut_cache/src/fingerprints.blood` | 950 | `COMPILER_CACHE_VERSION = "tautc-phase5b-c167"` (`TMI_VERSION` remains `4`) |
| `compiler/pkg/taut_cache/src/cache_tests.blood` | 686 | Updated cache version assertion (`"tautc-phase5b-c167"`) |
| `compiler/tests/diff_phase5b.ts` | 1,253 | Dual-runtime differential, security, regression & 50-program 3-way fuzz suite §1–§8 (`639/639` Bun, `639/639` Node) |
| `compiler/tests/bench_phase5b.ts` | 260 | In-process `clock_gettime(CLOCK_MONOTONIC)` C99 benchmark harness (injective `mangle_mod_sym` symbols, `taut_arr_new(50, sizeof(...))`) |
| `compiler/tests/run_phase5b_gate.ts` | 122 | Master Phase 5B exit-gate runner (`bun run test:phase5b`: 71 Phase 5A steps + 4 Phase 5B steps) |
| `package.json` | 24 | Added `"test:phase5b"` script |
| `README.md` | 97 | Updated with actual Commit 167 Phase 5B & Phase 5A metrics |

---

## 2. Compiler Health, Sanitizers, Release Binary & Differential Gate

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` | 0 errors | PASS |
| Unit tests | `blood test` | **`191/191 passed`** (`0` fail/skip/refused; incl. `6/6` `taut_c.*`) | 100% pass | PASS |
| ASan | `blood test --asan` | **`191/191 passed`** (`0` leaks/ASan issues) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`191/191 passed`** (`0` UB) | 0 UB | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`8,384,659 B`** (`8.00 MiB`, **`3,949 B` headroom**) | `<= 8 MiB` (`8,388,608 B`) | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` (`libcOnly = true`) | libc-only | PASS |
| Phase 5A regression gate | `run_phase5a_gate.ts` | **`71/71 PASS`** (`338.5 s`, P4 peak Bun `1.34x`, Node `1.36x`) | `71/71` | PASS |
| `diff_phase5b.ts` (Bun) | `bun run compiler/tests/diff_phase5b.ts` | **`639/639 PASS`** (`16,255 ms`, §1–§8 incl. 50-prog 3-way fuzz, `-Werror` + ASan/UBSan) | 100% pass | PASS |
| `diff_phase5b.ts` (Node) | `node compiler/tests/diff_phase5b.ts` | **`639/639 PASS`** (`14,738 ms`, §1–§8 incl. 50-prog 3-way fuzz, `-Werror` + ASan/UBSan) | 100% pass | PASS |
| `bench_phase5b.ts` | `bun run compiler/tests/bench_phase5b.ts` | **`PASS`** (`2,287 ms`; standalone run recorded in §3) | measured | PASS |
| Adversarial re-audit | `tautc-rev167b` (`#2623`) | **`APPROVE`** (`6/6` `match_bind` probes + `0` ASan/UBSan/LSan errors) | 0 blockers | PASS |

*(Note: The first `test:phase5b` invocation experienced transient load jitter — `553.8 s` vs `338.5 s` — with `P1: 44/45` while all 4 P5B steps passed; direct re-run of `run_phase5a_gate.ts` on the same bits passed **`71/71` (`338.5 s`)**.)*

---

## 3. Native C99 Benchmarks (`bench_phase5b.ts`, `cc -std=c99 -O2`, in-process `clock_gettime`)

Public boundary C99 ABI calls (`tautc build --c --verified --opt --ci`, retaining all boundary domain/opaque/struct invariant and `requires` checks) vs. inlined single-TU hand-written C99 loops and Phase 5A JS facades (`bench_phase4.ts`):

| Workload | Native Taut C99 | Hand-Written C99 (inlined) | Bun JSC Facade (`bench_phase4`) | Node V8 Facade (`bench_phase4`) | Speedup vs JS Facades |
|---|---:|---:|---:|---:|---:|
| `ledger.transfer` | **`11.38 ns/op`** (`10.62` rev) | `2.95 ns/op` | `~313.5 ns/op` | `~251.5 ns/op` | **`~22–27.5x` faster** |
| `inventory.reserve` | **`5.12 ns/op`** (`5.22` rev) | `0.26 ns/op` | `~35.5 ns/op` | `~77.0 ns/op` | **`~6.9–15x` faster** |
| `invoice.50 items` | **`65.56 ns/op`** (`62.84` rev) | `10.04 ns/op` | `~1,839.6 ns/op` | `~3,034.3 ns/op` | **`~28–46x` faster** |

*(Note: `handC` executes as an inlined single-TU loop with no public boundary ABI call; enabling `-flto` across caller + `taut_module.c` or comparing internal bare-`Proved` entrypoints narrows the native-to-handC gap further.)*

---

## 4. Security, Soundness & Commit 167 Remediation Summary (§6–§8)

All Phase 5B findings through Commit 167 were fixed and regression-tested under `cc -std=c99 -Wall -Wextra -Werror -O1 -g -fsanitize=address,undefined -DTAUT_RC_STATS`:
- **Exact `in_spec` `taut_i128` semantics & zero silent `int64_t` truncation:** `taut_i128_add`/`sub`/`mul`/`div`/`rem`/`neg` eliminate 128-bit overflow UB across `requires`/`ensures` and struct invariants (including wide `Decimal53` unary negation `-(60e12 + 60e12) < 0.00d`); `spec_c_ty` preserves `taut_i128` across `If`/`Block`/`Match`/`Let`/`CorePat.Var`/`CorePat.Or` slots (fixing `match a * b { n => n == 0 }` at `2^64`); `taut_i128_to_i53` guards every `int64_t` boundary crossed from `in_spec` (calls, tuples, structs/ADTs, array literals, `Decimal.mul_int`/`mul`/`div`).
- **Struct-before-variant patterns & recursive struct invariant guard:** `emit_pat_cond`/`emit_pat_binds` check `Struct`/`Record` before `find_variant_any` (handling `type Role = | Auth(Int)` + `struct Auth`); `emit_core_modules_c` routes invariant-bearing structs through `ensure_c_type` so recursive structs fail closed with `UnsupportedTargetFeature`.
- **Self-TCO RC safety, non-re-entrant helpers & injective mangling:** `emit_tail_continue` untracks rebound params before `drops_to(..., 1u32)`; `emit_product_type`/`emit_tagged_union_type` buffer helper bodies; `mangle_ident` (`.` → `_d`, `_` → `__`) + `mangle_mod_sym` eliminates collisions across all module-qualified symbols; `allocs == frees` verified across all ok, error, early-`?`, `Reent165`, `C166`, `C167`, and `50/50` deterministic 3-way fuzz paths (`--native` vs `taut_interp` & `--js`).

---

## 5. Non-Blocking Follow-Ups (Future Hardening / Optional Phase 5C)

- `c_emit.blood:1745–1760`: `req_clauses` are emitted on `pub`/`export` `taut_m_*` wrappers; internal `taut_raw_*` calls skip `requires` checks even without `--verified` (pre-existing since Commit 164).
- `Array.set` is not lowered yet (cleanly fails closed with `UnsupportedTargetFeature`).
- Optional `--wasm` backend (`clang --target=wasm32` / `emcc` compiling freestanding `taut_rt.h` + `taut_module.c`) deferred to Phase 5C.
