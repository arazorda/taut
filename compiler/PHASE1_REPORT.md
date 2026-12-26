# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 39/39 exit-gate steps green (`86.6 s` total) — Ready for Final 3-Model Freeze Confirmation (Commit 80)**
> **Release Baseline:** Commit 80 (Astra `B1`–`B8`, Opus `B25a`–`B25e`/`B25g` + 3 new fuzzer families `37 -> 40`, Neon `C79-1`–`C79-8`, `@reviewer` `#1102` hash-consed narrowing helpers `70.6 MB -> 5.8 KB` & monotone fixed-point recursive/mutual ADT variance, `COMPILER_CACHE_VERSION = "tautc-phase1-c80"`) on top of Commit 79 (`32c28c0`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`5 ms`, cached) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`4 ms`, `executed=0, cached=59`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`5,639 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`4,215 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`4.40 MiB`** (`4,614,082 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Cold build (gate run) | `/usr/bin/time -l` (release + thin LTO, `c80`) | **`973.1 MiB`** (`1,020,362,752 B`), **`5,646 ms`** | measured | PASS |
| Incremental build (prior `c79` obs.) | `/usr/bin/time -l` (release + thin LTO, `c79`) | **`264.3 MiB`** (`277,168,128 B`), **`372 ms`** (prior `c72` cold `~1,010 MiB`, `c61` `858.4 MiB` / `3,311 ms`) | measured | PASS |

---

## 2. All 16 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`303 ms`) | PASS `5,245/5,245` (`80 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`497 ms`) | PASS (`550 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`68 ms`) | PASS `26/26` (`103 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`89 ms`) | PASS `42/42` (`155 ms`) | Decls, domains, opaque/struct invariants (`if`/`match`/`block`/`pipe` `invariants_desc` fallback), errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `427/427` (`621 ms`) | PASS `427/427` (`663 ms`) | Full expr/pattern/region/effect checker incl. Astra `B4` (generic ADT owner check), `B5` (generic `subst` & opaque `unnarrow_hint_rec`), `B6` (remove reverse `FloatLit` propagation), `B7` (`DuplicateField`, spread base/field hints, `A.Mk { x: n }`), Opus `B25a`/`B25c` (`check_callback_1` `ret_ann`/`ret_hint` + `expr_types`), `B25d` (`If`/`Match` `unnarrow_hint_ty`), `B25e` (merged `ret_subst`+`subst` HOF lambda hint), Neon `C79-7` (all 4 remaining `!ty_contains_opaque` guards removed), `C79-8` (`OFP` `0.0 < self` reject), monotone fixed-point recursive/mutual ADT variance (`List(D)`, `A(D)`/`B(D)` covariant, `SinkList` contravariant), plus all Commit 60–79 suites |
| 6 | `diff_corpus.ts` | PASS (`1,843 ms`) | PASS (`1,922 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`845 ms`) | PASS `558/565` + `7` allow (`936 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`88 ms`) | PASS `59/59` (`129 ms`) | `Secret(a)`, `StaticText` (7 sink bypass probes), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `277/277` (`588 ms`) | PASS `277/277` (`651 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` (incl. `nativeOnly` L1 checks + `1` stack check): Astra `B3` (`ty_has_typevar` `Fn` traversal + contract-mode generic deferral), `B6` (`TrapKind.NonFiniteFloat` + `FiniteFloat` `+`/`-`/`*`/`/`/`%`), `B7` (`A.Mk { x: n }` qualified record variants), Neon `C79-2` (parenthesized-call pipe target `expr_tys`/`src_expr_ids` copy & empty-`Block` unwrap in `narrow_closure_call_ret`), `C79-6` (remove `TypeKind.Struct` from `is_deferred_struct_field_ty`), `ArrayBuilder` in `ty_has_typevar` & cycle-safe `ty_has_unnarrowed` worklist, plus all Commit 60–79 suites |
| 10 | `diff_js_core.ts` | PASS `52/52` (`399 ms`) | PASS `52/52` (`475 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `20/20` (`554 ms`) | PASS `20/20` (`623 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, `NestBox` & `NestPh` non-regular round-trips, `c63-1-if-match-inv-facade`, `c64-3-transitive-3mod-facade` (`ModC -> ModB -> ModA`), R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `831/831` (`9,952 ms`) | PASS `831/831` (`9,843 ms`) | Gate #2/#3 + Commit 60–80 regressions: Section BF `c1081/*` (`B1` `StructLit` immediate field narrowing, `B2`+`B8` memoized `_narrow$H<id>`, `B3` contract-mode generic deferral, `B6` `FiniteFloat` `/`/`%` `DivByZero`), Section BG `c1090/*` (`B25b` cycle-safe `ty_contains_struct`), Section BH `c1093/*` (`B25a`/`B25c`/`B25d`/`B25e` + `ExprKind.Lambda` `exp_ty_in` fix), Section BI `c1096/*` (`C79-1`/`C79-2`/`C79-3` `emit_array_fold_with_inv` `init`+`_fr` narrowing/`C79-6` `StructLit` `is_cmpd`), hash-consed `ensure_narrow_helper` (`d10` `70.6 MB -> 5,784 B`), plus all Commit 60–79 suites |
| 13 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`2,737 ms`) | PASS `500/500`, `0` skip, `0` disc (`2,752 ms`) | **40-family** 3-way generator with `--runtime-check-specs` (added `case 37` `map-ann-ctx-b25ac`, `case 38` `if-match-dom-lit-join-b25d`, `case 39` `nested-struct-spread-b25b-b1`; also verified `seed 1081`/`1090`/`1092`/`1096`/`1103` `500/500`, `0` disc) |
| 14 | `fuzz_codegen.ts --seed 42 --programs 500 --no-specs` | PASS `442/442`, `0` disc (`2,412 ms`) | PASS `442/442`, `0` disc (`2,324 ms`) | Default-mode (without `--runtime-check-specs`) **40-family** 3-way generator (`seed 1096`/`1103` `444/444`, `0` disc) |
| 15 | `diff_cache.ts` | PASS `26/26` (`467 ms`, warm `1 ms` / `2.83 ms` wall, body `2 ms` / `4.28 ms` wall) | PASS `26/26` (`545 ms`, warm `1 ms` / `2.70 ms` wall, body `2 ms` / `4.43 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c80"`**), `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached + `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 16 | `diff_audit_cli.ts` | PASS `15/15` (`98 ms`) | PASS `15/15` (`143 ms`) | `spec`, `check --fix` (lexer-backed comment detection & `fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Shared-DAG & Incremental Build Latency Gates:**
> - **Depth-28 shared tuple DAG** (`dag65-direct-28.tt` unnarrowed `Q~` & narrowed `Q` variants):
>   - Typecheck: **`~2.5–2.8 ms`** (memoized `ty_has_unnarrowed_dom`, down from `1,228 ms`)
>   - JS build: **`~3.4 ms` (unnarrowed `Q~`) / `~14.7 ms` (narrowed `Q`)** (keyed `narrow_helper_ids` by `(mode, TypeId.raw)` + memoized `ty_contains_domain_rec`/`ty_needs_cbv_narrow_rec`/`ty_needs_raw_domain_check`, down from `27,425 ms` / `> 4,000 ms`)
>   - Native eval: **`~2.1 ms` (unnarrowed `Q~`) / `~2.8 ms` (narrowed `Q`)** (memoized `coerce_val_to_ty_memo` incl. `TypeKind.Domain`, down from `19,931 ms` / `> 4,000 ms`)
> - **10-module diamond DAG** (`diff_cache.ts`, Phase 1 `< 15 ms` warm exit gate):
>   - Warm no-op rebuild: **`1 ms` compiler / `2.83 ms` wall (Bun) · `1 ms` / `2.70 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`2 ms` compiler / `4.28 ms` wall (Bun) · `2 ms` / `4.43 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling observations** (distinct topologies; the `< 15 ms` warm target applies to the 10-module gate above):
>   - **150 independent modules** (no imports, Astra fixture): **`~17 ms` warm / `~19 ms` single-module edit** (Commit 59 `#540` compiler-reported fixture: `140 ms` cold / `8 ms` warm / `9 ms` body edit; both well under the `50 ms` edit budget).
>   - **150-module linear import chain** (Neon/Opus topology): **`~18–23 ms` warm / `~20–30 ms` single-module edit** (matching Opus's `25–30 ms` measurement; well under the `50 ms` single-module edit budget; per-file `stat` + BLAKE3 content hashing dominates warm wall time across 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `313.8 ns / 264.5 ns` | **`1.19x`** (`1.186`) | `282.6 ns / 211.5 ns` | **`1.34x`** (`1.336`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `46.2 ns / 25.0 ns` | **`1.85x`** (`1.850`) | `86.5 ns / 54.8 ns` | **`1.58x`** (`1.578`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,855.3 ns / 1,507.9 ns` | **`1.23x`** (`1.230`) | `2,992.3 ns / 2,368.2 ns` | **`1.26x`** (`1.264`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `12.0 ns / 6.3 ns` | **`1.91x`** (`1.914`) | `12.9 ns / 9.0 ns` | **`1.44x`** (`1.440`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `3.8 ns / 3.0 ns` | **`1.25x`** (`1.254`) | `5.5 ns / 2.9 ns` | **`1.89x`** (`1.889`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `61.8 ns / 53.2 ns` | **`1.16x`** (`1.162`) | `86.1 ns / 44.7 ns` | **`1.93x`** (`1.926`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.91x` on JSC `ledger-internal` and `1.93x` on V8 `invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`4.40 MiB` / `4,614,082 B <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver (verified on `diff_syntax`, `diff_resolve`, `diff_corpus`).
- [x] L0/L1 typechecker (`diff_typecheck` `427/427`, `diff_typecheck_decls` `42/42`, `diff_l1_trust` `59/59`, `diff_opus_probes` `558/565` + `7` allow): resolved `expr_types`, `TypeEnv.call_inst_params` single source of truth, Astra `B4`–`B7` (`owner_is_gen_c`, generic `subst`, remove reverse `FloatLit` prop, `DuplicateField`/spread/`A.Mk { x: n }`), Opus `B25a`/`B25c`–`B25e` (`check_callback_1`, `If`/`Match` `unnarrow_hint_ty`, merged `ret_subst`+`subst`), Neon `C79-7` (all `!ty_contains_opaque` guards removed) & `C79-8` (`OFP` `0.0 < self` reject), monotone fixed-point recursive/mutual ADT variance (`List(D)`, `A(D)`/`B(D)`, `SinkList`), DAG-memoized `ty_has_unnarrowed_dom`, and `200,000`-mutant fuzz gate (`0` unsound, `0` crashes in Commit 52).
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) tested across `diff_eval.ts` `277/277` (incl. `nativeOnly` L1 checks + `1` stack check) + Astra `B3` (`Fn` `ty_has_typevar` + contract-mode generic deferral), `B6` (`TrapKind.NonFiniteFloat` + `FiniteFloat` arithmetic), `B7` (`A.Mk { x: n }`), Neon `C79-2` (parenthesized-call pipe target `expr_tys`/`src_expr_ids` copy & empty-`Block` unwrap), `C79-6` (remove `TypeKind.Struct` from `is_deferred_struct_field_ty`), `ArrayBuilder` in `ty_has_typevar` & cycle-safe `ty_has_unnarrowed` worklist, and **40-family** 3-way fuzzer `500/500` specs + `442/442` default-mode `--no-specs` (`0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) verified across `diff_js_core` `52/52`, `diff_js_boundary` `20/20`, `diff_gate2_probes` `831/831`, **40-family** `fuzz_codegen` `500/500` specs + `442/442` default-mode `--no-specs`, and `bench_js_v1` `12/12 <= 2.00x`: Astra `B1` (`StructLit` immediate field narrowing), `B2`+`B8` (hash-consed `_narrow$H<id>` helpers; `d10` `70.6 MB -> 5,784 B`), `B3` (contract-mode generic deferral), `B6` (`FiniteFloat` `/`/`%` `DivByZero`), Opus `B25b` (cycle-safe `ty_contains_struct`), `ExprKind.Lambda` `exp_ty_in` fix, Neon `C79-3` (`emit_array_fold_with_inv` `init`+`_fr` narrowing), `C79-6` (`StructLit` `is_cmpd`), and exact VLQ v3 sourcemaps with `"x_tautc":true`.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, verified across `diff_cache` `26/26`): `TMI1` + CRC32C + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c80"`**, `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached & `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, truncated `_runtime.mjs` repair, `< 15 ms` 10-module DAG warm no-op (`1 ms` / `2.70–2.83 ms` wall) and `< 50 ms` body-only rebuild (`2 ms` / `4.28–4.43 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff, lexer-backed comment-preserving private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test` (verified across `diff_audit_cli` `15/15`).
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [ ] External Final 3-Model Freeze Confirmation (Neon XHigh + Opus 5.6 High + Astra 6.3 XHigh) on Commit 80 (all Commit 79 findings — Astra `B1`–`B8`, Opus `B25a`–`B25e`/`B25g`, Neon `C79-1`–`C79-8`, `@reviewer` `#1102` hash-consed narrowing helpers & recursive/mutual ADT variance — closed & locked in `diff_typecheck.ts` `427/427`, `diff_eval.ts` `277/277`, `diff_gate2_probes.ts` `831/831`, `diff_js_boundary.ts` `20/20`, 40-family `fuzz_codegen.ts` `500/500` specs + `442/442` default-mode `--no-specs`, `diff_cache.ts` `26/26`, `diff_audit_cli.ts` `15/15`, `diff_l1_trust.ts` `59/59`; awaiting Commit 80 review verdicts).

---

## 5. Commit 80 Closure Summary (Astra `B1`–`B8`, Opus `B25a`–`B25e`/`B25g`, Neon `C79-1`–`C79-8`, Reviewer `#1102`)

- **Astra `B1`–`B8`:** `B1` immediate completed-field narrowing in `StructLit` (spread/reordered/try-spill/fallback); `B2`+`B8` memoized `_narrow$H<id>` helpers across `taut_js` (`d10` 3-tuple DAG `9.39 MB -> 9,326 B` for nominal `S`, and `70.6 MB -> 5,784 B` after `#1106` top-level hash-consing); `B3` `ty_has_typevar` `Fn` traversal + contract-mode generic deferral (`taut_interp` & `taut_js`); `B4` generic ADT owner check (`owner_is_gen_c`); `B5` generic `subst` & opaque-stopping `unnarrow_hint_rec`; `B6` `TrapKind.NonFiniteFloat` + `FiniteFloat` `+`/`-`/`*`/`/`/`%` (`DivByZero` on `/`/`%` `0.0`) & remove reverse `FloatLit` propagation; `B7` `DuplicateField`, spread base/field hints, and qualified record variants `A.Mk { x: n }`.
- **Opus `B25a`–`B25e`, `B25g` & Fuzzer (`37 -> 40` families):** `B25a`+`B25c` `check_callback_1` `ret_ann`/`ret_hint` + `expr_types` recording (`Array.map`/`try_map`); `B25b` cycle-safe `ty_contains_struct` in `emit_generic_call_cbv`; `B25d` `If`/`Match` `unnarrow_hint_ty` propagation; `B25e` merged `ret_subst`+`subst` generic HOF lambda hint; `ExprKind.Lambda` `exp_ty_in` preference fix (`c630/b1-map-tup-expected` & `Fuzz.P499`); 3 new `fuzz_codegen.ts` families (`case 37` `map-ann-ctx-b25ac`, `case 38` `if-match-dom-lit-join-b25d`, `case 39` `nested-struct-spread-b25b-b1`).
- **Neon `C79-1`–`C79-8`:** `C79-1`/`C79-4` closed via `B1`/`B2`/`B8`/`B25b`; `C79-2` parenthesized-call pipe target `expr_tys`/`src_expr_ids` copy & empty-`Block` unwrap in `narrow_closure_call_ret`; `C79-3` `emit_array_fold_with_inv` (+ `_stmt_args`) narrowing `init` & `_fr` from `step`'s `TypeKind.Fn`/`fold_ty`; `C79-6` removed `TypeKind.Struct` from `is_deferred_struct_field_ty` (`taut_interp`) and `StructLit` `is_cmpd` (`taut_js`); `C79-7` removed all 4 remaining `!ty_contains_opaque` guards in `taut_typecheck`; `C79-8` confirmed `OFP` `0.0 < self` rejects with `TypeMismatch`. Also added `TypeKind.ArrayBuilder` to `ty_has_typevar` and replaced `ty_has_unnarrowed`'s `depth > 8` cutoff with a cycle-safe worklist.
- **Reviewer `#1102` Follow-ups:** Hash-consed `Domain`/`Secret`/`Array`/`Tuple`/`Record` inside `ensure_narrow_helper` (`emit_expr.blood`, closing top-level `d10` `70.6 MB -> 5,784 B`, fixing `$$` interpolation & missing `TypeKind.Opaque` arm); replaced `compute_param_variance`'s DFS cycle-to-`Invariant` check with Phase 0A's monotone fixed-point lattice (`List(D)` & mutual `A(D)`/`B(D)` covariant, `SinkList` contravariant, `Never <: T` when `!invariant`).
- **Cache version bump:** `COMPILER_CACHE_VERSION` bumped `"tautc-phase1-c79"` -> `"tautc-phase1-c80"`.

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
