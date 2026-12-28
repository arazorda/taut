# Taut Phase 5B Exit-Gate Report (Native C99 + Perceus RC Backend)

> **Status:** **PASS — Full Phase 5B Exit Gate green (`71/71` Phase 5A regression steps + `4/4` Phase 5B steps = `5/5` top-level gate steps, `395.2 s` total) — Commit 165**
> **Baseline:** `phase5a-freeze` (`46dc63f`, Commit 163, unanimous 3/3 external APPROVE) · Commit 164 (`cf198a8`)
> **Toolchain:** `blood 0.0.25 (store vintage #e480e909)` · `Apple clang 21.0.0` (`-std=c99`) · `Z3 version 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase5b` (`package.json` → `compiler/tests/run_phase5b_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`), `compiler/PHASE3A_REPORT.md` (`phase3a-freeze` `e2c06ac`), `compiler/PHASE3B_REPORT.md` (`phase3b-freeze` `5441241`), `compiler/PHASE4_REPORT.md` (`phase4-freeze` `7aabe66`), and `compiler/PHASE5A_REPORT.md` (`phase5a-freeze` `46dc63f`) untouched. `compiler/pkg/taut_js/` untouched.

---

## 1. Architecture & Deliverables Overview

Phase 5B delivers Spec §8's **Native C99 + Perceus RC backend** (`tautc build --c` reusable C99 library mode and `tautc build --native` standalone binary mode), reusing `taut_interp`'s target-neutral `CoreModule` (`DecisionTreePool`) and `taut_verify`'s target-neutral `ProvedErasureSet` (`ProofCertificate`) while keeping the entire `tautc` `--release --opt 3 --lto thin` binary **`3,981 B` under the `8.00 MiB` (`8,388,608 B`) libc-only cap**:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `compiler/pkg/taut_interp/src/core_ir.blood` | 262 | Added target-neutral metadata (`is_pub`, `is_proof`, `is_remote`, `fails_names`/`fails_defs`, `uses_names`, `param_positional`, `has_requires`/`has_ensures`/`has_assume`, module `has_view_decl`/`has_machine_decl`/`has_foreign_decl`/`has_remote_decl`) |
| `compiler/pkg/taut_interp/src/lower.blood` | 1,043 | Populates new `CoreFn` / `CoreModule` metadata from `TypeEnv` + AST |
| `compiler/pkg/taut_c/package.blood` | 13 | New workspace package `taut_c` (`deps`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_verify`) |
| `compiler/pkg/taut_c/src/lib.blood` | 255 | `emit_project_c` / `emit_project_c_with_types`, `COptConfig`, fail-closed `check_target_supported` (rejects `view`, `foreign fn`, `foreign component`, `remote fn`, `machine`, and **any** non-empty `uses` capability with `UnsupportedTargetFeature`) |
| `compiler/pkg/taut_c/src/c_runtime.blood` | 312 | Compact freestanding C99 `taut_rt.h` (`23,550 B`, `-5,986 B` vs c164): checked i53/i32/w32/`taut_f64_rem`/f64/`taut_i128` `Decimal53` (`HalfEven`/`Floor`/`Ceil`/`Trunc`), file-scope `TAUT_STR_DEF` (zero stack-use-after-scope), `taut_arr_eq`, Perceus RC `TautStr*`/`TautArr*` (`rc == 1` in-place reuse + COW copy + `TAUT_RC_STATS`), strict UTF-8 validation (`taut_utf8_decode`), hardened RFC-8259 `taut_jp_*` JSON CLI decoders (rejects `[1.]`, `[1.e2]`, `[01]`, `[+1]`, `[1e]`), `NonFiniteFloat` trap in `taut_print_f64`, cold `taut_trap` |
| `compiler/pkg/taut_c/src/c_types.blood` | 790 | C99 ABI type lowering (all-scalar structs/tuples/ADTs unboxed on stack), deterministic canonical Taut `TypeId`-keyed mangling (never erased C type), buffered non-re-entrant per-type `inc`/`dec`/`eq`/`print` helpers (`taut_arr_eq`, 0-field struct `(void)` casts, `-Wall -Wextra -Werror` clean) |
| `compiler/pkg/taut_c/src/c_emit.blood` | 1,839 | `CoreExpr` + `DecisionTreePool` C99 emitter: static-storage `TAUT_STR_DEF` w/ trigraph `?\?` & `\000` escaping, `for(;;)` self-TCO incl. `Match` arms (`1,000,000` depth), inline `Array.fold`/`map`/`count_by`/`all`/`any` (incl. fused fn-ref callbacks), `Opaque` recursive boundary checks + `(void)self;`, narrowing checks on returns/`StructLit`/calls, `Domain.from_int` without hijacking user `A.from_int`, `taut_i128` in `requires`/`ensures`, LHS-before-RHS binops w/ `?`, ADT tags by `AdtDefId`, `Decimal53(4)` literal patterns, or-pattern bindings, multi-error `fails { E1, E2 }`, 0-field & 65+ field `bool _seen[N]` struct decoders, `(void)_r;` on `Unit` exports, Perceus RC cleanup across all early-`?`/`fail` paths, cycle-guarded & fully fail-closed `UnsupportedTargetFeature` |
| `compiler/pkg/taut_c/src/c_tests.blood` | 157 | Unit tests for `taut_rt.h` (`TAUT_STR_DEF`/`taut_f64_rem`/`taut_arr_eq`/`NonFiniteFloat`), `for(;;)` TCO + `ProvedErasureSet` erasure, escaping/`taut_i128`/`(void)_r;`, `ReentC` (`Array` inside struct/ADT/error), and fail-closed `view`/`foreign`/recursive ADT/`BigInt`/`Secret` |
| `compiler/pkg/taut_driver/package.blood` | 19 | Adds `Dep { name: "taut_c" }` |
| `compiler/pkg/taut_driver/src/c_cli.blood` | 253 | `run_c_build` wiring `verify_with_fp7_cache`, `ProvedErasureSet`, `check_files_reuse_asts`, `emit_project_c_with_types`, `taut_rt.h`/`taut_module.h`/`taut_module.c` emission, and argv-only `cc -std=c99 -O2` (or `-O1`) compilation (0 shell injection) |
| `compiler/pkg/taut_driver/src/main.blood` | 1,779 | Adds `--c` and `--native` flags to `tautc build` (mutually exclusive with `--js`) |
| `compiler/pkg/taut_cache/src/fingerprints.blood` | 950 | `COMPILER_CACHE_VERSION = "tautc-phase5b-c165"` (`TMI_VERSION` remains `4`) |
| `compiler/pkg/taut_cache/src/cache_tests.blood` | 686 | Updated cache version assertion (`"tautc-phase5b-c165"`) |
| `compiler/tests/diff_phase5b.ts` | 971 | Dual-runtime differential, security, Round-1 regression & 50-program 3-way fuzz suite §1–§8 (`564/564` Bun, `564/564` Node) |
| `compiler/tests/bench_phase5b.ts` | 260 | In-process `clock_gettime(CLOCK_MONOTONIC)` C99 benchmark harness (fixed `taut_arr_new(50, sizeof(...))` order, ASan/UBSan clean) |
| `compiler/tests/run_phase5b_gate.ts` | 122 | Master Phase 5B exit-gate runner (`bun run test:phase5b`: 71 Phase 5A steps + 4 Phase 5B steps) |
| `package.json` | 24 | Added `"test:phase5b"` script |
| `README.md` | 96 | Updated with Phase 5B `--c` / `--native` capabilities and measured metrics |

---

## 2. Compiler Health, Sanitizers, Release Binary & Differential Gate

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` | 0 errors | PASS |
| Unit tests | `blood test` | **`189/189 passed`** (`0` fail/skip/refused; incl. `4/4` `taut_c.*`) | 100% pass | PASS |
| ASan | `blood test --asan` | **`189/189 passed`** (`0` leaks/ASan issues) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`189/189 passed`** (`0` UB) | 0 UB | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`8,384,627 B`** (`8.00 MiB`, **`3,981 B` headroom**) | `<= 8 MiB` (`8,388,608 B`) | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` (`libcOnly = true`) | libc-only | PASS |
| Phase 5A regression gate | `run_phase5a_gate.ts` | **`71/71 PASS`** (`365.2 s`, P4 peak Bun `1.34x`, Node `1.34x`) | `71/71` | PASS |
| `diff_phase5b.ts` (Bun) | `bun run compiler/tests/diff_phase5b.ts` | **`564/564 PASS`** (`14,458 ms`, §1–§8 incl. 50-prog 3-way fuzz, `-Werror` + ASan/UBSan) | 100% pass | PASS |
| `diff_phase5b.ts` (Node) | `node compiler/tests/diff_phase5b.ts` | **`564/564 PASS`** (`11,662 ms`, §1–§8 incl. 50-prog 3-way fuzz, `-Werror` + ASan/UBSan) | 100% pass | PASS |
| `bench_phase5b.ts` | `bun run compiler/tests/bench_phase5b.ts` | **`PASS`** (`2,342 ms`; `t_invoice` harness ASan/UBSan `SAN_OK 167230`) | measured | PASS |
| Reviewer adversarial re-audit | `tautc-rev165b` (`#2597`) | **`APPROVE`** (`29/29` deep `rc_deep`, `0` ASan/UBSan/LSan errors, `allocs == frees`) | 0 blockers | PASS |
| Master Phase 5B gate | `bun run test:phase5b` | **`PASS (5/5 top-level steps | 395.2 s)`** | 100% pass | PASS |

---

## 3. Native C99 Benchmarks (`bench_phase5b.ts`, `cc -std=c99 -O2`, in-process `clock_gettime`)

Public boundary C99 ABI calls (`tautc build --c --verified --opt --ci`, retaining all boundary domain/opaque/struct invariant and `requires` checks) vs. inlined single-TU hand-written C99 loops and Phase 5A JS facades (`bench_phase4.ts`):

| Workload | Native Taut C99 | Hand-Written C99 (inlined) | Bun JSC Facade (`bench_phase4`) | Node V8 Facade (`bench_phase4`) | Speedup vs JS Facades |
|---|---:|---:|---:|---:|---:|
| `ledger.transfer` | **`9.59 ns/op`** (`10.67` rev) | `2.82 ns/op` | `~313.5 ns/op` | `~251.5 ns/op` | **`~26–33x` faster** |
| `inventory.reserve` | **`4.61 ns/op`** (`4.57` rev) | `0.26 ns/op` | `~35.5 ns/op` | `~77.0 ns/op` | **`~7.7–16.7x` faster** |
| `invoice.50 items` | **`54.86 ns/op`** (`100.79` rev) | `10.15 ns/op` | `~1,839.6 ns/op` | `~3,034.3 ns/op` | **`~33.5–55.3x` faster** |

*(Note: `handC` executes as an inlined single-TU loop with no public boundary ABI call; enabling `-flto` across caller + `taut_module.c` or comparing internal bare-`Proved` entrypoints narrows the native-to-handC gap further.)*

---

## 4. Security, Soundness & Commit 165 Round-1 Remediation Summary (§6–§8, `#2588`, `#2597`)

All findings from the Phase 5B audits (`#2575` and Commit 164 Round-1 `#2588`, plus `@reviewer` `#2594` re-entrant helper emission) were fixed and regression-tested under `cc -std=c99 -Wall -Wextra -Werror -O1 -g -fsanitize=address,undefined -DTAUT_RC_STATS`:
- **Static-storage strings & safe C99 escaping:** file-scope `TAUT_STR_DEF` (eliminates block-scoped `stack-use-after-scope`), trigraph breaking (`?\?/`), 3-digit octal `\0007`.
- **Float64 & JSON CLI hardening:** `taut_print_f64` traps `NonFiniteFloat`; `taut_jp_f64` rejects `[1.]`, `[1.e2]`, `[01]`, `[+1]`, `[1e]`, `[1e+]`, `[0x1p2]`; `taut_f64_rem` traps `DivByZero`; truncated JSON strings, trailing garbage, integer overflow, excess decimal scale, missing/dup/unknown struct fields, and lone UTF-16 surrogates all trap `DecodeError`.
- **Boundary, narrowing & arithmetic soundness:** `Opaque` recurses into `base_ty` + `(void)self;`; narrowing checks enforced on returns/`StructLit`/calls; `Domain.from_int` never hijacks user `HelperA.from_int`; `taut_i128` specs avoid false `IntOverflow`; LHS-before-RHS evaluation traps `DivByZero` before RHS `?`; nested `Array(Array(Domain))` uses unique loop variables.
- **ADTs, patterns, TCO & fused fn-refs:** tags keyed by `AdtDefId`, `Decimal53(4)` literal patterns, per-tag or-pattern bindings, `CorePat.Var`, `1,000,000`-depth self-TCO in `Match` arms, fused fn-ref callbacks (`Array.all`/`count_by`).
- **Non-re-entrant helpers & ABI completeness:** `emit_product_type`/`emit_tagged_union_type` buffer helper bodies before appending to `reg.helpers_*` (verified on struct/ADT/error holding `Array(Int)` & `Array(Array(Decimal53(2)))` with `taut_arr_eq`); 0-field & 65-field `bool _seen[N]` structs; `Unit` export `(void)_r;`; multi-error `fails { E1, E2 }`; multi-module `Units.max` & internal ADT helpers.
- **Perceus RC & fail-closed guarantees:** `allocs == frees` verified across all ok, error, early-`?` (`match`/tuple/`Eq`/`StructLit`/`StructUpdate`/`Array.push`), and `Reent165` paths plus `50/50` deterministic 3-way fuzz (`--native` vs `taut_interp` & `--js`); recursive ADTs, `BigInt`, `DecimalBig`, `Secret`, unmonomorphized generics, cross-module scalar `let`, and tuple-index opaque invariants all fail closed with `UnsupportedTargetFeature` (zero SIGSEGV).

---

## 5. Non-Blocking Follow-Ups (Commit 166 / Optional Phase 5C)

- `c_emit.blood:790–791` (`emit_block_stmts` `CoreStmt.Let`): non-RC `let _ = fail_if(...)?` leaves `int64_t _l_N=_ok_M;` unused under `-Wall -Wextra -Werror` (emit `(void)lt;` for wildcard binds).
- `Array.set` is not lowered yet (cleanly fails closed with `UnsupportedTargetFeature`).
- Optional `--wasm` backend (`clang --target=wasm32` / `emcc` compiling freestanding `taut_rt.h` + `taut_module.c`) deferred to Phase 5C.
