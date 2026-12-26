# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 39/39 exit-gate steps green (`86.1 s` total) — Ready for Final 3-Model Freeze Confirmation (Commit 81)**
> **Release Baseline:** Commit 81 (Astra `C80-1`–`C80-9`, Opus `R1`–`R3`/`S1`–`S3`/bonuses + 3 new fuzzer families `40 -> 43`, Neon `C80-1`–`C80-5`, `@reviewer` `#1129` `s2-tup-spread-{div0,oob}`, `COMPILER_CACHE_VERSION = "tautc-phase1-c81"`) on top of Commit 80 (`af47cd0`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`5 ms`, cached) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`4 ms`, `executed=0, cached=59`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`5,526 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`4,116 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`4.42 MiB`** (`4,630,593 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Cold build (gate run) | `/usr/bin/time -l` (release + thin LTO, `c81`) | **`1,268.3 MiB`** (`1,329,889,280 B`), **`4,890 ms`** | measured | PASS |
| Incremental build (prior `c79` obs.) | `/usr/bin/time -l` (release + thin LTO, `c79`) | **`264.3 MiB`** (`277,168,128 B`), **`372 ms`** (prior `c80` cold `973.1 MiB`, `c72` cold `~1,010 MiB`, `c61` `858.4 MiB` / `3,311 ms`) | measured | PASS |

---

## 2. All 16 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`285 ms`) | PASS `5,245/5,245` (`86 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`478 ms`) | PASS (`522 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`59 ms`) | PASS `26/26` (`100 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`88 ms`) | PASS `42/42` (`157 ms`) | Decls, domains, opaque/struct invariants (`if`/`match`/`block`/`pipe` `invariants_desc` fallback), errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `453/453` (`604 ms`) | PASS `453/453` (`711 ms`) | Full expr/pattern/region/effect checker incl. Astra `C80-4` (`owner_is_gen_c` unqualified-only), `C80-5` (record spread `hint_only`), `C80-6`/`R3` (`make_lambda_subst_hint` preserves param hints), `C80-7` (spread override, no variant spread, `DuplicateField`, `E.Bad { x: n }`, qualified generic record variant, `AmbiguousConstructor`), `C80-8` (`hint_only` through `Pipe` -> `Array.map` -> `check_callback_1`), Opus `R1`/`S1` (`Array.fold` ignores `expected` under `hint_only` + `check_array_expr`), `R2`/`S3` (`If`/`Match` join under `hint_only`), bonuses (`Array(B)` map, `Array.get` hint), Neon `C80-5` (`ArrayBuilder` `IMPLICIT_PARAM_REGION` in `unify.blood`), `C80-4` (`MapPos`), plus all Commit 60–80 suites |
| 6 | `diff_corpus.ts` | PASS (`1,849 ms`) | PASS (`1,892 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`860 ms`) | PASS `558/565` + `7` allow (`908 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`87 ms`) | PASS `59/59` (`130 ms`) | `Secret(a)`, `StaticText` (7 sink bypass probes), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `287/287` (`609 ms`) | PASS `287/287` (`656 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` (incl. `nativeOnly` L1 checks + `1` stack check): Astra `C80-2` (zero `depth >` cutoffs in `eval.blood`: memoized `interp_subst_ty_memo`, `meet_narrow_ty_memo`, `subst_typevar_map_memo`, iterative worklists), Opus `S2` (direct generic record-spread narrowing in `eval_call_args_in_order`), Neon `C80-3` (`Struct`/`Adt` TV-field propagation into `Struct` children via `pending_ctor_defer_tv` + `compute_ctor_defer_tv`), `FiniteFloat` invariants & `E.Bad { x: n }`, plus all Commit 60–80 suites |
| 10 | `diff_js_core.ts` | PASS `52/52` (`423 ms`) | PASS `52/52` (`468 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `20/20` (`557 ms`) | PASS `20/20` (`640 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, `NestBox` & `NestPh` non-regular round-trips, `c63-1-if-match-inv-facade`, `c64-3-transitive-3mod-facade` (`ModC -> ModB -> ModA`), R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `911/911` (`10,031 ms`) | PASS `911/911` (`10,175 ms`) | Gate #2/#3 + Commit 60–81 regressions: Section BJ `c1110/*` (`C80-1` `contract_mode` float ops, `C80-2` no `depth > 64` cutoff, `C80-3` `_finiteFloat` `NonFiniteFloat`, `C80-9` `ensure_compound_narrow_helper_id`), Section BK `c1119/*` (`R1`/`S1`/`S2`/`R3`/`C80-6`/`C80-8`/bonuses + `s2-tup-spread-{div0,oob}`), Section BL `c1124/*` (Neon `C80-2` part 2 `Pair(a17, q)` memo, `C80-3` `Box(RC)`/`W(RC)`/`OuterG`, `C80-5` `BuilderGen`, `C80-1` `F64Div0`/`HugeFF`), plus all Commit 60–80 suites |
| 13 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`2,683 ms`) | PASS `500/500`, `0` skip, `0` disc (`2,737 ms`) | **43-family** 3-way generator with `--runtime-check-specs` (added `case 40` `fold-branch-arr-r1s1`, `case 41` `rec-spread-join-s2-r2s3`, `case 42` `um1-map-ctx-r3-c806-c808`; also verified `seed 1110`/`1117`/`1124`/`1129` `500/500`, `0` disc) |
| 14 | `fuzz_codegen.ts --seed 42 --programs 500 --no-specs` | PASS `444/444`, `0` disc (`2,350 ms`) | PASS `444/444`, `0` disc (`2,442 ms`) | Default-mode (without `--runtime-check-specs`) **43-family** 3-way generator (`seed 1117` `450/450`, `seed 1129` `448/448`, `0` disc) |
| 15 | `diff_cache.ts` | PASS `26/26` (`460 ms`, warm `1 ms` / `2.78 ms` wall, body `3 ms` / `4.48 ms` wall) | PASS `26/26` (`547 ms`, warm `1 ms` / `2.84 ms` wall, body `2 ms` / `4.59 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c81"`**), `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached + `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 16 | `diff_audit_cli.ts` | PASS `15/15` (`98 ms`) | PASS `15/15` (`142 ms`) | `spec`, `check --fix` (lexer-backed comment detection & `fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Shared-DAG & Incremental Build Latency Gates:**
> - **Depth-28 shared tuple DAG** (`dag65-direct-28.tt` unnarrowed `Q~` & narrowed `Q` variants):
>   - Typecheck: **`~2.5–2.8 ms`** (memoized `ty_has_unnarrowed_dom`, down from `1,228 ms`)
>   - JS build: **`~3.4 ms` (unnarrowed `Q~`) / `~14.7 ms` (narrowed `Q`)** (keyed `narrow_helper_ids` by `(mode, TypeId.raw)` + memoized `ty_contains_domain_rec`/`ty_needs_cbv_narrow_rec`/`ty_needs_raw_domain_check`, down from `27,425 ms` / `> 4,000 ms`)
>   - Native eval: **`~2.1 ms` (unnarrowed `Q~`) / `~2.8 ms` (narrowed `Q`)** (memoized `coerce_val_to_ty_memo` incl. `TypeKind.Domain`, down from `19,931 ms` / `> 4,000 ms`)
> - **10-module diamond DAG** (`diff_cache.ts`, Phase 1 `< 15 ms` warm exit gate):
>   - Warm no-op rebuild: **`1 ms` compiler / `2.78 ms` wall (Bun) · `1 ms` / `2.84 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`3 ms` compiler / `4.48 ms` wall (Bun) · `2 ms` / `4.59 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling observations** (distinct topologies; the `< 15 ms` warm target applies to the 10-module gate above):
>   - **150 independent modules** (no imports, Astra fixture): **`~17 ms` warm / `~19 ms` single-module edit** (Commit 59 `#540` compiler-reported fixture: `140 ms` cold / `8 ms` warm / `9 ms` body edit; both well under the `50 ms` edit budget).
>   - **150-module linear import chain** (Neon/Opus topology): **`~18–23 ms` warm / `~20–30 ms` single-module edit** (matching Opus's `25–30 ms` measurement; well under the `50 ms` single-module edit budget; per-file `stat` + BLAKE3 content hashing dominates warm wall time across 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `317.0 ns / 265.6 ns` | **`1.19x`** (`1.193`) | `286.1 ns / 213.1 ns` | **`1.34x`** (`1.343`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `46.7 ns / 25.0 ns` | **`1.87x`** (`1.866`) | `85.5 ns / 54.8 ns` | **`1.56x`** (`1.561`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,830.0 ns / 1,496.9 ns` | **`1.22x`** (`1.223`) | `3,062.0 ns / 2,388.9 ns` | **`1.28x`** (`1.282`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `12.1 ns / 6.3 ns` | **`1.93x`** (`1.929`) | `12.9 ns / 9.0 ns` | **`1.43x`** (`1.433`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `3.8 ns / 3.0 ns` | **`1.25x`** (`1.255`) | `5.5 ns / 2.9 ns` | **`1.87x`** (`1.865`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `62.0 ns / 57.9 ns` | **`1.07x`** (`1.072`) | `86.5 ns / 44.9 ns` | **`1.93x`** (`1.929`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.93x` on JSC `ledger-internal` and `1.93x` on V8 `invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`4.42 MiB` / `4,630,593 B <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver (verified on `diff_syntax`, `diff_resolve`, `diff_corpus`).
- [x] L0/L1 typechecker (`diff_typecheck` `453/453`, `diff_typecheck_decls` `42/42`, `diff_l1_trust` `59/59`, `diff_opus_probes` `558/565` + `7` allow): resolved `expr_types`, `TypeEnv.call_inst_params` single source of truth, Astra `C80-4`–`C80-8`, Opus `R1`/`S1`, `R2`/`S3`, `R3`, bonuses (`Array(B)` map, `Array.get` hint), Neon `C80-5` (`ArrayBuilder` `IMPLICIT_PARAM_REGION`) & `C80-4` (`MapPos`), DAG-memoized `ty_has_unnarrowed_dom`, monotone fixed-point recursive/mutual ADT variance, and `200,000`-mutant fuzz gate (`0` unsound, `0` crashes in Commit 52).
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) tested across `diff_eval.ts` `287/287` (incl. `nativeOnly` L1 checks + `1` stack check) + Astra `C80-2` (zero `depth >` cutoffs in `eval.blood`), Opus `S2` (direct generic record-spread narrowing), Neon `C80-3` (`Struct`/`Adt` TV-field propagation into `Struct` children), `FiniteFloat` invariants, `E.Bad { x: n }`, and **43-family** 3-way fuzzer `500/500` specs + `444/444` default-mode `--no-specs` (`0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) verified across `diff_js_core` `52/52`, `diff_js_boundary` `20/20`, `diff_gate2_probes` `911/911`, **43-family** `fuzz_codegen` `500/500` specs + `444/444` default-mode `--no-specs`, and `bench_js_v1` `12/12 <= 2.00x`: Astra `C80-1` (`contract_mode` IEEE-754 float ops), `C80-2` (no `depth > 64` cutoff), `C80-3` (`_finiteFloat` `NonFiniteFloat`), `C80-9` (`ensure_compound_narrow_helper_id`, `Box { v: a13 }` `1,193 ms / 412 MiB -> 6.2 ms / 5.3 MiB`), Neon `C80-2` part 2 (`Pair(a17, q)` memo), `C80-3` (`Box(RC)`/`W(RC)`/`OuterG`), `C80-5` (`ArrayBuilder` in `collect_ty_tvars_memo`/`ty_contains_tvar_rec`), `@reviewer` `#1129` (`s2-tup-spread-{div0,oob}` via `expr_has_nested_rec_spread`), and exact VLQ v3 sourcemaps with `"x_tautc":true`.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, verified across `diff_cache` `26/26`): `TMI1` + CRC32C + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c81"`**, `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached & `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, truncated `_runtime.mjs` repair, `< 15 ms` 10-module DAG warm no-op (`1 ms` / `2.78–2.84 ms` wall) and `< 50 ms` body-only rebuild (`2–3 ms` / `4.48–4.59 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff, lexer-backed comment-preserving private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test` (verified across `diff_audit_cli` `15/15`).
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [ ] External Final 3-Model Freeze Confirmation (Neon XHigh + Opus 5.6 High + Astra 6.3 XHigh) on Commit 81 (all Commit 80 findings — Astra `C80-1`–`C80-9`, Opus `R1`–`R3`/`S1`–`S3`/bonuses, Neon `C80-1`–`C80-5`, `@reviewer` `#1129` `s2-tup-spread-{div0,oob}` — closed & locked in `diff_typecheck.ts` `453/453`, `diff_eval.ts` `287/287`, `diff_gate2_probes.ts` `911/911`, `diff_js_boundary.ts` `20/20`, 43-family `fuzz_codegen.ts` `500/500` specs + `444/444` default-mode `--no-specs`, `diff_cache.ts` `26/26`, `diff_audit_cli.ts` `15/15`, `diff_l1_trust.ts` `59/59`; awaiting Commit 81 review verdicts).

---

## 5. Commit 81 Closure Summary (Astra `C80-1`–`C80-9`, Opus `R1`–`R3`/`S1`–`S3`, Neon `C80-1`–`C80-5`, Reviewer `#1129`)

- **Astra `C80-1`–`C80-9`:** `C80-1` IEEE-754 float ops & unary `-` for `Float64`/`FiniteFloat` in `contract_mode` (no BigInt `_cDiv` truncation; `Float64` `/`/`%` `0.0` stays non-trapping); `C80-2` zero remaining `depth >` cutoffs in `eval.blood` (memoized `interp_subst_ty_memo`, `meet_narrow_ty_memo`, `subst_typevar_map_memo`, iterative worklists) and removed `depth > 64` in `emit_param_narrow_into`; `C80-3` `_finiteFloat` throws `NonFiniteFloat` (not `Overflow`); `C80-4` gated `owner_is_gen_c` unnarrowing on unqualified `Mk(...)`; `C80-5` preserved `hint_only` & `unnarrow_hint_ty` on record `spread`; `C80-6` (`R3`) preserved solved param hints in `make_lambda_subst_hint` when return slot is `D~`; `C80-7` record spread override typecheck, no variant `..spread`, error variant `DuplicateField`, qualified `E.Bad { x: n }`, suppressed `expected` on qualified generic record variants, `AmbiguousConstructor`; `C80-8` forwarded `hint_only` through `Pipe` -> `Array.map` -> `check_callback_1`; `C80-9` keyed `ensure_compound_narrow_helper_id` by `(mode, TypeId.raw)` before building keys (`Box { v: a13 }`: `1,193 ms / 412 MiB -> 6.2 ms / 5.3 MiB`; `Box { v: a18 }`: `9.3 ms / 5.4 MiB`).
- **Opus `R1`–`R3`, `S1`–`S3`, Bonuses & Fuzzer (`40 -> 43` families):** `R1`+`S1` ignored `expected` as `acc_ty` in direct & piped `Array.fold` under `hint_only` and set `hint_only` for subsequent unannotated `check_array_expr` elements; `R2`+`S3` joined branch types in `If`/`Match` under `hint_only`; `S2` narrowed direct generic record-spread args in `eval_call_args_in_order`; bonuses accepted `let y: Array(B) = Array.map([n], fn(i) => 1)` and forwarded `Array(expected)` into `Array.get`; added 3 `fuzz_codegen.ts` families (`case 40` `fold-branch-arr-r1s1`, `case 41` `rec-spread-join-s2-r2s3`, `case 42` `um1-map-ctx-r3-c806-c808`).
- **Neon `C80-1`–`C80-5`:** `C80-1` confirmed `F64Div0`/`F64Rem0` return `ok: 7` & `HugeFF` traps `NonFiniteFloat`; `C80-2` part 2 memoized `ty_has_narrow_or_tparam_rec` (`Pair(a17, q)`: `284.6 ms` -> `3 ms` in audit, `5.3 MiB` RSS); `C80-3` propagated generic `Struct`/`Adt` TV-field deferral into `Struct` children in both `taut_interp` (`pending_ctor_defer_tv` + `compute_ctor_defer_tv`) and `taut_js` (`emit_generic_call_cbv_mask`, `ty_contains_tvar`); `C80-4` confirmed `MapPos` (`0 - i` -> `InvariantViolation`) & `id(v: Array.map([n], fn(i) => 11))` (`DomainBoundViolation`); `C80-5` fixed `ArrayBuilder` `IMPLICIT_PARAM_REGION` in `unify.blood:925` and added `TypeKind.ArrayBuilder` arms to `collect_ty_tvars_memo`/`ty_contains_tvar_rec` (`BuilderGen` traps `DivByZero` in both backends).
- **Reviewer `#1129` Follow-up:** Added `expr_has_nested_rec_spread` in `emit_generic_call_cbv_mask` so nested `RecordLit` spreads inside generic `Tuple`/`Array`/`Record` args receive `defer_compound_narrow = true` (`s2-tup-spread-div0` -> `DivByZero`, `s2-tup-spread-oob` -> `OK:1` 3-way), preserving direct `s2-rec-spread-{oob,ok}`.
- **Cache version bump:** `COMPILER_CACHE_VERSION` bumped `"tautc-phase1-c80"` -> `"tautc-phase1-c81"`.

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
