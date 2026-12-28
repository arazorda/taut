# Taut Phase 5B Exit-Gate Report (Native C99 + Perceus RC Backend)

> **Status:** **PASS — Full Phase 5B Exit Gate green (`71/71` Phase 5A regression steps + `4/4` Phase 5B steps = `5/5` top-level gate steps, `375.8 s` total) — Commit 169**
> **Baseline:** `phase5a-freeze` (`46dc63f`, Commit 163) · Commit 164 (`cf198a8`) · Commit 165 (`f9097c7`) · Commit 166 (`0ca97dd`) · Commit 167 (`0a47c95`) · Commit 168 (`a5e74be`)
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
| `compiler/pkg/taut_c/src/c_runtime.blood` | 305 | Compact freestanding C99 `taut_rt.h` (`23,847 B`, `-223 B` vs c168): checked i53/i32/w32/`taut_f64_rem`/f64/`taut_i128` `Decimal53` (`HalfEven`/`Floor`/`Ceil`/`Trunc`) + full checked `taut_i128_add`/`sub`/`mul`/`div`/`rem`/`neg`/`to_i64` (preserving `2^53` losslessly, trapping `IntOverflow` past `INT64_MIN..=INT64_MAX`), file-scope `TAUT_STR_DEF`, `taut_arr_eq`, Perceus RC `TautStr*`/`TautArr*` (`rc == 1` in-place reuse + COW copy + `TAUT_RC_STATS`), strict UTF-8 validation (`taut_utf8_decode`), hardened RFC-8259 `taut_jp_*` JSON CLI decoders, `NonFiniteFloat` trap in `taut_print_f64`, cold `taut_trap` |
| `compiler/pkg/taut_c/src/c_types.blood` | 803 | C99 ABI type lowering (all-scalar structs/tuples/ADTs unboxed on stack), injective prefix-free module/symbol mangling (`mangle_ident`: `.` → `_d`, `_` → `__`, unified `mangle_mod_sym`), arity- & terminator-qualified `canon_ty_key` (`tp<n>_..._etp`, `rc<n>_..._erc`), order-independent `visiting_defs` cycle guard before cache hit, buffered non-re-entrant `inc`/`dec`/`eq`/`print` helpers (`taut_arr_eq`, 0-field struct `(void)` casts) |
| `compiler/pkg/taut_c/src/c_emit.blood` | 1,981 | `CoreExpr` + `DecisionTreePool` C99 emitter: static-storage `TAUT_STR_DEF` w/ trigraph `?\?` & `\000` escaping, `for(;;)` self-TCO incl. `Match` arms (`1,000,000` depth) & untrack-before-drop RC safety, inline `Array.fold`/`map`/`count_by`/`all`/`any` (incl. fused fn-ref callbacks & early-`break` RC drops), `Opaque` recursive boundary checks + `(void)self;`, SPEC §3.2 narrowing, `Domain.from_int` without hijacking user `A.from_int`, exact `in_spec` `taut_i128` + `eval_i64`/`spec_to_i64` guards, `has_spec_fn_call` disabling bare-`Proved` erasure whenever any `requires` clause references a user function (preventing direct/compound/fn-ref/cross-module smuggling into erased `taut_raw_*`), `emit_eq_expr`/`taut_i128_neg` struct invariants, LHS-before-RHS binops & `Decimal.mul_int`/`mul`/`div`, ADT tags by `AdtDefId`, `Decimal53(4)` literal patterns, struct-before-variant patterns & tuple-in-or-pattern bindings, recursive `struct` invariant cycle check, multi-error `fails` superset `?` widening, 0-field & 65+ field `bool _seen[N]` struct decoders, `(void)` polish on `Unit` exports/wildcards/tuple destructures/named pattern binders/match scrutinees, fail-closed `UnsupportedTargetFeature` |
| `compiler/pkg/taut_c/src/c_tests.blood` | 220 | Unit tests for `taut_rt.h` (incl. `taut_i128_add`/`sub`/`neg`/`to_i64` & no `taut_i128_to_i53`), `for(;;)` TCO + `ProvedErasureSet` erasure, escaping/`taut_i128`/`(void)_r;`, `ReentC`, `c_emit_c166_spec_i128_mangle_and_wildcard`, `c_emit_c167_spec_i128_add_sub_to_i53_and_rec_struct_inv`, and fail-closed `view`/`foreign`/recursive ADT/recursive struct invariant/`BigInt`/`Secret` |
| `compiler/pkg/taut_driver/package.blood` | 19 | Adds `Dep { name: "taut_c" }` |
| `compiler/pkg/taut_driver/src/c_cli.blood` | 253 | `run_c_build` wiring `verify_with_fp7_cache`, `ProvedErasureSet`, `check_files_reuse_asts`, `emit_project_c_with_types`, `taut_rt.h`/`taut_module.h`/`taut_module.c` emission, and argv-only `cc -std=c99 -O2` (or `-O1`) compilation (0 shell injection) |
| `compiler/pkg/taut_driver/src/main.blood` | 1,779 | Adds `--c` and `--native` flags to `tautc build` (mutually exclusive with `--js`) |
| `compiler/pkg/taut_cache/src/fingerprints.blood` | 950 | `COMPILER_CACHE_VERSION = "tautc-phase5b-c169"` (`TMI_VERSION` remains `4`) |
| `compiler/pkg/taut_cache/src/cache_tests.blood` | 686 | Updated cache version assertion (`"tautc-phase5b-c169"`) |
| `compiler/tests/diff_phase5b.ts` | 1,485 | Dual-runtime differential, security, regression & 50-program 3-way fuzz suite §1–§8 (`681/681` Bun, `681/681` Node) |
| `compiler/tests/bench_phase5b.ts` | 260 | In-process `clock_gettime(CLOCK_MONOTONIC)` C99 benchmark harness (injective `mangle_mod_sym` symbols, `taut_arr_new(50, sizeof(...))`) |
| `compiler/tests/run_phase5b_gate.ts` | 122 | Master Phase 5B exit-gate runner (`bun run test:phase5b`: 71 Phase 5A steps + 4 Phase 5B steps) |
| `package.json` | 24 | Added `"test:phase5b"` script |
| `README.md` | 97 | Updated with actual Commit 169 Phase 5B & Phase 5A metrics |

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
| Phase 5A regression gate | `run_phase5a_gate.ts` | **`71/71 PASS`** (`337.1 s`, P4 peak Bun `1.32x`, Node `1.34x`) | `71/71` | PASS |
| `diff_phase5b.ts` (Bun) | `bun run compiler/tests/diff_phase5b.ts` | **`681/681 PASS`** (`18,892 ms`, §1–§8 incl. 50-prog 3-way fuzz, `-Werror` + ASan/UBSan) | 100% pass | PASS |
| `diff_phase5b.ts` (Node) | `node compiler/tests/diff_phase5b.ts` | **`681/681 PASS`** (`16,482 ms`, §1–§8 incl. 50-prog 3-way fuzz, `-Werror` + ASan/UBSan) | 100% pass | PASS |
| `bench_phase5b.ts` | `bun run compiler/tests/bench_phase5b.ts` | **`PASS`** (`2,368 ms`; standalone run recorded in §3) | measured | PASS |
| Adversarial re-audit | `tautc-rev169` (`#2640`) | **`APPROVE`** (**`0` blocking findings**, `5/5` `Q` + `11/11` cross-module smuggling probes) | 0 blockers | PASS |
| Master Phase 5B gate | `bun run test:phase5b` | **`PASS (5/5 top-level steps | 375.8 s)`** | 100% pass | PASS |

---

## 3. Native C99 Benchmarks (`bench_phase5b.ts`, `cc -std=c99 -O2`, in-process `clock_gettime`)

Public boundary C99 ABI calls (`tautc build --c --verified --opt --ci`, retaining all boundary domain/opaque/struct invariant and `requires` checks) vs. inlined single-TU hand-written C99 loops and Phase 5A JS facades (`bench_phase4.ts`):

| Workload | Native Taut C99 | Hand-Written C99 (inlined) | Bun JSC Facade (`bench_phase4`) | Node V8 Facade (`bench_phase4`) | Speedup vs JS Facades |
|---|---:|---:|---:|---:|---:|
| `ledger.transfer` | **`18.07 ns/op`** (`9.65` rev) | `5.03 ns/op` | `~313.5 ns/op` | `~251.5 ns/op` | **`~13.9–17.3x` faster** |
| `inventory.reserve` | **`10.57 ns/op`** (`4.66` rev) | `0.40 ns/op` | `~35.5 ns/op` | `~77.0 ns/op` | **`~3.4–7.3x` faster** |
| `invoice.50 items` | **`69.46 ns/op`** (`61.39` rev) | `17.04 ns/op` | `~1,839.6 ns/op` | `~3,034.3 ns/op` | **`~26.5–43.7x` faster** |

*(Note: `handC` executes as an inlined single-TU loop with no public boundary ABI call; enabling `-flto` across caller + `taut_module.c` or comparing internal bare-`Proved` entrypoints narrows the native-to-handC gap further.)*

---

## 4. Security, Soundness & Commit 169 Remediation Summary (§6–§8)

All Phase 5B findings through Commit 169 were fixed and regression-tested under `cc -std=c99 -Wall -Wextra -Werror -O1 -g -fsanitize=address,undefined -DTAUT_RC_STATS`:
- **No `in_spec` smuggling into erased `taut_raw_*`:** `has_spec_fn_call` scans each `CoreFn`'s contiguous `[prev_body_end ..= last_req_id]` `req_clauses` slice (`lower.blood:968–970` post-order lowering) and disables bare-`Proved` erasure (`no_erase = true`) whenever any `requires` clause references a user function — closing direct calls (`Q.r`, `Q.r_eq0`), compound smuggling (`Box`, `(n, 0)`, `[n]`, `Wrap.W(n)`), fn-ref callbacks (`Array.fold`/`Array.map`), cross-module callees, and transitive callees, with zero UB even at `2^62` / `-2^62` / `INT64_MIN`. All 3 L3 cores (`ledger`, `inventory`, `invoice`) and `BasicC.add_pos` remain bare-`Proved` erased.
- **Lossless `2^53` + unused named pattern binder `-Werror`:** `QSmug.r_id(INT53_MAX)` returns `1` (matching `taut_interp` & `--js`); `(void)bv;` in `emit_pat_binds` `CorePat.Var` keeps `match a { n => 1 }` `-Werror`-clean.
- **Trap-kind parity note:** On `Q.r` at `[2^32, 2^30]`, `taut_c` traps cleanly with `IntOverflow` (fail-closed, zero UB, non-zero exit), whereas `taut_interp` / `--js` wrap `IntOverflow` inside `requires` as `PreconditionViolation`.
- **Gate verification:** `681/681` Bun & Node `diff_phase5b.ts` (incl. `50/50` 3-way fuzz vs `taut_interp` & `--js`), `191/191` normal/ASan/UBSan, `allocs == frees` on every RC path, and fail-closed `UnsupportedTargetFeature` on all unsupported/recursive features.

---

## 5. Non-Blocking Follow-Ups (Future Hardening / Optional Phase 5C)

- Wildcard lambda param `fn(_) => ...` inside `Array.map` emits 1 `-Wunused-variable` warning (`_el_6`); zero soundness impact.
- `c_emit.blood:1745–1760`: `req_clauses` are emitted on `pub`/`export` `taut_m_*` wrappers; internal `taut_raw_*` calls skip `requires` checks even without `--verified` (pre-existing since Commit 164).
- `Array.set` is not lowered yet (cleanly fails closed with `UnsupportedTargetFeature`).
- Optional `--wasm` backend (`clang --target=wasm32` / `emcc` compiling freestanding `taut_rt.h` + `taut_module.c`) deferred to Phase 5C.
