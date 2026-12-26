# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 43/43 exit-gate steps green (`127.0 s` total) — Ready for Final 3-Model Freeze Confirmation (Commit 85)**
> **Release Baseline:** Commit 85 (SSOT `ModuleCheckReport.try_err_tys`, Neon `B1`–`B7`, Opus `B1`–`B6` + all 7 `B5` rows, Astra §3–§4, permanent **`diff_matrix.ts` `1,240/1,240`** added to master gate `41 -> 43`, `@reviewer` `#1267` `rev85_torture` `88/88` / `48k` `fuzz_typecheck` / `7,603` `fuzz_codegen` **`0` discrepancies**, `COMPILER_CACHE_VERSION = "tautc-phase1-c85"`) on top of Commit 84 (`1debd99`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`327 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`1,129 ms`, `executed=3, cached=56`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`6,656 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`4,454 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`4.57 MiB`** (`4,795,778 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Cold build (gate run) | `/usr/bin/time -l` (release + thin LTO, `c85`) | **`984.5 MiB`** (`1,032,372,224 B`), **`3,928 ms`** | measured | PASS |
| Incremental build (prior `c79` obs.) | `/usr/bin/time -l` (release + thin LTO, `c79`) | **`264.3 MiB`** (`277,168,128 B`), **`372 ms`** (prior `c84` cold `921.9 MiB`, `c83` cold `956.0 MiB`, `c82` cold `1,065.6 MiB`, `c81` cold `1,268.3 MiB`, `c80` cold `973.1 MiB`, `c72` cold `~1,010 MiB`, `c61` `858.4 MiB` / `3,311 ms`) | measured | PASS |

---

## 2. All 18 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`319 ms`) | PASS `5,245/5,245` (`78 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`485 ms`) | PASS (`518 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`61 ms`) | PASS `26/26` (`101 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`93 ms`) | PASS `42/42` (`157 ms`) | Decls, domains, opaque/struct invariants (`if`/`match`/`block`/`pipe` `invariants_desc` fallback), errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `574/574` (`797 ms`) | PASS `574/574` (`850 ms`) | Full expr/pattern/region/effect checker incl. SSOT `ModuleCheckReport.try_err_tys`, Neon `B2a`–`B2c` (3-seg cross-mod record variant regions/`expected`/spread reject), `B5` (`ErrorSet` nullary ambiguity), `B6` (first-class `Array.*` `Fn`-context infer vars + `Error` `==`/`!=`), `B7` (`Opaque` in `check_distinct_builder_regions_rec`), `Opus B1` (`sync_fn_infer_vars` closure `ArrayBuilder` soundness), `Astra §3 P0` (imported generic record variants + dup fields + partial `E.Bad` catch ambiguity), `Opus B5`/`B6` (`Array.fold` `init:`/`catch` `unnarrow_hint_ty`/`StructLit` `has_spread_subst`/import-order/eq hints), `Astra §4` (opaque record callbacks, piped `Core.Array` imports, `ArrayBuilder.push`/`len`, explicit lambda param annotation, `Decimal.mul_int`, bare non-nullary `E = Bad`), cross-fn `builder_elem_tys` reset (`DM1_17`), plus all Commit 60–84 suites |
| 6 | `diff_corpus.ts` | PASS (`1,836 ms`) | PASS (`1,903 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`839 ms`) | PASS `558/565` + `7` allow (`905 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`87 ms`) | PASS `59/59` (`127 ms`) | `Secret(a)`, `StaticText` (7 sink bypass probes), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `372/372` (`713 ms`) | PASS `372/372` (`781 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` (incl. `nativeOnly` L1 checks + `1` stack check): Neon `B3` (`Array.slice` direct/pipe/start-order), `B4` (`eval_builder_method` for `b.push`/`(r.b).push`/`h.b.push`), `B6` (first-class `Array.*` `ClosureInfo.builtin_name`), `Opus B3` (`Array.fold` `init:`), `B4` (record variant `if`/`match`), all 7 `Opus B5` rows (`CoreExpr.{Tuple,Array}` `cur_gh` propagation), `Astra §3–§4` (`reset` record spread override, `RC { ..rc }` in `Array.get`, `id(v: if ... Array.map(...))`, opaque record `Array.map`), plus all Commit 60–84 suites |
| 10 | `diff_js_core.ts` | PASS `52/52` (`398 ms`) | PASS `52/52` (`475 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `20/20` (`561 ms`) | PASS `20/20` (`624 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, `NestBox` & `NestPh` non-regular round-trips, `c63-1-if-match-inv-facade`, `c64-3-transitive-3mod-facade` (`ModC -> ModB -> ModA`), R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `1,223/1,223` (`11,760 ms`) | PASS `1,223/1,223` (`11,912 ms`) | Gate #2/#3 + Commit 60–85 regressions: Section BV `c1259/*` (`B1`/`Opus B2` SSOT `try_err_tys` + `ErrorSet` + `f()?.0`/`(S { x: f()? }).x`/`let h = f; h()?`, `B3` `Array.slice` pre-slice narrowing, `B4` `b.push`/`(r.b).push`/`h.b.push`, `B6` first-class `Array.*`, `Opus B3`/`B4`/all 7 `B5` rows, `Astra §3–§4` `reset`/`RC { ..rc }`/`Array.map`/opaque record callback), plus all Commit 60–84 suites |
| 13 | `diff_matrix.ts` | PASS `1,240/1,240` (`0` fail, `545 ms`) | PASS `1,240/1,240` (`0` fail, `622 ms`) | Permanent 3-matrix parity suite (new Commit 85 master-gate step `41 -> 43`): Matrix 1 ctx×shape **`1,052/1,052`**, Matrix 2 opaque **`132/132`**, Matrix 3 `ArrayBuilder` closure/alias **`56/56`** (`8` sound Phase 1 accepts) |
| 14 | `fuzz_typecheck.ts --mutants 12000 --seed 4174196` | PASS `24,500` mut (`0` uns/`0` fr/`0` cr, `16,771 ms`) | PASS `24,500` mut (`0` uns/`0` fr/`0` cr, `16,725 ms`) | Token-level differential typechecker fuzzer (`#1267` **`48,000` unseen mutants** across 4 seeds, `0` unsound/`0` crashes/`0` real falserej) |
| 15 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`2,666 ms`) | PASS `500/500`, `0` skip, `0` disc (`2,755 ms`) | **48-family** 3-way generator with `--runtime-check-specs` (`#1267` **`7,603` unseen programs**, `8/8` runs `0` disc) |
| 16 | `fuzz_codegen.ts --seed 42 --programs 500 --no-specs` | PASS `450/450`, `0` disc (`2,402 ms`) | PASS `450/450`, `0` disc (`2,487 ms`) | Default-mode (without `--runtime-check-specs`) **48-family** 3-way generator (`#1267` `900`/`906`/`901`/`896`, `0` disc) |
| 17 | `diff_cache.ts` | PASS `26/26` (`470 ms`, warm `1 ms` / `2.78 ms` wall, body `2 ms` / `4.24 ms` wall) | PASS `26/26` (`549 ms`, warm `1 ms` / `2.97 ms` wall, body `2 ms` / `4.46 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c85"`**), `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached + `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 18 | `diff_audit_cli.ts` | PASS `15/15` (`98 ms`) | PASS `15/15` (`144 ms`) | `spec`, `check --fix` (lexer-backed comment detection & `fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Shared-DAG & Incremental Build Latency Gates:**
> - **Depth-28 shared tuple DAG** (`dag65-direct-28.tt` unnarrowed `Q~` & narrowed `Q` variants):
>   - Typecheck: **`~2.5–2.8 ms`** (memoized `ty_has_unnarrowed_dom`, down from `1,228 ms`)
>   - JS build: **`~3.4 ms` (unnarrowed `Q~`) / `~14.7 ms` (narrowed `Q`)** (keyed `narrow_helper_ids` by `(mode, TypeId.raw)` + memoized `ty_contains_domain_rec`/`ty_needs_cbv_narrow_rec`/`ty_needs_raw_domain_check`, down from `27,425 ms` / `> 4,000 ms`)
>   - Native eval: **`~2.1 ms` (unnarrowed `Q~`) / `~2.8 ms` (narrowed `Q`)** (memoized `coerce_val_to_ty_memo` incl. `TypeKind.Domain`, down from `19,931 ms` / `> 4,000 ms`)
> - **10-module diamond DAG** (`diff_cache.ts`, Phase 1 `< 15 ms` warm exit gate):
>   - Warm no-op rebuild: **`1 ms` compiler / `2.78 ms` wall (Bun) · `1 ms` / `2.97 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`2 ms` compiler / `4.24 ms` wall (Bun) · `2 ms` / `4.46 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling observations** (distinct topologies; the `< 15 ms` warm target applies to the 10-module gate above):
>   - **150 independent modules** (no imports, Astra fixture): **`~17 ms` warm / `~19 ms` single-module edit** (Commit 59 `#540` compiler-reported fixture: `140 ms` cold / `8 ms` warm / `9 ms` body edit; both well under the `50 ms` edit budget).
>   - **150-module linear import chain** (Neon/Opus topology): **`~18–23 ms` warm / `~20–30 ms` single-module edit** (matching Opus's `25–30 ms` measurement; well under the `50 ms` single-module edit budget; per-file `stat` + BLAKE3 content hashing dominates warm wall time across 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `320.2 ns / 267.4 ns` | **`1.20x`** (`1.198`) | `284.4 ns / 213.5 ns` | **`1.33x`** (`1.332`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `46.4 ns / 24.9 ns` | **`1.87x`** (`1.866`) | `85.5 ns / 54.4 ns` | **`1.57x`** (`1.573`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,880.1 ns / 1,518.1 ns` | **`1.24x`** (`1.238`) | `2,989.3 ns / 2,330.5 ns` | **`1.28x`** (`1.283`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `12.2 ns / 6.3 ns` | **`1.93x`** (`1.928`) | `13.0 ns / 9.0 ns` | **`1.45x`** (`1.447`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `3.8 ns / 3.0 ns` | **`1.27x`** (`1.271`) | `5.5 ns / 2.9 ns` | **`1.90x`** (`1.896`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `67.2 ns / 57.4 ns` | **`1.17x`** (`1.171`) | `86.3 ns / 45.3 ns` | **`1.91x`** (`1.908`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.93x` on JSC `ledger-internal` and `1.91x` on V8 `invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`4.57 MiB` / `4,795,778 B <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver (verified on `diff_syntax`, `diff_resolve`, `diff_corpus`).
- [x] L0/L1 typechecker (`diff_typecheck` `574/574`, `diff_typecheck_decls` `42/42`, `diff_l1_trust` `59/59`, `diff_opus_probes` `558/565` + `7` allow, `diff_matrix` Matrix 3 **`56/56`**, `fuzz_typecheck` **`24,500` mut `0` uns/`0` fr/`0` cr** on Bun & Node + `#1267` **`48,000`** unseen): SSOT `ModuleCheckReport.try_err_tys`, `Opus B1` (`sync_fn_infer_vars` closure `ArrayBuilder` soundness), `Astra §3 P0` (imported generic record variants + dup fields + partial `E.Bad` catch ambiguity), `Neon B2a`–`B2c`/`B5`–`B7`, `Opus B5`/`B6`, `Astra §4` (opaque record callbacks, piped `Core.Array` imports, `ArrayBuilder.push`/`len`, explicit lambda param annotation, `Decimal.mul_int`, bare non-nullary `E = Bad`), cross-fn `builder_elem_tys` reset (`DM1_17`), and `box-spread` eval order (`arr2`/`if2`/`match2`/`catch`).
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) tested across `diff_eval.ts` `372/372` (incl. `nativeOnly` L1 checks + `1` stack check), `diff_matrix.ts` **`1,240/1,240`** + `Neon B3`/`B4`/`B6`, `Opus B3`–`B5` (all 7 rows), `Astra §3–§4`, and **48-family** 3-way fuzzer `500/500` specs + `450/450` default-mode `--no-specs` (`0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) verified across `diff_js_core` `52/52`, `diff_js_boundary` `20/20`, `diff_gate2_probes` `1,223/1,223`, `diff_matrix.ts` **`1,240/1,240`**, **48-family** `fuzz_codegen` `500/500` specs + `450/450` default-mode `--no-specs` (`#1267` `8/8` unseen seeds `0` disc), and `bench_js_v1` `12/12 <= 2.00x`: SSOT `JsEmitCtx.try_err_ty` + `ErrorSet` in `lookup_variant_for_ty`, `Array.slice` pre-slice narrowing (`B3`), `b.push`/`(r.b).push`/`h.b.push` (`B4`), first-class `Array.*` (`B6`), `Opus B3`/`B4`/`B5`, `Astra §3 P1` record spread override, `Astra §4` struct spread + nested/generic `Array.map`, and exact VLQ v3 sourcemaps with `"x_tautc":true`.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, verified across `diff_cache` `26/26`): `TMI1` + CRC32C + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c85"`**, `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached & `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, truncated `_runtime.mjs` repair, `< 15 ms` 10-module DAG warm no-op (`1 ms` / `2.78–2.97 ms` wall) and `< 50 ms` body-only rebuild (`2 ms` / `4.24–4.46 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff, lexer-backed comment-preserving private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test` (verified across `diff_audit_cli` `15/15`).
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [ ] External Final 3-Model Freeze Confirmation (Neon XHigh + Opus 5.6 High + Astra 6.3 XHigh) on Commit 85 (all Commit 84 findings — Neon `B1`–`B7`, Opus `B1`–`B6`, Astra §3–§4, `@reviewer` `#1267` `rev85_torture` `88/88` — closed & locked in **`43/43` master gate** incl. permanent **`diff_matrix.ts` `1,240/1,240`**, `diff_typecheck.ts` `574/574`, `diff_eval.ts` `372/372`, `diff_gate2_probes.ts` `1,223/1,223`, `48k` `fuzz_typecheck`, `7,603` `fuzz_codegen`; awaiting Commit 85 review verdicts).

---

## 5. Commit 85 Closure Summary (SSOT `try_err_tys`, Neon `B1`–`B7`, Opus `B1`–`B6`, Astra §3–§4, `diff_matrix.ts` `1,240/1,240`)

- **SSOT `ModuleCheckReport.try_err_tys` (`B1` / `Opus B2`):** Added `try_err_tys: Vec<TypeId>` indexed by `ExprId` (default `NO_TYPE`, populated in `check_try_catch_expr`), wired into `JsEmitCtx.try_err_ty` + `TypeKind.ErrorSet { errs }` arm in `lookup_variant_for_ty`, and deleted ad-hoc `collect_try_body_err_defs`/`infer_try_body_err_ty`/`add_unique_err_def` (`b1a`–`b1e`, `b2-tuple-proj`, `b2-struct-field`, `b2-let-fn`, cross-module `TryCatch` all green).
- **Neon `B2`–`B7`:** `B2a`–`B2c` 3-seg cross-module record variant `set_nominal_regions`, `expected` type arg propagation, and error-variant `spread` rejection; `B3` `Array.slice` pre-slice narrowing before `start`/`end` (direct & piped); `B4` arbitrary `ArrayBuilder` method receivers (`b.push`, `(r.b).push`, `h.b.push`) with eager narrowing in both `taut_interp` (`eval_builder_method`) & `taut_js`; `B5` `ErrorSet` nullary `AmbiguousConstructor`; `B6` first-class `Array.*` `Fn`-context infer vars (`diff_opus_probes` stays `558/565 + 7 allow`, `0` new allowlist entries!) + `Error` `==`/`!=` hints + callable `taut_interp`/`taut_js` wrappers; `B7` `TypeKind.Opaque` in `check_distinct_builder_regions_rec`.
- **Opus `B1`–`B6` & Astra §3–§4:** `Opus B1` `CheckCtx.sync_fn_infer_vars` closure `ArrayBuilder` soundness; `Opus B3` `emit_array_fold_inline` accumulator narrowing (`tk(v: Array.fold(...))`); `Opus B4` `StructLit` `cur_ctor_ty_hint` record-variant owner (`if { B.Z } else { R { x: n } }`); `Opus B5` all 7 rows green across Phase 0A == `taut_interp` == `taut_js` (incl. `CoreExpr.{Tuple,Array}` `cur_gh` propagation, `catch` `unnarrow_hint_ty`, `StructLit` `!has_spread_subst`, piped `Array.fold` `pipe_hint_only`, unannotated `ArrayBuilder.push`); `Opus B6` `env.error_by_def` + import-order/`eq` hints; `Astra §3 P0` imported generic record variants + dup fields + partial `E.Bad` catch ambiguity; `Astra §3 P1` record spread override drops obsolete `D` check; `Astra §4` `StructLit` spread SSOT + nested/generic `Array.map` + opaque record callbacks + piped `Core.Array` imports + `ArrayBuilder.push`/`len` + explicit lambda param annotation + `Decimal.mul_int` + bare non-nullary `E = Bad`.
- **Permanent `diff_matrix.ts` (`1,240/1,240`, `< 0.7 s`) & Catches Fixed (`#1268`):** Added `compiler/tests/diff_matrix.ts` (Matrix 1 ctx×shape `1,052/1,052`, Matrix 2 opaque `132/132`, Matrix 3 `ArrayBuilder` closure/alias `56/56`), catching & fixing cross-fn `builder_elem_tys` leak (`DM1_17`), `box-spread` eval order (`arr2`/`if2`/`match2`/`catch`), and `ArrayBuilder.push`/`b.push`/`(r.b).push` alignment with Phase 0A.
- **Reviewer `#1267` Audit:** `rev85_torture.ts` **`88/88`**, `48-family` `fuzz_codegen` **`7,603` unseen programs (`8/8`, `0` disc)**, `fuzz_typecheck` **`48,000` unseen mutants (`0` unsound/`0` crash/`0` real falserej)**.
- **Master gate expanded (`41 -> 43` steps) & cache bump:** Added `diff_matrix.ts` on Bun & Node to `run_phase1_gate.ts`; bumped `COMPILER_CACHE_VERSION` `"tautc-phase1-c84"` -> `"tautc-phase1-c85"`.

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
