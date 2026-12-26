# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 39/39 exit-gate steps green (`88.9 s` total) — Ready for Final 3-Model Freeze Confirmation (Commit 82)**
> **Release Baseline:** Commit 82 (Opus `T1`–`T6` + 2 new fuzzer families `43 -> 45`, Astra `C81-1`–`C81-11`, Neon `C81-1`–`C81-7`, `@reviewer` `#1153` shared error/tuple variant owner resolution, `COMPILER_CACHE_VERSION = "tautc-phase1-c82"`) on top of Commit 81 (`0939922`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`624 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`2,076 ms`, `executed=3, cached=56`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`5,310 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`4,031 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`4.45 MiB`** (`4,663,633 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Cold build (gate run) | `/usr/bin/time -l` (release + thin LTO, `c82`) | **`1,065.6 MiB`** (`1,117,405,184 B`), **`4,396 ms`** | measured | PASS |
| Incremental build (prior `c79` obs.) | `/usr/bin/time -l` (release + thin LTO, `c79`) | **`264.3 MiB`** (`277,168,128 B`), **`372 ms`** (prior `c81` cold `1,268.3 MiB`, `c80` cold `973.1 MiB`, `c72` cold `~1,010 MiB`, `c61` `858.4 MiB` / `3,311 ms`) | measured | PASS |

---

## 2. All 16 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`296 ms`) | PASS `5,245/5,245` (`81 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`487 ms`) | PASS (`516 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`59 ms`) | PASS `26/26` (`102 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`90 ms`) | PASS `42/42` (`155 ms`) | Decls, domains, opaque/struct invariants (`if`/`match`/`block`/`pipe` `invariants_desc` fallback), errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `482/482` (`637 ms`) | PASS `482/482` (`717 ms`) | Full expr/pattern/region/effect checker incl. Opus `T1` (`ArrayBuilder` `builder_elem_tys` soundness), `T4` (recursive `ty_contains_opaque` in `Array.get`), `T5` (direct qualified `A.Mk { x: 5, y: 1 }` vs `id`), Astra `C81-5` (record spread override gated on `!rec_hint_only`), `C81-6` (`Array.fold` `init` hint under `hint_only`), `C81-7` (`Array.get` `type_eq_strict` & `D~` hint), `C81-8`/Neon `C81-6` (`um1` `D~` return hint & `Array.map` defining-module `Opaque`), `C81-11` (cross-namespace `AmbiguousConstructor` + shared bare record/tuple ADT & error variant owner resolution), Neon `C81-7` (qualified `Wrap.W` `exp_subst` gate), plus all Commit 60–81 suites |
| 6 | `diff_corpus.ts` | PASS (`1,841 ms`) | PASS (`1,884 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`837 ms`) | PASS `558/565` + `7` allow (`901 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`87 ms`) | PASS `59/59` (`127 ms`) | `Secret(a)`, `StaticText` (7 sink bypass probes), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `307/307` (`628 ms`) | PASS `307/307` (`695 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` (incl. `nativeOnly` L1 checks + `1` stack check): Opus `T2`/`T3`/`T6` (`pending_call_has_exp_ty` + `pending_raw_param_concrete`, record spread `ty_has_unnarrowed`, `If`/`Match`/`Tuple`/`Array`/non-spread `Record` `hintOnly` parity), Astra `C81-10` (`CoreExpr.Pipe` deferral & `eval_pipe_arm` `cur_gh` forwarding into `Array.map`), Neon `C81-2` (generic struct-spread `!is_gen_spread_tv`), `C81-7` (qualified `Wrap.W` no `ctor_defer_tv`), `subst_typevar_map_memo` (`ArrayBuilder`/`Record`/`Fn`), `#1149` `Array.get` element narrowing & `P12(q + q)`, plus all Commit 60–81 suites |
| 10 | `diff_js_core.ts` | PASS `52/52` (`399 ms`) | PASS `52/52` (`471 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `20/20` (`553 ms`) | PASS `20/20` (`621 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, `NestBox` & `NestPh` non-regular round-trips, `c63-1-if-match-inv-facade`, `c64-3-transitive-3mod-facade` (`ModC -> ModB -> ModA`), R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `977/977` (`10,472 ms`) | PASS `977/977` (`10,577 ms`) | Gate #2/#3 + Commit 60–82 regressions: Section BM `c1138/*` (`T2`/`T3`/`T6` `emit_generic_fn_call_cbv` `defer_mask` + `If`/`Match` `b_defer_cn` + `WR` record-variant deferral), Section BN `c1140/*` (`T1` `D`-builder runtime narrowing + `T5`), Section BO `c1144/*` (Astra `C81-1` `lookup_variant_for_ty`, `C81-3` `Array.get` element narrowing, `C81-10` + Neon `C81-5` `P21`, Neon `C81-2`/`C81-3`/`C81-7`, `meet_narrow_ty_js_memo`), `c1154/c8111-err-f-annotated` (`lookup_variant_for_ty` `TypeKind.Error`), plus all Commit 60–81 suites |
| 13 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`2,707 ms`) | PASS `500/500`, `0` skip, `0` disc (`2,766 ms`) | **45-family** 3-way generator with `--runtime-check-specs` (added `case 43` `builder-t1`, `case 44` `spread-nested-branches-t2t3t6`; also verified `seed 1140`/`1144`/`1150` `500/500`, `0` disc) |
| 14 | `fuzz_codegen.ts --seed 42 --programs 500 --no-specs` | PASS `452/452`, `0` disc (`2,400 ms`) | PASS `452/452`, `0` disc (`2,445 ms`) | Default-mode (without `--runtime-check-specs`) **45-family** 3-way generator (`seed 1140` `448/448`, `seed 1144` `449/449`, `seed 1150` `451/451`, `0` disc) |
| 15 | `diff_cache.ts` | PASS `26/26` (`462 ms`, warm `1 ms` / `2.80 ms` wall, body `3 ms` / `4.55 ms` wall) | PASS `26/26` (`543 ms`, warm `1 ms` / `2.82 ms` wall, body `2 ms` / `4.40 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c82"`**), `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached + `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 16 | `diff_audit_cli.ts` | PASS `15/15` (`97 ms`) | PASS `15/15` (`142 ms`) | `spec`, `check --fix` (lexer-backed comment detection & `fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Shared-DAG & Incremental Build Latency Gates:**
> - **Depth-28 shared tuple DAG** (`dag65-direct-28.tt` unnarrowed `Q~` & narrowed `Q` variants):
>   - Typecheck: **`~2.5–2.8 ms`** (memoized `ty_has_unnarrowed_dom`, down from `1,228 ms`)
>   - JS build: **`~3.4 ms` (unnarrowed `Q~`) / `~14.7 ms` (narrowed `Q`)** (keyed `narrow_helper_ids` by `(mode, TypeId.raw)` + memoized `ty_contains_domain_rec`/`ty_needs_cbv_narrow_rec`/`ty_needs_raw_domain_check`, down from `27,425 ms` / `> 4,000 ms`)
>   - Native eval: **`~2.1 ms` (unnarrowed `Q~`) / `~2.8 ms` (narrowed `Q`)** (memoized `coerce_val_to_ty_memo` incl. `TypeKind.Domain`, down from `19,931 ms` / `> 4,000 ms`)
> - **10-module diamond DAG** (`diff_cache.ts`, Phase 1 `< 15 ms` warm exit gate):
>   - Warm no-op rebuild: **`1 ms` compiler / `2.80 ms` wall (Bun) · `1 ms` / `2.82 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`3 ms` compiler / `4.55 ms` wall (Bun) · `2 ms` / `4.40 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling observations** (distinct topologies; the `< 15 ms` warm target applies to the 10-module gate above):
>   - **150 independent modules** (no imports, Astra fixture): **`~17 ms` warm / `~19 ms` single-module edit** (Commit 59 `#540` compiler-reported fixture: `140 ms` cold / `8 ms` warm / `9 ms` body edit; both well under the `50 ms` edit budget).
>   - **150-module linear import chain** (Neon/Opus topology): **`~18–23 ms` warm / `~20–30 ms` single-module edit** (matching Opus's `25–30 ms` measurement; well under the `50 ms` single-module edit budget; per-file `stat` + BLAKE3 content hashing dominates warm wall time across 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `317.1 ns / 264.1 ns` | **`1.20x`** (`1.200`) | `285.3 ns / 211.5 ns` | **`1.35x`** (`1.349`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `45.9 ns / 24.6 ns` | **`1.87x`** (`1.866`) | `86.5 ns / 55.1 ns` | **`1.57x`** (`1.569`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,834.5 ns / 1,502.3 ns` | **`1.22x`** (`1.221`) | `3,075.1 ns / 2,375.8 ns` | **`1.29x`** (`1.294`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `12.0 ns / 6.2 ns` | **`1.92x`** (`1.917`) | `12.9 ns / 9.0 ns` | **`1.44x`** (`1.437`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `3.9 ns / 3.1 ns` | **`1.26x`** (`1.259`) | `5.5 ns / 2.9 ns` | **`1.87x`** (`1.871`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `62.7 ns / 51.5 ns` | **`1.22x`** (`1.219`) | `85.1 ns / 44.7 ns` | **`1.90x`** (`1.902`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.92x` on JSC `ledger-internal` and `1.90x` on V8 `invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`4.45 MiB` / `4,663,633 B <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver (verified on `diff_syntax`, `diff_resolve`, `diff_corpus`).
- [x] L0/L1 typechecker (`diff_typecheck` `482/482`, `diff_typecheck_decls` `42/42`, `diff_l1_trust` `59/59`, `diff_opus_probes` `558/565` + `7` allow): resolved `expr_types`, `TypeEnv.call_inst_params` single source of truth, Opus `T1` (`ArrayBuilder` `builder_elem_tys` soundness), `T4` (recursive `ty_contains_opaque` in `Array.get`), `T5` (direct qualified `A.Mk { x: 5, y: 1 }` vs `id`), Astra `C81-5`–`C81-8`, `C81-11` (`AmbiguousConstructor` + shared bare record/tuple ADT & error variant owners), Neon `C81-6` & `C81-7`, DAG-memoized `ty_has_unnarrowed_dom`, monotone fixed-point recursive/mutual ADT variance, and `200,000`-mutant fuzz gate (`0` unsound, `0` crashes in Commit 52).
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) tested across `diff_eval.ts` `307/307` (incl. `nativeOnly` L1 checks + `1` stack check) + Opus `T2`/`T3`/`T6`, Astra `C81-10`, Neon `C81-2`/`C81-7`, `subst_typevar_map_memo` (`ArrayBuilder`/`Record`/`Fn`), `Array.get` element narrowing & `P12(q + q)`, zero `depth >` cutoffs in `eval.blood`, and **45-family** 3-way fuzzer `500/500` specs + `452/452` default-mode `--no-specs` (`0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) verified across `diff_js_core` `52/52`, `diff_js_boundary` `20/20`, `diff_gate2_probes` `977/977`, **45-family** `fuzz_codegen` `500/500` specs + `452/452` default-mode `--no-specs`, and `bench_js_v1` `12/12 <= 2.00x`: Opus `T2`/`T3`/`T6` (`emit_generic_fn_call_cbv` `defer_mask`, `If`/`Match` `b_defer_cn`, `WR` record-variant deferral), Astra `C81-1` (`lookup_variant_for_ty` incl. `TypeKind.Error`), `C81-3` (`Array.get` element narrowing), `C81-10` + Neon `C81-5` (`P21`), Neon `C81-2`/`C81-3`/`C81-7`, `meet_narrow_ty_js_memo` (no `depth > 12`), and exact VLQ v3 sourcemaps with `"x_tautc":true`.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, verified across `diff_cache` `26/26`): `TMI1` + CRC32C + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c82"`**, `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached & `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, truncated `_runtime.mjs` repair, `< 15 ms` 10-module DAG warm no-op (`1 ms` / `2.80–2.82 ms` wall) and `< 50 ms` body-only rebuild (`2–3 ms` / `4.40–4.55 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff, lexer-backed comment-preserving private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test` (verified across `diff_audit_cli` `15/15`).
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [ ] External Final 3-Model Freeze Confirmation (Neon XHigh + Opus 5.6 High + Astra 6.3 XHigh) on Commit 82 (all Commit 81 findings — Opus `T1`–`T6`, Astra `C81-1`–`C81-11`, Neon `C81-1`–`C81-7`, `@reviewer` `#1153` shared error/tuple variant owner resolution — closed & locked in `diff_typecheck.ts` `482/482`, `diff_eval.ts` `307/307`, `diff_gate2_probes.ts` `977/977`, `diff_js_boundary.ts` `20/20`, 45-family `fuzz_codegen.ts` `500/500` specs + `452/452` default-mode `--no-specs`, `diff_cache.ts` `26/26`, `diff_audit_cli.ts` `15/15`, `diff_l1_trust.ts` `59/59`; awaiting Commit 82 review verdicts).

---

## 5. Commit 82 Closure Summary (Opus `T1`–`T6`, Astra `C81-1`–`C81-11`, Neon `C81-1`–`C81-7`, Reviewer `#1153`)

- **Opus `T1`–`T6` & Fuzzer (`43 -> 45` families):** `T1` enforced `ArrayBuilder` `builder_elem_tys` soundness on direct, piped, generic, non-generic, and reverse-order helper calls (with `D`-builder runtime narrowing verified in both `taut_interp` & `taut_js`); `T2`/`T3`/`T6` gated generic-call deferral on `call_has_exp` / `raw_is_conc` / `is_nested_spread` / `is_branch` (`eval.blood` & `emit_generic_fn_call_cbv`), added `ty_has_unnarrowed` record-spread field fallback, and aligned `If`/`Match`/`Tuple`/`Array`/non-spread `Record` `hintOnly` propagation with Phase 0A (`14/14` exact parity matrix); `T4` checked recursive `ty_contains_opaque` in `Array.get`; `T5` gated `A.Mk { x: 5, y: 1 }` `exp_subst` on `rv_qual_segs.len() == 1 || !st_hint_only`; added `case 43` `builder-t1` and `case 44` `spread-nested-branches-t2t3t6`.
- **Astra `C81-1`–`C81-11`:** `C81-1` `lookup_variant_for_ty` resolves unqualified variant owners from `ctx.expr_ty`/`exp_ty_in`/`scrut_ty` across construction & pattern matching; `C81-3` `Array.get` narrows array literals L->R before evaluating index (both `taut_js` & `#1150` `taut_interp`); `C81-5` gated `record_spread_override` check on `!rec_hint_only`; `C81-6` passed `unnarrow_hint_ty(expected)` with `hint_only` to `Array.fold` `init` while deriving `acc_ty` from `init`; `C81-7` used `type_eq_strict` & `D~` hint in `Array.get`; `C81-8` kept `D~` return hint in `make_lambda_subst_hint`; `C81-10` threaded `exp_ty_in`/`cur_defer_cn`/`cur_gh` through `Pipe` -> `Array.map`; `C81-11` counted bare record constructors across all ADT & error variants (`AmbiguousConstructor` when unannotated).
- **Neon `C81-1`–`C81-7`:** `C81-2` gated generic `StructLit` TV-field deferral on no `..spread` (`Box { ..b0, val: RC { ... } }` traps `DomainBoundViolation`); `C81-3` per-arg `defer_mask` handles sibling `y: D` (`f2` traps `DivByZero`, `P12(q + q)` traps `DomainBoundViolation` 3-way); `C81-5` (`P21`) forced `defer_mask[0] = false` for `pipe_left` into user generic fns; `C81-6` removed `!prev_ho_cb` restriction on defining-module opaque return coercion in `check_callback_1`; `C81-7` gated qualified `Wrap.W(...)` deferral and `exp_subst` on unqualified/non-`hint_only` calls. Also replaced `depth > 12` in `meet_narrow_ty_js` with `meet_narrow_ty_js_memo` and added `ArrayBuilder`/`Record`/`Fn` arms to `subst_typevar_map_memo`.
- **Reviewer `#1153` Follow-ups:** Extended `lookup_variant_for_ty` (`emit_expr.blood`) with `TypeKind.Error { def }` (`c8111-err-f-annotated` emits `F.Bad` instead of `E.Bad`); extended `check_ctor_call_prefixed` (`check_call.blood`) to resolve shared bare ADT & error tuple constructors via `expected` (`Mk(q)` `ok: 6`, `Mk(q + q)` `DomainBoundViolation`, `F.Bad(n)` ok, unannotated `Mk(n)`/`Bad(n)` `AmbiguousConstructor`).
- **Cache version bump:** `COMPILER_CACHE_VERSION` bumped `"tautc-phase1-c81"` -> `"tautc-phase1-c82"`.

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
