# Taut Phase 5B Exit-Gate Report (Native C99 + Perceus RC Backend)

> **Status:** **PASS — Full Phase 5B Exit Gate green (`71/71` Phase 5A regression steps + `4/4` Phase 5B steps = `5/5` top-level gate steps, `390.2 s` total) — Commit 164**
> **Baseline:** `phase5a-freeze` (`46dc63f`, Commit 163, unanimous 3/3 external APPROVE)
> **Toolchain:** `blood 0.0.25 (store vintage #e480e909)` · `Apple clang 21.0.0` (`-std=c99`) · `Z3 version 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase5b` (`package.json` → `compiler/tests/run_phase5b_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`), `compiler/PHASE3A_REPORT.md` (`phase3a-freeze` `e2c06ac`), `compiler/PHASE3B_REPORT.md` (`phase3b-freeze` `5441241`), `compiler/PHASE4_REPORT.md` (`phase4-freeze` `7aabe66`), and `compiler/PHASE5A_REPORT.md` (`phase5a-freeze` `46dc63f`) untouched. `compiler/pkg/taut_js/` untouched.

---

## 1. Architecture & Deliverables Overview

Phase 5B delivers Spec §8's **Native C99 + Perceus RC backend** (`tautc build --c` reusable C99 library mode and `tautc build --native` standalone binary mode), reusing `taut_interp`'s target-neutral `CoreModule` (`DecisionTreePool`) and `taut_verify`'s target-neutral `ProvedErasureSet` (`ProofCertificate`) while keeping the entire `tautc` `--release --opt 3 --lto thin` binary **`4,013 B` under the `8.00 MiB` (`8,388,608 B`) libc-only cap**:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `compiler/pkg/taut_interp/src/core_ir.blood` | 262 | Added target-neutral metadata (`is_pub`, `is_proof`, `is_remote`, `fails_names`/`fails_defs`, `uses_names`, `param_positional`, `has_requires`/`has_ensures`/`has_assume`, module `has_view_decl`/`has_machine_decl`/`has_foreign_decl`/`has_remote_decl`) |
| `compiler/pkg/taut_interp/src/lower.blood` | 1,043 | Populates new `CoreFn` / `CoreModule` metadata from `TypeEnv` + AST |
| `compiler/pkg/taut_c/package.blood` | 13 | New workspace package `taut_c` (`deps`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_verify`) |
| `compiler/pkg/taut_c/src/lib.blood` | 256 | `emit_project_c` / `emit_project_c_with_types`, `COptConfig`, fail-closed `check_target_supported` (rejects `view`, `foreign fn`, `foreign component`, `remote fn`, `machine`, and **any** non-empty `uses` capability with `UnsupportedTargetFeature`) |
| `compiler/pkg/taut_c/src/c_runtime.blood` | 454 | Compact freestanding C99 `taut_rt.h` (`29,536 B`): checked i53/i32/w32/f64/`__int128` `Decimal53` (`HalfEven`/`Floor`/`Ceil`/`Trunc`), Perceus RC `TautStr*`/`TautArr*` (`rc == 1` in-place reuse + COW copy + `TAUT_RC_STATS`), strict UTF-8 validation (`taut_utf8_decode` rejecting invalid continuation bytes, overlongs, surrogates, `> 0x10FFFF`), hardened overflow-/EOF-safe `taut_jp_*` JSON CLI decoders, cold `taut_trap` JSON defect reporting |
| `compiler/pkg/taut_c/src/c_types.blood` | 774 | C99 ABI type lowering (all-scalar structs/tuples/ADTs unboxed on the stack with zero RC overhead), deterministic mangling, per-type `inc`/`dec`/`eq`/`print` helpers (`-Wall -Wextra -Werror` clean) |
| `compiler/pkg/taut_c/src/c_emit.blood` | 1,692 | `CoreExpr` + `DecisionTreePool` C99 emitter: `for(;;)` self-TCO (`check_dom = !fc.is_bare_proved`), inline `Array.fold`/`map`/`filter`/`count_by`/`all`/`any` (incl. non-lambda fn-ref callbacks), cross-module qualified calls, real AST opaque & struct invariants (`emit_ast_inv_expr` with exact `Decimal` scales & operand types, fail-closed on unsupported nodes), recursive boundary checks across `Tuple`/`Record`/`Adt`/`Struct`/`Array` (NEVER erased under `--verified --opt`), bare-`Proved` internal check erasure (`/* taut-c-erased: <Mod.fn> */`), deterministic Perceus RC cleanup on early `?` fail paths, zero silent `"0"` fallbacks (`try/catch` fails closed), hardened `taut_jp_*` CLI dispatch w/ required/dup/unknown struct field bitmask |
| `compiler/pkg/taut_c/src/c_tests.blood` | 74 | Unit tests for `taut_rt.h`, `for(;;)` TCO + `ProvedErasureSet` erasure + boundary checks, and fail-closed `UnsupportedTargetFeature` |
| `compiler/pkg/taut_driver/package.blood` | 19 | Adds `Dep { name: "taut_c" }` |
| `compiler/pkg/taut_driver/src/c_cli.blood` | 253 | `run_c_build` wiring `verify_with_fp7_cache`, `ProvedErasureSet`, `check_files_reuse_asts`, `emit_project_c_with_types`, `taut_rt.h`/`taut_module.h`/`taut_module.c` emission, and argv-only `cc -std=c99 -O2` (or `-O1`) compilation (0 shell injection) |
| `compiler/pkg/taut_driver/src/main.blood` | 1,779 | Adds `--c` and `--native` flags to `tautc build` (mutually exclusive with `--js`) |
| `compiler/pkg/taut_cache/src/fingerprints.blood` | 950 | `COMPILER_CACHE_VERSION = "tautc-phase5b-c164"` (`TMI_VERSION` remains `4`) |
| `compiler/pkg/taut_cache/src/cache_tests.blood` | 686 | Updated cache version assertion (`"tautc-phase5b-c164"`) |
| `compiler/tests/diff_phase5b.ts` | 475 | Dual-runtime differential & security suite §1–§6 (`128/128` Bun, `128/128` Node) |
| `compiler/tests/bench_phase5b.ts` | 260 | In-process `clock_gettime(CLOCK_MONOTONIC)` C99 benchmark harness (Native Taut vs hand-written C99) |
| `compiler/tests/run_phase5b_gate.ts` | 122 | Master Phase 5B exit-gate runner (`bun run test:phase5b`: 71 Phase 5A steps + 4 Phase 5B steps) |
| `package.json` | 24 | Added `"test:phase5b"` script |
| `README.md` | 96 | Updated with Phase 5B `--c` / `--native` capabilities and measured metrics |

---

## 2. Compiler Health, Sanitizers, Release Binary & Differential Gate

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` | 0 errors | PASS |
| Unit tests | `blood test` | **`188/188 passed`** (`0` fail/skip/refused; incl. `3/3` `taut_c.*`) | 100% pass | PASS |
| ASan | `blood test --asan` | **`188/188 passed`** (`0` leaks/ASan issues) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`188/188 passed`** (`0` UB) | 0 UB | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`8,384,595 B`** (`8.00 MiB`, **`4,013 B` headroom**) | `<= 8 MiB` (`8,388,608 B`) | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` (`libcOnly = true`) | libc-only | PASS |
| Phase 5A regression gate | `run_phase5a_gate.ts` | **`71/71 PASS`** (`375.3 s`, P4 peak Bun `1.33x`, Node `1.36x`) | `71/71` | PASS |
| `diff_phase5b.ts` (Bun) | `bun run compiler/tests/diff_phase5b.ts` | **`128/128 PASS`** (`6,828 ms`, §1–§6, `-Werror` + ASan/UBSan) | 100% pass | PASS |
| `diff_phase5b.ts` (Node) | `node compiler/tests/diff_phase5b.ts` | **`128/128 PASS`** (`4,872 ms`, §1–§6, `-Werror` + ASan/UBSan) | 100% pass | PASS |
| `bench_phase5b.ts` | `bun run compiler/tests/bench_phase5b.ts` | **`PASS`** (`1,985 ms`) | measured | PASS |
| Reviewer adversarial re-audit | `tautc-rev164b/c/d` (`#2581`) | **`55/55 PASS`** (26 JSON attack vectors, `f64`/`i32`/`unit`, real AST opaque invariants, fn-ref callbacks, fail-closed `try`/`uses`, early-`?` RC cleanup, COW aliasing, TCO domain check) | 0 defects | PASS |
| Master Phase 5B gate | `bun run test:phase5b` | **`PASS (5/5 top-level steps | 390.2 s)`** | 100% pass | PASS |

---

## 3. Native C99 Benchmarks (`bench_phase5b.ts`, `cc -std=c99 -O2`, in-process `clock_gettime`)

Public boundary C99 ABI calls (`tautc build --c --verified --opt --ci`, retaining all boundary domain/opaque/struct invariant and `requires` checks) vs. inlined single-TU hand-written C99 loops and Phase 5A JS facades (`bench_phase4.ts`):

| Workload | Native Taut C99 | Hand-Written C99 (inlined) | Bun JSC Facade (`bench_phase4`) | Node V8 Facade (`bench_phase4`) | Speedup vs JS Facades |
|---|---:|---:|---:|---:|---:|
| `ledger.transfer` | **`12.05 ns/op`** (`9.71` rev) | `3.27 ns/op` | `~313.5 ns/op` | `~251.5 ns/op` | **`~21–26x` faster** |
| `inventory.reserve` | **`7.95 ns/op`** (`4.75` rev) | `0.51 ns/op` | `~35.5 ns/op` | `~77.0 ns/op` | **`~4.5–9.7x` faster** |
| `invoice.50 items` | **`81.41 ns/op`** (`57.57` rev) | `9.84 ns/op` | `~1,839.6 ns/op` | `~3,034.3 ns/op` | **`~22.6–37.3x` faster** |

*(Note: `handC` executes as an inlined single-TU loop with no public boundary ABI call; enabling `-flto` across caller + `taut_module.c` or comparing internal bare-`Proved` entrypoints narrows the native-to-handC gap further.)*

---

## 4. Security & Soundness Verification Summary (§6 & `#2581`)

All 10 findings from the first Phase 5B audit (`#2575`) were fixed prior to Commit 164 and regression-tested under `cc -std=c99 -Wall -Wextra -Werror -O1 -g -fsanitize=address,undefined -DTAUT_RC_STATS`:
- **No CWE-125 OOB read on truncated JSON strings:** `["abc\` traps `DecodeError` (zero env leakage).
- **No UBSan signed overflow / silent truncation:** `[99999999999999999999999]` traps `DecodeError`; `[42] garbage` traps `DecodeError`; `"1.2345"` for `Decimal53(2)` traps `DecodeError`; missing/duplicate/unknown struct fields trap `DecodeError`; lone UTF-16 surrogates (`\uD800`) and invalid UTF-8 sequences trap `DecodeError`.
- **Real AST opaque & struct invariants:** `Pos = Int invariant self > 0`, `Code5 = Text invariant Text.scalar_count(self) >= 5`, `EmptyOnly = Text invariant Text.is_empty(self)`, and `StockRow` `self.available + self.reserved <= Units.max` all trap at the public boundary even under `--verified --opt`.
- **Recursive boundary checks:** `(Pos, Pos)` and `Option(StockRow)` / ADT payloads enforce nested domain/opaque/struct invariants.
- **Non-lambda callbacks & zero silent fallbacks:** `Array.map(xs, dbl)` compiles cleanly (`[2,4,6]`); `try/catch` and any non-empty `uses { Cap }` fail closed with `UnsupportedTargetFeature`.
- **Perceus RC soundness:** `allocs == frees` verified across all ok, error, early-`?`, and COW aliasing paths; `invoice.compute_totals` verified `reuses=2`.

---

## 5. Non-Blocking Follow-Ups (Phase 5B.2 / Optional Phase 5C)

- `emit_cli_runner` (`c_emit.blood:1597`): `Unit`-returning `pub export fn` emits `uint8_t _r=...;` without `(void)_r;`, failing `-Werror` (`-Wunused-variable`).
- `ensure_jp` `Struct` (`c_emit.blood:1676`): `seen` `uint64_t` bitmask assumes `< 64` fields (switch to `bool seen[N]` or fail closed at `>= 64` fields).
- `Array.set` is not lowered yet (cleanly fails closed with `UnsupportedTargetFeature`).
- Optional `--wasm` backend (`clang --target=wasm32` / `emcc` compiling freestanding `taut_rt.h` + `taut_module.c`) deferred to Phase 5C.
