# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 45/45 exit-gate steps green (`223.3 s` total) — Final Freeze Release Baseline (Commit 101)**
> **Release Baseline:** Commit 101 (`inst_variant_payload_tys` per-instantiation generic `struct`/`ADT` patterns + `has_uncovered_rows` `SIGSEGV` guard + `let Acc` `!is_let` fix + `Neon A6` `inside_adt_payload`, real field types + closed-sum `..` for `Record` patterns, decimal literal pattern scale & domain checks, `ErrorSet` payloads + `find_variant_for_scrut`, named `-> StaticText` & block-tail `Text` fold steps, scrutinee-typed `Ok`/`Fail`/`Ceil`/`Floor` emission in `taut_js` & `taut_interp` (`#1635`/`#1636`), nested `BigInt`/`DecimalBig` & contract-mode `DecLit` JS pattern types, fold `invariant` `DivByZero`/`IndexOutOfBounds` trap propagation, **`diff_matrix.ts` `2,443/2,443`** across 7 matrices (`+56` M6 checks), **50-family `fuzz_codegen`**, `diff_gate2_probes.ts` `1,328/1,328`, `diff_eval.ts` `810/810`, `diff_typecheck.ts` `863/863`, `@reviewer` `#1638` approved, `COMPILER_CACHE_VERSION = "tautc-phase1-c101"`) on top of Commit 100 (`a2bb122`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`892 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`1,716 ms`, `executed=3, cached=56`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`7,634 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`4,754 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`5.01 MiB`** (`5,258,306 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Cold build (gate run, `c101`) | `/usr/bin/time -l` (release + thin LTO, `c101`) | **`1,562.3 MiB`** (`1,638,219,776 B`), **`10,134 ms`** | measured | PASS |
| Cold / Incremental (prior obs.) | `/usr/bin/time -l` (release + thin LTO) | `c100` warm `642.2 MiB` / `3,616 ms`, cold `1,040.3 MiB` / `5,612 ms`; `c79` inc **`264.3 MiB` / `372 ms`** (prior `c99` cold `1,060.5 MiB` / `5,398 ms`, `c98` cold `1,164.5 MiB` / `6,818 ms`, `c97` cold `1,624.2 MiB` / `5,890 ms`, `c96` cold `1,592.4 MiB` / `5,912 ms`, `c95` cold `1,652.0 MiB` / `5,866 ms`, `c94` cold `1,488.3 MiB` / `5,126 ms`, warm `1,199.6 MiB` / `4,263 ms`, `c93` cold `1,534.0 MiB` / `5,605 ms`, `c92` cold `1,526.3 MiB` / `5,715 ms`, `c91` cold `1,509.2 MiB` / `5,898 ms`, `c90` cold `1,490.3 MiB` / `6,005 ms`, `c89` cold `992.3 MiB` / `4,659 ms`, `c88` cold `943.8 MiB` / `5,250 ms`, warm `286.8 MiB` / `855 ms`, `c87` cold `950.2 MiB` / `3,209 ms`, `c86` cold `860.8 MiB` / `1,898 ms`, `c85` cold `984.5 MiB`, `c84` cold `921.9 MiB`, `c83` cold `956.0 MiB`, `c82` cold `1,065.6 MiB`, `c81` cold `1,268.3 MiB`, `c80` cold `973.1 MiB`, `c72` cold `~1,010 MiB`, `c61` `858.4 MiB` / `3,311 ms`) | measured | PASS |

---

## 2. All 18 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`377 ms`) | PASS `5,245/5,245` (`105 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`564 ms`) | PASS (`848 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`68 ms`) | PASS `26/26` (`141 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`141 ms`) | PASS `42/42` (`224 ms`) | Decls, domains, opaque/struct invariants (`if`/`match`/`block`/`pipe` `invariants_desc` fallback), errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `863/863` (`1,875 ms`) | PASS `863/863` (`2,069 ms`) | Full expr/pattern/region/effect checker incl. Commit 101 closures: `inst_variant_payload_tys` per-instantiation generic `struct`/`ADT` patterns + `has_uncovered_rows` `SIGSEGV` guard + `let Acc` `!is_let` fix + `Neon A6`, real field types + closed-sum `..` for `Record` patterns, decimal literal pattern scale & domain checks, `ErrorSet` payloads + `find_variant_for_scrut`, named `-> StaticText` & block-tail `Text` fold steps, plus all Commit 60–100 suites |
| 6 | `diff_corpus.ts` | PASS (`2,869 ms`) | PASS (`3,198 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`1,419 ms`) | PASS `558/565` + `7` allow (`1,619 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`140 ms`) | PASS `59/59` (`198 ms`) | `Secret(a)`, `StaticText` (7 sink bypass probes), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `810/810` (`2,369 ms`) | PASS `810/810` (`2,515 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` (incl. `nativeOnly` L1 checks + `1` stack check): `+15` C101 cases — scrutinee-typed bare `Ok`/`Fail`/`Ceil`/`Floor` (`taut_js` + `taut_interp`), nested `BigInt`/`DecimalBig` & contract-mode `DecLit`, fold `invariant` `DivByZero`/`IndexOutOfBounds` trap propagation, plus all Commit 60–100 suites |
| 10 | `diff_js_core.ts` | PASS `52/52` (`549 ms`) | PASS `52/52` (`624 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `20/20` (`736 ms`) | PASS `20/20` (`782 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, `NestBox` & `NestPh` non-regular round-trips, `c63-1-if-match-inv-facade`, `c64-3-transitive-3mod-facade` (`ModC -> ModB -> ModA`), R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `1,328/1,328` (`17,389 ms`) | PASS `1,328/1,328` (`15,667 ms`) | Gate #2/#3 + Commit 60–101 regressions: Section BY (`+39`), Section BX `c1315/*`, Section BW `c1288/*`, and all Commit 60–86 suites |
| 13 | `diff_matrix.ts` | PASS `2,443/2,443` (`0` fail, `3,421 ms`) | PASS `2,443/2,443` (`0` fail, `2,938 ms`) | Permanent **7-matrix** parity suite (`{ checkContracts: specs }` on Phase 0A, explicit `-ok`/`-bad` in M3 & M7, rejection parity **ON**, `0` silent skips): M1 ctx×shape **`1,084`**, M2 opaque **`170`**, M3 `ArrayBuilder` **`59`**, M4 `b.len`/`b.push`/`Opus R1`/`R2`/`R4`/`R5`/2-field **`44`**, M5 `==`/`!=` equality narrowing **`68`**, M6 C87–C101 runtime matrix **`969`** (`+56` C101, incl. `32` oracle-rejected), M7 opaque-wrapped & escape builders **`49`** |
| 14 | `fuzz_typecheck.ts --mutants 12000` (3 seeds in gate) | PASS `4174196`: `24,500` mut (`30,011 ms`); `860001`: `24,092` mut (`20,615 ms`) — `0` uns/`0` fr/`0` cr | PASS `4174196`: `24,500` mut (`20,584 ms`); `5550123`: `24,374` mut (`18,820 ms`) — `0` uns/`0` fr/`0` cr | Multi-seed token-level differential typechecker fuzzer (**`48,000` checked / `97,466` generated** across 4 gate runs, `72,966` unique generated; plus `#1638` **`36,000`** unseen mutants `1011101`/`1011202`: **`0/0/0`**) |
| 15 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`4,216 ms`) | PASS `500/500`, `0` skip, `0` disc (`3,176 ms`) | **50-family** 3-way generator (Family 50 extended `k=0..17`) with `--runtime-check-specs` (`#1638` unseen `1012101`/`1012202`/`1013101`/`1013202`: `0` disc) |
| 16 | `fuzz_codegen.ts --seed 42 --programs 500 --no-specs` | PASS `447/447`, `0` disc (`3,807 ms`) | PASS `447/447`, `0` disc (`3,114 ms`) | Default-mode (without `--runtime-check-specs`) **50-family** 3-way generator (`#1638` `0` disc) |
| 17 | `diff_cache.ts` | PASS `26/26` (`661 ms`, warm `1 ms` / `4.28 ms` wall, body `3 ms` / `6.07 ms` wall) | PASS `26/26` (`628 ms`, warm `1 ms` / `3.18 ms` wall, body `3 ms` / `5.51 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c101"`**), `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached + `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 18 | `diff_audit_cli.ts` | PASS `15/15` (`149 ms`) | PASS `15/15` (`157 ms`) | `spec`, `check --fix` (lexer-backed comment detection & `fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Shared-DAG & Incremental Build Latency Gates:**
> - **Depth-28 shared tuple DAG** (`dag65-direct-28.tt` unnarrowed `Q~` & narrowed `Q` variants):
>   - Typecheck: **`~2.5–2.8 ms`** (memoized `ty_has_unnarrowed_dom`, down from `1,228 ms`)
>   - JS build: **`~3.4 ms` (unnarrowed `Q~`) / `~14.7 ms` (narrowed `Q`)** (keyed `narrow_helper_ids` by `(mode, TypeId.raw)` + memoized `ty_contains_domain_rec`/`ty_needs_cbv_narrow_rec`/`ty_needs_raw_domain_check`, down from `27,425 ms` / `> 4,000 ms`)
>   - Native eval: **`~2.1 ms` (unnarrowed `Q~`) / `~2.8 ms` (narrowed `Q`)** (memoized `coerce_val_to_ty_memo` incl. `TypeKind.Domain`, down from `19,931 ms` / `> 4,000 ms`)
> - **10-module diamond DAG** (`diff_cache.ts`, Phase 1 `< 15 ms` warm exit gate):
>   - Warm no-op rebuild: **`1 ms` compiler / `4.28 ms` wall (Bun) · `1 ms` / `3.18 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`3 ms` compiler / `6.07 ms` wall (Bun) · `3 ms` / `5.51 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling observations** (distinct topologies; the `< 15 ms` warm target applies to the 10-module gate above):
>   - **150 independent modules** (no imports, Astra fixture): **`~17 ms` warm / `~19 ms` single-module edit** (Commit 59 `#540` compiler-reported fixture: `140 ms` cold / `8 ms` warm / `9 ms` body edit; both well under the `50 ms` edit budget).
>   - **150-module linear import chain** (Neon/Opus topology): **`~18–23 ms` warm / `~20–30 ms` single-module edit** (matching Opus's `25–30 ms` measurement; well under the `50 ms` single-module edit budget; per-file `stat` + BLAKE3 content hashing dominates warm wall time across 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `325.5 ns / 274.1 ns` | **`1.19x`** (`1.188`) | `287.7 ns / 212.7 ns` | **`1.35x`** (`1.353`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `49.0 ns / 25.8 ns` | **`1.90x`** (`1.902`) | `88.3 ns / 57.8 ns` | **`1.53x`** (`1.527`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,894.8 ns / 1,565.9 ns` | **`1.21x`** (`1.210`) | `3,089.1 ns / 2,409.4 ns` | **`1.28x`** (`1.282`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `12.9 ns / 6.9 ns` | **`1.89x`** (`1.889`) | `13.3 ns / 9.0 ns` | **`1.47x`** (`1.472`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `4.0 ns / 3.3 ns` | **`1.22x`** (`1.218`) | `5.7 ns / 3.4 ns` | **`1.70x`** (`1.700`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `65.8 ns / 52.4 ns` | **`1.26x`** (`1.257`) | `87.1 ns / 45.6 ns` | **`1.91x`** (`1.911`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.90x` on JSC `inventory-facade` and `1.91x` on V8 `invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`5.01 MiB` / `5,258,306 B <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver (verified on `diff_syntax`, `diff_resolve`, `diff_corpus`).
- [x] L0/L1 typechecker (`diff_typecheck` `863/863`, `diff_typecheck_decls` `42/42`, `diff_l1_trust` `59/59`, `diff_opus_probes` `558/565` + `7` allow, `diff_matrix` **`2,443/2,443`** w/ `{ checkContracts: specs }` & rejection parity ON, M6 `969`, M7 `49`, multi-seed `fuzz_typecheck` **`48,000` checked / `97,466` generated** `0` uns/`0` fr/`0` cr in gate + `#1638` **`36k`** unseen **`0/0/0`**): `inst_variant_payload_tys` + `has_uncovered_rows` `SIGSEGV` guard + `let Acc` `!is_let` + `Neon A6`, real field types + closed-sum `..` for `Record`, decimal literal scale & domain checks, `ErrorSet` payloads + `find_variant_for_scrut`, named `-> StaticText` & block-tail `Text` fold steps.
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) tested across `diff_eval.ts` `810/810` (incl. `nativeOnly` L1 checks + `1` stack check), `diff_matrix.ts` **`2,443/2,443`**, scrutinee-typed bare `Ok`/`Fail`/`Ceil`/`Floor` (`#1636`), and **50-family** 3-way fuzzer `500/500` specs + `447/447` default-mode `--no-specs` (`0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) verified across `diff_js_core` `52/52`, `diff_js_boundary` `20/20`, `diff_gate2_probes` `1,328/1,328`, `diff_matrix.ts` **`2,443/2,443`**, **50-family** `fuzz_codegen` `500/500` specs + `447/447` default-mode `--no-specs` (`#1638` `0` disc), and `bench_js_v1` `12/12 <= 2.00x`: scrutinee-typed `Ok`/`Fail`/`Ceil`/`Floor` emission, nested `BigInt`/`DecimalBig` & contract-mode `DecLit` JS pattern types, fold `invariant` `DivByZero`/`IndexOutOfBounds` trap propagation, and exact VLQ v3 sourcemaps with `"x_tautc":true`.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, verified across `diff_cache` `26/26`): `TMI1` + CRC32C + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c101"`**, `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached & `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, `< 15 ms` 10-module DAG warm no-op (`1 ms` / `3.18–4.28 ms` wall) and `< 50 ms` body-only rebuild (`3 ms` / `5.51–6.07 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff, lexer-backed comment-preserving private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test` (verified across `diff_audit_cli` `15/15`).
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [x] **45/45 master Phase 1 exit gate green** on Commit 101 (`223.3 s`), with `BLOOD_ISSUES.md` fully triaged (`BI-001`–`BI-006`) and `@reviewer` `#1638` approved (`0` discrepancies across `diff_matrix` `2,443/2,443`, **50-family `fuzz_codegen`** `0` disc, and `fuzz_typecheck` `0/0/0`).

---

## 5. Commit 101 Closure Summary (Per-Instantiation Generic Patterns, `Record`/`DecLit`/`ErrorSet`, Builtin Name Gating & `@reviewer` `#1638` Approval)

- **Per-Instantiation Generic `struct`/`ADT` Patterns (`patterns.blood`, `check_expr.blood`, `typecheck_tests.blood`, `#1630`):** Stored unsubstituted `tuple_types`/`field_types` once per `def` in `collect_variants_rec` and added `inst_variant_payload_tys` to instantiate payload types from each concrete `scrut_ty` across all pattern checks; added all-`Any` fast paths + `depth > 64` guard in `has_uncovered_rows` (fixing `SIGSEGV` on `(Box(Box(Int)), Bool)` / `(Opt(Opt(Int)), Bool)`); preserved `inside_adt_payload` into `Struct` fields (`Neon A6`); gated `field_pat_violates_closed_sum` on `!is_let` (restoring `let Acc { c: _, k } = acc`).
- **`Record` Patterns, `DecLit` Scale, `ErrorSet` Payloads & `StaticText` (`patterns.blood`, `check_expr.blood`, `check_call.blood`, `#1630`):** Added `lookup_rec_field_ty` (real field types, `skip_lit_ty_check = false`, `UnknownPatternField` in `Or` alt 2+) and `!is_let` closed-sum `..` check; added `is_int_domain_base`, `dec_scrut_scale`, and `dec_pat_scale` for exact decimal scale matching; added `TypeKind.ErrorSet` arms to `find_variant_for_scrut` / `find_variant_for_scrut_count`, filtered exhaustiveness by `collect_err_set_defs`, and shared `seen_tys`/`seen_defs` in `check_try_catch_expr`; unwrapped block-tail lambdas in `peek_fold_step_param0` and kept `StaticText` for named `-> StaticText` fold steps.
- **Scrutinee-Typed `Ok`/`Fail`/`Ceil`/`Floor`, Nested Numeric Patterns & Fold `invariant` Traps (`emit_expr.blood`, `eval.blood`, `#1632` + `#1635`/`#1636`):** Added `is_outcome_ty` / `is_rounding_mode_ty` gating unqualified `Ok`/`Fail`/`Ceil`/`Floor`/`HalfEven`/`Trunc` in `taut_js` and fixed `eval.blood:4809` / `:2968` in `taut_interp` (caught by `@numerics` `#1635` & `@reviewer` `#1638`); emitted `BigInt(scrut_js) === coeff` for contract-mode `PatKind.DecLit` and wired real field/payload `TypeId`s (`outcome_arg_ty`, `record_field_ty`, `struct_field_ty_for_owner`, `variant_*_ty_for_owner`); wrapped fold `invariant` checks with `_WD` / `_WD_OOB` `TautTrap` guards.
- **Expanded Suites (`45/45` steps):** `diff_typecheck.ts` `833 -> 863`, `diff_eval.ts` `795 -> 810`, `diff_matrix.ts` `2,387 -> 2,443` (M6 `913 -> 969`, `oracleRejected` `24 -> 32`).
- **Cache Bump:** `COMPILER_CACHE_VERSION` bumped `"tautc-phase1-c100"` -> `"tautc-phase1-c101"`.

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
- **Same-module erased `opaque` vs raw base value mixing in polymorphic containers/functions/contracts (`taut_js` vs Phase 0A boxed interpreter — Option A Phase 2 deferral):** `SPEC.md` specifies zero-cost opaque erasure in JavaScript, whereas frozen `phase0/0a-kernel`'s boxed TypeScript interpreter compares tagged `Opaque` vs base values as unequal (`false` in bodies, `ContractTypeMismatch` in checked contracts). Common single/composite forms (`Array.contains`, `(Array.{set,push})`, `id`/`pick`/`wrap_*`, record short-circuiting) pass 3-way (`810/810` `diff_eval`, `2,443/2,443` `diff_matrix`), while arbitrary deeper same-module compositions mixing erased opaque and raw base values across polymorphic containers/functions are explicitly deferred to Phase 2 spec unification rather than adding runtime boxing overhead in JS.
- **`DecimalBig` scale ceiling & digit limit (Phase 2):** `DecimalBig` scale is stored as `u32` (ceiling `u32::MAX = 4,294,967,295`), and `DecimalDigitLimitExceeded` (`10_000`-digit literal/op cap) is deferred to Phase 2.
- **Explicitly annotated `Array.fold` accumulator & callback params (`taut_interp` / `taut_js` vs Phase 0A):** Piped folds with explicitly annotated accumulator params under `==` (e.g., `(q, q) == (xs |> Array.fold(init: (q, q + q), step: fn(a: (D, D), i) => ...))`) and block-tail/scalar-`D`-annotated fold callbacks enforce the explicit annotation self-consistently in both `taut_interp` and `taut_js` (`DomainBoundViolation`), where frozen Phase 0A either skips the check or hits its own `Cannot narrow Closure to Int domain D` bug.
