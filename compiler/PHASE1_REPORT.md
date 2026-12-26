# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 39/39 exit-gate steps green (`73.9 s` total) — Ready for Final 3-Model Freeze Confirmation (Commit 73)**
> **Release Baseline:** Commit 73 (Opus 5.6 High `c87fa42` `B18a`–`c`/`fo27`–`29` + 29-family fuzzer, Astra 6.3 XHigh `#1`–`#7`, Neon XHigh `C72-1`–`C72-4`, `COMPILER_CACHE_VERSION = "tautc-phase1-c73"`, plus Reviewer `#910`) on top of Commit 72 (`c87fa42`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`5 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`4 ms`, `cached=59`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`5,629 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`4,305 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`4.23 MiB`** (`4,432,321 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Incremental build (gate run) | `/usr/bin/time -l` (release + thin LTO) | **`257.7 MiB`** (`270,254,080 B`), **`390 ms`** | measured | PASS |
| Cold build (Commit 72 obs.) | full release rebuild + thin LTO (`c72`) | **`~1,010 MiB`** peak RSS (vs `~256 MiB` incremental; prior c61 baseline `858.4 MiB` / `3,311 ms`) | measured | PASS |

---

## 2. All 16 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`294 ms`) | PASS `5,245/5,245` (`77 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`494 ms`) | PASS (`516 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`60 ms`) | PASS `26/26` (`101 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`90 ms`) | PASS `42/42` (`155 ms`) | Decls, domains, opaque/struct invariants (`if`/`match`/`block`/`pipe` `invariants_desc` fallback), errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `244/244` (`339 ms`) | PASS `244/244` (`402 ms`) | Full expr/pattern/region/effect checker incl. `B18b` (`Block`/`Paren` pipe targets rejected + `RequiresFunctionAsValueForbidden`), `Paren(Field)` qualified callee dispatch (`(L.hold)(q + q)`), `fo27`–`fo29` `make_lambda_subst_hint` across generic struct/ADT tuple/ADT record ctors, Astra `#1` (`Reverse*` validate solved components with sibling infer vars), `#3` (`unify_generic_first_occ` on generic ctors for `PairOnly`/`SameArg*`), `#5` (in-order constructor checking gated on `!contains_infer_var` for `Later*`/`Rigid*`), `#6` (`LambdaDom*`, `compute_pipe_lambda_lhs_hint`, `!has_exp_subst` spread seeding for `Overwrite`), plus all Commit 60–72 suites |
| 6 | `diff_corpus.ts` | PASS (`1,880 ms`) | PASS (`1,900 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`836 ms`) | PASS `558/565` + `7` allow (`906 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`85 ms`) | PASS `59/59` (`126 ms`) | `Secret(a)`, `StaticText` (7 sink bypass probes), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `199/199` (`440 ms`) | PASS `199/199` (`501 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` (incl. `nativeOnly` L1 checks + `1` stack check): `B18` closure fallbacks + multi-segment `P.L.hold` bare pipe, `PipeWrap`/`PipeWrapCall`/`PipePeel` `adjust_and_coerce_pipe_arg`, `LetTuple` recursive `resolve_ann_ty` (`tv_map`) + `preindex_expr_let_types`, `C72-1` bare-pipe `TryProp`, `C72-2` `eval_record_arm` `pending_expect_ty` + `collect_typevars_into` `TypeKind.Record`, plus all Commit 60–72 suites |
| 10 | `diff_js_core.ts` | PASS `52/52` (`397 ms`) | PASS `52/52` (`468 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `20/20` (`553 ms`) | PASS `20/20` (`631 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, `NestBox` & `NestPh` non-regular round-trips, `c63-1-if-match-inv-facade`, `c64-3-transitive-3mod-facade` (`ModC -> ModB -> ModA`), R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `433/433` (`6,484 ms`) | PASS `433/433` (`6,751 ms`) | Gate #2/#3 + Commit 60–73 regressions: Section AL `c896/*` (`B18a`/`B18c` bare/paren/qualified pipes & `(hold)(q + q)`), Section AM `c905/*` (`__TautUnbrand` via `readonly __taut_raw: () => infer R` + dual `(Out, In)` generic ADT `*Input` for `Pair`/`Simple`/`AdtBrand` under `tsc --noEmit --strict` without `--skipLibCheck`), Section AN `c913/*` (`OpaqueUnit` `dts_resolves_to_unit` + `C72-1` bare-pipe CBV trap order), plus all Commit 60–72 suites |
| 13 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`2,617 ms`) | PASS `500/500`, `0` skip, `0` disc (`2,737 ms`) | **29-family** 3-way generator with `--runtime-check-specs` (added `bare-paren-pipe-closure-phantom-b18`; also verified `seed 896` `500/500`, `0` disc) |
| 14 | `fuzz_codegen.ts --seed 42 --programs 500 --no-specs` | PASS `446/446`, `0` disc (`2,370 ms`) | PASS `446/446`, `0` disc (`2,562 ms`) | Default-mode (without `--runtime-check-specs`) **29-family** 3-way generator (`seed 896` `446/446`, `0` disc) |
| 15 | `diff_cache.ts` | PASS `26/26` (`456 ms`, warm `1 ms` / `2.81 ms` wall, body `2 ms` / `4.46 ms` wall) | PASS `26/26` (`542 ms`, warm `1 ms` / `2.89 ms` wall, body `2 ms` / `4.48 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c73"`**), `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached + `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 16 | `diff_audit_cli.ts` | PASS `15/15` (`94 ms`) | PASS `15/15` (`141 ms`) | `spec`, `check --fix` (lexer-backed comment detection & `fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Shared-DAG & Incremental Build Latency Gates:**
> - **Depth-28 shared tuple DAG** (`dag65-direct-28.tt` unnarrowed `Q~` & narrowed `Q` variants):
>   - Typecheck: **`~2.5–2.8 ms`** (memoized `ty_has_unnarrowed_dom`, down from `1,228 ms`)
>   - JS build: **`~3.4 ms` (unnarrowed `Q~`) / `~14.7 ms` (narrowed `Q`)** (keyed `narrow_helper_ids` by `(mode, TypeId.raw)` + memoized `ty_contains_domain_rec`/`ty_needs_cbv_narrow_rec`/`ty_needs_raw_domain_check`, down from `27,425 ms` / `> 4,000 ms`)
>   - Native eval: **`~2.1 ms` (unnarrowed `Q~`) / `~2.8 ms` (narrowed `Q`)** (memoized `coerce_val_to_ty_memo` incl. `TypeKind.Domain`, down from `19,931 ms` / `> 4,000 ms`)
> - **10-module diamond DAG** (`diff_cache.ts`, Phase 1 `< 15 ms` warm exit gate):
>   - Warm no-op rebuild: **`1 ms` compiler / `2.81 ms` wall (Bun) · `1 ms` / `2.89 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`2 ms` compiler / `4.46 ms` wall (Bun) · `2 ms` / `4.48 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling observations** (distinct topologies; the `< 15 ms` warm target applies to the 10-module gate above):
>   - **150 independent modules** (no imports, Astra fixture): **`~17 ms` warm / `~19 ms` single-module edit** (Commit 59 `#540` compiler-reported fixture: `140 ms` cold / `8 ms` warm / `9 ms` body edit; both well under the `50 ms` edit budget).
>   - **150-module linear import chain** (Neon/Opus topology): **`~18–23 ms` warm / `~20–30 ms` single-module edit** (matching Opus's `25–30 ms` measurement; well under the `50 ms` single-module edit budget; per-file `stat` + BLAKE3 content hashing dominates warm wall time across 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `312.0 ns / 261.8 ns` | **`1.19x`** (`1.191`) | `285.3 ns / 213.0 ns` | **`1.34x`** (`1.339`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `45.6 ns / 24.5 ns` | **`1.86x`** (`1.861`) | `85.6 ns / 54.5 ns` | **`1.57x`** (`1.571`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,804.2 ns / 1,476.6 ns` | **`1.22x`** (`1.222`) | `3,104.7 ns / 2,337.7 ns` | **`1.33x`** (`1.328`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `12.0 ns / 6.3 ns` | **`1.91x`** (`1.912`) | `13.0 ns / 9.0 ns` | **`1.44x`** (`1.443`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `3.9 ns / 3.0 ns` | **`1.28x`** (`1.281`) | `5.5 ns / 2.9 ns` | **`1.90x`** (`1.896`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `62.8 ns / 62.3 ns` | **`1.01x`** (`1.008`) | `85.3 ns / 44.8 ns` | **`1.90x`** (`1.904`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.91x` on JSC `ledger-internal` and `1.90x` on V8 `invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`4.23 MiB` / `4,432,321 B <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver (verified on `diff_syntax`, `diff_resolve`, `diff_corpus`).
- [x] L0/L1 typechecker (`diff_typecheck` `244/244`, `diff_typecheck_decls` `42/42`, `diff_l1_trust` `59/59`, `diff_opus_probes` `558/565` + `7` allow): resolved `expr_types`, `TypeEnv.call_inst_params` single source of truth, `B18b` (`Block`/`Paren` pipe targets rejected + `RequiresFunctionAsValueForbidden`), `Paren(Field)` qualified callee dispatch, `fo27`–`fo29` `make_lambda_subst_hint`, Astra `#1` (`Reverse*` sibling infer var validation), `#3` (`unify_generic_first_occ` on generic ctors), `#5` (in-order ctor checks gated on `!contains_infer_var`), `#6` (`LambdaDom*`, `compute_pipe_lambda_lhs_hint`, `!has_exp_subst` spread seeding), DAG-memoized `ty_has_unnarrowed_dom`, and `200,000`-mutant fuzz gate (`0` unsound, `0` crashes in Commit 52).
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) tested across `diff_eval.ts` `199/199` (incl. `nativeOnly` L1 checks + `1` stack check) + `B18` closure fallbacks & multi-segment `P.L.hold`, `PipeWrap`/`PipeWrapCall`/`PipePeel` `adjust_and_coerce_pipe_arg`, `LetTuple` recursive `resolve_ann_ty` + `preindex_expr_let_types`, `C72-1` bare-pipe `TryProp`, `C72-2` `eval_record_arm` `pending_expect_ty` + `collect_typevars_into` `TypeKind.Record`, and **29-family** 3-way fuzzer `500/500` specs + `446/446` default-mode `--no-specs` (`0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) verified across `diff_js_core` `52/52`, `diff_js_boundary` `20/20`, `diff_gate2_probes` `433/433`, **29-family** `fuzz_codegen` `500/500` specs + `446/446` default-mode `--no-specs`, and `bench_js_v1` `12/12 <= 2.00x`: `B18a`/`B18c` bare/paren/qualified pipes & `(hold)(q + q)`, `__TautUnbrand` via `readonly __taut_raw: () => infer R` + dual `(Out, In)` generic ADT `*Input` (`Pair`/`Simple`/`AdtBrand` under `tsc --noEmit --strict` without `--skipLibCheck`), `OpaqueUnit` `dts_resolves_to_unit`, `C72-1` bare-pipe CBV trap order, and exact VLQ v3 sourcemaps with `"x_tautc":true`.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, verified across `diff_cache` `26/26`): `TMI1` + CRC32C + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c73"`**, `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached & `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, truncated `_runtime.mjs` repair, `< 15 ms` 10-module DAG warm no-op (`1 ms` / `2.81–2.89 ms` wall) and `< 50 ms` body-only rebuild (`2 ms` / `4.46–4.48 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff, lexer-backed comment-preserving private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test` (verified across `diff_audit_cli` `15/15`).
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [ ] External Final 3-Model Freeze Confirmation (Neon XHigh + Opus 5.6 High + Astra 6.3 XHigh) on Commit 73 (all Commit 72 findings closed & locked in `diff_typecheck.ts` `244/244`, `diff_eval.ts` `199/199`, `diff_gate2_probes.ts` `433/433`, `diff_js_boundary.ts` `20/20`, 29-family `fuzz_codegen.ts` `500/500` specs + `446/446` default-mode `--no-specs`, `diff_cache.ts` `26/26`, `diff_audit_cli.ts` `15/15`, `diff_l1_trust.ts` `59/59`; awaiting Commit 73 review verdicts).

---

## 5. Blood `0.0.22` Issues & Workarounds Summary (`BLOOD_ISSUES.md`)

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

## 6. Known Intentional Phase-1 Allowlists

- **`diff_opus_probes.ts` (`7/565` allowlisted):**
  - Phase 1 `cap` extensions: `e:realm-omitted-cap`, `d:cap-private-xmod`
  - Verified frozen Phase 0A oracle soundness bugs (native `tautc` is intentionally stricter): `r:reg-pipe-into-outer-closure`, `y:push-self-let`, `y:push-self-method-inner`, `y:pushval-tuple-escape`, `y:put-pipe`
- **`diff_corpus.ts`:** Phase 1 `foreign npm` / `remote fn` tests (`parser.test.ts:570`, `typecheck.test.ts:1484`, `typecheck.test.ts:2148`).
- **`diff_eval.ts` (`tco/non-tail-sum-500-no-sigsegv`):** Skips the frozen Phase 0A Node v26 JS oracle (which throws JS `RangeError`) and asserts native `tautc` returns a clean `StackOverflow`/`RecursionLimit` trap or `ok=125250` with zero `SIGSEGV`.
