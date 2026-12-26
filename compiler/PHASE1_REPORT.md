# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 41/41 exit-gate steps green (`124.3 s` total) — Ready for Final 3-Model Freeze Confirmation (Commit 84)**
> **Release Baseline:** Commit 84 (Opus `V1`–`V6`, Astra `C83-2`–`C83-12`, Neon `C83-1`–`C83-6`, **48-family** `fuzz_codegen`, `fuzz_typecheck` `12,000` mut × 2 runtimes added to master gate `39 -> 41`, `@reviewer` `#1234` Monster Audit **`0` discrepancies**: Matrix A **`778/778`**, Matrix B **`345/345`**, Matrix C **`50/50`**, `84k` `fuzz_typecheck` mutants `0` unsound/`0` crash/`0` real falserej, `COMPILER_CACHE_VERSION = "tautc-phase1-c84"`) on top of Commit 83 (`4174196`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`793 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`2,520 ms`, `executed=6, cached=53`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`5,583 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`4,144 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`4.53 MiB`** (`4,746,226 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Cold build (gate run) | `/usr/bin/time -l` (release + thin LTO, `c84`) | **`921.9 MiB`** (`966,656,000 B`), **`3,149 ms`** | measured | PASS |
| Incremental build (prior `c79` obs.) | `/usr/bin/time -l` (release + thin LTO, `c79`) | **`264.3 MiB`** (`277,168,128 B`), **`372 ms`** (prior `c83` cold `956.0 MiB`, `c82` cold `1,065.6 MiB`, `c81` cold `1,268.3 MiB`, `c80` cold `973.1 MiB`, `c72` cold `~1,010 MiB`, `c61` `858.4 MiB` / `3,311 ms`) | measured | PASS |

---

## 2. All 17 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`319 ms`) | PASS `5,245/5,245` (`81 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`509 ms`) | PASS (`532 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`60 ms`) | PASS `26/26` (`103 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`92 ms`) | PASS `42/42` (`156 ms`) | Decls, domains, opaque/struct invariants (`if`/`match`/`block`/`pipe` `invariants_desc` fallback), errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `558/558` (`760 ms`) | PASS `558/558` (`819 ms`) | Full expr/pattern/region/effect checker incl. Neon `C83-1`–`C83-6`, Opus `V1`–`V6` (`ArrayBuilder` `infer_var_builder_reg` + `builder_strong_elem_regs` + recursive `check_distinct_builder_regions`, `Array.map`/`Array.fold`/`Array.slice` `hint_only` alignment, `RecordVariant` `field_ho_ar`, `B.Ci(n)` reject, `z == Z`, cross-mod `let z: B.Ca = Mk(n)`), Astra `C83-2`/`C83-3`/`C83-8`–`C83-12` (ambiguous bare `catch`, non-unit ctor value reject, 3+-seg dotted paths, `if`/`match`/tuple opaque strictness, `[n] \|> Array.get()` `ArityMismatch`, `Decimal.mul_int` `DomainMismatch`, expected-typed record spread overrides), `@reviewer` Bugs C/E/F + `424242`/`987654`, plus all Commit 60–83 suites |
| 6 | `diff_corpus.ts` | PASS (`1,855 ms`) | PASS (`1,913 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`846 ms`) | PASS `558/565` + `7` allow (`906 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`88 ms`) | PASS `59/59` (`129 ms`) | `Secret(a)`, `StaticText` (7 sink bypass probes), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `349/349` (`678 ms`) | PASS `349/349` (`740 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` (incl. `nativeOnly` L1 checks + `1` stack check): Neon `C83-3` (full `mod_path` + `eff_ty` owner resolution + `bind_pat` full module prefix), `C83-4` (`ArrayBuilder.push` deferred-value coercion for `b3a-dir`/`b3a-pipe`/`b3a-tup` & Bug B `rec_sp_ab`), `C83-5` (bare 1-arg piped builtins), `C83-2`/`C83-6`, Opus `V2`–`V5` (`Array.fold` `init:` + `Array.slice` `arr:`), Astra `C83-4`–`C83-6`, plus all Commit 60–83 suites |
| 10 | `diff_js_core.ts` | PASS `52/52` (`400 ms`) | PASS `52/52` (`480 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `20/20` (`555 ms`) | PASS `20/20` (`635 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, `NestBox` & `NestPh` non-regular round-trips, `c63-1-if-match-inv-facade`, `c64-3-transitive-3mod-facade` (`ModC -> ModB -> ModA`), R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `1,159/1,159` (`11,288 ms`) | PASS `1,159/1,159` (`11,384 ms`) | Gate #2/#3 + Commit 60–84 regressions: Section BT (`C83-2`/`C83-4` `b3a-{dir,pipe,tup}`/`C83-5` bare piped builtins/`C83-6`), Section BU (`Opus V2`–`V5`, `Astra C83-4`–`C83-8`), `Opus V4` (`emit_block_as_body` + `cur_ctor_ty_hint`), Bug A (`Box(RC)` SSOT `ho_fb`), Bug D (`infer_try_body_err_ty` `catch` owner), `c738/b5-dotted-leaf-matrix` aligned to `Lib.T.Mk(n)`, plus all Commit 60–83 suites |
| 13 | `fuzz_typecheck.ts --mutants 12000 --seed 4174196` | PASS `24,500` mut (`0` uns/`0` fr/`0` cr, `16,948 ms`) | PASS `24,500` mut (`0` uns/`0` fr/`0` cr, `16,658 ms`) | Token-level differential typechecker fuzzer (new Commit 84 master-gate step `39 -> 41`; plus `#1234` **`84,000` mutants** across 7 unseen seeds, `0` unsound/`0` crashes/`0` real falserej) |
| 14 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`2,715 ms`) | PASS `500/500`, `0` skip, `0` disc (`2,717 ms`) | **48-family** 3-way generator with `--runtime-check-specs` (added `case 47` `ssot-depth2-builtins-c84`; `#1234` `8/8` unseen seeds PASS, `0` disc) |
| 15 | `fuzz_codegen.ts --seed 42 --programs 500 --no-specs` | PASS `450/450`, `0` disc (`2,412 ms`) | PASS `450/450`, `0` disc (`2,354 ms`) | Default-mode (without `--runtime-check-specs`) **48-family** 3-way generator (`#1234` `906/906`, `902/902`, `0` disc) |
| 16 | `diff_cache.ts` | PASS `26/26` (`464 ms`, warm `1 ms` / `2.79 ms` wall, body `2 ms` / `4.33 ms` wall) | PASS `26/26` (`548 ms`, warm `1 ms` / `2.98 ms` wall, body `2 ms` / `4.46 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c84"`**), `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached + `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 17 | `diff_audit_cli.ts` | PASS `15/15` (`97 ms`) | PASS `15/15` (`143 ms`) | `spec`, `check --fix` (lexer-backed comment detection & `fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Shared-DAG & Incremental Build Latency Gates:**
> - **Depth-28 shared tuple DAG** (`dag65-direct-28.tt` unnarrowed `Q~` & narrowed `Q` variants):
>   - Typecheck: **`~2.5–2.8 ms`** (memoized `ty_has_unnarrowed_dom`, down from `1,228 ms`)
>   - JS build: **`~3.4 ms` (unnarrowed `Q~`) / `~14.7 ms` (narrowed `Q`)** (keyed `narrow_helper_ids` by `(mode, TypeId.raw)` + memoized `ty_contains_domain_rec`/`ty_needs_cbv_narrow_rec`/`ty_needs_raw_domain_check`, down from `27,425 ms` / `> 4,000 ms`)
>   - Native eval: **`~2.1 ms` (unnarrowed `Q~`) / `~2.8 ms` (narrowed `Q`)** (memoized `coerce_val_to_ty_memo` incl. `TypeKind.Domain`, down from `19,931 ms` / `> 4,000 ms`)
> - **10-module diamond DAG** (`diff_cache.ts`, Phase 1 `< 15 ms` warm exit gate):
>   - Warm no-op rebuild: **`1 ms` compiler / `2.79 ms` wall (Bun) · `1 ms` / `2.98 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`2 ms` compiler / `4.33 ms` wall (Bun) · `2 ms` / `4.46 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling observations** (distinct topologies; the `< 15 ms` warm target applies to the 10-module gate above):
>   - **150 independent modules** (no imports, Astra fixture): **`~17 ms` warm / `~19 ms` single-module edit** (Commit 59 `#540` compiler-reported fixture: `140 ms` cold / `8 ms` warm / `9 ms` body edit; both well under the `50 ms` edit budget).
>   - **150-module linear import chain** (Neon/Opus topology): **`~18–23 ms` warm / `~20–30 ms` single-module edit** (matching Opus's `25–30 ms` measurement; well under the `50 ms` single-module edit budget; per-file `stat` + BLAKE3 content hashing dominates warm wall time across 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `314.2 ns / 266.4 ns` | **`1.18x`** (`1.180`) | `284.1 ns / 211.1 ns` | **`1.35x`** (`1.346`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `46.3 ns / 24.9 ns` | **`1.86x`** (`1.855`) | `85.0 ns / 54.7 ns` | **`1.56x`** (`1.555`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,824.4 ns / 1,497.6 ns` | **`1.22x`** (`1.218`) | `3,053.7 ns / 2,361.8 ns` | **`1.29x`** (`1.293`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `12.1 ns / 6.3 ns` | **`1.92x`** (`1.921`) | `12.9 ns / 8.9 ns` | **`1.45x`** (`1.448`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `3.7 ns / 3.0 ns` | **`1.25x`** (`1.251`) | `5.5 ns / 2.9 ns` | **`1.88x`** (`1.875`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `63.2 ns / 57.0 ns` | **`1.11x`** (`1.108`) | `84.9 ns / 44.8 ns` | **`1.90x`** (`1.896`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.92x` on JSC `ledger-internal` and `1.90x` on V8 `invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`4.53 MiB` / `4,746,226 B <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver (verified on `diff_syntax`, `diff_resolve`, `diff_corpus`).
- [x] L0/L1 typechecker (`diff_typecheck` `558/558`, `diff_typecheck_decls` `42/42`, `diff_l1_trust` `59/59`, `diff_opus_probes` `558/565` + `7` allow, `fuzz_typecheck` **`24,500` mut `0` uns/`0` fr/`0` cr** on Bun & Node in master gate + `#1234` **`84,000` mut** across 7 unseen seeds): `ArrayBuilder` `infer_var_builder_reg` + `builder_strong_elem_regs` + recursive `check_distinct_builder_regions`, exact Phase 0A `hint_only` alignment across `Array.map`/`Array.fold`/`Array.slice`/`RecordVariant`, opaque strictness (`id(v: match/tup)`, `Array.get`), ambiguous bare `catch`, non-unit ctor value reject, 3+-seg dotted paths, `B.Ci(n)` reject, `z == Z`, cross-mod `let z: B.Ca = Mk(n)`, `[n] |> Array.get()` `ArityMismatch`, `Decimal.mul_int` `DomainMismatch`, expected-typed record spread overrides, `Array.push` value, `500 < if ...`, `fail { boom()? }`, and SSOT `ModuleCheckReport.{expr_hint_only,expr_expected_tys}`.
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) tested across `diff_eval.ts` `349/349` (incl. `nativeOnly` L1 checks + `1` stack check) + Neon `C83-3` (full `mod_path` + `eff_ty` owner resolution + `bind_pat` module prefix), `C83-4` (`ArrayBuilder.push` deferred-value coercion for `b3a-{dir,pipe,tup}` & Bug B `rec_sp_ab`), `C83-5` (bare 1-arg piped builtins), `Opus V2`–`V5`, `Astra C83-4`–`C83-6`, and **48-family** 3-way fuzzer `500/500` specs + `450/450` default-mode `--no-specs` (`0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) verified across `diff_js_core` `52/52`, `diff_js_boundary` `20/20`, `diff_gate2_probes` `1,159/1,159`, **48-family** `fuzz_codegen` `500/500` specs + `450/450` default-mode `--no-specs` (`#1234` `8/8` unseen seeds `0` disc), and `bench_js_v1` `12/12 <= 2.00x`: `Opus V4` (`emit_block_as_body` + `cur_ctor_ty_hint`), `Opus V5`, `Astra C83-4`–`C83-6`, `Neon C83-4`/`C83-5`, Bug A (`Box(RC)` SSOT `ho_fb`), Bug D (`infer_try_body_err_ty` `catch` owner), and exact VLQ v3 sourcemaps with `"x_tautc":true`.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, verified across `diff_cache` `26/26`): `TMI1` + CRC32C + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c84"`**, `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached & `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, truncated `_runtime.mjs` repair, `< 15 ms` 10-module DAG warm no-op (`1 ms` / `2.79–2.98 ms` wall) and `< 50 ms` body-only rebuild (`2 ms` / `4.33–4.46 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff, lexer-backed comment-preserving private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test` (verified across `diff_audit_cli` `15/15`).
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [ ] External Final 3-Model Freeze Confirmation (Neon XHigh + Opus 5.6 High + Astra 6.3 XHigh) on Commit 84 (all Commit 83 findings — Opus `V1`–`V6`, Astra `C83-2`–`C83-12`, Neon `C83-1`–`C83-6`, `@reviewer` `#1234` Monster Audit — closed & locked in **`41/41` master gate**, Matrix A **`778/778`**, Matrix B **`345/345`**, Matrix C **`50/50`**, `84k` `fuzz_typecheck` mutants, 48-family `fuzz_codegen` `8/8` unseen seeds, `diff_typecheck.ts` `558/558`, `diff_eval.ts` `349/349`, `diff_gate2_probes.ts` `1,159/1,159`; awaiting Commit 84 review verdicts).

---

## 5. Commit 84 Closure Summary (Opus `V1`–`V6`, Astra `C83-2`–`C83-12`, Neon `C83-1`–`C83-6`, Reviewer `#1234` Monster Audit)

- **Monster Audit Verification (`#1234`):** **0 real discrepancies** across all 4 suites: Matrix A (`838` ctx×shape jobs: **`778/778` matched**, `60` both-err), Matrix B (`345` opaque cases: **`175` ran matched, `170` both-err**), Matrix C (`50` `ArrayBuilder`/ctor/catch torture cases: **`50/50`**), **48-family** `fuzz_codegen` (`8/8` unseen seeds `0` disc), and `fuzz_typecheck` (**`84,000` mutants** across 7 seeds, `0` unsound, `0` crashes, `0` real falserej).
- **Neon `C83-1`–`C83-6`:** `C83-1` recursive `find_unique_builder_param_idx` + `sync_nominal_builder_reg` (`seen_defs` cycle guard, all 9 wrapper forms reject); `C83-2` `Array.map` callback `hint_only` scoping (`R28` traps `DomainBoundViolation`); `C83-3` full `mod_path` + `eff_ty` owner resolution (`taut_interp`), 3-seg `ModA.Box.Mk` (`taut_typecheck`), full `bind_pat` module prefix (`ModA.E` vs `ModB.E`); `C83-4` `ArrayBuilder.push` deferred-value coercion (`b3a-{dir,pipe}` `DomainBoundViolation`, `b3a-tup` `DivByZero`); `C83-5` deleted phantom `Array.is_empty`, added bare 1-arg piped builtins, enforced `Core.*` imports & positional-arg label rules; `C83-6` `ErrorSet` nullary `fail Boom` & `Array.get` missing-field opaque diagnostic.
- **Opus `V1`–`V6` & Astra `C83-2`–`C83-12`:** `V1`/`C83-3` `infer_var_builder_reg` + `builder_strong_elem_regs` + recursive `check_distinct_builder_regions` (annotated `let` alias, returned closure, 2-param `H2`, joined builders in `if`/`match`/`array`); `V2`/`V3`/`V5`/`C83-8` exact Phase 0A `hint_only` alignment for `Array.map`, `RecordVariant`, `Array.fold` `init:`, `Array.slice`, 1-elem `Array`, non-spread `RecordLit`; `V4` `emit_block_as_body` + `cur_ctor_ty_hint` (`if { B.Mk(n) } else { Z }`); `C83-4`/`C83-5`/`C83-6` `Array.get` `expr_recorded_expected` fallback & `!expr_is_hint_only` guard, `StructLit` SSOT `expr_is_hint_only`; `C83-2`/`C83-9`–`C83-12`/`V6` ambiguous bare `catch`, opaque strictness (`id(v: match/tup)`, `Array.get`), `[n] |> Array.get()` `ArityMismatch`, non-unit ctor value reject, 3+-seg dotted paths, `B.Ci(n)` reject, `z == Z`, cross-mod `let z: B.Ca = Mk(n)`, `Decimal.mul_int` `DomainMismatch`, expected-typed record spread overrides.
- **Reviewer `#1234` Bug Fixes (`9` caught & closed):** Bug A (`Box(RC)` ×20 + fuzz `333444`/`555666`/`777888` via SSOT `ho_fb`), Bug B (`bld_*__rec_sp_ab` `taut_interp`), Bug C (`map_id_a__rec_sp_ab`), Bug D (CRITICAL `TryCatch` `F.Bad` vs `E.Bad` JS miscompilation via `infer_try_body_err_ty`), Bug E (`3` opaque leaks), Bug F (`101010` async call, `202020` `TypeVar + Never`, `5551234` `if` dom cmp), `424242`/`987654` (`Array.push` bare value, `500 < if ...`, `fail { boom()? }`). Also aligned `c738/b5-dotted-leaf-matrix` `Lib.Mk(n)` -> `Lib.T.Mk(n)` (matching Phase 0A) and added `case 47` (`ssot-depth2-builtins-c84`).
- **Master gate expanded (`39 -> 41` steps) & cache bump:** Added `fuzz_typecheck.ts --mutants 12000 --seed 4174196` on Bun & Node to `run_phase1_gate.ts`; bumped `COMPILER_CACHE_VERSION` `"tautc-phase1-c83"` -> `"tautc-phase1-c84"`.

---

## 6. Blood `0.0.22` Issues & Workarounds Summary (`BLOOD_ISSUES.md`)

All findings are logged locally in [`BLOOD_ISSUES.md`](../BLOOD_ISSUES.md) (none filed externally without review):

| ID | Kind | Summary | Workaround in `tautc` |
|---|---|---|---|
| `BI-001` | `stdlib` / `workaround` | `std.SecureMap.new()` requires `std.sys.Random`, infecting pure passes | Backed `Interner` with deterministic `std.Map<str, u32>` |
| `BI-002` | `stdlib` | `std.hash` lacks SHA-256 (needed for `taut.contracts.lock` parity) | Pure-Blood FIPS 180-4 SHA-256 in `taut_base/src/hash.blood` (BLAKE3 used for `.tmi` cache) |
| `BI-003` | `bug` / `workaround` | `if s.starts_with("./") { s[2u64..s.len()] } else { s.clone() }` misattributes `unsupported ownership` to `s.clone()` | Skipped leading `./` / `.\` directly in byte loop |
| `BI-004` | `bug` / `workaround` | `[lower] unsupported construct: write_shape` calling `.to_u64()` directly on `view u32` from `Map.get_view` | Materialized primitive via `v.to_owned().to_u64()` |
| `BI-005` | `bug` / `ergonomics` | `blood profile --static` undercounts aarch64 multi-page stack probes (`emit_expr_js` `4192 B` vs `7328 B`, `Interp.eval_expr` `0 B` vs `8528 B`) | Outlined cold `match` arms into `@inline(never)` helpers (`anomalyco/blood#4200`) and added `MAX_EVAL_DEPTH` clean `StackOverflow` guard |
| `BI-006` | `bug` / `ergonomics` | `blood profile --release <target> --fn ... --asm -- --version` rejects flags after `--` | Verified release binary behavior directly outside `blood profile` and avoided `--`-prefixed flags after `--` |

---

## 7. Known Intentional Phase-1 Allowlists

- **`diff_opus_probes.ts` (`7/565` allowlisted):**
  - Phase 1 `cap` extensions: `e:realm-omitted-cap`, `d:cap-private-xmod`
  - Verified frozen Phase 0A oracle soundness bugs (native `tautc` is intentionally stricter): `r:reg-pipe-into-outer-closure`, `y:push-self-let`, `y:push-self-method-inner`, `y:pushval-tuple-escape`, `y:put-pipe`
- **`diff_corpus.ts`:** Phase 1 `foreign npm` / `remote fn` tests (`parser.test.ts:570`, `typecheck.test.ts:1484`, `typecheck.test.ts:2148`).
- **`diff_eval.ts` (`tco/non-tail-sum-500-no-sigsegv`):** Skips the frozen Phase 0A Node v26 JS oracle (which throws JS `RangeError`) and asserts native `tautc` returns a clean `StackOverflow`/`RecursionLimit` trap or `ok=125250` with zero `SIGSEGV`.
- **`ArrayBuilder(a)` helper calls (`diff_gate2_probes.ts` Section BN `c1140/t1-*`, `c1124/c805-builder-gen-div0-*`):** Phase 1 `tautc` supports passing `ArrayBuilder(a)` to helper functions (with full `builder_elem_tys` soundness enforcement across direct, piped, generic, non-generic, and reverse-order calls plus `D`-builder runtime narrowing in both `taut_interp` & `taut_js`), whereas frozen Phase 0A rejects helper calls taking `ArrayBuilder(...)`.
