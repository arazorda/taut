# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 39/39 exit-gate steps green (`89.2 s` total) — Ready for Final 3-Model Freeze Confirmation (Commit 83)**
> **Release Baseline:** Commit 83 (SSOT `ModuleCheckReport.expr_hint_only` + `expr_expected_tys` refactor deleting `-172` net lines of `taut_interp` deferral heuristics + `taut_js` heuristic deletions, `18×18` context×shape matrix **`0` divergences**, Opus `U1`–`U5`, Astra `C82-1`–`C82-13`, Neon `C82-1`–`C82-8`, **47-family** fuzzer `7,607` unseen programs `0` disc, `@reviewer` `#1193`/`#1196` `ArrayBuilder` wrapper return regions & `positional: false` labels & `wr_rc`/`contract_mode`, `COMPILER_CACHE_VERSION = "tautc-phase1-c83"`) on top of Commit 82 (`0641dad`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`5 ms`, cached) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`4 ms`, `executed=0, cached=59`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`7,022 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`4,393 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`4.48 MiB`** (`4,696,674 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Cold build (gate run) | `/usr/bin/time -l` (release + thin LTO, `c83`) | **`956.0 MiB`** (`1,002,405,888 B`), **`3,894 ms`** | measured | PASS |
| Incremental build (prior `c79` obs.) | `/usr/bin/time -l` (release + thin LTO, `c79`) | **`264.3 MiB`** (`277,168,128 B`), **`372 ms`** (prior `c82` cold `1,065.6 MiB`, `c81` cold `1,268.3 MiB`, `c80` cold `973.1 MiB`, `c72` cold `~1,010 MiB`, `c61` `858.4 MiB` / `3,311 ms`) | measured | PASS |

---

## 2. All 16 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`303 ms`) | PASS `5,245/5,245` (`79 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`488 ms`) | PASS (`517 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`59 ms`) | PASS `26/26` (`101 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`89 ms`) | PASS `42/42` (`156 ms`) | Decls, domains, opaque/struct invariants (`if`/`match`/`block`/`pipe` `invariants_desc` fallback), errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `512/512` (`697 ms`) | PASS `512/512` (`775 ms`) | Full expr/pattern/region/effect checker incl. SSOT `ModuleCheckReport.{expr_hint_only,expr_expected_tys}` + `#1166`/`#1175` parity fixes, Opus `U1` (`ArrayBuilder` region preservation across `if`/`match`/returned builders), `C82-1` (recursive `ArrayBuilder` wrapper sync + `Struct`/`Adt` return `nominal_regions` + `regions.blood` `prop_regions_rec` fix + sibling-arg validation), `C82-3` part 2 (`TryCatch` `hint_only`), `C82-5` (qualified `WrapR.WR` strictness), `C82-2` part 5 (`B08` `(owner_def, variant)` patterns & exhaustiveness), `C82-10` (qualified `B.Mk`/`F.Bad`), `C82-11` (shared nullary ADT/Error `AmbiguousConstructor`), `C82-12` (`Array.get` opaque assignability), `C82-8`/`C82-13`/`#1186` (piped `Array.{get,slice,is_empty}`, `ArrayBuilder.{push,len}`, `Text.*`, `Int.{div,rem}_euclid`, `Float64.total_cmp` + `positional: false` label enforcement + recursive `ty_contains_opaque` in `check_callback_1` + `if` non-opaque coercion), plus all Commit 60–82 suites |
| 6 | `diff_corpus.ts` | PASS (`1,853 ms`) | PASS (`1,907 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`844 ms`) | PASS `558/565` + `7` allow (`907 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`86 ms`) | PASS `59/59` (`127 ms`) | `Secret(a)`, `StaticText` (7 sink bypass probes), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `325/325` (`647 ms`) | PASS `325/325` (`705 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` (incl. `nativeOnly` L1 checks + `1` stack check): SSOT `CoreModule.{src_expr_hint_only,src_expr_expected_tys}` (**`-172` net lines** of deferral heuristics deleted), Neon `C82-2` (`lookup_ctor_owner_for_ty`, `resolve_ctor_field_tys_for_ty`, `eval_ctor_for_ty`, `bind_pat` owner+variant matching for `B01`–`B05`/`B08`/`B09`/`X03`), `X06` (`try/catch` spread), `X01` (`WrapR.WR`), `C82-7`/`C82-13` (piped `Array.get`, `Array.slice`, `Text.utf8_byte_len`, `Int.div_euclid`), plus all Commit 60–82 suites |
| 10 | `diff_js_core.ts` | PASS `52/52` (`400 ms`) | PASS `52/52` (`481 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `20/20` (`553 ms`) | PASS `20/20` (`623 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, `NestBox` & `NestPh` non-regular round-trips, `c63-1-if-match-inv-facade`, `c64-3-transitive-3mod-facade` (`ModC -> ModB -> ModA`), R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `1,089/1,089` (`11,131 ms`) | PASS `1,089/1,089` (`11,089 ms`) | Gate #2/#3 + Commit 60–83 regressions: Section BP `c1164/*` (Opus `U2`–`U5` 23-case SSOT matrix), `c1174/pipe-*` (`cur_pipe_left`), Section BS (`C82-2` `B01`–`B05`/`B08`/`B09`/`X03`, `C82-3`/`X06`, `C82-4`/`C82-6`/`C82-9`/`B24`/`X12` `Array.get` element-1 trap order & `!ctx.contract_mode` guard, `C82-5`/`X01`, `C82-10`/`C82-11`, `C82-7`/`C82-8`/`C82-13`, `wr_rc` `RecordVariant` & `contract_mode` `StructLit` field `cur_expected_ty`, `Array.slice` label reordering), plus all Commit 60–82 suites |
| 13 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`2,670 ms`) | PASS `500/500`, `0` skip, `0` disc (`2,746 ms`) | **47-family** 3-way generator with `--runtime-check-specs` (added `case 45` `ssot-ctx-shape-c82`, `case 46` `shared-ctor-err-union-piped-c82`; also `#1196` verified **`7,607` unseen programs**, `0` disc across seeds `20261226`, `998877`, `7331`, `445566`) |
| 14 | `fuzz_codegen.ts --seed 42 --programs 500 --no-specs` | PASS `450/450`, `0` disc (`2,401 ms`) | PASS `450/450`, `0` disc (`2,497 ms`) | Default-mode (without `--runtime-check-specs`) **47-family** 3-way generator (also `#1196` `899/899`, `903/903`, `900/900`, `905/905`, `0` disc) |
| 15 | `diff_cache.ts` | PASS `26/26` (`468 ms`, warm `1 ms` / `2.88 ms` wall, body `2 ms` / `4.42 ms` wall) | PASS `26/26` (`550 ms`, warm `1 ms` / `2.79 ms` wall, body `2 ms` / `4.27 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c83"`**), `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached + `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 16 | `diff_audit_cli.ts` | PASS `15/15` (`95 ms`) | PASS `15/15` (`144 ms`) | `spec`, `check --fix` (lexer-backed comment detection & `fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Shared-DAG & Incremental Build Latency Gates:**
> - **Depth-28 shared tuple DAG** (`dag65-direct-28.tt` unnarrowed `Q~` & narrowed `Q` variants):
>   - Typecheck: **`~2.5–2.8 ms`** (memoized `ty_has_unnarrowed_dom`, down from `1,228 ms`)
>   - JS build: **`~3.4 ms` (unnarrowed `Q~`) / `~14.7 ms` (narrowed `Q`)** (keyed `narrow_helper_ids` by `(mode, TypeId.raw)` + memoized `ty_contains_domain_rec`/`ty_needs_cbv_narrow_rec`/`ty_needs_raw_domain_check`, down from `27,425 ms` / `> 4,000 ms`)
>   - Native eval: **`~2.1 ms` (unnarrowed `Q~`) / `~2.8 ms` (narrowed `Q`)** (memoized `coerce_val_to_ty_memo` incl. `TypeKind.Domain`, down from `19,931 ms` / `> 4,000 ms`)
> - **10-module diamond DAG** (`diff_cache.ts`, Phase 1 `< 15 ms` warm exit gate):
>   - Warm no-op rebuild: **`1 ms` compiler / `2.88 ms` wall (Bun) · `1 ms` / `2.79 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`2 ms` compiler / `4.42 ms` wall (Bun) · `2 ms` / `4.27 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling observations** (distinct topologies; the `< 15 ms` warm target applies to the 10-module gate above):
>   - **150 independent modules** (no imports, Astra fixture): **`~17 ms` warm / `~19 ms` single-module edit** (Commit 59 `#540` compiler-reported fixture: `140 ms` cold / `8 ms` warm / `9 ms` body edit; both well under the `50 ms` edit budget).
>   - **150-module linear import chain** (Neon/Opus topology): **`~18–23 ms` warm / `~20–30 ms` single-module edit** (matching Opus's `25–30 ms` measurement; well under the `50 ms` single-module edit budget; per-file `stat` + BLAKE3 content hashing dominates warm wall time across 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `313.6 ns / 264.6 ns` | **`1.19x`** (`1.185`) | `282.0 ns / 210.2 ns` | **`1.34x`** (`1.342`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `46.1 ns / 24.8 ns` | **`1.86x`** (`1.862`) | `85.8 ns / 54.7 ns` | **`1.57x`** (`1.569`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,856.5 ns / 1,528.6 ns` | **`1.21x`** (`1.214`) | `3,107.0 ns / 2,366.3 ns` | **`1.31x`** (`1.313`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `12.0 ns / 6.3 ns` | **`1.92x`** (`1.919`) | `12.9 ns / 9.0 ns` | **`1.43x`** (`1.434`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `3.8 ns / 3.0 ns` | **`1.27x`** (`1.272`) | `5.5 ns / 2.9 ns` | **`1.90x`** (`1.902`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `63.2 ns / 52.1 ns` | **`1.21x`** (`1.213`) | `86.0 ns / 45.3 ns` | **`1.90x`** (`1.898`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.92x` on JSC `ledger-internal` and `1.90x` on V8 `inventory-internal`/`invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`4.48 MiB` / `4,696,674 B <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver (verified on `diff_syntax`, `diff_resolve`, `diff_corpus`).
- [x] L0/L1 typechecker (`diff_typecheck` `512/512`, `diff_typecheck_decls` `42/42`, `diff_l1_trust` `59/59`, `diff_opus_probes` `558/565` + `7` allow): single-source-of-truth `ModuleCheckReport.{expr_hint_only,expr_expected_tys}`, `TypeEnv.call_inst_params`, Opus `U1` (`ArrayBuilder` region preservation), `C82-1` (recursive `ArrayBuilder` wrappers + `Struct`/`Adt` return `nominal_regions` + `prop_regions_rec` + sibling-arg validation), `C82-2` part 5 (`B08` `(owner_def, variant)` patterns & exhaustiveness), `C82-3` part 2 (`TryCatch` `hint_only`), `C82-5` (qualified `WrapR.WR`), `C82-8`/`C82-10`–`C82-13`/`#1186` (qualified/nullary ctors, `Array.get` opaque assignability, piped builtins + `positional: false` label enforcement, nested opaque `Array.map`, `if` non-opaque coercion), DAG-memoized `ty_has_unnarrowed_dom`, monotone fixed-point recursive/mutual ADT variance, and `200,000`-mutant fuzz gate (`0` unsound, `0` crashes in Commit 52).
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) tested across `diff_eval.ts` `325/325` (incl. `nativeOnly` L1 checks + `1` stack check) + SSOT `CoreModule.{src_expr_hint_only,src_expr_expected_tys}` (**`-172` net lines** of deferral heuristics deleted), Neon `C82-2` (`lookup_ctor_owner_for_ty`, `bind_pat` owner+variant matching for `B01`–`B05`/`B08`/`B09`/`X03`), `X06`/`X01`/`C82-7`/`C82-13`, zero `depth >` cutoffs in `eval.blood`, and **47-family** 3-way fuzzer `500/500` specs + `450/450` default-mode `--no-specs` (`0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) verified across `diff_js_core` `52/52`, `diff_js_boundary` `20/20`, `diff_gate2_probes` `1,089/1,089`, **47-family** `fuzz_codegen` `500/500` specs + `450/450` default-mode `--no-specs` (plus `#1196` `7,607` unseen programs `0` disc), and `bench_js_v1` `12/12 <= 2.00x`: SSOT `JsEmitCtx.{expr_hint_only,expr_expected_tys}` (deleted `expr_has_nested_rec_spread`, `is_branch_expr_js`, dead fallback deferral), `cur_pipe_left`, `Array.get` element-1 trap order & `!ctx.contract_mode` guard (`C82-4`/`C82-6`/`C82-9`/`B24`/`X12`), `wr_rc` `RecordVariant` & `contract_mode` `StructLit` field `cur_expected_ty`, `Array.slice` label reordering, and exact VLQ v3 sourcemaps with `"x_tautc":true`.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, verified across `diff_cache` `26/26`): `TMI1` + CRC32C + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c83"`**, `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached & `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, truncated `_runtime.mjs` repair, `< 15 ms` 10-module DAG warm no-op (`1 ms` / `2.79–2.88 ms` wall) and `< 50 ms` body-only rebuild (`2 ms` / `4.27–4.42 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff, lexer-backed comment-preserving private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test` (verified across `diff_audit_cli` `15/15`).
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [ ] External Final 3-Model Freeze Confirmation (Neon XHigh + Opus 5.6 High + Astra 6.3 XHigh) on Commit 83 (all Commit 82 findings — Opus `U1`–`U5`, Astra `C82-1`–`C82-13`, Neon `C82-1`–`C82-8`, `@reviewer` `#1193`/`#1196` — closed via SSOT `expr_hint_only`/`expr_expected_tys`, `18×18` matrix **`0` divergences**, `7,607` unseen 47-family fuzz programs **`0` disc**, locked in `diff_typecheck.ts` `512/512`, `diff_eval.ts` `325/325`, `diff_gate2_probes.ts` `1,089/1,089`, `diff_js_boundary.ts` `20/20`, `diff_cache.ts` `26/26`, `diff_audit_cli.ts` `15/15`, `diff_l1_trust.ts` `59/59`; awaiting Commit 83 review verdicts).

---

## 5. Commit 83 Closure Summary (SSOT `expr_hint_only`/`expr_expected_tys`, Opus `U1`–`U5`, Astra `C82-1`–`C82-13`, Neon `C82-1`–`C82-8`, Reviewer `#1193`/`#1196`)

- **Single-Source-of-Truth Refactor (`#1162`–`#1179`):** Added `ModuleCheckReport.expr_hint_only: Vec<bool>` and `expr_expected_tys: Vec<TypeId>` (resolved alongside `expr_types`) and wired them directly into `taut_interp` (`core_ir.blood`, `lower.blood`, `eval.blood`, deleting **`-172` net lines** of deferral heuristics incl. `pending_callee_is_generic`, `is_branch_expr`, `expr_has_nested_rec_spread`, `is_deferred_generic_arg_expr`, and dead `S2` post-eval spread narrowing) and `taut_js` (`emit_module.blood`, `emit_expr.blood`, deleting `expr_has_nested_rec_spread`, `is_branch_expr_js`, and dead fallback deferral branches). `#1166` + `#1175` aligned `check_tuple_expr`, `check_array_expr`, `check_record_lit`, `check_if_expr`, `check_match_expr`, `check_struct_lit`, and `check_ctor_call_prefixed` with Phase 0A; `#1177` added `cur_pipe_left` to defer `pipe_left` eager narrowing in `taut_js`. Result: **`18×18` context×shape matrix `0` divergences** across Phase 0A == `taut_interp` == Bun/Node (`default` & `--runtime-check-specs`).
- **Opus `U1`–`U5`:** `U1` preserved `ArrayBuilder.reg` across `if`/`match`/returned builders (`check_assign_memo`, `preserve_builder_reg`, `check_distinct_builder_regions`, `propagate_implicit_builder_reg`); `U2`–`U5` closed uniformly by SSOT `expr_hint_only`/`expr_expected_tys` (`23/23` exact 3-way match, Section BP `c1164/*`).
- **Astra `C82-1`–`C82-13` & Neon `C82-1`–`C82-8`:** `C82-1` recursive `ArrayBuilder` wrapper resolution/sync + sibling-arg validation + local `Struct` recording + `#1194` `ty_contains_builder_def` `nominal_regions` & `prop_regions_rec` (`regions.blood:409`, closing `H(a)`, `(H(a), Int)`, `G(a)`, `W(a)`); `C82-2` (`B01`–`B05`/`B08`/`B09`/`X03`) owner-aware `taut_interp` ctors & `bind_pat` + `(owner_def, variant)` keys in `patterns.blood` (`E.Bad`/`F.Bad` error-union `catch`); `C82-3` part 2 (`X06`) unannotated `TryCatch` `hint_only`; `C82-4`/`C82-6`/`C82-9`/`B24`/`X12` `Array.get` element-1 trap order & `!ctx.contract_mode` guard; `C82-5` (`X01`) qualified `WrapR.WR` strictness; `C82-10`/`C82-11` qualified `B.Mk`/`F.Bad` owner scoping & shared nullary `AmbiguousConstructor`; `C82-12` `Array.get` recursive opaque assignability (`(Pos, Text)` ok, `(Pos, D)` `DomainMismatch`, `Pos -> Int` reject); `C82-7`/`C82-8`/`C82-13`/`#1186` piped `Array.{get,slice,is_empty}`, `ArrayBuilder.{push,len}`, `Text.*`, `Int.{div,rem}_euclid`, `Float64.total_cmp` + recursive `ty_contains_opaque` in `check_callback_1` + `if` non-opaque coercion.
- **Reviewer `#1193` / `#1196` Follow-ups & 47-Family Fuzzer:** Enforced `positional: false` labels on `Array.slice`, `Text.compare_{scalar,utf16}`, `Float64.total_cmp`, `Int.{div_euclid,rem_euclid}` (plus defense-in-depth `Array.slice` label reordering in `taut_js`); split `rv_defer_cn` vs `in_hint_only` on `RecordVariant` (`wr_rc`) and set `cur_expected_ty` in `contract_mode` `StructLit` fields (`emit_expr.blood:4421, 4904`); added `case 45` (`ssot-ctx-shape-c82`) and `case 46` (`shared-ctor-err-union-piped-c82`) — **`7,607` unseen programs across 4 seeds, `0` discrepancies**.
- **Cache version bump:** `COMPILER_CACHE_VERSION` bumped `"tautc-phase1-c82"` -> `"tautc-phase1-c83"`.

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
