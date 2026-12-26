# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 45/45 exit-gate steps green (`170.0 s` total) — Final Freeze Release Baseline (Commit 91)**
> **Release Baseline:** Commit 91 (`resolve_scale_from_expr` removing `<= 18` cap for `DecimalBig` `to: 19..4294967295` + `expect_int_or_math`/`Value.MathDecimal` in contracts, `emit_contains_op_arg_stmt_js`/`emit_contains_op_js` propagating `?`/`fail` out of `(Array.contains)` branches & `Block` stmts + branch leaf domain narrowing, `_COpMis`/`_cArrContainsOp` & insertion-order `ValPool.mk_record` LIFO reverse-field short-circuiting, `WrapInt32` non-numeric contract eq, multi-arg generic `Call`/`Pipe`, nested record `If`/`Match`, record spreads, reverse `id`/`if`/`match`, directional `(Array.{push,set,concat})` + `is_imported_user_mod` for `let`/missing members, `in_unnarrowed_pipe_fold` SSOT + `emit_array_fold_with_inv` unnarrowed guards + `Interp.call_fn` `rt.in_eq_rhs` reset, `sink_regs_can_carry_region_payload` + wrapped-sink region propagation, 3+ term `_fn_r` chains, **`diff_matrix.ts` `1,641/1,641`** across 7 matrices, **50-family `fuzz_codegen`** incl. Family 50 `paren-array-ops-c91`, `diff_gate2_probes.ts` `1,328/1,328`, `diff_eval.ts` `529/529`, `diff_typecheck.ts` `719/719`, `@reviewer` `#1445` approved, `COMPILER_CACHE_VERSION = "tautc-phase1-c91"`) on top of Commit 90 (`072a489`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`326 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`1,253 ms`, `executed=3, cached=56`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`7,465 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`4,354 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`4.78 MiB`** (`5,010,498 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Cold build (gate run) | `/usr/bin/time -l` (release + thin LTO, `c91`) | **`1,509.2 MiB`** (`1,582,481,408 B`), **`5,898 ms`** | measured | PASS |
| Incremental build (prior `c79` obs.) | `/usr/bin/time -l` (release + thin LTO, `c79`) | **`264.3 MiB`** (`277,168,128 B`), **`372 ms`** (prior `c90` cold `1,490.3 MiB` / `6,005 ms`, `c89` cold `992.3 MiB` / `4,659 ms`, `c88` cold `943.8 MiB` / `5,250 ms`, warm `286.8 MiB` / `855 ms`, `c87` cold `950.2 MiB` / `3,209 ms`, `c86` cold `860.8 MiB` / `1,898 ms`, `c85` cold `984.5 MiB`, `c84` cold `921.9 MiB`, `c83` cold `956.0 MiB`, `c82` cold `1,065.6 MiB`, `c81` cold `1,268.3 MiB`, `c80` cold `973.1 MiB`, `c72` cold `~1,010 MiB`, `c61` `858.4 MiB` / `3,311 ms`) | measured | PASS |

---

## 2. All 18 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`307 ms`) | PASS `5,245/5,245` (`82 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`503 ms`) | PASS (`526 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`61 ms`) | PASS `26/26` (`105 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`93 ms`) | PASS `42/42` (`163 ms`) | Decls, domains, opaque/struct invariants (`if`/`match`/`block`/`pipe` `invariants_desc` fallback), errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `719/719` (`1,004 ms`) | PASS `719/719` (`1,066 ms`) | Full expr/pattern/region/effect checker incl. Commit 91 closures: `is_imported_user_mod` for `let`/missing members across `(Array.{contains,push,set,slice,concat,try_map})`, directional parenthesized `(Array.{push,set,concat})`, `in_unnarrowed_pipe_fold` SSOT, `sink_regs_can_carry_region_payload` at direct/piped call sites, wrapped-sink region propagation (`WrapF`, `(OF, Int)`, `{ w: OF }`), 3+ term `_fn_r` binary chains, plus all Commit 60–90 suites |
| 6 | `diff_corpus.ts` | PASS (`1,926 ms`) | PASS (`1,952 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`874 ms`) | PASS `558/565` + `7` allow (`951 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`91 ms`) | PASS `59/59` (`131 ms`) | `Secret(a)`, `StaticText` (7 sink bypass probes), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `529/529` (`991 ms`) | PASS `529/529` (`1,044 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` (incl. `nativeOnly` L1 checks + `1` stack check): `+49` C91 cases — `Decimal.{mul,div,mul_int}` `expect_int_or_math`/`Value.MathDecimal` in contracts, `ValPool.mk_record` insertion-order LIFO reverse-field short-circuiting, `p |> id()` / `first(a: p, b: 0)`, directional `(Array.{push,set,concat})`, `in_eq_rhs` `call_fn` reset, `Fuzz.P249` `Block` `?` inside `(Array.contains)`, plus all Commit 60–90 suites |
| 10 | `diff_js_core.ts` | PASS `52/52` (`413 ms`) | PASS `52/52` (`479 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `20/20` (`578 ms`) | PASS `20/20` (`637 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, `NestBox` & `NestPh` non-regular round-trips, `c63-1-if-match-inv-facade`, `c64-3-transitive-3mod-facade` (`ModC -> ModB -> ModA`), R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `1,328/1,328` (`12,583 ms`) | PASS `1,328/1,328` (`12,755 ms`) | Gate #2/#3 + Commit 60–91 regressions: Section BY (`+39`), Section BX `c1315/*`, Section BW `c1288/*`, and all Commit 60–86 suites |
| 13 | `diff_matrix.ts` | PASS `1,641/1,641` (`0` fail, `784 ms`) | PASS `1,641/1,641` (`0` fail, `855 ms`) | Permanent **7-matrix** parity suite (`{ checkContracts: specs }` on Phase 0A, explicit `-ok`/`-bad` in M3 & M7, rejection parity **ON**, `0` silent skips): M1 ctx×shape **`1,084`**, M2 opaque **`170`**, M3 `ArrayBuilder` **`59`**, M4 `b.len`/`b.push`/`Opus R1`/`R2`/`R4`/`R5`/2-field **`44`**, M5 `==`/`!=` equality narrowing **`68`**, M6 C87–C91 runtime matrix **`167`** (incl. `1` rej), M7 opaque-wrapped & escape builders **`49`** (incl. `safe-{dir,pipe}-p-ok` & `f2a-wrapf-sink-bad`) |
| 14 | `fuzz_typecheck.ts --mutants 12000` (3 seeds in gate) | PASS `4174196`: `24,500` mut (`17,081 ms`); `860001`: `24,092` mut (`17,071 ms`) — `0` uns/`0` fr/`0` cr | PASS `4174196`: `24,500` mut (`17,102 ms`); `5550123`: `24,374` mut (`18,447 ms`) — `0` uns/`0` fr/`0` cr | Multi-seed token-level differential typechecker fuzzer (**`48,000` checked / `97,466` generated** across 4 gate runs, `72,966` unique generated; plus `#1445` **`36,000`** unseen mutants `202601–202603`: `0/0/0`) |
| 15 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`2,764 ms`) | PASS `500/500`, `0` skip, `0` disc (`2,791 ms`) | **50-family** 3-way generator (incl. Family 50 `paren-array-ops-c91`) with `--runtime-check-specs` (`#1445` 8/8 unseen runs, `0` skip/`0` disc) |
| 16 | `fuzz_codegen.ts --seed 42 --programs 500 --no-specs` | PASS `447/447`, `0` disc (`2,463 ms`) | PASS `447/447`, `0` disc (`2,535 ms`) | Default-mode (without `--runtime-check-specs`) **50-family** 3-way generator (`#1445` `0` disc) |
| 17 | `diff_cache.ts` | PASS `26/26` (`476 ms`, warm `1 ms` / `2.74 ms` wall, body `2 ms` / `4.50 ms` wall) | PASS `26/26` (`560 ms`, warm `1 ms` / `2.87 ms` wall, body `3 ms` / `4.81 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c91"`**), `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached + `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 18 | `diff_audit_cli.ts` | PASS `15/15` (`99 ms`) | PASS `15/15` (`146 ms`) | `spec`, `check --fix` (lexer-backed comment detection & `fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Shared-DAG & Incremental Build Latency Gates:**
> - **Depth-28 shared tuple DAG** (`dag65-direct-28.tt` unnarrowed `Q~` & narrowed `Q` variants):
>   - Typecheck: **`~2.5–2.8 ms`** (memoized `ty_has_unnarrowed_dom`, down from `1,228 ms`)
>   - JS build: **`~3.4 ms` (unnarrowed `Q~`) / `~14.7 ms` (narrowed `Q`)** (keyed `narrow_helper_ids` by `(mode, TypeId.raw)` + memoized `ty_contains_domain_rec`/`ty_needs_cbv_narrow_rec`/`ty_needs_raw_domain_check`, down from `27,425 ms` / `> 4,000 ms`)
>   - Native eval: **`~2.1 ms` (unnarrowed `Q~`) / `~2.8 ms` (narrowed `Q`)** (memoized `coerce_val_to_ty_memo` incl. `TypeKind.Domain`, down from `19,931 ms` / `> 4,000 ms`)
> - **10-module diamond DAG** (`diff_cache.ts`, Phase 1 `< 15 ms` warm exit gate):
>   - Warm no-op rebuild: **`1 ms` compiler / `2.74 ms` wall (Bun) · `1 ms` / `2.87 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`2 ms` compiler / `4.50 ms` wall (Bun) · `3 ms` / `4.81 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling observations** (distinct topologies; the `< 15 ms` warm target applies to the 10-module gate above):
>   - **150 independent modules** (no imports, Astra fixture): **`~17 ms` warm / `~19 ms` single-module edit** (Commit 59 `#540` compiler-reported fixture: `140 ms` cold / `8 ms` warm / `9 ms` body edit; both well under the `50 ms` edit budget).
>   - **150-module linear import chain** (Neon/Opus topology): **`~18–23 ms` warm / `~20–30 ms` single-module edit** (matching Opus's `25–30 ms` measurement; well under the `50 ms` single-module edit budget; per-file `stat` + BLAKE3 content hashing dominates warm wall time across 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `324.1 ns / 273.3 ns` | **`1.19x`** (`1.186`) | `283.8 ns / 212.0 ns` | **`1.34x`** (`1.339`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `47.7 ns / 25.2 ns` | **`1.89x`** (`1.893`) | `85.5 ns / 54.1 ns` | **`1.58x`** (`1.580`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,862.6 ns / 1,527.1 ns` | **`1.22x`** (`1.220`) | `3,058.2 ns / 2,379.5 ns` | **`1.29x`** (`1.285`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `12.1 ns / 6.3 ns` | **`1.92x`** (`1.920`) | `13.0 ns / 9.0 ns` | **`1.44x`** (`1.442`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `3.7 ns / 3.1 ns` | **`1.22x`** (`1.216`) | `5.5 ns / 2.9 ns` | **`1.88x`** (`1.884`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `67.0 ns / 58.3 ns` | **`1.15x`** (`1.150`) | `85.7 ns / 45.1 ns` | **`1.90x`** (`1.898`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.92x` on JSC `ledger-internal` and `1.90x` on V8 `invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`4.78 MiB` / `5,010,498 B <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver (verified on `diff_syntax`, `diff_resolve`, `diff_corpus`).
- [x] L0/L1 typechecker (`diff_typecheck` `719/719`, `diff_typecheck_decls` `42/42`, `diff_l1_trust` `59/59`, `diff_opus_probes` `558/565` + `7` allow, `diff_matrix` **`1,641/1,641`** w/ `{ checkContracts: specs }` & rejection parity ON, M6 `167`, M7 `49`, multi-seed `fuzz_typecheck` **`48,000` checked / `97,466` generated** `0` uns/`0` fr/`0` cr in gate + `#1445` **`36k`** unseen): `is_imported_user_mod` for `let`/missing members, directional `(Array.{push,set,concat})`, `in_unnarrowed_pipe_fold` SSOT, `sink_regs_can_carry_region_payload` at direct/piped sites, wrapped-sink region propagation, 3+ term `_fn_r` chains.
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) tested across `diff_eval.ts` `529/529` (incl. `nativeOnly` L1 checks + `1` stack check), `diff_matrix.ts` **`1,641/1,641`** + `expect_int_or_math`/`Value.MathDecimal` in contracts, insertion-order `ValPool.mk_record` LIFO reverse-field short-circuiting, `p |> id()` / `first`, directional `(Array.{push,set,concat})`, `in_eq_rhs` `call_fn` reset, and **50-family** 3-way fuzzer `500/500` specs + `447/447` default-mode `--no-specs` (`0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) verified across `diff_js_core` `52/52`, `diff_js_boundary` `20/20`, `diff_gate2_probes` `1,328/1,328`, `diff_matrix.ts` **`1,641/1,641`**, **50-family** `fuzz_codegen` `500/500` specs + `447/447` default-mode `--no-specs` (`#1445` `8/8` unseen runs, `0` disc), and `bench_js_v1` `12/12 <= 2.00x`: `resolve_scale_from_expr` removing `<= 18` cap, `emit_contains_op_arg_stmt_js`/`emit_contains_op_js` propagating `?`/`fail` + branch leaf narrowing, `_COpMis`/`_cArrContainsOp`, `WrapInt32` non-numeric eq, `emit_array_fold_with_inv` unnarrowed guards, and exact VLQ v3 sourcemaps with `"x_tautc":true`.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, verified across `diff_cache` `26/26`): `TMI1` + CRC32C + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c91"`**, `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached & `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, `< 15 ms` 10-module DAG warm no-op (`1 ms` / `2.74–2.87 ms` wall) and `< 50 ms` body-only rebuild (`2–3 ms` / `4.50–4.81 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff, lexer-backed comment-preserving private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test` (verified across `diff_audit_cli` `15/15`).
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [x] **45/45 master Phase 1 exit gate green** on Commit 91 (`170.0 s`), with `BLOOD_ISSUES.md` fully triaged (`BI-001`–`BI-006`) and `@reviewer` `#1445` approved (`0` discrepancies across `diff_matrix` `1,641/1,641`, **50-family `fuzz_codegen`** `0` disc, and `fuzz_typecheck` `0/0/0`).

---

## 5. Commit 91 Closure Summary (Opus, Astra, Neon & `@reviewer` `#1445` Approval)

- **`DecimalBig` Scale & Contract Ops (`Neon B1`, `#1442`/`#1443`):** Removed `<= 18i64` cap in `resolve_scale_from_expr` (`to: 19..4294967295`, `is_big = s > 18i64`); added `expect_int_or_math` + `Value.MathDecimal` in `taut_interp/src/builtins.blood` for `Decimal.{mul,div,mul_int}` inside `requires`/`ensures`/`invariant`.
- **`Array.contains` `?`/`fail`, Branch Narrowing & LIFO Short-Circuiting (`Opus Blockers 1/2/4`, `Astra P0.2/P0.3/P0.4`, `Neon B3`, `Fuzz.P249`):** Statement-level `emit_contains_op_arg_stmt_js` / `emit_contains_op_js` propagating `?`/`fail` out of `(Array.contains)` branches & `Block` stmts (incl. `#1439` `Fuzz.P249` `stmts.start + si` fix) + branch leaf domain narrowing; `_COpMis` + `_cArrContainsOp` & insertion-order `ValPool.mk_record` (sorted in `json_dump.blood`) matching Phase 0A LIFO reverse-field short-circuit order; `WrapInt32` non-numeric contract equality, multi-arg generic `Call`/`Pipe` (`collect_generic_ret_arg_exprs`), nested record `If`/`Match`, record spreads, reverse `id`/`if`/`match`.
- **Directional `(Array.{push,set,concat})`, User Modules & `Array.fold` (`Astra P0.1/P0.5/P0.6`, `Neon B4`):** Guarded parenthesized builtin handlers with `is_imported_user_mod` (`let`/missing members); directional `call_inst_params` & lowering for `(Array.{push,set,concat})` from arg 0; `in_unnarrowed_pipe_fold` SSOT + `emit_array_fold_with_inv` unnarrowed guards + `Interp.call_fn` `rt.in_eq_rhs` reset.
- **Region Sinks & `_fn_r` Chains (`Neon B2 #1/#2`, `Opus safe-callback`, `Neon M1`):** Added `sink_regs_can_carry_region_payload` at all 3 direct/piped call sites (safe `ArrayBuilder(Int)` callbacks); propagated external regions into `ty_can_carry_region_payload` wrapped sinks (`WrapF`, `(OF, Int)`, `{ w: OF }`); added `_fn_r` arm in 3+ term binary-chain loop.
- **Expanded Suites (`45/45` steps):** `diff_typecheck.ts` `701 -> 719`, `diff_eval.ts` `480 -> 529`, `diff_matrix.ts` `1,588 -> 1,641` (M6 `117 -> 167`, M7 `46 -> 49`), `fuzz_codegen.ts` `49 -> 50` families (`paren-array-ops-c91`, immediately catching `Fuzz.P249`).
- **Cache Bump:** `COMPILER_CACHE_VERSION` bumped `"tautc-phase1-c90"` -> `"tautc-phase1-c91"`.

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
