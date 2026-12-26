# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 45/45 exit-gate steps green (`169.1 s` total) — Final Freeze Release Baseline (Commit 100)**
> **Release Baseline:** Commit 100 (Astra `P0.1`/Neon `C99-B2` + Astra `P0.5` `peek_fold_step_param0` before fold `invariant` & named `Text` steps, Astra `P0.2`/Neon `C99-B1` `fast_add_rhs` `Opaque` guard, Astra `P0.3` `ctx.fresh_unused()` for `invariant (_, _)`, Opus `B1`/`NB#3` `CovPat.Record` in `patterns.blood`, Neon `C99-B3`/`Opus NB#2` generic `struct` pattern type-arg substitution + `R4`/`S4` `seen_defs` cycle guard (`#1621`/`#1623`), Astra `P0.4`/Neon §3/Opus `NB#4` `Outcome` `PatKind.Or` + nested variants + `ErrorSet` + `find_variant_for_scrut` disambiguation, **`diff_matrix.ts` `2,387/2,387`** across 7 matrices (`+47` M6 checks), **50-family `fuzz_codegen`**, `diff_gate2_probes.ts` `1,328/1,328`, `diff_eval.ts` `795/795`, `diff_typecheck.ts` `833/833`, `@reviewer` `#1619` approved, `COMPILER_CACHE_VERSION = "tautc-phase1-c100"`) on top of Commit 99 (`d0b42b1`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`54 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`1,528 ms`, `executed=3, cached=56`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`4,474 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`2,729 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`5.00 MiB`** (`5,241,762 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Build (gate run, `c100`) | `/usr/bin/time -l` (release + thin LTO, `c100`) | **`642.2 MiB`** (`673,431,552 B`), **`3,616 ms`** | measured | PASS |
| Cold / Incremental (prior obs.) | `/usr/bin/time -l` (release + thin LTO) | `c100` cold **`1,040.3 MiB` / `5,612 ms`**; `c79` inc **`264.3 MiB` / `372 ms`** (prior `c99` cold `1,060.5 MiB` / `5,398 ms`, `c98` cold `1,164.5 MiB` / `6,818 ms`, `c97` cold `1,624.2 MiB` / `5,890 ms`, `c96` cold `1,592.4 MiB` / `5,912 ms`, `c95` cold `1,652.0 MiB` / `5,866 ms`, `c94` cold `1,488.3 MiB` / `5,126 ms`, warm `1,199.6 MiB` / `4,263 ms`, `c93` cold `1,534.0 MiB` / `5,605 ms`, `c92` cold `1,526.3 MiB` / `5,715 ms`, `c91` cold `1,509.2 MiB` / `5,898 ms`, `c90` cold `1,490.3 MiB` / `6,005 ms`, `c89` cold `992.3 MiB` / `4,659 ms`, `c88` cold `943.8 MiB` / `5,250 ms`, warm `286.8 MiB` / `855 ms`, `c87` cold `950.2 MiB` / `3,209 ms`, `c86` cold `860.8 MiB` / `1,898 ms`, `c85` cold `984.5 MiB`, `c84` cold `921.9 MiB`, `c83` cold `956.0 MiB`, `c82` cold `1,065.6 MiB`, `c81` cold `1,268.3 MiB`, `c80` cold `973.1 MiB`, `c72` cold `~1,010 MiB`, `c61` `858.4 MiB` / `3,311 ms`) | measured | PASS |

---

## 2. All 18 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`304 ms`) | PASS `5,245/5,245` (`78 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`568 ms`) | PASS (`531 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`77 ms`) | PASS `26/26` (`105 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`116 ms`) | PASS `42/42` (`164 ms`) | Decls, domains, opaque/struct invariants (`if`/`match`/`block`/`pipe` `invariants_desc` fallback), errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `833/833` (`1,209 ms`) | PASS `833/833` (`1,236 ms`) | Full expr/pattern/region/effect checker incl. Commit 100 closures: `Astra P0.1`/`Neon C99-B2` + `Astra P0.5` `peek_fold_step_param0` before fold `invariant` & named `Text` steps, `Opus B1`/`NB#3` `CovPat.Record` in `patterns.blood`, `Neon C99-B3`/`Opus NB#2` generic `struct` pattern type-arg substitution + `R4`/`S4` `seen_defs` cycle guard, `Astra P0.4`/`Neon §3`/`Opus NB#4` `Outcome` `PatKind.Or` + nested variants + `ErrorSet` + `find_variant_for_scrut` disambiguation, plus all Commit 60–99 suites |
| 6 | `diff_corpus.ts` | PASS (`1,971 ms`) | PASS (`1,955 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`881 ms`) | PASS `558/565` + `7` allow (`941 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`90 ms`) | PASS `59/59` (`132 ms`) | `Secret(a)`, `StaticText` (7 sink bypass probes), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `795/795` (`1,437 ms`) | PASS `795/795` (`1,471 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` (incl. `nativeOnly` L1 checks + `1` stack check): `+6` C100 cases — `Astra P0.2`/`Neon C99-B1` `fast_add_rhs` `Opaque` guard (`Even` `Int` & `Decimal53(2)`), `Astra P0.3` `ctx.fresh_unused()` for double-discard `invariant (_, _)`, plus all Commit 60–99 suites |
| 10 | `diff_js_core.ts` | PASS `52/52` (`415 ms`) | PASS `52/52` (`499 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `20/20` (`591 ms`) | PASS `20/20` (`637 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, `NestBox` & `NestPh` non-regular round-trips, `c63-1-if-match-inv-facade`, `c64-3-transitive-3mod-facade` (`ModC -> ModB -> ModA`), R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `1,328/1,328` (`12,738 ms`) | PASS `1,328/1,328` (`12,687 ms`) | Gate #2/#3 + Commit 60–100 regressions: Section BY (`+39`), Section BX `c1315/*`, Section BW `c1288/*`, and all Commit 60–86 suites |
| 13 | `diff_matrix.ts` | PASS `2,387/2,387` (`0` fail, `2,567 ms`) | PASS `2,387/2,387` (`0` fail, `2,726 ms`) | Permanent **7-matrix** parity suite (`{ checkContracts: specs }` on Phase 0A, explicit `-ok`/`-bad` in M3 & M7, rejection parity **ON**, `0` silent skips): M1 ctx×shape **`1,084`**, M2 opaque **`170`**, M3 `ArrayBuilder` **`59`**, M4 `b.len`/`b.push`/`Opus R1`/`R2`/`R4`/`R5`/2-field **`44`**, M5 `==`/`!=` equality narrowing **`68`**, M6 C87–C100 runtime matrix **`913`** (`+47` C100, incl. `24` oracle-rejected), M7 opaque-wrapped & escape builders **`49`** |
| 14 | `fuzz_typecheck.ts --mutants 12000` (3 seeds in gate) | PASS `4174196`: `24,500` mut (`17,422 ms`); `860001`: `24,092` mut (`18,152 ms`) — `0` uns/`0` fr/`0` cr | PASS `4174196`: `24,500` mut (`17,401 ms`); `5550123`: `24,374` mut (`17,489 ms`) — `0` uns/`0` fr/`0` cr | Multi-seed token-level differential typechecker fuzzer (**`48,000` checked / `97,466` generated** across 4 gate runs, `72,966` unique generated; plus `#1619` **`36,000`** unseen mutants `1001101`/`1001202`: **`0/0/0`**) |
| 15 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`2,760 ms`) | PASS `500/500`, `0` skip, `0` disc (`2,760 ms`) | **50-family** 3-way generator (Family 50 extended `k=0..17`) with `--runtime-check-specs` (`#1619` unseen `1002101`/`1002202`: `0` disc) |
| 16 | `fuzz_codegen.ts --seed 42 --programs 500 --no-specs` | PASS `447/447`, `0` disc (`2,501 ms`) | PASS `447/447`, `0` disc (`2,577 ms`) | Default-mode (without `--runtime-check-specs`) **50-family** 3-way generator (`#1619` `0` disc) |
| 17 | `diff_cache.ts` | PASS `26/26` (`479 ms`, warm `1 ms` / `2.97 ms` wall, body `3 ms` / `4.62 ms` wall) | PASS `26/26` (`575 ms`, warm `1 ms` / `2.96 ms` wall, body `3 ms` / `4.73 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c100"`**), `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached + `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 18 | `diff_audit_cli.ts` | PASS `15/15` (`100 ms`) | PASS `15/15` (`152 ms`) | `spec`, `check --fix` (lexer-backed comment detection & `fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Shared-DAG & Incremental Build Latency Gates:**
> - **Depth-28 shared tuple DAG** (`dag65-direct-28.tt` unnarrowed `Q~` & narrowed `Q` variants):
>   - Typecheck: **`~2.5–2.8 ms`** (memoized `ty_has_unnarrowed_dom`, down from `1,228 ms`)
>   - JS build: **`~3.4 ms` (unnarrowed `Q~`) / `~14.7 ms` (narrowed `Q`)** (keyed `narrow_helper_ids` by `(mode, TypeId.raw)` + memoized `ty_contains_domain_rec`/`ty_needs_cbv_narrow_rec`/`ty_needs_raw_domain_check`, down from `27,425 ms` / `> 4,000 ms`)
>   - Native eval: **`~2.1 ms` (unnarrowed `Q~`) / `~2.8 ms` (narrowed `Q`)** (memoized `coerce_val_to_ty_memo` incl. `TypeKind.Domain`, down from `19,931 ms` / `> 4,000 ms`)
> - **10-module diamond DAG** (`diff_cache.ts`, Phase 1 `< 15 ms` warm exit gate):
>   - Warm no-op rebuild: **`1 ms` compiler / `2.97 ms` wall (Bun) · `1 ms` / `2.96 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`3 ms` compiler / `4.62 ms` wall (Bun) · `3 ms` / `4.73 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling observations** (distinct topologies; the `< 15 ms` warm target applies to the 10-module gate above):
>   - **150 independent modules** (no imports, Astra fixture): **`~17 ms` warm / `~19 ms` single-module edit** (Commit 59 `#540` compiler-reported fixture: `140 ms` cold / `8 ms` warm / `9 ms` body edit; both well under the `50 ms` edit budget).
>   - **150-module linear import chain** (Neon/Opus topology): **`~18–23 ms` warm / `~20–30 ms` single-module edit** (matching Opus's `25–30 ms` measurement; well under the `50 ms` single-module edit budget; per-file `stat` + BLAKE3 content hashing dominates warm wall time across 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `324.9 ns / 270.2 ns` | **`1.20x`** (`1.202`) | `283.8 ns / 212.1 ns` | **`1.34x`** (`1.338`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `47.5 ns / 25.2 ns` | **`1.89x`** (`1.885`) | `85.0 ns / 54.6 ns` | **`1.56x`** (`1.558`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,864.6 ns / 1,535.2 ns` | **`1.22x`** (`1.215`) | `3,098.1 ns / 2,412.7 ns` | **`1.28x`** (`1.284`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `12.3 ns / 6.4 ns` | **`1.92x`** (`1.918`) | `13.0 ns / 9.0 ns` | **`1.44x`** (`1.438`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `3.9 ns / 3.1 ns` | **`1.25x`** (`1.248`) | `5.5 ns / 3.0 ns` | **`1.84x`** (`1.839`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `63.0 ns / 45.6 ns` | **`1.38x`** (`1.382`) | `86.9 ns / 45.2 ns` | **`1.92x`** (`1.922`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.92x` on JSC `ledger-internal` and `1.92x` on V8 `invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`5.00 MiB` / `5,241,762 B <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver (verified on `diff_syntax`, `diff_resolve`, `diff_corpus`).
- [x] L0/L1 typechecker (`diff_typecheck` `833/833`, `diff_typecheck_decls` `42/42`, `diff_l1_trust` `59/59`, `diff_opus_probes` `558/565` + `7` allow, `diff_matrix` **`2,387/2,387`** w/ `{ checkContracts: specs }` & rejection parity ON, M6 `913`, M7 `49`, multi-seed `fuzz_typecheck` **`48,000` checked / `97,466` generated** `0` uns/`0` fr/`0` cr in gate + `#1619` **`36k`** unseen **`0/0/0`**): `peek_fold_step_param0` before fold `invariant` & named `Text` steps, `CovPat.Record`, generic `struct` pattern type-arg substitution + `R4`/`S4` `seen_defs` cycle guard, `Outcome` `PatKind.Or` + nested variants + `ErrorSet` + `find_variant_for_scrut`.
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) tested across `diff_eval.ts` `795/795` (incl. `nativeOnly` L1 checks + `1` stack check), `diff_matrix.ts` **`2,387/2,387`**, and **50-family** 3-way fuzzer `500/500` specs + `447/447` default-mode `--no-specs` (`0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) verified across `diff_js_core` `52/52`, `diff_js_boundary` `20/20`, `diff_gate2_probes` `1,328/1,328`, `diff_matrix.ts` **`2,387/2,387`**, **50-family** `fuzz_codegen` `500/500` specs + `447/447` default-mode `--no-specs` (`#1619` `0` disc), and `bench_js_v1` `12/12 <= 2.00x`: `fast_add_rhs` `Opaque` guard, `ctx.fresh_unused()` for `invariant (_, _)`, and exact VLQ v3 sourcemaps with `"x_tautc":true`.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, verified across `diff_cache` `26/26`): `TMI1` + CRC32C + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c100"`**, `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached & `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, `< 15 ms` 10-module DAG warm no-op (`1 ms` / `2.96–2.97 ms` wall) and `< 50 ms` body-only rebuild (`3 ms` / `4.62–4.73 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff, lexer-backed comment-preserving private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test` (verified across `diff_audit_cli` `15/15`).
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [x] **45/45 master Phase 1 exit gate green** on Commit 100 (`169.1 s`), with `BLOOD_ISSUES.md` fully triaged (`BI-001`–`BI-006`) and `@reviewer` `#1619` approved (`0` discrepancies across `diff_matrix` `2,387/2,387`, **50-family `fuzz_codegen`** `0` disc, and `fuzz_typecheck` `0/0/0`).

---

## 5. Commit 100 Closure Summary (`CovPat.Record`, `StaticText` Order, Generic Structs, `Outcome` Or, `fast_add_rhs`, `invariant (_, _)`, `R4`/`S4` & `@reviewer` `#1619` Approval)

- **Astra `P0.1` / Neon `C99-B2` + Astra `P0.5` (`check_call.blood`, `#1615`):** Added `peek_fold_step_param0` widening `StaticText` accumulators for both annotated lambdas and non-lambda `step:` expressions (locals, module `let`, monomorphic `Text` / same-module opaque `Text` `fn`s; `StaticText` stays strict), and ran `pre_widen_static_text_fold_acc` before `invariant (i, acc) => ...` across direct and piped `Array.fold`.
- **Astra `P0.2` / Neon `C99-B1` & Astra `P0.3` (`emit_expr.blood`, `#1614`):** Guarded `emit_array_fold_stmt_args` `fast_add_rhs` on `acc_is_opaque_fs`, `acc_op_fallback is .None`, and `!ty_contains_domain || !(acc_dom_idx is .None)` so `Opaque` invariants (`Even` `Int`, `Decimal53(2)`) are never skipped; replaced `mangle_js_ident("_")` with `ctx.fresh_unused()` for `invariant (_, _)` in `emit_array_fold_with_inv_stmt_args` and `emit_array_fold_with_inv`.
- **Opus `B1` / `NB#3` `CovPat.Record` (`patterns.blood`, `#1615`):** Added `CovField` + `CovPat.Record` (normalized sorted/deduped fields, all-`Any` collapsing to `CovPat.Any`) across `simple_to_single_cov`, `expand_or_cov` (incl. `Ctor.field_pats`), `count_pat_or_branches`, overlap/subsume/`has_uncovered_rows`/`is_pat_useful`, and top-level `TypeKind.Record` via `compile_simple_match_ex`.
- **Neon `C99-B3` / Opus `NB#2` & `R4`/`S4` Fix (`check_expr.blood`, `#1615` + `#1621`/`#1623`):** Substituted `struct_param_ids` into `field_types` in `bind_pattern_ex` (incl. `field_pat_violates_closed_sum`) and `collect_variants_rec`; guarded nominal `def` re-entry with `seen_defs` while always recursing on shrinking `args` (fixing the `diff_corpus` `R4` `SIGSEGV` stack overflow caught by the Commit 100 gate while preserving `S4` `Box^65(Color)` `WildcardOnAdtForbidden`).
- **Astra `P0.4` / Neon §3 / Opus `NB#4` (`check_expr.blood`, `patterns.blood`, `#1615`):** Added `scan_outcome_fail_pat` / `scan_outcome_fail_inner_pat` handling `PatKind.Or`, expanded `o_ok`/`o_err` variants (incl. `TypeKind.ErrorSet`), and added `find_variant_for_scrut` / `scrut_ty` propagation (fixing `Ambiguous variant 'Ok'` when an error defines `Ok`).
- **Expanded Suites (`45/45` steps):** `diff_typecheck.ts` `790 -> 833`, `diff_eval.ts` `789 -> 795`, `diff_matrix.ts` `2,340 -> 2,387` (M6 `866 -> 913`, `oracleRejected` `17 -> 24`).
- **Cache Bump:** `COMPILER_CACHE_VERSION` bumped `"tautc-phase1-c99"` -> `"tautc-phase1-c100"`.

---

## 6. Blood `0.0.22` Issues & Workarounds Summary (`BLOOD_ISSUES.md`)

All findings are triaged and tracked in [`BLOOD_ISSUES.md`](../BLOOD_ISSUES.md):

| ID | Status | Summary | Workaround / Resolution in `tautc` |
|---|---|---|---|
| `BI-001` | `resolved` | `std.SecureMap.new()` requires `std.sys.Random` | `std.SecureMap.with_key(std.crypto.SipKey.from_bytes([...]))` exists with zero effects; `Interner` currently uses deterministic `std.Map<str, u32>` |
| `BI-002` | `resolved` | `std.hash` lacks SHA-256 | `std.crypto.sha256` / `std.crypto.Sha256` exists in `std/crypto/sha256.blood`; `taut_base/src/hash.blood` uses pure-Blood FIPS 180-4 SHA-256 (BLAKE3 for `.tmi` cache) |
| `BI-003` | `upstreamed` ([`#7331`](https://github.com/anomalyco/blood/issues/7331)) | `if s.starts_with("./") { s[2u64..s.len()] } else { s.clone() }` misattributes `unsupported ownership` to `s.clone()` | Skipped leading `./` / `.\` directly in byte loop |
| `BI-004` | `fixed` upstream on `dev` (dup [`#645`](https://github.com/anomalyco/blood/issues/645), PR `#6494` / `92c892c7`) | `[lower] unsupported construct: write_shape` calling `.to_u64()` directly on `view u32` from `Map.get_view` | Materialized primitive via `v.to_owned().to_u64()` |
| `BI-005` | `upstreamed` ([`#7330`](https://github.com/anomalyco/blood/issues/7330)) | `blood profile --static` undercounts aarch64 multi-page stack probes (`emit_expr_js` `4192 B` vs `7328 B`, `Interp.eval_expr` `0 B` vs `8528 B`) | Outlined cold `match` arms into `@inline(never)` helpers (`anomalyco/blood#4200`) and added `MAX_EVAL_DEPTH` clean `StackOverflow` guard |
| `BI-006` | `wont-file` (intended; [`#6997`](https://github.com/anomalyco/blood/issues/6997)) | `blood profile --release <target> --fn ... --asm -- --version` rejects flags after `--` | Verified release binary behavior directly outside `blood profile` and avoided `--`-prefixed flags after `--` |

---

## 7. Known Intentional Phase-1 Allowlists & Minor Differences

- **`diff_opus_probes.ts` (`7/565` allowlisted):**
  - Phase 1 `cap` extensions: `e:realm-omitted-cap`, `d:cap-private-xmod`
  - Verified frozen Phase 0A oracle soundness bugs (native `tautc` is intentionally stricter): `r:reg-pipe-into-outer-closure`, `y:push-self-let`, `y:push-self-method-inner`, `y:pushval-tuple-escape`, `y:put-pipe`
- **`diff_corpus.ts`:** Phase 1 `foreign npm` / `remote fn` tests (`parser.test.ts:570`, `typecheck.test.ts:1484`, `typecheck.test.ts:2148`).
- **`diff_eval.ts` (`tco/non-tail-sum-500-no-sigsegv`):** Skips the frozen Phase 0A Node v26 JS oracle (which throws JS `RangeError`) and asserts native `tautc` returns a clean `StackOverflow`/`RecursionLimit` trap or `ok=125250` with zero `SIGSEGV`.
- **`ArrayBuilder(a)` helper calls (`diff_gate2_probes.ts` Section BN `c1140/t1-*`, `c1124/c805-builder-gen-div0-*`):** Phase 1 `tautc` supports passing `ArrayBuilder(a)` to helper functions (with full `builder_elem_tys` soundness enforcement across direct, piped, generic, non-generic, and reverse-order calls plus `D`-builder runtime narrowing in both `taut_interp` & `taut_js`), whereas frozen Phase 0A rejects helper calls taking `ArrayBuilder(...)`.
- **Monomorphic `let`-bound nullary-variant closures (`let e = fn() => N`):** `sync_single_infer_var` binds infer vars into `ctx.infer_binds` on first use (so reusing the same unannotated closure `e` at both `fn() -> O(Int)` and `fn() -> O(Text)` is intentionally rejected with `TypeMismatch`) to preserve `ArrayBuilder` closure soundness (`Opus B1`) and first-class `Array.map` return-type soundness (`c85-b6-let-map-bad-ret-reject`).
- **`Unit` type alias (`compiler/pkg/taut_typecheck/src/check_decls.blood:404`):** `Unit` is intentionally accepted as an alias for the unit type (required by `diff_gate2_probes.ts` `.d.ts` checks `c913/dts-opaque-unit-strict-tsc`, `c919/dts-generic-unit-strict-tsc`, and `c941/dts-never-array-and-unit-strict-tsc`).
- **Stricter-than-Phase-0A soundness guards (`i.push`, `W({ ..r, a: q + q })`):** Native `tautc` intentionally rejects escaping/unsound builder & narrowed-record-update forms accepted by the frozen Phase 0A oracle (such as `i.push` and `W({ ..r, a: q + q })` patterns documented during Commit 87 review).
- **First-class polymorphic user function values (`let f: fn(Int) -> Int = id`):** Deferred to Phase 2 (monomorphizing/instantiating generic user-defined function values at first-class use sites is outside Phase 1 scope).
- **Nullary-init `Array.fold` narrowing (`Array.fold([1], init: N, step: ... => S(q))`):** Intentional Phase 1 difference noted during Commit 88 freeze review where `init` determines the accumulator type before the step body.
- **`SPEC.md` v3.3 `@version(n)` 1-arg enforcement:** `tautc` enforces `@version` taking 1 integer argument per frozen `SPEC.md` v3.3 (`InvalidSchema` on 0-arg `@version`), which accounts for the single synthetic mutation hit in `fuzz_typecheck.ts` seeds `264575` and `987123`.
- **Error-ambiguity diagnostic-code wording:** The error-ambiguity matrix achieves 100% acceptance and runtime parity against frozen Phase 0A; minor diagnostic-code differences on ill-typed programs are tracked separately from acceptance/runtime parity.
- **Same-module erased `opaque` vs raw base value mixing in polymorphic containers/functions/contracts (`taut_js` vs Phase 0A boxed interpreter — Option A Phase 2 deferral):** `SPEC.md` specifies zero-cost opaque erasure in JavaScript, whereas frozen `phase0/0a-kernel`'s boxed TypeScript interpreter compares tagged `Opaque` vs base values as unequal (`false` in bodies, `ContractTypeMismatch` in checked contracts). Common single/composite forms (`Array.contains`, `(Array.{set,push})`, `id`/`pick`/`wrap_*`, record short-circuiting) pass 3-way (`795/795` `diff_eval`, `2,387/2,387` `diff_matrix`), while arbitrary deeper same-module compositions mixing erased opaque and raw base values across polymorphic containers/functions are explicitly deferred to Phase 2 spec unification rather than adding runtime boxing overhead in JS.
- **`DecimalBig` scale ceiling & digit limit (Phase 2):** `DecimalBig` scale is stored as `u32` (ceiling `u32::MAX = 4,294,967,295`), and `DecimalDigitLimitExceeded` (`10_000`-digit literal/op cap) is deferred to Phase 2.
- **Explicitly annotated `Array.fold` accumulator & callback params (`taut_interp` / `taut_js` vs Phase 0A):** Piped folds with explicitly annotated accumulator params under `==` (e.g., `(q, q) == (xs |> Array.fold(init: (q, q + q), step: fn(a: (D, D), i) => ...))`) and block-tail/scalar-`D`-annotated fold callbacks enforce the explicit annotation self-consistently in both `taut_interp` and `taut_js` (`DomainBoundViolation`), where frozen Phase 0A either skips the check or hits its own `Cannot narrow Closure to Int domain D` bug.
