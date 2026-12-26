# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 43/43 exit-gate steps green (`125.4 s` total) — Ready for Final 3-Model Freeze Confirmation (Commit 86)**
> **Release Baseline:** Commit 86 (Neon `C1`–`C6`, Astra P0 #1–#4 & §3 P1, Opus `R1`–`R5` & small gaps, **`diff_matrix.ts` `1,352/1,352`** across 5 matrices, `@reviewer` `#1298` `rev86_audit` **`114/114`** / `60k` unseen `fuzz_typecheck` **`0/0/0`** / `9,496` unseen `fuzz_codegen` **`0` disc**, `COMPILER_CACHE_VERSION = "tautc-phase1-c86"`) on top of Commit 85 (`6027ff5`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`325 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`1,234 ms`, `executed=3, cached=56`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`5,575 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`3,967 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`4.59 MiB`** (`4,812,290 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Cold build (gate run) | `/usr/bin/time -l` (release + thin LTO, `c86`) | **`860.8 MiB`** (`902,643,712 B`), **`1,898 ms`** | measured | PASS |
| Incremental build (prior `c79` obs.) | `/usr/bin/time -l` (release + thin LTO, `c79`) | **`264.3 MiB`** (`277,168,128 B`), **`372 ms`** (prior `c85` cold `984.5 MiB`, `c84` cold `921.9 MiB`, `c83` cold `956.0 MiB`, `c82` cold `1,065.6 MiB`, `c81` cold `1,268.3 MiB`, `c80` cold `973.1 MiB`, `c72` cold `~1,010 MiB`, `c61` `858.4 MiB` / `3,311 ms`) | measured | PASS |

---

## 2. All 18 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`306 ms`) | PASS `5,245/5,245` (`86 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`507 ms`) | PASS (`550 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`60 ms`) | PASS `26/26` (`104 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`90 ms`) | PASS `42/42` (`159 ms`) | Decls, domains, opaque/struct invariants (`if`/`match`/`block`/`pipe` `invariants_desc` fallback), errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `593/593` (`837 ms`) | PASS `593/593` (`895 ms`) | Full expr/pattern/region/effect checker incl. Neon `C2` (removed unannotated 1-seg `imps_r` fallback), `C3` (3-seg/1-seg cross-mod generic record variant `st_hint_only`), `C4` (`ty_contains_array_builder` rejecting `OneB`/`TwoB`/`OWrap`), `C5` (symmetric `fn_slot_compatible_memo` + `Core.Array.*`), `C6` (cross-mod & local+imported `ErrorSet` ambiguities), Astra P0 #1 (`Eq`/`Neq` RHS `unnarrow_hint_ty(lt)` + `hint_only`, incl. `ExprKind.If`), P0 #3 (`set_nominal_regions` on all 5 error ctor paths), P0 #2 (`b.len`/`let put = b.push`/`n \|> b.push()`/`b.push(item: n)`), §3 P1 (piped `Array.map(Array.len)`, `Core.Array` & `Core.Decimal` import checks, `Decimal.mul_int` `Call` arg 1, mixed dom+opaque record fields), Opus `R2` (piped `Array.fold` `init:`), `R3` (`st_subst_xm` in 3-seg record variants), bare imported error tuple ctors, `ord_R` (explicit imported-owner check before local scan), `TypeKind.Record` in `Eq`/`Neq`, plus all Commit 60–85 suites |
| 6 | `diff_corpus.ts` | PASS (`1,879 ms`) | PASS (`1,943 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`847 ms`) | PASS `558/565` + `7` allow (`1,043 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`87 ms`) | PASS `59/59` (`152 ms`) | `Secret(a)`, `StaticText` (7 sink bypass probes), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `387/387` (`769 ms`) | PASS `387/387` (`912 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` (incl. `nativeOnly` L1 checks + `1` stack check): Astra P0 #2 (`b.len` `Int` property, bound `b.push` closure, `n \|> b.push()`), P1 #3 (`Array.contains` direct & first-class), `Opus R4` (`eval_record_arm` resolved `Record` type before spread base), `Opus R1`/`R2`/`R5`/`Small Gap #1`, `Astra P0 #1` (`[q] == [q + q]`), `Neon C5` (`Array.push` fn value), mixed dom+opaque `{ x: p, d: q }`, `cur_gh` propagation through `Binary`/`If`/`Match`, plus all Commit 60–85 suites |
| 10 | `diff_js_core.ts` | PASS `52/52` (`419 ms`) | PASS `52/52` (`484 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `20/20` (`554 ms`) | PASS `20/20` (`630 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, `NestBox` & `NestPh` non-regular round-trips, `c63-1-if-match-inv-facade`, `c64-3-transitive-3mod-facade` (`ModC -> ModB -> ModA`), R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `1,258/1,258` (`12,096 ms`) | PASS `1,258/1,258` (`12,186 ms`) | Gate #2/#3 + Commit 60–86 regressions: Section BW `c1288/*` (`Neon C1`/`Astra P0 #4` `variant_owner_matches_hint`, `Neon C3`/`C5`, `Astra P0 #2` `b.len`/`b.push`, `Astra P1 #2/#3` `_arrContains`, default-mode internal `requires` guard, `Opus R1`–`R5` incl. `o_r5_arr_catch` `elem_tys` in `emit_expr_js_seq_into_ho`, `Small Gap #1` 2-field records, mixed dom+opaque), plus all Commit 60–85 suites |
| 13 | `diff_matrix.ts` | PASS `1,352/1,352` (`0` fail, `615 ms`) | PASS `1,352/1,352` (`0` fail, `720 ms`) | Permanent **5-matrix** parity suite: M1 ctx×shape **`1,052/1,052`**, M2 opaque **`132/132`**, M3 `ArrayBuilder` closure/alias **`56/56`**, M4 `b.len`/`b.push`/`Opus R1`/`R2`/`R4`/`R5`/2-field **`44/44`**, M5 `==`/`!=` equality narrowing & ctor disambiguation **`68/68`** |
| 14 | `fuzz_typecheck.ts --mutants 12000 --seed 4174196` | PASS `24,500` mut (`0` uns/`0` fr/`0` cr, `16,981 ms`) | PASS `24,500` mut (`0` uns/`0` fr/`0` cr, `16,864 ms`) | Token-level differential typechecker fuzzer (`#1298` **`60,000` unseen mutants** across 5 seeds: `0` unsound/`0` falserej/`0` crashes) |
| 15 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`2,746 ms`) | PASS `500/500`, `0` skip, `0` disc (`2,664 ms`) | **48-family** 3-way generator with `--runtime-check-specs` (`#1298` **`9,496` unseen programs**, `10/10` runs `0` disc) |
| 16 | `fuzz_codegen.ts --seed 42 --programs 500 --no-specs` | PASS `450/450`, `0` disc (`2,639 ms`) | PASS `450/450`, `0` disc (`2,498 ms`) | Default-mode (without `--runtime-check-specs`) **48-family** 3-way generator (`#1298` `898`/`894`/`901`/`903`/`900`, `0` disc) |
| 17 | `diff_cache.ts` | PASS `26/26` (`481 ms`, warm `1 ms` / `2.80 ms` wall, body `2 ms` / `4.60 ms` wall) | PASS `26/26` (`551 ms`, warm `1 ms` / `2.85 ms` wall, body `2 ms` / `4.37 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c86"`**), `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached + `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 18 | `diff_audit_cli.ts` | PASS `15/15` (`105 ms`) | PASS `15/15` (`146 ms`) | `spec`, `check --fix` (lexer-backed comment detection & `fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Shared-DAG & Incremental Build Latency Gates:**
> - **Depth-28 shared tuple DAG** (`dag65-direct-28.tt` unnarrowed `Q~` & narrowed `Q` variants):
>   - Typecheck: **`~2.5–2.8 ms`** (memoized `ty_has_unnarrowed_dom`, down from `1,228 ms`)
>   - JS build: **`~3.4 ms` (unnarrowed `Q~`) / `~14.7 ms` (narrowed `Q`)** (keyed `narrow_helper_ids` by `(mode, TypeId.raw)` + memoized `ty_contains_domain_rec`/`ty_needs_cbv_narrow_rec`/`ty_needs_raw_domain_check`, down from `27,425 ms` / `> 4,000 ms`)
>   - Native eval: **`~2.1 ms` (unnarrowed `Q~`) / `~2.8 ms` (narrowed `Q`)** (memoized `coerce_val_to_ty_memo` incl. `TypeKind.Domain`, down from `19,931 ms` / `> 4,000 ms`)
> - **10-module diamond DAG** (`diff_cache.ts`, Phase 1 `< 15 ms` warm exit gate):
>   - Warm no-op rebuild: **`1 ms` compiler / `2.80 ms` wall (Bun) · `1 ms` / `2.85 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`2 ms` compiler / `4.60 ms` wall (Bun) · `2 ms` / `4.37 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling observations** (distinct topologies; the `< 15 ms` warm target applies to the 10-module gate above):
>   - **150 independent modules** (no imports, Astra fixture): **`~17 ms` warm / `~19 ms` single-module edit** (Commit 59 `#540` compiler-reported fixture: `140 ms` cold / `8 ms` warm / `9 ms` body edit; both well under the `50 ms` edit budget).
>   - **150-module linear import chain** (Neon/Opus topology): **`~18–23 ms` warm / `~20–30 ms` single-module edit** (matching Opus's `25–30 ms` measurement; well under the `50 ms` single-module edit budget; per-file `stat` + BLAKE3 content hashing dominates warm wall time across 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `317.7 ns / 266.1 ns` | **`1.19x`** (`1.194`) | `283.5 ns / 212.4 ns` | **`1.33x`** (`1.335`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `46.6 ns / 24.9 ns` | **`1.87x`** (`1.872`) | `85.9 ns / 54.3 ns` | **`1.58x`** (`1.582`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,869.2 ns / 1,509.7 ns` | **`1.24x`** (`1.238`) | `3,047.9 ns / 2,375.3 ns` | **`1.28x`** (`1.283`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `12.2 ns / 6.3 ns` | **`1.93x`** (`1.927`) | `12.9 ns / 8.9 ns` | **`1.45x`** (`1.447`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `3.8 ns / 3.0 ns` | **`1.27x`** (`1.275`) | `5.5 ns / 2.9 ns` | **`1.90x`** (`1.897`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `65.0 ns / 51.5 ns` | **`1.26x`** (`1.263`) | `86.4 ns / 45.1 ns` | **`1.92x`** (`1.918`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.93x` on JSC `ledger-internal` and `1.92x` on V8 `invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`4.59 MiB` / `4,812,290 B <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver (verified on `diff_syntax`, `diff_resolve`, `diff_corpus`).
- [x] L0/L1 typechecker (`diff_typecheck` `593/593`, `diff_typecheck_decls` `42/42`, `diff_l1_trust` `59/59`, `diff_opus_probes` `558/565` + `7` allow, `diff_matrix` M3 **`56/56`**, `fuzz_typecheck` **`24,500` mut `0` uns/`0` fr/`0` cr** on Bun & Node + `#1298` **`60,000`** unseen): Neon `C2`–`C6`, Astra P0 #1 (`Eq`/`Neq` RHS `unnarrow_hint_ty` + `hint_only` incl. `If`), P0 #3 (`set_nominal_regions` on all 5 error ctor paths), P0 #2 (`b.len`/`b.push`), §3 P1 (piped `Array.map(Array.len)`, `Core.Array`/`Core.Decimal` imports, `Decimal.mul_int` `Call` arg 1, mixed dom+opaque record fields), `Opus R2`/`R3`, bare imported error tuple ctors, `ord_R`, `TypeKind.Record` in `Eq`/`Neq`.
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) tested across `diff_eval.ts` `387/387` (incl. `nativeOnly` L1 checks + `1` stack check), `diff_matrix.ts` **`1,352/1,352`** + Astra P0 #2 (`b.len` `Int`, bound `b.push` closure, `n |> b.push()`), P1 #3 (`Array.contains`), `Opus R4` (`eval_record_arm` resolved `Record` type), `cur_gh` propagation through `Binary`/`If`/`Match`, and **48-family** 3-way fuzzer `500/500` specs + `450/450` default-mode `--no-specs` (`0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) verified across `diff_js_core` `52/52`, `diff_js_boundary` `20/20`, `diff_gate2_probes` `1,258/1,258`, `diff_matrix.ts` **`1,352/1,352`**, **48-family** `fuzz_codegen` `500/500` specs + `450/450` default-mode `--no-specs` (`#1298` `10/10` unseen seeds `0` disc), and `bench_js_v1` `12/12 <= 2.00x`: `Neon C1`/`Astra P0 #4` (`variant_owner_matches_hint`), `b.len`/`b.push` (`P0 #2`), `_arrContains` (`P1 #2/#3`), default-mode internal `requires` guard, `Opus R1` (`!expr_is_hint_only`), `Opus R5` (`RecordLit` & `Array`/`Tuple` `any_later_try`), `Small Gap #1` (2+-field non-spread `RecordLit`), and exact VLQ v3 sourcemaps with `"x_tautc":true`.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, verified across `diff_cache` `26/26`): `TMI1` + CRC32C + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c86"`**, `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached & `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, `< 15 ms` 10-module DAG warm no-op (`1 ms` / `2.80–2.85 ms` wall) and `< 50 ms` body-only rebuild (`2 ms` / `4.37–4.60 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff, lexer-backed comment-preserving private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test` (verified across `diff_audit_cli` `15/15`).
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [ ] External Final 3-Model Freeze Confirmation (Neon XHigh + Opus 5.6 High + Astra 6.3 XHigh) on Commit 86 (all Commit 85 findings — Neon `C1`–`C6`, Astra P0 #1–#4 & §3 P1, Opus `R1`–`R5` & small gaps, `@reviewer` `#1298` `rev86_audit` `114/114` — closed & locked in **`43/43` master gate** incl. **5-matrix `diff_matrix.ts` `1,352/1,352`**, `diff_typecheck.ts` `593/593`, `diff_eval.ts` `387/387`, `diff_gate2_probes.ts` `1,258/1,258`, `60k` unseen `fuzz_typecheck`, `9,496` unseen `fuzz_codegen`; awaiting Commit 86 review verdicts).

---

## 5. Commit 86 Closure Summary (Neon `C1`–`C6`, Astra P0 #1–#4 & §3 P1, Opus `R1`–`R5` & Small Gaps, Reviewer `#1298`)

- **Neon `C1`–`C6`:** `C1` (`Astra P0 #4`) `variant_owner_matches_hint` in `lookup_variant_for_ty` checks `ty_hint` (`Adt`/`Error`/`ErrorSet`) first even with non-empty `owner_hint`; `C2` removed unannotated 1-seg `imps_r` fallback loop in `check_struct_lit` and enforced full validation + `set_nominal_regions` on `_expected` paths; `C3` fixed 3-seg `f_ho_xm` & 1-seg `f_ho_rv` to respect `st_hint_only` under `id(v: ...)`; `C4` `ty_contains_array_builder` rejects defining-module `Opaque` wrapping of `ArrayBuilder` (`OneB`/`TwoB`/`OWrap`); `C5` symmetric `fn_slot_compatible_memo` + `Core.Array.*` first-class values; `C6` cross-mod & local+imported `ErrorSet` ambiguity counts across nullary and record variants.
- **Astra P0 #1–#4 & §3 P1:** P0 #1 fixed equality narrowing regression (`Eq`/`Neq` RHS passes `unnarrow_hint_ty(lt)` with `ctx.hint_only = true`, incl. `#1293`/`#1295` `ExprKind.If`); P0 #2 `b.len` `Int` property, bound `b.push` closure, `n |> b.push()`, and `b.push(item: n)` `ArityMismatch` across all 3 packages; P0 #3 `set_nominal_regions` on all 5 error constructor paths (preventing `ArrayBuilder` escape through error variants); §3 P1 `_arrContains` + first-class `Array.contains`, piped `Array.map(Array.len)`, `Core.Array` & `Core.Decimal` import checks, `Decimal.mul_int` `Call` arg 1 `DomainMismatch`, mixed domain+opaque record fields, and `ctx.runtime_check_specs` guard on internal hoisted `requires` length checks.
- **Opus `R1`–`R5` & Small Gaps:** `R1` guarded `emit_array_fold_inline` `fold_exp_fi`/`fold_ty_fi` fallbacks with `!ctx.expr_is_hint_only(call_expr_id)`; `R2` piped `Array.fold` `init:` passes `unnarrow_hint_ty(expected)` with `pipe_hint_only && expected != NO_TYPE`; `R3` substituted `st_subst_xm` into subsequent 3-seg record variant fields (`Lib.G.GR { x: n, ys: [] }`); `R4` `eval_record_arm` uses resolved `Record` type before spread base (`k.push(if ... { ..r, a: 99 })`); `R5` propagated `r_ftys[i]` / `elem_tys` into `RecordLit` & `Array`/`Tuple` `any_later_try` (`#1294` `o_r5_arr_catch`); `Small Gap #1` propagated `r_ftys[i]` in 2+-field non-spread `RecordLit`; bare imported error tuple ctors, `#1294` `ord_R` imported-owner priority before local scan, `TypeKind.Record` in `Eq`/`Neq`.
- **Reviewer `#1298` Audit & Expanded `diff_matrix.ts` (`1,240 -> 1,352`):** Added Matrix 4 (`44` checks) & Matrix 5 (`68` checks: `==`/`!=` equality narrowing) + Section BW (`+35` -> `1,258`) in `diff_gate2_probes.ts`; caught & fixed `m5/{eq,neq}/arr-if-qq-*`, `ord_R`, and `o_r5_arr_catch`. Final audit: `rev86_audit` **`114/114`**, `60k` unseen `fuzz_typecheck` **`0/0/0`**, `9,496` unseen `fuzz_codegen` **`0` disc**.
- **Cache version bump:** `COMPILER_CACHE_VERSION` bumped `"tautc-phase1-c85"` -> `"tautc-phase1-c86"`.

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
- **Monomorphic `let`-bound nullary-variant closures (`let e = fn() => N`):** `sync_single_infer_var` binds infer vars into `ctx.infer_binds` on first use (so reusing the same unannotated closure `e` at both `fn() -> O(Int)` and `fn() -> O(Text)` is intentionally rejected with `TypeMismatch`) to preserve `ArrayBuilder` closure soundness (`Opus B1`) and first-class `Array.map` return-type soundness (`c85-b6-let-map-bad-ret-reject`).
